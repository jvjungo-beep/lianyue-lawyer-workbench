# v0.196　界面整洁度专项整改（Antigravity 评审 → ZCode k3.2-flash 实施 → 协调者独立验收）

2026-12-30 · 基线 v0.195（`bbf8508`） · 评审规格 `docs/WORKBENCH_UI_RECTIFICATION_SPEC_v0.196.md`

## 改动背景与思路

用户在 v0.194 整体体验整改后继续反馈 4 项界面不满：① 右上角「审批」栏没有内容；② 左上角「任务记录」没有内容；③ 「任务记录」右侧写着「状态未更新，立即刷新」但不知道在哪里刷新；④ 「日程与待办」下面有一个红底黑勾的按钮非常难看、与整体 UI 不协调；并希望整体界面整改得更整洁。

本轮按用户指定流程执行：

1. **Antigravity 独立评审**（`agy`，`gemini-4-neon-xhigh`、`xhigh` effort，只读评审，不触碰真实数据/3090）：完整产出评审报告与逐项整改 Spec（`docs/WORKBENCH_UI_RECTIFICATION_SPEC_v0.196.md`，439 行）。
2. **协调者拍板范围与分歧点**：
   - 必做 Spec P0-1～P0-4、P1-1、P1-2、P2-1；
   - 执行 P1-3：`bucket='all'` 只读纳入 v0.194 前无 `ux_task_context` 的历史任务与微信任务（仅 `all` 桶，计数/专属桶维持原严谨口径与跨署名隔离）；
   - 分歧点 1 采用方案 A：行级「办结」改柔和语义绿，同时 `.brand-primary` 底座补 `color:#ffffff`；
   - 分歧点 4：审批 0 条保持纯「审批」文字与现有测试可访问名兼容、空态写清业务边界；任务状态全 0 显示安静中性 `AI 空闲` 胶囊；
   - P1-4（`privateScope` 绑定随机内存 `sessionId` 导致跨重启旧任务/待审单/聊天消息不可见）与 P2-2（首页历史按钮文案与重复横幅）本轮不做，列后续专题。
3. **ZCode 实施**（`zcode -p`，隔离数据目录，模型 `moonshot-kimi/k3.2-flash`，思考等级 `max`）：按 Spec 完成代码、单测与隔离 Chrome 冒烟扩展，未提交/未推送/未重启 3090。
4. **协调者独立验收**：复核 diff 与截图，独立重跑 `pnpm build`、`pnpm test:all`，写交接文档、提交、打 tag、推送并重启 3090。

### 根因结论（评审已核实）

- 问题 1/2/3 的第一触发源相同：v0.194 重启 3090 后进程内工作台会话清空，直接刷新或手输 `127.0.0.1:3090` 时普通业务接口仍 200，而 `/api/tasks/overview`、`/api/agent-approvals` 返回 403 `WORKBENCH_SESSION_REQUIRED`；旧 UI 对 403 只显示无样式裸文本/破折号，仍在 20s 或退避无限轮询，且把 403 与可重试错误混成无边框 10px 浅粉「状态未更新 · 立即刷新」胶囊，看不出是按钮也无法恢复。
- 任务记录空还有业务过滤原因：`taskOverview.ts` 的 `chatOnly: true` 使无 `ux_task_context` 的历史任务与微信任务被全部隐藏，而前端本就有 `legacy_readonly` 只读展示能力。
- 「审批」本身只承接 AI/微信代理的高危操作审批，律师网页手动操作走前端二次确认不进审批单，正常常为 0 条；旧 UI 缺少业务解释与「查看已处理记录」引导。
- 问题 4：`DeadlineItemActions.tsx` 的办结按钮使用 `.brand-primary`（`styles.css` 红底）但未写 `text-white`，`.brand-primary` 也缺 `color`，`<Check />` 继承 `#17243a` 呈红底黑勾（对比度约 2.55:1），且与同行浅底图标、未立项 Tab 的柔和绿勾割裂。

## 修改文件清单

相对 v0.195 共 **23 个文件（修改 18 / 新增 5，含文档 1 份）**：

- 新增源码/测试：`apps/web/src/workbenchSessionNotice.ts`（403 会话识别与人话恢复文案）、`apps/web/src/components/WorkbenchSessionCard.tsx`（审批/任务状态/任务记录共用会话恢复卡）、`apps/web/src/uiRectificationV196.test.ts`、`apps/server/src/tests/taskOverviewLegacy.test.ts`。
- 新增文档：`docs/WORKBENCH_UI_RECTIFICATION_SPEC_v0.196.md`（Antigravity 评审与 Spec 存档）、本交接与版本记录。
- 修改前端：`apps/web/src/styles.css`（`.brand-primary` 补白字）、`apps/web/src/readState.ts`（记录 `errorStatus`/`errorCode`）、`apps/web/src/taskStore.ts`（403 停后台自动轮询、手动刷新可恢复）、`apps/web/src/taskStatusMenuModel.ts`（`idle`/`attentionTotal`）、`apps/web/src/components/TaskStatusMenu.tsx`（四态互斥、独立刷新按钮、会话恢复浮层、弹层左对齐与外部/Escape 关闭）、`apps/web/src/components/AgentApprovalCenter.tsx`（403/5xx/0 条空态/停 20s 轮询/Escape 与遮罩关闭）、`apps/web/src/components/TaskCenter.tsx`（页头排版与 7 态覆盖）、`apps/web/src/components/TopBar.tsx`（按钮统一 `h-8`、桌面导航常显）、`apps/web/src/components/DeadlineItemActions.tsx`（办结改柔和绿/草稿琥珀态、`toolbarAlign`、不删二次确认）、`apps/web/src/components/StandaloneTodoActions.tsx`（4 图标统一 28×28 与中性删除）、`apps/web/src/components/TodayDashboard.tsx`（类型标签入标题行、工具栏左对齐、修复 future 摘要「另有 0 项」、初始失败就地重读）、`apps/web/src/App.tsx`（任务记录返回工作台接线、`readyFile` 浮条改浅色）、`apps/web/src/components/TeamCollabSettings.tsx`（图标底块改浅粉）。
- 修改服务端：`apps/server/src/modules/system/taskOverview.ts`（仅 6 行：`bucket='all'` 额外纳入无上下文旧/微信任务只读展示，计数与专属桶仍 `chatOnly:true`）。
- 修改测试：`apps/web/src/readState.test.ts`、`apps/web/src/taskStore.test.ts`、`apps/web/src/taskStatusMenu.test.ts`、`apps/server/scripts/test-workbench-ux-remediation.mts`（R3-05 旧文案断言同步到新卡，新增 V196-1～V196-4c 六组 Chrome 场景）。

## 新增/变更接口

- **无新增/删除接口**；未改 `db.ts`、`localApiGuard.ts`、`workbenchSession.ts`、`privateScope.ts`、`nutstoreGuard.ts`、`ApprovalTargetReview.tsx`、OCR/SuperDoc。
- 行为变更：`GET /api/tasks/overview?bucket=all` 额外返回无 `ux_task_context` 的历史/微信任务（`locationState: legacy_readonly`、`allowedActions: ['view_only']`）；`counts` 与 `active`/`failed`/`unseenDone`/`pendingApprovals` 各桶口径不变；仍严格走工作台会话 Cookie + CSRF 与 `scope_id` 隔离。
- 前端 `ReadState` 增 `errorStatus`/`errorCode`；`.brand-primary` 默认白字；行级「办结」不再使用 `brand-primary`。

## 已实测项

- **Antigravity 评审**：只读核实源码、静态扫描与 3090 无 Cookie 403；报告 `docs/WORKBENCH_UI_RECTIFICATION_SPEC_v0.196.md`。
- **ZCode 实施阶段（k3.2-flash / max）**：`pnpm build` exit 0；`pnpm test:all` exit 0；隔离 Chrome 脚本（临时数据根、随机端口、全新 Chrome Profile、零真实外部调用）**25 项通过 / 0 失败 / 1 项 `A1` 600 秒未测**，新增 `V196-1`（办结柔和绿 sRGB 与对比度 5.09:1、草稿态、删除二次确认、28×28、future 摘要无「另有 0 项」）、`V196-2`（顶栏 1280/1366/1440 按钮 32px 等高、AI 空闲与 403/503 状态、弹层不越界与关闭、403 停轮询）、`V196-3`（任务记录 7 态与历史旧任务只读）、`V196-4a/4b/4c`（审批 0 条空态/对象核对与分层 Escape/N>0 计数/403 停 21s 轮询与恢复），全程零 `pageerror`、零预期外 ≥400、零外网请求。
- **协调者独立验收**：复核 diff 与证据截图；独立重跑 `pnpm build` exit 0（首页产物 `assets/index-C6IC-Df5.js`、`assets/index-CQBTdteq.css`）；独立重跑 `pnpm test:all` exit 0：服务端 **1134/1134**、前端 **547/547**、协作 **69/69**、法律 MCP **6/6**、委托生成器 Python **143/143 OK** + 执行计算 **1/1**、module7 **RESULT: PASS**。
- **本机 3090 重启与核对**：旧进程优雅退出后重启成功；`GET /api/health` 返回 `{"ok":true,"storageRoot":"/Volumes/external 4t/自研harness","engine":"dsh","model":"Qwen4-35B-A3B-uncensored-NVFP4"}`；首页 200 且加载 `assets/index-C6IC-Df5.js` 与 `assets/index-CQBTdteq.css`（均 200）；日志写入私有 `~/.litigation-harness/logs/3090-v0196.log`（`0600`，未输出启动票据）。

## 未测项与遗留风险

- **P1-4 跨重启分区键（未做，后续独立专题）**：`privateScope.ts` 的 `scopeId` 由内存随机 `sessionId` 派生；重启 3090 或隔天重开启动器后，同一律师上一会话产生的 v0.194 网页 AI 任务、关联待审单与部分同案聊天消息仍会被当作其他分区隐藏。需在保持 Cookie+CSRF 与跨署名隔离前提下，把「传输认证会话」与「本机业务数据分区键」解耦，并迁移存量 `scope_id` 与相关测试。
- **P2-2（按裁决未做）**：`DailyCaseLog`「未委托日志历史／已删」长文案与首页来源缺口横幅重复提示保留现状。
- **`ApprovalTargetReview.tsx` 内层错误原文**：审批中心列表/页级 403 已人话化，但内层「核对对象」中途会话失效时仍可能回显后端错误原文，建议后续小修统一切到 `SESSION_EXPIRED_GUIDE`。
- **A1 真实 600 秒等待**未测；SuperDoc 真实富文本、真实模型/OCR/坚果云/双机同步、真实 3090 浏览器会话态未触碰（延续 v0.194 边界）。
- **既有非阻断遗留**：`R3-09`（TopBar 快速建案独立内存表单草稿与回查）未动。
