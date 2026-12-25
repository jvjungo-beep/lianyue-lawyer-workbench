# 传统式模式（Mode B）与转换校验包装器

> 用于 KAI 04–08（答辩状、证据目录、质证意见、代理意见、上诉状）或 67 类官方模板之外的文书；humanizer、质量门禁和终检同样是强制门。

## 流程

1. KAI 产出内容，写入 `document.sections[]`（每节 `id`、`title`、`raw_text`、`text`）；
2. S4 按与 element 模式同样规则清洗每一节（clean record、legal_terms、semantic_review 全部适用）；
3. 运行转换校验包装器：
   ```bash
   python scripts/traditional_output.py --pack handoff.json
   # 指定输出：--output <path.docx；使用 KAI 排版：--kai-converter <KAI md2word_converter.py 路径>
   ```
   - 默认内置转换器：按 sections 生成 docx 或 markdown（保留标题/段落文字）；
   - 传入 `--kai-converter` 时，先写与 sections 对应的临时 Markdown，再调用 KAI `md2word_converter.py`（如存在，需其依赖可用）；
   - 包装器写 `document.output_path`、`document.conversion`，并运行 `audit_traditional` 写 `document.audit`；audit 不通过时返回非零。
4. `validate_pack.py --stage filled/final` 继续校验；S6 使用同一终检与 receipt。

## 边界与注意

- 内置转换器只保证文本/结构落地，不宣称与 KAI Word 排版规范完全一致；正式提交前使用 KAI 转换器或律师 Word 模板做排版确认；
- `document.audit` 检查的是 sections 文本出现在输出、受保护符号零缺失、AI 残痕 lint；不检查字体字号等版式细节；
- 不得因为不是要素式模板就跳过 S4/S6；
- `traditional_output.py` 不修改原始 KAI 底稿或源技能；只写 pack 与输出文件。