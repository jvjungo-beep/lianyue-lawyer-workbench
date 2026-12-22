# 修订计划契约 2.0

`build_revision_plan(source_docx, result)` 输出：schema_version、source_file_sha256、source_text_sha256、review_mode、entries。每项包含 risk_id、status、reasons、edits、revised、revision_source、reviewed。

风险 evidence_locations 只有原文区间和指纹；计划 edit 的 block_id 为正文XML稳定路径，start/end为该段字符区间，text_sha256为目标原文指纹。append与replace分别建模；没有自动关键词定位的回退路径。

**append 的锚点（schema 2.0 的必填增量）**：每条 append edit 必须带 `anchor`。自动生成时优先取最靠后的连续签名区之前，包括签名主体行、签署/签订日期、“以下为签约/签字盖章”、以及“以上为本合同标准条款部分，以下连接本合同附属条款部分”之类的附件过渡说明。结构为 `{kind:"before_text", block_id, offset, text_sha256, suffix_sha256}`，或找不到签名/附件过渡时 `{kind:"document_end"}`。`text_sha256` 是被锚段落全文指纹，`suffix_sha256` 是从 offset 起的签名/说明区指纹；写回前两者均须匹配，否则拒绝发布。签名与正文同处一个普通文本段时，写回器先在锚点处拆段再插入追加条款；复杂格式段拒绝拆分，不猜测位置。自动生成的追加条款按风险在计划中的顺序排列；人工修改计划时不得改变锚点。**旧版没有 `anchor` 的 append 计划须重新生成，不能直接写入**；纯 replace 计划与 reviewed 机制不变。

## LLM 主审产生的计划（llm-review/1.3）

`scripts/llm_review.py compile_draft` 把模型输出映射为同上 schema 的结果：每条 finding 对应一个 `risk_id`，`origin='llm'`、并携带 `priority`（red/orange/yellow/blue，映射报告 severity high/high/medium/low）、`module`、`issue_nature`、`opinion_type`、`options` 等方法论字段；只有 `action=replace/append/delete` 且通过证据、关联引文、句段、占位符、冲突、角色、优先级/方案/结论一致性等校验的条目才进入 `fix_scope='in'`；`advice_only/no_change` 保持只读意见。`delete` 仅需 target_quote 定位（不填 revised），生成真实 `w:del` 删除。`related_quotes` 只作关联证据进入报告，不改变 plan 的替换目标。**内部审查报告与合同修订文本严格分离**：`contract_understanding`、分析、约定/法定后果、风险分级、候选法条、A/B/C 方案、复核、追问、reason 等均留在底稿；只有 `edits[].revised` 的规范条款文字进入 writeback，`_contract_text_leaks` 拒绝明显混入报告元语言/Markdown/分级/编号/评述式结论的 revised 并反馈模型。replace 的 `evidence_locations` 由工具在真实 DOCX 中计算，模型不直接提供偏移；append 复用 `find_append_anchor`。校验错误必须反馈模型修正，不能静默 skipped。没有可执行修订时不调用写回器、不生成修订版/清洁版；仅追加时允许出现真实 `w:ins`+批注而无 `w:del`。写回后的批注、清洁版与回读契约不变。

## 人工适配流程

先完成当次合同的立场、模式和圈定范围。读取源文件，重新形成同一版本分析结果，再调用 build_revision_plan；亦可从 --emit-docx 的 emitted.redline.plan 获取待核对计划。

人工核对每项原文、适用条款、对方和我方角色、金额、期限与取用来源；填妥 revised，保留原edits，设置 reviewed=true、status=ready，并清除已经解决的reasons。来源标注为 reviewed_plan，保留基础条款库指纹供追溯。此记录是审查人员对计划的核销，不要求再向用户重复询问已明确授权的修改。

运行示例：

```text
python scripts/risk_engine.py --file 合同.docx --role 乙方 --mode partial --fix-items B1 --emit-docx --revision-plan 已核对计划.json --format markdown --out 新底稿.md
```

目标、原文或模式不一致时重新分析，不手改指纹绕过门禁。外部计划不能新增圈外项目；省略的项目记录为未纳入本次计划。缺少修订文和未填占位不等于删除指令。现版不支持以空文本自动删除条款。

## 状态与核对

ready表示技术上可尝试写回，不等于法律意见已核实。needs_review表示待填内容、人工语义判断或无法自动定位；写回层仍检查简单正文run、源文件是否变化、目标完整性与修改冲突。报告的拟修订状态与实际applied/appended/skipped分别呈现。

编辑目标涉及多个风险或圈外同句时，先缩小/合并分析单元并重新形成结果，不能直接通过reviewed覆盖。修改文本应覆盖完整句段并保持原交易含义；统计类建议不直接取代“甲方有权”短语。

## 输出保障与边界

逐产物临时写入、重新解析并核对最终文本后，以排他方式发布。两份Word先都生成成功再发布；发布中冲突时只回滚本次创建且指纹未变化的文件。已有文件从不覆盖。文件系统不支持同卷硬链接时写出明确失败，使用支持该能力的输出目录；不降级为覆盖写入。

复杂OOXML结构转人工。读取最终视图包含w:ins/moveTo并排除w:del/moveFrom；读取original视图相反。修订回读测试覆盖正文和表格顺序，不保证文本框、图片或页眉页脚已解析。
