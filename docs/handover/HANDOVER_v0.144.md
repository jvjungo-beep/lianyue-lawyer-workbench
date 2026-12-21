# HANDOVER v0.144（2026-12-19）— 移除首页「记录工作日志」输入框聚焦时的双层红色边框

> **性质**：UI 细节修复 / 发布（仅 `apps/web/src/styles.css`、`apps/web/src/components/DailyCaseLog.tsx`）。
> **基线**：`main` @ `0ece22a`（v0.143）；本版打 annotated tag `v0.144`。

## 一、背景与根因

点击首页「记录工作日志」输入框后，出现两层几乎重叠的粗红色边框：
1. 外层 `<form>` 设置了 `focus-within:border-[#b42343]`；
2. 内层 `<textarea>` 命中全局 `styles.css` 中的 `:focus-visible { outline: 2px solid rgba(180, 35, 67, 0.78) !important; }`，Tailwind `outline-none` 无法覆盖 `!important`。

## 二、修改内容

- `apps/web/src/styles.css`：新增 `.hero-log-textarea:focus, .hero-log-textarea:focus-visible { outline: none !important; }`（不影响其他表单控件的聚焦可见性）。
- `apps/web/src/components/DailyCaseLog.tsx`：移除外层 `<form>` 的 `focus-within:border-[#b42343]`，边框统一保持柔和的 `1px #e2c5ce`，聚焦时仅保留 `bg-white` 的柔和反馈；内层 `textarea` 添加 `hero-log-textarea`。

## 三、验证汇总

| 项目 | 结果 |
| :--- | :--- |
| 前端构建 `pnpm --filter @litigation/web build` | **exit 0**（新资源 `assets/index-ZC09XWeI.js`） |
| Web 全量测试 `pnpm --filter @litigation/web test` | **118/118 pass / 0 fail** |
| 本地 3090 Playwright 聚焦实测 | 点击输入框后计算样式 `outline: none`、`formBorder: rgb(226, 197, 206)`；目视确认双层红框已消除 |

**未测项**：本次纯样式微调，未重跑服务端/MCP/Python 测试。
