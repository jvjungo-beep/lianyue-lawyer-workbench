# v0.43 第一阶段减法瘦身、目录器新建文件夹与真实子目录归档

2026-11-29，以 v0.42 为基线。本轮围绕“删除历史补丁入口、消除多入口打架、让目录器与收件归档贴合真实案卷结构”完成第一阶段改造；“新收案件对齐金助理立案口径并自动预填、拖入文件夹免手填建案”留待第二阶段推进。

## 一、删除与合并清单（减法瘦身）

1. **移除「记一条待回复事项」与无日期节点特例**：
   - 删除 `DeadlinesPanel.tsx` 中的 `▸ 记一条待回复事项` 折叠表单与 `CaseInfoPanel.tsx` 的「正在等待」行；
   - `workflowService.ts` 中的 `validateDeadlineInput` 移除 `eventType === '等待回复' && eventDate === ''` 特例，强制要求 `YYYY-MM-DD` 明确日期；`getDashboardData()` 不再把无日期事项混入首页「遗留未处理」红点（`TodayDashboard.tsx` 仅展示真实逾期项）。
2. **消除顶栏与单案多处重复编辑**：
   - 删除 `TopBar.tsx` 的「案件画像」按钮及编辑弹窗，全站仅保留单案「案件资料」+「案件真实名称」两个清晰编辑面，并把原弹窗独有的「我方诉讼地位」与「办案备注」合并进 `CaseInfoPanel.tsx`。
3. **单案 3 个自然语言输入框合并为底部唯一入口**：
   - 删除 `DeadlinesPanel.tsx` 上部的「需要记什么？」大文本框与旧 `▸ 关联已有案件总控台账` 折叠条（保留后端 `/api/cases/:caseId/bind-ledger` 契约与 `▸ 登记保全到期` 裁定书人工登记）；
   - `ChatWorkspace.tsx` 在同页嵌入模式下开启 `hideComposer` 隐藏自有底部发信框；
   - `CaseCommandBar.tsx` 成为单案唯一底部输入框，整合「问本案材料 / 读当前材料 / 记节点 / 生成证据目录」快捷按钮与当前预览文件引用切换；提交后 `App.tsx` 自动展开对应折叠区域或滚动到待办确认卡片。
4. **卡片与面板降噪**：
   - 待办卡片默认折叠「改期 / 办结 / 取消」填报区，点击按钮后再就地展开；
   - `App.tsx` 中「案件成果」默认收起为 `<details>` 折叠块；
   - 首页 `TodayDashboard.tsx` 移除底层「后台处理记录」调试板块，保留可查看入口于「设置 → 本机环境」；
   - 设置页 `SettingsModal.tsx` 将 3 个 Tab 收敛为「模型与密钥」「本机环境」2 个 Tab（独立 MinerU OCR 收进大模型设置页底部高级折叠区，顶栏设置绿点改为检测大模型 Key 是否就绪）。
5. **左栏真实文件数与去重**：
   - `FolderTree.tsx` 删除左下角重复的「访达打开」按钮，删除文件列表右侧满屏灰色「本地」标签，顶部计数改为统计真实磁盘文件数 `共 N 份文件`。

## 二、目录器「新建文件夹」与真实子目录归档

1. **新增目录创建接口**：
   - [folderPicker.ts](../../apps/server/src/folderPicker.ts)：新增 `validateFolderName()` 与 `createSubfolder()`（严格校验绝对路径、防路径穿越、禁止 `.` 开头及特殊字符、重名报错）；
   - [caseFiles.ts](../../apps/server/src/caseFiles.ts)：新增 `createCaseSubfolder()` 支持在案件根目录或已有子目录下安全新建文件夹；
   - [index.ts](../../apps/server/src/index.ts)：新增 `POST /api/scan/folders/create`（延续本机 Origin/Host 守卫）与 `POST /api/cases/:caseId/folders`。
2. **工作台目录器升级**：
   - `FolderPickerDialog.tsx` 工具栏新增 **「+ 新建文件夹」**，创建后自动选中新建目录；支持 `title` / `subtitle` / `footerHint` 等动态文案；
   - `LedgerOnboarding.tsx` 初始化本地台账时传入“选择或新建本地台账目录”专属提示文案；
   - `FolderTree.tsx` 顶部与每个目录行悬停新增新建子目录入口。
3. **「收材料」适配已有真实目录**：
   - `GlobalIntakeModal.tsx` 在匹配或选中已有案件时自动拉取该案真实子目录，目标目录下拉框优先分组展示「本案已有真实目录」，下方保留「标准目录」兜底，并支持旁边一键 `+ 新建目录` 后立即选中归档。

## 三、修改文件清单

| 范围 | 文件 |
| --- | --- |
| 后端 | `apps/server/src/folderPicker.ts`、`apps/server/src/caseFiles.ts`、`apps/server/src/index.ts`、`apps/server/src/workflowService.ts` |
| 前端接口与弹窗 | `apps/web/src/api.ts`、`apps/web/src/components/FolderPickerDialog.tsx`、`apps/web/src/components/LedgerOnboarding.tsx`、`apps/web/src/components/GlobalIntakeModal.tsx`、`apps/web/src/components/SettingsModal.tsx`、`apps/web/src/components/TopBar.tsx` |
| 前端主界面 | `apps/web/src/App.tsx`、`apps/web/src/components/TodayDashboard.tsx`、`apps/web/src/components/DeadlinesPanel.tsx`、`apps/web/src/components/ChatWorkspace.tsx`、`apps/web/src/components/CaseCommandBar.tsx`、`apps/web/src/components/CaseInfoPanel.tsx`、`apps/web/src/components/FolderTree.tsx` |
| 测试与文档 | `apps/server/src/tests/workflow.test.ts`、`apps/server/src/tests/dailyFlow.test.ts`、`AGENTS.md`、`CHANGELOG.md`、`README.md`、`docs/handover/README.md` 与本文件 |

## 四、实际验证与未测项

- **已实测（均于最终修改后运行通过）**：
  - `packages/shared`、`packages/legal-mcp`、`apps/server` `tsc -p tsconfig.json` 编译通过；
  - `apps/server` 单元测试 **77 / 77 通过**（含更新后的严格日期校验、中文目录创建、重名/越权/跨站拦截，以及在新建真实子目录下完成收件提交）；
  - `apps/web` `tsc -b && vite build`（`1788 modules transformed`）与 Web 单测 **3 / 3 通过**，`git diff --check` 零异常。
- **未测项**：
  - 本轮未在实机浏览器窗口做端到端点击录制验证。

## 五、遗留问题与第二阶段建议

1. **第二阶段焦点（金助理口径新收建案 + 拖文件夹建案）**：
   - 将「新建案件」统一收敛为支持拖入初步材料或案卷文件夹、由 AI 按 `kinglex-api-connect` 的**金助理立案口径**自动抽取全部要素（免手填）+ 窗口内新建案卷文件夹；
   - 在已登录的 `ego-browser` 页面上下文中做同源只读查重比对，并在金助理立案页一键预填要素后交由律师目视确认提交。
2. 当前新案若仅绑本地目录且未批量扫描索引文档，`FolderTree` 仍按需点击单文件才录入数据库索引，后续可补充后台轻量目录预索引。
