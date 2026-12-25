#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Stage gate validator for the handoff package.

Stages: draft -> precheck -> clean -> fill_pre -> filled -> final.
Every stage is cumulative. Non-zero exit means the stage gate is closed.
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
import postfill_audit
import token_guard
import legal_terms
import template_library as tl

PINNED = {'pipeline': '1.2.0', 'kai': '5.9.4', 'element_complaint_filler': '1.4.4', 'humanizer': '1.0.0'}
STAGES = ['draft', 'precheck', 'clean', 'fill_pre', 'filled', 'final']
STATUS = ['draft', 'precheck_passed', 'cleaned', 'filled', 'verified', 'blocked']
ROUND = ['draft', 'wording', 'facts', 'template']
EIGHT = {
    '1': '诉辩称与卷宗记载一致', '2': '诉讼主张与基础规范一致', '3': '诉讼证据与诉讼主张一致',
    '4': '诉讼争点与诉讼主张一致', '5': '认定事实与事实争点一致', '6': '法律理由与法律争点一致',
    '7': '主文与诉讼请求一致', '8': '引用条文与主文一致',
}
ALLOWED_DISPOSITION = {'mapped', 'not_applicable', 'pending_verification', 'not_in_template'}


def sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def _is_pattern_id(x):
    return isinstance(x, str) and x.isdigit() and 1 <= int(x) <= 24


def resolve_target(pack, target):
    """Return (obj, current_key, raw, current, kind)."""
    if target.startswith('element_map[') and target.endswith('].value'):
        eid = target[len('element_map['):-len('].value')]
        for e in pack.get('element_map', []):
            if e.get('id') == eid:
                return e, 'value', e.get('raw_value'), e.get('value'), 'element'
        raise KeyError(f'element_map 中不存在 {eid}')
    if target.startswith('document.sections[') and target.endswith('].text'):
        sid = target[len('document.sections['):-len('].text')]
        for s in pack.get('document', {}).get('sections', []):
            if s.get('id') == sid:
                return s, 'text', s.get('raw_text'), s.get('text'), 'document'
        raise KeyError(f'document.sections 中不存在 {sid}')
    raise ValueError(f'无法解析 target：{target}')


def prose_fields(pack):
    out = []
    if pack.get('mode') == 'element':
        for e in pack.get('element_map', []):
            if e.get('content_type') == 'prose' and e.get('status') == 'filled':
                out.append({
                    'kind': 'element', 'id': e.get('id'),
                    'target': f"element_map[{e.get('id')}].value",
                    'raw': e.get('raw_value'), 'value': e.get('value'), 'clean_id': e.get('clean_id'),
                })
    else:
        for s in pack.get('document', {}).get('sections', []):
            if (s.get('text') or '').strip():
                out.append({
                    'kind': 'document', 'id': s.get('id'),
                    'target': f"document.sections[{s.get('id')}].text",
                    'raw': s.get('raw_text'), 'value': s.get('text'), 'clean_id': s.get('clean_id'),
                })
    return out


def check_base(pack, errors):
    for k in ['schema_version', 'package_id', 'created_at', 'revision', 'source_versions', 'case',
              'content_source', 'mode', 'quality_gate', 'clean_records', 'status', 'delivery_level', 'evidence_ledger', 'legal_terms']:
        if k not in pack:
            errors.append(f'缺少顶层字段：{k}')
    if pack.get('schema_version') != '1.2.0':
        errors.append('schema_version 必须为 1.2.0')
    if pack.get('mode') not in ('element', 'traditional'):
        errors.append('mode 必须为 element 或 traditional')
    case = pack.get('case') or {}
    if case.get('mode') != pack.get('mode'):
        errors.append('case.mode 与顶层 mode 不一致')
    for k in ['name', 'cause_of_action', 'role']:
        if not (case.get(k) or '').strip():
            errors.append(f'case.{k} 为空')
    rev = pack.get('revision') or {}
    if rev.get('round') not in ROUND:
        errors.append('revision.round 非法')
    if not isinstance(rev.get('round_no'), int) or rev.get('round_no', 0) < 1:
        errors.append('revision.round_no 必须为正整数')
    sv = pack.get('source_versions') or {}
    for k, want in PINNED.items():
        if sv.get(k) != want:
            errors.append(f'source_versions.{k}={sv.get(k)!r}，固定版本应为 {want!r}')
    if pack.get('status') not in STATUS:
        errors.append('status 非法')
    if pack.get('delivery_level') not in ('internal', 'review', 'filing'):
        errors.append('delivery_level 必须为 internal/review/filing')
    if not isinstance(pack.get('evidence_ledger'), dict):
        errors.append('evidence_ledger 必须为对象')
    if not isinstance(pack.get('legal_terms'), list):
        errors.append('legal_terms 必须为数组')
    if not isinstance(pack.get('clean_records'), list):
        errors.append('clean_records 必须为数组')
    if not isinstance(pack.get('gaps', []), list):
        errors.append('gaps 必须为数组')
    terms = pack.get('protected_terms', [])
    if not isinstance(terms, list) or any(not isinstance(x, str) or not x for x in terms):
        errors.append('protected_terms 必须为非空字符串数组')
    if pack.get('party_info') is not None:
        try:
            import party_info as _pinfo
            _pinfo.normalize_info(pack['party_info'])
        except ValueError as exc:
            errors.append('party_info 非法：' + str(exc))


def check_template(pack, errors, warnings):
    if pack.get('mode') != 'element':
        return
    t = pack.get('template') or {}
    for k in ['num', 'case', 'file', 'sha256', 'matched_by']:
        if k not in t:
            errors.append(f'template 缺少字段：{k}')
    if t.get('matched_by') not in ('find_template', 'user_template'):
        errors.append('template.matched_by 非法')
    f = t.get('file')
    if not f:
        return
    p = Path(f) if Path(f).is_absolute() else ROOT / f
    if not p.exists():
        errors.append(f'模板文件不存在：{p}')
        return
    if sha256(p) != t.get('sha256'):
        errors.append('模板 sha256 与交接包不符（模板被改动或版本变化）')
    if t.get('matched_by') == 'find_template':
        rec = next((r for r in tl.list_templates() if r['num'] == t.get('num')), None)
        if rec is None:
            errors.append(f"官方索引中不存在序号 {t.get('num')}")
        else:
            if rec['case'] != t.get('case'):
                errors.append('template.case 与官方索引不一致')
            if not str(f).replace('\\', '/').endswith(rec['file']):
                errors.append('template.file 与官方索引不一致')
    if not t.get('labels_reviewed'):
        errors.append('template.labels_reviewed 必须为 true（须先阅读实际模板结构）')
    tmf = t.get('template_map_file')
    if not tmf:
        errors.append('template.template_map_file 缺失（须用 dump_template_map.py 生成实查结构）')
    else:
        mp = Path(tmf) if Path(tmf).is_absolute() else ROOT / tmf
        if not mp.exists():
            errors.append(f'模板结构 dump 不存在：{mp}')
    if pack.get('mode') == 'element' and t.get('matched_by') == 'find_template':
        cov = t.get('declared_coverage')
        if not isinstance(cov, list):
            errors.append('template.declared_coverage 缺失（须逐项交代官方索引要素去向）')
            return
        rec = next((r for r in tl.list_templates() if r['num'] == t.get('num')), None)
        if not rec:
            return
        declared = [(s['title'], it) for s in rec['sections'] for it in s['items']]
        seen = set()
        for c in cov:
            key = (c.get('section'), c.get('item'))
            if key not in set(declared):
                errors.append(f'declared_coverage 出现官方索引未声明的要素：{key}')
                continue
            seen.add(key)
            disp = c.get('disposition')
            if disp not in ALLOWED_DISPOSITION:
                errors.append(f'{key} 的 disposition 非法：{disp!r}')
            if disp == 'not_in_template' and not (c.get('note') or '').strip():
                errors.append(f'{key} 标为 not_in_template 但未写 note')
            eid = c.get('element_id')
            if disp == 'mapped':
                if not eid or not any(e.get('id') == eid for e in pack.get('element_map', [])):
                    errors.append(f'{key} 标为 mapped 但 element_id 不存在')
        missing = [k for k in declared if k not in seen]
        if missing:
            errors.append('declared_coverage 未覆盖以下官方要素：' + '；'.join(f'{a}/{b}' for a, b in missing[:8]) + (' …' if len(missing) > 8 else ''))


def check_elements(pack, errors, warnings):
    if pack.get('mode') != 'element':
        return
    em = pack.get('element_map')
    if not isinstance(em, list) or not em:
        errors.append('element_map 必须为非空数组')
        return
    ids = set()
    for i, e in enumerate(em):
        eid = e.get('id') or f'#{i}'
        if eid in ids:
            errors.append(f'element_map id 重复：{eid}')
        ids.add(eid)
        for k in ['section', 'item', 'template_ref', 'content_type', 'status', 'fill_action']:
            if k not in e:
                errors.append(f'{eid} 缺少字段：{k}')
        if not (e.get('section') or '').strip() or not (e.get('item') or '').strip():
            errors.append(f'{eid} 的 section/item 为空')
        ref = e.get('template_ref') or {}
        if not all(isinstance(ref.get(k), int) and ref.get(k) >= 0 for k in ('table', 'row', 'col')):
            errors.append(f'{eid} 的 template_ref 须含非负整数 table/row/col')
        ct, st = e.get('content_type'), e.get('status')
        if ct not in ('prose', 'structured', 'checkbox', 'not_applicable', 'pending_verification'):
            errors.append(f'{eid} content_type 非法：{ct!r}')
        if st not in ('filled', 'not_applicable', 'pending_verification'):
            errors.append(f'{eid} status 非法：{st!r}')
            continue
        val = e.get('value')
        if st == 'filled':
            if not isinstance(val, str) or not val.strip():
                errors.append(f'{eid} 为 filled 但 value 为空（不得静默留白）')
            elif val.strip() == '/' or val.strip().startswith('【待核实'):
                errors.append(f'{eid} 为 filled 但 value 是占位符')
            if ct == 'prose':
                if not (e.get('raw_value') or '').strip():
                    errors.append(f'{eid} 为 prose 但缺 raw_value（清洗前原文）')
            if ct == 'structured' and isinstance(val, str):
                if len(val) > 100 or '。' in val or '；' in val:
                    errors.append(f'{eid} 的 structured 值疑似叙述性文字；请改用 prose 并走 humanizer')
            if e.get('fill_action') == 'none':
                errors.append(f'{eid} 为 filled 但 fill_action=none')
        elif st == 'not_applicable':
            if ct != 'not_applicable':
                errors.append(f'{eid} 为 not_applicable 时 content_type 也须为 not_applicable')
            if (val or '').strip() != '/':
                errors.append(f'{eid} 为 not_applicable 时 value 必须为 "/"')
            if not (e.get('notes') or '').strip():
                errors.append(f'{eid} 为 not_applicable 但未写 notes 说明理由')
        elif st == 'pending_verification':
            if ct != 'pending_verification':
                errors.append(f'{eid} 为 pending_verification 时 content_type 也须为 pending_verification')
            if not isinstance(val, str) or not val.strip().startswith('【待核实'):
                errors.append(f'{eid} 为 pending_verification 时 value 须以【待核实…】标注')
            if not e.get('gap_id'):
                errors.append(f'{eid} 为 pending_verification 但未关联 gap_id')
        if ct == 'checkbox' and st == 'filled':
            if e.get('fill_action') not in ('tick_text', 'tick_text_all', 'tick_sym'):
                errors.append(f'{eid} 为 checkbox 但 fill_action 不是 tick_text/tick_text_all/tick_sym')


def check_gaps(pack, errors):
    gaps = pack.get('gaps', [])
    gids = set()
    for g in gaps:
        gid = g.get('id')
        if not gid:
            errors.append('gap 缺少 id')
            continue
        if gid in gids:
            errors.append(f'gap id 重复：{gid}')
        gids.add(gid)
        if g.get('status') not in ('open', 'resolved'):
            errors.append(f'{gid} status 非法')
        if g.get('status') == 'resolved' and not (g.get('resolution') or '').strip():
            errors.append(f'{gid} 已解决但 resolution 为空')
        for eid in g.get('element_ids', []) or []:
            if not any(e.get('id') == eid for e in pack.get('element_map', [])):
                errors.append(f'{gid} 引用了不存在的 element_id：{eid}')
    if pack.get('mode') == 'element':
        em_ids = {e.get('id') for e in pack.get('element_map', [])}
        for e in pack.get('element_map', []):
            if e.get('status') == 'pending_verification':
                gid = e.get('gap_id')
                if not gid or gid not in gids:
                    errors.append(f"{e.get('id')} 标为待核实但 gap_id 不存在")
    return gaps


def check_quality(pack, errors, require_pass=True):
    q = pack.get('quality_gate') or {}
    if q.get('status') not in ('pending', 'pass', 'fail'):
        errors.append('quality_gate.status 非法')
    if require_pass and q.get('status') != 'pass':
        errors.append('quality_gate 未通过（填充前必须先过八个一致、反自认、引用核验）')
        return
    eight = q.get('eight_consistency') or {}
    if eight.get('status') != 'pass' and require_pass:
        errors.append('八个一致未通过')
    items = eight.get('items') or []
    by_id = {str(x.get('id')): x for x in items}
    if require_pass:
        for i in range(1, 9):
            x = by_id.get(str(i))
            if not x:
                errors.append(f'八个一致缺少第 {i} 项')
            elif x.get('status') not in ('pass', 'na'):
                errors.append(f'八个一致第 {i} 项未通过：{x.get("status")}')
    anti = q.get('anti_self_admission') or {}
    if require_pass and anti.get('status') != 'pass':
        errors.append('反自认审查未通过')
    cites = q.get('citation_verification') or {}
    if require_pass and cites.get('status') != 'pass':
        errors.append('引用核验未通过')
    if require_pass and (cites.get('pending') or []):
        errors.append('引用核验仍有 pending 项')
    for c in cites.get('citations', []) or []:
        if not c.get('text') or not c.get('source'):
            errors.append(f'引用 {c.get("id", "?")} 缺 text 或 source')
        if require_pass and c.get('verified') is not True:
            errors.append(f'引用 {c.get("id", "?")} 未标记 verified=true')
    if require_pass:
        if not (q.get('checked_by') or '').strip():
            errors.append('quality_gate.checked_by 为空')
        if not (q.get('checked_at') or '').strip():
            errors.append('quality_gate.checked_at 为空')


def check_clean(pack, errors, require_complete):
    recs = pack.get('clean_records', []) or []
    by_id, by_target = {}, {}
    for r in recs:
        rid = r.get('id')
        if not rid:
            errors.append('clean_record 缺少 id')
            continue
        if rid in by_id:
            errors.append(f'clean_record id 重复：{rid}')
        by_id[rid] = r
        target = r.get('target')
        if target in by_target:
            errors.append(f'clean_record target 重复：{target}')
        by_target[target] = r
        for k in ['target', 'original', 'cleaned', 'changes', 'patterns_applied', 'confirmed', 'protected_tokens', 'diff']:
            if k not in r:
                errors.append(f'{rid} 缺字段：{k}')
        for pid in list(r.get('patterns_applied', []) or []) + list(r.get('exemptions', []) or []):
            if not _is_pattern_id(str(pid)):
                errors.append(f'{rid} 的痕迹类别编号非法：{pid!r}')
        if r.get('confirmed'):
            if not (r.get('confirmed_by') or '').strip() or not (r.get('confirmed_at') or '').strip():
                errors.append(f'{rid} 已确认但缺 confirmed_by/confirmed_at')
            if not r.get('protected_tokens', {}).get('unchanged'):
                errors.append(f'{rid} 的受保护符号有变化，却标记已确认')
        try:
            obj, key, raw, cur, kind = resolve_target(pack, target or '')
        except Exception as exc:
            errors.append(f'{rid} target 无法解析：{exc}')
            continue
        if kind == 'element':
            if r.get('original') != raw or r.get('cleaned') != cur:
                errors.append(f'{rid} 的 original/cleaned 与交接包字段不一致')
            if obj.get('content_type') != 'prose':
                errors.append(f'{rid} 指向的不是 prose 字段')
        else:
            if r.get('original') != raw or r.get('cleaned') != cur:
                errors.append(f'{rid} 的 original/cleaned 与 document 字段不一致')
        if r.get('confirmed'):
            chk = token_guard.compare(r.get('original', ''), r.get('cleaned', ''), pack.get('protected_terms') or [])
            if not chk['pass']:
                errors.append(f'{rid} 复算受保护符号不一致：' + json.dumps(chk['diff'], ensure_ascii=False))
        lt = legal_terms.check_record(pack.get('legal_terms') or [], target or '', r.get('original', ''), r.get('cleaned', ''))
        if not lt['pass']:
            errors.append(f'{rid} 法律术语锁未保留：' + json.dumps(lt['issues'], ensure_ascii=False))
        if require_complete or r.get('confirmed'):
            sr = r.get('semantic_review') or {}
            if not sr.get('confirmed') or sr.get('status') != 'pass':
                errors.append(f'{rid} 语义不变复核未确认（先 semantic_review.py confirm）')
            elif not (sr.get('reviewed_by') or '').strip() or not (sr.get('reviewed_at') or '').strip():
                errors.append(f'{rid} 语义不变复核缺 reviewed_by/reviewed_at')
        if r.get('changes') and not r.get('diff'):
            errors.append(f'{rid} 有改动但 diff 为空')
    if require_complete:
        for field in prose_fields(pack):
            cid = field.get('clean_id')
            if not cid:
                errors.append(f"{field['target']} 为叙述性文本但没有 humanizer 清洗记录")
                continue
            rec = by_id.get(cid)
            if not rec:
                errors.append(f"{field['target']} 引用的清洗记录 {cid} 不存在")
                continue
            if not rec.get('confirmed'):
                errors.append(f"{field['target']} 的清洗记录 {cid} 尚未经确认")
            if rec.get('target') != field['target']:
                errors.append(f"{field['target']} 的清洗记录 target 不一致")
            if rec.get('cleaned') != field['value']:
                errors.append(f"{field['target']} 的当前值不是清洗后的文本")
        for r in recs:
            if not r.get('confirmed'):
                errors.append(f"{r.get('id')} 尚未确认；清洗阶段不得保留未确认记录")
    return by_id


def check_fill(pack, errors, stage):
    if pack.get('mode') == 'traditional':
        doc = pack.get('document') or {}
        for k in ['format', 'sections']:
            if k not in doc:
                errors.append(f'document 缺少字段：{k}')
        secs = doc.get('sections') or []
        if not secs:
            errors.append('document.sections 为空')
        ids = set()
        for s in secs:
            sid = s.get('id')
            if not sid or sid in ids:
                errors.append(f'document section id 缺失或重复：{sid}')
            ids.add(sid)
            for k in ['title', 'raw_text', 'text', 'clean_id']:
                if k not in s:
                    errors.append(f'document section {sid} 缺少字段：{k}')
        if stage in ('filled', 'final'):
            out = doc.get('output_path')
            if not out or not Path(out).exists():
                errors.append('document.output_path 缺失或最终文件不存在')
            if not (doc.get('audit') or {}).get('status') == 'pass':
                errors.append('document.audit 未通过')
        return
    t = pack.get('template') or {}
    fill = pack.get('fill')
    if stage in ('fill_pre', 'filled', 'final'):
        if not isinstance(fill, dict):
            errors.append('fill 缺失（尚未生成填充计划/结果）')
            return
        plan = fill.get('plan_file')
        if not plan:
            errors.append('fill.plan_file 为空')
        else:
            pp = Path(plan) if Path(plan).is_absolute() else ROOT / plan
            if not pp.exists():
                errors.append(f'填充计划文件不存在：{pp}')
    if stage in ('filled', 'final'):
        if not isinstance(fill, dict):
            return
        if fill.get('fill_status') != 'pass':
            errors.append('fill.fill_status 未通过')
        if (fill.get('validation') or {}).get('status') != 'pass':
            errors.append('fill.validation 未通过')
        if (fill.get('structure_check') or {}).get('status') != 'pass':
            errors.append('fill.structure_check 未通过')
        if (fill.get('token_check') or {}).get('status') != 'pass':
            errors.append('fill.token_check 未通过')
        for k in ['template_sha256_before', 'template_sha256_after']:
            if fill.get(k) != t.get('sha256'):
                errors.append(f'fill.{k} 与模板 sha256 不一致')
        for k in ['output_docx', 'template_copy']:
            p = fill.get(k)
            if not p or not Path(p).exists():
                errors.append(f'fill.{k} 缺失或文件不存在')
        if stage == 'final':
            audit = fill.get('audit') or {}
            if audit.get('status') != 'pass':
                errors.append('fill.audit 未通过（终稿文本复核）')


def check_legal_terms_set(pack, errors, stage):
    terms = pack.get('legal_terms')
    if not isinstance(terms, list):
        errors.append('legal_terms 必须为数组')
        return
    if stage in ('precheck', 'clean', 'fill_pre', 'filled', 'final') and not terms:
        errors.append('legal_terms 为空：必须从 KAI 要件/诉请/证据中锁定至少一个法律术语')
    seen = set()
    for i, t in enumerate(terms):
        if not isinstance(t, dict) or not str(t.get('term') or '').strip():
            errors.append(f'legal_terms[{i}] 缺 term')
            continue
        if not (t.get('source') or '').strip():
            errors.append(f'legal_terms[{i}] 缺 source')
        if t['term'] in seen:
            errors.append(f'legal_terms 重复：{t["term"]}')
        seen.add(t['term'])


def check_evidence(pack, errors, stage):
    q = pack.get('quality_gate') or {}
    ev = q.get('evidence_checks')
    if not isinstance(ev, dict):
        errors.append('缺少 quality_gate.evidence_checks：先运行 evidence_gate.py --update-pack')
        return
    st = ev.get('status')
    if st not in ('pass', 'warn', 'fail'):
        errors.append(f'quality_gate.evidence_checks.status 非法：{st!r}')
        return
    if st == 'fail':
        errors.append('机器证据检查未通过（fail）：' + json.dumps(ev.get('failures', []), ensure_ascii=False)[:500])
    if not (ev.get('checked_at') or '').strip():
        errors.append('quality_gate.evidence_checks.checked_at 为空')
    if ev.get('delivery_level') != pack.get('delivery_level'):
        errors.append('evidence_checks.delivery_level 与顶层 delivery_level 不一致')
    if stage == 'final' and pack.get('delivery_level') == 'filing' and st != 'pass':
        errors.append('filing 级别要求机器证据检查 pass（当前 ' + str(st) + '）')


def build_receipt(pack, audit):
    q = pack.get('quality_gate') or {}
    ev = q.get('evidence_checks') or {}
    prose = prose_fields(pack)
    machine = {
        'evidence_checks': ev,
        'postfill_audit': audit,
        'humanizer_records': {'prose_fields': len(prose),
                              'with_clean_id': sum(1 for f in prose if f.get('clean_id'))},
        'clean_record_token_checks': all((r.get('protected_tokens') or {}).get('unchanged') for r in pack.get('clean_records', [])),
    }
    if pack.get('mode') == 'element':
        fill = pack.get('fill') or {}
        machine['template'] = {'file': (pack.get('template') or {}).get('file'),
                               'sha256': (pack.get('template') or {}).get('sha256'),
                               'source_unchanged': (audit or {}).get('template_integrity', {}).get('source_unchanged')}
        machine['fill_checks'] = {k: fill.get(k) for k in ('template_sha256_before', 'template_sha256_after', 'structure_check', 'token_check', 'validation', 'audit')}
    lawyer = {
        'eight_consistency': q.get('eight_consistency'),
        'anti_self_admission': q.get('anti_self_admission'),
        'citation_verification': q.get('citation_verification'),
        'checked_by': q.get('checked_by'),
        'checked_at': q.get('checked_at'),
    }
    return {
        'delivery_level': pack.get('delivery_level'),
        'generated_at': dt.datetime.now().astimezone().isoformat(timespec='seconds'),
        'machine_evidence': machine,
        'lawyer_judgment': lawyer,
        'delivery': pack.get('delivery'),
    }


def check_delivery(pack, errors, stage):
    if stage != 'final':
        return
    if (pack.get('status') != 'verified'):
        errors.append('终检阶段 status 必须为 verified（待验证声明）；未通过时应改为 blocked')
    d = pack.get('delivery') or {}
    if not d.get('ready'):
        errors.append('delivery.ready 不为 true')
    if not d.get('humanizer_gate'):
        errors.append('delivery.humanizer_gate 不为 true（文书产物必须经 humanizer）')
    out = d.get('output_path')
    if not out or not Path(out).exists():
        errors.append('delivery.output_path 缺失或最终文件不存在')
    open_gaps = [g.get('id') for g in pack.get('gaps', []) if g.get('status') == 'open']
    ack = set(d.get('acknowledged_gaps') or [])
    level = pack.get('delivery_level', 'internal')
    if level in ('review', 'filing'):
        if open_gaps:
            errors.append(f'{level} 级别不允许存在未解决缺口：' + ','.join(map(str, open_gaps)))
    elif open_gaps and not (d.get('gaps_acknowledged') and set(open_gaps) <= ack):
        errors.append('仍有未解决缺口，且未在 delivery.acknowledged_gaps 中明示确认：' + ','.join(map(str, open_gaps)))
    for g in pack.get('gaps', []):
        if g.get('status') == 'resolved':
            for eid in g.get('element_ids', []) or []:
                e = next((x for x in pack.get('element_map', []) if x.get('id') == eid), None)
                if e and e.get('status') == 'pending_verification':
                    errors.append(f'gap {g.get("id")} 已解决但 {eid} 仍为待核实，请回写结果')
    # independent final audit; skip when output is missing (already reported above)
    if pack.get('mode') == 'element':
        audit = (postfill_audit.audit_element(pack, out) if out and Path(out).exists()
                 else {'status': 'fail', 'failures': [{'problem': 'delivery output missing'}]})
    else:
        audit = postfill_audit.audit_traditional(pack)
    if audit.get('status') != 'pass':
        errors.append('独立终检未通过：' + json.dumps(audit, ensure_ascii=False)[:600])


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--pack', required=True)
    ap.add_argument('--stage', required=True, choices=STAGES)
    ap.add_argument('--out', default=None)
    args = ap.parse_args(argv)
    pack_path = Path(args.pack)
    try:
        pack = json.loads(pack_path.read_text(encoding='utf-8-sig'))
    except Exception as exc:
        print(json.dumps({'stage': args.stage, 'pass': False, 'errors': ['无法读取交接包：' + str(exc)]}, ensure_ascii=False, indent=2))
        return 1
    errors, warnings = [], []
    stage = args.stage
    idx = STAGES.index(stage)
    check_base(pack, errors)
    check_template(pack, errors, warnings)
    check_elements(pack, errors, warnings)
    gaps = check_gaps(pack, errors)
    if idx >= STAGES.index('precheck'):
        check_quality(pack, errors, require_pass=True)
        check_evidence(pack, errors, stage)
        check_legal_terms_set(pack, errors, stage)
    else:
        check_quality(pack, errors, require_pass=False)
    if idx >= STAGES.index('clean'):
        check_clean(pack, errors, require_complete=True)
    else:
        check_clean(pack, errors, require_complete=False)
    check_fill(pack, errors, stage)
    if idx >= STAGES.index('final'):
        check_delivery(pack, errors, stage)
    result = {'stage': stage, 'pass': not errors, 'errors': errors, 'warnings': warnings}
    if stage == 'final':
        try:
            if pack.get('mode') == 'element':
                out = (pack.get('delivery') or {}).get('output_path')
                audit = (postfill_audit.audit_element(pack, out) if out and Path(out).exists()
                         else {'status': 'fail', 'failures': [{'problem': 'delivery output missing'}]})
            else:
                audit = postfill_audit.audit_traditional(pack)
        except Exception as exc:
            audit = {'status': 'fail', 'error': str(exc)}
        if not errors:
            result['receipt'] = build_receipt(pack, audit)
    body = json.dumps(result, ensure_ascii=False, indent=2)
    if args.out:
        out_path = Path(args.out)
        if stage == 'final' and errors:
            # A failed final gate never writes the formal receipt path. Keep
            # the diagnostic result in a sibling failed report instead, and
            # move aside any older formal receipt at that path so it cannot
            # be mistaken for the result of this (failed) attempt.
            if out_path.exists():
                ts = dt.datetime.now().strftime('%Y%m%d-%H%M%S-%f')
                dest = out_path.with_name(out_path.stem + '.superseded-' + ts + out_path.suffix)
                n = 1
                while dest.exists():
                    dest = out_path.with_name(out_path.stem + '.superseded-' + ts + '-' + str(n) + out_path.suffix)
                    n += 1
                out_path.replace(dest)
            failed_path = out_path.with_name(out_path.stem + '.failed' + out_path.suffix)
            failed_path.write_text(body, encoding='utf-8')
        else:
            out_path.write_text(body, encoding='utf-8')
    print(body)
    return 0 if not errors else 1


if __name__ == '__main__':
    sys.exit(main())
