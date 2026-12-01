"""要素式执行申请：事实提取与确认独立，缺生效信息先提问，不推算日期。"""
import argparse
import copy
from datetime import date
from decimal import Decimal, InvalidOperation
import hashlib
import json
from pathlib import Path
import re
import shutil
import sys
import tempfile
from zipfile import ZipFile, ZIP_DEFLATED
from lxml import etree

ROOT=Path(__file__).resolve().parent
if str(ROOT) not in sys.path:
 sys.path.insert(0,str(ROOT))
TEMPLATE=ROOT/'assets/execution/强制执行申请书_空表.docx'
NS={'w':'http://schemas.openxmlformats.org/wordprocessingml/2006/main'}
W='{'+NS['w']+'}'
UNKNOWN='【待核实】'
DATE_QUESTION='请确认判决的确切生效日期及依据（生效证明、送达及未上诉记录或律师核实确认）；目前不清楚请明确回复“待核实”。'

def _result(**kwargs):
 result=dict(success=False,status='needs_confirmation',requires_confirmation=True,ready_for_submission=False,questions=[],pending_items=[],errors=[],files={})
 result.update(kwargs)
 return result

def _money(value):
 try:
  n=Decimal(str(value))
  if not n.is_finite() or n<0:raise ValueError('金额必须为非负有限数值')
  return format(n.quantize(Decimal('0.01')),'f')
 except (InvalidOperation,TypeError):raise ValueError('金额应为元单位数字')

def _date(value):
 text=str(value)
 if re.fullmatch(r'\d{4}年\d{1,2}月\d{1,2}日',text):text=re.sub(r'[年月]','-',text).rstrip('日')
 parts=text.split('-')
 if len(parts)!=3:raise ValueError('生效日期应使用YYYY-MM-DD')
 return date(*map(int,parts)).isoformat()

def _gate(e,s):
 questions=[];pending=[]
 dt=s.get('effective_date');source=s.get('effective_date_source','').strip()
 if dt:
  dt=_date(dt)
  if date.fromisoformat(dt)>date.today():raise ValueError('生效日期不能晚于当前日期')
  if not source:questions.append(DATE_QUESTION)
 else:
  pending.append('生效日期及生效依据待核实；不得从裁判落款日推算。')
  if s.get('effective_date_status')!='pending' or not source:questions.append(DATE_QUESTION)
 for field,label in [('issuing_court','执行依据作出机构'),('cause','案由'),('case_number','文书号'),('operative_text','执行依据判项主文')]:
  if not e.get(field):pending.append(label+'待核实')
 if not e.get('applicants') or not e.get('respondents'):pending.append('申请执行人与被执行人待确认')
 if not s.get('parties_confirmed'):pending.append('请确认本次申请执行人与被执行人及执行范围，不能仅按原被告身份确定。')
 perf=s.get('performance',{})
 if perf.get('status') not in ('none','partial','complete') or not perf.get('source'):
  pending.append('实际履行、还款及剩余执行金额待核实；判决金额不是当前欠款余额。')
 elif perf['status']=='partial':
  if perf.get('remaining_principal') is None or perf.get('remaining_costs') is None:pending.append('部分履行后的剩余本金、费用及利息抵扣需核实。')
 for key in ('remaining_principal','remaining_costs'):
  if perf.get(key) is not None:_money(perf[key])
 if not e.get('needs_review'):
  limits={'remaining_principal':e.get('principal'),'remaining_costs':sum((Decimal(_money(c['amount'])) for c in e.get('awarded_costs',[])),Decimal(0))}
  for key,limit in limits.items():
   if perf.get(key) is not None and limit is not None and Decimal(_money(perf[key]))>Decimal(_money(limit)):
    raise ValueError(('剩余本金' if key=='remaining_principal' else '剩余判项费用')+'不能超过已核对判项金额；请核对金额、币种及抵扣项目')
 agent=s.get('agent') or {}
 if not agent.get('source') or (agent.get('status')!='none' and not agent.get('name')):pending.append('执行阶段代理人、联系方式及授权范围待确认；原审代理关系不自动沿用。')
 if agent.get('source') and agent.get('status')!='none':
  for field,label in [('name','代理人姓名'),('organization','代理人单位'),('position','代理人职务'),('phone','代理人联系电话'),('authority','代理权限')]:
   if not agent.get(field):pending.append(label+'待补充')
 for role in ('applicants','respondents'):
  for p in e.get(role,[]):
   if not p.get('name') or p.get('kind') not in ('individual','organization'):pending.append('主体姓名及类型待核实')
   who=p.get('name') or ('申请执行人' if role=='applicants' else '被执行人')
   if not p.get('address') and not (p.get('kind')=='individual' and p.get('registered_address')):pending.append(who+'住所地待补充')
   if p.get('kind')=='individual':
    if p.get('gender') not in ('男','女'):pending.append(who+'性别待补充')
    if not p.get('birth_date'):pending.append(who+'出生日期待补充')
    if not _id_type(p):pending.append(who+'证件类型待补充')
    if not p.get('id_number'):pending.append(who+'证件号码待补充')
   elif p.get('kind')=='organization':
    if not p.get('id_number'):pending.append(who+'统一社会信用代码待补充')
    if not p.get('organization_type'):pending.append(who+'公司类型待补充')
 if e.get('needs_review'):pending.append('判项与责任范围尚需逐项核对；不自动勾选金钱给付或本金等执行项目。')
 calculation=s.get('calculation') or {}
 if not calculation.get('as_of_date'):pending.append('执行金额暂计截止日期待核实。')
 if not calculation.get('annual_day_basis') or not calculation.get('basis_source'):pending.append('一般债务利息的年折算天数及依据待确认。')
 if any(calculation.get(k) not in ('含首尾日','不含起算日') for k in ('ordinary_day_count','delay_day_count')):pending.append('一般利息与加倍部分利息的首尾计日口径待确认。')
 if not calculation.get('delay_source') or not calculation.get('delay_reviewed'):pending.append('加倍部分利息的起算日、未清偿基数及不计息期间待核实。')
 pending.extend(e.get('warnings',[]))
 return dt,questions,list(dict.fromkeys(pending))

def _set_text(cell,text):
 """保留单元格和首段样式，替换内容；长内容仅扩容，不缩字体。"""
 paras=cell.findall('w:p',NS);base=paras[0] if paras else etree.Element(W+'p')
 ppr=copy.deepcopy(base.find('w:pPr',NS))
 rpr=base.find('.//w:rPr',NS);rpr=copy.deepcopy(rpr) if rpr is not None else None
 for ch in list(cell):
  if ch.tag!=W+'tcPr':cell.remove(ch)
 for line in str(text).split('\n'):
  p=etree.SubElement(cell,W+'p')
  if ppr is not None:
   prop=copy.deepcopy(ppr)
   for x in prop.findall('w:sectPr',NS):prop.remove(x)
   p.append(prop)
  r=etree.SubElement(p,W+'r')
  if rpr is not None:r.append(copy.deepcopy(rpr))
  t=etree.SubElement(r,W+'t');t.set('{http://www.w3.org/XML/1998/namespace}space','preserve');t.text=line

def _id_type(p):
 return p.get('id_type') or ('居民身份证' if p.get('id_number') else None)

def _party_text(p,applicant=False):
 """只填用户指定字段；其余原表标签保留，值始终留空。"""
 def v(k):return str(p.get(k) or UNKNOWN)
 if p.get('kind')=='organization':
  types=('有限责任公司','股份有限公司','其他企业法人','事业单位','社会团体','基金会','社会服务机构','机关法人','农村集体经济组织法人','城镇农村的合作经济组织法人','基层群众性自治组织法人','个人独资企业','合伙企业','不具有法人资格的专业服务机构')
  type_options='　'.join(t+('☑' if p.get('organization_type')==t else '□') for t in types)
  ownership_options='国有□（控股□　参股□）　民营□　其他'
  if p.get('organization_type') not in types:type_options+='（'+v('organization_type')+'）'
  text=f'名称：{v("name")}\n住所地（主要办事机构所在地）：{v("address")}\n注册地／登记地：\n法定代表人／负责人：　职务：\n联系电话：\n统一社会信用代码：{v("id_number")}\n类型：{type_options}\n所有制性质：{ownership_options}'
 else:
  gender=p.get('gender');gender_text='男'+('☑' if gender=='男' else '□')+'　女'+('☑' if gender=='女' else '□')
  if gender not in ('男','女'):gender_text+='（'+UNKNOWN+'）'
  address=v('registered_address') if p.get('registered_address') else (v('address')+'（判决记载住址，户籍性质待核实）' if p.get('address') else UNKNOWN)
  text=f'姓名：{v("name")}\n性别：{gender_text}\n出生日期：{v("birth_date")}　民族：\n工作单位：　职务：\n联系电话：\n住所地（户籍所在地）：{address}\n经常居住地：\n证件类型：'+str(_id_type(p) or UNKNOWN)+f'\n证件号码：{v("id_number")}'
 if applicant:text+='\n银行账号：\n开户名：\n开户行：'
 return text

def _read_calculation_totals(path):
 """从同批Excel的已重算结果读取，避免Word另算一套金额。"""
 ns={'s':'http://schemas.openxmlformats.org/spreadsheetml/2006/main'}
 with ZipFile(path) as z:root=etree.fromstring(z.read('xl/worksheets/sheet1.xml'))
 result={}
 for key,addr in [('principal','C3'),('fixed_interest','C4'),('ordinary_interest','C7'),('delay_interest','C8'),('costs','C5'),('total','C9')]:
  c=root.find('.//s:c[@r="'+addr+'"]',ns);v=c.find('s:v',ns) if c is not None else None
  result[key]=_money(v.text) if c is not None and c.get('t') in (None,'n') and v is not None and v.text else None
 return result

def _execution_requests(e,s,amounts=None):
 amounts=amounts or {}
 if e.get('needs_review') or len(e.get('applicants',[]))!=1 or len(e.get('respondents',[]))!=1:
  return '申请执行事项须根据判项逐项核对申请主体、给付方向和责任范围后填写。\n申请执行金额暂计：【待核实】元。'
 applicant=e['applicants'][0]['name'];debtor=e['respondents'][0]['name']
 perf=s.get('performance') or {};confirmed=perf.get('source') and perf.get('status')=='none'
 principal=amounts.get('principal')
 if principal is not None:ptext=_money(principal)+'元'
 elif e.get('principal') is not None:ptext=_money(e['principal'])+'元'+('' if confirmed else '（判决确定金额，剩余本金待核实）')
 else:ptext=UNKNOWN+'元'
 interest=e.get('ordinary_interest') or {}
 terms=interest.get('text') or UNKNOWN
 if all(interest.get(k) is not None for k in ('base','annual_rate','start_date')):
  terms=f'以{_money(interest["base"])}元为基数，自{interest["start_date"]}起按年利率{interest["annual_rate"]}%计算，按判决确定的终止条件计付'
 fixed=amounts.get('fixed_interest');ordinary=amounts.get('ordinary_interest')
 if fixed is not None and ordinary is not None:
  interest_amount=_money(Decimal(str(fixed))+Decimal(str(ordinary)))+'元（判决确定的固定利息'+_money(fixed)+'元，另计一般债务利息'+_money(ordinary)+'元）'
 else:interest_amount=UNKNOWN+'元（固定利息与期间利息分别核对，详见执行金额计算表）'
 requests=[f'请求强制执行被执行人{debtor}向申请执行人{applicant}给付本金{ptext}及利息。一般债务利息：{terms}；暂计{interest_amount}。']
 costs=e.get('awarded_costs',[])
 if costs:
  if perf.get('source') and perf.get('status') in ('partial','complete'):
   requests.append(f'请求强制执行被执行人{debtor}向申请执行人{applicant}给付剩余判项费用'+(_money(amounts['costs'])+'元' if amounts.get('costs') is not None else UNKNOWN+'元')+'（各项目及履行抵扣须逐项核对）。')
  else:
   for cost in costs:requests.append(f'请求强制执行被执行人{debtor}向申请执行人{applicant}给付{cost["label"]}{_money(cost["amount"])}元'+('。' if confirmed else '（判决确定金额，剩余应付金额待核实）。'))
 if '迟延履行' in e.get('operative_text',''):
  delay=_money(amounts['delay_interest'])+'元' if amounts.get('delay_interest') is not None else UNKNOWN+'元'
  requests.append('请求依判决关于迟延履行期间债务利息的规定，支付迟延履行期间的加倍部分债务利息，暂计'+delay+'；起算日、未清偿计息基数及不计息期间以核实结果为准。')
 requests.append('本次执行申请费请求依法由被执行人承担（由法院核收，不计入申请人受偿金额合计）。')
 numbered=[(str(i)+'、')+text for i,text in enumerate(requests,1)]
 for i,ch in enumerate('一二三四五六七八九',1):
  if i<=len(numbered):numbered[i-1]=ch+'、'+requests[i-1]
 cutoff=(s.get('calculation') or {}).get('as_of_date') or UNKNOWN
 total=_money(amounts['total'])+'元' if amounts.get('total') is not None else UNKNOWN+'元'
 numbered.append(f'申请执行金额暂计：{total}（暂计截止日期：{cutoff}；详见同批执行金额计算表）。')
 if not s.get('effective_date') or not perf.get('source') or perf.get('status')=='unknown':numbered.append('本稿按判项列示请求，生效及实际履行情况尚待核实。')
 return '\n'.join(numbered)

def _claims(e,s,amounts=None):
 if e.get('needs_review'):
  return '执行方向、责任范围及判项须逐项核对，以下项目暂不勾选。\n金钱给付□：\n本金□：'+UNKNOWN+'\n一般债务利息□：'+UNKNOWN+'\n迟延履行利息□：'+UNKNOWN+'\n其他费用□：'+UNKNOWN+'\n行为执行□\n交付特定物□\n其他□'
 perf=s.get('performance',{});confirmed=perf.get('source') and perf.get('status') in ('none','partial','complete')
 principal=e.get('principal');costs=e.get('awarded_costs',[])
 principal_text=f'判决确定{_money(principal)}元；剩余本金{UNKNOWN}' if principal is not None else UNKNOWN
 cost_text='；'.join(f'{x["label"]}{_money(x["amount"])}元' for x in costs) or '判项未提取到向申请人给付的其他费用，待核实'
 cost_text+='；剩余费用'+UNKNOWN
 if confirmed and perf['status']=='none':
  principal_text=(_money(principal)+'元') if principal is not None else UNKNOWN
  cost_text='；'.join(f'{x["label"]}{_money(x["amount"])}元' for x in costs) or '无已提取的其他给付费用（待复核）'
 elif confirmed and perf['status']=='partial':
  if perf.get('remaining_principal') is not None:principal_text=_money(perf['remaining_principal'])+'元（已扣除经确认的履行款）'
  if perf.get('remaining_costs') is not None:cost_text='剩余判项费用'+_money(perf['remaining_costs'])+'元（项目及抵扣见核对记录）'
 elif confirmed and perf['status']=='complete':principal_text='0.00元（已确认履行，是否仍有其他执行请求需复核）';cost_text='履行完毕，待律师复核'
 interest=e.get('ordinary_interest') or {}
 interest_text=(interest.get('text') or UNKNOWN)+'；已付利息及暂计金额待核实'
 delay='依判决关于迟延履行期间债务利息的规定办理；生效日、履行期限届满日、未清偿基数及计算金额待核实'
 if s.get('effective_date'):delay='依判决关于迟延履行期间债务利息的规定办理；履行期限届满日、未清偿基数及计算金额待律师核实'
 amounts=amounts or {}
 if amounts.get('ordinary_interest') is not None and amounts.get('fixed_interest') is not None:
  interest_text=(interest.get('text') or '')+'；固定利息'+_money(amounts['fixed_interest'])+'元；另计一般利息'+_money(amounts['ordinary_interest'])+'元；合计'+_money(Decimal(str(amounts['fixed_interest']))+Decimal(str(amounts['ordinary_interest'])))+'元（暂计日见申请执行事项）'
 if amounts.get('delay_interest') is not None:delay='加倍部分暂计'+_money(amounts['delay_interest'])+'元（依据及期间见同批执行金额计算表）'
 return '金钱给付'+('☑' if principal is not None or interest or costs else '□')+'：\n本金'+('☑' if principal is not None else '□')+f'：{principal_text}\n一般债务利息'+('☑' if interest else '□')+f'：{interest_text}\n迟延履行利息'+('☑' if '迟延履行' in e.get('operative_text','') else '□')+f'：{delay}\n其他费用'+('☑' if costs else '□')+f'：{cost_text}\n行为执行□\n交付特定物□\n其他□'

def _render(e,s,dt,path,amounts=None):
 with ZipFile(TEMPLATE) as z:parts={x.filename:z.read(x.filename) for x in z.infolist()}
 root=etree.fromstring(parts['word/document.xml']);table=root.find('.//w:tbl',NS);rows=table.findall('w:tr',NS)
 if len(rows)!=19:raise ValueError('执行申请书空表结构不符')
 def fill(i,text):_set_text(rows[i].findall('w:tc',NS)[-1],text)
 # 未使用的主体类型原样留空，不写“不适用”；同类多主体复制原行。
 for role,start in [('applicants',2),('respondents',5)]:
  for kind,idx in [('individual',start),('organization',start+1)]:
   people=[p for p in e.get(role,[]) if p.get('kind')==kind]
   prototype=copy.deepcopy(rows[idx]);last=rows[idx]
   for j,person in enumerate(people):
    current=last if j==0 else copy.deepcopy(prototype)
    if j:last.addnext(current)
    _set_text(current.findall('w:tc',NS)[-1],_party_text(person,role=='applicants'));last=current
 agent=s.get('agent')
 if isinstance(agent,dict) and agent.get('status')=='none' and agent.get('source'):fill(4,'有□\n姓名：\n单位：　职务：　联系电话：\n代理权限：一般授权□　特别授权□\n无☑')
 elif isinstance(agent,dict) and agent.get('name') and agent.get('source'):
  authority=agent.get('authority',UNKNOWN)
  options='一般授权'+('☑' if authority=='一般授权' else '□')+'　特别授权'+('☑' if authority=='特别授权' else '□')
  fill(4,f'有☑\n姓名：{agent["name"]}\n单位：{agent.get("organization",UNKNOWN)}\n职务：{agent.get("position",UNKNOWN)}　联系电话：{agent.get("phone",UNKNOWN)}\n代理权限：{options}\n授权范围核对记录：{authority}\n无□')
 else:fill(4,'有□　无□（执行阶段代理关系待确认）\n姓名：'+UNKNOWN+'\n单位：'+UNKNOWN+'　职务：'+UNKNOWN+'\n联系电话：'+UNKNOWN+'\n代理权限：一般授权□　特别授权□（待确认）')
 # 文书类型不在本次填写清单内，保留空表选项，不自动勾选。
 for i,key in [(9,'issuing_court'),(10,'cause'),(11,'case_number'),(13,'operative_text')]:fill(i,e.get(key) or UNKNOWN)
 fill(12,dt or '【待核实：已主动询问，用户尚不能确认生效日期】')
 fill(15,_execution_requests(e,s,amounts));fill(16,_claims(e,s,amounts))
 # 保全、其他财产线索不在填写清单内，直接保留原模板空栏。
 # 签署人、日期留待实际签署，不自动落今天。
 for p in root.findall('./w:body/w:p',NS):
  texts=p.findall('.//w:t',NS)
  if texts and '申请执行用' in ''.join(t.text or '' for t in texts):
   texts[0].text='（申请执行用·律师核对草稿）'
   for t in texts[1:]:t.text=''
 parts['word/document.xml']=etree.tostring(root,encoding='UTF-8',xml_declaration=True,standalone=True)
 with ZipFile(path,'w',ZIP_DEFLATED) as z:
  for name,content in parts.items():z.writestr(name,content)

def generate_application(elements,supplement,output_dir,allow_draft=False):
 e=copy.deepcopy(elements);s=copy.deepcopy(supplement)
 try:
  if not isinstance(e,dict) or not isinstance(s,dict):raise ValueError('要素及补充材料必须为JSON对象')
  for key,entry in s.get('overrides',{}).items():
   if key not in ('issuing_court','cause','document_type'):raise ValueError('补录字段不受支持：'+key)
   if not entry.get('value') or not entry.get('source'):raise ValueError('补录字段需要值及来源')
   e[key]=entry['value'];e.setdefault('sources',{})[key]=entry['source']
   resolved={'issuing_court':'首页文字未识别作出法院','document_type':'文书标题文字缺失','cause':'案由未可靠识别'}
   e['warnings']=[w for w in e.get('warnings',[]) if not w.startswith(resolved[key])]
  if e.get('document_type')!='民事判决书':raise ValueError('当前分支仅支持民事判决书；其他执行依据需专门审核')
  dt,questions,pending=_gate(e,s)
  if questions:return _result(questions=questions,pending_items=pending)
  if not allow_draft:return _result(questions=['请律师核对主体、判项、履行及生效资料；如先生成待核对草稿，请显式使用--draft。'],pending_items=pending)
  # 通过门禁后才创建目录；不同运行不覆盖。
  base=Path(output_dir).expanduser().resolve();base.mkdir(parents=True,exist_ok=True)
  name=re.sub(r'[\\/:*?"<>|\x00-\x1f]','_',e.get('case_number') or '待核案件')[:100]+'执行申请'
  final=base/name;i=2
  while final.exists():final=base/f'{name}（{i}）';i+=1
  with tempfile.TemporaryDirectory(prefix='.execution-',dir=base) as td:
   stage=Path(td);doc=stage/'强制执行申请书_待核对稿.docx'
   from execution_calculation import generate_calculation
   calculation_file=stage/'执行金额计算表_待核对稿.xlsx'
   calculation_inputs=generate_calculation(e,s,calculation_file)
   calculation_totals=_read_calculation_totals(calculation_file)
   _render(e,s,dt,doc,calculation_totals)
   from docx import Document
   d=Document(doc)
   if len(d.tables)!=1:raise ValueError('生成表格数量异常')
   meta={'elements':e,'supplement':s,'calculation_inputs':calculation_inputs,'template_sha256':hashlib.sha256(TEMPLATE.read_bytes()).hexdigest(),'calculation_template_sha256':hashlib.sha256((ROOT/'assets/execution/执行金额计算表_空表.xlsx').read_bytes()).hexdigest(),'status':'draft','pending_items':pending}
   (stage/'提取要素与来源.json').write_text(json.dumps(meta,ensure_ascii=False,indent=2),encoding='utf-8')
   notes=['# 执行申请核对记录','本稿未完成律师最终审核，不可直接提交。','申请书仅填写用户指定的身份、执行代理人、执行依据及金钱给付项目；其他栏目保留原表并留空，不列为待补事项。用户所称“执行履行费用”已确认指迟延履行利息。','## 待补充／确认事项']+['- '+x for x in pending]
   notes+=['## 金额与费用归属','判决确定本金：'+str(e.get('principal') or UNKNOWN)+'元；现欠余额另行核实。','给付申请人的其他费用：'+json.dumps(e.get('awarded_costs',[]),ensure_ascii=False),'向法院支付或退回的费用原文：'+str(e.get('court_costs_text') or '未提取，需核对'), '一般债务利息按判决原文；不推算生效日期、履行期限届满日或申请执行期间。','## 同步执行金额计算表','已同步生成可编辑Excel。缺少暂计截止日、履行记录、生效日期或计息依据时，受影响的利息及合计显示待核实。一般利息年折算天数：'+str(calculation_inputs.get('annual_day_basis') or UNKNOWN)+'；依据：'+str(calculation_inputs.get('basis_source') or UNKNOWN)+'。','单段公式只用于经核实的恒定基数期间；有还款或基数变化时需逐段核算。加倍部分直接使用日万分之一点七五，不先折成年利率。','## 来源核对',json.dumps(e.get('sources',{}),ensure_ascii=False,indent=2),'## 使用边界','本模块仅整理要素，不判断法律文书是否实际生效、是否履行、是否超过申请执行期间。判决中的原审代理人不直接沿用。未经核实的保全状态不得写成“无”。']
   (stage/'待确认事项与核对记录.md').write_text('\n\n'.join(notes),encoding='utf-8')
   shutil.move(str(stage),final)
  files={'application':str(final/doc.name),'calculation':str(final/calculation_file.name),'elements':str(final/'提取要素与来源.json'),'review':str(final/'待确认事项与核对记录.md')}
  return {'success':True,'status':'draft','requires_confirmation':bool(pending),'ready_for_submission':False,'questions':[],'pending_items':pending,'errors':[],'output_dir':str(final),'files':files}
 except (ValueError,KeyError,TypeError,OSError,InvalidOperation) as exc:
  r=_result();r.update(status='error',requires_confirmation=False,errors=[str(exc)]);return r

def main(argv=None):
 p=argparse.ArgumentParser(description='从民事判决生成要素式执行申请律师核对稿；生效日期缺失先主动确认')
 g=p.add_mutually_exclusive_group(required=True);g.add_argument('--judgment');g.add_argument('--elements')
 p.add_argument('--supplement');p.add_argument('--draft',action='store_true');p.add_argument('--extract-only',action='store_true');p.add_argument('--output-dir',default='执行申请输出');p.add_argument('--result-file');p.add_argument('--case-dir',help='归档到指定案件目录的05执行/执行申请')
 a=p.parse_args(argv)
 try:
  if a.judgment:
   from execution_extract import read_source,extract_elements
   e=extract_elements(read_source(a.judgment),source_name=str(Path(a.judgment).resolve()))
  else:e=json.loads(Path(a.elements).read_text(encoding='utf-8'))
  s=json.loads(Path(a.supplement).read_text(encoding='utf-8')) if a.supplement else {}
  if a.extract_only:
   r=_result();r.update(success=True,status='extracted',elements=e,questions=[DATE_QUESTION])
  else:
   target=Path(a.case_dir)/'05执行'/'执行申请' if a.case_dir else Path(a.output_dir)
   r=generate_application(e,s,target,allow_draft=a.draft)
 except (ValueError,OSError,TypeError,ImportError) as exc:
  r=_result();r.update(status='error',requires_confirmation=False,errors=[str(exc)])
 if a.result_file:
  target=Path(a.result_file);target.parent.mkdir(parents=True,exist_ok=True);target.write_text(json.dumps(r,ensure_ascii=False,indent=2),encoding='utf-8')
 print('---RESULT_JSON---');print(json.dumps(r,ensure_ascii=False,indent=2));return r
if __name__=='__main__':
 r=main();raise SystemExit(0 if r['success'] else (2 if r['requires_confirmation'] else 1))
