# S3 质量前置门禁

## 目的
在 humanizer 清洗和模板填充前，先通过八个一致、反自认、引用核验、机器证据检查，并把缺口显式化。

## 步骤

1. 读取 KAI 的八个一致、反自认、引用核验规则与数据源（要件攻防总表、关键事实基准表、已验证引用清单）。
2. 填 `quality_gate.eight_consistency.items`：8 项逐条 pass/na（na 写理由），状态不能 fail/pending。
3. 做反自认审查：按 KAI 03 Step 8 的“删除/保留”边界；要素式必填项不得以反自认为由回避；结果写入 `anti_self_admission`（removed/retained/note）。
4. 做引用核验：每条法条/案例有 `verified=true`、`source`、`verified_at`；未核验的标 `【待核实】` 并建 gap；`pending` 必须为空（未核验不得写确定结论）。
5. 复核缺口：每个 `pending_verification` 有 gap_id 与 gap；gaps 的 reason 具体到“缺什么材料/事实”。
6. 对映射后的文字重扫反自认与八个一致（映射不得引入新的不利表述或超范围主张）。
7. 填 `evidence_ledger` 并运行机器证据门禁（引用/证据编号/金额/日期）：
   - `evidence_catalog`：正文证据编号 → 名称 + 源文件（`source_file`，相对 `case.case_dir`）+ `sha256`；
   - `amount_ledger`/`amount_total`：正文金额/比例 → 数值、单位、来源；多金额时提供合计与 components；
   - `date_ledger`/`chronology`：正文日期 → 含义/来源；可选按时间顺序列出；
   - `quality_gate.citation_verification.citations[]` 可附 `receipt_file`/`receipt_hash`；
   - 运行 `python scripts/evidence_gate.py --pack handoff.json --update-pack --out evidence-report.json`；`fail` 必须修输入或回 KAI 改内容，`warn` 在 internal/review 可接受，filing 终检要求 `pass`。
   - 按实际用途设定 `delivery_level`：`internal`（工作稿，允许已确认 open gap）/`review`（送审，不允许 open gap）/`filing`（提交，evidence_checks 必须 pass）。
8. 校验：
   ```bash
   python scripts/validate_pack.py --pack handoff.json --stage precheck
   ```
   通过后把 status 置 `precheck_passed`。

## 失败处理

- 不通过 → 回 KAI 修改内容/要件/诉请/引用，再重建 `element_map` 或更新 raw_value；不得在 S4 用语言清洗掩盖法律问题。
- 缺口无法补齐 → 标待核实，保留 gap；终检时需用户明示确认。
- 不得凭模型记忆补条号/案例号；不得把待核实写成确定结论。

## 输出

`quality_gate`（pass）、`quality_gate.evidence_checks`、`evidence-report.json`、`gaps`、gap 标记的 element。
