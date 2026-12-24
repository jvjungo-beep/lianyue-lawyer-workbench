#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""paddle-ocr OCR 后自动纠错（L1 规则层）。

设计原则（见实施计划 §4）：
  1. **依据可复核**：只做「约束求解」，不做「模型猜测」；不调用任何 LLM。
  2. **误改率必须为 0**：宁可漏改不可错改。无唯一解、或需改动 2 处以上，一律只标记不修改。
  3. **金额保守**：仅当算式能唯一闭合时，才对列组内的数字做单字符修正；其余一律标记。
  4. **不动手写体与印章**：只处理文本层数字与日期/编号，不触碰图形内容。
  5. **留痕**：每处修正/待核写入 _corrections.json 与 _corrections.md；原件不改，另存 *.normalized.md。

支持两种表格格式：paddle-ocr 输出的 HTML 表（<tr>/<td>）与 Markdown 管道行（| a | b |）。

2.2.x 修正「合计闭合 R3」的三处采集口径（由真实 123 页全卷 16 处误报倒逼，见 TASKS.md P1-3）：
  · 金额列定位：原先一律取「行内最后一个纯数字单元格」，会把「商品批号」当金额（实测 8 处误报）；
    改为先由表头定位「金额」列，仅当行单元格数与表头一致时按列取值，否则回退旧口径。
  · 合计行选取：原先进「含『合计』的行即截取最后一个数值」，会取到「数量小计」或财务报表的
    「流动资产合计」小计行；改为全部合计行入候选，按「金额合计/金额小计 > 总计 > 合计」分级，
    同级取最先出现者；行内先按「金额」标签锚定数值。
  · 跨页合计：合计行前的明细可能跨页（同一张表续页，续页无表头）。改为允许向前并入紧邻的续页表块，
    但**跨页累计只用于核对、绝不用于自动修正**（跨页依据不是唯一解，见 DECISIONS.md D05/D12）。

2.4.2 新增「标识列不进入三元组」护栏（P2-3／D21，由误改倒逼）：
  · 表头口径：表头含「代码／编号／批号／单号／序号／行号」的列，其数值不参与三元组（与品名列同一排除口径）；
  · 形态启发（无表头可依时）：同一单元格序号在**同页** ≥2 行里都是位数相同的 ≥6 位纯整数 → 判为标识列。
    批号形态与金额极像，旧版实测把批号 `3006` 单字符改成 `3000`（100×30=3000 恰好唯一闭合）并回写，
    属**误改标识串**（D11 禁止）；仅"只标记"的噪声亦由本护栏一并清除。
    比较范围取同页而非单块——卷内常见「一行一张表」的排版，单块内无从比较列形态。

模式：off｜rules（默认，L1 规则层）｜rules+lexicon（L1＋L2 词表层）｜all（同 rules+lexicon；L3 跨页核查由
      cross_check.py 承担，convert.py 另行调用）
L2 词表：`references/lexicon.tsv`（制表符分隔：误识形式／正确形式／类别），可用 `--lexicon` 或
      `PADDLEOCR_LEXICON` 覆盖。**本表只收通用套语与药品正名，不收案卷专有名称**（后者另建案件词表传入）。

用法：
  python normalize_ocr.py <input.md> [--mode rules] [--output out.md]
                          [--json _corrections.json] [--report _corrections.md]
                          [--lexicon references/lexicon.tsv]
退出码：0 = 正常（含"仅标记"情形）；2 = 参数或输入错误
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
from datetime import datetime
from decimal import Decimal, InvalidOperation
from pathlib import Path

# ---------------------------------------------------------------- 常量

CONFUSABLE_DIGITS: dict[str, set[str]] = {
    "0": {"6", "8"},
    "1": {"6", "7", "4"},
    "2": {"7"},
    "3": {"5", "8"},
    "4": {"1"},
    "5": {"3", "6"},
    "6": {"0", "1", "5", "8"},
    "7": {"1", "2"},
    "8": {"0", "3", "6"},
    "9": {"8"},
    # **字形混淆（字母读成数字）**（V1.28.x P2-1 实测补）：上表只覆盖"数字↔数字"，
    # 而读图引擎在**纯数字格**里最常见的失真恰恰是"字母读成数字"——`12O0`（O→0）、
    # `1OO0`、`l200`（l→1）、`S00`（S→5）等。实测：一张"数量×单价＝金额"唯一可闭合的
    # 送货单（10×120＝1200，金额被读成 `12O0`）**既不自动改写也不报待核**，
    # 只计入"静默跳过"⇒ R2/R3 的"已修正写回"路径在真实 OCR 噪声下基本不可达。
    # 方向只有一个：**字母 → 数字**（列位在纯数字格内，故不会反向改写真实字母词）。
    # 命中仍须过 `solve_triple` 的**唯一解**判据与 `is_transcription_like` 护栏，
    # 故这里放宽的是"候选生成"，**不是**"自动改写条件"。
    "O": {"0"}, "o": {"0"},
    "l": {"1"}, "I": {"1"}, "i": {"1"},
    "S": {"5"}, "s": {"5"},
    "B": {"8"},
    "Z": {"2"}, "z": {"2"},
    "G": {"6"},
}

NUM_RE = re.compile(r"(?<![\d.])(\d[\d,]*(?:\.\d+)?)(?![\d])")
PURE_NUMBER_RE = re.compile(r"^[¥￥$]?\s*(\d[\d,]*(?:\.\d+)?)\s*(?:元|kg|KG)?$")
AMOUNT_TOLERANCE = Decimal("0.02")
CLOSE_EPS = Decimal("0.01")
TOTAL_HINT_RE = re.compile(r"合计|小计|总计")
DATE_RE = re.compile(r"(\d{2,4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日")
INVOICE_NO_RE = re.compile(r"(?<!\d)(25\d{14,22})(?!\d)")
TR_RE = re.compile(r"<tr[^>]*>(.*?)</tr>", re.S | re.I)
TD_RE = re.compile(r"<td[^>]*>(.*?)</td>", re.S | re.I)
# 表格行判定：<tr>/<td> 行与管道行；跨物理行的 <tr> 续行只含 <td>，故必须一并计入
TABLE_LINE_RE = re.compile(r"</?t[dr][\s>]", re.I)
QTY_HINT_RE = re.compile(r"数量")
AMOUNT_HINT_RE = re.compile(r"金额")
PRICE_HINT_RE = re.compile(r"单价")
HEADER_WORD_RE = re.compile(r"品名|名称|规格|数量|单价|金额|编号|批号|序号|行号|项目|日期|单位")
HEADER_NAME_RE = re.compile(r"品名|商品|货物|物料")
# 品名列不得是标识列：`物料代码`／`商品编号` 这类会被 HEADER_NAME_RE 误命中，
# 一旦当成品名，L3 一致性定案就会拿编号串当实体键（D11 红线）。
# 2026-09-27 修正（P0 C-1）：原词表只覆盖 代码／编号／批号／单号／序号／行号，而这些词
# 在真实单据上的**同义抬头**更常见——「物料编码／商品编码」写作「编码」、「货号」「条码」
# 「料号」「卡号」「账号」「订单号」「合同号」「发票号」「运单号」「批次」等。抬头未命中时，
# 该列的 6 位以上纯整数与金额同形，可成为「数量×单价＝金额」的第三个数值并被单字符改写
# （D11 红线：标识串只标记不改写）。
NAME_EXCLUDE_RE = re.compile(
    r"代码|编号|编码|批号|单号|货号|条码|料号|卡号|账号|序号|行号|订单号|合同号|"
    r"发票号|运单号|案号|文号|受理号|炉号|No|NO"
)
# **数值列**排除口径（不得进入三元组）：在品名排除口径之上，再纳入形态上必属标识、但可能
# 与品名同处一个抬头的词（批次／型号／规格）。两个口径**分开**是刻意的：把「规格」「型号」
# 并进 `NAME_EXCLUDE_RE` 会让「品名规格」这类合并抬头无法作品名列，进而断掉 L3 的实体键。
IDENTIFIER_COLUMN_RE = re.compile(NAME_EXCLUDE_RE.pattern + r"|批次|型号|规格")
# 金额标签锚定：「金额合计 925002」「本页金额小计： ¥24,931.20」；大写金额（壹贰…）不含阿拉伯数字，自然不匹配
AMOUNT_LABEL_RE = re.compile(r"金额[^0-9]{0,8}([¥￥]?\s*\d[\d,]*(?:\.\d+)?)")
QTY_LABEL_RE = re.compile(r"数量[^0-9]{0,8}([¥￥]?\s*\d[\d,]*(?:\.\d+)?)")

CN_DIGITS = {"零": 0, "壹": 1, "贰": 2, "叁": 3, "肆": 4, "伍": 5, "陆": 6, "柒": 7, "捌": 8, "玖": 9}
CN_UNITS = {"拾": 10, "佰": 100, "仟": 1000}
CN_BIG_UNITS = {"万": 10000, "亿": 100000000}


def to_decimal(token: str) -> Decimal | None:
    try:
        return Decimal(str(token).replace(",", "").replace("¥", "").replace("￥", ""))
    except (InvalidOperation, AttributeError, TypeError):
        return None


def fmt(value: Decimal) -> str:
    text = format(value, "f")
    if "." in text:
        text = text.rstrip("0").rstrip(".")
    return text or "0"


def plain_text(text: str) -> str:
    """去掉 HTML 标签并压缩空白，用于行文本判定。"""
    return re.sub(r"\s+", " ", re.sub(r"<[^>]*>", " ", text)).strip()


def cn_amount_to_number(text: str) -> Decimal | None:
    if not text:
        return None
    body = re.sub(r"[人民币整正\s]", "", text)
    match = re.match(r"^(.*?)元(?:(\d*)角)?(?:(\d*)分)?$", body)
    if not match:
        return None
    integer_part, jiao, fen = match.group(1), match.group(2), match.group(3)
    if not integer_part:
        return None
    total = Decimal(0)
    section = 0
    number = 0
    for char in integer_part:
        if char in CN_DIGITS:
            number = CN_DIGITS[char]
        elif char in CN_UNITS:
            section += (number or 1) * CN_UNITS[char]
            number = 0
        elif char in CN_BIG_UNITS:
            section = (section + number) * CN_BIG_UNITS[char]
            total += section
            section = 0
            number = 0
        else:
            return None
    total += section + number
    if jiao:
        total += Decimal(jiao) / 10
    if fen:
        total += Decimal(fen) / 100
    return total


# ---------------------------------------------------------------- 记录

class Recorder:
    """留痕记录器。

    status 三态（2.2.x 起）：
      applied  —— 已自动修正（必须满足单字符／解唯一／精确闭合）
      pending  —— 只标记未改动，须人工回原件核读
      verified —— 跨页累计核对通过（同一块内不闭合，并入续页表块后精确闭合）；
                 跨页依据不构成唯一解，故**一律不改写**，单列一节且不算待核
    """

    def __init__(self) -> None:
        self.items: list[dict] = []

    def add(self, kind, page, line, original, corrected, basis_type, basis_detail, level, applied,
            status: str | None = None) -> None:
        self.items.append({
            "id": "C%03d" % (len(self.items) + 1),
            "kind": kind,
            "page": page,
            "line": line,
            "original": original,
            "corrected": corrected,
            "basis_type": basis_type,
            "basis_detail": basis_detail,
            "level": level,
            "applied": applied,
            "status": status or ("applied" if applied else "pending"),
        })


# ---------------------------------------------------------------- L2 词表层

LEXICON_DEFAULT = Path(__file__).resolve().parent / "references" / "lexicon.tsv"


def load_lexicon(path: Path | None) -> tuple[list[tuple[str, str, str]], list[str]]:
    """读取词表。返回 (条目, 告警)。

    条目为 (误识形式, 正确形式, 类别)；按长度倒序排列（长者优先，避免短词先命中）。
    安全约束：同一"误识形式"出现多个不同"正确形式"时，**整条拒绝**并告警。
    """
    entries: dict[str, tuple[str, str]] = {}
    warnings: list[str] = []
    target = path or LEXICON_DEFAULT
    if not target.is_file():
        return [], ["未找到词表文件：%s（L2 层跳过）" % target]
    for number, raw in enumerate(target.read_text(encoding="utf-8").splitlines(), start=1):
        line = raw.rstrip("\n").lstrip("\ufeff\u3000").replace("\u3000", " ")
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        parts = [p.strip() for p in line.split("\t")]
        if len(parts) < 2 or not parts[0] or not parts[1]:
            warnings.append("词表第 %d 行格式不合法（应为 误识<TAB>正确<TAB>类别）：%r" % (number, line[:60]))
            continue
        wrong, right = parts[0], parts[1]
        category = parts[2] if len(parts) > 2 and parts[2] else "未分类"
        if any(char.isdigit() for char in wrong):
            warnings.append(
                "词表第 %d 行「误识形式」含数字，已忽略"
                "（通用词表不收编号／票号／金额等含数字形态，属案件数据，见 D28）：%r"
                % (number, wrong[:60])
            )
            continue
        # 2026-09-27 新增（P3 C-6）：把 D16「子串纪律」中**可判定**的两条落成机检——
        # ①「误识形式」不得含拉丁字母：通用词表只收中文套语，含字母者几乎必然是编号／品名等
        #   案件数据（与 D28 的数字规则同源）；
        # ②「误识形式」不得为**单字符**：单字是几乎任何词的子串，全文本替换必误伤。
        # **边界（如实声明）**：D16 的核心要求"误识形式不得是任何法律用语的子串"属**语义判断**，
        # 机器不可判定（已作为人工核验项登记在治理登记表）；此处只机检可判定的两条。
        if any(char.isascii() and char.isalpha() for char in wrong):
            warnings.append(
                "词表第 %d 行「误识形式」含拉丁字母，已忽略"
                "（通用词表不收编号／品名等含字母形态，属案件数据，见 D16／D28）：%r"
                % (number, wrong[:60])
            )
            continue
        if len(wrong) < 2:
            warnings.append(
                "词表第 %d 行「误识形式」为单字符，已忽略"
                "（单字是几乎任何词的子串，全文本替换必误伤，见 D16 子串纪律）：%r"
                % (number, wrong)
            )
            continue
        if wrong == right:
            warnings.append("词表第 %d 行前后相同，已忽略：%r" % (number, wrong))
            continue
        if wrong in entries and entries[wrong][0] != right:
            warnings.append("词表第 %d 行与前文冲突（%r 已映射为 %r，此行映射为 %r），两处均不生效"
                            % (number, wrong, entries[wrong][0], right))
            entries.pop(wrong, None)
            continue
        if wrong in entries:
            continue
        entries[wrong] = (right, category)
    ordered = sorted(((w, r, c) for w, (r, c) in entries.items()), key=lambda item: -len(item[0]))
    return ordered, warnings


def apply_lexicon(lines: list[str], entries: list[tuple[str, str, str]], recorder: "Recorder") -> int:
    """逐行套用词表。每次替换均留痕（级别 B：依据＝词表单一条目）。返回替换次数。"""
    if not entries:
        return 0
    total = 0
    page = 0
    for index, line in enumerate(lines):
        anchor = ANCHOR_RE.search(line)
        if anchor:
            page = int(anchor.group(1))
            continue
        if not line.strip():
            continue
        current = line
        for wrong, right, category in entries:
            if wrong not in current:
                continue
            hits = current.count(wrong)
            current = current.replace(wrong, right)
            total += hits
            recorder.add("L2-词表(%s)" % category, page, index + 1, wrong, right,
                         "词表 L2", "%s：%s → %s（%d 处）" % (category, wrong, right, hits), "B", True)
        lines[index] = current
    return total


# ---------------------------------------------------------------- 行/单元格解析

class Row:
    """一行表格数据，带可回写的编辑位。"""

    def __init__(self, fmt: str, cells: list[dict], rebuild) -> None:
        self.fmt = fmt
        self.cells = cells          # [{start, end, text, content}]
        self.rebuild = rebuild      # ([(cell_index, new_content)]) -> new_line

    def text(self) -> str:
        return "".join(cell["text"] for cell in self.cells)


def is_table_line(line: str) -> bool:
    """表格行判定：管道行、<tr>/<td> 行及其续行。"""
    return "|" in line or bool(TABLE_LINE_RE.search(line))


def iter_rows(lines: list[str], line_indices: list[int]) -> list[tuple[int, Row]]:
    """把若干物理行解析为表格行（HTML <tr> 与 Markdown 管道行皆支持）。

    2.2.x 修正：原实现**按物理行**匹配 `<tr>...</tr>`，一旦某行 `<tr>` 被换行拆开就整行漏读
    （历史多页材料曾出现表头行丢失，进而使「金额列定位」失去表头）。
    改为把块内文本按全局偏移匹配，跨行单元格标记 spanning=True —— 只参与分析、不参与回写。
    """
    rows: list[tuple[int, Row]] = []
    haystack = "\n".join(lines[i] for i in line_indices)

    if TR_RE.search(haystack):
        offsets: list[tuple[int, int]] = []
        cursor = 0
        for index in line_indices:
            offsets.append((cursor, index))
            cursor += len(lines[index]) + 1

        def locate(position: int) -> tuple[int, int]:
            line_no, local = line_indices[0], position
            for start, index in offsets:
                if position >= start:
                    line_no, local = index, position - start
                else:
                    break
            return line_no, local

        for match in TR_RE.finditer(haystack):
            segment = match.group(0)
            base = match.start()
            cells = []
            for cell_match in TD_RE.finditer(segment):
                start_line, start_local = locate(base + cell_match.start(1))
                end_line, end_local = locate(base + cell_match.end(1))
                cells.append({
                    "line": start_line,
                    "start": start_local,
                    "end": end_local,
                    "text": cell_match.group(0),
                    "content": cell_match.group(1),
                    "spanning": start_line != end_line,
                })
            if cells:
                rows.append((cells[0]["line"], Row("html", cells, None)))

    for line_no in line_indices:
        line = lines[line_no]
        if TABLE_LINE_RE.search(line) or "|" not in line:
            continue
        cells = []
        search_from = 0
        for part in line.split("|"):
            if part:
                start = line.find(part, search_from)
                if start < 0:
                    start = search_from
                search_from = start + len(part)
            else:
                start = search_from
            cells.append({"line": line_no, "start": start, "end": start + len(part),
                          "text": part, "content": part, "spanning": False})
        rows.append((line_no, Row("md", cells, None)))

    rows.sort(key=lambda item: (item[0], item[1].cells[0]["start"]))
    return rows


def apply_edits(lines: list[str], edits: list[tuple[int, int, int, str]]) -> None:
    """按 (line_no, start, end, new_text) 回写，倒序应用以免位移。"""
    for line_no, start, end, new_text in sorted(edits, key=lambda item: (item[0], -item[1])):
        line = lines[line_no]
        lines[line_no] = line[:start] + new_text + line[end:]


def _unique_confusable_digit_form(token: str) -> str | None:
    """若该 token 存在**唯一的「恰一处字形混淆替换后即成为纯数字」**形式，返回该数字形式。

    V1.28.x P2-1 实测补：读图引擎在纯数字格里常把字母读成数字（`12O0`、`l200`、`S00`）。
    旧实现里这类 token **根本不进 `numeric_cells`**（它只收 `PURE_NUMBER_RE` 命中的纯数字格），
    于是"数量×单价＝金额"的算术闭合路径**看不到**这个金额格 ⇒ 既不自动改写、也不报待核，
    只计入静默跳过（实测：10×120＝1200 而金额被读成 `12O0` 时 `applied=0`）。

    **护栏**：① 只在**恰有一处**字母→数字替换后成为纯数字时返回（多处含混一律 `None`，
    避免猜）；② 只作**候选入槽**，真正的改写仍须过 `solve_triple` 的**唯一解**与
    `is_transcription_like` 两道判据；③ 标识列排除（`excluded_cells`）照旧生效。
    """
    text = str(token or "").strip()
    if not text or PURE_NUMBER_RE.match(text):
        return None
    forms: set[str] = set()
    for index, char in enumerate(text):
        for replacement in CONFUSABLE_DIGITS.get(char, ()):
            candidate = text[:index] + replacement + text[index + 1:]
            if PURE_NUMBER_RE.match(candidate):
                forms.add(candidate)
    return forms.pop() if len(forms) == 1 else None


def numeric_cells(row: Row) -> list[tuple[int, str, str]]:
    """返回 [(cell_index, 原始token, 单元格内容)]。

    取「纯数字」单元格，**另收**「恰一处字形混淆替换后即成为纯数字」的单元格
    （如 `12O0`／`l200`／`S00`——见 `_unique_confusable_digit_form`）：
    后者若不入槽，算术闭合路径就看不到被读错的金额格，`applied` 恒为 0。

    **必须回传原文 token**（不是归一后的数字形式）：`single_char_candidates` 要在原 token 上
    逐位生成候选，回传归一形式会让 `solve_triple` 得出"无解"，改写仍不会发生；
    参与比较的数值由 `analyze_row` 内的 `_slot_value` 兜底解析。
    """
    found = []
    for index, cell in enumerate(row.cells):
        stripped = cell["content"].strip()
        match = PURE_NUMBER_RE.match(stripped)
        if match:
            found.append((index, match.group(1), cell["content"]))
            continue
        normalized = _unique_confusable_digit_form(stripped)
        if normalized:
            found.append((index, stripped, cell["content"]))
    return found


def _slot_value(token: str) -> Decimal | None:
    """槽位数值：先按原样解析（纯数字路径），失败再按**唯一字形归一形式**解析。"""
    value = to_decimal(token)
    if value is not None:
        return value
    normalized = _unique_confusable_digit_form(token)
    return to_decimal(normalized) if normalized else None


# --------------------------------------------------- 金额列／合计行定位（2.2.x 口径修正）

def cell_texts(row: Row) -> list[str]:
    return [plain_text(cell["content"]) for cell in row.cells]


def resolve_columns(rows: list[tuple[int, Row]]) -> dict | None:
    """在块首若干行内找表头，一次性定位 数量／单价／金额／品名 四列。

    表头须：≥3 个单元格、本身不含纯数字、且含「数量／单价／金额」之一。
    定位失败一律返回 None，调用方回退旧口径（行内最后一个纯数字单元格），不改变原有行为。
    L1 只用其中的「金额」列；品名列供 L3 一致性定案做实体键（consensus_fix.py）。
    """
    for _line_no, row in rows[:6]:
        texts = cell_texts(row)
        if len(texts) < 3:
            continue
        joined = "".join(texts)
        if not (QTY_HINT_RE.search(joined) or PRICE_HINT_RE.search(joined) or AMOUNT_HINT_RE.search(joined)):
            continue
        if any(PURE_NUMBER_RE.match(text) for text in texts):
            continue

        found: dict = {"ncell": len(texts), "qty": None, "price": None, "amount": None, "name": None,
                       "exclude": ()}
        # 品名：优先含「名称」的列（避免「物料代码」抢位），其次含 品名/商品/货物/物料 者；
        # 含 代码／编号／批号／单号／序号 者一律排除（标识列不得作实体键）
        for pattern in (re.compile(r"名称"), HEADER_NAME_RE):
            for index, text in enumerate(texts):
                if found["name"] is None and pattern.search(text) and not NAME_EXCLUDE_RE.search(text):
                    found["name"] = index
            if found["name"] is not None:
                break
        for index, text in enumerate(texts):
            if found["amount"] is None and AMOUNT_HINT_RE.search(text) \
                    and not QTY_HINT_RE.search(text) and not PRICE_HINT_RE.search(text):
                found["amount"] = index
                continue
            if found["qty"] is None and QTY_HINT_RE.search(text) and not AMOUNT_HINT_RE.search(text):
                found["qty"] = index
                continue
            if found["price"] is None and PRICE_HINT_RE.search(text):
                found["price"] = index
                continue
        if found["amount"] is None:
            return None
        # 标识列（代码／编号／批号／单号／序号／行号）：与品名同一排除口径，其数值不得进入
        # 「数量×单价＝金额」三元组——批号与金额同为整数时极易被当成第三个数值（P2-3／D21）
        found["exclude"] = tuple(
            index for index, text in enumerate(texts) if IDENTIFIER_COLUMN_RE.search(text))
        found["index"] = found["amount"]  # 兼容 resolve_amount_column 的窄接口
        return found
    return None


def resolve_amount_column(rows: list[tuple[int, Row]]) -> dict | None:
    """定位「金额」列。返回 {"index": i, "ncell": n, "exclude": (...)} 或 None。"""
    return resolve_columns(rows)


# 形态启发：≥6 位的纯整数（批号／编号形态；金额通常带两位小数）
IDENTIFIER_DIGITS_MIN = 6


def is_identifier_like_token(token: str) -> bool:
    """是否为「标识串形态」：纯整数且位数 ≥ IDENTIFIER_DIGITS_MIN。"""
    return "." not in token and token.isdigit() and len(token) >= IDENTIFIER_DIGITS_MIN


def identifier_columns_by_shape(bucket: dict[int, list[str]]) -> set[int]:
    """无表头可依时按**形态**识别标识列（P2-3／D21）。

    判据（同时满足）：同一单元格序号在 **≥2 行** 里都是纯整数、位数均 ≥6、且位数一致（同量级）。
    传入的是**同页全部表格行**按单元格序号聚合的取值分布——卷内常见「一行一张表」的排版，
    单块内无从比较列形态，故比较范围取同一页。
    """
    # 2026-09-27 修正（P1 C-2）：原判据额外要求「同页该列取值**位数完全相同**」——一旦同一列
    # 出现 200601 与 21051 混排（真实卷宗常见），或该页只有 1 行，即返回空集，标识串照旧进入
    # 「数量×单价＝金额」三元组。位数是否一致与"是不是标识串"并无必然关系，故**去掉该条**：
    # 放宽只可能**多排除**（少改），与 D05「误改率必须为 0、宁可漏改」同向。
    return {
        index for index, tokens in bucket.items()
        if len(tokens) >= 2
        and all(is_identifier_like_token(token) for token in tokens)
    }


def pick_row_amount(row: Row, columns: dict | None, slots: list[tuple[int, str, str]]) -> str | None:
    """取一行的「金额」数值：优先按表头定位的金额列，其次回退行内最后一个纯数字单元格。"""
    if columns is not None:
        index = columns["index"]
        if len(row.cells) == columns["ncell"] and 0 <= index < len(row.cells):
            text = plain_text(row.cells[index]["content"])
            match = PURE_NUMBER_RE.match(text) or NUM_RE.search(text)
            if match:
                return match.group(1)
            return None
        # 列数与表头不一致：OCR 省略空单元格（如「借款银行」为空）时行宽不齐，此时仍可回退；
        # 但少于 3 个单元格的行属截断残行（只剩序号），一律不计入合计。
        if len(row.cells) < 3:
            return None
        if slots:
            return slots[-1][1]
        return None
    if slots:
        return slots[-1][1]
    return None


def total_token(row: Row, columns: dict | None) -> tuple[str | None, int, int | None]:
    """从一「合计／小计／总计」行取金额候选，返回 (token, 级别, 单元格序号)。

    级别（越大越优先）：3=含「金额合计／金额小计」　2=含「总计」或与金额列同列　1=一般合计
    取不到金额候选时返回 (None, 0, None) —— 典型为「本页数量小计： 2694.9 本页金额小计：」（金额小计为空），
    此时不得把数量小计当金额。

    锚定顺序：先在整个行文本上按**出现先后**取第一个「金额…数值」（避免行尾备注里的
    「含税金额为54425元」抢占行内真正的合计），再把该数值定位回单元格以便回写。
    """
    texts = cell_texts(row)
    joined = " ".join(texts)

    whole = AMOUNT_LABEL_RE.search(joined)
    if whole:
        raw = whole.group(1)
        token = raw.replace("¥", "").replace("￥", "").strip()
        level = 3 if re.search(r"金额\s*(合计|小计)", joined) else 2
        for index, text in enumerate(texts):
            if raw.strip() in text:
                return token, level, index
        return token, level, None

    if columns is not None and len(row.cells) == columns["ncell"]:
        match = PURE_NUMBER_RE.match(texts[columns["index"]])
        if match:
            return match.group(1), (3 if AMOUNT_HINT_RE.search(joined) else 1), columns["index"]

    if QTY_LABEL_RE.search(joined):
        return None, 0, None

    slots = numeric_cells(row)
    if slots:
        return slots[-1][1], (2 if "总计" in joined else 1), slots[-1][0]
    return None, 0, None


def choose_total(candidates: list[tuple[int, Row, int, str, int | None]]):
    """多合计行取其一：级别最高者优先，同级取最先出现者。"""
    if not candidates:
        return None
    best = max(item[2] for item in candidates)
    for item in candidates:
        if item[2] == best:
            return item
    return candidates[0]


def scan_block(rows: list[tuple[int, Row]], columns: dict | None) -> dict:
    """只读扫描一个表块：明细金额、合计候选、行形状签名、是否以表头起始。

    供「跨页合计」判定使用：续页表块无表头、行形状与首块一致、且中间无合计行时，方可向前并入。
    """
    details: list[Decimal] = []
    totals: list[tuple[int, Row, int, str, int | None]] = []
    shape: set[int] = set()
    for line_no, row in rows:
        slots = numeric_cells(row)
        if TOTAL_HINT_RE.search(plain_text(row.text())):
            token, level, cell_index = total_token(row, columns)
            if token:
                totals.append((line_no, row, level, token, cell_index))
            continue
        if not slots:
            continue
        shape.add(len(row.cells))
        token = pick_row_amount(row, columns, slots)
        value = to_decimal(token) if token else None
        if value is not None:
            details.append(value)

    starts_with_header = False
    if rows:
        first_texts = cell_texts(rows[0][1])
        first_joined = "".join(first_texts)
        starts_with_header = bool(
            HEADER_WORD_RE.search(first_joined)
            and not any(PURE_NUMBER_RE.match(text) for text in first_texts)
        )
    return {
        "details": details,
        "totals": totals,
        "shape": tuple(sorted(shape)),
        "starts_with_header": starts_with_header,
    }


def collect_previous_amounts(index: int, meta: list[dict | None]) -> list[Decimal]:
    """合计行在同一张表跨页时，向前并入紧邻续页表块的明细金额。

    四道门槛（任一不满足即停止累计）：
      ① 本块不以表头起始（续页表块无表头）；
      ② 向前只并入紧邻的表格块，中间只允许出现页锚点等非表格行；
      ③ 遇到「有合计行」的表块即停（该表已收尾，本块属另一张表）；
      ④ 两块的「行形状签名」一致且各自形状唯一（行列数不齐的表不作跨块累计）；
      ⑤ 遇到以表头起始的表块时**并入该块后停止**——那是本表的首页（含表头）。
    **返回值只用于核对合计，绝不用于自动修正**（跨页依据不是唯一解）。
    """
    current = meta[index]
    if current is None or current["starts_with_header"]:
        return []
    if len(current["shape"]) != 1:
        return []

    carried: list[Decimal] = []
    cursor = index - 1
    while cursor >= 0:
        item = meta[cursor]
        if item is None:
            cursor -= 1
            continue
        if item["totals"]:
            break
        if item["shape"] != current["shape"]:
            break
        carried = list(item["details"]) + carried
        if item["starts_with_header"]:
            break
        cursor -= 1
    return carried


def analyze_row(slots: list[tuple[int, str, str]],
                excluded_cells: frozenset[int] = frozenset()) -> list[dict]:
    """对一行内所有相邻三元组做算术分析。

    `excluded_cells` 为**标识列**（批号／编号／单号／序号…）的单元格序号：其数值先从候选序列中剔除，
    再就剩余数值取相邻三元组——批号与金额同为整数时极易被当成「数量×单价＝金额」的第三个数值
    （P2-3／D21；D11 要求标识串永不改写）。剔除后仍保留原有相邻关系。

    返回候选列表，每项含：slot 索引、数值、相对差 ratio、唯一闭合解 solved（无解为 None）。
    可信度判定交给调用方：
      · 有唯一闭合解 且 三个数值均为转录型 → 可自动修正；
      · 无解但相对差在容差内 → 报待核；
      · 无解且相对差超容差 → 视为非算术组或误差过大，静默跳过（计入 skipped 统计）。
    """
    usable = [slot for slot in slots if slot[0] not in excluded_cells]
    candidates: list[dict] = []
    for offset in range(len(usable) - 2):
        (i0, t0, _), (i1, t1, _), (i2, t2, _) = usable[offset], usable[offset + 1], usable[offset + 2]
        if len({t0, t1, t2}) < 3:
            continue
        qty, price, amount = _slot_value(t0), _slot_value(t1), _slot_value(t2)
        if None in (qty, price, amount) or qty <= 0 or price <= 0 or amount <= 0:  # type: ignore[operator]
            continue
        # 合理性：金额应不小于数量与单价（否则不构成"数量×单价＝金额"组）
        if amount < max(qty, price):  # type: ignore[operator]
            continue
        computed = qty * price  # type: ignore[operator]
        diff = abs(computed - amount)  # type: ignore[operator]
        # **「已闭合」只能由逐字面的**（`to_decimal` 直接可解）token 构成。
        # 字形混淆回退（`12O0` → 1200）是"读错",不是"算对"：若把它也算作 closed，
        # `solved` 会被置 None，纠错路径反而**看不到**这处该改的字（实测：修好后
        # `analyze_row` 报 `closed=True, solved=None`，改写与留痕都不发生）。
        raw_closed = all(to_decimal(token) is not None for token in (t0, t1, t2))
        closed = raw_closed and diff <= CLOSE_EPS
        candidates.append({
            "cells": (i0, i1, i2),
            "tokens": (t0, t1, t2),
            "computed": computed,
            "ratio": diff / amount,  # type: ignore[operator]
            "closed": closed,
            # 已闭合的行绝不再"修"：否则 0.01 容差会把 ±1 分的正确金额算作可修正的闭合解，制造误改
            "solved": None if closed else solve_triple(t0, t1, t2),
        })
    return candidates


def single_char_candidates(token: str) -> list[str]:
    out: list[str] = []
    for index, char in enumerate(token):
        for replacement in sorted(CONFUSABLE_DIGITS.get(char, ())):
            candidate = token[:index] + replacement + token[index + 1:]
            if candidate != token:
                out.append(candidate)
    return out


MAX_AUTOFIX_DECIMALS = 2


def is_transcription_like(token: str) -> bool:
    """是否为「转录型」数值（可安全做单字符纠错）。

    护栏：小数位 >2 的数值（如 30.2762293577982、15.6963302752294）几乎不可能是逐字转录的结果，
    而更像表格计算值；对其做单字符替换并借四舍五入"凑上"，属假阳性。此类一律不改，只标记。
    """
    parts = token.split(".")
    if len(parts) == 1:
        return True
    return len(parts[1]) <= MAX_AUTOFIX_DECIMALS


def solve_triple_solutions(t0: str, t1: str, t2: str) -> list[tuple[str, str, str]]:
    """单字符替换范围内**全部**精确闭合解（0 个／1 个／多个对称解）。

    仅当三个数值均为「转录型」时才参与求解（见 is_transcription_like）。
    L1 只用「恰有 1 个解」的情形；**多解集合供 L3 一致性定案在集合内部择一**（consensus_fix.py）。
    """
    if not all(is_transcription_like(token) for token in (t0, t1, t2)):
        return []
    base = [t0, t1, t2]
    solutions: list[tuple[str, str, str]] = []
    for slot in range(3):
        for candidate in single_char_candidates(base[slot]):
            triple = list(base)
            triple[slot] = candidate
            qty, price, amount = (_slot_value(triple[0]), _slot_value(triple[1]),
                                  _slot_value(triple[2]))
            if None in (qty, price, amount):
                continue
            if abs(qty * price - amount) <= CLOSE_EPS:  # type: ignore[operator]
                if tuple(triple) not in solutions:
                    solutions.append(tuple(triple))
    return solutions


def solve_triple(t0: str, t1: str, t2: str):
    """单字符替换范围内求唯一闭合解；返回 (新0, 新1, 新2) 或 None（多解亦视为无解）。"""
    solutions = solve_triple_solutions(t0, t1, t2)
    if len(solutions) == 1:
        return solutions[0]
    return None


# ---------------------------------------------------------------- 表级规则

def normalize_rows(
    lines: list[str],
    line_indices: list[int],
    page: int,
    recorder: Recorder,
    *,
    columns: dict | None = None,
    carried_amounts: list[Decimal] | None = None,
    identifier_cells: set[int] | None = None,
) -> int:
    """处理一个表格块，返回「静默跳过」的三元组数量（供统计）。

    columns           —— 表头定位出的金额列（None 时回退「行内最后一个纯数字单元格」）
    carried_amounts   —— 同一张表在续页表块中的明细金额（跨页合计用；只核对不修正）
    identifier_cells  —— 标识列（批号／编号…）的单元格序号，其数值不参与三元组（P2-3／D21）
    """
    rows = iter_rows(lines, line_indices)
    if not rows:
        return 0
    if columns is None:
        columns = resolve_amount_column(rows)
    excluded_cells = frozenset(identifier_cells or ())
    carried = list(carried_amounts or [])
    edits: list[tuple[int, int, int, str]] = []
    amounts: list[Decimal] = []
    total_candidates: list[tuple[int, Row, int, str, int | None]] = []
    skipped = 0

    def push_edit(row: Row, row_line: int, cell_index: int | None, new_value: str) -> bool:
        """回写编辑；跨物理行的单元格一律放弃（避免跨行位移）。"""
        if cell_index is None or cell_index >= len(row.cells):
            return False
        cell = row.cells[cell_index]
        if cell.get("spanning"):
            return False
        edits.append((row_line, cell["start"], cell["end"], new_value))
        return True

    for row_line, row in rows:
        slots = numeric_cells(row)
        row_text = plain_text(row.text())

        if TOTAL_HINT_RE.search(row_text):
            token, level, cell_index = total_token(row, columns)
            if token:
                total_candidates.append((row_line, row, level, token, cell_index))
            continue

        if not slots:
            continue
        last = to_decimal(pick_row_amount(row, columns, slots) or "")
        if last is not None:
            amounts.append(last)

        candidates = analyze_row(slots, excluded_cells)
        if not candidates:
            continue

        # 优先取「有唯一闭合解」且相对差最小的候选
        fixable = [item for item in candidates if item["solved"] is not None]
        chosen = None
        if fixable:
            chosen = min(fixable, key=lambda item: item["ratio"])

        if chosen is not None:
            t0, t1, t2 = chosen["tokens"]
            new_triple = chosen["solved"]
            applied_ok = True
            for cell_index, new_value in zip(chosen["cells"], new_triple):
                if not push_edit(row, row_line, cell_index, new_value):
                    applied_ok = False
            # **逐格留痕**（V1.28.x P2-1 实测修）：
            # 旧实现把"整组三元组"塞进 `original`／`corrected`（形如 `10 / 120 / 12O0`），
            # 而账物一致性判据是**子串判据**（`corrected in 产物`／
            # `original in 源文`）——组合串在产物与源文里都**不可能**出现，于是
            # **只要算术纠错真的改动了内容，G8 与 G11 就必然双 FAIL**
            # （实测：`applied=1` 时 portal 报 2 项 FAIL）。即"已修正写回"路径一旦跑通反而被门禁拦下。
            # 与其余层（L2 词表记录 `答辨` → `答辩`）同形：`original`／`corrected` 必须是
            # **逐格 token**，三元组上下文写进 `basis_detail`（人读、可复核）。
            basis = "唯一闭合解：%s×%s=%s" % (
                new_triple[0], new_triple[1],
                fmt(_slot_value(new_triple[0]) * _slot_value(new_triple[1])))  # type: ignore[operator]
            basis = "%s（行内三元组 %s / %s / %s）" % (basis, t0, t1, t2)
            for cell_index, old_token, new_value in zip(chosen["cells"], (t0, t1, t2), new_triple):
                if old_token == new_value:
                    continue  # 该格未变，不留"改动"痕（G5：corrected ≠ original 当且仅当 applied）
                if applied_ok:
                    recorder.add("R2-算术闭合", page, row_line + 1, old_token, new_value,
                                 "arithmetic", basis, "B", True)
                else:
                    recorder.add("R2-算术闭合(跨行未改)", page, row_line + 1, old_token, old_token,
                                 "none",
                                 "候选解 %s 位于跨物理行的单元格，不自动回写，须人工核读（%s）"
                                 % (new_value, basis), "C", False)
            continue

        # 无解：仅当相对差在容差内（且该组并非已闭合）才报待核，其余静默跳过
        near = [item for item in candidates if not item["closed"] and item["ratio"] <= AMOUNT_TOLERANCE]
        if not near:
            skipped += len(candidates)
            continue
        best = min(near, key=lambda item: item["ratio"])
        t0, t1, t2 = best["tokens"]
        if not all(is_transcription_like(token) for token in (t0, t1, t2)):
            reason = "存在小数位 >%d 的数值，疑为表格计算值而非转录值，不作自动修正" % MAX_AUTOFIX_DECIMALS
        else:
            reason = "单字符替换无唯一解（%s×%s=%s，实录 %s）" % (t0, t1, fmt(best["computed"]), t2)
        # 与 R2-算术闭合 同口径：`original`／`corrected` 必须是**逐格 token**（此处为金额格 token），
        # 三元组上下文写进 `basis_detail`；否则 G9（`original in 产物`）会因组合串不存在而误 FAIL。
        recorder.add("R2-算术不闭合", page, row_line + 1, t2, t2, "none",
                     "%s（行内三元组 %s / %s / %s）" % (reason, t0, t1, t2), "C", False)

    # ------------------------------------------------------------ R3 合计闭合
    chosen_total = choose_total(total_candidates)
    if chosen_total is not None and (len(amounts) + len(carried)) >= 2:
        row_line, row, _level, token, cell_index = chosen_total
        stated = to_decimal(token)
        in_block = sum(amounts, Decimal(0))
        carried_sum = sum(carried, Decimal(0))
        expected = in_block + carried_sum
        others = sorted({item[3] for item in total_candidates if to_decimal(item[3]) != stated})
        note = "；表内另有合计候选 %s" % "、".join(others[:4]) if others else ""

        if stated is not None and stated != 0 and abs(in_block - stated) > CLOSE_EPS:
            if carried_sum != 0 and abs(expected - stated) <= CLOSE_EPS:
                # 跨页累计后精确闭合：只登记、不改写
                recorder.add("R3-合计跨页核对", page, row_line + 1, token, token, "crosspage",
                             "本页分项之和 %s，并入续页表块 %s 后为 %s，与合计精确闭合（跨页依据不作自动修正）"
                             % (fmt(in_block), fmt(carried_sum), fmt(expected)), "B", False,
                             status="verified")
            elif carried_sum == 0 and abs(expected - stated) / stated <= AMOUNT_TOLERANCE \
                    and is_transcription_like(token):
                found = None
                for candidate in single_char_candidates(token):
                    if to_decimal(candidate) == expected:
                        if found is not None:
                            found = None
                            break
                        found = candidate
                if found is not None and push_edit(row, row_line, cell_index, found):
                    recorder.add("R3-合计闭合", page, row_line + 1, token, found, "arithmetic",
                                 "分项之和 %s" % fmt(expected), "B", True)
                else:
                    recorder.add("R3-合计不符", page, row_line + 1, token, token, "none",
                                 "单字符替换无唯一解或不可回写（分项之和 %s）%s" % (fmt(expected), note),
                                 "C", False)
            elif carried_sum != 0:
                recorder.add("R3-合计跨页不符", page, row_line + 1, token, token, "none",
                             "本页分项之和 %s，并入续页表块 %s 后为 %s，与合计 %s 仍不符（须回原件核读明细是否完整）%s"
                             % (fmt(in_block), fmt(carried_sum), fmt(expected), fmt(stated), note),
                             "C", False)
            else:
                recorder.add("R3-合计不符", page, row_line + 1, token, token, "none",
                             "分项之和 %s 与合计 %s 差异 %.2f%%（超 %.0f%% 容差）%s"
                             % (fmt(expected), fmt(stated), abs(expected - stated) / stated * 100,
                                AMOUNT_TOLERANCE * 100, note), "C", False)

    if edits:
        apply_edits(lines, edits)
    return skipped


# ---------------------------------------------------------------- 行级规则（只标记）

# 大写金额的**完整**数字串：中文数字 ＋ 可含阿拉伯数字（`1500万元` 这种混写常见于合同），
# 末尾必须是「元」或「元整／元正」；括号、冒号等标点不在字符类内，故 `（大写：壹仟伍佰万元整）`
# 会被完整捕获，而旧式"`[...]+元[零壹...]*`"只捕到「万元」（2026-09-30 实测：旧式在
# `1500万元（大写：壹仟伍佰万元整）` 上捕到「万元」→ 折算 0 → **误报 R1**）。
CN_AMOUNT_RE = re.compile(
    r"([零壹贰叁肆伍陆柒捌玖拾佰仟万亿\d]+元(?:[零壹贰叁肆伍陆柒捌玖角分整正\d]*))")
CN_ONLY_RE = re.compile(r"[零壹贰叁肆伍陆柒捌玖拾佰仟万亿]")


def _cn_amount_candidates(text: str) -> list[str]:
    """按优先级取行内**大写金额候选**（长候选优先，且须含中文数字）。

    排除两类误报（2026-09-30 实测倒逼）：
      · 只捕到计量单位（「万元」「亿元」）——含中文数字是"这是金额"的必要条件；
      · 与"小写"标签无关的零散「N元」（如单价）——本函数不改写，只做候选筛选。
    """
    candidates = [m.group(1) for m in CN_AMOUNT_RE.finditer(text)]
    good = [c for c in candidates if CN_ONLY_RE.search(c) and cn_amount_to_number(c)]
    return sorted(good, key=len, reverse=True)


def check_amount_case(text: str, page: int, line_no: int, recorder: Recorder) -> None:
    if "大写" not in text and "小写" not in text:
        return
    if "元" not in text:
        return
    cn_candidates = _cn_amount_candidates(text)
    if not cn_candidates:
        return
    cn_text = cn_candidates[0]
    cn_value = cn_amount_to_number(cn_text)
    if cn_value is None or cn_value == 0:
        return
    # 小写候选：排除"本身就是大写串里的数字"（如 `1500万元` 的 1500）与纯序号小数（`1.4`）
    arabic = [token for token in NUM_RE.findall(text)
              if not (token.isdigit() and token in cn_text)]
    if any(to_decimal(token) == cn_value for token in arabic):
        return
    recorder.add("R1-大小写不符", page, line_no, cn_text, cn_text, "none",
                 "行内小写候选 %s 均不等于大写折算 %s"
                 % (", ".join(arabic[:6]) or "（无）", fmt(cn_value)), "C", False)


def check_dates_and_numbers(text: str, page: int, line_no: int, recorder: Recorder,
                            majority_year: str | None = None) -> None:
    for year, month, day in DATE_RE.findall(text):
        try:
            month_value, day_value = int(month), int(day)
        except ValueError:
            continue
        literal = "%s年%s月%s日" % (year, month, day)
        if month_value == 0 or month_value > 12 or day_value == 0 or day_value > 31:
            recorder.add("R4-日期非法", page, line_no, literal, literal, "none",
                         "月份或日期超出合法范围", "C", False)
        elif len(year) != 4:
            # 2026-09-30 实测补强：本规则**只标记不改写**（R4 属"只标记"层），但 3 位年份
            # 绝大多数是读图掉字（实测 6/6 处均为 `2023年` 被读成 `202年`：3 缺失、0 保留）。
            # 故把"同文档多数派年份"作为候选写进依据文本，人工核读时可直接取舍——
            # 仍不自动回写（保持 R4 的只标记口径）。
            candidate_year = majority_year
            hint = ("；同文档多数派年份为 %s，疑为掉字" % candidate_year) if candidate_year else ""
            recorder.add("R4-年份位数异常", page, line_no, literal, literal, "none",
                         "年份为 %d 位（应为 4 位）%s" % (len(year), hint), "C", False)
    for number in INVOICE_NO_RE.findall(text):
        if len(number) != 20:
            recorder.add("R6-票号位数异常", page, line_no, number, number, "none",
                         "数电发票号码应为 20 位，实为 %d 位" % len(number), "C", False)


# ---------------------------------------------------------------- 主流程

# 容忍锚点内的附加注记（如「／ 原件页码 46」）：早期正则要求 Pn 后紧跟 =====，
# 一旦锚点带注记就静默失配，导致报告页码全部归零为 P0。
ANCHOR_RE = re.compile(r"<!--\s*=====\s*PDF页序\s*P(\d+)(?:[^=]*?)=====\s*-->")


def split_blocks(lines: list[str]) -> list[tuple[int, int, bool]]:
    """把文档切成块：(起行, 止行(不含), 是否表格块)。

    表格行判定改用 is_table_line()，以覆盖跨物理行 <tr> 的续行（只含 <td>、无 <tr>）。
    """
    blocks: list[tuple[int, int, bool]] = []
    index = 0
    total = len(lines)
    while index < total:
        if is_table_line(lines[index]):
            start = index
            while index < total and is_table_line(lines[index]):
                index += 1
            blocks.append((start, index, True))
            continue
        blocks.append((index, index + 1, False))
        index += 1
    return blocks


def normalize_file(path: Path, lexicon: list[tuple[str, str, str]] | None = None) -> tuple[str, Recorder, int]:
    recorder = Recorder()
    lines = path.read_text(encoding="utf-8").splitlines()
    blocks = split_blocks(lines)
    skipped_total = 0

    # 预扫描：为「跨页合计」准备各表格块的页号、行形状、合计候选与表头标志；
    # 同时按页聚合各单元格序号的取值分布，供「无表头时按形态识别标识列」使用（P2-3／D21）。
    pages: list[int] = []
    meta: list[dict | None] = []
    page_cell_values: dict[int, dict[int, list[str]]] = {}
    page = 0
    for block_start, block_end, is_table in blocks:
        anchor = ANCHOR_RE.search(lines[block_start])
        if anchor:
            page = int(anchor.group(1))
        pages.append(page)
        if not is_table:
            meta.append(None)
            continue
        rows = iter_rows(lines, list(range(block_start, block_end)))
        columns = resolve_amount_column(rows)
        entry = scan_block(rows, columns)
        entry["columns"] = columns
        meta.append(entry)
        bucket = page_cell_values.setdefault(page, {})
        for _line_no, row in rows:
            for cell_index, token, _content in numeric_cells(row):
                bucket.setdefault(cell_index, []).append(token)

    page_identifier_cells = {
        page_no: identifier_columns_by_shape(bucket)
        for page_no, bucket in page_cell_values.items()
    }

    # 2026-09-30 实测补强：全文档**多数派 4 位年份**（用于给 R4 的 3 位年份提示候选）。
    # 只作文本提示，不参与改写——R4 属"只标记"层。
    year_counts: dict[str, int] = {}
    for line in lines:
        for year, _month, _day in DATE_RE.findall(line):
            if len(year) == 4:
                year_counts[year] = year_counts.get(year, 0) + 1
    majority_year = max(year_counts, key=lambda k: (year_counts[k], k)) if year_counts else None

    for index, (block_start, block_end, is_table) in enumerate(blocks):
        block = list(range(block_start, block_end))
        if is_table:
            block_columns = meta[index]["columns"] if meta[index] else None
            # 2026-09-27 修正（P0 C-1）：两口径由「二选一」改为**叠加**——有表头时按表头
            # 剔除，同时仍并入同页列形态启发。理由：表头词表再全也有漏（自造列名、异体写法），
            # 而叠加只会**多排除**（少改），与 D05「误改率必须为 0、宁可漏改」同向。
            identifier_cells = (
                set(block_columns.get("exclude", ())) if block_columns is not None else set()
            )
            identifier_cells |= page_identifier_cells.get(pages[index], set())
            # 2026-09-27（P1 C-2 补）：形态启发**不得**排除已由表头认定的三个槽位——
            # 否则金额列（如 100000／200000 这类无小数整数）会被当成标识列，三元组无从成立，
            # 全部明细行静默漏改。表头已认定者优先（D21 的原始失效面是"标识列被当成金额"，
            # 不是"金额列被当成标识"）。
            if block_columns is not None:
                for slot in ("amount", "qty", "price"):
                    slot_index = block_columns.get(slot)
                    if slot_index is not None:
                        identifier_cells.discard(slot_index)
            carried = collect_previous_amounts(index, meta)
            skipped_total += normalize_rows(
                lines, block, pages[index], recorder,
                columns=block_columns,
                carried_amounts=carried,
                identifier_cells=identifier_cells,
            )

        for line_no in block:
            text = lines[line_no]
            if not text.strip():
                continue
            check_amount_case(text, pages[index], line_no + 1, recorder)
            check_dates_and_numbers(text, pages[index], line_no + 1, recorder,
                                    majority_year=majority_year)

    # L2 词表层（L1 之后套用；只改词表内、唯一映射的通用套语与药名）
    if lexicon:
        apply_lexicon(lines, lexicon, recorder)

    return "\n".join(lines) + "\n", recorder, skipped_total


def write_report(path: Path, recorder: Recorder, source: Path,
                 mode_label: str = "rules", lexicon: list | None = None) -> None:
    applied = [item for item in recorder.items if item.get("status") == "applied"]
    verified = [item for item in recorder.items if item.get("status") == "verified"]
    pending = [item for item in recorder.items if item.get("status") not in ("applied", "verified")]
    out = [
        "# OCR 后自动纠错报告",
        "",
        "**源文件**：`%s`" % source,
        "**模式**：%s　**词表条数**：%d　**生成时间**：%s"
        % (mode_label, len(lexicon or []), datetime.now().isoformat(timespec="seconds")),
        "",
        "**合计**：修正 %d 处，跨页核对通过 %d 处（未改写），待核 %d 处。"
        % (len(applied), len(verified), len(pending)),
        "",
        "> 规则：仅在依据可复核且解唯一时修正；金额类仅当算式唯一闭合时修正；其余一律标记不改。",
        "> 合计闭合（R3）取「金额合计／金额小计 ＞ 总计 ＞ 合计」优先级，同级取最先出现者；",
        "> 跨页累计仅用于核对、不作自动修正（跨页依据不是唯一解）。",
        "",
        "## 一、已修正（%d 处）" % len(applied),
        "",
        "| 编号 | 页 | 行 | 原文 → 修正后 | 依据 | 级别 |",
        "|---|---|---|---|---|---|",
    ]
    for item in applied:
        out.append("| %s | P%s | %s | `%s` → `%s` | %s（%s） | %s |" % (
            item["id"], item["page"], item["line"], item["original"], item["corrected"],
            item["basis_type"], item["basis_detail"].replace("|", "/"), item["level"]))

    if verified:
        out += ["", "## 二、跨页核对通过（%d 处，未改写）" % len(verified), "",
                "| 编号 | 页 | 行 | 合计值 | 依据 |", "|---|---|---|---|---|"]
        for item in verified:
            out.append("| %s | P%s | %s | `%s` | %s |" % (
                item["id"], item["page"], item["line"], item["original"],
                item["basis_detail"].replace("|", "/")))

    out += ["", "## 三、待核（%d 处，未改动）" % len(pending), "",
            "| 编号 | 页 | 行 | 位置内容 | 类别 | 原因 |", "|---|---|---|---|---|---|"]
    for item in pending:
        out.append("| %s | P%s | %s | `%s` | %s | %s |" % (
            item["id"], item["page"], item["line"], item["original"], item["kind"],
            item["basis_detail"].replace("|", "/")))
    path.write_text("\n".join(out) + "\n", encoding="utf-8")


def read_config_env(key: str) -> str | None:
    """从 `<本技能>/config/.env` 读一个键（无第三方依赖）。

    取值顺序按文档约定：显式传入 ＞ 进程环境变量 ＞ `config/.env` ＞ 默认值。
    单独调用本脚本（不经 convert.py）时，本函数补齐 `config/.env` 这一档；经 convert 调用时
    子进程环境已被注入，进程环境变量即已覆盖。
    """
    env_path = Path(__file__).resolve().parent.parent / "config" / ".env"
    if not env_path.is_file():
        return None
    try:
        for raw in env_path.read_text(encoding="utf-8").splitlines():
            line = raw.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            name, _, value = line.partition("=")
            if name.strip() == key:
                return value.strip().strip('"').strip("'") or None
    except OSError:
        return None
    return None



# ── P1-3（决定 4B）：OCR 载体 → Markdown（独立模块，便于单测） ──────────────
try:  # 常规：作为脚本运行或同目录已在 sys.path
    from carrier_markdown import convert_carriers_to_markdown
except ImportError:  # 兜底：被按**文件路径**加载（套件测试夹具）时同目录不在 sys.path
    import importlib.util as _ilu
    import pathlib as _pl

    _carrier_path = _pl.Path(__file__).resolve().parent / "carrier_markdown.py"
    _carrier_spec = _ilu.spec_from_file_location("carrier_markdown", _carrier_path)
    _carrier_mod = _ilu.module_from_spec(_carrier_spec)
    _carrier_spec.loader.exec_module(_carrier_mod)
    convert_carriers_to_markdown = _carrier_mod.convert_carriers_to_markdown

def main() -> int:
    parser = argparse.ArgumentParser(description="paddle-ocr OCR 后自动纠错（L1 规则层）")
    parser.add_argument("input_md", help="逐页锚定的 Markdown")
    parser.add_argument("--mode", default="rules", choices=["off", "rules", "rules+lexicon", "all"])
    parser.add_argument("--output", help="修正后 Markdown 路径（默认 <name>.normalized.md）")
    parser.add_argument("--json", dest="json_path", help="修正记录 JSON（默认同目录 _corrections.json）")
    parser.add_argument("--report", dest="report_path", help="人读报告（默认同目录 _corrections.md）")
    parser.add_argument("--lexicon", help="L2 词表路径（默认 references/lexicon.tsv；env: PADDLEOCR_LEXICON）")
    args = parser.parse_args()

    source = Path(args.input_md).expanduser()
    if not source.is_file():
        print("输入文件不存在：%s" % source, file=sys.stderr)
        return 2
    if args.mode == "off":
        print("模式 off，未执行纠错")
        return 0

    mode_label = "rules" if args.mode == "all" else args.mode
    if args.mode == "all":
        mode_label = "rules+lexicon(+L3 跨页核查由 cross_check.py 承担)"
    use_lexicon = args.mode in ("rules+lexicon", "all")
    if args.mode == "rules":
        print("模式 rules（L1 规则层）；如需套用词表层请用 --mode rules+lexicon")
    lexicon: list[tuple[str, str, str]] = []
    warnings: list[str] = []
    if use_lexicon:
        lex_path = Path(args.lexicon).expanduser() if args.lexicon else None
        if lex_path is None and os.environ.get("PADDLEOCR_LEXICON"):
            lex_path = Path(os.environ["PADDLEOCR_LEXICON"]).expanduser()
        if lex_path is None:
            from_config = read_config_env("PADDLEOCR_LEXICON")
            if from_config:
                lex_path = Path(from_config).expanduser()
        lexicon, warnings = load_lexicon(lex_path)
        print("L2 词表层：载入 %d 条（%s）" % (len(lexicon), lex_path or LEXICON_DEFAULT))
        for item in warnings:
            print("  告警：%s" % item, file=sys.stderr)

    normalized_text, recorder, skipped = normalize_file(source, lexicon)
    # P1-3（决定 4B）：把载体标记（表／图／居中包裹）转为 Markdown，使产物本身即为纯 Markdown。
    normalized_text = convert_carriers_to_markdown(normalized_text)

    output_path = Path(args.output).expanduser() if args.output else source.with_name(source.stem + ".normalized.md")
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(normalized_text, encoding="utf-8")

    json_path = Path(args.json_path).expanduser() if args.json_path else source.parent / "_corrections.json"
    status_of = lambda item: item.get("status") or ("applied" if item["applied"] else "pending")  # noqa: E731
    applied_count = sum(1 for item in recorder.items if status_of(item) == "applied")
    verified_count = sum(1 for item in recorder.items if status_of(item) == "verified")
    pending_count = sum(1 for item in recorder.items if status_of(item) == "pending")
    payload = {
        "source": str(source),
        "normalized": str(output_path),
        "mode": mode_label,
        "generated_at": datetime.now().isoformat(timespec="seconds"),
        "lexicon_entries": len(lexicon),
        "counts": {
            "applied": applied_count,
            "verified": verified_count,
            "pending": pending_count,
            "total": len(recorder.items),
            "skipped_groups": skipped,
        },
        "corrections": recorder.items,
    }
    json_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    report_path = Path(args.report_path).expanduser() if args.report_path else source.parent / "_corrections.md"
    write_report(report_path, recorder, source, mode_label, lexicon)

    print("修正 %d 处，跨页核对通过 %d 处，待核 %d 处，静默跳过 %d 个非算术/超容差组合"
          % (applied_count, verified_count, pending_count, skipped))
    print("修正后 Markdown：%s" % output_path)
    print("修正记录：%s" % json_path)
    print("人读报告：%s" % report_path)
    return 0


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
