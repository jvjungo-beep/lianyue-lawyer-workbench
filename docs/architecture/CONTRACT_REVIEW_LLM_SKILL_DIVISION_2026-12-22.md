# 合同审查：LLM 自主完成 vs Skill 协作完成（职责边界与实现）

> 日期：2026-12-22。状态：**未验收 WIP**，仅本地提交；未推送、未合并 `main`、未打 tag、未重启 3090、未删除临时目录。本文回应 2026-12-21 用户在接手后的两点反馈：①「合同审查模块过于机械化，哪些是 LLM 可以自主完成的，哪些是 skill 配合 LLM 完成的，需要区分清楚」；②「skill 应该引导 LLM 去完成读懂交易、实质审查、法律分析、起草修订、自我复核与追问」。

## 一、为什么说之前过于机械化（核验结论）

- 产品原链路 `contractReviewService.ts` 只 `spawn risk_engine.py`，**没有任何模型调用**；`risk_engine.py` 是 21 类关键词/正则规则，`clause_reviews.py` 仍是正则/文本计数拼出的检查点。旧称“独立审查”只是另一层规则筛查，不是 LLM 法律推理。
- 因此 `duration_missing` 把日期当期限、`assignment_restriction` 把“转让物品”误读为转让合同权利义务、`excessive_exemption` 误报，并非三个孤立正则缺陷，而是让规则做语义判断的系统性错位。继续补规则只会更机械。
- 旧规则评分、命中数、`skipped` 被当作审查进度/完成度；`full-fix` 还把“没有 `w:ins`+`w:del`+批注”一律 422，连仅追加或无需修改都被迫制造修改。
- 旧 S1 合成参数测试只证明“给定人工核对参数后写回引擎能落地”，不是产品已具备理解交易、发现问题、追问参数的能力。

## 二、职责划分（不可混淆）

| 类别 | 谁负责 | 具体内容 | 输出性质 |
|---|---|---|---|
| A. LLM 自主完成（主审的大脑） | 文本模型 | 读懂合同类型/法律关系/我方立场/主体/标的/履行结构/条款引用；条款齐备、定义、矛盾、权利义务分配与单向失衡、可履行性、每项义务的“谁—做什么—何时—什么标准—什么证明—不履行怎么办”、违约责任可操作性与救济真空、交易结构自洽与谈判风险；识别争点、约定后果与可能的法定后果、候选法条及适用前提、缺失事实依赖；起草替换/新增条款/备选方案/谈判要点；自我复核与追问 | 待律师核验的审查意见、结构化发现、修订草稿、问题清单；不是最终法律意见 |
| B. Skill 确定性完成（工具/闸门） | 本地 Python 脚本 | 解包 DOCX、按序抽正文块与表格文字、稳定 block_id、文本/文件 SHA-256；校验引文/目标是否逐字且唯一、替换目标是否完整句段且可编辑；校验计划冲突、占位符、锚点；生成真实 `w:ins`/`w:del`/批注、清洁版、回读最终可见文本、原件保护、原子发布；渲染底稿 | 只有文档技术事实与验证结果，**不产生法律结论** |
| C. Skill + LLM 协作（约束下的推理） | 协议/脚本 + 模型 | ① 引文定位：LLM 选原文和理由，脚本映射真实区间/指纹，找不到/不唯一返回具体错误让模型修正；② 替换：LLM 写完整替换句，脚本验证完整句段/可编辑/不重叠/无占位符；③ 新增：LLM 决定缺什么、写完整新条款，脚本锚定签名/附属说明之前并核对指纹；④ 缺失事实：LLM 从已给事实中提取或列 `questions` 追问，不得编造，脚本拒绝占位符；⑤ 法条：LLM 提候选依据/争点，规则库或知识库只做快照检索与状态标注，律师核验；⑥ 写回后：LLM 对清洁版做语义复读，脚本核对 XML/指纹/回读 | 模型判断可验证地落地；工具不替模型判断，模型不绕过工具 |
| D. 只能律师/用户完成 | 人 | 提供真实交易参数与背景、未提交附件/授权材料、确认谈判地位与底线、接受风险、最终法律意见、法条现行性与个案适用、Word/WPS 桌面逐项接受拒绝与版式 | 最终意见/验收结论 |

## 三、Skill 如何“引导”LLM（本次落地）

1. **主审协议是技能的一等资源**：`skills/contract-review-3.4.1/references/llm_review_protocol.md` 明确五个阶段（读懂交易→实质审查→法律分析→起草修订或追问→自我复核）及输出 JSON 契约；`SKILL.md` 改写为 LLM 主审为默认第一能力，规则引擎降为显式标注的可选辅助/存量筛查。
2. **脚本把协议变成真实任务**：`llm_review.py prompt` 读取实际 DOCX 抽取最终可见正文块（每个块含 `block_id`、序号、位置、`in_table`、原文、hash），把协议全文作为 system 消息，把审查立场、模式、类型线索与全部真实正文块作为 user 消息输出给宿主模型。提示里没有任何规则命中结论，`contract_type_hint` 明确仅供参考、实际类型由模型读后判断。
3. **严格结构化产出**：`contract_understanding`（类型、判型依据、我方角色、当事人、标的、履行结构、交叉引用、摘要）；`findings`（语义分类、严重程度、标题、证据块/逐字引文、问题分析、约定后果、法定分析、候选法条、建议、action=`replace|append|delete|advice_only|no_change`）；`edits`（替换/删除原句 target_quote + 替换完整 revised / 新增 revised / delete 仅 target_quote；advice/no_change 不生成 edit）；`questions`（关联发现、待确认事实、具体追问、为何影响）；`assumptions`、`not_reviewed`、`overall_conclusion`。
4. **模型输出必须过热校验，错误反馈模型修正**：`llmReviewer.ts` 最多 3 次尝试；Python 校验失败时返回具体路径化错误清单（逐字引文不匹配/歧义、只改半句、占位符、动作不一致、重叠、错立场、编造 block 等），Node 把上一轮原文作为 assistant 消息、把错误反馈作为 user 消息请模型重新输出完整 JSON；**不静默 skipped、不退回关键词规则冒充完成**。三次仍不合格 → `CONTRACT_LLM_OUTPUT_INVALID` 明确失败，记录失败审查，不发布部分修订。
5. **模型可用性前置**：默认 `reviewEngine='llm'`；模型通道不可用（隐私模式禁用云端、缺密钥、配置错误）在创建临时项目/审查记录前返回 503 `CONTRACT_LLM_UNAVAILABLE`，绝不退回规则宣称完成。显式 `rules` 仅供兼容/离线辅助筛查，界面与记录标注“旧规则筛查（辅助，不是主审）”。
6. **报告与界面区分来源**：`llm_report_writer.py` 输出“LLM 主审底稿”，固定区分模型理解/发现/建议（待律师核验）、法条候选（未核实）、工具核验与实际写回结果；模型修订批注标题为“LLM审查建议”，提示为模型建议稿；不再写“以引擎规则为底稿”。前端记录/历史显示 `LLM 主审 · 模型标注` 或“旧规则筛查（辅助/兼容）”，统计改为“写回替换/写回新增/模型审查发现/写回失败”。
7. **模型配置沿用既有通道**：`resolveChatModel()`/`createModelClient()`/`getModelRequestDefaults()` 复用 `modelProvider.ts`；云端受 `allowCloudModels` 隐私门禁，支持本地/内网端点；不新增供应商、不记录密钥。`reviewerLabel` 仅写模型/通道展示名。

## 四、写回口径（LLM 路径）

- 只有 `replace/append/delete` 且通过校验的 finding 进入 `fix_scope='in'`；`advice_only/no_change` 仅意见。replace/delete 的 `evidence_locations` 由工具在真实 DOCX 计算，不采用模型自由给出的偏移；append 复用 `find_append_anchor`，仍写入签名/日期/“以下为签约”/附件过渡说明之前，同段签名先拆段，指纹不符拒绝。`delete` 生成真实 `w:del`（清洁版接受后该句段消失，仅删除时允许无 w:ins）；与交易无关的模板残留应删，不得为写回改写成保留版。
- **替换/删除型修订**：仍必须真实 `w:ins`+`w:del`+批注，回读通过；**仅追加条款**：真实 `w:ins`+批注即有效，不强迫出现 `w:del`（此前 append-only 422 的机械口径在 LLM 路径修正；rules 兼容路径行为保留）。
- **模型结论为无需修改/仅提示/仅追问**：是有效审查结论——成功登记、交付审查底稿 JSON；不生成修订版/清洁版 DOCX，不伪造修订痕迹。记录 `redlineAvailable=false/cleanAvailable=false`，界面明确说明“不是审查失败”。
- **一致性门禁**：LLM 声称写回修订时，必须声明编辑数=实际 applied+appended 且 skipped=0；否则 422 `CONTRACT_LLM_WRITEBACK_INCOMPLETE` 不按成功登记。`outcome` 与 edits/risks/输出路径不一致也拒绝。
- `rules` 路径代码保留供历史/辅助；服务端测试中对旧路径的调用改成显式 `reviewEngine:'rules'`，不再借缺省值伪装主流程。

## 五、变更文件

- Skill：新增 `references/llm_review_protocol.md`、`scripts/llm_review.py`、`scripts/llm_report_writer.py`、`tests/test_llm_review.py`（11 项）；更新 `SKILL.md`、`CHANGELOG.md`、`_meta.json`、`references/registry.md`、`references/revision_contract.md`；`scripts/report_writer.py` 按 `review_engine=llm` 分派新报告；`scripts/docx_redliner.py` 批注区分模型建议稿。
- 服务端：新增 `apps/server/src/modules/contractReview/llmReviewer.ts`；修改 `contractReviewService.ts`、`routes/contractReview.ts`、`tests/contractReviewService.test.ts`（旧路径显式 rules）；新增 `tests/contractReviewLlm.test.ts`（7 项，使用注入的模型桩，真实调用本地 Python 校验/写回）。
- 共享与前端：`packages/shared/src/types.ts` 增加 `ContractReviewEngine`、记录 `reviewEngine/reviewerLabel`、风险摘要 `title/action/origin`；`apps/web/src/api/contractReview.ts` 默认提交 `reviewEngine=llm`；`ContractReviewView.tsx`、`TodayDashboard.tsx` 更新来源标注/文案/统计/仅意见结论提示。

## 六、验证与未测边界

- 自动门禁（2026-12-22）：`pnpm build` exit 0；`pnpm test:all` 相关结果：服务端 **642/642**（原 635 + 新 7）、Web **124/124**、Legal MCP **4/4**、Python 委托生成器 **141/141**、执行计算 **1/1**、module7 **PASS**。
- 技能定向：`test_llm_review` 11 + `test_clause_reviews` 7 + `test_docx_redliner` 26 + `test_wps` 12 = **56/56 OK**；`skill_selftest.py` `errors=0`；既有 `test_rules` 34 项中 33 通过、1 项为既有 macOS `/var` 与 `/private/var` 路径断言，本轮未改该断言。
- 新测试证明：协议提示确实进入模型消息并含真实正文块；模型意见（桩）经证据/句段/占位符/冲突/立场校验后生成真实可解包修订（w:ins/w:del/批注）与清洁版；校验失败反馈并第二次修正成功；三次仍不合法明确失败不发布；append-only 无 w:del 可成功；无修订结论只交底稿且不生成 DOCX；模型不可用不建临时项目；rules 路径显式兼容。
- **未测/不得宣称**：本轮所有模型调用均为测试桩，**没有调用任何真实文本模型**，未验证真实模型在本协议下的判型、实体审查质量、法条候选准确性、追问质量、长合同上下文与延迟/token 成本；浏览器 UI 只通过构建/类型检查，未重跑真实 Chrome 走查；未做 Word/WPS 桌面逐项接受拒绝；未做真实合同/律师复核；未重启 3090，线上仍为旧进程。旧 `ui-contract-flow.mjs` / `ui-contract-real-samples.mjs` 基于旧规则/独立审查文案，尚未按 LLM 主审重写，不得当作当前验收结果。

## 七、下一步建议

1. 用真实模型（隔离库、合成或公开样本）跑通 `prompt → 模型 → review`，先观察真实输出被校验拒绝的频率与原因，据此调协议/提示，不通过加关键词规则规避。
2. 长合同上下文管理（按条款块分段阅读 + 全局综合/交叉复核）与金额/期限等参数表由 LLM 提取、用户确认的交互；抽取不得编造。
3. 真实模型质量评估与律师评阅；法条候选需要官方法源检索并保留待核验状态；Word/WPS 桌面与用户验收另行。
4. 更新/重写浏览器走查脚本与证据，不沿用旧 72/72、55/55 等仅适合规则路径的结论。

## 八、方法论整合：把《完美的合同》审查方法融入 Skill（2026-12-22 01:xx 追加）

用户进一步要求加载工作区《合同审查_思维体系方法与实施路径.md》，与现有 skill 对接并区分 LLM 工作、skill 引导、skill 配合与防过度自由化门禁。本轮已完成：

### 8.1 资源与引导

- 新增技能自有文档 `references/review_methodology.md`：把原书方法的交易目的/反向诉讼六问、四模块合同地图、八轴定性、内五外五质量视角、三比对（五道闸门/四条链）、条款七问、假设—处置与场景推演、四项验收、问题分级与意见五类、修改五层与四维边界、A/B/C 方案、三种换位、总体意见、特殊文本/主动调查、边界与“不要用清单代替判断”整理成 LLM 工作手册（不复制全书，明确是方法不是法律结论）。
- `llm_review.py prompt` 的 system 消息 = 主审协议（`llm-review/1.1`）+ 方法手册全文，再附真实正文块；即模型不是收到泛泛“请审查”，而是收到分阶段方法、输出契约与硬约束。
- `SKILL.md` 的资源/绑定表/工作流程同步：LLM 负责判断与起草；skill 用提示协议、结构模板、校验反馈引导；skill 只在文档技术层配合。

### 8.2 结构化落地（LLM 自己填写，脚本不代写）

- `contract_understanding` 新增：交易目的、审查目的（实际交易/决策参考/不明确）、质量层面（营业/商务/专业/专家/不明确）、审查深度与交易地位依据；八轴定性 `classification` 每轴有判断；四模块 `four_functions` 每模块有对应块/评价/缺口；履约链 `performance_chain` 每步含步骤、责任方、时间、动作、标准/交付物、证据、失败处理、块；关键时间轴/金额链/文件与优先顺序/引用关系/初筛红旗。
- `findings` 由单一严重度升级为方法台账字段：`priority`（红/橙/黄/蓝，映射界面 severity 高/高/中/低）、`module`、`issue_nature`（合法/失衡/明确/结构/证据/语言）、`opinion_type`（说明/建议/疑问/提醒/警告）、`lenses`（约定—法定/现实—理想/条款—条款）、主引文 + `related_quotes` 关联条款引文（逐字校验）、约定与法定后果分列、候选依据、建议、`options` A/B/C。
- 新增 `self_review`（换成对方/裁判者/履行人员 + 一致性形式复核）与 `recommended_next_step`（先处理阻断/谈判/缓释后签/按现状可签/信息不足）；`overall_conclusion` 定位为给决策者的总体意见。
- 报告展示八轴/四模块/履约链、每条发现的优先级/模块/性质/意见类型/视角/A-B-C、主/关联证据、三种换位复核与结构化下一步；UI 列表风险标签改为红/橙/黄/蓝优先级并显示模块、性质/意见类型与模型建议下一步（待律师核验）。

### 8.3 防止 LLM 过度自由化的新增门禁（脚本只校验结构与一致性，不判断推理正确性）

1. 八轴、四模块、履约链至少一步且各字段非空；三种换位四字段非空；缺省/空泛输出被拒并反馈模型。
2. 每条发现必须给优先级/模块/问题性质/意见类型/非空比对视角、分析、约定后果、法定分析、A 方案；红/橙必须再有 B 或 C 至少一档；红且 `issue_nature=legality` 必须给候选法律/标准依据（待核验）；红/橙不得 `no_change`。
3. 结论一致性：存在红色只能是 `fix_before_signing`；有橙色且无红色不得 `sign_as_is`；优先级/下一步/选项矛盾会退回。
4. `related_quotes` 与主引文同样必须逐字、唯一、block 存在；关联引文只作证据/报告/交叉对照，**不改变替换目标或自动写回**。所有原有证据/完整句段/占位符/角色/重叠/无静默跳过/真修订门禁继续有效。
5. 门禁不是“判得对”的保证：模型仍可能遗漏、误判法律或给出不适当商业方案；报告/界面统一标待律师核验，法条待核验，未审与事实缺失由模型输出 + 工具统一边界双披露。不能用问题数/清单勾选数作为质量指标（与手册“防止数字游戏”一致）。

### 8.4 本轮验证（方法论整合后）

- 技能定向：`test_llm_review` **14/14**（新增结构门禁、优先级/方案/结论一致性、关联引文校验）+ clause 7 + docx 26 + wps 12 = **59/59 OK**；`skill_selftest` errors=0。
- Node 新增/更新测试 7/7 使用模型桩验证新 schema、字段映射、报告写入与 UI DTO 的优先级/模块/性质/意见类型/A-B-C/下一步；`pnpm build` exit 0；`pnpm test:all` exit 0：服务端 **642/642**、Web **124/124**、MCP **4/4**、Python **141/141**、执行计算 **1/1**、module7 PASS。
- 仍未调真实模型、未重跑真实 Chrome/Word/WPS、未做真实合同/律师验收；回归结果见本轮交接文档。

## 九、输出通道分离：内部审查报告 ≠ 合同修订文本（2026-12-22 07:xx 追加）

用户指出：很多方法论内容是给律师的内部分析报告，不能把交易目的、交易模式、逻辑推理写进合同修订稿。本轮将原隐含约定升级为**显式双通道 + 技术门禁**，协议升至 `llm-review/1.2`。

### 9.1 两个通道

| 通道 | 归属/去向 | 包含内容 |
|---|---|---|
| **内部审查底稿**（供律师/委托人，不进入合同 DOCX） | 报告 JSON/Markdown，界面展示；可下载为内部底稿 | `contract_understanding`（交易目的/模式推断、八轴、合同地图、四模块、履约链、时间/金额/文件链、红旗）、`findings` 的 `analysis`/`agreed_consequence`/`statutory_analysis`/`legal_basis_candidates`/`recommendation`/`options`（A/B/C）、`self_review`、`questions`、`assumptions`、`not_reviewed`、`recommended_next_step`、`overall_conclusion`、`edits[].reason`/`anchor_hint` |
| **合同修订文本**（进入 DOCX 修订版/清洁版） | 修订版：仅替换/新增条款 + 最小批注；清洁版：纯合同最终文本、无批注/修订痕迹 | **只有 `edits[].revised`**（replace 的目标原句 `target_quote` 只作定位；`revised` 为规范条款正文；append 为新增条款正文）。A/B/C 中只有与主方案对应的 `revised` 进入合同；`fallback/bottom_line` 永远是内部备选，不会同时写入。 |

推断的交易目的/使用场景/谈判地位不得伪装成合同鉴于条款或标的条款；确需写入须有委托人确认的真实交易安排。仅提示、需商业决策、无法修改只可缓释的内容使用 `advice_only/no_change`，不产生修订正文。

### 9.2 落地改动

- `llm_review_protocol.md`：新增强制章节“输出通道分离（强制）：内部分析报告 ≠ 合同修订文本”，列明字段归属、6 条边界、典型串层错误；写作约束强调 revised 只能是可直接写入合同的条款。`review_methodology.md` 新增 §5.4；`SKILL.md`、registry、revision_contract、CHANGELOG、_meta 同步；协议版本 `llm-review/1.2`。
- `llm_review.py`：新增 `_contract_text_leaks` 与 `_ANALYSIS_LEAK_PATTERNS`，对可执行 `revised` 拦截：Markdown 加粗/代码/标题引用、报告标签（审查意见/问题分析/风险等级/优先级/处理建议/方案 A/B/C/理由/分析/结论等）、内部报告元语言（本次审查/模型认为/详见底稿/本报告等）、finding/question 编号、红橙黄蓝分级标签、待核验/建议稿元信息、方法论字段标签（交易目的：/交易模式：/质量层面：等）、评述式论证语言（建议修订为/综上所述/理由如下等）。命中返回具体错误并反馈模型重答，不写回；内部字段中出现这些分析语言不受限。门禁是防明显串层的技术防呆，语义边界仍由协议+律师判断。
- `docx_redliner._comment_body`（LLM origin）：修订版/清洁版批注不再复制建议、法条候选、风险分级、A/B-C 或推理，只保留“LLM审查建议 · 类别/标题 + 处理方式 + 模型建议稿待律师核验 + 分析与方案见独立审查底稿、不写入合同正文”的定位提示。清洁版仍去除全部批注并接受修订，是无分析、无批注的纯合同文本。规则路径旧批注逻辑保留。
- `llm_report_writer.py`：标题/声明明确为“内部审查工作底稿”；各节标题标注“内部报告/不写入合同正文”；第五部分明确“拟写入合同修订版的条款文本（仅此部分条款文本进入 DOCX，分析/理由/方案不进入）”。
- Web/UI：下载链接改为“内部审查底稿 JSON（不写入合同 · 待核验）”“下载合同修订版 DOCX（含修订/定位批注）”；说明与方法论信息明确只存内部底稿、不进入 DOCX；清洁版为纯合同文本。

### 9.3 验证

- Python `test_llm_review` **16/16**：新增 `test_contract_revision_channel_rejects_internal_analysis_leak`（8 类串层文本被拒，并验证同样语言可留在内部字段/报告）与 `test_valid_clause_text_is_not_false_rejected_by_channel_gate`；原修订写回测试增强为解包校验修订版/清洁版 DOCX 正文与批注不得含民法典法条分析、A/B/C、风险分级、交易目的等内部分析，仅含规范性修订条款与最小定位批注。
- Node `contractReviewLlm.test.ts` **7/7**（桩）：加强校验下载 DOCX 批注仅指向独立底稿、不含法条/A-B-C 或分析；清洁版/修订版正文无内部分析。
- 整组技能定向 **61/61 OK**（llm 16 + clause 7 + docx 26 + wps 12）；`pnpm build` exit 0；`pnpm test:all` exit 0（服务端 642/642、Web 124/124、MCP 4/4、Python 141/141、执行计算 1/1、module7 PASS）。仍全部模型为桩；真实模型是否遵守通道分离、门禁误杀/漏拦率、真实 Word/WPS 显示与律师验收未测。
- 以上职责/流程/契约/门禁/API/验收/差距已汇总为模块规格草案 [MODULE4_CONTRACT_REVIEW_SPEC_2026-12-22.md](MODULE4_CONTRACT_REVIEW_SPEC_2026-12-22.md)，2026-12-22 用户评审后升为 **v0.2-draft**：确认 D-D3 新口径；简单合同可简写；长输出/长合同分段加载不压缩；门禁按尺度/动作/产出自动匹配（Gate Resolver/concise-standard-deep，硬底线 always）；范围优先级分情况；独立 JSON Schema/审计尝试耗时/草稿保留周期以后做。v0.2 新增机制未实现未验证，当前代码仍为静态全字段单次调用。

> v0.3-draft（2026-12-22 后续）：已按用户同意完成 SPEC 对照复核并落地 §16 情况 B（尺度自适应/Gate Resolver，`llm-review/1.3`、`review_scale.py`），修 3 处实现缺陷；§5.10 分段加载（情况 C）仍未实现。

> v0.4 情况 C（2026-12-22 后续）：已实现长合同 `document_manifest` + 逐段 map→全局合议 + 分段校验，以及报告分节存储/`internal_report_manifest.json`/按需加载 API/UI；模型单次输出超限的多 part 生成仍未实现。


> v0.5 情况 E 首项（2026-12-22 后续）：新增 `GET /api/contract-reviews/:id/report-data` 与 `InternalReportView.tsx` 人类可读内部报告全文页面（只读、不写 DOCX）；用户决定模型单次输出超限的多 part 生成暂不做，仅 `finish_reason=length` 口子提示。


> v0.6 情况 E 另一项（2026-12-22 后续）：已实现逐项补参数→重审预览→确认计划→写回（supplement-preview/supplement-confirm API、SupplementReviewModal、ContractReviewView 补参数重审按钮）。


> v0.7 后续（2026-12-22）：内部报告 Markdown 导出（审查底稿.md、download?kind=report_md、DTO reportMarkdownAvailable、UI 链接）；入口位置由用户 2026-12-22 决定交由 A 侧确定（首页隐藏提示明确告知）。
