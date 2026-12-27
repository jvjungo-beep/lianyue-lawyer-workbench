"""Human-readable report for LLM-first reviews; methodology outputs and provenance stay explicit."""
from privacy import sanitize

PRIORITY_LABEL = {'red': '红色/阻断', 'orange': '橙色/高', 'yellow': '黄色/中', 'blue': '蓝色/低'}
ACTION_LABEL = {
    'replace': '替换条款（可执行修订）',
    'append': '新增条款（可执行修订）',
    'delete': '删除条款（可执行修订）',
    'advice_only': '仅提示/建议（不修改正文）',
    'no_change': '经审查无需修改',
}
MODULE_LABEL = {'交易主体': '交易主体', '交易内容': '交易内容', '交易方式': '交易方式', '问题处理': '问题处理', '整体': '整体/跨条款'}
NATURE_LABEL = {'legality': '合法性/合规', 'imbalance': '商务失衡', 'clarity': '明确性/可履行', 'structure': '结构性缺陷', 'evidence': '证据/通知/履行管理', 'language': '语言/格式'}
OPINION_LABEL = {'explain': '说明', 'suggest': '建议', 'question': '疑问', 'remind': '提醒', 'warn': '警告'}
LENS_LABEL = {'agreed_vs_statutory': '约定↔法定', 'reality_vs_ideal': '现实↔理想', 'clause_vs_clause': '条款↔条款'}
AXIS_LABEL = {'typicality': '典型/非典型/混合', 'reciprocity': '双务/单务', 'onerousness': '有偿/无偿', 'continuity': '一次性/持续性', 'formality': '要式/非要式/实践', 'standard_terms': '格式/非格式', 'accessory': '主合同/从合同（含预约本约）', 'negotiated': '通用专用/固定填空'}
PURPOSE_LABEL = {'actual_transaction': '用于实际交易', 'decision_reference': '用于决策参考', 'unclear': '未明确（按文本推断，待确认）'}
QUALITY_LABEL = {'business': '营业层面', 'commercial': '商务层面', 'professional': '专业层面', 'expert': '专家层面', 'unclear': '无法判断'}
STEP_LABEL = {'fix_before_signing': '先处理阻断/重大事项，暂不建议按现状签署', 'negotiate': '需要谈判修改', 'sign_with_mitigation': '可通过履约/担保/管理等缓释后签署', 'sign_as_is': '按现有文本可签署（附非重大优化建议）', 'insufficient_information': '信息不足，暂无法给方向'}
ROLE_LABEL = {'primary': '主证据', 'related': '关联条款'}
SELF_REVIEW_LABEL = {'counterparty_perspective': '换成对方', 'adjudicator_perspective': '换成裁判者', 'executor_perspective': '换成履行人员', 'consistency_check': '一致性与形式复核'}


def _one_line(value, *, trim=True):
    text = str(value or '').replace('\r', ' ').replace('\n', ' ')
    return text.strip() if trim else text


def _bool_label(value):
    return '是' if value is True else '否' if value is False else '未核'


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
    lines = ['# 合同审查意见底稿（LLM 主审 · 方法手册整合）']
    lines += [
        '> 性质：本底稿是**内部审查工作底稿**，由文本模型按照合同审查技能的《LLM 主审协议》与方法手册自主阅读、分析并起草，属于**待执业律师核验的审查意见草稿**，不是最终法律意见或签约许可。模型给出的法条、标准仅为候选线索，其现行有效性、条号、适用前提与个案适用均未核实。技能脚本只负责正文解析、证据引文与目标定位校验、修订计划、Word 写回与回读；脚本的机械校验不评价条款公平性或法律效力，也不保证模型结论正确。',
        '> **内部分析与合同修订文本严格分开**：本底稿中的交易目的/交易模式分析、合同地图、八轴定性、四模块/履约链、推理分析、约定与法定后果、风险分级、候选依据、A/B/C 方案、复核、追问与下一步均为律师内部工作成果，**不写入合同修订版或清洁版**。只有第五部分的替换/新增条款文本会进入 DOCX 合同正文；修订版批注仅作定位与来源提示，不复制本底稿分析。',
    ]
    lines += ['## 一、审查方式与范围（内部底稿）',
              f"- 审查引擎：LLM 主审（{reviewer.get('label', '未标注模型')}）；协议版本 {r.get('review_protocol_version', '')}",
              f"- 审查立场：{r.get('role', '通用')}（模型输出立场：{cu.get('our_role', '未说明')}）",
              f"- 修复模式：{r.get('review_mode', '')}",
              f"- 审查尺度：生效 {r.get('effective_scale', '—')}；请求 {(r.get('gate_profile') or {}).get('requested_scale', 'auto')}；模型建议 {(r.get('gate_profile') or {}).get('proposed_scale') or '未给'}",
              f"- 审查时间：{r.get('reviewed_at', '')}",
              f"- 原件 SHA-256：{r.get('source_file_sha256', '')}",
              f"- 正文文本 SHA-256：{r.get('source_text_sha256', '')}",
              f"- 送审范围：{(r.get('review_scope') or {}).get('basis', '')}",
              '- 模型自主完成的阶段：交易定位与合同地图（读懂交易） → 三比对、实质审查与场景推演 → 法律分析与风险分级 → 修订起草/A-B-C 方案或追问 → 三种换位自我复核与总体意见。']
    for trigger in r.get('scale_triggers') or []:
        lines.append(f"  - 尺度依据（{trigger.get('kind')} → {trigger.get('scale')}）：{trigger.get('reason')}")
    applicability = r.get('applicability') or {}
    if applicability.get('basis'):
        lines.append('- **模型建议依据** ' + _one_line(applicability['basis']))
    if applicability.get('characteristics'):
        lines.append('- **合同特征** ' + '、'.join(_one_line(item) for item in applicability['characteristics']))
    gate_profile = r.get('gate_profile') or {}
    if gate_profile:
        active_ids = [g.get('id') for g in gate_profile.get('active_gates') or [] if g.get('id')]
        lines.append(f"- 生效门禁 {len(active_ids)} 项：{'、'.join(active_ids)}；always 硬门禁 {len(gate_profile.get('always_gate_ids') or [])} 项（任何尺度不可关闭）")
    lines += ['## 二、内部报告 · 交易定位与合同地图（不写入合同正文；模型判断待核验）',
              f"- 合同类型：{cu.get('contract_type', '未说明')}",
              f"- 判型依据（含名称与实际给付是否一致）：{cu.get('type_reasoning', '未说明')}",
              f"- 交易目的/使用场景：{cu.get('transaction_purpose', '未说明')}",
              f"- 审查目的：{PURPOSE_LABEL.get(cu.get('review_purpose'), cu.get('review_purpose', '未说明'))}",
              f"- 质量层面：{QUALITY_LABEL.get(cu.get('quality_profile'), cu.get('quality_profile', '未说明'))}",
              f"- 审查深度、我方地位与可改幅度依据：{cu.get('depth_reasoning', '未说明')}",
              f"- 交易摘要：{cu.get('summary', '未说明')}",
              f"- 标的与核心商业安排：{cu.get('subject_matter', '未说明')}"]
    parties = cu.get('parties') or []
    if parties:
        lines.append('- 当事人：' + '；'.join(f"{p.get('name', '')}" + (f"（{p['capacity']}）" if p.get('capacity') else '') for p in parties))
    else:
        lines.append('- 当事人：未列明')
    lines += ['### 八轴定性']
    classification = cu.get('classification') or []
    if classification:
        for item in classification:
            lines.append(f"- {AXIS_LABEL.get(item.get('axis'), item.get('axis', ''))}：{item.get('assessment', '')}")
    else:
        lines.append('- 未提供八轴定性（方法结构缺失）。')
    lines += ['### 四大功能模块']
    functions = cu.get('four_functions') or []
    if functions:
        for item in functions:
            bids = '、'.join(item.get('block_ids') or []) or '无对应块'
            lines.append(f"- {MODULE_LABEL.get(item.get('module'), item.get('module', ''))}（{bids}）：{item.get('assessment', '')}")
            gaps = item.get('gaps') or []
            if gaps:
                lines.append('  - 缺口/风险：' + '；'.join(_one_line(g) for g in gaps))
    else:
        lines.append('- 未提供四模块分析（方法结构缺失）。')
    lines += ['### 履约链（步骤—责任方—时间—动作/标准—证据—失败处理）']
    chain = cu.get('performance_chain') or []
    if chain:
        for index, step in enumerate(chain, 1):
            bids = ('、'.join(step.get('block_ids') or [])) or '未对应具体块'
            lines.append(f"{index}. **{step.get('step', '')}**（{bids}）：责任方 {step.get('actor', '')}；时间/条件 {step.get('timing', '')}；动作/交付 {step.get('action', '')}；标准/交付物 {step.get('standard_or_deliverable', '')}；证据/单据 {step.get('evidence', '')}；失败处理 {step.get('failure_handling', '')}")
    else:
        lines.append('- 未提供履约链。')
    for title, key in [('关键时间轴', 'key_timeline'), ('关键金额链', 'key_amount_chain'), ('附件/文件与优先顺序', 'files_and_precedence'), ('条款引用与交叉关系', 'cross_references'), ('初筛红旗', 'preliminary_red_flags')]:
        values = cu.get(key) or []
        lines.append(f'- {title}：' + ('；'.join(_one_line(x) for x in values) if values else '未列示'))
    step_value = r.get('recommended_next_step', '')
    lines += ['## 三、内部报告 · 总体结论与下一步（不写入合同正文；待律师核验）',
              f"- 结构化下一步：{STEP_LABEL.get(step_value, step_value or '未给出')}（{step_value or '—'}）",
              f"- 总体意见：{_one_line(r.get('overall_conclusion')) or '未给出'}"]
    lines.append(f'## 四、内部报告 · 实质审查发现（{len(findings)} 项问题台账，不写入合同正文）')
    if not findings:
        lines.append('模型未提出需要列示的问题；这可能是合同对当前立场无实质不利发现，也可能受限于未提交资料，不能直接理解为无风险。')
    for finding in findings:
        fid = finding.get('id', '')
        priority = finding.get('priority', '')
        lines.append(f"### {fid} [{PRIORITY_LABEL.get(priority, priority)}] {finding.get('title', '')}")
        lenses = '、'.join(LENS_LABEL.get(x, x) for x in (finding.get('lenses') or []))
        lines += [f"- 分类：{finding.get('category', '')}｜模块：{MODULE_LABEL.get(finding.get('module'), finding.get('module', ''))}｜问题性质：{NATURE_LABEL.get(finding.get('issue_nature'), finding.get('issue_nature', ''))}｜意见类型：{OPINION_LABEL.get(finding.get('opinion_type'), finding.get('opinion_type', ''))}",
                  f"- 比对视角：{lenses or '未标注'}",
                  f"- 处理方式：{ACTION_LABEL.get(finding.get('action', ''), finding.get('action', ''))}"]
        evidence = finding.get('evidence') or []
        if evidence:
            for item in evidence:
                lines.append(f"- {ROLE_LABEL.get(item.get('role'), '证据')}（{item.get('location', '')}，block_id={item.get('block_id', '')}）：「{_one_line(item.get('quote'), trim=False)}」")
        else:
            lines.append('- 原文证据：无直接引文（缺条款类、整体结构或需补充资料；待律师结合正文核对）')
        lines += [f"- 问题分析：{finding.get('analysis', '')}",
                  f"- 按现有约定的后果：{finding.get('agreed_consequence', '')}",
                  f"- 法定/其他法律后果分析（适用前提未核实）：{finding.get('statutory_analysis', '')}"]
        cands = finding.get('legal_basis_candidates') or []
        if cands:
            lines.append('- 候选法律/标准依据（模型线索，非已核实结论）：' + '；'.join(_one_line(x) for x in cands))
        else:
            lines.append('- 候选法律/标准依据：模型未给出具体依据；法律适用待律师分析')
        lines.append(f"- 建议：{finding.get('recommendation', '')}")
        options = finding.get('options') or {}
        if options.get('primary'):
            lines.append(f"- A 争取/首选：{options.get('primary', '')}")
        if options.get('fallback'):
            lines.append(f"- B 可谈/备选：{options.get('fallback', '')}")
        if options.get('bottom_line'):
            lines.append(f"- C 底线/替代缓释：{options.get('bottom_line', '')}")
    lines.append(f'## 五、拟写入合同修订版的条款文本（{len(edits)} 项可执行编辑；仅此部分条款文本进入 DOCX，分析/理由/方案不进入）')
    if not edits:
        lines.append('模型未提出可自动写回的替换、删除或新增条款。如为 advice_only/no_change，请结合第四部分意见、A/B/C 方案与第六部分追问处理。')
    for index, edit in enumerate(edits, 1):
        fid = edit.get('finding_id', '')
        if edit.get('action') == 'replace':
            lines.append(f"### 修订 {index} · 对应 {fid} · 替换条款")
            lines += [f"- 替换目标（block_id={edit.get('block_id', '')}）：「{_one_line(edit.get('target_quote'), trim=False)}」",
                      f"- 拟替换为：{edit.get('revised', '')}"]
        elif edit.get('action') == 'delete':
            lines.append(f"### 修订 {index} · 对应 {fid} · 删除条款")
            lines.append(f"- 删除目标（block_id={edit.get('block_id', '')}）：「{_one_line(edit.get('target_quote'), trim=False)}」")
        else:
            lines.append(f"### 修订 {index} · 对应 {fid} · 新增条款")
            hint = _one_line(edit.get('anchor_hint'))
            lines.append(f"- 拟新增内容：{edit.get('revised', '')}")
            if hint:
                lines.append(f"- 模型建议的相邻主题：{hint}（仅供阅读；实际写回位置由工具锚定在签名/签署日期/附属条款说明之前）")
        if edit.get('reason'):
            lines.append(f"- 修订理由：{edit.get('reason')}")
    lines.append(f'## 六、内部追问 · 需要补充的事实与商业条件（{len(questions)} 项，不写入合同正文）')
    if not questions:
        lines.append('模型未提出需要补充的问题；仍请律师核对是否存在未提交的附件、授权与交易背景。')
    for q in questions:
        rel = '、'.join(q.get('related_finding_ids') or []) or '未关联具体发现'
        lines += [f"### {q.get('id', '')} · {q.get('issue', '')}（关联：{rel}）",
                  f"- 需要确认：{q.get('ask', '')}",
                  f"- 影响：{q.get('why_it_matters', '')}"]
    lines.append('## 七、内部复核 · 三种换位、假设与未审事项（不写入合同正文）')
    sr = r.get('self_review') or {}
    for key in ('counterparty_perspective', 'adjudicator_perspective', 'executor_perspective', 'consistency_check'):
        lines.append(f"- {SELF_REVIEW_LABEL[key]}：{sr.get(key, '未提供')}")
    if assumptions:
        lines += ['### 模型作出的假设（未经核实）'] + [f'- {a}' for a in assumptions]
    else:
        lines.append('### 模型作出的假设\n- 模型未声明额外假设；这不代表不存在前提假设，交易背景仍待核实。')
    model_nr = r.get('not_reviewed') or []
    lines += ['### 未审/无法确认事项（含工具统一披露）'] + [f'- {x}' for x in model_nr]
    lines += ['以上未审事项不得默认为无风险或已合规。']
    lines += ['## 八、工具核验与实际写回（只针对合同修订版/清洁版）',
              '工具只核验模型引文/关联条款是否逐字来自原文并唯一、替换目标是否为完整可编辑句段、修订计划是否冲突、锚点/原件指纹及写回后的回读；不核验模型的法律判断、优先级或方案是否正确。']
    emitted = r.get('emitted') or {}
    red = emitted.get('redline') if isinstance(emitted, dict) else None
    clean = emitted.get('clean') if isinstance(emitted, dict) else None
    if red and clean:
        compat = red.get('compatibility') or {}
        range_label = '替换/删除' if any(e.get('action') == 'delete' for e in edits) else '替换'
        lines += [f"- 修订版：{range_label} {red.get('applied', 0)} 处、新增 {red.get('appended', 0)} 处；自动写回失败/跳过 {len(red.get('skipped') or [])} 项；回读最终可见文本校验={red.get('readback_verified')}",
                  f"- 修订版审阅结构：插入修订 {compat.get('insertions', 0)} 处、删除修订 {compat.get('deletions', 0)} 处、批注 {compat.get('comments', 0)} 条；WPS/Word 桌面实测={compat.get('desktop_verified', False)}",
                  f"- 清洁版（接受全部修订并去除批注）：回读校验={clean.get('readback_verified')}；插入修订 {((clean.get('compatibility') or {}).get('insertions', 0))}、删除修订 {((clean.get('compatibility') or {}).get('deletions', 0))}、批注 {((clean.get('compatibility') or {}).get('comments', 0))}"]
        for item in red.get('skipped') or []:
            lines.append(f"- 未执行 {item.get('id', '')}：{item.get('reason', '')}")
    elif executable:
        lines.append(f'- 模型提出 {len(executable)} 项可执行修订，但本次运行未生成 Word 修订版/清洁版（仅形成底稿建议）。')
    else:
        lines.append('- 模型未提出可执行修订（no revisions to write back），本次不生成修订版/清洁版；只交付审查意见底稿。')
    lines += ['## 九、声明', r.get('disclaimer', '仅供参考，重大合同请咨询执业律师。'),
              '未约定不当然等于没有法律责任；本底稿中的法定后果与候选法条/标准均须由执业律师结合现行法与案件事实核验。清单用于防遗漏，不代替对具体交易的判断。']
    return lines


def render_markdown(result):
    return '\n\n'.join(report_lines(result)) + '\n'
