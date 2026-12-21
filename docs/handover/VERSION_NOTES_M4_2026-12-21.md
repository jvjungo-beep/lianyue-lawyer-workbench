# 模块 4 合同审查 WIP 版本说明（2026-12-21）

> 性质：**未验收 WIP 草稿，不是正式版本**；无正式版本号、未打 tag、未推送、未合并 main、未重启 3090。
> 分支：integration/b-side-on-v0.147；最新 HEAD 以 git log -1 为准（本轮改动已形成新的 WIP 提交）。
> 最新状态（2026-12-21 17:xx）：16:29 的三项缺口**已返工并在全新隔离库重跑同一 6 份**（72/72、console/pageerror=0）。仍有 Word/WPS 桌面、真实已签合同、个案法律适用等未验；仍是 WIP，不称完整/法律质量验收。

## 一、版本定位

- 这是模块 4（合同审查）的一轮 WIP 加固续作：在 integration/b-side-on-v0.147 上完成了清洁版“接受全部修订”的口径修正与加固、6 份真实公开合同范本的隔离库实跑、以及“合同审查入口”的一次试做（已按用户要求隐藏）；随后按 16:29 复核修了三项阻断缺口（权利义务独立审查、违约责任可操作性独立审查、追加条款锚点），并再次隔离重跑。
- 基于远端 v0.147（b566914）的 B 侧整合分支继续开发；**本轮没有拉取、合并、修改远端，没有 push、没有动 tag、没有重启 3090**，只改模块 4。本地 main 仍 688e352；origin/main 引用可能被其它会话推进，不能作为本轮依据。
- 正式版本号、合并 main、tag、3090 重启、是否发布均待用户验收后决定。
- 相关文档：[HANDOVER_M4_2026-12-21.md](HANDOVER_M4_2026-12-21.md)；验收材料 docs/acceptance/2026-12-21/MODULE4_REAL_SAMPLES_REPORT.md、MODULE4_REAL_SAMPLES_REVIEW_BASIS.md 等。

## 二、本版包含的变更（按提交）

| 提交 | 版本内容 |
| :--- | :--- |
| 7330df5 | 清洁版“接受全部修订”复核加固：_word_xml_roots 覆盖所有 WordprocessingML XML part（含 generic Part 的脚注/尾注/glossary），_w_local 命名空间限定，显式移除 delText/delInstrText，补全范围标记与所有 word/*.xml 的批注/修订残留校验；修掉被跟踪删除表格行/单元格时清洁版 F03 误报。技能 tests：test_wps 12/12、test_docx_redliner 22/22。 |
| 7102f6c | 曾按 B 侧设计文档“方案 B”补首页合同审查快捷拖入卡片（TopBar 普通过按钮 + TodayDashboard 卡片 + App initialFile + contractReviewEntry 校验 + 单测）；新增 scripts/acceptance/ui-contract-real-samples.mjs。**此入口随后按用户 15:40 指示隐藏，见 08fd841**。 |
| 41f90af | 记录 6 份公开合同样本实跑与入口验收证据：MODULE4_REAL_SAMPLES_REPORT.md、ui-report、manifest、5 张截图。 |
| 5542d8d | 更正报告远端操作表述。 |
| 08fd841 | 按用户“合同审查的位置暂时不显示出来，这个不是 b 侧定的”纠正：隐藏首页快捷卡片与 TopBar 合同审查按钮；首页只留非可点提示“合同审查功能已就绪；展示入口位置待统一确认，暂不显示。”；保留隐藏验收直链 /?view=contract（App 读 URL query）。新增 hidden check JSON、05/06 截图；报告 §3 更正。 |
| 487f5c2 | 审查思路/16 类判断标准/6 份×52 项命中与写回状态的逐项披露（MODULE4_REAL_SAMPLES_REVIEW_BASIS.md）。 |
| 本轮 WIP 提交（以 git log 为准） | 三项阻断缺口：新增 clause_reviews.py（权利义务6检查点/违约可操作性8检查点+法定后果、证据定位与未审边界）；报告单列未审项与独立审查；append 锚点/同段签名拆分/指纹校验；新增技能测试与 UI 走查锚点+独立审查断言；更新验收证据、交接、版本说明、技能文档。 |

具体文件清单：skills/contract-review-3.4.1/scripts/docx_redliner.py、wps_compat.py 与技能测试；apps/web/src/App.tsx、components/TodayDashboard.tsx、components/TopBar.tsx、components/ContractReviewView.tsx、contractReviewEntry.ts/.test.ts；scripts/acceptance/ui-contract-real-samples.mjs、scripts/acceptance/README.md；docs/acceptance/2026-12-21/ 新增报告/清单/截图；docs/handover/ 与 CHANGELOG.md。无新依赖、无新迁移、未改模块 5/6/7。

## 三、当前已实现/已验证（含三项返工；仍非完整验收）

- **6 份公开范本实跑**：3 份买卖（法律快车 HTML 范本转 DOCX）+ 3 份借款（人民银行公开 PDF 页转 DOCX）；在隔离库（3215，全新 CASE_STORAGE_ROOT）用 Chrome 完成上传 → 修订版/清洁版/底稿 → 下载解包 → 转正。6/6 HTTP 201 succeeded、applied≥1、w:ins≥1/w:del≥1/批注≥1；6/6 清洁版无修订无批注、trackRevisions=0；前 5 份 link 常法案件，L3 new_retainer 新案 businessCategory=retainer。证据见 MODULE4_REAL_SAMPLES_REPORT.md 与 module4-real-samples-ui-report.json。
- **清洁版语义**：修订版继续保留真实 w:ins/w:del、批注和修订跟踪；清洁版在移除批注后接受全部修订（正文/页眉/页脚/脚注/尾注等所有 WordprocessingML XML part），无修订残留。
- **入口**：按用户 15:40 指示已隐藏（contractReviewEntryVisible=false），首页只留提示；/?view=contract 仅作隐藏验收直链。**不要恢复入口，等用户确定位置。**
- **验证（最后一次改代码后）**：pnpm build exit 0；pnpm test:all exit 0：服务端 635/635、Web 124/124、MCP 4/4、Python 141、执行计算 1/1、module7 PASS；技能定向 test_clause_reviews 7/7、test_docx_redliner 26/26、test_wps 12/12（合 45/45）；test_rules 33/34（1 项既有 macOS /var vs /private/var 路径断言）。
- **浏览器（本轮 m4gap3）**：隔离 3222 新库，**72/72 检查、console/pageerror=0**；6/6 succeeded/转正；6/6 底稿含两项独立审查与法定后果；6/6 追加 edit 有锚点且成功追加均在签名/附件说明前。入口仍隐藏：仅提示、快捷卡片=0、顶栏按钮=0、隐藏直链可用。旧入口显示版 55/55 仅为历史。

## 四、原 16:29 缺陷记录（本轮已返工，保留追溯，不能当作当前状态）

用户原话：**「未审查权利、义务条款，违约责任条款的可操作性，而且填入内容的位置也有问题」**。以下 1—3 已于本轮修复并重跑，详见 §八；4—5 仍未闭。

1. **权利义务条款没有单独审查**：risk_engine 只有 unilateral_rights 的「甲方/乙方的 有权/可以 出现次数差≥2」人工线索；6 份里只有 L3 触发（manual），S1 明明有「第四条 权利义务」却只碰巧命中其中的免责句，其余 5 份没有权利义务审查结论。需新增独立的权利义务审查项（完整性、对等性、义务可履行性），不能再用关键词替代。
2. **违约责任可操作性没有系统审查**：breach_vague 只按「违约责任」字样+无明确金额等命中 S1/L1/L2/L3，且命中后仍因占位符被 skipped，未形成可操作修订；S2/S3 无「违约责任」条款时也没有“缺失”规则。需按「违约情形 → 责任主体 → 责任方式 → 金额/计算公式 → 起算日 → 上限 → 催告/解除/举证」逐项检查可操作性。
3. **追加内容位置错误（代码 bug）**：docx_redliner.py:448-449 追加条款用 doc.add_paragraph()，无锚点，全部落文末；S1/S2/L3 在签名之后、L1 在签名之后、L2/S3 在文档收尾文字之后。应锚定到“正文最后一条实质条款之后、签名/签署日期/‘以下为签约’之前”。revision_plan append 目前没有 anchor 字段，需要一并补。
4. 其它未决但不阻断：D-D3 append-only 门禁（青岛仲裁委 public docx 模板 sale_06_面料买卖合同.docx 因 w:del=0 HTTP 422 CONTRACT_REDLINE_MISSING，w:ins=2/批注=2）；excessive_exemption 误报「一切责任由甲方承担」；自动判型 4/6=其他协议；6 份合计 34 项 skipped；6 份转存件没有表格/页眉/页脚（结构保留未在本批验证）；Word/WPS 人工验收未做（MAT-02/04）。
5. **样本清理未执行**：见 docs/acceptance/2026-12-21/MODULE4_REAL_SAMPLES_CLEANUP.md；/private/tmp/lianyue-m4-real-samples-2026-12-21 与 /private/tmp/lianyue-m4-real-accept-2026-12-21 未删（AGENTS 要求二次确认）；3215 验收临时服务曾重启，验收后需停。已把 6 份带修订痕迹的 DOCX 复制到工作区 合同审查验收_2026-12-21_带修订痕迹/ 供用户查看（不是最终验收件）。

## 五、下一轮接手顺序（建议）

1. 三项已修并重跑；下一轮先做用户/律师复核：查看 `MODULE4_THREE_GAPS_REPORT_2026-12-21.md` 逐份披露与两份独立审查清单，确认“法定后果”引用和未审边界是否还需扩展。
2. 争取 MAT-02/04：真实/脱敏复杂合同与 Word/WPS 桌面逐项接受/拒绝、目视、保存打印；结果入 `docs/acceptance/`。在此之前不能称完整验收。
3. 等用户拍板：入口位置（当前隐藏）、D-D3 是否允许 append-only、excessive_exemption 误报、自动判型 4/6。
4. 如继续扩展：按方法论补租赁/建工/服务/劳动/股权/担保的类型专属检查点；把“义务→违约→救济”逐项对应从待人工推进到可控自动提示，但不得伪称已核实法律适用。
5. 不可做：push / 合并 main / 动 tag / 重启 3090 / 改动远端；删除待用户二次确认；不能宣称 Word/WPS 验收通过。

## 六、关键文件

- 交接：docs/handover/HANDOVER_M4_2026-12-21.md（§七清洁版加固、§八真实样本实跑、15:40 入口隐藏、§九 16:29 反馈）
- 版本说明：本文件
- 证据：docs/acceptance/2026-12-21/MODULE4_REAL_SAMPLES_REPORT.md、MODULE4_REAL_SAMPLES_REVIEW_BASIS.md、module4-real-samples-ui-report.json、module4-real-samples-manifest.json、module4-real-samples-entry-hidden-check.json、module4-real-samples-ui/*.png
- 待删清单：docs/acceptance/2026-12-21/MODULE4_REAL_SAMPLES_CLEANUP.md
- 走查脚本：`scripts/acceptance/ui-contract-real-samples.mjs`（已按当前隐藏入口改为首页提示/计数=0/隐藏直链；新增独立审查与锚点审计）
- 本轮证据：docs/acceptance/2026-12-21/MODULE4_THREE_GAPS_REPORT_2026-12-21.md、module4-three-gaps-ui-report.json、module4-three-gaps-manifest.json、module4-three-gaps-ui/*.png
- 工作区交接：新对话交接_2026-12-20.md 第 20 节及 16:29 反馈补记（如已写）

## 七、方法论检索（2026-12-21 17:23）

- 按用户要求检索并汇总：docs/architecture/CONTRACT_REVIEW_METHODOLOGY_2026-12-21.md（全国律协操作指引、民法典/合同编通则/买卖合同/民间借贷/建工/房屋租赁司法解释、劳动合同法、内控16号指引、实务五标准与合同审核七步曲等，含来源 URL）。
- 该纪要已作为本轮三项返工（包括“行为、后果同时考虑约定与法定”）的方法依据；详见 §八。

## 八、三项阻断缺口返工（2026-12-21 17:xx）

- **权利义务**：`scripts/clause_reviews.py` 新增 `rights_obligations`，每次输出 6 个检查点（定位、双方齐备、对等、可履行、对应责任、法定后果），带状态/证据位置与引文/标准/建议/是否写回。S1 第四条权利义务已有单独结论，不再只碰巧命中免责句；L1/L2 检出明显单向，L3 检出数量失衡；S2/S3 未单列。
- **违约责任可操作性**：新增 `breach_operability`，8 个检查点（违约情形/责任主体/责任方式/金额公式/起算日/上限/催告解除举证/法定后果）+ 违约情形索引；空白金额标缺口、附属条款比例标待人工；S1—S3 按缺项披露，L2 检出 10% 仅部分情形；L1/L3 集中条款逐项已检得，只保留上限低提示。法律后果同时列明：未约定不当然等于无责任，法定违约责任/解除/违约金调整候选依据均标待核验。
- **追加锚点**：append edit 带 `anchor`，写回在签名/日期/“以下为签约”/“以上为标准条款…以下附属条款”前插入；S3 正文+签名同段先拆再写，替换不丢；篡改锚点拒绝；回读期望按写后文档计算。
- **报告**：新增“审查范围与未审项”“独立审查项（必查）”；五级文本筛查分级（重大橙/提示黄/待人工灰；未自动给出阻断红），每个发现注明不可自动写回。`review_scope.not_reviewed` 明示主体/授权、背景/实际履行、未提交附件、Word/WPS 等。
- **验证与新证据**：`pnpm build` exit 0；`pnpm test:all` exit 0（635/124/4/141+1/module7 PASS）；技能定向 45/45（新审查 7、写回 26、WPS 12）；`test_rules` 33/34（1 既有路径断言）。隔离库 3222 新跑 6 份：`ui-contract-real-samples.mjs` 72/72、console/pageerror=0；6/6 succeeded/转正；6/6 两项清单与 `legal_consequence` 齐；6/6 成功追加均在签名/附件说明前。报告见 `docs/acceptance/2026-12-21/MODULE4_THREE_GAPS_REPORT_2026-12-21.md`，证据 `module4-three-gaps-ui-report.json`、`module4-three-gaps-manifest.json`、`module4-three-gaps-ui/`（14 张）。
- **仍未闭**：Word/WPS 桌面（MAT-02/04）、真实已签合同、法律适用/公平性/举证需律师核验、D-D3 append-only 422、excessive_exemption 误报、4/6 判型其他协议、34 项 skipped、6 份转存件本无表格/页眉页脚、清理待确认。入口仍隐藏；无推送/合并/tag/3090 重启。

## 九、补充检索：合同条款范本与写法（2026-12-21 22:xx）

- 按用户要求检索公开范本/方法，形成 `docs/architecture/CONTRACT_CLAUSE_WRITING_REFERENCE_2026-12-21.md`：官方范本（总局 2025 买卖/租赁、京津冀 2024 委托、人民银行借款合同公式）、法院白皮书对主观验收标准与举证问题的批评、最高法合同编通则解释第63—65条、全国律协指引。
- 提炼：主要义务卡（谁/做什么/触发/时间/地点方式/标准/证明/后果/对应权利）+ 合同骨架（交付验收、付款、违约公式与起止/上限、送达）+ 8 问自测 + 模块4下一轮扩展方向。
- 仅研究文档，不改代码、评分或写回；下一轮若要落地需另行测试和验收。

## 十、S1 合成参数 6 项写回测试（2026-12-21 23:xx）

- 用户明确原合同价款/规格/数量/主体/日期等空白属于测试场景。新增 `scripts/acceptance/m4_test_fill_s1.py`，用合成测试数据（TEST 卖家/买家、TEST-MODEL-01、12,000 元、2026-12-22、日0.05%/上限10%、保密3年等）生成测试填充稿与已核对计划；原公开样本 SHA 不变。
- S1 原 `skipped=6` 的 6 项全部落地：3 条替换（breach_vague、unlimited_liability、payment_vague）+3 条追加（confidentiality_missing、duration_missing、assignment_restriction），叠加原 excessive_exemption 1 条替换及 A1/A3/A4/A5 4 条追加，最终测试输出 `applied=4 / appended=7 / skipped=0`，修订版 w:ins=11/w:del=4/批注=11，清洁版无修订无批注无待填空格，文本一致且所有追加在签名前。
- 两处口径：assignment 原规则是“转让物品→合同权利义务转让”的误报，测试不覆盖买卖句，只另加转让限制；duration 填入日期后被旧规则漏报，测试脚本显式恢复并记录，提示后续应修规则而非当已满足。
- 证据：`docs/acceptance/2026-12-21/S1_TEST_FILL_REPORT_2026-12-21.md`、`docs/acceptance/2026-12-21/s1-test-fill/`。仅本地技能/写回测试，无生产 UI 参数流程；未做 Word/WPS桌面、未推送/合并/tag/重启3090、未删临时目录。

## 十一、LLM 主审主链路（2026-12-22，替代原规则主审的 WIP）

- 用户指出原模块 4 过于机械化；产品原链路确实仅调用规则脚本、无模型。本轮重构为：**LLM 按技能五阶段协议自主完成读懂交易→实质审查→法律分析（约定+法定候选）→起草修订/追问→自我复核；Skill 只做 DOCX 解析、逐字/唯一/完整句段/指纹校验、计划冲突/锚点、真实修订与清洁版写回/回读、报告溯源**。详见 [CONTRACT_REVIEW_LLM_SKILL_DIVISION_2026-12-22.md](../architecture/CONTRACT_REVIEW_LLM_SKILL_DIVISION_2026-12-22.md) 与 [HANDOVER_M4_2026-12-21.md](HANDOVER_M4_2026-12-21.md) §十四。
- 新文件：技能 `references/llm_review_protocol.md`、`scripts/llm_review.py`、`scripts/llm_report_writer.py`、`tests/test_llm_review.py`；服务端 `modules/contractReview/llmReviewer.ts`、`tests/contractReviewLlm.test.ts`。改动：技能 `SKILL.md/CHANGELOG/_meta/registry/revision_contract/report_writer/docx_redliner`；服务 `contractReviewService.ts/routes/contractReview.ts` 与旧测试显式 `rules`；共享类型、Web API/视图/首页提示。
- 新口径：默认 `reviewEngine='llm'`；模型不可用 503 且不创建临时项目、不退回规则。模型结构化输出必须通过工具校验；错误反馈模型最多 3 次尝试，不静默 skipped；三次失败 422 并登记失败。仅通过校验的 replace/append 写回；replace 需真实 w:del/w:ins/批注，append-only 需 w:ins/批注而不强迫 w:del；advice_only/no_change/无修订是有效结论，只交底稿不伪造 DOCX。规则引擎仅显式 `rules` 兼容/辅助，界面和记录标注非主审。
- 验证：`pnpm build` exit 0；`pnpm test:all` 服务端 **642/642**、Web **124/124**、MCP **4/4**、Python **141/141**、执行计算 **1/1**、module7 **PASS**；技能定向 **56/56**（llm 11+clause 7+docx 26+wps 12），`skill_selftest` errors=0；`test_rules` 33/34（既有 macOS 路径断言）。模型调用均为桩，真实模型质量、真实 Chrome 走查、Word/WPS 桌面、真实合同/律师复核均未做；旧 72/72、55/55 等规则路径验收数字不适用于 LLM 主审。
- 仍为 WIP：未 push、未合并 main、未打 tag、未重启 3090、未删除临时目录；入口保持隐藏。下一步用真实模型在隔离环境实跑并评估输出/拒绝率/延迟，再更新浏览器验收脚本与证据。

## 十二、方法论手册整合与结构/一致性门禁（2026-12-22 01:xx）

- 用户要求加载工作区《合同审查_思维体系方法与实施路径.md》融入技能。新增 `references/review_methodology.md` 并随协议注入主审 system 提示；协议升至 `llm-review/1.1`。方法论字段：八轴定性、四模块/履约链/时间金额文件链、发现 priority/module/issue_nature/opinion_type/lenses/主与关联引文/约定+法定后果/options A-B-C、self_review 三视角+一致性、recommended_next_step。
- 防过度自由化门禁新增：结构必填、红色 legality 候选依据、红/橙至少两档方案、红/橙不得 no_change、红色仅 fix_before_signing、橙色无红不得 sign_as_is、related_quotes 逐字唯一仅作证据；错误反馈模型（最多 3 次），不通过不写回。脚本仍只验证结构与文档，不评价法律结论正确性；LLM 仍负责所有实质判断、`advice_only` 追问与不编造事实。
- 报告/UI 更新；技能测试 `test_llm_review` 14/14，整组 59/59；`pnpm build` exit 0、`pnpm test:all` exit 0（642/124/4/141+1/module7 PASS）。模型全为测试桩，未做真实模型/浏览器/桌面/真实合同验收；详见 [HANDOVER_M4 §十五](HANDOVER_M4_2026-12-21.md) 与 [职责边界 §八](../architecture/CONTRACT_REVIEW_LLM_SKILL_DIVISION_2026-12-22.md)。

## 十三、内部审查报告与合同修订文本通道分离（2026-12-22 07:xx）

- 用户指出方法论多为内部分析报告，不能写进合同修订稿。协议升至 `llm-review/1.2`：交易目的/模式推断、八轴、四模块、履约链、推理、风险分级、约定/法定后果、候选依据、A/B/C、复核、追问、假设、未审、下一步、修订理由只存内部审查底稿（报告/界面/内部 JSON，不进入 DOCX）；只有 `edits[].revised` 的规范条款正文进入 DOCX 修订版/清洁版。A/B/C 的 fallback/bottom_line 只是内部备选，不自动写进合同；推断目的不得写成鉴于条款；仅提示/需谈判事项 advice_only 不生成修订文本。
- `llm_review.py` 新增 `_contract_text_leaks` 门禁：拦截 revised 中报告标签/Markdown/finding 编号/风险分级/待核验/方法论字段标签/评述式论证并反馈模型修正；内部字段保留分析不受限；有合法条款防误杀测试。`docx_redliner` LLM 批注最小化为定位/来源/待律师核验提示（不再把建议、法条、分级、A-B-C 写进合同文件）；`llm_report_writer` 标题/各节明示内部分析不写入合同正文，仅第五部分条款文本进入 DOCX；Web 下载链接/说明同步。
- 验证：技能整组 **61/61 OK**（`test_llm_review` 16，新增串层拒绝/合法条款防误杀，DOCX XML 断言修订版/清洁版正文与批注无内部分析）；Node 7/7 增同类断言；`pnpm build` exit 0、`pnpm test:all` exit 0（642/124/4/141+1/module7 PASS）。仍全为模型桩；门禁只防明显串层，语义合规依赖协议+律师；未做真实模型/桌面/真实合同验收。详见 [职责边界 §九](../architecture/CONTRACT_REVIEW_LLM_SKILL_DIVISION_2026-12-22.md)、[HANDOVER_M4 §十六](HANDOVER_M4_2026-12-21.md)。
