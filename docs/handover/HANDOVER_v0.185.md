# v0.185　按 Antigravity 复审整改 v0.184：P0-A + P1-A/B/C + P2-A/B/C/D

> **v0.186 复审整改更正**：Antigravity 复审 v0.185 指出案件级 `log_denies` 在仅传 `logId` 的单条接口与 `/events` 被绕过（P1-1）、`client_report` 续页撤回仍返回旧切片（P2-1）、`lockAndClearCursorV2` 对未同步分区 UPDATE 零行（P2-2）、启动器票据进入 open 命令行参数（P2-3）。以上及任务安排 UX 简化已在 [HANDOVER_v0.186.md](HANDOVER_v0.186.md) 整改；本文件保留为 v0.185 当时状态记录。

2026-12-27 · 基线 v0.184（`3641c6c`） · 审计报告：`/Users/jujun/orca/projects/Home/.agent-loop/harness-log-system/10-antigravity-audit-v0.184.md`（VERDICT: REQUEST_CHANGES）

## 背景与思路

Antigravity 对 v0.184 的复审确认上一轮大部分修复有效，但仍发现 1 项 P0、3 项 P1、4 项 P2，集中在三条边界：

1. 快照/verify 的水位固定只固定了“读到哪些事件”，`authorizeLog` 仍读取可变 `work_logs` 当前对象态，`client_report` 还硬编码 `clientVisible: true`，导致水位落后时历史内部策略可能被当前对客策略“洗白”并进入客户版；并发删除又会让旧水位 `verify` 假失败。
2. 中央 `/events` 在首笔完整事务超过 `maxScan` 时会返回 `hasMore=true` 且 `scannedThrough` 未前进的空页，本机会永久空转；本机缺少无进展拒绝。
3. 工作台会话仍通过仅校验可伪造 `Origin/Referer/Sec-Fetch-Site` 的 `GET /api/workbench/session` 下发全局令牌，本机进程/dsh 仍可一行 HTTP 取回并代签删除/吊销；同时 V2 导出按钮仍被旧 `hasCustomerLogs` 锁死、历史版本日期字段缺失。

本轮按报告“建议修复顺序”逐项整改，仍保持四个功能开关 `personalSync/teamLogs/caseChannels/importEnabled` 默认关闭、服务端强制校验，不开放团队/协作组/导入；未触碰模型配置、真实数据或 API Key。

## P0 修复状态（全部完成）

- **P0-A 水印固定授权与客户版零泄密**：
  - `apps/collab-server/src/logPolicy.ts`：`authorizeLog` 新增 `watermarkPinned: { log, policy }`。传入时对象态（`log.deleted`/`client_visible`/`audience`/版本）使用水位 H 重建的 `work_log_versions` + `log_policy_versions`，不再查询可变 `work_logs`；身份、featureFlags、`log_denies`、`case_bindings`、`case_policies`、`log_privileges` 仍实时读取并参与决策。校验 pinned 对象与策略属于同一日志/工作区且版本一致；不匹配拒绝 `SNAPSHOT_INTEGRITY_ERROR`。
  - `logPolicy.ts` 的 `client_export`：水印固定时强制 pinned `log.deleted === false`、pinned `policy.audience === 'personal'` 且 `policy.client_visible === true`，并额外查询最新 `log_policy_versions` 确认当前策略未撤回 `client_visible`/audience；撤回即拒绝。
  - `apps/collab-server/src/routes/logSyncV2.ts`：`buildSnapshot` 的 `client_report` 传入 `watermarkPinned`，跳过 pinned `log.deleted` 或 `policy.client_visible !== true` 的条目，响应 `clientVisible` 改为 `policy.client_visible === true`，彻底移除硬编码 `clientVisible: true`；`log_backup` 与 `sync` 分支同样传入 `watermarkPinned`，使并发删除后的旧水位 `verify` 仍按 H 重建。
  - 回归（隔离 PostgreSQL）：`CT/logSyncV2.test.ts` 新增 `P0-A REPRO_1A`（v1 内部 `SECRET-INTERNAL-ONLY-V1` → v2 可对客；模拟 `durable_seq` 落后于 `head_seq` 时 `client_report` 403 `CLIENT_VISIBLE_REQUIRED` 且正文零出现；追上后只含 v2 且 `clientVisible:true`；最新策略撤回后旧快照 verify 失败且不泄露正文）与 `P0-A REPRO_1B`（分页期间并发删除原快照内日志：续页仍返回 v1、verify 200 且 totalCount=2；随后新建并立即删除触发增量 410 `HISTORY_HIDDEN_BY_DELETION`）。

## P1 修复状态（全部完成）

- **P1-A 增量进度不变式与超限事务**：
  - 中央 `/events`（`logSyncV2.ts`）：处理事务组前检查 `scannedCount + group.length > maxScan`；若此时 `events.length === 0 && scannedThrough === cursor.afterSeq`（首笔完整事务即超限），返回 `410 CURSOR_EXPIRED`，`details.reason = 'OVERSIZED_TRANSACTION_REBUILD_SNAPSHOT'`；`fetchCompleteChunk` 补齐护栅超过 100 块也返回同一 reason。收尾增加不变式：`hasMore && scannedThrough <= cursor.afterSeq` 直接 410 同 reason，不再产生零进展 `hasMore=true` 空页。
  - 本机 `apps/server/src/modules/teamCollab/logSyncV2.ts`：在事件页校验处增加 `page.hasMore && page.scannedThrough <= cursorAfterSeq(state.applied_cursor)` → 抛出 `409 EVENT_PAGE_NO_PROGRESS` 并停止循环（`degraded=true`，不继续空转请求）。
  - 回归：`CT/logSyncV2.test.ts` 新增 2,001 行单事务（1 条可见 work_log + 2,000 条隐藏 team_todo）超限返回 410 `OVERSIZED_TRANSACTION_REBUILD_SNAPSHOT`；`ST/logRealCentralV2.test.ts` 新增真实中央+本机 2,001 行单事务：本机收到 410 后锁定旧游标、重建快照并恢复可见日志；`ST/logSyncV2.test.ts` 新增模拟器零进展页断言只请求 1 次 `/events` 即停止。
- **P1-B 工作台启动票据、HttpOnly Cookie + CSRF、高危操作复核与 dsh 隔离**：
  - `apps/server/src/workbenchSession.ts`：移除全局静态会话令牌；新增一次性启动票据（优先读取 `WORKBENCH_BOOTSTRAP_TICKET` 并立即从 `process.env` 删除；未提供时生成随机票据，15 分钟有效、单次消费）换取的桌面会话（内存保存 `sessionId` + 页面级 `csrfToken`，12 小时有效）。会话 Cookie 名 `litigation_workbench_session`，属性 `HttpOnly; SameSite=Strict; Path=/; Max-Age=43200`；Cookie 与 CSRF 校验均使用 timing-safe 比较。
  - `apps/server/src/localApiGuard.ts`：删除 `GET /api/workbench/session`；新增 `POST /api/workbench/session/bootstrap`（校验一次性票据、成功下发 Set-Cookie 并仅返回 `csrfToken`/过期时间）与 `GET /api/workbench/session/csrf`（要求有效 HttpOnly Cookie 才返回页面 CSRF，供刷新恢复）。全部 `/api/team-collab/v2/*` 与 `/api/cases/:caseId/logs/export-v2*` 必须同时携带有效会话 Cookie 与 `X-Litigation-CSRF-Token`，静态 `X-Litigation-Workbench: 1` 或旧 `X-Litigation-Workbench-Session` 均不可替代。
  - 高危操作非纯 API 自签复核因素：删除/已删恢复/设备吊销/清稿的预览凭证 `workbench_v2_previews` 新增 `session_hash`（旧库自动补列），创建时绑定当前桌面会话哈希，消费时必须在同一桌面会话内确认；跨会话/无会话返回 `403 PREVIEW_SESSION_MISMATCH`。结合桌面启动器一次性票据 + HttpOnly Cookie + CSRF + 交互预览凭证，本机脚本/纯 API 无法自行签发桌面会话再代签高危动作。
  - `启动工作台.command`：由桌面壳生成 256-bit 一次性随机票据，通过 `/#wb_bootstrap=<ticket>` 交给首开页面，并仅通过子进程环境变量传给服务端（不导出给同 shell 的 `open` 子进程）；服务端启动日志在手工 `pnpm start` 未提供票据时打印一次性地址，提供票据时不泄露到日志。
  - `apps/server/src/dshBridge.ts`：新增 `buildDshChildEnv`，删除 `DEEPSEEK_BASE_URL`，并显式剥离 `WORKBENCH_*`、任何含 `SESSION/TICKET/CSRF/COOKIE` 的工作台环境变量及 `LITIGATION_*` 相关管理凭据；dsh/MCP 子进程即使可访问回环地址也没有桌面启动票据、HttpOnly Cookie 或 CSRF，无法取得会话或代签 V2 管理动作。
  - Web 客户端 `apps/web/src/api/client.ts` / `main.tsx`：页面启动读取 URL fragment 的一次性票据并 POST bootstrap（随后清理 hash），只把 CSRF 保存在内存；刷新时通过 `/api/workbench/session/csrf` 依赖 HttpOnly Cookie 恢复 CSRF；V2 请求自动带 `X-Litigation-CSRF-Token` 与 `credentials: same-origin`；不写 localStorage/sessionStorage。
  - 回归：`ST/logRealCentralV2.test.ts` 更新 P0-4 并新增 P1-B 伪造头回归：旧 `/api/workbench/session` 返回 404；仅伪造 `Origin/Referer/Sec-Fetch-Site` 调 bootstrap（无/伪造/已消费票据）均 401、无 `Set-Cookie`/`csrfToken`；无 Cookie 调 `/csrf` 403；Cookie 无/错 CSRF 调 V2 403；伪造头进程调 delete-preview/delete/revoke-preview/revoke 全部 403 `WORKBENCH_SESSION_REQUIRED` 且中央日志仍在；断言 Cookie 含 `HttpOnly`、`SameSite=Strict`，CSRF 与票据不在环境变量。`ST/logGuardsV2.test.ts` 新增预览凭证跨会话消费 `PREVIEW_SESSION_MISMATCH`；`ST/dshBridge.test.ts` 新增子进程环境剥离测试。
- **P1-C 纯 V2 导出按钮与历史版本日期**：
  - `apps/web/src/components/CaseLogExportControls.tsx`：导出客户版按钮禁用条件与 `previewClient()` 门禁均改为 `(!hasCustomerLogs && !personalV2ProfileId) || busy`，存在 V2 分区时即使旧 `customerExport` 为空也可发起 V2 中央过滤预览。
  - `apps/server/src/routes/teamCollab.ts`：本机 `GET /api/team-collab/v2/logs/:logId/versions` 把中央每条版本的 `logDate` 映射为 `date`（保留 `logDate` 兼容），前端版本历史日期正常显示。
  - 回归：`ST/logRealCentralV2.test.ts` P1-8 增加 versions 路由 `date/logDate` 断言；`W/clientExportManifest.test.ts` 增加按钮/预览禁用条件源码断言与 `X-Litigation-CSRF-Token` 断言。

## P2 修复状态（全部完成）

- **P2-A 补图目的地校验**：`retryV2ClientExportTimeline` 在读取案件后、任何快捷返回前加入 `assertV2ExportDestinationSafe(local.rootPath)`；`ST/logGuardsV2.test.ts` P2-3 扩展为插入坚果云落点 V2 计划并断言补图路径返回 `409 EXPORT_DESTINATION_SYNCED_CONFLICT`。
- **P2-B 已删列表分页补齐**：中央 `GET /v2/workspaces/:w/logs/deleted` 改为循环分批扫描，逐行鉴权拒绝时继续向后补齐 `limit`；下一页令牌绑定本页最后扫描到的 `row.log_id`（无论该行是否可见）；剩余判断用 `l.log_id > scanAfter` 查询。回归：`CT/logPolicyV2.test.ts` 新增 6 条已删、前 3 条 deny `view_deleted`、`limit=2` 时首页返回第 4/5 条并带下一页令牌，第二页返回第 6 条且 `nextPageToken=null`。
- **P2-C 自吊销本机锁定**：`teamCollab.ts` 设备吊销成功且目标为当前本机 `profile.deviceId` 时调用 `lockAndClearCursorV2(getDb(), profileId, 'DEVICE_REVOKED_SELF')`；在签名处注释说明当前中央 revoke 验签字段尚不含 `operationId`（幂等键），待中央协议升级后再纳入。回归：`ST/logRealCentralV2.test.ts` 新增真实现场：自吊销后本地 status `locked=true`、`applied_cursor=null`、`active_snapshot_id=null`，后续同步非 200。
- **P2-D 验收文档章节**：`docs/acceptance/2026-12-27/WORK_LOG_M2_FIELD_ACCEPTANCE.md` 移除重复标题，并补充 v0.185 证据节；空白证据表顺延为“六”。

## 修改文件清单

- 协作服务：`apps/collab-server/src/logPolicy.ts`、`routes/logSyncV2.ts`、`routes/workLogsV2.ts`；测试 `test/integration/logSyncV2.test.ts`、`logPolicyV2.test.ts`。
- 本机服务：`apps/server/src/workbenchSession.ts`、`localApiGuard.ts`、`index.ts`、`dshBridge.ts`、`routes/teamCollab.ts`、`modules/teamCollab/logSyncV2.ts`、`modules/teamCollab/logLocalStoreV2.ts`、`modules/teamCollab/clientExportService.ts`；测试 `src/tests/helpers/realCollabV2Harness.ts`、`helpers/workLogV2Simulator.ts`、`logRealCentralV2.test.ts`、`logGuardsV2.test.ts`、`logSyncV2.test.ts`、`dshBridge.test.ts`。
- 前端：`apps/web/src/api/client.ts`、`main.tsx`、`components/CaseLogExportControls.tsx`、`clientExportManifest.test.ts`。
- 启动器：`启动工作台.command`。
- 文档：本交接、`docs/handover/README.md`、`CHANGELOG.md`、`README.md`、`AGENTS.md`、`docs/acceptance/2026-12-27/WORK_LOG_M2_FIELD_ACCEPTANCE.md`、`docs/handover/HANDOVER_v0.184.md`（顶部 v0.185 更正提示）。

## 验证记录（真实隔离 PostgreSQL + 临时私有目录/合成数据）

- `pnpm --filter @litigation/shared build`：通过。
- `pnpm --filter @litigation/collab-server typecheck`：通过。
- 定向回归：`CT/logSyncV2.test.ts` 10/10、`CT/logPolicyV2.test.ts` 9/9；`ST/logRealCentralV2.test.ts` 11/11、`ST/logGuardsV2.test.ts` 5/5、`ST/logHistoryV2.test.ts` 4/4、`ST/logSyncV2.test.ts` 6/6、`ST/dshBridge.test.ts` 10/10；`W` 341/341。
- `pnpm build`：通过（含 shared、legal-mcp、collab-server、server、web；新首页资源 `index-e7qByyry.js`）。
- `pnpm test:all`：合计 **1,506 项**全通过（服务端 952、前端 341、协作 66、MCP 5、vendor 141、执行计算 1），`test:module7` PASS。
- 开关状态：`personalSync/teamLogs/caseChannels/importEnabled` 仍默认关闭、服务端强制校验，未新增任何默认开启或迁移。

## 未测项与缺环境（不得宣称通过）

- 真实桌面浏览器点击启动器 `启动工作台.command` 的一次性票据引导流程**未人工目检**（本轮以 Fastify inject + 浏览器客户端单元/源码断言验证）；真实桌面 1366×768/1440×900 键鼠验收与真实 Word/JPG 目检仍**未测/缺环境**。
- 真实 `dsh` 子进程尝试直连回环 V2 接口的现场抓包/渗透**未做**；本轮通过子进程环境剥离单测及伪造头本地进程 403 回归覆盖代码边界，真实 dsh 环境仍需隔离验收。
- 真实双设备、空白设备、100 笔时延采集（95% ≤20 秒、最慢值）**未测/缺环境**。
- 真实异机 PostgreSQL 主备 `remote_apply`、断复制/重启候选备机、R1–R10/L1–L8 灾备演练与 35 天覆盖 **未测/缺环境**；仅验证围栏函数与恢复 CLI。
- 真实受信身份服务（OAuth/OIDC PKCE）**未测/缺环境**；仍使用隔离 HMAC 登录断言。
- **未实施**：V2 `.lhb` 新格式加密备份包实际打包/验包与到期处置；中央 KMS/信封加密与本地凭据入系统钥匙串；M3/M4/M5.1 仍按范围未开放（开关默认关闭且服务端拒绝）。
- 中央设备吊销验签载荷尚未包含 `operationId`（P2-C 仅记录注释与测试边界，未变更中央协议）。

## 遗留风险与下一步

1. 现场验收前仍需完成真实桌面启动器票据目检、真实 dsh 回环隔离验证、真实双设备/桌面/主备/IdP 环境证据；不得用本轮自动化替代现场证据。
2. 若后续中央协议升级，应把 `operationId` 纳入设备吊销签名载荷并同步更新本机代理与测试。
3. 生产前需完成 IdP、KMS 信封加密、系统钥匙串及 V2 `.lhb` 备份/到期处置，沿用既有旧入口封闭与四开关默认关闭边界。
