# v0.198　Round 2 全量功能审计整改（Antigravity neon 审计 → Claude Code / DeepSeek flash 实施）

2027-01-01 · 基线 v0.197（`fa6a785`） · 审计规格 `docs/WORKBENCH_AUDIT_RECTIFICATION_ROUND2_SPEC_v0.198.md`

## 改动背景与思路

按用户安排继续执行“Codex 全量审计 → Claude Code（DeepSeek flash）整改”三轮循环的 **Round 2**。启动时先探测 Codex 额度，确认仍被限制到 7:31，按用户“Codex 额度不够就用 Antigravity 的 neon 审计”要求切换为 **Antigravity（`gemini-4-neon-xhigh`、xhigh 思考）** 独立完成 Round 2 只读审计与隔离复核：

- 逐项复核 Round 1 全部 24 项（11 closed / 13 partial / 0 not fixed / 0 regressed）；
- 运行 `pnpm build`、隔离 `pnpm test:all`（服务端 1141、前端 552、协作 69、MCP 6、vendor 143+1、module7 PASS）与既有隔离 Chrome 回归（25 通过 / 1 未测 A1）；
- 另写隔离专项 API + 真 Chrome 审计脚本 `/tmp/r2v198-audit/verify-round2.mts`，覆盖 R1 缺陷复测、桌面 1280/1366/1440 三档布局、以及新发现的 R2 场景；
- 产出 17 项新问题：P0 0、P1 7（`R2-01`～`R2-07`）、P2 8（`R2-08`～`R2-15`）、不协调 2（`R2-16`、`R2-17`），并给出 WP1～WP8 工作包。

协调者（Claude Code，`deepseek-flash[1m]`、max 思考）按 WP1～WP8 完成全部 17 项整改，并补充路由级/单测回归；随后用 Antigravity 原审计脚本重跑验证，原复现场景全部转为 CLEAN/PROTECTED/CLOSED/PRESERVED。

整改严格遵守边界：保持 DSH 引擎不变、不引入 v0.199 会话体系改造、不改数据库表结构（`db.ts` 仅修正 `mapDocRow` 对 `pageCount=0` 的保留）、不触碰真实案卷/主数据库/坚果云/微信/金助理/真实模型/OCR、所有删除仍要求二次确认、右栏预览与重新解析绝不触发 OCR。

## 改动内容（对应 R2 编号 / WP）

### WP1　收件箱指导路由契约、损坏操作记录 fail-closed 与前端确认边界（R2-01 / R2-02 / R2-10）

- **R2-01（P1）**：`POST /api/intake/guidance` 路由不再丢弃 `allowedFields`/`lockedFields`/`items`（含每项 `intakeId`/`allowedFields`/`lockedFields`/`editVersion`）；仅当客户端显式传入数组时透传，旧客户端多份指导仍安全降级拒绝。锁定字段与过期编辑版本恢复真实生效。
- **R2-02（P1）**：`intakeEngine.loadIntakeDependencyIndex()` 改用 `listPendingIntakeCommitOperationsWithDiagnostics()`；当 `readStatus !== 'ready'` 或 `unreadableCount > 0` 时抛出 503 `INTAKE_DEPENDENCY_UNAVAILABLE`（fail-closed）；`GET /api/intake/staged` 捕获并返回结构化 503（含 code），单删与清空在损坏记录下同样 503 且原件零删除。
- **R2-10（P2）**：`GlobalIntakeModal` 仅在存在暂存材料或待分析文件时启用「清空收件箱」（仅剩归档结果时不再唤出死确认条），归档结果卡新增「收起结果」；单条移除发现快照缺失时自动重读一次快照后重新进入二次确认（不跳过确认）；打开任一删除确认（清空收件箱/清空待分析/单条移除）时互斥关闭另外两类确认；快照读取失败给出明确提示。

### WP2　未署名就地选律师保留原文与跨标签监听单例（R2-03 / R2-11）

- **R2-03（P1）**：`DailyCaseLog` 增加仅在「未署名 → 首次就地选/新建律师」时使用的一次性内存交接槽（30 秒过期、绑定目标律师 ID、消费即毁、不写入 localStorage/不跨标签）；新署名挂载后原样恢复未提交原文与办理日期；已有署名 A→B 仍严格隔离。旧身份草稿保存钩子在 `author===null` 且无交接槽时先尝试落盘，失败则阻断切换并提示。
- **R2-11（P2）**：`workAuthor.ts` 将 `storage` / 同标签变化监听抽为模块级引用计数单例（多个 `useWorkAuthor()` 共用 1 个监听器，单次跨标签事件仅触发 1 次 pending 提示）；`App.panelPrefsKey()` 改用 `readWorkAuthor()` 活动身份缓存而非直接读 `localStorage`，暂停切换期间布局偏好仍归属旧身份。

### WP3　全局弹窗 Escape 栈、未立项 busy 复位与审批焦点（R2-04 / R2-05 / R2-15）

- **R2-04（P1）**：`useModalDialog` 改为冒泡阶段监听并在存在原生 `dialog[open]` 时放行 Escape（原生离开确认框/`leaveGuard` 不再被抢占）；仅弹窗栈最上层消费 Escape；`StandaloneTodoDocumentModal` 与 `WechatConversationModal` 接入共享弹窗栈，修复嵌套「未立项详情 → 原件」逐层关闭。
- **R2-05（P1）**：`StandaloneTodoActions` 卸载时强制 `onBusyChange(false)`，`retryRefresh` 成功清空旧错误；`TeamSchedulePage`/`TodayDashboard` 在弹窗关闭或目标消失时复位 busy，`TodayDashboard`「未立项事项已变化」兜底分支渲染错误并支持重读清错；503→重读成功后红字消失且 Escape 可立即关闭。
- **R2-15（P2）**：`AgentApprovalCenter` 打开（点击顶栏或 `litigation:open-approvals` 事件）均记录触发元素；弹窗面板 `tabIndex=-1`，无指定条目时主动将焦点移入弹窗，关闭后焦点回送触发点；保留内部核对 `alertdialog` 优先消费 Escape。

### WP4　对话迟到回执清理引用、切线回滚与任务版本/耗时（R2-07 / R2-14）

- **R2-07（P1）**：`App` 命令 `accepted` 回调将「按原线程键清理本次已发送外部引用 ID」移到 `if (!here()) return;` 之前，迟到接单回执（切离线程/冻结后台提交）也会清理原线程已发引用且不影响新拖入引用；`handleSelectThread` 切换前保存原消息与原会话读状态快照，读取失败时原样恢复而不清空重拉。
- **R2-14（P2）**：`taskStore` 轮询多页刷新分支对同 ID 任务保留较高 `revision`（仍只保留本次窗口返回的 ID，已删任务不残留）；`taskDisplay` 新增 `formatTaskElapsedSeconds`，`TaskStatusMenu` 遇空/非法时间显示「耗时未知」，不再出现 `已用 NaN 秒`。

### WP5　失败旧 Word 预览重试、pageCount=0 与 DOCX 越界定位提示（R2-06 / R2-13）

- **R2-06（P1）**：`PreviewPane` 对 `parseStatus === 'failed'` 的 Word 跳过无意义的 `/docx-preview` 拉取，始终显示脱敏后的 `doc.parseError` 与「重新解析」按钮（不再被通用 `renderError` 压掉）；非 2xx 预览响应优先展示服务端脱敏 `message`；`wordEditor` 初始化与失败落库 `pageCount: 0`，`db.mapDocRow` 不再用 `|| 1` 把 0 强制改回 1；页脚继续显示「页码未核实（解析失败）」。
- **R2-13（P2）**：`PreviewPane` 新增 `docxLocatorNotice`：当目标页超出渲染节数或索引页数与结构分节不一致时不再静默 `return`，以温和 `role="status"` 提示当前结构分节数与文本索引页数不一致，引导滚动或 WPS/Word 核对；有效映射时自动清除提示。

### WP6　排期页外部刷新同步与残留 UTC 日期本地化（R2-12 / R2-08）

- **R2-12（P2）**：`TeamSchedulePage` 新增 `refreshKey` 信号，在排期页内通过 `TeamTodoPanel` 修改任务后立即触发单点 `loadTeamOverview()` 并经既有 `onTeamOverviewChange` 回传首页；`TodayDashboard` 在排期页打开时仅刷新看板（`load({ includeTeam:false })`），保持每次逻辑刷新同源最多一次请求。
- **R2-08（P2）**：`CaseDismissalPanel` 的移出时间改用 `formatBusinessDateTime`（Asia/Shanghai，`2026-12-31T20:23Z → 2027-01-01 04:23`）；`TeamSchedulePage` 无截止日团队任务日期用 `businessDateOf(todo.createdAt)`；`PersonalLogV2Panel` 默认办理日期用业务时区当天；`LocalScanModal` 与 `TemplateCenter` 导出文件名日期同步改为业务时区日期。

### WP7　合同审查清理刷新/文案与疑似核查完成明细（R2-09）

- **R2-09（P2）**：`ContractReviewCleanupCard` 接入 `onCasesChanged`（SettingsModal 透传），清理成功自动刷新案件列表并在刷新失败时明确提示；确认框与说明改为「材料原件未删除、未移动，会在目录写入跨机排除标记（_案件元数据.json excluded + _并非案件项目.md），可在『已排除目录』中恢复登记」，不再承诺不改写文件；`SuspectDismissModal` 完成页展示逐项已移出明细、跳过原因及根据原路径/新路径比对出的目录改名信息，回执口径与批量移出统一。

### WP8　任务中心长报错可读性与对比度、云端协作文案冲突（R2-16 / R2-17）

- **R2-16（不协调）**：`TaskCenter` 任务行解除整段文本的 `disabled:opacity-80` 包裹；长报错/输出摘要提供 `title` 与「展开全文/收起」切换（`whitespace-pre-wrap break-words`）；元数据行提升为 `text-[11px] text-slate-500`；`AgentApprovalCenter` 多处副标题/时间/空态提示统一提升至 `text-slate-500`。
- **R2-17（不协调）**：`TeamCollabSettings` 修正过时说明为「在『模型与密钥』保存律所 Key 不会自动修改此处绑定，需在此处手动填写并保存」，与 `SettingsModal` 的 R17 解耦声明一致。

## 修改文件清单

相对 v0.197 共 **38 个文件（修改 34 / 新增 4，含文档 2 份）**：

- 新增测试：`apps/server/src/tests/intakeGuidanceRoute.test.ts`、`apps/web/src/round2Fixes.test.ts`；更新 `apps/server/src/tests/intakeClearRoute.test.ts`（新增损坏操作记录 fail-closed 用例）、`legacyWordConversion.test.ts`（断言失败 `page_count=0`）。
- 新增文档：`docs/WORKBENCH_AUDIT_RECTIFICATION_ROUND2_SPEC_v0.198.md`（Antigravity Round 2 审计 Spec 存档）、本交接与版本记录。
- 修改服务端：`apps/server/src/routes/intake.ts`、`apps/server/src/intakeEngine.ts`、`apps/server/src/wordEditor.ts`、`apps/server/src/db.ts`（仅 `mapDocRow` 保留 `pageCount=0`，无表结构改动）。
- 修改前端：`apps/web/src/App.tsx`、`apps/web/src/workAuthor.ts`、`apps/web/src/useModalDialog.ts`、`apps/web/src/taskDisplay.ts`、`apps/web/src/taskStore.ts`、`apps/web/src/components/GlobalIntakeModal.tsx`、`DailyCaseLog.tsx`、`StandaloneTodoActions.tsx`、`TeamSchedulePage.tsx`、`TodayDashboard.tsx`、`AgentApprovalCenter.tsx`、`PreviewPane.tsx`、`StandaloneTodoDocumentModal.tsx`、`WechatConversationModal.tsx`、`CaseDismissalPanel.tsx`、`PersonalLogV2Panel.tsx`、`LocalScanModal.tsx`、`drafting/TemplateCenter.tsx`、`ContractReviewCleanupCard.tsx`、`SettingsModal.tsx`、`SuspectDismissModal.tsx`、`TaskCenter.tsx`、`TaskStatusMenu.tsx`、`TeamCollabSettings.tsx`。

## 新增/变更接口

- **`POST /api/intake/guidance`**：路由层恢复完整透传 `IntakeGuidanceRequest` 的 `allowedFields`、`lockedFields`、`items`（不新增字段、不放宽旧客户端安全降级）；无其他 API 路径变更。
- **`GET /api/intake/staged`**：依赖检查遇到不可读 `intake_commit_operations` 记录时返回 503 `INTAKE_DEPENDENCY_UNAVAILABLE`（结构化 code）。
- **无数据库表/迁移改动**（`db.ts` 仅修正 `pageCount=0` 的读取映射）。

## 已实测项

- **构建**：`pnpm build` exit 0；最终首页资源 `assets/index-45euyHc-.js`、`assets/index-B3fvl2Np.css`。
- **全量测试**：`pnpm test:all` exit 0；服务端 **1143/1143**、前端 **555/555**、协作 69/69、法律 MCP 6/6、委托生成器 Python **143/143** + 执行计算 1/1、module7 `RESULT: PASS`（新增 `intakeGuidanceRoute` 1 项、`intakeClearRoute` 损坏记录 1 项、`round2Fixes` 3 项；具体计数以最终运行日志为准）。
- **Antigravity 原审计脚本复测**（`/tmp/r2v198-audit/verify-round2.mts`，隔离临时根/随机端口/独立 Chrome/替身）：exit 0，`pageErrors=0`，1280/1366/1440 三档无水平溢出；R2 场景全部转为 CLEAN / PROTECTED / PRESERVED / CLOSED：指导锁定字段不变 & 过期版本拒绝、损坏操作记录 503、未署名就地选律师原文保留、原生 dialog 与嵌套原件弹窗 Escape 正确、未立项 503→重读→红字消失且 Escape 正常、失败旧 Word 显示脱敏错误与「重新解析」、跨标签 pending 事件仅 1 次、移出时间显示 `2027-01-01 04:33`、审批中心打开即入焦且关闭回焦、收件箱仅剩归档结果时清空按钮禁用无死确认条。
- **既有隔离 Chrome 回归**：`apps/server/scripts/test-workbench-ux-remediation.mts` exit 0，25 passed / 0 failed / 1 untested（A1 600 秒）。
- **Codex 额度**：探测确认仍受限于 7:31，按用户规则切换 Antigravity neon 审计，未卡等。
- **本机 3090 重启与核对**：旧 v0.197 进程（PID 8098）优雅停止后，已从 main 工作树 v0.198 构建产物启动单端口服务（PID 61748）；`GET /api/health` 返回 `{"ok":true,"storageRoot":"/Volumes/external 4t/自研harness","engine":"dsh","model":"Qwen4-35B-A3B-uncensored-NVFP4"}`；首页 200 且加载 `assets/index-45euyHc-.js`、`assets/index-B3fvl2Np.css`（均 200）；日志写入私有 `~/.litigation-harness/logs/3090-v0198.log`（`0600`，未输出启动票据）。

## 未测项与遗留风险

- **真实 LibreOffice / SuperDoc / 模型 / OCR / 坚果云 / 微信 / 金助理**：本轮延续隔离替身边界，未触发真实外部服务；失败旧 Word 仅用可控转换脚本验证。
- **A1 600 秒真实等待**：Chrome 回归仍标 `untested`（未设置 `UX_A1_REAL_WAIT=1`）。
- **弹窗栈混合架构**：`GlobalIntakeModal`、`CaseIntakeWizard` 等历史弹窗仍未全部迁移到 `useModalDialog`；未来新增嵌套弹窗应统一复用。
- **R2-03 一次性交接槽**：仅覆盖同一窗口内「未署名→就地选/新建律师」；跨窗口/刷新后的未署名草稿仍按旧本机 `local:default` 草稿分区保留，不自动跨署名认领。
- **既有排后项**：v0.199 会话体系改造（含 P1-4 跨重启 `privateScope` 分区）仍按用户决定留到后续专题；P2-2 文案精简未动。
- **桌面布局**：Antigravity 三档宽度实测无溢出、无顶栏裁切，但未做逐像素截图人工目检（待后续 Round 3 或人工复核）。

## 下一步

进入 **Round 3**：按用户要求再由审计方（Codex 额度恢复则 Codex，否则继续 Antigravity neon）对 v0.198 做全量复审并产出 Round 3 Spec，随后由 Claude Code（DeepSeek flash）完成最后整改与发布，闭环三轮循环。
