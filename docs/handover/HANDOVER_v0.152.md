# HANDOVER v0.152 — 微信法院 PDF 原件真实发送与附件回执修复

- 日期：2026-12-22
- 基线：v0.151（`3e13d1c`）
- 修复提交：`cac4494`、`a2f98a2`
- 范围：模块 1 微信通道与 Layer 0 微信 DSH 交付结果接线；不改法院下载、OCR、案卷归档、网页聊天文件卡片、金助理或团队协同协议。

## 1. 改动背景与日志结论

用户反馈 2026-12-21 多次要求把法院短信下载的 PDF 发到当前微信聊天，但始终未收到附件。只读核查本机私有状态、处理记录和沟通库后确认：

- 目标 PDF 于 16:24 下载成功（392,089 字节），16:28 已成功归档，下载与归档不是失败点。
- 后续多次所谓“已发送”实际只发送了文件名、本地路径或 Markdown 图片文字；既有 `sent/delivered: true` 来自 `sendText`，只代表文字回执成功。
- DSH `present` 产生的 `deliverables/presented` 没有被应用消费；`runWechatAgentTurn → CommandResult → service` 只保留最终文字。
- iLink 客户端只有 `/sendmessage` 的 `text_item`，没有 CDN 加密上传与 `file_item`，因此反复重试也不会形成附件。

本轮接通“结构化交付声明 → 实际上传 → 文件消息 → 独立附件审计”，并把文字回执与附件结果分开，消除假成功。

## 2. 主要改动

### 2.1 iLink 真实文件出站

`apps/server/src/wechatChannel/ilinkClient.ts` 新增 `sendFile`：

- 解析真实路径并校验普通文件、非空文件；读取明文并计算协议要求的 MD5。
- 使用随机 16 字节 AES 密钥进行 AES-128-ECB + PKCS#7 加密。
- 调用 `/ilink/bot/getuploadurl`（`media_type: 3`、`no_need_thumb: true`），优先采用 `upload_full_url`；否则用默认 CDN `https://novac2c.cdn.weixin.qq.com/c2c` 与 `upload_param/filekey` 构造上传地址。
- CDN 上传要求 HTTP 200 且返回 `x-encrypted-param`；临时失败最多三次，4xx 立即停止。
- 最终 `/sendmessage` 使用 `type: 4` 的 `file_item`，包含原文件名、明文字节长度字符串、下载参数和十六进制 AES 密钥的 Base64 编码；只有文件消息调用成功才返回 `messageId/filekey`。
- 文件消息不自动重试；日志不记录 token、上传参数或 AES 密钥。

### 2.2 DSH present 全链路消费

- `dshBridge.ts` 为 `AgentTurnResult` 增加 `presentedFiles`，从根会话 `events` 和子会话 `notifications` 的 `deliverables/presented` 提取结构化路径并去重；允许只有附件、没有最终文字的有效结果。
- 微信系统提示明确：用户要求发送本地文件时必须调用 `present`，本地路径或 Markdown 不能冒充附件；`present` 不代表微信已送达，最终附件结果由宿主统一回执。
- `commandAdapter.ts` 原样传递 `presentedFiles`，不从模型文本猜测或解析路径。
- `service.ts` 逐份执行真实文件发送，并生成权威的附件成功/失败/部分失败回执；失败时丢弃模型自行宣称的“已发送”文字。

### 2.3 状态、审计与重放边界

- 既有 `delivered` 继续只表示最终文字回执；处理记录新增 `fileDelivered/fileDeliveryError`，两者不再混用。
- `conversation.ts` 新增附件级 `sending/sent/failed` 审计，附件名与文字消息分别落本机私有沟通库。
- 附件已成功但最终文字失败时，游标重放只补文字，不重新执行 Agent，也不重复发送附件。
- 附件失败会发送明确失败说明，不再把整批消息卡入无限重试；需要再次发送时由用户明确操作。

### 2.4 确定性的原件补发入口

- `fileDelivery.ts` 新增 `sendWechatOriginalToWechat`，复用 `resolveWechatFile` 与 `resolvePrivateWechatOriginal` 的真实路径守卫，拒绝区外路径、符号链接、目录、缺失与空文件。
- 只发送到该文件登记的 `fromUserId`；历史文件没有来源时 fail-closed，不得回退到“最近联系人”。前端对无来源文件禁用按钮并解释原因。
- 新增 `POST /api/wechat/files/:id/send`；设置页“最近下载文件”新增“发送原件到微信”，与原“发摘要到微信”明确分开。
- 服务启动不会自动补发任何历史附件。

### 2.5 独立审查修正

首轮实现后独立审查发现三个边界：无来源文件可能误发最近联系人、子 Agent 的 `present` 可能遗漏、暂存区符号链接可能绕过词法路径前缀。本轮已全部修正并增加反例测试；未把这些问题留到后续版本。

## 3. 修改文件清单

### 服务端与 Layer 0

- `apps/server/src/wechatChannel/ilinkClient.ts`
- `apps/server/src/wechatChannel/fileDelivery.ts`
- `apps/server/src/wechatChannel/conversation.ts`
- `apps/server/src/wechatChannel/service.ts`
- `apps/server/src/wechatChannel/commandAdapter.ts`
- `apps/server/src/dshBridge.ts`
- `apps/server/src/routes/intake.ts`

### 前端

- `apps/web/src/api/intake.ts`
- `apps/web/src/components/WechatAssistantCard.tsx`
- `apps/web/src/wechatOriginalDelivery.test.ts`（新增）

### 测试

- `apps/server/src/tests/wechatMediaSend.test.ts`（新增）
- `apps/server/src/tests/wechatAgentRuntime.test.ts`
- `apps/server/src/tests/wechatChannel.test.ts`
- `apps/server/src/tests/wechatFileDelivery.test.ts`
- `apps/server/src/tests/wechatRoutes.test.ts`

### 发布记录

- `docs/handover/HANDOVER_v0.152.md`
- `docs/handover/README.md`
- `CHANGELOG.md`
- `README.md`
- `AGENTS.md`

## 4. 新增/变更接口与内部契约

- `POST /api/wechat/files/:id/send`
  - 无请求体；只允许发送微信私有暂存区内已登记且记录来源发送人的原件。
  - 成功：`{ ok: true, message, messageId }`；失败：`{ ok: false, message }`，路径/参数错误可由路由返回 400。
- `AgentTurnResult.presentedFiles?: Array<{ path: string; description?: string }>`：仅来自 DSH 结构化 `deliverables/presented`。
- 本机 `wechat-processed-messages.json` 记录新增可选 `fileDelivered`、`fileDeliveryError`；既有文字 `delivered/deliveryError` 语义不变。
- 前端 `api.wechatSendOriginal(id)` 与上述新接口对应。

## 5. 已实测项

### 定向测试

- 微信服务端相关回归：`50/50`。
- 前端原件发送 API 与按钮接线：`2/2`。
- 覆盖 PDF 加密/解密还原、明文 MD5/长度、`upload_full_url` 优先、`upload_param` URL 构造、CDN 临时失败重试、4xx 停止、缺少下载参数、文件消息非零返回、空文件/目录拒绝。
- 覆盖根 Agent 与子 Agent 的 `present`、路径去重、无文字附件结果、附件成功/部分失败、独立审计、文字重放不重复发附件、来源聊天选择、无来源 fail-closed 和符号链接拒绝。
- 路由测试通过本机模拟 iLink 完整执行“登记 PDF → 获取上传地址 → CDN 加密上传 → 文件消息”，未访问真实外部服务。

### 构建与全量测试

- `pnpm build`：Shared、Legal MCP、Server、Web 四包通过；最终 Web 主资源为 `assets/index-Cn4G72ip.js`。既有 JSZip 静态/动态导入与 chunk 体积提示仍在，不导致失败。
- 审查修正后执行 `pnpm test:all` 全部通过：
  - Server：`694/694`
  - Web：`251/251`
  - Legal MCP：`4/4`
  - Python：`140/140`
  - 执行计算表：`1/1`
  - 合计：`1090` 项通过，`0` 失败。

### 真实微信附件验收

- 经用户明确授权，只将 2026-12-21 已下载的一份法院收费通知书 PDF 原件发送到其来源微信聊天一次，未发送此前生成的 PNG/JPG。
- 新接口返回 `ok: true` 并生成文件消息 ID；本机沟通库核对该 PDF 的附件记录恰好 1 条，状态为 `sent`、无错误。
- 已确认该文件有真实 `fromUserId`，未使用最近联系人回退；审查修正后没有再次外发。
- 最终审查版已重启 3090；`/api/health` 返回正常，首页及 `assets/index-Cn4G72ip.js` 返回 HTTP 200。

## 6. 未测项与边界

- 未用真实模型再次自然语言重发同一 PDF，避免重复外发；DSH → `present` → 附件发送由结构化自动化测试覆盖，真实外发通过同一 `sendFile` 的原件按钮链路验收。
- 未做大文件/多文件真实微信压力测试；CDN 与文件消息失败路径均由本机模拟服务覆盖。
- 微信客户端实际视觉展示以用户端为准，本机验收只采用真实文件消息成功响应和独立附件 `sent` 审计，不再以文本回执推断。
- 未修改网页聊天文件卡片、法院下载、OCR 或归档逻辑；未调用真实法院链接、OCR、金助理，未提交案卷、日志、数据库或任何凭据。

## 7. 遗留问题与下一步建议

1. 如后续需要“发送进度百分比、超大文件或媒体压缩”，应先确认 iLink 官方限制并单独设计，不与本次法院 PDF 修复耦合。
2. 历史无来源文件仍可在工作台打开或另存到案卷，但不能安全回发；如业务确需补发，应增加明确的接收人选择与二次确认界面，而不是自动猜最近联系人。
3. 可后续在设置页会话列表增加附件消息缩略标识；当前已有 `[附件] 文件名` 与独立状态记录，足以区分文字和文件回执。
