# v0.177　已结案目录自动归类规则与本地案卷重复登记清理

2026-12-26 · 基线 v0.176（`dcb6f51`）

## 背景与思路

- 用户按新的文件夹名称重新标识了本地案卷后，台账中遗留了 10 条旧路径失效的重复登记；用户确认「这种情况都按照新的来」。
- 同时明确规则：**移入 `已结案` 目录的案件就是已结案件，应归类到结案序列**。
- v0.176 之前的结案识别只通过 `isClosedCaseName()` 把 `workStatus` 推导为 `pending_archive`，不会把 `stage` 同步为 `已结案`；若简单复用 `isClosedCaseName` 的字面子串判断，还会把「合成保存后冻结案」这类含「冻结案」的案名误判为结案（回归测试已暴露）。
- 因此本轮：
  1. 新增精确的显式结案目录标记识别 `hasExplicitClosedCaseMarker()`，只识别 `【已结案】` / `【结案】` / `（已结案）` / `已结案` / `结案归档` 等明确目录标记，并在读取案卷 profile 时把 `stage` 同步为 `已结案`、`workStatus` 归入 `pending_archive`；
  2. 按用户确认清理 10 条旧重复登记，保留新登记，并先迁移旧记录中独有的案号/机关信息。

## 改动内容

### 1. 已结案目录自动归类

- `apps/server/src/caseSummary.ts`：
  - 新增并导出 `hasExplicitClosedCaseMarker(casePath)`：按路径段匹配 `【已?结案】`、`（已结案）`、`(已结案)`、独立 `已结案` / `结案归档` / `YYYY年结案归档`，避免普通案名中的「结案」子串误判；
  - `resolveStoredCaseProfile()` 对带显式结案标记的案卷将 `stage` 统一为 `已结案`，原有 `resolveWorkStatusForPath()` 继续将 `workStatus` 归入 `pending_archive`；`【未结案】` / `待结案` 等否定目录不受影响。
- `apps/server/src/tests/portableCaseMetadata.test.ts`：
  - 新增回归：移入 `【已结案】` 及其嵌套子目录的案件 `stage=已结案` 且 `workStatus=pending_archive`；`【未结案】` 与含「冻结案」的普通案名不被误判。
- `apps/server/src/tests/modelProvider.test.ts`：修正测试对本机实时 DeepSeek 思考档位的隐式依赖，在自定义路由测试中显式固定 `deepseekReasoningEffort: 'off'`，保证用户本机切换档位后测试仍可复现。

### 2. 本机案卷数据清理（脱敏摘要）

远端交接记载，原操作者备份数据库后整理了 10 条重复登记，迁移必要字段并复查台账和结案状态。此次模块 7 整合没有重做数据操作。以下记录仅保留代码行为与汇总，不列案名、案号、登记标识及本机路径。

## 修改文件清单

- 服务端：`apps/server/src/caseSummary.ts`。
- 测试：`apps/server/src/tests/portableCaseMetadata.test.ts`、`apps/server/src/tests/modelProvider.test.ts`。
- 文档：`docs/handover/HANDOVER_v0.177.md`、`docs/handover/README.md`、`CHANGELOG.md`、`README.md`、`AGENTS.md`。

## 新增 / 变更接口与协议

- 无 API 字段变更；`listCases()` / `getCaseRow()` 返回的案卷 profile 对显式结案目录自动返回 `stage='已结案'` 与 `workStatus='pending_archive'`。
- 本机数据操作仅修改 `cases` 表与对应案卷内 `_案件元数据.json`，未删除或改动硬盘案卷文件。

## 验证记录

- `pnpm build`：通过（exit 0）。
- `pnpm test:all`：通过（exit 0）：服务端 **855/855**、前端 **312/312**、协作 **29/29**、MCP **4/4**、Python vendor **141/141**、执行计算 **1/1**，合计 **1,342/1,342**，module7 PASS。
- 原交接报告重启后健康检查和台账状态回读通过。

## 未测项与后续

- 本轮未在真实浏览器中逐页刷新核对卡片排序；数据与接口已校验，页面刷新即可看到最新台账。
- 后续如再通过访达移动目录到 `【已结案】`，需要先让工作台完成路径重定位/重新梳理，读取时才会按新路径自动归入结案序列；当前不会监听 Finder 跨目录移动并自动改写登记路径。
