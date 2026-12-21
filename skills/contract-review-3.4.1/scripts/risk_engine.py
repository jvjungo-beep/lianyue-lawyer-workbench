#!/usr/bin/env python3
"""Local contract screening and provenance. Schema 2.0 / skill 3.4.1."""
import argparse
import csv
import io
import json
import re
import sys
from datetime import datetime
from decimal import Decimal
from pathlib import Path
from rules import _build_rules, CLAUSE_IDS, SEVERITY_WEIGHT, _TYPE_PROFILE, _D_TITLES
from rules import parse_fix_items, clause_to_rules
from file_parser import parse_any_file
from privacy import mask_sensitive, sanitize
from document_model import sentences, text_hash, file_hash
from clause_repository import ClauseRepository
from legal_sources import legal_status
from safe_io import write_text, preflight
from clause_reviews import build_clause_reviews

VERSION = '3.4.1'
DISCLAIMER = '本工具提供规则筛查与修订底稿，不构成签约背书；法律适用及重大合同请由执业律师复核。'
_TYPE_PROFILE['服务与承揽类'] = {'d':['D5'], 'points':'交付物、验收标准、付款节点、返工责任与成果归属'}
_TYPE_RULES = [
    ('保密与竞业类', ['保密协议','竞业限制协议','员工保密']),
    ('劳动用工类', ['劳动合同','劳务合同','退休返聘','解除劳动']),
    ('建设施工类', ['施工合同','翻新改造','建设工程']),
    ('买卖与担保类', ['买卖合同','采购合同','设备抵押','所有权保留','担保合同']),
    ('借贷与债权债务类', ['借款合同','借贷合同','借条','欠条','还款协议','债权转让','债权债务抵销']),
    ('租赁类', ['租赁合同','房屋租赁','厂房租赁','租金']),
    ('合伙合作类', ['合伙协议','合作合同','孵化']),
    ('法律服务质量类', ['法律顾问','法律服务','报价方案','报价函']),
    ('服务与承揽类', ['技术服务合同','服务合同','承揽合同','加工合同','维修合同']),
    ('委托代理类', ['委托代理','委托执行','委托合同']),
    ('争议解决类', ['和解协议','调解协议']),
    ('婚姻家事类', ['离婚协议'])]


def classify(filename, text):
    candidates = []
    for source, content in [('filename', filename), ('text', text[:1200])]:
        for typ, words in _TYPE_RULES:
            for word in words:
                offset = content.find(word)
                if offset >= 0 and not any(x['type'] == typ for x in candidates):
                    candidates.append({'type':typ,'keyword':word,'source':source,'offset':offset})
    fallback = '其他协议' if re.search('合同|协议', filename + text[:1200]) else '其他文书'
    typ = candidates[0]['type'] if candidates else fallback
    note = ('；'.join(f"{x['source']} 第{x['offset']}字符命中“{x['keyword']}”→{x['type']}" for x in candidates)
            if candidates else '未命中专属类型关键词，按通用规则筛查')
    return typ, candidates, note


def guess_contract_type(filename, text):
    return classify(filename, text)[0]


def read_any_file(path):
    return parse_any_file(path)


_MONEY = r'(?P<number>\d+(?:,\d{3})*(?:\.\d+)?)\s*(?P<unit>亿元|万元|元|万|亿)'
def monetary_matches(text, label):
    for m in re.finditer(label + r'[为人民币:：\s]{0,8}' + _MONEY, text):
        unit = m['unit']
        multiplier = Decimal(100000000 if '亿' in unit else 10000 if '万' in unit else 1)
        yield {'amount_yuan':str(Decimal(m['number'].replace(',',''))*multiplier),
               'currency':'CNY','start':m.start(),'end':m.end(),'unit':unit}


def extract_key_info(text):
    def party(label):
        m = re.search(label + r'(?:（[^）]*）)?[：:]\s*([^\n，。]+)', text)
        return m[1].strip() if m else None
    amounts = list(monetary_matches(text, r'(?:合同总价款|合同总金额|合同总价|合同价款|合同总额|总价款)'))
    period=re.search(r'自\s*(\d{4}[年/-]\d{1,2}[月/-]\d{1,2}).{0,10}?(?:至|到)\s*(\d{4}[年/-]\d{1,2}[月/-]\d{1,2})',text)
    signed=re.search(r'(?:签订|签署|订立).{0,10}?(\d{4}[年/-]\d{1,2}[月/-]\d{1,2})',text)
    return sanitize({'party_a':party('甲方'),'party_b':party('乙方'),
                     'amount':amounts[0]['amount_yuan']+'元' if len(amounts)==1 else None,
                     'start_date':period[1] if period else None,'end_date':period[2] if period else None,
                     'sign_date':signed[1] if signed else None})


def penalty_metrics(text):
    totals = list(monetary_matches(text, r'(?:合同总价款|合同总金额|合同总价|合同价款|合同总额|总价款)'))
    metrics = []
    for penalty in monetary_matches(text, r'违约金'):
        item = {**penalty, 'ratio':None, 'basis':'contract_price_screen_only'}
        if len(totals)==1 and Decimal(totals[0]['amount_yuan']) > 0:
            item['ratio'] = str(Decimal(penalty['amount_yuan'])/Decimal(totals[0]['amount_yuan']))
        else:
            item['note'] = '总价缺失、多笔或非正数，未计算比例'
        metrics.append(item)
    for m in re.finditer(r'(?:违约金|承担)[^。\n]{0,30}?合同总(?:价款|价|额)[^。\n\d]{0,12}(\d+(?:\.\d+)?)\s*】?\s*%', text):
        metrics.append({'start':m.start(),'end':m.end(),'ratio':str(Decimal(m[1])/100),
                        'basis':'contract_price_screen_only','currency':None})
    return metrics


def _local_hit(rule, unit):
    return any(re.search(p, unit['text']) for p in rule.get('patterns', [])) or any(k in unit['text'] for k in rule.get('keywords', []))


def _suppressed(rule, text):
    """Guard operates only inside the same sentence and topic (F06)."""
    rid = rule['id']
    if rid == 'payment_vague':
        amount = re.search(r'(?:货款|价款|付款|支付|费用|租金|结算)[^。；;]{0,20}\d[\d,.]*\s*(?:万元|元|%)', text)
        time = re.search(r'(?:\d+\s*】?\s*(?:个工作日|工作日|日|天)内|\d{4}年\d{1,2}月\d{1,2}日|每月|按季度|验收后|签订后)', text)
        return bool(amount and time)
    if rid == 'non_compete':
        return bool(re.search(r'(?:竞业|离职后|终止后).{0,35}(?:\d+\s*】?\s*个月|[两二2]年)', text)
                    and re.search(r'(?:支付|给予).{0,10}(?:经济)?补偿', text)
                    and re.search(r'(?:限制范围|地域|行业|业务范围)', text))
    if rid == 'jurisdiction_risk':
        return not bool(re.search(r'(?:甲方|乙方).{0,8}(?:所在地|住所地).{0,12}(?:法院|仲裁)', text))
    if rid == 'deposit_risk':
        return bool(re.search(r'(?:押金|定金|保证金).{0,40}(?:退还|返还)', text)
                    and re.search(r'\d+\s*(?:个工作日|工作日|日|天)内', text))
    if rid == 'personal_data':
        return all(re.search(p,text) for p in ('(?:目的|范围)','(?:安全|保护措施)','(?:泄露|事件).{0,10}通知'))
    if rid == 'excessive_exemption' and re.search(r'不可抗力.{0,40}(?:部分|全部)免除责任',text):
        return True
    return any(re.search(p,text) for p in rule.get('guards', []) + rule.get('require_absent', []))


def _role_applies(rule, text, role):
    if role != '通用' and rule['id'] == 'jurisdiction_risk':
        other = '乙方' if role == '甲方' else '甲方'
        return bool(re.search(other+r'.{0,8}(?:所在地|住所地).{0,12}(?:法院|仲裁)',text))
    return True


def analyze(text, my_role='通用', depth='标准', mode='full-fix', fix_items=None,
            type_override=None, filename='', clause_library=None):
    if mode not in ('risk-only','full-fix','partial') or my_role not in ('甲方','乙方','通用') or depth not in ('快速','标准','全面'):
        raise ValueError('无效的模式、立场或深度参数')
    if type_override and type_override not in _TYPE_PROFILE:
        raise ValueError(f'未知合同类型: {type_override}')
    typ, candidates, note = classify(filename,text)
    if type_override:
        typ, note = type_override, '用户指定类型；'+note
    resolved, warnings = parse_fix_items(fix_items) if mode=='partial' else (set(),[])
    if mode=='partial' and not resolved:
        warnings.append('圈定项为空或均无效：所有条目保留原文，未形成可执行修改。')
    repository = ClauseRepository(clause_library) if mode!='risk-only' else None
    rules = _build_rules()
    units = list(sentences(text))
    risks = []
    looks = bool(re.search('合同|协议|服务|合作|买卖|租赁|劳动|委托',text))
    metrics = penalty_metrics(text)
    def add(rule, hits, missing=False, manual=False, details=None):
        rid = rule['id']
        scope = 'in' if mode=='full-fix' or (mode=='partial' and rid in resolved) else 'out'
        legal = legal_status(rule['legal_basis'])
        r = {'id':rid,'category':rule['name'],'severity':rule['severity'],
             'matched':[mask_sensitive(x['text']) for x in hits] or [f"未发现关于「{rule['name']}」的约定"],
             'anchors':[], 'evidence_locations':[{k:x[k] for k in ('start','end','text_hash')} for x in hits],
             'missing':missing,'manual_only':manual,'recommendation':rule['recommendation'],
             'legal_basis':legal['display'],'legal_review':legal,'clause':rule.get('clause',[]),
             'fix_scope':scope,'status':'risk_only' if mode=='risk-only' else ('retained' if scope=='out' else 'proposed')}
        if details is not None:
            r['details'] = details
        if scope=='in':
            revised, source, references = repository.resolve(rule,typ)
            r.update(revised=revised, revision_source=source, standard_clauses=references)
        risks.append(r)
    for rule in rules:
        rid = rule['id']
        if depth=='快速' and rule['severity']=='low':
            continue
        if rid in ('unilateral_rights','penalty_high'):
            continue
        if rule.get('absent'):
            if looks and not any(_local_hit(rule,u) for u in units):
                add(rule,[],missing=True)
            continue
        hits = [u for u in units if _local_hit(rule,u) and not _suppressed(rule,u['text']) and _role_applies(rule,u['text'],my_role)]
        if rid=='termination_imbalance':
            grants = [u for u in units if re.search(r'(?:甲方|乙方).{0,12}(?:有权|可以|可|得|随时).{0,12}解除.{0,4}(?:合同|协议)|单方解除',u['text'])]
            favored = {role for role in ('甲方','乙方') if any(re.search(role+r'(?!不得|无权).{0,8}(?:有权|可以|可|得|随时).{0,12}解除',u['text']) for u in grants)}
            hits = grants if len(favored)==1 else hits if not favored else []
        if hits:
            add(rule,hits,manual=rid in ('termination_imbalance','joint_liability'))
    counts = {role:len(re.findall(role+r'(?:有权|可以)',text)) for role in ('甲方','乙方')}
    if abs(counts['甲方']-counts['乙方'])>=2:
        rule = next(r for r in rules if r['id']=='unilateral_rights')
        add(rule,[u for u in units if re.search(r'(?:甲方|乙方)(?:有权|可以)',u['text'])],manual=True,details=counts)
    flagged = [m for m in metrics if m['ratio'] is None or Decimal(m['ratio'])>Decimal('0.30')]
    if flagged:
        rule = dict(next(r for r in rules if r['id']=='penalty_high'))
        rule['name'] = '违约金比例待核查（业务筛选）'
        rule['recommendation'] = '总价比例仅作业务筛选，不能据此认定司法上的过高；结合损失和履约等因素核查，不自动改为固定比例。'
        add(rule,[u for u in units if any(u['start']<=m['start']<u['end'] for m in flagged)],manual=True,details=flagged)
    clause_reviews = build_clause_reviews(text, typ)

    def add_independent_review(review):
        if review.get('status') == 'reviewed' or not review.get('findings'):
            return
        severity = review.get('severity')
        if severity not in ('high', 'medium', 'low'):
            severity = 'medium'
        quotes, locations, seen = [], [], set()
        for check in review.get('checklist', []):
            for item in check.get('evidence', []):
                if not isinstance(item, dict) or not (item.get('end') or 0) > (item.get('start') or 0):
                    continue
                key = (item.get('start'), item.get('end'), item.get('text_hash'))
                if key in seen:
                    continue
                seen.add(key)
                locations.append({k: item[k] for k in ('start', 'end', 'text_hash')})
                if item.get('quote') and len(quotes) < 4:
                    quotes.append(item['quote'])
        suggestions = []
        for finding in review.get('findings', []):
            if finding.get('recommendation') and finding['recommendation'] not in suggestions:
                suggestions.append(finding['recommendation'])
        legal_basis_text = ('《民法典》第577条、第582条、第583条、第584条、第563条、第566条、第585条：'
                            '不履行的法定责任、解除与违约金调整；条文、现行效力及个案适用待核验。')
        legal = legal_status(legal_basis_text)
        risks.append({
            'id': review['id'],
            'category': review['name'],
            'severity': severity,
            'matched': quotes or [finding['title'] for finding in review.get('findings', [])[:3]],
            'anchors': [],
            'evidence_locations': locations,
            'missing': False,
            'manual_only': True,
            'recommendation': ' '.join(suggestions[:2]) + '（独立审查项；需人工核对，不自动写回。）',
            'legal_basis': legal['display'],
            'legal_review': legal,
            'clause': [],
            'fix_scope': 'out',
            'status': 'review_only',
            'independent_review': True,
            'review_status': review.get('status'),
            'review_label': review.get('label'),
            'details': {
                'summary': review.get('summary'),
                'checks': [{'id': c['id'], 'item': c['item'], 'status': c['status'],
                            'label': c['label'], 'finding': c['finding']} for c in review.get('checklist', [])],
            },
        })

    for review in clause_reviews:
        add_independent_review(review)
    risks.sort(key=lambda r: {'high':0,'medium':1,'low':2}[r['severity']])
    score = min(100,sum(SEVERITY_WEIGHT[r['severity']] for r in risks))
    profile = _TYPE_PROFILE[typ]
    return sanitize({'schema_version':'2.0','engine_version':VERSION,'source_text_sha256':text_hash(text),
        'risk_score':score,'risk_level':'高风险' if score>=60 else '中风险' if score>=30 else '低风险',
        'score_note':'规则筛查指标；不代表法律有效性、签约许可或类型清单已核销。',
        'total_risks':len(risks), **{s:sum(r['severity']==s for r in risks) for s in ('high','medium','low')},
        'role':my_role,'review_mode':mode,'contract_type':typ,'type_note':note,'type_candidates':candidates,
        'type_checklist':[{'clause':c,'title':_D_TITLES[c],'points':profile['points'],'status':'pending_review'} for c in profile['d']],
        'fix_warnings':warnings,'key_info':extract_key_info(text),'risks':risks,'penalty_metrics':metrics,
        'clause_reviews':clause_reviews,
        'review_scope':{
            'basis':'送审合同正文最终可见文本（DOCX 正文块；不含未提交附件、页眉页脚、文本框与外部证据）。',
            'included':['权利义务独立审查','违约责任可操作性独立审查'],
            'not_reviewed':['主体资格、授权与审批登记','缔约背景、谈判地位与实际履行','未提交的附件/补充协议/担保合同','Word/WPS 桌面人工目视与逐项接受/拒绝'],
        },
        'reviewed_at':datetime.now().isoformat(timespec='seconds'),'disclaimer':DISCLAIMER})


def render_report(result):
    from report_writer import render_markdown
    return render_markdown(result)


def suggest_action(filename, ctype, high_count, error=''):
    if error:
        return '待人工确认（解析失败）'
    if ctype in ('争议解决类','婚姻家事类') or re.search('借条|欠条|收条|通知书|申请书|回执|辞职',filename):
        return '留档并人工核查（一次性文书，不自动推断无须整改）'
    return '评估补充协议（先确认在履行状态）' if high_count>=2 else '评估到期换版（先确认状态与到期日）'


def batch_scan(directory):
    rows=[]
    for path in sorted(Path(directory).iterdir()):
        if not path.is_file() or path.suffix.lower() not in ('.txt','.md','.docx','.pdf') or re.search('审查报告|审查修订版|审查清洁版',path.stem):
            continue
        try:
            text=parse_any_file(str(path))
            if len(text.strip())<30:
                raise ValueError('文本过短')
            result=analyze(text,mode='risk-only',filename=path.name)
            rows.append([path.name,result['contract_type'],str(result['risk_score']),result['risk_level'],
                         str(result['high']),str(result['medium']),str(result['low']),';'.join(r['id'] for r in result['risks']),
                         suggest_action(path.name,result['contract_type'],result['high']),''])
        except Exception as exc:
            rows.append([path.name,'','','','','','','','待人工确认',str(exc)])
    return sanitize(rows)


def main(argv=None):
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except (AttributeError, ValueError):
        pass
    ap=argparse.ArgumentParser(description='合同规则筛查 3.4.1')
    group=ap.add_mutually_exclusive_group(required=True)
    group.add_argument('--text'); group.add_argument('--file'); group.add_argument('--batch')
    ap.add_argument('--role',default='通用',choices=['甲方','乙方','通用'])
    ap.add_argument('--depth',default='标准',choices=['快速','标准','全面'])
    ap.add_argument('--mode',default='full-fix',choices=['risk-only','full-fix','partial'])
    ap.add_argument('--fix-items'); ap.add_argument('--type',dest='ctype',choices=list(_TYPE_PROFILE))
    ap.add_argument('--clause-library'); ap.add_argument('--revision-plan',help='已完成文本和位置核对的修订计划 JSON')
    ap.add_argument('--emit-docx',action='store_true')
    ap.add_argument('--format',default='json',choices=['json','markdown','md','html','docx'])
    ap.add_argument('--out')
    args=ap.parse_args(argv)
    try:
        if args.batch:
            if not Path(args.batch).is_dir():
                raise ValueError('批量目录不存在')
            if args.emit_docx or args.revision_plan or args.fix_items or args.ctype or args.clause_library or args.depth!='标准' or args.role!='通用' or args.mode!='full-fix' or args.format!='json':
                raise ValueError('批量仅按通用风险筛查；逐份修改请使用 --file')
            target=args.out or str(Path(args.batch)/'存量合同整改台账.csv')
            inputs=[str(p) for p in Path(args.batch).iterdir() if p.is_file()]
            preflight([target],inputs)
            rows=batch_scan(args.batch)
            stream=io.StringIO(newline=''); writer=csv.writer(stream)
            writer.writerow(['文件名','合同类型','评分','风险等级','高风险','中风险','低风险','命中规则','整改动作建议','错误信息'])
            writer.writerows([["'"+v if isinstance(v,str) and v.startswith(('=','+','-','@')) else v for v in row] for row in rows])
            write_text(target,stream.getvalue(),inputs,encoding='utf-8-sig')
            errors=sum(bool(r[-1]) for r in rows)
            print(json.dumps({'success':errors==0,'output':str(Path(target).resolve()),'total':len(rows),'errors':errors},ensure_ascii=False))
            return 1 if errors else 0
        text=args.text if args.text is not None else parse_any_file(args.file)
        if len(text.strip())<30:
            raise ValueError('文本过短，请输入完整合同')
        if args.revision_plan and not args.emit_docx:
            raise ValueError('--revision-plan 需同时使用 --emit-docx')
        if args.emit_docx and (not args.file or Path(args.file).suffix.lower()!='.docx' or args.mode=='risk-only'):
            raise ValueError('写回需要 DOCX 输入且模式为 full-fix/partial')
        inputs=[x for x in (args.file,args.revision_plan,args.clause_library) if x]
        result=analyze(text,args.role,args.depth,args.mode,args.fix_items,args.ctype,Path(args.file).name if args.file else '',args.clause_library)
        if args.file:
            result['source_file_sha256']=file_hash(args.file)
        target=args.out
        if not target and args.format in ('html','docx'):
            target=f"审查报告_{datetime.now().strftime('%Y%m%d_%H%M%S_%f')}.{args.format}"
        output_paths=[target] if target else []
        if args.emit_docx:
            from docx_redliner import version_paths, emit_versions
            directory=str(Path(target).resolve().parent) if target else str(Path(args.file).resolve().parent)
            output_paths.extend(version_paths(args.file,directory))
        preflight(output_paths,inputs)
        import tempfile
        from safe_io import publish_bundle
        with tempfile.TemporaryDirectory(prefix='contract-review-output-') as td:
            staged={}
            if args.emit_docx:
                plan=json.loads(Path(args.revision_plan).read_text(encoding='utf-8-sig')) if args.revision_plan else None
                result['emitted']=emit_versions(args.file,result,td,plan)
                for kind,final in zip(('redline','clean'),version_paths(args.file,directory)):
                    info=result['emitted'][kind]
                    staged[final]=info['path']; info['path']=str(Path(final).resolve())
            if args.format=='json':
                payload=json.dumps({'success':True,'data':result},ensure_ascii=False,indent=2)
            elif not target:
                payload=render_report(result)
            if target:
                temporary=str(Path(td)/('report.'+args.format))
                if args.format=='json':
                    write_text(temporary,payload)
                else:
                    from report_writer import write_report
                    write_report(result,args.format,temporary)
                staged[target]=temporary
            if args.file and file_hash(args.file)!=result['source_file_sha256']:
                raise ValueError('生成期间输入文件发生变化，未发布产物')
            publish_bundle(staged,inputs)
            if not target:
                print(payload)
        if target:
            print(json.dumps({'success':True,'output':str(Path(target).resolve()),'emitted':result.get('emitted')},ensure_ascii=False))
        return 0
    except Exception as exc:
        print(json.dumps(sanitize({'success':False,'error':str(exc)}),ensure_ascii=False))
        return 1


if __name__=='__main__':
    sys.exit(main())
