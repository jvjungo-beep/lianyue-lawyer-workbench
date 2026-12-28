# v0.193　统一首页与案件待办图标操作并外露删除入口（二次确认）

2026-12-29 · 基线 v0.192（`5970be7`） · 体验反馈整改（用户截图：案件待办必须进编辑弹窗再点左下角「删除待办」）

## 改动背景与思路

用户反馈两个产品逻辑问题：

1. **删除入口藏得太深**：在案件「待办事项」中删除一条待办，必须先点铅笔“编辑”，再在弹窗左下角点「删除待办」，且还要在弹窗内完成二次确认；没有直接外露的删除入口。
2. **首页与案件内待办的逻辑不一致**：首页「日程与待办」行内使用文字按钮「完成 / 延期 / 删除」（其中“延期”实际打开的是修改弹窗），点进案件后的待办卡使用「记为日志 / 铅笔 / 改期 / 办结 / 更多」，两处操作项、图标、编辑/改期/删除路径完全不同。

本次把首页待办行与案件待办卡的操作统一到一个共享实现 `useDeadlineItemActions`，统一为一组图标按钮，并把删除直接放到图标栏最右侧：

- **统一图标动作**：`记为日志`（ArrowRight）、`办结`（Check，主色实心）、`改期`（CalendarClock）、`更多`（ChevronDown：办理备注、派生下一节点、取消节点、保存并办结）、`编辑`（Pencil）、`删除`（Trash2）。所有按钮仅用图标，带 `title` 悬停提示与 `aria-label`，并标注 `data-deadline-action` 便于回归与自动化。
- **删除直接外露且保持二次确认**：点击外侧删除图标只展开删除确认条（明确提示删除对象与影响：普通待办“案卷文件不会被删除”，共享待办“从工作台隐藏，业务总控源文件不会被修改”），必须再点击「确认删除」才发送 `DELETE`；也可点「保留待办」取消。第一次点击绝不发删除请求，符合“所有删除动作必须用户二次确认”红线。
- **编辑弹窗只负责编辑**：`DeadlineEditorModal` 移除 `Trash2` 删除按钮与 `onDeleted` 回调，避免同一删除动作存在两条不同路径；编辑保存/失败刷新行为保持不变。
- **改期统一为内联日期时间面板**：首页原先“延期”直接弹出编辑弹窗的行为，改为与案件待办一致的图标展开内联改期表单（新日期/新时间/确认改期）；AI 主控解析出的改期指令继续通过 `rescheduleRequest` 预填并展开面板。共享台账的改期图标置灰并提示“共享台账请在案件总控改期”。
- **更多面板首页也可用**：办理备注、派生下一节点（含保全续封 30/15/7/1 提醒与关联字段）、取消节点、保存并办结统一由同一逻辑处理。
- **首页支持「记为日志」**：首页点击该图标时实时读取该案 `listCaseLogs`，计算是否已转日志与现有同源日志，再打开统一 `ToLogConfirmDialog`；成功后刷新看板并记录“已转日志”状态。案件内仍由 `CaseTodosView` / `CaseTodosLogsWorkspace` 的既有确认弹窗承接，不绕过首次确认。
- **错误提示统一**：新增 `deadlineActions.ts` 统一 409（版本冲突）/404（已不存在或旧后端不支持）/其它失败的动作级提示与刷新策略，首页与案件内一致。
- **布局**：首页待办行保留日期块、标题/案名、标签，图标栏在内容列下方右对齐；案件待办卡保留原 `compactColumn` 上下布局与宽卡右侧图标栏，展开面板仍显示在卡片下方；拖拽在任一操作面板/编辑弹窗展开时自动禁用，避免输入与拖拽冲突。仅桌面端，不做手机竖屏适配。

## 修改文件清单

- 新增 `apps/web/src/components/DeadlineItemActions.tsx`：首页与案件共用的待办操作 Hook（图标栏 `toolbar`、内联/弹窗 `panels`、统一 busy 锁与 409/404 刷新）。
- 新增 `apps/web/src/deadlineActions.ts`：待办动作失败提示与刷新判定纯函数。
- 新增 `apps/web/src/deadlineActions.test.ts`：动作错误口径、共享 Hook 复用、六个图标动作、删除外露与二次确认、编辑弹窗无删除入口、首页旧文字按钮移除等回归断言。
- 修改 `apps/web/src/components/DeadlinesPanel.tsx`：抽出 `DeadlineCard` 子组件使用共享 Hook，移除旧的本地改期/办结/更多/编辑/删除状态与内联面板，标题说明改为「记为日志」图标口径；AI 改期预填 token 衔接。
- 修改 `apps/web/src/components/TodayDashboard.tsx`：抽出 `DashboardDeadlineRow` 子组件使用共享 Hook；新增首页「记为日志」日志读取与 `ToLogConfirmDialog` 接线；删除旧「完成/延期/删除案件待办」按钮与旧编辑弹窗挂载；未立项待办逻辑保持不变。
- 修改 `apps/web/src/components/DeadlineEditorModal.tsx`：移除删除按钮与删除回调，仅保留编辑保存与冲突刷新。
- 修改 `apps/web/src/toLogFlow.test.ts`：转日志入口断言改指向共享 `DeadlineItemActions.tsx`（保留面板与确认弹窗断言）。
- 修改 `apps/server/scripts/test-universal-input-schedule.mts`、`apps/server/scripts/test-dashboard-mini-calendar.mts`：隔离浏览器脚本的按钮标签/改期流程对齐新图标操作（`办结待办` / `改期待办` + 内联新日期 / `删除待办`）。
- 更新 `docs/handover/HANDOVER_v0.193.md`、`docs/handover/README.md`、`AGENTS.md`、`CHANGELOG.md`、`README.md`。

## 新增/变更接口

- 无新增 HTTP 路由、无数据库迁移、无新依赖；复用既有 `/api/deadlines/:id`（PATCH 取消 / DELETE）、`/reschedule`、`/complete`、`/details` 与 `/api/cases/:caseId/logs`、`/deadlines/:id/to-log`。
- 前端行为变更：首页与案件待办统一为 6 个图标动作；「记为日志」在首页点击时先读取案件日志判断已有同源记录再打开确认弹窗；编辑弹窗不再提供删除按钮；共享台账改期图标禁用；删除必须经外侧确认条再点「确认删除」。

## 已实测项

- `pnpm build`：exit 0（shared / legal-mcp / collab-server / server / web 五包通过；主工作树最终首页资源 `assets/index-CwP95WrV.js`、`assets/index-hXkeP9jp.css`）。
- `pnpm test:all`：exit 0；服务端 **1068/1068**、前端 **475/475**（新增 2 条 `deadlineActions.test.ts`）、协作服务 **69/69**、法律 MCP **5/5**、委托生成器 **143/143**、执行计算 **1/1**、module7 **PASS**。
- 隔离浏览器实测（临时数据根 + 独立 4831 端口 + 独立 Chrome Profile，未触碰真实案卷/3090 数据）：合成案件创建 3 条待办并验证：
  - 首页每行 6 个 `data-deadline-action` 顺序为 `log/complete/reschedule/more/edit/delete`；
  - 编辑弹窗内无任何“删除”按钮；
  - 改期图标展开内联「新日期」表单，保存后日期显示 `05/20`；
  - 删除图标第一次点击只显示确认条、无 `DELETE` 请求；点「保留待办」保留；再次点击并点「确认删除」后只发 1 次 `DELETE`，行消失；
  - 点「记为日志」打开「记为日志确认」弹窗；
  - 进入案件「待办事项」页签后，卡片同样为 6 个统一图标，点击删除首次仅显示确认条且不发送删除请求；控制台零 `pageerror`。
  - 截图目检首页待办行与案件待办卡图标栏布局/对齐正常，无横向溢出（`/tmp/lh-home-check.png`、`/tmp/lh-case-check.png`，未入库）。
- **本机 3090 重启与核对**：旧进程优雅退出超时后强制终止并释放旧锁；从主工作树用最新构建重启成功。`GET /api/health` 返回 `{"ok":true,"storageRoot":"/Volumes/external 4t/自研harness","engine":"dsh","model":"Qwen4-35B-A3B-uncensored-NVFP4"}`；首页 200 并加载 `assets/index-CwP95WrV.js`（静态资源 200）；启动日志保存在私有 `~/.litigation-harness/logs/3090-v0193.log`（`0600`，未输出启动票据）。

## 未测项与遗留风险

- 未在真实 3090 业务案卷上执行批量删除/办结等写操作（仅隔离临时数据根实测）；真实共享台账仅通过既有类型与逻辑分支核对，未连接真实业务总控文件验证隐藏/改期禁用提示。
- 首页「更多」面板（办理备注/派生下一节点/取消节点）与保全续封下一节点的真实写入未逐项在浏览器点验（复用原案件待办同一代码路径，服务端接口未改）。
- 首页 `记为日志` 在转换后仍停留于原确认弹窗以展示回执，关闭后看板刷新；如果后端日志接口失败会提示“读取案件日志失败”且不打开弹窗，未做离线回退。
- 未新增移动端适配（按项目约束仅桌面端）。
- 旧的隔离脚本 `test-dashboard-mini-calendar.mts` 的日历当日议程点击片段与现版迷你月历（仅展示、点击跳案件）存在历史差异，本轮仅同步按钮标签未重构该脚本。
