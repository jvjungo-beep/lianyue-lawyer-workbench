# 批次 2 API／前端实施记录

- 日期：2026-12-24
- 分支：`fix/qa-b2-frontend`
- 角色：批次 2 API／前端实施子智能体（非独立复核者）
- 范围：仅修改指定 API 路由、静态前端、UI 静态测试、契约／UI 规格与本记录；未修改 `app/processing/service.py`、其它 API、`storage.py`、`tables.py` 或 Skill，未接入真实 A／模型网关，未新增表、列、状态、依赖或迁移。
- 依据：`批次2-状态矩阵-预审.md`、`分批修改计划.md` 批次 2、`reviews/D02.md`、`D03.md`、`D14.md`。

## 一、协作口径（供 core D02/D03/D04/D14 对齐）

1. **服务冲突异常契约**：服务层业务冲突异常携带稳定字符串 `code` 与可读 `message`（例如 `ProcessingConflict` 或任何带这两个属性的异常）；`ProcessingNotFound` 继续表示任务不存在。`app/api/jobs.py` 统一把此类异常映射为 HTTP `409`，响应体 `{"detail":{"code":"...","message":"..."}}`；`ProcessingNotFound` 保持 `404`；其它无 `code` 的异常继续抛出，不伪装为 409/200。
2. **前端消费字段**：`_public_job()` 若提供以下字段，前端直接展示或优先采用：
   - `last_checkpoint`：最近成功检查点摘要（`unit_id、kind、material_id、state、finished_at、revision_id` 等），前端只展示摘要，不要求整页文本；
   - `pause_reason`（`paused_by_user`／`model_task_limit`／`needed_cancelled`／`superseded`／空）；
   - 可选 `resumable`／`resume_blocked_reason`、`retryable`／`retry_blocked_reason`。
   未提供可恢复性字段时，前端按 `state + pause_reason + needed` fail-closed 推导。按钮禁用仅是交互提示，服务端门禁与 409 才是权威；前端不把按钮禁用当服务门禁。
3. **预期状态／错误码**：`needed_disabled`、`job_not_resumable`、`job_not_retryable`、`snapshot_not_active`、`job_not_current`、`snapshot_conflict`；活动快照检查点发布不因暂停／取消需办本身抑制，只受快照／任务归属过期抑制；`completed` 无 failed/skipped 的 retry 保持 200 兼容。以上已同步到 `WORKBENCH_MVP_CONTRACT.md` 与 `WORKBENCH_UI_SPEC.md`。

## 二、修改文件与内容

- `design/llm-collaboration/case-fact-workbench/app/api/jobs.py`
  - 新增 `_business_conflict_detail(error)` 与统一 `_call_service()`：识别业务冲突异常（稳定 `code`/`message`）→ `409 detail={code,message}`；`ProcessingNotFound` → 保持 `404 detail=str(error)`；非业务异常原样抛出；读取、暂停、继续、重试路由统一复用。
- `design/llm-collaboration/case-fact-workbench/app/static/app.js`
  - `apiFetch()` 保留结构化 `detail` 对象并提取 `detail.code`／`detail.message`，错误提示优先显示中文 message，不再把整个 detail 对象拼成 JSON 字符串。
  - 新增暂停原因标签、409 错误码中文兜底提示；`isJobResumable(job, neededEnabled)` 优先使用 `job.resumable`，否则仅 `paused` + `paused_by_user/model_task_limit` + `cancel_requested` 未置位 + `needed=true` 时可用（`needed_cancelled`/`superseded`/未知原因关闭）；`isJobRetryable(job, neededEnabled)` 优先使用 `job.retryable`，否则仅 `partial_failed` + `needed=true` 可用。
  - 继续／暂停／重试按钮由上述判定禁用，`title` 显示 `resume_blocked_reason`／`retry_blocked_reason` 或按状态／需办／暂停原因生成的原因；只读／忙碌仍禁用。
  - `runJobAction()` 收到 409 时显示拒绝原因（`detail.message`／按 `detail.code` 兜底）并 `loadDetail(..., {silent:true})` 刷新任务状态；不再显示继续／重试成功。成功路径仍刷新状态。
  - `renderJob()` 展示暂停原因与 `last_checkpoint` 摘要（兼容 `job.checkpoint`）；若服务提供 `resume_blocked_reason`／`retry_blocked_reason` 也展示；不展示整页 pages。
- `design/llm-collaboration/case-fact-workbench/tests/test_ui_static.py`
  - 新增前端静态契约断言：暂停原因／需办／`job.resumable`／`job.retryable`／阻塞原因／`last_checkpoint`／409 码／`detail.code`／`detail.message` 均已接线；`runJobAction` 409 分支刷新且不出现继续成功文案。
  - 新增 `ApiConflictMappingStaticTest` 断言 `jobs.py` 同时保留 404 与 409 `{code,message}` 映射及三个任务操作路由。
- `design/llm-collaboration/WORKBENCH_MVP_CONTRACT.md`
  - 补全 job 响应字段（`pause_reason`、`last_checkpoint`、可选 `resumable/retryable` 与阻塞原因）；固定任务操作 404／409 `detail.code/message` 语义与稳定码；写入 resume（含 `model_task_limit`、活动态幂等 200、终态 409、内部 `start_for_case` 仅恢复 `needed_cancelled` 且不恢复 `superseded`）、retry（同快照重激活、复用 snapshot/job、重试期间 sync 不并行、过期 409、completed 200 兼容）及活动快照检查点发布守卫；前端契约补按钮规则、409 刷新与不显示成功。
- `design/llm-collaboration/WORKBENCH_UI_SPEC.md`
  - 同步 6.4 暂停／取消需办／终止表与活动快照检查点语义、继续与 409 交互、模型任务上限恢复说明；7.2 增加失败重试快照归属与活动唯一性；9.6／9.7 增加恢复门禁、内部恢复边界、检查点发布、`last_checkpoint` 展示与重试归属；11.4 改写取消需办恢复流程；12.5 补 `pause_reason/cancel_requested/last_checkpoint` 字段；17.3 同步取消恢复与迟到发布说明。
- `design/llm-collaboration/quality-audit-20261224/批次2-API前端实施记录.md`（本文件）

## 三、测试命令与结果

共享解释器：`/Users/zhou/Downloads/case fact/workbench-dev/venv/bin/python`

1. UI 静态测试（工作目录 `design/llm-collaboration/case-fact-workbench`）：

```bash
"/Users/zhou/Downloads/case fact/workbench-dev/venv/bin/python" -m unittest tests.test_ui_static -v
```

结果：`Ran 10 tests`，`OK`。

2. 全套 workbench 可运行测试（临时 DB）：

```bash
TMPDB=$(mktemp -d /private/var/folders/mn/036788qd181398d26jlp73_00000gn/T/wb-b2fe-XXXXXX) && \
WORKBENCH_DB_PATH="$TMPDB/workbench.sqlite3" CASE_FACT_PROCESSING_AUTOSTART=0 \
"/Users/zhou/Downloads/case fact/workbench-dev/venv/bin/python" \
  -m unittest discover -s tests -v; \
RC=$?; rm -rf "$TMPDB"; exit $RC
```

结果：`Ran 46 tests in 2.445s`，`OK`。

3. 路由映射冒烟（临时 FastAPI + TestClient，fake service）：验证 `ProcessingNotFound → 404`、带 `code/message` 的冲突异常 → `409 {"detail":{"code","message"}}`，脚本未写入仓库文件。

4. 语法与清理：

```bash
"/Users/zhou/Downloads/case fact/workbench-dev/venv/bin/python" -m py_compile app/api/jobs.py tests/test_ui_static.py
# 仓库无 node，未执行 node --check；前端通过 UI 静态测试与源码核对
git diff --check
git status --short --ignored
```

结果：`py_compile` 通过，`git diff --check` 通过；提交前清理 `__pycache__`／SQLite／临时文件。

## 四、未验证项与边界

- 未修改或验证 `_finish_unit()`／`resume_job()`／`retry_job()`／`start_for_case()`／`_recover_interrupted()` 的运行实现；这些由 core 子智能体按预审矩阵落地，需在合并后按批次 2 状态矩阵逐项复跑发布守卫、resume/retry 409、retry 重激活与 D04 回收测试。
- 未启动真实 HTTP 服务与真实浏览器点击验证按钮禁用／409 提示刷新（使用 FastAPI TestClient、静态断言与 fake service 冒烟）；环境无 Node，未单独执行 `node --check`。
- 未接入真实工作台 A、真实模型网关或真实案卷；未验证 `last_checkpoint` 摘要脱敏在真实数据上的展示效果。
- 前端推导逻辑假设 `needed` 来自当前详情概览；若服务提供权威 `resumable/retryable` 字段则优先采用；服务端仍为最终门禁。
- 未新增任何持久化状态、表、列、迁移、外部依赖或真实 A 连接。
