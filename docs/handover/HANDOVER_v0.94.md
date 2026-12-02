# v0.94 案卷元数据跨机同步与本地索引重建

验收日期为 2026-12-02，基线为 v0.93。用户的两台 Mac 连接同一个坚果云，案卷内容相同但本地挂载路径不同（当前机器在 `/Volumes/external 4t/Nutstore Files/...`、`/Volumes/external 4t/Nuts/...`，另一台可能在 `~/Nutstore Files/...`）。两台电脑对同一案卷扫描出的 caseId、状态和标记不一致，用户要求"通过坚果云保持同一份案件索引，同时兼容不同本地路径"。

## 一、问题根因

1. **caseId 是登记动作的随机产物**：`createNewCase` 和 `registerExistingCaseFolder` 都生成新的 `case_<uuid8>`，登记时完全不读取案卷内已有身份。
2. **案卷内 `case_profile.json` 写了但基本不回读**：生产代码只读取 `workStatus` / `workStatusManuallySet`；`caseId`、案号、分类、承办人、排除等仍以本机 SQLite 为准。
3. **排除标记没有识别逻辑**：`_并非案件项目.md` 只有写入，扫描器和 `db.parseExcluded` 都不读；跨机排除完全依赖本机 `case_dismissals` 表。
4. **扫描状态全部绑定绝对路径**：候选 id、快照、忽略项、已初始化根都以绝对路径为键；换挂载点后全部失效。
5. **SQLite 不能随坚果云同步**：数据库是 WAL 模式，同步 `.db/-wal/-shm` 会时间点不一致、锁冲突甚至坏库；`cases.root_path` 和 `case-index.json` 又都是绝对路径。

## 二、最终方案

**原则：案卷文件夹是跨机事实源；每台电脑本地重建索引；不同步 SQLite、`case-index.json`、扫描状态和密钥。**

```text
坚果云（同步）
├─ 案卷A/
│   └─ _案件元数据.json        ← caseId、名称、案号、状态、分类、承办人、排除
├─ 案卷B/
└─ （不放入）数据库 / 索引 / 扫描状态

电脑A 本地                         电脑B 本地
CASE_STORAGE_ROOT_A（本地）        CASE_STORAGE_ROOT_B（本地）
├─ .litigation-harness.db          ├─ .litigation-harness.db
├─ case-index.json（本机生成）     ├─ case-index.json（本机生成）
└─ 扫描根：/Volumes/.../Nutstore   └─ 扫描根：/Users/.../Nutstore
```

### 1. 可移植元数据文件

新增 `apps/server/src/casePortableMetadata.ts`：

- 文件固定为案卷根目录的 `_案件元数据.json`，内容为完整 `CaseProfile` + `metadataVersion: 1`。
- 写入前清除 `workingRootPath`，文件内不含任何绝对路径、密钥或机器信息。
- 随机临时文件 + `fsync` + `rename` 原子写；根目录不存在时拒绝写入，绝不 `mkdirSync` 创建幽灵目录；符号链接直接拒绝。
- 读取顺序：根目录 `_案件元数据.json` → 旧 `01_基础信息与代理手续/case_profile.json` → SQLite。损坏、超大、软链或非对象 JSON 一律安全回退。
- 旧 `case_profile.json` 仅在原本存在时同步写，避免给约 502 个扫描登记的案卷新建 `01_...` 目录。

### 2. 可移植身份绑定

`db.ts` 新增表：

```sql
CREATE TABLE IF NOT EXISTS case_identity_bindings (
  local_case_id TEXT PRIMARY KEY REFERENCES cases(id) ON DELETE CASCADE,
  portable_id TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
```

新增 `apps/server/src/caseIdentity.ts`：`getPortableId`、`findCaseByPortableId`、`bindCaseIdentity`、`ensureCaseIdentityBinding`、`listCaseIdentityBindings`。本机 caseId 不重写；同一案卷换路径时按 portableId 认回，避免文档、待办、日志、会话外键断裂。冲突一律 409 失败关闭，不静默合并。

### 3. 磁盘优先读取

`caseSummary.ts` 新增 `resolveStoredCaseProfile(profile, rootPath)`，合并：

- 状态：`workStatus` / `workStatusManuallySet`
- 资料：`caseName` / `caseNumber` / `court` / `causeOfAction` / `stage` / `ourPosition` / 当事人
- 标记：`businessCategory` / `attorney` / `excluded` / `excludedAt` / `closedDate`
- 旧 `archived` 仍只读恢复为 `pending_archive`

`db.listCases` 和 `getCaseRow` 统一使用该结果；本机 `caseId` 保持不变。旧 `_并非案件项目.md` 在元数据缺失时也作为排除兜底。

### 4. 登记 / 建案 / 更新

- `registerExistingCaseFolder`：先读元数据取 portableId，按绑定/同路径/新登记三段处理；新案优先采用案卷身份，首次登记写 `_案件元数据.json`；换路径时 `updateCaseRootPath` 并重建 watcher。
- `createNewCase`：继续写旧 `case_profile.json`，同时写可移植元数据并建立绑定。
- `updateCaseProfile`：改为"读磁盘元数据 → 合并 patch → 保留本机没有的磁盘字段 → 原子写回"，不再用本机旧 SQLite 整体覆盖；本机 caseId 不变。
- `updateCaseWorkStatus(pending_archive)`：保持 v0.89 语义，只写案卷 JSON，不写 SQLite/摘要/台账；只 patch 状态字段，保留其他机器写入的资料。
- `setCaseExcluded`：元数据 `excluded` 随案卷同步，`_并非案件项目.md` 保留。
- `caseProfileExtractor` 和文件树/检索忽略 `_案件元数据.json`，避免被当成材料或喂给模型。

### 5. 导出与重建

新增 `apps/server/src/portableIndexService.ts`：

- `exportPortableMetadata({ dryRun, caseIds? })`：把本机案件资料写到各案卷根目录；已有更新文件（`updatedAt` 更新）跳过，不覆盖另一台电脑的新数据；dryRun 只读、不写文件、不写绑定表。
- `rebuildPortableMetadata({ dryRun, roots? })`：先遍历已登记案件读当前路径元数据并绑定/合并；再在给定根目录内有界发现 `_案件元数据.json`，登记缺失案件或重定位已绑定案件。跳过隐藏目录、软链、`node_modules`；同一 portableId 出现在两个目录时报告冲突，不自动二选一。dryRun 不写数据库。

### 6. 核对同步安全化

`reconcileCaseFolders` 对已有可移植绑定的案件，路径暂时不可用时不再删除登记，而是返回 `preservedWithoutPath`；未绑定案件保持原有清理逻辑。避免另一台电脑第一次"核对同步"就清空对方登记。

## 三、接口与数据结构

- `POST /api/cases/metadata/export`：`{ dryRun?: boolean, caseIds?: string[] }` → `PortableMetadataExportResult`
- `POST /api/cases/metadata/rebuild`：`{ dryRun?: boolean, roots?: string[] }` → `PortableMetadataRebuildResult`；未传 roots 时使用增量扫描已配置的监控根目录。
- `GET /api/cases` / `GET /api/cases/:caseId` 返回的 `workStatus`、`businessCategory`、`attorney`、`excluded` 等改为磁盘优先。
- `POST /api/cases/reconcile` 新增 `preservedWithoutPath` 数组。
- `packages/shared/src/types.ts` 新增 `CaseMetadataIssue`、`PortableMetadataExportResult`、`PortableMetadataRebuildResult`；无数据库列删除或 caseId 重写。

## 四、修改文件

| 模块 | 文件 | 内容 |
| --- | --- | --- |
| 可移植元数据 | `apps/server/src/casePortableMetadata.ts`（新增） | 读写、原子写、合并、marker 识别、绝对路径清洗 |
| 身份绑定 | `apps/server/src/caseIdentity.ts`（新增）、`apps/server/src/db.ts` | `case_identity_bindings` 表与冲突失败关闭 |
| 导出/重建 | `apps/server/src/portableIndexService.ts`（新增） | 批量导出、dryRun、目录发现、重定位、冲突报告 |
| 登记与读取 | `apps/server/src/caseManager.ts`、`caseSummary.ts`、`db.ts` | 元数据优先、身份复用、watcher 重挂、核对保留 |
| 状态与排除 | `apps/server/src/caseStatus.ts`、`caseExclusion.ts`、`caseDismissalService.ts` | 只 patch 状态、恢复排除时复用旧 caseId |
| 材料忽略 | `apps/server/src/caseProfileExtractor.ts` | 不把元数据 JSON 当材料 |
| API | `apps/server/src/index.ts` | 两个新端点；重建后刷新台账 |
| 前端 | `apps/web/src/api.ts`、`SettingsModal.tsx`、`CrossMachineSyncCard.tsx`（新增）、`App.tsx` | 设置页跨机同步入口、dryRun/执行、核对保留提示 |
| 类型 | `packages/shared/src/types.ts` | 导出/重建结果类型 |
| 测试 | `tests/portableCaseMetadata.test.ts`、`crossMachineCaseIdentity.test.ts`（新增） | 原子写、坏文件回退、跨机路径、dryRun、冲突 |
| 测试 | `bulkCaseStatus.test.ts`、`caseFilesAndStatus.test.ts`、`localCaseScanner.test.ts` | 适配新增元数据文件与核对保留行为 |

## 五、已实测项

- 服务端：**416 项通过、0 失败**（含本轮新增 10 项跨机/元数据测试）。
- Web：**77 项通过、0 失败**。
- 法律 MCP：**3 项通过、0 失败**。
- 四包构建通过（shared / legal-mcp / server / web），仅既有大 chunk 提示。
- 真实 503 案卷只读 dry-run：
  - 导出检查：503 个，预计写入 408 个，目录缺失 95 个，冲突 0；
  - 重建检查：503 个，已绑定 1 个，其余因尚未导出而跳过；
  - 检查后确认：坚果云案卷目录下 `_案件元数据.json` 数量为 0，数据库绑定表为 0，dryRun 未落盘。
- 单端口 3090 已重新构建并重启，健康检查通过，首页引用新构建 `assets/index-BrVIN3Nc.js`。
- 未对真实 503 个案卷执行导出应用；该动作保留给用户在设置页确认后执行。

## 六、未测项与遗留问题

1. **真实两台 Mac 的坚果云同步未实机验收**：需要用户在主力电脑导出、等坚果云同步、另一台配置监控根并重建。
2. **真实 503 案卷导出应用未执行**：dry-run 已确认数量和路径，应用会新增/更新 408 个 `_案件元数据.json`（另 95 个目录当前不可访问）。
3. **未登记目录的 AI 扫描分类仍可能两台不同**：本轮只保证已登记案件的元数据/身份一致；后续可把 AI 分类结果持久化到案卷元数据。
4. **两台电脑同时编辑同一案卷同一字段**：文件级最后写入者胜出，坚果云可能产生冲突副本；本轮做读-合并-原子写，不做字段级三方合并。
5. **"移出平台"仍只在本机生效**：`dismissCase` 保持不写案卷标记的既有约束；跨机排除请使用"并非案件项目"（`_并非案件项目.md`）。
6. **documents / document_pages / OCR 结果 / chat_messages / deadlines / task_runs 仍是各机本地数据**，不在本轮同步范围。
7. **`CASE_STORAGE_ROOT` 必须保持本机目录**：不要指向坚果云同步目录，否则 SQLite/WAL/settings/扫描状态仍会被同步；设置页已提示，但没有自动迁移。
8. **Python 生成器**：107/108 通过；唯一失败仍是既有 `python3 -I` 隔离模式读不到用户 site-packages 的 `docx`，属本机环境缺口，与本轮无关。

## 七、使用流程

1. 两台电脑都升级到 v0.94；`CASE_STORAGE_ROOT` 保持本机目录。
2. 主力电脑：设置 → 本机环境 → 跨机同步 → 检查导出 → 导出元数据。
3. 等坚果云同步完成。
4. 另一台电脑：在"新增检查"配置相同的坚果云监控根 → 跨机同步 → 检查重建 → 重建本机索引。
5. 之后任一台修改状态/分类/承办人/排除，元数据文件随坚果云走；另一台刷新或再次重建即可看到。

## 八、后续建议

- 先在主力电脑用 dry-run 核对 408/95 的分布，确认 95 个缺失目录是否为本机未挂载的坚果云根目录；必要时补挂载后再导出。
- 第二台电脑首次重建前先备份本机数据库；重建只读元数据、不移动案卷，但仍建议在非办案高峰执行。
- 若需要跨机同步"移出平台"，下一轮再设计可携带的移出标记，并同步更新 AGENTS.md 的"移出平台不写案卷文件"约束。
- 若 AI 扫描分类差异影响实际使用，下一轮把分类结果和置信度写入 `_案件元数据.json`，让另一台优先复用。
