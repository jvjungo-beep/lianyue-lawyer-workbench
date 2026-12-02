# v0.76 交接文档：微信下载文件的信息提取与摘要回执

日期 2026-12-02。基于 v0.75（`66d78ce`）。

## 背景与用户要求

iLink 通道只有 `sendText`，没有媒体发送能力，用户问：「既然不能传文件，那能否对文件做信息提取，然后把提取后的摘要发给我？」

结论是可行的，而且不用碰 iLink 协议：文件下载后已在本机，用现成的本地正文解析 + 对话模型抽关键字段，把结果当**普通文本**发回微信即可。这样绕开媒体发送限制，用户直接在微信里看到发票内容。

## 设计

- 新增 `fileSummary.ts` 的 `buildFileSummary(absPath, fileName)`：
  1. 本地解析正文：`.txt/.md` 直接读；其它走 `parseDocumentFile({ skipVision: true, preferRawText: true })`（纯本地文本层，不触发视觉模型 / MinerU OCR 红线），临时 cacheDir 落 `/tmp` 并清理。
  2. 交对话模型提取结构化摘要（发票号码、案号、日期、购买方/销售方、金额与税额、关键事项），`resolveChatModel()` 自带 `allowCloudModels` 隐私校验，`getModelRequestDefaults` 遵守模型预设；输出上限 600 字。
  3. **降级**：模型不可用／隐私模式禁止云端模型／20s 超时 → 返回本地解析出的正文摘录（不把文件内容额外发往云端）；无正文 → 返回空字符串，绝不阻断下载与归档。
- **下载即提取**：`handleWechatCommand` 的 URL 分支下载成功后立刻调用摘要器，结果存入 `PendingArchive.summary`；下载回执与确认回执都带 `【文件内容摘要】` 段。确认时复用，不重复解析、不重复调模型。
- **持久化与展示**：`downloadedFiles[].summary` 落到私有状态；`getWechatStatus` 的投影（不含绝对路径）带上它；卡片用 `<details>` 折叠展示。
- **历史文件补发**：新增 `POST /api/wechat/files/:id/summary` → `sendFileSummaryToWechat()` 重新提取摘要、存状态、用 `sendText` 发到最近会话；前端加「发摘要到微信」按钮。这覆盖了 v0.75 补登记的那张历史发票（它没有摘要）。

## 文件与接口

| 文件 | 改动 |
| --- | --- |
| `apps/server/src/wechatChannel/fileSummary.ts` | 新增：`buildFileSummary`（本地解析 + 模型摘要 + 三级降级）。 |
| `apps/server/src/wechatChannel/commandAdapter.ts` | 注入 `summarizer`；URL 分支生成并回传摘要；`ConfirmedFile` 带 `summary`；回执拼摘要段。 |
| `apps/server/src/wechatChannel/fileDelivery.ts` | 新增 `sendFileSummaryToWechat()`：按需提取并 `sendText` 回发。 |
| `apps/server/src/wechatChannel/service.ts` | `appendDownloadedFile` 持久化 `summary`。 |
| `apps/server/src/wechatChannel/store.ts` / `packages/shared/src/types.ts` | `PendingArchive.summary?`、`WechatDownloadedFile.summary?`。 |
| `apps/server/src/index.ts` | 新增 `POST /api/wechat/files/:id/summary`。 |
| `apps/web/src/api.ts` / `WechatAssistantCard.tsx` | 新增 `wechatSendFileSummary`；卡片展示摘要并加「发摘要到微信」按钮。 |
| `apps/server/src/tests/wechatFileSummary.test.ts` | 新增 5 项回归：模型摘要、模型失败降级、空正文、下载回执带摘要、确认回执与登记保留摘要。 |
| `apps/server/src/tests/wechatFileDelivery.test.ts` | 注入摘要 stub，隔离测试不依赖真实模型。 |

### 新增接口

| 接口 | 作用 |
| --- | --- |
| `POST /api/wechat/files/:id/summary` | 对已下载文件重新提取摘要并作为文本发到微信；返回 `{ ok, message, summary? }` |

## 验证记录

- `npx pnpm build` 四包全量构建通过。
- **微信相关 57 项测试全绿**（`wechatChannel` / `wechatFileDelivery` / `wechatFileSummary` / `wechatRoutes` / `teamTodoIntent`），含 5 项新回归。
- **实机闭环**：3090 重启后对 v0.75 补登记的历史发票调 `POST /api/wechat/files/legacy_2e706466/summary` → HTTP 200、`ok: true`、摘要已发到微信。模型提取出「电子发票（普通发票）」的发票号码、开票日期、购买方、销售方、项目名称、金额、税率、税额、价税合计、开票人、案号，共 271 字，已保存进状态；服务 `online`。
- **如实记录**：`npx pnpm test:all` 本轮有 3 项失败，全部在 `apps/server/src/tests/kinglexApiWorkflow.test.ts`（`Error: entries.filter is not a function`），来自并行会话工作区里未提交的 `kinglexApiWorkflow.ts` / `kinglexBrowser.ts` 改动（219 行），**与本轮微信摘要改动无关**；本轮未改写并行会话的文件与测试。

## 新发现的坑或约束

1. Fastify 对 `Content-Type: application/json` 但空 body 的 POST 会报 `FST_ERR_CTP_EMPTY_JSON_BODY`；前端 `req` 不带该头，正常调用不受影响。
2. 隐私模式关闭时 `resolveChatModel()` 会抛错，`buildFileSummary` 捕获后降级为**本地正文摘录**——内容仍来自本机文件，不额外上云。
3. 摘要走 `sendText`，受 `resultDetail` 的 `maxLength`（摘要模式 1200）限制，所以摘要上限设为 600 字，保证回执不被截断。

## 未测项与遗留

1. **真实微信重发下载链接的端到端**（新下载自动带摘要）尚未由用户重发验证；已验证的是「历史文件按需补发」实机路径。
2. iLink 媒体发送仍未实现（按约定留到单独一轮）：现在是把内容变成文本，不是把文件本身发到微信。
3. 并行会话的 3 项金助理测试失败待对方修复后再跑一次完整 `test:all` 确认全绿。
4. 本轮只做本地提交，未推送远端（等用户明确指示）。
