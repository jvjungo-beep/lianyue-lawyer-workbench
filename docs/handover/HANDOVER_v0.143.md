# HANDOVER v0.143（2026-12-19）— 消除首页「记录工作日志」Hero 卡片中部留白

> **性质**：UI 细节优化 / 发布（仅 `apps/web/src/components/DailyCaseLog.tsx`）。
> **基线**：`main` @ `1b486d7`（v0.142）；本版打 annotated tag `v0.143`。

## 一、背景与根因

v0.142 首页 Hero 双栏使用 `items-stretch`，左侧 `DailyCaseLog`（`variant="hero"`）卡片被右侧 5 行「日程与待办」拉伸至等高，而内部采用 `justify-between` + 固定 `rows={3}` 输入框，在当日尚无日志记录时于输入框与「今日最近记录」之间形成明显空白带。

## 二、修改内容

- `apps/web/src/components/DailyCaseLog.tsx`：
  - 外层由 `justify-between` 改为 `gap-3.5`，内容容器与 `form` 设置 `flex flex-1 flex-col`；
  - `textarea` 设置 `min-h-[118px] w-full flex-1`，使输入区随卡片高度自适应舒展（有待归口或今日日志时自动收紧让位），底部按钮行与「今日最近记录」设置 `shrink-0` 紧贴底部。

## 三、验证汇总

| 项目 | 结果 |
| :--- | :--- |
| 前端构建 `pnpm --filter @litigation/web build` | **exit 0**（新资源 `assets/index-ZJeF6RUf.js`） |
| Web 全量测试 `pnpm --filter @litigation/web test` | **118/118 pass / 0 fail** |
| 本地 3090 Playwright 双分辨率验收 | `1440×900` 与 `1280×800` 均已目视复核：中部空白彻底消除，编辑区与右侧「日程与待办」卡片等高平衡，无裁切 |

**未测项**：本次纯样式布局调整，未重跑服务端/MCP/Python 测试。
