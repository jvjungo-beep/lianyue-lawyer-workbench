#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""最高法 67 类要素式示范文本 —— 模板定位与要素查询。

目的
----
让 `element-complaint-filler` 按案由**确定性地**取到模板，杜绝两种常见错误：
  ① AI 凭记忆手写模板路径 → 文件名不存在或张冠李戴；
  ② 明明库里已有官方空白模板，却让用户自己上传。

做法
----
`references/67类示范文本索引.json` 是 67 份模板的唯一数据源（由模板本身扫描生成，
含案由、关键词、分节要素项）。本脚本只读该 json，不猜、不补、不模糊造词。

索引字段：
    num        官方序号 1–67（与最高法 67 类一一对应）
    prefix     领域缩写：民商/执行/行政/刑事/知产民/知产行/环资/国赔/海事
    area       领域中文学名
    case       案由全称（如「民间借贷纠纷民事起诉状」）
    file       相对 skill 根的路径，如 `assets/02-民间借贷纠纷民事起诉状.docx`
    keywords   匹配用关键词
    sections   [{'title': 分节名, 'items': [要素项…]}, …]

调用方式
--------
    from template_library import find_template, find, list_templates, elements_of
    find_template('民间借贷')          # -> 绝对路径；无匹配抛 KeyError 并列出候选
    find('保险合同')                  # -> 全部命中（按得分排序），供人工选
    list_templates('民商')            # -> 该领域全部记录
    elements_of('民间借贷')           # -> 该案由需要收集的要素项

命令行
------
    python template_library.py 民间借贷        # 定位模板
    python template_library.py --list          # 列全部 67 类
    python template_library.py --list 民商     # 列某领域
    python template_library.py --elements 建设工程   # 打印要素项清单
    python template_library.py --check         # 校验 67 份文件全部在位
"""
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
SKILL_ROOT = os.path.dirname(HERE)
LIB_DIR = os.path.join(SKILL_ROOT, 'assets')
INDEX = os.path.join(SKILL_ROOT, 'references', '67类示范文本索引.json')

_CACHE = None


def _load():
    global _CACHE
    if _CACHE is None:
        if not os.path.exists(INDEX):
            raise FileNotFoundError(f'索引缺失：{INDEX}')
        _CACHE = json.load(open(INDEX, encoding='utf-8-sig'))
    return _CACHE


def _norm(s):
    return re.sub(r'[\s\u3000（）()、，,／/]', '', s)


def _score(hint, rec):
    """关键词命中打分：只看提示词与案由/关键词的实际重叠，无重叠即 0 分。

    命中重叠本身给**扁平**分，不按关键词长度加权——否则泛化提示词（如「国家赔偿」）
    会在多份同族模板里被长度噪声挑中一份，而不是报歧义让调用方明确案由。
    """
    h = _norm(hint)
    if not h:
        return 0
    case = _norm(rec['case'])
    score = 0
    if h == case:
        score += 1000
    if h in case:
        score += 100
    for kw in rec.get('keywords', []):
        k = _norm(kw)
        if not k or k == case:
            continue
        if h == k:
            score += 500
        elif h in k or k in h:
            score += 50
    return score


def find(hint, top=5):
    """按关键词返回候选记录（按得分降序）。hint 可为案由、案由片段或领域别名。
    top=None 返回全部命中，供歧义判定。"""
    recs = _load()
    hits = [(_score(hint, r), r) for r in recs]
    hits = [(s, r) for s, r in hits if s > 0]
    hits.sort(key=lambda x: -x[0])
    return [r for _, r in (hits if top is None else hits[:top])]


def find_template(hint):
    """返回模板绝对路径。命中不唯一时抛 KeyError 并列出全部同分候选，逼调用方明确案由。"""
    hits = find(hint, top=None)
    if not hits:
        names = '、'.join(f"{r['num']}.{r['case']}" for r in _load()[:8])
        raise KeyError(f'67 类模板库中无「{hint}」匹配。可用案由示例：{names} …（--list 查看全部）')
    best = _score(hint, hits[0])
    tied = [r for r in hits if _score(hint, r) == best]
    if len(tied) > 1:
        raise KeyError('「%s」匹配到 %d 份同分模板，请指定更完整的案由：%s' %
                       (hint, len(tied), '、'.join(r['case'] for r in tied)))
    path = os.path.join(SKILL_ROOT, 'assets', hits[0]['file'])
    if not os.path.exists(path):
        raise FileNotFoundError(f'索引指向的文件不存在：{path}')
    return path


def list_templates(area=None):
    """列出记录；area 可为领域缩写（民商）或中文名（民商事起诉状）。"""
    recs = _load()
    if not area:
        return recs
    return [r for r in recs if r['prefix'] == area or r['area'] == area]


def elements_of(hint):
    """返回该案由的要素项分节列表。"""
    hits = find(hint)
    if not hits:
        raise KeyError(f'无「{hint}」匹配')
    return hits[0]['sections']


def check():
    """校验索引与磁盘一致：67 条、文件全在、无多余/缺失、序号连续。

    只统计 `<序号>-<案由>.docx` 形态的官方模板；本技能 assets/ 仅保留官方 67 类。
    """
    recs = _load()
    problems = []
    if len(recs) != 67:
        problems.append(f'索引条目数 {len(recs)} ≠ 67')
    official = r'^\d{1,2}-.+\.docx$'
    on_disk = {f for f in os.listdir(LIB_DIR) if re.match(official, f)} if os.path.isdir(LIB_DIR) else set()
    listed = {os.path.basename(r['file']) for r in recs}
    for name in sorted(listed - on_disk):
        problems.append(f'索引有、磁盘无：{name}')
    for name in sorted(on_disk - listed):
        problems.append(f'磁盘有、索引无：{name}')
    nums = sorted(r['num'] for r in recs)
    if nums != list(range(1, 68)):
        problems.append(f'序号不连续：{nums}')
    return problems


def _main(argv):
    if not argv or argv[0] in ('-h', '--help'):
        print(__doc__)
        return 0
    cmd = argv[0]
    if cmd == '--list':
        area = argv[1] if len(argv) > 1 else None
        for r in list_templates(area):
            print(f"{r['num']:>2}  {r['prefix']:<4} {r['case']:<36} {r['file']}")
        return 0
    if cmd == '--elements':
        for s in elements_of(argv[1]):
            print(f"· {s['title']}：{'、'.join(s['items'])}")
        return 0
    if cmd == '--check':
        p = check()
        print('校验通过：67 份模板与索引一致' if not p else '发现问题：\n  ' + '\n  '.join(p))
        return 0 if not p else 1
    hits = find(cmd)
    if not hits:
        print(f'无匹配：{cmd}', file=sys.stderr)
        return 1
    for r in hits:
        print(f"{r['num']:>2}  {r['case']}\n    {os.path.join(SKILL_ROOT, 'assets', r['file'])}")
    return 0


if __name__ == '__main__':
    sys.exit(_main(sys.argv[1:]))
