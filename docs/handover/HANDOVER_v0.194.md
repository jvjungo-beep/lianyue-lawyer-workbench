# v0.194　工作台体验与可靠性整体整改（27 项审查 → 四路并行 → 独立复审 → ZCode 修订）

2026-12-29 · 基线 v0.193（`82adba1`） · 规格 `docs/WORKBENCH_UX_REMEDIATION_SPEC_v1.md`（Spec v1.0）

## 改动背景与思路

用户在 v0.193 后让 Codex 做了一轮整体体验与逻辑审查，发现 27 项问题（AI 工作状态不可信、断流/切页丢工作、草稿丢失、未立项待办、审批对象不可读、删除确认与回执重做等），建议暂缓新增功能、优先做以律师办案流程为中心的整改。本轮按用户指定流程推进：

1. **Codex 产出 Spec v1.0**（`docs/WORKBENCH_UX_REMEDIATION_SPEC_v1.md`，提交 `f67940d`），覆盖 27 项分级、批次、共用契约、逐项验收、Kimi 执行门禁、Antigravity 复核与 ZCode 整改约定。
2. **Kimi 3.1 Pro 首轮实施** 01–22 + 27a；随后 **Antigravity 独立复审**（REJECT：后端对抗 19/20 失败、Chrome 8/12 失败）并产出 `/tmp/antigravity-remediation-spec-v2.md`（Stage 0–4 逐项可勾选整改指令与 36 项对抗检查）。
3. **并行四路整改**（因单路 ZCode 5 小时过慢且 Codex 额度受限，协调者改为 4 个独立 worktree lane）：
   - Lane 1 `ux-security`（Codex，后由单 Codex 续跑）：Stage 0–2 安全/审批/删除确认/证据回执/私有草稿/DB 底座；
   - Lane 2 `ux-backend`（Codex WIP → Kimi 接手）：后台任务/会话/排期数据/建案/资料条件写/待补办回执；
   - Lane 3 `ux-web-core`（Codex WIP → Kimi 接手）：App 核心连续性/离开守卫/编辑器/会话与任务状态；
   - Lane 4 `ux-web-schedule`（Kimi）：排期日历/未立项/待办生命周期/共享只读/收件箱/提醒文案 UI。
4. 四路合并进整合分支并统一修复（证据回执接线、审批活动案件、第二轮 Kimi 审计 9 P1/5 P2、浅色主题下 4 组突兀黑底按钮，提交 `4950890`）。
5. 协调者尝试提交给 Codex 复审，但 Codex 5 小时额度再次耗尽；改为 **Antigravity 独立复审**统一提交 `4950890`，发现 6 个阻断项（R3-01～R3-06）与 3 个非阻断残留（R3-07～R3-09）。
6. **ZCode（DeepSeek）定向修订** R3-01～R3-08（提交 `1eb0cac`），修复证据回执请求同构/断回包恢复/持久化关闭、内联审批跨案阻断、首页 503 保留旧行、文件夹协作迁到私有草稿层、三处待办/转日志草稿接入，并扩展真实行为测试与隔离 Chrome 脚本；R3-09（TopBar 快速建案草稿/回查）按非阻断范围保留未修。

### 本轮范围与边界

- 本轮完整覆盖 Spec v2 **01–22 与 27a**，并修复第二轮审计新增项与 UI 深色按钮；**23–26、27b 按 Spec 仅设计未实施**（未新增回收站、归档案件库、统一任务入口或主动通知写入口）。
- 严格保持项目红线：`db.ts` 仅末尾幂等追加 7 张 `ux_*` 表（`ux_task_context`、`ux_task_reads`、`ux_task_approvals`、`ux_private_drafts`、`ux_approval_targets`、`ux_evidence_operations`、`ux_deadline_completions`）；旧库升级前 `VACUUM INTO` 私有备份 + 可读性检查；`index.ts` 不堆业务路由；N1–N8、无真实案卷/密钥/网络/模型/OCR/金助理/坚果云/3090 写入；SuperDoc 保持 `telemetry: { enabled: false }`；`dsh` 环境剥离 `DEEPSEEK_BASE_URL`；PRO 4000 OCR 协议与队列未动；仅桌面端。

## 修改文件清单

相对 v0.193 共 **150 个文件（新增 76 / 修改 74）**，核心新增与变更分组如下（其余为配套测试与隔离脚本）：

- 规格与交接：`docs/WORKBENCH_UX_REMEDIATION_SPEC_v1.md`（新增）、本交接与版本记录。
- 服务端安全与审批（Lane 1）：`apps/server/src/localApiGuard.ts`、`routes/system.ts`、`routes/casesAndDashboard.ts`、`routes/teamCollab.ts`、`routes/caseAnalysis.ts`、`agentApprovals.ts`、`agentApprovalExecutors.ts`、`caseTodosLogsBatchService.ts`、`caseManager.ts`、`sharedLedger.ts`、`workflowService.ts`、`docxExporter.ts`、`db.ts`、`dbMigrations.ts`；新增 `modules/system/privateScope.ts`、`privateDrafts.ts`、`approvalTargets.ts`；新增 `modules/caseAnalysis/evidenceOperations.ts`、`modules/caseManagement/deadlineDeletePreview.ts`、`deadlineCompletion.ts`；`packages/shared/src/workbenchAccess.ts` 与 `types.ts` 增量；`packages/legal-mcp/src/index.ts`。
- 服务端任务/排期/回执（Lane 2）：新增 `modules/system/chatRunService.ts`、`taskProgress.ts`、`taskOverview.ts`、`taskAccess.ts`、`taskReceipts.ts`、`modules/caseManagement/nextDeadline.ts`；修改 `routes/system.ts`、`routes/casesAndDashboard.ts`、`workflowService.ts`、`dshBridge.ts`、`intakeEngine.ts`、`sharedLedger.ts`、`deadlineCompletion.ts`。
- 前端核心（Lane 3）：新增 `caseConversationLoad.ts`、`caseCommandController.ts`、`commandPrefill.ts`、`commandReceipt.ts`、`frozenDraft.ts`、`lastThread.ts`、`leaveGuard.ts`、`privateDrafts.ts`、`useProtectedDraft.ts`、`useTaskRun.ts`、`taskStore.ts`、`readState.ts`、`profileDraftRecovery.ts`、`caseIntakeDraft.ts`、`approvalReview.ts`、`intakePendingState.ts`、`components/ApprovalTargetReview.tsx`、`components/EvidenceReceiptActions.tsx`、`components/TaskStatusMenu.tsx`、`components/CopilotDraft.tsx`；修改 `App.tsx`、`ChatWorkspace.tsx`、`CaseCommandBar.tsx`、`CaseTodosView.tsx`、`CaseLogsView.tsx`、`CaseTodosLogsWorkspace.tsx`、`CaseInfoPanel.tsx`、`CaseIntakeWizard.tsx`、`PreviewPane.tsx`、`SuperDocEditor.tsx`、`TopBar.tsx`、`TaskCenter.tsx`、`AgentApprovalCenter.tsx`、`api/*.ts` 等。
- 前端排期/待办/收件箱（Lane 4）：新增 `scheduleSources.ts`、`standaloneTodoActions.ts`、`deadlineCompletion.ts`、`components/StandaloneTodoActions.tsx`；修改 `TodayDashboard.tsx`、`TeamSchedulePage.tsx`、`DashboardMiniCalendar.tsx`、`scheduleProjection.ts`、`scheduleCalendar.ts`、`DeadlinesPanel.tsx`、`DeadlineEditorModal.tsx`、`DeadlineItemActions.tsx`、`deadlineActions.ts`、`GlobalIntakeModal.tsx`、`api/casesAndDashboard.ts`、`api/intake.ts`。
- 统一修改与 ZCode R3 修订（`4950890`、`1eb0cac`）：`App.tsx`（证据回执接线与空 `documentIds` 同构）、`CaseCommandBar.tsx`（证据卡恢复/关闭持久化/请求体）、`CaseTodosView.tsx`、`CaseLogsView.tsx`（内联审批传 `caseId`、移除未核对直拒）、`TodayDashboard.tsx`（503 保留旧行标旧、摘要来源分派、刷新失败反馈分离）、`FolderCollabPanel.tsx`（私有草稿层替代明文 localStorage、读取失败锁写/403 清旧内容）、`TeamSchedulePage.tsx`（重试失效与未排期事项）、`GlobalIntakeModal.tsx`（目录失败警告、单条移除确认、仅加待办逐项回执）、`DeadlinesPanel.tsx`/`DeadlineItemActions.tsx`/`ToLogConfirmDialog.tsx`（表单草稿与放弃确认）、浅色主题 4 组按钮（`CaseCardGrid.tsx`、`CaseContextBar.tsx`、`ChatThreadBar.tsx`、`TopBar.tsx`）。
- 测试与验证脚本：新增/扩展 `apps/server/scripts/test-workbench-ux-remediation.mts`、`apps/web/src/auditRound2Fixes.test.ts`、`caseConversationLoad.test.ts`、`commandPrefill.test.ts`、`commandReceipt.test.ts`、`deadlineCompletion.test.ts`、`deadlineActions.test.ts`、`intakePendingState.test.ts`、`lastThread.test.ts`、`leaveGuard.test.ts`、`privateDrafts.test.ts`、`profileDraftRecovery.test.ts`、`readState.test.ts`、`scheduleSources.test.ts`、`sharedDeadlineEdit.test.ts`、`standaloneTodoActions.test.ts`、`taskStatusMenu.test.ts`、`taskStore.test.ts`、`todosLogsDraft.test.ts`、`useTaskRun.test.ts`、`workbenchSessionGuard.test.ts` 及服务端 `workbenchAccess.test.ts`、`privateDrafts.test.ts`、`approvalTargetExecution.test.ts`、`evidenceOperations.test.ts`、`taskOverview.test.ts`、`workbenchUxSchema.test.ts`、`chatRunRecovery.test.ts`、`dashboardSources.test.ts`、`caseCreateLookup.test.ts`、`deadlineCompletionReceipt.test.ts`、`evidenceListExport.test.ts` 等。

## 新增/变更接口

- 新增 `ux_*` 本地侧表 7 张（见上），`db.ts` 末尾增量迁移；旧库升级先备份再迁移，失败不改库。
- 新增/增强工作台私有接口：`/api/workbench/drafts*`（列表仅摘要、事务内乐观锁保存/结算）、`/api/tasks/overview`、`/api/tasks/:id/seen|progress|cancel`、`/api/tasks/by-operation/:operationId`、`/api/agent-approvals` 列表/明细/决定（会话+对象核对凭证+一次性核销）、`/api/deadlines/:id/delete-preview`、`/api/deadlines/:id/completions/:operationId`、`/api/cases/:caseId/export/evidence-list/operations/:operationId`、`/api/cases/create-operations/:operationId`、`/api/folder-collab`（沿用现有文件夹协作接口）。
- 行为变更：所有上述工作台私有接口要求 HttpOnly 工作台会话 Cookie + CSRF 头与署名分区；代理高危删除需走审批（`APPROVAL_REQUIRED`/审批单），人工删除/批量删除需对象预览与确认凭证；证据清单按原操作号只读核实、仅在明确 `not_applied` 时允许原号原载荷重试；任务后台执行脱离网页连接，断流/切页不取消；`TodayDashboard` 503 保留旧行并标旧；`FolderCollabPanel` 草稿走私有草稿层，不再写 localStorage；4 组深色按钮改浅色主题。

## 已实测项

- **`pnpm build`**：exit 0（shared / legal-mcp / collab-server / server / web；主工作树最终首页资源 `assets/index-CTm9F27E.js`）。
- **`pnpm test:all`**：exit 0；服务端 **1133/1133**、前端 **540/540**、协作 **69/69**、法律 MCP **6/6**、委托生成器 **143/143** + 执行计算 1/1、module7 `RESULT: PASS`。
- **隔离 Chrome 脚本** `apps/server/scripts/test-workbench-ux-remediation.mts`（临时数据根/随机回环端口/全新 Chrome Profile/虚构数据/替身；不触碰真实 3090）：exit 0，20 项通过、1 项未测（A1 真实 600 秒等待按任务约定未跑，明确标 `untested`）：A2 任务切页恢复、B1 草稿隔离与快捷预填取消、C1 未立项七条全量与改期/二次确认删除、06 迷你月历与月视图未立项、D1-intake 待补办失败/空/重试、D1-approval 审批对象快照与二次确认、05 来源缺口、15–17 办结/派生/恢复、27a 提醒边界披露、19 向导草稿恢复、08 证据生成与文件列表 503 不重写、03 TXT 离开守卫，以及 **R3-01～R3-07** 全部行为场景通过。
- **Antigravity 独立复审**：首轮复审（REJECT）与统一提交 `4950890` 复审（6 阻断项 R3-01～R3-06 + 3 残留），Codex 隔离测试 `not ok 617` 已核实为临时副本缺 `.git` 所致（真实仓库下 `logBackup.test.ts` 9/9 通过）。
- **Codex 额度说明**：本轮仅使用单个 Codex，但两次均触及 5 小时/会话额度；第一次复审未完成，未产生可用复审结论，已停止并改由 Antigravity 独立复审；后续未再并行多个 Codex。
- **本机 3090 重启与核对**：旧进程优雅退出超时后强制终止并释放旧锁；从主工作树用 v0.194 构建重启成功。`GET /api/health` 返回 `{"ok":true,"storageRoot":"/Volumes/external 4t/自研harness","engine":"dsh","model":"Qwen4-35B-A3B-uncensored-NVFP4"}`；首页 200 并加载 `assets/index-CTm9F27E.js`（静态资源 200）；启动日志保存在私有 `~/.litigation-harness/logs/3090-v0194.log`（`0600`，未输出启动票据）。

## 未测项与遗留风险

- **A1 真实 600 秒等待**：未在最终轮运行（Kimi 首轮曾于其分支跑过 600007ms 通过，但最终合并提交未复跑），标未测。
- **真实桌面/富文本**：SuperDoc 真 Word 富文本脏编辑与 409 冲突 Chrome 未驱动真实 Canvas；MD/DOCX/SuperDoc/旧 DOC 全格式故障路径未逐项 Chrome 验证。
- **收件箱局部失败**：`GlobalIntakeModal` 目录 503 与仅加待办部分失败的 Chrome 交互未单独脚本化（代码与单测覆盖，NEW-07/08 代码审查通过）。
- **R3-09（非阻断 P2）**：`TopBar.tsx` 快速建案仍为独立内存表单，未接入向导草稿与未知结果回查；建议后续统一收敛到 `CaseIntakeWizard`。
- **23–26、27b**：仅完成设计，需产品确认归档案件库权限、回收站恢复规则、统一任务入口与主动提醒机制后再实施。
- **真实业务数据/模型/OCR/坚果云/外置盘/双机同步**：本轮全程隔离替身，未触碰真实环境；AI 真实模型回合与共享总控真实写次数未做端到端验收。
- **Codex 复审**：用户指定 Codex 审查步骤因额度耗尽未完成，已由 Antigravity 独立复审 + ZCode（DeepSeek）修订闭环替代；Codex 重置后如需可再做一次单 Codex 终审。
