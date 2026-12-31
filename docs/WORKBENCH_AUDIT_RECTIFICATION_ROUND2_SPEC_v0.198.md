# 连越律师工作台 Round 2 全量功能审计与整改 Spec（面向 v0.198）

> **审计基准**：仓库 `/Users/jujun/orca/workspaces/定制Harness项目/skipjack`（分支 `jvjungo-beep/codex-retry-after-network`，`HEAD fa6a785` = `v0.197`，工作区无源码改动）  
> **审计角色**：独立功能审计与 Spec 编写者（Antigravity / Gemini Neon XHigh，只读审计 + 隔离验证）  
> **审计范围**：逐项复核 Round 1 全部 24 项（`R1-01`～`R1-24`）关闭状态，并面向 `v0.197` 全量前后端功能、核心路由、边界状态与桌面三档宽度（`1280×768` / `1366×768` / `1440×900`）进行二次走查与隔离实测。  
> **安全与隔离声明**：全程未修改仓库已跟踪源码、未提交/推送、未触碰运行中的 `127.0.0.1:3090`、未读取 `.env`/密钥/启动票据/真实案卷/主数据库/坚果云/微信/金助理，未发起任何真实外部模型或 OCR 请求。

---

## A. 审计范围、环境与实测结果

### A1. 隔离运行环境与外部依赖说明
- **临时工作目录**：`/tmp/r2v198-audit/`（权限 `0700`），全部测试日志、隔离数据根、临时 Chrome Profile 与自编审计脚本均落于此目录。
- **隔离环境变量**：
  - `CASE_STORAGE_ROOT` / `EXPECTED_CASE_ROOT` 指向临时空目录；
  - `HOME`、`WECHAT_CHANNEL_DATA_ROOT`、`TEAM_TODO_DATA_ROOT`、`TEAM_COLLAB_DATA_ROOT`、`KINGLEX_DATA_ROOT`、`NUTSTORE_DB_PATH` 全部指向临时私有目录；
  - `KINGLEX_ENABLED=0`、`COLLAB_MODE=local`、`DEEPSEEK_API_KEY=""`、`LAW_FIRM_QWEN_API_KEY=""`、`MINERU_API_KEY=""`、`DEEPSEEK_BASE_URL` 删除；
  - 浏览器外网拦截：`page.route('**/*')` 仅放行本地随机回环端口（`port: 0`, `assert.notEqual(port, 3090)`）与 `data:/blob:/about:`，其余外网请求一律 `abort()`；
  - LLM 替身：通过 `__setDshHarnessFactoryForTests` 注入内存替身；旧版 `.doc` 转换通过 `LIBREOFFICE_BIN` 注入可控脚本替身（`/tmp/r2v198-audit/r2-chrome/private/fake-soffice.sh`）。
- **离线运行全量单测所需本机只读依赖**（在替换 `HOME` 时因隔离清除了默认缓存路径而显式传入，均不写入用户目录）：
  - `COREPACK_HOME="/Users/jujun/.cache/node/corepack"`、`COREPACK_ENABLE_NETWORK=0`、`COREPACK_ENABLE_DOWNLOAD_PROMPT=0`（复用本机缓存 `pnpm@12.23.0`，避免 Corepack 联网下载提示）；
  - `PYTHONUSERBASE="/Users/jujun/Library/Python/3.9"` 与 `PYTHONPATH="/Users/jujun/Library/Python/3.9/lib/python/site-packages"`（`apps/server/src/retainerService.ts:75-87` 的 `sanitizedPythonEnv()` 仅白名单透传 `PYTHONUSERBASE` 而不透传 `PYTHONPATH`，故隔离 `HOME` 时需传入 `PYTHONUSERBASE` 才能加载 `python-docx`）；
  - `ARTIFACT_TOOL_NODE_MODULES="/Users/jujun/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules"`（`test:vendor` 所需）；
  - `LOCAL_SKILL_DIRS="$D/home/.agents/skills"`（空临时目录，满足 `wechatAgentRuntime.test.ts` 对路径含 `.agents/skills` 的正则断言）。

### A2. 实际执行命令与结果汇总

| 序号 | 执行项目 | 命令摘要 | Exit Code | 实测结果（通过 / 失败 / 取消 / 跳过） | 日志 / 产物路径 |
|---|---|---|---|---|---|
| 1 | 全量构建 | `pnpm build`（禁用 Corepack 联网） | `0` | 成功产出 `apps/web/dist/assets/index-DnyI1r6w.js`、`index-CQBTdteq.css` 及 server/shared/collab/mcp 产物 | `/tmp/r2v198-audit/build.log` |
| 2 | 隔离单次全量测试 | 隔离环境单次执行 `pnpm test:all` | `0` | `@litigation/server`: **1141/1141**（0 失败 / 0 取消 / 0 跳过）<br>`@litigation/web`: **552/552**（0 失败 / 0 取消 / 0 跳过）<br>`@litigation/collab-server`: **69/69**（0 失败 / 0 取消 / 0 跳过）<br>`@litigation/legal-mcp`: **6/6**（0 失败 / 0 取消 / 0 跳过）<br>`test:vendor` Python: **143/143 OK**；Node 执行计算: **1/1 pass**<br>`test:module7`: **RESULT: PASS** | `/tmp/r2v198-audit/test-all-final.log`<br>`/tmp/r2v198-audit/test-all-final.exit` |
| 3 | 既有隔离 Chrome 回归 | `EXPECTED_CASE_ROOT=... tsx apps/server/scripts/test-workbench-ux-remediation.mts` | `0` | **25 passed / 0 failed / 1 untested**（仅 `A1` 600s 真实等待因未设 `UX_A1_REAL_WAIT=1` 标为 `untested`） | `/tmp/r2v198-audit/ux-chrome.log` |
| 4 | Round 2 专项 API + 真实 Chrome 审计脚本 | `pnpm --filter @litigation/server exec tsx /tmp/r2v198-audit/verify-round2.mts` | `0` | 覆盖 API 4 组 + Chrome 9 大场景 + 1280/1366/1440 三档宽度布局检查；**pageErrors: 0**；实证关闭 11 项 R1 缺陷并复现 11 组真实 R2 缺陷 | `/tmp/r2v198-audit/verify-round2.log`<br>`/tmp/r2v198-audit/verify-round2-results.json` |

### A3. 桌面三档宽度布局走查实测（Chrome 实测）
在 `/tmp/r2v198-audit/verify-round2.mts` 中对首页、超长案名案件三栏工作区（含预览面板）与合同审查页（`/?view=contract`）进行实测：
- `1280×768`：首页 `overflowX=false`、`headerHeight=52px`、顶栏零按钮裁切；案件页 `overflowX=false`、`headerHeight=52px`、`ctxBarHeight=43px`、零裁切；合同审查页 `overflowX=false`。
- `1366×768`：首页与案件页 `overflowX=false`、`headerHeight=52px`、`ctxBarHeight=43px`、零裁切。
- `1440×900`：首页与案件页 `overflowX=false`、`headerHeight=52px`、`ctxBarHeight=43px`、零裁切。
- 全程 `pageerror` 计数为 **0**。

---

## B. Round 1 关闭情况核对表（`R1-01`～`R1-24`）

> 判定汇总（24 项）：**`closed` 11 项**（`R1-04`、`R1-07`、`R1-11`、`R1-14`、`R1-15`、`R1-16`、`R1-17`、`R1-20`、`R1-22`、`R1-23`、`R1-24`）；**`partial` 13 项**（`R1-01`、`R1-02`、`R1-03`、`R1-05`、`R1-06`、`R1-08`、`R1-09`、`R1-10`、`R1-12`、`R1-13`、`R1-18`、`R1-19`、`R1-21`）；**`not fixed` 0 项**；**`regressed` 0 项**（注：Round 1 新增代码引入的交互回归——如 `useModalDialog` 捕获阶段劫持 `Escape` 与 `StandaloneTodoActions` 卸载卡死 `busy`——已分别归入对应 `partial` 项并单列为 `R2-04`、`R2-05`）。

| 编号 | 原级 | 标题 | Round 2 判定 | 源码 / 测试 / 实测证据 | 遗留问题与对应 R2 编号 |
|---|---|---|---|---|---|
| **R1-01** | P0 | 清空收件箱会删除确认后才到达的材料 | **partial** | 服务端核心已关闭：`apps/server/src/intakeEngine.ts:1975-2180`、`routes/intake.ts:873-910`；`intakeClearSnapshot.test.ts` 与 `intakeClearRoute.test.ts` 全通；`verify-round2.mts` `[R1-01-API]` 实测旧式 `DELETE /api/intake?confirmed=true` 返回 `409 INTAKE_SCOPE_REQUIRED`，并发新增第 3 份后旧快照返回 `409 INTAKE_STAGING_CHANGED` 且 3 份全留存。 | 前端 `GlobalIntakeModal.tsx:1150,1188` 在仅剩 `commitSummary`（0 暂存、0 待分析）时点击「清空收件箱」弹出确认条但「确认清空」永久禁用（`[R2-INTAKE-DEAD-CLEAR-CONFIRM]` 实测复现）；`refreshStagedSnapshot()` 吞错导致单条移除卡死无重载；不同删除确认条未互斥。→ **R2-10** |
| **R1-02** | P0 | 移除暂存后，仍待办的原件入口失效 | **partial** | 正常依赖阻断已关闭：`intakeEngine.ts:1940-2175`；`[R1-02-API]` 实测关联未立项待办的单删返回 `409 INTAKE_LINKED_TODO`，清空保留关联件并清除其余 2 件，`/document` 与 `/original` 均保持 `200`。 | `intakeEngine.ts:1945` 调用 `listPendingIntakeCommitOperations()` 静默丢弃 `readStatus === 'partial'` / `unreadableCount > 0`；`[R2-API-CORRUPT-OP-NOT-FAIL-CLOSED]` 实测向 `intake_commit_operations` 写入损坏 JSON 后，`GET /staged` 与 `DELETE /api/intake/:id` 均返回 `200` 并永久删除暂存原件，违背 fail-closed 要求。→ **R2-02** |
| **R1-03** | P0 | 切换或清除署名可直接丢掉仅在内存的文档修改 | **partial** | 设置内切换/清除已受控：`workAuthorSwitch.ts`、`WorkAuthorSettings.tsx`、`leaveGuard.ts`；`round1Fixes.test.ts` 通过；`[R1-03-AND-R2-SETTINGS-ESCAPE]` 实测 MD 脏稿遇草稿 PUT 503 后点设置→清除，弹窗拦截且 `mdStillIntact=true`。 | ① `DailyCaseLog.tsx:124-147,318` 在 `author === null` 时输入原文后点「就地设置」选律师，`registerAuthorChangeFlush` 跳过刷盘，整树因 `key={owner?.id \|\| 'session'}` 重挂至新 `ownerKey` 导致已输入原文瞬间清空（`[R2-CHROME-AUTHOR-NULL-WIPE]` 实测 `valueAfterInlineAuthorSelect=""`）→ **R2-03**；② 每个 `useWorkAuthor()` 重复挂载 `storage` 监听（单次事件触发 7 次 `AUTHOR_CHANGE_PENDING_EVENT`）且 `App.tsx:101` 直读 `localStorage` → **R2-11**；③ 与 `SettingsModal` 捕获阶段 `Escape` 冲突 → **R2-04**。 |
| **R1-04** | P0 | DOCX 从原件切到正文级编辑会清空整个工作台 | **closed** | `PreviewPane.tsx:199-252,616-677` 使用 effect 自建 `renderTarget` 且按分支独立 `key`；`round1Fixes.test.ts` 通过；`[R1-04-CHROME]` 实测双节 DOCX 原件↔正文级编辑往返 3 次 `newPageErrors=[]`，正文完整保留。 | 无。 |
| **R1-05** | P1 | 团队改派、办结后首页继续显示旧负责人和未结任务 | **partial** | 排期页→首页回传与去重已关闭：`TeamSchedulePage.tsx:207,401`、`TodayDashboard.tsx:299-307,514-515`；`[R1-05-16-17-20-CHROME]` 实测排期改派给甲律师后返首页立即显示甲律师，排期页单次刷新仅发 1 次 `GET /api/team-todos`。 | 反向链路未同步：在排期页内点「管理团队任务」打开 `TeamTodoPanel` 增改任务后，`TodayDashboard` 虽重读了 `teamOverview`，但 `TeamSchedulePage.tsx:144` 仅在挂载时消费 `initialTeamOverview`，排期页不立即更新（最多滞后 15s）。→ **R2-12** |
| **R1-06** | P1 | 未立项事项版本冲突后仍用旧日期重复提交，刷新失败后仍可重复办结 | **partial** | 改为按 ID 从最新列表取值，写入成功但刷新失败进入 `refreshBlocked` 冻结态（`[R2-R106-STALE-ERROR-AND-STUCK-BUSY]` `blockedBefore=1`）。 | ① `StandaloneTodoActions.tsx:34` 缺少卸载清理 `onBusyChange(false)`，导致点击「重读清单」或正常办结卸载组件时父级 `busy` 永久卡死为 `true`，`Escape` 失效（`escapeStuckAfterUnmountedActions=true`）；② `retryRefresh` 成功未调用 `onError?.('')`，红字报错滞留（`staleErrorPersisted=true`）；③ `TodayDashboard.tsx:864-872` 在 `!miniStandalone` 分支未渲染 `miniStandaloneError`。→ **R2-05** |
| **R1-07** | P1 | 恢复登记成功后案件卡片仍缺失，点刷新也找不回 | **closed** | `CaseDismissalPanel.tsx:41,85` 与 `SettingsModal.tsx:511` 已接入 `onCasesChanged`，`TodayDashboard.tsx:287-298` 全局刷新已覆盖案件列表；`[R1-07-15-19-AND-R2-UTC-DISMISSAL]` 实测恢复合成丙案后关设置立即出现案件卡片（`r107CaseCRestoredImmediately=true`）。 | 注：同在设置内的 `ContractReviewCleanupCard` 遗漏 `onCasesChanged`，作为 Round 2 同类新问题单列 → **R2-09**。 |
| **R1-08** | P1 | 任务记录加载的第二页在轮询时自动消失 | **partial** | `taskStore.ts:32,76-105` 按已展开页数拉足已读范围；`[R1-08-21-23-CHROME]` 实测 53 条任务首屏 49+1 条→加载更多 53 条→静置 6s 轮询后仍保持 53 条（`r108PreservedAcrossPoll=true`）。 | `taskStore.ts:67,80-104` 轮询刷新分支构建了 `previous` Map 却未使用，丢失了原有 `old.revision > item.revision` 单调递增保护（乱序/旧响应可能回退已更新任务状态）。→ **R2-14** |
| **R1-09** | P1 | 收件箱关窗或追加文件后沿用上次的删除确认 | **partial** | `GlobalIntakeModal.tsx` 已集中 `resetConfirmations()` 并改为稳定 `pendingFileIds` 与 `{ intakeId, version }`，`round1Fixes.test.ts` 通过。 | 触发一个删除确认时未互斥关闭另两个确认态（可同时展开单条移除、清空待分析与清空收件箱确认）；且空队列仅有 `commitSummary` 时可唤出死确认条。→ **R2-10** |
| **R1-10** | P1 | 新对话带入上个话题拖放的外部文件引用 | **partial** | `App.tsx:266-310` 按 `ownerKey + caseId + threadId` 分桶；`[R1-10-AND-R2-XTAB-DUP]` 实测线程 1 拖入后新建线程 2 不可见（`refVisibleInT1=true, refVisibleInT2=false`）。 | `App.tsx:1424-1438` 中 `if (!here()) return;` 写在 `updateExternalRefsForKey(...)` 之前，切离原线程后迟到的 `accepted` 回执（含 `continueFrozenAssistant`）直接提前返回，**永不清掉原线程已发送的外部引用**；另 `handleSelectThread` 失败回滚时清空消息再重拉失败网络而非还原原消息。→ **R2-07** |
| **R1-11** | P1 | 本机日志界面提示默认不对客，普通记录却默认勾入客户版 | **closed** | `CaseLogExportControls.tsx`、`CaseLogPanel.tsx` 按本机/团队/V2 分支说明口径；`round1Fixes.test.ts` 通过；`[R1-11-22-CHROME]` 实测本机模式明确显示「未勾选『不可对客』的日志会默认进入客户版候选」（`r111LocalNoticePresent=true`）。 | 无。 |
| **R1-12** | P2 | 旧 Word 转换失败暴露命令行，再登记返回失败缓存并显示「真实页码 1 / 1」 | **partial** | 服务端错误脱敏、拒绝复用失败缓存、并发去重与页脚「页码未核实（解析失败）」均已落实（`legacyWordConversion.test.ts` + `[R1-12-API]`：两次登记均 `422 LEGACY_WORD_CONVERSION_FAILED`，无 `soffice`/临时路径）。 | ① `[R2-R112-FAILED-DOC-REPARSE-HIDDEN]` Chrome 实测：打开失败 `.doc` 时 `/docx-preview` 返回 422 触发通用 `renderError`（「请改用轻量编辑」），使 `PreviewPane.tsx:660`（`doc.parseStatus === 'failed' && !renderError`）**完全隐藏 `doc.parseError` 与「重新解析」重试按钮**（`hasReparseBtn=0`）；② `wordEditor.ts:69,93` 失败仍将 `pageCount` 存为 `1` 而非 `0`。→ **R2-06** |
| **R1-13** | P2 | DOCX 引用跳转查找不到已渲染的节 | **partial** | `PreviewPane.tsx:257-264` 已统一查询 `section.docx-preview-document, section.docx` 并依赖 `docxRenderVersion` 与 `highlightToken` 重新触发。 | 当 `targetPage > sections.length` 或渲染节数与索引页数不一致时仍静默 `return`，未向用户提示范围限制或结构定位差异，未完全满足 R1-13「无法映射时应说明范围限制」验收项。→ **R2-13** |
| **R1-14** | P2 | 首页已归档日志把 UTC 时分当作本地时间 | **closed** | `DailyCaseLog.tsx` 已改为按 `Asia/Shanghai` 格式化；`[R1-14-CHROME]` 实测 `2026-12-31T20:22:53.628Z` 正确显示为 `04:22 · 已归档`。 | 注：其他三处同类 UTC 字符串截断（已排除目录、排期页、V2 日志）作为 Round 2 同类新问题单列 → **R2-08**。 |
| **R1-15** | P2 | 批量选择说明承诺 Enter 保留勾选，查看案件返回后归零 | **closed** | `App.tsx` + `CaseCardGrid.tsx` 暂存当前会话批量快照，换人/改筛选/退出清空并按可见集合裁剪；`[R1-07-15-19-AND-R2-UTC-DISMISSAL]` 实测 Enter 进入乙案返回工作台后保持勾选（`checkedBefore="true" → checkedAfterReturn="true"`）。 | 无。 |
| **R1-16** | P2 | 团队排期显示「已自动折叠」，实际空列仍显示，开关无效果 | **closed** | `TeamSchedulePage.tsx:359-386,826-841` 按实际隐藏差值控制提示与开关；`[R1-05-16-17-20-CHROME]` 实测 2 人团队不再显示错误折叠提示与无效按钮（`r116Ok=true`）。 | 无。 |
| **R1-17** | P2 | 同一团队任务在首页摘要可定位，在两种日历中却无法打开 | **closed** | `DashboardMiniCalendar.tsx` 与 `TeamSchedulePage.tsx` 已接通团队任务点击回调；`[R1-05-16-17-20-CHROME]` 实测迷你月历中未关联案件的团队任务按钮可用（`r117MiniTeamEnabled=true`）。 | 无。 |
| **R1-18** | P2 | 设置与多处弹窗的 Escape 和焦点行为不一致 | **partial** | 单层设置、同步、疑似核查、批量确认与目录选择已接入 `useModalDialog` 并补全关闭按钮 `aria-label`。 | ① `useModalDialog.ts:43` 使用**捕获阶段**拦截 `Escape` 并 `preventDefault()`/`stopPropagation()`，导致劫持顶层原生 `<dialog>`（`leaveGuard` 离开确认）及冒泡阶段子弹窗（`StandaloneTodoDocumentModal`），实测按 `Escape` 误关底层 `SettingsModal`（`settingsStolenEscapeBug=true`）与 `actionStandalone`（`R2-NESTED-ESCAPE-WRONG-MODAL`）→ **R2-04**；② `AgentApprovalCenter` 打开未移焦点入弹窗且事件打开未记 `triggerRef`（`[R1-18-APPROVAL-FOCUS]` `activeInsideApprovalOnOpen=false`）→ **R2-15**。 |
| **R1-19** | 不协调 | 排除回执声称磁盘文件逐字节未动，实际已写跨机标记 | **partial** | `BulkCaseActionModal.tsx:128-152` 已实测展示「已写入跨机排除标记」及逐项明细（`r119HasMarkerWording=true`）。 | ① `ContractReviewCleanupCard.tsx:36,58` 仍宣称「不会删除、移动或改写任何案卷文件夹与文件」；② `SuspectDismissModal.tsx:215-225` 完成页未列出逐项结果及真实发生的文件夹去标/改名明细。→ **R2-09** |
| **R1-20** | 不协调 | 未来 30 天关键节点栏用「当天没有安排」概括全部日程 | **closed** | `TeamSchedulePage.tsx:785-792` 独立判断 30 天节点源；`[R1-05-16-17-20-CHROME]` 实测显示「未来 30 天内暂无已登记的开庭或保全关键节点」（`r120Ok=true`）。 | 无。 |
| **R1-21** | 不协调 | 审批执行结果和任务错误摘要用极浅小字，白底对比度约 2.63∶1 | **partial** | `AgentApprovalCenter.tsx:321` 与 `TaskCenter.tsx:231` 正文已升至 `text-xs text-slate-600`（实测 `oklch(0.446 0.043 257.281)`，对比度约 7.56∶1）。 | `[R1-08-21-23-CHROME]` 实测 `TaskCenter.tsx:231` 的 `line-clamp-2` 截断长报错（`scrollHeight=60 > clientHeight=40`）但 **`titleAttr=null` 且无展开入口**，无法核对完整原因；`TaskCenter.tsx:232` 元数据行仍为 `10px text-slate-400`（`oklch(0.704 0.04 256.788)`，约 2.63∶1）；历史只读行 `disabled:opacity-80` 作用在整个文本容器上。→ **R2-16** |
| **R1-22** | 不协调 | 本机日志备份预览把可恢复包写成 DOCX 和 JPG | **closed** | `CaseLogExportControls.tsx` 按 `purpose` 分支展示；`[R1-11-22-CHROME]` 实测本机备份计划显示「加密日志备份包（.lhb）」与「计划未提供日期范围」，不再出现 `docx + jpg`。 | 无。 |
| **R1-23** | 不协调 | 任务详情与记录页对同一状态混用内部值和中文，时间格式也不一致 | **closed** | 共用 `apps/web/src/taskDisplay.ts`（`taskStatusLabel`、`formatTaskDateTime`），`TaskCenter.tsx` 与 `TaskStatusMenu.tsx` 口径一致；`round1Fixes.test.ts` 覆盖全部状态与时间格式。 | 注：`TaskStatusMenu.tsx:357` 遇无效 `createdAt` 会显示 `已用 NaN 秒`，归入 **R2-14** 一并加固。 |
| **R1-24** | 不协调 | 首页同日和同一时刻摘要内连续显示两次「未立项」 | **closed** | `TodayDashboard.tsx` 与 `scheduleProjection.ts` 复用去重显示；`[R1-24-CHROME]` 实测 `#same-day` 与 `#time-overlap` 均无「未立项 未立项」（`hasDup=false`）。 | 无。 |

---

## C. Round 2 新问题与遗留问题清单（`R2-01`～`R2-17`）

> 本轮共确认 **17 项**真实可核实、值得整改的问题：**P0 0 项 / P1 7 项 / P2 8 项 / 不协调 2 项**。所有条目均已结合源码与隔离实测核实（不以个人风格偏好或明确不做项凑数）。

---

### R2-01　P1 · 安全 / bug　`POST /api/intake/guidance` 路由层剥离字段范围与版本参数，导致批量指导彻底失效且单条字段锁定形同虚设

- **严重级别 / 类型**：`P1` · 安全 / bug（Round 2 新发现）
- **证据**：
  - 源码：`apps/server/src/routes/intake.ts:749-758` 仅向 `applyIntakeGuidance(...)` 传递 `{ message, history, intakeIds }`，丢弃了请求体中的 `allowedFields`、`lockedFields` 与 `items`（含 `editVersion`）；而前端 `apps/web/src/components/GlobalIntakeModal.tsx:621-634` 与服务端引擎 `apps/server/src/intakeEngine.ts:2485-2509` 均完整发送/校验这些字段。
  - 隔离 API 实测（`/tmp/r2v198-audit/verify-round2.log` `[R2-API-GUIDANCE]`）：
    1. 向 `POST /api/intake/guidance` 发送 2 份材料并携带完整 `allowedFields: ['suggestedBaseName']`、`lockedFields: ['matchedCaseId', 'targetFolderPath', ...]`、`items: [...]`：服务端返回 `200`，`applied: []`，`reply: "旧客户端未提供允许字段范围，已停用批量指导；请升级后仅选择单份材料指导，或在清单中手动调整。"`。
    2. 向 `POST /api/intake/guidance` 发送 1 份材料并锁定 `matchedCaseId` / `targetFolderPath` 且传入过期 `editVersion: "stale-version-xyz"`：AI 替身输出的 `matched_case_id` 与 `target_folder_path` **直接穿透锁定并写回 `bundle.json`**（`s1MatchedCaseIdAfterLockedRenameOnly: "case_8d05fb02"`、`s1TargetFolderAfterLockedRenameOnly: "法院文件"`），且过期 `editVersion` 未被拒绝（`staleEditVersionIgnored: true`）。
- **现状 vs 期望**：
  - 现状：收件箱 AI 指导勾选多份材料时 100% 报错不可用；单份材料在默认勾选「仅允许改文件名（锁定案件/目录/提醒/原文）」时，AI 仍可直接篡改已锁定的案件与归档目录，并发编辑版本保护也完全失效。
  - 期望：路由层按契约校验并透传 `allowedFields`、`lockedFields`、`items`（含每项 `intakeId`/`allowedFields`/`lockedFields`/`editVersion`）；锁定字段 100% 被拒绝改写，过期 `editVersion` 返回冲突拒绝，批量指导在提供有效字段范围时正常按锁定范围生效。
- **根因**：`apps/server/src/routes/intake.ts:749-758` 手工构造对象时遗漏了 v0.18x/v0.19x 新增的 `IntakeGuidanceRequest` 字段，且既有单测直接测了 `applyIntakeGuidance()` 引擎函数而非经过 Fastify 路由 `POST /api/intake/guidance`。
- **最小稳妥改法**：
  1. 在 `apps/server/src/routes/intake.ts:749-758` 中将请求体按 `IntakeGuidanceRequest` 规范化后透传 `allowedFields`、`lockedFields`、`items` 给 `applyIntakeGuidance(...)`（注意：仅当客户端显式传入数组时才透传该键，避免把未传字段的旧客户端误传成空数组 `[]` 而绕过旧客户端检测）。
  2. 同步核验 `apps/server/src/intakeEngine.ts:2485-2509` 对非法类型字段名的过滤（仅接受已知白名单字段），确保客户端传非法值时安全拒绝或忽略。
- **验收标准**：
  - 经 `POST /api/intake/guidance` 发起单条「仅允许改文件名」指导时，即使模型返回了 `matched_case_id`/`target_folder_path`，落盘 `bundle.json` 中这两个字段不变且 `rejected` 记录越界修改；
  - 携带过期 `editVersion` 经路由调用返回明确版本过期拒绝，零修改；
  - 2 份材料携带 `allowedFields: ['suggestedBaseName']` 经路由调用不再误报「旧客户端」，仅改文件名不改案件与目录；
  - 旧客户端（不传 `allowedFields`/`lockedFields`/`items`）发起多份指导仍被拒绝。
- **建议测试**：在 `apps/server/src/tests/` 新增经 `createApp()` + `app.inject({ method: 'POST', url: '/api/intake/guidance' })` 的路由级集成测试（覆盖上述 4 个分支）。
- **影响模块 / 风险**：模块 1（收件箱与归档）；低风险，严格保留旧客户端安全降级逻辑，不放宽任何写盘权限。

---

### R2-02　P1 · 安全 / bug　收件箱依赖检查静默吞掉损坏的归档操作记录，未按 fail-closed 拦截删除（R1-02 遗留）

- **严重级别 / 类型**：`P1` · 安全 / bug（R1-02 遗留）
- **证据**：
  - 源码：`apps/server/src/intakeEngine.ts:977-1029` 的 `listPendingIntakeCommitOperationsWithDiagnostics()` 在遇到损坏/结构异常的 `intake_commit_operations` 记录时，不抛异常而返回 `{ operations, readStatus: 'partial', unreadableCount }`；但 `intakeEngine.ts:1940-1953` 的 `loadIntakeDependencyIndex()` 虽注释写明「关联检查必须失败即拦截：库不可读时不能把『查不清』当成『没有关联』」，实际调用的却是会丢弃 `unreadableCount` 的 `listPendingIntakeCommitOperations()`。
  - 隔离 API 实测（`[R2-API-CORRUPT-OP-NOT-FAIL-CLOSED]`）：向 `intake_commit_operations` 插入 1 条 `record_json = '{BROKEN_JSON'` 后，`GET /api/intake/staged` 返回 `200`，随后 `DELETE /api/intake/:id?confirmed=true` 返回 `200` 并**永久删除该暂存原件**。
- **现状 vs 期望**：
  - 现状：一旦 `intake_commit_operations` 存在任何损坏记录，收件箱无法确定哪些 `intakeId` 仍有待补办/待核实归档操作，却把这些记录静默当成“无关联”放行删除。
  - 期望：`loadIntakeDependencyIndex()` 读取 `listPendingIntakeCommitOperationsWithDiagnostics()`；当 `readStatus !== 'ready'` 或 `unreadableCount > 0` 时，直接抛出 `503 INTAKE_DEPENDENCY_UNAVAILABLE`（fail-closed），阻断单删与清空。
- **根因**：`listPendingIntakeCommitOperations()` 包装层吞掉了诊断状态，`loadIntakeDependencyIndex()` 只 `try/catch` 了抛错场景。
- **最小稳妥改法**：
  1. 在 `apps/server/src/intakeEngine.ts:1940-1955` 将 `listPendingIntakeCommitOperations()` 改为 `const diag = listPendingIntakeCommitOperationsWithDiagnostics();`，若 `diag.readStatus !== 'ready' || diag.unreadableCount > 0`，抛出带 `statusCode: 503`、`code: 'INTAKE_DEPENDENCY_UNAVAILABLE'` 的错误。
  2. 核对 `GET /api/intake/staged` 路由（`apps/server/src/routes/intake.ts`）：确认当 `getIntakeStagingSnapshot()` 抛出 `503 INTAKE_DEPENDENCY_UNAVAILABLE` 时，路由返回 `503` 且 `GlobalIntakeModal` 仍能明确提示“暂无法核实关联待办/归档操作，已暂停删除”而非白屏或误清空列表。
- **验收标准**：
  - `intake_commit_operations` 含损坏 JSON 行时，`DELETE /api/intake/:id?confirmed=true` 与 `DELETE /api/intake?confirmed=true` 均返回 `503 INTAKE_DEPENDENCY_UNAVAILABLE`，磁盘暂存原件零删除；
  - 修复/清理该损坏记录后，正常关联检查与移除立即恢复。
- **建议测试**：在 `apps/server/src/tests/intakeClearSnapshot.test.ts` 与 `intakeClearRoute.test.ts` 补损坏 `intake_commit_operations` 行用例。
- **影响模块 / 风险**：模块 1；低风险，不影响已有正常操作记录读写。

---

### R2-03　P1 · bug / 交互　首页「万能工作入口」未署名状态下就地选择律师会立即清空已输入原文（R1-03 遗留）

- **严重级别 / 类型**：`P1` · bug / 交互（R1-03 遗留）
- **证据**：
  - 源码：
    - `apps/web/src/components/DailyCaseLog.tsx:124-147`（`chooseAuthor` / `createAuthor`）调用 `requestWorkAuthorChange(lawyer)` 后声称「当前原文保持不变，可继续记录」；
    - `apps/web/src/components/DailyCaseLog.tsx:318`：`registerAuthorChangeFlush` 写了 `if (!snapshot.text.trim() || !author?.id) return true;`，当 `author === null` 时**直接跳过刷盘**；
    - `apps/web/src/App.tsx:136-138`：`<Workbench key={owner?.id || 'session'} />` 在署名从 `null` 变为 `lawyer.id` 时整棵树卸载重挂，旧组件草稿留在 `ownerKey='local:default'`，新组件按 `ownerKey='local:<lawyer.id>'` 挂载并初始化为空字符串 `""`。
  - 隔离 Chrome 实测（`[R2-CHROME-AUTHOR-NULL-WIPE]`）：未署名状态下在首页「万能工作入口」输入 `"未署名时输入的工作日志草稿内容_R2验证"` → 点击「就地设置」→ 点击「甲律师」→ 输入框立即变为 `""`（且连带清掉了刚提示的文案）。
- **现状 vs 期望**：
  - 现状：新用户或未设署名用户先写了半段工作日志，看到提示“保存工作日志前请选择署名（可就地选择或新增，无需离开本页）”后点就地设置选完律师，刚刚输入的整段原文瞬间消失，造成直接丢稿。
  - 期望：从「未设置（`author === null`）」就地选择或新建律师署名时，已输入的未提交原文必须无缝保留在新署名的输入框中（同时仍保持：在两个**不同已有署名** A→B 之间切换时，严禁把 A 的草稿带给 B！）。
- **根因**：`Workbench` 按 `owner?.id || 'session'` 全树重挂是 R1-03 防跨署名串稿的隔离机制，但「未署名→首次就地署名」属于同一用户补录身份而非跨人切换，未做未署名原文的受控认领交接，且 `registerAuthorChangeFlush` 在 `!author?.id` 时放行而不保存。
- **最小稳妥改法**：
  1. 在 `DailyCaseLog.tsx` 的 `chooseAuthor` / `createAuthor`（仅限**当前 `!author` 且输入框有未提交正文**时）：在调用 `requestWorkAuthorChange(lawyer)` 前，先执行未署名态受控保存或通过一次性内存交接槽（仅绑定目标 `lawyer.id` 与单次同窗口时间戳，严禁写入 `localStorage` 跨标签或跨任意律师复用，消费后立即清除）移交当前 `text` 与 `recordDate`；
  2. 同步补全 `DailyCaseLog.tsx:318`：当 `!author?.id` 且通过其他入口（如设置页）切换或清除署名、而输入框有未保存内容且 `persistDailyDraft` 失败时，不能静默返回 `true`，需先尝试落盘或阻断并提示；
  3. 明确区分边界：**仅允许 `null → lawyer` 的就地署名认领当前未署名原文**；已有署名 `lawyerA → lawyerB` 或 `lawyerA → null` 仍严格隔离，B 绝不可看到 A 的草稿。
- **验收标准**：
  - Chrome 实测：未署名状态输入多行文字 → 点击「就地设置」选择或新建律师 → 重挂后输入框内原文逐字保留，且可直接点击记录工作日志；
  - 反向隔离测试：甲律师输入草稿 → 切换为乙律师 → 乙律师看不到甲的草稿；再切回甲律师可恢复甲自己的草稿。
- **建议测试**：在 `apps/web/src/round1Fixes.test.ts` 与 Chrome 回归脚本新增「未署名输入→就地选律师保留原文」及「甲→乙严格不串稿」双用例。
- **影响模块 / 风险**：模块 3（工作日志与万能入口）+ Layer 0 身份隔离；风险点为误把跨人草稿带入他人身份，因此交接机制必须严格限定 `previousAuthor === null` 且绑定目标 `lawyerId`、一次性消费。

---

### R2-04　P1 · bug / 交互　`useModalDialog` 在捕获阶段劫持 `Escape`，导致误关底层弹窗而顶层原生 `<dialog>` 或子弹窗滞留（R1-18/R1-03 回归）

- **严重级别 / 类型**：`P1` · bug / 交互（Round 1 `useModalDialog` 引入的回归）
- **证据**：
  - 源码：`apps/web/src/useModalDialog.ts:43` 使用 `window.addEventListener('keydown', onKeyDown, true)`（**捕获阶段**）并调用 `event.preventDefault(); event.stopPropagation();`；而 `apps/web/src/leaveGuard.ts:44-73` 依赖原生顶层 `<dialog>` 的 `cancel` 事件，且 `StandaloneTodoDocumentModal.tsx:33`、`GlobalIntakeModal.tsx:275`、`AgentApprovalCenter.tsx:154`、`WechatConversationModal.tsx:28` 等均使用冒泡阶段监听且未加入 `modalStack`。
  - 隔离 Chrome 双路径实测：
    1. `[R1-03-AND-R2-SETTINGS-ESCAPE]`：打开 `样本.md` 制造未保存脏稿（草稿 PUT 503）→ 打开「设置」→「我的署名」→ 点「清除」弹出原生 `<dialog open>` 离开确认框 → 按 `Escape` 想取消确认框 → **底层「设置」弹窗被直接关掉（`settingsOpen: 1→0`），顶层 `<dialog open>` 仍滞留屏幕（`nativeDialogOpen: 1`）**。
    2. `[R2-NESTED-ESCAPE-WRONG-MODAL]`：在排期页月历点开未立项待办详情弹窗（`actionStandalone`，`useModalDialog`）→ 点「查看原件」叠开 `StandaloneTodoDocumentModal`（`z-[70]`，冒泡阶段 `Escape`）→ 按 `Escape` → **底层 `actionStandalone` 弹窗被关掉（`actionModal: 1→0`），顶层「未立项待办原件」弹窗仍滞留（`docModal: 1`）**。
- **现状 vs 期望**：
  - 现状：任何叠加在 `useModalDialog` 弹窗之上的原生 `<dialog>` 或未接入 `modalStack` 的子弹窗，按 `Escape` 都会先被底层 `useModalDialog` 抢走并吃掉事件，关错层级。
  - 期望：按 `Escape` 永远只关闭当前最顶层可见弹窗/原生 `<dialog>`，绝不穿透误关底层窗口。
- **根因**：`useModalDialog.ts:43` 在捕获阶段先于原生 `<dialog>` 与子组件冒泡监听执行，且未检查 DOM 中是否存在打开的 `dialog[open]` 或更上层 `role="dialog"` / `role="alertdialog"`；同时 `StandaloneTodoDocumentModal` 等子弹窗未纳入统一弹窗栈。
- **最小稳妥改法**：
  1. 在 `apps/web/src/useModalDialog.ts` 中：
     - 当 `document.querySelector('dialog[open]')` 存在时，**直接放行 `Escape`**（不关闭 React 底层弹窗、不调用 `preventDefault()`/`stopPropagation()`），让浏览器原生 `<dialog>` 自行处理 `cancel`；
     - 改为**冒泡阶段**监听（或检查是否存在位于自身容器之外且 DOM 顺序/层级在其后的 `[role="dialog"], [role="alertdialog"]`），仅当自身确为顶层时消费 `Escape`；
     - 当 `options.busy` 为 `true` 时，同样仅在顶层拦截（不吞掉其上层 `<dialog>` 或子弹窗的 `Escape`）。
  2. 将 `StandaloneTodoDocumentModal`（及可安全接入的 `WechatConversationModal`）接入 `useModalDialog` 共享栈，确保从 `TeamSchedulePage` / `TodayDashboard` 打开原件弹窗时自动入栈成为顶层、获得打开聚焦与关闭回焦。
- **验收标准**：
  - Chrome 实测场景 1：设置→我的署名→脏稿触发原生 `<dialog>`→按 `Escape`：仅原生 `<dialog>` 关闭并保留在原页，底层 `SettingsModal` 保持打开；
  - Chrome 实测场景 2：排期页打开未立项详情→打开「未立项待办原件」→按第 1 次 `Escape` 仅关原件弹窗，按第 2 次 `Escape` 才关未立项详情弹窗。
- **建议测试**：在 `apps/web/src/round1Fixes.test.ts` 补 `useModalDialog` + `dialog[open]` 与双层嵌套弹窗单测；在 Chrome 回归脚本补上述两条路径断言。
- **影响模块 / 风险**：Layer 0（全局弹窗基础设施）+ 模块 2/3；中等交互影响面，修改后须回归 `SettingsModal` + `FolderPickerDialog` 双层选择与 `AgentApprovalCenter` 内部 `alertdialog`。

---

### R2-05　P1 · bug / 交互　未立项待办弹窗在刷新/办结卸载子控件后 `busy` 永久卡死致 `Escape` 失效、成功重读后红字报错滞留，且首页兜底分支不显示报错（R1-06 回归/遗留）

- **严重级别 / 类型**：`P1` · bug / 交互（R1-06 回归与遗留）
- **证据**：
  - 源码：
    - `apps/web/src/components/StandaloneTodoActions.tsx:34`：`useEffect(() => { onBusyChange?.(busy); }, [busy, onBusyChange]);` **无卸载清理函数**。当 `run()` 或 `retryRefresh()` 期间 `busy === true`，父级刷新列表使该条待办完成/消失并卸载 `<StandaloneTodoActions />`（或 `onChanged` 先关窗卸载组件）时，`finally { setBusy(false) }` 作用于已卸载组件不再触发 effect，导致父级 `standaloneActionBusy`（`TeamSchedulePage.tsx:138`）与 `miniStandaloneBusy`（`TodayDashboard.tsx:221`）**永久停留在 `true`**。
    - `apps/web/src/components/StandaloneTodoActions.tsx:41-54`：`retryRefresh()` 成功后清空 `refreshBlocked` 但从未调用 `onError?.('')`，导致「操作已在服务端确认完成，但列表刷新失败…」的红字 `<p role="alert">` 持续滞留。
    - `apps/web/src/components/TodayDashboard.tsx:864-872`：在 `!miniStandalone`（「未立项事项已变化」）兜底分支中，点击「重读清单」失败时会调用 `setMiniStandaloneError(...)`，但该分支 JSX **根本未渲染 `miniStandaloneError`**（对照 `TeamSchedulePage.tsx:1399` 已渲染）。
  - 隔离 Chrome 实测（`[R2-R106-STALE-ERROR-AND-STUCK-BUSY]`）：
    1. 注入 `GET /api/dashboard` 503 → 办结「零散事项1」→ 出现 `列表待刷新：已冻结重复操作`（`blockedBefore=1`）；
    2. 解除 503 → 点击「重读清单」→ 列表刷回后弹窗切换为「未立项事项已变化」，**红字报错依然滞留（`staleErrorPersisted=true`）**；
    3. 按 `Escape` → **弹窗完全无法关闭（`escapeStuckAfterUnmountedActions=true`）**。
- **现状 vs 期望**：
  - 现状：刷新恢复或正常办结关闭弹窗后，父组件 `busy` 卡死为 `true` 导致后续 `Escape` 失灵；重读成功后旧错误仍挂在界面误导用户以为仍未刷新；首页兜底框重读失败静默无提示。
  - 期望：`StandaloneTodoActions` 卸载时必须复位 `onBusyChange?.(false)`（且父级在弹窗关闭或目标变为 `undefined` 时同步复位 `busy=false`）；`retryRefresh` 成功时调用 `onError?.('')` 清空旧错；`TodayDashboard` 的 `!miniStandalone` 分支同样渲染 `miniStandaloneError` 并在重试前清空。
- **根因**：Round 1 新增 `onBusyChange` 回调时未处理异步完成导致组件卸载的生命周期，且遗漏了 `retryRefresh` 成功清错与首页兜底分支的错误展示。
- **最小稳妥改法**：
  1. `apps/web/src/components/StandaloneTodoActions.tsx:34`：补卸载清理 `useEffect(() => () => { onBusyChange?.(false); }, [onBusyChange]);`；在 `retryRefresh()` 成功分支补 `onError?.('');`（请求开始时也可先清旧错或在成功时必清）。
  2. `apps/web/src/components/TeamSchedulePage.tsx:138-143,1395-1404` 与 `apps/web/src/components/TodayDashboard.tsx:221-225,864-872`：
     - 弹窗关闭回调及 `!actionStandalone` / `!miniStandalone` 时重置 `standaloneActionBusy` / `miniStandaloneBusy` 为 `false`；
     - `TodayDashboard.tsx:867` 补渲染 `{miniStandaloneError && <p role="alert" className="mt-2 rounded-md bg-rose-50 p-2.5 text-xs leading-5 text-rose-700">{miniStandaloneError}</p>}`，两处兜底「重读清单」按钮在重试成功时清空对应 error state。
- **验收标准**：
  - 503 刷新失败 → 解除 503 → 点「重读清单」成功后：红字报错立即消失，按 `Escape` 可立即关闭「未立项事项已变化」弹窗；
  - 正常办结/删除关闭弹窗后，再次打开另一条未立项待办，`Escape` 正常生效；
  - 首页「未立项事项已变化」弹窗在 `GET /api/dashboard` 失败时清晰展示错误提示。
- **建议测试**：在 `apps/web/src/round1Fixes.test.ts` 增测 `StandaloneTodoActions` 卸载 `onBusyChange(false)` 与 `retryRefresh` 清错；在 Chrome 回归中覆盖 `503→重读成功→无红字→Escape关闭`。
- **影响模块 / 风险**：模块 2/3（首页日程与团队排期）；低风险。

---

### R2-06　P1 · bug　失败的旧版 `.doc` 在预览栏打开时隐藏了错误原因与「重新解析」按钮，且数据库仍存 `pageCount=1`（R1-12 遗留）

- **严重级别 / 类型**：`P1` · bug（R1-12 遗留）
- **证据**：
  - 源码：
    - `apps/web/src/components/PreviewPane.tsx:199-252`：打开 `parseStatus === 'failed'` 的 `.doc` 文档时，仍发起 `fetch(api.documentDocxPreviewUrl(doc.id))`；服务端返回 422 JSON（含脱敏 `message`），但前端第 222 行直接 `throw new Error('无法加载 Word 预览内容')` 丢弃服务端脱敏提示，并在第 241-243 行设置通用 `renderError = '当前文档暂不支持快速预览，请改用轻量编辑或 WPS／Word 打开。'`；
    - `apps/web/src/components/PreviewPane.tsx:660`：`{doc.parseStatus === 'failed' && !renderError && (...)}` 因 `renderError` 为真而**同时隐藏 `doc.parseError` 与「重新解析」按钮**；
    - `apps/server/src/wordEditor.ts:69,93`：登记前初始 `pageCount: 1`，转换失败落库 `parseStatus: 'failed'` 时未将 `pageCount` 置为 `0`。
  - 隔离 Chrome 与 API 实测（`[R1-12-API]` & `[R2-R112-FAILED-DOC-REPARSE-HIDDEN]`）：
    - 数据库记录：`storedParseStatus: "failed"`, `storedPageCount: 1`, `storedParseError: "旧版 Word 文件转换失败，请确认文件未损坏并重试，或改用 WPS / Word 另存为 .docx"`；
    - Chrome 右栏实测渲染：`hasReparseBtn: 0`，画面仅显示误导性文案 `"当前文档暂不支持快速预览，请改用轻量编辑或 WPS／Word 打开。"`（注：页脚正确显示 `"页码未核实（解析失败）"`，未显示假页码）。
- **现状 vs 期望**：
  - 现状：损坏或曾转换失败的 `.doc` 打开后既看不到真实失败原因、也找不到「重新解析」重试入口，反而被误导去点同样会失败的「轻量编辑」。
  - 期望：当 `doc.parseStatus === 'failed'` 时，右栏直接清晰展示脱敏后的 `doc.parseError` 并提供「重新解析」按钮（绝不误导去点轻量编辑，也不在已知失败态下白打 `/docx-preview` 覆盖提示）；若 `/docx-preview` 独立返回 4xx/5xx，也优先展示服务端脱敏 `message` 且不压掉 `parseStatus === 'failed'` 的重试入口；服务端失败落库 `pageCount: 0`。
- **根因**：`PreviewPane` 将 `parseStatus === 'failed'` 与 `renderError` 做了互斥条件（`!renderError`），而 `.doc` 预览自动请求 `/docx-preview` 必失败并填充 `renderError`。
- **最小稳妥改法**：
  1. `apps/web/src/components/PreviewPane.tsx:199-252`：
     - 当 `doc.parseStatus === 'failed'` 且 `isDocx` 时，跳过无意义的 `/docx-preview` 自动拉取（待用户点「重新解析」成功后 `doc.updatedAt` 与 `parseStatus` 变化再自动渲染）；
     - 即使发生 `renderError`（例如其他预览失败），优先读取 JSON 错误体的脱敏 `message`，并把第 660 行的 `&& !renderError` 去掉或合并为统一错误与重试卡，确保 `doc.parseStatus === 'failed'` 始终显示 `doc.parseError` 与「重新解析」按钮；
     - 确认「重新解析」调用 `api.reparseDocument(targetDocId, false)` 且绝不触发 OCR。
  2. `apps/server/src/wordEditor.ts:69,93`：初始化或失败落库时设 `pageCount: 0`（仅解析成功才写入真实页数）。
- **验收标准**：
  - 失败 `.doc` 入库后 `pageCount === 0`、`parseStatus === 'failed'`；
  - 在 Chrome 打开该 `.doc`，右栏明确显示脱敏提示「旧版 Word 文件转换失败…」及可见的「重新解析」按钮，页脚显示「页码未核实（解析失败）」；
  - 恢复转换环境后点击「重新解析」，成功转为 `parsed` 并渲染出正文预览，不触发任何 OCR 调用。
- **建议测试**：在 `apps/server/src/tests/legacyWordConversion.test.ts` 补 `pageCount === 0` 断言；在前端单测与 Chrome 脚本实测「失败 `.doc` 打开可见重新解析按钮 → 恢复转换脚本 → 点重新解析成功渲染」。
- **影响模块 / 风险**：Layer 0（文档预览与登记）；严守红线：右栏预览与重新解析绝不调用 PRO 4000 OCR 或视觉模型。

---

### R2-07　P1 · bug / 安全　办案对话切离线程后的迟到接单回执永不清理原线程已发送外部引用，且切线失败回滚丢失旧消息快照（R1-10 遗留）

- **严重级别 / 类型**：`P1` · bug / 安全（R1-10 遗留）
- **证据**：
  - 源码 `apps/web/src/App.tsx:1424-1441`：
    ```ts
    const accepted = (taskId: string) => {
      controller.complete(operationId, 'accepted', taskId);
      options.onAccepted(taskId);
      if (!here()) return; // ← 第 1427 行提前返回！
      setPreparing(...);
      setPreviousThread(null);
      const sent = new Set(options.externalReferences?.map(r => r.id));
      if (sent.size > 0) {
        updateExternalRefsForKey(externalRefsScopeKey(caseId, commandThreadId), ...); // ← 第 1430-1436 行在 !here() 时永不执行！
      }
      ...
    };
    const result = here() ? await taskRun.send(payload, accepted) : await continueFrozenAssistant(caseId, payload, accepted);
    ```
  - 另见 `apps/web/src/App.tsx:1104-1114`（`handleSelectThread`）：切换线程调用 `refreshThreadMessages` 失败时，先 `setMessages([])` 清空当前屏幕消息，回滚时仍设 `setMessages([])` 再尝试在故障网络上重新拉取 `previousThreadId` 消息，若网络持续异常则原线程已加载的消息全部变白。
- **现状 vs 期望**：
  - 现状：用户在线程 A 拖入外部文件引用并发送指令，在 `onStart` 接单回执抵达前切换到线程 B（或经 `continueFrozenAssistant` 后台提交），`accepted` 因 `!here()` 在第 1427 行直接返回，导致线程 A 的外部引用从未按已发送 ID 清理；用户切回线程 A 时仍看到已发送文件挂在待发区，极易在下一轮对话重复附带发送。此外切线失败回滚会把本来已在内存中的原线程消息清空。
  - 期望：无论当前是否仍在原线程，只要原线程命令收到 `accepted(taskId)` 回执，就立即按 `externalRefsScopeKey(caseId, commandThreadId)` 只清理本次已发送的 `sent` 引用 ID（不误清期间新拖入的引用）；`handleSelectThread` 在切换前缓存原 `messages` 快照，目标线程读取失败时立即恢复原 `messages` 快照而非清空重拉。
- **根因**：清理外部引用的代码块放错了位置（误放在 `if (!here()) return;` 之后）；`handleSelectThread` 未保存切前 `messages` 引用。
- **最小稳妥改法**：
  1. 在 `apps/web/src/App.tsx:1424-1438` 将 `sent` 外部引用清理（第 1430-1436 行）移至 `if (!here()) return;` **之前**（紧跟 `options.onAccepted(taskId);`）；注意 `externalRefsScopeKey(caseId, commandThreadId)` 已精确限定归属键，不会影响当前激活的其他线程。
  2. 在 `apps/web/src/App.tsx:1098-1116` 切换线程前保存 `const previousMessages = messages;`；当 `!loaded` 回滚到 `previousThreadId` 时，先恢复 `setMessages(previousMessages)`，仅在必要时静默刷新而不清空已有内容。
- **验收标准**：
  - 模拟慢 `onStart`：线程 1 拖入文件 A → 发送 → 立即切至线程 2 → 迟到 `accepted` 到达后切回线程 1：文件 A 已被清除，而期间若在线程 1 新拖入文件 B 则保留；
  - 切线请求返回 503 时，自动留在原线程且原消息列表与原外部引用完整不白屏。
- **建议测试**：在 `apps/web/src/round1Fixes.test.ts` 补迟到 `accepted`（`!here()`）清理已发引用与切线失败回滚保留消息单测。
- **影响模块 / 风险**：Layer 0（办案对话线程与指令发送）；极低风险，不触及 v0.199 会话体系改造。

---

### R2-08　P2 · bug　三处残留 UTC 字符串截断日期/时间，凌晨 00:00–07:59 显示为前一天（R1-14 同类）

- **严重级别 / 类型**：`P2` · bug（Round 2 新发现，与 R1-14 同类根因）
- **证据**：
  - 源码全局扫描结果：
    1. `apps/web/src/components/CaseDismissalPanel.tsx:129`：`item.dismissedAt.slice(0, 16).replace('T', ' ')`（直接截取 UTC ISO 串）；
    2. `apps/web/src/components/TeamSchedulePage.tsx:614`：`return todo.dueAt || todo.createdAt.slice(5, 10);`（无截止日团队任务取 UTC `MM-DD`）；
    3. `apps/web/src/components/PersonalLogV2Panel.tsx:60,122`：`new Date().toISOString().slice(0, 10)`（将 V2 个人日志的默认办理日期初始化为 UTC 当天，北京时间 00:00–07:59 默认填成昨天！）。
    *(另：`LocalScanModal.tsx:610` 与 `drafting/TemplateCenter.tsx:370` 下载文件名用了 `new Date().toISOString().slice(0, 10)`，建议顺手一并改为本地业务日期。)*
  - 隔离 Chrome 实测（`[R1-07-15-19-AND-R2-UTC-DISMISSAL]`）：在北京时间 `2027-01-01 04:23` 刚移出「合成丙案」，打开「设置 → 已排除目录」，页面显示 **`移出时间 2026-12-31 20:23 · 清理 0 份材料索引 · 批量移出`**，日期直接错了整整一天。
- **现状 vs 期望**：
  - 现状：凌晨时段排除案件显示昨日时间、创建无截止日团队任务显示昨日日期、在 V2 个人日志录入默认日期落到昨天（极易造成日志记错日期）。
  - 期望：全部改为按本地/业务时区（`Asia/Shanghai` 或 `localDateString()` / `formatTaskDateTime()`）格式化，不改动数据库存储的 ISO 时间。
- **根因**：直接对 UTC ISO 字符串做 `.slice(...)` 或用 `toISOString().slice(0, 10)` 取当天日期。
- **最小稳妥改法**：
  1. `CaseDismissalPanel.tsx:129`：改为 `formatLocalDateTime(item.dismissedAt)`（如 `Intl.DateTimeFormat('zh-CN', { timeZone: 'Asia/Shanghai', ... })` 或复用现有 `formatTaskDateTime`）；
  2. `TeamSchedulePage.tsx:614`：用 `businessDateOf(todo.createdAt)?.slice(5)` 替换 `todo.createdAt.slice(5, 10)`；
  3. `PersonalLogV2Panel.tsx:60,122`：用业务时区当天日期工具函数（`businessDateOf(new Date().toISOString())` 或 `toIsoDate(new Date())`）替换 `new Date().toISOString().slice(0, 10)`；
  4. `LocalScanModal.tsx:610`、`drafting/TemplateCenter.tsx:370` 顺手替换为本地日期串。
- **验收标准**：固定 `2026-12-31T20:23:00.000Z`（北京时间 `2027-01-01 04:23`），三处分别显示 `2027-01-01 04:23`、`01-01`、`2027-01-01`。
- **建议测试**：在 `apps/web/src/round1Fixes.test.ts`（或独立日期工具单测）对跨日午夜时间戳做确定性断言。
- **影响模块 / 风险**：模块 2/3；极低风险。

---

### R2-09　P2 · bug / 一致性　「合同审查子项清理」执行后不刷新案件列表且沿用「不改写任何文件」旧文案；「疑似非案件核查」完成页缺少逐项与改名明细（R1-07/R1-19 同类/遗留）

- **严重级别 / 类型**：`P2` · bug / 一致性（R1-07 同类新发现 + R1-19 遗留）
- **证据**：
  - 源码：
    - `apps/web/src/components/SettingsModal.tsx:513`：`<ContractReviewCleanupCard onNotify={onNotify} />` 未透传 `onCasesChanged`；`apps/web/src/components/ContractReviewCleanupCard.tsx:39-44` 调用 `api.cleanupContractReviewCases({ dryRun: false, confirmed: true })` 成功后未触发案件列表刷新；
    - `apps/web/src/components/ContractReviewCleanupCard.tsx:36,58`：确认框与正文仍写「不会删除、移动或改写任何案卷文件夹与文件」/「不会删除、移动或改写任何案卷文件」，与 `dismissCase()` 实际写入 `_案件元数据.json`（`excluded`）与 `_并非案件项目.md`（及可能去标/改名）的磁盘行为矛盾；
    - `apps/web/src/components/SuspectDismissModal.tsx:76-82,215-225`：完成页只显示汇总数字「已移出 N 个目录」，未展示 `dismissed` / `skipped` 逐项明细及实际发生的文件夹去标/改名记录（对照 `BulkCaseActionModal.tsx:128-165` 已展示）。
- **现状 vs 期望**：
  - 现状：在设置中清理独立合同审查案件后关闭设置，被移出的案件卡片仍滞留首页；且文案错误承诺磁盘只读未改写；疑似核查完成页看不到具体每项是否改名。
  - 期望：`ContractReviewCleanupCard` 接入 `onCasesChanged`，清理成功（`response.dismissed.length > 0`）后自动刷新案件列表（刷新失败时提示重读）；文案统一与 R1-19 口径一致（「材料原件未删除、未移动，会在目录写入跨机排除标记」）；`SuspectDismissModal` 若服务端返回逐项结果则如实展示逐项与改名明细（如 API 仅返回计数则核对接口并同步扩展展示或透传 `dismissCase` 回执摘要）。
- **根因**：Round 1 修复 R1-07 与 R1-19 时只覆盖了 `CaseDismissalPanel` 与 `BulkCaseActionModal`，漏改了同在设置页的 `ContractReviewCleanupCard` 及 `SuspectDismissModal` 完成页细节。
- **最小稳妥改法**：
  1. `SettingsModal.tsx:513` 传入 `onCasesChanged={onCasesChanged}`；`ContractReviewCleanupCard.tsx` 接收可选 `onCasesChanged?: () => void | Promise<void>`，清理后调用并捕获刷新失败提示。
  2. 更新 `ContractReviewCleanupCard.tsx:36,58` 文案，准确说明「材料原件不删除、不移动；会在目录写入跨机排除标记（`_案件元数据.json` + `_并非案件项目.md`），可在「已排除目录」中恢复登记」。
  3. 核查 `api.dismissSuspectCases` 返回结构，在 `SuspectDismissModal.tsx` 完成页补充逐项名称与实际改名信息（若有）展示。
- **验收标准**：
  - 清理独立合同审查案件后关设置，首页立即移除对应案件卡片；
  - 确认框、卡片说明、疑似核查完成页不再出现「不改写任何文件」等失实承诺，且不触碰 `retainer` 分类红线。
- **建议测试**：前端组件/逻辑单测覆盖 `ContractReviewCleanupCard` 调用 `onCasesChanged` 与文案断言；核验合同审查分类单测全绿。
- **影响模块 / 风险**：模块 2 / 模块 4；低风险，严禁改变合同审查归属 `retainer` 的分类规则。

---

### R2-10　P2 · bug / 交互　收件箱清空按钮在仅剩归档结果时唤出不可点击的死确认条、快照刷新失败卡死单删、三处删除确认未互斥（R1-01/R1-09 遗留）

- **严重级别 / 类型**：`P2` · bug / 交互（R1-01 / R1-09 遗留）
- **证据**：
  - 源码：
    - `apps/web/src/components/GlobalIntakeModal.tsx:1150,1188`：头部「清空收件箱」按钮的禁用条件为 `busy || (!stagedItems.length && !pendingFiles.length && !commitSummary)`；当 0 暂存、0 待分析但存在 `commitSummary` 时，按钮可点，打开 `confirmClearScope` 后，第 1188 行「确认清空」却因 `confirmClearScope.clearableCount === 0 && confirmClearScope.pendingFileIds.length === 0` 而**永久禁用**。
    - `apps/web/src/components/GlobalIntakeModal.tsx:241-247,1094-1101`：`refreshStagedSnapshot()` 失败时静默 `catch {}`；若识别/归档后快照刷新失败，点单条垃圾桶只弹出「暂存清单尚未刷新完成，请稍后重试」，既不主动重拉快照也不提供重试，用户一直点一直卡死。
    - `GlobalIntakeModal.tsx:813-843,1094-1103`：进入「清空收件箱」确认态时未清掉 `confirmDiscard` 与 `confirmClearPending`，三类删除确认条可同时并存。
  - 隔离 Chrome 实测（`[R2-INTAKE-DEAD-CLEAR-CONFIRM]`）：归档最后 1 份材料后出现「归档结果」摘要 → 「清空收件箱」按钮可点击（`clearBtnDisabled: false`）→ 点击后弹出红色确认条，其中「确认清空」按钮为禁用状态（`deadConfirmBar: true`）。
- **现状 vs 期望**：
  - 现状：归档完毕想清掉历史归档摘要时进入死胡同确认条；快照偶发失败后单条删除无自愈路径；多个删除确认条可同时打开造成误点风险。
  - 期望：
    - 若当前无暂存项且无待分析文件、仅剩内存中的 `commitSummary`，点击「清除归档结果」直接清除 `commitSummary`（非磁盘删除），或禁用「清空收件箱」并在归档结果条本身提供「收起结果」按钮，不再唤出死确认条；
    - 点击单条移除时若 `stagedSnapshot` 缺失，自动调用一次 `refreshStagedSnapshot()` 并在失败时给出可理解错误提示；
    - 打开任意一个删除确认（单删 / 清空待分析 / 清空收件箱）前，自动关闭其余两个确认态。
- **根因**：Round 1 新增快照守卫与禁用条件时未对齐仅含 `commitSummary` 的边界，也未做确认态互斥与单删缺快照自愈。
- **最小稳妥改法**：
  1. `GlobalIntakeModal.tsx:1150`：「清空收件箱」按钮仅在 `stagedItems.length > 0 || pendingFiles.length > 0` 时启用；归档结果卡（第 1466 行）保留独立「收起结果」按钮清理内存中的 `commitSummary`。
  2. `GlobalIntakeModal.tsx:1094-1101`：单删按钮缺失快照项时改为异步触发一次 `refreshStagedSnapshot()`，获取后再展示确认（仍严守两步确认，绝不一步直接删）；拉取失败时明确报错提示重试。
  3. 打开 `confirmClearScope`、`confirmClearPending`、`confirmDiscard` 任一状态时，互斥清空另外两个。
- **验收标准**：
  - 归档完最后 1 份材料后不会再出现「确认清空」被禁用的死确认条；
  - 仅允许同时展开 1 个删除确认条；
  - 快照首次拉取失败后点单条移除能自动重读快照并进入二次确认。
- **建议测试**：前端单测 + Chrome 复测 `[R2-INTAKE-DEAD-CLEAR-CONFIRM]` 场景。
- **影响模块 / 风险**：模块 1（收件箱）；低风险，严格遵守所有删除动作二次确认红线。

---

### R2-11　P2 · bug　跨标签 `storage` 监听按 `useWorkAuthor()` 调用次数重复挂载，且面板布局键绕过活动身份缓存（R1-03 遗留）

- **严重级别 / 类型**：`P2` · bug（R1-03 遗留）
- **证据**：
  - 源码：
    - `apps/web/src/workAuthor.ts:111-151`：每个调用 `useWorkAuthor()` 的组件（首页/顶栏/日志/待办/设置等约 7–11 处）都在 `useEffect` 里各自注册 `window.addEventListener('storage', onStorage)` 并各自调用 `applyExternalWorkAuthor(next)`；
    - `apps/web/src/App.tsx:91-101`：`panelPrefsKey()` 直接 `window.localStorage.getItem('litigation.work-author.v1')` 而非读取受控内存缓存 `readWorkAuthor()`。
  - 隔离 Chrome 实测（`[R1-10-AND-R2-XTAB-DUP]`）：在存在未保存 MD 脏稿时派发 1 次 `StorageEvent('storage', { key: 'litigation.work-author.v1', ... })`，`litigation:work-author-change-pending` 被连续触发 **7 次**（`crossTabPendingEventFireCount: 7`）。
- **现状 vs 期望**：
  - 现状：另一标签页切换 1 次署名，当前标签页重复执行 7 次脏检查并连发 7 次待切换提示；且在跨标签切换被暂停期间，拖拽调整本页左右栏宽度会把布局配置写入新标签页的 `localStorage` 署名键下而非当前本页活动署名。
  - 期望：模块级仅注册 1 个共享 `storage` 监听器（按引用计数挂载/卸载），单次跨标签事件只触发 1 次 `applyExternalWorkAuthor` 与 1 次 `AUTHOR_CHANGE_PENDING_EVENT`；`panelPrefsKey()` 改用 `readWorkAuthor()?.id` 与当前活动署名一致。
- **根因**：监听绑定写在 React Hook 实例内部而非模块单例层；`panelPrefsKey()` 未随 R1-03 切换至 `readWorkAuthor()`。
- **最小稳妥改法**：
  1. 在 `apps/web/src/workAuthor.ts` 将 `storage` 监听抽为模块级引用计数单例（首个 `useWorkAuthor` 挂载时 `addEventListener('storage', sharedStorageHandler)`，最后一个卸载时移除；注意 `resetWorkAuthorCacheForTests()` 同步清理）。
  2. 在 `apps/web/src/App.tsx:91-101` 将 `panelPrefsKey()` 改为基于 `readWorkAuthor()?.id` 计算。
- **验收标准**：
  - 多个组件同时调用 `useWorkAuthor()` 时，单次跨标签 `StorageEvent` 仅触发 `1` 次 `AUTHOR_CHANGE_PENDING_EVENT`；
  - 跨标签切换暂停期间修改三栏宽度，写入的是当前暂停中旧署名的 key 而非 `localStorage` 新署名的 key。
- **建议测试**：在 `apps/web/src/round1Fixes.test.ts` 补多订阅者单次触发与 `panelPrefsKey` 隔离测试。
- **影响模块 / 风险**：Layer 0（署名状态管理）；低风险。

---

### R2-12　P2 · bug / 交互　在排期页内通过「管理团队任务」修改任务后，排期页视图不会随父级刷新同步更新（R1-05 遗留）

- **严重级别 / 类型**：`P2` · bug / 交互（R1-05 遗留）
- **证据**：
  - 源码：
    - `apps/web/src/App.tsx:2100`：`<TeamTodoPanel onChanged={() => setDashboardRefreshKey(k => k + 1)} />`；
    - `apps/web/src/components/TodayDashboard.tsx:314-317,505`：`dashboardRefreshKey` 触发 `TodayDashboard` 重读 `teamOverview`，并作为 `initialTeamOverview={teamOverview || undefined}` 传给 `<TeamSchedulePage />`；
    - `apps/web/src/components/TeamSchedulePage.tsx:144-145`：`useState(initialTeamOverview ?? null)` 仅在首次挂载读取，后续 `initialTeamOverview` 变化（或 `dashboardRefreshKey` 递增）完全被忽略，直到 15 秒轮询触发才更新。
- **现状 vs 期望**：
  - 现状：用户在「日程与团队任务排期」页点「管理团队任务」（或点击未关联案件的团队任务）打开 `TeamTodoPanel`，在面板内新建/办结/改派任务后关闭面板，身后的排期页长达 15 秒仍显示旧列表。
  - 期望：从 `TeamTodoPanel` 变更返回排期页时，排期页立即反映最新团队任务状态，且不引发首页与排期页并发重复请求 `GET /api/team-todos`。
- **根因**：Round 1 只打通了 `TeamSchedulePage → TodayDashboard` 单向回传，未处理 `TodayDashboard → TeamSchedulePage` 在外部弹窗（`TeamTodoPanel`）触发刷新时的下行同步。
- **最小稳妥改法**：
  1. 将 `dashboardRefreshKey` 或父级 `teamUpdatedAt` + `teamOverview` 作为同步信号传给 `TeamSchedulePage`（或在 `TodayDashboard.tsx:314` 当 `scheduleDetailOpen` 为真时跳过父级重复拉取，改为透传 `teamRefreshKey` 驱动 `TeamSchedulePage` 单点执行 `loadTeamOverview()` 并通过既有 `onTeamOverviewChange` 回传父级），既保证立即更新，又严格遵守 R1-05「每次逻辑刷新同源最多 1 次请求」。
- **验收标准**：
  - 在排期页打开 `TeamTodoPanel` 新建/改派/办结 1 条任务后关闭面板，排期页无需等待 15s 轮询立即显示变更，且本次刷新仅发出 1 次 `GET /api/team-todos`。
- **建议测试**：补充 `TeamSchedulePage` 接收外部刷新信号单测（验证更新与单次请求约束）。
- **影响模块 / 风险**：模块 2/3；低风险。

---

### R2-13　P2 · bug　DOCX 引用目标超出渲染节范围或与索引页数不一致时静默无提示（R1-13 遗留）

- **严重级别 / 类型**：`P2` · bug（R1-13 遗留）
- **证据**：
  - 源码 `apps/web/src/components/PreviewPane.tsx:254-264`：
    ```ts
    // docx-preview emits <section class="docx-preview-document">; only map page numbers
    // when the rendered section count actually matches the indexed page count.
    useEffect(() => {
      if (!isDocx || viewMode !== 'native' || !docxContainerRef.current) return;
      const sections = docxContainerRef.current.querySelectorAll<HTMLElement>('section.docx-preview-document, section.docx');
      if (!sections.length) return;
      if (targetPage < 1 || targetPage > sections.length) return;
      sections[targetPage - 1]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, [isDocx, viewMode, targetPage, highlightToken, docxRenderVersion, pages.length, doc?.id]);
    ```
    代码注释虽写明“仅在渲染节数与索引页数一致时映射页码”，但实现既未校验 `sections.length` 与 `pages.length` 是否一致，也在 `targetPage > sections.length` 时静默返回，未给用户任何范围限制提示。
- **现状 vs 期望**：
  - 现状：对无显式分页符的长 Word 文档（`docx-preview` 常渲染为 1 个 `<section>`，而文本索引可能拆为多页），点击第 2 页引用或点翻页箭头后视图纹丝不动且毫无提示。
  - 期望：当 `targetPage > sections.length` 或 `pages.length > 0 && sections.length !== pages.length` 时，不静默无反应、不盲目跳错节，而在预览区顶部给出轻量的范围限制提示（例如「当前 Word 预览仅包含 N 个结构分节，无法精确对应第 M 页；请滚动核对或用 WPS/Word 查看打印分页」），切件或回到有效节时自动清除。
- **根因**：注释写了意图但未落地 UI 提示状态。
- **最小稳妥改法**：
  1. 在 `PreviewPane.tsx` 增加 `docxLocatorNotice` 状态，在定位 effect 中根据 `sections.length`、`pages.length` 与 `targetPage` 判断：
     - 若 `targetPage >= 1 && targetPage <= sections.length` 且（`pages.length <= 1 || sections.length === pages.length`），滚动至 `sections[targetPage - 1]` 并清空提示；
     - 否则设置轻量说明 `docxLocatorNotice`（并在 `doc?.id` 或 `viewMode` 变更时重置），渲染一条 `role="status"` 的温和提示条，不阻断正文阅读。
- **验收标准**：
  - 双节 DOCX 索引 2 页、目标 2 时正常滚动无多余提示；
  - 单节 DOCX 索引 3 页、目标 2 或越界目标 5 时不误滚、不静默，明确显示结构分节与分页差异说明。
- **建议测试**：在 `apps/web/src/round1Fixes.test.ts` 补单节多页与越界定位提示测试。
- **影响模块 / 风险**：Layer 0（文档预览）；极低风险。

---

### R2-14　P2 · bug　`taskStore` 轮询刷新分支丢失 `revision` 单调递增保护；`TaskStatusMenu` 遇无效时间显示 `已用 NaN 秒`（R1-08/R1-23 遗留）

- **严重级别 / 类型**：`P2` · bug（R1-08 / R1-23 遗留）
- **证据**：
  - 源码：
    - `apps/web/src/taskStore.ts:67,80-104`：第 67 行计算了 `const previous = new Map(...)`，在 `if (cursor)` 分支中保留了 `old && (old.revision || 0) > (item.revision || 0) ? old : item`；但在 `else`（轮询刷新）分支第 82-88 行只做了本次多页响应内部去重，**完全未使用 `previous`**，若旧快照迟到或不同源版本回退，可能以低 `revision` 覆盖高 `revision`；
    - `apps/web/src/components/TaskStatusMenu.tsx:357`：`Math.max(0, Math.floor((Date.parse(task.completedAt || bucketRead?.lastSuccessAt || task.updatedAt) - Date.parse(task.createdAt)) / 1000))` 未检查 `Number.isFinite(...)`，当任一时间字段缺失或格式非法时界面直接输出 **`已用 NaN 秒`**。
- **现状 vs 期望**：
  - 现状：轮询分支可能被低版本项覆盖；异常任务记录的顶栏菜单出现 `已用 NaN 秒`。
  - 期望：轮询合并时对保留于本次窗口内的同 ID 任务同样保留较高 `revision`（已从服务端移除的任务仍按最新窗口移除，不滞留幽灵任务）；耗时计算抽入 `taskDisplay.ts` 并在非有限数值时优雅回退为 `耗时未知` 或省略。
- **根因**：Round 1 重写 `taskStore.ts` `else` 分支时只用新 `Map` 合并各页，忘了比对 `previous`；`TaskStatusMenu.tsx:357` 遗漏 `NaN` 防护。
- **最小稳妥改法**：
  1. `apps/web/src/taskStore.ts:82-88`：在 `addItems` 写入 `merged` 时，对比 `const prev = previous.get(item.id)`，若 `prev && (prev.revision || 0) > (item.revision || 0)` 则保留 `prev`（仍只包含本次服务端窗口返回的 ID，避免 403/已删任务残留）。
  2. 在 `apps/web/src/taskDisplay.ts` 新增 `formatTaskElapsedSeconds(startIso, endIso)`（无效时返回 `'耗时未知'`），`TaskStatusMenu.tsx:357` 复用该函数。
- **验收标准**：
  - `taskStore` 轮询收到同 ID 较低 `revision` 项时不回退；收到窗口外旧项不幽灵残留；
  - `TaskStatusMenu` 面对空/非法 `createdAt` 不出现 `NaN`。
- **建议测试**：在 `apps/web/src/round1Fixes.test.ts` 增补 `revision` 保护与 `formatTaskElapsedSeconds` 边界单测。
- **影响模块 / 风险**：Layer 0（任务状态存储与展示）；极低风险。

---

### R2-15　P2 · 交互　审批中心打开时未将焦点移入弹窗，且经事件入口打开后关闭丢失焦点（R1-18 遗留）

- **严重级别 / 类型**：`P2` · 交互（R1-18 遗留）
- **证据**：
  - 源码 `apps/web/src/components/AgentApprovalCenter.tsx:99-108,128-144,206-215`：
    - 弹窗容器无 `tabIndex={-1}` 及打开时自动聚焦逻辑（仅在传入 `focusedId` 时才聚焦某条目）；
    - `openHandler`（响应 `litigation:open-approvals` 自定义事件，例如任务记录页点「查看审批」触发）未保存 `triggerRef.current`，关闭弹窗后焦点回落到 `document.body`。
  - 隔离 Chrome 实测（`[R1-18-APPROVAL-FOCUS]`）：点击顶栏「审批」按钮打开弹窗后，`activeInsideApprovalOnOpen: false`，`activeTagOnOpen: "BUTTON:审批"`（焦点仍留在遮罩后的顶栏按钮上）。
- **现状 vs 期望**：
  - 现状：键盘用户打开审批中心后焦点停留在背景顶栏，按 Tab 会在背景页面乱走；从任务中心跳入审批关闭后焦点丢失。
  - 期望：无论通过点击按钮还是 `litigation:open-approvals` 打开审批中心，均记录 `triggerRef` 并将初始焦点移入弹窗容器（或目标 `focusedId` 条目）；关闭后焦点回到原触发元素（若仍在 DOM 中）；保持内部 `ApprovalTargetReview` 的 `alertdialog` 优先消费 `Escape`。
- **根因**：Round 1 只给 `AgentApprovalCenter` 补了关闭回焦和 `Escape`，遗漏了打开入焦与事件路径记录 `triggerRef`。
- **最小稳妥改法**：
  1. 在 `AgentApprovalCenter.tsx:100` 的 `openHandler` 中同步记录 `triggerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;`；
  2. 给弹窗面板 `<div>` 绑定 `dialogRef` 与 `tabIndex={-1}` + `outline-none`，在 `open && !focusedId` 时于 `requestAnimationFrame` 将焦点移入弹窗容器（并在 `useModalDialog` 修复 R2-04 后确保与内部 `alertdialog` 无 `Escape` 冲突）。
- **验收标准**：
  - Chrome 实测点击顶栏「审批」或由任务记录触发打开后，`dialog.contains(document.activeElement) === true`；按 `Escape` 关闭后焦点准确回到触发按钮；内部核对框打开时按 `Escape` 只关核对框。
- **建议测试**：前端单测 + Chrome 断言 `activeInsideApprovalOnOpen === true` 及事件入口回焦。
- **影响模块 / 风险**：Layer 0（审批中心弹窗）；低风险。

---

### R2-16　不协调 · 视觉 / 可访问性　任务记录页截断长报错后无法查看完整原因，元数据行对比度仍约 2.63∶1（R1-21 遗留）

- **严重级别 / 类型**：`不协调` · 视觉 / 可访问性（R1-21 遗留）
- **证据**：
  - 源码：`apps/web/src/components/TaskCenter.tsx:222,231-232`：
    - 第 231 行 `<div className="mt-1 line-clamp-2 text-xs leading-5 text-slate-600">{task.errorMessage || task.outputSummary}</div>` 无 `title` 属性、也无「展开全文」按钮；
    - 第 232 行创建/序号/进度/产物元数据行仍用 `font-mono text-[10px] text-slate-400`；
    - 第 222 行历史只读任务外层 `<button disabled={legacy} className="... disabled:opacity-80">` 将透明度叠加在全部正文与元信息上，导致其中 `text-slate-500` 在白底上合成对比度降至 ~3.2∶1（低于 4.5∶1）。
  - 隔离 Chrome 实测（`[R1-08-21-23-CHROME]`）：
    - 长失败原因实测 `scrollHeight: 60 > clientHeight: 40`（`truncated: true`），而 **`titleAttr: null`**，用户完全无法看到第 3 行之后的报错原因；
    - 元数据行实测 `metaColor: "oklch(0.704 0.04 256.788)"`（即 `slate-400`，白底对比度约 `2.63∶1`），`metaFontSize: "10px"`。
- **现状 vs 期望**：
  - 现状：任务报错较长时被两行截断且无任何手段查看全文（直接不满足 R1-21 验收项「核对截断时能查看完整原因」）；底部关键排查信息（创建时间、事件序号、审批号、产物数）依然字小色浅。
  - 期望：截断摘要提供 `title` 与轻量「展开/收起」切换（点击展开不误触发跳转原任务）；元数据行升至 `text-[11px] text-slate-500`（白底对比度 > 4.5∶1）；历史只读任务仅呈现静态块或把禁用态限于跳转动作按钮，不对整段可读文本降透明度。
- **根因**：Round 1 只调深了第 231 行 `text-slate-600` 颜色，遗漏了全文查看机制、第 232 行 `slate-400` 与 `disabled:opacity-80` 范围。
- **最小稳妥改法**：
  1. `apps/web/src/components/TaskCenter.tsx:221-240`：
     - 将文本展示区与跳转动作解耦（或仅在 `!legacy` 时支持点击跳转，移除包裹整段文字的 `disabled:opacity-80`）；
     - 为摘要补充 `title={summaryText}`，当长度超过一定阈值（如 `summaryText.length > 80` 或含换行）时提供同行轻量「展开全文 / 收起」按钮切换 `line-clamp-2`；
     - 第 232 行改为 `text-[11px] text-slate-500`。
  2. 顺手核查 `AgentApprovalCenter.tsx:218,285,303,305` 的 `text-slate-400` 副标题/时间/空态提示，统一升至 `text-slate-500`。
- **验收标准**：
  - Chrome 实测长报错可通过悬停或点「展开全文」查看完整文本；
  - 展开前后不遮挡相邻操作按钮；任务页元信息与历史只读行正文白底对比度均 `≥ 4.5∶1`。
- **建议测试**：前端渲染单测验证 `title` 与展开/收起；Chrome 脚本复测计算色对比度与全文可见性。
- **影响模块 / 风险**：Layer 0（任务中心 / 审批中心）；极低风险。

---

### R2-17　不协调 · 文案冲突　「云端协作」设置页仍宣称填入律所 Key 会自动绑定，与「模型与密钥」页明确声明矛盾

- **严重级别 / 类型**：`不协调` · 文案冲突（Round 2 新发现）
- **证据**：
  - 源码对比：
    - `apps/web/src/components/SettingsModal.tsx:177`：「云端协作不会因保存模型设置而自动改绑，如需绑定请在『云端协作』明确选择。」（R17 解耦后的真实行为）；
    - `apps/web/src/components/TeamCollabSettings.tsx:167`：「已同步采用 `pro6000d` 同事 Key 列表的 SHA-256 哈希；**在『模型与密钥』填入律所 Key 时也会自动完成此处绑定**。」
- **现状 vs 期望**：
  - 现状：同一设置弹窗的两个相邻标签页给出截然相反的承诺，用户如果在「模型与密钥」保存了 Key，误以为云端协作已自动绑定而实际上并未绑定。
  - 期望：删除 `TeamCollabSettings.tsx:167` 中已过时的自动绑定表述，与 `SettingsModal.tsx:177` 保持一致，明确告知「需在此处手动填写并保存绑定；在『模型与密钥』保存律所 Key 不会自动修改云端协作绑定」。
- **根因**：R17 解除自动绑定时只更新了 `SettingsModal.tsx`，遗漏了 `TeamCollabSettings.tsx:167` 的说明文案。
- **最小稳妥改法**：仅修改 `apps/web/src/components/TeamCollabSettings.tsx:166-168` 提示文案，不动任何网络或存储逻辑。
- **验收标准**：设置页「模型与密钥」与「云端协作」两处绑定口径完全一致。
- **建议测试**：单测或文本检索确认不再出现「自动完成此处绑定」。
- **影响模块 / 风险**：模块 3（团队协作设置）；零功能风险。

---

## D. 分组实施工作包（WP1～WP8）

> **排序原则**：先修高危安全与真实功能/交互 Bug（`WP1`～`WP6`），再收敛次要一致性与视觉/文案不协调（`WP7`～`WP8`）。为降低合并冲突，共享高频文件（`GlobalIntakeModal.tsx`、`PreviewPane.tsx`、`App.tsx`、`TeamSchedulePage.tsx`）尽量集中在单一 WP 内修改。

### WP1：收件箱 AI 指导路由契约修复 + 损坏操作记录 fail-closed + 前端清空/确认边界收敛
- **目标**：彻底闭合收件箱后端安全边界与前端删除确认边界。
- **涵盖问题**：`R2-01`（P1）、`R2-02`（P1）、`R2-10`（P2）
- **涉及文件**：
  - `apps/server/src/routes/intake.ts`
  - `apps/server/src/intakeEngine.ts`
  - `apps/web/src/components/GlobalIntakeModal.tsx`
  - `apps/server/src/tests/intakeClearSnapshot.test.ts`、`intakeClearRoute.test.ts`（及新增 guidance 路由测试）
- **模块归属**：模块 1（收件箱与归档）
- **接口 / 数据变化**：
  - `POST /api/intake/guidance` 透传既有协议字段 `allowedFields`、`lockedFields`、`items`（不新增破坏性字段，保持旧客户端降级）；
  - `GET /api/intake/staged`、`DELETE /api/intake/:id`、`DELETE /api/intake` 在 `intake_commit_operations` 存在不可读行时返回 `503 INTAKE_DEPENDENCY_UNAVAILABLE`；
  - 无数据库表结构变更。
- **依赖顺序**：无前置依赖，建议首位实施。
- **定向测试与验收**：
  - `pnpm --filter @litigation/server test`（含新增 guidance 路由测试与损坏 op fail-closed 测试）
  - `pnpm --filter @litigation/web test`
  - 隔离 Chrome 复演：`[R2-API-GUIDANCE]`、`[R2-API-CORRUPT-OP-NOT-FAIL-CLOSED]`、`[R2-INTAKE-DEAD-CLEAR-CONFIRM]` 全部转绿。

### WP2：未署名就地选律师保留草稿 + 跨标签 `storage` 监听单例化
- **目标**：彻底闭合 R1-03 署名切换保护在未署名入口与跨标签同步上的全部边界。
- **涵盖问题**：`R2-03`（P1）、`R2-11`（P2）
- **涉及文件**：
  - `apps/web/src/components/DailyCaseLog.tsx`
  - `apps/web/src/workAuthor.ts`
  - `apps/web/src/App.tsx`（仅 `panelPrefsKey()`，建议与 WP4 错开或按序执行）
  - `apps/web/src/round1Fixes.test.ts`
- **模块归属**：Layer 0 + 模块 3
- **接口 / 数据变化**：无服务端接口或表结构变更；仅内存态一次性认领交接与模块级 `storage` 单例监听。
- **依赖顺序**：建议在 WP4 修改 `App.tsx` 之前或之后顺序合并，避免同时改 `App.tsx`。
- **定向测试与验收**：
  - `pnpm --filter @litigation/web test`
  - 隔离 Chrome 验证：未署名输入原文→就地选甲律师保留原文；甲→乙严格隔离不串稿；单次跨标签 `StorageEvent` 仅触发 `1` 次 pending 事件。

### WP3：全局弹窗栈 `Escape` 治理 + 审批中心焦点闭合 + 未立项弹窗 `busy`/清错/兜底修复
- **目标**：一次性消除所有弹窗层 `Escape` 抢占/卡死、焦点滞留与未立项刷新提示瑕疵。
- **涵盖问题**：`R2-04`（P1）、`R2-05`（P1）、`R2-15`（P2）
- **涉及文件**：
  - `apps/web/src/useModalDialog.ts`
  - `apps/web/src/components/StandaloneTodoActions.tsx`
  - `apps/web/src/components/StandaloneTodoDocumentModal.tsx`
  - `apps/web/src/components/TeamSchedulePage.tsx`（未立项弹窗 `busy` 复位；注意与 WP5/WP6 协调）
  - `apps/web/src/components/TodayDashboard.tsx`（`!miniStandalone` 错误渲染与 `busy` 复位）
  - `apps/web/src/components/AgentApprovalCenter.tsx`
  - `apps/web/src/components/WechatConversationModal.tsx`（可选同步接入 `useModalDialog`）
- **模块归属**：Layer 0 + 模块 2/3
- **接口 / 数据变化**：无。
- **依赖顺序**：与 WP2 联测 `SettingsModal` + 脏稿原生 `<dialog>` 的 `Escape` 路径。
- **定向测试与验收**：
  - `pnpm --filter @litigation/web test`
  - 隔离 Chrome 验证：设置页脏稿原生 `<dialog>` 按 `Escape` 不误关设置；排期页叠加「未立项待办原件」按 `Escape` 逐层关闭；503→重读清单成功后红字消失且 `Escape` 可关；审批中心打开时焦点进入弹窗且关闭回焦。

### WP4：办案对话迟到回执清理外部引用 + 切线失败消息保留 + `taskStore` 版本保护
- **目标**：闭合 R1-10 与 R1-08/R1-23 的剩余竞态与展示边界。
- **涵盖问题**：`R2-07`（P1）、`R2-14`（P2）
- **涉及文件**：
  - `apps/web/src/App.tsx`（`accepted` 清理顺序与 `handleSelectThread` 回滚）
  - `apps/web/src/taskStore.ts`
  - `apps/web/src/taskDisplay.ts`
  - `apps/web/src/components/TaskStatusMenu.tsx`
  - `apps/web/src/round1Fixes.test.ts`
- **模块归属**：Layer 0（对话与任务视图）
- **接口 / 数据变化**：无。
- **依赖顺序**：与 WP2 错开修改 `App.tsx`。
- **定向测试与验收**：
  - `pnpm --filter @litigation/web test`
  - 单测覆盖：`!here()` 迟到 `accepted` 清理原线程已发引用、切线 503 保留原消息、`taskStore` 轮询低 `revision` 不覆盖、`TaskStatusMenu` 非法时间不渲染 `NaN`。

### WP5：旧版 `.doc` 失败预览重试恢复 + `pageCount=0` + DOCX 越界引用范围提示
- **目标**：闭合 R1-12 与 R1-13 在 `PreviewPane` 与 `wordEditor` 的遗留缺陷。
- **涵盖问题**：`R2-06`（P1）、`R2-13`（P2）
- **涉及文件**：
  - `apps/server/src/wordEditor.ts`
  - `apps/web/src/components/PreviewPane.tsx`
  - `apps/server/src/tests/legacyWordConversion.test.ts`
  - `apps/web/src/round1Fixes.test.ts`
- **模块归属**：Layer 0（文档解析与预览）
- **接口 / 数据变化**：仅失败记录 `pageCount` 从 `1` 修正为 `0`；不改任何接口路径，严禁触碰 OCR/SuperDoc 遥测。
- **依赖顺序**：独立，可并行实施。
- **定向测试与验收**：
  - `pnpm --filter @litigation/server test`（`legacyWordConversion.test.ts`）
  - `pnpm --filter @litigation/web test`
  - 隔离 Chrome 验证：失败 `.doc` 打开展示脱敏报错与「重新解析」按钮、无假页码；恢复转换替身后点「重新解析」成功渲染预览；单节多页 DOCX 点第 2 页引用展示范围限制提示。

### WP6：排期页外部面板刷新同步 + 残留 UTC 字符串截断日期统一本地化
- **目标**：闭合 R1-05 反向刷新滞后与 R1-14 同类残留时区缺陷。
- **涵盖问题**：`R2-12`（P2）、`R2-08`（P2）
- **涉及文件**：
  - `apps/web/src/components/TodayDashboard.tsx`
  - `apps/web/src/components/TeamSchedulePage.tsx`
  - `apps/web/src/components/CaseDismissalPanel.tsx`
  - `apps/web/src/components/PersonalLogV2Panel.tsx`
  - `apps/web/src/components/LocalScanModal.tsx`、`apps/web/src/components/drafting/TemplateCenter.tsx`（顺手修复导出文件名日期）
- **模块归属**：模块 2/3
- **接口 / 数据变化**：无。
- **依赖顺序**：在 WP3 修改完 `TodayDashboard.tsx` / `TeamSchedulePage.tsx` 之后执行，避免冲突。
- **定向测试与验收**：
  - `pnpm --filter @litigation/web test`
  - 跨日午夜时间戳（`2026-12-31T20:23:00Z`）下三处均正确输出本地日期/时分；在排期页经 `TeamTodoPanel` 改完任务关闭后立即同步且仅发 1 次 `GET /api/team-todos`。

### WP7：合同审查子项清理列表刷新与文案修正 + 疑似核查完成页明细
- **目标**：补齐 R1-07 / R1-19 漏网入口。
- **涵盖问题**：`R2-09`（P2）
- **涉及文件**：
  - `apps/web/src/components/SettingsModal.tsx`
  - `apps/web/src/components/ContractReviewCleanupCard.tsx`
  - `apps/web/src/components/SuspectDismissModal.tsx`
  - （如需补逐项字段）核查 `apps/server/src/routes/casesAndDashboard.ts` / `caseDismissalService.ts`
- **模块归属**：模块 2 / 模块 4
- **接口 / 数据变化**：确认 `POST /api/cases/dismiss-suspects` 如已返回逐项数组则仅前端展示，否则以向后兼容方式追加可选 `items` 数组（保留原有 `{ dismissed, skipped }` 顶层字段）。
- **依赖顺序**：独立，可在 WP3 后执行。
- **定向测试与验收**：
  - `pnpm --filter @litigation/server test && pnpm --filter @litigation/web test`
  - 清理独立合同审查案件后首页立即刷新；确认框与完成页均如实说明跨机标记写入。

### WP8：任务中心截断报错可看全文与对比度提升 + 云端协作文案冲突消除
- **目标**：收口 R1-21 残余可读性缺陷与设置页文案冲突。
- **涵盖问题**：`R2-16`（不协调）、`R2-17`（不协调）
- **涉及文件**：
  - `apps/web/src/components/TaskCenter.tsx`
  - `apps/web/src/components/AgentApprovalCenter.tsx`（与 WP3 错开或合并处理）
  - `apps/web/src/components/TeamCollabSettings.tsx`
- **模块归属**：Layer 0 / 模块 3
- **接口 / 数据变化**：无。
- **依赖顺序**：最后收口；之后执行全量 `pnpm build`、隔离 `pnpm test:all` 与隔离 Chrome 回归。
- **定向测试与验收**：
  - `pnpm --filter @litigation/web test`
  - 隔离 Chrome 验证：长报错有 `title` 与「展开全文/收起」，元信息与历史只读行白底对比度 `≥ 4.5∶1`；「云端协作」与「模型与密钥」文案一致。

### D2. 需拍板项（无阻塞项，仅 1 处轻量决策）
- **`R2-03`（未署名输入后就地选律师）**：推荐方案为**仅在 `previousAuthor === null` 且走「就地设置」入口时通过一次性内存交接保留未署名原文至所选律师输入框，消费即毁**（零改动后端草稿分区契约，绝不放宽 A→B 跨人隔离）。若业务方更倾向「未署名输入的日志草稿先自动落库再允许切换，但切换后必须手动复制」，可提前告知；默认按推荐方案实施。

---

## E. 明确不做事项与红线

1. **保持 DSH 引擎现状**：不替换或重写 `dsh --profile sdk` 内核、Cordis Patch（必须 `- insert:`、子进程删 `DEEPSEEK_BASE_URL`）及现有运行隔离目录 `<caseStorageRoot>/.dsh-runtime`；严禁改动 `~/.dsh`。
2. **不提前改动 v0.199 尚未实施的会话体系方案**：`R2-07` 仅修当前 `App.tsx` 的 `accepted` 清理顺序与切线回滚，不重构线程数据模型或跨端会话架构。
3. **严守 8+1 模块边界与 `db.ts` 仅末尾增量**：不跨模块耦合私有实现；本轮所有 WP **均无需修改 `db.ts` 表结构**（若未来确需建表/加列，必须仅末尾增量追加）。
4. **所有删除动作必须用户二次确认（double check）**：`R2-10` 改善单删缺少快照自愈时，**只能自动拉取快照并进入确认态，严禁一键跳过二次确认直接删除**；全站其余删除入口维持二次确认。
5. **桌面端 Only**：仅面向桌面宽度 `1280 / 1366 / 1440` 验证与排版，不投入手机竖屏响应式适配。
6. **PRO 4000 OCR 协议与串行队列红线**：不传 `model`/`engine`/`tier`/`ocr_mode`；严禁绕过 `mineruQueue`（同 Key 并发=1、单 PDF ≤20 页 / ≤20MiB）；`R2-06` 右栏预览、重新解析与登记（`previewOnly: true`）**严禁调用任何视觉模型或 OCR**，不恢复 OCR/索引文本预览入口。
7. **SuperDoc 许可与遥测红线**：必须保持 `telemetry: { enabled: false }`，不得恢复 ONLYOFFICE 或默认遥测。
8. **坚果云 8 条防冲突红线**：严禁将 `.litigation-harness.db` / `-wal` / `-shm`、本机进程锁、`.dsh-runtime` 或个人 API Key 写入坚果云同步目录；团队协同写入须经 `nutstoreGuard.ts`。
9. **金助理冻结红线**：默认保持 `KINGLEX_ENABLED` 关闭（全部 `/api/kinglex/*` 返回 `503`），不擅自开启，不修改历史未决台账。
10. **合同审查分类红线**：合同审查/审核/审阅/修订/修改及协议审查一律归属常年顾问（`retainer`），严禁计入非诉专项（`non_litigation`）。
11. **真实数据与运行环境保护**：开发测试一律使用隔离临时目录与随机回环端口，严禁使用真实案卷根目录 `/Volumes/external 4t/自研harness`、真实 `.env` 密钥或外网真实模型/OCR；严禁将密钥/票据/日志入库。

---

## F. 未测项与残留风险

### F1. 本轮明确未测项（不得冒充通过）
1. **`test-workbench-ux-remediation.mts` 的 `A1`（600s 真实等待长任务心跳）**：未设置 `UX_A1_REAL_WAIT=1`，记录为 `untested`（其余 25/25 项均在隔离 Chrome 中通过）。
2. **真实 LibreOffice 成功转换合法旧版 `.doc`**：本轮 `LIBREOFFICE_BIN` 仅使用可控失败脚本验证了错误脱敏、拒绝失败缓存与前端隐藏重试按钮；真实 `soffice` 转换复杂排版 `.doc`、超时强杀与二次恢复成功的真机路径未测。
3. **SuperDoc 画布真实排版编辑与保存回读**：仅验证了 `docx-preview` 原件预览 ↔ 纯文本正文级编辑往返；未在 Chrome 中执行 SuperDoc 富文本画布修改→保存→版本回读→脏稿拦截切署名（R1-03 富文本分支）。
4. **真实外部联调场景**：未调用真实 DeepSeek/Qwen 模型、真实 PRO 4000 OCR 网关、真实微信 Bot 收发消息、真实坚果云多机冲突同步与金助理托管浏览器。
5. **其他专项脚本未逐一运行**：除 `pnpm test:all`（含 server/web/collab/mcp/vendor/module7）与 `test-workbench-ux-remediation.mts` + 自编 `verify-round2.mts` 外，`apps/server/scripts/test-*.mts` 中其他历史专项脚本（如微信、事实大事记、文书生成等长跑脚本）本轮未逐一执行。
6. **真实双浏览器标签页跨页同步**：`R2-11` 跨标签 `storage` 重复派发是通过同页 `new StorageEvent('storage', ...)` 复现验证的，未开启两个真实独立标签页并发编辑。
7. **合同审查完整端到端流程与多文件真实入卷**：仅验证了合同审查页 `1280×768` 渲染与源码核对，未运行完整合同审查任务生成红线/清洁版及转换至 `retainer` 容器。

### F2. 残留风险提示
- **弹窗栈混合架构风险**：除 `useModalDialog` 外，仓库中仍有约十余个弹窗（如 `GlobalIntakeModal`、`CaseInfoPanel` 内弹窗、`CaseIntakeWizard`、`DeadlineEditorModal`、`ToLogConfirmDialog`、`TemplateCenter`、`ContractReviewView` 转换弹窗）使用独立键盘逻辑或未接 `useModalDialog`；WP3 将 `useModalDialog` 改为非抢占原生 `<dialog>` 并接入 `StandaloneTodoDocumentModal` 可消除已知双层冲突，但后续新增嵌套弹窗须统一复用 `useModalDialog`。
- **实施者回归风险**：`App.tsx`、`TeamSchedulePage.tsx` 与 `TodayDashboard.tsx` 在 WP2/WP3/WP4/WP6 均有修改，切勿并行盲改，须按 WP 顺序逐包提交并跑定向单测。

---

## G. 给实施者（Claude Code / DeepSeek flash）的一页式执行摘要与已覆盖清单

### G1. 一页式执行指引
1. **推荐执行顺序（防文件碰撞）**：
   - `WP1`（`routes/intake.ts`, `intakeEngine.ts`, `GlobalIntakeModal.tsx`）→ `WP2`（`DailyCaseLog.tsx`, `workAuthor.ts`, `App.tsx`）→ `WP4`（`App.tsx`, `taskStore.ts`, `taskDisplay.ts`, `TaskStatusMenu.tsx`）→ `WP3`（`useModalDialog.ts`, `StandaloneTodoActions.tsx`, `StandaloneTodoDocumentModal.tsx`, `TeamSchedulePage.tsx`, `TodayDashboard.tsx`, `AgentApprovalCenter.tsx`）→ `WP6`（`TodayDashboard.tsx`, `TeamSchedulePage.tsx`, `CaseDismissalPanel.tsx`, `PersonalLogV2Panel.tsx`）→ `WP5`（`wordEditor.ts`, `PreviewPane.tsx`）→ `WP7`（`SettingsModal.tsx`, `ContractReviewCleanupCard.tsx`, `SuspectDismissModal.tsx`）→ `WP8`（`TaskCenter.tsx`, `AgentApprovalCenter.tsx`, `TeamCollabSettings.tsx`）。
2. **必保优先级的 7 项 P1（逐条核销）**：
   - `R2-01`：`routes/intake.ts:749-758` 透传 `allowedFields`/`lockedFields`/`items` 并补路由集成测试；
   - `R2-02`：`intakeEngine.ts:1945` 改用 `listPendingIntakeCommitOperationsWithDiagnostics()`，遇 `unreadableCount > 0` 抛 `503 INTAKE_DEPENDENCY_UNAVAILABLE`；
   - `R2-03`：`DailyCaseLog.tsx` 未署名（`author === null`）就地选律师保留当前输入原文，同时严保甲→乙零串稿；
   - `R2-04`：`useModalDialog.ts` 放行顶层 `dialog[open]`、改为非捕获抢占并将 `StandaloneTodoDocumentModal` 入栈；
   - `R2-05`：`StandaloneTodoActions.tsx` 补卸载 `onBusyChange(false)` 与 `retryRefresh` 成功清错，`TodayDashboard.tsx` `!miniStandalone` 分支渲染错误；
   - `R2-06`：`PreviewPane.tsx` 对 `parseStatus === 'failed'` 的 `.doc` 显示 `doc.parseError` 与「重新解析」按钮且不误调 OCR；`wordEditor.ts` 失败落库 `pageCount: 0`；
   - `R2-07`：`App.tsx:1427` 将 `updateExternalRefsForKey` 移至 `if (!here()) return;` 之前，且 `handleSelectThread` 失败回滚恢复旧 `messages` 快照。
3. **验证与交付闭环（遵循 `AGENTS.md`）**：
   - 每个 WP 完成后运行对应定向单测；全部完成后执行：
     1. `pnpm build`（exit 0）；
     2. 隔离环境单次 `pnpm test:all`（全部 0 失败 / 0 取消）；
     3. 隔离 Chrome 回归（`apps/server/scripts/test-workbench-ux-remediation.mts` + 针对 `R2-01`～`R2-17` 的 Chrome 复测）；
     4. 新增 `docs/handover/HANDOVER_v0.198.md`，同步更新 `docs/handover/README.md`、`CHANGELOG.md`、`README.md`，本地提交、打 `v0.198` annotated tag、自动推送并按授权重启验证本机 `3090`。

### G2. Round 2 实际已覆盖清单
- **文档与纪律复核**：`AGENTS.md`、`docs/AI_WORK_DISCIPLINE.md`、`docs/architecture/modules.md`、`docs/handover/README.md`、`docs/handover/HANDOVER_v0.197.md`、`docs/WORKBENCH_AUDIT_RECTIFICATION_ROUND1_SPEC_v0.197.md` 及 Round 1 全部 4 个代码提交（`772c902`、`554a310`、`390a992`、`ea969c0`）。
- **自动化基线**：`pnpm build`（exit 0）、隔离 `pnpm test:all`（server 1141 + web 552 + collab 69 + mcp 6 + vendor 143+1 + module7 PASS，exit 0）、隔离 Chrome `test-workbench-ux-remediation.mts`（25 pass / 0 fail / 1 untested `A1`）。
- **Round 1 逐项复核**：全部 `R1-01`～`R1-24` 均已逐条核对源码实现、单测与隔离 API/Chrome 实测行为（11 closed / 13 partial）。
- **全量页面与链路巡检**：
  - 顶栏（`TopBar`、`TaskStatusMenu`、`AgentApprovalCenter`）
  - 工作台首页（`TodayDashboard`、`DailyCaseLog`、`DashboardMiniCalendar`、`CaseCardGrid`、`WechatAssistantCard`）
  - 案件三栏工作区（`FolderTree`、`ChatThreadBar`、`CaseCommandBar`、`PreviewPane`、`CaseTodosView`、`CaseLogsView`、`CaseLogPanel`、`CaseLogExportControls`、`CaseInfoPanel`、`DeadlinesPanel`、`DeadlineEditorModal`）
  - 收件箱（`GlobalIntakeModal`、`routes/intake.ts`、`intakeEngine.ts`）
  - 排期与团队协同（`TeamSchedulePage`、`StandaloneTodoActions`、`StandaloneTodoDocumentModal`、`TeamTodoPanel`、`TeamCollabSettings`、`PersonalLogV2Panel`）
  - 任务记录与设置（`TaskCenter`、`taskStore.ts`、`SettingsModal`、`WorkAuthorSettings`、`CaseDismissalPanel`、`BulkCaseActionModal`、`SuspectDismissModal`、`ContractReviewCleanupCard`、`LawyerRosterPanel`）
  - 合同审查（`ContractReviewView` 布局与 `retainer` 分类边界核对）
  - 全局删除二次确认扫描、UTC 字符串日期截断扫描、`keydown` Escape 监听全量扫描、桌面 `1280×768` / `1366×768` / `1440×900` 几何溢出与顶栏裁切验证。
