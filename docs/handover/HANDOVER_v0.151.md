# HANDOVER v0.151 — 首页万能输入兼收件与右栏日程待办快捷操作

- 日期：2026-12-21
- 基线：v0.150（`a881238`）
- 合并提交：`e528fa9 v0.151 merge: 首页万能输入兼收件与日程待办快捷操作`
- 范围：模块 3 首页日志入口与模块 1 收件箱/未立项待办的前端编排（`DailyCaseLog`、`App.tsx`、`GlobalIntakeModal`），以及模块 2 首页右栏“日程与待办”操作（`TodayDashboard`、`DeadlineEditorModal`）与模块 1 未立项待办服务/路由。不改团队坚果云待办事件协议，不改 OCR/DSH/金助理，不自动推算法定期限。

## 1. 改动背景与思路

首页“记录工作日志”此前只能写工作日志，用户在收到法院短信或拿到一段需要识别的材料文字时，仍需手动打开收件箱再粘贴。右栏“日程与待办”此前主要是只读清单：案件节点已有完成/改期/软删除 API，却未在首页暴露；未立项待办只能完成，缺少延期、删除接口。

本轮采用“一个输入入口、确定性分流、复用既有链路”的做法：

- **不新造混合存储或大模型意图路由**：纯函数只识别明确的法院通知语气/法院送达链接，命中则走现有 `/api/intake/sms`；否则仍走原工作日志接口，避免“短信同时写日志”或普通工作记录被误送收件箱。
- **法院短信自动收件但不越过既有安全边界**：仍由 `GlobalIntakeModal` 调用现有短信处理链；无链接或下载失败保留短信原文暂存，只有唯一精确案号命中才按原规则自动归档，其余人工确认。交接和纯文本收件均不触发 OCR/视觉模型。
- **两类待办分别更新，不串接口**：案件节点复用 `completeDeadline`、`DeadlineEditorModal`（共享总控节点走本地覆盖）与 `deleteDeadline`；未立项待办补齐版本化延期/完成/取消（`cancelled` 墓碑）接口。所有删除先固定对象并二次确认，第一次点击不发请求。

## 2. 主要改动

### 2.1 首页万能输入与自动收件

- 新增 `apps/web/src/universalInput.ts`：
  - `classifyUniversalInput(value)` 确定性识别 `zxfw.court.gov.cn` 链接、带“法院短信：”标记的文本、法院签名 + 送达/文书/查收语义，以及“案号/法院来源 + 送达语义 + 请查收/下载”的通知语气；律师自己记录“今天收到法院短信…”“已完成电子送达”等仍归工作日志。
  - `routeUniversalInput(value, hasAuthor)` 将短信分流放在日志署名校验之前：未设置记录人也能收件；普通日志无署名时仍停止提交（`requires-author`）。
- `DailyCaseLog.tsx` 首页 Hero 改为“万能工作入口”：
  - 输入框统一接收工作日志、法院短信或材料原文；识别为法院短信时提示“已识别：法院短信 → 收件箱”，按钮变为“转入收件箱”，提交后清空输入并提示不会重复写日志。
  - 新增“作为材料收件”按钮，将任意普通文本交给 `App.tsx` 构造 TXT `File`，经现有 `initialFiles` 进入收件箱待分析队列，仍由用户点击“开始分析”；交接本身不调用 `/api/intake/analyze`。
- `App.tsx` 扩展现有 `intakePreset` 与 `openGlobalIntake`，支持 `initialSms: { requestId, text, autoProcess }`；普通文本只传 `initialFiles`。
- `GlobalIntakeModal.tsx`：
  - 支持 `initialSms`。先用 `preparedInitialSmsId` 确认原文已写入输入框，再等待 `busy`（含暂存恢复 `restoring`）结束，最后以 `processedInitialSmsRef` 保证同一次 `requestId` 只自动提交一次。
  - 自动流程沿用 `handleSmsIntake`，成功后清空短信草稿；失败保留原文供用户手动重试，并给出提示。
  - 修复隔离回归中发现的真实竞态：仅依赖 `restoring` 时，首次提交可能早于暂存恢复完成；现通过“原文已准备 + busy 门闩”确保恢复结束后才提交。

### 2.2 右栏“日程与待办”完成、延期、删除

- `TodayDashboard.tsx`：
  - 为未立项待办和案件节点分别增加小按钮“完成 / 延期 / 删除”，保留主信息区跳转案件/查看原件入口；整行由嵌套 `<button>` 改为同级操作容器，避免非法嵌套按钮和误跳转。
  - 案件节点：完成调用 `api.completeDeadline`；延期打开既有 `DeadlineEditorModal`（`focusDate` 聚焦日期）；删除固定 `{ kind, id, title, expectedUpdatedAt, shared }` 并在行内二次确认。共享总控节点编辑/删除由既有接口写本地覆盖，明确文案“仅从工作台隐藏，总控源文件未修改”。
  - 未立项待办：完成调用带版本参数的 `api.completeStandaloneTodo`；延期展开日期表单调用 `api.rescheduleStandaloneTodo`（只允许用户选择明确日期，不计算或推算法定期限）；删除二次确认后调用 `api.deleteStandaloneTodo`，明确提示“不删除收件箱原件，保留取消记录以免重复导入”。
  - 操作中通过 `mutatingId` + `mutationLock` ref 防重复提交；409/404 权威重读 `/api/dashboard` 并展示操作错误，不再把操作失败写进读取错误区；成功后统一重读看板并显示操作结果。
  - 传入 `onOpenUniversalIntake` 接到首页万能入口。
- `DeadlineEditorModal.tsx` 增加可选 `focusDate`，仅用于右栏“延期”时优先聚焦日期，不改变既有编辑行为。
- 未立项待办服务与接口（模块 1）：
  - `standaloneTodoService.ts` 增加 `nextVersion`、`currentForMutation`；`completeStandaloneTodo(id, expectedUpdatedAt)` 要求版本，已取消事项拒绝迟到完成；新增 `rescheduleStandaloneTodo`（校验日期、仅 pending、把原日期与新日期追加到备注、版本冲突 409）；新增 `cancelStandaloneTodo`（仅 pending，写 `cancelled` 墓碑并保留 `operationId`，重复导入仍返回原取消记录）。
  - `routes/intake.ts`：`POST /api/standalone-todos/:id/complete` 改为读取 JSON `expectedUpdatedAt`；新增 `PATCH /api/standalone-todos/:id` 与 `DELETE /api/standalone-todos/:id`。删除接入 `withAgentApproval`（工具 `delete_standalone_todo`），UI 直连带 `X-Litigation-Direct-User: 1`，Agent 通道返回 `APPROVAL_REQUIRED` 409。
  - `agentApprovalExecutors.ts` 注册真实删除执行器。
  - `apps/web/src/api/intake.ts` 同步请求契约；`api` 聚合导出保持不变。

## 3. 修改文件清单

### 服务端

- `apps/server/src/standaloneTodoService.ts`
- `apps/server/src/routes/intake.ts`
- `apps/server/src/agentApprovalExecutors.ts`
- `apps/server/src/tests/standaloneTodoService.test.ts`
- `apps/server/src/tests/dailyFlow.test.ts`
- `apps/server/scripts/test-universal-input-schedule.mts`（新增，隔离浏览器回归）

### 前端

- `apps/web/src/universalInput.ts`（新增）
- `apps/web/src/universalInput.test.ts`（新增）
- `apps/web/src/standaloneTodoApi.test.ts`（新增）
- `apps/web/src/App.tsx`
- `apps/web/src/api/intake.ts`
- `apps/web/src/components/DailyCaseLog.tsx`
- `apps/web/src/components/GlobalIntakeModal.tsx`
- `apps/web/src/components/TodayDashboard.tsx`
- `apps/web/src/components/DeadlineEditorModal.tsx`

### 发布记录

- `docs/handover/HANDOVER_v0.151.md`
- `docs/handover/README.md`
- `CHANGELOG.md`
- `README.md`
- `AGENTS.md`

## 4. 新增/变更接口

- `POST /api/standalone-todos/:id/complete`：请求体新增必填 `expectedUpdatedAt`；缺少返回 400，旧版本或状态不允许返回 409。响应仍为 `{ todo }`。
- `PATCH /api/standalone-todos/:id`：请求体 `{ eventDate: 'YYYY-MM-DD', expectedUpdatedAt }`；非法日期 400，非 pending 或版本冲突 409；响应 `{ todo }`，原日期追加至 `notes`。
- `DELETE /api/standalone-todos/:id`：请求体 `{ expectedUpdatedAt }`；将提醒置为 `cancelled` 墓碑，不物理删除记录也不删除 `sourceIntakeId` 对应的收件箱暂存/原件；Agent 通道需审批。响应 `{ todo }`。
- 前端 `api` 新增 `rescheduleStandaloneTodo`、`deleteStandaloneTodo`，`completeStandaloneTodo` 增加版本参数；其余既有接口不变。

## 5. 已实测项

### 构建与自动化测试

执行 `pnpm build`：四包构建通过（Web 产物 `assets/index-DaqugNSH.js`、`assets/index-AIvALxxQ.css`；既有 JSZip 静态/动态导入提示与 chunk 体积提示仍在，未导致失败）。

执行 `pnpm test:all`（连续两次）全部通过：

- Server：`679/679`
- Web：`249/249`
- Legal MCP：`4/4`
- Python：`140/140`
- 执行计算表：`1/1`
- 合计：`1073` 项通过，`0` 失败。

说明：本轮第一次聚合测试运行曾出现一次失败但因工具输出截断未保留具体用例；随后单独重跑 Server、Web、MCP、Vendor 均通过，并连续两次完整 `pnpm test:all` 全部通过。

### 新增/扩展测试

- `universalInput.test.ts`：法院短信、电子送达、法院送达链接、普通法院工作日志、案号记录、“收到法院短信”工作记录、普通网址；无署名时短信仍分流收件、普通日志要求署名。
- `standaloneTodoService.test.ts`：延期保留原日期、非法日期/时间、旧版本 409、取消墓碑、取消后禁止完成、同 `operationId` 重复导入不复活、完成要求最新版本。
- `dailyFlow.test.ts`：未立项待办 HTTP 延期/完成/删除，非法日期 400、旧版本 409、Agent 删除审批 409 与 UI 直连删除成功。
- `standaloneTodoApi.test.ts`：前端完成/延期/删除 URL 编码、请求方法、JSON 版本参数与直接用户头。
- 隔离浏览器脚本 `apps/server/scripts/test-universal-input-schedule.mts`（临时空 `CASE_STORAGE_ROOT`、随机端口、合成案件，外部短信接口用 route mock 替代，不访问真实法院链接/OCR）：
  - 法院短信在暂存恢复完成后只提交一次，不写日志，输入框清空；
  - 普通文本构造 TXT 只进入“已收集 1 份材料，待统一分析”，`/api/intake/analyze` 零调用；
  - 设置署名后普通日志仍走 `/api/case-logs/daily`；
  - 右栏案件节点与未立项待办的完成、延期、删除按钮实际更新服务端并刷新清单；
  - 删除第一次点击零请求、确认对象固定、成功后条目消失并重读看板；页面无 `pageerror`。

## 6. 未测项与边界

- 未调用真实法院送达平台链接做下载验收；隔离浏览器对 `/api/intake/sms` 使用 mock，短信下载/解析安全边界由既有 `smsIntake.test.ts` 覆盖。
- 未使用真实 DeepSeek/Qwen 模型对粘贴文本执行“开始分析”验收；普通文本入口只验证入待分析队列且不自动分析，实际解析复用既有 `/api/intake/analyze` 链路。
- 未在浏览器中用真实业务总控 `127.0.0.1:8788` 共享节点点击编辑/隐藏；共享节点编辑/删除接口边界由 `dailyFlow.test.ts` 覆盖，右栏复用同一 `DeadlineEditorModal`。
- 未在正式案卷数据上执行写入型验收；重启 3090 后仅核验健康接口与首页资源。
- 团队坚果云任务仍不在首页右栏展示，本轮未修改其事件协议、排期页或团队待办弹窗；未开启金助理，未调用 OCR，未提交任何 API Key。

## 7. 遗留问题与下一步建议

1. 可后续评估在万能输入中显式增加“创建待办/日程”模式，但需独立设计待办字段与权限确认，不建议把自由文本交给模型直接写库。
2. 右栏“近期/未来事项/未立项”各只展示前 5 条，完整管理与批量操作仍通过“查看详情/日程与团队排期”页；后续按反馈决定是否扩展。
3. 隔离浏览器脚本未纳入根 `test:all`，需单独在临时案卷目录运行；后续可作为发布前的可选门禁。
4. 可单独治理构建既有 JSZip/chunk 体积提示，不与本轮入口改造耦合。
