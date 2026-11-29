"""Prepare evidenced inputs for the paired execution-amount workbook."""
from datetime import date
from decimal import Decimal, InvalidOperation
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT=Path(__file__).resolve().parent

def _number(value):
 if value is None or value=='':return None
 try:n=Decimal(str(value))
 except InvalidOperation:raise ValueError('计算表金额、利率应为数字')
 if not n.is_finite() or n<0:raise ValueError('计算表金额、利率不得为负数或非有限值')
 return float(n)

def _day(value):
 return date.fromisoformat(str(value)).isoformat() if value else None

def calculation_payload(e,s):
 c=s.get('calculation') or {};perf=s.get('performance') or {}
 interest=e.get('ordinary_interest') or {};review=bool(e.get('needs_review'))
 principal=_number(e.get('principal')) if not review else None
 costs=sum((_number(x['amount']) for x in e.get('awarded_costs',[])),0) if not review else None
 basis=c.get('annual_day_basis') if c.get('basis_source') else None
 if basis is not None and basis not in (360,365):raise ValueError('年折算天数仅支持经确认的360或365天')
 confirmed=bool(perf.get('source')) and not review
 status='判项待逐项核对' if review else '待核实'
 remaining=remaining_costs=None
 if confirmed and perf.get('status')=='none':remaining,remaining_costs,status=principal,costs,'期间未还款'
 elif confirmed and perf.get('status')=='partial':
  remaining=_number(perf.get('remaining_principal'));remaining_costs=_number(perf.get('remaining_costs'));status='需分段核算'
 elif confirmed and perf.get('status')=='complete':remaining=remaining_costs=0;status='已履行，利息另核'
 delay_source=c.get('delay_source','')
 fixed=e.get('fixed_interest') or {}
 fixed_remaining=None if review or fixed else 0
 if fixed and fixed.get('source') and confirmed and perf.get('status')=='none':fixed_remaining=_number(fixed.get('amount'))
 payload={
  'case_number':e.get('case_number') or '案号待核实',
  'principal_award':principal,'costs_award':costs,
  'remaining_principal':remaining,'remaining_costs':remaining_costs,
  'remaining_fixed_interest':fixed_remaining,
  'performance_status':status,'performance_source':perf.get('source') or '还款情况待核实',
  'ordinary_base':_number(interest.get('base')) if not review else None,
  'annual_rate':(_number(interest.get('annual_rate'))/100 if interest.get('annual_rate') is not None else None) if not review else None,
  'ordinary_start':_day(interest.get('start_date')) if not review else None,
  'as_of_date':_day(c.get('as_of_date')),
  'annual_day_basis':basis,'basis_source':c.get('basis_source',''),
  'ordinary_day_count':c.get('ordinary_day_count') or '待核实',
  'delay_day_count':c.get('delay_day_count') or '待核实',
  'effective_date':_day(s.get('effective_date')) if s.get('effective_date_source') else None,
  'effective_source':s.get('effective_date_source') or '待核实',
  'delay_start':_day(c.get('delay_start')) if delay_source else None,
  'delay_base':_number(c.get('delay_base')) if delay_source and not review else None,
  'delay_source':delay_source or '起算日、基数和不计息期间待核实',
  'delay_reviewed':'已核实' if delay_source and c.get('delay_reviewed') and not review else '待核实',
  'review_required':review,
  'source_note':'判决提取来源见同目录《提取要素与来源.json》；给付申请人的判项费用：'+('；'.join(x['label']+' '+str(x['amount'])+'元' for x in e.get('awarded_costs',[])) or '未可靠提取'),
 }
 for key in ('ordinary_day_count','delay_day_count'):
  if payload[key] not in ('待核实','含首尾日','不含起算日'):raise ValueError('首尾计日口径应为待核实、含首尾日或不含起算日')
 return payload

def generate_calculation(e,s,path):
 payload=calculation_payload(e,s)
 runtime=Path.home()/'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node'
 node=os.environ.get('EXECUTION_NODE_BINARY') or (str(runtime) if runtime.is_file() else shutil.which('node'))
 if not node:raise ValueError('同步计算表需要Node.js及@oai/artifact-tool；请配置EXECUTION_NODE_BINARY和ARTIFACT_TOOL_NODE_MODULES')
 with tempfile.TemporaryDirectory(prefix='execution-calculation-') as td:
  inp=Path(td)/'inputs.json';inp.write_text(json.dumps(payload,ensure_ascii=False),encoding='utf-8')
  try:
   result=subprocess.run([node,str(ROOT/'scripts/execution_calculation.mjs'),'--input',str(inp),'--output',str(path)],capture_output=True,text=True,timeout=90)
  except subprocess.TimeoutExpired:raise ValueError('执行计算表生成超时；本次整组文件未发布，请检查Node运行环境后重试')
  if result.returncode:raise ValueError('执行计算表生成失败：'+(result.stderr or result.stdout)[-1500:])
 return payload
