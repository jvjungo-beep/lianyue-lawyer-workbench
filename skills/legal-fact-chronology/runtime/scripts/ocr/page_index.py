#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""页码先行读取（页脚页码索引：右下方／左下方／中间下方）。

## 为什么要先读页码

证据卷的**页脚印刷页码**是定位事实与证据的有效索引，与「事情发生的时间」并列。
先把页码读出来，后面的错误页处置、事实来源定位、收发货两侧对照才有稳定的页维度锚点。
页码常见位置为**页脚三方位**：左下方、中间下方、右下方。

## 两种读法

1. **块级坐标读法（首选，须有 OCR 归档）**：`--archive <归档目录>`
   读 `batches/*.json` 的 `prunedResult.parsing_res_list[*].block_bbox`（渲染图像素），
   取**页脚带**（纵向位于页面下部 `--footer-ratio` 内）的块，按横向位置判为左下／中下／右下。
   优点：位置可判、可复核；不受页内其他数字干扰。
2. **文本层读法（退化）**：不给 `--archive` 时，按行取该页末 `--footer-lines` 行作页脚代理，
   位置记「未知（文本层）」。此时**只在整行去掉修饰符后恰为一个纯数字**时采信，从严防误。

## 采信与不猜

- 只认这些形态：`第N页`、`第N页/共M页`、`N / M`、`— N —`、`Page N`、`N 页`、
  以及**通体只有一个数字**的裸页码（如页脚只印「12」）。
- 裸页码从严：整块内容剥去空白、短横、点、括号、全角空格后须恰为 1—4 位数字；
  含「年／月／日／元／万／号／No／编／金额／合计／小计／第…条／…」等一律不认（防与日期、金额、编号混淆）。
- 页码值域 1—2000；`N/M` 形态另要求 M ≤ 5000 且 N ≤ M。
- **绝不臆造**：读不出就写「无」或「无法标定」，不按页码规律补位。
- **对称多解**：同一页在页脚带内命中多个不同页码时，全部列出并标 `[待核]`，不择一。

## 产物

- `_page_index.md`：人读的**页码索引表**（PDF页序｜件内页码｜页脚位置｜命中内容｜读法｜结论）。
- `_page_index.json`：机器读（含 samples、序列单调性、待核项）。

## 用法

```bash
# 首选：有归档，按块级坐标判页脚三方位
python scripts/ocr/page_index.py "<逐页锚定的.md>" --archive "<归档目录>"
# 退化：无归档，按页脚行文本读
python scripts/ocr/page_index.py "<逐页锚定的.md>"
# 页脚无页码者改用页眉（可选）
python scripts/ocr/page_index.py "<逐页锚定的.md>" --archive "<归档>" --include-header
```

退出码：0 = 已产出且无待核；1 = 已产出但存在待核／空缺／非单调；2 = 参数或输入错误；3 = 环境或内部错误。
"""
from __future__ import annotations

import argparse
import io
import json
import re
import sys
from pathlib import Path

# 页锚点：与 convert.py 的 PAGE_ANCHOR_TEMPLATE、cross_check.py 的 ANCHOR_RE 同构，
# 容忍锚点内的附加注记（如「／ 原件页码 46」）。
ANCHOR_RE = re.compile(r"<!--\s*=====\s*PDF页序\s*P(\d+)(?:[^=]*?)=====\s*-->")

# 页脚带默认比例（自页面底部向上取该比例高度为「页脚」）；页眉带同理。
DEFAULT_FOOTER_RATIO = 0.12
DEFAULT_TOP_RATIO = 0.12
# 文本层读法时，取该页末若干行作页脚代理。
DEFAULT_FOOTER_LINES = 3

# 页码值域与总页数上限（超出即不认，防与年份、金额、编号混淆）。
MAX_PAGE_VALUE = 2000
MAX_TOTAL_PAGES = 5000

# 排除词：命中即不认该候选（日期／金额／编号／条款等语义）。
# 注意：**不得**列入「第」——`第N页` 是合法形态；也不得列入「页」。
EXCLUDE_WORDS = (
    "年", "月", "日", "元", "万", "角", "分", "号", "编", "票", "金额", "合计", "小计",
    "总计", "数量", "单价", "日期", "时间", "条", "款", "项", "证", "身份", "账号",
    "NO", "NO.", "No", "no", "电话", "手机", "传真", "邮编", "税", "账", "户", "额",
)
# 裸页码允许的修饰符（剥去后须恰为数字）。
DECOR_CHARS = " \t\u3000.。·・-—–－_/／|｜()（）[]【】<>《》「」『』:：*#~"
# 金额形态（如 12.00、1.200.00）：裸页码不得与之同形，防把金额读成页码。
MONEY_RE = re.compile(r"\d+[.．]\d{2}\b")


def read_text(path: Path) -> str:
    """读文本：容 BOM（utf-8-sig），与套件其余脚本口径一致。"""
    return path.read_text(encoding="utf-8-sig")


def split_pages(text: str) -> dict[int, str]:
    """按页锚点切分为 {PDF页序: 正文}。锚点须独占一行。"""
    pages: dict[int, str] = {}
    current: int | None = None
    buf: list[str] = []
    for line in text.split("\n"):
        match = ANCHOR_RE.search(line)
        if match:
            if current is not None:
                pages[current] = "\n".join(buf)
            current = int(match.group(1))
            buf = []
        elif current is not None:
            buf.append(line)
    if current is not None:
        pages[current] = "\n".join(buf)
    return pages


def parse_page_number(content: str) -> tuple[int, int | None] | None:
    """从一段（或一行）文本中解析页码，返回 (件内页码, 总页数或 None)；不认则 None。

    从严口径：块内容必须**整体即页码表达式**（或仅有修饰符／空白）才算，
    不从正文里抠数字——页脚块短，此口径足以覆盖真实形态，又能挡住「第 12 页 附件清单」一类页眉。
    """
    raw = (content or "").strip()
    if not raw:
        return None
    # 含排除词者一律不认（页脚只有页码时不会含年／月／元／号等字）。
    for word in EXCLUDE_WORDS:
        if word in raw:
            return None

    # （1）需保留分隔符的形态，先在原文上整段匹配
    match = re.fullmatch(r"\s*(\d{1,4})\s*[/／]\s*(\d{1,4})\s*", raw)
    if match:
        return _bounded(int(match.group(1)), int(match.group(2)))
    match = re.fullmatch(r"\s*[-—–－]+\s*(\d{1,4})\s*[-—–－]+\s*", raw)
    if match:
        return _bounded(int(match.group(1)), None)

    # （2）金额形态不得落入裸页码
    if MONEY_RE.search(raw):
        return None

    # （3）剥去修饰符后整段匹配（修饰符不含中日韩字符，「第／页／共」得以保留）
    stripped = raw
    for char in DECOR_CHARS:
        stripped = stripped.replace(char, "")
    if not stripped:
        return None
    match = re.fullmatch(r"第(\d{1,4})页(?:共(\d{1,4})页)?", stripped)
    if match:
        return _bounded(int(match.group(1)), int(match.group(2)) if match.group(2) else None)
    match = re.fullmatch(r"(?:page|p)\.?(\d{1,4})", stripped, re.IGNORECASE)
    if match:
        return _bounded(int(match.group(1)), None)
    match = re.fullmatch(r"(\d{1,4})页", stripped)
    if match:
        return _bounded(int(match.group(1)), None)
    if stripped.isdigit() and 1 <= len(stripped) <= 4:
        return _bounded(int(stripped), None)
    return None


def _bounded(page: int, total: int | None) -> tuple[int, int | None] | None:
    """值域校验：页码 ≤ MAX_PAGE_VALUE；有总页数时须 N ≤ M ≤ MAX_TOTAL_PAGES。"""
    if not (1 <= page <= MAX_PAGE_VALUE):
        return None
    if total is not None:
        if not (1 <= total <= MAX_TOTAL_PAGES) or page > total:
            return None
    return page, total


# ---------------------------------------------------------------- 归档块级坐标

def _load_pruned(json_path: Path, local_index: int) -> dict | None:
    data = json.loads(read_text(json_path))
    results = data.get("result", {}).get("result", {}).get("layoutParsingResults") or []
    if local_index < 0 or local_index >= len(results):
        return None
    pruned = results[local_index].get("prunedResult")
    return pruned if isinstance(pruned, dict) else None


BATCH_LABEL_RE = re.compile(r"^batch_\d+_(.+)$")


def _expand_page_label(label: str) -> list[int] | None:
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


def build_archive_index(archive_dir: Path) -> dict[int, tuple[Path, int]]:
    """建立「PDF 页序 → （批次 JSON, 批内序号）」，与 high_dpi_crop.py 同口径。

    2026-09-27 修正（P0 B-1）：`all-pages`／`none` 标签由 `convert.py` 在「单 PDF、未传
    `--pages`、页数未超阈值」时写入——即**最常见的单批全量件**。原实现只按文件名解析页码，
    遇该标签即判为不可解析 → 索引为空 → 抛错退出 2，使文档列为**首选**的「块级坐标判方位」
    路径恰在最常见的件上确定性不可用。
    现按**位置**补齐：单批全量时，批内第 k 个 layout 结果即第 k 页；多批时不作此推定（避免错配）。
    """
    batch_dir = archive_dir / "batches"
    if not batch_dir.is_dir():
        raise ValueError("归档下没有 batches/ 目录：%s（无法定位块级坐标）" % batch_dir)
    files = sorted(batch_dir.glob("batch_*.json"))
    if not files:
        raise ValueError("归档 batches/ 内没有 batch_*.json：%s" % batch_dir)
    index: dict[int, tuple[Path, int]] = {}
    unmapped: list[str] = []
    for path in files:
        match = BATCH_LABEL_RE.match(path.stem)
        label = match.group(1) if match else ""
        pages_of_batch = _expand_page_label(label)
        if pages_of_batch is None and label in POSITIONAL_LABELS and len(files) == 1:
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
    if not index:
        raise ValueError(
            "未能从批次文件名推得任何页码：%s（单批全量件请确认 batches/ 内 JSON 可读且含 "
            "layoutParsingResults）" % batch_dir
        )
    return index


def zone_of(x_center: float, width: float) -> str:
    """横向方位：左／中／右（各占 1/3）。"""
    if width <= 0:
        return "未知"
    ratio = x_center / width
    if ratio < 1 / 3:
        return "左"
    if ratio > 2 / 3:
        return "右"
    return "中"


def footer_candidates_from_blocks(
    pruned: dict, footer_ratio: float, top_ratio: float, include_header: bool
) -> list[dict]:
    """从块级坐标取页脚带（可选页眉带）内的文字块，标注横向方位。"""
    height = pruned.get("height")
    width = pruned.get("width")
    if not (isinstance(height, (int, float)) and height > 0):
        return []
    out: list[dict] = []
    for block in pruned.get("parsing_res_list") or []:
        bbox = block.get("block_bbox")
        content = (block.get("block_content") or "").strip()
        if not bbox or not content or len(bbox) < 4:
            continue
        top, bottom = float(bbox[1]), float(bbox[3])
        band = None
        if bottom >= float(height) * (1 - footer_ratio):
            band = "页脚"
        elif include_header and top <= float(height) * top_ratio:
            band = "页眉"
        if band is None:
            continue
        x_center = (float(bbox[0]) + float(bbox[2])) / 2.0
        out.append({
            "band": band,
            "zone": zone_of(x_center, float(width)) if isinstance(width, (int, float)) and width else "未知",
            "content": content,
            "bbox": bbox,
        })
    return out


# ---------------------------------------------------------------- 主逻辑

def collect_for_page(page_no: int, body: str, block_candidates: list[dict] | None,
                     footer_lines: int) -> dict:
    """对该页采页码候选：块级坐标优先，否则退化为页脚行文本。"""
    hits: list[dict] = []
    if block_candidates is not None:
        for item in block_candidates:
            parsed = parse_page_number(item["content"])
            if parsed:
                hits.append({
                    "page": parsed[0], "total": parsed[1],
                    "band": item["band"], "zone": item["zone"],
                    "content": item["content"][:60], "method": "块级坐标",
                })
    else:
        lines = [ln for ln in body.split("\n") if ln.strip()]
        for line in lines[-footer_lines:] if footer_lines > 0 else []:
            parsed = parse_page_number(line)
            if parsed:
                hits.append({
                    "page": parsed[0], "total": parsed[1],
                    "band": "页脚", "zone": "未知",
                    "content": line.strip()[:60], "method": "文本层（末行）",
                })
    return {"pdf_page": page_no, "hits": hits}


def _position_label(hit: dict) -> str:
    band, zone = hit["band"], hit["zone"]
    if zone in ("左", "中", "右"):
        return "%s%s方" % (band, zone)
    return "%s（方位未知）" % band


def build_index(pages: dict[int, str], archive_index: dict[int, tuple[Path, int]] | None,
                footer_ratio: float, top_ratio: float, include_header: bool,
                footer_lines: int) -> dict:
    records: list[dict] = []
    for page_no in sorted(pages):
        block_candidates = None
        if archive_index and page_no in archive_index:
            json_path, local_index = archive_index[page_no]
            pruned = _load_pruned(json_path, local_index)
            if pruned is not None:
                block_candidates = footer_candidates_from_blocks(
                    pruned, footer_ratio, top_ratio, include_header)
        records.append(collect_for_page(page_no, pages[page_no], block_candidates, footer_lines))

    resolved: list[dict] = []
    for record in records:
        values = sorted({hit["page"] for hit in record["hits"]})
        if not values:
            status = "无"
            page_value = None
        elif len(values) == 1:
            status = "一致"
            page_value = values[0]
        else:
            status = "[待核]"
            page_value = None
        chosen = None
        if page_value is not None:
            chosen = next(hit for hit in record["hits"] if hit["page"] == page_value)
        resolved.append({
            "pdf_page": record["pdf_page"],
            "internal_page": page_value,
            "status": status,
            "position": _position_label(chosen) if chosen else ("—" if not record["hits"] else "多处不一致"),
            "method": chosen["method"] if chosen else ("—" if not record["hits"] else "块级坐标／文本层"),
            "content": "；".join(hit["content"] for hit in record["hits"]) or "—",
            "candidates": values,
        })

    found = [row["internal_page"] for row in resolved if row["internal_page"] is not None]
    monotonic, note = check_monotonic(found)
    pending = [row["pdf_page"] for row in resolved
               if row["status"] == "无" or row["status"] == "[待核]"]
    return {
        "records": resolved,
        "found_pages": len(found),
        "total_pages": len(resolved),
        "monotonic": monotonic,
        "monotonic_note": note,
        "pending_pages": pending,
    }


def check_monotonic(sequence: list[int]) -> tuple[bool, str]:
    """件内页码序列应单调不减；相等记为内嵌子文档特征；逆序即报。"""
    if not sequence:
        return False, "无样本，无法判断序列单调性"
    if len(set(sequence)) == 1:
        return True, "样本全部相同，属内嵌子文档页码（多份单据各自编页），非全卷页码"
    drops = [(sequence[i - 1], sequence[i]) for i in range(1, len(sequence))
             if sequence[i] < sequence[i - 1]]
    if drops:
        shown = "；".join("%d→%d" % pair for pair in drops[:5])
        return False, "序列存在逆序 %d 处（%s），须按 page-system-verification-protocol 双证确认后处置" % (
            len(drops), shown)
    return True, "序列单调不减，与 PDF 页序同向"


def render_markdown(index: dict, source_name: str) -> str:
    lines = [
        "# 页码索引表（页脚页码先行读取）",
        "",
        "- 来源：%s" % source_name,
        "- 产出口径：件内页码（页脚印刷页码）与 PDF 页序并列，**页码与事件时间同为事实定位索引**",
        "",
        "| PDF页序 | 件内页码 | 页脚位置 | 读法 | 命中内容 | 结论 |",
        "|---|---|---|---|---|---|",
    ]
    for row in index["records"]:
        lines.append("| %d | %s | %s | %s | %s | %s |" % (
            row["pdf_page"],
            row["internal_page"] if row["internal_page"] is not None else "无",
            row["position"],
            row["method"],
            row["content"].replace("|", "／"),
            row["status"],
        ))
    lines += [
        "",
        "## 序列判定",
        "",
        "- 读得件内页码 %d / %d 页" % (index["found_pages"], index["total_pages"]),
        "- 单调性：%s" % index["monotonic_note"],
    ]
    if index["pending_pages"]:
        lines.append("- 待核页（无页码或多处不一致）：%s" % "、".join(
            "P%d" % p for p in index["pending_pages"][:40]))
    else:
        lines.append("- 待核页：无")
    lines += [
        "",
        "## 边界",
        "",
        "- 本表只读页码，不改写正文；无归档坐标时方位记「未知（文本层）」。",
        "- 读不出即写「无」，**不按页码规律补位**；对外引用件内页码前仍须完成",
        "  `page-system-verification-protocol.md` 第二节全量核验。",
    ]
    return "\n".join(lines) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="页码先行读取（页脚页码索引：右下／左下／中下方）")
    parser.add_argument("markdown", help="逐页锚定的 Markdown（含 <!-- ===== PDF页序 Pn ===== -->）")
    parser.add_argument("--archive", help="OCR 归档目录（含 batches/*.json，用于块级坐标判方位）")
    parser.add_argument("--include-header", action="store_true", help="页脚无页码时另扫页眉带")
    parser.add_argument("--footer-ratio", type=float, default=DEFAULT_FOOTER_RATIO,
                        help="页脚带高度占页面比例（默认 %.2f）" % DEFAULT_FOOTER_RATIO)
    parser.add_argument("--top-ratio", type=float, default=DEFAULT_TOP_RATIO,
                        help="页眉带高度占页面比例（默认 %.2f）" % DEFAULT_TOP_RATIO)
    parser.add_argument("--footer-lines", type=int, default=DEFAULT_FOOTER_LINES,
                        help="无归档时取该页末 N 行作页脚代理（默认 %d）" % DEFAULT_FOOTER_LINES)
    parser.add_argument("--out", help="人读索引表输出（默认 <name>_page_index.md）")
    parser.add_argument("--json", dest="json_path", help="机器读输出（默认 <name>_page_index.json）")
    args = parser.parse_args(argv)

    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")

    md_path = Path(args.markdown).expanduser().resolve()
    if not md_path.is_file():
        print("错误：文件不存在：%s" % md_path, file=sys.stderr)
        return 2
    try:
        text = read_text(md_path)
    except (OSError, UnicodeError) as error:
        print("错误：读取失败：%s" % error, file=sys.stderr)
        return 2

    pages = split_pages(text)
    if not pages:
        print("错误：未发现页锚点（<!-- ===== PDF页序 Pn ===== -->）；"
               "请先由 convert.py 生成", file=sys.stderr)
        return 2

    archive_index = None
    if args.archive:
        try:
            archive_index = build_archive_index(Path(args.archive).expanduser())
        except ValueError as error:
            print("错误：%s" % error, file=sys.stderr)
            return 2

    try:
        index = build_index(pages, archive_index, args.footer_ratio, args.top_ratio,
                            args.include_header, args.footer_lines)
    except Exception as error:  # noqa: BLE001
        print("FAIL: 内部错误：%s" % error, file=sys.stderr)
        return 3

    out_md = Path(args.out).expanduser() if args.out else md_path.with_name(md_path.stem + "_page_index.md")
    out_json = Path(args.json_path).expanduser() if args.json_path else md_path.with_name(md_path.stem + "_page_index.json")
    with io.open(out_md, "w", encoding="utf-8", newline="") as stream:
        stream.write(render_markdown(index, md_path.name))
    with io.open(out_json, "w", encoding="utf-8", newline="") as stream:
        json.dump(index, stream, ensure_ascii=False, indent=2)

    print("=" * 88)
    print("页码先行读取：读得件内页码 %d / %d 页；%s"
          % (index["found_pages"], index["total_pages"], index["monotonic_note"]))
    if not index["found_pages"]:
        print("  无法标定：卷内未读得任何页脚页码；请核对是否无页码，或用 --include-header 另扫页眉")
    for row in index["records"]:
        if row["status"] in ("无", "[待核]"):
            print("  [%s] PDF页序 P%d｜%s｜%s" % (
                row["status"], row["pdf_page"], row["position"], row["content"]))
    print("已产出：%s" % out_md)
    print("已产出：%s" % out_json)

    pending = bool(index["pending_pages"]) or not index["monotonic"]
    return 1 if pending else 0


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
