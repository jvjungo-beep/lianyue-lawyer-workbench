# HANDOVER v0.140（2026-12-18）— B 侧 v0.139 计划落地：模块 6 事实梳理、模块 4 合同审查、模块 5 模板留痕迁 SQLite 与 B1 收尾

> **性质**：功能发布。v0.139 仅形成计划/评估文档；本轮按计划交付可运行代码、迁移、API、最小 UI、测试与交接。无真实案卷、API Key、数据库或运行产物入库。
> **基线**：`main @ 7cc585a`（v0.139，origin/main 同步 + 2 个本地文档提交）；本轮功能提交 **`9d800c5`**（分支 `feat/b-side-v0.140`，已 fast-forward 合并入 `main`）；本文档/版本记录提交打 annotated tag `v0.140`。

## 一、背景与范围

用户要求把 v0.139 计划的本轮产出落实为真实交付，而非继续停留在计划：

- B1 收尾验收（真实模型冒烟 + macOS 构建/测试门禁）；
- 模块 6：`legal-fact-chronology` 入库 → PRO 4000 强制 OCR 入口/质量路由 → OCR 适配服务 → 抽取 worker → 最小 API/UI；
- 模块 4：D-D3 真实修订痕迹（`w:ins`/`w:del` + 批注）；D-D4 `temp_projects` 与二次确认转正；
- 模块 5：`0002` 模板留痕迁本机 SQLite；
- 同步交接、README、CHANGELOG、AGENTS 版本记录。

**未改变的红线**：OCR 全部复用工作台 PRO 4000（不新增供应商/不接 PaddleOCR）；预览/登记/重解析保持零 OCR/视觉外呼；临时项目不写 `cases`；转正不自动建案；金助理仍默认停用；共享层仅最小增量。

## 二、本轮完成内容

### 2.1 B1-1 真实模型冒烟（通过）

新增可重复脚本 `scripts/b1-real-profile-smoke.ts`（运行时只从环境变量读密钥，不打印/不写仓库；使用临时 `CASE_STORAGE_ROOT` 与合成 `.md` 材料）：

- 真实律所外网模型（`law-firm-extranet / qwen3.8-flash`）从合成判决书节选抽取，得到 **2 条候选**（`caseNumber`、`court`），无自动直写；
- 候选列表 → 驳回（rejected）→ 恢复（pending）通过；
- PATCH 手填 `court` 后登记 `fieldManualEdits`；不带 `overwriteManual` 采纳返回 **409 `PROFILE_FIELD_MANUALLY_EDITED`**，且概况值保持手填值（零写入）；
- 显式 `overwriteManual:true` 采纳成功（共享视图状态为 `confirmed`，与落库 `accepted` 同义）；
- 再次手填并写入持久化值，`app.close()` 后用同一临时存储重新 `createApp()`：概况手填值、`fieldManualEdits.court` 与已采纳候选均保留。
- 报告仅写入系统临时目录，不包含密钥；本次报告 `ok=true`。临时存储已清理。

### 2.2 B1-2 macOS 门禁（通过）

- 复现并修复 macOS 无 Poppler/PyMuPDF 时 `renderPdfFirstPagesToPngs(..., limit=2)` 仅返回首页：`docParser.ts` 的 sips 兜底改为用 pdf-lib 按页拆单页 PDF 后再调系统 `sips`，按 `maxVisionPages` 返回逐页 PNG；无渲染器时仍明确报错。
- 依赖用本机 pnpm store/网络重新安装到 macOS 链接；构建必须使用带可加载原生签名的官方 Node（随 DSH 的 Node 受 hardened runtime 限制，无法加载未同签名的 Rollup `.node`；这是本机运行环境问题，未改仓库依赖）。
- 服务端全量测试中 12 项此前只会 Windows 走通的委托生成测试，在将 `PYTHON_BIN` 指向 DSH bundled Python 3.12.14（含 `python-docx`、`pypdf`、`lxml`）后通过；2 项 PDF 渲染测试随上述 fallback 通过。

### 2.3 模块 6：事实梳理接入

**（1）技能入库** `skills/legal-fact-chronology/`

- 仅保留运行所需的 `SKILL.md`、`references/`、`schemas/`、`core/`、`scripts/`（**不含** `scripts/ocr/` PaddleOCR 子流程与任何 `__pycache__`/`.pyc`）及 `tests/test_workflow.py`；
- 新增 `INTEGRATION.md`（入口/路径/数据边界/候选口径）与 `VENDORED.md`（来源、删除项、许可待确认）；`SKILL.md`/`references/ocr-workflow.md` 改为工作台 PRO 4000 强制 OCR 口径；
- skill 自带测试在本仓库路径、bundled Python 下 **15 pass / 3 skip**（2 个 PaddleOCR 用例 + 1 个可选 PyYAML 材料清单用例显式 skip）。

**（2）OCR 质量路由与强制入口**

- 新增 `apps/server/src/ocrQuality.ts`（无网络纯函数）：
  - 无文字层、平均每页 `<45` 非空白字符、替换/控制字符 → `ocr_required`；
  - `202以年【月7E` 这类“可打印字符很多但日期碎裂/异常符号/括号不配对/文本形态不足” → `ocr_required` 或 `ocr_recommended`；
  - 仅所有信号均零且字符充足才 `native_usable`；规则无法确定默认 `forceOcr=true`。输出原因与 metrics，并 `buildAnchoredOcrText()` 生成 `<!-- ===== PDF页序 Pn ===== -->`。
- `documentAccess.ts` 新增 `parseDocumentForFactExtraction()` 与独立 `factExtraction` 策略：`allowOcr=true, allowVision=false, forceMineru=true`；仅走 `docParser.parseDocumentFile → parsePdfWithMineru()`。`preview/register/reparsePreview` 策略与零外呼不变，`ocr` 历史策略未改。

**（3）适配服务** `apps/server/src/factChronologyService.ts`

- 每次提炼：校验已登记 PDF → 校验原 SHA → **强制 PRO 4000 OCR** → 校验 `parseMethod=mineru_ocr`/页数/页锚点完整 → 在本机私有目录创建独立 skill 批次（复制原件）→ `stage_runner prepare` → `import-text` 写入 OCR 有效文本与原始 OCR → 校验原件 SHA 未变 → worker 抽取 → `validate_facts.py` → 成功才 `render` 生成候选报告与 `chronology.json`。
- 目录固定为 `<CASE_STORAGE_ROOT>/.litigation_index/fact-chronology/<caseId>/`（经 `assertSafeLocalSqliteRoot`）；批次名 `输入案件事实-YYYYMMDD[-NN]`，每份原件/每次提炼独立；原 PDF 只读。
- OCR 密钥缺失、隐私模式、超时、网关失败、页数/锚点不符均明确抛错，不写伪成功；未完成 OCR 或校验失败不 render。
- **不自动 `review` / `finalize`**：候选修订不写 `output/current*`，不生成 `content_review.json`；对外 `reviewStatus='pending_lawyer'`、`confirmedExportAvailable=false`。
- 私有 `workbench-meta.json` 记录 OCR 方法/页数/锚点数/来源摘要/worker 校验；GET 不暴露任何内部绝对路径或密钥。

**（4）抽取 worker** `apps/server/src/factChronologyWorker.ts`

- 仅用现有 `modelProvider.ts` 的 chat provider（无新 provider）；把 blocks 分块发送，模型只返回局部 key，worker 统一分配 Q/P/F/R 编号并闭合引用。
- 关键约束落实：Q `literal_text` 必须逐字（去空白后）命中 B 块，否则不登记并连带不登记引用它的事实；`statement_made` 必须保留陈述归属（缺少时加“材料记载：”归属前缀）；不按昵称/相似度合并人物（跨块也不合并）；不确定身份保留 `candidate` + `pending`；合同/书证只作 `content_recorded` 候选；关系模型标 `confirmed` 也一律降为 `candidate`；所有 Q/F `reading_status/verification_status=text_read`，不伪造 `original_checked`。
- 每个 B 块覆盖账闭合：有事实 `extracted`，无有效事实按模型合法处置（`source_only/duplicate/out_of_scope/unreadable`）且理由不空，否则 `source_only` 保底；不伪报 extracted。
- `validate_facts.py` 错误（最多前 20 条）/解析失败反馈给模型重试，默认 2 轮（最大 4）；仍失败返回 `failed` 并保留候选供排查，不 render/不标完成；模型不可用/隐私模式/显式禁用返回 `blocked`，零外呼、零事实、不标完成。

**（5）API 与 UI**

- `GET /api/cases/:caseId/fact-chronology`：返回 `status/latestBatchFolder/batches[]`；每批含 `chronology.events`、`persons`、`facts`、`excerpts`、覆盖账计数、validation errors/warnings/counts、OCR 方法/页数/锚点与来源摘要，不返回路径/密钥；`reviewStatus` 固定 `pending_lawyer`。
- `POST /api/cases/:caseId/fact-chronology/extract`（`{documentId}`）：成功返回候选；`blocked` 503、校验失败 422、格式/权限 4xx、OCR 失败 5xx，均带明确 code/error。
- 案件工作区新增「事实梳理」页签（`FactChronologyPanel.tsx`）：选择已登记 PDF、运行 PRO 4000 OCR 提炼、批次切换、显示 partial/ready/blocked/failed 与待核原因、人物候选（candidate 标记）、事件时间轴投影、来源定位（页/块/Q 编号/逐字原文）、`text_read` 与 `original_checked` 标签、固定“待律师复核/未确认，不可导出已确认事实”。

### 2.4 模块 4：合同审查（D-D3 真修订痕迹 + D-D4 临时项目转正）

**（1）迁移** `apps/server/migrations/0004_contract_review.sql`

- 新增 `temp_projects`（临时工作容器，不写 `cases`）与 `contract_reviews`（关联 `temp_project_id`，转正后写 `case_id`）及索引；`0003` 仍预留给事实投影（本轮不建 `case_facts`，事实仍以 skill 修订目录为真源）。

**（2）服务** `apps/server/src/modules/contractReview/contractReviewService.ts`

- 提交审查：校验角色/模式（仅 `full-fix`/`partial`，拒绝 `risk-only`）/DOCX/大小 → 在 `<CASE_STORAGE_ROOT>/.litigation_index/temp-projects/<tempProjectId>/original/` 写入原件（`wx`）→ 本地执行 `skills/contract-review-3.4.1/scripts/risk_engine.py --file … --role … --mode … --format json --out … --emit-docx` → 校验原件 SHA 前后不变、输出路径未逃出临时项目、回读标记 `readback_verified`；
- **D-D3 硬门禁**：解包修订版断言 `word/document.xml` 同时存在 `<w:ins>`、`<w:del>` 且 `word/comments.xml` 存在 `<w:comment>`，并验证清洁版 DOCX 合法；任一不满足返回 **422 `CONTRACT_REDLINE_MISSING`**，记录失败原因，绝不把清洁版/意见表当成功交付。成功记录风险摘要、applied/appended/skipped、原件/修订/清洁版 SHA 和路径；
- **D-D4**：提交审查只创建临时项目（`status=active`，`contract_reviews.case_id=NULL`），不自动建案。转正必须 `confirm===true`，二选一：
  - `link_case`：校验已有 `caseId`，不新建 `cases`；
  - `new_retainer`：仅在律师明确选择并确认后调用标准 `createNewCase`（`businessCategory='retainer'`，案由/阶段=常年法律顾问，不归 `non_litigation`），备注记明来源临时项目；
  - 两种方式均把原件 + 成功审查的修订版/清洁版/底稿复制到案件 `05_办案工作底稿/04_合同审查/<tempProjectId>/`，更新临时项目为 `converted`、回写 `converted_case_id/name/mode/artifacts/at`，并把审查记录 `case_id` 关联到新案件；原件/产物在临时项目仍保留；重复转正同一目标幂等，换目标 409；复制遇已有不同内容 409 不覆盖。

**（3）路由** `routes/contractReview.ts`

- `GET /api/contract-reviews?caseId=&tempProjectId=`
- `POST /api/contract-reviews`（multipart：`file` + `role/mode/contractType?/tempProjectName?/clientName?`；返回 `{review}`）
- `GET /api/contract-reviews/:id`（`{review,tempProject}`）
- `GET /api/contract-reviews/:id/download?kind=redline|clean|report`（仅按 ID+kind 从已登记路径读取，设置 `Content-Disposition` UTF-8 文件名、`nosniff`、原产物 SHA 头）
- `GET /api/temp-projects`、`GET /api/temp-projects/:id`
- `POST /api/temp-projects/:id/convert`（`confirm:true` 必须；返回 `{tempProject,caseId,caseName,mode,alreadyConverted,artifacts}`）
- 所有非 GET 走既有的同源 + `X-Litigation-Workbench` 守卫；DTO 不暴露内部绝对路径/密钥。

**（4）前端最小 UI**

- `TopBar` 新增「合同审查」独立主板块入口；`ContractReviewView.tsx`：上传 `.docx` + 立场/模式/可选类型/临时项目名/客户名 → 调用本地技能 → 明确记录失败横幅或成功结果（风险摘要/未执行项/真实修订提示）→ 下载带修订痕迹 DOCX/清洁版/审查底稿。
- 历史记录与临时项目列表：显示 `未转正=临时项目` / `已转正`；成功且未转正时显示「转正（二次确认）…」；`TempProjectConvertModal` 必须先选「关联已有案件」或「新建/归入常年顾问容器」，明确按钮「确认转正并随案带入文件」后才请求，绝不自动调用；成功后刷新列表、关联案件并通知。

### 2.5 模块 5：模板留痕迁 SQLite

- 新增 `apps/server/migrations/0002_template_governance.sql`：`template_generation_records`（id/case_id/registry_version/三份快照 JSON/batch_dir_rel_path/created_at）与按案件、时间索引；
- `templateRegistry.ts`：`writeTemplateGenerationRecord` 新写入**仅进 SQLite**，不再创建 JSON；`listTemplateGenerationRecords` 先幂等扫描旧 `.litigation_index/template-generations/*.json` 回填（`INSERT OR IGNORE`，同 id 不覆盖、不删除/不改写旧文件；损坏 JSON 不阻断其余；SQLite 临时不可用时回退只读旧 JSON），响应字段与既有 GET 兼容；
- `importLegacyTemplateGenerationRecords()` 导出供显式核查；旧 `retainerService` 调用点字段不变。
- 既有迁移测试的 pending/applied 期望更新为当前实际序列 `['0001','0002','0004']`。

## 三、修改文件清单

**新增（主要）**

- 服务端：`apps/server/migrations/0002_template_governance.sql`、`0004_contract_review.sql`；`factChronologyBridge.ts`、`factChronologyService.ts`、`factChronologyWorker.ts`、`ocrQuality.ts`；`modules/contractReview/contractReviewService.ts`。
- 测试：`apps/server/src/tests/ocrQuality.test.ts`、`factChronologyService.test.ts`、`contractReviewService.test.ts`、`templateGovernanceSqlite.test.ts`。
- 前端：`apps/web/src/api/factChronology.ts`、`apps/web/src/components/FactChronologyPanel.tsx`、`ContractReviewView.tsx`。
- 技能：`skills/legal-fact-chronology/` 整个目录（含 `INTEGRATION.md`、`VENDORED.md`；详见该目录）。
- 可重复冒烟脚本：`scripts/b1-real-profile-smoke.ts`、`scripts/mod6-real-fact-smoke.ts`。
- 文档：本文档。

**修改**

- 服务端：`docParser.ts`（macOS 多页 sips fallback）、`documentAccess.ts`（factExtraction 策略/强制 helper）、`templateRegistry.ts`、`routes/caseAnalysis.ts`、`routes/contractReview.ts`、`modules/contractReview/index.ts`、`tests/dbMigrationsAndManualEdits.test.ts`。
- 前端：`App.tsx`（合同审查主视图 + 事实梳理页签挂载）、`api.ts`（聚合新 API）、`api/contractReview.ts`、`api/factChronology.ts`、`caseWorkspace.ts` 与测试、`components/TopBar.tsx`。
- 共享类型：`packages/shared/src/types.ts`（末尾新增模块 6 修订/人物/事实/事件/视图类型与模块 4 合同审查/临时项目/转正类型；不删改既有字段）。

**未改**：`apps/server/src/index.ts` 路由注册、`db.ts` 既有表结构、`packages/shared` 既有类型、`retainerService.ts` 调用契约、`mineruClient.ts` OCR 协议/队列、`SuperDocEditor.tsx`、金助理冻结状态；未新增 npm 依赖。

## 四、新增/变更接口与数据边界

- 新路由/接口见 2.3(5)、2.4(3)；新服务导出见对应文件及 `INTEGRATION.md`。
- 新表：`template_generation_records`、`temp_projects`、`contract_reviews`；均在单机私有 SQLite（本机 `CASE_STORAGE_ROOT`），不写坚果云；均有幂等 `CREATE TABLE/INDEX IF NOT EXISTS`，迁移引擎 checksum/事务/`VACUUM INTO` 备份逻辑未变。
- 事实底稿真源仍是 skill JSON/JSONL 修订目录；`chronology.json` 为确定性候选投影；本轮不建 `case_facts`、不写事实入 SQLite。
- 模块 4 原件/审查产物存于本机 `.litigation_index/temp-projects`，转正时复制到案件根内目录；临时项目与审查记录关系以 SQLite 登记，`cases` 仅在明确转正新建容器时新增一行。
- 所有新 DTO 均不返回内部绝对路径或任何密钥。

## 五、验证与实际结果

| 项目 | 实际结果 |
| :--- | :--- |
| 四包构建 `pnpm build` | **exit 0**（shared / legal-mcp / server / web；Web `dist/assets/index-Oeq7peDi.js`、`index-Bz_YK_iN.css`） |
| 服务端全量（macOS） | **599 tests / 599 pass / 0 fail / 0 skipped**（较 v0.138 的 584 增加 15 项：OCR 质量 5、事实服务 2、合同审查 5、模板 SQLite 3；原有 2 项 PDF 渲染测试通过） |
| Web 全量 | **117 / 117 pass** |
| Legal MCP | **4 / 4 pass** |
| Python 委托生成器 | **140 tests OK** + 执行计算 Node **1/1 pass**（用 bundled Python 作 `python3`） |
| vendored skill | **15 pass / 3 skipped**（跳过均为已注明的 PaddleOCR 移除/可选 PyYAML） |
| B1-1 真实模型冒烟 | **通过**：2 候选、驳回/恢复、409 零写入、显式覆盖、重启后 `fieldManualEdits` 与已采纳候选保留；报告 `ok=true`，临时库已清理 |
| 模块 6 真实模型冒烟（合成页文本，OCR 传输注入） | **通过**：产出 **5 条事实 / 8 条 Q / 4 个人物 / 5 个事件**，覆盖账 2/2，`validate_facts.py` **0 errors**、2 warnings（2 个人物待核）、`partial`；事实全部 `text_read`；`verify` 视图 `pending_lawyer`、`confirmedExportAvailable=false`；聊天类事实保持 `statement_made` 并保留陈述人 |
| 模块 6 自动测试 | 注入 OCR/模型验证：强制 `forceMineru=true/allowVision=false`；页锚点/材料摘要/覆盖账；校验错误反馈重试；不自动 seal/review；无 `case_facts`/无新 cases；blocked 零外呼、无事实/无事件 |
| 模块 4 自动测试（本机真实调用 skill） | **5/5 pass**：合成合同输出真实 `w:ins`/`w:del`/comments 并开启修订设置；清洁版无 comments 且有修订痕迹；原件 SHA 不变；未修复场景 422 `CONTRACT_REDLINE_MISSING` 且记录 failed；D-D4 缺 confirm 400、不建案；关联不增 cases；新常法容器仅确认后新增 1 个且 `businessCategory=retainer`；产物齐全、记录随案、幂等重试与冲突 409 |
| 模块 5 自动测试 | **3/3 pass**：0002 建表幂等；旧 JSON 回填无损、旧文件未改；新写入只进 SQLite；损坏旧 JSON 不阻断；完整 `templateGovernance` 原测试随全量通过 |
| B1-2 macOS | 官方 Node 24.22.3 + bundled Python 3.12.14 + 本机重装依赖；构建/测试全绿；多页 PDF 渲染测试由 1 页变 2 页通过 |
| 3090 本机服务 | 从新构建以默认本机存储启动（当前 `~/LitigationHarnessData`，`cases=0`，未触碰真实案卷）；`/api/health` → `{"ok":true,"engine":"dsh","model":"qwen3.8-flash"}`；`GET /` 引用的 `index-Oeq7peDi.js`/`index-Bz_YK_iN.css` 与本机构建一致；现场 `GET /api/contract-reviews`、`/api/temp-projects` 返回空列表 200（新路由已生效） |

**未测/未完成（必须如实披露）**

- **未在本轮重跑“37 页真实案件 PDF → PRO 4000 → worker”全量端到端**：原真实 PDF 不在仓库/本轮临时库，本轮不把真实案卷带入测试/文档。已用注入 OCR 合成页验证适配/worker/门禁与视图；真实模型冒烟验证 worker；`forceMineru=true` 由单测断言，**真实 PRO 4000 网络传输未在本轮的新模块 6 冒烟中调用**。该验收需律师用真实案卷在隔离环境补跑并人工复核，不能以本交接宣称完成。
- **合同修订 DOCX 未在 Microsoft Word/WPS 中逐项做界面级接受/拒绝验收**：已在本机 macOS 实际运行 skill 并解包断言 w:ins/w:del/批注/设置、`readback_verified=true`，测试夹具为合成合同；真实复杂合同（表格/域/文本框/既有修订）的律师人工验收未做。
- **新 UI 未做浏览器截图级手工验收**：四包构建、Web 117 项测试、类型检查与 3090 现场 API/首页资源已验证；事实/合同页的视觉与交互（尤其转正弹窗）仍建议在浏览器走查；桌面端范围，不涉手机竖屏。
- `skills/legal-fact-chronology` 原 zip 未发现独立许可证文本，**对外再分发/商业发布前需确认许可**；本轮仅按用户要求内部入库。
- D-D6、P0-5 仍待律师给样板/确认，模块 7 与模块 5 补模板未动；“刑事阅卷 pause”、绿色包重建、`dist-portable` 清理、历史 tag 补打等仍待明确授权。
- 未创建 GitHub Release（仅按规则推送 main 分支与 tag）。

## 六、遗留与下一步

1. 律师在隔离/临时库用脱敏真实案卷完成模块 6 真 PRO 4000 + 真实模型端到端验收，重点核读日期/金额/主体/聊天陈述归属，并确认 `partial` 警告可接受。
2. 律师用真实合同在 Word/WPS 打开修订版/清洁版，确认可逐项接受或拒绝修订、批注可见、清洁版无批注；如有复杂结构 skipped，按技能报告人工处理。
3. 浏览器走查合同审查板块转正弹窗（关联/新常法、二次确认、幂等）与事实梳理页签。
4. 后续如决定事实确认与 `case_facts` 投影，先设计 `0003` 与律师确认流程，不建立双真源并行写。
5. 许可确认后再决定是否保留/再分发 vendored skill；D-D6/P0-5 材料到位后再做模块 7 垂直 MVP 与模块 5 补模板。

## 七、提交与入口

- 代码/测试/技能：`9d800c5`（`v0.140 feat: B端模块6事实梳理/模块4合同审查/模块5留痕迁SQLite与B1验收`）；
- 本文档与版本记录：本轮 docs 提交；annotated tag `v0.140` 已创建于本地。
- **推送状态（2026-12-18 本轮实测）**：执行 `git push origin main --tags` 失败，返回 `fatal: could not read Username for 'https://github.com': Device not configured`；本机 osxkeychain 未保存可用 GitHub 凭据，未配置 SSH key，且无可用代理。**本地提交与本地 tag 保留，远端 main 仍为 `688e352`，不得表述为已推送/已同步**；具备 GitHub 凭据后执行 `git push origin main --tags` 即可 fast-forward 推送 4 个本地提交与 `v0.140`。
- 入口：[交接总索引](README.md) · [v0.139 计划](../../architecture/B_NEXT_WORK_PLAN_v0.139.md) · [模块 6 接入说明](../../../skills/legal-fact-chronology/INTEGRATION.md) · [B1 真实冒烟脚本](../../../scripts/b1-real-profile-smoke.ts) · [模块 6 真实冒烟脚本](../../../scripts/mod6-real-fact-smoke.ts) · [v0.139 交接](HANDOVER_v0.139.md)
