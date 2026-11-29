"""Conservative local extraction for simple first-instance civil money judgments.

This is a candidate extractor, not a legal decision maker. It never determines
effective dates, remaining debt, current counsel, jurisdiction or enforceability.
Complex judgments retain their source text and require a reviewed mapping.
"""
from datetime import date
from decimal import Decimal
from pathlib import Path
import re


def _compact(text):
    return re.sub(r"\s+", "", text or "")


def _require_text(pages):
    if not pages:
        raise ValueError("文书没有可提取文字，需OCR或提供可核对的文字稿")
    for page in pages:
        text = _compact(page.get("text"))
        if len(re.sub(r"[\d\W_]", "", text)) < 3:
            raise ValueError(f"第{page.get('page', '?')}页没有足够文字，需OCR并核对，不能跳过该页")
    return pages


def read_source(path):
    """Read local PDF/DOCX/TXT/MD; a DOCX/text page=1 is a logical text unit.

    Image-only or empty PDF pages are errors, including within mixed documents.
    Partially embedded image text cannot be detected reliably; inspect page
    images before relying on an apparently text-bearing PDF.
    """
    path = Path(path).expanduser().resolve()
    if not path.is_file():
        raise ValueError(f"文书不存在：{path}")
    suffix = path.suffix.lower()
    if suffix == ".pdf":
        from pypdf import PdfReader
        reader = PdfReader(path)
        pages = []
        for index, page in enumerate(reader.pages, 1):
            text = page.extract_text() or ""
            # Page labels must not join a split monetary amount or party name.
            text = re.sub(r"(?m)^\s*\d{1,4}\s*$", "", text)
            pages.append({"page": index, "text": text})
    elif suffix == ".docx":
        from docx import Document
        from docx.table import Table
        from docx.text.paragraph import Paragraph
        from docx.oxml.ns import qn
        document = Document(path)
        parts = []
        for child in document.element.body:
            if child.tag == qn("w:p"):
                parts.append(Paragraph(child, document).text)
            elif child.tag == qn("w:tbl"):
                for row in Table(child, document).rows:
                    parts.extend(dict.fromkeys(cell.text for cell in row.cells))
        pages = [{"page": 1, "text": "\n".join(parts)}]
    elif suffix in {".md", ".txt"}:
        pages = [{"page": 1, "text": path.read_text(encoding="utf-8-sig")}]
    else:
        raise ValueError("仅支持.pdf、.docx、.md、.txt；图片/扫描件请先OCR并核对")
    return _require_text(pages)


def _first(pattern, text):
    match = re.search(pattern, text)
    return match.group(1) if match else None


def _money(value):
    if value is None:
        return None
    value = value.replace(",", "").replace("，", "")
    multiplier = Decimal("10000") if value.endswith("万") else Decimal("1")
    number = Decimal(value.rstrip("万")) * multiplier
    return format(number, "f").rstrip("0").rstrip(".") if "." in format(number, "f") else format(number, "f")


def _date(value):
    match = re.fullmatch(r"(\d{4})年(\d{1,2})月(\d{1,2})日", value or "")
    if not match:
        return None
    try:
        return date(*map(int, match.groups())).isoformat()
    except ValueError:
        return None


def extract_elements(pages, source_name=""):
    """Return evidence-linked candidate elements, leaving uncertain fields null."""
    pages = _require_text(pages)
    normalized = [(page["page"], _compact(page["text"])) for page in pages]
    full = "".join(text for _, text in normalized)
    page_spans = []
    offset = 0
    for page_number, text in normalized:
        page_spans.append((offset, offset + len(text), page_number))
        offset += len(text)

    def source(quote):
        index = full.find(quote)
        page = next((number for start, end, number in page_spans if start <= index < end), normalized[0][0])
        return {"page": page, "quote": quote, "file": source_name}

    result = {
        "case_number": "", "issuing_court": None, "cause": None,
        "document_type": None, "applicants": [], "respondents": [],
        "operative_text": "", "principal": None, "awarded_costs": [],
        "ordinary_interest": None, "court_costs_text": None,
        "performance_period_text": None, "effective_date": None,
        "sources": {}, "warnings": ["生效日期必须主动向用户确认并记录依据，不得按落款日期推算"],
        "needs_review": False,
    }
    case_match = re.search(r"[（(]\d{4}[）)][\u4e00-\u9fffA-Za-z\d]+?号", full)
    if case_match:
        result["case_number"] = case_match.group().replace("(", "（").replace(")", "）")
        result["sources"]["case_number"] = source(case_match.group())
    else:
        result["warnings"].append("未识别文书号，需核对原件")
        result["needs_review"] = True
    # Only a pre-case-number title can supply the issuing court. Appellate
    # instructions and quoted previous judgments never supply this field.
    first_page = normalized[0][1]
    heading = first_page[:case_match.start()] if case_match and case_match.start() < len(first_page) else ""
    title = re.search(r"((?:民事|刑事附带民事|刑事|行政)(?:判决书|裁定书|调解书))", heading)
    if title:
        result['document_type'] = title.group(1)
        result['sources']['document_type'] = source(title.group(1))
    elif re.search(r'民(?:初|终|再)', result['case_number']) and '判决如下' in full:
        # A missing image title requires visual confirmation; record the textual
        # basis instead of treating every input file as a civil judgment.
        result['document_type'] = '民事判决书'
        result['sources']['document_type'] = source(case_match.group())
        result['warnings'].append('文书标题文字缺失，类型暂据民事案号和判决主文识别，需视觉核对标题')
    if result['document_type'] != '民事判决书':
        result['needs_review'] = True
        result['warnings'].append('当前自动提取仅支持民事判决书，文书类型需专门核对')
        return result
    court = re.search(r"([\u4e00-\u9fff]{2,40}人民法院)", heading)
    if court:
        result["issuing_court"] = court.group(1)
        result["sources"]["issuing_court"] = source(court.group(1))
    else:
        result["warnings"].append("首页文字未识别作出法院，需视觉核对抬头；不得使用上诉法院或案号猜测")

    cause = _first(r"本院认为[，,]?本案[为系]([^。；，,]{2,35}纠纷)", full)
    if not cause:
        cause = _first(r"原告[^。]{1,80}?与被告[^。]{1,80}?(民间借贷纠纷|[\u4e00-\u9fff]{2,20}合同纠纷)一案", full)
    if cause:
        result["cause"] = cause
        result["sources"]["cause"] = source(cause)
    else:
        result["warnings"].append("案由未可靠识别，需人工核对")

    marker = re.search(r"判决如下[：:]", full)
    if not marker:
        result["warnings"].append("未识别判决主文起点，不从诉讼请求提取执行金额；请提供人工核对要素")
        result["needs_review"] = True
        return result
    header = full[:marker.start()]
    for role, target in [("原告", "applicants"), ("被告", "respondents")]:
        for match in re.finditer(role + r"[：:]([^。]+[。]?)", header):
            block = match.group()
            details = match.group(1).rstrip("。")
            name = re.split(r"[，,；;]", details)[0]
            if re.search(r"[，,][男女][，,]|公民身份|身份证|\d{4}年\d{1,2}月\d{1,2}日出生", details):
                kind = "individual"
            elif re.search(r"统一社会信用代码|法定代表人|负责人", details) or re.search(r"公司|企业|银行|合作社|基金会|委员会|事务所|人民政府|事业单位|社会团体", name):
                kind = "organization"
            else:
                result["warnings"].append(f"{role}主体类型无法从身份段落确认，需人工提取，不能因性别缺失认定为组织")
                result["needs_review"] = True
                continue
            identity = _first(r"(?:公民身份号码|身份证号码|身份证号|统一社会信用代码)[：:]?([^。；，,]+)", details)
            address = _first(r"(?:住所地|住所|住址|住)[：:]?(.+?)(?=[，,](?:公民身份|身份证|统一社会)|$)", details)
            address = re.split(r"[，,](?:法定代表人|负责人)", address or "")[0] or None
            party = {
                "name": name, "kind": kind,
                "gender": _first(r"[，,]([男女])[，,]", details),
                "birth_date": _date(_first(r"(\d{4}年\d{1,2}月\d{1,2}日)出生", details)),
                "ethnicity": _first(r"[，,]([^，,。]{1,8}族)[，,。]", details),
                "address": address, "id_number": identity, "source": source(block),
            }
            result[target].append(party)

    operative = re.split(r"如不服(?:本判决|上述判决)|审判(?:长|员)|二[〇○零一二三四五六七八九]{3}年", full[marker.end():], maxsplit=1)[0]
    result["operative_text"] = operative.strip()
    result["sources"]["operative_text"] = source(operative.strip())
    fee_position = re.search(r"(?:案件受理费|诉讼费|本案受理费)", operative)
    if fee_position:
        result["court_costs_text"] = operative[fee_position.start():]
        result["sources"]["court_costs_text"] = source(result["court_costs_text"])
        result["warnings"].append("诉讼费用分担单列核对；向法院缴纳或由法院退还的款项不自动计入申请人受偿金额")

    complex_reasons = []
    if len(result["applicants"]) != 1 or len(result["respondents"]) != 1:
        complex_reasons.append("多主体或主体识别不完整，需确认申请人与被执行人及各自责任")
    if "民终" in result["case_number"] or re.search(r"撤销.+判决|变更.+判决|维持原判", operative):
        complex_reasons.append("二审/改判文书需结合最终生效裁判人工映射")
    for token, warning in [
        ("连带", "连带责任需人工核对范围，不能重复计入金额"),
        ("分期", "分期履行需逐期确认到期和履行情况"),
        ("反诉", "反诉/互负债务需人工确定执行方向"),
        ("继承", "继承或权利承受需补证明并确认执行主体"),
        ("债权转让", "债权转让需核对权利承受及执行主体"),
    ]:
        if token in header + operative:
            complex_reasons.append(warning)
    if complex_reasons:
        result["warnings"].extend(complex_reasons)
        result["needs_review"] = True
        return result

    applicant = result["applicants"][0]["name"]
    respondent = result["respondents"][0]["name"]
    # Only numbered adjudications may create execution money candidates.
    items = re.findall(r"[一二三四五六七八九十]+[、．](.*?)(?=[一二三四五六七八九十]+[、．]|$)", operative)
    supported_items = []
    for item in items:
        # Trim post-judgment fee allocation and standard warning paragraphs.
        item = re.split(r"如果被告|如未按|案件受理费|诉讼费|本案受理费", item, maxsplit=1)[0]
        payment_direction = (
            re.escape(respondent) + r"[^。；]*?(?:偿还|归还|支付|给付)(?:给|向)?(?:原告)?" + re.escape(applicant)
            + "|" + re.escape(respondent) + r"[^。；]*?向(?:原告)?" + re.escape(applicant) + r"(?:偿还|归还|支付|给付)"
        )
        if not re.search(payment_direction, item) or re.search(r"无需|不予|不承担|不再", item):
            if not re.search(r"驳回.+(?:其余|其他|其它).*(?:诉讼请求|请求)", item):
                result["warnings"].append("存在未自动映射的判项，需人工确认执行范围")
                result["needs_review"] = True
            continue
        supported_items.append(item)
        period = _first(r"((?:本判决|判决)?生效之日起[^，。；]{1,12}?日内)", item)
        if period and not result["performance_period_text"]:
            result["performance_period_text"] = period
            result["sources"]["performance_period_text"] = source(period)
        money_pattern = r"([\d,，]+(?:\.\d+)?万?)元"
        if len(re.findall(r"本金(?:人民币)?" + money_pattern, item)) > 1:
            result["warnings"].append("单一判项含多个本金金额，需核对分期或多个债权，禁止仅取首个金额")
            result["needs_review"] = True
            continue
        principal_match = re.search(r"本金(?:人民币)?" + money_pattern, item)
        if principal_match:
            if result["principal"] is not None:
                result["warnings"].append("识别到多个本金判项，需逐项核对")
                result["needs_review"] = True
            else:
                result["principal"] = _money(principal_match.group(1))
                result["sources"]["principal"] = source(item)
        # Additional awards must explicitly be payable to this applicant.
        cost_match = re.search(re.escape(applicant) + r"(?:的)?([^，。；（）()\d]{1,16}?(?:费|费用|金))" + money_pattern, item)
        if cost_match and "本金" not in cost_match.group(1):
            result["awarded_costs"].append({"label": cost_match.group(1), "amount": _money(cost_match.group(2)), "source": source(item)})
        if "利息" in item:
            fixed_matches=re.findall(r"利息(?:人民币)?"+money_pattern,item)
            if len(fixed_matches)>1 or (fixed_matches and result.get('fixed_interest')):
                result['needs_review']=True
                result['warnings'].append('判项含多个固定利息金额，须核对包含关系及计息期间，禁止重复计入')
            elif fixed_matches:
                result['fixed_interest']={'amount':_money(fixed_matches[0]),'source':source(item)}
                result['warnings'].append('已提取固定利息；须核对与另计期间利息是否重叠及履行抵扣')
            base = _first(r"以" + money_pattern + r"为基数", item)
            rate = _first(r"年利率([\d.]+)%", item)
            start = _date(_first(r"自(\d{4}年\d{1,2}月\d{1,2}日)起", item))
            result["ordinary_interest"] = {"text": item, "base": _money(base), "annual_rate": rate, "start_date": start, "source": source(item)}
            if not (base and rate and start):
                result["warnings"].append("利息条件不能完整结构化，保留判项原文供律师核对，不计算利息")
    if result["principal"] is None or not supported_items:
        result["warnings"].append("不属于可自动映射的单一主体明确本金给付案件，请人工提取要素")
        result["needs_review"] = True
    if result["needs_review"]:
        result["principal"] = None
        result["awarded_costs"] = []
        result["ordinary_interest"] = None
        result['fixed_interest'] = None
    return result
