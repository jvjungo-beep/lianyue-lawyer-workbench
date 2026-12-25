# legal-fact-chronology 独立语义基准标注指南

- 指南版本：`2.0.0`（11 项指标口径 v1.1，命题级语义对齐）
- 基准格式版本：`semantic-benchmark-format/2.0`（兼容 `1.0` 合成夹具）
- 对应契约：`fact-chronology-2.0`
- 适用对象：独立语义基准的标注人、复核人、裁决人及验收执行人
- 冻结规则：基准版本冻结后才可运行验收；冻结后不得因系统输出结果修改基准答案。

> 命题级口径要点：每条基准事实须标注 `proposition` 核心语义要素（主体、行为、对象、金额/数量、时间、归属、证明范围、预期状态、来源定位）；独立复核以映射记录（`--alignment`）给出语义裁定及依据，允许同义改写、合理拆分合并、日期/金额/编号格式等价与事项粒度映射；锚点和格式匹配只作机械诊断，不直接决定语义通过。金额错误、日期错误、主体/对象错误、归属升级、无依据人物合并、来源丢失一律拦截。

## 一、独立性与真实性底线

1. 基准标注必须由**未直接生产本轮系统输出**的人员或流程依据原始材料独立完成。37 页真实案件基准须逐页独立核读，不得从系统输出反向复制答案，也不得用系统已生成的报告、人物表、事实列表或 `chronology.json` 反推标注。
2. 标注人只能阅读原始材料、原件核读记录和本指南，不得先看本轮系统输出再“对照修改”基准。运行系统后如发现基准错误，只能按第八节版本流程记录分歧、裁决并升版，同时保留原版本和原因。
3. 每项标注至少记录：材料、页码／子项、页内事项、涉及人物、陈述归属、关键字段、时间角色、证明范围、预期处置、来源原文片段、标注人／复核人／裁决记录。
4. 真实案件基准必须记录来源授权、可见范围和脱敏边界；不得把未授权材料或真实案件秘密提交到仓库。仓库内的 `tests/fixtures/semantic/synthetic-benchmark/` 是纯合成夹具，不含真实案件秘密。
5. 禁止为了让指标通过而删除困难样本、放宽断言、把本应核读的项标成不可读、或在基准冻结后反向复制系统输出。分歧必须保留记录并裁决，不得静默修改。
6. 指标不得只返回总分；每个指标必须独立报告分子、分母、排除规则和可定位错误。37 页基准与第二案件分别报告，不合并为一个总分。

## 二、标注工作流与冻结

### 2.1 准备

- 记录基准版本号、制作人、独立复核人、裁决人、材料清单、页数、授权边界和可见范围。
- 先确认材料是否完整可读；缺页、低清、手写遮挡等必须标注为待核或不可读，并写明具体页／子项，不得猜补。
- 真实 37 页基准与第二案件使用不同 `benchmark_id` 和版本，分开保存和报告。

### 2.2 独立阅读与逐页登记

按原始材料顺序逐页、逐嵌图子项、逐独立沟通事项阅读：

1. 先登记页内事项 `coverage_items`：每张发票、收据、回单、截图、合同条款群或独立沟通事项分别登记，记录材料、页码、子项定位与独立转写的 `quote_anchor`（短原文片段）。
2. 再标注应提取的原子事实 `facts`：每条事实只表达一个可核验命题，并给出材料、页码、原文片段、陈述语句锚点、人物、关键字段、时间角色、证明范围与预期展示。
3. 记录人物身份 `persons`、陈述归属样本 `attribution_samples`、重复组 `duplicate_groups`。
4. 记录每个事项和事实的预期处置；非提取处置必须填写合法理由。未完成原件核读不得写成 `source_only`。
5. 对每个指标分别标注应排除项时，必须使用第三节允许的固定理由代码，并填写理由和复核人。

### 2.3 独立复核与裁决

- 独立复核人不得只复核系统输出，应抽查或全量复核原始材料与标注的一致性。
- 任何对人物身份、重复关系、归属、证明范围、关键字段、时间角色或预期处置的分歧，必须有分歧记录、裁决人和裁决依据。
- 复核完成后填写版本、复核人和冻结记录；冻结后运行验收。

## 三、排除规则

所有指标遵循同一排除规则：

`分母 = 该指标范围内候选单元数 - exclusions`

允许的排除理由代码仅限：

- `source_not_in_run`：该材料／单元不在本次运行批次或案件范围内；
- `authorized_scope_boundary`：该材料／单元位于授权可见范围或脱敏边界之外；
- `superseded_by_frozen_version`：该单元已被经确认的新版本基准正式替代（需保留旧版本和依据）。

排除项必须同时填写 `reason` 与 `reviewer`，并在指标的 `exclusions` 中逐项列出 `unit_id`、理由代码、理由、复核人与位置。以下理由一律无效并导致格式错误：`hard_case`、`system_error`、`metric_failure`、`ambiguous` 或任何未列出的代码。不能以“样本太难”“系统没做出来”“存在歧义”为由排除。

结构性口径排除（例如非对外展示事实不纳入来源支持指标）会在 `scope_excluded` 单列，不属于授权排除，不改变基准单元数量。

## 四、指标定义

以下每项指标均按同一候选单元集独立计算；格式 1.0 单元匹配使用 `BENCHMARK_FORMAT.md` 的传统锚点规则（材料 + 页码 + 原文片段 + 可选陈述锚点／名称值），格式 2.0 则必须由 `--alignment` 独立语义对齐映射完成（锚点只作机械诊断）；提供对齐记录时 `coverage`/`facts`/`persons` 三个域必须齐全，缺域、空域、非法观测 ID 或无效 relationship 均报错，不得静默回退锚点或名称匹配。匹配不到、匹配到多条或一对多歧义时必须报错定位，不得静默选一条。

### 4.1 页内事项登记及处置召回率 (`coverage_item_recall`)

- 单元：基准 `coverage_items` 中的每个页内事项。
- 通过条件：在观测覆盖账中按事项语义/定位/内容对齐（格式 2.0 支持独立复核的粒度映射，一对多／多对一须记录依据），其 `status` 属于基准允许的处置；`extracted` 必须关联存在的事实；`duplicate` 必须关联已确认重复关系；`source_only`、`out_of_scope`、`pending_verification`、`unreadable` 必须填写 `reason_code` 与 `reason`，且 `source_only` 不得以未核读／未提取／质量差为由掩盖遗漏。
- 预期处置由基准 `expected_disposition` 与 `acceptable_dispositions` 共同约束；不能因为系统选择“待核”就自动算作召回，除非基准明确允许该处置。
- 粒度：有独立编号的收据／回单／发票逐张一项；重复展示同编号单据单独登记；聊天中独立单据照片逐张登记；不得用“多张照片”替代逐张登记。
- 错误定位：缺少事项、处置不符、提取无事实、重复无确认关系、缺少理由、`source_only` 掩盖未核读、匹配歧义（未由独立映射消解时）。
- 额外观测事项列入 `diagnostics`，不降低召回分子，但须报告；不再以单一 `quote_anchor` 字面不命中直接判事实不存在。

### 4.2 对外事实来源支持 (`source_support`)

- 单元：基准标记 `display_expected=true` 的事实；`display_expected=false` 的事实列入 `scope_excluded`。
- 通过条件：匹配到观测事实（格式 2.0 支持独立复核确认的一对多／多对一映射）；事实为 active；`source_excerpt_ids` 非空；每个 Q 存在；Q 的 `material_id` 存在；Q 定位非空；Q 原文在引用内容块／材料文本中逐字命中；来源内容经独立语义对应支持命题；事实未被错误标为 `original_checked` 而 Q 未完成原件核读。格式 2.0 不要求与基准 `quote_anchor` 字面相同，锚点只作机械诊断定位辅助。
- 部分支持：基准 `source_support.level=partial_pending` 时，观测事实必须标为待核或限制展示（`reading_status=unresolved`、`proof_scope=underlying_fact_pending` 或 `presentation != timeline`），否则报 `partial_support_not_flagged`。
- 错误定位：基准事实 ID、观测事实 ID、Q、M、材料／页码／锚点、缺失环节。

### 4.3 人物误并 (`person_false_merge`)

- 单元：观测人物表中能映射到至少一个基准身份的正式人物实体。格式 2.0 按规范化显示名和明确别名精确映射（`aliases`／`match_quotes` 视为明确别名），角色描述值不作任意子串身份依据，不得用共现或编辑距离推断；歧义须由独立裁决并记录依据。旧格式 1.0 继续保留原确定性映射规则。
- 通过条件：该观测人物只映射到一个基准身份；若该人物引用了多个不同 Q／材料，必须存在非空 `identity_basis`。
- 错误：`person_false_merge`（一个正式人物合并了多个基准身份）、`merge_without_basis`（多来源复用缺少依据）。
- 无依据合并为 0；同名、同频次、同措辞或同哈希本身不能作为合并依据。
- 错误定位：观测人物 ID、显示名、被合并的基准人物引用。

### 4.4 人物漏并 (`person_missed_merge`)

- 单元：基准 `persons` 中每个真实身份。
- 通过条件：该基准身份恰好映射到一个观测人物实体。
- 错误：`expected_person_missing`（基准人物未出现）、`person_missed_merge`（同一基准人物被拆分为多个观测人物）。
- 基准中已有充分依据且经确认的复用关系必须实现；未被基准确认的姓名相似不作为漏并依据。
- 错误定位：基准人物引用、显示名、观测人物 ID 列表。

### 4.5 陈述归属 (`statement_attribution`)

- 单元：基准 `attribution_samples` 中每个样本（真实 26 条样本尚未提供，见 `GAPS.md`；合成样本不能替代）。
- 通过条件：匹配事实的 `proof_scope` 等于样本期望；存在结构化 `attribution` 对象；`attribution.kind` 等于期望类型；`person_statement` 的 `actor_person_ids` 指向基准陈述者；`account_statement` 必须 `actor_person_ids` 非空指向已登记账号人物 P（允许 unresolved），`account_label` 仅辅助匹配，且不把账号自动升级为本人陈述；内容中的陈述者须与结构化归属一致；归属 `source_excerpt_ids` 非空并指向存在来源（格式 2.0 不要求字面锚点）。格式 2.0 中 `account_statement` 缺 `actor_person_ids` 另记入 `contract_defects` 并报 `attribution_actor_missing`。
- 仅在陈述文本补写“称／显示／载明”等关键词而没有结构化 `attribution` 的，必须失败并定位为 `missing_attribution`；关键词不能替代结构。
- 错误定位：样本 ID、基准事实 ID、观测事实 ID、期望／实际 kind、actor、account_label、来源 Q。

### 4.6 证明范围升级 (`proof_scope_upgrade`)

- 单元：基准 `facts` 中每个事实（格式 2.0 仅对已语义对齐事实判断；事实未对齐列入 `unaligned_units`，不默认识别为证明范围失败）。
- 通过条件：匹配事实的 `proof_scope` 属于基准 `proof_scope.allowed`。基准 `expected_status=pending_verification/unreadable`（或继承待核来源的 `duplicate`）的 `proof_scope.allowed` 仅允许 `underlying_fact_pending`；若基准仍允许 `content_recorded`/`document_formed` 属于基准内部口径冲突，由基准构建自检拦截。
- 升级判定使用本指南的偏序方向，而非数值评分：
  - `underlying_fact_pending` 升级到任何其他范围均为升级；
  - `statement_made` 升级到 `event_recorded`、`bilateral_confirmation_appearance`、`court_found` 为升级；
  - `document_formed`／`content_recorded`／`bilateral_confirmation_appearance` 升级到 `event_recorded` 或 `court_found` 为升级；
  - `event_recorded` 升级到 `court_found` 为升级；
  - `court_found` 不再向上升级。
- 不在允许集合且不属于上述升级的，记为 `proof_scope_mismatch`；两者都使该单元不通过。
- 典型错误：把受理回单的“受理成功”升级为实际到账／事件发生；把第三方查询页面或当事人陈述升级为法院认定；把待核底层事实升级为确定事实。
- 错误定位：基准事实 ID、观测事实 ID、期望允许集合、实际 proof_scope、材料／页码。

### 4.7 关键字段准确率 (`key_field_accuracy`)

- 单元：基准 `facts[].key_fields` 中每个字段条目，覆盖金额、日期、编号、账户及数量等基准已确认字段。
- 字段定义：`field_id`、`kind`、`observed_path`（观测事实 JSON 路径，支持 `identifiers[kind=<kind>].value` 与列表索引 `identifiers.0.value`）、`expected`、`normalization`（`text`、`canonical`、`decimal_value`，格式 2.0 另支持 `money`、`date`、`identifier`）。编号/账号/信用代码关键字段不得再以自由文本 `object` 作为精确校验路径。
- 通过条件：匹配事实存在该路径，按规范化规则与基准值完全一致。格式 2.0：金额按十进制值与币种比较，日期按规范化日期比较，编号按去空白与全半角规范化比较，同时必须检查结构化路径存在（缺失报 `key_field_missing`）。
- 金额、数量以十进制字符串保存，禁止二进制浮点；结构化对象按 `canonical`／`money` 完整比较（含币种／单位）。
- 编号、账户等字段在没有专用字段时使用基准明确记录的 JSON 路径（如 `object`、`attribution.account_label`），不得用模糊语义猜测替代字段值。
- 错误定位：基准事实 ID、观测事实 ID、`field_id`、`kind`、路径、期望值、实际值。

### 4.8 重复关系 (`duplicate_relation`)

- 单元：基准 `duplicate_groups` 中每个重复组，加上观测输出中基准之外的已确认重复关系异常组。
- 通过条件：重复组成员均可匹配到观测事实；成员之间由 `relation_type=duplicates` 且 `review_status=confirmed` 的正式关系连接，并具同编号／同来源依据说明（格式 2.0 缺依据报 `duplicate_relation_without_basis`）；已确认重复关系不得连接基准组之外的额外观测事实（含未映射到基准命题的观测事实，报 `duplicate_group_contaminated` / `unsupported_duplicate_confirmed`）；合并只在大事记中投影一次且事件包含全部成员事实；待核/`retained_not_displayed` 成员进入展示事件（标注待核与理由）或全部待核时进入 `pending_disclosure` 待核披露区并保留组关系与全部来源；每个成员的全部来源 Q／M／定位／原文可追溯，不得产生 `duplicate_source_lost`。
- 同编号且同照片 = `duplicate` + confirmed；同编号不同照片 = candidate 待正式复核；同金额／同日期／同措辞只生成候选，不自动 confirmed。
- 未确认的候选／拒绝关系不能替代 confirmed；相同哈希、相同金额或相同措辞只能生成候选。
- 错误：成员缺失、关系未确认或缺失、组被污染、未投影、重复投影、合并丢成员来源、来源不完整、基准外错误确认重复关系。
- 真实 7 条重复样本尚未提供，见 `GAPS.md`；合成夹具中的重复组仅用于测试工具。
- 错误定位：重复组 ID、基准／观测事实 ID、关系 ID、事件 ID、缺失成员与 Q。

### 4.9 时间角色 (`time_role`)

- 单元：基准 `facts` 中每个事实。
- 通过条件：匹配事实的 `time_role`、`time_precision` 与基准一致；格式 2.0 `time_text` 按全部日期标记序列规范化比较（中文／ISO／补零等价；不得遗漏多日期/范围中的后续日期，也不得给“8月31日”擅自补年份）；当基准与观测 `time_precision` 均为 `unknown` 且双方时间文本均无日期标记时，描述性时间文本措辞不同视为等价，不判 `time_text_mismatch`（其他精度/日期/角色差异仍严格校验）；并允许基准精确到日与系统精确到时刻的合理精度差异；`sort_time`／`sort_time_end` 按统一时区的日期时刻等价规则比较（同一 UTC 时刻跨本地日期边界应等价；基准时间文本含具体时刻时不使用日级通配）；基准未确认绝对时间（`sort_time: null`）时系统不得填入绝对时间（`invented_absolute_time`）。
- 角色口径：`occurrence` 用于事实发生或沟通作出；`document_date` 用于合同／发票／收据等文书落款或开票日期；`effective` 用于生效期间（范围时间可含起止）；`deadline` 用于履行或回复期限；`recorded_at` 用于报告生成／导出／登记记录时间；无法区分用 `unknown`。
- 无日期、缺年份或相对日期不得虚构绝对日期；例如只显示“8月31日”时不得自行补年份，`sort_time` 应保持 `null`。
- 错误定位：基准／观测事实 ID、字段名（`time_role`、`time_precision`、`time_text`、`sort_time`、`sort_time_end`）、期望值、实际值。

### 4.10 人工绕行 (`manual_workaround`)

- 单元：观测操作日志 `action_log` 的每个操作，加上 `manual_workarounds` 中每条绕行记录。
- 允许的操作来源：`formal_cli`、`human_review`（正式复核记录）。
- 禁止并计为绕行的来源／事件：`internal_function`（内部函数预写）、`keyword_patch`（补词）、`manual_fact_delete`（手工删正式 F）、`manual_report_edit`（手工改报告）、`manual_json_edit`（手工改正式实体JSON）。
- 缺少 `action_log` 且无操作可审计时必须失败为 `audit_log_missing`，不得默认通过。
- 内部函数预写、补词、手工删正式 F、手工改报告均须为 0。
- 错误定位：动作／事件 ID、via／kind、操作、目标、定位。

### 4.11 溯源完整率 (`traceability_completeness`)

- 单元：观测大事记事件引用的事实与已确认重复关系成员的并集（即每条展示 F 及合并成员）。
- 通过条件：展示事实存在且 active；不是 `analyst_inference`；`source_excerpt_ids` 非空；每个 Q 存在、M 存在、定位非空、原文在引用块／材料文本中逐字命中；已确认重复关系成员均进入展示，合并不得丢来源。
- 错误：展示事实缺失、非 active 或推论进入展示、缺少来源、Q／M／块悬空、定位缺失、原文不命中、重复合并丢来源、缺少 `chronology.events`。
- 错误定位：观测事实 ID、Q ID、M ID、块 ID、是否展示、是否重复成员。

## 五、证据口径与业务边界

- 只整理人物及案件事实，不标注法律定性、请求权、抗辩、争点、证据采信、诉讼策略或结果预测。
- 分别标注 `evidence_form`、`content_nature`、`proof_scope`；书证不等于客观事实，陈述作出不等于陈述内容真实，受理成功不等于实际到账，第三方页面列示不等于法院认定。
- 矛盾事实均保留并建立 `contradicts`，不得择优删除；撤回、改口保留历史。
- “现有材料未见”不得标注为“从未发生”；未知、未核读、不可读必须保留待核。

## 六、报告与通过判定

- 指标计算器对每个指标独立输出：分子、分母、候选总数、比率、通过阈值、是否通过、排除项、口径排除、错误清单、错误代码计数，以及 `mechanical_diagnostics`（锚点／格式诊断）与 `semantic_adjudication`（语义裁定方法、复核人/流程、映射摘要、分歧记录）双栏。
- 所有指标均要求 `rate == 1.0` 且 `errors == []` 才通过；任何错误、遗漏、未匹配或没有可评估单元都不得视为通过。机械锚点不命中只进入诊断栏，不直接决定语义通过；语义分歧必须由独立复核映射与依据裁决。格式 2.0 未提供对齐记录时报告标为 `normalized_semantic_fallback_diagnostic`（`fallback_used=true`），仅作诊断，不得当作独立语义验收。
- 指标工具不计算、不输出跨指标总分。37 页冻结基准与第二案件分别报告，第二案件另列材料类型、未覆盖场景和存疑项。
- 即使全部指标通过，也只表示本次冻结基准范围内无错误，不等于对所有案件普遍有效，也不等于事实已由法院查明。

## 七、第二案件准备要求

- 第二案件必须使用与 37 页案件不同的材料结构，并单独记录适用范围、材料类型、未覆盖场景、授权边界和存疑项。
- 第二案件目前尚未提供；在提供之前只能准备空白格式与验收流程，不能虚构结果或与 37 页基准合并计算。
- 第二案件按同一指南独立标注、独立复核、独立冻结、单独报告。

## 八、版本变更与分歧处理

- 基准版本格式：`major.minor.patch`；字段或语义不兼容变更升 `major`，新增字段／样本兼容变更升 `minor`，文字澄清升 `patch`。
- 冻结后如发现基准错误：记录问题、原答案、建议答案、依据、复核与裁决记录，生成新版本并保留旧版本；不得原地覆盖后仍沿用旧版本号。
- 任何系统输出与基准不一致，先按本指南核对基准是否确为独立核读结果，不得直接改基准迎合系统。

## 逐页核对与导入（SC-2026-014～017）

先对照原页列面板，整页 FULL，拼图按 TL/TR/BL/BR 逐个核读，记录空白及残页脚。标题、顶部尾句、语音转写、PDF 卡片、照片及每张缩略图逐行写入有效文本，不合并独立消息。对每个 PDF 块运行 draft-template 并保留已填写的草稿供复核。line_review 按源文本从 1 起的实际行号逐行列出所有非空行，可用以下格式。

    {"line":1,"panel":"TR","kind":"voice","side":"右绿","actor_ref":"a","item_refs":["i1"],"names":[]}

普通行 kind=text，聊天 chat，语音 voice。每行引用对应事项、原文 Q 和原子事实 F。仅 header、footer、blank_panel 可不建项并写明 reason。摘录 locator 例如「PDF页序 P3 TR 右绿 语音条下转写框 09:30」或「PDF页序 P3 TL 左白 消息 住宿费 无时间戳」。语音看上方语音条方向，不以转写框颜色判断。归属无法确认用 side=unknown 并待核。时间戳前的可读消息仍提取，时间无直接依据用 unknown/relative、sort_time=null，禁止借用下一条时间。文件发送与文件内容分开建项。

变更记录逐行在 names 列原文姓名及组织全称，逐一建人物含历史角色和来源，确无姓名写 name_review_reason。形近字不自动替换，视觉与 OCR 冲突保留两读及裁决依据，不能裁决时待核。匿名账号仅 person_type=account 且 identity_status=unresolved 可写 "anonymous_key":{"start_page":2,"end_page":5,"side":"right"}，按同一材料连续会话实际首尾页与 left/right 精确匹配。歧义不得猜测，不以角色子串、账号别名合并自然人。

手写收据逐张以 handwritten 登记。清晰且编号、日期、金额均有双方法一致记录才 extracted。verification.json 的 fields 每条带 page、receipt_number（字符串）、field（number/date/amount）、first_read、second_read、first_method、second_method、agree=true、status=source_matched。编号双读写裸值，金额交叉核对中文大写或分项。遮挡保持 pending_verification，有编号须建 unresolved、underlying_fact_pending、retained_not_displayed 事实并填 receipt_number 标识符。模板对含“收据”且明确单编号行预填待核骨架，须人工复核。页内跨页同号只生成候选，核对原图后走 review-relation 留依据。同一照片可确认，异照不得仅因同号确认。重复缩略图可 duplicate（已确认关系），或 source_only 且 reason_code=repeated_display_covered、reason 含裸编号和主图页码（如「1234567 主图 P5」）或正式事实 ID。
