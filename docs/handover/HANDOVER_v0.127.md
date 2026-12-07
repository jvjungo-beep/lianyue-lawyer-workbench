# v0.127 案件「待办与日志」合并双栏、模块化拖拉转日志、本案最高级 AI 主控与 AI 思考动画

日期为 2026-12-07。本轮先完成远端 `origin/main`（`v0.126` / `3675748`）同步检查，随后将单案工作区中的「待办」与「日志」合并为同一左右双栏页面，实现待办卡片向日志区的模块化拖拽转换、日志原地编辑与二次确认删除，并在页面顶部配置仅限本案空间的最高级 AI 批量主控对话框；同时为前端所有对话等待阶段补齐流畅的 AI 思考动画，消除提交后页面看似卡死的体验。

## 一、改动背景与思路

1. **单案「待办与日志」同页双栏视图**：
   - 此前「待办」与「日志」分属两个独立页签，律师无法一边对照节点台账一边整理工作日志，也难以直接将已办事项转化为客户工作日志。
   - 现将单案工作区页签收敛为「办案 / 待办与日志 / 案件资料」（保留 `deadlines` / `logs` 历史跳转的向后兼容映射），在「待办与日志」页签下采用桌面端左右并排双栏：左栏展示待办节点（带全部/待办/已办结筛选），右栏展示办案工作日志，各自独立滚动。
2. **模块化拖拉：待办随时转为工作日志**：
   - 左侧每张待办卡片均支持 `draggable` 拖拽（采用专属 MIME `application/x-litigation-deadline-id`，不与外部文件拖入冲突），并附「转日志」快捷按钮。
   - 右侧日志栏整体作为拖放接收区（Drag-over 时渲染连越红虚线高亮浮层），松开立即调用事务接口把待办转为本案工作日志（生成适合客户导出的干净正文，并带「源自待办」/「已转日志」双向溯源标识）。
   - 右栏顶部提供「拖入转日志时自动办结原待办」开关（默认开启，可按需关闭以记录阶段性推进）；无论原待办处于待办、已办结还是已取消状态，均支持随时转为日志。同时补齐了工作日志的原地编辑与页面内二次确认删除。
3. **顶部最高级本案 AI 事务主控对话框与三层硬隔离**：
   - 对话框置于双栏上方最高视觉层级，带醒目「仅限本案：`<案件名>` · 禁止跨案」锁定徽标，不走低级指令分流器，直接接入本案专属 `todos_logs` 对话通道与全量快照上下文，支持批量新增/修改/改期/办结待办、批量待办转日志、批量新增/修改/合并整理工作日志及导出客户日志。
   - **三层本案空间硬隔离**：
     1. **运行时沙箱**：`dsh` `todos-logs-${caseId}` 运行时禁用 `persistent-bash`、`persistent-pwsh`、`tool-fs`、`tool-working-directory`，仅挂载锁定 `LITIGATION_CASE_ID` 的 `litigation_mcp`，会话持久化目录独立为 `todos-logs-sessions`。
     2. **MCP 工具锁死**：新增的 4 个 MCP 工具均经过 `resolveCaseId()` 校验，任何跨案 `caseId` 在发请求前即报错拒绝。
     3. **服务端事务级归属校验**：批量事务与单条增改删均在 SQLite 事务内逐条校验目标归属 `case_id === caseId`；混入任意他案 ID 时整批回滚并返回 HTTP 403 `CASE_SCOPE_VIOLATION`（且在创建删除审批单前拦截）。
   - **兼顾最高批量权限与删除红线**：非删除类批量操作直接原子落盘并经 SSE `case_update` 即时刷新左右双栏；所有删除动作仍严格走 `agentApprovals` 二次确认，但在当前对话框消息内直接渲染内联二次确认卡片，点击「确认删除」后即刻执行并同步刷新双栏。
4. **AI 思考动画**：
   - 新增可复用 `AiThinkingIndicator` 组件与 `styles.css` 关键帧动画（脉冲光环、三点错峰波浪、流动微光进度条、实时阶段文本与计时器、停止按钮及 `prefers-reduced-motion` 支持）。
   - 覆盖「待办与日志」顶层 AI 主控以及「办案」页签（含发送后的 `routeCaseCommand` 指令识别阶段与等待首字流式阶段），按下 Enter 即刻可见动态响应，避免等待期间误以为页面无响应或卡死。

## 二、修改文件清单

- **共享契约**：`packages/shared/src/types.ts`（新增 `ChatMessageChannel`、`ChatPendingApprovalSummary`、`CaseLogEntry.sourceDeadlineId`、待办转日志与本案批量增删类型）。
- **数据库与服务端核心**：
  - `apps/server/src/db.ts`（增量补列 `case_logs.source_deadline_id`、`chat_messages.channel`、`chat_session_revisions.todos_logs_revision`；按通道读写与清空消息）。
  - `apps/server/src/workflowService.ts`（拆分 `InTx` 无嵌套事务方法与 `triggerLedgerRefresh`）。
  - `apps/server/src/caseLogService.ts`（新增 `getCaseLog`、`updateCaseLog`、`deleteCaseLog`、`formatDeadlineAsLogContent`、`convertDeadlineToLog` 及 `InTx` 变体与 403 `CASE_SCOPE_VIOLATION`）。
  - `apps/server/src/caseTodosLogsBatchService.ts`（新增：本案快照、单事务原子批量处理、`merge_logs` 仅改主条目并留出待删清单、跨案预检与批量删除执行）。
  - `apps/server/src/agentApprovals.ts`、`apps/server/src/agentApprovalExecutors.ts`（递归规范化参数指纹、导出 `getAgentApproval`、注册 `delete_case_log` 与 `delete_case_todos_logs` 执行器）。
  - `apps/server/src/dshBridge.ts`（新增 `buildTodosLogsPatchYaml`、上下文注入、`todos_logs` 独立运行时与 `closeCaseRuntime` 清理）。
  - `apps/server/src/index.ts`（通道化消息接口、`POST /api/cases/:caseId/chat` 挂载 `pendingApprovals`、日志增改删路由、待办转日志路由、批量与删除接口、审批通过发射 SSE `todos_logs_updated`）。
- **法律 MCP**：`packages/legal-mcp/src/index.ts`（新增 `list_case_todos_and_logs`、`batch_manage_case_todos`、`batch_manage_case_logs`、`request_delete_case_todos_or_logs`）。
- **Web 前端**：
  - `apps/web/src/styles.css`、`apps/web/src/components/AiThinkingIndicator.tsx`（新增）
  - `apps/web/src/caseWorkspace.ts`、`apps/web/src/api.ts`
  - `apps/web/src/components/DeadlinesPanel.tsx`、`apps/web/src/components/CaseLogPanel.tsx`、`apps/web/src/components/CaseTodosLogsWorkspace.tsx`（新增）
  - `apps/web/src/components/ChatWorkspace.tsx`、`apps/web/src/components/TodayDashboard.tsx`、`apps/web/src/App.tsx`
- **测试与验收脚本**：
  - 新增 `apps/server/src/tests/caseTodosLogsWorkspace.test.ts`、`apps/server/scripts/test-todos-logs-workspace.mts`
  - 更新 `packages/legal-mcp/src/index.test.ts`、`apps/web/src/caseWorkspace.test.ts`
- **版本文档**：本交接文档、`docs/handover/README.md`、`CHANGELOG.md`、根 `README.md`、`AGENTS.md`。

## 三、新增 / 变更接口

- `GET /api/cases/:caseId/messages?channel=assistant|todos_logs` & `DELETE /api/cases/:caseId/messages?channel=assistant|todos_logs`：按通道读写和清空会话（缺省 `assistant` 保持兼容）。
- `POST /api/cases/:caseId/chat`：新增可选 `channel` 与 `defaultAuthorId`；`todos_logs` 通道流结束后自动把本轮新挂起或命中的 `delete_case_todos_logs` / `delete_case_log` 审批单写入 `assistantMsg.metadata.pendingApprovals`。
- `PATCH /api/cases/:caseId/logs/:logId` & `DELETE /api/cases/:caseId/logs/:logId`：编辑/删除本案日志（跨案返回 403 `CASE_SCOPE_VIOLATION`；Agent 通道删除挂起审批）。
- `POST /api/cases/:caseId/deadlines/:deadlineId/to-log`：将本案待办（含共享总控节点）转为工作日志，默认同步办结原待办（可通过 `completeDeadline: false` 关闭）。
- `GET /api/cases/:caseId/todos-logs/snapshot`：返回本案画像、全部待办（含共享节点）与工作日志快照。
- `POST /api/cases/:caseId/todos-logs/batch`：原子批量执行本案待办与日志的非删除类操作（混入他案 ID 返回 403 `CASE_SCOPE_VIOLATION` 并整批回滚）。
- `POST /api/cases/:caseId/todos-logs/delete`：预检本案归属后发起删除（UI 直连直接执行；Agent/MCP 通道返回 409 `APPROVAL_REQUIRED` 并附 `approvalId` 与 `items` 清单）。

## 四、已实测项与未测项

### 已实测项
- **四包生产构建**：`pnpm build`（`@litigation/shared`、`@litigation/legal-mcp`、`@litigation/server`、`@litigation/web`）全部编译通过，生成前端产物 `index-BfTTJVoA.js` 与 `index-f9uJp9I3.css`。
- **全量自动化回归**：`pnpm test:all` 退出码 0：
  - 服务端：**499/499** 通过（含新增 `caseTodosLogsWorkspace.test.ts` 5 项全覆盖：转日志、日志改删与审批、批量原子事务与混入他案 403 回滚、双对话通道隔离与 `dsh` 沙箱约束、内联 `pendingApprovals` 挂载）；
  - Web 前端：**84/84** 通过；
  - Legal MCP：**4/4** 通过（覆盖新增 4 个工具的跨案锁死与 409 审批处理）；
  - Python 委托生成器：**120/120** 通过；执行计算：**1/1** 通过。
- **隔离 Chrome 真实浏览器端到端验收**：运行 `apps/server/scripts/test-todos-logs-workspace.mts`（临时空仓 + 非 3090 随机端口 + 两个隔离测试案件），通过以下全部真实浏览器交互：
  - 验证单案 3 页签（「办案 / 待办与日志 / 案件资料」）与历史 `deadlines` 跳转自动落到「待办与日志」；
  - 验证「待办与日志」顶层 AI 主控卡片与「仅限本案 · 禁止跨案」徽标可见，左右双栏并排同时可见；
  - 验证真实拖拽左栏待办卡片到右栏日志区，自动生成带「源自待办」标记的日志并自动办结原待办（同时标「已转日志」）；
  - 验证日志原地编辑与页面内二次确认删除；
  - 验证「办案」与「待办与日志」两个对话框发送指令后均在首帧立即渲染 `[data-ai-thinking="true"]` 思考动画（通过拦截延迟 SSE 确定性验证动画可见），随后渲染内联删除二次确认卡并点击「确认删除」真实落库删掉待办；
  - 验证案 A 接口传入案 B 待办 ID 返回 403 `CASE_SCOPE_VIOLATION`。

### 未测项与边界
- 本轮 Playwright 验收中的 AI 流式响应采用了浏览器网络拦截模拟延迟 SSE，真实联网千问 / `dsh` 多轮批量调用未在正式 3090 案卷上执行破坏性写操作。
- 共享总控节点（`shared-` 前缀）支持本地转日志，但批量修改/删除仍遵循总控自身权限边界，不在本地批量改删接口覆盖范围内。

## 五、遗留问题与下一步建议

1. 后续如需要进一步丰富「待办与日志」AI 主控的快捷模板（如按阶段批量生成诉讼时间表），可直接扩展 `CaseTodosLogsWorkspace.tsx` 中的 `QUICK_BATCH_PROMPTS` 与 MCP 工具参数。
2. 如需支持把合并后的多条日志由用户一键确认清理旧条目，当前已返回 `pendingDeleteLogIds`，模型会自动衔接 `request_delete_case_todos_or_logs` 弹出内联二次确认卡，实际使用中可观察真实 Qwen 模型对 `merge_logs` + `request_delete_case_todos_or_logs` 两步配合的稳定度。
