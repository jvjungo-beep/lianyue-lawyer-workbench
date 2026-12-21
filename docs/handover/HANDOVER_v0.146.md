# 交接文档 v0.146（2026-12-20）

**主题**：全面修复 v0.145 实测暴露的 6 项逻辑/守卫/解析漏洞与 2 项 UI 细节，并强制落地「设置上诉期提醒必须先与用户确认实际收到/送达判决书日期（严禁按落款日期或起诉状收件日起算）」。

## 一、改动背景与问题清单

基于上一轮对 v0.145 的真实 Chromium Playwright、10 组真实 `qwen3.8-flash` 探针与边界反例探测，共定位并修复以下问题：

1. **【P0】中院二审/再审判决案号过滤失灵**（`appealCandidate.ts`）：旧正则排除数字和空白，导致 `（2026）粤03民终83号`、`（2026）粤 03 民终 83 号`、`（2026）粤03民再12号` 及正文「本院二审审理查明」被误判为一审并生成上诉期。
2. **【P0】把判决书内「收到起诉状」日期误当判决书送达日**（`appealCandidate.ts`）：旧 `extractExplicitReceiptDate` 匹配全文任意 `YYYY年MM月DD日收到`，将「本院于2026年10月15日收到原告起诉状」错算为 `2026-10-30` 上诉届满日。
3. **【P0】LLM 绕过终审拦截与收到日确认**：旧 `commandRouter.ts` 仅在 `clarify` 分支调用规则引擎，导致真实模型对「收到二审终审判决，设置15日上诉期待办」强行输出 `intent: "create"`，或未获确认收到日时自行按当天推算。
4. **【P0 新规则】强制确认收到/送达判决书日期（勿填落款日期）**：缺少明确绑定判决书的实际收到/送达日期时，不再默默按今天或落款日期计算届满日——聊天入口必须 `clarify` 并打开「实际收到/送达判决书日期确认器」；微信与跨案投递文书入口改为生成当天 `【待确认送达日】核对一审判决收到日期并设置上诉期` 提醒并明确警示勿用落款日期。
5. **【P1】刑事一审提醒天数与 `parseDshJsonObject` 容错**：`workflowService.ts` 区分刑事 `[7, 3, 1]`、民事/行政 `[10, 5, 3, 1]`、`待确认送达日` 为 `[]`；`parseDshJsonObject` 改为括号配平提取首个 JSON 对象，防止模型在 JSON 后追加说明文字导致崩回 `case-qa`。
6. **【P2 UI】样式与状态细节**：为 `.field-control` / `.select-control` 补默认内边距并消除聚焦双层红框；`applyPlan` 在非 `clarify` 时关闭旧的 `manual` 表单；`DeadlinesPanel` 仅在无外层 toast 时自发 `onNotify`，避免重复提示；二审/终审拦截时不展开新增表单。

## 二、修改文件清单

- `apps/server/src/appealCandidate.ts`：重构 `isFinalOrAppealJudgmentDoc`（NFKC 去空白 + 放行数字/字母法院代字 + `本院二审/二审审理/不得上诉/维持原判`）、严格版 `extractExplicitReceiptDate`（排斥 `起诉状/证据/材料/裁定/传票` 等非判决文书与 `宣判/落款` 日期，支持简短口语 `今天/昨天/前天收到`）、新增 `isCriminalAppealJudgment`、`receiptDateConfirmed`、`APPEAL_CONFIRM_RECEIPT_MESSAGE`、`FINAL_JUDGMENT_NO_APPEAL_MESSAGE`。
- `skills/case-command/SKILL.md`：写入终审禁建上诉期、一审缺实际收到日必须 `clarify`、严禁按落款日期起算、刑/民提醒天数规则。
- `apps/server/src/commandRouter.ts`：`readDeadlinePlan` 对模型 `create` 分支增加确定性终审拦截、未确认收到日拦截及明示收到日重算归一化；口语「今天拿到一审判决书了」在非否定非问答场景下提升至 `deadline`；`parseDshJsonObject` 改为 `extractFirstJsonObject` 配平提取。
- `apps/server/src/workflowService.ts`：拓宽 `reminderDays` 入参，`上诉` 按 `待确认送达日 → []`、`刑事 → [7, 3, 1]`、其他 `→ [10, 5, 3, 1]`。
- `apps/server/src/wechatChannel/store.ts` / `documentIntake.ts` / `courtArchive.ts`：透传 `receiptDateConfirmed` 与 `isCriminal`，区分 `:due:` / `:confirm:` 幂等键，在单份回执与整批汇总文案中明确提示确认实际收到日期（勿用落款日期）。
- `apps/web/src/styles.css`：`.field-control` / `.select-control` 在 `@layer components` 增加默认 `padding: 0.375rem 0.625rem`，并在 `:focus-visible` 消除重复红 `outline`。
- `apps/web/src/App.tsx`：按终审拦截 / 待确认收到判决书日期 / 常规补充日期区分 toast 文案。
- `apps/web/src/components/DeadlinesPanel.tsx`：新增「实际收到/送达判决书日期（勿填落款日期）」确认计算器（民/行 +15 日 vs 刑 +10 日、`今天收到` 快捷钮、实时预览届满日、可切直接填写确切届满日）；在 `上诉` 草稿卡显示核对基准日警告；非 `clarify` 时 `setManual(undefined)` 收起旧表单；去重 `onNotify`。
- `apps/server/src/tests/appealCandidate.test.ts` 与 `apps/server/src/tests/commandRouter.test.ts`：覆盖上述全部真实反例与 `parseDshJsonObject` 尾随文本测试。

## 三、已实测项与未测项

### 已实测通过
- 全量 `pnpm build && pnpm test:all`（`task-652`）exit 0：
  - 服务端：**598/598 pass**；Web：**118/118 pass**；MCP：**4/4 pass**；Python 生成器：**140/140 OK**；执行计算表：**1/1 pass**。
- 尾随 JSON / 旧表单收起 / 日期聚焦框二次修复后（`task-687`）：`server` & `web` 构建 exit 0（最新前端产物 `assets/index-DOI1sC5R.js`），`commandRouter.test.ts` + `appealCandidate.test.ts` 与 Web **118/118 pass**。
- 3090 服务重启核验：`GET /api/health` 正常、加载 `assets/index-DOI1sC5R.js`、服务日志零 `[commandRouter]` 解析报错。
- 真实 `qwen3.8-flash` 探针矩阵（`task-667` + `task-698`）：
  - 一审缺收到日 / 刑事一审缺收到日 / 口语「今天拿到龙岗法院的一审判决书了」→ 均返回 `clarify` 要求先确认实际收到/送达判决书日期；
  - 一审明示绝对收到日（`2026-12-10`，连续两次复测）→ 均返回 `2026-12-25` + `[10, 5, 3, 1]`；
  - 一审明示今天收到（`2026-12-20`）→ `2027-01-04` + `[10, 5, 3, 1]`；
  - 刑事一审明示日期误写 15 日 → 强制修正为 10 日（`2026-12-20`）+ `[7, 3, 1]`；
  - 中院二审 `（2026）粤03民终83号` / `二审终审判决` → 确定性拦截并返回说明；
  - 阅读提问（`doc-deep-read`）、否定语（`case-qa`）、保全无日期（`clarify` 不推算）全部符合红线。
- 真实 Chromium Playwright 验收（`task-668` + `task-699`，并逐张目视检查截图）：
  - 确认器未选收到日时 `确认写入` 禁用，选择 `2026-12-10` 后实时计算 `2026-12-25` 并启用按钮；
  - `.field-control` 内边距 `10px / 6px`，日期输入框聚焦 `outlineStyle: none`（无双层红框）；
  - 新 `create` 草稿到来时自动关闭旧 `manual` 表单，草稿卡含「勿填落款日期」黄色提醒条；
  - 三栏展开（右侧 PDF 预览窗打开）`1440×900` 与 `1280×800` 下表单均无横向溢出（`formScrollW === formClientW`），零控制台错误、零 `pageerror`。

### 未测项与已知轻微问题
- `1280×800` 三栏全展开时，中栏再拆左右双栏后单列宽度约 `209px`，标题「待事项 / 办案工作日志」会紧密折行（无溢出裁切）；后续可在窄中栏引入 CSS `@container` 自动改为上下堆叠。
- 尚未在浏览器 GUI 中实际点击 `确认写入` 向真实库写入一条测试记录（已用隔离临时 SQLite 验证落库与幂等），也未用真实微信法院短信推送一份真实一审判决 PDF 做真机收件联调。

## 四、遗留事项

- 梁建忠案（`case_64022445`）历史重复 `法院文书` 行 `dl_c62bbfd1-8` 与 `dl_58b20771-2` 仍保留待用户确认清理。
