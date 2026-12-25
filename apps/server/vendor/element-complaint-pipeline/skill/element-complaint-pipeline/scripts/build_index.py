#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# 法律科技实务工具 · 维护者陆凌燕律师（北京德恒·无锡）
"""重建 `references/67类示范文本索引.{json,md}` —— 索引的唯一可复现来源。

目的
----
`references/67类示范文本索引.json` 是 `template_library.py` 查表的唯一数据源。
它必须能**从 assets/ 的模板本身重新生成**，否则模板更新后索引会悄悄过期、
或变成一份"没人知道怎么改"的手工文件。

做法
----
按文档流顺序遍历每份模板的表格行，抽出「一级分节 + 该节下的要素项」：

  · 该行 XML 里**原始 `<w:tc` 个数 == 1**（满宽合并行）
  · 且文本 ≤20 字、无换行、无「：」、不以「数字.」开头 → **一级分节标题**
  · 其余 → 取首单元格首行作条目标签；命中「数字.」为编号要素项，否则按行标签收录
  · 满宽合并行里藏着的编号诉求项（行政类模板常见：「1.□撤销行政处罚行为」）→ 按条目抽，
    **不能当成分节标题**，否则会生成一批以数字开头的伪分节

调用
----
    python scripts/build_index.py          # 重建索引（幂等）
    python scripts/build_index.py --check  # 只校验，不写盘

写入后请跑 `template_library.py --check` 确认索引与磁盘一致。
"""
import argparse
import collections
import json
import os
import re
import sys
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
SKILL_ROOT = os.path.dirname(HERE)
LIB = os.path.join(SKILL_ROOT, 'assets')
REF = os.path.join(SKILL_ROOT, 'references')
JSON_OUT = os.path.join(REF, '67类示范文本索引.json')
MD_OUT = os.path.join(REF, '67类示范文本索引.md')

W_T = re.compile(r'<w:t(?:\s[^>]*)?>(.*?)</w:t>', re.S)
TR = re.compile(r'<w:tr[ >].*?</w:tr>', re.S)
TC = re.compile(r'<w:tc>.*?</w:tc>', re.S)
TC_OPEN = re.compile(r'<w:tc[ >]')
NUM = re.compile(r'^\s*(\d{1,2})\s*[.、]\s*(.+)$')
BOX_CH = '□☑☐■£●'
LEAD_BOX = re.compile(r'^[□☑☐■£●\s]+')
TRAIL_BOX = re.compile(r'[□☑☐■£●\s]+$')
CJK2 = re.compile(r'[\u4e00-\u9fa5]{2,}')

def _clean_item(t):
    """条目文本：剥掉首尾方框字符并限长——首尾的 □ 是勾选位，不是条目名的一部分。"""
    t = TRAIL_BOX.sub('', LEAD_BOX.sub('', re.sub(r'\s+', '', t)))
    return t[:34]

SKIP = re.compile(r'(说明|特别提示|填表|注意事项|（自然人）|（法人、非法人组织）)')
PARTY = re.compile(r'^(原告|被告|第三人|自诉人|被告人|上诉人|被上诉人|申请人|被申请人|'
                   r'申请执行人|被执行人|异议申请人|其他当事人|复议申请人|'
                   r'赔偿请求人|赔偿义务机关|诉讼代理人|委托诉讼代理人|法定代理人)')
DOC_TYPE = re.compile(r'(民事起诉状|行政起诉状|自诉状|申请书|答辩状)$')
FILE_RX = re.compile(r'^(\d{1,2})-(.+)\.docx$')

AREAS = collections.OrderedDict([
    ('民商', '民商事起诉状'), ('执行', '执行类申请书'), ('行政', '行政起诉状'),
    ('刑事', '刑事自诉状'), ('知产民', '知识产权民事起诉状'), ('知产行', '知识产权行政起诉状'),
    ('环资', '环境资源民事公益诉讼'), ('国赔', '国家赔偿申请书'), ('海事', '海事海商起诉状'),
])
BANDS = [(1, 17, '民商'), (18, 26, '执行'), (27, 37, '行政'), (38, 41, '刑事'),
         (42, 50, '知产民'), (51, 56, '知产行'), (57, 59, '环资'), (60, 63, '国赔'),
         (64, 67, '海事')]


def scan(path):
    xml = zipfile.ZipFile(path).read('word/document.xml').decode('utf-8', 'ignore')
    sections, cur = [], None

    def sec(title):
        nonlocal cur
        for s in sections:
            if s['title'] == title:
                cur = s
                return s
        cur = {'title': title, 'items': []}
        sections.append(cur)
        return cur

    for tr in TR.findall(xml):
        vals = [''.join(W_T.findall(tc)).strip() for tc in TC.findall(tr)]
        uniq = list(dict.fromkeys(v for v in vals if v))
        if not uniq:
            continue
        if len(TC_OPEN.findall(tr)) == 1:
            t = uniq[0]
            if t.startswith(('（', '(')):
                continue
            if (not NUM.match(t) and len(t) <= 20 and '\n' not in t
                    and '：' not in t and CJK2.search(t) and not SKIP.search(t)):
                sec(re.sub(r'\s+', '', t))
                continue
            target = cur or sec('要素项')
            for seg in re.findall(r'(?:^|\n)\s*\d{1,2}\s*[.、]\s*([^\n]{2,40})', t):
                txt = _clean_item(seg)
                if txt and all(txt != it for it in target['items']):
                    target['items'].append(txt)
            continue
        label = re.sub(r'[ \u3000]+', ' ', uniq[0].split('\n')[0].strip())
        if not label or SKIP.search(label):
            continue
        m = NUM.match(label)
        if m:
            txt = _clean_item(m.group(2))
        elif PARTY.match(label) or len(label) > 22:
            continue
        else:
            txt = _clean_item(label)
        target = cur or sec('要素项')
        if all(txt != it for it in target['items']):
            target['items'].append(txt)
    return [s for s in sections if s['items']]


def keywords(case):
    c = DOC_TYPE.sub('', case).replace('纠纷', '')
    c = c.replace('案刑事（附带民事）', '案').replace('（附带民事）', '')
    kws = [c]
    for p in re.split(r'[、]', c):
        if len(p) >= 2 and p not in kws:
            kws.append(p)
    return [k for k in kws if k]


def build():
    records = []
    for fn in sorted(os.listdir(LIB)):
        m = FILE_RX.match(fn)
        if not m:
            continue
        num, case = int(m.group(1)), m.group(2)
        pref = next(p for lo, hi, p in BANDS if lo <= num <= hi)
        records.append({
            'num': num, 'prefix': pref, 'area': AREAS[pref], 'case': case,
            'file': fn, 'keywords': keywords(case),
            'sections': scan(os.path.join(LIB, fn)),
        })
    records.sort(key=lambda r: r['num'])
    return records


def render_md(records):
    L = ['# 最高法 67 类要素式示范文本索引\n']
    L.append('> **依据**：《最高人民法院 司法部 中华全国律师协会关于印发部分案件起诉状答辩状示范文本的通知》'
             '（**法〔2025〕82 号**）——第一批 11 类 + 第二批 56 类，合计 **67 类**，'
             '自 **2025 年 7 月 14 日**起全国法院全面推广（法〔2024〕46 号同时废止）。')
    L.append('> **位置**：`assets/` 根下，文件名 `<序号>-<案由>.docx`（序号 1–67 与官方一一对应；'
             '本技能仅保留官方 67 类模板，无旧版单独模板）。**全部为空白模板**。')
    L.append('> 本文件由 `scripts/build_index.py` 生成，**不要手改**；改模板后重新运行即可。\n')
    L.append('## 使用规则\n')
    L.append('1. **按案由取模板**：调 `scripts/template_library.py` 的 `find_template("案由关键词")`，'
             '禁止凭记忆手写模板路径。')
    L.append('2. **安全拷贝后再改**：`copy_template()` 拷出工作副本，绝不直接改 `assets/` 原件。')
    L.append('3. **不得删改要素项**：官方明确「栏目可复制粘贴或扩容（多原告、多被告），'
             '但不得改变要素内容与格式设置」。')
    L.append('4. **先发现样式再填**：`discover_template_style()` 会按「run 显式字体 → 段落样式字体 → '
             'docDefaults」解析；主库应得到 `方正书宋_GBK`（`TableText` 样式字体）。'
             '若返回 `仿宋` 或含 `;` 的字体栈，说明解析失败，**先修脚本再填表**。')
    L.append('5. **勾选框分三种机制**，逐份探测后再动手，详见 SKILL.md「勾选框机制」章。\n')
    L.append('## 一、领域分布\n')
    L.append('| 领域 | 序号区间 | 份数 |')
    L.append('|------|---------|------|')
    for pref, name in AREAS.items():
        ns = [r['num'] for r in records if r['prefix'] == pref]
        L.append(f'| {name} | {min(ns)}–{max(ns)} | {len(ns)} |')
    L.append(f'| **合计** | 1–67 | **{len(records)}** |\n')
    L.append('## 二、总表\n')
    for pref, name in AREAS.items():
        rs = [r for r in records if r['prefix'] == pref]
        L.append(f'### {name}（{len(rs)} 类）\n')
        L.append('| 序号 | 案由 | 模板文件 |')
        L.append('|------|------|---------|')
        for r in rs:
            L.append(f"| {r['num']} | {r['case']} | `assets/{r['file']}` |")
        L.append('')
    L.append('## 三、要素项清单\n')
    L.append('> 供确定「该案由需要向用户收集哪些要素」。分节标题后列出该节下的条目。\n')
    for pref, name in AREAS.items():
        L.append(f'### {name}\n')
        for r in [x for x in records if x['prefix'] == pref]:
            L.append(f"#### {r['num']}. {r['case']}\n")
            L.append(f"`assets/{r['file']}`\n")
            for s in r['sections']:
                L.append(f"- **{s['title']}**：{'、'.join(s['items'])}")
            L.append('')
    return '\n'.join(L)


def main(argv):
    ap = argparse.ArgumentParser(description='重建 67 类示范文本索引')
    ap.add_argument('--check', action='store_true', help='只校验差异，不写盘')
    a = ap.parse_args(argv)

    recs = build()
    problems = []
    if len(recs) != 67:
        problems.append(f'记录数 {len(recs)} ≠ 67')
    nums = [r['num'] for r in recs]
    if nums != list(range(1, 68)):
        problems.append('序号不连续')
    bad_title = [(r['num'], s['title']) for r in recs for s in r['sections']
                 if re.match(r'^\d', s['title'])]
    if bad_title:
        problems.append(f'{len(bad_title)} 个分节标题以数字开头（疑误判诉求项为标题）')
    empty = [r['case'] for r in recs if not r['sections']]
    if empty:
        problems.append(f'{len(empty)} 份未抽到要素项')

    if a.check:
        print('校验通过 ✔' if not problems else '发现问题：\n  ' + '\n  '.join(problems))
        return 0 if not problems else 1

    json.dump(recs, open(JSON_OUT, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    open(MD_OUT, 'w', encoding='utf-8').write(render_md(recs))
    items = sum(len(s['items']) for r in recs for s in r['sections'])
    secs = sum(len(r['sections']) for r in recs)
    print(f'已重建：{JSON_OUT}')
    print(f'        {MD_OUT}')
    print(f'记录 {len(recs)} 份 | 分节 {secs} 个 | 要素项 {items} 条')
    if problems:
        print('⚠ 仍存在问题：\n  ' + '\n  '.join(problems))
        return 1
    print('校验通过 ✔（分节标题无误判、每份均有要素项、序号连续）')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
