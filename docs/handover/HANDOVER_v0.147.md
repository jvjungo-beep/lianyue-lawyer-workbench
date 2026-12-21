# 交接文档 v0.147（2026-12-20）

**主题**：落地单案工作区 V5 布局重构——默认 `办案` 视图移除待办干扰（待办独立成签）、AI 副驾驶固定居于正中 C 位、可调宽且按页签记忆的三栏外壳、以及单案多对话线程（`+ 新对话` / `历史 ▾` / `⋯` 安全菜单）。

## 一、改动背景与设计定稿

根据律师反馈，旧版单案工作区同时存在以下结构问题：
1. 三栏宽度写死（左 `278px` + 右 `42%` ≈ `605px`），`1440px` 下中栏仅剩 `557px` 却在「待办与日志」里强拆 `grid-cols-2`（每列 `≈255px`），且 `TopBar` 的预览开关文字在 `<2xl` 隐藏；
2. `CaseNameHeader`（68px）与 `TopBar` 重复显示案名，叠加旧版 `todos-logs` 高达 `250px` 的常驻 AI 卡片与 5 层套娃边框，日志正文几乎被裁切不可读；
3. 单案默认只有一条对话线程，上下文变长后只能靠「清空对话」删掉历史才能重开上下文；
4. 待办总览已在首页展示，单案默认进入 `办案` 时不需要常驻显示待办事项，且律师明确要求 **AI 副驾驶不要放在最右边，放到中间最合适**。

定稿采用 **V5 布局**：
- **44px 单行 `CaseContextBar`** 取代重复案名大标题与旧 `h-12` 页签栏（释放 ~72px 垂直高度），拆分为 4 个独立页签：`办案`（默认）、`待办事项`、`办案日志`、`案情资料`，并常驻显示带文字的 `目录` / `原件预览` 开关；
- **可调宽且按页签记忆的三栏壳**（`localStorage` 持久化 `leftWidth`、`rightWidth` 及各页签 `showTree/showPreview`），左右栏间增加可拖拽 `col-resize` 分隔条：
  - `办案`：默认 `左 案卷目录 ｜ 中 AI 副驾驶 ｜ 右 原件预览`（无待办干扰）；
  - `待办事项`：默认收起右栏预览，居中宽幅（`max-w-[960px]`）展示本案待办清单与顶部单行 `AI 副驾驶` 隔离指令条（点击「转日志」直接转换并办结，保留 v0.146 全部上诉期确认计算器逻辑）；
  - `办案日志`：默认 `左 日志时间线（单行快记条展开） ｜ 中 AI 副驾驶（润色/整理/删除二次确认） ｜ 右 原件预览`；
  - `案情资料`：默认收起右栏预览，升级为左右两栏宽幅表单 + AI 识别候选核对区；
- **单案多对话线程（`chat_threads` + `chat_messages.thread_id`）**：
  - 兼容存量 `thread_id IS NULL` 消息（自动聚合为 `default` 历史对话，标题取首条提问）；
  - `dshBridge.ts` 按 `threadId` 物理隔离 `sessionId`（`litigation-<runtimeKey>-t-<threadId>`），保留现有 `todos_logs` 本案硬隔离不变；
  - AI 副驾驶头部 `ChatThreadBar` 提供无损 **`+ 新对话`**、**`历史 (N) ▾`** 下拉切换、长对话轻提示（≥16 条消息），以及收进 `⋯` 菜单且强制二次确认的「清空/删除本条对话」和重命名/MD 导出。

## 二、修改文件清单

### 共享与后端（Layer 0）
- `packages/shared/src/types.ts`：新增 `ChatThreadRecord`，`ChatMessageRecord` 增可选 `threadId?: string`。
- `apps/server/src/db.ts`：增量建表 `chat_threads`（主键 `(id, case_id, channel)`），`chat_messages` 追加可空列 `thread_id` 及索引；新增 `listChatThreads`、`createChatThread`、`renameChatThread`、`deleteChatThread` 并扩展 `listChatMessages` / `insertChatMessage` / `clearChatMessages`（完全向后兼容）。
- `apps/server/src/dshBridge.ts`：`runAgentTurn` 接受可选 `threadId`，隔离 `dsh` `sessionId` 与冷启动历史加载范围。
- `apps/server/src/routes/system.ts`：新增 `GET/POST /api/cases/:caseId/chat/threads` 与 `PATCH/DELETE /api/cases/:caseId/chat/threads/:threadId`；`GET/DELETE /messages` 与 `POST /chat` 透传可选 `threadId`。
- `apps/server/src/tests/chatThreads.test.ts`（新增）：覆盖旧消息聚合为 `default`、自动命名、线程隔离、跨案拦截、清空单线程不影响历史及 HTTP CRUD。

### Web 前端（Layer 0 壳 + 模块 3）
- `apps/web/src/api/system.ts`：新增线程 CRUD 接口并为消息/流式对话补充可选 `threadId`。
- `apps/web/src/caseWorkspace.ts` / `apps/web/src/caseWorkspace.test.ts`：拆为 `assistant / todos / logs / info` 四页签（兼容旧 `deadlines` / `todos-logs` 映射至 `todos`），新增 `DEFAULT_TAB_PANEL_LAYOUT`。
- `apps/web/src/components/CaseContextBar.tsx`（新增）：44px 单行上下文条（仅显示阶段/承办人/案号，不重复顶栏案名）、4 页签徽标与常显 `目录` / `原件预览` 开关。
- `apps/web/src/components/ChatThreadBar.tsx`（新增）：44px 多对话头部（`历史 ▾` 浮层、`+ 新对话`、`⋯` 菜单含重命名/MD 导出/二次确认清空与删除）。
- `apps/web/src/components/CaseTodosView.tsx`（新增）：独立 `待办事项` 宽幅视图（顶部单行 `todos_logs` 隔离 AI 条 + 抽屉审批卡 + `DeadlinesPanel`）。
- `apps/web/src/components/CaseLogsView.tsx`（新增）：独立 `办案日志` 视图（左扁平日志时间线 + 中 C 位 AI 副驾驶）。
- `apps/web/src/components/TopBar.tsx`：压缩至 `h-13`，增加一级导航 `工作台 / 任务记录`，单案视图下隐藏重复预览图标。
- `apps/web/src/components/FolderTree.tsx` / `PreviewPane.tsx`：支持外部受控 `widthPx` 与收起/关闭按钮，清理非 Word/文本场景的冗余模式按钮组。
- `apps/web/src/components/ChatWorkspace.tsx` / `CaseCommandBar.tsx`：新对话空白欢迎态（含切回上一条与 4 个快捷起点卡）、长对话提醒条、外部 `prefillRequest` 与可隐藏底栏清空按钮。
- `apps/web/src/components/DeadlinesPanel.tsx` / `CaseLogPanel.tsx` / `CaseInfoPanel.tsx`：`planNotice` 增加关闭 `×` 与 V5 文案（100% 保留 v0.146 上诉期确认计算器）、新增 `timelineSidebar` 紧凑单行快记条与扁平日志行、案情资料升级宽屏两栏布局。
- `apps/web/src/App.tsx`：接线 `panelPrefs`（`localStorage` 持久化 + 双侧拖拽分隔条）、多对话状态及四个独立页签。

> 注：历史组件 `CaseTodosLogsWorkspace.tsx` 保留在仓库未删除，便于对照回溯，但主工作区不再挂载。

## 三、已实测项与未测项

### 已实测通过
- 全量 `pnpm build && pnpm test:all`（`task-252`）exit 0：
  - 服务端：**600/600 pass / 0 fail / 0 skipped**（含新增 `chatThreads.test.ts` 与既有 `caseTodosLogsWorkspace.test.ts` 5/5）；
  - Web 前端：**118/118 pass / 0 fail**；
  - Legal MCP：**4/4 pass / 0 fail**；
  - Python 委托生成器：**140/140 OK**；
  - 执行计算表：**1/1 pass**。
- 二次细节打磨（移除 `CaseContextBar` 重复案名、更新 `DeadlinesPanel` 标题文案）后 `web` 构建 exit 0（最新产物 `assets/index-BowdF0Gt.js`）与 Web **118/118 pass**。
- 本地 `3090` 服务已重启为新进程并校验：
  - `GET /api/health` → `{"ok":true,"storageRoot":"/Users/jujun/LitigationHarnessLocal","engine":"dsh","model":"qwen3.8-flash"}`；
  - `GET /` → 引用最新 `assets/index-BowdF0Gt.js`。
- 真实 Chromium Playwright（`1440×860`）只读验收 `黄伟俊诉王路民间借贷纠纷`（`case_cbf6e0d2`）全部 4 个页签及 `历史 (1) ▾` 浮层，目视检查截图通过，`ERRORS: []`（零 console 错误、零 `pageerror`）。

### 未测项与顺手观察到的既有小问题
- 尚未在真实浏览器中向正式库实写新建/切换/删除多对话线程（已在隔离临时 SQLite 的 `chatThreads.test.ts` 全量验证）。
- **既有观察（未在本轮改动）**：`live_01_assistant.png` 中两则历史归档消息的文件名含方括号 `[20260603]_...pdf`，导致 `chatMarkdown.ts` 的引用标签正则未匹配并原样输出 `[[ref:doc_...|[20260603]...]]`；后续可单独修复 `chatMarkdown.ts` 兼容文件名内嵌套方括号。
- 梁建忠案（`case_64022445`）历史重复 `法院文书` 行 `dl_c62bbfd1-8` 与 `dl_58b20771-2` 仍保留待用户确认清理。
