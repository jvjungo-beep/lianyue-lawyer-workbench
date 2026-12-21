# HANDOVER v0.150 — 对话线程、流式状态与消息归属一致性整改

- 日期：2026-12-21
- 基线：v0.149（`8c44071`）
- 合并提交：`62fc478 v0.150 merge: 统一对话线程与流式状态一致性`
- 范围：第一批 UI 逻辑整改，仅覆盖对话线程隔离、历史回读、流式生命周期、取消语义和用户主动归档消息归属；不扩展到建案、OCR、合同审查、模型设置、编辑器 dirty 或其他视觉问题。

## 1. 改动背景与思路

v0.149 复审确认，聊天状态同时受案件、线程、频道、异步请求和可见页签影响，但原有守卫主要覆盖案件与请求序号，存在以下风险：A/B 线程回读逆序覆盖、全局收件把全案消息并入当前线程、流式期间线程 CRUD 串话、重命名/清空/删除目标漂移、切页签后 streaming 残留、取消失败或任务已结束仍显示“已取消”、主动归档卡片丢失或写入其他案件线程。

本轮采用“线程身份 + 选择代际 + 最新读取序号 + 请求/controller 所有权”的统一守卫：所有消息按 `caseId + channel + threadId` 查询并权威替换；流式期间禁止冲突线程操作；旧请求和旧 `finally` 不得提交到新上下文；取消只呈现服务端真实结果；用户主动归档显式携带线程，自动系统审计仍归 `default`。

## 2. 主要改动

### 2.1 线程选择与权威消息回读

- 新增 `chatThreadSelection.ts`：规范化 `default`、按案件/频道/线程过滤消息、固定重命名目标、提供 `ThreadSelectionEpoch` 和 `MessageReadEpoch`。不匹配的选择返回 `epoch: -1`，避免旧回调被盖上最新代际。
- 新增 `chatThreadLifecycle.ts`：`ThreadMessageCoordinator` 统一选择代际与读取序号，只有仍有效的最后选择、最后读取可提交过滤后的消息。
- `App.tsx` 集中初始加载、上传、归档/撤销、流式完成、线程切换和全局收件回读；取消“全量查询后追加合并”，旧响应不得覆盖新线程。
- 活动线程 state/ref 原子同步；发送等待线程切换完成，并拒绝失效 selection，修复“B 回读途中立即发送却写入 A”的 render 间隙竞态。
- 缺省 `threadId` 在服务端规范化为 `default`，模型历史不再隐式聚合同案其他线程。

### 2.2 流式、CRUD 与页签生命周期

- 流式和线程 mutation 期间，历史入口、历史项、新建及菜单在按钮与 handler 双层禁用。
- 重命名开始即固定目标；清空/删除二次确认固定 `{ kind, threadId }`；失败保留草稿或确认上下文并展示错误，Escape 可退出重命名。
- 流式内容同时绑定原案件和原线程；`ChatWorkspace` 以 `caseId:activeThreadId` 隔离取消/错误卡片。
- 新增 `chatStreamLifecycle.ts`，切页签完整复位运行状态；controller 所有权阻止旧 `finally` 清理新任务。
- 待办、日志将数据刷新与 visible 生命周期拆开，避免普通刷新误 abort；初始元数据/消息失败提供持久错误与重试，不再伪装空历史。

### 2.3 真实取消语义

- 新增 `chatCancellation.ts`：无 taskId、网络失败和 `done/failed` 终态均不得伪报取消成功；取消结果只读取一次，失败不 abort 原流。
- 停止请求失败时保留原流并显示独立停止错误，可重试或到任务记录核对；终态后停止错误也不会被运行卡片隐藏。
- 主聊天、待办和日志在 await 前捕获 controller，迟到的旧停止请求不得 abort 新任务。

### 2.4 主动归档消息归属与服务端校验

- 单案上传 multipart 新增可选 `threadId`；归档 assignment 新增可选 `threadId`。
- 当前案件的主动上传/归档写入当前 assistant 线程；跨案和新建案件归 `default`；无用户线程上下文的自动系统审计继续归 `default`。
- 新增 `canUseChatThread(caseId, channel, threadId)`：`default` 可用于现有案件，非 default 必须存在于同案同频道线程表。
- 主聊天在插入用户消息前校验线程；上传在写文件前校验；归档在创建/写入前校验。非法、已删除或跨案线程返回明确错误，不能生成孤儿消息。

## 3. 修改文件清单

### 前端

- `apps/web/src/App.tsx`
- `apps/web/src/api/intake.ts`
- `apps/web/src/chatCancellation.ts`（新增）
- `apps/web/src/chatCancellation.test.ts`（新增）
- `apps/web/src/chatStreamLifecycle.ts`（新增）
- `apps/web/src/chatStreamLifecycle.test.ts`（新增）
- `apps/web/src/chatThreadLifecycle.ts`（新增）
- `apps/web/src/chatThreadLifecycle.test.ts`（新增）
- `apps/web/src/chatThreadSelection.ts`（新增）
- `apps/web/src/chatThreadSelection.test.ts`（新增）
- `apps/web/src/chatThreadBar.test.ts`（新增）
- `apps/web/src/components/CaseLogsView.tsx`
- `apps/web/src/components/CaseTodosView.tsx`
- `apps/web/src/components/ChatThreadBar.tsx`
- `apps/web/src/components/ChatWorkspace.tsx`
- `apps/web/src/components/GlobalIntakeModal.tsx`

### 服务端与浏览器回归

- `apps/server/src/db.ts`
- `apps/server/src/intakeEngine.ts`
- `apps/server/src/routes/intake.ts`
- `apps/server/src/routes/system.ts`
- `apps/server/src/tests/chatThreads.test.ts`
- `apps/server/scripts/test-chat-lifecycle.mts`（新增）

### 发布记录

- `docs/handover/HANDOVER_v0.150.md`
- `docs/handover/README.md`
- `CHANGELOG.md`
- `README.md`
- `AGENTS.md`

## 4. 新增/变更接口

- `POST /api/cases/:caseId/chat`：请求体可选 `threadId`，缺省为 `default`；非 default 必须属于当前案件和 channel，否则 `400`，且在写入用户消息前拒绝。
- 单案上传接口 multipart：新增可选 `threadId`；在写上传文件前校验，不合法返回 `400`。
- 归档 commit assignment：新增可选 `threadId`；现有案件校验同案 assistant 线程，新建案件只允许 `default`。单项失败保留在结果中，不写入错误线程。
- 上述变更向后兼容缺省 `default` 调用；未新增 OCR、DSH、金助理或外部服务接口。

## 5. 已实测项

### 合并后 main 全量验证

执行：`pnpm build && pnpm test:all`

- 四包构建通过；Web 产物为 `assets/index-DjcVeLt8.js`、`assets/index-Da5GesC8.css`。
- Server：`675/675`。
- Web：`245/245`。
- Legal MCP：`4/4`。
- Python：`140/140`。
- 执行计算表：`1/1`。
- 合计：`1065` 项通过，`0` 失败，`0` 跳过。
- 构建仍有既有 JSZip 静态/动态导入提示，执行计算仍有 Mono WASM content-type fallback 提示；均未导致失败，本轮未扩大处理。

### 隔离浏览器回归

`apps/server/scripts/test-chat-lifecycle.mts` 使用临时 `CASE_STORAGE_ROOT`、独立私有目录、合成案件和可控延迟 SSE，已通过以下场景：两线程真实消息、流式历史锁、取消失败/成功/done 终态、真实并发逆序、全局收件隔离、待办/日志切页签恢复、重命名切换取消，以及“B 延迟回读时立即发送”的请求体线程断言。

该脚本未接入根 `test:all`，需单独执行：

```bash
EXPECTED_CASE_ROOT=$(mktemp -d /tmp/chat-lifecycle-case-XXXXXX) \
  pnpm --filter @litigation/server exec tsx scripts/test-chat-lifecycle.mts
```

独立代码复审最终确认：此前 Critical 均已关闭，未发现新的 Critical/Important 缺陷。

## 6. 未测项与边界

- 隔离浏览器使用可控 SSE，不代表已对真实 DeepSeek/Qwen 长流式响应、真实模型取消时延做全矩阵验收；未调用或输出任何 API Key。
- 未在正式 375 案数据上执行写入型竞态测试；正式环境仅做健康与首页资源核验，浏览器写入测试全部使用临时案卷。
- 本轮未验证/修改建案向导、OCR、合同审查、模型设置、编辑器 dirty、移动端或其他视觉项；本项目仍仅支持桌面端。
- 金助理保持默认停用；未开启、未提交线上动作、未修改历史未决台账。

## 7. 遗留问题与下一步建议

1. 后续按原审查报告拆分独立整改包处理建案、OCR、模型设置、编辑器 dirty、合同审查和其余 UI 项，不与本批线程修复混写。
2. 可将隔离聊天生命周期脚本纳入可选 CI/发布门禁，但保留独立临时存储与浏览器依赖，避免污染快速单元测试。
3. 后续若开放“后台流式”或流式期间切换线程，需要另立设计和测试，不得直接移除本批的冲突操作锁。
4. 构建提示可单独治理，不与本轮一致性修复耦合。
