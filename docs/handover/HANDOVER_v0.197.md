# v0.197　Round 1 全量功能审计整改（Codex 审计 → Claude Code / DeepSeek flash 实施）

2027-01-01 · 基线 v0.196（`fb2b304`） · 审计规格 `docs/WORKBENCH_AUDIT_RECTIFICATION_ROUND1_SPEC_v0.197.md`

## 改动背景与思路

按用户安排启动“Codex 全量功能审计 → 产出 Spec → Claude Code（DeepSeek flash）整改 → Codex 复审”三轮循环。本轮为 **Round 1**：Codex（`gpt-6.3-astra`、max 思考）在隔离 worktree 只读审计 v0.196 全部主要入口与页面，运行构建与隔离运行走查，产出 24 项问题（P0 4、P1 7、P2 7、不协调 6），编号 `R1-01`～`R1-24`，并整理为 WP1～WP11 工作包。Codex 运行环境的 CLI 沙箱禁止本地 IPC 与回环监听，因此其 `tsx --test` / 原始 Chrome 脚本无法直接执行，部分验证采用本地 DOM 适配器；其构建成功、所有问题均有源码位置与复现步骤。随后由协调者（Claude Code，`deepseek-flash[1m]`、max 思考）逐项复核、实现全部 24 项整改，并补齐单元/路由测试与全量验收。

整改遵循 Codex Spec 的边界：保留现有 DSH 引擎、审批入口与 8+1 模块边界；不改数据库表结构、不触碰真实案卷/主库/坚果云/微信/金助理/真实模型与 OCR；只做最小必要修复与针对性测试。

## 改动内容（对应 R1 编号）

### 1. 收件箱暂存清理与关联原件保护（R1-01 / R1-02 / R1-09，WP1）

- **服务端快照与版本**：`GET /api/intake/staged` 新增 `snapshot: { token, items[] }`，每项含稳定 `intakeId`、`version`（内容/SHA/状态/原始文件与 bundle 版本摘要）、关联影响统计（未结未立项待办数量/标题、待补办或待核实归档操作数量、`blocked`/`blockReason`），整体生成 `snapshotToken`。
- **旧式请求拒绝**：`DELETE /api/intake?confirmed=true` 不再接受仅布尔确认；必须携带 `{ snapshotToken, items: [{ intakeId, version }] }`，缺清单返回 409 `INTAKE_SCOPE_REQUIRED`；服务端在同一同步临界区重算集合与版本，任何新增/删除/内容变化返回 409 `INTAKE_STAGING_CHANGED` 且**零删除**。`DELETE /api/intake/:intakeId?confirmed=true` 必须携带 `{ expectedVersion }`，版本不符 409。
- **关联原件保留**：新增服务端依赖检查（`listStandaloneTodos('all')` 的 pending + `listPendingIntakeCommitOperations()`）；待办未结或归档操作待处理时单条移除返回 409 `INTAKE_LINKED_TODO` / `INTAKE_PENDING_OPERATION`，清空则跳过并返回 `preserved[]`（含原因与数量），无关联项正常清理并返回 `clearedIds[]`、`failed[]` 与刷新后的快照；依赖查询失败按 503 Fail-Closed；微信独立来源（`wechat-*`）不会误匹配暂存 `intake_*` ID。
- **前端闭环**：`GlobalIntakeModal` 所有删除确认改为绑定稳定 ID / 版本；清空时先读取权威快照并展示份数、占用大小、拟保留项；任何追加入队、关闭、切换或操作完成都会重置确认；待分析本地队列改用稳定 `PendingIntakeFile.id`（移除不再依赖数组下标）；暂存项被关联阻塞时只显示影响说明与「知道了」；关闭/Escape/遮罩/底部按钮统一走 `requestClose` 重置全部确认状态。
- 新增服务端测试：`intakeClearSnapshot.test.ts`（引擎：旧式拒绝、2→3 并发 409 零删除、版本变化、单/多关联待办、取消待办不阻塞、待核实归档操作阻塞）与 `intakeClearRoute.test.ts`（真实 Fastify 路由：旧式请求、409、401/409/200、原件仍可读）；原 `courtFolderAutoCreate` 归档后幂等清理兼容保持。

### 2. 署名切换、对话引用与 DOCX/旧 Word 预览（R1-03 / R1-04 / R1-10 / R1-12 / R1-13，WP2/WP3）

- **署名受控切换（R1-03）**：`workAuthor.ts` 新增当前标签页生效身份缓存与多个脏状态守卫；`workAuthorSwitch.ts` 提供统一 `requestWorkAuthorChange`（先执行页面草稿保存钩子 + `protectDirtyPreview`，成功才写入新署名，失败/保存中/取消保持原署名、原文与当前页）；`WorkAuthorSettings` 的选择/清除、`DailyCaseLog` 的就地选择/新增均改走该入口；`DailyCaseLog` 注册旧身份草稿保存钩子与文本未落盘脏守卫；`commandDraftOwnerKey()` 跟随活动署名，跨标签 `storage` 事件在存在未保存文档/受保护草稿/日志文本时暂停切换，避免旧编辑器以新署名补写旧稿；同标签 `CHANGE_EVENT`（脚本/受控写入）仍同步当前存储值以兼容既有验收脚本。
- **对话外部文件引用按线程隔离（R1-10）**：`App.tsx` 由全局 `externalRefs` 改为仅内存的 `Map<署名|案件|assistant|线程, refs[]>`；新建/切换线程默认不继承旧线程引用，切回可继续原引用；切线程失败回退原线程并恢复原消息/引用；命令发送后的迟到接单回执只清理原线程中已发送的引用 ID；冻结卡持久化仍由 `freezeCommand` 剥离外部引用与本机路径，不写草稿或共享盘。
- **DOCX 预览/正文切换白屏（R1-04）**：`PreviewPane.tsx` 为 Word 编辑分支与 DOCX 预览宿主加不同 React key；DOCX 渲染改为在 effect 自建 `docx-render-target` 子节点，清理只移除仍归自己的节点，不再对可能被 React 复用的容器调用 `replaceChildren`，避免切换正文级编辑时整棵树被清空。
- **旧 Word 转换错误与失败缓存（R1-12）**：`docParser.ts` 新增 `LegacyWordConversionError`（422 `LEGACY_WORD_CONVERSION_FAILED`），将 LibreOffice 缺失/超时/失败/无输出统一映射为不含命令行、临时目录或绝对路径的可理解提示；`wordEditor.ts` 的 `registerCaseFile` 拆分外层合并：同一文件的并发登记合并为一个处理中 Promise，`failed` 状态的索引记录不再被当作成功缓存直接返回，第二次登记会重新尝试解析；`PreviewPane` 对 `parseStatus === 'failed'` 显示失败原因与「重新解析」按钮，无定位依据/失败/加载时不显示伪造「真实页码」。
- **DOCX 引用定位（R1-13）**：将查找选择器从 `section.docx` 统一为 `section.docx-preview-document`（兼容 `section.docx`），移除越界时静默钳制到最后一节的逻辑，并在渲染完成与重复点击时重新定位；结构位置与页数不匹配时不宣称物理页码。
- 新增测试：`legacyWordConversion.test.ts`（伪 LibreOffice 失败时错误脱敏、重复登记重试而不复用失败缓存）与 `round1Fixes.test.ts` 的接线断言。

### 3. 排期、未立项、案件恢复与任务分页（R1-05 / R1-06 / R1-07 / R1-08 / R1-15 / R1-16 / R1-17 / R1-20 / R1-24，WP4～WP6/WP8/WP11）

- **团队快照回传首页（R1-05）**：`TeamSchedulePage` 新增 `onTeamOverviewChange`，团队概览读取成功/失败、改派/办结等权威回执立即同步给 `TodayDashboard`；首页与排期共享同一份 `teamOverview` 快照，返回首页即显示最新负责人/数量；`TodayDashboard.load({ includeTeam:false })` 供排期页刷新看板数据，避免一次逻辑刷新重复请求团队接口；`loadTeamOverview` 返回成功布尔并保留请求序号/失败状态。
- **未立项冲突与刷新分离（R1-06）**：排期页与首页的未立项详情由保存对象快照改为保存 ID，从最新 `standaloneTodos` 派生；`StandaloneTodoActions` 在 409/404 时重读清单，刷新失败或写入成功但刷新失败时进入 `refreshBlocked` 冻结操作并提供「重读清单」，写入成功与刷新失败分开提示；编辑中的改期输入保留供核对，旧确认状态重置；详情弹窗内直接显示错误，不再只在遮罩后的页面顶部提示；`runStandaloneTodoActionAndRefresh` 同时把 `refresh()` 返回 `false` 视为刷新失败。
- **恢复登记刷新案件（R1-07）**：`CaseDismissalPanel` 恢复登记成功后通过 `onCasesChanged` 触发 App `refreshCasesList()`，并在刷新失败时明确提示「勿重复恢复」；仅解除排除不触发建案/恢复；`TodayDashboard` 的「刷新工作台数据」先刷新案件集合，再触发同轮看板刷新，不再漏掉恢复后的案件。
- **任务分页保持（R1-08）**：`taskStore` 记录每个桶用户已展开页数，轮询/手动刷新时按 `limit = min(100, 已读页数×50)` 取足已读范围，超过 100 条按原游标续取、去重后原子替换并更新 `nextCursor`；`api.getTaskOverview` 支持 `limit`；403 清空快照与展开深度；旧请求按请求序号丢弃。
- **批量选择快照（R1-15）**：`BulkCaseViewSnapshot` 仅存当前 App 实例内存（不落盘）；`CaseCardGrid` 进入案件后返回时恢复批量模式、筛选与勾选，并按当前可见/有效案件裁剪；换署名（Workbench 重挂）、改筛选、显式退出或完成操作时清空；不保留任何危险确认状态。
- **团队排期一致性（R1-16/R1-17/R1-20/R1-24）**：空列折叠提示按实际隐藏数量计算，≤4 人小团队两态一致时隐藏无效开关；首页迷你月历与排期页周/月/日视图中的团队任务条目可从来源打开团队任务面板；「开庭与保全关键节点」空态在本地/共享节点来源完备时显示「未来 30 天内暂无已登记的开庭或保全关键节点」，来源不全时明确标注不能确认；新增 `scheduleEntrySourceText` 避免未立项条目渲染两次「未立项」。

### 4. 日志披露、时间格式、弹窗键盘焦点与文案/对比度（R1-11 / R1-14 / R1-18 / R1-19 / R1-21 / R1-22 / R1-23，WP7～WP11）

- **日志披露口径（R1-11）**：`CaseLogExportControls` 按“个人空间 V2 / 团队 / 本机”分别展示真实准入规则；本机明确提示「未勾选『不可对客』的日志会默认进入客户版候选，请逐条核对」，V2 保留中央过滤说明；`PlanDetails` 的对客说明同步按模式变化；`CaseLogPanel` 写入区增加同一口径提示。
- **已归档日志时间（R1-14）**：`DailyCaseLog` 用 `Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })` 格式化 `createdAt`，不再截取 UTC 字符串，缺失/非法值显示「时间未知」。
- **弹窗 Escape 与焦点（R1-18）**：新增 `useModalDialog` 统一管理弹窗栈：仅最上层消费 Escape、打开聚焦弹窗容器、关闭后焦点回送触发点、忙碌中阻止直接关闭；接入 `SettingsModal`、`FolderPickerDialog`（嵌套目录选择先关闭）、`SyncManagerModal`、`SuspectDismissModal`（确认步 Escape 先退回选择）、`BulkCaseActionModal`、`TeamSchedulePage` 的未立项详情/新增任务/改派弹窗、`TodayDashboard` 的未立项详情；`AgentApprovalCenter` 增加 `aria-modal` 与关闭后焦点回送（保留内层对象核对优先消费 Escape）。
- **排除回执文案（R1-19）**：`BulkCaseActionModal`、`SuspectDismissModal`、`App` 单案移出回执统一改为「材料原件未删除、未移动。已写入跨机排除标记（_案件元数据.json excluded + _并非案件项目.md），可在设置中恢复登记；跨机同步需由坚果云自行完成。」；批量结果按项列出成功/跳过/失败并在检测到目录路径变化时展示改名前后路径。
- **对比度（R1-21）**：`AgentApprovalCenter` 已处理结果与执行待核实说明、`TaskCenter` 任务错误/输出摘要改为 12px `text-slate-600`（白底 ≥7:1），辅助时间保留次级样式并支持 `title` 查看原始值。
- **本机备份格式文案（R1-22）**：`PlanDetails` 对 `log_backup` 缺省格式显示「加密日志备份包（.lhb）」、缺省日期显示「计划未提供日期范围」，V2 备份预览注明未生成；不再把备份包写成 DOCX + JPG。
- **任务展示统一（R1-23）**：新增 `taskDisplay.ts`（共享中文状态映射、未知状态兜底、`formatTaskDateTime`），`TaskCenter` 与 `TaskStatusMenu` 共用，统一 `上次为运行中`、本地日期时间与详情原始时刻入口。

## 修改文件清单

相对 v0.196 共 **51 个文件（修改 42 / 新增 9，含文档 2 份）**：

- 新增源码：`apps/web/src/taskDisplay.ts`、`apps/web/src/useModalDialog.ts`、`apps/web/src/workAuthorSwitch.ts`。
- 新增测试：`apps/server/src/tests/intakeClearSnapshot.test.ts`、`apps/server/src/tests/intakeClearRoute.test.ts`、`apps/server/src/tests/legacyWordConversion.test.ts`、`apps/web/src/round1Fixes.test.ts`。
- 新增文档：`docs/WORKBENCH_AUDIT_RECTIFICATION_ROUND1_SPEC_v0.197.md`（Codex Round 1 审计 Spec 存档）、本交接与版本记录。
- 修改服务端：`apps/server/src/intakeEngine.ts`、`apps/server/src/routes/intake.ts`、`apps/server/src/docParser.ts`、`apps/server/src/wordEditor.ts`。
- 修改共享类型：`packages/shared/src/types.ts`（仅追加收件暂存治理/快照/清理结果类型）。
- 修改前端核心：`apps/web/src/App.tsx`、`apps/web/src/api/intake.ts`、`apps/web/src/api/system.ts`、`apps/web/src/workAuthor.ts`、`apps/web/src/commandDraft.ts`、`apps/web/src/leaveGuard.ts`、`apps/web/src/useProtectedDraft.ts`、`apps/web/src/standaloneTodoActions.ts`、`apps/web/src/taskStore.ts`、`apps/web/src/bulkCaseActions.ts`、`apps/web/src/scheduleProjection.ts`。
- 修改前端组件：`GlobalIntakeModal.tsx`、`PreviewPane.tsx`、`WorkAuthorSettings.tsx`、`DailyCaseLog.tsx`、`TeamSchedulePage.tsx`、`TodayDashboard.tsx`、`StandaloneTodoActions.tsx`、`DashboardMiniCalendar.tsx`、`CaseDismissalPanel.tsx`、`CaseCardGrid.tsx`、`BulkCaseActionModal.tsx`、`SuspectDismissModal.tsx`、`SettingsModal.tsx`、`SyncManagerModal.tsx`、`FolderPickerDialog.tsx`、`CaseLogExportControls.tsx`、`CaseLogPanel.tsx`、`TaskCenter.tsx`、`TaskStatusMenu.tsx`、`AgentApprovalCenter.tsx`。
- 修改测试/脚本：`apps/web/src/auditRound2Fixes.test.ts`（同步旧源码断言到新状态变量/加载函数签名）、`apps/server/scripts/test-workbench-ux-remediation.mts`（C1 未立项日期改为按当前业务日动态计算，消除跨月硬编码；原 25 项断言不变）。

## 新增/变更接口

- **共享类型（仅追加）**：`IntakeStagedGovernance`、`IntakeStagingSnapshot`、`IntakeClearPreservedItem`、`IntakeClearFailedItem`、`IntakeClearResult`、`IntakeDiscardResult`。
- **`GET /api/intake/staged`**：响应新增 `snapshot: IntakeStagingSnapshot`（原有 `items` / `todoAddedIds` 不变）。
- **`DELETE /api/intake?confirmed=true`**：Body 新增必填 `{ snapshotToken, items: [{ intakeId, version }] }`；旧式仅 confirmed 返回 409 `INTAKE_SCOPE_REQUIRED`；内容变化 409 `INTAKE_STAGING_CHANGED`；成功返回 `{ ok, cleared, clearedIds, preserved, failed, snapshot }`。
- **`DELETE /api/intake/:intakeId?confirmed=true`**：Body 新增必填 `{ expectedVersion }`；返回 `{ ok, intakeId, snapshot }`；关联/版本/处理中冲突分别返回 409 及业务码；不存在返回 404。
- **前端 API**：`api.listStagedIntake` 返回类型增加 `snapshot`；`api.discardIntake(intakeId, expectedVersion)`、`api.clearIntake({ snapshotToken, items })` 同步更新；`api.getTaskOverview(bucket, cursor, limit)` 新增可选 `limit`。
- **无数据库表/迁移改动**。

## 已实测项

- **构建**：`pnpm build` exit 0（shared / legal-mcp / collab-server / server / web；最终首页资源 `assets/index-DnyI1r6w.js`、`assets/index-CQBTdteq.css`）。
- **全量测试**：`pnpm test:all` exit 0；服务端 **1141/1141**、前端 **552/552**、协作 69/69、法律 MCP 6/6、委托生成器 Python **143/143** + 执行计算 1/1、module7 `RESULT: PASS`。新增测试含 `intakeClearSnapshot` 5 项、`intakeClearRoute` 1 项、`legacyWordConversion` 1 项、`round1Fixes` 5 项。
- **隔离 Chrome 回归**：`apps/server/scripts/test-workbench-ux-remediation.mts`（临时数据根、随机回环端口、独立 Chrome Profile、合成数据/替身、不触碰真实 3090/数据）：exit 0，**25 项通过、0 失败、1 项 A1 600 秒未测**；修复脚本 C1 的 2026-12-29 跨月硬编码（改为按当前业务日动态计算），原有 V196-1～4c/R3 等断言全部通过。
- **Codex Round 1 审计**：`/tmp/codex-audit-round1-v0197.md`（已存档 `docs/WORKBENCH_AUDIT_RECTIFICATION_ROUND1_SPEC_v0.197.md`）；审计发现的 24 项均已整改并附验收测试；Codex 审计环境因 CLI 沙箱禁止 IPC/回环未能直接运行原版 `pnpm test:all` 与原 Chrome 脚本，该限制已在 Spec 中说明，本轮由协调者独立重跑原版全量门禁与 Chrome 脚本补齐。
- **本机 3090 启动与核对**：原 3090 未运行，已从 main 工作树 v0.197 构建产物启动单端口服务（PID 8098）；`GET /api/health` 返回 `{"ok":true,"storageRoot":"/Volumes/external 4t/自研harness","engine":"dsh","model":"Qwen4-35B-A3B-uncensored-NVFP4"}`；首页 200 且加载 `assets/index-DnyI1r6w.js`、`assets/index-CQBTdteq.css`（均 200）；日志写入私有 `~/.litigation-harness/logs/3090-v0197.log`（`0600`，未输出启动票据）。

## 未测项与遗留风险

- **未新增独立 Chrome 场景覆盖 Round 1 各项**：本轮以服务端引擎/路由测试、前端单元/源码接线测试 + 原 25 项隔离 Chrome 回归为主；Codex 在 Round 1 的 DOM 实测覆盖了多数行为，真实浏览器中对“快速连续切换 DOCX 预览/编辑”“多人并发清空收件箱”等竞态仍需在后续审计或人工验收中复测。
- **跨标签署名切换**：存在未保存文档/草稿/日志文本时跨标签 `storage` 变化会暂停切换并提示；脏内容清空后不自动应用待切换署名，需要刷新或通过受控入口重新选择（避免旧编辑器以新署名补写旧稿的折中）。
- **旧 Word 转换**：仅用伪 LibreOffice 脚本验证了失败脱敏、重复登记重试与前端失败态；真实 LibreOffice 成功转换/损坏文档混合场景未在本轮真机验证（原 v0.196 边界延续）。
- **批量移出改名回执**：`BulkDismissResult` 未直接返回改名标记，前端通过对比原路径与新路径推断并展示；只做展示层提示，未改服务端存储协议。
- **R1 未改动既有排后项**：`P1-4` 跨重启 `privateScope` 随机 `sessionId` 分区问题、`P2-2` 首页历史按钮长文案/重复缺口横幅仍按 v0.196 决定留后续专题；真实 SuperDoc 富文本、真实模型/OCR/坚果云/微信/双机同步未触碰。
- **Codex 审计环境**：本轮 Codex 在只读 CLI 沙箱内无法执行需要本地 IPC/回环的原始测试入口，Spec 中多项结论来自其 DOM 适配器与源码审查；Round 2 将继续由 Codex 复审并由协调者独立跑全量门禁。

## 下一步

按用户安排进入 **Round 2**：将本轮整改后的最新工作区交由 Codex 做全量复审，重点核实 R1-01～R1-24 是否关闭、是否发现回归或新的功能/界面不协调问题；产出 Round 2 Spec 后继续由 Claude Code（DeepSeek flash）整改，随后 Round 3 再复审一轮。Codex 额度不足时按 `AGENTS.md` 改用 Antigravity（`gemini-4-neon-xhigh`）审计。
