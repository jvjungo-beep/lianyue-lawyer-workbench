# 工作台接入说明（legal-fact-chronology）

本文对应 `skills/legal-fact-chronology/` 的 vendored 副本，适用于连越律师工作台 v0.140+。

## 调用入口

- 后端服务：`apps/server/src/factChronologyService.ts`
  - `runFactChronologyForDocument(caseId, documentId, deps?)`：对一份已登记 PDF 执行新批次提炼。
  - `getFactChronologyView(caseId)`：只读返回候选批次、`chronology.json`、人物/事实/原文、验证警告与门禁状态。
- 强制 OCR：`apps/server/src/documentAccess.ts` 的 `parseDocumentForFactExtraction()`，等价于 `parseDocumentForUse('factExtraction', { forceMineru: true, allowVision: false })` → `docParser.parseDocumentFile` → `mineruClient.parsePdfWithMineru()`。
- **每次提炼都重新 OCR（DEC-36 A，2026-12-20 拍板）**：`runFactChronologyForDocument` 每次调用都重新走 PRO 4000 逐页 OCR，不复用旧 OCR 文本或旧文字层；`fact-chronology/.ocr-cache/<caseId>` 目录当前不用于 PDF OCR 读取/写入缓存，不要把它当作已有 OCR 缓存。成本随页数与网络变化（v0.141 真实 37 页一次全流程约 599 秒，其中 OCR 约 2.5 分钟）。
- OCR 有效文本锚点：`apps/server/src/ocrQuality.ts` 现只保留无网络纯函数 `buildAnchoredOcrText()`，将逐页 OCR 文本拼成 skill 可识别的 `<!-- ===== PDF页序 Pn ===== -->` 锚点。原先的文字层质量判定/路由函数已移除：事实提炼入口始终强制 PRO 4000，不复用旧文字层，不存在 native/quality 切换路径（旧文字层即使可打印也不作为事实输入）。
- 抽取 worker：`apps/server/src/factChronologyWorker.ts`。技能自身不调用模型；worker 用工作台当前 chat provider 将 `blocks.jsonl` 转为 `excerpts.jsonl` / `persons.json` / `facts.jsonl` / `relations.jsonl` / `coverage.json`，再执行 `scripts/validate_facts.py`，错误反馈重试（默认 2 轮）。
- 工作台实际调用的 skill Python 入口只有：`case_manager.py`（`create-case`、`create-batch`）、`stage_runner.py`（`prepare`、`import-text`、`render`、`review`、`finalize`）、`validate_facts.py`。其余自带脚本（`merge_case_facts.py`、`invalidate_affected.py`、`revision_manager.py`、`run_gates.py`、`validate_report.py` 等）不在工作台服务/路由调用路径中。
- HTTP：
  - `GET /api/cases/:caseId/fact-chronology`
  - `POST /api/cases/:caseId/fact-chronology/extract`（`{ documentId }`）
  - `POST /api/cases/:caseId/fact-chronology/:batchFolder/review`（单批自署复核：清单/复核人/固定确认语/当前摘要）
  - `POST /api/cases/:caseId/fact-chronology/:batchFolder/finalize`（独立二次确认封存）
  - `GET /api/cases/:caseId/fact-chronology/:batchFolder/export?format=json|markdown&revisionId=&expectedRevisionDigest=`（仅封存且摘要一致）
- UI：案件工作区「事实梳理」页签（`apps/web/src/components/FactChronologyPanel.tsx`）。

## 案件目录与数据边界

- 所有批次与修订底稿位于：`<CASE_STORAGE_ROOT>/.litigation_index/fact-chronology/<caseId>/`（本机私有、非坚果云）。
- 每份原件 / 每次提炼创建独立 `输入案件事实-YYYYMMDD[-NN]` 批次；批次内原件为复制件，原 PDF 只读且前后校验 SHA-256 不变。
- 不写坚果云、不写仓库、不写真实案卷目录；OCR 文本先落技能 `artifacts/` 与修订 `materials.json`，不把内部绝对路径/密钥暴露给 API。
- 不要求用户填写内部 schema；schema 在仓库 `schemas/fact-chronology-v1.schema.json`。
- 技能 Python 由 `pythonRuntime.ts` 既有运行时选择机制执行，固定 `PYTHONUTF8=1`、`PYTHONDONTWRITEBYTECODE=1`，不在技能目录生成 `__pycache__`。

## 数据与发布口径

- 抽取成功后仍只产出**候选修订**（`work/revisions/rNNNNNN`）并 `render` 生成候选报告与 `chronology.json`；**抽取 worker 从不自动 review/finalize，不自动写 `output/current.json`**。只有律师在 UI 明确提交完整清单、自署姓名与固定确认语后才由 `reviewFactChronology` 调技能 `review` 写 `content_review.json`；再由独立的 `confirm:true` 调 `finalize` 封存。
- 复核绑定与 skill `content_source_digests(batch)` 同组的 Q/P/F/R、覆盖账、报告等来源；视图 `revisionDigest` 是这些来源集合的稳定摘要，`reviewStale=true` 表示旧复核不再适用。封存后 `manifest.publication_digest` 与 `output/current.json` 必须一致才 `exportAvailable=true`；导出只接受当前封存修订号和摘要。
- 确认版导出：Markdown 以封存报告原文为主体；JSON 是确认版结构包（chronology、Q/P/F/R、coverage、validation、复核记录、报告原文），用于已确认批次消费。**DEC-31 A（2026-12-20）**：JSON `review` 固定带 `attestation: 'self_attested_local'` 与 `identityVerified: false`；Markdown 文件开头附加“复核声明”说明复核人为本机自署、不等同于账号/执业身份/电子签章认证（partial 时同时注明“封存不等于全部事实已核实、残余 warnings 保留”）。
- **DEC-32 A（2026-12-20 拍板）**：`partial` 批次允许复核/封存/导出（`assertCurrentCandidate` 保持 `ready|partial`）；封存与导出全程保留 `status: 'partial'` 与 `validation.warnings`，`validation.errors` 仍为空；界面醒目显示 partial/待核提示，不把封存表述为“全部核实”。
- **DEC-33 / DEC-34 A（2026-12-20 拍板）**：首版保持单批；跨批/全案归并 `merge_case_facts.py` 仍未接线、不提供 API/界面入口。不建 `0003_case_facts` 表/迁移，模块 7 以后只以“已封存确认版 JSON”（`exportAvailable=true`、摘要一致）作为下游契约；`0003` 编号继续保留，不挪作他用。
- **跨批/全案归并（未接线，DEC-33 A）**：vendored skill 已自带 `scripts/merge_case_facts.py`（prepare/render/review/finalize/split-person）与 `core/fact_runtime.py` 的 case_merge 实现及自带测试；但**工作台服务/API/UI 尚未接线**，当前只支持按批次（单批）复核/封存/导出，不得假设跨批可用；多批材料需律师人工对照。按 DEC-34 A 当前不建 `case_facts`/0003 投影。
- **统一案卷引用（v0.144）**：候选视图与确认版 JSON 的每条 excerpt 附派生 `source_citation`；当唯一登记文档可由本次 `doc.id` 或旧批次本案 SHA-256 唯一命中确定、且 locator 为 `PDF页序 Pn` 时，生成与 `case-qa`/`hearing-preparation` 同形的 `[[ref:<docId>#page=<n>|<材料名>·P<n>]]`。否则 `ref=null`，不伪造可点击定位；该对象不回写修订 JSONL，不改变 revisionDigest/封存字节。
- 所有模型抽取的 Q/F 均标记 `text_read`，`verification_ref=null`；只有真实核读记录才可出现 `original_checked`，UI 显式区分两者。
- UI 区分「待律师复核 / 已自署复核·待封存 / 已封存」；未复核或仅复核未封存时 `exportAvailable=false`、`confirmedExportAvailable=false`；复核人明确为本机自署，不是账号/执业身份认证。`partial` 可封存但始终保留 warnings，不显示为全部核实。
- 不按昵称合并人物、不把聊天/收据断言升级为底层事实；真实身份不确定时保留 `candidate` + `pending`。
- 模型不可用/隐私模式关闭/显式禁用时返回 `blocked`，零外呼，不把部分输出标为完成。
- `validate_facts.py` exit 0 只证明结构、来源与覆盖账闭合，不证明事实已查明或已由律师复核。
- 本机审计 `<caseStorageRoot>/.litigation_index/fact-chronology/<caseId>/workbench-audit.jsonl` 记录 review/finalize/export 成功与失败；不写坚果云、仓库或真实案卷，不保证自署身份真实。

## 本地验证

```bash
PYTHON_BIN=<python-with-pypdf> pnpm --filter @litigation/server exec tsx --test src/tests/factChronologyService.test.ts
pnpm --filter @litigation/server exec tsx --test src/tests/factChronologyConstants.test.ts
PYTHONDONTWRITEBYTECODE=1 python3 -B -m unittest discover -s apps/server/vendor/legal-fact-chronology-v1/tests -p 'test_workflow.py'
```

工作台测试用测试注入的 OCR/模型输出验证确定性管线；技能自带 3 个 PaddleOCR/可选 PyYAML 用例已显式 skip，原因见 `tests/test_workflow.py`。真实 37 页 OCR 端到端记录见 `docs/handover/HANDOVER_v0.140.md` 的“未测项/验证”说明，真实案卷数据不入库。
