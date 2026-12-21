"""One report content model across Markdown, HTML and DOCX (F09/F10/F15)."""
import html
from datetime import datetime
from pathlib import Path
from privacy import sanitize
from safe_io import write_text, atomic_output

MODE={'risk-only':'仅风险提示','partial':'部分修改','full-fix':'全部修复'}


def _md_risk_block(risks, show_fix=True):
    lines=[]
    for risk in risks:
        lines += [f"### {risk['id']} · {risk['category']}（{risk['severity']}）"]
        lines += ['原文线索：'+str(s) for s in risk.get('matched',[])]
        if risk.get('fix_scope')=='out' and show_fix:
            lines += ['按用户要求保持原文。']
        else:
            lines += ['建议：'+risk.get('recommendation','')]
            if show_fix and risk.get('revised'):
                source=risk.get('revision_source',{})
                lines += ['修订建议来源：'+source.get('kind','未登记')+'；版本 '+source.get('version','')
                          +'；标准条款 '+ '、'.join(source.get('clause_ids',[])),
                          '修订建议全文（尚非实际修改结果）：',risk['revised']]
        lines += ['法律核验状态：'+risk.get('legal_basis','待核验')]
        for source in risk.get('legal_review',{}).get('sources',[]):
            lines += [f"待核对来源：{source['law']}；{source['status']}；快照 {source.get('snapshot_date') or '未收录'}"]
    return lines or ['本区无条目。']


def _md_review_block(reviews):
    lines=[]
    for review in reviews:
        lines += [f"### {review['name']}（{review.get('label','待核验')}）",
                  f"审查结论：{review.get('summary','')}",
                  f"审查分级：{review.get('grade','未审（灰）')}（文本筛查分级；不等同于法律效力结论）"]
        counts=review.get('counts',{})
        if counts:
            lines += ['文本识别记录（句段计数，不作效力结论）：'+ '；'.join(
                f"{party} 权利 {counts['rights'].get(party,0)} 条、义务 {counts['obligations'].get(party,0)} 条"
                for party in counts.get('rights',{}))]
        lines += ['**检查点**']
        for check in review.get('checklist',[]):
            lines += [f"- [{check.get('label',check.get('status',''))}] {check['item']}：{check.get('finding','')}"]
            for item in check.get('evidence',[])[:2]:
                quote = str(item.get('quote','')).replace('\n',' ')
                if quote:
                    lines += [f"  位置：{item.get('location','全文/未定位到具体条款')}；原文：{quote}"]
            if check.get('id') == 'legal_consequence':
                lines += ['  依据状态：待核验（候选法条，不是个案适用结论）。']
        if review.get('scenarios'):
            lines += ['**违约情形走查索引（需结合上下文人工核对；不是逐句自动定论）**']
            for scenario in review['scenarios'][:12]:
                quotes = '；'.join(str(e.get('quote',''))[:180].replace('\n',' ') for e in scenario.get('evidence',[])[:2])
                lines += [f"- {scenario.get('scenario','')}：{quotes}"]
        if review.get('findings'):
            lines += ['**审查发现（需人工处理，均不自动写回）**']
            for finding in review['findings']:
                lines += [f"- [{finding.get('grade',finding.get('severity',''))}] {finding.get('title','')}：{finding.get('problem','')}",
                          f"  标准：{finding.get('standard','全国律协合同审查业务操作指引第6.4、6.5条（通用检查标准）')}",
                          f"  建议：{finding.get('recommendation','')}",
                          '  是否可自动写回：否（独立审查意见，不替代个案修改；需律师核对后另行形成修订计划）。']
        if review.get('limitations'):
            lines += ['**未审查/适用边界**']+['- '+item for item in review['limitations']]
    return lines or ['本区无条目。']


def report_lines(result):
    if isinstance(result, dict) and result.get('review_engine') == 'llm':
        from llm_report_writer import report_lines as llm_report_lines
        return llm_report_lines(result)
    r=sanitize(result)
    mode=r.get('review_mode')
    if mode not in MODE:
        raise ValueError('报告缺少有效修复模式，不默认启用修改 [F10]')
    lines=['# 合同审查底稿','## 一、审查范围',
           '审查立场：'+r.get('role','通用'), '修复模式：'+MODE[mode],
           '合同类型：'+r.get('contract_type','未识别'), '判型依据：'+r.get('type_note',''),
           '审查时间：'+r.get('reviewed_at','')]
    if r.get('role')=='通用':
        lines+=['未指定立场：当前为通用视角。']
    for k,v in r.get('key_info',{}).items():
        if v is not None:
            lines += [f'{k}：{v}']
    independent=[x for x in r.get('risks',[]) if x.get('independent_review')]
    regular=[x for x in r.get('risks',[]) if not x.get('independent_review')]
    lines += ['## 二、规则筛查',f"评分：{r['risk_score']}/100；{r['risk_level']}；命中{r['total_risks']}项（其中独立审查结论 {len(independent)} 项）。",
              r.get('score_note','低分不能作为签约依据。')]
    lines += ['## 三、警告与未执行原因'] + (r.get('fix_warnings') or ['无。'])
    lines+=['## 四、风险与修订建议']
    if mode=='partial':
        lines+=['### 拟修订区']+_md_risk_block([x for x in regular if x.get('fix_scope')=='in'])
        lines+=['### 按要求保留区']+_md_risk_block([x for x in regular if x.get('fix_scope')=='out'])
    else:
        lines+=_md_risk_block(regular,mode!='risk-only')
    if mode=='risk-only':
        lines+=['本报告不提供修订条款；需要时可切换全部修复模式。']
    if r.get('review_scope'):
        lines += ['## 五、审查范围与未审项',
                  '审查基础：'+r['review_scope'].get('basis',''),
                  '已执行：'+'、'.join(r['review_scope'].get('included',[])),
                  '未审（不得默认为无风险）：'+'；'.join(r['review_scope'].get('not_reviewed',[]))]
        review_heading='## 六、独立审查项（必查，不得以规则命中替代）'
        writeback_heading='## 七、实际写回结果'
        manual_heading='## 八、人工核验清单'
    else:
        review_heading='## 五、独立审查项（必查，不得以规则命中替代）'
        writeback_heading='## 六、实际写回结果'
        manual_heading='## 七、人工核验清单'
    lines += [review_heading]
    lines += _md_review_block(r.get('clause_reviews',[])) if r.get('clause_reviews') else ['本报告未附独立审查项；该项属于未审，不能按无风险处理。']
    lines+= [writeback_heading]
    if not r.get('emitted'):
        lines+=['本次未执行 Word 写回；上述内容为底稿和拟议建议。']
    else:
        for kind,info in r['emitted'].items():
            lines += [f"{kind}：替换{info['applied']}处，新增{info['appended']}处；回读校验={info['readback_verified']}。"]
            compat=info.get('compatibility')
            if compat:
                lines += [f"审阅结构校验={compat['package_verified']}；插入修订{compat['insertions']}处，删除修订{compat['deletions']}处，批注{compat['comments']}条。",
                          'WPS/Word桌面显示及交互尚需实测；结构通过不代表软件实测通过。']
            for item in info['skipped']:
                lines += [f"未执行 {item['id']}：{item['reason']}"]
    lines+= [manual_heading,'合法性、公平性、完整性及可操作性均须结合交易逐项核验；规则分数不代替结论。']
    for item in r.get('type_checklist',[]):
        lines += [f"{item['clause']} {item['title']}：{item['points']}（待核验）"]
    lines += [r.get('disclaimer','本工具仅供参考，重大合同请咨询执业律师。')]
    return lines


def render_markdown(result):
    return '\n\n'.join(report_lines(result))+'\n'


def render_html(result):
    blocks=[]
    for line in report_lines(result):
        level=len(line)-len(line.lstrip('#')) if line.startswith('#') else 0
        tag=f'h{level}' if level else 'p'
        text=line[level:].strip() if level else line
        blocks.append(f'<{tag}>'+html.escape(text).replace('\n','<br>')+f'</{tag}>')
    return '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>合同审查底稿</title><style>body{font-family:Microsoft YaHei,sans-serif;max-width:960px;margin:auto;padding:32px;line-height:1.7}h1,h2{color:#24446a}p{white-space:pre-wrap}</style><body>'+''.join(blocks)+'</body></html>'


def render_docx(result,output_path,inputs=()):
    from docx import Document
    from docx.shared import Cm,Pt
    doc=Document()
    sec=doc.sections[0]; sec.page_width=Cm(21); sec.page_height=Cm(29.7)
    sec.top_margin=sec.bottom_margin=Cm(2.4); sec.left_margin=sec.right_margin=Cm(2.5)
    doc.styles['Normal'].font.name='微软雅黑'; doc.styles['Normal'].font.size=Pt(10.5)
    for line in report_lines(result):
        if line.startswith('#'):
            count=len(line)-len(line.lstrip('#'))
            doc.add_heading(line[count:].strip(),min(count,3))
        else:
            doc.add_paragraph(line)
    with atomic_output(output_path,inputs) as temp:
        doc.save(temp)
        Document(temp)
    return str(Path(output_path).resolve())


def write_report(result,fmt,out_path=None,inputs=()):
    if fmt in ('md','markdown') and out_path is None:
        return None
    out_path=out_path or f"审查报告_{datetime.now().strftime('%Y%m%d_%H%M%S_%f')}.{fmt}"
    if fmt=='docx':
        return render_docx(result,out_path,inputs)
    if fmt not in ('md','markdown','html'):
        raise ValueError('未知报告格式')
    return write_text(out_path,render_html(result) if fmt=='html' else render_markdown(result),inputs)
