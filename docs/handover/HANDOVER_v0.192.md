# v0.192　律所默认模型切换为 `Qwen4-35B-A3B-uncensored-NVFP4` 并调整思考档位

2026-12-29 · 基线 v0.191（`321ff26`） · 依据《律所模型调用配置（2026-12-28，Qwen4-35B-A3B NVFP4 版）》

## 改动背景与思路

律所网关已于 2026-12-28 切换后端为 **Qwen4-35B-A3B-uncensored-NVFP4**（推荐模型名），旧模型名 `Hy4.1-flash-NVFP4` / `hy4.1-flash` / `qwen38-27b` 仅作兼容别名指向同一 Qwen4 后端。原后台仍默认 `hy4.1-flash` + `off`（实际发送 `chat_template_kwargs.reasoning_effort = "no_think"`），而 Qwen4 网关：

- 仅接受 `reasoning_effort` = `none` / `low` / `high` / `xhigh`（省略时默认开启思考，等价 `high`）；
- 发送 `medium`、旧写法 `no_think`、`off` 均返回 HTTP 400；
- 上下文窗口 262144，建议最大输出 65536；
- 旧别名同样落到 Qwen4，后端不能再向律所网关发送 `no_think`。

因此本次同步更新共享模型预设、服务端直连/视觉/`dsh` 路由、设置页与本机私有持久化配置：默认模型改为 `Qwen4-35B-A3B-uncensored-NVFP4`，默认思考档位改为 `high`，内部关闭档 `off` 统一映射为线上 `none`，支持 `low` / `high` / `xhigh`，移除 `medium` 并保留旧持久化 `medium` 向 `high` 的平滑迁移。各任务既有低温度采样参数不变（网关 `top_p` 等沿用服务端 Qwen4 默认值）。

## 修改文件清单

- `packages/shared/src/types.ts`：`QwenReasoningEffort` 改为 `off | low | high | xhigh`，补充注释。
- `packages/shared/src/modelPresets.ts`：`QWEN_REASONING_EFFORTS` 同步为四档；新增 `DEFAULT_QWEN_REASONING_EFFORT = 'high'`、`DEFAULT_LAW_FIRM_MODEL = 'Qwen4-35B-A3B-uncensored-NVFP4'`；律所内外网预设默认模型、最大输出 `65536`、默认档位 `high`；补充旧别名的协议说明。
- `apps/server/src/config.ts`：默认 Qwen 思考档位改为 `high`；加载旧配置时 `medium` 平滑映射为 `high`。
- `apps/server/src/modelProvider.ts`：律所直连请求统一发送 `reasoning_effort`（`off` → `none`，其余同名）并带 `max_tokens: 65536`；删除 `hy4.1-flash` 的 `no_think`/`chat_template` 协议分支；`DshRoutePlan.localRoute` 增加 `qwenReasoning` 标记。
- `apps/server/src/dshBridge.ts`：律所路由在 cordis patch 中声明 `reasoningEfforts: off: none / low: low / high: high / xhigh: xhigh`，不再写 `chat-template`/`no_think`；`dshRouteKey` 纳入 `qwenReasoning`。
- `apps/server/src/docParser.ts`：律所视觉 `/responses` 请求移除 `no_think`；`off` 改发 `chat_template_kwargs: { enable_thinking: false }`，其余档位发 `reasoning: { effort }`；`max_output_tokens` 随预设变为 `65536`。
- `apps/web/src/components/SettingsModal.tsx`：律所默认模型/档位改用共享常量；切换律所来源时重置为预设默认 `high`；思考档位选项改为关闭（none）/低/高（默认）/最高（xhigh），移除「中」；更新文案。
- `.env.example`：更新 `QWEN_REASONING_EFFORT` 说明为 `high` 默认、`off` 映射 `none`、禁止 `medium/no_think`。
- 测试更新与补充：`apps/server/src/tests/{modelProvider,dshBridge,evidence,wechatAgentRuntime,caseTodosLogsWorkspace,agentRunControl,runtimeSecurity}.test.ts`、`apps/web/src/deepseekSettings.test.ts`。
- `AGENTS.md`、`README.md`、`CHANGELOG.md`、`docs/handover/README.md`、本交接文档。

本机私有配置（不入库）：`/Volumes/external 4t/自研harness/.litigation-harness-settings.json` 已原子更新并备份为同目录 `.litigation-harness-settings.json.bak-20261229`（均 `0600`）。

## 新增/变更接口

- 无新增 HTTP 路由、无数据库迁移、无新依赖。
- `PATCH /api/settings` 的 `qwenReasoningEffort` 合法值变为 `off | low | high | xhigh`；旧值 `medium` / 非法值返回 400；服务启动读取旧设置文件中的 `medium` 会自动迁移为 `high`。
- 律所模型直连与 `dsh` 下发参数：默认 `max_tokens/maxTokens = 65536`、`reasoning_effort = high`；关闭档发送 `none`；旧模型别名同样按 Qwen4 协议发送，绝不发送 `no_think`。

## 已实测项

- **真实网关 `/v1/models`**（外网 `https://47.107.140.75:9443/v1`，使用本机已有个人 Key，未输出 Key）：HTTP 200，返回 `Qwen4-35B-A3B-uncensored-NVFP4`、`qwen4-35b-a3b`、`Hy4.1-flash-NVFP4`、`hy4.1-flash`、`qwen38-27b`。内网 `http://192.168.8.77:8000/v1` 在本机 4 秒超时（本机当前不在律所内网）。
- **真实网关对话冒烟**（模型 `Qwen4-35B-A3B-uncensored-NVFP4`）：
  - `reasoning_effort=high`：HTTP 200，正文「连接成功」，`reasoning_tokens: 77`；
  - `reasoning_effort=low`：HTTP 200，正文「连接成功」，`reasoning_tokens: 29`；
  - `reasoning_effort=none`：HTTP 200，`reasoning_tokens: 0`（该极短提示下正文出现跑偏，建议默认保持 `high`；如需使用关闭档建议另行验收）。
- **`pnpm build`**：exit 0，5 包通过；前端产物 `assets/index-DpaqHFSX.js` / `assets/index-DGwXb-YH.css`。
- **`pnpm test:all`**：exit 0，服务端 **1068/1068**、前端 **473/473**、协作服务 **69/69**、法律 MCP **5/5**、委托生成器 **143/143**、执行计算 **1/1**，module7 **PASS**。新增设置页回归用例后单独复跑 Web：**474/474**。
- **本机持久化设置**：`chatProvider/visionProvider=law-firm-extranet`、`chatModel/visionModel=Qwen4-35B-A3B-uncensored-NVFP4`、`chatBaseUrl/visionBaseUrl=https://47.107.140.75:9443/v1`、`chatContextWindow=262144`、`qwenReasoningEffort=high`；个人 Key 原值保留未打印；文件权限 `0600`。
- **本地 3090 重启与核对**：旧进程（PID 11891）优雅退出超时后强制终止并释放旧锁；新进程启动成功。`GET /api/health` 返回 `{"ok":true,"storageRoot":"/Volumes/external 4t/自研harness","engine":"dsh","model":"Qwen4-35B-A3B-uncensored-NVFP4"}`；`GET /api/settings` 核对 provider/model/baseUrl/contextWindow/`qwenReasoningEffort: high` 与 `hasLawFirmKey: true`；首页 200 并加载 `assets/index-DpaqHFSX.js`；启动日志在私有目录 `~/.litigation-harness/logs/3090-v0192.log`（`0600`）。

## 未测项与遗留风险

- 未执行真实 `dsh` 子进程完整办案回合（已验证 cordis patch 生成与 dsh 路由单测、网关直连真实对话）；首次真实案件对话时会按新 patch 启动内核，如遇网关参数异常请据日志回查。
- 网关仍会剥掉图片段（配置文档第 6 节），Qwen4 视觉识别经网关暂不可用；`docParser.ts` 已只修正参数协议与输出上限，不承诺图片可用。
- 内网地址 `192.168.8.77:8000` 本机不可达，未做内网实测；同事在律所内网切换「律所模型－内网」后应确认 DHCP 地址未变。
- 单案对话/合同审查/起草面板的「深度思考」开关仍是单次请求的高档/关闭二选一覆盖（默认值沿用各面板既有设计），全局设置默认档位为 `high`；如需所有入口完全跟随全局四档档位，可作为后续独立 UX 需求处理。
