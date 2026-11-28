# 项目交接文档 — HANDOVER v0.10（品牌更正“连月→连越”与全量功能缺陷排查）

- **版本**：`v0.10`
- **日期**：`2026-11-28`
- **基线**：`HANDOVER_v0.9.md`
- **本轮范围**：
  1. 将项目活动品牌文案中的“连月”统一更正为“连越”（严格保留历史交接文档 `HANDOVER_v0.4.md`、`HANDOVER_v0.5.md` 的历史记录不回改），并完成前端生产构建与后端单元测试复验。
  2. 对前后端全链路代码进行深度排查，梳理形成分级功能缺陷清单（仅输出排查报告与后续建议，未擅自改动其他业务逻辑）。

## 一、本轮改动文件清单

| 文件 | 改动说明 |
| :--- | :--- |
| [apps/web/src/components/TopBar.tsx](../../apps/web/src/components/TopBar.tsx) | 第 298 行顶栏品牌名称由“连月专属律师工作台”改为“连越专属律师工作台”。 |
| [apps/web/index.html](../../apps/web/index.html) | 第 7 行 `meta[name="description"]` 与第 9 行 `<title>` 由“连月专属律师工作台”改为“连越专属律师工作台”。 |
| [README.md](../../README.md) | 第 1 行主标题改为 `# 连越专属律师工作台（自研 Harness）`。 |
| [docs/handover/HANDOVER_v0.10.md](./HANDOVER_v0.10.md) | 新增本轮交接文档，记录品牌更正及全量缺陷排查结果。 |
| [docs/handover/README.md](./README.md) | 在版本索引表新增 `v0.10` 记录。 |
| [AGENTS.md](../../AGENTS.md) | 更新“当前最新”交接文档链接至 `HANDOVER_v0.10.md`。 |

> 说明：静态资源文件名 `apps/web/public/assets/images/lianyue-mark.png` 在两种拼写下拼音均为 `lianyue`，保持文件名不变。

## 二、全量功能缺陷排查清单（未改动代码，供下一轮修复）

### P0 严重缺陷（安全边界、数据准确性或核心流程阻塞）

1. **隐私总开关在 DSH 通道下失效**
   - **位置**：`apps/server/src/modelProvider.ts:95-97`、`apps/server/src/dshBridge.ts:544-581`、`apps/server/src/index.ts:734-738`
   - **现象**：`canUseDshRuntime()` 仅检查 `agentEngine === 'dsh' && chatProvider === 'deepseek'`，未校验 `allowCloudModels`；同时 `index.ts:735` 的 `try/catch` 吞掉了 `resolveChatModel()` 抛出的隐私拦截错误。当用户在设置中关闭“允许云端模型与远程 OCR”但文本模型仍为 DeepSeek 时，对话仍会启动 `dsh` 子进程向 DeepSeek 云端发送案卷内容。
   - **建议**：在 `canUseDshRuntime()` 或 `runAgentTurn()` 入口强制校验 `resolveChatModel()`（执行 `assertPrivacyAllowed`），并避免静默忽略隐私错误。

2. **自然语言“下周X”日期少算 7 天，且规则兜底覆盖不足**
   - **位置**：`apps/server/src/commandRouter.ts:53-58, 69-111`
   - **现象**：`nextWeekday(now, target, nextWeek)` 接收了 `nextWeek` 参数却完全未使用；若在周一/周二输入“下周三开庭”，`parseDeadlineByRules` 会算成本周三（少 7 天）。此外，规则兜底仅支持 `2026年12月18日`（带年份）和阿拉伯数字时间，无法解析“12月18日”“九点半”等常见中文表达。
   - **建议**：在 `nextWeekday` 中当 `nextWeek === true` 且目标周几仍在本周（或按中国习惯“下周”指下一自然周）时加 7 天，并补齐无年份月日与中文数字时间解析及单测。

3. **1 页 PDF 首次打开或同页数 PDF 切换时画布空白**
   - **位置**：`apps/web/src/components/PreviewPane.tsx:50, 138-191`
   - **现象**：`pdfPageTotal` 初始值为 `1`，且 `pdfDocRef.current` 为 ref 不会触发依赖变更。当用户点击只有 1 页的 PDF，或从 1 份 N 页 PDF 切换到另一份同为 N 页的 PDF 时，加载完 `pdf` 后 `setPdfPageTotal(pdf.numPages)` 数值未变化，导致绘制 `<canvas>` 的 `useEffect` 不重新执行，预览区空白，需手动缩放或旋转才会绘出。
   - **建议**：改用 `pdfDoc` state（或递增 `pdfLoadToken` state）作为绘制 `useEffect` 依赖，并清理上一页渲染任务。

4. **收件箱未匹配/歧义材料默认选中“新建案件”，且搜索下拉直接显示“没有匹配案件”**
   - **位置**：`apps/web/src/components/GlobalIntakeModal.tsx:112-117, 180-189`、`apps/web/src/components/SearchableCaseSelect.tsx:16-30, 47-51`
   - **现象**：
     - 当收件箱材料未命中任何案件（包括刻意为防重名歧义置空的材料）时，只要解析出案号或当事人，`initOverridesForItems` 就会将 `caseSelection` 默认设为 `__CREATE_NEW_CASE__`，绕过第 180 行的未分配拦截，点击确认直接批量建出重复新案件。
     - `SearchableCaseSelect` 在 `value === CREATE_NEW_SENTINEL` 时将输入框设为“以此材料新建案件”，但 `onFocus` 仅在 `selected` 存在时清空搜索词；用户聚焦下拉框想改选已有案件时，会把已有案件全部按“以此材料新建案件”过滤为空，误显示“没有匹配案件”。
   - **建议**：歧义或低把握未命中材料默认保持 `caseSelection: ''`（仅把“以此材料新建案件”作为显著可选项）；`SearchableCaseSelect` 在 `value === createValue` 聚焦时同样清空或跳过过滤。

### P1 高影响功能缺陷

5. **通用运行时（律所 Qwen / OpenAI 兼容 / DSH 降级）无多轮对话记忆且缺少 `get_case_profile`**
   - **位置**：`apps/server/src/dshBridge.ts:275-382`
   - **现象**：`runDirectDeepSeekLoop` 每轮只拼接 `[system, 当前一条 userMessage]`，没有加载历史消息 `listChatMessages(caseId)`（DSH 侧则有 `sessionId` 会话记忆）；同时工具列表只注册了 6 个工具，遗漏了 `legal-mcp` 中的 `get_case_profile`。
   - **建议**：为 `runDirectDeepSeekLoop` 注入最近 N 轮历史对话（跳过 `archive_batch` 卡片或转为摘要），并补齐 `get_case_profile` 工具。

6. **Word 固定版式与预览缓存仅按文件名复用，修改或同名文件会读旧缓存**
   - **位置**：`apps/server/src/docParser.ts:147-149, 434-436`
   - **现象**：`tryReadWordPhysicalPages` 和 `ensureDocxPreviewFile` 仅以 `basename` 拼接缓存路径（如 `fixed-layout/合同.pdf`），只要缓存文件存在就直接返回。用户在本地 WPS 修改保存并点击“刷新预览并更新索引”后，页码和预览仍读取旧缓存；且案件不同子目录下的同名 Word 文件会互相覆盖/串读缓存。
   - **建议**：缓存文件名纳入 `docId` / SHA-256 或源文件 `mtimeMs` 校验。

7. **统一指令栏正则抢答正常案卷问答**
   - **位置**：`apps/server/src/commandRouter.ts:12-30`、`apps/web/src/App.tsx:294-325`
   - **现象**：在单案顶部统一指令栏输入“开庭笔录里对方承认了什么”“分析本案举证责任分配”“审查对方证据目录的漏洞”时，分别命中 `/开庭|举证/` 与 `/证据(清单|目录)/`，会被直接切走页签至“节点”或“成果”，无法作为正常问答提交给办案助手。
   - **建议**：收紧 `routeCaseCommand` 对动作意图（如新增/提醒/生成/查看）的判断，对分析/问答类表述优先交给 `assistant`。

8. **今日总控跳转错位与“待确认材料”口径不一致**
   - **位置**：`apps/web/src/components/TodayDashboard.tsx:39-44, 89, 112`、`apps/web/src/App.tsx:77-95`
   - **现象**：“待确认材料”统计的是各案 `06_待确认收件箱` 中的文档总数，点击却弹出空的全局收件箱弹窗；点击待办节点进入案件时 `loadCaseDetail` 默认落在“概况”页签而非“节点”页签；“逾期/待回填”与“同日开庭冲突”卡片均无对应筛选跳转。
   - **建议**：为 `loadCaseDetail` 支持目标页签参数（如 `'deadlines'` / `'assistant'`），待确认材料卡片应引导至有待核文件的案件筛选视图或具体案卷收件箱。

9. **Word 预览区点击页码角标或底部翻页不滚动到对应页**
   - **位置**：`apps/web/src/components/PreviewPane.tsx:107-135, 444-462`
   - **现象**：`docx-preview` 已开启 `breakPages: true` 渲染多页 `section.docx`，但 `targetPage` 变化时未滚动对应页进入视野，仅触发外层容器短暂闪烁。
   - **建议**：在 `targetPage` 或 `highlightToken` 变化时定位 `docxContainerRef` 下的第 `targetPage` 个 `section.docx` 并 `scrollIntoView`。

10. **设置页从律所 Qwen 切回 DeepSeek 时未重置模型名和接口地址**
    - **位置**：`apps/web/src/components/SettingsModal.tsx:62-78`
    - **现象**：`selectChatProvider` / `selectVisionProvider` 仅在切到律所预设时自动填充 `model` 与 `baseUrl`，切回 `deepseek` 时输入框仍保留 `qwen3.8-flash` 与 `https://47.107.140.75:9443/v1`，保存后会以错误地址或模型发起请求。
    - **建议**：切回 `deepseek` 时恢复默认 `deepseek-flash`（或上一次 DeepSeek 配置）与 `https://api.deepseek.com`。

### P2 稳定性与交互细节

11. **资源释放与页面刷新状态恢复**：
    - `deleteCaseRow` 删除案件未关闭 `chokidar` watcher，也未清理 `harnessPool` 中仍在运行的 `dsh` 子进程；服务退出时亦未调用 `closeAllCaseWatchers()`（`apps/server/src/index.ts:161-164, 852-858`）。
    - 全局收件箱仅前端内存持有 `stagedItems`，刷新浏览器后 `.intake_staging` 中未提交的暂存材料在界面不可见（缺少 `GET /api/intake` 恢复列表）。
12. **其他体验与边界细节**：
    - `App.tsx:299-302` 与 `DeadlinesPanel.tsx:51-55`：切换离开“节点”页签再切回时，因 `DeadlinesPanel` 重新挂载且 `commandRequest` 未清空，会重复触发一次节点解析。
    - `db.ts:425-488`：`searchEvidence` 未返回 `locatorType` / `startLine` / `endLine`，且未转义 SQL `LIKE` 通配符 `%` / `_`。
    - `ChatWorkspace.tsx:324`：解析失败（`status === 'error'`）的条目仍显示完整目录选择和“确认归档”按钮。
    - `GlobalIntakeModal.tsx:57-98`：从某案件行拖入文件会带入 `mode='manual'`，关闭再打开后仍可能停留在指定案件模式。
    - `FolderTree.tsx:267`：选中条目重命名/删除按钮在浅红底上使用 `text-slate-300`，对比度偏低。
    - `启动工作台.command:5` 与 `apps/server/src/index.ts:862` 仍残留旧名称“法枢”；`docxExporter.ts:39, 121` 混用 UTC 与本地时区日期。

## 三、本轮验证记录

1. **品牌文本全仓核验**：
   - `grep -rn "连月" README.md apps packages scripts skills --exclude-dir=node_modules --exclude-dir=dist` 返回空（仅历史交接文档 `HANDOVER_v0.4.md`、`HANDOVER_v0.5.md` 保留原记录）。
2. **前端 TypeScript 编译与生产构建**：
   - `(cd apps/web && ./node_modules/.bin/tsc -b && ./node_modules/.bin/vite build)` 通过（`1657 modules transformed`，产物生成于 `apps/web/dist/`）。
   - `apps/web/dist/index.html` 已包含 `连越专属律师工作台`，且 `apps/web/dist` 中已无 `连月` 字样。
3. **后端自动化测试**：
   - `(cd apps/server && ./node_modules/.bin/tsx --test src/tests/*.test.ts)` 全部通过：**23 / 23 pass，0 fail**。

## 四、下一步建议

1. 优先修复 **4 项 P0 缺陷**（尤其是 DSH 隐私拦截开关与收件箱防误建新案，以及“下周X”日期算法和 1 页 PDF 空白渲染）。
2. 随后修复 **6 项 P1 缺陷**（通用引擎多轮记忆、Word 缓存失效、指令路由误劫持、今日总控跳转与设置切换重置）。
3. 视部署方对 MinerU 上游 Key 的修复进度（见 `v0.9`），再复测扫描 PDF 链路。
