"""Adapted from legal-fact-chronology/core/fact_runtime.py, without case-store dependencies."""
import argparse
import json
import re
import sys
from datetime import date
from pathlib import Path

TEMPLATE = Path(__file__).resolve().parents[1] / "assets" / "tables.md"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def field(value):
    require(isinstance(value, str) and value.strip() not in ("", "—", "-", "待填", "待补"),
            f"缺少有效文字或仍有占位符 {value!r}")
    return value.strip()


def _md(value):
    return (field(value).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            .replace("\\", "\\\\").replace("|", "\\|").replace("\r\n", "\n")
            .replace("\r", "\n").replace("\n", "<br>"))


def row(*cells):
    return "| " + " | ".join(map(_md, cells)) + " |"


def validate_report_text(text):
    """Check both tables against the template, including actual data and sources."""
    template = TEMPLATE.read_text(encoding="utf-8")
    heads = [line for line in template.splitlines() if line.startswith("| ") ]
    lines = [line.strip() for line in text.splitlines() if line.strip()]
    sizes = []
    end = 0
    require(len(heads) == 2, "模板应有两个表头")
    for header in heads:
        require(lines.count(header) == 1, f"缺失或重复表头 {header}")
        start = lines.index(header)
        require(start >= end and start + 1 < len(lines), "表格顺序或分隔行错误")
        require(re.fullmatch(r"\|(?:\s*:?-{3,}:?\s*\|){4}", lines[start+1]), "须有四列分隔行")
        end = start + 2
        while end < len(lines) and lines[end].startswith("|"):
            line = lines[end]
            require(line.endswith("|"), f"第 {end+1} 行未闭合")
            cells = re.split(r"(?<!\\)\|", line[1:-1].replace("\\\\", "⧵"))
            require(len(cells) == 4, f"第 {end+1} 行应有四列")
            for cell in cells:
                field(cell)
            require(cells[-1].strip() not in ("待核", "来源待核", "同上", "见大事记", "见人物关系表"),
                    "缺少独立出处")
            end += 1
        require(end > start+2, f"空表 {header}")
        sizes.append(end-start-2)
    require(sum(line.startswith("|") for line in lines) == sum(sizes)+4, "有额外表格或断开的行")
    return sizes


_DATE_WIDTH = str.maketrans("０１２３４５６７８９－／．：Ｔｔ—–‐‑−", "0123456789-/.:Tt-----")
_NUMERIC_DAY = re.compile(r"(\d{4})\s*([-./])\s*(\d{1,2})\s*\2\s*(\d{1,2})")
_NUMERIC_DATE = re.compile(r"(\d{4})\s*([-./])\s*(\d{1,2})(?:\s*\2\s*(\d{1,2})(?!\d))?")
# 只有两侧都是日期时，短横线才不属于编号。也允许单侧空格、年月或带时刻的端点。
_DATE_ENDPOINT = r"\d{4}\s*(?:年(?:\s*\d{1,2}\s*月(?:\s*\d{1,2}\s*日)?)?|[-./]\s*\d{1,2}(?:\s*[-./]\s*\d{1,2})?)"
_DAY_PERIOD = r"(?:凌晨|清晨|早晨|早上|早间|早|上午|中午|午后|下午|傍晚|晚上|晚间|晚|夜间|夜里|夜)"
_DATE_TIME = (
    r"(?:[Tt]?\d{1,2}\s*:\s*\d{2}(?:\s*:\s*\d{2}(?:\.\d+)?)?|"
    r"[\d零〇一二两三四五六七八九十]{1,3}\s*[时点]"
    r"(?:\s*[\d零〇一二三四五六七八九十半刻分秒]){0,12})"
)
_DATE_PAIR = re.compile(
    rf"({_DATE_ENDPOINT}(?:\s*(?:{_DAY_PERIOD}|当天|当日))?(?:\s*{_DATE_TIME})?)"
    rf"\s*-\s*(?={_DATE_ENDPOINT}(?!\d))"
)


def _calendar_day(year, month, day):
    try:
        return date(int(year), int(month), int(day))
    except ValueError:
        return None


def _explicit_years(text):
    # 只折算日期检测副本。原文命中仍须逐字相同，不把材料名、定位或编号当依据。
    text = _DATE_PAIR.sub(r"\1至", text.translate(_DATE_WIDTH))
    yield from re.findall(r"(?<!\d)(\d{4})\s*年", text)
    for match in _NUMERIC_DATE.finditer(text):
        before, after = text[:match.start()], text[match.end():]
        if re.search(r"(?:[A-Za-z0-9_./-]|(?:编号|案号|单号|文号|序号|流水号)\s*:?\s*)$", before):
            continue
        if re.match(r"(?![Tt]\d{1,2}\s*:)(?:[A-Za-z0-9_]|[-./]\d)", after):
            continue
        year, _, month, day = match.groups()
        if not day and (re.search(r"[￥¥$]\s*$", before) or re.match(r"\s*(?:[万亿]?[元圆]|%|％)", after)):
            continue
        if _calendar_day(year, month, day or 1):
            yield year


def _missing_event_year(time_text, records):
    cited = {year for record in records for year in _explicit_years(record["quote"])}
    return next((year for year in _explicit_years(time_text) if year not in cited), None)


def render_records(data, text=None):
    sources, people, events = (data[k] for k in ("sources", "people", "events"))
    require(isinstance(sources, dict) and isinstance(people, dict) and isinstance(events, list)
            and sources and people and events, "来源、人物及事件均须填写")
    locations = {}
    for key, value in sources.items():
        field(key)
        records = value if isinstance(value, list) else [value]
        require(records, f"{key} 没有定位")
        locations[key] = []
        for src in records:
            require(isinstance(src, dict), f"{key} 应提供 locator 与 quote")
            loc = field(src["locator"])
            quote = field(src["quote"])
            if text is not None:
                require(quote in text, f"{key} 引文未命中原文")
            locations[key].append(loc if loc.startswith(key+" ") else key+" "+loc)

    def refs(item):
        keys = item["refs"]
        require(isinstance(keys, list) and keys, "缺少来源引用")
        for k in keys:
            require(field(k) in sources, f"未知来源 {k}")
        return keys

    def cite(keys):
        return "；".join(loc for k in dict.fromkeys(keys) for loc in locations[k])

    actions = {k: [] for k in people}
    links = {k: list(refs(p)) for k, p in people.items()}
    erows, prows = [], []
    for e in events:
        keys = refs(e)
        records = [r for k in keys for r in (sources[k] if isinstance(sources[k], list) else [sources[k]])]
        year = _missing_event_year(field(e["time"]), records)
        require(not year, f"{e['title']} 所引材料缺少 {year} 年依据，请核原文或保留月日")
        require(isinstance(e["actions"], dict) and e["actions"], "事件缺少参与者")
        for k, action in e["actions"].items():
            require(k in people, f"未知参与者 {k}")
            used = keys
            if isinstance(action, dict):
                used = refs(action)
                require(set(used) <= set(keys), "行动来源不在事件出处中")
                action = action["text"]
            actions[k].append(f'{field(e["time"])} {field(action)}〔{"、".join(used)}〕')
            links[k].extend(used)
        erows.append(row(e["time"], e["title"], e["detail"], cite(keys)))
    for k, p in people.items():
        field(k)
        require(actions[k], f"{k} 缺少关联事件")
        prows.append(row(p["name"], p["role"], "\n".join(actions[k]), cite(links[k])))
    return fill_tables(prows, erows)


def fill_tables(prows, erows):
    groups = {"people": prows, "events": erows}
    result = re.sub(r"{{(people|events)}}", lambda m: "\n".join(groups[m[1]]),
                    TEMPLATE.read_text(encoding="utf-8"))
    validate_report_text(result)
    return result


def unique(pairs):
    result = {}
    for k, v in pairs:
        require(k not in result, f"重复字段或编号 {k}")
        result[k] = v
    return result


def main():
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest="mode", required=True)
    build = commands.add_parser("build")
    build.add_argument("draft", type=Path)
    build.add_argument("--out", type=Path, required=True)
    build.add_argument("--text", type=Path)
    commands.add_parser("check").add_argument("report", type=Path)
    args = parser.parse_args()
    if args.mode == "build":
        data = json.loads(args.draft.read_text(encoding="utf-8"), object_pairs_hook=unique)
        result = render_records(data, args.text.read_text(encoding="utf-8") if args.text else None)
        with args.out.open("x", encoding="utf-8") as target:
            target.write(result)
    else:
        result = args.report.read_text(encoding="utf-8")
    a, b = validate_report_text(result)
    print(f"结构通过，人物 {a} 行，事件 {b} 行。仍需核对原文和事实。")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, TypeError, OSError) as error:
        sys.exit(f"未通过 {error}")
