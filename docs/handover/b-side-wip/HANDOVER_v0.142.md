# HANDOVER v0.142（2026-12-19）— 按审计顺序加固模块 4–6：移除无效 partial、补全留痕、落地单批事实复核/封存/导出

> **性质**：模块 4–6 工程加固与模块 6 P1-6 单批最小闭环发布。按用户“按建议顺序处理；补真实验收的事记着，先不做”的要求，本轮**没有执行**真实合同、Word/WPS 桌面、真实 37 页、真实生产库或律师语义验收；相关待补事项集中在 §六，不得把本交接的自动化结果表述为这些真实验收已完成。
> **基线**：`main @ fb3d731`（v0.141）；本轮代码提交 `04932d5`、`f3073b2`、`6b8176a`、`384e835`、`7c4a111`，文档提交与 annotated tag `v0.142` 单独记录。

## 一、一页结论

| 模块 | 本轮处理 | 状态 |
| :--- | :--- | :--- |
| 模块 4 合同审查 | 移除当前无有效通路的 `partial` 选项；服务端在写库/调用技能前明确拒绝；转正增加稳定建案 operationId、已排除案件校验、条件更新与并发同摘要复制幂等 | **工程加固完成；真实合同与 Word/WPS 仍待补** |
| 模块 5 委托模板 | v2 留痕输入快照补律师身份/联系方式/职务、逐当事人、日期、期限、结构化收费（分与比例）；SQLite 留痕写入失败不再静默，返回 `traceWarning` 且界面可见 | **工程加固完成；P0-5 模板与真实业务仍待补** |
| 模块 6 事实梳理 | 落地单批 `review → finalize → export`、自署审计、修订摘要绑定、确认版 JSON/Markdown；查看返回复核/封存状态与 R 关系；worker 移除自动补归属前缀与静默枚举降级、限制 Q 单块逐字命中并用块自身 locator、默认减小分组并监听 `finish_reason=length`；模型禁用/不可用前置到 OCR 之前；新增真实 HTTP 集成测试 | **单批自署复核/封存/导出闭环与候选质量门禁已实现；真实 37 页需重跑，跨批归并/确认后业务消费未实现** |
| 模块 7 文书起草 | 按 D-D6 仍需律师样板、字段和授权模板，保持空骨架，不制作假模板 | **仍受阻；本轮无模块 7 业务实现** |

## 二、审计发现与本轮选择

前置审计确认了四个层次的问题：模块 4/5 有具体工程缺陷；模块 6 已能产候选但缺确认闭环及质量门禁；模块 7 基本未开始。按用户指示的顺序先修可独立验证的工程项。

- 本轮**未重新执行**任何需要真实案卷、真实模型/OCR、真实合同、WPS/Word 桌面或律师输入的验收；只在隔离临时存储使用合成夹具、注入 OCR/模型与真实本地技能门禁测试。
- P1-6 采用 v0.141 建议的**最小单批版本**，不再等待另立方案：不建 `0003_case_facts`，事实真源仍是 skill 修订目录；复核人明确标记为**本机自署**，不等于账号/执业身份认证；不开放跨批/全案归并；`partial` 允许封存并继续保留全部 warnings；不自动复核、不自动封存。复核确认语沿用 skill 固定文本，清单由工作台独立强制全选。
- 未修改安全红线、OCR 协议、金助理冻结状态、坚果云规则、既有迁移编号/内容；新增 0 个 npm/Python 依赖；未改锁文件；无新 SQL 迁移。

## 三、逐模块改动

### 3.1 模块 4：合同审查与转正可靠性

1. **移除无效 `partial` 入口**：
   - 前端不再展示 `partial` 选项，固定提交 `full-fix`，并明确“可写回项尽量修订，其余列为跳过”。
   - `submitContractReview` 在创建临时项目/调用 skill 之前对 `partial` 返回 400 `CONTRACT_PARTIAL_MODE_UNAVAILABLE`；历史记录仍可按 `partial` 回读展示。
   - 真实 `full-fix` D-D3 门禁保留：只有人工待核、无真实修订痕迹时仍 422 明确失败；新测试用“仅人工待核项”的合成合同验证该失败路径。
2. **D-D4 转正可靠性**：
   - `new_retainer` 调用标准 `createNewCase` 时传入确定性 `operationId=contract-review-temp-convert:<tempProjectId>:new_retainer`。若建案/复制成功但最终登记中断，用相同模式与容器名重试会复用原案例，不重复建案；不同名称/内容触发原建案幂等键冲突。
   - 关联已有案件时拒绝 `profile.excluded=true` 的已排除案件（409 `TEMP_PROJECT_CASE_EXCLUDED`）。
   - 最终封转用 `UPDATE ... WHERE status='active'` 并检查 `changes===1`；并发下若已转正则重新读取，同模式/同目标返回 `alreadyConverted:true`，不同目标/模式 409。复制的 `COPYFILE_EXCL` 在 EEXIST 时仅目标 SHA 相同才幂等成功，不同内容仍 409 `CONTRACT_CONVERT_CONFLICT`。
   - 新建容器后复制/登记失败时抛出明确可重试提示，不再笼统报错；已存在临时文件仍保留，不删除用户原件。
3. **未变/仍待处理**：`partial` 的真实圈选 UI 与 `--fix-items` 未实现（先撤下，不伪装可用）；甲方/乙方立场仍只影响技能内 `jurisdiction_risk`；完整修订覆盖率、复杂格式转人工、只插入/无删除时门禁误杀等业务限制未变；WPS/Word 桌面验收未做。

### 3.2 模块 5：生成留痕完整性

- `inputsSnapshot` 升为 `schemaVersion: 2`，保留旧摘要字段并补：
  - `lawyerIds` 与按序结构化律师 `id/name/phone/title`；
  - 逐当事人 `name/partyType/idNo/creditCode/legalRep/legalRepPosition/relationship`；
  - 常法起止日期/期限、刑事身份证/电话/关系/羁押场所、法定代表人及职务等有效输入；
  - 结构化费用 `feeMode/feeAmountCents/upfrontFeeCents/riskPercent/feeDesc`。
- `writeTemplateGenerationRecord` 不再吞异常返回 `undefined`：写 SQLite 失败会抛出；`generateRetainerDocuments` 捕获后仍如实返回已生成文书成功，但省略 `recordId` 并返回 `traceWarning`，UI 以 `role="alert"` 显示“文书已生成但留痕写入失败、当前无记录”，提示保留文件、核对目录并在修复后重新生成。**不再伪报有留痕，也不再静默丢失留痕。**
- 共享 `RetainerGenerateResult.traceWarning?: string`；六分支测试用真实 skill 验证快照字段及比例/分；新增测试临时重命名留痕表验证失败告警、文件仍存在且无虚构记录。
- **未做**：不新增 P0-5 模板，不改冻结注册表；供应商模板/生成器许可、Windows 真实验收、`--execution` 专有依赖、真实默认库存量回填仍待后续。

### 3.3 模块 6：单批事实复核、封存、确认版导出

**新增接口**（均只操作本机私有 `CASE_STORAGE_ROOT/.litigation_index/fact-chronology/<caseId>/`）：

- `POST /api/cases/:caseId/fact-chronology/:batchFolder/review`
  - body：`revisionId`、`expectedRevisionDigest`、`reviewer`、固定 `confirmation`、全为 true 的 `checklist`（8 项）、可选 `notes`。
  - 校验当前最新修订/摘要、复核人非空、确认语逐字一致、清单齐全，调用 skill `stage_runner.py review` 只写 `content_review.json`，不改 Q/P/F/R、不封存。
  - 错误：400 清单/确认语/复核人/摘要格式错误；404 批次；409 `FACT_REVISION_STALE`/`FACT_ALREADY_FINALIZED`；422 skill 拒绝。
- `POST /api/cases/:caseId/fact-chronology/:batchFolder/finalize`
  - body：`revisionId`、`expectedRevisionDigest`、`confirm:true`。
  - 独立二次确认；缺失复核 409 `FACT_NOT_REVIEWED`；摘要过期/复核记录不一致 409 `FACT_REVIEW_STALE`；技能 `finalize` 自己复核来源/摘要/门禁并生成封存 manifest、`output/current.json`；成功后回读 manifest/current/view 一致性，返回 `publicationDigest/status/finalizedAt`。
- `GET /api/cases/:caseId/fact-chronology/:batchFolder/export?format=json|markdown&revisionId=&expectedRevisionDigest=`
  - 仅当前已封存、`manifest.finalized`、复核有效、`output/current.json` 与修订/发布摘要一致时可下载；未封存 409 `FACT_NOT_FINALIZED`，摘要陈旧 409 `FACT_REVISION_STALE`，完整性不符拒绝并记审计。
  - `markdown` 为封存报告原文；`json` 为确认版结构包（chronology、Q excerpts、P persons、F facts、R relations、coverage、validation、复核记录、报告原文），不含临时路径；响应 `X-Fact-Revision-Digest`、`X-Fact-Publication-Digest`、`no-store`/`nosniff`/附件文件名。
- `GET /api/cases/:caseId/fact-chronology` 扩展每批：`reviewed`、`finalized`、`reviewStatus`（`pending_lawyer|reviewed|finalized`）、`revisionDigest`、`exportAvailable`、`confirmedExportAvailable`、`reviewedBy/reviewedAt/finalizedAt/finalizedRevision/publicationDigest/exportDigest/reviewStale`，并返回 `relations`（R）；原有 `status` 仍为候选结构状态 `ready|partial|blocked|failed`，`partial` 即使封存也不变成全部核实。
- **摘要绑定**：新增 `factChronologyGovernance.ts`，以与 skill `content_source_digests(batch)` 同一组来源文件（request/submissions/materials/routes/blocks/coverage/excerpts/persons/facts/relations/chronology/唯一报告）做稳定 SHA-256 `revisionDigest`；`content_review.json` 的 `source_digests` 必须等于当前集合，任何来源/报告变动使旧复核失效（`reviewStale`）。发布摘要另用 manifest `publication_digest`/`output/current.json` 核对。
- **本地自署审计**：`<caseDir>/workbench-audit.jsonl` 记录 review/finalize/export 的成功或失败（case/batch/revision/digest、自署复核人、格式、错误码/清理后的详情），不写坚果云、不入仓库、不存绝对根路径；不改变业务结果。
- **UI**：`FactChronologyPanel.tsx` 增加候选页签的复核动作、8 项独立复选框（每次打开全未勾选）、必填自署复核人、逐字确认语、备注、独立“确认封存此修订”二次确认弹窗、封存后 Markdown/JSON 导出按钮；显示复核失败/摘要过期/封存完整性告警；关系候选 R 列表（类型、from→to、依据、candidate）；页签文案不再固定“未确认”，而是区分待复核/已复核待封存/已封存。不预填确认语，不复用上次勾选。

**候选可靠性修复（本轮同步处理）**：

- Q：`literal_text` 必须逐字来自**同一个**已登记内容块；拒绝跨块拼接后去空白匹配。定位 `locator` 取块自身（`blocks.jsonl`），不再信任模型自由填写。SYSTEM/输出 schema 提示明确单块 Q/F，跨块拆分。
- `statement_made`：不再自动加“材料记载：”伪装归属；必须原文保留归属措辞并指向真实 P，否则抛模型格式错误触发有限重试/失败，不落候选。
- `content_nature`、`proof_scope`、`time_precision`、`evidence_form`、`dispute_status` 非法/缺失不再静默降级为 `other`/`content_recorded`/`unknown`，改为格式失败重试；人物身份保守降级保留。
- 长输出：默认单组从 26,000 字符/28 块降到 16,000 字符/20 块；默认 chat 分类器检查 `finish_reason==='length'` 并抛格式错误，命中截断时与其他格式错误共用当前块二分重试逻辑（最多 6 层）；未放弃真实 37 页原失败证据。
- 隐私/密钥前置：`resolveFactModelForRun` 在 OCR 之前确认模型通道；显式禁用、缺密钥或隐私模式禁止云端时直接 `blocked`，不创建批次、不调用 OCR、不调用模型。相应测试断言 `parseCalls=0`，view 为 `not_started`、无伪 blocked 批次。
- `relations` 现在由服务端视图返回并在 UI 显示；仅候选，不自动合并人物、不标 confirmed。
- **仍未实现/待补**：跨批/全案归并；模块 7 confirmed-only 读取；跨块同名人物自动合并（设计上不自动）；更细的时间时区/期限语义规范化；批次幂等键、后台进度、取消/断点续跑；生产真实 37 页在新门禁下的重跑与律师复核。

## 四、修改文件

- 新增：`apps/server/src/factChronologyGovernance.ts`、`apps/server/src/factChronologyReviewService.ts`、`apps/server/src/tests/factChronologyGovernanceHttp.test.ts`、本交接。
- 修改：`apps/server/src/modules/contractReview/contractReviewService.ts`、`apps/server/src/tests/contractReviewService.test.ts`、`apps/web/src/components/ContractReviewView.tsx`；`apps/server/src/retainerService.ts`、`apps/server/src/templateRegistry.ts`、`apps/server/src/tests/templateGovernance.test.ts`、`apps/web/src/components/CaseIntakeWizard.tsx`；`apps/server/src/factChronologyService.ts`、`factChronologyWorker.ts`、`routes/caseAnalysis.ts`、`tests/factChronologyService.test.ts`、`apps/web/src/api/factChronology.ts`、`apps/web/src/components/FactChronologyPanel.tsx`、`packages/shared/src/types.ts`。
- 文档同步：`docs/architecture/FACT_CONFIRMATION_AND_EXPORT_PROPOSAL_v0.141.md`（补 v0.142 实施状态）、`skills/legal-fact-chronology/INTEGRATION.md`、`docs/handover/README.md`、`README.md`、`CHANGELOG.md`、`AGENTS.md`。
- 未改：`skills/legal-fact-chronology` 门禁脚本本身、合同技能内容、模板 DOCX/注册表、迁移 SQL、依赖/锁文件、正式默认数据库。

## 五、实际测试与构建（本轮执行）

| 项目 | 结果 |
| :--- | :--- |
| 四包 `pnpm build` | **exit 0**（shared/server/web 等全部 tsc；Web 产物 `index-CT6MMHJb.js`） |
| 服务端全量（隔离测试） | **609 / 609 pass**，0 fail / 0 skip（v0.141 为 601；新增 8 项：模块 4 三处回归/模块 5 快照+告警/模块 6 服务、HTTP、候选质量等） |
| Web 全量 | **117 / 117 pass** |
| Legal MCP | **4 / 4 pass** |
| 委托生成器 Python | **140 tests OK**（bundled Python 3.12.14） |
| 执行计算表 Node | **1 / 1 pass** |
| 模块 6 定向服务 + HTTP 集成 | 新增 governance 测试通过：清单拒绝、过期摘要、未复核拒绝、独立确认、封存后回读、确认版 JSON/MD、篡改摘要失效、审计记录、本地 guard 403、非已封存 409；全部用合成 PDF、注入 OCR/模型，不触真实 OCR/模型 |
| 模块 4 定向 | 9 / 9 pass：partial 写前拒绝不建临时项目；full-fix 人工待核无痕迹仍 422；新常法恢复同名重试同容器；排除案件 409；原有生成/转正/符号链接回归 |
| 模块 5 定向 | 8 / 8 pass：六分支真实 skill 输出的 v2 完整快照；留痕写失败 `traceWarning` 无虚构 record；旧 JSON 回填/幂等仍通过 |

**本轮明确未执行**：任何真实合同/真实 37 页 PRO 4000+真实模型重跑、WPS/Word 桌面修订接受/拒绝、Chrome 新 UI 走查、正式默认库重启/迁移、Windows、GitHub 真实推送成功验证后的远端核对（推送按纪律尝试，若凭据仍缺失如实报告）。未把自动化测试说成真实验收。

## 六、必须补做的真实验收清单（用户要求保留、本轮先不做）

- [ ] **模块 4 合同**：律师提供的真实或脱敏复杂合同 → 本地技能生成 → 在 Microsoft Word/WPS 桌面打开修订版，逐项接受/拒绝、查看批注、核对表格/页眉页脚/生成后保存不损坏；记录客户端版本、截图/摘要与原件 SHA。另补一次完整 Chrome UI 走查（新 `full-fix` 文案、失败状态、转正第二次确认、刷新持久化）。
- [ ] **模块 5 委托手续**：真实默认库（先备份）存量旧 JSON 回填、模板生成/查询/留痕完整；各分支 Word/WPS 打开签字版式；由律师确认 P0-5 缺哪些模板、样板/文本/许可后再补制。
- [ ] **模块 6 真实 37 页**：在临时隔离库用真实 PDF 强制 PRO 4000 + 真实模型重跑 v0.142（新 Q/归属/枚举/长输出门禁可能导致与 v0.141 不同候选计数，需重新记录）；逐项复核人物重复、8 条不完整陈述、48 warnings、关系 R、时间线；由持证律师实际完成自署 review→finalize→导出并复核 JSON/Markdown 与已封存修订一致。不要自动勾选或代填确认语。
- [ ] **模块 7**：等 D-D6 首批样板/字段/许可确认后做单份垂直 MVP；当前无真实输出可验。
- [ ] **环境门禁**：Windows 构建/全测/启动真跑；GitHub 凭据具备后 `git push origin main --tags`；WPS 桌面会话解锁后界面验收。两者本轮未解决。

## 七、入口与证据

- 前序：[v0.141 交接](HANDOVER_v0.141.md) · [事实确认/封存/导出提案](../../architecture/FACT_CONFIRMATION_AND_EXPORT_PROPOSAL_v0.141.md) · [模块 6 接入说明](../../../skills/legal-fact-chronology/INTEGRATION.md)
- 本轮证据：`pnpm build`、`pnpm test:all` 的实际输出见本机终端/交接记录；测试均为仓库内可复跑用例，未新增真实案卷证据文件，未修改 v0.141 脱敏 evidence。
- 代码提交：`04932d5`（模块 4）、`f3073b2`（模块 5）、`6b8176a`（模块 4 类型补丁）、`384e835`（模块 6 复核/封存/导出与候选质量）、`7c4a111`（模型不可用 OCR 前阻断）；本地 docs/tag `v0.142`。

## 八、下一步建议（严格按顺序）

1. 等真实材料/桌面可用时，按 §六 从模块 4 真实 Word/WPS 开始补验收，再补模块 5；这些需要用户/律师外部条件，不能用合成测试代替。
2. 先让律师在隔离环境完成一次真实 37 页 v0.142 候选复核并走 review/finalize/export，收集对清单、确认语、自署标识、partial 导出口径的真实反馈。
3. 再决定是否投入：跨批/全案归并、模块 7 confirmed-only 模板 MVP、P0-5 补模板、时间/批次幂等与后台化工程；D-D6/P0-5 许可仍待律师拍板。
