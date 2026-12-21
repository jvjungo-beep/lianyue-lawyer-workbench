# 交接文档 v0.148（2026-12-21）

**主题**：合并 PR #10 模块七第 2～5 期（模板中心、个人写作风格、一案多文书、智能审校与 ZIP 导出），并完成模板 DOCX 安全、稳定文种、异步生成、材料/风格状态保留及多角色身份段修复。

## 一、改动背景与思路

PR #10 初始实现虽能通过原有 902 项测试，但审查发现：
1. DOCX 仅检查 `word/document.xml`，页眉/脚注等旧案内容、活动域、特殊可见字符可原样进入其他案件的 Word；
2. 显示文件名同时承担保全/撤诉判型和风格文种键，副本或重命名会绕过专项核对并破坏同类风格复用；
3. 生成期间仍能修改主体和材料，慢请求可能导出旧稿；异步理由、自动保存和批量结果也存在代际问题；
4. 重新提取失败会清空旧候选，Word/历史分支会卸载未保存子状态，作者名册损坏可令页面崩溃；
5. mod3 之前的审查纪律要求所有问题先 RED 再修复，因此本轮新增测试均按失败复现→最小实现→整组回归执行，并经过多轮独立复审。

定稿原则：
- **模板安全优先于兼容范围**：只对模块七的不可信 DOCX 模板实施保守校验，普通案卷 Word/SuperDoc 编辑链不变。
- **用户选择的保守策略**：非正文故事部件（页眉、页脚、脚注、尾注、批注、glossary）如含可见文字则拒绝导入，不静默删除。
- **事实源稳定化**：`docType` 持久化于模板元数据，显示文件名不再承担判型；未知 `other` 模板的风格库按模板 ID 隔离。
- **所有异步写回都带代际**：操作 token、正文 revision、材料/勾选 revision、`styleKey`、草稿保存 session 各自校验，旧 `finally` 不得解锁新请求。
- **隐藏不卸载**：Word/历史覆盖层只隐藏有状态起草树，不销毁材料、候选、参考选项、个人风格或 dirty。

## 二、主要修复内容

### 1. DOCX 导入与生成安全边界
- 新增 `xmlText.ts`：单遍命名/十进制/十六进制实体解码、XML 1.0 字符校验、带引号与嵌套感知的标签扫描。
- `templates.ts` 的 `unpack()` 同时检查正文、故事部件和 `styles.xml`：
  - 拒绝隐藏、修订、文本框、`altChunk`、DOCTYPE、XML 注释、CDATA、活动域（含 DDEAUTO 等）及任意 `*Change` 修订；
  - 仅接受常规小写 `w:` 元素 QName，拒绝 Unicode/大写/其他前缀及默认前缀，防止文本透传；
  - 拒绝 `sym`、`noBreakHyphen`、`softHyphen` 等不能进入文字预览的可见特殊元素；
  - 非正文故事部件含可见文字时明确返回 400；
  - 标准 `<?xml ...?>` 声明、普通 `w:t`、合法换行/TAB/补充平面字符不受影响。
- `values`、`parties` 和模板文字统一拒绝非法 XML 控制字符与孤立代理项。
- 多角色槽位（包括无分隔及“及”连接）禁止 `parties[row]` 整段替换；直接 Word API 同样拒绝，单角色单处前缀的多方身份段能力保留。
- 并发导入只在原子发布 409 竞争点回读同哈希模板并返回 `added:false`，不吞掉损坏文件或其他 IO 错误。
- `textutil` 预期旧 DOC 转换失败映射为 422，不再误报 500。

### 2. 稳定文种与个人风格
- `packages/shared/src/draftingTemplate.ts` 新增 `preserve|withdraw|other` 类型、严格枚举及官方名称/常见副本后缀识别。
- 模板 JSON 持久化 `docType`；旧 JSON 只读兼容，不自动改写；重复导入保留首次类型。
- `POST /api/drafting/templates` 支持律师确认 `docType`，前端提供“按官方模板自动识别/诉中财产保全/撤回起诉/其他文书”。
- `TemplateCenter` 的标题、常用文书、专项核对全部读取 `Item.docType`；所有导出仍需通用人工核对。
- `styleKind`：保全/撤诉使用 `docType`；可识别的其他文种共用；未分类按 `template:<id>` 隔离。
- 自动风格候选仅使用固定通用措辞和结构标签，不再直接收完整案件事实句；结构标签有保留名额。
- 服务端校验顶层 `phrases`、`samples.topic` 和嵌套 `phrases`，敏感内容失败不发布新版本；人工确认仍保留，未标注姓名不宣称可由正则完全识别。
- 作者名册处理坏 JSON、空数组、非法/重复 UUID、active 失效、存储异常及部分持久化；保存/切换作者前处理未保存工作。

### 3. 异步生成、材料和风格状态
- `RevisionOperationGuard` / `runRevisionOperation`：同步防重入、内容与操作双重 token、旧响应失效、旧 `finally` 不误解锁；`StrictMode` effect 重放会重建 guard。
- Fill 生成、AI 修订、Letter compose/rewrite/extract、Batch start/generate/bundle 全部接入对应守卫；慢响应不得下载或覆盖新稿。
- 生成 pending 统一锁定主体、材料、两类风格、修改要求、Presets 和核对框；完成后恢复。
- 空白【　】按槽位前紧邻角色识别，长文本前缀保留长字段语义；多角色行禁止整段 parties，只逐字段填写。
- 证据/参考风格“成功才提交”：失败保留旧候选、勾选、理由和参考选项；材料实际变化、勾选变化、styleKey 变化均使旧理由失效。
- `AbortError` 在 fetch、非 2xx 响应体、Blob 读取阶段均原样返回；其他网络错误脱敏。
- `reqBlob` 保留服务端 `message/status/code/details`，批量逐份展示真实错误。
- `isDraftingDirty` 聚合字段、主体、临时版本、材料、参考选项和个人未保存工作；返回、批量返回、刷新及 Letter 导航均使用。
- Letter 保存按独立 session 捕获 ID/version/代际，旧正文只能写原 ID；新稿使用完整 `isBlankLetter` 基线，非空 recipient/facts/金额等不会被误判已保存。
- Word/历史覆盖层只隐藏而不卸载有状态子树；`operationLocked` 统一 Word 排版、下载和相关 AI 操作。

## 三、修改文件清单（按模块）

### Layer 0 / shared
- `packages/shared/src/draftingTemplate.ts`、`personalStyle.ts`、`index.ts`。
- `apps/server/src/businessControlImport.ts`：复用单遍 XML 解码。
- `apps/web/src/api/client.ts`：统一请求、Blob 与 AbortError 语义。

### 模块 7 后端
- `apps/server/src/modules/drafting/templates.ts`、`xmlText.ts`、`templateRoutes.ts`、`styleLibrary.ts`。
- 测试：`templateCenter.test.ts`、`templateRoutes.test.ts`、`draftingTemplate.test.ts`、`sharedPersonalStyle.test.ts`、`styleLibrary.test.ts`、`styleRoutes.test.ts`、`businessControlImport.test.ts`。

### 模块 7 前端
- `TemplateCenter.tsx`、`LetterWorkspace.tsx`、`BatchWorkspace.tsx`、`EvidencePanel.tsx`、`ReferenceStyle.tsx`、`PersonalStyle.tsx`、`Revision.tsx`、`DraftAudit.tsx`、`WordCopy.tsx`。
- `api/templateCenter.ts`、`api/drafting.ts`、`api/personalStyle.ts`。
- `templateCenter.ts`、`templateEvidence.ts`、`revision.ts`、`drafting.ts`、`draftBatch.ts`、`personalStyle.ts`、`referenceStyle.ts`、`styleAuthors.ts` 及对应测试。
- `TopBar.tsx` 保留原模块七入口，无 V5 布局回退。

### 合并保留
- 保留 PR #10 全部 14 个原始提交及本轮 RED/GREEN 修复提交。
- 合并时保留 main 的 `docs/ALIYUN_TEAM_COLLAB_SPEC.md` v1.3 与备份清单，未启动阿里云迁移。

## 四、新增/变更接口与兼容边界

- `GET /api/drafting/templates`：返回项新增必需 `docType`。
- `POST /api/drafting/templates?category=...&docType=...`：支持严格 `docType`；省略时仅可靠识别官方保全/撤诉名称，其余为 `other`。
- `POST /api/drafting/templates/:id/word`：复用全部模板安全校验和多角色拒绝；非法输入返回 400。
- `POST /api/drafting/styles/save`：新增服务端脱敏约束；`POST /api/drafting/styles/legacy` 预期转换失败返回 422。
- 前端 `templateCenter.add(file, category, confirmedDocType?)`、`reqBlob()` 为新增内部契约。
- 无数据库 schema 变更，无 OCR、模型网关、SuperDoc、金助理配置变更。

**保守兼容边界**：复杂 `mc:`/绘图类合法模板、非小写 `w:` 前缀、CDATA、XML 注释、活动域、含可见文字的页眉页脚脚注等会被拒绝；需在 Word 中清理/另存后再导入。自动脱敏不替代律师人工核对。

## 五、已实测项

### 自动化与复审
- 最终合并候选执行 `pnpm build && pnpm test:all`：
  - 服务端：**642/642 pass**；
  - Web：**209/209 pass**；
  - Legal MCP：**4/4 pass**；
  - Python 委托生成器：**140/140 OK**；
  - 执行计算表：**1/1 pass**。
- 合计 **996 项通过，0 失败，0 跳过**。
- 多轮独立复审已关闭：XML 前缀/CDATA/特殊字符、docType、风格脱敏、多角色、StrictMode、状态保活、保存代际、styleKey、operationLocked 等问题。
- `git diff --check` 通过；仅有既有 Vite 大包与 JSZip 混合导入警告。

### 隔离浏览器（开发模式 + StrictMode，合成数据）
- 通过临时台账 API 初始化，未接触正式案卷、真实坚果云或真实模型。
- 导入合成 DOCX 并进入模板填写页，StrictMode 下可正常生成。
- 仅粘贴材料时返回触发确认；取消后材料保留。
- 实际触发 Word 下载事件；同接口生成文件经 Python XML 解析确认主体、合成事实及“内部草稿”标记均存在。
- Word 排版往返后主体、事实、材料摘录、通用核对状态完整保留。
- 人工延迟 Word 请求时，主体/材料/风格/核对框均禁用；响应完成后恢复，无永久 locked。

### main 3090 发布核验
- `pnpm build` 通过。
- 旧进程已停止并由 main 新构建重启。
- `GET /api/health`：`ok:true`，`storageRoot:/Volumes/external 4t/自研harness`，`engine:dsh`，`model:qwen3.8-flash`。
- 首页引用最新资源：`assets/index-gq0khLSC.js`。

## 六、未测项与遗留边界

- 未在 Microsoft Word/WPS 中对复杂模板做真实排版、页眉页脚和字体兼容验收；本轮使用 XML 对抗样本、Mammoth/标准 XML 回读及合成 DOCX。
- 未在浏览器中实测复杂保存代际时序、风格在途完成竞态及 ZIP 打包下载；这些路径已有 deferred/纯状态自动化覆盖，仍建议后续补浏览器矩阵。
- 未调用真实模型评估起草/审校质量，未使用真实案卷或真实双机同步。
- 个人风格未标注姓名仍须人工确认，不能将现有规则视为完整中文 NER。

## 七、下一步建议

1. 按 v0.149 计划整合 mod3 与最新 V5，并修复缓存、outbox、案件移除和团队待办写保护。
2. 模块七后续补充真实 Word/WPS 模板兼容样本及 Letter/ZIP 浏览器矩阵。
3. 阿里云协同 Spec 当前仍是独立待实施方案，不与本轮模块七或后续 mod3 修复混为一谈。
