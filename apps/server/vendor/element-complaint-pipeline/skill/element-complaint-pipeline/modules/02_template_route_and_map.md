# S2 模板路由与要素映射

## 目的
用官方模板的**实际结构**确定要填哪些单元格，并确保每个官方栏目都有去向。

## 步骤

1. 复核 KAI 案由，运行 `route_template.py`；若 `init_pack.py` 已生成 `template-map.json`，直接读取。
   ```bash
   python scripts/route_template.py --cause <案由> --out route.json --coverage-out coverage.json
   python scripts/dump_template_map.py --cause <案由> --out <pipeline>/template-map.json
   ```
   若模板为 02/04/14/05/15/06 之一，`init_pack.py` 会自动加载适配器，写 `adapter-element-stub.json`，并按适配器预填 coverage；用 `--no-adapter` 可关闭。也可单独运行 `adapter.py stub --num NN --out adapter-element-stub.json`。
2. 通读 `template-map.json`：表格/行列、ghost、单元格文本、样式、勾选机制与示例预勾。仅当通读后才把 `template.labels_reviewed` 置 `true`。
3. 填 `template.declared_coverage`：对索引每项给 disposition（mapped / not_applicable / pending_verification / not_in_template）；`not_in_template` 必须写 note 说明实际模板依据；不得留 `pending`。
4. 建 `element_map`：每个目标单元格一个 element，字段规则见 `references/template-routing-and-mapping.md` 第 4 节。
   - prose：`raw_value`=KAI 原文，`value`=原文（待清洗），`clean_id` 暂 null；
   - structured：直接填最终值（短字段）；
   - checkbox：value 写选项文字；
   - not_applicable：value `/`，notes 写理由；
   - pending_verification：value `【待核实：…】`，建 gap 并填 gap_id；
   - 每个 element 必须给出 `template_ref` 与 `fill_action`。
5. 把 coverage 中 mapped 项与 element_id 对上；实际模板中有、索引没有的栏目（如 02 号“当事人信息”）也要建 element，不得因索引没列就跳过。使用适配器时：从 `adapter-element-stub.json` 复制字段骨架（element id 形如 `EM-Fxxx`，与 coverage 的 element_id 对应），把 `status: "TODO"` 改为 `filled` / `not_applicable` / `pending_verification`，补 `raw_value`/`value`/`clean_id`；`manual_blocks` 中的当事人块按实际模板人工建 element。
6. 运行草稿校验：
   ```bash
   python scripts/validate_pack.py --pack handoff.json --stage draft
   ```
   修正结构性错误后再进入 S3。

## 硬规则

- 不删/不改/不合并官方模板栏目；即便 KAI 03 传统版式不写“证据清单”，要素式模板有该栏就必须处理（填/不适用/待核实）。
- 不使用 ghost 坐标作为写入目标；不凭记忆写坐标。
- 叙述文字标 `prose`；不得用 `structured` 逃避 humanizer；校验器会拦截超长 structured。
- 模板匹配不唯一/无匹配时，交用户确认完整案由；不得猜模板。
- 用户提供模板时：记录路径/hash/来源，仍先实查结构；不得改用户原件。

## 输出

`template-map.json`、`adapter-element-stub.json`（如适用）、完整 `element_map`、`declared_coverage`、`gaps`（如有）。
