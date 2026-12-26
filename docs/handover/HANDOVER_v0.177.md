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

### 2. 本机案卷数据清理（非仓库数据）

- 清理前再次以 `VACUUM INTO` 备份数据库：`/Volumes/external 4t/自研harness/_同步记录/db-backups/pre-dedup-20261226T151816Z.db`。
- 删除 10 条旧重复登记（均为 2026-11-28 批量扫描产生、路径失效、无文件/待办/日志/对话/任务关联），保留对应新登记：
  - 彭一希 `case_f27a6567` → `case_a9863534`
  - 党大龙 `case_21cc1f31` → `case_c41e69ee`
  - 富临特刑事报案 `case_385cd6db` → `case_be813267`
  - 华智榕园 `case_f7e94fb0` → `case_b8232b4f`
  - 孟婷 `case_09dc7f19` → `case_1af099fa`
  - 汤姆逊 `case_66b7c074` → `case_c77a5b46`
  - 通运 `case_72c48945` → `case_5ebaca84`
  - 王嘉 `case_1ab9ccde` → `case_107e89ef`
  - 吴晓宇诉贾永鹏 `case_d36ac402` → `case_fa97ab59`
  - 张立 `case_660bdab2` → `case_fd4e90a8`
- 删除前迁移旧记录独有字段到新记录及对应 `_案件元数据.json`：
  - 孟婷 `case_1af099fa`：`caseNumber=库公刑拘通字〔2026〕436号`、`court=库尔勒市公安局`
  - 王嘉 `case_107e89ef`：`caseNumber=26-936`
- 清理结果：台账 **511 条**案件，**0 条**路径失效；结案目录案件 **101 条**全部 `stage=已结案`、`workStatus=pending_archive`；`case-index.json` 已同步为 511 条且无缺失路径；同步日志记录在 `_同步记录/2026-12-26.jsonl` 的 `dedupe_duplicate_case_rows`。
- 3090 已用新构建重启，`/api/health` 正常。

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
- 重启 3090 后 `GET /api/health` 返回 `ok: true`；`GET /api/cases` 返回 511 条、缺失路径 0 条；结案目录 101 条全部为 `已结案` + `pending_archive`；孟婷/王嘉案号与机关已在新记录上回读成功。

## 未测项与后续

- 本轮未在真实浏览器中逐页刷新核对卡片排序；数据与接口已校验，页面刷新即可看到最新台账。
- 后续如再通过访达移动目录到 `【已结案】`，需要先让工作台完成路径重定位/重新梳理，读取时才会按新路径自动归入结案序列；当前不会监听 Finder 跨目录移动并自动改写登记路径。
