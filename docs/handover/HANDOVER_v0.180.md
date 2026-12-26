# v0.180　已结案/未收案母文件夹标记向所有子文件夹继承

2026-12-26 · 基线 v0.179（`afe2b85`）

## 背景与思路

- 用户反馈：`已结案` 或 `未收案` 文件夹下面的子文件夹都应跟随母文件夹的标记，不能被视为在办案件。
- 现状问题：
  - `【未收案】` 标记此前只在自动案卷梳理中按轮询写入 DB，读取层、扫描登记、空白建案、人工改状态均未强制继承；新登记或被旧元数据/人工标记影响的子文件夹可能显示为在办或待归档；
  - `【已结案】` 等明确标记读取时虽能改阶段，但 `workStatusManuallySet` 或陈旧 `_案件元数据.json` 仍可能把它留作在办/旧状态；
  - 用户实际目录还使用了 `【已结】` 简写（如 `【常法】汤姆逊常年顾问项目/【已结】友和环境vs汤姆逊集团货款纠纷`），此前未被识别，显示为在办；
  - 实查发现 `【未收案】/【民事】债权人撤销权纠纷（朱海婷vs陈有周、潘泊锦）` 的磁盘元数据残留旧 `caseId`、`workStatus=pending_archive`、`workStatusManuallySet=true`，导致列表仍显示待归档。
- 本轮把目录状态标记解析收敛到共享模块 `caseFolderMarkers.ts`，在读取、建案/登记、更新、扫描与自动梳理全链路统一继承，且母文件夹标记优先于人工状态与旧元数据；仍只改元数据/登记，不移动或删除任何硬盘文件。

## 改动内容

### 1. 共享母文件夹标记规则

- 新增 `apps/server/src/caseFolderMarkers.ts`：
  - 已结案标记：`【已结案】`、`【结案】`、`【已结】`、`（已结案）`、`(已结案)`、`（已结）`，以及独立目录名 `已结案`、`结案归档`、`YYYY年结案归档`；沿完整路径任意祖先目录匹配。
  - 未收案标记：`【未收案】`、`【待收案】`、`【未收】`、`【待收】`、括号变体，以及独立目录名 `未收案`、`待收案`、`YYYY年未收案`；同样支持任意祖先目录继承。
  - 在办标记：`【在办】`、`【办理中】` 及括号/独立目录变体；优先级低于已结案/未收案母文件夹。
  - 优先级：**已结案母标记 > 未收案母标记 > 人工/旧元数据状态**；母标记强制生效时清除已失效的 `workStatusManuallySet`，使案卷移出母文件夹后能按新目录自动恢复在办。
  - 未收案下旧阶段若为 `已结案`，恢复为该业务分类默认阶段（如民事→`诉讼/仲裁`），避免“准备立案 + 已结案阶段”矛盾。
  - 保留 v0.178 设计：分类标签仍只识别案件自身文件夹名（避免项目容器误覆盖子案），本轮不做分类标签的祖先继承。

### 2. 全链路接入

- `apps/server/src/caseSummary.ts`：
  - `resolveWorkStatusForPath`、`resolveStoredCaseProfile`、`resolveStoredWorkStatus` 接入继承规则；`【已结案】`/`【未收案】` 等标记强制压过磁盘旧元数据与人工标记。
- `apps/server/src/caseManager.ts`：
  - `createNewCase`、`registerExistingCaseFolder`（含 portableId 绑定、路径查重、新登记三条分支）、`updateCaseProfile` 均应用 `applyInheritedFolderStatus`，新登记案卷立即写入正确的阶段/状态与元数据。
- `apps/server/src/caseStatus.ts`：
  - `updateCaseWorkStatus` 对手动改状态增加母文件夹校验：位于明确 `已结案` 母目录下只能保持结案待归档、位于明确 `未收案` 母目录下只能保持准备立案；若需改变请先移出或改名去除母文件夹标记，错误信息会明确提示。
- `apps/server/src/modules/caseManagement/autoReconcileService.ts`：
  - 未收案分支不再受 `workStatusManuallySet` 阻挡，强制同步为准备立案并清除旧人工标记；
  - 已结案/未收案标记强制生效时，若磁盘 `_案件元数据.json` 或 DB 镜像仍残留旧 `stage/workStatus/workStatusManuallySet`，自动梳理会一并校正并记录变更；无元数据文件的旧案卷也会更新 DB 镜像；
  - 移出未收案容器后，原 `preparing` 状态自动恢复为 `active`；
  - 兼容 `【已结】` 简写结案标记。
- `apps/server/src/localCaseScanner.ts`、`apps/server/src/routes/casesAndDashboard.ts`：扫描候选的 `closed` 判定与 `/api/scan/register` 服务端补判同样识别 `【已结】` 简写与母目录继承。

## 修改文件清单

- 新增：`apps/server/src/caseFolderMarkers.ts`。
- 修改：`apps/server/src/caseSummary.ts`、`apps/server/src/caseManager.ts`、`apps/server/src/caseStatus.ts`、`apps/server/src/modules/caseManagement/autoReconcileService.ts`、`apps/server/src/localCaseScanner.ts`、`apps/server/src/routes/casesAndDashboard.ts`。
- 测试：`apps/server/src/tests/autoReconcile.test.ts`、`apps/server/src/tests/portableCaseMetadata.test.ts`、`apps/server/src/tests/archiveAndRegistration.test.ts`、`apps/server/src/tests/caseFilesAndStatus.test.ts`。
- 文档：`docs/handover/HANDOVER_v0.180.md`、`docs/handover/README.md`、`CHANGELOG.md`、`README.md`、`AGENTS.md`。

## 新增 / 变更接口与协议

- 无新增 HTTP 路径；既有接口的返回状态语义增强：任何位于明确已结案/未收案母文件夹（含任意层级祖先）的案卷，其读取/登记/更新结果都会自动继承对应阶段与状态。
- 状态更新接口 `PATCH /api/cases/:caseId/status` 在母文件夹标记冲突时返回明确错误提示，不再静默写入在办状态。
- 不改变既有目录移动/重定位接口与坚果云、数据库隔离边界；自动梳理仍只同步元数据并写入 `_同步记录` 审计。

## 验证记录

- `pnpm build`：通过（exit 0）。
- `pnpm test:all`：通过（exit 0）：服务端 **867/867**（新增 6 项母文件夹继承/强制状态/简写标记回归）、前端 **312/312**、协作 **29/29**、MCP **4/4**、Python vendor **141/141**、执行计算 **1/1**，合计 **1,354/1,354**，module7 PASS。
- 新增/覆盖用例：
  - `【未收案】/分组/子文件夹` 读取时压过人工在办/待归档与旧阶段；
  - `【已结案】/父案/子文件夹`、`【已结】` 简写结案标签均继承已结案阶段与结案待归档；
  - 移入未收案母目录的旧元数据子文件夹自动同步为准备立案、清除旧 `caseId` 与人工标记；
  - 移出未收案母目录后自动恢复在办；
  - `/api/scan/register` 登记未收案/已结案子文件夹时直接得到准备立案/结案待归档；
  - 人工状态接口在已结案/未收案母文件夹下禁止改回在办并返回提示。
- 本机 3090 重启后首轮自动梳理同步 6 条旧元数据/DB 状态，随后对无元数据旧案卷补写 DB 镜像 1 条；再次手动扫描返回 0 变更。当前台账 **511 条**：`active` 362、`pending_archive` 130、`preparing` 19；所有含明确 `【已结案】/【结案】/【已结】/【未收案】` 标记路径的案卷状态全部一致，0 条标记冲突。
- 现场修正：`【未收案】` 下朱海婷案由待归档恢复为 `preparing`，磁盘元数据 `caseId` 更正为当前登记 ID；`【已结】` 友和环境案由在办转为 `已结案`/`pending_archive`。

## 未测项与后续

- 分类标签（`【民事】/【刑事】/【常法】/【非诉】` 等）仍仅识别案件自身文件夹名，未向子文件夹继承；如后续需要继承需先评估项目容器误覆盖风险。
- `【已完结】` 等旧状态标签仍未映射为已结案，待用户确认后再扩展。
- 本轮未新增面板 UI；状态继承对浏览器用户体现为案卷列表/看板刷新后的立即变化，无需新增操作入口。
