#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Preflight for the integrated element-complaint pipeline.

Checks: python and python-docx; the 67 official templates (md5 vs carrier)
and index; the three read-only source skills and their pinned versions.
"""
import argparse
import hashlib
import json
import os
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))
import template_library as tl

EXPECTED = {
    'kai': ('kai-5.9.4', '5.9.4'),
    'element_complaint_filler': ('element-complaint-filler-1.4.4', '1.4.4'),
    'humanizer': ('humanizer-1.0.0', '1.0.0'),
}


def _md5(p):
    return hashlib.md5(Path(p).read_bytes()).hexdigest()


def _frontmatter_version(path):
    text = Path(path).read_text(encoding='utf-8', errors='ignore')
    if not text.startswith('---'):
        return None
    fm = text.split('---', 2)[1]
    m = re.search(r'^version:\s*["\']?([^\s"\']+)', fm, re.M)
    return m.group(1) if m else None


def check_deps():
    errors, warnings = [], []
    py = sys.version_info
    if py < (3, 9):
        errors.append(f'Python >= 3.9 required, found {py.major}.{py.minor}')
    deps = {}
    for mod in ('docx', 'lxml'):
        try:
            __import__(mod)
            deps[mod] = True
        except Exception as exc:
            deps[mod] = False
            errors.append(f'missing python package: {mod} ({exc})')
    return {'python': f'{py.major}.{py.minor}.{py.micro}', 'executable': sys.executable, 'deps': deps}, errors, warnings


def check_templates():
    errors, warnings = [], []
    payload = ROOT / 'references' / 'templates-b64.json'
    assets = ROOT / 'assets'
    files = sorted(assets.glob('*.docx'))
    info = {'assets_count': len(files), 'official': 0, 'carrier': payload.exists()}
    if not files:
        errors.append('assets/*.docx 为空：请运行 scripts/restore_templates.py unpack')
    if payload.exists():
        data = json.loads(payload.read_text(encoding='utf-8-sig'))
        carrier = data.get('files', {})
        missing, bad = [], []
        for rel, meta in carrier.items():
            # Windows 生成的模板载体可能用反斜杠作为相对路径分隔符；macOS/Linux 必须规范化。
            norm_rel = rel.replace('\\', '/')
            p = ROOT / norm_rel
            if not p.exists():
                missing.append(rel)
            elif _md5(p) != meta.get('md5'):
                bad.append(rel)
        info['carrier_count'] = len(carrier)
        if missing:
            errors.append(f'模板缺失 {len(missing)} 个：' + '、'.join(missing[:5]))
        if bad:
            errors.append(f'模板 md5 不一致 {len(bad)} 个：' + '、'.join(bad[:5]))
    else:
        errors.append('references/templates-b64.json 缺失')
    problems = tl.check()
    if problems:
        errors.extend(problems)
    try:
        recs = tl.list_templates()
        info['official'] = len(recs)
        official_files = {r['file'] for r in recs}
        extra = [p.name for p in files if p.name not in official_files]
        if extra:
            errors.append('assets 含非官方模板（本技能仅保留 67 份官方模板）：' + '、'.join(extra))
        if len(files) != 67:
            errors.append(f'应保留 67 份官方模板，实际 {len(files)} 份')
        if payload.exists() and len(json.loads(payload.read_text(encoding='utf-8-sig')).get('files', {})) != len(files):
            errors.append('templates-b64.json 载体清单与 assets 数量不一致')
    except Exception as exc:
        errors.append(f'官方索引读取失败：{exc}')
    return info, errors, warnings


ADAPTER_NUMS = (2, 4, 14, 5, 15, 6)


def check_adapters():
    errors, warnings = [], []
    refs = ROOT / 'references'
    files = sorted(refs.glob('template-adapter-*.json'))
    info = {'count': len(files), 'items': []}
    got = set()
    for p in files:
        try:
            a = json.loads(p.read_text(encoding='utf-8-sig'))
            num = a.get('template_num')
            tpl = ROOT / a.get('template_file', '')
            item = {'num': num, 'file': p.name, 'review_status': a.get('review_status'),
                    'fields': len(a.get('fields', []))}
            if not tpl.exists():
                errors.append(f'{p.name}: template file missing')
            elif hashlib.sha256(tpl.read_bytes()).hexdigest() != a.get('sha256'):
                errors.append(f'{p.name}: adapter sha256 does not match template')
            if num in got:
                errors.append(f'duplicate adapter for template {num}')
            got.add(num)
            if a.get('review_status') == 'needs_review':
                warnings.append(f'{p.name}: review_status=needs_review')
            info['items'].append(item)
        except Exception as exc:
            errors.append(f'{p.name}: {exc}')
    missing = [n for n in ADAPTER_NUMS if n not in got]
    if missing:
        errors.append('missing high-frequency adapters for templates: ' + ', '.join(str(n) for n in missing))
    info['missing_required'] = missing
    return info, errors, warnings


def check_sources(skills_root):
    root = Path(skills_root)
    errors, warnings = [], []
    info = {}
    for key, (dirname, want) in EXPECTED.items():
        d = root / dirname
        item = {'dir': str(d), 'exists': d.exists(), 'expected': want}
        info[key] = item
        if not d.exists():
            errors.append(f'源技能目录不存在：{d}')
            continue
        skill = d / 'SKILL.md'
        meta = d / '_meta.json'
        item['skill_md'] = skill.exists()
        item['frontmatter_version'] = _frontmatter_version(skill) if skill.exists() else None
        if meta.exists():
            try:
                item['meta_version'] = json.loads(meta.read_text(encoding='utf-8-sig')).get('version')
            except Exception as exc:
                errors.append(f'{meta} 读取失败：{exc}')
        else:
            errors.append(f'缺少 {meta}')
        if item.get('meta_version') != want:
            errors.append(f'{dirname} _meta.version={item.get("meta_version")!r}，固定版本应为 {want!r}')
        if item.get('frontmatter_version') and item.get('frontmatter_version') != want:
            warnings.append(f'{dirname} frontmatter version={item["frontmatter_version"]!r} 与目录/_meta {want!r} 漂移（源技能只读，仅记录）')
    # required sub-skill files
    for rel in ('sub-skills/02_案情梳理和法律分析_SKILL.md', 'sub-skills/03_民事起诉状写作_SKILL.md',
                'references/八个一致文书质检.md', 'references/引用核验规范.md'):
        if not (root / 'kai-5.9.4' / rel).exists():
            errors.append(f'KAI 关键文件缺失：{rel}')
    return info, errors, warnings


def _default_skills_root():
    """Work copy lives at <project>/skill/<skill>; installed at <skills>/<skill>."""
    override = os.environ.get('ELEMENT_COMPLAINT_PIPELINE_SKILLS_ROOT', '').strip()
    if override:
        return override
    candidate = ROOT.parent
    if (candidate / 'kai-5.9.4').exists():
        return str(candidate)
    return str(Path.home() / '.dsh' / 'skills')


def check_evidence():
    """The 014 legal-verification receipts must travel with the installed skill."""
    errors, warnings = [], []
    base = ROOT / 'references' / 'legal-verification'
    info = {'dir': str(base), 'receipts': 0, 'files': 0, 'manifest': False}
    if not base.exists():
        errors.append('法条核验证据目录缺失：' + str(base))
        return info, errors, warnings
    receipts = sorted((base / '014_legal_receipts').glob('LR-014-*.json')) if (base / '014_legal_receipts').exists() else []
    info['receipts'] = len(receipts)
    if len(receipts) != 37:
        errors.append('法条核验凭证应为 37 份，实际 %d 份：%s' % (len(receipts), base))
    for rel in ('014_legal_inventory.json', '014_legal_inventory.md', '014_legal_receipt_map.json',
                '014_legal_validation_manual.txt', '014_legal_validation_skill.txt',
                '014_provider_status.txt', 'README.md', 'manifest.json'):
        if not (base / rel).exists():
            errors.append('法条核验证据文件缺失：' + rel)
    manifest_path = base / 'manifest.json'
    if manifest_path.exists():
        try:
            mf = json.loads(manifest_path.read_text(encoding='utf-8-sig'))
            info['manifest'] = True
            items = mf.get('files') or []
            info['files'] = len(items)
            if mf.get('receipt_count') != 37:
                errors.append('legal-verification manifest 的 receipt_count 不是 37')
            for item in items:
                rel = item.get('path')
                fp = base / rel
                if not rel or not fp.exists():
                    errors.append('legal-verification manifest 文件缺失：' + str(rel))
                elif hashlib.sha256(fp.read_bytes()).hexdigest() != item.get('sha256'):
                    errors.append('legal-verification sha256 不一致：' + str(rel))
        except Exception as exc:
            errors.append('legal-verification manifest 无法读取：' + str(exc))
    inv_path = base / '014_legal_inventory.json'
    if inv_path.exists():
        try:
            inv = json.loads(inv_path.read_text(encoding='utf-8-sig'))
            if inv.get('receipt_dir') != 'references/legal-verification/014_legal_receipts':
                errors.append('014_legal_inventory.json 的 receipt_dir 未指向技能内证据路径')
        except Exception as exc:
            errors.append('014_legal_inventory.json 无法读取：' + str(exc))
    # Runtime docs must not send an installed reader back to the project-only path.
    for rel in ('SKILL.md', 'references/retainer-templates.md', 'references/retainer-review.md',
                'references/retainer-templates.json'):
        p = ROOT / rel
        if p.exists() and 'validation/014_legal' in p.read_text(encoding='utf-8', errors='ignore'):
            errors.append('运行文档仍引用项目级法条核验路径：' + rel)
    return info, errors, warnings


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--skills-root', default=_default_skills_root(), help='folder containing the three source skills (or set ELEMENT_COMPLAINT_PIPELINE_SKILLS_ROOT)')
    ap.add_argument('--out', default=None)
    args = ap.parse_args(argv)
    errors, warnings = [], []
    deps, e, w = check_deps()
    errors += e; warnings += w
    templates, e, w = check_templates()
    errors += e; warnings += w
    adapters, e, w = check_adapters()
    errors += e; warnings += w
    sources, e, w = check_sources(args.skills_root)
    errors += e; warnings += w
    evidence, e, w = check_evidence()
    errors += e; warnings += w
    result = {
        'pipeline_version': '1.2.0',
        'pass': not errors,
        'deps': deps,
        'templates': templates,
        'adapters': adapters,
        'sources': sources,
        'evidence': evidence,
        'errors': errors,
        'warnings': warnings,
    }
    body = json.dumps(result, ensure_ascii=False, indent=2)
    if args.out:
        Path(args.out).write_text(body, encoding='utf-8')
    print(body)
    return 0 if not errors else 1


if __name__ == '__main__':
    sys.exit(main())
