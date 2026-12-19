#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Regression: legal-form checkbox glyphs (☑ □) must not be flagged as emoji."""
import sys
from pathlib import Path

PROJECT = Path(__file__).resolve().parent.parent
SKILL = PROJECT / 'skill' / 'element-complaint-pipeline'
sys.path.insert(0, str(SKILL / 'scripts'))
import ai_tell_lint


def main():
    legal = '是否到期：是☑ 否□；提供方式：现金□ 转账☑ 其他：无。'
    res = ai_tell_lint.lint(legal)
    if not res['pass'] or res['strong_count'] != 0:
        raise AssertionError('checkbox glyphs flagged as AI tells: ' + str(res['findings']))
    res2 = ai_tell_lint.lint('这是😀表情符号')
    if res2['pass'] or res2['strong_count'] == 0:
        raise AssertionError('real emoji not flagged')
    print('OK legal checkbox glyphs not flagged; real emoji still flagged')
    print('ALL LINT CHECKBOX TESTS PASSED')
    return 0


if __name__ == '__main__':
    sys.exit(main())
