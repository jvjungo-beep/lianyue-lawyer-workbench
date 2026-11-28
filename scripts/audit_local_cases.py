#!/usr/bin/env python3
"""Read-only audit of all matters listed in the existing business-control index."""
from __future__ import annotations
import collections
import datetime as dt
import json
import os
from pathlib import Path
import sys

SUPPORTED = {'.pdf', '.docx', '.doc', '.wps', '.txt', '.md', '.png', '.jpg', '.jpeg', '.webp'}
SKIP_DIRS = {'.git', 'node_modules', '.litigation_index', '.dsh-runtime', '__pycache__'}


def main() -> int:
    if len(sys.argv) != 3:
        raise SystemExit('Usage: audit_local_cases.py <case-index.json> <output-dir>')
    index_path = Path(sys.argv[1])
    out = Path(sys.argv[2]).resolve()
    out.mkdir(parents=True, exist_ok=True)
    index = json.loads(index_path.read_text(encoding='utf-8'))
    cases = index.get('cases', [])
    type_counts = collections.Counter()
    extension_counts = collections.Counter()
    errors = []
    audited = []
    unique_files = set()
    all_case_paths = [Path(case.get('path', '')) for case in cases]
    for position, case in enumerate(cases, 1):
        root = Path(case.get('path', ''))
        has_indexed_children = any(other != root and other.is_relative_to(root) for other in all_case_paths)
        record = {
            'audit_id': f'case_{position:04d}',
            'has_indexed_children': has_indexed_children,
            'path': str(root),
            'name': case.get('name', ''),
            'case_id': case.get('case_id') or case.get('uid') or '',
            'casenos': case.get('casenos') or [],
            'court': case.get('court') or '',
            'our': case.get('our') or [],
            'opp': case.get('opp') or [],
            'type': case.get('type') or '',
            'exists': False,
            'files': 0,
            'supported_files': 0,
            'bytes': 0,
            'documents': [],
        }
        type_counts[record['type'] or '未分类'] += 1
        if not root.is_dir():
            record['error'] = '目录不存在或不可用'
            errors.append({'audit_id': record['audit_id'], 'error': record['error']})
            audited.append(record)
            continue
        record['exists'] = True
        for directory, dirs, files in os.walk(root, followlinks=False):
            dirs[:] = [d for d in dirs if d not in SKIP_DIRS and not d.startswith('.')]
            for name in files:
                if name.startswith('.'):
                    continue
                file_path = Path(directory) / name
                try:
                    if file_path.is_symlink() or not file_path.is_file():
                        continue
                    stat = file_path.stat()
                except OSError as exc:
                    if len(errors) < 500:
                        errors.append({'path': str(file_path), 'error': str(exc)})
                    continue
                unique_files.add(str(file_path))
                record['files'] += 1
                record['bytes'] += stat.st_size
                ext = file_path.suffix.lower()
                extension_counts[ext or '(无扩展名)'] += 1
                if ext in SUPPORTED:
                    record['supported_files'] += 1
                    record['documents'].append({
                        'path': str(file_path),
                        'ext': ext,
                        'size': stat.st_size,
                        'mtime': dt.datetime.fromtimestamp(stat.st_mtime).isoformat(timespec='seconds')
                    })
        record['documents'].sort(key=lambda d: (d['mtime'], d['path']), reverse=True)
        audited.append(record)
        if position % 100 == 0:
            print(f'progress cases={position}/{len(cases)}', flush=True)

    with (out / 'cases.ndjson').open('w', encoding='utf-8') as handle:
        for record in audited:
            handle.write(json.dumps(record, ensure_ascii=False) + '\n')

    # Representative samples: available material, then recency; keep the set small for the first model pass.
    candidates = [r for r in audited if r['exists'] and r['supported_files'] > 0 and not r['has_indexed_children']]
    candidates.sort(key=lambda r: (r['supported_files'], r['documents'][0]['mtime']), reverse=True)
    samples = []
    for record in candidates[:8]:
        samples.append({
            **record,
            'documents': record['documents'][:3]
        })
    (out / 'sample-cases.json').write_text(json.dumps(samples, ensure_ascii=False, indent=2), encoding='utf-8')
    summary = {
        'schema_version': 1,
        'index_built_at': index.get('built_at'),
        'indexed_cases': len(cases),
        'existing_cases': sum(1 for r in audited if r['exists']),
        'missing_cases': sum(1 for r in audited if not r['exists']),
        'empty_existing_cases': sum(1 for r in audited if r['exists'] and r['supported_files'] == 0),
        'parent_or_group_directories': sum(1 for r in audited if r['has_indexed_children']),
        'unique_files_in_case_trees': len(unique_files),
        'supported_file_references': sum(r['supported_files'] for r in audited),
        'type_counts': dict(type_counts),
        'top_extensions': dict(extension_counts.most_common(25)),
        'index_clusters': len(index.get('clusters') or []),
        'errors': errors,
        'sample_count': len(samples),
        'mode': 'metadata_only_no_content_no_modification',
    }
    (out / 'summary.json').write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({k: summary[k] for k in ['indexed_cases', 'existing_cases', 'missing_cases', 'empty_existing_cases', 'unique_files_in_case_trees', 'supported_file_references', 'index_clusters', 'sample_count']}, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
