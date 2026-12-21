# 阿里云团队协同服务实施 Spec

- 文档版本：v1.0（待评审／待实施）
- 日期：2026-12-21
- 所属模块：模块 3「团队办案日志与多用户任务」；涉及 Layer 0 的仅包括配置、认证、安全和部署底座
- 目标部署主机：`47.107.140.75`（用户指定）
- 当前状态：方案设计已完成，尚未连接服务器、修改代码、创建云资源或迁移数据
- 核心决策：**保留各成员本机工作台，在阿里云新建独立中央协作服务，只将团队日志与团队待办迁移为中央权威数据；不将案卷、个人主数据库、OCR、密钥或现有 3090 服务整体暴露到公网。**

> 安全说明：用户已提供后续授权部署所需的 SSH 私钥，但私钥路径、内容、密码、AccessKey、成员 Token 和数据库密码均不纳入本文或版本库。实施时凭据只能保存在本机或服务端非同步私有目录，权限必须为 `0600` 或使用受控 Secret Manager。

---

## 0. 文档目的与实施约束

本 Spec 用于指导阿里云团队协作服务的设计、开发、迁移、部署、验收和回滚，实施前应完成评审。任何实际修改仍须遵守：

- `AGENTS.md`
- `docs/AI_WORK_DISCIPLINE.md`
- `docs/architecture/modules.md`
- 实施时最新 `docs/handover/HANDOVER_v*.md`

### 0.1 已确认事项

1. 采用阿里云中央共享方案，不再以坚果云作为团队日志和团队待办的长期权威同步层。
2. 目标主机为 `47.107.140.75`。
3. 现有 OCR／模型服务继续运行，中央协作服务与其隔离，不改变 PRO 4000 调用协议。
4. 浏览器继续使用各成员本机 `127.0.0.1:3090`，不直接访问中央数据库，也不直接把现有 3090 反向代理到公网。
5. 中央只承担模块 3 的团队协同事实源，案卷原件和本机私有数据不上云。
6. 第一版断网时只读缓存、禁止新写，不做离线自由编辑和自动合并。

### 0.2 实施前待确认事项

| 项目 | 当前状态 | 处理方式 |
| --- | --- | --- |
| SSH 登录用户名 | 未提供 | 首次连接前确认，不假设为 root/ubuntu |
| 协作域名 | 未提供 | 推荐 `collab.<现有域名>`，DNS A 记录指向目标主机 |
| 主机 OS、CPU 架构、内存、磁盘 | 未检查 | 经授权后只读检查 |
| 80/443/8790 与现有反代占用 | 未检查 | 经授权后只读检查，不停止现有服务 |
| 私有 OSS Bucket | 未确认 | 复用现有或单独创建，禁止公共读 |
| 正式成员清单 | 当前按两位协作者设计 | 上线前确认姓名、角色和中央 memberUuid |
| 维护窗口 | 未确定 | 正式切换前安排低峰短暂时段 |

上述未确认项不得被写成已验证事实。

---

## 1. 背景与真实现状

### 1.1 当前权威数据并非完全一致

当前代码与部分架构目标文档存在差异，实施必须以真实代码为准：

1. **案件日志与每日日志**：权威数据是本机 SQLite，主要表为 `case_logs`、`daily_case_log_batches`、`daily_case_log_items`；不是坚果云 Markdown，也不是可随意删除的只读缓存。
2. **团队待办**：权威数据是共享目录中的 `items/*.json` 与 `events/<todoId>/*.json` 不可变文件。
3. **成员身份**：当前 `personKey` 由本机成员目录绝对路径哈希产生，换电脑或挂载点可能变化；生产代码中尚无完整 `memberUuid`。
4. **案件身份**：模块 3 当前主要使用本机 `caseId`；跨机迁移需复用 `case_identity_bindings` 和案卷 `_案件元数据.json` 中的 `portableId`。
5. **读取缓存**：日志没有独立远端读缓存；待办每次扫描文件物化，目录离线时没有完整历史快照缓存。
6. **当前请求头不是公网认证**：`X-Litigation-Workbench` 和 `X-Litigation-Direct-User` 可伪造，不能作为中央用户身份依据。

### 1.2 可复用资产

- 日志和每日批次已有 `operationId` 幂等基础。
- 团队待办已有 item/event、canonical/alias、`baseStatusEventId` 和冲突物化规则。
- 微信写操作已有“结果不明先按原 operationId 回查”的模式。
- 案件已有 `case_identity_bindings` 与可移植身份机制。
- 本地 SQLite 已有 `VACUUM INTO` 一致性备份约定。
- 删除已有 UI 二次确认与 Agent 审批闸门，必须继续保留。

### 1.3 不能采用的捷径

1. 不可直接把当前本地 Fastify/3090 暴露到公网。
2. 不可把 SQLite 文件放到阿里云共享目录、NFS 或坚果云共同读写。
3. 不可只做“坚果云路径替换为 URL”，而忽略稳定身份、并发版本、删除传播和同步游标。
4. 不可长期双写坚果云与阿里云并同时把两者视为权威。
5. 不可在迁移时按姓名自动合并成员、按案名自动合并案件。
6. 不可把本地 SQLite 事务描述为覆盖远端写入的跨库原子事务。

---

## 2. 目标与非目标

### 2.1 目标

- [G1] 两名或多名成员可通过各自本机工作台共享团队日志和团队待办。
- [G2] 中央服务是唯一的团队协同权威事实源，本机缓存可删除重建。
- [G3] 跨机器、跨目录的成员和案件身份保持稳定。
- [G4] 网络重试、服务重启和重复消息不会制造重复日志或待办。
- [G5] 并发编辑不能静默覆盖，冲突必须可见。
- [G6] 删除继续二次确认/审批，并通过 tombstone 同步，重建缓存不复活。
- [G7] 断网可读最后快照并明确降级，禁止新写，恢复后从游标续传。
- [G8] 历史数据可 dry-run、可重放、可核对、可回滚，旧数据不立即删除。
- [G9] 部署不影响现有 OCR／模型网关和其他本机业务。
- [G10] 备份可恢复，安全与上线门槛可实测。

### 2.2 非目标

- 不迁移案卷原件、OCR 分片、`.dsh-runtime`、个人 API Key、微信/金助理凭据。
- 不将单人主 SQLite、WAL、进程锁放进任何共享同步目录。
- 不在第一版实现通用多租户 SaaS、复杂组织权限或公开注册。
- 不在第一版实现断网自由编辑后的自动合并。
- 不改变 OCR 模型、网关、串行队列、页数/大小限制和现有 9443 业务配置。
- 不恢复金助理默认屏蔽的立案链。
- 不把模块 2 的所有单案 deadlines 一并中央化；涉及本地 deadlines 与中央日志的混合 batch 按本 Spec 的补偿协议处理。

---

## 3. 总体架构

```text
成员 A 浏览器                    成员 B 浏览器
    │                                │
    ▼                                ▼
本机 127.0.0.1:3090              本机 127.0.0.1:3090
    │                                │
    │ HTTPS + 成员独立 Token         │
    └──────────────┬─────────────────┘
                   ▼
        https://collab.<域名>
                   ▼
         47.107.140.75 : 443
                   ▼
        Caddy 自动 HTTPS/反向代理
                   ▼
      collab-api（仅 127.0.0.1:8790 或容器内网）
                   ▼
       PostgreSQL（仅 Docker 内网）
                   │
                   ▼
        私有 OSS 加密版本化备份
```

### 3.1 职责划分

| 层 | 职责 | 非职责 |
| --- | --- | --- |
| 本机 Web/服务端 | 现有 UI、身份映射、远端适配、本地快照、离线状态、业务校验 | 不作为公网中央服务 |
| 中央 collab-api | 认证授权、幂等、事务、事件流、快照、同步游标、审计 | 不处理 OCR，不保存案卷原件 |
| PostgreSQL | 中央权威日志/待办/事件与操作记录 | 不暴露公网 |
| 本机 SQLite | 远端缓存、同步游标、结果不明操作记录 | 不再是团队共享权威数据 |
| 坚果云旧数据 | 迁移来源与只读归档 | 切流后不再接受团队协同写入 |

---

## 4. 阿里云基础设施规范

### 4.1 推荐运行形态

优先使用 Docker Compose：

- `collab-api`
- `postgres`
- `caddy`

推荐目标系统为 Ubuntu 24.04 LTS；若目标主机现状不同，先评审兼容性，不擅自重装或升级操作系统。

### 4.2 目录与权限

```text
/opt/lianyue-collab/
├── compose.yml
├── Caddyfile
├── .env                  # root 0600，不进 Git
└── scripts/
    ├── backup.sh
    ├── restore.sh
    └── healthcheck.sh

/srv/lianyue-collab/
├── postgres/
├── backups/
└── logs/
```

要求：

- `.env` 只存中央数据库密码、中央签名秘密等；不得保存 SSH 私钥。
- OSS 优先使用 ECS RAM 角色；必须使用 RAM 用户时仅授予指定 Bucket 最低权限。
- 数据库、备份和日志目录不允许无关系统用户读取。
- 运行日志不记录 Token、日志正文、案卷内容或完整敏感请求体。

### 4.3 端口与安全组

| 端口 | 用途 | 策略 |
| --- | --- | --- |
| 80 | HTTP 跳转 HTTPS、证书签发 | 可公开 |
| 443 | 协作服务唯一公开业务入口 | 公开 |
| 22 | SSH 管理 | 仅管理 IP，使用既有密钥 |
| 8790 | collab-api | 仅本机或 Docker 内网 |
| 5432 | PostgreSQL | 仅 Docker 内网，不映射公网 |
| 9443 | 现有模型/OCR 网关 | 保持原配置和访问规则 |

部署前后均须验证现有 9443 健康，不得因安装反代或修改安全组影响现有服务。

### 4.4 初始资源边界

在只读盘点后确定最终值，初始建议：

- collab-api 内存上限 512MiB；
- PostgreSQL 内存上限 1GiB；
- Caddy 内存上限 128MiB；
- 日志轮转，限制磁盘占用；
- 容器 `restart: unless-stopped`，数据库异常不得执行破坏性初始化。

若资源不足，不得挤占 OCR 导致现有业务不稳定；应降低非关键配置或改用独立小 ECS。

---

## 5. 身份、认证与授权

### 5.1 三类稳定标识

#### `workspaceId`

所有中央表、查询和事件均带工作区边界。首期：

- `lianyue-pilot`：迁移与双机测试；
- `lianyue-main`：正式数据。

#### `memberUuid`

中央生成永久 UUID，替代目录路径哈希。建立一次性映射：

```text
旧 personKey + 旧目录 + 姓名 + 可选 lawyerId
                  ↓ 人工核对
             中央 memberUuid
```

同名成员不得自动合并；无法唯一映射的记录进入人工核对队列。

#### `portableCaseId`

复用 `case_identity_bindings` 和案卷元数据，将各机本机 `caseId` 映射为统一案件身份。出现一对多或冲突时 fail-closed。

### 5.2 成员 Token

- 每位成员独立随机高强度 Token。
- 中央只存 Token 哈希，支持过期、吊销和轮换。
- Token 存本机服务端私有配置，权限 `0600`。
- 禁止进入 localStorage、Git、坚果云、日志和其他成员电脑。
- 操作人由中央根据 Token 得出，不信任客户端提交的 `memberUuid/operatorPersonKey`。

### 5.3 角色

首期最小角色：

- `admin`：成员管理、迁移和运维，不默认用于日常写作；
- `lawyer`：日志/待办读写与本人权限内操作；
- `assistant`：按工作区授权读写；
- `read_only`：只读。

所有查询必须同时校验 `workspaceId + memberUuid + 资源归属`。跨工作区访问统一拒绝，不返回资源是否存在。

---

## 6. 中央数据模型

### 6.1 核心表

#### `workspaces`

- `id`
- `name`
- `created_at`

#### `members`

- `id`
- `workspace_id`
- `display_name`
- `role`
- `status`
- `created_at`

#### `member_tokens`

- `id`
- `member_id`
- `token_hash`
- `created_at`
- `expires_at`
- `revoked_at`

#### `case_bindings`

- `workspace_id`
- `portable_case_id`
- `case_name_snapshot`
- `case_number_snapshot`
- `created_at`
- `updated_at`

#### `collab_operations`

- `workspace_id`
- `operation_id`
- `operation_type`
- `request_hash`
- `response_json`
- `created_at`

约束：`UNIQUE(workspace_id, operation_id)`。

#### `collab_events`

- `seq BIGSERIAL`：中央递增同步游标
- `workspace_id`
- `event_id`
- `aggregate_type`
- `aggregate_id`
- `event_type`
- `actor_member_id`
- `operation_id`
- `payload_json`
- `created_at`

`collab_events` 为不可变事实流，业务快照是查询投影。所有增量同步按 `seq`，不按各机本地时间。

#### 业务快照表

- `work_logs`
- `daily_log_batches`
- `daily_log_items`
- `team_todos`
- `team_todo_events`

至少包含工作区、稳定案件/成员标识、`revision`、创建/更新时间及必要 tombstone。

### 6.2 本机新增缓存

本机 SQLite 仅允许末尾增量新增：

- `remote_log_cache`
- `remote_todo_cache`
- `remote_sync_cursor`
- `remote_pending_operations`
- `remote_sync_status`

这些缓存必须可删除重建；不得把现有本地日志表误改为可随意丢弃的缓存，直到正式迁移完成。

### 6.3 数据不变量

1. 同一工作区内 operationId 唯一。
2. 同 operationId 同完整请求返回第一次结果；不同请求返回 409。
3. 更新必须带 `expectedRevision`，版本不符返回 409。
4. 所有删除均有 tombstone，并进入事件流。
5. 历史作者姓名、案件名和案号使用快照，不随名册/案件后续变化而改写。
6. 未委托日志允许 `portableCaseId=null`。
7. 共享数据不得包含本机绝对路径、Token 或个人配置。

---

## 7. 写入、重试、同步与冲突协议

### 7.1 正常写入

```text
用户保存
  → 本机固定 operationId
  → 本机计算完整请求指纹
  → HTTPS 提交中央
  → 中央单事务写 operation + event + 快照
  → 返回原结果与 serverRevision
  → 本机更新缓存
  → UI 显示“已同步”
```

中央未明确确认前不得显示“已共享/已同步”。

### 7.2 结果不明与回查

```text
请求超时/连接中断
  → 保留原 operationId 与原请求
  → GET /operations/:operationId
  → 已存在：返回第一次结果
  → 不存在：按原 operationId 和原内容重试
```

禁止生成新 operationId、修改内容后复用旧键或盲目重复创建。`remote_pending_operations` 必须持久化，不能只靠进程内 Map。

### 7.3 增量同步

- 可见面板每 15 秒同步一次；
- 用户点击“同步”立即拉取；
- 本机写成功后立即更新缓存；
- 按 `after=cursor` 拉取并在一个本地事务中应用事件和推进游标；
- 乱序响应不得覆盖新快照；
- 后续若需要秒级实时性，可在同一事件协议上增加 SSE，不改变数据模型。

### 7.4 并发规则

- 日志编辑/合并/删除使用 revision 乐观锁；冲突返回 409 并提示刷新。
- 团队待办保留 `baseStatusEventId` 分支物化规则，不能简单 last-write-wins。
- 同父状态出现不兼容完成/取消/改派时，保留冲突或明确拒绝，冲突后仅允许评论。
- 每日归口与撤销、未委托与归案必须互斥。
- 每日批次以 operationId 中央预留 `processing/completed/failed`，避免双机重复模型调用。

### 7.5 删除与导出

- UI 删除继续二次确认，Agent 继续 `agentApprovals` 审批。
- 删除为 tombstone，不做中央物理删除。
- 删除同步后本机缓存移除，重建全量快照也不能复活。
- 日志编辑保留历史版本。
- Word/JPG 导出固定使用同一 `serverRevision` 快照；输出仍写本机案卷目录。

### 7.6 离线策略

第一版：

- 断网可读最后同步快照；
- 显示 `degraded/stale` 和最后同步时间；
- 禁止新增、修改、删除；
- 已提交但结果不明的请求只允许原 operationId 回查；
- 恢复网络后从最后游标续传。

不做离线自由编辑和自动冲突合并。

---

## 8. 中央 API 契约

### 8.1 基础端点

```text
GET  /health
GET  /ready

GET  /v1/workspaces/:workspaceId/snapshot?after=:cursor
GET  /v1/workspaces/:workspaceId/events?after=:cursor&limit=200

POST  /v1/workspaces/:workspaceId/logs
PATCH /v1/workspaces/:workspaceId/logs/:logId
POST  /v1/workspaces/:workspaceId/logs/:logId/delete

POST /v1/workspaces/:workspaceId/daily-batches
POST /v1/workspaces/:workspaceId/daily-batches/:batchId/assign

POST /v1/workspaces/:workspaceId/todos
POST /v1/workspaces/:workspaceId/todos/:todoId/events

GET /v1/workspaces/:workspaceId/operations/:operationId
```

本机现有 `/api/team-todos/sync` 应触发真正的远端增量拉取，而不是再次执行本地目录扫描。

### 8.2 请求要求

写请求必须包含：

- `Authorization: Bearer <memberToken>`
- `Idempotency-Key: <operationId>`
- 请求体的 `operationId`（如现有模型已有）
- 更新时的 `expectedRevision`
- 必要的 `workspaceId/portableCaseId/sourceTodoId`

### 8.3 错误语义

| 状态 | 场景 | 客户端动作 |
| --- | --- | --- |
| 400 | 结构/字段非法 | 修正输入，不自动重试 |
| 401 | Token 无效/吊销 | 停止写请求，重新配置，不循环重试 |
| 403 | 非成员/越权/审批不足 | 拒绝，不泄露资源存在性 |
| 404 | 仅用于已确认可见范围内的资源不存在 | 刷新快照 |
| 409 | operationId 指纹冲突、revision 冲突、状态冲突 | 保留原请求，刷新后人工处理 |
| 410 | 已删除且策略禁止继续修改 | 不自动恢复 |
| 413 | 请求体/正文超限 | 拒绝 |
| 429 | 限流 | 指数退避 + jitter |
| 500/503 | 中央故障 | 保留操作并进入 degraded，不伪报成功 |

### 8.4 限制

- 保留现有日志正文长度、每日批次和 Unicode 校验；正文长度按码点计算。
- 混合 batch 继续最多 100 条。
- 中央请求体设置明确上限，超过返回 413。
- 时间统一 UTC 存储；用户填写的日志日期/发生时间保留原始时区语义。

---

## 9. 本机模块改造方案

### 9.1 代码边界

建议新增独立可部署应用：

```text
apps/collab-server/
├── src/index.ts              # 仅启动、中间件和路由注册
├── src/routes/teamCollab.ts
├── src/modules/teamCollab/
├── migrations/
└── tests/

deploy/aliyun-collab/
├── compose.yml
├── Caddyfile
├── backup.sh
├── restore.sh
└── README.md
```

本机模块 3 只修改所属文件：

- `apps/server/src/routes/teamCollab.ts`
- `apps/server/src/caseLogService.ts`
- `apps/server/src/teamTodoService.ts`
- `apps/server/src/teamTodoStore.ts`
- `apps/server/src/caseTodosLogsBatchService.ts`
- `apps/server/src/modules/teamCollab/`（新增远端适配）
- `apps/web/src/api/teamCollab.ts` 与所属组件

旧 Service 文件路径不搬动；本机 `db.ts` 仅末尾增量追加；共享 types 只增不破。

### 9.2 存储适配

在本机模块 3 内定义存储接口及三种实现：

- 现有本地实现（迁移前/回滚）；
- 阿里云远程实现（切流后）；
- 旧数据导入实现（一次性迁移）。

前端 URL 与大多数 `teamCollabApi` 方法保持不变，浏览器不直接连接中央。

### 9.3 团队待办先行

优先抽出现有 item/event reducer，使文件版与中央版共用契约测试：

- operationId 完整指纹；
- canonical item/alias；
- baseStatusEventId；
- 完成、回复、恢复、取消、改派；
- 冲突和 issues。

`teamTodoStore.ts` 在切流后仅作为 legacy importer/参考，不再承担生产写入。

### 9.4 日志与每日批次

- 增加 revision、tombstone、memberUuid、portableCaseId。
- 每日批次中央预留，避免重复模型调用。
- 未委托“团队待办 + null-case 日志”在中央同一事务完成。
- 模型异常仍保留完整原文，不篡改历史空白和换行。

### 9.5 混合 batch

现有 `BEGIN IMMEDIATE` 不能覆盖远端日志写入。改为：

- 请求级 `batchOperationId`；
- 子操作独立回执与状态；
- 可重试的持久化记录；
- 明确的补偿协议；
- 部分成功如实展示；
- 未全部完成不得返回“整批原子成功”。

涉及模块 2 本地 deadlines 的部分不在本期强行中央化。

### 9.6 前端设置与状态

`TeamTodoSettings` 从“两个坚果云目录”改为：

- 工作区；
- 当前成员；
- 最近同步时间；
- degraded/stale 状态；
- 迁移与冲突提示；
- 本机私有微信绑定。

同名成员列按 memberUuid 区分；当前操作人缺失时不得默认第一名成员。创建/办结/改派失败重试必须保留原请求和 operationId。

---

## 10. 数据迁移方案

### 10.1 阶段 A：Dry-run

只读盘点：

- 各机 SQLite 的日志、每日批次和事项；
- 坚果云待办 items/events；
- 旧 personKey、目录、lawyerId；
- 本机 caseId、portableId 和案卷元数据；
- 冲突副本、损坏 JSON、超大文件、软链、临时文件、重复 operationId、孤儿事件和无法映射项。

输出总数、可导入数、跳过数、冲突数、待人工数和 SHA-256 摘要。Dry-run 不写中央、不删旧数据。

### 10.2 阶段 B：身份映射

生成并人工确认：

1. `旧 personKey → memberUuid`
2. `旧 lawyerId → memberUuid`
3. `本机 caseId → portableCaseId`

不能唯一确定的记录进入隔离清单，不得猜测。

### 10.3 阶段 C：备份与试导入

- SQLite 使用 `VACUUM INTO` 一致性备份。
- 坚果云原文件保持只读。
- 待办保留 todoId/eventId、operationId、时间、正文、baseStatusEventId 和冲突状态。
- 日志保留原始 ID、正文空白、换行、时间和作者快照。
- 导入可重复执行，重复运行只新增/跳过/报告，不重复入账。

### 10.4 阶段 D：双读核对

按成员、案件和日期比较：

- 记录数和正文哈希；
- 待办当前状态；
- 事件数量、顺序和 base 关系；
- 作者、案件名和案号快照；
- 待办与日志互链；
- 每日批次及归口状态。

### 10.5 阶段 E：正式切换

1. 低峰维护窗口暂停写入；
2. 最后一次增量导入；
3. 最终计数与哈希核对；
4. 切换 `COLLAB_MODE=remote`；
5. 开放一名真实成员灰度，再开放全部；
6. 旧 SQLite/JSON 保留只读，不立即删除。

### 10.6 回滚

- 中央暂时不可用：只读缓存、禁止新写，不自动回坚果云写。
- 部署异常：回滚上一个 Docker 镜像。
- 数据异常：停止写入，从事件流/备份恢复。
- 必须恢复旧系统时：先导出切流后新增中央事件并回放校验，再切回旧适配器，禁止直接回到旧数据造成新日志丢失。

---

## 11. 部署与发布

```text
功能分支开发
  → pnpm build + pnpm test:all
  → 合并 main、发布版本和 annotated tag
  → GitHub Actions 构建 collab-api 镜像
  → 推送私有 GHCR
  → ECS 拉取指定版本镜像
  → 数据库增量迁移
  → docker compose up -d
  → health/ready + 双机同步验收
```

要求：

- 镜像不包含 `.env`、案卷、密钥或运行时数据库。
- ECS 只保存私有仓库只读拉取凭据。
- 每次部署记录镜像版本和数据库 migration 版本。
- 不在服务器直接修改业务源码。
- 部署失败保留旧容器，不先停止旧版再寻找新镜像。
- 数据库迁移仅增量、可回滚或有明确前向修复方案，禁止 destructive migration。

---

## 12. 安全、备份与监控

### 12.1 安全

- 全链路 HTTPS，拒绝明文生产 Token。
- Caddy 自动证书和续期监控。
- 请求限流、大小限制、安全响应头。
- 中央日志仅记录 operationId、成员、时间、状态码和版本，不记录正文或 Token。
- OSS 私有、加密、版本化，禁止公共读。
- 定期进行端口、依赖和镜像安全检查。

### 12.2 备份目标

- RPO ≤ 1 小时：每小时 PostgreSQL `pg_dump` + SHA-256 清单上传私有 OSS。
- RTO ≤ 4 小时：部署、配置模板和恢复步骤可复现。
- 每日 ECS 快照。
- OSS 版本至少保留 35 天。
- 每月在干净环境做一次恢复并核对计数/哈希。

### 12.3 监控

- 容器运行状态；
- `/health`、`/ready`；
- 磁盘超过 70%；
- 证书到期；
- PostgreSQL 连接和慢查询；
- API 5xx；
- 最近备份时间；
- 成员同步游标长期停滞；
- 现有 9443 服务健康。

---

## 13. 测试与验收矩阵

### 13.1 自动化契约测试

#### 幂等与重试

- 同键同请求跨两个中央实例并发只产生一条记录。
- 同键不同正文、作者、负责人、日期、案件或 source 链接均 409。
- 服务重启后仍幂等。
- 中央提交成功但响应超时，按原 operationId 回查不重复。
- 重试不得改变 baseStatusEventId、操作类型或生成新 ID。

#### 身份与权限

- 同一成员换目录仍同一 memberUuid。
- 同名成员不按姓名合并。
- 同一案件在两机本机 ID 不同但 portableCaseId 相同。
- 一对多案件映射 fail-closed。
- 伪造 memberUuid/operatorPersonKey 不能越权。
- 跨 workspace 不泄露资源存在性。

#### 并发与同步

- 日志并发编辑、编辑与删除、合并与导出均不能静默覆盖。
- 待办同 base 完成/取消、不同改派保持冲突或明确 409。
- 游标增量无重复、无遗漏，乱序响应不覆盖新快照。
- tombstone 同步和全量重建不复活。
- 离线显示最后快照并禁止新写，恢复后从游标续传。
- 删除本机缓存可完整重建。

#### 业务边界

- 未委托日志与团队待办在中央一个事务完成。
- 每日归口与撤销并发互斥。
- 正文长度、Unicode、CR/LF 和原始空白保持。
- 混合 batch 九种操作、空批次、超过 100 条、未知操作、跨案 ID、部分失败均有明确结果。
- `merge_logs` 未经二次确认不得删除 source。
- 导出固定 revision，继续不输出作者，JPG 失败不阻断 Word。

### 13.2 两机一云端到端验收

至少使用两台真实电脑和 `lianyue-pilot`：

1. A 新建日志，B 在 15 秒左右可见。
2. A 创建待办，B 办结，A 看到完整事件。
3. 同一请求重试十次只产生一条记录。
4. 响应超时后回查不重复写入。
5. 同时编辑同一日志，后提交者 409，不覆盖先提交内容。
6. 断网可读缓存、禁止新写、无“已同步”假提示。
7. 删除经二次确认后，其他电脑不复活。
8. 同一成员换目录不换身份，同名成员不合并。
9. 同一案件在不同电脑本机 ID 不同，中央仍为一个逻辑案件。
10. 导出基于同一中央快照。
11. 备份恢复到全新环境并核对计数/哈希。
12. 部署前后现有 OCR／模型服务健康。

同时必须真实执行并通过现有 `pnpm build` 和 `pnpm test:all`，记录实际计数，不得虚报。

---

## 14. 实施阶段与完成定义

| 阶段 | 交付内容 | 完成定义 |
| --- | --- | --- |
| P0 只读预检 | OS、资源、端口、反代、现有服务、域名/OSS/成员确认 | 输出环境清单，无配置修改 |
| P1 中央底座 | ECS 网络、Caddy、PostgreSQL、collab-api、Token、备份 | health/ready、认证、端口与恢复测试通过 |
| P2 身份与团队待办 | 身份映射、中央 item/event、同步游标、本机缓存 | 待办契约测试与双机同步通过 |
| P3 工作日志 | 日志、每日批次、版本/tombstone、导出 | 日志契约测试与快照导出通过 |
| P4 混合 batch 与 UI | batch 回执/补偿、设置页、同步状态 | 不伪报原子成功，UI 全链路通过 |
| P5 数据迁移 | dry-run、试导入、双读、冲突处理 | 计数/哈希一致，无未处理高风险冲突 |
| P6 灰度与切流 | 一名成员灰度、最终增量、全员切换、只读归档 | 上线门槛全满足，回滚可用 |

每阶段独立提交、测试和交接；版本号只在合并 main 发布时按最新远端递增，开发分支不抢号。

---

## 15. 上线 Go/No-Go 门槛

只有全部满足才能正式切流：

- [ ] 两成员不能互相伪造身份，非成员全部拒绝。
- [ ] PostgreSQL 不可从公网连接。
- [ ] 重复提交不重复产生日志/待办。
- [ ] 并发修改不静默覆盖。
- [ ] 断网无“已同步”假提示。
- [ ] 删除有二次确认/审批且不会复活。
- [ ] 历史迁移无非预期冲突，计数与哈希一致。
- [ ] 备份恢复演练通过。
- [ ] 现有 OCR／模型网关部署前后正常。
- [ ] 全量构建与测试通过。
- [ ] 旧 SQLite/JSON 已备份并保留只读。
- [ ] 回滚路径已实际验证。

任一高风险项未满足，结论必须为 No-Go，不得以“后续再补”为由切流。

---

## 16. 后续可选增强（不在首期承诺）

- SSE 秒级事件推送。
- 离线自由编辑与更复杂的冲突合并。
- 多工作区、多律所和更细粒度案件权限。
- RDS 与自动 PITR。
- 日志字段级加密和更完整的审计报表。
- 案卷附件的受控中央共享（须另立 Spec，不默认扩展本方案）。
