---
name: litigation-retainer-generator
description: Use when generating Chinese civil litigation, criminal defense, or legal-counsel engagement DOCX files from verified case facts and built-in templates.
---

# 诉讼委托材料生成器

## 核心价值

以确定性模板替换生成委托代理、刑事辩护及常年法律顾问签约材料，不用模型猜案件事实、费用、律师或日期。输入校验、DOCX 结构校验、内容核验和机器可读清单一并完成；`success=true` 只表示文件生成及技术校验通过，不替代律师法律审查和当事人签署。

## 闭环工作流

1. 从真实案件资料或采集表核对委托方、对方/在押人员、案由/罪名、代理阶段、律师和收费。缺失的必需事实必须询问，不得用占位文字冒充事实。
2. 明确案件类型、民事主体类型及收费类型。固定收费与半风险收费使用各自的结构化字段，费用描述不得与之矛盾。
3. 选择一至两名真实名册律师，职务只能是律师或实习律师。一名合法律师不产生第二名律师待办；电话等签署信息缺失列入 `pending_items`。
4. 运行生成器，检查返回的 `success`、`errors`、`files`、`manifest` 和 `pending_items`，再打开 DOCX 核对正文、表格、页眉页脚及签署栏。
5. 只有无生成错误、无残留占位符且必需事实已核实的结果才可进入交付；有错误或未通过内容校验的结果不得交付。

## 输入契约

- 通用：`case_type`、委托方、代理阶段、律师姓名/电话/职务、真实律师费金额。非交互 CLI 使用位置参数或 `--intake` 采集表。
- 民事：另需对方真实名称、具体案由及 `party_type=individual|organization`。不得默认“对方当事人”或虚构案由。
- 案号：只来自输入 `--case-no` 或案件资料的真实案号（如 `（2026）粤0305民初1234号`）；缺失时合同、授权委托书、律师事务所函内明确留空占位 `（案号：______）`，禁止编造或按年份推测。
- 多当事人（民事）：`parties` 逐人结构化 `{name, partyType, idNo?, creditCode?, legalRep?, legalRepPosition?, relationship?}`；CLI 用 `--party-N-name`、`--party-N-type`、`--party-N-id-no`、`--party-N-credit-code`、`--party-N-legal-rep`、`--party-N-legal-rep-position`、`--party-N-relationship`（N 从 1 连续）。授权委托书中逐人渲染（个人按身份证号、组织按统一社会信用代码与法定代表人），姓名不丢不并；含组织当事人即按组织分支渲染，且每个组织各出一份法定代表人身份证明。
- 刑事辩护：另需犯罪嫌疑人/被告人真实姓名和具体罪名；不得把委托人自动当作当事人，也不得生成“案件罪”。刑事案件不能风险收费。身份证号、联系电话、关系和监管场所未知时保留待核并提示。
- 半风险收费：`fee_type=semi-risk`，必须明确前期金额 `upfront_fee` 和风险比例 `risk_rate`。比例仅接受大于 0、不超过 100 的完整十进制数字，最多两位小数，可带百分号；前期金额必须大于 0，不能从旧描述猜回。
- 固定收费：金额必须大于 0；不与风险前期金额、风险比例混传。
- `legal_counsel`（常年法律顾问）：甲方组织名称、年度顾问费、顾问服务开始日、顾问服务结束日、顾问期限文字均为必填，不默认“壹年”。当前仅支持组织客户和固定年度顾问费。
- `--case-folder` 可另建案件目录；不加时只生成本批文书。既有输出默认不覆盖，`--overwrite` 只能由调用方明确使用。

## 条件分支

| 分支 | 必要特有条件 | 输出份数 |
| --- | --- | --- |
| 民事个人 + 固定收费 | `civil + individual + fixed` | 4 |
| 民事个人 + 半风险收费 | `civil + individual + semi-risk` | 4 |
| 民事组织 + 固定收费 | `civil + organization + fixed` | 5 |
| 民事组织 + 半风险收费 | `civil + organization + semi-risk` | 5 |
| 刑事辩护 | `criminal`，固定收费 | 4 |
| 常年法律顾问 | `legal_counsel`，组织客户、固定收费及明确期限 | 1 |

民事组织分支增加法定代表人身份证明和组织材料清单；法定代表人、职务、统一社会信用代码、案号或管辖法院未知时进入待补事项并在正文留空占位，不编造。组织当事人不止一位时，法定代表人身份证明按人逐份输出（文件名带当事人名称）。

## 执行方式

依赖 Python 3、`python-docx`；判决提取等扩展依赖见 `requirements.txt`。使用绝对脚本路径，路径和文本均作为独立参数传递：

```bash
python3 "$SKILL_DIR/generate.py" \
  --case-type civil --party-type individual --fee-type fixed \
  --lawyer-1-name "张律师" --lawyer-1-phone "13800000000" \
  --quiet --result-file "/tmp/retainer-result.json" \
  "张某" "李某" "买卖合同纠纷" "50000元" "一审"
```

常用开关：

- 采集与分支：`--intake`、`--case-type`、`--party-type`、`--fee-type`。
- 费用：`--upfront-fee`、`--risk-rate`。
- 律师：`--lawyer` 是律师1姓名兼容别名；正式字段为 `--lawyer-1-name`、`--lawyer-1-phone`、`--lawyer-1-title`、`--lawyer-2-name`、`--lawyer-2-phone`、`--lawyer-2-title`。
- 刑事补充：`--client-id-no`、`--client-phone`、`--client-relationship`。
- 常法：`--counsel-start-date`、`--counsel-end-date`、`--counsel-term`。期限文字会与起止日期做语义互核（壹年/六个月/半年/90天等），冲突直接报错，无法解析时进入待补项待人工确认。
- 案号与多当事人：`--case-no`；`--party-1-name`、`--party-1-type`、`--party-1-id-no`、`--party-1-credit-code`、`--party-1-legal-rep`、`--party-1-legal-rep-position`、`--party-1-relationship`（编号从 1 连续，跳号直接报错）。
- 按种类交付：`--document-kind civil_authorization` 只生成个人民事授权委托书，`--document-kind meeting_letter` 只生成会见信。可重复指定多个 `--document-kind`。需要整套时省略。按种类生成会检查所选分支是否支持该种类，并只报告所选文书的待补项。
- 调用集成：`--quiet` 抑制横幅但保留 JSON 标记，`--result-file` 同步写入完整结果。交付时根据 `manifest` 核对所选种类，向用户提供实际生成的 `.docx` 文件链接或附件。

要素式强制执行申请书是独立子流程：先生成律师核对稿，不推算生效日期、履行情况或执行期间。字段、确认门禁和命令详见 `references/execution-application.md`。入口示例：

```bash
python3 "$SKILL_DIR/generate.py" --execution \
  --elements "/path/elements.json" --supplement "/path/supplement.json" \
  --draft --output-dir "/path/output"
```

## 验收门槛

- 模板目录及 DOCX 清单必须与所选分支一致，文件可打开且为有效 DOCX。
- 替换后不得残留 `{{...}}`；合同必须含真实委托方，刑事合同必须含真实当事人及具体罪名。
- 文件种类、数量、角色和 `manifest` 必须一致；金额、比例、律师职务和常法期限来自已核验输入。
- 案号必须是真实值或明确占位；多当事人逐人渲染且姓名不丢不并。
- 常法期限文字必须与起止日期语义一致；冲突直接报错，无法解析时列入待补项待人工确认，不得静默取其中一个。
- 既有文件不静默覆盖。仍有 `pending_items` 时明确披露，正式签署前逐项补齐。
- 技术成功不等于法律审查完成；主体、请求范围、收费约定和签署版本仍需律师核对。

## 交付格式

- 民事个人：`01民事委托代理合同.docx`、`02民事授权委托书.docx`、`⭐当事人需提供的材料清单.docx`、`04律师事务所函.docx`、`06诉讼风险告知书.docx`。
- 民事组织：`01民事委托代理合同.docx`、`02民事授权委托书.docx`、`03法定代表人身份证明.docx`、`⭐贵公司需提供的材料清单.docx`、`05律师事务所函.docx`、`06诉讼风险告知书.docx`。
- 刑事：`01刑事辩护委托合同.docx`、`02刑事授权委托书.docx`、`⭐贵方需提供的材料清单.docx`、`04会见信.docx`。
- 常法：`01常年法律顾问服务合同.docx`，manifest 类型为 `legal_counsel_contract`。

`manifest` 的主要类型包括 `civil_contract`、`civil_authorization`、`legal_rep_certificate`、`law_firm_letter`、`litigation_risk_notice`、`criminal_contract`、`criminal_authorization`、`meeting_letter`，以及客户材料清单和常法合同类型。

`06诉讼风险告知书.docx` 为固定条款（律师确认的律所历史文件），不做占位符自动填充，委托人签章与签署日期由线下手签填写。执行申请子流程交付强制执行申请书、执行金额计算表、提取要素与来源 JSON、待确认事项与核对记录；其草稿不得直接提交。

## 输出契约（机器可读）

当前 `version` 为 `"1"`。结果同时通过 stdout 的 `---RESULT_JSON---` 段和可选 `--result-file` 返回：

```json
{
  "success": true,
  "version": "1",
  "output_dir": "/absolute/output",
  "files": {"01民事委托代理合同.docx": "/absolute/output/01民事委托代理合同.docx"},
  "manifest": {
    "01民事委托代理合同.docx": {"kind": "civil_contract", "role": "民事委托代理合同", "path": "/absolute/output/01民事委托代理合同.docx"}
  },
  "delivery_checklist": null,
  "case_dir": null,
  "pending_items": [],
  "errors": []
}
```

`files` 以输出文件名为键、绝对路径为值；`manifest` 每项含 `kind`、`role`、`path`。只有显式创建案件目录时 `case_dir` 才指向该目录。失败时 `success=false`，`errors` 给出原因，不能把空 `files` 当成成功交付。

## 失败处理

- 缺少必要事实、事实矛盾、金额/比例非法、职务非法或刑事案件使用风险收费：停止并指出具体字段，不写看似完整的文书。
- 模板缺失、DOCX 损坏、清单不一致、残留占位符或内容核验失败：返回错误，相关文件不得交付。
- Python 或依赖无法启动、结果 JSON 缺失、进程超时：由调用方报告执行失败，不自行假定文件已生成。
- `pending_items` 是可读待补清单，不应被忽略；`errors` 非空时不得伪报成功。重试前修正输入，不盲目重复同名覆盖。
