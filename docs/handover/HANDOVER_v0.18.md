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

## 追加修复：前端缓存导致的「点了没反应」（同日第二轮）

v0.18 发布后用户反馈「一键 AI 扫描」点击无任何反应。实测服务端扫描链路完整可用（临时目录 curl 实测 SSE 状态、AI 识别结果、done 事件全部正常），根因是**浏览器标签页驻留着旧前端**：旧服务未返回 `Cache-Control`，index.html 被启发式缓存，用户刷新不足时一直在跑修复前的 JS。

处理：
- `index.ts` 静态资源注册改为 `cacheControl: false` + `setHeaders`：`index.html` 返回 `Cache-Control: no-cache`（每次回源校验），带内容哈希的 JS/CSS 返回 `public, max-age=31536000, immutable`。注意 fastify-static 原逻辑下 `send` 模块的缓存头会覆盖 `setHeaders` 的设置，必须显式关闭 `cacheControl`。
- 已验证响应头正确（首页 no-cache、资源 immutable），目录接口 200。
- 用户侧需对旧标签页执行一次强制刷新（Cmd+Shift+R）即可加载新前端。

## 追加修复：选目录后转圈不停、扫描按钮永久禁用（同日第三轮）

第一轮接线时 `handleSelectFolder` 遗漏了转圈状态复位：访达选定目录后提前 `return`，`pickingFolder` 一直为 `true`，导致「选择文件夹」按钮无限转圈、「一键 AI 扫描」因 `disabled` 条件含 `pickingFolder` 而永久无响应。已在函数末尾统一复位（覆盖选定 / 取消 / 降级浏览全部分支），重建前端验证线上引用新包。教训：该按钮的 `disabled` 与转圈共用同一状态，任何提前返回分支都必须复位。

**第三轮更正**：第二轮的"修复"把复位语句放在 `await handlePickFolder()` 之后，选定目录的 `return` 分支依然绕过，等于没修。已改为先取结果、立即复位、再分支处理的结构（见 `handleSelectFolder`），并用 WebBridge 实测用户浏览器：新版包 `index-CIuMEzbv.js` 下两按钮均 enabled、不转圈、路径正常回填。教训：早退分支多的异步函数，状态复位必须放在分支之前或用 `finally`，并在真实浏览器验证而非只看代码。

## 接口变更

- `POST /api/scan/pick-folder` 语义不变：返回 `{ path, cancelled }`；取消返回 `path: null, cancelled: true`；失败返回 500 及错误详情。非 darwin 平台返回 400 提示。

## 验证记录

- 共享包、法律 MCP、服务端、Web 全量构建通过；服务端测试 **51 / 51**（47 既有 + 4 新增弹窗解析用例）全部通过。
- 已停掉 10:43 的旧服务进程，用新构建重启并验证：`POST /api/scan/folders` 返回 200 与真实目录列表（旧进程为 404）；首页 200 且引用含 `pick-folder` 调用的最新前端包 `index-dlYZd6ZC.js`。
- 未做真实浏览器点击弹窗验收（会真的弹出访达窗口挡住用户屏幕）；osascript 命令与取消/错误分支已由单测覆盖。

## 遗留与建议

- 本轮服务由 Agent 会话后台托管运行；日常请以 `启动工作台.command` 启动为准（脚本会自动检测过期构建并重建）。
- 后续同类「前端按钮无反应」优先核对该按钮调用的路由在**运行中进程**里是否存在，而非只看源码。
