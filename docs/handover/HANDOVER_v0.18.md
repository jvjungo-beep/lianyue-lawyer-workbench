# v0.18 一键扫描原生弹窗选目录修复

2026-11-28，以 v0.17 为基线。目标：修复「一键扫描案件 → 选择文件夹」无法使用的问题，点击按钮直接弹出 macOS 原生访达选目录窗口。

## 问题根因

1. **线上服务是旧版**：用户本机运行中的服务进程启动于 10:43（v0.16 时代构建），而 v0.17 新增的 `POST /api/scan/folders` 路由 11:53 才构建入库。旧进程无该路由，前端点击「选择文件夹」请求返回 `{"error":"API route not found"}`，异常被捕获后仅提示一句错误，内置目录浏览面板无法出现——功能整体不可用。
2. **弹窗接口前端未接线**：v0.17 已在服务端和 `api.ts` 预置 `POST /api/scan/pick-folder`（osascript 唤起访达原生选目录）与 `api.pickLocalFolder()`，但 `LocalScanModal.tsx` 的按钮只调用了 `browseFolders`（内嵌目录浏览），原生弹窗接口是死代码。

## 改动思路

- 「选择文件夹」按钮优先调用原生弹窗：用户选定目录后直接回填路径输入框；用户取消或弹窗不可用（非 mac 系统/osascript 失败）时，静默降级到 v0.17 的内置目录浏览面板，**任何情况下都不再要求手填路径**。
- 把弹窗逻辑从 `index.ts` 抽入 `folderPicker.ts` 的 `pickFolderNative()`，执行器可注入，便于单测；路由保持 2 分钟超时，区分「用户取消（AppleScript -128 / killed）」与「真实错误」。

## 文件清单

| 范围 | 文件 |
| --- | --- |
| 弹窗选择与路由 | apps/server/src/folderPicker.ts、apps/server/src/index.ts |
| 前端接线 | apps/web/src/components/LocalScanModal.tsx（api.ts 沿用 v0.17 的 `pickLocalFolder`） |
| 测试 | apps/server/src/tests/folderPicker.test.ts（新增 4 项） |

## 接口变更

- `POST /api/scan/pick-folder` 语义不变：返回 `{ path, cancelled }`；取消返回 `path: null, cancelled: true`；失败返回 500 及错误详情。非 darwin 平台返回 400 提示。

## 验证记录

- 共享包、法律 MCP、服务端、Web 全量构建通过；服务端测试 **51 / 51**（47 既有 + 4 新增弹窗解析用例）全部通过。
- 已停掉 10:43 的旧服务进程，用新构建重启并验证：`POST /api/scan/folders` 返回 200 与真实目录列表（旧进程为 404）；首页 200 且引用含 `pick-folder` 调用的最新前端包 `index-dlYZd6ZC.js`。
- 未做真实浏览器点击弹窗验收（会真的弹出访达窗口挡住用户屏幕）；osascript 命令与取消/错误分支已由单测覆盖。

## 遗留与建议

- 本轮服务由 Agent 会话后台托管运行；日常请以 `启动工作台.command` 启动为准（脚本会自动检测过期构建并重建）。
- 后续同类「前端按钮无反应」优先核对该按钮调用的路由在**运行中进程**里是否存在，而非只看源码。
