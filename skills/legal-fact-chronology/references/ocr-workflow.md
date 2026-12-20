# OCR 与有效文本

## 一、路由

只处理 routes.json 标记为 OCR 的材料或页面。可读文本不重复 OCR；混合 PDF 逐页处理。ZIP、音视频、EML／MSG、加密、损坏和未知格式不得进入 OCR。

## 二、转换

**工作台部署（v0.140 起）**：本仓库副本已移除原套件 `scripts/ocr/`（PaddleOCR 子流程）。工作台内 OCR 只允许走 `apps/server/src/documentAccess.ts` 的 `parseDocumentForFactExtraction` → `parseDocumentForUse('factExtraction', { forceMineru: true, allowVision: false })` → `parsePdfWithMineru()`（内置 PRO 4000 当前 OCR）。

- 不新增 OCR 供应商，不调用 PaddleOCR，不传 `model`/`engine`/`tier`/`ocr_mode`；沿用 `mineruQueue` 同 Key 串行与单 PDF ≤20MiB 限制。
- 事实提炼入口默认强制 OCR，不复用可能乱码的旧文字层；预览、登记和重解析仍为零 OCR/视觉外呼。
- 未配置密钥、隐私模式禁用云端、超时、缺页或 OCR 失败时必须明确报错并停止，不写伪成功，不把旧文字层冒充 OCR 文本。
- 成功后的逐页 Markdown 必须拼成 `<!-- ===== PDF页序 Pn ===== -->` 锚点有效文本，并经 `stage_runner.py import-text` 写入当前批次修订；`workbench-meta.json` 记录 OCR 方法、页数与锚点数。

## 三、修正与核读

1. 原件只读；原始 OCR、修正账本、有效文本分别保存。
2. 候选修正不得直接进入有效文本；多引擎一致不等于原件确认。
3. 日期、金额、主体、编号、签名、印章和手写内容按风险回原件核读。
4. 低清、冲突、手写、遮挡或关键字段存疑时，高分辨率重渲染并局部核读；不要以低清图简单放大冒充新增信息。
5. 标识串不得仅凭上下文、字典或统计推改。
6. 手写或遮挡仍不能确认时保留待核，不进入确定性数字事实。
7. 原件本身的金额矛盾或日期错误不得改成“正确值”。

原 `page_index.py` / `postcheck.py` / `cross_check.py` 未随工作台版分发。页码以 PRO 4000 返回的逐页任务物理页序为准；缺失或重复锚点直接拒绝导入。页码读不出时如实记录，不按规律补齐；同时区分 PDF 页序和件内印刷页码。原 PaddleOCR 修正/核读脚本的离线验收已不适用于工作台。

## 四、回写批次

通过 `stage_runner.py import-text` 同时导入有效文本、核读记录、原始 OCR 和修正账本。混合 PDF 必须保留所有待处理页的 `PDF页序 Pn` 锚点；Office 嵌图必须逐项保留 `OCR_ITEM Ennnn` 锚点。缺页、漏项或仍有待 OCR 占位符时不得标为完成。

导入后只使该材料依赖的 Q／F／R 及人物名称、角色来源失效，未受影响事实继续保留；重新划分受影响内容块并校验来源摘要，不得只替换文本。重新生成投影并再次语义复核后才可发布。

OCR 质量只决定文本能否供事实提取，不决定材料内容真实或证据被采信。
