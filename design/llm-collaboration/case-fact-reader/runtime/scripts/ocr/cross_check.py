#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""paddle-ocr 跨页核查器（L1.5 一致性核查层）。

与 normalize_ocr.py 的分工：
  normalize_ocr.py  在同一文件、同一表格内做**算术闭合**（数量×单价＝金额、行和＝合计），可自动修正；
  cross_check.py    跨**页、跨单据、跨文档**做**一致性比对**，**一律只标记、绝不改写**。

设计原则（由历史全卷修正的实测教训得出）：
  1. **只标记不改**：跨页依据属"族规律／分布／同模板"性质，不构成唯一解，禁止据此改写；
     实测教训——曾据"编号族为 11 位"把两处编号改成 11 位，回归原件后发现原件确为 12 位（年份后多一「0」）。
  2. **不调用任何 LLM**，全部为确定性文本规则。
  3. **原件不改**，只产出核查报告。
  4. 覆盖率优先于精确率：本层的目的不是改字，而是**把人工必须回原件核读的位置指出来**。

规则（C1—C6，全部只标记）：
  C1 标识串族形态      同前缀编号族的长度/形态离群者（防"按族规律改写"）
  C2 字段值低频告警    同一字段名的取值分布，出现 ≤2 次的取值
  C3 编号内嵌日期     编号内嵌 YYYYMMDD 与同页其他日期不一致
  C4 同模板少数变体   段级模板聚类，同模板中 ≤2 次的表面写法
  C5 印刷页码偏移     页内「第N页 / 共M页」或「N / M」推定"原件页码 = PDF页序 + offset"，并报离群页
  C6 跨页合计闭合     合计/小计行与同列前述明细行之和比对；列宽不齐时按右移回填，
                      列宽种类 ≥3 则改报「C6-列对齐不可靠」，不作列求和（只标记）

用法：
  python cross_check.py <paged.md> [--json _crosscheck.json] [--report _crosscheck.md]
                        [--field-file <自定义字段名清单，每行一个>]
退出码：0 = 正常（含"仅标记"情形）；2 = 参数或输入错误
"""
from __future__ import annotations

import argparse
import collections
import difflib
import json
import re
import sys
from datetime import datetime
from decimal import Decimal, InvalidOperation
from pathlib import Path

# ---------------------------------------------------------------- 常量

ANCHOR_RE = re.compile(r"<!--\s*=====\s*PDF页序\s*P(\d+)(?:\s*／\s*原件页码\s*(\d+))?[^=]*=====\s*-->")
ANCHOR_SPLIT_RE = re.compile(r"(<!--\s*=====\s*PDF页序\s*P\d+(?:[^=]*?)=====\s*-->)")
TR_RE = re.compile(r"<tr[^>]*>(.*?)</tr>", re.S | re.I)
TD_RE = re.compile(r"<td[^>]*>(.*?)</td>", re.S | re.I)
TAG_RE = re.compile(r"<[^>]+>")
IMG_RE = re.compile(r"<img[^>]*>")
NUM_RE = re.compile(r"[-−]?\d[\d,]*(?:\.\d+)?")

# C1：形如 XSGZDA20210302001 / PRKP3Z00000057 / NO:0001606
CODE_RE = re.compile(r"(?<![A-Za-z0-9])([A-Z]{2,8}\d{6,12})(?![A-Za-z0-9])")
PAGE_MARK_RE = re.compile(r"(?:第\s*(\d+)\s*页\s*[/／]\s*共\s*(\d+)\s*页)|(?<!\d)(\d{1,3})\s*[/／]\s*(\d{1,3})(?!\d)")
TOTAL_RE = re.compile(r"合计|小计|总计")
HEADER_RE = re.compile(r"序号|项目|名称|金额|数量|单价|日期|单位|批次|规格|余额|往来|订单|编号")

# C2：默认字段名清单（法律单据常见字段；可用 --field-file 覆盖）
DEFAULT_FIELDS: list[str] = [
    "业务员", "制单", "复核", "复核人", "制表人", "收款", "发货", "送货人", "验收人",
    "仓管", "采购", "财务", "开票人", "发货仓库", "仓库", "结算方式", "供货单位",
    "购货单位", "供应商名称", "提交人", "签收人", "联系人", "经办人", "收款人", "审核",
]

PAGE_FIELD_TOKENS = {"页码", "页", "序号", "行号", "No", "NO"}

AMOUNT_TOLERANCE = Decimal("0.02")


def to_decimal(token: str) -> Decimal | None:
    try:
        return Decimal(str(token).replace(",", "").replace("¥", "").replace("￥", "").replace("−", "-"))
    except (InvalidOperation, AttributeError, TypeError):
        return None


def plain(text: str) -> str:
    """去标签、去图片占位，保留可读字符流（单元格以 | 分隔，行以换行分隔）。"""
    text = IMG_RE.sub("〔图〕", text)
    text = re.sub(r"<td[^>]*>", " | ", text, flags=re.I)
    text = re.sub(r"</tr>", "\n", text, flags=re.I)
    text = TAG_RE.sub("", text)
    return text


def segments(body: str) -> list[str]:
    out: list[str] = []
    for line in plain(body).split("\n"):
        for piece in line.split("|"):
            piece = re.sub(r"\s+", " ", piece).strip()
            if piece:
                out.append(piece)
    return out


def cell_rows(body: str) -> list[list[str]]:
    rows = []
    for match in TR_RE.finditer(body):
        rows.append([re.sub(r"\s+", " ", TAG_RE.sub("", c)).strip() for c in TD_RE.findall(match.group(1))])
    return rows


# ---------------------------------------------------------------- 记录

class Recorder:
    def __init__(self) -> None:
        self.items: list[dict] = []

    def add(self, rule: str, page, where, content, reason, suggestion) -> None:
        self.items.append({
            "id": "%s-%03d" % (rule.split("-")[0], len(self.items) + 1),
            "rule": rule,
            "page": page,
            "where": where,
            "content": content,
            "reason": reason,
            "suggestion": suggestion,
            "applied": False,          # 本层恒为 False：只标记
        })


# ---------------------------------------------------------------- C1 标识串族形态

def split_prefix(code: str) -> str:
    match = re.match(r"^([A-Z]+)", code)
    return match.group(1) if match else code


def rule_c1(pages: dict[str, str], rec: Recorder) -> dict:
    families: dict[str, list[tuple[str, str]]] = collections.defaultdict(list)
    for page, body in pages.items():
        for code in set(CODE_RE.findall(body)):
            families[split_prefix(code)].append((page, code))
    stat = {}
    for prefix, members in families.items():
        codes = [c for _, c in members]
        if len(set(codes)) < 3:
            continue
        lengths = collections.Counter(len(c) for c in set(codes))
        main_len, main_n = lengths.most_common(1)[0]
        stat[prefix] = {"族内形态数": len(set(codes)), "众数位数": main_len, "众数个数": main_n}
        for page, code in members:
            if len(code) == main_len and main_n >= 3:
                continue
            if len(code) != main_len and main_n >= 3:
                rec.add("C1-标识串族形态", page, prefix, code,
                        "同族 %d 种编号中 %d 种为 %d 位，本串为 %d 位" % (len(set(codes)), main_n, main_len, len(code)),
                        "不得按族规律改写位数：回原件逐字核读该串（编号/票号/账号属不可自洽验证的标识串）")
    return stat


# ---------------------------------------------------------------- C2 字段值低频

def rule_c2(pages: dict[str, str], rec: Recorder, fields: list[str]) -> dict:
    values: dict[str, collections.Counter] = {f: collections.Counter() for f in fields}
    where: dict[tuple[str, str], list[str]] = collections.defaultdict(list)
    for page, body in pages.items():
        for seg in segments(body):
            for field in fields:
                if field in PAGE_FIELD_TOKENS:
                    continue
                for match in re.finditer(re.escape(field) + r"[：:]\s*([^\s|，。]{1,16})", seg):
                    value = match.group(1).strip()
                    if not value or NUM_RE.fullmatch(value):
                        continue
                    values[field][value] += 1
                    where[(field, value)].append(page)
    stat = {}
    for field, counter in values.items():
        if not counter:
            continue
        stat[field] = dict(counter.most_common(6))
        for value, count in counter.items():
            if count <= 2 and len(counter) >= 3:
                rec.add("C2-字段值低频", " ".join(sorted(set(where[(field, value)]), key=lambda x: int(x[1:])))[:60],
                        field, value,
                        "同字段共 %d 种取值，多数为 %s（%d 次），本值仅 %d 次"
                        % (len(counter), counter.most_common(1)[0][0], counter.most_common(1)[0][1], count),
                        "回原件核读该字段（手写栏不可自动改写）")
    return stat


# ---------------------------------------------------------------- C3 编号内嵌日期

def rule_c3(pages: dict[str, str], rec: Recorder) -> int:
    hits = 0
    for page, body in pages.items():
        dates = {d.replace("/", "-").replace(".", "-") for d in
                 re.findall(r"20\d{2}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}", body)}
        norm_dates = set()
        for d in dates:
            m = re.match(r"(\d{4})\D*(\d{1,2})\D*(\d{1,2})", d)
            if m:
                norm_dates.add("%s-%02d-%02d" % (m.group(1), int(m.group(2)), int(m.group(3))))
        if not norm_dates:
            continue
        for code in set(CODE_RE.findall(body)):
            m = re.search(r"(20\d{2})(\d{2})(\d{2})", code)
            if not m:
                continue
            embedded = "%s-%s-%s" % (m.group(1), m.group(2), m.group(3))
            if embedded not in norm_dates:
                hits += 1
                rec.add("C3-编号内嵌日期", page, "单据编号", code,
                        "编号内嵌 %s，与同页日期 %s 不符" % (embedded, "、".join(sorted(norm_dates))),
                        "核对编号与单据日期何者为误；同族存在同一编号被两张单据占用之情形时，不得擅改")
    return hits


# ---------------------------------------------------------------- C4 同模板少数变体

def template(seg: str) -> str:
    text = re.sub(r"\d", "#", seg)
    text = re.sub(r"[（）()【】\[\]：:，,。.、；;·\-—_/／\s]", "", text)
    return text


def rule_c4(pages: dict[str, str], rec: Recorder, min_members: int = 4) -> int:
    """同模板少数变体。

    收紧条件（实测：不加限制会产出数百条纯数值噪声）：
      · 只处理"文字为主"的段（汉字/字母占比 ≥ 50%）；
      · 少数写法与主流写法必须在**非数字字符**上存在差异（纯数字差异不属本规则范围）。
    """
    groups: dict[str, list[tuple[str, str]]] = collections.defaultdict(list)
    ordered = sorted(pages, key=lambda x: int(x[1:]))
    for page in ordered:
        for seg in segments(pages[page]):
            if len(seg) < 6:
                continue
            text_chars = len(re.findall(r"[\u4e00-\u9fa5A-Za-z]", seg))
            if text_chars * 2 < len(seg):
                continue
            groups[template(seg)].append((page, seg))

    def nondigit(text: str) -> str:
        return re.sub(r"[\d\s]", "", text)

    hits = 0
    for tpl, members in groups.items():
        if len(members) < min_members:
            continue
        forms = collections.Counter(s for _, s in members)
        if len(forms) < 2:
            continue
        major, major_n = forms.most_common(1)[0]
        if major_n < 3:
            continue
        for surface, count in forms.items():
            if surface == major or count > 2:
                continue
            if nondigit(surface) == nondigit(major):
                continue
            pages_of = sorted({p for p, s in members if s == surface}, key=lambda x: int(x[1:]))
            hits += 1
            rec.add("C4-同模板少数变体", " ".join(pages_of)[:60], "同模板段落", surface,
                    "同模板共 %d 处，主流写法「%s」%d 处，本写法仅 %d 处" % (len(members), major, major_n, count),
                    "比对同族文字后决定：属误识则按主流写法修正，属原件差异则保留并注明")
    return hits


# ---------------------------------------------------------------- C5 印刷页码偏移

def collect_offset_samples(pages: dict[str, str]) -> list[tuple[str, int, int, int]]:
    """收集页脚印刷页码样本：[(页键, PDF页序, 印刷页码, 印刷总页数)]。

    只认两种形态：「第N页 / 共M页」（可在段内任意位置）与整段即「N / M」的页码标记
    （整段匹配，避免把 2025/1/5 一类日期误判为页码）。
    """
    samples: list[tuple[str, int, int, int]] = []
    for page, body in pages.items():
        pdf_no = int(page[1:])
        for seg in segments(body):
            match = re.search(r"第\s*(\d+)\s*页\s*[/／]\s*共\s*(\d+)\s*页", seg)
            if match:
                samples.append((page, pdf_no, int(match.group(1)), int(match.group(2))))
                continue
            match = re.fullmatch(r"\s*(\d{1,3})\s*[/／]\s*(\d{1,3})\s*", seg)
            if match:
                printed, total = int(match.group(1)), int(match.group(2))
                if printed <= total <= 9999 and printed <= 500:
                    samples.append((page, pdf_no, printed, total))
    return samples


def probe_offset(pages: dict[str, str]) -> dict:
    """统一推定 `原件页码 = PDF页序 + offset`。

    采信条件（DECISIONS.md D13）：样本须出现 **≥2 个不同**的印刷页码；
    样本页码全部相同（如全为「1」）判为**内嵌子文档页码**（多份单据装订成一册时各自编页），
    不作推定也不报离群。推定值仅作候选，**须人工确认后填入 `--offset`，不得硬编码**（D10）。
    """
    samples = collect_offset_samples(pages)
    result: dict = {"samples": samples, "offset": None, "support": 0, "distinct": 0, "diffs": {}, "reason": ""}
    if not samples:
        result["reason"] = "卷内未检出页脚印刷页码样本，无法标定"
        return result
    printed_values = {printed for _, _, printed, _ in samples}
    result["distinct"] = len(printed_values)
    if len(printed_values) < 2:
        result["reason"] = (
            "样本无区分度（全部为 %s），属内嵌子文档页码或单页单据页码，不足以推定全卷 offset；"
            "如需确定原件页码，请取页脚印刷页码逐页核读" % "、".join(str(v) for v in sorted(printed_values))
        )
        return result
    diffs = collections.Counter(printed - pdf_no for _, pdf_no, printed, _ in samples)
    offset, support = diffs.most_common(1)[0]
    result["offset"] = offset
    result["support"] = support
    result["diffs"] = {int(k): int(v) for k, v in diffs.items()}
    result["reason"] = "页脚页码众数支持 offset=%d（%d/%d 样本）" % (offset, support, len(samples))
    if support * 2 < len(samples):
        result["reason"] += "；但众数占比不足半数，置信不足，须逐页核读"
    return result


def rule_c5(pages: dict[str, str], rec: Recorder, declared_offset: int | None) -> dict:
    """印刷页码 ↔ 锚点偏移（推定逻辑见 probe_offset）。"""
    probe = probe_offset(pages)
    offsets = probe["samples"]
    stat: dict = {"样本数": len(offsets)}
    if not offsets:
        return stat
    if probe["offset"] is None:
        stat["说明"] = probe["reason"]
        return stat
    main_diff, main_n = probe["offset"], probe["support"]
    stat["推定 offset（原件页码 = PDF页序 + offset）"] = main_diff
    stat["支持样本数"] = main_n
    stat["样本"] = ["%s：印刷 %d" % (p, printed) for p, _, printed, _ in offsets[:12]]
    for page, pdf_no, printed, total in offsets:
        if printed - pdf_no != main_diff:
            rec.add("C5-印刷页码偏移", page, "页脚页码", "%d / %d" % (printed, total),
                    "全卷 %d 处页脚推定 offset=%d，本页为 %d" % (main_n, main_diff, printed - pdf_no),
                    "核对本页页码；若属原件页码印刷差异则保留")
    if declared_offset is not None and declared_offset != main_diff:
        rec.add("C5-印刷页码偏移", "全卷", "声明的 offset", str(declared_offset),
                "调用方声明 offset=%d，页脚核定 offset=%d" % (declared_offset, main_diff),
                "更正声明的 offset（正文引用页码以核定值为准）")
    return stat


# ---------------------------------------------------------------- C6 跨页合计闭合

def rule_c6(pages: dict[str, str], rec: Recorder) -> int:
    """跨页累计同列数值，遇到「合计/小计」行即比对；遇到新表表头则重置累计。

    表头判定：一行中 ≥2 个单元格命中 HEADER_WORDS；用于避免把上一张表的余额带入下一张表。
    已知边界：单元格被 OCR 合并成单列的表格（如部分入库单）无法列比对，本规则静默跳过。

    2.2.x 口径修正（由历史多页材料误报倒逼）：
      · **列宽不齐**的行（OCR 省略空单元格，或长单元格被拆成多格）会使同一个数值落到不同列，
        从而把本来精确闭合的合计算成「不闭合」——实测 P35「借款金额合计 3,669.58」被误报为
        与「同列 3 行之和 729.58」不符，实为第 4 行少了一个左侧空单元格导致列错位。
        处置：以本表**多数行列宽**为基准，少数派行按右移回填（假定缺的是左侧单元格），并在依据中注明。
      · 列宽种类 ≥3 且无多数派时，判为「列对齐不可靠」，**不作列求和**，只提示回原件核读
        （实测 P43 一页内混排 5／6／7／8 列四种行宽，任何按列求和都不成立）。
    """
    hits = 0
    buffer: list[tuple[str, list[str]]] = []

    def flush(page_of_total: str, total_cells: list[str]) -> None:
        nonlocal hits, buffer
        pending, buffer = buffer, []
        if len(pending) < 3:
            return
        widths = collections.Counter(len(cells) for _, cells in pending)
        modal, modal_count = widths.most_common(1)[0]
        if len(widths) >= 3 or modal_count < 2:
            hits += 1
            rec.add("C6-列对齐不可靠", page_of_total, "合计行", " ".join(total_cells)[:60],
                    "本表 %d 行列宽有 %d 种（%s），列对齐不可靠，未作列求和核对"
                    % (len(pending), len(widths),
                       "、".join("%d列×%d行" % (width, count) for width, count in sorted(widths.items()))),
                    "回原件核读该表明细与合计（列错位的表不能靠列求和核对）")
            return

        col_sum: dict[int, Decimal] = {}
        col_cnt: dict[int, int] = {}
        shifted = 0
        for _page, cells in pending:
            offset = modal - len(cells)
            if offset > 0:
                shifted += 1
                cells = [""] * offset + list(cells)
            for index, cell in enumerate(cells):
                value = to_decimal(cell)
                if value is None or _looks_like_identifier(cell):
                    continue
                col_sum[index] = col_sum.get(index, Decimal(0)) + value
                col_cnt[index] = col_cnt.get(index, 0) + 1

        for index, cell in enumerate(total_cells):
            value = to_decimal(cell)
            if value is None or col_cnt.get(index, 0) < 3:
                continue
            if abs(col_sum[index] - value) > AMOUNT_TOLERANCE:
                hits += 1
                reason = "同列前述 %d 行之和为 %s" % (col_cnt[index], col_sum[index])
                if shifted:
                    reason += "；表内有 %d 行列宽与多数行不一致，已按右移回填" % shifted
                rec.add("C6-合计闭合", page_of_total, "合计行第 %d 列" % (index + 1), cell,
                        reason,
                        "核对明细与合计；若明细跨页或跨表，请合并全部分项后复核")

    for page in sorted(pages, key=lambda x: int(x[1:])):
        for cells in cell_rows(pages[page]):
            joined = " ".join(cells)
            # 2026-09-27 修正（P1 C-5）：**合计行优先判定**。原顺序先判表头，而 HEADER_RE 是
            # 宽子串匹配（序号|项目|名称|金额|数量|单价|日期|单位|批次|规格|余额|往来|订单|编号）——
            # 一行「项目 数量 单价 金额 合计 …」会被判为表头并 `buffer = []` 清空缓冲，
            # 于是该表的合计**永不核对**（静默漏报）。合计行含表头词是常态，故先后不可换回。
            if TOTAL_RE.search(joined):
                flush(page, cells)
                continue
            header_hits = sum(1 for cell in cells if HEADER_RE.search(cell))
            if header_hits >= 2:
                buffer = []
                continue
            buffer.append((page, cells))
    return hits


def _looks_like_identifier(token: str) -> bool:
    """长数字串（流水号、账号、票号、批号）不参与合计比对。"""
    digits = re.sub(r"\D", "", token)
    return len(digits) > 12


# ---------------------------------------------------------------- 主流程

def load_pages(path: Path) -> tuple[dict[str, str], int | None]:
    text = path.read_text(encoding="utf-8")
    parts = ANCHOR_SPLIT_RE.split(text)
    pages: dict[str, str] = {}
    offset: int | None = None
    for index in range(1, len(parts) - 1, 2):
        match = ANCHOR_RE.search(parts[index])
        if not match:
            continue
        page_no = int(match.group(1))
        pages["P%d" % page_no] = parts[index + 1]
        if match.group(2) is not None:
            offset = int(match.group(2)) - page_no
    return pages, offset


def write_report(path: Path, rec: Recorder, source: Path, stats: dict, offset: int | None) -> None:
    by_rule: dict[str, list[dict]] = collections.defaultdict(list)
    for item in rec.items:
        by_rule[item["rule"]].append(item)
    out = [
        "# 跨页一致性核查报告（只标记，不改写）",
        "",
        "**源文件**：`%s`" % source,
        "**生成时间**：%s" % datetime.now().isoformat(timespec="seconds"),
        "**锚点声明 offset**：%s" % ("无" if offset is None else offset),
        "**待核合计**：%d 处" % len(rec.items),
        "",
        "> 本层规则（C1—C6）一律**只标记不改写**：跨页依据属族规律／分布性质，不构成唯一解；"
        "凡编号、票号、身份证号、银行账号等**不可自洽验证**的标识串，必须回原件逐字核读。",
        "",
        "## 统计",
        "",
    ]
    for key, value in stats.items():
        out.append("- **%s**：%s" % (key, json.dumps(value, ensure_ascii=False) if isinstance(value, (dict, list)) else value))
    for rule in sorted(by_rule):
        items = by_rule[rule]
        out += ["", "## %s（%d 处）" % (rule, len(items)), "",
                "| 编号 | 页 | 位置 | 内容 | 依据 | 处置建议 |", "|---|---|---|---|---|---|"]
        for item in items:
            out.append("| %s | %s | %s | `%s` | %s | %s |" % (
                item["id"], item["page"], item["where"],
                str(item["content"]).replace("|", "/")[:80],
                item["reason"].replace("|", "/"), item["suggestion"].replace("|", "/")))
    path.write_text("\n".join(out) + "\n", encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description="paddle-ocr 跨页一致性核查器（只标记）")
    parser.add_argument("input_md", help="逐页锚定的 Markdown")
    parser.add_argument("--json", dest="json_path", help="核查记录 JSON（默认同目录 _crosscheck.json）")
    parser.add_argument("--report", dest="report_path", help="人读报告（默认同目录 _crosscheck.md）")
    parser.add_argument("--field-file", help="自定义字段名清单（每行一个）")
    parser.add_argument("--no-c6", action="store_true", help="跳过 C6 跨页合计闭合")
    args = parser.parse_args()

    source = Path(args.input_md).expanduser()
    if not source.is_file():
        print("输入文件不存在：%s" % source, file=sys.stderr)
        return 2

    pages, offset = load_pages(source)
    if not pages:
        print("未发现页锚点（<!-- ===== PDF页序 Pn ===== -->）；请先由 convert.py 生成", file=sys.stderr)
        return 2

    field_path = None
    if args.field_file:
        field_path = Path(args.field_file).expanduser()
    else:
        default_path = Path(__file__).resolve().parent / "references" / "field_names.txt"
        field_path = default_path if default_path.is_file() else None

    fields = DEFAULT_FIELDS
    if field_path is not None and field_path.is_file():
        loaded = [line.lstrip("\ufeff").strip() for line in field_path.read_text(encoding="utf-8-sig").splitlines()
                  if line.strip() and not line.lstrip().startswith("#")]
        if loaded:
            fields = loaded
            print("字段清单：%d 个（%s）" % (len(loaded), field_path))
    elif args.field_file:
        print("未找到字段清单 %s，改用内置默认清单（%d 个）" % (field_path, len(DEFAULT_FIELDS)), file=sys.stderr)
    else:
        print("未找到默认字段清单 references/field_names.txt，改用内置默认清单（%d 个）" % len(DEFAULT_FIELDS),
              file=sys.stderr)

    rec = Recorder()
    stats: dict = {"文档": source.name, "页数": len(pages)}
    stats["C1 标识串族"] = rule_c1(pages, rec)
    stats["C2 字段值"] = rule_c2(pages, rec, fields)
    stats["C3 编号内嵌日期不符"] = rule_c3(pages, rec)
    stats["C4 同模板少数变体"] = rule_c4(pages, rec)
    stats["C5 印刷页码"] = rule_c5(pages, rec, offset)
    if not args.no_c6:
        stats["C6 合计不闭合"] = rule_c6(pages, rec)
    json_path = Path(args.json_path).expanduser() if args.json_path else source.parent / "_crosscheck.json"
    payload = {
        "source": str(source),
        "generated_at": datetime.now().isoformat(timespec="seconds"),
        "anchor_offset": offset,
        "counts": {"pending": len(rec.items), "applied": 0},
        "stats": stats,
        "items": rec.items,
    }
    json_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    report_path = Path(args.report_path).expanduser() if args.report_path else source.parent / "_crosscheck.md"
    write_report(report_path, rec, source, stats, offset)

    print("跨页核查完成：待核 %d 处" % len(rec.items))
    print("记录：%s" % json_path)
    print("报告：%s" % report_path)
    by_rule = collections.Counter(item["rule"] for item in rec.items)
    for rule, count in sorted(by_rule.items()):
        print("  %-18s %d" % (rule, count))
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
