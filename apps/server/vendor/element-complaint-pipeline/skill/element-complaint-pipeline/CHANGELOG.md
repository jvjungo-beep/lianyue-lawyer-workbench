# 变更历史

## [1.12.0] - 2026-12-18

### 变更（017：按 016 诊断收口端到端可靠性与安装证据链）

- **P0-1 子进程编码**：新增 `scripts/pyproc.py`（统一 UTF-8 子进程环境、`errors='replace'`、`tail`/`parse_json`）；`run_pipeline.py`、`case_pack.py`、`traditional_output.py` 改用 helper，默认 Windows cp936 环境不再 `UnicodeDecodeError` 后空 stdout `TypeError`；`tests/test_closure.py` 捕获改为 `errors='replace'`。
- **P0-2 fill-plan 登记**：`adapter.py fill-plan` 新增 `--update-pack`，写回 `fill.plan_file`、`fill_status=pending`、`plan_source`、`adapter`、`plan_generated_at`、`action_count`、`manual_action_count`、`plan_sha256`；重新登记会整体替换 `fill`、将旧 `filled/verified` 降回 `cleaned`、`delivery.ready=false` 并把旧正式回执改名 `gate-receipt.superseded-*.json`。schema 的 `fill.required` 收敛为 `plan_file` + `fill_status`，新增可选 final_gate 及字段说明。`apply_fill_plan.py` 保留 plan 元数据，`--pack` 改为必填（缺省拒绝运行）。
- **P1-1/P1-2 S6 事务与回执**：`run_pipeline.py --stage S6 --finalize` 改为在**同目录候选副本**上写 `verified`/`delivery` 并调用 `validate_pack --stage final`，通过才 `os.replace` 提交真实 pack 与 `gate-receipt.json`；失败则真实 pack 记 `status=blocked`、`delivery.ready=false`、`final_gate={status:'fail',errors,failed_receipt}`，只写 `gate-receipt.failed.json`，旧正式回执改名 `gate-receipt.superseded-*.json`，清除候选临时文件。`validate_pack.py` 的 final 失败不再写正式回执（写 `<out>.failed.json` 并把该路径旧的正式回执改名 superseded），失败结果不携带 `receipt`。
- **P1-3 安装证据链**：新增 `references/legal-verification/`（37 份 `014_legal_receipts` 凭证 + inventory/map/校验记录/provider 状态 + `manifest.json` 43 文件 sha256 + README）；`SKILL.md`、`retainer-templates.md`、`retainer-review.md`、`retainer-templates.json` 22 条 warning 与 `legal_verification_receipts` 改指 `references/legal-verification/...`；运行时文档中的 `tests/`/`validation/015_*` 等明确标注为项目仓库开发记录（不随技能安装）。`preflight.py` 新增 `check_evidence()`（37 份/清单/manifest sha/历史路径残留）与工作副本安全的默认 skills-root（优先 `ROOT.parent` 若含 `kai-5.9.4`，否则 `~/.dsh/skills`）。
- **P1-4 party_info 失败语义**：`adapter.py build_fill_plan` 不再把非法 `party_info`/缺失 `template_map_file` 吞成 warning；`fill-plan` 输出 JSON 错误、非零退出（2）、不写 `--out`、不回写 pack。合法的受限表 `unmatched_parties` 仍为 warning。
- **同版 P2**：`case_pack.py` 转发 `--force` 给 `init_pack`（重入可成功）；`retainer_render.py` 帮助文案 13+22=35、`--report` 位于模板目录被拒绝（新增 `_is_within`）；文档硬编码 Python 路径改 `$PY` 说明；`preflight` 默认路径见上。
- **测试**：新增第 9 组 `tests/test_runner_contract.py`（无 UTF-8 环境 runner/case_pack/traditional converter、fresh 02 adapter fill-plan → S5 → filled、非法 party_info 硬失败、S6 finalize 失败状态/回执/恢复、直接 validate final 失败、preflight evidence/默认路径）；`tests/test_adapters.py` 传 `--pack`；`tests/trial_008_lending.py` 改用 `--update-pack`；`tests/test_retainer.py` 加 report guard；`tests/run_all_tests.py` 增至 9 组。
- **版本**：`SKILL.md` frontmatter、`_meta.json`、`CHANGELOG.md` 与项目 `VERSION` 同步 1.11.0→1.12.0（`schema_version`/`source_versions.pipeline` 仍 1.2.0）；`_craft_meta.json` 由 stamp 重写。

## [1.11.0] - 2026-12-18

### 变更（多当事人自动扩容与 retainer 多当事人首部）

- `party_info.py`：同一 `role+kind` 允许填写多个当事人，按角色+类型数组顺序填充；模板当事人信息块所在表格无要素填写区时，生成 `clone_row` 克隆对应信息行（含 04 第三人法人的续接块）并偏移后续动作坐标；位于含要素填写区表格的当事人块（如 05 被告法人、02/04/14/15/06 第三人法人块）不自动克隆，仅填充首个当事人，并在 warnings/unmatched_parties 明确提示其余需手工处理。
- `postfill_audit.py`：按 role+kind 分组逐个核对多个当事人主块与续接块（04 第三人法人 type/ownership 块），报告 `party_index`/`block_type`；缺失、未匹配、多余块均给出明确结果。
- `retainer_render.py`：支持 case JSON 的 `plaintiffs`/`defendants`（或 `原告列表`/`被告列表`）数组，每项为姓名或 `{name, details, address, phone}`；匹配 `申请人：{{PLACEHOLDER}}，________，住________，联系电话________。` 形态的首部行按人数展开，并用 details/address/phone 填入空位；正文占位符仍以“、”连接；单值 `plaintiff`/`defendant` 含 `、，,；;` 时自动拆分为多当事人；数组与单值冲突拒绝；报告记录 `party_counts`（不含姓名）。
- `tests/test_scenarios.py` 增加 02 两原告两被告克隆 + 审计、04 第三人法人多当事人受要素表格限制不克隆的警告场景；`tests/test_retainer.py` 增加多当事人首部展开、details/address/phone 填入、报告人数与脱敏（不含姓名）断言，并更新多被告拆分断言。
- 文档同步：`party-info.md`、`retainer-templates.md`、`retainer-review.md`（多当事人说明）、SKILL、_meta；版本 1.10.0→1.11.0。

## [1.10.0] - 2026-12-18

### 变更（程序性文书法条双源核验与修订、角色/阶段矩阵修正）

- 按 `legal-verification` 对 22 份程序性文书与 ret-013 会见信全部法条引用做双源核验（元典主源、北大法宝复验；数据源策略返回 points_exhausted，凭证记录 fallback；两源原文一致）：
  - 新增 37 份法条凭证 `validation/014_legal_receipts/`（LR-014-001～037）；逐模板映射见 `validation/014_legal_inventory.json` / `.md`；C5/C7 等概括引用单独核对法规名称与现行版本。
  - B3 变更诉讼请求申请书：改引《民事诉讼法》第五十四条（原告可以放弃或者变更诉讼请求）+《民事诉讼证据规定》第五十五条第四项；删除第143条、民诉法解释第232条（B4 保留）；期限表述改为事实陈述。
  - C1 续行查封冻结申请书：增加民诉法解释第一百五十六条（保全准用执行规定）与《财产保全案件规定》第十八条（届满七日前申请续行）；保留第四百八十五条；删除“轮候查封将自动生效”断言；案号改为通用“（年份）____号”。
  - A9 证人出庭作证申请书：证据规定第六十八条（出庭作证义务）更正为第七十一条（作证前签署并宣读保证书）。
  - A1 财产保全申请书：补齐《财产保全规定》第五条“申请保全的财产系争议标的”的担保上限；担保数额表述改为按上述规定确定。
  - ret-013 会见信：《律师法》2026修正（2026-09-01施行）后会见权条款由第三十三条变为第三十六条，引用同步更正。
- 角色/阶段校验：manifest 为 A2、C1、C2、C3 增加 `review.stage_roles`（阶段→允许角色），C1–C3、A2 补充上诉人/被上诉人；`retainer_render.py` 对多阶段模板按“阶段+角色”组合校验，修复二审角色被拒与跨阶段误通过。
- 测试：`tests/test_retainer.py` 增加 B3/C1/A9/A1/ret-013 引用断言、C1 二审上诉人通过、C1 原告+二审拒绝、A2 申请执行人+一审拒绝等场景。
- `retainer-review.md` 增第十节；`retainer-templates.md`、SKILL、_meta 同步；版本 1.9.0→1.10.0。

## [1.9.0] - 2026-12-17

### 变更（按审查意见修订委托材料模板内容）

- 用户确认“委托材料保留、按审查意见修正、按审查思路处理”后，按 `references/retainer-review.md` 的审查意见修订技能副本中的 6 份委托材料模板（来源只读目录未改）：
  - `ret-001` 个人民事委托代理合同：补齐条款编号（原八→十二改为七→十一）；收窄利益冲突豁免（限于与委托事项无关且独立的案件，不得违反利益冲突规范、不得使用保密信息，具体冲突另行书面同意）；有效期由“至执行第一次终本”改为“至本案委托事项办理终结”。
  - `ret-005` 公司民事委托代理合同：同样补齐编号（七→十）、收窄利益冲突豁免、明确有效期；并在电子签名条款后新增“十一、”风险告知条款（内容与个人版风险告知一致）。
  - `ret-006` 公司民事授权委托书：“代为与提出”改“代为提出”。
  - `ret-009` 贵公司需提供的材料清单：收件人周海沺→居君、地址诺德中心→航天大厦A座2106室、电话13590168866→186-6597-7240（与公司组合同/授权/所函一致）。
  - `ret-010` 刑事辩护委托合同：“深圳仲裁委员会”改“深圳国际仲裁院”；删除“无论以何种方式终止，都视为律师已完成委托工作”，改为“合同解除或者终止的，律师费按实际履行情况及相关法律规定结算”。
  - `ret-013` 会见信：法条引用精简为《中华人民共和国刑事诉讼法》第三十九条和《中华人民共和国律师法》第三十三条。
- `references/retainer-templates.json`：更新上述模板 sha256/占位符，`review.status` 标 `revised` 并增加 `revision` 说明，warnings 移除已解决事项；顶层增加 `revised_at`。审查记录 `retainer-review.md` 增加第九节（修订实施与仍需确认事项）；`retainer-templates.md`/SKILL 同步。
- 新增程序性文书**当事人角色/程序阶段硬校验**：case JSON 增加 `client_role`（委托方诉讼地位，别名“委托方诉讼地位/诉讼地位”，必填）与 `procedure_stage`（别名“程序阶段”，未填时回退 `stage`）；manifest 每份程序性文书增加 `review.client_roles` 与 `review.allowed_stages`；角色或阶段不匹配、缺失即拒绝生成并报出模板要求（如 D1 仅被告/一审、B7 仅上诉人/二审、C5/C7 仅申请执行人/执行、A1 仅原告/一审等）。委托材料组不要求这两个字段。
- `tests/test_retainer.py` 增加 v1.9.0 修订内容校验（编号、豁免、有效期、风险告知、笔误、材料清单、仲裁机构、会见信引用）及角色/阶段硬校验场景（缺 client_role 拒绝、C 类混用拒绝、B7 上诉人二审、C5 申请执行人执行、D1 被告一审、D1 原告拒绝等）；仍为 35 模板口径，纳入 8 组回归。

## [1.8.0] - 2026-12-17

### 变更（retainer 模板内容审查与筛选）

- 对 `retainer-offline` 3.4.2 的 38 份模板逐份内容审查（新增 `references/retainer-review.md`）：按委托方字段口径、与 67 类官方要素式模板重叠、委托方立场、程序阶段、地域（广东案号格式/粤高法〔2020〕34号）、自然人/法人当事人样式、律所内嵌信息、条款缺陷、风险收费合规、法条依据适配等维度给出结论与提示；未擅自改写法律条款。
- 不纳入 3 份：`A3 律师调查令使用承诺书`（来源自身评估建议使用广东高院规定附件4原文，自拟文本未证实一致）、`C4 强制执行申请书`（与官方 67 类第 18 项重复）、`C6 执行行为异议申请书`（与官方 67 类第 23 项执行异议申请书重叠）；从技能 `retainer-templates/` 移除，来源只读目录保留，manifest `excluded` 记录路径/sha256/原因。
- 修订后纳入：`D1 管辖异议申请书` 原将 `{{DEFENDANT}}` 作异议人（被告）、`{{PLAINTIFF}}` 作原告，与委托方=PLAINTIFF 口径相反；已对调为异议人（被告）=委托方、原告=对方，更新 sha256/占位符，并在 manifest 标 `revised`。
- 纳入 35 份（13 委托材料 + 22 程序性文书；A 8/B 7/C 5/D 2）；manifest 每份增加 `review`（scope；程序性文书另含 stage/stance/jurisdiction/party_layout；warnings），顶层增加 `excluded`、`reviewed_at`。
- `scripts/retainer_render.py`：`程序性文书` 不再允许不选文书整组生成，必须 `--docs` 或 `--category`；`list` 显示 scope 与 warning；`render` 报告写入 review/warnings 并输出 `warning_count`；`verify` 输出 adopted/excluded 数量；`normalize` 对含离婚/婚姻/继承/赡养/扶养/抚养/抚恤金/救济金/最低生活保障/社会保险待遇/劳动报酬/劳动争议/工伤/行政/国家赔偿/群体性 等案由的半风险/全风险收费直接拒绝（提示固定收费并核对现行规定）。
- 文档：新增 `references/retainer-review.md`；更新 `references/retainer-templates.md`、`SKILL.md`（触发条件/规则 14/参考索引/资产行/命令/自检项）；`tests/test_retainer.py` 更新为 35 模板口径并覆盖必须显式选择、A=8、C=5、排除项不可选、D1 方向、风险代理禁类与报告 warnings；版本 1.7.0→1.8.0。

## [1.7.0] - 2026-12-17

### 新增

- 接入 `retainer-offline`（`litigation-retainer-generator-offline` 3.4.2）模板资产：13 份委托材料（个人委托 4 / 公司委托 5 / 刑事 4）+ 25 份民事诉讼程序性文书（A 9 / B 7 / C 7 / D 2），存放于 `retainer-templates/`；模板清单与 sha256 见 `references/retainer-templates.json`，字段/占位符/收费条款配置见 `references/retainer-config.json`。只读来源，不复制其 HTML 工作台、Excel 导入、证件 OCR、模板清理/注入工具与浏览器测试。
- 新增 `scripts/retainer_render.py`（`verify` / `list` / `render`）：复现来源的案件字段规范化（案件类型/主体/收费方式自动识别、刑事阶段校验、案由/罪名/CASE 系列派生）、金额大写与风险费率解析（固定/半风险/全风险，整数分计算）、民事委托合同第六条收费条款注入（保留锚点段落/run 格式并为金额费率占位符加下划线）、跨 run 占位符替换；输出前校验模板 sha256、无残留占位符、字段值出现、原模板未改；报告不写原始当事人字段值。
- 新增 `references/retainer-templates.md`：来源/资产清单/案件字段/占位符/收费解析/输出校验/边界；SKILL 增加 retainer 触发条件、优先级规则 14（渲染件不进入 S0–S6/humanizer，不得借此规避 humanizer）、参考索引、资产绑定表、命令与自检项。
- 新增 `tests/test_retainer.py`：38 模板 verify、个人/公司/刑事三组生成、固定/半风险/全风险、25 份程序性文书（含 `--category A` 与 `--docs` 单份筛选）、非法输入拒绝、模板资产未改；纳入 `tests/run_all_tests.py`。
- 说明：来源模板正文内嵌的律所/律师/银行账户等默认信息原样保留（如需变更需维护模板副本并重算清单 sha256）；渲染件为固定模板文本+结构化字段，不进入 humanizer/S0–S6。

## [1.6.0] - 2026-12-17

### 新增

- `party_info` 支持多个委托诉讼代理人：`party_info.py` 在现有代理人信息块不足时生成 `clone_row` 声明式动作克隆代理人信息行并插入，按 agents 顺序逐块填写；位于插入行之后的要素动作坐标自动偏移；`agents: []` 时勾选“无”。
- `apply_fill_plan.py` 新增 `clone_row` 动作：先执行克隆动作，再以克隆后的结构作为“意外变化”校验基线，落实官方模板“多委托诉讼代理人可复制粘贴扩容”的说明，同时保留只允许声明动作变更的硬约束。
- `postfill_audit.py` 的 party_info 核对改为按输出 docx 的实际行定位信息块（含克隆行），逐块核对每个代理人及当事人字段；对多余代理人块、未匹配当事人、空标签给出 warning。
- 新增 `tests/test_scenarios.py` 场景测试（六模板 2 代理人、02 三代理人、`agents=[]`、无 agents 键、部分信息、非法重复当事人/多代理人接受）；纳入 `tests/run_all_tests.py`。
- `redact_export.py` 自动把 `party_info` 中的当事人/代理人姓名、法定代表人、证件号、电话、住所地/经常居住地纳入脱敏词并同步处理导出 docx，导出报告 counts 增加 `party_info_terms`；场景测试覆盖。
- 02 民间借贷带两个代理人的完整 S0–S6 模拟试跑见项目 `validation/010_*`、HANDOVER-010；文档同步（party-info.md、fill-and-verify-protocol.md、modules/05、SKILL、redaction-and-retention.md）。

## [1.5.0] - 2026-12-17

### 新增

- 新增 `scripts/party_info.py`：校验/规范化交接包可选字段 `party_info`（当事人自然人/法人、委托诉讼代理人），按模板实际结构识别当事人/代理人信息块（含 04 第三人法人续接单元格），生成 `replace_para` 预填动作（保留官方标签；性别、代理人“有/无”、代理权限、法人类型、所有制性质以 `☑` 勾选）。
- `init_pack.py` 新增 `--party-info <json>`；`adapter.py fill-plan` 读取 `party_info` 后自动并入信息块动作，并输出 `manual_action_count` 与 `party_report`（匹配块/未匹配当事人/warnings）。
- `postfill_audit.py` 新增 `party_info` 核对：已提供字段必须出现在对应单元格（含 `☑` 标记），空标签与未匹配项给 warning；`validate_pack.py` 从 draft 起校验 `party_info` 结构。
- handoff schema 增加可选 `party_info`；新增 `references/party-info.md`，更新 SKILL/modules/05/fill-and-verify-protocol/handoff-package。
- 新增 `tests/test_party_info.py`：六份适配器模板（02/04/14/05/15/06）预填 + 审计全部通过；纳入 `tests/run_all_tests.py`。真实 02 试跑带预置信息见项目 `validation/009_*`、HANDOVER-009。

## [1.4.1] - 2026-12-17

### 修复

- `ai_tell_lint.py`：emoji 痕迹检测排除法定/表单勾选符号（☑ ☐ □ ✓ ✔），避免要素式模板中「是☑ 否□」等正常勾选被误判为 strong AI 痕迹导致 S6 终检失败（真实案件试跑发现）。
- `validate_pack.py`：final 阶段在 `delivery.output_path` 缺失时不再因 `audit_element(None)` 抛 TypeError，改为给出 `delivery output missing` 失败项，使 S6 未通过时能正常报告 blocked 原因。
- 新增测试 `tests/test_lint_checkbox.py`（纳入 `tests/run_all_tests.py`）；真实 02 民间借贷试跑见项目 `validation/008_*`、HANDOVER-008。

## [1.4.0] - 2026-12-17

### 变更

- `write_back.py` 回写前自动快照（pack/record/KAI 底稿 + manifest/sha256），写入 `writeback_history`；新增 `rollback_write.py` 校验后恢复。
- 新增 `traditional_output.py`：传统式模式从 `document.sections` 生成 docx/md（可选调用 KAI md2word_converter），写 `document.output_path`/`document.conversion` 并运行 `audit_traditional`。
- 新增 `redact_export.py`：脱敏导出 pack/docx，生成脱敏报告与留存说明；保护原文件，不把原始敏感词写进报告。
- 新增 `case_pack.py` 与 `case-pack.schema.json`：案件级 pack 管理多文书；支持 init/add-document/validate/info；shared protected_terms/legal_terms/evidence_ledger 在新增文书时复制（仅当目标字段为空）。
- 新增 `run_pipeline.py`：S0–S6 阶段 runner（单文书/案件级；S0 预检、S3 证据门禁、S5 填充/传统转换、S6 审计与可选 finalize）；S1/S2/S4 仍由模块人工/代理完成。
- handoff schema 增加可选 `writeback_history`、`document.conversion`；文档新增 `case-pack.md`、`traditional-mode.md`、`redaction-and-retention.md`；SKILL 更新。
- 新增 `tests/test_closure.py`（快照回滚、传统式包装器、脱敏、case pack、runner）；闭环内回滚快照位于项目 `rollback-snapshots/005/`。

## [1.3.0] - 2026-12-17

### 变更

- 新增 `scripts/legal_terms.py` 法律术语锁：`legal_terms[]`（term/source/scope/min_count）逐字段比较原文/改后出现次数；抓同义替换。
- 新增 `scripts/semantic_review.py` 语义不变复核：对否定/义务权限/条件转折词及术语锁结果生成机器风险提示 `flags`，人工逐项复核并 `confirm`（有风险提示须 `--acknowledge-flags`）；未确认不得确认文本。
- `humanizer_diff.py make` 新增 `--legal-terms`，记录写入 `legal_terms` 与 `semantic_review`；`confirm` 要求术语锁保留且语义复核已确认；`render` 展示术语锁/语义复核状态。
- `write_back.py` 拒绝术语锁失败或语义复核未确认的记录；`validate_pack.py --stage clean/final` 复算术语锁并要求每条已确认记录具备已确认语义复核。
- handoff schema 升至 1.2.0、pipeline 升至 1.2.0：新增顶层 `legal_terms`、clean record 的 `legal_terms`/`semantic_review`。
- 文档更新（SKILL/modules/04/humanizer-legal-override/handoff/quality-gates/contract/example）。
- 测试见 `tests/test_humanizer_lock.py` 与更新后的 `tests/baseline_e2e.py`。

## [1.2.0] - 2026-12-17

### 变更

- 新增 `scripts/evidence_gate.py` 机器证据门禁：从 fills 文本抽取法条/法律名称、证据编号、金额/比例、日期，要求命中 citation ledger、evidence catalog、amount ledger（含分项合计复算）、date ledger（含可选 chronology）；结果写入 `quality_gate.evidence_checks`。
- handoff schema 升至 1.1.0、pipeline 契约升至 1.1.0：新增顶层 `delivery_level`（internal/review/filing）与 `evidence_ledger`；citation 条目可带 `receipt_file`/`receipt_hash`；quality_gate 新增 `evidence_checks`。
- 校验器：precheck 起要求 evidence_checks 非 fail；final 按交付级别；review/filing 不允许 open gap，filing 要求 evidence_checks=pass；终检输出 `receipt`，分 `machine_evidence` 与 `lawyer_judgment`。
- `init_pack.py`：新增 `--delivery-level`；生成证据台账骨架与 pending evidence_checks。
- 新增测试 `tests/test_evidence_gate.py`（通过、引用/证据/金额/日期拒绝、warn、级别、缺口策略、回执分离）；`tests/baseline_e2e.py` 接入 evidence_gate。
- 文档更新（SKILL/modules/quality-gates/handoff/contract/example）。

## [1.1.0] - 2026-12-17

### 变更

- 为高频模板 02 民间借贷、04 买卖、14 租赁、05 劳动、15 建设工程、06 交通事故生成 `references/template-adapter-NN.json`（字段映射、值单元格坐标、expected_before、勾选 options、coverage、manual_blocks）；六份均 `review_status=reviewed`。
- 新增 `scripts/adapter_builder.py`（从实际模板结构重建适配器）与 `scripts/adapter.py`（info/coverage/stub/fill-plan）。
- `init_pack.py` 自动加载适配器，写 `adapter-element-stub.json`，并按适配器 coverage 预填 element_id；`--no-adapter` 可关闭。
- 新增 `tick_text_all` 动作（`fill_helpers.cell_tick_all`、`apply_fill_plan.py`、schema、校验器），用于纯勾选单元格。
- 修复 `apply_fill_plan.py` 结构校验：合并单元格（ghost 坐标）随主单元格变化不再被误报为意外变化，同时检查合并映射未变。
- 预检增加适配器校验（sha 与模板一致、六类必需适配器存在）；文档与模块同步。
- 新增测试 `tests/test_adapters.py`（六份适配器坐标/coverage/expected_before/干跑填充）；验证记录见 `validation/002_adapters_test.txt`。

## [1.0.1] - 2026-12-17

### 变更

- 只保留 67 份官方模板，移除 `assets/` 中 2 份旧版兼容模板（建设工程、民间借贷旧版）。
- 重新生成 `references/templates-b64.json` 与 `references/template-inventory.json/.md`（67 份）；预检强制要求 assets 恰为 67 份官方模板、载体清单一致。
- `init_pack.py` 仅保留按案由路由官方模板与 `--template-file` 用户自带模板；移除 `legacy_template` 路由/校验/schema 字段。
- 文档同步为“仅 67 类官方模板”；流水线契约、handoff schema、humanizer 覆写表与全部脚本门禁逻辑不变（pipeline 契约版本仍为 1.0.0）。

## [1.0.0] - 2026-12-17

### 变更

- 首版：把 `kai-5.9.4`（内容唯一真源）、`element-complaint-filler-1.4.4`（官方模板匹配与保真填充）、`humanizer-1.0.0`（受限语言清洗）整合为 `element-complaint-pipeline`。
- 建立 S0 预检 → S1 KAI 内容接入 → S2 模板路由/要素映射 → S3 质量前置门禁 → S4 humanizer 强制清洗 → S5 载体输出 → S6 终检交付的单向流水线。
- 定义 `handoff.json` 要素交接包（schema 1.0.0），作为三层唯一数据契约。
- 实查并还原 69 份模板（官方 67 类 + 旧版 2 份），生成 `references/template-inventory.json/.md`；记录勾选机制 A/B/C、示例性预勾 09/13/46/48、官方索引噪声。
- 新增 humanizer 法律场景 24 类覆写表（可清理/豁免/改写），保护金额、日期、条文、证据编号、案号、引文与声明词。
- 新增脚本：`preflight.py`、`init_pack.py`、`route_template.py`、`dump_template_map.py`、`validate_pack.py`、`token_guard.py`、`humanizer_diff.py`、`write_back.py`、`apply_fill_plan.py`、`postfill_audit.py`、`ai_tell_lint.py`、`template_inventory.py`；复用（MIT，保留署名）`fill_helpers.py`、`probe_checkboxes.py`、`template_library.py`、`restore_templates.py`。
- 强制门：每个 prose 字段/传统 section 必须有已确认的“原文/改后/改动点”记录；未确认不得回写、不得填充、不得交付；填充后独立复核并生成 gate-receipt。
- 明确轮次：起草轮 / 措辞修订轮 / 事实修订轮 / 模板变化轮。
- 三个源技能目录只读，未修改其文件；KAI 规则正文未复制。
