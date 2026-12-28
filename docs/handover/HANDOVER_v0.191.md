# v0.191　选择性合入 PR #12 的无风险修复（拒绝高风险底座与未定案子系统）

2026-12-28 · 基线 v0.190（`06c5d37`） · 来源 PR #12（`fix/b-systematic-1227-v190`，`d3bf39a`） · 独立复审 Antigravity，选择性执行 ZCode，协调者合并

## 背景与思路

同事提交的 PR #12 基于 v0.190 合并了远端 v0.189/v0.190，并带回 B 侧模块 4/5/6/7 的系统性修复、测试与大量过程文档，共 **263 个文件、+37,381 / -3,006 行**。经 Antigravity 独立复审，该 PR 不能整包合并：

- 混入了会**撤销 main 用户已授权自动推送规则**的 `AGENTS.md` / `docs/AI_WORK_DISCIPLINE.md` 改动；
- 引入 `caseDirectoryGuard.ts` 新表 `case_directory_registration` 且不回填存量，旧案在合同转正、委托手续、正式归档/重开、档案同步会被 409 阻断；同时高频 `CaseInfoPanel` 改档又绕过守卫；
- 引入跨包穿透 `@deepseek-ai/dsh` 偷借 `koffi` 的 `syncFileCleanup.ts` / `windowsProtectedFiles.ts`，macOS 强测目录 ACL、Windows 强限本地固定 NTFS，在真实外置 4T 硬盘/坚果云目录上可能直接 503；`caseProfileWrite.ts` 新增 Python 3 `ctypes` 与 `ctimeNs` 严格递增依赖，已导致 Linux CI 新失败；
- 外层 SQLite 事务内先写盘导致 DB 回滚而磁盘保留的撕裂风险；
- 模块 7「民间借贷虚拟试填」未定案，直接挂进生产起草顶栏并依赖 DEC-05 A 受限候选模板；
- 改写历史 `HANDOVER_v0.177.md`、污染正式版本表、提前占用 `v0.191` 等。

因此采用 **选择性安全合并**：以 `main` `06c5d37` 为基底，只取无风险业务修复与补修后的正式归档状态锁，拒绝上述高风险/冲突改动。给 PR 作者的拒绝说明保存在本机 `/tmp/pr12-rejection-message.md`（未随仓库提交）。

## 合并范围

### 已合入（128 文件：17 新增 / 111 修改，+12,741 / -1,800）

- **模块 6 案件分析/OCR/时间线/证据清单/Python 技能**：`caseOcrService.ts`（忽略同步噪音/冲突副本、`OcrOutputBasis` 人工稿保护）、`caseProfileExtractor.ts`、`profileCandidates.ts`、`modules/caseAnalysis/*`、`routes/caseAnalysis.ts`、`dshBridge.ts`（证据清单工具校验；`DEEPSEEK_BASE_URL` 删除保持）、`hearingCandidate.ts`、`preservationCandidate.ts`、`factChronologyService.ts`、`evidenceListRules.ts`、`docxExporter.ts`、前端 `CaseInfoPanel`/`FactChronologyPanel`/`ProfileCandidateReview` 以及 `skills/{build-evidence-bundle,legal-fact-chronology}`、`design/llm-collaboration/{case-fact-reader,case-fact-workbench}` 配套修复与测试。
- **模块 4 合同审查技能与 LLM 审查**：`skills/contract-review-3.4.1/**`（文档模型、修订计划、红线写回、LLM 审查/报告及 Python 单测）、`llmReviewer.ts`（`originalSha` 可选以兼容 main 的 `contractReviewService.ts`，缺省按当前 `sourcePath` 计算摘要后校验）、前端 `ContractReviewEdit.tsx`/`InternalReportView.tsx`/`SupplementReviewModal.tsx`/`contractReviewState.ts`。
- **模块 5 独立校验与生成器**：`lawyerService.ts`（`isDefault` 严格布尔）、`retainerValidation.ts`、`routes/retainer.ts`（原值透传 + 409 响应）、`vendor/litigation-retainer-generator/generate.py` / `generate_342.py` 及测试、前端 `caseProfileAutoSave.ts`、`LawyerRosterPanel.tsx`、`intake.ts`、`retainerParties.ts`。
- **模块 7 既有起草/模板中心修复**：`modules/drafting/{index,styleLibrary,templateRoutes,templates}.ts`、`routes/drafting.ts`（律师函 `protectedLines` 与 `excerpt` 校验，不含任何 `lending-*` 路由）、前端 `TemplateCenter.tsx`/`BatchWorkspace.tsx`/`LetterWorkspace.tsx`/`PersonalStyle.tsx`/`ReferenceStyle.tsx`/`templateCenter.ts`/`templateEvidence.ts` 等；**已剔除全部民间借贷虚拟试填入口与 API**。
- **独立加固**：`folderTagService.ts` 重复案件重绑拒绝损坏标识/元数据冲突/异案身份（`8bb46aa` 思路）；`workbenchLauncher.test.ts` 后台清理等待上限加固（`09b5d8c`）。
- **Batch B 正式归档状态锁（补修后纳入）**：`caseStatus.ts` 禁止旧状态入口改写正式归档并返回 409 `CASE_ARCHIVED_USE_REOPEN`；`routes/casesAndDashboard.ts` 仅 `PATCH /api/cases/:caseId/status` 映射 409 JSON 且错误路径不写台账；`caseFolderMarkers.ts` 未收案分支与 `resolveInheritedFolderStatus` 均保护正式归档；`caseSummary.ts` 仅保留正式归档保护；`autoReconcileService.ts` 补 `stage`/`workStatus` 守护并移除目录登记同步；新增 2 条 `archiveStatusGuard.test.ts` 回归。

### 明确拒绝/未合入（保留 main 原状）

- `AGENTS.md`、`docs/AI_WORK_DISCIPLINE.md` 推送规则改动；
- `caseDirectoryGuard.ts`、`case_directory_registration`、`caseManager.ts` 目录登记/条件写档、`caseProfileWrite.ts`、`syncFileCleanup.ts`、`windowsProtectedFiles.ts`、`nutstoreGuard.ts` B 侧扩展重载；
- `caseArchiveService.ts`、`retainerProfileSync.ts` 的目录守卫/条件写档接入（因在外层 SQLite 事务中先写盘存在 DB/磁盘撕裂风险，及旧案 409 风险）；
- `contractReviewService.ts`、`routes/contractReview.ts`、`ContractReviewView.tsx`、`types.ts` 中依赖目录守卫的转正/条件写部分；`retainerService.ts`、`retainer342Service.ts`、`retainerDownload.ts`、`retainerEditRecovery.ts`、`wordEditor.ts`、`docxEdit.ts`、`templateRegistry.ts`、`documentAccess.ts`、`routes/system.ts`、`routes/templates.ts`、`0005_retainer_download_evidence.sql`；
- `criminalReviewService.ts` / `criminalReviewExporter.ts` / `CriminalReviewPanel.tsx`（强耦合 `syncFileCleanup`/`withVerifiedSyncDirectory`）；
- 模块 7 虚拟试填全套 `lending*` 代码/路由/UI/样例 Word/架构文档；
- 历史 `HANDOVER_v0.177.md` 改写、README/CHANGELOG/docs/handover 本地版本条目、`HANDOVER_v0.191.md` 原草稿、`系统性修改计划.md`、`scripts/b-side-cycle.sh`。

### 兼容性处理（明确记录）

- PR 版 `WordCopy.tsx` 依赖被拒的 `lendingRules.ts` 的 `checkRuleMark`，整文件回退；该文件不参与本次既有起草修复。
- PR 版 `contractReviewLlm.test.ts`、`profileCandidatePipeline.test.ts` 新增用例依赖被拒的 `contractReviewService.ts`/`templateRegistry.ts` 新行为，按保底回退为 main 版本（原有用例通过）；后续拆出对应 PR 时补回扩展用例。
- `profileSource.ts` 不修改 `templateRegistry.ts`，在只读路径自行合并本机/旧版留痕 JSON 并保留告警，不写库、不回填。

## 提交记录

- `8287719` v0.191 fix: 选择性合入模块6案件分析、OCR人工稿与时间线修复
- `e62087b` v0.191 fix: 选择性合入模块4合同审查技能与LLM审查修复
- `55f585a` v0.191 fix: 选择性合入模块5委托手续校验与模块7起草模板修复
- `aa574e2` v0.191 fix: 合入补修后的正式归档状态锁首批保护

## 新增/变更接口摘要

- 无新增数据库迁移、无新原生依赖、无新增 HTTP 路由。
- 行为变更：`PATCH /api/cases/:caseId/status` 对正式归档案件返回 409 `CASE_ARCHIVED_USE_REOPEN`；批量状态跳过正式归档；自动梳理/母文件夹标记不降级正式归档；`POST /api/lawyers` 不会再把非布尔 `isDefault` 强转；委托生成器校验更严格（案号、机构、费率区间、占位词等）；`POST /api/cases/:caseId/retainer/validate` 等维持 main 原契约（该路由本次未改）；`packages/shared` 新增 `retainerFacts.js` 导出；`routes/drafting.ts` 保留 `lawyerId` 与 `protectedLines` 校验。

## 验证记录（实际执行）

- `pnpm build`（main 合并后）：exit 0，5 包通过；首页资源 `assets/index-BLa_j3YP.js`。
- 服务端定向 24 文件：**250 / 250 pass**（含 `archiveStatusGuard`、`caseOcrService`、`caseProfileExtractor`、`profileCandidates`、`contractReviewLlm`、`contractReviewService`、`retainer342`、`retainerGeneration`、`drafting`、`draftingRoutes`、`templateCenter`、`folderTagAndIdentity`、`workbenchLauncher`、`nutstoreGuard`、`folderCollab`、`kinglexDisabled`）。
- 前端测试：**473 / 473 pass**。
- 全量服务端 `pnpm --filter @litigation/server test`：**1068 项中 1056 通过、12 失败**；12 项全为 `logRealCentralV2.test.ts` 因本机 embedded-postgres 缺 `libicudata.77.dylib`（SIGABRT）的环境问题，与本次合入无关。
- Python/技能：`contract-review-3.4.1` 147 通过（仅 Windows PowerShell 测试 1 error，`TMPDIR=/private/tmp` 环境）；`legal-fact-chronology` 17/17；`case-fact-reader` 17/17；`case-fact-workbench` 93 通过（10 errors 均为缺 `fastapi` 环境）；`build-evidence-bundle` 金额测试 exit 0，v19 交互在 `TMPDIR=/private/tmp` 通过；vendor 契约扩展 21/21；workbench mjs 2/2。
- 禁止文件/符号守卫：`AGENTS.md`、`docs/AI_WORK_DISCIPLINE.md` 与 `06c5d37` diff 为空；`caseDirectoryGuard`/`caseProfileWrite`/`syncFileCleanup`/`windowsProtectedFiles`/`case_directory_registration`/`lending-*`/`LendingTrial` 等 0 命中。
- 红线保持：SuperDoc `telemetry:{enabled:false}`、Kinglex 默认关闭 503、`dsh` 删除 `DEEPSEEK_BASE_URL`、右栏 `previewOnly:true`、合同审查归 `retainer`、PRO 4000 OCR 队列与协议。
- 本轮未执行 `git push --force`；未删除/改写原 PR 分支；未触碰真实案卷/主库/坚果云/外置硬盘/真实模型/OCR/金助理。

## 本机服务启动核对

- 本机没有外置硬盘 `/Volumes/external 4t`；按本机设置文件解析，`caseStorageRoot` 指向本机目录 `/Users/jujun/LitigationHarnessLocal`（含本机案件库与配置），不依赖外置盘。
- 已在主工作树通过 `启动工作台.command` 启动本地 3090 服务；`GET /api/health` 返回 `{"ok":true,"storageRoot":"/Users/jujun/LitigationHarnessLocal","engine":"dsh","model":"qwen3.8-flash"}`；首页 `GET /` 返回 200，加载 `assets/index-BLa_j3YP.js` 且静态资源 200；启动日志保存在本机私有日志目录，未输出一次性启动票据。

## 未测项与遗留风险

- 未触碰真实业务案卷的批量操作、真实坚果云双机同步、真实模型/OCR/金助理；已在本地实际案卷根上启动服务并完成健康检查，未执行会改写业务数据的页面人工验收。
- 未运行 GitHub Actions Linux CI；未做真实双机/坚果云/外置卷/Windows 实机/真实桌面人工目检。
- `contractReviewLlm.test.ts`、`profileCandidatePipeline.test.ts` 的 PR 新增扩展用例未纳入，待对应 `contractReviewService`/`templateRegistry` 解耦 PR 补回。
- `profileSource.ts` 为兼容 main 只读合并留痕 JSON 的实现覆盖面需后续复核（损坏/冲突留痕边界）。
- 风险项（目录守卫/旧案迁移、跨包 koffi/ACL/Python ctypes、DB-磁盘事务原子性、模块 7 虚拟试填合规确认、路径 NFC 一致性）仍待各自独立 PR 重构评审。
