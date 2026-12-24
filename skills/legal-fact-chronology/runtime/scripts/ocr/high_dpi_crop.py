#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.9"
# dependencies = [
#   "pypdfium2>=4.30.0",
#   "pillow>=10.0.0",
# ]
# ///

"""高倍裁切件作业法（工具化）：按墨迹定位文本行 → 按带裁切 → 可选交本技能重读。

对应 `references/OCR修正方法论.md` 第五节：四阶「回原件核读」的可复制操作。

为什么不能固定坐标裁切：**每页扫描件的纵向偏移不同**（实测 16 件固定裁切中 5 件切空）。
正确顺序是"先按墨迹找出文本行，再按行裁切"。

用法：
  # 1) 只列出各页文本带（pt，自页面顶端计）
  python scripts/ocr/high_dpi_crop.py <file.pdf> --pages 85 --list

  # 2) 按带裁切（默认裁所有带，每带一张图）
  python scripts/ocr/high_dpi_crop.py <file.pdf> --pages 85 --dpi 600 --out crops

  # 3) 只裁指定纵区间（pt，自顶端计；用于已知行位置的复核）
  python scripts/ocr/high_dpi_crop.py <file.pdf> --pages 84,85 --y-range 288:310 --dpi 1200 --out crops

  # 4) 裁切后直接交 convert.py 重读（机器第二通道）
  python scripts/ocr/high_dpi_crop.py <file.pdf> --pages 85 --dpi 600 --out crops --ocr

  # 5) 关键词定位（2.4.4 新增，免人工试切）：按归档的块级坐标直接定位该行
  python scripts/ocr/high_dpi_crop.py <file.pdf> --pages 85 --keyword 单据编号 \
      --archive "<归档目录>" --dpi 1200 --out crops
  python scripts/ocr/high_dpi_crop.py <file.pdf> --pages 85 --keyword 单据编号 --blocks <batch_xxx.json>
  python scripts/ocr/high_dpi_crop.py <file.pdf> --pages 85 --keyword 备注 --archive <归档> --pick 2

产出：`<out>/P###_band##.png`（或 `_y####-####.png`、`_kw##.png`）＋ `_crop_manifest.json`（页／带／pt 区间／文件）。
退出码：0 正常；1 有未完成项（`--ocr` 重读失败）；2 参数或输入错误；3 缺少依赖。

关键词定位（--keyword）的前提与边界：
  · 坐标来自**归档批次 JSON 的块级坐标**（`prunedResult.parsing_res_list[*].block_bbox`，坐标为渲染图像素）；
    像素→pt 的换算比例由该页归档的 `width/height` 与 PDF 页面尺寸**实时求出**（不写死 2 px/pt），
    两者纵横比不符时告警（说明归档与 PDF 可能不是同一次转换）。
  · 命中多处时**不猜**：全部列出并要求 `--pick N`；一处未命中时不臆造坐标，改为提示用 `--list` 人工定位。
"""
from __future__ import annotations

import argparse
import json
import os
import re
import subprocess
import sys
from datetime import datetime
from pathlib import Path

DEFAULT_DPI = 600
DEFAULT_DARK = 160          # 灰度阈值：< 该值视为墨迹
DEFAULT_MIN_DARK = 3        # 一行的墨迹像素数下限（低于此视为噪声）
DEFAULT_PAD = 2.0           # 裁切时上下各留白（pt）


def require_libs():
    try:
        import pypdfium2 as pdfium  # noqa: F401
    except ImportError:
        print("缺少依赖 pypdfium2。请用 `python scripts/ocr/high_dpi_crop.py ...` 运行，"
              "或先安装：python -m pip install pypdfium2 pillow", file=sys.stderr)
        raise SystemExit(3)
    try:
        from PIL import Image  # noqa: F401
    except ImportError:
        print("缺少依赖 pillow。请用 `python scripts/ocr/high_dpi_crop.py ...` 运行，"
              "或先安装：python -m pip install pypdfium2 pillow", file=sys.stderr)
        raise SystemExit(3)
    import pypdfium2 as pdfium
    from PIL import Image
    return pdfium, Image


def parse_pages(spec: str | None, total: int) -> list[int]:
    """1-based 页码表达式：'3'、'1-3'、'1,5,7-9'；None 表示全部。"""
    if not spec:
        return list(range(1, total + 1))
    out: list[int] = []
    for chunk in spec.replace("，", ",").split(","):
        chunk = chunk.strip()
        if not chunk:
            continue
        try:
            if "-" in chunk:
                start, _, end = chunk.partition("-")
                a, b = int(start), int(end)
                out.extend(range(a, b + 1))
            else:
                out.append(int(chunk))
        except ValueError as error:  # P3 B-7：不得让 int() 回溯逃逸成"退出码 1 的内部错"
            raise ValueError("非法页码片段：%r" % chunk) from error
    return [p for p in dict.fromkeys(out) if 1 <= p <= total]


def validate_pages_spec(spec: str | None) -> str | None:
    """**只查语法**（不需要页数）：合法返回 None，非法返回错误说明。

    2026-09-27 新增（P3 B-7）：原实现把 `--pages` 的解析放在**打开 PDF 之后**且无兜底，
    于是 `--pages 3-` 会抛未捕获的 ValueError → 回溯 + 退出码 1（违反脚本自述的
    「2 = 参数或输入错误」）。现在主流程在读任何依赖与打开文件**之前**先查语法，fail fast。
    """
    if not spec or not spec.strip():
        return None
    for chunk in spec.replace("，", ",").split(","):
        chunk = chunk.strip()
        if not chunk:
            continue
        if "-" in chunk:
            start, _, end = chunk.partition("-")
            if not start.isdigit() or not end.isdigit():
                return "非法页码区间：%r（应形如 3 或 1-3）" % chunk
            if int(start) > int(end):
                return "区间起止颠倒：%r" % chunk
        elif not chunk.isdigit():
            return "非法页码：%r（应形如 3 或 1-3）" % chunk
    return None


def render_band_image(page, Image, top_pt: float, bottom_pt: float, dpi: float):
    """按 pt 区间（自页面顶端计）渲染裁切件。

    注意 pypdfium2 的 `render(crop=...)` 语义是**裁掉量**（left, bottom, right, top），
    不是绝对坐标（实测：传绝对坐标会抛 "Crop exceeds page dimensions"）。故此处换算为裁掉量。
    """
    width_pt, height_pt = page.get_size()
    top = min(max(0.0, float(top_pt)), height_pt - 1.0)
    bottom = min(max(top + 1.0, float(bottom_pt)), height_pt)
    crop = (0.0, height_pt - bottom, 0.0, top)
    bitmap = page.render(scale=dpi / 72.0, crop=crop)
    return bitmap.to_pil().convert("RGB")


# ------------------------------------------------- 关键词定位（归档块级坐标，2.4.4）

BATCH_LABEL_RE = re.compile(r"^batch_\d+_(.+)$")
DEFAULT_PX_PER_PT = 2.0     # 归档渲染图约 144 dpi；仅在归档缺 width/height 时兜底，且会告警


def expand_page_label(label: str) -> list[int] | None:
    """把批次文件名中的页码标签展开为页码列表：'1-100' → [1..100]；失败返回 None。"""
    numbers: list[int] = []
    for chunk in label.replace("，", ",").split(","):
        chunk = chunk.strip()
        if not chunk:
            continue
        try:
            if "-" in chunk:
                start, _, end = chunk.partition("-")
                numbers.extend(range(int(start), int(end) + 1))
            else:
                numbers.append(int(chunk))
        except ValueError:
            return None
    return numbers or None


POSITIONAL_LABELS = ("all-pages", "none")


def _layout_page_count(json_path: Path) -> int:
    """该批次 JSON 实际含几页（`layoutParsingResults` 长度）。"""
    try:
        data = json.loads(json_path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError):
        return 0
    results = data.get("result", {}).get("result", {}).get("layoutParsingResults") or []
    return len(results) if isinstance(results, list) else 0


def build_page_index(archive_dir: str | None, blocks_path: str | None) -> dict[int, tuple[Path, int]]:
    """建立「PDF 页序 → （批次 JSON, 批内序号）」。

    `--archive` 读其 `batches/*.json`；`--blocks` 视为单一批次（页码自 1 起顺序展开）。
    批内序号按文件名页码标签的位置推算——标签由 `format_pages_compact()` 生成，
    与接口返回的页顺序一一对应。

    2026-09-27 修正（P0 B-1，与 `page_index.build_archive_index` 同口径）：
    ①单批（含 `--blocks` 单文件、以及 `convert.py` 的 `all-pages` 全量件）在文件名不含页码时，
    按**批内位置**推页序（第 k 个结果 = 第 k 页）——原实现直接跳过该批，使 `--keyword --archive`
    这一「免人工试切」路径在最常见的件形态上不可用；
    ②**多批**归档中若出现无法映射的批次，一律**报错**，不再只打印提示后静默跳过
    （静默跳过会让该页的块级坐标定位悄悄失效）。
    """
    files: list[Path] = []
    if blocks_path:
        path = Path(blocks_path).expanduser()
        if not path.is_file():
            raise ValueError("--blocks 指向的文件不存在：%s" % path)
        files = [path]
    else:
        batch_dir = Path(archive_dir).expanduser() / "batches"
        if not batch_dir.is_dir():
            raise ValueError("--archive 下没有 batches/ 目录：%s\n"
                             "      （该归档可能未保留批次 JSON；无法定位块级坐标，请改用 --list 人工定位）"
                             % batch_dir)
        files = sorted(batch_dir.glob("batch_*.json"))
        if not files:
            raise ValueError("--archive 下 batches/ 内没有 batch_*.json：%s" % batch_dir)

    index: dict[int, tuple[Path, int]] = {}
    unmapped: list[str] = []
    single = len(files) == 1
    for path in files:
        match = BATCH_LABEL_RE.match(path.stem)
        label = match.group(1) if match else ""
        pages_of_batch = expand_page_label(label) if label else None
        if pages_of_batch is None and single:
            count = _layout_page_count(path)
            pages_of_batch = list(range(1, count + 1)) if count else None
        if not pages_of_batch:
            unmapped.append(path.name)
            continue
        for position, page_no in enumerate(pages_of_batch):
            index.setdefault(page_no, (path, position))
    if unmapped:
        raise ValueError(
            "批次文件名无法推得页码：%s\n"
            "      （多批归档不得按位置猜页序；请确认批次标签为 `<起>-<止>` 形态）"
            % "、".join(sorted(unmapped))
        )
    if not index and archive_dir:
        index = _index_from_metadata(Path(archive_dir), files)
        if index:
            print("提示：批次文件名无页码标签，已按归档 metadata.json 的 batches[].pages 映射页码"
                  "（P1-5b）", file=sys.stderr)
    if not index:
        raise ValueError("未能从批次文件名或归档 metadata.json 推得任何页码，无法定位")
    return index


def _index_from_metadata(archive_dir: Path, files: list[Path]) -> dict[int, tuple[Path, int]]:
    """页码索引兜底（P1-5b）：从归档 `metadata.json` 的 `batches[].pages` 读页码。

    单批全量归档的批文件名是 `batch_001_all-pages.json`（**无页码标签**），原实现据此判
    "未能从批次文件名推得任何页码"；而 `metadata.json` **逐批记录了页码**，据此即可映射。
    """
    metadata_path = Path(archive_dir).expanduser() / "metadata.json"
    if not metadata_path.is_file():
        return {}
    try:
        metadata = json.loads(metadata_path.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return {}
    ordered = sorted(files)
    index: dict[int, tuple[Path, int]] = {}
    for position, batch in enumerate(metadata.get("batches") or []):
        if position >= len(ordered) or not isinstance(batch, dict):
            break
        for offset, page_no in enumerate(batch.get("pages") or batch.get("page_numbers") or []):
            try:
                index.setdefault(int(page_no), (ordered[position], offset))
            except (TypeError, ValueError):
                continue
    return index


def load_pruned_result(json_path: Path, local_index: int) -> dict | None:
    """读取批次 JSON 中第 local_index 页的 prunedResult（含 width/height 与块级坐标）。"""
    try:
        data = json.loads(json_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise ValueError("批次 JSON 读取失败：%s（%s）" % (json_path, error)) from error
    results = data.get("result", {}).get("result", {}).get("layoutParsingResults") or []
    if local_index < 0 or local_index >= len(results):
        return None
    pruned = results[local_index].get("prunedResult")
    return pruned if isinstance(pruned, dict) else None


def keyword_hits(pruned: dict, keyword: str) -> list[dict]:
    """在该页块级坐标中查找 `block_content` 含关键词的块（保持接口返回顺序）。"""
    hits: list[dict] = []
    for position, block in enumerate(pruned.get("parsing_res_list") or []):
        content = block.get("block_content") or ""
        if keyword and keyword in content:
            hits.append({
                "position": position,
                "label": block.get("block_label") or "",
                "bbox": block.get("block_bbox"),
                "content": content,
            })
    return hits


def bbox_to_pt(bbox, pruned: dict, page_size: tuple[float, float]) -> tuple[float, float]:
    """块级 bbox（渲染图像素）→ (top_pt, bottom_pt)，自页面顶端计。

    比例由归档的 width/height 与 PDF 页面的 pt 尺寸实时求出；归档缺这两个字段时退化为
    2.0 px/pt 并告警（不臆造，但如实标注依据）。
    """
    width_px, height_px = pruned.get("width"), pruned.get("height")
    height_pt = float(page_size[1])
    if isinstance(width_px, (int, float)) and isinstance(height_px, (int, float)) and height_px > 0:
        scale_y = height_pt / float(height_px)
        if width_px:
            scale_x = float(page_size[0]) / float(width_px)
            if abs(scale_x - scale_y) / scale_y > 0.05:
                print("提示：归档渲染图与 PDF 页面纵横比不一致（x %.4f / y %.4f px/pt），"
                      "可能不是同一次转换，裁切坐标可疑" % (scale_x, scale_y), file=sys.stderr)
    else:
        scale_y = DEFAULT_PX_PER_PT
        print("提示：归档缺 width/height，按 %.1f px/pt 兜底换算（建议核对结果）" % scale_y, file=sys.stderr)
    return float(bbox[1]) * scale_y, float(bbox[3]) * scale_y


def describe_blocks(pruned: dict, limit: int = 14) -> None:
    """无命中时打印该页块内容，供人工改用 --list／--y-range 定位。"""
    blocks = pruned.get("parsing_res_list") or []
    print("      该页共 %d 个块，含文字的块如下（前 %d 个）：" % (len(blocks), min(limit, len(blocks))))
    shown = 0
    for block in blocks:
        content = (block.get("block_content") or "").strip()
        if not content:
            continue
        shown += 1
        if shown > limit:
            break
        print("        [%s] %s" % (block.get("block_label"), content[:70].replace("\n", " ")))


def detect_bands(gray, dark_threshold: int, min_dark: int, dpi: float) -> list[tuple[float, float]]:
    """按行统计墨迹像素，归并连续行成"文本带"，返回 [(top_pt, bottom_pt)]（自页面顶端计）。"""
    width, height = gray.size
    pixels = gray.load()
    dark_rows: list[int] = []
    for y in range(height):
        count = 0
        for x in range(0, width, 2):        # 隔列采样，速度优先
            if pixels[x, y] < dark_threshold:
                count += 1
                if count >= min_dark:
                    break
        if count >= min_dark:
            dark_rows.append(y)
    bands: list[tuple[float, float]] = []
    if not dark_rows:
        return bands
    scale = 72.0 / dpi
    start = prev = dark_rows[0]
    gap = max(1, int(round(2 / scale)))     # 间隔 <2pt 视为同一带
    for y in dark_rows[1:]:
        if y - prev > gap:
            bands.append((start * scale, (prev + 1) * scale))
            start = y
        prev = y
    bands.append((start * scale, (prev + 1) * scale))
    return bands


def main() -> int:
    parser = argparse.ArgumentParser(description="高倍裁切件作业法（墨迹定位 + 按带裁切 + 可选重读）")
    parser.add_argument("input_pdf", help="本地 PDF 路径")
    parser.add_argument("--pages",
                        help="页码，如 '3' / '1-3' / '1,5,7-9'；省略为全部"
                             "（乱序输入按**升序**归一，保证页锚点单调）")
    parser.add_argument("--list", action="store_true", help="只列出各页文本带，不裁切")
    parser.add_argument("--y-range", help="只裁该纵区间（pt，自页面顶端计），形如 '288:310'")
    parser.add_argument("--dpi", type=float, default=DEFAULT_DPI, help="裁切 dpi（默认 600；编号栏可用 1200—2000）")
    parser.add_argument("--out", default="crops", help="输出目录（默认 ./crops）")
    parser.add_argument("--pad", type=float, default=DEFAULT_PAD, help="上下留白 pt（默认 2）")
    parser.add_argument("--dark-threshold", type=int, default=DEFAULT_DARK, help="灰度阈值（默认 160）")
    parser.add_argument("--min-dark", type=int, default=DEFAULT_MIN_DARK, help="一行墨迹像素下限（默认 3）")
    parser.add_argument("--merge", action="store_true", help="同页各带纵向拼接为一张")
    parser.add_argument("--ocr", action="store_true", help="裁切后调用本技能 convert.py 重读（机器第二通道）")
    parser.add_argument("--keyword", help="关键词定位：在归档块级坐标中找含该文本的块，按其 bbox 裁切（免人工试切）")
    parser.add_argument("--archive", help="归档目录（读其 batches/*.json 的块级坐标）")
    parser.add_argument("--blocks", help="直接指定批次 JSON 路径（与 --archive 二选一）")
    parser.add_argument("--pick", type=int, help="--keyword 命中多处时选第 N 处（1 起）；不给则不猜、只列出")
    args = parser.parse_args()

    # 2026-09-27 新增（P3 B-7）：**语法校验前移**——在读依赖、开文件之前 fail fast，
    # 退出码 2（参数错），不留回溯。
    spec_error = validate_pages_spec(args.pages)
    if spec_error:
        print("参数错误（--pages）：%s" % spec_error, file=sys.stderr)
        return 2

    pdfium, Image = require_libs()

    source = Path(args.input_pdf).expanduser()
    if not source.is_file():
        print("输入文件不存在：%s" % source, file=sys.stderr)
        return 2

    pdf = pdfium.PdfDocument(str(source))
    total = len(pdf)
    pages = parse_pages(args.pages, total)
    if not pages:
        print("页码表达式未匹配到任何页（共 %d 页）" % total, file=sys.stderr)
        return 2

    y_range = None
    if args.y_range:
        try:
            a, _, b = args.y_range.partition(":")
            y_range = (float(a), float(b))
        except ValueError:
            print("--y-range 格式应为 '上:下'（pt），如 288:310", file=sys.stderr)
            return 2

    out_dir = Path(args.out).expanduser()
    manifest: list[dict] = []
    listed: list[dict] = []

    # ---------------------------------------------- 关键词定位：先把坐标全部定下来
    keyword_plan: dict[int, dict] = {}
    if args.keyword:
        if not args.keyword.strip():
            print("--keyword 不得为空", file=sys.stderr)
            return 2
        if not (args.archive or args.blocks):
            print("--keyword 需要同时给出 --archive <归档目录> 或 --blocks <批次 JSON>；\n"
                  "      没有块级坐标时不臆造坐标（可改用 --list 人工定位）", file=sys.stderr)
            return 2
        if args.pick is not None and args.pick < 1:
            print("--pick 必须 ≥ 1", file=sys.stderr)
            return 2
        try:
            page_index = build_page_index(args.archive, args.blocks)
        except ValueError as error:
            print(str(error), file=sys.stderr)
            return 2

        problems: list[str] = []
        for page_no in pages:
            located = page_index.get(page_no)
            if located is None:
                problems.append("P%03d：归档中找不到该页的批次（归档与 PDF 是否同一次转换？）" % page_no)
                continue
            json_path, local_index = located
            try:
                pruned = load_pruned_result(json_path, local_index)
            except ValueError as error:
                problems.append(str(error))
                continue
            if pruned is None:
                problems.append("P%03d：%s 中无对应页（批内序号 %d 越界）"
                                % (page_no, json_path.name, local_index))
                continue
            if args.list:
                print("P%03d：%d 个块（归档 %s）" % (page_no, len(pruned.get("parsing_res_list") or []), json_path.name))
                describe_blocks(pruned, limit=200)
                continue
            hits = keyword_hits(pruned, args.keyword)
            if not hits:
                print("P%03d：未命中关键词「%s」——不臆造坐标" % (page_no, args.keyword))
                describe_blocks(pruned)
                problems.append("P%03d：关键词未命中" % page_no)
                continue
            if len(hits) > 1 and args.pick is None:
                print("P%03d：命中 %d 处，请用 --pick N 指定要裁哪一处（不猜）" % (page_no, len(hits)))
                for order, hit in enumerate(hits, start=1):
                    print("  [%d] %s bbox=%s｜%s"
                          % (order, hit["label"], hit["bbox"], hit["content"][:70].replace("\n", " ")))
                problems.append("P%03d：命中 %d 处待 --pick 指定" % (page_no, len(hits)))
                continue
            if args.pick is not None and args.pick > len(hits):
                problems.append("P%03d：--pick %d 超出命中数 %d" % (page_no, args.pick, len(hits)))
                continue
            chosen = hits[args.pick - 1] if args.pick is not None else hits[0]
            try:
                top_pt, bottom_pt = bbox_to_pt(chosen["bbox"], pruned, pdf[page_no - 1].get_size())
            except (TypeError, IndexError, ValueError):
                problems.append("P%03d：该块 bbox 不可用（%s），无法定位" % (page_no, chosen["bbox"]))
                continue
            print("P%03d：命中「%s」｜块类型 %s｜bbox(px)=%s → y %.1f:%.1f pt（%s）"
                  % (page_no, args.keyword, chosen["label"], chosen["bbox"],
                     top_pt, bottom_pt, json_path.name))
            print("      块内容：%s" % chosen["content"][:120].replace("\n", " "))
            keyword_plan[page_no] = {
                "top_pt": top_pt, "bottom_pt": bottom_pt,
                "tag": "kw%02d" % chosen["position"],
                "label": chosen["label"], "content": chosen["content"],
            }
        if args.list:
            return 0
        if problems:
            print("\n以下页未能定出唯一裁切区间，本次不产出裁切件（先解决后再跑）：", file=sys.stderr)
            for item in problems:
                print("  · %s" % item, file=sys.stderr)
            return 2

    for page_no in pages:
        page = pdf[page_no - 1]

        if args.keyword:
            plan = keyword_plan[page_no]
            targets: list[tuple[float, float, str]] = [
                (max(0.0, plan["top_pt"] - args.pad), plan["bottom_pt"] + args.pad, plan["tag"])]
        else:
            probe = page.render(scale=100 / 72.0).to_pil().convert("L")
            bands = detect_bands(probe, args.dark_threshold, args.min_dark, 100.0)

            if args.list:
                listed.append({"page": page_no,
                               "bands": [{"top_pt": round(t, 1), "bottom_pt": round(b, 1), "height_pt": round(b - t, 1)}
                                         for t, b in bands]})
                continue

            targets = []
            if y_range:
                targets.append((max(0.0, y_range[0] - args.pad), y_range[1] + args.pad,
                                "y%04d-%04d" % (y_range[0], y_range[1])))
            else:
                for index, (top, bottom) in enumerate(bands, start=1):
                    targets.append((max(0.0, top - args.pad), bottom + args.pad, "band%02d" % index))

        if not targets:
            print("P%03d：未检出文本带（可调 --dark-threshold／--min-dark，或用 --y-range 手工指定）" % page_no)
            continue

        images = []
        for top, bottom, tag in targets:
            image = render_band_image(page, Image, top, bottom, args.dpi)
            images.append(image)
            if args.merge:
                continue
            out_dir.mkdir(parents=True, exist_ok=True)
            name = "P%03d_%s.png" % (page_no, tag)
            path = out_dir / name
            image.save(path)
            entry = {"page": page_no, "band": tag, "top_pt": round(top, 1),
                     "bottom_pt": round(bottom, 1), "dpi": args.dpi,
                     "file": str(path), "width_px": image.width, "height_px": image.height}
            if args.keyword:
                plan = keyword_plan[page_no]
                entry["keyword"] = args.keyword
                entry["block_label"] = plan["label"]
                entry["block_content_head"] = plan["content"][:60]
            manifest.append(entry)

        if args.merge and images:
            out_dir.mkdir(parents=True, exist_ok=True)
            total_h = sum(i.height for i in images)
            sheet = Image.new("RGB", (max(i.width for i in images), total_h), "white")
            y = 0
            for i in images:
                sheet.paste(i, (0, y))
                y += i.height
            path = out_dir / ("P%03d_merged.png" % page_no)
            sheet.save(path)
            manifest.append({"page": page_no, "band": "merged", "dpi": args.dpi,
                             "file": str(path), "width_px": sheet.width, "height_px": sheet.height})

    if args.list:
        print(json.dumps(listed, ensure_ascii=False, indent=2))
        return 0

    if not manifest:
        print("未产出任何裁切件", file=sys.stderr)
        return 2

    out_dir.mkdir(parents=True, exist_ok=True)
    manifest_path = out_dir / "_crop_manifest.json"
    manifest_path.write_text(json.dumps({
        "source": str(source),
        "generated_at": datetime.now().isoformat(timespec="seconds"),
        "dpi": args.dpi,
        "y_range": args.y_range,
        "keyword": args.keyword,
        "blocks": str(args.blocks) if args.blocks else None,
        "archive": str(args.archive) if args.archive else None,
        "crops": manifest,
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    print("裁切完成：%d 件 → %s" % (len(manifest), out_dir))
    print("清单：%s" % manifest_path)

    ocr_failed = False
    if args.ocr:
        script = Path(__file__).resolve().parent / "convert.py"
        if not script.exists():
            print("未找到 convert.py，无法完成第二通道重读", file=sys.stderr)
            return 3
        files = [item["file"] for item in manifest]
        command = [sys.executable, str(script)] + files + [
            "--output", str(out_dir / "OCR"), "--archive-name", "高倍裁切件重读"]
        print("调用 convert.py 重读 %d 件（机器第二通道）…" % len(files))
        completed = subprocess.run(command, capture_output=True, text=True,
                                   encoding="utf-8", errors="replace", cwd=str(script.parent))
        tail = (completed.stdout or "").strip().splitlines()[-3:]
        print("\n".join(tail))
        if completed.returncode != 0:
            # P1-5b：原实现只报"重读返回非零"，子进程的**真实错误被吞掉**（实测因此难以定位：
            # 真因是受限环境无可用临时目录）。现把 stderr 尾部一并打出。
            error_tail = (completed.stderr or "").strip().splitlines()[-6:]
            print("重读返回非零退出码：%d（第二通道未完成，双通道采信不成立）"
                  % completed.returncode, file=sys.stderr)
            for line in error_tail:
                print("  [convert.py] %s" % line, file=sys.stderr)
            ocr_failed = True
    return 1 if ocr_failed else 0


def _configure_stdio() -> None:
    """2026-09-28 修正：CLI 输出不得依赖终端 locale／代码页。

    此前子进程 stdout 编码由 locale 决定（Windows 中文环境实测管道下为 gbk）：同一份代码在
    不同环境写出**不同字节流**，而调用方（含套件自测）按 utf-8 去码，中文输出在断言里变成替换
    字符；GBK 无法编码的 `⚠ ✓ ✗` 更会直接抛 UnicodeEncodeError，把「环境不支持某字形」读成
    「判据不通过」（退出码语义被污染）。

    现统一宣告 **UTF-8 输出契约**；`errors="replace"` 兜底：即使 reconfigure 不可用，也只是把
    不可编码字形降级为 `?`，绝不升级为异常。

    依赖自持：函数内局部 `import sys`（不要求宿主文件已有模块级 `import sys`），
    故本 helper 不改写宿主的 import 段（降低影响面与偏差面）。
    """
    import sys as _sys

    for stream in (_sys.stdout, _sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is not None:
            try:
                reconfigure(encoding="utf-8", errors="replace")
            except (OSError, ValueError):
                pass


if __name__ == "__main__":
    _configure_stdio()
    # 2026-09-28 第二十七批（套件侧就地修订）：**四档退出码兜底**——未捕获异常属
    # “环境或内部错”，须以 **3** 退出；否则 Python 以 1 退出，而 1 在套件约定里是
    # “**校验不过**”（语义错位：调用方与门禁会把“崩溃”读成“判据不通过”）。
    # 套件自有脚本均已有同型兜底，本批补齐交付路径上的内嵌脚本。
    try:
        sys.exit(main())
    except KeyboardInterrupt:
        raise
    except Exception as error:  # noqa: BLE001 —— 统一四档：3＝环境或内部错
        print("内部错误（%s）：%s" % (type(error).__name__, error), file=sys.stderr)
        sys.exit(3)
