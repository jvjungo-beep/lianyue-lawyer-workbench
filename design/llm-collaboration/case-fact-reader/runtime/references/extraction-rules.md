# 全量事实提取与覆盖

## 一、正式工作流与两轮处理

正式工作顺序固定为：① 页内事项登记（统一最小粒度，先形成可归档的事项/编号清单产物）→ ② 证据事实原子命题提炼（自然语言命题＋逐字原文＋定位＋`direct_content`/`cannot_infer` 证据限度）→ ③ 仅填写适用核心结构化字段（金额／数量／时间／归属／证明范围／`identifiers`，不适用留空，不制造默认值）→ ④ 生活事实/待证事件整理与证明化映射（`LifeEvent` + `EventEvidenceLink`，不宣称已证明发生）→ ⑤ 机器校验（原文命中、字段完整性、金额日期规范化、标识符裸值、同编号重复候选、待核保留、状态/类型不变量）→ ⑥ 独立语义复核（命题级，不允许锚点或关键词替代；检查过度推断、遗漏、归属与证据限度）→ ⑦ 渲染、复核、封存。语义负责内容判断与裁决，机器只查不变量与工作留痕，不以字段填满替代语义通过。

不采用“批量为事实填字段／机械码即完成提炼”的路径：先写可核验的自然语言命题，字段是约束和校验工具，不是事实生成器。

第一轮全量登记与人物、合同、履行、资金、争议和程序可能相关的事实，不以法律价值预过滤。第二轮只决定展示、重复合并和关系，不删除历史。

## 二、内容块

- PDF 按页；多页单据保留父子关系。
- 文本按标题、段落和行号。
- Excel 按工作表和行列。
- 聊天按账号、时间和消息序号。
- 跨页条款或引用聊天可跨块引用，但不得拼成原文没有的连续句。

每块最终标记 extracted、source_only、duplicate、unreadable、out_of_scope 或 pending_verification，并填写 `reason_code` 和必要理由。页内有多张发票、收据、回单、截图或独立沟通事项时，先在 `coverage.items` 逐项登记，再核读和处置；程序分配稳定 I 并派生期望／已处置数量，不以人工计数代替事项。不得因部分低清或手写而放弃整页。`pending` 表示尚未语义处置，会阻断发布；`pending_verification` 表示来源仍待核，只能形成 partial。`source_only` 只能用于已经完成语义审阅、确无原子事实需要新增的内容，不得掩盖 OCR 错漏、未核读或尚未提取。

## 三、原子事实

每条 `Fact(F)` 是**证据事实**：只表达一个可独立核验的命题，说明“材料直接载明/显示什么”或“谁作出了什么陈述”，不把生活事实、陈述或材料记载直接写成已证明事件。先写清主体、行为、对象、金额、数量、结果与归属，再按适用填写结构化字段；字段不适用不是排除事实的理由，也不允许为填满表单制造默认值。

- 金额必须填 `amount: {value: 十进制字符串, currency/unit}`，数量必须填 `quantity: {value, unit}`；禁止二进制浮点。
- 显式日期按 `time_text/sort_time/time_precision/time_role` 填写；无日期、缺年份或相对日期保持待核，不补绝对时间。
- 证据事实须保留 `direct_content`（材料直接载明/显示的内容）与 `cannot_infer`（不能当然推出的事项，如借条不当然证明交付、取现不当然证明交给乙、回单受理成功不等于到账、转账不当然证明系本案还款）。
- 单据编号／账号／统一社会信用代码等精确标识写入结构化 `identifiers: [{kind, value, raw_text}]`（`kind` 为 receipt_number/invoice_number/voucher_number/document_number/account_number/social_credit_code/other；`value` 为规范化裸值且必须命中原文）；`object` 只写描述性文本，不承担精确编号校验；`account_statement` 必须用 `actor_person_ids` 绑定已登记的账号人物 P（`person_type=account`），`account_label` 仅辅助显示。
- 高风险字段（金额、日期、账号、编号、手写、签章、当事人姓名）必须局部放大／多源／上下文交叉核验；金额与中文大写、成对单据、相邻流水不一致时保留冲突并标 `contested`／待核，不得猜改。高风险字段进入确定态须有字段级核验记录；必要字段须独立二次核读/等效视觉证据与一致/分歧裁决记录，并记录两种不同的核验方法（`first_method`/`second_method`，如局部放大视觉阅读 + 本地离线 OCR 交叉核验，可选 `ocr_text`/`ocr_confidence`；禁止同源自证；本地 OCR 不上传不联网），整页 checked 不等于字段核验。
- 页内事项最小粒度：有独立编号的收据／回单／发票逐张登记；重复展示同编号单据单独登记；聊天中独立单据/照片逐张裁剪登记，可见印刷编号转录至有效文本与事项 locator/reason，禁止“照片组/多张收据/照片多张/一组照片”合并（导入门禁拒绝）；无编号按第N张逐项建项。同编号且同照片为 `duplicate`＋confirmed `duplicates`；同编号不同照片为 candidate 待正式复核；同金额／同日期／同措辞只生成候选，不自动 confirmed。
- 第三方报告/公示页面仅显示“暂无…信息／企业选择不公示／不公示”且无其他实质内容的空栏，不提取为原子事实，按 `source_only`/`out_of_scope` 登记并写理由；混合具体数值的陈述可提取。
- 手写/照片材料须在覆盖事项标注 `source_form`（printed/handwritten/photograph/screenshot/mixed/unknown）；`source_form` 为手写/照片且无字段级原件核验记录时不得标 `extracted`／`original_checked`，默认进入待核分支（`pending_verification` + `reading_status=unresolved` + `proof_scope=underlying_fact_pending` + `presentation=retained_not_displayed`）。
- 同一页可辨认的单据编号必须逐张落入 `coverage.items`；不得用“一组照片／多张收据”合并抹去编号。`source_only` 只能用于已完成语义审阅且确无原子事实需要新增的内容。

## 四、生活事实与证据事实分层

- `Fact(F)` 是证据事实；`LifeEvent(L)` 是生活事实/待证事件（完整经过、背景、关系、主张、争议）；`EventEvidenceLink(EL)` 连接两者。生活事实来自材料与陈述的重建，不宣称已证明实际发生。
- 生活事件字段包括：`summary`、时间字段、`participant_refs`、`action/object/amount/quantity`、`place`、`context`、`claim_status`（alleged/admitted/partially_corroborated/corroborated/contested/inferred/unverified）、`source_refs`、`gaps`、`presentation`（core/background/internal_only）。
- 事件—证据映射 `relation`：`direct_support`（直接支持事件要素）、`indirect_support`（间接支持，须写 `inference_basis`）、`contradicts`、`context`、`asserts`（只证明某陈述主张该事件）、`insufficient`（相关但不足以证明）。
- 状态一致性：仅有 `alleged`/`asserts` 不得标部分/完全印证；仅有 `statement_made`/`account_statement` 不得作为事件发生类 `direct_support`；存在 `contradicts` 不得标确定/多源印证；`corroborated` 须有直接支持或多源间接支持；`document_formed`/`content_recorded` 不当然支持交付/履行/到账/还款结果；`transaction_record` 受理成功不等于到账。
- 证明化：将生活叙述/待证经过拆成可证明的具体命题（意思表示、合意、交付、金额、时间、方式、期限、部分履行等），逐项映射证据事实、登记证据缺口和不能推出事项。
- 正式两表报告只以证据事实 F 为限；生活事实经过作为工作底稿/可选内部产物（`life_facts_workpaper.md`），不进入报告正文，不增加法律分析、要件涵摄、证据采信或诉讼策略章节。本 Skill 不输出法律要件事实或法律评价。

## 五、时间与大事记

- 保存 time_text 原文和 sort_time，不用推测日期替换原表达。
- `time_role` 决策表（按时间戳语义/事实性质，不按材料类型默认）：文书形成/落款/开票=`document_date`；聊天/通信作出与事件发生=`occurrence`；生效日、租赁/履行期间及行政许可有效期=`effective`（范围配 `sort_time`/`sort_time_end`）；付款/履行/回复/认缴出资期限=`deadline`；报告生成/导出/查询/登记/明确的截图记录时间属性=`recorded_at`；第三方报告内容无自身事件时间、账号资料页无页面内时间、无法区分=`unknown`。同一聊天事项含多条不同时间消息须按消息拆分事实。
- 聊天/通信事实时间必须绑定具体消息锚点实际时间（`quote_anchor` + 消息时间/相对表达），禁止线程首日、导入日或报告生成时间。
- 单条事实只承载一个主时间语义；无关日期序列（如发票后附租赁期）不得拼入主 `time_text`，应拆分独立事实或使用 `range` + `sort_time`/`sort_time_end`；缺年份月日保留原文、`time_precision=unknown`、`sort_time=null`；相对日期 `relative`、不补绝对时间。
- 无日期或相对日期不得虚构绝对时间；`time_precision=unknown/relative` 或 `time_role=unknown` 时 `sort_time`/`sort_time_end` 必须为空（range 两端除外且须来自原文）；合同落款日、租赁期间、付款截止日、企业报告生成时间不得相互替代。
- `presentation=timeline` 才进入大事记；`person_context` 只支持人物背景；`retained_not_displayed` 仅保留事实库并填写理由。
- 冲突事实分行，重复事实仅在 confirmed 时合并展示；confirmed 重复组须投影一次且包含全部成员事实与全部来源，待核成员进入展示事件/待核披露区并保留理由与来源；`event_group` 只控制同一展示事件归组，不替代 LifeEvent 证明化映射。
- T 只能由 F 生成；实质措辞变化必须回到 F。

## 六、归属类型与人物规范（摘要，详见 output-contract 与 person-identity-rules）

- `attribution.kind` 决策表：`person_statement` 自然人本人陈述（需 actor）；`account_statement` 账号发言（actor 指向 account 人物，不自动升级本人）；`material_record` 材料/页面/卡片展示或内容记录（如微信转账卡片截图、报告页面，通常 content_recorded/document_formed，不当然证明交易发生/到账）；`transaction_record` 银行/支付平台回单、流水、交易凭证等（需交易要素，受理成功不等于到账）；`third_party_record` 公示/报告/查询页面；`court_finding` 法院认定部分；不兼容 kind/content_nature/proof_scope 组合为 error。
- 人物按账号/自然人/组织命名空间建模；`name_variants` 条目须带 `variant_kind`（alias/former_name/nickname/wechat_id/platform_handle/account_display_name/other）与来源 Q；`roles` 仅描述角色，不参与身份匹配；跨命名空间/跨人物别名碰撞阻断确定态；姓名用字差异按原文分列待核，不自动合并。

## 七、批次与全案

- 新输入永远进入新批次，本批先独立完成。
- 全案归并回扫所有纳入批次的人物、重复和冲突。
- 同文件跨批次重复提交保留 lineage，不重复展示事实。
- 批次修订、排除或重新纳入使全案汇总失效。
- 全案不形成第二套可编辑事实库，只保存索引、映射、关系和投影。

## 八、语义复核

实际复核人逐块检查人物误并、陈述归属、事实升级、证据限度（`direct_content`/`cannot_infer`）、生活事件过度推断、不利事实遗漏、法律越界和来源措辞，正式 review 提供覆盖全部 B 的 `block_results`。程序只校验原页／字段核读记录、逐字摘录、结构化归属与关键字段、金额交叉、时间语义、外键、重复关系、映射类型/状态一致性和覆盖闭合等不变量；算术或关键词提示不得替代原件核读与语义判断，机械冲突应转为语义复核任务或有依据阻断。独立语义复核按命题对齐判断同义改写、拆分合并和格式等价，不得用锚点或关键词命中代替内容判断，不得把主张、材料记载或推断当作已证明事件。

人物合并无来源、原件不可辨识、缺页、手写金额／日期未核等无法可靠解决的事项保留待核并以 partial 交付，不得隐藏或编造。姓名用字差异按原文保留待核，不自动合并；发票开票人、收据经手人姓名按人物规则登记或明确边界。缺陷使用稳定 D，支持解决和重开；复核记录绑定当前实体、绑定关系、来源和报告摘要，结构定稿不得自动把语义复核标为通过。

## 逐页核对与导入（SC-2026-014～017）

先对照原页列面板，整页 FULL，拼图按 TL/TR/BL/BR 逐个核读，记录空白及残页脚。标题、顶部尾句、语音转写、PDF 卡片、照片及每张缩略图逐行写入有效文本，不合并独立消息。对每个 PDF 块运行 draft-template 并保留已填写的草稿供复核。line_review 按源文本从 1 起的实际行号逐行列出所有非空行，可用以下格式。

    {"line":1,"panel":"TR","kind":"voice","side":"右绿","actor_ref":"a","item_refs":["i1"],"names":[]}

普通行 kind=text，聊天 chat，语音 voice。每行引用对应事项、原文 Q 和原子事实 F。仅 header、footer、blank_panel 可不建项并写明 reason。摘录 locator 例如「PDF页序 P3 TR 右绿 语音条下转写框 09:30」或「PDF页序 P3 TL 左白 消息 住宿费 无时间戳」。语音看上方语音条方向，不以转写框颜色判断。归属无法确认用 side=unknown 并待核。时间戳前的可读消息仍提取，时间无直接依据用 unknown/relative、sort_time=null，禁止借用下一条时间。文件发送与文件内容分开建项。

变更记录逐行在 names 列原文姓名及组织全称，逐一建人物含历史角色和来源，确无姓名写 name_review_reason。形近字不自动替换，视觉与 OCR 冲突保留两读及裁决依据，不能裁决时待核。匿名账号仅 person_type=account 且 identity_status=unresolved 可写 "anonymous_key":{"start_page":2,"end_page":5,"side":"right"}，按同一材料连续会话实际首尾页与 left/right 精确匹配。歧义不得猜测，不以角色子串、账号别名合并自然人。

手写收据逐张以 handwritten 登记。清晰且编号、日期、金额均有双方法一致记录才 extracted。verification.json 的 fields 每条带 page、receipt_number（字符串）、field（number/date/amount）、first_read、second_read、first_method、second_method、agree=true、status=source_matched。编号双读写裸值，金额交叉核对中文大写或分项。遮挡保持 pending_verification，有编号须建 unresolved、underlying_fact_pending、retained_not_displayed 事实并填 receipt_number 标识符。模板对含“收据”且明确单编号行预填待核骨架，须人工复核。页内跨页同号只生成候选，核对原图后走 review-relation 留依据。同一照片可确认，异照不得仅因同号确认。重复缩略图可 duplicate（已确认关系），或 source_only 且 reason_code=repeated_display_covered、reason 含裸编号和主图页码（如「1234567 主图 P5」）或正式事实 ID。

四格拼图的四个方位都必须出现，空白格用单独一行登记 blank_panel 并注明原因。非四格版式按 FULL 描述具体区域。每个事项均须有转写行回指，每个事实均须有事项回指。
