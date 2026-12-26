# v0.174　继续清理 Antigravity 剩余建议：日志内部标记、自然语言导出直达、本机确认轻薄化与真机冒烟

2026-12-26 · 基线 v0.173（`8b9c535`）· 整改分支 `fix/remaining-antigravity-v0174`

## 背景与思路

v0.173 解决了 Antigravity v0.172 复审中的 2 个 UI 阻断项与大部分试用前必须项。本轮继续按 Antigravity 逐条核对后的剩余建议整改：

- 当前阶段仍是本地部署、本地模型为主的 **Demo 试用**，安全边界只需保留「原件零误删、SQLite/密钥不进坚果云、输入防丢稿、提醒失败不静默」。
- 可逆的本机移出/清理/软删不再要求逐案摘要冻结与一次性确认令牌；严格摘要/审批/版本锁继续保留给 Agent/MCP 与远程多人协作。
- 用真实浏览器对核心 Demo 路径做了隔离冒烟，并顺带修复了日志页导出面板在窄侧栏撑满后挤压时间线的问题。

## 改动内容

### 1. 办案日志显式「不可对客」入口与内部记录标记

- `CaseLogPanel.tsx` 新增「不可对客（仅内部记录，导出客户版时默认排除）」勾选；保存时仅在勾选时传 `clientVisible: false`，保存成功后复位；时间线对内部记录展示「内部记录 · 不对客」徽标。
- `caseLogRecovery.ts` 的 `reuseLogOperation` 将 `clientVisible` 纳入请求一致性比较，切换内部/对客状态必须生成新操作号；`api/teamCollab.ts` 新增日志入参补 `clientVisible?: boolean`。
- 服务端与远程日志写入原有 `clientVisible` 支持直接沿用；v0.173 客户版导出已默认排除内部记录。

### 2. 自然语言客户版导出直接展开预览计划

- `App.tsx` 在 `work-log-export` 路由拿到预览计划后不再丢弃，用 `clientExportPlanRequest` 传给 `CaseLogsView → CaseLogPanel → CaseLogExportControls`，并清空过期计划。
- `CaseLogExportControls.tsx` 接收 `initialClientPlan` 自动展开逐条确认清单并生成新操作号，消费后通知 App 清空；日志侧栏紧凑模式限制导出控制区最大高度可滚动，避免成功/失败长提示把日志时间线挤出可视区。

### 3. 本机可逆确认轻薄化（Agent/MCP 与远程仍严格）

- 服务端 `routes/casesAndDashboard.ts`：
  - 单案 `POST /api/cases/:caseId/dismiss`、`DELETE /api/cases/:caseId` 对本机直连且 `confirmed: true` 的请求由服务端按当前清单生成摘要后执行；非直连仍要求预先冻结的 `impactDigest` 并走审批。
  - `POST /api/case-audit/bulk-dismiss` 支持本机直连 `{ caseIds, confirmed: true }` 生成当前摘要；非直连仍要求逐案确认摘要。
  - 单案移出/批量移出仍只清理平台登记与索引，不删除或移动硬盘文件；二次确认弹窗保持不变。
- 前端 `CaseInfoPanel` 改为一次弹窗确认；`BulkCaseActionModal` / `SuspectDismissModal` 不再并发拉取并冻结逐案摘要，改为一次确认后提交 `caseIds`；API `bulkDismissCases(caseIds)` 校验非空并附带 `confirmed: true`。

### 4. 本机单人模式日志删除简化，远程仍保留令牌与版本锁

- `routes/teamCollab.ts`：`COLLAB_MODE=local` 且本机直连的日志删除不再要求 `confirmationId`，路由写当前版本号并打上内部 `localDirectConfirmed`；非直连 Agent/MCP 继续进入审批单，远程模式继续强制 `expectedRevision + operationId + confirmationId`。
- `caseLogService.ts` 仅在 `localDirectConfirmed === true` 且非远程时允许跳过一次性确认；仍写入删除版本、保留「已删除」恢复历史；`delete_case_log` 执行器转传该标记。
- `CaseLogPanel.tsx` 本机删除不再先 `baseline → POST /api/team-collab/confirmations`，不强制拉版本；保留行内二次确认弹窗。远程协作仍走版本核实与一次性确认。

### 5. 命令栏失败卡合并为「核实并重试」

- `CaseCommandBar.tsx` 移除「重试 / 核实 / 新号重发 / 关闭」四步失败卡操作：失败卡只保留「核实并重试」与「关闭」。
- 点击后先按原操作号调用 `api.getTaskByOperation`：已有任务则显示任务号/状态且不重发；权威确认未启动任务才生成新操作号替换原失败卡并重发同一冻结请求；回查失败不自动重发。

### 6. 避免同一次升级重复备份

- `modules/teamCollab/localStore.ts` 的 `ensureCollabLocalSchema(db, { skipBackup })` 支持跳过备份；`db.ts` 在内联结构升级已创建变更前备份时传 `{ skipBackup: preChangeBackupCreated }`，避免一次启动生成两份同源快照。

## 修改文件清单

- 服务端：`apps/server/src/db.ts`、`apps/server/src/modules/teamCollab/localStore.ts`、`apps/server/src/caseLogService.ts`、`apps/server/src/agentApprovalExecutors.ts`、`apps/server/src/routes/casesAndDashboard.ts`、`apps/server/src/routes/teamCollab.ts`。
- 前端：`apps/web/src/App.tsx`、`apps/web/src/api/casesAndDashboard.ts`、`apps/web/src/api/teamCollab.ts`、`apps/web/src/caseLogRecovery.ts`、`apps/web/src/components/CaseLogPanel.tsx`、`apps/web/src/components/CaseLogsView.tsx`、`apps/web/src/components/CaseLogExportControls.tsx`、`apps/web/src/components/CaseCommandBar.tsx`、`apps/web/src/components/CaseInfoPanel.tsx`、`apps/web/src/components/BulkCaseActionModal.tsx`、`apps/web/src/components/SuspectDismissModal.tsx`、`apps/web/src/components/CaseCardGrid.tsx`、`apps/web/src/components/TodayDashboard.tsx`。
- 测试：`apps/server/src/tests/collabLocalReviewFixes.test.ts`、`apps/server/src/tests/teamCollabRoutes.test.ts`、`apps/server/src/tests/dbPreMigrationBackup.test.ts`、`apps/web/src/caseLogCollab.test.ts`、`apps/web/src/caseLogTeam.test.ts`、`apps/web/src/caseReconcile.test.ts`、`apps/web/src/clientExportManifest.test.ts`、`apps/web/src/commandDraft.test.ts`、`apps/web/src/teamCollabApi.test.ts`。
- 文档：`docs/handover/HANDOVER_v0.174.md`、索引、`CHANGELOG.md`、`README.md`、`AGENTS.md`。

## 新增 / 变更接口与协议

- 增量兼容：`POST /api/case-audit/bulk-dismiss` 新增接受 `{ caseIds, confirmed: true }`（本机直连）；`POST /api/cases/:caseId/dismiss`、`DELETE /api/cases/:caseId` 本机直连只需 `confirmed: true`，缺少摘要时服务端生成；非直连仍要求 `impactDigest`。
- 增量兼容：`DELETE /api/cases/:caseId/logs/:logId` 本机直连只需 `operationId`（`expectedRevision` 由服务端补齐），远程仍要求完整三项；响应形态未变。
- 前端组件新增内部 props：`CaseLogExportControls.initialClientPlan / onInitialClientPlanConsumed`、`CaseLogPanel / CaseLogsView.initialClientExportPlan / onClientExportPlanConsumed`。
- 备注：`BulkDismissConfirmation` 前端类型被移除，`api.bulkDismissCases` 入参改为 `string[]`。

## 验证记录

- `pnpm build`：通过（shared / legal-mcp / collab-server / server / web）。
- `pnpm test:all`：服务端 **853/853**、前端 **310/310**、协作服务 **29/29**、MCP **4/4**、Python vendor **141/141**、执行计算 **1/1**、module7 PASS。
- 新增/更新回归：本机直连日志删除一次二次确认 HTTP 路由；非直连仍要求审批；同一次升级只生成一份变更前备份；日志内部标记与勾选入口；`clientVisible` 切换生成新操作号；本机移出/批量移出轻薄 API 与弹窗文案；自然语言导出预览透传；命令栏「核实并重试」源码断言。
- **隔离真实浏览器冒烟**（Playwright + Chrome headless，`CASE_STORAGE_ROOT` 位于 `/private/tmp/zh-demo-smoke-0174` 的新库，未触碰 3090 真实数据）5 项通过、console/pageerror 0：
  1. 首页正常加载，无全屏遮罩/对话框；
  2. 「管理 → 检查案卷目录」只读核对 1 案全部正常；
  3. 进入含双引号/单引号案名案件「办案日志」，内部记录显示「内部记录 · 不对客」；
  4. 通过真实 UI 预览并生成客户版 Word（案名 `冒烟"特殊字符'测试案`）：预览排除内部记录，Word 生成成功并写入「客户工作日志」；JPG 时间轴因本机缺少 `mqc-litigation-visual-redraw` 技能脚本而在界面明确报未生成/可补生成，未伪报成功；
  5. 本机日志行内二次确认删除成功，不再弹出确认令牌错误。
- 服务重启 3090 后复核 `/api/health` 与首页资源（见发布步骤记录）。

## 未测项与后续

- 完整 6 步人类 Demo 点击路径中的「粘贴判决书入卷与提醒」「首页/月历/排期查看庭期」「案内 AI 对话失败重试」本轮仍以自动化集成测试/源码回归覆盖为主，未在隔离浏览器中全人工点通；JPG 时间轴在本机因缺少技能脚本未生成，需在有该技能的部署环境复核。
- 真实微信小号收法院短信→后台识别→工作台确认归档链路仍待真机验证。
- Antigravity 明确延后的 C 类事项仍未动：远程 `GET /api/team-collab/operations/:operationId` 的 partial/rejected 细节、旧远程库 `workspace_key` 修复、全量故障注入/双机并发/断电恢复演练、`X-Litigation-Direct-User` 升级为每进程随机令牌。
- 若后续多人远程协作成为真实场景，再对本机直连放宽项重新加回强确认；本轮只针对 Demo 本地单人使用。
