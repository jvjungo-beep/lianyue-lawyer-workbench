# v0.175　新增 DeepSeek 官方模型选择、专属 Key 与四档思考等级

2026-12-26 · 基线 v0.174（`b61cc23`）

## 背景与思路

- 2026-12-26 约 21:48 微信法院短信后台识别失败，排查确认律所模型网关 `https://47.107.140.75:9443` 的 `/v1/models`、`/v1/chat/completions` 与 `/mineru/mcp` 均返回 nginx `502 Bad Gateway`，上游模型服务不可用；法院短信链路本身下载正常，PDF 已保留，但结构化识别因网关 502 全部失败。
- 用户希望工作台不再单点依赖律所网关：可以直接选择 DeepSeek 模型，默认调用 DeepSeek 官方 API，只需输入 DeepSeek 的 API Key，并能在设置里自行调整思考等级。
- 现有代码已有 `deepseek` provider 与 dsh 原生 `deepseek-official` 路由，但设置页只是自由填写模型名、没有 DeepSeek 模型选项与专属 Key 提示，也没有把思考档位传给 DeepSeek 官方 API 或 dsh 的 `llm-deepseek` 配置。本次围绕这些缺口补齐，不改动既有的律所 Qwen 预设。
- 参考 DeepSeek 官方当前接口：官方模型为 `deepseek-flash`（默认）与 `deepseek-v4-pro`；`reasoning_effort` 支持 `none`（关闭思考）/ `low` / `high` / `max`，省略时默认开启思考且强度为 high；dsh 内置 `llm-deepseek` 适配器的 `reasoningEffort` 同样接受 `off` / `low` / `high` / `max`。

## 改动内容

### 1. 共享模型预设与设置类型

- `packages/shared/src/modelPresets.ts`：
  - 新增 `DEEPSEEK_REASONING_EFFORTS = ['off', 'low', 'high', 'max']`、`DEEPSEEK_OFFICIAL_BASE_URL = 'https://api.deepseek.com'`、`DEFAULT_DEEPSEEK_MODEL = 'deepseek-flash'`、`DEFAULT_DEEPSEEK_CONTEXT_WINDOW = 1000000`、`DEFAULT_DEEPSEEK_REASONING_EFFORT = 'off'`；
  - 新增 `DEEPSEEK_MODEL_PRESETS`：`deepseek-flash`（默认，快速）与 `deepseek-v4-pro`（旗舰），并提供 `getDeepSeekModelPreset()`。
- `packages/shared/src/types.ts`：
  - 新增 `DeepSeekReasoningEffort = 'off' | 'low' | 'high' | 'max'`；
  - `RuntimeSettingsPublic` 新增 `deepseekReasoningEffort`。

### 2. 服务端设置持久化与校验

- `apps/server/src/config.ts`：
  - `RuntimeConfig` 新增 `deepseekReasoningEffort`，初始值读取本机设置文件 `deepseekReasoningEffort`，其次环境变量 `DEEPSEEK_REASONING_EFFORT`，最后默认 `off`（旧设置文件缺少该字段时自动回退 `off`，完全兼容）；
  - `/api/settings` PATCH 白名单与持久化 schema 接受 `deepseekReasoningEffort`，非法值（如 `medium`/`invalid`/数字）400 拒绝且不部分修改内存；
  - `getPublicSettings()` 返回该字段；
  - DeepSeek 默认模型/地址回退改用共享常量。

### 3. 直连调用思考等级

- `apps/server/src/modelProvider.ts`：
  - `ResolvedModelConfig` 新增 `deepseekReasoningEffort`；`resolveChatModel()` 在 `chatProvider === 'deepseek'` 时取设置值，并支持单次请求覆盖映射：`off → off`、`low → low`、`medium/high → high`；`resolveVisionModel()` 在视觉提供商为 DeepSeek 时沿用同一全局档位；
  - `getModelRequestDefaults()` 对 DeepSeek provider 返回 `reasoning_effort`：`off` 发送 `none`，其余发送 `low` / `high` / `max`（兼容 OpenAI SDK 4.x 类型尚未声明 `none`/`max` 的现状，运行时原样序列化）；律所 Qwen 预设逻辑保持不变。

### 4. dsh 办案内核与微信/工作流补丁

- `apps/server/src/modelProvider.ts`：
  - `DshRoutePlan` 新增 `deepseekReasoningEffort`（官方路由）与 `localRoute.deepseekReasoning`（自定义兼容端点）；
  - 精确官方地址（`https://api.deepseek.com` / `/v1`）走内置 `deepseek-official`，带上工作台思考档位，输出上限从旧 8192 提高到 65536（对齐 DeepSeek 思考模式默认 64K，避免高/最高档思考被截断）；
  - 自定义 DeepSeek 兼容地址仍走 `litigation-local`（确保不把自定义代理静默改为官方云端），并声明 `deepseekReasoning` 档位。
- `apps/server/src/dshBridge.ts`：
  - 官方路由生成 `- id: llm-deepseek\n  config:\n    reasoningEffort: <off|low|high|max>`，覆盖办案、只读庭前准备、待办与日志、工作流与微信补丁；
  - 自定义 DeepSeek 兼容端点生成 pi-ai `compat.thinkingFormat: deepseek`、`reasoningEfforts: off/low/high/max` 与路由级 `reasoning`；
  - `dshRouteKey` 纳入 `deepseekReasoningEffort` / `deepseekReasoning`，设置切换思考等级后自动重建对应 dsh 会话，避免旧子进程继续使用旧档位。

### 5. 设置页 UI

- `apps/web/src/components/SettingsModal.tsx`：
  - 提供商选项改为「DeepSeek（官方 API）」，选中后默认 `https://api.deepseek.com`、`deepseek-flash`、上下文 1,000,000 tokens；
  - DeepSeek 模型下拉提供 `deepseek-flash`（默认，快速）、`deepseek-v4-pro`（旗舰）与「自定义模型…」；
  - API Key 区在聊天提供商为 DeepSeek 时显示专属「DeepSeek API Key」输入框并保存到既有 `chatApiKey`（本机 `0600` 设置文件，不入坚果云）；当聊天与视觉分别使用律所/DeepSeek 时，同时显示两类 Key 输入，不再相互遮挡；
  - 新增「DeepSeek 思考等级」面板：关闭思考（默认，响应更快）/ 低 / 高（官方默认强度）/ 最高（深度思考，较慢），保存为 `deepseekReasoningEffort`；
  - 视觉提供商选择 DeepSeek 时默认地址/模型同步使用官方常量。

### 6. 环境示例

- `.env.example` 增加 `DEEPSEEK_REASONING_EFFORT=off` 说明。

## 修改文件清单

- 共享：`packages/shared/src/modelPresets.ts`、`packages/shared/src/types.ts`。
- 服务端：`apps/server/src/config.ts`、`apps/server/src/modelProvider.ts`、`apps/server/src/dshBridge.ts`。
- 前端：`apps/web/src/components/SettingsModal.tsx`。
- 配置示例：`.env.example`。
- 测试：`apps/server/src/tests/modelProvider.test.ts`、`apps/server/src/tests/dshBridge.test.ts`、`apps/server/src/tests/runtimeSecurity.test.ts`、`apps/web/src/deepseekSettings.test.ts`。
- 文档：`docs/handover/HANDOVER_v0.175.md`、`docs/handover/README.md`、`CHANGELOG.md`、`README.md`、`AGENTS.md`。

## 新增 / 变更接口与协议

- `GET /api/settings` 与 `PATCH /api/settings` 新增 `deepseekReasoningEffort: 'off' | 'low' | 'high' | 'max'`；PATCH 非法值返回 400，缺省兼容旧设置文件。
- 环境变量新增可选 `DEEPSEEK_REASONING_EFFORT`（`off` 默认 / `low` / `high` / `max`）。
- DeepSeek 直连 OpenAI 兼容请求体新增 `reasoning_effort: 'none' | 'low' | 'high' | 'max'`（不改变律所预设的 `chat_template_kwargs` / `reasoning_effort` 行为）。
- dsh 补丁新增 `- id: llm-deepseek config reasoningEffort` 覆盖；自定义 DeepSeek 端点补丁新增 `compat.thinkingFormat: deepseek` 与 `reasoningEfforts`。
- `DshRoutePlan` 新增 `deepseekReasoningEffort?` 与 `localRoute.deepseekReasoning?`；DeepSeek 官方 `maxTokens: 65536`。
- 模型预设常量 `DEEPSEEK_MODEL_PRESETS` 等从 `@litigation/shared` 导出。

## 验证记录

- `pnpm build`：通过（exit 0，shared / legal-mcp / collab-server / server / web）。
- `pnpm test:all`：通过（exit 0）：服务端 **854/854**、前端 **311/311**、协作 **29/29**、MCP **4/4**、Python vendor **141/141**、执行计算 **1/1**，合计 **1,340/1,340**，module7 PASS。
- 新增/更新回归：
  - DeepSeek 四档思考映射与直连 `reasoning_effort`（off→none、low/high/max）；
  - DeepSeek 单次覆盖与全局设置、官方/自定义 baseURL 的 dsh 路由计划；
  - 设置 PATCH 拒绝非法 `deepseekReasoningEffort`，成功保存写入 0600 设置文件并公开读取；
  - dsh patch 生成官方 `llm-deepseek.reasoningEffort`（含只读补丁）与自定义端点 `thinkingFormat: deepseek` / `reasoningEfforts`；
  - 设置页 UI 源码断言（DeepSeek 官方 API、模型预设、专属 Key、四档思考档位）。
- 使用 dsh 真实 `--dump-config` 验证生成补丁可被内核加载：
  - 官方补丁输出 `- id: llm-deepseek` → `reasoningEffort: max`；
  - 自定义代理补丁输出 `thinkingFormat: deepseek` 与 `reasoningEfforts`。
- 已重启 3090 为新构建（PID 11016）：`/api/health` 返回 `ok: true`，`/api/settings` 已返回 `deepseekReasoningEffort: "off"`，首页资源包含 «DeepSeek（官方 API）» 与 «DeepSeek 思考档位» 新 UI 字样。

## 未测项与后续

- **未使用真实 DeepSeek 官方 API Key 发起线上推理**：本机当前设置仍保持律所网关（未替用户切换，也未消费用户 DeepSeek 额度）；需用户在「设置 → 模型与密钥」选择 DeepSeek（官方 API）、粘贴自己的 Key、选择模型与思考等级保存后实测。
- 未在真实浏览器中人工点击新设置控件走完保存/切换；本轮以构建、源码断言、接口校验与 dsh dump-config 验证为主。
- 律所网关 502 根因未在本仓库内修复（属远端 pro6000d 服务）；其恢复情况不影响 DeepSeek 官方通道切换。
- 后续可考虑：在设置页新增「测试 DeepSeek 连接」按钮；为微信法院短信后台识别失败增加自动重试与微信失败提示（上一轮故障暴露的体验缺口）。
