# v0.57 交接文档：微信助理实机打通 + 自然语言询问

日期 2026-12-01。基于 v0.56（提交 `69572ec`，标签 `v0.56`）。

## 背景与实机结果

1. **绑定成功**：用户关掉手机 VPN 后再扫码即连接成功。此前「继续连接 → 网络错误，请稍后再试」的**根因是手机 VPN/代理拦截了微信 liteapp 访问腾讯 iLink 服务的请求**，不是微信主动阻止、不是 harness 代码问题，也不是腾讯侧封禁第三方客户端。这与官方 [Issue #242](https://github.com/Tencent/openclaw-weixin/issues/242) 的复现环境排查项（代理 / WinHTTP / DNS / VPN）一致；该 issue 至今 Open、官方无答复。
2. **链路全通**：用户在微信里发文字，工作台收到、执行、并回微信。即「取码 → 扫码 → 确认绑定 → `getupdates` 长轮询收消息 → 指令处理 → `sendmessage` 回执」整条链路实机跑通。
3. **剩余问题**：用户发的是自然语言「能不能帮我看一下张谢欢案件今天发生了什么事？」，v0.55 只认 `/help`、`/今日` 等斜杠指令，因此回「未识别的指令」。

## 设计

- **自然语言直接可用**：从句子里定位案件（案件全名 / 案号 / 当事人名，取第一个常见分隔符前的中文片段），**唯一命中**才交给工作台现有 `runAgentTurn` 真正回答；命中多个回候选列表要求补充案号；无命中给友好提示并列最近案件。保持「不设默认案件」——绝不自动挑一个案件，避免远程消息落到别的案卷。
- **斜杠快捷指令保留**（精确、可离线回归）；未知斜杠改为明确提示「未识别的快捷指令「/xxx」…或直接把问题用自然语言说出来」，不再冷冰冰回「未识别的指令」。
- **可测试性**：`WechatCommandOptions` 增加 `runAgent` 与 `cases` 注入；默认 `defaultRunAgent` 用**延迟动态 import** 加载 `dshBridge`，离线测试不会拉起 dsh 内核。真实执行会落 `task_runs`（`done`/`failed`）并回带任务 ID 的摘要。
- **受理提示**：自然语言走 Agent 可能耗时 1–3 分钟，`handleIncoming` 先回一条「已收到，正在处理，稍后回你结果…」，避免微信端以为没反应。
- **重启状态修正**：已绑定时 `startWechatChannel()` 先置 `bound / 已绑定，正在连接消息服务`，不再短暂显示「未启用」。

## 文件与接口

| 文件 | 改动 |
| --- | --- |
| `apps/server/src/wechatChannel/commandAdapter.ts` | 新增 `findCaseInText`、`defaultRunAgent`、自然语言分支；`WechatCommandOptions` 支持注入；`HELP_LINES` 改为「直接说话即可」。 |
| `apps/server/src/wechatChannel/service.ts` | 自然语言先发受理提示；已绑定重启状态显示修正。 |
| `apps/server/src/tests/wechatChannel.test.ts` | 新增 3 项：未知斜杠提示、唯一案件命中交给 Agent、多命中要求补充案号（全部用注入，不碰真实台账与模型）。 |

`/api/wechat/*` 六个端点与数据结构均无变更；前端无需改动。

## 验证记录

- `npx pnpm build`：四包全量生产构建通过。
- `npx pnpm test`：服务端 **133/133**、Web **17/17** 全部通过（新增 3 项自然语言回归）。
- 正式 3090 重启后自检：`/api/wechat/status` 返回 `bound: true`、`boundAt` 与重启前一致（绑定关系保留，无需重新扫码），状态为 `已绑定，正在连接消息服务`。
- **实机已验证**：关 VPN 后扫码绑定成功；微信发文字能收到工作台回执（用户反馈）。

## 未测项

- 自然语言走**真实 dsh Agent** 的回答质量、耗时与失败降级尚未实机验证（需用户再发一句自然语言）。离线测试用注入 stub 覆盖了路由与案件定位，未调用真实模型。
- 归档确认、起草受理、顶栏状态点等仍按 v0.55 遗留优先级保留。

## 新发现的坑或约束

1. **手机 VPN / 代理是微信 ClawBot 绑定的头号排障项**：表现为 liteapp 页面能打开、点「继续连接」报「网络错误，请稍后再试」。先关 VPN、换网络再试，不要误判为代码或封禁。
2. 官方 [Issue #242](https://github.com/Tencent/openclaw-weixin/issues/242)（Android 扫码网络错误）与 [Issue #265](https://github.com/Tencent/openclaw-weixin/issues/265)（第三方独立客户端能否复用 iLink App Id）**均仍 Open、官方无答复**，iLink 通道的可用性由微信侧决定，不能假定长期稳定。
3. 微信侧的绑定关系是服务端侧的；本机凭据只存 `~/.litigation-harness/wechat-channel.json`。**重启工作台不丢绑定**，但解绑、换机器或删凭据后需要重新扫码。
4. 自然语言案件定位依赖当事人名片段，可能误匹配；多个候选一律要求用户补充案号，不做猜测。
5. 当前 `messageLoop` 串行 `await handleIncoming`，Agent 执行期间不拉新消息；`syncBuf` 已在处理消息**之前**落盘，因此不会重复执行同一批消息，但长任务期间新消息会在腾讯侧排队。

## 遗留待办与下一轮优先级建议

1. **用户实机复测**：在微信里直接再发一次「能不能帮我看一下张谢欢案件今天发生了什么事？」（不用重新扫码、不用刷新二维码）。预期先收到受理提示，再收到 Agent 的摘要回答。
2. 若回答超时或模型不可用，按卡片「最近错误」与 `/api/wechat/status` 的 `detail` 调整；`defaultRunAgent` 已有 `failed` 任务记录与友好降级文案。
3. **P1**：起草指令接 `runAgentTurn` 真正生成文书并落案卷；归档确认后走既有收件流程正式入卷；需登录的法院送达链接复用 `kinglexBrowser`；把自然语言长任务改为后台任务 + 按 taskId 补发结果，避免阻塞长轮询。
4. **P2**：顶栏 `status-dot` 复合状态、横幅 `initialSection` 直达、离线补执行开关、launchd 常驻、协议版本锁版本与 Releases 跟踪。
