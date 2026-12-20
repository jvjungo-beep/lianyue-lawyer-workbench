# 案件级交接包（case-level pack）

> 机器可读结构见 `case-pack.schema.json`（`$id` 为 `urn:dsh:skill:element-complaint-pipeline:case-pack:1.0.0`）。一案可以有多个文书（起诉状、答辩状、证据目录等）；每个文书仍有自己的 `handoff.json`，案件级包只负责案件元数据、共享术语和文档索引。

## 1. 目录约定

```text
<案件目录>/工作底稿/要素式流水线/
├── case-pack.json
└── documents/
    ├── DOC-001/
    │   ├── handoff.json
    │   └── ...（template-map、clean records、fill-plan、输出等）
    └── DOC-002/...
```

`handoff_file` 为相对 `case-pack.json` 所在目录的路径；`document_dir` 记录绝对路径便于工具定位。

## 2. 结构

- `case_pack_id`、`created_at`、`updated_at`、`status`（active/archived/blocked）；
- `case`：名称、案件目录、案由、角色、法院；同一案件包内的所有文书须与之一致；
- `source_versions`：与单文书交接包相同的固定版本；
- `delivery_level`：作为新建文书的默认值；
- `shared`：`protected_terms`、`legal_terms`、`evidence_ledger` 骨架；新增文书时，若该文书对应字段为空，则从 shared 复制；已有非空字段不覆盖；
- `documents[]`：`document_id`（DOC-001…）、`document_type`、`mode`（element/traditional）、`handoff_file`、`document_dir`、`status`。

## 3. 命令

```bash
python scripts/case_pack.py init --case-dir <案件目录> --case-name <案件名> --cause <案由> --role 原告 \
  --document-type 民事起诉状 --mode element
python scripts/case_pack.py add-document --case-pack <...>/case-pack.json --document-type 民事答辩状 --mode traditional
python scripts/case_pack.py validate --case-pack <...>/case-pack.json --stage precheck --out <...>/case-validation.json
python scripts/case_pack.py info --case-pack <...>/case-pack.json
```

`validate` 对每份文书：

- 检查 `case.name`、`case.cause_of_action`、`source_versions` 与案件包一致；
- 调用 `validate_pack.py --stage <stage>`（阶段语义同单文书）；
- 聚合 `pass` 与逐文书错误，写入 `--out`（可选）。

`run_pipeline.py --case-pack ... --stage S0..S6` 会逐文书执行阶段门禁（S0 只跑一次 preflight）。

## 4. 边界

- 案件包不替代单文书交接包；单文书的全部规则（清洗、质量、证据、模板、终检）不变；
- shared 的术语/证据台账需由办案人维护；新增文书复制发生在文档创建时，后续修改 shared 不会自动回写已存在文书，需人工同步并重新验证；
- 案件包不包含起诉状与答辩状之间的“观点一致性”自动检查；跨文书一致性仍由 KAI/律师判断。