---
name: contract-review
description: 本地合同审查工作流：由 LLM 按技能主审协议读懂交易、实质审查、分析约定与法定后果并起草修订或追问，本地脚本校验引文定位、生成带真实修订痕迹的 Word 副本与清洁版。支持按清单提取脱敏语料。用于合同审查、合同审核、合同风险、条款修改和版本对比；规则筛查只作辅助线索。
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

1. **LLM 主审（默认、第一等能力）**：文本模型按 `references/llm_review_protocol.md` 自主完成——读懂交易 → 实质审查 → 法律分析（约定后果与法定后果） → 起草修订/追问 → 自我复核。**找问题、判断问题、决定怎么改由 LLM 负责**，本技能用协议、结构化输出和追问机制引导它完成，绝不以关键词命中、规则分数或固定清单代替。
2. **确定性工具层（Skill 脚本）**：只负责抽取 DOCX 正文块、校验模型引文/替换目标是否逐字且唯一、是否为完整句段、生成修订计划、写回真实 `w:ins`/`w:del`/批注、生成清洁版、回读并核对原件与产物指纹。它**不评价条款好坏**，只保证“证据定位真实、文档改动可验证”。

旧有 21 类关键词规则仅保留为**辅助线索/离线规则筛查**，明确不属于 LLM 主审结论，报告不得把规则命中数或 skipped 当作审查完成度。

## 任务与必读资源

| 任务 | 必读资源 | 用途 |
|---|---|---|
| 任意合同的 LLM 主审 | `references/llm_review_protocol.md`、`scripts/llm_review.py` | 五阶段主审协议、严格输出 JSON、定位与写回校验 |
| 任意合同 / 规则辅助 | `references/contract_templates.md`、`references/registry.md` | 规则含义、边界、人工核验范围 |
| 全部或部分修改 | `references/standard_clauses.json`、`references/revision_contract.md` | 标准全文及修订计划契约 |
| 法条核验 | `knowledge_base/README.md` | 来源状态、线下核验与更新边界 |
| WPS/Word修订与批注 | `references/wps_compatibility.md` | 显示设置、验证状态与交互验收边界 |
| 部署、能力探测 | `references/runtime.md` | 解释器、依赖与启动方法 |
| 语料提取 | `corpus/INDEX.md` | 纳入清单、数据存放及隐私约束 |

## 产出物资产绑定表

| 产出物 | 策略 | 方法 | 模板/实操 | 规范 | 衔接 |
|---|---|---|---|---|---|
| 审查底稿（LLM 主审） | LLM 阅读全文、实质判断、起草与自我复核；脚本只验证与写回 | `scripts/llm_review.py` | `references/llm_review_protocol.md` | `references/revision_contract.md` | `scripts/llm_review.py`、`scripts/report_writer.py` |
| 审查底稿（仅规则筛查） | 规则命中仅作辅助线索，非审查完成 | `scripts/risk_engine.py` | `references/contract_templates.md` | `references/registry.md` | `scripts/report_writer.py` |
| 修订版与清洁版 | 原件保护、完整句段及原文指纹 | `scripts/llm_review.py`、`scripts/revision_plan.py` | `references/revision_contract.md` | `references/registry.md` | `scripts/docx_redliner.py` |
| 比较报告 | 在原文上计算差异，导出时脱敏 | `scripts/compare.py` | 新增/删除行及条款差异块 | `references/registry.md` | `scripts/file_parser.py` |
| 存量台账 | 通用视角规则筛查，人工确认履行状态 | 规则引擎批量筛查（`scripts/risk_engine.py` 的 batch 模式） | 固定10列CSV | `references/registry.md` | 项目独立输出目录 |
| 项目语料 | 显式清单+固定类别摘要 | `scripts/corpus_refresh.py` | `corpus/INDEX.md` | `references/registry.md` | 技能外项目数据目录 |

## 工作流程（LLM 主审）

1. **确定立场、模式与范围**：沿用用户本次已明确回答；缺失或含糊时再询问。审查立场决定为哪一方识别不利风险与起草修订；默认 `full-fix`。无法指定立场时可用通用并标明。用户给的合同类型只是线索，LLM 必须根据实际权利义务关系判断类型并在 `type_reasoning` 说明，混合类型可如实说明。
2. **读取协议与正文**：先读 `references/llm_review_protocol.md`。脚本通过 `prompt` 把最终可见正文块（`block_id`、原文、位置、是否表格）与指纹交给模型；模型必须通读全部块后再判断，不得先按关键词筛掉条款。
3. **LLM 自主完成五阶段**（详见协议）：
   - **读懂交易**：实际合同类型、法律关系、我方立场、主体、标的、履行结构、条款引用与矛盾；不是按文件名/开头关键词判型。
   - **实质审查**：条款是否齐备、定义是否清楚、条款间是否矛盾；权利义务分配是否明显单向失衡、是否可履行；每项主要义务的“谁—做什么—何时—什么标准—拿什么证明—不履行怎么办”；违约责任是否可操作、是否存在救济真空；交易结构是否自洽及不利条款、缺失条款、谈判风险。
   - **法律分析**：识别争点，同时说明约定后果与可能的法定后果，提出候选法条及适用前提，指出哪些结论取决于缺失事实；所有法条引用都是待律师核验的候选线索，不得写成已核实现行法。未约定不等于没有责任。
   - **起草修订或追问**：针对我方立场写替换句、新增条款、备选方案、谈判要点。事实已知时写具体；依赖未知商务参数（价款、利率、期限、质量等级等）时不得编造或用占位符硬填，应标 `advice_only` 并在 `questions` 中向当事人/律师追问。
   - **自我复核**：输出前逐条回读引文与目标是否是原文逐字完整句段、修订放回全文是否冲突/重复/不可执行、是否有未声明假设，写入 `assumptions`、`not_reviewed`、`overall_conclusion`。
4. **结构化输出**：模型只输出协议规定的 JSON，包括 `contract_understanding`、`findings`（含 `analysis`、`agreed_consequence`、`statutory_analysis`、`legal_basis_candidates`、`recommendation`、`action`）、`edits`、`questions`、`assumptions`、`not_reviewed`、`overall_conclusion`。其中 `action` 只能是 `replace`（替换完整句段）/`append`（新增条款）/`advice_only`（仅提示或谈判建议）/`no_change`（无需修改）。**审查结论可以是无需修改或仅需提示，不得为凑修订数量而改合同。**
5. **工具校验与纠错反馈**：调用 `scripts/llm_review.py` 的 review 子命令并传入模型原始输出文件。工具逐条核对：引文是否逐字来自所给正文块且唯一、替换目标是否完整句段且不在表格/复杂格式中、替换区间是否重叠、修订是否含占位符、action/finding/edit 是否一致、引用关系是否成立。不合格时输出具体错误清单，把错误反馈给 LLM 修正并重新输出（有次数上限）；**不允许静默跳过或退回关键词改写**。
6. **写回与回读**：校验通过后，工具把可执行 `replace` 精确映射到原句区间，把 `append` 统一锚定在正文最后一条实质条款之后、签名/签署日期/“以下为签约”/“以上为标准条款…以下附属条款”之前，生成带真实修订痕迹与批注的修订版；再接受全部修订并去除批注生成清洁版，回读最终可见文本并核对原件未被改动。`advice_only`/`no_change` 不写回；若模型没有提出可执行修订，只交付审查底稿，不伪造修订版。
7. **报告与披露**：底稿由 `scripts/report_writer.py` 渲染，明确区分“模型审查意见（待律师核验）”“工具核验结果（定位/指纹/写回状态）”“未审边界与追问”。最终答复附：审查立场/模式/判型依据、主要发现、需要当事人确认的问题、哪些修订已写回/未写回、产物链接及“仅供参考，重大合同请咨询执业律师”。

### 命令（LLM 主审）

```text
# 1) 由宿主模型调用：生成带主审协议的系统消息与真实正文块（只读）
python scripts/llm_review.py prompt --file 合同.docx --role 乙方 --mode full-fix [--type 用户线索]
# 2) 宿主把模型输出（JSON 文本）写入 draft.json 后校验并写回（新输出路径，不覆盖）
python scripts/llm_review.py review --file 合同.docx --role 乙方 --mode full-fix --draft draft.json --out 新审查底稿.json --emit-docx --reviewer-label "模型/通道标注"
```

作为 Agent 自身直接执行本技能时：你本人就是主审 LLM。读取 `references/llm_review_protocol.md` 与随任务提供的正文块（或先要求宿主/工具按 `prompt` 提供），自主完成五阶段并把成果写入临时 `draft.json`（不写进技能目录），再运行 `review`。不要把 `risk_engine.py` 的输出当作审查结论。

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
