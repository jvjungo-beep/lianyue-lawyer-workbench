# HANDOVER v0.161 — 五类文件夹标记、`_案件标识.md`、反向安全改名与能力凭证协作底座

- 日期：2026-12-24
- 基线：v0.160（`7422a11`）+ Spec 提交（`c5b773a`）
- 功能分支：`feat/folder-tag-case-collab`（已合并至 `main`）
- 主要提交：`968f3a5`（P1+P2：五类标记规则、`_案件标识.md` 与反向安全改名）、`d50bbb9`（P3：文件夹能力凭证授权、轻量管理接口与设置页填 Key 界面）
- 对应规范：[docs/FOLDER_TAG_CASE_COLLAB_SPEC.md](../FOLDER_TAG_CASE_COLLAB_SPEC.md)
- 范围：Layer 0 + 模块 2（案件扫描与管理）+ 模块 3（团队办案日志与多用户任务）+ 中央 `apps/collab-server`。
- **实施边界：本轮完成 P1+P2+P3 代码实现与隔离全量测试；未部署阿里云（P4）、未迁移真实日志、未切换正式事实源，本机默认继续 `COLLAB_MODE=local`。**

## 1. 背景与设计思路

在 v0.156 阿里云中央协作强一致性底座之上，落地「外标记认案 + 内 ID 标识 + 能力凭证协作」闭环：

1. **五类规范文件夹外标记**：`【民事】`、`【刑事】`、`【法顾】`、`【专项】`、`【破产】`（正式新增第 5 类 `bankruptcy`）；严格全角方头括号、NFC 统一、仅匹配 `basename`。
2. **案卷根目录 `_案件标识.md`**：YAML Frontmatter 存不可变 `portableCaseId` 与 256 位随机 `caseShareKey`（`keyVersion: 1`）；不含个人 Token 或本机绝对路径，与 `_案件元数据.json` 分离职责。
3. **反向修订自动改文件夹名**：移出平台（默认消除全部 5 类标记）、修改分类（同步替换标记，保持 `portableCaseId`/`caseShareKey` 不变）、清除标记（不移出）；严格执行顶层同步根禁改保护、大小写不敏感重名拦截、空名拦截、`folder_rename_journal` 回滚日志与先写内部排除标记再改名顺序。
4. **文件夹能力凭证协作（`folder_capability`）**：在保留既有 `grant_list` 撤权语义的前提下，新增 `X-Case-Share-Key` 恒定时间哈希校验；谁持有对应案卷文件夹与有效个人 Key，即可零 SQL 手工授权自动同步云端日志/待办（含单人多电脑私密案同步），支持单案踢人轮换密钥与离职全局吊销。

## 2. 修改文件清单

### 2.1 Shared & Layer 0
- `packages/shared/src/caseFolderTag.ts`（新增）：5 类规范标记解析、剥离清洗、替换、前置命名与跨平台安全文件名校验纯函数。
- `packages/shared/src/types.ts`、`packages/shared/src/index.ts`：新增 `bankruptcy` 业务分类及 `CaseIdentityMarker`、`FolderRenamePreview`、`FolderRenameResult`、`TagScanResult` 等类型。
- `apps/server/src/caseIdentityMarker.ts`（新增）：`_案件标识.md` 排他不可变创建、读取校验、冲突副本发现、密钥轮换与复制撞号重签发。
- `apps/server/src/casePortableMetadata.ts`、`apps/server/src/caseProfileExtractor.ts`、`apps/server/src/db.ts`、`apps/server/src/kinglexService.ts`：兼容 `bankruptcy`（金助理标签暂映射 `'非诉'`）、跳过 `_案件标识.md` 与 `_并非案件项目.md`、扩展 `isPortableCaseId` 兼容 8–32 位 hex，末尾增量追加 `folder_rename_journal` 与 `case_folder_identity_cache` 表。

### 2.2 模块 2（案件扫描与管理）
- `apps/server/src/modules/caseManagement/folderTagService.ts`（新增）：安全改名引擎、回滚日志、快速标记扫描（零 AI）、修改分类（含合同审查归常年顾问硬规则拦截）、复制撞号与冲突副本人工解决服务。
- `apps/server/src/caseManager.ts`、`apps/server/src/caseDismissalService.ts`、`apps/server/src/localCaseScanner.ts`：新建案自动加标记并写 `_案件标识.md`；登记优先核对 `_案件标识.md` 与 `_案件元数据.json` 一致性；移出平台/批量移出先写排除标记再消除文件夹名标记（顶层同步根降级为只写内部标记，监听关闭异常只警告不掩盖结果）；恢复登记可选补回标记。
- `apps/server/src/routes/casesAndDashboard.ts`：新增预览/清除标记、改分类、快速标记扫描、重复 ID 与冲突副本解决路由，并在 `/api/scan/register` 支持 `ensureIdentityMarker`。

### 2.3 中央 `apps/collab-server` 与模块 3（团队协作）
- `apps/collab-server/migrations/0013_folder_capability.sql`（新增）：增量增加 `workspaces.capability_edit_policy` / `unassigned_access_mode`、`case_bindings.access_mode` / `share_key_hash` / `key_version` / `business_category` / `key_rotated_*` 及 `case_key_events`。
- `apps/collab-server/src/capability.ts`（新增）：SHA-256 与恒定时间比较校验。
- `apps/collab-server/src/auth.ts`、`permissions.ts`、`errors.ts`、`createApp.ts`：挂载 `X-Case-Share-Key`、`folder_capability` 与 `active_workspace_members` 授权分支（`grant_list` 原逻辑完全保留），新增 6 个错误码。
- `apps/collab-server/src/routes/folderCapability.ts`（新增）：`/whoami`、`/cases/register-by-folder`、`/cases/:portableCaseId/rotate-key`、`/sync/pull` 及仅限管理员的 `/admin/members`、`/admin/members/:memberUuid`、`/admin/members/:memberUuid/tokens`、`/admin/tokens/:tokenId/revoke`、`/admin/settings`。
- `apps/server/src/modules/teamCollab/remoteConfig.ts`、`remoteClient.ts`、`remoteTeamLogService.ts`、`apps/server/src/routes/teamCollab.ts`：补齐脱敏配置读取/保存/解绑、单案云端登记与重置协作码，写日志请求自动透传 `_案件标识.md` 中的 `X-Case-Share-Key`。

### 2.4 桌面端 Web
- `apps/web/src/components/TeamCollabSettings.tsx`（新增）与 `SettingsModal.tsx`：设置页新增「云端协作」二级菜单（填 HTTPS 服务器地址、工作区 ID、个人 Key 并经 `/whoami` 验活保存至本机 `0600` 文件，二次确认解绑）。
- `apps/web/src/caseCategorySummary.ts`、`CaseCardGrid.tsx`、`LocalScanModal.tsx`、`ManualCaseRegisterModal.tsx`、`CaseIntakeWizard.tsx`、`kinglexFiling.ts`：全面支持 `bankruptcy` 五类统计与选择（金助理仍兼容 4 类）。
- `apps/web/src/api/casesAndDashboard.ts`、`apps/web/src/api/teamCollab.ts`：补充文件夹标记与云端协作配置客户端 API（统一显式携带 `Content-Type: application/json`）。

### 2.5 新增/更新测试
- `apps/server/src/tests/folderTagAndIdentity.test.ts`（新增 6 项测试）
- `apps/collab-server/test/integration/folderCapability.test.ts`（新增真实嵌入式 PostgreSQL 端到端 T13–T17 测试）
- 更新 `caseDismissal.test.ts`、`contractReviewCleanup.test.ts`、`caseCategorySummary.test.ts`、`mainCaseList.test.ts`、`apiStreamSafety.test.ts` 适配五类计数与移出自动消标预期。

## 3. 新增/变更接口

- **本机模块 2**：`POST /api/cases/:caseId/folder-tag/preview`、`POST /api/cases/:caseId/folder-tag/clear`、`PATCH /api/cases/:caseId/category`、`POST /api/cases/identity/resolve-duplicate`、`POST /api/cases/:caseId/identity/resolve-conflict-copy`、`POST /api/scan/tags`；`POST /api/case-dismissals/restore` 支持可选 `addFolderTag`。
- **本机模块 3**：`GET/PUT/DELETE /api/team-collab/config`、`POST /api/cases/:caseId/collab/register`、`POST /api/cases/:caseId/collab/rotate-key`。
- **中央 `collab-server`**：`GET /whoami`、`POST /cases/register-by-folder`、`POST /cases/:portableCaseId/rotate-key`、`POST /sync/pull`、`/admin/members*`、`/admin/tokens/:tokenId/revoke`、`PATCH /admin/settings`。

## 4. 已实测项

- **全量构建**：`pnpm build`（`shared`、`legal-mcp`、`collab-server`、`server`、`web` 五包）通过。
- **全量测试（合成/嵌入式 PG）**：
  - Server：**745 / 745**（0 失败）
  - Web：**273 / 273**（0 失败）
  - Collab Server（真实嵌入式 PostgreSQL 18）：**29 / 29**（0 失败）
  - Legal MCP：**4 / 4**（0 失败）
  - Python：**140 / 140**（0 失败）
  - 执行计算：**1 / 1**（0 失败）
  - **合计：1,192 / 1,192，0 失败**。

## 5. 未测项与上线边界（P4 待单独授权）

1. 未在真实阿里云主机 `47.107.140.75` 部署 `collab-server` / PostgreSQL（且须先复核主机 ~1.87 GiB 内存余量）。
2. 未用两台真实电脑连接云端完成双机联调、未对真实坚果云存量目录执行 `_案件标识.md` 补建或历史日志迁移。
3. 桌面端尚待在后续迭代补充「改分类同步改文件夹预览弹窗」与「快速标记扫描冲突处理工作台」的交互入口（底层 API 已全部就绪）。
4. 生产容灾（异机同步副本、35 天 PITR、月度恢复演练）仍沿用 v0.156 未验收边界；本机继续保持 `COLLAB_MODE=local`。
