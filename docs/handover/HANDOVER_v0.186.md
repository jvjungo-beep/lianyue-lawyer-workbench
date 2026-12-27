# v0.186　按 Antigravity 复审整改 v0.185（P1-1 + P2-1/2/3）与任务安排功能 UX 简化

> **v0.187 最终复审整改更正**：Antigravity 最终复审指出 v0.186 启动器使用 `mktemp -t ...html` 在 macOS 上生成非 `.html` 扩展名导致无法打开浏览器（P1-1），另有快速切换操作人未广播设置事件（P2-1）、失败提示误报与改派弹窗错误不可见（P2-2）、2 秒清理竞态（P2-3）、TeamLogControls 术语与未分配卡片缺显式改派（P2-4）。以上均已在 [HANDOVER_v0.187.md](HANDOVER_v0.187.md) 修复；本文件保留为 v0.186 当时状态记录。

2026-12-27 · 基线 v0.185（`cd9aed6`） · 安全审计：`/Users/jujun/orca/projects/Home/.agent-loop/harness-log-system/13-antigravity-audit-v0.185.md`（VERDICT: REQUEST_CHANGES） · UX 实测：`/Users/jujun/orca/projects/Home/.agent-loop/ux-tests/task-assignment-ux-findings.md`

## 背景与思路

Antigravity 对 v0.185 的安全复审确认上一轮 P0-A/P1-A/B/C/P2-A/B/C/D 均已关闭，但发现 1 项 P1（案件级 `log_denies` 被仅传 `logId` 的单条接口与增量 `/events` 绕过）与 3 项 P2（`client_report` 续页在条目撤回 `client_visible` 后仍返回旧切片、`lockAndClearCursorV2` 对从未同步分区 UPDATE 零行、启动器把一次性票据放进 `open` 命令行参数且手工 `pnpm start` 票据进入 stdout）。同时协调者真实浏览器实测发现任务安排功能存在接手状态不可见、非负责人可直接办结、切换当前操作人路径过长、改派只能拖拽、入口与术语混用、关键节点口径不清等体验问题。

本轮合并修复两部分：先关闭安全审计全部问题并补隔离 PostgreSQL 回归，再按 UX 实测高→中优先级简化任务安排交互，保持既有团队待办 Append-Only 事件协议、并发 base 链、坚果云防冲突与四开关默认关闭边界不变。当前模型保持 `magpie/opencode-go/deepseek-v4.1-flash-fast` 未改动。

## A. 安全整改状态（全部完成）

- **P1-1 案件级 `log_denies` 绕过（已修复）**
  - `apps/collab-server/src/logPolicy.ts`：在解析真实 `log.portable_case_id` 与 `policy.channel_id` 后，若与请求传入的 `portableCaseId`/`channelId` 不一致或新解析出 `channelId`，再次调用 `findDeny(client, auth, action, { ...resource, portableCaseId, channelId })`；命中即 `deny('DENY_RULE', policyVersionBase)`。实时身份、featureFlags、案件绑定/案件策略、特权仍按原链路校验；`watermarkPinned` 路径同样适用。
  - `apps/collab-server/src/routes/logSyncV2.ts`：`/events` 遇到 `DENY_RULE` 立即返回 `410 CURSOR_EXPIRED`（`details.reason = HISTORY_HIDDEN_BY_DENY`），不再跳过或下发正文。
  - 回归：`CT/logPolicyV2.test.ts` 新增案件级 `log_denies` 测试，覆盖 `GET /logs/:logId`（404）、`PATCH`（404 且版本/正文未变）、`versions`（404）、`confirmations`（403）、`DELETE`（404）、`restore-preview`（404）、`operations` 回查（403 `OPERATION_NOT_VISIBLE`）及 `authorizeLog(..., watermarkPinned)` 未传 `resource.portableCaseId` 时 `DENY_RULE`，全部响应正文零泄露；`CT/logSyncV2.test.ts` 覆盖 `GET /events` 410 `HISTORY_HIDDEN_BY_DENY` 且零正文。
- **P2-1 `client_report` 续页撤回防护（已修复）**
  - `logSyncV2.ts` 快照续页在 `purpose === 'client_report'` 返回前，对本页 manifest 涉及的 `objectId` 查询 `work_logs.deleted = false` 与最新 `log_policy_versions` 的 `audience='personal' AND client_visible=true`；不满足立即 `410 SNAPSHOT_EXPIRED`（`reason: CLIENT_VISIBLE_RETRACTED`），不返回旧切片。
  - 回归：`CT/logSyncV2.test.ts` 新增 2 条对客日志 `pageSize=1`，第 1 页后第 2 条撤回 `client_visible`，第 2 页 410 且两条正文字段均零出现。
- **P2-2 `lockAndClearCursorV2` 未曾同步分区（已修复）**
  - `apps/server/src/modules/teamCollab/logLocalStoreV2.ts` 改为 `INSERT ... ON CONFLICT(profile_id) DO UPDATE`，写入/更新 `degraded=1, locked=1, applied_cursor=NULL, active_snapshot_id=NULL, snapshot_watermark=0, message`。
  - 回归：`ST/logSyncV2.test.ts` 从未同步分区首轮 401 后 `locked=true` 且 `log_sync_v2` 行存在；`ST/logRealCentralV2.test.ts` 新增真实中央+本机“绑定后未同步即自吊销当前设备”测试，状态 `locked=true`、`applied_cursor=null`、`snapshot_watermark=0`。
- **P2-3 启动器票据进程参数暴露（已修复）**
  - `启动工作台.command`：不再把 `#wb_bootstrap=<ticket>` 放入 `open` 参数；先生成临时跳转 HTML（`mktemp` + `chmod 600`，内容仅 0600 本地文件），服务端以环境变量接收票据并立即从 `process.env` 删除；轮询 `/api/health` 就绪后才 `open "$BOOTSTRAP_PAGE"`（仅路径参数，无票据），打开后延迟删除并设置 EXIT/INT/TERM 清理；票据不进入 `open`/shell 命令行参数。
  - `apps/server/src/index.ts` 手工启动提示补充“敏感信息，请勿将 stdout 重定向到共享/低权限日志”；`AGENTS.md` 同步补充该红线；`ST/workbenchLauncher.test.ts` 静态断言 open 行仅含 `$BOOTSTRAP_PAGE`、不含 `TICKET`/`wb_bootstrap`，并校验 `mktemp`/`chmod 600`/`/api/health`/`location.replace`/`rm -f` 与 server 警告。
  - 说明：`启动工作台.command` 已通过 `bash -n` 语法校验；真实桌面双击启动器目检仍列为未测项。

## B. 任务安排 UX 简化状态（UX 1–7 全部完成）

- **UX1 排期卡接手状态与直接接手（高，已完成）**
  - `TeamSchedulePage` 卡片顶部显示状态徽标 `待接手` / `已接手` / `待核对`（`getTeamTodoTakeoverBadgeLabel`，冲突显示待核对）；当前操作人为负责人且待接手时卡片直接显示「确认接手」按钮，复用既有 `accepted` 事件，不新增私有协议；已接手后徽标变为「已接手」且按钮消失。
  - `TeamTodoPanel` 卡片同样显示接手徽标与直接「确认接手」；详情抽屉「接手确认」区对受派人保留按钮与简短说明，对非受派人仅显示「等待 X 接手，可改派给其他负责人。」，不再展示无按钮长段说明。
- **UX2 非负责人代为办结（高，已完成）**
  - 新增 `isActingForOtherAssignee` / `getTeamTodoCompleteActionLabel` / `ACTING_COMPLETE_CONFIRM_MESSAGE`（`teamTodo.ts`）。正常负责人按钮为「完成待办 / 办结」；非负责人按钮文案改为「代为办结」，点击弹出轻量确认「你不是当前负责人，将代为办结该任务。负责人：X 确认代为办结吗？」，取消不办结；排期卡与详情抽屉、待办面板卡片复选框均走同一确认。
  - 协议仍允许当前操作人协作办结，保留原有团队协作能力，同时明确责任提示。
- **UX3 快速切换当前操作人 + 设置高级项折叠（高，已完成）**
  - `TeamTodoPanel` 顶部「当前操作人：」改为可直接点击的下拉控件（`aria-label="快速切换当前操作人"`），选中即 `PATCH /api/team-todos/config { currentOperatorPersonKey }` 保存、刷新权威 overview 与分栏，并提示「当前操作人已切换为「X」」，无需进入大设置弹窗或关闭重开。
  - `TeamTodoSettings` 将「日志备份与恢复」「微信署名绑定（可选）」折叠进默认收起的 `<details>` 高级设置，首屏聚焦目录、成员与当前操作人；保留完整设置入口。
- **UX4 显式改派入口 + 去技术术语（中，已完成）**
  - 排期卡片「办结」旁新增「改派」按钮，打开「改派任务」弹窗选择新负责人（`aria-label="选择新负责人"`），复用既有 `reassigned` 事件与并发 base 链；拖拽仍保留为快捷方式。
  - 底部实现术语「Append-Only 不可变事件流，兼容坚果云多机协同」替换为面向用户的提示「拖拽卡片或点击「改派」都可以重新分配负责人；每次变更都会留下时间线记录，多台电脑通过共享目录保持一致。」
- **UX5 统一入口与术语（中，已完成）**
  - 排期全局按钮改为「新增任务」；列内「+ 给 X 新增任务」预填负责人；排期与团队任务面板共用同一创建表单结构（任务内容/负责人/截止日期/关联案件，标题统一「新增任务」、提交按钮「创建任务」）；面板「记录自己的任务」保留并在 title/aria 说明“负责人固定为当前操作人；如需派给他人请用成员栏「给 X 新增任务」”。
  - 界面主要用词统一为：任务、负责人、派活人、当前操作人、团队任务；设置弹窗菜单与 TodayDashboard 入口同步为「团队任务」；来源低价值「工作台」改为「派活」且工作台来源徽标弱化隐藏。
- **UX6 顶部关键节点文案（中，已完成）**
  - 标题改为「开庭与保全关键节点」，副标题「未来 30 天内 · 团队任务见下方排期」；空态提示补充「未来 30 天暂无已登记的开庭或保全到期节点；团队任务请见下方按人员排期」，避免用户误认为团队任务未进入日程。
- **UX7 卡片来源与视图回归（低，已完成）**
  - 卡片来源 `workbench` 映射为「派活」并弱化；新增浏览器冒烟真实点击确认「本周时间轴」「月历视图」切换成功并截图。
- **UX 浏览器冒烟（真实 Playwright + 本机 Chrome，隔离临时目录/合成成员）**
  - 脚本：`scripts/smoke-task-assignment-v0186.mjs`（隔离 `CASE_STORAGE_ROOT`/`TEAM_TODO_DATA_ROOT`/`KINGLEX_DATA_ROOT`，合成张律师/李律师与验收甲案，不接触真实 3090 数据）。
  - 真实结果：**20 项检查全部通过（`ok: true`）**，覆盖成员发现、建案、关键节点文案、创建任务→卡片「待接手」→非负责人无确认接手按钮→改派按钮、面板顶部快速切换当前操作人=李律师并刷新、负责人在卡片直接确认接手→「已接手」徽标且无按钮、`accepted` 事件已写入、显式「改派」弹窗改派给张律师→卡片移列且回到「待接手」、`reassigned` 事件已写入、非负责人显示「代为办结」并弹出责任确认、取消确认不办结、本周时间轴/月历视图切换、设置页高级项默认折叠。
  - 截图（`/Users/jujun/orca/projects/Home/.agent-loop/ux-tests/shots/`）：`v0186-01-schedule-pending.png`、`v0186-02-quick-switch-li.png`、`v0186-03-schedule-accepted.png`、`v0186-04-schedule-reassigned.png`、`v0186-05-week-view.png`、`v0186-06-month-view.png`、`v0186-07-settings-folded.png`。

## 修改文件清单

- 协作服务：`apps/collab-server/src/logPolicy.ts`、`routes/logSyncV2.ts`；测试 `test/integration/logPolicyV2.test.ts`、`logSyncV2.test.ts`。
- 本机服务：`apps/server/src/index.ts`、`modules/teamCollab/logLocalStoreV2.ts`；测试 `src/tests/logSyncV2.test.ts`、`logRealCentralV2.test.ts`、`workbenchLauncher.test.ts`。
- 前端：`apps/web/src/teamTodo.ts`、`components/TeamSchedulePage.tsx`、`components/TeamTodoPanel.tsx`、`components/TeamTodoSettings.tsx`、`components/TodayDashboard.tsx`、`components/SettingsModal.tsx`、`components/DailyCaseLog.tsx`；测试 `teamScheduleFrontend.test.ts`、`teamTodo.test.ts`、`rectifyBatch3.test.ts`、`taskAssignmentUx.test.ts`。
- 启动器与冒烟：`启动工作台.command`、`scripts/smoke-task-assignment-v0186.mjs`。
- 文档：本交接、`docs/handover/README.md`、`CHANGELOG.md`、`README.md`、`AGENTS.md`、`docs/handover/HANDOVER_v0.185.md`（顶部更正提示）、`docs/acceptance/2026-12-27/WORK_LOG_M2_FIELD_ACCEPTANCE.md`（v0.186 证据节）。

## 验证记录

- 定向回归：`CT/logPolicyV2.test.ts` 10/10、`CT/logSyncV2.test.ts` 12/12；`ST/logSyncV2.test.ts` 7/7、`ST/logRealCentralV2.test.ts` 12/12、`ST/workbenchLauncher.test.ts` 2/2、`ST/logGuardsV2.test.ts` 5/5；`W` 347/347。
- `pnpm build`：通过（新首页资源 `assets/index-jlvMxLE2.js`）。
- `pnpm test:all`：合计 **1,519 项全部通过**（服务端 956、前端 347、协作 69、MCP 5、vendor 141、执行计算 1），`test:module7` 返回 PASS；0 失败、0 跳过、0 todo。
- 浏览器冒烟：`UX_SHOTS_DIR="/Users/jujun/orca/projects/Home/.agent-loop/ux-tests/shots" node scripts/smoke-task-assignment-v0186.mjs` 退出码 0，20/20 检查通过，隔离临时数据运行。
- 开关状态：`personalSync/teamLogs/caseChannels/importEnabled` 仍默认关闭、服务端强制校验，未开放团队/协作组/导入；当前模型配置未改动。

## 未测项与缺环境（不得宣称通过）

- 真实桌面人工双击 `启动工作台.command` 目检（临时 0600 跳转页在真实 Safari/Chrome 中重定向与删除时序）**未人工目检**；本轮完成脚本语法、静态断言与隔离浏览器 deep-link 冒烟。
- 真实双设备、空白设备、100 笔时延采集（95% ≤20 秒、最慢值）**未测/缺环境**。
- 真实桌面 1366×768/1440×900 全页面键鼠验收与真实 Word/JPG 目检（本轮浏览器冒烟为 1440×1000 隔离实例合成数据）**未测/缺环境**。
- 真实 `dsh` 子进程回环访问管理接口的现场抓包/渗透**未测/缺环境**；仍由启动票据 Cookie+CSRF 与子进程环境剥离单测覆盖代码边界。
- 真实异机 PostgreSQL 主备 `remote_apply`、断复制/重启候选备机、R1–R10/L1–L8 灾备演练与 35 天覆盖 **未测/缺环境**。
- 真实受信身份服务（OAuth/OIDC PKCE）**未测/缺环境**；仍使用隔离 HMAC 登录断言。
- **未实施**：V2 `.lhb` 新格式加密备份包实际打包/验包与到期处置；中央 KMS/信封加密与本地凭据入系统钥匙串；M3/M4/M5.1 仍按范围未开放；中央设备吊销验签载荷尚未包含 `operationId`。
- 真实多机同步后的排期页一致性、冲突态、坚果云目录降级 UX 细节**未做真实多机验证**。

## 遗留风险与下一步

1. 进入现场验收前需完成真实桌面启动器人工目检、真实双设备/桌面/主备/IdP 证据与 dsh 回环隔离现场验证；不得用本轮自动化替代现场证据。
2. 中央设备吊销协议后续升级时，把 `operationId` 纳入签名载荷并同步更新本机代理与测试。
3. 任务安排 UX 仍可继续优化：多选批量改派、拖拽键盘无障碍操作、真实多机同步板式提示；本轮不改变 Append-Only 事件协议与坚果云同步边界。
