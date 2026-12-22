---
name: contract-review
description: 本地合同审查工作流：由 LLM 按技能主审协议与方法手册（交易目的、四模块、三比对、假设—处置、内五外五质量、三项换位复核）读懂交易、实质审查、分析约定与法定后果、分级给 A/B/C 方案并起草修订或追问；本地脚本引导并校验结构/证据/计划、生成带真实修订痕迹的 Word 副本与清洁版。支持按清单提取脱敏语料。用于合同审查、合同审核、合同风险、条款修改和版本对比；规则筛查只作辅助线索。
version: 3.4.1
agent_created: true
author: 周海沺律师
craft-toolchain: rust+go
craft-source: skill-crafting
metadata:
  os: ["win32"]
---

# 合同审查

本技能分两层，**不得混为一谈**：

1. **LLM 主审（默认、第一等能力）**：文本模型按 `references/llm_review_protocol.md` 与 `references/review_methodology.md` 自主完成——以交易目的为起点读懂交易并画合同地图（四大功能/八轴定性/履约链） → 用三比对（约定—法定、现实—理想、条款—条款）和假设—处置做实质审查与场景推演 → 法律分析与红/橙/黄/蓝风险分级 → 起草修订/A-B-C 方案或追问 → 三种换位自我复核与总体意见。**找问题、判断问题、决定怎么改由 LLM 负责**，本技能用协议、方法手册、结构化输出与反馈门禁引导它完成，绝不以关键词命中、规则分数或固定清单代替。
2. **确定性工具层（Skill 脚本）**：只负责抽取 DOCX 正文块、校验模型输出结构与引文/关联条款/替换目标是否逐字且唯一、是否为完整句段、生成修订计划、写回真实 `w:ins`/`w:del`/批注、生成清洁版、回读并核对原件与产物指纹。它**不评价条款好坏**，只保证“方法结构被认真填写、证据定位真实、文档改动可验证”。

**输出通道分离（强制）**：方法论分析——交易目的/模式推断、八轴、四模块合同地图、履约链、三比对与推理、风险分级、约定/法定后果、候选法条、A/B/C 方案、复核、追问、下一步——是**给律师看的内部审查底稿**，绝不写进合同修订版/清洁版。只有 `edits[].revised` 的条款正文进入 DOCX；`fallback/bottom_line` 只是内部备选，不会自动写进合同。推断的交易目的/商业背景不是合同事实，不得伪装成鉴于条款或标的条款；仅提示/需谈判决策的内容不产生修订文本，放 `advice_only` 与报告。工具会拦截 `revised` 中报告标签/Markdown/风险分级/方案编号等串层内容并反馈。

旧有 21 类关键词规则仅保留为**辅助线索/离线规则筛查**，明确不属于 LLM 主审结论，报告不得把规则命中数或 skipped 当作审查完成度。

## 任务与必读资源

| 任务 | 必读资源 | 用途 |
|---|---|---|
| 任意合同的 LLM 主审 | `references/llm_review_protocol.md`、`references/review_methodology.md`、`scripts/llm_review.py` | 五阶段主审协议 + 方法手册（四模块/三比对/假设处置/三分级与 A-B-C/三种换位）、严格输出 JSON、结构门禁与写回校验 |
| 任意合同 / 规则辅助 | `references/contract_templates.md`、`references/registry.md` | 规则含义、边界、人工核验范围 |
| 全部或部分修改 | `references/standard_clauses.json`、`references/revision_contract.md` | 标准全文及修订计划契约 |
| 法条核验 | `knowledge_base/README.md` | 来源状态、线下核验与更新边界 |
| WPS/Word修订与批注 | `references/wps_compatibility.md` | 显示设置、验证状态与交互验收边界 |
| 部署、能力探测 | `references/runtime.md` | 解释器、依赖与启动方法 |
| 语料提取 | `corpus/INDEX.md` | 纳入清单、数据存放及隐私约束 |

## 产出物资产绑定表

| 产出物 | 策略 | 方法 | 模板/实操 | 规范 | 衔接 |
|---|---|---|---|---|---|
| 审查底稿（LLM 主审） | LLM 阅读全文、方法推演、实质判断、起草与自我复核；脚本只引导结构、验证与写回 | `scripts/llm_review.py` | `references/llm_review_protocol.md`、`references/review_methodology.md` | `references/revision_contract.md` | `scripts/llm_review.py`、`scripts/report_writer.py` |
| 审查底稿（仅规则筛查） | 规则命中仅作辅助线索，非审查完成 | `scripts/risk_engine.py` | `references/contract_templates.md` | `references/registry.md` | `scripts/report_writer.py` |
| 修订版与清洁版 | 原件保护、完整句段及原文指纹 | `scripts/llm_review.py`、`scripts/revision_plan.py` | `references/revision_contract.md` | `references/registry.md` | `scripts/docx_redliner.py` |
| 比较报告 | 在原文上计算差异，导出时脱敏 | `scripts/compare.py` | 新增/删除行及条款差异块 | `references/registry.md` | `scripts/file_parser.py` |
| 存量台账 | 通用视角规则筛查，人工确认履行状态 | 规则引擎批量筛查（`scripts/risk_engine.py` 的 batch 模式） | 固定10列CSV | `references/registry.md` | 项目独立输出目录 |
| 项目语料 | 显式清单+固定类别摘要 | `scripts/corpus_refresh.py` | `corpus/INDEX.md` | `references/registry.md` | 技能外项目数据目录 |

**长合同分段审查（v0.4，情况 C）**：`scripts/long_contract.py` 按真实正文块边界生成 `document_manifest`（不拆块/句，blocks 不重不漏）；`llm_review.py` 新增 `manifest`/`segment-prompt`/`synthesis-prompt`/`segment-validate` 子命令，`review --manifest M` 成功时附 `document_manifest`+`segmentation`。宿主 Node `llmReviewer.ts` 在 `segment_count>1` 时逐段 map（每段最多 3 次分段校验；私有保存 `segments/*.json` + `state.json`）→全局合议→全量 `compile_draft` 校验；报告另按逻辑单元拆 `report_parts/part-XX.json` + `internal_report_manifest.json`（content_sha256/full_report_sha256/block_ids），report-manifest/report-parts API 按需读取。完整 `审查底稿.json` 仍保留；模型单次输出超限的多 part 生成未实现。

**审查尺度自适应（v0.2，llm-review/1.3）**：顶层必须给出 `applicability`（`proposed_scale: concise|standard|deep`、`basis`、`characteristics[]`）；模型只提出，系统用 `scripts/review_scale.py` 的 `resolve_gate_profile(...)` 按「请求最低尺度、DOCX 结构地板、模型建议、产出特征（red/orange→至少 standard）」取最高 `effective_scale`，硬不变量 always 不可关闭（when 条件门禁由动作/产出自动触发，deep 追加 S-DEEP 门禁）。`concise` 允许八轴/四模块/履约链/换位简短但不放松证据、方案、通道与写回底线。生效尺度、`scale_triggers[]`、`gate_profile` 写入底稿；升尺度会反馈模型补全后重验。`CLI prompt/review` 支持 `--scale auto|concise|standard|deep`（默认 auto），`review` 另有 `--accepted-scale` 仅用于升尺度重验轮。

## 工作流程（LLM 主审）

1. **确定立场、模式与范围**：沿用用户本次已明确回答；缺失或含糊时再询问。审查立场决定为哪一方识别不利风险与起草修订；默认 `full-fix`。无法指定立场时可用通用并标明。用户给的合同类型只是线索，LLM 必须根据实际权利义务关系判断类型并在 `type_reasoning` 说明，混合类型可如实说明。没有委托人提供的交易目的、背景、谈判地位、可改幅度时，只能标注推断/未知并通过 `questions`/`assumptions` 披露，不能编造。
2. **读取协议、方法手册与正文**：先读 `references/llm_review_protocol.md` 与 `references/review_methodology.md`。脚本通过 `prompt` 把协议、完整方法手册、最终可见正文块（`block_id`、原文、位置、是否表格）与指纹交给模型；模型必须通读全部块后再判断，不得先按关键词筛掉条款。
3. **LLM 自主完成五阶段**（协议与方法手册详述）：
   - **读懂交易（交易定位与合同地图）**：以交易目的为起点，判实际类型/交易性质及名实是否一致、我方角色与地位；八类轴向定性（典型/非典型/混合、双务/单务、有偿/无偿、一次性/持续性、要式/非要式/实践、格式/非格式、主从/预约本约、通用专用/固定填空）；四模块（交易主体、交易内容、交易方式、问题处理）对应条款与缺口；履约链（步骤—责任方—时间—动作/标准—证据—失败处理）、关键时间轴/金额链/附件与优先顺序/初筛红旗。不是按文件名或开头关键词判型。
   - **实质审查（三比对 + 场景推演）**：约定—法定（四类法源、效力/强制标准/审批、用足授权、引用现行性）、现实—理想（五道闸门：有没有/有没有用/说得清/写得准/实现目的）、条款—条款（术语链、义务—责任链、金额—时间链、文件链）；关键条款七问；假设—处置、反向诉讼六问、履约旅程/失败模式/通知—证据链。区分真实缺陷、谈判空间与履行管理问题；适配交易质量层面（营业/商务/专业/专家），不强行过度复杂化。
   - **法律分析（分级与意见类型）**：每条发现归入 `issue_nature`（legality/imbalance/clarity/structure/evidence/language）与 `opinion_type`（说明/建议/疑问/提醒/警告），按红（阻断）/橙（高）/黄（中）/蓝（低）分级；同时说明约定后果与可能的法定后果、候选法条/标准及适用前提；所有法条都是待律师核验候选线索，未约定不等于没有责任，不编造条号或结论。
   - **起草修订或追问（最低层级介入 + A/B/C）**：优先标点→措辞→语句→结构→交易/法律安排；针对我方立场写完整替换句、新增条款、谈判要点。每条发现给 `options.primary`（A 争取）、`fallback`（B 可谈）、`bottom_line`（C 底线/替代缓释），红/橙至少两档实质方案。事实已知写具体；依赖未知商务参数（价款、利率、期限、质量等级、授权等）不得编造或留占位符，应标 `advice_only` 并在 `questions` 追问。
   - **自我复核与追问（三种换位）**：换成对方、裁判者、履行人员复核，另核对实质/一致性/形式；逐条回读主引文、关联条款引文与替换目标是否逐字完整唯一，修订放回全文是否冲突/重复/不可执行，是否编造事实/法条，写出 `self_review`、`questions`、`assumptions`、`not_reviewed`、`recommended_next_step`、`overall_conclusion`。
4. **结构化输出**：模型只输出协议规定的 JSON。`contract_understanding` 除类型/立场/当事人/标的外必须含 `transaction_purpose`、`review_purpose`、`quality_profile`、`depth_reasoning`、八轴 `classification`、四模块 `four_functions`、履约链 `performance_chain`、时间/金额/文件/引用/红旗；`findings` 必须含 `priority`、`module`、`issue_nature`、`opinion_type`、`lenses`、主/关联证据、`analysis`、`agreed_consequence`、`statutory_analysis`、`legal_basis_candidates`、`recommendation`、`options`、`action`；另含 `edits`、`self_review`、`questions`、`assumptions`、`not_reviewed`、`recommended_next_step`、`overall_conclusion`。`action` 只能是 `replace`（替换完整句段）/`append`（新增条款）/`advice_only`（仅提示或谈判建议）/`no_change`（无需修改，仅限黄/蓝且不得有 edit）。**审查结论可以是无需修改或仅需提示，不得为凑修订数量而改合同。**
5. **工具校验与纠错反馈（防 LLM 过度自由化的门禁）**：调用 `scripts/llm_review.py` 的 review 子命令并传入模型原始输出文件。工具校验：①结构与枚举完整性（八轴/四模块/履约链/三种换位非空、每条发现必填分析/约定后果/法定分析/A 方案等）；②优先级与方案/结论一致性（红/橙至少两档方案、红色合法性须候选依据、红只能 `fix_before_signing`、橙无红不得 `sign_as_is`、红/橙不得 `no_change`）；③证据真实性（主引文/关联条款引文逐字来源且唯一；替换目标完整可编辑句段、不在表格/复杂格式；区间不重叠；无占位符；action/finding/edit 一致）；④只有通过校验的 replace/append/delete 才可写回（delete 只删原句、不填 revised）。不合格输出具体错误清单反馈 LLM 修正重答（最多 3 次）；**不允许静默跳过、退回关键词改写或用清单打勾代替判断**。
6. **写回与回读**：校验通过后，工具**只把 `edits[].revised` 的规范化条款正文**写回：`replace` 精确映射到原句区间，`append` 统一锚定在正文最后一条实质条款之后、签名/签署日期/“以下为签约”/“以上为标准条款…以下附属条款”之前；形成带真实修订痕迹与最小化定位批注的修订版。批注仅标明修订/来源与请律师核验，不复制方法论分析或法条长篇；理由/A-B-C/后果分析留在独立底稿。随后接受全部修订并去除全部批注生成纯合同文本的清洁版，回读最终可见文本并核对原件未被改动。`advice_only`/`no_change` 不写回；若模型没有提出可执行修订，只交付审查底稿，不伪造修订版。
7. **报告与披露**：内部底稿由 `scripts/report_writer.py` 渲染（不进入合同 DOCX），展示八轴/四模块/履约链、每条发现的颜色优先级/模块/性质/意见类型/比对视角/主与关联证据/约定与法定分析/A-B-C 方案、三种换位复核、追问与总体下一步；明确标出各节是内部分析、不写入合同正文，仅“拟写入合同修订版的条款文本”一节进入 DOCX；并区分“模型审查意见（待律师核验）”“工具核验结果（定位/指纹/写回状态）”“未审边界”。最终答复附：审查立场/模式/判型依据、主要发现、需要当事人确认的问题、哪些修订已写回/未写回、产物链接及“仅供参考，重大合同请咨询执业律师”。

### 命令（LLM 主审）

```text
# 1) 由宿主模型调用：生成带主审协议的系统消息与真实正文块（只读）
python scripts/llm_review.py prompt --file 合同.docx --role 乙方 --mode full-fix [--type 用户线索] [--scale auto|concise|standard|deep]
# 2) 宿主把模型输出（JSON 文本）写入 draft.json 后校验并写回（新输出路径，不覆盖）
python scripts/llm_review.py review --file 合同.docx --role 乙方 --mode full-fix --draft draft.json --out 新审查底稿.json --emit-docx --reviewer-label "模型/通道标注" [--scale auto|concise|standard|deep]
```

作为 Agent 自身直接执行本技能时：你本人就是主审 LLM。读取 `references/llm_review_protocol.md` 与 `references/review_methodology.md` 及随任务提供的正文块（或先要求宿主/工具按 `prompt` 提供），自主完成五阶段并把成果写入临时 `draft.json`（不写进技能目录），再运行 `review`。不要把 `risk_engine.py` 的输出、清单勾选数或问题数量当作审查结论/质量。

## 规则筛查（仅辅助/存量，不是本技能主审）

`scripts/risk_engine.py` 的 21 类关键词规则、`scripts/clause_reviews.py` 的文本启发式，只用于可选的离线线索提示或存量台账；它们不调用模型推理，不能理解语义和交易背景，不能称已审查权利义务或违约责任。报告必须显著标注“规则线索（非审查结论）”，不得用其命中数冒充 LLM 审查覆盖或质量。保留命令以兼容旧脚本：

```text
python scripts/risk_engine.py --file 合同.docx --role 乙方 --mode risk-only --format markdown --out 规则线索底稿.md
python scripts/risk_engine.py --batch 项目合同目录 --out 新台账.csv
```

## 修订计划与写回边界（确定性）

- 修订版：带批注及修改痕迹。清洁版：在修订版基础上接受全部修订（最终稿）并去除所有新旧批注，不含 `w:ins`/`w:del` 修订痕迹或批注锚点，不开启修订跟踪。源文件保持不变。
- 写回目标使用正文完整句段的区间及指纹；关键词不充当替换区间。复杂格式、表格内文字、已有修订/批注锚点、域、超链接、文本框等当前不作为自动替换目标；LLM 对这些内容给出 `advice_only` 意见即可，不得强行写回。
- **追加条款必须带锚点**：插入到正文最后一条实质条款之后、签名/签署日期/“以下为签约”/“以上为标准条款…以下附属条款”之前；同一段内嵌签名时先拆分段落再插入。目标或锚点指纹不符、原件变更、区间重叠、含占位符时拒绝执行并反馈给模型修正。
- 人工可直接提交已核对 `--revision-plan`，格式见 `references/revision_contract.md`；模型起草的计划只有通过同一套校验才发布。

## 法律与报告口径

- 法条来源目录见 `knowledge_base/README.md`。本地快照存在不等于条号、现行效力及个案适用已核实；模型输出与工具底稿均将法条列作待核验候选，由执业律师形成最终意见。
- 未约定不等于没有责任：报告同时呈现约定后果与可能的法定后果；不能把法定救济写成已确定结论或等同于约定金额清楚。
- 工具结构校验通过（真实 `w:ins`/`w:del`、批注、回读、清洁版）只证明文档写回与保留机制正确，不证明法律质量、Word/WPS 桌面显示或逐项接受/拒绝已验收。
- 旧规则评分（仅规则筛查模式）高/中/低权重为18/8/3，累计上限100；它是规则筛查指标，不是法律结论或 LLM 主审评分。

## 发布维护

当前目录名 contract-review-3.4.1。版本、场景版本、registry标题、CHANGELOG顶条目和目录同步；历史变更记录保留原版本。LLM 主审为本地工作台补丁新增能力；修改主审协议或校验规则时须同步 `tests/test_llm_review.py` 并如实记录未做真实模型/桌面验证的范围。

```text
python scripts/skill_selftest.py
python -m unittest tests.test_llm_review tests.test_clause_reviews tests.test_docx_redliner tests.test_wps
```

构建发布继续使用 Go stamp/package 与 Rust verify；运行时业务及回归使用 Python。发行前完成备份、功能回归、架构复查、stamp、严格verify及外部skill-guard审计。确定性测试不代替真实模型审查质量、合同适用性或Word/WPS人工审阅。