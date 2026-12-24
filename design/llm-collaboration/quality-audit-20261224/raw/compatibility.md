# 兼容性与冲突审查（只读）

- 审查日期：2026-12-24
- 审查工作区：`/Users/zhou/Downloads/case fact/workbench-dev/integration`
- 当前提交：`bbaaff7`（`quality/skill-audit-20261224`，同时指向 `integration/case-fact-workbench`）
- A 侧只读仓库：`/Users/zhou/Downloads/ds workstation/lianyue workstation/lianyue-lawyer-workbench-git`（当前分支 `integration/b-side-on-v0.147`，HEAD `6b0dd99`；审查过程中未修改、重启、提交或推送）
- 审查范围：`design/llm-collaboration/case-fact-reader`、`design/llm-collaboration/case-fact-workbench`、依赖清单、Python 3.9／生产 Python 3.12 约定、真实工作台 A 侧只读接口与既有模块冲突、旧 `legal-fact-chronology` 边界、并行分支新增文件。
- 严重程度口径：高＝合并/上线前必须关闭或可能导致错误信任、双真源或接口不可用；中＝已证实的契约/环境偏差，需有明确适配或限制；低＝维护、隔离或复现风险。

## 结论摘要

| 编号 | 严重程度 | 结论 |
|---|---|---|
| F-01 | 高 | 真实工作台 A 侧只读数据契约与 B 侧 provider/材料/页面契约不兼容，且当前 `get_provider()` 硬编码合成 provider，真实 A 侧接入尚未实现。 |
| F-02 | 高 | 若 B 工作台与 A 侧工作台同源挂载，`/api/cases`、`/api/health` 同路径冲突，B 的 `/`、`/workbench`、`/static` 也落入 A 的 SPA/catch-all 范围；B 前端写请求还没有 A 侧 `localApiGuard` 要求的 `X-Litigation-Workbench: 1`。 |
| F-03 | 高 | 既有模块 6「事实梳理」与 B 工作台形成两套人物/事实/复核/导出流程和两套存储，无同步或互操作契约；下游不能把 B 输出当作 A 侧已封存事实成果。 |
| F-04 | 高 | 旧 `legal-fact-chronology` 在 A 侧为 v1.1.0/v1，在整合仓库为 v2.0.0-dev/v2；`case-fact-reader/runtime` 又携带一份同报 `2.0.0-dev`、但与整合仓库 41 个同名文件不同的 runtime。直接替换 A 侧技能会打断 `stage_runner.py review/finalize`。 |
| F-05 | 中 | B 的复核接受布尔确认、一步直接封存，导出不要求已封存；与 A 侧「清单+固定确认语+摘要绑定+复核/封存两步」及 UI SPEC 的人工复核/封存边界不一致。 |
| F-06 | 中 | 主机实际为 Python 3.9.6；`case-fact-workbench` 主代码可被 3.9 编译，但 `case-fact-reader/runtime/scripts/invalidate_affected.py` 在 3.9 导入即失败。生产 3.12 本机不可验证。 |
| F-07 | 中 | 配置环境变量存在静默失效/分裂：工作台 SQLite、处理 SQLite、Skill 脚本、模型网关的选择并非同一配置源，部分开关无任何消费者。 |
| F-08 | 低 | `tests/test_integration.py` 先导入 `app.main` 后设置临时数据库，导入阶段会执行模块级 `create_app()` 并初始化默认 `var/workbench.sqlite3`；`data/processing.sqlite3` 留在工作区且被 `.gitignore` 隐藏。 |
| F-09 | 低 | 依赖清单满足契约声明的版本区间，但缺少锁定/哈希；reader 的 OCR 依赖只有下界，注释中的实测版本不是约束，无法从仓库复现实测环境。 |

---

## F-01 [高] 真实 A 侧只读接口与 B 侧数据契约不兼容，真实 provider 未实现

### 问题
B 侧把工作台只读接入抽象为 `WorkbenchProvider`，但仓库内只有 `SyntheticWorkbenchProvider`，没有任何调用真实 A 侧 HTTP API 的 provider 实现。现有 A 侧只读接口的路径、字段命名、分页/搜索能力、材料与页面结构，均不能直接填入 B 的契约；需要显式映射层，而该层当前不存在。

### 证据
- B 侧 provider 只有合成实现：`design/llm-collaboration/case-fact-workbench/app/workbench/__init__.py:25-37` 的 `get_provider()` 无条件构造 `SyntheticWorkbenchProvider(fixtures_dir)`；全仓检索 `HttpWorkbenchProvider`、`3090`、`127.0.0.1`、`X-Litigation` 均无真实 A 侧实现（仅有测试/本地 OCR 的 localhost 常量）。
- 契约本身把真实工作台列为边界而非已联调：`design/llm-collaboration/WORKBENCH_MVP_CONTRACT.md:22` 写明「真实工作台 HTTP API……仅做适配边界，不宣称已联调」。
- 搜索接口形状不同：
  - A 侧 `GET /api/cases` 返回 `{ cases: ... }`，不带 `q/page/page_size` 分页参数：A-root `apps/server/src/routes/casesAndDashboard.ts:88-90`。
  - B 侧 `GET /api/cases` 返回 `{ items, page, page_size, total }` 且接受 `q/page/page_size`：`design/llm-collaboration/case-fact-workbench/app/api/cases.py:167-192`。
- 案件字段不同：
  - A 侧 `listCases()` 返回 `id,name,caseNumber,court,stage,ourPosition,businessCategory,attorney,workStatus,rootPath,fileCount,inboxCount,...`，没有 `parties/can_edit/scan_status/scanned_files/scanned_pages/ocr_pages`：A-root `apps/server/src/db.ts:506-525`；`CaseSummary` 字段定义见 A-root `packages/shared/src/types.ts:124-142`。
  - B 侧契约要求 `case_id,case_number,name,parties,can_edit,scan_status,scanned_files,scanned_pages,ocr_pages`：`design/llm-collaboration/WORKBENCH_MVP_CONTRACT.md:105-119`；`SyntheticWorkbenchProvider` 直接返回该扁平原形：`design/llm-collaboration/case-fact-workbench/app/workbench/synthetic.py:116-117`。
  - A 侧详情接口 `GET /api/cases/:caseId` 返回 `{profile, rootPath, documents}`，不是 B 的 `overview` 结构：A-root `apps/server/src/routes/casesAndDashboard.ts:219-227`；B 的 `overview` 返回 `{case,materials,needed,job,result}`：`design/llm-collaboration/case-fact-workbench/app/api/cases.py:195-206`。
- 材料字段和材料接口不同：
  - A 侧文档为 `id,caseId,folderPath,fileName,originalFileName,relPath,ext,mimeType,sizeBytes,sha256,pageCount,parseStatus,parseMethod,...`：A-root `packages/shared/src/types.ts:157-183`；`GET /api/cases/:caseId/documents` 返回 `{documents}`：A-root `apps/server/src/routes/system.ts:196-198`。
  - B 侧 Material 契约为 `material_id,case_id,name,file_version,content_digest,page_count,scan_status,ocr_status,ocr_version`：`design/llm-collaboration/WORKBENCH_MVP_CONTRACT.md:121-134`；没有 `file_version`（A 只有 `sha256/parseStatus/parseMethod` 等可替代信息），也没有独立的材料级 `scan_status/ocr_status/ocr_version` 字段。
  - B 侧要求 `GET /api/cases/{case_id}/materials` 返回 `{items}`：`design/llm-collaboration/case-fact-workbench/app/api/cases.py:209-212`；A 侧未注册该路径，只注册 `/api/cases/:caseId/documents` 与 `/api/cases/:caseId/files`（A-root `apps/server/src/routes/system.ts:124-130,196-198`）。
- 页面接口不同：
  - A 侧 `GET /api/documents/:docId/pages` 返回 `{document,pages}`，页字段为 `pageNumber,text,ocrCorrected,locatorType,...`：A-root `apps/server/src/routes/system.ts:212-224`、A-root `packages/shared/src/types.ts:148-155`。
  - B 侧要求 `GET /api/materials/{material_id}/pages/{page_no}` 返回扁平页对象 `{material_id,name,page_no,text,preview_url,source_version}`：`design/llm-collaboration/case-fact-workbench/app/api/cases.py:215-223`、`design/llm-collaboration/case-fact-workbench/app/workbench/synthetic.py:140-147`、契约 `design/llm-collaboration/WORKBENCH_MVP_CONTRACT.md:137`。
  - A 侧预览接口为整文件 `/api/documents/:docId/raw` 或 DOCX 专用预览：A-root `apps/server/src/routes/system.ts:315-343`；未发现按页返回图片的 `/api/materials/.../preview` 路由。B 的 `preview_url` 指向合成的按页 SVG 预览：`design/llm-collaboration/case-fact-workbench/app/workbench/synthetic.py:145`、`design/llm-collaboration/case-fact-workbench/app/api/cases.py:226-258`。
- A 侧列表响应还带绝对 `rootPath`（A-root `apps/server/src/db.ts:521`）；若直接把 A 响应透传给 B，会泄露 B 契约刻意不包含的本机绝对路径。B 契约 Case/Material/Page 白名单见 `design/llm-collaboration/WORKBENCH_MVP_CONTRACT.md:105-137`。

### 影响
当前 B 工作台只能在合成 fixture 上形成「工作台风格 MVP」，不能读取真实 A 侧案件；若直接把 A 响应塞入现有 provider，会在字段缺失、分页失效、页面预览错误和绝对路径泄露上同时出问题。由于两边都叫「案件事实整理」，容易被误认为已完成真实工作台联调。

### 建议方向
- 明确把本批交付标注为「合成工作台 MVP」，在接入真实 A 侧前不要宣称已完成工作台集成。
- 新增独立的只读 A 侧适配器（不要修改 A 侧现有路由）：显式映射 CaseSummary/CaseProfile → Case、CaseDocument → Material、DocumentPage → Page；对 `parties` 从 `ourParties/opponentParties/thirdParties` 映射，对 `can_edit` 从 A 侧权限/归档状态定义，对 `scan_status/ocr_status/ocr_version` 说明无法由 A 字段唯一推导时的降级值。
- 将 A 侧搜索改为在适配器中拉取全量后过滤分页，或让 A 侧提供只读查询参数；不要假设 A 侧 `/api/cases` 支持 `q/page`。
- 适配器只输出契约白名单字段，剥离 `rootPath/storageRoot`；补充真实 A 侧 HTTP 契约测试（至少覆盖搜索、概览、材料列表、页内容、预览失败/不可用情况）。

---

## F-02 [高] 同源挂载时路由、静态资源与写请求守卫冲突

### 问题
A 侧是 Fastify 单端口（默认 3090）并直接占用 `/api/cases`、`/api/health`、`/`，且非 API 未匹配路径的 catch-all 返回 A 的 `index.html`；B 侧是独立 FastAPI 应用，也在根路径注册同名接口、自己的 `/`、`/workbench`、`/static` SPA。若将两个应用挂到同一个 origin、反向代理或同一端口路由树下，会出现同方法同路径冲突；即使路由被前缀拆开，B 前端写操作也不满足 A 的本地 API 守卫要求。

### 证据
- A 侧路由：`GET /api/cases` 返回 `{cases}`：A-root `apps/server/src/routes/casesAndDashboard.ts:86-90`；B 侧同时注册 `GET /api/cases` 返回 `{items,page,page_size,total}`：`design/llm-collaboration/case-fact-workbench/app/api/cases.py:162-192`。同一 method+path、不同响应形态。
- A 侧 `GET /api/health` 返回 `{ok,storageRoot,engine,model}`：A-root `apps/server/src/routes/system.ts:77-82`；B 侧同路径返回 `{status:"ok"}`：`design/llm-collaboration/case-fact-workbench/app/api/cases.py:162-164`。A 前端/外部探针若检查 `ok` 会得到未定义。
- A 侧在 `/` 提供构建后的 SPA 并接管非 API 的未匹配路径：A-root `apps/server/src/index.ts:117-142,168`；B 侧也在 `/`、`/workbench` 返回自己的 `index.html`，并将 `/static` 挂载为本地静态目录：`design/llm-collaboration/case-fact-workbench/app/main.py:53-64`。
- A 侧写操作守卫拒绝缺少 `X-Litigation-Workbench: 1` 的非 GET/HEAD/OPTIONS 请求：A-root `apps/server/src/localApiGuard.ts:21-34`；A 前端统一发送该头（以及人工直连标识）：A-root `apps/web/src/api/client.ts:97-103`。B 前端 `apiFetch` 只发送 `Accept`/`Content-Type`：`design/llm-collaboration/case-fact-workbench/app/static/app.js:217-223`；B 的 `PUT /api/cases/{id}/needed`、`POST /api/cases/{id}/sync`、`POST /api/revisions/{id}/review` 均无该头（`design/llm-collaboration/case-fact-workbench/app/static/app.js:895-898,1541-1542,1847-1850`）。
- A 侧所有 API 还注册了跨站来源检查（`isWorkbenchOrigin`）：A-root `apps/server/src/localApiGuard.ts:21-28`；B 独立运行不经过该守卫，但同源合入后会立即命中。

### 影响
同源部署时，至少 `/api/cases` 与 `/api/health` 无法同时成立；`/` 只能指向一个 SPA；即使通过代理分前缀挂载，B 前端的不带守卫头写请求也会被 A 的 `localApiGuard` 以 403 拦截。若以独立端口启动 B，则不存在这些冲突，但 B 又读不到真实 A 数据（见 F-01）。

### 建议方向
- 优先保持 B 为独立端口/独立进程运行，或为 B 使用唯一前缀（如 `/case-facts/`）挂载并同时改写前端 API 基路径，避免与 A 的 `/api/cases`、`/api/health`、`/`、`/static` 重叠。
- 若计划合入 A 的同源路由树，必须先定义接口命名空间，并在 B 前端或代理层补齐 `X-Litigation-Workbench: 1`（写操作）及 A 侧来源校验；更彻底的做法是 B 只作为静态独立服务，通过显式 A 适配器读取数据。
- 增加「同端口/反向代理」路由冲突自动检查，至少断言 `/api/cases` 与 `/api/health` 的 schema 归属唯一。

---

## F-03 [高] 既有模块 6「事实梳理」与 B 工作台是两套独立流程、两套真源

### 问题
A 侧已经存在模块 6「事实梳理」，有独立的 HTTP API、页面页签、修订目录和复核/封存/导出合同；B 工作台又实现一套人物关系表/案情大事记、复核、封存和 Markdown 导出。两套流程的存储位置、数据结构、复核语义和导出约束均不同，工作台分支没有任何同步、导入或迁移桥。

### 证据
- A 侧已有事实梳理 API：`GET /api/cases/:caseId/fact-chronology`、`POST .../extract`、`.../:batchFolder/review`、`.../:batchFolder/finalize`、`.../:batchFolder/export`：A-root `apps/server/src/routes/caseAnalysis.ts:165-272`。
- A 侧已有事实梳理 UI 页签：A-root `skills/legal-fact-chronology/INTEGRATION.md:21`（「事实梳理」页签）；上游类型为 Q/P/F/R + `FactChronologyResponse {caseId,status,latestBatchFolder,batches}`：A-root `packages/shared/src/types.ts:1782-1828`。
- A 侧事实梳理真源目录为 `<CASE_STORAGE_ROOT>/.litigation_index/fact-chronology/<caseId>/`：A-root `apps/server/src/factChronologyService.ts:104-108`、A-root `skills/legal-fact-chronology/INTEGRATION.md:25`。
- B 侧另起一套表结构、API 和产物目录：`GET /api/cases/{case_id}/tables`、`POST /api/revisions/{revision_id}/review`、`GET /api/cases/{case_id}/export`：`design/llm-collaboration/case-fact-workbench/app/api/results.py:17-50`；处理数据库默认落在项目内 `data/processing.sqlite3`，产物落在同目录 `artifacts/`：`design/llm-collaboration/case-fact-workbench/app/processing/storage.py:154-177`、`design/llm-collaboration/case-fact-workbench/app/processing/service.py:335-338,1134-1139`。
- B 侧两表结构形状为 `people`/`events`（`design/llm-collaboration/case-fact-workbench/app/processing/service.py:284-321,2184-2206`），与 A 侧 `FactChronologyBatchView` 的 `persons/facts/excerpts/relations/chronology` 不是同一数据契约（A-root `packages/shared/src/types.ts:1782-1821`）。
- A 侧下游模块 7 的既定边界是只消费「已封存确认版 JSON」（摘要一致）：A-root `skills/legal-fact-chronology/INTEGRATION.md:33-37`；B 侧没有产生或消费该确认版 JSON 的代码，导出的是 `tables.py` 生成的 Markdown（`design/llm-collaboration/case-fact-workbench/app/processing/skill_runner.py:55-147`、`design/llm-collaboration/case-fact-workbench/app/api/results.py:37-50`）。

### 影响
若把 B 工作台作为新入口并入 A 侧，同一案件会出现两套「人物关系表/案情大事记」；在 B 中复核封存的结果不会出现在 A 的 `fact-chronology` API/UI 中，也不会被模块 7 读取；反过来 A 侧历史成果也不会被 B 复用。两边对「部分完成/待核/已封存」的定义也不一致，易导致律师误认成果已经过正式复核。

### 建议方向
- 在合并前明确唯一事实模块归属：本批 B 工作台只作为独立原型/沙盒（使用独立端口与独立数据目录），不要挂到 A 的「事实梳理」页签旁边伪装成同一模块。
- 如确需合入 A，先定义单一真源与适配契约：要么 B 的产物落回 A 侧事实梳理目录并由现有 review/finalize/export 管理，要么在 A 侧增加显式的导入/投影接口并声明 B 表为草稿；任何情况下都不应双写两套事实库。
- 为「同案同时存在 A 侧 fact-chronology 修订与 B 侧 revision」写互斥/提示规则，禁止下游把 B 未封存 Markdown 当成 A 的 confirmed JSON。

---

## F-04 [高] 旧 `legal-fact-chronology` 边界分裂，`case-fact-reader/runtime` 不能替换 A 侧技能

### 问题
仓库内存在三份带同名契约/相近技能名的实现：A 侧生产 vendored 技能为 v1.1.0/schema v1；整合仓库根 `legal-fact-chronology` 为 v2.0.0-dev/schema v2；`case-fact-reader/runtime` 也报告 `fact-chronology-2.0`/`2.0.0-dev`，但与整合仓库旧项目的 60 个同名文件中 41 个内容不同。技能名 `case-fact-reader` 与 `legal-fact-chronology` 不重名，但功能描述高度重叠，且若把 reader 的 runtime 复制进 A 的 `skills/legal-fact-chronology`，现有 A 侧 Python 调用契约会被打断。

### 证据
- A 侧生产技能固定为 v1：A-root `skills/legal-fact-chronology/core/fact_runtime.py:15-16` 为 `SCHEMA_PATH ... fact-chronology-v1.schema.json`、`SKILL_VERSION = "1.1.0"`；A-root `skills/legal-fact-chronology/core/case_runtime.py:568,589` 写入 `contract_version: fact-chronology-1.0`、`schema_version: fact-chronology-1.0`。
- A 侧服务硬编码技能目录为 `skills/legal-fact-chronology`：A-root `apps/server/src/factChronologyBridge.ts:7-8`，并由 `runLegalFactPython` 在该目录执行 `scripts/*.py`：A-root `apps/server/src/factChronologyBridge.ts:23-40`。
- 整合仓库根旧项目与 reader 内置 runtime 都把自己报为 v2：`legal-fact-chronology/core/case_runtime.py:24-25` 与 `design/llm-collaboration/case-fact-reader/runtime/core/case_runtime.py:24-25` 都是 `CONTRACT_VERSION = "fact-chronology-2.0"`、`SKILL_VERSION = "2.0.0-dev"`。
- 但两份 v2 内容不同：命令输出显示 `reader_runtime vs old_legal: common=60 same=19 diff=41`（完整列表含 `core/fact_runtime.py`、`core/semantic_runtime.py`、`scripts/stage_runner.py`、schema v2、全部 OCR 脚本及大量测试）；v2 schema 的 `$defs` 数量 reader 为 17、整合仓库根旧项目为 11（Python 读取两边 schema 的命令输出）。
- F-04 的具体不兼容例子：A 侧 `reviewFactChronology` 调用 `stage_runner.py review` 时只传 `--case-root/--batch/--revision/--reviewer/--confirmation/--notes`：A-root `apps/server/src/factChronologyReviewService.ts:188-194`；A 侧技能 `stage_runner.py review` 的 argparse 也只需要这些参数（A-root `skills/legal-fact-chronology/scripts/stage_runner.py:15-24`）。而 reader runtime 的 `stage_runner.py review` 把 `--block-results` 设为 `required=True`：`design/llm-collaboration/case-fact-reader/runtime/scripts/stage_runner.py:23-28`，且 `record_content_review` 对 `scope=batch` 强制校验逐块结果覆盖：`design/llm-collaboration/case-fact-reader/runtime/core/fact_runtime.py:82-115`。把 reader runtime 放入 A 侧技能路径会使 A 侧 review 调用直接 argparse 失败。
- A 侧 finalize 依赖 stdout 顶层 JSON 中的 `revision_id/status/digest`：A-root `apps/server/src/factChronologyReviewService.ts:288-297`；reader runtime 的 `stage_runner.py` 输出统一包了一层 `{"status":"success","data":result}`：`design/llm-collaboration/case-fact-reader/runtime/scripts/stage_runner.py:84`，会令 `parsed.revision_id` 为空并触发 A 侧「封存后回读不一致」错误路径。
- A 侧技能与整合仓库旧项目共有 26 个同名文件，仅 8 个哈希一致、18 个不同；reader runtime 与 A 侧技能共有 25 个同名文件，仅 8 个一致、17 个不同（哈希比较命令输出）。
- 技能名/描述层面：A-root `skills/legal-fact-chronology/SKILL.md:2-3` 与 `design/llm-collaboration/case-fact-reader/SKILL.md:2-3` 都以「中文案件材料整理人物和事实、人物表/人物关系表+案情大事记」为触发描述；A 侧技能发现清单把 `legal-fact-chronology` 列为可发现技能（A-root `docs/acceptance/2026-12-20/g08-skill-discovery-audit.md:34,37`）。
- 边界内已确认未改动旧项目与 reader：`git log --oneline 36a9918..HEAD -- design/llm-collaboration/case-fact-reader legal-fact-chronology` 输出为空；`git diff --name-status 36a9918..HEAD` 列出的变更只位于 `design/llm-collaboration/case-fact-workbench`。工作台三个功能分支的 `git diff --name-status 36a9918 <branch>` 也没有触碰这两个目录。

### 影响
- 直接覆盖/替换 A 侧 `skills/legal-fact-chronology` 会打断 A 侧 review/finalize 和 v1 schema/类型消费；不替换而只复制 reader 进仓库，则同时存在多个同版本号的 v2 副本，修 bug 时会产生分叉。
- `case-fact-reader` 与 `legal-fact-chronology` 若同时暴露给同一 Agent，两个技能的选择边界仅靠文字描述，存在选错技能或互相引用对方合同文件的风险；两者指向同一案件库时还有不同 schema/版本写同一目录的风险。
- B 工作台自身的 `WORKBENCH_MVP_CONTRACT.md:194-198` 只要求调用 `tables.py build/check`（简化 `sources/people/events` 契约），并不需要 reader 的 v2 runtime；因此把整个 runtime 一起带入产品部署属于额外风险面。

### 建议方向
- 保持 A 侧 `skills/legal-fact-chronology` 不动；不要把整合仓库根旧项目或 reader runtime 复制进该路径。若要升级 A 侧技能，单独做带 v1→v2 迁移、CLI 兼容和回滚的专项评审。
- 明确标注 `case-fact-reader/runtime` 的来源/冻结提交/版本，并决定它是否是整合仓库根 `legal-fact-chronology` 的只读快照；若必须保留两份，给它们不同的版本标识并增加一致性校验。
- 若 B MVP 只用到简化两表，考虑在产品包中不分发/不启用 reader 的完整 runtime（尤其 archive/merge/OCR 旧路径），避免与生产事实技能混淆；若保留 archive 流程，使用独立案库根目录，并禁止与 A 侧 `fact-chronology` 共用目录。
- 在 DSH/工作台技能白名单或说明中明确 `case-fact-reader` 的试用定位，避免同时暴露两个同职责技能造成路由选择冲突。

---

## F-05 [中] 复核、封存、导出契约与 A 侧旧模块/目标 UI SPEC 不一致

### 问题
B 侧复核接口只接收 `reviewer/confirmation`，其中 `confirmation=true` 即可，提交复核时立即把状态改为 `sealed`；导出接口也不检查 `sealed`，因此未复核的候选修订可以直接导出。这与 A 侧事实梳理的两步式要求（完整清单、固定确认语、当前修订摘要、独立 finalize、只导出已封存）以及 UI SPEC 的人工复核边界不一致。MVP 合同第 5 节确实把 review 描述为「记录复核人后定稿」并返回 `sealed`，因此这是与旧模块/目标 SPEC 的冲突，不是 B 内部测试失败。

### 证据
- B 侧 API 只取两个字段，没有 checklist、确认语文本或 expectedRevisionDigest：`design/llm-collaboration/case-fact-workbench/app/api/results.py:25-30`，前端提交 `body: { reviewer, confirmation }` 且 `confirmation` 为布尔值：`design/llm-collaboration/case-fact-workbench/app/static/app.js:1843-1850`。`review_revision` 接受 `True`/`1` 或任意非空字符串，然后直接把 `revisions.status='sealed'`、`sealed=1`：`design/llm-collaboration/case-fact-workbench/app/processing/service.py:2208-2250`。
- B 的导出 `get_export` 只按 case/revision 查找修订，不检查 `status == sealed` 或 `sealed` 字段：`design/llm-collaboration/case-fact-workbench/app/processing/service.py:2252-2267`；UI 的导出按钮仅在 `!hasRevision || state.exporting` 时禁用，复核前也存在可用候选导出：`design/llm-collaboration/case-fact-workbench/app/static/app.js:1777-1784`。
- B 的 MVP 合同描述与之对应的简化语义：`design/llm-collaboration/WORKBENCH_MVP_CONTRACT.md:174-179` 只要求 tables/review/export，review 返回 `sealed`。
- A 侧要求：
  - 8 项复核清单全部为 true、`confirmation` 必须等于固定完整确认语、必须带 `expectedRevisionDigest`：A-root `packages/shared/src/types.ts:1831-1853`、A-root `apps/server/src/factChronologyReviewService.ts:150-180`。
  - review 只写 `content_review.json`，不封存；finalize 独立校验 `confirm===true`、已复核且摘要一致：A-root `apps/server/src/factChronologyReviewService.ts:147-149,250-279`。
  - export 仅接受已封存且摘要匹配的 revision：A-root `skills/legal-fact-chronology/INTEGRATION.md:33-37`；A 侧 HTTP 导出路由见 A-root `apps/server/src/routes/caseAnalysis.ts:237-272`。
- 目标 UI SPEC 写明「人工复核是发布与封存的必要边界」：`design/llm-collaboration/WORKBENCH_UI_SPEC.md:22`；「复核完成后才可封存」：同文件 `:497`；「已封存」才描述为可查看/导出/新增批次：同文件 `:705`。

### 影响
若后续把 B 导出的 Markdown 交给下游或律师归档，没有机制区分「候选草稿」与「已复核封存」；A 侧模块 7 和外部使用方可能把 B 的未复核导出误认为已确认事实成果。复核清单/摘要绑定缺失也会使 B 无法与 A 侧已有复核记录、审计要求对齐。

### 建议方向
- 若保留 MVP 的合成演示，至少在 UI/API/导出文件头显著标注「候选草稿、未复核、不可作为确认版」，并在接口响应中区分 `draftExport` 与 `confirmedExport`。
- 合入 A 侧前对齐两阶段契约：review 记录 `checklist + reviewer + fixed confirmation + expectedRevisionDigest`，finalize 独立二次确认并绑定摘要；`get_export` 强制只允许 sealed 且摘要一致。
- 为导出增加契约测试：未复核、复核后来源变化、已封存、摘要不匹配四种状态分别断言，不允许 candidate 走 confirmed 导出语义。

---

## F-06 [中] Python 3.9/3.12 约定：工作台主代码通过 3.9 语法检查，但 reader runtime 有 3.9 导入失败

### 问题
契约约定当前主机 Python 3.9、生产可按现有 Skill 使用 Python 3.12（`WORKBENCH_MVP_CONTRACT.md:31`）；但 `case-fact-reader/runtime/scripts/invalidate_affected.py` 没有 `from __future__ import annotations` 却使用 PEP 604 联合类型注解。主机实际 Python 3.9.6 导入该脚本即失败。另一方面，reader 文档明确 runtime 环境使用 Python 3.12（`design/llm-collaboration/case-fact-reader/references/archive.md:10`），形成「主机 3.9 兼容约定」与「runtime 只保证 3.12」的口径分裂。

### 证据
- 主机解析器输出：`Python 3.9.6`；`command -v python3.9` 与 `command -v python3.12` 均无结果（3.9.6 由系统 `python3` 提供；无 3.12 解释器）。
- 71 个 Python 文件在 3.9.6 下 `compile()` 全部通过：命令输出 `python 3.9.6 files 71 syntax_failures 0`；`case-fact-workbench` 的 AST 扫描显示 `PEP604-in-annotation` 问题数为 0。
- `invalidate_affected.py`：`design/llm-collaboration/case-fact-reader/runtime/scripts/invalidate_affected.py:2` 无 future import，`:34-36` 为 `str | None`/`list[str] | None`，`:107` 为 `list[str] | None`；在 Python 3.9.6 用 `importlib` 加载命令输出：
  - `IMPORT FAIL: TypeError unsupported operand type(s) for |: 'type' and 'NoneType'`
- 主机 3.9.6 下可完成的只读检查：
  - `test_ui_static.py`（纯标准库、只读静态文件）在 3.9.6 下 8/8 通过：`Ran 8 tests in 0.007s OK`。
  - 仅运行纯标准库的 reader `tests/test_tables.py`：`Ran 10 tests in 0.006s OK`。
  - `python3 -B design/llm-collaboration/case-fact-reader/scripts/tables.py --help` 与 `scripts/archive.py --help` 均 exit 0。
  - runtime 核心模块 `core.case_runtime/core.fact_runtime/core.semantic_runtime/core.store/core.inventory/core.schema_engine` 在 3.9.6 下 `import` 均 OK；但 `invalidate_affected.py` 本身失败。
- `design/llm-collaboration/case-fact-reader/references/archive.md:10` 要求 runtime 使用 Python 3.12；与 `WORKBENCH_MVP_CONTRACT.md:31` 的「主机 Python 3.9」并行存在。

### 影响
- 主流程 `tables.py` 和 `archive.py --help` 在 3.9 可用，所以当前合成工作台 MVP 主路径未必触发该错误；但任何维护/验收脚本在主机 3.9 下调用 `invalidate_affected.py` 就会失败，且旧 `legal-fact-chronology/scripts/invalidate_affected.py:34-36,107` 有同样写法（不是 reader 独有的旧债）。
- 生产 3.12 未在实际环境运行过；如果 CI 只跑 3.9 或不跑 Python，3.10+ 类型写法、依赖 wheel 兼容性会在发布时暴露。

### 建议方向
- 在 `invalidate_affected.py` 增加 `from __future__ import annotations` 或改为 `Optional[str]/Optional[list[str]]`（同样检查旧副本），并增加 Python 3.9 下 `unittest discover` / import smoke。
- 明确两个运行时边界：工作台应用与 `case-fact-reader/scripts/tables.py` 保证 3.9+；完整 reader runtime/OCR 若要求 3.12，则在入口做版本检查与显式错误提示，不能留给 `TypeError`。
- 增加 Python 3.9 与 3.12 双版本 CI（至少语法、import、tables、archive、runtime CLI 帮助），并记录实际解释器路径/版本。

---

## F-07 [中] 配置环境变量与实际消费不一致，部分设置静默失效

### 问题
工作台的设置模块声明了多个数据库、Skill 根/脚本和模型网关环境变量，但处理服务使用另一套解析逻辑；结果是部分环境变量只影响 A 侧状态库、不影响处理库，部分只被 `settings` 读取但实际构造服务时被硬编码 fixture 覆盖。

### 证据
- 复现命令（不写文件）：
  - 环境设为 `WORKBENCH_DATABASE_PATH=/tmp/isolated/workbench.sqlite3`、`WORKBENCH_TABLES_SCRIPT=/tmp/custom/tables.py`（未设置 `WORKBENCH_DB_PATH`）。
  - 输出：
    - `settings.database_path = /tmp/isolated/workbench.sqlite3`
    - `settings.tables_script = /tmp/custom/tables.py`
    - `processing_db_path = /Users/zhou/Downloads/case fact/workbench-dev/integration/design/llm-collaboration/case-fact-workbench/data/processing.sqlite3`
    - `skill_runner.script_path = /Users/zhou/Downloads/case fact/workbench-dev/integration/design/llm-collaboration/case-fact-reader/scripts/tables.py`
- 原因位置：
  - `settings.py` 支持 `WORKBENCH_DB_PATH` / `WORKBENCH_DATABASE_PATH` / `CASE_FACT_WORKBENCH_DB`：`design/llm-collaboration/case-fact-workbench/app/settings.py:81-86`；支持 `WORKBENCH_SKILL_ROOT` / `CASE_FACT_SKILL_ROOT` / `WORKBENCH_TABLES_SCRIPT`：同文件 `:94-101`。
  - 处理库解析只识别 `CASE_FACT_PROCESSING_DB`、`CASE_FACT_WORKBENCH_DATA_DIR`/`WORKBENCH_DATA_DIR`、`WORKBENCH_DB_PATH`/`DATABASE_PATH`，不识别 `WORKBENCH_DATABASE_PATH` 与 `CASE_FACT_WORKBENCH_DB`，最后回退到项目内 `data/processing.sqlite3`：`design/llm-collaboration/case-fact-workbench/app/processing/storage.py:154-177`；`_resolve_settings_data_dir` 查找的 `DATA_DIR/WORKBENCH_DATA_DIR/...` 在当前 `settings.py` 并不存在（`design/llm-collaboration/case-fact-workbench/app/settings.py:13-19` 只定义 `DEFAULT_DATABASE_PATH` 等常量）。
  - `SkillRunner.resolve_tables_script()` 只识别 `CASE_FACT_TABLES_SCRIPT`，否则固定按 `parents[3]/case-fact-reader/scripts/tables.py`：`design/llm-collaboration/case-fact-workbench/app/processing/skill_runner.py:25-39`，完全不读 `settings.tables_script`；`ProcessingService` 构造时也无参调用 `SkillRunner()`：`design/llm-collaboration/case-fact-workbench/app/processing/service.py:335-342`。
  - `settings.py:118-120` 读取 `WORKBENCH_MODEL_GATEWAY/WORKBENCH_MODEL_BASE_URL/WORKBENCH_MODEL_NAME`，但 `ProcessingService` 默认硬编码 `self.gateway = gateway or FixtureModelGateway()`：`design/llm-collaboration/case-fact-workbench/app/processing/service.py:335-342`；全仓检索 `model_gateway`/`model_base_url`/`model_name` 仅在 `settings.py` 出现，`HttpModelGateway` 也没有默认接线。
  - `runtime_dir` 定义于 `settings.py`，检索未发现消费者。

### 影响
测试或部署方若按 `settings.py` 暴露的变量做隔离（如设置 `WORKBENCH_DATABASE_PATH`、`WORKBENCH_TABLES_SCRIPT`），实际处理仍可能写入仓库内 `data/processing.sqlite3`、调用默认脚本并使用 `FixtureModelGateway` 返回合成数据；这会造成「以为切到真实模型/独立库，实际仍走演示数据」的严重误判，也违反 `WORKBENCH_MVP_CONTRACT.md:198-200` 对模型边界应可配置的预期。

### 建议方向
- 统一配置入口：`ProcessingService` 与 `SkillRunner` 读取同一 `Settings` 对象（或统一环境解析函数），让 DB、Skill 脚本、runtime 目录和模型网关的来源唯一。
- 对不支持的模型网关（例如 `WORKBENCH_MODEL_GATEWAY=http` 但未接线）在启动/首次生成时显式 fail-closed 报错，不要静默退回 fixture；把 `HttpModelGateway` 接线或删除误导性配置。
- 增加环境隔离测试：分别设置上述每个变量，断言实际 DB/脚本/网关对象路径一致，且默认路径不落在仓库目录。

---

## F-08 [低] 测试/导入副作用与仓库内 SQLite 残留

### 问题
`app.main` 在模块顶层执行 `create_app()`，后者立即 `init_db()`；`tests/test_integration.py` 在 `setUp` 设置临时 `WORKBENCH_DB_PATH` 之前就导入 `create_app`，因此仅导入测试模块就会初始化默认项目内 `var/workbench.sqlite3`。此外 `design/llm-collaboration/case-fact-workbench/data/processing.sqlite3` 已存在于工作区且被 `.gitignore` 隐藏，默认处理库路径正指向这里。

### 证据
- `design/llm-collaboration/case-fact-workbench/app/main.py:39-41`：`create_app()` 调用 `init_db()`；`:69`：模块级 `app = create_app()`。
- `design/llm-collaboration/case-fact-workbench/tests/test_integration.py:7-13` 在模块导入区 `from app.main import create_app`；临时环境变量在 `:17-23` 的 `setUp` 才设置；与之对照，`test_cases.py:15-21` 把 `WORKBENCH_DB_PATH` 设置在 import `app.main` 之前，两套测试的导入顺序不一致。
- 当前工作区：`git status --short --ignored design/llm-collaboration/case-fact-workbench` 输出 `!! design/llm-collaboration/case-fact-workbench/data/`；`ls -la` 显示 `data/processing.sqlite3` 为 114688 字节；只读 SQLite 查询表 `jobs/units/revisions/model_tasks/snapshots` 各 0 行，schema 已建（7 张表）。
- `design/llm-collaboration/case-fact-workbench/app/settings.py:15` 默认数据库为项目内 `var/workbench.sqlite3`；`storage.py:176-177` 默认处理库为项目内 `data/processing.sqlite3`；契约 `WORKBENCH_MVP_CONTRACT.md:226` 要求提交前删除运行产生的 SQLite、日志、缓存。
- `.gitignore:28` 的 `*.sqlite3` 使 `data/processing.sqlite3` 不被 git 跟踪（已验证非提交文件），但这不阻止本地测试/服务读取它。

### 影响
测试不一定真正隔离到临时目录；模块导入即写默认项目目录会在 CI/本地留下未声明的运行时文件。默认服务运行时会复用之前残留的 `data/processing.sqlite3`，虽然当前表为空，但一旦有人运行过合成流程，后续验收可能读到前一次数据而误判幂等/复现结果。

### 建议方向
- 去掉模块级 `app = create_app()` 的初始化副作用，改由 ASGI 工厂/启动命令显式创建；或在测试中把导入移到环境变量设置之后并加断言确认未创建默认文件。
- 把默认 SQLite 路径移到用户本机数据目录或强制显式 `WORKBENCH_DB_PATH`/`CASE_FACT_PROCESSING_DB`；清理工作区 `data/processing.sqlite3` 并确保测试清理覆盖它。
- 增加测试断言：导入模块不产生文件；测试结束后默认路径无 SQLite。

---

## F-09 [低] 依赖清单：声明兼容但未锁定，生产环境不可复现

### 问题
B 工作台 `pyproject.toml` 的 Python/依赖范围与 `WORKBENCH_MVP_CONTRACT.md:31-32` 一致，没有发现版本区间直接冲突；但清单缺少锁文件或哈希固定，reader 的 OCR 依赖部分仅写下界，且注释中的实测版本并未作为约束写入清单。本机也没有安装这些包，无法验证实际解析出的传递依赖。

### 证据
- `design/llm-collaboration/case-fact-workbench/pyproject.toml:9-14`：`requires-python = ">=3.9"`；依赖为 `fastapi>=0.115,<0.116`、`uvicorn>=0.32,<0.35`、`httpx>=0.27,<0.29`，与 `design/llm-collaboration/WORKBENCH_MVP_CONTRACT.md:31-32` 完全一致。
- `design/llm-collaboration/case-fact-reader/runtime/requirements.txt:1-5` 注释称「2026-12-19 已在干净 Windows venv 验证：pypdf 6.21.4、PyYAML 6.0.5、openpyxl 3.1.5」，但实际约束是 `pypdf>=6.0,<7`、`PyYAML>=6.0,<7`、`openpyxl>=3.1,<4`，不是精确版本。
- `design/llm-collaboration/case-fact-reader/runtime/scripts/ocr/requirements.txt:4-6`：`httpx>=0.27`、`pypdfium2>=4.30`、`Pillow>=10.3`，均无上界；顶层 `design/llm-collaboration/case-fact-reader/requirements.txt:1-2` 用 `-r` 包含两份清单。
- 当前主机 `python3 -c` 查询 `fastapi/uvicorn/httpx/starlette/pydantic/pypdf/PyYAML/openpyxl/pypdfium2/Pillow` 全部输出 `MISSING PackageNotFoundError`；`pip` 为 Python 3.9 的 21.2.4，且未执行任何安装操作。
- 两类清单一同安装时，`httpx` 会落在 `>=0.27,<0.29` 交集内（当前没有直接上下界矛盾）；但单独安装 reader 或未来升级时没有上界保护；仓库没有 `requirements.lock`/`uv.lock`/`poetry.lock`/哈希清单（目录清单可见）。

### 影响
无法从仓库精确重建声称「已实测」的 Python 环境；生产 3.12 或未来重装时可能解析到与 3.9 实测不同的传递版本。由于当前环境未安装依赖，`case-fact-workbench` 全套测试与真实 HTTP 服务无法在本机复测，任何「全绿」声明不能由本次只读审查确认。

### 建议方向
- 为 workbench 与 reader 分别提供锁定清单（或至少精确上限/约束文件 + 哈希），记录 Python 3.9 与 3.12 两套解析结果。
- 在 CI 中分别运行 Python 3.9 与 3.12 的安装/测试矩阵；不要把注释中的历史实测版本当作可复现证据。
- 在合并验收时记录实际 `pip freeze` 输出和解释器路径，避免仅凭范围声明判断兼容。

---

## 已验证（只读检查与命令结果）

1. **A 侧仓库只读状态**：执行 `git -C <A-root> status --short --branch` 输出 `## integration/b-side-on-v0.147...origin/main [ahead 96, behind 125]`，无工作树改动；未执行写入、重启、提交、推送。A 侧依赖为 Node/Fastify：A-root `package.json:8,12`、`apps/server/package.json:26`，B 侧为 Python/FastAPI：`design/llm-collaboration/case-fact-workbench/pyproject.toml:9-14`、`app/main.py:7-9`。
2. **并行分支新增文件无交叉**：
   - `git show --name-status --format='%H %P %s' 7ced98f`（`feature/workbench-adapter`）：14 个文件均属契约 A 侧清单（`WORKBENCH_MVP_CONTRACT.md:39-56`）。
   - `git show --name-status --format='%H %P %s' 99a4c87`（`feature/workbench-processing`）：9 个文件均属 B 侧清单（同契约 `:60-69`）。
   - `git show --name-status --format='%H %P %s' 3faeb34`（`feature/workbench-ui`）：4 个文件均属 C 侧清单（同契约 `:73-80`）。
   - 三组 `git diff --name-only 36a9918 <branch>` 的两两交集命令输出为空；三支都是 `36a9918` 的单父提交，合并为无重叠新增文件。集成分支后续的 `933d8dc`/`3ce6d75`/`9d1c9ec`/`c267411`/`bbaaff7` 属主线提交，会跨 A/B/C 文件修改，但不是并行分支提交冲突（已验证历史，未评估归属流程）。
3. **旧项目/reader 未被工作台分支改动**：`git log --oneline 36a9918..HEAD -- design/llm-collaboration/case-fact-reader legal-fact-chronology` 输出为空；`git diff --name-status 36a9918..HEAD` 只列出 `case-fact-workbench` 下文件；`git show --stat 36a9918` 显示 baseline 引入 reader/契约，其后的工作台提交未改 reader。
4. **旧技能与 A 侧版本核对（哈希命令）**：`reader_runtime vs old_legal: common=60 same=19 diff=41`；`reader_runtime vs A_skill: common=25 same=8 diff=17`；`old_legal vs A_skill: common=26 same=8 diff=18`；三份文件的版本常量分别为 A `1.1.0`/`fact-chronology-1.0`（A-root `.../fact_runtime.py:15-16`、`.../case_runtime.py:568,589`），整合仓库旧项目与 reader runtime 均 `2.0.0-dev`/`fact-chronology-2.0`（`legal-fact-chronology/core/case_runtime.py:24-25`、`design/llm-collaboration/case-fact-reader/runtime/core/case_runtime.py:24-25`）。
5. **Python 3.9 基础验证**：主机 `python3 --version` 为 `Python 3.9.6`；对 reader + workbench 全部 71 个 `.py` 做内存 `compile()` 无语法失败；workbench 源码 AST 未发现 PEP 604 联合类型注解；`tests/test_tables.py` 10/10 通过、`tests/test_ui_static.py` 8/8 通过；`tables.py --help`、`archive.py --help`、`stage_runner.py --help`、`case_manager.py --help` 均 exit 0（使用 `PYTHONDONTWRITEBYTECODE=1 python3 -B`，未产生 `__pycache__`）；reader runtime 的六个 core 模块在 3.9.6 下可导入。未运行依赖 fastapi/httpx 的 `test_cases.py`/`test_processing.py`/`test_integration.py`（见未验证）。
6. **依赖声明静态核对**：`design/llm-collaboration/case-fact-workbench/pyproject.toml:9-14` 与契约 `design/llm-collaboration/WORKBENCH_MVP_CONTRACT.md:31-32` 逐项一致（fastapi/uvicorn/httpx 区间、`requires-python>=3.9`）；未发现同一环境内声明的直接区间冲突（reader 的 `httpx>=0.27` 与 workbench `<0.29` 有交集）。
7. **工作区数据文件核对**：`git ls-files design/llm-collaboration/case-fact-workbench | sort` 不含 `data/processing.sqlite3`；`git check-ignore -v design/llm-collaboration/case-fact-workbench/data/processing.sqlite3` 输出 `.gitignore:28:*.sqlite3`；只读查询该库 7 张表存在，`jobs/units/revisions/model_tasks/snapshots` 均 0 行。当前工作区无 `var/` 目录（`ls -la design/.../case-fact-workbench/var` 显示不存在）。
8. **B 合成契约静态一致性**：`SyntheticWorkbenchProvider` 的 Case/Material/Page 字段与 `WORKBENCH_MVP_CONTRACT.md:105-137` 对齐（`synthetic.py:30-55,106-147`）；搜索返回 `{items,page,page_size,total}` 与 `api/cases.py:167-192` 对齐；`APP` 路由可选加载处理模块在 `main.py:49-51`，与分支合并后的测试结构一致（但未执行测试，见未验证）。

## 未验证（本机无法或本范围未执行）

1. **workbench 全套测试与实时 HTTP/浏览器验收未执行**：当前 Python 3.9 环境缺 `fastapi`、`uvicorn`、`httpx`、`starlette`、`pydantic` 等包（上文 `PackageNotFoundError` 命令输出），因此无法运行 `python3 -m unittest discover -s tests -v` 的完整套件、`TestClient` 流程、Uvicorn 服务和前端交互；已运行的只有纯标准库 `test_ui_static.py` 8/8 与 reader `test_tables.py` 10/10。没有声称依赖 FastAPI 的测试通过。契约要求的 `fastapi.testclient` 流程（`WORKBENCH_MVP_CONTRACT.md:30,33,223-229`）仍是未验证项。
2. **生产 Python 3.12 未运行验证**：`command -v python3.12` 无结果，且未安装依赖；无法确认 3.12 下依赖 wheel、运行时行为或 `case-fact-reader` OCR/运行时的实际兼容性。
3. **真实 A 侧接口未联调**：遵守只读/不启动约束，未启动 A 侧 3090 服务、未发送 HTTP 请求、未读取真实案卷或 `CASE_STORAGE_ROOT` 数据；F-01/F-02/F-03 的结论来自静态代码/路由/类型契约，不包含真实响应抽样。
4. **真实模型/OCR 未验证**：全仓仅实例化 `FixtureModelGateway`；`HttpModelGateway` 只有配置骨架（`gateway.py:141-201`），未进行网络调用；未调用 PRO 4000/MinerU 或任何外部模型，未验证真实 OCR、模型输出、页面预览。
5. **完整 reader runtime 测试套件未执行**：缺少 `pypdf`/`PyYAML`/`openpyxl`（命令输出均 `MISSING`），仅运行了无第三方依赖的 `tests/test_tables.py`；未执行 `runtime/tests`（含 `test_workflow.py`、`test_ocr.py`、`test_transaction.py` 等），因此不能据旧项目历史测试推断当前 reader runtime 全绿。
6. **打包安装路径未验证**：未执行 `pip install`/build/wheel（只读审查，且本机缺依赖）；`pyproject.toml:16-17` 只声明 `packages.find include app*`，未声明 `static`/`fixtures` 包数据，从源码树之外安装后的静态资源和 fixture 可用性尚未验证。
