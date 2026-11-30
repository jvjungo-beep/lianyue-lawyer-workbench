# v0.49 交接文档：待办可编辑删除、重复导入去重、增量案件检查与目录时间排序

> **基准版本**：`v0.48`（`767e20e`）
>
> **完成时间**：2026-11-30
>
> **验收记录**：初版实现通过全仓构建、服务端 96 项、Web 7 项及两轮隔离浏览器验收。整理提交时，后续待办编辑、删除与重复导入修复随同此版的待办功能入库。

---

## 一、改动背景与思路

用户发现重复导入两次业务总控表格后出现同日开庭冲突提示，且现有待办不能修改或删除，无法自行消除误导入。另有三个添加案件体验问题：退出“导入已有卷宗”再进入时旧候选仍在；缺少对指定目录的自动增量案件发现；文件夹待选列表按名称排序，最新添加目录不易找到。

本轮采用以下原则：

1. **总控源表仍严格只读**：删除和编辑只作用于工作台本地；同步不得把已删事项重新加入，也不得覆盖律师人工修改。
2. **按真实业务事件去重**：同案、同事项类型、同日期、同时间的开庭视为同一事件，即使来自两个表格、operationId 或地点写法不同，也不重复建立节点；不同日期／时间／案件仍保留，继续提示真实冲突。
3. **删除是软删除**：保留 operationId／别名作为导入墓碑，避免下次同步复活；重复副本一并隐藏。
4. **普通添加窗口不保留临时状态**：每次打开都从空白开始；后台发现的新增候选是独立的持久状态，只有点击首页“发现 N 个新增案件”才展示。
5. **增量扫描默认关闭、显式开启**：保存指定目录及检查间隔，首次建立基线，之后只把新增／变化的未登记目录交给扫描器；候选必须人工勾选登记，不自动建案，不移动案卷目录。
6. **目录排序以时间优先**：服务端返回 `addedAt` 和 `timeSource`，最新创建／添加目录在前，中文名作为稳定兜底。

## 二、主要改动

### 1. 待办编辑、删除与同步幂等
- `workflowService.ts` 新增 `editDeadline`、`deleteDeadline`、`findImportedDeadline`、`linkDeadlineImport`、`deduplicateDeadlines`。
- 编辑支持标题、类型、日期、时间、地点、负责人、备注、提醒天数、保全字段；用 `expectedUpdatedAt` 做乐观版本校验，拒绝未知字段、无效日期和过期版本。
- 删除采用 `deleted_at` 软删除，并标记 `locally_edited`；同案同类型同日期同时间的重复副本一并隐藏。
- 新建节点和 Dashboard 按规范化事件键去重；`locallyEdited`／`sourceKind` 用于界面提示和同步保护。
- `businessControlImport.ts`：跨表格来源按同案同类型日期时间合并到原节点并登记别名；已人工修改或删除的节点在再次同步时列为 existing，不改写、不复活。
- `sharedLedger.ts`：绑定总控的案件采用本地覆盖／隐藏，编辑删除不回写 `8788` 总控；总控源表始终只读。
- 新增 `DeadlineEditorModal.tsx`，`DeadlinesPanel.tsx` 每条待办增加修改入口，编辑后展示“同步时保留此修改”，删除要求二次点击确认。

### 2. 添加案件候选清空与增量发现
- `App.tsx` 仅在打开时挂载 `LocalScanModal`；关闭即卸载，所有手动扫描候选、筛选、关键字和勾选状态消失。
- `LocalScanModal.tsx` 增加 `initialMode: 'manual' | 'incremental'`、会话代际防护、自动检查设置、监控目录选择、立即检查、忽略候选和候选轮询。
- 普通“添加案件 → 导入已有卷宗”不读取持久增量候选；首页状态轮询只读取轻量元数据，新增候选通过独立按钮进入。
- 新增 `incrementalCaseScanner.ts`：持久配置／目录指纹基线／候选状态保存在当前存储根的 `.incremental-case-scan.json`；串行定时检查、即时检查、取消、忽略、登记后移除候选；运行时启动、关闭和台账迁移前停止／迁移后重启。
- `localCaseScanner.ts` 新增 `seedPaths`，增量检查只把变化的目录本身送交分类器，避免重扫所有兄弟目录；仍遵守云端模型许可、深度与目录数上限。
- `/api/scan/register` 登记成功后清除相应增量候选；全过程不自动建案、不更改目录物理位置。

### 3. 文件夹排序与目录时间
- `folderPicker.ts` 返回 `FolderPickerEntry`，按 `addedAt` 倒序、名称兜底；macOS 当前以 `birthtime` 为目录创建时间并明确 `timeSource: 'birthtime'`，无时间时标记 `unknown`，不把外置盘元数据查询引入接口。
- `FolderPickerDialog.tsx` 显示时间来源和日期，并更新“最新添加／创建的文件夹排在前面”提示。

## 三、文件清单

| 模块 | 文件 |
| :--- | :--- |
| 共享类型 | `packages/shared/src/types.ts` |
| 服务端状态 | `db.ts`、`workflowService.ts`、`businessControlImport.ts`、`sharedLedger.ts` |
| 增量扫描 | `incrementalCaseScanner.ts`（新增）、`localCaseScanner.ts`、`index.ts` |
| 目录选择 | `folderPicker.ts`、`FolderPickerDialog.tsx` |
| 前端 | `App.tsx`、`api.ts`、`LocalScanModal.tsx`、`DeadlinesPanel.tsx`、`TodayDashboard.tsx`、`DeadlineEditorModal.tsx`（新增） |
| 测试／验收 | `workflow.test.ts`、`businessControlImport.test.ts`、`dailyFlow.test.ts`、`incrementalCaseScanner.test.ts`（新增）、`test-v049-workflows.mts`（新增） |
| 交接文档 | `HANDOVER_v0.49.md`、`docs/handover/README.md`、`CHANGELOG.md`、`README.md`、`AGENTS.md` |

## 四、接口与数据结构变更

- `PATCH /api/deadlines/:deadlineId/details`：按 `expectedUpdatedAt` 修改本地或共享待办的本地视图。
- `DELETE /api/deadlines/:deadlineId`：按 `expectedUpdatedAt` 软删除／本地隐藏，保留导入墓碑。
- `GET /api/scan/incremental/status`：返回配置、运行状态、待确认候选数、时间点和错误。
- `PATCH /api/scan/incremental/config`：更新开关、监控目录、间隔、深度和每轮目录上限。
- `POST /api/scan/incremental/check`：触发一次串行检查，立即返回状态。
- `GET /api/scan/incremental/candidates`：列出过滤已登记／不存在后的新增候选。
- `POST /api/scan/incremental/ignore`：忽略勾选候选，目录再次变化才重新提醒。
- `POST /api/scan/folders` 的 `folders[]` 扩展 `addedAt`、`timeSource` 并按时间倒序。
- SQLite 新增 `deadlines.deleted_at`、`locally_edited`、`source_snapshot_json`，以及 `deadline_import_aliases`、`deadline_local_overrides`；均通过现有 `getDb()` 自动迁移。

## 五、验证记录

- 全仓 `npx pnpm build`：通过；服务端 TypeScript、Web TypeScript + Vite 构建通过。
- 服务端全量：**96 / 96 通过**（新增待办编辑删除、重复表格同步、增量扫描基线／候选／忽略、目录时间排序测试）。
- Web 全量：**7 / 7 通过**。
- 隔离浏览器 `test-v049-workflows.mts` 连续两轮通过：关闭重开候选清空、首页增量入口与候选展示、待办界面编辑保存与二次确认删除、最新目录排第一；共两批各 8 张截图。
- 隔离服务使用临时 `CASE_STORAGE_ROOT`、`KINGLEX_DATA_ROOT`、随机端口和临时 Chrome Profile；未访问真实案卷或业务总控源表，未调用真实云端模型。
- `git diff --check`：通过。

## 六、未测项与边界

1. 真机 Qwen／当前生产模型驱动的自动增量检查未跑真实云端推理；自动检查使用与手动扫描相同的模型客户端，测试用确定性分类器覆盖目录变化、基线、候选与忽略链路。
2. `birthtime` 在部分文件系统代表创建或复制时间，不等同于 Finder「添加日期」；同毫秒创建的目录按中文名稳定兜底。未接入 `mdls` 批量查询，避免选择目录时卡顿。
3. 首次启用增量检查会把现有目录作为基线，不会把全部历史目录当成新增候选；新监控根也先建立基线。若要求首次即列出历史未登记案件，需使用现有手动 AI 扫描。
4. 共享总控待办编辑／删除只写工作台本地覆盖，不回写 `8788`；如要在总控本体修改仍须去总控办理。
5. 本版初次验收在隔离环境完成。自动增量检查默认关闭，须明确启用。正式服务切换记录见 v0.50 交接。

## 七、下一步建议

1. 先在隔离目录验证真实模型的增量检查，再在正式工作台启用监控。
2. 后续可增加已删除待办的显式恢复入口，以及按 Finder 添加日期排序的可选优化。
