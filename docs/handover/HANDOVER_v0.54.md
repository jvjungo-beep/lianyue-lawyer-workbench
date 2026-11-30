# v0.54 交接文档：拖入对话框误收录、撤销入口缺失与扫描 PDF 预览丢字修复

日期 2026-11-30。基于 v0.53（本版与并行提交的 v0.53 正确叠加，未回退对方改动）。

## 背景与设计

**现场问题**：律师把一份与本案无关的外部扫描件 PDF **拖入对话框**，本意只是引用该文件路径等待自己处理，系统却直接把文件复制进真实案卷目录、写台账、跑视觉模型识读与 LLM 分类；归档确认卡上**看不到撤销按钮**；解析完成后右栏 PDF 预览只剩红章与手写印记，正文文字全部消失。

**根因（均已实测复现，不是推测）**：

1. `ChatWorkspace` 的 `onDrop` 挂在整个 AI 协作区，`CaseCommandBar` 的 `onDrop` 挂在底部指令输入框，两者都直通 `POST /api/cases/:caseId/upload`。该接口把上传字节写成案卷内 `06_待确认收件箱/待人工复核归档` 的新副本 → `upsertDocument` → `parseDocumentFile`（扫描件默认视觉识读前 2 页）→ `classifyAndArchiveDocument` → 归档卡。整条链没有「仅引用」分支。相比之下「收材料」弹窗是隔离暂存 + 逐件确认的两段式，克制得多。
2. 原「撤销自动归档」只在 `proposals.some(p => p.autoApplied && status !== 'reverted')` 时渲染；识别置信度低于阈值时 `autoApplied=false`，按钮消失，但文件与索引已落盘。而且它只回滚移动/改名，不删副本与台账。
3. 该扫描件的黑色正文由 1-bit **CCITTFax/JBIG2 `ImageMask`** 绘制，彩色印章是独立 RGB 图层。`PreviewPane` 只配了 `workerSrc`，**未配 `wasmUrl`**，pdfjs 5.7 的 wasm 解码器初始化失败 → `getOperatorList` 把全部文字蒙版静默跳过，只画出彩色印章层。原件与案卷副本 sha256 完全一致，文件未损坏；OCR/MinerU 产物也从未被当作预览源。

**设计取舍**：

- 拖入对话框 = **纯引用**：不上传、不复制、不解析、不写台账；显式收录入口（＋ /「选择文件收录进案卷」/「收材料」）保留并改清楚文案，收录必须由律师明确点击。
- 浏览器通常不暴露本地绝对路径：从 `text/uri-list`（`file://`）尽力恢复，拿不到时只留文件名并提示可粘贴完整路径；引用以结构化字段随用户指令注入模型上下文，并明确禁止模型自行读取/收录/归档/改写。
- 撤销 = **完整但可逆的回滚**：文件移入案卷内 `.litigation_index/trash`（可恢复）而非删除，清 `documents` / `document_pages`，把卡片 proposal 标为 `removed`；后端严格校验 doc 必须属于本案件且出现在这张卡片上，防止误删任意文件。按钮不受置信度阈值限制，卡片级与单项级都有。
- 预览只补 `wasmUrl` 与静态资源，不改 `page.render` 参数、不引入 OCR 产物作预览源（右栏保持纯原件预览）。

## 文件与接口

| 文件 | 改动 |
| --- | --- |
| `apps/web/src/externalFileRefs.ts` | 新增：拖放路径恢复（uri-list / text-plain / native path）、引用去重、模型上下文本格式化。 |
| `apps/web/src/components/CaseCommandBar.tsx` | 底部指令框 drop 改为仅引用；新增引用 chip、拖拽提示与 ＋ 按钮语义澄清。 |
| `apps/web/src/components/ChatWorkspace.tsx` | AI 协作区 drop 改为仅引用；「选择文件归档」改为显式收录；归档卡新增始终可见的「撤销本次收录」与单项「移除」，新增 `removed` 状态展示。 |
| `apps/web/src/App.tsx` | 全局 `externalRefs` 状态（state + ref 同步）；发送指令时消费引用并注入 `externalReferences`；新增 `handleRemoveIngestedDocuments` 完整回滚编排（刷新台账/消息、清右栏选中）；`handleCaseCommand` finally 清空引用。 |
| `apps/web/src/api.ts` | `streamChat` 负载新增 `externalReferences`；新增 `dismissIngestedDocuments`。 |
| `apps/web/src/components/PreviewPane.tsx` | `getDocument` 改为对象形式并传 `wasmUrl: '/pdfjs/wasm/'`。 |
| `apps/web/public/pdfjs/wasm/*.wasm` | 新增 3 个 pdfjs 解码器（jbig2 / openjpeg / qcms，共约 435 KB），由 Vite `public/` 自动复制进 dist。 |
| `apps/server/src/index.ts` | `/api/cases/:caseId/chat` 接收 `externalReferences`；新增 `POST /api/cases/:caseId/archive/dismiss`。 |
| `apps/server/src/dshBridge.ts` | `buildCaseContextPreamble` / `runAgentTurn` / `runDirectDeepSeekLoop` 透传外部引用，注入「仅引用、不得自动处理」提示段。 |
| `packages/shared/src/types.ts` | `ArchiveProposalItem.status` 增加 `'removed'`。 |
| `apps/web/src/externalFileRefs.test.ts` | 新增 8 项路径恢复 / 去重 / 格式化单测。 |
| `apps/server/src/tests/ingestDismiss.test.ts` | 新增 3 项：完整回滚（回收站可恢复）、越权与其它案件材料拒绝、空列表 400。 |

**接口与数据结构变更**：

- `POST /api/cases/:caseId/chat` 请求体新增可选 `externalReferences?: string[]`。
- 新增 `POST /api/cases/:caseId/archive/dismiss`，body `{ docIds: string[]; messageId: string }`，返回 `{ ok, removedCount }`。
- `ArchiveProposalItem.status` 新增 `'removed'`。

## 验证记录

- 全仓构建（`tsc -b` + `vite build`）通过；`git diff --check` 通过。
- 服务端 **118/118**、Web **15/15** 测试通过（新增 11 项）。
- pdfjs 离线对照实验（Node + 同一份扫描件）：未配 wasm 时黑色像素 214、正文层全丢；配 `wasmUrl` 后 15077、文字完整恢复。
- 独立无头浏览器 E2E（不影响用户窗口，且用 `page.route` 拦截并阻断任何 `/upload` 请求，避免污染真实案卷）：撤销按钮 / 单项移除 / 拖拽提示 / 引用 chip（路径正确解析）全部存在；**拖入触发的上传请求数 = 0**；PDF canvas 文字层恢复；控制台 0 错误。
- A/B 对照（拦截 wasm 模拟旧版 vs 新版）：正文页黑色像素比例 `0.0003 → 0.0145`。
- 真实案卷取证：原件与案卷副本 sha256 一致，台账记录仍为待复核；验收全程只读，**未触碰任何真实案卷文件与数据库写入**。
- 正式 3090 未重启；新前端已构建到 dist，需用户按 `Cmd+R` 刷新页面加载。

## 新发现的坑或约束

- 本轮与另一会话的 v0.53（本地模型接入 dsh）并发：HEAD 已占用 `v0.53` 并推送，本版顺延 **v0.54**；提交前核对 `git diff HEAD`，确认 `dshBridge.ts`（对方改 190 行）与 `types.ts` 均正确叠加、无回退。
- pdfjs 5.7 的 `wasmUrl` 是**目录 URL 且必须以 `/` 结尾**（`getFactoryUrlProp` 会校验）；只传 `wasmUrl` 时 `useWorkerFetch=false`，由主线程 `BinaryDataFactory` fetch 后交给 worker，实测可行。Vite 必须把 wasm 放在 `public/` 才会进 dist。
- 浏览器拖放拿不到绝对路径是常态（安全限制）；`text/uri-list` 在 macOS/Chromium 从访达拖入时可用，但不要假设一定有。
- 纯 canvas 预览 + pdfjs 未配 cMap / 字体资源：本轮问题与字体无关，但未嵌中文字体的 PDF 仍可能乱码，资源未补。
- 「清空对话」会删掉归档卡、撤销入口随之消失（后端 `archive_history` 仍在，但无 UI 入口）。

## 遗留待办与下一轮优先级建议

1. 显式收录（`uploadFiles`）解析中仍**无取消按钮**（无 `AbortSignal`），只能等完成后撤销；建议补取消与超时兜底。
2. 清空对话后为 `archive_batch` 历史补一个独立撤销入口，避免误收录无法反悔。
3. 补 pdfjs `cMapUrl` / `standardFontDataUrl`（cmaps 约 1.6 MB + 字体约 800 KB）以覆盖未嵌字体的中文 PDF。
4. 用户刷新或正式 3090 重启后用真实案卷回归一次撤销按钮：该按钮已通过单元与 E2E 验证，但未在真实案件上实点（涉及真实案卷文件，需律师授权）。
