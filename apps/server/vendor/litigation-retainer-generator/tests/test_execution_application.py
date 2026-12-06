import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from docx import Document
ROOT=Path(__file__).resolve().parents[1]
def sample():
 return {'case_number':'（2025）示民初1号','issuing_court':'示例人民法院','document_type':'民事判决书','cause':'民间借贷纠纷','applicants':[{'name':'测试甲','kind':'individual','gender':'男','birth_date':'1990-01-02','ethnicity':'汉族','address':'测试地址甲','id_number':'测试证件甲'}],'respondents':[{'name':'测试乙','kind':'individual','gender':'女','birth_date':'1991-02-03','address':'测试地址乙','id_number':'测试证件乙'}],'operative_text':'一、被告测试乙向原告测试甲偿还本金10000元及利息。二、支付担保费用100元。案件受理费50元由被告向本院缴纳，本院退还原告。','principal':'10000','awarded_costs':[{'label':'担保费用','amount':'100'}],'ordinary_interest':{'text':'以10000元为基数，自2025年1月1日起按年利率3%计算至实际清偿日','base':'10000','annual_rate':'3','start_date':'2025-01-01'},'court_costs_text':'案件受理费50元由被告向本院缴纳，本院退还原告。','effective_date':None,'sources':{'case_number':{'page':1,'quote':'（2025）示民初1号'}},'warnings':[],'needs_review':False}
def pending():return {'effective_date_status':'pending','effective_date_source':'用户明确回复待核实'}
def fulltext(path):
 d=Document(path);return '\n'.join([p.text for p in d.paragraphs]+[c.text for t in d.tables for r in t.rows for c in r.cells])
class ExecutionApplicationTests(unittest.TestCase):
 def setUp(self):
  p=ROOT/'execution_application.py';self.assertTrue(p.exists(),'执行申请模块尚未实现')
  s=importlib.util.spec_from_file_location('execution_app_test',p);self.m=importlib.util.module_from_spec(s);s.loader.exec_module(self.m)
 def test_unknown_date_asks_without_writing(self):
  with tempfile.TemporaryDirectory() as td:
   r=self.m.generate_application(sample(),{},td);self.assertFalse(r['success']);self.assertTrue(r['requires_confirmation']);self.assertTrue(any('生效日期' in q for q in r['questions']));self.assertFalse(list(Path(td).glob('**/*.docx')))
 def test_draft_cannot_bypass_inquiry(self):
  with tempfile.TemporaryDirectory() as td:
   r=self.m.generate_application(sample(),{},td,allow_draft=True);self.assertFalse(r['success']);self.assertTrue(r['requires_confirmation'])
 def test_acknowledged_pending_date_only_draft(self):
  with tempfile.TemporaryDirectory() as td:
   r=self.m.generate_application(sample(),pending(),td,allow_draft=True);self.assertTrue(r['success']);self.assertFalse(r['ready_for_submission']);self.assertEqual(r['status'],'draft')
   d=Document(r['files']['application']);self.assertEqual(len(d.tables),1);self.assertIn('待核实',d.tables[0].rows[12].cells[-1].text)
   self.assertTrue(Path(r['files']['calculation']).is_file())
   text=fulltext(r['files']['application']);self.assertNotIn('贵州',text);self.assertNotIn('同期银行贷款利率的四倍',text);self.assertIn('测试甲',text);self.assertIn('一、被告测试乙',text)
 def test_no_court_fees_or_assumed_nonpayment(self):
  with tempfile.TemporaryDirectory() as td:
   r=self.m.generate_application(sample(),pending(),td,allow_draft=True);text=Document(r['files']['application']).tables[0].rows[16].cells[-1].text
   self.assertIn('10000',text);self.assertNotIn('50元',text);self.assertIn('待核实',text);self.assertNotIn('均未履行',fulltext(r['files']['application']));self.assertTrue(any('履行' in x for x in r['pending_items']))
 def test_invalid_or_unsourced_date_rejected(self):
  for extra in [{'effective_date':'2025-02-30','effective_date_source':'用户核实'},{'effective_date':'2025-01-01'}]:
   with self.subTest(extra=extra),tempfile.TemporaryDirectory() as td:self.assertFalse(self.m.generate_application(sample(),extra,td,allow_draft=True)['success'])
 def test_preservation_retains_blank_template(self):
  with tempfile.TemporaryDirectory() as td:
   r=self.m.generate_application(sample(),pending(),td,allow_draft=True);text=Document(r['files']['application']).tables[0].rows[17].cells[-1].text
   self.assertEqual(text,Document(self.m.TEMPLATE).tables[0].rows[17].cells[-1].text)
 def test_partial_payment_needs_balance(self):
  with tempfile.TemporaryDirectory() as td:
   s=pending();s['performance']={'status':'partial','source':'律师确认有还款'};r=self.m.generate_application(sample(),s,td,allow_draft=True);self.assertTrue(r['success']);self.assertTrue(any('剩余' in x for x in r['pending_items']))
 def test_explicit_unknown_day_conventions_are_listed(self):
  s=pending();s['calculation']={'ordinary_day_count':'待核实','delay_day_count':'待核实'}
  _,_,items=self.m._gate(sample(),s)
  self.assertTrue(any('首尾计日口径' in x for x in items))
 def test_multiple_people_in_form(self):
  with tempfile.TemporaryDirectory() as td:
   e=sample();e['respondents'].append({'name':'测试丙','kind':'organization','address':'测试公司地址'});e['needs_review']=True;e['warnings']=['多主体责任范围需确认'];r=self.m.generate_application(e,pending(),td,allow_draft=True);text=fulltext(r['files']['application']);self.assertIn('测试乙',text);self.assertIn('测试丙',text);self.assertFalse(r['ready_for_submission'])
 def test_audit_saved(self):
  with tempfile.TemporaryDirectory() as td:
   r=self.m.generate_application(sample(),pending(),td,allow_draft=True);data=json.loads(Path(r['files']['elements']).read_text());self.assertEqual(data['elements']['sources']['case_number']['page'],1);self.assertEqual(len(data['template_sha256']),64);self.assertTrue(Path(r['files']['review']).is_file())
 def test_unreviewed_mapping_does_not_assert_money_claims(self):
  with tempfile.TemporaryDirectory() as td:
   e=sample();e['needs_review']=True
   r=self.m.generate_application(e,pending(),td,allow_draft=True)
   text=Document(r['files']['application']).tables[0].rows[16].cells[-1].text
   self.assertNotIn('金钱给付☑',text);self.assertNotIn('本金☑',text);self.assertIn('逐项核对',text)
 def test_remaining_balance_cannot_exceed_award(self):
  for field,value in [('remaining_principal','10001'),('remaining_costs','101')]:
   with self.subTest(field=field),tempfile.TemporaryDirectory() as td:
    s=pending();s['performance']={'status':'partial','source':'律师核实',field:value}
    r=self.m.generate_application(sample(),s,td,allow_draft=True)
    self.assertEqual(r['status'],'error');self.assertFalse(list(Path(td).glob('**/*.docx')))
 def test_none_agent_requires_source(self):
  with tempfile.TemporaryDirectory() as td:
   s=pending();s['agent']={'status':'none'};r=self.m.generate_application(sample(),s,td,allow_draft=True)
   text=Document(r['files']['application']).tables[0].rows[4].cells[-1].text
   self.assertNotIn('无☑',text);self.assertTrue(any('代理' in p for p in r['pending_items']))
 def test_sourced_court_override_resolves_missing_header_warning(self):
  with tempfile.TemporaryDirectory() as td:
   e=sample();e['issuing_court']=None;e['warnings']=['首页文字未识别作出法院，需视觉核对抬头；不得使用上诉法院或案号猜测']
   s=pending();s['overrides']={'issuing_court':{'value':'示例人民法院','source':{'page':1,'method':'视觉核对'}}}
   r=self.m.generate_application(e,s,td,allow_draft=True)
   self.assertFalse(any('未识别作出法院' in p for p in r['pending_items']))
 def test_address_not_assumed_to_be_registered_address(self):
  with tempfile.TemporaryDirectory() as td:
   r=self.m.generate_application(sample(),pending(),td,allow_draft=True)
   text=Document(r['files']['application']).tables[0].rows[2].cells[-1].text
   self.assertIn('户籍性质待核实',text)
 def test_organization_and_agent_options_are_preserved(self):
  with tempfile.TemporaryDirectory() as td:
   e=sample();e['applicants']=[{'name':'演示有限公司','kind':'organization'}]
   s=pending();s['agent']={'name':'演示律师','source':'用户核实','authority':'特别授权'}
   r=self.m.generate_application(e,s,td,allow_draft=True)
   d=Document(r['files']['application']);text=d.tables[0].rows[3].cells[-1].text
   self.assertIn('有限责任公司□',text);self.assertIn('个人独资企业□',text);self.assertIn('国有□',text)
   self.assertIn('一般授权□',d.tables[0].rows[4].cells[-1].text);self.assertIn('特别授权☑',d.tables[0].rows[4].cells[-1].text)
 def test_only_requested_natural_person_fields_are_filled(self):
  e=sample();s=pending()
  for role in ('applicants','respondents'):
   e[role][0].update(ethnicity='未要求民族',employer='未要求工作单位',position='未要求主体职务',phone='未要求主体电话',habitual_address='未要求经常居住地',bank_account='未要求银行账号',bank_name='未要求开户名',bank_branch='未要求开户行')
  s['preservation']={'status':'yes','source':'用户核实','case_number':'未要求保全案号','earliest_expiry':'2027-01-01'}
  s['property_clues']='未要求财产线索'
  with tempfile.TemporaryDirectory() as td:
   path=Path(td)/'form.docx';self.m._render(e,s,None,path)
   text=fulltext(path);self.assertNotIn('未要求',text)
   d=Document(path);template=Document(self.m.TEMPLATE)
   for row in (3,6,8,17,18):self.assertEqual(d.tables[0].rows[row].cells[-1].text,template.tables[0].rows[row].cells[-1].text,row)
   for required in ('测试甲','测试乙','1990-01-02','测试证件甲','测试地址甲','迟延履行利息'):self.assertIn(required,text)
   self.assertNotIn('执行履行费用',text)
 def test_execution_requests_are_specific_even_when_dates_pending(self):
  with tempfile.TemporaryDirectory() as td:
   path=Path(td)/'form.docx';e=sample();e['operative_text']+='如果未履行，加倍支付迟延履行期间的债务利息。'
   self.m._render(e,pending(),None,path)
   text=Document(path).tables[0].rows[15].cells[-1].text
   for item in ('一、','请求强制执行','测试乙','测试甲','10000.00','3%','100.00','迟延履行','执行申请费','申请执行金额暂计'):self.assertIn(item,text)
   self.assertNotIn('50元',text);self.assertIn('待核实',text)
 def test_verified_calculation_totals_flow_into_requests(self):
  e=sample();e['operative_text']+='加倍支付迟延履行期间的债务利息。'
  text=self.m._execution_requests(e,{'performance':{'status':'none','source':'律师核实'},'calculation':{'as_of_date':'2025-02-01'}},{'principal':10000,'fixed_interest':20,'ordinary_interest':30,'delay_interest':10,'costs':100,'total':10160})
  for item in ('50.00元','20.00元','30.00元','10160.00元','10.00元'):self.assertIn(item,text)
 def test_saved_workbook_totals_match_generated_word(self):
  e=sample();e['fixed_interest']={'amount':'20','source':'虚构判项固定利息'};e['operative_text']+='加倍支付迟延履行期间的债务利息。'
  s={'effective_date':'2025-01-01','effective_date_source':'虚构测试确认','performance':{'status':'none','source':'虚构测试确认'},'calculation':{'as_of_date':'2025-01-11','annual_day_basis':360,'basis_source':'虚构测试确认','ordinary_day_count':'不含起算日','delay_day_count':'不含起算日','delay_start':'2025-01-03','delay_base':10000,'delay_source':'虚构测试确认','delay_reviewed':True}}
  with tempfile.TemporaryDirectory() as td:
   r=self.m.generate_application(e,s,td,allow_draft=True);self.assertTrue(r['success'],r)
   values=self.m._read_calculation_totals(r['files']['calculation'])
   self.assertEqual(values['total'],'10142.33')
   table=Document(r['files']['application']).tables[0]
   self.assertIn('10142.33元',table.rows[15].cells[-1].text)
   for row in (15,16):
    for value in ('28.33元','20.00元','8.33元','14.00元'):self.assertIn(value,table.rows[row].cells[-1].text)
 def test_only_requested_organization_fields_are_filled(self):
  e=sample();e['applicants']=[{'name':'演示公司','kind':'organization','address':'必要住所','id_number':'必要信用代码','organization_type':'有限责任公司','legal_rep':'未要求法人姓名','position':'未要求法人职务','phone':'未要求公司电话','registered_address':'未要求登记地','ownership':'未要求所有制','bank_account':'未要求账号'}]
  with tempfile.TemporaryDirectory() as td:
   path=Path(td)/'form.docx';self.m._render(e,pending(),None,path)
   text=Document(path).tables[0].rows[3].cells[-1].text
   for value in ('演示公司','必要住所','必要信用代码','有限责任公司☑'):self.assertIn(value,text)
   self.assertNotIn('未要求',text);self.assertNotIn('所有制核对记录',text)
 def test_missing_list_covers_required_fields_only(self):
  e=sample();e['applicants'][0]={'name':'测试甲','kind':'individual'}
  s=pending();s['agent']={'name':'演示律师','source':'用户确认'}
  _,_,pending_items=self.m._gate(e,s);text='\n'.join(pending_items)
  for label in ('性别','出生日期','证件号码','住所地','代理人单位','代理人职务','代理人联系电话','代理权限'):self.assertIn(label,text)
  for label in ('收款账号','开户行','保全状态','财产线索','测试甲联系电话'):self.assertNotIn(label,text)
 def test_no_overwrite(self):
  with tempfile.TemporaryDirectory() as td:
   a=self.m.generate_application(sample(),pending(),td,allow_draft=True);before=Path(a['files']['application']).read_bytes();b=self.m.generate_application(sample(),pending(),td,allow_draft=True);self.assertNotEqual(a['output_dir'],b['output_dir']);self.assertEqual(before,Path(a['files']['application']).read_bytes())
 def test_cli_and_skill(self):
  with tempfile.TemporaryDirectory() as td:
   p=Path(td);(p/'e.json').write_text(json.dumps(sample(),ensure_ascii=False));(p/'s.json').write_text(json.dumps(pending(),ensure_ascii=False));r=subprocess.run([sys.executable,str(ROOT/'generate.py'),'--execution','--elements',str(p/'e.json'),'--supplement',str(p/'s.json'),'--draft','--output-dir',str(p/'out')],capture_output=True,text=True);self.assertEqual(r.returncode,0,r.stderr+r.stdout);self.assertEqual(json.loads(r.stdout.split('---RESULT_JSON---')[-1])['status'],'draft')
  s=(ROOT/'SKILL.md').read_text();self.assertIn('execution-application.md',s);self.assertIn('强制执行申请书',s)
 def test_isolated_import_supports_execution_mode(self):
  loader="import importlib.util,sys;p=sys.argv.pop(1);s=importlib.util.spec_from_file_location('isolated_generate',p);m=importlib.util.module_from_spec(s);s.loader.exec_module(m);r=m.main(sys.argv[1:]);raise SystemExit(0 if r.get('success') else 1)"
  with tempfile.TemporaryDirectory() as td:
   p=Path(td);(p/'e.json').write_text(json.dumps(sample(),ensure_ascii=False));(p/'s.json').write_text(json.dumps(pending(),ensure_ascii=False))
   env={k:v for k,v in os.environ.items() if k!='PYTHONPATH'}
   r=subprocess.run([sys.executable,'-c',loader,str(ROOT/'generate.py'),'--execution','--elements',str(p/'e.json'),'--supplement',str(p/'s.json'),'--draft','--output-dir',str(p/'out')],cwd=td,env=env,capture_output=True,text=True)
   self.assertEqual(r.returncode,0,r.stderr+r.stdout);self.assertEqual(json.loads(r.stdout.split('---RESULT_JSON---')[-1])['status'],'draft')
