"""Independent, evidence-bound screen for rights/obligations and breach operability.

This module is deliberately separate from the keyword rule registry.  A keyword
hit is a screening clue; these two reviews always enumerate their checklist,
show the source text relied on, and mark what the text-only screen could not
verify.  Nothing here is an auto-executable legal conclusion.
"""
from __future__ import annotations

import re
from collections import OrderedDict

from document_model import sentences, text_hash
from privacy import mask_sensitive

_NUM = r'[零〇一二两三四五六七八九十百千0-9]+'
_ARTICLE = re.compile(rf'(?:^|(?<=[。；;！？\n]))[ \t]*(第{_NUM}条)')
_PARTY_PAIRS = [
    ('甲方', '乙方'),
    ('借款人', '贷款人'),
    ('卖方', '买方'),
    ('出卖人', '买受人'),
    ('出租人', '承租人'),
    ('发包人', '承包人'),
    ('发包方', '承包方'),
    ('委托方', '受托方'),
    ('委托人', '受托人'),
    ('采购方', '供应方'),
    ('定作人', '承揽人'),
]
_RIGHT = re.compile(r'(?:有权|可以|可(?:要求|解除|终止|提前|宣布|决定|收取|拒绝|选择|向|按|对|将)|享有)')
_OBLIGATION = re.compile(
    r'(?:应当|应(?=按|于|向|在|承担|履行|提供|支付|遵守|确保|赔偿|归还|偿还|返还|通知|报告|协助|配合|保证|采取|及时|将|对|把|继续)|'
    r'必须|不得|承诺|保证|负责|负有|有义务|有责任)'
)
_TRIGGER = re.compile(
    r'(?:违约|不履行|未履行|未按|未按期|未及时|未遵守|未付|逾期|迟延|拖欠|'
    r'违反.{0,12}(?:约定|合同|义务|法定义务)|不符合|瑕疵|缺陷|拒付|拒绝.{0,8}(?:付款|履行)|'
    r'不能履行|不能遵守|没有.{0,6}(?:履行|付清|遵守|支付))'
)
_REMEDY = re.compile(
    r'(?:违约金|赔偿|继续履行|继续按|补救|纠正|整改|更换|退货|修理|减价|'
    r'解除|终止|提前到期|提前收回|扣收|追偿|没收|双倍返还|退还|返还|退回|撤销.{0,8}订单|'
    r'承担.{0,20}(?:费用|损失|责任)|支付.{0,8}(?:罚息|违约金)|计收.{0,8}(?:罚息|复利)|'
    r'要求.{0,8}(?:退还|赔偿|纠正|整改))'
)
_AMOUNT = re.compile(
    r'(?:\d+(?:,\d{3})*(?:\.\d+)?\s*(?:万元|元|%|‰|倍)|万分之[零〇一二两三四五六七八九十\d]+|'
    r'双倍|每日.{0,8}\d+(?:\.\d+)?\s*元|按日.{0,8}\d+(?:\.\d+)?)'
)
_FORMULA = re.compile(
    r'(?:按.{0,35}(?:利率|比例|标准).{0,25}(?:计收|计算|加收|收取|调整)|'
    r'自.{0,30}(?:起|之日起).{0,50}(?:罚息|违约金|利息|赔偿)|'
    r'按实际.{0,8}(?:违约|逾期)?天数)'
)
_BLANK = re.compile(r'(?:违约金|罚息|逾期利息|赔偿|比例|利率|金额)[^。\n]{0,30}(?:_{2,}|【[^】]*(?:元|金额|比例|利率)[^】]*】)')
_REFERENCE = re.compile(r'(?:详见附属条款|详见.{0,8}附件|见.{0,8}附属条款|具体.{0,8}比例.{0,8}详见|另行约定|一定比例|相应比例)')
_START = re.compile(r'(?:自(?![行然身由主])[^。；\n]{0,30}(?:之日起|之日|起(?!草|诉|初))|'
                    r'从(?![而事未])[^。；\n]{0,20}起|按实际.{0,8}(?:违约|逾期)?天数)')
_CAP = re.compile(r'(?:赔偿|责任|违约金).{0,16}(?:上限|最高|限额|不超过|以.{0,12}为限)|'
                  r'(?:上限|限额|不超过).{0,12}(?:元|倍|合同|贷款|本金|赔偿|责任)|'
                  r'(?:最高|累计).{0,10}(?:不超过|为限)')
_NOTE_CURE = re.compile(r'(?:催告|限期纠正|要求.{0,8}限期|限期整改|宽限|书面通知|解除|终止|提前到期|提前收回|举证|证据|诉讼|仲裁|执行证书)')
_TIMING = re.compile(r'(?:\d+\s*(?:个)?(?:工作日|日|天|个月|年)|[年月日]内|之日起|前完成|购买时|交货时|收货时|验收时|签订时|成立时|变更时|同时|及时|前(?=[，。；])|后\s*\d)')
_STANDARD = re.compile(r'(?:\d+(?:\.\d+)?\s*(?:元|万元|%|天|个月|年|件|台|套|份)|国家标准|行业标准|验收标准|质量标准|规格|型号|数量|清单|合格|完好|符合.{0,12}(?:约定|标准|要求))')
_PROOF = re.compile(r'(?:书面|通知|发票|验收单|验收记录|凭证|记录|证明|单据|文件|身份证|复印件|证据)')
_CONSEQUENCE = re.compile(r'(?:违约|赔偿|解除|终止|逾期|退还|返还|继续履行|继续按|承担.{0,8}责任)')
_SCENARIOS = [
    ('unapproved_use', '未按约定用途使用借款', re.compile(r'(?:未按.{0,10}用途|挪用|改变.{0,8}用途|违约使用贷款)')),
    ('overdue', '逾期/未按约清偿本息', re.compile(r'(?:逾期|未按.{0,12}(?:偿还|归还|清偿)|未按期|到期未|拖欠|未付|未能.{0,8}还款|没有.{0,8}付清)')),
    ('false_info', '提供虚假或隐瞒重要资料', re.compile(r'(?:虚假|不真实|隐瞒)')),
    ('quality', '质量不符合约定', re.compile(r'(?:质量.{0,8}(?:不符|瑕疵)|缺陷|不符合.{0,8}(?:质量|标准|约定))')),
    ('nonperformance', '不履行或违反合同义务', re.compile(r'(?:不履行|未履行|不能履行|不能遵守|没有.{0,6}履行|违反.{0,12}(?:约定|合同|义务|法定义务)|未遵守)')),
    ('other', '其他违约/责任情形', re.compile(r'(?:违约|违反)')),
]
_SEVERITY_ORDER = {'none': 0, 'low': 1, 'medium': 2, 'high': 3}
_GRADE_BY_SEVERITY = {'high': '重大（橙）', 'medium': '提示（黄）', 'low': '提示（黄）', 'none': '未审（灰）'}
_STATUS_LABEL = {
    'met': '已检得', 'gap': '存在缺口', 'unverified': '待人工核验',
    'issues_found': '审查发现缺口，需人工处理', 'reviewed': '形式审查未发现缺口',
    'partial': '已完成文本筛查，仍有待人工核验项',
}


def _severity_max(values):
    best = 'none'
    for value in values:
        if _SEVERITY_ORDER.get(value, 0) > _SEVERITY_ORDER[best]:
            best = value
    return best


def _pick_parties(text):
    candidates = []
    for order, (left, right) in enumerate(_PARTY_PAIRS):
        lcount, rcount = text.count(left), text.count(right)
        if lcount + rcount:
            candidates.append((lcount + rcount, -order, left, right))
    if not candidates:
        return ('甲方', '乙方', False)
    _, _, left, right = max(candidates)
    return left, right, bool(text.count(left) and text.count(right))


def _articles(text):
    found, seen = [], set()
    for match in _ARTICLE.finditer(text):
        start = match.start(1)
        if start in seen:
            continue
        seen.add(start)
        found.append({'start': start, 'label': match.group(1)})
    for index, item in enumerate(found):
        item['end'] = found[index + 1]['start'] if index + 1 < len(found) else len(text)
        raw_head = text[item['start'] + len(item['label']):item['end']][:180]
        item['head'] = raw_head[:42].replace('\n', ' ')
        item['title'] = re.split(
            r'\n|[。；;：:（(]|^[ \t]*[一二三四五六七八九十]+、|（[一二三四五六七八九十]+）|'
            r'\([一二三四五六七八九十]+\)|[0-9]+[.、]|[ \t]+[一二三四五六七八九十]+、',
            raw_head.strip().lstrip('：: '), maxsplit=1,
        )[0].strip()[:30]
    return found


def _snippet(text, start, end, limit=280):
    raw = text[start:end]
    display = raw if len(raw) <= limit else raw[:limit].rstrip() + '…'
    return {
        'start': start,
        'end': end,
        'text_hash': text_hash(raw),
        'quote': mask_sensitive(display),
    }


def _fallback_evidence(text, label):
    raw = f'未检得{label}的明确文本。'
    return {'start': 0, 'end': 0, 'text_hash': text_hash(''), 'quote': raw, 'not_found': True}


def _unit_records(text, scope_start, scope_end, articles, parties, scope_article=None):
    """Split text[scope_start:scope_end], bind matches to a party before the verb."""
    chunk = text[scope_start:scope_end]
    records = []
    hint = None
    if scope_article:
        head = scope_article.get('title') or scope_article['head']
        has_left, has_right = parties[0] in head, parties[1] in head
        if has_left != has_right:
            hint = parties[0] if has_left else parties[1]
    for unit in sentences(chunk):
        start = scope_start + unit['start']
        end = scope_start + unit['end']
        value = unit['text']
        for match in _RIGHT.finditer(value):
            before = value[max(0, match.start() - 55):match.start()]
            left_pos, right_pos = before.rfind(parties[0]), before.rfind(parties[1])
            if max(left_pos, right_pos) >= 0:
                party = parties[0] if left_pos > right_pos else parties[1]
            elif hint:
                party = hint
            else:
                continue
            records.append({'kind': 'right', 'party': party, 'start': start, 'end': end,
                            'text': value, 'text_hash': unit['text_hash'], 'hint': hint})
        for match in _OBLIGATION.finditer(value):
            before = value[max(0, match.start() - 55):match.start()]
            left_pos, right_pos = before.rfind(parties[0]), before.rfind(parties[1])
            if max(left_pos, right_pos) >= 0:
                party = parties[0] if left_pos > right_pos else parties[1]
            elif hint:
                party = hint
            else:
                continue
            records.append({'kind': 'obligation', 'party': party, 'start': start, 'end': end,
                            'text': value, 'text_hash': unit['text_hash'], 'hint': hint})
    return records


def _check(check_id, item, status, finding, evidence=None, label=None):
    return {
        'id': check_id,
        'item': item,
        'status': status,
        'label': label or _STATUS_LABEL.get(status, status),
        'finding': finding,
        'evidence': evidence or [],
    }


_FINDING_STANDARDS = {
    'rights_obligations.coverage': '审查标准：权利义务应可定位、可逐项核查；避免以零散关键词代替完整审查（全国律协指引第6.4、6.5条）。',
    'rights_obligations.completeness': '审查标准：双方主要权利与义务须可识别、可衡量、可履行（全国律协指引第6.4条）。',
    'rights_obligations.reciprocity': '审查标准：分析权利与义务是否周延、对等；格式条款另核提示说明与不公平条款边界（《民法典》第496—498条，待核验）。',
    'rights_obligations.operability': '审查标准：义务须回答谁、做什么、何时、何标准、何证明、不做会怎样（全国律协指引第6.4条）。',
    'rights_obligations.liability_link': '审查标准：主要义务应有对应的约定责任；同时核对不履行时的法定责任，不能把未约定等同于无责任。',
    'breach_operability.coverage': '审查标准：违约责任应集中、可检索并逐项对应义务（全国律协指引第6.4、6.5条）。',
    'breach_operability.missing': '审查标准：约定违约情形并同时核对法定违约责任；分别判断约定可操作性与法定兜底。',
    'breach_operability.liable_party': '审查标准：责任主体必须明确（全国律协指引第6.4条）。',
    'breach_operability.remedy': '审查标准：责任方式应具体，不仅写“依法承担责任”（全国律协指引第6.4条）。',
    'breach_operability.amount_formula': '审查标准：责任须有金额或可计算公式；有留空字段按缺格处理；同时核对《民法典》第585条调整规则（待核验）。',
    'breach_operability.amount_formula_review': '审查标准：责任须有金额或可计算公式；比例/标准仅在附属条款或留空时不能直接算出（全国律协指引第6.4条）。',
    'breach_operability.start_date': '审查标准：起算日、截止日与计算期间应可确定；未约定时核对法定起算规则（全国律协指引第6.4条）。',
    'breach_operability.cap': '审查标准：如交易需控制赔偿敞口，应明确责任上限/除外；同时核对法定强制边界（全国律协指引第6.4条）。',
    'breach_operability.notice_cure': '审查标准：应明确催告、补救、解除、举证等执行路径；同时核对法定解除与举证规则（《民法典》第563条，待核验）。',
}


def _finding(finding_id, severity, title, problem, recommendation, evidence=None):
    return {
        'id': finding_id,
        'severity': severity,
        'grade': _GRADE_BY_SEVERITY.get(severity, '未审（灰）'),
        'title': title,
        'standard': _FINDING_STANDARDS.get(finding_id, '审查标准：条款应明确、可衡量、可执行（全国律协指引第6.4、6.5条）。'), 
        'problem': problem,
        'recommendation': recommendation,
        'auto_fixable': False,
        'evidence': evidence or [],
    }


def _legal_consequence_check(review_id, contract_type=''):
    """Make statutory fallback consequences explicit, without asserting they apply."""
    extra = ''
    if '借贷' in contract_type or '借款' in contract_type:
        extra = ' 借款合同还可核对《民法典》第674条（逾期利息）、第680条（禁止高利放贷及利率上限）及民间借贷现行规定。'
    elif '买卖' in contract_type or '担保' in contract_type:
        extra = ' 买卖合同还可核对《民法典》第582条、第617条（质量不符合约定的违约责任）。'
    return {
        'id': 'legal_consequence',
        'item': '不履行/履行不符的法定后果',
        'status': 'unverified',
        'label': _STATUS_LABEL['unverified'],
        'finding': (
            '除合同明确约定的责任外，不履行合同义务或者履行不符合约定，仍可能依法产生继续履行、采取补救措施、'
            '赔偿损失等法定违约责任（《民法典》第577条、第582条、第583条、第584条）；符合条件时还可法定解除'
            '（第563条、第566条），违约金可依法请求调整（第585条），约定不明时适用第510条、第511条的补充规则。'
            '上述是待核验的候选依据，不是本工具对个案适用或现行条文的结论；未约定违约责任不等于当然没有责任。' + extra
        ),
        'evidence': [],
        'reference_status': 'pending_review',
        'review_id': review_id,
    }


def _status_from(findings, checks):
    if findings:
        return 'issues_found'
    return 'partial' if any(x['status'] == 'unverified' for x in checks) else 'reviewed'


def _summary(status, checks, findings):
    prefix = _STATUS_LABEL[status]
    labels = '；'.join(f"{x['item']}={x['label']}" for x in checks)
    return f'{prefix}。{labels}。形成 {len(findings)} 项需人工处理意见。'


def _unit_operability(text):
    missing = []
    if not _TIMING.search(text):
        missing.append('何时/触发时点')
    if not _STANDARD.search(text):
        missing.append('履行标准')
    if not _PROOF.search(text):
        missing.append('证明材料')
    if not _CONSEQUENCE.search(text):
        missing.append('不履行的后果')
    return missing


def _first_records(records, party, kind, limit=2):
    seen, result = set(), []
    for rec in records:
        if rec['party'] != party or rec['kind'] != kind:
            continue
        key = (rec['start'], rec['end'])
        if key in seen:
            continue
        seen.add(key)
        result.append(rec)
        if len(result) >= limit:
            break
    return result


def _review_rights(text, articles, parties, breach_review):
    left, right, both_configured = parties
    labels = (left, right)
    rights_articles = []
    for article in articles:
        head = article.get('title') or article['head']
        about_rights = bool(re.search(r'(?:双方(?:的)?)?权利(?:和|与|及)?义务|权利义务|权利与义务|权利和义务', head))
        party_specific = any(p in head for p in labels) and bool(re.search(r'(?:权利|义务|承诺)', head))
        if about_rights or party_specific:
            rights_articles.append(article)

    scoped_articles = rights_articles
    if not scoped_articles:
        records = _unit_records(text, 0, len(text), articles, labels)
    else:
        records = []
        for article in scoped_articles:
            records.extend(_unit_records(text, article['start'], article['end'], articles, labels, article))

    right_count = {p: len({(r['start'], r['end']) for r in records if r['party'] == p and r['kind'] == 'right'}) for p in labels}
    obligation_count = {p: len({(r['start'], r['end']) for r in records if r['party'] == p and r['kind'] == 'obligation'}) for p in labels}
    checks, findings = [], []

    heading_evidence = [_snippet(text, a['start'], min(a['end'], a['start'] + 120)) for a in rights_articles[:3]]
    if rights_articles:
        covered = [p for p in labels if any(p in (a.get('title') or a['head']) for a in rights_articles)]
        if any(not any(p in (a.get('title') or a['head']) for p in labels) for a in rights_articles):
            covered = list(labels)
        if not covered:
            covered = list(labels)
        missing_parties = [p for p in labels if p not in covered] if both_configured else []
        if missing_parties:
            checks.append(_check('clause_coverage', '权利义务条款定位', 'gap',
                                 f'检得权利义务条款，但未检得仅指向{("、".join(missing_parties))}的权利义务标题：' +
                                 '；'.join(a['label'] + ' ' + (a.get('title') or a['head'])[:24] for a in rights_articles[:3]),
                                 heading_evidence))
        else:
            checks.append(_check('clause_coverage', '权利义务条款定位', 'met',
                                 f'检得 {len(rights_articles)} 处权利义务/权利和义务条款：' +
                                 '；'.join(a['label'] + ' ' + (a.get('title') or a['head'])[:24] for a in rights_articles[:3]),
                                 heading_evidence))
    else:
        checks.append(_check('clause_coverage', '权利义务条款定位', 'gap',
                             '未检得独立、可整体定位的“权利义务/权利和义务”条款；相关表述散见于其他条款。零散关键词不能替代完整的权利义务审查。',
                             heading_evidence))
        findings.append(_finding('rights_obligations.coverage', 'medium', '权利义务未单列，审查边界不稳定',
                                 '未检得独立可定位的权利义务条款，义务、承诺与例外散见其他条款，容易漏审承担主体、期限与例外。',
                                 '单列双方主要权利义务，逐项写明承担主体、内容、期限/触发条件、履行标准及对应责任；若确不单列，应在审查底稿中逐条索引。'))

    missing_obligations = [p for p in labels if obligation_count[p] == 0]
    missing_rights = [p for p in labels if right_count[p] == 0]
    if missing_obligations:
        evidence = []
        for p in labels:
            evidence += [_snippet(text, r['start'], r['end']) for r in _first_records(records, p, 'obligation', 1)]
        status = 'gap' if len(missing_obligations) == len(labels) or not rights_articles else 'unverified'
        checks.append(_check('completeness', '双方主要权利义务是否齐备', status,
                             f'文本识别记录：{left} 义务 {obligation_count[left]} 条、权利 {right_count[left]} 条；'
                             f'{right} 义务 {obligation_count[right]} 条、权利 {right_count[right]} 条。' +
                             (f'未识别到{("、".join(missing_obligations))}的义务表述。' if missing_obligations else ''),
                             evidence))
        if status == 'gap':
            findings.append(_finding('rights_obligations.completeness', 'high', '主要义务未识别或未约定',
                                     f'未识别到{("、".join(missing_obligations))}的义务；不能认定双方权利义务完整。',
                                     '补充该方核心义务及履行安排；若义务在附件或其他文件中，请一并提交后再核。'))
    else:
        evidence = [_snippet(text, r['start'], r['end']) for p in labels for r in _first_records(records, p, 'obligation', 1)]
        checks.append(_check('completeness', '双方主要权利义务是否齐备', 'met',
                             f'文本识别记录：{left} 义务 {obligation_count[left]} 条、权利 {right_count[left]} 条；'
                             f'{right} 义务 {obligation_count[right]} 条、权利 {right_count[right]} 条。',
                             evidence))

    imbalanced = False
    if both_configured:
        rights_gap = (right_count[left] == 0 and right_count[right] >= 2) or (right_count[right] == 0 and right_count[left] >= 2)
        obligation_gap = (obligation_count[left] == 0 and obligation_count[right] >= 2) or (obligation_count[right] == 0 and obligation_count[left] >= 2)
        rights_dominant = max(right_count.values()) >= 3 * max(1, min(right_count.values())) + 3
        obligations_dominant = max(obligation_count.values()) >= 2 * max(1, min(obligation_count.values())) + 2
        imbalanced = rights_gap or obligation_gap or rights_dominant or obligations_dominant
    if both_configured and imbalanced:
        more_rights = max(labels, key=lambda p: right_count[p])
        more_obligations = max(labels, key=lambda p: obligation_count[p])
        one_sided = more_rights != more_obligations
        evidence = [_snippet(text, r['start'], r['end']) for r in _first_records(records, more_rights, 'right', 2)]
        other = right if more_rights == left else left
        evidence += [_snippet(text, r['start'], r['end']) for r in _first_records(records, other, 'obligation', 1)]
        checks.append(_check('reciprocity', '权利义务是否对等', 'gap',
                             f'{left}识别到权利 {right_count[left]} 条/义务 {obligation_count[left]} 条，'
                             f'{right}识别到权利 {right_count[right]} 条/义务 {obligation_count[right]} 条；'
                             + ('存在明显单向配置线索。' if one_sided else '双方权利与义务的数量配置明显不均衡。')
                             +
                             '这是文本结构线索，不是效力结论，应核对合理性、提示说明及法定边界。',
                             evidence))
        problem = (f'文本中{more_rights}的权利数量显著高于{other}，而{more_obligations}的义务更多；'
                   if one_sided else
                   f'文本中{more_rights}的权利与义务数量均显著高于{other}，配置明显不均衡；') + \
                  '这是文本结构线索，不是效力结论，须逐条核对是否不合理地加重对方责任、限制其主要权利。'
        findings.append(_finding('rights_obligations.reciprocity', 'high' if one_sided else 'medium',
                                 '权利义务配置明显单向' if one_sided else '权利义务数量配置失衡',
                                 problem,
                                 '逐条列明双方权利、义务与限制，保留必要抗辩/救济；如属格式条款，核验提示说明义务及不公平格式条款边界（法律适用待核验）。',
                                 evidence))
    elif both_configured:
        checks.append(_check('reciprocity', '权利义务是否对等', 'met',
                             '文本计数未发现明显的单向堆叠；该筛选不替代公平性与格式条款效力判断。'))

    obligation_records = []
    seen = set()
    for rec in records:
        if rec['kind'] != 'obligation':
            continue
        key = (rec['start'], rec['end'])
        if key in seen:
            continue
        seen.add(key)
        obligation_records.append(rec)
    weak = []
    for rec in obligation_records:
        missing = _unit_operability(rec['text'])
        if len(missing) >= 2:
            weak.append((rec, missing))
    if weak:
        evidence = [_snippet(text, rec['start'], rec['end']) for rec, _ in weak[:3]]
        missing_labels = sorted({label for _, missing in weak[:3] for label in missing})
        checks.append(_check('operability', '义务是否可履行', 'gap',
                             f'对主要义务句做六问筛查，发现 {len(weak)} 条至少缺少两项要素；示例缺口：{("、".join(missing_labels))}。',
                             evidence))
        findings.append(_finding('rights_obligations.operability', 'medium', '主要义务缺少可履行要素',
                                 '部分义务句未写明履行时点、履行标准、证明材料或不履行的后果中的至少两项，发生争议时难以证明是否履行。',
                                 '逐项补齐谁、做什么、何时、什么标准、拿什么证明、不做会怎样；不能由审查者替当事人编造商务条件。',
                                 evidence))
    else:
        checks.append(_check('operability', '义务是否可履行', 'met' if obligation_records else 'unverified',
                             '在已识别义务句中未发现同时缺少两项以上履行要素的样本；仍须结合履约证据逐条核验。' if obligation_records else '未识别到可评估的义务句。'))

    breach_has_remedy = any(c['id'] == 'remedy' and c['status'] == 'met' for c in breach_review.get('checklist', []))
    if breach_has_remedy:
        checks.append(_check('liability_link', '主要义务是否有对应责任', 'unverified',
                             '合同中检得违约责任文本；是否逐项覆盖本审查列出的主要义务，无法仅凭关键词一一对应，需按“义务→违约情形→救济”矩阵人工复核。',
                             [_snippet(text, r['start'], r['end']) for r in obligation_records[:1]]))
    else:
        checks.append(_check('liability_link', '主要义务是否有对应责任', 'gap',
                             '未检得与主要义务对应的违约责任/救济表述。',
                             [_snippet(text, r['start'], r['end']) for r in obligation_records[:1]]))
        findings.append(_finding('rights_obligations.liability_link', 'medium', '未检得约定违约责任，需核对法定救济',
                                 '识别到主要义务，但未检得对应的约定违约责任或救济安排。未约定不当然等于没有责任：'
                                 '仍可能依法主张继续履行、采取补救措施、赔偿损失等法定违约责任（《民法典》第577、582—584条，适用待核验），'
                                 '但举证、损失范围与解除条件更多依赖一般规则，约定层面的可预期性不足。',
                                 '为每项主要义务补充具体违约情形、责任方式及可计算的约定救济，并明确催告、解除与举证；同时核对法定救济是否已能覆盖交易目的。',
                                 [_snippet(text, r['start'], r['end']) for r in obligation_records[:2]]))
    checks.append(_legal_consequence_check('rights_obligations', breach_review.get('_contract_type', '')))

    status = _status_from(findings, checks)
    return {
        'id': 'rights_obligations',
        'name': '权利义务独立审查',
        'screened': True,
        'status': status,
        'label': _STATUS_LABEL[status],
        'severity': _severity_max([f['severity'] for f in findings]),
        'grade': _GRADE_BY_SEVERITY.get(_severity_max([f['severity'] for f in findings]), '未审（灰）'),
        'parties': list(labels),
        'summary': _summary(status, checks, findings),
        'checklist': checks,
        'findings': findings,
        'counts': {'rights': right_count, 'obligations': obligation_count},
        'limitations': [
            '仅审查送审合同正文最终可见文本；未提交的附件、补充协议、签署页说明、页眉页脚/文本框及外部证据不在本次审查范围。',
            '“是否对等”“是否可以履行”为文本结构筛查和需人工核验项；不构成效力、公平性或合法性的最终法律结论。',
            '未审查缔约背景、双方谈判地位、实际履行、授权与主体资格。',
        ],
    }


def _breach_units(text, articles):
    selected_offsets, units = set(), []
    for article in articles:
        if re.search(r'(?:违约|补救|提前收贷|合同的取消)', article['head']):
            chunk = text[article['start']:article['end']]
            for unit in sentences(chunk):
                start = article['start'] + unit['start']
                end = article['start'] + unit['end']
                key = (start, end)
                if key not in selected_offsets:
                    selected_offsets.add(key)
                    units.append({'start': start, 'end': end, 'text': unit['text'], 'text_hash': unit['text_hash']})
    for unit in sentences(text):
        value = unit['text']
        if ('违约' in value) or (_TRIGGER.search(value) and _REMEDY.search(value)):
            key = (unit['start'], unit['end'])
            if key not in selected_offsets:
                selected_offsets.add(key)
                units.append({'start': unit['start'], 'end': unit['end'], 'text': value, 'text_hash': unit['text_hash']})
    units.sort(key=lambda x: x['start'])
    return units


def _first_match_evidence(units, pattern, limit=2):
    evidence = []
    for unit in units:
        if pattern.search(unit['text']):
            evidence.append(_snippet(unit['text'], 0, len(unit['text'])))
            if len(evidence) >= limit:
                break
    for item in evidence:
        # Snippets above are relative to the sentence; restore absolute offsets.
        source = next((u for u in units if u['text'].startswith(item['quote'].rstrip('…'))), None)
        if source is not None:
            item.update(start=source['start'], end=source['end'], text_hash=source['text_hash'])
        else:
            item['text_hash'] = text_hash(item['quote'])
    return evidence


def _amount_check(units):
    context = '\n'.join(u['text'] for u in units)
    amount = _AMOUNT.search(context)
    formula = _FORMULA.search(context)
    blank = _BLANK.search(context)
    reference = _REFERENCE.search(context)
    evidence = []
    for pattern in (_AMOUNT, _FORMULA, _BLANK, _REFERENCE):
        match = pattern.search(context)
        if match:
            source = next((u for u in units if match.group(0)[:20] in u['text']), None)
            evidence.append(_snippet(source['text'], 0, len(source['text'])) if source else
                            {'start': 0, 'end': 0, 'text_hash': text_hash(match.group(0)), 'quote': mask_sensitive(match.group(0))})
    if amount and reference:
        return ('unverified', '检得部分情形的金额/比例（' + mask_sensitive(amount.group(0))[:40] +
                '），但还有责任比例指向附属条款或“一定比例”，正文无法完整计算。', evidence[:2])
    if amount and not (blank and not formula):
        return 'met', '已检得具体金额或比例：' + mask_sensitive(amount.group(0))[:60], evidence[:2]
    if formula:
        if blank or reference:
            return 'unverified', '检得计算公式/计息方式，但比例、基数或标准指向空白/附属条款，正文无法直接算出数额。', evidence[:2]
        return 'met', '检得可计算的公式线索：' + mask_sensitive(formula.group(0))[:80], evidence[:2]
    if blank:
        return 'gap', '违约金/罚息/赔偿的金额或比例字段为空白，无法计算。', evidence[:2]
    if reference:
        return 'unverified', '责任金额指向附属条款或“一定比例”，正文无法直接计算。', evidence[:2]
    return 'gap', '未检得违约责任的具体金额或计算公式，仅有原则性责任表述。', evidence[:2]


def _review_breach(text, articles, parties, breach_units, contract_type=''):
    left, right, both_configured = parties
    checks, findings = [], []
    context = '\n'.join(u['text'] for u in breach_units)

    for unit in breach_units:
        pass  # context retained below for element evidence; no mutation of source text.
    has_events = bool(breach_units)
    has_party = bool(re.search(re.escape(left) + '|' + re.escape(right) + r'|违约方|责任方|任何一方|双方', context))
    has_remedy = bool(_REMEDY.search(context))
    state, amount_note, amount_evidence = _amount_check(breach_units)
    start_match = _START.search(context)
    cap_match = _CAP.search(context)
    note_match = _NOTE_CURE.search(context)
    explicit_breach_article = any(re.search(r'(?:违约|补救|提前收贷|合同的取消)', a['head']) for a in articles)

    def checklist_item(check_id, item, pattern, met_text, gap_text, unknown=False):
        ev = _first_match_evidence(breach_units, pattern, 2) if pattern else []
        if ev:
            checks.append(_check(check_id, item, 'met', met_text, ev))
            return True
        checks.append(_check(check_id, item, 'unverified' if unknown else 'gap', gap_text, ev))
        return False

    if has_events:
        ev = [_snippet(u['text'], 0, len(u['text'])) for u in breach_units[:2]]
        for item, u in zip(ev, breach_units[:2]):
            item.update(start=u['start'], end=u['end'], text_hash=u['text_hash'])
        checks.append(_check('breach_event', '违约情形', 'met',
                             f'检得 {len(breach_units)} 条违约责任相关句/条款；已按情形归入下方矩阵。' +
                             ('已检得集中的违约责任/补救条款。' if explicit_breach_article else '未检得独立集中的违约责任条款，相关责任散见于其他条款。'),
                             ev))
        if not explicit_breach_article:
            findings.append(_finding('breach_operability.coverage', 'medium', '违约责任未集中成条',
                                     '未检得独立、可整体定位的违约责任条款，责任散见其他条款，难以逐项对应义务和救济。',
                                     '单列违约责任条款，按违约情形→责任主体→责任方式→计算标准→起算日→上限→催告/解除/举证逐项列明。', ev))
    else:
        checks.append(_check('breach_event', '违约情形', 'gap',
                             '未检得明确的违约情形与责任条款；仅凭其他条款中的“责任”字样不足以认定存在可执行违约责任。'))
        findings.append(_finding('breach_operability.missing', 'medium', '未检得约定违约责任条款，需同时核对法定后果',
                                 '合同中未检得明确的违约情形与约定责任。未约定不当然等于没有责任：仍可能依法主张继续履行、'
                                 '采取补救措施、赔偿损失等法定违约责任（《民法典》第577、582—584条，适用待核验），但损失范围、'
                                 '举证责任、解除条件与举证难度更依赖一般规则，约定层面的可执行性不足。',
                                 '新增违约责任条款，逐项列明违约情形、责任主体、责任方式、金额/计算公式、起算日、上限，以及催告、解除和举证安排；同时核对法定救济与交易目的的匹配。',
                                 [_fallback_evidence(text, '违约责任条款')]))

    if has_party:
        checks.append(_check('liable_party', '责任主体', 'met',
                             '检得责任主体/违约方表述（需在具体条款中核对是否明确到甲方、乙方或相应主体）。',
                             _first_match_evidence(breach_units, re.compile(re.escape(left) + '|' + re.escape(right) + r'|违约方|责任方|任何一方|双方'), 2)))
    else:
        checks.append(_check('liable_party', '责任主体', 'gap', '未能确认责任主体，需明确由哪一方或哪几方承担责任。'))
        findings.append(_finding('breach_operability.liable_party', 'high', '违约责任主体不明',
                                 '未检得具体责任主体，无法判断违约时向谁主张。', '逐项写明由哪一方承担何种责任。', []))

    if has_remedy:
        checks.append(_check('remedy', '责任方式', 'met',
                             '检得违约金、赔偿、继续履行、解除、提前收贷等责任方式；具体方式与情形的对应见矩阵及人工核验。',
                             _first_match_evidence(breach_units, _REMEDY, 2)))
    else:
        checks.append(_check('remedy', '责任方式', 'gap', '未检得违约金、赔偿、继续履行、解除等具体责任方式。'))
        findings.append(_finding('breach_operability.remedy', 'medium', '未检得约定的具体责任方式，法定救济仍可核对',
                                 '仅有违约/责任表述，未检得继续履行、补救、赔偿、解除等具体约定救济。未约定不当然等于无责任，'
                                 '仍要核对法定违约责任（《民法典》第577、582—584条，适用待核验），但合同层面难以预估救济内容。',
                                 '明确每种情形对应的约定责任方式，避免仅写“依法承担违约责任”；同时保留并核对法定救济。', []))

    checks.append(_check('amount_formula', '金额/计算公式', state, amount_note, amount_evidence))
    if state == 'gap':
        findings.append(_finding('breach_operability.amount_formula', 'high', '违约责任金额/公式缺失或无法计算',
                                 amount_note + ' 即使未约定可计算的违约金，守约方通常还可依法主张实际损失赔偿（《民法典》第577、584条，适用与举证待核验）；但不能把法定救济等同于约定金额清楚。',
                                 '补实违约金金额、基数、费率或计算公式；如属《民法典》第585条的调整问题，应保留“结合损失调整”的表述并另行核验，不能凭空填数；同时评估仅依赖法定损失赔偿是否足够。', amount_evidence[:2]))
    elif state == 'unverified':
        findings.append(_finding('breach_operability.amount_formula_review', 'medium', '违约责任金额/公式需人工补实',
                                 amount_note, '核对所引用附属条款或空白比例是否实际约定并可计算；未补实前不能判为可操作，也不得自行编造费率。', amount_evidence[:2]))

    if start_match:
        checks.append(_check('start_date', '起算日', 'met',
                             '检得起算线索：' + mask_sensitive(start_match.group(0))[:80],
                             _first_match_evidence(breach_units, _START, 2)))
    else:
        checks.append(_check('start_date', '起算日', 'gap',
                             '未检得违约金、罚息或赔偿的起算日/计算期间。',
                             _first_match_evidence(breach_units, _TRIGGER, 1)))
        findings.append(_finding('breach_operability.start_date', 'medium', '违约责任起算日不明',
                                 '未检得从何时起算违约金/赔偿/罚息，易生数额争议。未约定时可能需依法律的一般规则确定（如损失发生、'
                                 '债务履行期限届满等，具体适用待核验），但不能据此认定约定责任已经可操作。',
                                 '明确自违约行为发生之日、逾期之日、催告届满之日或其他可证明时点起算。',
                                 [_fallback_evidence(text, '起算日')]))

    if cap_match:
        checks.append(_check('cap', '责任上限', 'met',
                             '检得责任上限线索：' + mask_sensitive(cap_match.group(0))[:80],
                             _first_match_evidence(breach_units, _CAP, 2)))
    else:
        checks.append(_check('cap', '责任上限', 'gap',
                             '未检得违约金/赔偿责任的金额、比例或公式上限；是否设置上限须结合交易风险承受能力确认（法律并不要求所有合同必须设上限）。',
                             _first_match_evidence(breach_units, re.compile('赔偿范围|仅限于|不包括'), 1)))
        findings.append(_finding('breach_operability.cap', 'low', '责任上限未约定或未识别',
                                 '未检得责任总额上限/限额。若交易需要封闭赔偿敞口，应明确上限；无上限并非当然违法，但需确认是否可接受。',
                                 '根据谈判地位与风险承受能力，约定责任上限、除外情形及是否包含间接损失/律师费。',
                                 [_fallback_evidence(text, '责任上限')]))

    if note_match:
        checks.append(_check('notice_cure_termination_evidence', '催告/解除/举证', 'met',
                             '检得催告、解除、提前到期、争议/举证等程序线索；是否足以执行仍须结合具体条款人工核对。',
                             _first_match_evidence(breach_units, _NOTE_CURE, 2)))
    else:
        checks.append(_check('notice_cure_termination_evidence', '催告/解除/举证', 'gap',
                             '未检得催告/合理补救期限、解除/终止条件或举证安排的明确文本。'))
        findings.append(_finding('breach_operability.notice_cure', 'medium', '违约救济缺少催告/解除/举证安排',
                                 '未检得催告、补救期限、解除/终止或举证安排，约定救济程序的可执行性不足；法定解除与举证规则仍可能适用'
                                 '（《民法典》第563条及民事证据规则，具体条件与举证责任待核验），不等于守约方当然丧失救济。',
                                 '写明书面催告方式、合理补救期限、逾期未补救的解除/终止权，以及主张违约所需的通知、验收、付款等证据。', []))

    matrix = []
    for key, label, pattern in _SCENARIOS:
        matching = [u for u in breach_units if pattern.search(u['text'])]
        if not matching:
            continue
        ev = [_snippet(u['text'], 0, len(u['text'])) for u in matching[:2]]
        for item, u in zip(ev, matching[:2]):
            item.update(start=u['start'], end=u['end'], text_hash=u['text_hash'])
        matrix.append({'id': key, 'scenario': label, 'evidence': ev,
                       'screened': True, 'note': '走查索引，非逐句自动定论；需结合上下文核对本情形的责任方式、金额、起算日、上限与程序。'})
    if not matrix and has_events:
        unit = breach_units[0]
        matrix.append({'id': 'other', 'scenario': '违约责任（未细分）',
                       'evidence': [dict(_snippet(unit['text'], 0, len(unit['text'])), start=unit['start'], end=unit['end'], text_hash=unit['text_hash'])],
                       'screened': True, 'note': '未细分情形，需人工归类。'})

    checks.append(_legal_consequence_check('breach_operability', contract_type))
    status = _status_from(findings, checks)
    return {
        'id': 'breach_operability',
        'name': '违约责任可操作性独立审查',
        'screened': True,
        'status': status,
        'label': _STATUS_LABEL[status],
        'severity': _severity_max([f['severity'] for f in findings]),
        'grade': _GRADE_BY_SEVERITY.get(_severity_max([f['severity'] for f in findings]), '未审（灰）'),
        'parties': [left, right],
        'summary': _summary(status, checks, findings),
        'checklist': checks,
        'findings': findings,
        'scenarios': matrix,
        'limitations': [
            '仅审查送审合同正文最终可见文本；附属条款、附件、担保合同及实际履行证据未提交时不在本次范围。',
            '本审查检查条款是否写明可计算、可执行的要素，不判断违约金是否过高、责任上限是否公平或条款是否有效；法律适用与现行条文待执业律师核验。',
            '金额/公式、起算日、上限、催告/解除/举证采用文本检索+人工核验边界；检得关键词不等于当然可执行，未检得不等于必然缺失。',
        ],
    }


def _annotate_evidence(value, articles, parent_key=None):
    """Attach article location to every evidence object, recursively."""
    if isinstance(value, list):
        for item in value:
            _annotate_evidence(item, articles)
        return
    if not isinstance(value, dict):
        return
    if {'start', 'end', 'text_hash'} <= set(value):
        start = value.get('start', 0)
        article = next((a for a in articles if a['start'] <= start < a['end']), None)
        value['location'] = ('全文/未定位到具体条款' if value.get('not_found') or article is None
                             else (article['label'] + ' ' + (article.get('title') or article['head'])[:20]).strip())
    for child in value.values():
        if isinstance(child, (list, dict)):
            _annotate_evidence(child, articles)


def build_clause_reviews(text, contract_type=''):
    """Return the two mandatory reviews; both are always present and explicit."""
    parties = _pick_parties(text)
    articles = _articles(text)
    breach_units = _breach_units(text, articles)
    # The first pass supplies the remedy flag consumed by the rights review.
    provisional = {'checklist': []}
    breach = _review_breach(text, articles, parties, breach_units, contract_type)
    breach['_contract_type'] = contract_type
    provisional['checklist'] = breach['checklist']
    rights = _review_rights(text, articles, parties, provisional)
    breach.pop('_contract_type', None)
    _annotate_evidence(rights, articles)
    _annotate_evidence(breach, articles)
    return [rights, breach]
