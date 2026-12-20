#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Template adapter loader and helpers (stub / coverage / fill-plan).

Adapters are reviewed JSON under references/template-adapter-NN.json. They
map the official index items of high-frequency templates to actual cells and
fill actions. This tool never mutates the template or the handoff package.
"""
import argparse
import datetime as dt
import hashlib
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
REF = ROOT / 'references'


def adapter_path(num):
    return REF / f'template-adapter-{int(num):02d}.json'


def load_adapter(num):
    p = adapter_path(num)
    if not p.exists():
        raise FileNotFoundError(f'adapter not found: {p}')
    return json.loads(p.read_text(encoding='utf-8-sig'))


def coverage_for_pack(adapter):
    rows = []
    for c in adapter['coverage']:
        fids = c.get('field_ids', [])
        rows.append({'section': c['section'], 'item': c['item'], 'disposition': c['disposition'],
                     'element_id': ('EM-' + fids[0]) if c['disposition'] == 'mapped' and fids else None,
                     'field_ids': fids, 'note': c.get('note', '')})
    return rows


def stub_for_adapter(adapter):
    rows = []
    for f in adapter['fields']:
        rows.append({
            'id': 'EM-' + f['field_id'],
            'section': f['section'], 'item': f['item'],
            'template_ref': f['template_ref'],
            'content_type': f['content_type'],
            'status': 'TODO',
            'raw_value': None, 'value': None, 'clean_id': None,
            'fill_action': f['fill_action'],
            'adapter_field_id': f['field_id'],
            'expected_before': f['expected_before'],
            'options': f.get('options', []),
            'notes': f.get('notes', ''),
        })
    return rows


def build_fill_plan(pack, adapter, copy='work.docx', output='filled.docx'):
    fields_by_ref = {(f['template_ref']['table'], f['template_ref']['row'], f['template_ref']['col']): f
                     for f in adapter['fields']}
    actions = []
    warnings = []
    matched = set()
    n = 0
    for e in pack.get('element_map', []):
        ref = e.get('template_ref') or {}
        key = (ref.get('table'), ref.get('row'), ref.get('col'))
        f = fields_by_ref.get(key)
        if f is None:
            warnings.append(f"{e.get('id')}: 无匹配适配器字段（template_ref={key}），需手工编写动作")
            continue
        matched.add(f['field_id'])
        if e.get('status') != 'filled':
            warnings.append(f"{e.get('id')}: status={e.get('status')}，适配器仅自动生成 filled 动作，请人工处理")
            continue
        n += 1
        val = e.get('value') or ''
        base = {'id': f'P{n:03d}', 'element_id': e.get('id'), 'table': key[0], 'row': key[1], 'col': key[2]}
        if f['fill_action'] == 'set_cell':
            act = dict(base)
            act.update({'action': 'set_cell', 'expected_before': f.get('expected_before', ''),
                        'lines': val.split('\n')})
            actions.append(act)
        elif f['fill_action'] == 'tick_text_all':
            if val and f.get('options') and val not in f['options']:
                warnings.append(f"{e.get('id')}: value={val!r} 不在适配器 options={f['options']} 中，仍按标签生成，请核对")
            act = dict(base)
            act.update({'action': 'tick_text_all', 'label': val})
            actions.append(act)
        else:
            warnings.append(f"{e.get('id')}: 适配器动作 {f['fill_action']} 不受支持")
    # element_map entries not matched by adapter, or adapter fields never used
    missing_fields = [f['field_id'] for f in adapter['fields'] if f['field_id'] not in matched]
    manual_action_count = 0
    party_report = None
    if pack.get('party_info'):
        # Invalid party_info (or a missing template-map) is an input error, not a
        # warning: silently producing a plan without party actions would leave
        # required party blocks unfilled.  Let ValueError propagate to main(),
        # which exits non-zero without writing --out or the pack.
        import party_info as party_mod
        tmf = (pack.get('template') or {}).get('template_map_file')
        if tmf and Path(tmf).exists():
            tm = json.loads(Path(tmf).read_text(encoding='utf-8-sig'))
            manual_actions, party_report = party_mod.build_actions(pack, adapter, tm, start=0)
            actions.extend(manual_actions)
            manual_action_count = len(manual_actions)
            warnings.extend(party_report.get('warnings', []))
            for u in party_report.get('unmatched_parties', []):
                warnings.append(f"party_info：{u['role']}/{u['kind']} 在当前模板无对应信息块")
        else:
            raise ValueError('party_info 存在但 template_map_file 缺失，无法生成当事人/代理人信息块动作')
    plan = {
        'schema_version': '1.0.0',
        'adapter': f'template-adapter-{adapter["template_num"]:02d}.json',
        'template': {'file': pack.get('template', {}).get('file'), 'sha256': pack.get('template', {}).get('sha256')},
        'copy': copy, 'output': output,
        'pretick_policy': 'clear_all',
        'actions': actions,
    }
    return plan, {'warnings': warnings, 'unused_adapter_fields': missing_fields,
                  'action_count': len(actions), 'manual_action_count': manual_action_count,
                  'party_report': party_report}


def _load_pack(path):
    return json.loads(Path(path).read_text(encoding='utf-8-sig'))


def _sha256_file(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def _supersede_receipt(pack_path):
    """A new fill plan invalidates any earlier formal receipt in the same pipeline dir."""
    rp = Path(pack_path).parent / 'gate-receipt.json'
    if not rp.exists():
        return None
    ts = dt.datetime.now().strftime('%Y%m%d-%H%M%S')
    dest = rp.with_name('gate-receipt.superseded-' + ts + '.json')
    n = 1
    while dest.exists():
        dest = rp.with_name('gate-receipt.superseded-' + ts + '-' + str(n) + '.json')
        n += 1
    rp.replace(dest)
    return dest


def register_fill_plan(pack_path, pack, plan_path, info, adapter):
    """Record a generated plan in pack['fill'] before fill_pre (--update-pack).

    Replaces the whole fill object so an earlier fill result cannot leak a
    stale pass into a newly generated plan; a previous verified/filled state
    falls back to cleaned and a previously ready delivery is invalidated.
    """
    plan_path = Path(plan_path).resolve()
    old_status = pack.get('status')
    if old_status in ('filled', 'verified'):
        pack['status'] = 'cleaned'
    if isinstance(pack.get('delivery'), dict) and pack['delivery'].get('ready'):
        pack['delivery']['ready'] = False
    pack['fill'] = {
        'plan_file': str(plan_path),
        'fill_status': 'pending',
        'plan_source': 'adapter',
        'adapter': 'template-adapter-%02d.json' % int(adapter.get('template_num')),
        'plan_generated_at': dt.datetime.now().astimezone().isoformat(timespec='seconds'),
        'action_count': info.get('action_count'),
        'manual_action_count': info.get('manual_action_count'),
        'plan_sha256': _sha256_file(plan_path),
    }
    _supersede_receipt(pack_path)
    Path(pack_path).write_text(json.dumps(pack, ensure_ascii=False, indent=2), encoding='utf-8')


def main(argv=None):
    ap = argparse.ArgumentParser()
    sub = ap.add_subparsers(dest='cmd', required=True)
    p = sub.add_parser('info'); p.add_argument('--num', type=int, required=True)
    p = sub.add_parser('coverage'); p.add_argument('--num', type=int, required=True); p.add_argument('--out', required=True)
    p = sub.add_parser('stub'); p.add_argument('--num', type=int, required=True); p.add_argument('--out', required=True)
    p = sub.add_parser('fill-plan'); p.add_argument('--pack', required=True); p.add_argument('--num', type=int, default=None)
    p.add_argument('--copy', default='work.docx'); p.add_argument('--output', default='filled.docx'); p.add_argument('--out', required=True)
    p.add_argument('--update-pack', action='store_true', help='write fill.plan_file registration back into --pack (required for run_pipeline S5)')
    args = ap.parse_args(argv)
    if args.cmd == 'info':
        a = load_adapter(args.num)
        print(json.dumps({'template_num': a['template_num'], 'case': a['case'], 'fields': len(a['fields']),
                          'coverage': len(a['coverage']), 'review_status': a['review_status'],
                          'checkbox_fields': sum(1 for f in a['fields'] if f['content_type'] == 'checkbox'),
                          'manual_blocks': len(a.get('manual_blocks', []))}, ensure_ascii=False, indent=2))
        return 0
    if args.cmd == 'coverage':
        a = load_adapter(args.num)
        Path(args.out).write_text(json.dumps(coverage_for_pack(a), ensure_ascii=False, indent=2), encoding='utf-8')
        print(args.out)
        return 0
    if args.cmd == 'stub':
        a = load_adapter(args.num)
        Path(args.out).write_text(json.dumps(stub_for_adapter(a), ensure_ascii=False, indent=2), encoding='utf-8')
        print(args.out)
        return 0
    if args.cmd == 'fill-plan':
        pack = _load_pack(args.pack)
        num = args.num or pack.get('template', {}).get('num')
        if num is None:
            raise SystemExit('无法确定模板编号；请指定 --num')
        a = load_adapter(num)
        if a['sha256'] != pack.get('template', {}).get('sha256'):
            raise SystemExit('适配器模板 sha256 与交接包不一致；请重建 adapter 或重新路由模板')
        try:
            plan, info = build_fill_plan(pack, a, args.copy, args.output)
        except ValueError as exc:
            print(json.dumps({'stage': 'fill-plan', 'pass': False,
                              'error': 'fill-plan 校验失败：' + str(exc)}, ensure_ascii=False), file=sys.stderr)
            return 2
        Path(args.out).write_text(json.dumps(plan, ensure_ascii=False, indent=2), encoding='utf-8')
        if args.update_pack:
            register_fill_plan(args.pack, pack, args.out, info, a)
        print(json.dumps(info, ensure_ascii=False, indent=2))
        return 0
    return 0


if __name__ == '__main__':
    sys.exit(main())
