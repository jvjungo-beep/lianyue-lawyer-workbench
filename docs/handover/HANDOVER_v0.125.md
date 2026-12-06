# v0.125 工作台统一 Qwen 思考档位

验收日期为 2026-12-06，基线为 v0.124。本轮把 Qwen 思考档位纳入工作台自身的设置、持久化和全部模型路由，默认 `low`，可选 `low / medium / high`，不修改用户本机 `~/.dsh`。

## 一、背景与设计

- 旧律所 Qwen 预设在直连 Chat Completions 中固定发送 `reasoning_effort: medium`；主要办案、工作流和微信使用的 dsh 自定义路由没有显式推理档位，由网关默认行为决定。
- 本工作台的大部分 Qwen 工作属于分类、抽取、查询、登记和按模板办理等事务性任务。默认低档优先速度，中档用于多步核对，高档用于复杂分析，避免全局高思考造成不必要的延迟和 token 消耗。
- 设置归工作台所有，保存在现有 `.litigation-harness-settings.json`，通过既有原子写入与 0600 权限保护；旧配置没有该字段时回退 `low`。功能随代码发布，其他电脑部署同一版本即可使用，不依赖某台电脑的手工 dsh 配置。
- 只对律所 Qwen 预设追加推理参数。DeepSeek 官方和普通 OpenAI 兼容模型保持原行为，避免向不支持该参数的端点发送未知字段。

## 二、设置与接口

- 新增共享类型 `QwenReasoningEffort = 'low' | 'medium' | 'high'` 和常量 `QWEN_REASONING_EFFORTS`。
- `RuntimeSettingsPublic` 新增 `qwenReasoningEffort`；`GET /api/settings` 返回当前档位。
- `PATCH /api/settings` 接受可选 `qwenReasoningEffort`，仅允许三档；`off`、非法字符串和错误类型返回 400，且不部分修改内存。老客户端省略该字段时保留当前值。
- 新增可选环境变量 `QWEN_REASONING_EFFORT=low`，优先级为持久化设置 > 环境变量 > `low`。
- 设置页「模型与密钥 → 律所 Qwen 思考与接口」新增选择器：低（日常事务，推荐）、中（多步核对）、高（复杂分析，较慢）。

## 三、模型路由实现

### 1. 直连与视觉

- `ResolvedModelConfig` 携带当前 Qwen 档位；`getModelRequestDefaults()` 不再固定 medium，而是发送当前 `reasoning_effort`。
- 律所视觉 Responses 手工请求同步发送 `reasoning: { effort: 当前档位 }`，不再遗漏该链路。

### 2. 全部 dsh 路由

`buildLocalRouteSection()` 是本地 pi-ai 路由的唯一生成点，本轮在这里同时写入：

- provider 级 `reasoning: low|medium|high`；
- model 级 `reasoningEfforts` 的 `low/medium/high` 映射。

自定义模型不能只写 provider `reasoning`，否则 dsh 会把没有推理能力声明的模型当作非推理模型。写入两项后，Chat Completions 最终发送 `reasoning_effort`，Responses 最终发送 `reasoning.effort`。

同一构造器覆盖：

- 网页普通办案；
- 只读庭前准备及 `- insert:` 形式的最小 patch；
- 工作流；
- 微信主 Agent。

### 3. 切换后的运行时行为

- 档位加入 `dshRouteKey()`。进行中的任务自然使用旧配置完成；后续任务关闭旧档位内核并启动新内核，避免 patch 虽重写但子进程仍复用旧档位。
- 未提供 `off`，不声称能关闭网关侧推理。

## 四、修改文件

| 文件 | 内容 |
| --- | --- |
| `packages/shared/src/types.ts` | Qwen 三档类型与公开设置字段 |
| `packages/shared/src/modelPresets.ts` | 三档常量，预设默认 low |
| `apps/server/src/config.ts` | 启动归一化、严格校验、原子持久化、公开设置 |
| `apps/server/src/modelProvider.ts` | 直连参数与 dsh 路由计划使用当前档位 |
| `apps/server/src/dshBridge.ts` | dsh reasoning/reasoningEfforts 与缓存指纹 |
| `apps/server/src/docParser.ts` | 视觉 Responses 推理参数 |
| `apps/web/src/components/SettingsModal.tsx` | 三档选择、回填、保存与说明 |
| `.env.example` | `QWEN_REASONING_EFFORT` 示例 |
| `apps/server/src/tests/{runtimeSecurity,modelProvider,dshBridge,wechatAgentRuntime,agentRunControl,evidence}.test.ts` | 设置、真实请求体、YAML、缓存和视觉回归 |

## 五、验证记录

- 四包构建通过：shared、legal-mcp、server、web。
- 服务端 **474/474**、Web **81/81**、法律 MCP **3/3** 通过。
- 委托生成器 Python **120/120**、执行计算 **1/1** 通过。
- 本地伪模型请求体验证：Qwen 直连 Chat Completions 携带 `reasoning_effort: medium`；视觉 Responses 携带 `reasoning: { effort: high }`。
- 普通 patch、`- insert:` patch、微信 patch 均断言当前档位和三档映射；DeepSeek 官方不带这些字段。
- 只把档位从 low 改为 high 的运行时测试确认：旧任务完成、旧内核 close、新内核 start/run，严格串行。
- 使用不含案卷内容的最小合成提示，通过真实律所外网 Qwen 的 dsh `low` 路由返回 `QWEN_LOW_OK`。冒烟结束后显式 `closeAllDshHarnesses()`，避免测试进程因常驻内核不退出。
- 敏感信息检查：未写入真实 API Key、案卷、数据库或运行时文件。

## 六、上线验收与边界

- 3090 已从 v0.124 独立发布目录切换到本版构建；`/api/health` 返回原有存储根、dsh 与 `qwen3.8-flash`，首页加载本版 `index-CMMbNmA_.js` / `index-j9WArjcJ.css`。
- 首次启动旧配置未含新字段，`GET /api/settings` 正确回退并返回 `qwenReasoningEffort: low`。
- 真实设置页验收通过：默认选中「低（日常事务，推荐）」；切换中/高并保存后，接口分别读回 `medium` / `high`；最终恢复并保存 `low`。页面提示「设置已保存」，选择器、说明与保存按钮无遮挡，未修改 API Key 或其他设置。
- GUI 截图保存在本机 `.test-tmp/gui-v0.125/`（不入库）。浏览器工具未提供控制台日志采集，本版页面操作中未见可见错误。
- 本版提供的是工作台级统一档位，不做按案件自动升降档；复杂任务可由律师临时切换中/高档。
- 思考档位不能保证法律结论正确，案卷事实仍须由工具读取、证据溯源和人工复核把关。
