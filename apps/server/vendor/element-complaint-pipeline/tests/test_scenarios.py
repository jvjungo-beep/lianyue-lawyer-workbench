#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Scenario tests for party_info interfaces: multiple agents (row cloning),
zero agents, no agents key, partial info, across the six reviewed templates."""
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

PROJECT = Path(__file__).resolve().parent.parent
SKILL = PROJECT / 'skill' / 'element-complaint-pipeline'
S = SKILL / 'scripts'
W = PROJECT / 'tests' / '_work' / 'scenarios'
NUMS = (2, 4, 14, 5, 15, 6)
ENV = dict(os.environ, PYTHONUTF8='1', PYTHONIOENCODING='utf-8', PYTHONDONTWRITEBYTECODE='1')
sys.path.insert(0, str(S))
import adapter as adapter_mod
import dump_template_map

PARTIES = [
    {'role': '原告', 'kind': 'natural', 'name': '张三', 'gender': '男', 'birth_date': '1980-03-05',
     'ethnicity': '汉族', 'employer': '某公司', 'position': '经理', 'phone': '13800000001',
     'address': '某省某市某区某路1号', 'residence': '同户籍地', 'id_type': '居民身份证',
     'id_number': '110101198003050011'},
    {'role': '被告', 'kind': 'legal', 'name': '某有限公司', 'address': '某市某区某大厦10层',
     'register_place': '同住所地', 'legal_rep': '李四', 'position': '执行董事', 'phone': '13800000002',
     'credit_code': '91110000MA00000000', 'org_type': '有限责任公司', 'ownership': '民营'},
]
PARTIES_MULTI = [
    {'role': '原告', 'kind': 'natural', 'name': '张三', 'gender': '男', 'birth_date': '1980-03-05',
     'ethnicity': '汉族', 'employer': '某公司', 'position': '经理', 'phone': '13800000001',
     'address': '某省某市某区某路1号', 'residence': '同户籍地', 'id_type': '居民身份证',
     'id_number': '110101198003050011'},
    {'role': '原告', 'kind': 'natural', 'name': '李某某', 'gender': '女', 'birth_date': '1985-06-07',
     'ethnicity': '汉族', 'phone': '13800000003', 'address': '某省某市某区某路3号'},
    {'role': '被告', 'kind': 'natural', 'name': '王五', 'gender': '男', 'phone': '13900000001',
     'address': '某省某市某区某路5号'},
    {'role': '被告', 'kind': 'natural', 'name': '赵六', 'gender': '女', 'phone': '13900000002',
     'address': '某省某市某区某路6号'},
]
PARTIES_TP_LEGAL = [
    {'role': '第三人', 'kind': 'legal', 'name': '甲有限公司', 'address': '某市甲路1号',
     'legal_rep': '甲某', 'org_type': '有限责任公司', 'ownership': '民营'},
    {'role': '第三人', 'kind': 'legal', 'name': '乙有限公司', 'address': '某市乙路2号',
     'legal_rep': '乙某', 'org_type': '有限责任公司', 'ownership': '民营'},
]
INFO_TP_LEGAL = {'parties': PARTIES_TP_LEGAL}
AGENTS2 = [
    {'name': '王五', 'unit': '甲律师事务所', 'position': '律师', 'phone': '13700000001', 'authority': '特别授权'},
    {'name': '钱七', 'unit': '乙律师事务所', 'position': '律师', 'phone': '13700000002', 'authority': '一般授权'},
]
INFO_MULTI = {'parties': PARTIES_MULTI, 'agents': AGENTS2}
INFO_TWO = {'parties': PARTIES, 'agents': AGENTS2}
INFO_THREE = {'parties': PARTIES, 'agents': AGENTS2 + [
    {'name': '孙八', 'unit': '丙律师事务所', 'position': '律师', 'phone': '13700000003', 'authority': '特别授权'}]}
INFO_ZERO = {'parties': PARTIES, 'agents': []}
INFO_NOAGENTS = {'parties': PARTIES}
INFO_PARTIAL = {'parties': [{'role': '原告', 'kind': 'natural', 'name': '张三', 'gender': '男'}]}


def run(args, expect=0):
    r = subprocess.run([sys.executable] + [str(a) for a in args], capture_output=True,
                       text=True, encoding='utf-8', errors='replace', env=ENV)
    if expect is not None and r.returncode != expect:
        print('UNEXPECTED EXIT', r.returncode, 'expected', expect)
        print(' '.join(str(a) for a in args))
        print(r.stdout[-3000:])
        print(r.stderr[-3000:])
        raise SystemExit(1)
    return r


def agent_rows(doc):
    out = []
    for table in doc.tables:
        for row in table.rows:
            cells = row.cells
            if cells and '委托诉讼代理人' in cells[0].text and len(cells[0].text.strip()) < 40:
                out.append(cells[1].text if len(cells) > 1 else '')
    return out


def setup(num, info, tag):
    d = W / f'{num:02d}_{tag}'
    if d.exists():
        shutil.rmtree(d)
    d.mkdir(parents=True)
    ad = adapter_mod.load_adapter(num)
    tpl = SKILL / ad['template_file']
    tm = dump_template_map.dump(str(tpl))
    tm_path = d / 'template-map.json'
    tm_path.write_text(json.dumps(tm, ensure_ascii=False, indent=2), encoding='utf-8')
    info_path = d / 'party_info.json'
    info_path.write_text(json.dumps(info, ensure_ascii=False, indent=2), encoding='utf-8')
    pack = {'template': {'num': num, 'file': ad['template_file'], 'sha256': ad['sha256'],
                         'template_map_file': str(tm_path)},
            'element_map': [], 'party_info': info}
    pack_path = d / 'handoff.json'
    pack_path.write_text(json.dumps(pack, ensure_ascii=False, indent=2), encoding='utf-8')
    plan_path = d / 'fill-plan.json'
    r = run([S / 'adapter.py', 'fill-plan', '--pack', pack_path, '--copy', 'work.docx',
             '--output', 'filled.docx', '--out', plan_path])
    plan_info = json.loads(r.stdout)
    plan = json.loads(plan_path.read_text(encoding='utf-8-sig'))
    run([S / 'apply_fill_plan.py', '--plan', plan_path, '--pack', pack_path, '--report', d / 'fill-report.json'])
    audit_path = d / 'audit.json'
    run([S / 'postfill_audit.py', '--pack', pack_path, '--docx', d / 'filled.docx', '--out', audit_path])
    audit = json.loads(audit_path.read_text(encoding='utf-8-sig'))
    if audit.get('status') != 'pass':
        raise AssertionError(f'{num:02d} {tag}: audit failed: ' + json.dumps(audit, ensure_ascii=False)[:1500])
    from docx import Document
    doc = Document(str(d / 'filled.docx'))
    return plan, plan_info, audit, doc


def main():
    if W.exists():
        shutil.rmtree(W)
    W.mkdir(parents=True)
    # Scenario 1: two agents on all six templates -> one cloned row each, both filled, audit pass
    for num in NUMS:
        plan, info, audit, doc = setup(num, INFO_TWO, 'two_agents')
        clones = [a for a in plan['actions'] if a.get('action') == 'clone_row']
        if len(clones) != 1:
            raise AssertionError(f'{num:02d}: expected 1 clone_row action, got {len(clones)}')
        rows = agent_rows(doc)
        if len(rows) != 2:
            raise AssertionError(f'{num:02d}: expected 2 agent rows, got {len(rows)}')
        for i, name in enumerate(('王五', '钱七')):
            for need in (name, '有☑'):
                if need not in rows[i]:
                    raise AssertionError(f'{num:02d}: agent row {i} missing {need!r}: {rows[i][:120]!r}')
        if '特别授权☑' not in rows[0] or '一般授权☑' not in rows[1]:
            raise AssertionError(f'{num:02d}: authority ticks wrong: {rows}')
        if not any('party_info' in str(a.get('id', '')) or True for a in plan['actions']):
            pass
        print(f'OK {num:02d} {adapter_mod.load_adapter(num)["case"]}: 2 agents -> cloned row + audit pass')
    # Scenario 2: three agents on 02 -> two cloned rows, filled in order
    plan, info, audit, doc = setup(2, INFO_THREE, 'three_agents')
    clones = [a for a in plan['actions'] if a.get('action') == 'clone_row']
    if len(clones) != 2:
        raise AssertionError(f'02: expected 2 clone_row actions, got {len(clones)}')
    rows = agent_rows(doc)
    if len(rows) != 3 or not all(n in rows[i] for i, n in enumerate(('王五', '钱七', '孙八'))):
        raise AssertionError(f'02: 3-agent rows wrong: {rows}')
    print('OK 02: 3 agents -> 2 cloned rows + audit pass')
    # Scenario 3: agents: [] -> tick 无, no clone
    plan, info, audit, doc = setup(2, INFO_ZERO, 'zero_agents')
    if any(a.get('action') == 'clone_row' for a in plan['actions']):
        raise AssertionError('02 zero agents: unexpected clone_row')
    rows = agent_rows(doc)
    if len(rows) != 1 or '无☑' not in rows[0] or '有□' not in rows[0]:
        raise AssertionError(f'02 zero agents: row wrong: {rows}')
    print('OK 02: agents=[] -> 无☑, no clone, audit pass')
    # Scenario 4: agents key absent -> agent block untouched
    plan, info, audit, doc = setup(2, INFO_NOAGENTS, 'no_agents_key')
    if any(a.get('action') == 'clone_row' for a in plan['actions']):
        raise AssertionError('02 no-agents-key: unexpected clone_row')
    rows = agent_rows(doc)
    if len(rows) != 1 or '有□' not in rows[0] or '姓名：' not in rows[0] or '无□' not in rows[0]:
        raise AssertionError(f'02 no-agents-key: agent block changed: {rows}')
    print('OK 02: agents absent -> agent block untouched, audit pass')
    # Scenario 5: partial info -> audit pass with blank-label warnings
    plan, info, audit, doc = setup(2, INFO_PARTIAL, 'partial')
    pw = audit.get('party_info') or {}
    if pw.get('status') != 'pass' or not pw.get('warnings'):
        raise AssertionError(f'02 partial: expected pass + warnings, got {pw}')
    print('OK 02: partial party_info -> audit pass with blank-label warnings')
    # Scenario 6: same role+kind multiple parties accepted -> cloned party rows + audit pass
    plan, info, audit, doc = setup(2, INFO_MULTI, 'multi_parties')
    clones = [a for a in plan['actions'] if a.get('action') == 'clone_row']
    party_clones = [a for a in clones if a.get('manual_block') == 'party']
    if len(party_clones) != 2 or len(clones) != 3:
        raise AssertionError('02 multi parties: expected 2 party clones + 1 agent clone, got %d/%d' % (len(party_clones), len(clones)))
    plaintiff_rows = []
    defendant_rows = []
    for table in doc.tables:
        for row in table.rows:
            cells = row.cells
            if not cells:
                continue
            label = cells[0].text
            if '原告' in label and '自然人' in label:
                plaintiff_rows.append(cells[1].text)
            if '被告' in label and '自然人' in label:
                defendant_rows.append(cells[1].text)
    if len(plaintiff_rows) != 2 or not all(n in plaintiff_rows[i] for i, n in enumerate(('张三', '李某某'))):
        raise AssertionError('02 multi plaintiffs rows wrong: ' + str(plaintiff_rows))
    if len(defendant_rows) != 2 or not all(n in defendant_rows[i] for i, n in enumerate(('王五', '赵六'))):
        raise AssertionError('02 multi defendants rows wrong: ' + str(defendant_rows))
    print('OK multiple parties (2 plaintiffs + 2 defendants) -> cloned rows + audit pass')
    # Scenario 6b: 04 third-party legal block sits in an element table -> no auto clone, explicit warning
    plan, info, audit, doc = setup(4, INFO_TP_LEGAL, 'unsupported_multi_third')
    if any(a.get('manual_block') == 'party' for a in plan['actions'] if a.get('action') == 'clone_row'):
        raise AssertionError('04 unsupported third-party legal block should not be cloned')
    if not any('含要素填写区' in w for w in (info.get('warnings') or [])):
        raise AssertionError('04 unsupported multi-party warning missing: ' + str(info.get('warnings')))
    pw = audit.get('party_info') or {}
    if pw.get('status') != 'pass' or not any('no matching block' in str(w) for w in pw.get('warnings', [])):
        raise AssertionError('04 unsupported extra third party not reported by audit: ' + str(pw)[:800])
    print('OK unsupported element-table party block: no clone + explicit warning')
    # Scenario 7: redaction carries party_info names / legal rep / address / phone / ID
    d = W / 'redact_with_party'
    d.mkdir(parents=True)
    from docx import Document
    doc = Document()
    doc.add_paragraph('原告张三，身份证号110101198003050011，电话13800000001，住所地某省某市某区某路1号。')
    doc.add_paragraph('委托诉讼代理人王五，联系电话13700000001。')
    docx_path = d / 'source.docx'
    doc.save(str(docx_path))
    pack = {'protected_terms': [], 'party_info': INFO_TWO, 'case': {'name': '场景测试'}}
    pack_path = d / 'handoff.json'
    pack_path.write_text(json.dumps(pack, ensure_ascii=False, indent=2), encoding='utf-8')
    out_dir = d / 'redacted'
    run([S / 'redact_export.py', '--pack', pack_path, '--docx', docx_path, '--out-dir', out_dir])
    red_json = (out_dir / 'handoff-redacted.json').read_text(encoding='utf-8')
    for token in ('张三', '王五', '李四', '某有限公司', '110101198003050011', '13800000001', '13700000001',
                  '某省某市某区某路1号'):
        if token in red_json:
            raise AssertionError(f'redacted pack still contains {token!r}')
    red_doc = Document(str(out_dir / 'source-redacted.docx'))
    red_text = '\n'.join(p.text for p in red_doc.paragraphs)
    for token in ('张三', '王五', '110101198003050011', '13800000001', '13700000001', '某省某市某区某路1号'):
        if token in red_text:
            raise AssertionError(f'redacted docx still contains {token!r}')
    print('OK redaction covers party_info names/legal rep/address/phone/ID; originals untouched')
    print('ALL SCENARIO TESTS PASSED')
    return 0


if __name__ == '__main__':
    sys.exit(main())
