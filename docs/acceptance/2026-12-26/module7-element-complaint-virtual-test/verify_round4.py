"""只读核验工作台下载的默认第四轮虚拟样张。实际换页、字形及裁切仍需 WPS 目视验收。"""
import argparse
import hashlib
import re
from datetime import date
from decimal import Decimal, ROUND_HALF_UP
from io import BytesIO
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
LENDERS = ("沈甲", "阿依古丽·星河·云杉·海棠·示例乙")
BORROWERS = ("顾丙", "魏丁")
WARNING = "虚拟测试禁止提交"


def check(ok, message):
    if not ok:
        raise ValueError(message)


def text(node):
    raw = "".join(t.text or "" for t in node.iter(W + "t"))
    return re.sub(r"[\s，,。；;：:（）()]", "", raw)


def contains(label, value, *expected):
    for item in expected:
        check(item in value, f"{label}缺少 {item}")


def amounts(label, value, *expected):
    actual = [Decimal(x) for x in re.findall(r"(?<![\d.])(-?\d+(?:\.\d+)?)元", value)]
    check(actual == list(expected), f"{label}金额或顺序错误，应为 {expected} 元")


def rows(table):
    return [row.findall(W + "tc") for row in table.findall(W + "tr")]


def schedule(table, periods, rate):
    data = [[text(cell) for cell in row] for row in rows(table)]
    check(len(data) == len(periods) + 2, "附表行数错误")
    check(data[0] == ["序号", "起始日", "截止日", "天数", "基数元", "年化率", "金额元"], "附表列名错误")
    total = Decimal(0)
    for i, (start, end, base) in enumerate(periods, 1):
        days = (date.fromisoformat(end) - date.fromisoformat(start)).days + 1
        interest = (Decimal(rate) * base * days / 36500).quantize(Decimal("0.01"), ROUND_HALF_UP)
        expected = [str(i), start, end, str(days), f"{base}.00", rate + "%", str(interest)]
        check(data[i] == expected, f"{start} 分段不符，应为 {expected}")
        total += interest
    check(data[-1] == ["合计元", str(total)], f"{rate}% 附表合计错误")
    return total


def verify(body):
    tables = body.findall(W + "tbl")
    check(len(tables) == len(list(body.iter(W + "tbl"))) == 3, "需连续主表一张、文后附表两张")
    main, term_table, overdue_table = tables
    for run in body.iter(W + "r"):
        if text(run):
            font = run.find(f"{W}rPr/{W}rFonts")
            check(font is not None and all(font.get(W + k) == "宋体" for k in ("eastAsia", "ascii", "hAnsi", "cs")),
                  "存在未显式指定宋体的文字")
    blocks = list(body)
    pos = [blocks.index(t) for t in tables]
    contains("标题", "".join(map(text, blocks[:pos[0]])), "民事起诉状", "民间借贷纠纷", WARNING)
    for i, title in enumerate(("附表一借期利息", "附表二逾期利息")):
        between = blocks[pos[i] + 1:pos[i + 1]]
        contains(title, "".join(map(text, between)), title, WARNING, "365", "含首尾日", "四舍五入至分")
        if i == 0:
            check(len(between) >= 3 and [text(p) for p in between[:2]] == ["具状人签字、盖章", "日期"], "落款或日期位置不符")
            page = between[2].find(f"{W}pPr/{W}pageBreakBefore")
            check(text(between[2]).startswith(title) and page is not None and
                  page.get(W + "val", "1") in {"1", "on", "true"}, "附表未设另起一页")
    term = schedule(term_table, [
        ("2026-01-01", "2026-01-31", 120000),
        ("2026-02-01", "2026-02-28", 200000),
        ("2026-03-01", "2026-03-31", 150000),
    ], "3.65")
    overdue = schedule(overdue_table, [
        ("2026-04-01", "2026-04-10", 150000),
        ("2026-04-11", "2026-04-20", 140000),
    ], "7.30")
    principal = 120000 + 80000 - 50000 - 10000
    fee = 5000
    total = principal + term + overdue + fee

    data = rows(main)
    check(len(data) == 49 and sum(map(len, data)) == 90, "主表应有 49 行、90 格")
    check(not re.search("林甲|陈乙|赵丙|周丁|无息", text(main)), "混入旧样例")
    fields = [(text(row[0]), text(row[1])) for row in data if len(row) == 2]

    def field(label):
        matches = [value for key, value in fields if label in key]
        check(len(matches) == 1, f"{label} 栏缺失或重复")
        return matches[0]

    def summary(title, hint):
        indexes = [i for i, row in enumerate(data) if text(row[0]) == title]
        check(len(indexes) == 1, title + "标题缺失或重复")
        row = data[indexes[0] + 1]
        span = row[0].find(f"{W}tcPr/{W}gridSpan")
        check(len(row) == 1 and span is not None and span.get(W + "val") == "2", title + "未通栏")
        lines = [text(p) for p in row[0].findall(W + "p") if text(p)]
        check(lines and lines[0] == "可完整表述" + hint + "为方便、准确梳理要点相关内容请在下方要素式表格中填写", title + "提示不完整")
        return lines[1:]

    parties = [v for k, v in fields if k in ("原告自然人", "被告自然人")]
    check([k for k, v in fields if k in ("原告自然人", "被告自然人")] ==
          ["原告自然人"] * 2 + ["被告自然人"] * 3, "自然人行数或身份错误")
    for person, name in zip(parties, (*LENDERS, "顾丙共同借款人", "魏丁共同借款人", "方戊连带责任保证人")):
        check(person.startswith("姓名" + name + "性别"), name + "身份错位")
        contains(name, person, "联系电话住所地")
    contains("第二原告", parties[1],
             "A市B区示例街道虚拟社区云杉大道东段一百二十八号海棠花园北区三期第十二栋第二单元一千零一室",
             "A市B区星河街道示例新区星河大道南段一百八十六号云杉花园东区第二期第六栋第三单元二千零二室")
    check(field("委托诉讼代理人") == "有□姓名单位职务联系电话代理权限一般授权□特别授权□无☑", "代理栏不符")

    claims = summary("诉讼请求", "诉讼请求")
    check(len(claims) == 7, "诉请需六项及暂计合计")
    for i, line in enumerate(claims[:6], 1):
        check(line.startswith(f"{i}、判令"), f"第{i}项诉请编号或正文有误")
    cutoff = "2026年4月20日"
    contains("本金诉请", claims[0], *LENDERS, *BORROWERS, "共同", "本金", cutoff)
    amounts("本金诉请", claims[0], principal)
    contains("暂计", claims[-1], "暂计", cutoff)
    amounts("暂计", claims[-1], total)
    for label in ("主张担保权利", "实现债权的费用", "主张诉讼费用"):
        contains(label, field(label), "是☑", "否□")
    contains("本金栏", field("1.本金"), cutoff)
    amounts("本金栏", field("1.本金"), principal)
    amounts("标的总额", field("标的总额"), total)
    interest = field("2.利息")
    amounts("利息栏", interest, term + overdue, term, overdue)
    contains("利息栏", interest, cutoff, "是☑否□")
    for i, (name, rate, start, end, ref, amount) in enumerate([
        ("借期利息", "3.65%", "2026年1月1日", "2026年3月31日", "附表一", term),
        ("逾期利息", "7.30%", "2026年4月1日", cutoff, "附表二", overdue),
    ], 1):
        amounts(name, claims[i], amount)
        contains(name, claims[i], "两借款人", "两原告", name, rate, start, end, ref, "365")
        check(claims[i].split("支付", 1)[-1] in interest, name + "与分项不一致")
    contains("续计", claims[2], "2026年4月21日", "实际清偿")
    for line in (claims[3], field("实现债权的费用")):
        amounts("律师费", line, fee)
        contains("律师费", line, "两借款人", "律师费")
    for line in (claims[4], field("主张担保权利")):
        amounts("保证", line, principal)
        contains("保证", line, "方戊", *BORROWERS, "仅限本金", "连带清偿")
    for line in (claims[5], field("主张诉讼费用")):
        amounts("待定费用", line)
        contains("待定费用", line, "两借款人", "诉讼费", "保全费", "待定")
    check("方戊" not in "".join(claims[:4] + claims[5:]), "保证人责任超出本金")

    facts = "".join(summary("事实与理由", "纠纷涉及的事实与理由"))
    contains("事实总述", facts, *LENDERS, *BORROWERS, "方戊", "连带", "3月31日", "4月20日",
             "1月1日", "2月1日", "2月28日", "4月10日", "140000元", "3.65%", "7.30%")
    amounts("事实总述", facts, 200000, 120000, 80000, 50000, 10000, principal, term, overdue, fee)
    contains("签订主体", field("签订主体"), *LENDERS, *BORROWERS)
    amounts("借款金额", field("借款金额"), 200000, 200000)
    contains("借款期限", field("借款期限"), "是☑", "2026年1月1日", "3月31日")
    contains("借款利率", field("借款利率"), "3.65%", "7.30%")
    paid = field("借款提供时间")
    contains("放款", paid, "1月1日", "2月1日")
    amounts("放款", paid, 120000, 80000)
    repaid = field("还款情况")
    contains("还本", repaid, "2月28日", "4月10日", "50000元", "10000元", "已还利息0元")
    amounts("还本", repaid, 60000, 50000, 10000, 0)
    contains("逾期", field("是否存在逾期还款"), "是☑", "4月1日", "4月20日", "20天")
    contains("保证合同", field("是否签订保证合同"), "是☑", "方戊", "本金", "连带责任保证☑")
    check(field("证据清单") == "详见证据目录", "证据栏应仅写详见证据目录")
    print(f"本金 {principal} + 借期 {term} + 逾期 {overdue} + 律师费 {fee} = 暂计 {total} 元")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("docx", type=Path)
    path = parser.parse_args().docx
    data = path.read_bytes()
    print("SHA-256", hashlib.sha256(data).hexdigest())
    with ZipFile(BytesIO(data)) as archive:
        root = ET.fromstring(archive.read("word/document.xml"))
    verify(root.find(W + "body"))
    print("默认第四轮 DOCX 结构与分段核算通过。实际版面须另验。")
