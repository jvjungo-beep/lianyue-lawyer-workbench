# v0.187　按 Antigravity 最终复审整改 v0.186（P1-1 启动器 macOS 回归 + P2-1/2/3/4）

> **v0.188 收尾整改**：Antigravity 对 v0.187 结论 APPROVE（0 P0/P1），遗留 3 个非阻塞 P2（排期页未订阅设置事件、创建弹窗缺内联错误、启动器 mktemp/open/fd 防御守卫）已在 [HANDOVER_v0.188.md](HANDOVER_v0.188.md) 修复；本文件保留为 v0.187 当时状态记录。

2026-12-27 · 基线 v0.186（`4b7e301`） · 审计报告：`/Users/jujun/orca/projects/Home/.agent-loop/harness-log-system/16-antigravity-audit-v0.186.md`（VERDICT: REQUEST_CHANGES）

## 背景与思路

Antigravity 对 v0.186 的复审确认 P1-1、P2-1/2/3 安全整改与 UX 1–7 核心流程均已关闭，但发现 v0.186 的 P2-3 启动器改动在 macOS 上引入阻断回归：`mktemp -t lianyue-workbench-bootstrap.XXXXXX.html` 在 BSD `mktemp` 下生成的文件名以随机后缀结尾而非 `.html`，`open "$BOOTSTRAP_PAGE"` 无法用默认浏览器打开；同时服务端因收到环境变量票据跳过 stdout 启动地址，临时文件 2 秒后被删，导致双击启动器无法完成桌面首开与 V2 会话引导。另有 4 项 P2 收尾问题（快速切换操作人未广播设置变更事件、失败提示误报与改派弹窗内错误不可见、临时页 2 秒清理竞态、TeamLogControls 术语残留与未分配任务卡缺显式改派按钮）。

本轮仅做最小修复并补真实可执行/源码/冒烟回归，不回退任何 v0.186 已完成项，保持四开关默认关闭与当前模型 `magpie/opencode-go/deepseek-v4.1-flash-fast` 不变。

## 修复状态（全部完成）

- **P1-1 启动器 macOS 打不开浏览器（已修复，阻断项）**
  - `启动工作台.command`：删除错误的 `mktemp -t ...html` 用法，改为 `BOOTSTRAP_DIR="$(mktemp -d -t lianyue-workbench-bootstrap)"`，`chmod 700 "$BOOTSTRAP_DIR"`，`BOOTSTRAP_PAGE="${BOOTSTRAP_DIR}/bootstrap.html"`，通过 `(umask 077; printf '%s' "...html..." > "$BOOTSTRAP_PAGE")` 写入并显式 `chmod 600 "$BOOTSTRAP_PAGE"`；`cleanup_bootstrap`（EXIT/INT/TERM）与后台延迟清理统一 `rm -rf "${BOOTSTRAP_DIR:-}"` / `rm -rf "$BOOTSTRAP_DIR"`。`open` 仍只接收 `$BOOTSTRAP_PAGE` 路径（不含票据或 `wb_bootstrap`），票据仅经服务端环境变量注入并立即从环境移除，不新增 stdout 票据泄露。
  - 测试：`ST/workbenchLauncher.test.ts` 不再只做 `/mktemp/` 正则；新增真实可执行片段测试，从脚本提取实际跳转页构造命令并用 `bash -c` 执行，实测路径以 `.html` 结尾（basename `bootstrap.html`）、父目录权限 `0700`、文件权限 `0600`、HTML 含本地跳转地址；同时静态断言脚本不匹配 `mktemp[^\n]*\.html`、包含 `mktemp -d -t lianyue-workbench-bootstrap` / `chmod 700` / `bootstrap.html` / `umask 077` / `chmod 600` / `rm -rf` / `trap cleanup_bootstrap EXIT INT TERM`，并执行 `bash -n 启动工作台.command` 通过。
- **P2-1 快速切换操作人未广播事件（已修复）**
  - `TeamTodoPanel.tsx` 的 `switchOperator` 保存成功后补 `window.dispatchEvent(new Event(TEAM_TODO_SETTINGS_CHANGED_EVENT))`（并引入常量），案页 `TeamLogControls` 监听者会同步刷新身份与状态。
  - 回归：`W/taskAssignmentUx.test.ts` 增加源码断言。
- **P2-2 失败提示误报与改派弹窗错误不可见（已修复）**
  - `teamTodo.ts` 新增 `getTeamTodoEventActionText`：`reassigned → 改派`、`accepted → 接手`、`completed → 办结`、`comment → 回复`、默认 `操作`。
  - `TeamSchedulePage.tsx` 的 `runEvent` 失败文案改为 `${getTeamTodoEventActionText(input.type)}失败：...`，接手失败不再误报「办结失败」；显式改派弹窗 `<form>` 内新增 `<p role="alert">{operationError}</p>`，失败反馈在弹窗内部可见。
  - 回归：`W/taskAssignmentUx.test.ts` 覆盖四种动作映射、源码断言改派弹窗内渲染 `operationError` 且移除旧的 `reassigned ? '改派' : '办结'` 文案。
- **P2-3 临时跳转页 2 秒清理竞态（已修复）**
  - `启动工作台.command` 后台延迟清理由 `sleep 2` 放宽为 `sleep 10`（并在 `EXIT/INT/TERM` 保持兜底清理 `rm -rf "${BOOTSTRAP_DIR:-}"`）。
  - 回归：`ST/workbenchLauncher.test.ts` 断言 `(sleep 10; rm -rf "$BOOTSTRAP_DIR") &` 与 `trap cleanup_bootstrap EXIT INT TERM`。
- **P2-4 术语残留与未分配卡片改派入口（已修复）**
  - `TeamLogControls.tsx`：「尚未配置团队记录人」「设置 → 团队待办选择目录和记录人」「当前署名与团队记录人不一致」「当前记录人」「待办归属」统一为「当前操作人」「团队任务」「任务归属」。
  - `TeamSchedulePage.tsx` 右侧「待分配 / 未立项」池中的未分配团队任务卡片新增底部操作行与显式「改派」按钮，复用同一 `openReassign` 改派弹窗与 `reassigned` 事件；仍保留拖拽快捷方式。
  - 回归：`W/taskAssignmentUx.test.ts` 断言 TeamLogControls 不含旧术语；`W/teamScheduleFrontend.test.ts` 渲染未分配任务卡并断言存在未禁用的「改派」按钮。

## 修改文件清单

- 启动器与测试：`启动工作台.command`、`apps/server/src/tests/workbenchLauncher.test.ts`。
- 前端：`apps/web/src/teamTodo.ts`、`components/TeamTodoPanel.tsx`、`components/TeamSchedulePage.tsx`、`components/TeamLogControls.tsx`；测试 `apps/web/src/taskAssignmentUx.test.ts`、`teamScheduleFrontend.test.ts`。
- 文档：本交接、`docs/handover/README.md`、`CHANGELOG.md`、`README.md`、`AGENTS.md`、`docs/handover/HANDOVER_v0.186.md`（顶部更正提示）、`docs/acceptance/2026-12-27/WORK_LOG_M2_FIELD_ACCEPTANCE.md`（v0.187 证据节）。
- 未修改后端安全核心、数据库迁移、协作协议与模型配置；未触碰真实 3090 数据。

## 验证记录

- `bash -n 启动工作台.command`：通过。
- 定向回归：`ST/workbenchLauncher.test.ts` **3 / 3**（含实际执行 0700 目录 + 0600 `bootstrap.html` + `.html` 路径/权限/内容断言与 `bash -n`）；`W` **350 / 350**（新增 v0.187 失败映射、改派弹窗内错误、TeamLogControls 术语、未分配卡片改派断言）。
- 浏览器冒烟：`UX_SHOTS_DIR="/Users/jujun/orca/projects/Home/.agent-loop/ux-tests/shots" node scripts/smoke-task-assignment-v0186.mjs` 退出码 0，**20 / 20 检查通过**（隔离临时存储/团队目录/私有配置、合成成员，不触碰真实数据）；截图路径同 `/Users/jujun/orca/projects/Home/.agent-loop/ux-tests/shots/v0186-*.png`（本轮重新运行覆盖）。
- `pnpm build`：通过（新首页资源 `assets/index-CpRcjBxR.js`）。
- `pnpm test:all`：合计 **1,523 项全部通过**（服务端 957、前端 350、协作 69、MCP 5、vendor 141、执行计算 1），`test:module7` 返回 PASS；0 失败、0 跳过、0 todo。
- 四开关 `personalSync/teamLogs/caseChannels/importEnabled` 仍默认关闭、服务端强制校验；模型配置未改动。

## 未测项与缺环境（不得宣称通过）

- 真实桌面人工双击 `启动工作台.command` 的完整首开流程（0700 目录/0600 `bootstrap.html` 在真实 Safari/Chrome 中由 LaunchServices 打开、10 秒清理时序）**未人工目检**；本轮完成真实 bash 片段执行、权限/扩展名/路径断言与 `bash -n`，以及隔离 Chrome deep-link 冒烟。
- 真实双设备、空白设备、100 笔时延采集（95% ≤20 秒、最慢值）**未测/缺环境**。
- 真实桌面 1366×768/1440×900 全页面键鼠验收与真实 Word/JPG 目检**未测/缺环境**。
- 真实 `dsh` 子进程回环访问管理接口现场抓包/渗透**未测/缺环境**。
- 真实异机 PostgreSQL 主备 `remote_apply`、断复制/重启候选备机、R1–R10/L1–L8 灾备演练与 35 天覆盖 **未测/缺环境**。
- 真实受信身份服务（OAuth/OIDC PKCE）**未测/缺环境**。
- **未实施**：V2 `.lhb` 新格式打包/验包与到期处置；中央 KMS/信封加密与本地凭据入系统钥匙串；M3/M4/M5.1 仍按范围未开放；中央设备吊销验签载荷尚未包含 `operationId`；真实多机排期一致性、冲突态与坚果云目录降级 UX 未做真实多机验证。

## 遗留风险与下一步

1. 现场验收前需人工双击 `启动工作台.command` 复核真实桌面首开与跳转页清理；不得用自动化替代现场证据。
2. 中央设备吊销协议升级时纳入 `operationId` 签名载荷并同步测试；V2 `.lhb` / KMS / IdP / 双机 / 灾备仍为后续硬缺口。
