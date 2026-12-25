#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Restore a write_back snapshot (pack, record, optional KAI draft).

The manifest is verified before anything is overwritten. Source skills are
never part of a snapshot and are never touched by this tool.
"""
import argparse
import hashlib
import json
import shutil
import sys
from pathlib import Path


def _sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--snapshot', required=True, help='directory containing manifest.json')
    args = ap.parse_args(argv)
    base = Path(args.snapshot)
    manifest_path = base / 'manifest.json'
    if not manifest_path.exists():
        raise SystemExit(f'manifest not found: {manifest_path}')
    manifest = json.loads(manifest_path.read_text(encoding='utf-8-sig'))
    files = manifest.get('files', [])
    if not files:
        raise SystemExit('empty snapshot manifest')
    for f in files:
        src = base / f['backup_file']
        if not src.exists():
            raise SystemExit(f'backup file missing: {src}')
        if _sha(src) != f.get('sha256'):
            raise SystemExit(f'backup hash mismatch: {src}')
    for f in files:
        shutil.copy2(base / f['backup_file'], f['original_path'])
    print(json.dumps({'restored': [f['original_path'] for f in files],
                      'record_id': manifest.get('record_id')}, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    sys.exit(main())