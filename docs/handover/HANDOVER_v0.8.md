# 项目交接文档 — HANDOVER v0.8（千问多模态 Responses 修复）

- **版本**：`v0.8`
- **日期**：2026-11-28
- **基线**：`HANDOVER_v0.7.md`
- **代码仓库**：`/Volumes/external 4t/定制Harness项目`
- **本轮范围**：重新排查 Qwen 图片识别；确认模型具备多模态能力，定位并修复工作台视觉请求协议，不改变既有模型预设和密钥。

## 一、结论与根因

此前“Qwen 未收到图片”的现象不是模型不具备多模态能力，也不是 Base URL、模型名称或 API Key 配置错误。根因是当前网关对图片输入存在协议差异：

- OpenAI Chat Completions 的 `image_url` 请求虽返回 HTTP 200，但模型没有实际收到图片。
- Anthropic `/v1/messages` 的 Base64 图片请求也复现同一问题。
- **OpenAI Responses 的 `input_image`，并显式携带 `detail: "auto"`，能够真实识别图片。**
- 该网关的 Responses 参数校验将图片 `detail` 视为必填；缺少时返回 400，并明确提示 `ResponseInputImageParam.detail` 缺失。补上后请求成功。

因此，律所 Qwen 视觉解析已切换至 Responses；其他 DeepSeek／OpenAI 兼容视觉提供商继续使用原 Chat Completions，不受影响。

## 二、真实对照实验

仅使用本地生成的合成图片，内容为 `VISION OK`、`CODE 4827` 和红色圆形，不含案卷或个人数据。

| 请求方式 | 结果 |
| --- | --- |
| Chat Completions，现有默认思考与输出参数 | HTTP 200，但回答“未收到图片” |
| Chat Completions，去掉思考参数、PNG | 未收到图片 |
| Chat Completions，图片前置、JPG | 未收到图片 |
| Chat Completions，模型名 `Qwen3.8-Flash-Next` | 未收到图片 |
| Chat Completions，模型名 `qwen38-27b` | 未收到图片；响应模型仍显示 `Qwen3.8-Flash-Next` |
| Chat Completions，增加 `detail: high` | 未收到图片 |
| Chat Completions，流式 | 未收到图片 |
| Chat Completions，原始 fetch，不经过 SDK | 未收到图片 |
| Anthropic `/v1/messages` Base64 | 未收到图片 |
| **Responses `/v1/responses`，`input_image` + `detail: auto`** | **成功读出两行文字及红色圆形** |

`/models` 实际返回 `qwen38-27b`、`qwen3.8-flash`、`Qwen3.8-Flash-Next`。响应模型名称未随请求别名变化，但本实验不据此单独推断网关路由行为；修复依据是 Responses 的真实图片识别结果。

脱敏对照结果：`.scan-output/model-smoke/qwen-vision-diagnosis.json`。该文件不保存密钥或图片 Base64。

## 三、代码改动

### 服务端

- `apps/server/src/docParser.ts`
  - 律所 Qwen 图片请求改用 `${visionBaseUrl}/responses`。
  - 使用 `input_image` 数据 URL，并显式发送 `detail: "auto"`。
  - Responses 使用 `max_output_tokens`，不再误用 Chat Completions 的 `max_tokens`。
  - 通过 `text.format` 请求 JSON 对象；系统提示禁止输出分析过程或 Markdown。
  - 新增 Responses 输出文本提取，忽略推理块，只读取 `output_text`。
  - 保留“未收到图片”和空转写防假成功逻辑。
  - 支持从带前后说明的返回中提取 JSON；完全非 JSON 时保留真实返回文本。
  - 请求设置 120 秒超时；HTTP 错误明确抛出，继续走既有 MinerU 回退链。
  - 非律所视觉提供商保持原 Chat Completions 实现。

内部 `parseMethod: "deepseek_vision"` 为兼容既有数据结构暂时保留；面向用户的 `visualNotes` 已显示真实律所模型通道，不代表实际调用了 DeepSeek。

### 测试与诊断工具

- `apps/server/src/tests/evidence.test.ts`：新增 Responses 正文提取测试，确保推理块不会混入 OCR 正文。
- `scripts/create_vision_probe.py`：生成不含真实信息的 PNG／JPG 合成测试图。
- `scripts/qwen_vision_diagnose.ts`：可复现的多协议、多模型、多传输方式对照诊断。
- `scripts/verify_vision_fallback.ts`：改为通过正式 `parseDocumentFile` 链验证 Qwen 图片正文，失败时返回非零状态，不再把预期失败当作通过。
- `README.md`：更新 Qwen 视觉通道说明和已知边界。

## 四、配置与兼容性

- 没有新增或删除业务 HTTP API。
- 没有修改当前 `chatProvider`、`visionProvider`、Base URL、模型名称或个人 Key。
- 当前仍为 `law-firm-extranet` / `qwen3.8-flash`；视觉 Base URL 为 `https://47.107.140.75:9443/v1`。
- 不改变 DeepSeek、其他 OpenAI 兼容模型、DSH、MinerU 或案卷存储结构。
- 不需要修改 `.env`，严禁将真实 Key 写入诊断报告、代码或交接文档。

## 五、验证记录

执行：

```bash
pnpm build && pnpm test
pnpm --filter @litigation/server exec tsx ../../scripts/verify_vision_fallback.ts
```

结果：

- shared、legal-mcp、server、web 全量构建通过；只有既有 Vite 大包体积警告。
- **23 / 23 测试通过，0 失败**。
- 正式 `parseDocumentFile` 图片解析返回 `ok: true`、`parseStatus: ready`、`understoodImage: true`。
- 合成图正文准确返回 `VISION OK` 和 `CODE 4827`，视觉说明识别到红色圆形。
- 正式服务已重启；`/api/health` 返回 `ok: true`、`engine: direct`、`model: qwen3.8-flash`。
- `/api/settings` 确认文本与视觉均为 `law-firm-extranet`，模型均为 `qwen3.8-flash`，律所 Key 仅确认“已配置”，未输出真实值。

## 六、边界与后续建议

1. 本轮修复覆盖 PNG、JPG、JPEG、WEBP 图片。扫描版 PDF 当前仍直接进入 MinerU，不会因本次图片修复自动恢复。
2. v0.7 中 323 个失败案卷没有在本轮自动重跑，也没有改写原审计结果；其中扫描 PDF 仍需有效 MinerU，或后续新增“PDF 逐页渲染后走 Qwen Responses”的解析链。
3. 千问内网地址的既有空响应问题本轮未重测，不能写成已解决。
4. 后续若修改网关，应重新运行合成图片验收；不能只看 HTTP 200，必须核对模型确实读出图片中的唯一标记。
5. 安全专项仍按业主要求暂缓，本轮没有擅自改变鉴权、CORS 或隐私策略。
