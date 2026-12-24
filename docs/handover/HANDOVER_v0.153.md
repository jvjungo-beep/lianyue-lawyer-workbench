# HANDOVER v0.153 — 首页迷你月历连接提醒待办与工作日志

- 日期：2026-12-23
- 基线：v0.152（`d47020c`）
- 功能提交：`d3f1bf9`
- 范围：模块 2 首页排期看板 + 模块 3 每日工作日志只读日期查询；不改案件扫描、团队 Append-Only 协同、OCR、DSH、金助理或既有待办事件协议。

## 1. 改动背景与确认方案

用户先确认迷你月历 Demo，再明确要求前后端配套，后端连接现有日志系统和提醒待办系统。最终交互：

- 位于首页右栏「日程与待办」卡片顶部，不另开大页面。
- 只对真实开庭和明确保全到期打酒红色圆点；同一天多件仍只有一个点，格子里不显示任务明细。
- 点击日期后，原月历小区域切换为当天清单：上部为开庭/保全到期，下部为当日工作日志；内容多时内部滚动，不向横向展开。
- “返回月历”保留当前月份、原页签与原列表；“查看详情”仍进入既有团队排期页。
- 日志不参与圆点判定；不根据日志正文猜日期，不推算任何法定或保全期限。

## 2. 前后端数据契约

### 2.1 提醒待办：复用现有 Dashboard，不新建日历库

`GET /api/dashboard` 的 `getDashboardData` 已返回全部 pending 的本机与业务总控共享节点：

- `upcomingDeadlines`：全部今天及未来 pending，无 30 天或五条上限。
- `overdueItems`：全部历史 pending。
- 月历合并 `overdueItems + upcomingDeadlines`，不使用首页摘要的 `recentSchedule/futureItems.slice(0,5)`，也不重复拼接 `hearingSchedule`。
- 完成、取消、排除案件和共享读取失败继续沿用原看板语义；`sharedWarning` 不被月历吞掉。

新增 `scheduleCalendar.ts` 统一周一起始、本地时区月格和按日期预分组。`TeamSchedulePage` 也复用该月格函数，避免首页与完整排期页的日期几何逐渐漂移。

### 2.2 严格筛选真实庭期与保全到期

`dashboardReview.ts` 新增首页专用判定：

- 真实开庭复用 `isHearingScheduleItem`，再由 `isConfirmedHearingScheduleItem` 排除“准备开庭材料、联系书记员核对开庭时间”等准备/办理任务。
- 保全只接受明确“保全到期、查封到期、续封到期/截止、期限届满”等语义；“提交保全申请、准备续封材料、办理续封”不打点。
- 法院文书办理待办、普通提醒、团队任务、未立项待办、已完成/已取消事项不产生圆点。
- 既有完整排期页的其他业务判定未被强行改写；严格规则只用于首页迷你月历，避免无意改变其他模块。

### 2.3 工作日志：按选择日期只读查询

服务层 `listCaseLogs(undefined, date)` 原本就支持任意日期，本轮仅把能力暴露到现有路由：

- `GET /api/case-logs/daily?date=YYYY-MM-DD`：返回该日已登记本机工作日志。
- 无 `date`：仍查询服务器今天，原首页日志调用完全兼容。
- 响应仍为 `{ logs, pending }`；迷你月历只消费 `logs`，不把待归口批次当作当日已登记日志。
- 非法日期复用 `CaseLogError` 校验并返回明确 400 文案。
- 不新增日志/日历关联表，不改变 `sourceDeadlineId`、`daily_item_id` 或团队共享 Markdown 协议；不按正文或相同案名臆造日志—待办关联。

## 3. 前端实现

- 新增 `DashboardMiniCalendar.tsx`：
  - 受控月份、今天、选中日期和圆点；每个日期有中文 `aria-label`，上月/下月按钮可访问。
  - 当天视图显示事项时间、类型、案件、地点/承办人；点击事项进入既有案件待办定位。
  - 工作日志显示案件、正文与署名；可定位到既有案件日志，未委托/已移除案件日志仅只读展示。
  - 当天视图使用短距离滑入动画，并尊重 `prefers-reduced-motion`。
- `TodayDashboard.tsx`：
  - 在「日程与待办」标题后、原页签前接入组件。
  - 父组件持有月份与选中日期；Dashboard 刷新、办结、详情往返不重置月份。
  - 点击日期按需加载日志；请求代际防止快速切换时旧响应覆盖新日期。
  - 加载、空状态和日志错误分别展示，不把“尚未加载”宣称为“无日志”。
- 原“近期 / 未来事项 / 未立项”、完成/延期/二次确认删除及“查看详情”逻辑保留。

## 4. 修改文件清单

### 服务端与脚本

- `apps/server/src/routes/teamCollab.ts`
- `apps/server/src/tests/dailyFlow.test.ts`
- `apps/server/scripts/test-dashboard-mini-calendar.mts`（新增）

### 前端

- `apps/web/src/components/DashboardMiniCalendar.tsx`（新增）
- `apps/web/src/components/TodayDashboard.tsx`
- `apps/web/src/components/TeamSchedulePage.tsx`
- `apps/web/src/scheduleCalendar.ts`（新增）
- `apps/web/src/dashboardReview.ts`
- `apps/web/src/api/teamCollab.ts`
- `apps/web/src/styles.css`
- `apps/web/src/dashboardMiniCalendar.test.ts`（新增）

### 发布记录

- `docs/handover/HANDOVER_v0.153.md`
- `docs/handover/README.md`
- `CHANGELOG.md`
- `README.md`
- `AGENTS.md`

## 5. 新增/变更接口

- `GET /api/case-logs/daily?date=YYYY-MM-DD`
  - `date` 可选；缺省为今天。
  - 200：`{ logs: CaseLogEntry[], pending: DailyCaseLogBatch[] }`。
  - 400：`{ error: '日志日期必须是有效的 YYYY-MM-DD' }`。
- 前端 `api.getDailyCaseLogs(date?: string)`：无参 URL 不变；有日期时追加编码后的 `date`。
- 未新增数据库表、月度快照接口或团队事件类型。

## 6. 已实测项

### 自动化

- 定向前端：月历与既有排期 `14/14`。
- 定向服务端：日志、Dashboard 与既有每日流 `10/10`。
- 完整 `pnpm build`：Shared、Legal MCP、Server、Web 通过；最终主资源 `assets/index-BksoDJrq.js`、样式 `assets/index-DhXq8RZe.css`。既有 JSZip/chunk 提示不影响构建。
- 审查修正后 `pnpm test:all`：
  - Server `696/696`
  - Web `258/258`
  - Legal MCP `4/4`
  - Python `140/140`
  - 执行计算表 `1/1`
  - 合计 `1099` 项，`0` 失败。

覆盖：跨月/跨年/闰年、历史 pending、30 天以外节点、同日单点、文书与普通事项反例、准备开庭/续封反例、严格保全到期、指定日期日志、无参兼容、非法日期、办结退出数据源、当天空状态与错误状态。

### 独立审查

独立审查未发现 Critical；指出“查封续期准备工作”和“开庭准备工作”两类 Important 误报。已收紧筛选、补反例并重跑构建、全量测试与真实联动验收，未遗留上述问题。

### 真实前后端隔离浏览器验收

`test-dashboard-mini-calendar.mts` 使用随机独立端口、临时空案卷根和隔离 Chrome，通过真实 HTTP API 创建合成案件、庭期、保全、普通事项及不同日期日志，再由实际首页读取：

- 同日两场庭审一个点，普通/文书/申请/办结日期无点。
- 当天清单只含该日关键事项与真实日志，不混入其他日期日志。
- 下月保全到期真实显示，返回保留月份；详情页往返后状态仍在。
- 从原列表办结其中一场后，另一场与圆点仍保留，当天视图不跳走。
- 原页签可切换；1440×900、1280×800 均无横向溢出，`pageerror` 为零。
- 未写真实案卷，未调用 OCR、真实外部模型或业务总控。

### 运行恢复

最终构建已重启 3090，`/api/health` 正常，首页及 `assets/index-BksoDJrq.js` 返回 HTTP 200。首次重启时旧进程停止监听但优雅关闭未退出、存储锁仍被占用；核实其无监听且无子进程后，只结束该旧 PID并重新启动，未删除案卷或改写业务数据库。

## 7. 未测项与边界

- 月历展示的是 pending 节点投影，不是完整历史日程库；历史已完成/已取消庭期不会出现在圆点中，历史工作记录可从日志区按登记日期查看。
- 当天日志为本机 `case_logs`；没有把坚果云团队共享 Markdown 日志冒充为全局团队日志。若未来需要全团队按日汇总，应在模块 3 单独定义只读聚合。
- 未对真实业务总控服务做在线联动；共享节点合并由既有 Dashboard 服务与测试保障，隔离浏览器使用本机合成节点。
- 未做手机竖屏适配，符合桌面端约束；未进行超大历史数据性能压测，前端已按日期 Map 预分组，避免每格重复全量扫描。

## 8. 下一步建议

1. 若用户希望“普通团队任务也参与圆点”，应另开需求明确颜色/数量语义，不改变当前开庭/保全专用口径。
2. 若历史 pending 数据量未来显著增长，再评估按月范围只读接口；当前不应为迷你月历提前复制一份数据。
3. 可将隔离浏览器脚本纳入发布前可选门禁，继续锁定圆点、日志与状态保持的真实联动。
