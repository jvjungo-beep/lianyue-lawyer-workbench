# 运行时质量审查（2026-12-24）

审查范围：`design/llm-collaboration/case-fact-reader`、`design/llm-collaboration/case-fact-workbench`。  
运行解释器：`/Users/zhou/Downloads/case fact/workbench-dev/venv/bin/python`（Python 3.9.6）。  
隔离措施：所有运行测试与探针均使用系统/临时目录下的独立临时目录与临时 SQLite；模型只使用 `FixtureModelGateway`；案卷只使用合成夹具或 `LocalFakeProvider`；未读取真实案卷、未访问外部模型。未修改产品代码。

## 一、问题清单

### R-01【高】暂停或取消需办时，正在执行的 build 单元仍提交候选修订

- 位置：
  - `case-fact-workbench/app/processing/service.py:1358-1470`：`_finish_unit()` 只要当前单元结果 `ok` 且带有 `revision`，就直接把候选修订写入 `revisions` 并刷新任务。
  - `case-fact-workbench/app/processing/service.py:2088-2104`：`_pause_job()` 仅把 `jobs.state` 改为 `paused`，没有阻止在途单元提交成果。
  - `case-fact-workbench/app/processing/service.py:1315-1321`：暂停任务的刷新分支只更新计数，不撤回已写入的修订。
- 实际探针输出（阻塞真实 `SkillRunner.run_build()` 后调用 `pause_job()`，再释放 build）：
  ```text
  after pause call: paused paused_by_user current_unit= UNIT-000005
  after build finishes while paused: paused paused_by_user counters= {'failed': 0, 'imported': 1, ... 'units_done': 5, 'units_running': 0, 'units_total': 5}
  tables visible while job paused: REV-000001 candidate people= 2 events= 4
  ```
- 影响：用户在详情页暂停或取消需办后，任务仍显示“已暂停”，但候选两表已经作为最新成果可见并可复核/导出；取消需办也可能在取消后 0 秒内出现新候选。违反“当前单元到检查点后暂停”和取消后停止后续自动处理的语义，且前端只按 `job.state` 展示，无法解释成果为何已出现。
- 建议方向：在提交 build 结果前重新读取并校验任务状态/取消标记（与 `_finish_unit` 写入同一事务）；若已暂停或取消，只保留安全中间检查点，不写入最终 `revisions`，或把候选发布延迟到恢复后。增加“build 执行中暂停/取消”的并发测试。

### R-02【严重】继续任务接口不校验需办状态和暂停原因；被取消/被替代的旧任务可恢复并覆盖最新快照成果

- 位置：
  - `case-fact-workbench/app/processing/service.py:2109-2126`：`resume_job()` 对任何 `state == 'paused'` 的任务无条件改回 `queued`，清空 `pause_reason` 与 `cancel_requested`。
  - `case-fact-workbench/app/processing/service.py:2042-2067`：取消需办只把任务置为 `paused` 并记 `needed_cancelled`。
  - `case-fact-workbench/app/processing/service.py:1435-1441`：任一新候选写入时会把该案件全部 `status='candidate'` 的修订改为 `superseded`，不校验任务所属快照是否仍为当前活动快照。
  - `case-fact-workbench/app/static/app.js:519-520, 1160-1169`：前端仅以 `job.state == 'paused'` 判断显示“继续”按钮，不区分 `pause_reason`，也不检查 `needed`。
- 实际探针 A（HTTP：取消需办后调用继续接口）：
  ```text
  needed false: 200 needed= False effective= disabled job= paused needed_cancelled
  POST resume after cancel: 200 state= queued pause_reason= None
  after drain: needed= False effective= disabled job_state= completed result= {'revision_id': 'REV-000001', 'status': 'candidate', ...}
  tables after cancelled needed + resume: 200 status= candidate revision= REV-000001
  ```
- 实际探针 B（service：被新快照替代的旧任务 `JOB-000001` 可继续，并把旧快照结果变成最新候选）：
  ```text
  job1 cancel: JOB-000001 paused needed_cancelled
  job1 after supersede: paused superseded
  job2 done: completed snap2 entries= 3
  latest before stale resume: rev= REV-000001 snapshot= SNAP-000002 events= 5
  resume superseded job1: queued None
  latest AFTER stale resume: rev= REV-000002 snapshot= SNAP-000001 expected snap1= SNAP-000001 snap2= SNAP-000002 events= 4
   row {'revision_id': 'REV-000001', 'status': 'superseded', 'job_id': 'JOB-000002', 'snapshot_id': 'SNAP-000002'}
   row {'revision_id': 'REV-000002', 'status': 'candidate', 'job_id': 'JOB-000001', 'snapshot_id': 'SNAP-000001'}
  ```
- 影响：
  1. 取消需办被“继续”按钮/POST 接口直接绕过，`needed=false` 仍会跑完并产出候选。
  2. 已被标记 `superseded` 的旧任务可以继续执行，完成后把当前更新、更完整快照的候选降级为 `superseded`；最新两表退回到旧快照（上例新快照 3 份材料、5 个事件，退回旧快照 4 个事件）。正常前端在取消后就会显示“继续”按钮，因此不是纯内部接口问题。
  3. 破坏“单案件一个活动快照/至多一个待复核批次”和“需办取消后只保留既有成果”的核心约束。
- 建议方向：`resume_job` 必须是严格状态机：仅 `paused_by_user` 且 `needed=true`、未 `cancel_requested`、任务快照仍是当前活动快照时可恢复；`needed_cancelled`/`superseded` 应返回 409。写入候选前再校验 `snapshot_id` 仍是活动快照（或在 supersede 时对旧任务/旧修订做版本标记并拒绝旧结果发布）。前端按 `pause_reason`/`needed` 隐藏或禁用继续按钮。

### R-03【高】复核定稿缺少案件权限与修订状态门禁，可封存只读案件或已被替代的旧修订

- 位置：
  - `case-fact-workbench/app/api/results.py:25-34`：复核路由不校验 `case.can_edit`。
  - `case-fact-workbench/app/processing/service.py:2208-2249`：按 `revision_id` 直接查询，不要求 `status == 'candidate'`、不要求是当前最新候选，也不检查案件编辑权限；SQL 更新也未带状态条件。
  - 对照：`case-fact-workbench/app/api/cases.py:263-264, 289-290` 对需办和同步均做了 `can_edit` 校验。
- 实际探针输出（已生成候选后将案件改为只读，模拟权限撤销）：
  ```text
  case can_edit now: False
  needed toggle on readonly: 403
  sync on readonly: 403
  review on readonly: 200 {'revision_id': 'REV-000001', 'status': 'sealed', 'sealed': True}
  export remains: 200
  ```
- 实际探针输出（先产生 `REV-000001`，变更材料后产生当前候选 `REV-000002`，再复核已被替代的 `REV-000001`）：
  ```text
  before seal: rev1= REV-000001 rev2= REV-000002 latest= REV-000002
  review superseded rev1 -> {'revision_id': 'REV-000001', 'status': 'sealed', 'sealed': True}
  rev1 status now= sealed sealed= True reviewer= 过期复核人
  latest still= REV-000002 status= candidate
  revision rows: [{'revision_id': 'REV-000001', 'status': 'sealed', ...}, {'revision_id': 'REV-000002', 'status': 'candidate', ...}]
  ```
- 影响：只读/失权案件可被 API 封存；用户持有旧页面或并发提交时，已过时修订可被正式封存并记录复核人，而当前候选仍未定稿，审计上形成两份语义矛盾的“有效修订”。
- 建议方向：复核入口同时校验案件编辑权限；服务层要求在单个事务内验证修订为当前未封存候选、未被 superseded、对应当前有效批次，否则返回 409；更新语句加 `WHERE status='candidate' AND sealed=0` 并检查受影响行数。

### R-04【中】暂停期间“同步变更”不排队新快照，静默丢弃变更且前端仍提示同步成功

- 位置：
  - `case-fact-workbench/app/processing/service.py:1950-2003`：存在活动快照时，仅当 `active_job.state == 'paused' and cancel_requested == 1` 才替代旧快照；用户主动暂停（`cancel_requested == 0`）直接返回旧快照/旧任务，即使最新材料摘要已经不同。
  - `case-fact-workbench/app/static/app.js:1541-1557`：只要返回了旧快照 ID，就提示“已同步案卷变更，快照 …”。
  - 规格参照：`WORKBENCH_UI_SPEC.md:211` 要求暂停时“继续接收并排入后续快照”。
- 实际探针输出（暂停任务后新增材料，再调用 `sync_case`）：
  ```text
  paused job: JOB-000001 paused paused_by_user snapshot= SNAP-000001
  sync while paused returned: snapshot= SNAP-000001 entries= 2 job= JOB-000001 state= paused
  after resume+drain: latest snapshot job= SNAP-000001 state= completed tables events= 4
  second explicit sync: snapshot= SNAP-000002 entries= 3 job= JOB-000002 state= queued
  ```
- 影响：暂停期间新增的第三份材料不进入待处理快照，也没有排队任务；恢复原任务后仍只产出旧快照的两表。用户已经点击“同步变更”并看到成功提示，但变更实际要等再次同步才被接收，事件丢失时可能长期不处理新证据。
- 建议方向：暂停任务时记录“有待同步摘要”的独立待处理快照/队列项，不改变运行中批次输入；恢复或完成当前批次后自动领取。同步响应应明确区分“已纳入当前快照”和“已排队等待当前批次结束”。

### R-05【中】需办关闭时 `/api/cases/{id}/sync` 仍启动模型处理并产出候选

- 位置：
  - `case-fact-workbench/app/api/cases.py:286-306`：同步路由只检查 `can_edit`，不检查 `needed`，直接调用 `processing.sync_case()`。
  - `case-fact-workbench/app/processing/service.py:2069-2071`：`sync_case()` 走与启动任务相同的 `_sync_or_start()`，会创建队列任务并执行模型与 build。
  - 规格参照：`WORKBENCH_UI_SPEC.md:311-318` 把“模块需办开启”列为后台运行条件；`WORKBENCH_UI_SPEC.md:212` 要求取消需办后停止自动处理。
- 实际探针输出（从未勾选需办）：
  ```text
  before: needed= False effective= disabled job= None result= None
  sync: 200 job= ('JOB-000001', 'queued') snapshot= SNAP-000001
  after drain: needed= False job_state= completed result= {'revision_id': 'REV-000001', 'status': 'candidate', ...}
  tables: 200
  ```
- 影响：需办未开启（包括刚取消需办）的案件，仍可通过同步 API/前端“同步变更”触发模型任务并生成候选成果；若产品意图是“同步只固定快照/排队，需办开启才运行”，当前实现违背该约束，且可能产生未经授权的模型调用。
- 建议方向：明确产品语义。若同步也受需办门禁约束，应在 `sync_case()` 前检查 `needed`，未开启时只保存快照/标记待处理而不创建可执行任务；若手动同步有意作为人工立即操作，应在契约、UI 提示与测试中显式区分“仅同步”和“同步并运行”。

### R-06【高】Python 3.9 下 `invalidate_affected.py` 入口直接崩溃，相关测试也无法运行

- 位置：
  - `case-fact-reader/runtime/scripts/invalidate_affected.py:34-36, 107`：无 `from __future__ import annotations`，函数签名使用 PEP 604 的 `str | None`、`list[str] | None`，Python 3.9 在定义函数时即报 `TypeError`。
  - `case-fact-reader/runtime/tests/test_ocr.py:225`：测试使用 Python 3.10 才有的 `sys.stdlib_module_names`，导致该用例在 3.9 报 `AttributeError`。
- 实际命令输出（直接运行入口帮助也应成功解析参数，实际在导入阶段失败）：
  ```text
  $ venv/bin/python design/llm-collaboration/case-fact-reader/runtime/scripts/invalidate_affected.py --help
  Traceback (most recent call last):
    File ".../runtime/scripts/invalidate_affected.py", line 34, in <module>
      def run(case_root: Path, batch: str, change_type: str, revision_id: str | None = None,
  TypeError: unsupported operand type(s) for |: 'type' and 'NoneType'
  exit=1
  ```
- 实际测试影响（`runtime/tests`）：
  ```text
  test_invalidate_affected_cli_commits_transaction ... FAIL
  test_invalidate_affected_lock_order ... ERROR
  test_invalidate_affected_rolls_back_and_retries ... ERROR
  test_module_level_imports_are_stdlib_or_local_only ... ERROR
  Ran 152 tests ... FAILED (failures=3, errors=3, skipped=3)
  ```
- 影响：目标主机 Python 3.9 无法执行受影响子集计算/失效传播 CLI，事务回滚与锁顺序相关验证也全部无法覆盖；这是入口级不可用，而非偶发异常。
- 建议方向：脚本增加 `from __future__ import annotations` 或改用 `Optional[str]`/`Optional[List[str]]`；测试探测 `stdlib_module_names` 时提供 3.9 兼容回退（或明确要求 3.10+ 并同步运行环境）。

### R-07【中】配置项断链：设置层读取的环境变量未被处理服务/SkillRunner 使用

- 位置：
  - `case-fact-workbench/app/settings.py:94-107`：设置层读取 `WORKBENCH_SKILL_ROOT`、`WORKBENCH_TABLES_SCRIPT`、`WORKBENCH_MAX_MODEL_TASKS_PER_CASE`。
  - `case-fact-workbench/app/processing/service.py:343-350`：处理服务只读 `CASE_FACT_MAX_MODEL_TASKS_PER_CASE`，完全不读 `settings.max_model_tasks_per_case`。
  - `case-fact-workbench/app/processing/skill_runner.py:25-39`：SkillRunner 只读 `CASE_FACT_TABLES_SCRIPT`，否则固定按代码相对路径计算，忽略 settings 的 `skill_root/tables_script`。
- 实际探针输出：
  ```text
  WORKBENCH_MAX_MODEL_TASKS_PER_CASE=1
  settings.max_model_tasks_per_case= 1
  service.max_model_tasks_per_case= 50
  ```
  ```text
  WORKBENCH_TABLES_SCRIPT=/tmp/audit-custom-tables.py CASE_FACT_TABLES_SCRIPT=/tmp/audit-other-tables.py
  settings.tables_script= /tmp/audit-custom-tables.py
  resolve_tables_script()= /tmp/audit-other-tables.py
  SkillRunner.script_path= /tmp/audit-other-tables.py
  ```
- 影响：部署方通过 `WORKBENCH_*` 设置模型任务上限不会生效，可能超过配额；覆盖 Skill 路径也不生效，测试/部署替换脚本时出现“以为换成功、实际仍跑默认脚本”的配置兼容问题。
- 建议方向：由 `get_settings()` 作为唯一配置源注入 `ProcessingService`/`SkillRunner`；或让处理层兼容读取 `WORKBENCH_*` 与旧 `CASE_FACT_*` 别名，并补配置优先级测试。

## 二、实际运行的测试与探针命令及结果

工作目录均为 `/Users/zhou/Downloads/case fact/workbench-dev/integration`，使用临时目录隔离。

1. Workbench 全量单元/集成/静态测试
   ```text
   TMPRUN=$(mktemp -d .../wb-test-XXXXXX)
   WORKBENCH_DB_PATH="$TMPRUN/workbench.sqlite3" CASE_FACT_PROCESSING_AUTOSTART=0 PYTHONPATH=. \
     /Users/zhou/Downloads/case\ fact/workbench-dev/venv/bin/python -m unittest discover -s tests -v
   ```
   结果：`Ran 36 tests in 1.987s / OK`。覆盖搜索、需办版本冲突、唯一绑定并发、快照、模型失败、重试、规则校验、真实 `tables.py` 调用、静态前端资源检查。

2. Reader `runtime/tests` 全量测试
   ```text
   TMPRUN=$(mktemp -d .../reader-test-XXXXXX)
   TMPDIR="$TMPRUN" PYTHONPATH=. /Users/zhou/Downloads/case\ fact/workbench-dev/venv/bin/python \
     -m unittest discover -s runtime/tests -p 'test_*.py' -v
   ```
   结果：`Ran 152 tests in 20.415s / FAILED (failures=3, errors=3, skipped=3)`。
   - 3 个失败：`test_invalidate_affected_cli_commits_transaction`、`test_smoke_cli_is_offline_and_api_test_requires_authorization`、`test_ocr_offline_smoke_and_resource_paths`。
   - 3 个错误：`test_module_level_imports_are_stdlib_or_local_only`、`test_invalidate_affected_lock_order`、`test_invalidate_affected_rolls_back_and_retries`。
   - 跳过：2 个 `LEGAL_FACT_RUN_SCALE=1` 规模测试、1 个 Windows 文件锁基线测试。
   - 其中 2 个 OCR smoke 失败来自当前 venv 缺少 `pypdfium2`/`Pillow`（输出：`依赖缺失：pypdfium2`）；`runtime/scripts/ocr/requirements.txt` 声明了这些依赖，`importlib.util.find_spec` 确认 `pypdfium2=False, PIL=False`，按环境依赖缺失记录，不直接判定为产品逻辑缺陷。

3. Reader 根 `tests` 测试（tables/archive）
   ```text
   TMPRUN=$(mktemp -d .../reader-root-tests-XXXXXX)
   TMPDIR="$TMPRUN" PYTHONPATH=design/llm-collaboration/case-fact-reader \
     /Users/zhou/Downloads/case\ fact/workbench-dev/venv/bin/python -m unittest discover \
     -s design/llm-collaboration/case-fact-reader/tests -p 'test_*.py' -v
   ```
   结果：`Ran 14 tests in 0.419s / OK`。

4. Reader 失效脚本入口探针
   ```text
   /Users/zhou/Downloads/case\ fact/workbench-dev/venv/bin/python \
     design/llm-collaboration/case-fact-reader/runtime/scripts/invalidate_affected.py --help
   ```
   结果：入口导入阶段 `TypeError: unsupported operand type(s) for |: 'type' and 'NoneType'`，`exit=1`。

5. Workbench HTTP 入口探针（临时 DB、`CASE_FACT_PROCESSING_AUTOSTART=0`）
   ```text
   GET /api/health        -> 200 application/json
   GET /                  -> 200 text/html; charset=utf-8 (18372 bytes)
   GET /workbench         -> 200 text/html; charset=utf-8 (18372 bytes)
   GET /static/app.js     -> 200 text/javascript; charset=utf-8
   GET /api/cases?q=合测001 -> 200 application/json
   ```

6. 并发/状态探针（均为临时目录内独立 Python heredoc，使用合成 provider/fixture gateway/真实 tables.py）
   - 阻塞 build 后暂停：输出见 R-01（暂停后仍出现 `REV-000001 candidate`，`imported=1`）。
   - 取消需办后 POST resume：输出见 R-02 探针 A（`needed=False` 下继续跑完并产出 candidate）。
   - 被替代旧任务 resume：输出见 R-02 探针 B（旧快照 `SNAP-000001` 覆盖新快照 `SNAP-000002` 成为最新 candidate）。
   - 只读案件复核：输出见 R-03（needed/sync 403，review 200 sealed）。
   - 已被替代修订复核：输出见 R-03（`REV-000001` 从 superseded 变为 sealed，`REV-000002` 仍 candidate）。
   - 暂停期间新增材料后 sync：输出见 R-04（返回旧快照 2 条材料；第二次显式 sync 才出现新快照 3 条材料）。
   - 需办关闭直接 sync：输出见 R-05（`needed=False` 下任务完成并产出 candidate）。
   - 配置探针：输出见 R-07（settings=1 而 service=50；settings 脚本路径与 SkillRunner 路径不一致）。

## 三、未验证项与环境限制

- 未启动真实浏览器/Node 执行 DOM 交互；前端结论来自 `app/static/app.js` 代码核对、`tests/test_ui_static.py` 静态断言和 HTTP 探针。未验证真实点击、滚动、弹窗定位及浏览器兼容性。
- 未进行真实外部模型网关联网测试（按要求禁止）；`HttpModelGateway` 的网络行为未验证。
- 未读取真实案卷或验证真实工作台 HTTP 适配器。
- 未验证多进程/多 worker 同时运行同一 SQLite 的调度竞争；本次旧快照覆盖问题已在单 worker + 公共 resume 路径复现，不依赖多进程。
- `runtime/tests` 中 OCR 离线 smoke 与实时接口 smoke 因当前 venv 缺少 `pypdfium2`/`Pillow` 未通过，OCR 实际提取路径未验证；2 个规模测试与 1 个 Windows 文件锁测试按测试自身条件跳过。
- 未验证 Skill 外部人工复核完整链路（reader 的 `semantic_runtime` 批复审/全案定稿流程）在真实案卷上的表现；本次仅运行了仓库自带相关测试与合成夹具探针。
