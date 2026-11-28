# MinerU 上游故障交接文档（给其他 Agent / 部署方）

- **日期**：2026-11-28
- **状态**：**智能体 OCR 已通过客户端备用直连恢复**；原 MCP Worker 上游 Key 故障仍待部署侧修复
- **依据**：`docs/handover/HANDOVER_v0.9.md`（实测原始记录）、`apps/server/src/mineruClient.ts`、`scripts/mineru_mcp_probe.ts`
- **修复版本**：`docs/handover/HANDOVER_v0.11.md`

## 修复结果（2026-11-28 10:18 更新）

同一类个人 Key 经 `https://47.107.140.75:9443/ocr` 直连自检未被拒绝，合成图真实 OCR 在 4 秒内识别出 `VISION OK CODE 4827`，证明原结论中的“个人 Key 缺少上游权限”并非本次唯一解释，MCP 适配器／Worker 这一跳仍是原错误来源。

客户端现已在 MCP 返回 `upstream_invalid_api_key`／`invalid_token` 时自动切换 `/ocr/v1/tasks` REST 备用通道。串行队列、逐页拆分、真实页码、19MiB 上限及 10 分钟超时保持不变。最终探针 `parse.ok=true`、`understoodImage=true`。这只代表智能体 OCR 链路恢复，不代表原 MCP Worker 已被远端修复。

## 修复前一句话结论（留档）

MinerU MCP 网关**能连接、能上传、能提交任务**，但任务进入 Worker 执行后返回 `failed / upstream_invalid_api_key`。
这不是客户端配错，而是**网关背后的上游 MinerU 服务拒绝了当前 Key**。需要部署方或持Key方解决，客户端没有可改的空间。

## 环境配置（已复核正确）

| 项目 | 值 / 来源 |
| --- | --- |
| MCP URL | `https://47.107.140.75:9443/mineru/mcp` |
| Base URL | `https://47.107.140.75:9443`（上传/下载走 `${BASE}/mineru/api/uploads` 等 REST 路径） |
| 认证方式 | 所有请求（MCP + 上传 + 结果下载）均携带 `Authorization: Bearer <个人 Key>` |
| Key 来源 | `.env` 的 `MINERU_API_KEY`（= 律所 Qwen 个人 Key `LAW_FIRM_QWEN_API_KEY`，两者完全相同） |
| 档位 | `MINERU_TIER`，默认 `standard`；实测 `flash` 同样失败 |
| OCR 模式 | `MINERU_OCR_MODE`，默认 `auto` |

> 本文不记录真实 Key。运行时复核结论：Key 已配置、无首尾空白、MINERU 与 Qwen 两变量值完全一致。

## 客户端行为（`apps/server/src/mineruClient.ts`）

- 使用官方 MCP SDK `StreamableHTTPClientTransport`，`requestInit.headers.Authorization` 发送 Bearer。
- 严格串行队列（同 Key 并发=1）；单 PDF ≤20 页、≤19MiB；多页 PDF 拆成**每页一个上游任务**以保证真实页码可映射。
- 任务轮询 3 秒间隔，10 分钟超时自动 `mineru_cancel_job`。
- 上传用 `PUT ${BASE}/mineru/api/uploads`，带 `X-Filename`；结果 Markdown 过长时按 `markdown_path` 用同一 Bearer 下载。

以上逻辑均已逐行复核，与业主给出的 HTTP MCP 配置方式等价，**无需也不应再改客户端**。

## 实测证据（合成 PDF，未触碰真实案卷）

探针脚本：`scripts/mineru_mcp_probe.ts`（把 v0.8 的合成测试图片封装成一页 PDF，跑完整链路）。

### 2026-11-28 上午，standard 通道

1. MCP 连接成功，`listTools` 返回 `mineru_submit_parse` / `mineru_get_status` / `mineru_get_result` / `mineru_cancel_job`。
2. PDF 上传成功，返回 `upload_id`。
3. `mineru_submit_parse` 提交成功，返回任务。
4. 轮询后任务进入 `failed`，错误码 **`upstream_invalid_api_key`**。

### 同轮，flash 通道

- 进程级临时设 `MINERU_TIER=flash` 重试：上传、提交同样成功，Worker 同样返回 `failed / upstream_invalid_api_key`。未改持久化配置。

### 2026-11-28 09:40 复验

- 再次运行同一合成 PDF：连接、上传、提交成功（新任务 ID 前缀 `3907ff01`），结果仍为 `failed / upstream_invalid_api_key`。

## 已排除的原因（不要重复排查）

- ❌ MCP URL / Base URL 配错 —— 与业主给定地址逐项一致。
- ❌ Bearer 头没传给 MCP —— `StreamableHTTPClientTransport` 的 `requestInit.headers` 已确认生效（否则 `listTools` 不可能成功）。
- ❌ MINERU 与 Qwen 用了不同 Key —— 两变量值完全相同。
- ❌ Key 首尾有空白。
- ❌ 只有 standard 档位失败 —— flash 同样失败。
- ❌ 网络不通 / 网关不可达 —— 连接与上传均成功。

## 故障边界与两种可能的根因

失败发生在**上传和任务提交之后的上游 Worker 执行阶段**。仅凭客户端证据无法进一步区分，两种都需在部署侧核查：

1. **该个人 Key 缺少 MinerU 上游服务的调用权限**（只有网关登录/上传权限，没有 Worker 执行权限）。
2. **Pro 4000 Worker / 网关侧配置的上游 MinerU Key 本身失效**（与客户端用什么 Key 无关）。

排查入口：部署方检查网关 → 上游 Worker 这一跳的服务端日志，看 `upstream_invalid_api_key` 是上游返回的还是网关自己判定的。

## 修复后的验收标准（必须全过才算好）

```bash
pnpm --filter @litigation/server exec tsx ../../scripts/mineru_mcp_probe.ts
```

- 报告文件：`.scan-output/model-smoke/mineru-mcp-probe.json`。
- 通过条件：`parse.ok === true`，且合成图中的 `VISION OK`、`CODE 4827` 被正确识别。
- 通过后再断点重跑 v0.7 失败留档的 323 个扫描件案卷（脚本支持断点续跑）。

## 禁止事项

- 不要把 `listTools` 成功、上传成功、提交成功写成「OCR 已恢复」——只有探针 `parse.ok: true` 算数。
- 不要绕过串行队列、不要合并页数、不要放宽 20 页 / 20MiB 限制。
- 不要把真实案卷拿去试；不要在上报材料里写真实 Key。
- 不要把失败留档改写成成功。
