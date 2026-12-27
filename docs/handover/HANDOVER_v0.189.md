# v0.189　团队任务成员文件夹排除/白名单（修复真实库目录误识别）

2026-12-28 · 基线 v0.188（`2530319`） · 依据：真实 3090 工作台只读调查与用户明确选择（程序加排除/白名单，不挪动 Obsidian 目录）

## 背景与思路

真实工作台将 `workLogRoot` / `todoRoot` 都指向 Obsidian 库根目录 `/Volumes/external 4t/Nutstore Files/⭐️团队日志/团队日志`，成员发现规则把该目录下每个一级文件夹都识别为团队成员：5 位真实成员（居君、张文刚、张瑜、李曦程、胡睿）之外，误识别 7 个目录（01当前日志、02庭审记录、03案件库、待办事项、归档日志、模板、obsidian用法研究笔记），导致界面出现大量虚假成员/任务列。真实 `/api/team-todos` 当时 activeItems=0、historyItems=0、issues=0。

本轮按用户选择实现「成员文件夹排除名单 + 候选文件夹勾选/恢复」：只改代码、测试与文档，不移动/删除任何真实文件，不改动真实 3090 配置数据；部署后由用户/协调者在设置页勾选排除项并保存。四开关与模型配置未改动，不触碰安全核心、协作协议、数据库迁移与其余 8+1 模块边界。

## 实现内容

### 1. 配置模型与 API 形态

- `packages/shared/src/types.ts`
  - `TeamTodoConfig` / `TeamTodoConfigPatch` 新增 `excludedMemberFolders?: string[]`：不纳入团队成员的 `workLogRoot` 直接子文件夹名称（basename，NFC），默认 `[]`，兼容旧配置（缺字段读取返回 `[]`）；仅保存在本机私有 `team-todos.json`，不写入共享目录，也不进入共享待办 item/event 格式。
  - 新增 `TeamTodoMemberFolderCandidate`：`{ name: string; excluded: boolean; available: boolean; personKey?: string; memberName?: string }`；`TeamTodoConfig.memberFolderCandidates?: TeamTodoMemberFolderCandidate[]` 为运行时发现结果，不持久化、不含本机绝对路径。
  - `TeamPerson` 新增可选内部标记 `excluded?: boolean`：被排除的历史成员只留在私有快照用于恢复身份，不对外作为可用成员。
- `apps/server/src/teamTodoStore.ts`
  - `normalizeExcludedMemberFolderNames`：必须是数组、最多 200 项；每项必须为字符串、trim + NFC 归一化、非空、不超过 200 字；禁止 `/`、`\`、`\0`、`.`、`..`；去重；非法值抛 400 清晰提示。
  - 读取旧配置时 `excludedMemberFolders` 缺省补 `[]`；`writeTeamTodoConfig` 改为显式列出持久化字段，确保 `discoveryWarning` / `memberFolderCandidates` 等运行时字段绝不落盘。
- `GET /api/team-todos/config` 返回过滤后的可见成员，并附带 `excludedMemberFolders` 与运行时 `memberFolderCandidates`（包含 `workLogRoot` 下非噪音一级目录、`excludedMemberFolders` 中当前不在磁盘的名字、以及历史成员目录；被排除目录仍保留在候选中供界面重新勾选恢复，`available: false` 时标注目录暂不可用）。
- `PATCH /api/team-todos/config` 接收 `excludedMemberFolders`（与 `workLogRoot` / `memberFolders` / `currentOperatorPersonKey` 等同一接口），非法名称返回 400；`updateTeamTodoConfig` / `bindWechatUser` 返回同样经过过滤并附带候选列表的配置。

### 2. 成员发现与状态行为

- `discoverMembersForConfig`（`apps/server/src/teamTodoService.ts`）扫描 `workLogRoot` 一级目录时跳过 `excludedMemberFolders` 中的名字（按 NFC 匹配；只作用于根目录直接子目录）。
- 被排除文件夹不再出现在 `discoverTeamMembers`、`GET config.members`、`GET /api/team-todos` 的 `members` / `currentOperator`、设置页 chips、当前操作人下拉、负责人/改派/历史筛选/微信绑定候选中；`resolveWechatUser` 对被排除成员返回 `null`；远程概览同样过滤被排除成员。
- 被排除文件夹若曾在 `config.members` 中存在，私有快照保留为 `available: false, excluded: true`，不对外展示为可用成员；重新勾选（移出排除列表）后按原 `workLogFolder` 复用原 `memberUuid` / `personKey` / `aliases`，不制造重复身份。
- 当前操作人所在文件夹被排除时：服务端保存后清空 `currentOperatorPersonKey`；设置页取消勾选当前操作人所在文件夹时立即清空当前选择并提交 `null`，不会留下无效当前操作人；排除导致成员列表为空时，后端成员/候选人状态明确，前端显示「候选文件夹均已排除，暂无可用成员；请在上方重新勾选『作为团队成员』并保存即可恢复」空态与恢复说明。
- 已有待办引用被排除成员时：不静默改派、不丢失历史归属，待办 assignee/recordedBy 保持原 `personKey`；`GET /api/team-todos` 的 `issues` 增加 `excluded_member` 专有 issue（分别说明负责人/派活人所在文件夹已被排除），不再泛化为 `unknown_member`；恢复纳入后 issue 消失。
- 变更 `workLogRoot` 时清空 `excludedMemberFolders`，并保持原有清空 `memberFolders` 与 `currentOperatorPersonKey` 的语义；前端更换根目录确认框同步提示将清空排除名单。
- 显式 `memberFolders`（独立成员目录）仍是显式纳入，不受根目录排除名单影响（同名目录仍可被发现）；已用测试固化。
- 设置页当 `todoRoot` 与 `workLogRoot` 相同时显示非阻塞提示建议分目录，不阻止保存。

### 3. 设置页 UI 与刷新

- `TeamTodoSettings` 在「发现成员与当前操作人」新增「成员文件夹」管理区：逐一列出候选文件夹与「作为团队成员」复选框（`aria-label="${name} 作为团队成员"`），清楚显示「已纳入 / 已排除 / 当前操作人 / 目录暂不可用」；文案明确「只影响本机成员识别；不会移动或删除任何文件」。
- 排除项仍留在列表中可随时重新勾选恢复；保存按钮沿用「保存目录与操作人」，提交 `excludedMemberFolders`；保存后 `applyConfig` 刷新 chips、当前操作人下拉、成员候选与空态，并继续广播 `TEAM_TODO_SETTINGS_CHANGED_EVENT`。
- `TeamTodoPanel` 新增对 `subscribeTeamTodoSettingsChanged` 的订阅（打开期间收到事件立即以 `preserveConflicts: true` 刷新并防重入/清理），与 `TeamSchedulePage` / `TeamLogControls` 的既有监听一起保证保存后成员、操作人和任务列同步刷新。
- 未引入自动默认排除启发式（避免误伤真实同名人名文件夹）；以显式用户勾选为准，既有术语、折叠高级设置与其他设置能力保持不变。

## 修改文件清单

- 共享类型：`packages/shared/src/types.ts`
- 服务端：`apps/server/src/teamTodoStore.ts`、`apps/server/src/teamTodoService.ts`、`apps/server/src/modules/teamCollab/remoteTodoService.ts`
- 前端：`apps/web/src/teamTodo.ts`、`apps/web/src/components/TeamTodoSettings.tsx`、`apps/web/src/components/TeamTodoPanel.tsx`
- 测试：`apps/server/src/tests/teamTodo.test.ts`（新增 5 项 v0.189 测试，共 29 项）、`apps/server/src/tests/teamCollabRoutes.test.ts`（新增 1 项，共 7 项）、`apps/web/src/taskAssignmentUx.test.ts`（新增 2 项，共 9 项）、`apps/web/src/teamTodo.test.ts`（新增 1 项，共 25 项）
- 冒烟：新增 `scripts/smoke-team-member-folders-v0189.mjs`（隔离临时目录：2 个真人成员目录 + 5 个非成员目录，不触碰真实 3090 / Nutstore）
- 文档：本交接、`docs/handover/README.md`、`CHANGELOG.md`、`README.md`、`AGENTS.md`（最新交接链接）

## 验证记录

- `pnpm build`：通过（共享/legal-mcp/协作/服务端/前端全部构建；新首页资源 `assets/index-jwe3rhCh.js`）。
- `pnpm test:all`：全部通过，合计 **1,537 项**：服务端 **966**、前端 **355**、协作 **69**、MCP **5**、vendor **141**、执行计算 **1**；`test:module7` 返回 **PASS**；0 失败、0 跳过、0 todo。
- 隔离浏览器冒烟（Playwright + 隔离临时 `CASE_STORAGE_ROOT` / `TEAM_TODO_DATA_ROOT` / 合成目录，无真实数据）：
  - 新增 `scripts/smoke-team-member-folders-v0189.mjs`：**46 / 46 检查通过**（初始 7 候选全勾选→取消 5 个非成员→保存→成员 chips/操作人下拉/面板列只剩张律师/李律师→当前操作人保持有效→重进设置仍保持排除→重新勾选模板恢复并沿用原 personKey）；截图输出至 `/Users/jujun/orca/projects/Home/.agent-loop/ux-tests/shots/v0189-01-panel-all-folders.png` ～ `v0189-07-settings-restored-template.png`（7 张）。
  - 既有 `scripts/smoke-task-assignment-v0186.mjs`：**22 / 22 检查通过**（无回归）。
- 本地 3090 重启：构建后停止旧进程并重新 `pnpm start`（日志为本机私有 `/private/tmp/lianyue-3090-v0189.log`，权限 0600，不展示票据）；`/api/health` 返回 `{"ok":true,"storageRoot":"/Volumes/external 4t/自研harness","engine":"dsh","model":"deepseek-flash"}`；首页引用 `assets/index-jwe3rhCh.js` 且资源 HTTP 200。
- 真实配置未被改动：未对 3090 调用任何 `PATCH /api/team-todos/config`，未改动 `workLogRoot` / `todoRoot` / `excludedMemberFolders` 的真实数据；未移动、删除任何真实文件。
- 四开关 `personalSync/teamLogs/caseChannels/importEnabled` 未改动并保持默认关闭；模型/API Key 配置未改动（本轮未触碰 `.env` 或设置保存接口；重启前后 3090 运行设置显示模型为 `deepseek-flash`，与启动前一致）。

## 未测项与缺环境（不得宣称通过）

- 真实 3090 用户/协调者在其设置页勾选排除 7 个 Obsidian 目录后的真实数据验收未由本轮执行（按任务要求不改真实配置，留给用户/协调者操作后目检）。
- 真实多机/多设备对 `excludedMemberFolders` 的各自本机配置行为未做双机联调（该配置按设计只存各机私有 `team-todos.json`，不写入坚果云）。
- 真实桌面 1366×768/1440×900 全页面键鼠人工目检、真实 Word/JPG、真实 `dsh` 子进程现场、真实异机主备/灾备、真实 IdP、V2 `.lhb` 等仍为既有未测/未实施项。
- 未实施自动启发式默认排除（按方案以显式勾选为准）；被排除成员历史待办在面板中的展示/改派人工体验留待现场复核。

## 遗留风险与下一步

1. 部署后请在真实 3090 的「设置 → 团队任务 → 成员文件夹」取消勾选 7 个非成员目录并保存，核对成员只剩 5 位真实成员、当前操作人有效、任务面板/排期页无虚假列。
2. 若两台电脑都指向同一 Obsidian 根目录，需在各自电脑的私有设置中分别保存排除名单（不同步他人本机设置，符合红线）。
3. 如需默认推荐非成员目录，应作为后续独立需求并以可恢复建议而非强制默认实现，避免误排除真实同名人名。
