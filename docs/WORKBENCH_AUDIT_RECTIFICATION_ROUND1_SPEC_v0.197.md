# 连越律师工作台 v0.196 独立功能审计与整改 Spec · Round 1

2027-01-01（Asia/Shanghai） · 面向 Claude Code / DeepSeek flash · 基线 `jvjungo-beep/skipjack`，`fb2b304b54114db6cee7f15e590528915c90a837`。文件名 v0197 为本轮交办标识，不预占发布版本。

**结论**　共 24 项，P0 4 项、P1 7 项、P2 7 项、不协调 6 项。优先处理收件箱误清与原件断链、切署名丢稿、DOCX 切换白屏。构建成功，整套自动化与真 Chrome 均未通过验收。 下述行为来自本次隔离运行。未将交接文档中的通过数移作本次结果。

## A. 范围、执行命令与实测结果

### A1. 取证口径

- 只读查验 AGENTS、AI_WORK_DISCIPLINE、architecture/modules、交接索引及 v0.194/v0.196，复核 v0.196 界面规格与旧 UX Spec 约束。单 Codex，无仓库源文件修改、提交、推送、真实服务操作。测试生成物只在工作树忽略路径及私有临时目录。
- 以下 `D` 均指 [本次日志目录](/tmp/r1v196.8CZOjMTg)，Unix 物理路径 `/private/tmp/r1v196.8CZOjMTg`，权限 0700。文件名无目录时相对 D。每项命令对应同名 `.log` 和 `.exit`。只看日志、步骤、DOM 摘要，勿复制运行态目录。下文 `C/` = `apps/web/src/components/`，`W/` = `apps/web/src/`，`S/` = `apps/server/src/`，行号固定在上述 HEAD。
- **原命令**保留实际退出码。**补跑**在工作区原目录直接装载本项目 tsx，只省略需要 IPC 的 CLI 入口，不改测试断言。**DOM 实测**是生产构建 JS 在本地离线 jsdom 29.1.1 运行 React，触发 DOM 事件，真实 Fastify `createApp().inject()`、临时 SQLite 与合成文件回读。请求状态为应用 HTTP 状态，不经过 TCP。虚拟回环 origin 仅用于同源语义，未监听。**故障注入**仅指明示的替身响应。**代码审查推断**不计入复现。DOM 可验证页面内容、控件、状态、请求及程序焦点，不能证明真实像素、点击命中、浏览器默认焦点、拖拽或 Canvas。
- 临时包装器 `run` 使用 `env -i`、独立 HOME/TMPDIR、CASE_STORAGE_ROOT、EXPECTED_CASE_ROOT、WECHAT_CHANNEL_DATA_ROOT、TEAM_TODO_DATA_ROOT、TEAM_COLLAB_DATA_ROOT、KINGLEX_DATA_ROOT、LOCAL_SKILL_DIRS、NUTSTORE_DB_PATH，模型凭据空、金助理关闭、协作 local，Corepack 禁网。补跑 `deps` 仅引入本地已装 Python 包与 artifact-tool，并预置临时同步根发现库。`baseline` 用 CommandLineTools 的 python3 和临时 HOME 下的技能空目录。运行日志经 `do` 脱敏。CLI 宿主禁止回环及管道监听，也拒绝叠加 sandbox-exec，未改宿主权限。自制 DOM 适配器拦截非本应用请求，不连接任何真实外部服务，使用合成会话和 DSH 替身。

### A2. 基线与分组

|实际命令|exit|通过 / 失败 / 取消|日志及说明|
|---|---:|---|---|
|`pnpm build`|0|5 包成功 / 0 失败|build.log。JS `index-C6IC-Df5.js`，CSS `index-CQBTdteq.css`。仅大块警告|
|`pnpm test:all`|1|0 项断言完成，入口失败|all.log。共享包构建后 `tsx --test` 创建 `tsx-501/*.pipe` 报 `listen EPERM`，后续 && 中断|
|`pnpm --filter @litigation/server exec tsx scripts/test-workbench-ux-remediation.mts`|1|0 通过 / 0 断言失败，整脚本阻断|ux.log。显式全新空目录 D/ux/root。相同 pipe 错误|
|apps/server 下 `node --import tsx scripts/test-workbench-ux-remediation.mts`|1|0 场景执行|uxNode.log。新空根 D/uxNode/root，进入 `app.listen({port:0,host:'127.0.0.1'})` 后 EPERM。独立 Profile 启动探针见 probes.log，Chrome SIGABRT，headless shell 的 MachPort 登记 Permission denied，备用 WebKit、Firefox 亦未就绪。探针记录程序自身退出 0 不代表浏览器成功|
|apps/server 下 `node --import tsx --test src/tests/*.test.ts`|1|1013 / 52 / 54，共 1119 个 TAP 项|server3.log。50 个失败明示回环 EPERM，另 2 个文件级失败 agentRunControl、chatCancellationRoute 在监听时中止，54 取消为未完成 Promise。文件中止影响分母，不能折算成与交接相同的测试数|
|apps/web 下 `node --import tsx --test src/*.test.ts`|0|547 / 0 / 0|web.log，含源码断言|
|apps/collab-server 下 `node --import tsx --test test/unit/*.test.ts test/integration/*.test.ts`|1|7 / 3 / 43，TAP 报 53 个测试|collab.log。嵌入式 PG / 回环初始化 EPERM，另有套件级报错，按末尾测试数列出|
|apps/server 下 `node --import tsx --test ../../packages/legal-mcp/src/*.test.ts`|0|6 / 0 / 0|mcp.log|
|`pnpm test:vendor`|0|Python 143 / 0，Node 1 / 0|vendor2.log|
|`pnpm test:module7`|0|入口报告 RESULT: PASS|module7.log、module7full.log，未把套件当作单元项累加|

初跑 server.log 为 980/85/54，vendor.log 为 143 项中 5 失败 9 错误。隔离 HOME 导致子进程缺 lxml、docx 及计算表依赖。补足本机依赖后 server2.log 为 1010/55/54，余下 Python 启动警告与技能路径断言在 server3 消失。上述各轮不叠加统计。宿主拒绝监听未记作工作台功能缺陷。

### A3. 额外脚本

用 `node <路径>` 运行 `scripts/smoke-{folder-collab,task-assignment-v0186,team-member-folders-v0189}.mjs`、`apps/server/scripts/test-{scan-registration-ui,todo-document-wechat-ui}.mjs`。五个均 exit 1，分别见同名去扩展名的日志。folder-collab 先通过 2 项目录隔离检查，均在随机回环监听被拒，浏览器业务断言未执行。另核查脚本清单，未启动清单见 E。

## B. 问题清单

P0 表示材料或未保存修改可能不可恢复，或常规编辑操作中断整个应用。P1 表示会误判办案状态、无法继续关键操作或存在错误处置风险。P2 为可绕行的功能和操作缺陷。不协调项均有实际冲突证据。每项末尾的测试均为**整改后需新增或更新**的验收，非本轮已修复。

### R1-01　P0 · 安全 / bug　清空收件箱会删除确认后才到达的材料

- **实测**　D/ui1/steps.log 的 `clearRace`，同目录 clear2.json、cleared.json、requests.jsonl。经万能入口暂存 2 份合成文本，点击「清空收件箱」。另一入口 POST /api/intake/stage 新增第 3 份，页面仍只见 2 份。确认之前 DELETE 为 0，点击确认后 `DELETE /api/intake?confirmed=true` 200，服务端暂存数 3→0。只在本轮虚构数据上操作。
- **现状与期望**　已存在二次点击，但动作覆盖了未曾展示的新增材料。必须只处理已核对的对象，集合变化需重新确认。正在归档的跳过项、失败项不得在界面消失。
- **根因与改动**　C/GlobalIntakeModal.tsx:737–750,975–1001 用布尔值确认并整表置空，W/api/intake.ts:228 不传对象，S/routes/intake.ts:873–878 与 S/intakeEngine.ts:1908–1918 遍历执行当下的所有合法目录并递归清理。复用现有 staged 列表，服务端生成包含稳定 ID 和内容版本的清单，展示名称、数量、占用和关联影响。确认携所见集合及版本，服务端在同一临界区复核，旧式仅 confirmed 的请求拒绝并引导刷新。变更时 409、零删除。执行仅遍历经核实的 ID，返回实际清理、保留与失败列表，前端据实合并并重读。不得接受客户端路径。与 R1-02 共用校验。
- **验收与测试**　S/tests 增 `intakeClearSnapshot.test.ts`，两入口并发新增、同 ID 内容变化、归档占用、部分 I/O 失败、取消与确认连点。Chrome 复演 2→3，旧确认不能清掉第 3 份，重新核对后仅所选项消失。模块 1，风险为旧调用方与暂存历史，联查所有 clearIntake 调用点。

### R1-02　P0 · bug / 交互　移除暂存后，仍待办的原件入口失效

- **实测**　D/ui1/steps.log 的 `link`、`clearRace`、`single`、`singleAfter`，docBefore.json、docAfter.json、singleConfirm.json。先验证批量路径，再用合成开庭解析结果替身写入临时 bundle，通过真实 `POST /api/intake/:id/todo` 建立未立项待办。原件与描述两个 GET 均 200。收件箱显示「已添加未立项待办」，单条移除并确认后两者均 404，暂存 1→0，待办仍 9 条。批量路径同样由 200 变成 404。未调用真实解析。
- **现状与期望**　确认只说移除或待办保留。办案人无法从待办再查看、下载或继续归档，可能丢失唯一暂存件。最低风险做法是待办仍依赖该件时保留原件，给出处理路径。
- **根因与改动**　S/intakeEngine.ts:2533–2589 仅记录 sourceIntakeId，S/routes/intake.ts:584–595,772–805 依赖暂存原件，S/intakeEngine.ts:1894–1918 单删、清空均未检索反向引用。复用现有待办查询，服务端在两个入口共同检查未结的真实关联与待核实操作，查不清时拒绝清理。返回稳定业务码与数量。C/GlobalIntakeModal.tsx:726–754,1384–1387,1465–1477 展示影响并引导先归档或另行处理待办。不要级联办结、取消或自动复制原件。历史断链明确提示原件不可用。
- **验收与测试**　补有一件多提醒、仅加待办后单删与清空、无关联正常移除、归档结清后重新确认、微信独立来源不误匹配。阻断后原件/描述仍 200，正文一致。模块 1，风险为误拦已结项，关联判断以真实来源和状态为准。

### R1-03　P0 · bug　切换或清除署名可直接丢掉仅在内存的文档修改

- **实测，故障注入**　D/ui3/steps.log 的 `ownerLoss`，beforeLoss.json、lost.json、reenter.json 及 requests.jsonl。署名乙打开样本.md，给草稿 PUT 注入 503，输入唯一文字，确认页面提示仅在窗口。没有其他弹窗，直接打开设置→我的署名→清除。两次 PUT 均 503，无离开选择，直接回到首页。恢复原署名重开后编辑框与原文件都只剩初始文本。此例没有点击放弃；无故障时自动保存可降低影响。
- **根因与改动**　C/WorkAuthorSettings.tsx:37–43,54–57 直接 writeWorkAuthor，W/workAuthor.ts:26–39 发变更，W/App.tsx:135–140 按作者 key 重挂整棵树，绕过 W/leaveGuard.ts:44–96。C/PreviewPane.tsx:399–426 和 W/useProtectedDraft.ts:63–86 卸载后再尝试保存不足以阻止丢稿。署名变更前在旧身份执行既有 protectDirtyPreview 与草稿检查，失败保持原选项、正文与当前页。点击清除、选择其他人、就地选择统一走同一受控入口。跨标签 storage 事件应隔离旧编辑器并暂停切换，禁止以新署名补写旧稿。保留按署名分区，不改认证协议。
- **验收与测试**　W/leaveGuard.test.ts 和 Chrome 扩展 503、409、内存稿、正常保存、保存中、取消、放弃二次确认及另页改署名。失败可原地复制或重试，成功才换人，新人看不到旧稿。MD 已复现，TXT、Word 富文本同类风险需另测。Layer 0 + 模块 3/5，关键风险为跨署名误写、丢稿和重入。

### R1-04　P0 · bug　DOCX 从原件切到正文级编辑会清空整个工作台

- **实测**　D/ui3/steps.log 的 `docx2`、D/ui4/steps.log 的 `wordEdit` 和 D/ui5/steps.log 的 `docProbe`、wordFail.json。合成有效 DOCX，打开后等原件渲染完成，在「打开方式」选「正文级编辑」（editor），非「编辑 Word」富文本模式。word-content 200，随后两次 `NotFoundError`，报无法删除、找不到子节点，根内控件归零。前两次无 DOM 跟踪，第三次透传跟踪显示原预览容器仍连接且已是带 TEXTAREA 的编辑器，随后执行 REPLACE。生产包 DOM 已复现，需真 Chrome 复验。
- **现状与期望**　一个常规切换导致整个界面消失，其他工作也中断。切换后应保留工作台、正文、编辑工具及未保存状态，预览失败应仅影响右栏。
- **根因与改动**　C/PreviewPane.tsx:200–225,251–256,501–503,580–595,638–655。两个分支复用同位置 div，预览 effect 清理时对旧容器调用 replaceChildren，误清已由 React 接管的编辑节点。为预览和编辑分支给不同 key，按文档身份隔离预览宿主。将第三方渲染放入 effect 自建子节点，清理只移除仍归自己的节点，异步渲染以实例和取消状态校验。不要靠忽略异常或强刷全页处理。
- **验收与测试**　增加实际 renderAsync 的 DOM 回归与 Chrome 冒烟。单节、两节 DOCX 等待完成后往返三次、加载中切件、快速切换及损坏文档。无 pageerror、空根或跨文件渲染，正文可编辑、保存回读与原件备份正常。Layer 0，风险为异步竞态和错误重挂丢稿。与 R1-03 共同验证离开保护，勿改 SuperDoc 遥测和登记协议。

### R1-05　P1 · bug　团队改派、办结后首页继续显示旧负责人和未结任务

- **实测**　D/ui6/steps.log 的 `teamconfig / member / createTeam / assignTask / teamState / teamRet / teamDone`，backTeam.json、staleTeam.json、freshTeam.json、requests.jsonl。临时配置甲乙两个成员，创建今日「核对合成项目」给乙，在团队排期按人改派给甲，事件写入 200，排期已显示甲，返回首页打开当日仍是乙。手动刷新后再办结，写入 200，回读 activeItems 为 0，返回首页仍有该项、今日 14 项。手动刷新才变为 13 项且该项消失。
- **现状与期望**　负责人或本人按旧日程继续处理。成功响应后，首页、月历、排期应共享已确认状态。无法核实新结果时显示上次读取时间和重试，不得展示成当前可操作状态。
- **根因与改动**　C/TeamSchedulePage.tsx:130,177,208–210,331–334,371,460 管理本页副本，C/TodayDashboard.tsx:226–231,396–402,452–471 仅传初始快照，返回直接关闭。父子刷新各有团队请求，见 D/ui1/requests.jsonl:354–361。把已确认的团队快照通过回调交给首页或共用已有加载函数，保留一处团队重读、请求序号与部分失败标志。写成功立即失效旧快照，优先使用权威回执，避免只改卡片数字或靠固定延时刷新。
- **验收与测试**　模块 2/3。补两人改派、转回、结清、返回及旧请求迟到，首页人员、数量、日详情同步，每次逻辑刷新同源最多一次请求。团队源 503、403 与本地成功分别断言，旧结果不覆盖新值。风险为离线缓存误当最新、双请求竞态和来源混淆。

### R1-06　P1 · bug / 交互　未立项事项版本冲突后仍用旧日期重复提交，刷新失败后仍可重复办结

- **实测**　D/ui1/steps.log 的 `monthAction / month409 / month503`，race409.json、team503.json、requests.jsonl:352–361。排期月历开「零散事项4」，另一个调用带版本 PATCH 将 1 月 1 日改为 2 日。原弹窗办结返回真实 409，后台重读 200，详情仍显示 1 日，再点仍 409。另一次按人视图对「零散事项1」办结 200，仅 dashboard 重读注入 503，旧事项和办结控件仍在，原冲突信息也未隔离。
- **现状与期望**　冲突后必须先展示新内容让人重核。处理结果已确认但刷新失败时，应明示已办结、列表待刷新，禁止重复执行。错误在当前操作处可见，不应让用户从遮罩后猜结果。
- **根因与改动**　C/TeamSchedulePage.tsx:129,550,672–674,1295–1299 持有选中对象快照，C/StandaloneTodoActions.tsx:31–57,68–71 从原 props 取版本。C/TodayDashboard.tsx:268–270,440–442,471,787–801 的重读结果及迷你日历同类选中逻辑一并核查。改存来源和 ID，从最新列表取值。409 时冻结按钮，刷新、显示差异并重置旧确认，允许用户重新操作。目标消失、无权或刷新失败时给出明确状态。写入与刷新分开回执，传递刷新结果，错误按事项隔离，清掉旧提示但保留未提交输入供核对。
- **验收与测试**　模块 1/2/3。补双入口并发改期、已删、跨月移出范围、409→成功、200→503→重试、403。第二次送出的只能是重核后的版本，刷新失败重试只读不重发写入。排期月历已实测，首页详情同类风险为代码审查推断。风险在旧版本被自动重试导致错办。

### R1-07　P1 · bug　恢复登记成功后案件卡片仍缺失，点刷新也找不回

- **实测**　D/ui1/steps.log 的 `bulk / bulk2 / restore / recoverCheck`，restored.json、afterRefresh.json。首页 3 案，批量选择合成丙案，确认移出后余 2。设置→已排除→取消一次解除操作，再选恢复登记并确认。接口 200，排除列表归零，独立读取案件为 3。返回首页与「更多工具→刷新工作台数据」后均只见 2，手动刷新仅重读 dashboard 和 team-todos 等，未重读案件集。
- **现状与期望**　恢复有成功回执，工作台却像丢了案件。确认返回后在符合筛选的列表、分类数和快速切换中可立即找到该案。刷新失败需提示重读，不要再次恢复。
- **根因与改动**　C/CaseDismissalPanel.tsx:6–11,29–43 仅刷新面板自身。复用 C/SettingsModal.tsx:45,498,507 与 C/TopBar.tsx:553–563 的 onCasesChanged，回传给 W/App.tsx:370–375,1482–1486 已有列表刷新。核对刷新函数已有 revision 递增，避免重复失效。C/TodayDashboard.tsx:226–231,637 的全局刷新也应覆盖案件集合，合并同一轮请求。区分「只解除排除」与「恢复登记」，前者不能擅自建案。
- **验收与测试**　模块 2。增加 3→2→3、取消不写、只解除不恢复、恢复成功后列表 503→重试、过滤条件保留。无需重载即可进入恢复案且只存在一张卡。风险为重复建案及旧筛选误报。

### R1-08　P1 · bug　任务记录加载的第二页在轮询时自动消失

- **实测**　D/ui1/steps.log 的 `pagination`，taskExpanded.json、taskPolling.json、requests.jsonl。通过真实工作流服务创建并结束 53 条合成记录。任务记录选全部，首屏 50，点击「加载更多」为 53。静置 5.65 秒后自动请求不带续页游标，回到 50。无切页、无筛选改变。
- **现状与期望**　无法持续核对早期记录。后台刷新只应更新相应范围，不能自动缩回首批或让已无权访问的旧任务继续留下。
- **根因与改动**　W/App.tsx:376–388 定时刷新，W/taskStore.ts:4,35–45,60–77,95–102 首批替换与追加采用不同语义，C/TaskCenter.tsx:45–62,290 依赖缓存。S/modules/system/taskOverview.ts:24–30,62–68,92–95 默认 50 上限 100。按现有 scope 和 bucket 记录已展开窗口。轻量刷新取足已读范围，超过上限按原有游标顺序续取，去重后原子替换、同步更新游标。用序号丢弃过期请求，避免每次无界重拉历史，可只在头部或状态变化时重新对齐续页。403 清理，5xx 保留有标识的旧数据。
- **验收与测试**　Layer 0 任务视图。补定时器与真实等待测试，53 和 101 条展开后两轮轮询不缩水、不重复，新增、状态迁移、筛选切换、旧请求晚到及 403 均不串数据。风险为游标断层、越权残留和轮询放大。不得将审批变成新主视图。

### R1-09　P1 · 安全 / 交互　收件箱关窗或追加文件后沿用上次的删除确认

- **实测**　D/ui1/steps.log 的 `stage / mat2 / singleAfter`，intakeReopen.json、singlereopen.json。暂存单条点移除→Escape→重开，直接停在「确认移除」。另见 D/ui6/steps.log 的 `queued / queued2 / queued3`、que2.json、que3.json。文件选择事件加入甲，点「清空待分析」，追加乙后关闭重开，仍为「确认清空」。点一次两份都从本地队列消失。此例为未上传文件，没有删除电脑原件。
- **现状与期望**　保留工作材料是正确的，但危险操作的旧确认也跟着保留，且对象范围已变。关窗、换目标、队列变化、开始分析或重读后，需从第一步重新发起。
- **根因与改动**　C/GlobalIntakeModal.tsx:170–173,215–225,287–301,357–380,728–731,1110–1135,1147–1175,1384,1470。若干确认布尔值及数组下标独立存在，关闭路径仅重置部分状态。集中复位全部删除确认，绑定稳定条目 ID 或本地队列标识和版本，严禁仅按旧下标操作。Escape、关闭键、底部关闭、外部关闭行为一致。与 R1-01 的服务端复核同时生效。
- **验收与测试**　模块 1。单项、整队、服务器暂存三类按取消/关窗/追加/重排/重开测试，第一步不能触发删除或清空，二次确认明确对象和数量。草稿与待分析内容应保留，重置确认不能清掉队列。风险为把撤销确认误做成撤销工作。
### R1-10　P1 · bug / 安全　新对话带入上个话题拖放的外部文件引用

- **实测，发送前拦截**　D/ui7/steps.log 的 `dragChat / threadStart / threadAgain / threadWire / wire2`，drag.json、threadAgain.json、wire2.json。办案对话模拟 drop「合成引用.txt」，显示仅引用、未入卷。新建线程第一次注入 503 保留原稿，随后只将创建线程转给同一临时应用，实际 200。再开新对话，输入框清空，旧文件标签仍在。按项目脚本的固定 assistant 分流输入「新话题只检查日期」，截获 `/chat` 的非 default 线程请求，externalReferences 仍含「合成引用.txt — 浏览器未提供本地路径」。请求在适配器终止，未送模型。仅证明同案跨话题带入文件名，未发现上传内容或跨案泄漏。
- **现状与期望**　界面标明「全新上下文」，新问题却附带上一话题引用。应让引用随原输入归属，切换到另一个线程默认不引用，切回后可继续原操作。
- **根因与改动**　W/App.tsx:255–272,499–500,1078–1144,1386–1399,1778,1812 只在切案时清理父层引用。C/CaseCommandBar.tsx:242–249,275 复制父层数组，W/externalFileRefs.ts:82–86 序列化，能获取路径时还可能附路径（代码审查推断）。按当前署名、案件、频道和线程保留仅本窗口的引用，命令冻结取同一归属快照。切换失败保留原引用，成功只读目标引用，迟到的接单回执只清原线程已发送 ID。禁止把 File 或本机路径持久化到草稿、共享盘。
- **验收与测试**　Layer 0 办案输入。增加 drop→新建→不同问题、返回→重选、创建失败、迟到回执、切案与换人，拦截请求体断言外部引用集合。风险为串题和误清新附件。沿用已有线程键，不调整 v0.199。

### R1-11　P1 · 安全 / 文案　本机日志界面提示默认不对客，普通记录却默认勾入客户版

- **实测**　D/ui7/steps.log 的 `lgWrite / exportStart / exportCheck / logInternal`，lgWritten.json、noExport.json、defaultLog.json、lgPrivate.json。身份为合成律师，案件处于「仅本机」。不勾「不可对客」保存一条，打开导出客户版，预览 200，默认勾选为 true、对客文本为原文。第二条显式勾「不可对客」后，实际预览只列第一条，排除 1 条。页面全程宣称「个人空间 V2 日志默认不对客」「默认仅含明确可对客内容」。未生成、发布或发送成品。
- **现状与期望**　显示了另一模式的保护承诺，可能误导律师录入和核对。应在写入和导出两处明确当前模式、哪些记录会默认进入候选、最终仍须逐条确认。显式内部标记在此次验证中有效。
- **根因与改动**　C/CaseLogExportControls.tsx:45–50,367–378 无条件显示 V2 说明，C/CaseLogPanel.tsx:201–202,673–689,1028,1044 与 S/caseLogService.ts:315 按旧本机口径将未勾项视为可对客。按 personalV2ProfileId、scope 和真实计划来源分支。本机明确「未勾选‘不可对客’的日志会默认进入客户版候选，请逐条核对」，V2 才讲中央授权，团队按实际读权和候选说明。参见 v0.174 与 v0.183 两种契约。本次不改存量标记和权限默认值。
- **验收与测试**　模块 3。本机、团队替身、V2 替身分别做普通/内部/未授权、疑似重复和过期计划测试，提示、默认勾选、计划条目完全一致。显式内部文本不能出现在客户版计划中。风险为错误承诺或误放宽对客权限。

### R1-12　P2 · bug / 安全　旧 Word 转换失败暴露命令行，再登记返回失败缓存并显示「真实页码 1 / 1」

- **实测及注入边界**　D/ui7/steps.log 的 `legacyDoc / legacyAgain / againEdit`，legacyDoc.json、legacyAgain.json、mockLegacyWord.json。合成无效 .doc 首次 previewOnly 登记真实 500，提示含 soffice 命令、临时 Profile、缓存和源文件绝对路径。相同文件再次登记真实 200，返回 parseStatus=failed、pages 长度 0，parseError 仍含 soffice。随后单独给预览和正文 GET 注入 422，预览失败及编辑禁用时仍显示「真实页码 1 / 1」。未验证合法旧 DOC 在正常转换环境下的表现。
- **现状与期望**　失败文档没有可核对的物理页。应报告可理解、可重试的本机转换错误，避免把命令行交给用户或当作普通错误存入材料状态，页码仅在有定位依据时出现。
- **根因与改动**　S/docParser.ts:133–165,612–615 原样抛 execFile 错误，S/wordEditor.ts:32–34,70–80 同哈希即复用，包括失败记录。S/routes/system.ts:155–158、W/App.tsx:1680–1698 透传，C/PreviewPane.tsx:307–315 无定位信息时回落到真实页码。转换错误映射成稳定错误码和不含路径的操作提示，缓存命中要区分成功、处理中和失败。失败提供显式重试，处理中合并同一请求。无页、失败、加载时显示「页码未核实」或隐藏，勿推定纸张页码。
- **验收与测试**　Layer 0。替身模拟转换超时、文件损坏、第二次恢复成功、并发打开。错误和 parseError 无命令或绝对路径，失败时不能误标页码，重试成功可预览。风险为无限重转和绕过 previewOnly，禁止 OCR 兜底。

### R1-13　P2 · bug　DOCX 引用跳转查找不到已渲染的节

- **实测与推断**　D/ui4/steps.log 的 `cause / wordEdit`、D/ui5/steps.log 的 `docProbe`。在切编辑前，单节和双节文件分别生成 1、2 个 `section.docx-preview-document`，组件用的 `section.docx` 均命中 0。节点与选择器为实测，引用到第二节无法滚动为代码审查推断，未验证屏幕位置。
- **现状与期望**　W/App.tsx:1212–1219,1950 已传目标位置，C/PreviewPane.tsx:225–226,258–265 用两套类名，零节点直接返回。原件有对应结构标记时应能定位，无法映射时应说明范围限制。
- **最小修改**　统一预览类名与宿主内选择器，渲染完成及重复点击时再定位。校验目标与结构位置的映射，禁止把结构序号直接宣称为物理页或无提示地跳到另一节。沿用 R1-04 的独立宿主。
- **验收与测试**　Layer 0。两节和明确分页 DOCX，目标为 2、重复引用、越界、切件时分别检查匹配节点和 scrollIntoView 调用。Chrome 核对目标落入可视区，真实页码须有依据。风险为结构位置与排版分页不同。

### R1-14　P2 · bug　首页已归档日志把 UTC 时分当作本地时间

- **实测**　D/ui1/steps.log 的 `time`。当天录入并归档后读取 `/api/case-logs/daily`，createdAt 为 `2026-12-31T18:53:22.258Z`，上海本地为 2027-01-01 02:53:22，首页显示「18:53 · 已归档」。D/ui7/steps.log 的 `lgEnd` 与 deskEnd.json 再现跨日错位。
- **现状与期望**　凌晨的办理看起来发生在当天傍晚。C/DailyCaseLog.tsx:945–950 直接 slice(11,16) 截断 UTC。改用同站本地时间格式函数或 Intl.DateTimeFormat，以业务日期单独分组，缺值显示未知，不改库中 ISO 时间。
- **验收与测试**　模块 3。固定 Asia/Shanghai 测跨日、午夜、无效值及含 +08:00 的时间，同一记录与详情时分相同。风险为重复换算、误更办理日期。

### R1-15　P2 · 交互　批量选择说明承诺 Enter 保留勾选，查看案件返回后归零

- **实测**　D/ui7/steps.log 的 `bulkReturn / bulkReturn2 / bulkBack`，selected.json、allCases.json、backSel.json。勾选乙案，卡片 aria-checked 为 true，按 Enter 进入乙案，点「全部案件」返回。已退出批量，再次打开乙案未选，已选择 0。文案明确「Enter 打开案件且不清空选择」。
- **现状与期望**　核对一案后无法继续原批次。C/CaseCardGrid.tsx:133–134,172–187,337–346,513,530–540 保存在卡片局部，W/App.tsx:1552–1557 与 C/TodayDashboard.tsx:969 切页卸载。把查看前的批量模式、筛选快照和所选 ID 只暂存在当前 App 实例，返回时按当前可见集合裁剪。换署名、改筛选、显式退出、完成操作时清空，不保留危险确认状态。
- **验收与测试**　模块 2。键盘和点击进入后返回，原筛选和仍可见的选择恢复；中途被排除的案件不恢复，任何批量执行重新展示对象并二次确认。风险为过期选择误操作。

### R1-16　P2 · 交互　团队排期显示「已自动折叠」，实际空列仍显示，开关无效果

- **实测**　D/ui6/steps.log 的 `teamState`，toggleExpanded.json 与 toggleHidden.json。甲有 1 项、乙有 0 项。初始、展开全部成员、隐藏空列三态都显示甲乙两列及乙的新增按钮，均提示已自动折叠 1 列。
- **现状与期望**　按钮应产生可观察变化，文案只报告真正隐藏的列数。C/TeamSchedulePage.tsx:304–324,753–761 在人数 ≤4 时固定全显，却把空列总数用作实际折叠数。保留小团队全显默认，计算折叠前后实际差值。两态一致时隐藏无效开关，已展开时不宣称折叠。全空时保留可新建路径。
- **验收与测试**　模块 3。覆盖 2、4、5 人、全空、有成员仅含节点、切换排期筛选。显示成员数加已隐藏数应等于符合条件总数，按钮可逆。风险为隐藏有开庭或保全节点的成员。

### R1-17　P2 · 一致性 / 交互　同一团队任务在首页摘要可定位，在两种日历中却无法打开

- **实测**　D/ui6/steps.log 的 `assignTask / teamState`，teamWeek.json、teamMonth.json、backTeam.json。创建未关联案件的「核对合成项目」。下钻当日后「打开事项：团队任务 核对合成项目」为 disabled，周时间轴同项禁用，首页同日摘要同名按钮可用。可用摘要的具体转跳由源码核对。
- **现状与期望**　从日历看到一项没有案件关联的团队任务，应能按来源到团队任务核对。C/DashboardMiniCalendar.tsx:64–67,84–86,265–267 和 C/TeamSchedulePage.tsx:549–559,1172–1174 只认 caseId 或 standalone。复用 C/TodayDashboard.tsx:439–449,765–781 的来源分派，将现有团队面板回调传至日历，排期优先用 onOpenTeamTodosModal。无权时说明原因。勿按标题猜案或强绑案件。
- **验收与测试**　模块 2/3。摘要、迷你月历、周、月和无日期入口对未关联、关联、无权和离线一致。可用项打开正确来源，不能进入无关案件。风险为来源分派串案。

### R1-18　P2 · 交互　设置与多处弹窗的 Escape 和焦点行为不一致

- **实测**　D/ui1/steps.log 的 `settings / monthAction`，settings.json、modalMonth.json。点设置后程序焦点仍是外部「设置」，发送 Escape 后浮层和焦点未变；月历未立项详情也不关闭。D/ui6/steps.log 的 `aux / audit` 显示同步管理、疑似误扫核查同类表现。D/ui7/steps.log 的 `bulkBack` 显示审批历史可 Escape 关闭，关闭后焦点为 body。原生 Tab 顺序与物理操作待 Chrome 复验。
- **现状与期望**　同层弹窗应能用键盘进入、退出和回到触发点。C/SettingsModal.tsx:228–237,556、C/SyncManagerModal.tsx:203–220、C/SuspectDismissModal.tsx:98–100、C/TeamSchedulePage.tsx:1295–1299 与 C/AgentApprovalCenter.tsx:194–209 的语义和关闭路径分散，设置和核查的 × 还缺可访问名称。
- **最小修改**　沿用现有弹窗容器，补有名称的 dialog、aria-modal、打开聚焦和关闭后焦点回送。只让顶层消费 Escape，与「取消」共用受控退出函数。有待保存、执行中或删除确认时优先保护或取消当前层，不能直接丢稿、确认危险动作或关闭两层。只维护当前审批弹窗。
- **验收与测试**　Layer 0、模块 2/3。覆盖键盘打开、Tab/Shift+Tab、Escape、遮罩、双层目录选择、关闭后触发点已卸载。焦点不穿透，外层不误关，取消零写。风险为多层按键冲突，需联测 R1-03。

### R1-19　不协调 · 文案 / 一致性　排除回执声称磁盘文件逐字节未动，实际已写跨机标记

- **实测**　D/ui1/steps.log 的 `bulk2 / restore`，bulk2.json。确认前说明会写标记，完成页称「电脑上的目录与文件逐字节未动」，恢复前在合成目录实际看到 `_并非案件项目.md` 和 `_案件元数据.json`。D/ui6/audit.json 的疑似误扫入口也称不动文件。未发现材料原件被删除。
- **根因与改动**　C/BulkCaseActionModal.tsx:83–86,123–125、C/SuspectDismissModal.tsx:98,185–186,215 沿用旧回执。S/caseDismissalService.ts:143,195–206,554–579 明确写标记且存在可选改名。两处统一按结果显示「材料原件未删除、未移动。已写入跨机排除标记，可在设置中恢复登记。」另列成功、跳过、失败及确有发生的改名。不可承诺同步完成。
- **验收与测试**　模块 2。单项、批量、疑似核查、部分跳过和失败回滚，逐项对照回执和临时目录。风险为误判另一台设备的扫描范围。仅改呈现，保留写标记和二次确认。

### R1-20　不协调 · 文案　未来 30 天关键节点栏用「当天没有安排」概括全部日程

- **实测**　D/ui6/steps.log 的 `teamState`、toggleHidden.json。当日有「核对合成项目」和其他待办，标题「开庭与保全关键节点」「未来 30 天内」，下方却写「当天没有安排」。普通待办有无与关键节点有无属于不同判断。
- **根因与改动**　C/TeamSchedulePage.tsx:283–297,711–719 对 30 天筛选结果调用日视图 emptyMessage([])，W/scheduleSources.ts:28–35 默认输出当天结论。给该区域单独传范围与相关来源。所有所需本地和共享节点源完备时显示「未来 30 天内暂无已登记的开庭或保全关键节点」，不完备时提示「部分节点来源未读取，暂不能确认」。不要改日视图或已有缺口横幅策略。
- **验收与测试**　模块 2/3。普通事项有、关键节点无，关键节点仅在未来某日，有来源缺口，筛选为团队四种状态逐项断言。风险为把缺数据误读为没有期限。

### R1-21　不协调 · 视觉　审批执行结果和任务错误摘要用极浅小字，白底对比度约 2.63∶1

- **实测与计算**　D/ui7/ap3.json、taskMix.json 和 steps.log 的 `bulkBack / taskMix`，已处理替身记录及合成失败任务实际渲染。D/contrast.py 读取构建 CSS，D/contrast.log 记录 `text-slate-400` 为 `oklch(70.4% .04 256.788)`，转线性 sRGB 后对白底为 2.628∶1，slate-600 为 7.564∶1。为令牌计算，未测 Chrome 实际合成像素。禁用父元素透明度还可能进一步降低对比。
- **根因与改动**　C/AgentApprovalCenter.tsx:200–206,291–307 的处理结果和 C/TaskCenter.tsx:225–240 的错误摘要与辅助时间共用 11px 浅灰。只把执行结论、失败原因和需要核对的操作提示改为现有 slate-600 或更深正文色，必要时用现有 12px，禁用样式限于动作。保留状态文字与品牌色，不全局替换色板。
- **验收与测试**　Layer 0。三档宽度逐个检查失败、已批准待核实、已执行、拒绝、过期。按最终背景与透明度计算本项验收值 ≥4.5∶1，核对截断时能查看完整原因。风险为调整字号后遮挡相邻操作。

### R1-22　不协调 · 文案 / 一致性　本机日志备份预览把可恢复包写成 DOCX 和 JPG

- **实测与代码核对**　D/ui7/steps.log 的 `backupCheck`、previewBackup.json。两条合成日志→一键导出本机备份，计划 200，列有效 2 条、历史 2 版，显示「格式：docx + jpg」「日期范围：无日期」。未输入恢复凭据、未生成包。实际支持的后缀由代码核对。
- **根因与改动**　C/CaseLogExportControls.tsx:29–40 的 PlanDetails 对缺 formats 的所有计划套用客户版默认值。S/routes/teamCollab.ts:736–749、S/modules/teamCollab/logBackupRuntime.ts:230–239 的本机备份未传 formats 和 dateRange，S/modules/teamCollab/logBackup.ts:18 与 logBackupRuntime.ts:420–421 表明恢复只接收 .lhb。按 purpose 渲染，本机已支持的备份写「加密日志备份包（.lhb）」，未附日期范围写「计划未提供日期范围」；V2 只预览时注明未生成，客户版按真实计划显示。
- **验收与测试**　模块 3。共用组件分别喂本机、团队、V2 预览和客户版计划，备份页不能承诺图片或 Word，预览不能报已生成。风险为拿交付文件当恢复介质。无需更改打包与恢复协议。

### R1-23　不协调 · 一致性　任务详情与记录页对同一状态混用内部值和中文，时间格式也不一致

- **实测**　D/ui7/steps.log 的 `taskMix / capsule`，taskMix.json、capsule.json。同一条替身失败记录，任务页写「失败」，顶栏详情写 failed。任务页创建和更新时刻直接显示 ISO 串，胶囊按运行环境默认时间格式渲染。替身用于检查相同字段的表现，不据此判断后端分桶。
- **根因与改动**　C/TaskStatusMenu.tsx:353–355 直接展示 status，C/TaskCenter.tsx:11–18,232,240–242 另有中文映射。复用同一中文状态映射和本地时间格式，保留未知状态兜底及「上次为运行中」，原始时刻可在详情核对。
- **验收与测试**　Layer 0。对 queued、running、failed、done、取消、缺字段与过期快照逐一对照。两处语义一致，保留历史只读和来源提示。风险为把陈旧状态当作当前状态。

### R1-24　不协调 · 文案　首页同日和同一时刻摘要内连续显示两次「未立项」

- **实测**　D/ui7/steps.log 的 `lgEnd`、deskEnd.json。7 个未立项样本在两组共出现 14 个包含「未立项 未立项」的按钮。两组用途不同，缺陷仅指单个按钮重复文字。
- **根因与改动**　W/scheduleProjection.ts:87,323–325 把来源兼作案名，C/TodayDashboard.tsx:674,691 同时拼接二者。两处复用显示函数，对未立项条目仅渲染一个来源标签，保留时间和标题。不要改数据层来源枚举或按字符串全局去重。
- **验收与测试**　模块 2。7 条样本保持两组原有数量与点击目标，每个按钮只出现一次来源。包含「未立项」字样的真实案件标题不截断。风险为误删案名或混淆来源。
## C. 分组实施工作包

### C1. 测试命令约定

下列命令供实施时使用。本轮执行记录以 A 为准。先在隔离副本核实依赖、脚本和数据根，环境没有可被自动装载的真实配置，禁止外网，只允许回环和本地测试 IPC。所有命令从仓库根目录运行。每次启动独立私有 HOME、临时目录、空案件根、合成成员目录和无凭据环境。参考 D/run、D/deps、D/baseline、D/do 的隔离参数；临时文件若已失效则按 A1 重建相同条件，禁止直接退回默认根。

- **S(文件名…)**　在上述环境中执行 `pnpm --filter @litigation/server exec tsx --test src/tests/文件名.test.ts`，多个文件逐个写全相对路径。**W(文件名…)** 同理执行 `pnpm --filter @litigation/web exec tsx --test src/文件名.test.ts`。下表列出已有回归文件的基名，新增用例放在同模块，文件名接续写入命令。不得只补源码字符串匹配。
- **B** 执行 `pnpm build`，**T** 执行 `pnpm test:all`。**U** 在快照构建后用全新的空根，执行 `pnpm --filter @litigation/server exec tsx scripts/test-workbench-ux-remediation.mts`。在本轮机器有权限的隔离环境可按以下方式复用包装器。每次新建父目录，禁止复用旧数据。D/run 自行在第一个参数对应的目录下创建空 root，显式导出 EXPECTED_CASE_ROOT 和 CASE_STORAGE_ROOT。先核对包装器与项目脚本，测试中不可连接任何外部通道。

```sh
umask 077
D=/private/tmp/r1v196.8CZOjMTg
workbench_audit_run() {
  local run_dir
  run_dir=$(mktemp -d "$D/recheck.XXXXXXXX") || return 1
  "$D/do" "$(basename "$run_dir")" "$D/deps" "$D/baseline" "$@"
}
workbench_audit_run pnpm build
workbench_audit_run pnpm test:all
workbench_audit_run env UX_A1_REAL_WAIT=1 pnpm --filter @litigation/server exec tsx scripts/test-workbench-ux-remediation.mts
```

每条单独核实 exit、断言汇总和失败栈。U 的真实等待按脚本要求计时，默认跳过 A1 时必须单列。为 R1 追加桌面用例，Chrome 仅使用独立 Profile、随机回环端口、合成数据和固定路由替身。每个 WP 先写能在旧版失败的最小复现，改完跑表内定向命令，再跑所列门禁。集成后再跑 B、T、U 全集。

### C2. 先修阻断与状态错误

|包及目标|编号 / 模块|主要修改点和接口、数据|顺序与协调|定向命令与交付条件|
|---|---|---|---|---|
|WP1 锁定清理对象，保护关联原件|R1-01、02、09 · 1|S/routes/intake.ts、intakeEngine.ts、standaloneTodoService.ts，W/api/intake.ts，C/GlobalIntakeModal.tsx。暂存清单增加可复核版本，清空带确认范围，返回已处理/跳过/失败明细，单移除复用关联检查。无新表|首批，可独立。协调者先定旧 clear 无版本的拒绝码与占用项处理，建议集合变化整批 409，活跃关联保留|S(intakeStaging, intakeTodoOnly, intakeCommitSteps, standaloneTodoService, intakeClearSnapshot)，W(intakePendingState, intakeStagingFlow)，B/T/U。未见新件零误删，活跃待办两 GET 仍 200，关窗旧确认失效|
|WP2 修复署名离开与对话引用归属|R1-03、10 · Layer 0 / 3 / 5|W/App.tsx、workAuthor.ts、leaveGuard.ts、useProtectedDraft.ts，C/WorkAuthorSettings.tsx、CaseCommandBar.tsx。受控切换只在旧身份完成保护后发生，引入仅内存的分线程引用管理。无认证、持久化和请求体格式变动|与 WP1 并行。App.tsx 由一个整合者负责，先处理离开保护，再处理引用。协调者确认外部标签切署名时的安全保留和恢复方式|W(workAuthor, leaveGuard, commandDraft, caseCommandController, caseActivation)，B/T/U。PUT 503 后留在原稿，跨线程请求不带旧引用，后到回执不清新稿|
|WP3 恢复原件编辑、错误状态和定位|R1-04、12、13 · Layer 0|C/PreviewPane.tsx、S/wordEditor.ts、docParser.ts、routes/system.ts，必要时 W/App.tsx 通知分支。独立渲染宿主，规范转换失败结果，复核缓存和定位。保留 previewOnly、文档版本及备份|与 WP1/2 并行，优先独立完成 04，接着 12/13。与 WP2 对齐预览离开契约和 App.tsx 修改点|S(wordEditorAndExclusion)，W(docxPreview, leaveGuard)，B/T/U。多次切换无白屏，失败无裸路径和假页码，真实可定位节有命中，备份可回读|
|WP4 统一排期和未立项更新结果|R1-05、06 · 1 / 2 / 3|C/TodayDashboard.tsx、TeamSchedulePage.tsx、StandaloneTodoActions.tsx。复用团队读取与提交回执，详情按 ID 选择，刷新结果显式返回。只变组件回调，既有版本校验与事件格式不动|WP1 风险收敛后，可与 WP5、6 并行。协调者确定首页为团队快照所有者，子页变更回传，避免第二处加载器|W(teamScheduleFrontend, standaloneTodoActions, dashboardMiniCalendar, scheduleSources, scheduleProjection)，S(standaloneTodoService)，B/T/U。改派和结清后返回即一致，409 不死循环，已写成功刷新失败只重读|
|WP5 让案件列表对恢复及批量核对有正确反馈|R1-07、15 · 2|C/CaseDismissalPanel.tsx、SettingsModal.tsx、TopBar.tsx、CaseCardGrid.tsx、TodayDashboard.tsx，W/App.tsx。接通 onCasesChanged，当前窗口保存批量快照，不保存确认。无后端变更|WP2 的 App.tsx 入口稳定后整合。WP4 同步对齐首页刷新，由一人接线|W(bulkCaseActions, mainCaseList, caseCategorySummary, caseReconcile)，S(caseDismissal, dismissalHistoryRegression)，B/T/U。恢复只出现一次，3→2→3，Enter 查案返回保留有效选择|
|WP6 保持任务展开记录|R1-08 · Layer 0|W/taskStore.ts、C/TaskCenter.tsx。沿用 S/modules/system/taskOverview.ts 的 bucket、游标和只读规则，复用既有分页，无新库字段|独立于 WP4/5。协调者核定展开窗口重读频率，避免大列表每五秒无条件全拉|W(taskStore, taskStatusMenu, useTaskRun)，S(taskOverview, taskOverviewLegacy)，B/T/U。53、101 条连续两轮无倒退，403 后不残留|
|WP7 让日志披露提示符合真实访问模式|R1-11 · 3|C/CaseLogPanel.tsx、CaseLogExportControls.tsx。传递现有模式，编辑和计划预览显示同一口径。无权限、数据迁移或产物变化|高风险提示优先，与 WP4/6 并行。模式默认值沿用契约，调整默认权限需另行决策|W(caseLogCollab, caseLogTeam, clientExportManifest)，S(caseLogExporter, clientExportManifest)，B/T/U。三种来源分别核对，普通本机候选预选，显式内部记录不进入客户版正文|
|WP8 纠正日程操作、日志时间及弹窗退路|R1-14、16、17、18 · Layer 0 / 2 / 3|C/DailyCaseLog.tsx、TeamSchedulePage.tsx、DashboardMiniCalendar.tsx、TodayDashboard.tsx、SettingsModal.tsx、SyncManagerModal.tsx、SuspectDismissModal.tsx，审批只修现有触发点焦点。组件回调和展示调整，无网络或存储变更|WP4、5 后，时间格式可独立。先日程，再弹窗。勿在多个组件同时注册无边界的全局 Escape|W(dailyCaseLogPending, teamScheduleFrontend, dashboardMiniCalendar, approvalReview)，B/T/U。时间不偏移，空列计数真实，团队可按来源进入，最上层可安全退出|

### C3. 统一提示，最后做小优化

|包及目标|编号 / 模块|文件与接口范围|顺序与需对齐事项|定向命令与交付条件|
|---|---|---|---|---|
|WP9 校正操作回执、空态和备份格式|R1-19、20、22 · 2 / 3|C/BulkCaseActionModal.tsx、SuspectDismissModal.tsx、TeamSchedulePage.tsx、CaseLogExportControls.tsx，W/scheduleSources.ts。前端按既有返回值展示，缺字段明示未知|WP5、7、8 后按文件独立。与业务负责人对齐排除标记及备份包提示，禁止修改存储规则来迁就文案|W(bulkCaseActions, scheduleSources, teamScheduleFrontend, clientExportManifest)，S(caseDismissal, logBackup, collabBackupRuntime)，B/U。回执与磁盘一致，关键节点空态不否定全日日程，备份格式与恢复入口一致|
|WP10 调整高风险结果对比度|R1-21 · Layer 0|C/AgentApprovalCenter.tsx、TaskCenter.tsx 的局部 class。无接口变化|WP6、8 后，和 WP9 可并行。审批入口、筛选和权限保持原样|W(approvalReview, taskStatusMenu)，B/U。三宽度下实测最终颜色和长文案，可读、可完整核对|
|WP11 精简重复字段并统一任务显示|R1-23、24 · Layer 0 / 2|C/TaskStatusMenu.tsx、TaskCenter.tsx、TodayDashboard.tsx。只复用格式函数。无接口变化|WP9、10 后收尾，避免覆盖状态与空态修复|W(taskStatusMenu, scheduleProjection, dashboardMiniCalendar)，B/T/U。双入口状态一致，未立项单标签，点击目标与数量不变|

**集成约束**　同一文件由一名实施者合并。可并行表示代码和验收可分开，仍遵守单 Codex 限制。各包记录基线失败用例、修后断言、回读和未测项。先验 P0，其余包不能抵消未关闭的 P0。共同接口需协调者确认的只有清理清单兼容行为、署名切换遇到跨窗口脏稿的处理、团队重读责任与任务轮询开销。无数据迁移需求。建议以独立回滚点交付，不把服务端新校验单独回滚成无范围清理。

## D. 明确不做事项与红线

1. **权责不变**。保留自研三栏 Web、DSH 及独立法律 MCP。SDK 隔离运行时仅在专属数据根，Cordis Patch 用 `- insert:`，子进程删除 DEEPSEEK_BASE_URL。不得碰个人 ~/.dsh、重构执行器、替换编辑器、引入新框架或擅改模型档位。仅桌面 1280、1366、1440，保持浅色与品牌体系。
2. **会话与审批**。保留当前顶栏入口和现有历史查看能力，禁止复活独立审批中心，禁止将网页人工操作纳入 AI 审批流。403 与可重试错误分开，保留现有会话校验、CSRF、署名边界、回执与审批版本核对。v0.196 交接中明确排后的 P1-4 跨重启分区和 P2-2 历史按钮/重复缺口横幅均不立项。不引入 v0.199、不改 scope、不迁旧会话、不新增权限架构。
3. **8+1 边界**。共享底座承载数据库、预览、AI 与权限。模块 1 入口暂存、2 案件管理与首页、3 日志协作、4 合同、5 手续名册、6 案卷事实、7 文书、8 归档各守边界。服务端改对应 routes、modules 和现有服务，前端改对应 api 子模块再汇总。共享契约先对齐。S/db.ts 只允许在末尾增量追加 CREATE TABLE IF NOT EXISTS 或可空 ALTER TABLE ADD COLUMN。本轮无需改表。若另有迁移，先 VACUUM INTO 独立备份、等刷新完成，不覆盖已有库。
4. **危险动作**。UI、AI、单项、批量均须先展示对象、数量、范围与后果，用户独立二次确认后才可执行。覆盖文件、回收站、暂存与队列、排除与解除、待办、日志、律师、对话和放弃草稿。对象变化撤销原确认，退出不写。结果未知应以原操作号核实，不盲重发。禁用测试捷径直通真实删除。
5. **材料与文书**。右栏仅原件预览和 DOCX/DOC/MD/TXT 轻量编辑。登记 previewOnly: true，预览、重解析、登记不调视觉模型或 OCR，不恢复 OCR/索引文本入口。SuperDoc 保持 `telemetry: { enabled: false }`，不引 ONLYOFFICE，尊重现有许可边界。保留版本冲突、源文件校验、保存前备份和内容回读。文件名、绝对路径、命令行和调试信息控制在必要范围内。
6. **OCR**。PRO 4000 只经认证网关统一任务协议，禁传 model、engine、tier、ocr_mode。同 Key 并发 1，单 PDF ≤20 页且 ≤20 MiB，逐页切分并经 mineruQueue 串行。无真实请求验收。模块 6 事实保留来源，模块 7 只用已核验事实、名册和模板。归档不得自动推算保全期限、代办结、代填日期或把结构位置当纸张页码。
7. **业务规则**。合同审查/审核/审阅/修订和协议审查一律 retainer，不归 non_litigation。临时项目不直接写 cases，转正由律师发起。保留合同直链可验收、主入口按本版决定隐藏的现状。法院文件先匹配真实同类路径，找不到新建顶层「法院文件」，禁止按任意目录兜底。总控只读复制件，dry-run、备份、唯一匹配和 operationId 去重保留，无法判断业务类型时交人工。
8. **坚果云八条**。沿用 nutstoreGuard.ts，目录双模式均遵守下表。本轮只有系统临时目录中的合成成员树，没有真实同步行为。

|规则|实施约束|
|---|---|
|N1|主 SQLite、WAL、SHM 只在本机非同步目录，不能在共享盘打开、迁入或共用|
|N2|密钥、档位、目录映射、微信与金助理凭据仅本机私有，敏感文件 0600|
|N3|进程锁仅本机，禁止同步|
|N4|成员独立目录，按条追加 MD 日志，团队任务 items 和 events 不可变，保留 sourceTodoId 双向关联，团队缓存可重建，不覆写同事文件|
|N5|隐藏临时文件、fsync、原子 rename/link，过滤噪音与冲突副本，按 operationId 去重且显式报告，不静默删除，监听防抖 2–3 秒|
|N6|共享记录只写 portableCaseId、必要快照和相对路径，本机绑定真实路径，memberUuid 稳定识别成员|
|N7|离线、占位或卷未挂载时保留缓存只读并标 degraded，禁止写入、清理或自动移除案件/成员|
|N8|跨机名称和相对路径按 NFC 比对，OCR 分片、DSH、收件暂存、合同中间稿及运行缓存留本机，仅允许已确认成品和允许的轻量协作记录入同步目录|

9. **执行隔离**。金助理保持停用，相关接口 503，既有未决不改。禁止真实案件根、主库、同步目录、微信、模型、OCR、真实凭据和外网。不得载入真实环境配置、输出认证材料、操作真实 3090 或启动桌面脚本。本轮权限只含审计、隔离测试和本 Spec，无实施、提交、推送、打标、发布、重启许可。

## E. 未测项与残留风险

- **首要缺口**　现宿主禁止本地 IPC 和回环监听，独立浏览器进程未就绪。原版 pnpm test:all、U 和其他 5 个额外脚本均未贯通。补跑通过数不能替代整套门禁，服务器与协作套件的失败和取消不能推定为已通过。需在允许测试 IPC 与随机回环的隔离宿主重新执行。不得以连接既有服务、改断言、删测试或放宽真实业务权限替代。
- **桌面复验**　未得到 Chrome 截图或几何数据。1280×768、1366×768、1440×900 仅设 DOM 窗口属性，matchMedia 使用替身，未引入浏览器 CSS 布局。不能据此签收三宽度下的间距、断行、遮挡、对齐、图标、聚焦外观、实际文字对比、滚动和命中。真机应逐宽核对顶栏长案名与三状态并存、任务下拉左右边界、四层长表单底部操作、首页日历密集日、案件三栏缩放、长文件名、排期多列和弹窗。记录实际截图、滚动宽度、包围框、elementFromPoint、Tab 顺序、pageerror、网络状态与重试次数。允许预期的表格内部滚动，页面不得水平溢出。
- **原脚本清单**　共核对 21 个 apps/server/scripts/test-* 和 3 个 scripts/smoke-*。A 中 6 个已尝试。余下 18 个没有执行，见下表。每行基名均位于 apps/server/scripts/，按表中扩展名补全。

|未启动的文件|原因|
|---|---|
|test-chat-lifecycle、test-dashboard-mini-calendar、test-retainer-wizard、test-team-collab-workbench、test-todos-logs-workspace、test-universal-input-schedule、test-v049-workflows、test-v086-case-list、test-v090-folder-picker（.mts）|依赖真实浏览器、子服务或 TCP。共用前置条件被拒，部分流程改由进程内走查，原断言未执行|
|test-wechat-dsh-native.mts|即使使用本地替身也需要监听及额外运行时，原链未执行|
|test-wechat-case-evidence.mjs|关联 scripts/wechat-case-evidence.mjs:148–152 的本机 OCR 路径，不启动|
|test-filing-wizard.mts|模拟立案链依赖浏览器，金助理冻结，未为测试解冻|
|test-live-approval、test-live-filing-complete、test-live-filing、test-live-save、test-live-submit、test-v070-open-form-no-save（.mts）|真实外部站点或有真实业务触达可能，按范围跳过|

- **无结论的运行链**　A1 十分钟真实等待、完整 SSE 流、真实浏览器刷新及跨窗口、断线重连、真实用户权限、独立浏览器存储、云端网络和多设备协同、数据库迁移及灾备恢复、微信机器人收发、真实短信下载、线上立案、真实模型和 OCR 均未执行。真实凭据、外部动作和业务数据也不属于实施回归所需条件。
- **未完整验收的业务**　未确认合法旧 DOC 正常转换，SuperDoc Canvas 富文本修改与 Word 写回，真实 PDF 引用落点，原生文件选择/拖动、实际上传解析及完整归档，合同审查成品、律师函与委托文书完整生成、对外发布、正式结案落盘、完整日志备份加密与恢复、授权审批执行。未造真实在途任务验证停止和继续。禁止将入口可打开、按钮可见、测试通过或代码审查写成对应链路已验收。
- **取证限制**　D 下为临时证据，系统清理后须用本文件复现步骤重建。早期 ui1、ui3 的临时目录别名在协作路径检查中曾返回 500，改用同一临时目录的规范物理路径后再测。ui2 是 EventSource 适配前的启动探针，不用于产品结论。ui1 的 mat2、next，ui6 的 gotoB，ui7 的 signFolder 中存在走查选择器未命中，分别在后续步骤另行定位；未命中本身不计为缺陷。DOM 快照可包含隐藏标签页，判断以当时激活区、交互及接口回读为主。D/ui1 至 D/ui7 的步骤末尾均为 CLOSED，应用、窗口、临时监听器已关闭。

## F. 给 Claude Code（DeepSeek flash）的一页执行摘要

**任务边界**　基于 v0.196 的行为复现后小步修。先阅读 AGENTS、AI_WORK_DISCIPLINE、modules、交接索引、0.196 和 0.194。本 Spec 不授权真实数据、真实服务或发布操作。以隔离用例、实际界面和持久化回读为验收依据。

1. **先做四项阻断**。在 S/intakeEngine.ts、S/routes/intake.ts、W/api/intake.ts 和 C/GlobalIntakeModal.tsx 锁定确认范围、保护关联原件。在 W/App.tsx、C/WorkAuthorSettings.tsx 接好离开保护。在 C/PreviewPane.tsx 分离预览与编辑容器。先在旧版证明 2→3→误清、待办原件 200→404、草稿 503 后换人丢稿、DOCX 切正文时根节点归零。同步补 R1-09、10 的确认及引用隔离。
2. **再校正业务状态**。团队变更回到首页必须能核对负责人和数量，冲突按最新 ID 重读。恢复登记触发统一案件刷新，任务轮询保留续页。优先处理 CaseLogExportControls 的模式提示。WP4–8 对照 B 的逐条验收，不改许可默认值和任务身份体系。
3. **最后校正回执、对比度和重复文字**。WP9–11 只改已证实的不一致。不要动明确排后的入口、横幅及 v0.199。App、TodayDashboard、PreviewPane 各设唯一合并责任人。
4. **怎么跑**。先按 C1 隔离环境及 C2/C3 的 S、W 定向测试，再运行 `pnpm build`、`pnpm test:all`，最后以新空根运行 `UX_A1_REAL_WAIT=1 pnpm --filter @litigation/server exec tsx scripts/test-workbench-ux-remediation.mts`，扩展本轮 DOM 和 Chrome 用例。仅用合成数据与替身。对失败输出保留退出码、失败数、取消数及脱敏日志路径。
5. **怎样算完成**。各编号都有修前复现、修后行为测试、关键请求次数和数据回读。四个 P0 全关，新增材料不误清，待办原件可用，切换可恢复，根不白屏。P1 不串话题、不错办、不漏案、不漏任务。三档真实 Chrome 有截图、焦点与几何检查，5xx 能恢复，403 不展示过期私有数据，取消与第一步确认零删除。完整门禁全过，未执行的明确留在未验收列表，不能把环境障碍签为通过。按编号回报文件、证据及剩余风险。

## G. 实际覆盖清单

**读表方式**　D/uiN/steps.log 按 `>> 步骤名` 检索，requests.jsonl 记录请求，sim 标记适配器返回。独立 app.inject 回读也可能单列于步骤。json 为文本与控件快照，无像素证据。ui1 主要为 1366，ui3 为 1280，ui4 为 1440，ui5、ui6 为 1366，ui7 从 1440 到 dropFolder 起切换 1280。各宽度覆盖不同场景，没有把同一场景记作三次通过。

|入口或状态|实际执行与观察|证据定位|未覆盖或边界|
|---|---|---|---|
|启动、首页、导航|合成空环境及有数据首开，保留数据继续。工作台、全部案件、任务记录往返，案内搜索乙案|ui1 home、desk.json，ui6 queued3、quick，ui7 caseOverview|无真实启动流程或真 F5|
|快速建案、向导|快建空表单 1 个无效项，填名提交 200 并进丁案。首页空白向导、未完成草稿选择、缺名提示，建立测试案进入委托步骤并保存草稿关闭|ui6 wizard 至 wizardD、draftOpen、draftTest、quick 至 quick3|未发送立案、未生成全套手续|
|状态胶囊、任务页|空闲、空列表、筛选、加载更多、5.65 秒轮询、手动刷新、503、403 和恢复；运行中、失败、完成未读计数用替身|ui1 task0、task1、pagination、task403.json、task503.json，ui7 taskMix、capsule|未验证真实长任务和停止。R1-08、21、23|
|顶栏审批|0 条、历史空态、503、403 指引、重新检测后空态。历史三状态替身，Escape 后焦点|ui1 ap0/aph/ap403/ap503/apretry.json，ui7 ap3.json、bulkBack|无真实高危批准和执行。R1-18、21|
|设置七页|我的署名、团队任务、云端协作、模型与密钥、委托手续档案、已排除目录、本机环境全部切换。查看档位、备份、微信和本机存储控件|ui1 settings、set0.json 至 set6.json|模型与档位只读。未点连通、登录、扫描真实目录或迁移|
|律师与协作目录|新增合成律师，删除第一步与取消，就地署名、切换与清除。临时团队树排除「公共文档」，回读甲乙及操作人设置|ui1 lawyer、author.json，ui3 ownerLoss，ui6 teamconfig、member、teamConfig.json|无真实成员或同步。R1-03|
|万能工作入口、最近工作|填写日志、草稿写入、候选归案、手选案件、识别并记录、提交成功、暂存材料。回首页看当天日志和已归档时间|ui1 daily、confirmLog、assign、assigned、time，ui7 lgEnd|未用真实 AI，最近活动按当日日志与任务记录核查。R1-14|
|今日待办、日程|近期、未来、未立项，摘要/展开，逾期、今天、未来、同日同刻；改期、删除提示与保留、办结编辑态、漏日期校验、补日期派生小项，POST 200|ui1 singleAfter、time、next2、more1.json、resched.json，ui7 todoCancel|不据此确认真实到期规则或刷新后所有草稿。R1-24|
|首页来源与日历|未配置团队、已配置团队、来源缺口、503 旧快照、403 清理、重试恢复；日详情有待办和日志，返回月历，排期周/月切换|ui1 calendar1.json、month503、dashFail、dash403.json、dash503.json，ui6 backTeam.json|未逐来源模拟全部组合，无实体拖拽。R1-05、06、17、20|
|分类与案件总览|在办入口、分类、零结果、搜索、批量勾选、Enter 查看、返回、管理菜单、批量移出确认、解除取消、恢复登记和手动刷新|ui1 bulk、bulk2、restore、recoverCheck，ui7 caseList、bulkReturn 至 bulkBack|按本版「我的案件」卡片区核验，未实际批量结案。R1-07、15、19|
|工具、审计、同步、微信|疑似误扫空分组、同步管理空根与控件、微信 Bot 记录未启用、空态、刷新注入 503、关闭。案卷待复核从计数展开材料并进入相关案件|ui6 aux、audit、sync.json、wechat.json，ui7 trayReal、tray2、reviewFile.json|只查合成状态，未操作微信客户端、真实同步、总控导入和线上审计|
|收材料、待分析、全局收件箱|空态、材料文本暂存、合成 file change、追加、移除取消与确认、清空竞态、关闭重开、占用待办关联回读|ui1 stage、mat2、clearCheck、clearRace、single、singleAfter，ui6 intakeNew、queued 至 queued3|未真实 SMS 下载、OCR 或整批智能归档。R1-01、02、09|
|未立项事项与原件|合成 sourceIntakeId 关联；以开庭候选替身经真实接口仅加待办，查看原件与描述，继续归档，日期调整、删除取消、办结与并发冲突|ui1 link、docBefore.json、docAfter.json、assigned、single、month409、month503|未完整上传外部原件、转正、真实归档。R1-02、06|
|案件概况与正式归档|案情资料修改案由、机关、备注后从临时库回读；在办案、有未结节点时显示阻断和缺项，新增待办后核对 9 项|ui4 init4、cause、profile.json、archive.json，ui6 todoAdd、archive.json|未实际关案或固化归档|
|案卷目录、引用与预览|目录层级及本地样本，模拟 drop 至对话为仅引用，drop 至目录的上传注入 503，显示失败。登记请求 previewOnly=true，未触发真实 OCR|ui3 fileOpen、docx2，ui6 txtresult，ui7 dragChat、dropFolder、legacyDoc|未用 OS 拖入、移动原件或真实自动分类。R1-10、12|
|MD、TXT、Word|MD 编辑、自动草稿失败、手动保存回读。TXT 离开保护、留在此处、保存并继续、磁盘回读。合成 DOCX 单节/双节原件及正文级编辑，坏 DOC 首次登记失败及重试，旧格式预览/正文 422 替身|ui3 beforeLoss/lost/reenter/mdsave.json，ui4 wordEdit，ui5 docProbe，ui6 guardTxt.json、txtresult，ui7 legacyAgain、againEdit|未验证有效 DOC、SuperDoc 成功保存、真实滚动。R1-03、04、12、13|
|案件 AI 与线程|历史 0、空线程菜单禁用清空、拖入引用、草稿 PUT、新建失败、实际临时线程创建、历史 1、再开新线程及拦截新消息体，未提交提示|ui6 casepackC、dialogThread.json，ui7 threadStart、threadAgain、threadWire、wire2|无真实路由模型和回复，不证明完整 SSE。R1-10|
|案件待办与日志|分别激活本案待办、办案日志和各自 AI 控件，新增节点 8→9，删除确认取消，已删除空列表。本机写日志、版本历史、固定所见版本删除取消|ui6 todoForm、todoAdd、logTab.json，ui7 todoCancel、lgWrite、logGuard、logGuard2|未做真实删除、版本回退、自动批处理和双栏像素验收|
|本案文件夹协作|无署名禁写。临时乙案署名后新建任务、办结取消、确认办结回读、追加文件夹日志再刷新。与本机日志分开核对|ui6 casepackC、todoAdd，ui7 signFolderB、folderB、fldClose、fldDo、fldLog|仅单机合成目录，不宣称跨机同步|
|客户版与备份|普通日志预选，显式内部记录排除，两个计划回读，空恢复凭据时确认备份不可用|ui7 exportStart、exportCheck、logInternal、backupCheck|仅预览，不生成不发送。R1-11、22|
|团队任务与排期|甲乙成员、新建、按人员/周/月、类型筛选、改派、空列、手动刷新、办结、返回首页核对负责人和计数|ui6 newTask 至 teamDone，ui1 teams、monthAction、month409、month503|未物理拖派、跨设备离线合并。R1-05、06、16、17、20|
|事实梳理与 OCR|事实梳理 Tab 无已登记 PDF 时选项和 PRO 4000 提取禁用，查看候选复核说明|ui6 casepackC、ocr.json|未执行 OCR、刑事阅卷、事实核验与回写|
|文书起草与成果|模板中心、搜索无匹配、律师函空白表单、事实库未接入、名册为空及起草按钮状态，退回模板和工作台；任务记录中核对产物字段|ui6 draftTest、draftReady、letter.json、gotoD 至 gotoF，ui7 taskMix.json|临时库 0 模板。未生成成品或验收下载。界面无单独「成果」标签，不将入口差异列缺陷|
|合同审查主视图|按 W/App.tsx:152–161,1531–1539 通过 `?view=contract` 进独立页，历史 0、503、刷新 200，选立场、临时名、合成 TXT 和 DOCX 选择态，并返回|ui7 contract0、contract1、contract2、contract503.json、contractOk.json|未提交任何模型审查，不能据文件已选推断后端接受非法文件。入口隐藏依原裁决保留|

**交付边界**　本文件为唯一整改交付物。D 下为本轮临时脚本、运行日志与隔离验证证据。未对软件实施任何整改。最终核对分支 jvjungo-beep/skipjack，HEAD fb2b304，工作树与暂存区无改动。

