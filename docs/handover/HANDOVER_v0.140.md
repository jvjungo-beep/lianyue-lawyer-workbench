# HANDOVER v0.140（2026-12-19）— 修复单案「待办与日志」双栏窄宽度下待办卡片挤压成竖排与输入框裁切

> **性质**：UI 缺陷修复版本 / 发布（仅模块 3 前端组件 `DeadlinesPanel.tsx`、`CaseLogPanel.tsx`）。
> **基线**：`main` @ `7028f1c`（v0.139）；本版打 annotated tag `v0.140`。

## 一、背景与根因

在桌面端三栏同时展开（左文件树 + 中「待办与日志」双栏 + 右 PDF 预览）时，中栏的左列「待办事项」宽度仅约 260–320px：

1. `DeadlinesPanel.tsx` 待办卡片头部原本使用左右同行 `flex items-start justify-between`，右侧 5 个 `shrink-0` 按钮（`转日志`、`编辑`、`改期`、`办结`、`更多`）不换行，直接将左侧标题挤压为单字竖排，且末尾按钮溢出卡片边框。
2. `CaseLogPanel.tsx` 在紧凑双栏模式下 `textarea` 为 `rows={2}`，较长的三行 placeholder 顶部被轻微裁切；日志卡片头部也缺少 `flex-wrap` 保护。

## 二、本轮修改内容

- `apps/web/src/components/DeadlinesPanel.tsx`：
  - 卡片外层增加 `overflow-hidden`；
  - `compactColumn` 模式下卡片头部改为上下两行结构（`flex-col gap-2`）：第一行完整展示拖拽手柄、标题（`break-words leading-5`）、状态徽章与类型/日期；第二行操作按钮组（`flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-2`）自然换行，不再挤压标题或溢出边界；非紧凑模式按钮组亦补充 `flex-wrap`。
- `apps/web/src/components/CaseLogPanel.tsx`：
  - 办案记录内容 `textarea` 统一改为 `rows={3}` + `leading-5`；
  - 日志卡片头部补充 `flex-wrap` 与 `min-w-0` 保护。

## 三、验证汇总

| 项目 | 结果 |
| :--- | :--- |
| 前端构建 `pnpm --filter @litigation/web build` | **exit 0**（新资源 `assets/index-D9IIuA3a.js`） |
| Web 全量测试 `pnpm --filter @litigation/web test` | **117/117 pass / 0 fail** |
| 3090 服务重启与核验 | 已重启并校验 `/api/health` 与首页加载 `assets/index-D9IIuA3a.js` |

**未测项**：本次仅改 2 个纯前端展示组件，未重跑服务端/MCP/Python 测试（刚于 v0.139 全量通过）。
