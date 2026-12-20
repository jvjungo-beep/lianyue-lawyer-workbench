# 数据与输出契约

## 一、编号

- 批次内：M001、B000001、Q000001、P0001、F000001、R000001、T000001。
- 案件范围稳定键：`case_id:batch_id:local_id`。
- ID 只增不改。跨批次归并只保存映射，不重写批次 ID。

## 二、Q：原文摘录

```yaml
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

保留否定、条件、例外及上下文。不得拼接成原文没有的连续语句。`original_checked` 必须有实际核读记录。

## 三、P：人物

```yaml
person_id: P0001
display_name: 材料可支持的显示名称
person_type: natural | organization | unknown
name_variants:
  - value: 王总
    source_excerpt_ids: [Q000001]
roles:
  - value: 合同载明的出租人
    source_excerpt_ids: [Q000002]
identity_status: active | candidate | unresolved | retracted
pending: []
revision_log: []
```

无法归并时分别保留。代理、签收、付款等角色不得由签名或账户自动升级。

## 四、F：原子事实

```yaml
fact_id: F000001
statement: 中性事实表述
person_ids: [P0001]
block_ids: [B000001]
time_text: 2025年6月5日／合同签订后／时间待核
sort_time: 2025-06-05T00:00:00+08:00 | null
time_precision: exact | month | range | relative | unknown
action: 可选
object: 可选
amount: 可选
quantity: 可选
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

`analyst_inference` 不进入正式大事记。`proof_scope=statement_made` 时，statement 必须保留陈述者。法院认定只来自裁判文书“本院查明／认定”部分。主体无法识别时 `person_ids` 可为空数组，报告显示“主体待核”，不得为满足格式虚构占位人物。

## 五、R：关系

```yaml
relation_id: R000001
relation_type: supports | contradicts | duplicates | sequence
from_type: material | fact | event | person
from_id: F000001
to_type: material | fact | event | person
to_id: F000002
basis: 来源和理由
review_status: candidate | confirmed | rejected
```

冲突两端均保留。只有 `confirmed` 的 duplicates 可合并展示，全部来源仍须显示。

## 六、覆盖账

`coverage.json`：

```yaml
entries:
  - block_id: B000001
    material_id: M001
    status: extracted | source_only | duplicate | unreadable | out_of_scope
    fact_ids: [F000001]
    reason: source_only／duplicate／out_of_scope 时必填
counts:
  total: 1
  resolved: 1
```

所有 B 必须有处置结果。`unreadable` 和材料异常会导致 PARTIAL 或 BLOCKED，不得隐藏。

## 七、对外 Markdown

批次报告：`<批次目录名>-案情大事记.md`。全案报告：`全案案情大事记.md`。

```markdown
# 案件事实整理

## 一、人物表

| 姓名／名称 | 材料载明的身份或案件角色 | 其他称谓／名称变体 | 待核事项 |
|---|---|---|---|

## 二、案情大事记

| 时间 | 人物 | 案件事实 | 来源 |
|---|---|---|---|
```

全案来源增加批次目录名。不得增加法律分析、独立证据目录、金额报告、风险或策略章节。材料异常、未读取内容或 PARTIAL 来源在“案情大事记”表前以“待核提示”披露，不另设第三部分；`reading_status=unresolved` 的事实来源须标明“来源文本／原件待核”。

## 八、批次和全案状态

- 批次 `processing_status`：open、processing、ready、partial、blocked、failed。
- 批次 `merge_status`：not_merged、merged、stale、excluded。
- 全案默认纳入 ready／partial 的当前已发布修订，其他批次在 source_batches 中披露。

报告状态不等于事实已经证明或法院认定。


## 九、语义复核与发布完整性

- 候选修订先生成报告和 `chronology.json`，再由实际复核者写入 `content_review.json`。复核记录绑定 Q／P／F／R、覆盖账、来源清单、投影及报告摘要；任何一项变化都必须重新复核。
- 定稿不得自动生成 `passed`。机器校验只检查记录存在、范围、确认语和摘要绑定，不代替语义判断。
- 封存 `manifest.json` 的 `artifacts` 逐项记录 `kind`、案件相对 `path`、`sha256`、`status`、`source_digests`、`producer_version`；`publication_digest` 与 `current.json` 一致。
- 原件、有效文本、原始文本、嵌图、原始 OCR、修正账本和核读记录均纳入来源摘要校验。门禁只读，不得修复或重写历史。
- 对外报告必须与当前结构化实体确定性投影逐字一致，`chronology.json` 必须等于同一投影。任何手工补写均视为失败。
- 没有可展示事实时状态为 `blocked`，不生成新的 `current.json`；已有可用成果保持不变。
- 同一输入的新处理修订继承未受影响实体。`impact.json` 或 `work/invalidation.json` 记录受影响与保留的 Q／P／F／R／T 及重跑阶段；纯渲染和历史恢复均创建新修订。
