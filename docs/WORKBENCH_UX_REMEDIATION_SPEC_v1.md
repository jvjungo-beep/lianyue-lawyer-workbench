# 连越专属律师工作台 · 办案体验与可靠性整改规格书

**Spec v1.0　｜　2026-12-29　｜　仅桌面端　｜　设计待实施、待独立验收**

| 项目 | 约定 |
| --- | --- |
| 基线 | v0.193，提交 `82adba1`，工作区分支 `jvjungo-beep/外观改造`。路径均相对于当前工作区 |
| 来源 | Codex 对 v0.193 的 27 项只读审查，原报告 `/tmp/codex-review-v0193.md`。保留原编号和严重度，与 12 月 26 日可用性改进 Spec 的编号独立 |
| 交接对象 | Kimi 3.1 Pro 按批实施，Antigravity 独立复核，ZCode 依据复核发现整改，协调者负责集成和发布 |
| 交付判断 | 本轮完整解决 **01–22**，另做 **27a 提醒边界文案**。23–26、27b 仅设计。各项初始状态均为待测，严禁用基线测试成绩代替新结果 |
| 证据边界 | 原审查采用隔离浏览器、虚构案件及模拟接口，结合前后端代码。浏览器证实断连，取消路径由源码确认。08 证实二次生成请求，未认定真实案卷重复落盘。26、27 按代码和可见入口界定，不推断用户实际损失 |

**使用顺序**　先读第 1–3 节确定边界与批次，按第 4 节建立共用契约，第 5–8 节逐项实现，第 9 节为后续设计，第 10 节执行门禁，第 11–13 节独立复核、整改和决策。每项的「Chrome」均指第 10 节的隔离环境。本文只规定未来实现及验收，不授权在真实工作台试操作。

## 1　背景、原则和范围

律师发出指令后去看另一个案件，回来应能找到原任务、未提交文字及最新结果。当天到底有没有庭期，必须能追溯到读过哪些来源。出现误办结、断线、文件列表刷新失败时，用户应能判断哪一步已经完成、哪一步仍能安全操作。

三类根因贯穿各模块。**工作不能连续**，组件卸载同时结束请求或丢弃唯一一份输入。**系统状态不可信**，界面用本地布尔值、空数组、一次连接的成败代替权威状态。**操作缺少善后机制**，同一事项多入口的后果不同，结果不明确时只能整单重做。

| 原则 | 用户可观察的通过条件 |
| --- | --- |
| ① 离开页面不能等于停止工作 | 接单后切换、刷新、重开均能查原任务。用户明确停止、引擎超时、服务中断分别显示 |
| ② 输入不能无故消失 | 已保留可反查，无法保留先拦住离开，任何迟到结果不覆盖新输入和其他主体 |
| ③ 正向操作有对应纠错操作 | 可撤回错误状态或核对原结果。删除逐项明确对象后再确认，绝不以重试代替核实 |
| ④ 准确表达系统知道什么 | 未读、读取中、为空、失败、部分可用、已过期可区分。所有成功提示有可回读证据 |
| ⑤ 返回时回到离开位置 | 本轮做到精确会话、任务、草稿与操作对象定位。完整搜索、排期和浏览器历史恢复见 23 |

### 1.1　约束与不做项

- 先完整读 [AGENTS.md](../AGENTS.md)、[工作纪律](AI_WORK_DISCIPLINE.md)、[模块契约](architecture/modules.md)、[交接索引](handover/README.md) 和 [v0.193 交接](handover/HANDOVER_v0.193.md)。以当前派工为准。**Kimi、Antigravity、ZCode 均不自行提交、打标签、合并、推送、发布、重启或访问 3090**。协调者最后统一处理。当前文档阶段仅创建本文件。
- 仅整改明确列出的工作流。保留三栏桌面、页签布局、现有功能与入口。无手机适配、整体换肤、新模型接入、替换协作协议、跨机同步草稿、真实推送、自动外发、自动执行审批或自动计算法定期限。正式归档和回收站本轮不新增写入口。
- v0.193 已修复首页与案内待办缺直接删除入口。保留 `useDeadlineItemActions`、六图标顺序 `log/complete/reschedule/more/edit/delete`、悬停和无障碍名称、`data-deadline-action`、编辑弹窗无删除、转日志确认与同源识别、内联改期、展开面板禁拖拽。不得重复实现第二套案件待办按钮。
- 严格区分本机单人库、团队日志、文件夹协作、共享总控节点和业务总控只读导入。保留 V2 接管及旧入口限制，合同审查始终归 `retainer`，临时项目不入正式案件。保留目录推荐和真实来源依据、当事人移除确认、刑事阅卷预检及 OCR 另行确认、客户版日志逐项预览确认。
- 贯彻 [N1–N8](architecture/modules.md)。`apps/server/src/nutstoreGuard.ts` 的 `assertSafeLocalSqliteRoot` 校验建库/迁移，SQLite 及旁文件、私有配置和凭据、进程锁、缓存与运行时均禁止入同步目录。团队只在本人目录追加不可变事件，原子发布并过滤噪音，冲突副本按操作号去重并提示，绝不覆盖或静默删除。共享数据只用可移植案件 ID、稳定成员 ID、相对路径和 NFC 归一，离线仅保留标明时间的只读缓存。新增草稿、回执、进度均不得写入案卷或团队目录。
- 保持 `dsh --profile sdk`、Cordis `- insert:`、子进程删除 `DEEPSEEK_BASE_URL`、私有 `.dsh-runtime` 与既有模型选择、思考档位、隐私拦截。保留 `MODEL_TASK_TIMEOUT_MS`、智能体总/空闲超时 30 分钟与 15 秒心跳默认值，不改各接口已有超时，不给前端长任务新增短时强杀。客户端轮询、连接退避、陈旧提示均不终止执行，不降级到另一模型重跑。
- 右栏仅原件预览和现有 DOCX/DOC/MD/TXT 轻编辑。登记 `previewOnly: true`，预览、登记、重解析不得调用 OCR/视觉模型或恢复索引文本入口。SuperDoc 保持 `telemetry: { enabled: false }`，不接外部编辑服务。PRO 4000 保持统一协议、不传模型/引擎/档位/OCR 模式字段，同 Key 并发 1、单 PDF 不超过 20 页和 20 MiB、逐页分片且经 `mineruQueue`。金助理继续停用，不接触凭据和历史台账。
- 所有删除，包括放弃唯一草稿、清空、移除、移至回收站、隐藏共享待办和批量删除，第一步展示具体对象、数量、影响和保留选项，第二步由本人明确确认才执行。切换主体、目标或版本即撤销确认。键盘回车、连击、重挂载、AI 请求都不能替代确认。高危工具必经 `agentApprovals`，禁止借用人工直连头。

### 1.2　路径与变更标记

为便于全文检索，表内和下文采用下列对应路径。`W/` = `apps/web/src/`，`C/` = `apps/web/src/components/`，`S/` = `apps/server/src/`，`T/` = `apps/server/src/tests/`，`B/` = `apps/server/scripts/`，`P/` = `packages/shared/src/`。路径中的「新增」包括拟建目录。未标新增的文件、现有路由和基线函数均在本工作树核过。下文所有拟加的字段、状态、表、错误码、交互和测试用例均属设计，不能据此报告功能已存在。

## 2　问题总表

「契约」说明最小改动，所有行均影响测试，具体改写和断言见对应编号。A–D 为本轮四批，E 为后续批次。严重度决定放行标准，依赖关系决定编码顺序。

| 编号 | 级别 | 一句话问题 | 原审查复现或后果 | 根因及基线位置 | 原则 | 批次 | Kimi | 契约 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 01 | P0 | AI 绑页面连接 | 办理中重进原案、点原任务、刷新或切待办日志会断流，服务端请求取消 | `W/App.tsx:367` 激活即 abort，`S/routes/system.ts:584` close 取消，`W/chatStreamLifecycle.ts` 复位 | ①④ | A | 是 | 流、任务、库、反向改测 |
| 02 | P0 | 出现虚假思考 | 识别期间离开重进，未发聊天却禁用新对话 | `W/App.tsx` 的 `handleCaseCommand` 旧请求提前返回且仅当前请求清理路由态 | ①②④ | A | 是 | 指令状态、卡片 |
| 03 | P0 | 切页签丢文档编辑 | 修改 TXT 未保存，切待办再回内容消失 | `W/App.tsx:289` 直接套布局，`C/PreviewPane.tsx` 卸载丢内存 | ②⑤ | B | 是 | 离开守卫、草稿 |
| 04 | P0 | 快捷指令跨案盖草稿 | 甲点事实时间轴，乙原文刷新也找不回 | `W/App.tsx` 的 `composerPrefill` 缺主体，`C/CaseCommandBar.tsx:179` 再次写入 | ②⑤ | B | 是 | 预填、存储 |
| 05 | P0 | 共享来源失败仍报空 | 首页警告，本周每天却显示没有安排 | `S/routes/casesAndDashboard.ts:773` 可返回带警告的 200，`C/TeamSchedulePage.tsx:222` 用有数据或加载中判断成功 | ④ | C | 是 | 来源及统计 |
| 06 | P0 | 未立项事项漏出日历 | 当天事项人员页有，周视图为空 | `W/scheduleProjection.ts` 只有两类输入，`C/TeamSchedulePage.tsx:249` 另取未立项 | ④⑤ | C | 是 | 投影、点击 |
| 07 | P0 | 删除审批对象难辨 | 审批只见编号和 JSON，无法核对案名、文件或节点 | `C/AgentApprovalCenter.tsx` 直接展示参数，`S/agentApprovals.ts` 缺目标快照与执行占用 | ③④ | D | 是 | 审批、库、旧入口 |
| 08 | P0 | 核实后重复生成 | 证据清单已生成，列表刷新失败后再次 POST | `W/App.tsx:1328` 合并结果与刷新，`C/CaseCommandBar.tsx:292` 仅查聊天后换号 | ③④ | D | 是 | 生成回执、库、反向改测 |
| 09 | P1 | 顶部无工作状态 | 回首页只有静态任务记录，无法知道在办案件数和任务数 | `C/TopBar.tsx:225` 只有跳转，`C/TaskCenter.tsx` 独占状态 | ①④ | A | 是 | 汇总、已读 |
| 10 | P1 | 新任务被判旧记录 | 待办和日志默认线程显示缺定位只读 | `C/CaseTodosView.tsx:151`、`C/CaseLogsView.tsx:243` 未传操作号，`S/workflowService.ts:499` 丢频道，默认线程未存 | ①⑤ | A | 是 | 精确定位 |
| 11 | P1 | 自动刷新静默失败 | 保留旧运行状态，手动刷新才报错 | `C/TaskCenter.tsx` 的 `load` 忽略增量错误，`S/workflowService.ts` 按毫秒过滤且先限量 | ④ | A | 是 | 同步与错误 |
| 12 | P1 | 进案总开最新会话 | 上次在看历史线程，要重新找 | `W/App.tsx:441` 优先首条，`C/CaseLogsView.tsx` 也缺长期选中记录 | ⑤ | A | 是 | 偏好、选择 |
| 13 | P1 | 待办及日志 AI 输入清空 | 未发送长指令，切页签再回丢失 | `C/CaseTodosView.tsx`、`C/CaseLogsView.tsx` 输入只存在组件，切换重置 | ② | B | 是 | 草稿、发送回执 |
| 14 | P1 | 未立项仅前五条能操作 | 七条中第六七条在详情无法完成、延期、删除 | `C/TodayDashboard.tsx:411` 截断，`C/TeamSchedulePage.tsx` 缺共用操作 | ③⑤ | C | 是 | 复用既有写接口 |
| 15 | P1 | 办结入口结果不同 | 更多中写备注与下一节点，上方对勾丢两项 | `C/DeadlineItemActions.tsx` 的 `complete(false)` 跳过草稿 | ②③ | C | 是 | 统一提交和回执 |
| 16 | P1 | 下一节点被忽略 | 只填标题，原事项已办结，下一项未建 | `C/DeadlineItemActions.tsx` 只按日期构造 `next`，共享分支未统一校验 | ②④ | C | 是 | 校验、事务 |
| 17 | P1 | 普通节点缺恢复 | 误办结或取消后找不到恢复按钮 | `C/DeadlinesPanel.tsx` 缺取消筛选，`C/DeadlineItemActions.tsx` 缺恢复，后端已有 pending | ③ | C | 是 | 复用状态 PATCH |
| 18 | P1 | 共享改期规则矛盾 | 改期置灰，编辑却能改本地日期 | `C/DeadlineEditorModal.tsx` 无条件提交日期，`S/sharedLedger.ts:72` 允许本地覆盖 | ③④ | C | 是 | 收紧日期写、兼容旧值 |
| 19 | P1 | 建案向导关闭丢输入 | 名称、案由等重开全空 | `C/CaseIntakeWizard.tsx` 打开执行 `initialForm()`，建案操作号仅在 ref | ②③ | B | 是 | 草稿、建案回查 |
| 20 | P1 | 案情保存失败保护短暂 | 显示可重试，切案再回未保存内容消失 | `C/CaseInfoPanel.tsx` 换案重置脏字段，`S/routes/casesAndDashboard.ts:321` 未比对所见版本 | ②④ | B | 是 | 草稿、条件写 |
| 21 | P1 | 消息异常阻塞整案 | 模拟消息失败，文件、待办、日志都进不去 | `W/App.tsx:419–457` 等消息成功才挂案件，`C/CaseTodosView.tsx` 元数据捆绑 | ①④ | A | 是 | 拆读、保留消息契约 |
| 22 | P1 | 收件箱待补办静默失败 | 查询失败看不到待处理入口 | `C/GlobalIntakeModal.tsx:347–349` 吞错且只在数组非空时渲染 | ③④ | D | 是 | 回执读取状态 |
| 23 | P2 | 返回丢位置 | 搜索、周视图进案，返回到空白首页 | `C/CaseCardGrid.tsx`、`C/TodayDashboard.tsx`、`C/TeamSchedulePage.tsx` 局部状态随视图卸载 | ⑤ | E | 否 | 历史和恢复 |
| 24 | P2 | 七类任务入口分散 | 查本人、他人、AI、审批需逐个打开 | `C/TopBar.tsx`、`C/TeamTodoPanel.tsx`、`C/FolderCollabPanel.tsx` 等各自筛选 | ①④⑤ | E | 否 | 分源只读聚合 |
| 25 | P2 | 正式归档难找回 | 虚构归档案首页与快切都搜不到 | `W/mainCaseList.ts` 主列表明确排除，`C/CaseCardGrid.tsx:51` 无独立库 | ③⑤ | E | 否 | 独立库、复用重开 |
| 26 | P2 | 回收站缺恢复入口 | 提示可恢复，工作台内未找到浏览与恢复 | `S/caseManager.ts:629` 移至隐藏目录后删登记，`W/api/system.ts` 缺恢复请求 | ③ | E | 否 | 清单、恢复、防覆盖 |
| 27 | P2 | 提前天数易被当作推送 | 设置并看到天数，未核实到按天主动通知链路 | `S/workflowService.ts:147` 保存参数，`C/DeadlineEditorModal.tsx`、`C/DeadlinesPanel.tsx` 录入展示 | ④ | C/E | 仅 27a | 文案回归，提醒机制后置 |

## 3　批次、依赖与放行条件

优先打通 A、B 两批，逐批保留可复现实验。C、D 仍是本轮必做。P0 未全部关闭前，不将任一批单独宣称为可生产交付。已知危险入口先加限制，例如 08 未实现权威核实前只给「核实结果」，07 看不清对象时禁止批准，05 来源不全时先撤掉断言为空的文案。

| 顺序 | 实施内容与原因 | 进入下一批前必须出示的证据 | 必保能力 |
| --- | --- | --- | --- |
| 准备 | 比对工作树、隔离夹具、定位旧断言。先让新增失败用例在基线复现，再改实现 | 逐项基线现象、预期失败断言，临时根和端口校验。先定 4.1 的类型、操作号与草稿身份 | 不碰真实配置、数据和其他分支 |
| A | 01 → 10 → 02 → 21 → 12 → 09 → 11。先把任务和窗口拆开，再恢复会话和可信状态。02 先落最小冻结卡，08 再接非聊天回执 | 任务/取消/线程/指令/加载测试，Chrome 切案、刷新、原任务、后台完成、超时、停止、三入口恢复与两次轮询失败。启动第 10 节十分钟实测 | 同线程隔离、模型和超时、审批、失败不回退、删除/清空确认、原对话可导出 |
| B | 03 → 04 → 13 → 19 → 20。先有统一离开守卫和本机草稿，再接各业务表单 | 草稿版本、双窗冲突、编辑 API、建案与档案条件写测试，Chrome 四类文件、快捷预填、换人、刷新、关向导与失败离案 | 原件备份与版本检查、外部修改提示、日志独立草稿、当事人二次确认，不自动生成或线上立案 |
| C | 05 → 06 → 14 → 16 → 15 → 17 → 18 → 27a。先统一读口径，先校验下一节点再合并办结 | 投影/日期/读失败/待办事务及权限测试，Chrome 四视图 ID 对账、七条未立项、双入口、共享旧值和直接请求。27a 只改说明，无通知权限或调度依赖 | 六图标、转日志、拖拽、保全字段、业务总控边界、团队冲突/离线锁写 |
| D | 07 → 08 → 22。复用 A 的操作上下文和 B 的冻结版本，区分核对与重做 | 审批并发、操作回查、文件发布故障点、归档逐步补办测试，Chrome 跨入口确认与断回包，核对实际生成文件、行数、正文 | 不旁路审批，不自动批准，成功步骤不重做，原件不受损 |
| 最终 | A–D 交叉验证后再交独立复审 | `pnpm build`、`pnpm test:all`、隔离 Chrome 全链路均有实测记录，逐项状态及未测项齐备 | 所有 P0/P1 通过，27a 文案真实，P2 未擅自扩张 |
| E | 23 → 24/25 → 26，27b 另行决策。导航先行，回收站依赖写前清单与文件安全验证 | 第 9 节各自立项、合成样机、权限和恢复试验另行通过 | 不改变本轮验收口径 |

## 4　跨模块共用契约

### 4.1　模块、主键和存储

1. Layer 0 管会话、任务执行、审批、文档基础与私有恢复数据。模块 1 管未立项/收件箱，2 管案件、案情、命令分流、看板与节点，3 管团队任务和日志，5 管本地建案向导，6 管证据清单，8 管归档与知识沉淀。25 复用当前挂在模块 2 的正式归档接口，不另建归档写入口。4、7 只回归既有入口。存量 Service 不移动。新增后端服务分别落到 `S/modules/system/`（新增）、`S/modules/caseManagement/`、`S/modules/caseAnalysis/` 等所属目录，HTTP 只在所属 `S/routes/` 注册。`S/index.ts` 不新增业务路由，`W/App.tsx` 只负责挂载、传参、共享守卫和视图切换。请求分别在 `W/api/system.ts`、`W/api/casesAndDashboard.ts`、`W/api/intake.ts`、`W/api/teamCollab.ts`、`W/api/caseAnalysis.ts` 实现，经 `W/api.ts` 聚合。`P/types.ts` 只增可选字段与新类型。
2. 显示定位用 `{caseId,channel,threadId,originTab,taskId}`。`assistant` 对应办案，`todos_logs` 对应待办、日志。默认线程统一传字面值 `default`，业务页签单独记。执行去重用 `operationId`，实体并发用所见版本，前端迟到响应另带 `activationEpoch + selectionEpoch + requestSeq`。三者不能互相替代。服务端绑定案、可见范围、动作类型和规范化请求摘要，不接受客户端声明的所有者作为授权。
3. 用户首次提交时冻结原文、案、线程、入口、引用 ID 和次序、引用版本、选项、草稿版本，生成一次 `operationId`。冻结成功才允许清理相同输入。按域查询任务、证据、建案、日志或归档回执。`committed` 要求回执和目标一致。`running` 只继续观察。`unknown`、网络失败、过期、404、仅有空查询结果均不能自动重发。`not_applied` 必须有服务端确证，用户点「按原请求重试」仅复用原号原载荷。改文字或材料属于新意图，另起新号，先提示原任务状态及重复风险。批量结果逐项展示成功、未执行、待核实及可用动作，禁止整批重跑。
4. 新增 HTTP 默认同源，私有端点验证 `S/workbenchSession.ts` 的 `verifyWorkbenchSessionRequest`，同步 `S/localApiGuard.ts`、`W/api/client.ts` 和流式 fetch 的受保护路径，带 HttpOnly 会话 Cookie 和仅存内存的 CSRF 头，沿用工作台请求标识。无会话返回 403 `WORKBENCH_SESSION_REQUIRED`，不回退到静态头。令牌过期刷新只重查状态。400 参数非法，403 权限不足，404 对象不可用，409 版本/意图冲突，503 暂时不可用。新增错误响应 `{code,error,operationId?,currentVersion?,retryable?}`，只向有权主体返回必要字段，不回显路径、密钥或其他主体信息。保留旧接口特定错误码及 401、426 等语义。
5. **身份限度**。`W/workAuthor.ts` 在本机保存的署名可切换，`S/workbenchSession.ts` 证明桌面会话，两者均不证明某位团队成员身份。新增 `S/modules/system/privateScope.ts`、`W/privateScope.ts`，从已校验服务端上下文派生私有分区。单人桌面以独立 OS 用户、本机工作区及桌面会话为信任边界，署名只做分区内二次隔离。具备有效绑定的个人空间还要校验其工作区、档案和成员授权，不能用姓名代替。仅有临时会话时使用服务端生成的会话级分区，同会话刷新可恢复，换会话不自动接管，界面说明有效范围。无法证明主体时只留内存并警示，不用共享 `unattributed` 兜底。切换署名、根、档案或撤权先使旧读写失效，清空可见内容和计数后再取新分区。不同人员共用 OS 账号和同一解锁会话的强隔离仍需独立认证，见第 13 节。
6. **迁移**。仅在 `S/db.ts` 文件末尾追加导出的 `ensureWorkbenchUxSchema`（新增），由 `S/index.ts` 的 `createApp` 在 `getDb()` 之后、`reconcileInterruptedTaskRuns` 之前做启动初始化，此处不得新增业务路由。测试切换临时库后重新初始化，独立服务测试显式初始化。不得改动文件中段既有 DDL。先读结构，已齐全直接返回。存量库缺结构，暂停新写并等待既有刷新完成后用 `S/dbMigrations.ts` 的 `createConsistentSqliteBackup` 做 `VACUUM INTO` 私有备份，核验可读且不覆盖旧备份，失败即停。只执行 `CREATE TABLE IF NOT EXISTS`，索引同样幂等，若确需补字段仅在检查缺列后追加可空列。本设计优先新侧表，空库、升级、重复启动均测试。备份完成后用一次短事务建齐侧表与索引，失败整批回滚。应用回退保留表和历史，不回写旧含义，不整库覆盖。

| 新增本机侧表 | 主键、字段及约束 | 使用者 |
| --- | --- | --- |
| `ux_task_context` | `task_id` 主键，对应 `task_runs.id`，`case_id,channel,thread_id,origin_tab,request_hash,user_message_id,assistant_message_id?,phase,progress_text?,progress_at?,revision,terminal_code?,artifact_ids_json?`。任务号及操作号沿用原表与既有唯一索引 | 01、09–11。仅存短状态和真实引用，不落全部流式片段 |
| `ux_task_reads`、`ux_task_approvals` | 前者主键 `(scope_id,task_id)`，存 `seen_revision,seen_at`。后者主键 `(task_id,approval_id)`，仅服务端可核实关联写入 | 09、10、07 |
| `ux_private_drafts` | 主键 `(scope_id,draft_id)`，`kind,subject_key,editor_id,version,base_version?,payload_json,state,operation_id?,updated_at`，按主体、种类、业务键索引。保留草稿及冻结卡两种独立记录 | 02、03、04、13、15、19、20。仅本机私有库 |
| `ux_approval_targets` | `approval_id` 主键，`snapshot_json,target_digest,execution_state,claim_id?,claimed_at?,completed_at?,error_code?`。原指纹及原审批表继续有效 | 07 |
| `ux_evidence_operations` | `operation_id` 主键，`case_id,request_hash,source_snapshot_json,state,attempt,document_id?,rel_path?,sha256?,size_bytes?,receipt_json?,updated_at,error_code?`。锁定原件版本及目标，禁止同号换目标 | 08 |
| `ux_deadline_completions` | `operation_id` 主键，`deadline_id,case_id,expected_version,request_hash,state,next_id?,receipt_json?,updated_at`。本地与办结共事务。共享只作本机核实记录 | 15、16 |

表中 ? 表示可空。任务上下文、审批目标、清单操作和办结操作表另加可空 `scope_id`，保存服务端派生的可见范围标识，不保存实际 Cookie、会话 ID 或 CSRF。无绑定的历史记录沿用已授权的案件级访问，不自动成为任何人的私有草稿。查询、停止、重放和读取成果都要重新核对当前授权。不能把受限任务的标题、计数或结果通过旧 `GET /api/tasks`、按号查询或看板的 `recentTasks` 旁路返回。

新增表不复制文件正文到任务摘要，不套用删除级联破坏既有审计。私有草稿及回执不进入生成的 JSON/MD 台账、同步、诊断日志、客户导出、浏览器 URL 或模型上下文。在首次启用前用 `T/dbPreMigrationBackup.test.ts` 和新增 `T/workbenchUxSchema.test.ts` 覆盖备份失败零变更、旧空字段、幂等、离线、目录保护及二次启动。未实现的批次不写空业务记录。

### 4.2　后台任务和读状态

- 任务运行以 `task_runs` 为准，执行控制沿用 `S/agentRunRegistry.ts`，工具引擎沿用 `S/dshBridge.ts`。一个任务只注册一次。`queued/running → done | failed | cancelled`，`cancelling` 用执行阶段表示，未得到终态前显示「停止请求已发送」。已落结果不可被迟到停止、读失败或另一请求改写。新聊天沿用 `task_runs.status=running`，等待同案引擎锁用 `phase=queued` 表示。启动时沿用 `reconcileInterruptedTaskRuns` 对无活动执行者的旧运行行收口为中断，新增侧表同步并保留原因。若扩展持久化 queued，须一并覆盖该状态的启动核对。进程退出后不自动重放可能有副作用的工具。
- **分开记录**执行态、连接态、待确认和已读。连接可为连接中、在线、重连中、离线、状态过期。仅展示带时间的上次结果。审批只按真实审批记录计，不因生成文本就判已执行。执行结束但有待审批时显示「答复已生成，操作待确认」。旧 `waiting_approval` 继续支持。完成未查看以结果真正显示后写入的版本为准。
- 共用读取模型（新增 `W/readState.ts`、`W/readState.test.ts`）含 `scopeKey,requestSeq,phase,data?,lastSuccessAt?,error?,missingSources?`。`idle/loading/ready/partial/stale/error/forbidden/not_configured` 分别表示尚未读取、正在读取、已读、仅部分可用、旧快照、失败、无权限、已确认未配置。只有全部适用来源 `ready` 且集合为空才能报空。未配置来源须标明不计入。上次成功数据仅同一授权范围可复用，403/身份变化立即遮蔽。开始刷新不清失败，成功才解除。操作错误与读取错误分栏。请求失败、乱序、超时或返回非法结构不得覆盖较新的成功值。
- 页内更新用 `role="status"`，失败给 `role="alert"` 与具体「重试读取」按钮。读失败只重试读。写超时保留冻结请求、查询入口和同版本输入，阻断重复提交。切案、组件卸载只解绑订阅。定时器有且仅有一个所属者，卸载后停止，恢复前台即时核对。

### 4.3　草稿保护和恢复

**本轮共用层**　新增 `S/modules/system/privateDrafts.ts`、`W/privateDrafts.ts`、`W/useProtectedDraft.ts`、`W/leaveGuard.ts`。A 先做命令冻结与离开前保留，B 接入表单和编辑器，C 复用节点草稿。业务键使用结构化编码，所有读写同时校验主体和业务对象。

| 载荷 | 业务键及存放处 | 恢复与限制 |
| --- | --- | --- |
| 最近会话、布局 | 本机 `localStorage` 只存版本、非敏感分区标识、案 ID、频道、入口和线程 ID。不可用则内存 | 12 的选择策略，不存原文、案名、检索词、令牌或路径 |
| 主指令、待办/日志 AI、失败卡 | 私有草稿表，`caseId + channel + originTab + threadId + kind`，冻结卡另有 `operationId` | 同案同线程的两个入口仍分开草稿。外部 File、对象 URL、绝对路径、文件字节不序列化，重开提示重新选择并校验材料 |
| 建案、案件资料、节点 | 私有草稿表，`wizardId + mode`、`caseId + profile`、`caseId + deadlineId + formKind`。未立项用 `standalone + id`，新建表单单独实例 | 冻结所见版本、合法字段和值，身份/版本不明先对比。绝不恢复授权、已勾选删除或线上操作 |
| 文本编辑及格式微调 | TXT/MD 和支持正文编辑的文档按 `caseId + docId + mode + sourceSha` 存私有文本草稿。SuperDoc 活实例和二进制只留内存 | 正文按原 SHA 对比恢复，SuperDoc 不承诺崩溃恢复，离开必须保存或明确放弃。原件只由既有保存接口改写 |
| 办案日志、每日日志、转日志 | `C/CaseLogPanel.tsx`、`C/DailyCaseLog.tsx`、`C/PersonalLogV2Panel.tsx` 保留模块 3 的 `/api/team-collab/drafts` 和 `/api/team-collab/v2/drafts` 各自协议。`W/toLogFlow.ts` 保留主体、来源节点和操作号 | 已有草稿、未决记录和版本核验继续生效。`C/ToLogConfirmDialog.tsx` 未提交输入接离开守卫，待办表单用私有层。不得将日志正文再复制一份到通用表或把 AI 指令混入日志 |

**新增 Layer 0 草稿接口**，由 `S/routes/system.ts`、`W/api/system.ts` 承接，以下 `scope` 由服务端确定。参数中的业务 ID 校验范围，不将正文放进查询串。

| 方法及路径 | 请求与响应 |
| --- | --- |
| `GET /api/workbench/drafts?kind=…&subjectKey=…`、`GET /api/workbench/drafts/:draftId` | 列表返回 `{items:[{draftId,kind,subjectKey,version,updatedAt,state,editorId}]}`，选定后按 ID 读 `{draft}`，含 `baseVersion,payload,operationId?`。新建向导可按 kind 列同主体未完成项 |
| `PUT /api/workbench/drafts/:draftId` | `{kind,subjectKey,editorId,expectedVersion,baseVersion?,payload,state,operationId?}`，首次版本 0，响应 `{draft}` 含服务端递增版本。固定业务键，冲突 409 `DRAFT_CONFLICT`，非法字段 400，过大 413。仅允许编辑中与待核实载荷，提交及放弃必须走 settle。同一编辑器、版本和完全相同载荷的重放返回原回执 |
| `POST /api/workbench/drafts/:draftId/settle` | `{expectedVersion,action,operationId?,confirmed?,subjectKey}` → `{draftId,state,version}`。`submitted` 由服务端校验对应版本和业务回执，未能核实时仅标待核实，不删除新输入。`discarded` 需展示对象后二次确认并携 `confirmed:true`，无确认 409 `CONFIRMATION_REQUIRED`。未决回执不能通过放弃草稿删除 |

每个编辑器持有 `editorId + localRevision + savedVersion`，输入立即置脏，建议 300 ms 防抖、失焦和离开时立即串行刷新，仅确认保存的版本显示「草稿已保存在本机」。草稿 ID 在首次写前生成并在同分区同业务键共享，不随挂载变化。用唯一约束保证每个业务键只存在一份活动主稿，另存副本须由服务端另发 ID 并标记来源版本。冻结卡按操作号独立。同对象两窗读同基线，第二窗 409 时另存冲突副本并给「对比版本」「继续编辑副本」，不能静默写赢。加载慢时禁止初始空值覆盖用户已输入文字。下一个输入即便与旧原文相同也用新版本。旧 `W/commandDraft.ts` 的 v2 本地数据只按完整键、内容和主体核实后提供本人导入，缺主体、缺案、内容损坏均隔离，不自动归属、不静默清理。

站内离开先等待草稿确收，无法保留时显示具体对象和「留在这里」「重试保留」「放弃修改」，放弃需再次明确确认。所有未确收或仅内存的脏稿注册 `beforeunload`，浏览器强制关闭不保证最后一次输入落盘，不能只在卸载时异步写。恢复时展示来源和时间，允许继续或另存，禁止自动发送。对应基线已变先列差异。新增 `W/privateDrafts.test.ts`、`W/leaveGuard.test.ts`、`T/privateDrafts.test.ts` 覆盖输入期间旧回包、两窗、配额、403、同名不同主体、重复切换和删除确认。

### 4.4　操作与纠错对照

| 正向动作 | 用户可见的纠错动作与边界 |
| --- | --- |
| 提交 AI 指令 | 查看、停止、核实、基于原文续办。续办新号须本人再次提交，不自动还原外部引用 |
| 生成清单、归档补办 | 查原操作和产物，刷新列表，仅补确认未执行的步骤 |
| 新增、办结、取消待办 | 编辑、确认后删除、恢复普通节点、核实原下一节点。保留已有日志，恢复不撤回下游事实 |
| 审批与批量处理 | 逐项预览，确认、拒绝或核查，按原操作号显示每项结果，不将部分成功写成全部完成 |
| 正式归档与文件删除 | 既有按归档号重开及人工核对路径保留。归档库、回收站 UI 留 E 批，不在本轮承诺一键找回 |

## 5　A 批 · AI 后台、任务与会话连续性

### 01　P0　接单后由后台负责执行

**复现与界面**　甲案办案页发慢指令，看到进度后回首页，分别重进原案、从任务记录点原任务、切乙案、刷新或关闭旧页。在待办、日志各再做一次。基线关闭流，后端 `reply.raw.once('close')` 还调用 `cancelAgentRun`。验收时点开同一项看到同一任务号、原开始时间、最后阶段、「停止」。断线显示「进度连接已断，正在核实」，不得显示已停止。已完成显示原消息，失败显示原因和「查看原指令」「基于原文续办」。续办只打开可编辑草稿，列明已产生的成果及待确认操作，由人确认新请求。

**执行设计**　新增 `S/modules/system/chatRunService.ts`、`S/modules/system/taskProgress.ts`、`W/taskStore.ts`、`W/useTaskRun.ts`。`S/routes/system.ts` 负责接单与 SSE 订阅，抽离现有 `runAgentTurn`、消息写入和终态处理。`W/App.tsx`、`C/ChatWorkspace.tsx`、`C/CaseTodosView.tsx`、`C/CaseLogsView.tsx` 使用同一任务仓库。旧 `C/CaseTodosLogsWorkspace.tsx` 仍有发流及取消分支，同步接入，禁止从旧入口恢复「取消失败仍断流」。`W/chatStreamLifecycle.ts` 分开解除订阅、清活动视图、执行终态清理。`W/chatCancellation.ts`、`W/chatRunStatus.ts` 只认已确认的状态。

1. 校验案件、频道、线程及引用的所属案。新客户端生成操作号，在短事务内先占用 `task_runs.operation_id` 唯一键，调用 `createTaskRun`、`insertChatMessage` 并写 `ux_task_context`。用户消息和任务须同时可见或都不存在。相同操作号先比对请求摘要，冲突不泄露其他案。不同操作号并发且同案同频道同线程有在途任务则 409 `THREAD_BUSY`，附可查看的原任务号。不同线程可离开浏览，执行仍受 `withCaseDshRuntimeLock` 约束。同一 `todos_logs/default` 从不同页提交也受同一把锁约束。
2. 事务后将执行交给进程内服务，确保注册成功或失败路径可收口，再回应 start。由 `S/dshBridge.ts` 中的 `runAgentTurn` 使用 `taskId` 注册，禁止重复登记。流关闭仅移除订阅者和监听器，取消连接控制器不得传给执行器。慢订阅者断开也不阻塞模型。捕获后台异常，输出结束、写失败、订阅清理互相独立。保留 `requireDsh: true`、引用、作者、档位及工具回调。`W/api/system.ts` 的 `streamChat` 保留旧回调，增可选结构化事件回调供仓库按任务修订号消费，非 2xx 解析 `code,taskId,status`。不能把状态对象序列化成错误字符串后依赖文案匹配。
3. 每次阶段变更、心跳更新短状态，文本分片在内存有界合并，重连给当前完整快照或带「前段省略，完成后查看全文」的尾段。状态修订号单调递增，接收方按任务号及修订号覆盖，不能把快照又拼进旧 delta。成功时在短事务中写唯一助手消息、结果 ID、`finishTaskRun` 和侧表终态，提交后才发 done。取消或失败不伪造助手成功消息。注册表先结束、数据库未落结果时显示「正在核实结果」。写入失败单独记录中断原因并校验，不重跑模型。服务停机或异常重启只做收口和回查，不能把历史 running 留成永久思考。
4. 运行/停止中禁止删除、清空涉及的线程，`DELETE /api/cases/:caseId/messages`（无 threadId 时覆盖整个频道）和 `DELETE /api/cases/:caseId/chat/threads/:threadId` 服务端均校验，返回 409 `THREAD_BUSY`。保留空闲时清空二次确认及 dsh 会话轮换。切页、刷新、旧 finally、可见性变化不得调用取消接口。终态与停止竞态用条件更新，迟到回包不改终态。

| 端点及变动 | 请求、响应和错误 |
| --- | --- |
| 沿用 `POST /api/cases/:caseId/chat` | 现有 `message,channel,threadId,defaultAuthorId?,skillId?,referencedDocIds?,externalReferences?,reasoningEffort?,draftId?,draftRevision?,operationId?`，新增 `originTab`。新 UI 必传操作号和显式默认线程。旧无号客户端由服务端生成号并在 start 返回，不承诺丢失首包后的跨请求去重。保留 200 SSE `start/status/heartbeat/tool/delta/done/cancelled/error`，补 `taskId,revision`，start 补 `operationId,caseId,channel,threadId,originTab,startedAt`，done 保留 `message`。不合法 400，案件缺失 404，同号同摘要仍用 409 `OPERATION_ALREADY_STARTED` 返回原任务，不同摘要 409 `OPERATION_CONFLICT` |
| 沿用 `GET /api/tasks/by-operation/:operationId` | 返回 `{task:TaskRunRecord或null}`，只用于聊天，先验原案件和操作号。旧卡有号无类型时不得由 null 推断其他动作未执行 |
| 新增 `GET /api/tasks/:taskId/progress` | 返回 `{task,revision,phase,startedAt,progressAt,lastHeartbeatAt?,partialText?,truncated?,tools?,userMessageId?,assistantMessageId?,terminalCode?}`。无缓存头，工具仅名称和安全摘要。重进和断流后即查，前台运行时每 2 秒取一次快照，原流在线不重复轮询进度。终态停止进度轮询，按原频道和线程重读结果。403/404 终止自动读取，提示无权或不可用，禁止重发 |
| 沿用 `POST /api/tasks/:taskId/cancel` | 空请求，`{ok,status,message}`。`cancelling` 只表示受理，等注册表和持久终态。重复点击只查状态。已 done/failed 原样显示，404 或超时提示「停止未确认」并回查，不能中止本地观察后报成功 |

**自动化与 Chrome**　改 `W/chatStreamLifecycle.test.ts:11`，把「切页签时完整 abort 并复位所有流式字段」替换为「仅解除该页订阅，后台状态保留，重新订阅恢复原任务」，保留「旧 finally 不清新任务」。改 `W/apiStreamChat.test.ts` 两条普通 abort 即 cancelled 的断言，普通 abort 返回 `aborted`、断流无终态为 `interrupted`，均不得触发已取消。仅真实 cancelled 事件或核实终态才显示已停止。回归 `W/caseActivation.test.ts`、`W/chatCancellation.test.ts`、`W/chatRunStatus.test.ts`、`T/agentRunControl.test.ts`、`T/agentRunRegistry.test.ts`。扩 `T/chatCancellationRoute.test.ts` 用真 HTTP 断开 socket 加替身 dsh，新增 `T/chatRunRecovery.test.ts`、`W/taskStore.test.ts` 覆盖断首包、同号并发、清空竞态、落库异常、重启、超时。Chrome 按复现路径做完整十分钟实验，再验证停止失败和停止成功。一个提交只见一次引擎调用、一条用户消息、成功时一条助手消息，无主动停止时取消请求为零。回滚时保留查任务和原文入口，先收口在途任务，不自动切回断连取消。

### 10　P1　从任务返回准确的入口和消息

**复现与界面**　分别在待办默认会话、日志默认及自建会话发指令。基线默认线程被省略且无操作号，部分进了「旧任务缺定位，仅只读」。已有定位又固定跳办案。验收时显示案名、来源页签、线程标题和「回到原任务」，打开后展开对应待办抽屉或日志会话并滚动至原消息或进度卡。线程消失时显示「原会话已删除或不可用」，留在任务详情，不跳最新会话。

**实现**　`S/workflowService.ts` 的 `createTaskRun/listTaskCenterRecords` 与 01 侧表联查，给 `P/types.ts` 的 `TaskRunRecord` 增可选 `channel,originTab,userMessageId,assistantMessageId,approvalIds,revision,phase`。`S/routes/system.ts` 的助手消息也填 `metadata.clientContext.operationId/threadId`。`C/TaskCenter.tsx` → `W/App.tsx` 的 `onOpenTask/loadCaseDetail` 将 `focusTaskId` 真正传到 `C/ChatWorkspace.tsx`、`C/CaseTodosView.tsx`、`C/CaseLogsView.tsx`。两个副驾驶都给 01 请求带操作号、入口、作者与草稿信息。旧合并视图沿 `W/caseWorkspace.ts` 的兼容映射，不能给不明旧任务补造入口。

- 只接受与任务直接绑定的消息、审批或产物 ID。去掉按时间窗找消息、同案第一条待审、前后列表差或回答里提到编号就关联的推断。工具返回可验证的结构化回执时，服务端按本次调用关联并校验对象所属案，写 `ux_task_approvals` 或 `artifact_ids_json`。存量工具只有摘要、不能确定时，显示「未能定位具体审批/成果」，仍可看原任务和全局待审，不猜测。单条审批失效只禁该动作。
- 老数据有可唯一核验的线程、频道及原消息才开放定位。无从辨认时保留只读摘要，不能把旧记录全量补为办案默认会话。当前案件不可见或授权失效仅显示受限状态，不泄露案情。`GET /api/cases/:caseId/messages?channel=…&threadId=…` 必传线程，省略时基线会读取整个频道。按 caseId、channel、标准化 threadId、目标消息 ID 四重验证。

**验证与降级**　改 `T/taskCenterR20.test.ts` 的同案任意审批命中夹具为明确关联与同案干扰两组，补真实线程、旧默认缺定位、同毫秒两案、错频道和任务删除。扩 `T/commandOperation.test.ts`、`W/chatThreadLifecycle.test.ts`、`W/rectifyBatch4.test.ts`。Chrome 让两页都使用 `todos_logs/default`，逐项点任务，验页签、消息锚点与操作号，禁止额外聊天 POST。定位不可信时退只读，不降低旧数据保护。

### 02　P0　指令识别、接单与思考分开

**复现与界面**　延迟 `POST /api/cases/:caseId/route-command`，甲案发送后立即回首页再进甲案。基线 `handleCaseCommand` 的 `request.isCurrent()` 失效后既未启动聊天也未释放旧标记。新行为依次显示「正在识别指令」「正在提交，尚未接单」，只在 01 返回 start 或原任务回查为运行中后显示思考与停止。未发出显示「尚未提交，继续办理」，结果不明显示「正在核实是否已接单」。无在途任务的线程可新建对话。旧识别不阻塞新会话，若已明确取消或切换主体，迟到回包不得再触发聊天。

**实现与边界**　新增 `W/caseCommandController.ts`，由根组件持有，`C/CaseCommandBar.tsx`、`C/ChatWorkspace.tsx` 订阅本键。现有 `W/api/casesAndDashboard.ts` 发送 `{command,threadId?,draftId?,draftRevision?,operationId?,referencedDocIds?,reasoningEffort?}`，`S/routes/casesAndDashboard.ts:830` 仅按 command 分流，返回 `CaseCommandRoute`。这是识别回包，不代表任务已创建。`S/commandRouter.ts` 的刑事阅卷、待办、客户版预览、证据清单、助手各自进入对应流程。

- 状态按 `scope + caseId + threadId + operationId` 持有，`frozen → routing → routed → submitting → accepted`。先持久化冻结卡。发送前把阶段写为 submitting，避免崩溃后误判未发。分流异常、非法结果、超长 400、失权或已切主体均退出识别态，保留原文及处理原因。旧 finally 只结清自己，切回甲案时不能让第一次甲案的结果接管新视图。
- 同一桌面会话仅切页时，已发起的纯聊天按冻结上下文继续一次，不自动抢焦点。需用户核对的待办计划、日志预览、刑事预检及文件生成，若已离开则保留「回原案继续」及原分支，禁止自动跳页或新增写入。若写入已发出按原号回查。刷新时确知仍在 routing 可经用户点击重新识别。submitting 后失联按 01、08 核实。旧卡不能凭文字重新推断已执行分支。若取消识别，只撤销未提交步骤并保留输入，不能对未知任务发送停止。
- `onCommand` 用明确结果 `{state,operationId,kind,taskId?,receipt?,error?}`（新增）区分已接单、待核对、未提交、待核实。旧响应提前 return、Promise 正常 resolve、空值、后续刷新异常都不能当作原卡成功，也不能清掉后来新增的外部引用。

**验证与降级**　新增 `W/caseCommandController.test.ts`，扩 `W/commandDraft.test.ts`，回归 `T/commandRouter.test.ts`、`T/criminalReviewCommandRouter.test.ts`。Chrome 分别控制识别和 start 前后两个断点，覆盖甲→乙→甲、刷新、识别失败、手动续办。未发时零聊天、无空转和永久锁。已接单只见同一任务。无法还原阶段则保留冻结卡供核实，禁自动重发。

### 21　P1　案件可进入，单独处理消息故障

**复现与界面**　仅令消息 GET 返回 503，再让线程列表单独失败。基线先等 `refreshThreadMessages`，或把线程失败变为 `[]`。新行为在 `GET /api/cases/:caseId` 返回 `{profile,rootPath,documents}` 且案 ID 正确后即可进入。文件、待办、日志、案情资料均能独立使用。聊天区域分别显示「会话列表读取失败」「消息读取失败」和「重新读取」，无空会话欢迎语、无自动新建、无别案上一屏内容。

**实现与边界**　`W/App.tsx` 的 `loadCaseDetail` 拆为案件壳提交和频道加载，新增 `W/caseConversationLoad.ts`。保留 `W/api/client.ts` 的 `CaseActivationEpoch`、`W/chatThreadLifecycle.ts` 的 `ThreadMessageCoordinator`。`GET /api/cases/:caseId/chat/threads?channel=…` → `{threads}`，消息 GET → `{messages}`。任务明确定位须先核实目标，不能悄悄回退默认。`C/CaseTodosView.tsx` 的 `loadMeta` 拆开 `GET /api/cases/:caseId/logs` 与消息，日志失败时同源转换状态显示「待核实」并锁依赖写，消息失败不妨碍已成功的日志判断。`C/CaseLogsView.tsx` 保留日志正文组件。资料本身 403/404 仍拒绝进入，频道失败只锁依赖历史的发送、删除和清空，保留草稿及独立查询进度/停止。读取失败不取消已接单任务。

**验证与降级**　新增 `W/caseConversationLoad.test.ts`，扩 `W/caseActivation.test.ts`、`W/chatThreadLifecycle.test.ts`。Chrome 依次模拟线程失败、消息超时、日志失败、案件本身 403、切案后旧消息迟到。前两种必须能打开同案原件、看待办和日志。仅重读失败部分后恢复原线程，零写请求。失败持续时保留案件壳和明确受限项。

### 12　P1　记住最后一次成功打开的会话

**复现与界面**　甲案有旧会话甲一和较新甲二，打开甲一，回首页后再进。应回甲一，顶部显示甲一标题和它的草稿。任务点名甲二则先到甲二。日志独立记录，待办仍用默认线程。

**实现与边界**　新增 `W/lastThread.ts`，接 `W/App.tsx` 的激活、选择、新建、删除，`C/ChatThreadBar.tsx` 与 `C/CaseLogsView.tsx` 的 `loadThreadsAndMessages`。只在当前请求成功读到目标消息或新线程已创建并选中时写 4.3 偏好。优先级为明确任务/用户点选 → 有效上次选择 → 最近可用 → 无会话时 default。`default` 可为没有行的虚拟线程，按 `S/db.ts` 的 `canUseChatThread` 和已清空状态处理。记忆目标确认已删除时清该偏好，提示「上次会话已不可用，已打开最近会话」。明确任务目标失效必须留在原记录。列表失败不更新偏好。切换署名、重挂载、乱序、改名、清空不串键。无新 HTTP 或迁移。

**验证与降级**　新增 `W/lastThread.test.ts`，回归 `W/chatThreadSelection.test.ts`、`W/chatThreadBar.test.ts`、`T/chatThreads.test.ts`。Chrome 打开历史条目、刷新后重新进案、换人、删旧会话再进、点名另一任务。仅当前有效目标可写偏好。存储禁用时保留本窗口选择，说明无法记住，不阻断办案。

### 09　P1　顶部工作状态和未读结果

**复现与界面**　在甲、乙各起任务，回首页或切到其他功能。原「任务记录」处常驻「AI 工作中 2 ｜ 待确认 1 ｜ 已完成未查看 1 ｜ 失败 1」，数字为示例。点击相应数字打开筛选列表，能看案名、任务摘要、入口、已用时、最后进度时间、可用操作。待确认直达对应审批，保留原审批中心与任务记录。顶部空间不足收为「AI 工作中 2 · 另有 3 类状态」可展开，1366 像素宽不挤掉进案、收件和设置。

**实现与契约**　`C/TopBar.tsx` 挂新增 `C/TaskStatusMenu.tsx`，与 `C/TaskCenter.tsx`、`C/AgentApprovalCenter.tsx` 共用 `W/taskStore.ts`。在 `S/routes/system.ts`、`W/api/system.ts` 新增下列读写。汇总只覆盖本工作台登记的 AI 聊天和可见审批，刑事阅卷、OCR、合同等现有独立任务仍回原面板，不把它们误计为聊天。

| 接口 | 字段及口径 |
| --- | --- |
| `GET /api/tasks/overview?bucket=…&cursor=…&limit=…`（新增） | `{asOf,counts:{active,pendingApprovals,unseenDone,failed},items,nextCursor?,missingSources?}`。bucket 为 active、pendingApprovals、unseenDone、failed 或 all，默认 active。每页默认 50、最多 100，按创建时间和 ID 稳定分页。结果按同一可见范围先汇总再分页，审批项返回安全摘要及审批 ID，任务项为 10 的投影。独立来源失败该计数为 null |
| `POST /api/tasks/:taskId/seen`（新增） | `{revision,assistantMessageId?}` → `{taskId,seenRevision,seenAt}`。仅当前主体、完成终态及匹配结果。重复确认幂等，版本失效 409 `RESULT_CHANGED` 后刷新。禁止跨人代读 |

工作中按运行或排队 taskId 去重，停止中仍在内。待确认按已授权 `pending` 审批 ID 去重，避免同一任务的状态和审批双计。完成未查看从具备可验证结果的新任务启算，必须在原答复已展开且处于可见窗口，或用户主动点「标为已查看」后落已读。列表预取、后台标签和只点开抽屉不消未读。仍有待审批的完成任务优先列待确认，审批解决后按实际已读状态归类。失败按可见失败任务计，含服务中断，单列取消不算失败。计数各有单位，不相加为任务总数。无准确归属的旧审批仍在审批中心可核对。未读写失败保留未读并可重试。

**验证与降级**　新增 `T/taskOverview.test.ts`、`W/taskStatusMenu.test.ts`。Chrome 做两案两窗、后台完成、同审批重复来源、只读预取与显式已读、失败与已取消。造超过 500 条历史记录，早期仍运行的任务可找到。汇总不可用显示「状态未更新」和时间，保留原任务入口，禁止用首屏条数当总数。

### 11　P1　自动刷新同样显示故障

**复现与界面**　任务页首读 running，后台结束后让两轮刷新 503。看板和任务页都应显示「任务状态未更新，上次成功 HH:mm:ss」「立即刷新」，行内标「上次为运行中」，禁止用一直增长的动画冒充实时进度。无缓存显示「尚未读到任务」，恢复后同一行更新为真实终态。

**实现与边界**　`W/taskStore.ts` 统一前台每 5 秒取 09 汇总和当前筛选首页，打开中的进度按 01 单独处理。一次只发一轮同类读，页面隐藏暂停普通轮询，重新可见、恢复联网或手动刷新立即查。首个失败即标旧，连续失败按 5、10、20、30 秒封顶退避。在途读超一轮未返回显示「更新较慢」，不对模型施加超时。旧请求不能卡死手动重读，显式重读替换读序号。成功才清读错误，保留未决停止、写失败信息。权限失败清可见旧内容。

保留 `GET /api/tasks?caseId=…&limit=…&sinceSeq=…` → `{tasks,serverSeq}` 的兼容消费者。基线 `eventSeq` 为更新时间毫秒且先截取最近记录。新端不用它作唯一游标，按 09 全量计数和当前页快照替换，已展开/载入的旧页按可见任务 ID 核查或标旧刷新，跨页按 ID 去重。迟到低 revision 不回退，明示需重取的无效分页，不能因从第一页消失判已完成。关任务页只释放该页读取，根级状态入口保持订阅。

**验证与降级**　扩 `W/taskStore.test.ts`、`T/taskOverview.test.ts`，改 `W/rectifyBatch4.test.ts` 中 R20 的组件内定时器源码断言为实际订阅、前台计时、隐藏暂停和恢复测试，保留只读旧条、取消和精确定位。Chrome 注入同毫秒更新、丢两次刷新、卡住旧读后手动成功、旧读迟到与失权。无双定时器，无错误被空列表覆盖。退避中仍可手动查。

## 6　B 批 · 文档、输入与表单恢复

### 03　P0　所有会销毁编辑器的导航都先保护修改

**复现与界面**　甲案 TXT 输入「甲案第 3 行修正」不保存，切待办再回。基线 `selectCaseTab` 直接采用隐藏预览布局。新行为在编辑器将被销毁前展示「《笔录.txt》有未保存修改」，给「保存并继续」「留在这里」「放弃修改」，有可核实文本草稿时再给「保留草稿后离开」。取消应停在原页，选择和滚动不变。放弃再确认具体文件和影响。保留后重开显示「恢复本机草稿」，核对原件未改。若同一编辑器实例完整保留，可直接切换并显示未保存标记。

**实现**　`W/leaveGuard.ts` 统一处理 `W/App.tsx` 的 `selectCaseTab`、直接 `setCaseTab`、案件激活、顶部返回与任务入口、文件树、引文跳转、上传/生成后自动打开、外部变更/重读、关闭右栏以及切换预览模式。`C/PreviewPane.tsx` 和 `C/SuperDocEditor.tsx` 注册 `{editorId,caseId,docId,mode,dirty,revision,save,flushDraft?}`（新增）。脏状态写入和注销必须核对实例，禁止父级先清 `previewDirtyRef` 或旧 effect 清新实例。所有改变选中文档、布局偏好和卸载的操作只在守卫放行后执行一次。自动跳转遇到脏稿保留原位置，显示「新文件已就绪，点击查看」。

- 沿用 `S/routes/system.ts`、`W/api/system.ts` 的 `GET/PUT /api/documents/:docId/text-content`、`/api/documents/:docId/word-content`。读 `{text,sourceSha,formatNotice}`，写 `{text,expectedSha}`，取 `{document,pages,backupPath,formatNotice}`。`GET/PUT /api/documents/:docId/superdoc-file` 用二进制和 `X-Source-Sha`，保存返回 `{document,pages,backupPath}`。保持 `S/textEditor.ts`、`S/wordEditor.ts`、`S/superdocEditor.ts` 的备份、旧 DOC 转换副本与限制。保存旧格式须重读实际被编辑副本的 SHA，禁止把旧原件 SHA 当作转换副本版本。
- 输入即更新 revision，保存期间再输入不得随旧保存退出。只有同案同文档、同实例、同版本且实际保存成功才清脏。409、外部改写、SHA 缺失均留稿并提供「查看当前版本」「复制我的文字」。写入后刷新失败或回包不明提示「保存结果待核实」，先读取内容、摘要和备份状态。不得自动覆盖或重做保存。新基线 SHA 和草稿分歧时展示差异，新编辑另起版本。
- SuperDoc 保存前不可卸载，无法取快照时禁「保留草稿后离开」。禁用存储、文本超过限制或无权时仅内存保护并拦离开。刷新和关窗采用原生未保存警告。仅浏览同一文件的引用页不清脏。涉及删除当前文件仍需独立的删除确认。

**验证与降级**　扩 `W/editorApiContract.test.ts`、`W/leaveGuard.test.ts`，回归 `W/docxPreview.test.ts`、`T/editorRegression.test.ts`。Chrome 对 TXT、MD、DOCX 正文和 SuperDoc、旧 DOC 副本分别走切页、保留、阻止、成功保存、二次放弃，注入 409、掉线、保存中继续输入、自动跳转。比对原件/副本字节、备份、重开正文、网络中 OCR 与遥测零请求。没有受支持的旧 DOC 转换环境时列明未测，不冒称通过。私有层故障则只允许留在编辑器、明确保存或确认放弃。

### 04　P0　快捷指令按目标一次消费

**复现与界面**　乙案先写「给乙案委托人的问题」不发，甲案点「梳理本案事实时间轴」，立即切乙案并刷新。乙案原文必须逐字存在。当前输入非空时在输入框下方预览快捷内容，给「插入光标处」「替换原文」「取消」。替换先确认且保留可恢复旧稿，取消不修改 revision。空稿可直接预填一次，不自动发送。

**实现与边界**　`C/ChatWorkspace.tsx` 发出的动作由 `W/App.tsx` 捕获 `{scopeKey,caseId,channel,threadId,originTab,activationEpoch,nonce,text,docId?}`。新增 `W/commandPrefill.ts`，`C/CaseCommandBar.tsx` 等待 4.3 草稿装载完成并比对完整目标，消费成功/取消通知父级按 nonce 清空。换案、换线程、换人即使旧回调迟到也失效。校验引用在当前案件且版本未变。组件内部快捷菜单走同一入口，禁在渲染或 effect 重跑时无条件 `persistDraft`。保留中文输入法组词、深度思考和原文/引用冻结。无新业务路由。

**验证与降级**　新增 `W/commandPrefill.test.ts`，扩 `W/commandDraft.test.ts`。覆盖异步恢复晚于点击、严格模式重复挂载、甲→乙→甲、两窗、同文字不同版本和旧卡。Chrome 复现跨案及同案两线程，核查乙案没有甲案写请求。替换取消原文不变、插入仅一次、刷新后可回读。目标不明只展示可复制提示，不写草稿。

### 13　P1　待办、日志 AI 和普通输入均可继续

**复现与界面**　在甲案待办、日志默认线程各写不同指令，再在日志另一会话输入第三段。切页、关抽屉、换案、刷新返回，各自恢复且名称显示对应来源。提交后继续输入第四段，旧任务失败只显示原指令卡的「复制」「核实结果」「继续编辑」，不能清第四段或抢焦点。

**实现与边界**　`C/CaseTodosView.tsx`、`C/CaseLogsView.tsx`、兼容 `C/CaseTodosLogsWorkspace.tsx` 接 `W/useProtectedDraft.ts`，将 `visible` 从清空输入的触发条件中移除。切日志线程先完成当前稿交接，再按 12 的有效线程取稿。沿用 01、02、04 的冻结、快捷插入和流式返回处理。`onError`、无终态 EOF、HTTP 503、aborted 即使 Promise 返回也不能判成功。成功仅结清原冻结版本，取消保留可复制原文，未决操作不允许借新卡自动重做。

同批将 `C/DeadlinesPanel.tsx` 的手填、自然语言候选、`C/DeadlineEditorModal.tsx` 的已改字段、`C/DeadlineItemActions.tsx` 的备注/下一节点及改期接 4.3。按节点 ID 和所见版本恢复，节点已结或消失时只给对比、复制，不恢复可提交状态。`C/CaseLogPanel.tsx`、`C/DailyCaseLog.tsx`、`C/PersonalLogV2Panel.tsx` 保持各自模块草稿回执，待转日志输入或未保存的编辑接离开守卫。不得把未提交日志标已发布，不得恢复本人确认标记。其他模块的独立编辑器仅回归。

**验证与降级**　新增 `W/todosLogsDraft.test.ts`，回归 `W/caseLogCollab.test.ts`、`W/dailyCaseLogPending.test.ts`、`W/logPersonalV2.test.ts`、`W/toLogFlow.test.ts` 与 4.3 套件。Chrome 对三段原文、两种署名和日志正文分别核对，模拟飞行中同文字重输、失败切页和日志接口离线。恢复零发送、零自动记日志。私有层不可用时持续提示「只保留在当前窗口」并守卫离开。

### 19　P1　建案向导从上次步骤继续

**复现与界面**　建案填写名称、案由、当事人后点右上角关闭，再试底部关闭。基线重开执行 `initialForm()`。有修改时给「保存草稿并关闭」「继续填写」「放弃这份草稿」，新建入口展示本人未完成草稿及时间，允许继续或另开空白向导。建案成功进入委托手续后，再开直接恢复原案件及未完步骤，不产生新案。

**实现与契约**　新增 `W/caseIntakeDraft.ts`，`C/CaseIntakeWizard.tsx` 按 `wizardId + new/existing/documentsOnly/letterOnly + caseId?` 隔离。只保存本地步骤、合法案件字段、当事人明细、律师和模板 ID、委托表单已填值及 `createAttempt` 的请求快照，选定目录仅限私有层并重新校验。禁止保存金助理状态、账号、凭据、页面回读、审批授权、最终确认、冲突排查结果和档案同步同意。现有 `rememberedCaseParentDir/rememberCaseParentDir` 使用通用 `litigation.caseParentDir`。停止向这个键写入原路径，最近目录改在本人私有层分区保存。未确认归属的旧键不自动回填或清除。恢复时重查律师名册、模板和目录，缺项要求重选。异步初始化不可重置已恢复草稿，跨模式不复用旧授权。

- 沿用 `POST /api/cases`，`{operationId,caseName,caseNumber?,court?,causeOfAction?,stage?,attorney?,businessCategory?,ourPosition?,parentDir?,ourParties?,opponentParties?,templateKey?,autoArchiveThreshold?,notes?}` → `{profile,rootPath}`。在发出前持久化原号和精确请求，成功先记录 `profile.caseId` 和下一步骤再刷新列表。复用 `S/caseManager.ts` 的 `createNewCase` 与 `case_create_operations`，禁止再建一套建案表。
- `S/routes/casesAndDashboard.ts`、`W/api/casesAndDashboard.ts` 新增 `GET /api/cases/create-operations/:operationId` → `{state,caseId?,requestHash?}`。按当前分区中被冻结的建案请求、创建记录及案件可见性核验，原表自身无人员字段，不能单凭操作号返回路径或资料。已登记 `committed` 接 `GET /api/cases/:caseId`，原案已移出 409 `CASE_REMOVED`，建案 POST 同号异参 409 `OPERATION_CONFLICT`，无记录或目录已出现但未登记为 `unknown`。存量懒建表尚不存在时仍返回 unknown，查询不建目录。明确未发或服务端确证未生效才允许本人按原号原请求重试。未知结果冻结提交，提供核对原件和列表入口。
- 既有文书生成与档案同步分别核对，恢复向导不得重做生成、同步或向外提交。关闭/刷新中有未决写保留冻结卡，保存草稿失败不得悄悄关闭。放弃向导不删除已建案。

**验证与降级**　新增 `W/caseIntakeDraft.test.ts`、`T/caseCreateLookup.test.ts`，回归 `T/caseSafetyRegression.test.ts` 的建案同号重开与并发、`T/retainerProfileSync.test.ts`、`W/retainerParties.test.ts`。Chrome 关两处、刷新、开两份新案、建案成功后丢回包、切人、改目录，再核对案件数和目录各一，金助理请求为零。降级只留当前向导和离开确认，不按案名匹配重建。

### 20　P1　案情资料保存失败可恢复和对比

**复现与界面**　甲案修改案由与备注，拦截 PATCH 返回 500。切乙再回甲并刷新。在失败时分别显示「档案未保存，草稿已保存在本机」或「仅当前窗口保留，离开可能丢失」，恢复显示所见版本、当前值、本机修改和「继续编辑」「重试保存」。未核实结果显示「先核实保存结果」，不能由一次成功的草稿写入报档案已更新。

**实现与边界**　`C/CaseInfoPanel.tsx` 的 `updateField/pumpAutoSave` 保留 `W/caseProfileAutoSave.ts` 的 `buildProfilePatch`、非脏字段合并与 `AutoSaveRequestGuard`。新增 `W/profileDraftRecovery.ts` 保存 `{caseId,baseUpdatedAt,baseValues,dirtyFields,rawValues,revision,pendingPatch?}`。自动保存前先排队保存输入，切案前刷新包括尚在防抖的备注。保存回包只结清该请求未再次修改的字段。当事人别名、结构和重名次序按原逻辑处理。

- `PATCH /api/cases/:caseId/profile` 原白名单字段及 `confirmRemovedParties?` 保持，新增条件 `expectedUpdatedAt,expectedValues`，后者只含正在改字段的原值。`W/api/casesAndDashboard.ts` 新界面每次带基线。`S/routes/casesAndDashboard.ts` 过滤条件参数，`S/caseManager.ts` 的 `updateCaseProfile` 在合并本机和可移植元数据后、写入前同步比较版本及原值，不把条件写入 profile。同毫秒也须检出同字段内容变更。成功仍返回 `{profile}`。不符返回 409 `PROFILE_CONFLICT` 与可见的 `currentVersion,conflictFields`，不写盘。既有未带条件的兼容调用保留原校验，不扩大字段权限，不能作为自动保存冲突后的回退。
- 409 或恢复时读取最新资料，逐字段三方比较。当前等于提交值则标已核对。当前等于基线且本地变更保留为待提交。两边都变且不同显示差异，用户逐项选择后按最新基线重试。删除当事人必须重新展示姓名并二次确认，历史确认不可复用。磁盘脱机、外部改写、保存后台账刷新异常、回包丢失时保留草稿先核实。跨机并发仍受既有文件同步边界限制，不宣称分布式原子写。

**验证与降级**　扩 `W/caseProfileAutoSave.test.ts`、`T/profileAutosave.test.ts`，新增 `W/profileDraftRecovery.test.ts`，回归 `W/caseInfoPanelCandidateWiring.test.ts`。Chrome 先按复现失败后恢复，再模拟两窗同字段修改、候选提取刷新、当事人移除及保存中二次输入。检查 PATCH 只含脏字段与校验参数，409 无覆盖，恢复不自动删人。无私有存储时拦离开并保留复制与重试。

## 7　C 批 · 可信排期和待办生命周期

### 05　P0　日程有缺口时不能断言没有安排

**复现与界面**　先成功读到一个共享庭期，再分别注入 `GET /api/dashboard` 返回 200 且有 `sharedWarning`、请求 503、`GET /api/team-todos` 失败和初读挂起。依次打开首页、迷你月历某日、排期人员/周/月。现有详情通过 `Boolean(dashboardData) || loadingDashboard` 等推断成功，缓存和初读都会掩盖故障。

| 来源结果 | 首页、详情和空日必须呈现 |
| --- | --- |
| 尚未读或读取中 | 「尚未读取日程」或「正在读取日程」，计数为 —，不抢先显示零或失败 |
| 全部适用来源成功且确实为空 | 「当天没有安排」。有过滤条件时用「当前筛选下没有事项」，仍显示当前范围 |
| 共享台账失败，有其他事项 | 「共享台账未载入，以下仅为已读取的安排」及最近成功时间、重试。保留已知条目。空白日期显示「来源不全，暂不能确认当天安排」 |
| 上次成功、本次失败或目录降级 | 显示「上次读取 HH:mm，当前未更新」，受影响来源的缓存标旧、禁依赖写。无缓存报具体来源失败，失权不展示旧内容 |
| 团队明确未配置 | 「未配置团队任务，当前仅统计已接入来源」。其他来源照常可用。未配置与读失败不混同 |

**实现与契约**　`S/routes/casesAndDashboard.ts` 的 dashboard 仅隔离共享读取错误，禁止本地库异常被包装成共享异常。`S/workflowService.ts` 的 `getDashboardData` 保留 `DashboardData` 的 `today,overdueItems,upcomingDeadlines,unscheduledItems,standaloneTodos,sharedWarning`，可选新增 `sourceStatus:{local,shared,standalone}`，每项 `{state,asOf?,code?}`，服务端 state 为 ready、not_configured、error 或 forbidden。`S/sharedLedger.ts` 返回的 401/403 不展示缓存。原有警告始终算缺口。老响应没有分项状态时只对已成功且结构完整的字段认定已读，缺字段不等于空数组。团队沿用 `W/api/teamCollab.ts` 的 `TeamTodoOverview`，读取 `configured,issues,activeItems,members`，沿用 `W/teamTodo.ts` 的目录降级、操作人及冲突判断。

新增 `W/scheduleSources.ts`，`C/TodayDashboard.tsx` 维护同一轮的源数据、状态与各自最后成功时间，传给 `C/TeamSchedulePage.tsx`、`C/DashboardMiniCalendar.tsx`。详情定时刷新和团队写后回读通过同一代际更新，避免初始 props 掩盖新错误。`W/scheduleProjection.ts` 的 `sources/hasGap/gapNotices` 分开本地、共享、未立项、团队四源，保留原两类调用的适配。没有共享权限时不拿本地副本冒充绑定案的共享节点。金额、案情等原始错误内容不直接显示。首页数字、未来 30 天摘要、人员空栏、周月空日和日详情都按各自依赖计算。不影响单独读取的当日日志。刷新中保留旧的失败提示直到成功。

**验证与降级**　新增 `W/scheduleSources.test.ts`、`T/dashboardSources.test.ts`，扩 `W/teamScheduleFrontend.test.ts`、`W/dashboardMiniCalendar.test.ts`、`W/scheduleProjection.test.ts`，保留 `W/taskAssignmentUx.test.ts` 的操作人变更及冲突限制。Chrome 跑上表各行，检查故障源名称、无误报空日、旧计数有时间、未知时为 —、重试不清待办操作错误。拿不到细分状态时标「来源完整性待核实」，不输出肯定空结论。

### 06　P0　有日期的未立项待办进入统一日历

**复现与界面**　仅建一条今天 09:00 的未立项事项，打开人员、周、月和首页迷你月历。同一事项均应可见，标签「未立项」，点击打开 14 的操作详情，有来源时给「查看原件」。无案件关系不应被禁点。已完成或取消后从所有在办视图消失。

**实现与口径**　沿用 `GET /api/dashboard` 的 `standaloneTodos:StandaloneTodoRecord[]`，不再单独拼一份列表。`W/scheduleProjection.ts` 的 `projectSchedule` 增 `standaloneTodos` 入参、`source='standalone'`、`kind='standalone_todo'`、原项 `standalone`，ID 用 `standalone:<id>`。`W/scheduleCalendar.ts` 的案件集合仍按逾期、未来及确有值的无日期节点合并，不二次叠加 `hearingSchedule`。`C/TodayDashboard.tsx`、`C/TeamSchedulePage.tsx`、`C/DashboardMiniCalendar.tsx` 所有点击分派按 source，替换仅靠 caseId 的禁用和跳转。团队未配置也保留未立项池。

- 本地/共享与未立项仅取 `pending`，团队使用 `isTeamTodoCurrent`，冲突另列核实，不按标题或人名去重。复用服务端已确认的庭期去重规则。投影内同源同 ID 只显示一次，不同来源同名同刻都在。无归属未立项独立列，不分给默认人员或并入团队任务。全部视图收录，开庭/保全、团队限定筛选仅各取所需，未立项筛选显示完整集合。
- `today`、周/月锚点、逾期和同日统计统一 Asia/Shanghai。`S/workflowService.ts` 的 `localDateString` 当前取宿主本地日，限定修改 dashboard 业务日，沿用前端 `businessDateOf/businessTimeOf`，严格验证真实日历日。纯日期不漂移，带时区换算，无时刻显示「时间待定」，无日期/无效日期进「日期待核实」且不计逾期。跨日或重新可见重新取业务日。按日期、已知时刻优先、类型、稳定 ID 排序，月格溢出继续显示「另有 N 项」并可展开。
- 「今日安排」是当日全来源去重 ID 数。「逾期待办」若保留案件口径须明写「案件逾期」，未立项逾期另计。「全部逾期」才按全范围有效业务日小于今天取数。`getSameDayGroups` 按有至少两项的日期计天，`getTimeOverlapGroups` 按已知同分钟计组，分开显示「同日多项 N 天」「同一时刻 M 组」，移除两者相加的数字，不推断实际时间冲突。缺源按 05 显示「已读取 N 项」或 —。

**验证与降级**　扩 `W/scheduleProjection.test.ts`、`W/dashboardMiniCalendar.test.ts`、`W/teamScheduleFrontend.test.ts`、`T/dashboardSources.test.ts`。Chrome 固定业务日 2026-12-29，设一条本地 09:00、一条未立项 09:00、一条团队 `2026-12-28T16:30:00Z`、一条未立项仅日期。期待 4 个 ID、同日 1 天、同刻 1 组。跨宿主时区、未配置团队、同名不同 ID、无日期、已结项和缺源再测。投影失败显示明细及来源警告，保留未立项原列表，不伪造案件。

### 14　P1　未立项所有事项可操作

**复现与界面**　放入七条 pending，首页仍可先显示五条，必须有「查看全部 7 条」。在全部列表、人员池和日历详情都能对第六七条完成、延期、删除。有原件才显示原件入口。操作完成留在原筛选，重读后更新总数。第一次点删除显示「确认删除未立项提醒《标题》（日期）？收件箱原件不会删除」及「保留」「确认删除」。重开或切目标不能继承确认。

**实现与契约**　新增 `C/StandaloneTodoActions.tsx`、`W/standaloneTodoActions.ts`，从 `C/TodayDashboard.tsx` 的 `runScheduleMutation` 提取共用事务和按 ID 的同步 busy 锁。`C/TeamSchedulePage.tsx` 接同一动作，`C/StandaloneTodoDocumentModal.tsx` 保留原件查看和归档。模块 1 的 `W/api/intake.ts`、`S/routes/intake.ts`、`S/standaloneTodoService.ts` 无需新表或路由。

| 既有请求 | 预期结果 |
| --- | --- |
| `GET /api/standalone-todos` | `{items}` 仅 pending，完整列表和核查可用。同一轮看板已含全量时复用 |
| `POST /api/standalone-todos/:id/complete` | `{expectedUpdatedAt}` → `{todo}`，核对原 ID 和 done |
| `PATCH /api/standalone-todos/:id` | `{expectedUpdatedAt,eventDate}` → `{todo}`，校验真实日期、返回新版本，保留时间和既有改期记录 |
| `DELETE /api/standalone-todos/:id` | 二次确认后 `{expectedUpdatedAt}` → `{todo}`，状态 cancelled，仅取消提醒并保留来源去重记录。AI 删除仍属 07 |

400 原位纠正，404/409 读最新列表再确认，旧版本不可静默改成新版本重发。超时或成功后刷新失败标「结果待核实」或「已完成，列表未更新」，仅重查，不能因不在 pending 列表就断言是本人完成。未立项删除的取消标记不接 17 的普通节点恢复。

**验证与降级**　扩 `W/standaloneTodoApi.test.ts`、`T/dailyFlow.test.ts`，新增 `W/standaloneTodoActions.test.ts`，回归 `T/standaloneTodoService.test.ts`。Chrome 第六条延期后跨日移动，第七条取消删除再确认，核对 DELETE 为 0、0、1。另验完成、双窗旧版本和无原件。详情挂载失败仍能从首页展开完整清单。禁止回退至只能操作五条。

### 16　P1　下一节点要么完整创建，要么阻止办结

**复现与界面**　在「更多」只写下一标题「联系书记员」，点击「保存并办结」或上方对勾。应展开面板、聚焦日期并显示「已填写下一节点，请选择日期，或清空下一节点后仅办结当前事项」。未补齐前零办结请求，保留标题和备注。

| 输入 | 两处按钮的唯一行为 |
| --- | --- |
| 标题、日期均空 | 不传 `next`，允许只办结，备注可空 |
| 有非空标题，无日期或日期无效 | 阻止提交。空白字符先 trim，无效日期不得落为未填写 |
| 仅有合法日期 | 保留既有可选标题，提交前可见默认「后续跟进」或「下一次保全到期」及日期，允许改名 |
| 标题及日期齐备 | 原样带入预览和提交。过往日期提示核对，不自行改期或推算新日期 |

**实现与边界**　新增 `W/deadlineCompletion.ts`，`C/DeadlineItemActions.tsx` 统一使用。`S/routes/casesAndDashboard.ts` 在本机/共享分支之前校验 15 的 `next`，`S/workflowService.ts` 的 `completeDeadlineWithNextInTx` 同样保护非 HTTP 调用。只要传 next 就必须是完整对象，日期用 `validEventDate`，类型、标准化后标题必填，时间可选且合法，禁止客户端注入其他案、其他来源操作号或不相关父节点。非法返回 400 `INVALID_NEXT_DEADLINE` 并给字段名，原节点版本不变。共享下一步只在既有总控协议能核实的范围内处理，详见 15。保全、续封只用本人填入日期，保留财产概况、保全法院、父节点与 30/15/7/1 参数。不得将保全默认值用于普通事项。

**验证与降级**　新增 `W/deadlineCompletion.test.ts`，扩 `T/dailyFlow.test.ts`、`T/workflow.test.ts`。Chrome 首页、案内分别走四行输入，含 2 月 30 日的直接请求和合法闰日，构造下一节点创建失败，核对原项 pending、无派生记录、共享模拟写入为零。无法验证时留在面板。用户明确清空下一节点后方可单独办结，放弃未存文字另按 4.3 确认。

### 15　P1　两处办结使用同一份表单和同一次提交

**复现与界面**　在首页或案内的「更多」填备注「已交原件」和合法下一节点，点上方对勾。原 `complete(false)` 只办结。改为无任何草稿时允许快捷办结。有草稿时对勾显示「核对并办结」，点击展开并聚焦同一个「保存并办结」按钮，显示备注、下一节点及影响，再点该按钮提交。折叠不丢草稿。下面的按钮直接按当前可见表单提交。两条路径结果完全相同。改期草稿未处理、已开始转日志并勾选同时办结时提示先处理该操作，不能旁路清空。

**实现与契约**　`C/DeadlineItemActions.tsx` 移除按布尔值忽略字段的路径，`W/deadlineCompletion.ts` 输出同一冻结载荷。`W/deadlineActions.ts` 保留 404/409 的区别。`S/modules/caseManagement/deadlineCompletion.ts`（新增）与 `S/workflowService.ts`、`S/routes/casesAndDashboard.ts`、`W/api/casesAndDashboard.ts` 接线。

- 沿用 `POST /api/deadlines/:deadlineId/complete`，`{expectedUpdatedAt,result?,next?:{eventType,title,eventDate,eventTime?,place?,owner?,notes?,remindBeforeDays?,propertySummary?,preservationCourt?,relatedDeadlineId?},operationId?}`，新增顶层操作号，新 UI 必传。成功 `{completed,next?,operationId?,state?,replayed?}`。新增 `GET /api/deadlines/:deadlineId/completions/:operationId` → `{state,completed?,next?,operationId}`。已提交重放只返回原回执，同号异参 409 `OPERATION_CONFLICT`，旧版本 409，缺失 404，老客户端保留已有的版本检查。
- 本地复用 `completeDeadlineWithNextInTx`，一次短事务内检查所见版本、办结、派生并写 `ux_deadline_completions`，提交后刷新台账和视图。禁止在外层事务再调用会另开事务的包装函数。核对关联项与所填日期、标题相符。重复派生命中已有记录时展示「已关联原下一节点」并列 ID，内容不同要求核对，不能报新建成功。保留既有派生去重、已删除来源不复活和允许空备注。
- `S/sharedLedger.ts` 的 `changeSharedNode` 会先读、向总控写再重读。现有路由在空备注失败后可能换成「已办结」再次写。首次就确定并展示最终备注，只允许一次上游写。写前持久化 running，并按共享节点和所见版本互斥。两窗用不同操作号并发提交，仍只允许首个请求发往上游，另一窗收到 409 及有权查看的原回查入口。存在未核实写入时禁止凭过时快照再办结。写后核实实际 done、备注及有无对应下一节点。共享接口只返回 completed、没有子项 ID 或不能核实对应关系时展示「当前项已办结，下一节点待到总控核实」，标 `partial`。上游结果不明标 `unknown` 并只读回查，不凭同名同日确认。无能力提交的附加字段事先说明并阻止静默丢失。无网络事务、无自动第二次 PUT，无本地伪造共享节点。
- 同一节点跨入口互斥，按钮禁重复，冻结所见版本。成功后明确「已办结，备注已保存，已创建下一节点《…》」并可定位。没有相应结果就不显示该段。409 读取最新并保留草稿对比，404 提示不存在。受理成功后刷新失败只做刷新，缓存状态未核实前禁止再次提交。

**验证与降级**　扩 `W/deadlineCompletion.test.ts`、`W/deadlineActions.test.ts`、`T/workflow.test.ts`，新增 `T/deadlineCompletionReceipt.test.ts`。Chrome 两入口使用相同字段比对 POST 和回读，双击、两窗竞争、同号断回包各只产生一个派生项。模拟共享写已成功而 GET 失败，PUT 必须一次。回读失败可查原号及复制备注，暂停该节点再次办结。

### 17　P1　普通案件节点可恢复

**复现与界面**　办结一条普通待办、取消另一条。案内「待办事项」增加「已取消」筛选，全部、已办结、已取消相应卡片显示「恢复为待办」。点击展示标题、原日期、原状态、备注、已知派生事项或已转日志提示，确认后恢复，提示「已恢复为待办，原日志和后续节点保留」。过期日期保留并立即显示逾期，可另行改期。

**实现与边界**　`C/DeadlinesPanel.tsx` 补筛选与计数，`C/DeadlineItemActions.tsx`、`W/deadlineActions.ts` 在非共享 done/cancelled 显示恢复。沿用 `GET /api/cases/:caseId/deadlines?includeClosed=true` → `{shared,deadlines}`，`PATCH /api/deadlines/:deadlineId` 请求 `{status:'pending',expectedUpdatedAt}` 不传 result，返回 `{deadline}`。`S/workflowService.ts` 的 `setDeadlineStatusInTx` 已能保留原 result、清 completedAt、递增 updatedAt。无需新迁移。恢复不创建新节点、不撤销已生成日志或派生项、不重算日期，刷新首页、案内状态与日历。删除记录、未立项取消墓碑、已隐藏共享节点及团队事件不走该接口。共享仅引导核实总控权限，不新增远程恢复行为。

**验证与降级**　扩 `W/deadlineActions.test.ts`、`T/workflowDefectsRegression.test.ts`、`T/dailyFlow.test.ts`。Chrome 按复现操作，分别取消和确认恢复，检查原 ID、备注、关联、日志数、子项数、状态及首页出现一次。旧窗 409 不覆盖新状态，404 不复活，响应断开先读原节点。回读失败显示待核实，保留卡片，禁重复写。

### 18　P1　共享节点只从总控取日期和时间

**复现与界面**　绑定虚构共享节点，改期图标禁用但编辑可保存本地日期。统一采用 v0.193 改期按钮的产品口径。共享节点编辑中的日期和时间只读，旁注「日期、时间以案件总控为准，请在总控改期。其余修改仅影响本机显示」。首页、案内、自然语言改期预填和排期展示一致。本机节点继续可直接改期。

**实现与边界**　`C/DeadlineEditorModal.tsx` 识别 `sourceKind==='shared'` 或经服务端确认的绑定来源，payload 省略 eventDate/eventTime。`C/DeadlineItemActions.tsx`、`C/DeadlinesPanel.tsx` 继续禁改期及 AI 预填。`S/routes/casesAndDashboard.ts`、`S/sharedLedger.ts` 同时收紧路由与 `editSharedDeadline/applyOverride`，沿用 `W/api/casesAndDashboard.ts`。

- `PATCH /api/deadlines/:deadlineId/details` 允许 `{expectedUpdatedAt,title?,eventType?,place?,owner?,notes?,remindBeforeDays?,propertySummary?,preservationCourt?}`，返回 `{deadline}`。已有客户端提交与权威值相同的日期和时间可剔除后正常处理。任何实际改动，包括清空已有时间，整单返回 409 `SHARED_SCHEDULE_READ_ONLY`，不部分写。`POST /api/deadlines/:deadlineId/reschedule` 的 `{date,time?,expected}` 对共享同码拒绝。`runDeadlineMutation` 需按白名单保留新冲突码，避免沿用只返回 404 码的处理丢失原因。保留普通改期及详情编辑原契约。
- 先鉴权并校验绑定、上游版本和本地覆盖版本，401/403 不降级，版本变化 409，脱机只读。`deadline_local_overrides.patch_json` 的旧日期/时间仍在原处保留，投影时以总控为准。若有差异，`DeadlineRecord` 新增可选 `legacyScheduleOverride:{eventDate?,eventTime?}`，显示「原本机日期…，现按总控…，请核对」，禁止双计。后续编辑不得静默抹掉旧值、影响其他覆盖或复活已隐藏项。共享删除仍只隐藏本机、二次确认，不修改总控源。
- 本项约束改期和本地覆盖，不扩大共享新增、办结、取消的既有授权，也不改只读导入规则。禁止用普通节点写入口、AI 批量处理或新建同名节点模拟改期。

**验证与降级**　扩 `T/dailyFlow.test.ts` 的鉴权上游替身和本地覆盖测试，新增 `W/sharedDeadlineEdit.test.ts`，回归 `W/deadlineActions.test.ts`。Chrome 比较两种来源同一编辑器、键盘、旧 payload、日期/时间 null、历史覆盖及上游版本变化。断言共享详情与改期模拟上游写入为零，其他字段可保存，普通改期仍成功。若无法判定来源，冻结日期写并提示核对。

### 27a　P2　本轮仅澄清提醒边界

`C/DeadlineEditorModal.tsx` 录入处、`C/DeadlinesPanel.tsx` 提醒标签及 `C/DeadlineItemActions.tsx` 保全派生预览处统一说明「提前天数仅作工作台记录和查看。目前不保证桌面通知或定时推送，请另行安排提醒。」可在标签旁提供键盘可达的说明，不能只靠悬停。沿用 `remindBeforeDays` 的校验和默认值，不改计算、排序、归档、模型或消息分发。此小项只影响展示，放在 C 能同时验证现成的节点表单。

新增 `W/reminderDisclosure.test.ts`，Chrome 新建、编辑、派生后查看，检查提前天数完整回显、提示可见、未申请系统权限、未调用外部服务。若某处无法显示帮助，直接显示短句「仅记录，未承诺主动推送」。27b 属后续决策，不能将 27a 记作主动提醒通过。


## 8　D 批 · 审批、生成与补办回执

### 07　P0　让律师看清实际删除对象，一次确认最多执行一次

**复现与界面**　用替身工具提交甲案的「01/送达回证.pdf」、乙案同名文件、同名不同日期节点、一条未立项和一组跨类型删除申请。打开顶部审批及待办、日志内联入口。基线部分卡片只见内部 ID 与 JSON，点批准直接执行。整改后每张卡片显示来源、申请时间、动作、案名或「未立项」、具体对象、数量、影响和当前能否执行。第一步「核对对象」打开清单，第二步在完整摘要下点「确认将 1 个文件移至回收站」「确认删除 2 条待办和 1 条日志」等具体按钮。批量必须逐项展示，不截掉后半组，不可见项阻止整组批准。默认焦点在取消，取消不发决定。拒绝可写原因。原始参数和结果只留必要的脱敏技术详情，禁止只给编号、会话密钥、绝对路径或完整日志正文。

**接入点**　`C/AgentApprovalCenter.tsx`、`C/CaseTodosView.tsx`、`C/CaseLogsView.tsx` 及仍可达的 `C/CaseTodosLogsWorkspace.tsx` 共用新增 `C/ApprovalTargetReview.tsx`、`W/approvalReview.ts`。`S/agentApprovals.ts` 在 `withAgentApproval` 首次建单前经现有 precheck，再由新增 `S/modules/system/approvalTargets.ts` 按工具解析对象，原单与 `ux_approval_targets` 同一短事务写入。重复指纹在并发插入冲突后重读原单。保留 `S/agentApprovalExecutors.ts` 中原工具的影响摘要、版本、一次性确认、V2 和远端权限校验，核对不能让禁用工具重新可用。

| 工具及权威来源 | 必须核对的业务对象与执行条件 |
| --- | --- |
| `delete_document`，`S/routes/system.ts`、`S/caseManager.ts` | 按 `docId` 找登记和所属案、相对目录、文件名、字节数和 SHA。执行前重新校验真实路径、所属案、登记和磁盘版本。对象丢失不能用删除函数空返回报成功。展示移入回收站影响，26 未上线不许承诺界面恢复 |
| `delete_deadline`，`S/routes/casesAndDashboard.ts`、`S/workflowService.ts` | 按 `deadlineId` 反查案、标题、日期时间、状态和 `expectedUpdatedAt`，会话键为空不能省略验证。共享隐藏走原本机语义，既有 `deleteSharedDeadline` 分支也要拒绝无本人确认的代理调用，不转普通删除 |
| `delete_standalone_todo`，`S/routes/intake.ts`、`S/standaloneTodoService.ts` | `id,expectedUpdatedAt` 对应未立项标题、日期、状态。明示「取消未立项待办，保留记录」，与 14 一致 |
| `delete_case_log`、`delete_daily_case_log_item`、`delete_case_todos_logs`，`S/routes/teamCollab.ts`、`S/caseTodosLogsBatchService.ts` | 明示案、作者、日期、简题、是否团队记录、取消条目或删除范围。`validateAndBuildDeleteSummary` 产出 `items`，路由另附 `logTargets`，两者保留并增加每个节点的所见版本。`executeDeleteCaseTodosLogs` 在写入事务内校验全体 ID、案和版本，不得现场用最新版本替代、跳过缺失项或混入同案其他记录。批次回读逐个比对 `deletedDeadlineIds,deletedLogIds`。禁止让远程确认、旧链接或 426 降级绕过 V2 |
| 移出、批量移出、删除登记、解除排除、合同清理、身份变更等既有执行器 | 展示逐案名称、登记或文件影响、所见版本及原有影响清单，逐项保留 `impactDigest` 等原确认要求。只展示安全的目录标识。工具没有足够可靠的解析器则显示「无法核实对象，不能批准」，保留拒绝和回原案人工核查 |

**07.1　展开实际影响范围**　`S/workflowService.ts` 的 `deleteDeadlineInTx` 对同 `hearingEventKey` 的庭期会同时处理多条记录。将同一筛选抽成只读影响清单函数（新增），先展示包括关联行在内的标题、日期、案名和数量。单条、批量都按完整集合和各自版本生成摘要，写事务内重新求集合，比对后执行，核对 `deletedIds` 并在批内去重。任何增减、失权或改版均整笔拒绝，不能事后才发现多删。`C/DeadlineItemActions.tsx` 复用原确认面板。

**07.2　人工入口与批量契约**　新增 `POST /api/deadlines/:deadlineId/delete-preview`，由 `S/routes/casesAndDashboard.ts` 和 `W/api/casesAndDashboard.ts` 接入。只读核对 `{expectedUpdatedAt} → {targets,targetDigest,confirmationToken,expiresAt}`，令牌绑定主体与对象、单次有效，冲突 409、失权 403、对象缺失 404，共享项只返回本机隐藏影响。原 `DELETE /api/deadlines/:deadlineId` 人工请求在所见版本外加 `confirmed:true,targetDigest,confirmationToken`，保留 `DeadlineDeleteResult`。代理删除只建审批，禁止代理生成或借用人工凭证。原 `POST /api/cases/:caseId/todos-logs/delete` 扩 `CaseTodosLogsDeleteInput`，增加 `deadlineTargets?:[{deadlineId,expectedUpdatedAt,targetDigest,confirmationToken?}]`。人工请求逐项绑定有效核对结果，代理提议由后端核验并冻结真实集合及版本，仍需本人到审批处看完整清单。日志沿用原所见版本和一次性确认。扩该请求的可选 `operationId`，新代理调用须首次冻结并保留，按同一批次号与日志 ID 稳定生成或复用 `logTargets` 操作号，不能每次生成新随机值改变同一审批指纹。`packages/legal-mcp/src/index.ts` 的 `request_delete_case_todos_or_logs` 同步扩展并转发该字段，固定案件校验、45 秒请求超时与不带人工头保持。按案、批次操作号和原目标绑定申请，旧调用缺号时仍可申请，按原目标及版本稳定去重并返回原单供核实，不得代为批准。原路由继续返回 409 `{code:"APPROVAL_REQUIRED",approvalId,risk,items,error}` 或获准后的 `{ok,caseId,deletedDeadlineIds,deletedLogIds}`。人工旧请求缺必要确认返回 409，已有 426 条件保留。审批所见对象或状态不符时，受影响的请求一次都不能执行。

**07.3　审批接口与并发**　扩 `P/types.ts` 的 `AgentApprovalItem`、`S/routes/system.ts`、`W/api/system.ts`，执行以下协议。

1. 保留 `GET /api/agent-approvals?status=pending` 等过滤和 `{approvals,pendingCount}`，加可选 `summary,executionState,canReview,blockedReason`。新增 `GET /api/agent-approvals/:id`，授权后回 `{approval,targets:[{kind,id,caseId?,caseName?,title,date?,relPath?,version,impact}],targetDigest,canApprove,blockedReason?,confirmationToken?,expiresAt?}`。按服务端冻结对象和现状比对，只在可批准时提供短效、绑定本次桌面会话和摘要的一次性凭证，内存保留、禁缓存、失效重看。`targetDigest` 绑定审批 ID、工具、原指纹、逐项对象、作用范围和版本，不接受前端自报名称。老单无可信快照时只读或拒绝，重提须经原工具按新的明确意图重新建单，不能重置既有拒绝。
2. 现有 `POST /api/agent-approvals/:id/approve` 请求增加 `{confirmed:true,targetDigest,confirmationToken,decidedBy?}`，仍回 `{result}`，追加 `executionState,replayed?`。`POST /api/agent-approvals/:id/reject` 沿用 `{decidedBy?,reason?} → {ok:true}`。服务端核验桌面会话、可见范围及权限，`decidedBy` 只作显示。仅静态直连头不能签发凭证、决定审批或绕过闸门删除。`S/localApiGuard.ts`、`W/api/client.ts` 同步保护决定、预览和人工删除路径，代理只可申请。现有人工作业仍经本人核对及二次确认。缺确认、过期或对象变化返回 409 `CONFIRMATION_REQUIRED / APPROVAL_EXPIRED / TARGET_CHANGED`，权限变化 403，未找到 404，均零执行。批准时重跑原权限及高危策略，禁止普通用户更换工具或参数。新错误须在所属路由显式映射，避免既有全局审批错误处理把 409 改成 403。
3. 审批状态 `pending/approved/rejected/expired` 和执行状态 `unclaimed/executing/committed/blocked/unknown` 分列。以审批号为执行键，在短事务内条件更新待审状态、占用执行权、核销凭证。拒绝和批准只能有一方成功。`approveAgentApproval` 和工具再次调用 `withAgentApproval` 共用判定，去掉两条「approved 缺 result_json 就补执行」的路径。只有本次取得占用的线程调用 `runAndRecord` 一次。执行器最后一刻再次核版本，文件按对象串行，跨系统不持 SQLite 长事务。已完成仅向授权调用回原结果，进行中 409 `APPROVAL_EXECUTING`，执行后断电、部分成功、旧已批无回执均 409 `APPROVAL_RESULT_UNKNOWN`，显示「已批准，执行结果待核实」。禁止抢占超时执行权或重跑整组。可由原操作号与真实目标核实才补记结果。通知独立，通知失败不改变原回执、不重发工具。
4. 审批列表、数量、决定结果分别记录读写状态。决定后刷新失败保留决定回执，重新打开只查原单。任务入口沿 09、10 精确关联，跨案、换人、过期均销毁旧确认态。回退时禁用不能验证的批准入口，保留只读核实与拒绝，不能恢复旧的无结果再执行路径。

**自动化与 Chrome**　扩 `T/agentApprovals.test.ts`、`T/caseTodosLogsWorkspace.test.ts`、`T/logGuardsV2.test.ts`、`T/dailyFlow.test.ts`、`W/deadlineActions.test.ts`，人工成功夹具改用隔离会话和真实确认，补同一庭期多登记、预览后新增关联记录和批量重叠目标，原静态头单独作拒绝组。扩 `packages/legal-mcp/src/index.test.ts` 对照有号、无号、重放及异案拒绝，验证工具只能发起审批。新增 `T/approvalTargetExecution.test.ts`、`W/approvalReview.test.ts` 覆盖缺对象、同名异案、改名换内容、批准与拒绝竞态、重复工具请求、执行后断回包、通知替身抛错、旧单和被接管对象。Chrome 分别从全局、待办、日志打开同单，两窗竞点并刷新。第一步、取消、过期和错版本均零副作用，合法二次确认最多一次，逐个核对模拟文件和行，决定后不能误显示未批准或已执行全部。

### 08　P0　已生成文件与列表刷新失败分别处理

**复现与界面**　甲案选两项虚构登记证据，发送生成清单，生成 POST 成功后令文档列表 GET 失败。基线 `W/App.tsx` 将生成和刷新包在同一路径，`C/CaseCommandBar.tsx` 的 `verifyAndRetry` 只查聊天，查空后换号重走分流。期望原卡显示「证据清单已生成 · 文件列表刷新失败」，附实际文件名、「查看原文件」「刷新文件列表」。定位失败另显「暂时无法打开，重新定位」。任一后续失败都保留生成成功回执。若生成本身失去回包，显示「结果待核实」「核实结果」，禁止一键先查再写。

**命令与接口**　02 的冻结卡增加 `kind,endpointKind,requestVersion,requestBody,sourceVersions,receipt,refreshState`。新增 `W/commandReceipt.ts` 按真实分支选择回查器。聊天用 01，证据用本项，建案用 19，已有计划/日志走各自确认链。未绑定写回执的分支只提供原文和人工核查。切案后更新原卡，不打开别案的文件。原卡即使刷新或断网也不能根据当前选择重新取材或重跑分流。

- 扩 `W/api/caseAnalysis.ts` 的 `generateEvidenceList` 及 `S/routes/caseAnalysis.ts` 的 `POST /api/cases/:caseId/export/evidence-list`。保留 `{title?,entries?,documentIds?}`，新 UI 必传 `operationId`，有明确所见版本时增 `sourceVersions?:[{docId,sha256}]`。旧 `packages/legal-mcp/src/index.ts` 等无号调用保留原兼容路径，不能进入自动核实重发逻辑。合法成功保留 `{document,entries}`，新增 `operationId,state:'committed',receipt:{caseId,documentId,relPath,sha256,sizeBytes,entryCount},replayed?`。有号请求在重新解析当前案卷前先核验原操作和原请求。规范化摘要保留数组顺序、原始选择、手填字段和版本，缺省选择另存当次解析的材料快照。禁止同号跨案、改标题、改材料或换条目。
- 新增 `GET /api/cases/:caseId/export/evidence-list/operations/:operationId` → `{operationId,caseId,state,receipt?,artifactState?,errorCode?,canRetry}`。仅读，不生成文件或重跑工具。未见记录 404 `OPERATION_NOT_FOUND` 仍待核实，异案/越权不可见。进行中只轮询，重复 POST 409 `OPERATION_IN_PROGRESS`，同号异义 409 `OPERATION_CONFLICT`。保留原 400 和登记版本冲突响应。回执后文件被移动、修改、删除时分别标识当前可达、内容变化、缺失或无法核实，仍保留历史生成事实。`canRetry` 仅在确证未发布、原请求及来源仍有效时为真。
- 新增 `S/modules/caseAnalysis/evidenceOperations.ts`，改 `S/docxExporter.ts` 的 `exportEvidenceList`，保留 `S/modules/caseAnalysis/evidenceRegistration.ts` 的 `prepareEvidenceList/verifyBeforeWrite` 与 `S/evidenceListRules.ts` 的原编号、来源、页数覆盖、证明目的和路径语义。操作状态 `preparing → publishing → committed`，未发布且确认失败可 `not_applied`，任何不能证明的中间态进入 `unknown`。原请求重试仅由用户再点，原号原载荷加传输控制 `retryConfirmed:true`，不计入业务摘要，条件更新未执行状态并递增 attempt。源版本变更先对比，新版本需要另行明确发起。

**文件与库的中断边界**

1. 短事务争取 `ux_evidence_operations` 唯一键，锁定材料、案与输出配置。渲染在事务外执行。校验原件、生成字节和摘要，确定安全的相对路径及登记号，持久记录目标、长度、SHA、发布阶段后才可发布。保留 `05_办案工作底稿/01_证据目录与清单` 的现有命名和同名保护。禁止只检测文件名再无条件覆盖。使用目标文件系统支持的排他发布，临时文件不可被监视器当成成品，不支持安全发布时中止，原件不变。
2. 发布后回读字节，事务内用 `S/db.ts` 的 `withDocumentTransaction` 包住 `upsertDocument`、`saveDocumentPages` 和操作回执登记，和监视器按同案路径、文档 ID 协调，禁止出现两个登记。只对首次成功发 `case_update`。事件、跳转或刷新失败不能翻转 committed。数据库与文件系统分别核验，禁止宣称二者天然原子。
3. 进程中断前已记录但可能发布，恢复时原路径、SHA、大小、登记、页和原操作标识全可核实才确认成功。只有文件或出现不一致时给「可能已写入，请核对原位置」，保留目标和原操作，禁止另起文件名再生成、覆盖、删除或跳过冲突强行登记。旧卡无号、缺冻结材料、服务器离线、权限不足时禁重试。降级时保留查询和打开已核实原件，关掉重新执行。

**自动化与 Chrome**　扩 `T/evidenceListExport.test.ts`，新增 `T/evidenceOperations.test.ts`、`W/commandReceipt.test.ts`。改 `W/commandDraft.test.ts:59,83,119`，尤其 A5 不再要求「查不到聊天任务即换新号重发」，改验按分支回查、旧卡不重做、核实零写、同号原体显式重试、迟到回执不清新字，保留双窗、中文输入法、深度思考和引用隔离。隔离 Chrome 测生成成功但列表失败、预览失败、写后断回包、刷新后核实、同号并发和改变选择。模拟发布前、发布后登记前、登记后通知前中断。对原复现断言初次生成一次、随后生成 POST 零次、聊天查询零次，一个 DOCX、一条登记、页正文与实际 DOCX 条目次序一致。未知态无第二个产物。

### 22　P1　待补办必须显示读取结果，失败只重读

**复现与界面**　暂存列表正常，仅令 `GET /api/intake/operations/pending` 失败，再换成一条成功、一条损坏的混合返回。`C/GlobalIntakeModal.tsx` 目前吞错，只有数组非空才渲染。改为常驻「待补办/待核实」区，首次显示「正在读取待补办记录」，失败「读取失败，暂不能判断是否有待补办」和「重新读取」。同主体旧数据带更新时间与失效标识，锁定补写。只有完整成功且为空才显示「暂无待补办记录」。暂存、已入卷、待补办、单步结果相互独立，失败不清掉当前选项、已入卷文档或既有回执。

**数据与恢复**　新增 `W/intakePendingState.ts`，`W/api/intake.ts` 给查询加可选 AbortSignal。开窗、恢复前台、明确重试、完成归档或补办后分别触发同一读流程，按弹窗代次及请求号处理。关窗只解绑，迟到空结果不能清掉新窗的失败或较新结果。

- `S/routes/intake.ts` 保留 `GET /api/intake/staged` 的 `{items,todoAddedIds}`。待补办 GET 沿用 `{operations:[{operationId,intakeId,caseId,caseName,docId,fileName,folderPath,updatedAt,steps}]}`，增加 `readStatus:'ready'|'partial',unreadableCount`。`S/intakeEngine.ts` 的 `listPendingIntakeCommitOperations` 当前跳过解析失败和结构错误，新增同模块带诊断的读取函数，保留原数组入口供旧调用。逐条验证索引操作号、记录形状、步骤和读取依赖。坏行不回显原文，不自动删修，正确行仍可查，显示「另有 N 条记录无法核实」。整库不可读返回 503 `INTAKE_PENDING_UNAVAILABLE`。旧响应缺完整性字段可显示已知项，不宣告完整为空。
- 保留 `P/types.ts` 的 `IntakeCommitStep` 及原日期核实逻辑。按 `operationId + stepId` 展示文件、开庭、保全、上诉各步。`committed/reused/already_exists/not_selected/not_applicable` 不再写。已登记但 `dateStatus=needs_review` 且原节点仍待办且日期未改时给「核对原提醒」，不再新增。`unknown/needs_review` 给核对入口，未知文件步可用原路由只核验已入卷原件、恢复本地回执及展开冻结步骤，不写第二份文件。仅原件核验通过、冻结计划确认未执行的本地 `not_applied` 提醒可显式「补办此步」。不推算送达日或期限。
- `POST /api/intake/operations/:operationId/steps/:stepId/retry` 维持无业务请求体和 `{ok,operationId,stepId,state,step?,steps,message?,error?}`。沿用 `retryIntakeCommitStep` 操作级串行锁和原件 SHA 核验，服务端同样拦截待人工核对的写入。共享总控未知不补发。200 且 `ok:false` 也显示待核对。对 404、断回包、失权、原件变更只核实，不整单再归档，列表失败不能覆盖已收到的步骤回执。无新增库表。

**验证与降级**　扩 `T/intakeCommitSteps.test.ts`、`T/intakeStaging.test.ts`、`W/intakeCommitStepsFlow.test.ts`、`W/intakeStagingFlow.test.ts`，新增 `W/intakePendingState.test.ts`。Chrome 测仅待补办失败、仅暂存失败、两项均空、损坏一行、旧请求迟到、关窗重开、补办成功后刷新失败、共享返回 200 待核对。点击重新读取只发 GET，原步骤至多一次有效写，已入卷文件数不变。缺可靠状态时保留可读项和核对提示，停用补写。

## 9　E 批与后续产品设计 · 本轮不实施

以下内容是后续立项的开发契约。Kimi 只需保证 A–D 的兼容性，本轮不为后续事项增加占位按钮、新表或后台进程。后续实施由协调者另行安排，并核对本节前置条件与第 13 节的产品决策。

### 23　P2　从案内返回原搜索、排期日期与滚动位置

**情景与结果**　首页按案由关键词和承办人筛选后滚到第三屏，进甲案历史会话看第二份文件，快切乙案，按浏览器后退或「返回上一步」。应依次回甲案原页签、原会话和已登记文件，再回筛选、列表锚点和焦点。另一条路径从非本周的周视图进案，返回原周、原筛选和原日期。保留明确「回工作台首页」直达。前进不重新发指令。

**设计**　依赖 03、12、21。新增 `W/workbenchNavigation.ts`、`W/useWorkbenchHistory.ts`，在 `W/App.tsx`、`C/TopBar.tsx` 接线，`C/CaseCardGrid.tsx`、`C/TodayDashboard.tsx`、`C/TeamSchedulePage.tsx` 支持受控恢复。内存保存当前主体的 `{entryId,index,viewMode,caseId?,tab?,channel?,threadId?,docId?,page?,anchorId?,offset?,focusKey?,search?,status?,category?,attorneyQuery?,schedule?}`。排期保存 `scheduleDetailOpen,scheduleTab,selectedCalendarDate,calendarMonthAnchor,viewMode,typeFilter,weekAnchor,monthAnchor`，日期存当地日历值。列表变化先按对象锚点再按滚动偏移恢复，卡片已消失回最近有效项，提示「原位置已变化」。文件默认只读，不恢复批量勾选、写授权或确认态。

- 取完 `W/api/client.ts` 的启动票据并清除启动片段后再接管历史。`history.state` 只留版本、索引与随机定位号。打开视图用 push，连续输入、滚动和同项刷新用 replace。浏览器前进后退经过 03，取消离开须恢复原历史索引，抑制重复回调，不能卸载旧编辑器或增加循环历史。案、页签、线程和文件按顺序鉴权读取，沿用 `W/caseWorkspace.ts` 和 12 的旧页签兼容。
- 默认同窗口同主体恢复完整位置，刷新后只恢复可重新鉴权的非敏感 ID 偏好。无内存映射时不猜检索词、案名或路径，给「原位置已失效」和首页。检索词、滚动内容、凭证及案卷路径均不写 URL 或长期存储。换人、退出、撤权即失效。无新 HTTP 或库迁移。
- 新增 `W/workbenchNavigation.test.ts`，回归 `W/caseActivation.test.ts`。Chrome 测搜索、跨周、前进后退、脏编辑拒绝离开、删除目标后返回、刷新、切人及地址栏。检查不跨案、不重放写请求。关闭历史接管时保留 12 与离开守卫。

### 24　P2　统一查看本人、协作、AI 与待确认事项

**情景与结果**　给同一律师设置案件待办、未立项、团队和文件夹任务各一，人员页能看到其中两项，另有运行中 AI 和待审单。顶部新增「我的工作」侧栏，按「我待办」「协作中」「AI 执行」「待我确认」分组，另列「未分配/归属待核实」，可按成员、来源、案件、日期筛选。显示谁处理、截止日、来源状态及「去原处办理」。人员页重复出现的事项只算一次，AI 与审批各保留自己的计量单位。

**来源契约**　依赖 05、06、09、10、11、23。新增 `C/WorkOverview.tsx`、`W/workOverviewProjection.ts`，通过各模块既有客户端和 A、D 的受保护读接口消费以下七类入口。先限定可见范围，再投影 `{source,scopeKey,entityId,caseId?,assigneeKey?,title,dueAt?,sourceStatus,state,asOf,link}`。首版不加跨模块写接口或总表。

| 对应入口 | 读取与去重规则 |
| --- | --- |
| 案件待办 | 已授权看板数据及选案 `GET /api/cases/:caseId/deadlines?includeClosed=true` 的 `deadlines`，沿用 06 来源 ID 与状态，已结项另筛 |
| 未立项 | `GET /api/standalone-todos` 的 `items` 只有待处理，和看板按同一 ID 去重，不推断已办历史 |
| 团队任务 | `GET /api/team-todos` 的 `activeItems/historyItems/currentOperator/issues`，保留 `C/TeamTodoPanel.tsx` 的冲突和离线提示 |
| 人员任务安排 | `C/TeamSchedulePage.tsx` 作为前述来源的人员维度，提供定位，不能复制出另一条任务 |
| 文件夹协作 | `W/api/teamCollab.ts` 按已授权、用户选定的案件读 `GET /api/cases/:caseId/folder-collab` 的 `todos,degraded,issues,readAt`，保留会话与根版本校验，跳 `C/FolderCollabPanel.tsx` |
| AI 执行 | 09 的任务概览，按 taskId 定位，运行与已完成状态独立于人工待办 |
| AI 待审 | 07 的可见审批及 09 概览，按审批 ID 合一。只有本人有决定权才列入待我确认 |

同标题、同姓名、同日期不构成同一对象。不能以当前署名推定所有未立项均属本人。无稳定映射进入待核实组。不得自动遍历所有团队目录或替用户同步。窗口标明「已读取 X 个来源，文件夹协作仅含所选案件」，未读、分页未尽及降级来源不得报全局零事项。办理后向原来源回读，切换主体丢弃旧投影。新增 `W/workOverviewProjection.test.ts`，Chrome 对账七入口、同名不同人、无绑定、撤权、部分失败和 23 返回。首版只读，可关入口，原七处照常工作。

### 25　P2　独立归档案件库及按号重开

**情景与结果**　在办、结案待归档、已归档、已排除各一。首页与快切维持 `W/mainCaseList.ts` 的原筛选，另加「归档案件库」入口和「去归档库查找」。默认只列有权访问、非排除、`workStatus=archived` 的案件，支持案名、案号、承办人搜索。选中才展示归档编号、时间、位置、只读快照、核验状态及「重新开启」。不把已排除、移出或临时项目导回。

**设计**　依赖 23 和归档权限确认。新增 `C/ArchivedCaseLibrary.tsx`、`W/archivedCaseList.ts`，复用 `W/api/casesAndDashboard.ts` 的 `GET /api/cases → {cases}`、`GET /api/cases/:caseId/formal-archive → {checklist,latestArchive}`。`CaseSummary` 无归档编号与时间，禁止按更新时间伪造。首版编号在详情显示，如需全库按编号查询，后续由 `S/routes/casesAndDashboard.ts` 用 `S/caseArchiveService.ts` 在授权过滤后补充可选 `archiveNo,archivedAt` 到 `P/types.ts` 的摘要，不逐案并发拉全文。无新表。

抽取 `C/CaseInfoPanel.tsx` 现有重开交互到新增 `C/ReopenArchiveDialog.tsx`。本人核对案名、原归档号，输入原因再确认，冻结 `POST /api/cases/:caseId/formal-archive/reopen` 的 `{archiveNo,reason,operationId,confirmed:true}`，回 `{caseId,archiveNo,archivedAt,checklistDigest,record,profile,replayed?}`。沿用 `reopenCaseArchive` 版本与操作号校验。成功回读 `record.status=reopened` 和 `profile.workStatus=active`，旧快照只读，主列表可见，不自动搬文件、改待办或重做归档。403 只读或遮蔽，409 重新核对编号，断回包重读两处并查原操作，无法确认显示待核实。老记录无快照或编号不符只允许人工核对，禁止普通状态 PATCH 绕过。

扩 `W/mainCaseList.test.ts`、`T/caseArchive.test.ts`、`T/archiveStatusGuard.test.ts`，新增 `W/archivedCaseList.test.ts`。Chrome 测四类样本、重复同号、异号并发、重开后再归档、离线和旧快照。降级为只读详情，不动原重开服务和旧档。

### 26　P2　按案浏览回收站，原件可核实时恢复

**情景与风险**　从 `C/FolderTree.tsx` 选择虚构 PDF，经本人二次确认移入回收站。基线 `S/caseManager.ts` 的 `deleteDocument` 用唯一文件名移到 `.litigation_index/trash`，再删登记，文件原本缺失也可能继续删登记。旧文件名不足以还原原目录、权限和版本。后续在案内新增「回收站」，列原文件名、原相对位置、时间、大小、校验结果、「查看恢复位置」和「确认恢复」。只支持恢复，不提供永久删除、清空或自动清理。

**前置与写前清单**　依赖 07、08 和本机/同步盘处理策略获确认。新增 `S/modules/system/documentTrash.ts`、`C/DocumentTrashPanel.tsx`。按 4.1 在 `S/db.ts` 末尾追加本机表 `ux_document_trash(trash_id PK,case_id,doc_id,source_rel_path,trash_rel_path,sha256,size_bytes,metadata_json,deleted_at,state,version,delete_operation_id UNIQUE,restore_operation_id UNIQUE 可空,restore_rel_path?,receipt_json?)`。仅保存恢复所需登记元数据，无原件副本、同步清单或完整索引。人工 `DELETE /api/documents/:docId` 增所见版本、操作号和确认后接入同一服务，审批沿用 07 的原单与确认，不漏执行器。`pending_move → trashed → restoring → restored`，不一致转 `needs_review`。移动前有持久清单、真实文件和 SHA，移动后核实目标再撤登记。源失踪、权限变化或目标占用不得报告成功。崩溃后按两侧字节、登记及操作号核对，禁止猜测、自动再移或自动删重。

**拟新增接口**　`S/routes/system.ts`、`W/api/system.ts` 均按案验权。以下均需受保护桌面会话，操作号绑定案、条目、版本与选定目标。

| 请求 | 响应及边界 |
| --- | --- |
| `GET /api/cases/:caseId/trash?cursor=…` | `{items:[{trashId,fileName,originalRelPath?,deletedAt?,sizeBytes?,state,version,canRestore,reason?}],nextCursor?,readStatus}`。旧无清单仅标「历史文件，原位置待核实」，不由文件名推案、伪造路径或直接恢复 |
| `POST /api/cases/:caseId/trash/:trashId/preview` | `{version,targetFolderId?} → {targetRelPath,conflict,canRestore,previewId,expiresAt}`。原目录缺失时用户从有权目录重新选择，同名时给可见候选新名再确认。只接受受控目录 ID，绝不覆盖 |
| `POST /api/cases/:caseId/trash/:trashId/restore` | `{version,previewId,operationId,confirmed:true} → {state,documentId,relPath,sha256,replayed?}`。同号同目标回原结果，变更 409，越权 403，原件缺失 404，磁盘不可用 503 |
| `GET /api/cases/:caseId/trash/:trashId` | `{item,restoreOperationId?,receipt?}`。断回包先核实，未知则锁后续写 |

执行前再次校验案件根身份、真实路径边界、每层符号链接、跨卷、NFC 与大小写冲突、内容指纹、离线和写权限。禁止对同步冲突副本、未验证共享目录或不支持排他移动的位置写入。恢复后读回并按 `previewOnly: true` 登记，只在无冲突且可证明同一对象时复用原 ID。否则保留原 ID 映射并提示引用待复核。绝不自动恢复旧证据认证、解析文本、OCR 或外部发送。部分失败留清单与两侧原物，先只读核对。

新增 `T/documentTrash.test.ts`、`W/documentTrash.test.ts`。隔离 Chrome 测二次确认取消、同名、旧文件、跨案、路径替换、两窗并发、移动前后断电、恢复后断回包，验原件 SHA、唯一登记、无覆盖、无额外解析。降级只读，未决清单留存且禁止旧入口绕开。

### 27b　P2　后续主动提醒机制

**决定点**　27a 已说明现状。若用户选工作台内提示，首版只在授权工作台打开时计算，不承诺后台进程、关机送达、微信、短信或系统通知。需先确定收件人、时区、每天展示时刻、错过后是否补显、提前 0 天和无日期事项语义。建议按上海自然日、当日首次打开或跨日刷新时重算，提前 N 天起至到期日每天一项，逾期另列。只消费已录入的日期，绝不推算法定期限。

**后续方案**　依赖 05、06、17、18。新增 `W/reminderProjection.ts`、`C/ReminderInbox.tsx`，接入 `C/TodayDashboard.tsx`。以有明确 `remindBeforeDays`、有效日期、仍待办、授权且来源可信的节点为适用集合。显示案名、事项、到期日、记录依据和「查看原节点」「今天已读」。未配置不纳入且说明范围，来源失败标陈旧，改期、恢复或参数变化产生新版本，取消和办结停止提示。无负责人不得自行给全员发消息。

若需跨窗口已读，拟在 `S/db.ts` 末尾按 4.1 追加 `ux_reminder_reads(scope_id,source,entity_id,version,business_day,seen_at)`，前五列联合主键。拟在 `S/routes/casesAndDashboard.ts`、`W/api/casesAndDashboard.ts` 加 `GET /api/dashboard/reminders?day=… → {day,asOf,sourceStatus,items}` 及 `POST /api/dashboard/reminders/seen`，体 `{source,entityId,version,day}`，回 `{seenAt}`。后端重验权限和版本，冲突 409 后刷新，失败不消项。已读不办结。新增 `T/dashboardReminders.test.ts`、`W/reminderProjection.test.ts`，Chrome 用跨午夜、月末、时区、休眠、改期、双窗和来源失败对账，验证无外发。回退只保留 27a。选系统级通知另立需求，明确授权、撤销、锁屏隐私、去重、错过补发、失败反馈及送达证据后再做。

## 10　给 Kimi 3.1 Pro 的执行清单和验收门禁

### 10.1　开工和隔离

- [ ] 记录实际分支、`git rev-parse HEAD`、`git status -sb`、本轮允许文件与他人改动，复核第 1 节必读材料。基线若变化先作差异对照，不对其他人的文件执行还原、覆盖或清理。只改 A–D 的必要代码、对应测试及隔离脚本。既有功能不能因新入口替换而消失。
- [ ] 先建仅含允许源码、模板、测试夹具和离线依赖的隔离验证副本，含共享包、MCP、协作端、vendor 测试与必要项目标识。核对与工作树待验代码内容一致。`S/config.ts` 会从工作区根加载 `.env`，故副本排除真实 `.env`、私有配置、数据库、日志、扫描结果、同步目录、案卷和旧构建。子进程按白名单给环境，既不输出也不复制宿主密钥。
- [ ] 每组使用新建空私有临时目录，分开设置 `HOME`、`CASE_STORAGE_ROOT`、`WECHAT_CHANNEL_DATA_ROOT`、`TEAM_TODO_DATA_ROOT`、`KINGLEX_DATA_ROOT`、`LOCAL_SKILL_DIRS` 及 Chrome Profile。明确 `KINGLEX_ENABLED=0`。根目录按真实路径核验，拒绝链接逃逸、用户真实目录、同步目录及默认回退。所有案件、文档、数据库、作者、总控、日志、回执均合成。拒绝外网及真实内网，只放行本测试创建的回环服务。禁用宿主浏览器配置、真实 dsh、模型、OCR、微信、金助理、云盘、远程协作及系统通知。
- [ ] 新增 `B/test-workbench-ux-remediation.mts`。参考 `B/test-chat-lifecycle.mts` 的 `EXPECTED_CASE_ROOT`、`CHROME_PATH` 与独立 Profile 校验，补充父目录和空目录检查。参考 `T/chatCancellationRoute.test.ts` 先设环境再动态导入 `S/index.ts` 的 `createApp`，通过 `S/dshBridge.ts` 的 `__setDshHarnessFactoryForTests` 仅在测试进程注入可暂停、计数、心跳、异常和结束的替身。禁止添加业务环境可开启的测试后门。使用已构建前端与同版本服务、真实 HTTP、SSE、临时 SQLite 和模拟上游，禁止只模拟 UI 成功。限定 `127.0.0.1` 随机空闲端口，拒绝 3090，先校验临时端口 `GET /api/health` 的 `storageRoot` 完全匹配、首页及其资源为本次版本再发业务请求。
- [ ] 用 `playwright-core` 和全新 Chrome 实例。一次性票据只通过隔离测试进程和页面引导换取 Cookie 与 CSRF，同会话竞争做同一上下文双标签，跨主体测试模拟切换、撤权及不同上下文。凭据不进命令行、截图、追踪、报告或共享日志，私有临时目录 0700、必要临时日志 0600。存证仅含虚构对象和脱敏的请求计数、时间、状态及摘要。收尾只关本脚本拥有的浏览器和进程。安全前提不满足时中止受影响实验并标未测，其他可隔离项继续。

### 10.2　实施次序

- [ ] **先改验收口径。** 对第 2 节逐条建立「基线可复现 / 静态风险 / 已有能力」记录。先让目标行为测试在基线上合理失败。把 `W/chatStreamLifecycle.test.ts`、`W/apiStreamChat.test.ts`、`W/rectifyBatch4.test.ts`、`T/taskCenterR20.test.ts`、`W/commandDraft.test.ts` 的相反断言按 01、10、11、08 改写为可执行场景。重点反转 `apps/web/src/chatStreamLifecycle.test.ts:11` 的切页签即中止断言。`T/dailyFlow.test.ts` 对共享隐藏的成功组必须具备桌面会话、模拟总控授权、影响清单和本人确认，另设无会话拒绝组。保留对原上游 401、403、409、只发 GET 和未修改总控的校验。保留成功、拒绝、隔离、旧版本及错误提示用例。源码正则只能补充结构约束，不能靠改注释、吞错、跳过或放宽断言过关。
- [ ] **共用基础。** 先定 `P/types.ts`、操作号与私有范围、`S/db.ts` 末尾迁移、服务端验证和 `W/api/client.ts`，再写 `W/readState.ts` 及 4.3 最小冻结能力。先跑空库、仿旧库、二次启动、备份失败、两主体、无权限和旧调用兼容组。
- [ ] **A。** 先 `S/routes/system.ts`、`S/workflowService.ts` 与执行服务，再改客户端流、任务仓库、`W/App.tsx`、办案和两个副驾驶，最后顶部和任务页。按第 3 节顺序完成 01、10、02、21、12、09、11。核对任务、消息、引擎、审批关联、未读及停止证据。
- [ ] **B。** 先私有草稿和离开守卫，再接预览、预填、分线程输入、向导及资料条件写。按 03、04、13、19、20 覆盖每一条退出路径。核对已有文档备份、真实保存内容与未提交文字分别落在正确位置。
- [ ] **C。** 先服务端来源和业务日，再做统一投影、四处展示、未立项复用及办结事务，最后恢复、共享日期锁定和提醒说明。按 05、06、14、16、15、17、18、27a 做同源 ID 对账。复核 `B/test-dashboard-mini-calendar.mts` 原日历点击假设与 v0.193 实际交互的差异，按现版真实入口验证。`B/test-universal-input-schedule.mts` 的图标和改期验收予以保留。旧脚本仅在满足 10.1 后使用。
- [ ] **D。** 先限制不安全审批和未知结果重发，再接 07 快照与执行占用、08 文件回执及 22 分步诊断。复跑 A 的任务定位与旧卡、B 的过期草稿与脏预览、C 的节点删除和列表故障。
- [ ] **每批结束。** 运行对应条目全部新旧测试、构建相关包并跑本批 Chrome 正向、失败和回退路径。第 3 节证据不齐不能标通过。批间若发生接口变更，回跑之前所有使用该接口的用例。只做 27a，不提前实现 E 批。

### 10.3　必跑命令和浏览器证据

在 10.1 核实后的验证副本根目录执行。以下定向命令示范如何复跑关键契约，完整定向集以各编号正文为准。浏览器脚本是本轮新增交付，启动前由夹具提供经校验的 `EXPECTED_CASE_ROOT`、独立目录和 Chrome 位置。

```sh
pnpm --filter @litigation/shared build
pnpm --filter @litigation/server exec tsx --test src/tests/chatCancellationRoute.test.ts src/tests/taskCenterR20.test.ts src/tests/commandOperation.test.ts
pnpm --filter @litigation/web exec tsx --test src/chatStreamLifecycle.test.ts src/apiStreamChat.test.ts src/commandDraft.test.ts src/rectifyBatch4.test.ts
pnpm build
pnpm test:all
pnpm --filter @litigation/server exec tsx scripts/test-workbench-ux-remediation.mts
```

- `pnpm build` 必须覆盖 shared、legal-mcp、collab-server、server、web。`pnpm test:all` 必须覆盖 `pnpm test` 的 server、web、collab-server，及 `pnpm test:mcp`、`pnpm test:vendor`、`pnpm test:module7`。根脚本遇错会短路，记录首次错误并单独补跑未执行段，修复后再从头跑完整命令。报告每段退出码、通过/失败/跳过数和未覆盖原因。环境缺失标「未测」，基线已有故障须同条件对照，不得自行豁免。
- 隔离 Chrome 用 1366×768 和 1920×1080 桌面窗口，检查按钮可达、焦点、遮挡、滚动、键盘取消、中文输入和状态提示。第 5–8 节每项至少一条正向和一条失败路径，以下复合场景额外必跑。证据需包含关键前后画面、脱敏网络计数以及隔离库或文件的独立回读，三者相互印证。

| 场景 | 连续操作及通过门槛 |
| --- | --- |
| A1　十分钟后回来 | 甲案慢任务接单，回首页，切乙案处理其他事务，刷新后从任务入口再回甲案。替身保持运行，真实经过至少 600 秒再回来取进度并释放结果。记录起止时间和心跳。全程同 taskId、同原始线程、一次引擎、零取消、最终一问一答。另跑离开时已完成的未读场景。加速时钟不得替代此项 |
| A2　识别与断流 | 分别截断识别、start 前后、区域消息读取、进度和顶部刷新。再测待办切日志、重进原案、停止竞态及隔离服务中断重启。未发零聊天，接单不重做，停止只作用于目标，过期可辨，重启无幽灵运行 |
| B1　两案两窗 | 甲快捷预填、乙已有稿、甲文档未保存、日志/待办各有输入。快速切换和迟到响应后逐字回读，恢复不自动发送。向导丢回包只建一案，档案 409 留双方差异，换人看不到前人稿 |
| C1　日历与纠错 | 先缺共享、再补足，七条未立项，跨午夜团队事项，同日同刻两项。比较四视图相同范围的 ID 集和计数。第六七条可办。两处办结、缺日期、恢复、保全派生、共享改期及回读失败均符合 14–18 |
| D1　危险动作 | 取消、错目标、过期、单次有效确认、两窗并发与执行后失联逐项点验。核对审批执行次数、文件/登记/日志 ID 和未选对象完整。证据清单刷新失败后核实零重写。收件箱待补办坏行及失败均不报空 |
| 交叉回归 | 同时打开未存文档、任务完成和待审批。完成不抢焦点，待审批不自动批准。六图标、转日志去重、日志 V2 边界、客户版预览、案情候选、合同分类、旧 DOC 限制、SuperDoc 禁遥测和金助理停用仍成立。用替身检查预览无模型和 OCR 调用 |

### 10.4　交给协调者的验收记录

每项按 `编号｜基线/待验版本与改动清单｜前置夹具｜原复现｜新行为｜关键断言｜请求次数与实际副作用｜自动化结果｜Chrome 证据位置｜未测/风险｜结论` 交付。结论只能为「通过、失败、未测、仅设计」，23–26、27b 标「仅设计」。在原工作区核对 `git status -sb`、`git diff --stat` 和 `git diff --check`，未跟踪文件另列并单独检查内容与敏感信息。不得把私有日志、数据、凭据、扫描结果、依赖或构建产物加入交付。

本轮实施通过须同时满足 01–22 与 27a、原能力回归、完整构建、全量测试和浏览器门禁。未通过项保留证据并上报。协调者在复审及整改通过后，按实际最新版本排号，统一处理交接文档、索引、根发布记录、提交、合并、标签、推送、必要的本地 3090 构建重启及健康与首页资源核验。未取得对应证据不得报告已发布或已上线。

## 11　给 Antigravity 的独立复审要求

在 Kimi 交付的同一版本、全新临时根和 Chrome Profile 上只读审查。先对齐工作树内容与构建资源，再独立跑第 10 节。保留自己的样本、失败注入和回读证据，不以实施者截图、源码字符串、单次 200 或「已修复」文字代验。对全部 01–22、27a 分别给出结论。任何跨案错写、批量误删、明知缺源仍报空、确认绕过、未授权真实调用或仅靠重复执行才能恢复均阻断放行。

| 必查风险 | 最容易漏掉的反例和独立证据 |
| --- | --- |
| 01、02、09–12、21 | 用真实 socket 断开、浏览器刷新和任务页跳原案分别复验。追到执行器、注册表、原始消息与持久终态，查同号竞态、首包丢失、执行期间删线程、取消排队任务是否误停前一个、两个默认线程入口、分页漏项、旧审批误挂、旧请求覆盖新选择。亲跑 A1，核对真实耗时 |
| 03、04、13、19、20 | 枚举所有会销毁编辑器的路径，特别测自动打开成果、父级重挂载、同原文不同版本、双窗各 v1、输入法、草稿写失败、重进未发、撤权后缓存与旧本地记录归属。直接查保存副本、备份和新正文，核对真实确认次数、重复建案和 409 后重试载荷 |
| 05、06、14–18、27a | 查 200 含警告、未配置、鉴权失败、局部旧缓存、上海跨日、只有未立项、当日同刻、更多面板已折叠。对账源 ID、各视图、状态版本、下游日志和派生数。以模拟上游请求日志证明共享改期零写、办结超时无第二次 PUT。检查没有暗示保证提醒 |
| 07 | 逐条追到 `withAgentApproval`、批准路由、内联按钮、人工直连、共享隐藏、旧批量入口和执行器。测同名文件、摘要后改目标、缺少本人凭证、已批无结果、幂等回放、通知失败和 V2 接管。核实真实影响集合与展示完全一致，取消零次，合法一次，未知不补执行 |
| 08、22 | 在写文件前、发布后登记前、登记后列表前分别制造失败。比较原号、文件名、字节、登记、页正文和实际导出内容。核实卡不能只查聊天。待补办查询 503、损坏记录、共享 200 但未办、日期待确认、补办后刷新失败分别独立验收 |
| 系统回归 | 审查 `S/db.ts` 仅末尾追加、备份可读、故障零半迁移、旧数据回读、模块边界、凭据与日志、外连计数、禁用接口、超时配置和所有删除的二次确认。对比原测试是否被删弱，按旧 UI、兼容客户端与新入口各跑一次。未测真机、云端或远端能力不得写成已验收 |

输出先列阻断项，再列逐项矩阵和证据。区分真实复现、代码风险与环境未测。若原复现场景已通过但另有边界失败，分别记录。P2 后续设计本身不构成本轮缺陷，未经派工实现后续写入口须标范围偏离。

## 12　给 ZCode 的整改输入与复验规则

Antigravity 每个发现单独提供以下字段，沿用原号加子编号。多项源于同一缺陷时标关联编号，仍按每项原场景验收。

| 字段 | 必填内容 |
| --- | --- |
| 标识与影响 | 例如 `08.1`，原 P0，D 批，是否阻断，涉及 02、03，发现性质及受影响用户 |
| 定位 | 实测版本、文件路径和行号、函数、入口、API、实际副作用及失效的约束 |
| 复现 | 全新合成夹具、请求先后、故障注入点、浏览器动作、重复次数、预期和实际，标出对照组 |
| 证据 | 脱敏截图或时间线、请求次数、响应状态、原操作号、行数或文件摘要、失败断言及命令，明确未验证部分 |
| 修复边界 | 最小修复位置、禁止改变的契约、建议补测、同类入口、影响批次和通过条件 |

**示例，非新发现**　`08.1` 的复验脚本让生成成功、文档列表 GET 失败，再点「核实结果」。若出现第二次生成 POST，记录两次请求对应的操作号和实际产物，分清重复请求与重复落盘。通过条件为按原号只读核实、随后只刷新、最终一个可打开文件、一个登记、正文一致，用户新输入仍在。

ZCode 先用独立夹具复现并留下失败测试，再按最小影响范围整改。修复一项即回放该项原复现、失败边界、邻接入口及同批门禁。改了读状态、身份、操作号、DB、离开守卫或任务仓库时重跑所有依赖批次。最终重新跑 `pnpm build`、`pnpm test:all`、第 10 节全套隔离 Chrome 含十分钟场景和副作用核验。交回逐项「已修并通过 / 仍失败 / 未复现 / 未测」和新证据，未复现不得记解决。Antigravity 复核阻断项和受影响面，协调者决定集成。ZCode 不删弱测试、不擅自扩 P2、不操作真实业务环境、不提交推送或重启。

## 13　遗留风险与待定产品边界

下表为可以先行实施的默认选择和需要后续决定的范围。未另行确认时维持本轮安全边界。

| 议题 | 本轮默认与限制 | 后续需要确认 |
| --- | --- | --- |
| 后台能力 | 01 脱离网页连接，进程结束后核实并报告中断。未知工具结果不重放。没有可靠映射的旧记录保留只读 | 是否另建跨进程持久执行和人工接续机制，如何逐工具证明可重试 |
| 个人草稿 | 本机私有保存，临时会话有明确失效边界，未认证降级内存。SuperDoc 崩溃、关机及未写入的最后几次按键仍有风险 | 共用设备的独立身份、恢复凭证、保留期限和清理方式。无同意不自动归属旧稿或清除 |
| 共享日期与后续节点 | 18 以总控日期时间为准，保留旧本机差异。上游未返回下一节点唯一标识时只显示待核实 | 是否另设个人计划日期，是否扩总控回执。两者均需单独口径和接口 |
| 返回与统一任务 | 12、10 先恢复精确对象，09 只汇总 AI 与审批。23、24 仅给设计 | 是否允许跨重启保存检索条件，是否引入统一入口、本人归属及文件夹范围 |
| 归档与回收站 | 维持现有正式归档、按号重开和移入回收站路径。旧文件不能保证还原位置 | 25 的归档库可见与重开权限，26 的本机及同步目录恢复规则、历史无清单文件处理和保留期 |
| 提醒 | 27a 只说明提前天数的用途，无法保证主动送达 | 27b 仅工作台内、系统通知或其他通道的选择，收件人、时间、错过处理、送达证据及隐私 |
| 发布和验收 | 所有验收只用隔离数据。真机真实模板环境、双机同步、外部总控、真实模型可用性均不能由替身证明 | 协调者结合本轮证据另定试用和上线安排。真实外部写操作需另行授权 |

**完成定义**　律师在甲案发起任务，去乙案处理待办、保留草稿并查看原件，十分钟后能回到甲案原会话。来源缺失时看得出缺了什么，执行后能核实只做了一次，误办结能恢复，未核实的结果不会被重做。以上每个判断均须能回到对应编号的独立证据。
