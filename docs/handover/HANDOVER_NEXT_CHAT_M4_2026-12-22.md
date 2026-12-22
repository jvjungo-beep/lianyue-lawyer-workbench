# 新对话接手：模块 4 合同审查 LLM 主审重构 + 方法论整合（2026-12-22 00:xx / 01:xx）

> **最新新对话接手（v0.7-draft 之后）**：请优先看 [HANDOVER_NEXT_CHAT_M4_2026-12-22_AFTER_V07.md](HANDOVER_NEXT_CHAT_M4_2026-12-22_AFTER_V07.md)。本文件保留 v0.2–v0.6 的详细历史（§一–§十四）。
>

> **v0.3 最新（2026-12-22 10:xx，WIP）**：已按用户同意完成「SPEC 复核 + 三处实现修复 + §16 情况 B 落地」：v0.3-draft 勘误；隐私文案/缺失 DOCX 422/校验顺序修复；尺度自适应 Gate Resolver（`review_scale.py`、applicability、reviewScale、effective_scale、gate_profile、concise/deep、自动升级重验、协议 1.3）。**未做**：§5.10 分段加载（情况 C）、真实模型 A2、浏览器/桌面/业务验收。详见文末 §十。

> **最新文档（2026-12-22）**：模块 4 规格草案 [MODULE4_CONTRACT_REVIEW_SPEC_2026-12-22.md](../architecture/MODULE4_CONTRACT_REVIEW_SPEC_2026-12-22.md) 已按用户评审升为 **v0.2-draft**：确认 D-D3 新口径；简单合同允许简写；长合同/长输出分段加载不压缩；门禁按尺度/动作/产出自动匹配（Gate Resolver、concise/standard/deep、硬底线 always）；范围优先级分情况（§16 情况矩阵）；独立 JSON Schema/审计尝试耗时/草稿保留周期以后做（§13.3）。**v0.2 新机制只是目标设计，代码尚未实现，仍为 v0.1/协议1.2 静态全字段单次调用；未改代码/未重跑测试。**
>
> **最新追加（见文末 §九）**：按用户指出“方法论很多是内部分析报告，不能写进合同修订稿”，已实现输出通道分离，协议升至 `llm-review/1.2`：方法论分析只在内部底稿/界面；只有 `edits[].revised` 的规范条款正文进入 DOCX；新增 `_contract_text_leaks` 防串层门禁，批注最小化，清洁版纯合同文本；报告/UI 明示边界。最终 `pnpm build` exit 0、`pnpm test:all` exit 0（642/124/4/141+1/module7 PASS）、技能定向 **61/61**、Node LLM 7/7。仍全部为桩，真实模型/桌面未验。
>
> **前一次追加（§八）**：已把用户提供的《合同审查：思维体系方法与实施路径.md》融入技能，协议升至 `llm-review/1.1`，新增方法论结构/分级方案/结论一致性/关联证据门禁与报告 UI 字段；后被 §九通道分离增强。
>
> 直接给新窗口即可。性质：**未验收 WIP，不是正式版本**。分支 `integration/b-side-on-v0.147`，本轮变更均为本地提交（`git log -1` 为准），**未推送、未合并 main、未打 tag、未重启 3090、远端锁定不动、未删除任何临时目录或样本**。入口仍按用户指示隐藏，只保留首页非可点提示与 `/?view=contract` 隐藏验收直链。

## 一、这轮为什么改

用户反馈：①「合同审查这个模块过于机械化了，哪些是 LLM 可以自主完成的，哪些是 skill 配合 LLM 完成的，需要区分清楚」；②「skill 应该引导 LLM 去完成读懂交易、实质审查、法律分析、起草修订、自我复核与追问」。

核验确认原产品链路只 `spawn risk_engine.py`，没有任何模型调用；`clause_reviews.py` 仍是正则/计数启发式，不能称独立法律审查。旧 rules 路径及验收证据保留为历史/辅助，不再是默认主审。

## 二、必须看懂的新职责边界

全文见 [CONTRACT_REVIEW_LLM_SKILL_DIVISION_2026-12-22.md](../architecture/CONTRACT_REVIEW_LLM_SKILL_DIVISION_2026-12-22.md)。摘要：

- **LLM 自主完成**：读懂合同类型/法律关系/我方立场/主体/标的/履行结构/条款引用；实质审查（齐备、定义、矛盾、权利义务对等/可履行、每项义务六问、违约责任可操作性/救济真空、交易自洽与谈判风险）；法律分析（争点、约定后果+可能的法定后果、候选法条与适用前提、缺失事实依赖；均待律师核验）；起草替换/新增/备选/谈判要点；自我复核与追问。
- **Skill 确定性完成**：DOCX 解析为真实正文块与指纹；引文/替换目标逐字唯一与完整句段校验；计划冲突/占位符/锚点校验；真实 `w:ins/w:del`/批注、清洁版、回读、原件保护、原子发布；报告渲染。**不评价条款好坏、不产生法律结论。**
- **协作**：LLM 选证据/写修订/提问题，工具定位、校验并把具体错误反馈模型修正；法条只做候选与待核验标注。
- **只能律师/用户**：真实事实与商务参数、授权/附件、谈判底线、风险接受、最终法律意见、法条现行性/适用、Word/WPS 桌面接受拒绝/版式。

## 三、本轮落地（实现）

1. **技能引导协议**：`skills/contract-review-3.4.1/references/llm_review_protocol.md` 五阶段主审协议+严格 JSON schema；`SKILL.md` 改为 LLM 主审第一能力并详述各阶段；旧 `risk_engine.py/clause_reviews.py` 降为可选辅助/规则筛查。
2. **`scripts/llm_review.py`**：
   - `prompt --file F --role R --mode full-fix [--type 线索]`：输出 system=协议全文、user=参数+全部真实正文块（block_id、位置、是否表格、原文、hash）的消息，无任何规则命中结论。
   - `review --file F --role R --mode full-fix --draft D --out report.json --emit-docx --reviewer-label L`：校验模型草案（顶层/字段/角色、逐字唯一引文、可编辑完整句段替换目标、不重叠、无占位符、action-finding-edit 一致、问题引用等）；错误逐条返回（退出码 1、stdout JSON `{success:false,stage:'validation',errors:[...]}`）；通过则形成结果/计划，确有可执行修订时用原 `revision_plan/docx_redliner` 写回并回读；无修订/仅意见时只写审查底稿，不伪造 DOCX。
3. **`scripts/llm_report_writer.py` + `report_writer` 分派**：LLM 底稿区分模型理解/发现/约定与法定分析/候选法条（未核实）/拟修订/追问/自述假设与未审/工具核验与实际写回；无规则评分。`docx_redliner._comment_body` 对模型修订写“LLM审查建议”“模型建议稿”，规则路径旧文案仅用于规则风险。
4. **服务端 `llmReviewer.ts`**：复用 `resolveChatModel/createModelClient/getModelRequestDefaults`；`resolveContractReviewCompletion` 受现有隐私门禁；`runContractReviewModel` 最多 **3 次**尝试：模型输出→Python 校验；失败把上一轮原文和具体错误反馈给模型重答；三次失败 `CONTRACT_LLM_OUTPUT_INVALID`(422)，不发布、不退回规则。调用模型前若通道不可用返回 503 `CONTRACT_LLM_UNAVAILABLE` 且不建临时项目。
5. **`contractReviewService.ts`**：默认 `reviewEngine='llm'`，显式 `'rules'` 为旧兼容/辅助。LLM 成功登记口径：
   - `outcome=revisions_emitted`：必须真实修订+清洁版、回读均 true、原件 SHA 未变、实际 applied+appended=计划数且 skipped=0；含 replace 时必须 `w:ins+w:del+批注`；append-only 时 `w:ins+批注` 即可，不要求 `w:del`。
   - `outcome=no_revisions`（advice_only/no_change/仅追问）：成功、仅报告；`redlineAvailable=false/cleanAvailable=false`，不生成任何修订 DOCX。
   - `rules` 路径保留旧硬门禁与旧原始报告格式；`mapReviewRow` 对无 `review_engine` 历史记录兼容为 rules。
6. **路由/共享/前端**：multipart 可传 `reviewEngine`（缺省 llm）；API 客户端默认发送 llm；`ContractReviewEngine`、`reviewEngine/reviewerLabel`、风险 `title/action/origin` 入共享类型；`ContractReviewView.tsx` 显式展示“LLM 主审 · 模型标注”/旧规则筛查，统计改为写回替换/新增/发现/写回失败；仅意见成功单独提示不是失败；隐私说明从“只本地、不发云端”更正为当前配置模型通道受隐私模式约束。`TodayDashboard` 提示更新。
7. **旧测试兼容**：`apps/server/src/tests/contractReviewService.test.ts` 全部请求显式 `reviewEngine:'rules'`，仍验证旧路径；新 `contractReviewLlm.test.ts` 7 项用注入模型桩（不联网）验证默认 HTTP 上传、校验反馈重试、三次失败、append-only、纯意见、不可用/无效引擎、显式 rules 标注。

## 四、验证结果（本轮实测）

- `pnpm build` exit 0（shared/legal-mcp/server/web）。
- `pnpm test:all` 分项：服务端 **642/642**（原 635+新 7）、Web **124/124**、Legal MCP **4/4**、Python 委托生成器 **141/141**、执行计算 **1/1**、module7 **PASS**。注：整条 test:all 外层工具超时，但日志显示前面分项均完成通过；module7 随后单独后台运行 `RESULT: PASS`、exit 0。
- 技能定向：`test_llm_review` 11/11、`test_clause_reviews` 7/7、`test_docx_redliner` 26/26、`test_wps` 12/12，合 **56/56 OK**；`scripts/skill_selftest.py` success true/errors 0。既有 `test_rules` 34 项中 33 过，唯一失败仍是 handover 已记的 macOS `/var` vs `/private/var` 路径断言（未改）。
- 新 Python 测试实际生成 DOCX 并解包验证（测试桩响应，模型未真实调用）：替换+追加后 `applied=2/appended=1`、w:ins≥3/w:del≥2/批注=3、清洁版无修订批注且可见文本一致、新增在签名前；append-only `applied=0/appended=1`、w:ins=1/w:del=0/批注=1 成功；仅意见无 DOCX 只报告；伪造/歧义引文、半句目标、未知 block、占位符、重叠、错立场等被拒。

## 五、未做 / 不得虚报

- **没有调用任何真实模型**（测试全部注入桩）；真实模型是否遵循协议、判型质量、法条候选准确性、追问质量、输出被校验拒绝率、延迟与 token 成本均未测；不称完成验收或法律质量验收。
- 未在真实 Chrome 重跑 UI；仅构建/类型检查和后端测试。旧 `scripts/acceptance/ui-contract-flow.mjs`（9/9 历史）与 `ui-contract-real-samples.mjs`（55/55 历史）硬编码旧规则/独立审查文案，**尚未适配 LLM 主审，不应直接运行并当当前验收**；旧 `docs/acceptance/2026-12-21/` 中 72/72、55/55、S1 合成写回等是规则/写回历史证据。
- 未做 Word/WPS 桌面逐项接受拒绝与版式、未做真实/脱敏已签合同、未做律师复核；未做长合同分段/上下文溢出处理、未做 UI 参数补充录入流程。
- 未重新执行 D-D3 旧 rules 口径的决策：rules 仍强制替换删除型痕迹；LLM 路径已按“仅追加不强迫删除、无修改不伪造修订”实现。此口径变更需用户验收确认。
- 未 push/合并/tag/重启 3090/删临时目录。默认库、真实案卷未触碰。

## 六、接下来建议

1. **真实模型隔离试跑**：最优先，用合成合同或公开样本（不直接上真实客户合同），经现有模型配置跑 `prompt→模型→review`，记录模型/通道、尝试次数、校验错误分布、是否只意见/修订、耗时；用真实输出调协议提示，不以加关键词规则规避校验反馈。
2. **评估样本质量**：按“读懂交易、实质审查、约定/法定后果、可操作修订、追问、自我披露”由用户/律师评阅；不要用 skipped/规则命中数当质量指标。
3. 之后再做长合同分块综合、逐项补充参数交互（LLM 从用户事实抽取，未知追问，不能编造）、UI 意见详情与修订计划预览；最后才谈 Word/WPS/真实合同验收与入口位置。
4. 若要恢复浏览器验收：重写 `ui-contract-flow.mjs`/`ui-contract-real-samples.mjs` 对 LLM 输出的匹配（不再要求每份都有 w:del/applied≥1；根据实际 outcome 验证 DOCX 或仅底稿、标注、下载），并保留独立 OOXML 解包核验。

## 七、本机运行提示与关键文件

- 运行 pnpm：`export PATH="/private/tmp/lianyue-m4-tools:/Users/zhou/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/python/bin:$PATH"`；当前 wrapper/pnpm 可用；3090 仍是旧进程（本轮未重启，也无权重启），3215 旧临时服务仍在监听（未动），3222 已停。
- 模型配置由运行环境/工作台设置提供（`modelProvider.ts`），不要读取/写入任何 API Key，不要把密钥写进报告/日志/提交。测试桩通过 `__setContractReviewCompletionForTests` 仅测试使用。
- 关键实现：技能 `skills/contract-review-3.4.1/{SKILL.md,references/llm_review_protocol.md,references/revision_contract.md,scripts/llm_review.py,scripts/llm_report_writer.py,scripts/docx_redliner.py,scripts/report_writer.py,tests/test_llm_review.py}`；服务 `apps/server/src/modules/contractReview/{llmReviewer.ts,contractReviewService.ts}`、`apps/server/src/routes/contractReview.ts`、`apps/server/src/tests/{contractReviewLlm.test.ts,contractReviewService.test.ts}`；前端 `apps/web/src/api/contractReview.ts`、`apps/web/src/components/{ContractReviewView.tsx,TodayDashboard.tsx}`、`packages/shared/src/types.ts`。
- 文档：本轮 [职责边界与实现](../architecture/CONTRACT_REVIEW_LLM_SKILL_DIVISION_2026-12-22.md)；[HANDOVER_M4_2026-12-21.md](HANDOVER_M4_2026-12-21.md) §十四；[VERSION_NOTES_M4_2026-12-21.md](VERSION_NOTES_M4_2026-12-21.md) §十一。历史证据仍见 `docs/acceptance/2026-12-21/` 与旧 `HANDOVER_NEXT_CHAT_M4_2026-12-21.md`（历史状态，已被本文件取代）。
- 日志（未入库）：`/private/tmp/lianyue-m4-llm-build2.log`、`/private/tmp/lianyue-m4-llm-testall.log`、`/private/tmp/lianyue-m4-llm-module7.log`、`/private/tmp/lianyue-m4-llm-server-test.log`、`/private/tmp/lianyue-m4-legacy-service-test.log`；调试临时文件 `/private/tmp/m4_dbg_llm_review.py`。

## 八、方法论整合追加（2026-12-22 01:xx，最新）

用户加载工作区 `合同审查_思维体系方法与实施路径.md` 要求对接现有 skill、融入并区分 LLM 工作 / skill 引导 / skill 配合 / 防过度自由化门禁。已完成：

1. **新增 `references/review_methodology.md`**：把方法提炼整理为模型工作手册（交易目的与交易本位、反向诉讼六问、四模块、八轴定性、内五外五质量、三比对/五闸门/四链、条款七问、假设—处置与场景推演、四项验收、修订五层次与四维边界、红橙黄蓝分级、五类意见、A/B/C 与缓释、三视角复核、总体意见、特殊文本、边界）。不是法律意见；清单不代替判断。
2. **引导**：`llm_review.py prompt` 的 system = 协议 `llm-review/1.1` + 方法手册全文；user = 立场/模式/类型线索 + 真实正文块。SKILL.md、registry、revision_contract、CHANGELOG、_meta 同步。
3. **输出 schema 升级**：contract_understanding 增加 transaction_purpose/review_purpose/quality_profile/depth_reasoning、八轴 classification、四模块 four_functions（block_ids/assessment/gaps）、履约链 performance_chain（步骤/责任方/时间/动作/标准/证据/失败处理/block_ids）、key_timeline/key_amount_chain/files_and_precedence/preliminary_red_flags；findings 由 severity 改为 priority 红/橙/黄/蓝（脚本映射 severity 高/高/中/低）、module、issue_nature、opinion_type、lenses、related_quotes、options{primary,fallback,bottom_line}，约定/法定后果、候选依据必填；顶层 self_review 四字段、recommended_next_step 五枚举、overall_conclusion。
4. **门禁（`compile_draft`）**：八轴/四模块齐全且内容非空、履约链至少一步全字段非空、三种换位四字段非空；finding 必填枚举/分析/约定后果/法定分析/A 方案；红/橙须 fallback 或 bottom_line；红+legality 须候选依据；红/橙不得 no_change；红只能 fix_before_signing，橙无红不得 sign_as_is；related_quotes 与主引文均逐字唯一但关联引文只作报告证据不进入编辑目标；其他原门禁（完整句段/可编辑/无占位符/区间不重叠/action-edits 一致/risk-only 不写回/反馈重试）保留。**脚本不判断法律结论正确性，只强制结构完整、结论与分级一致、证据可核验、写回安全。**
5. **报告/UI**：`llm_report_writer.py` 展示八轴/四模块/履约链/优先级/模块/性质/意见类型/视角/主与关联证据/A-B-C/三换位/下一步；service mapRiskSummaries 增加 priority/module/issueNature/opinionType/options 并幂等兼容二次映射；record 增加 recommendedNextStep（从 report_json 读）；共享类型与 ContractReviewView 增加优先级/模块/意见/下一步标签。
6. **测试**：Python `test_llm_review` 11→**14/14**（新增方法论结构门禁、优先级/方案/结论一致性、关联条款证据 3 项），整组 llm14+clause7+docx26+wps12 = **59/59 OK**；`skill_selftest` errors=0；Node LLM 测试 7/7（fixture 已升级新 schema，验证字段映射/报告/UI DTO）。最终 `pnpm build` exit 0；`pnpm test:all` exit 0：服务端 **642/642**、Web **124/124**、MCP **4/4**、Python **141/141**、执行计算 **1/1**、module7 **PASS**。
7. **仍未做**：没有调用真实模型；新 schema 更长，真实模型是否稳定遵循、字段遗漏率/校验拒绝率、token/延迟未测；未重跑浏览器 UI/Word/WPS/真实合同/律师验收。旧 acceptance scripts 仍未适配。下一步用真实模型在隔离环境测试新 schema 并根据真实错误反馈调协议/手册，而不是退回规则引擎；对冗长/模板化输出由律师评阅并调整方法手册，不以问题数量/清单勾选数作为质量指标。

## 九、内部审查报告 ≠ 合同修订文本（2026-12-22 07:xx，最新）

用户纠正：交易目的、交易模式、逻辑推理等很多方法论是给律师的内部分析报告，不是合同修订稿内容。已完成：

1. **协议 `llm-review/1.2`**：新增“输出通道分离（强制）”章节，明确两通道。内部报告字段：contract_understanding（含八轴/四模块/履约链/时间金额文件链/红旗）、findings 的 analysis/agreed_consequence/statutory_analysis/legal_basis_candidates/recommendation/options、self_review、questions、assumptions、not_reviewed、recommended_next_step、overall_conclusion、edits[].reason/anchor_hint。合同修订文本：只有 `edits[].revised`（replace 的目标原句只定位；append 为条款正文）。A/B/C 只有主方案对应的 revised 进入合同；fallback/bottom_line 永远只是内部备选，不可一起写进条款。推断的交易目的/模式不得写成鉴于/标的条款；仅提示/需商业决策/只能缓释的用 advice_only，不产生修订。
2. **门禁 `_contract_text_leaks`（`scripts/llm_review.py`）**：只检查可执行 revised，拒绝 Markdown 加粗/代码/标题引用、报告标签（审查意见/问题分析/风险等级/优先级/处理建议/方案A/B/C/理由/分析/结论等）、内部报告元语言（本次审查/模型认为/详见底稿/本报告等）、finding/question 编号、红橙黄蓝分级标签、待核验/建议稿、方法论字段标签（交易目的：/交易模式：等）、评述式“建议修订为/综上所述/理由如下”等；反馈具体错误让模型修正，不写回。内部字段含同样分析语言不受限；有合法条款防误杀测试。门禁只防明显串层，语义分离仍靠协议/方法手册+律师。
3. **报告 `llm_report_writer.py`**：标题/声明改为内部审查工作底稿；开篇明确内部分析不写入合同修订版/清洁版；各节标题标注“内部报告/不写入合同正文”；仅第五章“拟写入合同修订版的条款文本（仅此部分条款文本进入 DOCX，分析/理由/方案不进入）”。
4. **DOCX/批注 `docx_redliner._comment_body`**：LLM 批注只保留“LLM审查建议·类别｜标题 + 处理 + 模型审查建议稿待律师核验 + 交易目的/理由/约定法定分析/分级/候选依据/A-B-C/待确认问题均在独立《审查底稿》不写入合同正文”。不再把 recommendation/legal_basis 等复制进 DOCX。清洁版仍接受全部修订、去全部批注，是纯合同正文。`SKILL.md`、方法手册 §5.4、registry、revision_contract、CHANGELOG、_meta 同步。
5. **Web/UI**：报告下载标签改为“内部审查底稿 JSON（不写入合同 · 待核验）”；修订版链接改为“下载合同修订版 DOCX（含修订/定位批注）”；页面说明与方法论信息明确分析只在内部底稿/界面，不进入 DOCX。

## 十、SPEC v0.3 对照复核 + 情况 B 落地（2026-12-22 10:xx，最新）

1. **对照复核**：对 SPEC v0.2 做 4 路只读代码对照，确认 §14.2 数字（642/124/4/141+1/61/7/16 等）属实、v0.2 状态诚实（新机制均未实现）。复核发现并修正 5 类中等出入（隐私文案仍写“仅本地处理”、缺失 DOCX 被 REALPATH ENOENT→500、G-01/G-02 顺序、§11.4 状态桶、§11.2 返回体）+ 十余处文字/口径错漏（judgment→assessment、数值上限、quote 合计唯一、R-07→O-08、A–E→A–F 等）；全部写入 SPEC v0.3-draft。
2. **三处修复**：`ContractReviewView.tsx` 上传提示改为如实说明正文发往当前配置的文本模型通道（受隐私模式约束）；`contractReviewService.ts` 导出 `assertContractOutputInsideProject(outputsRoot,target,missingCode)`，缺失 redline/clean 映射 422 `CONTRACT_REDLINE_MISSING`/`CONTRACT_CLEAN_INVALID`（不再 500）；G-01 输入校验（扩展名/空/30MiB/脚本）移到 G-02 LLM 预检前（仍在写库/外呼前；坏格式不再被 503 覆盖）。
3. **§16 情况 B 实现**：
   - 新增 `skills/contract-review-3.4.1/scripts/review_scale.py`：`SCALE_FLOOR_CONFIG`（standard 30 块/4000 字/4 表/2 文件链引用；deep 120/12000/20/6）、`compute_structure_facts`、`structure_floor`、`resolve_gate_profile`；`GATE_DEFINITIONS`（G-01..G-20 + G-04b + S-DEEP-01/02/03；scope=always/when/scale）。
   - `llm_review.py`：协议 `llm-review/1.3`；`build_prompt(..., review_scale)`；`compile_draft(..., requested_scale, accepted_scale, gate_out)`；顶层必填 `applicability`（proposed_scale/basis/characteristics）；`effective_scale=max(请求,结构地板,模型建议,产出 red/orange→standard)`；生效>建议时校验错误“自动升为 X”并要求补全重验；deep 追加 S-DEEP-01/02/03；`review_contract` 失败响应带 `effective_scale`/`gate_profile`；CLI `prompt/review --scale`、`review --accepted-scale`；result 加 applicability/effective_scale/scale_triggers/gate_profile。报告 `llm_report_writer.py` 显示尺度、触发与门禁数。
   - `llmReviewer.ts`：`buildContractReviewPrompt(..., reviewScale)`、`RunContractReviewModelInput.reviewScale`；校验失败时读取 `parsed.effective_scale` 作为 `acceptedScale`，下一轮传 `--accepted-scale`。`contractReviewService.ts`：`SubmitContractReviewInput.reviewScale`、非法值 400 `CONTRACT_REVIEW_SCALE_INVALID`、初写 `report_json.review_scale`、DTO 暴露 `reviewScale`/`effectiveScale`。`routes/contractReview.ts` 读字段；shared types 加 `ContractReviewScale`/`ContractReviewEffectiveScale` + 2 optional fields；web api 传 `reviewScale`；`ContractReviewView.tsx` 加尺度下拉与生效尺度徽标。
   - 协议/方法手册/SKILL/registry/revision_contract/CHANGELOG/_meta 同步（`llm-review/1.3`）。
4. **实测**：`pnpm build` exit 0；`pnpm test:all` exit 0：服务端 645/645、Web 125/125、MCP 4/4、Python 141/141、执行计算 1/1、module7 PASS；技能定向 66/66（`test_llm_review` 21/21，新增 5：resolver、concise、自动升级、deep、非法 applicability）；Node `contractReviewLlm.test.ts` 10/10（新增缺失 422、升级重验、concise）；web `contractReviewPrivacyWiring.test.ts` 1/1；`skill_selftest` errors=0。
5. **未做/边界**：全部为桩/合成；真实模型、Chrome、Word/WPS 未验；§5.10 分段加载（情况 C）、报告页面、参数补全等未做。未 push/未合并 main/未打 tag/未重启 3090；本地提交见 git log。下一步可选：按情况 C 做 §5.10 分段；或经用户授权后做 A2 真实模型基线。
6. **验证**：Python 技能整组 **61/61 OK**（`test_llm_review` 16：新增 8 类串层文本拒绝、内部字段可承载分析、合法条款防误杀；DOCX 解包断言修订版/清洁版正文无民法典/橙色优先级/A-B-C/交易目的/审查底稿等，批注无民法典/A-B-C，仅最小定位提示）；Node LLM 桩测试 **7/7**（同样断言 DOCX 正文/批注隔离）。`pnpm build` exit 0；`pnpm test:all` exit 0（服务端 642/642、Web 124/124、MCP 4/4、Python 141/141、执行计算 1/1、module7 PASS）。
7. **边界/下一步**：仍全部为测试桩，未真实模型实跑；正则门禁只能拦明显串层，不能保证语义上绝不漏；真实模型还需实测是否稳定把分析留报告、条款写规范。范例：revised 应写“乙方应于设备验收合格后3个工作日内支付……”；不应写“橙色/高：付款期限不明确，建议修订为……因为……”。A/B/C、交易目的分析等留在底稿。未 push/合并/tag/重启 3090/删除临时目录。

## 十一、情况 C 主要部分：长合同分段 map→全局合议 + 报告分节按需加载（2026-12-22 12:xx，最新）

1. **新增 `scripts/long_contract.py`**：`build_document_manifest(blocks, source_file_sha256, source_text_sha256, max_chars=6000, max_blocks=60)` 按原块顺序贪心切分（不拆块/句；单块超预算独占一段），输出 `manifest_version='document-manifest/1'`、`segment_count`、每段 `segment_id/index/block_ids/block_count/char_count/text_sha256/id_prefix/previous_segment_id/next_segment_id` 与 `block_to_segment`；`manifest_consistency_errors` 核对不重不漏；`validate_segment_result` 校验分段 `segment_id/segment_summary`、ID 段命名空间（`S01-`）、block_ids/quote 仅限本段逐字唯一、edits 引用本段 finding。阈值可由 `CONTRACT_REVIEW_SEGMENT_MAX_CHARS/BLOCKS` 覆盖。
2. **`llm_review.py`**：新增 CLI `manifest`、`segment-prompt --manifest M --segment-index i`（user 只给本段正文块 + manifest 摘要）、`synthesis-prompt --manifest M --segment-results R`（manifest + 全部段结果，要求完整协议 JSON）、`segment-validate`；`review --manifest M` 成功时在底稿写入 `document_manifest`/`segmentation`；`review_contract` 增加 `manifest_path` 参数；`build_prompt` 原路径未变。
3. **`llmReviewer.ts`**：`runContractReviewModel` 先调 `manifest` CLI；`segment_count>1` 时对每段调用 `segment-prompt`→complete（每段最多 3 次分段校验反馈；`segments/<seg>.draft.json`/`.result.json`/`state.json` 私有保存，可重试）→写 `segments/segment_results.json`→`synthesis-prompt`→原 3 次 `review` 校验循环（带 `--manifest`）；短合同仍走原单 prompt 路径（segment_count=1；不写 document_manifest 入底稿）。最终 findings/edits 仍由全量 `compile_draft` 校验。新错误码 `CONTRACT_LLM_SEGMENT_INVALID`（422）。
4. **报告分节**：新增 `scripts/report_parts.py`：把已脱敏完整底稿按逻辑单元拆成 `report_parts/part-XX.json` + `internal_report_manifest.json`（part 含 `part_id/index/scope/title/block_ids/content_sha256/file_name/required`；`full_report_sha256` 为整份底稿规范化哈希）；`verify_report_parts` 检查齐全/顺序/指纹/合并一致；`stage_report_parts` 与报告同批 `publish_bundle` 原子发布；完整 `审查底稿.json` 保留。新 API：`GET /api/contract-reviews/:id/report-manifest`、`GET /api/contract-reviews/:id/report-parts/:index`（索引/文件名校验、路径防逃逸）；UI 新增“内部报告分节加载”按钮/part 展示。共享 web api 新增 `getReportManifest/getReportPart`。
5. **实测**：`pnpm build` exit 0；`pnpm test:all` exit 0：服务端 **646/646**、Web **125/125**、MCP 4/4、Python 141/141、执行计算 1/1、module7 PASS；技能定向 **71/71**（`test_llm_review` **26/26**，v0.4 +5：document_manifest、分段 prompt、分段校验、report parts、挂载 manifest）；Node `contractReviewLlm.test.ts` **11/11**（+长合同 2 段 map→全局合议→全文校验→report manifest/part API）；`skill_selftest` errors=0。全部为桩/合成。
6. **未做/边界**：模型单次输出超上限时的多 part 模型生成（当前最终合议仍一次输出完整协议 JSON，超限按原失败语义）；按需重读任一段原文的交互；真实模型 A2、Chrome、Word/WPS 桌面未验。未 push/未合并 main/未打 tag/未重启 3090；本地提交见 git log。SPEC 已升 v0.4-draft。


## 十二、情况 E 首项：人类可读内部报告全文页面 + 多 part 生成按用户决定暂不做（2026-12-22 13:xx，最新）

1. **用户决定（2026-12-22）**：模型单次输出超上限的多 part 生成**不做**——“只需要留个口子提示就行了，这种输出过长的情况很罕见”。实现：`llmReviewer.ts` 的 `finish_reason=length` 错误信息提示“当前版本不自动拆分多次生成（该口子预留）；请改用输出上限更高的模型或缩小审查范围后重试”；SPEC §5.10/§13.3 记录暂不做。
2. **人类可读内部报告全文页面（v0.5）**：
   - 服务端新增 `getContractReviewReportData(reviewId)` + `GET /api/contract-reviews/:id/report-data`，返回 `{data, sha256}`（与 `download?kind=report` 同一文件、同 SHA）。
   - 新增 `apps/web/src/components/InternalReportView.tsx`：只读弹层全文，展示合同地图/八轴/四模块/履约链/时间金额文件链、发现（优先级/模块/性质/意见/证据/分析/约定后果/法定分析/候选依据/建议/A-B-C）、拟写入合同修订版的条款文本（单列）、三种换位复核/追问/假设/未审、总体意见、审查尺度/触发依据/门禁画像；顶部明确“内部报告不写入合同正文；只有拟写入合同修订版的条款文本进入 DOCX”。
   - `ContractReviewView.tsx` 在 LLM 成功且 reportAvailable 时显示“查看内部审查报告全文（待核验）”按钮（按需 fetch report-data），加载失败显示错误；弹层状态随选中记录切换重置。`api.getReportData` 新增。
   - 新增 web `internalReportView.test.ts`（用 static markup 断言关键字段），并在 `contractReviewLlm.test.ts` 断言 report-data 的 data/sha 与下载一致。
3. **实测**：`pnpm build` exit 0；`pnpm test:all` exit 0：服务端 **646/646**、Web **126/126**、MCP 4/4、Python 141/141、执行计算 1/1、module7 PASS；技能定向 **71/71**（test_llm_review 26）；Node contractReviewLlm **11/11**；`skill_selftest` errors=0。仍全为桩/合成。
4. **仍未做**：A2 真实模型（工作台文本模型 key 未配置，`resolveContractReviewCompletion` blocked）；A3 浏览器自动化验收、A4 Word/WPS 桌面、A5 真实业务验收；参数补全交互（情况 E 另一项）未评审/未实现；内部报告的独立 HTML/Markdown 导出格式未做；分段按需重读原文交互未做。未 push / 未 tag / 未重启 3090。

## 十三、情况 E 另一项：逐项补参数→重审预览→确认计划→写回（2026-12-22 14:xx，最新）

1. **服务端**：contractReviewService.ts 新增 previewSupplementReview(reviewId, answers) 与 confirmSupplementPreview(reviewId, previewId)。
   - 预览：要求原审查 succeeded+LLM 且有 questions；每个 answer 的 question_id 必须属原 questions、answer 非空≤4000 字；原件 SHA 未变；用原 requested_scale、原立场/类型、同一原合同调用 runContractReviewModel（supplementPath 指向 supplement_answers.json）。输出在 reviews/<orig>/supplement_previews/prev_xxx/（审查底稿.json、预览修订版/清洁版、报告分节），**不登记新审查记录、不改原记录**；服务端按 G-15 同类校验真修订/回读/SHA 后返回 {previewId,outcome,applied,appended,skipped,reportData,reportSha256,questionsAnswered}。
   - 确认：POST supplement-confirm {preview_id} 再校验 SHA、预览、真修订；在同一 temp_project 下 insert 新 contract_reviews 行并 UPDATE 为 succeeded（引用 preview 目录的 report/redline/clean 路径），report_json.supplement={source_review_id,preview_id,answers,confirmed_at}；原记录保留；同一 preview 重复确认幂等返回同一新记录。
   - 路由：POST /api/contract-reviews/:id/supplement-preview、POST /api/contract-reviews/:id/supplement-confirm；新错误码 CONTRACT_SUPPLEMENT_UNAVAILABLE(409)、CONTRACT_SUPPLEMENT_INVALID(400)。
2. **llmReviewer**：RunContractReviewModelInput.supplementPath；applySupplementContext(messages, path) 把 answers 追加到首条 user 消息（含“律师/委托人逐项补充确认的事实…可据此更新原 advice_only/追问内容，但不得编造其他事实”），单段/分段/全局合议均生效；不改 Python prompt 格式。
3. **UI**：apps/web/src/components/SupplementReviewModal.tsx：按 questions 逐项 textarea → “生成补参数重审预览” → 显示 outcome/applied/appended/findings + 拟写入条款预览 → “确认计划并写回（新登记审查记录）”；错误显示、可重新填。ContractReviewView.tsx 在 LLM 成功+reportAvailable 记录加“补参数重审…”按钮，确认后 loadReviews 新记录；web api 增 previewSupplement/confirmSupplement。
4. **SPEC** 升 v0.6-draft：新增 §5.11 FR-4-11、§11.2 两 API、§11.4 错误码、§13.1 v0.6、§13.2 item7 已实现、§14.2 数字、§17 追溯。
5. **实测**：pnpm build exit 0；pnpm test:all exit 0：服务端 647/647、Web 126/126、MCP 4/4、Python 141/141、执行计算 1/1、module7 PASS；技能 71/71；Node contractReviewLlm.test.ts 12/12（+「情况 E 补参数」流程 1 项：补参数答案入 prompt、预览不登记、确认新记录、幂等、原记录保留）。全部为桩/合成。
6. **未做/边界**：A2 真实模型 blocked；A3 浏览器自动化、A4 Word/WPS 桌面、A5 真实业务未做；入口位置待用户；临时目录清理未做。未 push / 未 tag / 未重启 3090。

## 十四、内部报告 Markdown 导出 + 入口位置交 A 侧确定（2026-12-22 14:xx，最新）

1. **Markdown 导出（v0.7）**：llm_review.review_contract 在两条写回分支（revisions_emitted / no_revisions）都把 sanitize 后 report_result 用 llm_report_writer.render_markdown 生成 text，并以 审查底稿.md 与报告同批 staged/publish；getContractReviewDownload 支持 kind=report_md（同目录 审查底稿.md，text/markdown; charset=utf-8，UTF-8 filename，X-Contract-Artifact-Sha256，Cache-Control:no-store；旧记录缺 md → 404 CONTRACT_ARTIFACT_MISSING）；shared ContractReviewRecord 增 reportMarkdownAvailable?（mapReviewRow 查文件存在）；ContractReviewView 增“下载内部审查报告 Markdown（待核验）”链接；route asciiFallback 对 markdown 用 .md。
2. **入口位置交由 A 侧确定**：用户 2026-12-22 指示“入口位置交由 a 侧确定（做好具体提示，明确告知）”。TodayDashboard 隐藏提示改为：“合同审查功能已就绪；入口展示位置由 A 侧确定（请 A 侧明确是否展示及放置位置）。在 A 侧明确告知前，本入口保持隐藏，不恢复顶栏快捷按钮/首页卡片；隐藏验收直链：/?view=contract。” SPEC O-03、FR-4-06-06、§13.2 item9、§16.1 情况 F 同步：入口位置由 A 侧定，A 侧明确前保持隐藏；不再写“待用户定”。
3. **分段按需重读原文交互**：未实现；经用户询问后结论为“不急着做、待 A2/真实长合同样本出现跨段核验不足再评估”，属可选质量增强，不阻塞；§13.2 已如此记录。
4. **验证**：pnpm build exit 0；pnpm test:all：服务端 647/647、Web 126/126、MCP 4/4、Python 141/141、执行计算 1/1、module7 PASS；Node contractReviewLlm 12/12（含 report_md 下载断言：text/markdown、UTF-8 filename、内容含八轴/不写入合同正文/不是最终法律意见；DTO reportMarkdownAvailable）；技能 71/71。全为桩/合成。未 push/tag/重启 3090。