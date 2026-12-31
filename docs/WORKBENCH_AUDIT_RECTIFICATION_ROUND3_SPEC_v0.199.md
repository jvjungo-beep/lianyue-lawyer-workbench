# 连越律师工作台 Round 3 全量功能审计与整改 Spec（面向 v0.199）

> **审计基准**：仓库 `/Users/jujun/orca/workspaces/定制Harness项目/skipjack`（分支 `jvjungo-beep/codex-retry-after-network`，`HEAD a966069` = `v0.198`，与本地 `main` 及 `origin/main` 同步，工作区干净）  
> **审计角色**：独立功能审计与 Spec 编写者（Antigravity / Gemini Neon XHigh，只读审计 + 隔离验证，Round 3 最后一轮全量收口审计）  
> **审计范围**：逐项复核 Round 2 全部 17 项（`R2-01`～`R2-17`）是否真正关闭并无回归，同时基于 `v0.198` 全量源码与隔离运行环境进行第三轮功能、安全、竞态、数据安全、跨模块一致性与桌面三档宽度（`1280×768` / `1366×768` / `1440×900`）审计。  
> **安全与隔离声明**：全程未修改仓库任何已跟踪源码、未执行 `git commit`/`git push`、未调用/写入/停止/重启运行中的 `127.0.0.1:3090`、未运行 `启动工作台.command`、未读取 `.env`/API Key/Cookie/启动票据/真实案卷（`/Volumes/external 4t/自研harness` 或 `~/LitigationHarnessData`）/主数据库/坚果云/微信/金助理，未发起任何真实外网模型或 OCR 请求。

---

## A. 审计范围、隔离环境与实测结果

### A1. 隔离运行环境与约束落实
- **临时工作目录**：`/tmp/r3v199-audit/`（权限 `0700`），所有测试日志、隔离数据根、临时 Chrome Profile 与自编验证脚本（`verify-round3.mts`）均落于 `/tmp/r3v199-audit/`，未触碰仓库与真实业务目录。
- **隔离环境变量**：
  - `CASE_STORAGE_ROOT` / `EXPECTED_CASE_ROOT` 指向临时空目录（通过 `fs.realpathSync('/tmp')` 解析 `/private/tmp/r3v199-audit/...` 规避 macOS `/tmp` 软链对 `remoteConfig.ts` 路径校验的影响，根目录权限 `0700`）；
  - `HOME`、`WECHAT_CHANNEL_DATA_ROOT`、`TEAM_TODO_DATA_ROOT`、`TEAM_COLLAB_DATA_ROOT`、`KINGLEX_DATA_ROOT`、`NUTSTORE_DB_PATH` 均指向临时目录；
  - `KINGLEX_ENABLED=0`、`COLLAB_MODE=local`、`DEEPSEEK_API_KEY=""`、`LAW_FIRM_QWEN_API_KEY=""`、`MINERU_API_KEY=""`、删除 `DEEPSEEK_BASE_URL`；
  - 浏览器外网拦截：`page.route('**/*')` 仅放行本次随机回环端口（`port: 0` 且显式断言 `port !== 3090`）与 `data:/blob:/about:`，其余全部 `abort()`；
  - 模型与转换替身：通过 `__setDshHarnessFactoryForTests` 注入内存替身；旧版 `.doc` 转换通过 `LIBREOFFICE_BIN` 指向可控脚本替身（支持失败/成功态切换以验证 `重新解析` 真实恢复路径）。
- **离线只读本机缓存变量**（仅读取、不写入用户目录）：
  - `COREPACK_HOME="/Users/jujun/.cache/node/corepack"`、`COREPACK_ENABLE_NETWORK=0`、`COREPACK_ENABLE_DOWNLOAD_PROMPT=0`；
  - `PYTHONUSERBASE="/Users/jujun/Library/Python/3.9"`、`PYTHONPATH="/Users/jujun/Library/Python/3.9/lib/python/site-packages"`；
  - `ARTIFACT_TOOL_NODE_MODULES="/Users/jujun/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules"`；
  - `LOCAL_SKILL_DIRS` 指向隔离临时空目录。

### A2. 实际执行命令与结果汇总

| 序号 | 执行项目 | 命令摘要 | Exit Code | 实测结果（通过 / 失败 / 取消 / 跳过） | 日志 / 产物路径 |
|---|---|---|---|---|---|
| 1 | 隔离全量单测套件 | 隔离环境执行 `pnpm test:all` | `0` | `@litigation/server`: **1143/1143**（0 失败 / 0 取消 / 0 跳过）<br>`@litigation/web`: **555/555**（0 失败 / 0 取消 / 0 跳过）<br>`@litigation/collab-server`: **69/69**（0 失败 / 0 取消 / 0 跳过）<br>`@litigation/legal-mcp`: **6/6**（0 失败 / 0 取消 / 0 跳过）<br>`test:vendor` Python: **143/143 OK**；Node 执行计算: **1/1 pass**<br>`test:module7`: **RESULT: PASS** | `/tmp/r3v199-audit/test-all.log`<br>`/tmp/r3v199-audit/test-all.exit` |
| 2 | 既有隔离 Chrome 回归 | 隔离 `HOME`/`EXPECTED_CASE_ROOT` 运行 `tsx apps/server/scripts/test-workbench-ux-remediation.mts` | `0` | **25 passed / 0 failed / 1 untested**（仅 `A1` 600s 真实等待因未设 `UX_A1_REAL_WAIT=1` 标为 `untested`） | `/tmp/r3v199-audit/ux-chrome.log`<br>`/tmp/r3v199-audit/ux-chrome.exit` |
| 3 | Round 3 专项 API + 真实 Chrome 审计脚本 | `pnpm --filter @litigation/server exec tsx /tmp/r3v199-audit/verify-round3.mts` | `0` | 覆盖金助理 503 红线抽检 + API 3 组 + Chrome 10 大场景 + 7 视图 × 3 档宽度几何矩阵；**`pageErrors: 0`**；实证关闭 12 项 R2 缺陷，同时复现 5 项 R2 残留/回归缺陷与 3 项 Round 3 新缺陷 | `/tmp/r3v199-audit/verify-round3.log`<br>`/tmp/r3v199-audit/verify-round3.exit`<br>`/tmp/r3v199-audit/verify-round3-results.json` |

### A3. 桌面三档宽度全视图几何实测（Chrome 实测）
在 `/tmp/r3v199-audit/verify-round3.mts`（`[DESKTOP-3WIDTH-FULL-MATRIX]`）中对 `1280×768`、`1366×768`、`1440×900` 三档桌面宽度逐一走查 **7 个主视图**（首页 `home`、日程排期 `schedule`、案件办案三栏 `caseChat`、案件基本资料 `caseInfo`、案件日志 `caseLogs`、任务记录 `tasks`、合同审查 `contract`），合计 **21/21 组合全部通过**：
- `overflowX: false`（`scrollWidth === innerWidth` 全部严格相等）；
- `headerHeight: 52px` 跨全部 7 视图与 3 档宽度保持一致、无换行撑高或按钮裁切；
- 全程 `pageerror` 计数为 **0**（`[TOTAL-PAGE-ERRORS] ZERO: []`）。

### A4. 核心红线抽检核实
- `dsh --profile sdk`：源码核实 `apps/server/src/dshBridge.ts` 保持 Cordis Patch `- insert:` 且删除子进程 `DEEPSEEK_BASE_URL`；
- PRO 4000 OCR：源码核实 `apps/server/src/mineruClient.ts` 仍经 `mineruQueue`（同 Key 并发=1、≤20 页 / ≤19MiB）且 `buildOcrTaskRequest` 不传 `model`/`engine`/`tier`/`ocr_mode`；`documentAccess.ts` 对 `preview`/`register`/`reparsePreview` 禁用视觉模型与 OCR；
- SuperDoc：源码核实 `apps/web/src/components/SuperDocEditor.tsx:73` 保持 `telemetry: { enabled: false }`；
- 金助理冻结：隔离 API 实测 `GET /api/kinglex/session/status` 返回 `503 KINGLEX_DISABLED`（`[REDLINE-KINGLEX-503] PASS`）；
- 坚果云 8 条红线与收件箱目录推荐：`nutstoreGuard.ts` 与 `packages/shared/src/archiveFolderSuggestion.ts`（排除「非法院材料」、无 `dirs[0]` 兜底）保持完整。

---

## B. R2-01～R2-17 关闭核对表

> **判定汇总（17 项）**：**`closed` 12 项**（`R2-01`、`R2-02`、`R2-05`、`R2-07`、`R2-08`、`R2-11`、`R2-12`、`R2-13`、`R2-14`、`R2-15`、`R2-16`、`R2-17`）；**`partial` 5 项**（`R2-03`、`R2-04`、`R2-06`、`R2-09`、`R2-10`）；**`not fixed` 0 项**；**`regressed` 0 项**（注：`R2-03` 在解决未署名原文丢失的同时引入了静默覆盖目标律师既有服务端草稿与 `local:default` 幽灵草稿的 P1 回归，按影响归入 `R2-03: partial` 并作为 Round 3 首位缺陷 **`R3-01`** 单列整改）。

| 编号 | 原级 | 标题 | Round 3 判定 | 源码 / 单测 / 隔离运行实测证据 | 遗留问题与对应 R3 编号 |
|---|---|---|---|---|---|
| **R2-01** | P1 | `POST /api/intake/guidance` 路由层剥离字段范围与版本参数 | **closed** | 源码：`apps/server/src/routes/intake.ts` 已按 `IntakeGuidanceRequest` 透传 `allowedFields`/`lockedFields`/`items`（仅显式传入数组时透传）。<br>单测：`apps/server/src/tests/intakeGuidanceRoute.test.ts` 通过。<br>实测（`[R2-01-VERIFY] CLOSED`）：批量 2 份 `batchApplied=2`、锁定字段 `lockedMatchedCaseId=null` / `lockedFolder="06_待人工复核"` 未穿透、过期 `editVersion` 被拒（`"编辑版本已过期，请刷新后重试"`）、旧客户端多份请求仍安全降级拒绝。 | 无。 |
| **R2-02** | P1 | 损坏 `intake_commit_operations` 记录未 fail-closed 拦截删除 | **closed** | 源码：`apps/server/src/intakeEngine.ts` `loadIntakeDependencyIndex()` 改调 `listPendingIntakeCommitOperationsWithDiagnostics()`，遇 `readStatus !== 'ready' \|\| unreadableCount > 0` 抛 `503 INTAKE_DEPENDENCY_UNAVAILABLE`。<br>单测：`apps/server/src/tests/intakeClearRoute.test.ts:122` 通过。<br>实测（`[R2-02-VERIFY] CLOSED`）：注入 `{BROKEN_JSON` 后 `GET /staged`、`DELETE /:id`、`DELETE /` 均返回 `503`，`GET /:id/raw` 仍 `200` 原件零删；Chrome 下弹窗展示错误横幅并可通过「重试读取」恢复。 | 无（注：单删缺快照补拉 503 时的前端 toast 覆盖归入 R2-10 → `R3-05`）。 |
| **R2-03** | P1 | 未署名时输入原文后就地选/新建律师，整树重挂清空已输入内容 | **partial** | 源码：`apps/web/src/workAuthorSwitch.ts` 与 `apps/web/src/components/DailyCaseLog.tsx:157-187,336-382` 新增 `stageUnassignedDraftHandoff` / `consumeUnassignedDraftHandoff`。<br>实测（`[R2-03-AND-R3-DRAFT-OVERWRITE-PROBE]`）：未署名输入后就地选甲律师原文逐字保留（`r203TextPreservedOnInlinePick: true`），甲→乙切换零串稿（`r203AtoBZeroLeak: true`）。 | **引入 P1 覆盖毁稿回归**：① 当目标律师在服务端已有未发草稿时，`DailyCaseLog.tsx:341-348` 保留 `currentText` 却仍把目标律师旧草稿对象写入 `draftRef.current = usable`，2 秒后自动存稿带 `expectedVersion` **直接覆盖并永久销毁目标律师原草稿**（实测 `r3ExistingTargetLawyerDraftSilentlyOverwritten: true`）；② 卸载钩子（`419-431`）未跳过已交接文本，将原文回写 `local:default` 留下幽灵草稿（`r3GhostDraftLeftInLocalDefault: true`）；③ 读草稿失败 `catch` 将 `editorContextRef.text` 清空且云端模式异步切换 `ownerKey` 会清空交接原文。→ **`R3-01`** |
| **R2-04** | P1 | `useModalDialog` 捕获阶段劫持原生 `<dialog>` 与嵌套弹窗 `Escape` | **partial** | 源码：`apps/web/src/useModalDialog.ts:32-45` 改为冒泡阶段监听、放行 `document.querySelector('dialog[open]')`；`StandaloneTodoDocumentModal.tsx` 接入 `useModalDialog`。<br>单测：`apps/web/src/round2Fixes.test.ts` 通过。<br>实测：`[R2-04-SETTINGS-FOLDER-PICKER-ESCAPE] CLOSED`（`settingsStillOpenAfterFolderEsc: true, folderPickerClosedAfterEsc: true`）；`[R2-04-AND-R3-MODAL-STACK-PROBES]` 未立项详情→原件弹窗按 `Escape` 逐层关闭（`actionModal: 1, docModal: 0`）。 | **跨栈 Escape 劫持未解决**：`AgentApprovalCenter`、`GlobalIntakeModal`、`TeamTodoPanel`、`CaseInfoPanel` 内弹窗等均未入 `useModalDialog` 栈。Chrome 实测在 `actionStandalone`（`useModalDialog`）上层打开 `AgentApprovalCenter` 后按 `Escape`，底层监听器先注册先执行，**反向关闭了底层弹窗而顶层审批中心未关**（`r3UseModalStoleEscFromApprovalCenter: true`）；`TeamTodoPanel` 与 `CaseInfoPanel` 移出确认弹窗完全不响应 `Escape`。→ **`R3-03`** |
| **R2-05** | P1 | `StandaloneTodoActions` 卸载卡死 `busy`、`retryRefresh` 红字滞留与首页兜底缺错误渲染 | **closed** | 源码：`StandaloneTodoActions.tsx:35,49` 补卸载 `onBusyChange(false)` 与 `retryRefresh` 成功清错；`TodayDashboard.tsx:445,868` 兜底归零 `busy` 并渲染 `miniStandaloneError`。<br>实测（`[R2-05-VERIFY] CLOSED`）：排期页 503→「重读清单」成功后红字消失且 `Escape` 正常关闭（`r205ClosedByEsc: true`）；首页迷你月历进入 `!miniStandalone` 兜底分支后再次 503，红字错误（`"看板列表刷新失败，请稍后重试"`）清晰可见。 | 无。 |
| **R2-06** | P1 | 失败 `.doc` 预览隐藏 `parseError` 与「重新解析」且写假页数 `1` | **partial** | 源码：`wordEditor.ts:71,97`、`db.ts:807`、`PreviewPane.tsx:211,695-710`。<br>单测：`legacyWordConversion.test.ts` 通过。<br>实测：`register-file` 失败落库 `registeredPageCount: 0`；Chrome 打开失败 `.doc` 显示脱敏原因、「页码未核实（解析失败）」与「重新解析」按钮（`hasReparseBtn: 1`），切换替身成功后点「重新解析」恢复为 2 节预览（`recoveredSections: 2`）且零 OCR。 | 两处遗留：① `POST /api/cases/:caseId/upload`（`apps/server/src/routes/intake.ts:349,404`）仍以 `pageCount: 1` 建档并在 `catch` 中原样落库 `pageCount: 1`（实测 `uploadedPageCount: 1`, `r3UploadFailedStillPageCount1Bug: true`）；② `PreviewPane.tsx:543-544,589-600` 在 `doc.parseStatus === 'failed'` 时仍保持「编辑 Word」「轻量 Word 格式微调」「正文级编辑」可点击（实测 `r3EditWordStillEnabledOnFailedDoc: true`）。→ **`R3-04`** |
| **R2-07** | P1 | 切离线程后迟到 `accepted` 不清理原线程外部引用、切线失败丢原消息 | **closed** | 源码：`App.tsx:1422-1431` 将 `updateExternalRefsForKey` 移至 `if (!here()) return;` 之前；`App.tsx:1100-1123` `handleSelectThread` 失败时直接还原 `previousMessages` 与 `previousConversation`。<br>单测：`round2Fixes.test.ts` 通过；Chrome 实测（`[R2-07-CHROME-VERIFY] CLOSED`）切至第二线程遇 503 时原线程消息快照完整保留（`origMsgPreservedAfterSwitchFail: true`）。 | 无。 |
| **R2-08** | P2 | 多处残留 UTC 字符串截断日期/时间 | **closed** | 源码：`CaseDismissalPanel.tsx:128`（`formatBusinessDateTime`）、`TeamSchedulePage.tsx`（无截止日期用 `Asia/Shanghai`）、`PersonalLogV2Panel.tsx:10`、`LocalScanModal.tsx:611`、`TemplateCenter.tsx:371` 均改走业务时区。<br>单测：`round2Fixes.test.ts` 覆盖跨日午夜时间戳；Chrome 实测（`[R2-08-UNDATED-TEAM-TODO] CLOSED`）UTC `2026-12-31T20:xxZ` 下无截止日期团队任务显示 `01-01` 而非 `12-31`。 | 无。 |
| **R2-09** | P2 | 合同审查子项清理不刷新列表、文案仍称未改写文件；疑似核查缺明细 | **partial** | 源码：`SettingsModal.tsx:514`、`ContractReviewCleanupCard.tsx:34-58,70`、`SuspectDismissModal.tsx:226-243`。<br>实测（`[R2-09-AND-R3-RENAME-WORDING-PROBE]`）：清理独立合同审查后首页列表立即消失（`r209CasesRefreshedImmediately: true`），卡片与确认框均含跨机排除标记说明；疑似核查完成页列出逐项与改名明细。 | 两处遗留：① `contractReviewCleanup.ts:64-70` 丢弃 `dismissCase` 返回的最终 `rootPath`/`folderRename` 仍回传旧路径，且 `ContractReviewCleanupCard` 对带类型标目录实际在盘面改名一事完全未告知（`contractDirActuallyRenamedOnDisk: true, cleanupCardMentionsRename: false`），同时接口不绑定已确认候选摘要 → **`R3-02`**；② `SuspectDismissModal.tsx:234` 与 `BulkCaseActionModal.tsx:157` 将去标的「案件类型标记」误写成「去除『结案』标记并重命名」（实测 `suspectDoneWronglySaysJieAn: true`）→ **`R3-08`**。 |
| **R2-10** | P2 | 收件箱仅剩归档结果时死清空确认条、单删缺快照卡死、确认条未互斥 | **partial** | 源码：`GlobalIntakeModal.tsx:1180`（`disabled={busy \|\| (!stagedItems.length && !pendingFiles.length)}`）、`1125-1141`（缺快照调用 `ensureStagedSnapshot()` 后仍进确认态）、`1132-1135`（三类删除确认互斥）。<br>实测（`[R2-10-AND-R3-ENSURE-SNAPSHOT-TOAST-PROBE]`）：单删与清空确认条互斥生效（`r210MutualExclusionOk: true`）；代码核实空暂存仅剩 `commitSummary` 时「清空收件箱」已禁用且「收起结果」正常。 | `GlobalIntakeModal.tsx:265-279,1125-1141` 中 `ensureStagedSnapshot()` 遇 `503 INTAKE_DEPENDENCY_UNAVAILABLE` 报出真实错误并返回 `null` 后，紧接着 `.then(openConfirm)` 见 `!governance` **立即用误导文案「暂存清单已更新，该材料可能已不在暂存区，请核对列表后重试」覆盖了真实 503 提示**（Chrome 实测 `r3Real503ToastOverwrittenByNotFoundMsg: true`）。→ **`R3-05`** |
| **R2-11** | P2 | 跨标签 `storage` 监听重复派发 7 次；`panelPrefs` 键直读 `localStorage` | **closed** | 源码：`workAuthor.ts:86-155` 合并为单例引用计数监听；`App.tsx:91-94` `panelPrefsKey()` 改读当前活动署名 `readWorkAuthor()?.id`。<br>Chrome 实测（`[R2-11-CHROME-VERIFY] CLOSED`）：编辑脏稿期间派发跨标签 `StorageEvent` 仅触发 `pendingCount: 1` 次，切换目录面板后写入活动署名键 `l1PrefWritten: true`、未污染 `l2PrefWritten: false`。 | 无。 |
| **R2-12** | P2 | 排期页内经 `TeamTodoPanel` 改动后不立即同步，滞后 15s | **closed** | 源码：`TodayDashboard.tsx` 递增 `teamRefreshKey` 并在打开排期页时以 `includeTeam: !scheduleDetailRef.current` 避免重复拉取；`TeamSchedulePage.tsx:241-246` 监听 `refreshKey` 单点刷新。<br>Chrome 实测（`[R2-12-VERIFY]`）：排期页内经 `TeamTodoPanel` 新建任务并关闭后立即同步可见（`syncedImmediatelyInSchedule: true`），全过程仅发起 **1 次** `GET /api/team-todos`（`teamGetCountDuringCreateAndClose: 1`）。 | 无。 |
| **R2-13** | P2 | DOCX 越界引用或节数不一致时静默无提示 | **closed** | 源码：`PreviewPane.tsx:281-300,692` 补 `docxLocatorNotice`。<br>Chrome 实测（`[R2-13-VERIFY] CLOSED`）：单节 2 页 DOCX 明确展示「当前 Word 预览包含 1 个结构分节，与文本索引的 2 页分页不一致，无法精确定位到第 1 页；请滚动核对或使用 WPS／Word 查看打印分页。」；双节 2 页 DOCX 零误报（`twoSecNotice: ""`）。 | 无。 |
| **R2-14** | P2 | `taskStore` 轮询丢弃 `revision` 单调保护；`TaskStatusMenu` 非法时间出 `NaN` | **closed** | 源码：`taskStore.ts:86-93` 轮询合并保留同 ID 较高 `revision` 且只保留本次服务端窗口内 ID；`taskDisplay.ts:24-29` `formatTaskElapsedSeconds` 遇非法时间返回「耗时未知」，`TaskStatusMenu.tsx:356` 接入。<br>单测：`apps/web/src/round2Fixes.test.ts:9,30` 覆盖两项全部边界并通过。 | 无。 |
| **R2-15** | P2 | `AgentApprovalCenter` 打开未移焦点入弹窗、事件入口关闭焦点丢失 | **closed** | 源码：`AgentApprovalCenter.tsx:131,163-176` 打开时聚焦面板/目标条目，点击与 `litigation:open-approvals` 事件入口均记录并回送 `triggerRef`。<br>Chrome 实测（`[R2-15-VERIFY] CLOSED`）：点击入口与自定义事件入口均验证 `FocusInside: true`、`FocusReturned: true`。 | 无（注：与底层 `useModalDialog` 的叠层 Escape 冲突单列于 `R3-03`）。 |
| **R2-16** | 不协调 | `TaskCenter` 截断报错无全文/提示，元信息与历史只读行对比度偏低 | **closed** | 源码：`TaskCenter.tsx:225-248` 拆出非按钮标题消除整行 `disabled:opacity-80`、补 `title` 与「展开全文/收起」、元数据行升至 `text-[11px] text-slate-500`；`AgentApprovalCenter.tsx:227,237,303-323` 次级文字升至 `text-slate-500`。<br>Chrome 实测（`[R2-16-VERIFY] CLOSED`）：长报错 `titleAttr` 完整、点「展开全文」解除 `line-clamp-2` 并切换「收起」、元数据色值 `oklch(0.554 0.046 257.417)`（`#64748b` on `#fff` ≈ 4.76∶1 ≥ 4.5∶1）、历史只读行 `legacyRowOpacity: 1`。 | 无。 |
| **R2-17** | 不协调 | 「云端协作」称保存律所 Key 自动完成绑定，与「模型与密钥」矛盾 | **closed** | 源码：`TeamCollabSettings.tsx:174` 已与 `SettingsModal.tsx:177` 统一口径（「在『模型与密钥』保存律所 Key 不会自动修改此处绑定，需在此处手动填写并保存」）。<br>Chrome 实测（`[R2-17-VERIFY] CLOSED`）确认旧文案已消除。 | 无。 |

---

## C. Round 3 新问题与残留问题清单（`R3-01`～`R3-08`）

> 本轮经全量代码审计与隔离 API/Chrome 实测，共确认 **8 项**真实、可复现、值得整改的问题：**P0 0 项 / P1 3 项 / P2 4 项 / 不协调 1 项**（严格过滤掉低价值风格偏好、已确认受 `try/catch` 保护的回调以及仅限测试环境的路径细节）。

---

### R3-01　P1 · 数据丢失 / 回归　`DailyCaseLog` 未署名就地交接在目标律师已有草稿时 2 秒后静默覆盖毁稿，且卸载回写 `local:default` 幽灵草稿（R2-03 回归）

- **严重级别 / 类型**：`P1` · 数据丢失 / 回归（引入自 R2-03 修复）
- **证据**：
  - 源码：`apps/web/src/components/DailyCaseLog.tsx:336-382` 与 `419-431`：
    1. 未署名用户输入原文 `X` 并就地选择目标律师 `A` 时，父级以 `key={owner?.id || 'session'}` 重挂 `DailyCaseLog`。
    2. 挂载后 Effect 2（`371-382`）同步消费 `consumeUnassignedDraftHandoff(A.id)`，把 `text` 与 `latestEditor.current.text` 设为 `X`；随后异步 Effect 1（`336-352`）读回 `A` 在服务端已有的未发草稿 `usable`（版本 `v1`、内容 `Y`）。
    3. 第 `341` 行保留 `nextText = X`，但第 `343-348` 行却把 **`draftRef.current = usable; setDailyDraft(usable);`** 绑定到了当前编辑器；2 秒后自动存稿（`384-392`）携带 `expectedVersion: v1` 与 `content: X` 执行 `PUT`，**无任何提示直接覆盖并永久销毁了律师 `A` 原有服务端草稿 `Y`**。
    4. 旧实例卸载时（`419-431`）未判断是否已通过 `stageUnassignedDraftHandoff` 转交，仍向 `local:default` 执行 `api.saveLogDraft`，留下幽灵草稿；若用户之前编辑超过 2 秒，`daily:local:default` 上亦会残留自动存稿。
    5. 边缘态：Effect 1 读草稿失败走 `catch`（`354-361`）时把 `editorContextRef.current.text` 重置为 `''` 造成卸载不保稿；若处于云端 `remote` 模式，异步 `getCollabStatus()` 解析导致 `ownerKey`/`scope` 从 `local:<id>` 变为 `remote:<memberKey>` 时再次触发 Effect 1，第 `325` 行 `setText('')` 会直接抹掉已认领的交接原文。
  - 隔离 Chrome 实测（`/tmp/r3v199-audit/verify-round3.log` `[R2-03-AND-R3-DRAFT-OVERWRITE-PROBE]`）：
    - 预置甲律师服务端草稿 `"甲律师原有重要未发草稿_不应被静默覆盖"`；未署名输入 `"未署名时输入的新草稿_R3验证"` 后点「就地设置」→ 甲律师，静置 2.6 秒读取服务端草稿：
      - `l1ServerDraftAfter2_6s: "未署名时输入的新草稿_R3验证"`（**`r3ExistingTargetLawyerDraftSilentlyOverwritten: true`**，甲律师原稿已被静默销毁）；
      - `localDefaultGhostDraftAfterUnmount: "未署名时输入的新草稿_R3验证"`（**`r3GhostDraftLeftInLocalDefault: true`**）。
- **现状 vs 期望**：
  - 现状：任何已有每日未发草稿的律师，只要在未署名状态下就地选中自己，原有草稿在 2 秒内静默蒸发；同时 `local:default` 残留一份幽灵草稿，后续清除署名时突然冒出旧文。
  - 期望：
    1. 未署名交接文本与目标律师已有服务端草稿冲突（两者均非空且内容不同）时，**严禁自动覆盖目标律师原草稿**；应暂停对目标律师原草稿的自动覆写，并复用现有的显式冲突/恢复提示区（类似 `oldDraftRecovery`）向用户同时展示“未署名输入的原文”与“甲律师已有未发草稿”，提供明确的「合并两份内容 / 使用未署名原文覆盖 / 保留甲律师原稿（仅复制未署名原文）」选择，在用户未选择前不得自动 `PUT` 覆盖服务端旧草稿；
    2. 未署名交接触发卸载时，卸载清理严禁再向 `local:default` 写幽灵草稿；若此前已存在 `daily:local:default` 服务端草稿，交接成功后应清理（或标记已认领）以免残留幽灵稿；
    3. 读库失败 `catch` 保留已有交接原文于 `editorContextRef`；云端 `remote` 模式初始化解析 `collabStatus` 切换 `ownerKey`/`scope` 时，对同 `author.id` 尚未落盘的交接原文不得 `setText('')` 清空。
- **根因**：R2-03 用单向 `currentText ? currentText : usable.content` 强行优先交接文本，却把目标律师旧草稿对象 `usable` 挂到 `draftRef` 作为 `expectedVersion` 基线，并漏掉了卸载钩子对交接态的排除。
- **最小稳妥改法**：
  1. 在 `DailyCaseLog.tsx` 引入 `unassignedHandoffActiveRef`（标记刚完成未署名就地认领）与 `handoffConflictDraft` 状态（仅当 `usable && usable.content.trim() && usable.content.trim() !== currentText.trim()` 时触发）：
     - 冲突态下保留输入框中的 `currentText`，**不把 `usable` 赋给 `draftRef.current`**，并在自动保存 effect（`384-392`）与卸载保存 effect（`419-431`）中遇到 `handoffConflictDraft` 时暂停向目标律师服务端槽位 `PUT`（绝不覆盖 `usable`）；
     - 界面在输入框上方展示冲突处理卡片：可查看/复制原草稿 `usable.content`，并提供三个明确按钮——「合并到输入框（原稿 + 新稿）」「以新稿覆盖原稿」「放弃新稿、恢复原稿」，任选其一后再将 `draftRef.current` 对齐 `usable` 并解除自动保存暂停。
  2. 在 `chooseAuthor` / `createAuthor` 调用 `stageUnassignedDraftHandoff(...)` 前置一个组件本地 `handedOffUnassignedRef.current = true`：
     - 卸载 effect（`419-431`）检测到 `handedOffUnassignedRef.current || hasStagedUnassignedDraftHandoff()` 时直接 `return`，不再写入 `local:default`；
     - 交接前如旧实例已存在 `dailyDraft`（即 `local:default` 之前已超过 2 秒自动落盘），在 `consumeUnassignedDraftHandoff` 消费后或交接确认前，若属于 `local:default` 则静默删除该冗余草稿（仅删 `local:default`，绝不动任何律师个人槽位）。
  3. Effect 1 读草稿失败 `catch`（`354-361`）改为沿用 `latestEditor.current.text` / `latestEditor.current.date` 而非归零；若仅是同 `author.id` 下 `collabStatus` 首次加载导致的 `local -> remote` 范围初始化且存在未保存交接原文，保留原文并按上述冲突规则与远端草稿比对。
- **验收标准**：
  - 预置甲律师服务端草稿 `Y`，未署名输入 `X` 后就地选甲律师，静置 3 秒后服务端 `daily:local:<甲>` **仍保持 `Y` 未被覆盖**，且页面显示明确的草稿冲突提示与三项处理操作；
  - 选择「合并」后自动保存写入合并正文；选择「恢复原稿」后输入框回到 `Y`；选择「以新稿覆盖」后才更新为 `X`；
  - 就地认领后查询 `GET /api/team-collab/drafts?ownerKey=local:default` 返回空（无幽灵草稿）；
  - 甲→乙切换仍保持严格零串稿；未署名→无旧稿的新律师仍直接保留原文并正常自动保存。
- **建议测试**：在 `apps/web/src/` 新增 `DailyCaseLog` 交接防覆写与零幽灵草稿单测 + 隔离 Chrome 复测（覆盖有旧稿冲突、无旧稿认领、`local:default` 零残留、甲→乙零串稿）。
- **影响模块 / 风险**：模块 3（每日工作日志与草稿）；中低风险，不改动服务端草稿 API 契约与表结构。

---

### R3-02　P1 · 安全 / 确认范围绕过　单案移出丢弃预检 `impactDigest`，合同审查清理不绑定确认清单且隐瞒物理目录改名

- **严重级别 / 类型**：`P1` · 安全 / 二次确认范围与摘要保护绕过（含 R2-09 残留）
- **证据**：
  1. **单案移出丢弃 `impactDigest`**：
     - 源码：`apps/web/src/components/CaseInfoPanel.tsx:623-645` 注释明确写明「打开移出前先取影响清单；清单摘要随确认一起提交，状态变化即失效」，且 `openDismissImpact()` 已拿到 `impact.digest`，但 `confirmDismiss()` 第 `644` 行调用 `await onDismissCase()` **未传参数**；`apps/web/src/App.tsx:1960` 调用 `api.dismissCase(caseId, { confirmed: true })` **完全省略 `impactDigest`**；服务端 `apps/server/src/routes/casesAndDashboard.ts:605-609` 见 `directUser && !providedDigest` 就地重算最新摘要，使 `409 DISMISS_IMPACT_CHANGED` 保护完全形同虚设。
     - 额外链路漏洞：`App.tsx:1959` 若 `protectDirtyPreview()` 被用户取消而提前 `return`，`onDismissCase()` 正常 resolve 导致 `CaseInfoPanel.tsx:645` 关闭确认窗却未移出；`App.tsx:1962` 成功 toast 也未披露 `result.folderRename`（实际发生目录去标改名时用户无感知）。
     - 隔离 Chrome 实测（`[R3-CASE-INFO-DISMISS-DIGEST-DROPPED] REPRODUCED_BUG`）：打开 `合成丁案` 移出确认弹窗后在后台为其新增一条开庭节点（改变影响清单与摘要），点击「确认移出平台」：请求体仅为 `{"confirmed": true}`（无 `impactDigest`），服务端返回 **`200`** 并直接移出了案件（`caseStillExists: false`）。
  2. **合同审查子项清理不绑定已确认候选范围并隐瞒目录改名**：
     - 源码：`apps/web/src/components/ContractReviewCleanupCard.tsx:41` 仅发 `{ dryRun: false, confirmed: true }`，不传用户刚预览确认过的 `candidates` 列表或 `confirmations`；服务端 `apps/server/src/routes/casesAndDashboard.ts:332-337` 现场重跑 `listStandaloneContractReviewCases()` 并为**当时所有符合条件的案件**生成摘要，导致检查后、确认前新登记进来的合同审查案件未经用户查看就被一并移出！
     - 源码：`apps/server/src/contractReviewCleanup.ts:64-70` 调用 `await dismissCase(candidate.caseId, 'manual')` 时**丢弃了返回值**（`rootPath`、`folderRename`），继续把改名前的 `candidate.rootPath` 塞进 `result.dismissed`；`ContractReviewCleanupCard.tsx:34-39,71,111-122` 在确认框、说明文案与结果区均未提及带类型标（如 `【法顾】`）的目录会在磁盘重命名。
     - 隔离 Chrome 实测（`[R2-09-AND-R3-RENAME-WORDING-PROBE]`）：`contractDirActuallyRenamedOnDisk: true`（磁盘已从 `【法顾】2027_某客户采购合同审查` 改名为 `2027_某客户采购合同审查`），但 `cleanupCardMentionsRename: false`。
- **现状 vs 期望**：
  - 现状：用户核对完影响清单后，即使案件材料/待办或候选范围已变化，直连 UI 仍静默绕过摘要校验完成移出；合同审查清理还会静默重命名文件夹却只回显旧路径、不告知改名。
  - 期望：
    1. `CaseInfoPanel` 将 `dismissImpact.digest` 传给 `onDismissCase(impactDigest)`，`App.tsx` 显式提交 `api.dismissCase(caseId, { confirmed: true, impactDigest })`；当服务端返回 `409 DISMISS_IMPACT_CHANGED` 时弹窗保留并提示“移出前案件关联数据已变化，请重新查看影响清单后再确认”，同时自动/一键重拉最新影响清单；`protectDirtyPreview()` 取消时返回 `false` 不静默关闭移出窗；移出成功且发生 `result.folderRename` 时在 toast 中写明原目录→新目录名。
    2. 合同审查候选查询接口（`GET /api/cases/contract-review/candidates` 或 dry-run）为每个候选附上 `impactDigest`、`willRename`、`newFolderName`（复用 `previewCaseDismissalImpact(candidate.caseId)`）；`ContractReviewCleanupCard` 确认前明确列出是否会去标改名，提交时携带已确认的 `confirmations: [{ caseId, impactDigest, confirmed: true }]`；服务端不再对未列在 `confirmations` 中的新增候选静默放行，若候选集或任一摘要已变化一律返回 `409 DISMISS_IMPACT_CHANGED` 整批中止。
    3. `contractReviewCleanup.ts` 保留 `dismissCase` 返回的最终 `rootPath` 与 `originalRootPath`/`folderRename`（向后兼容新增可选字段），`ContractReviewCleanupCard` 完成区逐项展示已移出清单与真实改名明细（`原目录 → 新目录`）。
- **根因**：为了简化前端调用，路由层（`routes/casesAndDashboard.ts:332,606`）为 `directUser` 开了现场重算摘要的后门，且前端未回传预检得到的摘要与候选集合；`contractReviewCleanup.ts` 忽略了 `dismissCase` 返回对象。
- **最小稳妥改法**：
  1. `apps/web/src/components/CaseInfoPanel.tsx:644`：`onDismissCase: (impactDigest: string) => Promise<boolean | void>`，调用 `const ok = await onDismissCase(dismissImpact.digest); if (ok !== false) setDismissOpen(false);`；遇 `409 DISMISS_IMPACT_CHANGED` 在弹窗内提示并重拉 `api.previewDismissImpact(profile.caseId)`。
  2. `apps/web/src/App.tsx:1954-1968`：接收 `impactDigest`，`protectDirtyPreview()` 取消时返回 `false`；调用 `api.dismissCase(caseId, { confirmed: true, impactDigest })`；若 `result.folderRename` 存在则在 `notify` 中附带「目录已去除案件类型标记并重命名为「...」」。
  3. `apps/server/src/contractReviewCleanup.ts` & `packages/shared/src/types.ts`：`listStandaloneContractReviewCases()` 为每项补充 `impactDigest`、`willRename`、`newFolderName`；执行时保留 `const dismissed = await dismissCase(candidate.caseId, 'manual')`，写入 `rootPath: dismissed.rootPath` 与可选 `originalRootPath: candidate.rootPath`、`folderRename: dismissed.folderRename`；`routes/casesAndDashboard.ts:329-338` 对直连 UI 若前端已传 `confirmations` 则严格按该集合核对（候选数/ID/摘要任一不符即 409），仅在真正旧客户端未传 `confirmations` 时保留安全提示或 409 拒绝（建议统一改为强制 `confirmations`，前端已同仓同步升级）。
  4. `apps/web/src/components/ContractReviewCleanupCard.tsx`：预览列表标注「将去标改名为…」，确认文案补充「含案件类型标记（如【法顾】）的目录会去除该标记并重命名」，提交 `confirmations`，结果区展示每条移出记录及真实改名路径。
- **验收标准**：
  - 单案移出弹窗打开后新增待办/材料，点击「确认移出平台」收到 `409 DISMISS_IMPACT_CHANGED`，案件保留且影响清单刷新为最新；重确认后成功移出且 toast 披露真实改名；
  - 合同审查清理检查后新增第 2 个独立合同审查案，直接点「移出 1 个」收到 `409 DISMISS_IMPACT_CHANGED` 整批拒绝（0 案被误移出）；重查确认后仅移出已确认集合，并在结果区正确显示最终 `rootPath` 与 `原目录 → 新目录`；
  - `protectDirtyPreview()` 取消后移出弹窗不静默消失。
- **建议测试**：服务端 `contractReviewCleanup.test.ts` 与 `caseDismissal` 路由测试补「过期 digest 返回 409」「新增候选阻断整批」「返回最终 `rootPath` 与 `folderRename`」；前端单测与隔离 Chrome 复测。
- **影响模块 / 风险**：模块 2（案件管理与移出）与模块 4（合同审查分类清理）；低风险，严格强化二次确认边界，不触碰案卷原件删除逻辑。

---

### R3-03　P1 · 交互缺陷 / 弹窗层叠　非 `useModalDialog` 弹窗与底层 `useModalDialog` 叠层时按 `Escape` 反向关闭底层弹窗，多处高频弹窗缺 `Escape` 与焦点治理（R2-04 残留）

- **严重级别 / 类型**：`P1` · 交互缺陷 / 无障碍与防误关（R2-04 残留扩展）
- **证据**：
  - 源码架构盘点：全仓约 25+ 处弹窗中仅 9 个文件（`SettingsModal`、`FolderPickerDialog`、`SyncManagerModal`、`BulkCaseActionModal`、`SuspectDismissModal`、`StandaloneTodoDocumentModal`、`WechatConversationModal`、`TeamSchedulePage` 3 处、`TodayDashboard` 1 处）接入 `useModalDialog.ts` 的 `modalStack`；其余高频全局/内联弹窗均独立监听或完全未监听：
    - `AgentApprovalCenter.tsx:151-161`：独立 `window.addEventListener('keydown', ...)`，未入 `modalStack`、未检查 `dialog[open]`；
    - `GlobalIntakeModal.tsx:280-292`：独立 `window.addEventListener('keydown', ...)`，未入 `modalStack`、未检查 `event.defaultPrevented` 与 `dialog[open]`；
    - `TeamTodoPanel.tsx:459-460`：完全未监听 `Escape`、无焦点入窗/回焦；
    - `CaseInfoPanel.tsx:815,904,927`：3 个内联弹窗（正式归档核对 `archiveOpen`、移除当事人二次确认 `partyRemovalPrompt`、移出平台二次确认 `dismissOpen`）均**缺少 `role="dialog" aria-modal="true"`、不响应 `Escape`、无焦点管理**；
    - 其他独立弹窗：`LocalScanModal`、`PendingReviewModal`、`CaseOcrModal`、`DeadlineEditorModal`、`ToLogConfirmDialog`、`CaseLogHistory`、`InternalReportView`、`SupplementReviewModal`、`ContractReviewView`（临时项目转正）。
  - 冲突根因与隔离 Chrome 实测（`[R2-04-AND-R3-MODAL-STACK-PROBES]` & `[R3-CASE-INFO-DISMISS-DIGEST-DROPPED]`）：
    1. 在 `TeamSchedulePage` 打开 `actionStandalone`（注册了 `useModalDialog` `window` 监听器）后，经全局事件/顶栏在其上层打开 `AgentApprovalCenter`（`z-50`，独立注册 `window` 监听器），按 `Escape`：由于底层监听器先注册、且 `modalStack` 不知道审批中心在上层，底层监听器抢先执行 `preventDefault()` 并**关闭了底层的 `actionStandalone`，顶层 `AgentApprovalCenter` 依然滞留打开**（实测 `r3ApprovalOverUseModalAfterEsc: { actionModal: 0, approvalModal: 1 }`, **`r3UseModalStoleEscFromApprovalCenter: true`**）；
    2. 在 `TeamSchedulePage` 打开 `TeamTodoPanel` 后按 `Escape` 无任何反应（**`r3TeamTodoPanelRespondsToEsc: false`**）；
    3. 在 `CaseInfoPanel` 打开「确认移出平台」弹窗后按 `Escape` 无任何反应（**`dismissClosedOnEsc: false`**）。
- **现状 vs 期望**：
  - 现状：桌面键盘用户按 `Escape` 预期关闭“眼前最上面的那一层”，却在叠层时把底层弹窗关掉（可能丢弃底层操作上下文），或者在团队任务/案件资料确认窗里完全按不动。
  - 期望：
    1. `useModalDialog` 支持轻量扩展选项（如 `shouldIgnoreEscape?: (event: KeyboardEvent) => boolean` 或 `autoFocus?: boolean`），用于兼容 `AgentApprovalCenter` 内部的 `[role="alertdialog"][aria-label="核对审批对象"]` 优先消费及自定义焦点目标；
    2. 将高频全局叠层与高风险确认弹窗统一纳入 `useModalDialog`：
       - **首批必接（消除跨栈劫持与高频不可 Esc）**：`AgentApprovalCenter`（接管 Escape 栈与回焦，保留 `focusedId` 精准聚焦与内层 `alertdialog` 优先）、`GlobalIntakeModal`（`busy` 时阻断 Esc）、`TeamTodoPanel`（内层子表单 `formAssignee` / 详情抽屉 `selectedTodoId` 逐层关闭）、`CaseInfoPanel` 的 3 个内联弹窗（同时补全 `role="dialog" aria-modal="true"` 与 `aria-label`）；
       - **同批顺手补齐高频只读/编辑弹窗**：`InternalReportView`、`SupplementReviewModal`、`ContractReviewView` 临时项目转正弹窗、`DeadlineEditorModal`、`CaseLogHistory`、`CaseOcrModal`、`LocalScanModal`、`PendingReviewModal`、`ToLogConfirmDialog`（按 `busy` 保护写入态）。
    3. 无论何种叠层组合，按一次 `Escape` 永远只关闭最顶层弹窗，绝不穿透关闭底层弹窗，也绝不抢占原生 `<dialog open>`（`leaveGuard`）。
- **根因**：`modalStack` 只覆盖了一小部分组件，未覆盖 `App.tsx` 级全局浮层（`AgentApprovalCenter`、`GlobalIntakeModal`、`TeamTodoPanel`），而浏览器 `window` 冒泡监听器按注册顺序触发，导致先开的底层弹窗抢在后开的顶层弹窗之前消费 `Escape`。
- **最小稳妥改法**：
  1. 在 `apps/web/src/useModalDialog.ts` 增加可选配置 `shouldIgnoreEscape?: (event: KeyboardEvent) => boolean` 与 `skipAutoFocus?: boolean`（默认 `false`，不破坏现有 9 个调用方）。
  2. 将 `AgentApprovalCenter.tsx`、`GlobalIntakeModal.tsx`、`TeamTodoPanel.tsx`（含其内层新增任务表单/详情抽屉分层 `useModalDialog`）、`CaseInfoPanel.tsx` 3 个内联弹窗迁入 `useModalDialog`，删除组件内手写 `window.addEventListener('keydown', ...)` 的重复 Escape 逻辑，并为 `CaseInfoPanel` 3 个弹窗补上 `role="dialog" aria-modal="true" aria-label="..." tabIndex={-1}`。
  3. 同步为 `InternalReportView`、`SupplementReviewModal`、`ContractReviewView`（转正弹窗）、`DeadlineEditorModal`、`CaseOcrModal`、`LocalScanModal`、`PendingReviewModal`、`CaseLogHistory`、`ToLogConfirmDialog` 接入 `useModalDialog`（写入中传 `{ busy }`）。
- **验收标准**：
  - `actionStandalone`（或 `SettingsModal`）打开期间，经点击或 `litigation:open-approvals` 叠开 `AgentApprovalCenter`：按 1 次 `Escape` 仅关闭 `AgentApprovalCenter`，底层弹窗保持打开；再按 1 次 `Escape` 关闭底层弹窗；
  - `AgentApprovalCenter` 内打开 `ApprovalTargetReview` 核对框时，按 `Escape` 仍先取消核对框而不关整个审批中心；
  - `GlobalIntakeModal` 上层叠开 `AgentApprovalCenter` 或原生 `dialog[open]` 时逐层关闭不串层；
  - `TeamTodoPanel` 内开「新增任务」表单时按 1 次 `Escape` 仅关表单、第 2 次关 `TeamTodoPanel`；
  - `CaseInfoPanel` 3 个内联弹窗均具备 `role="dialog" aria-modal="true"`，非 busy 态按 `Escape` 可关闭并回焦。
- **建议测试**：`useModalDialog` 叠层单测 + 隔离 Chrome 验证上述叠层组合与 `TeamTodoPanel`/`CaseInfoPanel` 键盘关闭。
- **影响模块 / 风险**：Layer 0（全局弹窗基础设施）及模块 1/2/3/4 前端组件；中低风险，注意 `TeamTodoPanel` / `GlobalIntakeModal` / `CaseInfoPanel` 正在提交时必须传 `{ busy }` 防止中断写入。

---

### R3-04　P2 · 数据一致性 / 预览交互　`POST /api/cases/:caseId/upload` 失败 `.doc` 仍落库假页数 `pageCount=1`，且右栏预览未对失败 Word 禁用编辑入口（R2-06 残留）

- **严重级别 / 类型**：`P2` · 数据一致性 / 交互 bug（R2-06 残留）
- **证据**：
  1. **上传入口失败仍写 `pageCount: 1`**：
     - 源码：`apps/server/src/routes/intake.ts:349` 构造 `initialDoc` 时硬编码 `pageCount: 1`；解析抛错进入 `catch`（`403-411`）时执行 `upsertDocument({ ...initialDoc, parseStatus: 'failed', parseError: errMsg, needsReview: true, updatedAt })`，**未把 `pageCount` 置为 `0`**，与 `wordEditor.ts:71,97` 在 R2-06 修好的 `pageCount: 0` 语义矛盾。
     - 隔离 API 实测（`[R2-06-API-AND-R3-UPLOAD-PROBE]`）：同一份损坏 `.doc` 走 `POST /api/cases/:caseId/register-file` 得 `registeredPageCount: 0`，走 `POST /api/cases/:caseId/upload` 得 `uploadedParseStatus: "failed"` 但 **`uploadedPageCount: 1`**（`r3UploadFailedStillPageCount1Bug: true`）。
  2. **失败 Word 在右栏预览仍开放编辑入口**：
     - 源码：`apps/web/src/components/PreviewPane.tsx:543-544,589-600` 仅以 `isDocx`（`.doc`/`.docx`）判断，未排除 `doc.parseStatus === 'failed'`，导致损坏/转换失败的 `.doc` 在右栏预览顶部仍保留可点击的「编辑 Word」按钮以及「打开方式」下拉框中的「轻量 Word 格式微调」「正文级编辑」选项；用户误点后会直接打 `/docx-preview` 或 `/word-content` 触发 422/500 报错，冲掉原本引导「重新解析」或「用 WPS / Word 另存为 .docx」的恢复路径。
     - 隔离 Chrome 实测（`[R2-06-CHROME-VERIFY]`）：打开失败 `.doc` 时 `r3EditWordStillEnabledOnFailedDoc: true`。
- **现状 vs 期望**：
  - 现状：两条入卷通道（登记 vs 上传）对失败文档的 `pageCount` 语义分裂；预览区一边提示“旧版 Word 转换失败，请重试或另存为 .docx”，顶部一边亮着「编辑 Word」。
  - 期望：
    1. `routes/intake.ts:349,404` 上传初始化与 `catch` 失败落库均将 `pageCount` 设为 `0`（仅解析成功时写入 `parsed.pageCount`），与 `wordEditor.ts` 一致；
    2. `PreviewPane.tsx` 当 `isDocx && doc.parseStatus === 'failed'` 时禁用「编辑 Word」按钮（加 `title="文档解析失败，请先重新解析或用本地 WPS / Word 打开"`）并在「打开方式」下拉中禁用「轻量 Word 格式微调」「正文级编辑」，同时保留「用 WPS / Word 打开」「在文件夹中打开」与「重新解析」。
- **根因**：R2-06 仅修改了 `wordEditor.ts` 的登记路径和 `PreviewPane.tsx` 的预览正文区，漏改 `routes/intake.ts` 的上传路径与 `PreviewPane.tsx` 头部操作栏。
- **最小稳妥改法**：
  1. `apps/server/src/routes/intake.ts:349` 改为 `pageCount: 0`，第 `404-411` 行 `catch` 显式写 `pageCount: 0`。
  2. `apps/web/src/components/PreviewPane.tsx` 定义 `const wordEditBlocked = isDocx && doc.parseStatus === 'failed';`，对「编辑 Word」按钮与 `<option value="office">` / `<option value="editor">` 设置 `disabled={wordEditBlocked}`，并在 `handleViewModeChange` / `handleOpenAction` 中遇到 `wordEditBlocked` 时给出明确提示并停留在 `native` 视图（不发起 `/docx-preview` 或 `/word-content`）。
- **验收标准**：
  - 通过 `POST /api/cases/:caseId/upload` 上传损坏 `.doc`，返回及 `GET /api/cases/:caseId/documents` 均显示 `parseStatus: 'failed'`、`pageCount: 0`；
  - 右栏打开失败 `.doc` 时，「编辑 Word」与下拉中在线编辑项为禁用态，「用 WPS / Word 打开」「在文件夹中打开」「重新解析」可用；点「重新解析」成功后编辑入口自动恢复可用；全程严禁触发 OCR 或视觉模型。
- **建议测试**：`apps/server/src/tests/legacyWordConversion.test.ts` 补 `POST /api/cases/:caseId/upload` 损坏 `.doc` `pageCount === 0` 断言；前端单测覆盖 `PreviewPane` 失败态按钮禁用与恢复。
- **影响模块 / 风险**：Layer 0（文档上传与右栏预览）；极低风险，不触碰 OCR 与 SuperDoc 遥测配置。

---

### R3-05　P2 · 错误反馈 bug　收件箱单删补拉快照遇到 503 时，真实依赖不可用提示被“可能已不在暂存区”误导文案覆盖（R2-10 残留）

- **严重级别 / 类型**：`P2` · 错误反馈覆盖 bug（R2-10 残留）
- **证据**：
  - 源码：`apps/web/src/components/GlobalIntakeModal.tsx:265-279` 与 `1125-1141`：
    - `ensureStagedSnapshot()` 捕获到 `503 INTAKE_DEPENDENCY_UNAVAILABLE` 后调用 `onNotify('读取暂存清单失败：暂时无法核实暂存材料关联的待办与归档操作，请稍后重试')` 并返回 `null`；
    - 第 `1140` 行紧接着执行 `.then(openConfirm)`，`openConfirm(null)` 检查 `if (!governance)` 为真，**立即再次调用 `onNotify('暂存清单已更新，该材料可能已不在暂存区，请核对列表后重试')`**，把真正的 503 依赖故障提示瞬间顶掉！
  - 隔离 Chrome 实测（`[R2-10-AND-R3-ENSURE-SNAPSHOT-TOAST-PROBE]`）：模拟首次 `GET /api/intake/staged` 缺 `snapshot`、单删补拉返回 `503 INTAKE_DEPENDENCY_UNAVAILABLE`，实测最终可见 toast 为 `"暂存清单已更新，该材料可能已不在暂存区，请核对列表后重试"`（**`r3Real503ToastOverwrittenByNotFoundMsg: true`**）。
- **现状 vs 期望**：
  - 现状：服务端明明因为 fail-closed 503 拒绝读取依赖，界面却告诉律师“该材料可能已不在暂存区”，误导用户以为材料已被删除或转移。
  - 期望：区分「读取快照失败（网络/503）」与「读取快照成功但该条目已不在最新快照中」两种结果：前者保留 `读取暂存清单失败：...` 真实报错并不再触发第二条 toast；后者才提示“暂存清单已更新，该材料可能已不在暂存区”。
- **根因**：`ensureStagedSnapshot()` 用 `null` 混同表达“请求失败”与“响应缺少 snapshot”，调用方 `openConfirm` 无法分辨失败原因。
- **最小稳妥改法**：
  - 将 `ensureStagedSnapshot()` 返回值改为判别联合 `{ ok: true; snapshot: IntakeStagingSnapshot | null } | { ok: false }`（或在 `ensureStagedSnapshot` 失败时直接抛出并在调用方 `catch` 静默返回，因为 `onNotify` 已提示真实错误）；仅在 `res.ok && res.snapshot` 但查不到该 `intakeId` 时才提示“暂存清单已更新，该材料可能已不在暂存区”。
- **验收标准**：
  - 缺快照点击单条移除遇 `503 INTAKE_DEPENDENCY_UNAVAILABLE` 时，界面仅展示真实 503 失败提示，绝不出现“可能已不在暂存区”；
  - 缺快照点击单条移除若服务端返回 `200` 且该条确实已消失，则展示“暂存清单已更新，该材料可能已不在暂存区”；
  - 缺快照点击单条移除若服务端返回 `200` 且该条仍在，则正常展开二次确认条（不跳过二次确认）。
- **建议测试**：在 `apps/web/src/` 补 `GlobalIntakeModal` 快照补拉 503 vs 200-missing 行为单测 + 隔离 Chrome 复测。
- **影响模块 / 风险**：模块 1（收件箱与归档）；极低风险，局部 15 行改动。

---

### R3-06　P2 · 状态同步遗漏　设置页「跨机同步 → 重建本机索引」完成后未刷新工作台案件列表

- **严重级别 / 类型**：`P2` · 状态同步遗漏（与 R1-07 / R2-09 同类）
- **证据**：
  - 源码：`apps/web/src/components/SettingsModal.tsx:502-514` 中，同在设置弹窗内的 4 张会修改案件登记表的卡片里：
    - `CaseDismissalPanel`（503 行）传了 `onCasesChanged={onCasesChanged}`；
    - `AutoReconcileCard`（511 行）传了 `onCasesChanged={onCasesChanged}`；
    - `ContractReviewCleanupCard`（514 行，R2-09 补齐）传了 `onCasesChanged={onCasesChanged}`；
    - 唯独 **`CrossMachineSyncCard`（513 行）未传 `onCasesChanged`**！
  - `apps/web/src/components/CrossMachineSyncCard.tsx:37-55`：`runRebuild(false)` 调用 `api.rebuildCaseMetadata({ dryRun: false })` 在本机数据库新建、绑定、重定位案件（`result.created > 0 || result.bound > 0 || result.pathUpdated > 0`），仅 `onNotify` 提示结果，关闭设置后工作台首页案件列表不会刷新，新导入/重定位的案件看不见，直到用户手动 F5 或刷新。
- **现状 vs 期望**：
  - 现状：跨机同步重建本机索引成功后关闭设置页，工作台案件列表仍停留在重建前的旧快照。
  - 期望：`SettingsModal` 将 `onCasesChanged={onCasesChanged}` 传给 `CrossMachineSyncCard`；`runRebuild(false)` 在 `result.created + result.bound + result.pathUpdated > 0` 时调用 `await onCasesChanged?.()`，若刷新失败则在 toast 中如实提示（与 `CaseDismissalPanel` / `ContractReviewCleanupCard` 一致）。
- **根因**：R1-07 和 R2-09 逐项补接了其他 3 张卡片，遗漏了同一分组中的 `CrossMachineSyncCard`。
- **最小稳妥改法**：
  1. `apps/web/src/components/CrossMachineSyncCard.tsx` 新增可选 `onCasesChanged?: () => unknown | Promise<unknown>`；`runRebuild(false)` 存在新增/绑定/重定位时 `try { await onCasesChanged?.(); } catch ...` 并相应拼装 `onNotify`。
  2. `apps/web/src/components/SettingsModal.tsx:513` 补传 `onCasesChanged={onCasesChanged}`。
- **验收标准**：
  - 设置 → 本机环境 → 跨机同步执行「重建本机索引」并新建/重定位至少 1 个案件后，关闭设置页工作台首页立即显示更新后的案件列表；
  - `dryRun: true`（仅检查）不触发不必要的列表刷新。
- **建议测试**：`apps/web/src/` 单测断言 `SettingsModal` 向 `CrossMachineSyncCard` 传递 `onCasesChanged` 且仅在非 dryRun 有变更时触发刷新。
- **影响模块 / 风险**：模块 2（跨机元数据重建与设置）；极低风险。

---

### R3-07　P2 · 信息缺失 / 可核验性缺陷　合同审查「内部审查报告全文」丢弃 `sha256`，界面始终显示「底稿 SHA-256 未提供」

- **严重级别 / 类型**：`P2` · 信息缺失 / 可核验性缺陷
- **证据**：
  - 源码：`apps/web/src/components/ContractReviewView.tsx:536-546`：
    ```ts
    const result = await api.getReportData(id);
    setFullReportData(result.data);
    ```
    `api.getReportData(id)`（`apps/web/src/api/contractReview.ts`）明明已经从后端返回 `{ data, sha256 }`，但 `openFullReport` 丢弃了 `result.sha256`！
  - `apps/web/src/components/ContractReviewView.tsx:1012-1014`：渲染 `<InternalReportView review={selected} data={fullReportData} onClose={() => setFullReportData(null)} />` 未传 `reportSha256`。
  - `apps/web/src/components/InternalReportView.tsx:8,98`：显式定义了 `reportSha256?: string`，并在报告头核验栏渲染 `底稿 SHA-256　{reportSha256 || '未提供'}` —— 导致律师打开任何一份内部审查报告全文时，此处**100% 显示「底稿 SHA-256 未提供」**，无法与归档底稿或复核日志中的哈希核对。
- **现状 vs 期望**：
  - 现状：后端计算并返回了底稿 SHA-256，弹窗组件也留好了展示位，唯独父组件中间丢弃了字段。
  - 期望：`ContractReviewView` 保存 `{ data: result.data, sha256: result.sha256 }`（切换审查记录或关闭时同步清空），并将 `reportSha256={fullReport.sha256}` 透传给 `<InternalReportView />`。
- **根因**：`fullReportData` 状态最初仅存 `Record<string, unknown>`，接入 `InternalReportView` 时漏存 `result.sha256`。
- **最小稳妥改法**：
  - 将 `ContractReviewView.tsx` 中的 `fullReportData` 改为 `fullReport: { data: Record<string, unknown>; sha256?: string } | null`，打开时存 `{ data: result.data, sha256: result.sha256 }`，渲染时传 `data={fullReport.data} reportSha256={fullReport.sha256}`。
- **验收标准**：
  - 点击「查看内部审查报告全文」后，报告头展示后端返回的真实 64 位 SHA-256 哈希，不再显示「未提供」；切换审查记录或重审确认后旧报告状态正确清空。
- **建议测试**：`apps/web/src/` 单测断言 `ContractReviewView` 将 `api.getReportData().sha256` 透传至 `InternalReportView`。
- **影响模块 / 风险**：模块 4（合同审查）；极低风险，10 行内改动。

---

### R3-08　不协调 · 事实错误文案　批量移出与疑似误扫完成页将去除「案件类型标记」误写成「去除『结案』标记」

- **严重级别 / 类型**：`不协调` · 事实错误文案（R2-09 遗留/沿用旧误写）
- **证据**：
  - 源码：`packages/shared/src/caseFolderTag.ts:3,165` 定义的 `stripCaseFolderTags` 仅去除 5 个规范**案件类型标记**（`【民事】`、`【刑事】`、`【法顾】`、`【专项】`、`【破产】`），从不涉及「结案」标记；
  - 但 `apps/web/src/components/BulkCaseActionModal.tsx:157` 与 `apps/web/src/components/SuspectDismissModal.tsx:234` 均硬编码：
    ```tsx
    目录已去除「结案」标记并重命名：{originalRoot} → {item.rootPath}
    ```
  - 隔离 Chrome 实测（`[R2-09-AND-R3-RENAME-WORDING-PROBE]`）：对名为 `【民事】嵌套误扫子目录` 执行疑似误扫移出后，磁盘目录由 `【民事】嵌套误扫子目录` 改为 `嵌套误扫子目录`，完成页却赫然显示 **`目录已去除「结案」标记并重命名：...【民事】嵌套误扫子目录 → ...嵌套误扫子目录`**（`suspectDoneWronglySaysJieAn: true`），容易让律师误以为系统误改了案件的结案归档状态。
- **现状 vs 期望**：
  - 现状：移除的是 `【民事】`/`【刑事】`/`【法顾】`/`【专项】`/`【破产】` 类型前缀，界面却宣称去除了「结案」标记。
  - 期望：两处统一改为准确表述：`目录已去除案件类型标记并重命名：{originalRoot} → {item.rootPath}`（与 `ContractReviewCleanupCard` 及 `App.tsx` 单案移出提示保持同一术语口径）。
- **根因**：`SuspectDismissModal` 在 R2-09 复用 `BulkCaseActionModal` 的展示片段时，把历史写错的「结案」字样原样复制了过来。
- **最小稳妥改法**：将 `BulkCaseActionModal.tsx:157` 与 `SuspectDismissModal.tsx:234` 的文案修改为 `目录已去除案件类型标记并重命名：{originalRoot} → {item.rootPath}`。
- **验收标准**：
  - 批量移出与疑似误扫移出带 `【民事】`/`【法顾】` 等类型标的目录后，完成页显示「目录已去除案件类型标记并重命名：旧路径 → 新路径」，不再出现「去除『结案』标记」。
- **建议测试**：前端文案回归单测 + 隔离 Chrome 核对。
- **影响模块 / 风险**：模块 2（案件批量移出与疑似误扫核查）；零风险纯文案修正。

---

## D. 分组实施工作包（WP1～WP5）

### D1. 工作包清单与依赖顺序

| 工作包 | 目标与包含问题 | 涉及文件 | 归属模块 | 接口 / 数据变化 | 依赖顺序 | 定向测试与验收 |
|---|---|---|---|---|---|---|
| **WP1** | **未署名交接防覆盖目标律师既有草稿 + 清幽灵草稿 + 边缘态保稿**<br>包含：`R3-01`（P1） | `apps/web/src/components/DailyCaseLog.tsx`<br>`apps/web/src/workAuthorSwitch.ts`<br>新增/扩展 `apps/web/src/round3Fixes.test.ts` | 模块 3（每日日志与草稿） | 无服务端接口与表结构变化 | 独立，**最优先实施** | `pnpm --filter @litigation/web test` + 隔离 Chrome 验证：目标律师已有草稿 3 秒后不被覆写、冲突三选一生效、`local:default` 零幽灵草稿、甲→乙零串稿 |
| **WP2** | **移出平台确认摘要/范围闭环 + 合同审查清理改名披露 + 去标文案纠偏**<br>包含：`R3-02`（P1）、`R3-08`（不协调） | `packages/shared/src/types.ts`<br>`apps/server/src/contractReviewCleanup.ts`<br>`apps/server/src/routes/casesAndDashboard.ts`<br>`apps/web/src/components/CaseInfoPanel.tsx`<br>`apps/web/src/App.tsx`<br>`apps/web/src/components/ContractReviewCleanupCard.tsx`<br>`apps/web/src/components/BulkCaseActionModal.tsx`<br>`apps/web/src/components/SuspectDismissModal.tsx`<br>`apps/server/src/tests/contractReviewCleanup.test.ts` | 模块 2 / 模块 4 | `ContractReviewCandidate` 可选追加 `impactDigest`/`willRename`/`newFolderName`；`ContractReviewCleanupResult.dismissed[]` 保留真实 `rootPath` 并可选追加 `originalRootPath`/`folderRename`（向后兼容） | 在 **WP3** 修改 `CaseInfoPanel.tsx` 之前完成，避免同文件冲突 | `pnpm --filter @litigation/server test` + `pnpm --filter @litigation/web test` + 隔离 Chrome 验证：单案移出摘要变化返回 `409`、合同清理新增候选返回 `409`、结果区展示真实改名、无「去除『结案』标记」 |
| **WP3** | **高频全局与内联弹窗统一接入 `useModalDialog`，消除跨栈 Escape 劫持**<br>包含：`R3-03`（P1） | `apps/web/src/useModalDialog.ts`<br>`apps/web/src/components/AgentApprovalCenter.tsx`<br>`apps/web/src/components/GlobalIntakeModal.tsx`<br>`apps/web/src/components/TeamTodoPanel.tsx`<br>`apps/web/src/components/CaseInfoPanel.tsx`<br>以及 `InternalReportView.tsx`、`SupplementReviewModal.tsx`、`ContractReviewView.tsx`、`DeadlineEditorModal.tsx`、`CaseOcrModal.tsx`、`LocalScanModal.tsx`、`PendingReviewModal.tsx`、`CaseLogHistory.tsx`、`ToLogConfirmDialog.tsx` | Layer 0 + 模块 1/2/3/4 前端 | 无 | 在 **WP2**（`CaseInfoPanel.tsx`）之后、**WP4**（`GlobalIntakeModal.tsx`）之前执行 | `pnpm --filter @litigation/web test` + 隔离 Chrome 验证：`actionStandalone`/`SettingsModal` 叠开 `AgentApprovalCenter` 按 Esc 仅关顶层；`TeamTodoPanel` 表单/主窗逐层 Esc；`CaseInfoPanel` 3 弹窗具备 `role="dialog"` 且可 Esc 关闭 |
| **WP4** | **上传失败 `.doc` 统一 `pageCount: 0` + 失败文档预览禁用编辑 + 收件箱补拉 503 保真**<br>包含：`R3-04`（P2）、`R3-05`（P2） | `apps/server/src/routes/intake.ts`<br>`apps/web/src/components/PreviewPane.tsx`<br>`apps/web/src/components/GlobalIntakeModal.tsx`<br>`apps/server/src/tests/legacyWordConversion.test.ts` | Layer 0 / 模块 1 | 无（仅修复 `upload` 失败写入 `pageCount: 0`） | 在 **WP3** 修改完 `GlobalIntakeModal.tsx` 后执行 | `pnpm --filter @litigation/server test` + `pnpm --filter @litigation/web test` + 隔离 Chrome 验证：上传失败 `.doc` `pageCount=0`、右栏「编辑 Word」禁用、收件箱缺快照遇 503 不覆盖真实错误 toast |
| **WP5** | **跨机重建索引刷新案件列表 + 合同内部报告透传 `reportSha256`**<br>包含：`R3-06`（P2）、`R3-07`（P2） | `apps/web/src/components/SettingsModal.tsx`<br>`apps/web/src/components/CrossMachineSyncCard.tsx`<br>`apps/web/src/components/ContractReviewView.tsx` | 模块 2 / 模块 4 | 无 | 在 **WP3** 修改完 `ContractReviewView.tsx` 后执行；最后做全量构建、隔离 `test:all` 与隔离 Chrome 验收 | `pnpm --filter @litigation/web test` + 验证重建索引后首页案件立即刷新、内部审查报告头展示真实 64 位 SHA-256 |

### D2. 需拍板项（无阻塞项，仅 1 处产品交互口径确认）
- **`R3-01` 目标律师已有服务端草稿时的未署名交接冲突策略**：推荐默认按「保留未署名原文在输入框、暂停自动覆写、弹出显式冲突条供三选一（合并 / 以新稿覆盖 / 恢复原稿）」实施，确保 **两份原文均 0 静默丢失**。若业务更偏好“未署名交接遇已有草稿时自动按分隔线拼接两份内容并提示核对”，可在实施 WP1 前调整；未另行指定则按推荐三选一方案落地。

---

## E. 明确不做事项与红线

1. **保持 DSH 引擎现状**：严禁替换或重写 `dsh --profile sdk` 内核、Cordis Patch（必须 `- insert:` 且子进程删除 `DEEPSEEK_BASE_URL`）或隔离目录 `<caseStorageRoot>/.dsh-runtime`；严禁读写用户 `~/.dsh`。
2. **不提前改动 v0.199 尚未落地的会话体系方案**：本轮所有 WP 不涉及多会话架构、线程表结构或聊天内核改造。
3. **严守 8+1 模块边界与 `db.ts` 仅末尾增量**：本轮 5 个 WP **均无需修改 `db.ts` 建表或迁移脚本**；若后续确实需要增表/加列，必须仅末尾增量追加。
4. **所有删除/移出动作必须用户二次确认（double check）**：`R3-02` 必须强化二次确认范围与摘要绑定，严禁回退或放宽单案移出、批量移出、合同清理或收件箱删除的二次确认要求；`R3-05` 仅修错误提示，不得跳过单删二次确认。
5. **桌面端 Only**：仅面向 `1280×768`、`1366×768`、`1440×900` 桌面端验收，不投入手机竖屏响应式适配。
6. **PRO 4000 OCR 协议与串行队列红线**：严禁向 OCR 网关传 `model`/`engine`/`tier`/`ocr_mode`；严禁绕过 `mineruQueue`（同 Key 并发=1、单 PDF ≤20 页 / ≤20MiB）；`R3-04` 涉及的上传失败 `.doc`、右栏预览与「重新解析」**严禁调用任何视觉模型或 OCR**，不恢复 OCR/索引文本预览入口。
7. **SuperDoc 许可与遥测红线**：保持 `telemetry: { enabled: false }`，不恢复 ONLYOFFICE 或默认遥测。
8. **坚果云 8 条防冲突红线**：严禁将 `.litigation-harness.db` / `-wal` / `-shm`、进程锁、`.dsh-runtime` 或个人 API Key 写入坚果云同步目录；团队协同写入须经 `nutstoreGuard.ts`。
9. **金助理冻结红线**：默认保持 `KINGLEX_ENABLED` 关闭（全部 `/api/kinglex/*` 返回 `503`），不擅自开启，不改动历史未决台账。
10. **合同审查分类红线**：合同审查/审核/审阅/修订/修改及协议审查一律归属常年顾问（`retainer`），严禁计入非诉专项（`non_litigation`）。
11. **真实数据与运行环境保护**：测试全程使用隔离临时目录与随机回环端口，严禁触碰 `/Volumes/external 4t/自研harness`、`~/LitigationHarnessData`、真实 `.env` 或外网真实模型/OCR；严禁将密钥/票据/日志提交入库。

---

## F. 未测项与残留风险

### F1. 本轮明确未测项（不得冒充已测）
1. **`test-workbench-ux-remediation.mts` 的 `A1`（600s 真实长任务等待）**：未开启 `UX_A1_REAL_WAIT=1`，结果为 `untested`（其余 25/25 全部 `passed`）。
2. **真实 LibreOffice 复杂旧版 `.doc` 转换与超时强杀**：本轮通过可控 `LIBREOFFICE_BIN` 替身验证了失败脱敏、`pageCount` 分裂、预览重试恢复为 2 节 DOCX，未调用本机真实 `soffice` 转换复杂真实排版 `.doc`。
3. **SuperDoc 画布真实富文本编辑与保存回读**：仅实测 `docx-preview` 原件预览、纯文本编辑保存与失败态编辑按钮状态，未在 Chrome 内执行 SuperDoc 富文本画布修改与版本回读。
4. **合同审查完整端到端任务运行**：本轮通过源码核对确认了 `R3-07`（`reportSha256` 丢弃）及 Chrome 实测了 `/?view=contract` 3 档宽度布局，未运行真实合同审查流水线生成红线/清洁版并转正至 `retainer` 容器。
5. **收件箱仅剩 `commitSummary`（0 暂存）态的 Chrome 端到端点击**：`R2-10` 空暂存禁用清空按钮已通过源码（`GlobalIntakeModal.tsx:1180`）与 `round2Fixes.test.ts` 核验；本轮自编脚本的该子步因未先勾选单条归档复选框而未进入 `commitSummary` 页面，已如实记录，建议实施方在 WP4 验收时顺手补测该 Chrome 路径。
6. **云端协作 `remote` 真实后端联调与真实双标签页并发**：`R2-11` 跨标签 `StorageEvent` 在单标签页通过合成 `StorageEvent` 实测；未连接真实 `collab-server` 远端与两台真机坚果云冲突同步，亦未调用真实 DeepSeek/Qwen、PRO 4000 OCR、微信 Bot 或金助理托管浏览器。
7. **其他历史专项长跑脚本**：除 `pnpm test:all`（含 server/web/collab/mcp/vendor/module7）、`test-workbench-ux-remediation.mts` 与自编 `verify-round3.mts` 外，`apps/server/scripts/test-*.mts` 中其余专题脚本本轮未逐一执行。

### F2. 残留风险提示
- **WP2 与 WP3 共享文件碰撞风险**：`CaseInfoPanel.tsx` 在 WP2（传 `impactDigest`）与 WP3（3 个内联弹窗接 `useModalDialog` + `role="dialog"`）均有改动；`GlobalIntakeModal.tsx` 在 WP3（接 `useModalDialog`）与 WP4（补拉快照 503 报错保真）均有改动；`ContractReviewView.tsx` 在 WP3（转正弹窗接 `useModalDialog`）与 WP5（透传 `reportSha256`）均有改动。务必严格按 `WP1 → WP2 → WP3 → WP4 → WP5` 顺序逐包提交与验证，切勿并发盲改。
- **存量数据库历史失败记录**：若用户本机旧数据库中已有 v0.198 之前通过 `/upload` 写入的 `parse_status = 'failed', page_count = 1` 记录，WP4 修复 `/upload` 写入新记录为 `0` 后，可在 `db.ts` 读取映射处确认是否对 `parse_status === 'failed'` 统一展示为 `0`（不改表结构），或由用户点击「重新解析」自然刷新。

---

## G. 给实施者（Claude Code / DeepSeek flash）的一页式执行摘要与已覆盖清单

### G1. 一页式执行摘要
1. **推荐执行顺序（零文件冲突）**：
   - **`WP1`（`R3-01`，P1 最高优先级）**：修 `DailyCaseLog.tsx` 未署名就地交接在目标律师已有服务端草稿时的静默覆盖毁稿（冲突态不绑 `usable` 给 `draftRef`、暂停自动保存并提供三选一），且卸载跳过已交接文本、清理 `local:default` 幽灵草稿，并保住读库失败与云端 `remote` 模式下的交接原文。
   - **`WP2`（`R3-02` P1 + `R3-08` 不协调）**：
     - `CaseInfoPanel.tsx` + `App.tsx`：单案移出透传 `dismissImpact.digest`，处理 `409 DISMISS_IMPACT_CHANGED` 刷新重确认，`protectDirtyPreview()` 取消不关窗，toast 披露真实目录改名；
     - `contractReviewCleanup.ts` + `routes/casesAndDashboard.ts` + `ContractReviewCleanupCard.tsx`：候选附带 `impactDigest`/`willRename`/`newFolderName`，提交绑定确认集合（候选或摘要变化整批 409 拒绝），保留 `dismissCase` 返回的真实 `rootPath`/`folderRename` 并在确认与结果页如实披露改名；
     - `BulkCaseActionModal.tsx:157` + `SuspectDismissModal.tsx:234`：将「去除『结案』标记并重命名」修正为「去除案件类型标记并重命名」。
   - **`WP3`（`R3-03` P1）**：扩展 `useModalDialog.ts`（`shouldIgnoreEscape` / `skipAutoFocus`），将 `AgentApprovalCenter`、`GlobalIntakeModal`、`TeamTodoPanel`（分层）、`CaseInfoPanel` 3 个内联弹窗（补 `role="dialog" aria-modal="true"`）及其余高频弹窗统一入栈，彻底消除跨栈 Escape 反向关闭底层弹窗问题。
   - **`WP4`（`R3-04` P2 + `R3-05` P2）**：`routes/intake.ts:349,404` 上传失败落库 `pageCount: 0`；`PreviewPane.tsx` 失败 Word 禁用编辑入口；`GlobalIntakeModal.tsx` 补拉快照遇 503 时保留真实错误提示不被“可能已不在暂存区”覆盖。
   - **`WP5`（`R3-06` P2 + `R3-07` P2）**：`SettingsModal.tsx` 向 `CrossMachineSyncCard` 传入 `onCasesChanged` 并在重建有变更后刷新案件列表；`ContractReviewView.tsx` 透传 `api.getReportData().sha256` 给 `InternalReportView`。
2. **闭环验收与交付纪律（遵循 `AGENTS.md`）**：
   - 每个 WP 完成后运行定向单测；全部完成后执行：
     1. `pnpm build`（exit 0）；
     2. 隔离环境单次 `pnpm test:all`（全部 0 失败 / 0 取消）；
     3. 隔离 Chrome 回归（`apps/server/scripts/test-workbench-ux-remediation.mts` + 覆盖 `R3-01`～`R3-08` 与 `R2-10` commitSummary 的隔离 Chrome 验证，确认 `pageErrors === 0` 与 `1280/1366/1440` 无溢出）；
     4. 新增 `docs/handover/HANDOVER_v0.199.md`，同步更新 `docs/handover/README.md`、`CHANGELOG.md`、`README.md`，本地提交、打 `v0.199` annotated tag、自动推送并按授权重启验证本机 `3090`。

### G2. Round 3 实际已覆盖清单
- **文档与版本改动核对**：`AGENTS.md`、`docs/AI_WORK_DISCIPLINE.md`、`docs/architecture/modules.md`、`docs/handover/README.md`、`docs/handover/HANDOVER_v0.198.md`、`docs/WORKBENCH_AUDIT_RECTIFICATION_ROUND2_SPEC_v0.198.md` 及 `v0.197..v0.198` 全部 4 个代码提交（`6ec9a5b`、`a914fc1`、`0356382`、`cf4cc98`）。
- **自动化基线实测**：隔离 `pnpm test:all`（server 1143 + web 555 + collab 69 + mcp 6 + vendor 143+1 + module7 PASS，exit 0）、隔离 Chrome `test-workbench-ux-remediation.mts`（25 pass / 0 fail / 1 untested `A1`，exit 0）。
- **Round 2 逐项关闭复核**：全部 17 项 `R2-01`～`R2-17` 均完成源码、单测与隔离 API/Chrome 实测复核（12 closed / 5 partial）。
- **Round 3 全量模块与安全巡检**：
  - 收件箱与归档（`routes/intake.ts`、`intakeEngine.ts`、`GlobalIntakeModal.tsx`、`archiveFolderSuggestion.ts`）
  - 每日日志与工作署名（`DailyCaseLog.tsx`、`workAuthor.ts`、`workAuthorSwitch.ts`、`CaseLogPanel.tsx`、`PersonalLogV2Panel.tsx`）
  - 案件管理、移出、扫描与跨机同步（`CaseInfoPanel.tsx`、`App.tsx`、`routes/casesAndDashboard.ts`、`caseDismissalService.ts`、`contractReviewCleanup.ts`、`ContractReviewCleanupCard.tsx`、`BulkCaseActionModal.tsx`、`SuspectDismissModal.tsx`、`CaseDismissalPanel.tsx`、`CrossMachineSyncCard.tsx`、`SettingsModal.tsx`、`AutoReconcileCard.tsx`、`LawyerRosterPanel.tsx`）
  - 预览、解析与编辑器（`PreviewPane.tsx`、`SuperDocEditor.tsx`、`wordEditor.ts`、`documentAccess.ts`、`db.ts`、`mineruClient.ts`）
  - 排期、待办与团队协同（`TeamSchedulePage.tsx`、`TodayDashboard.tsx`、`TeamTodoPanel.tsx`、`StandaloneTodoActions.tsx`、`StandaloneTodoDocumentModal.tsx`、`TeamCollabSettings.tsx`、`nutstoreGuard.ts`）
  - 对话线程、任务中心与审批（`ChatThreadBar.tsx`、`TaskCenter.tsx`、`TaskStatusMenu.tsx`、`taskStore.ts`、`taskDisplay.ts`、`AgentApprovalCenter.tsx`、`dshBridge.ts`）
  - 合同审查（`ContractReviewView.tsx`、`InternalReportView.tsx`、`SupplementReviewModal.tsx`）
  - 全局弹窗栈与 `Escape`/焦点审计、全局删除二次确认核查、全局 UTC 日期截断核查、桌面 `1280×768` / `1366×768` / `1440×900` × 7 主视图零溢出实测。
