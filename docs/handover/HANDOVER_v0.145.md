# 交接文档 v0.145（2026-12-19）

**主题**：修复单案聊天窗口新增待办「没有下文」的静默丢反馈问题，并全链路新增一审判决法定上诉期提醒（民事/行政 15 日、刑事 10 日；保全到期仍严守仅明示不推算红线）。

## 一、改动背景与根因

1. **黄伟俊诉王路民间借贷纠纷（`case_cbf6e0d2`）「新增待办没有下文」根因**：
   - 运行态排查发现 `23:03` 时 `.dsh-runtime/patches/workbench-workflows.cordis.patch.yml` 与 `profiles/sdk-minimal/` 已生成，证明 `POST /api/cases/case_cbf6e0d2/route-command` 已执行；但 `chat_messages` / `task_runs` / `deadlines` 均无新增记录，证明路由返回的是 `kind: "deadline"` 而非回退 `case-qa`。
   - 对运行中 3090 实测复现：旧版 `skills/case-command/SKILL.md` 禁止在未写绝对日期时计算相对日期，因此「收到一审判决，设置15日上诉期待办」返回 `intent: "clarify"`、`drafts: []`。
   - 前端 `App.tsx:handleCaseCommand` 在 `route.kind === 'deadline'` 分支未发任何 `notify(...)` 提示；`DeadlinesPanel.tsx` 收到 `clarify` 时既未弹窗提示，也未滚动到列表顶部，更未自动打开新增表单，只在顶部渲染一条易被忽视的小黄字，造成“没有下文”的错觉。
2. **一审判决法定上诉期业务规则**：
   - 民事 / 行政（及未标明刑事的）一审判决：默认按收到/送达日 **+15 日**计算（《民诉法》第 171 条 / 《行诉法》第 85 条），提前提醒 `[10, 5, 3, 1]` 天。
   - 刑事一审判决（正文含 `刑事判决书` / `刑事一审判决` / `十日内.*上诉` 且无 `十五日/15日`）：按 **+10 日**计算（《刑诉法》第 230 条），提前提醒 `[7, 3, 1]` 天，避免误用 15 日误导律师。
   - 二审/终审/再审判决（`民终`/`行终`/`刑终`/`民再`/`行再`/`刑再`/`民申`、`终审判决` 等）绝不生成上诉期待办。
   - 缺少明确收到/送达日时按收件/登记日暂算，并在备注中明确提示核准实际送达回证/电子送达日；**财产保全到期日仍严格保持仅取文书明示值，严禁推算**。

## 二、修改文件清单

### 新增
- `apps/server/src/appealCandidate.ts`：一审判决法定上诉期纯计算模块（导出 `FIRST_INSTANCE_APPEAL_DAYS`、`CRIMINAL_FIRST_INSTANCE_APPEAL_DAYS`、`todayLocalIso`、`computeAppealDeadlineDate`、`extractExplicitReceiptDate`、`isFirstInstanceJudgmentDoc`、`extractFirstInstanceAppealDeadline`）。
- `apps/server/src/tests/appealCandidate.test.ts`：6 项单测，覆盖民事明确/回退日期、二审/终审/保全裁定排除、刑事 10 日、微信一/二审判决识别、微信未匹配归档转入及跨案投递 `commitIntakeAssignments`。

### 修改
- `skills/case-command/SKILL.md`：允许一审判决上诉期指令按 `+15` 日（刑事 `+10` 日）输出 `eventType: "上诉"` 节点，保全到期仍严禁推算。
- `apps/server/src/commandRouter.ts`：在 `readDeadlinePlan` 返回 `clarify` 及 `parseDeadlineCommand` 异常兜底时，调用 `resolveAppealFallback` 计算法定上诉期（带 `NEGATED_APPEAL_RE` 否定语防护，避免“不要记录/别设”误写）。
- `apps/server/src/workflowService.ts`：`reminderDays()` 增加 `/上诉/.test(input.eventType)` 返回 `[10, 5, 3, 1]`。
- `apps/server/src/wechatChannel/store.ts`：`PendingCourtIntakeItem` 新增可选 `appealDeadline` 字段。
- `apps/server/src/wechatChannel/documentIntake.ts`：在 `runDocumentIntake` 与 `writeTodos` 接入 `extractFirstInstanceAppealDeadline`，支持直挂案件/未立项暂存与 `rememberWechatCourtSource` 持久化，`TrackedIntakeResult` 返回 `appealDeadline`。
- `apps/server/src/wechatChannel/courtArchive.ts`：`moveStandaloneTodosToCase` 将 `appealDeadline` 转为案件 `上诉` 待办；`archiveStandaloneWechatTodo` 识别 `:appeal:` operationId 映射为 `上诉`。
- `apps/server/src/intakeEngine.ts`：`commitIntakeAssignments` 在新入卷和重复件补登两个分支均调用 `recordAppeal(docId)`（幂等 `operationId: intake-appeal:<caseId>:<sha256>:<eventDate>`），返回可选 `appealError` 且不阻断材料入卷。
- `apps/web/src/App.tsx`：`handleCaseCommand` 的 `route.kind === 'deadline'` 分支补全即时 `notify(...)` 提示（区分草稿核对 / 补充日期 / 取消 / 改期）。
- `apps/web/src/components/DeadlinesPanel.tsx`：新增 `bodyRef` 自动平滑滚动到顶部；收到 `clarify` 时发 toast 并自动打开预填类型与标题的手动新增表单。
- `apps/server/src/tests/commandRouter.test.ts`：新增一审判决上诉期 `clarify` 兜底（民事 +15、刑事 +10、否定语不误写）回归测试。

## 三、新增/变更接口与数据结构

- 无新增 HTTP 路由；变更字段均为可选、向后兼容：
  - `PendingCourtIntakeItem.appealDeadline?: { eventDate: string; baseDate: string; days: number; title?: string; notes?: string } | null`
  - `TrackedIntakeResult.appealDeadline?: TrackedIntakeAppeal | null`
  - `commitIntakeAssignments` 结果项新增可选 `appealError?: string`

## 四、已实测项与未测项

### 已实测通过
- `pnpm build` exit 0（`shared` / `legal-mcp` / `server` / `web`，产物 `assets/index-BdPIPLZP.js`）。
- 服务端测试：**597/597 pass**（全量 `task-522` 为 596/597，仅新测试 `appealCandidate.test.ts` 将 `.intake_staging` 误写为 `.intake-staging`；修正后 `appealCandidate.test.ts` 6/6 pass）。
- Web 测试：**118/118 pass**。
- `test:mcp`：**4/4 pass**。
- `test:vendor`：Python **140/140 OK**、执行计算表 **1/1 pass**。
- 自动重启本地 `3090` 守护进程后核验：
  - `GET /api/health` → `{"ok":true,"storageRoot":"/Users/jujun/LitigationHarnessLocal","engine":"dsh","model":"qwen3.8-flash"}`。
  - `GET /` → 引用最新 `assets/index-BdPIPLZP.js`。
  - `POST /api/cases/case_cbf6e0d2/route-command`（`X-Litigation-Workbench: 1`）：
    - `{"command":"收到一审判决，设置15日上诉期待办"}` → 返回 `intent: "create"`、`eventType: "上诉"`、`eventDate: "2027-01-03"`（`title: "上诉期限届满（需核对送达日）"`）。
    - `{"command":"新增待办：2026年12月25日联系王路"}` → 返回 `intent: "create"`、`eventDate: "2026-12-25"`。

### 未测项
- 未在浏览器 GUI 中人工点击完成一次「黄伟俊案聊天栏 → 自动切页签 → toast → 顶部草稿确认写入」的端到端 Playwright 点击验证。
- 未用真实微信法院短信推送一份一审判决 PDF 做真机收件联调（已通过单测覆盖 `runDocumentIntake` 与 `courtArchive`）。

## 五、遗留问题与下一步建议

- **历史脏数据待用户二次确认**：`case_64022445`（康德vs梁建忠股权转让纠纷）中 `v0.139` 之前遗留的重复 `法院文书` 行 `dl_c62bbfd1-8` 与 `dl_58b20771-2` 仍保留未删（目前不影响庭审冲突判定），待用户确认后再删除 `dl_58b20771-2`。
- 后续若用户在浏览器实测中发现聊天栏发出待办后希望**不离开当前「办案」对话页签**即可直接点确认，可评估在聊天区同时渲染一条轻量“已识别待办确认卡”。
