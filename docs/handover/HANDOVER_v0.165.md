# HANDOVER v0.165 — 全部长任务超时统一放宽至 30 分钟 + 4 处就地「深度思考」开关与场景默认值

- 日期：2026-12-25
- 基线：v0.164（`d4e0e4b`）
- 范围：统一将工作台全部模型与智能体任务超时放宽至 **30 分钟（`1,800,000 ms`）**，并在 4 处核心业务界面就地增加「深度思考（关 / 高）」开关，按业务场景自动设置默认值（日常高频任务保持关闭，刑事阅卷、复杂合同深度审查与复杂法律文书起草默认开启高档）。

## 1. 背景与改动

1. **全链路超时统一放宽至 30 分钟（`MODEL_TASK_TIMEOUT_MS = 30 * 60 * 1000`）**
   - `apps/server/src/modelProvider.ts`：导出 `MODEL_TASK_TIMEOUT_MS = 30 * 60 * 1000`，并在 `createModelClient()` 中将其设为 OpenAI SDK 默认超时，覆盖所有直连调用。
   - `apps/server/src/index.ts`：Fastify 实例显式配置 `requestTimeout: MODEL_TASK_TIMEOUT_MS`，防止 Node 22 HTTP 服务器默认的 5 分钟请求超时提前断开长任务。
   - `apps/server/src/dshBridge.ts`：`DEFAULT_AGENT_TURN_TIMEOUT_MS`、`DEFAULT_AGENT_IDLE_TIMEOUT_MS`、`dshHarnessFactory` 的 `requestTimeoutMs` 以及 `runDshWorkflow()` 的超时均统一调整为 30 分钟。
   - `apps/server/src/criminalReviewService.ts`、`apps/server/src/routes/drafting.ts`、`apps/server/src/modules/contractReview/llmReviewer.ts`、`apps/server/src/modules/contractReview/contractReviewService.ts`、`apps/server/src/docParser.ts`：所有模型调用、视觉识别与合同审查脚本超时统一放宽至 30 分钟。

2. **后端单次请求思考档位覆盖（不污染全局配置）**
   - `modelProvider.ts`：`resolveChatModel(effortOverride?)` 与 `resolveDshRoutePlan(effortOverride?)` 支持单次任务覆盖思考档位，不改写 `runtimeConfig.qwenReasoningEffort`。
   - `POST /api/cases/:caseId/chat`（`routes/system.ts` → `dshBridge.ts`）：接受可选 `reasoningEffort`，透传至 `runAgentTurn` 与 `dsh` / 直连回退。
   - `POST /api/cases/:caseId/criminal-review/start` 与 `/resume`（`criminalReviewService.ts`）：接受可选 `reasoningEffort`，缺省默认 `'high'`。
   - `POST /api/contract-reviews`（`routes/contractReview.ts` → `contractReviewService.ts` → `llmReviewer.ts`）：接受表单字段 `reasoningEffort`；未指定且 `reviewScale === 'deep'` 时默认 `'high'`（补参数重审亦同步沿用）。
   - `POST /api/drafting/assist`（`routes/drafting.ts`）：接受可选 `reasoningEffort`；未指定时对 `compose`（起草正文）与 `grounds`（起草事实与理由）默认 `'high'`，其余轻任务沿用全局关闭。

3. **4 处界面就地「深度思考」开关**
   - **单案「办案」对话区**（`CaseCommandBar.tsx` + `App.tsx` + `api/system.ts`）：底栏新增 `深度思考：关 / 高` 切换按钮，默认 **关（`off`）**。
   - **刑事阅卷专项条**（`CriminalReviewPanel.tsx` + `CaseCommandBar.tsx` + `App.tsx` + `api/caseAnalysis.ts`）：主按钮旁新增 `深度思考：高 / 关` 切换按钮，默认 **高（`high`）**。
   - **合同审查表单**（`ContractReviewView.tsx` + `api/contractReview.ts`）：审查尺度下拉框下方新增 `深度思考：关 / 高` 切换按钮；切换为「深度」尺度时自动设为 **高（`high`）**，其余尺度默认 **关（`off`）**，律师可随时手动覆盖。
   - **法律文书起草工作区**（`TemplateCenter.tsx`、`EvidencePanel.tsx`、`LetterWorkspace.tsx` + `api/drafting.ts`）：
     - 律师函「AI 起草」与模板中心「据勾选原文起草理由」默认 **高（`high`）**，可手动取消；
     - 选段润色/修改建议默认 **关（`off`）**，可手动勾选开启高档。

## 2. 修改文件清单

- `packages/shared/src/types.ts`
- `apps/server/src/modelProvider.ts`
- `apps/server/src/index.ts`
- `apps/server/src/dshBridge.ts`
- `apps/server/src/docParser.ts`
- `apps/server/src/routes/system.ts`
- `apps/server/src/criminalReviewService.ts`
- `apps/server/src/modules/contractReview/llmReviewer.ts`
- `apps/server/src/modules/contractReview/contractReviewService.ts`
- `apps/server/src/routes/contractReview.ts`
- `apps/server/src/routes/drafting.ts`
- `apps/server/src/tests/modelProvider.test.ts`
- `apps/web/src/api/system.ts`
- `apps/web/src/api/caseAnalysis.ts`
- `apps/web/src/api/contractReview.ts`
- `apps/web/src/api/drafting.ts`
- `apps/web/src/App.tsx`
- `apps/web/src/components/CaseCommandBar.tsx`
- `apps/web/src/components/CriminalReviewPanel.tsx`
- `apps/web/src/components/ContractReviewView.tsx`
- `apps/web/src/components/drafting/TemplateCenter.tsx`
- `apps/web/src/components/drafting/EvidencePanel.tsx`
- `apps/web/src/components/drafting/LetterWorkspace.tsx`
- `apps/web/src/deepThinkingSwitches.test.ts`
- `docs/handover/HANDOVER_v0.165.md`
- `docs/handover/README.md`
- `CHANGELOG.md`
- `README.md`
- `AGENTS.md`

## 3. 已实测项

- `pnpm build`：exit 0（5 包全过，前端产物 `index-Cwvx7dwM.js` / `index-MJl9j5-c.css`）
- `pnpm test:all`：exit 0，合计 **1,260 / 1,260 通过 + module7 PASS（0 失败）**：
  - Server：**802 / 802**（含新增 30 分钟超时常量与单次档位覆盖不污染全局配置测试）
  - Web：**283 / 283**（含新增 `deepThinkingSwitches.test.ts` 4 处开关与默认值测试）
  - Collab Server：**29 / 29**
  - Legal MCP：**4 / 4**
  - Python 委托生成器：**141 / 141**
  - 执行计算：**1 / 1**
  - Module 7：**PASS**
- 本地 3090 服务重启并核对 `/api/health` 与最新静态资源哈希。

## 4. 未测项与注意事项

1. 本轮未实际跑满 30 分钟长耗时请求；实际最长等待时间同时受外网 `9443` 网关上游 Nginx/FRP 反向代理的 `proxy_read_timeout` 约束（此前实测支持至 478 秒以上；如未来需真正跑超 10 分钟单次请求，需同步核对网关侧 Nginx 超时配置）。
2. 未做真实浏览器逐项点击截图走查；前端开关接线与默认状态已由 `deepThinkingSwitches.test.ts` 与 `vite build` 验证。
