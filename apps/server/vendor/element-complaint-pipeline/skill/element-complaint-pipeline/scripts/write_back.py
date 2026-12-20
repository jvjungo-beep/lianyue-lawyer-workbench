#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Apply only confirmed humanizer records back into the handoff package and
optionally into the KAI working draft.

Before writing, a snapshot of the pack, the record and the KAI draft is made
under <pack dir>/.writeback-backups/<timestamp>-<record id>/. The snapshot
can be restored with rollback_write.py. A manifest records hashes and paths.
"""
import argparse
import datetime as dt
import hashlib
import json
import shutil
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import token_guard


def _sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def _field(pack, target):
    if target.startswith('element_map[') and target.endswith('].value'):
        eid = target[len('element_map['):-len('].value')]
        for e in pack.get('element_map', []):
            if e.get('id') == eid:
                return e, 'value', e.get('raw_value'), e.get('value')
        raise KeyError(f'element not found: {eid}')
    if target.startswith('document.sections[') and target.endswith('].text'):
        sid = target[len('document.sections['):-len('].text')]
        for s in pack.get('document', {}).get('sections', []):
            if s.get('id') == sid:
                return s, 'text', s.get('raw_text'), s.get('text')
        raise KeyError(f'document section not found: {sid}')
    raise ValueError(f'unsupported target: {target}')


def make_snapshot(pack_path, record_path, kai_draft_path, record_id):
    ts = dt.datetime.now().strftime('%Y%m%d-%H%M%S-%f')
    base = pack_path.parent / '.writeback-backups' / f'{ts}-{record_id}'
    base.mkdir(parents=True, exist_ok=False)
    items = [('pack', pack_path, 'pack.json'), ('record', Path(record_path), 'record.json')]
    if kai_draft_path:
        items.append(('kai_draft', Path(kai_draft_path), 'kai-draft.md'))
    files = []
    for kind, src, name in items:
        src = Path(src)
        if not src.exists():
            raise SystemExit(f'snapshot source missing: {src}')
        dest = base / name
        shutil.copy2(src, dest)
        files.append({'kind': kind, 'original_path': str(src.resolve()), 'backup_file': name,
                      'sha256': _sha(src)})
    manifest = {
        'schema_version': '1.0',
        'created_at': dt.datetime.now().astimezone().isoformat(timespec='seconds'),
        'record_id': record_id,
        'files': files,
    }
    (base / 'manifest.json').write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf-8')
    return base, manifest


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--pack', required=True)
    ap.add_argument('--record', required=True)
    ap.add_argument('--kai-draft', default=None, help='KAI working draft markdown to update in place')
    ap.add_argument('--allow-multiple', action='store_true')
    args = ap.parse_args(argv)

    pack_path = Path(args.pack)
    pack = json.loads(pack_path.read_text(encoding='utf-8-sig'))
    rec_path = Path(args.record)
    rec = json.loads(rec_path.read_text(encoding='utf-8-sig'))
    if not rec.get('confirmed'):
        raise SystemExit('record is not confirmed; ask the user to confirm before write-back')
    if not rec.get('protected_tokens', {}).get('unchanged'):
        raise SystemExit('protected tokens changed; write-back refused')
    if not (rec.get('legal_terms') or {}).get('pass'):
        raise SystemExit('legal term lock failed; write-back refused')
    if not (rec.get('semantic_review') or {}).get('confirmed'):
        raise SystemExit('semantic review not confirmed; write-back refused')
    check = token_guard.compare(rec.get('original', ''), rec.get('cleaned', ''),
                                pack.get('protected_terms') or [])
    if not check['pass']:
        raise SystemExit('re-check failed: ' + json.dumps(check['diff'], ensure_ascii=False))

    container, key, raw, _current = _field(pack, rec.get('target', ''))
    if raw is not None and raw != rec.get('original'):
        raise SystemExit('record.original does not match field raw value; rebuild the record')

    draft_text = None
    kd = None
    if args.kai_draft:
        kd = Path(args.kai_draft)
        draft_text = kd.read_text(encoding='utf-8-sig')
        n = draft_text.count(rec.get('original', ''))
        if n == 0:
            raise SystemExit('original text not found in KAI draft; aborting before snapshot/write')
        if n > 1 and not args.allow_multiple:
            raise SystemExit(f'original text found {n} times in KAI draft; pass --allow-multiple or narrow the text')

    snapshot_dir, manifest = make_snapshot(pack_path, rec_path, args.kai_draft, rec.get('id'))

    container[key] = rec.get('cleaned', '')
    container['clean_id'] = rec.get('id')
    recs = pack.setdefault('clean_records', [])
    recs = [r for r in recs if r.get('id') != rec.get('id')]
    recs.append(rec)
    pack['clean_records'] = recs
    pack.setdefault('writeback_history', []).append({
        'record_id': rec.get('id'), 'target': rec.get('target'),
        'at': dt.datetime.now().astimezone().isoformat(timespec='seconds'),
        'snapshot_dir': str(snapshot_dir), 'snapshot_files': manifest['files'],
        'kai_draft_updated': bool(args.kai_draft),
    })
    if args.kai_draft:
        kd.write_text(draft_text.replace(rec.get('original', ''), rec.get('cleaned', '')), encoding='utf-8')
    pack_path.write_text(json.dumps(pack, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'applied': rec.get('id'), 'target': rec.get('target'),
                      'kai_draft_updated': bool(args.kai_draft),
                      'snapshot_dir': str(snapshot_dir)}, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    sys.exit(main())