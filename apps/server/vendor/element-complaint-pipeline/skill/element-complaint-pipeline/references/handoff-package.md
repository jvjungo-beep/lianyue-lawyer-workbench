# 要素交接包（handoff package）说明

> 机器可读结构见 `handoff-package.schema.json`（`$id` 为 `urn:dsh:skill:element-complaint-pipeline:handoff-package:1.2.0`）；示例见 `handoff-package.example.json`。本文件解释字段语义、生命周期与所有权。

## 1. 设计目的

三层技能不能靠“把文字贴来贴去”协作，否则无法追溯、无法复用、无法机器校验。交接包把一案一文书的所有内容、映射、清洗、质量、填充、交付信息集中在一个 JSON 中，作为：

- 内容层 → 载体层的唯一输入；
- 语言层清洗前后对照与确认的载体；
- 模板映射与填充计划的来源；
- 终检与交付回执的依据。

## 2. 顶层字段

| 字段 | 含义 | 由谁写 |
|---|---|---|
| `schema_version` | 固定 `1.2.0` | `init_pack.py` |
| `package_id` | 一案一文书唯一标识 | `init_pack.py` |
| `created_at` | ISO 时间 | 初始化/轮次 |
| `revision` | 轮次：`round`（draft/wording/facts/template）、`round_no`、`trigger`、`parent_package_id` | 每轮开始 |
| `source_versions` | 固定版本：pipeline 1.2.0 / kai 5.9.4 / element_complaint_filler 1.4.4 / humanizer 1.0.0 | 初始化，不允许运行中变化 |
| `case` | 案件名称、案由、文书类型、代理角色、法院、模式 | S1 |
| `content_source` | KAI 模块、办案记录路径、KAI 底稿路径、用到的 KAI 产物 | S1 |
| `protected_terms` | 额外保护词（当事人名称、公司名称、合同编号等）；token_guard 必需 | S1/S2 |
| `mode` | `element`（要素式模板）或 `traditional`（传统式） | S0/S1 |
| `template` | 模板路由、hash、实查映射文件、coverage（仅 element）；可选 `adapter_file`/`adapter_stub_file` 记录所用模板适配器与字段骨架 | S2 |
| `element_map` | 每个内容单元格的映射、原始值、清洗后值、状态（仅 element） | S2/S4 |
| `document` | 传统式文书的 sections/输出路径/审计（仅 traditional） | S1/S4/S5 |
| `gaps` | 缺口：open/resolved、原因、解决方式 | S3/S6 |
| `clean_records` | humanizer 三段式记录集合 | S4 |
| `quality_gate` | 八个一致、反自认、引用核验、机器证据结果 | S3 |
| `evidence_ledger` | 机器证据输入台账：证据目录、金额/比例台账、合计、日期台账、时间顺序 | S3 |
| `legal_terms` | 法律术语锁：须保留的术语、来源、可选 scope/min_count | S1/S3 |
| `fill` | 填充计划、结果、校验、审计 | S5/S6 |
| `delivery` | 交付标记、缺口确认、输出路径 | S6 |
| `delivery_level` | `internal` / `review` / `filing`；终检按级别收紧 | S1/S3 |
| `writeback_history` | 每次 `write_back` 的快照目录、文件 hash、时间（可选，自动追加） | S4 |
| `status` | draft / precheck_passed / cleaned / filled / verified / blocked | 各阶段 |

## 3. 关键字段语义

### 3.1 element_map

- `raw_value`：KAI 底稿原文（清洗前），不得被改写；
- `value`：最终写入模板的值；清洗后必须等于 clean record 的 `cleaned`；
- `clean_id`：指向 `clean_records[].id`，仅 prose 必填；
- `content_type`：prose / structured / checkbox / not_applicable / pending_verification；
- `status`：filled / not_applicable / pending_verification；
- `fill_action`：replace_run / replace_para / set_cell / tick_text / tick_sym / skip / none；
- `template_ref`：`{table,row,col}`，来自 `template-map.json` 的唯一单元格坐标；
- `source_refs`、`evidence_refs`：回溯 KAI 要件事实、诉请项、证据编号。

### 3.2 clean_records

- `target`：`element_map[EM-003].value` 或 `document.sections[D1].text`；
- `original` / `cleaned`：原文/改后，须与字段 raw/value 完全一致；
- `changes`：按句差异的改动点列表（`original`、`cleaned`、`note`）；
- `patterns_applied` / `exemptions`：本次适用/豁免的 humanizer 24 类编号；
- `protected_tokens`：token_guard 抽取的 before/after、`unchanged`、`diff`；
- `diff`：unified diff；
- `legal_terms`：`humanizer_diff make --legal-terms ...` 计算的术语锁结果（`pass`/`issues`/`terms`）；
- `semantic_review`：语义不变复核记录（机器风险提示 flags、review_items、confirmed/reviewed_by/reviewed_at；未确认不得回写）；
- `confirmed` / `confirmed_by` / `confirmed_at`：用户确认信息。未确认不得回写。

### 3.2a legal_terms 与 semantic_review

- `legal_terms[]`：`term`（必填）、`source`（必填）、`scope`（target 列表，空为全局）、`min_count`（可选下限）、`note`；原文中出现的术语在改后至少保留同样次数或下限；
- `semantic_review`：由 `humanizer_diff make` 自动生成（pending + flags）；经 `semantic_review.py confirm` 置为 pass/confirmed；validator 在 clean/final 要求每条已确认记录具备已确认的语义复核；
- 术语锁只保证名单内术语未被替换，语义复核由复核人逐项确认；两者均不能替代律师对法律结论的判断。

### 3.3 target 路径语法

- `element_map[EM-001].value` → 对应 element 对象的 `value`；
- `document.sections[D1].text` → 对应 section 对象的 `text`；
- 只支持这两种；不支持数组下标。

### 3.4 quality_gate

`status=pass` 且以下三项都 pass：

- `eight_consistency.items`：8 项（id 1–8），每项 `pass` 或 `na`；
- `anti_self_admission.status=pass`，附 removed/retained；
- `citation_verification.status=pass`，`pending=[]`，每条 citation `verified=true`。

### 3.5 fill（element）

- `plan_file`：fill-plan 路径；S5 入口 `fill_pre` 要求它已登记；
- **计划登记阶段（`adapter.py fill-plan --update-pack`）**只写 `plan_file`、`fill_status="pending"`、`plan_source`（`adapter`/`manual`）、`adapter`、`plan_generated_at`、`action_count`、`manual_action_count`、`plan_sha256`；
- `template_sha256_before/after`：均须等于 `template.sha256`；
- `fill_status` / `validation.status` / `structure_check.status` / `token_check.status`：`filled` 阶段起须 pass；
- `audit.status`：S6 独立复核后 pass；
- `output_docx`：最终 docx；`template_copy`：工作副本；
- 再次登记计划会**整体替换** `fill`（不得保留旧的 `fill_status=pass`）；若原状态是 `filled`/`verified` 则降回 `cleaned`，`delivery.ready=false`，旧 `gate-receipt.json` 改名为 `gate-receipt.superseded-*.json`。

### 3.5.1 final_gate（可选，仅失败留存）

- `run_pipeline --stage S6 --finalize` 失败会写 `status="blocked"`、`delivery.ready=false`，并记 `final_gate={"status":"fail","checked_at":"…","errors":[…],"failed_receipt":"gate-receipt.failed.json"}`；
- 失败不产出正式 `gate-receipt.json`；通过后提交 `verified` 与 `gate-receipt.json`，并移除旧 `final_gate`。

### 3.6 delivery

- `ready=true`；`humanizer_gate=true`；`output_path` 指向最终交付文件；
- 若仍有 open gap，必须 `gaps_acknowledged=true` 且 `acknowledged_gaps` 列出全部 open gap id；
- 建议同时写 `receipt_path` 指向 `gate-receipt.json`。

### 3.7 evidence_ledger 与 quality_gate.evidence_checks

- `evidence_catalog[]`：`id`、`name`、`source_file`（相对 `case.case_dir`）、`sha256`；正文证据编号必须命中；
- `amount_ledger[]`：`id`、`label`、`value`、`unit`、`kind`、`source`；正文金额/比例必须命中；
- `amount_total`：`value`、`unit`、`components`（金额台账 id 列表）；机器复算分项合计；
- `date_ledger[]`：`id`、`value`、`meaning`、`source`；`chronology` 为按时间顺序的日期 id 列表（可选）；
- `quality_gate.evidence_checks` 由 `evidence_gate.py --update-pack` 写入：`status`（pass/warn/fail）、`delivery_level`、`checked_at`、`machine`、`failures`、`warnings`；
- 引用条目的 `receipt_file`/`receipt_hash` 指向核验凭证（相对 case_dir 或绝对路径）；缺少时为 warning，filing 终检要求无 warning。

### 3.8 party_info（可选，当事人/代理人信息块预置）

- 结构：`{ "parties": [ {role, kind, ...} ], "agents": [ {...} ] }`，字段与校验见 `references/party-info.md` 与 schema。
- 只用于 `element` 模式；不属于 `element_map`，不要求 humanizer 清洗记录（结构化身份信息），但由 `postfill_audit.py` 机器核对已写入输出；缺失值会使终检失败。
- `adapter.py fill-plan` 读取 `party_info` 后，为模板中识别到的当事人/代理人信息块自动生成 `replace_para` 动作（ID `M001...`）。
- 写入方式：`init_pack.py --party-info` 或 `party_info.py set --pack handoff.json --info party_info.json --update-pack`。

## 4. 生命周期

```
init_pack.py 创建 draft
  → S1 填 case/content_source/protected_terms
  → S2 填 template/element_map/gaps（如有）
  → S3 填 quality_gate/gaps，validate_pack --stage precheck
  → S4 逐字段写 clean record → 用户确认 → write_back，validate_pack --stage clean
  → S5 生成 fill-plan → apply_fill_plan --update-pack，validate_pack --stage filled
  → S6 postfill_audit → 填 fill.audit/delivery → validate_pack --stage final
```

每次轮次创建/更新 `revision`，不覆盖旧包（可另存 parent_package_id 指向旧包）；轮次不改变 `source_versions`。

## 5. 所有权的硬边界

| 字段 | 只能由 | 不得由 |
|---|---|---|
| `raw_value`、`citation_verification`、`anti_self_admission` | KAI 内容与 S3 | 载体层/语言层改写 |
| `template`、`template_ref` | S2 实查与映射 | 凭记忆填写 |
| `cleaned`、`changes`、`protected_tokens` | S4 humanizer 记录 | 手工修改金额/日期/条号 |
| `fill` 结果 | S5 脚本 | 手工改 Word 后补写 |
| `delivery` | S6 终检通过后 | 未过终检先标 ready |

## 6. 最小片段（结构示意）

完整最小样例见 `handoff-package.example.json`。单个 element 与 clean record 的连接方式：

```json
"element_map": [
  {
    "id": "EM-001",
    "section": "事实与理由",
    "item": "合同签订情况",
    "template_ref": {"table": 3, "row": 2, "col": 1},
    "content_type": "prose",
    "status": "filled",
    "raw_value": "值得注意的是，原被告于2024年3月1日签订借款合同。",
    "value": "原告与被告于2024年3月1日签订《借款合同》。",
    "clean_id": "CL-0001",
    "fill_action": "set_cell",
    "notes": ""
  }
],
"clean_records": [
  {
    "id": "CL-0001",
    "target": "element_map[EM-001].value",
    "original": "值得注意的是，原被告于2024年3月1日签订借款合同。",
    "cleaned": "原告与被告于2024年3月1日签订《借款合同》。",
    "changes": [{"original": "值得注意的是，原被告……", "cleaned": "原告与被告……"}],
    "patterns_applied": ["22"],
    "exemptions": ["18"],
    "confirmed": true,
    "confirmed_by": "user",
    "confirmed_at": "2026-12-17T10:00:00+08:00",
    "protected_tokens": {"before": {"dates": ["2024年3月1日"]}, "after": {"dates": ["2024年3月1日"]}, "unchanged": true},
    "diff": "..."
  }
]
```
