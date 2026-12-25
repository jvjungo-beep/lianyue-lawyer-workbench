---
name: element-complaint-pipeline
version: 1.12.0
agent_created: true
craft-toolchain: rust+go
craft-source: skill-crafting
description: 要素式起诉文书整合流水线｜把 kai-5.9.4 的法律判断与内容、element-complaint-filler-1.4.4 的 67 类官方要素式模板保真填充、humanizer-1.0.0 的法律场景受限清洗串成单向流水线。用于生成或改写要素式民事起诉状/自诉状/强制执行与国家赔偿等申请书、传统起诉状转要素式、按官方模板填表；也用于 KAI 04–08 传统式文书出稿。另含经内容审查保留的 35 份 retainer 模板（13 份委托材料 + 22 份民事诉讼程序性文书；来源 38 份中不纳入 A3/C4/C6 三份，D1 修正当事人变量方向）的离线占位符渲染（retainer_render.py，支持固定/半风险/全风险收费条款注入；程序性文书须显式选择；审查见 references/retainer-review.md）。触发词：要素式起诉状、要素式申请书、要素式表格、传统起诉状转要素式、填官方模板、用官方模板出稿、文书去 AI 味、清洗后交付、委托材料、委托代理合同、授权委托书、所函、程序性文书、财产保全申请书、调查令申请书、强制执行申请书。本流水线产出的所有写作文书产物在输出前必须经 humanizer 清洗并留痕（原文/改后/改动点），未清洗不得填充或交付；委托材料/程序性文书模板渲染件为固定模板文本+结构化字段，非 AI 生成叙述内容，不进入 humanizer/S0–S6（详见优先级第 14 条与 references/retainer-templates.md）。
---

# 要素式起诉文书整合流水线（element-complaint-pipeline）

## 1. 定位

本技能把三个源技能整合成一条**单向、可校验、可追溯**的文书流水线：

- **KAI 5.9.4**：法律判断、事实与要件、诉请设计、证据对应、引用核验；**内容唯一真源**。
- **element-complaint-filler 1.4.4**：按案由匹配 67 类官方要素式模板、取实际模板结构、保真填入并校验输出。
- **humanizer 1.0.0**：只做受限的语言清洗；**本流水线产出的所有写作文书产物在输出前必须经它**。

三层之间只通过 `handoff.json`（要素交接包）传递数据。源技能一律只读，本技能不修改其文件。

## 2. 触发条件

满足任一即应加载本技能：

- 用户要求起草或改写**要素式起诉状、自诉状、执行类申请书、国家赔偿申请书**等（最高法 67 类示范文本范围内）；
- 用户提供传统起诉状/旧文书，要求**转成要素式**或填入官方要素式表格；
- 用户要求**按官方模板出稿**，同时要求“去 AI 味”“清洗后交付”“出稿前润色但不得改事实/金额/法条”；
- KAI 04–08 的传统式文书（答辩状、证据目录、质证意见、代理意见、上诉状）需要**强制 humanizer 清洗后再输出**；
- 用户要求把 KAI 的办案成果落成正式可提交文书，且需要可追溯的清洗/质量/校验记录；
- 用户要求生成**委托材料**（民事/刑事委托代理合同、授权委托书、所函、法定代表人身份证明、材料清单、会见信）或**民事诉讼程序性文书**（财产保全、调查令、证据保全、先予执行、鉴定、延期、撤诉、变更/新增诉请、追加被告、撤回上诉、执行及保全配套、管辖异议、回避等申请书），使用 `references/retainer-templates.md` 的 retainer 模板渲染。

**不适用/降级**：非 67 类文书（或 KAI 04–08）走 `mode=traditional`，仍必须过 humanizer 与终检；本技能不替代 KAI 的案情分析、证据筛选或合同/刑事/行政专项技能。

## 3. 优先级规则（硬约束）

1. **内容唯一真源**：法律内容以 KAI 的 02/03（及 04–08）产物为准。外部旧文书必须先交 KAI 校对纳入办案记录，才能作为底稿。载体层、语言层不得补写事实、法条、案例或推理。
2. **本流水线产出的所有写作文书产物必须经 humanizer**：任何 prose 字段（含“无改动”字段）都要有一条已确认的“原文/改后/改动点”记录；没有已确认记录不得填充、不得回写、不得交付。传统式模式同样适用。
3. **官方模板栏目不可删**：不得为了套用 KAI 传统格式而删除、改名或合并官方要素栏目；不适用填 `/`，未知填 `【待核实：…】`，不得静默留白、不得编造。
4. **先质量检查，后清洗，再填充**：八个一致、反自认、引用核验与机器证据门禁（引用/证据编号/金额/日期）在填充前完成；缺口显式化。
5. **先清洗确认，后填充**：填充只搬运已确认的清洗后文字；填充后发现文字问题必须回 S4 重新清洗并重填。
6. **不得覆盖原模板**：先安全拷贝，填充后校验；原模板 sha256 不变、表/行/列结构不变、只有声明单元格变化。
7. **受保护符号零变化**：金额、日期、法条原文、证据编号、案号、引文、protected_terms 在清洗回写和模板填充前后必须机器比对一致。
8. **三源只读、版本固定**：kai=5.9.4、element_complaint_filler=1.4.4、humanizer=1.0.0；版本不符停在 S0，不改源技能文件。
9. **冲突回退**：内容冲突回 KAI，格式冲突以选定官方模板为准，语言冲突以 `humanizer-legal-override.md` 为准，缺口以“待核实”显式呈现。
10. **不得绕过终检**：只有 `validate_pack.py --stage final` 通过并产出 `gate-receipt.json`，才能声称“已验证/可交付”。`run_pipeline --stage S6 --finalize` 先在候选副本上验证，通过后才原子提交 `status=verified` 与 `gate-receipt.json`；失败则真实包记 `status=blocked`、`delivery.ready=false`，只写 `gate-receipt.failed.json`（旧正式回执改名为 `gate-receipt.superseded-*.json`），绝不留下新的 `verified` 或正式回执。
11. **法律术语锁与语义不变复核**：humanizer 清洗前须从 KAI 要件/诉请/证据中建立 `legal_terms`；清洗后同一字段中出现的法律术语必须保留（不得同义替换）；每条 clean record 还需 `semantic_review` 的 `show` 复核与 `confirm` 确认（有机器风险提示时须显式 `--acknowledge-flags`）；未确认不得 write_back。
12. **交付级别分级**：`delivery_level=internal` 允许已确认 open gap；`review` 不允许 open gap；`filing` 还要求 `quality_gate.evidence_checks=pass`（无警告）。终检回执分 `machine_evidence` 与 `lawyer_judgment`。
13. **工程闭环**：`write_back.py` 回写前自动快照，`rollback_write.py` 可恢复；传统式模式必须经 `traditional_output.py` 转换与 audit；脱敏导出用 `redact_export.py`，原始与脱敏副本隔离；case-level pack 用 `case_pack.py`；S0–S6 可用 `run_pipeline.py` 执行或核验，runner 不替代律师对法律判断与交付签认。`adapter.py fill-plan --update-pack` 负责把 `fill.plan_file` 登记进交接包（S5 `fill_pre` 的前置），非法 `party_info` 或缺失的模板映射会使它非零退出、不写计划、不回写 pack。
14. **retainer 模板渲染件的边界与适用性**：`retainer_render.py` 只做委托材料/程序性文书固定模板文本 + 结构化案件字段/收费条款的渲染，不进入 S0–S6 交接包，不适用 humanizer 清洗门；不得在渲染件中加入 AI 生成的叙述性正文，也不得借本模块规避 humanizer——如需改写模板正文、新增 AI 内容或融合 KAI 生成内容，必须走相应 humanizer/质量门流程。渲染件仍须律师核对排版、金额大小写、签署与授权内容。模板按审查后清单使用：程序性文书必须用 `--docs`/`--category` 显式选择（禁止无差别整组生成），并必须在 case JSON 填 `client_role`（委托方诉讼地位）与 `procedure_stage`（程序阶段）——渲染器按 manifest `review.client_roles`/`review.allowed_stages` 及多阶段模板的 `review.stage_roles`（阶段+角色组合）硬校验，缺失或角色/阶段不匹配即拒绝；法条引用已按 legal-verification 完成双源核验（2026-12-18，凭证见 `references/legal-verification/014_legal_receipts/`），B3/C1/A9/A1/ret-013 引用已修订；适用阶段/立场/地域与 warning 见 `references/retainer-review.md` 与 manifest `review`；不纳入的 A3/C4/C6 不使用（C4/C6 改走官方 67 类要素式模板）；v1.9.0 已按审查意见修订的部分委托材料（编号/利益冲突豁免/有效期/风险告知/收件人与地址/刑事仲裁机构/会见信引用）及 v1.10.0 法条核验修订见 `references/retainer-review.md` 第九、十节，修订后仍需律师按业务规范确认；v1.11.0 起程序性文书支持 `plaintiffs`/`defendants` 多当事人首部（数组项可为姓名或含 `details/address/phone` 的对象，单值含分隔符时自动拆分），报告只记录人数；`party_info` 支持同一角色+类型多个当事人在无要素填写区的表格自动克隆当事人行，受限于含要素填写区的表格（详见 `references/party-info.md`）；风险代理禁类案由由脚本拦截，最终以现行收费规定与律所合规判断为准。

## 4. 总流程（S0–S6）

```
S0 预检        → preflight.py；三源版本 + 67 官方模板 + Python 依赖
S1 内容接入    → KAI 01/02/03（或 04–08）；交接包 draft
S2 模板路由    → route_template.py + dump_template_map.py；高频模板加载 template-adapter-NN；element_map + coverage
S3 质量前置    → 八个一致 + 反自认 + 引用核验 + 缺口 + evidence_gate（引用/证据/金额/日期）；validate_pack --stage precheck
S4 humanizer   → 逐字段三段式 diff → 用户确认 → write_back；validate_pack --stage clean
S5 载体输出    → 要素式：fill-plan → apply_fill_plan；传统式：KAI 排版；validate_pack --stage filled
S6 终检交付    → postfill_audit + validate_pack --stage final + gate-receipt.json
```

各阶段必须按 `modules/` 对应模块执行：

| 阶段 | 模块 | 核心脚本 | 通过标志 |
|---|---|---|---|
| S0 | `modules/00_preflight.md` | `preflight.py`、`init_pack.py` | `preflight.json` pass |
| S1 | `modules/01_kai_content_source.md` | 解释器执行 KAI 技能；`init_pack.py` | KAI 底稿 + draft 包 |
| S2 | `modules/02_template_route_and_map.md` | `route_template.py`、`dump_template_map.py`、`adapter.py`、`validate_pack.py --stage draft` | 映射完整 |
| S3 | `modules/03_quality_precheck.md` | `evidence_gate.py`、`validate_pack.py --stage precheck` | `quality_gate.status=pass` 且 `evidence_checks.status=pass/warn`（filing 终检须 pass） |
| S4 | `modules/04_humanizer_clean.md` | `humanizer_diff.py`、`write_back.py`、`validate_pack.py --stage clean` | 全部 prose 已确认 |
| S5 | `modules/05_template_fill.md` | `apply_fill_plan.py`、`postfill_audit.py`、`validate_pack.py --stage filled` | 填充/结构/符号校验通过 |
| S6 | `modules/06_final_verify.md` | `postfill_audit.py`、`validate_pack.py --stage final` | 终检回执 pass |

## 5. 参考文件索引（任务 → 必读）

| 任务 | 必读 | 条件读取 |
|---|---|---|
| 架构、优先级、轮次、失败处理 | `references/pipeline-contract.md` | — |
| 交接包字段语义与生命周期 | `references/handoff-package.md`、`references/handoff-package.schema.json` | `references/handoff-package.example.json` 用于结构示意 |
| humanizer 法律场景逐类判定 | `references/humanizer-legal-override.md` | 源 `humanizer-1.0.0/SKILL.md` 用于 24 类原始定义 |
| 八个一致、反自认、引用核验、缺口 | `references/quality-gates.md` | KAI 源技能内的《八个一致文书质检》与《引用核验规范》 |
| 模板路由、官方结构实查、要素映射 | `references/template-routing-and-mapping.md`、`references/template-inventory.md` | `references/template-inventory.json`、`references/67类示范文本索引.md` |
| 高频模板适配器（02/04/14/05/15/06） | `references/template-adapter-02.json`、`template-adapter-04.json`、`template-adapter-14.json`、`template-adapter-05.json`、`template-adapter-15.json`、`template-adapter-06.json` | `scripts/adapter_builder.py`、`scripts/adapter.py` |
| 当事人/代理人信息块预填 | `references/party-info.md` | `scripts/party_info.py`、`scripts/adapter.py`、`scripts/postfill_audit.py` |
| 填充计划与填充后校验 | `references/fill-and-verify-protocol.md` | 模板原件、`template-map.json` |
| 委托材料/程序性文书模板（retainer） | `references/retainer-templates.md`、`references/retainer-review.md` | `retainer-templates/`（35 份纳入）、`references/retainer-templates.json`、`references/retainer-config.json` |
| 一页了解整合取舍、流转图、轮次 | `INTEGRATION-NOTES.md` | — |
| 官方模板原件 | `assets/*.docx` | 由 `templates-b64.json` 还原；`scripts/restore_templates.py check` |
| 案件级交接包 / 多文书 | `references/case-pack.md`、`references/case-pack.schema.json` | `scripts/case_pack.py` |
| 传统式模式转换与校验 | `references/traditional-mode.md` | `scripts/traditional_output.py` |
| 脱敏导出与留存 | `references/redaction-and-retention.md` | `scripts/redact_export.py` |
| 法条核验随附证据（014，随技能安装） | `references/legal-verification/README.md`、`manifest.json` | `references/legal-verification/014_legal_receipts/`（37 份凭证）、`014_legal_inventory.*` |

## 6. 产出物资产绑定表

| 产出物 | 策略 | 方法 | 模板/实操 | 规范 | 衔接 |
|---|---|---|---|---|---|
| 要素交接包 `handoff.json` | 分层交接契约 | `init_pack.py`、`validate_pack.py` | `handoff-package.schema.json`、`handoff-package.example.json` | `pipeline-contract.md`、`handoff-package.md` | KAI 内容 → 模板层 → humanizer → 终检 |
| humanizer 清洗记录（原文/改后/改动点） | 强制清洗门、可追溯 | `token_guard.py`、`humanizer_diff.py`、`write_back.py` | `clean-record-*.json/.md` | `humanizer-legal-override.md` | KAI 底稿回写、填充值来源 |
| 要素式文书（docx） | 官方模板保真 | `route_template.py`、`dump_template_map.py`、`adapter.py`、`apply_fill_plan.py`、`postfill_audit.py` | 67 份官方模板、`template-inventory.json`、6 份模板适配器 | `template-routing-and-mapping.md`、`fill-and-verify-protocol.md` | 受保护符号零变化、终检 |
| 高频模板适配器（6 份） | 一次审查、每案复用 | `adapter_builder.py` 生成、`adapter.py` 使用 | `references/template-adapter-02.json`、`references/template-adapter-04.json`、`references/template-adapter-14.json`、`references/template-adapter-05.json`、`references/template-adapter-15.json`、`references/template-adapter-06.json` | `template-routing-and-mapping.md` | `init_pack.py` 自动加载；`adapter.py fill-plan` |
| 传统式文书（KAI 04–08） | KAI 版式 + 强制清洗 | KAI 排版、`postfill_audit.py` | KAI `Word排版规范.md`（只读） | `pipeline-contract.md`、`humanizer-legal-override.md` | 同样过 clean/final 门禁 |
| 门禁回执 `gate-receipt.json` | 独立机器复核 | `validate_pack.py --stage final` | `quality-gates.md` 第 5 节 | `pipeline-contract.md` | 交付、归档、追溯 |
| 委托材料/程序性文书（渲染件） | 模板占位符渲染 | `retainer_render.py` | `retainer-templates/`（审查后 35 份：13 委托材料 + 22 程序性文书；来源 retainer-offline 3.4.2） | `references/retainer-templates.md`、`references/retainer-review.md` | 生成校验报告（含适用范围/warnings）；不进入 S0–S6/humanizer |

## 7. 轮次约定

| 轮次 | 触发 | 重跑范围 | 不得做 |
|---|---|---|---|
| 起草轮 | 新案件/新文书 | S0–S6 全部 | 用记忆中的模板/法条/旧案事实 |
| 措辞修订轮 | 只改文字，不改事实/主张/金额/日期/证据/模板 | S4 → S5 → S6（重新清洗、确认、填充、终检） | 在 Word 里手改绕过 humanizer；改受保护符号 |
| 事实修订轮 | 当事人/事实/诉请/金额/日期/证据/引用变化 | 回 KAI 02/03 → S1 重建包 → S2–S6 | 只改 element_map 不改 KAI 底稿；沿用旧清洗记录 |
| 模板变化轮 | 案由/模板/用户换模板 | S2 → S3（栏目变化）→ S4（新增/变化字段）→ S5 → S6 | 沿用旧坐标/旧模板 hash；删新模板栏目 |

详细定义见 `references/pipeline-contract.md` 第 6 节；每轮更新 `revision` 并记录 `trigger`/`parent_package_id`。

## 8. 执行入口与常用命令

使用 DSH 自带 Python（PATH 无 python 时）：

```bash
PY="<本机 Python 3.9+ 解释器路径>"   # 用 DSH 自带运行时或系统 python；按运行环境填写，勿写死用户目录

$PY scripts/preflight.py --out <pipeline>/preflight.json
$PY scripts/init_pack.py --case-dir <案件目录> --case-name <案件名> --cause <案由> --mode element --kai-draft <KAI底稿>
# 用户自带模板：追加 --template-file <docx路径>
# 预置当事人/代理人信息：追加 --party-info party_info.json（见 references/party-info.md）
$PY scripts/route_template.py --cause <案由> --out <pipeline>/route.json --coverage-out <pipeline>/coverage.json
$PY scripts/dump_template_map.py --cause <案由> --out <pipeline>/template-map.json
$PY scripts/adapter.py stub --num 02 --out <pipeline>/adapter-element-stub.json
$PY scripts/adapter.py fill-plan --pack <pipeline>/handoff.json --copy work.docx --output filled.docx --out <pipeline>/fill-plan.json --update-pack
# 上面 --update-pack 把 fill.plan_file 登记进 handoff.json；S5 的 fill_pre 要求已经登记。
$PY scripts/party_info.py set --pack <pipeline>/handoff.json --info party_info.json --update-pack  # 支持多代理人（自动克隆代理人信息行）
$PY scripts/party_info.py plan --pack <pipeline>/handoff.json --out party-plan.json   # 可选：预览 manual_blocks/clone_row 动作
$PY scripts/evidence_gate.py --pack <pipeline>/handoff.json --update-pack --out <pipeline>/evidence-report.json
$PY scripts/validate_pack.py --pack <pipeline>/handoff.json --stage precheck
$PY scripts/humanizer_diff.py make --original-file orig.txt --cleaned-file clean.txt --target element_map[EM-001].value --record-id CL-0001 --patterns 22 --legal-terms <pipeline>/handoff.json --out clean-record-CL-0001.json
$PY scripts/humanizer_diff.py render --record clean-record-CL-0001.json --out clean-record-CL-0001.md
$PY scripts/semantic_review.py show --record clean-record-CL-0001.json
# 有机器风险提示时，复核后追加 --acknowledge-flags
$PY scripts/semantic_review.py confirm --record clean-record-CL-0001.json --by user
$PY scripts/humanizer_diff.py confirm --record clean-record-CL-0001.json --by user
$PY scripts/write_back.py --pack <pipeline>/handoff.json --record clean-record-CL-0001.json --kai-draft <KAI底稿.md>
$PY scripts/apply_fill_plan.py --plan fill-plan.json --pack <pipeline>/handoff.json --update-pack --report fill-report.json
$PY scripts/postfill_audit.py --pack <pipeline>/handoff.json --out audit-report.json
$PY scripts/validate_pack.py --pack <pipeline>/handoff.json --stage final --out gate-receipt.json
$PY scripts/run_pipeline.py --pack <pipeline>/handoff.json --stage S5 --skills-root <skills>
$PY scripts/run_pipeline.py --pack <pipeline>/handoff.json --stage S6 --finalize --skills-root <skills>
# S6 不带 --finalize 只做审计；带 --finalize 才在候选副本验证并原子提交 verified + gate-receipt.json；失败记 blocked 并写 gate-receipt.failed.json。
$PY scripts/traditional_output.py --pack <pipeline>/handoff.json --output <out.docx>
$PY scripts/case_pack.py init --case-dir <案件目录> --case-name <案件名> --cause <案由>
$PY scripts/case_pack.py add-document --case-pack <case-pack.json> --document-type 民事答辩状 --mode traditional
$PY scripts/case_pack.py validate --case-pack <case-pack.json> --stage precheck
$PY scripts/rollback_write.py --snapshot <复盘快照目录>
$PY scripts/redact_export.py --pack <pipeline>/handoff.json --docx <final.docx> --out-dir <导出目录>

# retainer 模板渲染（委托材料 / 程序性文书；与 S0–S6 独立）
$PY scripts/retainer_render.py verify
$PY scripts/retainer_render.py list --group 个人委托
$PY scripts/retainer_render.py render --case case.json --group 个人委托 --out-dir <输出目录> --year <年份>
```

辅助脚本：`token_guard.py`（受保护符号抽取/比对）、`legal_terms.py`（法律术语锁）、`semantic_review.py`（语义不变复核）、`ai_tell_lint.py`（终稿 AI 残痕复查）、`probe_checkboxes.py`（勾选机制）、`template_library.py`（模板检索/索引校验）、`restore_templates.py`（模板还原）、`build_index.py`（索引重建/校验）、`template_inventory.py`（67 份官方模板实查）、`adapter.py`（适配器加载/coverage/stub/fill-plan）、`adapter_builder.py`（六份适配器生成）、`evidence_gate.py`（证据化质量门禁）、`traditional_output.py`（传统式转换校验）、`case_pack.py`（案件级包）、`run_pipeline.py`（S0–S6 runner）、`rollback_write.py`（回写快照回滚）、`redact_export.py`（脱敏导出）、`fill_helpers.py`（模板操作函数，含 `tick_text_all`）。
辅助脚本补充：`party_info.py`（当事人/代理人信息块校验与预填动作生成，支持多代理人及同角色+类型多当事人时用 `clone_row` 克隆信息行；`adapter.py fill-plan` 自动并入）；`retainer_render.py`（审查后 35 份 retainer 模板的离线占位符渲染、收费条款注入、适用范围/warning 报告与输出校验；程序性文书须显式选择）。

## 9. 失败与降级

- 预检失败/源版本不符 → 停在 S0，报告后由用户决定，不自动改源技能。
- 案由歧义/无匹配 → 让用户确认完整案由；仍无匹配改 `mode=traditional` 或用户自带模板。
- 引用无法核验 → `【待核实】` + gap；不得凭记忆补条号。
- 缺口未补 → 单元格写 `【待核实：…】`；终检前需用户明示，写入 `delivery.acknowledged_gaps`。
- humanizer 后受保护符号变化 → 记录不得确认；重做清洗。
- 填充意外改动/原模板 hash 变化 → 中止，修 fill-plan 或重建映射，不手工修 Word、不覆盖原模板。
- 终检不通过 → `status=blocked`，列出未通过项，不交付。

## 10. 来源、许可与只读声明

- `kai-5.9.4`：运行时只读引用其规则与办法；本技能不复制其规则正文（KAI 声明未经授权不得修改、改编或二次分发）。
- `element-complaint-filler-1.4.4`：MIT；本技能复制其官方模板、索引与辅助脚本（保留原作者陆凌燕律师署名），并复制 67 份官方模板供离线使用。
- `humanizer-1.0.0`：MIT；本技能保留其 24 类检测侧并增加 `references/humanizer-legal-override.md` 法律场景覆写表；不采用其“注入人格/情绪”改写。
- 本技能自身由 skill-crafting（Rust+Go 构建烙印）管理；源技能文件不被本技能改动。

## 11. 交付前自检

- [ ] 本技能独立触发，S0 预检通过；
- [ ] 每个写作文书产物（含传统式）均经 humanizer，且每个 prose 字段有已确认三段式记录；
- [ ] 官方模板栏目完整，未为套用传统格式删改栏目；
- [ ] 法律内容来自 KAI（要件/事实/诉请/引用可回溯）；
- [ ] 受保护符号（金额/日期/条文/证据编号/案号）机器比对零变化；
- [ ] 原模板未覆盖、填后结构/值/勾选校验通过；
- [ ] `validate_pack.py --stage final` 通过并生成 `gate-receipt.json`；
- [ ] 未解决缺口已明示确认；清洗/填充/回执全过程可追溯。
- [ ] 委托材料/程序性文书渲染件：`retainer_render.py verify` 通过、生成报告 checks 通过、模板未改、未混入 AI 生成段落；程序性文书不是无差别整组生成；适用阶段/立场/地域与 warning 已核对，未使用不纳入模板（A3/C4/C6）。
