# S5 载体输出：官方模板填充 / 传统式输出

## 目的
把已清洗确认的文字保真搬运到官方模板或 KAI 传统式文书；不改内容、不改模板结构。

## A. 要素式模式（element）

1. 入口校验：
   ```bash
   python scripts/validate_pack.py --pack handoff.json --stage fill_pre
   ```
2. 读取 `template-map.json` 与 `element_map`，为每个 element（全部，含 not_applicable / pending）编写 `fill-plan.json` 动作；动作格式见 `references/fill-and-verify-protocol.md` 第 2 节。若使用 02/04/14/05/15/06 适配器，可先运行 `adapter.py fill-plan --pack handoff.json --out fill-plan.json --update-pack` 生成 filled 字段的动作骨架并**登记 `fill.plan_file`**，再人工补齐 not_applicable/pending 与仍未覆盖的 manual_blocks 字段的动作（生成器只自动处理 filled，并输出 warnings）。只写 `--out` 不写 `--update-pack` 时 `fill_pre` 会报 `fill 缺失`；手写 plan 必须把 `fill.plan_file` 写入交接包后才能过 `fill_pre`。
   - 非法 `party_info`、缺 `template_map_file` 或无法读取模板映射时，`adapter.py fill-plan` 非零退出且不写计划、不回写 pack——先修输入，不要把 warning 当作成功。
   - 当事人/代理人信息块：先在交接包中预置 `party_info`（`init_pack.py --party-info` 或 `party_info.py set ... --update-pack`，格式见 `references/party-info.md`）；`adapter.py fill-plan` 会自动为识别到的当事人/代理人信息块生成 `replace_para` 动作（ID 以 `M` 开头），无需手写。未预置的块保持空白，由人工填写；`postfill_audit.py` 会核对已预置值并列出空标签 warning。多个代理人时，生成 `clone_row` 动作克隆代理人信息行（ID 以 `C` 开头），`apply_fill_plan.py` 先克隆再填充，随后按输出实际行逐个核对代理人。
   - 坐标只取 `template-map.json` 中的唯一坐标（ghost 不可写）；
   - 叙述文本的 `value` 必须等于清洗后的值；structured 填原值；
   - checkbox 用 `tick_text`、`tick_text_all`（适配器的纯勾选格）或 `tick_sym`，先跑 `probe_checkboxes.py` 确认机制；
   - not_applicable 用 `/`；pending 用 `【待核实：…】`；不得静默留白；
   - 不得删除栏目/行/列或修改模板格式。
3. 执行填充：
   ```bash
   python scripts/apply_fill_plan.py --plan fill-plan.json --pack handoff.json \
     --update-pack --report fill-report.json
   ```
   `--pack` 现为必填：缺少它会被拒绝运行，避免跳过元素值、受保护符号与 element_map 覆盖校验。
   脚本会安全拷贝模板、清示例预勾、自动发现样式、逐动作执行、校验结构/值/受保护符号，并拒绝覆盖原模板。
4. 独立复核：
   ```bash
   python scripts/postfill_audit.py --pack handoff.json --out audit-report.json
   ```
   把 audit 结果写入 `fill.audit`（status、residual_ai_tells）；如 warning 需逐条处理；strong 残留回 S4。
5. 校验已填充包：
   ```bash
   python scripts/validate_pack.py --pack handoff.json --stage filled
   ```

## B. 传统式模式（traditional）

1. 入口校验：`validate_pack.py --pack handoff.json --stage clean`。
2. 运行转换校验包装器：
   ```bash
   python scripts/traditional_output.py --pack handoff.json --output <final.docx>
   # 需使用 KAI 排版：加 --kai-converter <kai-5.9.4/scripts/md2word_converter.py>
   ```
   包装器会从 `document.sections` 生成 docx/md（或调用 KAI 转换器），写 `document.output_path`、`document.conversion`，并执行 `audit_traditional` 写 `document.audit`；audit 不通过则非零退出。
3. 若需独立复核，运行 `postfill_audit.py --pack handoff.json --out audit-report.json`（应与包装器 audit 一致）；
4. 校验：`validate_pack.py --pack handoff.json --stage filled`。

## 填充前后必须机器比对

- 原模板 sha256 填充前后不变；
- 最终 docx 每个 filled 单元格包含交接包 value；
- 受保护符号（金额/日期/条文/证据编号/案号等）零变化；
- 只有 fill-plan 声明的单元格变化；表/行/列结构不变。

## 失败处理

任何脚本非零退出、任何 unexpected change、任何 token missing：中止，不交付；回对应阶段修复。不得在 Word 中手工修改成品来“补救”。
