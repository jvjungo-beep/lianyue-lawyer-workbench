#!/usr/bin/env python3
"""Render an aggregate-only case audit report without exposing matter names or file paths."""
from __future__ import annotations
import collections
import json
from pathlib import Path
import sys


def main() -> int:
    if len(sys.argv) != 4:
        raise SystemExit('Usage: render_case_audit_report.py <inventory-summary.json> <qwen-results.ndjson> <out.md>')
    inventory = json.loads(Path(sys.argv[1]).read_text(encoding='utf-8'))
    result_map = {}
    result_path = Path(sys.argv[2])
    if result_path.exists():
        for line in result_path.read_text(encoding='utf-8').splitlines():
            if not line.strip():
                continue
            row = json.loads(line)
            result_map[row.get('audit_id', '')] = row
    rows = list(result_map.values())
    errors = collections.Counter()
    scope_reviews = 0
    for row in rows:
        comparison = row.get('comparison') or {}
        if comparison.get('scope_review_required'):
            scope_reviews += 1
        if not row.get('ok'):
            message = str(row.get('error', ''))
            if 'upstream_invalid_api_key' in message or '尚未完成 OCR' in message or 'invalid_token' in message or '认证失败' in message:
                errors['扫描件 OCR 未完成（含 Key 失效）'] += 1
            elif '没有适合本轮抽样' in message:
                errors['无适合读取的材料'] += 1
            elif '没有可用文字内容' in message:
                errors['未提取到可用文字'] += 1
            else:
                errors['其他读取或模型错误'] += 1
    succeeded = sum(1 for row in rows if row.get('ok'))
    failed = len(rows) - succeeded
    report = [
        '# 本地案卷与千问实测报告',
        '',
        '## 范围与边界',
        '',
        '- 使用既有业务总控案件索引进行全量目录核验，并逐案抽取代表材料进行模型检查。',
        '- 全过程不归档、不建案、不修改原文件、不写入节点；模型输出仅作为审计建议。',
        '- 本报告只展示汇总，不列案件名称、当事人或真实文件路径。',
        '',
        '## 既有案卷目录',
        '',
        '| 指标 | 数量 |',
        '| --- | ---: |',
        f"| 索引目录 | {inventory.get('indexed_cases', 0):,} |",
        f"| 当前存在 | {inventory.get('existing_cases', 0):,} |",
        f"| 已失效路径 | {inventory.get('missing_cases', 0):,} |",
        f"| 含下级的项目／总目录 | {inventory.get('parent_or_group_directories', 0):,} |",
        f"| 案号冲突簇 | {inventory.get('index_clusters', 0):,} |",
        f"| 去重文件 | {inventory.get('unique_files_in_case_trees', 0):,} |",
        f"| 可读取格式引用 | {inventory.get('supported_file_references', 0):,} |",
        '',
        '## 千问处理结果',
        '',
        '| 指标 | 数量 |',
        '| --- | ---: |',
        f'| 已形成结果 | {len(rows):,} |',
        f'| 成功读取并形成结构化结果 | {succeeded:,} |',
        f'| 失败并留档 | {failed:,} |',
        f'| 需要核对案件范围／子事项 | {scope_reviews:,} |',
        '',
        '### 失败分类',
        '',
        '| 类型 | 数量 |',
        '| --- | ---: |',
    ]
    if errors:
        for label, count in errors.most_common():
            report.append(f'| {label} | {count:,} |')
    else:
        report.append('| 无 | 0 |')
    report.extend([
        '',
        '## 解释口径',
        '',
        '- “需要核对案件范围”不等于模型提取错误：旧目录可能混装子案、关联案件或不同审级，不能强行与父目录字段一致。',
        '- MinerU 网关在线不等于个人 Key 可用；只有真实解析成功才能视为扫描件链路通过。',
        '- 千问图片通道如返回“未收到图片”，不能计为视觉识别成功。',
        '',
    ])
    Path(sys.argv[3]).write_text('\n'.join(report), encoding='utf-8')
    print(json.dumps({'ok': True, 'results': len(rows), 'succeeded': succeeded, 'failed': failed, 'scope_reviews': scope_reviews, 'report': sys.argv[3]}, ensure_ascii=False))
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
