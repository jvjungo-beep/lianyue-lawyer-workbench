# v0.190　案件物理文件夹协作（单案任务与日志按文件夹共享）

2026-12-28 · 基线 v0.189（`88aa441`） · 依据：负责人最终决定“案件物理文件夹是唯一连接点；同步到该文件夹的人默认拥有同等读写权利；人跟着案件走”；Codex 复核并撰写 `docs/architecture/PHYSICAL_FOLDER_COLLAB_SPEC_v0.2.md`，ZCode（DeepSeek V4.1 Flash 1214 / max）实施，Codex 独立审计发现 9 项 P1 后由 ZCode 全部修复并补回归测试。

## 背景与思路

负责人在评审原“两层团队 / 账号 / 案件参与人 ACL”方案后，最终确定更简单的**物理文件夹协作模型**：

- 一个案件对应一个物理文件夹；谁同步/共享该案件文件夹，谁就默认拥有同等读写权；权限边界交给坚果云文件夹共享。
- **不建**中央账号、团队权限、案件参与人 ACL、邀请/转让/交接、限时外协或中央 PostgreSQL 权限表；不修改 `apps/collab-server` 与 `db.ts`。团队如保留仅作本地联系人分组，本轮未实现团队管理。
- “仅我”= 文件夹不共享；“我和 A 办甲案”= 只把甲案文件夹共享给 A。新同步者可看到文件夹内全部现有内容；无法远程收回已下载副本或防系统层改写（文件夹信任模型，不在应用内假装强隔离）。
- 沿用现有坚果云 8 条红线与 Append-Only 协议：本机 SQLite、锁、缓存、署名映射、凭据、`.dsh-runtime` 等仍只存本机私有目录；共享目录只增量追加、不写绝对路径、NFC、噪音/冲突副本过滤、离线只读降级、所有破坏性动作二次确认。
- 首版范围克制：只在单案页面新增“文件夹协作”面板（任务 + 日志读写展示）；不做首页跨案汇总、不迁移/合并旧全局目录记录、不改旧日志/团队任务/远程/V2/导出/OCR/模型等行为。

前期设计 `docs/architecture/CASE_CENTERED_COLLAB_SPEC_v0.1.md`（以案件为中心但仍含中央账号/ACL）已被本轮 `PHYSICAL_FOLDER_COLLAB_SPEC_v0.2.md` 取代其权限模型；`WORK_LOG_SYSTEM_FRAMEWORK_v0.1.md` 中的团队互读、协作组、LogV2 扩展与选择性导入按 Spec §1 搁置。

## 实现内容

### 1. 文档与设计

- 新增 `docs/architecture/PHYSICAL_FOLDER_COLLAB_SPEC_v0.2.md`：物理文件夹协作唯一实施依据（边界、存储协议、接口、文件安全与降级、ZCode 实施清单、验收样例）。
- 保留前期 `docs/architecture/CASE_CENTERED_COLLAB_SPEC_v0.1.md` 作设计史料（已注明被 v0.2 取代权限模型）。

### 2. 服务端（模块 3；未改 `db.ts`/中央服务/其他模块）

- 新增 `apps/server/src/modules/teamCollab/folderCollab.ts`、`folderCollabStore.ts`：
  - 按案目录协议：`<案件根 R>/协作记录/工作台/v1/data/`（比案根深 6 层，避开案卷材料向下五层采样）；结构 `authors/<memberUuid>/`（双标记 `workbench-member.json` / `.workbench-member.json`、`logs/YYYY-MM/YYYY-MM-DD_log_<logId>.md`、事件兼容读）与 `tasks/items/todo_<uuid>.json`、`tasks/events/todo_<uuid>/event_<uuid>.json`、`events/workbench-events.json`。
  - 从当前台账 `cases.id → root_path` 定位 R，不接收前端路径；逐层校验挂载、普通目录、真实路径与路径链（拒绝父目录/末级符号链接，仅放行系统别名）；核对可移植 ID 证据；本地 `rootRevision` 不含目录 mtime，移动后旧页 409；身份冲突/非法证据停止读取协作内容。
  - 复用 `logFiles.ts` 的 `LogChange`/`checkChange`/`publishChange`/`scanMember`/`latestChanges` 与 `teamTodoStore.ts`/`teamTodoService.ts` 的 `readDiskSnapshot`/`materializeStore`/`withLock`；只对本人署名目录追加日志、公共任务目录追加不可变事件。
  - 本机署名映射（`lawyers` + `authorId` → `memberUuid`/`personKey`）只存 `teamTodoPrivateRoot()` 私有文件，首次写入自动建署名目录；姓名固定为本案首次快照，同 UUID 姓名被改写时停写；任务、事件、确认框显示“姓名 · UUID 短码”。
  - 并发/幂等：按案串行、`operationId` 幂等重放、同号异文 409、任务状态基准 `baseStatusEventId`/`requireCurrentBase` 校验、过期基准 409、同父相异效果标冲突待核对；回包丢失用原操作回查；离线/占位/损坏/缺失标记返回 `degraded=true` 只读，写返回 503，不自动清理/删案/删成员、不排队补写。
  - 安全：`nutstoreGuard` 增 `createParents:false` 选项避免失挂后重建目录；绝对路径检测（`localPath`）补齐中文引号/逗号/句号等标点边界；NFC 只用于比较，文件系统写入保留已校验的原生路径；冲突副本保留并报告、噪音过滤、链接/越界拒绝；共享文件不写绝对路径/律师名册 ID/联系方式/设备信息/令牌。
  - 新旧模式隔离：新入口不调用旧全局 `workLogRoot`/`todoRoot` 发现/配置/发布链；旧配置 `todoRoot`/`workLogRoot`/`memberFolders` 指向任一新协议目录时，新入口拒绝且旧配置保存/读取/实际写入均拒绝协议混用（返回 409/400），清空后恢复。
  - V2 接管：解析磁盘可移植 ID 后按 `portableCaseId` 复核 `case_log_authority_v2`，命中则 426；远程/导入模式返回 426。
- 修改 `apps/server/src/teamTodoService.ts`（导出 `materializeStore`、`withTeamTodoDirectoryLock`；旧配置混用校验）、`teamTodoStore.ts`（导出 `readDiskSnapshot`；事件标记校验与协议混用检测）、`logFiles.ts`（`createParents` 选项与父目录校验）、`nutstoreGuard.ts`（上述安全加固）。
- 修改 `apps/server/src/routes/teamCollab.ts`：新增 `/api/cases/:caseId/folder-collab` 四个接口（GET 快照、POST `/logs`、POST `/todos`、POST `/todos/:todoId/events`）；沿用工作台同源会话、CSRF、`X-Litigation-Direct-User: 1` 写入校验、`collabMode()==='local'` 与 V2 接管检查；错误映射 400/403/404/409/426/503；只收白名单字段。

### 3. 共享类型与前端

- `packages/shared/src/types.ts` 增量新增 `FolderCollabIssue/Author/Snapshot/WriteBase/CreateLogInput/CreateTodoInput/TodoEventInput/TodoEventType/WriteResult`；旧类型只增不破。
- `apps/web/src/api/teamCollab.ts` 新增四个客户端方法并显式携带 `X-Litigation-CSRF-Token`。
- 新增 `apps/web/src/components/FolderCollabPanel.tsx`：单案“文件夹协作”面板（任务：新建/指定负责人/办结/重开/展开事件；日志：按日期倒序/追加；常驻提示共享范围）；无编辑/撤回/删除按钮；草稿与 `rootRevision` 绑定，换根或 409 时隔离草稿/重试键并重新确认；显示署名 `姓名 · UUID 短码`。
- 修改 `CaseTodosView.tsx`（“本案待办”旁挂入口）、`CaseLogPanel.tsx`（`timelineSidebar` 挂日志入口）、`TeamLogControls.tsx` / `TeamTodoPanel.tsx` / `TeamTodoSettings.tsx`（仅旧目录旁注）；旧面板、开关、按钮与行为保持不变；`App.tsx`、首页、案管扫描、客户导出、金助理、OCR、SuperDoc、模型上下文等未改。

### 4. Codex 独立审计 9 项 P1 修复（均在合并前完成）

1. 案根逐层路径链校验（父目录符号链接拒绝）；身份冲突停止读取协作内容。
2. 前端草稿绑定 `rootRevision`，换根/409 隔离草稿与迟到响应。
3. V2 接管补充按 `portableCaseId` 复核（覆盖仅有磁盘 ID 无本机绑定）。
4. 旧全局配置与新协议目录双向拒绝混用（保存/读取/实际写入）。
5. `localPath` 绝对路径检测补齐中文标点边界及回归。
6. NFC 归一不改变实际写入路径（保留原生路径；NFC 仅比较）。
7. 署名首次快照校验，姓名改写停写；任务/确认框显示 UUID 短码。
8. 空任务目录事件标记/损坏/符号链接在首次写入前及并发创建后校验。
9. 新增服务端测试与冒烟在导入/启动前隔离 `HOME`、配置与坚果云根发现（临时沙箱）。

### 5. 测试与脚本

- 新增 `apps/server/src/tests/folderCollab.test.ts`（16 项）、`apps/web/src/folderCollab.test.ts`（8 项）、`scripts/smoke-folder-collab.mjs`（22 项检查）。
- 回归重点：`nutstoreGuard`、`teamLogSync`、`teamTodo`、`teamCollabRoutes`、`caseLogService`、`caseLogTeam`、`taskAssignmentUx` 及既有成员文件夹/任务安排冒烟。

## 新增/变更接口摘要

- 新增（本机同源会话 + CSRF；写入另需 `X-Litigation-Direct-User: 1`）：
  - `GET /api/cases/:caseId/folder-collab` → `FolderCollabSnapshot`
  - `POST /api/cases/:caseId/folder-collab/logs`（`rootRevision,authorId,operationId,date,content`）→ `{operationId,id}`
  - `POST /api/cases/:caseId/folder-collab/todos`（`...,content,assigneePersonKey?,dueAt?`）→ `{operationId,id}`
  - `POST /api/cases/:caseId/folder-collab/todos/:todoId/events`（`...,type=completed|reopened,requireCurrentBase:true,baseStatusEventId`）→ `{operationId,id}`
- 新增共享工具参数：`atomicPublishImmutableFile(..., { createParents?: boolean })`、`publishChange(..., { createParents?: boolean })`（默认保持旧行为 true）；服务端导出 `materializeStore`、`withTeamTodoDirectoryLock`、`readDiskSnapshot` 供新模块复用。
- 旧接口 `/api/team-todos*`、`/api/cases/:caseId/team-logs`、普通日志、V2/远程接口均保持兼容（旧行为不迁移、不双写）。

## 验证记录（实际执行）

- `pnpm build`：通过（全 workspace；新首页资源 `assets/index-BeNHdB10.js`）。
- `pnpm test:all`：通过，合计 **1,561 项**：服务端 **982**、前端 **363**、协作 **69**、MCP **5**、vendor **141**、执行计算 **1**；`test:module7` PASS；0 失败。协调者在合并前独立复跑 `pnpm build && pnpm test:all && node scripts/smoke-folder-collab.mjs` 亦 exit 0。
- 隔离冒烟：`node scripts/smoke-folder-collab.mjs` **22 / 22**（含无会话 403、面板新建/办结/重开、日志追加、协议文件落盘、无绝对路径、共享树无 SQLite/映射、私有映射独立、换根草稿隔离、UUID 短码显示、HOME/坚果云根隔离）；ZCode 另复跑 `smoke-team-member-folders-v0189.mjs` **46/46**、`smoke-task-assignment-v0186.mjs` **22/22**。
- 本轮未触碰真实 3090 数据、真实坚果云目录或真实案卷；所有测试使用隔离临时目录与合成数据。
- 合并到 `main` 后已独立完成 `pnpm build`（首页资源 `assets/index-BeNHdB10.js`）与 `pnpm test:all`（服务端 982、前端 363、协作 69、MCP 5、执行计算 1，0 失败，module7 PASS）。
- **本地 3090 重启受阻（未宣称已更新）**：当前外置数据卷 `/Volumes/external 4t` 未挂载（`/Volumes` 仅见 `KINGSTON-32` 等，无该卷），原 3090 进程已停止；不带 `CASE_STORAGE_ROOT` 启动会按旧设置回退到 `/Users/jujun/LitigationHarnessLocal`（旧本地库，非真实业务根）。为避免在错误数据根上继续运行，已立即停止该回退进程；真实业务根 `/Volumes/external 4t/自研harness` 未被本功能写入。待外置盘重新接入后，请运行 `启动工作台.command` 或按原方式启动，并核对 `/api/health` 显示 `storageRoot=/Volumes/external 4t/自研harness` 与首页资源。

## 未测项与遗留风险

- 未在真实双机 / 真实坚果云同步客户端 + 外置卷上做送达/占位/断网恢复验收；单机临时目录复制不能证明真实云同步行为。
- 未做真实桌面人工键鼠全页面目检（新面板按钮/布局/Word 等）；仅隔离 Chromium 冒烟与单元测试。
- 跨进程并发依赖排他硬链接与 `operationId` 幂等（进程内按案串行），无跨进程文件锁；跨机并发靠协议归并与冲突待核对兜底。
- 云同步占位文件按空/损坏/不可读降级，未针对特定坚果云客户端占位属性做专门识别。
- 未实现首页跨案汇总（按 Spec 建议首版暂缓）；旧全局目录/团队任务/remote/V2 原样保留，不双写、不迁移旧数据。
- 文件夹共享本身即共享全部内容（包括历史日志/任务/文件）；移除共享无法远程收回已下载副本；应用内只追加与冲突提示不能防有系统权限者改写。后续若需更强隔离应拆文件夹/子目录，而非恢复账号 ACL。

## 下一步建议

1. 在真实 3090 上用一组合成或脱敏案件文件夹按 Spec §8 走查（仅我、共享给 A/C、办结/日志回传、冲突副本、离线只读、移动案件目录后刷新）。
2. 在真实坚果云两台设备上验证：同案共享文件夹双机写入同一任务/日志、冲突副本保留、离线时只读、恢复后重建一致。
3. 后续若需要首页跨案汇总或团队联系人分组，可基于本存储协议独立扩展，不引入中央账号/ACL。
4. 若正式启用旧全局目录模式请继续保持 `excludedMemberFolders` 等既有配置正确；新旧入口互不迁移。
