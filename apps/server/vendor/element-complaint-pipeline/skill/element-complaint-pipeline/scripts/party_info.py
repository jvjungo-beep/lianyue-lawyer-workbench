#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Prefill party / litigation-agent information blocks in official templates.

`party_info` is an optional handoff-pack field (validated and normalized by
this module).  Adapter fill-plan generation reads it and emits `replace_para`
actions for the adapter's `manual_blocks` cells, so names, genders, birth
dates, addresses, ID numbers, company details, agents and authorisation are
pre-filled while all official labels stay in place.

Agent / party handling:
  - `agents` key absent  -> the agent block is left untouched (manual fill).
  - `agents: []`         -> tick 无 in the agent block.
  - non-empty list       -> fill agents in order, cloning agent rows when needed.
  - same role+kind parties may repeat; extra parties are filled by cloning the
    corresponding party row(s) when that table has no element-fill targets.
"""
import argparse
import json
import re
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path.insert(0, str(HERE))

ROLES = ('原告', '被告', '第三人')
AGENT_ROLE = '委托诉讼代理人'
NATURAL_FIELDS = ('name', 'gender', 'birth_date', 'ethnicity', 'employer', 'position', 'phone',
                  'address', 'residence', 'id_type', 'id_number')
LEGAL_FIELDS = ('name', 'address', 'register_place', 'legal_rep', 'position', 'phone',
                'credit_code', 'org_type', 'ownership')
AGENT_FIELDS = ('name', 'unit', 'position', 'phone', 'authority')
ORG_TYPES = ('有限责任公司', '股份有限公司', '上市公司', '其他企业法人', '事业单位', '社会团体',
             '基金会', '社会服务机构', '机关法人', '农村集体经济组织法人',
             '城镇农村的合作经济组织法人', '基层群众性自治组织法人', '个人独资企业',
             '合伙企业', '不具有法人资格的专业服务机构')
OWNERSHIP_TOKENS = ('国有', '控股', '参股', '民营')


def _s(value):
    return '' if value is None else str(value).strip()


def normalize_birth_date(value):
    s = _s(value)
    if not s:
        return ''
    m = re.fullmatch(r'(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?', s)
    if m:
        return f'{int(m.group(1))}年{int(m.group(2))}月{int(m.group(3))}日'
    return s


def normalize_info(obj):
    """Validate and normalize party_info. Raises ValueError on bad input."""
    if not isinstance(obj, dict):
        raise ValueError('party_info 必须为对象')
    if 'parties' not in obj and 'agents' not in obj:
        raise ValueError('party_info 至少包含 parties 或 agents')
    out = {}
    parties = obj.get('parties') or []
    if not isinstance(parties, list):
        raise ValueError('parties 必须为数组')
    norm_parties = []
    for p in parties:
        if not isinstance(p, dict):
            raise ValueError('parties 的每一项必须为对象')
        role = _s(p.get('role'))
        if role not in ROLES:
            raise ValueError(f'当事人 role 非法：{role!r}（应为 原告/被告/第三人）')
        kind = _s(p.get('kind')).lower()
        if kind in ('自然人', 'natural'):
            kind = 'natural'
        elif kind in ('法人', '非法人', '法人、非法人组织', 'legal'):
            kind = 'legal'
        else:
            raise ValueError(f'当事人 kind 非法：{p.get("kind")!r}（应为 natural/legal）')
        q = {'role': role, 'kind': kind}
        fields = NATURAL_FIELDS if kind == 'natural' else LEGAL_FIELDS
        for k in fields:
            if k not in p or p.get(k) is None:
                continue
            v = p.get(k)
            if k == 'gender':
                v = _s(v)
                if v not in ('男', '女'):
                    raise ValueError(f'gender 必须为 男 或 女：{v!r}')
                q[k] = v
                continue
            if k == 'birth_date':
                v = normalize_birth_date(v)
                if v:
                    q[k] = v
                continue
            if k == 'org_type':
                if isinstance(v, list):
                    vals = [_s(x) for x in v if _s(x)]
                else:
                    vals = [_s(v)] if _s(v) else []
                for x in vals:
                    if x not in ORG_TYPES:
                        raise ValueError(f'未知单位类型：{x!r}；可选：{"/".join(ORG_TYPES)}')
                if vals:
                    q[k] = vals if isinstance(v, list) else vals[0]
                continue
            v = _s(v)
            if v:
                q[k] = v
        norm_parties.append(q)
    out['parties'] = norm_parties
    if 'agents' in obj:
        agents = obj.get('agents') or []
        if not isinstance(agents, list):
            raise ValueError('agents 必须为数组')
        norm_agents = []
        for a in agents:
            if not isinstance(a, dict):
                raise ValueError('agents 的每一项必须为对象')
            q = {}
            for k in AGENT_FIELDS:
                v = _s(a.get(k))
                if not v:
                    continue
                if k == 'authority' and v not in ('一般授权', '特别授权'):
                    raise ValueError('authority 必须为 一般授权 或 特别授权')
                q[k] = v
            if q:
                norm_agents.append(q)
        out['agents'] = norm_agents
    return out


def role_kind(left_text):
    """Return (role, kind) for a party/agent block label; (None, None) if unknown."""
    t = re.sub(r'\s+', '', left_text or '')
    if len(t) > 60:  # instruction/body cells that merely mention a party role
        return (None, None)
    if AGENT_ROLE in t:
        return (AGENT_ROLE, 'agent')
    role = next((r for r in ROLES if r in t), None)
    if not role:
        return (None, None)
    if '自然人' in t:
        return (role, 'natural')
    if '法人' in t or '非法人' in t:
        return (role, 'legal')
    return (role, None)


def cells_by_key(template_map):
    out = {}
    for t in (template_map or {}).get('tables', []):
        for c in t.get('cells', []):
            out[(t.get('index'), c.get('row'), c.get('col'))] = c
    return out


def candidate_blocks(template_map):
    """Locate party/agent information cells by their left label cell.

    This covers both adapter manual_blocks and continuation cells (e.g. the
    legal-person type/ownership cell of template 04).  Returns a sorted list of
    (table, row, col, role, kind).
    """
    cells = cells_by_key(template_map)
    keys = ('姓名：', '名称：', '有□', '出生日期：', '统一社会信用代码：', '代理权限：', '类型：',
            '所有制性质：', '住所地')
    out = []
    for (t, r, c), cell in cells.items():
        if c == 0 or cell.get('ghost'):
            continue
        role, kind = role_kind(((cells.get((t, r, 0)) or {}).get('text')) or '')
        if not role:
            continue
        if role != AGENT_ROLE and kind not in ('natural', 'legal'):
            continue
        text = cell.get('text') or ''
        if not any(k in text for k in keys):
            continue
        out.append((t, r, c, role, kind))
    return sorted(out)


def doc_blocks(doc):
    """Locate party/agent info cells in an output docx Document.

    Scans the actual tables, so rows cloned for additional agents are found as
    well.  Returns a sorted list of (table, row, col, role, kind).
    """
    keys = ('姓名：', '名称：', '有□', '出生日期：', '统一社会信用代码：', '代理权限：', '类型：',
            '所有制性质：', '住所地')
    out = []
    for ti, table in enumerate(doc.tables):
        for ri, row in enumerate(table.rows):
            cells = row.cells
            if not cells:
                continue
            label = cells[0]
            role, kind = role_kind(label.text)
            if not role:
                continue
            if role != AGENT_ROLE and kind not in ('natural', 'legal'):
                continue
            shown = {id(label._tc)}
            for ci, cell in enumerate(cells):
                if ci == 0 or id(cell._tc) in shown:
                    continue
                shown.add(id(cell._tc))
                if any(k in cell.text for k in keys):
                    out.append((ti, ri, ci, role, kind))
    return sorted(out)

def _tick(line, label):
    return line.replace(label + '□', label + '☑')


def _line_natural(line, info):
    st = line.strip()
    if st.startswith('姓名：'):
        return '姓名：' + info['name'] if info.get('name') else line
    if '性别：' in line:
        g = info.get('gender')
        if g == '男':
            return _tick(line, '男')
        if g == '女':
            return _tick(line, '女')
        return line
    if '出生日期：' in line:
        bd, eth = info.get('birth_date'), info.get('ethnicity')
        if bd:
            if '民族：' in line:
                line = re.sub(r'出生日期：.*?民族：', '出生日期：' + bd + '                            民族：', line)
            else:
                line = re.sub(r'出生日期：.*$', '出生日期：' + bd, line)
        if eth:
            if '民族：' in line:
                line = re.sub(r'民族：.*$', '民族：' + eth, line)
            else:
                line = line.rstrip() + '    民族：' + eth
        return line
    if '工作单位：' in line:
        if any(info.get(k) for k in ('employer', 'position', 'phone')):
            return ('工作单位：' + info.get('employer', '') + '    职务：' + info.get('position', '') +
                    '    联系电话：' + info.get('phone', ''))
        return line
    if '住所地（户籍所在地）' in line:
        if info.get('address') or info.get('residence'):
            return ('住所地（户籍所在地）：' + info.get('address', '') + ' 经常居住地：' +
                    info.get('residence', ''))
        return line
    if '证件类型：' in line or '证件号码：' in line:
        if info.get('id_type') or info.get('id_number'):
            if st.startswith('证件号码'):
                return '证件号码：' + info.get('id_number', '') + ' 证件类型：' + info.get('id_type', '')
            return '证件类型：' + info.get('id_type', '') + ' 证件号码：' + info.get('id_number', '')
        return line
    return line


def _line_legal(line, info):
    st = line.strip()
    if st.startswith('名称：'):
        return '名称：' + info['name'] if info.get('name') else line
    if '住所地（主要办事机构所在地）' in line:
        if info.get('address'):
            return re.sub(r'住所地（主要办事机构所在地）：', '住所地（主要办事机构所在地）：' + info['address'], line, count=1)
        return line
    if re.search(r'注册地\s*/\s*登记地：', line):
        if info.get('register_place'):
            return re.sub(r'注册地\s*/\s*登记地：', '注册地 / 登记地：' + info['register_place'], line, count=1)
        return line
    if '法定代表人' in line and '负责人' in line:
        if any(info.get(k) for k in ('legal_rep', 'position', 'phone')):
            return ('法定代表人 / 负责人：' + info.get('legal_rep', '') + '    职务：' +
                    info.get('position', '') + '    联系电话：' + info.get('phone', ''))
        return line
    if '统一社会信用代码：' in line:
        if info.get('credit_code'):
            return re.sub(r'统一社会信用代码：', '统一社会信用代码：' + info['credit_code'], line, count=1)
        return line
    new = line
    ot = info.get('org_type')
    if ot:
        opts = ot if isinstance(ot, list) else [ot]
        for o in opts:
            if o + '□' in new:
                new = new.replace(o + '□', o + '☑')
    if '所有制性质：' in line and info.get('ownership'):
        for tok in OWNERSHIP_TOKENS:
            if tok in info['ownership']:
                new = new.replace(tok + '□', tok + '☑')
    return new


def _line_agent(line, state):
    exists, info = state['exists'], state['info']
    if '有□' in line:
        return line.replace('有□', '有☑') if exists else line
    if '姓名：' in line:
        return '姓名：' + info['name'] if (exists and info.get('name')) else line
    if '单位：' in line:
        if exists and any(info.get(k) for k in ('unit', 'position', 'phone')):
            return ('单位：' + info.get('unit', '') + '    职务：' + info.get('position', '') +
                    '    联系电话：' + info.get('phone', ''))
        return line
    if '代理权限：' in line:
        if exists:
            auth = info.get('authority')
            if auth == '一般授权':
                return line.replace('一般授权□', '一般授权☑')
            if auth == '特别授权':
                return line.replace('特别授权□', '特别授权☑')
            return line
        return line.replace('无□', '无☑')
    if '无□' in line:
        return line if exists else line.replace('无□', '无☑')
    return line


def _block_line_actions(lines, role, kind, target, t, r, c):
    acts = []
    for line in lines:
        old = line.strip()
        if not old:
            continue
        if role == AGENT_ROLE:
            new = _line_agent(line, target)
        elif kind == 'natural':
            new = _line_natural(line, target)
        else:
            new = _line_legal(line, target)
        new = new.rstrip()
        if new != line.rstrip():
            acts.append({'action': 'replace_para', 'table': t, 'row': r, 'col': c,
                         'find': old, 'value': new,
                         'manual_block': 'agent' if role == AGENT_ROLE else 'party',
                         'role': role, 'kind': kind})
    return acts


def build_actions(pack, adapter, template_map, start=0):
    """Return (actions, report) for the party/agent blocks described by party_info.

    Multiple agents (existing behaviour) and multiple parties sharing the same
    role+kind are expanded by cloning the corresponding rows.  Party row cloning
    is only allowed for tables that carry no element-fill targets, because those
    element coordinates are produced by the adapter before party actions are
    executed; cloning a row in such a table would shift them.  Unsupported extra
    parties are reported explicitly and only the first party is filled.
    """
    raw = pack.get('party_info')
    if not raw:
        return [], {'enabled': False}
    info = normalize_info(raw)
    cells = cells_by_key(template_map)
    party_groups = {}
    for p in info['parties']:
        party_groups.setdefault((p['role'], p['kind']), []).append(p)
    have_agents = 'agents' in info
    agents = info.get('agents', [])
    blocks = candidate_blocks(template_map)
    agent_blocks = [b for b in blocks if b[3] == AGENT_ROLE]
    party_blocks = [b for b in blocks if b[3] != AGENT_ROLE]
    blocks_by_key = {}
    for b in party_blocks:
        blocks_by_key.setdefault((b[3], b[4]), []).append(b)
    element_tables = set()
    for f in (adapter or {}).get('fields', []) or []:
        tr = f.get('template_ref') or {}
        if tr.get('table') is not None:
            element_tables.add(tr.get('table'))
    report = {'enabled': True, 'blocks': [], 'unmatched_parties': [], 'warnings': [],
              'clone_actions': 0, 'action_count': 0}
    clone_groups = []
    if have_agents and agents and agent_blocks:
        extra = max(0, len(agents) - len(agent_blocks))
        if extra:
            bt, br, bc, bk, _role = agent_blocks[-1]
            clone_groups.append({'table': bt, 'row': br, 'count': extra,
                                 'label': 'agent', 'role': AGENT_ROLE, 'kind': 'agent'})
    expandable = {}
    for key, plist in party_groups.items():
        base = blocks_by_key.get(key) or []
        if not base:
            expandable[key] = False
            continue
        if len(plist) <= 1:
            expandable[key] = True
            continue
        if any(b[0] in element_tables for b in base):
            expandable[key] = False
            for idx in range(1, len(plist)):
                report['unmatched_parties'].append({
                    'role': key[0], 'kind': key[1], 'party_index': idx,
                    'reason': '该当事人块所在表格含要素填写区，自动扩容会移动要素坐标；请手工复制块行/另附页'})
            report['warnings'].append(
                '当事人 %s/%s 的模板信息块位于含要素填写区的表格，第 2 个起未自动扩容，仅填充首个当事人；请手工处理其余当事人'
                % (key[0], key[1]))
            continue
        expandable[key] = True
        for (t, r, c, role, kind) in base:
            clone_groups.append({'table': t, 'row': r, 'count': len(plist) - 1,
                                 'label': 'party', 'role': role, 'kind': kind, 'key': key})
    groups_sorted = sorted(clone_groups,
                           key=lambda g: (g['table'], g['row'], 0 if g['label'] == 'agent' else 1))
    prior_counts = {}
    clone_actions = []
    for g in groups_sorted:
        t, r, c = g['table'], g['row'], g['count']
        shift_before = sum(cnt for (a, cnt) in prior_counts.get(t, []) if a < r)
        cur_r = r + shift_before
        for k in range(1, c + 1):
            cid = 'C%03d' % (len(clone_actions) + 1)
            clone_actions.append({'id': cid, 'action': 'clone_row', 'table': t,
                                  'source_row': cur_r, 'insert_after_row': cur_r + k - 1,
                                  'manual_block': g['label'], 'role': g['role'],
                                  'kind': g['kind']})
        prior_counts.setdefault(t, []).append((r, c))

    def row_after(t, orig_row):
        return orig_row + sum(cnt for (a, cnt) in prior_counts.get(t, []) if a < orig_row)

    def clone_row_after(t, orig_row, k):
        return row_after(t, orig_row) + k

    fill_actions = []

    def add_fill(acts, t, r, c, role, kind, cloned=False, party_index=None):
        if not acts:
            return
        for a in acts:
            a = dict(a)
            a['id'] = 'M%03d' % (start + len(fill_actions) + 1)
            if party_index is not None:
                a['party_index'] = party_index
            fill_actions.append(a)
        entry = {'table': t, 'row': r, 'col': c, 'role': role, 'kind': kind,
                 'actions': len(acts), 'cloned': cloned}
        if party_index is not None:
            entry['party_index'] = party_index
        report['blocks'].append(entry)

    matched = set()
    for key, plist in party_groups.items():
        base = blocks_by_key.get(key) or []
        if not base:
            for idx, p in enumerate(plist):
                report['unmatched_parties'].append({'role': key[0], 'kind': key[1],
                                                    'party_index': idx,
                                                    'reason': '当前模板无对应当事人信息块'})
            continue
        matched.add(key)
        limit = len(plist) if expandable.get(key) else 1
        for idx in range(limit):
            p = plist[idx]
            for (t, r, c, role, kind) in base:
                if idx == 0:
                    new_r = row_after(t, r)
                    cloned = False
                else:
                    new_r = clone_row_after(t, r, idx)
                    cloned = True
                cell = cells.get((t, r, c))
                if cell is None:
                    continue
                acts = _block_line_actions((cell.get('text') or '').split('\n'), role, kind, p,
                                           t, new_r, c)
                add_fill(acts, t, new_r, c, role, kind, cloned=cloned, party_index=idx)
    if have_agents:
        if not agent_blocks:
            report['warnings'].append('当前模板无委托诉讼代理人信息块，agents 未填充')
        elif not agents:
            for (t, r, c, role, kind) in agent_blocks:
                cell = cells.get((t, r, c))
                if cell is None:
                    continue
                new_r = row_after(t, r)
                acts = _block_line_actions((cell.get('text') or '').split('\n'), AGENT_ROLE, 'agent',
                                            {'exists': False, 'info': {}}, t, new_r, c)
                add_fill(acts, t, new_r, c, role, kind)
        else:
            base_targets = agent_blocks
            last_t, last_r, last_c, last_role, last_k = base_targets[-1]
            targets = []
            for i in range(max(len(base_targets), len(agents))):
                if i < len(base_targets):
                    t, r, c, role, kind = base_targets[i]
                    targets.append((t, row_after(t, r), c, role, kind, False, i))
                else:
                    k = i - len(base_targets) + 1
                    targets.append((last_t, clone_row_after(last_t, last_r, k), last_c,
                                    AGENT_ROLE, last_k, True, i))
            if len(targets) < len(agents):
                report['warnings'].append('代理人信息块数量不足且无法扩容，仅填充前 %d 个' % len(targets))
            if len(base_targets) > len(agents):
                report['warnings'].append('模板中代理人信息块数量多于 agents 数量，多余块保持空白，请手工填写')
            for i, (t, r, c, role, kind, cloned, agent_index) in enumerate(targets):
                if i >= len(agents):
                    break
                src_idx = i if i < len(base_targets) else len(base_targets) - 1
                bt, br, bc, bk, _role = base_targets[src_idx]
                src = cells.get((bt, br, bc))
                if src is None:
                    continue
                state = {'exists': True, 'info': agents[i]}
                acts = _block_line_actions((src.get('text') or '').split('\n'), AGENT_ROLE, 'agent',
                                           state, t, r, c)
                add_fill(acts, t, r, c, AGENT_ROLE, kind, cloned=cloned)
    report['clone_actions'] = len(clone_actions)
    actions = clone_actions + fill_actions
    report['action_count'] = len(actions)
    report['blocks'].sort(key=lambda b: (b['table'], b['row'], b['col']))
    return actions, report

def _load(path):
    return json.loads(Path(path).read_text(encoding='utf-8-sig'))


def main(argv=None):
    ap = argparse.ArgumentParser(description='Party/agent information prefiller for element templates')
    sub = ap.add_subparsers(dest='cmd', required=True)
    p = sub.add_parser('set', help='validate and store party_info into a handoff pack')
    p.add_argument('--pack', required=True)
    p.add_argument('--info', required=True)
    p.add_argument('--update-pack', action='store_true')
    p.add_argument('--out', default=None)
    p = sub.add_parser('plan', help='generate manual_block fill actions for a pack')
    p.add_argument('--pack', required=True)
    p.add_argument('--out', required=True)
    p = sub.add_parser('check', help='validate party_info stored in a pack')
    p.add_argument('--pack', required=True)
    args = ap.parse_args(argv)
    if args.cmd == 'set':
        pack_path = Path(args.pack)
        pack = _load(pack_path)
        try:
            info = normalize_info(_load(args.info))
        except ValueError as exc:
            raise SystemExit('party_info 校验失败：' + str(exc))
        report = {'ok': True, 'parties': len(info.get('parties', [])),
                  'agents': len(info.get('agents', [])) if 'agents' in info else None,
                  'has_agents_key': 'agents' in info}
        if args.update_pack:
            pack['party_info'] = info
            pack_path.write_text(json.dumps(pack, ensure_ascii=False, indent=2), encoding='utf-8')
            report['updated'] = str(pack_path)
        body = json.dumps(report, ensure_ascii=False, indent=2)
        if args.out:
            Path(args.out).write_text(body, encoding='utf-8')
        print(body)
        return 0
    if args.cmd == 'check':
        pack = _load(args.pack)
        try:
            info = normalize_info(pack.get('party_info') or {})
        except ValueError as exc:
            print(json.dumps({'ok': False, 'error': str(exc)}, ensure_ascii=False))
            return 1
        print(json.dumps({'ok': True, 'parties': len(info.get('parties', [])),
                          'agents': len(info.get('agents', [])) if 'agents' in info else None},
                         ensure_ascii=False))
        return 0
    import adapter as adapter_mod
    pack = _load(args.pack)
    num = (pack.get('template') or {}).get('num')
    if not num:
        raise SystemExit('pack.template.num 缺失，无法加载适配器')
    ad = adapter_mod.load_adapter(num)
    tmf = (pack.get('template') or {}).get('template_map_file')
    if not tmf or not Path(tmf).exists():
        raise SystemExit('pack.template.template_map_file 缺失或不存在')
    actions, report = build_actions(pack, ad, _load(tmf))
    body = {'actions': actions, 'report': report}
    Path(args.out).write_text(json.dumps(body, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0


if __name__ == '__main__':
    sys.exit(main())
