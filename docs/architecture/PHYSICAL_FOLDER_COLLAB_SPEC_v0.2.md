# 案件物理文件夹协作 Spec v0.2

> 2026-12-28 · 模块 3 · ZCode 首版实施稿 · 代码基线 `main@88aa441`（v0.189），对照 `feat/case-collab-spec@a2e3703`。本文取代[上一版 Spec](CASE_CENTERED_COLLAB_SPEC_v0.1.md)的权限模型和实施顺序。接口和验收样例供下一轮实施，本稿未改运行时。

## 1. 负责人已定的边界

**一个案件对应一个物理文件夹。谁同步到该文件夹，谁就默认享有同等读写权。** 我把甲案文件夹共享给 A，把乙案文件夹共享给 C，父目录不共享。我能看两案，A 能看甲，C 能看乙。A 可以办结我写的甲案任务，我也能接着 A 的日志补记。双方保留各自署名。

| 使用情形 | 工作台行为 |
| --- | --- |
| 仅我 | 文件夹未分享给别人。仍可在本案记录协作事项。将来共享会连同这些记录一起开放。长期私密内容只留本机私库 |
| 增加同步者 | 在坚果云共享整个案件文件夹。对方在本机登记该目录即可读写。同步到的原卷、附件、历史日志、旧任务和事件全部可见，无加入日期限制 |
| 减少同步者或拆分材料 | 在坚果云调整共享。需隔离时单独分享另一个目录或子目录，先核对父目录继承范围。只分享子目录不会连带取得父案记录。已下载、缓存或另存的副本无法远程收回 |

工作台只知道本机目录能否读写，不查询或推断坚果云 ACL，不显示“仅我可见”“已共享给某人”或“对方已收到”。文件系统拒写时按只读处理。没有主办、协办、管理员、独立只读角色或逐条授权。作者、操作人和负责人仅作责任记录。持有文件夹的人能从系统层改写文件，也能冒用署名。应用内只追加和冲突提示无法保证防篡改。

取消 v0.1 的中央账号、团队权限、案件参与人 ACL、邀请、转让、退出交接、限时外协及 D1–D4。搁置[工作日志框架](WORK_LOG_SYSTEM_FRAMEWORK_v0.1.md)的团队互读、协作组、LogV2 扩展与选择性导入。团队如保留仅作本地联系人分组，首版免做。`collab-server` 与 PostgreSQL 不接入、不改动。保留现存远程协议、V2 接管保护及 `personalSync/teamLogs/caseChannels/importEnabled` 四开关。

## 2. 首版只做单案协作面板

在桌面端“本案待办”和“办案工作日志”各放一个 **文件夹协作** 按钮，打开同一面板，对应选中“任务”或“日志”。打开、手动刷新、写入成功后只读本案。面板显示案名、当前署名、最近读取时间和异常。常驻提示“保存到本案文件夹。现在和以后同步此文件夹的人都能看到全部记录。”

- **任务**显示待办、已办和待核对。可新建、指定负责人、办结、重新打开，展开可看操作人和事件。任何同步者均可操作，办结和重开先列出对象与动作，再请用户确认。暂不做接手、改派、取消、评论和转日志。
- **日志**按办理日期倒序显示日期、署名、正文，可追加一条。写错时另写更正说明。首版所有人均无原地编辑、撤回或删除按钮。以后撤回也只追加事件，删除及其他破坏性动作必须列明对象并二次确认，永不物理删除共享记录。
- **首页与原入口**保留 `DailyCaseLog` 的个人记录、归口和未委托流程，首页计数、排期、原案页计数不合并文件夹记录，不跑全库汇总。全局任务面板及设置保留原按钮和配置，目录模式旁注“共享目录团队任务 · 与本案文件夹分开”。旧日志同步控件沿用原开关，注明写往原共享目录。设置沿用“我的署名”，不加团队或按案目录配置。
- **新面板只发布用户在此提交的内容**。个人日志、旧记录、草稿、未归口原文、消息和本机待办均不自动进入本案目录。新记录不进 `case_logs`、旧发送队列、全局任务、客户导出、备份导出、AI 上下文、OCR 或微信。不注册成案卷文档。案卷本身按用户选定的物理目录共享。

## 3. 定位本案和署名

1. **只收本机 `caseId`**。服务端按当前台账 `cases.id → cases.root_path` 取根 R（[db.ts](../../apps/server/src/db.ts#L63)，`getCaseRow(caseId)?.rootPath`）。`folder_path` 在 `documents` 表。不能接收前端路径，不能按案名、案号、父目录或全局任务反查。各机各自登记，路径、盘符和本机 ID 可不同。
2. **先核对，再进入**。检查挂载、普通目录、真实路径和现有案件身份。只读 `getPortableId`、已有 `_案件标识.md` 和 `_案件元数据.json` 中的可移植 ID。已有证据矛盾、损坏或有标识冲突副本就停写，交原案件管理入口核对。不使用或转发 `caseShareKey`，不创建标识、别名或绑定。协议需要的 `portableCaseId` 优先取盘上 ID，其次取既有本机绑定。它只作快照，不按它跨目录聚合。无可用 ID 时可读，提示先在原入口完成登记再写。
3. **移动与换案**。GET 返回本机 `rootRevision`，由当前台账、案 ID、规范化真实路径、目录文件标识和绑定生成，不含目录修改时间。写前重新解析并比对。移动后先在原入口重新定位，再刷新。旧页写入返回 409，绝不沿旧路径建案或把草稿自动投到新路径。同名案件仍按各自的 R 分开。
4. **复用本机署名**。[workAuthor.ts](../../apps/web/src/workAuthor.ts) 的 `useWorkAuthor` 提供选择，提交前再读 `readWorkAuthor()`，若与起草时不同则阻止本次提交。服务端按本机 `authorId` 查 `lawyers`，只取 NFC 姓名。首次写入按“本机台账 + 署名 ID”分配随机 `memberUuid`，映射单独保存在 `teamTodoPrivateRoot()` 下，跨案和重启复用。用 `person_` 加去连字符 UUID 作为 `personKey`。不按姓名或绝对路径生成。未设置可读，写时提示选择署名。切人、切案或关面板时隔离输入、重试键和迟到响应，旧请求保留原署名。
5. **同名分开**。显示“姓名 · UUID 短码”，重名时可展开完整 ID。另一设备独立设置产生独立署名，同步来的记录始终保留原 UUID，不凭同名合并。负责人默认为本人，可选本案已留下有效署名的人。尚未留名的 A 也可直接读写和办结。候选只表示历史署名，不能推定谁仍在同步，选择负责人也不会发出邀请。

## 4. 存储协议和复用点

**新增按案目录模式，和旧全局目录并存。** 不切换进程配置，不把 R 设为 `workLogRoot` 或 `todoRoot`。同一操作只有一个去向，失败也不转投另一模式。不搬、不补发、不合并旧数据。旧全局记录即使关联本案，也只有放在所分享目录内的文件才随该目录同步。

固定 B 为 `R/协作记录/工作台/v1/data`。业务目录均可见，只访问下列相对路径。业务文件位于案根以下第六层目录或更深，可避开基线 [caseProfileExtractor.ts](../../apps/server/src/caseProfileExtractor.ts#L177) 从案根向下五层的材料采样。深度只解决当前采样问题，不对其他磁盘工具提供隔离。

```text
B/
  authors/<memberUuid>/
    workbench-member.json
    .workbench-member.json
    logs/YYYY-MM/YYYY-MM-DD_log_<logId>.md
    events/<logId>/<operationId>.json        （兼容读，首版不发修订）
  tasks/
    items/todo_<uuid>.json
    events/workbench-events.json
    events/todo_<uuid>/event_<uuid>.json
```

- **署名目录自动建**。首次实际写任务或日志才在 `authors` 下建自己的 UUID 目录。普通标记存 `{memberUuid,name}`，姓名固定为本案首次署名快照。隐藏标记仅镜像 `{memberUuid}`，按 [member.ts](../../apps/server/src/modules/teamCollab/member.ts#L8) 的约定直接读取这两个文件名，不能依赖点文件同步。只枚举本案 `authors` 下的 UUID，调用 `readMemberUuid` 校验与目录一致。缺姓名显示短码，标记冲突或两份都缺时暂停写入。只往本人的目录追加日志，所有人都往公共任务目录追加操作。
- **日志**沿用 [logFiles.ts](../../apps/server/src/modules/teamCollab/logFiles.ts) 的 `LogChange` v1、`checkChange/publishChange` 和 YAML Frontmatter。创建时 `kind=create`、`parent=null`、`logId=operationId`，填署名、办理日期、服务器时间、正文、可移植 ID 和案名快照，`caseNumber` 可置空。以校验通过的目录构造临时 `TeamPerson`（`available` 和 `identityConfirmed` 均为真）供 `scanMember` 使用，按操作 ID 去重后调用 `latestChanges`。保留缺父、分叉和撤回保护，正文按文本展示。
- **任务**把 `B/tasks` 显式传给 [teamTodoStore.ts](../../apps/server/src/teamTodoStore.ts#L561) 的读写函数。复用 `schemaVersion=1`，初始 `status=pending`、`active=true`、`events=[]`、`source=workbench`，`recordedBy/assignee/operator` 均用 `personKey`，姓名从本案标记解析。创建文件只带 `portableCaseId` 快照，不落本机 `caseId`。沿用 `validateTeamTodoDueAt`，无明示日期不推算。`createTeamTodoItemRecord`、`appendTeamTodoEventRecord` 保留现有事件目录标记和排他发布。
- **只提取必要逻辑**。在 [teamTodoService.ts](../../apps/server/src/teamTodoService.ts#L625) 原处导出 `materializeStore`，封装 `withLock` 按目录串行执行，复用别名归并、事件去重、冲突状态和 `records.get(id).statusEventId`。勿直接调用 `createTeamTodo/addTeamTodoEvent/getTeamTodoOverview`，它们读取全局配置、发现成员或转入远程。禁止将文件中的本机 `caseId` 送入归并或 `portableCase()`。
- **旧路径原样运行**。`discoverMembersForConfig` 扫 `workLogRoot` 一级目录，`excludedMemberFolders` 只过滤直接子目录，显式 `memberFolders` 仍纳入。保留换根清空、恢复原身份、`excluded_member` 和历史归属。新入口不调用发现、不套用排除名单。只读旧配置做防混用校验，若旧 `todoRoot` 指到 `B/tasks`，或旧成员发现、独立映射会把 `B/authors/<uuid>` 当作旧成员目录，就报冲突。共用坚果云父目录不算冲突。
- **绕开旧日志发布链**。[caseLogService.ts](../../apps/server/src/caseLogService.ts#L317) 的单案和每日写入会调用 `queueChange`。[logSync.ts](../../apps/server/src/modules/teamCollab/logSync.ts#L56) 按全局目录、当前人、本案启用状态和作者等条件入队，`teamLogs` 会合并缓存并尝试发送。新面板不调用这些入口。`watch.ts` 的 2.5 秒防抖和 30 秒补扫只服务旧目录，首版不给每案增加监听。

## 5. 本机接口与写入顺序

在 `routes/teamCollab.ts` 增加前缀 `/api/cases/:caseId/folder-collab`。四个接口都沿用本机同源守卫，调用 `isWorkbenchSessionRequest` 和 `assertCaseNotTakenOverByV2`。仅支持 `collabMode() === 'local'`，远程、导入或 V2 已接管案返回 426。前端 `req` 对此路径不会自动加 CSRF，显式用 `ensureWorkbenchCsrfToken()` 传 `X-Litigation-CSRF-Token`。写入另验 `X-Litigation-Direct-User: 1`。复用现有桌面会话，无需新增登录。

| 方法及后缀 | 契约 |
| --- | --- |
| GET 根路径 | 返回 `FolderCollabSnapshot`，含 `caseId, rootRevision, readAt, degraded, issues, authors, todos, logs`。`authors` 只给键、UUID、署名，`todos` 复用 `TeamTodoItem[]` 并填 `currentStatusEventId`，`logs` 只给 ID、署名、UUID、日期、时间与正文。无历史且 B 未建时返回空，不创建共享文件 |
| POST `/logs` | 公共字段加 `date, content`。真实日历日，正文非空，最多 20,000 字 |
| POST `/todos` | 公共字段加 `content, assigneePersonKey?, dueAt?`。正文非空，最多 4,000 字 |
| POST `/todos/:todoId/events` | 公共字段加 `type=completed/reopened`、`requireCurrentBase=true`、显式 `baseStatusEventId`（取快照 `currentStatusEventId`，初始 `null`）。仅允许待办→已办、已办→待办 |

POST 公共字段为 `rootRevision, authorId, operationId`。只收白名单字段。写成功返回 `{operationId,id}` 并刷新。参数错误 400，会话异常 403，未登记 404，基准缺失或过期、内容或绑定冲突 409，漏传 `requireCurrentBase=true` 依旧返回 426。目录不可用时 GET 返回 200 和 `degraded=true`，POST 返回 503。诊断只返回错误码、相对位置和简短说明。

1. 客户端为每次操作生成 UUID，重试保留原请求。服务端按本案目录串行，重读目录、署名和状态。在本案内先查 `operationId`，同人、同动作、同目标、同规范化输入复用原结果，同 ID 不同内容报冲突。再验状态基准，旧基准返回 409，刷新后由人重新确认。新任务和事件分别以 `todo_`、`event_` 加该 UUID 命名。
2. 并发写不同记录各自保留。同一父状态下效果相同按原归并逻辑展示，效果相异标 `conflict` 并单列“待核对”，禁止继续改状态，不能按最后时间覆盖。回包丢失或发布结果不明时用原请求回查，不能换 ID 盲重发。成功只提示“已写入本案文件夹”。

## 6. 文件安全与降级

- 按[模块契约 N1–N8](modules.md)调用 `nutstoreGuard.ts`。案卷不入代码仓库。SQLite/WAL/SHM、进程锁、署名映射、缓存、备份、凭据、个人配置、`.dsh-runtime` 和临时材料仅留本机非同步私有目录。用 `assertSafeLocalSqliteRoot` 检查私有根，目录 0700、文件 0600。共享数据不写绝对路径、律师名册 ID、联系方式、设备信息或令牌。所有文本字段经 `localPath` 校验，名称、路径比较及哈希前做 NFC 归一。
- 逐层 `lstat` 并核实真实路径在 R 内，拒绝链接、越界、格式不符和同名异物。先检查外置卷和 R，写前再查，只可在已验证的父目录下逐级创建协议子目录。遇并发建目录或标记，重读验证相同才继续。共享写入一律同目录隐藏 `.tmp` → `fsync` → 排他硬链接，失败禁止覆盖式回退。`atomicPublishImmutableFile` 现会递归建父目录，新路径须禁用此行为，避免失挂后重建假根。
- 每层先用 `isNutstoreConflictFileName` 报告冲突副本并原样保留，再用 `isIgnoredSyncNoiseFile` 排除噪音。坏文件、孤儿事件、已读记录消失或被改写、身份不一致、占位、离线、未挂载、不可读写均标 `degraded`，停写并提示原因。不得自动清理、删案、删成员、重置状态或排队补写。重新扫描完整后恢复。仅凭本地文件无法判定同步客户端是否联网或某个从未见过的事件是否在途中。
- 共享文件是唯一事实源。以台账、案 ID、登记路径和绑定隔离最近完整快照，存 `teamTodoPrivateRoot()` 下独立私有文件，绝不混入旧全局缓存。R 正常且从未见过的 `authors` 或 `tasks` 子树缺失时视为空，首次写入再建。仅在 `B/tasks` 已存在时调用 `readDiskSnapshot`，参照 `readTeamTodoStore` 的缺失、改写判定，核对 `items/events` 和已知操作内容，再更新快照。已有任务却缺事件目录或标记按同步不完整处理。离线只展示同一登记的上次快照及时间，`rootRevision` 置空，无缓存明确“暂不可读”。发现换根或身份冲突时不展示错案缓存。删掉缓存后可从文件重建，不能把空目录当删除指令。

## 7. ZCode 实施清单

以下为下一轮允许变动的文件。先通过目录和并发测试，再接路由与桌面面板。`S` 指 `apps/server/src/`，`W` 指 `apps/web/src/`。

| 文件 | 最小改动 |
| --- | --- |
| 新增 `S/modules/teamCollab/folderCollab.ts`、`folderCollabStore.ts`（同目录） | 分别负责单案操作与校验、定位与快照及署名文件。复用 `member.ts`、`logFiles.ts` |
| `S/teamTodoService.ts`、`S/teamTodoStore.ts` | 仅暴露上述按根读、串行和归并函数，不移动旧 Service，不改旧调用语义 |
| `S/nutstoreGuard.ts`、`S/modules/teamCollab/logFiles.ts` | 仅增可选 `createParents: false` 参数并传至排他发布，新模式标记和日志使用。旧调用默认行为不变 |
| `S/routes/teamCollab.ts`、`packages/shared/src/types.ts`、`W/api/teamCollab.ts` | 增四个接口及 `FolderCollab*` 请求、快照和结果类型。`W/api.ts` 已展开 `teamCollabApi`，无需再接线 |
| 新增 `W/components/FolderCollabPanel.tsx`，改同目录 `CaseTodosView.tsx`、`CaseLogPanel.tsx` | 前者挂任务入口，后者在 `timelineSidebar` 挂日志入口。复用 `W/teamTodo.ts` 的状态标签、基准和乱序保护。切换页签时关闭隐藏面板 |
| `W/components/TeamTodoPanel.tsx`、`TeamTodoSettings.tsx`、`TeamLogControls.tsx`（同目录） | 只加旧目录说明。实际挂载见 [App.tsx](../../apps/web/src/App.tsx#L1768) 的 `CaseTodosView` 和 `CaseLogsView → CaseLogPanel`，不能只改未挂载的 `CaseTodosLogsWorkspace.tsx` |
| 新增 `S/tests/folderCollab.test.ts`、`W/folderCollab.test.ts`、`scripts/smoke-folder-collab.mjs` | 文件协议、路由、前端逻辑及隔离桌面冒烟 |

不改 `db.ts`。以后确需增量仅可末尾追加可空列或新表。共享类型只增不破。保留 `/api/team-todos*`、`/api/cases/:caseId/team-logs` 和普通日志 API。首页、案管扫描、客户导出、金助理、OCR、SuperDoc、模型、中央服务和其他模块业务不动。回退时停用新入口，保留原文件，旧模式无需恢复数据。

## 8. 验收样例

全用合成案卷。给我、A、C 各建独立临时 HOME、`CASE_STORAGE_ROOT`、`TEAM_TODO_DATA_ROOT`、`TEAM_COLLAB_DATA_ROOT` 和独立测试库。使用随机回环端口，隔离坚果云根发现。只复制指定子树模拟传输，禁止访问真实 3090、配置、共享盘或案卷。

| 操作 | 可核对结果 |
| --- | --- |
| 我在同一同步根登记甲、乙，另有私案丙。旧双根留空。先查空案，再在甲写日志 L1、任务 T1，在乙写 L2、T2，丙写 L3 | 空查无新目录。甲、乙各 1 条日志、1 个任务，丙只有 L3。个人日志和凭据不在三棵协作树内 |
| 只将甲复制给 A、乙复制给 C。各机使用不同路径，另设同一可移植 ID 对应不同本机案 ID 的样例。A 办结 T1 并记 L4，传回甲的新增文件 | A 首次打开就见 L1、T1，C 只见 L2、T2。A 无乙，C 无甲。我的甲有 2 条日志、1 个已办任务、1 条办结事件，乙丙不变。无人需要先入队 |
| 本机两条不同 ID 的“张律师”分别署名，编辑中切人、切案，延迟旧请求。再把甲移走，按原入口重新定位 | 两个 UUID 可辨。草稿不串、迟到响应不覆盖、旧请求不写新根。移动期间不重建目录，重新登记后读回甲 |
| 两端从相同快照各加一条日志和一个任务，乱序传回，原请求重放。再给同一初始任务注入同父 completed 和 cancelled 两个协议事件 | 净增 2 条日志、2 个任务。重放不增加文件，改正文复用 ID 返回 409。相异状态进入待核对。另测双办结、漏传基准、过期基准和回包丢失 |
| 依次测试 NFD 名、`.tmp`、`~$`、`.partial`、冲突副本、越界链接、缺事件、断卷、只读和恢复，再以空缓存重读 | NFC 比对一致，噪音不计数，冲突副本可见且保留，链接不越界。不可用时不能写，已办不回跳，恢复后重建结果一致 |
| 同案另开原全局日志同步，切换排除名单，分别从新旧面板写入，检查文件、队列和接口 | 各写一处，旧操作人、排除恢复和历史任务行为不变。文件夹记录不进首页、导出、资料提取样本或 AI 请求。远程、V2 接管、缺本机会话分别拒绝 |

实施后执行 `pnpm build`、`pnpm test:all`、`node scripts/smoke-folder-collab.mjs`。回归重点为 `nutstoreGuard`、`teamLogSync`、`teamTodo`、`teamCollabRoutes`、`caseLogService`、`caseLogTeam`、`taskAssignmentUx`。按 [v0.189 交接](../handover/HANDOVER_v0.189.md) 在隔离环境复跑成员排除和任务安排冒烟，记录实际计数和未测项。参照[现场验收记录](../acceptance/2026-12-27/WORK_LOG_M2_FIELD_ACCEPTANCE.md)分列模拟与真实双机结果，不能用单机复制证明坚果云送达。

**建议首版暂缓首页跨案汇总**，先按案验通读写，避免首页逐一访问离线或未挂载的案卷。权限模型已定，ZCode 可按此默认值实施。
