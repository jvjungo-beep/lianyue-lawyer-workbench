"""Human-readable report for LLM-first reviews; provenance is kept explicit."""
from privacy import sanitize

SEVERITY_LABEL = {'high': '高', 'medium': '中', 'low': '低'}
ACTION_LABEL = {
    'replace': '替换条款（可执行修订）',
    'append': '新增条款（可执行修订）',
    'advice_only': '仅提示/建议（不修改正文）',
    'no_change': '经审查无需修改',
}


def _one_line(value, limit=None):
    text = str(value or '').replace('\r', ' ').replace('\n', ' ').strip()
    if limit and len(text) > limit:
        return text[:limit] + '…'
    return text


def report_lines(result):
    r = sanitize(result)
    reviewer = r.get('reviewer') or {}
    cu = r.get('contract_understanding') or {}
    findings = r.get('findings') or []
    edits = r.get('edits') or []
    questions = r.get('questions') or []
    assumptions = r.get('assumptions') or []
    risks = r.get('risks') or []
    executable = [x for x in risks if x.get('fix_scope') == 'in']
    lines = ['# 合同审查意见底稿（LLM 主审）']
    lines += [
        '> 性质：本底稿由文本模型按照合同审查技能的《LLM 主审协议》自主阅读、分析并起草，属于**待执业律师核验的审查意见草稿**，不是最终法律意见或签约许可。模型给出的法条仅为候选线索，其现行有效性、条号、适用前提与个案适用均未核实。技能脚本只负责正文解析、证据引文与目标定位校验、修订计划、Word 写回与回读；脚本的机械校验不评价条款公平性或法律效力。',
    ]
    lines += ['## 一、审查方式与范围',
              f"- 审查引擎：LLM 主审（{reviewer.get('label', '未标注模型')}）；协议版本 {r.get('review_protocol_version', '')}",
              f"- 审查立场：{r.get('role', '通用')}（模型输出立场：{cu.get('our_role', '未说明')}）",
              f"- 修复模式：{r.get('review_mode', '')}",
              f"- 审查时间：{r.get('reviewed_at', '')}",
              f"- 原件 SHA-256：{r.get('source_file_sha256', '')}",
              f"- 正文文本 SHA-256：{r.get('source_text_sha256', '')}",
              f"- 送审范围：{(r.get('review_scope') or {}).get('basis', '')}",
              '- 模型自主完成的阶段：读懂交易 → 实质审查 → 法律分析（候选） → 起草修订/提出追问 → 自我复核。']
    lines += ['## 二、对交易的理解（模型判断）',
              f"- 合同类型：{cu.get('contract_type', '未说明')}",
              f"- 判型依据：{cu.get('type_reasoning', '未说明')}",
              f"- 交易摘要：{cu.get('summary', '未说明')}",
              f"- 标的与核心商业安排：{cu.get('subject_matter', '未说明')}"]
    parties = cu.get('parties') or []
    if parties:
        lines.append('- 当事人：' + '；'.join(f"{p.get('name', '')}" + (f"（{p['capacity']}）" if p.get('capacity') else '') for p in parties))
    else:
        lines.append('- 当事人：未列明')
    structure = cu.get('performance_structure') or []
    lines.append('- 履行结构：' + ('；'.join(_one_line(x) for x in structure) if structure else '未说明'))
    refs = cu.get('cross_references') or []
    lines.append('- 条款引用/衔接关系：' + ('；'.join(_one_line(x) for x in refs) if refs else '未说明'))
    lines += ['## 三、总体结论（待律师核验）', _one_line(r.get('overall_conclusion')) or '未给出']
    lines.append(f'## 四、实质审查发现（{len(findings)} 项）')
    if not findings:
        lines.append('模型未提出需要列示的问题；这可能是合同对当前立场无实质不利发现，也可能受限于未提交资料，不能直接理解为无风险。')
    for finding in findings:
        fid = finding.get('id', '')
        sev = SEVERITY_LABEL.get(finding.get('severity', ''), finding.get('severity', ''))
        lines.append(f"### {fid} [{sev}] {finding.get('title', '')}")
        lines += [f"- 分类：{finding.get('category', '')}",
                  f"- 处理方式：{ACTION_LABEL.get(finding.get('action', ''), finding.get('action', ''))}",
                  f"- 问题分析：{finding.get('analysis', '')}"]
        ev = finding.get('evidence') or []
        if ev:
            for item in ev:
                lines.append(f"- 原文证据（{item.get('location', '')}，block_id={item.get('block_id', '')}）：「{_one_line(item.get('quote'), 500)}」")
        else:
            lines.append('- 原文证据：无直接引文（缺条款类或整体结构问题；以模型分析为准，待律师核对）')
        lines += [f"- 按现有约定的后果：{finding.get('agreed_consequence') or '模型未单独说明'}",
                  f"- 法定/其他法律后果分析（适用前提未核实）：{finding.get('statutory_analysis') or '模型未单独说明；不等于没有法律后果，待律师分析'}"]
        cands = finding.get('legal_basis_candidates') or []
        if cands:
            lines.append('- 候选法律依据（模型线索，非已核实结论）：' + '；'.join(_one_line(x) for x in cands))
        else:
            lines.append('- 候选法律依据：模型未给出具体法条；法律适用待律师分析')
        lines.append(f"- 建议：{finding.get('recommendation', '')}")
    lines.append(f'## 五、拟修订方案（{len(edits)} 项可执行编辑）')
    if not edits:
        lines.append('模型未提出可自动写回的文字替换或新增条款；这不等于审查失败。如为 advice_only/no_change，请结合第四部分意见与第六部分追问处理。')
    for index, edit in enumerate(edits, 1):
        fid = edit.get('finding_id', '')
        if edit.get('action') == 'replace':
            lines.append(f"### 修订 {index} · 对应 {fid} · 替换条款")
            lines += [f"- 替换目标（block_id={edit.get('block_id', '')}）：「{_one_line(edit.get('target_quote'), 800)}」",
                      f"- 拟替换为：{edit.get('revised', '')}"]
        else:
            lines.append(f"### 修订 {index} · 对应 {fid} · 新增条款")
            hint = _one_line(edit.get('anchor_hint'))
            lines.append(f"- 拟新增内容：{edit.get('revised', '')}")
            if hint:
                lines.append(f"- 模型建议的相邻主题：{hint}（仅供阅读；实际写回位置由工具锚定在签名/签署日期/附属条款说明之前）")
        if edit.get('reason'):
            lines.append(f"- 修订理由：{edit.get('reason')}")
    lines.append(f'## 六、需要追问/补充的事实与商业条件（{len(questions)} 项）')
    if not questions:
        lines.append('模型未提出需要补充的问题；仍请律师核对是否存在未提交的附件、授权与交易背景。')
    for q in questions:
        rel = '、'.join(q.get('related_finding_ids') or []) or '未关联具体发现'
        lines += [f"### {q.get('id', '')} · {q.get('issue', '')}（关联：{rel}）",
                  f"- 需要确认：{q.get('ask', '')}",
                  f"- 影响：{q.get('why_it_matters', '')}"]
    lines.append('## 七、模型自我披露：假设与未审事项')
    if assumptions:
        lines += ['### 模型作出的假设（未经核实）'] + [f'- {a}' for a in assumptions]
    else:
        lines.append('### 模型作出的假设\n- 模型未声明额外假设；这不代表不存在前提假设，交易背景仍待核实。')
    model_nr = r.get('not_reviewed') or []
    lines += ['### 未审/无法确认事项（含工具统一披露）'] + [f'- {x}' for x in model_nr]
    lines += ['以上未审事项不得默认为无风险或已合规。']
    lines += ['## 八、工具核验与实际写回',
              '工具只核验模型引文是否逐字来自原文并唯一、目标是否为完整可编辑句段、修订计划是否冲突、锚点/原件指纹及写回后的回读；不核验模型的法律判断是否正确。']
    emitted = r.get('emitted') or {}
    red = emitted.get('redline') if isinstance(emitted, dict) else None
    clean = emitted.get('clean') if isinstance(emitted, dict) else None
    if red and clean:
        compat = red.get('compatibility') or {}
        lines += [f"- 修订版：替换 {red.get('applied', 0)} 处、新增 {red.get('appended', 0)} 处；自动写回失败/跳过 {len(red.get('skipped') or [])} 项；回读最终可见文本校验={red.get('readback_verified')}",
                  f"- 修订版审阅结构：插入修订 {compat.get('insertions', 0)} 处、删除修订 {compat.get('deletions', 0)} 处、批注 {compat.get('comments', 0)} 条；WPS/Word 桌面实测={compat.get('desktop_verified', False)}",
                  f"- 清洁版（接受全部修订并去除批注）：回读校验={clean.get('readback_verified')}；插入修订 {((clean.get('compatibility') or {}).get('insertions', 0))}、删除修订 {((clean.get('compatibility') or {}).get('deletions', 0))}、批注 {((clean.get('compatibility') or {}).get('comments', 0))}"]
        for item in red.get('skipped') or []:
            lines.append(f"- 未执行 {item.get('id', '')}：{item.get('reason', '')}")
    elif executable:
        lines.append(f'- 模型提出 {len(executable)} 项可执行修订，但本次运行未生成 Word 修订版/清洁版（仅形成底稿建议）。')
    else:
        lines.append('- 模型未提出可执行修订（no revisions to write back），本次不生成修订版/清洁版；只交付审查意见底稿。')
    lines += ['## 九、声明', r.get('disclaimer', '仅供参考，重大合同请咨询执业律师。'),
              '未约定不当然等于没有法律责任；本底稿中的法定后果与候选法条均须由执业律师结合现行法与案件事实核验。']
    return lines


def render_markdown(result):
    return '\n\n'.join(report_lines(result)) + '\n'
