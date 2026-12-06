# v0.121 全面代码审查修复、删除二次确认与稳定性加固

日期为 2026-12-06。本轮基于五域全量代码审查结果，结合用户确认的边界与取舍，完成缺陷修复、规则补充、回归测试补强、四包构建、全量测试验收与本机 3090 服务重启。

## 一、改动背景与思路

本轮围绕以下用户确认的范围与决策展开：

1. **所有删除动作必须用户二次确认（Double Check）**：
   - 在 AI 规则与提示词（`AGENTS.md`、`skills/case-command/SKILL.md`、`dshBridge.ts` 的 `buildLegalPatchYaml` 与 `buildWechatPatchYaml`）中明确强制约束：执行任何删除或移出操作前须先向用户说明对象并取得明确二次确认。
   - 在 Web UI 中把此前缺少确认或仍使用原生 `window.confirm()` 的删除/移除/清理入口（`GlobalIntakeModal` 移除单条暂存、`FolderTree` 移至回收站、`CaseCommandBar` 清空对话、`LawyerRosterPanel` 删除律师档案、`CaseDismissalPanel` 解除排除）统一升级为页面内二次确认控件。
2. **收件箱、庭期/保全候选、时间解析与法院目录推荐修复**：
   - 修复 `recommendArchiveFolder` 在输入为 `06_待确认收件箱/待人工复核归档` 时未继续按 `docType`/`fileName` 识别意图的问题；屏蔽「对方/我方/提交/寄送」关键词抢占法院目录；父目录命中负向排除规则（如 `非法院材料/传票`）时一并排除子目录；`realDirs` 为空且来自收件箱时允许建议新建「法院文件」。
   - 修复 `intakeEngine`：过滤无效 `intakeId`（仅允许 `/^intake_[a-zA-Z0-9_-]+$/`，拦截 `'暂未归档'` 与路径穿越），分析失败清理 `itemDir`，`bundle.json` 原子写入，`/api/intake/sms` 接入 `addSharedNode` 回调，案号预匹配补充数字边界防止子串误匹配，尊重已匹配案件 `templateKey` 及避免 `.pdf.pdf` 重复扩展名；`api.ts` 补齐 `confirmHearing` / `confirmPreservation` 类型声明。
   - 修复 `hearingCandidate`（排除判决书/裁定书/调解书/笔录与「已开庭/审理终结」过去式表述）与 `preservationCandidate`（排除「解除/解封/撤销/已到期/期满失效」条目，支持 `YYYY-MM-DD` 与跨行拆行兜底）。
   - 修复 `commandRouter`：`parseEventTime` 冒号形式要求两位分钟数且「点/时」排除 `第N点`、`半` 分钟捕获组修正；`parseDeadlineByRules` 修复 2 月 29 日跨闰年回滚；`readCandidateSlot` 对改期引号中的多个绝对日期逐一核对；`parseDshJsonObject` 剥离 `<think>` 与外层说明文本并补全告警日志。
   - 修复 `smsDelivery` 多链接时优先选择裁判文书送达地址并用 20MiB 流式限额防止大响应 OOM；`caseFiles` 重命名/移动先校验目录、免重复全文件哈希并在索引失败时回滚磁盘重命名。
3. **直连模型循环、`dshBridge`、Legal MCP 与内置技能隔离修复**：
   - 修复 `runDirectDeepSeekLoop`：严格校验 `tc.args` JSON 对象与合法性；`update_case_profile` 仅允许 5 个白名单字符串字段并在更新后调用 `syncLedgerFiles()`；对 `search_case_evidence`、`read_document_pages`、`classify_and_move_file`、`generate_evidence_list_docx` 进行入参边界与必填校检。
   - `openedCaseSessions` 由 `WeakSet` 改为 `WeakMap<DeepSeekHarness, Set<string>>` 以兼容多实例会话隔离；`extractTextDeltaFromDshNotification` 按 `expectedSessionId` 过滤且忽略 `thinking`/`reasoning`/`tool` 增量；`runDshWorkflow` 接入统一关闭信号。
   - `packages/legal-mcp` `callLocalApi` 增加 45 秒 `AbortSignal.timeout` 与 JSON 解析 `try/catch`；更新 `update_case_profile` 工具描述。
   - `skillLoader` 增强多行 YAML `>`/`|` 前置元数据解析与缩进子键跳过，将 `wechat-court-document` 列入 `INTERNAL_SKILL_IDS`；`PATCH /api/skills/:skillId` 对内部技能返回 400；`getBuiltinWorkflowSkill` 直读内置目录（忽略外部覆盖并保留开关状态）；`skills/doc-deep-read/SKILL.md` 移除过时的 OCR 对照面板表述。
   - `/api/cases/:caseId/chat` SSE 连接提前断开时先取消运行再中止控制器，并安全收口 `finishTaskRun`。
4. **核心数据库、同步配置与跨机元数据修复**：
   - `db.ts` 启用 `PRAGMA busy_timeout = 5000;`，`getCaseRow` 补齐 `SELECT *` 列，安全解析 `metadata_json`。
   - `casePortableMetadata` 的 `mergePortableProfile` 保留 `PartyInfo.roleLabel`；`caseManager` 过滤前导点与 `.`/`..`、严格校验扩展名，补齐 `applyBusinessCategoryRules`，并在 `registerExistingCaseFolder` 中使用 SQLite `SAVEPOINT` 保证原子性。
   - `businessControlImport` 预取 `listCases()`、修复 dry-run 预判未跳过已排除目录以及回滚时清理新建 `_案件元数据.json`。
   - `caseDismissalService` 在移出/批量移出失败时回滚磁盘标记，解除排除/无快照恢复时调用 `clearPortableExclusion`；`portableIndexService` 跳过 `isPortableExcluded` 目录。
   - `excludedSyncRoots` 禁止排除根目录/`homedir`/存储根祖先并按 `storageRoot` 隔离缓存；`localCaseScanner` 传递 `rootReal` 且避免多根相对路径碰撞；`ledgerService` 使用本地日期并清理 `-wal`/`-shm`；`config.ts` 修正前缀判重边界；`workflowService` / `caseLogService` 增强 JSON 安全解析与 dashboard 排除过滤；`/api/scan/register` 单条使用 `SAVEPOINT`，`/api/cases/:caseId/events` 检查连接可写状态并 `.unref()` 心跳定时器。
5. **OCR、文档编辑、刑事阅卷、微信运行稳定性与代理测试修复**：
   - `mineruClient` 全链路 4 处 `directFetch` 均受剩余时间配额 `AbortSignal.timeout` 保护，失败后尽力调用 `DELETE /v1/tasks/${jobId}`，并按 API Key 指纹隔离与失效重探 `cachedEndpoint`。
   - `docParser` 对齐 `getOcrGatewayApiKey()`、固定 `try/finally` 销毁 PDF 资源、为 LibreOffice 隔离 `--UserInstallation` 临时配置并支持扩展名 MIME 回退；`caseNumberIndex` 跳过符号链接并在 `finally` 清理临时目录；`caseOcrService` 支持 `AbortSignal`、损坏清单备份、`fsyncSync` 落盘与写入前二次人工防覆盖检查。
   - `docxEdit` / `wordEditor` / `textEditor`：备份文件追加随机 UUID 后缀，文档与页索引更新包入 `withDocumentTransaction`，`.doc`/`.wps`/`.rtf` 转换保存副本后保留原文件指纹，应用内保存触发 `doc_updated` 而非误报外部修改。
   - `criminalReviewService` 与 `criminalReviewExporter`：支持放弃续阅损坏运行态强清，在 `parseFinalDrafts` 成功后才写入 `completedAt`（失败回滚清除），向增量 OCR 透传取消信号，保留 `model.complete` 取消顺序语义。
   - `wechatChannel`（仅修运行稳定性，**保留用户明确要求的单用户鉴权/白名单与本机执行权限设置**）：长轮询与扫码轮询透传 `AbortSignal`，用 `activeLoopId` 替换布尔标志，`need_verifycode` 加 2 秒节流与异常退避，`getUpdates` 空消息不落盘，启动调用 `reconcileStaleCourtIntakes()`，SHA-256 唯一文件 ID、`COPYFILE_EXCL` 排他拷贝、下载 20MiB 流式限额、`persistAnalysis` 优先按绝对路径精确匹配（回退文件名）及 `teamTodoIntent` 容错空可选字段。
   - `retainerService` 对 Python 子进程剔除敏感环境变量并校验祖先目录仍在案件根内；`test_execution_application.py` 补全 `import os` 并移除破坏用户 site-packages 的 `-I` 隔离参数（120/120 全通过）。
6. **前端 XSS、状态生命周期与编辑器/预览稳定性修复**：
   - 新增 [chatMarkdown.ts](file:///Volumes/external%204t/定制Harness项目/apps/web/src/chatMarkdown.ts) 与 `ChatWorkspace` 接入：自定义 `marked.Renderer` 转义原生 HTML、拦截 `javascript:`/`vbscript:`/`data:` 协议链接与图片、使用防碰撞占位符还原安全转义后的可点击证据角标。
   - `App.tsx`：初始化失败提供明确错误态与「重新加载」按钮；`handleStopChat` 按撤销请求成功与否准确传递 `CHAT_CANCEL_CONFIRMED` / `CHAT_CANCEL_REQUEST_FAILED`；所有刑事阅卷操作、`FolderTree`、`CaseLogPanel`、`CaseInfoPanel` 与清空对话异步回调全部接入 `caseRequest(caseId)` 切案代际守卫；接入 `onAbandonCriminalReview` 与 `retryFailed`；修复 1 秒轮询重入与 `reviewCompletedRef` 竞态；切换案件/文档/关闭预览前校验未保存编辑状态；`onPageChange` 直传稳定 `setPreviewPage`。
   - `SuperDocEditor.tsx`：增加编辑版本号防止保存期间输入被误清 `dirty`，增加 `beforeunload` 提醒，通过 `ApiError.status === 409` 识别冲突并提供「重新加载文档」按钮。
   - `PreviewPane.tsx` & `PdfContinuousViewer.tsx`：追踪 `word`/`office` 未保存状态并在切模式时确认，移除离场无条件重解析，为 `docx-preview` 加 `AbortController`、为 PDF `loadingTask` 加 `destroy()` 清理、为保存/重解析异步回调加当前文档 ID 守卫；PDF 连续预览按每画布队列串行取消再重绘，并在编程跳转平滑滚动窗口内抑制页码回弹抖动。
   - `GlobalIntakeModal.tsx`：忙碌期阻止 Escape 关闭，全部 `setOverrides` 改为基于 `prev[it.intakeId]` 增量更新，AI 指导输入框增加中文输入法 `isComposing` 守卫。
   - `SettingsModal.tsx`：仅在 `open` 从 `false` 变为 `true`（或 `requestedSection` 变化）时初始化草稿与选项卡；移除 PRO 4000 废弃的「解析档位」选择框；仅在模型/本机环境页展示底部「保存设置」按钮。
   - `TodayDashboard.tsx` 将 `DeadlineSection` 提升到组件外部避免每次渲染重建 DOM；`TeamTodoPanel.tsx` 在 409 冲突刷新时保留 `localConflictIds` 锁定态。

7. **未修改项（按用户明确边界保持原样）**：
   - 未改动任何金助理（Kinglex OA）模块及接口。
   - 未新增或收紧隐私模式策略（保持 `modelProvider.ts` `isLocalEndpoint` 等原有判断不变）。
   - 未限制微信单用户发送人白名单及 `dshBridge.ts` 微信运行权限设置。

## 二、修改文件清单

- 规则与技能：`AGENTS.md`、`skills/case-command/SKILL.md`、`skills/doc-deep-read/SKILL.md`
- 共享包与 MCP：`packages/shared/src/archiveFolderSuggestion.ts`、`packages/legal-mcp/src/index.ts`
- 服务端：`apps/server/src/archiveEngine.ts`、`businessControlImport.ts`、`caseDismissalService.ts`、`caseFiles.ts`、`caseLogService.ts`、`caseManager.ts`、`caseNumberIndex.ts`、`caseOcrService.ts`、`casePortableMetadata.ts`、`commandRouter.ts`、`config.ts`、`criminalReviewExporter.ts`、`criminalReviewService.ts`、`db.ts`、`docParser.ts`、`docxEdit.ts`、`dshBridge.ts`、`excludedSyncRoots.ts`、`hearingCandidate.ts`、`index.ts`、`intakeEngine.ts`、`ledgerService.ts`、`localCaseScanner.ts`、`mineruClient.ts`、`portableIndexService.ts`、`preservationCandidate.ts`、`retainerService.ts`、`skillLoader.ts`、`smsDelivery.ts`、`textEditor.ts`、`wordEditor.ts`、`workflowService.ts`、`wechatChannel/{commandAdapter,courtArchive,documentIntake,fileDelivery,ilinkClient,service,teamTodoIntent}.ts`
- Python 测试修复：`apps/server/vendor/litigation-retainer-generator/tests/test_execution_application.py`
- Web 前端：`apps/web/src/api.ts`、`App.tsx`、`chatMarkdown.ts`（新增）、`components/{CaseCommandBar,CaseDismissalPanel,ChatWorkspace,CriminalReviewPanel,FolderTree,GlobalIntakeModal,LawyerRosterPanel,PdfContinuousViewer,PreviewPane,SettingsModal,SuperDocEditor,TeamTodoPanel,TodayDashboard}.tsx`
- 新增回归测试：`apps/web/src/chatMarkdown.test.ts`、`apps/server/src/tests/auditFixesV121.test.ts`

## 三、新增 / 变更接口与行为

- 新增内部静态工具模块 `apps/web/src/chatMarkdown.ts`（导出 `escapeHtml`、`renderMarkdownWithCitationsHtml`）。
- `PATCH /api/skills/:skillId`：禁止修改 `INTERNAL_SKILL_IDS`（含 `wechat-court-document`），返回 400。
- `api.commitIntake` 前端类型补齐 `confirmHearing?: boolean`、`confirmPreservation?: boolean`。
- `CaseCommandBar` / `CriminalReviewPanel` / `PreviewPane` / `SuperDocEditor` 扩展 `onAbandonCriminalReview` / `onAbandon` / `retryFailed` / `onDirtyChange` 属性。

## 四、已实测项与未测项

- **已实测**：
  - `pnpm build`（`@litigation/shared`、`@litigation/legal-mcp`、`@litigation/server`、`@litigation/web` 四包全量编译与 Vite 打包）：通过（退出码 0）。
  - `pnpm test:all`（退出码 0）：
    - `@litigation/server`：485/485 全部通过（含新增 `auditFixesV121.test.ts` 9 项回归）。
    - `@litigation/web`：84/84 全部通过（含新增 `chatMarkdown.test.ts` 3 项 XSS/引文测试）。
    - `@litigation/legal-mcp`：3/3 全部通过。
    - `vendor/litigation-retainer-generator` Python 单测：120/120 全部通过（含此前失败的 `test_isolated_import_supports_execution_mode`）；`test_execution_calculation.mjs` 1/1 通过。
  - 本机 3090 生产服务重启验证：`curl -fsS http://127.0.0.1:3090/api/health` 返回 `{"ok":true,"storageRoot":"/Volumes/external 4t/自研harness","engine":"dsh","model":"qwen3.8-flash"}`，`http://127.0.0.1:3090/` 返回 `HTTP/1.1 200 OK` 与最新打包脚本 `/assets/index-M0ismfYo.js`。
- **未测项**：
  - 未在真实浏览器页面中手工逐一点检 UI 交互与真实大模型端到端对话；未对 PRO 4000 真实网关发起线上 OCR 请求，也未在真实微信客户端收发线上文件。

## 五、遗留问题与下一步建议

- 当前工作分支为 `cursor/ocr-and-audit-fixes-6943`（领先于 `main`，`v0.120` 亦在该分支）；如需合入 `main` 分支发布 GitHub Release，建议确认后以 fast-forward 或 PR 合并到 `main`。
- `SuperDocEditor` 的 409 冲突重置与 PDF 多画布并发缩放渲染已在源码层面收口，建议下次人工使用 3090 时顺手验证轻量编辑冲突提示与高倍率缩放平滑滚动体验。
