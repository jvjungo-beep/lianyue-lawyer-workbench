# 模块 4 · 审查立场强制 + L1 甲/乙立场对照（2026-12-22）

> 用户指出：L1 的 `role=通用` 审查没有问“你代表哪一方”，却按“借款人相对弱势”给出一堆削减贷款人权利的修订。本轮改 UI 必选立场 + 协议/校验门禁，并用 deepseek-v4.1-flash 单次整份 prompt（不切段）对 L1 做甲/乙两份对照。WIP、未律师评阅、未验收。

## 1. 改了什么

- **UI** `ContractReviewView.tsx`：`role` 初始由 `'甲方'` 改为 `''`，审查立场下拉第一项为禁用的「请选择审查立场（必选）」，选项：甲方（代表甲方）/ 乙方（代表乙方）/ 通用（中立双视角；先只问立场、不改条款）；未选择时 `submit` 直接报“请先选择审查立场…未确认立场前不会发起审查”，不发起 POST。
- **协议** `references/llm_review_protocol.md` 新增「审查立场（强制，role）」：role=甲方/乙方按该方立场；**role=通用 = 中立双视角**——不得默认站任一方；所有 findings 只能 `advice_only`/`no_change`，`edits` 空；`questions` 必含「审查立场确认」（你代表甲方、乙方，还是只需中立双视角？）；发现同时说明对甲方、对乙方的影响，不得用“我方”；用户选定甲/乙后重新提交才生成可执行修订。
- **prompt** `llm_review.py` build_prompt：role=通用 时追加同样要求；**compile_draft 门禁**（v0.10）：role=通用 时缺「审查立场」问题、出现 replace/append/delete、finding 的 analysis/后果/法定分析/建议里含“我方” → 校验失败并反馈重答。
- 测试：`test_llm_review.py` 新增 `test_role_generic_must_ask_stance_and_not_edit`（先验证拒改的通用稿，再验只 advice_only + 立场问题可通过）；新增 web `contractReviewStanceWiring.test.ts`（立场不默认、必选提示）。
- `scripts/acceptance/ui-contract-llm-flow.mjs` 同步：先验初始 role 为空且不选不能提交、记录仍为 0；再显式选「乙方」后提交（**该脚本本轮未重新跑真实 Chrome**）。

## 2. L1 甲/乙方对照（dsflash4.1，单次整份，不切段）

环境：deepseek-v4.1-flash（opencode-go；本地代理加 x-opencode-session），隔离 PORT 3247，模型设置仅为该隔离实例；`CONTRACT_REVIEW_SEGMENT_MAX_CHARS=1000000` / `_BLOCKS=10000` → `segment_count=1`（无 document_manifest/segments）；`reviewScale=auto`、`mode=full-fix`、`role=乙方 / 甲方` 各一次，**顺序执行**。

| | 乙方（借款人） | 甲方（贷款人） |
|---|---:|---:|
| HTTP / 状态 | 201 / succeeded | 201 / succeeded |
| 耗时 | 198s | 399s |
| effectiveScale | deep | deep |
| findings | 12 | 16 |
| 优先级 | red 1 / orange 8 / yellow 3 | red 1 / orange 11 / yellow 4 |
| actions | replace 10、append 2 | replace 12、advice_only 3、append 1 |
| applied / appended / skipped | 10 / 2 / 0 | 12 / 1 / 0 |
| questions | 6 | 8 |
| reviewId | crev_6ec560e3e8f44dc0 | crev_29c7befeb5b54e8d |
| 修订版痕迹 | ins 12 / del 10 / 批注 12 | ins 13 / del 12 / 批注 13 |
| 清洁版 | ins 0 / del 0 / 无批注 | ins 0 / del 0 / 无批注 |

**乙方的 top：**F1（red，append）核心要素（金额/用途/期限/利率/还款/担保/争议解决）均未定；贷款人可单方调整/取消额度、第二十三条可随时撤销贷款承诺、无需司法程序从所有账户扣收/代赎回理财、无宽限期提前收贷、代位权与公证执行证书放弃异议等。

**甲方的 top：**F1（red，replace）贷款人可自行扣押或留置借款人任何财产的约定超越法定权利；随后：核心交易参数/担保清单空白、争议解决方式未填、要求未签约股东认缴出资加速到期及不分红、代位权/交叉违约/公告送达/个人信息授权/强制执行公证放弃抗辩等条款风险。

**结论**：同一份 L1、同一模型、同一尺度，仅换审查立场，模型的 red 命中、findings 数量（12 vs 16）、修订方向明显不同——例如乙方把“贷款人可单方取消额度”当核心风险，甲方则把“贷款人自行扣押/留置任何财产超越法定权利”当 red。两份 `our_role` 与 `role` 均为 乙方/甲方，未切段、无重试失败。**所以先问/必选立场不是形式，选错立场会导致完全反向的“修订建议”。**

## 3. 验证

- `pnpm build` exit 0；`pnpm test:all` exit 0：服务端 648/648、Web **127/127**（+ stance wiring）、MCP 4/4、Python 141/141、执行计算 1/1、module7 PASS；技能定向 **74/74**（`test_llm_review` 29/29）；skill_selftest errors=0；Node `contractReviewLlm.test.ts` 13/13。
- 产物：`/private/tmp/lianyue-m4-a2-dsflash5-roles-2026-12-22/summary-before-after.json`、`out/L1-乙方/`、`out/L1-甲方/`（底稿 JSON/MD、修订版/清洁版、post-response 等）。
- 之前 v0.9 单 prompt L1（role=通用，478s、12 findings 等）见 `/private/tmp/lianyue-m4-a2-dsflash4-single-2026-12-22/`；该结果按 v0.10 规则不再允许出可执行修订，已被本对照替代。

## 4. 未做 / 说明

- A3 真 Chrome 脚本已同步加“立场必选 + 选乙方”检查，但本轮**没有重新跑**；之前 A3 21/21 的记录是旧 UI（默认甲方）下的走查，仅证明 UI 机制，不代表 v0.10 的 UI 复验。
- 未用真实模型测试 role=通用 的新门禁（只有 Python 门禁测试）；未律师评阅；A4 仍因桌面会话锁定未做。
- 未改 3090/默认库/仓库预设；opencode-go 走的是隔离实例的本地代理与 settings PATCH。
