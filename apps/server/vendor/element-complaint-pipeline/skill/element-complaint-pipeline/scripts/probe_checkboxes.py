#!/usr/bin/env python3
# -*- coding: utf-8 -*-
# 法律科技实务工具 · 维护者陆凌燕律师（北京德恒·无锡）
"""探测要素式模板的勾选框机制——动手勾选前必须跑一次。

目的
----
勾选框**不是一种机制，是三种并存**，且同一份文件内可能混用。搞错机制的后果是静默的：
勾不上（`cell_tick` 找 `□` 而文件里是别的字符）、或把模板改坏（重写 run 时丢掉字体，
方框渲染成真英镑符号 `£`）。所以「先探测、再按机制选函数」是硬步骤，不能靠目测。

三种机制
--------
A. 正文字符方框   `w:t` 里的 `□`(U+25A1)，字体继承样式 → `cell_tick(cell, label)`
B. 字体符号方框   普通 `w:t` 文本，但 run 字体是 `Wingdings 2`，字符是 `£`(U+00A3)
                  → 按文本处理，但**替换时必须原样保留 `w:rPr`/`w:rFonts`**
C. `w:sym` 符号   `<w:sym w:font="Wingdings" w:char="00A8"/>`，python-docx 的 `cell.text`
                  读不到、editor_sdk 显示成 `(`
                  → `tick_sym(cell, option_text)`（`00A8` → `00FE`）

另外两类**不是**勾选框，别误判：
· `●`(U+25CF) 是「特别提示」段的项目符号；
· `☑`(U+2611) 若出现在官方空白模板里，是官方演示用的**示例性预打勾**，
  填写前必须先清除，否则可能同时留下两个选中项。

用法
----
    python scripts/probe_checkboxes.py                 # 扫 assets/ 全部模板
    python scripts/probe_checkboxes.py 07 18           # 只查指定序号
    python scripts/probe_checkboxes.py path/to/x.docx  # 查单个文件

输出每份文件的机制组合（如 `A`、`AC`、`B`）与各类计数，供决定用哪个勾选函数。
"""
import os
import re
import sys
import zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
LIB = os.path.join(os.path.dirname(HERE), 'assets')

W_T = re.compile(r'<w:t(?:\s[^>]*)?>(.*?)</w:t>', re.S)
RUN = re.compile(r'<w:r>(?:(?!</w:r>).)*?</w:r>', re.S)
SYM = re.compile(r'<w:sym[^>]*w:char="([0-9A-Fa-f]+)"')

BOXES = '□☑☐■£'


def probe(path):
    xml = zipfile.ZipFile(path).read('word/document.xml').decode('utf-8', 'ignore')
    body = ''.join(W_T.findall(xml))

    mech_A = body.count('□')
    mech_C = len(SYM.findall(xml))

    # B 必须校验字体：光有 £ 不够，要看承载它的 run 是不是 Wingdings 系列
    mech_B = 0
    for r in RUN.findall(xml):
        t = ''.join(W_T.findall(r))
        if '£' not in t:
            continue
        m = re.search(r'w:ascii="([^"]+)"', r)
        if m and 'Wingdings' in m.group(1):
            mech_B += t.count('£')

    return {
        'A': mech_A, 'B': mech_B, 'C': mech_C,
        'pretick': body.count('☑'),
        'bullet': body.count('●'),
        'combo': ('A' if mech_A else '') + ('B' if mech_B else '') + ('C' if mech_C else '') or '无方框',
    }


def advise(r):
    out = []
    if r['A']:
        out.append('A→cell_tick/文本替换')
    if r['B']:
        out.append('B→文本替换且保留 run 字体')
    if r['C']:
        out.append('C→tick_sym(00A8→00FE)')
    if r['pretick']:
        out.append(f"⚠先清除 {r['pretick']} 处示例性 ☑")
    return '；'.join(out) or '无可勾选项'


def main(argv):
    targets = []
    if not argv:
        targets = [os.path.join(LIB, f) for f in sorted(os.listdir(LIB))
                   if f.endswith('.docx')]
    else:
        for a in argv:
            if os.path.exists(a):
                targets.append(a)
            elif a.isdigit():
                hit = [os.path.join(LIB, f) for f in sorted(os.listdir(LIB))
                       if f.startswith(f'{int(a):02d}-')]
                targets += hit or [f'__MISS__{a}']
            else:
                targets.append(a)

    tally = {}
    for p in targets:
        if not os.path.exists(p):
            print(f'  ✘ 未找到：{p}')
            continue
        r = probe(p)
        tally[r['combo']] = tally.get(r['combo'], 0) + 1
        print(f"  {os.path.basename(p)[:44]:<46} 组合={r['combo']:<6} "
              f"A□={r['A']:<4} B£={r['B']:<4} C(sym)={r['C']:<4} "
              f"预勾☑={r['pretick']:<2} ●={r['bullet']:<2} | {advise(r)}")

    print()
    print('机制组合统计：', ' / '.join(f'{k} × {v}' for k, v in sorted(tally.items())))
    print('提示：组合含多个字母 = 混用，必须按 cell 分别处理，不能一套函数走到底。')
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
