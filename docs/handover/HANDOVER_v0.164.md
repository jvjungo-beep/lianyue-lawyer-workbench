# HANDOVER v0.164 — 律所默认模型统一切换为 `hy4.1-flash` 并默认关闭思考（`no_think`）

- 日期：2026-12-25
- 基线：v0.163（`c682ee7`）
- 范围：统一将律所内外网模型预设与本机持久化后台配置切换为 `hy4.1-flash`，新增 `off`（关闭思考）档位并设为默认，按实测网关协议打通直连、视觉识别与 `dsh`（网页办案/工作流/微信主 Agent）全链路关闭思考。

## 1. 背景与实测协议发现

1. **实测 `https://47.107.140.75:9443/v1/models`**：网关当前已切换为 `hy4.1-flash`（别名指向 `Hy4.1-flash-NVFP4`，`max_model_len: 262144`）。
2. **实测 `hy4.1-flash` 思考开关协议**：
   - 直接在顶层传 `reasoning_effort: "low" | "medium" | "none"` 会被模型模板拒绝（`HTTP 400: reasoning_effort error : ..., should be no_think/high`）；
   - 直接在顶层传 `reasoning_effort: "no_think"` 会被 vLLM OpenAI 校验拒绝（`HTTP 400: literal_error`）；
   - 传 `chat_template_kwargs: { "enable_thinking": false }` 会被忽略（仍产生约 44 reasoning tokens）；
   - **唯一在 `/v1/chat/completions` 与 `/v1/responses` 同时生效的关闭思考协议**是顶层不传非法 `reasoning_effort`，改传 **`chat_template_kwargs: { "reasoning_effort": "no_think" }`**（实测 `reasoning_tokens: 0`，且 `/v1/responses` 图片视觉仍正常识别纯红 PNG 返回「红色」）。
3. **全链路统一改造**：
   - **共享预设与类型**（`packages/shared/src/types.ts`、`packages/shared/src/modelPresets.ts`）：`QwenReasoningEffort` 与 `QWEN_REASONING_EFFORTS` 新增 `'off'`；新增 `isHy41FlashModel(model)`；`LAW_FIRM_MODEL_PRESETS` 内外网默认 `model` 均改为 `'hy4.1-flash'`、`defaultReasoningEffort` 改为 `'off'`。
   - **直连与路由**（`apps/server/src/modelProvider.ts`、`apps/server/src/config.ts`）：默认思考档位改为 `'off'`；`getModelRequestDefaults()` 对 `hy4.1-flash` 统一改用 `chat_template_kwargs: { reasoning_effort: effort === 'high' ? 'high' : 'no_think' }`（避免存量 `low/medium` 配置触发 400）；`resolveDshRoutePlan()` 对 `hy4.1-flash` 输出 `api: 'openai-completions'`、`reasoningEffort: 'off'`（或 `'high'`）及 `chatTemplateReasoning: { off: 'no_think', high: 'high' }`。
   - **`dsh` 内核 Patch**（`apps/server/src/dshBridge.ts`）：通过 `@deepseek-ai/dsh-llm-pi-ai` 原生 `compat.thinkingFormat: chat-template` + `chatTemplateKwargs.reasoning_effort.$var: thinking.effort` + `reasoningEfforts: { off: no_think, high: high }` 下发关闭思考，并纳入 `dshRouteKey` 指纹，确保网页办案、工作流与微信主 Agent 全链路生效。
   - **视觉识别**（`apps/server/src/docParser.ts`）：`requestLawFirmVisionResponses()` 保留 `/v1/responses` 真实读图能力，对 `hy4.1-flash` 非 `high` 档改发 `chat_template_kwargs: { reasoning_effort: 'no_think' }`。
   - **设置界面与本机持久化配置**（`apps/web/src/components/SettingsModal.tsx` 与本机 `/Volumes/external 4t/自研harness/.litigation-harness-settings.json`）：设置页默认模型更新为 `hy4.1-flash`、新增「关闭思考（HY4.1 flash 默认，推荐）」为默认选项；本机私有配置文件已原子更新 `chatModel` / `visionModel` 为 `hy4.1-flash`、`qwenReasoningEffort` 为 `off`、`agentEngine` 为 `dsh`（权限保持 `0600`，不入库）。

## 2. 修改文件清单

- `packages/shared/src/types.ts`
- `packages/shared/src/modelPresets.ts`
- `apps/server/src/config.ts`
- `apps/server/src/modelProvider.ts`
- `apps/server/src/dshBridge.ts`
- `apps/server/src/docParser.ts`
- `apps/web/src/components/SettingsModal.tsx`
- `apps/server/src/tests/modelProvider.test.ts`
- `apps/server/src/tests/dshBridge.test.ts`
- `apps/server/src/tests/evidence.test.ts`
- `apps/server/src/tests/runtimeSecurity.test.ts`
- `docs/handover/HANDOVER_v0.164.md`
- `docs/handover/README.md`
- `CHANGELOG.md`
- `README.md`
- `AGENTS.md`

## 3. 已实测项

- **真实网关直连实测**（`https://47.107.140.75:9443/v1/chat/completions` + `hy4.1-flash`）：返回 `"OK"`，`reasoning: null`，`completion_tokens_details.reasoning_tokens: 0`。
- **真实网关视觉实测**（`https://47.107.140.75:9443/v1/responses` + 16x16 纯红 PNG + `hy4.1-flash` + `no_think`）：HTTP 200，识别返回 `"红色"`，`reasoning_tokens: 0`。
- **真实 `dsh` 内核实测**（`runDshWorkflow` 使用 `reasoning: off` + `compat.thinkingFormat: chat-template`）：正常启动并返回 `"OK"`。
- **`pnpm build`**：exit 0（前端产物 `index-Dqm7qFSN.js` / `index-nCHe1apV.css`）。
- **`pnpm test:all`**：exit 0，合计 **1,258 / 1,258 通过 + module7 PASS（0 失败）**：
  - Server：**801 / 801**
  - Web：**282 / 282**
  - Collab Server：**29 / 29**
  - Legal MCP：**4 / 4**
  - Python 委托生成器：**141 / 141**
  - 执行计算：**1 / 1**
  - Module 7：**PASS**
- **本地 3090 服务重启与验证**：重启后实测 `/api/health`、`GET /api/settings`（确认 `chatModel: "hy4.1-flash"`、`visionModel: "hy4.1-flash"`、`qwenReasoningEffort: "off"`）及首页静态资源哈希。

## 4. 未测项与注意事项

1. `dsh` 走 `openai-completions` 时网关对图片输入会丢弃（已在实测中复现），因此扫描件与图片识读仍由 `docParser.ts` 通过 `/v1/responses` + `chat_template_kwargs.reasoning_effort = "no_think"` 承担；如后续网关修复 `openai-responses` 对 `pi-ai` 模板参数或 `completions` 读图支持，可再统一开启 `dsh` 原生 `input: ['text', 'image']`。
2. 同事机器上若本地 `.litigation-harness-settings.json` 仍保存了旧的 `qwen3.8-flash`，在设置页点选一次「律所模型－外网／内网」或手动改为 `hy4.1-flash` 并选「关闭思考」保存即可同步生效。
