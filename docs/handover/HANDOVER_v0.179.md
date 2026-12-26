# v0.179　案卷自动梳理改为每 60 分钟扫描并新增手动扫描入口

2026-12-26 · 基线 v0.178（`be03d7c`）

## 背景与思路

- v0.178 的自动案卷梳理默认每 15 秒扫描一次，会频繁遍历 500+ 个已登记案卷的路径与目录标注；用户反馈间隔太短，要求改为 **每 60 分钟自动扫描一次**，并增加 **手动扫描**入口，需要时立即执行。
- 本轮只调整自动梳理触发节奏与手动入口，不改变 v0.178 的重定位、分类、阶段判定与安全边界；所有自动/手动扫描仍只同步元数据与登记路径，不移动或删除硬盘文件。

## 改动内容

### 1. 后端默认扫描间隔改为 60 分钟

- `apps/server/src/modules/caseManagement/autoReconcileService.ts`：
  - `DEFAULT_INTERVAL_MS` 从 `15_000` 改为 `60 * 60 * 1000`（3,600,000 ms）；
  - 服务启动后仍先执行一次首轮扫描（约 1.5 秒后），此后每 60 分钟自动扫描一次；
  - `GET /api/scan/auto-reconcile/status` 返回的 `intervalMs` 默认即为 `3600000`；
  - `CASE_AUTO_RECONCILE_INTERVAL_MS` 环境变量覆盖能力保留（最小 3 秒），便于隔离测试或特殊部署，不影响默认行为。
- `POST /api/scan/auto-reconcile/run` 沿用 v0.178 接口，继续作为手动扫描的同步触发入口；若后台扫描恰在执行中，会复用同一次运行，避免并发写台账。

### 2. 设置页新增「案卷自动梳理」状态与手动扫描卡片

- 新增 `apps/web/src/components/AutoReconcileCard.tsx`：
  - 显示自动扫描频率（默认「每 60 分钟」）、最近扫描时间、上次同步变更数、待人工核对数与最近一次错误；
  - 提供醒目的「手动扫描」按钮，点击后调用 `POST /api/scan/auto-reconcile/run`，完成后刷新案卷列表并提示已同步变更/待核对数量；
  - 展示最多 5 条待人工核对案件与最多 5 条最近同步记录（文件夹移动、归类变更、阶段变更、状态变更）。
- `apps/web/src/components/SettingsModal.tsx`：在「本机环境」页签顶部接入 `AutoReconcileCard`，并接收可选 `onCasesChanged` 回调。
- `apps/web/src/components/TopBar.tsx`、`apps/web/src/App.tsx`：传递 `onCasesChanged`，手动扫描完成后刷新案卷列表并递增首页看板刷新键。
- `apps/web/src/components/TodayDashboard.tsx`：在首页「更多工具」菜单新增「手动扫描案卷（改名/移动）」快捷按钮，执行期间显示加载态，完成后刷新工作台并 toast 提示结果；通过新增可选 `onNotify` 回调与全局提示统一。

### 3. 文档与版本

- 更新 `docs/handover/HANDOVER_v0.179.md`、`docs/handover/README.md`、`CHANGELOG.md`、`README.md`、`AGENTS.md`。

## 修改文件清单

- 服务端：`apps/server/src/modules/caseManagement/autoReconcileService.ts`。
- 服务端测试：`apps/server/src/tests/autoReconcile.test.ts`（新增默认 60 分钟间隔断言，共 6 项）。
- 前端：`apps/web/src/components/AutoReconcileCard.tsx`（新增）、`apps/web/src/components/SettingsModal.tsx`、`apps/web/src/components/TodayDashboard.tsx`、`apps/web/src/components/TopBar.tsx`、`apps/web/src/App.tsx`。
- 文档：`docs/handover/HANDOVER_v0.179.md`、`docs/handover/README.md`、`CHANGELOG.md`、`README.md`、`AGENTS.md`。

## 新增 / 变更接口与协议

- 无新增 HTTP 路径；沿用：
  - `GET /api/scan/auto-reconcile/status` → `AutoReconcileStatus`（`intervalMs` 默认 `3600000`）；
  - `POST /api/scan/auto-reconcile/run` → 立即执行一轮并返回最新状态，仅本机请求可用。
- 默认自动扫描节奏：启动后约 1.5 秒首轮一次，此后每 60 分钟一次；可在设置 → 本机环境或首页「更多工具」手动扫描。
- 环境变量 `CASE_AUTO_RECONCILE_INTERVAL_MS` 仍可覆盖默认间隔（最小 3000 ms，仅供特殊配置/测试）。

## 验证记录

- `pnpm build`：通过（exit 0）。
- `pnpm test:all`：通过（exit 0）：服务端 **861/861**（新增 1 项默认间隔测试）、前端 **312/312**、协作 **29/29**、MCP **4/4**、Python vendor **141/141**、执行计算 **1/1**，合计 **1,348/1,348**，module7 PASS。
- 手动扫描入口覆盖：设置 → 本机环境「案卷自动梳理」卡片与首页「更多工具」菜单；两者均调用既有手动接口并刷新台账。

## 未测项与后续

- 前端未新增独立组件单元测试；手动扫描按钮已通过类型检查、构建与全量测试，重启后需在浏览器中确认设置页卡片与首页菜单渲染及点击行为。
- 设置页卡片展示最近 50 条状态缓存中的前 5 条；更多待核对项仍需查看服务端日志或后续独立核对面板。
- 自动扫描仍基于定时器（60 分钟）与启动首轮，不是文件系统事件即时触发；如需秒级响应可另行引入目录监听。
