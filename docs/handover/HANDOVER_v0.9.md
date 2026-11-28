# 项目交接文档 — HANDOVER v0.9（MinerU HTTP MCP 配置复核与上游错误定位）

- **版本**：`v0.9`
- **日期**：2026-11-28
- **基线**：`HANDOVER_v0.8.md`
- **代码仓库**：`/Volumes/external 4t/定制Harness项目`
- **本轮范围**：按业主提供的 HTTP MCP 配置逐项复核 MinerU；使用合成一页 PDF 做真实上传、提交和轮询，不读取或上传真实案卷。

## 一、业主给出的正确配置

配置形态为 HTTP MCP：

- URL：`https://47.107.140.75:9443/mineru/mcp`
- 请求头：`Authorization: Bearer <个人 Key>`
- 本文不记录真实 Key。

## 二、复核结论

现有 `apps/server/src/mineruClient.ts` 已经与该配置等价，无需重复修改：

- 使用 `StreamableHTTPClientTransport` 连接上述 HTTP MCP URL。
- 通过 `requestInit.headers.Authorization` 发送 `Bearer ${runtimeConfig.mineruApiKey}`。
- 实际上传、结果资源下载也使用同一个 Bearer。
- 保持既有串行队列、单页任务、20 页／20MiB 限制和真实页码映射，不绕过约束。

运行时安全检查只输出布尔状态，没有输出密钥：

- MinerU Key 已配置。
- MinerU Key 与当前律所 Qwen 个人 Key 完全相同。
- Key 没有首尾空白。
- MCP URL 与 Base URL 均与业主给出的地址一致。

## 三、真实 MCP 实测

新增 `scripts/mineru_mcp_probe.ts`：把 v0.8 的合成测试图片封装成一页 PDF，依次执行连接、上传、提交、状态轮询和结果读取。没有使用真实案卷。

### standard 通道

实际结果：

1. MCP 连接成功，列出 `mineru_submit_parse`、`mineru_get_status`、`mineru_get_result`、`mineru_cancel_job`。
2. PDF 上传成功并返回 `upload_id`。
3. `mineru_submit_parse` 提交成功并返回任务。
4. 任务进入 `failed`，错误为 `upstream_invalid_api_key`。

### flash 通道

将本次测试进程的 `MINERU_TIER` 临时设为 `flash` 后重试：

- 上传和提交同样成功。
- Worker 同样返回 `failed / upstream_invalid_api_key`。
- 没有修改持久化配置。

### 工具参数说明

真实 `listTools` 显示：

- `tier` 可选 `flash`、`basic`、`standard`、`advanced`，省略时使用服务配置，默认 `standard`。
- `ocr_mode` 可选 `auto`、`txt`、`ocr`。
- 输出为包含 Markdown 和 DOCX 的 ZIP。
- 状态与结果任务按当前密钥记录隔离。
- 下载结果资源仍需同一个 Bearer。

## 四、根因边界

本轮已经排除：

- MCP URL 配错。
- 没有把 HTTP Bearer 请求头传给 MCP。
- MinerU 与 Qwen 使用了不同 Key。
- Key 首尾存在空白。
- 仅 `standard` 档位导致的失败。

当前失败发生在 **上传和任务提交之后的上游 Worker 执行阶段**。需要部署方继续检查：

1. 该个人 Key 是否具备 MinerU 上游服务权限，而不只是网关登录权限。
2. Pro 4000 Worker／网关所配置的上游 MinerU Key 是否有效。
3. 上游服务是否接受当前 Key 的权限范围或账户状态。

仅凭现有客户端证据，不能进一步区分是“个人 Key 缺少上游权限”还是“服务端上游 Key 失效”；两者都应在部署侧日志中核查。不能把 `listTools` 成功或上传成功写成真实 OCR 已通过。

## 五、文件与配置变化

- 新增：`scripts/mineru_mcp_probe.ts`。
- 新增：`docs/handover/HANDOVER_v0.9.md`。
- 修改：`docs/handover/README.md`，登记本版。
- 修改：根 `README.md`，更新 MinerU 已知边界。
- 测试结果：`.scan-output/model-smoke/mineru-mcp-probe.json`；仅含合成测试状态，不含密钥。

本轮没有生产代码改动，因此无需重启服务，也没有重复运行构建来冒充问题已修复。v0.8 的 Qwen Responses 图片修复保持有效。

## 六、后续事项

1. 部署方修复 MinerU 上游 Key／权限后，直接运行：

   ```bash
   pnpm --filter @litigation/server exec tsx ../../scripts/mineru_mcp_probe.ts
   ```

   只有 `parse.ok: true` 且合成图中的 `VISION OK`、`CODE 4827` 被识别，才算 OCR 链路通过。

2. 真实 OCR 通过后，再断点重跑 v0.7 的失败案卷；不得把当前失败留档改写成成功。
3. 若 MinerU 上游短期无法修复，可另行实现“扫描 PDF 逐页渲染后走 Qwen Responses”的备选链，但仍需保留真实页码、串行限制和人工校对。
4. 安全专项继续按业主要求暂缓。

## 七、WorkBuddy 任务完成后的复验

- WorkBuddy 主日志显示最近任务 `b2b59f15-cd38-4296-8b43-b25a71275674` 已于北京时间 2026-11-28 09:22 完成，存在 `taskCompletedNotification` 和 `agent-run-end` 记录。
- 北京时间 09:40 再次运行同一合成 PDF 验证，上传与提交成功，新任务 ID 前缀为 `3907ff01`。
- 结果仍为 `failed / upstream_invalid_api_key`，`parse.ok = false`。
- 结论：对话已完成不等于故障已修复；当前 MinerU 仍不可用，不启动失败案卷重跑。
