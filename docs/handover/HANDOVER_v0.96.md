# v0.96 自动识别坚果云同步目录与一键扫描

验收日期为 2026-12-02，基线为 v0.95。用户的两台 Mac 都连接同一坚果云，案件分散在多个同步文件夹中；此前只能手工逐个添加监控目录，容易遗漏。用户要求把"坚果云同步范围"直接识别成规则，实现一键同步所有案件；不使用坚果云的律师，其案卷通常在本机某个总文件夹下，也要能覆盖。

## 一、研究结论

坚果云 macOS 客户端把每个同步文件夹的本地路径写在：

```text
~/.nutstore/db/nutstore.db
```

其中每个 `sndconfig<hex>` 表都有一行 `key='sandbox_name'`，值是 JSON：

```json
{ "id": 25852087, "absPath": "/Volumes/external 4t/Nutstore Files/程王居合作案件", "magic": ... }
```

本机实测：

- 共读取到 **23 个坚果云同步文件夹**，分布在外置盘 `/Volumes/external 4t/Nutstore Files`、`/Volumes/external 4t/Nuts` 和用户目录 `~/Nutstore Files`。
- 加上本机案卷根目录 `/Volumes/external 4t/自研harness`，共 **24 个可用扫描根**。
- 数据库可用 Node `node:sqlite` 以 `readOnly: true` 打开，不修改坚果云数据；不读取账号、token 等敏感字段。

因此不再需要按目录名猜。识别规则以坚果云本机数据库为准，数据库缺失或损坏时回退到常见目录（用户目录下的 `Nutstore Files`、各外置卷下的 `Nutstore Files` / `Nuts`）。

## 二、实现

### 1. 自动发现服务

新增 `apps/server/src/nutstoreRoots.ts`：

- `discoverNutstoreSyncRoots({ dbPath?, storageRoot?, forceRefresh? })`
- 只读打开 `~/.nutstore/db/nutstore.db`，遍历 `sndconfig%` 表，解析 `sandbox_name.absPath`。
- 去重、校验目录是否存在，返回 `NutstoreSyncRoot { path, name, kind: 'nutstore'|'storage', available }`。
- 默认把本机 `caseStorageRoot` 作为 `kind: 'storage'` 加入，覆盖不用坚果云的律师。
- 数据库缺失/不可读/无记录时回退常见目录，并返回 warnings。
- 10 秒缓存；支持 `NUTSTORE_DB_PATH` 覆盖，便于隔离测试。
- 不返回账号、token、`magic` 等敏感字段。

### 2. API

- `GET /api/scan/nutstore-roots` → `NutstoreRootDiscovery`
  - 返回来源（`nutstore-db` / `fallback`）、数据库路径、所有根目录及可用状态、告警。
- `POST /api/scan/nutstore-roots/apply`
  - 自动识别并把所有可用根目录合并到增量扫描配置 `IncrementalScanConfig.roots`；
  - 返回更新后的扫描状态、新增数量、完整发现结果。

### 3. 重建索引自动使用

`POST /api/cases/metadata/rebuild` 在未显式传 `roots` 时：

```text
显式 roots
→ 已配置的监控根
→ 自动识别的坚果云同步根 + 本机案卷根
```

因此 v0.94 的“从案卷重建本机索引”在另一台电脑上无需先手工添加二十多个目录，直接一键读取全部坚果云同步范围内的 `_案件元数据.json`。目录发现上限从 5000 提高到 20000，避免大账号下截断。

### 4. 扫描页入口

`LocalScanModal` 新增：

- **识别坚果云目录**：调用 apply，自动把 23 个同步根加入监控配置，并显示识别数量；可继续勾选“自动检查”或“立即检查”。
- **一键扫描坚果云**：识别根目录后，只针对这些目录启动 AI 扫描（不遍历全盘），扫描前二次确认模型调用和耗时；结果仍由律师勾选登记，不自动建案。
- 扫描根仍逐项展示，可手工移除；`caseStorageRoot` 作为非坚果云兜底一并加入。

### 5. 跨机同步卡片

- 重建说明改为“自动识别坚果云全部同步目录（无需逐个添加）”。
- 结果行显示本次使用的根目录数量；没有可用根时提示检查坚果云登录或手工配置。

### 6. 导出缺失目录可见

`PortableMetadataExportResult` 新增 `missing` 数组。导出 dry-run/执行时，本机不存在或未挂载的案卷目录会逐条返回（前 5 条在设置页展示，其余显示总数），方便定位是“未下载/已移动/未挂载”而不是静默跳过。

## 三、修改文件

| 模块 | 文件 | 内容 |
| --- | --- | --- |
| 坚果云发现 | `apps/server/src/nutstoreRoots.ts`（新增） | 只读解析 `nutstore.db`、缓存、回退、storageRoot |
| API | `apps/server/src/index.ts` | GET roots、POST apply；重建自动合并发现根 |
| 导出/重建 | `apps/server/src/portableIndexService.ts` | 导出结果新增 missing；重建目录上限 20000 |
| 扫描界面 | `apps/web/src/components/LocalScanModal.tsx` | 识别坚果云目录、一键扫描坚果云、只扫指定根 |
| 跨机卡片 | `apps/web/src/components/CrossMachineSyncCard.tsx` | 重建说明、根目录数量、缺失目录列表 |
| API 客户端 | `apps/web/src/api.ts` | `getNutstoreRoots`、`applyNutstoreRoots` |
| 类型 | `packages/shared/src/types.ts` | `NutstoreSyncRoot`、`NutstoreRootDiscovery`、`ApplyNutstoreRootsResult` |
| 测试 | `apps/server/src/tests/nutstoreRoots.test.ts`（新增） | 临时坚果云数据库、去重、不可用标记、数据库缺失回退 |
| 测试 | `apps/server/src/tests/crossMachineCaseIdentity.test.ts` | 导出 missing 报告 |

## 四、接口变化

- `GET /api/scan/nutstore-roots`（新增）
- `POST /api/scan/nutstore-roots/apply`（新增）
- `POST /api/cases/metadata/rebuild`：未传 `roots` 时自动使用已配置 + 自动发现的根目录；响应 `roots` 字段列出实际使用范围。
- `POST /api/cases/metadata/export`：响应新增 `missing: CaseMetadataIssue[]`。
- 不新增数据库表、不修改坚果云数据库、不写案卷文件。

## 五、已实测项

- 服务端：**419 项通过、0 失败**（含新增坚果云发现测试）。
- Web：**77 项通过、0 失败**。
- 法律 MCP：**3 项通过、0 失败**。
- 四包构建通过。
- 真实本机识别：`source=nutstore-db`，23 个坚果云同步根 + 1 个本机案卷根，共 24 个可用，0 告警。
- `POST /api/scan/nutstore-roots/apply` 已实际写入增量扫描配置（`enabled=false`，仅保留根目录）。
- 真实 503 案卷导出 dry-run：408 可写、95 个目录当前不可访问；`missing` 逐条返回，首条为 `Nuts/居君&蔡晓瑜&张瑜/【已结案】街电项目`。
- 重建 dry-run：503 个已登记案件 + 24 个根目录，1.1 秒完成，无 20000 目录截断错误；因尚未正式导出，`metadataFiles=0`。
- 单端口 3090 已重新构建并重启，健康检查通过，首页引用新构建 `assets/index-CQIHGJ6I.js`。

## 六、未测项与遗留问题

1. **真实两台 Mac 的坚果云同步仍未实机验收**：需要主力电脑导出、坚果云同步、另一台一键重建。
2. **95 个目录当前不可访问**：全部集中在 `Nuts/居君&蔡晓瑜&张瑜/...`，同步根本身存在，可能是坚果云选择性同步未下载、目录已移动或未同步完成；需要用户在坚果云客户端确认后重新导出。导出设置页现在会逐条列出。
3. **一键扫描坚果云的 AI 成本/耗时未实机跑**：代码只针对识别出的根目录，不遍历全盘，但 23 个根仍可能产生较多模型调用；已加二次确认和停止按钮。
4. **坚果云数据库是客户端内部结构**：版本升级可能改变表名或 JSON 字段；服务已做只读、字段校验、回退和告警，但不能保证未来所有版本兼容。
5. **Windows / Linux 未验证**：当前只针对 macOS 坚果云客户端路径；`NUTSTORE_DB_PATH` 可手工覆盖。
6. **非坚果云且不在本机案卷根下的散落目录**：仍需手工添加监控根或使用全盘扫描；本轮覆盖“坚果云 + 本机案卷根”两类主要场景。
7. **v0.94 的已知边界不变**：不同步 SQLite、索引、扫描状态、文档/OCR/待办；移出平台仍只在本机生效。

## 七、使用方式

1. 打开“导入已有卷宗 / 新增案件检查”窗口。
2. 点 **识别坚果云目录**：自动读取全部同步根并加入监控配置；需要自动检查时勾选“自动检查指定目录”，再点“立即检查”。
3. 或者直接点 **一键扫描坚果云**：只扫描识别出的同步根，AI 结果仍需人工勾选登记。
4. 跨机同步：主力电脑导出元数据后，另一台电脑在“设置 → 本机环境 → 跨机同步 → 重建”即可；服务器会自动识别全部坚果云根目录，无需逐个添加。

## 八、后续建议

- 先处理 95 个缺失目录：在坚果云客户端检查是否选择性同步、是否已删除或改名；处理后再执行正式导出。
- 若需要精确到“某个同步根下的相对路径”，下一轮可把坚果云 `sandboxId + 相对路径` 写入 `_案件元数据.json`，换机时直接映射，无需目录遍历。
- 可增加“识别结果预览”面板，显示每个同步根的可用状态和最近同步时间；当前在发现结果和扫描根 chips 中已可查看。
