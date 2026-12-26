# v0.181　法院短信下载的 PDF 原件直接发送到当前微信窗口

2026-12-27 · 基线 v0.180（`c2d93e1`）

## 背景与思路

- 用户要求：用真实法院短信多跑几遍测试，通过微信 ClawBot（iLink Bot）发送法院短信，并把下载到的 PDF 文件**直接发送到微信聊天窗口**。
- 实查 2026-12-26 21:48 的真实法院短信处理记录：送达平台下载成功、2 份传票 PDF 已保留并完成来源登记，但微信只收到文字回执，PDF 没有自动作为文件消息发回微信窗口；当时后台结构化识别还因律所网关 502 失败。
- 既有能力中 `sendFile`（iLink `getuploadurl` + AES-128-ECB 加密上传 + `file_item` 文件消息）和 `trackedWechatFileSend` 审计已经存在，但只接在「DSH `present` 附件」与工作台手动「发送原件」两条路径上，法院短信确定性下载路径没有接入。
- 本轮把法院短信下载成功的 PDF 接上真实文件消息发送：只发给同一条法院短信的发送人、当前会话，沿用原入站 `context_token` 与可重放 `client_id`，登记来源证据后立即发送并如实回执附件结果；后台识别结果仍只保存到工作台待预览确认，不自动发消息、不写业务待办。

## 改动内容

### 1. 法院短信 PDF 自动发送到当前微信会话

- `apps/server/src/wechatChannel/service.ts`：
  - 法院短信下载成功的 `downloadedFiles` 在 `appendDownloadedFile` 写入来源证据（原消息 ID、会话凭据、绑定代次、文件指纹）后，进入附件发送段；
  - 逐份调用 `trackedWechatFileSend(dependencies.sendFile || sendIlinkFile)` 发送原 PDF，参数固定为原发送人 `from`、原 `message.context_token` 和确定性 `clientId = lh_court_file_<sha256(operationKey:真实文件路径) 前24位>`，同一条消息重放沿用同一 `client_id`；
  - 发送前校验：疑似群聊会话不自动发；下载期间若微信已换绑（`botToken` 或 `bindingEpoch` 变化）不自动发；路径经 `resolvePrivateWechatOriginal` 校验必须位于微信私有暂存区；
  - 回执在原有下载说明后追加「【PDF 原件发送到微信窗口】x/y 份成功」，逐份列出成功消息号或失败原因；`fileDelivered` / `fileDeliveryError` 只按真实文件消息结果记录，失败不冒充成功，并写入独立 `[附件]` 沟通审计（`sent` / `failed`）；
  - 与 DSH `present` 附件路径并存时合并 `fileDelivered` / `fileDeliveryError` 并保留两段回执；文字回执失败后的游标重放只补文字，不重新下载、不重复发送已成功/已尝试的 PDF 附件。

### 2. 测试

- `apps/server/src/tests/wechatFileDelivery.test.ts` 新增 5 项回归：
  - 法院短信下载 2 份 PDF 后自动发送为 2 条文件消息，校验收件人、`context_token`、确定性 `clientId`、回执文本与 `[附件]` 审计、来源 `verified`；
  - 附件部分失败时如实回执 `1/2 份成功` 与失败原因，审计分别记录 `sent` / `failed`；
  - 疑似群聊会话不自动发送；
  - 下载期间微信换绑后不自动发送（绑定代次拦截）；
  - 文字回执失败重放只补文字，不重复执行指令或重发 PDF 附件。

## 修改文件清单

- 服务端：`apps/server/src/wechatChannel/service.ts`。
- 测试：`apps/server/src/tests/wechatFileDelivery.test.ts`。
- 文档：`docs/handover/HANDOVER_v0.181.md`、`docs/handover/README.md`、`CHANGELOG.md`、`README.md`、`AGENTS.md`。

## 新增 / 变更接口与协议

- 无新增 HTTP 路径与共享类型；复用既有微信状态、下载文件与回发台账结构。
- iLink 出站行为增量：法院短信下载成功后，向原发送人的当前微信会话额外发送 `file_item` PDF 文件消息（每份一个文件消息，带原 `context_token` 与确定性 `client_id`）。
- 既有 `WechatIncomingOutcome` / `wechat-processed-messages.json` 的 `fileDelivered`、`fileDeliveryError` 语义保持「仅表示真实附件结果」，本轮同时覆盖法院短信自动发送路径。

## 验证记录

- `pnpm build`：通过（shared / legal-mcp / collab-server / server / web）。
- `pnpm test:all`：通过（exit 0）：服务端 **872/872**（本轮新增 5 项）、前端 **312/312**、协作 **29/29**、MCP **4/4**、Python vendor **141/141**、执行计算 **1/1**，合计 **1,359/1,359**，module7 PASS。
- 3090 已按构建结果重启（当前监听 `node dist/index.js`），`/api/health` 返回 `ok: true`，首页资源返回 200。
- **真实法院短信真机验证**（从本机微信 ClawBot 聊天窗口实际发送真实广东省高级人民法院短信，共 3 轮）：
  - 3 轮均收到「已收到，正在处理，稍后回你结果…」→ 2 份 PDF 文件消息 → 文字回执，微信窗口截图中可直接看到两张 PDF 文件卡片与 `【PDF 原件发送到微信窗口】2/2 份成功`；
  - 本机微信沟通库 3 轮均记录 `[附件] 传票（梁建忠）.pdf`、`[附件] 传票（深圳市恒丰润房地产开发有限公司）.pdf` 共 6 条状态 `sent`，无失败；
  - 下载文件来源状态均为 `verified`；后台识别 3/3 成功（DeepSeek 官方模型、关闭/低思考下均可），识别为开庭传票，案号（2026）粤民终83号，开庭 2027-01-05 14:30 第九法庭；因台账未登记该案号，按设计给出候选案件并保留工作台待确认；
  - 真机发送压测发现：连续用旧 `context_token` 合成推送且无真实用户消息时，iLink 会返回 `ret=-2 prepare failed`；由真实微信 ClawBot 会话发出新消息刷新会话后恢复，3 轮真实收短信流程全部成功。程序对失败如实回执且不重发已成功附件。
- 测试运行后真实微信暂存区/待确认批次保留本次测试产生的 6 份 PDF、3 个待确认批次（另有 12-26 历史 1 个识别失败批次），未执行任何删除；可在工作台按需归档或确认清理。

## 未测项与后续

- 未用多份超大/扫描件法院 PDF 做真机压测；扫描件远程 OCR 依赖的 `https://47.107.140.75:9443/mineru/mcp` 仍返回 502，本轮真机 PDF 均有本地文字层，未触发 OCR。
- 未在真实微信中验证 10 份以上 PDF 单批发送时的 iLink 推送配额表现；如遇平台 `ret=-2 prepare failed`，需用户先在微信给助理发一条新消息刷新会话后再试。
- 未修改后台识别结果不自动外发的既定安全默认；若需要把识别摘要也自动发到微信，应另立需求并保持先预览确认边界。
- 建议后续在设置页或微信卡片中对「多次测试/重复批次」提供显式清理入口（仍需用户二次确认），避免测试遗留批次干扰真实归档选择。
