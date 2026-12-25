#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Execute a declarative fill plan against a safe copy of an official template.

Guarantees: the original template is never modified; only declared action
cells may change; value cells must match the handoff package; protected
tokens in each filled element must remain intact; structure (tables/rows/cols)
is unchanged. A report JSON is written for the final audit.
"""
import argparse
import copy
import hashlib
import json
import re
import shutil
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))
import fill_helpers as fh
import token_guard


def _sha(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


def _compact(s):
    return re.sub(r'\s+', '', s or '')


def _resolve_template(value, plan_dir):
    p = Path(value)
    if p.is_absolute():
        return p
    if str(value).replace('\\', '/').startswith('assets/'):
        return ROOT / value
    return plan_dir / value


def _cells_snapshot(doc):
    """Snapshot cell texts + grid shape + merge map.

    The merge map (coordinate -> first coordinate of the same tc) lets the
    structure check accept a ghost coordinate changing because its primary
    cell was filled, while still rejecting an actual merge/split change.
    """
    snap = {}
    grids = []
    primary = {}
    for ti, table in enumerate(doc.tables):
        grid = table._cells
        ncols = len(table.columns)
        grids.append((len(table.rows), ncols))
        first = {}
        for ri in range(len(table.rows)):
            for ci in range(ncols):
                cell = grid[ri * ncols + ci]
                key = (ti, ri, ci)
                snap[key] = cell.text
                tcid = id(cell._tc)
                if tcid not in first:
                    first[tcid] = key
                primary[key] = first[tcid]
    return snap, grids, primary


def _clear_preticks(doc):
    n = 0
    def walk_paragraphs(paras):
        nonlocal n
        for p in paras:
            for r in p.runs:
                if '☑' in r.text:
                    n += r.text.count('☑')
                    r.text = r.text.replace('☑', '□')
    walk_paragraphs(doc.paragraphs)
    seen = set()
    for table in doc.tables:
        for row in table.rows:
            for cell in row.cells:
                if id(cell._tc) in seen:
                    continue
                seen.add(id(cell._tc))
                walk_paragraphs(cell.paragraphs)
    return n


def _validate_cell_action(doc, action, pack):
    table = doc.tables[int(action['table'])]
    ri, ci = int(action['row']), int(action['col'])
    if not fh.is_unique_cell(table, ri, ci):
        raise ValueError(f"action {action.get('id')} targets a ghost/duplicate cell [{ri},{ci}]")
    return table.cell(ri, ci)


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--plan', required=True)
    ap.add_argument('--pack', required=True, help='handoff package to verify values/tokens and optionally update (required)')
    ap.add_argument('--update-pack', action='store_true')
    ap.add_argument('--report', default=None)
    args = ap.parse_args(argv)

    plan_path = Path(args.plan)
    plan = json.loads(plan_path.read_text(encoding='utf-8-sig'))
    plan_dir = plan_path.parent
    pack = None
    if args.pack:
        pack = json.loads(Path(args.pack).read_text(encoding='utf-8-sig'))
    tpl_value = plan.get('template', {}).get('file') or plan.get('template_file')
    if not tpl_value:
        raise SystemExit('plan.template.file is required')
    tpl_path = _resolve_template(tpl_value, plan_dir).resolve()
    if not tpl_path.exists():
        raise SystemExit(f'template not found: {tpl_path}')
    if pack is not None:
        want = pack.get('template', {}).get('sha256')
        got = _sha(tpl_path)
        if want and want != got:
            raise SystemExit('template sha256 does not match handoff package')
        plan_want = plan.get('template', {}).get('sha256')
        if plan_want and plan_want != got:
            raise SystemExit('template sha256 does not match fill plan')
    tpl_hash_before = _sha(tpl_path)
    copy_path = Path(plan.get('copy') or (plan_path.stem + '_working.docx'))
    out_path = Path(plan.get('output') or (plan_path.stem + '_filled.docx'))
    if not copy_path.is_absolute():
        copy_path = plan_dir / copy_path
    if not out_path.is_absolute():
        out_path = plan_dir / out_path
    copy_path = copy_path.resolve()
    out_path = out_path.resolve()
    if copy_path == tpl_path or out_path == tpl_path:
        raise SystemExit('refusing to write over the original template')
    copy_path.parent.mkdir(parents=True, exist_ok=True)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    from docx import Document
    shutil.copy2(tpl_path, copy_path)
    doc = Document(str(copy_path))
    style = fh.discover_template_style(str(copy_path))
    if not style.get('font_name') or ';' in style['font_name']:
        raise SystemExit(f"template style discovery failed: {style}")
    fh.FONT_NAME = style['font_name']
    fh.TABLE_TEXT_STYLE = style['style_id']

    pretick_cleared = 0
    if plan.get('pretick_policy', 'clear_all') == 'clear_all':
        pretick_cleared = _clear_preticks(doc)

    actions = plan.get('actions') or []
    if not actions:
        raise SystemExit('fill plan has no actions')
    if pack is not None:
        covered_ids = {a.get('element_id') for a in actions if a.get('element_id')}
        missing = [e.get('id') for e in pack.get('element_map', [])
                   if e.get('fill_action') != 'none' and e.get('id') not in covered_ids]
        if missing:
            raise SystemExit('fill plan 未覆盖以下交接包要素（不得静默留白）：' + ', '.join(missing))
    results = []
    token_failures = []
    value_failures = []
    targeted = set()
    # Declared structural expansion (e.g. cloned agent rows) runs first; the
    # snapshot baseline for the unexpected-change check is taken after it.
    structural = [a for a in actions if a.get('action') == 'clone_row']
    fill_actions = [a for a in actions if a.get('action') != 'clone_row']
    for a in structural:
        aid = a.get('id', '?')
        try:
            t = int(a['table'])
            source_row = int(a['source_row'])
            insert_after_row = int(a['insert_after_row'])
            table = doc.tables[t]
            if source_row < 0 or source_row >= len(table.rows):
                raise ValueError('source_row out of range')
            if insert_after_row < 0 or insert_after_row >= len(table.rows):
                raise ValueError('insert_after_row out of range')
            new_tr = copy.deepcopy(table.rows[source_row]._tr)
            table.rows[insert_after_row]._tr.addnext(new_tr)
            results.append({'id': aid, 'ok': True, 'action': 'clone_row', 'table': t,
                            'source_row': source_row, 'insert_after_row': insert_after_row})
        except Exception as exc:
            raise SystemExit(f'fill action {aid} failed: clone_row: {exc}')
    before_snap, before_grids, before_primary = _cells_snapshot(doc)
    for a in fill_actions:
        aid = a.get('id', '?')
        try:
            cell = _validate_cell_action(doc, a, pack)
            targeted.add((int(a['table']), int(a['row']), int(a['col'])))
            kind = a.get('action')
            eid = a.get('element_id')
            element = None
            if pack is not None and eid:
                element = next((e for e in pack.get('element_map', []) if e.get('id') == eid), None)
                if element is None:
                    raise ValueError(f'element_id {eid} not found in pack')
            if kind == 'replace_run':
                find, value = a.get('find'), a.get('value')
                if find is None or value is None:
                    raise ValueError('replace_run needs find and value')
                if find not in cell.text:
                    raise ValueError(f'find text not present: {find!r}')
                if not fh.cell_replace(cell, find, value):
                    raise ValueError('cell_replace returned False (text split across runs?)')
            elif kind == 'replace_para':
                find, value = a.get('find'), a.get('value')
                if find is None or value is None:
                    raise ValueError('replace_para needs find and value')
                if not fh.cell_replace_para(cell, find, value):
                    raise ValueError(f'paragraph with keyword not found: {find!r}')
            elif kind == 'set_cell':
                lines = a.get('lines')
                if lines is None:
                    lines = [str(a.get('value', ''))]
                if 'expected_before' not in a:
                    raise ValueError('set_cell requires expected_before for safety')
                if cell.text != a.get('expected_before'):
                    raise ValueError('set_cell expected_before does not match actual cell text')
                fh.cell_set(cell, lines)
                fh.ensure_font(cell, style['font_name'], style['style_id'])
            elif kind == 'tick_text':
                if not fh.cell_tick(cell, a.get('label', '')):
                    raise ValueError(f"tick_text failed for label {a.get('label')!r}")
            elif kind == 'tick_text_all':
                if not fh.cell_tick_all(cell, a.get('label', '')):
                    raise ValueError(f"tick_text_all failed for label {a.get('label')!r}")
            elif kind == 'tick_sym':
                if not fh.tick_sym(cell, a.get('label', ''), a.get('count', 1)):
                    raise ValueError(f"tick_sym failed for label {a.get('label')!r}")
            elif kind == 'skip':
                fh.cell_skip(cell)
            else:
                raise ValueError(f'unsupported action: {kind}')
            results.append({'id': aid, 'ok': True})
        except Exception as exc:
            results.append({'id': aid, 'ok': False, 'error': str(exc)})
            raise SystemExit(f'fill action {aid} failed: {exc}')

    # Element-level verification happens after ALL actions: one element may
    # require several actions (e.g. two labeled paragraphs in the same cell).
    if pack is not None:
        for e in pack.get('element_map', []):
            if e.get('status') != 'filled' or e.get('content_type') == 'checkbox':
                continue
            ref = e.get('template_ref') or {}
            try:
                cell = doc.tables[int(ref['table'])].cell(int(ref['row']), int(ref['col']))
            except Exception as exc:
                value_failures.append({'element_id': e.get('id'), 'problem': 'bad template_ref: ' + str(exc)})
                continue
            val = e.get('value')
            if val not in (None, '', '/'):
                if _compact(val) not in _compact(cell.text):
                    value_failures.append({'element_id': e.get('id'),
                                           'problem': 'element value not present in filled cell'})
                chk = token_guard.covered(val, cell.text, pack.get('protected_terms') or [])
                if not chk['pass']:
                    token_failures.append({'element_id': e.get('id'), 'missing': chk['missing']})

    doc.save(str(copy_path))
    if out_path != copy_path:
        shutil.copy2(copy_path, out_path)
    tpl_hash_after = _sha(tpl_path)
    if tpl_hash_after != tpl_hash_before:
        raise SystemExit('original template hash changed during fill; aborting')

    after_doc = Document(str(copy_path))
    after_snap, after_grids, after_primary = _cells_snapshot(after_doc)
    if before_grids != after_grids:
        raise SystemExit('table grid structure changed; aborting delivery')
    if before_primary != after_primary:
        raise SystemExit('table merge structure changed; aborting delivery')
    changed = set()
    unexpected = []
    for key, old in before_snap.items():
        new = after_snap.get(key)
        if new is None:
            unexpected.append({'cell': list(key), 'problem': 'missing after fill'})
            continue
        if new != old:
            prim = after_primary[key]
            changed.add(prim)
            if prim not in targeted and key not in targeted:
                unexpected.append({'cell': list(key), 'problem': 'changed without a declared action'})
    changed = sorted(changed)
    if unexpected:
        report = {'status': 'fail', 'unexpected_changes': unexpected,
                  'changed_cells': [list(x) for x in changed]}
        if args.report:
            Path(args.report).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
        raise SystemExit('unexpected template changes: ' + json.dumps(unexpected, ensure_ascii=False))
    if token_failures or value_failures:
        report = {'status': 'fail', 'token_failures': token_failures, 'value_failures': value_failures}
        if args.report:
            Path(args.report).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
        raise SystemExit('value/token verification failed: ' + json.dumps(report, ensure_ascii=False))

    warnings = fh.validate_output(str(copy_path))
    report = {
        'schema_version': '1.0.0',
        'status': 'pass',
        'plan_file': str(plan_path.resolve()),
        'output_docx': str(out_path),
        'template_copy': str(copy_path),
        'template_sha256_before': tpl_hash_before,
        'template_sha256_after': tpl_hash_after,
        'style': style,
        'pretick_cleared': pretick_cleared,
        'actions': results,
        'structure_check': {
            'status': 'pass',
            'tables': len(after_doc.tables),
            'grids': after_grids,
            'changed_cells': [list(x) for x in changed],
        },
        'validation': {'status': 'pass', 'warnings': warnings},
        'token_check': {'status': 'pass' if not token_failures else 'fail', 'failures': token_failures},
    }
    if args.report:
        Path(args.report).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    if pack is not None and args.update_pack:
        old_fill = pack.get('fill') if isinstance(pack.get('fill'), dict) else {}
        pack['fill'] = {
            'plan_file': str(plan_path.resolve()),
            'output_docx': str(out_path),
            'template_copy': str(copy_path),
            'template_sha256_before': tpl_hash_before,
            'template_sha256_after': tpl_hash_after,
            'style': style,
            'pretick_cleared': pretick_cleared,
            'fill_status': 'pass',
            'validation': {'status': 'pass', 'warnings': warnings},
            'structure_check': report['structure_check'],
            'token_check': report['token_check'],
            'audit': {'status': 'pending', 'residual_ai_tells': []},
        }
        for k in ('plan_source', 'adapter', 'plan_generated_at', 'plan_sha256'):
            if old_fill.get(k):
                pack['fill'][k] = old_fill[k]
        pack['status'] = 'filled'
        if isinstance(pack.get('delivery'), dict) and pack['delivery'].get('ready'):
            pack['delivery']['ready'] = False
        Path(args.pack).write_text(json.dumps(pack, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    sys.exit(main())
