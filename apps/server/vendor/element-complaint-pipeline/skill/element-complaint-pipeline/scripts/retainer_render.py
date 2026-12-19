#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Offline renderer for the retainer-offline templates (13 委托材料 + 22 程序性文书; 35 total).

The template assets and field/fee rules are derived from the read-only source
skill `litigation-retainer-generator-offline` 3.4.2 (folder retainer-offline).
This module reproduces its placeholder substitution, case-field normalization,
amount/fee parsing and civil-contract fee-clause injection in Python; it does
not copy the browser workbench, OCR driver or Excel importer.

Rendered files are fixed-template documents (boilerplate + structured case
fields), not AI-generated prose; they are outside the S0-S6 humanizer gate.
"""
import argparse
import copy
import datetime as dt
import hashlib
import io
import json
import re
import sys
import zipfile
from pathlib import Path

from lxml import etree

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
CONFIG_PATH = ROOT / 'references' / 'retainer-config.json'
MANIFEST_PATH = ROOT / 'references' / 'retainer-templates.json'
TPL_ROOT = ROOT / 'retainer-templates'
W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
XML_NS = 'http://www.w3.org/XML/1998/namespace'

_CFG = None
_MANIFEST = None


def Q(tag):
    return '{%s}%s' % (W, tag)


RISK_FEE_PROHIBITED_KEYWORDS = ('离婚', '婚姻', '继承', '赡养', '扶养', '抚养', '抚恤金', '救济金',
                                '最低生活保障', '社会保险待遇', '劳动报酬', '劳动争议', '工伤', '行政',
                                '国家赔偿', '群体性')
ALL_CLIENT_ROLES = ('原告', '被告', '第三人', '上诉人', '被上诉人', '申请人', '被申请人',
                    '申请执行人', '被执行人', '其他')
CLIENT_ROLE_ALIASES = {'plaintiff': '原告', 'defendant': '被告', 'third_party': '第三人',
                       'appellant': '上诉人', 'appellee': '被上诉人', 'applicant': '申请人',
                       'respondent': '被申请人', 'enforcement_applicant': '申请执行人',
                       'person_subject_to_enforcement': '被执行人', 'other': '其他'}
PARTY_SEPARATORS = r'[、，,；;]'
PARTY_HEADER_RE = re.compile(r'^(\s*[^：]*：\s*)\{\{(PLAINTIFF|DEFENDANT)\}\}，________，住________，联系电话________。\s*$')


def _split_party_names(s):
    return [x.strip() for x in re.split(PARTY_SEPARATORS, str(s or '')) if x.strip()]


def _norm_party_item(item, label):
    if isinstance(item, str):
        name = item.strip()
        if not name:
            raise ValueError('%s 中存在空当事人姓名' % label)
        return {'name': name}
    if isinstance(item, dict):
        name = str(item.get('name') or '').strip()
        if not name:
            raise ValueError('%s 的每一项必须包含 name' % label)
        q = {'name': name}
        for k in ('details', 'address', 'phone'):
            v = str(item.get(k) or '').strip()
            if v:
                q[k] = v
        return q
    raise ValueError('%s 的每一项必须为姓名或含 name 的对象' % label)


def _normalize_party_group(raw, single, label, key):
    """Return (joined_name, list_of_party_dicts) for plaintiffs/defendants."""
    if raw is not None:
        if not isinstance(raw, list) or not raw:
            raise ValueError('%s 必须为非空数组（每项为姓名或含 name 的对象）' % key)
        items = [_norm_party_item(x, key) for x in raw]
        joined = '、'.join(x['name'] for x in items)
        if single and single != joined and single not in {x['name'] for x in items}:
            raise ValueError('%s 与 %s 不一致；请只填写其中一种' % (label, key))
        return joined, items
    names = _split_party_names(single)
    if not names:
        return '', []
    return '、'.join(names), [{'name': n} for n in names]


def load_config():
    global _CFG
    if _CFG is None:
        _CFG = json.loads(CONFIG_PATH.read_text(encoding='utf-8-sig'))
    return _CFG


def load_manifest():
    global _MANIFEST
    if _MANIFEST is None:
        _MANIFEST = json.loads(MANIFEST_PATH.read_text(encoding='utf-8-sig'))
    return _MANIFEST


def _sha(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def _require(ok, message):
    if not ok:
        raise ValueError(message)


def _is_within(path, root):
    try:
        Path(path).resolve().relative_to(Path(root).resolve())
        return True
    except ValueError:
        return False


def _bare_placeholder(token):
    token = str(token)
    if token.startswith('{{') and token.endswith('}}'):
        return token[2:-2]
    return token


# ---------------------------------------------------------------- money / fee
CN_UPPER = '零壹贰叁肆伍陆柒捌玖'
CN_ORD = '零一二三四五六七八九'


def integer_cn(value, ordinary=False):
    n = int(value)
    _require(0 <= n < 10 ** 16, '金额超出范围（小于一亿亿元）')
    ds = CN_ORD if ordinary else CN_UPPER
    us = ['', '十', '百', '千'] if ordinary else ['', '拾', '佰', '仟']
    if n == 0:
        return '零'
    chunks = []
    x = n
    while x:
        chunks.append(x % 10000)
        x //= 10000
    out = ''
    gap = False
    for i in range(len(chunks) - 1, -1, -1):
        v = chunks[i]
        if not v:
            gap = bool(out)
            continue
        if out and (gap or v < 1000):
            out += '零'
        part = ''
        zero = False
        for p in (3, 2, 1, 0):
            d = (v // (10 ** p)) % 10
            if d:
                if zero:
                    part += '零'
                part += ds[d] + us[p]
                zero = False
            elif part:
                zero = True
        out += part + ['', '万', '亿', '兆'][i]
        gap = False
    if ordinary:
        out = re.sub(r'^一十', '十', out)
    return out


def parse_money(value):
    s = str(value).strip().replace('，', ',').replace('萬', '万')
    if ',' in s:
        _require(re.fullmatch(r'\d{1,3}(,\d{3})+(\.\d+)?\s*万?元?整?', s) is not None, '千位分隔符格式错误')
    s = s.replace(',', '')
    m = re.fullmatch(r'(\d+)(?:\.(\d+))?\s*(万)?(?:元)?(?:整)?', s)
    _require(m is not None, '金额请填写数字，例如 2.5万元或 50000元')
    f = m.group(2) or ''
    scale = 10 ** len(f)
    raw = int(m.group(1) + f) * (1000000 if m.group(3) else 100)
    _require(raw % scale == 0, '金额精度不能超过分')
    cents = raw // scale
    yuan = cents // 100
    j = (cents // 10) % 10
    fen = cents % 10
    upper = integer_cn(yuan) + '元'
    if not j and not fen:
        upper += '整'
    else:
        if j:
            upper += CN_UPPER[j] + '角'
        elif yuan:
            upper += '零'
        if fen:
            upper += CN_UPPER[fen] + '分'
    short = '¥' + str(yuan)
    if cents % 100:
        short += '.' + str(cents % 100).zfill(2).rstrip('0')
    return {'upfront': upper, 'upfront_short': short, 'cents': str(cents)}


def rate_text(r):
    parts = str(r).split('.')
    out = '百分之' + integer_cn(int(parts[0]), True)
    if len(parts) > 1:
        out += '点' + ''.join(CN_ORD[int(c)] for c in parts[1])
    return out + '（%s%%）' % r


def _cn_rate_to_str(s):
    s = s.replace('两', '二').replace('〇', '零')
    if re.fullmatch(r'\d+(?:\.\d+)?', s):
        return s
    parts = s.split('点')
    _require(len(parts) <= 2, '中文百分比格式错误')
    whole = None
    for i in range(0, 101):
        if integer_cn(i, True) == parts[0]:
            whole = i
            break
    _require(whole is not None, '无法识别中文百分比')
    if len(parts) > 1:
        _require(re.fullmatch(r'[零一二三四五六七八九]+', parts[1]) is not None, '小数百分比格式错误')
        return str(whole) + '.' + ''.join(str(CN_ORD.index(c)) for c in parts[1])
    return str(whole)


def probe_fee_kind(desc):
    cfg = load_config()
    s = str(desc or '').strip().replace('％', '%').replace('萬', '万')
    has_rate = bool(re.search(r'(\d+(?:\.\d+)?)\s*%', s)) or ('百分之' in s)
    rest = re.sub(r'(\d+(?:\.\d+)?)\s*%', '', s)
    rest = re.sub(r'百分之[零〇一二两三四五六七八九十百点\d.]+', '', rest)
    has_amount = bool(re.search(r'\d[\d,]*(?:\.\d+)?\s*万?元?', rest))
    if has_amount and has_rate:
        return 'semi_risk'
    if not has_amount and has_rate:
        return 'pure_risk'
    if has_amount and not has_rate:
        return 'fixed'
    return 'semi_risk' if any(k in s for k in cfg['riskKeywords']) else 'fixed'


def parse_fee(value, fee_type):
    s = str(value).strip().replace('％', '%').replace('萬', '万')
    m_num = re.search(r'(\d+(?:\.\d+)?)\s*%', s)
    m_chi = re.search(r'百分之([零〇一二两三四五六七八九十百点\d.]+)', s)
    _require((1 if m_num else 0) + (1 if m_chi else 0) <= 1, '请只填写一个风险费率')
    rate = None
    if m_num:
        rate = m_num.group(1)
        s = s[:m_num.start()] + s[m_num.end():]
    elif m_chi:
        rate = _cn_rate_to_str(m_chi.group(1))
        s = s[:m_chi.start()] + s[m_chi.end():]
    amounts = re.findall(r'\d[\d,]*(?:\.\d+)?\s*万?元?', s)
    _require(len(amounts) <= 1 and not re.search(r'[-负]|结果|另付|后期\s*\d', s),
             '请提供一个明确金额；多金额、分期或结果收费暂不支持自动生成')
    if fee_type == 'pure_risk':
        _require(not amounts, '全风险收费不填写前期金额，只填风险比例（例如 回款额的15%）')
        _require(rate is not None and 0 < float(rate) <= 100, '全风险收费需要 0 至 100 之间的费率')
        return {'upfront': '零元整', 'upfront_short': '0', 'cents': '0', 'risk_rate': rate_text(rate)}
    _require(len(amounts) == 1, '请提供一个明确金额')
    res = parse_money(amounts[0])
    res['risk_rate'] = '百分之___（___%）'
    if fee_type == 'semi_risk':
        _require(rate is not None and 0 < float(rate) <= 100, '半风险收费需要前期金额和 0 至 100 之间的费率')
        res['risk_rate'] = rate_text(rate)
    else:
        _require(rate is None and not re.search(r'风险|回款|分成', s), '固定收费（含刑事模板）不接受比例或结果收费')
    return res


# ---------------------------------------------------------------- normalization
def _choose(v, mapping, auto):
    if not v or v in ('自动识别', 'auto'):
        return auto()
    _require(v in mapping, '无法识别选项：%s' % v)
    return mapping[v]


def _trim_name(s):
    for x in ('有限责任公司', '股份有限公司', '有限公司', '有限合伙'):
        s = s.replace(x, '')
    return s[:6]


def normalize(data, year=None):
    cfg = load_config()
    year = int(year or dt.date.today().year)
    p = {}
    for f in cfg['fields']:
        key = f['key']
        raw = data.get(key)
        if raw is None:
            for name in [f.get('label', '')] + list(f.get('aliases', [])):
                if name in data:
                    raw = data[name]
                    break
        p[key] = str('' if raw is None else raw).strip()
    raw_plist = data.get('plaintiffs')
    if raw_plist is None:
        raw_plist = data.get('原告列表')
    raw_dlist = data.get('defendants')
    if raw_dlist is None:
        raw_dlist = data.get('被告列表')
    p['plaintiff'], plist = _normalize_party_group(raw_plist, p['plaintiff'], '委托方', 'plaintiffs/原告列表')
    p['defendant'], dlist = _normalize_party_group(raw_dlist, p['defendant'], '对方/当事人', 'defendants/被告列表')
    t = p['cause'] + ' ' + p['stage']
    ct = _choose(p['case_type'], {'民商事': 'civil', '民事': 'civil', '商事': 'civil', 'civil': 'civil',
                                  '刑事': 'criminal', 'criminal': 'criminal'},
                 lambda: 'civil' if ('纠纷' in t and not re.search(r'刑事|涉嫌|辩护|侦查|审查起诉', t))
                 else ('criminal' if any(k in t for k in cfg['criminalKeywords']) else 'civil'))
    party = 'individual' if ct == 'criminal' else _choose(
        p['party_type'], {'个人': 'individual', '公司': 'company', 'individual': 'individual', 'company': 'company'},
        lambda: 'company' if any(k in p['plaintiff'] for k in cfg['companyKeywords']) else 'individual')
    fee = _choose(p['fee_type'], {'固定': 'fixed', '半风险': 'semi_risk', '全风险': 'pure_risk', 'fixed': 'fixed',
                                  'semi_risk': 'semi_risk', 'pure_risk': 'pure_risk'},
                  lambda: 'fixed' if ct == 'criminal' else probe_fee_kind(p['fee_desc']))
    _require(ct != 'criminal' or fee == 'fixed', '刑事模板只支持固定收费')
    if fee in ('semi_risk', 'pure_risk') and any(k in p['cause'] for k in RISK_FEE_PROHIBITED_KEYWORDS):
        raise ValueError('案由“%s”属于或可能属于禁止风险代理的范围；请改用固定收费并核对现行收费规定' % p['cause'])
    if ct == 'criminal' and not p['defendant']:
        p['defendant'] = p['plaintiff']
    if ct == 'criminal' and not dlist and p['defendant']:
        dlist = [{'name': n} for n in _split_party_names(p['defendant'])]
    labels = {f['key']: f.get('label', f['key']) for f in cfg['fields']}
    for k in ('plaintiff', 'defendant', 'cause', 'fee_desc', 'stage'):
        _require(bool(p[k]), labels.get(k, k) + '不能为空')
    for v in p.values():
        _require(len(v) < 10000 and not re.search(r'[\x00-\x08\x0b\x0c\x0e-\x1f]', v), '字段过长或含有不支持的控制字符')
    stages = [x.strip() for x in re.split(r'[、，,；;/]+', p['stage'].replace('阶段', '')) if x.strip()]
    _require(bool(stages), '代理阶段不能为空')
    if ct == 'criminal':
        for st in stages:
            _require(st in cfg['criminalStages'], '未知刑事阶段：' + st)
    fi = parse_fee(p['fee_desc'], fee)
    cause = re.sub(r'纠纷$', '', p['cause'])
    crime = re.sub(r'^涉嫌\s*', '', p['cause'])
    crime = re.sub(r'罪$', '', crime) + '罪'
    if ct == 'criminal':
        label = '%s涉嫌%s一案' % (p['defendant'], crime)
    else:
        label = '%svs%s %s' % (_trim_name(p['plaintiff']), _trim_name(p['defendant']), p['cause'])
    criminal_stage_map = {'侦查': '①', '审查起诉': '②', '一审': '③', '二审': '④', '再审': '⑤', '申诉': '申诉'}
    replacements = {
        'PLAINTIFF': p['plaintiff'], 'CLIENT': p['plaintiff'], 'DEFENDANT': p['defendant'],
        'CAUSE': crime if ct == 'criminal' else cause, 'CRIME': crime, 'YEAR': str(year),
        'COURT': p['court'] or '______人民法院', 'DETENTION': p['detention'] or '______看守所',
        'LEGAL_REP': p['legal_rep'] or '______', 'LEGAL_REP_POSITION': p['legal_rep_position'] or '______',
        'UPFRONT_FEE': fi['upfront'], 'UPFRONT_FEE_SHORT': re.sub(r'[¥￥]', '', fi['upfront_short']),
        'RISK_RATE': fi['risk_rate'], 'CASE_LABEL': label,
        'DEFENDANT_CAUSE': '%s %s' % (p['defendant'], cause),
        'CASE_FULL': '%s与%s %s纠纷' % (p['plaintiff'], p['defendant'], cause),
        'FIRST_STAGE': stages[0] + '阶段',
        'STAGE': ''.join(criminal_stage_map.get(s, s) for s in stages) if ct == 'criminal' else p['stage'],
        'STAGE_DESC': stages[-1] + ('阶段' if stages[-1] in ('侦查', '审查起诉') else '') + '终结',
    }
    group = '刑事' if ct == 'criminal' else ('公司委托' if party == 'company' else '个人委托')
    return {'input': p, 'case_type': ct, 'party_type': party, 'fee_type': fee, 'fee_info': fi,
            'replacements': replacements, 'group': group, 'stages': stages,
            'party_groups': {'PLAINTIFF': plist, 'DEFENDANT': dlist}}


# ---------------------------------------------------------------- docx XML engine
def _ptext(p):
    return ''.join(t.text or '' for t in p.iter(Q('t')))


def _replace_range(nodes, start, end, value):
    pos = 0
    hits = []
    for n in nodes:
        txt = n.text or ''
        a = pos
        pos += len(txt)
        if a < end and pos > start:
            hits.append((n, a))
    if not hits:
        return False
    first, fa = hits[0]
    last, la = hits[-1]
    suffix = (last.text or '')[end - la:]
    first.text = (first.text or '')[:start - fa] + value + (suffix if first is last else '')
    first.set('{%s}space' % XML_NS, 'preserve')
    for n, _a in hits[1:]:
        n.text = suffix if n is last else ''
        n.set('{%s}space' % XML_NS, 'preserve')
    return True


def _replace_in_para(p, mapping):
    nodes = list(p.iter(Q('t')))
    if not nodes:
        return False
    text = ''.join(n.text or '' for n in nodes)
    if '{{' not in text:
        return False
    ms = list(re.finditer(r'\{\{[^{}]+\}\}', text))
    for m in reversed(ms):
        token = m.group(0)
        _require(token in mapping, '未知占位符：' + token)
        _replace_range(nodes, m.start(), m.end(), str(mapping[token]))
    return bool(ms)


def _expand_party_headers(root, party_groups):
    """Expand a party-header paragraph into one line per party.

    Only lines shaped like `申请人：{{PLAINTIFF}}，________，住________，联系电话________。`
    are expanded; other placeholder occurrences keep the joined-name replacement.
    Explicit party objects may fill the three blank fields (details/address/phone).
    """
    if not party_groups:
        return
    for p in list(root.iter(Q('p'))):
        s = _ptext(p)
        m = PARTY_HEADER_RE.match(s)
        if not m:
            continue
        token = m.group(2)
        parties = party_groups.get(token) or []
        if not parties:
            continue
        if len(parties) == 1 and not any(x.get(k) for x in parties for k in ('details', 'address', 'phone')):
            continue
        prefix = m.group(1)
        lines = []
        for party in parties:
            details = party.get('details') or '________'
            address = party.get('address') or '________'
            phone = party.get('phone') or '________'
            lines.append(prefix + party['name'] + '，' + details + '，住' + address + '，联系电话' + phone + '。')
        nodes = list(p.iter(Q('t')))
        _replace_range(nodes, 0, len(s), lines[0])
        anchor = p
        for line in lines[1:]:
            clone = copy.deepcopy(p)
            cnodes = list(clone.iter(Q('t')))
            _replace_range(cnodes, 0, len(lines[0]), line)
            anchor.addnext(clone)
            anchor = clone


def _underline_placeholders(p):
    for run in list(p.findall(Q('r'))):
        children = list(run)
        if any(c.tag not in (Q('rPr'), Q('t'), Q('br'), Q('tab')) for c in children):
            continue
        s = ''.join(c.text or '' for c in children if c.tag == Q('t'))
        if '{{' not in s:
            continue
        prop = run.find(Q('rPr'))
        other = [c for c in children if c.tag != Q('rPr')]
        pieces = []
        for child in other:
            if child.tag == Q('t'):
                for part in re.split(r'(\{\{[^{}]+\}\})', child.text or ''):
                    if part:
                        pieces.append((part, True))
            else:
                pieces.append((child, False))
        parent = run.getparent()
        idx = parent.index(run)
        for part, is_text in pieces:
            copy_run = etree.Element(Q('r'))
            if prop is not None:
                copy_run.append(copy.deepcopy(prop))
            if is_text:
                node = etree.SubElement(copy_run, Q('t'))
                node.set('{%s}space' % XML_NS, 'preserve')
                node.text = part
                if part.startswith('{{'):
                    rp = copy_run.find(Q('rPr'))
                    if rp is None:
                        rp = etree.Element(Q('rPr'))
                        copy_run.insert(0, rp)
                    for u in rp.findall(Q('u')):
                        rp.remove(u)
                    u = etree.SubElement(rp, Q('u'))
                    u.set(Q('val'), 'single')
            else:
                copy_run.append(copy.deepcopy(part))
            parent.insert(idx, copy_run)
            idx += 1
        parent.remove(run)


def _swap_fee(root, fee_type, clauses):
    _require(isinstance(clauses, list) and clauses, '未知收费类型')
    found = False
    for p in list(root.iter(Q('p'))):
        s = _ptext(p)
        is_anchor = ('甲乙双方协商确定' in s and '收费模式' in s) or ('本合同律师费约定如下' in s)
        if not is_anchor:
            continue
        _require(not found, '发现多处收费条款，请先整理模板')
        found = True
        old = []
        n = p.getnext()
        while n is not None:
            if n.tag == Q('p'):
                t = _ptext(n)
                if re.match(r'^\s*(?:[1-9][.．、]|（[1-9]）)', t):
                    old.append(n)
                    n = n.getnext()
                    continue
                if not t.strip():
                    n = n.getnext()
                    continue
                break
            n = n.getnext()
        for n in old:
            n.getparent().remove(n)
        nodes = list(p.iter(Q('t')))
        _require(bool(nodes), '收费条款锚点段落无文本')
        _replace_range(nodes, 0, len(s), clauses[0])
        _underline_placeholders(p)
        pPr = p.find(Q('pPr'))
        first_run = p.find(Q('r'))
        rPr = first_run.find(Q('rPr')) if first_run is not None else None
        anchor = p
        for text in clauses[1:]:
            np = etree.Element(Q('p'))
            if pPr is not None:
                np.append(copy.deepcopy(pPr))
            nr = etree.SubElement(np, Q('r'))
            if rPr is not None:
                nr.append(copy.deepcopy(rPr))
            nt = etree.SubElement(nr, Q('t'))
            nt.set('{%s}space' % XML_NS, 'preserve')
            nt.text = text
            anchor.addnext(np)
            anchor = np
            _underline_placeholders(np)
    _require(found, '未找到收费条款锚点（应含“甲乙双方协商确定”且含“收费模式”，或含“本合同律师费约定如下”）')
    return True


def _transform_docx(data, replacements, do_fee=False, fee_type=None, clauses=None, party_groups=None):
    zin = zipfile.ZipFile(io.BytesIO(data))
    out = io.BytesIO()
    with zipfile.ZipFile(out, 'w') as zout:
        for info in zin.infolist():
            payload = zin.read(info.filename)
            if info.filename.startswith('word/') and info.filename.endswith('.xml'):
                root = etree.fromstring(payload)
                changed = False
                if do_fee and info.filename == 'word/document.xml':
                    _swap_fee(root, fee_type, clauses)
                    changed = True
                if party_groups and info.filename == 'word/document.xml':
                    _expand_party_headers(root, party_groups)
                    changed = True
                for p in list(root.iter(Q('p'))):
                    if _replace_in_para(p, replacements):
                        changed = True
                if changed:
                    payload = etree.tostring(root, xml_declaration=True, encoding='UTF-8', standalone=True)
            zout.writestr(info, payload)
    zin.close()
    return out.getvalue()


def inspect_docx(data):
    z = zipfile.ZipFile(io.BytesIO(data))
    chunks = []
    fields = set()
    for name in z.namelist():
        if name.startswith('word/') and name.endswith('.xml'):
            root = etree.fromstring(z.read(name))
            for p in root.iter(Q('p')):
                s = _ptext(p)
                if s:
                    chunks.append(s)
            fields.update(re.findall(r'\{\{[^{}]+\}\}', ''.join(t.text or '' for t in root.iter(Q('t')))))
    z.close()
    return '\n'.join(chunks), sorted(fields)


# ---------------------------------------------------------------- commands
def _templates_for(group, category='', docs='', manifest=None):
    manifest = manifest or load_manifest()
    templates = [t for t in manifest['templates'] if t['group'] == group]
    if group == '程序性文书' and category:
        cat = category.strip()
        templates = [t for t in templates if t.get('category') == cat or str(t.get('category', '')).startswith(cat + '-')]
    if docs:
        tokens = [x.strip() for x in re.split(r'[,，]+', docs) if x.strip()]
        sel = []
        for tok in tokens:
            hits = [t for t in templates if tok in (t['name'], Path(t['file']).name, Path(t['file']).stem)]
            _require(bool(hits), '找不到文书：%s；可选：%s' % (tok, '、'.join(t['name'] for t in templates)))
            for h in hits:
                if h not in sel:
                    sel.append(h)
        templates = sel
    return templates


def cmd_list(args):
    manifest = load_manifest()
    rows = [t for t in manifest['templates'] if not args.group or t['group'] == args.group]
    for t in rows:
        cat = (' / ' + t['category']) if t.get('category') else ''
        rv = t.get('review') or {}
        print('%s | %s%s | %s | scope=%s | warnings=%d' % (
              t['id'], t['group'], cat, t['name'], rv.get('scope', ''), len(rv.get('warnings', []))))
        for w in rv.get('warnings', []):
            print('    ! ' + w)
    return 0


def cmd_verify(args):
    manifest = load_manifest()
    cfg = load_config()
    errors = []
    for t in manifest['templates']:
        src = TPL_ROOT / t['file']
        if not src.exists():
            errors.append('%s: template missing %s' % (t['id'], t['file']))
            continue
        if _sha(src) != t['sha256']:
            errors.append('%s: sha256 mismatch %s' % (t['id'], t['file']))
        _, fields = inspect_docx(src.read_bytes())
        unknown = [k for k in fields if _bare_placeholder(k) not in cfg['placeholders']]
        if unknown:
            errors.append('%s: unknown placeholders %s' % (t['id'], ','.join(unknown)))
        if not fields:
            errors.append('%s: no case placeholders' % t['id'])
    body = {'ok': not errors, 'templates': len(manifest['templates']), 'errors': errors,
            'excluded': len(manifest.get('excluded', [])), 'source': manifest.get('source', {})}
    print(json.dumps(body, ensure_ascii=False, indent=2))
    return 0 if not errors else 1


def cmd_render(args):
    cfg = load_config()
    manifest = load_manifest()
    case = json.loads(Path(args.case).read_text(encoding='utf-8-sig'))
    norm = normalize(case, args.year)
    group = args.group
    if group == '程序性文书':
        _require(norm['case_type'] == 'civil', '程序性文书模板仅适用于民商事案件；刑事案件请使用 刑事 组模板')
    else:
        _require(norm['group'] == group, '案件按字段识别为 %s，与 --group %s 不一致；请检查 案件类型/主体类型/委托方' % (norm['group'], group))
    if group == '程序性文书' and not args.docs and not args.category:
        raise ValueError('程序性文书模板跨一审/二审/执行及不同诉讼立场，禁止未选择就整组生成；请先用 list 查看适用范围，再用 --docs 或 --category 明确选择（如属强制执行/执行异议等已有官方要素式模板的事项，请改走 S0–S6 官方模板）')
    templates = _templates_for(group, args.category, args.docs, manifest)
    _require(bool(templates), '没有选中任何模板')
    if group == '程序性文书':
        role_raw = ''
        for key in ('client_role', '委托方诉讼地位', '诉讼地位'):
            if str(case.get(key) or '').strip():
                role_raw = str(case.get(key)).strip()
                break
        _require(bool(role_raw), '程序性文书必须填写 client_role（委托方诉讼地位），如 原告/被告/第三人/上诉人/被上诉人/申请人/被申请人/申请执行人/被执行人/其他')
        role = CLIENT_ROLE_ALIASES.get(role_raw, role_raw)
        _require(role in ALL_CLIENT_ROLES, 'client_role 非法：%s；可选：%s' % (role_raw, '/'.join(ALL_CLIENT_ROLES)))
        pstage_raw = ''
        for key in ('procedure_stage', '程序阶段'):
            if str(case.get(key) or '').strip():
                pstage_raw = str(case.get(key)).strip()
                break
        if not pstage_raw:
            pstage_raw = norm['input']['stage']
        _require(bool(pstage_raw), '程序性文书必须填写 procedure_stage（程序阶段），如 一审/二审/执行')
        stage_tokens = [x.strip() for x in re.split(r'[、，,；;/]+', pstage_raw.replace('阶段', '')) if x.strip()]
        _require(bool(stage_tokens), 'procedure_stage 无法解析：%s' % pstage_raw)
        for t in templates:
            rv = t.get('review') or {}
            allowed_roles = rv.get('client_roles') or []
            if allowed_roles and role not in allowed_roles:
                raise ValueError('模板《%s》要求委托方诉讼地位为 %s，当前 client_role=%s 不匹配；请改选适用文书' % (t['name'], '/'.join(allowed_roles), role))
            allowed_stages = rv.get('allowed_stages') or []
            if allowed_stages and '各阶段' not in allowed_stages and not any(tok in allowed_stages for tok in stage_tokens):
                raise ValueError('模板《%s》适用于程序阶段 %s，当前 procedure_stage=%s 不匹配；请改选适用文书' % (t['name'], '/'.join(allowed_stages), pstage_raw))
            stage_roles = rv.get('stage_roles') or {}
            if stage_roles:
                matched_stages = [tok for tok in stage_tokens if tok in stage_roles]
                _require(bool(matched_stages),
                         '模板《%s》适用于程序阶段 %s，当前 procedure_stage=%s 不匹配；请改选适用文书'
                         % (t['name'], '/'.join(allowed_stages) or '/'.join(stage_roles), pstage_raw))
                for tok in matched_stages:
                    stage_allowed = stage_roles.get(tok) or []
                    if role not in stage_allowed:
                        raise ValueError('模板《%s》在%s阶段要求委托方诉讼地位为 %s，当前 client_role=%s 不匹配；请改选适用文书'
                                         % (t['name'], tok, '/'.join(stage_allowed), role))
    out_dir = Path(args.out_dir).resolve()
    if _is_within(out_dir, TPL_ROOT):
        raise ValueError('输出目录不能位于模板目录内：%s' % out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    report_path = Path(args.report).resolve() if args.report else out_dir / 'retainer-generation-report.json'
    if _is_within(report_path, TPL_ROOT):
        raise ValueError('报告路径不能位于模板目录内：%s' % report_path)
    outputs = []
    warnings = []
    for t in templates:
        rv = t.get('review') or {}
        for w in rv.get('warnings', []):
            warnings.append({'template': t['name'], 'id': t['id'], 'warning': w})
        src = TPL_ROOT / t['file']
        _require(src.exists(), '模板文件不存在：%s' % src)
        data = src.read_bytes()
        _require(hashlib.sha256(data).hexdigest() == t['sha256'], '模板 sha256 与清单不一致：%s' % t['file'])
        do_fee = (t['tag'] == 'contract' and norm['case_type'] == 'civil')
        rep = {'{{%s}}' % k: str(v) for k, v in norm['replacements'].items()}
        out_bytes = _transform_docx(data, rep, do_fee=do_fee, fee_type=norm['fee_type'],
                                    clauses=cfg['feeClauses'][norm['fee_type']] if do_fee else None,
                                    party_groups=norm.get('party_groups'))
        text, residual = inspect_docx(out_bytes)
        _require(not residual and '{{' not in text, '生成后存在残留占位符：%s' % t['name'])
        for field in t['placeholders']:
            key = _bare_placeholder(field)
            _require(key in norm['replacements'], '未知占位符：%s' % field)
            value = norm['replacements'][key]
            if value:
                if key in ('PLAINTIFF', 'DEFENDANT'):
                    for party in norm['party_groups'].get(key, []):
                        _require(str(party['name']) in text,
                                 '文书中未找到当事人 %s（%s）：%s' % (key, field, t['name']))
                else:
                    _require(str(value) in text, '文书中未找到字段 %s：%s' % (field, t['name']))
        _require(_sha(src) == t['sha256'], '原模板被修改：%s' % t['file'])
        dest = out_dir / Path(t['file']).name
        if dest.exists() and not args.force:
            raise ValueError('输出文件已存在（加 --force 覆盖）：%s' % dest)
        _require(dest.resolve() != src.resolve(), '拒绝覆盖原模板：%s' % dest)
        dest.write_bytes(out_bytes)
        outputs.append({'name': dest.name, 'template': t['file'], 'template_sha256': t['sha256'],
                        'output_sha256': hashlib.sha256(out_bytes).hexdigest(),
                        'fields': t['placeholders'], 'review': rv,
                        'checks': {'placeholders_resolved': True, 'template_unchanged': True}})
    report = {'schema_version': '1.0', 'status': 'pass', 'generated_at': dt.datetime.now().astimezone().isoformat(timespec='seconds'),
              'source': manifest.get('source', {}), 'group': group, 'case_type': norm['case_type'],
              'party_type': norm['party_type'], 'fee_type': norm['fee_type'], 'year': args.year or dt.date.today().year,
              'party_counts': {'plaintiffs': len(norm['party_groups'].get('PLAINTIFF', [])),
                               'defendants': len(norm['party_groups'].get('DEFENDANT', []))},
              'outputs': outputs, 'warnings': warnings,
              'reviewed_at': manifest.get('reviewed_at')}
    report_path.parent.mkdir(parents=True, exist_ok=True)
    report_path.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'status': 'pass', 'output_dir': str(out_dir), 'files': [o['name'] for o in outputs],
                      'warning_count': len(warnings), 'report': str(report_path)}, ensure_ascii=False, indent=2))
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description='Retainer-offline template renderer (13 委托材料 + 22 程序性文书 = 35)')
    sub = ap.add_subparsers(dest='cmd', required=True)
    p = sub.add_parser('list'); p.add_argument('--group', default=''); p.add_argument('--json', action='store_true')
    p = sub.add_parser('verify')
    p = sub.add_parser('render')
    p.add_argument('--case', required=True, help='案件字段 JSON（键可用 config 字段名或中文字段名）')
    p.add_argument('--group', required=True, choices=['个人委托', '公司委托', '刑事', '程序性文书'])
    p.add_argument('--out-dir', required=True)
    p.add_argument('--docs', default='', help='逗号分隔的文书名（stem 或文件名）；省略则渲染该组全部')
    p.add_argument('--category', default='', help='程序性文书可选 A/B/C/D')
    p.add_argument('--year', type=int, default=None)
    p.add_argument('--report', default=None)
    p.add_argument('--force', action='store_true')
    args = ap.parse_args(argv)
    try:
        if args.cmd == 'list':
            return cmd_list(args)
        if args.cmd == 'verify':
            return cmd_verify(args)
        return cmd_render(args)
    except ValueError as exc:
        print('ERROR: ' + str(exc), file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main())
