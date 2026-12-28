"""Evidence and edit targets are separate. No substring guessing (F02/F10/F11)."""
import re
from document_model import SourceVersionMismatch, check_paragraph_break, docx_snapshot, load_docx, text_hash


_PARTY_SIGNATURE = (
    r'(?:甲方|乙方|借款人|贷款人|卖方|买方|出卖人|买受人|出租人|承租人|'
    r'发包人|承包人|发包方|承包方|委托方|受托方|委托人|受托人|采购方|供应方|定作人|承揽人)'
)
_SIGNING = r'(?:签约|签署|签字(?:[或并/]?盖章)?|签名|签章|盖章)'
_HEADING_START = r'(?:^|[\n。！？；;])[ \t]*[（(]?[ \t]*'
_HEADING_END = r'(?=[ \t]*(?:[）)：:。；;\n]|$))'
# Only a section marker can cut off later paragraphs. "以下条款经双方签署后生效" is body text.
_SECTION_TRANSITIONS = [
    re.compile(_HEADING_START + r'以下[为是系]?(?:本合同|本协议)?(?:双方|各方)?' + _SIGNING
               + r'(?:页|区|部分)?(?:[，,][ \t]*无正文)?' + _HEADING_END),
    re.compile(_HEADING_START + _SIGNING + r'(?:页|区)' + _HEADING_END),
    re.compile(_HEADING_START + r'以下无正文(?:[，,]|' + _HEADING_END + ')'),
    re.compile(_HEADING_START + r'以上(?:为|是|系)(?:本合同|本协议)?(?:标准条款|合同正文|正文)(?:部分)?'
               + r'(?:[，,]\s*以下|' + _HEADING_END + ')'),
]
_FIELD_START = r'(?:^|[\n。！？；;])[^\S\n]*'
_FIELD_BOUNDARY = re.compile(_FIELD_START)
_REPRESENTATIVE = r'(?:经办人|法定代表人|授权代表|委托代理人|签署人|签约代表)'
_SEAL_MARK = r'\s*[（(]\s*' + _SIGNING + r'\s*[）)]'
# Match labels independently from their values. A filled-in signature may be
# followed immediately by another field, including a date without a prefix.
_FIELD = re.compile(
    r'(?P<seal>(?:' + _PARTY_SIGNATURE + '|' + _REPRESENTATIVE + ')' + _SEAL_MARK + r'(?:\s*[:：])?)'
    r'|(?P<party>' + _PARTY_SIGNATURE + r'\s*[:：])'
    r'|(?P<date>(?:签署|签订|签约)日期\s*[:：]?\s*)'
    r'|(?P<short_date>日期\s*[:：]?\s*)'
    r'|(?P<detail>(?:(?:签署|签订|签约)地点|' + _REPRESENTATIVE + r')\s*[:：])')
_DATE_VALUE = re.compile(r'(?:\d{4}[-./]\d{1,2}[-./]\d{1,2}|'
                         r'[＿_—\-\s]*(?:\d{4}\s*)?年[＿_—\-\s]*(?:\d{1,2}\s*)?月[＿_—\-\s]*(?:\d{1,2}\s*)?日)')
_FIELD_VALUE = re.compile(r'(?:[^。．.！？；;，,、：:（）()\n]|[（(][^（）()\n]*[）)])+')
_FIELD_GAP = re.compile(r'[＿_—\-\s。．.；;，,、]*')
_ORGANISATION = re.compile(r'(?:公司|企业|事务所|合作社|中心|协会|银行|商行|集团|工厂|学校|医院)$')
_SHORT_NAME = r'[\u3400-\u9fff]{2,4}'
_SIGNER_NAME = re.compile(r'(?:' + _SHORT_NAME + r'|[\u3400-\u9fff]{1,8}(?:[·•][\u3400-\u9fff]{1,8})+'
                          r"|[A-Za-z][A-Za-z'-]*|[甲乙某])")
_SIGNER_TITLE = r'(?:' + _REPRESENTATIVE + r'|(?:授权)?签[署字名约](?:人|代表))'
# Both "指定某人为…签署人" and "指定的…签署人为某人" refer to the
# same role. A document can qualify the role, and a repeated party must
# agree with the party making the appointment.
_APPOINT = r'(?:指定|委托|授权)'
_SIGNER_ROLE = (r'(?:(?:其|本方)的?)?(?:在?(?:本|该|此)份?(?:合同|协议)(?:项下|中)?的?)?'
                r'(?:(?P=party)的?)?' + _SIGNER_TITLE)
_DECLARATION = re.compile(
    r'(?P<party>' + _PARTY_SIGNATURE + r')?'
    r'(?:的?(?:' + _APPOINT + r'的?)?' + _SIGNER_ROLE + r'(?:姓名)?(?:为|系|是|[:：])'
    r'(?P<name>' + _SHORT_NAME + r')'
    # End the name at the first complete linking verb. Greedy matching
    # absorbs the 作 of 作为 into a two- or three-character name.
    r'|' + _APPOINT + r'(?P<appointee>' + _SHORT_NAME + r'?)(?:作为|担任|为)' + _SIGNER_ROLE + r')'
    r'(?=[。．.，,、；;！？\t\n]|$)')
_FINAL_DATE = re.compile(_DATE_VALUE.pattern + r'$')
# The seal can end a condition rather than label a signer: "(签字)即…",
# "(盖章)才…". Identify the relation to the following predicate independently
# of its verb. For ambiguous initials (时、应, etc.) a lone following character
# is also a normal given name. Do not apply this test to organisation names.
_PREDICATE_PREFIX = re.compile(
    r'(?:立即|立刻|随即|随后|当日|当天|[即便就才仍已将亦均须需]|[时应可](?=..))(?=.)')
_CLAUSE_AFTER_SEAL = re.compile(
    r'(?:后|前|之日|方可|不得|不再|(?:合同|协议)?(?:生效|有效|失效|无效)'
    r'|视为|表示|表明|确认|同意|承诺|[有无]权)')
_SIGNATURE_PATTERNS = _SECTION_TRANSITIONS + [
    re.compile(_FIELD_START + _PARTY_SIGNATURE +
               r'\s*(?:[（(][^）)\n]{0,30}[）)])?\s*[:：]'),
    re.compile(_FIELD_START + r'(?:签字|签章|盖章)(?:\s*/\s*(?:签字|签章|盖章))?\s*[:：]'),
]
_CONTACT = re.compile(r'^\s*(?:联系人|联系电话|电话|电子邮箱|通讯地址)\s*[:：]')
_UNCLASSIFIED_FIELD = re.compile(r'^\s*[^:：。！？；;\n]{1,12}[:：][^。！？；;\n]*$')


def _signer_context(blocks):
    """Carry explicit appointments from visible source paragraphs into the signing area."""
    known = frozenset()
    for block in blocks:
        text = re.sub(r'[ 　]+', '', block['text'])
        declared = {(m['party'], m['name'] or m['appointee']) for m in _DECLARATION.finditer(text)}
        if declared:
            known = known | declared
        yield known


def _field_value(label, raw, signers):
    """Validate the entire space between labels, including empty signature lines."""
    value = raw.strip().strip('＿_—-。．.；;，,、').strip()
    # A bare date can close the last filled signature field.
    date = _FINAL_DATE.search(value)
    if date:
        value = value[:date.start()].rstrip(' \t　；;，,、')
    if not value:
        return True
    if not _FIELD_VALUE.fullmatch(value):
        return False
    if label.group().endswith(('：', ':')):
        return True
    # Validate an unlabelled value as a whole. Spacing distinguishes neither
    # a person's name from a company nor a field from a substantive clause.
    compact = re.sub(r'\s+', '', value)
    # A declared name can itself begin with a modal or temporal marker.
    # Match the entire value, never a substring of an obligation. If both
    # the appointment and field specify a party they must agree.
    party = re.match(_PARTY_SIGNATURE, label.group())
    if any(name == compact and (not party or not owner or party[0] == owner) for owner, name in signers):
        return True
    if _CLAUSE_AFTER_SEAL.match(compact):
        return False
    if _ORGANISATION.search(compact):
        return True
    return bool(_SIGNER_NAME.fullmatch(compact) and not _PREDICATE_PREFIX.match(compact))


def _signing_fields(text, signers, *, require_seal=False, include_details=False):
    """Consume a complete sequence of fields in source order, regardless of which comes first."""
    for boundary in _FIELD_BOUNDARY.finditer(text):
        pos = boundary.end()
        kinds = set()
        while pos < len(text):
            label = _FIELD.match(text, pos)
            if not label:
                value = _DATE_VALUE.match(text, pos)
                if not value:
                    break
                kinds.add('date')
                pos = value.end()
            elif label.lastgroup in ('date', 'short_date'):
                kinds.add(label.lastgroup)
                value = _DATE_VALUE.match(text, label.end())
                pos = value.end() if value else label.end()
            else:
                # Do not let a name consume the next seal or treat the words
                # following "乙方（盖章）后应…" as a name.
                following = _FIELD.search(text, label.end())
                end = following.start() if following else len(text)
                if not _field_value(label, text[label.end():end], signers):
                    break
                kinds.add(label.lastgroup)
                pos = end
            pos = _FIELD_GAP.match(text, pos).end()
        if pos != len(text) or not kinds:
            continue
        if 'seal' in kinds or (not require_seal and (include_details or kinds & {'date', 'party'})):
            return boundary
    return None


def _signature_match(text, signers, *, include_details=False):
    candidates = []
    for pattern in _SIGNATURE_PATTERNS:
        candidate = pattern.search(text)
        if candidate:
            candidates.append(candidate)
    fields = _signing_fields(text, signers, include_details=include_details)
    if fields:
        candidates.append(fields)
    return min(candidates, key=lambda item: item.start()) if candidates else None


def _cue_start(text, match):
    """Return the cue itself, excluding the preceding sentence delimiter."""
    start = match.start()
    while start < match.end() and (text[start] in '。！？；;' or text[start].isspace()):
        start += 1
    return start


def find_append_anchor(blocks):
    """Locate the point immediately before the signature/attachment transition.

    Returns an evidence-bound anchor.  If no signature or attachment transition
    exists, the only safe fallback is the very end of the document.
    """
    blocks = [b for b in blocks if b['text'].strip()]
    # Explicit transitions end the main body even when attachments follow.
    end = next((i for i, b in enumerate(blocks)
                if any(p.search(b['text']) for p in _SECTION_TRANSITIONS)), len(blocks) - 1)
    signers = list(_signer_context(blocks[:end + 1]))
    candidate = None
    for index in range(end, -1, -1):
        text = blocks[index]['text']
        match = _signature_match(text, signers[index], include_details=candidate is not None)
        if not match and _CONTACT.match(text):
            continue
        if not match and candidate is None:
            # A short date, place or representative row extends a neighbouring
            # signature area but does not by itself establish one.
            detail = _signing_fields(text, signers[index], include_details=True)
            if detail and not text[:_cue_start(text, detail)].strip():
                continue
        if not match:
            # Do not scan through body clauses looking for bare "甲方："
            # labels in the preamble. A broken signing area is ambiguous.
            if blocks[index].get('in_table'):
                table = blocks[index]['block_id'].split('/', 2)[1]
                if any(b['block_id'].startswith(f'body/{table}/')
                       and _signing_fields(b['text'], signers[i], require_seal=True)
                       for i, b in enumerate(blocks[:index])):
                    raise ValueError('签署表格与正文混排，不能确定追加位置，请核对签署区')
            if ((candidate is not None or _UNCLASSIFIED_FIELD.match(text))
                    and any(_signing_fields(b['text'], signers[i], require_seal=True)
                            for i, b in enumerate(blocks[:index]))):
                raise ValueError('签署区与正文交错，不能确定追加位置，请核对签署区')
            break
        offset = _cue_start(text, match)
        candidate = (index, offset if text[:offset].strip() else 0)
        if candidate[1]:
            break  # Inline signature after the final substantive sentence.
    if candidate is None:
        return {'kind': 'document_end'}
    index, offset = candidate
    block = blocks[index]
    if index == 0 and not offset:
        raise ValueError('签署区前缺少可辨认的正文，不能确定追加位置')
    if block.get('in_table'):
        # The whole top-level table must start here, with no earlier body cells.
        table_path = block['block_id'].split('/', 2)[1]
        if offset or (index and blocks[index-1]['block_id'].startswith(f'body/{table_path}/')):
            raise ValueError('签署表格与正文混排，不能确定追加位置，请核对签署区')
    suffix = block['text'][offset:]
    return {
        'kind': 'before_text',
        'block_id': block['block_id'],
        'offset': offset,
        'text_sha256': block['text_hash'],
        'suffix_sha256': text_hash(suffix),
    }


def build_revision_plan(source, result):
    if result.get('review_mode') not in ('full-fix','partial'):
        raise ValueError('仅风险提示或未指定模式的结果不得写回 [F10]')
    stream, digest = docx_snapshot(source, result if 'source_file_sha256' in result else None)
    _, blocks = load_docx(stream)
    if any(risk.get('fix_scope') == 'in' for risk in result.get('risks', [])):
        # A clean copy would drop the marker without merging, even for an append elsewhere.
        for block in blocks:
            check_paragraph_break(block['element'])
    blocks = [b for b in blocks if b['text'].strip()]
    text = '\n'.join(b['text'] for b in blocks)
    if result.get('source_text_sha256') != text_hash(text):
        raise SourceVersionMismatch('结果与原文文本指纹不匹配，需重新审查 [F02]')
    offsets=[]; start=0
    for b in blocks:
        offsets.append((start,start+len(b['text']),b))
        start+=len(b['text'])+1
    entries=[]
    append_anchor = None
    for risk in result.get('risks',[]):
        if risk.get('fix_scope')!='in':
            continue
        edits=[]
        issues=[]
        revised=risk.get('revised') or ''
        is_delete = risk.get('action') == 'delete'
        if not is_delete and not revised.strip():
            issues.append('修订文本缺失')
        if re.search(r'【[^】]*】|_{2,}',revised):
            issues.append('修订条款含待填写字段')
        if risk.get('manual_only'):
            issues.append('统计、比例或主体关系风险需逐项核对')
        if len(risk.get('standard_clauses',[]))>1:
            issues.append('多条标准条款组合需审核适用范围')
        if risk.get('missing'):
            if append_anchor is None:
                append_anchor = find_append_anchor(blocks)
            edits.append({'action':'append','anchor':append_anchor})
        else:
            for loc in risk.get('evidence_locations',[]):
                a,z=loc.get('start'),loc.get('end')
                if not isinstance(a,int) or not isinstance(z,int) or not 0<=a<z<=len(text) or text_hash(text[a:z])!=loc.get('text_hash'):
                    issues.append('证据区间或指纹无效'); continue
                target=next(((lo,b) for lo,hi,b in offsets if lo<=a<z<=hi),None)
                if not target:
                    issues.append('跨段落证据需要人工定位'); continue
                lo,b=target
                # Independent review notes are read-only findings, not an
                # instruction to preserve an overlapping clause.  They must
                # not silently veto a verified replacement in the edit plan.
                if any(max(a,other['start'])<min(z,other['end']) for r in result.get('risks',[])
                       if r.get('fix_scope')=='out' and not r.get('independent_review')
                       for other in r.get('evidence_locations',[])):
                    issues.append('目标与圈外风险共享句段，需缩小分析单元后再审查')
                # Match a whole sentence; no keyword-to-clause expansion in the writer.
                if (a>lo and text[a-1] not in '。！？；;\n') or (z<lo+len(b['text']) and text[z-1] not in '。！？；;\n'):
                    issues.append('目标不是完整句段'); continue
                if b['in_table']:
                    issues.append('表格内条款需人工处理')
                edits.append({'action':('delete' if is_delete else 'replace'),'block_id':b['block_id'],'start':a-lo,'end':z-lo,
                              'text_sha256':loc['text_hash']})
            if not edits:
                issues.append('没有可验证的编辑目标')
        entries.append({'risk_id':risk['id'],'status':'needs_review' if issues else 'ready',
                        'reasons':issues,'edits':edits,'revised':revised,
                        'revision_source':risk.get('revision_source',{}),'reviewed':False})
    # The preview lists edits, not findings. Range edits are still applied by
    # descending source position in the writer; appends keep this exact order.
    edit_order = {edit['finding_id']: i for i, edit in enumerate(result.get('edits', []))}
    entries.sort(key=lambda entry: edit_order.get(entry['risk_id'], len(edit_order)))
    return {'schema_version':'2.0','source_file_sha256':digest,'source_text_sha256':text_hash(text),
            'review_mode':result['review_mode'],'entries':entries}


def validate_plan(source, result, supplied=None):
    base=build_revision_plan(source,result)
    if supplied is None:
        plan=base
    else:
        if any(supplied.get(k)!=base[k] for k in ('schema_version','source_file_sha256','source_text_sha256','review_mode')):
            raise ValueError('修订计划版本、原文或模式不匹配')
        original={e['risk_id']:e for e in base['entries']}
        selected=supplied.get('entries',[])
        if len({e.get('risk_id') for e in selected})!=len(selected):
            raise ValueError('修订计划含重复风险项')
        # Omitted items remain visible as skipped rather than silently disappearing.
        merged=[]
        for entry in selected:
            if entry.get('risk_id') not in original:
                raise ValueError('修订计划不得引入圈外条目')
            old=original[entry['risk_id']]
            if entry.get('edits')!=old['edits']:
                raise ValueError('编辑目标与证据不一致；修改目标需要重新形成分析结果')
            if entry.get('status')=='ready':
                if any('圈外' in reason or '无效' in reason or '不是完整' in reason for reason in old['reasons']):
                    raise ValueError('计划涉及圈外或无效位置，不能通过 reviewed 覆盖')
                if entry.get('reviewed') is not True:
                    raise ValueError('外部可执行计划须记录 reviewed=true')
                has_delete = any(e.get('action') == 'delete' for e in entry.get('edits', []))
                if (not has_delete and not entry.get('revised','').strip()) or (entry.get('revised') and re.search(r'【[^】]*】|_{2,}', entry['revised'])):
                    raise ValueError('已核对计划仍缺少修订文本或有待填写字段')
                entry={**entry,'revision_source':{**old['revision_source'],'adaptation':'reviewed_plan',
                                                'text_sha256':text_hash(entry['revised'])}}
            merged.append(entry)
        for rid,old in original.items():
            if not any(e['risk_id']==rid for e in selected):
                merged.append({**old,'status':'needs_review','reasons':['未纳入本次已核对计划']})
        plan={**base,'entries':merged}
    # All overlapping edits are withheld, regardless of risk sorting.
    conflicts=set()
    for i,left in enumerate(plan['entries']):
        for right in plan['entries'][i+1:]:
            if left['status']!='ready' or right['status']!='ready':
                continue
            if any(a.get('action') in ('replace','delete') and b.get('action') in ('replace','delete') and a['block_id']==b['block_id']
                   and max(a['start'],b['start'])<min(a['end'],b['end']) for a in left['edits'] for b in right['edits']):
                conflicts.update((left['risk_id'],right['risk_id']))
    for entry in plan['entries']:
        if entry['risk_id'] in conflicts:
            entry['status']='needs_review'
            entry['reasons']=['编辑区间重叠，需合并修订方案']
    return plan
