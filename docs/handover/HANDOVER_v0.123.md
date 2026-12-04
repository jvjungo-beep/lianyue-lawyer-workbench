# v0.123 恢复外网千问的 dsh 原生读图

## 背景与处理

- Qwen3.8-Flash 支持图片输入。此前工作台向 dsh 注册该路由时固定声明 `input: [text]`，原生 `read_image` 在发送模型请求前即被拒绝。
- 对当前律所外网网关发送含随机编号的合成图。Chat Completions 返回 HTTP 200，模型提示未收到图片。Responses 的 `input_image` 正常识别，流式请求能收到包含正确编号的输出。网关已有所需接口，本次改动落在工作台的 dsh 路由。
- 与律所外网预设的模型和地址完全匹配时，dsh 通过 `openai-responses` 路由，声明 `input: [text, image]`。内网、其他模型及自定义端点沿用其原有协议。dsh 续用现有会话标识。

## 文件与接口

- `apps/server/src/modelProvider.ts` 在 dsh 路由计划中标出协议与输入模态。
- `apps/server/src/dshBridge.ts` 将路由计划写入 Cordis patch。协议或模态变化会重建对应内核进程。这版沿用工作台原有 HTTP 接口和模型密钥。
- `apps/server/src/tests/modelProvider.test.ts` 覆盖已验证外网路由、内网、模型覆盖和代理地址覆盖。`dshBridge.test.ts` 的路由测试使用带协议与模态的计划。

## 验收边界

- 四包构建通过。服务端 468 项、Web 81 项回归全部通过。
- 用发布代码和实际外网网关验证 dsh 原生 `read_image` 读出合成图的随机编号，重启隔离内核后同会话可接续。文本文件读取、结构化输出和网页办案法律 MCP 也通过实测。
- 本机 3090 已重启，健康检查返回原有存储与模型配置。首页资源与本版构建一致，微信记录接口可读取。
- 验收图片及文本为隔离环境生成的合成材料。未向真实微信联系人发送消息。
- 本次验证对象为律所外网 Qwen3.8-Flash。内网视觉和微信收到的图片附件入口不在本版验收范围内。
