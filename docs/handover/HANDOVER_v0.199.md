# v0.199　Round 3 全量功能审计整改（Antigravity neon 审计 → Claude Code / DeepSeek flash 实施，三轮闭环）

2027-01-01 · 基线 v0.198（`a966069`） · 审计规格 `docs/WORKBENCH_AUDIT_RECTIFICATION_ROUND3_SPEC_v0.199.md`

## 改动背景与思路

按用户“Codex 全量审计 → Claude Code 整改循环 3 次；Codex 额度不够就用 Antigravity neon 审计”的安排，执行 **Round 3（最后一轮）**。Codex 额度仍受限到 7:31，因此继续由 **Antigravity（`gemini-4-neon-xhigh`、xhigh 思考）** 完成 v0.198 的独立只读审计与隔离验证：

- 逐项复核 Round 2 全部 17 项：**12 closed / 5 partial / 0 not fixed / 0 regressed**（`R2-03`、`R2-04`、`R2-06`、`R2-09`、`R2-10` 有残留并分别归入 R3 缺陷）；
- 运行隔离 `pnpm test:all`（服务端 1143、前端 555、协作 69、MCP 6、vendor 143+1、module7 PASS）、既有隔离 Chrome 回归（25 通过 / 1 未测 A1）与自编 Chrome/API 审计脚本；
- 新发现 **8 项**：**P0 0 / P1 3（`R3-01`～`R3-03`）/ P2 4（`R3-04`～`R3-07`）/ 不协调 1（`R3-08`）**，并给出 WP1～WP5 工作包。

协调者（Claude Code，`deepseek-flash[1m]`、max 思考）按 WP1～WP5 完成全部 8 项整改并补齐回归测试。整改严守红线：保持 DSH 引擎不变、不提前改动 v0.199 会话体系方案、无数据库表结构迁移（`db.ts` 未改）、所有删除/移出二次确认与摘要绑定只强化不放宽、桌面端 only、右栏预览/重新解析全程不触发 OCR、SuperDoc `telemetry` 保持禁用、不触碰真实案卷/主数据库/坚果云/微信/金助理/真实模型。

## 改动内容（对应 R3 编号 / WP）

### WP1　未署名交接防覆盖目标律师既有草稿、清幽灵稿与边缘保稿（R3-01，P1）

- `DailyCaseLog` 新增 `handoffConflict` 状态与 `handoffConflictRef`、`handedOffUnassignedRef`、`unassignedHandoffActiveRef`、`draftLoadFailedRef`：
  - 未署名原文 `X` 就地选/新建律师后，若目标律师已有不同的未发服务端草稿 `Y`，**严禁自动覆盖**：保留 `X` 在输入框、不把 `usable(Y)` 绑到 `draftRef`，自动保存/卸载/显式切换 flush 全部暂停；在输入框上方显示冲突卡片（并列展示 `Y` 与 `X`），提供「合并两份内容」「使用未署名原文覆盖」「保留律师原稿」三项显式操作；选择前绝不 `PUT` 覆盖服务端旧草稿，提交按钮禁用并提示。
  - 合并/覆盖/恢复分别以 `usable` 的 `expectedVersion` 对齐后再保存/回退；输入框编辑内容仍作为新稿来源。
  - 就地交接前 `prepareUnassignedHandoff()` 先尽力清理 `local:default` 槽位的旧自动草稿（`discardLogDraft`），并在旧实例卸载钩子中对已交接/冲突/读失败态直接跳过写回，杜绝 `local:default` 幽灵稿。
  - N03 草稿读取失败 `catch` 保留现有原文与日期（不再清空 `editorContextRef`），并设置 `draftLoadFailedRef` 暂停自动保存避免盲写；云端 `remote` 初始化切换 `ownerKey/scope` 时，对同一律师尚未落盘的交接原文保留不清空，并按远端草稿重新判定冲突。
  - 冲突未处理时用户仍可切换其他律师（不阻塞署名切换）；新稿与日期暂存在内存 `pendingAuthorHandoffConflicts`，切回原律师时恢复冲突提示，确保 `X`、`Y` 两份原文零静默丢失；甲→乙切换仍零串稿。
  - 冲突卡片含 `data-testid="daily-handoff-conflict"`，两个表单布局（万能入口与普通记录）均渲染。

### WP2　移出摘要/确认范围闭环、合同清理真实改名披露与去标文案（R3-02 P1、R3-08 不协调）

- **单案移出绑定预检摘要**：
  - `CaseInfoPanel` `onDismissCase(impactDigest)` 透传 `dismissImpact.digest`；`App` 显式提交 `api.dismissCase(caseId, { confirmed: true, impactDigest })`；遇到 `409 DISMISS_IMPACT_CHANGED` 时弹窗保留、提示重新核对并自动重拉最新 `previewDismissImpact`。
  - `protectDirtyPreview()` 被取消时返回 `false`，移出弹窗不静默关闭；成功 toast 在发生 `folderRename` 时披露「目录已去除案件类型标记并重命名为「新路径」」；案件列表刷新失败单独提示。
  - `api.dismissCase` 响应类型补充可选 `folderRename`。
- **合同审查清理绑定确认集合与真实结果**：
  - `ContractReviewCandidate` 追加可选 `impactDigest`、`willRename`、`newFolderName`；`listStandaloneContractReviewCases()` 复用 `previewCaseDismissalImpact` 生成摘要与改名预告。
  - 服务端路由移除 `directUser` 现场伪造确认的直通后门，统一强制提交 `confirmations`；路由 precheck 与 `cleanupStandaloneContractReviewCases` 均校验确认数量/集合与逐案摘要，候选集合或摘要任一变化返回 `409 DISMISS_IMPACT_CHANGED` 整批拒绝（新增候选不会被顺带移出）。
  - 执行时保留 `dismissCase` 返回值：`dismissed[]` 写入最终 `rootPath`，并可选附带 `originalRootPath`、`folderRename`（`ContractReviewCleanupResult` 向后兼容）。
  - `ContractReviewCleanupCard` 预览行标注「将去除案件类型标记并重命名」并带新目录名 `title`，确认框补充去标改名说明；提交携带逐项 `confirmations`；遇到 `409` 自动重拉候选并清空旧结果；结果区逐项展示已移出案件、最终目录与「目录已去除案件类型标记并重命名：原目录 → 新目录」。
- **R3-08**：`BulkCaseActionModal` 与 `SuspectDismissModal` 完成页文案由错误的「去除『结案』标记」改为准确的「目录已去除案件类型标记并重命名」。

### WP3　高频弹窗统一入栈，消除跨栈 Escape 劫持（R3-03，P1）

- `useModalDialog` 扩展选项：`shouldIgnoreEscape(event)`（交给内部更细层控件优先处理）、`skipAutoFocus`、`skipRestoreFocus`；仍保持冒泡监听、原生 `dialog[open]` 优先、仅栈顶消费 Escape、`busy` 时阻止 Escape 关闭、关闭回焦。
- **首批必接**：
  - `AgentApprovalCenter` 接入 `useModalDialog`（`skipAutoFocus/skipRestoreFocus`，保留自定义精确聚焦与触发器回焦），移除独立 `window keydown`；`shouldIgnoreEscape` 保留内部「核对审批对象」`alertdialog` 优先取消；
  - `GlobalIntakeModal` 接入 `useModalDialog(open, requestClose, { busy })`，移除独立 Escape 监听；
  - `TeamTodoPanel` 三层入栈：主面板、详情抽屉（`role="dialog"`）、新增任务表单（`busy: creating, skipAutoFocus: true` 保留 textarea 自动聚焦），Escape 逐层关闭；
  - `CaseInfoPanel` 3 个内联弹窗（正式归档核对、确认移除当事人、确认移出平台）接入 `useModalDialog`，补齐 `role="dialog" aria-modal="true" aria-label`、`tabIndex=-1`，归档/移出进行中阻断 Escape。
- **同批补齐高频弹窗**：`InternalReportView`、`SupplementReviewModal`（busy）、`ContractReviewView` 的 `TempProjectConvertModal`（busy）、`DeadlineEditorModal`（busy）、`CaseLogHistory`（busy）与 `DeletedCaseLogs`、`CaseOcrModal`（busy: running）、`LocalScanModal`（busy: candidateAction）、`PendingReviewModal`、`ToLogConfirmDialog`（busy）统一接入并补齐 `ref/tabIndex`。

### WP4　上传失败 Word 统一 `pageCount=0`、失败态禁用编辑与收件箱 503 报错保真（R3-04 P2、R3-05 P2）

- **R3-04**：
  - `apps/server/src/routes/intake.ts` 上传初始化文档与 `catch` 失败落库均写 `pageCount: 0`（仅成功解析写入 `parsed.pageCount`），与 `register-file` 语义一致；`db.mapDocRow` 既保留 0。
  - `PreviewPane` 新增 `wordEditBlocked = doc && isDocx && doc.parseStatus === 'failed'`：禁用「编辑 Word」按钮与打开方式下拉中的「轻量 Word 格式微调」「正文级编辑」选项（按钮含原因 `title`），`handleViewModeChange`/`handleOpenAction` 遇到失败态给出提示并留在原件预览；若处于编辑态则自动退回 `native`；重新解析成功后恢复可用，全程不触发 OCR/视觉模型。
- **R3-05**：`GlobalIntakeModal.ensureStagedSnapshot` 返回值改为判别联合 `{ ok: true; snapshot } | { ok: false }`；单删补拉遇到 `503 INTAKE_DEPENDENCY_UNAVAILABLE` 等失败只保留真实「读取暂存清单失败：…」提示，不再被「暂存清单已更新，该材料可能已不在暂存区」覆盖；只有 `200` 且条目确实不在最新快照时才提示已不在暂存区，仍在时继续展开二次确认条。

### WP5　跨机重建刷新列表与内部审查报告透传 SHA-256（R3-06 P2、R3-07 P2）

- **R3-06**：`CrossMachineSyncCard` 新增可选 `onCasesChanged`；非 dry-run 且 `created + bound + pathUpdated > 0` 时调用刷新，刷新失败在通知中如实说明；`SettingsModal` 向 `CrossMachineSyncCard` 传递 `onCasesChanged`；dry-run 不触发刷新。
- **R3-07**：`ContractReviewView` 的 `fullReportData` 改存 `{ data, sha256 }`，打开/切换/关闭正确设置与清空，`<InternalReportView data={fullReportData.data} reportSha256={fullReportData.sha256} />` 展示后端真实 64 位底稿 SHA-256，不再显示「未提供」。

## 修改文件清单

相对 v0.198 共 **38 个文件（修改 35 / 新增 3，含文档 2 份）**：

- 新增测试：`apps/web/src/round3Fixes.test.ts`（5 项 R3 回归）；更新 `apps/server/src/tests/legacyWordConversion.test.ts`（新增上传失败 `pageCount=0` 用例）、`contractReviewCleanup.test.ts`（确认集合/摘要 409 与最终路径/改名断言）、`apps/web/src/round2Fixes.test.ts`（同步去标文案断言）、`apps/web/src/caseReconcile.test.ts`（同步 `onDismissCase(dismissImpact.digest)` 接线断言）。
- 新增文档：`docs/WORKBENCH_AUDIT_RECTIFICATION_ROUND3_SPEC_v0.199.md`（Antigravity Round 3 审计 Spec 存档）、本交接与版本记录。
- 共享类型：`packages/shared/src/types.ts`（合同清理候选/结果可选字段，无既有字段破坏）。
- 服务端：`apps/server/src/contractReviewCleanup.ts`、`apps/server/src/routes/casesAndDashboard.ts`、`apps/server/src/routes/intake.ts`。
- 前端：`apps/web/src/useModalDialog.ts`、`App.tsx`、`api/casesAndDashboard.ts`、`components/DailyCaseLog.tsx`、`CaseInfoPanel.tsx`、`ContractReviewCleanupCard.tsx`、`CrossMachineSyncCard.tsx`、`SettingsModal.tsx`、`ContractReviewView.tsx`、`PreviewPane.tsx`、`GlobalIntakeModal.tsx`、`BulkCaseActionModal.tsx`、`SuspectDismissModal.tsx`、`AgentApprovalCenter.tsx`、`TeamTodoPanel.tsx`、`InternalReportView.tsx`、`SupplementReviewModal.tsx`、`DeadlineEditorModal.tsx`、`CaseLogHistory.tsx`、`CaseOcrModal.tsx`、`LocalScanModal.tsx`、`PendingReviewModal.tsx`、`ToLogConfirmDialog.tsx`。

## 新增/变更接口

- **`GET /api/cases/contract-review/candidates`**：`ContractReviewCandidate` 新增可选 `impactDigest`、`willRename`、`newFolderName`。
- **`POST /api/cases/contract-review/cleanup`**：本就存在的 `confirmations` 字段成为强制校验（移除本机直连自动生成后门）；候选集合数量或摘要变化返回 `409 DISMISS_IMPACT_CHANGED`。
- **合同清理结果**：`dismissed[]` 回传最终 `rootPath`，新增可选 `originalRootPath`、`folderRename`。
- **`POST /api/cases/:caseId/dismiss`**：服务端路由未改，前端直连现已显式回传预检 `impactDigest`；前端响应类型补充可选 `folderRename`。
- **`POST /api/cases/:caseId/upload`**：失败记录落库 `pageCount: 0`（响应字段语义与 `register-file` 对齐）。
- **无数据库表/迁移改动**；无新增 API 路径。

## 已实测项

- **构建**：`pnpm build` exit 0；最终首页资源 `assets/index-apvJgY1s.js`、`assets/index-B3fvl2Np.css`。
- **定向测试**：服务端 7/7（contractReviewCleanup、legacyWordConversion、intakeClearRoute、intakeGuidanceRoute）；前端 8/8（round2Fixes、round3Fixes）。
- **全量测试**：`pnpm test:all` exit 0；服务端 **1144/1144**、前端 **560/560**、协作 69/69、法律 MCP 6/6、委托生成器 Python **143/143** + 执行计算 1/1、module7 `RESULT: PASS`（新增 `round3Fixes` 5 项与上传失败用例 1 项；增强合同清理确认集合/摘要测试；同步 `round2Fixes`/`caseReconcile` 接线断言）。
- **既有隔离 Chrome 回归**：`apps/server/scripts/test-workbench-ux-remediation.mts`（隔离临时根/随机端口/独立 Profile）exit 0，**25 passed / 0 failed / 1 untested（A1 600 秒真实等待）**；与 `test:all` 并发时曾因脚本自身未等待「查看全部」按钮出现而超时一次，单独复跑通过，已如实记录不掩盖。
- **Antigravity 原 Round 3 审计脚本复测**（`/tmp/r3v199-audit/verify-round3.mts` → 补丁副本 `/tmp/r3v199-audit/verify-round3-rerun.mts`，隔离临时根/随机端口/独立 Chrome/替身；补丁仅在验证 `409` 保留移出弹窗后补按一次 `Escape` 关闭弹窗以继续后续用例）：**exit 0、`TOTAL-PAGE-ERRORS: ZERO`、1280/1366/1440 七视图（home/schedule/caseChat/caseInfo/caseLogs/tasks/contract）全部 `scrollWidth === innerWidth`、`overflowX: false`、`headerHeight: 52`**。关键场景结果：
  - **R2 复核**：R2-01 guidance（批量 2/锁定字段不穿透/过期版本拒绝/旧客户端降级）、R2-02 损坏操作记录 503 且原件 `rawAfter:200`、R2-04 设置+目录选择双层 Escape、R2-05 未立项 503→重读→Escape、R2-06 失败 Word 重新解析恢复 2 节、R2-07 切线失败保留消息、R2-08 无截止日团队日期 `01-01`、R2-09 清理刷新/排除文案、R2-11 pending 单次与 panelPrefs 活动署名、R2-12 排期同步 `teamGetCount:1`、R2-13 DOCX 单节提示/双节无提示、R2-15 审批点击+事件焦点入窗回焦、R2-16 长报错展开/折叠与元数据对比度、R2-17 协作文案均 CLOSED/CHECKED 正常；`R2-10` 的 503 错误横幅与单删/清空互斥正常（脚本中 `commitSummary` 子步仍因脚本自身未勾选归档项而 `false`，与审计 Spec F1 记录一致，另有源码与 `round2Fixes` 断言覆盖）。
  - **R3-01**：`r203TextPreservedOnInlinePick: true`、`authorAfterL2` 为乙律师、`l2HeroVal: ""`、`r203AtoBZeroLeak: true`；目标律师服务端草稿 2.6 秒后仍为 `甲律师原有重要未发草稿_不应被静默覆盖`（`r3ExistingTargetLawyerDraftSilentlyOverwritten: false`）；`local:default` 无残留（`r3GhostDraftLeftInLocalDefault: false`）。
  - **R3-02**：单案移出确认后按 Escape 可关闭（`dismissClosedOnEsc: true`）；改变影响清单后请求体携带 `{"confirmed":true,"impactDigest":"…"}`，服务端返回 **409** 且 `caseStillExists: true`（PROTECTED）；合同清理检查后卡片/确认框含跨机排除与改名说明，磁盘目录真实去标改名，`cleanupCardMentionsRename: true`，新增候选整批 409（服务端测试）。
  - **R3-03**：`r3TeamTodoPanelRespondsToEsc: true`；底层 `actionStandalone` 上叠开审批中心按 Escape 后 `{actionModal:1, approvalModal:0}`，`r3UseModalStoleEscFromApprovalCenter: false`；嵌套原件弹窗逐层关闭 `{actionModal:1, docModal:0}`。
  - **R3-04**：上传失败旧 Word `uploadedPageCount: 0`、`r3UploadFailedStillPageCount1Bug: false`；失败 Word 预览「编辑 Word」不可用（`r3EditWordStillEnabledOnFailedDoc: false`），「重新解析」恢复为 2 节 DOCX。
  - **R3-05**：缺快照单删补拉遇 503 时最终 toast 为 `读取暂存清单失败：暂时无法核实暂存材料关联的待办与归档操作，请稍后重试`，`r3Real503ToastOverwrittenByNotFoundMsg: false`。
  - **R3-06 / R3-07 / R3-08**：分别由 `round3Fixes.test.ts` 接线断言、Chromium 清理/疑似核查完成页实测 `suspectDoneWronglySaysJieAn: false` 与文案准确覆盖。
- **本机 3090 重启与首页资源核对**：旧 v0.198 进程（PID 61748）优雅停止后，已从 main 工作树 v0.199 构建产物启动单端口服务（PID 4904）；`GET /api/health` 返回 `{"ok":true,"storageRoot":"/Volumes/external 4t/自研harness","engine":"dsh","model":"Qwen4-35B-A3B-uncensored-NVFP4"}`；首页 200 且加载 `assets/index-apvJgY1s.js`、`assets/index-B3fvl2Np.css`（均 200）；日志写入私有 `~/.litigation-harness/logs/3090-v0199.log`（`0600`，未输出启动票据）。

## 未测项与遗留风险

- **真实 LibreOffice / SuperDoc 富文本 / 真实模型 / OCR / 坚果云 / 微信 / 金助理**：延续隔离替身边界，未触发真实外部服务。
- **A1 600 秒真实长任务等待**：既有 Chrome 回归仍未开启 `UX_A1_REAL_WAIT=1`（untested）。
- **合同审查完整端到端流水线**：未运行真实合同审查生成红线/清洁版；`reportSha256` 以源码与单测接线核验，Antigravity 原脚本未覆盖真实生成。
- **真实双机坚果云冲突同步与 `remote` 协作后端**：本轮仅单机隔离与前端行为验证。
- **其余历史专题长跑脚本**：`apps/server/scripts/test-*.mts` 中除 `test-workbench-ux-remediation.mts` 外未逐一重跑。
- **冲突新稿的内存暂存**：R3-01 冲突未处理时切换署名依赖标签页内存 `pendingAuthorHandoffConflicts` 恢复；刷新/关闭页面会丢失该未采纳新稿（目标律师服务端旧稿始终完好）。后续如需要可再评估持久化草稿隔离槽。
- **存量历史失败记录**：v0.198 之前经旧上传入口写入数据库的失败 `.doc` 记录可能仍保存 `page_count=1`；本轮按 R3 Spec 最小改法仅修正新写入（上传/登记均写 0），未改动 `db.ts` 读取映射；重新解析或后续新登记会刷新为真实页数/0。
- **弹窗栈存量**：本轮已覆盖 Spec 指定的全部首批与同批高频弹窗；其余低频弹窗后续新增应统一复用 `useModalDialog`，避免回退到独立 window 监听。
- **既有排后项**：v0.199 会话体系专题（审批板块移除、主页问 AI 等此前用户方案）仍需按后续专题另行推进，不在本次三轮审计循环内。

## 下一步

三轮审计整改循环（Round 1 → Round 2 → Round 3）完成并闭环；后续可按用户新指令推进 v0.199 会话体系等独立专题。
