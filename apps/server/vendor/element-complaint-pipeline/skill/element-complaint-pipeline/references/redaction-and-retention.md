# 脱敏导出与留存

> 目的：在不改动原始办案文件的前提下，生成用于分享、研究或培训的脱敏副本，并留下可追溯的导出记录与留存说明。

## 命令

```bash
python scripts/redact_export.py --pack handoff.json --docx <最终文书.docx> --out-dir <导出目录>
# 只导出 pack：去掉 --docx；不脱敏 protected_terms：加 --keep-protected-terms
# 追加脱敏词：--terms-file terms.json（字符串数组）
```

## 脱敏范围

- 正则规则：18 位身份证号、11 位手机号、16–19 位银行卡号、邮箱；
- 默认同时脱敏 `protected_terms`（当事人名称、公司名称、合同编号、金额等），可用 `--keep-protected-terms` 关闭；
- 交接包有 `party_info` 时，自动脱敏其中的当事人姓名、法定代表人、证件号、电话、住所地/经常居住地，以及代理人姓名、电话（无需重复写入 `protected_terms`）；
- `--terms-file` 追加任何业务敏感词；
- 占位符：`【敏感词N】`（terms）、`【证件号N】`、`【手机号N】`、`【银行卡N】`、`【邮箱N】`；
- 输出：`<stem>-redacted.json`、可选 `<stem>-redacted.docx`、`<stem>-redaction-report.json`；
- 原始 pack/docx 不修改；报告含原始与导出文件的 sha256、规则命中统计、残留检查（不记录原始敏感词本身）、留存说明。

## 生命周期

- 原始材料保留在案件目录/卷宗，按律所档案与案件管理期限留存；
- 脱敏副本单独放导出目录，不得放回案件目录作为办案底稿，不得用于回写、填充或提交法院；
- 导出报告保留在导出目录；旧导出副本按内部隐私规则清理；本工具不做自动删除；
- 脱敏不是法律意义上的充分匿名化，共享前应人工抽查；
- 未列入 `protected_terms`/`terms-file`、也不在 `party_info` 中的其他名称、地址等不会被识别；需要在 terms 中显式加入。

## 报告关键字段

- `redaction.counts`：protected_terms/explicit_terms/party_info_terms/id_number/phone/bank_card/email 的命中数量；
- `redaction.placeholders`：占位符个数；
- `residual_check.passed`：导出副本中未发现原敏感词；
- `retention.original_paths` / `originals_retained`：原始文件仍在原位。