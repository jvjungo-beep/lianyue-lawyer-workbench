#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Tests for the reviewed retainer-offline template subset (35 templates).

Covers: manifest integrity/placeholder whitelist/exclusion record; 个人委托
(fixed fee), 公司委托 (semi-risk + legal representative), 刑事 (fixed fee),
程序性文书 selection gating (22 templates), category filtering, excluded docs,
D1 revised placeholder direction, pure-risk fee, invalid inputs, risk-fee
prohibited causes and template immutability."""
import hashlib
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

PROJECT = Path(__file__).resolve().parent.parent
SKILL = PROJECT / 'skill' / 'element-complaint-pipeline'
S = SKILL / 'scripts'
TPL = SKILL / 'retainer-templates'
MANIFEST = SKILL / 'references' / 'retainer-templates.json'
W = PROJECT / 'tests' / '_work' / 'retainer'
ENV = dict(os.environ, PYTHONUTF8='1', PYTHONIOENCODING='utf-8', PYTHONDONTWRITEBYTECODE='1')


def run(args, expect=0):
    r = subprocess.run([sys.executable] + [str(a) for a in args], capture_output=True,
                       text=True, encoding='utf-8', errors='replace', env=ENV)
    if expect is not None and r.returncode != expect:
        print('UNEXPECTED EXIT', r.returncode, 'expected', expect)
        print(' '.join(str(a) for a in args))
        print(r.stdout[-3000:]); print(r.stderr[-3000:])
        raise SystemExit(1)
    return r


def doc_text(path):
    from docx import Document
    d = Document(str(path))
    parts = [p.text for p in d.paragraphs]
    for t in d.tables:
        for row in t.rows:
            for c in row.cells:
                parts.append(c.text)
    return '\n'.join(parts)


def sha(p):
    return hashlib.sha256(Path(p).read_bytes()).hexdigest()


def snapshot_hashes():
    return {str(p.relative_to(TPL)): sha(p) for p in TPL.rglob('*.docx')}


def write_case(d, name, obj):
    d.mkdir(parents=True, exist_ok=True)
    p = d / (name + '.json')
    p.write_text(json.dumps(obj, ensure_ascii=False, indent=2), encoding='utf-8')
    return p


def main():
    if W.exists():
        shutil.rmtree(W)
    W.mkdir(parents=True)
    before = snapshot_hashes()
    if len(before) != 35:
        raise AssertionError(f'expected 35 reviewed retainer templates, got {len(before)}')
    manifest = json.loads(MANIFEST.read_text(encoding='utf-8-sig'))
    if len(manifest.get('templates', [])) != 35 or len(manifest.get('excluded', [])) != 3:
        raise AssertionError('manifest counts wrong')
    if len([t for t in manifest['templates'] if t['group'] == '程序性文书']) != 22:
        raise AssertionError('expected 22 procedural templates')
    ex_names = {e['name'] for e in manifest['excluded']}
    if not {'A3 律师调查令使用承诺书', 'C4 强制执行申请书', 'C6 执行行为异议申请书'}.issubset(ex_names):
        raise AssertionError('unexpected excluded list: ' + str(ex_names))
    if not all((t.get('review') or {}).get('scope') is not None for t in manifest['templates']):
        raise AssertionError('template review metadata missing')
    revised_ids = {t['id'] for t in manifest['templates'] if (t.get('review') or {}).get('status') == 'revised'}
    if not {'ret-001', 'ret-005', 'ret-006', 'ret-009', 'ret-010', 'ret-013', 'proc-024'}.issubset(revised_ids):
        raise AssertionError('expected revised review statuses, got ' + str(sorted(revised_ids)))
    # manifest integrity + placeholder whitelist
    r = run([S / 'retainer_render.py', 'verify'])
    v = json.loads(r.stdout)
    if not v['ok'] or v['templates'] != 35 or v.get('excluded') != 3:
        raise AssertionError('verify failed: ' + r.stdout[:1000])
    by_id = {t['id']: t for t in manifest['templates']}
    c1_rev = by_id['proc-017']['review']
    if ('上诉人' not in c1_rev.get('client_roles', []) or
            c1_rev.get('stage_roles') != {'一审': ['原告'], '二审': ['上诉人', '被上诉人']}):
        raise AssertionError('C1 role/stage matrix not updated')
    if by_id['proc-002']['review'].get('stage_roles') != {
            '一审': ['原告'], '二审': ['上诉人', '被上诉人'], '执行': ['申请执行人']}:
        raise AssertionError('A2 stage_roles missing or wrong')
    print('OK verify: 35 adopted templates, 3 excluded, hashes + placeholder whitelist')

    # 1. 个人委托 + 固定收费
    d = W / 'personal'
    case = write_case(d, 'case', {'案件类型': '民商事', '主体类型': '个人', '委托方': '刘存雄',
                                  '对方/当事人': '王虹、兰曙光', '案由/罪名': '股权转让纠纷', '律师费': '50000元',
                                  '收费方式': '固定', '代理阶段': '一审', '管辖法院': '深圳市龙华区人民法院'})
    out = d / 'out'
    run([S / 'retainer_render.py', 'render', '--case', case, '--group', '个人委托', '--out-dir', out, '--year', '2026'])
    files = sorted(p.name for p in out.glob('*.docx'))
    if len(files) != 4:
        raise AssertionError('personal: expected 4 files, got ' + str(files))
    contract = doc_text(out / '1 民事委托代理合同.docx')
    for need in ('固定收费模式', '伍万元整', '刘存雄', '股权转让纠纷', '一审'):
        if need not in contract:
            raise AssertionError('personal contract missing ' + need)
    letter = doc_text(out / '3 所函.docx')
    for need in ('深圳市龙华区人民法院', '刘存雄', '一审阶段'):
        if need not in letter:
            raise AssertionError('personal letter missing ' + need)
    report = json.loads((out / 'retainer-generation-report.json').read_text(encoding='utf-8'))
    if report['status'] != 'pass' or len(report['outputs']) != 4:
        raise AssertionError('personal report bad')
    if '刘存雄' in json.dumps(report, ensure_ascii=False):
        raise AssertionError('report should not contain raw party names')
    if not report.get('warnings') or not all(o.get('review', {}).get('scope') for o in report['outputs']):
        raise AssertionError('report should carry review scope + warnings')
    print('OK 个人委托 fixed fee: 4 docs, fee clause injected, review warnings present, report PII-free')

    # 2. 公司委托 + 半风险 + 法定代表人
    d = W / 'company'
    case = write_case(d, 'case', {'case_type': '民商事', 'party_type': '公司', 'plaintiff': '中科迈航信息技术有限公司',
                                  'defendant': '广东营能建筑工程有限公司', 'cause': '建设工程分包合同纠纷',
                                  'fee_desc': '前期2万+12.5%', 'fee_type': '半风险', 'stage': '一审、二审',
                                  'court': '深圳市坪山区人民法院', 'legal_rep': '朱新为', 'legal_rep_position': '董事长'})
    out = d / 'out'
    run([S / 'retainer_render.py', 'render', '--case', case, '--group', '公司委托', '--out-dir', out, '--year', '2026'])
    if len(list(out.glob('*.docx'))) != 5:
        raise AssertionError('company: expected 5 files')
    contract = doc_text(out / '1 民事委托代理合同.docx')
    for need in ('半风险代理收费模式', '贰万元整', '百分之十二点五（12.5%）', '中科迈航信息技术有限公司'):
        if need not in contract:
            raise AssertionError('company contract missing ' + need)
    cert = doc_text(out / '3 法定代表人身份证明.docx')
    for need in ('朱新为', '董事长', '中科迈航信息技术有限公司'):
        if need not in cert:
            raise AssertionError('legalrep certificate missing ' + need)
    print('OK 公司委托 semi-risk: 5 docs, fee clause + legal rep')

    # 3. 全风险（company group with pure_risk）
    d = W / 'pure_risk'
    case = write_case(d, 'case', {'案件类型': '民商事', '主体类型': '公司', '委托方': '某公司', '对方/当事人': '某公司2',
                                  '案由/罪名': '买卖合同纠纷', '律师费': '回款额的15%', '收费方式': '全风险',
                                  '代理阶段': '一审', '管辖法院': '某人民法院'})
    out = d / 'out'
    run([S / 'retainer_render.py', 'render', '--case', case, '--group', '公司委托', '--out-dir', out,
         '--docs', '1 民事委托代理合同', '--year', '2026'])
    contract = doc_text(out / '1 民事委托代理合同.docx')
    for need in ('全风险代理收费模式', '百分之十五（15%）', '回款金额'):
        if need not in contract:
            raise AssertionError('pure-risk contract missing ' + need)
    print('OK 全风险 fee: 15% risk rate, only contract rendered via --docs')

    # 4. 刑事 + 固定收费
    d = W / 'criminal'
    case = write_case(d, 'case', {'案件类型': '刑事', '委托方': '张三', '对方/当事人': '', '案由/罪名': '涉嫌诈骗罪',
                                  '律师费': '50000元', '收费方式': '固定', '代理阶段': '侦查、审查起诉',
                                  '监管场所': '深圳市第一看守所'})
    out = d / 'out'
    run([S / 'retainer_render.py', 'render', '--case', case, '--group', '刑事', '--out-dir', out, '--year', '2026'])
    files = sorted(p.name for p in out.glob('*.docx'))
    if len(files) != 4:
        raise AssertionError('criminal: expected 4 files, got ' + str(files))
    meet = doc_text(out / '会见信.docx')
    for need in ('深圳市第一看守所', '张三', '诈骗罪'):
        if need not in meet:
            raise AssertionError('meeting letter missing ' + need)
    contract = doc_text(out / '1、刑事辩护委托合同.docx')
    if '伍万元整' not in contract:
        raise AssertionError('criminal contract missing fee')
    print('OK 刑事: 4 docs, detention/scene fields + fixed fee')

    # 5. 程序性文书：声明式选择 + client_role/procedure_stage 硬校验
    d = W / 'procedural'
    case = write_case(d, 'case', {'案件类型': '民商事', '主体类型': '个人', '委托方': '刘存雄',
                                  '对方/当事人': '王虹、兰曙光', '案由/罪名': '股权转让纠纷', '律师费': '50000元',
                                  '收费方式': '固定', '代理阶段': '一审', '管辖法院': '深圳市龙华区人民法院',
                                  'client_role': '原告', 'procedure_stage': '一审'})
    r = run([S / 'retainer_render.py', 'render', '--case', case, '--group', '程序性文书', '--out-dir', d / 'no_sel',
             '--year', '2026'], expect=None)
    if r.returncode == 0:
        raise AssertionError('procedural whole-group render should be refused')
    out = d / 'out_a'
    run([S / 'retainer_render.py', 'render', '--case', case, '--group', '程序性文书', '--category', 'A',
         '--out-dir', out, '--year', '2026'])
    if len(list(out.glob('*.docx'))) != 8:
        raise AssertionError('procedural category A should have 8 files')
    a1 = doc_text(out / 'A1 财产保全申请书.docx')
    for need in ('刘存雄', '王虹', '兰曙光', '股权转让纠纷', '深圳市龙华区人民法院', '2026'):
        if need not in a1:
            raise AssertionError('A1 missing ' + need)
    if '被申请人：王虹' not in a1 or '被申请人：兰曙光' not in a1:
        raise AssertionError('A1 multiple defendants not expanded into separate header lines')
    if '被申请人：王虹、兰曙光' in a1:
        raise AssertionError('A1 still renders multiple defendants on one header line')
    if '申请保全的财产系争议标的的，担保数额不超过争议标的价值的百分之三十' not in a1:
        raise AssertionError('A1 guarantee cap clause missing')
    a9 = doc_text(out / 'A9 证人出庭作证申请书.docx')
    if '第七十一条' not in a9 or '第六十八条' in a9:
        raise AssertionError('A9 witness guarantee article not corrected')

    # 多当事人：plaintiffs/defendants 数组（含 details/address/phone）展开为多行首部，报告只含数量
    d_multi = W / 'multi_party'
    case_multi = write_case(d_multi, 'case', {
        '案件类型': '民商事', '主体类型': '个人', '委托方': '张三', '对方/当事人': '某有限公司',
        '案由/罪名': '买卖合同纠纷', '律师费': '20000元', '收费方式': '固定', '代理阶段': '一审',
        '管辖法院': '某区人民法院', 'client_role': '原告', 'procedure_stage': '一审',
        'plaintiffs': [
            {'name': '张三', 'details': '男，1980年3月5日出生', 'address': '某省某市某区某路1号', 'phone': '13800000000'},
            {'name': '李四', 'details': '女', 'address': '某省某市某区某路2号', 'phone': '13800000002'}],
        'defendants': [{'name': '某有限公司', 'details': '法定代表人：王五',
                        'address': '某市某区某大厦10层', 'phone': '13900000000'}, '赵六']})
    out_multi = d_multi / 'out'
    run([S / 'retainer_render.py', 'render', '--case', case_multi, '--group', '程序性文书',
         '--docs', 'A1 财产保全申请书', '--out-dir', out_multi, '--year', '2026'])
    multi = doc_text(out_multi / 'A1 财产保全申请书.docx')
    for need in ('申请人：张三，男，1980年3月5日出生，住某省某市某区某路1号，联系电话13800000000。',
                 '申请人：李四，女，住某省某市某区某路2号，联系电话13800000002。',
                 '被申请人：某有限公司，法定代表人：王五，住某市某区某大厦10层，联系电话13900000000。',
                 '被申请人：赵六，________，住________，联系电话________。'):
        if need not in multi:
            raise AssertionError('multi-party header missing: ' + need)
    multi_report = json.loads((out_multi / 'retainer-generation-report.json').read_text(encoding='utf-8'))
    if multi_report.get('party_counts') != {'plaintiffs': 2, 'defendants': 2}:
        raise AssertionError('multi-party report counts wrong: ' + str(multi_report.get('party_counts')))
    if '张三' in json.dumps(multi_report, ensure_ascii=False):
        raise AssertionError('multi-party report should not contain raw party names')
    if '{{' in a1:
        raise AssertionError('A1 residual placeholder')
    # 没有 client_role 时必须拒绝
    case_no_role = write_case(d, 'no_role', {'案件类型': '民商事', '主体类型': '个人', '委托方': '刘存雄',
                                              '对方/当事人': '王虹、兰曙光', '案由/罪名': '股权转让纠纷',
                                              '律师费': '50000元', '收费方式': '固定', '代理阶段': '一审',
                                              '管辖法院': '深圳市龙华区人民法院', 'procedure_stage': '一审'})
    r = run([S / 'retainer_render.py', 'render', '--case', case_no_role, '--group', '程序性文书', '--category', 'A',
             '--out-dir', d / 'no_role_out', '--year', '2026'], expect=None)
    if r.returncode == 0:
        raise AssertionError('missing client_role accepted for procedural')
    # C 类混有一审保全（原告）与执行（申请执行人），用原告/一审应被硬校验拒绝
    r = run([S / 'retainer_render.py', 'render', '--case', case, '--group', '程序性文书', '--category', 'C',
             '--out-dir', d / 'out_c_bad', '--year', '2026'], expect=None)
    if r.returncode == 0:
        raise AssertionError('mixed-role category C accepted for plaintiff/一审')
    # 二审/上诉人：B7 可用
    d2 = W / 'procedural_b7'
    case2 = write_case(d2, 'case', {'案件类型': '民商事', '主体类型': '个人', '委托方': '王五', '对方/当事人': '赵六',
                                     '案由/罪名': '买卖合同纠纷', '律师费': '20000元', '收费方式': '固定',
                                     '代理阶段': '二审', '管辖法院': '某中级人民法院', 'client_role': '上诉人',
                                     'procedure_stage': '二审'})
    out2 = d2 / 'out'
    run([S / 'retainer_render.py', 'render', '--case', case2, '--group', '程序性文书',
         '--docs', 'B7 撤回上诉申请书', '--out-dir', out2, '--year', '2026'])
    b7 = doc_text(out2 / 'B7 撤回上诉申请书.docx')
    for need in ('王五', '赵六', '某中级人民法院'):
        if need not in b7:
            raise AssertionError('B7 missing ' + need)
    # 执行/申请执行人：C5 可用
    d3 = W / 'procedural_c5'
    case3 = write_case(d3, 'case', {'案件类型': '民商事', '主体类型': '个人', '委托方': '王五', '对方/当事人': '赵六',
                                     '案由/罪名': '买卖合同纠纷', '律师费': '20000元', '收费方式': '固定',
                                     '代理阶段': '执行', '管辖法院': '某区人民法院', 'client_role': '申请执行人',
                                     'procedure_stage': '执行'})
    out3 = d3 / 'out'
    run([S / 'retainer_render.py', 'render', '--case', case3, '--group', '程序性文书',
         '--docs', 'C5 追加被执行人申请书', '--out-dir', out3, '--year', '2026'])
    c5 = doc_text(out3 / 'C5 追加被执行人申请书.docx')
    if '王五' not in c5 or '赵六' not in c5:
        raise AssertionError('C5 parties missing')
    # 排除项 C4 不可选
    r = run([S / 'retainer_render.py', 'render', '--case', case, '--group', '程序性文书',
             '--docs', 'C4 强制执行申请书', '--out-dir', d / 'out_excluded', '--year', '2026'], expect=None)
    if r.returncode == 0:
        raise AssertionError('excluded C4 should not be selectable')
    rep = json.loads((out / 'retainer-generation-report.json').read_text(encoding='utf-8'))
    if not rep.get('warnings') or (rep.get('reviewed_at') is None):
        raise AssertionError('procedural report should include warnings/review metadata')
    # B3 citation revision and C1 renewal citation revision
    out_b3 = d / 'out_b3'
    run([S / 'retainer_render.py', 'render', '--case', case, '--group', '程序性文书',
         '--docs', 'B3 变更诉讼请求申请书', '--out-dir', out_b3, '--year', '2026'])
    b3 = doc_text(out_b3 / 'B3 变更诉讼请求申请书.docx')
    for need in ('第五十四条', '第五十五条第四项', '原告可以放弃或者变更诉讼请求'):
        if need not in b3:
            raise AssertionError('B3 citation revision missing ' + need)
    for bad in ('第一百四十三条', '第二百三十二条', '符合法律规定的期限要求'):
        if bad in b3:
            raise AssertionError('B3 still contains ' + bad)
    out_c1 = d / 'out_c1'
    run([S / 'retainer_render.py', 'render', '--case', case, '--group', '程序性文书',
         '--docs', 'C1 续行查封冻结申请书', '--out-dir', out_c1, '--year', '2026'])
    c1 = doc_text(out_c1 / 'C1 续行查封冻结申请书.docx')
    for need in ('第一百五十六条', '第四百八十五条', '第十八条', '届满七日前', '（2026）________号'):
        if need not in c1:
            raise AssertionError('C1 citation revision missing ' + need)
    for bad in ('轮候查封', '粤________民初'):
        if bad in c1:
            raise AssertionError('C1 still contains ' + bad)
    # 二审/上诉人 C1 allowed; C1 with 原告/二审 rejected by stage_roles
    case_c1_appeal = write_case(d, 'case_c1_appeal', {'案件类型': '民商事', '主体类型': '个人', '委托方': '王五',
                                                      '对方/当事人': '赵六', '案由/罪名': '买卖合同纠纷',
                                                      '律师费': '20000元', '收费方式': '固定', '代理阶段': '二审',
                                                      '管辖法院': '某中级人民法院', 'client_role': '上诉人',
                                                      'procedure_stage': '二审'})
    run([S / 'retainer_render.py', 'render', '--case', case_c1_appeal, '--group', '程序性文书',
         '--docs', 'C1 续行查封冻结申请书', '--out-dir', d / 'out_c1_appeal', '--year', '2026'])
    case_c1_bad = write_case(d, 'case_c1_bad', {'案件类型': '民商事', '主体类型': '个人', '委托方': '王五',
                                                '对方/当事人': '赵六', '案由/罪名': '买卖合同纠纷',
                                                '律师费': '20000元', '收费方式': '固定', '代理阶段': '二审',
                                                '管辖法院': '某中级人民法院', 'client_role': '原告',
                                                'procedure_stage': '二审'})
    r = run([S / 'retainer_render.py', 'render', '--case', case_c1_bad, '--group', '程序性文书',
             '--docs', 'C1 续行查封冻结申请书', '--out-dir', d / 'out_c1_bad', '--year', '2026'], expect=None)
    if r.returncode == 0:
        raise AssertionError('C1 accepted 原告/二审 mismatch')
    # A2 stage/role pair: 申请执行人 with 一审 rejected
    case_a2_bad = write_case(d, 'case_a2_bad', {'案件类型': '民商事', '主体类型': '个人', '委托方': '王五',
                                                '对方/当事人': '赵六', '案由/罪名': '买卖合同纠纷',
                                                '律师费': '20000元', '收费方式': '固定', '代理阶段': '一审',
                                                '管辖法院': '某区人民法院', 'client_role': '申请执行人',
                                                'procedure_stage': '一审'})
    r = run([S / 'retainer_render.py', 'render', '--case', case_a2_bad, '--group', '程序性文书',
             '--docs', 'A2 律师调查令申请书', '--out-dir', d / 'out_a2_bad', '--year', '2026'], expect=None)
    if r.returncode == 0:
        raise AssertionError('A2 accepted 申请执行人/一审 mismatch')
    print('OK 程序性文书: selection gating + role/stage hard validation; A=8; B7/C5; missing role & mixed C refused; C4 excluded')

    # 6. D1 revised placeholder direction: client=被告(异议人), opponent=原告
    d = W / 'd1'
    case = write_case(d, 'case', {'案件类型': '民商事', '主体类型': '个人', '委托方': '李四',
                                  '对方/当事人': '张三', '案由/罪名': '买卖合同纠纷', '律师费': '10000元',
                                  '收费方式': '固定', '代理阶段': '一审', '管辖法院': '某区人民法院',
                                  'client_role': '被告', 'procedure_stage': '一审'})
    out = d / 'out'
    run([S / 'retainer_render.py', 'render', '--case', case, '--group', '程序性文书',
         '--docs', 'D1 管辖异议申请书', '--out-dir', out, '--year', '2026'])
    text = doc_text(out / 'D1 管辖异议申请书.docx')
    if '异议人（被告）：李四' not in text or '原告：张三' not in text:
        raise AssertionError('D1 party direction wrong: ' + text[:300])
    # 原告立场不应套用 D1（被告方文书）
    case_wrong = write_case(d, 'wrong_role', {'案件类型': '民商事', '主体类型': '个人', '委托方': '李四',
                                              '对方/当事人': '张三', '案由/罪名': '买卖合同纠纷', '律师费': '10000元',
                                              '收费方式': '固定', '代理阶段': '一审', '管辖法院': '某区人民法院',
                                              'client_role': '原告', 'procedure_stage': '一审'})
    r = run([S / 'retainer_render.py', 'render', '--case', case_wrong, '--group', '程序性文书',
             '--docs', 'D1 管辖异议申请书', '--out-dir', d / 'out_wrong', '--year', '2026'], expect=None)
    if r.returncode == 0:
        raise AssertionError('D1 accepted for plaintiff client')
    print('OK D1 revised + role hard check: 异议人（被告）={客户}, 原告={对方}; plaintiff rejected')

    # 7. invalid inputs rejected
    d = W / 'invalid'
    out = d / 'out'
    bad_fee = write_case(d, 'bad_fee', {'案件类型': '民商事', '主体类型': '个人', '委托方': '张三', '对方/当事人': '李四',
                                        '案由/罪名': '借款合同纠纷', '律师费': '2万+3万元+5%', '收费方式': '半风险',
                                        '代理阶段': '一审', '管辖法院': '某人民法院'})
    r = run([S / 'retainer_render.py', 'render', '--case', bad_fee, '--group', '个人委托', '--out-dir', out], expect=None)
    if r.returncode == 0:
        raise AssertionError('bad fee accepted')
    crim = write_case(d, 'crim_semi', {'案件类型': '刑事', '委托方': '张三', '对方/当事人': '', '案由/罪名': '诈骗罪',
                                       '律师费': '50000元', '收费方式': '半风险', '代理阶段': '侦查', '监管场所': '某看守所'})
    r = run([S / 'retainer_render.py', 'render', '--case', crim, '--group', '刑事', '--out-dir', out], expect=None)
    if r.returncode == 0:
        raise AssertionError('criminal semi-risk accepted')
    ok_case = write_case(d, 'ok', {'案件类型': '民商事', '主体类型': '个人', '委托方': '张三', '对方/当事人': '李四',
                                   '案由/罪名': '借款合同纠纷', '律师费': '1万元', '收费方式': '固定',
                                   '代理阶段': '一审', '管辖法院': '某人民法院'})
    r = run([S / 'retainer_render.py', 'render', '--case', ok_case, '--group', '公司委托', '--out-dir', out], expect=None)
    if r.returncode == 0:
        raise AssertionError('group mismatch accepted')
    # risk fee prohibited cause (婚姻家庭) must be refused
    risk_case = write_case(d, 'risk_prohibited', {'案件类型': '民商事', '主体类型': '个人', '委托方': '张三', '对方/当事人': '李四',
                                                  '案由/罪名': '离婚纠纷', '律师费': '50000元+10%', '收费方式': '半风险',
                                                  '代理阶段': '一审', '管辖法院': '某人民法院'})
    r = run([S / 'retainer_render.py', 'render', '--case', risk_case, '--group', '个人委托', '--out-dir', out], expect=None)
    if r.returncode == 0:
        raise AssertionError('risk fee for divorce accepted')
    print('OK invalid inputs rejected (ambiguous fee, criminal semi-risk, group mismatch, risk-fee prohibited cause)')

    # 8. v1.9.0 content revisions from review
    personal_contract = doc_text(W / 'personal' / 'out' / '1 民事委托代理合同.docx')
    for need in ('七、特别约定：', '八、凡因本合同引起的', '十一、乙方承办律师已经向甲方详细解释', '不得违反律师执业利益冲突规范'):
        if need not in personal_contract:
            raise AssertionError('personal contract revision missing ' + need)
    for bad in ('八、特别约定：', '十二、乙方承办律师'):
        if bad in personal_contract:
            raise AssertionError('personal contract still has ' + bad)
    company_contract = doc_text(W / 'company' / 'out' / '1 民事委托代理合同.docx')
    for need in ('七、特别约定：', '九、本合同有效期限，自签订之日起至本案委托事项办理终结之日止。',
                 '十一、乙方承办律师已经向甲方详细解释文本内容', '不得违反律师执业利益冲突规范', '（以下无正文）'):
        if need not in company_contract:
            raise AssertionError('company contract revision missing ' + need)
    if company_contract.index('十一、乙方承办律师已经向甲方详细解释文本内容') > company_contract.index('（以下无正文）'):
        raise AssertionError('company risk clause not before (以下无正文)')
    company_auth = doc_text(W / 'company' / 'out' / '2 民事授权委托书.docx')
    if '代为提出、变更、撤回' not in company_auth or '代为与提出' in company_auth:
        raise AssertionError('company authorization typo not fixed')
    checklist = doc_text(W / 'company' / 'out' / '⭐️贵公司需提供的材料清单.docx')
    for need in ('收 件 人：居君', '航天大厦A座2106室', '186-6597-7240'):
        if need not in checklist:
            raise AssertionError('company checklist revision missing ' + need)
    for bad in ('周海沺', '诺德中心'):
        if bad in checklist:
            raise AssertionError('company checklist still has ' + bad)
    criminal_contract = doc_text(W / 'criminal' / 'out' / '1、刑事辩护委托合同.docx')
    for need in ('可申请深圳国际仲裁院裁决', '合同解除或者终止的，律师费按实际履行情况及相关法律规定结算'):
        if need not in criminal_contract:
            raise AssertionError('criminal contract revision missing ' + need)
    for bad in ('深圳仲裁委员会', '无论以何种方式终止'):
        if bad in criminal_contract:
            raise AssertionError('criminal contract still has ' + bad)
    meet2 = doc_text(W / 'criminal' / 'out' / '会见信.docx')
    if '第三十九条和《中华人民共和国律师法》第三十六条' not in meet2 or '第三十三条' in meet2 or '第三十四条' in meet2:
        raise AssertionError('meeting letter citation not revised')
    print('OK v1.9.0 content revisions verified: numbering/waiver/validity/risk notice/typo/checklist/arbitration/citations')

    # 9. --report inside the template directory must be refused (never overwrite templates)
    d = W / 'report_guard'
    guard_report = TPL / '__report_guard_should_not_exist__.json'
    if guard_report.exists():
        guard_report.unlink()
    r = run([S / 'retainer_render.py', 'render', '--case', ok_case, '--group', '个人委托',
             '--out-dir', d / 'out', '--report', guard_report, '--year', '2026'], expect=None)
    if r.returncode == 0:
        raise AssertionError('--report inside the template directory was accepted')
    if '报告路径不能位于模板目录内' not in (r.stdout + r.stderr):
        raise AssertionError('wrong report-guard error: ' + (r.stdout + r.stderr)[-800:])
    if guard_report.exists():
        raise AssertionError('report guard wrote inside template directory')
    print('OK report path inside template directory refused')

    # 10. source templates unchanged
    after = snapshot_hashes()
    if after != before:
        raise AssertionError('retainer templates were modified')
    print('OK template assets unchanged (35 docx sha256)')
    print('ALL RETAINER TESTS PASSED')
    return 0


if __name__ == '__main__':
    sys.exit(main())
