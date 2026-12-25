#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Residual AI-tell lint for finished legal prose.

This is the last-line detector, not a rewriter. Strong tells fail delivery;
soft tells are warnings for lawyer review. Legal formulas such as 综上所述、
此致、依法、判令 are intentionally not flagged.
"""
import argparse
import json
import re
import sys
from pathlib import Path

STRONG = [
    ('22', '值得注意的是/需要指出的是', re.compile(r'值得注意的是|需要指出的是|值得一提的是|不难看出')),
    ('5', '众所周知/显而易见', re.compile(r'众所周知|显而易见的是|无庸置疑|毋庸置疑')),
    ('1', '重大意义/里程碑', re.compile(r'具有里程碑意义|具有重大意义|具有深远影响|具有重要现实意义')),
    ('22', '时代/发展套语', re.compile(r'在当今.{0,12}(时代|社会)|随着.{0,20}的不断(深入|发展|推进)')),
    ('4', '营销式动词', re.compile(r'赋能|助力|注入.{0,8}活力|奠定.{0,8}坚实基础|具有重要参考价值')),
    ('19', '聊天机器人残留', re.compile(r'希望以上.{0,10}(帮助|参考)|如有(任何)?(疑问|问题).{0,10}(随时|欢迎)|作为(一个)?(AI|人工智能)')),
    # 官方要素式模板/填充值中的勾选符号（☑ ☐ □ ✓ ✔）是法律表格符号，不作为 emoji 痕迹
    ('17', 'emoji', re.compile(r'(?![☑☐□✓✔])[\U0001F300-\U0001FAFF\u2600-\u27BF]')),
]
SOFT = [
    ('4', '宣传性措辞', re.compile(r'彰显|凸显|体现了.{0,10}的重要(性|作用)|具有重要意义')),
    ('24', '空泛收尾', re.compile(r'总而言之|总的来说|未来可期|前景广阔')),
    ('13', '破折号过多', re.compile(r'——.{0,60}——.{0,60}——')),
]


def lint(text):
    findings = []
    for pat_id, name, rx in STRONG:
        for m in rx.finditer(text):
            findings.append({'pattern': pat_id, 'name': name, 'severity': 'strong',
                             'context': text[max(0, m.start() - 20):m.end() + 20]})
    for pat_id, name, rx in SOFT:
        for m in rx.finditer(text):
            findings.append({'pattern': pat_id, 'name': name, 'severity': 'warning',
                             'context': text[max(0, m.start() - 20):m.end() + 20]})
    return {
        'pass': not any(f['severity'] == 'strong' for f in findings),
        'strong_count': sum(1 for f in findings if f['severity'] == 'strong'),
        'warning_count': sum(1 for f in findings if f['severity'] == 'warning'),
        'findings': findings,
    }


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--text-file', required=True)
    ap.add_argument('--out', default=None)
    args = ap.parse_args(argv)
    text = Path(args.text_file).read_text(encoding='utf-8-sig')
    res = lint(text)
    body = json.dumps(res, ensure_ascii=False, indent=2)
    if args.out:
        Path(args.out).write_text(body, encoding='utf-8')
    print(body)
    return 0 if res['pass'] else 1


if __name__ == '__main__':
    sys.exit(main())
