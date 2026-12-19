# 流水线契约（pipeline-contract）

> 本文件是 `element-complaint-pipeline` 的架构真源之一，配合 `handoff-package.schema.json` 使用。任何模块的输出都不得偏离本契约。

## 1. 三层职责

| 层 | 源技能（只读） | 唯一职责 | 不得做的事 |
|---|---|---|---|
| 内容层 | `kai-5.9.4` | 法律判断、事实与要件、诉请设计、证据对应、引用核验、案件记忆（办案记录）；是文书的**唯一内容真源** | 不负责官方要素式表格的版式；其传统起诉状格式在要素式模式下不作最终版式 |
| 载体层 | `element-complaint-filler-1.4.4` | 按案由确定性匹配 67 类官方模板；安全拷贝；样式发现；勾选探测；保真填入；输出校验 | 不判断法律、不补事实、不自行改案由（`detect_case_type` 等正则解析仅作兜底，不作权威）、不删除官方栏目 |
| 语言层 | `humanizer-1.0.0` | 仅在法律场景覆写表允许的范围内清理 AI 写作痕迹 | 不改事实、法条原文、金额、日期、证据编号、案号；不做同义替换；不注入人格/情绪；不跳过任何文书产物 |

## 2. 单向流

```
KAI 01/02/03（内容唯一真源）
        │ 产出：办案记录、要件攻防总表、关键事实基准表、已验证引用清单、文书底稿
        ▼
交接包 handoff.json（内容层 → 载体层；字段见 schema）
        │
        ├─ S0 预检：源版本/模板/依赖
        ├─ S1 内容接入：把 KAI 底稿落入 element_map 的 raw_value
        ├─ S2 模板路由与要素映射：官方模板实查 → 要素覆盖 → 单元格映射
        ├─ S3 质量前置门禁：八个一致 + 反自认 + 引用核验 + 缺口标记
        ├─ S4 humanizer 清洗：每个叙述字段一条“原文/改后/改动点”记录，确认后回写
        ├─ S5 载体输出：要素式模式＝安全拷贝官方模板 → 填充计划 → 填充；传统式模式＝KAI 排版输出
        └─ S6 终检交付：独立单元格核验 + 受保护符号零变化 + AI 残痕复查 + 门禁回执
```

箭头只允许从左向右。载体层或语言层发现内容问题，一律退回内容层修正，不得在模板或 Word 中另行补写。

## 3. 阶段与门禁

| 阶段 | 模块 | 输入 | 输出 | 门禁命令 | 通过条件 |
|---|---|---|---|---|---|
| S0 | `modules/00_preflight.md` | 案件目录、三源技能目录 | `preflight.json`、pipeline 目录 | `python scripts/preflight.py --skills-root <skills>` | Python/docx 可用；67 份官方模板就位；三源版本固定一致；索引与磁盘一致 |
| S1 | `modules/01_kai_content_source.md` | KAI 01/02/03 产物 | `handoff.json`（draft）、KAI 工作底稿 | 解释器执行 `init_pack.py` 后人工/代理接线 | 每个字段能回溯到 KAI 底稿；external 传统起诉状已先经 KAI 03 校对 |
| S2 | `modules/02_template_route_and_map.md` | draft 包、案由、实际模板 | `template-map.json`、`element_map`、`declared_coverage` | `route_template.py`、`dump_template_map.py`；`validate_pack.py --stage draft` | 官方索引要素逐项有 disposition；每个单元格有 template_ref；不删栏目 |
| S3 | `modules/03_quality_precheck.md` | 映射后的 element_map、KAI 要件/引用、evidence_ledger | `quality_gate`、`evidence_checks`、`gaps` | `evidence_gate.py --update-pack`；`validate_pack.py --stage precheck` | 八个一致通过；反自认通过；引用核验通过；机器证据非 fail；缺口显式标记 |
| S4 | `modules/04_humanizer_clean.md` | all prose fields（`content_type=prose` 的 filled 值；传统模式为 document sections） | `clean_records`、`clean-record-*.json`、回写后的 KAI 底稿 | `humanizer_diff.py` → 用户确认 → `write_back.py`；`validate_pack.py --stage clean` | 所有叙述字段均有已确认记录；受保护符号零变化；未确认不得回写 |
| S5 | `modules/05_template_fill.md` | clean 包、模板、fill-plan（`fill.plan_file` 已登记） | `fill-plan.json`、工作副本、最终 docx、`fill-report.json` | `adapter.py fill-plan --update-pack`；`apply_fill_plan.py`；`validate_pack.py --stage fill_pre/filled` | 原模板 hash 不变；只有声明单元变化；值来自交接包；token 校验通过 |
| S6 | `modules/06_final_verify.md` | filled 包、最终 docx | `audit-report.json`、`gate-receipt.json`、交付 | `postfill_audit.py`；`evidence_gate.py`；`validate_pack.py --stage final` | 独立复核通过；AI 残痕 strong 级为 0；按交付级别处理缺口/evidence_checks；回执区分 machine_evidence 与 lawyer_judgment |

## 4. 优先级与冲突处理

1. **用户明确指示**（文书类型、传统/要素式选择、措辞偏好）优先，但不得豁免 S3/S4/S6 的硬门禁，不得以风格偏好删除官方模板栏目。
2. **法律内容冲突**：以 KAI 的 02 要件攻防总表、关键事实基准表、已验证引用清单为准；发现矛盾先回 KAI 修正并在办案记录留痕。
3. **格式冲突**：以被选定的官方模板结构为准；KAI 03 的“简要版/详尽版”只决定传统式模式的文字风格，不能用来删改官方要素栏目。用户上传模板优先于官方库模板，但必须记录来源、hash 并完成同样的栏目完整性校验。
4. **语言冲突**：humanizer 只改表层；法律内容、受保护符号、法定程式语、分项列举和规范标点按 `humanizer-legal-override.md` 处理。humanizer 与 KAI 的“行文精炼”要求冲突时，以更具体、更保守的法律规则为准，不得把事实句改短到失去要件。
5. **版本冲突**：三源版本按 `source_versions` 固定；预检发现 `_meta.json` 版本、目录版本与声明不一致时停止并报告，不自动升级/降级，不改源技能文件。
6. **缺口冲突**：宁可标“待核实”，不得编造，不得静默留白，也不得用“/”掩盖应当回答的必填事实。

## 5. 版本固定与只读边界

- 固定：`kai=5.9.4`、`element_complaint_filler=1.4.4`、`humanizer=1.0.0`、`pipeline=1.2.0`、handoff schema=1.2.0。交付级别 `delivery_level` 为 internal/review/filing，终检按级别执行缺口与 evidence_checks 门槛。
- 三个源技能一律只读；本技能只复制其许可允许复用的模板、索引和辅助脚本（element-complaint-filler 的 MIT 资产与脚本保留原作者署名；KAI 仅运行时引用、不复制其规则正文）。
- `element-complaint-filler-1.4.4/SKILL.md` 的 frontmatter `version: 1.4.3` 与目录/`_meta.json` 的 1.4.4 漂移，`humanizer-1.0.0/SKILL.md` 的 `version: 2.1.1` 与目录/`_meta.json` 的 1.0.0 漂移；预检记录为 warning，以目录和 `_meta.json` 为准，不修改源文件。
- 本技能 `assets/` 内 67 份 docx，全部为官方 67 类模板；不保留旧版模板。

## 6. 轮次契约

| 轮次 | 触发 | 必须重跑 | 可以复用 | 不得做 |
|---|---|---|---|---|
| 起草轮 | 新案件/新文书 | S0–S6 全部 | 无 | 用记忆中的模板/法条/旧案事实 |
| 措辞修订轮 | 只改文字，不改事实、主张、金额、日期、证据、模板 | S4 → S5（重新填充）→ S6 | S0–S3 的结论与 KAI 要件 | 在 Word 里手改绕过 humanizer；改受保护符号 |
| 事实修订轮 | 当事人、事实、诉请、金额、日期、证据、引用变化 | 回 KAI 02/03 → S1 重建交接包 → S2 → S3 → S4 → S5 → S6 | 模板路由（模板未变时） | 只改 element_map 不改 KAI 底稿；带旧 clean record 直接填充 |
| 模板变化轮 | 案由变化、官方模板更新、用户换模板 | S2 → S3（涉及栏目）→ S4（仅新增/变更字段）→ S5 → S6 | KAI 内容、未变字段的 clean record | 沿用旧坐标/旧模板 hash；删除新模板栏目 |

轮次切换必须在 `revision` 记录 `round`、`round_no`、`parent_package_id`、`trigger`；KAI 底稿与 `办案记录.md` 的版本记录同步更新。

## 7. 失败处理

| 失败点 | 处理 | 禁止 |
|---|---|---|
| 预检版本/模板缺失 | 停在 S0，报告缺失项；模板可运行 `restore_templates.py unpack` 从载体还原 | 用 67 类以外的自造格式代替；改源技能 `assets/` |
| 案由歧义/无匹配 | 交给用户确认完整案由；仍无匹配则改走传统式模式或让用户提供模板 | 猜一个模板；绕过 `find_template` 手写路径 |
| 引用无法核验 | 标 `【待核实】`，写入 gaps；不写入确定结论 | 凭模型记忆补条号 |
| 缺口未补 | 在相应单元格显示 `【待核实：…】`；终检前需用户明示确认 | 留空、静默删除、写成确定事实 |
| humanizer 清洗后受保护符号变化 | 回退重做清洗；不得确认、不得回写 | 手工改金额/日期/条号后确认 |
| 填充动作失败/意外改单元格 | 中止，保留原模板与工作副本，修 fill-plan 后重跑 | 在 Word 里手动修成品；覆盖原模板 |
| 终检不通过 | `status` 置 `blocked`、`delivery.ready=false`，列出未通过项于 `gate-receipt.failed.json`；旧正式回执改名 `gate-receipt.superseded-*.json`；修好后重跑 `--finalize` | 把未通过包装成“已完成”；失败仍产出或保留新的 `gate-receipt.json`；失败仍留 `verified` |

## 8. 产物目录约定

默认 `<案件目录>/工作底稿/要素式流水线/`：

```
handoff.json                  # 交接包（唯一数据契约）
preflight.json                # S0
template-map.json             # 官方模板实查结构（只读生成）
element-coverage.json         # 可选，coverage 快照
clean-record-CL-0001.json     # 每个叙述字段一份
clean-record-CL-0001.md       # 三段式 diff 人读版
fill-plan.json                # 声明式填充计划
<docx-stem>_working.docx      # 安全拷贝工作副本
<docx-stem>_filled.docx       # 填充结果
fill-report.json              # apply_fill_plan 输出
audit-report.json             # postfill_audit 输出
gate-receipt.json             # 终检回执（交付时给律师）
```

正式交付文件可另存到 `案件卷宗/` 或用户指定目录；`handoff.json` 与全部记录保持可追溯。

## 9. 工程闭环（v1.4.0）

- `write_back.py` 在回写前自动快照 pack/record/KAI 底稿，写入 `writeback_history`；`rollback_write.py --snapshot <dir>` 校验后恢复；
- 传统式模式用 `traditional_output.py` 生成输出并写 `document.audit`，也可 `--kai-converter` 委托 KAI 排版；
- `redact_export.py` 生成脱敏 pack/docx 与留存报告，原始文件不修改；脱敏副本不得回写或提交；
- `case_pack.py` 管理案件级 `case-pack.json`，`documents/DOC-NNN/handoff.json` 保持每份文书独立门禁；
- `run_pipeline.py --pack/--case-pack --stage S0..S6` 自动执行预检、证据门禁、填充/传统转换、审计；S1/S2/S4 由模块人工/代理完成。S6 的 `--finalize` 把交付声明写入**同目录候选副本**再跑 `validate_pack --stage final`，通过后 `os.replace` 原子提交 `verified` 与 `gate-receipt.json`；失败则真实包记 `blocked`/`ready=false`、只写 `gate-receipt.failed.json` 并归档旧正式回执。`validate_pack --stage final` 失败时也只写 `gate-receipt.failed.json`，不写正式回执；手动路径仍须在失败后把 `status` 改回 `blocked`。