#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Adapter tests for the six high-frequency templates.

Checks: sha, unique cells, coverage completeness, actual expected_before,
action generation, dry-run execution on a copy, and template unchanged.
"""
import hashlib
import json
import subprocess
import sys
from pathlib import Path

PROJECT = Path(__file__).resolve().parent.parent
SKILL = PROJECT / 'skill' / 'element-complaint-pipeline'
sys.path.insert(0, str(SKILL / 'scripts'))
import adapter as adapter_mod
import dump_template_map

IDX = SKILL / 'references' / '67类示范文本索引.json'
NUMS = (2, 4, 14, 5, 15, 6)
WORK = PROJECT / 'tests' / '_work' / 'adapters'


def fail(msg):
    raise AssertionError(msg)


def main():
    WORK.mkdir(parents=True, exist_ok=True)
    idx = {r['num']: r for r in json.loads(IDX.read_text(encoding='utf-8-sig'))}
    for num in NUMS:
        a = adapter_mod.load_adapter(num)
        tpl = SKILL / a['template_file']
        if hashlib.sha256(tpl.read_bytes()).hexdigest() != a['sha256']:
            fail(f'{num}: sha mismatch')
        d = dump_template_map.dump(str(tpl))
        coords = {}
        for t in d['tables']:
            for c in t['cells']:
                coords[(t['index'], c['row'], c['col'])] = c
        # coverage completeness
        declared = [(s['title'], it) for s in idx[num]['sections'] for it in s['items']]
        cov = {(c['section'], c['item']): c for c in a['coverage']}
        for key in declared:
            if key not in cov:
                fail(f'{num}: coverage missing {key}')
            if cov[key]['disposition'] != 'mapped' or not cov[key].get('field_ids'):
                fail(f'{num}: coverage not mapped {key}')
        # fields
        seen = set()
        for f in a['fields']:
            ref = (f['template_ref']['table'], f['template_ref']['row'], f['template_ref']['col'])
            if ref in seen:
                fail(f'{num}: duplicate field ref {ref}')
            seen.add(ref)
            cell = coords.get(ref)
            if cell is None or cell['ghost']:
                fail(f'{num}: bad or ghost ref {ref}')
            if cell['text'] != f['expected_before']:
                fail(f'{num}: expected_before mismatch {ref}')
            if f['fill_action'] == 'tick_text_all' and not f.get('options'):
                fail(f'{num}: no options for {ref}')
        # build dummy element_map
        em = []
        for f in a['fields']:
            if f['fill_action'] == 'tick_text_all':
                val = f['options'][0]
            else:
                val = '测试内容'
            em.append({'id': 'EM-' + f['field_id'], 'section': f['section'], 'item': f['item'],
                       'template_ref': f['template_ref'], 'content_type': f['content_type'],
                       'status': 'filled', 'value': val})
        pack = {'element_map': em, 'template': {'file': a['template_file'], 'sha256': a['sha256']}}
        plan, info = adapter_mod.build_fill_plan(pack, a, copy=f'work-{num:02d}.docx', output=f'out-{num:02d}.docx')
        if info['warnings']:
            fail(f'{num}: warnings {info["warnings"]}')
        if info['action_count'] != len(a['fields']):
            fail(f'{num}: action count {info["action_count"]} != fields {len(a["fields"])}')
        plan_path = WORK / f'plan-{num:02d}.json'
        plan_path.write_text(json.dumps(plan, ensure_ascii=False, indent=2), encoding='utf-8')
        pack_path = WORK / f'pack-{num:02d}.json'
        pack_path.write_text(json.dumps(pack, ensure_ascii=False, indent=2), encoding='utf-8')
        r = subprocess.run([sys.executable, str(SKILL / 'scripts' / 'apply_fill_plan.py'), '--plan', str(plan_path),
                            '--pack', str(pack_path)],
                           capture_output=True, text=True, encoding='utf-8', errors='replace')
        if r.returncode != 0:
            print(r.stdout[-2000:]); print(r.stderr[-2000:])
            fail(f'{num}: dry-run fill failed')
        if hashlib.sha256(tpl.read_bytes()).hexdigest() != a['sha256']:
            fail(f'{num}: template changed')
        print(f'OK {num:02d} {a["case"]}: fields={len(a["fields"])} coverage={len(cov)} actions={info["action_count"]}')
    print('ALL ADAPTER TESTS PASSED')
    return 0


if __name__ == '__main__':
    sys.exit(main())