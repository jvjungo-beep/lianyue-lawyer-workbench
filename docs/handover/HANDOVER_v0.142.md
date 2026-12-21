# HANDOVER v0.142（2026-12-19）— 工作台首页 V3 重构（工作日志 Hero 置顶、窄栏日程与待办）与独立「日程与团队任务排期」页

> **性质**：前端 UI 重构与新增独立排期页 / 发布（仅涉及模块 2 `TodayDashboard.tsx` / `CaseCardGrid.tsx` 与模块 3 `DailyCaseLog.tsx` / 新增 `TeamSchedulePage.tsx`）。
> **基线**：`main` @ `020ea2b`（v0.141）；本版打 annotated tag `v0.142`。

## 一、背景与设计目标

根据律师使用反馈（旧版首页 7 层纵向堆叠太散、「未来事项」横跨全屏留白浪费、高频「记录工作日志」被压在底部、按钮分散），按用户确认的 V3 效果图完成重构：

1. **保留真实律所 Logo**：沿用 `TopBar.tsx` 原版 `lianyue-mark.png` 与「连越专属律师工作台」导航栏。
2. **高频「记录工作日志」置顶为主视觉焦点**：左上约 60% 宽，采用宽松卡片留白、红色顶边线与全区唯一醒目主按钮（`识别并记录`），支持 `⌘ / Ctrl + Enter` 快捷键提交。
3. **「日程与待办」收窄为右侧常驻栏**：右上约 40% 宽，整合 `近期 / 未来事项 / 未立项` 三个下划线 Tab，彻底消除全宽空白；右上角原低频 `导入总控` 替换为 **`查看详情 →`**。
4. **保留案件分类实时数量与四色语义**：「我的案件」标题旁直接展示 `全部 N`、`民事／行政 N`、`刑事 N`、`常年法律顾问 N`、`非诉讼专项 N` 语义胶囊，保留搜索、状态筛选、`批量`、`管理 ▾`（含承办人筛选、核对同步、新增检查、批量核查）与 `添加案件` 下拉菜单；桌面端改为疏朗 3 列卡片网格。
5. **新增独立「日程与团队任务排期」页**：点击右上角 `查看详情 →` 进入，下沉 `导入总控排期` 低频入口，提供 `按人员排布`（支持团队任务拖拽改派、办结、新增派活及自动折叠空成员列/按显示名去重）、`本周时间轴` 与 `月历视图`，顶部展示未来 30 天真实开庭/保全关键节点。

## 二、修改文件清单

- `apps/web/src/components/DailyCaseLog.tsx`：新增 `variant?: 'default' | 'hero'` 支持首页主视觉宽松排版与快捷键提交，保留撤销二次确认、待归口指派与未委托事项功能。
- `apps/web/src/components/TeamSchedulePage.tsx`（新增）：独立「日程与团队任务排期」页，复用 `api.getTeamTodoOverview` / `createTeamTodo` / `addTeamTodoEvent` 与 `dashboardReview.ts:isHearingScheduleItem`；支持人员泳道拖拽改派、空列折叠、显示名去重、未配置团队目录时的承办人降级展示、周/月视图与新增任务弹窗。
- `apps/web/src/components/CaseCardGrid.tsx`：分类数量内嵌至标题胶囊，低频管理入口与承办人筛选收拢至 `管理 ▾`，卡片升级为疏朗 3 列布局并展示案号/法院/待核数。
- `apps/web/src/components/TodayDashboard.tsx`：重构为 V3 轻量页头 + 内联指标摘要 + `更多工具 ▾` + Hero 双栏 + 案件网格，并接线 `TeamSchedulePage`；修正文书待办角标为 `文书`（不再误标 `开庭`）。

## 三、验证汇总

| 项目 | 结果 |
| :--- | :--- |
| 前端构建 `pnpm --filter @litigation/web build` | **exit 0**（新资源 `assets/index-2bLSWa10.js`） |
| Web 全量测试 `pnpm --filter @litigation/web test` | **118/118 pass / 0 fail** |
| 本地 3090 + 真实 Playwright 双页截图核验 | `ERRORS: []`（零 console/page 错误）；首页与「日程与团队任务排期」页均已目视复核：Logo、日志 Hero、窄栏日程 `文书` 角标、分类实时数量胶囊、关键节点仅含真实开庭、空成员列自动折叠去重均正常 |

**未测项**：本次纯前端改动，未重跑服务端全量、Legal MCP 与 Python 测试；未在真实坚果云多机环境下实测拖拽改派事件写入。
