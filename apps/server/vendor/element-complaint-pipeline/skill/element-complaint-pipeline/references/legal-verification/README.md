# 法条核验随附证据（014）

本目录是 element-complaint-pipeline v1.10.0（014，2026-12-18）对 22 份程序性文书及 ret-013 会见信法条引用所做双源核验的**随技能打包副本**。它使安装后的技能不再依赖项目工作区的 `validation/` 路径即可查阅凭证。项目的原始记录仍保留在 `validation/014_*`，未作改动。

## 内容

- `014_legal_receipts/LR-014-001.json` … `LR-014-037.json`：37 份法条核验凭证；
- `014_legal_inventory.json` / `014_legal_inventory.md`：逐模板引用→凭证映射；
- `014_legal_receipt_map.json`：凭证 id 映射；
- `014_legal_validation_manual.txt`：按同一 schema 的手工结构校验记录（37/37 PASS）；
- `014_legal_validation_skill.txt`：技能校验脚本因缺 `jsonschema` 依赖而失败的原始记录；
- `014_provider_status.txt`：数据源策略（元典主源、北大法宝复验，fallback 记录）；
- `manifest.json`：打包文件 sha256 清单（`files`，43 个文件；`receipt_count` 为 37）。

## 来源与路径改写

- 凭证目录的 37 份 JSON 为 `validation/014_legal_receipts/` 的逐字节复制；
- `014_legal_inventory.json` 仅把 `receipt_dir` 从 `validation/014_legal_receipts` 改为 `references/legal-verification/014_legal_receipts`；
- `014_legal_inventory.md` 仅把“目录 validation/014_legal_receipts/”改为“目录 references/legal-verification/014_legal_receipts/”；
- 其余 txt 为原 UTF-16LE 文件原样复制（原样保留 BOM）；项目原件未改；
- 路径均相对技能根目录。安装副本中这些文件与本目录 `manifest.json` 的 sha256 一致（`preflight.py` 的证据检查会验证）。

## 查询约定

- 引用方（SKILL.md、references/retainer-templates.md、references/retainer-review.md、references/retainer-templates.json 的 warnings）统一写 `references/legal-verification/...`；
- 项目仓库的 `tests/`、`handover/` 与历轮 `validation/015_*` 等是开发过程记录，**不随技能安装**，不得作为技能内运行路径引用；
- 本项目 2026-12-18 的 016 诊断报告中的 `validation/016_diagnostic_report.md` 与 `handover/HANDOVER-016_*` 仍是项目级历史记录。
