# v0.88 取消微信发送人强制绑定门禁

日期：2026-12-02，基线为 v0.87。用户在微信窗口收到“当前微信发送人尚未绑定团队成员，本次查询或操作已拒绝……”后明确要求：微信窗口不得再以绑定微信用户为由拒绝请求，取消全部此类限制。

## 一、根因与改动思路

v0.71 团队待办引入的 `from_user_id → personKey` 署名绑定，后来被扩大成了整个微信入口的访问门禁，共有三层：

1. `wechatChannel/service.ts` 在消息入口对除 `/help` 外的所有文本先核验绑定，未绑定就不进入 command；
2. `wechatChannel/commandAdapter.ts` 又对所有非 help 指令与自然语言重复核验，导致普通问答、查案件、下载和任务同样被拒绝；
3. `wechatChannel/teamTodoIntent.ts` 在创建团队待办时要求发送人必须解析为团队成员，未绑定不能创建。

本版全部取消这三处强制限制，并明确“绑定只是可选署名方式，不是使用条件”：

- 普通问答、今日概览、案件/节点/任务查询、链接下载、归档确认和起草受理均不再读取或核验发送人绑定；绑定服务异常也不会变成入口拒绝。
- 团队待办创建时按以下顺序确定记录人及默认负责人：
  1. 已有绑定仍指向当前可用成员时，沿用该成员；
  2. 未绑定、绑定失效或绑定查询失败时，沿用工作台已选择的“当前记录人”；
  3. 没有当前记录人时，使用独立的 `wechat_unbound` 身份，界面显示为“微信发送人”栏。
- `wechat_unbound` 只允许 `source: 'wechat'` 使用，不伪造工作日志目录成员；工作台创建仍必须选择真实记录人。团队待办目录本身不可写等真实业务错误仍如实返回，不伪报成功。
- 设置页保留可选“微信署名绑定”，明确不绑定不影响问答、查询、下载、任务或创建待办。

## 二、保留的业务边界

本次只取消“强制绑定微信发送人”限制，没有取消其他业务校验：

- 自然语言待办仍由模型输出结构化意图并校验；模型不可用时明确 slash 可降级。
- `/派活` 的负责人仍须在当前可用成员中唯一精确匹配；未知或同名成员不会猜目录、不会伪造成员。
- 待办正文、日期和案件快照校验，operationId 幂等、冲突检测、写后读回和不确定回执均保持不变。
- 文件归档确认、路径白名单、下载大小限制和真实存储错误保持不变。
- 不读取、改写或移动真实案卷，不调用真实模型、真实微信或外部网络作为本轮验收手段。

## 三、修改文件

| 文件 | 内容 |
| --- | --- |
| `apps/server/src/wechatChannel/service.ts` | 删除消息入口绑定核验及拒绝分支，所有文本正常进入 command |
| `apps/server/src/wechatChannel/commandAdapter.ts` | 删除 command 总门禁；帮助文案明确团队待办/派活无需绑定 |
| `apps/server/src/wechatChannel/teamTodoIntent.ts` | 删除绑定指导常量和 command 身份门禁；创建待办改为“可用绑定 → 当前记录人 → 微信发送人”回退 |
| `apps/server/src/teamTodoService.ts` | 仅允许微信来源使用独立未绑定身份；保留工作台真实成员校验 |
| `packages/shared/src/types.ts` | 新增 `WECHAT_UNBOUND_PERSON_KEY` 与 `WECHAT_UNBOUND_PERSON_NAME` 常量 |
| `apps/web/src/teamTodo.ts` | 未绑定待办栏显示“微信发送人”，不展示原始内部 key |
| `apps/web/src/components/TeamTodoSettings.tsx` | 绑定设置改为可选署名并说明回退规则 |
| `apps/server/src/tests/teamTodoIntent.test.ts` | 将旧拒绝测试改为未绑定问答、查询、下载、任务、service 入口和待办回退回归 |
| `apps/server/src/tests/teamTodo.test.ts` | 新增未绑定身份真实落盘、成员目录不可用、工作台边界及真实默认 gateway 贯通测试 |
| `apps/web/src/teamTodo.test.ts` | 新增“微信发送人”独立可读分栏测试 |
| `docs/handover/README.md` | 登记 v0.88 索引 |
| `CHANGELOG.md`、`README.md` | 新增 v0.88 发布记录与当前版本号 |

## 四、接口与数据结构

- 无新增或删除 HTTP API，无数据库迁移，无环境变量变化。
- 既有 `wechatBindings` 配置继续保留，但只用于可选署名，不再承担访问控制。
- 团队待办 `recordedBy` / `assignee` 可能出现共享常量值 `wechat_unbound`；该值不是目录成员，不会写入成员快照。
- `WechatIncomingDependencies.resolveWechatUser` 为兼容既有调用方暂时保留，但消息入口不再用它做访问控制。

## 五、已实测项

- 微信相关服务端定向回归：**66 项通过、0 失败**。
- 团队待办与默认服务定向回归：**43 项通过、0 失败**。
- 真实默认 `handleWechatCommand + teamTodoService` 贯通测试：无任何微信绑定时，`/团队待办` 成功写入隔离共享目录并读回，记录人和负责人均为 `wechat_unbound`。
- 未绑定发送人的普通问答、今日概览、案件查询、节点查询、任务查询、链接下载、起草受理均验证进入实际后续处理，不再调用身份核验。
- `npx pnpm test:all`：**575 项通过、0 失败**（服务端 386、Web 77、法律 MCP 3、Python 108、执行金额计算表 1）。
- `npx pnpm build`：shared、legal-mcp、server、web 四包构建通过；仅保留既有大 chunk 警告。
- `git diff --check` 通过；代码提交仅包含上述微信与团队待办文件，没有混入工作区其他并行案件改动。

## 六、未测项与使用提示

- 未向真实微信重发消息，未调用真实模型或外部下载；本轮以完整 mock 指令链和真实本地默认团队服务落盘验证为准。
- 正式 3090 服务未重启，远端未推送。需要在用户明确安排重启后，新代码才会进入实际微信长轮询进程。
- 已经成功回执过的历史拒绝消息受 `processedMessageKeys` 幂等保护，不会自动重新执行；重启后直接发送一条新消息即可验证，不应依赖重放旧消息。
- 工作区另有案件状态/清单并行改动，本版代码提交未包含这些文件；全量测试与构建是在当时完整工作区上通过。

## 七、本地提交

- `442a4ea v0.88 fix: 取消微信发送人强制绑定门禁`
- 本交接与发布记录另作 `v0.88 docs` 本地提交，并据此创建 annotated tag `v0.88`；未执行 `git push`。
