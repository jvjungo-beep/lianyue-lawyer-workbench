# 规范与门禁登记表 contract-review 3.4.1

本表对应2026-09-06审查F01—F19。门禁项“回归”由scripts/test_lint.py实际执行；测试函数前缀与F编号对应。构建门禁继续采用Rust，业务行为另行回归。

| 强制规范 | 门禁项 | 实现脚本 | 可判定 | 回归测试 |
|---|---|---|---|---|
| LLM 主审 + 方法论：技能必须以五阶段协议与方法手册引导模型自主完成交易定位/合同地图（八轴、四模块、履约链）、三比对与场景推演、法律分析与红橙黄蓝分级、最低层级修订/A-B-C 或追问、三种换位自我复核；不得以关键词命中/规则分数冒充审查 | 协议与引导 | `references/llm_review_protocol.md`、`references/review_methodology.md`、`scripts/llm_review.py prompt` | 协议/提示可检查；真实模型推理质量须另行实测 | `tests/test_llm_review.py::test_prompt_is_guided_by_protocol_and_contains_real_blocks` |
| 审查尺度自适应与门禁自动匹配（v0.2）：模型 `applicability` 只提建议，系统取「请求/结构地板/模型建议/产出特征」最高 `effective_scale`；concise 简写不放松硬门禁；deep 追加 S-DEEP-01/02/03；when 条件门禁由动作/产出触发 | Gate Resolver + 尺度门禁 | `scripts/review_scale.py resolve_gate_profile`、`scripts/llm_review.py compile_draft` | 是（结构/一致性；不判断法律质量） | `tests/test_llm_review.py::test_gate_resolver_uses_highest_scale_and_never_lets_model_downgrade`、`test_concise_scale_allows_short_method_but_keeps_hard_gates`、`test_auto_upgrade_from_concise_requires_review_round_then_accepts`、`test_deep_scale_enables_extra_gates_without_disabling_always_gates` |
| 长合同分段审查（v0.4 情况 C）：按真实块边界生成 document_manifest（不重不漏、邻段关系、块→段映射）；逐段 map（段命名空间 ID、本段逐字引文）→全局合议→全量 compile_draft 校验；segments 状态私有落盘 | 分段 manifest/分段校验 | `scripts/long_contract.py`、`scripts/llm_review.py`（manifest/segment-prompt/synthesis-prompt/segment-validate/review --manifest）、`llmReviewer.ts` | 是（结构/证据；不判断法律质量） | `tests/test_llm_review.py::test_document_manifest_partitions_blocks_without_loss`、`test_segment_prompt_is_local_and_synthesis_gathers_all`、`test_segment_result_validator_requires_namespace_and_local_quotes`、`test_review_contract_attaches_manifest_and_report_parts`；`contractReviewLlm.test.ts` 长合同流程 |
| 内部报告分节存储与按需加载（v0.4 情况 C）：逻辑分节 `report_parts/part-XX.json` + `internal_report_manifest.json`；content_sha256/full_report_sha256/block_ids；verify_report_parts 校验齐全/顺序/指纹/合并一致，与报告同批原子发布；report-manifest/report-parts API | 报告分节 | `scripts/report_parts.py`、`llm_review.py review_contract`、`contractReviewService`/routes、`apps/web/src/api/contractReview.ts`、`ContractReviewView.tsx` | 是（结构/完整性） | `tests/test_llm_review.py::test_report_parts_roundtrip_and_tamper_detection`；`contractReviewLlm.test.ts` 长合同流程 report-manifest/part API |
| 审查尺度声明：顶层必须给 `applicability`（proposed_scale/basis/characteristics），缺失/非法反馈模型；生效尺度、scale_triggers、gate_profile 写入审查底稿 | 尺度声明与审计 | `scripts/review_scale.py`、`scripts/llm_review.py compile_draft`、`scripts/llm_report_writer.py` | 是 | `tests/test_llm_review.py::test_invalid_applicability_and_prompt_scale_parameter` |
| 方法论结构门禁：八轴定性/四模块/履约链/三种换位/逐条优先级、模块、问题性质、意见类型、比对视角、约定与法定后果、A 方案必须实质填写 | 结构完整性 | `scripts/llm_review.py compile_draft` | 是（结构/枚举/非空；不评价推理正确性） | `tests/test_llm_review.py::test_methodology_structure_is_gated_not_left_to_free_form` |
| 防过度自由化：红/橙至少两档方案；红+合法性须候选依据；红/橙不得 no_change；红只能 fix_before_signing、橙无红不得 sign_as_is；警告/保留意见须与分级一致 | 分级/方案/结论一致性 | `scripts/llm_review.py compile_draft` | 是（一致性；不代替律师判断） | `tests/test_llm_review.py::test_priority_options_and_legal_basis_gates` |
| 关联条款证据：主引文与 related_quotes 均逐字、唯一、来源块存在；关联引文只用于证明/报告，不作为替换目标 | 证据校验 | `scripts/llm_review.py compile_draft` | 是 | `tests/test_llm_review.py::test_related_clause_evidence_is_verified_but_never_becomes_edit_target` |
| 内部审查报告 ≠ 合同修订文本：只有 `edits[].revised` 进入 DOCX；拦截 revised 中报告标签/Markdown/风险分级finding编号/方法论字段/评述式论证；内部字段可保留分析 | 输出通道分离 | `scripts/llm_review.py _contract_text_leaks/compile_draft`、`scripts/docx_redliner.py _comment_body`、`scripts/llm_report_writer.py` | 是（明显串层；语义仍靠协议+律师） | `tests/test_llm_review.py::test_contract_revision_channel_rejects_internal_analysis_leak`、`test_valid_clause_text_is_not_false_rejected_by_channel_gate`、`test_review_emits_real_tracked_changes_clean_copy_and_report_only_from_validated_edits` |
| LLM 修订版批注只标明修订位置/来源与请律师核验，不复制法条分析、风险分级、A/B/C 方案；分析和方案留在独立底稿 | 溯源最小化 | `scripts/docx_redliner.py`、`scripts/llm_report_writer.py` | 是（文案/结构） | `tests/test_llm_review.py::test_review_emits_real_tracked_changes_clean_copy_and_report_only_from_validated_edits`、`apps/server/src/tests/contractReviewLlm.test.ts` |
| LLM 输出证据必须逐字、唯一且映射到真实正文块；替换目标必须是可编辑完整句段；修订不得含占位符；非法输出返回具体错误供模型修正，不静默跳过 | 校验与反馈 | `scripts/llm_review.py compile_draft` | 是 | `tests/test_llm_review.py`（证据/句段/占位符/冲突等） |
| 仅经校验的 LLM 修订可写回；advice_only/no_change 不写回；无可执行修订或仅追加时不得强迫出现删除修订或伪造修订文件 | 写回边界 | `scripts/llm_review.py review_contract`、`scripts/docx_redliner.py` | 是 | `tests/test_llm_review.py`（替换/仅追加/仅提示） |
| 审查底稿须区分模型意见（待律师核验）、工具核验与实际写回；模型批注不得再写“以引擎规则为底稿” | 溯源与披露 | `scripts/llm_report_writer.py`、`scripts/docx_redliner.py _comment_body` | 是（结构/文案） | `tests/test_llm_review.py::test_review_emits_real_tracked_changes_clean_copy_and_report_only_from_validated_edits` |
| F01 原件和已有成果不得覆盖，冲突不发布 | 回归 | scripts/safe_io.py | 是 | tests/test_rules.py、tests/test_docx_redliner.py：test_F01系列 |
| F02 编辑目标与证据分离，完整区间与指纹核对 | 回归 | scripts/revision_plan.py、scripts/docx_redliner.py | 是 | tests/test_docx_redliner.py：test_F02系列 |
| F03 文档顺序及有效修订回读 | 回归 | scripts/document_model.py、scripts/file_parser.py | 是 | tests/test_docx_redliner.py：test_F03系列 |
| 规则辅助线索：权利义务、违约责任可操作性的文本启发式（仅规则筛查/辅助，不是 LLM 主审，不得由关键词命中冒充审查） | 回归 | scripts/clause_reviews.py、scripts/risk_engine.py、scripts/report_writer.py | 是（文本启发式；不评价法律适用） | tests/test_clause_reviews.py：7项 |
| 追加条款须锚定签名/附件说明之前并把锚点写入修订计划 | 回归 | scripts/revision_plan.py `find_append_anchor`、scripts/docx_redliner.py | 是 | tests/test_docx_redliner.py：test_F03_append_anchor_*、test_F03_tampered_append_anchor_rejected |
| F04 金额先统一单位，不跨多笔总价猜比例 | 回归 | scripts/risk_engine.py monetary_matches、penalty_metrics | 是 | tests/test_rules.py：test_F04系列 |
| F05 不将业务比例当司法调减结论或固定修订比例 | 回归 | scripts/risk_engine.py、references/standard_clauses.json | 是 | tests/test_rules.py：test_F05_no_legal_threshold_or_fixed_rewrite |
| F06 守卫局部匹配，付款和竞业条件分别检查 | 回归 | scripts/risk_engine.py _suppressed | 是 | tests/test_rules.py：test_F06系列 |
| F07 解除权不使用管辖角色过滤 | 回归 | scripts/risk_engine.py _role_applies | 是 | tests/test_rules.py：test_F07系列 |
| F08 标准全文选择与来源指纹随产物输出 | 回归 | scripts/clause_repository.py | 是 | tests/test_rules.py：test_F08系列 |
| F09 报告脱敏，语料只导出类别白名单 | 回归 | scripts/privacy.py、scripts/corpus_refresh.py | 是 | tests/test_rules.py：test_F09系列 |
| F10 A模式无修订全文且拒写，B模式圈外拒写 | 回归 | scripts/risk_engine.py、scripts/revision_plan.py | 是 | tests/test_rules.py、tests/test_docx_redliner.py：test_F10系列 |
| F11 缺修订文不得删除目标 | 回归 | scripts/revision_plan.py、scripts/docx_redliner.py | 是 | tests/test_docx_redliner.py：test_F11_missing_revised_never_deletes |
| F12 清洁版清除源文档已有批注、接受全部修订，修订/跟踪设置正确 | 回归 | scripts/docx_redliner.py _remove_comments/_accept_all_revisions、scripts/wps_compat.py | 是 | tests/test_docx_redliner.py：test_F12系列；tests/test_wps.py：test_clean_* |
| F13 常见类型路由及候选证据 | 回归 | scripts/risk_engine.py classify | 是 | tests/test_rules.py：test_F13系列 |
| F14 比较新增/删除按行计数 | 回归 | scripts/compare.py | 是 | tests/test_rules.py：test_F14_diff_counts |
| F15 失败非零、JSON落盘、警告跨格式展示 | 回归 | scripts/risk_engine.py、scripts/report_writer.py | 是 | tests/test_rules.py：test_F15系列 |
| F16 主能力依赖探测及部署清单 | 回归 | scripts/runtime_check.py、scripts/run.ps1 | 是 | tests/test_metadata.py：test_F16_required_runtime；安装后启动器实测 |
| F17 语料按明确清单递归、排除当前文件、阻止越界 | 回归 | scripts/corpus_refresh.py | 是 | tests/test_rules.py：test_F17系列 |
| F18 未核实法律仅输出待核状态 | 回归 | scripts/legal_sources.py、scripts/report_writer.py | 是 | tests/test_rules.py：test_F18_law_status_not_asserted |
| F19 版本和场景一致性及反向测试 | 回归 | scripts/skill_selftest.py | 是 | tests/test_metadata.py：test_F19系列 |
| WPS审阅设置、批注范围与关系、接受/拒绝后的定位、清洁版终稿 | 回归 | scripts/wps_compat.py、scripts/docx_redliner.py | 是 | tests/test_wps.py：12项专项测试 |
| 发布版本、资源、烙印、层级、绑定表、场景存在性 | 检查1 | bin/skill-craft-verify.exe | 是 | Rust verify六项与业务回归分别执行 |

## 人工核验项

| 项目 | 原因 | 核验方法 |
|---|---|---|
| 风险是否在当前交易成立 | 语义与交易事实不可由正则充分判断 | 对照原文、合同结构、履行背景，记录人工异议或补充 |
| 法律效力、条号与适用时间 | 快照存在不证明现行有效及适用 | 官方来源核对并记录核验时间、适用时间与原文 |
| 标准条款个案适配 | 通用草案不等于当事人具体选择 | 核对角色、业务范围、金额、期限、保留条款及占位字段 |
| Word/WPS视觉与复杂版式 | 本地XML回读不是完整桌面兼容测试 | 审阅窗格和最终视图人工检查；复杂目标列skipped |

本次维护的人工技术核查结果写入修复验收报告。未来每份合同仍需执行个案核验，不以维护验收代替法律意见。机器测试验证已列确定性边界，不宣称规则能够识别全部法律风险。