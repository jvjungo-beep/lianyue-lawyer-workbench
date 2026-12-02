# v0.79 收件箱新增对话指导窗口（方案 B：对话 + 结构化动作）

验收日期为 2026-12-02，基线为 v0.77（`edac333`；并行会话的 v0.78 微信文书迭代未合入本版工作区）。用户诉求：收件箱的归档建议（匹配案件、目录、文件名）出错时，律师不必逐项手动改下拉框，而是在收件箱下方的聊天窗口里直接告诉 AI 下一步怎么做（例如「这份属于张三案，不是李四案」「这三份都归到某某案」），由 AI 理解指令并修正建议。经可行性分析后用户拍板采用方案 B：一次模型调用同时返回自然语言回复与结构化变更动作，服务端校验后应用到暂存清单。

## 设计思路

- **模型判定、规则只做校验**：是否变更、变更哪份材料、改成什么，全部由对话模型判断（沿用既有 chat 模型与 `json_object` 输出）；服务端只负责把模型输出与真实数据核对，幻觉 `intakeId`、不存在的 `caseId`、非法目录一律拒绝并明示，绝不部分应用。
- **只改建议，不动案卷**：对话产生的变更仅写回暂存区 `bundle.json`，最终写入真实案件目录仍必须律师逐条点击「确认本件归档」；开庭登记勾选、新案我方诉讼地位确认保持纯人工，AI 不代填。
- **复用既有资产**：案件清单构建提取为 `buildExistingCasesCatalog` 供分析与指导两处共用；材料正文直接读暂存 `bundle.json` 的 `pages` 缓存（每份节选 1000 字，最多 40 份），指导轮次不重新解析、不走 OCR、不碰 MinerU 队列；服务端保持无状态，对话历史（最近 10 条，每条截断）由前端随请求携带。
- **降级坦白**：未配置可用对话模型时回复明确提示并指引手动调整，不用规则猜测指令；无暂存材料、空白消息直接早退，不调用模型。

## 改动文件清单

| 模块 | 改动 | 文件 |
| --- | --- | --- |
| 共享类型 | 新增 `IntakeChatMessage`、`IntakeGuidanceUpdate`、`IntakeGuidanceRequest`、`IntakeGuidanceResponse` | `packages/shared/src/types.ts` |
| 指导引擎 | 新增 `applyIntakeGuidance`（构造 prompt、调模型、解析 JSON）与 `applyIntakeGuidanceUpdates`（逐条校验 + 整体应用 + 写回 bundle，可独立单测）；提取 `buildExistingCasesCatalog` 共用 | `apps/server/src/intakeEngine.ts` |
| 路由 | 新增 `POST /api/intake/guidance`，空指令 400 | `apps/server/src/index.ts` |
| 前端 API | 新增 `api.guideIntake` | `apps/web/src/api.ts` |
| 收件箱 UI | 待确认清单下方新增「对话指导 AI 分拣」卡片：消息气泡、已调整（绿色）/未执行（琥珀色）明细、Enter 发送、Shift+Enter 换行、自动滚动；`initOverridesForItems` 增加 `preserveUserFields` 模式——AI 变更项刷新为最新建议，但保留律师已勾的开庭登记、诉讼地位与当事人分工；AI 给出新建案件建议且未匹配已有案件时自动选中「新建案件」并预填案名/案号/法院；一键清空收件箱时同步清空对话 | `apps/web/src/components/GlobalIntakeModal.tsx` |
| 回归 | 新增 11 项测试：合法改判并持久化、幻觉 intakeId 拒绝、未知 caseId 整项拒绝且磁盘不变、非法目录拒绝、解除匹配、改判已有案件清除过期新案建议、同材料多条变更仅生效首条、空变更拒绝、纯答疑轮次零副作用、无材料/空白指令早退 | `apps/server/src/tests/intakeGuidance.test.ts` |

## 新增与变更接口

- `POST /api/intake/guidance`
  - 请求：`{ message: string, history: IntakeChatMessage[], intakeIds: string[] }`（`intakeIds` 为前端当前暂存清单快照，服务端按 `basename` + 暂存区前缀校验防目录穿越，无 bundle 的解析失败项自动跳过）。
  - 响应：`{ reply, items, applied, rejected }`；`items` 为所请求材料的最新完整状态（含未变更项），前端据此刷新清单与覆盖项。
  - 模型输出契约：`{ reply, updates: [{ intake_id, matched_case_id?, target_folder_path?, suggested_base_name?, match_reason?, suggested_new_case? }] }`，`matched_case_id = null` 表示解除匹配。
- 未改动既有 `/api/intake/analyze`、`/commit`、`DELETE` 语义；指导后的 commit 沿用原有指纹校验与目录断言，安全链路不变。

## 验证记录

- `intakeGuidance.test.ts` 11 项全部通过。
- `npx pnpm build` 四包通过（Vite 大 chunk 警告为既有现象）。
- `npx pnpm test:all` 共 519 项通过（真实退出码 0，完整日志复核无 `not ok`）：服务端 334（含本轮 11 项新测试；工作区另含并行会话未提交的微信改动及其测试）、Web 73、法律 MCP 3、Python 生成器 108、执行金额计算表 Node 1。

## 遗留问题与下一步

1. **真实模型多轮对话尚未实机验收**：本轮模型调用路径未接真实 API 验证（校验与应用逻辑已单测覆盖）。建议实机验证三类指令：改判已有案件、解除错误匹配并新建案件、纯提问（updates 应为空）。
2. 对话历史随弹窗状态保存，刷新页面后丢失；若需要跨会话持久化指导记录，另立迭代。
3. 单轮指导的材料上下文上限 40 份、每份节选 1000 字；超出部分仅在回复中无法被引用，暂存清单本身不受影响。
4. AI 暂不能代勾开庭登记、不能代选新案诉讼地位（有意保留人工确认），如未来放开需单独评审。
5. 与并行会话的 v0.78（微信法院文书迭代）共用同一工作区但文件无交集；合并时按版本号顺序排列索引即可。
6. 正式 3090 未重启，Git 未推送；本地提交与标签为线下动作。
