# B 侧外部技能评估与许可审计报告（v0.147，2026-12-19）

> **性质**：按 [评估计划](B_SIDE_EXTERNAL_SKILL_EVALUATION_PLAN_v0.147.md) 执行的隔离评估结果与决策建议；仍不构成真实合同/WPS/Word/真实 37 页/生产库验收。
> **基线**：`main @ d354c15`（v0.146）；计划提交 `d2fe280`。评估临时目录：`/private/tmp/lianyue-external-eval-20261219`（仓库外，未入库）。
> **可复跑工具**：[`scripts/external-eval/run_eval.py`](../../scripts/external-eval/run_eval.py) 与 [`README.md`](../../scripts/external-eval/README.md)。
> **原始证据**：[`v0.147-evidence/`](../handover/v0.147-evidence/)。

## 一、执行摘要

1. **模块 4**：在同一合成复杂合同（SHA-256 `d8e65631…f93d55`）上，现有 `contract-review-3.4.1` 的确定性基线完整通过 D-D3：`5 w:ins / 1 w:del / 5 comments`，表格/页眉/页脚保留，原件 SHA 不变，`readback_verified=true`；共 8 个风险条目（5 ready / 3 needs_review），`applied=1, appended=4, skipped=3`。
   - `contract-review-checklist`（MIT，LICENSE 文件存在）：自带 99 项测试全过；显式 `--type sales --party 甲方` 对同一夹具报 4 项必备条款缺失、2 个 red flags、1 个 blocking，生成 `6 w:ins / 2 w:del` 的修订 DOCX（无批注、未设 `w:trackRevisions`）；自动类型把夹具判成 `nda`（局限）。适合作为**补充确定性规则/清单**，不是我们的替代引擎。
   - `contract-review-pro`（README 宣 MIT、**仓库无 LICENSE**）：确定性 `ContractReviewSession` 可运行并产出 2 个 DOCX + HTML，但本机无 HanLP 时解析条款数为 0、风险数为 0、评分 1.0，同时效力审查又报 1 个格式条款 blocking；生成的“审核修订版”**0 个 `w:ins/w:del`、0 批注**，不能通过我们的 D-D3 门禁。只能作为 Agent 依赖型参考；**因无 LICENSE 文件，不复制其代码**。
   - `contract-master`（合同智囊 v1.6.14，SKILL/README 声明 **MIT-0**，无独立 LICENSE 文件）：117 文件/31 Python 脚本，静态扫描无遥测/密钥环境命中（网络命中集中在可选 `web_search.py`，进程/删除为测试和临时文件清理/可选 officecli）。自带脚本：分类测试通过、法天使来源测试 16/16 通过；格式红线测试 2 通过/3 失败，原因仅是本机未安装外部 `officecli`。主审阅依赖 Agent/LLM，零密钥环境未跑端到端，**不建议未经验证直接替换/接入生产**。
2. **模块 5/7**：`element-complaint-filler` v1.4.4（MIT 声明）内嵌 69 份 DOCX，其中 **67/67 与仓内 vendor 官方 67 模板字节级完全一致**（另 2 份为额外变体）；**0 份匹配**仓内 35 份 retainer 模板。陆凌燕 MIT 系列的 `litigation-docs-generator` / `execution-docs-generator` 各含 5 份 DOCX（委托代理合同、风险告知书、律师工作反馈卡、授权委托书、执行文书等），但均为另所固定模板（检测到“德恒/无锡/律师事务所/账号”等外部标识），**仅可作 P0-5 候选参考，绝不直接并入注册表**。
3. **模块 6**：`new-litigation-visualization` 在 v3.1.0/v3.0.0 为 **AGPL-3.0-only**，仅 v2.5.0 及以前为 MIT；README 的 v3.1.0 说明包含 V8 案件看板等 8 模块。完整 clone 在本机带宽下超时，本轮只通过 GitHub API 做固定 commit/tags + 许可/说明/关键文件的选择性审计，**未运行仓库测试，未复制任何代码**。`case-file-review` v2.26.1（SKILL 声明 MIT，无独立 LICENSE）47 文件/5 脚本、无自带测试，脚本 `--help` 冒烟通过，完整 OCR→证据清单流程未跑；`criminal-case-review-skill`（仓库 LICENSE 为 MIT）脚本 `--help` 通过，无自带测试；`case-timeline`（SKILL 声明 MIT）样例渲染成功（11 事件，自检通过，12,460B HTML）。
4. **模块 7 质量门借鉴**：`legal-writing-deai`（Apache-2.0 + NOTICE；60 passed / 10 skipped）的“改前扫雷 + 改后确定性核验 + Word 原生修订/批注”值得作为未来模块 7 成稿质量门设计输入；本轮**不接入业务、不复制代码**。
5. **落地结论**：评估未证明现有业务代码存在需要替换的缺陷，也未出现“许可完全干净、可直接并入生产”的低风险外部引擎。因此本轮不改生产业务逻辑、不新增依赖/迁移/模板；交付评估脚本、脱敏证据、本报告与后续建议。

## 二、许可与安全审计总览

| 候选（固定版本/commit） | 来源 & 许可证据 | 许可结论 | 静态/运行检查 |
| :--- | :--- | :--- | :--- |
| `m4-contract-master` v1.6.14 | SkillHub ZIP SHA `25139a4d…1bc5f`；SKILL `license: MIT-0` + README `MIT-0`；无 LICENSE 文件 | 声明 MIT-0，可复用但应保留署名/声明；生产接入前仍需代码审计 | 117 文件、146 万字节、31 个 `.py`；无遥测/密钥 env；可选网络 `web_search.py`；主流程未端到端 |
| `m4-contract-review-pro` @ `74c0a615` | README MIT badge/许可说明；仓库无 LICENSE，GitHub API license=None | **未核实，不复制/不接入生产** | 54 文件、15 个 `.py`、无官方测试；本机缺少可选 HanLP；确定性运行结果见上 |
| `m4-contract-review-checklist` @ `505955d9` | 仓库 `LICENSE`（MIT）+ SKILL `license: MIT` | **MIT（清晰）** | 55 文件、22 `.py`；自带 99 项测试全过；离线确定性，无真实网络调用（URL 仅 XML 命名空间） |
| `m5-7-element-complaint-filler` v1.4.4 | SkillHub ZIP SHA `106f9e40…aefdb`；SKILL `license: MIT`；无独立 LICENSE 文件 | 声明 MIT，可作候选审计；引用需保留版权头 | 16 文件、5 脚本；`templates-b64.json` 内嵌 69 DOCX；无自带测试 |
| `m5-7-litigation-docs-generator` v2.8.0 | SkillHub ZIP SHA `94313f2d…e4c`；SKILL `license: MIT`；无独立 LICENSE 文件 | 声明 MIT；模板内容含外部律所标识，**需律师确认/替换后方可使用** | 23 文件、7 脚本；含 5 DOCX；无自带测试 |
| `m5-execution-docs-generator` v3.6.2 | SkillHub ZIP SHA `9aeffa27…f45`；SKILL `license: MIT`；无独立 LICENSE 文件 | 同上 | 22 文件、8 脚本；含 5 DOCX；代码有可选 LPR 联网（`www.chinamoney.com.cn`），未调用 |
| `m5-law-firm-document-filler` v1.0.0 | SkillHub ZIP `cb4b925c…a775`；README “许可：内部使用，如需外部使用请自行修改模板文件”；无 LICENSE | **非开放许可，不复制/不接入** | 7 文件、1 脚本；无网络/进程命中；仅记录方法参考 |
| `m5-client-material-incubator` v3.3.3 | SkillHub ZIP `0478de07…6ad`；SKILL/README 无许可声明；无 LICENSE | **许可不明，不复制/不接入** | 36 文件、8 脚本；`transcribe_audio.py` 有可选模型下载地址；仅记录方法参考 |
| `m6-case-file-review` v2.26.1 | SkillHub ZIP `798752ab…72a2`；SKILL `license: MIT`；无独立 LICENSE 文件 | 声明 MIT，可评估复用 | 47 文件、5 脚本、40 份参考 md；无网络 URL；无自带测试；脚本冒烟通过 |
| `m6-case-timeline` v1.6.0 | SkillHub ZIP `bcdda2ac…1f00`；SKILL `license: MIT`；无独立 LICENSE 文件 | 声明 MIT | 10 文件、4 脚本；样例渲染/自检通过 |
| `m6-criminal-case-review-skill` @ `7cb4d2a4` | 仓库 `LICENSE` 为 MIT + README “MIT”；SKILL frontmatter 未写 | **MIT（LICENSE 文件存在）** | 11 文件、4 `.py`+1 `.ps1`；无自带测试；`analysis.py`/`qc_pages.py --help` 通过；完整流程未跑 |
| `m6-new-litigation-visualization` main `23c06cff` / tags v3.1.0/v3.0.0/v2.5.0 | GitHub API license=AGPL-3.0；LICENSE v3.1.0 与 v3.0.0 为 AGPL-3.0；v2.5.0 LICENSE 为 MIT | **现版 AGPL-3.0-only；不复制；闭源使用需作者另行授权；如用旧版仅 ≤v2.5.0 MIT** | 仅选择性下载 7 文件（AGPL/旧 MIT/README/V8 SKILL/tags）；完整 clone 超时，**测试未跑**；V8 案件看板等见 README |
| `m7-legal-writing-deai` @ `7f9890e2` | 仓库 `LICENSE` Apache-2.0 + `NOTICE` | **Apache-2.0（需保留 NOTICE/署名）** | 37 文件、10 `.py`；自带测试 60 passed/10 skipped；静态命中为本机测试 server/env 等；未复制/未接入 |

说明：SkillHub 包多数只在 `SKILL.md` 声明许可而无独立 LICENSE 文件；本报告严格区分“许可文件存在”和“仅声明”，不把声明自动等同法律意见。

## 三、模块 4 同一合成夹具基准

夹具：`复杂格式合成合同.docx`（合成，38/39KB 级），SHA-256 `d8e6563111b2c854e26a83778e008a89cb950bba2d2852801732e98bb9f93d55`；原件前后核对不变。所有输出写入仓库外临时目录。

| 引擎/运行方式 | 识别/风险结果 | 修订 DOCX OOXML 实测 | 结论 |
| :--- | :--- | :--- | :--- |
| 现有 `contract-review-3.4.1`，`--role 甲方 --mode full-fix --emit-docx` | 类型“其他协议”（未命中专属关键词，按通用规则）；8 风险（高3/中3/低2）；plan 5 ready + 3 needs_review；`applied=1, appended=4, skipped=3`；`risk_score=84` 高风险 | **修订版** 41,412B：`w:ins=5, w:del=1, comments=5, commentRefs=5, trackRevisions=true`；表格 1、页眉/页脚文本保留。**清洁版** 40,039B：5 ins/1 del、0 批注；`readback_verified=true`；`wps-word-transitional-v1 package_verified=true, desktop_verified=false` | **基线通过 D-D3**，作为本轮唯一生产基线；不能替代真实 WPS 桌面验收 |
| `contract-review-checklist`（MIT）显式 `--type sales --party 甲方` | 买卖合同；10 条款、自动识别时覆盖 50%、显式指定 sales 时覆盖 60%；缺 4 项必备（不可抗力/通知与送达/标的/所有权与风险转移）、2 red flags（全面免责 fatal、自动续约 minor）、1 blocking；exit 1 表示待处理项 | 生成 `redline.docx` 40,305B：`w:ins=6, w:del=2`、comments=0、tables=1、页眉/页脚保留、`w:trackRevisions` 未检出；自动分类误判为 NDA（`detected.type=nda`, confidence 0.6） | 规则清单强、可离线复用参考；不替代现有引擎；自动分类需人工选类型 |
| `contract-review-pro`（README 宣 MIT）完整 `ContractReviewSession` | 识别“买卖合同”；HanLP 未安装，提示使用基础关键词匹配；`clauses=0`、`riskTotal=0`、`scoring=1.0 低风险`；但 `validity_warning.blocking_count=1`（格式条款“概不负责”）、`issue_checklist=1` | 产出意见书 39,621B、分析 37,881B、HTML 225,502B；审核修订版 39,333B：**0 ins / 0 del / 0 comments / 无 trackRevisions**（风险项 0/0） | 不能通过 D-D3；无 LICENSE，不复制；需 Agent/HanLP 能力的前提未满足，不替换现有引擎 |
| `contract-master` v1.6.14（MIT-0） | 未跑端到端（主流程依赖 Agent/LLM 编排）；自带脚本：分类全部通过；法天使来源 16 通过/0 失败；格式红线 2 通过/3 失败（缺外部 officecli，rc=2） | 未执行其端到端修订组件（避免无审阅的伪端到端）；静态通过基础审计 | 可保留为下一轮候选：仅当需要时在隔离环境进一步验证其 `track_changes_docx.py` 与完整 Agent 流程；本轮不接入 |

> 说明：`contract-review-pro` 的 0 条款可能与本机无 HanLP/缺少 Agent 解析有关；该结果只代表隔离环境确定性运行，不等同其真实 Agent 使用效果。它没有 LICENSE 文件，故无论效果如何本轮都不可复制入生产。

## 四、模块 5/7 模板同源与候选素材

### 4.1 官方模板同源（重要）

- `element-complaint-filler` v1.4.4 的 `references/templates-b64.json` 内嵌 **69 份** DOCX。
- 与仓内 `apps/server/vendor/element-complaint-pipeline/skill/element-complaint-pipeline/assets/` 的 **67 份**逐一 SHA-256 比对：**67/67 命中**，命中即字节完全相同；仓内 67 份无外部独有遗漏。
- 外部多出的 2 份：`assets/建设工程-要素式起诉状.docx`、`assets/民间借贷-要素式起诉状.docx`（仓内当前 67 份未收录，若需引入属额外模板审查事项，本轮不合并）。
- 与仓内 `retainer-templates/` 的 35 份比对：**0/35 命中**；与 `litigation-retainer-generator/assets/templates/` 的 22 份 DOCX 比对：**0 命中**。
- 结论：公开的 `element-complaint-filler 1.4.4` 是仓内 67 官方要素式模板的上游/同源副本；它**不包含** `retainer-offline` 的 35 份衍生委托模板，不能用来代替缺失的 `retainer-offline` 原 ZIP 或 P0-5 律师样板。

### 4.2 陆凌燕 MIT 系列的委托材料候选（仅登记，不入注册表）

`litigation-docs-generator` v2.8.0 的 5 份 DOCX（均在 `references/templates-b64.json`，未匹配仓内任何现有模板）：

| 外部文件 | 大小 | 检测到标记/占位符 | 与模块 5/P0-5 的关系 |
| :--- | ---: | :--- | :--- |
| `assets/德恒-委托代理合同-标准模板.docx` | 62,611B | 含“德恒/无锡/律师事务所/账号”字样；有占位符形态 | 委托代理合同候选参考；含外部律所/账户信息，**不可直接作为本所模板** |
| `assets/06-风险告知书.docx` | 26,609B | “律师事务所”；未检出占位符形态 | 对应 P0-5 风险告知书缺口，内容需律师重制/确认 |
| `assets/07-律师工作反馈卡.docx` | 12,677B | “无锡/律师事务所” | 常法/委托配套反馈表候选参考 |
| `assets/无锡-案件当事人授权委托书-附件1.docx` | 38,042B | “律师事务所”；有占位符形态 | 公安/调查令配套授权文书参考，地域性强 |
| `assets/无锡-查询人口信息业务申请表-附件2.docx` | 13,856B | 无锡公安制式表 | 强烈地域/程序限定，仅参考 |

`execution-docs-generator` v3.6.2 另含 5 份 DOCX：`强制执行申请书_模板.docx`、`授权委托书_模板.docx`、`强制执行申请书_用户模板.docx`、`失信被执行人名单申请书_模板.docx`、`限制消费申请书_模板.docx`；其中授权委托书模板检测到“律师事务所”字样；4 份与仓内/外部现有模板均不重合（本表 5 份均无仓库命中）。其 `scripts/generate_execution_interest.py` 含可选联网 `--sync-lpr` 命中 `www.chinamoney.com.cn`；本轮未调用。

**处置**：上述 10 份模板（含 5 份诉状配套 + 5 份执行配套）只登记在证据 `module5-7-template-homology.json`；**不复制、不入模板注册表、不改变 P0-5/D-D6**。若律师确认可作为候选，必须逐份审阅条款、去除“德恒/无锡”等外所标识、按本所口径替换后再谈合入。

### 4.3 其他模块 5 参考

- `law-firm-document-filler`：README 自述“内部使用，如需外部使用请自行修改模板文件”，**不是开放许可**；仅记录其 `{{FIELD_NAME}}` 占位符 + `fill_docx.py` 思路，不复制。
- `client-material-incubator`：无许可声明，且录音转写脚本含可选模型下载地址；仅记录其“律所自有母版变量化 + 分页契约”方法，不复制。

## 五、模块 6 与模块 7 质量门评估

### 5.1 模块 6

- **`new-litigation-visualization`**：
  - 许可证事实：v3.1.0 LICENSE=AGPL-3.0；v3.0.0 LICENSE=AGPL-3.0；v2.5.0 LICENSE=MIT；tags 含 `v3.1.0`、`v3.0.0`、`v2.5.0` 等 12 个；README 明确 v3.0.0 起改 AGPL、闭源/不公开源码需另行授权。
  - 能力对照：V2 时间轴、V3 法律关系图、V4 大事记（Word/Excel/A4）、V5 庭审对抗图、**V8 案件看板大师**（时间线+事实列表+矛盾/不一致对照，每项可点回原文；相对 Anthropic Legal Artifacts 的 Fact chronology 设计）。其强项是“照录原文/每项可溯源/脚本算图/离线”，并非我们的 Q/P/F/R 候选数据结构、覆盖账、律师复核/封存/摘要绑定/审计闭环——**不能直接替换模块 6 的确认发布链**。
  - 本轮限制：完整 git clone 在本机带宽下超时，只通过 GitHub API 固定 `main=23c06cff…` 与 tags 并取 LICENSE/README/V8 SKILL 共 7 文件；**未跑其仓库测试、未复制代码**。
  - 建议：若后续要补“案件看板/时间轴/大事记”交付层，优先向作者确认商业授权，或明确采用 ≤v2.5.0 的 MIT 版本（功能较旧、需另评估）；不要直接复制 AGPL 代码进闭源工作台。
- **`case-file-review` v2.26.1**：SKILL 声明 MIT（无独立 LICENSE 文件），47 文件/5 脚本，无自带测试；`check_citations.py --help`、`generate_evidence_list.py --help` 退出 0。它覆盖 OCR 后证据清单 Word、HTML 时间轴、矛盾检查、时效/再审事由、银行流水分析；`check_citations.py` 的死链/页码越界/清单页码校验思路可作我们导出校验的参考。完整流程需先有 OCR 输出与案件数据，本轮未跑；MIT 声明下可作为**下一轮可复用候选**，但先请律师/用户确认是否引入新依赖（python-docx、OCR 前置由工作台提供）。
- **`criminal-case-review-skill`**：仓库 LICENSE=MIT；11 文件（4 Python + 1 PowerShell）；`analysis.py --help`、`qc_pages.py --help` 通过；无自带测试；测试/全流程未跑。11 个模块+页级质检/笔录比对/排非/录像联系表的思路与仓内刑事阅卷高度重叠，MIT 许可使其值得作为下一轮参考候选，但仓库很新（2026-12 创建、0 star）需谨慎。
- **`case-timeline` v1.6.0**：SKILL 声明 MIT，4 个脚本；用其自带结构样例运行 `timeline_html.py --strict` 退出 0（11 事件、自检通过、12,460B 自包含 HTML）；适合作为未来时间轴交付组件参考。注意其 `enrich_source_preview.py` 有动态执行命中（静态扫描），若复用需单独安全审计。

### 5.2 模块 7 成稿质量门建议（基于 `legal-writing-deai` Apache-2.0）

`legal-writing-deai` 自带 60 项测试通过 / 10 项跳过（临时 venv 实测），许可为 Apache-2.0 + NOTICE。其可借鉴机制（不复制代码）：

1. **只改表达、不改法律含义**：锁定金额/数字、日期/期限、案号、法条/司法解释引用、证据编号、书名号全称、直接引文、脱敏占位符与法定模态词；
2. **改前扫雷 + 改后确定性核验**：`FAIL`（关键要素丢失/新增/改写、直接引文变化、偷懒省略）必须修回；`WARN`（期限表达/模态词/证明程度/否定限定/AI 味残留/异常缩水）逐项人工确认；
3. **Word 原生修订 + 批注**：输出修订版与干净稿时校验“全部拒绝==原稿、全部接受==改稿==干净稿”、批注锚点与 OOXML 关系；
4. **边界**：它只做去 AI 味改稿，不做从零起草/法律检索/事实核验，不能替代律师；引用法条条号仍须原文核验。

**建议**：作为 D-D6 之后模块 7 成稿交付的“改稿质量门”设计输入（先做纯确定性校验器与测试，不改变当前空骨架、不新增业务路由/UI，不引入其代码/依赖）。本轮不改模块 7 业务代码。

## 六、本轮落地与未做

### 已落地

- `scripts/external-eval/run_eval.py`：标准库隔离评估脚手架（fetch/audit/templates + selftest），不执行候选代码、输出脱敏证据；`selftest PASS`（Python 3.12 与系统 Python 3.9 均验证）。
- `scripts/external-eval/README.md`：复跑说明与证据索引。
- `docs/handover/v0.147-evidence/` 5 份脱敏 JSON：审计、source lock、测试结果、模块 4 合成基准、模块 5/7 模板同源。
- 本报告。

### 未做 / 不越界

- **未改生产业务代码**：证据未显示现有合同审查引擎有需替换的缺陷，也未找到许可完全清晰且可直接落地的整体替代；按计划不做为了改代码而改的变更。因此本轮不新增 npm/Python 生产依赖、不改 `pnpm-lock.yaml`、不加迁移、不改模板注册表/路由/UI。
- **未做真实合同/WPS/Word/真实 37 页/生产库验收**，未调用真实 OCR/模型/付费 API，未申请或假设第三方授权。
- **未复制** `contract-review-pro`、`contract-master`、陆凌燕系列、`case-file-review`、`case-timeline`、`legal-writing-deai`、`new-litigation-visualization` 等任何第三方代码或模板进入生产路径。
- `new-litigation-visualization` 仅选择性审计，其仓库测试未跑（完整 clone 超时）；`contract-master` 端到端未跑（依赖 Agent/LLM 且缺外部 officecli）。

## 七、需要用户/律师拍板或下一轮可做的事

1. **模块 4**：是否继续在隔离环境验证 `contract-master`（MIT-0）的完整 Agent 流程和 `track_changes_docx.py`？若只是补规则清单，可选 `contract-review-checklist`（MIT）做离线二次质检的原型，但需评估是否接受新增 Python 运行依赖；当前主引擎保持 `contract-review-3.4.1`。
2. **模块 6/5/7**：是否愿意为 `new-litigation-visualization` 向作者谈商业授权，或限定用 ≤v2.5.0 MIT 版本？是否要求下一轮评估引入 `case-file-review`/`case-timeline`（MIT 声明，无独立 LICENSE 文件）或 `criminal-case-review-skill`（MIT LICENSE）的纯只读组件？
3. **P0-5 模板**：是否让律师审阅陆凌燕系列 10 份候选模板（尤其委托代理合同/风险告知书/律师工作反馈卡/执行文书），去外所标识后作为本所模板候选？本轮未并入注册表，需律师/用户明确同意。
4. **模块 7**：D-D6 样板/字段清单仍未提供；是否同意将 `legal-writing-deai` 的确定性核验规则作为未来成稿质量门的设计基线（仅设计，不复制代码）？
5. **仍遗留**：`retainer-offline` 原 ZIP 在 WPS 云盘、本机锁屏未取；真实合同/WPS/37 页/生产库验收继续待补；GitHub 推送凭据缺失。

## 八、复跑与证据入口

- 复跑说明：[`scripts/external-eval/README.md`](../../scripts/external-eval/README.md)
- 计划：[`B_SIDE_EXTERNAL_SKILL_EVALUATION_PLAN_v0.147.md`](B_SIDE_EXTERNAL_SKILL_EVALUATION_PLAN_v0.147.md)
- 证据：[`external-skills-audit.json`](../handover/v0.147-evidence/external-skills-audit.json) · [`external-skills-source-lock.json`](../handover/v0.147-evidence/external-skills-source-lock.json) · [`external-skills-test-runs.json`](../handover/v0.147-evidence/external-skills-test-runs.json) · [`module4-synthetic-benchmark.json`](../handover/v0.147-evidence/module4-synthetic-benchmark.json) · [`module5-7-template-homology.json`](../handover/v0.147-evidence/module5-7-template-homology.json)
- 调研基础：[`SKILL_MECHANISM_REUSE_v0.145.md`](SKILL_MECHANISM_REUSE_v0.145.md)
