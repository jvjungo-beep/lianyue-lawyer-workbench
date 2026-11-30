# v0.53 交接文档：P0 修复——本地/内网模型统一接入 dsh 内核（litigation-local 路由）

日期 2026-11-30。基于 v0.52。

## 背景与设计

**P0 问题**：`canUseDshRuntime()` 旧门限要求 `chatProvider === 'deepseek' && allowCloudModels`，导致律所内网/外网 Qwen、OpenAI 兼容本地模型全部绕开 DeepSeek Harness 内核，退回手写的直连循环。该路径没有自动压缩、没有会话持久化、没有 token 计量，256k 窗口的本地模型存在上下文撑爆风险，也违背了"以 dsh 为统一上下文管家"的架构初衷。旧门限是 v0.12 隐私整改时的保守决定（当时 dsh 只接了 deepseek-official，隐私场景只能整体绕开），不是能力判断。

**修复思路**：dsh 内置的 `@deepseek-ai/dsh-llm-pi-ai` 多提供方适配器在 sdk profile 中本就以休眠态挂载（`dsh-base/cordis.patch.yml`），支持自定义 provider 路由（`baseURL` + `api: openai-completions` + `apiKeyEnv` + 每模型 `contextWindow`）。本轮把本地/内网模型注册为 dsh 的 `litigation-local` 路由，让 dsh 的自动压缩（compaction-basic 按声明的 contextWindow 计算阈值）、会话持久化、工具调度对全部模型生效；直连循环降级为纯兜底。

**顺带修复的两个潜伏 Bug**（冒烟测试中暴露，DeepSeek 路由同样存在）：
1. **服务重启后 dsh 会话静默丢失**：dsh 重启时把磁盘持久化会话重新载入内存 store，SDK 首轮 prompt 无条件 `sessions.create(同id)` 抛 `already exists`，旧代码直接静默回退直连（表现为"重启后模型失忆"）。现捕获该错误后先 `session/resume`（低层 `harness.client.request`）接管历史会话再重试，跨重启记忆实测恢复。
2. **dsh 路径工具轨迹丢失**：pi-ai 路由的 `tool/call` 事件与 `tool/result`（`toolCallId` 嵌在 `data.message` 内、不带工具名）均不被旧提取器识别，`toolTrace` 恒为空。现按实测事件形状解析，并用 callId→name 映射回填 done 条目。

## 文件与接口

| 文件 | 改动 |
| --- | --- |
| `apps/server/src/modelProvider.ts` | `canUseDshRuntime()` 改为只看 `agentEngine === 'dsh'`（隐私由 `resolveChatModel` 在内核启动前强制拦截）；新增 `resolveDshRoutePlan()`：deepseek→`deepseek-official`，其余→`litigation-local`（携带 baseURL/apiKeyEnv/contextWindow/maxTokens）；导出 `DSH_LOCAL_PROVIDER_ROUTE`、`DSH_LOCAL_KEY_ENV`。 |
| `apps/server/src/dshBridge.ts` | `buildLegalPatchYaml()`（导出供测试）：本地路由时在 patch 中向 `llm-pi-ai` 声明 providers 配置（含 contextWindow）；harness 池改按 routeKey（provider\|model\|baseURL\|窗口\|Key）失效重建；子进程注入 `LITIGATION_LOCAL_MODEL_API_KEY`（沿用 `getEffectiveChatApiKey()`，无 Key 用 `local-no-key` 占位）；`DEEPSEEK_BASE_URL` 删除规则不变；`modelLabel` 反映真实模型与本地/云端；新增 already-exists→resume 重试；工具事件提取兼容 pi-ai 形状。 |
| `apps/server/src/config.ts` | 新增 `chatContextWindow`（默认 262144，≥8192 校验），随设置持久化并公开。 |
| `packages/shared/src/types.ts` | `RuntimeSettingsPublic.chatContextWindow: number`。 |
| `apps/web/src/components/SettingsModal.tsx` | 文本模型区新增「上下文窗口（tokens）」输入；选择律所预设时自动带出其 262144；更正"非 DeepSeek 使用通用运行时"的过时文案。 |
| `apps/server/src/tests/modelProvider.test.ts` | 门限新语义 + 路由计划（deepseek/law-firm/openai-compatible 三态、窗口透传、隐私拦截）测试。 |
| `apps/server/src/tests/dshBridge.test.ts` | `buildLegalPatchYaml` 本地路由声明/DeepSeek 不声明的断言。 |

**设置变更**：`PATCH /api/settings` 与设置页新增 `chatContextWindow`；新环境变量 `CHAT_CONTEXT_WINDOW`（仅作初值）；dsh 子进程新增 `LITIGATION_LOCAL_MODEL_API_KEY` 环境变量（pi-ai `apiKeyEnv` 按请求解析）。

## 验证记录

- 全仓构建通过；服务端 115 项、Web 7 项测试全过（新增 2 项）。
- 隔离环境（`CASE_STORAGE_ROOT=/tmp/dsh-smoke`，端口 3199，律所外网 Qwen `qwen3.8-flash`）真实冒烟：
  - 本地模型经 dsh 内核完成两轮对话，`engineUsed: "dsh"`，MCP 工具 `get_case_profile`、`list_case_tree` 真实执行且结果正确，服务端零 fallback 零报错；
  - `toolTrace` 完整呈现 `running → done` 对；
  - **杀掉服务进程重启后**再对话：自动 `session/resume` 接管历史会话，模型记得重启前对话内容（跨重启记忆首次真正生效）；
  - 冒烟产物（含误建的坚果云测试案卷文件夹）已全部清理，确认无残留。

## 新发现的坑或约束

- **pi-ai 事件形状与 deepseek-official 不同**：工具调用块类型为连字符 `tool-call`（旧代码只认下划线 `tool_use`/`tool_call`）；`tool/call` 事件带 `{callId, name}`；`tool/result` 的 `toolCallId` 在 `data.message` 内。后续再改事件提取须以真实探针为准。
- **dsh 会话"already exists"是重启后必然事件**，不是异常；任何新的 dsh 调用方都必须走 resume 兜底。
- `resolveDshRoutePlan()` 每次调用都会过 `resolveChatModel()` 的隐私断言，隐私拦截点在内核启动之前，不要在桥接层绕过。
- 直连兜底循环仍无自动压缩（仅 12 条×4000 字符历史截断）；正常路径已不依赖它，但 dsh 启动失败回退时大案卷仍有窗口压力，后续可补工具结果剪枝。
- compaction 阈值按声明的 `contextWindow` 计算（默认 0.8×窗口、预留 65536 headroom）；换更小窗口的模型务必在设置页改上下文窗口，否则压缩阈值虚高。

## 遗留待办与下一轮优先级建议

1. **上下文可见性**（用户明确要求）：把 dsh 的 `compaction/start|summary`（含 `shadowedTokenCount`）与 token 用量透传到前端，对话面板加用量指示与"已自动压缩"提示。
2. **自动翻篇**：sessionId 代次化（`litigation-<caseId>-gN`），超 N 天自动开新会话并注入前情提要；「清空记录」升级为「开启新对话」（清 DB + 递增代次）。
3. DeepSeek 官方路由下 `tool/call` 事件是否同样发射未实测；若发射，工具 running 条目可能重复一条（已按 name+status 连续去重，影响仅限展示）。
4. 正式 3090 部署后需用真实案卷回归一轮（本轮冒烟用的是合成案件）。
