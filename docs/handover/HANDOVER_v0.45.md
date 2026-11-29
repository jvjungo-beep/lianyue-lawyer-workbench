# v0.45 交接文档：修复访达打开（LRU 限流根治 `spawn EBADF`）与免填办结、新增本案 PDF 增量 MinerU 转 MD 及总控开庭/保全排期同步

> **基准版本**：`v0.44`（`1a873f0`）
> **完成时间**：2026-11-29

---

## 一、本轮改动目标与根因定位

本轮集中解决工作台使用中的 4 项关键阻塞与核心需求：

1. **修复点击案卷目录右侧「打开文件夹」报错且未打开 Finder 的根因**：
   - **底层真因**：`apps/server/src/index.ts` 启动时全量遍历 942 个已登记案件并逐个调用 `watchCaseDirectory()`，在 macOS 上每条 `fsevents.watch` 打开约 11–12 个 FD，导致服务端常态持有 **11,088 个打开的 FD**（最高 FD 超过 10000）。在 Node.js v26.12.0 / libuv 下，超过约 10,000 FD 后调用 `child_process.execFile`（包括 `/usr/bin/open` 与 `osascript`）会直接抛出 **`spawn EBADF`**。
   - **修复方案**：
     - 取消启动时全量挂载所有案件目录监听（以及 `ledgerService.ts` 迁移后的全量监听循环），改为仅在进入单案详情 `GET /api/cases/:caseId` 或订阅 `GET /api/cases/:caseId/events` 时按需挂载。
     - 在 `apps/server/src/caseManager.ts` 为 `watchCaseDirectory()` 引入 **LRU 限流上限（`MAX_ACTIVE_CASE_WATCHERS = 24`）**，超出时自动关闭并回收最久未用的监听流，实测 3090 进程打开 FD 从 **11,088** 降至 **494**，彻底消除 `spawn EBADF`。
     - 同时加固 `openFileInLocalApp()`：显式调用 `/usr/bin/open -a Finder <dir>`，失败时依次降级 `/usr/bin/open` 与 `/usr/bin/osascript` Finder `open`/`reveal + activate`，并返回结构化 400 中文错误信息与路径。
2. **修复并重启生效「不填内容直接点击办结被拒绝」**：
   - **根因**：此前本机 `127.0.0.1:3090` 仍驻留较早启动的旧版 `apps/server/dist/index.js` 进程，前端虽已更新但后端仍执行旧版强制结果校验；同时对 `POST /api/deadlines/:deadlineId/complete` 的本地与共享节点空备注透传进行了统一加固，并在 `DeadlinesPanel.tsx` 增加 `completingId` 防连点状态。
   - 构建后已停止旧进程并用最新版本重启本地 3090 服务，空内容一键办结与填写可选备注办结均已生效。
3. **新增本案 PDF → Markdown 增量 MinerU OCR 转换（独立子文件夹 + 增量对比 + OCR 识别日志）**：
   - 严格遵循 `AGENTS.md`：**左栏按钮入口（不侵入右栏纯预览区 `PreviewPane`）+ 复用 `parsePdfWithMineru()`（保留 `mineruQueue` 并发=1 与单页/≤20MiB 分片）**。
   - 所有转换产物写入本案根目录下独立子文件夹 **`OCR_Markdown/`**，保留原相对子目录与确定性文件名（`.pdf` → `.md`），避免重复生成 `_2.md`。
   - 通过 `.ocr-manifest.json` 比对 `sourceRelPath`、SHA-256 与磁盘 `.md` 存在性，仅对「新添加 PDF / 内容变化 PDF / 输出缺失 MD / 上次失败重试」执行增量 OCR，已转换完成的 PDF 自动跳过。
   - 同步维护 **`OCR_Markdown/_OCR识别日志.md`**，记录每次执行模式（初次全量 / 增量 OCR）、时间、新发现数、成功/跳过/失败统计及逐文件批次类型与时间台账；前端可在弹窗内或点击直接在右侧预览 `_OCR识别日志.md`。
4. **解决「未来 30 天」行程为空并支持总控开庭 / 财产保全表格同步**：
   - 排查确认当前生效 SQLite 数据库内仅有 2 条 2026-11-27 逾期节点，而未来开庭与保全期限在 `⭐️业务总控/deadlines.json`、`⭐️总收件箱/待开庭案件一览表.xlsx` 及 `康振系列案件保全期限汇总.xlsx` 中。
   - 扩展 `apps/server/src/businessControlImport.ts`（使用 `fflate` 原生解析 `.xlsx` 与 `.csv`，兼容 `.json`），全程先复制到系统临时目录再只读解析、写入前执行 `VACUUM INTO` 备份数据库至 `<storageRoot>/_同步记录/backups/`、跳过 `已开庭/已结案/说明` 工作表及已撤诉/已结案行。
   - **严守红线（禁止推算法定保全期限）**：保全表格仅读取明示到期日或明确起止区间的右端点日期（默认 [30, 15, 7, 1] 提醒），仅写起算日加「一年/三年」而未明示到期日的行只标记跳过并说明原因，绝不推算。
   - 对同案号多条记录引入正式目录消歧，歧义或未匹配记录绝不盲猜建案，而是标记 `needsCaseSelection` 交由前端 `BusinessControlSyncModal` 下拉指定已有案件。

---

## 二、修改文件清单

| 模块 | 文件 | 改动说明 |
| :--- | :--- | :--- |
| 共享类型 | `packages/shared/src/types.ts` | 新增 `CaseOcrStatusSummary`、`CaseOcrFileEntry`、`CaseOcrRunRecord`、`BusinessControlSourceInfo`、`BusinessControlImportItem`、`BusinessControlSyncResult` |
| 案件与监听管理 | `apps/server/src/caseManager.ts` | `watchCaseDirectory()` 改为 LRU 限流（上限 24，新增 `getActiveWatcherCount`）；`openFileInLocalApp()` 升级 macOS `/usr/bin/open -a Finder` + `osascript` 双重兜底与错误透出 |
| 台账服务 | `apps/server/src/ledgerService.ts` | 移除迁移后全量 `watchCaseDirectory` 循环 |
| 本案增量 OCR | `apps/server/src/caseOcrService.ts` *(新增)* | 实现递归扫描 PDF、SHA-256 增量比对、`OCR_Markdown/` 输出、`parsePdfWithMineru()` 串行调用、`.ocr-manifest.json` 与 `_OCR识别日志.md` 持久化 |
| 总控同步引擎 | `apps/server/src/businessControlImport.ts` | 扩展支持 `.json`/`.xlsx`/`.csv` 只读副本解析、开庭与保全表头自动识别、明示到期日抽取（不推算法定期限）、`VACUUM INTO` 同步前备份、`caseOverrides` 与 `discoverBusinessControlSources()` |
| 服务端路由 | `apps/server/src/index.ts` | 移除启动全量监听循环改为按需挂载；加固 reveal/open-file 错误返回与共享节点空备注办结；新增 OCR 与总控同步接口 |
| 同步脚本 | `scripts/import_business_control.ts` | 更新帮助文案支持 `.json / .xlsx / .csv` |
| 前端 API | `apps/web/src/api.ts` | 新增 `getCaseOcrStatus`、`streamCaseIncrementalOcr`、`listBusinessControlSources`、`previewBusinessControlSync`、`applyBusinessControlSync`；允许 `completeDeadline` 传可选 `result` |
| 单案左侧目录树 | `apps/web/src/components/FolderTree.tsx` | 头部新增 `PDF转MD` 按钮及待增量角标，挂载 `CaseOcrModal` 并支持完成后自动刷新目录树与预览日志 |
| 增量 OCR 弹窗 | `apps/web/src/components/CaseOcrModal.tsx` *(新增)* | 展示本案 PDF 总数/已完成/待增量清单、SSE 实时页码进度与历史 OCR 识别批次日志 |
| 首页与总控同步 | `apps/web/src/components/TodayDashboard.tsx` & `BusinessControlSyncModal.tsx` *(新增)* | 首页及「未来 30 天」空状态新增总控排期同步入口；弹窗支持自动发现候选表、dry-run 预演、多案人工下拉消歧、备份并应用 |
| 单案待办与主壳 | `apps/web/src/components/DeadlinesPanel.tsx`、`apps/web/src/App.tsx` | 办结按钮增加 `completingId` 防重入；访达打开成功/失败 Toast 提示 |
| 自动化测试 | `caseOcrService.test.ts` *(新增)*、`businessControlImport.test.ts`、`caseFilesAndStatus.test.ts`、`dailyFlow.test.ts` | 覆盖增量 OCR 与日志、Excel 开庭/保全解析与不推算法定期限、`VACUUM INTO` 备份、空内容办结、LRU 监听上限与缺失目录报错 |

---

## 三、新增 / 变更接口

- `GET /api/cases/:caseId/ocr/status`：扫描本案 PDF 并返回增量对比状态与历史运行日志（`CaseOcrStatusSummary`）。
- `POST /api/cases/:caseId/ocr/run`：SSE 流式执行增量 PDF → MD（调用 `parsePdfWithMineru()`，实时推送 `status`、`file_start`、`file_progress`、`file_done`、`file_error`、`done`、`error`）。
- `GET /api/sync/business-control/sources`：自动发现本地业务总控 `deadlines.json` 与开庭/保全排期表（`.xlsx` / `.csv`）。
- `POST /api/sync/business-control/preview`：对指定总控文件执行只读副本 dry-run 解析与匹配预览。
- `POST /api/sync/business-control/apply`：先 `VACUUM INTO` 备份数据库，再写入唯一匹配/人工指定案件的待办节点并刷新台账。

---

## 四、已实测项与未测项

### 已实测项
1. **全仓类型检查与构建（均通过）**：
   - `packages/shared`、`packages/legal-mcp`、`apps/server` `tsc -p tsconfig.json` 0 错误。
   - `apps/web` `tsc -b` + `vite build` 生产包构建通过。
   - `git diff --check` 无格式错误。
2. **自动化测试全通过（81 + 3 = 84 项）**：
   - 服务端 `./node_modules/.bin/tsx --test src/tests/*.test.ts`：**81 / 81 通过，0 失败**（含新增 `caseOcrService.test.ts`、`businessControlImport.test.ts` `.xlsx` 开庭与保全测试用例、`caseFilesAndStatus.test.ts` LRU 上限与缺失目录测试、`dailyFlow.test.ts` 空备注办结测试）。
   - Web `./node_modules/.bin/tsx --test src/docxPreview.test.ts`：**3 / 3 通过，0 失败**。
3. **本机 3090 正式服务实测**：
   - 停止旧服务后重启最新 `apps/server/dist/index.js`，进程 FD 从 **11,088** 降至 **494**。
   - `POST /api/cases/case_739da987/reveal` 实测返回 **`HTTP/1.1 200 OK`** 与 `{"ok":true,"path":"/Users/jujun/Nutstore Files/人保常法项目/24马骞驰（2024）"}`。
   - `GET /api/sync/business-control/sources` 自动发现 4 个本地排期源（`待开庭案件一览表.xlsx`、`deadlines.json`、`待开庭案件一览表_20261020.xlsx`、`康振系列案件保全期限汇总.xlsx`）。
   - `POST /api/sync/business-control/preview` 实测分别验证了 `deadlines.json`（2 条无歧义匹配 + 1 条多案号待人工指定）、`待开庭案件一览表.xlsx`（6 条开庭完整识别，已过 11-27 默认跳过）、`康振系列案件保全期限汇总.xlsx`（明确区间仅取结束日期、无到期日不推算并跳过、已撤诉/调解结案跳过）。
   - 对 `⭐️业务总控/deadlines.json` 执行了带 `VACUUM INTO` 备份的 apply（仅导入 2 条无歧义记录：`2026-11-30` 与 `2026-12-08`），`GET /api/dashboard` 实测「未来 30 天」已显示该 2 条开庭行程。
   - `GET /api/cases/case_739da987/ocr/status` 实测扫描本案 32 份 PDF 并返回完整增量清单（未触发远程计费识别）。

### 未测项
- 未在真机案件上实际发起远程 Pro 4000 MinerU API 的全量 32 份 PDF 转换任务（增量扫描、队列调用入口、状态记录与日志生成均已通过 mock MinerU 测试及真实状态扫描验证，避免测试期间无谓消耗用户 MinerU 额度与排队耗时）。
- `待开庭案件一览表.xlsx` 中未自动匹配的 3 条（`鹏新瑞`、`（2026）粤19民初168号` 存在多目录、`浩宝 vs 合肥联创`）保留给用户在工作台「同步总控排期」弹窗中通过下拉人工指定目标案件，本轮未替用户代选写入。

---

## 五、遗留问题与下一步建议

1. 建议打开工作台首页后点开 **「同步总控排期」**，选择 `待开庭案件一览表.xlsx` 并为未自动匹配的 3 场 12 月开庭指定对应已有案件，即可把 12 月全部 5 场开庭完整纳入「未来 30 天」。
2. 若后续需要支持旧版 `.xls`（BIFF8 二进制）或加密表，建议在总控侧另存为 `.xlsx` 或 `.csv` 后再行导入，避免引入复杂二进制解析库。
