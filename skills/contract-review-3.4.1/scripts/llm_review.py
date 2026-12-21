#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""LLM-first contract review protocol, deterministic evidence validation and writeback.

The model reads the contract and performs the substantive review/drafting. This
module never invokes a model itself: `prompt` builds the guided task for the host
model, and `review` validates the model's structured draft against the DOCX blocks
before reusing the existing revision_plan/docx_redliner gates for real tracked
changes. Deterministic checks locate evidence and enforce document integrity; they
do not replace legal reasoning.
"""
import argparse
import json
import re
import sys
import tempfile
from datetime import datetime
from pathlib import Path

from document_model import load_docx, text_hash, file_hash
from privacy import sanitize
from revision_plan import build_revision_plan, find_append_anchor
from safe_io import publish_bundle, write_text

VERSION = '3.4.1'
PROTOCOL_VERSION = 'llm-review/1.0'
ROOT = Path(__file__).resolve().parents[1]
PROTOCOL_PATH = ROOT / 'references' / 'llm_review_protocol.md'
ROLES = ('甲方', '乙方', '通用')
MODES = ('risk-only', 'full-fix')
ACTIONS = ('replace', 'append', 'advice_only', 'no_change')
EDIT_ACTIONS = ('replace', 'append')
SEVERITIES = ('high', 'medium', 'low')
PLACEHOLDER = re.compile(r'【[^】]*】|_{2,}')
ID_PATTERN = re.compile(r'^[A-Za-z][A-Za-z0-9_-]{0,31}$')
SENTENCE_END = '。！？；;\n'
MAX_REVISED_CHARS = 20000
MAX_QUOTE_CHARS = 8000
MAX_FINDINGS = 80
MAX_EDITS = 80
MAX_QUESTIONS = 80

SYSTEM_LIMITATIONS = [
    '主体资格、授权、签章真实性及登记审批',
    '缔约背景、谈判过程、实际履行与履约能力',
    '未提交的附件、补充协议、担保文件及往来函件',
    '页眉页脚、文本框、图片与扫描件内容',
    '法律、司法解释及案例的现行有效性、条号、适用前提与个案适用（模型只给候选线索，须执业律师核验）',
    'Word/WPS 桌面显示、逐项接受/拒绝与打印版式',
]


def _dedupe(items):
    seen = set(); out = []
    for item in items:
        if item not in seen:
            seen.add(item); out.append(item)
    return out


def _read_blocks(source_file):
    _, raw_blocks = load_docx(str(source_file), 'final')
    blocks = [b for b in raw_blocks if b['text'].strip()]
    if not blocks:
        raise ValueError('合同没有可审查的正文文本')
    text = '\n'.join(b['text'] for b in blocks)
    return blocks, text


def _location(block, ordinal):
    suffix = '（表格内文字，仅提供意见，暂不支持自动写回）' if block.get('in_table') else ''
    return f'正文第{ordinal}段{suffix}'


def build_prompt(source_file, role='通用', mode='full-fix', type_hint=''):
    if role not in ROLES:
        raise ValueError('role 必须是 甲方、乙方 或 通用')
    if mode not in MODES:
        raise ValueError('LLM 主审仅支持 full-fix 或 risk-only')
    source = Path(source_file)
    if not source.is_file() or source.suffix.lower() != '.docx':
        raise ValueError('LLM 主审当前仅接受 .docx 合同')
    blocks, text = _read_blocks(source)
    protocol = PROTOCOL_PATH.read_text(encoding='utf-8')
    public_blocks = []
    for ordinal, block in enumerate(blocks, 1):
        public_blocks.append({
            'block_id': block['block_id'],
            'ordinal': ordinal,
            'location': _location(block, ordinal),
            'in_table': bool(block.get('in_table')),
            'text': block['text'],
            'text_sha256': block['text_hash'],
        })
    hint = (type_hint or '').strip() or '未指定（请依据合同内容自行判断）'
    context = {
        'protocol_version': PROTOCOL_VERSION,
        'source_file_sha256': file_hash(str(source)),
        'source_text_sha256': text_hash(text),
        'block_count': len(blocks),
        'role': role,
        'review_mode': mode,
    }
    lines = [
        '请按 system 中的《LLM 主审协议》完成本次合同审查，并且只输出协议规定的 JSON 对象。',
        '',
        '本次任务参数：',
        f'- role（审查立场）：{role}',
        f'- review_mode：{mode}',
        f'- contract_type_hint（仅供参考，不是判型结论）：{hint}',
        f'- source_file_sha256：{context["source_file_sha256"]}',
        f'- source_text_sha256：{context["source_text_sha256"]}',
        f'- block_count：{len(blocks)}',
    ]
    if mode == 'risk-only':
        lines.append('- 本次为 risk-only：edits 必须为空数组；findings 的 action 只能是 advice_only 或 no_change。')
    else:
        lines.append('- 本次为 full-fix：可以按协议给出 advice_only/no_change，也可以对确有必要且可验证的修改给出 replace/append；如果合同无需修改，不要为了产出修订而改写。')
    lines += ['', '合同正文块（每行一个 JSON 对象；只能引用这些 block_id）：']
    lines += [json.dumps(b, ensure_ascii=False) for b in public_blocks]
    return {
        'success': True,
        'protocol_version': PROTOCOL_VERSION,
        'context': context,
        'messages': [
            {'role': 'system', 'content': protocol},
            {'role': 'user', 'content': '\n'.join(lines)},
        ],
    }


def _extract_json(text):
    raw = str(text or '').lstrip('\ufeff').strip()
    if raw.startswith('```'):
        raw = re.sub(r'^```[a-zA-Z0-9_-]*\s*', '', raw)
        raw = re.sub(r'\s*```$', '', raw).strip()
    try:
        return json.loads(raw)
    except Exception:
        start = raw.find('{'); end = raw.rfind('}')
        if start >= 0 and end > start:
            return json.loads(raw[start:end + 1])
        raise


def _scan(block, quote):
    if not quote:
        return []
    found = []
    start = 0
    while True:
        idx = block['text'].find(quote, start)
        if idx < 0:
            break
        found.append(idx)
        start = idx + 1
    return found


def _boundary_ok(block_text, idx, quote):
    if idx > 0 and block_text[idx - 1] not in SENTENCE_END:
        return False
    end = idx + len(quote)
    if end < len(block_text) and quote[-1] not in SENTENCE_END:
        return False
    return True


def compile_draft(source_file, raw, role, mode='full-fix', reviewer_label=''):
    """Validate an LLM draft against real DOCX blocks. Returns (result, errors)."""
    errors = []
    if role not in ROLES:
        return None, ['role 必须是 甲方、乙方 或 通用']
    if mode not in MODES:
        return None, ['LLM 主审仅支持 full-fix 或 risk-only']
    if not isinstance(raw, dict):
        return None, ['模型输出顶层必须是 JSON 对象']
    source = Path(source_file)
    try:
        blocks, text = _read_blocks(source)
        source_digest = file_hash(str(source))
    except Exception as exc:
        return None, [f'无法读取送审 DOCX：{exc}']
    by_id = {b['block_id']: b for b in blocks}
    ordinal_by_id = {b['block_id']: i for i, b in enumerate(blocks, 1)}
    starts = {}; cursor = 0
    for b in blocks:
        starts[b['block_id']] = cursor
        cursor += len(b['text']) + 1

    def need_str(value, path, required=True, max_len=None):
        if value is None:
            value = ''
        if not isinstance(value, str):
            errors.append(f'{path}: 必须是字符串')
            return ''
        value = value.strip()
        if required and not value:
            errors.append(f'{path}: 不能为空')
        if max_len and len(value) > max_len:
            errors.append(f'{path}: 超过长度上限 {max_len}')
        return value

    def str_list(value, path):
        if value is None:
            return []
        if not isinstance(value, list):
            errors.append(f'{path}: 必须是字符串数组')
            return []
        out = []
        for j, item in enumerate(value):
            if not isinstance(item, str):
                errors.append(f'{path}[{j}]: 必须是字符串')
                continue
            item = item.strip()
            if item:
                out.append(item)
        return out

    # ---- 1. 对交易的理解 ----
    cu_raw = raw.get('contract_understanding')
    if not isinstance(cu_raw, dict):
        errors.append('contract_understanding: 必须是对象')
        cu_raw = {}
    cu = {
        'contract_type': need_str(cu_raw.get('contract_type'), 'contract_understanding.contract_type', max_len=80),
        'type_reasoning': need_str(cu_raw.get('type_reasoning'), 'contract_understanding.type_reasoning', max_len=4000),
        'our_role': need_str(cu_raw.get('our_role'), 'contract_understanding.our_role', max_len=10),
        'subject_matter': need_str(cu_raw.get('subject_matter'), 'contract_understanding.subject_matter', max_len=4000),
        'performance_structure': str_list(cu_raw.get('performance_structure'), 'contract_understanding.performance_structure'),
        'cross_references': str_list(cu_raw.get('cross_references'), 'contract_understanding.cross_references'),
        'summary': need_str(cu_raw.get('summary'), 'contract_understanding.summary', max_len=4000),
        'parties': [],
    }
    if cu['our_role'] and cu['our_role'] not in ROLES:
        errors.append('contract_understanding.our_role: 必须是 甲方、乙方 或 通用')
    elif cu['our_role'] and cu['our_role'] != role:
        errors.append(f'contract_understanding.our_role: 输出为“{cu["our_role"]}”，但本次给定审查立场为“{role}”，必须站在给定立场审查')
    parties_raw = cu_raw.get('parties')
    if not isinstance(parties_raw, list) or not parties_raw:
        errors.append('contract_understanding.parties: 必须是非空数组')
        parties_raw = []
    for j, party in enumerate(parties_raw):
        path = f'contract_understanding.parties[{j}]'
        if isinstance(party, str) and party.strip():
            cu['parties'].append({'name': party.strip(), 'capacity': ''})
            continue
        if not isinstance(party, dict):
            errors.append(f'{path}: 必须是对象（name/capacity）')
            continue
        name = need_str(party.get('name'), path + '.name', max_len=200)
        capacity = need_str(party.get('capacity'), path + '.capacity', required=False, max_len=200)
        if name:
            cu['parties'].append({'name': name, 'capacity': capacity})

    # ---- 2. 审查发现 ----
    raw_findings = raw.get('findings')
    if not isinstance(raw_findings, list):
        errors.append('findings: 必须是数组（没有发现时可为空数组）')
        raw_findings = []
    if len(raw_findings) > MAX_FINDINGS:
        errors.append(f'findings: 超过数量上限 {MAX_FINDINGS}')
    findings = []
    findings_by_id = {}
    for i, item in enumerate(raw_findings):
        path = f'findings[{i}]'
        if not isinstance(item, dict):
            errors.append(f'{path}: 必须是对象')
            continue
        raw_id = item.get('id')
        fid = raw_id.strip() if isinstance(raw_id, str) else ''
        if not fid or not ID_PATTERN.match(fid):
            errors.append(f'{path}.id: 必须是以字母开头的唯一标识（字母/数字/下划线/短横线，最长32字符）')
            fid = f'_invalid_{i}'
        elif fid in findings_by_id:
            errors.append(f'{path}.id: 与前面的 finding 标识“{fid}”重复')
            fid = f'_dup_{i}'
        severity = item.get('severity')
        if severity not in SEVERITIES:
            errors.append(f'{path}.severity: 只能是 high、medium 或 low')
            severity = severity if isinstance(severity, str) else ''
        action = item.get('action')
        if action not in ACTIONS:
            errors.append(f'{path}.action: 只能是 replace、append、advice_only 或 no_change')
            action = action if isinstance(action, str) else ''
        block_ids = []
        raw_bids = item.get('block_ids', [])
        if raw_bids is None:
            raw_bids = []
        if not isinstance(raw_bids, list):
            errors.append(f'{path}.block_ids: 必须是 block_id 字符串数组')
            raw_bids = []
        for j, bid in enumerate(raw_bids):
            if not isinstance(bid, str) or not bid.strip():
                errors.append(f'{path}.block_ids[{j}]: 必须是有效 block_id')
                continue
            bid = bid.strip()
            if bid not in by_id:
                errors.append(f'{path}.block_ids[{j}]: 不存在的 block_id“{bid}”')
            elif bid not in block_ids:
                block_ids.append(bid)
        quote = need_str(item.get('quote'), path + '.quote', required=False, max_len=MAX_QUOTE_CHARS)
        evidence = []
        if quote:
            if not block_ids:
                errors.append(f'{path}.quote: 提供了引文就必须在 block_ids 中列出其所在的有效正文块')
            else:
                hits = []
                for bid in block_ids:
                    for idx in _scan(by_id[bid], quote):
                        hits.append((bid, idx))
                if not hits:
                    errors.append(f'{path}.quote: 不是 block_ids 所指原文的逐字摘录（禁止改写、拼接或编造引文）')
                elif len(hits) > 1:
                    errors.append(f'{path}.quote: 在所列正文块中出现 {len(hits)} 次，无法唯一定位；请带足上下文使其唯一')
                else:
                    bid, idx = hits[0]
                    evidence.append({'block_id': bid, 'location': _location(by_id[bid], ordinal_by_id[bid]),
                                     'start': idx, 'end': idx + len(quote), 'quote': quote, 'text_hash': text_hash(quote)})
        finding = {
            'id': fid,
            'category': need_str(item.get('category'), path + '.category', max_len=80),
            'severity': severity,
            'title': need_str(item.get('title'), path + '.title', max_len=200),
            'block_ids': block_ids,
            'quote': quote,
            'evidence': evidence,
            'analysis': need_str(item.get('analysis'), path + '.analysis', max_len=8000),
            'agreed_consequence': need_str(item.get('agreed_consequence'), path + '.agreed_consequence', required=False, max_len=4000),
            'statutory_analysis': need_str(item.get('statutory_analysis'), path + '.statutory_analysis', required=False, max_len=6000),
            'legal_basis_candidates': str_list(item.get('legal_basis_candidates'), path + '.legal_basis_candidates'),
            'recommendation': need_str(item.get('recommendation'), path + '.recommendation', max_len=4000),
            'action': action,
        }
        findings.append(finding)
        if not fid.startswith('_') and fid not in findings_by_id:
            findings_by_id[fid] = finding

    # ---- 3. 可执行修订 ----
    raw_edits = raw.get('edits', [])
    if raw_edits is None:
        raw_edits = []
    if not isinstance(raw_edits, list):
        errors.append('edits: 必须是数组')
        raw_edits = []
    if len(raw_edits) > MAX_EDITS:
        errors.append(f'edits: 超过数量上限 {MAX_EDITS}')
    edits_by_finding = {}
    edits = []
    for i, item in enumerate(raw_edits):
        path = f'edits[{i}]'
        if not isinstance(item, dict):
            errors.append(f'{path}: 必须是对象')
            continue
        fid = need_str(item.get('finding_id'), path + '.finding_id', max_len=64)
        action = item.get('action')
        if action not in EDIT_ACTIONS:
            errors.append(f'{path}.action: 可执行编辑只能是 replace 或 append')
            continue
        finding = findings_by_id.get(fid)
        if finding is None:
            errors.append(f'{path}.finding_id: 引用不存在的 finding“{fid}”')
            continue
        if fid in edits_by_finding:
            errors.append(f'{path}.finding_id: finding“{fid}”已经有一条编辑，每个 finding 最多一条')
            continue
        if finding['action'] != action:
            errors.append(f'{path}.action: 与 finding“{fid}”的 action“{finding["action"]}”不一致')
        revised = need_str(item.get('revised'), path + '.revised', max_len=MAX_REVISED_CHARS)
        if revised and PLACEHOLDER.search(revised):
            errors.append(f'{path}.revised: 可执行修订不得包含【…】或连续下划线等占位符；缺失事实请改为 advice_only 并在 questions 中追问')
        reason = need_str(item.get('reason'), path + '.reason', required=False, max_len=2000)
        if action == 'replace':
            bid = need_str(item.get('block_id'), path + '.block_id', max_len=200)
            block = by_id.get(bid)
            target = need_str(item.get('target_quote'), path + '.target_quote', max_len=MAX_QUOTE_CHARS)
            normalized_ok = bool(block is not None and target and revised)
            if block is None:
                errors.append(f'{path}.block_id: 不存在的 block_id“{bid}”')
            else:
                from docx_redliner import _editable
                if block.get('in_table'):
                    errors.append(f'{path}.block_id: 表格内文字暂不支持自动替换；请把该发现设为 advice_only 或选择正文中的可编辑句段')
                    normalized_ok = False
                elif not _editable(block):
                    errors.append(f'{path}.block_id: 该段含复杂格式/已有修订或批注，不能安全自动替换；请把该发现设为 advice_only')
                    normalized_ok = False
            idx = -1
            if target and block is not None:
                hits = _scan(block, target)
                if len(hits) == 0:
                    errors.append(f'{path}.target_quote: 不是所在正文块的逐字原文（必须原样摘录被替换的完整句段，不得省略或改写）')
                elif len(hits) > 1:
                    errors.append(f'{path}.target_quote: 在该段出现 {len(hits)} 次，无法唯一定位；请摘录更长、唯一的完整句段')
                else:
                    idx = hits[0]
                    if not _boundary_ok(block['text'], idx, target):
                        errors.append(f'{path}.target_quote: 替换目标必须是完整句段（从段首/句末标点之后开始，到句末标点或段尾结束），不能只改半句或短语')
            edit = {'finding_id': fid, 'action': 'replace', 'block_id': bid, 'start': idx,
                    'end': (idx + len(target)) if idx >= 0 else -1, 'target_quote': target,
                    'text_sha256': text_hash(target) if target else '', 'revised': revised, 'reason': reason}
            edits.append(edit); edits_by_finding[fid] = edit
        else:
            hint = need_str(item.get('anchor_hint'), path + '.anchor_hint', required=False, max_len=500)
            edit = {'finding_id': fid, 'action': 'append', 'revised': revised, 'reason': reason, 'anchor_hint': hint}
            edits.append(edit); edits_by_finding[fid] = edit
    for finding in findings:
        act = finding['action']
        if finding['id'].startswith('_'):
            continue
        if act in EDIT_ACTIONS:
            if finding['id'] not in edits_by_finding:
                errors.append(f'findings[{finding["id"]}]: action={act} 必须在 edits 中提供恰好一条对应的可执行编辑')
        elif finding['id'] in edits_by_finding:
            errors.append(f'findings[{finding["id"]}]: action={act} 不允许附带编辑（仅 replace/append 可生成修订）')
    if mode == 'risk-only' and edits:
        errors.append('review_mode=risk-only 时 edits 必须为空；不得提出写回修订')
    replace_edits = [e for e in edits if e['action'] == 'replace' and e['start'] >= 0]
    by_block = {}
    for edit in replace_edits:
        by_block.setdefault(edit['block_id'], []).append(edit)
    for bid, items in by_block.items():
        ordered = sorted(items, key=lambda e: e['start'])
        for prev, cur in zip(ordered, ordered[1:]):
            if cur['start'] < prev['end']:
                errors.append(f'edits: finding {prev["finding_id"]} 与 {cur["finding_id"]} 在同一正文块的替换区间重叠，请合并为一个修订或调整目标句段')

    # ---- 4. 追问、假设、边界与总结 ----
    raw_questions = raw.get('questions', [])
    if raw_questions is None:
        raw_questions = []
    if not isinstance(raw_questions, list):
        errors.append('questions: 必须是数组')
        raw_questions = []
    if len(raw_questions) > MAX_QUESTIONS:
        errors.append(f'questions: 超过数量上限 {MAX_QUESTIONS}')
    questions = []
    seen_q = set()
    for i, item in enumerate(raw_questions):
        path = f'questions[{i}]'
        if not isinstance(item, dict):
            errors.append(f'{path}: 必须是对象')
            continue
        qid = item.get('id')
        if not isinstance(qid, str) or not ID_PATTERN.match(qid.strip()):
            errors.append(f'{path}.id: 必须是以字母开头的唯一标识（如 Q1）')
            qid = f'Q{i + 1}'
        qid = qid.strip()
        if qid in seen_q:
            errors.append(f'{path}.id: 问题标识“{qid}”重复')
        seen_q.add(qid)
        rel = []
        raw_rel = item.get('related_finding_ids', [])
        if raw_rel is None:
            raw_rel = []
        if not isinstance(raw_rel, list):
            errors.append(f'{path}.related_finding_ids: 必须是数组')
            raw_rel = []
        for j, rid in enumerate(raw_rel):
            if not isinstance(rid, str) or rid.strip() not in findings_by_id:
                errors.append(f'{path}.related_finding_ids[{j}]: 引用了不存在的 finding“{rid}”')
            elif rid.strip() not in rel:
                rel.append(rid.strip())
        questions.append({
            'id': qid,
            'related_finding_ids': rel,
            'issue': need_str(item.get('issue'), path + '.issue', max_len=500),
            'ask': need_str(item.get('ask'), path + '.ask', max_len=2000),
            'why_it_matters': need_str(item.get('why_it_matters'), path + '.why_it_matters', max_len=2000),
        })
    assumptions = str_list(raw.get('assumptions'), 'assumptions')
    model_not_reviewed = str_list(raw.get('not_reviewed'), 'not_reviewed')
    overall = need_str(raw.get('overall_conclusion'), 'overall_conclusion', max_len=6000)

    if errors:
        return None, _dedupe(errors)[:60]

    # ---- 5. 绑定已验证修订，生成与现有写回器兼容的风险条目 ----
    risks = []
    for finding in findings:
        fid = finding['id']
        act = finding['action']
        edit = edits_by_finding.get(fid)
        executable = act in EDIT_ACTIONS and edit is not None
        candidates = finding['legal_basis_candidates']
        basis = '；'.join(candidates) if candidates else ''
        basis_text = (basis + '（候选依据；现行有效性、条号、适用前提及个案适用均待执业律师核验）') if basis else '模型未给出具体法条；任何法律适用均待执业律师核验'
        risk = {
            'id': fid,
            'category': finding['category'],
            'title': finding['title'],
            'severity': finding['severity'],
            'matched': [finding['quote'] or finding['title']],
            'anchors': [],
            'evidence_locations': [],
            'missing': act == 'append',
            'manual_only': False,
            'recommendation': finding['recommendation'],
            'legal_basis': basis_text,
            'clause': [],
            'fix_scope': 'in' if executable else 'out',
            'status': 'proposed' if executable else 'review_only',
            'origin': 'llm',
            'finding_id': fid,
            'action': act,
        }
        if executable:
            risk['revised'] = edit['revised']
            risk['revision_source'] = {'kind': 'llm_review', 'protocol': PROTOCOL_VERSION, 'finding_id': fid}
            if act == 'replace':
                a = starts[edit['block_id']] + edit['start']; z = starts[edit['block_id']] + edit['end']
                if text_hash(text[a:z]) != edit['text_sha256']:
                    return None, ['内部错误：替换目标指纹复核失败，未生成计划']
                risk['evidence_locations'] = [{'start': a, 'end': z, 'text_hash': edit['text_sha256']}]
            elif act == 'append':
                # Fail early if the document has no safe structural insertion anchor.
                try:
                    find_append_anchor(blocks)
                except Exception as exc:
                    return None, [f'新增条款锚点解析失败：{exc}']
        risks.append(risk)

    result = {
        'schema_version': '2.0',
        'engine_version': VERSION,
        'review_engine': 'llm',
        'review_protocol_version': PROTOCOL_VERSION,
        'source_file_sha256': source_digest,
        'source_text_sha256': text_hash(text),
        'role': role,
        'review_mode': mode,
        'contract_type': cu['contract_type'],
        'type_note': '由 LLM 阅读合同内容后判断；用户类型线索仅作参考',
        'contract_understanding': cu,
        'findings': findings,
        'edits': edits,
        'questions': questions,
        'assumptions': assumptions,
        'not_reviewed': _dedupe(model_not_reviewed + SYSTEM_LIMITATIONS),
        'overall_conclusion': overall,
        'risks': risks,
        'outcome': 'edits_proposed' if any(r['fix_scope'] == 'in' for r in risks) else 'no_revisions',
        'review_scope': {
            'basis': '送审 DOCX 的最终可见正文块（含正文及表格文字；不含页眉页脚、文本框、图片、未提交附件及外部证据）',
            'included': ['LLM 阅读理解交易结构与条款关系', 'LLM 实质审查、法律分析与修订起草', 'LLM 自我复核与追问清单', '工具校验引文/目标原文、生成计划并回读实际写回'],
            'not_reviewed': _dedupe(model_not_reviewed + SYSTEM_LIMITATIONS),
        },
        'reviewer': {'engine': 'llm', 'label': (reviewer_label or '未标注模型').strip(), 'protocol_version': PROTOCOL_VERSION},
        'reviewed_at': datetime.now().isoformat(timespec='seconds'),
        'disclaimer': '本底稿是 LLM 依据《LLM 主审协议》生成的审查意见草稿，不是已核验的法律意见。事实、法律适用、法条现行有效性及交易判断均须由执业律师复核；工具只核验引文定位、文档完整性与写回技术状态。',
    }
    # Use the real planner as a second technical gate before any file is written.
    # risk-only results are explicitly non-writeback (F10); their edits were already refused above.
    if mode != 'risk-only':
        try:
            plan = build_revision_plan(str(source), result)
        except Exception as exc:
            return None, [f'修订计划校验失败：{exc}']
        bad = [e for e in plan.get('entries', []) if e.get('status') != 'ready']
        if bad:
            msgs = []
            for entry in bad:
                msgs.append(f"修订计划条目不满足写回条件（{entry.get('risk_id')}）：{'；'.join(entry.get('reasons', []))}")
            return None, msgs
    return result, []


def review_contract(source_file, raw, role, mode='full-fix', reviewer_label='', out_path=None, emit_docx=False):
    result, errors = compile_draft(source_file, raw, role, mode, reviewer_label)
    if errors:
        return {'success': False, 'stage': 'validation', 'errors': errors}
    source = Path(source_file)
    executable = [r for r in result['risks'] if r.get('fix_scope') == 'in']
    report_target = str(Path(out_path).resolve()) if out_path else None
    info = None
    if emit_docx and executable:
        if not out_path:
            raise ValueError('--emit-docx 需要同时提供 --out 报告路径以确定输出目录')
        from docx_redliner import emit_versions, version_paths
        out_dir = Path(report_target).parent
        out_dir.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix='contract-review-llm-') as td:
            info = emit_versions(str(source), result, td, None)
            finals = version_paths(str(source), str(out_dir))
            staged = {}
            for kind, final in zip(('redline', 'clean'), finals):
                staged[str(final)] = info[kind]['path']
                info[kind]['path'] = str(Path(final).resolve())
            result['outcome'] = 'revisions_emitted'
            result['emitted'] = info
            report_result = sanitize(result)
            payload = json.dumps({'success': True, 'data': report_result}, ensure_ascii=False, indent=2)
            if report_target:
                temporary = str(Path(td) / 'report.json')
                write_text(temporary, payload)
                staged[report_target] = temporary
            if file_hash(str(source)) != result['source_file_sha256']:
                raise ValueError('生成期间输入文件发生变化，未发布产物')
            publish_bundle(staged, [str(source)])
    else:
        if not executable:
            result['outcome'] = 'no_revisions'
            result.pop('emitted', None)
        report_result = sanitize(result)
        payload = json.dumps({'success': True, 'data': report_result}, ensure_ascii=False, indent=2)
        if report_target:
            if file_hash(str(source)) != result['source_file_sha256']:
                raise ValueError('生成期间输入文件发生变化，未发布产物')
            write_text(report_target, payload, [str(source)])
    emitted_summary = None
    if info:
        emitted_summary = {k: {'path': info[k]['path'], 'applied': info[k]['applied'], 'appended': info[k]['appended'], 'skipped': len(info[k].get('skipped', []))} for k in ('redline', 'clean')}
    return {'success': True, 'output': report_target, 'outcome': result.get('outcome'), 'emitted': emitted_summary}


def main(argv=None):
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except (AttributeError, ValueError):
        pass
    ap = argparse.ArgumentParser(description='合同审查 LLM 主审协议与写回校验 3.4.1')
    sub = ap.add_subparsers(dest='command', required=True)
    p = sub.add_parser('prompt', help='根据 DOCX 正文与协议生成给 LLM 的消息')
    p.add_argument('--file', required=True)
    p.add_argument('--role', default='通用', choices=list(ROLES))
    p.add_argument('--mode', default='full-fix', choices=list(MODES))
    p.add_argument('--type', dest='ctype', default='')
    r = sub.add_parser('review', help='校验模型输出、形成审查底稿并按需写回')
    r.add_argument('--file', required=True)
    r.add_argument('--role', required=True, choices=list(ROLES))
    r.add_argument('--mode', default='full-fix', choices=list(MODES))
    r.add_argument('--draft', required=True, help='模型原始输出文件（JSON 文本）')
    r.add_argument('--out', help='审查底稿 JSON 输出路径（存在时拒绝覆盖）')
    r.add_argument('--emit-docx', action='store_true', help='对通过校验的可执行修订生成真实修订版/清洁版；无修订时只产出底稿')
    r.add_argument('--reviewer-label', default='', help='仅写入底稿的模型/通道来源标注，不含密钥')
    r.add_argument('--type', dest='ctype', default='', help='用户给出的类型线索（仅记录，不替代模型判型）')
    args = ap.parse_args(argv)
    try:
        if args.command == 'prompt':
            out = build_prompt(args.file, args.role, args.mode, args.ctype)
            print(json.dumps(out, ensure_ascii=False))
            return 0
        raw_text = Path(args.draft).read_text(encoding='utf-8-sig')
        try:
            raw = _extract_json(raw_text)
        except Exception as exc:
            print(json.dumps({'success': False, 'stage': 'parse', 'errors': [f'模型输出不是合法 JSON：{exc}']}, ensure_ascii=False))
            return 1
        summary = review_contract(args.file, raw, args.role, args.mode, args.reviewer_label, args.out, args.emit_docx)
        print(json.dumps(sanitize(summary), ensure_ascii=False))
        return 0 if summary.get('success') else 1
    except Exception as exc:
        print(json.dumps(sanitize({'success': False, 'stage': 'error', 'error': str(exc)}), ensure_ascii=False))
        return 1


if __name__ == '__main__':
    sys.exit(main())
