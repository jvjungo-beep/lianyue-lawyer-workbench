# 输出结构说明

本技能的 OCR 入口为 `scripts/ocr/convert.py`：生成 Markdown，并把结构化结果写入 archive。
内部接口 `scripts/ocr/lib.py` 对接官方 v2 Job API 并返回稳定 JSON envelope。

## 页锚点与页级字段（v2.1.0 新增）

**页维度是定位的唯一依据，务必在此取用，不要从合并文本或外部清单推算。** PDF 页序与件内页码（页脚印刷页码）分属两套口径，各自取用、不得互相冒充（件内页码用 `scripts/ocr/page_index.py` 读）。

- **页锚点**：主产出 Markdown 中，每页之前有一行 `<!-- ===== PDF页序 P{n} ===== -->`（HTML 注释）。`n` 为该页在**输入 PDF 中的绝对页序**（1 起），不是批次内序号。默认开启，`--no-page-anchors` 关闭。
- **页级权威来源**：`archive/<归档>/batches/batch_00N_<label>.json` 的
  `result.result.layoutParsingResults` —— **数组一项即一页**，顺序与 `label` 标注的页码区间一致。
  注意 `markdown` 字段是 **dict**（取 `["text"]`），不是字符串。
- **批次页范围**：批文件名中的 `label`（如 `1-100`、`101-123`）即该批的绝对页码区间；`output/result.json` 的 `batches[].label`／`batches[].pages` 同值。
- **`metadata.json` 新增字段**：`total_pages`（PDF 总页数）、`processed_pages`（本次处理页数，受 `--pages` 影响）、`selected_pages`、`pages_extracted`（实际锚定页数，**应与 `processed_pages` 相等**，不等即丢页）、`page_anchors`、`batches[{index,label,page_numbers,page_count}]`、`normalize`（纠错摘要）。
- **页码先行读取（`scripts/ocr/page_index.py`，纯标准库）**：逐页读**件内页码**——页脚三方位（左下方／中间下方／右下方；页脚无页码者可 `--include-header` 另扫页眉），有归档时按本节的块级坐标 `block_bbox` 判方位。产物 `_page_index.md`（索引表：PDF页序｜件内页码｜页脚位置｜读法｜结论）与 `_page_index.json`（含序列单调性、待核页）。**件内页码与事件时间同为事实定位索引**；读不出写「无」、不按规律补位，序列逆序报为错页线索。
- **纠错产物（双份并存）**：`<name>.md` 为原件；`<name>.normalized.md` 为纠错后文本；`_corrections.json` 为机器可读留痕；`_corrections.md` 为人读报告。字段见 `scripts/ocr/normalize_ocr.py` 的 `Recorder.add()`。

> **注意**：不得把“扫描件页序”当作“原件页码”。两套页码必须分别记录；页序连续不等于件内页码连续，引用前须回原件核对。

## 〇、底层协议：官方 v2 Job API

自 v2.0.0 起，本技能对接官方异步 Job API（`POST /api/v2/ocr/jobs`），流程为：

1. **提交任务**：本地文件走 multipart（`model` + `optionalPayload` + `file`），URL 走 JSON（`fileUrl` + `model` + `optionalPayload`），认证头 `Authorization: bearer <token>`
2. **轮询状态**：`GET /jobs/{jobId}`，状态依次为 `pending` → `running` → `done` / `failed`，`running` 期间可读取 `data.extractProgress.{totalPages, extractedPages}`
3. **下载结果**：`done` 后从 `data.resultUrl.jsonUrl` 下载 **JSONL**，每行结构：

```json
{
  "result": {
    "layoutParsingResults": [
      {
        "markdown": { "text": "...", "images": { "img/1.png": "https://..." } },
        "outputImages": { "可视化图名": "https://..." },
        "prunedResult": { "...": "坐标、分类、置信度等结构化版面信息" }
      }
    ]
  }
}
```

lib.py 将 JSONL 所有行合并为兼容旧版的 envelope：`{"errorCode": 0, "result": {"layoutParsingResults": [...]}}`，
因此上层解析逻辑（`extract_markdown_and_images`、`convert.py`）无需感知 v2 协议差异。

## 一、`lib.parse_document()` 输出结构

`lib.parse_document()` 是内部调用接口（无独立 CLI），返回统一包装：

```json
{
  "ok": true,
  "text": "从所有页面拼接出的 Markdown 文本",
  "result": { "errorCode": 0, "result": { "...": "原始接口结果" } },
  "error": null
}
```

失败时：

```json
{
  "ok": false,
  "text": "",
  "result": null,
  "error": {
    "code": "CONFIG_ERROR | INPUT_ERROR | API_ERROR",
    "message": "可直接展示给用户的错误信息"
  }
}
```

重点字段：

- `text`：由 `result.result.layoutParsingResults[*].markdown.text` 拼接而成
- `result.result.layoutParsingResults[*].markdown.images`：页面内图片资源
- `result.result.layoutParsingResults[*].prunedResult`：坐标、分类、置信度等结构化版面信息

## 二、`convert.py` 的 archive 结构

`convert.py` 是高层入口，默认生成 Markdown 并写入当前案件的 `artifacts/ocr-archive/`。案件根目录由 `LEGAL_FACT_CASE_ROOT` 指定，或从案件内原件路径识别；不得默认写入技能安装目录。

归档目录示例（相对于案件根目录）：

```text
artifacts/ocr-archive/
└── 20260405_153000_某案卷宗/
    ├── input/
    │   └── 某案卷宗.pdf
    ├── output/
    │   ├── result.md
    │   ├── result.json
    │   └── images/
    ├── batches/
    │   ├── batch_001_1-40.json
    │   └── batch_002_41-67.json
    └── metadata.json
```

### `output/result.json`

这是高层工作流的汇总文件，包含：

- 输入文件基本信息
- 处理模式（单次 / 自动分批）
- 提取出的全文 Markdown
- 输出图片列表
- 各批次摘要

示例：

```json
{
  "ok": true,
  "source": {
    "path": "/path/to/file.pdf",
    "name": "file.pdf",
    "sha256": "..."
  },
  "processing": {
    "mode": "batched",
    "batch_count": 2,
    "total_pages": 67,
    "processed_pages": 67,
    "selected_pages": "1-67"
  },
  "text": "最终合并后的 Markdown",
  "images": [],
  "batches": [
    {
      "index": 1,
      "label": "1-40",
      "text_length": 12345,
      "image_count": 2
    }
  ]
}
```

### `batches/*.json`

每个批次对应一个底层 envelope，便于排查：

- 哪一批 OCR 异常
- 哪一批版面错乱
- 某页的 `prunedResult` 是否需要单独读取

### `metadata.json`

记录：

- 处理时间
- provider 名称
- 关键配置
- Markdown 输出路径
- 图片目录路径

## 三、建议读取顺序

如果只是要最终文本：

1. 读取 `output/result.md`

如果需要排查 OCR 质量：

1. 读取 `output/result.json`
2. 再按需读取 `batches/*.json`

如果需要提取表格、坐标、阅读顺序：

1. 读取归档 `batches/*.json` 的 `result.result.layoutParsingResults[*].prunedResult`
