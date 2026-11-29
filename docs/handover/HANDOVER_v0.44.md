# v0.44 7 项缺陷修复与工作台交互精简

2026-11-29，以 v0.43 为基线。针对实机使用中暴露的失效目录清理、筛选下拉贴边与多律师筛选、状态遗漏、保全框强插、Word 字体折叠、办结强填文字及空置成果栏等 7 项问题一次性修复，同时保留底层全部数据安全约束。

## 一、改动内容与设计决策

1. **首页新增「重新扫描」清理已删除/移走失效案件**：
   - 后端 [caseManager.ts](../../apps/server/src/caseManager.ts) 新增 `reconcileCaseFolders()`，并在 [index.ts](../../apps/server/src/index.ts) 暴露 `POST /api/cases/reconcile`：逐案核对 `rootPath` 是否存在且为目录；对位于 `/Volumes/<卷名>/` 且卷未挂载的外置盘案件予以跳过保护（`unmountedSkipped`），不因拔盘误删案件；仅当所在磁盘在线且目录确已删除或移走时，安全关闭监听并清理 SQLite 失效索引，返回清理数量及最新列表；
   - 首页 [CaseCardGrid.tsx](../../apps/web/src/components/CaseCardGrid.tsx) 右上角新增 **「重新扫描」** 按钮，执行后显示核对统计条并支持一键拉起 `LocalScanModal` 继续扫描新增/移位后的文件夹。
2. **修复下拉箭头 UI 贴边 + 承办人单人拆分与手动输入筛选**：
   - [styles.css](../../apps/web/src/styles.css) 为 `select.field-control` 与 `.select-control` 统一设置 `appearance: none`、右侧 30px 留白与柔和 SVG 下拉图标，彻底消除箭头紧贴边框问题；
   - [CaseCardGrid.tsx](../../apps/web/src/components/CaseCardGrid.tsx) 新增 `splitAttorneys()` 将合办律师（如 `居君、郭宇航`）拆分为独立单人姓名去重，同时将承办人筛选升级为 **可手动输入 + 下拉勾选单人/未指定** 控件，选定或输入任一律师即可查看其独办与合办的全部案件。
3. **新增「准备立案」工作状态**：
   - [types.ts](../../packages/shared/src/types.ts)、[caseSummary.ts](../../apps/server/src/caseSummary.ts)、[caseStatus.ts](../../apps/server/src/caseStatus.ts) 扩展 `CaseWorkStatus` 支持 `'preparing'`（`准备立案`），同步写入 `_案件摘要.md`，且不将资料目录移入 `已归档/`；同步更新首页筛选栏、`CaseCardGrid` 徽标与 `CaseInfoPanel`。
4. **移除待办顶部「登记保全到期」常驻折叠框**：
   - [DeadlinesPanel.tsx](../../apps/web/src/components/DeadlinesPanel.tsx) 彻底删除「登记保全到期」常驻折叠框（不再出现在刑事或不需要的民事案件待办顶部）；后端 `remindBeforeDays`、`propertySummary`、`preservationCourt` 数据结构与已有提醒展示完整保留。
5. **Word 编辑器字体选择固定最左且不折叠**：
   - [SuperDocEditor.tsx](../../apps/web/src/components/SuperDocEditor.tsx) 将 `'font-family'`、`'font-size'` 调整至 `ui.toolbar.items.left` 最左侧首位，并移除 `overflow: 'menu'`，配合 [SuperDocEditor.css](../../apps/web/src/components/SuperDocEditor.css) 允许工具栏自然换行，确保「字体（默认仿宋）」始终位于最左且不会折叠隐藏。
6. **待办「一键办结」免填具体情况**：
   - 后端 [workflowService.ts](../../apps/server/src/workflowService.ts) 移除 `setDeadlineStatus()` 与 `completeDeadlineWithNext()` 中办结必须填写实际结果的强制报错；
   - 前端 [DeadlinesPanel.tsx](../../apps/web/src/components/DeadlinesPanel.tsx) 将 **「办结」** 提升为待办卡片右侧主按钮，一键点击即可零输入直接办结；可选备注、派生下步节点与取消节点收进 **「更多」** 折叠区；[CaseInfoPanel.tsx](../../apps/web/src/components/CaseInfoPanel.tsx) 同步兼容空结果办结显示。
7. **彻底删除「案件成果」一栏**：
   - 删除 [ArtifactsPanel.tsx](../../apps/web/src/components/ArtifactsPanel.tsx)，并在 [App.tsx](../../apps/web/src/App.tsx) 中移除 `<details id="case-artifacts">` 与顶部「成果」定位按钮（仅留待办、办案记录、案件资料）；底部统一指令触发生成证据清单后，仍正常生成 Word 并在右侧预览直接打开。

## 二、修改文件清单

| 范围 | 文件 |
| --- | --- |
| 共享与后端 | `packages/shared/src/types.ts`、`apps/server/src/caseSummary.ts`、`apps/server/src/caseStatus.ts`、`apps/server/src/caseManager.ts`、`apps/server/src/workflowService.ts`、`apps/server/src/index.ts` |
| 前端样式与交互 | `apps/web/src/styles.css`、`apps/web/src/api.ts`、`apps/web/src/App.tsx`、`apps/web/src/components/TodayDashboard.tsx`、`apps/web/src/components/CaseCardGrid.tsx`、`apps/web/src/components/DeadlinesPanel.tsx`、`apps/web/src/components/CaseInfoPanel.tsx`、`apps/web/src/components/SuperDocEditor.tsx`、`apps/web/src/components/SuperDocEditor.css`；删除 `apps/web/src/components/ArtifactsPanel.tsx` |
| 测试与文档 | `apps/server/src/tests/workflow.test.ts`、`apps/server/src/tests/caseFilesAndStatus.test.ts`、`AGENTS.md`、`CHANGELOG.md`、`README.md`、`docs/handover/README.md` 与本文件 |

## 三、实际验证与未测项

- **已实测（最终修改后全部通过）**：
  - `packages/shared`、`packages/legal-mcp`、`apps/server` `tsc -p tsconfig.json` 编译通过；
  - `apps/server` 单元测试 **78 / 78 通过**（含 `reconcileCaseFolders` 清理失效目录+保护未挂载 `/Volumes`、`preparing` 准备立案状态、以及无结果直接 `completeDeadlineWithNext` 办结）；
  - `apps/web` `tsc -b && vite build`（`1787 modules transformed`）与 `docxPreview.test.ts` **3 / 3 通过**（合计 **81 项**），`git diff --check` 无异常。
- **未测项**：
  - SuperDoc 实机窄屏下工具栏真实 DOM 排版与首页重新扫描按钮实机浏览器点击，待重启本地服务后在界面内确认。

## 四、后续设计建议（保全到期功能安置）

- 后续建议把「登记保全到期」改为 **随诉讼材料/裁定书识别触发**（当上传或预览名称/内容含民事裁定书、查封扣押清单时在收件/对话中主动弹出“一键登记 30/15/7/1 天续封提醒”候选卡片）+ **底部统一指令按需调用**（如说“记一下某房产保全 2027-06-30 到期”），做到“刑事和无保全案件完全不可见、有保全时一秒确认落账”，不常驻污染待办页。
