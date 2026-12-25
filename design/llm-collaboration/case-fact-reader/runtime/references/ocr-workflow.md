# OCR 与有效文本

正式工作顺序与 `workflow.md`／`extraction-rules.md` 一致：① 页内事项登记（逐张单据最小粒度）→ ② 原子命题提炼（自然语言＋逐字原文＋定位）→ ③ 仅填写适用核心结构化字段 → ④ 机器校验（原文命中、金额日期规范化、金额大小写冲突、同编号候选、待核保留）→ ⑤ 独立语义复核 → ⑥ 渲染、复核、封存。

## 一、路由

只处理 routes.json 标记为 OCR 或 visual_review 的材料或页面。可读文本不重复 OCR；混合 PDF 逐页处理。`native_text` 只表示文字层基本可用，不等于关键字段已经核准。合同签署、票据、聊天、手写、企业登记及多图页面即使存在文字层，也应进入 `visual_review`。ZIP、音视频、EML／MSG、加密、损坏和未知格式不得进入 OCR。

## 二、转换

OCR 主链来源于原套件 PaddleOCR 流程，入口为 `scripts/ocr/convert.py`；依赖清单见 `scripts/ocr/requirements.txt`（`httpx` 用于云调用，`pypdfium2` 用于 PDF 页数／拆分，`Pillow` 仅用于高倍裁切工具），环境变量以脚本帮助与 `scripts/ocr/lib.py` 为准。真实调用会向外部服务上传案件材料，必须由用户明确授权；未授权时脚本在读取配置或发起请求前停止：

干净环境验收前，在技能根目录同时安装主流程与 OCR 依赖（两份清单缺一不可；仅安装 OCR 清单不会安装 `pypdf`、`PyYAML`、`openpyxl` 等主流程／测试依赖）：

```bash
python -m pip install -r requirements.txt
python -m pip install -r scripts/ocr/requirements.txt
```

```bash
LEGAL_FACT_EXTERNAL_OCR_AUTHORIZED=1 LEGAL_FACT_CASE_ROOT="<案件根目录>" python scripts/ocr/convert.py "<原件.pdf或图片>" --output "<原始OCR.md>"
```

默认归档为 `<案件根目录>/artifacts/ocr-archive/`。未设置有效案件目录且不能从原件路径识别案件、或归档目标位于技能目录时，必须停止；只有显式 `--no-archive` 才跳过归档，但仍须自行保证产物不写入技能目录。轮询覆盖 `done`、`failed` 与总时限超时；需要外部 OCR 服务而环境未配置、未授权、超时或失败时，如实记录异常（失败归档写入 `error.json`／`metadata.json`，进程返回非零），不得伪造成果；`--retries` 只对失败批次重试，不改变该边界。可直接看图时也必须遵守同样的来源和核读纪律。

## 三、修正与核读

1. 原件只读；原始 OCR、修正账本、有效文本分别保存。
2. 候选修正不得直接进入有效文本；多引擎一致不等于原件确认。
3. 日期、金额、主体、编号、账号、签名、印章和手写内容按风险回原件核读。金额必须同时核对小写数字与中文大写（如“404,372.83／肆拾万肆仟叁佰柒拾贰元捌角叁分”），并对照上下文、成对单据或相邻流水交叉核验；大小写或上下文不一致时保留冲突并标 `contested`／待核，不得猜改。高风险字段进入确定态须有字段级核验记录；必要字段须记录独立二次核读/等效视觉证据与一致/分歧裁决（`first_read`/`second_read`/`agree`/`evidence_ref` 等），并记录两种不同的核验方法 `first_method`/`second_method`（如局部放大视觉阅读与本地离线 OCR 交叉核验，可选 `ocr_text`/`ocr_confidence`；方法缺失或相同拒绝；本地 OCR 不上传不联网）。整页 checked 不足以支持 `original_checked`。记录须可抽查，同一来源形式化自我确认不得替代独立核读。
4. 低清、冲突、手写、遮挡或关键字段存疑时，高分辨率重渲染并局部核读；先登记页内材料／单据清单（最小粒度：有独立编号的收据／回单／发票逐张登记，重复展示同编号单据单独登记，聊天中独立单据照片逐张登记，禁止合并为“一组照片”），再逐单据、逐字段处理，不得以整页低清为由放弃可辨认单据，也不要以低清图简单放大冒充新增信息。
4a. 同编号且同照片 = `duplicate` + confirmed `duplicates`；同编号不同照片 = candidate 待正式复核确认（`stage_runner.py review-relation`）；同金额／同日期／同措辞只生成候选，不自动 confirmed。
4b. 手写收据、表格、协议书看不清时保留 `pending_verification` 与可辨认编号／类型，不编造金额或日期；已提取的手写金额在原件视觉复核前只作待核／候选，不得直接作为确定性展示值或基准正确值。
5. 核读记录按页保存 `status=checked`；字段状态区分 `source_matched`、`corrected_after_visual_review`、`unresolved`。只有已 checked 的视觉核读页才能核销对应处理项，未核页保持 pending／partial。
6. 标识串不得仅凭上下文、字典或统计推改。
7. 手写或遮挡仍不能确认时保留待核，不进入确定性数字事实。覆盖事项标注材料形态 `source_form`（printed/handwritten/photograph/screenshot/mixed/unknown）；手写/照片/低清/未核读默认走待核分支（`pending_verification` + `reading_status=unresolved` + `proof_scope=underlying_fact_pending` + `presentation=retained_not_displayed`），无字段级核验记录不得标 `extracted`/`original_checked`；模板不默认确定态，先用 `draft-template` 与 `draft-preflight` 核对。聊天内嵌入的每张照片/收据须逐张裁剪核读与建项，禁止照片组合并事项；有可见印刷编号须转录至有效文本与事项 locator/reason；本地环境若已安装离线 OCR 工具可作交叉核验辅助（不联网不上传不新增必装依赖）。
8. 原件本身的金额矛盾或日期错误不得改成“正确值”。

可使用：

```bash
python scripts/ocr/page_index.py "<逐页锚定有效文本.md>" --include-header
python scripts/ocr/postcheck.py --help
python scripts/ocr/cross_check.py --help
```

高分辨率重渲染与局部裁切（需 `pypdfium2` 与 `Pillow`；裁切后重读仍须外部 OCR 授权与案件上下文）：

```bash
python scripts/ocr/high_dpi_crop.py "<原件.pdf>" --pages <页> --dpi 600 --out "<裁切目录>"
```

离线自检使用 `python scripts/ocr/smoke_test.py`（默认只检查依赖与 done／failed／超时状态机，不读取凭据、不发起网络请求）。

页码读不出时如实记录，不按规律补齐；同时区分 PDF 页序和件内印刷页码。

## 四、回写批次

通过 `stage_runner.py import-text` 同时导入有效文本、核读记录、原始 OCR 和修正账本。混合 PDF 必须保留所有待处理页的 `PDF页序 Pn` 锚点；Office 嵌图必须逐项保留 `OCR_ITEM Ennnn` 锚点。缺页、漏项或仍有待 OCR 占位符时不得标为完成。

导入后只使该材料依赖的 Q／F／R 及人物名称、角色来源失效，未受影响事实继续保留；重新划分受影响内容块并校验来源摘要，不得只替换文本。重新生成投影并再次语义复核后才可发布。

OCR 质量只决定文本能否供事实提取，不决定材料内容真实或证据被采信。
