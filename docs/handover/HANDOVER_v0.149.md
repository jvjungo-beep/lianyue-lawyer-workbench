# 交接文档 v0.149（2026-12-21）

**主题**：整合模块 3「团队办案日志与多用户任务」及 V5 单案工作区，修复坚果云同步 scope/cache/outbox 生命周期、撤回父链、案件移除、路径与身份边界、团队待办并发写保护和 V5 展示一致性。

## 一、改动背景与思路

`feat/mod3-team-work-logs` 原有 3 个功能提交：跨机成员与案件识别、按案日志同步/历史预览/只读汇聚、双机配置与验收指引。审查和整合过程中发现：
1. 分支停在 v0.138，直接合并会覆盖 v0.147 的 V5 日志页；
2. 解除独立成员目录会混入旧缓存并阻断发送，案件移出后 outbox 可能永久阻塞或继续外发；
3. 暂停、删案和崩溃恢复都可能让撤回父链断裂，接收端继续显示旧日志；
4. 排期新页面绕过 `requireCurrentBase`、记录人和 degraded 防护，后台轮询会覆盖新操作或隐藏重试入口；
5. 共享路径识别同时存在漏报与误报，同名律师可能互发日志；
6. V5 快记收起时错误不可见、页签只算本机日志、暂停后共享身份丢失。

实施原则：
- **先保留 V5，再嵌入团队协作**：冲突只选 main 的 V5 基线，团队控件和只读日志按增量接入，不回退模块 7、多对话、审批或其他主线功能。
- **所有共享写入 fail closed**：目录离线、事件损坏、成员/作者身份不明、父链未知、路径不明均禁止发布或写入。
- **队列状态与文件状态共同判断**：不能只看 `sent`，还要核对共享缓存中的真实落盘事件；不能跳过被取消的父修订直接发撤回。
- **重试与展示使用同一请求和计数**：状态事件显式携带当前 base；后台读取不得清除操作错误；时间线、页签和导出使用各自正确的数据范围。

## 二、主要改动

### 1. V5 团队日志整合
- `CaseLogPanel.tsx` 保留 `timelineSidebar`、单行快记、扁平时间线、本机编辑/删除二次确认和客户导出。
- `TeamLogControls.tsx` 支持折叠、开启/暂停、历史预览与人工迁移、未映射案件人工关联、degraded/issues 和离线快照。
- 本机日志与当前 caseId 的团队只读日志按日期合并展示；团队记录显示“团队 · 只读”，无编辑/删除入口，处理函数再次阻止写操作。
- 本机共享记录保留“已加入同步”和撤回提示；暂停后仍按持久 outbox 返回 shared 与计数。
- 客户 Word/JPG 导出只使用本机日志；团队副本不影响导出可用性或内容。
- V5 快记收起仍有常驻错误出口，读取失败不再伪装成真实空态；页签角标与合并时间线统一为本机＋团队计数。

### 2. scope/cache/outbox 生命周期
- `logSync.context` 将规范化、去重排序后的 `memberFolders`（NFC）加入 scope。解除映射后旧缓存不展示、不计 unseen、不阻断 flush；切回原配置恢复原队列。
- 新增 `teamLogLifecycle.ts`，仅接收 `db`，在单案/批量移除、Agent 删除和自动核对删除的同一 SQLite 事务中：
  - 禁用本案后续同步；
  - pending create/update 以 `sent=2` 和 `blocked_reason` 留审计，不物理删除；
  - pending withdraw 可依据 payload 撤回共享内容；
  - 删除回滚时设置和 outbox 一并恢复。
- `refreshTeamLogs` 在没有 enabled 案件但存在可发 withdraw 时仍处理，其他案件不被无效任务阻塞。
- 暂停后仍保留 shared、pending/published 计数，已共享日志修改仍返回 409。

### 3. 撤回父链与崩溃恢复
- 非 create 发布前验证最近已发布祖先：
  - parent 被跳过/取消时，重接到最近已发布祖先并保留审计；
  - 完全没有已发布祖先时，withdraw 作为 no-op 隔离，不补发原文；
  - 父链无法确定时保持 pending 并产生 issue，不原样外发。
- 崩溃后“文件已发布但 `sent=0”通过 scope、operationId、payload 匹配的共享缓存确认真实落盘并恢复父链；不能只凭 sent 判断。
- 接收端按连续父链展示，重接后原文可正确撤回；无 root 的孤立撤回不发布。

### 4. 待办与成员安全
- 所有非 comment 状态事件强制 `requireCurrentBase:true` 和显式 `baseStatusEventId`（初始 `null`）：
  - 缺少 requireCurrentBase 或为 false：**426**；
  - base 缺失/undefined：**409**；
  - 改派等操作使用过期 base：**409**，刷新后重试；
  - comment 不需要这些字段。
- `invalid_event` 不写完整快照，保留最近权威快照并以 `events_unavailable` 锁写。
- `own()` 对带 `author_id` 的记录必须匹配明确 `lawyerId`；同名歧义时禁止按姓名自动共享，legacy 仅人工预览迁移。
- 排期页及旧待办面板统一 currentOperator、degraded/conflict 锁写、409 权威刷新、完整请求和 operationId 重试、轮询代际。
- 后台轮询只清读取错误，保留操作错误与 failedEvents 重试入口。
- 团队日志 scope 409 与业务 409 分开：内容变化/案件已处理原样报错；scope 恢复明确提示“原操作未执行”。
- focus、设置保存和轮询在 preview 打开时跳过刷新，保留历史勾选。

### 5. 共享路径边界
- `nutstoreGuard.ts` 统一日志和待办出入站的本机路径检查：
  - Windows drive、UNC、正斜杠 UNC、POSIX、`~user`、`file://`；
  - 中文紧邻和 ASCII 冒号，但中文首段＋ASCII 子目录仍按相对路径处理；
  - 非 file URI 按引号、`)`、`]` 和中文字符终止，不吞并后续路径；
  - `/Applications`、`/System`、`/bin` 等可判定系统根目录可识别，普通 HTTPS、profile URI、案号与相对路径不误报。
- 该边界是保守启发式：不宣称任意“中文 + `/` + ASCII”都可区分，后续有新型路径应继续补对抗样本。

### 6. 配置与错误契约
- 团队路由已知目录离线/权限问题返回 503，绑定冲突 409，未识别异常保留 500，不再统一写成 400。
- 更换工作日志根目录会解除独立成员映射时，先列出对象并再次确认，取消则完整保留原配置。
- 未开启同步也可刷新；窗口聚焦、设置保存和明确的 scope 409 后重读权威状态，不重放旧写请求。

## 三、修改文件清单（按模块）

### 模块 3 后端
- 新增：`modules/teamCollab/cases.ts`、`logFiles.ts`、`logSync.ts`、`member.ts`、`watch.ts`、`teamLogLifecycle.ts`。
- 修改：`caseLogService.ts`、`caseDismissalService.ts`、`caseManager.ts`、`agentApprovalExecutors.ts`、`nutstoreGuard.ts`、`teamTodoService.ts`、`teamTodoStore.ts`、`routes/teamCollab.ts`。
- 测试：`teamLogSync.test.ts`、`teamTodo.test.ts`、`nutstoreGuard.test.ts`、`teamCollabRoutes.test.ts`。

### 模块 3 前端与 shared
- `CaseLogPanel.tsx`、`TeamLogControls.tsx`、`TeamSchedulePage.tsx`、`TeamTodoPanel.tsx`、`TeamTodoSettings.tsx`、`App.tsx`、`CaseLogsView.tsx`。
- `api/teamCollab.ts`、`teamTodo.ts`、`caseLogTeam.ts`、`caseLogTeam.test.ts`、`teamScheduleFrontend.test.ts`、`teamCollabRecovery.test.ts`、`packages/shared/src/types.ts`。
- `docs/TEAM_LOG_SYNC.md` 保留双机使用与验收指引。

### 合并保留
- 保留 main 的 V5、多对话、模块 7、上诉期和全部交接/Spec 文档。
- 未启动阿里云迁移；当前坚果云实现是既有同步方式，后续是否切换中央协作按独立 Spec 评审实施。

## 四、新增/变更接口与状态

- `POST /api/cases/:caseId/team-logs`：支持 `enable/pause/preview/migrate/link/sync`；暂停仍返回持久 shared；业务 409 与 scope 恢复分别处理。
- `GET/PATCH /api/team-todos/config`：成员发现、独立成员映射、currentOperator 与离线状态；目录/成员集变化影响日志 scope。
- `POST /api/team-todos/:todoId/events`：非 comment 必须携带当前 base，错误码见上。
- outbox：`sent=0` 待发送、`sent=1` 已发布、`sent=2` 取消/隔离并保留审计原因。
- 无 OCR、模型网关、SuperDoc、金助理配置变更，未改真实坚果云文件或正式案卷。

## 五、已实测项

### 自动化与独立复审
- main 执行 `pnpm build && pnpm test:all`：
  - Server：**672/672 pass**；
  - Web：**229/229 pass**；
  - Legal MCP：**4/4 pass**；
  - Python：**140/140 OK**；
  - 执行计算：**1/1 pass**。
- 合计 **1046 项通过，0 失败，0 跳过**。
- 撤回父链、崩溃恢复、任意 POSIX/URI、scope、案件删除、同名律师、排期、轮询和 V5 多轮独立复审均通过。
- `git diff --check` 通过；仅保留既有 Vite 大包/JSZip 混合导入警告。

### 隔离浏览器与合成双机
- 使用临时 CASE_STORAGE_ROOT、TEAM_TODO_DATA_ROOT 和共享目录，创建两个合成成员、独立 portableCaseId、双向共享文件，不使用正式案卷或真实坚果云。
- V5 实际页面：本机 1 条＋团队只读 1 条，角标和底部均为 2；团队记录无编辑/删除按钮，本机共享记录保留编辑、删除及撤回提示。
- 暂停后“已加入同步”和撤回提示仍保留，团队只读副本按预期隐藏。
- 无 currentOperator 时“新增任务 / 派活”禁用，不使用首位成员兜底。
- 模拟目录离线后显示“仅展示最近一次离线快照，已禁用全部写入”，新增任务保持禁用。
- 验收准备阶段曾发现隔离变量漏配，已立即恢复原团队目录与「居君」记录人配置，并确认原路径别名；后续全部在独立临时目录完成，未把测试数据写入正式配置。

### main 3090 发布核验
- main `pnpm build` 通过，旧进程停止后由 v0.149 新构建重启。
- `GET /api/health`：`ok:true`，`storageRoot:/Volumes/external 4t/自研harness`，`engine:dsh`，`model:qwen3.8-flash`。
- 首页引用最新资源：`assets/index-IgJnDFUx.js`。

## 六、未测项与遗留问题

- 未在真实 Mac＋Windows 坚果云环境做端到端同步、延迟、离线恢复和冲突副本验收；本轮使用独立目录与双机模拟。
- 浏览器中尚未实测复杂 409 时序、失败后点击重试、focus 勾选保留、拖拽改派及 Word/JPG 下载；对应路径已有 SSR、纯 helper 和 API 自动化覆盖。
- 未调用真实模型评估团队日志 AI 润色质量，未使用真实案卷。
- 阿里云中央协作 Spec 仍是独立待实施方案，本轮未部署、未迁移数据。

## 七、下一步建议

1. 按 `docs/TEAM_LOG_SYNC.md` 用合成案件补一轮真实 Mac＋Windows 坚果云验收，重点覆盖断链撤回、崩溃恢复和离线只读。
2. 补浏览器交互矩阵：拖拽改派、409 后重试、focus 勾选、历史迁移、真实下载。
3. 若启动阿里云协作，先评审中央权威数据模型、离线策略和迁移回滚，不与本轮坚果云修复混作同一事实源。
