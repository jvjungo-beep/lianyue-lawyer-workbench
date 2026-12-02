# v0.80 交接文档：微信法院文书的远程 OCR 兜底与明示日期自动入待办

日期 2026-12-02。基于 v0.79（`9f79e0c`）。开发期间并行会话依次推进到 v0.77、v0.79（跳过 v0.78），为避免版本号倒挂本轮改用 v0.80，未重写对方提交。

## 背景与用户确认的边界

用户提出：扫描件 PDF（本地文字层为空）自动提交远程 MinerU 解析后汇总摘要发回微信；法院文书自动关联案件并综合分析；开庭传票自动计入待办；查封／财产保全结果告知书自动记录案号、保全内容、到期时间并计入待办；并「补全 skill」。

用户明确确认 AGENTS.md 的「禁止推算法定保全期限」边界：**财产保全结果告知书上都会写保全到期日期，有明示值就记入待办；没有明示就不猜**。用户补充的「银行账户 1 年、股权 2 年、不动产 3 年」仅作财产类型识别背景，**不作为推算依据落账**。这是用户对 v0.39「AI 只生成候选、期限由律师确认」的定向放宽（仅放宽「有明示值时自动落账」），「不推算」红线保持不变。

## 可行性结论（三块调研）

| 能力 | 结论 |
|---|---|
| 远程 MinerU | `parsePdfWithMineru(buffer, fileName)` 自带 `mineruQueue` 并发=1、逐页分片（每 job 1 页）、19MiB 上限、`allowCloudModels` 守卫；**直接复用**，不自写队列/分片。最长 10 分钟，故必须后台异步，不能阻塞微信长轮询或塞进 20s 超时包装。 |
| 文书/待办 | `docParser` 不做分类（只出正文页）；分类与案号抽取靠模型 `json_object`。`createDeadline(DeadlineInput)` 支持 `eventType/eventDate/eventTime/place/propertySummary/preservationCourt/operationId`；`reminderDays()` 自动给保全 `[30,15,7,1]`、开庭 `[7,1]`。案件关联用规范化案号唯一命中，歧义/零命中不猜。既有 `businessControlImport.ts:543` 已有「未明确保全到期日 → skipReason 不落库」的成熟范式。 |
| Skill | 内置 `skills/` 自动扫描，`SKILL.md` 是扁平 frontmatter + 自由 Markdown；加载器只读文本不执行代码。因此所有 OCR/关联/写待办都在服务端，skill 正文作为结构化抽取模型的 system prompt（用 `getSkillWithBody()` 读取），真正驱动抽取行为。 |

## 设计

1. **异步调度**：`handleWechatCommand` 的 `/归档`／URL 分支下载成功后不再同步跑摘要，返回 `deferredIntake`；`service.handleWechatIncomingMessage` 用 `void runDocumentIntake(...)` 启动后台任务，微信立即收到「已下载…正在识别，稍后单独发结果」。回执不因 OCR 阻塞。
2. **`documentIntake.ts`（新）**：
   - 先把下载文件复制到 `wechat-inbox/intake/` 临时副本，避免用户「确认」时 `incoming → confirmed` 的 rename 竞态；完成后删除。
   - 正文：本地 `parseDocumentFile({skipVision:true, preferRawText:true})` 优先；**仅当正文为空且为 PDF、云端开关与 Key 可用**时 `parsePdfWithMineru()` 兜底（复用队列/分片/隐私守卫），返回 `usedOcr` 标记。
   - 结构化抽取：`getSkillWithBody('wechat-court-document')?.body` 作 system prompt，`createModelClient + json_object` 一次输出 `docType / caseNumber / court / parties / hearing / preservation.explicitExpiryDate / relationAnalysis / summary`。skill 缺失时有内置兜底提示词。
   - **代码级二次校验**：`verifyExplicitDate()` 要求模型给出的日期真的以 ISO 或中文日期形式出现在正文里；否则丢弃（防幻觉/推算）。开庭日期同样校验。
   - 案件关联：`normalizeCaseNumber` 规范化后唯一命中 `listCases()`；歧义或零命中 → 不落待办、标「待律师指定」。
   - 待办：`eventType:'开庭'`（明示庭期 + 唯一案件）、`eventType:'保全到期'`（**明示到期日** + 唯一案件，`notes` 记录案号/保全内容/到期日与「文书明示」），`operationId` 用 `wechat-intake:<hash>:hearing|preservation:<date>` 幂等。到期日缺失 → 不调用 `createDeadline`，回「待律师确认」。
   - 回执：一条纯文本（`sendText`，上限 1200 字）：摘要 + 文书类型 + 关联案件 + 与本案关联 + 已登记待办 / 待确认项 + 红线说明。
   - 结果写回 `downloadedFiles[].summary` 与 `documentAnalysis`；`pendingArchives` 同步写入，确认后由 `confirmArchive` 带入。
3. **`skills/wechat-court-document/SKILL.md`（新）**：定义输出 JSON schema 与红线（明示到期日、绝不按 1/2/3 年推算、案号照抄不补全、歧义不猜、只输出事实）。
4. **状态类型**：`DocumentAnalysis` 放 `packages/shared/types.ts`，`WechatDownloadedFile` 与 `PendingArchive` 增加 `documentAnalysis?`；前端卡片展示识别结果摘要。
5. **历史文件补发**：`sendFileSummaryToWechat()` 保留本地文字层同步摘要；扫描件（摘要为空）改为调度同一个后台任务，回「已提交远程 OCR，结果稍后发到微信」。

## 文件与接口

| 文件 | 改动 |
| --- | --- |
| `apps/server/src/wechatChannel/documentIntake.ts` | 新增：后台识别全流程、`verifyExplicitDate`、`matchUniqueCase`、待办写入、回执拼装、状态回写。 |
| `apps/server/src/wechatChannel/commandAdapter.ts` | 下载分支改为返回 `deferredIntake`；`ConfirmedFile` 带 `documentAnalysis`。 |
| `apps/server/src/wechatChannel/service.ts` | `appendDownloadedFile` 持久化 `documentAnalysis`；`handleWechatIncomingMessage` 启动后台任务。 |
| `apps/server/src/wechatChannel/fileDelivery.ts` | `sendFileSummaryToWechat` 扫描件改走后台识别。 |
| `apps/server/src/wechatChannel/store.ts` / `packages/shared/src/types.ts` | 新增 `DocumentAnalysis` 与字段。 |
| `apps/web/src/components/WechatAssistantCard.tsx` | 卡片显示识别类型、关联案件、待办条数与待确认项。 |
| `skills/wechat-court-document/SKILL.md` | 新增 skill。 |
| `apps/server/src/tests/wechatDocumentIntake.test.ts` | 新增 6 项回归。 |
| `apps/server/src/tests/wechatFileDelivery.test.ts` / `wechatFileSummary.test.ts` | 下载链路改异步后同步更新断言。 |

**无新增 HTTP 接口**：沿用 `POST /api/wechat/files/:id/summary`（历史文件补发）与既有下载指令。

## 验证记录

- `npx pnpm build` 四包全量构建通过。
- `npx pnpm test:all` **508 项全绿**：服务端 323、Web 73、法律 MCP 3、Python 生成器 108、执行金额表 1。上一版的 3 项金助理测试失败已由并行会话修复，本轮无回归。
- 微信相关 63 项独立跑测全绿，含 6 项新回归：明示到期日校验、开庭传票自动落待办、保全明示到期日自动落待办、**未明示到期日（只有「三年」）不落待办**、案号歧义不猜、扫描件 OCR 来源标注与状态回写。
- 3090 重启后 `/api/wechat/status` 为 `online` / `bound: true`，历史发票仍在，`documentAnalysis` 字段可用（尚未跑过新识别故为空，符合预期）。

## 新发现的坑或约束

1. MinerU 单任务最长 10 分钟且 `mineruQueue` 全局并发=1，**绝不能**放进 `buildFileSummary` 的 20s `withTimeout`（会静默截断但仍占队列）；本轮改为 fire-and-forget 后台任务。
2. 下载文件在 `incoming/`，用户「确认」会 rename 到 `confirmed/`，后台任务必须先用临时副本，否则路径失效。
3. 模型可能给出正文里不存在的到期日（幻觉／按财产类型推算）；仅靠 skill 提示词不够，必须 `verifyExplicitDate()` 在正文里做二次校验。
4. `createDeadline` 无 `sourceKind` 入参（由 `operationId` 派生）；`eventType` 统一 `'开庭'` / `'保全到期'`，不要用规则解析器的 `'查封续期'`。
5. 用户对 v0.39「AI 只生成候选」做了定向放宽（明示值自动落账），但「不推算」红线不变；后续任何改动不得引入按财产类型/起算日计算到期日。

## 未测项与遗留

1. **真实 MinerU 云端调用未实机跑**：需要一张无文字层的扫描件 PDF 与有效 MinerU Key；为避免占用唯一并发槽与产生噪音回执，本轮未主动触发。后台调度、失败降级与红线逻辑由单测覆盖。
2. **真实微信重发法院文书的端到端**尚未由用户重发验证。建议用一张开庭传票和一张财产保全结果告知书各发一次，核对是否自动关联到唯一案件并写入对应待办。
3. 案件关联目前只按规范化案号唯一命中；零命中时即使文书含当事人姓名也标待确认，不做当事人兜底（避免猜）。如需放宽可复用 `deterministicPreMatch()` 的 parties 分支，但仍应保留人工确认。
4. iLink 媒体发送仍未实现（按约定不做）；本轮仍是文本回执。
5. 本轮只做本地提交，未推送远端（等用户明确指示）。
