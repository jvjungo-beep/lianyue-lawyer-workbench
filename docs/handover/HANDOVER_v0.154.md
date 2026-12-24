# HANDOVER v0.154 — 修复月历撑大首页万能输入框

- 日期：2026-12-23
- 基线：v0.153（`a87f402`）
- 修复提交：`0fa3866`
- 范围：模块 2 首页布局与既有隔离浏览器验收脚本；不改迷你月历数据、日志接口或任何后端业务存储。

## 1. 问题与根因

v0.153 在右栏「日程与待办」顶部加入迷你月历后，右栏内容高度增加。外层左右分栏仍使用 `items-stretch`，导致左侧「万能工作入口」与右栏强制等高；其表单和 textarea 又使用 `flex-1`，最终把输入框拉伸成明显过大的区域。

用户反馈“万能的对话框尺寸太大了，太夸张了”。这是新增月历带来的布局副作用，不是输入功能本身需要更多高度。

## 2. 修复方式

`apps/web/src/components/TodayDashboard.tsx` 的首页 Hero 分栏由 `items-stretch` 改为 `items-start`：

- 左右卡片顶部对齐，各自按真实内容决定高度。
- 右侧月历变高时，不再把左侧万能输入框同步撑高。
- 不固定写死左栏高度；有待归口记录、错误或提示时仍可自然增长。
- 迷你月历、当天事项/日志、原近期/未来/未立项列表和详情入口均不变。

## 3. 修改文件

- `apps/web/src/components/TodayDashboard.tsx`
- `apps/server/scripts/test-dashboard-mini-calendar.mts`
- `docs/handover/HANDOVER_v0.154.md`
- `docs/handover/README.md`
- `CHANGELOG.md`
- `README.md`
- `AGENTS.md`

## 4. 接口变化

无新增或变更接口；无数据库、共享事件、日志或待办协议变化。

## 5. 已实测项

- `apps/server/scripts/test-dashboard-mini-calendar.mts` 新增真实浏览器布局断言：
  - 万能输入 textarea 高度保持在 110–160px；
  - 右栏月历卡片变高时，左侧 Hero 不再被强制等高等价拉伸。
- 修复后隔离真实前后端验收通过：真实 Dashboard 圆点、当天日志、跨月、返回、详情往返、办结刷新及原页签均保持通过。
- `pnpm build` 四包通过；最终首页主资源为 `assets/index-dsefqLdr.js`，既有 JSZip/chunk 提示不影响构建。
- `pnpm test:all`：Server `696/696`、Web `258/258`、Legal MCP `4/4`、Python `140/140`、执行计算表 `1/1`，合计 **1099 项通过，0 失败**。
- 3090 旧进程正常退出并完成重启；`/api/health` 正常，首页与 `assets/index-dsefqLdr.js` 返回 HTTP 200。

## 6. 未测项与边界

- 未做手机竖屏适配，继续遵循桌面端约束。
- 本次只解除首页 Hero 与月历的等高绑定，未重排其他首页区块；其他卡片的独立高度策略不在本轮范围内。
- 浏览器布局断言在 1440×900 主验收流程及既有 1280×800 检查中运行；未覆盖非桌面尺寸。

## 7. 后续建议

首页新增右栏内容时，应继续避免把左栏输入区绑定到右栏高度；若未来需要视觉等高，应只对卡片背景做伪等高，而非让 textarea 使用剩余空间无限拉伸。
