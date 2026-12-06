# v0.124 Agent 高危操作审批闸门（审批中心）

验收日期为 2026-12-06，基线为 v0.123。本轮落地《智能体与收件工作流改进 Spec》P1：借鉴法穿 SI Copilot 的「高危动作必须人工审批」模型，在**服务端工具面**实现审批闸门，不更换 dsh 运行时（法穿的审批权威同样在服务端而非 pi extension）。

## 一、设计决策（与 spec 的偏差说明）

1. **不依赖 dsh 运行时拦截**：`@deepseek-ai/dsh-sdk-client` 的 `DeepSeekHarnessOptions` 只有 launch/cwd/provider/model/maxTokens，没有执行前工具审批 hook。因此审批做在**我们自己的服务层**：高危操作批准前只建审批单、绝不执行；批准后由服务端按原参数执行并写回结果。
2. **只拦破坏性/对外动作，不给正常工作流添堵**：常规归档、生成文书、新建待办/案件、移动文件（唯一命名不覆盖）均为 medium 留痕不逐笔审批；微信法院文书 `confirmArchive` 是用户已在微信里明确确认过的动作，不重复审批。
3. **区分「律师手动操作」与「agent 自主操作」**：UI 的 `api.ts` 统一携带 `X-Litigation-Direct-User: 1`（人工直连，前端已有确认，直接执行）；MCP/微信主控/bash 等 agent 通道不携带该头，破坏性操作进入审批。
4. **tool_search 不做**：本产品工具面小（案内 MCP 8 个工具 + dsh 原生工具 + skill 自动发现），「先搜再调」由 skill 自动发现已覆盖，不照搬法穿 400+ 工具的检索机制。

## 二、核心实现

### 1. `agentApprovals.ts`（新增）
- **风险模式表**：high（delete/remove_/destroy/forget_/send_/submit_/upload_/file_/confirm_/approve_/rewrite_/apply_document_revisions/add_document_comments/create_folder_file/save_user_skill/execute_/trigger_/batch_/dismiss_）必须审批；critical（clear_all/reset_and_/delete_all/bulk_delete）硬拒绝；其余 medium 直接执行。`approve_` 入 high 的语义：**模型不得替人批准自己发起的工作流**。
- **指纹幂等**：`sha256(tool + sessionKey + 规范化 args)`，同一调用的重复发起映射到同一审批单（不重复建单）。
- **执行链路**：首次 high 调用 → 建 pending 单并抛 `AgentApprovalError(APPROVAL_REQUIRED)`（不执行）；`approveAgentApproval` 标记 approved 后经 executor registry 执行真实操作并写 `result_json`；已 approved 且已有结果的调用幂等返回结果，不重复执行。`rejectAgentApproval` 置 rejected，同指纹后续调用 403。pending 惰性过期（默认 24h，`AGENT_APPROVAL_PENDING_MINUTES` 可配）。
- **userDirect**：律师 UI 手动操作直接执行，不建单。
- 预留 `setAgentApprovalWechatNotifier`（本批未接入微信 TS 通道，微信主控经 bash 命中文案由 persona 引导告知用户）。

### 2. 接入的 5 个破坏性端点（index.ts）
- `DELETE /api/cases/:caseId`（delete_case：关运行时/监听→删登记→同步台账）
- `POST /api/cases/:caseId/dismiss`（dismiss_case：移出平台，只删登记与索引）
- `POST /api/case-audit/bulk-dismiss`（bulk_dismiss_cases：批量移出）
- `DELETE /api/documents/:docId`（delete_document）
- `DELETE /api/deadlines/:deadlineId`（delete_deadline，仅本地节点；shared- 节点走总控原权限不挂审批）

`agentApprovalExecutors.ts` 在 createApp 启动时统一注册真实执行器；`app.setErrorHandler` 把 `AgentApprovalError` 映射为 409（APPROVAL_REQUIRED，带 approvalId/risk）/403（REJECTED/CRITICAL），deadline 本地节点其余错误保留原状态码语义（含 `DEADLINE_NOT_FOUND`）。

### 3. 审批 API（仅 UI，不注册到任何 agent 工具面）
- `GET /api/agent-approvals?status=`：列表 + pendingCount
- `POST /api/agent-approvals/:id/approve`：批准并执行（幂等）
- `POST /api/agent-approvals/:id/reject`：拒绝

### 4. 前端
- TopBar 新增「审批」铃铛（pending 数徽标，20s 轮询）；`AgentApprovalCenter.tsx` 弹窗：待审批/已处理两页签，工具名、参数全文（JSON 美化）、风险级、来源、时间，批准并执行/拒绝；批准后展示执行结果或错误。
- `api.ts` 统一携带 `X-Litigation-Direct-User: 1`。

### 5. 微信主控 prompt 防线（dshBridge.buildWechatPatchYaml）
personaPrefix 增加：破坏性接口返回 APPROVAL_REQUIRED 时如实告知审批号与内容、请到工作台核对批准；**不得自行调用 approve/reject 替用户批准、不得绕过审批直接改写删除本地文件、不得盲目重复提交**。

## 三、修改文件

| 文件 | 内容 |
| --- | --- |
| `apps/server/src/agentApprovals.ts`（新增） | 风险模式表、指纹幂等、审批单生命周期、executor registry、wechat notifier 预留 |
| `apps/server/src/agentApprovalExecutors.ts`（新增） | 5 个破坏性操作真实执行器注册 |
| `apps/server/src/db.ts` | 新增 `agent_approvals` 表（fingerprint 唯一、状态/结果/错误/决定人） |
| `apps/server/src/index.ts` | 5 端点接闸门、审批 API、setErrorHandler |
| `apps/server/src/dshBridge.ts` | 微信主控 persona 审批防线 |
| `apps/server/src/tests/agentApprovals.test.ts`（新增） | 单测 + 路由集成 |
| `apps/server/src/tests/dailyFlow.test.ts` | 待办删除接口测试补 Direct-User 头（模拟 UI 手动删除） |
| `packages/shared/src/types.ts` | AgentApprovalItem 等类型 |
| `apps/web/src/api.ts` | Direct-User 头 + 审批 API client |
| `apps/web/src/components/AgentApprovalCenter.tsx`（新增） | 审批卡弹窗 |
| `apps/web/src/components/TopBar.tsx` | 审批铃铛入口 |

## 四、已验证

- 新增 3 项测试通过：批准前只建单不执行/批准后执行/全链路幂等；拒绝后 403；critical 硬拒绝；medium 与人工直连直接执行；路由集成（agent 通道 DELETE 案件 409→批准后删除→幂等，人工直连直接删除）。
- 四包构建通过（shared/server/web/legal-mcp）。
- Web 测试 **81/81** 通过。
- 全量服务端回归 **471/471**（初跑 470/471，「待办删除接口」因闸门先于版本校验拦截且 catch 丢失 `DEADLINE_NOT_FOUND` 字段而失败，已修正并复测通过）。
- 3090 上线：从 amended tag `v0.124`（提交 `374e260`，含测试类型修正）创建 worktree `/Users/jujun/Projects/harness-release-v0.124`，安装构建后替换 v0.119 进程；存储根配置无漂移，`GET /api/agent-approvals` 返回 pendingCount=0，首页资源与 v0.124 构建哈希一致（`index-CIVWvpyp.js`）。`harness-release-v0.119` 保留作回退。

## 五、边界与遗留（如实记录）

1. **"agent 不得自我批准"是弱约束**：微信主控 `sandbox-policy: danger-full-access` 下，agent 理论上可用 bash 伪造 Direct-User 头或直接调 approve 接口。本版以「approve 不注册到任何 agent 工具面 + persona 禁止 + 审批卡展示参数全文供人复核」缓释；要硬保证需收敛微信主控 sandbox（去 bash/限定 workspaceRoot），列为后续项。
2. **dsh 原生 write_file/bash 的文件写不经过 REST 闸门**：agent 直接用原生工具改写/删除本地文件不在本版拦截范围；高危业务 API 已覆盖，原生文件写的收敛依赖上一条 sandbox 治理。
3. shared- 待办节点（业务总控）不挂本审批，沿用总控权限。
4. 批准后结果在工作台审批中心可见；微信主控 bash 命中的操作，结果可由主控下次询问时查 `agent_approvals.result_json`，未做主动微信回执（notifier 接口已预留）。
5. P2（立案要件数据化）、P3（第二大脑）按 spec 后续迭代。
