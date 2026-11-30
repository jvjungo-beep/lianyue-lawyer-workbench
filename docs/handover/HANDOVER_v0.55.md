# v0.55 交接文档：微信助理（微信 ClawBot / iLink 远程控制）

日期 2026-11-30。基于 v0.54（提交 `a377d95`）。

## 背景与设计

用户希望在微信客户端里「扫码添加一个助理」，远程控制本机工作台：一般用于远程询问信息、发送法院链接让 Agent 下载归档、或远程指令起草简单文件。参照物是 WorkBuddy / CodeBuddy 的「微信助理」功能。此前已完成纯方案论证（方案 A），本轮落地。

四项决策按用户拍板执行：

1. **仅工作台开着时可用**：不做 launchd 常驻、不加登录项；工作台关闭即离线。
2. **不设默认案件**：远程指令全部自包含，按案号/案件名关键词定位，避免误落到别的案卷。
3. **结果回传摘要 + 工作台内查看**：不做跨设备 HTTP 深链（`127.0.0.1:3090` 在手机微信里指向手机自己，打不开；改成局域网地址又要动 host 绑定与四处本地来源判定）。改为在「微信助理」卡片内列出最近 N 条远程结果，点开即为工作台内回执。
4. **用腾讯现成的通道与协议，先试再换**：微信侧用微信 ClawBot / iLink Bot API，本机只写出站长轮询适配层。

### 关键实现判断

- **微信侧零自建**：不写小程序、不接企业微信/公众号、不申请 AppID/Secret、不开公网 ingress。协议字段对齐 [Tencent/openclaw-weixin](https://github.com/Tencent/openclaw-weixin) 中文协议文档，本机用 Node 内置 `fetch` 实现四个端点（取码 / 查扫码状态 / `getupdates` 长轮询 / `sendmessage`），**零运行时依赖、不 vendor 第三方仓库**。
- **适配器内嵌 Fastify 进程**：`createApp()` 末尾 `startWechatChannel()`、`onClose` 里 `stopWechatChannel()`，照 `startIncrementalCaseScanner()` 的既有模式。长轮询是出站连接，不占端口、不受 `app.listen({host:'127.0.0.1'})` 限制；独立 async loop + `AbortSignal` + 指数退避，不 await 进请求链。
- **配置与凭证统一放本机私有文件 `~/.litigation-harness/wechat-channel.json`（0o600，原子写）**：这是对原方案「偏好进 settings、凭证进私有文件」的一处工程简化。理由：`updateRuntimeSettings()` 会把 settings JSON 写进 `caseStorageRoot` 和 `previousStorageRoot` **两个目录**（`config.ts:333-340`），而本机的 `caseStorageRoot` 实际是坚果云业务总控目录；把可刷新的 `bot_token` 放进去会随案卷同步、解绑还要删两处。改为单一私有文件后，少改 `RuntimeSettingsPublic`/patch 类型/persisted 白名单四处，解绑只清 `credentials`/`syncBuf`、保留 `config`。可用 `WECHAT_CHANNEL_DATA_ROOT` 覆盖。
- **二维码同源生成**：服务端加 `qrcode@1.5.4`，`GET /api/wechat/qrcode.png` 把 `qrcode` 值渲染成 PNG；二维码内容不出本机，前端 `<img>` 即可，不引前端依赖、不依赖 `qrcode_img_content` 是否为 URL。
- **扫码状态用短轮询不用 SSE**：`get_qrcode_status` 是 35s 长轮询，由服务端后台 `bindLoop` 承担；前端卡片只在可见时每 1.5s 查 `/api/wechat/status`（仿 `LocalScanModal.tsx:110-120` 的代际防护写法），刷新页面可恢复。现有手写 SSE 断线无恢复令牌，不适合扫码流程。
- **配置开关局部 PATCH 立即生效**：照 `LocalScanModal.tsx:473-484` / `toggleSkill`，不照抄 `SettingsModal` 整表提交（其 `allowCloud` 必须点「保存设置」才生效）。
- **指令白名单（P0 可跑通）**：`/help`、`/今日`、`/案件 <关键词>`、`/待办 <案号>`、`/任务`、`/归档 <链接>`、`/起草|/问 <内容>`；纯 URL 消息自动按归档处理。查询类直接读 `getDashboardData`/`listCases`/`listDeadlines`/`listTasks`；归档下载到本机暂存区并默认要求回复「确认」；起草经 `routeCaseCommand` 分流后落 `task_runs`（`waiting_approval`），真正生成留 P1。
- **P0 UI 落点**：设置弹窗 →「本机环境」分区内一张「微信助理」卡片（不新增 Tab/顶栏按钮/首页元素），菜单 hint 补「微信助理」。顶栏 `status-dot` 复合状态与黄色横幅直达列为 P1。

## 文件与接口

| 文件 | 改动 |
| --- | --- |
| `apps/server/src/wechatChannel/ilinkClient.ts` | 新增：零依赖 iLink 客户端，四个端点、请求头、`-14` 冷却字段解析、文本抽取。 |
| `apps/server/src/wechatChannel/store.ts` | 新增：私有状态读写（0o600、tmp+rename 原子写）、配置/凭证/游标/最近结果/待确认归档。 |
| `apps/server/src/wechatChannel/service.ts` | 新增：绑定状态机、`bindLoop`、`messageLoop`、退避自愈、指令受理与回执、最近结果。 |
| `apps/server/src/wechatChannel/commandAdapter.ts` | 新增：自包含指令白名单、链接下载（≤20MiB）、确认闸门、起草受理落 `task_runs`。 |
| `apps/server/src/index.ts` | 注册 6 个 `/api/wechat/*` 路由、`qrcode.png` 生成、`createApp()` 启停、`onClose` 停止。 |
| `apps/server/package.json` / `pnpm-lock.yaml` | 新增 `qrcode`、`@types/qrcode`。 |
| `packages/shared/src/types.ts` | 新增 `WechatChannelStateKind/Config/RecentResult/Status`。 |
| `apps/web/src/api.ts` | 新增 6 个 `wechat*` 方法。 |
| `apps/web/src/components/WechatAssistantCard.tsx` | 新增：开关、状态、扫码、验证码、解绑、测试、粒度/确认配置、最近结果列表。 |
| `apps/web/src/components/SettingsModal.tsx` | 「本机环境」挂载卡片；菜单 hint 补「微信助理」。 |
| `.env.example` | 新增 `WECHAT_CHANNEL_DATA_ROOT`（可选，禁止指向案卷目录）。 |
| `apps/server/src/tests/wechatChannel.test.ts` | 新增 7 项：协议请求头/字段、游标、发送、私有文件权限、状态机、白名单。 |
| `apps/server/src/tests/wechatRoutes.test.ts` | 新增 5 项：路由回归（含配置与凭证分开落盘、无码 404）。 |

### 新增接口

| 接口 | 作用 |
| --- | --- |
| `GET /api/wechat/status` | 状态、心跳、错误、二维码值/过期时间、前置条件、最近结果、配置 |
| `GET /api/wechat/qrcode.png` | 同源二维码 PNG；无待扫码时 404 |
| `POST /api/wechat/qrcode` | 取码并启动后台扫码轮询（含过期自动换码、验证码提交、重定向） |
| `POST /api/wechat/unbind` | 停循环、清凭证/游标、保留配置 |
| `PATCH /api/wechat/config` | `enabled` / `resultDetail` / `confirmArchive`，局部立即生效 |
| `POST /api/wechat/verify-code` | 提交微信要求的手输数字 |
| `POST /api/wechat/test` | 向最近一次会话发一条连通性测试 |

## 验证记录

- `npx pnpm build`：shared、legal-mcp、server、web 四包全量生产构建通过（仅既有大 chunk 警告）。
- `npx pnpm test`：服务端 **130/130**、Web **17/17** 全部通过；新增 12 项（7 协议/状态机 + 5 路由）。
- 隔离测试用本地 `http.createServer` 模拟 iLink，覆盖 `AuthorizationType`/`X-WECHAT-UIN`/`Bearer`、`get_updates_buf` 游标、`sendmessage` 的 `item_list` 结构、私有文件 0600、配置与解绑状态机、路由 404/提示。
- 正式 3090 重启（旧进程 PID 57054 → 新进程）后自检：`/api/health` 200、`/api/wechat/status` 返回 `enabled:false / state:disabled`、无二维码时 `/api/wechat/qrcode.png` 404；前端 bundle 已包含「微信助理」。
- `git diff --check` 通过（提交前执行）。

## 未测项

- **真机扫码绑定与微信收发**：需要手机微信 ≥ 8.0.70 且「我 → 设置 → 插件」中可见 ClawBot（灰度资格），本轮无此环境，未做。
- iLink 协议文档自述「不代表完整服务端契约」，真实响应字段、错误码、限流与 CDN 行为需按实机返回校准；`ilinkClient.ts` 已做宽容解析并集中在一处，便于按真实返回体调整。
- 未对真实案卷执行归档写入；链接下载只落本机暂存区（`~/.litigation-harness/wechat-inbox/`），确认后放入待归档区，不入案卷目录。

## 新发现的坑或约束

1. 本机 `.env` 不存在，`CASE_STORAGE_ROOT` 来自 settings JSON，实际指向坚果云业务总控目录；settings 会双写新旧两个 root，因此**微信凭据绝不能进 settings**。
2. `pnpm` 的 `node_modules` 与当前 `public-hoist-pattern` 不一致时 `pnpm add` 会报 `ERR_PNPM_PUBLIC_HOIST_PATTERN_DIFF`，需先 `npx pnpm install` 重建；该重建会重算部分 peer hash，lock 变化较大但构建与测试均通过。
3. 二维码扫码状态轮询本身是 35s 长轮询，不能放到前端请求里；前端短轮询只查本卡状态。
4. 手机微信点 `http://127.0.0.1:3090/...` 指向手机自身，跨设备深链不可用；工作台内最近结果列表是当前唯一正确的「深链」形态。
5. 官方协议的 `need_verifycode` / `scaned_but_redirect` / `-14` 冷却分支已在服务端处理，但均未经真机验证。

## 遗留待办与下一轮优先级建议

1. **P0 待用户实机验证**：扫码 → 绑定 → 微信发 `/help`、`/今日`、`/归档 <链接>`，按真实返回体校准 `ilinkClient.ts` 字段。
2. **P1 功能补全**：起草指令接 `runAgentTurn` 真正生成文书并落案卷；归档确认后走既有收件/投递流程正式入卷；需登录的法院送达链接复用 `kinglexBrowser` 托管会话（严守「写操作只在官方站点托管浏览器内」）。
3. **P1 UI**：复用 `TopBar.tsx:287` 的 `status-dot` 扩成复合状态（未绑定/离线转琥珀）、复用 `App.tsx:450-461` 横幅做一次性引导并支持 `initialSection` 直达「本机环境」。
4. **P2**：离线期间指令补执行开关（默认关闭，只提示「离线期间 N 条未处理」）、launchd 常驻选项、多微信号/多设备绑定、协议版本锁版本与 Releases 跟踪。

## 实机测试步骤（交给用户）

1. 手机微信升到 ≥ 8.0.70，确认「我 → 设置 → 插件」中可见 ClawBot。
2. 工作台保持运行（本轮已重启 3090）。
3. 顶栏齿轮 → 设置 →「本机环境」→「微信助理」卡片，勾选「启用微信助理」。
4. 点「扫码绑定」，卡片内出现二维码；手机微信「扫一扫」扫码并确认授权。
5. 卡片变为「已绑定 / 在线」后，在微信里给助理发 `/help`、`/今日`，或直接发一条 http(s) 链接测试归档确认闸门。
6. 若取码失败、扫码无响应或返回字段异常，把卡片里的「最近错误」与状态说明交回，按真实返回体调整 `ilinkClient.ts`（微信侧改动集中在这一个文件）。
