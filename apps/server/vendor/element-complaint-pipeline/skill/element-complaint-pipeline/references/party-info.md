# 当事人 / 委托诉讼代理人信息块预填（party_info）

> 适用：`element` 模式 + 已审查适配器模板（02/04/14/05/15/06）。当事人、代理人信息属于结构化身份信息，不是叙述性文本；不进入 `element_map`、不要求 humanizer 清洗记录，但由 `postfill_audit.py` 做机器核对。

## 1. 用途

官方要素式模板的当事人（自然人/法人、非法人组织）和委托诉讼代理人信息块在适配器中列为 `manual_blocks`，`element_map` 不覆盖。可在交接包中预置 `party_info`，由 `adapter.py fill-plan` 自动生成 `replace_para` 动作，在保留全部官方标签与勾选项的前提下预填姓名、性别、出生日期、证件信息、单位信息、代理人及授权等。

## 2. 数据格式（`party_info.json`）

```json
{
  "parties": [
    {
      "role": "原告", "kind": "natural",
      "name": "张三", "gender": "男", "birth_date": "1980-03-05",
      "ethnicity": "汉族", "employer": "某公司", "position": "经理", "phone": "13800000000",
      "address": "某省某市某区某路1号", "residence": "同户籍地",
      "id_type": "居民身份证", "id_number": "110101198003050011"
    },
    {
      "role": "被告", "kind": "legal",
      "name": "某有限公司", "address": "某市某区某大厦10层", "register_place": "同住所地",
      "legal_rep": "李四", "position": "执行董事", "phone": "13900000000",
      "credit_code": "91110000MA00000000", "org_type": "有限责任公司", "ownership": "民营"
    }
  ],
  "agents": [
    {"name": "王五", "unit": "某律师事务所", "position": "律师", "phone": "13700000000", "authority": "特别授权"}
  ]
}
```

- `role`：`原告` / `被告` / `第三人`；`kind`：`natural`（自然人）或 `legal`（法人、非法人组织）。同一 `role+kind` 可填多项（按数组顺序填充）；超出模板现有块数时自动克隆对应当事人行（是否可克隆见第 4 节限制）。
- 自然人字段：`name`、`gender`（男/女）、`birth_date`（`YYYY-MM-DD`、`YYYY/MM/DD` 或 `YYYY年M月D日`，自动规范为“YYYY年M月D日”）、`ethnicity`、`employer`、`position`、`phone`、`address`、`residence`、`id_type`、`id_number`。
- 法人字段：`name`、`address`、`register_place`、`legal_rep`、`position`、`phone`、`credit_code`、`org_type`（一个类型或类型数组，必须在可选类型清单内）、`ownership`（可含 `国有`/`控股`/`参股`/`民营`）。
- 代理人字段：`name`、`unit`、`position`、`phone`、`authority`（`一般授权`/`特别授权`）。
- `agents` 键缺省：代理人信息块保持空白（人工填）；`agents: []`：在代理人块勾选“无”；非空数组：按顺序逐个填写代理人，超过模板现有块数时自动克隆代理人信息行（见第 4 节“多代理人扩容”）。
- 未提供的字段保持模板原空白，不做编造；`postfill_audit` 会把空白标签作为 warning 列出，供人工补填。

## 3. 使用方式

```bash
PY="<本机 Python 3.9+ 解释器路径>"   # 用 DSH 自带运行时或系统 python；按运行环境填写

# 初始化时预置
$PY scripts/init_pack.py --case-dir <案件目录> --case-name <案件名> --cause <案由> --mode element \
  --kai-draft <KAI底稿> --party-info party_info.json

# 已有交接包：写入/更新 party_info（校验通过才写入）
$PY scripts/party_info.py set --pack <pipeline>/handoff.json --info party_info.json --update-pack

# 可选：预览将生成的 manual_blocks / clone_row 动作
$PY scripts/party_info.py plan --pack <pipeline>/handoff.json --out party-plan.json

# 生成 fill-plan（自动并入 29 个 element 动作 + 当事人/代理人块动作）
$PY scripts/adapter.py fill-plan --pack <pipeline>/handoff.json --copy work.docx --output filled.docx \
  --out <pipeline>/fill-plan.json --update-pack

# 之后照常 S5 填充 + S6 审计/终检
$PY scripts/apply_fill_plan.py --plan fill-plan.json --pack handoff.json --update-pack --report fill-report.json
$PY scripts/postfill_audit.py --pack handoff.json --out audit-report.json
$PY scripts/validate_pack.py --pack handoff.json --stage final --out gate-receipt.json
```

`adapter.py fill-plan --update-pack` 会把 `fill.plan_file` 登记进交接包（S5 `fill_pre` 的前置）。`manual_action_count`（含克隆动作）与 `party_report`（匹配到的信息块、未匹配当事人、`clone_actions`、warnings）仍在输出中。

**错误处理**：`party_info` 非法（如 `gender` 非“男/女”）、`template_map_file` 缺失或无法读取时，`adapter.py fill-plan` 会输出 JSON 错误并以非零退出，**不写 `--out` 计划、不回写 pack**；不要把 warning 当作成功，先修 `party_info`/模板映射。合法的 `unmatched_parties`（含要素填写区表格只填首个的限制）仍为 warning，不导致失败。

## 4. 行为与边界

- 块定位：按模板实际结构，以信息块左侧标签单元格识别角色与类型（含 04 第三人法人被拆到后续表格的“类型/所有制性质”续接单元格）；不依赖适配器 `manual_blocks` 列表的完整性。
- 多代理人/多当事人扩容：模板现有代理人信息块不足以容纳 `agents` 时，按官方模板“多委托诉讼代理人可复制粘贴扩容”的说明，生成 `clone_row` 声明式动作，把代理人信息行克隆并插入，再逐个填写；同一 `role+kind` 的多个当事人同样克隆对应信息行（含 04 第三人法人的续接块），生成的动作坐标均按插入行做偏移。限制：若当事人信息块所在表格同时承载 `element_map` 要素填写区（如 05 的被告法人行、02/04/14/15/06 的第三人法人块），克隆会使要素坐标错位，此时第 2 个起不自动扩容，只在 `party_report.warnings`/`unmatched_parties` 中明确提示并仅填充首个当事人，需手工复制或另附页。`apply_fill_plan.py` 先执行全部 `clone_row`、再以克隆后的结构为基线校验其余填充动作，因此克隆行之外不允许任何未声明变化。
- 动作：每个需要填写的文本段落生成一个 `replace_para`（`find` 为原文段落，`value` 为保留官方标签的新段落）；动作 ID 为 `M001...`，不带 `element_id`。
- 勾选：性别、代理人“有/无”、代理权限、法人类型、所有制性质通过把对应 `□` 换成 `☑` 实现；不删除其他选项。
- 模板 sha256 校验、结构校验、只允许声明单元格变化等 `apply_fill_plan.py` 原有硬约束继续生效；原模板不被覆盖。
- 审计：`postfill_audit.py` 新增 `party_info` 块：核对每个已提供的姓名/单位/证件号/电话/地址/类型/授权等确已写入对应单元格（`☑` 标记一并核对），输出空标签 warning 与未匹配 warning；缺失值使 audit 失败。
- 校验：`validate_pack.py` 从 draft 起校验 `party_info` 结构；`final` 依赖独立审计结果。
- 脱敏：`redact_export.py` 会自动把 `party_info` 中的当事人/代理人姓名、法定代表人、证件号、电话、住所地/经常居住地纳入脱敏词并同步处理导出 docx。
- 不适用：当事人信息块所在表格含要素填写区的多当事人（仅自动填充首个并警告，需手工扩容，见上）、非适配器模板（无适配器时需人工处理当事人块）。
- 预置信息应来源于 KAI 02/03 或案卷（身份证、营业执照、委托手续）；姓名、证件号、金额类字段受受保护符号/事实一致性约束，不得凭空编造；缺材料留空并在 S4/S6 由律师补填或显式标待核实。
