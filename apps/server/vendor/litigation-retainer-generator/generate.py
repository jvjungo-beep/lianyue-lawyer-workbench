#!/usr/bin/env python3
"""生成广东连越（深圳）律师事务所诉讼及刑事辩护委托材料。"""

import argparse
from datetime import datetime, timedelta
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import sys
import tempfile
import unicodedata
import zipfile
from xml.etree import ElementTree
from xml.sax.saxutils import escape

from docx import Document


SKILL_ROOT = Path(__file__).resolve().parent
if str(SKILL_ROOT) not in sys.path:
    sys.path.insert(0, str(SKILL_ROOT))
TEMPLATE_DIR = SKILL_ROOT / "assets" / "templates"
CURRENT_YEAR = str(datetime.now().year)

LAW_FIRM = "广东连越（深圳）律师事务所"
RESULT_VERSION = "1"
LEGACY_ATTORNEY_VALUES = (
    "居君", "张文刚", "18665977240", "15989406216", "186-6597-7240", "159-8940-6216",
)

# 每个模板文件对应的结构化种类与人类可读角色，用于对外 JSON 的 manifest 字段。
FILE_KINDS = {
    "01民事委托代理合同.docx": "civil_contract",
    "02民事授权委托书.docx": "civil_authorization",
    "⭐当事人需提供的材料清单.docx": "client_checklist",
    "04律师事务所函.docx": "law_firm_letter",
    "03法定代表人身份证明.docx": "legal_rep_certificate",
    "⭐贵公司需提供的材料清单.docx": "client_checklist_org",
    "05律师事务所函.docx": "law_firm_letter",
    "01刑事辩护委托合同.docx": "criminal_contract",
    "02刑事授权委托书.docx": "criminal_authorization",
    "⭐贵方需提供的材料清单.docx": "client_checklist_criminal",
    "04会见信.docx": "meeting_letter",
    "01常年法律顾问服务合同.docx": "legal_counsel_contract",
    "06诉讼风险告知书.docx": "litigation_risk_notice",
}
FILE_ROLES = {
    "civil_contract": "民事委托代理合同",
    "civil_authorization": "授权委托书",
    "client_checklist": "当事人需提供的材料清单",
    "law_firm_letter": "律师事务所函",
    "civil_contract_org": "民事委托代理合同（组织）",
    "civil_authorization_org": "民事授权委托书（组织）",
    "legal_rep_certificate": "法定代表人身份证明",
    "client_checklist_org": "客户公司需提供的材料清单",
    "criminal_contract": "刑事辩护委托合同",
    "criminal_authorization": "刑事授权委托书",
    "client_checklist_criminal": "刑事辩护需提供的材料清单",
    "meeting_letter": "会见信",
    "legal_counsel_contract": "常年法律顾问服务合同",
    "litigation_risk_notice": "诉讼风险告知书",
}

TEMPLATE_MANIFEST = {
    "个人-半风险": [
        "01民事委托代理合同.docx",
        "02民事授权委托书.docx",
        "⭐当事人需提供的材料清单.docx",
        "04律师事务所函.docx",
        "06诉讼风险告知书.docx",
    ],
    "个人-固定": [
        "01民事委托代理合同.docx",
        "02民事授权委托书.docx",
        "⭐当事人需提供的材料清单.docx",
        "04律师事务所函.docx",
        "06诉讼风险告知书.docx",
    ],
    "公司-半风险": [
        "01民事委托代理合同.docx",
        "02民事授权委托书.docx",
        "03法定代表人身份证明.docx",
        "⭐贵公司需提供的材料清单.docx",
        "05律师事务所函.docx",
        "06诉讼风险告知书.docx",
    ],
    "公司-固定": [
        "01民事委托代理合同.docx",
        "02民事授权委托书.docx",
        "03法定代表人身份证明.docx",
        "⭐贵公司需提供的材料清单.docx",
        "05律师事务所函.docx",
        "06诉讼风险告知书.docx",
    ],
    "刑事": [
        "01刑事辩护委托合同.docx",
        "02刑事授权委托书.docx",
        "⭐贵方需提供的材料清单.docx",
        "04会见信.docx",
    ],
    "常年法律顾问": ["01常年法律顾问服务合同.docx"],
}

TEMPLATE_KIND_MANIFEST = {
    "个人-半风险": [
        "civil_contract",
        "civil_authorization",
        "client_checklist",
        "law_firm_letter",
        "litigation_risk_notice",
    ],
    "个人-固定": [
        "civil_contract",
        "civil_authorization",
        "client_checklist",
        "law_firm_letter",
        "litigation_risk_notice",
    ],
    "公司-半风险": [
        "civil_contract_org",
        "civil_authorization_org",
        "legal_rep_certificate",
        "client_checklist_org",
        "law_firm_letter",
        "litigation_risk_notice",
    ],
    "公司-固定": [
        "civil_contract_org",
        "civil_authorization_org",
        "legal_rep_certificate",
        "client_checklist_org",
        "law_firm_letter",
        "litigation_risk_notice",
    ],
    "刑事": [
        "criminal_contract",
        "criminal_authorization",
        "client_checklist_criminal",
        "meeting_letter",
    ],
    "常年法律顾问": ["legal_counsel_contract"],
}

# v0.136 G-01：每个分支×文书种类「代码依赖的必需槽位」。
# 模板维护时误删槽位（如授权委托书丢掉 {{PARTY_DETAILS}}）会让逐人明细/案号整段静默消失，
# 因此这些槽位必须同时满足：模板里真实存在 + 渲染后内容真的出现在成件里。
REQUIRED_PLACEHOLDERS = {
    "civil_contract": (
        "{{CASE_NO}}", "{{PLAINTIFF}}", "{{DEFENDANT_CAUSE}}", "{{STAGE}}", "{{YEAR}}",
        "{{LAWYER_TEAM}}", "{{UPFRONT_FEE}}", "{{UPFRONT_FEE_SHORT}}",
    ),
    "civil_authorization": (
        "{{CASE_NO}}", "{{PLAINTIFF}}", "{{PARTY_DETAILS}}", "{{DEFENDANT_CAUSE}}",
        "{{STAGE}}", "{{YEAR}}", "{{LAWYER_1_NAME}}",
    ),
    "civil_authorization_org": (
        "{{CASE_NO}}", "{{PLAINTIFF}}", "{{PARTY_DETAILS}}", "{{DEFENDANT}}", "{{CAUSE}}",
        "{{STAGE}}", "{{YEAR}}", "{{LAWYER_1_NAME}}",
    ),
    "legal_rep_certificate": ("{{PLAINTIFF}}", "{{LEGAL_REP}}", "{{LEGAL_REP_POSITION}}", "{{CREDIT_CODE}}"),
    "client_checklist": ("{{CASE_LABEL}}", "{{LAWYER_1_NAME}}", "{{LAWYER_1_PHONE}}"),
    "client_checklist_criminal": ("{{CASE_LABEL}}", "{{LAWYER_1_NAME}}", "{{LAWYER_1_PHONE}}"),
    "law_firm_letter": (
        "{{CASE_NO}}", "{{PLAINTIFF}}", "{{CASE_FULL}}", "{{COURT}}", "{{FIRST_STAGE}}",
        "{{LETTER_DATE}}", "{{YEAR}}", "{{LAWYER_1_NAME}}",
    ),
    "criminal_contract": (
        "{{CASE_NO}}", "{{CLIENT}}", "{{DEFENDANT}}", "{{CRIME}}", "{{STAGE}}", "{{YEAR}}", "{{UPFRONT_FEE}}",
    ),
    "criminal_authorization": (
        "{{CASE_NO}}", "{{CLIENT}}", "{{DEFENDANT}}", "{{CRIME}}", "{{STAGE_DESC}}",
        "{{CLIENT_ID_NO}}", "{{YEAR}}",
    ),
    "meeting_letter": ("{{DEFENDANT}}", "{{CRIME}}", "{{DETENTION}}", "{{LAWYER_1_NAME}}", "{{YEAR}}"),
    "legal_counsel_contract": (
        "{{CLIENT_NAME}}", "{{COUNSEL_START_DATE}}", "{{COUNSEL_END_DATE}}", "{{COUNSEL_TERM}}",
        "{{COUNSEL_FEE_UPPER}}", "{{YEAR}}", "{{LAWYER_TEAM}}",
    ),
    "litigation_risk_notice": (),
}

LEGACY_GENERATED_NAMES = {
    "01当事人需提供的材料清单.docx",
    "04贵公司需提供的材料清单.docx",
    "03贵方需提供的材料清单.docx",

    "1、民事委托代理合同.docx",
    "2、授权委托书.docx",
    "⭐️当事人需提供的材料清单.docx",
    "03当事人需提供的材料清单.docx",
    "⭐️贵公司需提供的材料清单.docx",
    "1、刑事辩护委托合同.docx",
    "2、刑事授权委托书.docx",
    "⭐️贵方需提供的材料清单.docx",
    "律师事务所函.docx",
    "会见信.docx",
    "一审所函.docx",
    "00委托材料交付清单.docx",
}

CRIMINAL_CASE_KEYWORDS = [
    "刑事", "涉嫌", "犯罪", "辩护", "嫌疑人", "被告人", "拘役", "管制", "逮捕",
    "羁押", "看守所", "起诉书", "贩毒", "盗窃", "抢劫", "强奸", "故意伤害",
    "受贿", "行贿", "贪污", "挪用", "洗钱", "走私", "开设赌场", "非法集资",
    "诈骗", "集资诈骗", "寻衅滋事", "聚众斗殴", "危险驾驶", "交通肇事",
    "容留他人吸毒", "非法经营", "侵犯商业秘密", "虚假广告", "非法行医",
    "假冒注册商标", "销售假冒注册商标", "假冒专利", "侵犯著作权",
    "侵犯公民个人信息", "侦查", "审查起诉", "会见", "批捕", "取保候审", "监视居住",
]
ORGANIZATION_KEYWORDS = [
    "公司", "有限责任公司", "股份", "集团", "企业", "中心", "事务所", "合伙", "厂",
    "合作社", "协会", "医院", "学校", "政府", "管理局", "监督局", "委员会", "基金会",
    "机关", "事业单位", "大学", "学院", "研究院", "研究所", "个体工商户",
]
CRIMINAL_STAGES = ["侦查", "审查起诉", "一审", "二审", "申诉", "再审"]

# 多当事人逐人结构化的上限与字段：每个当事人独立渲染，姓名不丢不并。
PARTY_LIMIT = 10
PARTY_FIELD_SUFFIXES = (
    "name", "type", "id_no", "credit_code", "legal_rep", "legal_rep_position", "relationship",
)


class ValidationError(ValueError):
    """用户输入无法安全生成委托材料。"""


class TemplateError(RuntimeError):
    """内置模板缺失、损坏或与清单不一致。"""


class TemplateSlotMissingError(TemplateError):
    """内置模板缺少必需槽位（v0.139 V-01）。

    与其它模板错误的区别在于可以结构化回传「缺哪些槽位、哪个模板」，
    服务端据此返回 HTTP 400 + code=RETAINER_TEMPLATE_SLOT_MISSING，
    而不是让律师只看到一个 500 与一句笼统的失败提示。
    """

    def __init__(self, message, *, template, missing):
        super().__init__(message)
        self.template = str(template)
        self.missing = [str(slot) for slot in missing]


def detect_case_type(text: str) -> str:
    return "criminal" if any(keyword in (text or "") for keyword in CRIMINAL_CASE_KEYWORDS) else "civil"


def choose_case_type(text: str, override: str = None) -> str:
    if override:
        value = override.strip().lower()
        if value not in {"civil", "criminal", "legal_counsel"}:
            raise ValidationError("案件类型只能是 civil、criminal 或 legal_counsel")
        return value
    return detect_case_type(text)


def detect_party_type(name: str) -> str:
    return "organization" if any(keyword in (name or "").strip() for keyword in ORGANIZATION_KEYWORDS) else "individual"


def choose_party_type(name: str, override: str = None) -> str:
    if override:
        value = override.strip().lower().replace("company", "organization")
        if value not in {"individual", "organization"}:
            raise ValidationError("主体类型只能是 individual 或 organization")
        return value
    return detect_party_type(name)


def detect_fee_type(fee_desc: str) -> str:
    keywords = ["风险", "%", "百分之", "回款", "后期", "分成"]
    return "semi_risk" if any(keyword in (fee_desc or "") for keyword in keywords) else "fixed"


_CN_DIGITS = {
    "零": 0, "〇": 0, "○": 0,
    "一": 1, "壹": 1, "二": 2, "贰": 2, "貳": 2, "两": 2, "兩": 2,
    "三": 3, "叁": 3, "參": 3, "四": 4, "肆": 4, "五": 5, "伍": 5,
    "六": 6, "陆": 6, "陸": 6, "七": 7, "柒": 7, "八": 8, "捌": 8,
    "九": 9, "玖": 9,
}
_CN_SMALL_UNITS = {"十": 10, "拾": 10, "百": 100, "佰": 100, "千": 1000, "仟": 1000}
_CN_BIG_UNITS = {"万": 10000, "萬": 10000, "亿": 100000000, "億": 100000000}


def _parse_chinese_integer(text: str) -> int:
    total = section = number = 0
    seen = False
    for char in text:
        if char in _CN_DIGITS:
            number = _CN_DIGITS[char]
            seen = True
        elif char in _CN_SMALL_UNITS:
            seen = True
            section += (number or 1) * _CN_SMALL_UNITS[char]
            number = 0
        elif char in _CN_BIG_UNITS:
            seen = True
            section += number
            total += (section or 1) * _CN_BIG_UNITS[char]
            section = number = 0
    if not seen:
        raise ValidationError(f"无法识别金额：{text}")
    return total + section + number


def _normalize_chinese_money(text: str) -> str:
    digits = "零一二三四五六七八九"
    units = dict(zip("拾佰仟萬億", "十百千万亿"))
    return "".join(digits[_CN_DIGITS[char]] if char in _CN_DIGITS else units.get(char, char) for char in text)


def parse_money(text: str) -> Decimal:
    if text is None or not str(text).strip():
        raise ValidationError("律师费金额不能为空")
    normalized = re.sub(r"^(?:人民币\s*)?[￥¥]?\s*", "", str(text).strip()).replace("，", ",")
    match = re.fullmatch(r"([0-9]+|[0-9]{1,3}(?:,[0-9]{3})+)(\.[0-9]{1,2})?\s*([万萬亿億]?)\s*(?:元)?", normalized)
    maximum = Decimal("90071992547409.91")
    if match:
        integer, fraction, unit = match.groups()
        digits = integer.replace(",", "").lstrip("0") or "0"
        if len(digits) > 14:
            raise ValidationError("律师费金额超出可处理范围")
        value = Decimal(digits + (fraction or ""))
        if unit in {"万", "萬"}:
            value *= 10000
        elif unit in {"亿", "億"}:
            value *= 100000000
    else:
        chinese = (normalized[:-1] if normalized.endswith("元") else normalized).strip()
        if not re.fullmatch(
            r"[零〇○一壹二贰貳两兩三叁參四肆五伍六陆陸七柒八捌九玖十拾百佰千仟万萬亿億]+",
            chinese,
        ):
            raise ValidationError(f"无法完整识别金额：{text}，请核对千分位和小数位")
        value = Decimal(_parse_chinese_integer(chinese))
        canonical = _normalize_chinese_money(_int_to_chinese_upper(int(value))) if 0 < value <= maximum else ""
        if canonical and _normalize_chinese_money(chinese) not in {canonical, canonical.removeprefix("一") if canonical.startswith("一十") else canonical}:
            raise ValidationError(f"中文律师费金额写法含糊：{text}，请填写完整金额或使用阿拉伯数字")
    if value > maximum:
        raise ValidationError("律师费金额超出可处理范围")
    value = value.quantize(Decimal("0.01"))
    if value <= 0:
        raise ValidationError("律师费金额必须大于0")
    return value


def _four_digit_upper(group: int) -> str:
    digits = "零壹贰叁肆伍陆柒捌玖"
    units = ["", "拾", "佰", "仟"]
    result = ""
    started = False
    for index in range(3, -1, -1):
        digit = (group // (10 ** index)) % 10
        if digit == 0:
            if started and not result.endswith("零"):
                result += "零"
        else:
            result += digits[digit] + units[index]
            started = True
    return result.rstrip("零")


def _int_to_chinese_upper(number: int) -> str:
    if number == 0:
        return "零"
    big_units = ["", "万", "亿", "兆"]
    groups = []
    while number:
        groups.append(number % 10000)
        number //= 10000
    parts = []
    for index in range(len(groups) - 1, -1, -1):
        group = groups[index]
        if group == 0:
            if parts and not parts[-1].endswith("零"):
                parts.append("零")
            continue
        if parts and group < 1000 and not parts[-1].endswith("零"):
            parts.append("零")
        parts.append(_four_digit_upper(group) + big_units[index])
    result = "".join(parts).rstrip("零")
    while "零零" in result:
        result = result.replace("零零", "零")
    return result


def format_rmb_upper(value: Decimal) -> str:
    amount = Decimal(value).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    yuan = int(amount)
    jiao, fen = divmod(int((amount - Decimal(yuan)) * 100), 10)
    digits = "零壹贰叁肆伍陆柒捌玖"
    result = f"{_int_to_chinese_upper(yuan)}元"
    if jiao == fen == 0:
        return result + "整"
    if jiao:
        result += digits[jiao] + "角"
    elif fen:
        result += "零"
    if fen:
        result += digits[fen] + "分"
    return result


def _format_short_money(value: Decimal) -> str:
    amount = Decimal(value).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    return f"¥{int(amount):,}" if amount == amount.to_integral() else f"¥{amount:,.2f}"


def _simple_integer_cn(number: int) -> str:
    digits = "零一二三四五六七八九"
    if number < 10:
        return digits[number]
    if number < 20:
        return "十" + (digits[number % 10] if number % 10 else "")
    if number < 100:
        return digits[number // 10] + "十" + (digits[number % 10] if number % 10 else "")
    if number == 100:
        return "一百"
    raise ValidationError("比例超出支持范围")


def _decimal_to_chinese(value: Decimal) -> str:
    text = format(value.normalize(), "f")
    integer, dot, fraction = text.partition(".")
    result = _simple_integer_cn(int(integer))
    if dot:
        digits = "零一二三四五六七八九"
        result += "点" + "".join(digits[int(char)] for char in fraction)
    return result


_RISK_FEE_DESCRIPTION = re.compile(
    r"前期\s*(.+?)\s*(?:[，,、；;+＋]\s*(?:按\s*)?|加\s*)(?:(?:执行)?回款\s*)?([0-9]+(?:\.[0-9]{1,2})?)\s*[%％](?:风险)?"
)


def _parse_risk_rate(value) -> Decimal:
    match = re.fullmatch(r"(\d+(?:\.\d{1,2})?)\s*[%％]?", str(value or "").strip())
    if not match:
        raise ValidationError("风险比例必须是完整十进制数字，最多两位小数，可带百分号")
    rate = Decimal(match.group(1)).normalize()
    if rate <= 0 or rate > 100:
        raise ValidationError("风险比例必须大于0且不超过100%")
    return rate


def parse_fee(fee_desc: str, fee_type: str, upfront_override=None, risk_rate_override=None) -> dict:
    normalized_type = (fee_type or "").replace("semi-risk", "semi_risk")
    description = str(fee_desc or "").strip()
    if normalized_type == "fixed":
        if risk_rate_override:
            raise ValidationError("固定收费不能填写风险比例")
        amount = parse_money(upfront_override or description)
        if upfront_override and description and parse_money(description) != amount:
            raise ValidationError("费用描述与固定收费金额矛盾")
    elif normalized_type == "semi_risk":
        matched = _RISK_FEE_DESCRIPTION.fullmatch(description) if description else None
        if description and not matched:
            raise ValidationError("半风险费用描述须明确前期金额和回款比例，如“前期3万元加回款5%”")
        described_amount = parse_money(matched.group(1)) if matched else None
        described_rate = _parse_risk_rate(matched.group(2)) if matched else None
        amount = parse_money(upfront_override) if upfront_override is not None else described_amount
        rate = _parse_risk_rate(risk_rate_override) if risk_rate_override is not None else described_rate
        if amount is None or rate is None:
            raise ValidationError("半风险收费必须明确填写前期金额和风险比例")
        if matched and (amount != described_amount or rate != described_rate):
            raise ValidationError("费用描述与结构化前期金额或风险比例矛盾")
    else:
        raise ValidationError("收费类型只能是 fixed 或 semi-risk")
    result = {
        "upfront": format_rmb_upper(amount),
        "upfront_short": _format_short_money(amount),
        "risk_rate": "百分之___（___%）",
        "upfront_value": str(amount),
    }
    if normalized_type == "semi_risk":
        rate_text = format(rate, "f")
        result["risk_rate"] = f"百分之{_decimal_to_chinese(rate)}（{rate_text}%）"
        result["risk_rate_value"] = rate_text
    return result


def sanitize_path_component(value: str, max_length: int = 100) -> str:
    text = re.sub(r"[\x00-\x1f<>:\"/\\|?*]", " ", str(value or ""))
    text = text.replace("..", " ")
    text = re.sub(r"\s+", " ", text).strip(" .")
    # 为数字后缀留余量，兼容以 UTF-8 字节限制文件名的文件系统。
    return (text or "未命名案件")[:max_length].encode("utf-8")[:230].decode("utf-8", errors="ignore").rstrip(" .")


def select_output_directory(output_base, directory_name: str, overwrite: bool = False) -> Path:
    base = Path(output_base).expanduser().resolve()
    target = base / sanitize_path_component(directory_name)
    if overwrite or not (target.exists() or target.is_symlink()):
        return target
    index = 2
    while True:
        candidate = base / f"{target.name}（{index}）"
        if not (candidate.exists() or candidate.is_symlink()):
            return candidate
        index += 1


def _reserve_output_directory(output_base, directory_name: str, overwrite: bool) -> Path:
    while True:
        target = select_output_directory(output_base, directory_name, overwrite=overwrite)
        try:
            target.mkdir(exist_ok=overwrite)
            return target
        except FileExistsError:
            if overwrite:
                raise



def _profile_for(case_type: str, party_type: str, fee_type: str) -> str:
    if case_type == "criminal":
        return "刑事"
    if case_type == "legal_counsel":
        return "常年法律顾问"
    party = "个人" if party_type == "individual" else "公司"
    fee = "半风险" if fee_type == "semi_risk" else "固定"
    return f"{party}-{fee}"


def _output_names_for_profile(profile: str) -> list:
    if profile not in TEMPLATE_MANIFEST:
        raise TemplateError(f"未知输出文件名组合：{profile}")
    output_names = TEMPLATE_MANIFEST[profile]
    if len(set(output_names)) != len(output_names):
        raise TemplateError(f"输出文件名存在重复：{profile}")
    return output_names


def _output_name_for_template(profile: str, template_name: str) -> str:
    if template_name not in TEMPLATE_MANIFEST[profile]:
        raise TemplateError(f"模板未登记输出文件名：{profile}/{template_name}")
    return template_name


def _kind_for_template(profile: str, template_name: str) -> str:
    if profile not in TEMPLATE_KIND_MANIFEST:
        raise TemplateError(f"未知模板类型组合：{profile}")
    source_names = TEMPLATE_MANIFEST.get(profile, [])
    kind_names = TEMPLATE_KIND_MANIFEST[profile]
    if len(source_names) != len(kind_names):
        raise TemplateError(f"模板与类型数量不一致：{profile}")
    try:
        index = source_names.index(template_name)
    except ValueError as exc:
        raise TemplateError(f"模板未登记类型：{profile}/{template_name}") from exc
    return kind_names[index]


def validate_template_profile(profile: str, template_root=None):
    if profile not in TEMPLATE_MANIFEST:
        raise TemplateError(f"未知模板组合：{profile}")
    _output_names_for_profile(profile)
    for name in TEMPLATE_MANIFEST[profile]:
        _kind_for_template(profile, name)
    root = Path(template_root or TEMPLATE_DIR)
    profile_dir = root / profile
    if not profile_dir.is_dir():
        raise TemplateError(f"模板目录不存在：{profile_dir}")
    expected = TEMPLATE_MANIFEST[profile]
    actual = sorted(path.name for path in profile_dir.glob("*.docx"))
    if sorted(expected) != actual:
        missing = sorted(set(expected) - set(actual))
        extra = sorted(set(actual) - set(expected))
        details = []
        if missing:
            details.append(f"缺少 {missing}")
        if extra:
            details.append(f"多出 {extra}")
        raise TemplateError(f"模板清单不一致（{profile}）：{'；'.join(details)}")
    paths = []
    for name in expected:
        path = profile_dir / name
        if not zipfile.is_zipfile(path):
            raise TemplateError(f"模板不是有效DOCX：{path}")
        try:
            Document(path)
        except Exception as exc:
            raise TemplateError(f"模板无法打开：{path}（{exc}）") from exc
        paths.append(path)
    return paths


def ensure_templates(profile: str = None):
    if profile:
        return validate_template_profile(profile)
    return {name: validate_template_profile(name) for name in TEMPLATE_MANIFEST}


def _fact_label(value):
    # 仅检查占位词，出件仍使用原始名称和阶段。
    return re.sub(r"[\s()（）\[\]〔〕【】「」『』\"'“”‘’。．.!！?？:：]", "", value)


def _normalize_stages(stage_text: str, version="legacy"):
    parts = re.split(r"[、,，;；/]" if version == "342" else r"[、,，;；]", stage_text or "")
    stages = []
    for part in parts:
        for segment in re.split(r"[\r\n／/|]+", part.strip()):
            label = re.sub(r"^(?:代理)?阶段", "", _fact_label(segment))
            label = re.sub(r"(?:阶段)+$", "", label)
            if _is_placeholder(label) or label in {"待定", "暂缺", "占位"}:
                raise ValidationError("代理阶段不能为空或使用占位内容，请逐项核对真实代理阶段")
        stage = part.strip().removesuffix("阶段").strip()
        stages.append(stage.replace("申请再审", "再审") if version == "legacy" else stage)
    return stages


def _validate_criminal_stages(stages, allowed=CRIMINAL_STAGES):
    if not stages or any(stage not in allowed for stage in stages):
        raise ValidationError("刑事代理阶段须明确填写侦查、审查起诉、一审、二审、申诉或再审，可用顿号分隔")
    stage_order = [allowed.index(stage) for stage in stages]
    if any(current >= following for current, following in zip(stage_order, stage_order[1:])):
        raise ValidationError("刑事代理阶段须按先后顺序填写，同一阶段只能填写一次")


def _validate_criminal_relationship(params: dict) -> None:
    def names(key):
        return _party_names(str(params[key]))

    clients, defendants = names("plaintiff"), names("defendant")
    if len(clients) == len(defendants) == 1:
        params["plaintiff"], params["defendant"] = clients[0], defendants[0]
    relationship = str(params.get("client_relationship") or "").strip()
    same = str(params["defendant"]).strip() == str(params["plaintiff"]).strip()
    if relationship == "本人" and not same:
        raise ValidationError("本人委托要求委托人与犯罪嫌疑人/被告人为同一人")
    if _is_placeholder(params["defendant"]):
        raise ValidationError("刑事犯罪嫌疑人/被告人必须填写真实姓名")
    if same and relationship != "本人":
        raise ValidationError(
            "刑事犯罪嫌疑人/被告人不能默认等同于委托人；"
            "如确为本人委托，请将与被告人关系填写为“本人”"
        )


def _checklist_name(name: str) -> str:
    """沿用六字简称；截点在完整括注内时保留至该层闭符，不改主体原文。"""
    for suffix in ["有限责任公司", "股份有限公司", "有限公司", "有限合伙"]:
        name = name.replace(suffix, "")
    pairs = dict(zip("(（[［【〔{｛「『〈《", ")）]］】〕}｝」』〉》"))
    stack = []
    for end, char in enumerate(name, 1):
        if char in pairs:
            stack.append(pairs[char])
        elif stack and char == stack[-1]:
            stack.pop()
        if end >= 6 and not stack:
            return name[:end]
    # 原输入缺少闭符时不猜补，也不把后面的其他主体拼入简称。
    return name[:6]


def _case_label(plaintiff: str, defendant: str, cause: str) -> str:
    return f"{_checklist_name(plaintiff)}vs{_checklist_name(defendant)} {cause}"


def _optional_fact(value) -> str:
    """读取可选事实：占位或空值一律返回空串，绝不补齐或编造。"""
    text = str(value or "").strip()
    if _is_placeholder(text):
        return ""
    if "\x00" in text or "\n" in text or len(text) > 60:
        raise ValidationError("当事人事实字段包含无效内容或超长")
    return text


def _validate_party_name_line_breaks(name: str, index: int) -> None:
    if "\n" in name or "\r" in name:
        raise ValidationError(f"第 {index} 位当事人姓名不能包含分隔符「换行」，请逐人结构化后再生成")


def _party_names(value, separators="、;；\r\n"):
    pairs = dict(zip("(（[【〔", ")）]】〕"))
    stack, names, name = [], [], ""
    for char in value:
        if char in pairs:
            stack.append(pairs[char])
        elif stack and char == stack[-1]:
            stack.pop()
        if char in separators and (not stack or char in "\r\n"):
            if name.strip():
                names.append(name.strip())
            name = ""
        else:
            name += char
    if stack:
        return [part.strip() for part in re.split("[" + re.escape(separators) + "]", value) if part.strip()]
    return names + ([name.strip()] if name.strip() else [])


def _check_party_name(name, party_type=None):
    separators = "、,，;；/／\\|\r\n"
    parts = _party_names(name, separators)
    labels = map(_fact_label, parts)
    if not parts or any(_is_placeholder(item) or item in {"占位", "暂缺", "待定", "对方", "对方当事人"} for item in labels):
        raise ValidationError("当事人姓名含占位内容，请逐人核对")
    if not any(char in separators for char in name):
        return
    org_end = re.compile(r"(?:公司|集团|企业|商行|中心|事务所|合伙|银行|分行|支行|协会|医院|学校|厂|社|\b(?:ltd|inc|llc|corp|limited|plc)\.?)(?:\s*(?:（[^（）]+）|\([^()]+\)))?$", re.I)
    if (party_type == "individual" or name[0] in separators or name[-1] in separators or "\n" in name or "\r" in name
            or len(_party_names(name, "、;；\\|\r\n")) > 1
            or (len(parts) > 1 and (not org_end.search(parts[-1]) or any(org_end.search(part) for part in parts[:-1])))):
        raise ValidationError("当事人姓名包含不明确的分隔符，请逐人核对")


def _check_party_list(value):
    names = _party_names(value)
    if not names:
        raise ValidationError("当事人名单不能为空或只有分隔符")
    for name in names:
        _check_party_name(name)


def _normalize_party_facts(values) -> list:
    """逐人校验并规范化当事人事实；姓名逐人保留，用分隔符合并姓名一律报错。"""
    if values in (None, "", []):
        return []
    if not isinstance(values, (list, tuple)):
        raise ValidationError("多当事人必须是结构化数组，不能是拼接后的姓名文本")
    parties = []
    seen = set()
    for index, item in enumerate(values, 1):
        if not isinstance(item, dict):
            raise ValidationError(f"第 {index} 位当事人必须是结构化对象")
        name = str(item.get("name") or "").strip()
        if _is_placeholder(name):
            raise ValidationError(f"第 {index} 位当事人姓名不能为空或使用占位内容")
        _validate_party_name_line_breaks(name, index)
        _check_party_name(name, item.get("party_type") or item.get("partyType"))
        if name in seen:
            raise ValidationError(f"当事人姓名重复：{name}，请核对后重试")
        seen.add(name)
        party_type = str(item.get("party_type") or item.get("partyType") or "").strip()
        if party_type not in {"individual", "organization"}:
            raise ValidationError(f"当事人 {name} 的主体类型必须明确为 individual 或 organization")
        parties.append({
            "name": name,
            "party_type": party_type,
            "id_no": _optional_fact(item.get("id_no")),
            "credit_code": _optional_fact(item.get("credit_code")),
            "legal_rep": _optional_fact(item.get("legal_rep")),
            "legal_rep_position": _optional_fact(item.get("legal_rep_position")),
            "relationship": _optional_fact(item.get("relationship")),
        })
    if len(parties) > PARTY_LIMIT:
        raise ValidationError(f"当事人最多 {PARTY_LIMIT} 位，请核对后重新录入")
    return parties


def _resolve_parties(params: dict) -> list:
    """返回逐人当事人清单；未提供结构化清单时按委托方文本生成单人条目，不编造身份信息。"""
    parties = params.get("parties") or []
    if parties:
        return parties
    return [{
        "name": str(params.get("plaintiff") or "").strip(),
        "party_type": "organization" if params.get("party_type") == "organization" else "individual",
        "id_no": "",
        "credit_code": "",
        "legal_rep": str(params.get("legal_rep") or "").strip(),
        "legal_rep_position": str(params.get("legal_rep_position") or "").strip(),
        "relationship": "",
    }]


def _fact_or_blank(value) -> str:
    """事实缺省时统一留空占位，绝不编造。"""
    return _optional_fact(value) or "______"


def _party_detail_lines(parties: list) -> list:
    """逐人渲染当事人明细：个人渲染身份证号，组织渲染统一社会信用代码与法定代表人。"""
    lines = []
    total = len(parties)
    for index, party in enumerate(parties, 1):
        if party["party_type"] == "organization":
            fields = [
                "组织",
                "统一社会信用代码：" + _fact_or_blank(party.get("credit_code")),
                "法定代表人：" + _fact_or_blank(party.get("legal_rep")),
                "法定代表人职务：" + _fact_or_blank(party.get("legal_rep_position")),
            ]
        else:
            fields = [
                "自然人",
                "身份证号：" + _fact_or_blank(party.get("id_no")),
            ]
        if party.get("relationship"):
            fields.append("与委托人关系：" + party["relationship"])
        prefix = "委托人" if total == 1 else f"委托人（{index}）"
        lines.append(f"{prefix}：{party['name']}（" + "；".join(fields) + "）")
    return lines


def _build_replacements(params: dict) -> dict:
    fee = params["fee_info"]
    org_party = next(
        (party for party in _resolve_parties(params) if party["party_type"] == "organization"), None
    )
    common_fact_replacements = {
        # 案号只来自输入或案件资料；缺失时正文明确留空占位。
        "{{CASE_NO}}": _fact_or_blank(params.get("case_no")),
        # 逐人当事人明细；单人时仍逐字段渲染，缺失项留空占位。
        "{{PARTY_DETAILS}}": "\n".join(_party_detail_lines(_resolve_parties(params))),
        "{{CREDIT_CODE}}": _fact_or_blank((org_party or {}).get("credit_code")),
    }
    attorney_replacements = {
        "{{LAWYER_1_NAME}}": params.get("lawyer_1_name") or "",
        "{{LAWYER_1_PHONE}}": params.get("lawyer_1_phone") or "",
        "{{LAWYER_2_NAME}}": params.get("lawyer_2_name") or "",
        "{{LAWYER_2_PHONE}}": params.get("lawyer_2_phone") or "",
        "{{LAWYER_1_TITLE}}": params.get("lawyer_1_title") or "律师",
        "{{LAWYER_2_TITLE}}": params.get("lawyer_2_title") or "律师",
    }
    team = "、".join(
        name + attorney_replacements[f"{{{{LAWYER_{index}_TITLE}}}}"]
        for index in (1, 2)
        if (name := attorney_replacements[f"{{{{LAWYER_{index}_NAME}}}}"])
    )
    attorney_replacements["{{LAWYER_TEAM}}"] = team or "______"
    if params["case_type"] == "legal_counsel":
        return {
            **attorney_replacements,
            **common_fact_replacements,
            "{{CLIENT_NAME}}": params["plaintiff"],
            "{{YEAR}}": CURRENT_YEAR,
            "{{COUNSEL_START_DATE}}": params["counsel_start_date"],
            "{{COUNSEL_END_DATE}}": params["counsel_end_date"],
            "{{COUNSEL_TERM}}": params["counsel_term"],
            "{{COUNSEL_FEE_UPPER}}": fee["upfront"],
            "{{COUNSEL_FEE_SHORT}}": fee["upfront_short"],
        }
    if params["case_type"] == "criminal":
        client = params.get("client") or params["plaintiff"]
        defendant = params["defendant"]
        crime = params["crime"] if params["crime"].endswith("罪") else params["crime"] + "罪"
        stages = _normalize_stages(params["stage"])
        stage_circle = {"侦查": "①", "审查起诉": "②", "一审": "③", "二审": "④", "申诉": "⑤", "再审": "⑥"}
        stage_description = {
            "侦查": "侦查阶段", "审查起诉": "审查起诉阶段", "一审": "一审",
            "二审": "二审", "申诉": "申诉", "再审": "再审",
        }
        last_stage = stages[-1]
        relationship = _normalize_relationship(params.get("client_relationship"))
        relationship_clause = "" if relationship == "本人" else f"委托人 {client} 与在押人员 {defendant} 是{relationship}关系，"
        return {
            **attorney_replacements,
            **common_fact_replacements,
            "{{CLIENT}}": client,
            "{{CLIENT_ID_NO}}": params.get("client_id_no") or "______",
            "{{CLIENT_PHONE}}": params.get("client_phone") or "______",
            "{{CLIENT_RELATIONSHIP_CLAUSE}}": relationship_clause,
            "{{DEFENDANT}}": defendant,
            "{{CRIME}}": crime,
            "{{STAGE}}": "".join(stage_circle.get(stage, stage) for stage in stages),
            "{{STAGE_DESC}}": stage_description.get(last_stage, last_stage) + "终结",
            "{{YEAR}}": CURRENT_YEAR,
            "{{DETENTION}}": params.get("detention") or "______看守所",
            "{{UPFRONT_FEE}}": fee["upfront"],
            "{{UPFRONT_FEE_SHORT}}": fee["upfront_short"].lstrip("¥￥"),
            "{{RISK_RATE}}": fee["risk_rate"],
            "{{CASE_LABEL}}": f"{defendant}涉嫌{crime}一案",
            "{{PLAINTIFF}}": client,
            "{{CAUSE}}": crime,
        }

    plaintiff = params["plaintiff"]
    defendant = params["defendant"]
    cause = params["cause"].strip()
    cause_without_dispute = cause[:-2] if cause.endswith("纠纷") else cause
    case_description = f"{defendant} {cause_without_dispute}"
    stages = _normalize_stages(params["stage"])
    first_stage = (stages[0] if stages else "______") + "阶段"
    authority = str(params.get("court") or "").strip()
    # 使用 Word 字符下划线，留白用不换行空格，避免与文字下划线叠加。
    if _is_placeholder(authority):
        heading, authority_reference = "\u00a0" * 12, "贵机关办理的"
    else:
        heading = authority.rstrip("：:").rstrip()
        authority_reference = (
            "贵院受理的" if heading.endswith("法院") else
            "贵委受理的" if heading.endswith("仲裁委员会") else "贵机关办理的"
        )
    return {
        **attorney_replacements,
        **common_fact_replacements,
        "{{PLAINTIFF}}": plaintiff,
        "{{DEFENDANT}}": defendant,
        "{{CAUSE}}": cause_without_dispute,
        "{{STAGE}}": params["stage"],
        "{{YEAR}}": CURRENT_YEAR,
        "{{LETTER_DATE}}": f"{datetime.now().year}年{datetime.now().month}月{datetime.now().day}日",
        "{{COURT}}": heading,
        "{{AUTHORITY_REFERENCE}}": authority_reference,
        "{{LEGAL_REP}}": params.get("legal_rep") or "______",
        "{{LEGAL_REP_POSITION}}": params.get("legal_rep_position") or "______",
        "{{UPFRONT_FEE}}": fee.get("upfront", ""),
        "{{UPFRONT_FEE_SHORT}}": fee.get("upfront_short", "").lstrip("¥￥"),
        "{{RISK_RATE}}": fee.get("risk_rate", ""),
        "{{DEFENDANT_CAUSE}}": case_description,
        "{{CASE_FULL}}": f"{plaintiff}与{case_description}",
        "{{CASE_LABEL}}": _case_label(plaintiff, defendant, cause),
        "{{FIRST_STAGE}}": first_stage,
    }


def _normalize_relationship(value) -> str:
    text = str(value or "").strip()
    if not text or "______" in text:
        return "______"
    return text[:-2] if text.endswith("关系") else text


_LAWYER_2_PARAGRAPH_RE = re.compile(r"<(?:\w+:)?p\b.*?</(?:\w+:)?p>", re.S)
_TEXT_NODE_RE = re.compile(r"(<(?:\w+:)?t\b[^>]*>)[^<]*(</(?:\w+:)?t>)")
_LAWYER_2_COMMA_SLOT_RUNS_RE = re.compile(
    r"<w:r\b[^>]*>(?:(?!</w:r>).)*?<w:t[^>]*>、</w:t>(?:(?!</w:r>).)*?</w:r>"
    r"<w:r\b[^>]*>(?:(?!</w:r>).)*?<w:t[^>]*>\{\{LAWYER_2_NAME\}\}\{\{LAWYER_2_TITLE\}\}\s*</w:t>(?:(?!</w:r>).)*?</w:r>",
    re.S,
)


def _blank_text_nodes(block: str) -> str:
    return _TEXT_NODE_RE.sub(r"\1\2", block)


def _strip_lawyer_2_slots(xml: str) -> str:
    """未勾选律师2时清理模板中的律师2槽位，避免残留“、律师”“，电话：”等空槽。

    只清空文字节点、不删除任何元素，保证 docx_nontext_fingerprint 与模板一致。
    """
    def _blank_lawyer_2_paragraph(match):
        block = match.group(0)
        if "{{LAWYER_2" in block and "{{LAWYER_1" not in block:
            return _blank_text_nodes(block)
        return block

    xml = _LAWYER_2_PARAGRAPH_RE.sub(_blank_lawyer_2_paragraph, xml)
    # 与律师1同段、位于同一文字节点内的复合槽位
    xml = xml.replace("；{{LAWYER_2_NAME}}，电话{{LAWYER_2_PHONE}}", "")
    xml = xml.replace("、{{LAWYER_2_NAME}}{{LAWYER_2_TITLE}}", "")
    # 跨文字节点槽位（个人律所函指派句）：顿号节点 + 律师2槽位节点一并清空
    xml = _LAWYER_2_COMMA_SLOT_RUNS_RE.sub(lambda match: _blank_text_nodes(match.group(0)), xml)
    return xml


def _fill_template(template_path, output_path, replacements, strip_lawyer_2=False):
    with zipfile.ZipFile(template_path, "r") as archive:
        contents = {name: archive.read(name) for name in archive.namelist()}
    for name, data in list(contents.items()):
        if not (name.endswith(".xml") or name.endswith(".rels")):
            continue
        try:
            text = data.decode("utf-8")
        except UnicodeDecodeError:
            continue
        if strip_lawyer_2:
            text = _strip_lawyer_2_slots(text)
        def _replacement_value(match):
            key = match[0]
            if key not in replacements:
                return key
            value = escape(str(replacements[key]))
            # 逐人当事人明细等块状文本：换行落成 Word 换行符，沿用同一 run 的字体格式。
            if "\n" in value:
                value = value.replace("\n", '</w:t><w:br/><w:t xml:space="preserve">')
            return value

        text = re.sub(r"\{\{[A-Z_0-9]+\}\}", _replacement_value, text)
        contents[name] = text.encode("utf-8")
    with zipfile.ZipFile(output_path, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, data in contents.items():
            archive.writestr(name, data)


def docx_nontext_fingerprint(path) -> str:
    """返回 DOCX 的非文字 OOXML 指纹，用于证明输出只替换文本变量。"""
    digest = hashlib.sha256()
    with zipfile.ZipFile(path, "r") as archive:
        for name in sorted(archive.namelist()):
            if not (name.endswith(".xml") or name.endswith(".rels")):
                continue
            root = ElementTree.fromstring(archive.read(name))
            for element in root.iter():
                element.text = None
                element.tail = None
            digest.update(name.encode("utf-8"))
            digest.update(ElementTree.tostring(root, encoding="utf-8"))
    return digest.hexdigest()


def _container_text(container) -> str:
    parts = [paragraph.text for paragraph in container.paragraphs]
    for table in container.tables:
        for row in table.rows:
            for cell in row.cells:
                parts.append(_container_text(cell))
    return "\n".join(parts)


def _document_text(document: Document) -> str:
    parts = [_container_text(document)]
    for section in document.sections:
        for container in [
            section.header, section.footer,
            section.first_page_header, section.first_page_footer,
            section.even_page_header, section.even_page_footer,
        ]:
            parts.append(_container_text(container))
    return "\n".join(parts)


def _kind_for_output_name(profile: str, output_name: str) -> str:
    names = TEMPLATE_MANIFEST.get(profile, [])
    kinds = TEMPLATE_KIND_MANIFEST.get(profile, [])
    if output_name in names and len(names) == len(kinds):
        return kinds[names.index(output_name)]
    # 多组织当事人时法定代表人身份证明会追加「（公司名）」，仍按同一 kind 校验。
    if output_name.startswith("03法定代表人身份证明"):
        return "legal_rep_certificate"
    return ""


def _required_slots(profile: str, output_name: str) -> tuple:
    return REQUIRED_PLACEHOLDERS.get(_kind_for_output_name(profile, output_name), ())


def _template_text(template_path) -> str:
    """把模板 OOXML 的标签去掉，得到可做槽位包含判断的纯文本（跨 run 拆分的槽位也能命中）。"""
    with zipfile.ZipFile(template_path, "r") as archive:
        parts = []
        for name in archive.namelist():
            if not (name.startswith("word/") and name.endswith(".xml")):
                continue
            parts.append(archive.read(name).decode("utf-8", "ignore"))
    return re.sub(r"<[^>]+>", "", "\n".join(parts))


def _assert_template_slots(template_path, profile: str, output_name: str) -> None:
    """模板侧校验（v0.136 G-01）：必需槽位必须真实存在于模板中，缺一即报错，不得静默出件。"""
    slots = _required_slots(profile, output_name)
    if not slots:
        return
    try:
        text = _template_text(template_path)
    except (OSError, zipfile.BadZipFile):
        return  # 模板本身损坏交给 _fill_template / Document 报错，避免重复报错
    missing = [slot for slot in slots if slot not in text]
    if missing:
        raise TemplateSlotMissingError(
            f"模板 {Path(template_path).name} 缺少必需槽位 {'、'.join(missing)}；"
            "请修复模板后再生成，不得静默出件",
            template=Path(template_path).name,
            missing=missing,
        )


def _normalize_slot_text(value: str) -> str:
    return re.sub(r"\s+", "", str(value or ""))


def _slot_needles(value: str) -> list:
    """槽位渲染值 → 需在成件里逐段核对的文本（块状多行按行拆，其余整体比对）。"""
    text = str(value or "")
    lines = [line.strip() for line in text.split("\n") if line.strip()]
    return lines if len(lines) > 1 else ([text.strip()] if text.strip() else [])


def _verify_output(files: dict, params: dict, expected_names=None, slot_values: dict = None) -> list:
    errors = []
    profile = _profile_for(params["case_type"], params["party_type"], params["fee_type"])
    planned = _output_names_for_profile(profile) if expected_names is None else expected_names
    expected = set(planned)
    actual = set(files)
    if expected != actual or len(planned) != len(files):
        errors.append(
            f"生成文件清单不完整：应有{len(planned)}份，实际{len(actual)}份；"
            f"缺少{sorted(expected - actual) or '无'}；多出{sorted(actual - expected) or '无'}"
        )
    for name, path in files.items():
        if not zipfile.is_zipfile(path):
            errors.append(f"{name}: 不是有效DOCX文件")
            continue
        try:
            text = _document_text(Document(path))
        except Exception as exc:
            errors.append(f"{name}: 无法打开（{exc}）")
            continue
        placeholders = sorted(set(re.findall(r"\{\{[A-Z_0-9]+\}\}", text)))
        if placeholders:
            errors.append(f"{name}: 残留占位符 {placeholders}")
        # v0.136 G-01：渲染后必需槽位的内容必须仍然存在（模板漏槽位 = 静默丢内容）。
        required = _required_slots(profile, name)
        if required and slot_values is not None:
            values = slot_values.get(name) or {}
            normalized_text = _normalize_slot_text(text)
            for slot in required:
                expected_value = str(values.get(slot, "")).strip()
                if not expected_value or expected_value == "______":
                    continue  # 本来就留空占位的槽位由 pending_items 提示，不算漏槽
                needles = [_normalize_slot_text(item) for item in _slot_needles(expected_value)]
                if any(needle and needle not in normalized_text for needle in needles):
                    errors.append(
                        f"{name}: 渲染后缺少必需槽位 {slot} 的内容（模板可能已漏掉该槽位，不得静默出件）"
                    )
        # 逐家证明的文件名含单位名称，其中的“合同”不是文种。
        kind = _kind_for_output_name(profile, name)
        if (kind in {"civil_contract", "civil_contract_org", "criminal_contract", "legal_counsel_contract"}
                and params["plaintiff"] not in text):
            errors.append(f"{name}: 缺少委托方 {params['plaintiff']}")
        if kind == "criminal_contract":
            if params["defendant"] not in text or params["crime"].rstrip("罪") not in text:
                errors.append(f"{name}: 缺少当事人或罪名")
    return errors


def _validate_params(params: dict, *, letter_only=False):
    case_type = params.get("case_type", "civil")
    if params.get("parties") and case_type != "civil":
        raise ValidationError("逐人结构化当事人仅适用于民事委托；刑事与常年顾问请填写单一委托方")
    parties = _normalize_party_facts(params.get("parties"))
    if parties:
        # 多当事人以逐人清单为准：姓名逐人保留，拼接后的委托方文本必须与清单完全一致。
        joined = "、".join(party["name"] for party in parties)
        declared_plaintiff = str(params.get("plaintiff") or "").strip()
        if declared_plaintiff and declared_plaintiff != joined:
            raise ValidationError(
                f"委托方名称与逐人结构化当事人不一致：{declared_plaintiff} ≠ {joined}；"
                "请逐人结构化后再生成，不得丢名或并名"
            )
        params["plaintiff"] = joined
        params["parties"] = parties
        derived_party_type = "organization" if any(
            party["party_type"] == "organization" for party in parties
        ) else "individual"
        declared_party_type = params.get("party_type")
        if declared_party_type and declared_party_type != derived_party_type:
            raise ValidationError("主体类型与逐人结构化当事人矛盾：含组织当事人时必须按组织分支渲染")
        params["party_type"] = derived_party_type
    elif params.get("parties") is not None:
        params.pop("parties", None)
    if _is_placeholder(params.get("plaintiff")):
        raise ValidationError("委托方必须填写真实名称")
    _check_party_list(params["plaintiff"])
    if case_type != "legal_counsel" and params.get("defendant"):
        _check_party_list(params["defendant"])
    if case_type != "legal_counsel" and (_is_placeholder(params.get("stage")) or not _normalize_stages(params["stage"])):
        raise ValidationError("代理阶段必须明确填写")
    for index in (1, 2):
        key = f"lawyer_{index}_title"
        title = str(params.get(key) or "律师").strip()
        if title not in {"律师", "实习律师"}:
            raise ValidationError(f"律师{index}职务只能是律师或实习律师")
        params[key] = title
    if case_type == "legal_counsel":
        required = [
            "plaintiff", "fee_info", "party_type", "fee_type",
            "counsel_start_date", "counsel_end_date", "counsel_term",
        ]
        missing = [key for key in required if not params.get(key)]
        if missing:
            raise ValidationError(f"缺少必要参数：{', '.join(missing)}")
        if _is_placeholder(params["counsel_term"]):
            raise ValidationError("常年法律顾问期限必须明确，不能使用占位内容或默认壹年")
        if params["party_type"] != "organization":
            raise ValidationError("常年法律顾问仅支持公司或其他组织客户")
        if str(params["fee_type"]).replace("semi-risk", "semi_risk") != "fixed":
            raise ValidationError("常年法律顾问合同仅支持固定年度顾问费")
        start, end = _parse_counsel_dates(params["counsel_start_date"], params["counsel_end_date"])
        params["counsel_start_date"] = _format_counsel_date(start)
        params["counsel_end_date"] = _format_counsel_date(end)
        # 期限文字与起止日期语义互核：冲突直接报错，无法解析则标注待人工确认，绝不静默取一。
        params["counsel_term_warning"] = _check_counsel_term(start, end, params["counsel_term"])
        if "______" in params["fee_info"].get("upfront", ""):
            raise ValidationError("年度顾问费金额未通过校验")
        return
    if letter_only and not params.get("fee_info") and _is_placeholder(str(params.get("court") or "").strip().rstrip("：:")):
        raise ValidationError("生成所函请填写办案机关全称")
    required = ["plaintiff", "stage", "party_type", "fee_type"]
    if not letter_only:
        required.append("fee_info")
    required += ["defendant", "crime"] if case_type == "criminal" else ["defendant", "cause"]
    missing = [key for key in required if not params.get(key)]
    if missing:
        raise ValidationError(f"缺少必要参数：{', '.join(missing)}")
    if case_type not in {"civil", "criminal"}:
        raise ValidationError("案件类型只能是 civil、criminal 或 legal_counsel")
    if case_type == "criminal":
        _validate_criminal_stages(_normalize_stages(params["stage"]))
        _validate_criminal_relationship(params)
        crime = str(params["crime"]).strip()
        if _is_placeholder(crime):
            raise ValidationError("涉嫌罪名必须填写具体真实罪名")
        crime_core = crime[:-1] if crime.endswith("罪") else crime
        if not crime_core or crime_core in {"案件", "罪名", "涉嫌罪名", "刑事", "刑事案件", "涉嫌"}:
            raise ValidationError("涉嫌罪名必须是具体真实罪名，不能生成“案件罪”")
    else:
        if _is_placeholder(params["defendant"]) or str(params["defendant"]).strip() in {"对方当事人", "对方"}:
            raise ValidationError("对方当事人必须填写真实名称")
        if _is_placeholder(params["cause"]) or str(params["cause"]).strip() in {"案由", "民事案件"}:
            raise ValidationError("民事案由必须填写真实案由")
    _validate_case_no(params)
    if not params.get("parties"):
        params["party_type"] = choose_party_type(params["plaintiff"], params.get("party_type"))
    fee_type = str(params["fee_type"]).replace("semi-risk", "semi_risk")
    if fee_type not in {"fixed", "semi_risk"}:
        raise ValidationError("收费类型只能是 fixed 或 semi-risk")
    if case_type == "criminal" and fee_type != "fixed":
        raise ValidationError("刑事案件不能风险收费，请改用固定收费")
    params["fee_type"] = fee_type
    if "______" in params["fee_info"].get("upfront", ""):
        raise ValidationError("律师费金额未通过校验")
    if fee_type == "semi_risk" and "______" in params["fee_info"].get("risk_rate", ""):
        raise ValidationError("半风险收费比例未通过校验")


def _is_placeholder(value) -> bool:
    text = str(value or "").strip()
    return not text or text in {"待填", "待补充", "待核实"} or "______" in text


def _parse_counsel_date(value) -> datetime:
    text = str(value or "").strip()
    for pattern in ("%Y-%m-%d", "%Y/%m/%d"):
        try:
            return datetime.strptime(text, pattern)
        except ValueError:
            pass
    match = re.fullmatch(r"(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日?", text)
    if not match:
        raise ValidationError("顾问期限日期请填写 YYYY-MM-DD 或 YYYY年M月D日")
    try:
        return datetime(int(match.group(1)), int(match.group(2)), int(match.group(3)))
    except ValueError as exc:
        raise ValidationError("顾问期限日期无效") from exc


def _parse_counsel_dates(start_value, end_value) -> tuple[datetime, datetime]:
    start = _parse_counsel_date(start_value)
    end = _parse_counsel_date(end_value)
    if end < start:
        raise ValidationError("顾问期限结束日不得早于开始日")
    return start, end


def _format_counsel_date(value: datetime) -> str:
    return f"{value.year}年{value.month}月{value.day}日"


_COUNSEL_TERM_NUMBER = r"[0-9零〇○一二两兩三四五六七八九十百千壹贰貳叁參肆伍陆陸柒捌玖拾佰仟]+"


def _parse_term_number(text):
    """把期限数量文字（阿拉伯数字或中文数字）转成整数；无法确定时返回 None。"""
    value = str(text or "").strip()
    if not value:
        return None
    if value.isdigit():
        return int(value)
    try:
        return _parse_chinese_integer(value)
    except ValidationError:
        return None


def _parse_counsel_term(value):
    """解析顾问期限文字：返回（months/days, 数量）；无法确定时返回 (None, None)。"""
    text = re.sub(r"\s+", "", str(value or ""))
    if not text:
        return None, None
    if text in {"半年", "半载", "半年整"}:
        return "months", 6
    match = re.fullmatch(rf"({_COUNSEL_TERM_NUMBER})年(半)", text)
    if match:
        years = _parse_term_number(match.group(1))
        return (None, None) if years is None else ("months", years * 12 + 6)
    match = re.fullmatch(rf"({_COUNSEL_TERM_NUMBER})年({_COUNSEL_TERM_NUMBER})(?:个)?月", text)
    if match:
        years, months = _parse_term_number(match.group(1)), _parse_term_number(match.group(2))
        return (None, None) if None in (years, months) else ("months", years * 12 + months)
    match = re.fullmatch(rf"({_COUNSEL_TERM_NUMBER})(?:个)?年", text)
    if match:
        years = _parse_term_number(match.group(1))
        return (None, None) if years is None else ("months", years * 12)
    match = re.fullmatch(rf"({_COUNSEL_TERM_NUMBER})(?:个)?月", text)
    if match:
        months = _parse_term_number(match.group(1))
        return (None, None) if months is None else ("months", months)
    match = re.fullmatch(rf"({_COUNSEL_TERM_NUMBER})(?:个)?(?:天|日)", text)
    if match:
        days = _parse_term_number(match.group(1))
        return (None, None) if days is None else ("days", days)
    return None, None


def _add_months(value: datetime, months: int) -> datetime:
    """按自然月推进日期；目标月没有该日时回退到该月最后一天。"""
    year = value.year + (value.month - 1 + months) // 12
    if year > datetime.max.year:  # 超出日期范围时，回退日数也无法得到有效日期。
        raise ValidationError("顾问期限超出可核对的日期范围，请核对后重填")
    month = (value.month - 1 + months) % 12 + 1
    day = value.day
    while True:
        try:
            return datetime(year, month, day)
        except ValueError:
            day -= 1


def _check_counsel_term(start: datetime, end: datetime, term) -> str:
    """互核顾问期限文字与起止日期。

    可解析时按自然月（或天）推进推算应到日期，与填写日期不一致即报错，不默认采用其中一个；
    不可解析时返回待人工确认说明，由 pending_items 标注，绝不静默忽略。
    """
    unit, amount = _parse_counsel_term(term)
    if unit == "months" and amount:
        expected_end = _add_months(start, amount) - timedelta(days=1)
        upper = _add_months(start, amount)
        if end in {expected_end, upper}:
            return ""
        raise ValidationError(
            "顾问期限文字与起止日期矛盾：期限写作「{term}」，按 {start} 起算应为 {expected} 止，"
            "实际填写至 {end}；请核对后重填，系统不默认采用其中一个".format(
                term=term,
                start=_format_counsel_date(start),
                expected=_format_counsel_date(expected_end),
                end=_format_counsel_date(end),
            )
        )
    if unit == "days" and amount:
        inclusive = (end - start).days + 1
        if inclusive in {amount, amount + 1}:
            return ""
        raise ValidationError(
            "顾问期限文字与起止日期矛盾：期限写作「{term}」（{days} 天），实际日期跨 {actual} 天；"
            "请核对后重填，系统不默认采用其中一个".format(term=term, days=amount, actual=inclusive)
        )
    return f"顾问期限文字「{term}」无法与起止日期自动互核，签署前请人工确认"


def _validate_case_no(params: dict) -> None:
    """案号只接受真实案号文本；缺失时留空占位，占位或明显非法值直接报错。"""
    raw = params.get("case_no")
    if raw is None:
        return
    text = str(raw).strip()
    if _is_placeholder(text):
        params["case_no"] = ""
        return
    if "\x00" in text or "\n" in text or len(text) > 80:
        raise ValidationError("案件案号包含无效内容或超长")
    if not re.search(r"[0-9]", unicodedata.normalize("NFKC", text)):
        raise ValidationError("案件案号必须包含数字，如（2026）粤0305民初1234号；不得编造")
    compact = re.sub(r"\s+", "", unicodedata.normalize("NFKC", text)).translate(str.maketrans("【〔】〕", "(())"))
    compact = re.sub(r"[a-zA-Z0-9]+", lambda m: m[0].translate(str.maketrans("OolI", "0011"))
                     if re.search("[0-9]", m[0]) else m[0], compact)
    if not re.fullmatch(r"(?:\(\d{4}\)|\d{4})[\u4e00-\u9fa5]{1,6}\d{0,4}[\u4e00-\u9fa5]{1,4}\d{1,6}号?", compact) or re.search(
        r"占位|暂缺|暂未|暂无|待填|待补|待核|待确认|待定|待查|未定|未填|未核|未明|未知|另案|本案|原审|案号", compact
    ):
        raise ValidationError("案件案号格式无法识别，请核对完整案号")
    params["case_no"] = text


def _criminal_pending_items(params: dict, kinds) -> list:
    items = []
    if "meeting_letter" in kinds and _is_placeholder(params.get("detention")):
        items.append("补充监管场所后再出具会见信正式签署版")
    if "criminal_authorization" in kinds:
        if _is_placeholder(params.get("client_id_no")):
            items.append("补充委托人身份证号码后再签署刑事授权委托书")
        if _is_placeholder(params.get("client_phone")):
            items.append("补充委托人联系电话后再签署刑事授权委托书")
        if _is_placeholder(params.get("client_relationship")):
            items.append("补充委托人与在押人员关系后再签署刑事授权委托书")
    return items


def _pending_items(params: dict, kinds) -> list:
    items = []
    if params["case_type"] == "legal_counsel":
        # 期限文字无法自动互核时明确标注，交给律师人工确认，不静默取日期或文字。
        if params.get("counsel_term_warning"):
            items.append(params["counsel_term_warning"])
    if params["case_type"] == "criminal":
        items.extend(_criminal_pending_items(params, kinds))
    elif params["case_type"] == "civil":
        if "law_firm_letter" in kinds and _is_placeholder(params.get("court")):
            items.append("补充办案机关后再出具律师事务所函正式签署版")
    parties = _resolve_parties(params)
    # 案号缺失只标注，不编造；所函常用于立案前，故只对合同与授权委托书提示。
    case_no_kinds = {
        "civil_contract", "civil_contract_org", "civil_authorization", "civil_authorization_org",
        "criminal_contract", "criminal_authorization",
    }
    if case_no_kinds.intersection(kinds) and _is_placeholder(params.get("case_no")):
        items.append("补充案件真实案号后再出具正式签署版（当前案号留空占位，不得编造）")
    # 逐人当事人缺失项逐人提示，姓名不合并。
    authorization_kinds = {"civil_authorization", "civil_authorization_org"}
    for party in parties:
        if party["party_type"] == "organization":
            if "legal_rep_certificate" in kinds:
                if not party.get("legal_rep"):
                    items.append(f"补充{party['name']}的法定代表人姓名后再签署法定代表人身份证明")
                if not party.get("legal_rep_position"):
                    items.append(f"补充{party['name']}的法定代表人职务后再签署法定代表人身份证明")
                if not party.get("credit_code"):
                    items.append(f"补充{party['name']}的统一社会信用代码（法定代表人身份证明中留空占位）")
        elif authorization_kinds.intersection(kinds) and not party.get("id_no"):
            items.append(f"补充委托人{party['name']}的身份证号码后再签署授权委托书")
    if not set(kinds).difference({"client_checklist", "client_checklist_org", "client_checklist_criminal", "legal_rep_certificate"}):
        return items
    contact_kinds = {"civil_authorization", "civil_authorization_org", "criminal_authorization", "law_firm_letter", "meeting_letter"}
    for index in (1, 2):
        name_missing = _is_placeholder(params.get(f"lawyer_{index}_name"))
        # 第二名律师是可选项：只有实际填写了律师2，才提示补其姓名/电话。
        if index == 2 and name_missing:
            continue
        if name_missing:
            items.append(f"补充律师{index}姓名后再出具正式签署版")
        if contact_kinds.intersection(kinds) and _is_placeholder(params.get(f"lawyer_{index}_phone")):
            items.append(f"补充律师{index}电话后再出具正式签署版")
    return items


def _slot_missing_payload(exc):
    """模板缺槽位时回传结构化字段；其它错误保持原有 result 结构不变。"""
    if not isinstance(exc, TemplateSlotMissingError):
        return None
    return {
        "missing_slots": list(exc.missing),
        "template": exc.template,
        "code": "RETAINER_TEMPLATE_SLOT_MISSING",
    }


def _failure_result(errors, output_dir=None, *, input_error=False, slot_missing=None):
    result = {
        "success": False,
        "version": RESULT_VERSION,
        "output_dir": str(output_dir) if output_dir else None,
        "files": {},
        "manifest": {},
        "delivery_checklist": None,
        "case_dir": None,
        "pending_items": [],
        "errors": [str(error) for error in errors],
        "error_kind": "input" if input_error else "system",
    }
    # error_kind 仍为 system（历史调用方不需要改判定），缺槽信息另挂结构化字段。
    if slot_missing:
        result.update(slot_missing)
    return result


def _generated_names():
    names = {name for profile_names in TEMPLATE_MANIFEST.values() for name in profile_names}
    names.update(LEGACY_GENERATED_NAMES)  # 清理旧版本生成的同类文件，不触碰用户自建文件
    return names


def _build_manifest(file_paths: dict, file_kinds: dict = None) -> dict:
    """把文件名字典映射成对外契约 manifest，每条含 kind/role/path。

    未知文件统一归为 ``other``，role 用文件名前缀冗余描述，避免未来新增模板时拖
    垮既有调用方。
    """
    manifest = {}
    file_kinds = file_kinds or {}
    for name, path in sorted(file_paths.items()):
        kind = file_kinds.get(name) or FILE_KINDS.get(name, "other")
        manifest[name] = {
            "kind": kind,
            "role": FILE_ROLES.get(kind, name),
            "path": str(path),
        }
    return manifest


def _normalize_intake_key(value: str) -> str:
    return re.sub(r"[\s　:：（）()]", "", str(value or ""))


def _clean_intake_value(value: str) -> str:
    text = re.sub(r"\s+", " ", str(value or "")).strip()
    return text if text not in {"", "/", "无", "待填", "待核实", "待补充"} else ""


def _selected_intake_text(value: str) -> str:
    """提取采集表中已勾选的选项；无勾选标记时保留原文本。"""
    text = str(value or "")
    matches = re.findall(r"[☑■✓✔✅]\s*([^□☐☑■✓✔✅]+)", text)
    selected = [_clean_intake_value(match.strip(" ：:;；,，、")) for match in matches]
    selected = [item for item in selected if item]
    return "、".join(selected) if selected else _clean_intake_value(text)


def _intake_truthy(value: str) -> bool:
    text = _selected_intake_text(value)
    if not text:
        return False
    return "是" in text and "否" not in text


def _read_markdown_intake(path: Path) -> dict:
    text = path.read_text(encoding="utf-8")
    pairs = {}
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        if stripped.startswith("|") and stripped.endswith("|"):
            cells = [cell.strip() for cell in stripped.strip("|").split("|")]
            if len(cells) >= 2 and not set(cells[0]) <= {"-", ":"} and cells[0] not in {"项目", "字段"}:
                pairs[_normalize_intake_key(cells[0])] = _clean_intake_value(cells[1])
            continue
        match = re.match(r"^([^:：|]{2,40})[:：]\s*(.*)$", stripped)
        if match:
            pairs[_normalize_intake_key(match.group(1))] = _clean_intake_value(match.group(2))
    return pairs


def _read_docx_intake(path: Path) -> dict:
    doc = Document(path)
    pairs = {}
    for table in doc.tables:
        for row in table.rows:
            if len(row.cells) < 2:
                continue
            key = _normalize_intake_key(row.cells[0].text)
            value = _clean_intake_value(row.cells[1].text)
            if key and key not in {"项目", "字段"}:
                pairs[key] = value
    for paragraph in doc.paragraphs:
        match = re.match(r"^([^:：|]{2,40})[:：]\s*(.*)$", paragraph.text.strip())
        if match:
            pairs[_normalize_intake_key(match.group(1))] = _clean_intake_value(match.group(2))
    return pairs


def _pick_intake(pairs: dict, *keys: str) -> str:
    normalized_keys = [_normalize_intake_key(key) for key in keys]
    for key in normalized_keys:
        if pairs.get(key):
            return pairs[key]
    return ""


def _derive_intake_fee(pairs: dict) -> tuple:
    fee_desc = _pick_intake(pairs, "律师费", "固定收费金额")
    upfront = _pick_intake(pairs, "半风险收费前期金额")
    risk_rate = _pick_intake(pairs, "半风险收费风险比例", "风险比例")
    fee_text = _selected_intake_text(_pick_intake(pairs, "收费方式"))
    fee_type = "semi_risk" if "半风险" in fee_text or detect_fee_type(fee_desc) == "semi_risk" else "fixed"
    if fee_type == "semi_risk" and not fee_desc:
        fee_desc = f"前期{upfront}加回款{risk_rate}".strip()
    if fee_type == "semi_risk" and not risk_rate:
        match = re.search(r"(\d+(?:\.\d+)?)\s*[%％]", fee_desc or "")
        if match:
            risk_rate = f"{match.group(1)}%"
    if fee_type == "semi_risk" and risk_rate and "%" not in risk_rate and "％" not in risk_rate:
        risk_rate = f"{risk_rate}%"
    return fee_desc, fee_type, upfront or None, risk_rate or None


def parse_intake_file(path) -> dict:
    """读取案件信息采集表，返回可直接转生成器参数的结构化字典。"""
    source = Path(path).expanduser().resolve()
    if not source.is_file():
        raise ValidationError(f"采集表不存在：{source}")
    if source.suffix.lower() == ".docx":
        pairs = _read_docx_intake(source)
    else:
        pairs = _read_markdown_intake(source)

    case_text = _selected_intake_text(_pick_intake(pairs, "案件类型"))
    case_type = "criminal" if "刑事" in case_text else "civil"
    fee_desc, fee_type, upfront_fee, risk_rate = _derive_intake_fee(pairs)
    stage = _selected_intake_text(_pick_intake(pairs, "代理阶段")) or (
        "侦查、审查起诉、一审" if case_type == "criminal" else "一审"
    )
    common = {
        "case_type": case_type,
        "case_folder": _intake_truthy(_pick_intake(pairs, "是否创建案件目录")),
        "fee_desc": fee_desc,
        "fee_type": fee_type,
        "upfront_fee": upfront_fee,
        "risk_rate": risk_rate,
        "stage": stage,
        "lawyer_1_name": _pick_intake(pairs, "律师1姓名", "主办律师", "负责律师或团队"),
        "lawyer_1_phone": _pick_intake(pairs, "律师1电话", "主办律师电话"),
        "lawyer_1_title": _pick_intake(pairs, "律师1职务", "主办律师职务"),
        "lawyer_2_name": _pick_intake(pairs, "律师2姓名"),
        "lawyer_2_phone": _pick_intake(pairs, "律师2电话"),
        "lawyer_2_title": _pick_intake(pairs, "律师2职务"),
    }
    if case_type == "criminal":
        client = _pick_intake(pairs, "委托人名称签约方", "委托方", "委托方名称")
        defendant = _pick_intake(pairs, "当事人姓名", "对方或当事人")
        common.update({
            "client": client,
            "plaintiff": client,
            "defendant": _pick_intake(pairs, "当事人姓名", "对方或当事人"),
            "crime": _pick_intake(pairs, "涉嫌罪名", "案由或罪名"),
            "detention": _pick_intake(pairs, "监管场所") or "______看守所",
            "client_id_no": _pick_intake(pairs, "委托人身份证号码", "委托人身份证号", "身份证号码", "身份证号") or "______",
            "client_phone": _pick_intake(pairs, "委托人联系电话", "委托人电话", "联系电话", "手机号码", "电话") or "______",
            "client_relationship": _pick_intake(
                pairs, "委托人与在押人员关系", "委托人与当事人关系", "与在押人员关系", "与当事人关系"
            ) or "______",
            "party_type": "individual",
        })
    else:
        plaintiff = _pick_intake(pairs, "委托方名称", "委托方")
        party_text = _selected_intake_text(_pick_intake(pairs, "委托方主体类型", "主体类型"))
        party_type = "organization" if any(word in party_text for word in ["组织", "公司", "单位", "企业"]) else choose_party_type(plaintiff)
        common.update({
            "plaintiff": plaintiff,
            "defendant": _pick_intake(pairs, "对方名称", "对方或当事人"),
            "cause": _pick_intake(pairs, "案由", "案由或罪名"),
            "court": _pick_intake(pairs, "管辖法院") or "______人民法院",
            "legal_rep": _pick_intake(pairs, "法定代表人姓名", "法定代表人") or "______",
            "legal_rep_position": _pick_intake(pairs, "法定代表人职务") or "______",
            "party_type": party_type,
        })
    return common


def _params_from_intake(intake: dict, output_base, options=None) -> tuple:
    case_type = (getattr(options, "case_type", None) or intake["case_type"])
    fee_type = (getattr(options, "fee_type", None) or intake["fee_type"]).replace("semi-risk", "semi_risk")
    upfront_fee = getattr(options, "upfront_fee", None) or intake.get("upfront_fee")
    risk_rate = getattr(options, "risk_rate", None) or intake.get("risk_rate")
    fee_info = parse_fee(intake["fee_desc"], fee_type, upfront_fee, risk_rate)
    params = {
        "case_type": case_type,
        "fee_desc": intake["fee_desc"],
        "fee_type": fee_type,
        "fee_info": fee_info,
        "stage": intake["stage"],
        "party_type": intake.get("party_type", "individual"),
        "output_base": output_base,
        "lawyer_1_name": (
            getattr(options, "lawyer_1_name", None)
            or getattr(options, "lawyer", None)
            or intake.get("lawyer_1_name")
            or ""
        ),
        "lawyer_1_phone": getattr(options, "lawyer_1_phone", None) or intake.get("lawyer_1_phone") or "",
        "lawyer_2_name": getattr(options, "lawyer_2_name", None) or intake.get("lawyer_2_name") or "",
        "lawyer_2_phone": getattr(options, "lawyer_2_phone", None) or intake.get("lawyer_2_phone") or "",
        "lawyer_1_title": getattr(options, "lawyer_1_title", None) or intake.get("lawyer_1_title") or "律师",
        "lawyer_2_title": getattr(options, "lawyer_2_title", None) or intake.get("lawyer_2_title") or "律师",
    }
    if case_type == "criminal":
        if fee_type == "semi_risk" or detect_fee_type(intake["fee_desc"]) == "semi_risk":
            raise ValidationError("刑事案件不能风险收费，请改用固定收费")
        params.update({
            "client": intake.get("client"),
            "plaintiff": intake.get("plaintiff") or intake.get("client"),
            "defendant": intake.get("defendant"),
            "crime": intake.get("crime"),
            "detention": intake.get("detention") or "______看守所",
            "client_id_no": getattr(options, "client_id_no", None) or intake.get("client_id_no") or "______",
            "client_phone": getattr(options, "client_phone", None) or intake.get("client_phone") or "______",
            "client_relationship": getattr(options, "client_relationship", None)
            or intake.get("client_relationship")
            or "______",
        })
    else:
        party_override = getattr(options, "party_type", None)
        params.update({
            "party_type": choose_party_type(intake.get("plaintiff"), party_override or intake.get("party_type")),
            "plaintiff": intake.get("plaintiff"),
            "defendant": intake.get("defendant"),
            "cause": intake.get("cause"),
            "court": intake.get("court") or "______人民法院",
            "legal_rep": intake.get("legal_rep") or "______",
            "legal_rep_position": intake.get("legal_rep_position") or "______",
        })
    _apply_case_facts(params, options)
    return params, bool(intake.get("case_folder"))


def validate_certificate_parties(params: dict) -> None:
    """只在本批出具证明时检查名单，避免把未分列的多位委托方写进同一份证明。"""
    if not params.get("parties"):
        names = _party_names(str(params.get("plaintiff") or ""))
        if sum(bool(name.strip()) for name in names) > 1:
            raise ValidationError("多位委托方出具法定代表人身份证明，请填写当事人明细并逐人核对主体类型")


def certificate_outputs(base_name: str, organizations: list):
    """两版共用逐组织证明的事实和批内命名，截短名称不得覆盖另一份证明。"""
    used = set()
    for party in organizations:
        name = base_name
        if len(organizations) > 1:
            stem = f"{Path(base_name).stem}（{sanitize_path_component(party['name'], 30)}）"
            name = f"{stem}.docx"
            index = 1
            while unicodedata.normalize("NFC", name).casefold() in used:
                index += 1
                name = f"{stem}（{index}）.docx"
            used.add(unicodedata.normalize("NFC", name).casefold())
        yield name, {
            "PLAINTIFF": party["name"],
            "LEGAL_REP": party["legal_rep"] or "______",
            "LEGAL_REP_POSITION": party["legal_rep_position"] or "______",
            "CREDIT_CODE": party["credit_code"] or "______",
        }


def _output_plan(profile: str, templates: list, params: dict) -> list:
    """展开输出文件计划：组织当事人不止一位时，法定代表人身份证明逐人各出一份。"""
    org_parties = [party for party in _resolve_parties(params) if party["party_type"] == "organization"]
    plan = []
    for template in templates:
        kind = _kind_for_template(profile, template.name)
        base_name = _output_name_for_template(profile, template.name)
        if kind != "legal_rep_certificate" or not org_parties:
            plan.append((template, base_name, {}, kind))
            continue
        validate_certificate_parties(params)
        for output_name, fields in certificate_outputs(base_name, org_parties):
            overrides = {"{{" + key + "}}": value for key, value in fields.items()}
            plan.append((template, output_name, overrides, kind))
    return plan


def generate_documents(params: dict, create_case: bool = False, overwrite: bool = False, *, document_kinds=None) -> dict:
    working = dict(params)
    output_dir = None
    try:
        letter_only = working.get("case_type") == "civil" and document_kinds and set(document_kinds) == {"law_firm_letter"}
        _validate_params(working, letter_only=bool(letter_only))
        profile = _profile_for(working["case_type"], working["party_type"], working["fee_type"])
        templates = ensure_templates(profile)
        if document_kinds is not None:
            available = set(TEMPLATE_KIND_MANIFEST[profile])
            if not document_kinds or not set(document_kinds).issubset(available):
                raise ValidationError(f"当前分支可生成的文书种类：{'、'.join(TEMPLATE_KIND_MANIFEST[profile])}")
            if overwrite:
                raise ValidationError("按种类生成时不能使用 --overwrite")
            templates = [template for template in templates if _kind_for_template(profile, template.name) in document_kinds]
        plan = _output_plan(profile, templates, working)
        expected_names = [item[1] for item in plan]
        replacements = _build_replacements(working)
        if working["case_type"] == "criminal":
            crime = working["crime"] if working["crime"].endswith("罪") else working["crime"] + "罪"
            directory_name = f"委托材料【刑事辩护 {working['defendant']}涉嫌{crime}】"
        elif working["case_type"] == "legal_counsel":
            directory_name = f"委托材料【{working['plaintiff']} 常年法律顾问】"
        else:
            directory_name = f"委托材料【{working['plaintiff']}vs{working['defendant']} {working['cause']}】"
        output_base = Path(working.get("output_base", os.getcwd())).expanduser().resolve()
        output_base.mkdir(parents=True, exist_ok=True)

        with tempfile.TemporaryDirectory(prefix=".retainer-generation-", dir=output_base) as temp_dir:
            staging = Path(temp_dir)
            staged_files = {}
            staged_file_kinds = {}
            staged_slot_values = {}
            for template, output_name, overrides, kind in plan:
                # v0.136 G-01：渲染前先确认模板没有被删掉必需槽位（缺槽位直接失败）。
                _assert_template_slots(template, profile, output_name)
                destination = staging / output_name
                merged_replacements = {**replacements, **overrides}
                _fill_template(
                    template, destination, merged_replacements,
                    strip_lawyer_2=not str(working.get("lawyer_2_name") or "").strip(),
                )
                staged_files[output_name] = str(destination)
                staged_file_kinds[output_name] = kind
                staged_slot_values[output_name] = merged_replacements
            errors = _verify_output(staged_files, working, expected_names, staged_slot_values)
            if errors:
                return _failure_result(errors, output_dir)
            output_dir = _reserve_output_directory(output_base, directory_name, overwrite)
            if overwrite:
                for name in _generated_names():
                    candidate = output_dir / name
                    if candidate.is_file():
                        candidate.unlink()
                # 多组织当事人逐人出具的法定代表人身份证明不会出现在清单里，单独清理。
                for candidate in output_dir.glob("03法定代表人身份证明（*.docx"):
                    if candidate.is_file():
                        candidate.unlink()
            files = {}
            file_kinds = {}
            for name, staged in staged_files.items():
                destination = output_dir / name
                shutil.move(staged, destination)
                files[name] = str(destination)
                file_kinds[name] = staged_file_kinds[name]
            pending_items = _pending_items(working, set(file_kinds.values()))

        case_dir = None
        if create_case:
            case_dir = create_case_folder(working, output_base, files, overwrite=overwrite)
        return {
            "success": True,
            "version": RESULT_VERSION,
            "output_dir": str(output_dir),
            "files": files,
            "manifest": _build_manifest(files, file_kinds),
            "delivery_checklist": None,
            "case_dir": str(case_dir) if case_dir else None,
            "pending_items": pending_items,
            "errors": [],
        }
    except (ValidationError, TemplateError, OSError, zipfile.BadZipFile) as exc:
        return _failure_result(
            [exc], output_dir,
            input_error=isinstance(exc, ValidationError),
            slot_missing=_slot_missing_payload(exc),
        )


def create_case_folder(params, output_base, files, overwrite: bool = False):
    if params["case_type"] == "criminal":
        crime = params["crime"] if params["crime"].endswith("罪") else params["crime"] + "罪"
        case_name = f"{params['defendant']}涉嫌{crime}"
        subdirectories = [
            "01委托手续", "02案件材料/会见笔录", "02案件材料/家属沟通", "02案件材料/涉案证据",
            "03侦查阶段/我方文件", "03侦查阶段/我方证据", "03侦查阶段/对方文件",
            "03侦查阶段/对方证据", "03侦查阶段/法律研究", "04审查起诉阶段/我方文件",
            "04审查起诉阶段/我方证据", "04审查起诉阶段/对方文件", "04审查起诉阶段/对方证据",
            "04审查起诉阶段/法律研究", "05一审/我方文件", "05一审/我方证据", "05一审/对方文件",
            "05一审/对方证据", "05一审/庭审准备", "05一审/法院文书", "06二审/我方文件",
            "06二审/我方证据", "06二审/对方文件", "06二审/对方证据", "06二审/庭审准备",
            "06二审/法院文书", "07申诉与再审", "08执行（财产刑/民事赔偿）",
        ]
    elif params["case_type"] == "legal_counsel":
        case_name = f"{params['plaintiff']} 常年法律顾问"
        subdirectories = ["01委托手续", "02客户资料", "03顾问服务", "04工作成果"]
    else:
        case_name = f"{params['plaintiff']}vs{params['defendant']} {params['cause']}"
        subdirectories = [
            "01委托手续", "02案件材料", "03一审/我方文件", "03一审/我方证据", "03一审/对方文件",
            "03一审/对方证据", "03一审/庭审准备", "03一审/法院文书", "04二审/我方文件",
            "04二审/我方证据", "04二审/对方文件", "04二审/对方证据", "04二审/庭审准备",
            "04二审/法院文书", "05执行/执行申请", "05执行/财产线索", "05执行/法院文书", "06法律研究",
        ]
    case_dir = _reserve_output_directory(output_base, case_name, overwrite)
    for subdirectory in subdirectories:
        (case_dir / subdirectory).mkdir(parents=True, exist_ok=True)
    if overwrite:
        for name in _generated_names():
            candidate = case_dir / "01委托手续" / name
            if candidate.is_file():
                candidate.unlink()
        for candidate in (case_dir / "01委托手续").glob("03法定代表人身份证明（*.docx"):
            if candidate.is_file():
                candidate.unlink()
    for name, source in files.items():
        shutil.copy2(source, case_dir / "01委托手续" / name)
    return case_dir


def _parse_cli(argv=None):
    parser = argparse.ArgumentParser(description="生成诉讼或刑事辩护委托材料")
    parser.add_argument("--case-folder", "-c", action="store_true", help="同时创建案件文件夹")
    parser.add_argument("--overwrite", action="store_true", help="明确覆盖同名输出目录中的生成文件")
    parser.add_argument("--case-type", choices=["civil", "criminal", "legal_counsel"], help="明确案件类型")
    parser.add_argument("--party-type", choices=["individual", "organization", "company"], help="明确民事主体类型")
    parser.add_argument("--fee-type", choices=["fixed", "semi-risk", "semi_risk"], help="明确收费类型")
    parser.add_argument("--upfront-fee", help="明确前期或固定律师费金额")
    parser.add_argument("--risk-rate", help="明确风险收费比例，可带百分号")
    parser.add_argument("--intake", help="从案件信息采集表（.md/.txt/.docx）读取参数并生成")
    parser.add_argument("--lawyer", help="兼容别名：等同于 --lawyer-1-name")
    parser.add_argument("--lawyer-1-name", help="律师1姓名；缺省时留空并提示补充")
    parser.add_argument("--lawyer-1-phone", help="律师1电话；缺省时留空并提示补充")
    parser.add_argument("--lawyer-2-name", help="律师2姓名；缺省时留空并提示补充")
    parser.add_argument("--lawyer-2-phone", help="律师2电话；缺省时留空并提示补充")
    parser.add_argument("--lawyer-1-title", help="律师1职务（律师/实习律师）；缺省时为律师")
    parser.add_argument("--lawyer-2-title", help="律师2职务（律师/实习律师）；缺省时为律师")
    parser.add_argument("--client-id-no", help="刑事授权委托书中的委托人身份证号码")
    parser.add_argument("--client-phone", help="刑事授权委托书中的委托人联系电话")
    parser.add_argument("--client-relationship", help="刑事授权委托书中的委托人与在押人员关系")
    parser.add_argument("--counsel-start-date", help="常年法律顾问服务开始日，如 2026-08-03")
    parser.add_argument("--counsel-end-date", help="常年法律顾问服务结束日，如 2027-08-02")
    parser.add_argument("--counsel-term", help="常年法律顾问服务期限文字，如 壹年")
    parser.add_argument("--case-no", help="案件真实案号，如（2026）粤0305民初1234号；缺省时文书留空占位，不编造")
    for index in range(1, PARTY_LIMIT + 1):
        parser.add_argument(f"--party-{index}-name", help=f"委托方当事人{index}姓名或名称（逐人结构化）")
        parser.add_argument(f"--party-{index}-type", help=f"委托方当事人{index}主体类型：individual 或 organization")
        parser.add_argument(f"--party-{index}-id-no", help=f"委托方当事人{index}身份证号码（自然人）")
        parser.add_argument(f"--party-{index}-credit-code", help=f"委托方当事人{index}统一社会信用代码（组织）")
        parser.add_argument(f"--party-{index}-legal-rep", help=f"委托方当事人{index}法定代表人（组织）")
        parser.add_argument(f"--party-{index}-legal-rep-position", help=f"委托方当事人{index}法定代表人职务（组织）")
        parser.add_argument(f"--party-{index}-relationship", help=f"委托方当事人{index}与委托人关系")
    parser.add_argument("--document-kind", action="append", help="只生成指定 manifest 种类，可重复传入；省略则生成整套")
    parser.add_argument("--result-file", help="把 JSON 结果写入此路径（自动创建父目录）；与 --quiet 配合便于 agent 解析")
    parser.add_argument("--quiet", action="store_true", help="抑制人类可读横幅与成功路径输出；errors 仍写入 stderr")
    parser.add_argument("values", nargs="*", help="兼容原有五至八个位置参数")
    return parser.parse_args(argv)


def _collect_party_facts(options) -> list:
    """从 CLI 读取逐人结构化当事人；编号必须从 1 连续，跳号直接报错，避免漏人。"""
    raw = {}
    for index in range(1, PARTY_LIMIT + 1):
        fields = {}
        for suffix in PARTY_FIELD_SUFFIXES:
            value = str(getattr(options, f"party_{index}_{suffix}", None) or "").strip()
            if value:
                fields[suffix] = value
        if fields:
            raw[index] = fields
    if not raw:
        return []
    indexes = sorted(raw)
    if indexes != list(range(1, len(indexes) + 1)):
        raise ValidationError("当事人编号必须从 1 开始连续填写，不能跳号，避免漏人或错位")
    return [{
        "name": fields.get("name", ""),
        "party_type": fields.get("type", ""),
        "id_no": fields.get("id_no", ""),
        "credit_code": fields.get("credit_code", ""),
        "legal_rep": fields.get("legal_rep", ""),
        "legal_rep_position": fields.get("legal_rep_position", ""),
        "relationship": fields.get("relationship", ""),
    } for index, fields in ((index, raw[index]) for index in indexes)]


def _apply_case_facts(params: dict, options) -> dict:
    """把案号与逐人当事人事实挂到参数上；缺省保持空值，由生成阶段统一留空占位。"""
    params["case_no"] = str(getattr(options, "case_no", None) or "").strip()
    parties = _collect_party_facts(options)
    if parties:
        params["parties"] = parties
    return params


def _emit_result(result: dict, options) -> None:
    """统一负责 JSON 落盘 + 失败回写，不依赖 stdout banner。"""
    payload = json.dumps(result, ensure_ascii=False, indent=2)
    if options.result_file:
        target = Path(options.result_file).expanduser()
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(payload, encoding="utf-8")
    print("---RESULT_JSON---")
    print(payload)


def _collect_interactive(options):
    print("案件类型：\n  1) 民事 / 商事诉讼\n  2) 刑事辩护\n  3) 常年法律顾问")
    choice = input("选择（1、2 或 3，回车默认民事）：").strip()
    selected = {"2": "criminal", "3": "legal_counsel"}.get(choice, "civil")
    case_type = choose_case_type("", options.case_type or selected)
    if case_type == "criminal":
        client = input("委托人名称（签字方）：").strip()
        defendant = input("当事人姓名（不得默认等同于委托人）：").strip()
        crime = input("涉嫌罪名：").strip()
        fee_desc = input("律师费：").strip()
        stage = input("代理阶段（回车=侦查、审查起诉、一审、二审）：").strip() or "、".join(CRIMINAL_STAGES[:4])
        detention = input("监管场所（回车跳过）：").strip() or "______看守所"
        options.client_id_no = input("委托人身份证号码（回车跳过）：").strip() or getattr(options, "client_id_no", None)
        options.client_phone = input("委托人联系电话（回车跳过）：").strip() or getattr(options, "client_phone", None)
        options.client_relationship = input("委托人与在押人员关系（回车跳过）：").strip() or getattr(
            options, "client_relationship", None
        )
        values = [client, defendant, crime, fee_desc, stage, detention]
    elif case_type == "legal_counsel":
        client = input("甲方名称：").strip()
        fee_desc = input("年度顾问费：").strip()
        options.counsel_start_date = input("顾问服务开始日（YYYY-MM-DD）：").strip()
        options.counsel_end_date = input("顾问服务结束日（YYYY-MM-DD）：").strip()
        options.counsel_term = input("顾问期限文字（如 壹年）：").strip()
        values = [client, fee_desc]
    else:
        plaintiff = input("甲方名称：").strip()
        defendant = input("对方名称：").strip()
        cause = input("案由：").strip()
        fee_desc = input("律师费：").strip()
        stage = input("代理阶段：").strip()
        court = input("管辖法院（回车跳过）：").strip() or "______人民法院"
        legal_rep = input("法定代表人（回车跳过）：").strip() or "______"
        position = input("法定代表人职务（回车跳过）：").strip() or "______"
        values = [plaintiff, defendant, cause, fee_desc, stage, court, legal_rep, position]
    options.lawyer_1_name = input("律师1姓名（回车跳过）：").strip() or getattr(options, "lawyer_1_name", None)
    if case_type != "legal_counsel":
        options.lawyer_1_phone = input("律师1电话（回车跳过）：").strip() or getattr(options, "lawyer_1_phone", None)
    options.lawyer_2_name = input("律师2姓名（回车跳过）：").strip() or getattr(options, "lawyer_2_name", None)
    if case_type != "legal_counsel":
        options.lawyer_2_phone = input("律师2电话（回车跳过）：").strip() or getattr(options, "lawyer_2_phone", None)
    return case_type, values


def _run_prepared_generation(params: dict, create_case: bool, options) -> dict:
    if not options.quiet:
        case_type = params["case_type"]
        party_type = params["party_type"]
        fee_type = params["fee_type"]
        fee_info = params["fee_info"]
        print("=" * 60)
        print(f"  诉讼委托材料生成器 — {LAW_FIRM}")
        print("=" * 60)
        if case_type == "legal_counsel":
            print("案件类型：常年法律顾问")
            print(f"甲方：{params['plaintiff']}")
            print(f"顾问期限：{params['counsel_start_date']}至{params['counsel_end_date']}（{params['counsel_term']}）")
            print(f"年度顾问费：{fee_info['upfront']}")
        else:
            print(f"案件类型：{'刑事辩护' if case_type == 'criminal' else '民商事诉讼'}")
            print(f"主体类型：{'组织' if party_type == 'organization' else '个人'}")
            print(f"收费方式：{'半风险' if fee_type == 'semi_risk' else '固定'}")
            if fee_info:
                print(f"前期金额：{fee_info['upfront']}")
        if case_type != "legal_counsel" and fee_info and fee_type == "semi_risk":
            print(f"风险比例：{fee_info['risk_rate']}")

    result = generate_documents(
        params, create_case=create_case, overwrite=options.overwrite,
        document_kinds=getattr(options, "document_kind", None),
    )
    if not options.quiet:
        if result["success"]:
            print(f"输出目录：{result['output_dir']}")
            for name in sorted(result["files"]):
                print(f"  ✓ {name}")
            print(f"共 {len(result['files'])} 份DOCX，均已通过结构和内容校验。")
            if result.get("pending_items"):
                print("签署前待补充事项：")
                for item in result["pending_items"]:
                    print(f"  - {item}")
        else:
            print("生成失败：")
            for error in result["errors"]:
                print(f"  - {error}")
    _emit_result(result, options)
    return result


def _run_with_options(options) -> dict:
    """CLI 主路径：负责参数分发、人类可读打印、JSON 落盘。"""
    if options.intake:
        if options.case_type == "legal_counsel":
            raise ValidationError("常年法律顾问请使用明确参数填写甲方、期限和年度顾问费")
        intake = parse_intake_file(options.intake)
        params, intake_case_folder = _params_from_intake(intake, os.getcwd(), options)
        return _run_prepared_generation(params, options.case_folder or intake_case_folder, options)

    values = options.values
    if not values:
        case_type, values = _collect_interactive(options)
    else:
        case_type = choose_case_type(" ".join(values), options.case_type)

    if case_type == "legal_counsel":
        if len(values) != 2:
            raise ValidationError("常年法律顾问模式需要两个位置参数：甲方名称、年度顾问费")
        if not (options.counsel_start_date and options.counsel_end_date and options.counsel_term):
            raise ValidationError("常年法律顾问模式必须填写 --counsel-start-date、--counsel-end-date 和 --counsel-term")
        plaintiff, fee_desc = values
        if options.fee_type not in (None, "fixed") or options.risk_rate:
            raise ValidationError("常年法律顾问合同仅支持固定年度顾问费")
        fee_info = parse_fee(fee_desc, "fixed", options.upfront_fee)
        params = {
            "case_type": "legal_counsel",
            "plaintiff": plaintiff,
            "fee_desc": fee_desc,
            "fee_type": "fixed",
            "fee_info": fee_info,
            "party_type": "organization",
            "counsel_start_date": options.counsel_start_date,
            "counsel_end_date": options.counsel_end_date,
            "counsel_term": options.counsel_term,
            "output_base": os.getcwd(),
            "lawyer_1_name": (options.lawyer_1_name or options.lawyer or "").strip(),
            "lawyer_1_phone": "",
            "lawyer_1_title": (getattr(options, "lawyer_1_title", None) or "律师").strip(),
            "lawyer_2_name": (options.lawyer_2_name or "").strip(),
            "lawyer_2_phone": "",
            "lawyer_2_title": (getattr(options, "lawyer_2_title", None) or "律师").strip(),
        }
        return _run_prepared_generation(_apply_case_facts(params, options), options.case_folder, options)

    if len(values) < 5:
        raise ValidationError("非交互调用至少需要五个位置参数")

    fee_desc = values[3]
    stage = values[4]
    if case_type == "criminal":
        if len(values) > 6:
            raise ValidationError("刑事模式最多接受六个位置参数")
        requested_fee_type = (options.fee_type or "fixed").replace("semi-risk", "semi_risk")
        if requested_fee_type == "semi_risk" or options.risk_rate or detect_fee_type(fee_desc) == "semi_risk":
            raise ValidationError("刑事案件不能风险收费，请改用固定收费")
        client, defendant, crime = values[:3]
        detention = values[5] if len(values) == 6 else "______看守所"
        party_type = "individual"
        fee_type = "fixed"
    else:
        if len(values) > 8:
            raise ValidationError("民事模式最多接受八个位置参数")
        plaintiff, defendant, cause = values[:3]
        court = values[5] if len(values) >= 6 else "______人民法院"
        legal_rep = values[6] if len(values) >= 7 else "______"
        position = values[7] if len(values) >= 8 else "______"
        party_type = choose_party_type(plaintiff, options.party_type)
        fee_type = (options.fee_type or detect_fee_type(fee_desc)).replace("semi-risk", "semi_risk")

    letter_only = case_type == "civil" and set(options.document_kind or ()) == {"law_firm_letter"}
    fee_info = {} if letter_only and not any((fee_desc, options.upfront_fee, options.risk_rate)) else parse_fee(
        fee_desc, fee_type, options.upfront_fee, options.risk_rate
    )
    params = {
        "case_type": case_type,
        "fee_desc": fee_desc,
        "fee_type": fee_type,
        "fee_info": fee_info,
        "stage": stage,
        "party_type": party_type,
        "output_base": os.getcwd(),
        "lawyer_1_name": (options.lawyer_1_name or options.lawyer or "").strip(),
        "lawyer_1_phone": (options.lawyer_1_phone or "").strip(),
        "lawyer_1_title": (getattr(options, "lawyer_1_title", None) or "律师").strip(),
        "lawyer_2_name": (options.lawyer_2_name or "").strip(),
        "lawyer_2_phone": (options.lawyer_2_phone or "").strip(),
        "lawyer_2_title": (getattr(options, "lawyer_2_title", None) or "律师").strip(),
    }
    if case_type == "criminal":
        params.update({"client": client, "plaintiff": client, "defendant": defendant, "crime": crime, "detention": detention})
        params.update({
            "client_id_no": options.client_id_no or "______",
            "client_phone": options.client_phone or "______",
            "client_relationship": options.client_relationship or "______",
        })
    else:
        params.update({
            "plaintiff": plaintiff, "defendant": defendant, "cause": cause, "court": court,
            "legal_rep": legal_rep, "legal_rep_position": position,
        })
    return _run_prepared_generation(_apply_case_facts(params, options), options.case_folder, options)


def main(argv=None):
    values = list(sys.argv[1:] if argv is None else argv)
    option_values = values[:values.index("--")] if "--" in values else values
    if "--execution" in option_values:
        from execution_application import main as execution_main
        values.remove("--execution")
        return execution_main(values)
    options = _parse_cli(argv)
    try:
        return _run_with_options(options)
    except (ValidationError, TemplateError, OSError, zipfile.BadZipFile) as exc:
        print(f"生成失败：{exc}", file=sys.stderr)
        result = _failure_result(
            [exc],
            input_error=isinstance(exc, ValidationError),
            slot_missing=_slot_missing_payload(exc),
        )
        _emit_result(result, options)
        return result


if __name__ == "__main__":
    result = main()
    raise SystemExit(0 if result.get("success") else 1)
