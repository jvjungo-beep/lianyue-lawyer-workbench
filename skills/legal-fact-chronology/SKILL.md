---
name: legal-fact-chronology
description: "中国案件材料的人物与事实整理技能：先建立或选择独立案件，再按输入批次读取文本、Office、PDF、扫描件和图片，保留原文及来源定位，区分当事人陈述、书证／电子数据记载、第三方记录和法院认定，形成原子事实、人物表及案情大事记；支持多批次独立成果、跨批次重复／冲突回扫和全案汇总。当用户要求整理案卷、提炼案件事实、识别人物及别名、制作案情大事记、补充新批次材料或汇总全案事实时使用。只做事实整理，不作法律定性、请求权／抗辩、证据采信、法条或类案检索、诉讼策略及文书写作。ZIP、音视频、加密、损坏和未知格式显式登记异常，不直接处理。"
---

# 案件事实整理与案情大事记

## 一、边界

只整理人物及相关案件事实。最终仅交付“人物表＋案情大事记”。

不得生成请求权、抗辩、案由、争点、要件分析、证据采信、法条或案例检索、诉讼策略、结果预测及正式文书。材料中的法律观点只能作为有归属的原文或陈述记录。

ZIP 不解包；音视频不读取或转写；EML／MSG、加密、损坏、未知及其他不支持格式登记异常。不得静默跳过。

## 二、强制工作顺序

### 1. 先建案件，再建输入批次

任何材料处理前，新建或选择案件。不得根据文件名或当事人姓名自动跨案归类。

```bash
python3 scripts/case_manager.py create-case --library "<案件库>" --name "<案件简称>"
python3 scripts/case_manager.py create-batch --case-root "<案件目录>"
```

每次上传、粘贴或补充说明均创建新批次。同日批次自动命名为 `输入案件事实-YYYYMMDD`、`-02`、`-03`。已封存批次不得加入新材料。

将文件放入该批次 `input/原件/`；可选来源信息写入 `input/材料清单.yaml`，口头或粘贴内容写入 `input/补充说明.md`。清单使用 `materials` 列表，每项以 `path` 对应批次内相对路径，可填 `supplied_by`、`received_date`、`source_note`、`declared_type`。准备时登记文件、清单和补充说明之间的缺失及未列差异。用户不需要填写内部 Schema。

### 2. 准备批次

```bash
python3 scripts/stage_runner.py prepare --case-root "<案件目录>" --batch "<批次目录名>"
```

该命令登记材料与异常、按页路由、生成可用文本、内容块和候选修订。读取候选修订的 `manifest.json`、`materials.json`、`routes.json` 和 `coverage.json`。

- 文本、Markdown、CSV：直接读取。
- DOCX／XLSX／PPTX：抽取正文、表格和嵌入图片待处理项。
- PDF：逐页直读或标记 OCR；不得因部分文字层存在跳过扫描页。
- 图片：标记 OCR。
- 其他不支持格式：保留异常，不伪装完成。

涉及 OCR 时，读取 `references/ocr-workflow.md`。**工作台版不包含 PaddleOCR 或自带 OCR 脚本**：OCR 统一由工作台强制入口 `parseDocumentForFactExtraction` 调用内置 PRO 4000（同 Key 串行、单页任务），成功后再把有效文本交给本技能。按 `routes.json` 核对所有待处理页锚点；原件只读，OCR 有效文本、原始文本与核读记录分别保存并进入摘要链。案件目录只能位于本机私有 `CASE_STORAGE_ROOT/.litigation_index/fact-chronology/<caseId>/`，严禁写入坚果云或技能目录。补入文本：

```bash
python3 scripts/stage_runner.py import-text --case-root "<案件目录>" --batch "<批次目录名>" --revision r000001 --material M001 --text "<有效文本.md>" --verification "<核读记录.json>" --raw-ocr "<原始OCR.md>" --correction-ledger "<修正账本.json>"
```

### 3. 提取人物、原文和事实

复杂、多主体、冲突或跨期材料读取 `references/extraction-rules.md` 与 `references/person-identity-rules.md`；所有材料均遵守 `references/evidence-content-classification.md`。

在候选修订目录完成：

- `excerpts.jsonl`：Q 原文摘录；
- `persons.json`：P 人物、名称变体和角色；
- `facts.jsonl`：F 原子事实；
- `relations.jsonl`：R 支持、重复、冲突、顺序关系；
- `coverage.json`：每个 B 内容块的处置状态。

字段以 `schemas/fact-chronology-v1.schema.json` 和 `references/output-contract.md` 为准。遵守：

1. 先全量登记，后决定展示；不得按法律相关性预先过滤。
2. 每条 F 只表达一个可核验命题，并关联 Q、M 和 P。
3. 原文、当事人陈述、整理者事实和推论分层。
4. 材料证明“某人作出陈述”，不当然证明“陈述内容真实”。
5. 不按频次、相似度或角色猜测合并人物。
6. 不利、冲突、撤回和待核事实均保留；不得删除历史。
7. “现有材料未见”不得写成“从未发生”。
8. 不在大事记中补写 F 不存在的内容。

### 4. 生成候选投影、独立语义复核、封存发布

先从当前 Q／P／F／R 生成候选两表报告，再逐项复核人物误并、陈述归属、事实升级、不利事实遗漏、关系、覆盖账、来源措辞及法律越界。只有实际完成复核后，才记录绑定当前来源及报告摘要的复核记录：

```bash
python3 scripts/stage_runner.py render --case-root "<案件目录>" --batch "<批次目录名>" --revision r000001
python3 scripts/stage_runner.py review --case-root "<案件目录>" --batch "<批次目录名>" --revision r000001 --reviewer "<实际复核人>" --confirmation "已逐项复核人物、原文、事实、关系、覆盖账及两表投影"
python3 scripts/stage_runner.py finalize --case-root "<案件目录>" --batch "<批次目录名>" --revision r000001
```

定稿命令不会代替语义复核，也不会自动改写候选报告。任何结构化实体、报告或来源摘要变化均须重新复核。报告必须与当前实体及 `chronology.json` 的确定性投影逐字一致。

`partial` 只用于已有可展示事实但仍含材料、原文或身份待核的成果；零事实、全不可读、无有效来源输入为 `blocked`，不得发布。失败的新修订不得替换上一可用成果。封存后修订只读，不得原地重渲染或补写复核。

### 5. 跨批次归并

批次完成不等于全案已更新。准备全案归并：

```bash
python3 scripts/merge_case_facts.py prepare --case-root "<案件目录>"
```

读取候选 `source_batches.json`、`person_map.json`、`identity_candidates.json` 和 `cross_batch_relations.jsonl`。默认纳入 `ready／partial` 批次的当前已发布修订，失败或未纳入批次必须披露。跨批冲突、支持、重复和顺序候选必须逐项标为 `confirmed` 或 `rejected`；不得把候选当作已确认关系。

人物映射只有经原文或用户确认后才能标 `confirmed`；未确认者保持独立。来源修订未变化时继承既往确认；需要拆分时使用 `merge_case_facts.py split-person`，保留映射历史。跨批次归并不得改写批次 Q、F 或编号。

修改映射或关系后重新生成候选投影，完成全案语义复核再定稿：

```bash
python3 scripts/merge_case_facts.py render --case-root "<案件目录>" --revision c000001
python3 scripts/merge_case_facts.py review --case-root "<案件目录>" --revision c000001 --reviewer "<实际复核人>" --confirmation "已逐项复核人物、原文、事实、关系、覆盖账及两表投影"
python3 scripts/merge_case_facts.py finalize --case-root "<案件目录>" --revision c000001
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
python3 scripts/validate_facts.py --revision "<候选或已发布修订目录>"
python3 scripts/validate_report.py --revision "<候选或已发布修订目录>" --report "<案情大事记.md>"
python3 scripts/run_gates.py --case-root "<案件目录>" --batch "<批次目录名>"
python3 scripts/run_gates.py --case-root "<案件目录>" --scope case
python3 scripts/case_manager.py status --case-root "<案件目录>"
python3 scripts/case_manager.py recover-index --case-root "<案件目录>"
python3 scripts/invalidate_affected.py --case-root "<案件目录>" --batch "<批次目录名>" --change-type ocr_text --material M001
python3 scripts/revision_manager.py --case-root "<案件目录>" --batch "<批次目录名>" --action render-revision
python3 -m unittest discover -s tests -v
```

工作台版已移除 `scripts/ocr/` 及原 `smoke_test.py`（PaddleOCR 子流程）；OCR 统一由工作台 PRO 4000 强制入口完成，见 `INTEGRATION.md`。真实 OCR 服务未配置、失败或未完成核读时，不得声称扫描件已经识别。

输出结构及修订规则读取 `references/output-contract.md`。OCR 异常、混合 PDF 和原件核读读取 `references/ocr-workflow.md`。
