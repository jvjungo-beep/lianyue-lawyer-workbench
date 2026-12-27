# v0.178　工作台自动识别案卷改名/移动并按文件夹命名归类与判断阶段

2026-12-26 · 基线 v0.177（`84a81c9`）

## 背景与思路

- 用户提出：以后不要再由人工临时脚本梳理本地案卷；当在访达/Mac 中改动物理案卷文件夹的命名或位置时，工作台应主动发现并同步登记，同时依据文件夹命名状态自动判断案件归类与办理阶段。
- 现状问题：`incrementalCaseScanner` 只会在新目录出现时生成待用户确认的候选，不负责把已登记案件的旧路径自动重定位；外部改名/移动后会出现路径失效、重复登记，分类和阶段也需要人工再梳理。
- 本轮在模块 2（案件扫描与管理）新增后台「自动案卷梳理」服务：定期检测已登记路径变化，按身份/规范路径/文件夹名安全重定位；再按文件夹标识同步分类、结案与未收案阶段。所有自动修改均为可逆元数据/路径同步，不删除任何硬盘文件。

## 改动内容

### 1. 新增自动案卷梳理服务

- 新增 `apps/server/src/modules/caseManagement/autoReconcileService.ts`：
  - 默认每 **15 秒**后台运行一次（启动后约 1.5 秒先跑首轮，可用 `CASE_AUTO_RECONCILE_INTERVAL_MS` 调整，最小 3 秒），服务启动自动开启、关闭时停止；
  - **目录移动/改名自动重定位**：当已登记案件的 `root_path` 不存在时，在已配置的增量扫描根、坚果云同步根、案卷存储根及旧路径推导出的同步根中建立目录索引，按优先级匹配：
    1. `_案件标识.md` 的 `portableCaseId` / `_案件元数据.json` 的 `caseId` 身份匹配；
    2. 去掉路径段内 `【…】` 标记后的规范相对路径匹配（自动折叠 `【已结案】`/`【未收案】` 归类容器）；
    3. 精确/去标记后的文件夹名唯一匹配；
    4. 多候选时按元数据/摘要/文件数择优，仅当唯一明显领先才采用；否则不猜测，写入待人工核对列表。
  - **安全边界**：不处理已排除案件与已排除同步根；外置卷未挂载直接跳过；目标已被其他案件登记、软链接、多个候选歧义、找不到位置均不改登记并进入 `pendingReview`；自动重定位后重置 watcher、触发台账刷新、清理增量扫描候选，并写 `_同步记录` 审计。
  - **文件夹命名自动归类**：仅识别案件自身文件夹名的分类标记（避免把项目容器误覆盖子案）：
    - `【民事】` / `【行政】` → 民事／行政（`civil`）
    - `【刑事】` → `criminal`
    - `【常法】` / `【法顾】` → `retainer`
    - `【非诉】` / `【专项】` → `non_litigation`
    - `【破产】` → `bankruptcy`
    - 仍经过 `applyBusinessCategoryRules()`，标成 `【专项】` 的合同审查/审核/审阅/修订仍强制归常年顾问。
  - **文件夹命名自动判断办理阶段**：
    - 路径含 `【已结案】` / `【结案】` / `（已结案）` / 独立 `已结案` / `结案归档` 等显式标记 → `stage=已结案`、`workStatus=pending_archive`、归入结案序列；
    - 路径含 `【未收案】` / `【待收案】` → `workStatus=preparing`（准备立案）；
    - 路径含 `【在办】` / `【办理中】` → `workStatus=active`；
    - 移出已结案容器时恢复该分类默认阶段并回到 active/preparing；人工设置过的 `workStatusManuallySet` 状态不被普通标记覆盖；
    - 同步更新 SQLite `cases`、`profile_json` 以及案卷根已有 `_案件元数据.json` / 旧 `case_profile.json`，并发出 `case_auto_reconciled` 事件。
  - 运行状态保存在内存并通过状态接口暴露（最近变更、待人工核对原因/候选、最近运行时间与错误）。

### 2. 服务端启动与接口

- `apps/server/src/index.ts`：应用启动时调用 `startAutoCaseReconcile()`，关闭时 `stopAutoCaseReconcile()`。
- `apps/server/src/routes/system.ts`：台账初始化迁移期间暂停并恢复自动梳理，避免迁移中并发写。
- `apps/server/src/routes/casesAndDashboard.ts`：
  - `GET /api/scan/auto-reconcile/status`：返回自动梳理状态、最近 50 条变更与待人工核对列表；
  - `POST /api/scan/auto-reconcile/run`：立即手动执行一轮并返回状态；仅本机工作台请求可调用。
- `packages/shared/src/types.ts`：新增 `AutoReconcileChange`、`AutoReconcilePendingItem`、`AutoReconcileStatus` 类型。

### 3. 前端自动刷新

- `apps/web/src/api/casesAndDashboard.ts`：新增 `getAutoReconcileStatus` / `runAutoReconcile`。
- `apps/web/src/App.tsx`：沿用既有 15 秒轻量轮询，同时拉取自动梳理状态；发现 `lastChangedAt` 变化时自动 `refreshCasesList()` 并提示「已自动梳理案卷 N 条：路径、归类与办理阶段已同步」，无需人工刷新页面。

### 4. 本机首轮运行结果

- 3090 重启后首轮自动梳理检测到 `【未收案】` 目录下 **17 条**案卷，自动把 `workStatus` 从 `active` 同步为 `preparing`（准备立案），写入变更记录与 `_同步记录/2026-12-26.jsonl`。
- 当前台账：**511 条**案件、**0 条**失效路径；结案目录案件 **101 条**全部 `stage=已结案`、`workStatus=pending_archive`；手动再跑一轮变更数为 0。

## 修改文件清单

- 新增服务：`apps/server/src/modules/caseManagement/autoReconcileService.ts`。
- 服务端接线：`apps/server/src/index.ts`、`apps/server/src/routes/casesAndDashboard.ts`、`apps/server/src/routes/system.ts`。
- 共享类型：`packages/shared/src/types.ts`。
- 前端：`apps/web/src/App.tsx`、`apps/web/src/api/casesAndDashboard.ts`。
- 测试：`apps/server/src/tests/autoReconcile.test.ts`。
- 文档：`docs/handover/HANDOVER_v0.178.md`、`docs/handover/README.md`、`CHANGELOG.md`、`README.md`、`AGENTS.md`。

## 新增 / 变更接口与协议

- `GET /api/scan/auto-reconcile/status` → `AutoReconcileStatus`。
- `POST /api/scan/auto-reconcile/run` → 立即执行一轮，返回 `AutoReconcileStatus`。
- 新增环境变量可选 `CASE_AUTO_RECONCILE_INTERVAL_MS`（默认 15000）。
- 自动同步使用的文件夹标记：分类 `【民事】/【行政】/【刑事】/【常法】/【法顾】/【非诉】/【专项】/【破产】`；状态 `【已结案】/【结案】/【未收案】/【待收案】/【在办】/【办理中】`；原 `【已完结】` 暂不映射为结案。
- 自动重定位和分类变更会更新 `cases`、`profile_json`、已有磁盘元数据，并写入 `_同步记录/YYYY-MM-DD.jsonl` 的 `auto_case_reconcile` 记录。

## 验证记录

- `pnpm build`：通过（exit 0）。
- `pnpm test:all`：通过（exit 0）：服务端 **860/860**、前端 **312/312**、协作 **29/29**、MCP **4/4**、Python vendor **141/141**、执行计算 **1/1**，合计 **1,347/1,347**，module7 PASS。
- 新增回归 `autoReconcile.test.ts`（5 项）：文件夹标签分类与状态映射（含合同审查强制归常顾、冻结案不误判）、移动并改 `【刑事】` 标记后自动重定位并同步结案分类/阶段/元数据、原地改 `【常法】` 自动归常顾、仅移入 `【已结案】` 分类不变也持久化结案阶段与元数据、失配时保持登记不变并进入待人工核对。
- 迁移后本机 3090 重启（PID 78114），`/api/health` 正常；`/api/scan/auto-reconcile/status` 首轮返回 17 条未收案状态同步，手动触发一轮返回 0 变更；`/api/cases` 返回 511 条、缺失路径 0 条；`case-index.json` 同步为 511 条。

## 未测项与后续

- 新增未登记的案卷目录仍沿用现有「本地扫描/AI 候选确认」流程，不会无确认自动登记，避免把 `【常法】可至公司项目` 这类项目容器误当独立案件。
- 移动出已监控根目录（或需要人工判断的重复目录）会保留原登记并出现在 `pendingReview`；当前没有在设置页展示该列表的独立面板，可通过状态接口或后续 UI 卡片查看。
- 自动检测当前基于 15 秒轮询而非文件系统事件即时触发；如需秒级响应，后续可在父目录加 fsevents/chokidar 防抖监听。
- `【已完结】` 等旧状态标签是否映射为结案，待用户确认后再扩展。
