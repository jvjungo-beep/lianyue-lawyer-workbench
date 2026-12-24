# 案件事实整理模块｜最小闭环并行施工契约

基线：`WORKBENCH_UI_SPEC.md` 0.4。A 侧指工作台本体，B 侧指本模块。本批只建设 B 侧，A 侧通过适配器接入。

## 1. 本批交付边界

实现一个可运行的 B 侧 Web 模块：

```text
搜索合成工作台案件
→ 查看已扫描案卷
→ 勾选需办
→ 自动建立唯一内部整理上下文和案卷快照
→ 后台队列渐进执行
→ 模型网关生成两表输入
→ 调用真实 case-fact-reader/scripts/tables.py build + check
→ 展示候选人物关系表和案情大事记
→ 原件页及出处回查
→ 批次复核、定稿、Markdown 导出
```

首版限制：单案件一个活动快照、最多一个待复核批次、可暂停／继续／取消需办／失败重试、每案模型任务上限。使用合成工作台和确定性模型替身完成端到端验收。真实工作台 HTTP API、真实模型服务及完整 v2 语义运行时仅做适配边界，不宣称已联调。

## 2. 技术与目录

新应用：`design/llm-collaboration/case-fact-workbench/`。

- Python 包：`app/`。
- Web：FastAPI；SQLite 持久化；原生 HTML/CSS/JavaScript。
- 测试：Python `unittest`，不得依赖 Node。
- 当前主机 Python 3.9，代码须兼容 Python 3.9；生产可按现有 Skill 使用 Python 3.12。
- 依赖：`fastapi>=0.115,<0.116`、`uvicorn>=0.32,<0.35`、`httpx>=0.27,<0.29`。
- 测试使用 `fastapi.testclient.TestClient`。
- 真实 Skill 路径：`design/llm-collaboration/case-fact-reader/scripts/tables.py`。
- 不读取 `validation/` 真实案卷，不发送真实材料到外部模型，不读取凭据文件。

## 3. 分支与文件所有权

### A. `feature/workbench-adapter`

负责案件搜索、只读案卷适配、需办状态、内部绑定、应用骨架。

可写：

- `case-fact-workbench/pyproject.toml`
- `case-fact-workbench/app/__init__.py`
- `case-fact-workbench/app/main.py`
- `case-fact-workbench/app/settings.py`
- `case-fact-workbench/app/db.py`
- `case-fact-workbench/app/schemas.py`
- `case-fact-workbench/app/case_state.py`
- `case-fact-workbench/app/workbench/**`
- `case-fact-workbench/app/api/__init__.py`
- `case-fact-workbench/app/api/cases.py`
- `case-fact-workbench/fixtures/**`
- `case-fact-workbench/tests/test_cases.py`

不得写 processing 或 static 文件。

### B. `feature/workbench-processing`

负责快照、队列、检查点、模型网关、Skill 调用、候选两表、复核与导出。

可写：

- `case-fact-workbench/app/processing/**`
- `case-fact-workbench/app/api/jobs.py`
- `case-fact-workbench/app/api/results.py`
- `case-fact-workbench/tests/test_processing.py`

不得写 adapter 所有文件或 static。可以读取本契约规定的 adapter 接口；分支内 adapter 尚不存在时，测试用本地 fake，集成时替换。

### C. `feature/workbench-ui`

负责工作台风格交互页面。

可写：

- `case-fact-workbench/app/static/**`
- `case-fact-workbench/tests/test_ui_static.py`

不得写其他 Python 文件。使用本契约 API；通过 `tests/test_ui_static.py` 检查关键交互与本地资源引用，不引入 Node 或前端依赖。

## 4. Adapter 公共接口

`app.workbench` 提供：

```python
def get_provider() -> WorkbenchProvider:
    ...
```

`WorkbenchProvider` 支持：

```python
search_cases(query: str, page: int, page_size: int) -> dict
get_case(case_id: str) -> dict
list_materials(case_id: str) -> list[dict]
read_material_text(material_id: str, page_no: int | None = None) -> str
get_page(material_id: str, page_no: int) -> dict
```

生产代码保持 Python 3.9 兼容，类型联合使用 `Optional[int]`。

Case 字段：

```json
{
  "case_id": "WB-K17",
  "case_number": "（2025）合测001号",
  "name": "青禾设备与明川商贸交付记录",
  "parties": ["青禾设备", "明川商贸"],
  "can_edit": true,
  "scan_status": "completed",
  "scanned_files": 2,
  "scanned_pages": 4,
  "ocr_pages": 4
}
```

Material 字段：

```json
{
  "material_id": "WB-K17-M001",
  "case_id": "WB-K17",
  "name": "订单与送货记录.txt",
  "file_version": "v1",
  "content_digest": "sha256...",
  "page_count": 2,
  "scan_status": "completed",
  "ocr_status": "available",
  "ocr_version": "fixture-v1"
}
```

`get_page` 返回 `material_id、name、page_no、text、preview_url、source_version`。Fixture 可用本地合成文本和 SVG 页占位，必须明显标注“合成测试页”。

`app.case_state` 提供 `get_case_state()`，方法：

```python
get_or_create_binding(case_id: str, display_name: str) -> dict
get_needed(case_id: str) -> dict
set_needed(case_id: str, needed: bool, expected_version: int, actor: str, ensure_binding: bool = False, display_name: str | None = None) -> dict
set_needed_and_binding(case_id: str, needed: bool, expected_version: int, actor: str, display_name: str | None = None) -> dict
mark_applied(case_id: str, version: int) -> bool
record_apply_error(case_id: str, version: int, message: str) -> bool
list_pending_reconciles() -> list[dict]
```

需办记录含 `needed、state_version、effective_state、marked_by、marked_at`，以及 D06 轻量应用进度 `applied_version、apply_error、apply_pending`。`applied_version < state_version` 或 `apply_error` 非空表示期望需办尚未成功应用到 processing（`apply_pending=true`）。唯一绑定以 SQLite 约束保证。

- `set_needed` 保持原四参调用兼容；`set_needed_and_binding`（或 `ensure_binding=true`）在同一适配层 `BEGIN IMMEDIATE` 事务内推进 `state_version` 并在 `needed=true` 时创建/复用唯一绑定；绑定写入失败时需办状态、版本与绑定一并回滚，用原 `expected_version` 可重试成功。`needed=false` 不创建绑定。
- 新版本提交保留旧 `applied_version` 并清空旧 `apply_error`，使“期望状态已保存但尚未应用到 processing”成为可查询、可重放的持久事实；不新增 outbox/命令表，不跨库 ATTACH/合库。
- `mark_applied(case_id, version)` 仅当当前 `state_version == version` 时条件推进 `applied_version=version` 并清空 `apply_error`；旧版本延迟应用或对账不得覆盖更新后的需办状态。`record_apply_error` 仅记录当前同版本的失败，不推进 `applied_version`。
- `list_pending_reconciles()` 返回 `applied_version < state_version` 或 `apply_error` 非空的待对账记录，供 processing 服务启动扫描。

## 5. HTTP API 契约

### 案件与案卷（A）

- `GET /api/health` → `{status:"ok"}`
- `GET /api/cases?q=&page=1&page_size=20`
  → `{items:[Case 加 needed/processing_status/result_status],page,page_size,total}`
- `GET /api/cases/{case_id}/overview`
  → `{case,materials,needed,job,result}`
- `GET /api/cases/{case_id}/materials`
  → `{items:[Material]}`
- `GET /api/materials/{material_id}/pages/{page_no}`
  → `get_page` 字段。
- `PUT /api/cases/{case_id}/needed`，body `{needed:boolean,expected_version:integer}`
  → 成功 `{needed,job}`。需办与唯一绑定在适配层同事务提交；提交后同步尝试 processing 对账（`reconcile_case`），不再单独调用 `get_or_create_binding`。同版本冲突仍返回 `409 detail.code="state_version_conflict"`（带 `current`）。
  - 若 processing 对账失败（建快照/任务、取消失败等），**不回滚或伪装需办未保存**，返回 `200` 且保留 `{needed（已含 applied_version/apply_error/apply_pending）, job}`，并增加 `processing_synced: false` 与 `warning`（如“需办状态已保存，后台任务同步待重试”）；需办期望状态已提交，客户端应按响应刷新到最新 `state_version`。对账成功响应保持 `{needed,job}`，其中 `needed` 可读取 `applied_version/apply_pending`。
  - 幂等 `reconcile_case(case_id, expected_version=None)`：读取最新需办与版本；`needed=true` 确保绑定并 `start_for_case`（沿用 D01/D03 状态机与摘要去重，不重复建绑定/快照/同摘要任务，不重复推进 `state_version`）；`needed=false` 调 `cancel_for_case`；应用前后重读版本，发现版本已变化则丢弃旧版本标记并按最新值重放，旧 `needed=true` 的延迟对账不得在更新后的 `needed=false` 后重新启动任务。异常记录 `apply_error`、保留待同步且不推进 `applied_version`。
  - 启动对账：`ProcessingService` 启动恢复后扫描 `list_pending_reconciles()` 并逐案对账（崩溃窗口最小闭环）；请求对账由 `PUT /needed` 同步触发。不引入完整 saga/outbox/调度器、SQLite ATTACH/合库或 `request_id` 幂等缓存。
  - 需办已开启但尚未成功同步时，overview/搜索返回的 `needed.apply_pending=true`、`apply_error` 与 `processing_status="sync_pending"`，不得在无任务且无待同步标记的情况下显示为普通“监控中”。`needed=false` 取消待同步时同样以 `apply_pending` 标识待重试，直到任务实际暂停。
- `POST /api/cases/{case_id}/sync`
  → `{snapshot,job,pending_snapshot}`，无变化返回当前状态，不造空批次。需办开启是同步及模型处理的前置条件；`needed=false`（含已取消需办）时返回 `409`，`detail.code="needed_disabled"`（提示“请先勾选需办后再同步变更”），不创建或取代快照、任务、单元、模型任务与修订，不调用模型，也不把旧的 `paused/needed_cancelled` 任务改为 `superseded`。手动同步不构成绕过需办的独立运行授权。
- **显示状态口径**：界面展示的运行/同步状态以实时 `job.state` / `processing_status` 为准；`needed.effective_state` 仅为勾选需办时的快照，不作为实时任务状态来源。
- **暂停期间同步排队（D13）**：`snapshot`/`job` 始终表示当前活动快照及其任务，新增向后兼容字段 `pending_snapshot`（无待处理时为 `null`；有则为 `{snapshot_id,material_snapshot_id,state:"pending",entries,manifest_digest,workbench_change_cursor,...}`）。为兼容只透传 `snapshot`/`job` 的调用层，存在 pending 时 `snapshot.pending_snapshot` 亦携带同一对象；前端优先读取顶层字段并兼容嵌套字段。
  - 活动快照任务处于可恢复暂停（`paused/paused_by_user` 或 `paused/model_task_limit`，`cancel_requested=0`）且材料摘要与活动快照不同：在 `snapshots` 表持久化**单案唯一一条** `active=0,state='pending'` 记录（含最新 manifest/摘要/change_cursor/meta/binding；不新建 job、不建 units、不调用模型），重复同步同摘要幂等返回同一 pending，摘要再次变化原地更新，材料回到与活动快照摘要相同则清理 pending 且不造空批次；响应仍返回旧活动快照/任务及 `pending_snapshot`，前端提示“已记录变更并排队，将在当前批次结束后处理（快照 SNAP-xxx）”，不得误报“已同步案卷变更，快照 <旧快照>”。
  - 提升仅在当前批次明确释放且 `needed=true`（D01 门禁）时于同一写事务执行：旧活动快照已关闭（completed）或重新开启需办取消旧 `needed_cancelled` 快照/任务后，将 pending 改为 `state='fixed',active=1` 并复用既有建单元逻辑创建新 job/units（有完成材料为 `queued`，否则 `waiting_material`），维持同案唯一 `active=1` 快照。`resume` 不立即提升，先按旧快照完成原批次；`partial_failed` 不并行提升，保留 pending 待重试/处置完成（retry 完成）后再提升；`needed=false` 绝不提升；`cancel_for_case` 只暂停活动任务，pending 无 job/unit 不受影响且不调用模型。pending 完全落库，服务重启后保留并可被同步、完成释放点或重新开启需办继续提升。
  - 重新开启需办：存在 pending 且材料摘要等于 pending/最新材料时，按 D03 将旧 `needed_cancelled` 快照/任务标 `superseded` 并提升 pending 或当前最新快照为新任务；材料再次变化则先更新 pending 为最新再提升或新建，绝不恢复旧任务处理变化后的材料；无 pending 且摘要未变才恢复原 `needed_cancelled` 任务。
  - `waiting_material + snapshot_id IS NULL` 暂停去重：同步查找同案 `snapshot_id IS NULL AND state IN ('waiting_material','paused')` 的最新任务；若为 `paused` 且已有完成材料，则创建活动快照/units 并绑定同一 job，保留其 `state='paused'`、`pause_reason` 与 `cancel_requested`（不强制 `queued`、不新建第二个 JOB），重复同步返回同一 paused job；材料仍为空/仅扫描中时不建空快照；材料完成后再同步绑定，`resume` 后由该 job 处理新快照。
  - 运行中/排队中活动任务的同步行为保持既有契约：不扩充当前运行快照输入、不新建第二任务；`_latest_snapshot_row` 排除 pending 行以维持所有权判定仍指向当前活动/已关闭快照。若已存在 pending 且当前材料摘要与其不同（含 `retry_job` 后旧批次重新 `queued/running`），在同一事务内原地更新该唯一 pending（复用原 `snapshot_id`、不扩充活动快照/job 的 units、不新建 job/units、不调用模型、不改变 retry/发布门禁）；无 pending 时不新建 pending；材料回到活动快照摘要时沿用清理 pending 语义。

### 后台与结果（B）

- `GET /api/jobs/{job_id}`
  → `{job,units}`，job 至少含 `job_id、case_id、snapshot_id、state、current_stage、current_unit、counters、last_progress_at、error_summary`。job 还应返回 `pause_reason`（`paused_by_user`/`model_task_limit`/`needed_cancelled`/`superseded`/空值）和 `last_checkpoint`（最近成功检查点摘要：`unit_id、kind、material_id、state、finished_at、revision_id` 及产物摘要；无整页文本；无则 `null`）。服务可额外提供同一判定函数派生的 `resumable/resume_blocked_reason` 与 `retryable/retry_blocked_reason` 供前端展示；前端支持这些字段，但仍以服务端门禁为准，不得把按钮禁用当作唯一校验。
- `POST /api/jobs/{job_id}/pause`
- `POST /api/jobs/{job_id}/resume`
- `POST /api/jobs/{job_id}/retry`

任务操作路由统一契约：任务不存在返回 `404`；业务状态/需办/快照归属冲突统一返回 `409`，body 为 `{"detail":{"code":"...","message":"..."}}`，不得把冲突落成 `500`，也不得以 `200` 空操作伪装拒绝（`completed` 且无 failed/skipped 的 `retry` 兼容返回 `200` 原状态除外）。稳定错误码至少包括：`needed_disabled`（启动/恢复/重试迁移时 `needed=false`）、`job_not_resumable`（不可恢复暂停原因、未知/不一致状态或终态调用 resume）、`job_not_retryable`（状态不允许 retry，含每单元模型尝试次数耗尽）、`model_task_limit`（每案唯一模型任务上限已用尽且普通 resume/retry 被拒绝）、`snapshot_not_active`（快照缺失/非最新/不满足活动或 closed 条件/存在其它活动快照）、`job_not_current`（不是该快照最新任务）、`snapshot_conflict`（快照唯一活动索引/并发更新竞态兜底）。

`resume` 语义：`paused` 仅当 `needed=true`、暂停原因可恢复（`paused_by_user`/`model_task_limit`）且任务仍为当前活动快照的最新任务时返回 `200`，复用同一任务与快照、置 `queued`、清 `pause_reason/cancel_requested` 并刷新阶段；不得重置已完成单元或重复执行。`needed=false` 返回 `409 needed_disabled`；`needed_cancelled`、`superseded`、未知原因或 `cancel_requested` 与原因不一致返回 `409 job_not_resumable`；快照已非活动/被更新快照替代/任务非最新返回 `409 snapshot_not_active` 或 `job_not_current`，以上拒绝均零副作用。活动态 `queued/running/waiting_material` 的重复 `resume` 幂等返回 `200` 不改状态；`completed/partial_failed` 等终态返回 `409 job_not_resumable`。`start_for_case()` 内部仅在重新开启需办后，对材料未变、快照仍活动且为当前任务的 `needed_cancelled` 任务执行显式恢复；绝不自动恢复 `superseded`，也不把公开 resume 当作内部旁路。`paused/model_task_limit` 时：若每案唯一模型任务已用数仍达到/超过当前上限，普通 `resume` 返回 `409 model_task_limit`（带 `used/limit` 与恢复条件，零状态变更、不调用模型、不重置配额）；只有显式提高每案模型任务上限（配置 `WORKBENCH_MAX_MODEL_TASKS_PER_CASE` 并重建服务）后，`resume` 才置 `queued` 并在领取新模型单元前重新按稳定任务身份检查上限。

`retry` 语义：无 failed/skipped 单元时，`completed` 保持 `200` 原状态无操作兼容，其余状态返回 `409 job_not_retryable`；但 `paused/model_task_limit` 且配额仍耗尽时返回 `409 model_task_limit`（带用量/恢复条件、零副作用）。含 failed/skipped 时仅 `partial_failed` 可重试，且须 `needed=true`、目标快照为该案最新快照且为 `closed/active=0`、该案不存在其它活动快照、任务为该快照最新任务且无 running 单元，且不存在已达每单元尝试上限的失败模型单元；否则分别返回 `409 needed_disabled/job_not_retryable/snapshot_not_active/job_not_current`。成功时在同一写事务内将原快照重新置为 `state='fixed', active=1, closed_at=NULL`，复用同一 `snapshot_id/job_id`，仅重置 failed/skipped 及失效 build 单元并置 `queued`；重试期间 `sync_case` 看到活动快照不得再建第二快照/任务，完成后由同一刷新逻辑再次置 `closed/active=0`，不新建快照/任务，不触碰 `sealed` 修订。唯一索引/并发冲突回滚并返回 `409 snapshot_conflict`。

检查点发布语义：每个工作单元完成后原子提交单元结果、检查点及必要产物。只有任务仍属于当前活动快照（同案最新快照、`active=1,state='fixed'`、当前任务且 `pause_reason!='superseded'`）时，才把带 revision 的结果写入 `revisions` 为 `candidate` 并只降级旧 `candidate`（不触碰 `sealed`）；`paused_by_user`、`model_task_limit`、`needed_cancelled` 或 `needed=false` 本身不抑制活动快照检查点发布。快照已 `superseded`/非活动或任务已非当前时，单元/检查点审计产物仍原子提交，但不得写候选修订或降级当前有效候选；该判定必须在同一 `BEGIN IMMEDIATE` 事务内用最新行完成。

- `GET /api/cases/{case_id}/tables?revision=latest`
  → `{revision_id,status,people,events,notes}`。people 含 `name,role,actions,sources`；events 含 `time,title,detail,sources`。source 含 `material_id,name,page_no,quote,preview_url`。候选与历史修订仍可按 `revision_id` 读取，不受复核/导出门禁影响。
- `POST /api/revisions/{revision_id}/review`，body `{reviewer,confirmation,actor?}`
  → 记录真实复核人后定稿，返回 `{revision_id,status,sealed}`。前置条件与 409：
  - 修订不存在返回 `404`；`reviewer` 为空或 `confirmation` 非明确真值返回 `400`；
  - 案件 `can_edit=false` 返回 `403`（`detail={code:"case_read_only",message}`）；
  - 仅 `status='candidate'` 且 `sealed=0` 的修订可封存；已封存（含同/不同复核人重复提交）返回 `409 detail.code="revision_already_sealed"`；`status='superseded'` 返回 `409 detail.code="revision_superseded"`；其它非候选状态返回 `409 detail.code="revision_not_candidate"`；
  - 在同一写事务内执行条件更新 `WHERE revision_id=? AND status='candidate' AND sealed=0` 并检查 `rowcount==1`，否则回滚并返回 `409 detail.code="revision_state_conflict"`；拒绝均无状态/复核人/时间写入。
  - 成功时在同一事务追加 `operation_log`（`action='revision.review'`），保留现有 `revisions.reviewer/reviewed_at/confirmation` 业务字段；调用人 actor 与业务复核人分开记录。
  - MVP 采用“一步复核即封存 + 布尔确认”简化，不实现 A 侧正式两阶段的 8 项清单、固定确认语、`expectedRevisionDigest`、独立 finalize 或摘要字段迁移；正式对齐留待决定。
- `GET /api/cases/{case_id}/export?revision=latest`
  → `text/markdown; charset=utf-8`，内容来自真实 tables.py 输出。前置条件与 409：
  - 案件不存在/不可见或没有可导出修订返回 `404`；
  - 仅 `status='sealed'` 且 `sealed=1` 的修订可导出；未复核候选（包括 `latest` 指向当前候选）或显式候选/未封存修订返回 `409 detail.code="revision_not_sealed"`，不返回 Markdown 正文，不自动以旧封存版冒充 `latest`；显式指定历史已封存修订仍可导出；
  - 导出不放宽为写权限，也不要求 `can_edit`：MVP 默认“案件存在/可见即可导出已封存修订”，成功时追加 `operation_log`（`action='case.export'`，记录 `revision_id`/文件名，不记全文；默认真实 HTTP 路径（只读查询层校验后写日志）与显式注入写服务路径一致，均在同事务追加同格式日志）；导出失败（未授权/404/409/未封存）不写日志、不产生状态变更，全新无 DB 环境下也不创建 processing DB/表/worker；若将来要求 `can_export`/只读禁止导出，先改契约/服务端/前端/测试四处一致；
  - 前端候选未封存时禁用导出按钮并提示“请先提交复核并封存后再导出确认版”；复核/导出收到 403/409 时显示冲突或无权提示并刷新，不得显示成功文案。

### MVP 权限与操作留痕约定（D08）

- **权限占位投影**：当前仅使用适配层 `get_case(case_id).can_edit` 作为案件级占位权限；不是真实工作台登录/角色/鉴权系统。`can_edit` 为假（只读/归档/失权投影）时，所有 B 侧写方法及 HTTP 写接口拒绝：`start_for_case`、`cancel_for_case`、`sync_case`、`pause_job`、`resume_job`、`retry_job`、`review_revision` 在服务层先查案件并校验 `can_edit`，不满足抛 `ProcessingForbidden(code="case_read_only", message="案件只读或无权操作")`；B 路由映射为 `403 detail={code:"case_read_only",message:"..."}` 且状态/单元/修订/需办零变更（A 侧既有 needed/sync 403 保持不变）。权限校验先于任何状态修改，且不得只靠前端按钮禁用。
- **待决定边界**：真实登录/会话/用户/角色/Token 校验，以及 `can_view`/`can_review`/`can_export` 细粒度映射留待真实工作台适配决定；本模块不新增假登录、假 token、用户表或角色表，也不宣称 actor 经过认证。只读案件导出默认可行并记日志（见上；默认真实 HTTP 导出路径同样写入 `case.export` 日志），最终只读导出策略待产品决定。
- **actor 来源**：B 写接口与导出接受 `X-Actor` 请求头或请求体可选 `actor`（优先 body actor，其次 `X-Actor`，缺省 `workbench-user`）；服务方法可显式传 `actor`/`actor_source`。日志 `actor_source` 记 `body`/`header:X-Actor`/`default`；MVP 中 actor 仅为调用方自报的留痕字段，**未经验证**，不构成可抵赖身份认证。
- **追加式操作日志**：processing DB 增加 `operation_log(log_id INTEGER PRIMARY KEY AUTOINCREMENT, occurred_at, action, case_id, target_type, target_id, actor, actor_source, outcome, detail_json)`，只追加，不提供修改/删除 API，不强制新增页面/查询路由；不记录 API key、请求正文或完整案卷。动作覆盖 `job.pause`、`job.resume`、`job.retry`、`revision.review`、`case.export`。暂停/继续/重试/复核的日志与对应状态变更在同一 SQLite 事务内提交/回滚；导出在校验案件与已封存修订后追加日志（`target_type='case'`，detail 仅含 `revision_id`/文件名）。拒绝请求不强制记日志，失败不得影响 403/409 语义。

B 暴露同步服务接口供 A 调用：

```python
# app.processing.service
get_processing_service().start_for_case(case_id: str) -> dict
get_processing_service().cancel_for_case(case_id: str) -> dict
get_processing_service().sync_case(case_id: str) -> dict
```

`sync_case` 在服务层同样校验需办：`needed=false` 时抛出 `ProcessingNeededDisabled`（`code="needed_disabled"`），不创建/取代快照、任务或单元，不调用模型；A 路由在 `can_edit` 后也做同样权威门禁并映射为 HTTP 409。`start_for_case` 仅在勾选需办后由 A 调用，不因同步门禁被阻断。服务层对 resume/retry 等业务冲突抛出带稳定 `code` 与 `message` 的冲突异常；`app/api/jobs.py` 统一映射为 HTTP 409 `detail={code,message}`，`ProcessingNotFound` 保持 404，其余非业务异常不得伪装为 409。

#### 固定查询接口与读写生命周期（D16）

- **固定查询契约**：`app.processing.service`（写服务运行时）与 `app.processing.query.ProcessingQuery`（只读查询层）提供同一契约方法：
  ```python
  get_case_summary(case_id: str) -> dict
  get_case_summaries(case_ids: Sequence[str]) -> dict[str, dict]
  ```
  返回 `{"job": JobSummary | None, "result": ResultSummary | None}`。`JobSummary` 与 `_public_job` 输出一致（至少含 `job_id、case_id、snapshot_id、state、current_stage、current_unit、counters、last_progress_at、error_summary、pause_reason、resumable、retryable、last_checkpoint` 及预算/用量字段）；`ResultSummary` 含 `revision_id、status、sealed、created_at、reviewer`。`get_case_summaries` 在单次只读连接内批量返回顺序稳定的映射，缺失/空案件返回 `{"job": None, "result": None}`；`get_case_status` 仅作为 `get_case_summary` 的兼容薄包装，不再存在第二套语义。
- **A 侧调用约束**：A 搜索每页仅调用一次 `get_case_summaries`，overview 仅调用一次 `get_case_summary`；删除契约外的方法名别名探测。仅保留“`app.processing` 包整体不存在时返回无处理状态”的兼容分支；模块存在但缺少固定查询方法（或返回值结构非法）时显式报错失败，不得静默返回 `None`。
- **只读查询层与导出审计边界**：`GET /api/cases`、`overview`、`/api/jobs/{job_id}`、`/api/cases/{case_id}/tables` 及需办读取走只读连接（SQLite URI `mode=ro` 或等价机制）与只读适配层读取。全新环境下不创建 processing DB 或适配层 DB、不建表/迁移、不执行启动恢复、不启动 worker、不实例化可写处理服务单例；数据库/表缺失时返回空摘要、404 或空需办状态。已有 DB 时上述纯读 GET 不修改文件 mtime/内容/行数；对缺少写权限的只读库可正常读取。**导出属于产生审计记录的操作，不是纯读零副作用 GET**：默认真实 `GET /api/cases/{case_id}/export` 先用只读连接校验案件与已封存修订，成功后（仅当已封存修订存在）在返回前/同事务追加 `operation_log`（`action='case.export'`，字段、`target_type='case'`、detail 仅 `revision_id`/文件名、actor 解析与未认证默认留痕口径与 D08 一致；显式注入写服务路径保留同样日志语义），成功导出仅追加日志行、不改其它业务表；未授权/404/409/未封存等失败导出不写日志、不产生状态变更，全新无 DB 环境下也不为此创建 processing DB、建表或启动 worker 线程。导出仍按 D08 默认“案件可见且已封存”允许并记日志，不额外强制 `can_edit`。
- **worker 生命周期**：`ProcessingService(start_worker=False)` 默认不启线程；`get_processing_service()` 不在任意调用点隐式启动 worker。FastAPI `create_app()` 与模块导入不执行数据库 I/O（不 `init_db`、不建 processing DB、不启线程）；由 lifespan startup 初始化适配层 DB，并在 `CASE_FACT_PROCESSING_AUTOSTART` 未关闭时创建唯一默认服务单例、启动唯一命名 worker 并执行一次启动恢复/待对账扫描；lifespan shutdown 调用 `shutdown()` 并清理单例。`CASE_FACT_PROCESSING_AUTOSTART=0` 时 lifespan 不创建 worker 线程，纯读请求仍不创建/启动 worker 或 processing DB（成功导出仅在既有 DB 追加 `operation_log`，不建库/不起线程）；写接口需要时可按需创建无 worker 的服务实例，测试通过确定性 `drain()` 执行；lifespan shutdown 亦清理运行期写路径创建的默认服务单例与 worker。测试不得依赖 import 副作用启动线程。
- **导入与残留隔离**：在干净临时副本中导入 `app.main` 或 `tests/test_integration` 不创建默认 `var/`、`data/` 下 SQLite、日志或缓存；测试导入前设置临时环境变量，结束清理临时 DB/目录；仓库项目目录不留运行产生的 SQLite、日志或 `__pycache__`。
- **待决定边界**：默认 SQLite 落点（是否迁移到用户数据目录或强制显式配置 fail-fast）与多 uvicorn worker/独立 worker 进程/leader 租约形态仍未决定，本轮不迁移默认路径、不新增多 worker 锁/租约机制；当前仅保证单进程单 worker 生命周期，不宣称多进程并发安全。

后台可自动执行；测试必须提供确定性 drain／等待方式，禁止依赖任意 sleep 猜完成。

## 6. 模型与 Skill 边界

B 实现 `ModelGateway` 协议及 `FixtureModelGateway`。Fixture 输出满足 `case-fact-reader/assets/example.json` 同源结构：`sources、people、events`。使用专门为 fixture 编写的合成事实，不读取真实示例答案来冒充模型生成。

MVP 不按姓名或角色自动合并人物；缺少可核验身份依据时，同名人物保持分列，各自保留来源与行动，并在批次备注中提示“同名待确认”供人工复核。不得为维持人物行数而恢复自动合并。

`SkillRunner` 必须实际调用现有 `scripts/tables.py build` 和 `check`，保存模型输入 JSON、生成 Markdown 和校验结果。解析结构化 JSON 供 UI，导出以 tables.py 生成文件为准。

可提供 `HttpModelGateway` 配置骨架，但测试只使用 FixtureModelGateway，不访问网络。空响应、JSON 错误、引用错误或 Skill 校验失败进入失败单元，不得生成“无事实”。

### 6.1 配置唯一来源与环境变量

- **唯一配置源**：`app/settings.py` 的 `Settings`（由 `get_settings()` 读取环境变量）是唯一配置源。处理服务、`SkillRunner`、`Storage`、模型网关和应用入口不得各自解析配置环境变量；`ProcessingService(..., settings=None)` 接收配置快照，显式传入的 `db_path`、`max_model_tasks_per_case`、`skill_runner`、`gateway` 参数优先于 `Settings`。`SkillRunner(script_path=None)` 与兼容包装 `resolve_tables_script()` 均返回同一 `Settings.tables_script`；`Storage.resolve_processing_db_path(db_path=None)` 仅做显式路径覆盖，其余委托 `Settings.processing_db_path`。
- **别名优先级**：统一为 `WORKBENCH_*` 优先于旧别名 `CASE_FACT_*`。同一语义同时设置多个变量且值不同时，发出 `ConfigurationWarning` 明确告警并采用优先级最高者，禁止不同组件各取一边：
  - 案件库路径：`WORKBENCH_DB_PATH` > `WORKBENCH_DATABASE_PATH` > `CASE_FACT_WORKBENCH_DB`；
  - 数据目录：`WORKBENCH_DATA_DIR` > `CASE_FACT_WORKBENCH_DATA_DIR`；
  - 处理库显式覆盖：`WORKBENCH_PROCESSING_DB` > `CASE_FACT_PROCESSING_DB`；
  - Skill 根目录：`WORKBENCH_SKILL_ROOT` > `CASE_FACT_SKILL_ROOT`；两表脚本：`WORKBENCH_TABLES_SCRIPT` > `CASE_FACT_TABLES_SCRIPT` > `skill_root/scripts/tables.py`；
  - 每案模型任务上限：`WORKBENCH_MAX_MODEL_TASKS_PER_CASE` > `WORKBENCH_MODEL_TASKS_PER_CASE` > `CASE_FACT_MAX_MODEL_TASKS_PER_CASE`，默认 `50`；必须是正整数，`0`、负数、非数字一律由 `Settings` 与 `ProcessingService` 统一抛出 `ConfigurationError`（`code="INVALID_MAX_MODEL_TASKS_PER_CASE"`），不得静默回落默认值或接受负值；
  - 模型网关：`WORKBENCH_MODEL_GATEWAY` > `CASE_FACT_MODEL_GATEWAY`（默认 `fixture`），地址与模型名 `WORKBENCH_MODEL_BASE_URL/NAME` > `CASE_FACT_MODEL_BASE_URL/NAME`。模型 API key 仍只在请求调用时从环境变量读取（默认优先 `WORKBENCH_MODEL_API_KEY`，兼容 `CASE_FACT_MODEL_API_KEY`），不写入 `Settings` 对象或日志。
- **数据库路径规则**：A/B 两套 SQLite 保持分离，由 `Settings` 一次计算 `database_path` 与 `processing_db_path`。`database_path` 顺序为显式案件库环境变量 > 数据目录下 `workbench.sqlite3` > 默认 `~/.litigation-harness/case-fact-workbench/workbench.sqlite3`；`processing_db_path` 顺序为显式处理库覆盖（精确文件）> 数据目录下 `processing.sqlite3` > `database_path.parent/processing.sqlite3`。默认两库同处用户本机私有目录 `~/.litigation-harness/case-fact-workbench/`（**2026-12-24 固定：不得回退到代码仓库工作树 `var/`**）。仅设置任一受支持的 DB 路径或数据目录变量时，两库必须落在同一配置根下；不合并两套表。
- **网关 fail-closed**：唯一工厂 `app.processing.gateway.build_gateway(settings)`。未设置或设为 `fixture` 时构造 `FixtureModelGateway`；设为 `http` 时必须提供 `model_base_url` 与 `model_name`，否则 `ProcessingService` 构造或 `create_app()` 启动阶段抛出 `ModelGatewayError(code="MODEL_CONFIG_ERROR")`，不得回退 fixture；其他未知取值抛出 `ModelGatewayError(code="MODEL_GATEWAY_UNSUPPORTED")`。`HttpModelGateway` 构造时不自行读取地址/模型环境变量，也不在构造阶段访问网络，真实请求仍只在 `generate()` 发生；测试继续通过显式 `gateway=` 注入替身，不访问网络。
- **单例配置指纹**：`get_processing_service()` 的默认单例记录 `Settings.configuration_fingerprint()`（至少含 `database_path`、`processing_db_path`、`tables_script`、`max_model_tasks_per_case`、`model_gateway`、`model_base_url`、`model_name`），任一变化后自动重建默认单例，避免旧脚本/旧网关/旧上限残留。显式 `set_processing_service()` 注入的实例不属于默认单例，不自动覆盖。
- **死配置清理**：移除无消费者的 `runtime_dir` 及相关环境变量，移除 `storage._resolve_settings_data_dir()` 属性探测死代码。配置隔离测试见 `tests/test_config.py`，覆盖各 `WORKBENCH_*` 变量生效一致、别名混设优先级、非法上限拒绝、非 fixture 网关缺字段/未知值 fail-closed、临时 DB 同目录且不向仓库 `var/`、`data/` 写入新 SQLite。

### 6.2 模型任务预算与调用幂等（D11/D12）

- **唯一模型任务计数**：`max_model_tasks_per_case`（默认 50）是每案生命周期硬上限，按稳定模型任务身份计数：同一 `(case_id, semantic_task_id, source_digest, skill/prompt/model_profile_version)` 生成同一 `idempotency_key`，并以 `request_digest` 覆盖案件元数据/材料请求语义；`model_tasks` 中 `state != 'reused'` 的不同 `(idempotency_key, request_digest)` 计 1。同一模型任务失败后的重试复用同一任务身份、不新增名额；`material_cache` 命中产生的 `reused` 行不计入；新快照/新材料/内容摘要或配置版本变化产生的新任务、以及请求指纹变化的任务正常占额；上限不随普通 `resume`/`retry`/重建任务自动重置。
- **每单元尝试上限**：每单元模型实际调用次数上限可配置，环境变量优先级 `WORKBENCH_MAX_MODEL_ATTEMPTS_PER_UNIT` > `WORKBENCH_MODEL_ATTEMPTS_PER_UNIT` > `CASE_FACT_MAX_MODEL_ATTEMPTS_PER_UNIT`，默认 3；必须是正整数，非法值由 `Settings` 与 `ProcessingService` 抛出 `ConfigurationError(code="INVALID_MAX_MODEL_ATTEMPTS_PER_UNIT")`。尝试次数按稳定模型任务身份 `(case_id, idempotency_key, request_digest)` 在本案生命周期内跨 job、unit 与快照累计，不因新快照/新任务重新从 0 计数；实际调用尝试以 `model_tasks` 中该身份 `state IN ('running','failed','completed')` 的审计行计（调用前 `running` 意图行与完成后同一 `model_task_id` 的 `failed/completed` 行只算一次；`state='reused'` 的缓存/已完成响应复用行不调用网关、不计新增尝试，已有 `completed/reused` 有效响应仍按 key+digest 复用）。领取模型单元前若累计尝试已达上限，不调用网关，将单元置 `failed`（`error_code="MODEL_ATTEMPTS_EXHAUSTED"`）；`retry` 对已达上限的失败模型单元返回 `409 job_not_retryable`（零状态变更、零网关调用、不自动重置尝试）；仅显式提高尝试上限配置并重建服务使历史实际尝试数低于新上限时才可继续重试。总调用上界为每案唯一任务上限 × 每单元尝试上限。
- **达限安全暂停与恢复条件**：达到上限时任务置 `paused/pause_reason='model_task_limit'`、`cancel_requested=0`，`error_summary` 与 `job.model_task_budget` 明确给出已用/上限、`exhausted`、每单元尝试上限及恢复条件；job 同时暴露 `model_tasks_used`、`model_tasks_limit`、`recovery_condition`。普通 `resume`/`retry` 在配额仍耗尽时返回 `409 model_task_limit` 且零状态变更、零网关调用，不先排回队列再暂停。显式恢复方式为把每案上限配置（`WORKBENCH_MAX_MODEL_TASKS_PER_CASE`，或 `ProcessingService(max_model_tasks_per_case=...)`，经 D15 配置指纹重建默认服务）提高到大于已用唯一任务数并重建服务后再 `resume`；不提供自动重置配额或普通重试扩额。前端展示预算用量与恢复条件，`model_task_limit` 耗尽时禁用普通继续/重试按钮并说明原因，409 时展示 `detail.code/message` 并刷新。
- **调用前幂等意图**：`model_tasks` 增加可空 `idempotency_key` 轻量列（`request_digest` 已有列在旧库迁移时补齐），建立 `(idempotency_key, state)`/`(case_id, idempotency_key, request_digest, state)` 普通索引及 `idempotency_key WHERE state='running' AND idempotency_key IS NOT NULL` 部分唯一索引；不新增表、预算表、队列或分布式锁。`_execute_model()` 在调用 `gateway.generate()` 前先以独立事务提交 `state='running'` 意图行，含 `idempotency_key`、`request_digest`、`request_json`、`config_json`、`attempts`、单元/任务归属；调用结束后由 `_finish_unit()` 同一事务更新为 `completed`/`failed` 并写缓存/修订。
- **按键复用与并发保护**：调用前查询同 `idempotency_key` 记录。存在 `running` 记录时不得并发重发，返回失败码 `MODEL_CALL_IN_PROGRESS` 且不调用网关；存在同 `case_id + idempotency_key + request_digest` 且 `state IN ('completed','reused')`、`response_json` 非空的已完成结果时，重新校验引用后直接复用响应并写缓存，记录 `state='reused'` 审计行，不调用网关。仅有 key 相同而 `request_digest` 不同（如案件元数据/请求语义变化、来源或配置版本变化）不得复用，必须作为新请求/新任务处理。
- **崩溃恢复与 `retry_safe`**：启动恢复（`_recover_interrupted()`）扫描 `model_tasks.state='running'`，统一标为 `state='failed', error_code='MODEL_CALL_OUTCOME_UNKNOWN'`，不静默丢弃。网关声明 `retry_safe`：`FixtureModelGateway.retry_safe=True`（零成本确定性替身可安全恢复，暂停任务保持暂停，运行任务回收单元后可自动重跑）；`HttpModelGateway` 默认 `retry_safe=False`（需提供方去重语义时才可显式传 `retry_safe=True`），非安全恢复时把对应模型单元置 `failed/MODEL_CALL_OUTCOME_UNKNOWN`，运行中任务转为 `partial_failed` 并关闭快照，保持无依据候选不产出，必须用户显式 `retry_job()` 后才再次调用网关（仍受尝试上限与每案预算约束，旧未知记录保留为审计）。崩溃/返回后提交前崩溃均不得自动产生第二次未知计费请求。

## 7. 前端契约

单页应用，中文界面，连越品牌工作台风格：墨蓝 `#17243a`、品牌红 `#b42343`、浅红底 `#f9edf0`，白底、细分隔线、清晰状态文字；页面品牌为“连越专属律师工作台”。历史配色深蓝 `#18374B`、青绿 `#026965`、浅绿 `#E8F6EF` 已废弃，仅作历史记录，不得作为当前主题主色；CSS 变量名 `--navy/--teal/--mint` 暂保留旧名但取值以当前品牌色为准，合成预览 SVG 同步使用当前品牌色。

必须实现：

- 案件编号／名称／当事人搜索；
- 结果行案卷、OCR、整理状态；
- 行内勾选需办及并发版本错误提示；
- 案件概览与案卷列表；
- 后台真实阶段、计数、最近检查点摘要、暂停／继续／重试；
- 继续按钮按任务 `pause_reason` 与案件需办及可选 `resumable/resume_blocked_reason` 控制，仅 `paused_by_user` 或配额已通过配置提高的 `model_task_limit` 且 `needed=true` 的可恢复任务对用户可用；`needed_cancelled`/`superseded`/未知原因禁用并说明恢复方式；`model_task_limit` 耗尽时显示 `model_task_budget`（已用/上限/恢复条件）并禁用普通继续/重试；重试按钮按 `partial_failed`、需办及可选 `retryable/retry_blocked_reason` 控制。按钮禁用只是交互提示，服务端仍返回权威 `409`；
- 任务操作收到 `409` 时显示 `detail.code/detail.message`（无 message 时按码给中文提示）并刷新任务状态，不得显示继续/重试成功；`404` 仅表示任务不存在；
- 需办保存失败（含非 409 错误）后同样重新拉取 overview/搜索列表，不出现“提示保存失败但服务端已保存需办”的错位；响应含 `processing_synced:false` 或 `needed.apply_pending=true` 时展示“需办已保存，任务同步待重试/待同步”，不显示为普通保存失败，并保留最新 `state_version` 供重试。
- 同步变更按钮在需办未勾选时禁用并提示“请先勾选需办后再同步变更”；
- 人物关系表／案情大事记页签；
- 点击出处打开右侧原件预览；
- 复核人输入、复核确认、定稿与导出；
- 空、加载、失败、待复核、部分完成状态。

不使用外部 CDN，所有资源本地。页面不硬编码“已完成”。

## 8. 验收要求

每分支：

1. 只修改所有权内文件。
2. 新测试用 `python3 -m unittest discover -s tests -v` 可发现；只运行本分支测试也可。
3. 不修改 `case-fact-reader` 既有代码。
4. 不访问真实案卷或外部模型。
5. 提交前查看 `git status`，删除运行产生的 SQLite、日志、缓存。
6. 提交全部改动并返回：分支、提交、文件、测试命令与结果、未实现边界。

集成验收由主线完成：安装依赖、运行全测试、启动真实 HTTP 服务、通过 API 完成搜索→需办→处理→两表→复核→导出，并检查前端实际调用。
