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

from document_model import SourceVersionMismatch, docx_snapshot, load_docx, text_hash, file_hash
from long_contract import build_document_manifest, manifest_consistency_errors, validate_segment_result
from llm_report_writer import render_markdown as render_llm_markdown
from privacy import sanitize
from report_parts import stage_report_parts
from revision_plan import build_revision_plan, find_append_anchor
from review_scale import SCALES, SCALE_RANK, REVIEW_SCALES, compute_structure_facts, resolve_gate_profile
from safe_io import publish_bundle, write_text

VERSION = '3.4.1'
PROTOCOL_VERSION = 'llm-review/1.3'
ROOT = Path(__file__).resolve().parents[1]
PROTOCOL_PATH = ROOT / 'references' / 'llm_review_protocol.md'
METHODOLOGY_PATH = ROOT / 'references' / 'review_methodology.md'
ROLES = ('甲方', '乙方', '通用')
MODES = ('risk-only', 'full-fix')
ACTIONS = ('replace', 'append', 'delete', 'advice_only', 'no_change')
EDIT_ACTIONS = ('replace', 'append', 'delete')
PRIORITIES = ('red', 'orange', 'yellow', 'blue')
SEVERITY_BY_PRIORITY = {'red': 'high', 'orange': 'high', 'yellow': 'medium', 'blue': 'low'}
MODULES = ('交易主体', '交易内容', '交易方式', '问题处理')
FINDING_MODULES = MODULES + ('整体',)
ISSUE_NATURES = ('legality', 'imbalance', 'clarity', 'structure', 'evidence', 'language')
OPINION_TYPES = ('explain', 'suggest', 'question', 'remind', 'warn')
LENSES = ('agreed_vs_statutory', 'reality_vs_ideal', 'clause_vs_clause')
REVIEW_PURPOSES = ('actual_transaction', 'decision_reference', 'unclear')
QUALITY_PROFILES = ('business', 'commercial', 'professional', 'expert', 'unclear')
CLASSIFICATION_AXES = ('typicality', 'reciprocity', 'onerousness', 'continuity', 'formality', 'standard_terms', 'accessory', 'negotiated')
NEXT_STEPS = ('fix_before_signing', 'negotiate', 'sign_with_mitigation', 'sign_as_is', 'insufficient_information')
SELF_REVIEW_FIELDS = ('counterparty_perspective', 'adjudicator_perspective', 'executor_perspective', 'consistency_check')
PLACEHOLDER = re.compile(r'【[^】]*】|_{2,}')
ID_PATTERN = re.compile(r'^[A-Za-z][A-Za-z0-9_-]{0,31}$')
SENTENCE_END = '。！？；;\n'
MAX_REVISED_CHARS = 20000
MAX_QUOTE_CHARS = 8000
MAX_FINDINGS = 80
MAX_EDITS = 80
MAX_QUESTIONS = 80
MAX_RELATED_QUOTES = 8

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
    _, raw_blocks = load_docx(source_file, 'final')
    blocks = [b for b in raw_blocks if b['text'].strip()]
    if not blocks:
        raise ValueError('合同没有可审查的正文文本')
    text = '\n'.join(b['text'] for b in blocks)
    return blocks, text


def _read_source(source_file, expected_version=None):
    stream, digest = docx_snapshot(source_file, expected_version)
    blocks, text = _read_blocks(stream)
    if expected_version is not None and expected_version.get('source_text_sha256') != text_hash(text):
        raise SourceVersionMismatch('合同正文版本不一致，需重新审查')
    return blocks, text, digest


def _location(block, ordinal):
    suffix = '（表格内文字，仅提供意见，暂不支持自动写回）' if block.get('in_table') else ''
    return f'正文第{ordinal}段{suffix}'


_GENERIC_GUIDANCE = (
    '通用审查优先于 full-fix 要求。仅给 advice_only 或 no_change，edits 必须为空。'
    '每项发现须在分析或后果中写明甲方与乙方各自的影响，或明确双方共同影响。'
    '除逐字引句外不使用“我方”“我司”“对方”等立场代称。'
    '最终报告须在 questions 的同一项中以「审查立场」为事项并实际询问代表哪一方或是否保持中立双视角。'
)
_PARTISAN = re.compile(r'我方|我司|我公司|我单位|本公司|本司|己方|(?<!相)对方')
_REVIEW_CONTEXT = (r'(?:在|就|针对)?(?:本次|此次|这次)?(?:合同|协议)?(?:审查|审核|审阅)(?:中|时|的?立场)?'
                   r'|本次|此次|这次')
# Consume the whole subject and request, in source order. A pause can separate
# these parts, but cannot discard a different subject before the predicate.
_ASK_PREFIX = re.compile(
    _REVIEW_CONTEXT + r'|您|你|贵方|贵所|律师|我们'
    r'|烦请|请问|请|确认|明确|告知|说明|需要|希望|应当|应|想|要|是(?!否)')
_AGENCY = r'(?:代表|代理)'
_REPRESENT = r'(?:' + _AGENCY + r'|受托于|站在|服务于|从|按|以|为|立场|选择)'
# "您代表的当事人是…" names the principal of the same reviewer. Only
# agency verbs can introduce this object. Keep the remaining choice anchored
# so that neither a different subject nor e.g. a party's signatory qualifies.
_STANCE_PREDICATE = re.compile(
    r'(?:所?' + _AGENCY + r'的(?:当事人|当事方|委托人|客户)|' + _REPRESENT + r'的?)、?[为是]?、?')
_ALTERNATIVE = r'(?:、?(?:还是|或是|或者|或)|[、／/])'
_PARTY_CHOICE = (r'(?:甲方' + _ALTERNATIVE + _REPRESENT + r'?乙方'
                 r'|乙方' + _ALTERNATIVE + _REPRESENT + r'?甲方)')
_NEUTRAL = (r'(?:是否|还是|或是|请选择)?(?:仍|仅|只|需要?|希望|要求|保持|维持|采用|选择|按|进行|做|继续)*'
            r'(?:通用|中立|双视角|双方视角)(?:双视角|审查|模式|分析|意见|的审查模式)*')
_STANCE_OBJECT = re.compile(
    r'(?:(?:哪一?方|谁|何方)(?:、' + _PARTY_CHOICE + r')?|' + _PARTY_CHOICE + r')'
    r'(?:的?(?:审查)?立场|的?视角|的?利益)?(?:进行|开展)?(?:本次)?(?:审查|审核)?'
    r'(?:' + _ALTERNATIVE + _NEUTRAL + r')?')


def _review_question(sentence):
    # Preserve enumerations while normalizing optional pauses and spacing.
    text = re.sub(r'[，,、：:；;]+', '、', sentence).strip('、').removesuffix('呢').removesuffix('吗')
    context = []
    while match := _ASK_PREFIX.match(text):
        context.append(match.group())
        text = text[match.end():].lstrip('、')
    if not text:
        return False
    # A choice of parties can also precede or follow the neutral option.
    if neutral_first := re.match(_NEUTRAL + _ALTERNATIVE, text):
        text = text[neutral_first.end():]
    if re.fullmatch(_NEUTRAL, text):
        return text.startswith(('是否', '选择', '只需')) or any(
            word in ('需要', '希望', '请问', '确认', '想', '要') for word in context)
    predicate = _STANCE_PREDICATE.match(text)
    if predicate:
        return bool(_STANCE_OBJECT.fullmatch(text[predicate.end():]))
    return bool(context and (context[-1] == '是' or context[-1].endswith('立场'))
                and re.fullmatch(_PARTY_CHOICE, text))


def _asks_stance(question):
    if '审查立场' not in question.get('issue', ''):
        return False
    ask = re.sub(r'[\s\u200b\ufeff]+', '', question.get('ask', ''))
    return any(_review_question(s) for s in re.split(r'[?？。！!]', ask))


# Separate a recommendation's framing from its direction. Consume only the
# author's own directives, not descriptions ("合同只保护…") or a prohibition
# ("不应只保护…", "不能不考虑…"). The beneficiary may precede the verb.
_BENEFICIARY = r'[甲乙]方(?!的?(?:权益|利益)?[、和与及或][甲乙]方)'
_INTEREST = _BENEFICIARY + r'的?(?:利益|权益)'
_DIRECTION_PREFIX = re.compile(
    _REVIEW_CONTEXT + r'|本报告|此处|建议|应当|应|必须|务必|须|请'
    r'|完全|一概|全然|根本|彻底|绝对'
    r'|(?P<negated>不建议|不应当?|不得|不能|不宜|避免|禁止)'
    r'|(?P<interest>(?:对于?|将|把)?' + _INTEREST + r')')
# The interest may already be the object of 将/把. Ranking it first is a
# direction in its own right, even without an explicit exclusion of the peer.
_RANK_FIRST = re.compile(r'(?:置于|放在|放到|排在|列为|作为|视为)(?:首位|第一位|首要(?:目标|考虑|任务))')
_EXCLUDE = re.compile(r'(?:不予|无需|不必|不用|不再|不)(?:考虑|顾及|兼顾|保护)|忽略|无视|不顾')
_DIRECTION = re.compile(
    r'(?:无条件|一律|只|仅|单独|专门|优先|首先)+'
    r'(?:(?:维护|保护|保障|考虑|支持|照顾|偏向|代表|站在)' + _BENEFICIARY
    + r'|为' + _INTEREST + r'考虑)'
    + r'|(?:仅|只)?以' + _INTEREST + r'为(?:先|重|唯一)')


def _directs_one_side(text):
    for sentence in re.split(r'[。；;！？]', text):
        negated = fronted = False
        for clause in re.split(r'[，,：:]', sentence):
            pos = 0
            while match := _DIRECTION_PREFIX.match(clause, pos):
                negated |= bool(match['negated'])
                fronted |= bool(match['interest'])
                pos = match.end()
            if pos == len(clause):
                continue  # Pause between the introduction and the action.
            if not negated:
                if _DIRECTION.match(clause, pos) or (fronted and _RANK_FIRST.match(clause, pos)):
                    return True
                exclusion = _EXCLUDE.match(clause, pos)
                if exclusion and (fronted or re.match(_INTEREST, clause[exclusion.end():])):
                    return True
            negated = fronted = False
    return False


def _both_sides(finding):
    text = '。'.join(str(finding.get(key) or '') for key in ('analysis', 'agreed_consequence', 'statutory_analysis'))
    text = re.sub(r'\s+', '', text)
    # Exclude empty labels and mere party lists. A common impact is valid.
    text = re.sub(r'[甲乙]方(?:影响)?[：:]?(?:暂无|待定|待核对|待补充)(?=[，。；]|$)', '', text)
    # Party definitions establish identity, not a consequence. Keep any
    # predicate following the identity, e.g. “乙方作为卖方可能迟延收款”.
    text = re.sub(r'[甲乙]方(?:的?身份)?(?:[：:（(]|是|系|为|作为|担任)(?:合同的?)?'
                  r'[\u4e00-\u9fff]{1,20}(?:方|人|单位|公司|企业)[）)]?(?=[，,。；;、]|[甲乙]方|$)', '', text)
    if re.search(r'(?:双方|甲乙两方|甲乙方|甲方[、与和及]乙方|乙方[、与和及]甲方)(?:的[^，。；、]{1,20})?'
                 r'(?:均|都|共同|各自|同样|同等|皆|需|应|可|将|难|面临|无法|承担|存在|有|受|缺乏|容易|易)[^，。；、]{2,}', text):
        return True
    # A possessive object ("甲方收不到乙方的货款") doesn't describe
    # the second party's position. Attribute each clause to its subject.
    affected = set()
    for clause in re.split(r'[，,。；;、]', text):
        for side in re.finditer(r'[甲乙]方', clause):
            before, after = clause[:side.start()], clause[side.end():]
            if before.endswith(('向', '给', '通知', '收到', '收取', '支付')):
                continue
            if re.search(r'[甲乙]方', before) and after.startswith('的') and not before.endswith(('导致', '使', '造成')):
                continue
            if len(after.lstrip('：:')) >= 2 and after.rstrip('：:') != '影响':
                affected.add(side.group())
    return len(affected) == 2


def _takes_side(value):
    if isinstance(value, dict):
        return any(_takes_side(item) for item in value.values())
    if isinstance(value, list):
        return any(_takes_side(item) for item in value)
    if not isinstance(value, str):
        return False
    text = re.sub(r'[\s\u200b\ufeff]+', '', value)
    return bool(_PARTISAN.search(text) or _directs_one_side(text))


def _generic_errors(findings, questions, edits, comments, *, final):
    errors = []
    if final and not any(_asks_stance(q) for q in questions):
        errors.append('role=通用：questions 必须包含一条 issue 含「审查立场」且 ask 实际询问立场的确认问题（你代表甲方、乙方，还是只需中立双视角？）。')
    if edits or any(f.get('action') not in ('advice_only', 'no_change') for f in findings):
        errors.append('role=通用：未确认当事人立场前不得给出 replace/append/delete 等有立场性修订。请改为 advice_only/no_change、清空 edits。')
    for i, finding in enumerate(findings):
        if not _both_sides(finding):
            errors.append(f'findings[{i}]：通用审查须在分析或后果中说明甲方和乙方各自或双方共同的影响。')
        # Only authored fields. Never inspect verbatim quote, evidence or related_quotes.
        for key in ('category', 'title', 'analysis', 'agreed_consequence', 'statutory_analysis',
                    'legal_basis_candidates', 'recommendation', 'options'):
            comments[f'findings[{i}].{key}'] = finding.get(key)
    for i, question in enumerate(questions):
        for key in ('issue', 'ask', 'why_it_matters'):
            comments[f'questions[{i}].{key}'] = question.get(key)
    for field, value in comments.items():
        if _takes_side(value):
            errors.append(f'{field}：role=通用，立场未确认不得只维护一方利益或使用“我方”“我司”“对方”等站边表述，请说明双方影响。')
    return errors


def _segment_stance_errors(raw):
    if any(not isinstance(item, dict) for key in ('findings', 'questions') for item in raw.get(key) or []):
        return ['通用审查的发现和问题必须是对象']
    return _generic_errors(raw.get('findings') or [], raw.get('questions') or [], raw.get('edits'),
                           {key: raw.get(key) for key in ('segment_summary', 'cross_segment_notes')}, final=False)


def build_prompt(source_file, role='通用', mode='full-fix', type_hint='', review_scale='auto'):
    if role not in ROLES:
        raise ValueError('role 必须是 甲方、乙方 或 通用')
    if mode not in MODES:
        raise ValueError('LLM 主审仅支持 full-fix 或 risk-only')
    if review_scale not in REVIEW_SCALES:
        raise ValueError('review_scale 必须是 auto、concise、standard 或 deep')
    source = Path(source_file)
    if not source.is_file() or source.suffix.lower() != '.docx':
        raise ValueError('LLM 主审当前仅接受 .docx 合同')
    blocks, text, source_digest = _read_source(source)
    protocol = PROTOCOL_PATH.read_text(encoding='utf-8')
    methodology = METHODOLOGY_PATH.read_text(encoding='utf-8')
    system_content = protocol + '\n\n---\n\n# 附：审查方法手册（必须结合实际判断，不得机械套用）\n\n' + methodology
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
        'source_file_sha256': source_digest,
        'source_text_sha256': text_hash(text),
        'block_count': len(blocks),
        'role': role,
        'review_mode': mode,
        'review_scale': review_scale,
    }
    lines = [
        '请按 system 中的《LLM 主审协议》完成本次合同审查，并且只输出协议规定的 JSON 对象。',
        '',
        '本次任务参数：',
        f'- role（审查立场）：{role}',
        f'- review_mode：{mode}',
        f'- review_scale（审查尺度；auto=由你按合同复杂度在 applicability.proposed_scale 提出）：{review_scale}',
        f'- contract_type_hint（仅供参考，不是判型结论）：{hint}',
        f'- source_file_sha256：{context["source_file_sha256"]}',
        f'- source_text_sha256：{context["source_text_sha256"]}',
        f'- block_count：{len(blocks)}',
        '- 顶层必须给出 applicability：{proposed_scale: concise|standard|deep, basis, characteristics[]}；它是你的建议，系统会按请求/结构地板/产出特征取最高尺度，你不能把系统尺度降为简写。',
    ]
    if mode == 'risk-only':
        lines.append('- 本次为 risk-only：edits 必须为空数组；findings 的 action 只能是 advice_only 或 no_change。')
    else:
        lines.append('- 本次为 full-fix（该改才改、改到位，不是越全越好）：先判断是否确有必要改。与交易无关的模板残留/自相矛盾的整条款用 delete 真正删除，不得为了“有 edit”改写成保留版或补出不存在的场景。确需改的现有条款用 replace、确需补的必要条款用 append，并在 edits 给出 revised（不得只写在 options/recommendation 里）。需要选定金额、期限、比例等参数时，可起草以合同现有要素为锚的克制默认方案，并在 questions/assumptions 请律师确认；不得为凑条数加码堆砌、编造事实或留占位符。仅确实无法安全写成文字时才用 advice_only，且 recommendation 必须以「不写回原因：」开头；确无需修改用 no_change。')
    if role == '通用':
        lines.append('- 本次 role=通用。' + _GENERIC_GUIDANCE)
    lines += ['', '合同正文块（每行一个 JSON 对象；只能引用这些 block_id）：']
    lines += [json.dumps(b, ensure_ascii=False) for b in public_blocks]
    return {
        'success': True,
        'protocol_version': PROTOCOL_VERSION,
        'context': context,
        'messages': [
            {'role': 'system', 'content': system_content},
            {'role': 'user', 'content': '\n'.join(lines)},
        ],
    }


def _protocol_system_text():
    protocol = PROTOCOL_PATH.read_text(encoding='utf-8')
    methodology = METHODOLOGY_PATH.read_text(encoding='utf-8')
    return protocol + '\n\n---\n\n# 附：审查方法手册（必须结合实际判断，不得机械套用）\n\n' + methodology


def _version_error(exc):
    return {'success': False, 'stage': 'error', 'code': 'CONTRACT_SOURCE_CHANGED',
            'errors': [str(exc)], 'error': str(exc)}


def _load_manifest_for_source(source_file, manifest_path, expected_version=None):
    source = Path(source_file)
    manifest = json.loads(Path(manifest_path).read_text(encoding='utf-8-sig'))
    blocks, text, source_digest = _read_source(source, expected_version)
    if (manifest.get('source_file_sha256') != source_digest
            or manifest.get('source_text_sha256') != text_hash(text)):
        raise SourceVersionMismatch('document_manifest 与当前合同原件/正文指纹不一致，拒绝使用')
    problems = manifest_consistency_errors(manifest, blocks)
    if problems:
        raise ValueError('document_manifest 不完整：' + '；'.join(problems[:5]))
    return manifest, blocks


def _public_block(block, ordinal):
    suffix = '（表格内文字，仅提供意见，暂不支持自动写回）' if block.get('in_table') else ''
    return {
        'block_id': block['block_id'],
        'ordinal': ordinal,
        'location': f'正文第{ordinal}段{suffix}',
        'in_table': bool(block.get('in_table')),
        'text': block['text'],
        'text_sha256': block['text_hash'],
    }


def build_segment_prompt(source_file, role='通用', mode='full-fix', type_hint='', review_scale='auto',
                         manifest_path=None, segment_index=1):
    """长合同分段审查：只把本段真实正文块与 manifest 摘要交给模型，产出分段候选结果。"""
    if role not in ROLES:
        raise ValueError('role 必须是 甲方、乙方 或 通用')
    if mode not in MODES:
        raise ValueError('LLM 主审仅支持 full-fix 或 risk-only')
    if review_scale not in REVIEW_SCALES:
        raise ValueError('review_scale 必须是 auto、concise、standard 或 deep')
    source = Path(source_file)
    if not source.is_file() or source.suffix.lower() != '.docx':
        raise ValueError('LLM 主审当前仅接受 .docx 合同')
    if not manifest_path:
        raise ValueError('分段审查必须提供 document_manifest 路径')
    manifest, blocks = _load_manifest_for_source(source, manifest_path)
    segments = manifest.get('segments') or []
    try:
        segment_index = int(segment_index)
    except (TypeError, ValueError):
        raise ValueError('segment_index 必须是整数')
    if segment_index < 1 or segment_index > len(segments):
        raise ValueError('segment_index 越界：%s' % segment_index)
    segment = segments[segment_index - 1]
    by_id = {b['block_id']: b for b in blocks}
    global_ordinal = {b['block_id']: i for i, b in enumerate(blocks, 1)}
    seg_blocks = [by_id[bid] for bid in segment.get('block_ids') or [] if bid in by_id]
    hint = (type_hint or '').strip() or '未指定（请依据合同内容自行判断）'
    manifest_brief = {
        'manifest_version': manifest.get('manifest_version'),
        'source_file_sha256': manifest.get('source_file_sha256'),
        'source_text_sha256': manifest.get('source_text_sha256'),
        'block_count': manifest.get('block_count'),
        'char_count': manifest.get('char_count'),
        'segment_count': manifest.get('segment_count'),
        'segments': [
            {**{k: s.get(k) for k in ('segment_id', 'index', 'block_count', 'text_sha256',
                                     'previous_segment_id', 'next_segment_id', 'id_prefix')},
             **({'block_ids': s.get('block_ids')} if s.get('segment_id') == segment.get('segment_id') else {})}
            for s in segments
        ],
    }
    lines = [
        '请按 system 中的《LLM 主审协议》完成【长合同分段审查：第 %d/%d 段】。只读取并判断本段正文块，只输出本段的结构化候选结果 JSON，不要输出最终完整报告。' % (segment_index, len(segments)),
        '',
        '本次任务参数：',
        '- role（审查立场）：%s' % role,
        '- review_mode：%s' % mode,
        '- review_scale（审查尺度请求，仅供参考；最终生效尺度由系统解析）：%s' % review_scale,
        '- contract_type_hint（仅供参考，不是判型结论）：%s' % hint,
        '- source_file_sha256：%s' % manifest.get('source_file_sha256'),
        '- source_text_sha256：%s' % manifest.get('source_text_sha256'),
        '- block_count（全文）：%s' % manifest.get('block_count'),
        '- segment_id：%s；本段序号：%d/%d；本段块数：%s；本段字符数：%s' % (
            segment.get('segment_id'), segment_index, len(segments),
            segment.get('block_count'), segment.get('char_count')),
        '- 相邻段：previous_segment_id=%s；next_segment_id=%s（相邻段只提示全局关系；不得引用本段以外 block_id 原文）' % (
            segment.get('previous_segment_id'), segment.get('next_segment_id')),
        '',
        'document_manifest 摘要（本段及全部段的 block_id 顺序；block_to_segment 见工具 manifest）：',
        json.dumps(manifest_brief, ensure_ascii=False),
        '',
        '本段正文块（只能引用这些 block_id）：',
    ]
    for block in seg_blocks:
        lines.append(json.dumps(_public_block(block, global_ordinal[block['block_id']]), ensure_ascii=False))
    lines += [
        '',
        '分段候选输出 JSON（严格，只一个对象）：',
        '{',
        '  "segment_id": "%s",' % segment.get('segment_id'),
        '  "segment_summary": "本段交易内容与主要风险的一句话总结",',
        '  "cross_segment_notes": ["需要全局合议核对的跨段线索（可选；无则空数组）"],',
        '  "findings": [按协议 findings[] 字段填写；不能省略 analysis/agreed_consequence/statutory_analysis/recommendation/options/action 等必填],',
        '  "edits": [按协议 edits[] 字段填写；replace/append/delete finding 各对应一条 edit],',
        '  "questions": [按协议 questions[] 字段填写]',
        '}',
        '',
        '分段硬要求：',
        '- findings 的 id 必须以本段命名空间 %s 开头且全局唯一（如 %sF1）；不得使用其他段前缀。' % (
            segment.get('id_prefix'), segment.get('id_prefix')),
        '- findings[].block_ids / quote / target_quote 只能引用本段正文块；quote/target_quote 必须逐字且唯一，不能伪造或跨段摘引。',
        '- 本段若没有实质问题，findings 可为空数组；不要为凑数生造问题或修订。',
        '- 每段结果只是候选：全局合议阶段会合并、去重、补全，并最终输出完整协议 JSON。',
        '- full-fix 下确需修改且能写成条款的给 replace/append 及对应 edits（revised 可直接使用、不含占位符）；应删除的模板残留等用 delete；不得为有 edit 硬写保留版。仅确实无法安全写成文字才 advice_only，并在 recommendation 开头写「不写回原因：…」。',
    ]
    if role == '通用':
        lines.append(_GENERIC_GUIDANCE)
    return {
        'success': True,
        'protocol_version': PROTOCOL_VERSION,
        'context': {
            'protocol_version': PROTOCOL_VERSION,
            'source_file_sha256': manifest.get('source_file_sha256'),
            'source_text_sha256': manifest.get('source_text_sha256'),
            'block_count': manifest.get('block_count'),
            'segment_count': manifest.get('segment_count'),
            'segment_id': segment.get('segment_id'),
            'segment_index': segment_index,
            'role': role,
            'review_mode': mode,
            'review_scale': review_scale,
        },
        'segment': {k: v for k, v in segment.items() if k != 'block_ids'},
        'messages': [
            {'role': 'system', 'content': _protocol_system_text()},
            {'role': 'user', 'content': '\n'.join(lines)},
        ],
    }


def build_synthesis_prompt(source_file, role='通用', mode='full-fix', type_hint='', review_scale='auto',
                           manifest_path=None, segment_results_path=None):
    """长合同全局合议：读 manifest + 全部段结构化结果，产出可送 compile_draft 的完整协议 JSON。"""
    if role not in ROLES:
        raise ValueError('role 必须是 甲方、乙方 或 通用')
    if mode not in MODES:
        raise ValueError('LLM 主审仅支持 full-fix 或 risk-only')
    if review_scale not in REVIEW_SCALES:
        raise ValueError('review_scale 必须是 auto、concise、standard 或 deep')
    if not manifest_path or not segment_results_path:
        raise ValueError('全局合议必须提供 document_manifest 与 segment_results')
    manifest, blocks = _load_manifest_for_source(source_file, manifest_path)
    raw = json.loads(Path(segment_results_path).read_text(encoding='utf-8-sig'))
    results = raw.get('results') if isinstance(raw, dict) else raw
    if not isinstance(results, list) or not results:
        raise ValueError('segment_results 必须是非空数组')
    by_seg = {}
    for item in results:
        if isinstance(item, dict) and isinstance(item.get('segment_id'), str):
            by_seg[item['segment_id']] = item
    segs = manifest.get('segments') or []
    missing = [s.get('segment_id') for s in segs if s.get('segment_id') not in by_seg]
    if missing:
        raise ValueError('segment_results 缺少分段：' + '、'.join(str(x) for x in missing))
    ordered = [by_seg[s['segment_id']] for s in segs]
    if role == '通用':
        for item in ordered:
            errors = _segment_stance_errors(item)
            if errors:
                raise ValueError('；'.join(errors))
    hint = (type_hint or '').strip() or '未指定（请依据合同内容自行判断）'
    lines = [
        '请按 system 中的《LLM 主审协议》完成【长合同分段审查·全局合议阶段】。下面给出 document_manifest 与全部 %d 个分段的结构化结果。你是全局合议者，必须基于全量分段结果输出最终完整、严格符合协议的单个 JSON 对象。' % len(segs),
        '',
        '本次任务参数：',
        '- role（审查立场）：%s' % role,
        '- review_mode：%s' % mode,
        '- review_scale（审查尺度请求）：%s' % review_scale,
        '- contract_type_hint（仅供参考，不是判型结论）：%s' % hint,
        '- source_file_sha256：%s' % manifest.get('source_file_sha256'),
        '- source_text_sha256：%s' % manifest.get('source_text_sha256'),
        '- block_count：%s；segment_count：%s' % (manifest.get('block_count'), manifest.get('segment_count')),
        '',
        'document_manifest（全量 block 索引与分段映射）：',
        json.dumps(manifest, ensure_ascii=False),
        '',
        '各分段结构化结果（完整）——按段顺序如下：',
    ]
    for seg in segs:
        lines.append('--- segment %s ---' % seg.get('segment_id'))
        lines.append(json.dumps(by_seg[seg['segment_id']], ensure_ascii=False))
    lines += [
        '',
        '全局合议要求：',
        '1. 合并全部段的 findings/edits/questions；去重、合并相反或重复发现，检查跨段术语、义务—责任、金额—时间、文件链一致性，补足跨段/全局遗漏与整体问题。',
        '2. 形成统一的 A/B-C、self_review（对方/裁判者/履行人员/一致性）、questions、assumptions、not_reviewed、recommended_next_step、overall_conclusion。',
        '3. 最终 output 必须是完整协议 JSON（顶层 applicability、contract_understanding 全字段、findings、edits、self_review、questions、assumptions、not_reviewed、recommended_next_step、overall_conclusion），不是分段 JSON。',
        '4. 保留分段 finding 的业务含义；id 全局唯一且合法（可保留如 S01-F1，或全局重编但 ≤32 字符）。每个 replace/append/delete finding 恰好一条 edit；advice_only/no_change 不得有 edit；full-fix 下该改且能写成条款的必须给出 edit，应删除的用 delete；advice_only 必须在 recommendation 开头写「不写回原因：…」。',
        '5. quote/target_quote 必须逐字来自 manifest 中真实 block_id 的原文（可以引用任一段的 block），且所列块中合计唯一命中；不能凭印象改写引文。不确定时保留分段结果原 quote。',
        '6. 不得因为分段而遗漏实质发现、删除方案或压缩分析；不得直接拼接相互矛盾的结论，必须合并为统一结论。',
        '7. 不得编造未在分段结果或原文中出现的事实、金额、日期、条款；需确认的写入 questions/assumptions。',
        '',
        '请输出完整协议 JSON（顶层对象，不要 Markdown 围栏或额外解释）。',
    ]
    if role == '通用':
        lines.append(_GENERIC_GUIDANCE)
    return {
        'success': True,
        'protocol_version': PROTOCOL_VERSION,
        'context': {
            'protocol_version': PROTOCOL_VERSION,
            'source_file_sha256': manifest.get('source_file_sha256'),
            'source_text_sha256': manifest.get('source_text_sha256'),
            'block_count': manifest.get('block_count'),
            'segment_count': manifest.get('segment_count'),
            'role': role,
            'review_mode': mode,
            'review_scale': review_scale,
        },
        'messages': [
            {'role': 'system', 'content': _protocol_system_text()},
            {'role': 'user', 'content': '\n'.join(lines)},
        ],
    }


def validate_segment_draft(source_file, manifest_path, segment_index, draft_path, expected_version=None, role=None):
    try:
        manifest, blocks = _load_manifest_for_source(source_file, manifest_path, expected_version)
        segments = manifest.get('segments') or []
        idx = int(segment_index)
        if idx < 1 or idx > len(segments):
            return {'success': False, 'stage': 'validation', 'errors': ['segment_index 越界：%s' % segment_index]}
        raw_text = Path(draft_path).read_text(encoding='utf-8-sig')
        try:
            raw = _extract_json(raw_text)
        except Exception as exc:
            return {'success': False, 'stage': 'parse', 'errors': ['模型分段输出不是合法 JSON：%s' % exc]}
        errors = validate_segment_result(segments[idx - 1], raw, blocks)
        if not errors and role == '通用':
            errors = _segment_stance_errors(raw)
        if errors:
            return {'success': False, 'stage': 'validation', 'errors': errors}
        return {'success': True}
    except SourceVersionMismatch as exc:
        return _version_error(exc)
    except Exception as exc:
        return {'success': False, 'stage': 'error', 'errors': [str(exc)]}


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


# 内部审查报告 ≠ 合同修订文本。方法论分析的字段可以留在底稿/界面/批注说明，
# 但 edits[].revised 只能包含准备写进 DOCX 的规范性合同条款文字。这些模式拦截
# 常见的报告元语言/分级/编号/Markdown；它们是防明显串层的技术门禁，不评价条款质量。
_ANALYSIS_LEAK_PATTERNS = [
    (re.compile(r'\*\*|__|`'), 'Markdown 加粗/代码格式'),
    (re.compile(r'(?m)^\s*(?:#{1,6}\s|>\s)'), 'Markdown 标题/引用'),
    (re.compile(r'(?:^|[\n。；;！？])\s*(?:审查意见|审查发现|问题分析|风险分析|风险提示|风险等级|优先级|处理建议|修改建议|修订建议|修订理由|修改理由|拟修订|拟新增|问题分析|风险分析|审查分析|分析结论|自检|复核意见|工作底稿|内部报告|候选法条|候选依据|适用法条|比对视角|交易目的分析|交易模式分析|方案\s*[ABC]|[ABC]\s*方案|首选方案|备选方案|底线方案)\s*[:：]'), '内部审查报告标签'),
    (re.compile(r'审查(?:认为|发现|意见|建议|结论|说明|分析)|(?:模型|LLM)\s*(?:审查|建议|认为|分析|生成)|本次审查|本项(?:发现|审查|分析)|(?:见|详见)(?:审查)?底稿|本报告|不写入合同|写入合同', re.I), '内部报告元语言'),
    (re.compile(r'[\[【(（]\s*(?:F\d+|Q\d+)\s*[\]】）)]'), 'finding/question 编号'),
    (re.compile(r'(?:红色|橙色|黄色|蓝色)\s*[/／·、-]?\s*(?:阻断|高|中|低|优先级)|(?:red|orange|yellow|blue)\s*[/,-]?\s*(?:blocker|high|medium|low|priority)', re.I), '风险分级标签'),
    (re.compile(r'待律师核验|待核验|供律师|模型建议稿|模型审查建议|建议稿'), '审查状态/建议稿元信息'),
    (re.compile(r'(?:交易目的|交易模式|质量层面|审查目的|审查立场|我方立场|复核意见)\s*[:：]'), '方法论分析字段标签'),
    (re.compile(r'分析如下|理由如下|理由为|综上所述|综上分析|据此建议|因此建议|建议修改为|建议修订为'), '评述式/建议式论证语言'),
]


def _contract_text_leaks(text):
    hits = []
    for pattern, label in _ANALYSIS_LEAK_PATTERNS:
        match = pattern.search(text or '')
        if match:
            hits.append(f'{label}“{match.group(0).strip()[:30]}”')
    return _dedupe(hits)


def compile_draft(source_file, raw, role, mode='full-fix', reviewer_label='', requested_scale='auto', accepted_scale=None, gate_out=None, expected_version=None):
    """Validate a methodology-guided LLM draft against real DOCX blocks.

    Returns (result, errors). Gates enforce traceable structure (contract map,
    four functions, three-perspective self review, priority/option consistency)
    while leaving all legal/substantive judgment to the model + reviewing lawyer.
    """
    errors = []
    if role not in ROLES:
        return None, ['role 必须是 甲方、乙方 或 通用']
    if mode not in MODES:
        return None, ['LLM 主审仅支持 full-fix 或 risk-only']
    source = Path(source_file)
    try:
        blocks, text, source_digest = _read_source(source, expected_version)
    except SourceVersionMismatch:
        raise
    except Exception as exc:
        return None, [f'无法读取送审 DOCX：{exc}']
    if not isinstance(raw, dict):
        return None, ['模型输出顶层必须是 JSON 对象']
    by_id = {b['block_id']: b for b in blocks}
    facts = compute_structure_facts(blocks)
    ordinal_by_id = {b['block_id']: i for i, b in enumerate(blocks, 1)}
    starts = {}; cursor = 0
    for b in blocks:
        starts[b['block_id']] = cursor
        cursor += len(b['text']) + 1

    def need_str(value, path, required=True, max_len=None, *, verbatim=False):
        if value is None:
            value = ''
        if not isinstance(value, str):
            errors.append(f'{path}: 必须是字符串')
            return ''
        trimmed = value.strip()
        if required and not trimmed:
            errors.append(f'{path}: 不能为空')
        # 引文与编辑目标按原字符计算命中位置、句界和指纹。
        if not verbatim or not trimmed:
            value = trimmed
        if max_len and len(value) > max_len:
            errors.append(f'{path}: 超过长度上限 {max_len}')
        return value

    def str_list(value, path, max_items=None, max_len=None):
        if value is None:
            return []
        if not isinstance(value, list):
            errors.append(f'{path}: 必须是字符串数组')
            return []
        if max_items and len(value) > max_items:
            errors.append(f'{path}: 超过数量上限 {max_items}')
        out = []
        for j, item in enumerate(value):
            if not isinstance(item, str):
                errors.append(f'{path}[{j}]: 必须是字符串')
                continue
            item = item.strip()
            if max_len and len(item) > max_len:
                errors.append(f'{path}[{j}]: 超过长度上限 {max_len}')
            if item:
                out.append(item)
        return out

    def enum_value(value, path, allowed, hint):
        if not isinstance(value, str) or value.strip() not in allowed:
            errors.append(f'{path}: 必须是 {hint}')
            return ''
        return value.strip()

    def block_list(value, path):
        if value is None:
            return []
        if not isinstance(value, list):
            errors.append(f'{path}: 必须是 block_id 字符串数组')
            return []
        out = []
        for j, bid in enumerate(value):
            if not isinstance(bid, str) or not bid.strip():
                errors.append(f'{path}[{j}]: 必须是有效 block_id')
                continue
            bid = bid.strip()
            if bid not in by_id:
                errors.append(f'{path}[{j}]: 不存在的 block_id“{bid}”')
            elif bid not in out:
                out.append(bid)
        return out

    # ---- 0. 审查尺度声明（模型只能提出；effective_scale 由 Skill 的 Gate Resolver 解析） ----
    raw_applicability = raw.get('applicability')
    applicability = {'proposed_scale': '', 'basis': '', 'characteristics': []}
    if not isinstance(raw_applicability, dict):
        errors.append('applicability: 顶层必须为对象，给出 proposed_scale、basis 与 characteristics（模型只提出尺度，系统按最高尺度决议，不能自降）')
    else:
        applicability['proposed_scale'] = enum_value(raw_applicability.get('proposed_scale'), 'applicability.proposed_scale', SCALES, 'concise、standard 或 deep') or ''
        applicability['basis'] = need_str(raw_applicability.get('basis'), 'applicability.basis', max_len=2000)
        applicability['characteristics'] = str_list(raw_applicability.get('characteristics'), 'applicability.characteristics', max_items=20, max_len=300)
        if not applicability['characteristics']:
            errors.append('applicability.characteristics: 至少列一条你据以建议尺度的合同特征（如正文块数、是否一次性交易、是否含附件/担保/格式条款）')

    # ---- 1. 读懂交易、合同地图与审查定位 ----
    cu_raw = raw.get('contract_understanding')
    if not isinstance(cu_raw, dict):
        errors.append('contract_understanding: 必须是对象')
        cu_raw = {}
    cu = {
        'contract_type': need_str(cu_raw.get('contract_type'), 'contract_understanding.contract_type', max_len=80),
        'type_reasoning': need_str(cu_raw.get('type_reasoning'), 'contract_understanding.type_reasoning', max_len=4000),
        'our_role': need_str(cu_raw.get('our_role'), 'contract_understanding.our_role', max_len=10),
        'subject_matter': need_str(cu_raw.get('subject_matter'), 'contract_understanding.subject_matter', max_len=4000),
        'summary': need_str(cu_raw.get('summary'), 'contract_understanding.summary', max_len=4000),
        'transaction_purpose': need_str(cu_raw.get('transaction_purpose'), 'contract_understanding.transaction_purpose', max_len=4000),
        'review_purpose': enum_value(cu_raw.get('review_purpose'), 'contract_understanding.review_purpose', REVIEW_PURPOSES, 'actual_transaction、decision_reference 或 unclear'),
        'quality_profile': enum_value(cu_raw.get('quality_profile'), 'contract_understanding.quality_profile', QUALITY_PROFILES, 'business、commercial、professional、expert 或 unclear'),
        'depth_reasoning': need_str(cu_raw.get('depth_reasoning'), 'contract_understanding.depth_reasoning', max_len=4000),
        'parties': [], 'classification': [], 'four_functions': [], 'performance_chain': [],
        'key_timeline': str_list(cu_raw.get('key_timeline'), 'contract_understanding.key_timeline', max_items=40, max_len=1500),
        'key_amount_chain': str_list(cu_raw.get('key_amount_chain'), 'contract_understanding.key_amount_chain', max_items=40, max_len=1500),
        'files_and_precedence': str_list(cu_raw.get('files_and_precedence'), 'contract_understanding.files_and_precedence', max_items=40, max_len=1500),
        'cross_references': str_list(cu_raw.get('cross_references'), 'contract_understanding.cross_references', max_items=40, max_len=1500),
        'preliminary_red_flags': str_list(cu_raw.get('preliminary_red_flags'), 'contract_understanding.preliminary_red_flags', max_items=40, max_len=1500),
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

    # 八类轴向定性：每一轴都必须给出判断或明确影响很小/不适用。
    raw_cls = cu_raw.get('classification')
    if not isinstance(raw_cls, list):
        errors.append('contract_understanding.classification: 必须是包含八个轴向对象的数组')
        raw_cls = []
    seen_axes = set()
    for j, item in enumerate(raw_cls):
        path = f'contract_understanding.classification[{j}]'
        if not isinstance(item, dict):
            errors.append(f'{path}: 必须是对象（axis/assessment）')
            continue
        axis = enum_value(item.get('axis'), path + '.axis', CLASSIFICATION_AXES, '规定的八个轴向之一：' + '/'.join(CLASSIFICATION_AXES))
        assessment = need_str(item.get('assessment'), path + '.assessment', max_len=1500)
        if axis and axis in seen_axes:
            errors.append(f'{path}.axis: 轴向“{axis}”重复')
        if axis:
            seen_axes.add(axis)
            cu['classification'].append({'axis': axis, 'assessment': assessment})
    missing_axes = [a for a in CLASSIFICATION_AXES if a not in seen_axes]
    if missing_axes:
        errors.append('contract_understanding.classification: 缺少轴向 ' + '、'.join(missing_axes))

    # 四大功能：每一模块必须被检查并给出定位/评价/缺口。
    raw_funcs = cu_raw.get('four_functions')
    if not isinstance(raw_funcs, list):
        errors.append('contract_understanding.four_functions: 必须是四个功能模块对象的数组')
        raw_funcs = []
    seen_modules = set()
    for j, item in enumerate(raw_funcs):
        path = f'contract_understanding.four_functions[{j}]'
        if not isinstance(item, dict):
            errors.append(f'{path}: 必须是对象（module/block_ids/assessment/gaps）')
            continue
        module = enum_value(item.get('module'), path + '.module', MODULES, '交易主体、交易内容、交易方式或问题处理')
        if module and module in seen_modules:
            errors.append(f'{path}.module: 模块“{module}”重复')
        assessment = need_str(item.get('assessment'), path + '.assessment', max_len=2000)
        gaps = str_list(item.get('gaps'), path + '.gaps', max_items=30, max_len=1000)
        bids = block_list(item.get('block_ids'), path + '.block_ids')
        if module:
            seen_modules.add(module)
            cu['four_functions'].append({'module': module, 'block_ids': bids, 'assessment': assessment, 'gaps': gaps})
    missing_modules = [m for m in MODULES if m not in seen_modules]
    if missing_modules:
        errors.append('contract_understanding.four_functions: 缺少模块 ' + '、'.join(missing_modules))

    # 履约链：每一步保留角色/时间/标准/证据/失败处理，缺口必须显式说出。
    raw_chain = cu_raw.get('performance_chain')
    if not isinstance(raw_chain, list) or not raw_chain:
        errors.append('contract_understanding.performance_chain: 必须是非空数组（至少一个履约步骤）')
        raw_chain = []
    if len(raw_chain) > 60:
        errors.append('contract_understanding.performance_chain: 超过步骤数量上限 60')
    for j, item in enumerate(raw_chain):
        path = f'contract_understanding.performance_chain[{j}]'
        if not isinstance(item, dict):
            errors.append(f'{path}: 必须是对象')
            continue
        step = {
            'step': need_str(item.get('step'), path + '.step', max_len=200),
            'actor': need_str(item.get('actor'), path + '.actor', max_len=300),
            'timing': need_str(item.get('timing'), path + '.timing', max_len=500),
            'action': need_str(item.get('action'), path + '.action', max_len=1000),
            'standard_or_deliverable': need_str(item.get('standard_or_deliverable'), path + '.standard_or_deliverable', max_len=1500),
            'evidence': need_str(item.get('evidence'), path + '.evidence', max_len=1000),
            'failure_handling': need_str(item.get('failure_handling'), path + '.failure_handling', max_len=1500),
            'block_ids': block_list(item.get('block_ids'), path + '.block_ids'),
        }
        cu['performance_chain'].append(step)

    # ---- 2. 实质审查发现（三比对/场景推演后的结构化问题台账） ----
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
        elif sanitize(fid) != fid:
            # Edits and questions must still name the same finding in the published report.
            errors.append(f'{path}.id: 标识会被脱敏改写，请改用 F1 等简短唯一编号并同步修改所有引用')
        priority = enum_value(item.get('priority'), path + '.priority', PRIORITIES, 'red、orange、yellow 或 blue（红/橙/黄/蓝风险分级）')
        module = enum_value(item.get('module'), path + '.module', FINDING_MODULES, '交易主体、交易内容、交易方式、问题处理或整体')
        issue_nature = enum_value(item.get('issue_nature'), path + '.issue_nature', ISSUE_NATURES, 'legality、imbalance、clarity、structure、evidence 或 language')
        opinion_type = enum_value(item.get('opinion_type'), path + '.opinion_type', OPINION_TYPES, 'explain、suggest、question、remind 或 warn')
        action = enum_value(item.get('action'), path + '.action', ACTIONS, 'replace、append、delete、advice_only 或 no_change')
        if mode == 'risk-only' and action in EDIT_ACTIONS:
            errors.append(f'{path}.action: risk-only 只能给 advice_only 或 no_change，不得要求写回修订')
        if priority in ('red', 'orange') and action == 'no_change':
            errors.append(f'{path}.action: priority={priority} 不得标为 no_change；至少应为 advice_only 并给出处理/缓释建议')
        lenses = []
        raw_lenses = item.get('lenses')
        if not isinstance(raw_lenses, list) or not raw_lenses:
            errors.append(f'{path}.lenses: 必须是非空数组（agreed_vs_statutory/reality_vs_ideal/clause_vs_clause）')
            raw_lenses = []
        for j, lens in enumerate(raw_lenses):
            val = enum_value(lens, f'{path}.lenses[{j}]', LENSES, 'agreed_vs_statutory、reality_vs_ideal 或 clause_vs_clause')
            if val and val not in lenses:
                lenses.append(val)
        block_ids = block_list(item.get('block_ids'), path + '.block_ids')
        quote = need_str(item.get('quote'), path + '.quote', required=False, max_len=MAX_QUOTE_CHARS, verbatim=True)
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
                    evidence.append({'role': 'primary', 'block_id': bid, 'location': _location(by_id[bid], ordinal_by_id[bid]),
                                     'start': idx, 'end': idx + len(quote), 'quote': quote, 'text_hash': text_hash(quote)})
        raw_related = item.get('related_quotes', [])
        if raw_related is None:
            raw_related = []
        if not isinstance(raw_related, list):
            errors.append(f'{path}.related_quotes: 必须是数组')
            raw_related = []
        if len(raw_related) > MAX_RELATED_QUOTES:
            errors.append(f'{path}.related_quotes: 超过数量上限 {MAX_RELATED_QUOTES}')
        for k, rel in enumerate(raw_related):
            rpath = f'{path}.related_quotes[{k}]'
            if not isinstance(rel, dict):
                errors.append(f'{rpath}: 必须是对象（block_id/quote）')
                continue
            rbid = need_str(rel.get('block_id'), rpath + '.block_id', max_len=200)
            rquote = need_str(rel.get('quote'), rpath + '.quote', max_len=MAX_QUOTE_CHARS, verbatim=True)
            if rbid and rbid not in by_id:
                errors.append(f'{rpath}.block_id: 不存在的 block_id“{rbid}”')
                continue
            if not rbid or not rquote:
                continue
            hits = _scan(by_id[rbid], rquote)
            if not hits:
                errors.append(f'{rpath}.quote: 不是所在正文块的逐字原文（关联条款引文也不得改写或编造）')
            elif len(hits) > 1:
                errors.append(f'{rpath}.quote: 在该段出现 {len(hits)} 次，无法唯一定位；请带足上下文')
            else:
                idx = hits[0]
                evidence.append({'role': 'related', 'block_id': rbid, 'location': _location(by_id[rbid], ordinal_by_id[rbid]),
                                 'start': idx, 'end': idx + len(rquote), 'quote': rquote, 'text_hash': text_hash(rquote)})
        analysis = need_str(item.get('analysis'), path + '.analysis', max_len=8000)
        agreed = need_str(item.get('agreed_consequence'), path + '.agreed_consequence', max_len=4000)
        statutory = need_str(item.get('statutory_analysis'), path + '.statutory_analysis', max_len=6000)
        candidates = str_list(item.get('legal_basis_candidates'), path + '.legal_basis_candidates', max_items=20, max_len=300)
        if priority == 'red' and issue_nature == 'legality' and not candidates:
            errors.append(f'{path}.legal_basis_candidates: priority=red 且 issue_nature=legality 必须给出至少一条候选法律/标准依据（待核验）')
        recommendation = need_str(item.get('recommendation'), path + '.recommendation', max_len=4000)
        if (mode == 'full-fix' and action == 'advice_only'
                and not re.match(r'不写回原因\s*[:：].*[^\W_]', recommendation, re.DOTALL)):
            errors.append(f'{path}.recommendation: full-fix 模式下 advice_only 必须在开头写「不写回原因：…」，说明为何确需提示/待当事人决定且不能写成 replace/append/delete（不得只把可执行改法留在 options/recommendation 里）')
        raw_options = item.get('options')
        if not isinstance(raw_options, dict):
            errors.append(f'{path}.options: 必须是对象（primary/fallback/bottom_line）')
            raw_options = {}
        options = {
            'primary': need_str(raw_options.get('primary'), path + '.options.primary', max_len=3000),
            'fallback': need_str(raw_options.get('fallback'), path + '.options.fallback', required=False, max_len=3000),
            'bottom_line': need_str(raw_options.get('bottom_line'), path + '.options.bottom_line', required=False, max_len=3000),
        }
        if priority in ('red', 'orange') and not (options['fallback'] or options['bottom_line']):
            errors.append(f'{path}.options: priority={priority} 除 primary（A 争取）外，还必须给出 fallback（B 可谈）或 bottom_line（C 底线/替代缓释）至少一档')
        finding = {
            'id': fid,
            'priority': priority,
            'severity': SEVERITY_BY_PRIORITY.get(priority, ''),
            'category': need_str(item.get('category'), path + '.category', max_len=80),
            'title': need_str(item.get('title'), path + '.title', max_len=200),
            'module': module,
            'issue_nature': issue_nature,
            'opinion_type': opinion_type,
            'lenses': lenses,
            'block_ids': block_ids,
            'quote': quote,
            'evidence': evidence,
            'analysis': analysis,
            'agreed_consequence': agreed,
            'statutory_analysis': statutory,
            'legal_basis_candidates': candidates,
            'recommendation': recommendation,
            'options': options,
            'action': action,
        }
        findings.append(finding)
        if not fid.startswith('_') and fid not in findings_by_id:
            findings_by_id[fid] = finding

    # ---- 3. 可执行修订：仅完整、可验证、无编造事实的句段 ----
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
            errors.append(f'{path}.action: 可执行编辑只能是 replace、append 或 delete')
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
        is_delete = action == 'delete'
        revised = need_str(item.get('revised'), path + '.revised', required=not is_delete, max_len=MAX_REVISED_CHARS)
        if is_delete and revised:
            errors.append(f'{path}.revised: delete 不得填写替换文字；如需保留新条款，请改用 replace 并同步调整 finding')
        if revised and PLACEHOLDER.search(revised):
            errors.append(f'{path}.revised: 可执行修订不得包含【…】或连续下划线等占位符；缺失事实请改为 advice_only 并在 questions 中追问')
        if revised:
            leaks = _contract_text_leaks(revised)
            if leaks:
                errors.append(f'{path}.revised: 合同修订文本只能包含拟写入合同的规范性条款文字，不得混入内部审查报告内容（检测到：{"、".join(leaks)}）。交易目的、交易模式、问题分析、约定/法定后果、风险分级、A/B/C 方案、理由、追问与模型元信息应留在 findings/options/self_review/questions/overall_conclusion 等内部字段，不得写入 revised；无条款可写请改为 advice_only')
        reason = need_str(item.get('reason'), path + '.reason', required=False, max_len=2000)
        if action in ('replace', 'delete'):
            bid = need_str(item.get('block_id'), path + '.block_id', max_len=200)
            block = by_id.get(bid)
            target = need_str(item.get('target_quote'), path + '.target_quote', max_len=MAX_QUOTE_CHARS, verbatim=True)
            if block is None:
                errors.append(f'{path}.block_id: 不存在的 block_id“{bid}”')
            else:
                from docx_redliner import _editable
                if block.get('in_table'):
                    errors.append(f'{path}.block_id: 表格内文字暂不支持自动替换；请把该发现设为 advice_only 或选择正文中的可编辑句段')
                elif not _editable(block):
                    errors.append(f'{path}.block_id: 该段含复杂格式/已有修订或批注，不能安全自动替换；请把该发现设为 advice_only')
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
            if action == 'replace':
                if target and revised == target.strip():
                    errors.append(f'{path}.revised: replace 与目标原文相同；请提供有效改动，或改用 no_change 并移除该编辑')
                edit = {'finding_id': fid, 'action': 'replace', 'block_id': bid, 'start': idx,
                        'end': (idx + len(target)) if idx >= 0 else -1, 'target_quote': target,
                        'text_sha256': text_hash(target) if target else '', 'revised': revised, 'reason': reason}
            else:
                edit = {'finding_id': fid, 'action': 'delete', 'block_id': bid, 'start': idx,
                        'end': (idx + len(target)) if idx >= 0 else -1, 'target_quote': target,
                        'text_sha256': text_hash(target) if target else '', 'reason': reason}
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
            errors.append(f'findings[{finding["id"]}]: action={act} 不允许附带编辑（仅 replace/append/delete 可生成修订）')
    if mode == 'risk-only' and edits:
        errors.append('review_mode=risk-only 时 edits 必须为空；不得提出写回修订')
    range_edits = [e for e in edits if e['action'] in ('replace', 'delete') and e['start'] >= 0]
    by_block = {}
    for edit in range_edits:
        by_block.setdefault(edit['block_id'], []).append(edit)
    for bid, items in by_block.items():
        ordered = sorted(items, key=lambda e: e['start'])
        for prev, cur in zip(ordered, ordered[1:]):
            if cur['start'] < prev['end']:
                errors.append(f'edits: finding {prev["finding_id"]} 与 {cur["finding_id"]} 在同一正文块的替换区间重叠，请合并为一个修订或调整目标句段')

    # ---- 4. 自我复核、追问、假设、未审边界与总体意见 ----
    raw_sr = raw.get('self_review')
    if not isinstance(raw_sr, dict):
        errors.append('self_review: 必须是对象（三种换位 + 一致性复核）')
        raw_sr = {}
    self_review = {key: need_str(raw_sr.get(key), 'self_review.' + key, max_len=4000) for key in SELF_REVIEW_FIELDS}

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
        if sanitize(qid) != qid:
            errors.append(f'{path}.id: 问题标识会被脱敏改写，请改用 Q1 等简短唯一编号')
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
    assumptions = str_list(raw.get('assumptions'), 'assumptions', max_items=40, max_len=2000)
    model_not_reviewed = str_list(raw.get('not_reviewed'), 'not_reviewed', max_items=40, max_len=2000)
    next_step = enum_value(raw.get('recommended_next_step'), 'recommended_next_step', NEXT_STEPS, 'fix_before_signing、negotiate、sign_with_mitigation、sign_as_is 或 insufficient_information')
    overall = need_str(raw.get('overall_conclusion'), 'overall_conclusion', max_len=6000)

    priorities = {f['priority'] for f in findings if f['priority']}
    if 'red' in priorities and next_step and next_step != 'fix_before_signing':
        errors.append('recommended_next_step: 存在 red（阻断）发现时只能是 fix_before_signing，不得给其他结论')
    if 'red' not in priorities and 'orange' in priorities and next_step == 'sign_as_is':
        errors.append('recommended_next_step: 存在 orange（高）发现时不得给 sign_as_is（按现状可签）')

    # ---- 4b. 审查尺度解析与门禁画像（Gate Resolver，v0.2） ----
    has_replace = any(e.get('action') == 'replace' for e in edits)
    has_append = any(e.get('action') == 'append' for e in edits)
    has_delete = any(e.get('action') == 'delete' for e in edits)
    has_executable_edit = bool(edits) or any(f.get('action') in EDIT_ACTIONS for f in findings)
    has_related_quotes = any(ev['role'] == 'related' for f in findings for ev in f['evidence'])
    outputs_ctx = {
        'priorities': priorities,
        'has_related_quotes': has_related_quotes,
        'has_replace': has_replace,
        'has_append': has_append,
        'has_delete': has_delete,
        'has_executable_edit': has_executable_edit,
        'engine_llm': True,
    }
    gate_profile = resolve_gate_profile(applicability, {'review_scale': requested_scale}, facts, outputs_ctx)
    effective_scale = gate_profile['effective_scale']
    if gate_out is not None:
        gate_out['effective_scale'] = effective_scale
        gate_out['gate_profile'] = gate_profile

    if effective_scale == 'deep':
        for finding in findings:
            if finding.get('priority') in ('red', 'orange'):
                opts = finding.get('options') or {}
                if not (opts.get('fallback') and opts.get('bottom_line')):
                    errors.append(f"findings[{finding.get('id')}].options: deep 尺度下 red/orange 发现须同时给出 fallback 与 bottom_line（更完整的 A/B-C）")
        if not cu.get('files_and_precedence'):
            errors.append('contract_understanding.files_and_precedence: deep 尺度下必须至少一条（无附件/补充协议也须写明“仅见正文，无附件”）')
        if not assumptions:
            errors.append('assumptions: deep 尺度下必须至少列一条前提假设（无则写明“无明示假设”并说明）')

    proposed_scale = applicability.get('proposed_scale') or ''
    accepted = accepted_scale if accepted_scale in SCALES else None
    if proposed_scale in SCALES and SCALE_RANK[effective_scale] > SCALE_RANK[proposed_scale]:
        already_accepted = accepted is not None and SCALE_RANK[accepted] >= SCALE_RANK[effective_scale]
        if not already_accepted:
            errors.append(f"applicability.proposed_scale: 生效审查尺度已按请求/结构地板/产出特征自动升为 {effective_scale}（高于你的建议 {proposed_scale}）；模型不能降低系统尺度。请按 {effective_scale} 尺度补全方法论结构后重新输出完整 JSON。")

    if role == '通用':
        errors.extend(_generic_errors(findings, questions, edits, {
            'contract_understanding': {k: v for k, v in cu.items() if k != 'parties'},
            'applicability': applicability, 'self_review': self_review, 'overall_conclusion': overall,
            'assumptions': assumptions, 'not_reviewed': model_not_reviewed,
        }, final=True))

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
            'priority': finding['priority'],
            'severity': finding['severity'],
            'module': finding['module'],
            'issue_nature': finding['issue_nature'],
            'opinion_type': finding['opinion_type'],
            'lenses': finding['lenses'],
            'options': finding['options'],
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
            risk['revised'] = edit.get('revised', '')
            risk['revision_source'] = {'kind': 'llm_review', 'protocol': PROTOCOL_VERSION, 'finding_id': fid}
            if act in ('replace', 'delete'):
                a = starts[edit['block_id']] + edit['start']; z = starts[edit['block_id']] + edit['end']
                if text_hash(text[a:z]) != edit['text_sha256']:
                    return None, ['内部错误：替换目标指纹复核失败，未生成计划']
                risk['evidence_locations'] = [{'start': a, 'end': z, 'text_hash': edit['text_sha256']}]
            elif act == 'append':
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
        'applicability': applicability,
        'effective_scale': effective_scale,
        'scale_triggers': gate_profile['scale_triggers'],
        'gate_profile': gate_profile,
        'contract_type': cu['contract_type'],
        'type_note': '由 LLM 阅读合同内容后判断；用户类型线索仅作参考',
        'contract_understanding': cu,
        'findings': findings,
        'edits': edits,
        'self_review': self_review,
        'recommended_next_step': next_step,
        'questions': questions,
        'assumptions': assumptions,
        'not_reviewed': _dedupe(model_not_reviewed + SYSTEM_LIMITATIONS),
        'overall_conclusion': overall,
        'risks': risks,
        'outcome': 'edits_proposed' if any(r['fix_scope'] == 'in' for r in risks) else 'no_revisions',
        'review_scope': {
            'basis': '送审 DOCX 的最终可见正文块（含正文及表格文字；不含页眉页脚、文本框、图片、未提交附件及外部证据）',
            'included': ['LLM 交易定位、八轴定性、合同地图与履约链', 'LLM 三比对（约定—法定、现实—理想、条款—条款）与场景推演', 'LLM 风险分级、法律分析、修订起草/追问与 A/B/C 方案', 'LLM 三视角自我复核与总体意见', '工具校验引文/目标原文、生成计划并回读实际写回'],
            'not_reviewed': _dedupe(model_not_reviewed + SYSTEM_LIMITATIONS),
        },
        'reviewer': {'engine': 'llm', 'label': (reviewer_label or '未标注模型').strip(), 'protocol_version': PROTOCOL_VERSION},
        'reviewed_at': datetime.now().isoformat(timespec='seconds'),
        'disclaimer': '本底稿是 LLM 依据技能主审协议与方法手册生成的审查意见草稿，不是已核验的法律意见。事实、法律适用、法条现行有效性及交易判断均须由执业律师复核；工具只核验引文定位、文档完整性与写回技术状态。',
    }
    # Use the real planner as a second technical gate before any file is written.
    if mode != 'risk-only':
        try:
            plan = build_revision_plan(str(source), result)
        except SourceVersionMismatch:
            raise
        except Exception as exc:
            return None, [f'修订计划校验失败：{exc}']
        bad = [e for e in plan.get('entries', []) if e.get('status') != 'ready']
        if bad:
            msgs = []
            for entry in bad:
                msgs.append(f"修订计划条目不满足写回条件（{entry.get('risk_id')}）：{'；'.join(entry.get('reasons', []))}")
            return None, msgs
    return result, []


def review_contract(source_file, raw, role, mode='full-fix', reviewer_label='', out_path=None, emit_docx=False, requested_scale='auto', accepted_scale=None, manifest_path=None, expected_version=None):
    gate_out = {}
    try:
        result, errors = compile_draft(source_file, raw, role, mode, reviewer_label, requested_scale,
                                       accepted_scale, gate_out, expected_version)
    except SourceVersionMismatch as exc:
        return _version_error(exc)
    if errors:
        failure = {'success': False, 'stage': 'validation', 'errors': errors}
        if gate_out.get('effective_scale'):
            failure['effective_scale'] = gate_out['effective_scale']
            failure['gate_profile'] = gate_out.get('gate_profile')
        return failure
    if manifest_path:
        try:
            _manifest, _manifest_blocks = _load_manifest_for_source(source_file, manifest_path, expected_version)
        except SourceVersionMismatch as exc:
            return _version_error(exc)
        except Exception as exc:
            return {'success': False, 'stage': 'validation', 'errors': [str(exc)]}
        result['document_manifest'] = _manifest
        result['segmentation'] = {
            'enabled': True,
            'segment_count': _manifest.get('segment_count'),
            'manifest_version': _manifest.get('manifest_version'),
        }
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
                stage_report_parts(str(out_dir), report_result, td, staged)
                md_temporary = str(Path(td) / 'report.md')
                write_text(md_temporary, render_llm_markdown(report_result))
                staged[str(out_dir / '审查底稿.md')] = md_temporary
            if file_hash(str(source)) != result['source_file_sha256']:
                raise SourceVersionMismatch('生成期间输入文件发生变化，未发布产物')
            publish_bundle(staged, [str(source)])
    else:
        if not executable:
            result['outcome'] = 'no_revisions'
            result.pop('emitted', None)
        report_result = sanitize(result)
        payload = json.dumps({'success': True, 'data': report_result}, ensure_ascii=False, indent=2)
        if report_target:
            if file_hash(str(source)) != result['source_file_sha256']:
                raise SourceVersionMismatch('生成期间输入文件发生变化，未发布产物')
            out_dir = Path(report_target).parent
            out_dir.mkdir(parents=True, exist_ok=True)
            with tempfile.TemporaryDirectory(prefix='contract-review-llm-') as td:
                temporary = str(Path(td) / 'report.json')
                write_text(temporary, payload)
                staged = {report_target: temporary}
                stage_report_parts(str(out_dir), report_result, td, staged)
                md_temporary = str(Path(td) / 'report.md')
                write_text(md_temporary, render_llm_markdown(report_result))
                staged[str(out_dir / '审查底稿.md')] = md_temporary
                publish_bundle(staged, [str(source)])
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
    p.add_argument('--scale', dest='review_scale', default='auto', choices=list(REVIEW_SCALES), help='审查尺度请求（默认 auto）')
    r = sub.add_parser('review', help='校验模型输出、形成审查底稿并按需写回')
    r.add_argument('--file', required=True)
    r.add_argument('--role', required=True, choices=list(ROLES))
    r.add_argument('--mode', default='full-fix', choices=list(MODES))
    r.add_argument('--draft', required=True, help='模型原始输出文件（JSON 文本）')
    r.add_argument('--out', help='审查底稿 JSON 输出路径（存在时拒绝覆盖）')
    r.add_argument('--emit-docx', action='store_true', help='对通过校验的可执行修订生成真实修订版/清洁版；无修订时只产出底稿')
    r.add_argument('--reviewer-label', default='', help='仅写入底稿的模型/通道来源标注，不含密钥')
    r.add_argument('--type', dest='ctype', default='', help='用户给出的类型线索（仅记录，不替代模型判型）')
    r.add_argument('--scale', dest='review_scale', default='auto', choices=list(REVIEW_SCALES), help='审查尺度请求（默认 auto）')
    r.add_argument('--accepted-scale', dest='accepted_scale', default=None, choices=list(SCALES), help='上一轮已告知模型的生效尺度（仅自动升级后的重验使用）')
    r.add_argument('--manifest', dest='manifest', default=None, help='长合同 document_manifest 路径；提供时把分段字段写入底稿')
    m = sub.add_parser('manifest', help='生成长合同分段 document_manifest（不调模型）')
    m.add_argument('--file', required=True)
    m.add_argument('--max-chars', dest='max_chars', type=int, default=0)
    m.add_argument('--max-blocks', dest='max_blocks', type=int, default=0)
    sp = sub.add_parser('segment-prompt', help='生成长合同第 N 段的分段审查消息（只含本段正文块）')
    sp.add_argument('--file', required=True)
    sp.add_argument('--role', default='通用', choices=list(ROLES))
    sp.add_argument('--mode', default='full-fix', choices=list(MODES))
    sp.add_argument('--type', dest='ctype', default='')
    sp.add_argument('--scale', dest='review_scale', default='auto', choices=list(REVIEW_SCALES))
    sp.add_argument('--manifest', required=True)
    sp.add_argument('--segment-index', dest='segment_index', type=int, required=True)
    gp = sub.add_parser('synthesis-prompt', help='生成长合同全局合议消息（manifest + 各分段结果）')
    gp.add_argument('--file', required=True)
    gp.add_argument('--role', default='通用', choices=list(ROLES))
    gp.add_argument('--mode', default='full-fix', choices=list(MODES))
    gp.add_argument('--type', dest='ctype', default='')
    gp.add_argument('--scale', dest='review_scale', default='auto', choices=list(REVIEW_SCALES))
    gp.add_argument('--manifest', required=True)
    gp.add_argument('--segment-results', dest='segment_results', required=True)
    sv = sub.add_parser('segment-validate', help='校验单个分段结果的最小证据/命名空间约束')
    sv.add_argument('--file', required=True)
    sv.add_argument('--manifest', required=True)
    sv.add_argument('--segment-index', dest='segment_index', type=int, required=True)
    sv.add_argument('--draft', required=True)
    sv.add_argument('--role', choices=ROLES)
    for parser in (r, sv):
        parser.add_argument('--expected-version', nargs=2, metavar=('FILE_SHA256', 'TEXT_SHA256'),
                            help='本次送审原件与正文的 SHA-256，须与校验所读版本一致')
    args = ap.parse_args(argv)
    expected_version = None
    if getattr(args, 'expected_version', None):
        expected_version = {'source_file_sha256': args.expected_version[0],
                            'source_text_sha256': args.expected_version[1]}
    try:
        if args.command == 'manifest':
            source = Path(args.file)
            if not source.is_file() or source.suffix.lower() != '.docx':
                raise ValueError('LLM 主审当前仅接受 .docx 合同')
            blocks, text, source_digest = _read_source(source)
            manifest = build_document_manifest(blocks, source_digest, text_hash(text), args.max_chars or None, args.max_blocks or None)
            print(json.dumps({'success': True, 'manifest': manifest}, ensure_ascii=False))
            return 0
        if args.command == 'segment-prompt':
            out = build_segment_prompt(args.file, args.role, args.mode, args.ctype, args.review_scale, args.manifest, args.segment_index)
            print(json.dumps(out, ensure_ascii=False))
            return 0
        if args.command == 'synthesis-prompt':
            out = build_synthesis_prompt(args.file, args.role, args.mode, args.ctype, args.review_scale, args.manifest, args.segment_results)
            print(json.dumps(out, ensure_ascii=False))
            return 0
        if args.command == 'segment-validate':
            verdict = validate_segment_draft(args.file, args.manifest, args.segment_index, args.draft, expected_version, args.role)
            print(json.dumps(verdict, ensure_ascii=False))
            return 0 if verdict.get('success') else 1
        if args.command == 'prompt':
            out = build_prompt(args.file, args.role, args.mode, args.ctype, args.review_scale)
            print(json.dumps(out, ensure_ascii=False))
            return 0
        raw_text = Path(args.draft).read_text(encoding='utf-8-sig')
        try:
            raw = _extract_json(raw_text)
        except Exception as exc:
            if expected_version:
                _read_source(args.file, expected_version)
            print(json.dumps({'success': False, 'stage': 'parse', 'errors': [f'模型输出不是合法 JSON：{exc}']}, ensure_ascii=False))
            return 1
        summary = review_contract(args.file, raw, args.role, args.mode, args.reviewer_label, args.out, args.emit_docx,
                                  args.review_scale, args.accepted_scale, args.manifest, expected_version)
        print(json.dumps(sanitize(summary), ensure_ascii=False))
        return 0 if summary.get('success') else 1
    except Exception as exc:
        failure = _version_error(exc) if isinstance(exc, SourceVersionMismatch) else {
            'success': False, 'stage': 'error', 'error': str(exc)}
        print(json.dumps(sanitize(failure), ensure_ascii=False))
        return 1


if __name__ == '__main__':
    sys.exit(main())
