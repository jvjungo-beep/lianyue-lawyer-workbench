# 项目交接文档 — HANDOVER v0.12（全量 P0 + P1 缺陷分批修复与单测补齐）

- **版本**：`v0.12`
- **日期**：`2026-11-28`
- **基线**：`HANDOVER_v0.11.md`
- **本轮范围**：按模块分 4 批修复 `v0.10` 清单中全部 **4 项 P0** 与 **6 项 P1** 缺陷，补齐对应后端单元测试，完成全仓库前后端 TypeScript / Vite 编译与测试验证，并逐批提交至 Git。

## 一、分批修复内容与变更清单

### 第 1 批：AI 隐私拦截与通用运行时对齐（P0 #1 + P1 #5）
- [apps/server/src/modelProvider.ts](../../apps/server/src/modelProvider.ts)：`canUseDshRuntime()` 增加 `runtimeConfig.allowCloudModels` 校验，关闭云端模型许可后立即禁止启动 DeepSeek Harness (`dsh`)。
- [apps/server/src/mineruClient.ts](../../apps/server/src/mineruClient.ts)：`testMineruConnection()` 入口补充 `allowCloudModels` 拦截，避免设置页测试按钮绕过隐私开关直连远程 MinerU。
- [apps/server/src/dshBridge.ts](../../apps/server/src/dshBridge.ts)：
  - `runAgentTurn()` 在连接 `dsh` 或进入循环前先调用 `resolveChatModel()` 执行服务端隐私校验；
  - 新增 `buildDirectConversationHistory()`，为通用工具运行时注入最近多轮历史消息（自动去重本轮已落库的用户提问、压缩归档卡片摘要、截断超长历史）；
  - 新增 `getDirectLegalTools()`，补齐与 `legal-mcp` 一致的全部 7 个工具（补充 `get_case_profile`）。
- [apps/server/src/index.ts](../../apps/server/src/index.ts)：聊天接口记录 `actualModelLabel` 时显式区分“已被隐私模式拦截”与“模型配置待完善”。
- 测试：[apps/server/src/tests/modelProvider.test.ts](../../apps/server/src/tests/modelProvider.test.ts)、新增 [apps/server/src/tests/dshBridge.test.ts](../../apps/server/src/tests/dshBridge.test.ts)。

### 第 2 批：指令路由精准化、日期解析与 Word 内容缓存（P0 #2 + P1 #6 + P1 #7）
- [apps/server/src/commandRouter.ts](../../apps/server/src/commandRouter.ts)：
  - 修复 `nextWeekday()` 忽略 `nextWeek` 的问题（周一/周二说“下周三”不再错算到本周三）；
  - 规则兜底补充无年份月日（如“12月18日”“1月5日”跨年滚动）与中文数字时间（如“上午九点”“下午三点半”）；
  - 收紧 `routeCaseCommand()`，防止“开庭笔录里对方承认了什么”“分析举证责任”“审查对方证据目录漏洞”等分析问答被误劫持到节点或成果页签。
- [apps/server/src/docParser.ts](../../apps/server/src/docParser.ts)：新增 `getWordCacheTarget()`，对 `fixed-layout`（PDF 页码提取）和 `converted`（`.doc/.wps/.rtf` 转 `.docx`）缓存目录按源文件 SHA-256 前 16 位分桶隔离，确保本地 WPS 修改或不同目录同名文件不会命中陈旧缓存。
- 测试：[apps/server/src/tests/commandRouter.test.ts](../../apps/server/src/tests/commandRouter.test.ts)、[apps/server/src/tests/evidence.test.ts](../../apps/server/src/tests/evidence.test.ts)。

### 第 3 批：预览区 PDF/Word 渲染定位与设置页提供商重置（P0 #3 + P1 #9 + P1 #10）
- [apps/web/src/components/PreviewPane.tsx](../../apps/web/src/components/PreviewPane.tsx)：
  - 引入 `pdfRenderVersion` 与 `renderTask.cancel()`，修复 1 页 PDF 首次打开或同页数 PDF 切换时 `<canvas>` 不重绘导致的空白问题；
  - 引入 `docxRenderVersion` 与分页滚动 `useEffect`，点击证据角标或底部翻页时自动将对应 `section.docx` 滚动到视野顶部。
- [apps/web/src/components/SettingsModal.tsx](../../apps/web/src/components/SettingsModal.tsx)：文本/视觉提供商从律所预设切回 `deepseek` 或 `openai-compatible` 时自动恢复对应模型名与接口地址，不再残留 `qwen3.8-flash` 与律所网关地址。

### 第 4 批：跨案收件箱防误建、搜索下拉与今日总控跳转（P0 #4 + P1 #8）
- [apps/web/src/components/GlobalIntakeModal.tsx](../../apps/web/src/components/GlobalIntakeModal.tsx)：未命中或歧义材料默认保持 `caseSelection: ''`，不再自动选中新建案件；未选定案件时在下拉框下方提示并提供按需一键新建按钮。
- [apps/web/src/components/SearchableCaseSelect.tsx](../../apps/web/src/components/SearchableCaseSelect.tsx)：选中“以此材料新建案件”哨兵项后，聚焦输入框自动清空展示文案并跳过按提示词过滤，恢复正常检索全部已有案件。
- [apps/web/src/components/TodayDashboard.tsx](../../apps/web/src/components/TodayDashboard.tsx)、[CasesOverview.tsx](../../apps/web/src/components/CasesOverview.tsx)、[App.tsx](../../apps/web/src/App.tsx)：
  - `loadCaseDetail` 支持目标页签参数；点待办节点直接进入“节点”页签，点处理记录进入“办案”页签；
  - “待确认材料”卡片在存在待复核案卷时直接跳往已开启“待复核”筛选的案件总览；“逾期／待回填”与“同日开庭冲突”直接定位到对应案件的节点页签。

## 二、全量验证记录

在完成第 4 批全部修改后执行全仓构建与测试：
1. `@litigation/shared`：`tsc -p tsconfig.json` 通过。
2. `@litigation/legal-mcp`：`tsc -p tsconfig.json` 通过。
3. `@litigation/server`：`tsc -p tsconfig.json` 通过；`tsx --test src/tests/*.test.ts` **35 / 35 全部通过**（含新增 12 项覆盖隐私拦截、多轮历史、7 工具、周一“下周X”、无年份日期、指令防劫持与 Word 内容缓存）。
4. `@litigation/web`：`tsc -b && vite build` 通过（`1657 modules transformed`）。

## 三、未覆盖项与遗留问题

- **浏览器端 UI 交互未做自动化端到端点击实测**：第 3、4 批前端修复通过 TypeScript 与 Vite 生产编译及静态代码审查验证，建议在真实浏览器中复核 1 页 PDF 预览、Word 跳页及收件箱选择框交互。
- **P2 遗留项**（保留在后续迭代处理）：
  1. 删除案件及服务退出时释放 `chokidar` watcher 与 `harnessPool` 子进程（`index.ts`）。
  2. 全局收件箱新增 `GET /api/intake` 恢复刷新前暂存文件；`DeadlinesPanel` 消费后清空 `commandRequest`；`db.ts` 全文检索返回 `locatorType/startLine/endLine` 并转义 `LIKE` 通配符；解析失败材料禁用“确认归档”；`FolderTree` 选中态操作图标对比度；残留旧称“法枢”及 `docxExporter.ts` 日期时区统一。
- **MinerU 上游 Key**：已由 `v0.11` 补充直连 REST 备用通道，原 MCP Worker 上游故障仍待部署方排查。
