---
name: contract-review
description: 本地审查合同风险、按甲方或乙方视角提供修订建议、比较合同版本、生成 Markdown/HTML/Word 审查底稿及带修订痕迹的 Word 副本。支持按清单提取脱敏语料。用于合同审查、合同风险、条款修改和合同版本对比；不用于诉讼案件全流程分析。
version: 3.4.1
agent_created: true
author: 周海沺律师
craft-toolchain: rust+go
craft-source: skill-crafting
metadata:
  os: ["win32"]
---

# 合同审查

将规则筛查、人工法律审查和实际文件修改分别记录。当前规则库有21类筛查规则；14类合同类型档案提供人工专项清单；**另固定输出两项独立审查（不依赖关键词命中）**：权利义务审查与违约责任可操作性审查，每个检查点带证据和未审边界。评分是规则筛查指标，不是法律结论或签约许可。

## 任务与必读资源

| 任务 | 必读资源 | 用途 |
|---|---|---|
| 任意合同审查 | `references/contract_templates.md`、`references/registry.md` | 规则含义、模式边界、人工核验范围 |
| 全部或部分修改 | `references/standard_clauses.json`、`references/revision_contract.md` | 标准全文及修订计划契约 |
| 法条核验 | `knowledge_base/README.md` | 来源状态、线下核验与更新边界 |
| WPS/Word修订与批注 | `references/wps_compatibility.md` | 显示设置、验证状态与交互验收边界 |
| 部署、能力探测 | `references/runtime.md` | 解释器、依赖与启动方法 |
| 语料提取 | `corpus/INDEX.md` | 纳入清单、数据存放及隐私约束 |

## 产出物资产绑定表

| 产出物 | 策略 | 方法 | 模板/实操 | 规范 | 衔接 |
|---|---|---|---|---|---|
| 审查底稿 | 规则筛查+四维人工核验 | scripts/risk_engine.py | references/contract_templates.md | references/registry.md | scripts/report_writer.py |
| 修订版与清洁版 | 原件保护、完整句段及原文指纹 | scripts/revision_plan.py | references/revision_contract.md | references/registry.md | scripts/docx_redliner.py |
| 比较报告 | 在原文上计算差异，导出时脱敏 | scripts/compare.py | 新增/删除行及条款差异块 | references/registry.md | scripts/file_parser.py |
| 存量台账 | 通用视角筛查，人工确认履行状态 | scripts/risk_engine.py --batch | 固定10列CSV | references/registry.md | 项目独立输出目录 |
| 项目语料 | 显式清单+固定类别摘要 | scripts/corpus_refresh.py | corpus/INDEX.md | references/registry.md | 技能外项目数据目录 |

## 工作流程

1. 获取本次合同、审查立场、模式和合同类型。沿用用户在本次任务中已经明确的回答；只有缺失或含糊时询问。无法指定立场时使用通用并标明。默认模式 full-fix 表示为圈内风险生成修订建议，不表示所有建议都能自动写入文件。自动判型应向用户说明实际命中依据，混合类型保留候选供复核。
2. 读取必读资源，按 `references/runtime.md` 确认所需格式能力。处理文件在本地完成，审查脚本不联网、不上传合同。
3. 按以下命令生成底稿。输入原件和已有输出受写入门禁保护；使用新输出名，重跑不覆盖已有成果。
4. 查看两项独立审查清单（`clause_reviews`）与法律核验状态：权利义务逐项看是否定位、双方覆盖、对等、可履行、对应责任；违约责任逐项看违约情形→责任主体→责任方式→金额/计算公式→起算日→上限→催告/解除/举证。未约定不等于无责任：回答同时列出法定违约责任候选依据并标待核验；未审项（主体、附件、谈判背景、Word/WPS 桌面）必须显示为灰/待人工。每个 D 类要点另行人工核验，不把机器输出当最终裁断。
5. 修改模式调用条款库解析器，优先取适用的标准全文。输出修订来源、版本及指纹。缺少适用条款时用带来源标识的引擎建议；不得伪称取自标准库。个案适配需要核对交易、角色、条款作用范围及占位字段。
6. DOCX 的 B/C 模式可生成三件套。查看每项 applied/appended/skipped。写回后自动回读最终可见文本与计划比对；复杂格式和人工语义判断仍需审阅。新增、删除标记及原始视图可用于核对保留区域。
7. 将实际写回、未执行项及原因并入报告。A模式不含修订全文；B模式圈外保持原文；法律未核实项不输出确定法条结论。最终答复附：角色/模式/类型及依据、筛查指标、风险与人工专项结论、写回状态、输出链接及“仅供参考，重大合同请咨询执业律师”。

## 命令

Windows 推荐使用启动器，自动选择有 Word 依赖的解释器，也可通过 CONTRACT_REVIEW_PYTHON 指定：

```powershell
& '<技能目录>\scripts\run.ps1' --file '合同.docx' --role 乙方 --mode risk-only --format markdown --out '风险底稿.md'
& '<技能目录>\scripts\run.ps1' --file '合同.docx' --role 乙方 --mode partial --fix-items 'A2,B1' --format markdown --out '部分修改底稿.md' --emit-docx
& '<技能目录>\scripts\run.ps1' --file '合同.docx' --role 甲方 --mode full-fix --format json --out '全部修复底稿.json' --emit-docx
```

已经选择有依赖的 Python 后，可直接执行脚本：

```text
python scripts/risk_engine.py --text "完整合同文本" --role 乙方 --type "服务与承揽类" --format html --out 新报告.html
python scripts/compare.py --old 旧合同.docx --new 新合同.docx --format markdown --out 新差异报告.md
python scripts/risk_engine.py --batch 项目合同目录 --out 新台账.csv
```

--file/--text/--batch 互斥；--out 在 JSON/MD/HTML/DOCX 均生效。--batch 对立场、修复圈定、类型覆盖、写回等不兼容参数明确报错，不静默忽略。解析失败或参数冲突使用非零退出码。

## 三种模式与写回

| 模式 | 报告 | 写回 |
|---|---|---|
| risk-only | 风险线索、核查建议和法律状态，无修订全文 | CLI和函数入口均拒绝写回 |
| partial | 拟修订区及按要求保留区，圈外不含修订文 | 仅圈内可执行项，圈外共享句段转人工 |
| full-fix | 各项拟修订全文与来源 | 执行位置和内容均可验证的项，其余明示未执行 |

修订版：有批注及修改痕迹。清洁版：在修订版基础上接受全部修订（最终稿）并去除所有新旧批注，不含 w:ins/w:del 修订痕迹或批注锚点，不开启修订跟踪。源文件保持不变。

写回目标使用正文完整句段的区间及指纹；证据关键词不直接充当替换区间。统计类、多条款组合、含占位字段、冲突位置先转待复核。人工适配后可提交 --revision-plan，格式见 `references/revision_contract.md`。**追加条款必须带锚点**：自动定位到正文最后一条实质条款之后、签名/签署日期/“以下为签约”/“以上为标准条款…以下附属条款”之前；同一段内嵌签名时先拆分段落再写回。目标与证据不一致、锚点指纹不符、圈外、原件已变更或内容缺失时拒绝执行。

当前写回对正文简单文本run生效；表格、已有修订/批注锚点、域、超链接、换行制表复杂run等目标转人工，并计入skipped。解析按顺序读取正文及表格的最终可见修订；文本框、图片、页眉页脚不作为正文完整性保证，遇到这类合同另行检查。

## 法律与评分

法条来源目录见 `knowledge_base/README.md`。本地快照存在不等于条号、现行效力及个案适用已核实，自动产物显示待核状态。法律更新可独立查询官方资料，不发送合同内容。核实之后由审查人员形成最终法律意见。

高/中/低规则权重为18/8/3，累计上限100；≥60高、30–59中、<30低。违约金规则保留历史ID penalty_high，但现含义为比例待核；30%总价筛选阈值只是业务提示，不能直接推出调减结论，不自动改为10%–20%。

## 发布维护

当前目录名 contract-review-3.4.1。版本、场景版本、registry标题、CHANGELOG顶条目和目录同步；历史变更记录保留原版本。规则与映射的数据源为 scripts/rules.py，解析与执行模块分别维护。项目语料不写技能目录，不因用户常规运行修改发布烙印。

```text
python scripts/test_lint.py
python scripts/skill_selftest.py
bin/skill-craft-verify.exe verify <技能目录> --file <技能目录>/SKILL.md
```

构建发布继续使用 Go stamp/package 与 Rust verify；运行时业务及回归使用 Python。发行前完成备份、功能回归、架构复查、stamp、严格verify及外部skill-guard审计。确定性测试不代替合同适用性与Word/WPS人工审阅。
