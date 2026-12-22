"""审查尺度解析与门禁自动匹配（SPEC v0.2 FR-4-09 / §8.5 Gate Resolver）。

设计口径：
- 尺度只分三档：concise < standard < deep。
- effective_scale 取「用户要求、DOCX 结构地板、模型建议、产出特征」四者的最高值；
  模型只能提出，不能把系统解析出的地板降为简写。
- 门禁有声明式元数据：always（硬不变量，任何尺度不可关闭）、when（动作/结果条件，
  由本轮真实产出自动判断）、scale（达到某尺度才启用）。本模块只决定「门禁画像」；
  具体校验仍由 llm_review.compile_draft 与 Node 服务端写回门禁执行。
- gate_profile 记录生效尺度、触发依据、启用/未启用的门禁 ID 与原因，供底稿追溯。

结构地板的阈值是复杂度启发式（不是法律风险判断）；上线前用真实样本校准。
"""

from __future__ import annotations

import re

SCALES = ('concise', 'standard', 'deep')
SCALE_RANK = {'concise': 1, 'standard': 2, 'deep': 3}
REVIEW_SCALES = ('auto',) + SCALES
GATE_METADATA_VERSION = 'gate-meta/1'

# DOCX 可观测结构指标的地板阈值（配置项；不得解释为法律风险）。
SCALE_FLOOR_CONFIG = {
    'standard': {'block_count': 30, 'char_count': 4000, 'table_blocks': 4, 'document_chain_refs': 2},
    'deep': {'block_count': 120, 'char_count': 12000, 'table_blocks': 20, 'document_chain_refs': 6},
}
_FACT_LABELS = {
    'block_count': '正文块数',
    'char_count': '正文字符数',
    'table_blocks': '表格块数',
    'document_chain_refs': '文件链引用块数',
}
# 纯文本结构启发式：只在事实层统计“提到附件/补充协议等的块数”，不判定法律意义。
_DOC_CHAIN_RE = re.compile(r'附件|附则|补充协议|主协议|订单|报价单|确认单|备忘录|验收单|对账单|结算单|授权委托书')

# 声明式门禁元数据。scope: always=硬不变量；when=动作/结果条件；scale=达到 min_scale 才启用。
GATE_DEFINITIONS = [
    {'id': 'G-01', 'title': '输入校验（角色/模式/引擎/扩展名/大小/脚本）', 'scope': 'always', 'phase': 'server', 'condition': None, 'min_scale': None},
    {'id': 'G-02', 'title': 'LLM 模型通道与隐私预检', 'scope': 'always', 'phase': 'server', 'condition': None, 'min_scale': None},
    {'id': 'G-03', 'title': '启动时遗留 running 收口 failed', 'scope': 'always', 'phase': 'server', 'condition': None, 'min_scale': None},
    {'id': 'G-04', 'title': '模型输出 JSON/字段/枚举/长度/ID', 'scope': 'always', 'phase': 'compile', 'condition': None, 'min_scale': None},
    {'id': 'G-04a', 'title': '方法论结构（八轴/四模块/履约链/复核）', 'scope': 'always', 'phase': 'compile', 'condition': None, 'min_scale': None},
    {'id': 'G-04b', 'title': 'applicability 尺度声明与自动升级重验', 'scope': 'always', 'phase': 'compile', 'condition': None, 'min_scale': None},
    {'id': 'G-05', 'title': '审查立场一致', 'scope': 'always', 'phase': 'compile', 'condition': None, 'min_scale': None},
    {'id': 'G-06', 'title': '主引文逐字唯一', 'scope': 'always', 'phase': 'compile', 'condition': None, 'min_scale': None},
    {'id': 'G-06a', 'title': '关联引文逐字唯一', 'scope': 'when', 'phase': 'compile', 'condition': 'has_related_quotes', 'min_scale': None},
    {'id': 'G-07', 'title': 'replace 目标可编辑且为完整句段', 'scope': 'when', 'phase': 'compile', 'condition': 'has_replace', 'min_scale': None},
    {'id': 'G-08', 'title': 'revised 文本安全/无占位符', 'scope': 'when', 'phase': 'compile', 'condition': 'has_executable_edit', 'min_scale': None},
    {'id': 'G-09', 'title': 'finding action/edit 一致', 'scope': 'always', 'phase': 'compile', 'condition': None, 'min_scale': None},
    {'id': 'G-10', 'title': '分级/方案/候选依据', 'scope': 'always', 'phase': 'compile', 'condition': None, 'min_scale': None},
    {'id': 'G-11', 'title': '分级与下一步结论一致', 'scope': 'always', 'phase': 'compile', 'condition': None, 'min_scale': None},
    {'id': 'G-12', 'title': '报告与合同通道隔离', 'scope': 'when', 'phase': 'compile', 'condition': 'has_executable_edit', 'min_scale': None},
    {'id': 'G-13', 'title': '修订计划二次校验', 'scope': 'when', 'phase': 'compile', 'condition': 'has_executable_edit', 'min_scale': None},
    {'id': 'G-14', 'title': '输出定位与 outcome 合法', 'scope': 'when', 'phase': 'service', 'condition': 'engine_llm', 'min_scale': None},
    {'id': 'G-15', 'title': '真修订痕迹/清洁版/回读', 'scope': 'when', 'phase': 'service', 'condition': 'outcome_revisions_emitted', 'min_scale': None},
    {'id': 'G-16', 'title': '原件完整性（SHA 前后一致）', 'scope': 'when', 'phase': 'service', 'condition': 'has_executable_edit', 'min_scale': None},
    {'id': 'G-17', 'title': '写回完整（applied+appended=计划数，skipped=0）', 'scope': 'when', 'phase': 'service', 'condition': 'outcome_revisions_emitted', 'min_scale': None},
    {'id': 'G-18', 'title': '无修订一致', 'scope': 'when', 'phase': 'service', 'condition': 'outcome_no_revisions', 'min_scale': None},
    {'id': 'G-19', 'title': '原子发布/不覆盖', 'scope': 'when', 'phase': 'service', 'condition': 'outcome_revisions_emitted', 'min_scale': None},
    {'id': 'G-20', 'title': '清洁版语义', 'scope': 'when', 'phase': 'service', 'condition': 'outcome_revisions_emitted', 'min_scale': None},
    {'id': 'S-DEEP-01', 'title': 'deep：red/orange 发现须给全 A/B/C 三档方案', 'scope': 'scale', 'phase': 'compile', 'condition': None, 'min_scale': 'deep'},
    {'id': 'S-DEEP-02', 'title': 'deep：须交代文件链/附件与优先顺序', 'scope': 'scale', 'phase': 'compile', 'condition': None, 'min_scale': 'deep'},
    {'id': 'S-DEEP-03', 'title': 'deep：须显式列出假设', 'scope': 'scale', 'phase': 'compile', 'condition': None, 'min_scale': 'deep'},
]


def _scale(value):
    return value if value in SCALES else None


def compute_structure_facts(blocks):
    """从真实正文块计算纯结构指标（不做法律判断，不下关键词结论）。"""
    texts = [str(b.get('text') or '') for b in (blocks or [])]
    return {
        'block_count': len(texts),
        'char_count': sum(len(t) for t in texts),
        'table_blocks': sum(1 for b in (blocks or []) if b.get('in_table')),
        'document_chain_refs': sum(1 for t in texts if _DOC_CHAIN_RE.search(t)),
    }


def structure_floor(facts):
    """返回 (结构地板尺度, 命中原因列表)。无命中则为 concise。"""
    facts = facts or {}
    for level in ('deep', 'standard'):
        hits = []
        for key, threshold in SCALE_FLOOR_CONFIG[level].items():
            value = int(facts.get(key, 0) or 0)
            if value >= threshold:
                hits.append('%s %s≥%s' % (_FACT_LABELS.get(key, key), value, threshold))
        if hits:
            return level, ['%s（%s）' % (level, '；'.join(hits))]
    return 'concise', []


def resolve_gate_profile(applicability=None, request=None, facts=None, outputs=None):
    """按 SPEC §5.9/§8.5 取最高尺度并生成门禁画像（不执行校验）。

    applicability: 模型顶层 applicability（proposed_scale/basis/characteristics）。
    request: {'review_scale': 'auto'|'concise'|'standard'|'deep'}。
    facts: compute_structure_facts() 的结果。
    outputs: {priorities, has_related_quotes, has_replace, has_append, has_executable_edit,
              engine_llm, outcome_revisions_emitted, outcome_no_revisions}。
    """
    request = request or {}
    facts = facts or {}
    outputs = outputs or {}
    requested = request.get('review_scale') or 'auto'
    if requested not in REVIEW_SCALES:
        requested = 'auto'
    app = applicability if isinstance(applicability, dict) else {}
    proposed = _scale(app.get('proposed_scale')) or ''

    candidates = []  # (scale, trigger dict)
    if requested in SCALES:
        candidates.append((requested, {'kind': 'request', 'scale': requested,
                                       'reason': '用户/任务指定最低审查尺度 %s' % requested}))
    floor, hits = structure_floor(facts)
    if hits:
        candidates.append((floor, {'kind': 'structure', 'scale': floor,
                                   'reason': '结构地板：' + '；'.join(hits)}))
    if proposed:
        basis = str(app.get('basis') or '').strip()[:120]
        candidates.append((proposed, {'kind': 'model', 'scale': proposed,
                                       'reason': '模型 applicability.proposed_scale=%s%s' % (proposed, '（' + basis + '）' if basis else '')}))
    priorities = [str(p) for p in (outputs.get('priorities') or [])]
    if any(p in ('red', 'orange') for p in priorities):
        candidates.append(('standard', {'kind': 'output', 'scale': 'standard',
                                        'reason': '产出特征：存在 red/orange 发现，自动至少 standard'}))

    effective = 'concise'
    for candidate, _ in candidates:
        if SCALE_RANK[candidate] > SCALE_RANK[effective]:
            effective = candidate
    triggers = [trigger for _, trigger in candidates]

    base = {
        'has_related_quotes': bool(outputs.get('has_related_quotes')),
        'has_replace': bool(outputs.get('has_replace')),
        'has_append': bool(outputs.get('has_append')),
        'has_executable_edit': bool(outputs.get('has_executable_edit')),
        'engine_llm': bool(outputs.get('engine_llm', True)),
    }
    has_edit = base['has_executable_edit']
    base['outcome_revisions_emitted'] = bool(outputs.get('outcome_revisions_emitted', has_edit))
    base['outcome_no_revisions'] = bool(outputs.get('outcome_no_revisions', not has_edit))

    active_gates = []
    inactive_gate_ids = []
    always_gate_ids = []
    for gate in GATE_DEFINITIONS:
        scope = gate['scope']
        if scope == 'always':
            active = True
            reason = 'always（硬不变量，任何尺度不可关闭）'
            always_gate_ids.append(gate['id'])
        elif scope == 'when':
            active = bool(base.get(gate['condition']))
            reason = 'when:%s（条件%s）' % (gate['condition'], '成立' if active else '未成立')
        else:
            active = SCALE_RANK.get(effective, 0) >= SCALE_RANK.get(gate.get('min_scale') or 'deep', 0)
            reason = 'scale≥%s（当前 %s）' % (gate.get('min_scale'), effective)
        if active:
            active_gates.append({
                'id': gate['id'], 'title': gate['title'], 'scope': scope,
                'phase': gate['phase'], 'reason': reason, 'version': GATE_METADATA_VERSION,
            })
        else:
            inactive_gate_ids.append(gate['id'])

    return {
        'profile_version': GATE_METADATA_VERSION,
        'effective_scale': effective,
        'requested_scale': requested,
        'proposed_scale': proposed,
        'scale_triggers': triggers,
        'always_gate_ids': always_gate_ids,
        'active_gates': active_gates,
        'inactive_gate_ids': inactive_gate_ids,
        'structure_facts': facts,
    }
