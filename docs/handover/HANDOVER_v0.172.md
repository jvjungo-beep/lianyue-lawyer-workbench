# v0.172　按 Antigravity 独立审查整改第一批 01–08（含微信链路根因收口）

2026-12-26 · 基线 v0.171（`8bce190`）· 整改分支 `fix/antigravity-v0171-p0p1`

## 背景与思路

v0.171 提交后，Antigravity 在当前「定制Harness项目」窗口做了独立只读代码审查并复跑全量测试。结论为「暂不建议通过第一批 01–08 代码审查与验收」：虽然构建与测试全绿，但逐行核查发现 7 组 P0（并列子问题共 9 项）、7 组 P1 与 P2 体验问题，主要集中在：

- 安全检查分散在预览/执行/后台多个入口，存在默认值不安全、执行期可绕过、回发台账异常 fail-open；
- 异步识别状态没有区分「后台识别结果」与「已向联系人发出询问」，导致普通聊天被拦截或待办静默丢失；
- 乐观锁与幂等键在部分路径被忽略或自动回填；
- 迁移前备份、旧库重建、坚果云真实路径隔离仍有缺口；
- 前端若干状态机存在竞态、永久锁死或错误卡片倍增。

本轮按审查意见逐项整改，原则是：**安全默认、单一执行边界、未知只核实不重发、先登记后执行、失败不覆盖不静默降级、前后端状态可收口**。

## 微信链路：深层次根因与统一整改

### 根因

1. **两套链路并存且默认值相反**：微信交互命令直接调用 `runDocumentIntake`，后台法院文书整批识别又走 `deferDelivery`；`runDocumentIntake` 与 `finalizeCourtIntakeBatch` 默认开启自动外发，调用方一旦漏传开关就会把识别结果/错误详情直接发给联系人。
2. **异步识别状态语义缺失**：服务入口虽传 `deliverPrompt:false`，但批次仍以 `awaiting_decision` 留存；`handlePendingCourtIntakeReply` 只按状态拦截该发送人的后续普通聊天，于是「没问过的问题」吞掉了正常消息。
3. **识别与待办转移脱节**：`deferDelivery` 跳过 `writeTodos` 后 `standaloneSourceId` 为空，而归档时只有存在 `standaloneSourceId` 才迁移待办，已识别出的庭期、保全到期与上诉期限在真正归档时静默丢失。
4. **回发保护的判定点选错**：只预览时扫描未知计划，执行时只看当前 `planId`，双预览/跨计划复用 `operationId` 可以绕过未知结果；`sha256` 可选且摘要预览时会静默回填；`sourceContextToken` 校验了却没有传给 iLink 发送；绑定代次在下载完成后才读取；回发台账是合法 JSON 但结构损坏时被当成空台账。
5. **无确认归档路径错位**：`/归档` 在 `confirmArchive:false` 时先把文件移入 `confirmed/`，后台识别却仍使用移动前的 `incoming/` 路径。

### 本轮统一改法

- 后台识别安全默认：`runDocumentIntake` 默认 `deferDelivery=true`，`finalizeCourtIntakeBatch` 默认不发送提问；后台入口显式禁止外发与业务待办写入。
- 批次显式记录 `promptDelivered`：未发出询问的批次不拦截普通聊天；用户明确说「归档/暂未归档/归档到某案」时仍可主动归档；归档时直接从冻结的识别结果补建开庭、保全与上诉提醒。
- 回发统一执行边界：预览与执行共用同一套来源证据校验；执行前在同一同步段完成「台账读取 → 跨计划/操作号冲突检查 → 未知/在处理计划检查 → 登记 registered」，before 任何 `await`；台账结构损坏 fail-closed；`sha256`、原消息 ID、上下文凭据、绑定代次缺一不可；`contextToken` 随 `sendFile`/`sendText` 透传；绑定代次在收到消息瞬间冻结；`/summary`、`/send`、`/api/wechat/test` 要求本机律师直连标识。
- `/归档` 无确认直留使用移动后的真实路径；聊天文案改为如实说明后台识别不会自动外发/写待办。

## 其余整改内容

### P0-1 / P1-1 微信安全边界（`wechatChannel/*`、`routes/intake.ts`）

- 执行期阻断跨计划/同操作号复用；同文件同类型存在 `unknown`/`registered` 计划时禁止任何新执行；台账读取/写入异常均返回 `DELIVERY_LEDGER_UNREADABLE`。
- 来源核实强校验 `file.sha256` 等字段；预览不再回填摘要；摘要器重复标题不再二次包裹。
- 回发测试改为任务级精确回查（新增 `GET /api/tasks/by-operation/:operationId`）；`/api/wechat/test` 仅向 24 小时内可核实最近会话发送，且拒绝疑似群聊。

### P0-2 / P1-2 案卷核对、重定位与删除出口（`caseManager.ts`、`routes/casesAndDashboard.ts`、`agentApprovalExecutors.ts`、前端弹窗）

- 核对目录新增：库内一址多案/目录嵌套重叠、登记路径为软链、损坏 `_案件元数据.json`、标识冲突副本、已绑定案件目录为空等降级原因；继续只读、零删除。
- `cases.mapping_version` 独立列（增量补列），重定位在 `BEGIN IMMEDIATE` 内以「原路径 + 映射版本」条件更新并递增版本；支持 `expectedRootPath`；拒绝软链目标、受保护顶层同步根与已排除根；全局扫描预算与单文件大小上限；身份已匹配时不再强制材料指纹确认；成功后关闭旧运行时并重建监听。
- `contract-review/cleanup` 与排除/恢复/移除/解决重复身份等入口统一接入 `withAgentApproval`；审批单首次建单前执行 `precheck` 验真摘要，审批通过后的重放直接返回原结果，避免假摘要污染队列及删除后重放 404。
- 前端批量移出弹窗先展示逐案影响清单并冻结摘要，提交 API 不再代拉代确认；`CaseReconcilePanel` 重定位携带 `expectedRootPath`。

### P0-3 / P1-3 跨系统转日志（`localStore.ts`、`crossSystemService.ts`、`routes/teamCollab.ts`、`ToLogConfirmDialog.tsx`）

- 协作旧表升级前按真实库路径先生成备份，回填 `workspace_key` 时保留远程 `owner_key`（不再把历史远程行写成本地键）。
- 远程回查：父操作日志步骤未提交时调用中央操作查询并回写本地；只有权威 `not_found` 才返回 `not_applicable/canRetry`，已保存（含 partial）解除本机 pending；回查确认已保存会刷新父级列表。
- 远程转日志：远程配置/同步状态前置校验；中央缓存已删除日志拒绝复用；`sourceBatchId/reusedLogId` 持久化并复用；默认日志按最新记录取以免补办结后重复派生；作者口径与工作区成员一致；非 `pending` 待办分支补写步骤回执；`expectedUpdatedAt` 在仅记日志/非 pending/批量入口不再自动回填或忽略，先判幂等回放，新写入统一前置版本校验。
- 本机模式回查不再读残留远程待决表；前端 `pending` 时锁定表单与「另记一条」。

### P0-4 保全提取（`preservationCandidate.ts`）

- 只按换行/句号/分号切分；逗号仅在后续出现新的保全动词时才拆，修复「查封…，期限至…」「1,000,000元」被截断漏提的回归。
- 表格行将邻近对象标识并入引句与去重键，同日同类不同账户各自保留。

### P0-5 / P1-4 归档回执与暂存收件（`intakeEngine.ts`、`routes/intake.ts`、`GlobalIntakeModal.tsx`、`DailyCaseLog.tsx`、`App.tsx`）

- 缺送达日上诉候选 ID 彻底剥离日期/动态案名/落款日；旧键同步改为稳定 `needs_review` 键，隔天重提不再重复。
- `retryIntakeCommitStep`：文件步骤只读恢复移到 `unknown` 判断之前；恢复入卷后按冻结计划补齐提醒步骤；取消跨 `await` 外层 SQLite 事务，改为进程内 `(operationId, stepId)` 互斥锁 + 仅同步回执短事务；补办成功结清未立项待办并重算 `record.result.state`；共享总控只阻断提醒写入步骤，文件恢复/终态仍可回查。
- 提交归档增加 `operationId` 并发锁；同号失败重放复用已创建的 `caseId`，绝不二次建案；写文件失败/异常时把 `file-1` 落为 `not_applied`。
- `analyzeStagedIntakeFiles` 原件被篡改/缺失时返回真实错误项，不再返回旧 `pending_analysis` 项。
- 待补办列表按对应待办实际状态/日期过滤 `needs_review`；取消勾选的步骤不进入待补办。
- 前端：暂存错误卡片按 `intakeId` 去重；补办后重算总态；冻结操作号持久化到本机存储；「作为材料收件」成功后清理服务端日志草稿并停止防抖；`INTAKE_ORIGINAL_CHANGED` 清除旧暂存操作号；法院短信转交收件箱增加受理回调，等待期间不自动存草稿；记日志与材料收件共用同步 `useRef` 互斥锁。

### P0-6 / P1-7 客户版导出与补图（`clientExportService.ts`、`caseLogExporter.ts`、`CaseLogExportControls.tsx`、`legal-mcp`、`collab-server`）

- 计划/执行/补图统一校验协作模式、所属成员 `owner_key`，并每次重查当前案件目录；本地/团队日志均支持 `clientVisible`（collab-server 新增迁移 `0014_work_logs_client_visibility.sql` 并在同步投影透传）。
- 补图先验团队快照与 Word 磁盘摘要，再允许复用旧 JPG；历史任务缺 `selectedLogs` 时 fail-closed；补图不再重复插入文档行、写入临时文件并原子替换，失败不删除已有文件。
- Word 生成/复用必须核对登记摘要并回读校验 DOCX/ZIP/XML；遇到无凭据的同名文件拒绝覆盖/盲读。
- 导出业务错误统一为带状态码错误；备份预览不再显示「逐条实际对客文本」；改选对客清单即换新操作号；MCP `/status` 失败不再静默降级 `private`。

### P0-7 坚果云隔离与迁移备份（`nutstoreGuard.ts`、`config.ts`、`ledgerService.ts`、`dbMigrations.ts`、`db.ts`、`localStore.ts`、微信写入口）

- 坚果云同步根与目标路径统一按「最近存在祖先 `realpathSync.native` + 剩余段 + NFC」解析，macOS/Windows 前缀比对忽略大小写；覆盖软链同步根与目标尚未存在场景。
- 全部相关入口改为先校验再创建目录（存储根、进程锁、设置文件、备份目录、台账迁移、微信私有状态/会话/回发台账/下载目录）。
- `db.ts` 旧库重建 `case_logs` 时保留 `client_visible`；`localStore.ts` 在任何 DDL 前按真实路径备份并在事务中升级；避免内联升级+迁移重复备份；备份文件权限收紧为 `0600`。
- 微信状态相关读写路径、设置文件、锁文件均纳入真实路径隔离。

### P1-5 / P1-6 对话命令栏与日程（前端）

- 命令栏卡片绑定 `cardsKey` 后再持久化，修复切案首轮把旧案卡片写入新案 `localStorage`；失败卡新增关闭与「核实后新号重发」；快捷指令落盘；外部文件引用冻结进卡片；`streamChat` 中途取消正确返回 `cancelled`；未受理/锁定/无案件时明确抛错形成失败卡。
- 日程投影：无时区 ISO 时间按业务时区解析；人员视图展示未分配/待核对案件事项并统一 `entry.overdue`；三视图共同展示来源缺口与无日期区；周视图改渲染统一投影；`teamTodoMemberName` 共享别名不取首个成员；首页迷你月历以当前业务月初始化且展开无日期项限高滚动。

## 新增 / 变更接口与存储

- 新增：`GET /api/tasks/by-operation/:operationId`（按操作号精确回查任务）。
- 扩展：`POST /api/cases/:caseId/relocate` 支持 `expectedRootPath`；`POST /api/cases/contract-review/cleanup` 需要逐案 `confirmations`；`GET /api/team-collab/operations/:operationId` 远程模式支持权威回查日志步骤。
- 直连限制：`POST /api/wechat/files/:id/send`、`/summary` 与 `/api/wechat/test` 要求 `x-litigation-direct-user: 1`。
- 数据库：本地 `cases.mapping_version`（可空增量列）；中央协作 `work_logs.client_visible`（迁移 0014）；旧库重建 `case_logs` 保留 `client_visible`。
- 文档：`docs/handover/HANDOVER_v0.172.md`、索引与本文件。

## 验证记录

- `pnpm build`：通过（shared / legal-mcp / collab-server / server / web）。
- `pnpm test:all`：服务端 **847/847**、前端 **307/307**、协作服务 **29/29**、MCP **4/4**、Python vendor **141/141**、执行计算 **1/1**、module7 PASS。
- 新增/扩充回归覆盖：
  - `wechatRemediationP0`：后台默认不外发不写待办、缺指纹拒发、台账结构损坏 fail-closed、双预览未知后禁止二次发送、`contextToken` 透传；
  - `wechatCourtDecision`：未询问批次不拦截普通聊天，显式归档从识别结果补建期限待办；
  - `caseReconcileReadOnly`：映射版本独立递增与旧窗口防覆盖、影响清单/二次确认/批量移出；
  - `collabMigrationBackfill`：协作旧表升级前备份、远程 `workspace_key` 回填；
  - `preservationCandidate`：逗号/千分位句式与同日同类多账户表格；
  - `intakeCommitSteps`：文件崩溃只读恢复并展开提醒、同步骤并发补办幂等；
  - `clientExportManifest`：缺 `selectedLogs` fail-closed、旧 JPG 存在仍先验 Word；
  - `dbPreMigrationBackup`：pre-v0.99 旧库重建保留 `client_visible`、软链同步根真实路径阻断；
  - 前端：`scheduleProjection` 业务时区、`teamTodo` 别名歧义、`caseReconcile` 批量移出冻结摘要、`commandDraft` 卡片归属与失败卡、`apiStreamChat` 中途取消、`intakeStagingFlow` 草稿清理/二次确认、`clientExportManifest` 备份预览不误现对客文本。
- 已重启本地 3090 并核对 `/api/health` 与首页资源。

## 未测项与限制

- `docs/WORKBENCH_USABILITY_ACCEPTANCE.md` 的 63 个专项人工用例、贯穿场景 X1–X4 与五人试用仍未执行；自动化与代码级回归不能替代真实桌面逐条点击、双机协作、真实坚果云/外置卷离线与断电恢复演练。
- 未能进行真实中央 PostgreSQL/协作服务器远程转日志断回包与撤权端到端演练；相关逻辑通过单元测试与代码审查覆盖。
- 微信通道仍使用替身/注入测试，未向真实联系人发送；「重复识别 vs 已询问」的批次语义变更需在真实微信自测时重点确认。
- 既有 v0.170/v0.171 生产库的实际升级备份已在本地验证；不同历史版本脱敏库的完整升级回退演练仍待补充。
- 日志面板仍缺用户显式标记「不可对客」的 UI 入口（后端字段与导出链已支持）；自然语言触发客户版导出目前仍以提示/日志页确认呈现。

## 遗留与下一步

- 按 Spec 继续推进第二批 09–16 与第三批 17–21；共享总控同写协议仍需总控侧联调后再开放。
- 进入第一批真实人工验收前，建议先补齐验收表 01–08 的逐条故障注入记录与 X1 贯穿场景。
