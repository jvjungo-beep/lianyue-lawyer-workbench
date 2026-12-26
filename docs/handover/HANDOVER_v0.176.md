# v0.176　合并文本与视觉模型设置，API Key 随模型来源自动切换

2026-12-26 · 基线 v0.175（`66d08a0`）

## 背景与思路

- v0.175 上线 DeepSeek 官方模型后，设置页仍保留「文本与推理模型」和「视觉识别模型」两套独立配置，且当文本与视觉来源不同时页面会同时显示「DeepSeek API Key」与「律所统一 API Key」两个输入框；用户反馈界面逻辑太复杂、把模型拆得太散，不符合使用习惯。
- 用户明确要求：
  - 文本与视觉两个模型合并为一套模型设置；
  - 选择律所模型时只填律所 Key，选择 DeepSeek 时只填 DeepSeek Key；
  - 不要再把所有配置项逐块拆开。
- 本轮仅调整前端设置页交互与提交方式，保持后端既有字段（`chatProvider/visionProvider` 等）完全兼容；保存时把文本与视觉统一写为同一来源、同一模型、同一接口地址，并在非律所来源时把同一把 Key 同步给视觉字段，避免用户重复填写。

## 改动内容

### 1. 设置页合并为单一「模型与 API Key」卡片

- `apps/web/src/components/SettingsModal.tsx`：
  - 移除独立的「视觉识别模型」区块及其 `visionProvider / visionModel / visionBaseUrl / visionKey` 页面状态与 `selectVisionProvider`；
  - 原顶部 Key 卡片与文本模型、DeepSeek 思考、律所思考等分区合并为一个卡片：
    - **模型来源**：DeepSeek（官方 API）/ 律所模型－内网 / 律所模型－外网 / OpenAI 兼容／本地模型；
    - **模型**：DeepSeek 显示预设下拉（`deepseek-flash` 默认 / `deepseek-v4-pro` / 自定义），其他来源显示模型名称输入；
    - **API Key**：只有一个输入框，随模型来源切换——律所来源显示「律所 API Key」并保存 `lawFirmApiKey`；DeepSeek 来源显示「DeepSeek API Key」并保存 `chatApiKey`；本地/兼容来源显示「模型 API Key」；
    - **思考等级**：DeepSeek 来源显示关闭/低/高/最高四档；律所来源显示关闭/低/中/高四档；本地/兼容来源不显示；
    - **接口地址与上下文窗口**：收进默认折叠的「高级：接口地址与上下文窗口」，DeepSeek 默认官方 `https://api.deepseek.com`、律所预设自动带出、本地模型才需要填写。
  - 切换模型来源时刷新对应默认模型/地址/上下文窗口（修正了从 DeepSeek 切到 OpenAI 兼容时残留 DeepSeek 模型与地址的问题）。
  - 保存时统一提交 `visionProvider: chatProvider`、`visionModel: chatModel`、`visionBaseUrl: chatBaseUrl`；非律所来源且输入了新 Key 时同步 `visionApiKey: chatKey`，实现「一套模型 + 一个 Key」。

### 2. 测试

- `apps/web/src/deepseekSettings.test.ts` 新增断言：设置页存在统一「模型与 API Key / 模型来源」、按来源显示「律所 API Key」、保存时同步视觉三字段，且不再包含「视觉识别模型」区块和旧 `selectVisionProvider` / `showLawFirmSettings` 分支。

## 修改文件清单

- 前端：`apps/web/src/components/SettingsModal.tsx`。
- 测试：`apps/web/src/deepseekSettings.test.ts`。
- 文档：`docs/handover/HANDOVER_v0.176.md`、`docs/handover/README.md`、`CHANGELOG.md`、`README.md`、`AGENTS.md`。

## 新增 / 变更接口与协议

- 无后端接口与数据字段变更；继续兼容既有 `chat*` / `vision*` 设置。
- 前端保存行为变化：保存设置时将文本与视觉模型来源、模型名、接口地址统一为同一套；律所来源只提交 `lawFirmApiKey`，DeepSeek/兼容来源提交 `chatApiKey` 并同步同值到 `visionApiKey`（二者相等时后端自动沿用）。

## 验证记录

- `pnpm build`：通过（exit 0）。
- `pnpm test:all`：通过（exit 0）：服务端 **854/854**、前端 **312/312**、协作 **29/29**、MCP **4/4**、Python vendor **141/141**、执行计算 **1/1**，合计 **1,341/1,341**，module7 PASS。
- 已重启 3090（PID 19867），`/api/health` 返回 `ok: true`；首页新资源包含「模型与 API Key」「模型来源」「律所 API Key」，不再包含「视觉识别模型」。
- 当前本机设置经重启确认已为 `chatProvider/visionProvider = deepseek`、`deepseek-flash`、官方地址 `https://api.deepseek.com`、上下文 1,000,000，`deepseekReasoningEffort = off`。

## 未测项与后续

- 未在真实浏览器中人工点击切换模型来源、输入 Key 并保存；本轮以构建、接口读取、产物静态资源检查与源码回归断言验证。
- 浏览器若仍停留在旧页面，需要刷新一次加载新的设置页资源。
