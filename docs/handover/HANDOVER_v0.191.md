# v0.191 本地集成：对接远端 v0.190 案件物理文件夹协作（未发布/未打标签）

2026-12-28 · 本地集成树分支 `fix/b-systematic-1227-v190` · 最终代码点 `fe9ad82616a43c81c0197d185090b2eb87ebf39c` · **仅本地集成与隔离验证，未推送、未合主线、未打标签、未发布、未重启 3090**

## 背景与思路

远端官方 v0.190（`06c5d37eaed5af222ac476e0af0c71c970c5c298`，`v0.189` 之后 6 个提交、25 files +6025/-24）新增「案件物理文件夹协作」：保留现有坚果云 8 条红线与 Append-Only 协议，按案目录 `<案根>/协作记录/工作台/v1/data` 读写单案任务与日志，新增 `/api/cases/:caseId/folder-collab` 四接口与 `FolderCollabPanel`，并弃用原 v0.1 中央账号/ACL 方案；不改 `db.ts`、`collab-server`、旧全局 `workLogRoot`/`todoRoot` 入口。官方交接与规范见 [HANDOVER_v0.190.md](HANDOVER_v0.190.md)、[PHYSICAL_FOLDER_COLLAB_SPEC_v0.2.md](../architecture/PHYSICAL_FOLDER_COLLAB_SPEC_v0.2.md)。

B 分支此前基于 v0.189 已完成本地集成 v0.190（对接远端 v0.189、I2 语义适配、I3 独立复验、I5 两项边界补丁、I6 正式归档旧状态入口封堵），其历史交接原文因与远端官方 v0.190 同名，逐字节另存为 [HANDOVER_LOCAL_B_v0.190.md](HANDOVER_LOCAL_B_v0.190.md)（sha256 `138a9e6c8e9e80825ac8a11b689008873108e17d8ab197637aee89f2a7fb9928`）；官方 [HANDOVER_v0.190.md](HANDOVER_v0.190.md) 保留远端原文（sha256 `2df182c898d6ba03387646f9866bfa405171253bd02f9e8abccd05367ed8fe0e`）。本轮以保留双亲的 `git merge --no-ff origin/main` 将远端 v0.190 合入 B 集成分支，逐项保留双方能力、解决 3 个冲突并复核 4 个自动合并文件，追加 1 项合并回归测试，形成本地集成交付点 `fe9ad826`。按任务口径，B 侧新的本地集成交付版本定为 `v0.191`（远端 `v0.190` 标签已占用；本轮不打标签、不推送）。

## 父链与提交

| 节点 | 提交 | 说明 |
|---|---|---|
| B 集成基线（合并第一父） | `09b5d8c6b203c7bab02f08c1600e11d9ddcbd2a6` | `v0.190 test: 加固启动器后台清理回归等待上限`（I6b；含 I5/I6 补丁与本地 v0.190 文档）。 |
| 远端 `origin/main` v0.190（合并第二父） | `06c5d37eaed5af222ac476e0af0c71c970c5c298` | 官方案件物理文件夹协作（Spec v0.1/v0.2、folderCollab 服务/存储/路由/面板/测试/冒烟、`nutstoreGuard` 安全加固、文档）。 |
| 合并提交 | `e4f25b3f22aefacaf44d3e06861e5d513070ce7c` | `v0.191 merge: 对接远端v0.190案件物理文件夹协作并保留B侧修复`；`09b5d8c6..e4f25b3f` 26 files +6122/-102（相对 B 父新增远端全部文件、另存 LOCAL_B 与冲突合并结果）。 |
| 合并回归测试提交 / 最终代码点 | `fe9ad82616a43c81c0197d185090b2eb87ebf39c` | `v0.191 test: 校验合并后原子发布保留目录复核与禁止重建父目录选项`（`apps/server/src/tests/nutstoreGuard.test.ts` +27；`09b5d8c6..fe9ad826` 27 files +6149/-102，`06c5d37e..fe9ad826` 262 files +37219/-3006）。 |
| 文档落账提交 | 另作本地 `v0.191 docs` 提交 | 本文件、`README.md`、`CHANGELOG.md`、`docs/handover/README.md`、`系统性修改计划.md` 及 B 本地 v0.190 旧链接修正。 |

**无代码修复提交说明**：合并后的 `nutstoreGuard` 双向能力经 TypeScript 构建、定向测试、完整 `test:all` 与冒烟实测均通过，未发现需要修改产品源码的语义冲突；仅补 1 项回归锁定合并后双能力，故无额外 `fix` 提交。

## 冲突解决、自动合并复核与命名处理

**3 个冲突**：

1. `apps/server/src/nutstoreGuard.ts`：**逐函数保留双方能力**。保留 B 侧 `withVerifiedSyncDirectory`、`syncFileIdentity`、`discardVerifiedSyncFile`、`publishInDirectory` 的稳定目录实体锁定、清理隔离/凭据/不确定语义（`IMMUTABLE_PUBLISH_UNCERTAIN`、`SYNC_CLEANUP_UNAVAILABLE` 等），以及 `atomicPublishImmutableFile(target, data, recheckDirectory)` 重载与返回 `BigIntStats`；同时纳入远端 `localPath` 中文引号/逗号/句号等标点边界、`AtomicPublishOptions { createParents?: boolean }`（默认 `true` 保持旧递归建父目录；`false` 时缺目录 503、符号链接或非普通目录 409，禁止失挂后重建假根）及 `const resolved = path.resolve(targetPath)` 保留调用方原生路径、不做 NFC 重写（远端 P1-6）。合并后的重载支持 `(target, data)`、`(target, data, options?)`、`(target, data, recheckDirectory, options?)`；旧两参与 B 目录复核调用语义不变，新 `publishChange`/folderCollab 的 `{ createParents: false }` 调用正确命中目录校验分支。导出检查：合并后导出集合为两亲本并集（B 的 `withVerifiedSyncDirectory`/`syncFileIdentity`/`discardVerifiedSyncFile` 与远端 `AtomicPublishOptions` 均在，无导出丢失）。
2. `CHANGELOG.md`：顶端保留远端官方 `v0.190` 条目，其下保留 B 本地 `模块 7 v0.181` 条目与全部历史；底部保留本地集成 v0.190/I5/I6 记录，文档提交中将 B 本地 v0.190 链接改指 `HANDOVER_LOCAL_B_v0.190.md` 并追加本地 `v0.191` 记录。
3. `docs/handover/HANDOVER_v0.190.md`（add/add）：取远端官方 v0.190 原文（逐字节，sha256 如上）；B 原来地 v0.190 交接逐字节另存 `docs/handover/HANDOVER_LOCAL_B_v0.190.md`（sha256 如上），并在 `docs/handover/README.md` 登记。

**4 个自动合并文件语义复核**：

- `AGENTS.md`：远端最新交接链接更新为官方 `HANDOVER_v0.190.md`，B 的「推送须手动确认」等交付纪律完整保留。
- `README.md`：顶部/发布表保留远端官方 `v0.190` 发布记录与 `v0.190` 当前工作区版本口径；底部本地集成记录保留，文档提交修正本地 v0.190 链接并追加本地 `v0.191`（未发布）。
- `docs/handover/README.md`：顶部保留远端官方 v0.190 正式发布摘要与链接；底部本地集成记录保留，文档提交登记 `HANDOVER_LOCAL_B_v0.190.md`、修正旧链接并追加本地 `v0.191` 行。
- `packages/shared/src/types.ts`：双方只增不破。B 侧 `CaseProfileWriteCondition`、`CriminalReviewRunFile.sourceInvalidated?`、`ContractReviewConversionRequest.expectedDirectory?` 与远端 `FolderCollabIssue/Author/Snapshot/WriteBase/CreateLogInput/CreateTodoInput/TodoEventInput/TodoEventType/WriteResult` 均存在，经 `packages/shared/src/index.ts` 既有 `export * from './types.js'` 导出；两亲本自动合并均无字段/导出缺失。

**命名与旧链接处理**：`HANDOVER_v0.190.md` 只表示远端官方文件；B 本地 v0.190 一处旧链接（`CHANGELOG.md` 本地集成 v0.190 与 I5/I6 三条、`README.md` 本地集成 v0.190 一条、`docs/handover/README.md` 本地集成 v0.190 一行）改指 `HANDOVER_LOCAL_B_v0.190.md`。`系统性修改计划.md` 旧 §5/§6 原文按要求不删改（其中 §6 历史叙述中的 `HANDOVER_v0.190.md` 保留为历史文字，在本轮 §7 说明其现对应 `HANDOVER_LOCAL_B_v0.190.md`）；顶部新增 v0.191 当前结论，文末追加 §7。官方 v0.190 相关链接（`AGENTS.md`、顶部发布记录、`docs/handover/README.md` 顶部）保持指向官方 `HANDOVER_v0.190.md`。

## 语义复核与最小修复

- **folderCollab 与 nutstoreGuard/syncFileCleanup/caseDirectoryGuard**：`apps/server/src/modules/teamCollab/folderCollab.ts`、`folderCollabStore.ts`、`routes/teamCollab.ts` 仅新增按案协议目录与四接口，沿用远端自有路径链/`rootRevision`/身份证据/`degraded` 只读降级/操作号幂等校验；写共享文件经 `publishChange(..., { createParents: false })`（日志）与 `atomicPublishImmutableFile(..., { createParents: false })`（署名标记/任务/事件），合并后的 `nutstoreGuard` 正确执行缺父目录/非普通目录拒绝与原生路径保留，未绕过 B 侧保护。B 侧 `syncFileCleanup`/受保护目录复核只用于显式传入 `recheckDirectory` 的既有调用方（合同转正、手续发布、刑事导出、文书模板等），远端 folderCollab 路径按其 Spec 采用 `createParents:false` + 逐层目录校验，二者无调用冲突；本轮未将 B 的稳定 fd 隔离清理强加到远端新路径，列为保留边界。B 侧 `caseDirectoryGuard`/目录登记用于正式归档/合同转正/手续等既有入口，folderCollab 按 Spec 从当前 `cases.root_path` + 身份证据 + `rootRevision` 定位与校验，既有模块保护未被改动。
- **共享类型与前端保留**：远端 `FolderCollab*` 类型、`apps/web/src/components/FolderCollabPanel.tsx`、`CaseLogPanel.tsx`/`CaseTodosView.tsx` 入口、`api/teamCollab.ts` 方法及 `folderCollab` 前后端测试全部保留；B 既有前端与回归无删改。`teamTodoStore.ts`/`teamTodoService.ts` 新旧目录协议混用校验使用 B 保留并合并的 `canonicalPathForGuard`、`localPath`、`isIgnoredSyncNoiseFile`、`isNutstoreConflictFileName`。
- **最小补测**：`apps/server/src/tests/nutstoreGuard.test.ts` 新增 1 项，断言合并后 `{ createParents: false }` 缺父目录返回 503 且不重建目录、`{ createParents: true }` 正常建目录、普通目录可写、`recheckDirectory` 调用仍返回凭据（`nlink=1`），非 Windows 下符号链接父目录返回 409 零写。未修改产品源码。

## 新增/变更接口

- 沿用远端 v0.190 新增接口（本机同源会话 + CSRF；写入另需 `X-Litigation-Direct-User: 1`，仅本机 `collabMode() === 'local'`，V2 已接管/远程 426）：
  - `GET /api/cases/:caseId/folder-collab`
  - `POST /api/cases/:caseId/folder-collab/logs`
  - `POST /api/cases/:caseId/folder-collab/todos`
  - `POST /api/cases/:caseId/folder-collab/todos/:todoId/events`
- 合并后 `atomicPublishImmutableFile` 重载同时兼容旧两参、远端 `(target, data, { createParents })` 与 B `(target, data, recheckDirectory, options?)`；`atomicPublishImmutableFile`/`publishChange` 的 `createParents` 默认仍为 `true`。
- 共享类型按远端 v0.190 新增 `FolderCollab*`（见上），B 侧既有类型无删改；本轮无数据库迁移、无新依赖/锁文件/版本文件变更。

## 验证记录与证据

证据根 `E = /private/tmp/b31-v190-1228/I7`（`results.md`、`progress.md` 及原始日志、PID/退出码文件；I1–I6 证据原样保留未覆盖）。全部命令使用离线既有依赖与 I7 隔离的 `HOME`/`XDG`/`CASE_STORAGE_ROOT`/`KINGLEX_DATA_ROOT`/`TMPDIR`（Node v24.24.0、pnpm 11.28.5、Python 3.12.16），不触 3090/真实案卷/真实坚果云/外网。自动化测试均 0 fail/0 skip。

| 验证项 | 命令与结果 | 证据 |
|---|---|---|
| `pnpm build`（合并后） | exit 0，5 包通过，Vite built 22.68s，首页 `assets/index-B6LO0jh1.js`；PID 23263 | `E/build.log`、`build.pid`、`build.exit` |
| `pnpm build`（最终代码点） | exit 0，5 包通过，Vite built 22.39s，首页 `assets/index-B6LO0jh1.js`；PID 31834 | `E/build-final.log`、`build-final.pid`、`build-final.exit` |
| 受影响定向服务端 | `tsx --test` 10 文件（folderCollab、nutstoreGuard、windowsProtectedFiles、teamLogSync、teamTodo、teamCollabRoutes、caseLogService、archiveStatusGuard、folderTagAndIdentity、v190Integration）：**130 / 130**，exit 0；PID 23177 | `E/targeted-server.log`、`targeted-server.pid/.exit` |
| 受影响定向前端 | `tsx --test` 4 文件（folderCollab、taskAssignmentUx、teamTodo、teamCollabApi）：**37 / 37**，exit 0；PID 23237 | `E/targeted-web.log`、`targeted-web.pid/.exit` |
| 合并回归定向 | `tsx --test src/tests/nutstoreGuard.test.ts`：**22 / 22**（含新增 1 项），exit 0 | `E/nutstore-guard-merged.log`、`nutstore-guard-merged.exit` |
| 完整 `pnpm test:all`（合并后、补测前） | exit 0，PID 23665：server **1356/1356**、web **502/502**、collab **69/69**（9 suites）、mcp **5/5**、vendor Python **143/143** + Node **1/1**、module7 **PASS**（合计 2,076 项自动化测试） | `E/test-all-1.log`、`test-all-1.pid/.exit` |
| 完整 `pnpm test:all`（最终代码点） | exit 0，PID 32210：server **1357/1357**、web **502/502**、collab **69/69**（9 suites）、mcp **5/5**、vendor Python **143/143** + Node **1/1**、module7 **PASS**（合计 **2,077** 项自动化测试） | `E/test-all-2.log`、`test-all-2.pid/.exit` |
| 远端新增隔离浏览器冒烟 | `node scripts/smoke-folder-collab.mjs`：**22 / 22** checks，exit 0；PID 31430；使用构建后 `apps/server/dist` 与隔离临时目录/随机回环端口，隔离 `HOME`/坚果云根；真实 Chrome headless | `E/smoke-folder-collab.log`、`smoke-folder-collab.pid/.exit` |

计数对照：I6 最终为 2,052 项；合并远端 v0.190 带来服务端 +16（`folderCollab.test.ts`）与前端 +8（`folderCollab.test.ts`）至 2,076；补测 +1 至 **2,077**。本轮 I7 无产品测试失败日志；仅命令执行期间出现过一次外层 shell 路径拼写失误（未生成任何日志/未影响仓库或测试结果）。

## 未测项、保留边界与下一步建议

- **未测范围**：未做真实双机/真实坚果云同步客户端/外置卷挂载卸载断电与占位冲突验收（按官方 Spec §8 仍属后续现场验收）；未做 Windows/Linux 实机；未触真实案件、真实主库、日常 3090 或重启核对；未跑真实模型/OCR/MinerU/金助理（保持停用）、真实外联、桌面人工全页面目检；未运行依赖真实模型隐私通道的旧合同流程脚本。
- **保留边界**：folderCollab 路径沿用远端 `createParents:false` + 逐层路径/身份/根版本校验与普通临时件清理，不使用 B 侧 `syncFileCleanup`/固定目录实体隔离清理；folderCollab 不调用 `caseDirectoryGuard`/目录登记令牌而按自身 Spec 定位校验；两者未发现行为冲突，若后续要把 B 的稳定目录隔离清理扩展到新协作路径，需另行评审并补跨平台回归。B 本地 v0.190 交接（含 I5/I6）现位于 `HANDOVER_LOCAL_B_v0.190.md`；《系统性修改计划》旧 §5/§6 原文未改，历史引用按 §7 说明对应关系。
- **下一步建议**：先由协调人复核本轮合并、文档与证据，再决定是否推送本分支或创建 PR；按仓库纪律推送/打标签/合并主线仍需用户明确手动确认。发布前建议在隔离或真实 3090 环境补一组合成案件文件夹的官方 Spec §8 验收及真实坚果云双机检查，并确认是否将 B 的稳定目录实体清理保护纳入 folderCollab 后续迭代。

## 回退方式

- 文档回退：`git revert` 本轮 `v0.191 docs` 提交，仅撤销 `HANDOVER_v0.191.md`、索引/计划/日志记录与旧链接修正，不影响代码点 `fe9ad826`；注意回退后 B 本地 v0.190 链接会重新指向官方文件，需同步核对。
- 代码/测试回退：先 `git revert fe9ad826` 撤销新增回归测试，再 `git revert -m 1 e4f25b3f` 保留第一父 `09b5d8c6` 回到合并前 B 集成分支状态（撤回远端 v0.190 新功能并恢复 B 原本地 `HANDOVER_v0.190.md`；如需保留远端官方交接则恢复 `HANDOVER_LOCAL_B_v0.190.md` 与索引）。禁止重置/改写共享历史或远端 `main`。
- 数据注意：远端 folderCollab 只向案件目录 `协作记录/工作台/v1/data` 追加文件、不改 `db.ts`/无迁移；回退代码不删除已写入的共享协作文件或案卷，回退前应停用新文件夹协作入口并保全现场，旧全局事件/日志与任务数据不受影响。回退后不要自动清理冲突副本或协议文件，由人工核对保留。
