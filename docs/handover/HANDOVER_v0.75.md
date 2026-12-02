# v0.75 交接文档：微信下载文件的交付链路修复

日期 2026-12-02。基于 v0.74（`3767774`）。

## 背景与根因

用户向微信窗口发送了一张电子发票下载链接，反馈「没有帮我下载发票」。查 `/api/wechat/status` 的 `recentResults` 与本机文件后确认：**下载其实完全成功**（`%PDF-1.7`、1 页、99 KB 的真实电子发票），断的是「下载之后怎么交到用户手上」：

1. 文件名无扩展名（`exportDzfpwjEwm`）——税务接口 URL 末段不带 `.pdf`，旧 `downloadUrl` 只取 `path.basename(parsed.pathname)`；
2. 「确认」只把文件从 `incoming/` rename 到 `confirmed/`，没进案卷、没登记台账，回执说的「在收件箱完成正式归档」不会自动发生；
3. 工作台「微信助理」卡片只渲染 `recentResults` 纯文本，没有文件列表／打开／另存入口，「回工作台卡片查看」无处可看；
4. `ilinkClient` 只有 `sendText`，用户想把文件发回微信窗口时通道不支持，模型只能答「没有收到任何文件」。

本轮修 1–3；第 4 项（iLink 媒体发送需 CDN 上传与 `sendUploadedFile`，协议侧要处理加密）按上一轮约定留到单独一轮。

## 设计

- **补扩展名**：`downloadUrl` 先按文件魔数（`%PDF-`、`D0CF`、PNG/JPEG/ZIP 容器）与 `Content-Type` 推断后缀；URL 末段已有已知扩展名时保留。文件名统一为 `<stem>.<ext>`。
- **文件登记**：新增 `WechatDownloadedFile` 与 `WechatChannelState.downloadedFiles`（最多 20 条）。「确认」或 `confirmArchive: false` 时由 `service.handleIncoming` 统一登记；「取消」不登记。`getWechatStatus` 返回不含本机绝对路径的投影，前端通过接口访问。
- **历史补登记**：`reconcileWechatFiles()` 在 `startWechatChannel()` 启动时跑一次，把早期无扩展名文件 rename 为正确后缀并补进 `downloadedFiles`（只读暂存区，不碰案卷目录）。
- **预览与另存**：新增 `fileDelivery.ts`。预览端点只接受 `wechatInboxDir()` 白名单内的文件；另存复用项目既有守卫 `assertValidTargetFolder` / `resolveSafeCasePath` / `getUniqueFilePath`，把文件**复制**到 `<案件根>/06_待确认收件箱/待人工复核归档/`，再调 `registerCaseFile(..., { previewOnly: true })` 完成 sha256 去重、`upsertDocument` 登记、PDF 文本解析、`saveDocumentPages` 与 `caseEvents.emit`。**源文件保留，绝不 rename/删除已有案卷文件**（坚果云红线）。
- **前端**：卡片新增「最近下载文件」区，可内联打开 PDF，并用案件下拉「另存到案卷」；`api.ts` 新增 `wechatSaveFile`。
- 回执文案改为明确告诉用户：确认后可在工作台卡片打开或另存到案卷。

## 文件与接口

| 文件 | 改动 |
| --- | --- |
| `apps/server/src/wechatChannel/commandAdapter.ts` | `downloadUrl` 补扩展名；`confirmArchive` 返回 `{ text, file }`；`CommandResult` 新增 `downloadedFile`；URL 分支回执与返回结构更新。 |
| `apps/server/src/wechatChannel/store.ts` | 新增 `WechatDownloadedFile`、`downloadedFiles`、`PendingArchive.size?`；`readState` 兼容旧状态。 |
| `apps/server/src/wechatChannel/service.ts` | `appendDownloadedFile()`；确认分支与命令分支登记文件；`startWechatChannel` 触发历史补登记；`getWechatStatus` 返回 `downloadedFiles` 投影。 |
| `apps/server/src/wechatChannel/fileDelivery.ts` | 新增：`reconcileWechatFiles`、`resolveWechatFile`、`previewWechatFile`、`saveWechatFileToCase`。 |
| `apps/server/src/index.ts` | 新增 `GET /api/wechat/files/:id/preview`、`POST /api/wechat/files/:id/save`。 |
| `packages/shared/src/types.ts` | 新增 `WechatDownloadedFile`；`WechatChannelStatus` 增加 `downloadedFiles`。 |
| `apps/web/src/api.ts` / `WechatAssistantCard.tsx` | 新增 `wechatSaveFile`；卡片新增「最近下载文件」区（打开 + 另存）。 |
| `apps/server/src/tests/wechatFileDelivery.test.ts` | 新增 3 项回归：魔数补扩展名、预览与路径白名单、历史文件补登记。 |
| `apps/server/src/tests/teamTodoIntent.test.ts` | 确认回执断言随文案更新。 |

### 新增接口

| 接口 | 作用 |
| --- | --- |
| `GET /api/wechat/files/:id/preview` | 同源内联预览，`Content-Disposition: inline`，仅暂存区白名单内文件，404 表示不存在 |
| `POST /api/wechat/files/:id/save` | `{ caseId }` → 复制到该案收件箱并登记台账；返回 `{ caseId, relPath, docId?, warning? }` |

## 验证记录

- `npx pnpm build` 四包全量构建通过；`npx pnpm test:all` **312 服务端 + 73 Web + 3 法律 MCP + 108 Python 生成器 + 1 执行金额表**全部通过。
- 3090 重启后 `/api/wechat/status` 已出现历史发票 `1796172466349-exportDzfpwjEwm.pdf`（101392 字节），原无扩展名文件已 rename。
- 端点自检：预览 `HTTP 200 / application/pdf / 101392 bytes`、文件头 `%PDF-1.7`；不存在 id `404`；另存缺 `caseId` / 不存在案件均 `400`（带 `X-Litigation-Workbench: 1`；前端 `req` 自动携带）。
- **另存成功路径在完全隔离的临时目录验证**（`CASE_STORAGE_ROOT` / `WECHAT_CHANNEL_DATA_ROOT` 都指向 `/tmp`，新建测试案件）：文件复制到 `06_待确认收件箱/待人工复核归档/invoice.pdf`、大小一致、源文件保留、`documents` 表登记 1 条、`docId` 正常返回。**未写入真实案卷。**

## 新发现的坑或约束

1. `localApiGuard` 的 403「缺少工作台请求标识」对 POST 生效；`<a>` 内联预览是 GET，不受影响，另存必须走 `api.ts` 的 `req`（自带 `X-Litigation-Workbench: 1`）。
2. `registerCaseFile` 用 `previewOnly: true` 会跳过视觉模型/OCR，避免触发 MinerU 并发与 ≤20 页红线；解析失败时文件仍已复制并登记为 `failed`，`saveWechatFileToCase` 返回 `warning` 而不是整体失败。
3. 历史补登记的 `sourceUrl` 为空，`downloadedAt` 取文件 mtime；`fromUserId` 取状态里最近发送人，仅作展示。

## 未测项与遗留

1. **真实微信消息端到端**：用户尚未在微信里重发一条下载链接验证新链路（修的是交付侧，下载侧此前已实机成功）。
2. **把文件发到微信窗口**：`ilinkClient` 仍只有 `sendText`；需要实现 iLink 媒体发送（CDN 上传 + `sendUploadedFile`），协议侧涉及加密，单独一轮处理。
3. 另存目标案件目前由用户在工作台下拉选择，未做按短信案号自动匹配案件；如需自动入卷，可用 `deterministicPreMatch()`（`intakeEngine.ts:71`）按案号定位，但要保留人工确认，避免落错案。
4. 本轮只做本地提交，未推送远端（等用户明确指示）。
