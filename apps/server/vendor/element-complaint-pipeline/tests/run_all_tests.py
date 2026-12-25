#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Run the project test suite in order and write a UTF-8 report.

Usage: python tests/run_all_tests.py [--out validation/006_full_regression.txt]
"""
import argparse
import os
import subprocess
import sys
from pathlib import Path

PROJECT = Path(__file__).resolve().parent.parent
TESTS = ['test_adapters.py', 'test_party_info.py', 'test_scenarios.py', 'test_retainer.py', 'test_evidence_gate.py', 'test_humanizer_lock.py', 'test_closure.py', 'test_lint_checkbox.py', 'test_runner_contract.py']


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', default=str(PROJECT / 'tests' / '_work' / 'full_regression.txt'))
    args = ap.parse_args(argv)
    lines = []
    failed = []
    env = dict(os.environ)
    env['PYTHONUTF8'] = '1'
    env['PYTHONIOENCODING'] = 'utf-8'
    env['PYTHONDONTWRITEBYTECODE'] = '1'
    for name in TESTS:
        r = subprocess.run([sys.executable, str(PROJECT / 'tests' / name)], capture_output=True, text=True, encoding='utf-8', errors='replace', env=env)
        lines.append('=== ' + name + ' ===')
        lines.append('exit=' + str(r.returncode))
        lines.append(r.stdout.strip())
        if r.stderr.strip():
            lines.append('--- stderr ---')
            lines.append(r.stderr.strip())
        lines.append('')
        if r.returncode != 0:
            failed.append(name)
    lines.append('RESULT: ' + ('PASS' if not failed else 'FAIL: ' + ', '.join(failed)))
    Path(args.out).write_text('\n'.join(lines), encoding='utf-8')
    print('RESULT: ' + ('PASS' if not failed else 'FAIL: ' + ', '.join(failed)))
    print('report: ' + str(Path(args.out).resolve()))
    return 0 if not failed else 1


if __name__ == '__main__':
    sys.exit(main())
