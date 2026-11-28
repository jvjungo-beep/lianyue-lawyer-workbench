# 项目交接文档 — HANDOVER v0.16（AI 一键扫描本地案件与四大业务分类智能识别）

- **版本**：`v0.16`
- **日期**：`2026-11-28`
- **基线**：`HANDOVER_v0.15.md`
- **本轮范围**：新增「一键扫描案件」功能，由 Qwen / 当前配置的对话大模型自主排查本地文件夹树，识别嵌套独立子项目并准确区分**民事案件、刑事案件、常年顾问案件、专项非诉讼法律服务案件**四大类别，全过程严格只读且支持流式进度、盘点报告导出与无侵入登记到工作台。

## 一、改动背景与设计思路

1. **纯 AI 语义判别，禁用脚本规则硬编码**：
   - 律师本地磁盘通常按客户、年份或项目群多层组织，一个客户文件夹下往往既有年度常年法律顾问，又挂着多起独立民事诉讼、刑事控告或专项非诉项目；同时单个民事/刑事案件内部又有 `证据材料/`、`起诉状/`、`一审/` 等常规归档子目录，不能拆分为多案。
   - 本方案严格禁止用正则/关键词字典/目录深度阈值硬编码分类，而是将安全的**只读目录快照**（相对路径、层级、直属文件、直属子目录与子目录内文件预览）分批送入当前对话大模型（`resolveChatModel()`，支持律所 Qwen 预设 / 本地或内网模型 / DeepSeek / OpenAI 兼容），由 AI 输出四种决策：`case`（独立案件 + 四选一类别 + 是否独立子项目）、`expand`（分组容器需下钻）、`inspect`（命名模糊时触发只读抽样）、`ignore`（非案件或内部目录）。
2. **按需轻量化抽样 + 零子案回查**：
   - 仅当 AI 主动返回 `inspect` 时，对目标目录抽取最多 2 份文档（`.txt` / `.md` / `.docx` / 原生 `.pdf` 前 2 页，上限 1200 字，绝不调用 MinerU OCR 或视觉 API）进行二次 AI 复判；
   - 若某目录曾被 AI 判为 `expand`，但子树排查完毕后名下检出 0 个子案件且自身含文件，会由 AI 再做一次终审确认以防漏检。
3. **严格只读与无侵入工作台登记**：
   - 扫描不修改、不移动、不重命名用户本地文件，跳过 `.git`、`node_modules`、`__MACOSX`、`*.app`、`.` 开头隐藏目录与符号链接；
   - 勾选结果点击“登记到工作台”时，调用 `registerExistingCaseFolder()` 仅在 SQLite `cases` 表建立索引并绑定原 `rootPath`，不生成 6 大空模板目录，不写入 `case_profile.json`。

## 二、修改文件清单

1. **共享层（`packages/shared`）**：
   - [packages/shared/src/types.ts](../../packages/shared/src/types.ts)：
     - 新增 `CaseBusinessCategory`（`'civil' | 'criminal' | 'retainer' | 'non_litigation'`）与 `CASE_BUSINESS_CATEGORY_LABELS`；
     - `CaseProfile` 与 `CaseSummary` 新增 `businessCategory?: CaseBusinessCategory`；
     - 新增 `ScannedCaseItem`、`LocalScanCounts`、`LocalScanSummary`、`LocalScanProgressEvent`。
2. **服务端（`apps/server`）**：
   - [apps/server/src/localCaseScanner.ts](../../apps/server/src/localCaseScanner.ts)（新增）：实现纯 AI 递归排查核心引擎 `scanLocalCasesWithAi()`、只读目录采样器 `buildDirSnapshot()` / `collectChildSnapshots()` 与按需文档摘要抽样 `sampleDirectoryExcerpts()`，强制执行 `resolveChatModel()` 隐私拦截与批处理重试。
   - [apps/server/src/db.ts](../../apps/server/src/db.ts)：`cases` 表兼容迁移新增 `business_category` 列；`listCases()` 与 `saveCaseRow()` 同步读写业务类别。
   - [apps/server/src/caseManager.ts](../../apps/server/src/caseManager.ts)：新增无侵入登记函数 `registerExistingCaseFolder()`（查重 `rootPath` 且不新建模板子目录），并调整 `updateCaseProfile()` 仅在 `01_基础信息与代理手续` 已存在时才落盘 `case_profile.json`。
   - [apps/server/src/index.ts](../../apps/server/src/index.ts)：新增 4 个扫描相关路由（见下节）。
   - [apps/server/src/tests/localCaseScanner.test.ts](../../apps/server/src/tests/localCaseScanner.test.ts)（新增）：新增 5 项自动化测试覆盖多层目录+独立子项目穿透+四大类别+隐藏/软链跳过、`inspect` 抽样复判、`alsoExpandSubdirs`、隐私拦截及 `registerExistingCaseFolder` 无侵入与幂等性。
3. **前端（`apps/web`）**：
   - [apps/web/src/api.ts](../../apps/web/src/api.ts)：新增 `pickLocalFolder()`、`revealLocalPath()`、`registerScannedCases()` 与流式 `streamLocalCaseScan()`。
   - [apps/web/src/components/LocalScanModal.tsx](../../apps/web/src/components/LocalScanModal.tsx)（新增）：一键扫描弹窗，支持目录选择/路径输入、穿透深度设置、SSE 实时进度与中断、5 张汇总统计卡（总数 + 四大类别可筛选）、独立子项目与父项目标牌、AI 判定依据展示、人工微调类别、访达直达、一键导出 Markdown 盘点报告及批量无侵入登记。
   - [apps/web/src/components/CasesOverview.tsx](../../apps/web/src/components/CasesOverview.tsx)：在案件总览顶部与空状态卡片增加醒目的**「一键扫描案件」**入口，并在案件行展示四大业务类别徽标。
   - [apps/web/src/App.tsx](../../apps/web/src/App.tsx)：接入 `LocalScanModal` 状态与登记后列表刷新。

## 三、新增 / 变更接口

| 接口 | 方法 | 说明 |
| :--- | :--- | :--- |
| `/api/scan/pick-folder` | `POST` | macOS 下通过 `osascript` 调用原生访达目录选择器，返回 `{ path, cancelled }` |
| `/api/scan/local-cases` | `POST` (SSE) | 接收 `{ rootPath?, maxDepth? }`，流式推送 `status`、`batch_result`、`done`、`error` 事件；连接关闭自动触发 `AbortController` 中止推理 |
| `/api/scan/reveal-path` | `POST` | 接收 `{ targetPath }`，校验存在且为目录后在本地访达中打开 |
| `/api/scan/register` | `POST` | 接收勾选的 `{ items }` 批量调用 `registerExistingCaseFolder()` 无侵入建索引，返回 `{ registeredCount, skippedCount, results }` |

## 四、已实测项与未测项

- **已实测（均在最终修改后通过）**：
  - `packages/shared` 与 `packages/legal-mcp` `tsc -p tsconfig.json` 编译通过；
  - `apps/server` `tsc -p tsconfig.json` 编译通过；
  - `apps/server` 全量单元测试 **44 / 44 通过**（其中新增 5 项 `localCaseScanner.test.ts` 通过依赖注入 `classifierOverride` 与临时磁盘目录完成离线全覆盖验证）；
  - `apps/web` `tsc -b && vite build`（`1658 modules transformed`）构建通过。
- **未测项**：
  - 真实外置案卷目录配合线上真实 Qwen API Key 的端到端 SSE 扫描与 macOS 原生访达弹窗点击交互尚未在本轮单独启动浏览器实测，可在界面启动后直接点击「一键扫描案件」验证效果。

## 五、遗留问题与下一步建议

1. 目前无侵入登记的外部案件目录未批量自动索引其内部散落文档；后续可在单案详情内按需新增“扫描绑定目录内现有文件入库（仅索引不移动文件）”能力。
2. 对超大目录（上千子文件夹）建议在界面保留 `maxDepth`（默认 5 层）与 `maxDirs=1200` 安全上限提示；如需盘点全所总盘，可按年份分批点击根目录扫描并导出各自盘点报告。
