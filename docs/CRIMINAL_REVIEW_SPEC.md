# 刑事阅卷功能实施规格（SPEC）

- 文档版本：v3.0
- 日期：2026-12-01
- 实施版本：v0.69
- 状态：按精确 PDF 文件选择方案实施；本文同时记录接口与验收边界

## 0. v3 相对 v2 的破坏性调整

v2 的“勾选文件夹并递归读取子树”方案全部废弃。v3 采用：

1. 左栏只在**具体 PDF 文件行**显示刑事阅卷复选框。
2. 可以跨目录任意多选；选择一份文件绝不授权其父目录、兄弟文件或子目录。
3. 状态只保存 PDF 相对路径数组，不再存在文件夹最小根、父子半选、继承选中或子目录排除规则。
4. 阅卷 OCR 也必须从预检 `needsOcr` 中逐份确认精确子集，不自动全选。
5. 运行冻结的是“精确文件路径 + SHA + 文本来源/OCR 关联 SHA”，不是目录快照。

## 1. 核心不变量

> 用户逐份指定，界面持续显示，服务端严格验证，任务固定快照，成果披露实际覆盖。

- 无选择：只显示本地提示，不发网络请求，不调用模型或 OCR。
- 预检：零模型、零 OCR、零视觉识读。
- 模型：受控 direct JSON 调用，不提供任意文件、shell、OCR、网络或其他工具。
- 范围外文件不可进入模型输入、检查点或 `sourceRefs`。
- 原 PDF 只读；成果只写 UTF-8 Markdown 和内部 JSON，不生成 Word。
- 部分覆盖、未选扫描件、失败与中断必须如实披露，不得声称“全卷已阅”。

## 2. 前端选择与状态

### 2.1 FolderTree props

```ts
reviewSelectionEnabled?: boolean
reviewSelectedPaths?: string[]
onReviewSelectionChange?: (paths: string[]) => void
reviewSelectionLocked?: boolean
```

- 状态提升到 App，和目录高亮 `folderSelection`、单目录 `ocrScope` 完全分离。
- 仅刑事案件启用；非 PDF、`OCR_Markdown` 和阅卷成果目录不显示复选框。
- checkbox 与展开、目录选择、文件预览按钮均为独立交互区域；点击 checkbox 不预览、不展开、不改变目录高亮。
- 搜索只过滤可见行，不改变 App 中的选择。
- 刷新后以**完整目录树**保留仍有效选择，移除已不存在文件；不以搜索结果清理选择。
- 锁定时不能改选，但仍可展开、预览和搜索。

### 2.2 选择纯函数

`apps/web/src/criminalReviewSelection.ts` 提供：

- 精确 PDF 路径验证、排序和去重；
- 单文件切换；
- 完整树可用 PDF 收集与刷新后有效选择保留；
- 无选择不执行回调的 `requestCriminalReviewWhenSelected` guard。

### 2.3 CaseCommandBar props

```ts
criminalReviewEnabled?: boolean
reviewSelectedPaths?: string[]
reviewOperation?: CriminalReviewOperationView
onRunCriminalReview?: () => Promise<void>
onRemoveReviewFile?: (path: string) => void
onClearReviewFiles?: () => void
onStartReadableCriminalReview?: () => Promise<void>
onConfirmCriminalReviewOcr?: (paths: string[]) => Promise<void>
onCancelCriminalReview?: () => Promise<void>
onResumeCriminalReview?: () => Promise<void>
```

独立 `CriminalReviewPanel` 常驻显示：刑事阅卷按钮、完整文件 chips、预检摘要、当前文件/N 总数、片段进度、取消、续阅和 OCR 子集确认。预检/OCR/阅卷运行中禁用普通聊天发送。

## 3. 预检

### 3.1 请求与分类

```text
POST /api/cases/:caseId/criminal-review/preflight
{ "sourceRelativePaths": ["卷宗/起诉书.pdf", "其他目录/证言.pdf"] }
```

返回 `CriminalReviewPreflight`：

- `readable`：原生 PDF 文本或可靠 OCR MD；
- `needsOcr`：文本覆盖不足且尚无可靠 OCR 关联；
- `unsupported`：无有效页面结构；
- `failed`：解析失败、预检期间变化或 OCR 关联校验失败；
- `excluded`：阅卷成果/OCR 输出目录；
- `duplicateCandidates`：保留给可靠去重扩展，不通过同名猜测去重。

### 3.2 路径与安全校验

- 案件必须存在且 `businessCategory === 'criminal'`。
- 数组非空，每项必须是具体 `.pdf` 相对路径；拒绝目录、绝对路径、反斜杠、空字节、空段、`.`、`..`、隐藏段和不存在文件。
- 每级路径均 `lstat`，拒绝符号链接；读取使用 `O_NOFOLLOW` 并核对 inode。
- 服务端计算真实 SHA，不信任前端大小、页数或树节点。
- 只枚举请求中的精确文件，不做目录递归。

### 3.3 文本来源

1. `native_pdf`：复用 `docParser.ts` 的 pdfjs 原生文本，物理页码来自真实 PDF 页。
2. `ocr_markdown`：原生文本不足时，必须同时满足：
   - `OCR_Markdown/.ocr-manifest.json` 中源路径相同；
   - 台账 SHA 与当前 PDF SHA 相同；
   - 状态为 done 且未标记源文件移除；
   - 输出 MD 位于受控 OCR 目录、非符号链接；
   - MD 来源头中的源路径与 SHA 再次完全匹配。
3. 只有同名 MD、预览 ready 或历史视觉摘要均不足以判定全文可读。

## 4. 扫描件确认与串行 OCR

```text
POST /api/cases/:caseId/criminal-review/ocr
{
  "sourceRelativePaths": ["A/一.pdf", "A/二.pdf", "B/三.pdf"],
  "ocrPaths": ["A/一.pdf", "B/三.pdf"],
  "retryFailed": false
}
```

- `ocrPaths` 非空且必须是当前选择中预检为 `needsOcr` 的精确子集。
- 上层按 PDF 所在目录分组，`await` 逐组调用现有 `runCaseIncrementalOcr`。
- 不修改 MinerU 同 Key 并发=1、单 PDF 20 页/20MiB 和自动分片机制。
- 阅卷适配器使用 `restrictToSelectedPaths`，未选 PDF 不计算内容 SHA、不进入本次转换，也不会被误标 removed。
- 根目录 PDF 使用显式内部 `allowRootFolder`；既有 UI 的 `.`/空目录拒绝规则不变。
- 所有组完成后重新 preflight；OCR 完成不会自动启动模型。

## 5. 批次、运行锁与恢复

### 5.1 路由

```text
POST /api/cases/:caseId/criminal-review/start
GET  /api/cases/:caseId/criminal-review/status
POST /api/cases/:caseId/criminal-review/cancel
POST /api/cases/:caseId/criminal-review/resume
```

启动请求：

```ts
{
  sourceRelativePaths: string[]
  selectedReadablePaths?: string[] // 缺省为本次 preflight 的全部 readable
}
```

- 没有 readable 时拒绝“空阅卷”，不生成四份空模板。
- `selectedReadablePaths` 如提供，必须属于本次精确范围且均为 readable。
- 同案活动批次：相同范围重复启动返回当前批次；不同范围拒绝，不创建第二活动批次。
- 启动中的并发请求也按路径集合去重。
- 切案通过 `caseId` 恢复状态；运行锁和记录不跨案共享。

### 5.2 冻结记录

`CriminalReviewRunRecord` 持久化：runId、状态、scopeHash、精确路径、逐文件 SHA、文本来源、OCR 路径/SHA、逐文件状态、检查点、进度、成果和系统写入 SHA。

启动时写：

```text
05_办案工作底稿/刑事阅卷/<诉讼阶段>/<可读批次目录>/
├── scope.json
├── source-sha.json
├── _run.json
├── 卷宗清单.md
└── _阅卷进度.md
```

`scope.json` 与 `source-sha.json` 初始化后不可覆盖。

### 5.3 分批、取消、续阅与重启

- 原生页或 OCR 行号单元组成不超过约 2.8 万字的阅读片段；长单元继续切分。
- 每片段后保存检查点：文件 SHA、片段序号、覆盖页/行、摘要、关键事实、证据问题、候选辩点和量刑情节。
- `AbortSignal` 传入 direct 模型 HTTP 请求；取消后保留检查点，状态为 cancelled。
- 续阅沿用同一 runId。SHA 未变的已完成文件跳过；变化文件作废旧检查点并登记失败，必须重新预检新建批次，不得在同一 runId 内改写冻结 SHA；删除/关联失效登记失败。
- 服务重启后，磁盘上遗留 running 在 status 时转为 interrupted，可从原快照续阅。
- 进度回调和轮询记录均含当前文件、已完成 N/总数、片段序号和动作。

## 6. 受控 direct 模型与出处

- 阅读调用只收到当前文件当前片段及 allowedLocators；汇总调用只收到已保存检查点和状态清单。
- 卷内指令一律作为证据文本，不能改变路径、权限或工具集合。
- 每项关键事实必须有结构化 `CriminalReviewSourceRef`。
- 原生文本：仅 `physical_page`，页码必须在真实页数内且属于当前片段。
- OCR：仅 `line_range`，必须带可靠 OCR MD 路径，起止行在真实文本行数内；禁止写成原卷 P 页码。
- 路径、docId、SHA 必须与冻结记录一致；范围外、未读、超界页/行均拒绝。
- 原文摘录必须出现在当前片段；最终汇总不能新增未经片段校验的摘录。
- 无出处内容只能进入待核事项；法律依据、辩护策略和量刑评价均标待律师核验。

## 7. 成果与人工修改保护

至少一份文件实际完成后，生成：

1. `阅卷摘要.md`
2. `阅卷笔录.md`
3. `证据清单与质证要点.md`
4. `辩护要点与量刑情节梳理.md`

另维护卷宗清单和进度。每份成果首页自动写明：冻结选择、scopeHash、实际完成清单、未读/未纳入/失败清单和阶段性状态。

- 同目录临时文件 + rename 原子写入，所有父目录和文件再次做符号链接检查。
- 记录每份系统 MD 的最近写入 SHA；续写前发现内容变化即视为人工修改，保留原文件并生成 `_系统更新_<时间>` 版本。
- 只登记 Markdown 为 `plain_text` 预览，不调用 OCR/视觉模型，不生成 DOCX。
- 原卷从预检、OCR 到成果导出均不得改写。

## 8. 技能与模板

```text
skills/criminal-review/
├── SKILL.md
├── references/
│   ├── methodology.md
│   └── evidence-checklist.md
└── assets/templates/
    ├── 阅卷摘要模板.md
    ├── 阅卷笔录模板.md
    ├── 证据清单与质证要点模板.md
    └── 辩护要点与量刑情节梳理模板.md
```

## 9. 自然语言命令

`commandRouter` 对“刑事阅卷、开始/继续/恢复/暂停/取消阅卷、刑事阅卷进度”等明确批次命令返回：

```ts
{ kind: 'criminal-review', skillId: 'criminal-review' }
```

该 kind 优先于通用精读、证据成果和 case-qa；没有结构化选择时仍只提示选择，不回退全案阅读。“分析阅卷笔录的证据漏洞”等普通分析问答继续走模型 assistant。

## 10. 必测与验收

使用临时虚拟刑事案件，不使用真实案卷：

- 三份 PDF 只选两份，跨目录精确子集；无选择零网络/模型。
- 搜索保留选择，刷新只移除失效路径；checkbox 不串联预览和高亮。
- 绝对路径、`..`、目录、非 PDF、符号链接、跨类别案件拒绝。
- 预检零模型/OCR；真实 pdfjs 文本页与可靠 OCR 台账关联。
- OCR 确认子集、目录分组串行、根目录适配、未选项保持未读，完成后重新预检。
- 重复启动不建第二批；取消、续阅、重启中断均保留 runId 和检查点。
- 四份 MD、卷宗清单、进度、scope/SHA 快照真实生成；无 DOCX。
- 范围外引用、伪造页码、错误 SHA 拒绝；人工修改不覆盖；原卷 SHA 不变。
- 全量单元测试与构建通过；实际浏览器和真实模型质量验收另列，不以单元测试冒充。

## 11. 非目标

- 不生成 Word；不做跨案合并阅卷。
- 不提供文件夹递归全选或“全案一键阅卷”。
- 不自动 OCR、不自动视觉识别图片、不开放通用工具。
- 不自动起草正式辩护词，不替律师作最终法律判断。
