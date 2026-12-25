# CHANGELOG — contract-review

## [3.4.1] - 2026-09-06

- **本地工作台补丁（2026-12-22 长合同分段 + 报告分节，情况 C）**：新增 `scripts/long_contract.py`（document_manifest 按真实块边界切分不重不漏；分段结果 `S01-` 命名空间/本段逐字引文校验；`manifest_consistency_errors`）；`scripts/report_parts.py`（逻辑分节 `report_parts/part-XX.json` + `internal_report_manifest.json`，content_sha256/full_report_sha256/block_ids，verify/merge 校验，`stage_report_parts` 与报告同批原子发布）；`llm_review.py` 新增 CLI `manifest` / `segment-prompt` / `synthesis-prompt` / `segment-validate`，`review --manifest` 成功时附 `document_manifest`+`segmentation`；`tests/test_llm_review.py` 21→26 项。仍未做模型输出超限多 part 生成。
- **本地工作台补丁（2026-12-22 审查尺度自适应 + Gate Resolver）**：新增 `scripts/review_scale.py`（`compute_structure_facts` / `structure_floor` / `resolve_gate_profile` / 声明式 GATE_DEFINITIONS）；协议升至 `llm-review/1.3`：顶层 `applicability`（proposed_scale/basis/characteristics），`effective_scale = max(请求, 结构地板, 模型建议, 产出特征)`，模型不能降级；`concise` 允许方法论简写但硬门禁 always 全保留；`deep` 追加 S-DEEP-01（red/orange 须 fallback+bottom_line）、S-DEEP-02（files_and_precedence 非空）、S-DEEP-03（assumptions 非空）；`compile_draft`/`review_contract` 支持 `requested_scale`/`accepted_scale`，失败响应带 effective_scale 供 Node 下一轮 `--accepted-scale` 重验；底稿记录 `effective_scale`/`scale_triggers`/`gate_profile` 并在报告显示；协议文档补充字段上限与 quote 合计唯一口径。`test_llm_review` 16→21 项。

- **本地工作台补丁（2026-12-22 输出通道分离）**：按用户指出“方法论很多是内部分析报告，不能写进合同修订稿”，明确并强制两通道：`contract_understanding`/分析/约定与法定后果/风险分级/候选依据/A-B-C/复核/追问/下一步只进入独立内部审查底稿（报告各节标明不写入合同）；只有 `edits[].revised` 的规范条款正文进入 DOCX。协议升至 `llm-review/1.2`，新增“输出通道分离”强制章节与方法手册 §5.4；`compile_draft` 新增 `_contract_text_leaks` 门禁，拒绝 revised 中报告标签、方法论字段标签、风险分级、finding/question 编号、Markdown、模型/审查元语言、评述式“建议修订为/综上所述”等并反馈模型修正；合法条款正文有回归防误杀。LLM 修订版批注最小化为修订/来源/律师核验提示，不再把建议、法条候选、分级或 A-B-C 复制进 DOCX；报告标题/声明明确内部分析、唯一进入 DOCX 的第五部分及纯合同清洁版。测试 `test_llm_review` 14→16 项，Node 桩测试增加 DOCX 正文/批注泄漏断言。仍未真实模型/桌面验收。
- **本地工作台补丁（2026-12-22 方法论整合）**：将用户提供的《合同审查：思维体系方法与实施路径》（《完美的合同（第四版）》方法提炼）内化为 `references/review_methodology.md` 并随协议一起注入主审提示：以交易目的为起点，八轴定性、四模块合同地图、履约链（步骤—责任方—时间—动作/标准—证据—失败处理）、三比对（约定—法定/现实—理想/条款—条款五闸门与四链）、七问/假设—处置/反向诉讼/三项换位/四项验收、红橙黄蓝分级、五类意见、A/B/C 方案、最低层级介入与适配质量层面。协议升级 `llm-review/1.1`；`compile_draft` 增加方法论结构门禁（八轴/四模块/履约链/三种换位/每条发现优先级/模块/性质/意见类型/比对视角/主与关联引文/约定与法定后果/A 方案）；防过度自由化门禁（红/橙至少两档方案、红+legality 须候选依据、红/橙不得 no_change、红只能 fix_before_signing、橙无红不得 sign_as_is、related_quotes 逐字唯一但只作证据不定目标）；报告/UI 呈现优先级、模块、性质/意见类型、A-B-C、复核、总体下一步；测试 11→14 项。仍为 WIP：未真实模型实测/桌面验收，未改旧规则辅助路径。
- **本地工作台补丁（2026-12-22 LLM 主审主链路）**：按用户“合同审查过于机械化，须区分 LLM 自主完成与 skill+LLM 协作”的反馈，重构主审方式：新增 `references/llm_review_protocol.md` 五阶段主审协议（读懂交易→实质审查→法律分析含约定/法定后果→起草修订或追问→自我复核）与 `scripts/llm_review.py`（`prompt` 生成受协议引导的消息+真实正文块；`review` 校验模型 JSON：逐字唯一引文、可编辑完整句段替换目标、禁止占位符、禁止编造/未知事实只能追问、action/finding/edit 一致、重叠与角色检查；校验错误反馈模型重答，不静默跳过；校验后复用 revision_plan/docx_redliner 生成真实修订/清洁版并回读）。新增 `scripts/llm_report_writer.py`，底稿区分模型意见（待律师核验）、工具核验与实际写回；模型修订批注改为模型建议稿提示。仅提示/无需修改不生成修订文件；仅追加为真实有效修订不强迫出现删除修订。旧 `risk_engine.py`/`clause_reviews.py` 规则降级为可选辅助线索/存量筛查，不再是主审。新增 `tests/test_llm_review.py` 11 项；真实模型与桌面验收另行进行，未宣称完成。
- **本地工作台补丁（2026-12-21 三项阻断缺口修复）**：新增 `scripts/clause_reviews.py`，在规则命中之外固定输出“权利义务独立审查”（条款定位、双方权利义务齐备、对等性、可履行性、对应责任、法定后果）与“违约责任可操作性独立审查”（违约情形、责任主体、责任方式、金额/计算公式、起算日、上限、催告/解除/举证、法定后果）两张清单；每个检查点带检查结论、证据位置/引文/指纹，每个发现带分级、标准、缺口、建议及是否可自动写回；报告单列审查范围/未审项与独立审查章节，未约定时同时说明法定违约责任而非称无责任。追加条款不再 `doc.add_paragraph()` 落文末：`revision_plan` 的 append 带锚点，写回锚定到签名/签署日期/“以下为签约”/“以上为标准条款…以下附属条款”之前，支持同一段正文内嵌签名的安全拆分并拒绝指纹不符的锚点。新增 `tests/test_clause_reviews.py` 7 项与追加锚点回归；技能定向 `test_clause_reviews` 7/7、`test_docx_redliner` 26/26、`test_wps` 12/12（合 45/45）。
- **本地工作台补丁（2026-12-21）**：按用户确认修正“清洁版”语义——清洁版=在修订版基础上接受全部修订并去除所有批注的最终稿（不含 `w:ins`/`w:del` 修订痕迹与批注锚点，关闭修订跟踪）；修订版语义不变。新增清洁版接受源文档既有修订/页眉修订与无残留验证；复核加固补上 generic Part 的脚注/尾注/术语表接受、`delText`/`delInstrText` 显式移除、WordprocessingML 命名空间限定与源文档被跟踪删除表格行/单元格端到端（tests/test_wps.py 12 项、tests/test_docx_redliner.py 22 项）。
- WPS/Word审阅兼容：显式启用trackRevisions与revisionView；修复原件关闭标记不被覆盖及设置元素顺序问题。
- 替换批注圈定删除与插入两部分，接受/拒绝任一方向均有有效原文目标；补齐CommentText/CommentReference及批注局部字体。
- 保存后验证新增批注ID、范围/引用顺序及关系；失败不发布；报告区分结构验证和桌面验证。
- 增加8项WPS专项结构/行为回归。本轮用户要求暂停WPS操作，未完成桌面实际交互验证，不宣称已通过。

## [3.4.0] (2026-09-06) — 修复F01—F19并建立修订计划契约

用户原话：“逐项实施修复”。修复依据为2026-09-06架构与BUG审查报告。

- F01/F02/F03/F11/F12：排他写出保护原件，正文完整句段与原文指纹定位，证据和编辑分离，最终修订视图回读，缺文本拒写，清洁版清除旧批注。
- F04/F05/F06/F07/F13：Decimal金额单位统一；违约金比例只作业务待核；局部守卫、金额期限分别检查；解除权不复用管辖过滤；常见合同及服务承揽档案与实际判型证据。
- F08/F09/F10/F15/F18：版本化内置条款库及来源指纹；报告脱敏、固定类别语料；各入口模式边界；非零失败码、JSON落盘、警告与实际写回状态；法律来源待核与快照状态分开。
- F14/F16/F17/F19：差异按行计数；依赖锁定和能力启动器；项目语料按清单写技能外；版本场景及确定性反向测试。
- 附带复查修复：使用正确OOXML trackRevisions设置；复杂run不拆分复制；圈外共享句段保护；重叠编辑整体转人工。

兼容变化：schema=2.0，旧结果须重跑；风险ID penalty_high保留但含义为业务筛查，不再自动固定改价。类型档案新增服务与承揽类。含占位、统计风险或复杂位置通过修订计划人工适配，报告明确未执行原因。输出已存在不再覆盖。项目旧D盘条款库不再隐式消费，改内置自含草案。原历史模板低分断言不再作为签约依据。

备份与原始测试保存于技能外 D:/codex test/contract-review-audit-20260906/backup/contract-review-3.3.3 与 legacy-tests-3.3.3。此次没有修改skill-crafting或skill-guard共用规则，故不触发跨技能pair修改流程。构建工具链继续使用Go+Rust，业务实现保持Python。

新版测试使用unittest场景和全文/指纹断言；旧版130个布尔断言与新版场景数不作同口径比较。验收和四层复查结果见随交付目录的修复验收记录。人工法律适用与Word/WPS桌面视觉审阅不被确定性门禁替代。
## [3.3.3] (2026-09-05) — 架构级深度审查（规则 14 四层）：脱敏 P1 修复 + 批注锚点段落层 + 多处健壮性

**背景**：v3.3.2 完成目录版本号同步与烙印后，补齐欠账——按 skill-crafting 规则 14 对全技能执行四层架构级深度审查（4 个并行走查 + 全文件系统化读取），skill_audit --strict 首次纳入交付门禁（bin/ 自含验证器后 FAIL 0/WARN 0）。

**P1 修复（2 处）**：
1. **mask_sensitive 脱敏在中文语境大面积失效**（risk_engine.py）。原实现用 `\b` 定数字边界——Python re 的 `\w` 含 CJK，中文字符与数字之间不构成 `\b`，而合同里「身份证号320...」「电话138...」「卡号622...」几乎全是中文紧贴数字的写法 → 正则整体失配，敏感原文会进入 anchors/matched 输出。修复：改 `(?<!\d)`/`(?!\d)` 数字前后向断言（与字符类型无关）。新增 5 例中文边界回归（身份证/手机/银行卡紧贴中文 + 金额与编号不误脱敏）。
2. **docx 写回批注锚点嵌套在 w:ins 内部**（docx_redliner.py `_mark_comment`）。commentRangeStart/End 与 commentReference 原被塞进 w:ins 子级，Word 对"圈定整处修订"的批注高亮与定位常失效错位。修复：锚点改为 w:p 直接子级——crs 用 addprevious 置于 ins 前，cre/ref_r 用 addnext 置于 ins 后。新增回归：断言 commentRangeStart 不出现在任何 w:ins 元素内部。

**P2 修复（4 处）**：
3. **skill_selftest 版本正则过宽**：`## \[?v?([\d.]+)` 会误匹配「## 1. 简介」式编号小标题，取首个匹配可致版本联动误报 FAIL；收紧为完整语义化 token（`\d+\.\d+(?:\.\d+)?` + 边界断言）。SKILL.md frontmatter version 带 v 前缀时与 _meta 比对失配，统一剥 v。
4. **corpus_refresh SKIP_DIRS 含通用目录名**（corpus/scripts/tests/references）：用户项目下同名合同目录会被静默跳过不入语料。收窄为技术性目录（.workbuddy/_build/__pycache__/node_modules/target/toolchain）。
5. **docx_redliner 缺键 KeyError 中断整批**：category/recommendation/legal_basis/id/revised 任一缺失即循环中途崩溃、后续风险全部丢失。统一 .get 兜底；revised 缺失转 skipped 不写回。
6. **SKILL.md 目录结构树遗漏**实际存在的 bin/、_craft_meta.json、scripts/test_lint.py、scripts/skill_selftest.py（均被 registry.md 引用）；corpus_refresh 描述补"递归"。

**P3 修复（4 处）**：--emit-docx help 文案与实际产物名对齐；corpus_refresh --out 裸文件名时 makedirs('') 抛错；compare.py 控制台输出补 utf-8 reconfigure；写回时 best-effort 确保 settings.xml 含 w:trackChanges。

**深度审查排除的误报（留测试看守）**：python-docx 1.2.0 保存时按 parts 重建 [Content_Types].xml，新建 comments part 的 Override 会自动写入——新增回归用例实证（"修订版 Content_Types 含 comments Override" PASS），防止未来版本回归。

**登记的排期/边界项**（registry.md 已知边界）：require_absent 缓解因素守卫语义（auto_renewal/non_compete/deposit_risk）收窄到同句共现需重调全量基线，排期复核；docx 写回不检索表格/文本框为已明示局限；双 id 计数器为观察项。

**验证**：tests/test_rules.py 103 项 + tests/test_docx_redliner.py 27 项 = 130 项全绿；skill_selftest 失败数 0；skill-craft-verify 六检 OK；skill_audit --strict FAIL 0/WARN 0。目录版本号同步为 contract-review-3.3.3。

## [3.3.2] (2026-09-05) — 语料刷新链路增强 + 目录版本号同步

> 格式说明：自本条起 CHANGELOG 顶条目采用 `## [X.Y.Z]` 括号格式——这是 skill-craft-verify（Rust 六检）check 1 的解析契约；本技能 skill_selftest 已同步放宽为兼容 `## [X.Y.Z]` 与 `## vX.Y.Z` 两种格式（取首个匹配）。

**背景**：实施计划收尾（WP4.5 语料刷新）发现 corpus_refresh.py 仅单层扫描根目录，`合同模板库\` 下 7 份新标准模板进不了语料；用户随后明确存量文书定位（历史范本，非在履行合同）并要求同步目录版本号。

**修改**：
1. `scripts/corpus_refresh.py`：`scan_directory` 由 `os.listdir` 单层扫描改为 `os.walk` 递归扫描——SKIP_DIRS 排除 `.workbuddy`/`_build`/`corpus`/`scripts`/`tests`/`references` 及隐藏目录；`file` 字段改为存相对路径（可区分子目录同名文件）。**编辑事故记录**：改循环时内层循环体缩进丢失，循环体掉出 for 导致仅 4 条记录——靠"记录数骤降"回读发现；教训：改循环结构必须回读缩进并核对产出量级。
2. 语料重跑：75 条记录（新增 `合同模板库\` 7 份标准模板 0–18 分 + `标准条款库\` 2 份）；errors 2 为合理排除（报价 PDF 无解析模块、律所抬头文件过短），维持不变。
3. `corpus/INDEX.md` 按新基线全量同步：头部 55→75 份、各类型份数/平均分/高频规则 ID 重算（对照 JSON Counter 重算非估算）、新增「标准模板基准」节（7 份模板通用视角分数 + 甲/乙双视角验收指针）、口径说明更新（.doc 已全部转换入语料、新增存量文书定位：历史范本非在履行合同，不纳入合同履行管理表）。

**验证**：unittest 回归（test_rules 98 + test_docx_redliner 24）失败数 0；skill_selftest 失败数 0；抽样验收（劳务/采购/合伙 3 模板 × 甲乙双视角）高风险均 0。目录版本号同步为 `contract-review-3.3.2`。

## v3.3.1 (2026-09-05) — 排查修复：批注追加丢失/id 冲突、run 文本顺序、html 分区、自检降级

**背景**：用户要求对 SKILL 排查潜在运行冲突与代码 BUG。系统性排查 v3.2.0/v3.3.0 两轮新增代码（引擎 anchors 链路、docx 写回、渲染层、CLI 组合、文档一致性共 40+ 检查点），确认并修复 4 处。

**修复**：
1. **已批注文档二次写回：新批注丢失 + id 冲突（中风险）**。两个叠加缺陷：a) 批注 id 固定从 100 起，原合同已有批注 id 占用区间时会撞车；b) `_add_comments` 追加分支赋 `part._blob`——但 python-docx 加载后的 comments part 是 `CommentsPart`（XmlPart 子类），`blob` property 序列化内部 `element`，对 `_blob` 的赋值被完全忽略，追加的批注全部静默丢失。修复：写回前解析现有批注最大 id（cid 从 max+1 起）；追加分支改为向 `part.element` append 子节点。教训：**对 XmlPart 子类改 `_blob` 是无效操作，必须走 element**；测试此前只覆盖"新建 part"路径，二次写回路径为测试盲区。
2. **`_set_run_text` 文本顺序错乱（低风险）**：新 `w:t` 用 `append` 加到 run 末尾，run 内含 `w:br`/`w:tab` 时文本被排到换行符之后。修复：新 `w:t` 插在原第一个 `w:t` 的位置。
3. **render_html partial 模式无分区（一致性）**：md/docx 有「已修复区/按要求保留区」，html 是平铺列表，三格式不同口径。修复：抽取 `_risk_div` 单条渲染，partial 时输出同款两区标题与空区占位。
4. **skill_selftest 环境健壮性**：`import docx_redliner` 在未安装 python-docx 的环境会拖垮整个自检，改为 try/ImportError 降级 SKIP。

**测试补充**：已批注文档二次写回（断言追加成功、新 id 从现有 max+1 起且无重复）；html partial 分区同口径断言。

**验证**：test_docx_redliner.py 24 项 + test_rules.py 98 项全绿；skill_selftest 33 项；skill_audit --strict FAIL 0/WARN 0；还款协议.docx 重跑 --emit-docx 无回归。

## v3.3.0 (2026-09-05) — 修订写回：审查结果产出两个 Word 版本（批注版+清洁版）

**背景**：用户要求审查合同后输出两个 Word——①有批注、有修改痕迹的版本；②无批注、保留修改痕迹的"清洁版"。纯本地 OOXML 实现，不依赖 Word COM 自动化。

**新增/修改**：
- **新增 `scripts/docx_redliner.py`**：打开原合同 docx（原文件不动），按审查结果写回修订，产出〈\_审查修订版.docx〉（w:del/w:delText 删除原句 + w:ins 插入修订条款继承原格式 + w:comment 批注：规则名/条款库编号/建议/依据）与〈\_审查清洁版.docx〉（同样痕迹、无批注）。
- **引擎输出 `anchors` 字段**：每条风险附正则/关键词命中的**原文精确子串**（4 处 risks.append 联动：主循环、解除权失衡、权利义务不对等、违约金过高）——区别于展示用 matched 片段（带前后 padding，不可用于定位）。
- **CLI `--emit-docx`**：`--file` 为 .docx 时生成两个版本到 --out 所在目录；risk-only 拒绝写回并提示（R4 模式边界）；partial 只写回圈内条目；--batch 下忽略并在 note 提示。
- **写回策略**：锚点定位（段落文本 find，锚点按长度降序）→ run 边界对齐（区间交集拆分）→ del+ins 原位替换；缺失类风险文末 w:ins 段落追加"【审查建议新增】"；定位失败计入 `skipped` 不中断。
- **登记**：registry.md 新增 anchors-substring / docx-redline 门禁行；SKILL.md 新增"修订写回"节与输出三件套要求；test_lint.py 转发两个测试文件。

**回归抓到的真实缺陷（教训）**：
1. **run 拆分逻辑根本性错误**：首版 `_align_run_boundary` 首部拆分复用旧区间端点，把已拆出的尾段文本拼回，事后按 spans 过滤时覆盖集恒为空 → 全部走 skipped，w:del/w:ins 从未写入（w:ins 断言碰巧被缺失类追加满足，掩盖了主路径失败）。重写为清晰的区间交集算法（每个相交 run 按 [lo,hi) 拆两侧保留段）。教训：**断言要测主路径的产出物（w:del 在 XML 中），不能只测不崩**。
2. **par.text 不含 w:ins/w:del 内文本**：用 python-docx 重开后以 par.text 验证修订文本必假阴性——须用 xpath 取 `.//w:t` 与 `.//w:delText`。
3. **matched 片段不可定位**：matched 带 padding 且换行被替换，直接当锚点会大面积失配——独立 anchors 字段才是正解。

**验证**：tests/test_docx_redliner.py 22 项全绿；test_rules.py 97 项全绿；skill_audit --strict FAIL 0/WARN 0；还款协议.docx 实测：修订版/清洁版各 applied 2 + appended 5、skipped 0、原文件未动。

## v3.2.0 (2026-09-05) — 类型感知 + 前置三问 + 三修复模式 + 两层刚性限制

**背景**：用户三项反馈收敛——①按不同类型/适用类型分类审查；②先明确我方立场与修复范围（全部修复/部分修改/仅提示）再动手；③约束 LLM 自由发挥（刚性规则限制）。已批准实施方案（冲突预检 C1-C9 + BUG 预判 B1-B9）后实施。

**新增/修改**：
- **类型感知层**：引擎新增 `_TYPE_PROFILE`（13 类类型档案 → D 系列路由）与自动判型（文件名+文本关键词，`--type` 可强制指定，输出 `type_note` 判定依据）；判型命中后输出该类型 D 系列专属核查清单 `type_checklist`（不进评分，供四维审查逐项人工核查）。`clause_to_rules()` 动态反向映射防漂移。路由表固化进 `references/contract_templates.md` 第五节。
- **前置三问**（SKILL.md 工作流第 0 步）：立场（**每次必问**，不默认沿用）/ 修复模式 A 仅风险提示·B 部分修改·C 全部修复 / 类型确认。
- **三修复模式**：CLI 新增 `--mode`（risk-only/full-fix/partial）、`--fix-items`（条款编号或规则 ID 混用，全角自动转半角，未识别项警告）、`--type`；引擎 `analyze()` 新增 `role/review_mode/contract_type/type_note/type_checklist/fix_warnings` 输出字段与逐风险 `fix_scope`（partial 模式 in/out 标记，4 处 risks 构造点全部联动）；`parse_fix_items()` 支持 B1→规则 ID 反向展开。`--batch` 下这些参数被静默忽略（批量按通用+全部修复口径，note 追加忽略提示）。
- **渲染层裁剪**（report_writer 三格式）：A 模式不输出修订条款且尾部提示可切换模式；B 模式分「已修复区/按要求保留区」，圈外条目只写「按用户要求保持原文」；基本信息节新增立场/模式/合同类型/专属核查行；旧 dict（无新字段）自动回退 full-fix，向后兼容。
- **两层刚性限制**：R1-R6 硬性纪律（SKILL.md「审查纪律」节 + registry.md 登记；R1/R2/R3/R5 人工核验项，R4 渲染层机器保证，R6 脱敏部分机器保证）+ 原则性限制 5 条（不改交易结构/不替商业决策/不主动引入新条款/拿不准不强行判型/不出整体背书）。

**回归抓到的真实缺陷（教训）**：
1. **partial 模式 out 区不渲染「保持原文」**：out 区调用风险块时传了 `show_fix=False`，而该分支根本不进入修订输出——「按用户要求保持原文」一行永远出不来（md/docx 同病，html 单循环无此问题）。修复：out 区改传 `show_fix=True`，由条目级 `fix_scope` 决定渲染内容。教训：**分区后仍要保证行级分支可达**。
2. **同文件并行 Edit 互相覆盖**：render_markdown 与 render_docx 的两处修改并行下发，第二处以旧内容为基写回，第一处修改丢失且无报错，靠 inspect 源码回读才发现。教训：**同一文件多处编辑必须串行**。
3. **临时目录清理后复跑失败**：FileNotFoundError 与渲染逻辑无关，先排除环境再怀疑代码。

**验证**：tests/test_rules.py 全绿（46 既有 + 新增三模式/解析/判型断言）；skill_selftest.py 全绿（新增 _TYPE_PROFILE 13 类覆盖、d_clauses ⊆ CLAUSE_IDS、路由一致性）；skill_audit --strict FAIL 0/WARN 0；还款协议.docx 三模式实测；--batch 10 列与 note 提示确认。

## v3.1.0 (2026-09-05) — 按《合同体系完善实施计划》逐项实施技能侧修改

**背景**：用户要求按《合同体系完善实施计划.md》（WP1-WP4）对技能逐项实施。此前会话已完成 WP1 标准条款库成文（20 条）、WP4.1 `--batch` 初版、WP3 台账初版；本次补齐技能侧全部联动缺口。

**新增/修改**：
- WP1 联动：引擎 21 类规则全部挂接标准条款库编号（`clause` 字段 + `CLAUSE_IDS` 集合），报告（md/html/docx）显示"参考标准条款库"行；映射表固化进 `references/contract_templates.md` 第三节。
- WP1 验收门禁化：test_rules.py 新增 6 类型样例（D1-D6 各一型，含 A/B/C 公共条款），断言评分 <30 且无高风险——对应计划验收标准"含全部条款的样例合同评分 < 30"。
- WP3 整改动作：引擎新增 `suggest_action()` 三选一规则（留档不动 / 签补充协议 / 到期换版），`--batch` CSV 增加第 9 列"整改动作建议（引擎预填）"。
- WP4.3 SOP：SKILL.md 固化签署前审查三步（出报告 → ≥60 按条款库谈修改 → 复跑 <30 才签，报告归档 `D:\合同审查\审查记录\`）。
- WP4.5 语料刷新：新增 `scripts/corpus_refresh.py`（全量重扫目录更新 corpus JSON，只存元数据已脱敏，不重写 INDEX.md 人工内容）；SKILL.md 写明刷新流程。
- 登记：`references/registry.md`（规范-门禁化登记表，含已知边界与人工核验项）。

**回归抓到的真实缺陷（教训）**：
1. **"被告住所地"guard 缺口**：条款库 A2 中性管辖条款用"被告住所地"，引擎 guard 只认"被告所在地"，验收样例直接误报管辖风险——WP1"每条写完立即用引擎样例验证不误报"正是为此设的关卡。已加 guard 并入回归。
2. **"免除责任"特征词过宽**：不可抗力条款的正常表述"部分或全部免除责任"被 excessive_exemption 误报。修根因：删除过宽 keyword、增设"故意或重大过失"等除外情形 guard（条款库 B3 除外表述不误报）。
3. **解除统计正则误计**："乙方有权解除竞业限制约定"被计为解除合同表述，导致解除权失衡误报。统计正则收紧为"解除(本)合同/协议"对象。
4. **输出链路断裂**：规则定义有 `clause` 但 analyze() 输出 dict 漏带——首轮"映射完整性"测试通过而渲染为 0 行。教训：**必须测输出链路而非只测定义**。已补 analyze 输出链路 + 报告渲染两条断言。

**验证**：tests/test_rules.py 46 项全绿（22 既有 + 24 新增）；--batch 实测 3 文件台账预填正确；corpus_refresh 实测刷新 56 条记录。

## v3.0.0 (2026-09-05) — 三旧技能整合（contract-risk-review + contract-review-assistant + audit-new）

- 21 类风险规则引擎、甲方/乙方/通用角色视角、四维审查框架、compare 版本对比、corpus 语料库、knowledge_base 法条快照。