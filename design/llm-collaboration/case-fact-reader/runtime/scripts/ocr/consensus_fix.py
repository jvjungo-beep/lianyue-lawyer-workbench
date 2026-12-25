#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""paddle-ocr L3 一致性定案层（**只在 L1 已判定的闭合解集合内择一**）。

定位（见 DECISIONS.md D12／D17）：
  · L1 `normalize_ocr.py`——单表内算术闭合，**唯一解才改**；
  · L1.5 `cross_check.py`——跨页一致性**只标记不改写**；
  · L3 本脚本——当 L1 判出**对称多解**（单字符替换下有 2 个及以上解都精确闭合）时，
    用卷内其他**自身算术闭合**的同品名同单价行作证据，在该解集合**内部**择一。

允许（**穷尽列举，不得扩张**）：
  1. 对象仅限「数量 × 单价 ＝ 金额」三元组中的数值，且必须落在 L1 已算出的闭合解集合内；
  2. 证据仅限：全卷其他行中「**自身精确闭合**」（自带算术校验，不采信无算术支撑的行）且与目标行**同品名**的行，
     按身份强度分两级计票（2.4.5 起，见 D23）：
       · **强证据 2 票**：同品名 ＋ **同单价**；
       · **弱证据 1 票**：同品名 ＋ 同规格／同产地／同批号之一，或同品名 ＋ 同客户且同月份；
     无论强弱，候选解都必须与该行的**数量或金额**之一相等——降级的是"身份"判据，不是"取值"判据；
  3. 改写仅限**单字符替换**（解集合本来就是这样生成的），且只改三元组内的一个槽位。

绝不（红线）：
  ① **绝不**改写编号／票号／身份证号／银行账号等标识串，**绝不**按族规律改位数或结构（D11）；
  ② 绝不生成解集合之外的候选值（即：不"猜"一个更合理的数）；
  ③ 平票、无证据、证据冲突 → 一律只标记，绝不改写；
  ④ 原件永不覆盖（另存 `<name>.consensus.md`，D02）；
  ⑤ **标识串永不作为实体键**：批号／编号只能作"辅助属性"参与身份判据，实体键始终是**品名**
     （否则会把不同商品的行并成一类，D11／D17）；品名列本身也不得由标识列充当。
  ⑥ 不调用任何 LLM。

用法：
  python consensus_fix.py <逐页锚定的.md> [--output out.md] [--json _consensus.json]
                          [--report _consensus.md] [--min-votes 1]
退出码：0 = 正常（含"仅标记"情形）；2 = 参数或输入错误
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import datetime
from decimal import Decimal
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from normalize_ocr import (  # noqa: E402
    ANCHOR_RE, CLOSE_EPS, IDENTIFIER_COLUMN_RE, NUM_RE, PURE_NUMBER_RE, Recorder,
    apply_edits, cell_texts, iter_rows, numeric_cells, plain_text, resolve_columns,
    solve_triple_solutions, split_blocks, to_decimal, fmt,
)

KIND_FIXED = "L3-一致定案"
KIND_TIE = "L3-平票待核"
KIND_NO_EVIDENCE = "L3-无证据待核"
KIND_BOUNDARY = "L3-边界未改"     # 非平票：槽位差异 ≠1，或解所在单元格跨物理行

# 票数分级（D23）：强证据（同品名＋同单价）2 票；弱证据（同品名＋同规格/产地/批号，或同品名＋同客户同月份）1 票
STRONG_VOTES = 2
WEAK_VOTES = 1

# 辅助属性列由表头定位（**只作身份辅助，不作实体键**；实体键始终是品名）
SPEC_RE = re.compile(r"规格")
ORIGIN_RE = re.compile(r"产地")
BATCH_RE = re.compile(r"批号")
# 客户／月份取自单据正文（非表格行）。OCR 常把「购货单位」读成「期货单位」（实测 P84），故一并收录
CUSTOMER_RE = re.compile(r"(?:购货单位|期货单位|供货单位|客户)\s*[:：]?\s*([^\s：:，,。；;]{2,40})")
MONTH_RE = re.compile(r"(?:发货日期|开票日期|日期)\D{0,4}(\d{4})\D{1,2}(\d{1,2})")


def cell_value(row, index: int | None) -> str | None:
    """取某列上的数值 token；该列非数值（含空）时返回 None。"""
    if index is None or index >= len(row.cells):
        return None
    text = plain_text(row.cells[index]["content"])
    match = PURE_NUMBER_RE.match(text) or NUM_RE.search(text)
    return match.group(1) if match else None


def text_cell(row, index: int | None) -> str:
    """取某列的纯文本（用于规格／产地／批号这类辅助属性）。"""
    if index is None or index >= len(row.cells):
        return ""
    return plain_text(row.cells[index]["content"])


def find_aux_columns(rows: list[tuple[int, "Row"]]) -> dict:
    """在表头行定位 规格／产地／批号 三列（定位不到即为 None，对应判据自动失效）。"""
    found = {"spec": None, "origin": None, "batch": None}
    for _line_no, row in rows[:6]:
        texts = cell_texts(row)
        if len(texts) < 3 or any(PURE_NUMBER_RE.match(text) for text in texts):
            continue
        for key, pattern in (("spec", SPEC_RE), ("origin", ORIGIN_RE), ("batch", BATCH_RE)):
            if found[key] is not None:
                continue
            for index, text in enumerate(texts):
                if pattern.search(text):
                    found[key] = index
                    break
        if all(value is not None for value in found.values()):
            break
    return found


def scan_page_context(lines: list[str]) -> dict[int, dict]:
    """按页抽取单据级上下文：客户（购货／期货／供货单位）与月份（发货／开票日期）。

    只用于**弱证据**的「同客户＋同月份」判据；取每页首个命中，未命中即置空（判据自动失效）。
    """
    context: dict[int, dict] = {}
    page = 0
    for line in lines:
        anchor = ANCHOR_RE.search(line)
        if anchor:
            page = int(anchor.group(1))
            context.setdefault(page, {"customer": "", "month": ""})
            continue
        if line.lstrip().startswith("<table") or "<tr>" in line:
            continue
        slot = context.setdefault(page, {"customer": "", "month": ""})
        if not slot["customer"]:
            match = CUSTOMER_RE.search(line)
            if match:
                slot["customer"] = match.group(1)
        if not slot["month"]:
            match = MONTH_RE.search(line)
            if match:
                slot["month"] = "%s-%02d" % (match.group(1), int(match.group(2)))
    return context


def decimal_or_none(token: str | None) -> Decimal | None:
    return to_decimal(token) if token else None


def is_closed(qty: Decimal | None, price: Decimal | None, amount: Decimal | None) -> bool:
    if None in (qty, price, amount) or qty <= 0 or price <= 0 or amount <= 0:  # type: ignore[operator]
        return False
    return abs(qty * price - amount) <= CLOSE_EPS  # type: ignore[operator]


class Target:
    """一个待定案的三元组行（携带原行单元格与身份辅助属性，便于回写与判票）。"""

    def __init__(self, page: int, line_no: int, product: str, tokens: tuple[str, str, str],
                 cells: tuple[int, int, int], solutions: list[tuple[str, str, str]],
                 row_cells: list[dict], aux: dict) -> None:
        self.page = page
        self.line_no = line_no
        self.product = product
        self.tokens = tokens
        self.cells = cells
        self.solutions = solutions
        self.row_cells = row_cells
        self.aux = aux

    def changed_slots(self, solution: tuple[str, str, str]) -> list[int]:
        return [index for index in range(3) if solution[index] != self.tokens[index]]

    def with_slot(self, slot: int, value: str) -> tuple[str, str, str]:
        return tuple(value if index == slot else self.tokens[index] for index in range(3))  # type: ignore[return-value]


def collect(lines: list[str]) -> tuple[list[Target], list[dict]]:
    """扫描全文：返回 (待定案目标, 证据行列表)。

    证据行＝品名与单价均可定位、且自身三元组精确闭合的行（**自身闭合才可作证据**）。
    证据行同时带 规格／产地／批号 与页级 客户／月份，供弱证据判据使用（D23）。
    """
    targets: list[Target] = []
    evidence: list[dict] = []
    context = scan_page_context(lines)
    page = 0
    for block_start, block_end, is_table in split_blocks(lines):
        anchor = ANCHOR_RE.search(lines[block_start])
        if anchor:
            page = int(anchor.group(1))
        if not is_table:
            continue
        rows = iter_rows(lines, list(range(block_start, block_end)))
        columns = resolve_columns(rows)
        if columns is None or columns["name"] is None \
                or columns["qty"] is None or columns["price"] is None:
            continue
        # 2026-09-27 新增（P1 C-3）：L3 与 L1 用**同一套**标识列口径把关槽位；命中即整表跳过。
        header_texts = cell_texts(rows[0][1]) if rows else []
        if identifier_slot_guard(columns, header_texts):
            continue
        aux_columns = find_aux_columns(rows)
        for line_no, row in rows:
            if len(row.cells) != columns["ncell"]:
                continue
            texts = cell_texts(row)
            if not any(PURE_NUMBER_RE.match(text) for text in texts):
                continue                                  # 表头／说明行
            product = plain_text(row.cells[columns["name"]]["content"])
            if not product or len(product) < 2 or product.isdigit():
                continue
            qty_t = cell_value(row, columns["qty"])
            price_t = cell_value(row, columns["price"])
            amount_t = cell_value(row, columns["amount"])
            qty, price, amount = (decimal_or_none(qty_t), decimal_or_none(price_t),
                                  decimal_or_none(amount_t))
            if None in (qty, price, amount):
                continue
            aux = {
                "spec": text_cell(row, aux_columns["spec"]),
                "origin": text_cell(row, aux_columns["origin"]),
                "batch": text_cell(row, aux_columns["batch"]),
                "customer": context.get(page, {}).get("customer", ""),
                "month": context.get(page, {}).get("month", ""),
            }
            if is_closed(qty, price, amount):
                evidence.append({"page": page, "line": line_no + 1, "product": product,
                                 "qty": qty, "price": price, "amount": amount, "aux": aux})
                continue
            solutions = solve_triple_solutions(qty_t, price_t, amount_t)  # type: ignore[arg-type]
            if len(solutions) < 2:
                continue                                  # 唯一解交 L1；无解无集合可择
            targets.append(Target(
                page, line_no, product,
                (qty_t, price_t, amount_t),  # type: ignore[arg-type]
                (columns["qty"], columns["price"], columns["amount"]),
                solutions, row.cells, aux))
    return targets, evidence


def identifier_slot_guard(columns: dict, header_texts: list[str]) -> bool:
    """三个槽位中是否有任何一个落在**标识列**上（表头口径）。

    2026-09-27 新增（P1 C-3）：L3 只在 L1 解集合内择一，但**证据行**取自卷内其它记录——
    若某槽位实际是编号／批号／编码列，脏证据行会为错误解投票并回写（D11 红线）。
    故此处按与 L1 **同一套**标识列词表（`normalize_ocr.IDENTIFIER_COLUMN_RE`，单一真源）判定；
    命中即整表跳过定案（往"只标记不改写"方向收敛）。
    """
    if not header_texts:
        return False
    identifier_columns = {
        index for index, text in enumerate(header_texts)
        if IDENTIFIER_COLUMN_RE.search(str(text))
    }
    if not identifier_columns:
        return False
    return any(columns.get(slot) in identifier_columns for slot in ("qty", "price", "amount"))


def weak_key_match(target_aux: dict, record_aux: dict) -> bool:
    """弱证据的身份判据：同规格／同产地／同批号之一，或同客户且同月份。

    **判据只在同品名前提下生效**（实体键是品名；批号／编号只作辅助属性，D11／D17）。
    """
    for key in ("spec", "origin", "batch"):
        value = target_aux.get(key) or ""
        if value and value == (record_aux.get(key) or ""):
            return True
    customer = target_aux.get("customer") or ""
    month = target_aux.get("month") or ""
    return bool(customer and month
                and customer == (record_aux.get("customer") or "")
                and month == (record_aux.get("month") or ""))


def vote_for(solution: tuple[str, str, str], record: dict, target_aux: dict) -> int:
    """该证据行为某候选解投几票：0 = 不支持／1 = 弱证据／2 = 强证据。

    降级的是**身份**判据（同单价 → 同规格/产地/批号或同客户同月份），
    **取值**判据不变：候选解必须与证据行的数量或金额之一相等。
    """
    qty, price, amount = (to_decimal(solution[0]), to_decimal(solution[1]), to_decimal(solution[2]))
    if None in (qty, price, amount):
        return 0
    if record["qty"] != qty and record["amount"] != amount:
        return 0
    if record["price"] == price:
        return STRONG_VOTES
    return WEAK_VOTES if weak_key_match(target_aux, record.get("aux") or {}) else 0


def run(md_path: Path, min_votes: int = 1) -> tuple[str, Recorder, dict]:
    lines = md_path.read_text(encoding="utf-8").splitlines()
    targets, evidence = collect(lines)
    recorder = Recorder()
    edits: list[tuple[int, int, int, str]] = []
    stats = {"targets": len(targets), "evidence_rows": len(evidence), "fixed": 0, "pending": 0,
             "fixed_by_weak": 0}

    for target in targets:
        pool = [item for item in evidence
                if item["product"] == target.product
                and item["line"] != target.line_no + 1]  # 证据 line 为 1-based，此处对齐（2026-09-27 修复）
        votes: list[tuple[tuple[str, str, str], int, list[tuple[dict, int]]]] = []
        for solution in target.solutions:
            supporters: list[tuple[dict, int]] = []
            total = 0
            for item in pool:
                weight = vote_for(solution, item, target.aux)
                if weight:
                    supporters.append((item, weight))
                    total += weight
            votes.append((solution, total, supporters))
        votes.sort(key=lambda item: -item[1])
        best_votes = votes[0][1]
        runner_up = votes[1][1] if len(votes) > 1 else 0
        original_text = " / ".join(target.tokens)

        if best_votes < min_votes or best_votes == runner_up:
            if best_votes > 0:
                detail = ("卷内同品名「%s」的自闭合证据行 %d 行，候选解各得票 %s，平票，不作定案"
                          % (target.product, len(pool),
                             "／".join("%s:%d 票" % ("/".join(v[0]), v[1]) for v in votes)))
                kind = KIND_TIE
            else:
                detail = ("卷内未找到同品名「%s」且自身闭合的证据行（候选人 %d），不作定案"
                          % (target.product, len(pool)))
                kind = KIND_NO_EVIDENCE
            recorder.add(kind, target.page, target.line_no + 1, original_text, original_text,
                         "none", detail, "C", False)
            stats["pending"] += 1
            continue

        solution, count, supporters = votes[0]
        changes = target.changed_slots(solution)
        if len(changes) != 1:
            recorder.add(KIND_BOUNDARY, target.page, target.line_no + 1, original_text, original_text,
                         "none", "候选解与原文差异不止一个槽位，不作定案", "C", False)
            stats["pending"] += 1
            continue

        slot = changes[0]
        new_token = solution[slot]
        cell_index = target.cells[slot]
        cell = target.row_cells[cell_index] if 0 <= cell_index < len(target.row_cells) else None
        if cell is None or cell.get("spanning"):
            recorder.add(KIND_BOUNDARY, target.page, target.line_no + 1, original_text, original_text,
                         "none", "解所在单元格跨物理行或无法定位，不自动回写", "C", False)
            stats["pending"] += 1
            continue

        strong = sum(1 for _item, weight in supporters if weight == STRONG_VOTES)
        weak = len(supporters) - strong
        if not strong:
            stats["fixed_by_weak"] += 1
        corrected_text = " / ".join(target.with_slot(slot, new_token))
        evidence_text = "；".join(
            "P%s 第 %s 行（%s×%s＝%s，%s）" % (item["page"], item["line"], item["qty"],
                                              item["price"], item["amount"],
                                              "强证据" if weight == STRONG_VOTES else "弱证据")
            for item, weight in supporters[:4])
        edits.append((target.line_no, cell["start"], cell["end"], new_token))
        recorder.add(KIND_FIXED, target.page, target.line_no + 1, original_text, corrected_text,
                     "consensus",
                     "卷内一致：同品名「%s」的自闭合证据行 %d 条支持该解（强 %d／弱 %d，共 %d 票，门槛 %d）：%s"
                     % (target.product, len(supporters), strong, weak, count, min_votes, evidence_text),
                     "B", True)
        stats["fixed"] += 1

    if edits:
        apply_edits(lines, edits)
    stats["pending"] = stats["targets"] - stats["fixed"]
    return "\n".join(lines) + "\n", recorder, stats


def write_report(path: Path, recorder: Recorder, source: Path, stats: dict, min_votes: int) -> None:
    fixed = [item for item in recorder.items if item["applied"]]
    pending = [item for item in recorder.items if not item["applied"]]
    out = [
        "# L3 一致性定案报告",
        "",
        "**源文件**：`%s`" % source,
        "**生成时间**：%s　**最低支持票数**：%d" % (datetime.now().isoformat(timespec="seconds"), min_votes),
        "",
        "**扫描**：对称多解行 %d 处，可用证据行 %d 条。**定案改写 %d 处，待核 %d 处。**"
        % (stats["targets"], stats["evidence_rows"], len(fixed), len(pending)),
        "",
        "> 本层**只在 L1 已判定的闭合解集合内部择一**：绝不生成新候选值、绝不触碰编号／票号／账号，",
        "> 平票或无证据一律不改（DECISIONS.md D17）。原件不改，结果另存 `<name>.consensus.md`。",
        "",
        "## 一、已定案改写（%d 处）" % len(fixed),
        "",
        "| 编号 | 页 | 行 | 原文 → 定案后 | 依据 |",
        "|---|---|---|---|---|",
    ]
    for item in fixed:
        out.append("| %s | P%s | %s | `%s` → `%s` | %s |" % (
            item["id"], item["page"], item["line"], item["original"], item["corrected"],
            item["basis_detail"].replace("|", "/")))
    out += ["", "## 二、待核（%d 处，未改动）" % len(pending), "",
            "| 编号 | 页 | 行 | 位置内容 | 类别 | 原因 |", "|---|---|---|---|---|---|"]
    for item in pending:
        out.append("| %s | P%s | %s | `%s` | %s | %s |" % (
            item["id"], item["page"], item["line"], item["original"], item["kind"],
            item["basis_detail"].replace("|", "/")))
    path.write_text("\n".join(out) + "\n", encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description="paddle-ocr L3 一致性定案（解集合内择一）")
    parser.add_argument("input_md", help="逐页锚定的 Markdown")
    parser.add_argument("--output", help="定案后 Markdown 路径（默认 <name>.consensus.md）")
    parser.add_argument("--json", dest="json_path", help="留痕 JSON（默认同目录 _consensus.json）")
    parser.add_argument("--report", dest="report_path", help="人读报告（默认同目录 _consensus.md）")
    parser.add_argument("--min-votes", type=int, default=1, help="定案所需的最低支持票数（默认 1）")
    args = parser.parse_args()

    source = Path(args.input_md).expanduser()
    if not source.is_file():
        print("输入文件不存在：%s" % source, file=sys.stderr)
        return 2

    text, recorder, stats = run(source, args.min_votes)

    output_path = Path(args.output).expanduser() if args.output else source.with_name(source.stem + ".consensus.md")
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(text, encoding="utf-8")

    json_path = Path(args.json_path).expanduser() if args.json_path else source.parent / "_consensus.json"
    payload = {
        "source": str(source),
        "output": str(output_path),
        "layer": "L3-consensus",
        "generated_at": datetime.now().isoformat(timespec="seconds"),
        "min_votes": args.min_votes,
        "stats": stats,
        "counts": {
            "applied": sum(1 for item in recorder.items if item["applied"]),
            "verified": 0,
            "pending": sum(1 for item in recorder.items if not item["applied"]),
            "total": len(recorder.items),
        },
        "corrections": recorder.items,
    }
    json_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    report_path = Path(args.report_path).expanduser() if args.report_path else source.parent / "_consensus.md"
    write_report(report_path, recorder, source, stats, args.min_votes)

    print("扫描：对称多解 %d 处，证据行 %d 条；定案 %d 处，待核 %d 处"
          % (stats["targets"], stats["evidence_rows"],
             payload["counts"]["applied"], payload["counts"]["pending"]))
    print("定案后 Markdown：%s" % output_path)
    print("留痕记录：%s" % json_path)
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
