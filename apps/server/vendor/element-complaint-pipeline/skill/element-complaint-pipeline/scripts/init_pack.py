#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Bootstrap a handoff package for one case.

Creates the pipeline folder, routes the official template by cause of action
(or takes a user-supplied template), dumps the actual template
structure, and writes a coverage skeleton plus a draft handoff package.
It never modifies source skills or template assets.
"""
import argparse
import datetime as dt
import hashlib
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))
import dump_template_map
import route_template
import adapter as adapter_mod


EIGHT_NAMES = {
    '1': '诉辩称与卷宗记载一致', '2': '诉讼主张与基础规范一致', '3': '诉讼证据与诉讼主张一致',
    '4': '诉讼争点与诉讼主张一致', '5': '认定事实与事实争点一致', '6': '法律理由与法律争点一致',
    '7': '主文与诉讼请求一致', '8': '引用条文与主文一致',
}


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--case-dir', required=True)
    ap.add_argument('--case-name', required=True)
    ap.add_argument('--cause', required=True)
    ap.add_argument('--role', default='原告')
    ap.add_argument('--document-type', default='民事起诉状')
    ap.add_argument('--court', default='')
    ap.add_argument('--mode', choices=('element', 'traditional'), default='element')
    ap.add_argument('--kai-module', default='03')
    ap.add_argument('--kai-draft', default='')
    ap.add_argument('--template-file', default='', help='user-supplied template; bypasses cause routing')
    ap.add_argument('--no-adapter', action='store_true', help='do not use a reviewed template adapter')
    ap.add_argument('--pipeline-dir', default='')
    ap.add_argument('--delivery-level', choices=('internal', 'review', 'filing'), default='internal')
    ap.add_argument('--party-info', default='', help='JSON 文件：预置当事人/代理人信息（element 模式）')
    ap.add_argument('--force', action='store_true')
    args = ap.parse_args(argv)

    case_dir = Path(args.case_dir).resolve()
    pipeline_dir = Path(args.pipeline_dir) if args.pipeline_dir else case_dir / '工作底稿' / '要素式流水线'
    pipeline_dir = pipeline_dir.resolve()
    pipeline_dir.mkdir(parents=True, exist_ok=True)
    pack_path = pipeline_dir / 'handoff.json'
    if pack_path.exists() and not args.force:
        raise SystemExit(f'交接包已存在：{pack_path}（用 --force 覆盖，或换 pipeline-dir）')

    now = dt.datetime.now().astimezone().isoformat(timespec='seconds')
    pack = {
        'schema_version': '1.2.0',
        'package_id': f"{args.case_name}-{dt.datetime.now().strftime('%Y%m%d-%H%M%S')}",
        'created_at': now,
        'revision': {'round': 'draft', 'round_no': 1, 'trigger': '首次起草', 'parent_package_id': None},
        'source_versions': {'pipeline': '1.2.0', 'kai': '5.9.4',
                            'element_complaint_filler': '1.4.4', 'humanizer': '1.0.0'},
        'delivery_level': args.delivery_level,
        'case': {
            'name': args.case_name, 'case_dir': str(case_dir),
            'cause_of_action': args.cause, 'document_type': args.document_type,
            'role': args.role, 'court': args.court, 'mode': args.mode,
        },
        'content_source': {
            'kai_module': args.kai_module,
            'kai_case_record': str(case_dir / '办案记录.md'),
            'kai_draft': args.kai_draft,
            'kai_artifacts': [],
            'note': 'KAI 为内容唯一真源；填入本包的文字必须能回溯到 KAI 底稿。',
        },
        'protected_terms': [],
        'quality_gate': {
            'status': 'pending',
            'eight_consistency': {'status': 'pending', 'items': [
                {'id': i, 'name': name, 'status': 'pending', 'note': ''} for i, name in EIGHT_NAMES.items()] },
            'anti_self_admission': {'status': 'pending', 'removed': [], 'retained': [], 'note': ''},
            'citation_verification': {'status': 'pending', 'citations': [], 'pending': []},
            'evidence_checks': {'status': 'pending'},
            'checked_by': '', 'checked_at': '',
        },
        'legal_terms': [],
        'evidence_ledger': {
            'evidence_catalog': [], 'amount_ledger': [], 'amount_total': None,
            'date_ledger': [], 'chronology': [],
        },
        'clean_records': [],
        'gaps': [],
        'status': 'draft',
    }

    if args.mode == 'element':
        map_path = pipeline_dir / 'template-map.json'
        if args.template_file:
            raw = Path(args.template_file)
            if raw.is_absolute():
                tpl_path = raw
            elif str(args.template_file).replace('\\', '/').startswith('assets/'):
                tpl_path = ROOT / raw
            else:
                tpl_path = Path.cwd() / raw
            tpl_path = tpl_path.resolve()
            if not tpl_path.exists():
                raise SystemExit(f'模板文件不存在：{tpl_path}')
            rec = {
                'num': None,
                'case': tpl_path.stem,
                'area': '用户提供模板',
                'file': str(tpl_path),
                'sha256': hashlib.sha256(tpl_path.read_bytes()).hexdigest(),
                'matched_by': 'user_template',
                'sections': [],
                'abs_path': str(tpl_path),
            }
        else:
            try:
                rec = route_template.route_by_cause(args.cause)
            except KeyError as exc:
                raise SystemExit(f'模板路由失败：{exc}')
        data = dump_template_map.dump(rec['abs_path'])
        map_path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding='utf-8')
        coverage = route_template.coverage_skeleton(rec.get('sections', []))
        adapter_file = None
        stub_path = None
        labels_reviewed = False
        if rec.get('num') and not args.no_adapter and adapter_mod.adapter_path(rec['num']).exists():
            a = adapter_mod.load_adapter(rec['num'])
            if a.get('sha256') != rec.get('sha256'):
                raise SystemExit('适配器模板 sha256 与已路由模板不一致；请重建适配器')
            coverage = adapter_mod.coverage_for_pack(a)
            labels_reviewed = a.get('review_status') == 'reviewed'
            stub_path = pipeline_dir / 'adapter-element-stub.json'
            stub_path.write_text(json.dumps(adapter_mod.stub_for_adapter(a), ensure_ascii=False, indent=2), encoding='utf-8')
            adapter_file = 'references/' + adapter_mod.adapter_path(rec['num']).name
        pack['template'] = {
            'num': rec['num'], 'case': rec['case'], 'file': rec['file'], 'sha256': rec['sha256'],
            'matched_by': rec['matched_by'],
            'template_map_file': str(map_path), 'labels_reviewed': labels_reviewed,
            'sections': rec.get('sections', []), 'declared_coverage': coverage,
        }
        if adapter_file:
            pack['template']['adapter_file'] = adapter_file
        if stub_path:
            pack['template']['adapter_stub_file'] = str(stub_path)
        pack['element_map'] = []
        pack['mode'] = 'element'
    else:
        pack['mode'] = 'traditional'
        pack['template'] = None
        pack['element_map'] = []
        pack['document'] = {'format': 'markdown', 'output_path': '', 'sections': [], 'audit': {'status': 'pending'}}

    if args.party_info:
        if args.mode != 'element':
            raise SystemExit('--party-info 仅用于 element 模式')
        import party_info as party_mod
        try:
            info = party_mod.normalize_info(json.loads(Path(args.party_info).read_text(encoding='utf-8-sig')))
        except (OSError, ValueError, json.JSONDecodeError) as exc:
            raise SystemExit('party_info 校验失败：' + str(exc))
        pack['party_info'] = info

    pack_path.write_text(json.dumps(pack, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'pack': str(pack_path),
                      'template_map': str(pipeline_dir / 'template-map.json') if args.mode == 'element' else None,
                      'adapter': pack.get('template', {}).get('adapter_file') if args.mode == 'element' else None,
                      'adapter_stub': pack.get('template', {}).get('adapter_stub_file') if args.mode == 'element' else None,
                      'coverage_items': len(pack.get('template', {}).get('declared_coverage', [])) if args.mode == 'element' else 0},
                     ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    sys.exit(main())
