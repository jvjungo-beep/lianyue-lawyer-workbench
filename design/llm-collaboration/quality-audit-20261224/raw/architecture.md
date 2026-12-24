# 架构独立审查（只读）

- 审查日期：2026-12-24
- 审查范围：
  - `design/llm-collaboration/case-fact-reader`（入口、脚本、runtime 契约与引用规则）
  - `design/llm-collaboration/case-fact-workbench`（A 侧适配、B 侧处理、API、前端静态资源）
  - `design/llm-collaboration/WORKBENCH_UI_SPEC.md`
  - `design/llm-collaboration/WORKBENCH_MVP_CONTRACT.md`
- 方法：通读范围内的实际文件；只读检查 `git status`/`git check-ignore`/`grep`；在临时目录运行只读验证脚本（不修改仓库文件）；运行现有测试（环境缺少 `fastapi`，见文末未验证项）。
- 发现数：14 项（高 4、中高 1、中 7、低 2）。
- 说明：`WORKBENCH_MVP_CONTRACT.md:22,31-35` 明确首版只用合成工作台/确定性模型替身，完整 v2 语义运行时、真实工作台 API 仅做适配边界；因此“未实现全案跨批汇总/真实权限/工作台事件”等 MVP 明确排除项不计为发现，只作为未验证边界记录。

## 发现

### F1 [高] “同步变更”绕过需办门禁，可在未勾选需办或取消需办后启动模型处理

- 问题：A 侧 `POST /api/cases/{case_id}/sync` 只校验 `can_edit`，不校验 `needed`；B 侧 `sync_case()` 直接进入 `_sync_or_start()`，后者也没有检查需办状态。只要案件存在已完成材料，`_sync_or_start()` 就会创建快照、任务和 `prepare/model/build` 单元并交给 worker 执行。
- 证据：
  - `case-fact-workbench/app/api/cases.py:286-308`：仅检查 `can_edit` 后调用 `service.sync_case(case_id)`。
  - `case-fact-workbench/app/processing/service.py:2069-2071`：`sync_case()` 直接调用 `_sync_or_start(case_id, "sync")`。
  - `case-fact-workbench/app/processing/service.py:1877-2030`：`_sync_or_start()` 全程无 `needed`/`cancel_requested` 门禁。
  - `case-fact-workbench/app/processing/service.py:1766-1810`：`_create_snapshot_and_job_tx()` 对 `scan_status == completed` 的材料无条件建任务和单元。
  - `case-fact-workbench/app/static/app.js:1167`：“同步变更”按钮仅按 `canEdit/busy` 禁用，与是否需办无关。
  - `case-fact-workbench/tests/test_processing.py:761-808`（快照同步测试直接在未调用 `start_for_case`/未设置需办的情况下 `service.sync_case("WB-K17")` 并执行模型处理）说明这是当前实现行为而非测试遗漏。
  - 只读验证脚本输出：`SYNC_WITHOUT_NEEDED job= queued needed_calls= {}`、`SYNC_JOB_AFTER_DRAIN= completed revision= REV-000001`。
- 严重程度：高。
- 影响：违反 `WORKBENCH_UI_SPEC.md:311-319`（后台运行条件要求“模块需办开启”）和 `:207-212`（取消需办停止自动处理）；取消需办后的案件可被“同步变更”或直接调用 `sync_case` 重新拉起模型调用并计费，`needed=false` 不再能阻止自动处理。
- 建议方向：把“变更检测/快照预览”和“领取执行”拆开；B 侧 `sync_case` 及 `_sync_or_start` 在创建可执行任务前统一校验需办与取消标记（或由 A 明确只在 needed=true 时触发），并补“未需办/已取消状态下 sync 不产生模型单元”的测试。
- 已验证：上述代码行、既有测试语义、临时目录脚本实测。
- 未验证：真实 HTTP 服务与真实模型调用下的表现；多进程/多 worker 下的并发行为。

### F2 [高] 需办、唯一绑定、处理任务跨两套 SQLite 与多次提交，无一致性保证或补偿

- 问题：一次“勾选需办”依次在适配层 DB 提交 `needed_subscriptions`、提交 `case_bindings`，再在 B 侧 processing DB 内创建快照/任务；三段落各自独立事务，没有 outbox、重试幂等键或对账修复。任一段失败后状态可能分裂，且 `state_version` 已推进，客户端按原版本重试只会得到 409。
- 证据：
  - `case-fact-workbench/app/api/cases.py:268-283`：先 `state.set_needed(...)`，再 `state.get_or_create_binding(...)`，最后 `_invoke_processing("start_for_case"...)`；三次调用顺序执行、异常不补偿。
  - `case-fact-workbench/app/case_state.py:156-227`：`set_needed()` 自带独立连接和 `BEGIN IMMEDIATE` 事务并推进 `state_version`。
  - `case-fact-workbench/app/case_state.py:92-131`：`get_or_create_binding()` 是另一独立事务。
  - `case-fact-workbench/app/processing/service.py:1867-1872`：`_case_and_binding()` 又调用一次 `get_or_create_binding()`，再在 `:1882-2030` 的 processing DB 事务中建任务。
  - `case-fact-workbench/app/db.py:42-45` 与 `app/settings.py:81-86`：适配层 DB 路径来自 `WORKBENCH_DB_PATH` 等；`app/processing/storage.py:154-177` 另算 processing DB 路径（可以是 `*_DATA_DIR/processing.sqlite3` 或 `WORKBENCH_DB_PATH` 同级的 `processing.sqlite3`），两库无外键/事务联合。
- 严重程度：高。
- 影响：若 `start_for_case` 或绑定创建抛错，会出现 `needed=true` 但无任务/无绑定；若取消需办时 `cancel_for_case` 失败，会出现 `needed=false` 但任务仍在跑。`cases.py:271-279` 的乐观版本校验会阻止用同一 `expected_version` 直接重试，必须人工刷新版本，且缺少自动修复路径。
- 建议方向：明确单一事实源或引入轻量 saga/outbox：记录待执行命令（带幂等键）并由后台补偿执行；或把需办与任务创建放入同一 DB 事务并让 A 侧记录由 B 侧写入/投影；提供“按当前需办状态重建任务”的对账命令与测试。
- 已验证：上述代码行；临时验证脚本中 `sync` 直接创建独立 processing DB 成功（说明分库路径真实生效）。
- 未验证：未注入失败点实测“needed=true 无 job”的 HTTP 返回；未验证多进程下 SQLite 锁竞争后的分裂状态。

### F3 [高] 暂停/取消时在途单元在服务重启后永不回收，恢复后任务卡住

- 问题：`_recover_interrupted()` 只扫描 `jobs.state = 'running'` 的任务并重置其中 `running` 单元；但 `pause_job()`/`cancel_for_case()` 可在某单元已 `running` 时把 job 改成 `paused`。此时若进程崩溃/重启，该 paused job 的 `running` 单元不会被重置；再 `resume_job()` 会把 job 改回 `queued`，但 `_claim_next_unit()` 只会领取 `pending` 单元，依赖该 running 单元的 `build` 永远不 ready，任务停留在 queued/running 状态。
- 证据：
  - `case-fact-workbench/app/processing/service.py:431-449`：`SELECT job_id FROM jobs WHERE state = 'running'`，只处理 running job。
  - `case-fact-workbench/app/processing/service.py:615-633`：领取单元时先把 unit 置 `running`、job 置 `running`。
  - `case-fact-workbench/app/processing/service.py:2088-2104`（暂停）与 `:2042-2067`（取消）只改 job 状态，不改在途 unit；`_pause_job` 专门允许 `running` 状态进入 `paused`。
  - `case-fact-workbench/app/processing/service.py:2109-2126`：`resume_job()` 把 paused job 置回 `queued` 并调用 `_refresh_job_tx()`。
  - `case-fact-workbench/app/processing/service.py:1302-1356`：`_refresh_job_tx()` 只统计 pending/failed，忽略 running 单元；`_claim_next_unit()` `:535-587` 只遍历 `state == 'pending'` 单元，`build` 依赖含 running 单元时永不满足。
  - 只读验证脚本输出：`CLAIMED= model M1 running`、`AFTER_CANCEL job= paused`、`AFTER_RESTART unit_states= [('prepare','completed'), ('model','running'), ('prepare','pending'), ('model','pending'), ('build','pending')]`、`AFTER_RESUME job= queued`、`FINAL ... ('model','running') ... ('build','pending') job= queued`。
  - 现有测试 `tests/test_processing.py:534-585` 只在单元之间暂停后重启，未覆盖“在途单元运行时暂停+重启”。
- 严重程度：高。
- 影响：服务重启/发布后，暂停或取消需办时正在执行的单元成为孤儿；用户点“继续”后任务永久卡在 queued，期间 worker 的 `_has_runnable_jobs_locked()` 仍因存在 pending 的 `build` 单元判定有可运行任务，`_claim_next_unit()` 却返回 None，`_worker_loop`（`service.py:451-466`）可能持续空转。
- 建议方向：启动恢复时按 unit 维度恢复所有 `running` 单元（无论所属 job 是否 paused，或把 paused job 的 running 单元转为 pending 并记录中断），并加测试覆盖“claim 单元 → pause/cancel → 重启 → resume → drain 完成”；同时给 `_worker_loop` 加无可领取单元的退避/条件等待，避免空转。
- 已验证：代码路径与临时验证脚本实测。
- 未验证：真实多线程 worker 空转的 CPU 观测；真实进程 kill/restart 的时序。

### F4 [高] 按“姓名+身份”自动合并人物且覆盖同事件行动，违反 case-fact-reader 身份规则并丢数据

- 问题：B 侧在构建两表前调用 `_merge_duplicate_people()`，对 `(name, role)` 完全相同的跨材料人物自动合并，且合并事件 actions 时直接 `actions[target] = action` 覆盖同键；而 case-fact-reader 明确禁止按姓名/频次/角色自动合并人物，要求同名人员确认前分开。
- 证据：
  - `case-fact-workbench/app/processing/service.py:235-264`：`identity = (person.get("name"), person.get("role"))`；`target = identity_to_key.get(identity)` 自动合并且保留首次出现的显示名/身份；`:257-262` 遍历事件 actions 执行 `actions[target] = action`，两个人同键时后者覆盖前者。
  - `case-fact-workbench/app/processing/service.py:1104`：`_execute_build()` 在渲染前无条件调用 `_merge_duplicate_people(merged)`。
  - `case-fact-reader/references/person-identity-rules.md:2-4,10`：不按出现频次或编辑距离自动合并；只有统一社会信用代码/身份证号/同一原件/可靠身份资料/用户确认才合并；不同批次同名人员确认前分开。
  - `case-fact-reader/runtime/workflow.md:93,99`：不按频次、相似度或角色猜测合并人物；姓名用字差异按原文保留待核，不自动合并。
  - 只读验证脚本输出：`MERGE_RESULT people_keys= ['P1'] actions= {'P1': '收款'}`（事件中 `P1=签约` 被 `P2=收款` 覆盖，且另一个同身份人物被合并掉）。
- 严重程度：高（语义正确性与跨模块规则违约）。
- 影响：不同材料中同名的两个不同主体（如两个“王总/经办人”或不同自然人）会被静默合并为同一人；同一事件中两人的不同行动会丢失一项，人物关系表的“参与事项/出处”随之错误，且没有任何待核提示。`tables.py check` 只能检查结构，无法发现该语义错误。
- 建议方向：删除无条件自动合并；除非有明确身份依据或用户确认（对应 reader 规则/身份候选机制），否则保持独立人物键并在 notes 中列出同名待确认候选；若未来做确认合并，actions 合并必须保留多项（列表合并），不得覆盖。
- 已验证：代码、reader 规则文件、临时验证脚本。
- 未验证：真实模型输出下的具体合并概率；与完整 v2 人物身份候选机制的集成（MVP 未接入）。

### F5 [中高] 复核/封存/导出边界不严：可封存已 superseded 修订、未封存候选可直接导出

- 问题：`review_revision()` 只按 `revision_id` 查行，不校验修订状态是否为 `candidate`/是否已被 `superseded`，任意旧修订都能被改为 `sealed`；`get_export()` 不要求已复核封存，`export` API 与前端按钮对 `candidate` 修订同样开放；已封存修订再次提交复核时直接返回成功但不校验复核人是否一致。复核/导出接口也没有权限校验（见 F12）。
- 证据：
  - `case-fact-workbench/app/processing/service.py:2208-2250`：只判断 `reviewer`/`confirmation` 与 `sealed==1`；无 `status` 条件；`UPDATE revisions SET status='sealed'... WHERE revision_id = ?`。
  - `case-fact-workbench/app/processing/service.py:1436-1441`：新修订生成时把同案 `status='candidate'` 的旧修订置为 `superseded`；旧修订行仍可被 `review_revision` 命中。
  - `case-fact-workbench/app/processing/service.py:2252-2267`：`get_export()` 只要找到修订就返回 markdown，不检查 `sealed/status`。
  - `case-fact-workbench/app/api/results.py:37-49`：导出接口直接返回 `get_export` 结果；`:25-34` 复核接口无权限/状态区分。
  - `case-fact-workbench/app/static/app.js:1777-1782`：导出按钮仅按 `!hasRevision || state.exporting` 禁用，候选未复核也可导出；提交复核按钮禁用逻辑只看 `sealed`。
  - `WORKBENCH_UI_SPEC.md:22,497,744-749`：人工复核是发布与封存的必要边界；`WORKBENCH_MVP_CONTRACT.md:19,176-179` 流程为复核定稿后导出。
- 严重程度：中高。
- 影响：未复核候选可直接作为 Markdown 交付；已被新修订取代的旧候选仍可被封存，破坏“当前有效修订/历史版本”状态机与审计可信度；重复提交不同复核人时保留旧记录却返回成功，易误导。
- 建议方向：明确“可导出”策略（至少 UI/API 以封存为默认，候选仅显式预览）；`review_revision` 校验 `status == 'candidate'` 且属于当前非 superseded 修订、已封存时校验同一复核人/幂等返回；导出记录使用修订 ID 而非隐式 latest。
- 已验证：代码行与状态转换路径静态核对；未运行真实 HTTP 复核/导出测试（缺 fastapi）。
- 未验证：端到端浏览器下载与并发复核场景。

### F6 [中] 需办 effective_state 只在勾选时计算一次，且前端优先采用它，真实任务状态被遮蔽

- 问题：A 侧 `set_needed(..., True)` 时调用一次 `_effective_state_for_needed()` 写入 `monitoring` 或 `waiting_material`，之后 B 侧任务进入 queued/running/paused/partial_failed/completed 都不会回写该字段；前端 `neededSummaryForCase()` 先取 `info.effective_state`，再考虑 `job.state`/`processing_status`，所以需办勾选后标签长期停留在“需办·监控中/等待案卷”，无法反映运行、暂停、失败或模型上限暂停。
- 证据：
  - `case-fact-workbench/app/case_state.py:79-90,185-188`：仅根据材料页数返回 monitoring/waiting_material，勾选时写入一次。
  - `case-fact-workbench/app/processing/service.py:2218-2224`（review）与 `:2088-2104`、`:2128-2167`、`:592-613` 等只更新 processing DB 的 `jobs`，没有更新 `needed_subscriptions`。
  - `case-fact-workbench/app/api/cases.py:111-121`：`_derive_processing_status` 优先 job state，但这是另一个字段；`needed` 对象仍保留旧 `effective_state`。
  - `case-fact-workbench/app/static/app.js:355-397`：`const statusRaw = info.effective_state || ...`，`info.effective_state` 非空时完全忽略 `processing_status`/`job.state`。
  - `WORKBENCH_UI_SPEC.md:217-224,323-329`：需办标记与后台任务/成果状态分离展示，且需办显示“整理中/已暂停/需处理”等真实状态。
- 严重程度：中。
- 影响：用户看到“需办·监控中”（成功色）但后台实际已失败、暂停或达到模型上限，状态误导；搜索行与详情页都受影响，运维无法仅凭需办标签发现异常。
- 建议方向：把需办有效状态改为由 job 状态派生（查询时合并或由 B 更新）；前端展示时优先取 job 的实时 state，再回退 effective_state；补状态映射测试。
- 已验证：代码与前端逻辑静态核对。
- 未验证：未启动浏览器/HTTP 接口实测渲染结果。

### F7 [中] 每案模型任务上限按生命周期累计并计入失败尝试，retry 后立即再次暂停

- 问题：领取模型单元前的上限检查统计的是该案件 `model_tasks` 中 `state != 'reused'` 的全部行数，包含历史 job、失败尝试和被重试替换的旧 model_task；`retry_job()` 只把单元改回 pending/queued，不重置计数也不改变上限。达到上限后任务被暂停 `pause_reason='model_task_limit'`，点“重试”会在下一次领取时立刻再次触发同一暂停，系统没有恢复路径。
- 证据：
  - `case-fact-workbench/app/processing/service.py:592-613`：`SELECT COUNT(*) ... FROM model_tasks WHERE case_id = ? AND state != 'reused'`；`>= self.max_model_tasks_per_case` 时更新 job 为 `paused`、`pause_reason='model_task_limit'`。
  - `case-fact-workbench/app/processing/service.py:840,927-941,1380-1410`：每次执行模型单元都分配新 `MT-*` 并插入一条 model_tasks（失败也插入，旧记录保留）。
  - `case-fact-workbench/app/processing/service.py:2128-2167`：`retry_job()` 不清理/放宽计数，仅改单元和 job 状态。
  - 只读验证脚本输出（两材料、上限 1）：`LIMIT after drain= paused model_task_limit`、`LIMIT after retry= paused model_task_limit`。
  - 现有测试 `tests/test_processing.py:885-908` 只断言首次暂停，未测试 retry/后续任务恢复。
- 严重程度：中。
- 影响：限额达到后案件永久卡在暂停态，UI 的“重试”无效（且 `isJobRetryable` 只对 partial_failed/failed/blocked 开放，用户甚至看不到重试按钮，需手工改库）；失败请求也消耗案件配额，与“每案模型任务上限”作为运行保护的意图不符。
- 建议方向：区分“模型任务数/尝试次数”，按 job 或配置版本计数或提供预算周期/管理员重置入口；达到上限时返回明确 `blocked/paused` 语义并在 UI 展示恢复条件；重试成功或失败不应重复占用配额，除非策略如此且需在 UI/契约说明。
- 已验证：代码与临时验证脚本。
- 未验证：真实模型调用的失败重试计费场景；前端在 `model_task_limit` 状态下可执行操作的实际渲染。

### F8 [中] 模型幂等键只生成不落库查询，重启/重复领取会重复调用模型网关

- 问题：`_execute_model()` 计算了 `idempotency_key` 并写入 request，但仓储层没有按该键查询/复用已完成草稿；每次执行都新分配 `model_task_id`，在调用 `gateway.generate()` 后才随单元完成写入 `model_tasks`。若进程在模型调用期间崩溃（`_recover_interrupted` 会把 running 单元重置为 pending 重跑），或同一任务被重复领取，会再次请求模型。
- 证据：
  - `case-fact-workbench/app/processing/service.py:840`：先 `model_task_id = self._allocate_id("MT")`。
  - `case-fact-workbench/app/processing/service.py:862-871,901`：构造 `idempotency_key` 并放入 request。
  - 仓库内仅这两处出现 `idempotency`：`grep -n "idempotency" app/processing/service.py` 只输出 `862`、`901`；无按 key 查询、无去重判断。
  - `case-fact-workbench/app/processing/service.py:957-962`：直接 `self.gateway.generate(request)`；结果到 `_finish_unit()` `:1380-1410` 才写库。
  - `case-fact-workbench/app/processing/service.py:431-449`：重启恢复把 running 单元置回 pending，导致重新执行。
  - `WORKBENCH_UI_SPEC.md:401-419,735-738` 要求重复模型任务复用已完成草稿、不重复计费，来源摘要/配置匹配时幂等。
- 严重程度：中。
- 影响：崩溃恢复或重复领取会重复调用外部模型并产生费用/限流；无法保证“重复模型返回只接收一次有效导入”的幂等语义；审计上也只能看到多条 MT 记录而无法关联为同一幂等任务。
- 建议方向：在调用前持久化 `queued/running` 的 model_task 及 idempotency_key，并在执行入口按 key/source_digest/config_version 查已有 completed 响应直接复用；或把草稿缓存作为模型调用结果的第一落点，失败重试仅在无成功响应的前提下重发。
- 已验证：代码、grep 输出与恢复逻辑。
- 未验证：未实际 `kill` 进程制造“调用中崩溃”的重复调用计数（脚本未 mock 慢网关）；多 worker 重复领取的并发实测。

### F9 [中] 暂停状态下“同步变更”被忽略或另起任务，未按后续快照排队处理

- 问题：当存在活动快照且其任务为 `paused`（非 `cancel_requested`）时，`_sync_or_start()` 即使检测到材料清单 digest 已变化，也直接返回旧 snapshot/job，不创建新快照或待处理记录；用户点击同步看到成功但变更未排队。若暂停的是 `waiting_material` 且 `snapshot_id IS NULL`，同步到新完成材料时会因为只查找 `state='waiting_material'` 的旧 job 而新建第二个 job，忽略原暂停任务。
- 证据：
  - `case-fact-workbench/app/processing/service.py:1950-2003`：`active_snapshot` 存在时，只有 `active_job.state == 'paused' AND cancel_requested == 1` 才 supersede；其余 paused 情况走 `:1997-2003` 直接返回旧 snapshot/job。
  - `case-fact-workbench/app/processing/service.py:2097`：`_pause_job` 允许 `waiting_material` 进入 `paused`。
  - `case-fact-workbench/app/processing/service.py:2005-2019`：无活动快照时只查 `state='waiting_material' AND snapshot_id IS NULL` 的 job，找不到 paused 旧 job 就新建快照和 job。
  - `case-fact-workbench/app/static/app.js:1541-1565`：同步成功提示只根据返回的 snapshot/job，不检查 digest 是否变化，会向用户显示“已同步案卷变更”。
  - `WORKBENCH_UI_SPEC.md:207-212,257-269`：暂停保留需办并继续接收/排入后续快照；手动同步不改变正在处理批次输入清单，后续快照排队。
- 严重程度：中。
- 影响：暂停期间新增/变更的材料在用户点击“同步变更”后无声丢失，恢复后仍处理旧快照；或产生第二个任务绕过暂停状态，形成同案多任务并行/状态不确定。
- 建议方向：暂停时记录待处理变更（pending snapshot/变更游标）并在响应中返回 pending 状态；恢复时按需创建新快照；统一按“活动快照/最新快照”解析 job，避免 `snapshot_id IS NULL` 特殊查询遗漏 paused job；补暂停中同步的测试。
- 已验证：代码路径静态核对。
- 未验证：未写脚本复现 paused waiting job 的重复 job；真实前端点击“同步变更”的展示（缺浏览器/HTTP 依赖）。

### F10 [中] retry 在已关闭快照上重跑并重置已完成 build，快照生命周期与活动唯一性失配

- 问题：任务进入 `completed/partial_failed` 时 `_refresh_job_tx()` 会把快照置 `state='closed', active=0`；但 `retry_job()` 允许对 `partial_failed`（以及 `completed` 若存在 failed/skipped 单元）重新执行，并把所有 `failed/skipped` 单元置 pending、还额外把 `completed` 的 `build` 单元也置 pending，却没有把快照恢复为 active 或新建快照。重试任务在一个 closed 快照上跑，期间如果外部调用 sync，会因无 active 快照而创建新的活动快照/任务，造成旧快照重试与新快照任务并存，违背“同案同一时间只有一个活动自动接入批次/快照串行”的约定。
- 证据：
  - `case-fact-workbench/app/processing/service.py:1351-1356`：`state in ("completed","partial_failed")` 时 `UPDATE snapshots SET state='closed', active=0 WHERE snapshot_id=? AND active=1`。
  - `case-fact-workbench/app/processing/service.py:2139-2165`：`retry_job()` 重置 failed/skipped 及 `kind='build' AND state IN ('completed','failed','skipped')`，只更新 job 为 queued，不触碰 snapshots。
  - `case-fact-workbench/app/processing/service.py:1950-2019`：sync 发现无 active snapshot 就新建 snapshot/job。
  - `WORKBENCH_UI_SPEC.md:259-267,347,405-411`：单案同一时间只有一个活动自动接入批次，后续快照排队；快照有明确生命周期状态。
- 严重程度：中。
- 影响：重试期间快照状态与实际执行不一致；可能与同步产生的新快照任务并行处理，两任务都生成 revision 并互相 `superseded`，最后结果取决于 rowid/时序；重试失败后快照状态也不再反映最新尝试。
- 建议方向：定义重试快照语义：要么在同一活动快照上重试（需先独占/恢复 active 状态并禁止并发新快照），要么创建新的 retry 快照并保留旧快照历史；补“partial_failed → retry → 期间 sync”的测试。
- 已验证：代码路径与现有 retry 测试语义（`tests/test_processing.py:600-653` 仅顺序 retry，无期间 sync）核对。
- 未验证：未实际复现双任务并发生成 revision 的数据库时序；真实 worker 并发下表现。

### F11 [中] 配置与持久化边界分裂：settings 多项配置未被 B 消费，双方各自解析环境变量和数据库路径

- 问题：`app/settings.py` 暴露了 `tables_script`、`max_model_tasks_per_case`、`model_gateway`、`model_base_url`、`model_name`、`runtime_dir` 等配置，但 B 侧完全不使用这些字段：`SkillRunner` 自己读 `CASE_FACT_TABLES_SCRIPT` 或硬编码路径；`ProcessingService` 自己读 `CASE_FACT_MAX_MODEL_TASKS_PER_CASE` 且始终实例化 `FixtureModelGateway()`；`storage.resolve_processing_db_path()` 自己寻找环境变量并尝试读取 `app_settings.DATA_DIR/WORKBENCH_DATA_DIR/...`（settings.py 中并不存在这些属性）。此外 `runtime_dir` 未被任何代码引用；processing DB 默认为 `case-fact-workbench/data/processing.sqlite3`，与适配层 `var/workbench.sqlite3` 分离，本地仓库已存在运行生成的 `data/processing.sqlite3`（已 gitignore）。
- 证据：
  - `case-fact-workbench/app/settings.py:57-63,89-121`：定义 `runtime_dir/tables_script/max_model_tasks_per_case/model_gateway/model_base_url/model_name` 及对应 `WORKBENCH_*` 环境变量。
  - `grep -rn "get_settings\|runtime_dir\|tables_script\|max_model_tasks_per_case\|model_gateway\|model_base_url" case-fact-workbench/app` 输出显示 `settings.py` 之外只有 `db.py/main.py/workbench/*` 使用 `settings`，processing 目录无任何读取；processing 仅出现 `max_model_tasks_per_case` 自身实现与配置记录。
  - `case-fact-workbench/app/processing/skill_runner.py:25-34`：只认 `CASE_FACT_TABLES_SCRIPT`，否则按 `parents[3]` 拼路径，不读 `WORKBENCH_TABLES_SCRIPT`/`WORKBENCH_SKILL_ROOT`。
  - `case-fact-workbench/app/processing/service.py:341-350`：`gateway or FixtureModelGateway()`；仅读 `CASE_FACT_MAX_MODEL_TASKS_PER_CASE`。
  - `case-fact-workbench/app/processing/service.py:408-416`：`configuration_versions` 写入 `max_model_tasks_per_case` 但不影响任务幂等键（`:418-426` 只用 skill/prompt/model_profile）。
  - `case-fact-workbench/app/processing/storage.py:138-177`：属性探测与多个 env 名（`CASE_FACT_PROCESSING_DB`、`WORKBENCH_DATA_DIR`、`WORKBENCH_DB_PATH`…），与 `settings.get_settings()` 路径规则不同。
  - `git check-ignore -v design/llm-collaboration/case-fact-workbench/data/processing.sqlite3` 输出 `.gitignore:28:*.sqlite3 ...`，`ls -la data/` 显示本地存在 `processing.sqlite3`（114688 字节）。
- 严重程度：中。
- 影响：部署/集成方按 settings 文档设置 `WORKBENCH_TABLES_SCRIPT`、`WORKBENCH_MODEL_GATEWAY`、`WORKBENCH_MAX_MODEL_TASKS_PER_CASE` 不会生效，容易误以为已切换真实模型或真实 Skill 路径；两套 DB 路径解析在测试/部署中可能落到不同目录；`runtime_dir` 死配置增加误解。
- 建议方向：让 `ProcessingService`/`SkillRunner`/`Storage` 从统一 `Settings` 注入配置（含 gateway 工厂）；明确一个 DB 路径规则并在测试中校验；删除或实现未使用的 settings 字段，避免两套环境变量名。
- 已验证：grep 输出、代码行、`ls`/`git check-ignore`。
- 未验证：未在真实部署中以这些环境变量启动服务验证实际加载结果。

### F12 [中] B 侧写接口缺少权限校验与操作人/审计记录，与 UI SPEC 权限边界不一致

- 问题：A 侧 `update_needed`/`sync_case` 校验 `can_edit`，但 B 侧 `pause/resume/retry`、复核、导出接口不接收请求用户、不检查案件是否只读/归档，也不记录操作人/时间（复核除外只记录 reviewer 字符串）。服务层公开方法同样可直接调用。UI SPEC §4 与 §13.2 要求写接口鉴权、权限校验、幂等和审计；MVP 契约未细化权限实现，但当前边界使只读案件可通过 B 接口改变任务状态/封存修订。
- 证据：
  - `case-fact-workbench/app/api/jobs.py:23-44`：pause/resume/retry 无 `Request`/用户参数、无权限判断。
  - `case-fact-workbench/app/api/results.py:17-50`：export/get_tables/review 无权限校验；review 只取 body 中的 `reviewer/confirmation`。
  - `case-fact-workbench/app/processing/service.py:2088-2250`：暂停/恢复/重试/复核方法无 actor 参数（仅 `review_revision` 记录 reviewer，无 case permission 读取）。
  - `case-fact-workbench/app/api/cases.py:262-264,288-290`：只有 needed/sync 检查 `case.get("can_edit")` 并在 403 返回。
  - `WORKBENCH_UI_SPEC.md:130-145,643`：写接口均需鉴权、权限校验、幂等处理和审计；只读/归档案件修改类动作关闭。
  - `WORKBENCH_MVP_CONTRACT.md:149-180`：HTTP 契约只列出 B 接口路径，未定义权限校验实现，属 MVP 与 UI SPEC 的契约缺口。
- 严重程度：中。
- 影响：只读案件（如 fixture `WB-K19`）虽在 A 侧禁止改需办，仍可通过 `/api/jobs/{id}/pause`/retry、`/api/revisions/{id}/review` 修改任务/封存状态；审计只能看到复核人，无法追溯谁暂停/恢复/重试/导出。
- 建议方向：在 B 路由统一注入当前用户/案件上下文并调用适配层权限校验；为暂停/恢复/重试/复核/导出记录 actor 与时间；明确 MVP 中哪些接口先占位但必须拒绝只读案件。
- 已验证：路由/服务代码静态核对。
- 未验证：未构造只读案件 HTTP 请求实测 200/403（缺 fastapi 运行环境）；真实工作台鉴权系统未接入。

### F13 [低] A/B 公共接口靠“方法名探测”耦合，契约外方法承担状态查询；读请求会懒启动 B 服务

- 问题：A 侧不按契约直接调用 B 的固定查询接口，而是用候选方法名列表逐个 `getattr` 试探（`get_current_job`、`get_case_job`…），目前仅因 B 恰好实现 `get_latest_job_for_case`/`get_latest_result_for_case` 才工作；`get_case_status()` 未被使用。同时 `search_cases()`/`overview()` 的每次读取都会调用 `_optional_processing_service()`，在首次读取时实例化 `ProcessingService`（默认 autostart 会启动后台 worker 线程并初始化 processing DB），让 A 侧只读列表查询隐式依赖 B 侧运行时。
- 证据：
  - `case-fact-workbench/app/api/cases.py:59-108`：`_optional_case_lookup` 维护 6 个名称的候选列表并 `getattr`/调用；`:173-185` 搜索逐条调用 `_current_job`/`_current_result`；`:195-205` overview 同样调用。
  - `case-fact-workbench/app/processing/service.py:2269-2302`：实际提供 `get_case_status`、`get_latest_job_for_case`、`get_latest_result_for_case`，其中 `get_case_status` 无调用点（grep 输出仅定义处）。
  - `case-fact-workbench/app/processing/service.py:2310-2328`：`get_processing_service()` 首次调用默认 `CASE_FACT_PROCESSING_AUTOSTART=1` 创建 `ProcessingService(start_worker=True)` 并从 `_recover_interrupted()`/线程启动进入运行态。
  - `case-fact-workbench/app/api/cases.py:26-38`：`_optional_processing_service()` 动态导入并 `get_processing_service()`；`WORKBENCH_MVP_CONTRACT.md:181-188` 只承诺 `start_for_case/cancel_for_case/sync_case` 三个同步服务接口，未定义状态查询接口。
- 严重程度：低（当前功能可用，但契约脆弱/隐式生命周期）。
- 影响：后续 B 侧重命名或返回结构变化会静默导致搜索结果 `job/result` 为 `None`（`_optional_case_lookup` 找不到方法直接返回 None）；仅查看搜索页可能意外启动 worker 和创建 processing DB，影响部署资源与测试隔离。
- 建议方向：在 MVP 契约中补固定状态查询接口（或让 A 只读投影由 B 提供明确的 `get_case_summary(case_id)`）；用显式协议/版本字段而不是方法名探测；将 worker 启动绑定应用生命周期/lifespan 而非读请求。
- 已验证：代码、grep 输出与 `WORKBENCH_MVP_CONTRACT.md` 行。
- 未验证：动态导入在不同分支/缺少可选依赖时的实际异常路径；真实服务多 worker 启动行为。

### F14 [低] 前端/测试与契约漂移：主题色断言偏离 MVP 契约，搜索结果取消需办确认读不到 job

- 问题：UI 静态测试断言了另一套配色（`#17243a/#b42343/#f9edf0`）而非 `WORKBENCH_MVP_CONTRACT.md` 规定的 `#18374B/#026965/#E8F6EF`；同时 `toggleNeeded()` 在搜索结果行取消需办时尝试读取 `caseObj.job`，但 `/api/cases` 返回的搜索项只含 `needed/processing_status/result_status`，不含 `job`，导致运行中案件也进入“通用取消”提示分支而非“取消需办将暂停当前后台任务”提示。
- 证据：
  - `case-fact-workbench/tests/test_ui_static.py:66-74`：断言 `#17243a/#b42343/#f9edf0` 及 `--navy: #17243a`、`--teal: #b42343`。
  - `WORKBENCH_MVP_CONTRACT.md:200-202`：要求深蓝 `#18374B`、青绿 `#026965`、浅绿 `#E8F6EF`。
  - `case-fact-workbench/app/static/app.js:871-879`：`const caseObj = fromDetail ? state.overview : state.cases.find(...)`；`:875-876` 读取 `caseObj.job` 判断 active。
  - `case-fact-workbench/app/api/cases.py:176-192`：搜索项仅加入 `needed`、`processing_status`、`result_status`，不包含 `job`；`WORKBENCH_MVP_CONTRACT.md:154-155` 搜索返回也未定义 `job` 字段。
- 严重程度：低。
- 影响：主题与验收契约不一致，后续按契约验收会失败或需改测试；搜索页取消运行中任务时提示文案不准确（操作本身仍会调用 API 取消），影响用户对“当前后台任务会被暂停”的认知。
- 建议方向：确认品牌主题是否正式变更并同步更新契约/测试；搜索项增加可供 UI 使用的 `job` 摘要或直接按 `processing_status` 判断 active，补前端静态/接口字段一致性测试。
- 已验证：代码、测试、契约行。
- 未验证：未运行浏览器验证提示文案与视觉主题（无 Node/无 fastapi 环境）。

## 未验证项与执行记录

1. 测试命令：`cd design/llm-collaboration/case-fact-workbench && python3 -m unittest discover -s tests -v`
   - 结果：`Ran 11 tests`，`tests/test_ui_static.py` 8 项通过；`test_cases`、`test_integration`、`test_processing` 在导入阶段失败：`ModuleNotFoundError: No module named 'fastapi'`（Python 3.9 环境未安装契约依赖）。因此除静态 UI 外，现有 Python 测试未能在本机完整执行。
2. 只读验证脚本（在临时目录创建临时 SQLite/artifact，不写仓库代码）已实际验证并作为 F1/F3/F4/F7 证据：
   - 未需办时 `sync_case` 产生 queued job 并完成生成 `REV-000001`；
   - 人物自动合并把两个同名同身份人物合并为一个且 `签约` 行动被 `收款` 覆盖；
   - 在途 model 单元运行中 cancel + 服务重启后单元仍为 `running`，resume 后 job 停在 `queued`、build 永远 pending；
   - `max_model_tasks_per_case=1` 首次暂停 `model_task_limit`，retry 后仍 `paused/model_task_limit`。
3. 未验证：
   - 真实 FastAPI/uvicorn HTTP 服务、浏览器端到端流程与前端轮询；
   - 真实工作台 HTTP API、真实模型服务、外部模型授权与预算；
   - 真实多进程/多 worker、并发暂停/取消/同步、进程强杀后的锁与恢复行为；
   - 完整 case-fact-reader v2 语义运行时/全案跨批汇总/历史版本/工作台事件同步（`WORKBENCH_MVP_CONTRACT.md:22,31-35` 明示为 MVP 适配边界，未纳入本次发现，但对齐 UI SPEC 时仍需补验）；
   - 只读案件通过 B 侧 `/api/jobs/*`、`/api/revisions/*` 的 HTTP 行为未实际发起请求验证（代码层确认无权限判断）。
