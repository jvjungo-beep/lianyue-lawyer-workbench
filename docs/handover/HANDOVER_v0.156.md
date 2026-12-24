# HANDOVER v0.156 — 阿里云团队协作代码底座与合成数据隔离验收

- 日期：2026-12-24
- 基线：v0.155（`73ff3a0`）
- 功能分支：`feat/aliyun-collab`
- 主要提交：`7218db1`、`a4ca56c`、`b002a1c`、`0b077d9`、`1c9eff6`、`585c317`（独立审查修复）、`1ce4063`（最终复核残留修复）、`b2acf3e`（团队验包身份映射）
- 范围：模块 3 团队日志/待办、中央协作应用、共享协议及必要 Layer 0 契约。
- **实施边界：仅代码与合成数据隔离验收；未创建云资源、未部署中央服务、未迁移真实日志、未切换正式事实源。默认继续 `COLLAB_MODE=local`。**

## 1. 背景与设计决策

`docs/ALIYUN_TEAM_COLLAB_SPEC.md` 原基线为 v0.147，但当前 v0.155 已有 v0.149 的坚果云团队日志、稳定 `memberUuid`、outbox、撤回父链及离线缓存。若仍按旧 Spec 只盘点 SQLite 和团队待办，会漏迁共享日志及撤回状态。

本轮先把 Spec 升至 v1.4、以当前代码重述迁移来源，再按以下顺序实现：

1. 独立 `apps/collab-server` + PostgreSQL 事务/认证/授权/事件/快照。
2. 本机 3090 本地/远程适配、私有草稿与未决操作保全、私有日志版本。
3. 团队日志/待办/每日片段的中央回执与本机缓存。
4. 固定快照客户导出、加密本机备份、独立验包、单条恢复。
5. 合成数据迁移 dry-run、恢复保留算法与部署模板。

浏览器仍只访问本机 3090；中央 Token 只在服务端私有 `0600` 配置中，不进入 localStorage、Git、坚果云或运行日志。远端故障不回写旧坚果云存储。

## 2. 主要改动

### 2.1 中央协作应用

新增 `apps/collab-server/`：

- Fastify 5 + TypeScript + `pg` + zod，10 MiB 请求上限及统一错误 envelope。
- 11 份编号 SQL 迁移：workspace/head、成员/Token、案件/授权、操作/事件、日志版本、每日批次、团队待办、迁移映射、一次性确认、快照与不可变触发器。
- Bearer Token 哈希认证，操作者由 Token 推导；工作区、epoch、authzVersion、案件与动作授权复核。
- 统一版本化请求指纹，稳定对象 ID、同键同请求原回执、异请求 409。
- 工作区 head 锁、连续事件序号、固定 H、不可变操作回执；生产无同步副本保护时 `/ready` 与写入失败关闭。
- 日志新增/修改/版本/删除/恢复/批处理，待办状态与评论，每日预留/接管/完成/撤销，快照分页与增量事件。
- 成员会话二次确认以 Token 哈希为 HMAC 密钥，中央秘密无需下发到各成员电脑；确认绑定目标、版本、未来操作号、原因与有效期。

### 2.2 本机 3090 存储与业务适配

新增 `apps/server/src/modules/teamCollab/` 多组服务：

- `localStore.ts`：草稿、未决操作、远程缓存/游标、私有版本/回执、任务、确认、跨系统子回执与每日远程映射。
- `remoteConfig.ts` / `remoteClient.ts`：私有 Token 配置、固定请求发送、结果不明回查；普通 HTTP 404 不等于中央未执行。
- `remoteSync.ts`：同一 SQLite 事务应用完整事件页、核验快照清单、按事务边界推进游标；异常整页回滚。
- `localLogVersions.ts` / `localBaselineService.ts`：私有日志只追加版本与 tombstone；旧行首次编辑先 `VACUUM INTO` 独立备份，再建立“当前行基线”，不推造旧历史。
- `crossSystemService.ts`：单条转日志固定批次/子操作号、中央日志与本机待办分步回执；共享总控缺条件写与回查时只提示人工核对，不发覆盖写。
- `remoteDailyService.ts`：原始每日批次留本机，只有律师明确选择的片段进入中央；完成映射防止刷新后重复归口。

`caseLogService.ts` 保持旧接口响应兼容；原始正文只以 trim 判空，不再 trim 后覆盖。私有删除保留 tombstone，现有列表默认过滤已删项。新表按需初始化，不在服务启动时回填真实日志。

### 2.3 固定快照导出、备份与恢复

- `clientExportService.ts`：客户版先预览明确范围与目录身份，再以固定日志清单生成；远程旧无计划导出入口拒绝。
- `caseLogExporter.ts`：复用现有 Word/JPG 生成器；计划导出按操作号固定文件名，同号复用，中断只补登记或 JPG 步骤。
- `logBackup.ts`：注入式固定快照，不含草稿、未决、待办、每日整批原文、案卷或凭据；`scrypt + AES-256-GCM + ZIP` 认证加密，文件名只含随机 backupId。
- 备份任务 `queued/running/verifying/verified/failed`，同操作号幂等、异参 409；独立读取器在空白目录核验解密、展开限制、路径、版本链、删除、计数与摘要后才发布。
- `logRestoreService.ts` / `logDeleteService.ts`：预览、版本绑定二次确认、原操作号执行/回查；只追加目标一条新版，无整案覆盖入口。

### 2.4 桌面端

- `CaseLogPanel`：2 秒本机草稿、刷新恢复、固定操作号、待核实回查、冲突三方对照、原始空白保留。
- `CaseLogHistory`：逐版差异、回退预览与原因确认；已删入口在空列表仍可进入，恢复保留删除历史。
- `CaseLogExportControls` / `LogBackupSettings`：客户版与本机备份分入口，展示范围、任务、位置及验证状态。
- `DailyCaseLog`：本机草稿与固定归口操作号；远程仅明确共享选中片段。
- `TeamLogControls` / `TeamSchedulePage`：中央同步状态、degraded/stale、稳定成员 ID 分列；本地坚果云模式保持原行为。

### 2.5 迁移、恢复与运维模板

- `migration/`：只接受显式合成 fixture，盘点 SQLite、团队日志事件/outbox/cache、待办、身份与案件 alias；分类重复、坏文件、孤儿事件、缺 parent、未决操作并输出去敏摘要。
- `recovery/`：35 天窗口、起点基线、WAL/时间线依赖、冷启动、断档、周配额、升级保护、容量预警与只读轮换候选；没有实际删除函数。
- `deploy/aliyun-collab/`：Compose/Nginx/env 示例和显式隔离备份恢复脚本，均标记未部署。
- 根构建、测试及 `.github/workflows/ci.yml` 已纳入中央应用；嵌入式 PostgreSQL 只用于临时隔离测试。

## 3. 新增/变更接口

### 3.1 中央 `/v1/workspaces/:workspaceId`

- `GET /health`、`GET /ready`（服务级，无 workspace 前缀）。
- `GET /snapshot`、`GET /snapshot/:snapshotId/verify`、`GET /events`。
- `GET /operations/:operationId`、`POST /confirmations`。
- `POST /logs`、`PATCH /logs/:logId`、`GET /logs/:logId/versions`、`GET /logs/deleted`。
- `POST /logs/:logId/delete`、`POST /logs/:logId/restore`、`POST /log-batches`。
- `POST /todos`、`POST /todos/:todoId/events`。
- `POST /daily-batches`、`POST /daily-batches/:batchId/complete`、`POST /daily-batches/:batchId/assign`、`POST /daily-batches/:batchId/items/:itemId/cancel`。

### 3.2 本机 3090

- 状态/草稿：`GET /api/team-collab/status`；`GET/PUT/DELETE /api/team-collab/drafts[/:draftId]`。
- 历史/恢复：`GET /api/cases/:caseId/logs/:logId/versions`、`GET /api/cases/:caseId/logs/deleted`、`POST .../baseline`、`POST .../restore-preview`、`POST .../restore`。
- 确认/回查：`POST /api/team-collab/confirmations`、`GET /api/team-collab/operations/:operationId`。
- 计划/导出：`POST /api/team-collab/log-export-preview`，兼容扩展 `POST /api/cases/:caseId/logs/export` 接收 `planId + operationId`。
- 备份：`POST /api/team-collab/log-backups`、`GET /api/team-collab/log-backups/:jobId`、`POST /api/team-collab/log-backups/verify`。
- 每日归口扩展固定 `operationId`，旧本机调用仍兼容。

## 4. 已实测项

### 4.1 构建与全量自动化

最新 main 合并代码真实执行 `pnpm build` 与 `pnpm test:all`：

| 组件 | 结果 |
| --- | ---: |
| Server | 739/739 |
| Web | 273/273 |
| Collab Server | 28/28 |
| Legal MCP | 4/4 |
| Python | 140/140 |
| 执行计算 | 1/1 |
| **合计** | **1185/1185，0 失败** |

中央 28 项包含真实 PostgreSQL 两连接/双 API 场景、7 项协议单测、3 项本机客户端跨端场景及独立审查新增的作者撤权、历史/备份授权、混合可见事务和 processing 恢复场景。第三项跨端场景以中央真实 `sequence` 生成并验出加密团队备份。测试自动启动临时 PostgreSQL 18，结束后关闭并删除临时目录；没有用 mock 或 SKIP 冒充通过。

### 4.2 真实中央与本机联调

- A1/C1/C2/C4/S1/S2/I1 与每日未委托原子场景通过。
- A/B 两个本机 SQLite 经 HTTP 与中央同步：十次重放同回执、并发编辑一笔成功、B 只读授权案件、坏游标零推进、清缓存重建不丢未决操作。
- 团队待办到期时间/来源/案件快照、双评论与办结状态通过。
- 每日明确片段归口后刷新不重复出现，远程日志未混入私有 `case_logs`。

### 4.3 备份、导出与迁移恢复工具

- 备份核心 9/9：错密码、篡改、截断、恶意路径、重复项、缺链、幂等、复用与发布后补台账。
- 迁移/恢复 11/11：团队日志撤回/outbox/坏文件/重放及 35 天、时间线、容量与清理审批。
- 运行层 3/3：真实加密备份生成与解密验包、同内容复用、客户 Word/JPG 同号复用、旧行先备份再建基线。

### 4.4 真实隔离浏览器

`apps/server/scripts/test-team-collab-workbench.mts` 使用独立端口、临时存储和合成案件，通过：

- 当前四页签；草稿刷新恢复、原文保存、编辑与逐版历史。
- 删除二次确认、空列表已删恢复。
- 固定计划客户版 Word/JPG、真实加密备份“已验证”。
- 实际实现截图已人工核对，无真实案卷或个人信息。

## 5. 实测中修复的问题

- PostgreSQL 事件唯一约束错误列名、恢复日期摘要类型、不可见事务游标推进。
- 本机快照 workspace 身份、待办增量 history 覆盖、私有配置坚果云结果类型误判。
- 旧库无团队 outbox 表时基线失败、保存后编辑器收起导致状态提示不可见。
- 客户版/中央 Schema 命名、稳定对象 ID、评论与状态基态、每日远程刷新映射。

### 5.1 独立安全与事务审查

首轮独立审查未确认 Critical，确认 13 项 Important。已逐项修复并补回归：本机删除/草稿确认、版本强制与批量来源校验、作者动作授权、历史/备份分项权限、remote 旧坚果云双写、撤权缓存、混合可见事务、processing 恢复、团队备份 DTO/多页、backupId 包恢复链、Token 父目录软链、前端迟响应及部署模板/明文 dump。

中央新增真实 PostgreSQL 审查场景，本机新增删除/草稿/远程零发布/撤权/分页/软链专项；最终 1185 项全量及严格确认后的浏览器闭环均通过。原审查代理复核确认 13 项 Important 已修复；后续两项部分修复（团队备份 sequence/DTO/分页、backupId 持久化与 Web 传递）及其团队身份映射残留也已闭环，本轮范围内无遗留 Critical/Important。测试不替代生产上线验收。

## 6. 未测项与上线边界

**本轮不是阿里云上线，也不满足生产 Go/No-Go。** 以下均未实施或未验收：

1. 云主机、域名、OSS、Nginx、生产 PostgreSQL、同步副本与网络资源未创建/部署。
2. 真实日志 dry-run、最终冻结、中央试导入、双读核对、正式迁移及灰度切换未执行。
3. 两台真实电脑连接真实云端的 §13.2 验收未执行。
4. 异机 `remote_apply`、RPO=0、真实 PITR、RTO≤4 小时、真实 35 天连续覆盖及月度恢复未验证。
5. R1–R10 的生产故障与容灾放行未完成；本轮只有代码、算法及适用的合成数据测试。
6. 真实微信、外部模型、共享总控写端及 OCR 云端联动未调用；金助理仍停用。
7. 中央崩溃遗留 processing 已有租约与尝试恢复：证明无提交事件才允许同键续作；已有事件但缺回执转为 unknown 并要求人工 reconciliation，生产崩溃恢复演练仍未执行。
8. 共享总控在缺少条件写、幂等回执与回查时只支持人工核对办结。

## 7. 后续建议

1. 独立审查如有 Critical/Important，先修复并重跑全部门禁。
2. 后续单独授权云端试点：先复查主机/资源/域名/备份责任人，再部署 `lianyue-pilot`，禁止直接写正式库。
3. 用两台真实电脑和虚构数据完成 §13.2，再做真实数据 dry-run、身份映射和最终冻结核对。
4. 生产首写前必须补齐异机同步持久化、独立恢复证据和全部 Go/No-Go；在此之前保持 `COLLAB_MODE=local`。
