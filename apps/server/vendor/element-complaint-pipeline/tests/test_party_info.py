#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Party/agent information prefill tests for the six reviewed adapters.

For each template: build a minimal pack with party_info, generate the fill plan
via adapter.py (which merges manual-block actions), execute it on a copy, check
the output cells and run the post-fill audit (which verifies party_info)."""
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

PROJECT = Path(__file__).resolve().parent.parent
SKILL = PROJECT / 'skill' / 'element-complaint-pipeline'
S = SKILL / 'scripts'
W = PROJECT / 'tests' / '_work' / 'party_info'
NUMS = (2, 4, 14, 5, 15, 6)
ENV = dict(os.environ, PYTHONUTF8='1', PYTHONIOENCODING='utf-8', PYTHONDONTWRITEBYTECODE='1')
sys.path.insert(0, str(S))
import adapter as adapter_mod
import dump_template_map
import party_info as pinfo

INFO = {
    'parties': [
        {'role': '原告', 'kind': 'natural', 'name': '张三', 'gender': '男', 'birth_date': '1980-03-05',
         'ethnicity': '汉族', 'employer': '某公司', 'position': '经理', 'phone': '13800000000',
         'address': '某省某市某区某路1号', 'residence': '同户籍地', 'id_type': '居民身份证',
         'id_number': '110101198003050011'},
        {'role': '被告', 'kind': 'legal', 'name': '某有限公司', 'address': '某市某区某大厦10层',
         'register_place': '同住所地', 'legal_rep': '李四', 'position': '执行董事', 'phone': '13900000000',
         'credit_code': '91110000MA00000000', 'org_type': '有限责任公司', 'ownership': '民营'},
        {'role': '第三人', 'kind': 'natural', 'name': '赵六', 'gender': '女'},
    ],
    'agents': [{'name': '王五', 'unit': '某律师事务所', 'position': '律师', 'phone': '13700000000',
                'authority': '特别授权'}],
}


def run(args, expect=0):
    r = subprocess.run([sys.executable] + [str(a) for a in args], capture_output=True,
                       text=True, encoding='utf-8', errors='replace', env=ENV)
    if expect is not None and r.returncode != expect:
        print('UNEXPECTED EXIT', r.returncode, 'expected', expect)
        print(' '.join(str(a) for a in args))
        print(r.stdout[-3000:])
        print(r.stderr[-3000:])
        raise SystemExit(1)
    return r


def check_cell(txt, role, kind, label):
    if role == pinfo.AGENT_ROLE:
        for need in ('有☑', '王五', '某律师事务所', '律师', '13700000000', '特别授权☑'):
            if need not in txt:
                raise AssertionError(f'{label}: agent cell missing {need!r}: {txt[:120]!r}')
        return
    if role == '原告' and kind == 'natural':
        for need in ('张三', '男☑', '1980年3月5日', '汉族', '某公司', '经理', '13800000000',
                     '居民身份证', '110101198003050011'):
            if need not in txt:
                raise AssertionError(f'{label}: plaintiff cell missing {need!r}: {txt[:160]!r}')
    elif role == '被告' and kind == 'legal':
        for need in ('某有限公司', '某市某区某大厦10层', '李四', '执行董事', '13900000000',
                     '91110000MA00000000', '有限责任公司☑', '民营☑'):
            if need not in txt:
                raise AssertionError(f'{label}: defendant legal cell missing {need!r}: {txt[:200]!r}')
    elif role == '第三人' and kind == 'natural':
        for need in ('赵六', '女☑'):
            if need not in txt:
                raise AssertionError(f'{label}: third-party cell missing {need!r}: {txt[:120]!r}')


def main():
    if W.exists():
        shutil.rmtree(W)
    W.mkdir(parents=True)
    from docx import Document
    for num in NUMS:
        d = W / f'{num:02d}'
        d.mkdir(parents=True)
        ad = adapter_mod.load_adapter(num)
        tpl = SKILL / ad['template_file']
        tm = dump_template_map.dump(str(tpl))
        tm_path = d / 'template-map.json'
        tm_path.write_text(json.dumps(tm, ensure_ascii=False, indent=2), encoding='utf-8')
        pack = {'template': {'num': num, 'file': ad['template_file'], 'sha256': ad['sha256'],
                             'template_map_file': str(tm_path)},
                'element_map': [], 'party_info': INFO}
        pack_path = d / 'handoff.json'
        pack_path.write_text(json.dumps(pack, ensure_ascii=False, indent=2), encoding='utf-8')
        # party_info.py set validates and stores
        info_path = d / 'party_info.json'
        info_path.write_text(json.dumps(INFO, ensure_ascii=False, indent=2), encoding='utf-8')
        run([S / 'party_info.py', 'set', '--pack', pack_path, '--info', info_path, '--update-pack'])
        stored = json.loads(pack_path.read_text(encoding='utf-8-sig'))
        if stored.get('party_info') != pinfo.normalize_info(INFO):
            raise AssertionError(f'{num:02d}: party_info not stored normalized')
        # fill plan (adapter actions + manual block actions)
        plan_path = d / 'fill-plan.json'
        r = run([S / 'adapter.py', 'fill-plan', '--pack', pack_path, '--copy', 'work.docx',
                 '--output', 'filled.docx', '--out', plan_path])
        info = json.loads(r.stdout)
        if info.get('manual_action_count', 0) <= 0:
            raise AssertionError(f'{num:02d}: no manual actions generated: {info}')
        plan = json.loads(plan_path.read_text(encoding='utf-8-sig'))
        manual = [a for a in plan['actions'] if str(a.get('id', '')).startswith('M')]
        if not manual:
            raise AssertionError(f'{num:02d}: plan has no M actions')
        # execute fill
        run([S / 'apply_fill_plan.py', '--plan', plan_path, '--pack', pack_path,
             '--report', d / 'fill-report.json'])
        doc = Document(str(d / 'filled.docx'))
        blocks = pinfo.candidate_blocks(tm)
        seen_roles = set()
        for (t, ri, ci, role, kind) in blocks:
            txt = doc.tables[t].cell(ri, ci).text
            check_cell(txt, role, kind, f'{num:02d}')
            seen_roles.add((role, kind))
        for required in [('原告', 'natural'), ('被告', 'legal'), (pinfo.AGENT_ROLE, 'agent')]:
            if required not in seen_roles:
                raise AssertionError(f'{num:02d}: expected block {required} not found in {seen_roles}')
        # post-fill audit verifies party_info
        audit_path = d / 'audit.json'
        run([S / 'postfill_audit.py', '--pack', pack_path, '--docx', d / 'filled.docx', '--out', audit_path])
        audit = json.loads(audit_path.read_text(encoding='utf-8-sig'))
        if audit.get('status') != 'pass' or (audit.get('party_info') or {}).get('status') != 'pass':
            raise AssertionError(f'{num:02d}: audit failed: {json.dumps(audit, ensure_ascii=False)[:1500]}')
        print(f'OK {num:02d} {ad["case"]}: manual_actions={len(manual)} blocks={len(blocks)} audit=pass')
    # invalid info is rejected
    bad = {'parties': [{'role': '原告', 'kind': 'natural', 'gender': '未知'}]}
    bad_path = W / 'bad.json'
    bad_path.write_text(json.dumps(bad, ensure_ascii=False), encoding='utf-8')
    r = run([S / 'party_info.py', 'set', '--pack', W / '02' / 'handoff.json', '--info', bad_path], expect=None)
    if r.returncode == 0:
        raise AssertionError('invalid gender accepted')
    print('OK invalid party_info rejected')
    print('ALL PARTY INFO TESTS PASSED')
    return 0


if __name__ == '__main__':
    sys.exit(main())
