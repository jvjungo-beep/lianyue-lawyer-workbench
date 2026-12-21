# HANDOVER v0.141（2026-12-19）— 修复同案双传票被误判为「庭审冲突」

> **性质**：缺陷修复版本 / 发布（涉及 `workflowService.ts` 与首页 `TodayDashboard.tsx` / `dashboardReview.ts`）。
> **基线**：`main` @ `e5dd2df`（v0.140）；本版打 annotated tag `v0.141`。

## 一、背景与根因

梁建忠案（`case_64022445`，`康德vs梁建忠股权转让纠纷`）一次收到两位受托人（梁建忠、深圳市恒丰润房地产开发有限公司）的同一庭审传票（`（2026）粤民终83号`，`2027-01-05 14:30 第九法庭`）后，首页仍提示「同日庭期需核对（1）」。核查实时数据库与 `/api/dashboard` 发现：

1. **文书办理待办被误判为真实庭审**：`workflowService.ts` 的 `getDashboardData` 使用 `item.eventType.includes('开庭') || item.title.includes('开庭')` 筛选庭审排期与计算 `conflictDays`，把两条 `eventType='法院文书'`、`title='处理法院文书：开庭传票'`、`eventDate='2026-12-19'`（收件当天）的办理待办当成了两场同日开庭。
2. **未按「同案 + 同一开庭时间」折叠场次**：`conflictDays` 与前端 `TodayDashboard.tsx` 的 `sameDay` 分组均直接按条数统计，未排除文书办理待办，也未将同案同时间的重复传票折叠为同一场庭审。

## 二、本轮修改内容

- `apps/server/src/workflowService.ts`：
  - 新增 `isHearingScheduleItem(item)`：排除 `eventType === '法院文书'` 及标题以 `处理法院文书` 开头的收件待办；匹配 `开庭|法庭调查|庭前会议|听证|庭询` 类型或标题含 `开庭` 的真实庭审节点。
  - 新增 `hearingConflictSlotKey(item)`：同案且具有相同有效 `eventTime` 的多份记录折叠为同一槽位（`case:<caseId>|time:<eventTime>`），不再互相计为冲突；不同案件同日或同案不同时间仍正常计入冲突。
  - `getDashboardData` 统一复用上述两个函数生成 `hearingSchedule` 与 `conflictDays`。
- `apps/web/src/dashboardReview.ts` & `apps/web/src/components/TodayDashboard.tsx`：
  - 新增 `isHearingScheduleItem` 与 `getSameDayHearingConflicts(items, today)` 并接入首页 `sameDay` 提示与统计卡（防御性排除文书办理待办并折叠同案同时间场次）。
- **测试**：
  - `apps/server/src/tests/workflow.test.ts` 新增 1 项回归测试（覆盖两份 `处理法院文书：开庭传票` 不入排期不计冲突、同案同日同时间双传票不计冲突、不同案同日 `法庭调查`/`开庭` 仍计入冲突）。
  - `apps/web/src/dashboardReview.test.ts` 新增 1 项回归测试（覆盖前端排除文书办理待办与折叠同案同时间重复传票）。

## 三、数据说明（未擅自删库）

- 实时主库 `case_64022445` 下存在 v0.139 之前归档生成的 2 条同日 `法院文书` 办理待办（`dl_c62bbfd1-8`、`dl_58b20771-2`）；按「所有删除须二次确认」红线未擅自删除，已在回复中向用户说明，待用户确认后可清理冗余项。
- 本次修复后，即便这两条仍保留，`/api/dashboard` 的 `conflictDays` 也立即恢复为 `0` 且不再进入 `hearingSchedule`。

## 四、验证汇总

| 项目 | 结果 |
| :--- | :--- |
| 构建 `server` / `web` | **exit 0**（新前端资源 `assets/index-CCghQ0No.js`） |
| `workflow.test.js`（服务端定向） | **8/8 pass / 0 fail** |
| Web 全量 `pnpm --filter @litigation/web test` | **118/118 pass / 0 fail** |
| 3090 服务重启与实测 `/api/dashboard` | 重启后核验 `conflictDays: 0`、首页加载 `assets/index-CCghQ0No.js` |

**未测项**：本次仅改动 `workflowService.ts` 与首页纯分组函数，未重跑服务端全量（v0.139 已跑 589/589）、Legal MCP 与 Python 测试。
