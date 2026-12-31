# 连越专属律师工作台（自研 Harness）

基于 **DeepSeek Harness (`dsh`) 可选内核 + 通用 OpenAI 兼容模型运行时 + 本地 MCP + PRO 4000 当前 OCR + 自研 React 工作台** 构建的本地化诉讼办案智能体。

## 发布记录（Releases）

当前工作区版本：**`v0.199`**（Round 3 全量功能审计整改（三轮闭环）：Antigravity neon 审计 8 项 → Claude Code / DeepSeek flash 整改；未署名交接防覆盖冲突三选一与零幽灵稿、移出摘要/合同清理确认集合闭环与改名披露、高频弹窗统一入栈消除跨栈 Escape、上传失败 Word pageCount=0/禁用编辑、收件箱 503 报错保真、跨机重建刷新、内部报告 SHA-256、去标文案纠偏等） · 累计迭代：**199 个版本**（`v0.1` → `v0.199`） · [GitHub Releases](https://github.com/jvjungo-beep/lianyue-lawyer-workbench/releases) · [完整更新日志](CHANGELOG.md) · [全部提交记录](https://github.com/jvjungo-beep/lianyue-lawyer-workbench/commits/main)

| 版本 | 日期 | 发布内容摘要 | 详细记录 |
| :--- | :--- | :--- | :--- |
| `v0.199` | 2027-01-01 | Round 3 全量功能审计整改（三轮闭环）：Antigravity（gemini-4-neon-xhigh、xhigh）审计 v0.198，复核 R2-17（12 closed / 5 partial）并新发现 8 项（P1 3 / P2 4 / 不协调 1）→ Claude Code（DeepSeek flash）全部整改：未署名交接冲突三选一防覆盖+清理 local:default 幽灵稿+切署名内存暂存零串稿；单案移出 impactDigest 409 重确认+改名 toast；合同清理强制 confirmations/候选集合 409+真实最终目录/改名披露；useModalDialog 扩展并接入审批/收件箱/团队任务三层/案件资料三弹窗及 9 个高频弹窗；上传失败 Word pageCount=0+失败态禁用编辑；收件箱补拉 503 保真；跨机重建刷新列表；内部报告透传 SHA-256；去标文案纠偏；`pnpm build` exit 0，`pnpm test:all` 服务端 1144/1144、前端 560/560、协作 69/69、MCP 6/6、vendor 143/143+执行计算 1/1、module7 PASS；隔离 Chrome 25 项通过（A1 600s 未测）。 | [HANDOVER_v0.199.md](docs/handover/HANDOVER_v0.199.md) |
| `v0.198` | 2027-01-01 | Round 2 全量功能审计整改：Antigravity（gemini-4-neon-xhigh、xhigh）审计 v0.197，复核 R1-24 并新发现 17 项（P1 7/P2 8/不协调 2）→ Claude Code（DeepSeek flash）全部整改：收件箱 guidance 路由透传字段/版本、损坏操作记录 fail-closed 503、清空确认边界与快照自愈；未署名就地选律师保留原文、storage 监听单例与 panelPrefs 活动署名；弹窗栈 Escape/原生 dialog 放行/嵌套原件弹窗、未立项 busy 与清错、审批焦点；迟到接单清引用、切线回滚保留消息、任务 revision 保护与耗时未知；失败 Word 预览重试/pageCount=0/DOCX 定位提示；排期外部刷新同步与本地日期；合同清理刷新与回执文案、疑似核查明细；任务长报错展开与对比度、云端协作文案；`pnpm build` exit 0，`pnpm test:all` 服务端 1143/1143、前端 555/555、协作 69/69、MCP 6/6、vendor 143/143+执行计算 1/1、module7 PASS；隔离 Chrome 25 项通过（A1 600s 未测）。 | [HANDOVER_v0.198.md](docs/handover/HANDOVER_v0.198.md) |
| `v0.197` | 2027-01-01 | Round 1 全量功能审计整改：Codex（gpt-6.3-astra、max）只读审计 v0.196 产出 24 项问题（P0 4/P1 7/P2 7/不协调 6）→ Claude Code（DeepSeek flash）完成全部整改：收件箱清空改为快照令牌+逐项版本确认（旧式仅 confirmed 拒绝、集合变化 409 零删除、关联未结待办/待核实归档保留原件）、署名受控切换与跨标签隔离、对话外部引用按线程内存隔离、DOCX 预览/正文切换不再清空根、旧 Word 转换错误脱敏与失败重试、排期团队快照回传/未立项冻结重读/恢复登记刷新/任务分页保留/批量选择快照、日志披露与弹窗 Escape 焦点/排除回执/备份格式/对比度/任务展示统一；`pnpm build` exit 0，`pnpm test:all` 服务端 1141/1141、前端 552/552、协作 69/69、MCP 6/6、vendor 143/143+执行计算 1/1、module7 PASS；隔离 Chrome 回归 25 项通过（A1 600s 未测）。 | [HANDOVER_v0.197.md](docs/handover/HANDOVER_v0.197.md) |
| `v0.196` | 2026-12-30 | 界面整洁度专项整改：Antigravity（gemini-4-neon-xhigh）评审产出 Spec → ZCode（kimi k3.2-flash、思考 max）实施。审批与任务记录补齐 403 会话人话恢复卡、5xx 错误卡与业务空态并停止 403 无效轮询；「状态未更新」拆出独立可点刷新按钮，全 0 收拢为「AI 空闲」；「日程与待办」办结按钮由红底黑勾改为柔和语义绿（`.brand-primary` 补白字），顶栏按钮统一 32px、桌面导航常显，修复「另有 0 项」与初始失败就地重读，清理 2 处深色底，`bucket='all'` 只读纳入历史/微信任务；`pnpm build` exit 0，`pnpm test:all` 服务端 1134/1134、前端 547/547、协作 69/69、MCP 6/6、vendor 143/143+执行计算 1/1、module7 PASS；隔离 Chrome 25 项通过（A1 600s 未测）；重启 3090 核对 health 与首页 `assets/index-C6IC-Df5.js`；P1-4 跨重启 scope 专题留后续。 | [HANDOVER_v0.196.md](docs/handover/HANDOVER_v0.196.md) |
| `v0.195` | 2026-12-29 | 新增多 Agent 调度与额度回退接力规则并写入 `AGENTS.md` 与 `docs/AI_WORK_DISCIPLINE.md`：Codex 额度满/不可用立即改用 Antigravity，Antigravity 满/不可用立即改用 Kimi 3.1 Pro，不得卡在原地等待；同一时刻最多 1 个 Codex，切换保留检查点并如实说明；纯规则/文档改动，无运行时变更。 | [HANDOVER_v0.195.md](docs/handover/HANDOVER_v0.195.md) |
| `v0.194` | 2026-12-29 | 工作台体验与可靠性整体整改：Codex 27 项审查→Spec v1.0→Kimi 首轮与 Antigravity 复审（Spec v2）→四路并行整改（安全审批/证据/草稿/DB、后端任务排期回执、前端核心连续性与任务状态、排期/待办/收件箱）→统一修复第二轮审计 9 P1/5 P2 与 4 组浅色主题深色按钮→Antigravity 复审 R3-01..06→ZCode（DeepSeek）修订 R3-01..08；`pnpm build` exit 0，`pnpm test:all` 服务端 1133/1133、前端 540/540、协作 69/69、MCP 6/6、vendor 143/143、执行计算 1/1、module7 PASS；隔离 Chrome 20 项通过（A1 600s 未测）；23–26/27b 仅设计未实施。 | [HANDOVER_v0.194.md](docs/handover/HANDOVER_v0.194.md) |
| `v0.193` | 2026-12-29 | 首页与案件待办统一图标操作：新增共享 `useDeadlineItemActions` 与 `deadlineActions.ts`，统一「记为日志/办结/改期/更多/编辑/删除」6 个图标按钮；删除入口直接外露，首次点击仅展开确认条、必须再点「确认删除」才发送 `DELETE`，编辑弹窗移除删除按钮；改期统一为内联日期时间面板，首页「记为日志」接入统一首次确认弹窗并记录已转状态；`pnpm build` 通过，服务端 1068/1068、前端 475/475、协作 69/69、MCP 5/5、vendor 143/143、执行计算 1/1、module7 PASS；隔离 Chrome 实测通过并重启 3090 核对 health/首页。 | [HANDOVER_v0.193.md](docs/handover/HANDOVER_v0.193.md) |
| `v0.192` | 2026-12-29 | 律所默认模型切换为 `Qwen4-35B-A3B-uncensored-NVFP4`：共享预设、直连、视觉 `/responses`、dsh cordis patch 与设置页统一按 Qwen4 `reasoning_effort = none/low/high/xhigh` 协议下发（`off`→`none`，默认 `high`，移除 `medium`/`no_think`），最大输出 `65536`，旧持久化 `medium` 迁移 `high`；真实网关 high/low/none 实测 HTTP 200；`pnpm build` 通过，服务端 1068/1068、前端 474/474、协作 69/69、MCP 5/5、vendor 143/143、执行计算 1/1、module7 PASS；本机设置已切换并重启 3090 核对 health/settings/首页。 | [HANDOVER_v0.192.md](docs/handover/HANDOVER_v0.192.md) |
| `v0.191` | 2026-12-28 | 选择性合入 PR #12 无风险修复（Antigravity 独立复审、ZCode 执行）：模块 6 案卷分析/OCR 人工稿/时间线/证据清单、模块 4 合同审查技能与 LLM 审查、模块 5 独立校验与 Python 生成器、模块 7 既有起草/模板中心修复、重复案件重绑身份核验、补修后的正式归档状态锁；拒绝推送规则改写、存量旧案 409 目录守卫、跨包 koffi/ACL/Python ctypes 底座、DB/磁盘事务风险链路、模块 7 虚拟试填与历史版本文档改写。服务端定向 250/250、前端 473/473、`pnpm build` 通过；全量服务端 1056/1068（12 项 embedded-postgres 环境失败）；本机无外置盘，已用本地数据根 `/Users/jujun/LitigationHarnessLocal` 启动 3090 并核对 health 与首页资源。 | [HANDOVER_v0.191.md](docs/handover/HANDOVER_v0.191.md) |
| `v0.190` | 2026-12-28 | 案件物理文件夹协作：案件页新增单案「文件夹协作」面板（任务/日志按案写入 `协作记录/工作台/v1/data`，同步坚果云案件文件夹者默认同等读写）；不建账号/团队/案件 ACL/中央服务，不改 `db.ts`/`collab-server`；复用旧日志 Markdown 与任务 `items/events` 协议，新增 `/api/cases/:caseId/folder-collab` 四接口，路径链/符号链接/中文标点绝对路径/NFC 原生路径/署名快照/冲突副本/离线只读降级/V2 接管/新旧配置混用拒绝；Codex 独立审计 9 项 P1 已修复补测；服务端 982、前端 363、协作 69、MCP 5、vendor 141、执行计算 1 全通过（1,561 项），module7 PASS，新冒烟 22/22；旧模式默认不变、不迁移旧数据。 | [HANDOVER_v0.190.md](docs/handover/HANDOVER_v0.190.md) |
| `v0.189` | 2026-12-28 | 团队任务成员文件夹排除/白名单：本机私有 `excludedMemberFolders` + 候选 `memberFolderCandidates`，服务端校验/持久化/换根清空，成员发现跳过排除目录，历史被排除成员保留身份可恢复且历史待办给出 `excluded_member` issue 不改派，设置页「作为团队成员」复选/恢复/空态与同目录非阻塞提示，保存广播刷新面板与排期；隔离 Chrome 冒烟 46/46 + 既有 22/22；服务端 966、前端 355、协作 69、MCP 5、vendor 141、执行计算 1 全通过（1,537 项），module7 PASS。 | [HANDOVER_v0.189.md](docs/handover/HANDOVER_v0.189.md) |
| `v0.188` | 2026-12-27 | 修复 v0.187 APPROVE 复审 3 个非阻塞 P2：排期页订阅设置变更事件自动刷新操作人并防重入、新增任务弹窗内联错误保留草稿重试、启动器 mktemp/open/后台清理 fd 防御守卫；隔离 Chrome 冒烟 22/22；服务端 960、前端 352、协作 69、MCP 5、vendor 141、执行计算 1 全通过（1,528 项），module7 PASS。 | [HANDOVER_v0.188.md](docs/handover/HANDOVER_v0.188.md) |
| `v0.187` | 2026-12-27 | 最终复审整改：启动器改为 0700 临时目录 + 0600 `bootstrap.html` 修复 macOS 打不开浏览器，10 秒延迟清理；快速切换操作人广播设置事件；失败提示精确映射与改派弹窗内错误显示；TeamLogControls 术语统一与未分配卡片显式改派；隔离 Chrome 冒烟 20/20；服务端 957、前端 350、协作 69、MCP 5、vendor 141、执行计算 1 全通过（1,523 项），module7 PASS。 | [HANDOVER_v0.187.md](docs/handover/HANDOVER_v0.187.md) |
| `v0.186` | 2026-12-27 | 安全复审整改 P1-1 案件级 `log_denies` 复检、P2-1 `client_report` 续页撤回 410、P2-2 未同步分区锁定 upsert、P2-3 启动器 0600 临时跳转页；任务安排 UX 简化：排期卡接手徽标与直接接手、非负责人代为办结确认、顶部快速切换操作人、显式改派弹窗、统一任务术语与关键节点口径；隔离 Chrome 冒烟 20/20；服务端 956、前端 347、协作 69、MCP 5、vendor 141、执行计算 1 全通过（1,519 项），module7 PASS。 | [HANDOVER_v0.186.md](docs/handover/HANDOVER_v0.186.md) |
| `v0.185` | 2026-12-27 | 按 Antigravity 复审整改 v0.184 的 1 P0 + 3 P1 + 4 P2：水印固定对象/策略授权与 client_report 零泄密、/events 进度不变式与 2,001 行超限 410、桌面一次性启动票据换 HttpOnly+SameSite=Strict Cookie 与页面级 CSRF、预览凭证会话绑定、dsh 子进程环境剥离、纯 V2 导出按钮、历史版本 logDate→date、已删列表循环补齐、自吊销锁定清游标；服务端 952、前端 341、协作 66、MCP 5、vendor 141、执行计算 1 全通过（1,506 项），module7 PASS。 | [HANDOVER_v0.185.md](docs/handover/HANDOVER_v0.185.md) |
| `v0.184` | 2026-12-27 | 按 Antigravity 审计整改 v0.183 的 4 P0 + 8 P1 + 5 P2：工作台会话/CSRF 与交互预览凭证隔离、设备吊销真实客户端流程、不可变事件/版本快照与 verify、删除后 410 重建、隐藏尾事件/1000 行边界/同步探针/恢复权限/旧入口守卫/已删列表分页/前端三方对照，补真实中央+本机集成测试；服务端 947、前端 341、协作 62、MCP 5 全通过（1,497 项含 vendor 与执行计算），module7 PASS。 | [HANDOVER_v0.184.md](docs/handover/HANDOVER_v0.184.md) |
| `v0.183` | 2026-12-27 | 工作日志体系第一阶段垂直切片（M0–M2 + M5.2）：中央 V2 身份/设备/持久化围栏/权限审计、个人空间快照增量与回执、本机加密分区与出箱重连、三方对照编辑器与默认不对客、V2 导出与旧入口封闭、Agent/MCP 边界；`personalSync/teamLogs/caseChannels/importEnabled` 默认全部关闭并支持按工作区灰度。服务端 934、前端 341、协作 58、MCP 5 全通过（1,480 项含 vendor 与执行计算），module7 PASS。 | [HANDOVER_v0.183.md](docs/handover/HANDOVER_v0.183.md) |
| `v0.182` | 2026-12-27 | 按复审整改 Spec 完成批次 0–4：微信逐件发送/回执找回、扫描歧义零写、日志草稿/删除/回退校验、暂存与命令草稿、总控预演全批指纹、生成与档案同步分离、合同转正逐件白名单与断点恢复、未委托日志回退、备份盘点/选包验包、团队接手与降级隔离、长材料范围、识别尝试持久化、署名/设置分离、律师函保存核对、模板检索与留版上限、任务中心回查、正式归档与重开。服务端 910、前端 334、协作 29、MCP 4 全通过。 | [HANDOVER_v0.182.md](docs/handover/HANDOVER_v0.182.md) |
| `v0.181` | 2026-12-27 | 法院短信下载成功后自动把每份 PDF 原件以真实微信文件消息直接发送到当前聊天窗口，带来源核实、疑似群聊/换绑拦截、确定性 `client_id` 防重复与独立 `[附件]` 审计；真实微信 ClawBot 连发 3 轮法院短信均成功收到 2 份 PDF 文件消息，后台识别 3/3 成功。服务端 872、前端 312、协作 29、MCP 4 全通过。 | [HANDOVER_v0.181.md](docs/handover/HANDOVER_v0.181.md) |
| `v0.180` | 2026-12-26 | 已结案/未收案母文件夹标记向所有子文件夹继承并压过人工状态与旧元数据，支持 `【已结】` 简写；读取、登记、更新、手动状态与自动梳理全链路生效，`【未收案】` 子案恢复准备立案、`【已结】` 子案归入结案待归档。服务端 867、前端 312、协作 29、MCP 4 全通过。 | [HANDOVER_v0.180.md](docs/handover/HANDOVER_v0.180.md) |
| `v0.179` | 2026-12-26 | 自动案卷梳理默认间隔从每 15 秒改为每 60 分钟（启动后先执行一次），设置 → 本机环境新增状态与「手动扫描」卡片，首页「更多工具」新增手动扫描快捷入口；保留状态/手动扫描 API，扫描后自动刷新台账。服务端 861、前端 312、协作 29、MCP 4 全通过。 | [HANDOVER_v0.179.md](docs/handover/HANDOVER_v0.179.md) |
| `v0.178` | 2026-12-26 | 新增后台自动案卷梳理：每 15 秒检测已登记案卷文件夹改名/移动并自动重定位，按文件夹标记同步民事/行政/刑事/常法/非诉/破产分类与未收案/在办/已结案阶段；歧义保留待人工核对，前端自动刷新台账。首轮同步 17 条未收案状态。服务端 860、前端 312、协作 29、MCP 4 全通过。 | [HANDOVER_v0.178.md](docs/handover/HANDOVER_v0.178.md) |
| `v0.177` | 2026-12-26 | 显式结案目录（`【已结案】` 等）自动归类为 `已结案` + `pending_archive`，不误判 `【未结案】` / 冻结案；清理 10 条重复旧登记并迁移孟婷/王嘉案号机关，台账 511 案、0 条失效路径、101 条结案目录案件全部归入结案序列。服务端 855、前端 312、协作 29、MCP 4 全通过。 | [HANDOVER_v0.177.md](docs/handover/HANDOVER_v0.177.md) |
| `v0.176` | 2026-12-26 | 设置页合并文本与视觉模型为单一「模型与 API Key」卡片：选律所模型只填律所 Key、选 DeepSeek 只填 DeepSeek Key；思考档位随来源切换，接口地址/上下文窗口折叠进高级；保存时文本与视觉统一同一模型与 Key。服务端 854、前端 312、协作 29、MCP 4 全通过。 | [HANDOVER_v0.176.md](docs/handover/HANDOVER_v0.176.md) |
| `v0.175` | 2026-12-26 | 新增 DeepSeek 官方模型选择（`deepseek-flash` / `deepseek-v4-pro`）、默认官方 API `https://api.deepseek.com`、专属 DeepSeek API Key 输入与关闭/低/高/最高四档思考等级；直连 `reasoning_effort` 与 dsh `llm-deepseek.reasoningEffort` 全链路生效，切换档位自动重建会话。服务端 854、前端 311、协作 29、MCP 4 全通过。 | [HANDOVER_v0.175.md](docs/handover/HANDOVER_v0.175.md) |
| `v0.174` | 2026-12-26 | 清理 Antigravity 剩余建议：日志「不可对客」勾选与内部记录标记、自然语言客户版导出预览直达日志页、本机可逆移出/日志软删轻薄确认、命令栏失败卡合并「核实并重试」、重复备份修复；隔离真机浏览器冒烟通过。服务端 853、前端 310、协作 29、MCP 4 全通过。 | [HANDOVER_v0.174.md](docs/handover/HANDOVER_v0.174.md) |
| `v0.173` | 2026-12-26 | 按 Antigravity 复审清理 Demo 试用阻断项：恢复首页批量移出弹窗判空、合同清理本机轻薄确认、含引号案名 Word 导出、微信法院短信工作台确认归档与不拦截聊天、保全逗号/归档重放/草稿/UI 小修。服务端 852、前端 309、协作 29、MCP 4 全通过。 | [HANDOVER_v0.173.md](docs/handover/HANDOVER_v0.173.md) |
| `v0.172` | 2026-12-26 | 按 Antigravity 独立审查整改 P0/P1/P2：微信回发统一执行边界与后台安全默认、批次不劫持聊天且归档补建待办；案卷版本锁与批量确认；转日志权威回查与回填；保全/归档/暂存/客户版/坚果云隔离/日程/命令栏修复。服务端 847、前端 307、协作 29、MCP 4 全通过。 | [HANDOVER_v0.172.md](docs/handover/HANDOVER_v0.172.md) |
| `v0.171` | 2026-12-26 | 按 Codex 独立审查整改 9 项 P0 与主要 P1：微信后台不自动外发、来源强校验、目录身份与删除二次确认、转日志幂等与回执隔离、同页保全对象不合并、归档逐步持久化、客户版逐条确认与安全补图、迁移前备份与坚果云隔离、日程/对话/暂存修复。全量测试通过。 | [HANDOVER_v0.171.md](docs/handover/HANDOVER_v0.171.md) |
| `v0.170` | 2026-12-26 | 实施第一批 01–08 项：微信回发预览确认、目录核对只读与重定位、日程统一投影全展开、转日志幂等与分步回执、粘贴先存本机、对话防清空草稿冻结、收件逐项回执与单步补办、客户版预览清单与单独补时间轴。全量测试通过。 | [HANDOVER_v0.170.md](docs/handover/HANDOVER_v0.170.md) |
| `v0.169` | 2026-12-26 | [产品体验与可靠性改进 Spec](docs/WORKBENCH_USABILITY_IMPROVEMENT_SPEC.md)与[验收表](docs/WORKBENCH_USABILITY_ACCEPTANCE.md)。21 项需求、63 个专项用例。仅文档，待开发。 | [HANDOVER_v0.169.md](docs/handover/HANDOVER_v0.169.md) |
| `v0.168` | 2026-12-26 | 模块 7 完整诉请总述、第二轮虚拟填表与开发计划复核。两笔放款、部分还本和连带责任保证，核对诉请与事实。仅文档与测试样张。 | [HANDOVER_v0.168.md](docs/handover/HANDOVER_v0.168.md) |
| `v0.167` | 2026-12-26 | 模块 7 民间借贷候选模板离线核对。32 个变化格逐项对照、52 个未变格复核、13 项待决问题及 3 例模拟错误定位。仅文档，未改 Word 或业务代码。 | [HANDOVER_v0.167.md](docs/handover/HANDOVER_v0.167.md) |
| `v0.166` | 2026-12-26 | 模块 7 文书起草设计基线 v0.1：SPEC、67 份候选模板盘点、民间借贷要素式起诉状要素/槽位映射与所内填写口径、虚拟填表测试（21 勾选/102 未选，原模板未改）；**无业务代码变更、未跑全量测试** | [HANDOVER_v0.166.md](docs/handover/HANDOVER_v0.166.md) |
| `v0.165` | 2026-12-25 | 全任务超时统一放宽至 30 分钟；在单案对话、刑事阅卷、合同审查、法律文书起草 4 处新增就地「深度思考」开关（日常默认关闭，刑事阅卷/深度合同审查/复杂文书起草默认高档）；`1,260/1,260` 全测 + module7 PASS | [HANDOVER_v0.165.md](docs/handover/HANDOVER_v0.165.md) |
| `v0.164` | 2026-12-25 | 律所内外网预设与后台配置统一切换为 `hy4.1-flash` 并默认关闭思考（`no_think`），直连/视觉 `/responses`/dsh 全链路实测 `reasoning_tokens: 0`，`1,258/1,258` 全测 + module7 PASS | [HANDOVER_v0.164.md](docs/handover/HANDOVER_v0.164.md) |
| `v0.163` | 2026-12-25 | 合并 PR #11（B 侧模块 4/5/6/7 整合至 `main`），移除首页两条常驻开发提示框、恢复微信 Agent 全量 `skills/` 注入、修复 macOS Python 3.9 兼容并清理 WIP 文档声明；`1,258/1,258` 全测 + module7 PASS | [HANDOVER_v0.163.md](docs/handover/HANDOVER_v0.163.md) |
| `v0.162` | 2026-12-25 | 阿里云 `10443` 单机试点上线、`pro6000d` 91 名同事纯哈希鉴权同步（停用账号 401）、设置页单次填 Key 自动绑定云端；默认 `COLLAB_MODE=local` | [HANDOVER_v0.162.md](docs/handover/HANDOVER_v0.162.md) |
| `v0.161` | 2026-12-24 | 五类文件夹标记（民事/刑事/法顾/专项/破产）、`_案件标识.md`、移出/改分类反向安全改名、能力凭证授权（`folder_capability`）、管理接口与设置页填 Key 界面；1192 项全测通过，未部署云端 | [HANDOVER_v0.161.md](docs/handover/HANDOVER_v0.161.md) |
| `v0.160` | 2026-12-24 | 公共 CI 应用全测与可用 vendor 分层，Python 107/107；私有 Codex 执行计算仍由本机完整门禁承担，不伪造运行时 | [HANDOVER_v0.160.md](docs/handover/HANDOVER_v0.160.md) |
| `v0.159` | 2026-12-24 | Node 22 验包测试显式兼容无 sessionStorage 环境，保留全部权限与隐私断言；1185 项本地全测通过，不改生产代码 | [HANDOVER_v0.159.md](docs/handover/HANDOVER_v0.159.md) |
| `v0.158` | 2026-12-24 | 无 sessionStorage 时仅以内存保存验包 ID 与范围，不保存正文/路径/凭据；1185 项本地全测通过，重启仍需重新验包 | [HANDOVER_v0.158.md](docs/handover/HANDOVER_v0.158.md) |
| `v0.157` | 2026-12-24 | 补齐 Ubuntu CI Python 文档依赖，修复 Linux NFC 实际路径；团队待办定向 23/23、1185 项本地全测通过，不改变云端未部署边界 | [HANDOVER_v0.157.md](docs/handover/HANDOVER_v0.157.md) |
| `v0.156` | 2026-12-24 | 中央认证授权、事务事件、日志/待办/每日同步、私有草稿与版本、客户固定计划导出、加密备份及单条恢复；1185 项全测、真实中央/本机联调、独立审查和隔离浏览器通过；未部署云端或迁移真实数据 | [HANDOVER_v0.156.md](docs/handover/HANDOVER_v0.156.md) |
| `v0.155` | 2026-12-23 | 按确认 Demo 重构首页：万能输入固定 118px、月历独立右上、日程移下为全宽双列；保留全部页签/操作/当天日志，真实实现截图与联动验收、独立审查通过，`1099` 项全测通过并重启 3090 | [HANDOVER_v0.155.md](docs/handover/HANDOVER_v0.155.md) |
| `v0.154` | 2026-12-23 | 修复月历加入后万能输入框被等高拉伸：左右首页卡片顶部对齐、各自按内容布局，输入区恢复紧凑；新增真实浏览器高度断言，`1099` 项全测及联动验收通过，3090 已重启 | [HANDOVER_v0.154.md](docs/handover/HANDOVER_v0.154.md) |
| `v0.153` | 2026-12-23 | 首页右栏新增迷你月历：真实开庭/保全到期同日单点，点击显示当天事项与该日工作日志，返回保留月份；严格排除准备工作，日志 GET 支持可选日期；`696+258+4+140+1` 全测、独立审查修正与真实前后端隔离浏览器验收通过，3090 已重启核验 | [HANDOVER_v0.153.md](docs/handover/HANDOVER_v0.153.md) |
| `v0.152` | 2026-12-22 | 修复微信法院 PDF 只发文字、不发附件及“假成功”：接通根/子 Agent `present`、iLink AES/CDN 上传与 `file_item`，文字/附件状态分离且文字重放不重复发附件；新增“发送原件到微信”，无来源 fail-closed、符号链接拒绝；`694+251+4+140+1` 全测通过，目标 PDF 经授权真实单发一次并有独立附件 `sent` 审计，3090 已重启核验 | [HANDOVER_v0.152.md](docs/handover/HANDOVER_v0.152.md) |
| `v0.151` | 2026-12-21 | 首页“万能工作入口”确定性分流法院短信/送达链接到现有收件箱（等待暂存恢复后单次提交、无署名也可收件），普通文本可转待分析、工作日志保持原链路；右栏案件节点与未立项待办增加完成/延期/二次确认删除，未立项补齐版本化接口、取消墓碑与 Agent 删除审批；`679+249+4+140+1` 全测连续两次通过，隔离浏览器回归通过 | [HANDOVER_v0.151.md](docs/handover/HANDOVER_v0.151.md) |
| `v0.150` | 2026-12-21 | 第一批 UI 逻辑整改：统一线程选择代际、权威消息回读与活动线程原子同步；加固流式期间 CRUD、切页签恢复和取消终态语义；主动归档按线程归属并由服务端拒绝跨案写入；`675+245+4+140+1` 全测通过，隔离聊天生命周期浏览器回归通过 | [HANDOVER_v0.150.md](docs/handover/HANDOVER_v0.150.md) |
| `v0.149` | 2026-12-21 | 模块 3 团队日志与多用户任务整合 V5（可折叠协作、团队只读、合并角标、客户导出隔离）；修复 scope/cache/outbox、撤回父链与崩溃恢复、案件移除、路径与同名身份、排期当前 base 和轮询重试；`672+229+4+140+1` 全测通过，隔离浏览器验证团队只读、暂停共享、无记录人写保护和离线降级，3090 重启核验完成 | [HANDOVER_v0.149.md](docs/handover/HANDOVER_v0.149.md) |
| `v0.148` | 2026-12-21 | 合并模块七模板中心、个人写作风格、一案多文书与智能审校；加固 DOCX 全故事部件/XML 校验、持久化 `docType`、多角色身份段、风格脱敏与作者存储；统一异步生成、材料/风格 dirty、Word/历史保活及保存代际；`642+209+4+140+1` 全测通过，StrictMode 合成浏览器验收与 3090 重启核验完成 | [HANDOVER_v0.148.md](docs/handover/HANDOVER_v0.148.md) |
| `v0.147` | 2026-12-20 | 单案工作区 V5 重构（44px 紧凑上下文条、默认 `办案` 移除待办并拆为 `办案/待办事项/办案日志/案情资料` 四独立页签、AI 副驾驶固定居中 C 位、可调宽并按页签记忆的三栏壳、`TopBar` 增一级导航）；新增单案多对话线程（`chat_threads` + `thread_id` 物理隔离 `dsh` 会话、无损 `+ 新对话` / `历史 ▾` / `⋯` 二次确认菜单）；`600+118+4+140+1` 全测通过并重启 3090 实测 4 页签 Playwright 截图零报错 | [HANDOVER_v0.147.md](docs/handover/HANDOVER_v0.147.md) |
| `v0.146` | 2026-12-20 | 修复 v0.145 实测暴露的 `粤03民终` 漏拦、「收到起诉状」错算送达日、LLM 终审绕过、刑事提醒天数与 JSON 尾随报错，强制确认实际收到判决书日期（勿填落款日期）并新增确认计算器，补齐 `.field-control` 内边距与去双层红框；`598+118+4+140+1`、真实模型矩阵与三栏 Playwright 截图验收通过 | [HANDOVER_v0.146.md](docs/handover/HANDOVER_v0.146.md) |
| `v0.145` | 2026-12-19 | 修复单案聊天新增待办静默无反馈（补齐切换提示、自动滚顶与 `clarify` 自动展开表单），并全链路新增一审判决法定上诉期提醒（民事/行政 +15 日、刑事 +10 日、排除二审/终审，保全到期仍严禁推算）；`597+118+4+140+1` 通过并重启 3090 实测路由接口返回 `2027-01-03` | [HANDOVER_v0.145.md](docs/handover/HANDOVER_v0.145.md) |
| `v0.144` | 2026-12-19 | 移除首页「记录工作日志」输入框聚焦时的双层红色边框，保留柔和浅色边框与白底过渡；Web 构建与 118/118 通过，Playwright 聚焦截图核验通过 | [HANDOVER_v0.144.md](docs/handover/HANDOVER_v0.144.md) |
| `v0.143` | 2026-12-19 | 优化首页「记录工作日志」Hero 卡片垂直空间分配，编辑框随卡片等高自适应舒展，彻底消除无日志时的中部空白带；Web 构建与 118/118 通过，`1440×900` / `1280×800` 截图核验通过 | [HANDOVER_v0.143.md](docs/handover/HANDOVER_v0.143.md) |
| `v0.142` | 2026-12-19 | 工作台首页 V3 重构：保留原版连越律所 Logo，「记录工作日志」置顶为主视觉焦点，「日程与待办」收窄为右侧常驻栏，案件分类数量内嵌至四色标题胶囊并改疏朗 3 列网格；新增独立「日程与团队任务排期」页（人员泳道/本周时间轴/月历视图，下沉导入总控排期，支持拖拽改派与空列自动折叠）；Web 118/118 通过、3090 双页 Playwright 截图验收零报错 | [HANDOVER_v0.142.md](docs/handover/HANDOVER_v0.142.md) |
| `v0.141` | 2026-12-19 | 修复同案两位受托人各收一张传票时被误判为「庭审冲突」：`workflowService.ts` 与首页 `dashboardReview.ts` / `TodayDashboard.tsx` 排除「处理法院文书：开庭传票」类文书办理待办并按「同案 + 同一开庭时间」折叠场次；`workflow.test.js` 8/8、Web 118/118 通过并重启 3090 核验 `conflictDays: 0` | [HANDOVER_v0.141.md](docs/handover/HANDOVER_v0.141.md) |
| `v0.140` | 2026-12-19 | 修复三栏展开时单案「待办与日志」双栏中待办卡片被右侧按钮挤成竖排与按钮溢出的问题（紧凑双栏改为上下两行 + 按钮自动换行），同步修复日志输入框 placeholder 顶部裁切；Web 构建与 117/117 测试通过并重启 3090 | [HANDOVER_v0.140.md](docs/handover/HANDOVER_v0.140.md) |
| `v0.139` | 2026-12-19 | 模块 1 微信法院文书归档闭环升级：新增 `courtCaseMatcher.ts` 整批联合多维案件召回（当事人全称/企业字号简称 + 案由 + 目录 + 卷内只读案号核验）并输出编号候选建议；支持回复编号、直接回复案件名及「放到这个项目」指代消解；向微信 `dsh` 主 Agent 注入待归档上下文防止误判；同批传票案号归一化与待办幂等去重；589+117+4+140+1 全测通过并重启 3090 | [HANDOVER_v0.139.md](docs/handover/HANDOVER_v0.139.md) |
| `v0.138` | 2026-12-18 | 模块 6 画像候选 B1 完整闭环（服务层、六段抽取管线、候选路由、`CaseInfoPanel` 接线、19 项服务端 + 2 项 Web 新测试）；A-5 Windows 测试门禁清零（45 fail → 0 fail，服务端 584/582/0/2）；A-6 C1 剩余 5 个解析调用点显式策略；`pnpm build` exit 0、Web 117/117、MCP 4/4、Python 140/140；3090 重启并校验健康与首页资源 | [HANDOVER_v0.138.md](docs/handover/HANDOVER_v0.138.md) |
| `v0.137` | 2026-12-18 | A 侧完成 A-1～A-4 解除 B 侧阻塞：落地 B1 编号 SQL 迁移基座（`dbMigrations.ts`、`migrateCli.ts`、`0001_case_profile_candidates.sql`）、`db.ts` 保存保留 `fieldManualEdits`、`PATCH profile` 登记六字段手填变更并书面确认共享写域；561+115+4+140+1 全测通过并重启 3090 | [HANDOVER_v0.137.md](docs/handover/HANDOVER_v0.137.md) |
| `v0.136` | 2026-12-18 | 工作交接（非发布；仅文档）：B 侧开发暂停等待 A；新增 B1 接口契约与候选表 DDL 草案、待拍板决策简报、A 侧待实现清单、版本说明书；同步远端 `main`；无代码变更、未打 tag | [HANDOVER_v0.136.md](docs/handover/HANDOVER_v0.136.md) |
| `v0.135` | 2026-12-18 | PR #1–#6 已合并：模块 6 证据目录规则服务端化、抽取纯逻辑与共享类型、画像候选确认区独立组件与前端测试、Windows LOCAL_SKILL_DIRS 分隔符修复；Web 115/115、抽取定向 17/17、localSkillDirs 4/4；未打 tag | [HANDOVER_v0.135.md](docs/handover/HANDOVER_v0.135.md) |
| `v0.134` | 2026-12-17 | 工作交接（非发布；PR #1 未合并）：修复模块 5 Python 生成器执行计算表的 Windows 默认 Node 路径（`node.exe`），新增跨平台路径测试；无环境变量下 140 tests OK，5F+9E 清零 | [HANDOVER_v0.134.md](docs/handover/HANDOVER_v0.134.md) |
| `v0.133` | 2026-12-17 | 工作交接（非发布；PR #1 未合并）：确认 git 线为发布线；移植绿色包构建脚本/启动器，内置 Poppler 26.09.0 与完整 LibreOffice 26.8.3.1（不裁剪）；启动器注入运行环境变量与子进程 PATH，服务端支持 Windows/包内 LibreOffice 探测与 profile URL 修复，修复 Windows DSH 启动，补齐 `apps\server\assets`；`contract-review`/`build-evidence-bundle` 随包分发；工作区外绿色包构建、技能联调与本机验收通过；未新增测试失败 | [HANDOVER_v0.133.md](docs/handover/HANDOVER_v0.133.md) |
| `v0.132` | 2026-12-17 | 工作交接（非发布；PR #1 未合并）：WorkBuddy 技能筛选与模块 4/6 迁移（`contract-review` 3.4.1、`build-evidence-bundle` 19.0.1）；`build-evidence-bundle` 支持 `--app-root`/环境变量动态解析目标软件内置 LibreOffice/Poppler；完整 LibreOffice（不裁剪）与 Poppler 内置目标软件方案已定待实施；无业务代码改动 | [HANDOVER_v0.132.md](docs/handover/HANDOVER_v0.132.md) |
| `v0.131` | 2026-12-16 | 统一协作基线（B 侧迁移）：将本地 v0.172 已验证的 C1 文档入口收敛与模块 5 模板治理迁移到远端 8+1 架构，保留远端 v0.130、`nutstoreGuard` 与协作文档；OCR 继续使用 PRO 4000，测试门禁在 Windows 运行并保持 macOS 兼容；服务端/Web/MCP/Python 测试结果见交接（Web 108/108、MCP 4/4、服务端与 Python 的 Windows 既有环境失败已与基线逐项对比） | [HANDOVER_v0.131.md](docs/handover/HANDOVER_v0.131.md) |
| `v0.130` | 2026-12-16 | 记录日志支持逐条撤销待归口记录：页面内二次确认、原文恢复编辑框、已归口数据保护及 Agent 高危审批；506+87+4+120+1 全测与隔离浏览器验收通过并重启 3090 | [HANDOVER_v0.130.md](docs/handover/HANDOVER_v0.130.md) |
| `v0.129` | 2026-12-14 | 8+1 模块化架构地基改造：落盘 `docs/architecture/modules.md`、实现 `nutstoreGuard.ts` 坚果云防冲突守卫、拆分后端 9 模块路由与前端模块化 API 并预建 4 新模块骨架；本机 SQLite 主库安全迁出共享坚果云至 `~/LitigationHarnessLocal`，504+84+4+120+1 全测通过并重启 3090 | [HANDOVER_v0.129.md](docs/handover/HANDOVER_v0.129.md) |
| `v0.128` | 2026-12-10 | 修复工作日志未能推荐案件归口：从案名提取双方/单方当事人及主体关键词按匹配度推荐候选案件，并自动补算历史空候选待办；500+84+4+120+1 全测通过并重启 3090 | [HANDOVER_v0.128.md](docs/handover/HANDOVER_v0.128.md) |
| `v0.127` | 2026-12-07 | 单案「待办与日志」合并双栏，支持模块化拖拉待办转日志、日志编辑/删除确认、顶层仅限本案最高级 AI 批量主控（含内联二次确认与跨案 403 硬拦截）及 AI 思考动画；499+84+4+120+1 全测、隔离 Chrome 验收通过并重启 3090 | [HANDOVER_v0.127.md](docs/handover/HANDOVER_v0.127.md) |
| `v0.126` | 2026-12-06 | 合并远端 v0.125 与当前分支审计/OCR修复；金助理默认全链路屏蔽，保留本地建案与委托手续；修复相对保存路径，三轮 Chrome 共 54 份下载文书、494+84+3+120+1 全测通过并重启 3090 | [HANDOVER_v0.126.md](docs/handover/HANDOVER_v0.126.md) |
| `v0.125` | 2026-12-06 | 工作台新增 Qwen low/medium/high 三档设置，默认 low；直连、视觉、网页办案、工作流和微信 dsh 统一使用当前档位，切换后重建对应内核；真实 Qwen dsh low 冒烟通过 | [HANDOVER_v0.125.md](docs/handover/HANDOVER_v0.125.md) |
| `v0.124` | 2026-12-06 | Agent 高危操作审批闸门（审批中心）：破坏性操作批准前只建单不执行、批准后按原参数执行，指纹幂等；high 必批（含 approve_）、critical 硬拒绝、常规写留痕不批；UI 人工直连不挂审批仅 agent 通道挂起；接入 5 个删除/移出端点；TopBar 审批铃铛+审批中心弹窗；微信主控 prompt 防线。471 项服务端、81 项 Web 与四包构建通过 | [HANDOVER_v0.124.md](docs/handover/HANDOVER_v0.124.md) |
| `v0.123` | 2026-12-04 | 外网千问 dsh 路由使用 Responses，恢复原生图片输入 | [HANDOVER_v0.123.md](docs/handover/HANDOVER_v0.123.md) |
| `v0.122` | 2026-12-04 | 微信案卷字段查询限于已定位案件及相关材料，支持本机 OCR | [HANDOVER_v0.122.md](docs/handover/HANDOVER_v0.122.md) |
| `v0.121` | 2026-12-04 | 未立项待办直接预览原件和归档，主控页新增微信 Bot 沟通记录 | [HANDOVER_v0.121.md](docs/handover/HANDOVER_v0.121.md) |
| `v0.120` | 2026-12-04 | 新增案件确认入口固定可见，保留人工勾选与分类，登记结果更新看板 | [HANDOVER_v0.120.md](docs/handover/HANDOVER_v0.120.md) |
| `v0.119` | 2026-12-04 | AI 对话统一 dsh，内置 Skill 理解办案指令、待办和收件指导 | [HANDOVER_v0.119.md](docs/handover/HANDOVER_v0.119.md) |
| `v0.118` | 2026-12-04 | 统一案件搜索与快速换案，支持暂存续办、原件下载、批量归档及既有案件直接生成委托 Word | [HANDOVER_v0.118.md](docs/handover/HANDOVER_v0.118.md) |
| `v0.117` | 2026-12-04 | 生产标准审查，修复台账迁移、归档回滚与误去重、原件编辑和模型故障降级 | [HANDOVER_v0.117.md](docs/handover/HANDOVER_v0.117.md) |
| `v0.116` | 2026-12-04 | 复审修复同步根离线与基线、收件校验和并发归档、转入失败后保留原待办、委托向导保留当事人别名 | [HANDOVER_v0.116.md](docs/handover/HANDOVER_v0.116.md) |
| `v0.115` | 2026-12-03 | 主界面新增“同步管理”入口，可直接管理监控根、排除与恢复；修复点 X 没反应：页面内二次确认替代原生 confirm，“识别坚果云目录”不再把已排除根加回监控，扫描器统一跳过排除根。服务端 450/450、Web 80/80、四包构建与应用内浏览器实测通过 | [HANDOVER_v0.115.md](docs/handover/HANDOVER_v0.115.md) |
| `v0.114` | 2026-12-03 | 同步文件夹 X 改为“排除同步文件夹”：写 `_工作台-排除同步文件夹.json` 跨机标记、停扫并从监控根移除，级联隐藏该根及子目录下已登记案件（保留登记可恢复）；扫描页新增已排除区块与恢复显示。服务端 450/450、Web 80/80、四包构建通过 | [HANDOVER_v0.114.md](docs/handover/HANDOVER_v0.114.md) |
| `v0.113` | 2026-12-03 | 微信法院短信自动下载并整批只问一次归档方式：案号精确匹配询问是否归档并自动登记待办；未匹配可回复「暂未归档」进入可配置暂存目录；庭期/到期日改用 AI 原文引句校验，不用正则抓取；暂未归档目录在初始设置询问、设置页可改并自动从案件扫描排除。服务端 447/447、Web 80/80、MCP 3/3、四包构建通过 | [HANDOVER_v0.113.md](docs/handover/HANDOVER_v0.113.md) |
| `v0.112` | 2026-12-03 | 手动勾选登记优先于历史排除标记：自动清除 `_并非案件项目.md`、把 `_案件元数据.json` excluded 改为 false、删除本机同路径排除记录后正常登记，并提示「已覆盖原排除标记」；AI 扫描仍自动跳过标记目录。服务端 436/436、Web 80/80、四包构建通过 | [HANDOVER_v0.112.md](docs/handover/HANDOVER_v0.112.md) |
| `v0.111` | 2026-12-03 | 移出平台改为写入跨机可同步排除标记（`_案件元数据.json` excluded + `_并非案件项目.md`），另一台电脑扫描/手动登记均跳过；恢复自动清标记；已登记案件收到标记后从主清单隐藏。历史排除清单可一键补写，真实库 18 条成功、2 条目录缺失。服务端 435/435、Web 80/80、四包构建通过；3090 已自动重启 | [HANDOVER_v0.111.md](docs/handover/HANDOVER_v0.111.md) |
| `v0.110` | 2026-12-03 | 收件箱浅粉色移至真正的短信输入框，外层恢复中性卡片；统一全项目共享文本框/下拉的常驻边框和聚焦态，覆盖 31 个漏边框实例，保留组合输入单边框；后续 UI 仅做桌面端，不考虑手机竖屏 | [HANDOVER_v0.110.md](docs/handover/HANDOVER_v0.110.md) |
| `v0.109` | 2026-12-03 | 法院短信结果拆分“归档/添加待办”：未立项只创建独立待办，原件留收件箱暂存，不建案件不复制文件；首页未来事项新增未立项待办区块，可完成；正式归档后自动完成同收件项待办。服务端 434/434、Web 79/79、四包构建与 Playwright 首页验收通过；3090 已自动重启 | [HANDOVER_v0.109.md](docs/handover/HANDOVER_v0.109.md) |
| `v0.108` | 2026-12-03 | 添加案件新增“勾选文件夹直接登记”：多选坚果云/本机目录 → 确认页 → 直接登记，不跑 AI；支持批次类型与逐个移除。AI 扫描报错时按钮改为明确文案并提示改用手动入口。Web 79/79、构建与 Playwright 实测通过；3090 已自动重启 | [HANDOVER_v0.108.md](docs/handover/HANDOVER_v0.108.md) |
| `v0.107` | 2026-12-03 | 个人委托清单补身份证正反面复印件；修复所函抬头，案件资料录入办案机关后可直接生成单份 Word | [HANDOVER_v0.107.md](docs/handover/HANDOVER_v0.107.md) |
| `v0.106` | 2026-12-03 | 文件夹选择器新增“快速进入”：自动列出 23 个坚果云同步根 + 本机案卷根，点击直接跳转；确认路径写入“最近使用”，建案向导记住上次案件父目录；所有共享选择器入口同时生效。Web 78/78、构建与 Playwright 实测通过；3090 已自动重启 | [HANDOVER_v0.106.md](docs/handover/HANDOVER_v0.106.md) |
| `v0.105` | 2026-12-03 | 修复法院短信「法庭调查」通知不生成开庭事项：新增法庭调查/庭前会议/听证/庭询关键词与 PDF 换行两段式抽取；本次 case_8046cd62 的 2026-12-22 09:30 法庭调查已补登记并在 dashboard/3090 可见。服务端 429/429、构建通过；运行中 3090 需重启后新短信生效 | [HANDOVER_v0.105.md](docs/handover/HANDOVER_v0.105.md) |
| `v0.104` | 2026-12-03 | 修复委托手续 CLI 并发覆盖、金额误读、刑事授权阶段倒序以及必填事实占位 | [HANDOVER_v0.104.md](docs/handover/HANDOVER_v0.104.md) |
| `v0.103` | 2026-12-03 | 委托手续支持 Agent 定向生成及 Word 下载，修复双律师漏名、个人授权书误写起诉方、刑事授权和阶段、收费冲突与会见信分页 | [HANDOVER_v0.103.md](docs/handover/HANDOVER_v0.103.md) |
| `v0.102` | 2026-12-02 | 委托手续生成实测与三处修复：刑事本人委托凭明确「本人」关系放行（关系不明仍拒绝并指引）；单律师时清理律师2空槽（指派句「、律师」、函件行尾、空白第二受委托人块），非文字指纹不变量保持；输入校验错误改返 400。Python 110/110、服务端 427/427、Web 78/78 与隔离实测通过 | [HANDOVER_v0.102.md](docs/handover/HANDOVER_v0.102.md) |
| `v0.101` | 2026-12-02 | 修复传票庭期未自动登记与收件箱对话输入框锁死：庭期抽取支持广东高院传票「应到时间」版式并容忍 PDF 空白日期，手动确认归档默认勾选登记开庭/保全（可取消），对话输入框不再因空清单禁用；已归档的梁建忠案 12-23 法庭调查按幂等口径补登入首页未来事项 | [HANDOVER_v0.101.md](docs/handover/HANDOVER_v0.101.md) |
| `v0.100` | 2026-12-02 | 修复团队待办设置页刷新不重新发现成员：`GET /api/team-todos/config` 只读缓存配置不做发现，新建成员文件夹在设置页怎么刷新都看不到；改为读取配置即成员发现（与待办面板总览一致），刷新即可识别。新增回归测试；真实 3090 复现并确认根因 | [HANDOVER_v0.100.md](docs/handover/HANDOVER_v0.100.md) |
| `v0.99` | 2026-12-02 | 记录日志支持「未委托事项」：勾选后不归入案件直接保存（case_id 可空迁移），并按幂等 operationId 自动生成团队待办（记录人=当前记录人），可办结/改派；待办未配置时明确报错不静默降级，与归入案件互斥。同轮把 v0.98 分类数字修复随发布目录更新一起上线 3090。424 项服务端、78 项 Web 与四包构建通过；真实库复制件迁移演练通过 | [HANDOVER_v0.99.md](docs/handover/HANDOVER_v0.99.md) |
| `v0.98` | 2026-12-02 | 修复点击“民事/行政案件”后刑事/常年顾问/非诉分类数字变 0：分类卡数字只跟随状态、搜索、承办人，不跟随当前选中分类；列表与“当前筛选”仍按分类过滤。Web 78/78、构建通过；Playwright 实测四个数字保持 265/26/32/80 | [HANDOVER_v0.98.md](docs/handover/HANDOVER_v0.98.md) |
| `v0.97` | 2026-12-02 | 合同审查/修改不再作为独立案件：扫描提示词与确定性规则双保险，仅诉讼/仲裁/执行案件或常年顾问/项目容器保留；设置页新增“合同审查子项清理”，可检查并移出历史遗留案件（清理平台索引、保留日志、不动案卷文件）；真实库命中 13 个，dry-run 未执行。423 项服务端、77 项 Web、3 项 MCP 与四包构建通过 | [HANDOVER_v0.97.md](docs/handover/HANDOVER_v0.97.md) |
| `v0.96` | 2026-12-02 | 自动识别坚果云同步目录：只读 `~/.nutstore/db/nutstore.db` 的 `sandbox_name.absPath`，本机识别 23 个同步根 + 1 个本机案卷根；扫描页新增“识别坚果云目录/一键扫描坚果云”，重建索引自动使用全部同步根；导出报告列出不可访问目录。419 项服务端、77 项 Web、3 项 MCP 与四包构建通过 | [HANDOVER_v0.96.md](docs/handover/HANDOVER_v0.96.md) |
| `v0.95` | 2026-12-02 | 修复收件箱法院文书默认推荐到「答辩意见」：根因是真实目录加载后取 `dirs[0]`；新增共享目录推荐，法院文书优先真实「法院文件」、其次「法院程序文件/court-docs」等相似目录，均无则新建「法院文件」；确认归档、短信自动归档、案卷内自动归档与对话指导统一复用。416 项服务端、77 项 Web、3 项 MCP 与四包构建通过 | [HANDOVER_v0.95.md](docs/handover/HANDOVER_v0.95.md) |
| `v0.94` | 2026-12-02 | 案卷根目录新增 `_案件元数据.json` 与 `case_identity_bindings`，跨电脑（同一坚果云、不同挂载路径）复用同一案件身份，状态/分类/承办人/排除磁盘优先；设置页新增导出元数据与从案卷重建索引（dry-run/执行）；不同步数据库、索引和扫描状态。416 项服务端、77 项 Web、3 项 MCP 与四包构建通过 | [HANDOVER_v0.94.md](docs/handover/HANDOVER_v0.94.md) |
| `v0.93` | 2026-12-02 | 合同审查/审核/审阅/修订一律不计入非诉专项，扫描提示词新增硬规则并加确定性兜底；存量 12 件合同审查案件由非诉专项校正为常年顾问（97→85、36→48），数据库已备份。397 项服务端测试、77 项 Web、3 项 MCP 与四包构建通过 | [HANDOVER_v0.93.md](docs/handover/HANDOVER_v0.93.md) |
| `v0.92` | 2026-12-02 | 微信自然语言切换为 dsh 原生全权限主控：发送人级持久会话、全电脑工作区、原生工具与 skill 自动发现，不再维护自然语言正则路由、自研白名单或 direct 备用脚本。583 项测试、四包构建及真实 dsh 原生 write 验收通过 | [HANDOVER_v0.92.md](docs/handover/HANDOVER_v0.92.md) |
| `v0.91` | 2026-12-02 | 修复微信法院短信把平台首页 HTML 下载成 zxfw.bin：全国法院链接强制走专用 PDF API，多份文书整批下载/确认/识别，通用下载与历史确认均拦截 HTML。原链接实测取得真实 PDF；578 项测试与四包构建通过 | [HANDOVER_v0.91.md](docs/handover/HANDOVER_v0.91.md) |
| `v0.90` | 2026-12-02 | 所有通用目录选择窗口固定支持新建子文件夹；单选进入目标目录后一次选定，不再右上/右下重复确认；多选保留跨目录勾选并区分加入与确定。575 项测试、四包构建与全部 8 入口隔离 Chrome 验收通过 | [HANDOVER_v0.90.md](docs/handover/HANDOVER_v0.90.md) |
| `v0.89` | 2026-12-02 | 结案仅写案件文件夹 JSON，不写 SQLite/摘要/台账、不处理 PDF；结案后仍可按待归档筛选并打开，旧归档误标只读恢复，归档上线前拒绝新 archived。575 项测试、四包构建与隔离点击验收通过 | [HANDOVER_v0.89.md](docs/handover/HANDOVER_v0.89.md) |
| `v0.88` | 2026-12-02 | 取消微信发送人强制绑定的三层门禁，未绑定也可问答、查询、下载、建任务和创建团队待办；绑定仅作可选署名，未绑定待办沿用当前记录人或进入“微信发送人”栏。575 项测试、四包构建与真实默认团队服务落盘读回验证通过 | [HANDOVER_v0.88.md](docs/handover/HANDOVER_v0.88.md) |
| `v0.87` | 2026-12-02 | “我的案件”四个分类数字与当前筛选总数直接跟随最终可见清单，随状态、搜索、承办人和分类实时联动；默认在办与最终归档隐藏不变。570 项测试、四包构建与隔离浏览器验收通过 | [HANDOVER_v0.87.md](docs/handover/HANDOVER_v0.87.md) |
| `v0.86` | 2026-12-02 | 主界面默认清单、顶部数字和分类卡统一仅算在办；最终归档从清单与快速切换隐藏但保留档案；已结案目录按完整路径覆盖存量、新建和直接扫描后代，人工改态优先。569 项测试、四包构建与隔离浏览器验收通过 | [HANDOVER_v0.86.md](docs/handover/HANDOVER_v0.86.md) |
| `v0.85` | 2026-12-02 | 收件箱新增保全到期提醒：明示到期日规则提取（不推算），勾选或精准自动归档时幂等登记待办（30/15/7/1 天提醒），重复拖入可补登记；修复"保全文书入卷却无待办"缺口。563 项测试、四包构建通过 | [HANDOVER_v0.85.md](docs/handover/HANDOVER_v0.85.md) |
| `v0.84` | 2026-12-02 | 收件箱交互整改：短信卡片与输入框常驻实边框（修复 0 宽边框）；文件陆续入队、点按钮整批统一分析，支持追加/移出/失败退回。552 项测试、四包构建通过 | [HANDOVER_v0.84.md](docs/handover/HANDOVER_v0.84.md) |
| `v0.83` | 2026-12-02 | 微信法院文书：空案号唯一当事人兜底关联（不放宽短信自动归档）、PDF 排版空白日期校验、庭期待确认提示；OCR 失败真实原因写入回执与卡片。552 项测试、四包构建、3090 状态接口验证通过；上游 MinerU 鉴权/超时仍待部署侧处理 | [HANDOVER_v0.83.md](docs/handover/HANDOVER_v0.83.md) |
| `v0.82` | 2026-12-02 | 修复纯磁盘案卷案号匹配失灵（黄伟俊传票）：案名当事人召回 + 卷内正文案号核验，唯一命中才精准匹配，实机只读核验 474ms 命中；收件箱短信入口卡片化醒目改造。552 项测试、四包构建通过 | [HANDOVER_v0.82.md](docs/handover/HANDOVER_v0.82.md) |
| `v0.81` | 2026-12-02 | 收件箱法院短信自动化：送达链接自动下载 zxfw 法院文书，仅案号唯一精确命中才自动归档，其余逐条单独提问；540 项测试、四包构建通过；真实送达链接待实机验收 | [HANDOVER_v0.81.md](docs/handover/HANDOVER_v0.81.md) |
| `v0.80` | 2026-12-02 | 微信法院文书：扫描件 MinerU 兜底 OCR、案号唯一关联、仅在文书明示日期时自动记开庭/保全到期待办（缺失不推算）；后台异步文本回执；508 项测试与四包构建通过 | [HANDOVER_v0.80.md](docs/handover/HANDOVER_v0.80.md) |
| `v0.79` | 2026-12-02 | 收件箱新增「对话指导 AI 分拣」聊天窗口：自然语言纠正归档建议，模型回复 + 结构化动作经服务端校验后应用到暂存清单；只改建议不动案卷，归档与开庭确认保持人工。519 项测试、四包构建通过；真实模型多轮对话待实机验收 | [HANDOVER_v0.79.md](docs/handover/HANDOVER_v0.79.md) |
| `v0.77` | 2026-12-02 | 金助理 API 立案通道实机跑通保存项目：官方同源端点、必填字段补齐、真实项目编号与独立回查。502 项测试、四包构建通过；申请提交仍待合同文档与新版审批链适配 | [HANDOVER_v0.77.md](docs/handover/HANDOVER_v0.77.md) |
| `v0.76` | 2026-12-02 | 微信下载文件支持信息提取与摘要回执：本地解析 + 模型抽关键字段，纯文本发回微信；隐私模式自动降级；实机对历史发票提取并发送成功 |
| `v0.75` | 2026-12-02 | 微信下载文件交付修复：补扩展名、确认后登记、卡片可打开与另存到案卷；497 项测试与四包构建通过 |
| `v0.74` | 2026-12-02 | 金助理保存项目与申请立案改为工作台一次 API 调用：页面内同源契约重放、自动回执与独立回查；不再逐项代点浏览器。494 项测试、四包构建通过 | [HANDOVER_v0.74.md](docs/handover/HANDOVER_v0.74.md) |
| `v0.73` | 2026-12-02 | 金助理凭据、浏览器资料和台账隔离。488 项测试、四包构建及隔离浏览器实测通过 | [HANDOVER_v0.73.md](docs/handover/HANDOVER_v0.73.md) |
| `v0.72` | 2026-12-02 | 全功能回归修复。加强案件与文件隔离、台账和总控一致性、委托手续恢复、团队待办与微信身份校验。487 项测试和四包构建通过 | [HANDOVER_v0.72.md](docs/handover/HANDOVER_v0.72.md) |
| `v0.71` | 2026-12-01 | 坚果云团队待办：目录发现成员、人员分栏派活、办结/历史回复/恢复/改派、不可变事件与冲突归并；微信身份绑定和幂等回执；232+55 测试与真实后端隔离 GUI 通过，真实坚果云/微信未调用 | [HANDOVER_v0.71.md](docs/handover/HANDOVER_v0.71.md) |
| `v0.70` | 2026-12-01 | 委托手续与金助理核心复审：统一事实源、严格费用/文书校验、原子复制与失败回滚、生成后预览；准备单自动核对和逐人官方匹配，保存后冻结，审批观察/登记分离；203+46 测试、Python 107/107、GUI/QuickLook/官方不保存 smoke 通过 | [HANDOVER_v0.70.md](docs/handover/HANDOVER_v0.70.md) |
| `v0.69` | 2026-12-01 | 刑事阅卷正式上线：精确 PDF 多选、预检/OCR 确认、取消续阅与四份 MD；办案引擎停止/超时/断流终态；金助理真实选项、风险前期金额和默认叶慧如审批人；首页待复核、资料自动保存与通用批量管理；179+41 测试、四包构建与隔离 E2E 通过 | [HANDOVER_v0.69.md](docs/handover/HANDOVER_v0.69.md) |
| `v0.68` | 2026-12-01 | 旧版 `.doc` 纳入磁盘检索（textutil / LibreOffice 转临时目录，绝不写案卷）；针对性问答命中 doc 并读出保全措施与金额；153+20 测试通过；实机出站把模型基于起诉状的回答发到微信成功；PDF 留到以后 | [HANDOVER_v0.68.md](docs/handover/HANDOVER_v0.68.md) |
| `v0.67` | 2026-12-01 | 微信助理改为纯文件系统检索：不查数据库、不依赖台账案件清单，直接按目录名定位案卷文件夹并只读遍历文本文件；纯磁盘端到端命中起诉状并给出身份证号；152+20 测试通过 | [HANDOVER_v0.67.md](docs/handover/HANDOVER_v0.67.md) |
| `v0.66` | 2026-12-01 | 微信助理补上案卷目录磁盘检索：只读遍历 + `mammoth` 提取 docx 正文，台账没登记的文件也能找到；真实端到端验证命中起诉状并直接给出身份证号；152+20 测试通过 | [HANDOVER_v0.66.md](docs/handover/HANDOVER_v0.66.md) |
| `v0.65` | 2026-12-01 | 案件总览新增四类全部登记统计与点击筛选联动；卡片压缩留白、补充类别徽标并支持桌面三/四列；151+20 测试与多宽度实际页面验收通过 | [HANDOVER_v0.65.md](docs/handover/HANDOVER_v0.65.md) |
| `v0.64` | 2026-12-01 | 微信助理去掉「先锁定案件」门禁：自然语言直接跨案件检索材料（正文片段 + 文件名线索）并交给模型作答，不再要求补充案号/判冲突；151+20 测试与真实台账+真实模型端到端验证通过 | [HANDOVER_v0.64.md](docs/handover/HANDOVER_v0.64.md) |
| `v0.63` | 2026-12-01 | 微信助理自然语言改由模型判定案件：删除规则门禁，改为用户原话宽松召回 → 对话模型判定案件 → dsh 带材料真正回答；152+18 测试与真实模型验证（黄伟俊/张谢欢均正确定位）通过 | [HANDOVER_v0.63.md](docs/handover/HANDOVER_v0.63.md) |
| `v0.62` | 2026-12-01 | 修复新增文件夹检查无入口：案件总览常驻「新增检查」；「重新扫描」改名「核对同步」并明确只删失效登记、不动文件；构建与资源哈希核对通过 | [HANDOVER_v0.62.md](docs/handover/HANDOVER_v0.62.md) |
| `v0.61` | 2026-12-01 | 疑似误扫批量核查：按嵌套/不纳入看板/已结案只读分组（去重 521 件），案件总览「批量核查」勾选+预览后批量移出平台，只删登记、物理文件夹零改动；148 测试通过 | [HANDOVER_v0.61.md](docs/handover/HANDOVER_v0.61.md) |
| `v0.60` | 2026-12-01 | 单案「这不是案件」移出平台：只删登记与索引，物理文件夹零改动不写标记；排除清单防重扫收回、设置页可恢复；替换旧并非案件项目；146 测试与 3090 冒烟通过 | [HANDOVER_v0.60.md](docs/handover/HANDOVER_v0.60.md) |
| `v0.59` | 2026-12-01 | 修复选中案件文件夹却扫描不出来：扫描根目录本身参与 AI 判定（容器误判保护、根案件去重、relPath 兜底）；真实目录样例仲裁案端到端识别为仲裁案；140 项测试通过 | [HANDOVER_v0.59.md](docs/handover/HANDOVER_v0.59.md) |
| `v0.58` | 2026-12-01 | 工作日志本机署名与作者快照；一键或自然语言导出客户版 Word 两列表格和 MQC JPG 时间轴，支持 MCP 调用，不含内部过程或律师姓名；137+18 测试、全量构建、真实 MQC 与隔离 GUI 导出验收通过。刑事阅卷仅发布详细 UI spec，功能未实施 | [HANDOVER_v0.58.md](docs/handover/HANDOVER_v0.58.md) |
| `v0.57` | 2026-12-01 | 关掉手机 VPN 后扫码绑定成功、消息往返全链路实机打通；新增自然语言询问（定位案件后复用 dsh Agent 回答，不设默认案件）、受理提示与重启状态修正；133+17 测试、全量构建通过 | [HANDOVER_v0.57.md](docs/handover/HANDOVER_v0.57.md) |
| `v0.56` | 2026-12-01 | 修复微信助理扫码：改用官方 `qrcode_img_content`（微信 liteapp 链接）生成二维码，补齐重启后扫码轮询恢复与禁缓存；131+17 测试、全量构建及 3090 实证通过，真机绑定待复测 | [HANDOVER_v0.56.md](docs/handover/HANDOVER_v0.56.md) |
| `v0.55` | 2026-11-30 | 新增微信助理：微信 ClawBot / iLink 出站长轮询内嵌服务端，设置页「本机环境」扫码绑定卡片，自包含指令白名单（查询／链接归档／起草受理）与摘要回执；130+17 测试、全量构建及 3090 端点自检通过，真机扫码待验证 | [HANDOVER_v0.55.md](docs/handover/HANDOVER_v0.55.md) |
| `v0.54` | 2026-11-30 | 单案工作区默认「办案」，办案／待办／日志／案件资料改为真实互斥页签；移除主功能折叠与重复入口，统一快捷工作、收材料／仅引用语义，精简消息、归档卡和资料编辑；118+17 测试、全量构建及实际页面只读验收通过 | [HANDOVER_v0.54.md](docs/handover/HANDOVER_v0.54.md) |
| `v0.53` | 2026-11-30 | P0 修复：本地/内网模型经 litigation-local 路由统一接入 dsh 内核（自动压缩与会话持久化按真实 256k 窗口生效）；修复重启后 dsh 会话静默丢失与工具轨迹丢失；同版并入拖入对话框仅引用外部文件（不复制／不解析／不入库）、归档卡撤销收录与完整可恢复回滚、补齐 pdfjs wasm 解码器修复扫描 PDF 预览文字层丢失；118+15 测试、全量构建与独立浏览器 E2E 验收通过 | [HANDOVER_v0.53.md](docs/handover/HANDOVER_v0.53.md) |
| `v0.52` | 2026-11-30 | 首页展示全部已登记的未来事项，方便提前准备远期庭审。 | [HANDOVER_v0.52.md](docs/handover/HANDOVER_v0.52.md) |
| `v0.51` | 2026-11-30 | 庭前准备 Skill，支持争议焦点、证据定位和补证底稿。完成工作流审查和隔离性能基线。 | [HANDOVER_v0.51.md](docs/handover/HANDOVER_v0.51.md) |
| `v0.50` | 2026-11-30 | 待办删除修复、按文件夹勾选 PDF 转 MD、案件详情与办案日志、首页自然语言归档 | [HANDOVER_v0.50.md](docs/handover/HANDOVER_v0.50.md) |
| `v0.49` | 2026-11-30 | 待办可修改／二次确认删除，重复表格导入按同案同庭期去重且同步保留人工改动；添加案件退出清空候选、指定目录可选自动增量检查、文件夹按创建时间最新在前；96+7 测试及连续两轮隔离 GUI 验收通过 | [HANDOVER_v0.49.md](docs/handover/HANDOVER_v0.49.md) |
| `v0.48` | 2026-11-30 | 金助理立案稳定性修复：结构化准备单、精确金额、断点恢复、唯一私有台账、关联回执及未执行恢复；92+7 测试、八类隔离场景通过，虚构测试项目真实保存并提交立案申请，独立回查为审批中 | [HANDOVER_v0.48.md](docs/handover/HANDOVER_v0.48.md) |
| `v0.47` | 2026-11-29 | 三步立案向导：勾选律师一键生成委托手续（职务模板扩展+归档进骨架01_委托合同与授权委托书+位置可选）、金助理立案准备单（本地台账+真实冲突检索/查重+托管浏览器自动登录CDP复用）；既有案件只读联调至草稿，未正式提交新案；84+3测试 | [HANDOVER_v0.47.md](docs/handover/HANDOVER_v0.47.md) |
| `v0.46` | 2026-11-29 | 根治状态切换物理挪动案卷目录（坚果云红线）：状态纯标签化（数据库+描述文件），全仓穷举核查无同类行为；942案盘点无一被挪 | [HANDOVER_v0.46.md](docs/handover/HANDOVER_v0.46.md) |
| [**v0.45**](https://github.com/jvjungo-beep/lianyue-lawyer-workbench/releases/tag/v0.45) | 2026-11-29 | 根治FD过载`spawn EBADF`修复访达打开、免填办结重启生效、左栏PDF增量MinerU转MD含日志、总控Excel/JSON开庭与保全排期同步 | [HANDOVER_v0.45.md](docs/handover/HANDOVER_v0.45.md) |
| [**v0.44**](https://github.com/jvjungo-beep/lianyue-lawyer-workbench/releases/tag/v0.44) | 2026-11-29 | 7项Bug修复：首页重扫清理失效目录、修复下拉与单人承办人输入筛选、新增准备立案、免填办结、Word字体置左、去保全框与成果栏 | [HANDOVER_v0.44.md](docs/handover/HANDOVER_v0.44.md) |
| [**v0.43**](https://github.com/jvjungo-beep/lianyue-lawyer-workbench/releases/tag/v0.43) | 2026-11-29 | 第一阶段减法瘦身（去待回复/合输入框/折叠待办与成果/2Tab设置）、目录器与收件支持新建文件夹及真实目录归档 | [HANDOVER_v0.43.md](docs/handover/HANDOVER_v0.43.md) |
| **v0.42（待发布）** | 2026-11-29 | Word 快速预览兼容与懒加载、编辑器纸张工具栏美化，保留备份写回 | [HANDOVER_v0.42.md](docs/handover/HANDOVER_v0.42.md) |
| **v0.41（待发布）** | 2026-11-29 | 工作台与自适应案件卡片、单案同页、PDF 连续滚动、真实名称编辑及收件交互收敛 | [HANDOVER_v0.41.md](docs/handover/HANDOVER_v0.41.md) |
| **v0.40（待发布）** | 2026-11-29 | 修复预览重复启动后端导致的端口冲突，7100 与正式 3090 服务共存 | [HANDOVER_v0.40.md](docs/handover/HANDOVER_v0.40.md) |
| **v0.39（待发布）** | 2026-11-29 | 本地台账初始化与安全迁移、案件索引与摘要、保全提醒和续封派生、今日与案件总览减法 | [HANDOVER_v0.39.md](docs/handover/HANDOVER_v0.39.md) |
| **v0.38（待发布）** | 2026-11-29 | 业务总控 3 条开庭节点去重同步，目录／案号匹配、现有卷宗登记与改期更新 | [HANDOVER_v0.38.md](docs/handover/HANDOVER_v0.38.md) |
| **v0.37（待发布）** | 2026-11-29 | 右栏纯预览＋轻量编辑，取消预览视觉识读，支持 DOCX／DOC／MD／TXT 编辑备份 | [HANDOVER_v0.37.md](docs/handover/HANDOVER_v0.37.md) |
| **v0.36（待发布）** | 2026-11-29 | 文件登记与预览加载状态、重复点击防护、按类型错误提示及隔离画布验收 | [HANDOVER_v0.36.md](docs/handover/HANDOVER_v0.36.md) |
| **v0.35（待发布）** | 2026-11-29 | 仿宋及 eastAsia 中文字体保存；新增“并非案件项目”状态与可逆 MD 标识 | [HANDOVER_v0.35.md](docs/handover/HANDOVER_v0.35.md) |
| **v0.34（待发布）** | 2026-11-29 | 轻量 SuperDoc 格式微调、备份回写与按需加载，替换并清理约 8.03 GB 的 ONLYOFFICE 镜像 | [HANDOVER_v0.34.md](docs/handover/HANDOVER_v0.34.md) |
| **v0.33（待发布）** | 2026-11-29 | 清理全部近黑色块，统一品牌红主按钮、浅红选中态、浅色消息与弹窗，优化焦点和禁用态 | [HANDOVER_v0.33.md](docs/handover/HANDOVER_v0.33.md) |
| **v0.32（待发布）** | 2026-11-29 | 右侧预览默认收起、按需展开，办案空间约翻倍；完成运行依赖和完整编辑器体积核算 | [HANDOVER_v0.32.md](docs/handover/HANDOVER_v0.32.md) |
| **v0.31（待发布）** | 2026-11-29 | ONLYOFFICE 完整 Word 实时编辑器、原件备份与索引回写，真实保存和工作台嵌入验收通过 | [HANDOVER_v0.31.md](docs/handover/HANDOVER_v0.31.md) |
| **v0.30（待发布）** | 2026-11-29 | PDF 右侧画布预览、统一文件打开方式菜单、查明 AutoClaw 的 ONLYOFFICE 实现 | [HANDOVER_v0.30.md](docs/handover/HANDOVER_v0.30.md) |
| **v0.29（待发布）** | 2026-11-29 | Word 右侧预览与 DOCX 正文编辑备份回写，误收录软排除与恢复 | [HANDOVER_v0.29.md](docs/handover/HANDOVER_v0.29.md) |
| **v0.28（待发布）** | 2026-11-28 | 真实文件管理器、概况编辑同步摘要、三态与归档目录移动、三行输入及＋图片上传 | [HANDOVER_v0.28.md](docs/handover/HANDOVER_v0.28.md) |
| **v0.27（待发布）** | 2026-11-28 | 材料与待复核数字可点击，四类案件卡片与承办人筛选，复用总控 canonical 承办律师 | [HANDOVER_v0.27.md](docs/handover/HANDOVER_v0.27.md) |
| **v0.26（待发布）** | 2026-11-28 | 案卷目录顶部打开文件夹、概况自动提取且不覆盖人工字段、概况输入框置底、新环境模型默认配置修复 | [HANDOVER_v0.26.md](docs/handover/HANDOVER_v0.26.md) |
| **v0.25（待发布）** | 2026-11-28 | 修复发布标题误取提交信息：显式拉取注解标签对象，正文剥离「待发布」标记 | [HANDOVER_v0.25.md](docs/handover/HANDOVER_v0.25.md) |
| [**v0.24**](https://github.com/jvjungo-beep/lianyue-lawyer-workbench/releases/tag/v0.24) | 2026-11-28 | Releases 发布说明携带本版完整正文与全量历史版本索引，历史版本页同步刷新 | [HANDOVER_v0.24.md](docs/handover/HANDOVER_v0.24.md) |
| [**v0.23**](https://github.com/jvjungo-beep/lianyue-lawyer-workbench/releases/tag/v0.23) | 2026-11-28 | 修复 GitHub Releases 自动发布（YAML 截断致 v0.18 起全部失败）；补提交 fsevents 锁文件、案件删除释放监听、清理旧品牌与日期时区 | [HANDOVER_v0.23.md](docs/handover/HANDOVER_v0.23.md) |
| [**v0.22**](https://github.com/jvjungo-beep/lianyue-lawyer-workbench/releases/tag/v0.22) | 2026-11-28 | 内置目录选择窗口替代访达弹窗（解决卡顿），添加文件夹支持复选框一次多选 | [HANDOVER_v0.22.md](docs/handover/HANDOVER_v0.22.md) |
| [**v0.21**](https://github.com/jvjungo-beep/lianyue-lawyer-workbench/releases/tag/v0.21) | 2026-11-28 | 修复批量登记后 EMFILE 崩溃：fsevents 原生监听（942 案 fd 仅 36）、启动脚本抬高 fd 上限 | [HANDOVER_v0.21.md](docs/handover/HANDOVER_v0.21.md) |
| [**v0.20**](https://github.com/jvjungo-beep/lianyue-lawyer-workbench/releases/tag/v0.20) | 2026-11-28 | 扫描支持添加多个文件夹合并排查，目录名含"结案"自动归类已结案 | [HANDOVER_v0.20.md](docs/handover/HANDOVER_v0.20.md) |
| [**v0.19**](https://github.com/jvjungo-beep/lianyue-lawyer-workbench/releases/tag/v0.19) | 2026-11-28 | 一键扫描新增「全盘扫描」：自动排查所有用户目录与外挂磁盘，穿透隐藏同步目录、解析软链、跳过系统目录 | [HANDOVER_v0.19.md](docs/handover/HANDOVER_v0.19.md) |
| [**v0.18**](https://github.com/jvjungo-beep/lianyue-lawyer-workbench/releases/tag/v0.18) | 2026-11-28 | 一键扫描「选择文件夹」点击弹 macOS 原生访达窗口，取消自动降级内置浏览，修复旧服务进程导致的按钮不可用 | [HANDOVER_v0.18.md](docs/handover/HANDOVER_v0.18.md) |
| [**v0.17**](https://github.com/jvjungo-beep/lianyue-lawyer-workbench/releases/tag/v0.17) | 2026-11-28 | 工作台内选择目录、逐件收件登记庭期、节点改期及共享台账绑定 | [HANDOVER_v0.17.md](docs/handover/HANDOVER_v0.17.md) |
| [**v0.16**](https://github.com/jvjungo-beep/lianyue-lawyer-workbench/releases/tag/v0.16) | 2026-11-28 | 新增「一键扫描案件」：纯 AI 智能穿透子目录识别独立子项目并区分民事/刑事/常顾/专项非诉，支持导出报告与无侵入登记 | [HANDOVER_v0.16.md](docs/handover/HANDOVER_v0.16.md) |
| [**v0.15**](https://github.com/jvjungo-beep/lianyue-lawyer-workbench/releases/tag/v0.15) | 2026-11-28 | 设置 Key 框醒目置顶并自动沿用到 OCR，放大总览拖入窗口，扫描 PDF 默认视觉识读前两页归档 | [HANDOVER_v0.15.md](docs/handover/HANDOVER_v0.15.md) |
| [**v0.14**](https://github.com/jvjungo-beep/lianyue-lawyer-workbench/releases/tag/v0.14) | 2026-11-28 | 仓库主页直接展示全量 Release 版本表格，并新增 GitHub Actions 自动同步发布 Releases | [HANDOVER_v0.14.md](docs/handover/HANDOVER_v0.14.md) |
| [**v0.13**](https://github.com/jvjungo-beep/lianyue-lawyer-workbench/releases/tag/v0.13) | 2026-11-28 | 新增根目录 `CHANGELOG.md`、约定中文版本号提交格式并补齐 `v0.9`～`v0.13` 版本标签 | [HANDOVER_v0.13.md](docs/handover/HANDOVER_v0.13.md) |
| [**v0.12**](https://github.com/jvjungo-beep/lianyue-lawyer-workbench/releases/tag/v0.12) | 2026-11-28 | 分 4 批修复全量 4 项 P0 与 6 项 P1 缺陷，服务端自动化测试增至 35/35 全通过 | [HANDOVER_v0.12.md](docs/handover/HANDOVER_v0.12.md) |
| [**v0.11**](https://github.com/jvjungo-beep/lianyue-lawyer-workbench/releases/tag/v0.11) | 2026-11-28 | 新增 MinerU `/ocr` 直连 REST 备用通道与 ZIP 提取，恢复扫描 PDF OCR 可用性 | [HANDOVER_v0.11.md](docs/handover/HANDOVER_v0.11.md) |
| [**v0.10**](https://github.com/jvjungo-beep/lianyue-lawyer-workbench/releases/tag/v0.10) | 2026-11-28 | 品牌名称全量由“连月”更正为“连越”，并完成前后端全量功能缺陷排查 | [HANDOVER_v0.10.md](docs/handover/HANDOVER_v0.10.md) |
| [**v0.9**](https://github.com/jvjungo-beep/lianyue-lawyer-workbench/releases/tag/v0.9) | 2026-11-28 | 初始入库基线：复核 MinerU HTTP MCP 配置与 Bearer 鉴权，定位上游 Key 边界 | [HANDOVER_v0.9.md](docs/handover/HANDOVER_v0.9.md) |
| **v0.8** | 2026-11-28 | 律所千问多模态切换至 Responses `input_image` + `detail: auto`，真实图片验收通过 | [HANDOVER_v0.8.md](docs/handover/HANDOVER_v0.8.md) |
| **v0.7** | 2026-11-28 | 启用千问外网完成 705 个现存案卷全量审计，修复视觉假成功、熔断与超时并发 | [HANDOVER_v0.7.md](docs/handover/HANDOVER_v0.7.md) |
| **v0.6** | 2026-11-28 | 自然语言事务办理：收件箱一键清空、案件检索、节点候选确认与统一指令路由 | [HANDOVER_v0.6.md](docs/handover/HANDOVER_v0.6.md) |
| **v0.5** | 2026-11-28 | 新增律所 Qwen 内网／外网预设（`qwen3.8-flash`）与独立个人 Key | [HANDOVER_v0.5.md](docs/handover/HANDOVER_v0.5.md) |
| **v0.4** | 2026-11-28 | 轻量极简桌面 UI 与连越品牌视觉统一，顶栏改白底并优化数据栏 | [HANDOVER_v0.4.md](docs/handover/HANDOVER_v0.4.md) |
| **v0.3** | 2026-11-27 | 第一性原理减法整改：导航收敛为今日/案件/收件箱，单案改为概况/办案/节点/成果 | [HANDOVER_v0.3.md](docs/handover/HANDOVER_v0.3.md) |
| **v0.2** | 2026-11-27 | 模型与隐私二级设置、真实证据定位（物理页/结构/行号）与跨案归档防错 | [HANDOVER_v0.2.md](docs/handover/HANDOVER_v0.2.md) |
| **v0.1** | 2026-11-27 | 初版 MVP 交付：6 大诉讼目录双轨存储、`dsh` + 法律 MCP、三栏工作台与智能投递 | [HANDOVER_v0.1.md](docs/handover/HANDOVER_v0.1.md) |

## 当前核心能力

- **统一工作台**：分组展示遗留未处理、今天要办和所有未来事项。未来事项按日期和时间排列，可直接进入对应案件的待办。还提供案件列表、待确认材料、同日庭期提醒和后台任务入口。
- **本地统一台账**：首次使用选择台账目录，生成案件索引、节点 JSON 与工作台摘要；保全支持到期提醒、续封回填和关联下一节点，不自动猜法定期限。
- **真实本地文件夹 + SQLite 影子索引**：若挂载了 `/Volumes/external 4t` 则默认存于 `/Volumes/external 4t/自研harness/<案件目录>`，未挂载外置盘时自动存于本机 `~/LitigationHarnessData/<案件目录>`（可通过 `CASE_STORAGE_ROOT` 覆盖），关掉软件也可用访达查看。
- **可信材料定位**：PDF 使用真实物理页并支持上下连续滚动、懒渲染与页码跳转；扫描 PDF 由 MinerU 逐页 OCR，Word 优先通过本地 LibreOffice 固定版式取得页码，TXT／MD 使用真实行号。
- **跨案投递防错**：案号或当事人多案命中时不自动选择；未明确分配的材料不会默认进入首个案件；提交时复核原件 SHA-256、目标案件和合法目录。
- **异构材料解析**：Word、旧版 `.doc`／`.wps`、PDF、扫描件、图片和微信截图分层处理。文本、归档与视觉模型可以分别配置。
- **模型与隐私二级设置**：支持 DeepSeek 官方 API（默认 `deepseek-flash`，可选 `deepseek-v4-pro`，可调关闭/低/高/最高四档思考等级并填写专属 Key）、OpenAI 兼容本地模型及律所 Qwen 内网／外网预设；关闭云端许可后，服务端同时阻止云端文本、视觉与 MinerU。
- **节点与任务闭环**：节点新增、结果必填回填、取消、下一节点事务派生；AI 运行保存实际模型、状态、输入与结果摘要。
- **单案统一工作页**：待办、办案记录和案件资料在同一页面。左侧浏览真实目录和办案产物，右侧预览原件，可从证据角标跳到材料定位。
- **Word 快速预览与轻量编辑**：docx-preview 按需加载，支持 ZIP 校验、异常嵌套 run 展平、分页和图片内联。SuperDoc 支持常用格式微调、仿宋、保存前备份及索引同步，复杂排版可用 WPS／Word。
- **精简收件流程**：通过「收材料」识别来件，由律师确认分发。可按 Esc 或点击遮罩关闭并保留暂存材料。
- **自然语言事务办理**：从单案输入框新增待办、生成证据目录或办理案卷任务。新增节点先生成候选，经律师确认后写入。
- **庭前准备**：在单案输入「帮我准备下次开庭，列出争议焦点和补证清单」，可查看带证据定位的庭前底稿。 [庭前准备 Skill](skills/hearing-preparation/SKILL.md)
- **收件箱效率**：支持一键清空暂存材料；指定案件时可按名称、案号或法院关键词搜索。

## 快速启动

### 生产单端口启动（推荐）

```bash
pnpm build
pnpm start
# 浏览器打开 http://127.0.0.1:3090
```

### 开发热更新模式

```bash
pnpm dev
# 前端 5173，后端 3090
```

### 自动化测试

```bash
pnpm test
```

当前测试覆盖真实 PDF 页码、文本行号、案号归一化、重复案号与当事人歧义、节点幂等、结果回填、下一节点派生和任务状态。

## 模型设置

右上角设置 → **模型与隐私**：

- 文本与推理模型：DeepSeek 官方 API、OpenAI 兼容接口，或律所 Qwen 内网／外网预设。
- DeepSeek 官方：默认接口 `https://api.deepseek.com`，提供 `deepseek-flash`（默认）/ `deepseek-v4-pro` 模型选择、专属 DeepSeek API Key 输入框与关闭思考（默认）/ 低 / 高 / 最高四档思考等级；Key 仅保存在本机 `0600` 设置文件，不写入坚果云。
- 律所预设自动使用 `Qwen4-35B-A3B-uncensored-NVFP4` 与对应接口，支持 `off(none)` / `low` / `high`（默认） / `xhigh` 四档思考等级，最大输出 `65536`；独立个人 Key 不覆盖旧模型 Key。
- 非 DeepSeek 文本提供商自动使用通用工具运行时；DSH 仅承担 DeepSeek 官方模型路径。
- 扫描件 OCR：Pro 4000 MinerU 是独立远程 OCR 通道，不是本地视觉模型。
- 律所 Qwen 图片识别使用已实测通过的 OpenAI Responses `input_image` 通道，并显式携带 `detail: auto`；其他视觉提供商仍使用 Chat Completions。
- 视觉模型明确返回“未收到图片”时不得作为识别成功；系统会尝试 MinerU，仍不可用则明确失败。

## 本机只读盘点与案卷实测

```bash
python scripts/local_file_inventory.py --out ".scan-output/<批次>"
python scripts/audit_local_cases.py ".tmp/reference/case-index.json" ".scan-output/<案件批次>"
pnpm --filter @litigation/server exec tsx ../../scripts/qwen_case_audit.ts ".scan-output/<案件批次>/cases.ndjson" ".scan-output/<模型结果>" 1000
python scripts/render_case_audit_report.py ".scan-output/<案件批次>/summary.json" ".scan-output/<模型结果>/results.ndjson" ".scan-output/<模型结果>/report.md"
```

盘点只采集文件元数据，不读取正文、不上传、不跟随符号链接，并排除系统目录、应用包、依赖缓存、隐藏配置与凭据。案件实测支持断点、双并发、45 秒超时、有限重试和失败留档，不自动归档、不建案、不写节点。

## 已知边界

- 千问外网文本、工具调用和图片识别均已通过真实冒烟；图片必须走 Responses，Chat Completions 与 Anthropic 图片入口在当前网关上仍会丢失图片。
- 图片修复不自动覆盖扫描版 PDF；后者目前仍走 MinerU，可后续增加逐页渲染到 Qwen Responses 的解析链。
- 千问内网地址尚未连通；需在内网环境继续排查。
- MinerU MCP Worker 的上游 Key 故障仍由部署侧保留排查；客户端遇到 `upstream_invalid_api_key`／`invalid_token` 时会自动切换同网关 `/ocr` 直连 REST 备用通道，同一把个人 Key、串行队列、逐页真实页码与 10 分钟超时均不变。2026-11-28 合成 PDF 实测 `parse.ok=true`、`understoodImage=true`，识别出 `VISION OK CODE 4827`。
- 本地 API 鉴权、CORS 收敛与渲染安全加固按业主要求留到后续专项处理。
- 事实证据矩阵、争议焦点工作表和受控多 Agent 编排尚未完成，不属于当前已交付能力。
- **第三方素材许可/内部使用边界（DEC-05 A，2026-12-20；2026-12-24 路径更新）**：旧 `legal-fact-chronology` v1.1.0 已移至 `apps/server/vendor/legal-fact-chronology-v1/`，其来源/许可/仅内部使用声明见 [VENDORED.md](apps/server/vendor/legal-fact-chronology-v1/VENDORED.md)，不得对外分发；当前 `skills/legal-fact-chronology/` 已按用户决定替换为 `case-fact-reader`（另行确认其分发边界，不沿用旧目录结论）；`apps/server/vendor/element-complaint-pipeline` 仍按 DEC-05 A 仅内部使用/参考，保留上游署名与声明，不对外分发。含上述受限目录的便携包、对外镜像或客户交付物不得外发，未来对外发布前须先取得作者/权利人授权或从构建物中剔除。详见 [decisions-2026-12-20.md](docs/acceptance/2026-12-20/decisions-2026-12-20.md)。
