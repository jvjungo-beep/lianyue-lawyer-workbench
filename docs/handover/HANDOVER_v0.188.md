# v0.188　修复 v0.187 APPROVE 复审的 3 个非阻塞 P2（P2-A/P2-B/P2-C）

2026-12-27 · 基线 v0.187（`07ad0f5`） · 依据：Antigravity 对 v0.187 的 APPROVE 结论（0 P0/P1）及用户要求整改 3 个非阻塞 P2 体验/健壮性收尾项

## 背景与思路

Antigravity 对 v0.187 的复审结论为 APPROVE（无 P0/P1），仅遗留 3 个非阻塞 P2：排期页未订阅操作人设置变更事件；新增任务弹窗失败时错误只在遮罩背后的主页面显示；启动器对 `mktemp` 失败、`open` 失败与后台清理子 shell 的 fd 缺少防御性处理。本轮按最小改动逐项修复，不触碰已通过的安全核心、协作协议、数据库迁移与模型配置，四开关保持默认关闭。

## 修复状态（全部完成）

- **P2-A `TeamSchedulePage` 订阅 `TEAM_TODO_SETTINGS_CHANGED_EVENT`（已修复）**
  - `teamTodo.ts` 新增 `subscribeTeamTodoSettingsChanged(handler)`：在浏览器环境注册 `window.addEventListener(TEAM_TODO_SETTINGS_CHANGED_EVENT, handler)` 并返回卸载清理函数；非浏览器环境安全返回空清理函数。
  - `TeamSchedulePage.tsx` 挂载期间通过该 helper 订阅事件：收到操作人/团队设置变更事件后调用 `refreshAllRef.current({ preserveConflicts: true })`（复用 `onRefreshDashboard()` + `loadTeamOverview()` 模式，保留本地冲突标记）；监听只在挂载/卸载时注册与移除；事件触发的刷新用 `inflight` 防重入，避免同一事件并发重复请求；`overviewGuard` 继续负责并发读取代际与卸载后过期写回防护；组件卸载时 `disposed = true`、清空 `inflight` 并 `unsubscribe()`。
  - 回归：`W/taskAssignmentUx.test.ts` 新增源码断言（监听注册、`refreshAllRef.current({ preserveConflicts: true })`、`disposed || inflight` 防重入、卸载清理）与可执行 helper 单测（模拟 window 验证注册/事件投递/取消订阅）；浏览器冒烟新增停留在排期页时通过团队任务面板切换操作人、关闭面板后不手动刷新即自动从「代为办结」刷新为「确认接手/办结」的真实点击断言。
- **P2-B 新增任务弹窗内联错误提示（已修复）**
  - `TeamSchedulePage.tsx` 新增任务弹窗表单内（提交按钮上方）内联展示 `operationError`（`role="alert"`），失败时用户可在弹窗内看到原因；`handleCreateTodo` 失败分支保持 `createRequestRef`、`createOpen` 与已填内容不变，按钮仍为「重试原请求」，重试复用完整原请求与 `operationId`。
  - `TeamTodoPanel.tsx` 复核确认其创建表单已有 `createError` 内联提示（`role="alert"`）、失败保留表单并显示「重试提交」，本轮补测试断言防止回退。
  - 回归：`W/taskAssignmentUx.test.ts` 断言新增任务弹窗内渲染 `operationError` 与「重试原请求」，并断言 TeamTodoPanel 表单内 `createError` 与「重试提交/创建任务」。
- **P2-C `启动工作台.command` 防御性守卫（已修复）**
  - `mktemp` 守卫：改为 `BOOTSTRAP_DIR=""` 后检查 `if ! BOOTSTRAP_DIR="$(mktemp -d ...)" || [ -z "${BOOTSTRAP_DIR:-}" ] || [ ! -d "${BOOTSTRAP_DIR:-}" ]`，失败时清空变量、输出清晰中文错误（检查临时目录权限并说明可停止服务后在终端 `pnpm start` 查看一次性地址，勿写入共享/低权限日志）并 `exit 1`，不继续 `chmod`/`printf` 到空路径。
  - `open` 失败分支：改为 `if open "$BOOTSTRAP_PAGE"; then ... else ... fi`；打开成功才启动后台清理；失败时输出可操作提示（检查系统默认浏览器/LaunchServices 后重启，或停止服务后手工 `pnpm start` 查看一次性地址，勿写入共享/低权限日志）并立即清理临时跳转目录，提示与任何输出均不泄露票据。
  - 后台清理与兜底：`cleanup_bootstrap` 增加 `[ -n "${BOOTSTRAP_DIR:-}" ] && [ -d "${BOOTSTRAP_DIR}" ]` 保护后 `rm -rf`；后台清理改为 `(sleep 10; rm -rf "$BOOTSTRAP_DIR") >/dev/null 2>&1 </dev/null &` 重定向 stdin/stdout/stderr 避免持有终端 fd；`trap cleanup_bootstrap EXIT INT TERM` 保留。
  - 回归：`ST/workbenchLauncher.test.ts` 扩展为 **6 / 6**，新增实际执行片段测试：mktemp 返回失败/空输出/不存在目录三种分支均非零退出、报错含 `pnpm start` 且不泄露票据；`open` 失败分支实际执行验证 stderr 可操作提示、清理临时目录且不泄露票据；`open` 成功分支用伪 `sleep` 验证后台清理子 shell 实际执行并删除目录，同时静态校验后台命令的确切 fd 重定向；原有 `.html` 路径、0700 目录、0600 文件/HTML 内容与 `bash -n` 测试保留。

## 修改文件清单

- 前端：`apps/web/src/teamTodo.ts`、`apps/web/src/components/TeamSchedulePage.tsx`；测试 `apps/web/src/taskAssignmentUx.test.ts`。
- 启动器与测试：`启动工作台.command`、`apps/server/src/tests/workbenchLauncher.test.ts`。
- 冒烟脚本：`scripts/smoke-task-assignment-v0186.mjs`（新增 P2-A 自动刷新断言与初始代为办结检查，仍使用隔离临时数据）。
- 文档：本交接、`docs/handover/README.md`、`CHANGELOG.md`、`README.md`、`AGENTS.md`、`docs/handover/HANDOVER_v0.187.md`（顶部更正提示）、`docs/acceptance/2026-12-27/WORK_LOG_M2_FIELD_ACCEPTANCE.md`（v0.188 证据节）。
- 未修改后端安全核心、数据库迁移、协作协议、模型配置；未触碰真实 3090 数据；`TeamTodoPanel.tsx` 经复核创建错误已内联展示，无代码改动仅补断言。

## 验证记录

- `bash -n 启动工作台.command`：通过。
- 定向测试：`ST/workbenchLauncher.test.ts` **6 / 6 通过**；`W/taskAssignmentUx.test.ts` **7 / 7 通过**；`pnpm --filter @litigation/web test` **352 / 352 通过**。
- 浏览器冒烟：`UX_SHOTS_DIR="/Users/jujun/orca/projects/Home/.agent-loop/ux-tests/shots" node scripts/smoke-task-assignment-v0186.mjs` 退出码 0，**22 / 22 检查通过**（原 20 项保持，新增初始「代为办结」与 **P2-A 设置事件自动刷新排期页操作人**检查），隔离临时存储/团队目录/私有配置与合成成员，不触碰真实数据；截图路径同 `/Users/jujun/orca/projects/Home/.agent-loop/ux-tests/shots/v0186-*.png`（本轮重新运行覆盖）。
- `pnpm build`：通过（新首页资源 `assets/index-Dlouv7kN.js`）。
- `pnpm test:all`：合计 **1,528 项全部通过**（服务端 960、前端 352、协作 69、MCP 5、vendor 141、执行计算 1），`test:module7` 返回 PASS；0 失败、0 跳过、0 todo。
- 四开关 `personalSync/teamLogs/caseChannels/importEnabled` 仍默认关闭、服务端强制校验；模型配置保持 `magpie/opencode-go/deepseek-v4.1-flash-fast` 未改动。

## 未测项与缺环境（不得宣称通过）

- 真实桌面人工双击 `启动工作台.command` 的完整首开与 open 失败分支人工目检（LaunchServices/默认浏览器真实行为）**未人工目检**；本轮完成 bash 片段真实执行、路径/权限、mktemp/open 失败分支、后台清理目录与 fd 重定向断言及 `bash -n`。
- 真实双设备、空白设备、100 笔时延采集（95% ≤20 秒、最慢值）**未测/缺环境**。
- 真实桌面 1366×768/1440×900 全页面键鼠验收与真实 Word/JPG 目检**未测/缺环境**。
- 真实 `dsh` 子进程回环访问管理接口现场抓包/渗透**未测/缺环境**。
- 真实异机 PostgreSQL 主备 `remote_apply`、断复制/重启候选备机、R1–R10/L1–L8 灾备演练与 35 天覆盖 **未测/缺环境**。
- 真实受信身份服务（OAuth/OIDC PKCE）**未测/缺环境**。
- **未实施**：V2 `.lhb` 新格式打包/验包与到期处置；中央 KMS/信封加密与本地凭据入系统钥匙串；M3/M4/M5.1 仍按范围未开放；中央设备吊销验签载荷尚未包含 `operationId`；真实多机排期一致性、冲突态与坚果云目录降级 UX 未做真实多机验证。

## 遗留风险与下一步

1. 现场验收前需人工双击 `启动工作台.command` 复核真实桌面首开/失败提示；不得用自动化替代现场证据。
2. 中央设备吊销协议升级时纳入 `operationId` 签名载荷并同步测试；V2 `.lhb` / KMS / IdP / 双机 / 灾备仍为后续硬缺口。
