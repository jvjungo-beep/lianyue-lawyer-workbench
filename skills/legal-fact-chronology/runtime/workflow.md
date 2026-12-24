# 案库工作流

仅适用于用户要求建案、归档、跨批次管理或继续指定案库的情形。以下命令均以 runtime 为工作目录。正式案库报告保留旧版校验格式。对外交付按上层入口的两表模板另行导出，不直接改写任何已封存的文件。

## 一、边界

只整理人物及相关案件事实。案库内部以“人物表＋案情大事记”校验和封存。面向用户通过[案库导出](../references/archive.md)交付人物关系表和案情大事记。

不得生成请求权、抗辩、案由、争点、要件分析、证据采信、法条或案例检索、诉讼策略、结果预测及正式文书。材料中的法律观点只能作为有归属的原文或陈述记录。

ZIP 不解包；音视频不读取或转写；EML／MSG、加密、损坏、未知及其他不支持格式登记异常。不得静默跳过。

## 二、强制工作顺序

### 1. 先建案件，再建输入批次

进入此案库流程后，新建或选择案件。不得根据文件名或当事人姓名自动跨案归类。

```bash
python scripts/case_manager.py create-case --library "<案件库>" --name "<案件简称>"
python scripts/case_manager.py create-batch --case-root "<案件目录>"
```

每次上传、粘贴或补充说明均创建新批次。同日批次自动命名为 `输入案件事实-YYYYMMDD`、`-02`、`-03`。已封存批次不得加入新材料。

将文件放入该批次 `input/原件/`；可选来源信息写入 `input/材料清单.yaml`，口头或粘贴内容写入 `input/补充说明.md`。清单使用 `materials` 列表，每项以 `path` 对应批次内相对路径，可填 `supplied_by`、`received_date`、`source_note`、`declared_type`。准备时登记文件、清单和补充说明之间的缺失及未列差异。用户不需要填写内部 Schema。

### 2. 准备批次

```bash
python scripts/stage_runner.py prepare --case-root "<案件目录>" --batch "<批次目录名>"
```

该命令登记材料与异常、按页路由、生成可用文本、内容块和候选修订。读取候选修订的 `manifest.json`、`materials.json`、`routes.json` 和 `coverage.json`。

- 文本、Markdown、CSV：直接读取。
- DOCX／XLSX／PPTX：抽取正文、表格和嵌入图片待处理项。
- PDF：逐页区分 `native_text`、`ocr` 和 `visual_review`；不得因存在文字层跳过扫描页、票据、聊天、合同签署或企业登记等高风险内容的原件核读。
- 图片：标记 OCR。
- 其他不支持格式：保留异常，不伪装完成。

涉及 OCR 或 `visual_review` 时，读取 `references/ocr-workflow.md`，按 `routes.json` 对具体材料、页面或嵌图子项处理。原件只读，原始 OCR、修正记录、核读记录和有效文本分开保存并进入摘要链。OCR 归档默认位于当前案件 `artifacts/ocr-archive/`；运行转换工具前设置 `LEGAL_FACT_CASE_ROOT` 为案件根目录，或让原件路径位于案件目录内。无案件上下文、归档位于技能目录时工具必须拒绝。补入文本：

```bash
python scripts/stage_runner.py import-text --case-root "<案件目录>" --batch "<批次目录名>" --revision r000001 --material M001 --text "<有效文本.md>" --verification "<核读记录.json>" --raw-ocr "<原始OCR.md>" --correction-ledger "<修正账本.json>"
```

### 3. 提取人物、原文和事实

复杂、多主体、冲突或跨期材料读取 `references/extraction-rules.md` 与 `references/person-identity-rules.md`；所有材料均遵守 `references/evidence-content-classification.md`。

正式语义工作顺序固定为：

1. **页内事项登记**：统一最小粒度——有独立编号的收据／回单／发票逐张登记，重复展示同编号单据单独登记，聊天中独立单据照片逐张登记；禁止用“多张照片／一组收据”概括；提取前形成可归档的事项/编号清单产物，覆盖事项记录材料形态 `source_form`。
2. **证据事实原子命题提炼**：先写可核验的证据事实命题，给出逐字原文、定位、`direct_content` 与 `cannot_infer`（不能当然推出事项）；区分材料记载、陈述作出、事件发生，不把主张写成已发生事件。
3. **仅填写适用核心结构化字段**：金额 `amount`（十进制字符串 + currency/unit）、数量 `quantity`、时间 `time_text/sort_time/time_precision/time_role`（聊天按消息锚点、多条不同时间消息拆事实；许可有效期 `effective`+`range`；认缴/履行期限 `deadline`；报告内容/资料页无自身时间 `unknown`）、结构化 `identifiers`（裸值）、归属 `attribution`、证明范围；`object` 仅描述性文本；不适用字段留空，不允许为填满表单制造默认值；第三方“暂无/企业选择不公示”纯空栏不提取为事实；聊天内单据照片逐张裁剪建项，禁止“照片组/多张收据”合并。`account_statement` 必须用 `actor_person_ids` 绑定账号人物（`person_type=account`），`account_label` 仅辅助显示；人物按账号/自然人分型，`name_variants` 带 `variant_kind` 与来源，`roles` 不参与身份匹配。
4. **生活事实/待证事件与证明化**：在 `life_events` 登记待证事件（含 `claim_status`/来源/缺口/展示范围），以 `event_evidence_links` 记录直接/间接/矛盾/背景/仅主张/不足映射与推理依据；生活事件不宣称已证明发生，正式报告只以证据事实为限，工作底稿写入 `life_facts_workpaper.md`。
5. **机器校验**：原文命中、字段完整性、金额／日期规范化、金额大小写冲突、标识符裸值命中、时间/待核/归属类型状态允许集、同编号重复候选、外键/闭合/投影不变量与待核保留；机械层只查不变量与工作留痕，不裁判语义真值，冲突转语义复核或有依据阻断。
6. **独立语义复核**：命题级判断同义改写、合理拆分合并、日期／金额格式等价、粒度映射、证据限度与过度推断、遗漏与归属，不允许锚点或关键词替代；高风险字段须字段级双读/核验记录与争议裁决，不以整页 checked 或字段齐全宣告通过。
7. **渲染、复核、封存**。生活事实/证据事实工作底稿不进入正式两表，不增加法律分析、要件涵摄、证据采信或诉讼策略。

不采用“批量为事实填字段／机械码即完成提炼”的路径。高风险字段（金额、日期、账号、编号、手写、签章、人物姓名）必须局部放大／多源／上下文交叉核验；金额小写与中文大写不一致且未标待核时草稿导入拒绝，不得猜改。

在候选修订目录先生成逐块语义任务，再由 Agent／模型阅读来源并提交结构化草稿：

```bash
python scripts/stage_runner.py semantic-tasks --revision "<候选修订目录>"
python scripts/stage_runner.py import-semantic-draft --revision "<候选修订目录>" --draft "<语义草稿.jsonl>"
```

草稿格式读取 `references/output-contract.md`。模型只填写任务内局部 `ref` 和语义内容；程序分配正式 Q／P／F／R 编号、补齐 M／B 外键与来源摘要、检查逐字命中、关键字段完整性及金额冲突并同步覆盖账。不得手工伪造正式编号、绕过原文命中或先写 Markdown。

批次内关系候选（含同编号重复）使用正式命令确认或拒绝，不直接改 JSON：

```bash
python scripts/stage_runner.py review-relation --case-root "<案件目录>" --batch "<批次目录名>" --revision r000001 --relation R000001 --decision "<confirmed或rejected>" --reviewer "<复核人>" --basis "<依据>"
```

正式实体为：

- `excerpts.jsonl`：Q 原文摘录；
- `persons.json`：P 人物、名称变体和角色；
- `facts.jsonl`：F 原子事实；
- `relations.jsonl`：R 支持、重复、冲突、顺序关系；
- `coverage.json`：每个 B 内容块的处置状态。

字段以 `schemas/fact-chronology-v2.schema.json` 和 `references/output-contract.md` 为准；旧 v1 仅用于只读兼容和迁移。遵守：

1. 先全量登记，后决定展示；不得按法律相关性预先过滤。
2. 每条 F 只表达一个可核验命题，并关联 Q、M 和 P；`time_role` 区分发生、文书日期、生效、期限、记录时间和未知，`presentation` 区分大事记、人物背景和仅保留事实库。
3. 原文、当事人陈述、整理者事实和推论分层。
4. 材料证明“某人作出陈述”，不当然证明“陈述内容真实”。
5. 不按频次、相似度或角色猜测合并人物。
6. 不利、冲突、撤回和待核事实均保留；不得删除历史。
7. “现有材料未见”不得写成“从未发生”。
8. 不在大事记中补写 F 不存在的内容；T 只投影 `presentation=timeline` 的 F，只有明确填写相同 `event_group` 或已确认重复时才归组，不得机械地一 F 一 T。
9. 每个 B 的草稿必须先登记 `coverage.items` 页内事项；程序分配稳定 I 并派生期望／已处置数量。未核读不得写成 `source_only`，`pending_verification` 与不可读必须进入报告待核提示。`duplicate` 事项必须有已确认重复关系。
10. 跨块复用人物时使用 `reuse_person_id` 并提供 `identity_basis`；关系可引用同批既有正式 F。相同导入返回原回执且不改变正式文件，修改草稿按稳定 ID 及修订日志处理。
11. 姓名用字差异按原文保留待核，不自动合并；发票开票人、收据经手人等姓名按规则登记人物实体或明确边界；账号显示名使用账号维度可区分名称，不混用另一人物名称作前缀。
12. 手写收据／表格／协议书看不清时保留 `pending_verification` 与可辨认编号／类型，不编造金额、日期；手写金额在原件视觉复核前只作待核／候选。

### 4. 生成候选投影、独立语义复核、封存发布

先从当前 Q／P／F／R 生成候选两表报告，再逐项复核人物误并、陈述归属、事实升级、不利事实遗漏、关系、覆盖账、来源措辞及法律越界。第二轮缺陷按 `references/output-contract.md` 写成 `semantic_defects`；未解决的 error 级缺陷不得复核通过。只有实际完成复核后，才记录绑定当前来源及报告摘要的复核记录：

```bash
python scripts/stage_runner.py render --case-root "<案件目录>" --batch "<批次目录名>" --revision r000001
python scripts/stage_runner.py review --case-root "<案件目录>" --batch "<批次目录名>" --revision r000001 --reviewer "<实际复核人>" --confirmation "已逐项复核人物、原文、事实、关系、覆盖账及两表投影" --block-results "<逐块复核.json>"
python scripts/stage_runner.py finalize --case-root "<案件目录>" --batch "<批次目录名>" --revision r000001
```

定稿命令不会代替语义复核，也不会自动改写候选报告。任何结构化实体、报告或来源摘要变化均须重新复核。报告必须与当前实体及 `chronology.json` 的确定性投影逐字一致。

`partial` 只用于已有可展示事实但仍含材料、原文或身份待核的成果；零事实、全不可读、无有效来源输入为 `blocked`，不得发布。失败的新修订不得替换上一可用成果。封存后修订只读，不得原地重渲染或补写复核。

### 5. 跨批次归并

批次完成不等于全案已更新。准备全案归并：

```bash
python scripts/merge_case_facts.py prepare --case-root "<案件目录>"
```

读取候选 `source_batches.json`、`person_map.json`、`identity_candidates.json` 和 `cross_batch_relations.jsonl`。默认纳入 `ready／partial` 批次的当前已发布修订，失败或未纳入批次必须披露。跨批冲突、支持、重复和顺序候选必须逐项标为 `confirmed` 或 `rejected`；不得把候选当作已确认关系。

人物映射只有经原文或用户确认后才能标 `confirmed`；未确认者保持独立。来源修订未变化时继承既往确认；需要拆分时使用 `merge_case_facts.py split-person`，保留映射历史。跨批次归并不得改写批次 Q、F 或编号。

使用 `confirm-person --case-person CP000001 --source batch_id:P0001 --reviewer "<确认人>" --basis "<依据>"` 完成人物确认；使用 `review-relation --relation CR000001 --decision "<confirmed或rejected>" --reviewer "<复核人>" --basis "<依据>"` 处理关系候选。不得直接编辑正式 JSON 绕过确认记录。

修改映射或关系后重新生成候选投影，完成全案语义复核再定稿：

```bash
python scripts/merge_case_facts.py render --case-root "<案件目录>" --revision c000001
python scripts/merge_case_facts.py review --case-root "<案件目录>" --revision c000001 --reviewer "<实际复核人>" --confirmation "已逐项复核人物、原文、事实、关系、覆盖账及两表投影" --block-results "<逐块复核.json>"
python scripts/merge_case_facts.py finalize --case-root "<案件目录>" --revision c000001
```

全案大事记来源须能识别批次。用 `case_manager.py exclude-batch／include-batch` 明确排除或重新纳入；批次修订、排除或重新纳入后，相关全案版本失效并重新归并。

## 三、衔接纪律

- 每阶段只消费 manifest 中摘要匹配的产物；`pending／failed／stale` 不得作为有效输入。
- Q 随人物和事实提取增量生成，最终所有对外 P／F 必须有来源。
- 实质修改回到 Q／P／F／R，不只修改 Markdown。
- OCR 修正按影响范围使 Q／F／P／R／T 失效；纯样式修改只重渲染。
- 新批次独立完成后再做全案跨批次回扫，不得只追加事件。
- 不同批次可并行；全案归并串行提交并校验父版本。
- 持久化路径相对于案件根目录，支持案件文件夹整体移动。
- 机器 PASS 只表示结构、来源和摘要闭合，不表示事实已经法院查明。

## 四、常用检查

```bash
python scripts/validate_facts.py --revision "<候选或已发布修订目录>"
python scripts/validate_report.py --revision "<候选或已发布修订目录>" --report "<案情大事记.md>"
python scripts/run_gates.py --case-root "<案件目录>" --batch "<批次目录名>"
python scripts/run_gates.py --case-root "<案件目录>" --scope case
python scripts/case_manager.py status --case-root "<案件目录>"
python scripts/case_manager.py recover-index --case-root "<案件目录>"
python scripts/case_manager.py recover --case-root "<案件目录>"
python scripts/case_manager.py migrate --case-root "<案件目录>" --batch "<批次目录名>" [--apply]
python scripts/invalidate_affected.py --case-root "<案件目录>" --batch "<批次目录名>" --change-type ocr_text --material M001
python scripts/revision_manager.py --case-root "<案件目录>" --batch "<批次目录名>" --action render-revision
python -m unittest discover -s tests -v
python scripts/ocr/smoke_test.py
```

`smoke_test.py` 默认仅做离线依赖和状态机检查，不读取凭据、不发起真实 OCR 请求。真实 OCR 服务未配置或未完成核读时，不得声称扫描件已经识别。

输出结构及修订规则读取 `references/output-contract.md`。OCR 异常、混合 PDF 和原件核读读取 `references/ocr-workflow.md`。
