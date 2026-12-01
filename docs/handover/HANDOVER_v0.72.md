# v0.72 全功能回归与缺陷修复

验收日期为 2026-12-02，基线为 v0.71。首轮服务端 232 项、Web 55 项通过，生成器 107 项中有 13 项因跨目录加载找不到执行金额计算模块而失败。分域检查另发现案件隔离、文件版本、总控同步和线上准备单的回归。测试使用本机隔离目录、虚构数据和外部依赖替身。

## 改动与主要文件

| 功能域 | 改动 | 主要文件 |
| --- | --- | --- |
| 案件与台账 | 空白建案增加持久幂等，登记与扫描按真实目录身份查重。目录权限或 I/O 异常中止核对，增量判定完整后才推进基线。批量登记返回逐件结果。移出保留并标记历史工作日志。 | `caseManager.ts`、`localCaseScanner.ts`、`incrementalCaseScanner.ts`、`caseDismissalService.ts`、`caseLogService.ts`、`caseLogExporter.ts`、`CaseInfoPanel.tsx`、`DailyCaseLog.tsx`、`LocalScanModal.tsx` |
| 总控与节点 | 预演绑定来源路径、文件哈希、选项和映射。应用前备份并用 SQLite 事务提交。区分同案同日的不同保全，兼容 Excel 小数天时间、旧时间缺失记录和提醒配置。共享绑定案件使用同一显示口径。状态更新校验版本及合法转换。 | `businessControlImport.ts`、`workflowService.ts`、`sharedLedger.ts`、`BusinessControlSyncModal.tsx`、`businessControlPreview.ts`、`DeadlinesPanel.tsx` |
| 材料与阅卷 | 文件路径逐级检查，归档确认和撤销绑定案件、文档和卡片。切案后旧的材料、对话和文件树响应失效。文本和 Word 编辑按实际加载版本保存，冲突保留草稿。普通 OCR 保留人工修改，阅卷识别混合扫描页、支持定向重试和放弃续阅，引用校验到对应页或行。 | `caseFiles.ts`、`archiveEngine.ts`、`wordEditor.ts`、`textEditor.ts`、`docxEdit.ts`、`superdocEditor.ts`、`intakeEngine.ts`、`caseOcrService.ts`、`criminalReviewService.ts`、`criminalReviewExporter.ts`、`App.tsx`、`FolderTree.tsx`、`PreviewPane.tsx`、`SuperDocEditor.tsx`、`CriminalReviewPanel.tsx` |
| 委托与立案 | 首次恢复向导即带回案件当事人。律师名册按唯一精确匹配恢复，区分当前账号和主办律师。严格校验收费与分期，保留一次性收款条件。人工办理类别可逐人登记官方来源。保存后的官方表单回读绑定项目、指纹和运行编号。审批中可继续只读回查，退回后可保留旧记录另建修订。 | `CaseIntakeWizard.tsx`、`intake.ts`、`kinglexFiling.ts`、`retainerService.ts`、`lawyerService.ts`、`kinglexService.ts`、`kinglexBrowser.ts`、`vendor/kinglex/application_channel.py` |
| 微信与团队待办 | 私有身份绑定覆盖敏感微信命令，跨案问答的磁盘检索限于配置的案卷根。归档确认按发送人保存。微信回执重放保留未提交批次，验证同一消息标识和实际请求内容。配置后立即发现成员，冲突进入历史并保留回复，切换目录时重新校验操作者和成员。 | `wechatChannel/`、`teamTodoService.ts`、`teamTodoStore.ts`、`TeamTodoSettings.tsx`、`TeamTodoPanel.tsx`、`teamTodo.ts`、`FolderPickerDialog.tsx`、`SettingsModal.tsx` |
| 运行时与配置 | 工作台检查同源，写请求校验工作台标识。按提供商选择密钥和实际模型地址，案件内工具固定案件身份。DSH 每案串行并清理运行时，direct 工具耗尽报错。设置候选校验后才生效，迁移排他复制，正式启动为存储根加进程锁。 | `index.ts`、`localApiGuard.ts`、`config.ts`、`modelProvider.ts`、`dshBridge.ts`、`ledgerService.ts`、`packages/legal-mcp/src/index.ts`、`api.ts` |
| 文书生成与回归入口 | 执行申请加载同目录计算模块，支持从外部目录和 Python 隔离模式启动。`test:all` 纳入生成器、计算表和法律 MCP 测试。 | `vendor/litigation-retainer-generator/generate.py`、`execution_application.py`、`tests/test_execution_application.py`、根 `package.json`、各域 `*.test.ts` |

服务端文件位于 `apps/server/src/`，Web 文件位于 `apps/web/src/`。完整改动清单可运行 `git diff --name-status v0.71..v0.72`。

## 新增与变更接口

- `POST /api/cases` 接收 `operationId`。同一创建操作以同一 ID 重试。扫描登记响应包含逐件结果及候选刷新警告。
- `GET /api/cases/:caseId/files` 在不可读或截断时返回 409，界面保留当前树和选择。归档确认和撤销校验卡片及批次归属。
- `GET/PUT /api/documents/:docId/{word-content,text-content}` 使用 `sourceSha` 和 `expectedSha`。`superdoc-file` 通过 `X-Source-Sha` 传递同一文件快照的版本。缺少版本或外部改动时返回 409。
- `POST /api/cases/:caseId/criminal-review/abandon` 作废当前可续阅状态。阅卷 OCR 请求可传 `retryFailed` 重试已确认的失败项。
- 总控 `preview` 返回 `previewFingerprint`，`apply` 必须提交该值。节点状态和办结请求必须提交 `expectedUpdatedAt`。
- 金助理 `open-form` 回读携带 `fingerprint`、`runId`，已保存项目还携带 `projectId` 和表单事实。`begin` 和 `record` 绑定准备单身份。分期填表控件缺失或回读不一致会停止自动路径。
- 团队目录配置 PATCH 返回发现后的成员。开启微信后，发送人需在桌面端绑定成员才可使用涉及案件或团队数据的命令。
- 本机 API 写请求携带 `X-Litigation-Workbench: 1`。开发代理保留浏览器 Host，客户端走同源接口。

## 验证记录

- `npx pnpm build` 四包通过。Vite 仍有已有的大 chunk 警告。
- `npx pnpm test:all` 共 487 项通过，包括服务端 302 项、Web 73 项、法律 MCP 3 项、生成器 Python 108 项、执行金额计算表 Node 1 项。
- 使用 `127.0.0.1:7120`、独立案卷根和独立私有配置。界面实测台账初始化、空白建案、目录结构、律师名册和本机署名。重开已有案件回填两方当事人和律师，确认路径后实际生成 5 份 DOCX 并登记进案卷。内置浏览器曾出现原件预览失败，独立 Chromium 随后完整跑通生成、完成并预览和收费核对。轻量 Word 修改也已保存，核对了磁盘正文与保存前备份。
- 同一隔离后端的 HTTP 流程实测建案同键重试、材料登记、文本版本保存、案件待办办结、团队目录自动发现、派活和历史回读。生成的 DOCX 响应内容与返回 SHA 一致。
- 归档、总控、SQLite 迁移、模型工具、刑事阅卷及外部依赖分支使用临时文件、模拟响应或内存服务通过回归。

## 待实机核验

- 金助理真实登录、保存项目、申请提交、审批回查和分期应收控件仍需在获准的测试账号上验证。当前版本验证到本机准备单、表单回读契约和模拟 DOM。
- 真实微信消息、坚果云双设备同步、云模型及 MinerU 远程网关未联调。需确认实际连通性时使用独立测试资料，避免将隔离案卷带入正式目录。
- 本轮浏览器未逐项操作所有失败分支。并发、断流、跨案以及文件版本冲突由回归测试覆盖。内置浏览器的一次预览失败未在独立 Chromium 中复现。正式服务和 Git 远端保持原状态。
