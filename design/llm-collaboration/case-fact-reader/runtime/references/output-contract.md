# 数据与输出契约

当前目标契约为 `fact-chronology-2.0`，详细字段以 `schemas/fact-chronology-v2.schema.json` 为准。`fact-chronology-1.0` 仅用于旧案件只读及迁移。所有正式实体携带 `contract_version`，未知字段、非法类型、非法枚举及缺少必填字段均拒绝。

## 一、编号与身份

- 批次内：M001、B000001、I000001、Q000001、P0001、F000001、R000001、T000001。
- 全案人物：CP000001；全案修订：c000001；批次修订：r000001。
- 案件范围稳定键：`case_id:batch_id:local_id`。
- B 仅为阅读分块，不是人物、事实或覆盖身份边界。
- 完全相同导入返回原回执且 `noop=true`，不改变正式文件。
- `entity_bindings.jsonl` 保存任务、来源摘要、草稿摘要、局部 ref 与正式 Q／P／F／R／I 的绑定。
- `import_receipts.jsonl` 保存幂等键、事务 ID、新增／复用／撤回数量及输入摘要。
- 同一命题纠错保留 F ID 并追加 revision_log；不同命题使用新 F；人物合并／拆分保留映射历史。
- 重新分块后，同一原文在新块中唯一定位时保留 Q／F ID，更新定位及载体摘要。

## 二、Q：原文摘录

```yaml
contract_version: fact-chronology-2.0
excerpt_id: Q000001
material_id: M001
block_ids: [B000001]
locator: 第2页第3条／工作表1!B12／第18行
literal_text: 逐字原文
carrier_digest: 有效文本摘要
verification_status: text_read | original_checked | unresolved
verification_ref: 核读记录路径或空值
fact_ids: []
```

保留否定、条件、例外及上下文，不拼接成原文没有的连续语句。`original_checked` 必须有与原件摘要、定位页及所需字段匹配的核读记录；错页或存在未解决字段时拒绝。

## 三、P：人物

```yaml
contract_version: fact-chronology-2.0
person_id: P0001
display_name: 材料可支持的显示名称
person_type: natural | organization | unknown
identity_namespace: natural_person | organization | account | unknown
person_type: natural | organization | account | unknown
name_variants:  # 条目为 {value, variant_kind, source_excerpt_ids}
  - value: 王总
    source_excerpt_ids: [Q000001]
roles:
  - value: 合同载明的出租人
    source_excerpt_ids: [Q000002]
identity_status: active | candidate | unresolved | retracted
identity_basis: []
confirmed_by: null
confirmed_at: null
pending: []
revision_log: []
```

跨块复用时草稿填写 `reuse_person_id` 和 `identity_basis`。同名不同主体、账号与本人关系不明及身份不明者保持独立。显示名称归集只用于阅读，不改变正式身份。

姓名与账号显示名规则：

- 自然人姓名、公司名出现用字差异（如“张甲一/张甲乙”“李乙一/李乙二”）时按原文保留并标待核，高风险姓名回原件局部放大核验，不自动合并。
- 发票开票人、收据经手人、经办人等材料载明姓名按人物规则登记独立 P，或在覆盖／角色中写明不登记边界，不得遗漏。
- 账号人物与实际使用人分离；身份不明保持 `identity_status=unresolved`。账号显示名使用账号维度可区分名称，不得把另一人物／账号名称作为描述前缀混用（例如不得写成“某账号聊天右侧微信账号使用人”）。

## 四、F：原子事实

```yaml
contract_version: fact-chronology-2.0
fact_id: F000001
statement: 中性事实表述
person_ids: [P0001]
block_ids: [B000001]
time_text: 2025年6月5日／合同签订后／时间待核
sort_time: 2025-06-05T00:00:00+08:00 | null
sort_time_end: null
time_precision: exact | month | range | relative | unknown
time_role: occurrence | document_date | effective | deadline | recorded_at | unknown
presentation: timeline | person_context | retained_not_displayed
presentation_reason: 不进入大事记时填写
event_group: 可选；仅同一展示事件的归组键
action: 可选
object: 可选
amount: 可选
quantity: 可选
attribution:
  kind: person_statement | account_statement | material_record | third_party_record | transaction_record | court_finding
  actor_person_ids: [P0001]
  account_label: 可选
  source_excerpt_ids: [Q000001]
evidence_form: documentary | electronic_data | audio_visual | party_statement | witness_testimony | expert_opinion | inspection_record | physical | other | unknown
content_nature: unilateral_assertion | bilateral_record | third_party_record | transaction_record | contractual_terms | court_finding | analyst_inference | other
proof_scope: document_formed | statement_made | content_recorded | event_recorded | bilateral_confirmation_appearance | court_found | underlying_fact_pending
source_excerpt_ids: [Q000001]
material_ids: [M001]
reading_status: text_read | original_checked | unresolved
dispute_status: uncontested_record | contested | corroborated | unknown
lifecycle_status: active | retracted
revision_log: []
```

金额和数量使用对象：`amount: {value: 十进制字符串, currency: CNY|..., unit: ...}`、`quantity: {value: 十进制字符串, unit: ...}`；`value` 禁止二进制浮点。`analyst_inference` 不进入大事记。

证据事实字段补充：`direct_content`（材料直接载明/显示的内容）、`cannot_infer`（不能当然推出的事项，如借条不当然证明交付、取现不当然证明交付、回单/卡片不当然证明到账或还款性质）、`identifiers: [{kind, value, raw_text}]`（`kind` 为 receipt_number/invoice_number/voucher_number/document_number/account_number/social_credit_code/other；`value` 为规范化裸值且必须命中原文；`raw_text` 保留原文片段）。`object` 只作描述性自由文本，不承担精确编号校验；不得把“收据编号NO 5265845”整串写入 `identifiers.value`。

时间字段：`time_precision` 枚举 exact/month/range/relative/unknown；`time_role` 枚举 occurrence/document_date/effective/deadline/recorded_at/unknown。聊天/通信时间绑定具体消息锚点，不得用线程首日/导入日/报告生成时间；单条事实承载一个主时间语义，多日期/期间拆分或使用 `range` + `sort_time`/`sort_time_end`，无关日期序列不拼入主 `time_text`；缺年份保持原文且 precision=unknown、sort_time=null；`unknown/relative` 或 `role=unknown` 时 sort_time/sort_time_end 必须为空（range 两端除外且须来自原文）。

生活事实/待证事件与映射（内部工作底稿，不改变两表正文）：
- `life_events`（L…）：`summary`、时间字段、`participant_ids`、`action/object/amount/quantity/place/context`、`claim_status`（alleged/admitted/partially_corroborated/corroborated/contested/inferred/unverified）、`source_refs`、`gaps`、`presentation`（core/background/internal_only）、`revision_log`。
- `event_evidence_links`（EL…）：`event_id`、`fact_id`、`relation`（direct_support/indirect_support/contradicts/context/asserts/insufficient）、`basis`、`inference_basis`（间接支持/推断必填）、`source_excerpt_ids`、`review_status`。
- 正式报告仍只含人物表和案情大事记；生活事实工作底稿写入 `life_facts_workpaper.md`，不得进入两表正文，不增加法律分析/要件涵摄/证据采信/诉讼策略。

结构化归属与关键字段条件必填：

- `verification` 字段级记录支持 `first_read`/`second_read`/`first_method`/`second_method`/`agree`/`evidence_ref`/`ocr_text`/`ocr_confidence` 等；高风险字段双读须记录两种不同核验方法，方法缺失或相同、读数不一致未裁决拒绝确定态；本地离线 OCR 仅辅助，不上传。
- 第三方报告“暂无/企业选择不公示/不公示”纯空栏不作为原子事实提取，按 source_only/out_of_scope 登记；覆盖事项禁止“照片组/多张收据/照片多张”等合并文案，须逐张照片建项。
- `proof_scope=statement_made` 必须有结构化 attribution；`person_statement` 必须有陈述者 P；`account_statement` 必须提供非空 `actor_person_ids` 指向已登记账号人物 P（`person_type=account`，允许 `identity_status=unresolved`），`account_label` 仅作辅助显示，不能替代主体。缺 `actor_person_ids` 的草稿导入拒绝，正式校验报契约 error。关键词不得替代结构化归属。
- 归属类型决策表：`person_statement`=自然人本人陈述（需 actor）；`account_statement`=账号发言（actor 指向 account 人物，不自动升级本人）；`material_record`=材料/页面/卡片展示或内容记录（如微信转账卡片截图、报告页面，通常 `content_recorded`/`document_formed`，不当然证明交易发生/到账）；`transaction_record`=银行/支付平台回单、流水、交易凭证等交易记录（需交易要素，受理成功不等于到账）；`third_party_record`=公示/报告/查询页面；`court_finding`=法院认定并定位裁判文书相应部分。kind 与 `content_nature`/`proof_scope` 不兼容组合为 error。
- 当 `statement` 或原文摘录包含金额时，必须填写 `amount`（含 `currency` 或 `unit`）；包含数量时填写 `quantity`（含 `unit`）；包含显式日期时按 `time_text/sort_time/time_precision/time_role` 规范填写，无日期或相对日期不虚构绝对时间；包含单据编号／账号等关键标识时填写结构化 `identifiers`（旧数据可兼容裸值 `object`，但带描述前缀的 object 不再替代精确 identifier）。
- 草稿导入发现上述关键字段缺失为 error 并定位到事实与问题；既有修订校验以 `partial_condition` 警告披露，不追溯改写旧封存；标识符值不命中原文、时间/状态/归属组合冲突等新增不变量为 error。
- 金额小写与中文大写（以及结构化 `amount` 与原文金额）必须交叉核验；不一致时不得猜改，须修复或标 `dispute_status=contested`／`reading_status=unresolved`／`proof_scope=underlying_fact_pending`；未标待核的冲突草稿导入拒绝、既有修订正式校验报 error；仅结构化关键字段缺失在既有修订校验中按 `partial_condition` 警告披露。
- 状态与证明范围：`expected_status`/材料形态为 `pending_verification`、`unreadable`、`reading_status=unresolved` 或手写/照片未核读的事项仅允许 `proof_scope=underlying_fact_pending`（`duplicate` 继承来源状态）；待核事项的事实须为 `reading_status=unresolved` 且 `proof_scope=underlying_fact_pending`，不得以 `content_recorded`/`document_formed` 放行。
- Schema 对 `amount` 要求十进制字符串 `value` 且至少提供 `currency` 或 `unit`，对 `quantity` 要求 `value` 与 `unit`；未知字段拒绝，`null` 表示不适用。
- 手写收据、表格、协议书看不清时保留 `pending_verification` 与可辨认编号／类型，不编造金额、日期；独立流程已提取的手写金额在原件视觉复核前只作待核／候选，不得直接作为确定性展示或基准正确值。覆盖事项使用 `source_form`（printed/handwritten/photograph/screenshot/mixed/unknown）记录材料形态；手写/照片事项标 `extracted` 必须有关联字段级核验记录，整页 checked 不足。
- 草稿模板默认待核，不默认 `original_checked`/`extracted`；可用 `stage_runner.py draft-template --revision ... --task ... --output ...` 生成骨架，用 `draft-preflight --revision ... --draft ...` 只读预检（与导入同门禁，不写正式文件）。

## 五、R：关系

```yaml
contract_version: fact-chronology-2.0
relation_id: R000001
relation_type: supports | contradicts | duplicates | sequence
from_type: material | fact | event | person
from_id: F000001
to_type: fact
to_id: F000002
basis: 来源和理由
source_excerpt_ids: [Q000001]
review_status: candidate | confirmed | rejected
confirmed_by: null
confirmed_at: null
```

草稿关系可以引用本任务局部 F，也可引用同批既有正式 F。冲突两端均保留。只有 confirmed 的 duplicates 可合并展示，全部来源仍须显示。相同原件哈希、相同金额、相同日期或相同措辞只生成候选，不自动 confirmed。

单据重复规则：

- 同编号且同照片 = `duplicate` + confirmed `duplicates` 关系；同编号不同照片 = candidate 待正式复核确认。
- 批次内关系候选通过正式命令确认或拒绝，不要求也不得手工编辑正式 JSON：
  `python scripts/stage_runner.py review-relation --case-root "<案件目录>" --batch "<批次目录名>" --revision r000001 --relation R000001 --decision confirmed|rejected --reviewer "<复核人>" --basis "<依据>"`。
- `review-relation` 在批次锁内事务写入 `relations.jsonl`，并删除 `content_review.json`、`chronology.json`、候选报告及陈旧的 `validation.json`/`run_summary.json`，将 `manifest.json` 的复核状态重置为 pending（故须重新渲染、复核）；`confirmed_by`/`confirmed_at` 兼容字段记录最终复核人与时间（含 rejected 决定）。
- 同编号跨页／跨块事实在校验中提示重复候选；确认前保持候选，不合并展示。

## 六、覆盖事项与覆盖账

每个 B 的语义草稿必须先填写 `coverage.items`：

```yaml
coverage:
  status: extracted
  reason_code: semantic_reviewed
  reason: 已完成逐块语义审阅
  items:
    - ref: i1
      parent_ref: 可选
      locator: PDF页序 P5／第2张收据
      source_excerpt_refs: [q1]
      status: extracted
      fact_refs: [f1]
      pending_fields: []
      reason_code: semantic_reviewed
      reason: 收据事项已提取
```

程序为每项分配稳定 I，形成：

```yaml
item_id: I000001
parent_item_id: null
material_id: M001
block_ids: [B000001]
locator: PDF页序 P5／第2张收据
source_excerpt_ids: [Q000001]
status: extracted
fact_ids: [F000001]
pending_fields: []
reason_code: semantic_reviewed
reason: 收据事项已提取
```

最小登记粒度：有独立编号的收据／回单／发票逐张登记；重复展示同编号单据单独登记为重复项（仍保留独立事项）；聊天中的独立单据照片逐张登记；禁止用“一组照片／多张收据”抹去可辨认编号或独立事项。提取前形成可归档的事项/编号清单产物；机械闭合检查核对可辨认编号覆盖，语义层负责识别编号与不可辨认原因。事项可带 `source_form` 材料形态；手写/照片等未核读事项默认 `pending_verification`，不得以 `source_only` 掩盖未提取。

`expected_item_count` 等于 items 数量；`resolved_item_count` 由事项状态计算。草稿如同时提供两个人工计数，必须等于派生值。`pending` 阻断发布；`pending_verification`、`unreadable` 和关键字段待核只能发布 partial 并进入待核提示。`extracted` 必须有 F，`duplicate` 必须有已确认重复关系（校验会检查），其他不提取状态必须有理由。

## 七、语义任务与草稿

`semantic_tasks.jsonl` 每项包含稳定 task_id、M／B、定位、来源文本及摘要、覆盖事项、人物复用要求和当前核读状态。模型只填写局部 ref 与语义内容，不提供正式 ID 字段。

根字段仅允许：`task_id`、`excerpts`、`persons`、`facts`、`relations`、`coverage`、`life_events`、`event_evidence_links`。未知字段在导入前报错。原文不命中、引用悬空、来源摘要陈旧、错页核读、覆盖无事项或正式编号伪造均拒绝导入。人物 `name_variants` 可带 `variant_kind`（alias/former_name/nickname/wechat_id/platform_handle/account_display_name/other）与 `source_excerpt_refs`。草稿模板由 `draft-template` 生成（默认待核分支），`draft-preflight` 只读预检复用同一门禁；`review-relation` 与既有幂等规则不变。

一次导入可包含多个任务；实体、覆盖、绑定、影响记录和回执在同一事务中提交。失败时恢复全部文件，进程中断后由 `case_manager.py recover` 恢复。

## 八、对外 Markdown

批次报告：`<批次目录名>-案情大事记.md`。全案报告：`全案案情大事记.md`。生活事实/待证事件工作底稿：修订目录 `life_facts_workpaper.md`（内部产物，不进入两表正文）。报告仍以证据事实为限，保留来源限定语（材料载明/记录显示/账号陈述等），不得直接写成已发生/已交付/已到账/已还款；不得增加法律分析、要件涵摄、证据采信或诉讼策略。

```markdown
# 案件事实整理

## 一、人物表

| 姓名／名称 | 材料载明的身份或案件角色 | 其他称谓／名称变体 | 待核事项 |
|---|---|---|---|

## 二、案情大事记

| 时间 | 人物 | 案件事实 | 来源 |
|---|---|---|---|
```

全案来源增加批次目录名。不得增加法律分析、独立证据目录、金额报告、风险或策略章节。材料异常、未读取内容或 PARTIAL 来源在大事记表前以待核提示披露。`reading_status=unresolved` 的事实来源标明“来源文本／原件待核”。

## 九、批次和全案状态

分轴保存：

- `source_status`：pending、available、partial、unreadable、unsupported、failed。
- `ocr_status`：not_required、pending、running、partial、completed、failed。
- `verification_status`：not_required、pending、partial、checked。
- `semantic_status`：pending、in_progress、complete、partial、blocked。
- `review_status`：pending、passed、failed、stale。
- `revision_status`：prepared、failed、superseded、abandoned、sealed。
- 批次展示状态：open、processing、ready、partial、blocked、failed。
- 全案归并状态：not_merged、merged、stale、excluded。

批次 current 权威位置为 `work/current.json`；`output/current.json` 为镜像。全案 current 权威位置为 `案件汇总/current.json`。blocked 或失败候选不替换上一有效 current。

## 十、逐块复核、缺陷与发布完整性

正式 review 命令必须提供 `--block-results`；批次复核结果覆盖全部 B。每项记录 block_id、检查项和结果。可另以 `--defects` 提供结构化缺陷。

缺陷字段：

```yaml
defect_id: D000001
type: omission | person_merge | attribution | proof_upgrade | time_role | key_field | coverage | legal_boundary | other
severity: error | partial_condition | info
status: open | resolved | reopened
entity_id: B000001
message: 缺陷及处置说明
history: []
```

未解决或重开的 error 阻断复核；partial_condition 必须披露；info 不单独导致 partial。来源、实体、绑定、投影或报告摘要变化后，旧复核不得继续使用。

封存 manifest 的 artifacts 逐项记录 kind、案件相对 path、sha256、status、source_digests、producer_version；publication_digest 与 current 一致。封存历史和原件只读。历史恢复及 v1 迁移创建新修订，记录来源、影响及新的复核要求。
