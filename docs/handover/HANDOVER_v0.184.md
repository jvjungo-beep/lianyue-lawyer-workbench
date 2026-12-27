# v0.184　按 Antigravity 审计整改：P0×4 + P1×8 + P2×5（安全通道、同步一致性、权限与旧入口收口）

> **v0.185 复审整改更正**：Antigravity 复审 v0.184 指出 `GET /api/workbench/session` 仅凭可伪造 Origin/Referer 下发全局令牌、`authorizeLog` 未按水印固定对象且 `client_report` 硬编码 `clientVisible:true`、`/events` 首笔超限事务零进展等残留问题。以上 P0-A/P1-A/B/C/P2-A/B/C/D 已在 [HANDOVER_v0.185.md](HANDOVER_v0.185.md) 整改并补真实中央+本机及隔离 PostgreSQL 回归；本文件保留为 v0.184 当时状态记录。

2026-12-27 · 基线 v0.183（`ae819d1`） · 审计报告：`/Users/jujun/orca/projects/Home/.agent-loop/harness-log-system/04-antigravity-audit-v0.183.md`（VERDICT: REQUEST_CHANGES）

## 背景与思路

Antigravity 对 v0.183 的只读审计发现 4 项 P0、8 项 P1、5 项 P2。本轮按报告“建议修复顺序”逐项整改：先关闭本机工作台/Agent 通道隔离与设备吊销真实客户端流程，再重写中央 V2 快照/增量一致性核心并补**真实中央 collab-server + 本机 server 集成测试**，随后补齐权限/回查/旧入口守卫与前端三方对照，最后处理 P2 与文档表述更正。全部修复仍保持四个功能开关默认关闭、服务端强制校验，不开放团队/协作组/导入。

## P0 修复状态（全部完成）

- **P0-1 中央快照/verify 基于不可变事件/版本 + REPEATABLE READ**：`loadPersonalLogs` 改为仅从 `seq <= watermark` 的 `collab_events` 最新事件 + `work_log_versions` + `log_policy_versions` 重建当前投影，不再查询可变 `work_logs`；`GET /snapshot` 创建与 `GET /snapshot/:id/verify` 均在 `BEGIN ISOLATION LEVEL REPEATABLE READ` 事务中读取 head、探针权限、重建清单并落盘/比对。回归：`ST/logRealCentralV2.test.ts`（真实中央分页期间并发编辑既有日志，第 2 页仍用原 H、verify 200 通过、增量收到 v1→v2 连续事件）。
- **P0-2 删除后增量 410 重建快照**：中央 `/events` 在遇到当前已删导致历史创建/编辑事件被 `DELETED` 拒绝时返回 `410 CURSOR_EXPIRED`（`HISTORY_HIDDEN_BY_DELETION`），并检测被跳过对象后出现可见事件同样 410；本机沿用先锁定清游标再重建授权快照。回归：`ST/logRealCentralV2.test.ts`（真实中央+本机：编辑后删除既有日志、新建后立即删除，设备 2 均 `rebuilt=true` 得到删除标记最高版本，随后增量恢复正常）。
- **P0-3 设备吊销真实客户端流程**：中央 `devices/:id/revoke` 支持 `member_session_double_check`（用会话令牌哈希验签，设备吊销证明含 `kind`），不再要求客户端持有服务端 `confirmationSecret`；本机新增 `GET /v2/profiles/:id/devices`、`POST .../devices/:deviceId/revoke-preview`、`POST .../devices/:deviceId/revoke`（预检预览凭证 + 会话令牌签名）；`PersonalLogV2Panel` 增加设备会话列表与“吊销…”二次确认 UI。测试改为使用会话令牌哈希签名，不再以 `TEST_CONFIRMATION_SECRET` 伪造；`ST/logRealCentralV2.test.ts` 验证本机代理吊销丢机后中央立即 `401 DEVICE_REVOKED`、另一设备正常、预览凭证不可复用。
- **P0-4 工作台会话/CSRF 隔离与预览凭证**：新增 `workbenchSession.ts`（每进程随机令牌，仅内存、不写入环境变量/不注入 dsh/MCP/后台任务）；`localApiGuard.ts` 新增同源浏览器 `GET /api/workbench/session`（校验 Origin/Referer 与 `Sec-Fetch-Site`，MCP/curl 直请 403）并要求全部 `/api/team-collab/v2/*` 与 `/api/cases/:caseId/logs/export-v2*`（覆盖 GET 与写接口）携带 `X-Litigation-Workbench-Session`，静态 `X-Litigation-Workbench: 1` 不再可替代；Web 客户端内存持有令牌并在 `main.tsx` 初始化。删除/恢复/清稿新增一次性工作台交互预览凭证（新表 `workbench_v2_previews`，服务端仅存 token 哈希，5 分钟过期、单次消费）：`delete-preview` / `restore-preview`（返回 `previewToken`）/ `drafts/:id/clear-preview`，对应删除/恢复/清稿路由强制绑定预览凭证，移除仅凭 JSON `userConfirmed: true` 代签中央确认的路径；`PersonalLogV2Panel` 全流程改为先预览后确认。回归：`ST/logRealCentralV2.test.ts` 验证无令牌 GET/写 403、静态头无效、会话端点非同源 403、令牌不在环境变量、无预览凭证零写、预览凭证单次消费；`ST/logHistoryV2.test.ts` 同步更新。

## P1 修复状态（全部完成）

- **P1-1 隐藏尾事件事务边界**：本机 `assertEventPageShape` 改为校验组内 `transactionLastSeq` 一致且 `>=` 可见末序号，不再要求等于可见末序号。回归：`ST/logRealCentralV2.test.ts`（同事务可见 index1 + 隐藏 index2 尾部，真实本机增量成功 `applied=1`）。
- **P1-7 同步探针与 1000 行边界截断**：`logPolicy.authorizeLog` 支持 `purpose=sync` 的工作区级 `read` 探针（不借用 `audit_read`，工作区 `log_denies` 拒绝 read 时探针失败）；快照/事件探针均改用 `read`；中央 `/events` 的 `fetchCompleteChunk` 检测 1000 行分块尾部落在未完成事务时补齐该事务剩余事件（超护栅返回 410 转快照），不再截断后假报 complete。回归：`ST/logRealCentralV2.test.ts`（撤销 `audit_read` 不影响同步、拒绝 read 阻断快照与增量探针）；`CT/logSyncV2.test.ts`（1001 事件跨 1000 行边界事务完整返回且 `transactionLastSeq` 为全局末序号）。
- **P1-4 restore-preview/confirmations 权限**：中央 `restore-preview` 增加 `history` 与已删时 `view_deleted` 授权校验，拒绝时零历史正文泄露；V2 `confirmations` 预检与写锁内 handler 重新完整鉴权（delete/restore + restore 的 history/view_deleted），并强制 `restore_log` 目标确已删除（未删 409）。回归：`ST/logRealCentralV2.test.ts`（拒绝 history/view_deleted 时不泄露正文、未删日志 restore 确认 409、拒绝 history 时恢复确认 403）。
- **P1-2/P1-3 旧入口守卫统一与执行阶段复核**：新增 `logAuthorityV2.ts` 统一 `v2TakeoverPortableCaseId`（同时覆盖 `case_identity_bindings` 与用户确认过的 `log_case_links_v2`）；`caseLogService`、`agentApprovals`、`logQuery` 统一复用；旧恢复（`createLogRestorePreview`/`confirmLogRestore`/`restoreLogVersion`/`restoreLocalLogVersionInTx`）、旧删除确认（`confirmLogDeletion`）、旧客户版导出执行/补图（`executeClientExport`/`retryClientExportTimeline`）、旧备份启动（`startLogBackup`）均在执行阶段复核 V2 接管。回归：`ST/logGuardsV2.test.ts`（仅 `log_case_links_v2` 映射即拒绝旧增删改 426、旧恢复/删除确认、旧导出/补图、旧备份启动、Agent 批量/单条删除审批）。
- **P1-5 操作回查加固**：中央 V2 operations 路由校验 `assertDurability` 与 `head_seq === durable_seq`（缺口返回 503 `DURABILITY_NOT_READY`），所有响应返回 `epoch`/`serverInstanceId`/`authzVersion`，并写 `access_audit`（`worklog.operation.query`）；本机 `reconcileWorkLogOperationV2` 仅在 `status=not_found` 响应带匹配 `epoch` 与 `serverInstanceId` 时才置 `not_found`/允许同号重发，否则保持 `unknown`（`EPOCH_MISMATCH_NO_AUTO_RESEND`/`SERVER_INSTANCE_MISMATCH`）。回归：`ST/logRealCentralV2.test.ts`（not_found 带 epoch/实例/审计、缺口 503）；`ST/logGuardsV2.test.ts`（错 epoch 不置 not_found 不重发）。
- **P1-6 已删列表分页**：`GET /v2/workspaces/:w/logs/deleted` 真实解码 `pageToken`（`deleted_page`，绑定 workspace/member/device/epoch/authzVersion/portableCaseId），SQL 增加 `l.log_id > $afterLogId`，返回绑定真实 epoch/authz 的下一页令牌。回归：`ST/logRealCentralV2.test.ts`（3 条已删分页 2+1 不重复、篡改令牌 410）。
- **P1-8 前端三方对照与字段归一化**：本机 `GET /api/team-collab/v2/logs/:logId` 统一返回 `WorkLogV2ClientLog`（`logDate -> date`、`deleted/revision/source` 等）；本机冲突时把中央 409 `details.current` 加密写入 `log_outbox_v2.conflict_ciphertext` 并在 outbox 返回 `conflictCurrent`；前端新增 `normalizeLogV2ConflictCurrent` 统一 `logDate -> date`，冲突时优先消费 `conflictCurrent`，缺失才回查最新投影。回归：`ST/logRealCentralV2.test.ts`（详情字段映射）、`ST/logGuardsV2.test.ts`（冲突 409 current 加密保存、SQLite 无明文）、`W/logPersonalV2.test.ts`（归一化与面板接线）。

## P2 修复状态

- **P2-1 围栏 fsync 与水位恢复工具**：`assertDurability` 增加 `SHOW fsync === 'on'` 校验；新增 `reconcileDurableWatermark` 与 CLI `pnpm --filter @litigation/collab-server durability:reconcile <workspaceId>`（仅在受保护 postgres-sync、备机回放至当前 WAL 且持工作区头锁时推进 `durable_seq`）。回归：`CT/logDurability.test.ts`（fsync off 503、fsync on 但无备机 503）；真实主备切换演练仍缺环境未测。
- **P2-2 frozen/archived 仅拦截写类动作**：`logPolicy` 仅对 `append/edit/delete/restore/mark_client/share_external` 拒绝 frozen/archived，只读/历史/备份/审计仍可访问。回归：`CT/logPolicyV2.test.ts`。
- **P2-3 导出目的地坚果云校验**：新增 `assertV2ExportDestinationSafe` 并在 V2 客户版预览、生成、补图前检查 `isInsideNutstoreSyncRoot`，同步根内落点返回 `409 EXPORT_DESTINATION_SYNCED_CONFLICT`。回归：`ST/logGuardsV2.test.ts`。
- **P2-4 auth URIError 与确认证据覆盖**：`auth.ts` 对 `decodeURIComponent(workspaceId)` 做 try/catch 返回 400；`writer.ts` 的 `inspectOperationEvidence` 在 `action_confirmations` 无行时回退查询 `log_change_confirmations`。回归：`CT/logIdentityV2.test.ts`（非法编码 URL 返回 400 非 500）。
- **P2-5 UI 接线与交接更正**：`PersonalLogV2Panel` 增加版本历史/恢复预览（凭证绑定）、已删除列表、设备列表与丢机吊销；`CaseLogExportControls` 接收 `personalV2ProfileId`，客户版预览/生成/补图实际改走 V2 接口，V2 备份仅做权限与洁净清单预览并明确禁用/提示 `.lhb 新格式打包尚未实施`；`LogBackupSettings` 更新说明。已在 `HANDOVER_v0.183.md` 顶部加入更正说明，披露 v0.183 关于设备吊销、工作台通道隔离与 verify 固定 H 的表述未覆盖审计缺陷。**仍未完成（不得宣称完成）**：V2 `.lhb` 新格式加密备份包的实际打包/验包与到期处置；真实桌面/双设备/真实主备/真实 IdP 现场验收。

## 修改文件清单

- 协作服务：`src/auth.ts`、`createApp.ts`、`durabilityFence.ts`、`logPolicy.ts`、`writer.ts`、`routes/{confirmations,logSessions,logSyncV2,operations,workLogsV2}.ts`、`cli/durability.ts`、`package.json`；测试 `test/integration/{logV2TestHarness,logIdentityV2,logDurability,logPolicyV2,logSyncV2}.test.ts`。
- 本机服务：`src/workbenchSession.ts`、`localApiGuard.ts`、`index.ts`、`agentApprovals.ts`、`caseLogService.ts`、`routes/teamCollab.ts`、`modules/teamCollab/{logAuthorityV2,logLocalStoreV2,logOutboxV2,logQuery,logSyncV2,clientExportService,localLogVersions,logBackupRuntime,logDeleteService,logRestoreService}.ts`；测试 `src/tests/{helpers/realCollabV2Harness,helpers/workLogV2Simulator,logRealCentralV2,logGuardsV2,logHistoryV2}.test.ts`。
- 共享与前端：`packages/shared/src/workLogProtocolV2.ts`；`apps/web/src/{main.tsx,logPersonalV2.ts,logPersonalV2.test.ts,api/client.ts,api/teamCollab.ts,clientExportManifest.test.ts}`、`components/{PersonalLogV2Panel,CaseLogExportControls,CaseLogPanel,LogBackupSettings}.tsx`。
- 文档：本交接、`HANDOVER_v0.183.md` 更正说明、`docs/handover/README.md`、`CHANGELOG.md`、`README.md`、`AGENTS.md`、`docs/acceptance/2026-12-27/WORK_LOG_M2_FIELD_ACCEPTANCE.md`。

## 验证记录（真实隔离 PostgreSQL + 临时私有目录/合成数据）

- `pnpm --filter @litigation/shared build`：通过。
- `pnpm --filter @litigation/collab-server typecheck`：通过。
- `pnpm test:collab`：**62 / 62 通过**（隔离 PostgreSQL 迁移 0001–0017；新增 frozen、fsync、非法 URI、1000 行边界回归）。
- `pnpm --filter @litigation/server test`：**947 / 947 通过**（新增真实中央+本机集成 `logRealCentralV2.test.ts` 9 项、旧入口/陷阱守卫 `logGuardsV2.test.ts` 4 项；原 934 项全部保持通过）。
- `pnpm --filter @litigation/web test`：**341 / 341 通过**（新增 V2 导出会话头、冲突归一化与 UI 接线断言）。
- `pnpm test:mcp`：**5 / 5 通过**；`pnpm test:vendor`：**141 / 141 + 1 / 1**；`pnpm test:module7`：PASS。
- `pnpm build`：通过。
- `pnpm test:all`：合计 **1,497 项**（947+341+62+5+141+1）全通过，module7 PASS。
- 定向命令：`pnpm --filter @litigation/server exec tsx --test src/tests/logRealCentralV2.test.ts src/tests/logGuardsV2.test.ts src/tests/logHistoryV2.test.ts`；`pnpm --filter @litigation/collab-server test`。

## 未测项与缺环境（不得宣称通过）

- 真实双设备、空白设备、100 笔时延采集（95% ≤20 秒、最慢值）**未测/缺环境**。
- 真实桌面 1366×768 / 1440×900 键鼠验收与真实 Word/JPG 目检 **未测/缺环境**。
- 真实异机 PostgreSQL 主备 `remote_apply`、断复制/重启候选备机、R1–R10/L1–L8 灾备演练与 35 天覆盖 **未测/缺环境**；本轮仅验证 fsync/围栏函数、缺口停写与恢复 CLI 代码。
- 真实受信身份服务（OAuth/OIDC PKCE）**未测/缺环境**；仍使用隔离 HMAC 登录断言。
- **未实施**：V2 `.lhb` 新格式加密备份包实际打包/验包与到期处置；中央 KMS/信封加密与本地凭据入系统钥匙串；M3/M4/M5.1 仍按范围未开放（开关默认关闭且服务端拒绝）。

## 遗留风险与下一步

1. 启动 G1/G2/G3 现场验收前，需补齐 V2 `.lhb` 备份新格式与真实主备/双机/桌面环境；不得用本轮自动化替代真实设备证据。
2. 个人空间 V2 仍依赖受控服务端可解密与指定身份源；生产前需完成 IdP 接入、KMS 信封加密与系统钥匙串改造。
3. 旧导出/备份/恢复执行入口已封闭并测试；如后续开放 V2 `.lhb` 备份，需沿用同一套 `assertCaseNotV2LegacyExport` 边界并补验包/恢复演练。
