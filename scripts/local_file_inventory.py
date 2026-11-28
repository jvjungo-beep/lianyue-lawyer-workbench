#!/usr/bin/env python3
"""Read-only local file metadata inventory. Never opens file contents or follows symlinks."""
from __future__ import annotations

import argparse
import collections
import datetime as dt
import json
import os
from pathlib import Path
import sys
import time

DEFAULT_ROOTS = [Path('/Users/jujun'), Path('/Volumes/external 4t')]
SKIP_NAMES = {
    '.git', '.svn', '.hg', 'node_modules', 'dist', 'build', '.next', '.nuxt', '.cache',
    '.venv', 'venv', '__pycache__', 'site-packages', 'target', 'coverage', '.turbo',
    'Library', 'Applications', 'System', 'private', 'usr', 'etc', 'var', 'dev', 'bin', 'sbin',
    '.ssh', '.aws', '.gnupg', '.keychain', '.credentials', 'credentials', 'secrets',
}
SKIP_EXTENSIONS = {'.key', '.pem', '.p12', '.pfx', '.kdbx', '.mobileprovision'}
LEGAL_TERMS = (
    '法院', '传票', '起诉', '答辩', '判决', '裁定', '仲裁', '证据', '合同', '律师', '案件',
    '卷宗', '委托', '开庭', '保全', '执行', '会见', '法律', '诉状', '代理词', '质证', '立案',
)
PROBE_EXTENSIONS = {'.pdf', '.docx', '.doc', '.wps', '.txt', '.md', '.png', '.jpg', '.jpeg', '.webp'}


def is_hidden_relative(root: Path, path: Path) -> bool:
    try:
        rel = path.relative_to(root)
    except ValueError:
        return False
    return any(part.startswith('.') for part in rel.parts)


def should_skip_dir(root: Path, path: Path) -> bool:
    if path.name in SKIP_NAMES or path.name.endswith('.app') or path.name.endswith('.framework'):
        return True
    return is_hidden_relative(root, path)


def should_skip_file(path: Path) -> bool:
    lower_name = path.name.lower()
    if lower_name in {'.env', '.env.local', 'id_rsa', 'id_ed25519', 'cookies.json'}:
        return True
    if lower_name.startswith('.env.') or path.suffix.lower() in SKIP_EXTENSIONS:
        return True
    return False


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument('--roots', nargs='*', type=Path, default=DEFAULT_ROOTS)
    parser.add_argument('--out', type=Path, required=True)
    parser.add_argument('--progress-every', type=int, default=10000)
    args = parser.parse_args()
    out = args.out.resolve()
    out.mkdir(parents=True, exist_ok=True)
    inventory_path = out / 'files.ndjson'
    legal_path = out / 'legal-candidates.ndjson'
    summary_path = out / 'summary.json'
    report_path = out / 'report.md'
    started = time.time()
    counts = collections.Counter()
    extensions = collections.Counter()
    roots_stats: dict[str, dict[str, int]] = {}
    errors: list[dict[str, str]] = []
    skipped_files = 0
    skipped_dirs = 0
    total_files = 0
    total_bytes = 0
    legal_files = 0

    with inventory_path.open('w', encoding='utf-8') as inventory, legal_path.open('w', encoding='utf-8') as legal:
        for root in args.roots:
            root = root.expanduser().resolve()
            root_stat = roots_stats.setdefault(str(root), {'files': 0, 'bytes': 0, 'legal_candidates': 0})
            if not root.exists() or not root.is_dir():
                errors.append({'root': str(root), 'error': '目录不存在或不可用'})
                continue
            stack = [root]
            while stack:
                directory = stack.pop()
                try:
                    with os.scandir(directory) as entries:
                        for entry in entries:
                            try:
                                path = Path(entry.path)
                                if entry.is_symlink():
                                    continue
                                if entry.is_dir(follow_symlinks=False):
                                    if should_skip_dir(root, path):
                                        skipped_dirs += 1
                                    else:
                                        stack.append(path)
                                    continue
                                if not entry.is_file(follow_symlinks=False):
                                    continue
                                if should_skip_file(path):
                                    skipped_files += 1
                                    continue
                                stat = entry.stat(follow_symlinks=False)
                                ext = path.suffix.lower() or '(无扩展名)'
                                record = {
                                    'path': str(path),
                                    'root': str(root),
                                    'ext': ext,
                                    'size': stat.st_size,
                                    'mtime': dt.datetime.fromtimestamp(stat.st_mtime).isoformat(timespec='seconds'),
                                }
                                inventory.write(json.dumps(record, ensure_ascii=False) + '\n')
                                total_files += 1
                                total_bytes += stat.st_size
                                counts[str(root)] += 1
                                root_stat['files'] += 1
                                root_stat['bytes'] += stat.st_size
                                extensions[ext] += 1
                                if ext in PROBE_EXTENSIONS and any(term in str(path) for term in LEGAL_TERMS):
                                    legal_files += 1
                                    root_stat['legal_candidates'] += 1
                                    legal.write(json.dumps(record, ensure_ascii=False) + '\n')
                                if total_files % args.progress_every == 0:
                                    print(f'progress files={total_files} legal={legal_files} elapsed={time.time()-started:.1f}s', flush=True)
                            except (OSError, PermissionError) as exc:
                                if len(errors) < 1000:
                                    errors.append({'path': str(entry.path), 'error': str(exc)})
                except (OSError, PermissionError) as exc:
                    if len(errors) < 1000:
                        errors.append({'path': str(directory), 'error': str(exc)})

    summary = {
        'schema_version': 1,
        'started_at': dt.datetime.fromtimestamp(started).isoformat(timespec='seconds'),
        'finished_at': dt.datetime.now().isoformat(timespec='seconds'),
        'duration_seconds': round(time.time() - started, 2),
        'mode': 'metadata_only_no_content_no_symlinks_no_upload',
        'roots': roots_stats,
        'total_files': total_files,
        'total_bytes': total_bytes,
        'legal_candidate_files': legal_files,
        'skipped_directories': skipped_dirs,
        'skipped_sensitive_files': skipped_files,
        'top_extensions': dict(extensions.most_common(30)),
        'error_count': len(errors),
        'errors': errors[:100],
        'inventory_file': str(inventory_path),
        'legal_candidates_file': str(legal_path),
    }
    summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding='utf-8')
    report = [
        '# 本机文件只读盘点报告',
        '',
        f"- 扫描文件：{total_files:,} 个",
        f"- 文件总大小：{total_bytes / 1024**3:.2f} GiB",
        f"- 法律相关候选：{legal_files:,} 个（仅按路径关键词与文件格式，不代表案件归属）",
        f"- 跳过目录：{skipped_dirs:,} 个；跳过敏感文件：{skipped_files:,} 个",
        f"- 读取异常：{len(errors):,} 项",
        f"- 用时：{summary['duration_seconds']} 秒",
        '',
        '本盘点只读取文件名、路径、扩展名、大小和修改时间；未读取正文、未计算全文哈希、未上传、未移动或修改原文件，也未跟随符号链接。系统目录、应用包、依赖缓存、隐藏配置、密钥和凭据目录被排除。',
        '',
        '## 扫描根目录',
        '',
        '| 根目录 | 文件数 | 大小 GiB | 法律候选 |',
        '| --- | ---: | ---: | ---: |',
    ]
    for root, stat in roots_stats.items():
        report.append(f"| {root} | {stat['files']:,} | {stat['bytes']/1024**3:.2f} | {stat['legal_candidates']:,} |")
    report.extend(['', '## 文件格式分布（前 20）', '', '| 格式 | 数量 |', '| --- | ---: |'])
    for ext, count in extensions.most_common(20):
        report.append(f'| {ext} | {count:,} |')
    report_path.write_text('\n'.join(report) + '\n', encoding='utf-8')
    print(json.dumps({'ok': True, 'total_files': total_files, 'legal_files': legal_files, 'errors': len(errors), 'summary': str(summary_path), 'report': str(report_path)}, ensure_ascii=False), flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
