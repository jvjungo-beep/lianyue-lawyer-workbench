# 项目交接文档 — HANDOVER v0.11（MinerU 直连备用通道与 OCR 恢复）

- **版本**：`v0.11`
- **日期**：2026-11-28
- **基线**：`HANDOVER_v0.10.md`
- **本轮范围**：只使用合成图片／一页 PDF 排查并修复 MinerU OCR；不读取或上传真实案卷，不修改串行队列、逐页映射和体积限制。

## 一、本轮改动目标与设计思路

v0.9 已确认 MCP 能连接、上传和提交，但 Worker 返回 `upstream_invalid_api_key`。本轮没有重复修改 Bearer 或 URL，而是借助本机既有 `lianyue-shenzhen-ocr` 直连链路做交叉验证：

1. `https://47.107.140.75:9443/ocr` 健康检查返回 MinerU `4.2.3`。
2. 同一类个人 Key 访问 `/v1/tasks` 未被 401／403 拒绝。
3. 合成图通过 `/ocr/v1/tasks` 真实 OCR，约 4 秒返回 `VISION OK CODE 4827`。

因此，个人 Key 本身可用于 MinerU 直连服务；原故障仍位于 MCP 适配器／Worker 的上游鉴权这一跳。为立即恢复智能体，客户端增加仅限上游鉴权错误触发的 REST 备用通道，而不是等待远端部署修复。

## 二、实现行为

默认仍先走既有 MCP。只有错误信息包含 `upstream_invalid_api_key` 或 `invalid_token` 时才切换：

```text
MCP 上传／提交／轮询
  → 若 Worker 返回上游鉴权错误
  → POST {MINERU_BASE_URL}/ocr/v1/tasks
  → PUT 服务端返回的上传地址
  → GET /v1/tasks/{task_id}，每 3 秒轮询，10 分钟超时
  → 下载结果 ZIP，仅提取 markdown.md
```

- 服务返回的 loopback URL 会重锚定到实际公网端点，并补全 `/ocr` 前缀。
- 同一份多页 PDF 一旦首 chunk 切换成功，后续 chunk 直接走 REST，避免每页重复经历一次 MCP 失败。
- 其他 MCP 错误不自动掩盖，仍按原逻辑抛出。
- 直连失败时同时保留 MCP 原错误与直连错误，不生成假正文。
- 严格 FIFO 并发 1、多页逐页任务、真实物理页码、单 chunk 19MiB 上限和 10 分钟超时均保持不变。

## 三、文件与配置变化

- 修改 `apps/server/src/mineruClient.ts`：新增直连任务、URL 重锚定、ZIP Markdown 提取和鉴权故障切换。
- 新增 `apps/server/src/tests/mineruClient.test.ts`：4 项 URL／ZIP 单元测试。
- 修改 `apps/server/package.json`、`pnpm-lock.yaml`：新增直接依赖 `fflate@0.8.3`。
- 修改 `scripts/mineru_mcp_probe.ts`：`parse.ok` 现在同时要求非空正文和正确识别 `VISION`／`4827`；识别不符时进程非零退出。
- 修改 `README.md`、根故障交接文档、`AGENTS.md` 及交接索引，登记恢复结果和原 MCP 遗留故障。
- 无新增环境变量；REST 地址由现有 `MINERU_BASE_URL` 派生为 `/ocr`。

## 四、验证记录

### 自动化

- 四个 workspace 包逐一执行生产构建：全部通过。
- 服务端测试：**27/27 通过**，其中新增 MinerU 测试 4 项。
- 构建仅有既有 Vite 大 chunk 警告，无 TypeScript 错误。

### 合成 PDF 全链路

运行既有探针，个人 Key 仅从本机受保护配置注入当前进程，未写入文档或日志：

```bash
pnpm --filter @litigation/server exec tsx ../../scripts/mineru_mcp_probe.ts
```

实际状态序列：

1. MCP 连接和工具列表成功。
2. MCP 上传、提交成功，Worker 仍返回 `failed / upstream_invalid_api_key`。
3. 客户端自动切换直连 REST。
4. 直连任务 `completed`。
5. `.scan-output/model-smoke/mineru-mcp-probe.json` 最终为：
   - `parse.ok = true`
   - `pageCount = 1`
   - `chunkCount = 1`
   - `understoodImage = true`
   - 正文预览：`## VISION OK CODE 4827`

本轮没有使用真实案卷，没有把 MCP 的连接成功或上传成功冒充解析成功。

## 五、遗留问题与下一步

1. **原 MCP Worker 上游 Key 故障没有被远端修复**；部署方仍应检查网关／Worker 日志和服务端上游 Key。当前恢复的是智能体整体 OCR 可用性。
2. 本轮未重跑 v0.7 的 323 个失败扫描件；当前机器未挂载原案卷存储 `/Volumes/external 4t/自研harness`，不得伪造重跑结果。
3. 当前 checkout 的 3090 端口没有运行中的后端进程，因此本轮无服务可重启；下次正常启动即加载新代码。
4. 工作区出现的其他业务代码与 `design/` 改动不是本轮产生，不纳入本次修复提交。
