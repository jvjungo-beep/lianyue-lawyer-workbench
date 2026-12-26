# v0.182　复审整改：批次 0–4（业务写入边界、日志回退、备份选包、合同转正、专业与归档）

2026-12-27 · 基线 v0.181（`8b8abd6`） · 工作分支 `fix/rectify-v0182`（按独立非同步工作树实施后快进集成）

## 背景与思路

按 2026-12-27 复审整改 Spec 的批次 0–4 实施。目标是先关闭错发/错案/串稿/错删/假成功等高危缺口，再补业务写入、日志与团队、专业与易用性。全程仅使用隔离合成数据、临时库、替身通道与本地端口；未进行真实外发、真实数据清理/迁移、生产调用、云端切换或开启金助理。保留既有法院短信 PDF 原私聊可信自动发回（v0.181）与母文件夹状态继承（v0.180）行为。

## 分轮提交（均在 v0.182 分支）

- `38b79f7` N01/R01/N02：微信逐件发送找回原回执并阻断自动扫描歧义。
- `5de0d5f` N03/N04/N05/N06/R04：日志草稿隔离、内部标志、版本删除、回退校验、丢号恢复。
- `8be1f19` R05/R06/R07/N07/R11/R12/R15/N15/R13/N13：暂存原稿、命令草稿、提醒补建、AI 改字段范围、总控指纹/匹配、档案同步分离、合同转正白名单与断点恢复。
- `21ebb7f` R10c/R10a/R10b/R09：未委托日志回退、备份只读盘点与选包/验包、团队接手与状态投影。
- `40c09e5` R14/R16/N16/R17/R18/R19/R20/R21/R10a：长材料码点范围、识别尝试持久化、刑事页面覆盖、署名与设置分离、律师函保存核对、模板搜索/20 份上限、任务中心回查、正式归档、备份空间预览。
- `3dc6024` v0.182 收尾：团队待办状态详情、降级缓存隔离与内置律师函检索。
- `d82e90b` V 类证据/缺环境清单与 V05 空白表（文档）。

## 改动内容与接口

### 批次 1（立即保护）
- **N01/R01 微信逐件发送**：`service.ts` 生成逐件 `courtDeliveryIntentId` 并登记台账，发送前逐件校验群聊、解绑/换绑、来源证据（sourceMessageId/contextToken/bindingEpoch/sha256）；未决只允许核对，不自动重发；重开按文件+类型对象查询找回原回执；`GET /api/wechat/files/:id/deliveries` 与 `GET /api/wechat/deliveries/:operationId` 要求直接用户且验权；已受理后独立预览可再次发送。
- **N02 自动扫描**：`autoReconcileService.ts` 对重复标识、同名异案、权限/占位/不完整扫描均不自动写入，返回待人工核对候选；目录重定位用 `mapping_version` 条件更新防止竞争覆盖。
- **N03/N04/N05/N06/R04 日志**：`local_log_drafts` 增 `client_visible`/`operation_id` 与 owner/scope/case/log 隔离、expectedVersion 条件更新；`local_pending_intents` 服务端持久待决；删除/回退固定所见版本、操作号与一次性确认；`restoreLogVersion` 校验结构化回执并拒绝旧/错回执；转日志服务端 pending 恢复、owner 隔离与待核实状态。

### 批次 2（文件与业务写入）
- **R05/R06/R07/N07/R11**：`DailyCaseLog` 未署名草稿不丢、切号冻结、暂存卡片可核验/恢复不覆盖；`CaseCommandBar` 卡片写后读回、旧结果只清捕获版本原文；`intakeEngine` 冻结请求/计划指纹并补建缺失提醒占位；`applyIntakeGuidance` 严格按选中项与 allowed/locked 字段过滤、编辑版本与迟到响应保护。
- **R12 总控同步**：`businessControlImport.ts` 预演指纹覆盖源副本摘要、日期边界、选项、人工映射、案件/台账/别名/绑定/可移植 ID 快照；目录与案号相悖保持待选；人工指定失效不回退；备份成功后在事务内全批复核，变化 409 零业务写；预演逐行显示来源/候选/目标/原值/新值。
- **R15/N15 档案分离**：新增 `POST /api/cases/:caseId/retainer/profile-sync`，生成文书不再先 PATCH 档案；同步需显式授权、原档案版本、字段白名单、逐字段 diff、操作号幂等回放；移除当事人需姓名集合二次确认；向导默认不勾选同步，文件/档案回执分开，失败/冲突只补档案不重新产件；`CaseInfoPanel` 移除当事人先弹姓名与影响二次确认。
- **R13/N13 合同转正**：`convertTempProject` 要求逐件 `artifacts` 白名单（原件/批注版/清洁版），强制 `report` JSON 仅留本机；写首件前冻结目标、模式、逐件摘要与操作号；新表 `contract_review_conversion_plans` 记录状态；换目标/改计划 409，断点只补缺件，同名异内容或源变化整批停止；前端初始空选目标、批注默认不选，展示已完成/待补/待核实；模块 4 Spec FR-4-07-04 已同步收窄。

### 批次 3（日志与团队）
- **R10c**：新增 `/api/team-collab/unassigned-logs` 系列接口（列表、已删、versions、baseline、restore-preview、confirm、restore）；禁止与 `caseIds` 混传、单次 ≤100、逐条校验无案归属；`DailyCaseLog` 空列表与日志行提供历史/已删入口、草稿三方对照、复制只进草稿；离线显示版本待核实；已删恢复绑定一次性确认；旧无基线记录只建立可证明当前版。
- **R10a/R10b**：`LogBackupSettings` 改为由本机服务列出批准私有目录候选/旧验包记录，一次性 `selectionId` 绑定真实路径/大小/摘要/主体与 5 分钟有效期；verify 拒绝仅路径+布尔值并在消费前复核路径变化；结果分列完整性/来源/版本/可恢复性；只读容量盘点说明每份保护原因、A/A/B/C 三份、复用不改创建时间、预计可释放量与未知项，清理执行停用。备份计划增加空间峰值/余量/新旧并存提示。
- **R09**：`TeamTodoEventType` 增 `accepted`，协作服务迁移 `0015_todo_accepted_event.sql`；仅当前受派人可按 base/版本追加 accepted，只推进版本不改状态/负责人，改派需重新确认；评论独立追加；`getCollabSyncStatus` 增加保护级别/访问状态/授权有效期（min(离线 8h、部署时限、凭据到期)）/目录写入/试点受理/中央持久/设备版本未知/逐条回执/案件映射；降级或撤权时缓存读取立即隔离；设置页、案页、待办详情展示分层状态。

### 批次 4（专业与易用性）
- **R14**：`sourceExcerpt.ts` 按 Unicode 码点取前/尾段，返回总页/字数、实际页段、缺文字页、截断遗漏提示（元数据独立提示，不混入请求正文）；`/api/drafting/source|upload` 支持 `range/limit/expectedSourceSha256`；证据面板与律师函支持校验原件摘要后改选尾段，实际请求仅含片段正文。
- **R16/N16**：事实梳理每次识别登记独立尝试（`fact_chronology/.attempts`）并持久保留失败、页段、重试来源与恢复标记；`FactChronologyPanel` 列表刷新不清失败，按 attemptId 展示并提供原材料续办重试；刑事阅卷报告与面板按已知页数展示已读/未读/失败/范围外/未知页数与旧版无锚点待核实。
- **R17**：`DailyCaseLog` 就地选择或新增署名（稳定 ID 区分同名、关闭保留原稿）；`SettingsModal` 测试连通性只使用临时输入不落盘，模型/OCR 分别保存并逐服务回执，不再自动绑定云端协作；`WorkAuthorSettings` 显示稳定 ID。
- **R18**：目录搜索改为“搜文件名或目录”并说明不检索正文；工作区布局偏好按本机署名者 ID 隔离，无偏好回默认布局。
- **R19**：模板搜索去空白统一检索内置与导入（含内置律师函）；会话留版达 20 份时第 21 次（含恢复前自动留版）提供本机另存或取消，不静默淘汰；律师函保存后按 ID/版本读回校验才显示本机已保存，版本冲突自动另存新草稿保留两份，丢包先读回核实。
- **R20**：`/api/tasks` 增加 taskId/threadId/approvalId/artifactIds/progressUpdatedAt/eventSeq/allowedActions/locationState 及 `sinceSeq` 增量补查；`TaskCenter` 5 秒至多增量轮询、离开停止、返回按序号补查，按原线程/审批回原会话，找不到说明原因不跳相邻会话，旧任务只读，取消保留检查点。
- **R21**：新增 `caseArchiveService.ts` 与 `/api/cases/:caseId/formal-archive`（清单/预览/确认/重开）；只读清单列阻断项、交付件、位置、责任人；预览固定摘要，确认前复核状态/文件摘要/操作号幂等，追加归档编号并保留旧快照；重开需理由与二次确认，旧记录只读；无编号旧 archived 仍只恢复待归档。

## 修改文件清单

- 服务端核心：`wechatChannel/*`、`routes/intake.ts`、`modules/caseManagement/autoReconcileService.ts`、`caseLogService.ts`、`localLogVersions.ts`、`localStore.ts`、`logRestoreService.ts`、`logBackup.ts`、`logBackupRuntime.ts`、`remoteConfig.ts`、`remoteClient.ts`、`remoteTodoService.ts`、`remoteTeamLogService.ts`、`teamTodoService.ts`、`teamTodoStore.ts`、`intakeEngine.ts`、`businessControlImport.ts`、`retainerProfileSync.ts`、`contractReviewService.ts`、`caseArchiveService.ts`、`factChronologyService.ts`、`criminalReviewExporter.ts`、`workflowService.ts`、`mineruClient.ts`、`sourceExcerpt.ts`、对应路由/迁移。
- 前端：`DailyCaseLog.tsx`、`CaseCommandBar.tsx`、`GlobalIntakeModal.tsx`、`BusinessControlSyncModal.tsx`、`CaseIntakeWizard.tsx`、`CaseInfoPanel.tsx`、`ContractReviewView.tsx`、`UnassignedLogHistoryPanel.tsx`、`LogBackupSettings.tsx`、`TeamCollabSettings.tsx`、`TeamTodoPanel.tsx`、`FactChronologyPanel.tsx`、`CriminalReviewPanel.tsx`、`SettingsModal.tsx`、`WorkAuthorSettings.tsx`、`TaskCenter.tsx`、`drafting/*`、`TemplateCenter.tsx`、`App.tsx`、API/共享类型。
- 文档：`docs/architecture/MODULE4_CONTRACT_REVIEW_SPEC_2026-12-22.md`（FR-4-07-04）、`docs/acceptance/2026-12-27/V_EVIDENCE_GAPS.md`、`V05_usability_blank_table.csv`、本交接与索引/CHANGELOG/README/AGENTS。
- 测试：新增/更新服务端 `businessControlR12.test.ts`、`retainerProfileSync.test.ts`、`unassignedLogs.test.ts`、`logBackupInventorySelect.test.ts`、`draftingSourceExcerpt.test.ts`、`caseArchive.test.ts`、`taskCenterR20.test.ts`、合同/事实/团队待办/微信/日志/设置等回归；前端 `rectifyBatch2/3/4.test.ts` 及既有 API/投影测试。

## 验证记录（隔离合成数据/替身）

- `pnpm build`：通过。
- `pnpm test:all`：通过，合计 **1,419 项**——服务端 **910/910**、前端 **334/334**、协作 **29/29**（含真实 PostgreSQL 隔离协议测试）、MCP **4/4**、Python vendor **141/141**、执行计算 **1/1**，module7 PASS。
- 新增关键反例已覆盖：微信换绑/未决零重发；扫描歧义零写；草稿/操作号隔离；旧版本删除 426/409；回退旧回执拒成功；总控换目标/改源/改文件/备份失败 409 零写；生成失败档案零写、同步竞争零写、移除需确认；合同仅第二轮清洁版一份、JSON 不进案、断点换目标零写；未委托日志混传/101 条/越权/旧预览/缺一次性确认均拒；备份选包篡改/过期/错口令/只传路径不改库；团队接手与改派竞争一胜一败、评论均保留；长材料码点尾段无半字符/提示不混入；事实 502 失败按 attemptId 保留且重试恢复；正式归档阻断/换件/未授权/重放与重开理由校验。

## 未测项与缺环境（不得宣称通过）

- 真实双设备/受控身份/空白机（V03）、双尺寸真实桌面交互与真实 Word/JPG 目检（V01/V02）、生产容量与隔离整库恢复演练（V04）、五人首次使用 U1–U7（V05）均缺环境/人员，已交付脚本、空白表与命令清单见 `docs/acceptance/2026-12-27/V_EVIDENCE_GAPS.md`，未代填成绩。
- 未对真实生产数据执行任何清理/迁移/归档；未调用生产或云端；未开启金助理；未做真实微信/OCR/模型外发测试。
- 协作服务 0015 迁移已在隔离 PostgreSQL 测试覆盖；真实部署环境迁移需维护窗口执行。
- 部分历史共享记录/旧版无锚点内容只能标待核实，未自动搬移或清理。

## 回退办法

- 代码回退采用回退对应提交或切回 `v0.181` 标签；新增数据库表/列均为前向增量，旧库可直接读取，不回写旧库、不删台账/草稿/回执。
- 若新入口异常：停止自动写入与团队协作，保留只读清单/回执/草稿/原件，按原操作号核实；不重放外发、不清理备份包、不覆盖未委托/归档快照。
