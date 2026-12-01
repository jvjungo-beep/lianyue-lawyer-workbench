# v0.69 交接文档：精确刑事阅卷、可中断办案引擎与立案效率整改

日期：2026-12-01。基于 v0.68（`8248548`）。

## 一、本轮背景与目标

用户集中反馈六组问题：金助理大量选择项变成填空、刑事阅卷入口缺失且对话卡死、首页统计口径不明、办案引擎永久等待且无法停止、案件资料需手动保存、缺少通用批量管理。随后补充两条金助理规则：

1. 默认立案审批人为 **叶慧如（风控专员）**，不得每次手输审批链。
2. 其它字段必须实际展开官方页面后再决定；能可靠默认当前账号的默认本人，无法唯一默认或选项过多的保留人工选择。

本轮拆成四个并行工作流实施：金助理、刑事阅卷、运行中断、首页/资料/批量管理；主线程负责共享类型、路由、App/API 接线和最终验收。

## 二、主要改动

### 1. 刑事阅卷真正上线：精确勾选 PDF，而不是全案或整目录

- 旧目录级 spec 已升级为 `docs/CRIMINAL_REVIEW_SPEC.md` v3：刑事案件左栏仅在具体 PDF 行显示独立复选框，可跨目录任意多选；不复用目录高亮或 OCR 选择，不递归授权目录。
- `CaseCommandBar` 新增“刑事阅卷”专项入口、范围 chips、预检摘要、OCR 子集确认、真实 N/总数进度、取消和续阅。
- 无选择时仅本地提示，零网络、零模型、零 OCR。明确阅卷命令进入 `criminal-review`，普通分析问答仍走模型，不再把“我要阅卷”当成普通 `case-qa`。
- 预检严格校验案件类别、相对路径、符号链接、成果目录、文件 SHA；复用 pdfjs 原生文本，OCR MD 必须同时匹配来源路径和 SHA，不能靠同名猜测。
- 后台按案运行锁、冻结精确文件和 SHA 快照、分批 direct 阅读、检查点、取消、续阅、重启中断恢复。模型只获得当前冻结片段，无文件/shell/任意网络工具；出处同时校验范围、SHA、真实页码或 OCR 行号。
- 扫描件只能由用户逐份确认 OCR 子集；按目录分组串行复用既有 `runCaseIncrementalOcr` 和 MinerU 队列，未绕开同 Key 并发=1、20 页/20MiB 与分片限制。
- 生成 `阅卷摘要.md`、`阅卷笔录.md`、`证据清单与质证要点.md`、`辩护要点与量刑情节梳理.md`，另存卷宗清单、进度、scope/SHA 快照。成果披露部分覆盖和未读失败；人工修改另存系统版本；原卷只读，不生成 Word。

### 2. 办案引擎可停止、可超时、断流不再永久 loading

- 新增 `agentRunRegistry`：按 taskId/caseId 管理 AbortController、心跳、清理和终态幂等。
- `runAgentTurn` 支持 taskId、外部 signal、总超时（默认 15 分钟）、空闲超时（默认 3 分钟）和 15 秒心跳；dsh 取消时从 pool 删除并关闭 runtime，direct 请求透传 signal。
- 只有启动前失败允许一次 direct 回退；`harness.run()` 开始后的错误、取消、超时不会再启动第二通道。
- SSE 新增 start/heartbeat/cancelled；前端处理 EOF 无终态、reader/fetch 异常和主动 abort；聊天加载卡持续显示停止、当前状态和已用时，取消/失败显示终态卡。
- 启动时把遗留 running 对账为中断。服务关闭统一取消活动任务并清理 runtime。
- 实际验收时还发现并修复：误把 Node 请求体的 close 当客户端断流，导致任务开始即取消；现只监听响应连接关闭，并新增防回归测试。

### 3. 金助理：真实字段选项、费用结构与默认审批人

- 新增 `upfrontFeeCents`：固定收费只填固定金额，半风险只填前期金额和后续回款比例；费用在委托文书生成前采集，`feeDesc/upfrontFee/riskRate/feeTerms` 同源派生，删除重复律师费自由表述。旧风险草稿缺前期金额必须补录，不猜文字。
- 类别使用官方实际回读的 143 条路径；案由末级唯一匹配才默认。代理审级使用真实 21 项多选并默认当前阶段；公益改三态；代理权限无可靠默认时保留人工。
- 团队按当前账号 + 律师团队类型唯选并回读 teamId/teamName；业务主管、主办律师按页面联动回读本人。案源开拓、线索获取、合办人员不默认本人。
- 默认审批人结构化为 `叶慧如 + 风控专员 + empId`。删除手输审批链；开始申请前必须在本案申请页按姓名和角色唯一选择并回读 empId 与完整审批链，否则禁止 begin。`latestFiling` 也已修复为从完整台账返回结构化审批人，而不是从精简展示状态取 route。
- 保留利冲、查重、群体性声明、法援禁用依据、begin、回执、独立回查和未决恢复红线。

### 4. 首页统计、资料自动保存与批量管理

- “待确认材料”改为“案卷待复核”，点击打开专用队列，不再进入另一套全局暂存收件箱。队列覆盖全部案件状态，展开可见真实文件名和目录，可进入案件定位。
- “遗留未处理”改为“逾期待办”，明确昨天及更早且仍 pending；加载、失败和真正为空分开。相关操作后 Dashboard 与案件列表同步刷新。
- 案件资料始终可编辑：文本失焦保存、备注 800ms 防抖、日期/下拉变更即存；仅提交 dirty fields，带请求序号和 caseId 守卫，失败保留输入。服务端 profile PATCH 使用字段白名单，不能隐式修改 workStatus/excluded/workingRootPath。
- 案件卡片新增通用批量管理：复选、键盘操作、全选当前筛选、固定操作条和逐项确认。
- “结案并归档”复用 `updateCaseWorkStatus` 批量设 archived，逐案 updated/skipped/failed，最后只同步一次台账；不填结案日期、不办结节点、不删除资料、不移动目录。
- “这不是案件”直接复用 `bulkDismissCases`，只删登记和索引、写排除清单，物理文件零改动；恢复边界在确认页明确披露。

## 三、文件清单

| 模块 | 核心文件 |
| --- | --- |
| 共享类型 | `packages/shared/src/types.ts`、`packages/shared/src/kinglexFiling.ts` |
| 阅卷前端 | `apps/web/src/criminalReviewSelection.ts`、`components/FolderTree.tsx`、`CaseCommandBar.tsx`、`CriminalReviewPanel.tsx` |
| 阅卷服务端 | `apps/server/src/criminalReviewService.ts`、`criminalReviewExporter.ts`、`commandRouter.ts`、`caseOcrService.ts` |
| 阅卷技能/规格 | `skills/criminal-review/**`、`docs/CRIMINAL_REVIEW_SPEC.md` |
| 运行中断 | `apps/server/src/agentRunRegistry.ts`、`dshBridge.ts`、`workflowService.ts`、`apps/web/src/chatRunStatus.ts`、`components/ChatWorkspace.tsx` |
| 金助理 | `CaseIntakeWizard.tsx`、新增 `CaseIntakeFeeFields.tsx`、`apps/web/src/kinglexFiling.ts`、`apps/server/src/kinglexService.ts`、`kinglexBrowser.ts`、`vendor/kinglex/application_channel.py`、新增 `apps/server/scripts/kg-v069-field-probe.mts` |
| 首页与批量 | `TodayDashboard.tsx`、新增 `PendingReviewModal.tsx`、`CaseCardGrid.tsx`、新增 `BulkCaseActionModal.tsx`、`dashboardReview.ts`、`bulkCaseActions.ts`、`apps/server/src/caseStatus.ts` |
| 自动保存 | `CaseInfoPanel.tsx`、`caseProfileAutoSave.ts`、服务端 profile PATCH 白名单 |
| 主接线 | `apps/server/src/index.ts`、`apps/web/src/App.tsx`、`apps/web/src/api.ts` |
| 测试 | 新增阅卷、运行注册表/控制、聊天路由取消、批量状态、资料自动保存、dashboard/选择纯函数等测试，并更新金助理回归 |

## 四、接口与数据结构

### 新增/变更接口

- `POST /api/tasks/:taskId/cancel`
- `POST /api/cases/:caseId/criminal-review/preflight`
- `POST /api/cases/:caseId/criminal-review/start`
- `GET  /api/cases/:caseId/criminal-review/status`
- `POST /api/cases/:caseId/criminal-review/cancel`
- `POST /api/cases/:caseId/criminal-review/resume`
- `POST /api/cases/:caseId/criminal-review/ocr`
- `POST /api/cases/bulk-status`（`{ caseIds, workStatus: 'archived' }`）
- 既有 `PATCH /api/cases/:caseId/profile` 改字段白名单。
- 聊天 SSE 增加 `start { taskId, caseId }`、`heartbeat`、`cancelled`。
- 既有金助理 `open-form` 扩展真实团队/人员回读与可选审批链、审批人返回，无需新增路由。

### 关键结构

- `CriminalReviewScopeSnapshot/Preflight/RunRecord/Checkpoint/OperationView`：精确 PDF 清单、SHA、覆盖、进度和成果。
- `FilingDraft.upfrontFeeCents`、`approver`、`caseFlags.publicInterestKind`、`proxyPermission`。
- 批量状态结果：`updated/skipped/failed`，单案失败不拖垮其它案件。

## 五、验证记录

### 自动化与构建

- 最终 `npx pnpm test`：**服务端 179/179、Web 41/41 全部通过**。
- 最终 `npx pnpm build`：shared、legal-mcp、server、web 四包全部通过；仅保留既有大 chunk 警告。
- 金助理定向测试 12/12；阅卷专项含真实 pdfjs 测试全部通过。
- `git diff --check` 通过；提交前检查无 API Key、真实员工 ID、案卷、数据库或运行时文件入库。

### 隔离浏览器端到端（虚构案卷、虚构模型）

- 三份 PDF 只勾选两份：预检显示可读 2、需 OCR 0；续阅后显示完成 2/2 和四份 MD。第三份材料的 `OUT_OF_SCOPE` 标记未进入任何成果，原 PDF SHA 不变。
- 虚构模型首次返回不存在的引述，系统正确拒绝标为已读且不生成空成果；改为真实原文引述后从检查点续阅完成。
- 摘要可在右栏真实预览，披露批次、冻结选择、实际完成文件和 SHA。
- 永久等待任务持续显示“停止”和已用时；点击后页面显示“已取消”，后台任务同步为 `cancelled`，不会继续调用模型。
- 案件资料修改办理机关后显示“已自动保存”，数据库同步且根目录不变。
- 案卷待复核队列显示真实文件 `待复核测试材料.txt` 和目录。
- 批量归档两个虚构案件：成功 2、失败 0，登记和成果保留。
- 批量移出一个虚构误扫目录：登记查询变为 404，物理目录和文件仍在。
- 未使用真实案卷、真实模型或真实 MinerU；正式 3090 未重启。

### 金助理官方页面不保存实测

- 实际展开风险收费：半风险为 `chargeType=3 + chargeTypeSmall=6`；前期金额真实控件为 `contractMoney`，比例为 `riskChargeRate`，比例基数已实选 `1=按执行回款`。
- 实际展开团队：同名项存在律师团队和个人案源区别；按当前账号 + 律师团队类型唯选后回读 teamId/teamName，业务主管和主办律师联动回读当前账号。案源、线索、合办保留人工。
- 实际回读 143 条类别路径、21 个审级、公益三态和代理权限；法援初始禁用并提示先选公益。
- 全程未保存项目、未申请立案、未保存新客户、未读取 Cookie、未构造请求重放；未运行 live-save/live-submit。真实员工 ID 未写入仓库。

## 六、未测项与遗留边界

1. **叶慧如真实审批页尚未在线验证**：本轮禁止保存新项目，无法进入已保存项目的申请页。实现会在选择器未展开、姓名+角色不唯一、empId 未回读或审批链折叠时停止，不会用手输摘要冒充已核对。后续如要做真实保存/提交测试，必须另获用户明确指示并使用虚构当事人。
2. 金助理改造后的完整 UI 流程未重新跑一遍；真实控件点击回读和结构化/定向测试已完成，旧 UI 脚本中的已删除标签需要后续单独更新。
3. 真实 dsh 子进程未做人工停止；取消/超时由可控 harness mock 和 direct 真实本地 HTTP 流验证。普通对话停止已做浏览器端到端。
4. 未调用真实模型评价长卷阅读质量，也未调用真实 MinerU；阅卷模型协议、OCR 串行、路径和成果由 mock/隔离测试覆盖。
5. 阅卷只生成 Markdown，不包含 Word；按用户要求不恢复右栏 OCR/视觉识读入口。
6. 正式 3090 和线上远端均未变更；本轮只有本地提交，**未 push、未发布、未重启线上服务**。

## 七、本地提交

- `490127e v0.69 feat: 上线精确文件阅卷与可控办案工作区`
- `86e61ab v0.69 feat: 完善金助理默认审批与结构化立案选项`
- 本交接与发布记录另作 `v0.69 docs` 本地提交，并据此创建 annotated tag `v0.69`。
