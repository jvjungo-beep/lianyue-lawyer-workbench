import re
_FORBIDDEN = ("请求权基础", "诉讼策略", "类案检索", "法条检索", "胜诉率", "代理意见", "要件证明分析")
_HEADERS = (
    ["姓名／名称", "材料载明的身份或案件角色", "其他称谓／名称变体", "待核事项"],
    ["时间", "人物", "案件事实", "来源"],
)
_PLACEHOLDER = ["—", "—", "未形成可展示事实", "—"]

def _cells(line):
    s = line.strip()
    if len(s) < 2 or not (s.startswith("|") and s.endswith("|")):
        return None
    return [c.strip() for c in re.split(r"(?<!\\)\|", s[1:-1])]

def _blocks(section):
    blocks, cur = [], []
    for line in section.splitlines():
        if line.strip().startswith("|"):
            cur.append(line)
        elif cur:
            blocks.append(cur); cur = []
    if cur:
        blocks.append(cur)
    return blocks

def _check(block, header, chronology):
    if len(block) < 2:
        return ["表格缺少表头或分隔行"]
    errors = []
    if _cells(block[0]) != header:
        errors.append("表格表头不正确")
    sep = _cells(block[1])
    if sep is None or len(sep) != 4 or not all(re.fullmatch(r":?-{3,}:?", c) for c in sep):
        errors.append("表格缺少正确的分隔行")
    data = block[2:]
    if not data:
        errors.append("表格缺少数据行")
    for line in data:
        row = _cells(line)
        if row is None or len(row) != 4:
            errors.append("表格行的列数必须为四列")
        elif chronology and row != _PLACEHOLDER and (not row[3] or row[3] in {"—", "-"}):
            errors.append("案情大事记的来源不能为空")
    return errors

def validate_report_text(text: str) -> list[str]:
    required = ["# 案件事实整理", "## 一、人物表", "## 二、案情大事记"]
    if [x for x in text.splitlines() if x.startswith("#")] != required:
        return ["报告须依次包含标题、人物表和案情大事记"]
    positions = [text.find(x) for x in required]
    errors = []

    for term in _FORBIDDEN:
        if term in text:
            errors.append(f"报告含越界法律分析栏目或表述: {term}")

    person = text[positions[1] + len(required[1]):positions[2]]
    chronology = text[positions[2] + len(required[2]):]
    pb, cb = _blocks(person), _blocks(chronology)
    if len(pb) != 1 or len(cb) != 1 or len(_blocks(text)) != 2:
        errors.append("报告必须且只能包含人物表和案情大事记两个表格")
    if len(pb) == 1:
        errors.extend(_check(pb[0], _HEADERS[0], False))
    if len(cb) == 1:
        errors.extend(_check(cb[0], _HEADERS[1], True))
    return errors
