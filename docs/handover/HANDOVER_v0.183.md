# v0.183　工作日志体系第一阶段垂直切片（M0–M2 + M5.2 开关与验收清单）

> **v0.184 审计整改更正**：本交接中关于“设备吊销真实客户端可用”“工作台会话隔离与成员会话确认”“verify 固定 H”的表述偏乐观。Antigravity 审计（v0.183 REQUEST_CHANGES）发现：设备吊销依赖服务端 `confirmationSecret`、`/api/team-collab/v2/*` 缺少工作台会话隔离且仅凭 JSON 布尔值可代签删除、快照/verify 读取可变 `work_logs` 且 `/events` 删除后可能永久卡死、隐藏尾事件/1000 行边界/恢复权限/旧入口守卫等缺陷。以上问题及 P2 项已在 [HANDOVER_v0.184.md](HANDOVER_v0.184.md) 逐项修复并补真实中央+本机集成测试；本文件其余内容保留为 v0.183 当时状态记录。

2026-12-27 · 基线 v0.182（`d68c598`） · 本轮仅在 `main` 推进（按用户本轮明确指令与 `AGENTS.md` 自动提交/推送/重启）

## 背景与思路

按 `docs/architecture/WORK_LOG_SYSTEM_FRAMEWORK_v0.1.md` 第 11 节实施**第一个可独立上线的垂直切片**：先冻结旧行为与合成边界，再落中央身份/设备/隔离/持久化围栏与权限审计，最后打通个人空间日志的快照/增量、写入/重连、编辑器/纠错、输出与旧入口封闭，同时为 M5.2 准备默认关闭的分阶段开关与现场验收清单。M3（团队互读）、M4（单案外协）、M5.1（选择性迁移）按设计刻意未实施，相关入口在服务端恒拒绝。

全程只用隔离 PostgreSQL（一次性 `embedded-postgres` 临时实例或含 `test` 的 `COLLAB_TEST_DATABASE_URL`）、临时私有目录与合成数据；未连接真实案卷/生产库、未发起真实外发或模型请求、未修改 `0001`–`0015` 迁移、未开启金助理、所有功能开关默认关闭。

## 设计假设与 §12 待决定事项（请负责人确认）

- 个人空间允许受控服务端解密；身份核验使用指定来源；运维与恢复分权（本轮以 `COLLAB_IDENTITY_ISSUER` / `COLLAB_IDENTITY_SECRET` 验签隔离 HMAC 断言，生产需替换为受信 IdP）。
- 主动启用后只同步新保存的正式日志，旧稿不自动迁移；个人空间离线可读上限 8 小时，丢机必须在另一设备显式吊销设备会话。
- 新日志默认不对客（`clientVisible=false`）；只有具备 `mark_client` 权限者逐条确认并追加新版本后才可标为可对客；恢复内容与删除后重删均默认不对客。
- 保留/备份目标沿用 §9.4；资源不足时只进入合成试用。当前环境不足，真实双机/灾备/真实桌面验收列为“未测/缺环境”。
- 未偏离设计：未新增独立权限服务或消息队列；未把旧 `folder_capability`、`all_case_holders`、`unassigned_access_mode=active_workspace_members` 放宽逻辑带入严格空间；严格空间 V1 全量路由统一 426。

## 主要改动内容

### M0 冻结旧行为与合成样本
- `ST/teamCollabRoutes.test.ts`、`ST/collabRemoteReviewFixes.test.ts`、`W/caseLogCollab.test.ts`、`MCP/index.test.ts` 增加旧本机/旧远程入口的来源、授权（版本/操作号/确认）、零外发断言，确保开关关闭时旧行为不变。
- 新增 `CT/logBoundaryFixtures.ts` 与 `CT/logV2TestHarness.ts`：两服务实例、同名异人、同人两设备、A–F 六人、甲乙丙三案、51 条/200+ 事件、同事务隐藏对象、删除/冲突副本构造；新测试逐项覆盖 §3 五项差异（V2 已修正，V1 旧行为保留为 legacy 兼容）。

### M1 中央身份、隔离、持久化与权限审计
- 新增迁移 `0016_worklog_identity.sql`（`accounts`、`workspace_profiles`、`member_bindings`、`device_sessions`、`workspace_feature_flags`、`identity_assertion_nonces`；既有工作区回填 legacy）、`0017_worklog_policy.sql`（`log_policy_versions`、`case_policies`、`log_denies`、`log_privileges`、`log_change_confirmations`、`device_checkpoints`、`access_audit`、`security_outbox`、`sync_snapshots` V2 扩展列、只追加触发器）。
- `auth.ts`：新增 V2 设备会话认证（令牌必须绑定 `device_sessions`、`member_bindings`、`accounts`、`strict_v2` 空间），V1 严格空间全量 426，legacy 空间 V1 不变；`rateLimit.ts` 覆盖 `/v2/`；`config.ts` 增加身份签发方/密钥、`serverInstanceId`、设备会话 TTL（生产强制长度）。
- `routes/logSessions.ts`：`POST /v2/session/exchange`（一次性 nonce、按账号唯一创建 P 空间并写入所有者模板特权、按设备签发令牌且刷新不换设备身份）、`GET /v2/workspaces/:w/whoami`、`GET /devices`、`POST /devices/:deviceId/revoke`（最近签名二次确认 + 版本 + 吊销对应令牌）。
- `logPolicy.ts`：单一授权入口 `authorizeLog`（身份→开关→显式拒绝→资源/案件→唯一允许路径→动作/版本；P 仅所有者，团队/协作组/agent ai_use 恒拒绝；过期/撤销特权、删除/外协/对客标记分别校验）。
- `accessAudit.ts`：`recordAccessAudit` 与业务写同事务写 `access_audit` + `security_outbox`，写入失败返回 `503 AUDIT_UNAVAILABLE` 并回滚；元数据白名单化，测试断言审计行无合成正文/令牌。
- `durabilityFence.ts`：修正为 `pg_stat_replication`，要求 `synchronous_commit=remote_apply`、同步流式备机且已回放；`writer.ts` 增加连续 H 缺口停写、V2 回执 `memberUuid/requestFingerprint/protectionLevel/nonProduction`；`operations.ts` 增加 V2 操作回查（含权威 `status=not_found`、保护水位落后返回待核实）。
- `routes/confirmations.ts`：V2 一次性确认（绑定成员/设备/动作/目标操作号/版本/摘要/代次/5 分钟过期，支持 `member_session_double_check` 供本机工作台在持有当前会话令牌时签名，代理不可代签）。

### M2 个人空间日志链路
- **M2.1 快照/增量/送达**：新增 `routes/logSyncV2.ts`（`GET /snapshot` 固定 H、续页必须同时带 `snapshotId+pageToken` 且使用原 H/摘要/设备/服务实例、每页重新鉴权；`/snapshot/:id/verify`；`/events` 以完整事务组返回、过滤隐藏对象、`scannedThrough` 推进、游标 410/换代/设备绑定；`POST /sync/ack` 单调幂等）；本机新增 `L/logSyncV2.ts`（逐页拉取+verify 后暂存区原子切换投影、事件事务校验/版本链连续性/事件去重、a 提交后才 ack、410/401/403 先锁定再重建、断网保留投影与游标、离线可读期限）。
- **M2.2 写入/重连/幂等**：新增 `routes/workLogsV2.ts`（创建/编辑/删除/恢复/恢复预览/列表/详情/历史/已删元数据；严格字段校验、默认不对客、恢复/删除默认不对客、`Idempotency-Key`、`REVISION_CONFLICT`/`DELETED`/`410` 语义）；本机新增 `logLocalStoreV2.ts`（`log_profiles_v2`、`log_case_links_v2`、`log_drafts_v2`、`log_outbox_v2`、`log_sync_v2`、`log_projection_v2`、`log_sync_events_v2`、`log_sync_stage_v2`、`log_authority_v2`、`case_log_authority_v2`；AES-256-GCM 加密草稿/未决/投影）、`logProfiles.ts`（K=(serverInstanceId,workspaceId,memberUuid,deviceId)，独立密钥/凭据只存 0600 私有文件，拒绝坚果云父路径/符号链接，遗留冲突副本不触碰）、`logOutboxV2.ts`（先落加密意图再发送、单发送者租约、同号同指纹重放、异文 409、网络未知只回查零重发、权威 not_found 同号重发、冲突保留原稿、时钟回拨锁定、权限收回隔离）、`logQuery.ts`（统一读视图本机/个人并列不混权威、映射歧义不猜测、Agent 上下文默认不读 V2 投影、旧入口接管判定）。
- **M2.3 编辑器/纠错/恢复**：`logPersonalV2.ts` 与 `caseLogRecovery.ts` 增加三方对照（只建议不自动合并、以当前版为基线、已删不静默复活）、换号冻结、回执校验/分类（isolated 仅试点受理、错回执待核实）、二次确认校验、清稿匹配、两机恢复汇总；新增 `LogAudiencePicker.tsx`（本机/仅我/团队/协作组，团队与协作组默认关闭禁用；默认不对客）；新增 `PersonalLogV2Panel.tsx`（个人空间切换、加密草稿、提交/回查、三方对照、二次确认删除/清稿）并由 `CaseLogPanel.tsx` 自动发现已启用 V2 分区后挂载；`CaseLogHistory.tsx` 支持三方对照展示。
- **M2.4 输出与旧入口封闭**：`clientExportService.ts` 新增 V2 客户版预览/生成/补图（中央 `client_report` 固定快照、内部/未获准正文由中央先排除、改不可对客旧计划失效、目标置换拒绝、补图前复核授权与快照、Word/JPG 分步；旧本机/团队导出对 V2 案件 403 `V2_AGENT_DISABLED`）；`caseLogExporter.ts` 强制拒绝 `clientVisible=false` 记录；`logBackup.ts` / `logBackupRuntime.ts` 增加 V2 备份权限门禁（`read+history+view_deleted+log_backup`）、洁净清单校验、固定快照 V2 备份预览、旧备份入口对 V2 案件封闭；`dshBridge.ts`、`agentApprovals.ts`、`agentApprovalExecutors.ts` 默认不把 V2 正文交给模型/Agent，V2 日志删除/批量删除被拒；MCP 旧导出路径随旧入口被拒（测试断言零内部标记）。

### M5.2 分阶段开关与验收
- `features.ts` + 迁移 `0016`：`personalSync/teamLogs/caseChannels/importEnabled` 全部默认关闭，缺失行视为关闭，服务端按工作区灰度；新增 CLI `apps/collab-server/src/cli/feature-flag.ts`（`pnpm --filter @litigation/collab-server flag <workspaceId> personalSync=on|off`）。
- `routes/logFeatureGates.ts`：未开开关 403 `FEATURE_DISABLED`；即使开启，团队/协作组/导入仍返回 `TEAM_NOT_IMPLEMENTED`/`CHANNEL_NOT_IMPLEMENTED`/`IMPORT_NOT_IMPLEMENTED`。
- 新增 `docs/acceptance/2026-12-27/WORK_LOG_M2_FIELD_ACCEPTANCE.md` 与空白记录 `WORK_LOG_M2_FIELD_ACCEPTANCE_BLANK.csv`：列出自动化实际证据、未测/缺环境项与复现入口。

## 新增/变更接口

- 中央 V2：`POST /v2/session/exchange`；`GET /v2/workspaces/:w/whoami|devices|snapshot|snapshot/:id/verify|events|audit|logs|logs/deleted|logs/:id|logs/:id/versions|operations/:operationId`；`POST /v2/workspaces/:w/devices/:deviceId/revoke|logs|logs/:id/delete|logs/:id/restore|logs/:id/restore-preview|confirmations|sync/ack`；`PATCH /v2/workspaces/:w/logs/:id`；开关门禁 `GET /team/members|channels`、`POST /imports`。
- 本机 V2（`/api/team-collab/v2/*`）：`profiles`、`profiles/bind`、`profiles/:id/case-links`、`status`、`sync`、`logs`、`logs/deleted`、`logs/:id`、`logs/:id/versions`、`logs/:id/restore-preview`、`logs/:id/delete`、`logs/:id/restore`、`outbox`、`outbox/:op/reconcile`、`drafts`、`log-export-preview`；`/api/cases/:caseId/logs/export-v2`、`/export-v2/timeline`。
- 新错误码：`CLIENT_UPGRADE_REQUIRED`、`FEATURE_DISABLED`、`SESSION_INVALID`、`SCOPE_REQUIRED`、`AUDIT_UNAVAILABLE`、`IDENTITY_UNAVAILABLE`、`DEVICE_REVOKED`、`PROTOCOL_NOT_ENABLED`、`NOT_ACCEPTED`。

## 修改文件清单

- 协作服务：`apps/collab-server/migrations/0016_worklog_identity.sql`、`0017_worklog_policy.sql`；`src/auth.ts`、`config.ts`、`createApp.ts`、`cursor.ts`、`errors.ts`、`fingerprint.ts`、`logDomain.ts`、`rateLimit.ts`、`writer.ts`、`features.ts`、`identityAssertion.ts`、`logPolicy.ts`、`accessAudit.ts`、`durabilityFence.ts`、`logProjectionV2.ts`、`routes/{confirmations,operations,logSessions,workLogsV2,workLogV2Helpers,logSyncV2,logAudit,logFeatureGates}.ts`、`cli/feature-flag.ts`、`package.json`；测试 `test/integration/{logBoundaryFixtures,logV2TestHarness,logIdentityV2,logDurability,logPolicyV2,logSyncV2,logWriteV2}.ts`。
- 本机服务：`apps/server/src/modules/teamCollab/{logLocalStoreV2,logProfiles,logRemoteV2Client,logSyncV2,logOutboxV2,logQuery,clientExportService,logBackup,logBackupRuntime}.ts`、`routes/teamCollab.ts`、`db.ts`、`caseLogService.ts`、`caseLogExporter.ts`、`dshBridge.ts`、`agentApprovals.ts`、`agentApprovalExecutors.ts`；测试 `src/tests/{helpers/workLogV2Simulator,logPartitionV2,logSyncV2,logOutboxV2,logHistoryV2}.ts` 及 `clientExportManifest.test.ts`、`logBackupInventorySelect.test.ts`、`teamCollabRoutes.test.ts`、`collabRemoteReviewFixes.test.ts`。
- 共享与前端：`packages/shared/src/{workLogProtocolV2.ts,index.ts}`；`apps/web/src/{logPersonalV2.ts,logPersonalV2.test.ts,caseLogRecovery.ts,api/teamCollab.ts}`、`components/{LogAudiencePicker,PersonalLogV2Panel,CaseLogPanel,CaseLogHistory,CaseLogExportControls,LogBackupSettings}.tsx`；`caseLogCollab.test.ts`、`clientExportManifest.test.ts`。
- MCP 与文档：`packages/legal-mcp/src/index.test.ts`；`docs/acceptance/2026-12-27/WORK_LOG_M2_FIELD_ACCEPTANCE.md`、`..._BLANK.csv`、本交接及索引/CHANGELOG/README/AGENTS。

## 验证记录（隔离合成数据/临时目录/模拟器）

- `pnpm --filter @litigation/shared build`：通过。
- `pnpm --filter @litigation/collab-server typecheck`：通过。
- `pnpm test:collab`：**58 / 58 通过**（真实隔离 PostgreSQL，迁移 0001–0017；原 29 + 新 29）。
- `pnpm --filter @litigation/server test`：**934 / 934 通过**（原 910 + 新 24）。
- `pnpm --filter @litigation/web test`：**341 / 341 通过**（原 334 + 新 7）。
- `pnpm test:mcp`：**5 / 5 通过**；`pnpm test:vendor`：**141 / 141 + 1 / 1**；`pnpm test:module7`：PASS。
- `pnpm build`：通过。
- `pnpm test:all`：合计 **1,480 项**全通过（934+341+58+5+141+1），module7 PASS。
- 3090 重启与 `/api/health`、首页资源核对见提交记录/部署记录（文档完成后按纪律重启并复核）。

## 未测项与缺环境（不得宣称通过）

- 真实双设备（两台独立设备 + 空白设备、100 笔延迟/最慢值、断网/丢包/重启/权限变化/旧令牌/错密码）**未测/缺环境**。
- 真实桌面 1366×768/1440×900 键鼠验收、真实 Word/JPG 目检（本轮仅自动化 XML 回读与 SSR/逻辑测试）**未测/缺环境**。
- 真实异机 PostgreSQL 主备 `remote_apply`、断复制/重启候选备机、R1–R10/L1–L8 灾备演练与 35 天覆盖 **未测/缺环境**；本轮只验证围栏函数与缺失备机 503。
- 真实受信身份服务（OAuth/OIDC PKCE）未接入；当前会话交换使用隔离 HMAC 断言，生产需替换验签器。
- M3 团队互读、M4 单案外协、M5.1 选择性迁移按范围未实施，入口在服务端拒绝。
- **未实施/后续需拍板**：V2 `.lhb` 新格式加密备份包的实际打包/验包与到期处置（本轮仅完成备份清单预览/权限/洁净校验）；中央信封加密/KMS 与本地凭据入系统钥匙串（本轮本机 AES-GCM + 0600 私有文件，中央沿用现有 PostgreSQL 模型）；审计异步投递器与独立审计存储；真实 3090 尚未接入生产身份与严格工作区，当前开关默认关闭，不影响旧模式。

## 遗留风险与下一步建议

1. 真实身份提供方、受控 HTTPS 网关、KMS/信封加密与系统钥匙串需在下一次生产上线窗口补齐并做渗透/恢复演练。
2. V2 备份新格式与选择性迁移按设计下一轮实施；当前旧导出/备份入口已对 V2 案件封闭，避免绕过策略。
3. 真实双机/灾备/桌面验收需在具备环境后按 `WORK_LOG_M2_FIELD_ACCEPTANCE.md` 逐项填写，不得复用本轮单机合成结果。
4. M3/M4 实现前保持 `teamLogs`/`caseChannels` 开关关闭与服务端恒拒绝。
