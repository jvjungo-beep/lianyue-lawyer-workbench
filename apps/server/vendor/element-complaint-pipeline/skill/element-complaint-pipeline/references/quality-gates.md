# 质量门禁（quality-gates）

> 顺序：**先质量检查，后清洗，再填充**。任何门禁失败都不得进入下一阶段。

## 1. 质量前置门禁（S3，填充前完成）

以下三项全部通过才能进入 S4/S5：

### 1.1 八个一致

以 KAI 源技能内的《八个一致文书质检》为方法源；核对数据源固定为：要件/争点/举证责任＝`工作底稿/要件攻防总表.md`；事实＝`工作底稿/案件关键事实基准表.md` 与卷宗原始记载；法条＝`工作底稿/已验证引用清单.md`。逐项写入 `quality_gate.eight_consistency.items`，状态只能是 `pass`、`fail`、`na`（`na` 必须写 note 说明不适用的理由）：

| id | 一致要求 |
|---:|---|
| 1 | 诉辩称与卷宗记载一致 |
| 2 | 诉讼主张与基础规范一致 |
| 3 | 诉讼证据与诉讼主张一致 |
| 4 | 诉讼争点与诉讼主张一致 |
| 5 | 认定事实与事实争点一致 |
| 6 | 法律理由与法律争点一致 |
| 7 | 主文与诉讼请求一致 |
| 8 | 引用条文与主文一致 |

要素式起诉状重点核对 ②主张与规范一致、③证据与主张一致、⑦诉请与事实理由对应；不等于其余项可省略，须逐项写明 pass/na 与理由。

### 1.2 反自认

按 KAI 03 模块 Step 8 的边界执行：

- **删除**：不必要且对己方不利的事实、我方行为动机/原因、对方违约所援引的理由；
- **保留**：支撑诉请的必要事实，即便涉及案外第三人或看似不利；
- **要素式特别规则**：官方模板的必填要素（如借款金额、还款情况、担保情况）必须回答；“反自认”不能变成对必填项的回避。不适用填“/”并写 notes；不知道或待补证据填 `【待核实：…】`；不得留空。

结果写入 `quality_gate.anti_self_admission`（removed/retained 列表与 note）。

### 1.3 引用核验

按 KAI 源技能内的《引用核验规范》执行外部检索核验；无法核验的条文、案例一律标 `【待核实】` 并写入 gaps，不得以模型记忆补条号或案例号。`quality_gate.citation_verification.citations[]` 每项必须有 `id`、`text`、`source`、`verified=true`、`verified_at`；`pending` 必须为空。

### 1.4 映射完整性（S2 进入 S3 的前置）

- 已读 `template-map.json`（实际模板单元格、样式、勾选机制、示例性预勾）；
- `template.declared_coverage` 对官方索引每一项给出 disposition；`pending` 不得残留；`mapped` 必须指向真实 element；`not_in_template` 必须写 note；
- 每个 element 有 `template_ref`（table/row/col）与 `fill_action`；
- 每个官方栏目都有“有值 / 不适用 / 待核实”三种去向之一；不删栏目、不改栏目名、不合并栏目；
- 发现索引与实际模板不一致时，以实际模板为准，并在 coverage 的 note 记录，必要时回 KAI 确认案由（不得自行换模板）。

### 1.5 机器证据门禁（v1.2.0，S3 必跑）

先运行机器证据检查并把结果写入交接包：

```bash
python scripts/evidence_gate.py --pack handoff.json --update-pack --out evidence-report.json
```

输入来自 `evidence_ledger` 与 `quality_gate.citation_verification.citations`：

- `evidence_catalog[]`：证据编号 → 名称 + `source_file` + `sha256`（相对 `case.case_dir` 或绝对路径）；
- `amount_ledger[]`：金额/比例 → `value`、`unit`（元/千元/万元/亿元/％）、`kind`（amount/rate）、`source`；
- `amount_total`：`value`、`unit`、`components`（金额台账 id 列表）→ 机器按 Decimal 复算合计；
- `date_ledger[]`：日期 → `value`、`meaning`、`source`；`chronology` 为按时间顺序排列的日期 id（可选）；
- `quality_gate.citation_verification.citations[]`：法条/案例条目，可带 `receipt_file`、`receipt_hash`（核验凭证；相对 case_dir 或绝对路径）。

机器检查内容：

| 类别 | 硬失败（fail） | 警告（warn） |
|---|---|---|
| 引用 | 正文出现法条/法律名称（合同名等非法律书名不要求）但没有匹配 citation；citation `verified!=true` 或缺 source；凭证文件不存在、hash 不符、凭证文本找不到该引用 | 缺 `verified_at`、缺 `receipt_file`、缺 `receipt_hash` |
| 证据编号 | 正文证据编号不在 `evidence_catalog`；catalog 缺 id；`source_file` 不存在或 sha256 不符 | 缺 `source_file` 或 `sha256` |
| 金额/比例 | 正文金额/比例不在 `amount_ledger`；金额单位/数值非法；`amount_total` 的 components 缺失、缺失分项或合计不等于分项复算值 | 金额条目缺 `source`；多条金额却无 `amount_total`；`amount_total` 缺 source |
| 日期 | 正文日期不在 `date_ledger`；日期值非法；chronology 引用不存在的日期、不是完整日期或时间倒序 | 日期条目缺 `source` |

`evidence_checks.status` 为 `pass`（无硬失败、无警告）/ `warn`（只有警告）/ `fail`（有硬失败）。`precheck` 起要求它不为 `fail`。

**交付级别（`delivery_level`）**：

| 级别 | 含义 | 终检要求 |
|---|---|---|
| `internal` | 内部工作稿 | evidence_checks 为 pass/warn；允许 open gap，但须在 `delivery.acknowledged_gaps` 明示并 `gaps_acknowledged=true` |
| `review` | 送律师复核稿 | evidence_checks 为 pass/warn；**不允许 open gap** |
| `filing` | 立案/正式提交稿 | evidence_checks 必须 **pass**（无警告）；**不允许 open gap**；其余终检全过 |

**回执区分两类证据**：`validate_pack.py --stage final` 的 `receipt` 中：

- `machine_evidence`：evidence_checks 结果、postfill_audit（单元格回读/模板完整性/AI 残痕）、humanizer 记录数量、clean record token 校验、模板 hash/结构/token 校验；
- `lawyer_judgment`：八个一致、反自认、引用核验的人工来源/时间/签名（`checked_by`/`checked_at`）、citation_verification 明细。

机器证据不能替代律师判断；回执必须把两者分开呈现，不得把“机器格式检查通过”表述为“法律结论正确”。


## 2. 缺口政策（不编造、不静默留白）

| 状态 | value 写法 | 约束 |
|---|---|---|
| `filled` | 有实质内容 | 必须能回溯到 KAI 底稿；prose 有 clean record |
| `not_applicable` | `/` | 仅限确实不适用；必须在 notes 写理由；不得用于逃避必填事实 |
| `pending_verification` | `【待核实：具体缺什么】` | 必须关联 `gap_id`；gap 有 reason；终检时未解决的必须有用户明示确认 |

`gaps[]` 的 `status` 为 `open`/`resolved`；`resolved` 必须写 `resolution`，且相应 element 必须回写为 `filled`（或仍待核实并重新开 gap）。禁止：静默留空、写“无”“不详”代替待核实、把待核实写成确定事实、用“/”掩盖应填事实。

## 3. 质量后置门禁（S4/S5/S6）

| 门禁 | 命令/脚本 | 通过条件 |
|---|---|---|
| S4 清洁门禁 | `validate_pack.py --stage clean` | 每个 prose filled 字段有主键匹配的 clean record；`confirmed=true`；`original/cleaned` 与字段一致；`token_guard` 复算零变化；`legal_terms` 保留；`semantic_review` 已确认（reviewed_by/at）；无未确认记录 |
| S5 填充前门禁 | `validate_pack.py --stage fill_pre` | S3 通过 + 清洁门禁通过 + 模板 hash 与交接包一致 + fill-plan 存在 |
| S5 填充门禁 | `apply_fill_plan.py` + `validate_pack.py --stage filled` | 原模板 hash 不变；结构（表/行/列）不变；只有声明单元格变化；目标单元格包含交接包值；受保护符号零缺失；勾选机制正确 |
| S6 独立终检 | `postfill_audit.py` + `validate_pack.py --stage final` | 逐单元格值可回读；token 零缺失；AI 残痕 strong=0；AI 残痕 warning 已复核；未解决缺口已确认；交付文件存在 |
| 终检交付 | `delivery` 字段 | `ready=true`、`humanizer_gate=true`、`output_path` 存在、`acknowledged_gaps` 覆盖所有 open gap |

## 4. 机器比对口径

`scripts/token_guard.py` 抽取以下类别并比较（前→后必须一致）：dates、amounts、percentages、numbers、articles、law_names、case_numbers、evidence_ids、evidence_pages、quotes、declared_terms。`quotes` 只比较引号内文字；`declared_terms` 来自交接包 `protected_terms`，应至少包括当事人名称、公司名称、合同编号、案号。

任何一类 missing/added 都视为失败。必须回到 S4 重做，不得手工“修一下数字”再确认。

## 5. 门禁留痕

每个阶段把结果写入 `handoff.json` 对应字段，并把命令输出保存为 `gate-receipt.json`：

- `preflight.json`、`handoff.json`、`template-map.json`；
- `clean-record-<id>.json` 与 `.md`（三段式 diff）；
- `fill-plan.json`、`fill-report.json`、`audit-report.json`；
- 最终 `gate-receipt.json`（含各阶段 pass/fail、时间、操作者、文件 hash）。

未留痕＝视为未通过。交付时一并给律师核对，不得只口头声称“已检查”。