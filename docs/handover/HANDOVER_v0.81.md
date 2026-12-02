# v0.81 法院短信自动下载文书 + 案号精准匹配自动归档

验收日期为 2026-12-02，基线为 v0.80（`456c5d5`，并行会话的微信法院文书迭代已提交）。用户诉求：工作台需要 court-sms 能力——收到法院短信后**自动下载法院文书 → 分析文书 → 自动归类到相应案件**；用户明确拍板归档规则：**必须案号精准匹配才自动归档，否则单独问用户**。

## 背景与边界

- 工作台此前未内置 court-sms；用户本机 CLI 用户技能库里有第三方 `court-sms`（杨卫薪律师 legal-skills v1.5.0，MIT）。本版把其核心链路产品化到工作台服务端，未复制该 skill 文件。
- **自动归档规则（用户定制放宽）**：仅当材料 `matchMethod === 'case_number'`（`deterministicPreMatch` 全文规范化案号唯一精确命中，置信 0.99；该预匹配对「多案同号」「无命中」本就 fails-closed）才自动提交归档。仅当事人匹配、仅模型判断、无案号、案号查无此案、多案同号，**一律保留待确认并在收件箱对话区逐条单独提问**。这是对「未明确选择案件不归档」红线的定向放宽：案号唯一精准命中即视为律师的明确选择，其余场景维持人工确认不变。
- **仅自动下载的法院文书参与自动归档**；无链接短信维持原行为（文本材料进待确认清单，即使案号命中也不自动归档，避免把通知短信当文书直接入卷）。
- 平台范围：首版仅支持全国法院统一送达平台 `zxfw.court.gov.cn` 的公开 JSON API 直连（短信接收人凭短信链接参数访问自己文书的同一通道，免浏览器免登录）。广东/集约/湖北/司法送达网需要验证码或浏览器自动化，本版降级为「提示手动下载后拖入收件箱 + 短信文本照常识别」，不引入 Playwright 依赖。
- 不做上诉期限/保全期限推算；传票开庭时间取文书明示值，经既有 commit 通道的 `confirmHearing` + `operationId` 幂等登记。
- 与 v0.80 微信文书链路的关系：微信渠道走「下载 → MinerU 兜底 OCR → 关联与待办」，本版短信渠道走「送达链接 → API 直连下载 → 案号精准匹配自动归档」。两者共用 `analyzeIntakeFiles` 解析与案件清单，但归档策略独立：短信渠道按本版用户规则自动归档，微信渠道策略不受本版影响。

## 改动文件清单

| 模块 | 改动 | 文件 |
| --- | --- | --- |
| 送达下载 | 新增 `extractDeliveryLink`（完整短信/纯链接、hash 路由参数 qdbh/sdbh/sdsin、中文标点截断、平台识别）与 `downloadZxfwDocuments`（API 20s 超时、下载 60s、单份 20MiB、单批 10 份、PDF 魔数校验、逐份失败不拖垮批次） | `apps/server/src/smsDelivery.ts`（新增） |
| 编排 | 新增 `processSmsIntake`：链接识别 → 下载 → 复用 `analyzeIntakeFiles`（解析 + 预匹配 + 模型建议，含暂存 bundle）→ 案号精准命中项自动 `commitIntakeAssignments`（复用指纹校验、目录断言、内容去重、庭期幂等）→ 其余进入待确认并逐条生成提问（区分无案号/查无此案/多案同号/仅当事人/正文未精确核验）；下载失败回退短信文本识别并附原链接；commit 失败项回捞到待确认 | `apps/server/src/intakeEngine.ts` |
| 路由 | 新增 `POST /api/intake/sms`，空文本 400 | `apps/server/src/index.ts` |
| 共享类型 | 新增 `SmsIntakeResponse` | `packages/shared/src/types.ts` |
| 前端 | 「识别短信」按钮改调 `/api/intake/sms`：待确认项进清单、自动归档结果复用归档结果卡片并刷新受影响案件、notices 注入 v0.79 对话区（聊天卡片显示条件放宽为「有暂存材料或有对话」，无材料时输入框禁用）；输入提示语改为说明自动下载与精准匹配规则 | `apps/web/src/api.ts`、`apps/web/src/components/GlobalIntakeModal.tsx` |
| 回归 | 新增 21 项测试 | `apps/server/src/tests/smsIntake.test.ts`（新增） |

## 新增与变更接口

- `POST /api/intake/sms`，请求 `{ text: string }`，响应 `SmsIntakeResponse`：`{ items, autoResults, notices, downloaded }`。
  - `items`：待人工确认的暂存材料（含未精准匹配与解析失败项），走既有清单/对话指导/逐条确认链路。
  - `autoResults`：自动归档结果，结构同 `/api/intake/commit` 的 `results`（含 `duplicate`、`hearingError`）。
  - `notices`：总览 + 逐份提问/下载失败说明，前端逐条追加到收件箱对话区。
- zxfw 出站调用：`POST /yzw/yzw-zxfw-sdfw/api/v1/sdfw/getWsListBySdbhNew`（body 为短信链接三参数），再按 `data[].wjlj` 下载 PDF。除此外无新增外部依赖。

## 验证记录

- `smsIntake.test.ts` 21 项全部通过。测试用 `pdf-lib` 现场生成带文字层的真实 PDF（ASCII 案号绕开标准字体中文限制，文字量超过扫描件阈值 45 字/页），并 mock 全局 `fetch` 模拟送达平台与 OSS 下载；`DEEPSEEK_API_KEY` 置空确保无真实模型调用。
- 关键场景已覆盖：hash 路由参数提取、中文句号截断、缺参数/未知平台/湖北平台降级、API HTTP 错误与空列表、缺下载地址、非 PDF 魔数拒绝、content-length 超限拒绝；**全链路自动归档成功且文件真实落盘到匹配案件目录**、同内容重复送达按 sha256 幂等去重、案号查无此案保留待确认、仅当事人匹配不自动归档、多案同号 fails-closed、无链接短信即使案号命中也不自动归档、下载失败回退文本识别并附原链接。
- `npx pnpm build` 四包通过（首轮 6 处 `Response(Buffer)` 类型错误已修为 `Uint8Array`）。
- `npx pnpm test:all` 共 540 项通过（真实退出码 0，完整日志复核无 `not ok`）：服务端 355（含本轮 21 项与并行 v0.80 的微信文书测试）、Web 73、法律 MCP 3、Python 生成器 108、执行金额计算表 Node 1。

## 遗留问题与下一步

1. **真实送达链接未实机验收**：zxfw API 的字段名与下载地址形态依据第三方 skill 文档与 mock 测试，未用真实短信链接验证（需要用户提供一条真实送达短信）。若真实响应结构有差异，只需调整 `downloadZxfwDocuments` 的字段适配。
2. 其他送达平台（广东/集约/湖北/司法送达网）的浏览器自动化与验证码流程未实现，按用户后续需要另立迭代；届时须遵守各平台验证码人工输入边界。
3. 自动归档的目录取模型建议的合法目录；模型不可用时落 `06_待确认收件箱/待人工复核归档`（案件已精准定位，目录留待复核），`needsReview` 语义沿用既有实现。
4. 送达时间（`dt_cjsj`）已随 API 返回但未落账；上诉期限计算按既有红线不做推算。
5. 正式 3090 未重启，Git 未推送；本地提交与标签为线下动作。
