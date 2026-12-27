#!/usr/bin/env python3
"""Generate retainer/procedural DOCX from the retainer-offline 3.4.2 content set.

Input JSON (produced by retainer342Service.ts): case_type, party_type, plaintiff,
defendant, cause, stage, court, detention, legal_rep, legal_rep_position, fee_type,
fee_desc, document_kinds, procedural_ids, year.
"""
import argparse
import json
import re
import sys
import zipfile
from copy import deepcopy
from decimal import Decimal, InvalidOperation
from pathlib import Path

from lxml import etree

import generate as legacy

HERE = Path(__file__).resolve().parent
ASSETS = HERE / 'assets' / 'templates-342'
W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
XMLSPACE = '{http://www.w3.org/XML/1998/namespace}space'


def _load_json(path):
    return json.loads(Path(path).read_text(encoding='utf-8'))


MANIFEST = _load_json(ASSETS / 'manifest.json')
FEE_CLAUSES = _load_json(ASSETS / 'fee-clauses.json')['feeClauses']
CONFIG = _load_json(ASSETS / 'config.json')


def fail(message):
    raise ValueError(message)


def _money(value):
    amount = legacy.parse_money(value)
    amount = Decimal(amount).quantize(Decimal('0.01'))
    yuan = int(amount)
    cents = int((amount - Decimal(yuan)) * 100)
    short = '¥' + str(yuan)
    if cents:
        short += '.' + str(cents).zfill(2).rstrip('0')
    return {'upfront': legacy.format_rmb_upper(amount), 'upfront_short': short}


def _rate_text(rate):
    d = Decimal(rate)
    rs = format(d.normalize(), 'f')
    return '百分之' + legacy._decimal_to_chinese(d) + f'（{rs}%）'


def _parse_chinese_rate(text):
    text = text.replace('两', '二').replace('〇', '零')
    parts = text.split('点')
    if len(parts) > 2:
        fail('中文百分比格式错误')
    whole = -1
    for i in range(0, 101):
        if legacy._simple_integer_cn(i) == parts[0]:
            whole = i
            break
    if whole < 0:
        fail('无法识别中文百分比')
    frac = parts[1] if len(parts) == 2 else ''
    if len(parts) == 2 and not re.fullmatch(r'[零一二三四五六七八九]{1,2}', frac):
        fail('小数百分比格式错误')
    mapping = '零一二三四五六七八九'
    return str(whole) + ('.' + ''.join(str(mapping.index(c)) for c in frac) if frac else '')


class FeeDescriptionError(ValueError):
    pass


# 旧接口没有结构化金额。只接受完整的一笔前期费和一个比例，不能跳过无法解释的字。
_AMOUNT = (r'(?:前期(?:律师费|费用|费)?[：:为]?\s*)?(?P<amount>(?:人民币\s*)?[￥¥]?\s*'
           r'(?:[0-9]{1,3}(?:[,，][0-9]{3})+|[0-9]+)(?:\.[0-9]{1,2})?\s*万?\s*元?)'
           r'\s*(?:人民币)?\s*整?')
_JOIN = (r'(?:(?<=[元万整币])[，,]|[，,](?!\s*[0-9])|[、；;＋+]|(?:另|再)?加(?:上|收)?|并|另计|另收|及|与|和|'
         r'(?=按|执行回款|回款|实际回款|另按|后期|风险|律师费))')
_RATE_VALUE = r'(?:(?P<number>[0-9]+(?:\.[0-9]{1,2})?)\s*%|百分之(?P<written>[零〇一二两三四五六七八九十百点]+))'


def _rate_pattern(pure):
    # 半风险旧合同允许完整的收费句式。只扩展连接词，不在正文中搜索金额或比例。
    label = r'(?:风险)?(?:代理)?(?:律师费|收费|费率|比例)?'
    basis = r'(?:执行|实际)?回款'
    suffix = r'收费|计取|收取|风险'
    if not pure:
        label = r'(?:风险代理费|' + label + ')'
        basis = r'(?:实际到账|' + basis + ')'
        suffix += r'|收取律师费|计收|支付'
    return (r'(?:后期|另)?' + label + r'[：:为]?\s*(?:按(?:照)?|收取)?\s*'
            r'(?:' + basis + r'(?:总金额|金额|总额|额)?的?\s*)?' + _RATE_VALUE +
            r'\s*(?:' + suffix + r')?[。.]?')


def parse_fee_342(desc, fee_type, *, contract=True):
    s = str(desc or '').strip().replace('％', '%').replace('萬', '万')
    if fee_type == 'fixed':
        return {**_money(s), 'risk_rate': '百分之___（___%）'}
    pure = fee_type == 'pure_risk'
    prefix = r'(?:[纯全](?=风险))?' if pure else _AMOUNT + r'\s*' + _JOIN + r'\s*'
    match = re.fullmatch(prefix + _rate_pattern(pure), s)
    if not match:
        raise FeeDescriptionError('费用描述无法完整识别，请核对金额、单位和风险比例，仅支持一笔前期金额和一个比例' if not pure
                                  else '全风险费用描述无法完整识别，请只填写一个明确的回款比例')
    try:
        rate = match['number'] or _parse_chinese_rate(match['written'])
        if Decimal(rate) <= 0 or Decimal(rate) > 100:
            fail('风险比例必须大于 0 且不超过 100')
        money = {'upfront': '零元整', 'upfront_short': '0', 'cents': '0'} if pure else _money(match['amount'])
        return {**money, 'risk_rate': _rate_text(rate), 'risk_rate_num': rate}
    except ValueError as exc:
        raise FeeDescriptionError(str(exc)) from exc


def _trim_name(name):
    for suffix in ['有限责任公司', '股份有限公司', '有限公司', '有限合伙']:
        name = name.replace(suffix, '')
    return name[:6]


def _display_lawyer(name, title):
    if name.endswith(title) or name.endswith('律师') or name.endswith('实习律师'):
        return name
    return name + title


def _lawyer_replacements(inp):
    lawyers = inp.get('lawyers') or []
    if not isinstance(lawyers, list) or not (1 <= len(lawyers) <= 2):
        fail('请明确勾选 1 至 2 名律师；系统不会回退到名册第一人')
    vals = {}
    for i, lawyer in enumerate(lawyers, 1):
        name = str((lawyer or {}).get('name') or '').strip()
        if not name:
            fail(f'第 {i} 名律师姓名不能为空')
        title = str((lawyer or {}).get('title') or '').strip() or '律师'
        phone = str((lawyer or {}).get('phone') or '').strip()
        if not phone:
            phone = '______'
        vals[f'LAWYER_{i}_NAME'] = name
        vals[f'LAWYER_{i}_TITLE'] = title
        vals[f'LAWYER_{i}_PHONE'] = phone
    vals['LAWYER_TEAM'] = '、'.join(_display_lawyer(vals[f'LAWYER_{i}_NAME'], vals[f'LAWYER_{i}_TITLE']) for i in range(1, len(lawyers) + 1))
    if len(lawyers) >= 2:
        n2, t2, p2 = vals['LAWYER_2_NAME'], vals['LAWYER_2_TITLE'], vals['LAWYER_2_PHONE']
        vals['LAWYER_2_AUTH_ROW1'] = f'受委托人：姓  名：{n2}    工作单位：广东连越（深圳）律师事务所'
        vals['LAWYER_2_AUTH_ROW2'] = f'职  务：{t2}    电    话：{p2}'
        vals['LAWYER_2_CONTACT_LETTER'] = f'经办律师：{n2}，电话：{p2}'
        vals['LAWYER_2_CONTACT_SEMI'] = f'；{n2}，电话：{p2}'
        vals['LAWYER_2_CONTACT_LINE'] = f'{_display_lawyer(n2, t2)}联系方式（电话）： {p2}'
    else:
        for key in ['LAWYER_2_NAME', 'LAWYER_2_TITLE', 'LAWYER_2_PHONE', 'LAWYER_2_AUTH_ROW1', 'LAWYER_2_AUTH_ROW2', 'LAWYER_2_CONTACT_LETTER', 'LAWYER_2_CONTACT_SEMI', 'LAWYER_2_CONTACT_LINE']:
            vals[key] = ''
    return vals


def _get_any(obj, *keys):
    for key in keys:
        value = obj.get(key) if isinstance(obj, dict) else None
        if value is not None and str(value).strip():
            return str(value).strip()
    return ''


def _party_detail_lines(inp, plaintiff, party_type, legal_rep, legal_rep_position):
    raw = inp.get('parties') or []
    parties = []
    for index, item in enumerate(raw, 1):
        if not isinstance(item, dict):
            continue
        name = _get_any(item, 'name')
        legacy._validate_party_name_line_breaks(name, index)
        pt = _get_any(item, 'partyType', 'party_type') or 'individual'
        legacy._check_party_name(name, pt)
        parties.append({
            'name': name,
            'party_type': pt,
            'id_no': _get_any(item, 'idNo', 'id_no'),
            'credit_code': _get_any(item, 'creditCode', 'credit_code'),
            'legal_rep': _get_any(item, 'legalRep', 'legal_rep'),
            'legal_rep_position': _get_any(item, 'legalRepPosition', 'legal_rep_position'),
            'relationship': _get_any(item, 'relationship'),
        })
    if not parties:
        parties = [{'name': plaintiff, 'party_type': party_type, 'id_no': '', 'credit_code': '', 'legal_rep': legal_rep, 'legal_rep_position': legal_rep_position, 'relationship': ''}]
    # 在拼授权书明细前补齐唯一组织，与证明使用同一组事实。多组织不共用顶层代表人。
    organizations = [party for party in parties if party['party_type'] == 'organization']
    if len(organizations) == 1:
        org = organizations[0]
        org['legal_rep'] = org['legal_rep'] or legal_rep
        org['legal_rep_position'] = org['legal_rep_position'] or legal_rep_position
    lines = []
    total = len(parties)
    for idx, party in enumerate(parties, 1):
        if party['party_type'] == 'organization':
            fields = ['组织', '统一社会信用代码：' + (party['credit_code'] or '______'), '法定代表人：' + (party['legal_rep'] or '______'), '法定代表人职务：' + (party['legal_rep_position'] or '______')]
        else:
            fields = ['自然人', '身份证号：' + (party['id_no'] or '______')]
        if party['relationship']:
            fields.append('与委托人关系：' + party['relationship'])
        prefix = '委托人' if total == 1 else f'委托人（{idx}）'
        lines.append(prefix + '：' + party['name'] + '（' + '；'.join(fields) + '）')
    return parties, organizations, '；'.join(lines)


def _criminal_stages(value):
    stages = legacy._normalize_stages(value, '342')
    legacy._validate_criminal_stages(stages, CONFIG['criminalStages'])
    return stages


def _counsel_term_warning(inp):
    start, end = legacy._parse_counsel_dates(inp['counsel_start_date'], inp['counsel_end_date'])
    return legacy._check_counsel_term(start, end, inp['counsel_term'])


def normalize_342(inp):
    p = {k: str(inp.get(k) if inp.get(k) is not None else '').strip() for k in [
        'case_type', 'party_type', 'plaintiff', 'defendant', 'cause', 'stage', 'case_no',
        'court', 'detention', 'legal_rep', 'legal_rep_position', 'fee_type', 'fee_desc',
        'client_id_no', 'client_phone', 'client_relationship', 'counsel_start_date', 'counsel_end_date', 'counsel_term',
        'second_instance_fee',
    ]}
    pending = []
    letter_only = bool(inp.get('letter_only'))
    year = str(inp.get('year') or __import__('datetime').date.today().year)
    lawyer_vals = _lawyer_replacements(inp)
    case_type = {'民事': 'civil', '民商事': 'civil', '商事': 'civil', 'civil': 'civil', '刑事': 'criminal', 'criminal': 'criminal', '常年法律顾问': 'legal_counsel', 'legal_counsel': 'legal_counsel'}.get(p['case_type'])
    if not case_type:
        fail('案件类型只能是 civil、criminal 或 legal_counsel')
    if p['plaintiff']:
        legacy._check_party_list(p['plaintiff'])
    if case_type == 'legal_counsel':
        if p['fee_type'] not in ('', 'fixed', '固定'):
            fail('常年法律顾问合同只支持固定收费')
        for key, label in [('plaintiff', '委托方'), ('fee_desc', '律师费'), ('counsel_start_date', '顾问服务开始日'), ('counsel_end_date', '顾问服务结束日'), ('counsel_term', '顾问期限')]:
            if not p[key] or '______' in p[key] or p[key] in ('待填', '待补充', '待核实'):
                fail(label + '不能为空或使用占位内容')
        warning = _counsel_term_warning(p)
        if warning:
            pending.append(warning)
        fi = parse_fee_342(p['fee_desc'], 'fixed')
        reps = {**lawyer_vals, 'YEAR': year, 'CLIENT_NAME': p['plaintiff'], 'COUNSEL_START_DATE': p['counsel_start_date'], 'COUNSEL_END_DATE': p['counsel_end_date'], 'COUNSEL_TERM': p['counsel_term'], 'COUNSEL_FEE_UPPER': fi['upfront'], 'COUNSEL_FEE_SHORT': fi['upfront_short']}
        return {'input': p, 'case_type': case_type, 'party_type': 'organization', 'fee_type': 'fixed', 'fee_info': fi, 'replacements': reps, 'group': '常年法律顾问', 'pending_items': pending}
    if case_type == 'criminal':
        party_type = 'individual'
        fee_type = 'fixed'
        if p['fee_type'] not in ('', 'fixed', '固定'):
            fail('刑事模板只支持固定收费')
    else:
        party_type = {'个人': 'individual', 'individual': 'individual', '公司': 'organization', 'organization': 'organization', 'company': 'organization'}.get(p['party_type'])
        if not party_type:
            fail('民事委托方主体类型必须明确选择 individual 或 organization')
        fee_type = {'fixed': 'fixed', '固定': 'fixed', 'semi_risk': 'semi_risk', '半风险': 'semi_risk', 'semi-risk': 'semi_risk', 'pure_risk': 'pure_risk', '全风险': 'pure_risk', 'pure-risk': 'pure_risk'}.get(p['fee_type'])
        if not fee_type:
            fail('收费方式只能是固定、半风险或全风险')
    for key, label in [('plaintiff', '委托方'), ('defendant', '对方/当事人'), ('cause', '案由/罪名'), ('fee_desc', '律师费'), ('stage', '代理阶段')]:
        if key == 'fee_desc' and letter_only:
            continue
        if not p[key]:
            fail(label + '不能为空')
    legacy._check_party_list(p['defendant'])
    legacy._validate_case_no(p)
    stages = _criminal_stages(p['stage']) if case_type == 'criminal' else legacy._normalize_stages(p['stage'], '342')
    if case_type == 'criminal':
        legacy._validate_criminal_relationship(p)
    if letter_only:
        fi = {'upfront': '______', 'upfront_short': '______', 'risk_rate': '______', 'risk_rate_num': '______', 'second_instance_fee_short': '______'}
    else:
        kinds = inp.get('document_kinds')
        contract = not kinds or any(kind in ('civil_contract', 'civil_contract_org') for kind in kinds)
        fi = parse_fee_342(p['fee_desc'], fee_type, contract=contract)
        fi.setdefault('risk_rate_num', '______')
        fi.setdefault('second_instance_fee_short', '______')
        if fee_type == 'fixed' and case_type == 'civil':
            second_raw = p['second_instance_fee']
            if second_raw:
                second_amount = _money(second_raw)
                fi['second_instance_fee_short'] = second_amount['upfront_short'].replace('¥', '')
    parties, organizations, party_details = _party_detail_lines(inp, p['plaintiff'], party_type, p['legal_rep'], p['legal_rep_position'])
    org_party = organizations[0] if organizations else None
    credit_code = (org_party or {}).get('credit_code') or '______'
    cause = re.sub(r'纠纷$', '', p['cause'])
    crime = re.sub(r'^涉嫌\s*', '', p['cause'])
    crime = re.sub(r'罪$', '', crime) + '罪'
    label = (p['defendant'] + '涉嫌' + crime + '一案') if case_type == 'criminal' else (_trim_name(p['plaintiff']) + 'vs' + _trim_name(p['defendant']) + ' ' + p['cause'])
    stage_map = {'侦查': '①', '审查起诉': '②', '一审': '③', '二审': '④', '再审': '⑤', '申诉': '申诉'}
    last = stages[-1]
    relationship = p['client_relationship']
    if not relationship:
        relationship = '______'
    relationship_clause = '' if relationship == '本人' else f'委托人 {p["plaintiff"]} 与在押人员 {p["defendant"]} 是{relationship}关系，'
    arbitration_permission = ''
    if '仲裁' in p['stage']:
        arbitration_permission = '如本案涉及仲裁阶段，上列受托人另有权代为提起仲裁、反仲裁；代为选定仲裁庭组成方式；代为选定仲裁庭组庭人员与选定仲裁员；代为承认、放弃、变更仲裁请求；代为撤回仲裁申请；代为处理撤销仲裁裁决；代为申请执行仲裁裁决。'
    reps = {
        **lawyer_vals,
        'ARBITRATION_AUTH_CLAUSE': arbitration_permission,
        'PLAINTIFF': p['plaintiff'], 'CLIENT': p['plaintiff'], 'DEFENDANT': p['defendant'],
        'CAUSE': crime if case_type == 'criminal' else cause, 'CRIME': crime,
        'YEAR': year, 'CASE_NO': p['case_no'] or '______',
        'COURT': p['court'] or '______人民法院', 'DETENTION': p['detention'] or '______看守所',
        'LEGAL_REP': p['legal_rep'] or '______', 'LEGAL_REP_POSITION': p['legal_rep_position'] or '______',
        'UPFRONT_FEE': fi['upfront'], 'UPFRONT_FEE_SHORT': fi['upfront_short'].replace('¥', '').replace('￥', ''),
        'SECOND_INSTANCE_FEE_SHORT': fi.get('second_instance_fee_short', '______'),
        'RISK_RATE': fi['risk_rate'], 'RISK_RATE_NUM': fi.get('risk_rate_num', '______'),
        'CASE_LABEL': label, 'PARTY_DETAILS': party_details, 'CREDIT_CODE': credit_code,
        'ORG_PARTY_NAME': (org_party or {}).get('name') or p['plaintiff'],
        'CLIENT_ID_NO': p['client_id_no'] or '______', 'CLIENT_PHONE': p['client_phone'] or '______', 'CLIENT_RELATIONSHIP_CLAUSE': relationship_clause,
        'DEFENDANT_CAUSE': p['defendant'] + ' ' + cause,
        'CASE_FULL': p['plaintiff'] + '与' + p['defendant'] + ' ' + cause + '纠纷',
        'FIRST_STAGE': stages[0] + '阶段',
        'STAGE': (''.join(stage_map.get(s, s) for s in stages) if case_type == 'criminal' else p['stage']),
        'STAGE_DESC': last + ('阶段' if last in ('侦查', '审查起诉') else '') + '终结',
    }
    group = '刑事' if case_type == 'criminal' else ('公司委托' if party_type == 'organization' else '个人委托')
    return {'input': p, 'case_type': case_type, 'party_type': party_type, 'fee_type': fee_type, 'fee_info': fi, 'replacements': reps, 'group': group, 'pending_items': pending, 'parties': parties, 'organizations': organizations}


def _set_paragraph_text(p, text):
    nodes = list(p.iter(W + 't'))
    if not nodes:
        fail('收费条款锚点段落没有文字节点')
    nodes[0].text = text
    nodes[0].set(XMLSPACE, 'preserve')
    for node in nodes[1:]:
        node.text = ''


def _swap_fee(xml_bytes, fee_type):
    clauses = FEE_CLAUSES.get(fee_type)
    if not clauses:
        fail('未知收费类型：' + str(fee_type))
    root = etree.fromstring(xml_bytes)
    anchors = []
    for p in root.iter(W + 'p'):
        s = ''.join(t.text or '' for t in p.iter(W + 't'))
        if ('甲乙双方协商确定' in s and '收费模式' in s) or ('本合同律师费约定如下' in s):
            anchors.append(p)
    if len(anchors) != 1:
        fail('收费条款锚点数量应为 1，实际为 ' + str(len(anchors)))
    anchor = anchors[0]
    old = []
    nxt = anchor.getnext()
    while nxt is not None:
        text = ''.join(t.text or '' for t in nxt.iter(W + 't')) if nxt.tag == W + 'p' else ''
        if re.match(r'^\s*(?:[1-9][.．、]|（[1-9]）)', text):
            old.append(nxt)
        elif not text.strip():
            pass
        else:
            break
        nxt = nxt.getnext()
    pPr = anchor.find(W + 'pPr')
    first_run = anchor.find(W + 'r')
    rPr = first_run.find(W + 'rPr') if first_run is not None else None
    _set_paragraph_text(anchor, clauses[0])
    for node in old:
        node.getparent().remove(node)
    cur = anchor
    for clause in clauses[1:]:
        np = etree.Element(W + 'p')
        if pPr is not None:
            np.append(deepcopy(pPr))
        nr = etree.SubElement(np, W + 'r')
        if rPr is not None:
            nr.append(deepcopy(rPr))
        nt = etree.SubElement(nr, W + 't')
        nt.text = clause
        nt.set(XMLSPACE, 'preserve')
        cur.addnext(np)
        cur = np
    return etree.tostring(root, xml_declaration=True, encoding='UTF-8', standalone=True)


def _replace_range(nodes, start, end, value):
    pos = 0
    hits = []
    for idx, node in enumerate(nodes):
        txt = node.text or ''
        a = pos
        b = pos + len(txt)
        pos = b
        if a < end and b > start:
            hits.append((idx, a, b))
    if not hits:
        return
    first_idx, a, b = hits[0]
    txt = nodes[first_idx].text or ''
    l = max(start, a) - a
    h = min(end, b) - a
    if len(hits) == 1:
        nodes[first_idx].text = txt[:l] + value + txt[h:]
    else:
        nodes[first_idx].text = txt[:l] + value
    nodes[first_idx].set(XMLSPACE, 'preserve')
    for k, (idx, a, b) in enumerate(hits[1:]):
        txt = nodes[idx].text or ''
        l = max(start, a) - a
        h = min(end, b) - a
        if idx == hits[-1][0]:
            nodes[idx].text = txt[h:]
        else:
            nodes[idx].text = txt[:l] + txt[h:]
        nodes[idx].set(XMLSPACE, 'preserve')


def _fill_xml(data, replacements):
    root = etree.fromstring(data)
    for p in root.iter(W + 'p'):
        nodes = list(p.iter(W + 't'))
        if not nodes:
            continue
        full = ''.join(t.text or '' for t in nodes)
        matches = list(re.finditer(r'\{\{([A-Z0-9_]+)\}\}', full))
        for match in reversed(matches):
            key = match.group(1)
            if key not in replacements:
                fail('未知占位符：{{' + key + '}}')
            _replace_range(nodes, match.start(), match.end(), str(replacements[key]))
    return etree.tostring(root, xml_declaration=True, encoding='UTF-8', standalone=True)


def _fill_zip(template_path, out_path, replacements, fee_type=None, is_civil_contract=False):
    with zipfile.ZipFile(template_path, 'r') as zin:
        items = [(info, zin.read(info.filename)) for info in zin.infolist()]
    out_items = []
    for info, data in items:
        name = info.filename
        if name.startswith('word/') and (name.endswith('.xml') or name.endswith('.rels')):
            if is_civil_contract and name == 'word/document.xml':
                data = _swap_fee(data, fee_type)
            data = _fill_xml(data, replacements)
        out_items.append((info, data))
    with zipfile.ZipFile(out_path, 'w', zipfile.ZIP_DEFLATED) as zout:
        for info, data in out_items:
            zout.writestr(info, data)


def _assert_no_placeholders(out_path):
    with zipfile.ZipFile(out_path) as z:
        for name in z.namelist():
            if name.startswith('word/') and name.endswith('.xml'):
                text = z.read(name).decode('utf-8', 'ignore')
                if '{{' in text:
                    fail('生成后存在残留占位符：' + name)


def generate_342(inp, out_dir):
    out_dir = Path(out_dir)
    norm = normalize_342(inp)
    group = norm['group']
    group_entries = MANIFEST['groups'][group]
    kinds = inp.get('document_kinds') or None
    if kinds:
        allowed = {e['kind'] for e in group_entries}
        unknown = [k for k in kinds if k not in allowed]
        if unknown:
            fail('当前模板组不支持的文书种类：' + '、'.join(unknown))
        selected = [e for e in group_entries if e['kind'] in set(kinds)]
    else:
        selected = list(group_entries)
    proc_ids = inp.get('procedural_ids') or []
    proc_map = {e['id']: e for e in MANIFEST['procedural']}
    for pid in proc_ids:
        if pid not in proc_map:
            fail('未知程序性文书模板：' + str(pid))
    selected_kinds = {entry['kind'] for entry in selected}
    if 'legal_rep_certificate' in selected_kinds:
        legacy.validate_certificate_parties(inp)
    pending = norm['pending_items']
    # 清单仅使用第一名律师的电话；合同、告知书和代表人身份证明不使用律师电话。
    contacts = {'civil_authorization', 'civil_authorization_org', 'criminal_authorization', 'law_firm_letter', 'meeting_letter'}
    checklists = {'client_checklist', 'client_checklist_org', 'client_checklist_criminal'}
    for index in (1, 2):
        if not (selected_kinds & contacts or (index == 1 and selected_kinds & checklists)):
            continue
        name = norm['replacements'].get(f'LAWYER_{index}_NAME')
        if name and legacy._is_placeholder(norm['replacements'].get(f'LAWYER_{index}_PHONE')):
            pending.append(f'律师 {name} 的手机号为空，已留空待补')
    if norm['case_type'] == 'criminal':
        pending.extend(legacy._criminal_pending_items(norm['input'], selected_kinds))
    if legacy._is_placeholder(norm['input']['court']):
        court_docs = []
        if 'law_firm_letter' in selected_kinds:
            court_docs.append('律师事务所函')
        if proc_ids:
            court_docs.append('附加程序性文书')
        if court_docs:
            pending.append('补充办案机关后再出具' + '和'.join(court_docs) + '正式签署版')
    # 所函可能在立案前单独出具，仅合同及授权书提示补案号。
    numbered = {'civil_contract', 'civil_contract_org', 'civil_authorization', 'civil_authorization_org',
                'criminal_contract', 'criminal_authorization'}
    if selected_kinds & numbered and legacy._is_placeholder(norm['input']['case_no']):
        pending.append('补充案件真实案号后再出具正式签署版（当前案号留空占位，不得编造）')
    if selected_kinds & {'civil_contract', 'civil_contract_org'} and norm['fee_type'] == 'fixed' and not norm['input']['second_instance_fee']:
        pending.append('二审阶段律师费未填写，已在文书中留空待补')
    org_fields = [('credit_code', '统一社会信用代码'), ('legal_rep', '法定代表人姓名'), ('legal_rep_position', '法定代表人职务')]
    if 'legal_rep_certificate' in selected_kinds:
        for party in norm['organizations']:
            for key, label in org_fields:
                if legacy._is_placeholder(party[key]):
                    pending.append(f"补充{party['name']}的{label}后再签署法定代表人身份证明")
    if selected_kinds & {'civil_authorization', 'civil_authorization_org'}:
        for party in norm['parties']:
            fields = [('id_no', '身份证号码')]
            if party['party_type'] == 'organization':
                fields = org_fields
            for key, label in fields:
                if legacy._is_placeholder(party[key]):
                    pending.append(f"补充委托人{party['name']}的{label}后再签署授权委托书")
    out_dir.mkdir(parents=True, exist_ok=True)
    files = {}
    manifest = {}
    for entry in selected:
        tpl = ASSETS / entry['relativePath']
        is_civil_contract = entry['kind'] in ('civil_contract', 'civil_contract_org') and norm['case_type'] == 'civil'
        outputs = [(entry['fileName'], norm['replacements'])]
        if entry['kind'] == 'legal_rep_certificate':
            outputs = [
                (name, {**norm['replacements'], **fields, 'ORG_PARTY_NAME': fields['PLAINTIFF']})
                for name, fields in legacy.certificate_outputs(entry['fileName'], norm['organizations'])
            ]
            if not outputs or len({name for name, _ in outputs}) != len(norm['organizations']):
                fail('法定代表人身份证明与组织当事人数量不一致')
        for name, replacements in outputs:
            out = out_dir / name
            _fill_zip(tpl, out, replacements, norm['fee_type'] if is_civil_contract else None, is_civil_contract)
            _assert_no_placeholders(out)
            files[name] = str(out)
            manifest[name] = {'kind': entry['kind'], 'role': entry['role'], 'path': str(out)}
    for pid in proc_ids:
        entry = proc_map[pid]
        tpl = ASSETS / entry['relativePath']
        out = out_dir / entry['fileName']
        _fill_zip(tpl, out, norm['replacements'], None, False)
        _assert_no_placeholders(out)
        files[entry['fileName']] = str(out)
        manifest[entry['fileName']] = {'kind': 'procedural', 'role': entry['role'], 'path': str(out)}
    return {'success': True, 'version': '3.4.2', 'files': files, 'manifest': manifest,
            'normalized': {'case_type': norm['case_type'], 'party_type': norm['party_type'], 'group': group, 'fee_type': norm['fee_type'], 'fee_info': norm['fee_info'], 'replacements': norm['replacements']},
            'pending_items': norm.get('pending_items', [])}


def main(argv=None):
    # 预检只通过标准输入接收所需字段，不生成文书或临时文件。
    flags = sys.argv[1:] if argv is None else argv
    if flags in (['--check-period'], ['--check-pure-risk']):
        inp = json.load(sys.stdin)
        try:
            if flags == ['--check-pure-risk']:
                parse_fee_342(inp['fee_desc'], 'pure_risk')
            elif inp['case_type'] == 'legal_counsel':
                _counsel_term_warning(inp)
            elif inp['version'] == '342':
                _criminal_stages(inp['stage'])
            else:
                legacy._validate_criminal_stages(legacy._normalize_stages(inp['stage']))
            message = ''
        except ValueError as exc:
            message = str(exc)
        print(json.dumps({'message': message}, ensure_ascii=False))
        return 0
    parser = argparse.ArgumentParser()
    parser.add_argument('--input', required=True)
    parser.add_argument('--out-dir', required=True)
    parser.add_argument('--result-file', required=True)
    args = parser.parse_args(argv)
    try:
        inp = _load_json(args.input)
        result = generate_342(inp, args.out_dir)
    except FeeDescriptionError as exc:
        result = {'success': False, 'error_kind': 'input', 'field': 'feeDesc', 'errors': [str(exc)]}
    except Exception as exc:
        result = {'success': False, 'error_kind': 'input', 'errors': [str(exc)]}
    Path(args.result_file).write_text(json.dumps(result, ensure_ascii=False), encoding='utf-8')
    print('---RESULT_JSON---')
    print(json.dumps(result, ensure_ascii=False))
    return 0 if result.get('success') else 1


if __name__ == '__main__':
    sys.exit(main())
