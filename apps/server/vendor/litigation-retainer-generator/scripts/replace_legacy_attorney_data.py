#!/usr/bin/env python3
"""将模板中的固定律师信息替换为生成器变量，且不改写 DOCX 样式结构。"""

from pathlib import Path
import re
import shutil
import tempfile
import zipfile


ROOT = Path(__file__).resolve().parents[1]
TEMPLATE_ROOT = ROOT / "assets" / "templates"

# 顺序必须由长到短，避免先替换姓名后破坏完整文本。
REPLACEMENTS = (
    (
        "广东省深圳市福田区航天大厦A座2106连越律所",
        "广东省深圳市福田区莲花街道福中三路1006号诺德中心三楼连越律所",
    ),
    (
        "深圳市福田区深南大道4019号航天大厦A座2106室",
        "广东省深圳市福田区莲花街道福中三路1006号诺德中心三楼连越律所",
    ),
    (
        "深圳市福田区深南大道 4019 号航天大厦 A 座 2106 连越律所",
        "广东省深圳市福田区莲花街道福中三路1006号诺德中心三楼连越律所",
    ),
    ("电子材料发至居律师微信", "电子材料请发送至承办律师微信"),
    ("居君收", "{{LAWYER_1_NAME}}收"),
    ("居  君", "{{LAWYER_1_NAME}}"),
    ("居君", "{{LAWYER_1_NAME}}"),
    ("张文刚", "{{LAWYER_2_NAME}}"),
    ("1866-5977-240", "{{LAWYER_1_PHONE}}"),
    ("186-6597-7240", "{{LAWYER_1_PHONE}}"),
    ("18665977240", "{{LAWYER_1_PHONE}}"),
    ("159-8940-6216", "{{LAWYER_2_PHONE}}"),
    ("15989406216", "{{LAWYER_2_PHONE}}"),
)


LAW_FIRM = "广东连越（深圳）律师事务所"


def _add_tab_stop(paragraph: str, position: int) -> str:
    if "<w:pPr>" not in paragraph or "<w:tabs>" in paragraph:
        return paragraph
    tabs = f'<w:tabs><w:tab w:val="left" w:pos="{position}"/></w:tabs>'
    return paragraph.replace("</w:pPr>", tabs + "</w:pPr>", 1)


def _rewrite_paragraphs(xml: str, predicate, transform) -> str:
    def replace(match):
        paragraph = match.group(0)
        text = re.sub(r"<[^>]+>", "", paragraph)
        return transform(paragraph) if predicate(text) else paragraph

    return re.sub(r"<w:p(?:\s[^>]*)?>.*?</w:p>", replace, xml, flags=re.DOTALL)


def _format_civil_signature_paragraph(paragraph: str) -> str:
    paragraph, replacements = re.subn(
        r'<w:t xml:space="preserve"> {5,}</w:t>', "<w:tab/>", paragraph, count=1
    )
    return _add_tab_stop(paragraph, 4380) if replacements else paragraph


def _format_authorization_unit_paragraph(paragraph: str) -> str:
    paragraph, replacements = re.subn(
        r'<w:t xml:space="preserve"> {2,}(工作单位：)',
        r"<w:tab/><w:t>\1",
        paragraph,
        count=1,
    )
    if not replacements:
        paragraph, replacements = re.subn(
            r'<w:t xml:space="preserve"> {2,}</w:t>(</w:r><w:r>.*?<w:t[^>]*>) +工作单位：',
            r"<w:tab/>\1工作单位：",
            paragraph,
            count=1,
        )
    return _add_tab_stop(paragraph, 3840) if replacements else paragraph


def _format_letter_date_paragraph(paragraph: str) -> str:
    first_text = True

    def replace(match):
        nonlocal first_text
        start, end = match.group(1), match.group(3)
        if first_text:
            first_text = False
            return start + "{{LETTER_DATE}}" + end
        return start + end

    return re.sub(r"(<w:t(?:\s[^>]*)?>)(.*?)(</w:t>)", replace, paragraph)


def _rewrite_layout(path: Path, name: str, data: bytes) -> bytes:
    if name != "word/document.xml":
        return data
    text = data.decode("utf-8")
    if path.name.endswith("律师事务所函.docx"):
        text = _rewrite_paragraphs(
            text,
            lambda paragraph: bool(re.fullmatch(r"\s*\d{4}年\s*月\s*日\s*", paragraph)),
            _format_letter_date_paragraph,
        )
    elif path.name == "01民事委托代理合同.docx":
        text = _rewrite_paragraphs(
            text,
            lambda paragraph: "甲  方：" in paragraph and "乙  方：" in paragraph and LAW_FIRM in paragraph,
            _format_civil_signature_paragraph,
        )
    elif path.name == "02民事授权委托书.docx":
        text = _rewrite_paragraphs(
            text,
            lambda paragraph: "受委托人" in paragraph and "工作单位：" in paragraph and LAW_FIRM in paragraph,
            _format_authorization_unit_paragraph,
        )
    return text.encode("utf-8")


def replace_docx(path: Path) -> None:
    """原样复制 ZIP 条目，只替换 XML 内的固定文字。"""
    with zipfile.ZipFile(path, "r") as source:
        contents = {name: source.read(name) for name in source.namelist()}
    for name, data in contents.items():
        if not name.endswith((".xml", ".rels")):
            continue
        for old, new in REPLACEMENTS:
            data = data.replace(old.encode("utf-8"), new.encode("utf-8"))
        data = _rewrite_layout(path, name, data)
        contents[name] = data
    with tempfile.NamedTemporaryFile(dir=path.parent, suffix=".docx", delete=False) as temporary:
        temporary_path = Path(temporary.name)
    try:
        with zipfile.ZipFile(temporary_path, "w", zipfile.ZIP_DEFLATED) as target:
            for name, data in contents.items():
                target.writestr(name, data)
        shutil.move(temporary_path, path)
    finally:
        temporary_path.unlink(missing_ok=True)


def main() -> None:
    for path in sorted(TEMPLATE_ROOT.rglob("*.docx")):
        if "常年法律顾问" in path.parts:
            continue
        replace_docx(path)


if __name__ == "__main__":
    main()
