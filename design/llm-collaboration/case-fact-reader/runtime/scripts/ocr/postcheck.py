#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.9"
# dependencies = [
#   "pypdfium2>=4.30.0",
# ]
# ///
"""转换后自检：**内容幻觉/退化** 与 **整块漏收录** 两路核验。

为什么必须有这一层（来源：2026-09-25《审判监督指导》第 70 辑 248 页实跑复盘）
--------------------------------------------------------------------
PaddleOCR-VL 属视觉语言模型，实测存在两类**结构性缺陷**，且**转换流程本身不会报错**——
不主动核验就会静默进入下游：

1. **内容幻觉／重复退化（degeneration loop）**
   实测 P194 同一句式循环 **179 次**，页长由应有 ~780 字膨胀到 6,566 字（冗余 5,717 字），
   属模型**编造**的内容。若不查，5,700 余字假文本直接入库。

2. **整块漏收录（以脚注最典型）**
   实测 **54 页 / 115 条 / 10,293 字脚注全部未收录**，而正文里的脚注标记（①②③…）却保留，
   形成「有标记无注释」。原因是整页底部的小字区被模型整体丢弃。

本脚本的立场
------------
- **只标记，不改写**（与 `cross_check.py` 同规矩）：不臆断"应该是多少"，只指出"这里必须回原件看"。
- **双源交叉**：文本一侧的退化由文本自证；漏收录一侧必须引入**独立于模型输出**的信号
  —— 扫描页图像本身的墨迹分布（模型看不到的东西才可能被它漏掉）。
- **给证据不只是给结论**：告警附页码、墨迹带 pt 区间，以及一条可直接复制的
  `high_dpi_crop.py --y-range` 裁切命令（不新增依赖，复用既有工具回原件核读）。

两路自检
--------
- **检 1 · 内容幻觉／退化**（纯文本，无需源文件）
  a) 页内 n-gram 重复（默认 8-gram ≥3 次）——抓重复退化；
  b) 重复行（≥15 字且全文 ≥3 次）——抓整段复读；
  c) 页长离群——相对全库页字数中位数，>2.0× 疑似膨胀、<0.35× 疑似漏读。
- **检 2 · 整块漏收录**（需源 PDF）
  a) 逐页渲染求「墨迹文本带」，以全库自校准的「每带字数」估算该页应有字数；
     产出字数／估算字数 比值 >2.0 或 <0.55 即告警（**一个比值同时抓膨胀与漏收录**）；
  b) 对偏短页进一步判定：若最下方墨迹带落在页面下部，且其上方存在**短横线**
     （脚注分隔线特征：细、宽、上下留白），则**高置信判为「脚注区未收录」**。

退出码
------
0 = 无告警；1 = 有告警（须回原件核读）；2 = 无法运行（缺输入／依赖）。

用法
----
    python scripts/ocr/postcheck.py "产出.md" --source "源文件.pdf"
    python scripts/ocr/postcheck.py "产出.md" --source "源文件.pdf" --archive "<归档目录>"
    python scripts/ocr/postcheck.py "产出.md"                    # 只跑检 1（纯文本）

产出
----
    _postcheck.json   机器可读
    _postcheck.md     人读（按 检1／检2 分节，含证据与下一步命令）
"""

from __future__ import annotations

import argparse
import json
import re
import statistics
import sys
from collections import Counter
from pathlib import Path

PAGE_ANCHOR_RE = re.compile(r"<!--\s*=+\s*PDF页序\s*P(\d+)\s*=+\s*-->")
CJK_RE = re.compile(r"[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]")
DEFAULT_PX_PER_PT = 2.0

# —— 检 1 阈值 ——
DEFAULT_NGRAM_N = 8
DEFAULT_NGRAM_TIMES = 3
DEFAULT_REPEAT_LINE_LEN = 15
DEFAULT_REPEAT_LINE_TIMES = 3       # 页内重复次数下限；**不能设 2**——判决书里同一代理人行
                                   # 会因不同当事人合法出现两次（实测 P9／P212 共 3 行误报）
DEFAULT_MIN_REDUNDANT_CHARS = 120   # 页内 n-gram 冗余字数下限（低于此且占比也低则不报）
DEFAULT_MIN_REDUNDANT_SHARE = 0.10  # 页内 n-gram 冗余占比下限
DEFAULT_PERIOD_RUN_MIN = 100        # 判为「重复退化」的最短等周期段长度（字）
DEFAULT_MAX_PERIOD = 200            # 等周期段的最大周期（＝可检出的最长重复单元，字）
DEFAULT_PERIOD_REPEAT_MIN = 3       # 判为「重复退化」的最少重复次数（周期巧合不足以构成退化）
DEFAULT_PAGE_MAX_RATIO = 2.0
DEFAULT_PAGE_MIN_RATIO = 0.35
MIN_PAGE_CHARS = 80           # 短于此不参与页长离群判定（封面/空白页）

# —— 检 2 阈值 ——
DEFAULT_DARK_THRESHOLD = 160  # 灰度 < 此值计为墨迹（比正文用 128 宽松，可兜住浅淡小字）
DEFAULT_MIN_DARK_PT = 0.035   # 一行墨迹像素占页宽比例下限，才计为「文本行」
DEFAULT_LOW_RATIO = 0.55      # 产出字数／估算字数 低于此值 → 疑似整块漏收录（轨道 A）
DEFAULT_LOW_DENSITY = 0.80    # 密度低于此值且版式上有脚注区 → 脚注区未收录（轨道 B）
DEFAULT_HIGH_RATIO = 2.0      # 高于此值 → 疑似膨胀/幻觉
MIN_BANDS_FOR_RATIO = 8       # 墨迹带少于此数不参与比值判定（封面/图版/空白页）
BAND_GAP_PT = 2.0             # 相邻墨迹行间隔 < 此值并入同一「带」


def log(message: str) -> None:
    print(message, flush=True)


def safe_print(message: str, file=None) -> None:
    stream = file or sys.stdout
    try:
        print(message, file=stream, flush=True)
    except UnicodeEncodeError:
        enc = getattr(stream, "encoding", None) or "utf-8"
        print(message.encode(enc, errors="replace").decode(enc, errors="replace"),
              file=stream, flush=True)


# --------------------------------------------------------------------------
# Markdown 解析
# --------------------------------------------------------------------------
def strip_markup(text: str) -> str:
    """去掉 Markdown/HTML/LaTeX 标记，只留可读文字（用于字数统计与 n-gram）。"""
    text = re.sub(r"<!--.*?-->", "", text, flags=re.S)
    text = re.sub(r"<[^>]+>", "", text)
    text = re.sub(r"\$[^$\n]{0,120}\$", "", text)
    text = re.sub(r"\\[a-zA-Z]+", "", text)
    text = re.sub(r"^#{1,6}\s*", "", text, flags=re.M)
    text = text.replace("|", "").replace("---", "")
    return text


def split_pages(md_text: str) -> dict[int, str]:
    """按页锚点切分。无锚点时返回 {0: 全文}（仍可跑检 1，但页级定位失效）。"""
    parts = re.split(r"<!--\s*=+\s*PDF页序\s*P(\d+)\s*=+\s*-->", md_text)
    if len(parts) < 3:
        return {0: md_text}
    pages: dict[int, str] = {}
    for i in range(1, len(parts), 2):
        pages[int(parts[i])] = parts[i + 1]
    return pages


RE_HTML_COMMENT = re.compile(r"<!--.*?-->", re.S)


def strip_comments(text: str) -> str:
    """去 HTML 注释。注释是**元数据**（页锚点、书眉、校勘注记），不参与内容判定。

    ⚠️ 检 2A 的「注释段」扫描**必须**先去掉注释：实测 fixture 里一条多行注释的
    第三行以 `②` 起行（「② 注释段判据必须是…」），被误当成脚注注释段，
    进而使 `defined` 非空、把整篇的「有标记无注释」判定压掉（漏报）。
    """
    return RE_HTML_COMMENT.sub("", text)


def visible_chars(text: str) -> str:
    """清零空白后的可见文字（n-gram 与字数都基于它）。"""
    return re.sub(r"\s+", "", strip_markup(text))


# --------------------------------------------------------------------------
# 检 1 · 内容幻觉 / 退化
# --------------------------------------------------------------------------
def check_ngram_repeat(pages, n, times, top_per_page=3,
                       min_redundant_chars=DEFAULT_MIN_REDUNDANT_CHARS,
                       min_redundant_share=DEFAULT_MIN_REDUNDANT_SHARE,
                       period_run_min=DEFAULT_PERIOD_RUN_MIN,
                       min_repeat_times=DEFAULT_PERIOD_REPEAT_MIN):
    """页内 n-gram 重复退化。

    **为何不只看"重复 ≥N 次"**：法律文本天然复现套语（"中华人民共和国民法典""最高人民法院"
    等），实测仅按「8-gram ≥3 次」会在 248 页里报出 133 页，全是噪声——报告被噪声淹没即等于没有报告。
    故加**冗余量门限**：单页冗余字数 ≥120 字，或冗余占比 ≥10%，才判为退化。
    实测对照：正常页套语复现冗余约 20—30 字（占 2%—4%）；真实退化页（P194）冗余 5,700 余字（占 87%）。
    """
    findings, recurrences = [], []
    for pno in sorted(pages):
        body = visible_chars(pages[pno])
        if len(body) < n * times:
            continue
        grams = Counter(body[i:i + n] for i in range(len(body) - n + 1))
        hits = [(g, c) for g, c in grams.most_common(12) if c >= times]
        if not hits:
            continue
        scored = []
        for gram, count in hits:
            redundant = (count - 1) * n
            scored.append({
                "片段": gram,
                "出现次数": count,
                "估计冗余字数": redundant,
                "冗余占比": round(redundant / len(body), 4),
            })
        scored.sort(key=lambda item: -item["估计冗余字数"])
        # 冗余量取**去重**值（两种口径，各有适用条件）：
        #   · 等周期段**构成退化**时，用精确值「段长 − 周期」——把多出的重复副本全部去掉的字数。
        #     实测 P194：4,639 − 64 = 4,575，与人工测量一致。
        #   · 否则用「重复副本位置并集」。**不能无条件用等周期段的值**：
        #     正文里偶发的一小段短周期（如周期 2、段长 40）会算出 `40−2=38` 这样极小的冗余，
        #     把整页的预筛压掉，实测使「套语复现」从 67 页掉到 0 页（误抑制）。
        run = longest_periodic_run(body)
        is_degenerate = bool(run) and run["段长"] >= period_run_min \
            and run["重复次数"] >= min_repeat_times
        if is_degenerate:
            total = max(0, run["段长"] - run["周期"])
        else:
            total = redundant_chars(body, [(item["片段"], item["出现次数"]) for item in scored])
        total = min(total, len(body))
        share = total / len(body)
        if total < min_redundant_chars and share < min_redundant_share:
            continue

        # 结构性判定：退化会产生**短周期连续重复**（同一单元几乎等距连排），
        # 而正常套语复现的间隔是不规则的 —— 用这一条把二者分开（run 已在上方算出）。
        top = scored[0]
        gaps = _gram_gaps(body, top["片段"])
        uniform = bool(gaps) and len(gaps) >= 4 and             (max(gaps) - min(gaps)) / max(1, statistics.median(gaps)) <= 0.35
        record = {
            "页": pno,
            "页字数": len(body),
            "冗余字数合计": total,
            "冗余占比": round(share, 4),
            "片段": scored[:top_per_page],
            "最长等周期段": run,
            "复现等距": uniform,
            "复现间隔中位": int(statistics.median(gaps)) if gaps else None,
        }
        if is_degenerate:
            findings.append({**record, "判定": "重复退化（模型编造）"})
        else:
            recurrences.append(record)
    findings.sort(key=lambda f: -f["冗余字数合计"])
    recurrences.sort(key=lambda f: -f["冗余字数合计"])
    return findings, recurrences


def redundant_chars(text: str, grams):
    """**去重后**的冗余字数 = 「重复副本」字符位置的并集长度。

    ⚠️ 不能用 `Σ(出现次数−1)×片段长度`：相邻的 n-gram 窗口测的是**同一段冗余**，
    实测 P194 按 Σ 算得 17,184 字 > 页长 6,544 字（占比 262.6%），数字自相矛盾、报告不可信。
    改法：对每个片段，其**最早一次出现**视为原始，其余出现位置的全部字符标为「重复副本」，
    再取并集长度 —— 结果必然 ≤ 页字数，且与人工测量的真实冗余量级一致
    （实测 P194：Σ 为 17,184 → 去重后约 4,575，与「段长 4,639 − 周期 64」吻合）。
    """
    marked = bytearray(len(text))
    for gram, _count in grams:
        if not gram:
            continue
        starts = [m.start() for m in re.finditer(re.escape(gram), text)]
        for p in starts[1:]:                 # 首次出现视为原始，其余为副本
            end = min(p + len(gram), len(text))
            for i in range(p, end):
                marked[i] = 1
    return sum(marked)


def _gram_gaps(text: str, gram: str):
    """某片段在文中的连续出现间隔（用于判断「等距复现」）。"""
    import re as _re
    pos = [m.start() for m in _re.finditer(_re.escape(gram), text)]
    return [pos[i + 1] - pos[i] for i in range(len(pos) - 1)]


def longest_periodic_run(text: str, max_period: int = DEFAULT_MAX_PERIOD):
    """找最长「短周期连续重复」段（退化的结构性指纹）。

    对每个周期 p（2..max_period），扫描满足 text[j] == text[j-p] 的最长连续段；
    返回 {周期, 段长, 重复次数, 模式}。
    实测对照：退化页 P194 周期 32、段长 5,700 余字、重复 180 次；
    正常页（套语复现）无任何 ≥100 字的等周期段。

    ⚠️ `max_period` **不能设小**：周期上限＝可检出的最长重复单元。
    原设 64，则「单元 80 字 × 重复 20 次」这类退化**完全检不出**（漏报），
    故放宽到 200（成本仅 O(字数×周期)，且只对通过 n-gram 预筛的少数页执行）。
    误报风险极低：要求 ≥100 字的等周期段且重复 ≥3 次，巧合不可能达成。
    """
    best = None
    n = len(text)
    for p in range(2, max_period + 1):
        j = p
        while j < n:
            if text[j] == text[j - p]:
                k = j
                while k < n and text[k] == text[k - p]:
                    k += 1
                start = j - p
                run_len = k - start
                if best is None or run_len > best["段长"]:
                    best = {"周期": p, "段长": run_len,
                            "重复次数": round(run_len / p, 1),
                            "模式": text[start:start + p]}
                j = k
            else:
                j += 1
    return best


def check_repeat_lines(pages, min_len, times, top=20):
    """整段复读：**同一页内**同一行重复 ≥`times`（默认 3）次。

    ⚠️ 判据必须落在「页内」——若按「全库出现 ≥3 次」判，会把**公文标准称谓**误报：
    实测第 70 辑的「各省、自治区、直辖市高级人民法院，解放军军事法院，新疆维吾尔自治区
    高级人民法院生产建设兵团分院：」在 5 个不同页各出现 1 次（每页一份通知各自的抬头），
    属**正常格式**，却因全库计数 5 被判为复读。
    而真正的复读（退化）形态是**同一页内连续重复同一行**。

    ⚠️ 次数下限也**不能设 2**：判决书里「委托诉讼代理人：徐娟，北京市中瑞律师事务所律师。」
    会因**同一律所代理多个当事人**而在同一页合法出现两次（实测 P212 两行、P9 一行共 3 处误报）。
    退化是「连续重复数十次」，取 ≥3 已足够灵敏且不误报。
    """
    hits = []
    for pno in sorted(pages):
        per_page: Counter = Counter()
        for line in strip_markup(pages[pno]).splitlines():
            line = line.strip()
            if len(line) < min_len or line.startswith("<!--"):
                continue
            per_page[line] += 1
        for line, count in per_page.most_common():
            if count < times:
                continue
            hits.append({"行": line[:80], "页内次数": count, "页": pno})
    hits.sort(key=lambda item: -item["页内次数"])
    return hits[:top]


def check_page_length(pages, max_ratio, min_ratio):
    """页长离群：**膨胀方向计入告警**；偏短方向降级为提示。

    ⚠️ 偏短方向不能直接判「漏读」：低字数页往往是**图版页／版权页／空白页**（本来就字少）。
    实测第 70 辑 P89／P141（各 137 字）、P248（81 字）均属图版页，被判「疑似漏读」即误报。
    故：偏短只作**提示**并注明「须与检 2B 的低墨迹页清单交叉核验」，
    真正判漏收录交给检 2B（它有独立于文本的墨迹证据）。
    """
    lengths = {p: len(visible_chars(t)) for p, t in pages.items()}
    pool = [v for v in lengths.values() if v >= MIN_PAGE_CHARS]
    if len(pool) < 5:
        return [], [], {}
    meta = {"中位页字数": int(statistics.median(pool)), "参与统计页数": len(pool)}
    median = statistics.median(pool)
    findings, hints = [], []
    for pno, size in sorted(lengths.items()):
        if size < MIN_PAGE_CHARS:
            continue
        ratio = size / median if median else 0
        if ratio > max_ratio:
            findings.append({"页": pno, "字数": size, "中位数": int(median),
                             "比值": round(ratio, 2), "判定": "疑似膨胀／幻觉"})
        elif ratio < min_ratio:
            hints.append({"页": pno, "字数": size, "中位数": int(median),
                          "比值": round(ratio, 2),
                          "判定": "显著偏短（提示，未计入告警）",
                          "需交叉核验": True})
    findings.sort(key=lambda f: -f["比值"])
    hints.sort(key=lambda f: f["比值"])
    return findings, hints, meta


# --------------------------------------------------------------------------
# 检 2A · 脚注标记无对应注释（文本型：高召回）
# --------------------------------------------------------------------------
# 模型输出的上标标记形态：PaddleOCR-VL 会把上标脚注号输出为 LaTeX 数学标记
# （实测 `$ ^{①} $`、`$ ^{*} $`），也可能直接输出上标字符或独立星号。
RE_SUP_MARK = re.compile(r"\$\s*\^\{([^{}]{1,6})\}\s*\$")
RE_CIRCLED = re.compile(r"[①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳]")
RE_BARE_STAR = re.compile(r"(?<![\w*])\*{1,2}(?![\w*])")
# 注释段形态：标记后紧跟 ≥6 字的连续说明文字（脚注正文的典型起头）
NOTE_TAIL_MIN = 6


def footnote_markers(text: str):
    """抽取文本中的上标脚注标记（去重后返回出现次数与标记清单）。"""
    hits = []
    for m in RE_SUP_MARK.finditer(text):
        inner = m.group(1).strip()
        hits.extend(RE_CIRCLED.findall(inner) or ([inner] if inner and inner != "*" else []))
        if inner == "*":
            hits.append("*")
    hits.extend(RE_CIRCLED.findall(text))
    hits.extend("*" for _ in RE_BARE_STAR.finditer(text))
    return hits


def check_footnote_markers(pages):
    """**脚注标记无对应注释** 自检（文本型，高召回）。

    原理（本次实跑倒逼出来的判据）：
      PaddleOCR-VL 丢弃脚注时，**正文里的上标脚注标记会保留**，形成「有标记无注释」——
      故不必比对图像，只看产出文本自身即可高召回地发现该缺陷。

    判据：页面出现脚注标记 ⇒ 全文内应存在「**以该标记起行**且后接 ≥6 字说明」的注释段；
          找不到即判「标记无注释」。

    ⚠️ 两处必须用**原文**、不能用 `strip_markup` 后的文本（两处都踩过）：
      ① 标记本身可能写成 LaTeX（`$ ^{①} $`），`strip_markup` 会把 `$…$` 整段删掉 → 标记全丢；
      ② 注释段判据必须是「标记**起行**」，而非「标记后面有字」——行内上标后面永远有正文，
         按后者会让所有行内标记都算"已有注释"（首版据此实现，248 页命中 0 页）；
      ③ 但**必须先去掉 HTML 注释**（页锚点／书眉／校勘注记是元数据）——实测一条多行注释的
         第三行以 `②` 起行，被误判成注释段、使全篇「有标记无注释」的结论被压掉（漏报）。

    边界（如实标注）：若原文用 ①②③ 作**行内枚举**而非脚注，会把该页误报；
          报告同时给出标记样例与出现次数，便于人工一眼判定。
    """
    raw_full = "\n".join(strip_comments(pages[p]) for p in sorted(pages))

    def markers_in(text: str):
        hits = []
        for m in RE_SUP_MARK.finditer(text):
            inner = m.group(1).strip()
            if inner == "*":
                hits.append("*")
            elif inner:
                found = RE_CIRCLED.findall(inner)
                hits.extend(found if found else [inner])
        hits.extend(RE_CIRCLED.findall(text))
        hits.extend("*" for _ in RE_BARE_STAR.finditer(text))
        return hits

    all_markers = markers_in(raw_full)
    kinds = Counter(all_markers)

    def line_head_marker(line: str):
        """该行是否「以脚注标记起行」；是则返回标记，否则 None。"""
        text = line.strip()
        if not text:
            return None
        m = RE_SUP_MARK.match(text)
        if m:
            inner = m.group(1).strip()
            rest = text[m.end():].strip()
            return inner if len(rest) >= NOTE_TAIL_MIN else None
        for mark in kinds:
            if text.startswith(mark) and len(text[len(mark):].strip()) >= NOTE_TAIL_MIN:
                return mark
        return None

    defined = {mk for mk in (line_head_marker(ln) for ln in raw_full.splitlines()) if mk}

    findings = []
    for pno in sorted(pages):
        pm = markers_in(strip_comments(pages[pno]))
        if not pm:
            continue
        undefined = sorted({m for m in pm if m not in defined})
        if not undefined:
            continue
        findings.append({
            "页": pno,
            "标记出现次数": len(pm),
            "无注释的标记": undefined[:8],
            "标记样例": "".join(sorted(set(pm))[:8]),
        })

    summary = {
        "标记总数": len(all_markers),
        "标记种类": dict(kinds.most_common(8)),
        "含标记的页数": len(findings),
        "已定位到注释段的标记": sorted(defined),
        "整篇无注释段": not defined,
        "释义": ("全文未发现任何「标记起行」的注释段 → **整篇脚注均未收录**，"
               "下列含标记的页均受影响" if not defined else
               "部分标记已定位到注释段，仅列出无对应注释的页"),
    }
    return findings, summary


# --------------------------------------------------------------------------
# 检 2B · 整块漏收录（墨迹—文字一致性；渲染型：独立但召回较低）
# --------------------------------------------------------------------------
def _map_table(threshold: int) -> bytes:
    """构造 bytes.translate 映射表：< threshold（墨迹）→ 1，其余→ 0。

    随后用 `row.count(1)` 数墨迹字节 —— 两个都是 C 实现，248 页毫秒级。
    **不要用 `translate(table, delete)` 的 delete 参数**：实测该参数在本环境下不生效
    （浅色字节未被删除，行计数恒等于整行长度，会导致每页只判出 1 个墨迹带）。
    """
    return bytes(1 if i < threshold else 0 for i in range(256))


def render_ink_bands(page, dpi=72.0, dark_threshold=DEFAULT_DARK_THRESHOLD,
                     min_dark_pt=DEFAULT_MIN_DARK_PT):
    """渲染整页 → 按行统计墨迹 → 归并成「文本带」，返回 [(top_pt, bottom_pt, 墨迹像素宽度)]。

    纯 pypdfium2 + stdlib，不依赖 pillow/numpy（convert.py 的 PEP 723 已声明 pypdfium2）。
    """
    scale = dpi / 72.0
    bitmap = page.render(scale=scale)
    width, height, stride, nch = bitmap.width, bitmap.height, bitmap.stride, bitmap.n_channels
    if height <= 0 or width <= 0:
        return [], (0.0, 0.0)
    raw = bytes(bitmap.buffer)
    table = _map_table(dark_threshold)
    mapped = raw.translate(table)          # 一次整页映射，之后逐行 C 计数
    min_dark = max(1, int(width * min_dark_pt))

    rows = []          # (y, 该行墨迹字节数)
    for y in range(height):
        start = y * stride
        count = mapped[start:start + width * nch].count(1)
        if count >= min_dark:
            rows.append((y, count))
    if not rows:
        return [], (width / scale, height / scale)

    pt_per_px = 72.0 / dpi
    gap_px = max(1, int(round(BAND_GAP_PT / pt_per_px)))
    bands = []
    start_y, prev_y = rows[0][0], rows[0][0]
    peak = rows[0][1]
    for y, count in rows[1:]:
        if y - prev_y > gap_px:
            bands.append((start_y * pt_per_px, (prev_y + 1) * pt_per_px, peak / nch / scale))
            start_y, peak = y, count
        prev_y = y
        peak = max(peak, count)
    bands.append((start_y * pt_per_px, (prev_y + 1) * pt_per_px, peak / nch / scale))
    return bands, (width / scale, height / scale)


def find_footnote_region(bands, page_height_pt, body_band_h=None):
    """识别「脚注区」：页面底部一段**带高明显偏小**的连续文本带。

    为什么不用"找分隔横线"：实测正文与脚注之间的那条分隔线是**0.5pt 浅灰线**，
    72 dpi 灰度渲染后像素值高于墨迹阈值，**检不出来**（首版据此实现，248 页命中 0 页）。
    改用一个更可靠、不依赖浅线的版式事实：**脚注字号小于正文**，
    其文本带高度随之偏小（实测正文带 8—9pt、脚注带 6pt），且自页底连续成段。

    判据：
      ① 自页底向上，取带高 ≤0.80×**正文带高**、且相邻间距 ≤2.5×带高 的最长连续段；
         （正文带高取自全库校准值；**不用页内中位数**——脚注密集页的带高中位数本身
          就落在脚注带上，阈值会随之失效，实测仅能命中 2/54 页）
      ② 该段 ≥3 条带；
      ③ 段顶位于页面下半部（>50% 页高）。
    返回 {起带, 止带, 带数, 段顶_pt, 段底_pt, 中位带高}；不成立返回 None。
    """
    if len(bands) < 4:
        return None
    heights = [bot - top for top, bot, _ in bands]
    hmed = body_band_h if body_band_h else statistics.median(heights)
    if hmed <= 0:
        return None
    limit = 0.80 * hmed
    region = [len(bands) - 1]
    for i in range(len(bands) - 2, -1, -1):
        h = heights[i]
        gap = bands[i + 1][0] - bands[i][1]
        near_h = max(h, heights[i + 1])
        if h <= limit and gap <= 2.5 * max(near_h, 1.0):
            region.append(i)
        else:
            break
    region.reverse()
    if len(region) < 3:
        return None
    top_pt = bands[region[0]][0]
    if top_pt <= page_height_pt * 0.50:
        return None
    return {
        "起带": region[0], "止带": region[-1], "带数": len(region),
        "段顶_pt": round(top_pt, 1), "段底_pt": round(bands[region[-1]][1], 1),
        "正文带高": round(hmed, 1),
        "该段带高": round(statistics.median([heights[i] for i in region]), 1),
    }


def check_ink_consistency(source_path: Path, pages, low_ratio, high_ratio,
                          low_density_ratio=DEFAULT_LOW_DENSITY, dpi=72.0):
    """逐页比对「墨迹量」与「产出字数」。返回 (findings, summary)。"""
    try:
        import pypdfium2 as pdfium            # noqa: PLC0415
    except ImportError:
        return None, {"skip": True, "reason": "未安装 pypdfium2，检 2 跳过"}

    doc = pdfium.PdfDocument(str(source_path))
    try:
        total = len(doc)
        samples = []           # (页, 字数, 带数)
        band_cache = {}
        for idx in range(total):
            pno = idx + 1
            bands, (pw, ph) = render_ink_bands(doc[idx], dpi=dpi)
            band_cache[pno] = (bands, pw, ph)
            samples.append((pno, len(visible_chars(pages.get(pno, ""))), len(bands)))

        pool = [(c, b) for _, c, b in samples if b >= MIN_BANDS_FOR_RATIO and c >= MIN_PAGE_CHARS]
        if len(pool) < 5:
            return [], {"skip": True, "reason": "有效样本不足，无法自校准每带字数"}
        per_band = statistics.median([c / b for c, b in pool])
        # 正文带高：跨页汇总所有带高取中位数。正常正文页占多数，故该值代表正文行高；
        # 页内中位数会被脚注带拉低，不能用作基准（已踩过）。
        all_heights = [bot - top for pno in band_cache
                       for top, bot, _ in band_cache[pno][0]
                       if len(band_cache[pno][0]) >= MIN_BANDS_FOR_RATIO]
        body_band_h = statistics.median(all_heights) if all_heights else None
        page_median = statistics.median([c for _, c, _ in samples if c >= MIN_PAGE_CHARS] or [0])

        findings = []
        low_ink_pages = []
        for pno, chars, bands in samples:
            if bands < MIN_BANDS_FOR_RATIO:
                low_ink_pages.append({"页": pno, "产出字数": chars, "墨迹带数": bands})
                continue
            expected = bands * per_band
            ratio = chars / expected if expected else 0
            # 注意：此处**不得**用「比值在正常区间就 continue」提前跳过——
            # 轨道 B 的阈值（密度 <0.80）比轨道 A 的低门限（0.55）宽，
            # 提前跳过会让比值处于 0.55—0.80 的脚注页永远走不到轨道 B（已踩过：248 页命中 0）。
            bnds, pw, ph = band_cache[pno]

            def _crop_cmd(y_from):
                return (f'python scripts/ocr/high_dpi_crop.py "<源文件>" --pages {pno} '
                        f'--y-range {max(0, int(y_from))}:{int(ph)} --dpi 600 --out crops')

            item = {
                "页": pno,
                "产出字数": chars,
                "墨迹带数": bands,
                "按带估算字数": int(expected),
                "比值": round(ratio, 2),
                "判定": "疑似膨胀／幻觉" if ratio > high_ratio else "疑似整块漏收录",
                "轨道": "A·整体比值",
            }

            # 轨道 B（独立于比值门限）：**双条件**才判「脚注区未收录」——
            #   ① 版式上确实存在脚注区（底部一段带高偏小的连续文本带）；
            #   ② 该页单位墨迹承载的字数偏低（说明有墨迹没被转成文字）。
            # 只用 ① 会把「已正常收录脚注」的页误报；只用 ② 会把「标题多、行距大」的
            # 正常页误报（实测 40 余页比值 <0.80，其中多数并非脚注问题）。两者取交集才准。
            region = find_footnote_region(bnds, ph, body_band_h)
            if region and ratio < low_density_ratio:
                bands_above = region["起带"]
                expected_body = bands_above * per_band
                body_ratio = (chars / expected_body) if expected_body else 0
                item["脚注区"] = region
                item["线前带数"] = bands_above
                item["线后带数"] = region["带数"]
                item["正文占比"] = round(body_ratio, 2)
                item["轨道"] = "B·脚注区"
                if body_ratio >= 0.80:
                    item["高置信结论"] = (
                        f'该页底部存在脚注区（{region["带数"]} 条小字号文本带，'
                        f'{region["段顶_pt"]}—{region["段底_pt"]}pt），'
                        f'而正文已完整收录（正文占比 {body_ratio:.2f}）→ **脚注区整体未收录**')
                    item["判定"] = "脚注区未收录"
                else:
                    item["高置信结论"] = None
                    item["判定"] = "正文亦偏短（需人工确认是否整块漏收录）"
                if ratio > high_ratio:
                    # 一页可以同时「有脚注区」且「整体膨胀」（退化把页撑大）——两条结论都要给
                    item["兼有膨胀"] = True
                    item["判定"] = item["判定"] + " ＋ 疑似膨胀／幻觉"
                item["回原件命令"] = _crop_cmd(region["段顶_pt"])
                findings.append(item)
                continue

            if ratio > high_ratio or ratio < low_ratio:
                item["末带_pt"] = [round(bnds[-1][0], 1), round(bnds[-1][1], 1)] if bnds else None
                item["页高_pt"] = round(ph, 1)
                item["高置信结论"] = None
                item["回原件命令"] = _crop_cmd(bnds[len(bnds) // 2][0] if bnds else 0)
                findings.append(item)
        findings.sort(key=lambda f: (f["判定"], -abs(f["比值"] - 1)))
        ratios = sorted(round(c / (b * per_band), 3) for _, c, b in samples
                        if b >= MIN_BANDS_FOR_RATIO and b * per_band)
        def _pct(q):
            if not ratios:
                return None
            return ratios[min(len(ratios) - 1, int(len(ratios) * q))]
        return findings, {
            "每带字数基准": round(per_band, 2),
            "正文带高基准": round(body_band_h, 2) if body_band_h else None,
            "中位页字数": int(page_median),
            "参与统计页数": len(pool),
            "低墨迹页": low_ink_pages,
            "渲染dpi": dpi,
            "比值分布": {"最小": ratios[0] if ratios else None, "p05": _pct(0.05),
                      "p25": _pct(0.25), "中位": _pct(0.5), "p75": _pct(0.75),
                      "p95": _pct(0.95), "最大": ratios[-1] if ratios else None},
            "逐页": [{"页": p, "产出字数": c, "墨迹带数": b,
                    "比值": round(c / (b * per_band), 3) if b * per_band else None}
                   for p, c, b in samples],
        }
    finally:
        try:
            doc.close()
        except Exception:      # noqa: BLE001
            pass


# --------------------------------------------------------------------------
# 报告
# --------------------------------------------------------------------------
def build_report(payload) -> str:
    lines = ["# 转换后自检报告（内容幻觉／退化 · 脚注标记无注释 · 整块漏收录）", ""]
    lines.append(f"**源文件**：`{payload['source'] or '（未提供，检 2 跳过）'}`")
    lines.append(f"**产出文件**：`{payload['markdown']}`")
    lines.append(f"**页数**：{payload['page_count']}　**生成时间**：{payload['created_at']}")
    lines.append("")
    verdict = "**无告警**" if payload["verdict"] == "pass" else "**有告警，须回原件核读**"
    lines.append(f"## 判定：{verdict}")
    lines.append("")
    lines.append(f"- 检 1 内容幻觉／退化：**{len(payload['degeneration']['ngram'])} 页重复退化**，"
                 f"{len(payload['degeneration'].get('recurrence') or [])} 页套语复现（非退化），"
                 f"{len(payload['degeneration']['repeat_lines'])} 行页内整段复读，"
                 f"{len(payload['degeneration']['page_length'])} 页页长膨胀"
                 f"（另 {len(payload['degeneration'].get('page_length_hints') or [])} 页偏短提示，未计入告警）")
    fnd = payload.get("footnote") or {}
    if fnd.get("标记总数"):
        lines.append(f"- 检 2A 脚注标记无注释：**{len(fnd.get('findings') or [])} 页**"
                     f"（全文脚注标记 {fnd['标记总数']} 个"
                     f"{'，**且无任何注释段**' if fnd.get('整篇无注释段') else ''}）")
    ink = payload.get("ink") or {}
    if ink.get("skip"):
        lines.append(f"- 检 2 整块漏收录：跳过（{ink.get('reason')}）")
    else:
        _fs = ink.get("findings") or []
        lines.append(f"- 检 2 整块漏收录：{len(_fs)} 页命中"
                     f"（含 **{sum(1 for f in _fs if f.get('判定') == '脚注区未收录')} 页高置信「脚注区未收录」**）")
    lines.append("")
    lines.append("> 本层**只标记、不改写**：不臆断「应该是多少」，只指出「这里必须回原件看」。")
    lines.append("")

    # 检 1a
    lines.append("---")
    lines.append("")
    lines.append("## 检 1 · 内容幻觉／退化（纯文本自证）")
    lines.append("")
    lines.append("### 1a 页内重复退化（结构性判据：短周期连续重复）")
    lines.append("")
    ngram = payload["degeneration"]["ngram"]
    if not ngram:
        lines.append("无命中。")
    else:
        lines.append("| 页 | 页字数 | 页冗余占比 | 等周期段 | 该片段冗余字数 | 重复片段 | 次数 |")
        lines.append("|---|---|---|---|---|---|---|")
        for item in ngram:
            run = item.get("最长等周期段") or {}
            run_txt = (f"周期{run.get('周期')}／{run.get('段长')}字"
                       if run else "—")
            for seg in item["片段"]:
                lines.append(f"| P{item['页']} | {item['页字数']} | {item['冗余占比']:.0%} "
                             f"| {run_txt} | {seg['估计冗余字数']} "
                             f"| `{seg['片段']}` | {seg['出现次数']} |")
    rec = payload["degeneration"].get("recurrence") or []
    if rec:
        lines.append("")
        lines.append("### 1a′ 套语复现（**非退化**，仅供参考，不计入告警）")
        lines.append("")
        lines.append("> 冗余字数已按「重复副本位置并集」**去重**（不会出现 Σ 重叠 n-gram 导致的 >100% 占比）。")
        lines.append(">")
        lines.append("> 判据：有冗余量，但**未构成短周期连续重复**（间隔不规则）——属法律文本套语复现，")
        lines.append("> 例如「年《民事证据规定》」「疫情或者疫情防控」在一页内多条目重复出现。")
        lines.append("")
        lines.append("| 页 | 页字数 | 冗余字数 | 冗余占比 | 复现间隔中位 | 片段 |")
        lines.append("|---|---|---|---|---|---|")
        for item in rec[:15]:
            lines.append(f"| P{item['页']} | {item['页字数']} | {item['冗余字数合计']} "
                         f"| {item['冗余占比']:.1%} | {item['复现间隔中位']} "
                         f"| `{item['片段'][0]['片段']}` |")
    lines.append("")
    lines.append("### 1b 页内整段复读（**同一页内**同一行 ≥3 次）")
    lines.append("")
    rl = payload["degeneration"]["repeat_lines"]
    if not rl:
        lines.append("无命中。")
    else:
        lines.append("| 页 | 页内次数 | 行内容 |")
        lines.append("|---|---|---|")
        for item in rl:
            lines.append(f"| P{item['页']} | {item['页内次数']} | {item['行']} |")
        lines.append("")
        lines.append("> 判据落在**页内**：跨页各出现一次的文本（如公文标准称谓「各省、自治区、"
                     "直辖市高级人民法院…」）属正常格式，不计入。")
    lines.append("")
    lines.append("### 1c 页长膨胀（**仅膨胀方向计入告警**）")
    lines.append("")
    pl = payload["degeneration"]["page_length"]
    if not pl:
        lines.append("无命中。")
    else:
        lines.append("| 页 | 字数 | 中位页字数 | 比值 | 判定 |")
        lines.append("|---|---|---|---|---|")
        for item in pl:
            lines.append(f"| P{item['页']} | {item['字数']} | {item['中位数']} "
                         f"| {item['比值']} | {item['判定']} |")
    hints = payload["degeneration"].get("page_length_hints") or []
    if hints:
        lines.append("")
        lines.append(f"#### 页长偏短提示（{len(hints)} 页，**未计入告警**）")
        lines.append("")
        lines.append("> 低字数页往往是**图版页／版权页／空白页**（本来就字少），故**不断言漏读**；")
        lines.append("> 真正判「漏收录」以**检 2B**（有独立于文本的墨迹证据）为准，两者须交叉核验。")
        lines.append("")
        lines.append("| 页 | 字数 | 中位页字数 | 比值 |")
        lines.append("|---|---|---|---|")
        for item in hints[:30]:
            lines.append(f"| P{item['页']} | {item['字数']} | {item['中位数']} | {item['比值']} |")
    lines.append("")

    # 检 2
    lines.append("---")
    lines.append("")
    lines.append("## 检 2A · 脚注标记无对应注释（纯文本，高召回）")
    lines.append("")
    fnd = payload.get("footnote") or {}
    if not fnd or not fnd.get("标记总数"):
        lines.append("全文未发现脚注标记，无需核验。")
    else:
        lines.append(f"全文脚注标记 **{fnd['标记总数']} 个**："
                     + "、".join(f"`{k}`×{v}" for k, v in (fnd.get("标记种类") or {}).items()))
        lines.append("")
        lines.append(f"**已定位到「标记起行」的注释段**："
                     f"{('、'.join(fnd['已定位到注释段的标记']) if fnd.get('已定位到注释段的标记') else '无')}")
        lines.append("")
        lines.append(f"> {fnd.get('释义', '')}")
        lines.append(">")
        lines.append("> 判据：标记若为脚注号，全文应存在**以该标记起行**且后接说明文字的注释段；")
        lines.append("> 找不到即判「有标记无注释」。")
        lines.append(">")
        lines.append("> **边界**：若原文把 ①②③ 用作行内枚举（如 CIP 数据的中图分类号「Ⅰ. ①审…」），")
        lines.append("> 该页会被误报；下表已给出标记样例与出现次数，便于一眼排除。")
        if fnd.get("findings"):
            lines.append("")
            lines.append("| 页 | 标记出现次数 | 无注释的标记 | 标记样例 |")
            lines.append("|---|---|---|---|")
            for item in fnd["findings"]:
                lines.append(f"| P{item['页']} | {item['标记出现次数']} "
                             f"| {''.join(item['无注释的标记'])} | {item['标记样例']} |")
    lines.append("")
    lines.append("---")
    lines.append("")
    lines.append("## 检 2B · 整块漏收录（墨迹—文字一致性；独立但召回较低）")
    lines.append("")
    if ink.get("skip"):
        lines.append(f"跳过：{ink.get('reason')}")
    else:
        lines.append(f"自校准基准：每墨迹带 **{ink['每带字数基准']}** 字"
                     f"（由 {ink['参与统计页数']} 页中位数得出）")
        lines.append("")
        fs = ink.get("findings") or []
        if not fs:
            lines.append("无命中。")
        else:
            lines.append("| 页 | 产出字数 | 墨迹带数 | 按带估算 | 比值 | 轨道 | 判定 |")
            lines.append("|---|---|---|---|---|---|---|")
            for item in fs:
                lines.append(f"| P{item['页']} | {item['产出字数']} | {item['墨迹带数']} "
                             f"| {item['按带估算字数']} | {item['比值']} "
                             f"| {item.get('轨道', '—')} | {item['判定']} |")
            foot = [f for f in fs if f.get("判定") == "脚注区未收录"]
            if foot:
                lines.append("")
                lines.append("### 高置信：脚注区整体未收录（轨道 B·脚注分隔线）")
                lines.append("")
                lines.append("> 判据（**双条件**）：①版式上确有脚注区——页面底部一段带高偏小的连续文本带"
                             "（脚注字号小于正文，实测 6pt vs 8—9pt）；②该页密度偏低——"
                             "脚注区前的正文带数×每带字数 ≈ 产出字数，说明正文收全、**脚注区的墨迹没被转成文字**。")
                lines.append(">")
                lines.append("> 不用「找分隔横线」的原因：该线是 0.5pt 浅灰线，72 dpi 灰度下高于墨迹阈值，检不出来。")
                lines.append("")
                for item in foot:
                    rg = item["脚注区"]
                    lines.append(f"- **P{item['页']}**　脚注区 {rg['段顶_pt']}—{rg['段底_pt']}pt"
                                 f"（{rg['带数']} 条带，带高 {rg['该段带高']}pt vs 正文 "
                                 f"{rg['正文带高']}pt）；脚注区前 {item['线前带数']} 带；"
                                 f"正文占比 {item['正文占比']}")
                    lines.append(f"  - 回原件核读：`{item['回原件命令']}`")
        low = ink.get("低墨迹页") or []
        if low:
            lines.append("")
            lines.append(f"### 低墨迹页（{len(low)} 页，未参与比值判定）")
            lines.append("")
            lines.append("封面／图版／空白页等，墨迹带不足 " + str(MIN_BANDS_FOR_RATIO) + " 条，需人工确认是否漏收录：")
            lines.append("")
            for item in low[:40]:
                lines.append(f"- P{item['页']}（产出 {item['产出字数']} 字 / 墨迹带 {item['墨迹带数']} 条）")
    lines.append("")
    lines.append("---")
    lines.append("")
    lines.append("## 下一步")
    lines.append("")
    lines.append("1. 上表每一页都须**回原件目视核读**；本层的裁图命令可直接复制执行（600—2000 dpi）。")
    lines.append("2. 确认属「模型漏收录」的，用 `--pages` 缩小范围重跑 `convert.py` 补读；")
    lines.append("   确认属「重复退化」的，按 `references/OCR修正方法论.md` 留痕后人工截断（**禁止静默改写**）。")
    lines.append("3. 三类问题都不影响原产出文件的保留——本层不修改任何文件。")
    lines.append("4. 检 2B（墨迹核验）**召回较低**：脚注仅占页面 10%—30%，其字数亏空容易被")
    lines.append("   每带字数标定误差（±30%）淹没；**脚注类缺陷请以检 2A 为主判据**，")
    lines.append("   检 2B 用于抓「连标记都没有」的整块漏收录（图版、表格、整页丢弃）。")
    lines.append("")
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(
        description="转换后自检：内容幻觉/退化 + 整块漏收录（只标记，不改写）")
    parser.add_argument("markdown", help="待检的产出 Markdown")
    parser.add_argument("--source", default=None,
                        help="源 PDF／图片；缺省则跳过检 2（墨迹核验）")
    parser.add_argument("--archive", default=None,
                        help="归档目录（本层不读取；仅用于报告留痕与后续定位）")
    parser.add_argument("--json", dest="json_path", default=None,
                        help="JSON 报告路径（默认：产出同目录 _postcheck.json）")
    parser.add_argument("--md", dest="md_path", default=None,
                        help="人读报告路径（默认：产出同目录 _postcheck.md）")
    parser.add_argument("--ngram-n", type=int, default=DEFAULT_NGRAM_N)
    parser.add_argument("--ngram-times", type=int, default=DEFAULT_NGRAM_TIMES)
    parser.add_argument("--page-max-ratio", type=float, default=DEFAULT_PAGE_MAX_RATIO)
    parser.add_argument("--page-min-ratio", type=float, default=DEFAULT_PAGE_MIN_RATIO)
    parser.add_argument("--low-ratio", type=float, default=DEFAULT_LOW_RATIO)
    parser.add_argument("--low-density", type=float, default=DEFAULT_LOW_DENSITY,
                        help="密度门限（轨道 B）：低于此值且版式上有脚注区即判脚注区未收录")
    parser.add_argument("--high-ratio", type=float, default=DEFAULT_HIGH_RATIO)
    parser.add_argument("--dpi", type=float, default=72.0,
                        help="墨迹核验的渲染分辨率（默认 72，够用且快）")
    parser.add_argument("--no-ink", action="store_true", help="只跑检 1（纯文本）")
    args = parser.parse_args()

    md_path = Path(args.markdown).expanduser()
    if not md_path.is_file():
        safe_print(f"产出文件不存在：{md_path}", file=sys.stderr)
        return 2
    md_text = md_path.read_text(encoding="utf-8", errors="replace")
    pages = split_pages(md_text)
    page_count = len(pages) if 0 not in pages else 1
    log(f"自检开始：{md_path.name}（{page_count} 页）")

    ngram, recurrence = check_ngram_repeat(pages, args.ngram_n, args.ngram_times)
    repeat_lines = check_repeat_lines(pages, DEFAULT_REPEAT_LINE_LEN, DEFAULT_REPEAT_LINE_TIMES)
    page_length, page_length_hints, page_length_meta = check_page_length(
        pages, args.page_max_ratio, args.page_min_ratio)
    log(f"  检 1：重复退化 {len(ngram)} 页／套语复现（非退化）{len(recurrence)} 页／"
        f"整段复读 {len(repeat_lines)} 行／页长膨胀 {len(page_length)} 页／"
        f"页长偏短提示 {len(page_length_hints)} 页")

    has_anchors = 0 not in pages
    if not has_anchors:
        log("提示：产出未写入页锚点（--no-page-anchors），页级判定将与实际页不对应，"
            "检 2B 的墨迹核验无法进行")

    fn_findings, fn_summary = check_footnote_markers(pages)
    log(f"  检 2A：脚注标记无注释 {len(fn_findings)} 页（全文标记 {fn_summary['标记总数']} 个）")

    ink_findings, ink_summary = None, {"skip": True, "reason": "--no-ink 已指定"}
    if not args.no_ink and args.source:
        source = Path(args.source).expanduser()
        if not has_anchors:
            ink_summary = {"skip": True,
                           "reason": "产出未写入页锚点，无法按页比对墨迹（请勿使用 --no-page-anchors）"}
            log("  检 2B 跳过：产出未写入页锚点")
        elif source.is_file() and source.suffix.lower() == ".pdf":
            log("  检 2B：逐页渲染核验墨迹—文字一致性（只标记，不改写）")
            ink_findings, ink_summary = check_ink_consistency(
                source, pages, args.low_ratio, args.high_ratio,
                low_density_ratio=args.low_density, dpi=args.dpi)
            if ink_findings is None:
                log(f"  检 2 跳过：{ink_summary.get('reason')}")
            else:
                foot = sum(1 for f in ink_findings if f.get("脚注区判定"))
                log(f"  检 2：{len(ink_findings)} 页命中（其中脚注区未收录 {foot} 页）")
        else:
            ink_summary = {"skip": True,
                           "reason": "源文件不是 PDF，图片输入暂不做墨迹核验"}
            log("  检 2B 跳过：--source 不是 PDF（图片输入暂不做墨迹核验）")

    from datetime import datetime
    payload = {
        "source": str(Path(args.source).expanduser()) if args.source else None,
        "markdown": str(md_path),
        "archive": args.archive,
        "page_count": page_count,
        "created_at": datetime.now().isoformat(timespec="seconds"),
        "degeneration": {"ngram": ngram, "recurrence": recurrence,
                         "repeat_lines": repeat_lines,
                         "page_length": page_length,
                         "page_length_hints": page_length_hints,
                         "meta": page_length_meta},
        "footnote": {**fn_summary, "findings": fn_findings},
        "ink": (ink_summary if ink_summary.get("skip") else
                {**ink_summary, "findings": ink_findings}),
    }
    alarmed = bool(ngram or repeat_lines or page_length or fn_findings or (ink_findings or []))
    payload["verdict"] = "warn" if alarmed else "pass"

    json_path = Path(args.json_path).expanduser() if args.json_path else md_path.parent / "_postcheck.json"
    report_path = Path(args.md_path).expanduser() if args.md_path else md_path.parent / "_postcheck.md"
    json_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    report_path.write_text(build_report(payload), encoding="utf-8")

    if alarmed:
        log("自检告警：发现上述问题，**须回原件核读**（本层只标记，未改写任何文件）")
        log(f"  报告：{report_path}")
        log(f"  数据：{json_path}")
    else:
        log("自检通过：未发现内容幻觉/退化与整块漏收录迹象")
    return 1 if alarmed else 0


def _configure_stdio() -> None:
    """就地对齐标准输出/错误的编码（套件 CLI stdio 契约；本副本就地增补，见 CHANGELOG 登记表）。

    为什么必须：本脚本会打印 \u2713／\u2717／\u26a0 等 GBK 无法编码的字形，Windows 默认 GBK 控制台
    会抛 UnicodeEncodeError 或写坏输出。契约要求 __main__ 之后**紧跟**本调用（套件机检 	est_cli_stdio_contract）。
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
    try:
        raise SystemExit(main())
    except KeyboardInterrupt:
        raise SystemExit(2)
