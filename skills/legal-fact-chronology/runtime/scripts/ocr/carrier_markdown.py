# -*- coding: utf-8 -*-
"""OCR 载体 → Markdown 转换（P1-3／决定 4B，2026-10-01）。

**背景**：PaddleOCR-VL 用 HTML 表达三类结构——表格、图片（印章／签名）、居中标题；
而套件文档质量门禁把 HTML 标签计为"乱码"（上限 5）。先前只做了 4A（门禁侧把三类载体
排除出乱码），本模块补 **4B：让产物本身就是 Markdown**。

**规则（保守、逐项可测）**
1. `<table>…</table>` → **管道表**（逐 `<tr>` 取 `<td>/<th>` 文本，首行后补分隔行）；
2. `<div …><img src="x"></div>`／独立 `<img src="x">` → `![](x)`；
3. `<div …>文本</div>` → 文本（去包裹）；
4. `<br>` → 换行；其余行内标签（`<span>`／`<p>` 等）剥除；
5. **保留 HTML 注释**（`<!-- ===== PDF页序 Pn ===== -->` 是页锚点，剥掉就等于毁掉逐页定位）；
6. 对已是纯 Markdown 的文本**幂等**（不含载体时原样返回）。
"""
from __future__ import annotations

import re

COMMENT_RE = re.compile(r"<!--.*?-->", re.S)
TABLE_RE = re.compile(r"<table\b.*?</table\s*>", re.I | re.S)
ROW_RE = re.compile(r"<tr\b.*?</tr\s*>", re.I | re.S)
CELL_RE = re.compile(r"<t[dh]\b.*?</t[dh]\s*>", re.I | re.S)
CELL_OPEN_RE = re.compile(r"^<t[dh]\b[^>]*>", re.I)
CELL_CLOSE_RE = re.compile(r"</t[dh]\s*>$", re.I)
IMG_DIV_RE = re.compile(r"""<div\b[^>]*>\s*<img\b[^>]*?src=["']([^"']+)["'][^>]*?/?>\s*</div\s*>""",
                        re.I | re.S)
IMG_RE = re.compile(r"""<img\b[^>]*?src=["']([^"']+)["'][^>]*?/?>""", re.I)
DIV_RE = re.compile(r"</?div\b[^>]*>", re.I)
BR_RE = re.compile(r"<br\s*/?>", re.I)
OTHER_TAG_RE = re.compile(r"</?(?!table\b|tr\b|t[dh]\b)[a-z][a-z0-9]*\b[^>]*>", re.I)


def _cell_texts(row_html: str) -> list[str]:
    cells: list[str] = []
    for cell in CELL_RE.findall(row_html):
        body = CELL_OPEN_RE.sub("", cell)
        body = CELL_CLOSE_RE.sub("", body)
        body = IMG_DIV_RE.sub(lambda m: "![](%s)" % m.group(1), body)
        body = IMG_RE.sub(lambda m: "![](%s)" % m.group(1), body)
        body = BR_RE.sub(" ", body)
        body = OTHER_TAG_RE.sub("", body)
        cells.append(re.sub(r"\s+", " ", body).strip())
    return cells


def _table_to_markdown(table_html: str) -> str:
    rows = [_cell_texts(row) for row in ROW_RE.findall(table_html)]
    rows = [row for row in rows if row]
    if not rows:
        return ""
    width = max(len(row) for row in rows)
    lines: list[str] = []
    for index, row in enumerate(rows):
        padded = row + [""] * (width - len(row))
        lines.append("| " + " | ".join(padded) + " |")
        if index == 0:
            lines.append("|" + "---|" * width)
    return "\n".join(lines)


def convert_carriers_to_markdown(text: str) -> str:
    """把 OCR 载体标记转为 Markdown；**保留 HTML 注释（页锚点）**。"""
    placeholders: list[str] = []

    def stash(match: "re.Match[str]") -> str:
        placeholders.append(match.group(0))
        return "\x00COMMENT%d\x00" % (len(placeholders) - 1)

    protected = COMMENT_RE.sub(stash, text)
    protected = TABLE_RE.sub(lambda m: _table_to_markdown(m.group(0)), protected)
    protected = IMG_DIV_RE.sub(lambda m: "![](%s)" % m.group(1), protected)
    protected = IMG_RE.sub(lambda m: "![](%s)" % m.group(1), protected)
    protected = BR_RE.sub("\n", protected)
    protected = DIV_RE.sub("", protected)
    protected = OTHER_TAG_RE.sub("", protected)
    for index, original in enumerate(placeholders):
        protected = protected.replace("\x00COMMENT%d\x00" % index, original)
    return protected
