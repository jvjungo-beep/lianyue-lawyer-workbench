# 模板路由与要素映射（template-routing-and-mapping）

## 1. 模板实况（2026-12-17 实查）

本技能 `assets/` 共 **67 份 .docx**，全部为官方 67 类（《最高人民法院 司法部 中华全国律师协会关于印发部分案件起诉状答辩状示范文本的通知》，法〔2025〕82 号）；旧版模板已按要求移除。

实查结果（`references/template-inventory.json`）：67 份中正文方框机制 A 65 份；`07-信用卡纠纷民事起诉状` 为机制 B（Wingdings 2 + £）；`10-证券虚假陈述责任纠纷民事起诉状` 为 A+C 混用；`09、13、46、48` 含示例性预勾 `☑`（分别 1、1、2、1 处）。声明要素项最少 4 项、最多 44 项。

## 2. 路由规则

1. 取案由前先确认 **KAI 02 的案由结论**；不得用 `detect_case_type` 的正则结果覆盖 KAI。
2. 用 `scripts/route_template.py --cause <案由> --out route.json --coverage-out coverage.json` 调 `find_template()`；禁止手写模板路径。
3. 命中不唯一（如“垄断”有民事/行政两份）或无命中：把候选交给用户确认完整案由；仍无匹配则改走传统式模式（mode=traditional）或由用户提供模板。
4. **用户上传模板优先于官方库模板**（与 element-complaint-filler 一致）：记录用户模板路径、sha256、来源与理由，并完成同样的结构实查与栏目完整性校验；不得改动用户原文件。
5. 不使用 67 类以外的自造“要素式”版式。
6. **用户自带模板**：`init_pack.py --template-file <路径>`。此时 `matched_by` 为 `user_template`，`sections` 与 `declared_coverage` 为空，不走索引 coverage；仍必须生成 `template-map.json`、通读实际结构后才把 `labels_reviewed` 置 true，并遵守同样的不删栏目、不覆盖原件、填充后校验规则。
7. 本技能只保留 67 类官方模板，不再接受旧版模板作为内置路由目标。

## 2.1 高频模板适配器（v1.1.0 新增）

已为 02 民间借贷、04 买卖、14 租赁、05 劳动、15 建设工程、06 交通事故制作一次性审查、每案复用的适配器：

- 文件：`references/template-adapter-{02,04,14,05,15,06}.json`；
- `fields[]`：官方索引要素 → 实际值单元格（`template_ref`）→ 动作（`set_cell` 或 `tick_text_all`）；`expected_before` 记录原单元格文本；勾选字段附带 `options`；
- `coverage[]`：索引要素逐项 mapped，和 `field_ids` 对应；
- `manual_blocks[]`：当事人/代理人信息块坐标（adapter v1 不自动生成这些字段，仍按 `template-map.json` 填写）；
- `review_status` 为 `reviewed`，`sha256` 与模板绑定。

使用方式：

- `init_pack.py` 路由到上述模板时会自动加载适配器，写 `adapter-element-stub.json` 并用适配器 coverage；`--no-adapter` 可关闭；
- `adapter.py stub --num NN` 生成 element_map 骨架；`adapter.py fill-plan --pack handoff.json --out fill-plan.json` 按适配器把已 filled 的 element_map 转为动作（仅生成 filled 状态；not_applicable/pending 需人工处理）；
- `adapter_builder.py --nums 2,4,14,5,15,6 --force` 可在模板更新后重建（生成后仍须复核 `review_status`）。

**v1 边界（如实记录）**：六份模板均为勾选机制 A；适配器只为纯勾选单元格生成 `tick_text_all`，混合单元格用 `set_cell` 由定稿文本整体替换值单元格（必须保留单元格内要求的标签/勾选标记）；当事人块不自动映射；`tick_text_all` 只按选项字面精确 tick，重复选项按同一选择处理。所有六份适配器已通过项目仓库的适配器干跑回归（`tests/test_adapters.py`，`validation/002_adapters_test.txt`；均为项目开发记录，未随技能安装）。

## 3. 实查模板结构（必做）

`python scripts/dump_template_map.py --cause <案由> --out <pipeline>/template-map.json` 输出：

- 段落与样式；
- 每张表的行/列、每个单元格坐标、是否 ghost（合并单元格的重复引用）；
- 单元格文本与 pStyle；
- 勾选机制探测（A/B/C、示例性预勾、`●` 项目符号）；
- 自动发现的字体与样式 ID。

**索引只能当索引，不能当模板真身。**实查可见：官方索引对某些模板的 section/item 抽取有噪声或遗漏（例如 02 号实际模板含“当事人信息”块，但索引 02 号只列了 4 个 section）。因此：

- `declared_coverage` 负责对索引声明项逐项交代去向（含 `not_in_template`）；
- 实际填充与栏目完整性以 `template-map.json` 和模板原件为准；
- `template.labels_reviewed=true` 只有在你逐块读过实查结构后才能置 true。

## 4. 要素映射（element_map）

每个将要写入模板的内容单元格建一个 `element`：

```json
{
  "id": "EM-003",
  "section": "诉讼请求",
  "item": "1. 本金",
  "template_ref": {"table": 2, "row": 3, "col": 1},
  "content_type": "prose",
  "status": "filled",
  "value": "（清洗后文本）",
  "raw_value": "（KAI 原文）",
  "clean_id": "CL-0003",
  "fill_action": "replace_para",
  "notes": ""
}
```

### 4.1 字段规则

| 字段 | 规则 |
|---|---|
| `template_ref` | 使用 `template-map.json` 中第一个出现的唯一单元格坐标；ghost 坐标不得作为写入目标 |
| `content_type` | `prose`＝叙述性文本（诉请说明、事实、理由、请求依据说明等），必须走 humanizer；`structured`＝姓名、日期、金额、证件号、地址等短字段，受保护但不走 humanizer；`checkbox`＝勾选项；`not_applicable`＝填“/”；`pending_verification`＝待核实 |
| `raw_value` | prose 必填，必须与 KAI 底稿原文一致；清洗前不动 |
| `value` | 最终要写入模板的文本；清洗前可先等于 raw_value，清洗确认后由 write_back 回写为 cleaned |
| `clean_id` | prose 清洗后必填，指向一条已确认 clean_record；其他类型为 null |
| `status` | filled / not_applicable / pending_verification |
| `fill_action` | replace_run（保留原 run 格式）、replace_para（整段替换）、set_cell（整格自由文本，须写 expected_before）、tick_text / tick_sym（勾选）、skip（标记不适用）、none（不写） |
| `notes` | not_applicable 必写理由；其他情况记录坐标来源或异常 |

**防止绕过 humanizer**：叙述性文字不得标成 `structured`。校验器会拒绝“长度超过 100 字或含句号/分号”的 structured 值。

### 4.2 官方索引覆盖（declared_coverage）

`init_pack.py` 会按索引生成 coverage 骨架。逐项填：

- `mapped`：交给某个 element（填 element_id）；
- `not_applicable`：本案不适用（在 element 里填“/”并写理由）；
- `pending_verification`：待核实；
- `not_in_template`：索引抽取与实际模板不一致或该项不在当前模板中（必须写 note 说明依据的单元格/段落）。

不得留 `pending`。

### 4.3 不静默留白

- 模板上每个有标签的正式栏目，最终单元格必须是：有值、`/`、或 `【待核实：…】`。
- 不允许出现“标题有了、后面空着”或“模板提示语还在、但本案内容没填”。
- 填充后 `postfill_audit.py` 会扫描空标签并给 warning；必须逐条处理或在记录中说明。

## 5. 02 号模板映射示例（民间借贷纠纷民事起诉状）

实查坐标（来自 `template-map.json`）：

| 官方栏目 | template_ref | 可用的 fill_action |
|---|---|---|
| 诉讼请求·本金 | table 2, row 3, col 1 | replace_para / 多段 replace_run（保留“截至…尚欠本金…”） |
| 诉讼请求·利息 | table 2, row 4, col 1 | replace_para / replace_run + tick_text（是否请求支付至实际清偿之日止） |
| 事实与理由·合同签订情况 | table 3, row 2, col 1 | set_cell（该格为空填写格，须写 expected_before） |
| 事实与理由·证据清单 | table 4, row 5, col 2 | set_cell / replace_run（可另附页） |
| 对纠纷解决方式的意愿 | table 4, row 7, col 1 / table 5, row 0, col 1 | tick_text（了解/不了解、是/否） |

当事人信息（table 0/1）是实际模板中存在的栏目，但索引未单列；必须按 `template-map.json` 实际标签填写，不能因为索引没列就跳过。

## 6. 已知陷阱（来自 element-complaint-filler 实战）

1. **ghost 单元格**：合并单元格会以多个坐标指向同一个 cell；只能写首个唯一坐标（`is_unique_cell` 校验，填充器会拒绝 ghost 目标）。
2. **勾选三机制并存**：A 正文 □（`cell_tick`）、B Wingdings 2 + £（改文本时保留 run 字体）、C `w:sym`（`tick_sym` 改 00A8→00FE）；动手前运行 `probe_checkboxes.py`，不得假设。
3. **示例性预勾**：`09/13/46/48` 自带 ☑；官方空白模板的预勾属于示例，填充器默认 `pretick_policy=clear_all` 清掉；如为用户模板，先确认再用 `keep`。
4. **字体/样式各不相同**：必须先 `discover_template_style`，禁止硬编码“仿宋”；新增内容才 `ensure_font`，已有数据走继承。
5. **不得改模板格式**：只改目标单元格文本；不能删行/列、改表头、合并单元格、改 pStyle。
6. **数字型 pStyle**：部分模板用数字型样式 ID（如 27 号）；以 `discover_template_style` 和 `template-map.json` 为准。
7. **官方模板版本**：本技能 `assets/` 与 `67类示范文本索引.json` 必须保持 67 份一一对应；不要往 `assets/` 添加旧版模板。
