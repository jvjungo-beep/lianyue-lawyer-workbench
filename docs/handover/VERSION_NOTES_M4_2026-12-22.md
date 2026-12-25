# 模块 4 合同审查 WIP 版本说明（v0.3-draft – v0.10-draft，2026-12-22）

> 本文是 2026-12-22 模块 4 合同审查的**版本说明/功能变更记录**：从 v0.3-draft 的尺度 GateResolver 到 v0.10-draft 的审查立场强制，含期间的 A2 真实模型、A3 Chrome、A4 WPS 记录。**仍是 WIP，未验收、未正式发布、未打 tag、未推送、未重启 3090**；正式验收需另做 A2 完整评估/律师评阅、A3 剩余场景、A4 全量、A5。
> **23:5x 补记**：v0.10 立场必选 UI 后真 Chrome 重跑 24/24 PASS（2026-12-22 23:46–23:49）；首跑发现 `<select required>` 原生校验吞掉中文提示，修复 `e0986d3`。见 [A3_UI_WALKTHROUGH_V010_2026-12-22.md](../acceptance/2026-12-22/A3_UI_WALKTHROUGH_V010_2026-12-22.md)。
> 分支 `integration/b-side-on-v0.147`；本文件写于 2026-12-22 23:2x；代码提交见 `git log`（最新代码提交 v0.10 为 `208cdf3`；本文件随后单独提交）。SPEC 主文档：[MODULE4_CONTRACT_REVIEW_SPEC_2026-12-22.md](../architecture/MODULE4_CONTRACT_REVIEW_SPEC_2026-12-22.md) v0.10-draft。

## 一、版本定位

- 本轮版本号沿用 SPEC 的 v0.3-draft→v0.10-draft；**不是发布号**，没有 `git tag`、没有推远端、没有合并 main。
- 主审协议版本仍是 `llm-review/1.3`（v0.8–v0.10 只改提示词规则/动作集/门禁，没有改 JSON 顶层结构）。
- 本轮最后测试：`pnpm build` exit 0；`pnpm test:all` exit 0（服务端 648/648、Web 127/127、MCP 4/4、Python 委托生成器 141/141、执行计算 1/1、module7 PASS）；技能定向 74/74；Node `contractReviewLlm.test.ts` 13/13；`skill_selftest.py` errors=0。

## 二、版本变更摘要

| 版本 | 提交 | 主要变更 | 验证 |
|---|---|---|---|
| v0.3-draft | `5c138f0`/`d385014`/`9e73dae` | 尺度 GateResolver（`review_scale.py`）、`applicability`、`reviewScale`、`effective_scale`、`gate_profile`、concise/deep 门禁、自动升级 `--accepted-scale`；三处复核修复（UI 隐私文案、缺失 DOCX→422、输入校验先于模型预检）。 | 技能 5 新测 + Node 2 尺度测试；`pnpm build` exit0。 |
| v0.4-draft | `262c8ad`/`3a4a3d4` | 长合同 `long_contract.py` document_manifest、按块分段、逐段 map→全局合议、segments 状态；`report_parts.py` 报告分节 + `internal_report_manifest.json` + report-manifest/report-parts API + UI 按需加载。 | Python 5 项 + Node 长合同分段测试；`pnpm build` exit0。 |
| v0.5-draft | `42e405e`/`824788f` | `GET /api/contract-reviews/:id/report-data` + `InternalReportView.tsx` 人类可读内部报告全文（只读、待核验）；多 part 生成按用户 2026-12-22 决定不做，仅 `finish_reason=length` 提示并失败。 | Web `internalReportView.test.ts` + Node report-data 断言；build/test:all exit0。 |
| v0.6-draft | `7af5db7`/`28f16df` | 逐项补参数→重审预览→确认写回：`supplement-preview` / `supplement-confirm`、`applySupplementContext`、`SupplementReviewModal.tsx`；未确认预览不登记不改记录，确认后同临时项目新登记 succeeded，原记录保留。 | Node 「情况 E 补参数」1 项；build exit0。 |
| v0.7-draft | `00d566c`/`737181d` | 内部报告 Markdown 导出 `审查底稿.md`、`download?kind=report_md`、DTO `reportMarkdownAvailable`、UI 下载链接；入口位置按用户决定交 **A 侧**确定（之前隐藏，首页提示已改）。 | Node report_md 下载断言；build exit0。 |
| v0.8-draft | `3f757ca` | 真实模型首跑 5 findings 仅 1 replace（4 条 advice_only）→ 改为 full-fix “能改就改”：可写回条款必须 replace/append 并在 edits 给 revised；`advice_only` 的 recommendation 必须以「不写回原因：…」开头（`compile_draft` 校验）；Python/Node 测试。 | 用同一 S1 合成样本复跑：6 findings→6 edits（5 replace+1 append）；技能 72/72。 |
| v0.9-draft | `0bee9a6` | 用户指出民事二手买卖不应有“公安配合”条款/不是越全越好：新增 `delete` 真删除（不填 revised，真实 `w:del`，clean 消失，仅 delete 允许无 w:ins）；改口径为“该改才改、最小必要干预”；无关联模板条款 delete，不得改写成保留版。 | Python/Node delete 测试；同一样本复跑 delete1+replace4+append1（applied5/appended1，ins5/del5/comments6，clean 无第八条/公安）；技能 73/73。 |
| v0.10-draft | `208cdf3` | 用户指出 L1 role=通用 未问立场却按借款人视角改：UI 审查立场必选（初始为空，不再默认甲方）；协议新增《审查立场（强制）》；role=通用=中立双视角——findings 只 advice_only/no_change、edits 空、questions 必含「审查立场确认」、双视角说明、不得用“我方”；compile_draft 门禁；A3 脚本更新。 | Python 立场门禁 1 项（74/74）；Web `contractReviewStanceWiring.test.ts`（127/127）；build/test:all exit0；L1 dsflash 对照（见下）。 |
| v0.10-draft 后补丁 | `e0986d3` | v0.10 后 A3 真 Chrome 重跑首跑失败：立场 `<select>` 的原生 `required` 先拦截 submit，React 中文错误提示永远不显示；改为 `aria-required="true"` 并加源码回归断言。 | 修复后 `pnpm build` exit0；A3 **24/24 PASS**、console/pageerror=0（qwen3.8-flash 72s，role=乙方，5 findings replace3/delete1/append1，applied4/appended1；补参数确认新记录）；`pnpm test:all` exit0（648/127/4/141+1/module7 PASS）、技能 74/74、selftest errors=0。 |

## 三、关键口径变化（本轮反复纠正的结果）

1. **LLM 主审 + Skill 校验写回**：LLM 读懂交易→实质审查→法律分析→起草修订/追问→复核；Python 只校验逐字引文/完整句段/指纹/计划/写回/回读，不代替 LLC 判断。默认 `reviewEngine='llm'`；模型不可用 503，不退回规则；只有显式 `rules` 才走旧辅助引擎。
2. **通道分离**：`contract_understanding`/findings 分析/法律候选/选项/复核/追问都是内部底稿；只有 `edits[].revised`（replace/append）或 `delete` 的目标句段进入合同修订版。批注最小化（定位/来源/待核验），清洁版是接受全部修订并去批注的纯合同文本。
3. **审查尺度自适应**：auto/concise/standard/deep；effective_scale 取 max(请求,结构地板,模型建议,产出特征)；red/orange 自动至少 standard；模型不能降级；`gate_profile`/`scale_triggers` 入底稿。
4. **长合同**：按原块边界分段，逐段 map→全局合议→全文校验；报告分节 manifest/parts 完整校验。**单次输出超 max_tokens 的多 part 生成不做**（用户决定）；仅口子提示并失败。普通合同 qwen 105–157s；L1 长借款（240 块/23652 字）不切段单次 deepseek4.1 478s 可接受（用户 22:25 口径：8 分钟快）。
5. **该改才改（v0.9）**：不是越全越好；与交易无关/模板误植的整条 delete；必要修改才 replace/append；默认金额/期限等克制并写入 questions/assumptions；确无需修改 no_change。
6. **审查立场（v0.10）**：UI 必选、无默认；role=通用=中立双视角（先问立场、只 advice_only、无 edits、双视角、不写“我方”）；选甲/乙方才按该方起草修订。**同一 L1 换立场结果不同**：乙方 12 findings/198s，甲方 16 findings/399s（都 deep）。

## 四、A2 真实模型结果（不是律师验收）

- **qwen3.8-flash（默认/外网；maxOutputTokens 16,384）7 份批跑**：仅 **S1fill、S1** 成功（121s/156s，standard，6/8 findings）；S2（115s）、L1（548s）、L2（313s）失败 `finish_reason=length`（L1/L2 已分段，死在全局合议）；S3 是 HTML 转存坏样本（4 block，含 lawtime 导航）3 次缺 contract_understanding 字段 422；L3 客户端 300s 超时后服务被停、DB running。**qwen A2 未通过**。
- **qwen max_tokens 32,768 运行时实验**（只 /tmp preload，未改仓库预设）：探测 32768/65536 都 200；S2 成功 121s/8 findings（applied1/appended3）；L1 224s 新失败 = 分段 seg-02 引文 3 次不通过（422）；L2 581s seg-04 又撞 32,768 上限。仅改 maxOutputTokens 一个数不够。
- **deepseek-v4.1-flash（opencode-go；本地代理加 x-opencode-session；未改工作台 provider）**：S1fill 273s/7 findings（replace6+delete1）、S1 250s/13、S2 303s/13；L1 单次整份不切段 **478s**/12 findings（deep）；L1 甲乙对照：**乙方 198s**/12 findings（red1 orange8 yellow3；replace10+append2；applied10/appended2；6 questions）、**甲方 399s**/16 findings（red1 orange11 yellow4；replace12+advice_only3+append1；applied12/appended1；8 questions）。两份无 document_manifest/segments。
- 证据：`docs/acceptance/2026-12-22/A2_REAL_MODEL_BATCH_2026-12-22.md`、`A2_TOKEN_LIMIT_EXPERIMENT_2026-12-22.md`、`M4_STANCE_AND_L1_ROLE_COMPARE_2026-12-22.md`；临时证据 `/private/tmp/lianyue-m4-a2-*/`。
- **没做/未验**：dsflash4.1 的 L2/L3；A2 多样本律师评阅；qwen 默认 16,384 上限仍未解决（没改仓库预设），dsflash 未接成正式 provider；token/尝试次数不落库；除 S1 外的完整长样本。

## 五、A3 Chrome UI 走查

- 2026-12-22 21:xx：`scripts/acceptance/ui-contract-llm-flow.mjs`（新脚本），隔离 3241 + Chrome headless + S1fill 真模型；**21/21 PASS，console/pageerror=0**；上传 141s；review `crev_44f12710a7884c90` succeeded standard（5 findings，replace3/delete1/append1，applied4/appended1）；内部报告全文弹层、4 下载与 API SHA 一致（redline ins4/del4/comment5，clean 无修订无批注）；补参数预览不改记录→确认新记录 `crev_1ca5dfc06c504ea2` succeeded，DB `report_json.supplement.source_review_id` 指原记录，原记录保留。
- **v0.10 后重跑（2026-12-22 23:46–23:49）**：A3 真 Chrome **24/24 PASS**、console/pageerror=0。首跑（5 项后失败）暴露立场 select 的原生 `required` 吞掉中文提示；修复 `e0986d3`（改 `aria-required="true"` + 回归断言）并 rebuild 后重跑通过：role 初始空、未选提交被拦 0→0、显式选乙方、上传 **72s**、`crev_b519cc4e8e0c4dcd` succeeded standard 5 findings（replace3/delete1/append1，applied4/appended1）、内部报告全文 8,246 字符、4 下载 SHA 同 API、redline ins4/del4/comment5、clean 无修订、补参数预览不改记录→确认 `crev_bcaa3ded6e014b75` succeeded 且原记录保留。详见 [A3_UI_WALKTHROUGH_V010_2026-12-22.md](../acceptance/2026-12-22/A3_UI_WALKTHROUGH_V010_2026-12-22.md)。

## 六、A4 WPS 桌面

- 用户 2026-12-22 23:1x 反馈：「**wps 可以正常看到修改痕迹以及批注**」——看的是 L1 甲方视角 `审查修订版.docx`（`/private/tmp/lianyue-m4-a2-dsflash5-roles-2026-12-22/out/L1-甲方/审查修订版.docx`）。这确认了 WPS 中能显示修订/批注这一项。
- 仍**未做**：逐项接受/拒绝、清洁版文本/格式检查、另存/重开、打印预览、Word（本机没有 Microsoft Word）。此前 CUA 因 sessionLocked 未能操作 UI；用户手动打开确认。

## 七、剩余 / 精确说法

- 未验收/未发布：A2 不完整（未通过）、A3 已重跑 v0.10（24/24，但转正/失败/无修订成功/分节按钮未覆盖）、A4 只确认 WPS 可见、A5 未做；入口位置等 A 侧；未 push/tag/restart 3090。
- 后置/不做：模型多 part 生成（不做）；分段按需重读原文（待定）；独立 HTML 导出（未做）；独立 JSON Schema、尝试/耗时/token 审计字段、草稿保留周期（后置）；旧隔离临时目录不自动删（需用户二次确认）。
- 入口：A 侧明确前保持隐藏（`/?view=contract` 直链）。

## 八、关键文件

- 技能 `skills/contract-review-3.4.1/`：`scripts/{llm_review.py,review_scale.py,long_contract.py,report_parts.py,llm_report_writer.py,docx_redliner.py,revision_plan.py}`、`references/{llm_review_protocol.md,review_methodology.md}`、`tests/test_llm_review.py`。
- 服务 `apps/server/src/modules/contractReview/{llmReviewer.ts,contractReviewService.ts}`、`routes/contractReview.ts`；Web `apps/web/src/components/{ContractReviewView.tsx,InternalReportView.tsx,SupplementReviewModal.tsx,TodayDashboard.tsx}`、`api/contractReview.ts`、`contractReviewStanceWiring.test.ts` 等。
- SPEC v0.10-draft；最新交接 `HANDOVER_NEXT_CHAT_M4_2026-12-22_AFTER_V10.md`；旧细历史 `HANDOVER_NEXT_CHAT_M4_2026-12-22_AFTER_V07.md` §8–§11；验收记录 `docs/acceptance/2026-12-22/` 下 5 份（见交接 §6）。
