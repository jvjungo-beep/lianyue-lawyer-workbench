# 正式草稿模板与预检（Spec 1.2.0）

> 模板默认待核，不默认 `original_checked` 或 `extracted`。语义由模型阅读与复核完成；模板/门禁只约束结构、状态、来源和可核验不变量，不替代语义判断。

## 一、生成与预检

```bash
python scripts/stage_runner.py draft-template --revision "<候选修订目录>" --task ST-B000001 --output "<草稿.jsonl>"
python scripts/stage_runner.py draft-preflight --revision "<候选修订目录>" --draft "<草稿.jsonl>"
python scripts/stage_runner.py import-semantic-draft --revision "<候选修订目录>" --draft "<草稿.jsonl>"
```

- `draft-template` 生成单个任务的待核骨架（`coverage.status=pending_verification`、事项 `source_form=unknown`、无确定事实）。
- `draft-preflight` 与正式导入共用同一套校验，只读不写任何正式文件；失败输出错误，不产生回执。
- 模板根字段仅允许：`task_id`、`excerpts`、`persons`、`facts`、`relations`、`coverage`、`life_events`、`event_evidence_links`。

## 二、提取前事项清单产物（流程要求）

在写事实前，对每页/内容块先形成可归档的事项/编号清单（可放在工作区 `work/item-checklists/` 或草稿的 `coverage.items`）：

- 列出每个独立事项/单据：定位、可辨认编号、材料形态 `source_form`、是否可读/是否需原件核验、拟处置状态；
- 聊天内嵌入的每张图片/照片（尤其手写收据、笔记本页面、表格、电表/水表照片、回单/发票截图）须逐张裁剪核读；有可见印刷编号的必须把完整编号转录进 `effective_text.md` 与事项 `locator`/`reason`；
- 每个物理单据/照片单独建立 `coverage.items`；**禁止**在 locator/reason 中使用“照片组／照片多张／多张收据／收据照片多张／手写收据照片多张／一组照片／多张照片／多张手写收据／笔记本照片多张”等合并文案（导入门禁直接拒绝）；无编号时按“第N张收据/照片”逐张建项；
- 手写、照片、低清、遮挡等无法可靠辨认的：保留可辨认编号/类型，默认 `pending_verification` 分支，不编造金额、日期；
- 第三方报告页面仅显示“暂无…信息／企业选择不公示／不公示”且无其他实质内容的空栏，登记为 `source_only`/`out_of_scope` 事项并写结构化理由，**不得**提取为原子事实（纯空栏事实会被导入校验拒绝）；
- 清单产物在提取前保存，供预检、语义复核与独立复核核对。

## 三、证据事实模板（F）

```json
{
  "ref": "f1",
  "statement": "材料载明：手写收据 No.5265845 金额待核。",
  "person_refs": [],
  "source_excerpt_refs": ["q1"],
  "time_text": "2025年2月",
  "sort_time": null,
  "time_precision": "month",
  "time_role": "document_date",
  "presentation": "retained_not_displayed",
  "presentation_reason": "手写收据未完成字段级原件核验，保留待核",
  "evidence_form": "documentary",
  "content_nature": "other",
  "proof_scope": "underlying_fact_pending",
  "reading_status": "unresolved",
  "dispute_status": "unknown",
  "direct_content": "收据载明编号 5265845，金额与日期手写未可靠辨认。",
  "cannot_infer": ["不能凭该收据直接认定款项已交付或已收款"],
  "identifiers": [{"kind": "receipt_number", "value": "5265845", "raw_text": "收据编号NO 5265845"}]
}
```

确定态事实须有字段级核验/双读记录（`verification.json`）：

```json
{
  "fields": [
    {"page": 30, "field": "金额", "status": "source_matched", "first_read": "404372.83", "second_read": "404372.83", "first_method": "visual_crop_2x", "second_method": "local_ocr", "agree": true, "evidence_ref": "crops/p30_amount.png", "ocr_text": "404372.83", "ocr_confidence": 0.99},
    {"page": 30, "field": "编号", "status": "source_matched", "first_read": "44904364010757699775", "second_read": "44904364010757699775", "first_method": "visual_crop_2x", "second_method": "local_ocr", "agree": true, "evidence_ref": "crops/p30_no.png"}
  ],
  "required_fields": ["金额", "日期", "编号"]
}
```

失败情形（必须保持待核或修复，不得猜改）：

- 整页 `checked` 但无字段级记录；
- `first_method`/`second_method` 缺失或相同（同源自证；须记录两种独立方法，如局部放大视觉阅读 + 本地离线 OCR 交叉核验；本地 OCR 不联网/不上传）；
- 二次核读不一致且未标 `unresolved`/未裁决；
- 手写/照片事项无字段级核验记录却标 `extracted`；
- 金额小写与大写不一致未标 `contested`/待核；
- `time_precision=unknown/relative` 或 `time_role=unknown` 却填 `sort_time`；
- 用 `time_text` 拼接无关日期序列、缺年份补年、把报告生成时间当事实时间；
- 把带中文描述前缀的整串写入 `identifiers.value` 或用 `object` 替代精确 identifier。

## 四、人物模板（P）

```json
{
  "ref": "p1",
  "display_name": "示例账号显示名",
  "person_type": "account",
  "identity_namespace": "account",
  "identity_status": "unresolved",
  "name_variants": [
    {"value": "示例账号显示名", "variant_kind": "account_display_name", "source_excerpt_refs": ["q1"]},
    {"value": "wx_example_001", "variant_kind": "wechat_id", "source_excerpt_refs": ["q1"]}
  ],
  "roles": [
    {"value": "聊天右侧发言账号", "source_excerpt_refs": ["q1"]}
  ]
}
```

规则：

- 账号与自然人/组织分开建 P；账号陈述 `actor_person_ids` 指向 `person_type=account`（允许 `identity_status=unresolved`）。
- 显示名、昵称、微信号、明确别名写入 `name_variants` 并带 `variant_kind` + 来源 Q；`roles` 不参与身份匹配。
- 姓名用字差异（忠/思、形近/异体字）按原文分列待核，不自动合并；跨命名空间/跨人物别名碰撞阻断。

## 五、时间、归属、生活事实模板要点

- **时间**：聊天消息取具体消息锚点实际时间，`locator` 记录消息定位；同一事项多条不同时间消息须按消息拆分，不得用首条日期代表整段；`time_role` 按语义决策表选择（文书日期/发生/生效/期限/记录/未知）：行政许可/有效期范围用 `effective` + `range` + 起止值；认缴出资/付款/履行期限用 `deadline`；第三方报告内容无自身事件时间用 `unknown`（不得用报告生成时间冒充 `occurrence`）；账号资料页截图内容无页面时间用 `unknown`（状态栏时钟不代表资料页时间）。范围用 `range` + `sort_time`/`sort_time_end`（起≤止）；缺年份保持 `time_precision=unknown`、`sort_time=null`。
- **归属**：`person_statement`/`account_statement` 必须 actor；微信转账卡片截图等为 `material_record`（不当然证明到账/还款）；银行/支付平台回单流水为 `transaction_record`（受理成功不等于到账）；公示/年报/企查查页面为 `third_party_record`；法院认定为 `court_finding` 并定位。
- **生活事件/映射**：

```json
"life_events": [{
  "ref": "e1",
  "summary": "甲向乙交付借款10万元（待证）",
  "time_text": "时间待核",
  "sort_time": null,
  "time_precision": "unknown",
  "time_role": "unknown",
  "participant_refs": ["p1", "p2"],
  "claim_status": "alleged",
  "source_refs": ["q1"],
  "gaps": ["交付方式、在场人、收款确认待补"],
  "presentation": "internal_only"
}],
"event_evidence_links": [{
  "ref": "el1",
  "event_ref": "e1",
  "fact_ref": "f1",
  "relation": "insufficient",
  "basis": "借条仅载明金额与签名，不能当然证明实际交付",
  "source_excerpt_refs": ["q1"]
}]
```

- 生活事件状态须与映射一致：仅 `asserts`/`alleged` 不得标 `partially_corroborated`/`corroborated`；有 `contradicts` 不得标确定；`corroborated` 需直接支持或多源间接支持；间接支持/推断须写 `inference_basis`；`statement_made`/`account_statement` 不能 `direct_support` 事件发生；`document_formed`/`content_recorded` 不当然支持交付/履行/到账/还款。
- 工作底稿 `life_facts_workpaper.md` 不进入正式两表报告；不输出法律要件事实、法律评价或要件涵摄。
