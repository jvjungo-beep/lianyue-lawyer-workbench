import json, subprocess, sys, shutil
from pathlib import Path
PROJECT = Path(__file__).resolve().parent.parent
ROOT = PROJECT / 'skill' / 'element-complaint-pipeline'
S = ROOT / 'scripts'
W = PROJECT / 'tests' / '_work' / 'baseline_e2e'
if W.exists(): shutil.rmtree(W)
W.mkdir(parents=True)
def run(*args):
    r = subprocess.run([sys.executable] + [str(a) for a in args], capture_output=True, text=True, encoding='utf-8')
    if r.returncode != 0:
        print('FAILED:', args[0] if args else ''); print(r.stdout[-3000:]); print(r.stderr[-3000:]); raise SystemExit(1)
    return r
run(S/'init_pack.py', '--case-dir', W, '--case-name', '参与分配冒烟测试', '--cause', '参与分配', '--role', '申请人', '--mode', 'element', '--force')
pipe = W/'工作底稿'/'要素式流水线'
pack_path = pipe/'handoff.json'
pack = json.loads(pack_path.read_text(encoding='utf-8-sig'))
pack['template']['labels_reviewed'] = True
ids = {'执行案号及被执行人': 'EM-004', '申请分配金额': 'EM-001', '申请分配理由': 'EM-002', '证据': 'EM-003'}
for c in pack['template']['declared_coverage']:
    for key, eid in ids.items():
        if key in c['item']:
            c['disposition'] = 'mapped'; c['element_id'] = eid; c['note'] = ''; break
    else:
        raise SystemExit('unmapped coverage item: ' + c['item'])
raw1 = '值得注意的是，申请分配金额为100,000元。'
clean1 = '申请分配金额为100,000元。'
raw2 = '值得注意的是，被执行人财产不足以清偿全部债权，申请人已取得生效法律文书。'
clean2 = '被执行人财产不足以清偿全部债权，申请人已取得生效法律文书。'
pack['protected_terms'] = ['（2024）粤0305执1234号', '李某', '100,000元', '证据1-1', '证据1-2']
pack['element_map'] = [
  {'id':'EM-001','section':'申请事项','item':'申请分配金额','template_ref':{'table':2,'row':1,'col':1},'content_type':'prose','status':'filled','raw_value':raw1,'value':raw1,'clean_id':None,'fill_action':'set_cell','notes':'','source_refs':['claims[0]']},
  {'id':'EM-002','section':'申请事项','item':'申请分配理由','template_ref':{'table':2,'row':2,'col':1},'content_type':'prose','status':'filled','raw_value':raw2,'value':raw2,'clean_id':None,'fill_action':'set_cell','notes':'','source_refs':['facts[0]']},
  {'id':'EM-003','section':'申请事项','item':'证据','template_ref':{'table':2,'row':3,'col':1},'content_type':'structured','status':'filled','value':'证据1-1、证据1-2','fill_action':'set_cell','notes':'','source_refs':['evidence']},
  {'id':'EM-004','section':'申请事项','item':'执行案号及被执行人（控制执行款的执行案件）','template_ref':{'table':1,'row':3,'col':1},'content_type':'structured','status':'filled','value':'执行案号：（2024）粤0305执1234号\n被执行人：李某','fill_action':'replace_para','notes':'','source_refs':['case']},
]
q = pack['quality_gate']
q['status'] = 'pass'
q['eight_consistency']['status'] = 'pass'
for it in q['eight_consistency']['items']:
    it['status'] = 'pass' if it['id'] in ('1','2','3','7','8') else 'na'
    it['note'] = 'smoke'
q['anti_self_admission'] = {'status':'pass','removed':[],'retained':[],'note':'smoke'}
q['citation_verification'] = {'status':'pass','citations':[{'id':'C1','text':'《中华人民共和国民法典》第六百七十五条','source':'smoke','verified':True,'verified_at':'2026-12-17T00:00:00+08:00'}],'pending':[]}
q['checked_by'] = 'smoke'; q['checked_at'] = '2026-12-17T00:00:00+08:00'
pack['delivery_level'] = 'internal'
pack['legal_terms'] = [
  {'term': '申请分配金额', 'source': 'KAI 要件/诉请', 'scope': [], 'min_count': None, 'note': ''},
  {'term': '被执行人', 'source': 'KAI 要件/诉请', 'scope': [], 'min_count': None, 'note': ''},
  {'term': '申请人', 'source': 'KAI 要件/诉请', 'scope': [], 'min_count': None, 'note': ''},
]
pack['evidence_ledger'] = {
  'evidence_catalog': [
    {'id': '证据1-1', 'name': '证据一', 'source_file': '', 'sha256': ''},
    {'id': '证据1-2', 'name': '证据二', 'source_file': '', 'sha256': ''},
  ],
  'amount_ledger': [
    {'id': 'AMT-1', 'label': '申请分配金额', 'value': '100000', 'unit': '元', 'kind': 'amount', 'source': '证据1-1'},
  ],
  'amount_total': None,
  'date_ledger': [],
  'chronology': [],
}
pack['status'] = 'precheck_passed'
pack_path.write_text(json.dumps(pack, ensure_ascii=False, indent=2), encoding='utf-8')
run(S/'evidence_gate.py', '--pack', pack_path, '--update-pack')
pack = json.loads(pack_path.read_text(encoding='utf-8-sig'))
run(S/'validate_pack.py', '--pack', pack_path, '--stage', 'precheck')
print('precheck OK')
draft = pipe/'draft.md'
draft.write_text(raw1 + '\n\n' + raw2, encoding='utf-8')
for rid, eid, raw, clean in [('CL-0001','EM-001',raw1,clean1),('CL-0002','EM-002',raw2,clean2)]:
    (pipe/(rid+'-orig.txt')).write_text(raw, encoding='utf-8')
    (pipe/(rid+'-clean.txt')).write_text(clean, encoding='utf-8')
    rec = pipe/(rid+'.json')
    run(S/'humanizer_diff.py', 'make', '--original-file', pipe/(rid+'-orig.txt'), '--cleaned-file', pipe/(rid+'-clean.txt'), '--target', f'element_map[{eid}].value', '--record-id', rid, '--patterns', '22', '--legal-terms', pack_path, '--out', rec)
    run(S/'semantic_review.py', 'confirm', '--record', rec, '--by', 'user')
    run(S/'humanizer_diff.py', 'confirm', '--record', rec, '--by', 'user')
    run(S/'write_back.py', '--pack', pack_path, '--record', rec, '--kai-draft', draft)
pack = json.loads(pack_path.read_text(encoding='utf-8-sig'))
pack['status'] = 'cleaned'; pack_path.write_text(json.dumps(pack, ensure_ascii=False, indent=2), encoding='utf-8')
run(S/'validate_pack.py', '--pack', pack_path, '--stage', 'clean')
print('clean OK')
plan = {
  'schema_version':'1.0.0',
  'template':{'file':pack['template']['file'],'sha256':pack['template']['sha256']},
  'copy':'work20.docx','output':'out20.docx','pretick_policy':'clear_all',
  'actions':[
    {'id':'P001','element_id':'EM-001','table':2,'row':1,'col':1,'action':'set_cell','expected_before':'','lines':[clean1]},
    {'id':'P002','element_id':'EM-002','table':2,'row':2,'col':1,'action':'set_cell','expected_before':'','lines':[clean2]},
    {'id':'P003','element_id':'EM-003','table':2,'row':3,'col':1,'action':'set_cell','expected_before':'','lines':['证据1-1、证据1-2']},
    {'id':'P004','element_id':'EM-004','table':1,'row':3,'col':1,'action':'replace_para','find':'执行案号：','value':'执行案号：（2024）粤0305执1234号'},
    {'id':'P005','element_id':'EM-004','table':1,'row':3,'col':1,'action':'replace_para','find':'被执行人：','value':'被执行人：李某'}
  ]
}
plan_path = pipe/'fill-plan.json'
plan_path.write_text(json.dumps(plan, ensure_ascii=False, indent=2), encoding='utf-8')
# Template 20 has no adapter: this fixture registers its hand-written plan explicitly.
# The adapter path (fill-plan --update-pack) is covered by tests/test_runner_contract.py.
pack['fill'] = {'plan_file': str(plan_path)}
pack_path.write_text(json.dumps(pack, ensure_ascii=False, indent=2), encoding='utf-8')
run(S/'validate_pack.py', '--pack', pack_path, '--stage', 'fill_pre')
print('fill_pre OK')
run(S/'apply_fill_plan.py', '--plan', plan_path, '--pack', pack_path, '--update-pack', '--report', pipe/'fill-report.json')
run(S/'validate_pack.py', '--pack', pack_path, '--stage', 'filled')
print('filled OK')
run(S/'postfill_audit.py', '--pack', pack_path, '--out', pipe/'audit-report.json')
audit = json.loads((pipe/'audit-report.json').read_text(encoding='utf-8-sig'))
pack = json.loads(pack_path.read_text(encoding='utf-8-sig'))
pack['fill']['audit'] = {'status': audit['status'], 'residual_ai_tells': audit.get('ai_tells',{}).get('findings',[])}
pack['delivery'] = {'ready': True, 'humanizer_gate': True, 'output_path': audit['output'], 'acknowledged_gaps': [], 'gaps_acknowledged': False, 'receipt_path': str(pipe/'gate-receipt.json'), 'delivered_at': '2026-12-17T00:00:00+08:00'}
pack['status'] = 'verified'
pack_path.write_text(json.dumps(pack, ensure_ascii=False, indent=2), encoding='utf-8')
r = run(S/'validate_pack.py', '--pack', pack_path, '--stage', 'final', '--out', pipe/'gate-receipt.json')
print('final OK')
print('AUDIT:', audit['status'], 'warnings', len(audit.get('warnings',[])))
print('OUTPUT:', pipe/'out20.docx')
print('KAI_DRAFT:', draft.read_text(encoding='utf-8'))
