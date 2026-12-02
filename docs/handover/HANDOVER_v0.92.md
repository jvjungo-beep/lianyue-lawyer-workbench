# v0.92 微信自然语言切换为 dsh 原生全权限主控

验收日期为 2026-12-02，基线为 v0.91。用户先指出微信架构过度依赖正则和脚本、没有充分利用 dsh，随后进一步明确：信任 dsh 与阿里千问本地模型，要求微信 dsh 拥有完整电脑工程权限，不要自研安全白名单或复杂工具系统，尽量简单。

## 一、最终架构

生产自然语言链路现为：

```text
微信 iLink 消息
→ handleWechatCommand
→ runWechatAgent
→ runWechatAgentTurn（发送人级 sessionId）
→ 原生 dsh 子进程 + 本地/内网模型路由
→ dsh 原生工具与 skill-filesystem
→ 最终文本进入既有微信回执与重放机制
```

- 不再依次执行团队候选正则、独立意图分类、URL 抢跑和 direct 全局问答。
- `/help`、`/今日`、`/案件`、`/待办`、`/任务`、`/归档`、`/团队待办`、`/派活`、`/起草` 等**明确快捷指令继续兼容**；它们不是自然语言总路由。
- 微信专用 direct 备用通道已移除。dsh 不支持或启动失败时如实报错，不再用另一套脚本冒充处理成功；现有单案办案 direct 能力不受影响。
- `AgentTurnResult` 保留 `finalText/toolTrace/engineUsed/modelLabel`，可选 `caseId/todoId/taskId` 只用于审计与测试穿透，不构成新的意图系统。

## 二、全权限与专用 skill

`buildWechatPatchYaml()` 明确配置：

- `sandbox-policy.mode = danger-full-access`；
- `workspaceRoot = process.cwd()`，微信子进程以 `/` 为工作目录；
- `skill-filesystem` 自动扫描项目 `skills/` 与既有 `runtimeConfig.localSkillDirs`（默认包括 `~/.claude/skills`、`~/.agents/skills`）；
- 本地/内网模型继续通过 `litigation-local` 路由和真实上下文窗口运行。

最终代码**不包含**自研工具白名单、`channel MCP`、工具 token、`dshToolGuard` 或自定义工具注册表。中间一度实现的窄工具层已按用户最新要求撤除，最终只保留原生 dsh 工具面。

`court-sms` 已确认出现在真实 dsh 的可用技能列表中，法院文书可继续由专用 skill 处理，不再需要 `commandAdapter` 替模型决定何时调用。

## 三、复用的 dsh 工程能力

`runWechatAgentTurn` 复用现有内核基础设施：

- 每发送人一个 `wechat-<sha256前24位>` 会话与运行时 key，彼此隔离；
- 内核池与每 key 串行锁；
- 本地/云端模型配置与隐私路由；
- 总超时、空闲超时、心跳、取消与关闭清理；
- `already exists → session/resume` 历史会话恢复；
- 工具调用轨迹和最终文本流式回执。

会话、patch 和运行状态继续写入 `caseStorageRoot/.dsh-runtime`，不读取或修改用户个人 `~/.dsh`；全电脑工作区授权不改变这一隔离要求。

## 四、保留的基础工程约束

本次不是通过继续堆规则来“完善架构”，仅保留传输与既有业务安全实现：

- iLink `processedMessageKeys`、批次游标、回执失败只补发；
- 当前发送人的确认/取消槽位；
- 明确的 slash 业务校验、文件魔数、路径白名单和真实写入回执；
- 微信凭据与私有配置不入库、不写案卷；
- 真实案卷目录绝不因微信主控改造而被系统自动移动；
- v0.91 的法院专用 PDF 与 HTML 拦截继续覆盖显式下载执行器。

这些不是自然语言意图门禁，后续不应再扩展成一套新的规则编排。

## 五、主要文件变更

| 文件 | 内容 |
| --- | --- |
| `apps/server/src/dshBridge.ts` | 新增 `buildWechatPatchYaml` 与 `runWechatAgentTurn`；复用本地路由、内核池、超时、取消和会话恢复 |
| `apps/server/src/wechatChannel/agentRuntime.ts` | 新增发送人 key、全权限提示和精简 `runWechatAgent` 入口 |
| `apps/server/src/wechatChannel/commandAdapter.ts` | 非 slash 自然语言统一进入 dsh；快捷指令保持兼容 |
| `apps/server/src/wechatChannel/agentTools.ts` | 按最终方案删除，不再维护自研工具系统 |
| `packages/legal-mcp/src/channel.ts`、`channel.test.ts` | 按最终方案删除，不改变既有单案 legal-mcp |
| `apps/server/src/index.ts`、`store.ts`、`teamTodoIntent.ts` | 中间工具层相关字段/端点已撤回，保留既有业务语义 |
| `apps/server/src/tests/wechatAgentRuntime.test.ts` | 发送人隔离、全电脑工作区、会话恢复、启动失败和 patch 回归 |
| `apps/server/scripts/test-wechat-dsh-native.mts` | 真实 dsh 子进程＋本地模拟模型＋原生 write 工具端到端验收 |
| `wechatChannel.test.ts`、`teamTodoIntent.test.ts`、`wechatFileDelivery.test.ts` | 保留原业务断言，注入 dsh 替身，不让内核启动差异掩盖业务问题 |

## 六、已实测项

- 微信业务契约：**54 项通过、0 失败**，覆盖自然问答、团队待办、法院 PDF、确认/取消、幂等和回执。
- dsh 生命周期与微信运行时：**25 项通过、0 失败**。
- `npx pnpm test:all`：**583 项通过、0 失败**（服务端 394、Web 77、法律 MCP 3、Python 108、执行金额计算表 1）。
- `npx pnpm build`：shared、legal-mcp、server、web 四包构建通过，仅有既有大 chunk 提示。
- 真实 dsh 子进程验收：
  - 本地模拟模型返回完整 OpenAI chunk；
  - `engineUsed=dsh`，最终文本 `NATIVE_DSH_OK`；
  - dsh 先调用原生 `write` 工具，在隔离目录生成 `NATIVE_TOOL_OK`，再返回最终答案；
  - 共 2 次模型请求，`nativeWrite=true`；
  - 会话显示 `workingDirectory=/`，`court-sms` 在可用技能列表中。

## 七、未测项与后续提示

- 未向真实微信重发消息，未调用真实阿里千问或真实法院链接；真实子进程验收使用本地模拟模型，不访问真实案卷。
- 正式 3090 未重启，远端未推送，未执行 Release。
- dsh 工具若在写出后、微信 processed record 保存前崩溃，重放是否安全取决于该工具自身幂等；不能仅凭传输去重宣称所有电脑操作都 exactly-once。
- 旧 slash 后台 OCR 回执仍有既有恢复边界；自然语言 dsh 的结果直接进入主回执，不另造一套后台规则。
- 后续上线后应分别用一句自然问答、一条法院短信和一个需要原生工具的小任务做实机确认，观察工具轨迹和真实结果，不只看回复文本。

## 八、本地提交

- `8cb42f3 v0.92 feat: 建立微信通道MCP与幂等工具层`（中间方案，最终已撤除）
- `54c11ca v0.92 feat: 微信自然语言切换为dsh原生全权限主控`
- `6efb572 v0.92 test: 修正微信dsh契约测试类型`
- `2da2462 v0.92 test: 增加微信dsh原生工具实写验收`
- 本交接与发布记录另作 `v0.92 docs` 本地提交，并据此创建 annotated tag `v0.92`；未执行 `git push`。
