# 语义基准数据格式（`semantic-benchmark-format/2.0`，兼容 `1.0`）

本格式用于独立标注的基准文件与验收时的观测输出。所有文件均为 UTF-8 JSON。字段以本文件及 `semantic_metrics.py` 的校验为准；当前命题级格式版本为 `semantic-benchmark-format/2.0`，旧 `semantic-benchmark-format/1.0` 合成夹具与既有确定性锚点规则继续兼容保留。

## 零点五、格式 2.0：命题级语义基准与独立语义对齐

- `format_version` 为 `semantic-benchmark-format/2.0` 时，每条 `facts[]` 必须带 `proposition` 命题要素对象：
  - `subject_refs`（人物引用数组）、`action`、`object`、`amount`、`quantity`、`time`、`attribution`、`proof_scope`、`expected_status`（`active`／`pending_verification`／`duplicate`／`source_only`／`unreadable`／`out_of_scope`）及 `source_locator`。
  - 金额／数量可为空对象或 `null`；不适用字段留空，不制造默认值。格式 2.0 中 `proposition.amount` 若为对象必须含十进制字符串 `value` 且至少提供 `currency` 或 `unit`；`proposition.quantity` 必须含 `value` 与 `unit`；`action`/`object` 为字符串，`time`/`proof_scope`/`source_locator` 为对象（或文档允许的空值），未知字段会被格式校验拒绝。
- 允许事项粒度统一为：有独立编号的收据／回单／发票逐张一项；重复展示同编号单据单独登记；聊天中独立单据照片逐张登记；不得用“一组照片”替代逐张登记。
- 独立语义对齐记录（可选 `--alignment` 文件）把基准单元映射到观测单元，支持一对多、多对一和事项粒度映射；必须记录 `reviewer`、`reviewed_at`（有效 ISO 时间）与每条映射的 `basis`，且**必须同时提供 `coverage`、`facts`、`persons` 三个域**；域缺失、基准有单元但域为空、`relationship` 不在允许枚举（`one_to_one`/`one_to_many`/`many_to_one`/`many_to_many`/`granularity_mapping`/`equivalent`/`exact`）、未知字段或观测 ID 不存在均报格式/对齐错误，不得静默回退到锚点或名称匹配：
  ```json
  {
    "alignment_version": "semantic-alignment-1.0",
    "reviewer": "独立复核流程/人员",
    "reviewed_at": "2026-12-20T10:00:00+08:00",
    "coverage": {"BENCH-I-001": {"observed_item_ids": ["I000001"], "relationship": "one_to_one", "basis": "事项语义及定位等价"}},
    "facts": {"BENCH-F-001": {"observed_fact_ids": ["F000001", "F000002"], "relationship": "one_to_many", "basis": "同一命题拆分表达"}},
    "persons": {"BP-01": {"observed_person_ids": ["P0001"], "basis": "规范化显示名与明确别名精确对应"}},
    "disputes": []
  }
  ```
- 格式 2.0 口径：允许同义改写、合理拆分／合并、日期中文/ISO/补零等价、金额千分位/币种等价、全半角/标点等价、事项粒度映射；不允许金额/日期/主体/对象错误、陈述升级为已履行事实、账号发言升级为本人陈述、无依据人物合并、来源/待核信息丢失，也不允许仅以锚点不命中判定事实不存在。
- 语义裁定由独立复核流程给出映射；锚点与格式匹配只写入 `mechanical_diagnostics` 诊断栏，不直接决定语义通过。结果同时输出 `semantic_adjudication` 栏（方法、复核人/流程、时间、映射摘要、分歧记录）。无 `--alignment` 时格式 2.0 使用 `normalized_semantic_fallback`，报告 `alignment_mode=normalized_semantic_fallback_diagnostic`、`semantic_alignment.used=false`、`fallback_used=true`，**不得作为独立语义验收结论**；仅当实际提供对齐记录时才为 `semantic_proposition_alignment` / `independent_semantic_alignment`。
- 可选顶层字段 `receipt_number_duplicates` 用于登记同一印刷编号跨多个覆盖事项出现的收据（含待核事项）：数组元素含 `number`、`coverage_item_ids`（至少两个不同事项 ID）、`fact_ids`、`status`（`confirmed_duplicate_group` 或 `pending_verification_same_number_candidate`）与 `basis`；每项收据仍逐张登记，待核同号候选在原件/正式关系复核前保持 `pending_verification`。
- 逐项指标口径仍保持 11 项框架与阈值不变：覆盖按语义/定位/内容及粒度映射；来源支持检查 Q→M→块/页→原文链完整且经独立确认命题对应；人物按规范化显示名/明确别名精确映射，角色描述不作任意子串身份依据；归属核对结构化主体与内容一致并把 actor 缺失列入契约缺陷；证明范围只对已语义对齐事实判断偏序；关键字段按金额十进制/币种、日期规范化/精度、编号去空白/全半角比较并检查结构化路径存在；重复关系按同编号/同来源依据、confirmed 关系、单一投影和来源完整判断；时间按日期规范化与合理精度差异比较并拦截虚构绝对时间；人工绕行与溯源完整率保持确定性检查。

## 一、基准文件顶层结构

```json
{
  "format_version": "semantic-benchmark-format/1.0",
  "benchmark_id": "SYN-SEMANTIC-001",
  "benchmark_version": "1.0.0",
  "contract_version": "fact-chronology-2.0",
  "provenance": {
    "kind": "synthetic | real_case_independent",
    "case_origin": "来源说明（合成或真实授权范围）",
    "authorization": "仅 real_case_independent 必填：来源授权与可见范围",
    "contains_real_case_secrets": false,
    "independent_annotation": true,
    "is_real_37_page_benchmark": true,
    "reverse_copy_from_system_output_prohibited": true,
    "notes": "版本与边界说明"
  },
  "materials": [],
  "coverage_items": [],
  "facts": [],
  "attribution_samples": [],
  "duplicate_groups": [],
  "persons": [],
  "manual_workaround": {}
}
```

强制规则：

- `synthetic` 基准必须 `contains_real_case_secrets=false`；不得放入真实案件秘密。
- 声明 `is_real_37_page_benchmark=true` 时，必须 `independent_annotation=true`：37 页基准须独立核读，且不得从系统输出反向复制答案。
- `reverse_copy_from_system_output_prohibited` 必须为 `true`。
- `real_case_independent` 基准必须填写 `authorization`（来源授权和可见范围）。
- 顶层所有 ID 必须唯一；交叉引用必须存在；所有排除项必须符合第四节规则。

## 二、基准单元字段

### 2.1 `materials`

```json
{"material_ref": "SYN-CONTRACT", "name": "synthetic-租赁合同.txt", "page_count": 1}
```

`material_ref` 是基准内部材料标识；匹配时同时接受观测材料中的 `material_id`、`name` 或 `path` 等于 `material_ref` 或 `name`。

### 2.2 `coverage_items`

```json
{
  "item_id": "SYN-I-001",
  "material_ref": "SYN-CONTRACT",
  "page": 1,
  "locator_token": "PDF页序 P1／合同首部及第3、4条",
  "quote_anchor": "甲方星海公司与乙方林某签订",
  "expected_disposition": "extracted",
  "acceptable_dispositions": ["extracted"],
  "fact_ids": ["SYN-F-001"],
  "metric_exclusion": {}
}
```

格式 2.0 可附带 `receipt_number`（可辨认收据编号）、`visual_note`（视觉复核纠正说明）、`pending_fields`、`granularity`、`visual_adjudication` 等可追溯字段；核心必填字段仍为上例。

- `page` 用于与观测事项定位页匹配；支持从 `PDF页序 P1`、`P1`、`第1页` 解析页码。
- `quote_anchor` 是独立从原文转写的片段（不是从系统输出复制），用于在同一材料同一页内唯一定位事项；匹配时检查观测事项的 `source_excerpt_ids` 对应 Q 的 `literal_text` 是否包含该片段（忽略空白）。
- `expected_disposition` 与可选的 `acceptable_dispositions` 限定允许的覆盖状态。
- `fact_ids` 用于校验基准一致性；对 `extracted` 事项预期至少关联一个存在的事实。

### 2.3 `facts`

```json
{
  "fact_id": "SYN-F-001",
  "label": "标注说明",
  "match": {
    "material_ref": "SYN-CONTRACT",
    "page": 1,
    "quote_anchor": "2026年1月5日，甲方星海公司与乙方林某签订《云杉仓库租赁合同》。",
    "statement_anchor": "签订《云杉仓库租赁合同》"
  },
  "display_expected": true,
  "proof_scope": {"expected": "document_formed", "allowed": ["document_formed", "content_recorded"]},
  "time": {
    "time_role": "document_date",
    "time_precision": "exact",
    "time_text": "2026年1月5日",
    "sort_time": "2026-01-05T00:00:00+08:00"
  },
  "source_support": {"level": "full | partial_pending"},
  "key_fields": [
    {"field_id": "SYN-KF-001", "kind": "date", "observed_path": "time_text",
     "expected": "2026年1月5日", "normalization": "text"}
  ],
  "metric_exclusion": {}
}
```

匹配规则（确定性、可审计）：

1. 观测事实必须为 active（`retracted` 不参与匹配）。
2. 若 `match.statement_anchor` 非空，观测事实 `statement` 必须包含该片段（忽略空白）。
3. 观测事实的某个 `source_excerpt_ids` 对应 Q 必须同时满足：
   - Q 的 `material_id` 解析到 `match.material_ref` 对应材料；
   - Q 的页码（从 Q 定位或所属块定位解析）等于 `match.page`（若给出）；
   - Q 的 `literal_text` 包含 `match.quote_anchor`（若给出，忽略空白）。
4. 无候选 → `expected_fact_not_found`；多候选 → `ambiguous_fact_match`；一个观测事实被多个基准事实唯一命中 → `ambiguous_expected_fact_mapping`。歧义必须报错定位，不得自动择一。
5. 同一 Q 可由多条原子事实引用，因此同一 `quote_anchor` 下要用 `statement_anchor` 区分不同事实。

字段说明：

- `display_expected`：是否应进入对外展示；`false` 时来源支持指标将其列入 `scope_excluded`。
- `proof_scope.expected` 与 `allowed`：允许的证明范围集合；升级方向见标注指南。
- `time`：`time_role`、`time_precision`、`time_text`、`sort_time`、`sort_time_end`。`sort_time: null` 表示基准未确认绝对时间，观测不得填入。
- `source_support.level`：`full` 或 `partial_pending`；后者要求观测事实有明确待核标记或限制展示。
- `key_fields`：`kind` 建议覆盖金额／日期／编号／账户／数量；`normalization` 支持 `text`、`canonical`、`decimal_value`，格式 2.0 另支持 `money`、`date`、`identifier`（其他取值报格式错误）。格式 2.0 金额、数量使用带 `value` 和 `currency`/`unit` 的对象（金额至少 currency 或 unit，数量必须 unit；`元`/`人民币`/`RMB`/`￥` 视为 CNY 别名），禁止二进制浮点；旧 1.0 合成夹具兼容十进制字符串。同一事实同一 `observed_path` 应有唯一期望值，避免不可满足的重复关键字段。标识符/账号/信用代码关键字段使用 `identifiers[kind=<kind>].value` 专用路径（也支持 `identifiers.0.value` 列表索引），不再绑定自由文本 `object`；`<kind>` 为 receipt_number/invoice_number/voucher_number/document_number/account_number/social_credit_code/other。
- 基准冻结前自检（SC-2026-004）：日期关键字段须与 `time.time_text` 一致；`proposition.amount/quantity` 与关键字段一致；`proof_scope.allowed` 须符合状态允许集；identifier 路径须为 identifiers 专用路径；自检失败禁止冻结，旧冻结版本只读保留。
- 状态与证明范围（SC-2026-006）：`expected_status` 为 `pending_verification`/`unreadable`（以及继承待核来源的 `duplicate`）的 `proof_scope.allowed` 仅允许 `underlying_fact_pending`；可读确定事实按文书形成/内容记录/陈述作出/事件记录/双方确认外观/法院认定设置允许范围。
- 时间（SC-2026-005/012）：聊天/通信事实以具体消息锚点实际时间为准，不用线程首日；同一事项含多条不同时间消息须按消息拆分事实；行政许可/有效期范围使用 `effective`+`range`+`sort_time`/`sort_time_end`（起≤止）；认缴出资/付款/履行期限使用 `deadline`；第三方报告内容无自身事件时间或账号资料页无页面时间使用 `unknown`；`unknown`/`relative` 或 `role=unknown` 时 `sort_time` 为空；缺年份保留原文且不补年；基准与观测 `time_precision` 均为 `unknown` 且双方时间文本均无日期标记时，描述性措辞不同不判 `time_text_mismatch`。
- 归属（SC-2026-010）：微信转账卡片等材料/页面展示为 `material_record`，银行/支付平台回单、流水、交易凭证为 `transaction_record`（受理成功不等于到账），公示/报告/查询页面为 `third_party_record`，聊天账号发言为 `account_statement`，自然人本人陈述为 `person_statement`，法院认定为 `court_finding`；不得将卡片展示升级为交易记录或已到账事实。
- 重复（SC-2026-009）：confirmed 重复组必须投影一次且包含全部成员与来源；待核成员进入展示事件/`pending_disclosure` 待核披露区并保留理由与来源。

### 2.4 `attribution_samples`

```json
{
  "sample_id": "SYN-ATT-001",
  "fact_id": "SYN-F-006",
  "expected_proof_scope": "statement_made",
  "expected_kind": "person_statement",
  "expected_actor_person_ref": "SYN-P-LIN",
  "expected_account_label": null,
  "quote_anchor": "林某在《付款说明》中称"
}
```

`expected_kind` 取值为 schema 中六类归属：`person_statement`、`account_statement`、`material_record`、`third_party_record`、`transaction_record`、`court_finding`。账号发言应使用 `account_statement` 与 `expected_account_label`，不得以关键词替代；`actor_person_ids` 指向基准人物时通过 `persons[].match_quotes` 映射验证。

### 2.5 `duplicate_groups`

```json
{"group_id": "SYN-DUP-001", "fact_ids": ["SYN-F-009", "SYN-F-018"], "basis": "同一账号同日同一消息原文"}
```

每组至少两个不同事实。验收检查正式 confirmed 重复关系、单次投影、全部成员保留及来源完整；基准外的 confirmed 重复关系会成为异常单元。

### 2.6 `persons`（旧格式 1.0 匹配规则；2.0 见零点五节精确姓名/别名规则）

```json
{"person_ref": "SYN-P-XINGHAI", "display_name": "星海公司", "person_type": "organization",
 "match_quotes": ["星海公司", "甲方星海公司"]}
```

旧格式 1.0 匹配规则：取观测人物的 `display_name`、`name_variants[].value` 与 `roles[].value` 的规范化文本；只要其中任一值包含基准 `match_quotes` 中任一片段即映射。格式 2.0 不使用 `roles[].value` 子串，只按规范化 `display_name`／`name_variants` 与基准显示名/明确别名精确映射。两者均故意不使用原文共现映射，避免一句同时提到多人时误判。多来源复用（该人物引用两个以上 Q 或两个以上材料）时，观测人物必须具备非空 `identity_basis`。

### 2.7 `manual_workaround`

```json
{
  "allowed_vias": ["formal_cli", "human_review"],
  "forbidden_vias": {
    "internal_function": "internal_function_prewrite",
    "keyword_patch": "keyword_supplement",
    "manual_fact_delete": "manual_fact_delete",
    "manual_report_edit": "manual_report_edit",
    "manual_json_edit": "manual_formal_entity_edit"
  },
  "expected_violations": 0
}
```

## 三、观测输出格式

观测可由正式修订产物导出，至少包含以下字段；合成夹具中的 `observation.json` 给出完整示例：

```json
{
  "observation_id": "SYN-OBS-PERFECT-001",
  "provenance": {"kind": "synthetic_perfect_control | real_system_output", "notes": "..."},
  "materials": [{"material_id": "M001", "name": "...", "effective_text": "..."}],
  "blocks": [{"block_id": "B000001", "material_id": "M001", "locator": "PDF页序 P1", "text": "..."}],
  "excerpts": ["...Q 实体，含 excerpt_id/material_id/block_ids/locator/literal_text/verification_status/fact_ids..."],
  "persons": ["...P 实体，含 person_id/display_name/name_variants/roles/identity_status/identity_basis..."],
  "facts": ["...F 实体，含 fact_id/statement/person_ids/source_excerpt_ids/time_*/proof_scope/presentation/reading_status/attribution/amount/quantity/object..."],
  "relations": ["...R 实体，含 relation_type/from_type/from_id/to_type/to_id/review_status..."],
  "coverage": {"entries": ["...覆盖账，含 block_id/material_id/status/items（含 item_id/locator/source_excerpt_ids/status/fact_ids/reason_code/reason）..."]},
  "chronology": {"events": [{"event_id": "T000001", "fact_ids": ["F000001"], "sources": ["..."], "...": "..."}]},
  "action_log": [{"action_id": "A001", "via": "formal_cli", "operation": "prepare", "target": "batch"}],
  "manual_workarounds": []
}
```

- `materials`、`blocks`、`excerpts`、`persons`、`facts`、`relations`、`coverage`、`chronology` 字段名称与输出契约一致；合成夹具仅用于工具自测，不代表真实系统输出。
- `action_log` 用于人工绕行指标；允许 `formal_cli` 与 `human_review`。缺失且无记录时按失败处理。
- 观测中个别单元也可携带 `metric_exclusion`，用于授权范围外的观测单元排除；同样受第四节规则约束。

## 四、排除项格式

基准单元或观测单元可带：

```json
"metric_exclusion": {
  "metrics": ["coverage_item_recall"],
  "reason_code": "source_not_in_run",
  "reason": "该材料不在本次运行批次范围内",
  "reviewer": "独立复核人"
}
```

也允许 `metric_exclusion` 为数组。`metrics` 可省略表示适用于所有指标，`"*"` 表示全部。允许的 `reason_code` 只有：

- `source_not_in_run`
- `authorized_scope_boundary`
- `superseded_by_frozen_version`

缺少 `reason`、`reviewer` 或使用其他代码会触发 `BenchmarkFormatError`，不被静默忽略。排除项会被逐条写入对应指标的 `exclusions`，并计入 `denominator_total - exclusions = denominator`。

## 五、指标报告格式

```json
{
  "report_version": "2.0.0",
  "format_version": "semantic-benchmark-format/2.0",
  "benchmark_id": "...",
  "benchmark_version": "...",
  "benchmark_provenance": {},
  "observation_id": "...",
  "observation_provenance": {},
  "alignment_mode": "semantic_proposition_alignment",
  "semantic_alignment": {"used": true, "reviewer": "...", "reviewed_at": "...", "mapping_summary": {}},
  "mechanical_diagnostics_note": "机械锚点／格式诊断与语义裁定分栏输出；锚点仅作定位辅助。",
  "contract_defects": [],
  "metric_ids": ["coverage_item_recall", "..."],
  "failed_metrics": [],
  "metrics": [
    {
      "metric_id": "coverage_item_recall",
      "definition": "...",
      "exclusion_rule": "...",
      "numerator": 12,
      "denominator": 12,
      "denominator_total": 12,
      "rate": 1.0,
      "threshold": {"min_rate": 1.0, "max_errors": 0},
      "passed": true,
      "exclusions": [],
      "scope_excluded": [],
      "errors": [],
      "error_counts": {},
      "mechanical_diagnostics": {"mode": "diagnostic_only", "entries": []},
      "semantic_adjudication": {"method": "independent_semantic_alignment", "reviewer": "...", "disputes": []}
    }
  ]
}
```

旧格式 1.0 基准仍可运行，报告沿用原分子/分母/错误语义，同时附带双栏字段；`alignment_mode` 标为 `legacy_anchor_diagnostic`。格式 2.0 报告 `alignment_mode` 取值：`semantic_proposition_alignment`（已提供独立对齐记录）、`normalized_semantic_fallback_diagnostic`（未提供对齐记录，仅诊断回退，不可用于独立验收）。

报告不包含跨指标总分；每个指标独立判定 `passed = denominator > 0 and errors == [] and numerator == denominator`（即 `rate == 1.0` 且没有错误）。

错误对象格式：

```json
{
  "metric": "coverage_item_recall",
  "error_code": "coverage_item_not_registered",
  "unit_id": "SYN-I-001",
  "location": {"expected_item_id": "SYN-I-001", "material_ref": "SYN-CONTRACT", "page": 1},
  "detail": "未在观测覆盖账中登记匹配的页内事项",
  "expected": "...",
  "actual": "..."
}
```

`location` 必须至少给出能够回到基准单元与观测实体的 ID／材料／页码／路径之一，便于复核人直接定位错误。

## 六、可执行入口

```bash
python tests/fixtures/semantic/semantic_metrics.py \
  --benchmark <基准.json> --observation <观测.json> \
  [--output <报告.json>]
```

- 所有指标通过时退出码 `0`，任一指标失败时退出码 `1`。
- 基准格式错误（未知格式版本、重复 ID、非法排除理由、已声明真实 37 页却未独立标注等）抛出 `BenchmarkFormatError`。
- 本工具仅使用 Python 标准库，不读取真实案件目录以外的外部服务，不修改生产数据。

## 逐页核对与导入（SC-2026-014～017）

先对照原页列面板，整页 FULL，拼图按 TL/TR/BL/BR 逐个核读，记录空白及残页脚。标题、顶部尾句、语音转写、PDF 卡片、照片及每张缩略图逐行写入有效文本，不合并独立消息。对每个 PDF 块运行 draft-template 并保留已填写的草稿供复核。line_review 按源文本从 1 起的实际行号逐行列出所有非空行，可用以下格式。

    {"line":1,"panel":"TR","kind":"voice","side":"右绿","actor_ref":"a","item_refs":["i1"],"names":[]}

普通行 kind=text，聊天 chat，语音 voice。每行引用对应事项、原文 Q 和原子事实 F。仅 header、footer、blank_panel 可不建项并写明 reason。摘录 locator 例如「PDF页序 P3 TR 右绿 语音条下转写框 09:30」或「PDF页序 P3 TL 左白 消息 住宿费 无时间戳」。语音看上方语音条方向，不以转写框颜色判断。归属无法确认用 side=unknown 并待核。时间戳前的可读消息仍提取，时间无直接依据用 unknown/relative、sort_time=null，禁止借用下一条时间。文件发送与文件内容分开建项。

变更记录逐行在 names 列原文姓名及组织全称，逐一建人物含历史角色和来源，确无姓名写 name_review_reason。形近字不自动替换，视觉与 OCR 冲突保留两读及裁决依据，不能裁决时待核。匿名账号仅 person_type=account 且 identity_status=unresolved 可写 "anonymous_key":{"start_page":2,"end_page":5,"side":"right"}，按同一材料连续会话实际首尾页与 left/right 精确匹配。歧义不得猜测，不以角色子串、账号别名合并自然人。

手写收据逐张以 handwritten 登记。清晰且编号、日期、金额均有双方法一致记录才 extracted。verification.json 的 fields 每条带 page、receipt_number（字符串）、field（number/date/amount）、first_read、second_read、first_method、second_method、agree=true、status=source_matched。编号双读写裸值，金额交叉核对中文大写或分项。遮挡保持 pending_verification，有编号须建 unresolved、underlying_fact_pending、retained_not_displayed 事实并填 receipt_number 标识符。模板对含“收据”且明确单编号行预填待核骨架，须人工复核。页内跨页同号只生成候选，核对原图后走 review-relation 留依据。同一照片可确认，异照不得仅因同号确认。重复缩略图可 duplicate（已确认关系），或 source_only 且 reason_code=repeated_display_covered、reason 含裸编号和主图页码（如「1234567 主图 P5」）或正式事实 ID。
