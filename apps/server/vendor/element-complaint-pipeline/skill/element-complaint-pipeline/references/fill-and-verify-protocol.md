# 填充与校验协议（fill-and-verify-protocol）

> 填充只做“搬运”，不做判断、不改内容。所有要写入的文字都已由 KAI 定稿并完成 humanizer 清洗确认。

## 1. 填充前检查（S5 入口）

1. `validate_pack.py --pack handoff.json --stage fill_pre` 必须通过；
2. `fill.plan_file` 已存在并已登记进交接包（`adapter.py fill-plan --update-pack`；手写 plan 需显式写 `fill.plan_file`）；模板 sha256 与交接包、fill-plan 一致；
3. fill-plan 覆盖交接包中所有 `fill_action != none` 的要素（脚本强制）；
4. 原模板位于 `assets/`，工作副本与输出文件绝不得等于原模板路径。

## 2. 声明式填充计划（fill-plan.json）

```json
{
  "schema_version": "1.0.0",
  "template": {"file": "assets/02-民间借贷纠纷民事起诉状.docx", "sha256": "<64位>"},
  "copy": "loan_working.docx",
  "output": "loan_filled.docx",
  "pretick_policy": "clear_all",
  "actions": [
    {
      "id": "P001",
      "element_id": "EM-001",
      "table": 3, "row": 2, "col": 1,
      "action": "set_cell",
      "expected_before": "",
      "lines": ["2024年3月1日，原告与被告签订《借款合同》……"]
    },
    {
      "id": "P002",
      "element_id": "EM-010",
      "table": 2, "row": 7, "col": 1,
      "action": "replace_run",
      "find": "是□",
      "value": "是☑"
    },
    {
      "id": "P003",
      "element_id": "EM-011",
      "table": 4, "row": 4, "col": 2,
      "action": "replace_para",
      "find": "合同约定：",
      "value": "合同约定：……"
    }
  ]
}
```

（示例中的坐标与内容仅示意；实际以该案 `template-map.json` 为准。）

### 支持的动作

| action | 作用 | 约束 |
|---|---|---|
| `replace_run` | 在单个 run 内替换 `find` → `value`，保留原格式 | `find` 必须在同一 run 内；跨 run 改用 `replace_para` |
| `replace_para` | 整段替换（段内含 `find`），保留该段其他格式 | 不得把整段法定标签替换掉（value 须保留标签或按原模板语气） |
| `set_cell` | 整格自由文本覆盖（空填写格/说明格） | 必须写 `expected_before` 且与实际完全一致；清空标签格会被拒绝 |
| `tick_text` | 机制 A：正文字符 □ → ☑，`label` 指定选项 | 选项须在 run 文本中；不跨 run |
| `tick_text_all` | 机制 A：把单元格内所有属于指定选项的 □ 全部置 ☑ | 适配器对纯勾选格的默认动作；同一单元格重复选项按同一选择处理 |
| `tick_sym` | 机制 C：Wingdings `w:sym` 00A8 → 00FE，`label` 为选项文本 | 仅按 `probe_checkboxes.py` 判定为 C 的模板 |
| `skip` | 追加 `/`（不适用） | 单元格已有数据时可能不追加；失败需改用手工填 `/` 的 replace 动作 |
| `clone_row` | 声明式结构扩容：复制 `source_row` 并插入到 `insert_after_row` 之后（如多代理人的代理人信息行） | 仅由 `apply_fill_plan.py` 在填充动作之前执行；源行/目标行须存在；基线快照在克隆之后取；后续动作坐标必须已按插入行偏移 |

其他约束：

- **只准写 `element_map` 对应的唯一单元格**；ghost 坐标被脚本拒绝；
- **不得在 fill-plan 里写删除行/列、改表头、合并单元格的指令**（脚本也不支持）；
- 每个 `element_id` 对应动作的值必须来自交接包；`apply_fill_plan.py` 会核对“值在填后单元格中完整出现、受保护符号零缺失”；
- 官方空白模板默认 `pretick_policy=clear_all`（清掉 09/13/46/48 的示例预勾），用户模板设为 `keep` 前必须人工确认；
- 当事人/代理人信息块（adapter `manual_blocks`）可由交接包 `party_info` 预置：`adapter.py fill-plan` 自动追加 `replace_para` 动作（ID `M001...`，无 `element_id`），`postfill_audit.py` 核对预置值；详见 `references/party-info.md`；
- 样式来自 `discover_template_style`，`set_cell` 后自动 `ensure_font`，不手写字体。

## 3. 执行

```bash
python scripts/apply_fill_plan.py --plan fill-plan.json --pack handoff.json \
  --update-pack --report fill-report.json
```

脚本行为：安全拷贝模板 → 清理示例预勾 → 自动发现样式 → 逐动作执行 → 保存工作副本/输出 → 复核原模板 hash 未变 → 比较填前/填后全部单元格（只允许声明目标变化）→ 检查结构（表/行/列）未变 → 检查每个 element 的值与受保护符号 → 回写 `fill` 字段并置 `status=filled`。

**任何意外变化、ghost 目标、值缺失、受保护符号缺失都会中止，不会生成“半成品交付”。**

## 4. 填充后独立复核（S6）

```bash
python scripts/postfill_audit.py --pack handoff.json --out audit-report.json
```

逐项检查：

- 原模板 hash 与交接包一致（模板只读）；
- 每个 filled 单元格实际包含其 value，且受保护符号零缺失；
- 每个 not_applicable 单元格含 `/` 且 notes 有理由；
- 每个 pending_verification 单元格含“待核实”；
- checkbox 单元格有勾选痕迹（`☑` 或 `w:char="00FE"`）；
- 空标签扫描（“姓名：”后面空白等）输出 warning；
- 叙述文本 AI 残痕复查：strong=0 才通过；warning 逐条复核。

复核结果写回交接包 `fill.audit`，并把报告交律师；然后更新 `delivery` 并运行 `run_pipeline.py --pack handoff.json --stage S6 --finalize`（推荐，候选副本验证后原子提交），或手动运行：

```bash
python scripts/validate_pack.py --pack handoff.json --stage final --out gate-receipt.json
```

手动路径失败时校验器只写 `gate-receipt.failed.json`，不会把失败结果写到正式回执路径（旧正式回执会改名为 `gate-receipt.superseded-*.json`）；此时必须把 `status` 改回 `blocked`、`delivery.ready=false`。`run_pipeline --finalize` 会自动做这件事并归档旧正式回执。

## 5. 传统式模式（非官方模板文书）

适用于 KAI 04–08（答辩状、证据目录、质证意见、代理意见、上诉状等）或 67 类以外的文书：

1. 仍从 KAI 唯一真源出稿；
2. **同样必须**按 S4 对每个 document section 生成已确认 clean record；
3. 按 KAI 的 `Word排版规范.md` / `md2word_converter.py`（只读引用）转换；输出文件路径写入 `document.output_path`；
4. 运行 `postfill_audit.py`（traditional 分支）核对文本与受保护符号，写 `document.audit.status=pass`；
5. `validate_pack.py --stage final` 通过后方可交付。

传统式模式不经过官方模板填充，但 humanizer 强制门禁、质量门禁、终检完全一致，**不得以“不是要素式”为由跳过**。

## 6. 失败处理

| 现象 | 处理 |
|---|---|
| fill-plan 与 pack 值不一致 | 回 S4 更新 clean record / 回 S3 改映射；不得改成品 |
| 模板 hash 变化 | 重新路由，重建 template-map 与 coverage；旧 fill-plan 作废 |
| ghost 目标/单元格结构变化 | 重新 `dump_template_map.py`；只使用唯一坐标 |
| 受保护符号缺失 | 回 S4 重新清洗，重新确认；不得手工改回数字后继续 |
| 意外单元格变化 | 中止；删除工作副本，修 plan 重跑；不得手工修 Word |
| 终检 strong AI 残痕 | 回 S4 重新清洗；不得只在终检报告里标注“接受” |
| 终检失败 | `run_pipeline --finalize` 自动记 `blocked`、`ready=false`，错误见 `gate-receipt.failed.json`；修好后重跑 `--finalize`。不得留 `verified` 或把失败回执当正式回执 |
