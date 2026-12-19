# S4 humanizer 法律场景清洗（强制门）

## 目的
**本流水线产出的所有写作文书产物在输出前必须经本层清洗并留痕。** 本层只改语言表层；不改法律内容。

## 必读

- `humanizer-1.0.0/SKILL.md`（源技能，只读；用其 24 类检测侧）；
- `references/humanizer-legal-override.md`（逐类判定，冲突时以此为准）；
- `references/handoff-package.md` 第 3.2 节。

## 适用对象

- element 模式：`element_map` 中所有 `content_type=prose` 且 `status=filled` 的值（包括诉请说明、事实、理由、请求依据等）；
- traditional 模式：`document.sections[]` 的每一个正文 section；
- **每个字段都必须有一条记录**，即使无需改动。

## 步骤（逐字段执行）

0. 建立法律术语锁：从 KAI 要件攻防总表、诉请、请求权基础、证据/合同名称、当事人法律地位中选取必须保留的法律术语，写成 terms JSON（`term`、`source`、可选 `scope`/`min_count`），更新交接包：
   ```bash
   python scripts/legal_terms.py --pack handoff.json --terms-file terms.json --update-pack --out legal-terms-report.json
   ```
   每个 term 必须带 `source`；不得把纯事实名词与法律术语混为一谈。合法术语锁对同一字段要求“原文出现的术语在改后至少保留同样次数”，用于抓同义替换（如出借人→贷款人、系→是、恶意→故意）。
1. 读取字段 `raw_value`/`raw_text` 写入临时原文文件；
2. 按覆写表清洗，保存改后文本；不得改受保护符号（金额、日期、条文、证据编号、案号、引文、protected_terms）；不做同义替换；不注入人格/情绪；不删法定程式语、必要分项、并列诉请和规范标点；
3. 生成记录：
   ```bash
   python scripts/humanizer_diff.py make --original-file orig.txt --cleaned-file clean.txt \
     --target element_map[EM-003].value --record-id CL-0003 \
     --patterns 22,7 --exemptions 8,10,18 --declared terms.json \
     --legal-terms handoff.json --out clean-record-CL-0003.json
   ```
   若 token 校验或 legal_terms 校验不通过，脚本退出非零；必须重做清洗，不能带病确认。记录中会生成 `semantic_review`（pending），并列出否定/义务/条件词变化等机器风险提示。
4. 向用户展示三段式：`humanizer_diff.py render --record clean-record-CL-0003.json --out clean-record-CL-0003.md`，并同时贴出原文/改后/改动点；
5. 语义不变复核：`semantic_review.py show --record clean-record-CL-0003.json` 展示复核项与机器风险提示；用户逐项核对事实、主体、权利义务/否定范围、时间金额、法条证据未变后，执行：
   ```bash
   python scripts/semantic_review.py confirm --record clean-record-CL-0003.json --by user
   # 有机器风险提示时，复核后追加 --acknowledge-flags
   ```
6. 文本确认：`humanizer_diff.py confirm --record clean-record-CL-0003.json --by user`（要求语义复核已确认、术语锁保留、受保护符号零变化）；
7. 回写：
   ```bash
   python scripts/write_back.py --pack handoff.json --record clean-record-CL-0003.json \
     --kai-draft <KAI底稿.md>
   ```
   只接受已确认且受保护符号零变化的记录。未确认时不得回写。若 KAI 底稿中原文出现多次，先确认目标段落或使用 `--allow-multiple`（谨慎）。
8. 更新 KAI `办案记录.md` 的版本记录（清洗回写、清洗记录 id、用户确认时间、语义复核结论）；保留 `raw_value` 不变。
9. 全部字段完成后：
   ```bash
   python scripts/validate_pack.py --pack handoff.json --stage clean
   ```
   通过后 status 置 `cleaned`。

## 禁止

- 不得跳过任何 prose 字段，不得把 prose 标成 structured；
- 不得先填充再在 Word 里“随便润色”；填充后发现文字问题必须回本层重新清洗并重填；
- 不得修改已确认的金额/日期/条文/证据编号/案号；不得同义替换；不得加入事实、法条、案例、推理；
- 不得删减到诉请失去要件事实支撑；
- 不得只改 Word 不改交接包与 KAI 底稿（单文件演化以 KAI 底稿为准）。
 - 不得跳过 semantic_review；有机器风险提示时不得无记录地忽略。

## 输出

`legal_terms`、`clean_records`（含 `legal_terms` 与 `semantic_review`）、`clean-record-*.json/.md`、更新后的 KAI 底稿与办案记录、`validate_pack --stage clean` 通过。
