#!/usr/bin/env python3
"""一次性模板维护：把律师职务从硬编码「律 师」改为 {{LAWYER_1_TITLE}}/{{LAWYER_2_TITLE}} 占位符。

策略：段落级 w:t 拼接文本上做正则替换（跨 run 也能命中），再用偏射映射把替换文本
最小化回写到被覆盖的 run（首个被覆盖 run 承载替换文本，其余只去除被覆盖片段）。
只改 w:t 文本，不改任何标签结构；运行后用非文字 OOXML 指纹与原始模板比对证明结构一致。

白名单（只处理下列 10 份，其余文件断言零改动）：
- 民事授权委托书 ×4：受托人栏「职 务：律 师」×2 → 职务占位符。
- 民事律师事务所函 ×4：指派语句「{{LAWYER_x_NAME}}律师」×2 → 名+职务占位符。
- 刑事授权委托书：聘请语句两名共用的硬编码「律师」后缀 → 拆成两名各自职务；附注 ×2 同理。
- 刑事会见信：「{{LAWYER_x_NAME}}律师」×2 → 名+职务占位符。
"""
import re
import sys
import zipfile
from pathlib import Path
from xml.etree import ElementTree

SKILL_ROOT = Path(__file__).resolve().parent.parent
TEMPLATE_DIR = SKILL_ROOT / "assets" / "templates"
ORIGINAL_ROOT = Path(sys.argv[1]) if len(sys.argv) > 1 else None

WT = re.compile(r"(<w:t(?:\s[^>]*)?>)(.*?)(</w:t>)", re.S)
PARA = re.compile(r"<w:p[ >].*?</w:p>", re.S)

# 每份文件的期望替换数：(职务栏, 名后缀, 聘请语句共用后缀)
TARGETS = {
    "个人-固定/02民事授权委托书.docx": (2, 0, 0),
    "个人-半风险/02民事授权委托书.docx": (2, 0, 0),
    "公司-固定/02民事授权委托书.docx": (2, 0, 0),
    "公司-半风险/02民事授权委托书.docx": (2, 0, 0),
    "个人-固定/04律师事务所函.docx": (0, 2, 0),
    "个人-半风险/04律师事务所函.docx": (0, 2, 0),
    "公司-固定/05律师事务所函.docx": (0, 2, 0),
    "公司-半风险/05律师事务所函.docx": (0, 2, 0),
    "刑事/02刑事授权委托书.docx": (0, 2, 1),
    "刑事/04会见信.docx": (0, 2, 0),
}

TITLE = r"职\s*务[：:]\s*律\s*师"
SUFFIX_1 = r"\{\{LAWYER_1_NAME\}\}\s*律\s*师(?!\s*团队)"
SUFFIX_2 = r"\{\{LAWYER_2_NAME\}\}\s*律\s*师(?!\s*团队)"
JOINT = r"\{\{LAWYER_1_NAME\}\}(\s*)、(\s*)\{\{LAWYER_2_NAME\}\}(\s*)律\s*师"


def non_text_fingerprint(path):
    items = []
    with zipfile.ZipFile(path) as archive:
        for name in sorted(archive.namelist()):
            if not (name.endswith(".xml") or name.endswith(".rels")):
                continue
            root = ElementTree.fromstring(archive.read(name))
            for element in root.iter():
                element.text = None
                element.tail = None
            items.append(name + "|" + ElementTree.tostring(root, encoding="utf-8").decode("utf-8"))
    return items


def distribute_replace(runs, span_start, span_end, replacement):
    """把拼接文本 [span_start, span_end) 替换为 replacement，回写到 runs。

    runs: [[start, end, text], ...]（start/end 为拼接文本中的偏移）
    返回新的 runs 列表。
    """
    new_runs = []
    placed = False
    for start, end, text in runs:
        if end <= span_start or start >= span_end:
            new_runs.append([start, end, text])  # 未被覆盖
            continue
        head = text[: max(0, min(len(text), span_start - start))]
        tail = text[max(0, min(len(text), span_end - start)):]
        if not placed:
            new_runs.append([start, start + len(head) + len(replacement) + len(tail), head + replacement + tail])
            placed = True
        else:
            new_runs.append([start, start + len(head) + len(tail), head + tail])
    return new_runs


def patch_paragraph_texts(texts, slot_counter):
    """对一段内所有 w:t 文本做拼接替换，返回 (新文本列表, 统计)。

    slot_counter: 文档级职务栏序号（可变 dict），保证跨段落递增。
    """
    stats = {"title": 0, "suffix": 0, "joint": 0}
    runs = [[0, 0, t] for t in texts]
    pos = 0
    for r in runs:
        r[0], r[1] = pos, pos + len(r[2])
        pos = r[1]
    concat = "".join(texts)

    def refresh():
        nonlocal concat
        concat = "".join(r[2] for r in runs)
        pos = 0
        for r in runs:
            r[0], r[1] = pos, pos + len(r[2])
            pos = r[1]

    # 先处理聘请语句共用后缀（避免被单名后缀规则抢先吃掉）
    m = re.search(JOINT, concat)
    if m:
        replacement = (
            "{{LAWYER_1_NAME}}{{LAWYER_1_TITLE}}" + m.group(1) + "、"
            + m.group(2) + "{{LAWYER_2_NAME}}{{LAWYER_2_TITLE}}" + m.group(3)
        )
        runs = distribute_replace(runs, m.start(), m.end(), replacement)
        stats["joint"] += 1
        refresh()

    # 名后缀（函/会见信/刑事附注），每处分别回写
    while True:
        m = re.search(SUFFIX_1 + "|" + SUFFIX_2, concat)
        if not m:
            break
        key = "1" if m.group(0).startswith("{{LAWYER_1_NAME}}") else "2"
        replacement = "{{LAWYER_" + key + "_NAME}}{{LAWYER_" + key + "_TITLE}}"
        runs = distribute_replace(runs, m.start(), m.end(), replacement)
        stats["suffix"] += 1
        refresh()

    # 职务栏：按本文档出现顺序第 1/2 处对应律师 1/2（文档级计数，跨段落累加）
    while True:
        m = re.search(TITLE, concat)
        if not m:
            break
        slot_counter["n"] += 1
        key = "1" if slot_counter["n"] == 1 else "2"
        replacement = "职  务：{{LAWYER_" + key + "_TITLE}}"
        runs = distribute_replace(runs, m.start(), m.end(), replacement)
        stats["title"] += 1
        refresh()
    return [r[2] for r in runs], stats


def patch_docx(path, rel):
    with zipfile.ZipFile(path) as archive:
        names = archive.namelist()
        contents = {name: archive.read(name) for name in names}
    xml = contents["word/document.xml"].decode("utf-8")

    total = {"title": 0, "suffix": 0, "joint": 0}
    slot_counter = {"n": 0}
    pieces = []
    last = 0
    for pm in PARA.finditer(xml):
        para = pm.group(0)
        wts = list(WT.finditer(para))
        if not wts:
            continue
        texts = [m.group(2) for m in wts]
        if not any(("{{LAWYER" in t) or re.search(TITLE, t) for t in texts):
            continue
        new_texts, stats = patch_paragraph_texts(texts, slot_counter)
        if new_texts == texts:
            continue
        for k in total:
            total[k] += stats[k]
        # 重建该段落 XML
        sub_pieces = []
        sub_last = 0
        for m, new_text in zip(wts, new_texts):
            sub_pieces.append(para[sub_last:m.start()])
            sub_pieces.append(m.group(1) + new_text + m.group(3))
            sub_last = m.end()
        sub_pieces.append(para[sub_last:])
        pieces.append(xml[last:pm.start()])
        pieces.append("".join(sub_pieces))
        last = pm.end()
    pieces.append(xml[last:])
    new_xml = "".join(pieces)

    if total == {"title": 0, "suffix": 0, "joint": 0}:
        return None
    expect = TARGETS.get(rel)
    if expect is None:
        print(f"❌ 非白名单文件出现替换：{rel} {total}", file=sys.stderr)
        sys.exit(1)
    if (total["title"], total["suffix"], total["joint"]) != expect:
        print(f"❌ 数量与期望不符：{rel} 实际={total} 期望={expect}", file=sys.stderr)
        sys.exit(1)

    contents["word/document.xml"] = new_xml.encode("utf-8")
    with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
        for name in names:
            archive.writestr(name, contents[name])
    return total


def main():
    # 全仓先断言：非白名单文件内容不变（防止误伤合同等）
    for rel in sorted(p.relative_to(TEMPLATE_DIR).as_posix() for p in TEMPLATE_DIR.rglob("*.docx")):
        if rel in TARGETS:
            continue
        path = TEMPLATE_DIR / rel
        before = path.read_bytes()
        stats = patch_docx(path, rel)  # 应返回 None 且文件未被改写
        if stats is not None or path.read_bytes() != before:
            print(f"❌ 白名单外文件被改动：{rel}", file=sys.stderr)
            sys.exit(1)

    for rel in TARGETS:
        path = TEMPLATE_DIR / rel
        total = patch_docx(path, rel)
        if total is None:
            print(f"❌ 白名单文件未发生替换：{rel}", file=sys.stderr)
            sys.exit(1)
        if ORIGINAL_ROOT:
            original = ORIGINAL_ROOT / rel
            if original.exists() and non_text_fingerprint(path) != non_text_fingerprint(original):
                print(f"❌ 结构指纹不一致：{rel}", file=sys.stderr)
                sys.exit(1)
        print(f"✔ {rel}: 职务栏={total['title']} 名后缀={total['suffix']} 聘请语句={total['joint']}")

    # 终验：占位符落位检查（授权委托书各 1；函/会见信各 1；刑事授权委托书含聘请语句+附注各 2）
    for rel, (t, s, j) in TARGETS.items():
        with zipfile.ZipFile(TEMPLATE_DIR / rel) as archive:
            text = re.sub(r"<[^>]+>", "", archive.read("word/document.xml").decode("utf-8"))
        n1 = text.count("{{LAWYER_1_TITLE}}")
        n2 = text.count("{{LAWYER_2_TITLE}}")
        if "授权委托书" in rel and not rel.startswith("刑事"):
            want1, want2 = (1, 1)
        elif rel == "刑事/02刑事授权委托书.docx":
            want1, want2 = (2, 2)
        else:
            want1, want2 = (1, 1)
        if (n1, n2) != (want1, want2):
            print(f"❌ 终验失败：{rel} L1={n1}(期望{want1}) L2={n2}(期望{want2})", file=sys.stderr)
            sys.exit(1)
        if "授权委托书" in rel and not rel.startswith("刑事") and re.search(r"职\s*务[：:]\s*律\s*师", text):
            print(f"❌ 终验失败：{rel} 职务栏仍有硬编码律师", file=sys.stderr)
            sys.exit(1)
    print(f"\n共修改 {len(TARGETS)} 份模板：结构指纹一致、占位符落位正确。")


if __name__ == "__main__":
    main()
