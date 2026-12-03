# v0.113 微信法院短信自动下载、整批询问归档与可配置暂未归档目录

验收日期为 2026-12-03，基线为 v0.112。用户提出：通过微信发送法院短信后，Agent 应自动下载文书；匹配到案号时询问是否归档到该案文件夹，并自动列入待办；匹配不到案号时询问怎么处理；用户回复「放到暂未归档」后放入暂存文件夹，待办默认要设立。随后补充两条口径：

1. **同一条法院短信只可能是同一个案件的档案**，整批只问一次，不逐份询问；
2. **暂未归档目录在初始设置时询问**；**不要用正则抓开庭时间**，改用 DSH 同源 AI 做自然语义理解，能不用正则的地方尽量不用。

## 一、最终交互

| 场景 | 微信回执 | 待办 |
| --- | --- | --- |
| 收到含 zxfw 链接的短信 | 服务端直接下载并保留整批 PDF，不再先问「确认」 | — |
| 整批识别完成、案号精确匹配 | 一条汇总：「本批 N 份文书匹配到案件 X（案号），建议归档到…；是否归档？」 | 案件下开庭/保全待办 + 当天「处理法院文书」待办 |
| 仅当事人疑似匹配 | 「未匹配到案件号，仅按当事人疑似 X；请指定案件或回复暂未归档」 | 先登记未立项待办，不挂疑似案件 |
| 完全未匹配 | 「未匹配到案件号；请指定案件或回复暂未归档」 | 未立项待办（当天） |
| 回复「归档」 | 整批复制到目标案件，每份按文书类型落建议目录并登记材料 | 保留 |
| 回复「归档到X案」 | 按案件名/案号解析后整批归档 | 未立项待办转为案件待办 |
| 回复「暂未归档 / 暂存 / 放到暂未归档」 | 整批复制到设置中的暂存目录 | 保留 |
| 回复「取消」 | 清空本次选择，文件和待办保留 | 保留 |
| 分析未完成时回复 | 「仍在识别，全部完成后统一询问」 | — |
| 无关消息 | 继续交给 dsh agent，待决策状态保留 | — |

工作台 v0.81 的「案号精准匹配自动归档」规则不变；本版只改微信端。

## 二、暂未归档目录

- 新增运行时设置 `unarchivedFolderPath`，默认 `<CASE_STORAGE_ROOT>/.intake_staging/暂未归档`（隐藏目录，扫描器天然跳过）。
- `LedgerOnboarding` 首次初始化台账时增加「暂未归档暂存目录」选择器，预填默认路径，确认后通过现有 `PATCH /api/settings` 保存。
- 设置 → 本机环境 → 本机存储与办公组件增加同一路径输入框 + 文件夹选择器，可随时修改。
- 若设置成案卷根目录或其上级目录，API 返回 400；扫描器（本地 AI 扫描、增量扫描、候选列表）统一跳过该目录及其子目录，避免把暂存 PDF 误识别成案件。
- 类型放在新文件 `packages/shared/src/courtIntakeSettings.ts`，不修改 v0.110～v0.112 已提交的 `types.ts`。

## 三、实现

### 1. 确定性下载与整批状态

- `commandAdapter.ts`：普通文本在交给 dsh agent **之前**先识别 zxfw 链接；法院短信自动 `confirmArchiveBatch` 保留整批 PDF，返回 `downloadedFiles` 与带 `batchId + trackDecision` 的 `deferredIntakes`。
- `store.ts`：新增按发送人隔离的 `pendingCourtIntakes` 批次数组；批次包含 items、整批状态（`analyzing / awaiting_decision`）、目标案件、问题文本；解绑时清空。
- `service.ts`：按 `batchId` 分组串行识别；先写入整批 analyzing 状态，逐份更新结果，全部完成后只调用一次 `finalizeCourtIntakeBatch` 发送一条汇总问题。斜杠指令不拦截；无关自然语言继续走原 agent。

### 2. AI 抽取与待办（不用正则抓庭期）

- `skills/wechat-court-document/SKILL.md` 与 `documentIntake.ts` 的抽取 JSON 增加 `hearing.quote`、`preservation.quote`：必须是正文连续原文，日期/时间只能从引句读出，不得推算。
- `verifyExplicitDateByQuote` / `verifyExplicitTimeByQuote`：先用字符串拆分校验日期/时间格式，再检查 AI 引句确实出现在正文中、且日期/时间出现在引句里；引句不成立即视为未明示。旧 `verifyExplicitDate` 已标记 deprecated，仅保留为历史单文件摘要测试兼容；所有生产流程统一使用引句校验，不用正则从正文抓取庭期或到期日。
- `matchUniqueCase` 区分案号精确命中（`unique`）与仅当事人命中（`party_unique`）；只有案号精确命中才建议归档到案件目录，仅当事人先按未立项登记。
- 每份文书默认生成当天「处理法院文书：文书类型（案号）」待办；有明示开庭/保全日期时另建对应待办。案号精确匹配→案件 deadline；未匹配/仅当事人→未立项待办（`standalone_todos`）。
- 待办 operationId 基于文件名+来源 URL 哈希，重复转发同一短信幂等。

### 3. 归档/暂存执行

- 新增 `wechatChannel/courtArchive.ts`：
  - 整批汇总询问；简单回复先用字符串判断（「归档」「暂未归档」「取消」「归档到…」），复杂自然语言再用现有 AI 模型做意图分类（archive/stage/assign_case/cancel/other），不使用新增正则。
  - 归档复用 `assertValidTargetFolder` + `resolveSafeCasePath` + `getUniqueFilePath` + `registerCaseFile(previewOnly: true)`；按目标案件真实目录重新计算建议目录。
  - 暂存复制到 `unarchivedFolderPath/<YYYY-MM-DD>/`；源文件保留在微信私有暂存区。
  - 晚归档时按 AI 提取的明示日期补案件待办，并按 `sourceIntakeId` 完成原未立项待办。
- `fileDelivery.ts` 新增按指定案件目录归档、按设置目录暂存两个函数；只允许读取微信私有暂存区，源文件不删除、不移动案件原件。
- `WechatAssistantCard.tsx`：暂存文件显示「已暂存（未归档）」；通用链接确认开关文案明确法院短信自动保留、整批识别后单独询问。

## 四、修改文件

| 文件 | 内容 |
| --- | --- |
| `packages/shared/src/courtIntakeSettings.ts`（新增） | `CourtIntakeSettings` 类型 |
| `packages/shared/src/index.ts` | 导出新类型 |
| `apps/server/src/config.ts` | `unarchivedFolderPath` 设置、默认路径、扫描跳过判断、根目录校验 |
| `apps/server/src/localCaseScanner.ts` / `incrementalCaseScanner.ts` | 跳过暂未归档目录及其子目录 |
| `apps/server/src/wechatChannel/store.ts` | `pendingCourtIntakes` 批次状态 |
| `apps/server/src/wechatChannel/commandAdapter.ts` | zxfw 确定性拦截、自动保留、批次标记 |
| `apps/server/src/wechatChannel/documentIntake.ts` | 原文引句、AI 待办、整批 tracked 结果 |
| `apps/server/src/wechatChannel/courtArchive.ts`（新增） | 整批汇总、决策解析、归档/暂存/晚归档待办转换 |
| `apps/server/src/wechatChannel/service.ts` | 批次创建、串行识别、统一发问、回复拦截 |
| `apps/server/src/wechatChannel/fileDelivery.ts` | 指定案件目录归档、暂存目录落盘 |
| `apps/web/src/api.ts` | 设置返回类型扩展 |
| `apps/web/src/components/LedgerOnboarding.tsx` | 初始设置增加暂未归档目录 |
| `apps/web/src/components/SettingsModal.tsx` | 设置页可修改暂未归档目录 |
| `apps/web/src/components/WechatAssistantCard.tsx` | 暂存标识与法院短信说明 |
| `skills/wechat-court-document/SKILL.md` | 原文引句与红线 |
| `apps/server/src/tests/wechatCourtDecision.test.ts`（新增） | 11 项整批/决策/落盘测试 |
| `apps/server/src/tests/wechatDocumentIntake.test.ts` | 引句 fixture |
| `apps/server/src/tests/wechatFileDelivery.test.ts` | 法院短信自动保留断言 |

## 五、接口与配置

- `GET/PATCH /api/settings` 新增字段：
  - `unarchivedFolderPath: string`（当前生效绝对路径）
  - `unarchivedFolderConfigured: boolean`（是否由用户明确选择）
- PATCH 传空字符串恢复默认路径；传案卷根目录或其上级目录返回 400。
- 未新增微信路由；沿用 iLink 出站长轮询与现有回执链路。

## 六、已验证

- 服务端：**447 项通过、0 失败**（含新增 11 项）。
- Web：**80 项通过、0 失败**。
- 法律 MCP：**3 项通过、0 失败**。
- 四包（shared / legal-mcp / server / web）构建通过。
- 新测试覆盖：
  - AI 引句存在才接受庭期/到期日，幻觉日期与引句外日期一律拒绝；
  - 案号精确匹配创建案件待办 + 当天处理待办，且 `trackDecision` 不逐份发微信；
  - 未匹配案号只登记未立项待办；
  - 整批识别完成只发一条汇总问题并整批共享目标案件；
  - 回复「归档」「暂未归档」「归档到某案」「取消」；
  - 待决策批次按发送人隔离；
  - service 入口同批 2 份 deferred intake 只发一条问题；
  - 真实落盘：归档到案件「法院文件」目录、暂存到设置目录、下载记录 `savedCaseId/savedPath` 更新；
  - 设置默认路径、显式配置、案卷根目录拒绝。
- 临时 3091 服务实测：初始返回默认隐藏路径且 `unarchivedFolderConfigured=false`；PATCH 有效目录返回 200；PATCH 案卷根目录返回 400。
- 供应商 Python 测试：使用 `/opt/homebrew/bin/python3.11` 跑通 120 项 + Node 1 项；系统默认 `/usr/bin/python3 -I` 缺少 `python-docx`，属本机环境差异，与本版代码无关。

## 七、未测项与边界

1. **真实微信/iLink 往返未主动发送**：本版未向真实微信发送测试消息；代码路径由 service 注入测试覆盖，需用户用真实法院短信验收。
2. **真实 zxfw 短信链接未再次实机下载**：沿用 v0.81/v0.91 已实测的专用通道，本版只改保留/询问/归档决策；真实链接下载仍建议用一条短信复测。
3. **扫描件 MinerU 全链路未重跑**：新测试注入正文与结构化结果；真实扫描 PDF 仍走既有 `parsePdfWithMineru` 串行队列/分片/19MiB 限制。
4. **截图/图片短信不支持**：微信入口当前只处理文本消息；图片短信需先转成文字或在工作台收件箱拖入。
5. **非 zxfw 送达平台**：广东/集约/湖北/司法送达网仍不支持自动下载，会走原提示或 dsh agent。
6. **同一短信识别出多个不同案号**：用户已说明实际不会发生；代码仍按歧义处理，整批不自动归档，要求律师指定案件。
7. **AI 意图分类依赖配置的对话模型**：模型不可用时回退简单字符串判断；「归档」「暂未归档」「取消」「归档到…」仍可用。
8. 本版未改动工作台收件箱的 v0.81 自动归档规则，两个入口策略不同，交接时需注意。

## 八、后续建议

1. 用真实法院短信走一遍微信端：确认自动下载、整批一条询问、回复「归档」与「暂未归档」的落盘位置。
2. 如需支持截图短信，可在 iLink 图片消息入口增加 OCR 后复用本版批次状态机。
3. 如需把「暂未归档」目录展示在工作台收件箱列表，可在 `WechatChannelStatus` 增加待决策投影（本版只通过微信交互，未新增前端状态）。
