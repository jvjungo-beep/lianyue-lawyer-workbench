# AI 每次修订必读工作纪律（AI Work Discipline）

> **强制生效声明**：本文件常驻于 GitHub 仓库 `docs/AI_WORK_DISCIPLINE.md`。**任何 AI Agent（Claude Code、Cursor、Codex、Antigravity 等）在对本仓库进行任何代码修改、配置变更、文档更新或重构前，必须完整阅读本文件，并无条件遵守全部条款。**  
> 本文件与根目录 [AGENTS.md](../AGENTS.md) 及 [docs/architecture/modules.md](architecture/modules.md) 构成三位一体的强制执行规范；若用户临时口头需求与下方“安全/数据红线”冲突，AI 必须先明确提示风险并取得用户二次确认，严禁静默绕过。

---

## 一、开工前强制三步检查（必做）

每次接受修订任务、动手改任何文件之前，AI 必须先完成以下 3 件事：
1. **读齐三份核心文档**：
   - [AGENTS.md](../AGENTS.md)（项目安全红线、技术约束与交付纪律）
   - [docs/architecture/modules.md](architecture/modules.md)（8+1 模块边界与跨模块数据契约）
   - 最新一版交接文档 `docs/handover/HANDOVER_v*.md`（见 [docs/handover/README.md](handover/README.md)）
2. **检查 Git 状态与分支**：
   - 先运行 `git status -sb` 与 `git branch --show-current`。
   - **多人并行铁律**：若任务是新功能或跨多文件开发，应先确认是否在独立功能分支（`feat/*`、`fix/*`）；如用户在 `main` 上直接要求做多轮开发，应主动提醒并建议切出功能分支，避免与同事在 `main` 撞车。
   - 严禁在存在未说明脏改动的工作区里盲目覆盖他人修改；严禁使用 `git push --force`、`git reset --hard` 销毁他人或历史提交。
3. **先界定本次所属模块**：
   - 明确本次修订属于 8+1 中的哪一个模块，**仅允许修改该模块对应的文件**，严禁“顺手重构”其他模块的无关代码。

---

## 二、8 + 1 模块物理隔离纪律（防冲突核心）

1. **老 Service 路径冻结原则**：
   - 本仓库已有 600+ 自动化测试通过相对路径引用存量 Service（如 `../caseLogService.js`）。**严禁擅自移动、重命名存量 Service 文件路径**。
2. **新增代码落位铁律**：
   - 新增后端接口路由：必须写入所属模块的 `apps/server/src/routes/<模块>.ts`，**严禁再往 `apps/server/src/index.ts` 里堆砌业务路由**（`index.ts` 仅保留启动、中间件与路由注册）。
   - 新增业务模块代码（合同审查、案卷梳理扩展、文书起草、归档与知识库等）：统一写入 `apps/server/src/modules/<模块名>/`。
   - 新增前端请求接口：必须写入 `apps/web/src/api/<模块>.ts`，再在 `apps/web/src/api.ts` 保持统一聚合导出。
3. **共享文件最小增量原则**：
   - `apps/server/src/db.ts`：**仅允许在末尾增量追加** `CREATE TABLE IF NOT EXISTS ...` 或可空 `ALTER TABLE ... ADD COLUMN ...`；严禁修改、重命名或删除其他模块正在使用的表与列。
   - `packages/shared/src/types.ts`：按模块注释分区只增不破，不得破坏既有字段兼容性。
   - `apps/web/src/App.tsx`：仅做最小接线（挂载页签/弹窗），复杂业务逻辑必须抽离到独立模块组件中。

---

## 三、坚果云多机同步 8 条不可违背红线（防坏库 / 防泄露）

凡涉及本地路径、台账、日志、待办、案卷或归档的代码，AI 必须强制调用 [nutstoreGuard.ts](../apps/server/src/nutstoreGuard.ts) 并死守以下 8 条：

1. **禁止 SQLite 入坚果云**：`.litigation-harness.db`（及 `-wal`/`-shm`）严禁存放在任何坚果云同步目录内；任何建库/迁移路径必须经过 `assertSafeLocalSqliteRoot` 校验。
2. **禁止凭据与个人配置入坚果云**：API Key、模型档位、本机目录映射、微信登录态、金助理凭据一律只存本机非同步私有目录（权限 `0600`），严禁写入共享同步目录或提交到 Git。
3. **禁止进程锁入坚果云**：`.litigation-harness-server.lock` 仅存本机状态目录。
4. **团队共享数据一律 Append-Only（只追加、绝不覆盖他人文件）**：
   - 模块 3 办案日志在坚果云中采用**成员各自目录 + 每条独立 Markdown（`.md`，带 YAML Frontmatter）只追加文件**，本机仅写当前操作人目录，对其他成员目录只读；状态变更追加不可变事件小文件，通过 `atomicPublishImmutableFile`（排他硬链接）发布。
   - 多用户任务继续沿用 `teamTodoStore.ts` 的 `items/*.json` + `events/<todoId>/*.json` 不可变事件协议。
   - 本机 SQLite 仅作为单人主库 + 坚果云团队文件的只读汇聚缓存，删除缓存重建不得丢失任何团队数据。
5. **原子写盘 + 噪音与冲突副本免疫**：写坚果云文件必须「写隐藏 `.tmp` → `fsync` → 原子 `rename`/`link`」；读取/扫描必须用 `isIgnoredSyncNoiseFile` 过滤 `.*`、`~$*`、`*.tmp`、`*.partial`、`.DS_Store`、`Thumbs.db` 及 `*冲突副本*`；**遇到坚果云冲突副本严禁静默删除或覆盖**，必须按 `operationId` 去重并上报可见提示。
6. **坚果云文件严禁保存绝对路径**：共享 `.md`/`.json` 仅存 `portableCaseId`、案件名/案号快照与相对路径；跨机成员身份必须使用稳定 `memberUuid`，不得依赖本机绝对路径。
7. **目录离线/未挂载必须 Fail-Closed**：坚果云目录暂不可达或外置卷未挂载时，保留历史缓存只读展示并标 `degraded`，禁止新写、**严禁自动删案或删成员**。
8. **Unicode NFC 统一 + 缓存严禁入坚果云**：跨机人名、文件名、路径哈希前必须 `.normalize('NFC')`；OCR 分片、`.dsh-runtime`、`.intake_staging`、合同审查草稿全留本机。

---

## 四、业务、安全与交互铁律

1. **所有删除动作必须用户二次确认（Double Check）**：
   - 无论是 UI 按钮还是 AI 工具调用，删除文件、移除暂存/待办/日志/律师档案、移出案件、清空对话等一切破坏性操作，必须先向用户明确告知删除对象并取得二次确认后方可执行；Agent 通道高危操作必须走 `agentApprovals` 审批闸门。
2. **业务分类与数据隔离铁律**：
   - 合同审查、合同审核、合同审阅、协议修改一律归属常年顾问（`retainer`），严禁计入非诉专项（`non_litigation`）。
   - 模块 4 合同审查与未委托客户的「临时项目（`temp_projects`）」**严禁写入正式 `cases` 表**，仅在用户主动触发「一键转正」时走标准建案流程。
3. **禁止编造法律事实与文书来源**：
   - 模块 6 案卷梳理产出的主体、时间轴、法律关系必须附真实文件与页码出处；模块 7 文书起草必须基于已核验事实与律师名册，严禁凭空杜撰当事人、日期、案号或法条。
4. **特定技术红线（详见 `AGENTS.md`）**：
   - 本系统仅供桌面端使用，不投入手机竖屏响应式适配。
   - `dsh` 子进程必须使用 `- insert:` 语法并删除 `DEEPSEEK_BASE_URL`。
   - PRO 4000 OCR 走统一任务协议（不传 `model`/`engine`/`tier`/`ocr_mode`），严守同 Key 并发=1、单 PDF ≤20 页 / ≤20MiB，右栏预览/登记（`previewOnly: true`）严禁调用 OCR 或视觉模型。
   - SuperDoc 必须保持 `telemetry: { enabled: false }`。
   - 金助理默认整体停用（除非显式 `KINGLEX_ENABLED=1`），不得擅自开启或改写历史台账。

---

## 五、测试、版本号与交付门禁（严禁虚报）

1. **禁止“只改不测”与“虚报通过”**：
   - 任何代码改动完成后，必须真实执行 `pnpm build` 与 `pnpm test:all` 并贴出实际通过计数；未执行的测试必须明确说明“未测项”，严禁凭猜测宣称已通过。
   - 新增逻辑必须配套对应单元测试；涉及坚果云读写的新功能，必须补充冲突副本、噪音文件、离线降级与 NFC 路径测试。
2. **版本号与交接文档纪律（双人防抢号）**：
   - **开发分支（`feat/*`、`fix/*`）内**：正常做小步本地提交，**不要提前创建 `HANDOVER_vX.Y.md`、不要改 `CHANGELOG.md` / `README.md` 版本号**，防止与同事抢同一个版本号。
   - **合并进 `main` 发布时**：先拉取最新 `origin/main` → 顺延下一个递增版本号 `vX.Y` → 新增 `docs/handover/HANDOVER_vX.Y.md` 并同步更新 `docs/handover/README.md`、`CHANGELOG.md`、`README.md` 与 `AGENTS.md` → 打 annotated tag（`git tag -a vX.Y -m "..."`）。
3. **提交、推送与 3090 重启纪律**：
   - 每次改动完成立即本地 `git commit`（格式：`vX.Y feat|fix|refactor|docs|test: 中文描述`），严禁把 `.env`、API Key、案卷、数据库、日志、`node_modules`、`.dsh-runtime` 提交入库。
   - 在 `main` 上完成发布提交后，按 `AGENTS.md` 授权自动执行 `git push origin main --tags`（严禁 `--force`），并核对 `HEAD`、`git status -sb` 与远端 ref；只有推送成功且远端可查时才可表述为「已推送／已同步」。
   - 代码/功能改动构建通过后自动重启本地 3090 服务，并实测 `/api/health` 与首页资源（纯文档/规则改动可不重启）；重启失败必须如实报告，不得把旧进程宣称为已更新。

---

## 六、多 Agent 协作与额度回退铁律（不得卡死等待）

1. **强制接力顺序**：当前 Agent 额度满/不可用时，立即改用 **Codex → Antigravity → Kimi 3.1 Pro** 接力顺序中的下一个可用 Agent 继续：Codex 满/不可用用 Antigravity，Antigravity 满/不可用用 Kimi 3.1 Pro；不得停在原地等待额度重置，也不得隐瞒切换。
2. **保留上下文**：切换前保存/确认工作树、检查点、未提交改动、规格与审查报告路径；新 Agent 继续使用同一工作区或明确隔离 worktree，不得丢弃已有进展。
3. **Codex 单项限制**：同一时刻最多运行 1 个 Codex 子代理，严禁并发多个 Codex；用户 20 美元额度仅按单代理预算控制。
4. **防止再次卡死**：任务必须拆分明确范围与验收门禁，发现 Agent 长时间无进展/无收敛时及时停止、保存检查点并切换下一位；不得反复等待同一不可用 Agent。
5. **结论仍需验证**：任何回退 Agent 的产出都必须经独立复审/测试（`pnpm build`、`pnpm test:all`、隔离验证等）通过后才能合并、提交与推送；最终交付必须如实说明实际使用过的 Agent 与未测边界。
