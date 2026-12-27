#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""DOCX 修订写回器 3.4.1。
基于源文件哈希、段落路径与完整句子区间执行已验证的修订计划；
保留圈外原文，复杂结构或未完成草稿记录为跳过，保存后核对最终可见全文。
修订版包含批注与修订痕迹；清洁版去除所有批注并接受全部修订（最终稿，不含修订痕迹）。
"""
import os
import re
from copy import deepcopy
from datetime import datetime, timezone

from docx import Document
from docx.oxml.ns import qn
from document_model import RunVisibility, check_paragraph_break, deleted_table_item, run_hidden, text_hash, word_local as _w_local

_AUTHOR = "合同审查AI"
_RT_COMMENTS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments"
_CT_COMMENTS = "application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"

_IDS = {"next": 9000}  # w:id 计数器（每次写回从文档已有最大 ID 继续）


def _next_id() -> str:
    _IDS["next"] += 1
    return str(_IDS["next"])


def _iso_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _run_text(r_el) -> str:
    """w:r 元素的可见文本（拼接全部 w:t；w:delText 属于已删内容不拼）。"""
    return "".join(t.text or "" for t in r_el.findall(qn("w:t")))


def _set_run_text(r_el, s: str) -> None:
    """替换 run 的文本：新 w:t 插在原第一个 w:t 的位置（保留 w:br/w:tab 等元素次序，
    避免 append 把文本排到换行/制表符之后）。"""
    ts = r_el.findall(qn("w:t"))
    if ts:
        idx = list(r_el).index(ts[0])
        for t in ts:
            r_el.remove(t)
        t = r_el.makeelement(qn("w:t"), {})
        t.text = s
        t.set(qn("xml:space"), "preserve")
        r_el.insert(idx, t)
    else:
        t = r_el.makeelement(qn("w:t"), {})
        t.text = s
        t.set(qn("xml:space"), "preserve")
        r_el.append(t)


def _para_spans(para):
    """段落直接子级 w:r 的文本区间：返回 (runs, full_text, [(run, start, end)])。
    只统计直接子级 runs —— w:ins/w:del 内的 run 不在内，天然避免对已处理区域重复写回。"""
    runs = para._p.findall(qn("w:r"))
    full, spans, pos = [], [], 0
    for r in runs:
        t = _run_text(r)
        spans.append((r, pos, pos + len(t)))
        full.append(t)
        pos += len(t)
    return runs, "".join(full), spans




def _align_run_boundary(para, start: int, end: int):
    """对齐段落 runs 与 [start,end) 的边界（跨界 run 拆分）。
    返回恰好覆盖 [start,end) 的 runs 列表（文档序）。
    算法：对每个与目标区间相交的 run，按区间交集 [lo,hi) 拆出两侧保留段，
    run 本身文本截为交集部分；合并各 run 交集即恰好覆盖 [start,end)。"""
    _, full, spans = _para_spans(para)
    if end > len(full) or start >= end:
        return []
    result = []
    for r, s, e in spans:
        if e <= start or s >= end:
            continue  # 不相交
        lo, hi = max(s, start), min(e, end)
        if lo > s:                      # 头部保留段 [s,lo)：deepcopy 须在改 r 之前
            head = deepcopy(r)
            _set_run_text(head, full[s:lo])
            _set_run_text(r, full[lo:e])
            r.addprevious(head)
        if hi < e:                      # 尾部保留段 [hi,e)
            tail = deepcopy(r)
            _set_run_text(tail, full[hi:e])
            _set_run_text(r, full[lo:hi])
            r.addnext(tail)
        result.append(r)
    return result




def _make_ins_run(template_r_el, text: str):
    """新 w:r：继承模板 run 的 rPr（保持原格式），文本用 w:t。"""
    new_r = template_r_el.makeelement(qn("w:r"), {})
    rpr = template_r_el.find(qn("w:rPr"))
    if rpr is not None:
        new_r.append(deepcopy(rpr))
    t = new_r.makeelement(qn("w:t"), {})
    t.text = text
    t.set(qn("xml:space"), "preserve")
    new_r.append(t)
    return new_r


def _wrap_del_and_ins(para, covered_runs, new_text):
    """把覆盖 runs 包进 w:del（w:t→w:delText），后插 w:ins（new_text）。
    返回 ins 元素（供批注锚点用）。"""
    p = para._p
    date = _iso_now()
    del_el = p.makeelement(qn("w:del"), {})
    del_el.set(qn("w:id"), _next_id())
    del_el.set(qn("w:author"), _AUTHOR)
    del_el.set(qn("w:date"), date)
    first = covered_runs[0]
    first.addprevious(del_el)
    for r in covered_runs:
        for t in r.findall(qn("w:t")):
            t.tag = qn("w:delText")
        del_el.append(r)  # move：从段落移入 w:del
    ins_el = p.makeelement(qn("w:ins"), {})
    ins_el.set(qn("w:id"), _next_id())
    ins_el.set(qn("w:author"), _AUTHOR)
    ins_el.set(qn("w:date"), date)
    del_el.addnext(ins_el)
    ins_el.append(_make_ins_run(first, new_text))
    return ins_el


def _wrap_del_only(para, covered_runs):
    """Wrap covered runs in a tracked deletion only; used by the delete action."""
    p = para._p
    date = _iso_now()
    del_el = p.makeelement(qn('w:del'), {})
    del_el.set(qn('w:id'), _next_id())
    del_el.set(qn('w:author'), _AUTHOR)
    del_el.set(qn('w:date'), date)
    first = covered_runs[0]
    first.addprevious(del_el)
    for r in covered_runs:
        for t in r.findall(qn('w:t')):
            t.tag = qn('w:delText')
        del_el.append(r)
    return del_el


def _mark_comment(ins_el, cid: int, include_previous_deleted: bool = True):
    """Anchor the whole replacement (deletion + insertion), outside tracked content.
    Both accepted and rejected views then retain a nonempty comment target.
    """
    p = ins_el.getparent()
    crs = p.makeelement(qn("w:commentRangeStart"), {})
    crs.set(qn("w:id"), str(cid))
    previous=ins_el.getprevious()
    start=previous if include_previous_deleted and previous is not None and previous.tag==qn('w:del') else ins_el
    start.addprevious(crs)
    cre = p.makeelement(qn("w:commentRangeEnd"), {})
    cre.set(qn("w:id"), str(cid))
    ins_el.addnext(cre)
    ref_r = p.makeelement(qn("w:r"), {})
    rpr=ref_r.makeelement(qn('w:rPr'), {})
    rstyle=rpr.makeelement(qn('w:rStyle'), {qn('w:val'):'CommentReference'})
    rpr.append(rstyle); ref_r.append(rpr)
    ref = ref_r.makeelement(qn("w:commentReference"), {})
    ref.set(qn("w:id"), str(cid))
    ref_r.append(ref)
    cre.addnext(ref_r)


def _comment_xml(comment_id: int, body: str, date: str) -> str:
    from xml.sax.saxutils import escape
    paras = "".join(
        f'<w:p><w:pPr><w:pStyle w:val="CommentText"/></w:pPr>'
        f'<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="宋体"/>'
        f'<w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr>'
        f'<w:t xml:space="preserve">{escape(line)}</w:t></w:r></w:p>'
        for line in body.split("\n") if line
    )
    return (f'<w:comment w:id="{comment_id}" w:author="{_AUTHOR}" w:date="{date}" '
            f'w:initials="审">{paras}</w:comment>')


def _add_comments(doc, comments):
    """把 [(id, text)] 写入 comments part：已有 part 则追加，否则新建。
    注意：python-docx 加载后的 CommentsPart 是 XmlPart 子类，blob property 走
    element 序列化（赋 _blob 无效），必须操作其 element 追加子元素。"""
    from lxml import etree
    date = _iso_now()
    parts_xml = "".join(_comment_xml(cid, text, date) for cid, text in comments)
    if not parts_xml:
        return
    from wps_compat import add_comment_styles
    add_comment_styles(doc)
    wrapper = etree.fromstring(
        '<w:root xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
        f'{parts_xml}</w:root>')
    existing = [rel.target_part for rel in doc.part.rels.values() if rel.reltype == _RT_COMMENTS]
    if existing:
        part = existing[0]
        elem = getattr(part, "element", None)
        if elem is not None:
            for frag in wrapper:
                elem.append(frag)
        else:
            root = etree.fromstring(part.blob)
            for frag in wrapper:
                root.append(frag)
            part._blob = etree.tostring(root, xml_declaration=True,
                                        encoding="UTF-8", standalone=True)
        return
    xml = ('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
           '<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
           f'{parts_xml}</w:comments>')
    from docx.opc.part import Part
    from docx.opc.packuri import PackURI
    part = Part(PackURI("/word/comments.xml"), _CT_COMMENTS,
                xml.encode("utf-8"), doc.part.package)
    doc.part.relate_to(part, _RT_COMMENTS)




def _comment_body(risk, action: str) -> str:
    cl = "、".join(risk.get("clause") or [])
    head = f"【{risk.get('category', '')}】" + (f"（参考标准条款库 {cl}）" if cl else "")
    if risk.get('origin') == 'llm':
        title = risk.get('title') or ''
        if title:
            head = f"【LLM审查建议 · {risk.get('category', '')}】{title}"
        # 合同修订版只写修订条款；方法论分析、理由、风险分级、法条候选、A/B/C 方案
        # 属于内部审查底稿，不复制进 DOCX。批注仅作定位与来源提示。
        return "\n".join([head,
                          f"处理：{action}",
                          "提示：本修订文本是模型审查建议稿，不是已核验的法律意见；请执业律师核验后决定接受或拒绝。",
                          "交易目的、审查理由、约定与法定分析、风险分级、候选依据、A/B/C 方案及待确认问题均在独立《审查底稿》中，不写入合同正文。"])
    note = "提示：修订以引擎规则为底稿，请结合交易背景人工复核。"
    return "\n".join([head,
                      f"处理：{action}",
                      f"建议：{risk.get('recommendation', '')}",
                      f"依据／法律核验状态：{risk.get('legal_basis', '')}",
                      note])


def _existing_max_comment_id(doc):
    """文档已有 comments part 时返回现有最大批注 id（数字型），否则 None。
    用于避免新批注 id 与原文档批注冲突（Word 批注错乱）。"""
    from lxml import etree
    for rel in doc.part.rels.values():
        if rel.reltype == _RT_COMMENTS:
            try:
                root = etree.fromstring(rel.target_part.blob)
                ids = [int(c.get(qn("w:id"))) for c in root.findall(qn("w:comment"))
                       if (c.get(qn("w:id")) or "").isdigit()]
                return max(ids) if ids else None
            except Exception:
                return None
    return None


def _ensure_track_changes(doc, with_comments=True):
    from wps_compat import configure_review
    configure_review(doc,with_comments)


def _word_xml_roots(doc):
    """Yield (root, generic_part) for every WordprocessingML XML part in the package.

    python-docx exposes .element only for the parts it knows (main document, headers,
    footers, settings, numbering ...). Footnotes, endnotes and glossary documents are
    loaded as generic Part blobs; parse those here so that clean-version acceptance
    covers every story part, and commit mutations back through generic_part.
    """
    from lxml import etree
    seen, seen_roots = set(), set()
    for part in [doc.part, *doc.part.package.parts]:
        if id(part) in seen:
            continue
        seen.add(id(part))
        element = getattr(part, 'element', None)
        if element is not None:
            if id(element) in seen_roots:
                continue
            seen_roots.add(id(element))
            yield element, None
            continue
        if not str(getattr(part, 'partname', '')).lower().endswith('.xml'):
            continue
        blob = getattr(part, 'blob', None)
        if not isinstance(blob, (bytes, bytearray)) or not blob:
            continue
        try:
            root = etree.fromstring(bytes(blob))
        except Exception:
            continue
        if not _w_local(root):
            continue
        yield root, part


def _commit_generic_xml(part, root):
    """Write an accepted revisions tree back into a generic python-docx Part blob."""
    from lxml import etree
    part._blob = etree.tostring(root, xml_declaration=True, encoding='UTF-8', standalone=True)


def _remove_comments(doc):
    """Remove anchors and standard/extended comment relationships from all XML parts."""
    for element, part in list(_word_xml_roots(doc)):
        changed = False
        for node in list(element.iter()):
            if _w_local(node) in ('commentRangeStart','commentRangeEnd','commentReference') and node.getparent() is not None:
                node.getparent().remove(node)
                changed = True
        if changed and part is not None:
            _commit_generic_xml(part, element)
    for part in list(doc.part.package.parts):
        for key,rel in list(part.rels.items()):
            if 'comment' in rel.reltype.rsplit('/',1)[-1].lower():
                part.drop_rel(key)


_REVISION_UNWRAP_TAGS = {'ins', 'moveTo', 'customXmlIns'}
_REVISION_REMOVE_TAGS = {
    'del', 'delText', 'delInstrText', 'moveFrom', 'customXmlDel',
    'moveFromRangeStart', 'moveFromRangeEnd', 'moveToRangeStart', 'moveToRangeEnd',
    'customXmlInsRangeStart', 'customXmlInsRangeEnd', 'customXmlDelRangeStart', 'customXmlDelRangeEnd',
    'customXmlMoveFromRangeStart', 'customXmlMoveFromRangeEnd',
    'customXmlMoveToRangeStart', 'customXmlMoveToRangeEnd',
    'rPrChange', 'pPrChange', 'sectPrChange', 'tblPrChange', 'tblPrExChange', 'tblGridChange',
    'trPrChange', 'tcPrChange', 'numberingChange',
    'cellIns', 'cellDel', 'cellMerge'
}


def _accept_revisions_in_root(root):
    """Accept all tracked revisions inside one XML root (main document, header/footer, etc.).

    Accepting a deletion removes its content; accepting an insertion/move-to unwraps its
    children into the surrounding paragraph. Property-change history is dropped while
    the current (outer) properties remain. Tracked-deleted table rows/cells are removed.
    """
    # Apply the same final view as the prompt before generic marker removal.
    for el in list(root.iter()):
        if deleted_table_item(el) and el.getparent() is not None:
            el.getparent().remove(el)

    # Document-order pass: unwrap kept content, remove deleted content / change history / markers.
    for el in list(root.iter()):
        if el.getparent() is None:
            continue
        name = _w_local(el)
        if name == 'p' and root in el.iterancestors():
            # Includes story parts outside the main body. Skip already discarded ancestors.
            check_paragraph_break(el)
        elif name in _REVISION_UNWRAP_TAGS:
            parent = el.getparent()
            index = parent.index(el)
            for child in list(el):
                parent.insert(index, child)
                index += 1
            parent.remove(el)
        elif name in _REVISION_REMOVE_TAGS:
            el.getparent().remove(el)


def _accept_all_revisions(doc):
    """Accept revisions in the main document and every XML story part (headers/footers/notes)."""
    from lxml import etree
    for root, part in list(_word_xml_roots(doc)):
        before = etree.tostring(root) if part is not None else None
        _accept_revisions_in_root(root)
        if part is not None and etree.tostring(root) != before:
            _commit_generic_xml(part, root)


def _plain_text_run(run):
    # Both range edits and splits use physical run offsets. Hidden runs would shift them.
    # Copying rPrChange would assign the previous author's revision to new text.
    return (run.tag == qn('w:r') and not run_hidden(run)
            and run.find(qn('w:rPr') + '/' + qn('w:rPrChange')) is None
            and all(child.tag in (qn('w:rPr'), qn('w:t')) for child in run))


def _editable(block):
    """Only direct, plain text runs. Complex content is never split or duplicated."""
    return not block['in_table'] and not block.get('has_hidden_runs') and all(
        child.tag == qn('w:pPr') or _plain_text_run(child) for child in block['element'])


def _split_paragraph_at(paragraph, offset):
    """Split a plain signature paragraph at a visible-text offset.

    The prefix remains in the original paragraph (and therefore keeps its
    block id for replace edits); the suffix and formatting properties move to
    a new following paragraph.  Complex paragraphs are refused rather than
    guessed at, so a signature can never be silently displaced.
    """
    p = paragraph._p
    if isinstance(offset, int) and offset == 0:
        return p  # The validated anchor is before the entire paragraph. No split is needed.
    children = [c for c in p if c.tag != qn('w:pPr')]
    if RunVisibility(paragraph.part.document).hidden_runs(p) or not all(_plain_text_run(c) for c in children):
        raise ValueError('追加锚点所在的签名段落含复杂格式，不能安全拆分，未发布文件')
    full = ''.join(_run_text(c) for c in children)
    if not isinstance(offset, int) or not 0 <= offset <= len(full):
        raise ValueError('追加锚点偏移无效，未发布文件')
    if offset == len(full):
        return None  # insert after the paragraph
    pos, cut_index, cut_inside = 0, None, None
    for index, run in enumerate(children):
        text = _run_text(run)
        if pos < offset < pos + len(text):
            cut_index, cut_inside = index, offset - pos
            break
        if offset == pos:
            cut_index = index
            break
        pos += len(text)
    if cut_index is None:
        if offset == len(full):
            cut_index = len(children)
        else:
            raise ValueError('追加锚点未落在文本边界，未发布文件')
    tail = None
    moved = []
    if cut_inside is not None:
        run = children[cut_index]
        tail = deepcopy(run)
        _set_run_text(tail, _run_text(run)[cut_inside:])
        _set_run_text(run, _run_text(run)[:cut_inside])
        moved.extend(children[cut_index + 1:])
    else:
        moved.extend(children[cut_index:])
    new_p = p.makeelement(qn('w:p'), {})
    ppr = p.find(qn('w:pPr'))
    if ppr is not None:
        # The original paragraph mark (including its formatting history and
        # any section break) still terminates the suffix. The new mark after
        # the prefix inherits current formatting, never prior revisions.
        current = deepcopy(ppr)
        for section in current.findall(qn('w:sectPr')):
            current.remove(section)
        _accept_revisions_in_root(current)
        p.replace(ppr, current)
        new_p.append(ppr)
    if tail is not None:
        new_p.append(tail)
    for child in moved:
        p.remove(child)
        new_p.append(child)
    p.addnext(new_p)
    return new_p


def _anchor_state(anchor, by_id):
    if not isinstance(anchor, dict) or anchor.get('kind') not in ('before_text', 'document_end'):
        raise ValueError('追加编辑缺少有效锚点，未发布文件')
    if anchor['kind'] == 'document_end':
        return None
    block = by_id.get(anchor.get('block_id'))
    if block is None or text_hash(block['text']) != anchor.get('text_sha256'):
        raise ValueError('追加锚点的原文指纹不匹配，未发布文件')
    offset = anchor.get('offset')
    if not isinstance(offset, int) or not 0 <= offset <= len(block['text']):
        raise ValueError('追加锚点偏移无效，未发布文件')
    if text_hash(block['text'][offset:]) != anchor.get('suffix_sha256'):
        raise ValueError('追加锚点的签名区指纹不匹配，未发布文件')
    return block


def redline(source_docx, result, out_path, with_comments=True, plan=None):
    from pathlib import Path
    from docx.text.paragraph import Paragraph
    from document_model import SourceVersionMismatch, docx_blocks, docx_snapshot, file_hash, visible_text, text_hash
    from revision_plan import validate_plan
    from safe_io import atomic_output, check_output
    from privacy import sanitize
    check_output(out_path,[source_docx])
    plan=validate_plan(source_docx,result,plan)
    stream, source_digest = docx_snapshot(source_docx, plan)
    doc=Document(stream)
    blocks=docx_blocks(doc)
    by_id={b['block_id']:b for b in blocks}
    # Allocate document-wide IDs from observed values, not a guessed starting number.
    numeric=[int(n.get(qn('w:id'))) for n in doc.element.iter() if (n.get(qn('w:id')) or '').isdigit()]
    _IDS['next']=max(numeric+[9000])
    cid=(_existing_max_comment_id(doc) or 0)+1
    comments=[]; skipped=[]; ready=[]
    risks={r['id']:r for r in result.get('risks',[])}
    for entry in plan['entries']:
        reason=list(entry.get('reasons',[])) if entry.get('status')!='ready' else []
        has_delete = any(e.get('action')=='delete' for e in entry.get('edits',[]))
        if not has_delete and not entry.get('revised','').strip():
            reason.append('修订文本缺失 [F11]')
        for edit in entry.get('edits',[]):
            if edit['action'] in ('replace','delete'):
                block=by_id.get(edit['block_id'])
                if block is None or not _editable(block):
                    reason.append('表格、已有修订、批注或复杂格式目标需人工处理')
                elif text_hash(block['text'][edit['start']:edit['end']])!=edit['text_sha256']:
                    reason.append('目标指纹不匹配')
        if not entry.get('edits'):
            reason.append('编辑目标缺失')
        if reason:
            skipped.append({'id':entry['risk_id'],'category':risks[entry['risk_id']]['category'],
                            'reason':'；'.join(dict.fromkeys(reason))})
        else:
            ready.append(entry)
    replacements=[]; additions=[]; deletions=[]
    for entry in ready:
        for edit in entry['edits']:
            if edit['action']=='append': additions.append((entry,edit))
            elif edit['action']=='delete': deletions.append((entry,edit))
            else: replacements.append((entry,edit))
    append_records=[]
    for entry, edit in additions:
        anchor=deepcopy(edit.get('anchor'))
        _anchor_state(anchor, by_id)
        append_records.append({'entry':entry,'anchor':anchor,'offset':anchor.get('offset',0)})
    groups={}
    for index,record in enumerate(append_records):
        anchor=record['anchor']
        key=(anchor.get('kind'),anchor.get('block_id'),anchor.get('offset'))
        groups.setdefault(key,[]).append(index)
    by_block={}
    for record in append_records:
        anchor=record['anchor']
        if anchor.get('kind')=='before_text':
            by_block.setdefault(anchor.get('block_id'),set()).add(anchor.get('offset'))
    if any(len(offsets)>1 for offsets in by_block.values()):
        raise ValueError('同一段落出现多个不同追加锚点，需先合并修订计划，未发布文件')
    successors={}
    # Split before applying replacements: a signature may share a paragraph
    # with the body (PDF/HTML-to-DOCX samples often do), and after replacement
    # that paragraph contains w:ins/w:del wrappers that cannot be safely cut.
    for key,indices in groups.items():
        anchor=append_records[indices[0]]['anchor']
        if anchor.get('kind')!='before_text':
            continue
        block=by_id[anchor['block_id']]
        offset=anchor['offset']
        if block['in_table']:
            successor = next(block['element'].iterancestors(qn('w:tbl')), None)
            if offset or successor is None or successor.getparent() is not doc.element.body:
                raise ValueError('签署表格不在正文一级，不能安全追加条款，未发布文件')
        elif block['element'].getparent() is not doc.element.body:
            raise ValueError('签署段落不在正文一级，不能安全追加条款，未发布文件')
        else:
            successor=_split_paragraph_at(Paragraph(block['element'],doc._body),offset)
        if successor is None:
            successor=block['element'].getnext()
        successors[key]=successor
    for entry,edit in sorted(replacements+deletions,key=lambda x:(x[1]['block_id'],x[1]['start']),reverse=True):
        block=by_id[edit['block_id']]
        para=Paragraph(block['element'],doc._body)
        covered=_align_run_boundary(para,edit['start'],edit['end'])
        if not covered or text_hash(''.join(_run_text(run) for run in covered)) != edit['text_sha256']:
            raise ValueError('编辑边界对齐失败或待删除原文指纹不匹配，未发布文件')
        if edit['action']=='delete':
            deleted=_wrap_del_only(para,covered)
            if with_comments:
                _mark_comment(deleted,cid,False)
                comments.append((cid,_comment_body(risks[entry['risk_id']],'已删除该句段')))
                cid+=1
        else:
            inserted=_wrap_del_and_ins(para,covered,entry['revised'])
            if with_comments:
                _mark_comment(inserted,cid)
                comments.append((cid,_comment_body(risks[entry['risk_id']],'已按完整句段修改')))
                cid+=1
    visibility = RunVisibility(doc) if groups else None
    for key,indices in groups.items():
        anchor=append_records[indices[0]]['anchor']
        successor=successors.get(key)
        for index in indices:
            entry=append_records[index]['entry']
            p=doc.add_paragraph(); run=p.add_run(entry['revised'])
            if visibility.hidden_runs(p._p):
                run.font.hidden = False  # A hidden default must not conceal a new clause.
            ins=p._p.makeelement(qn('w:ins'),{})
            for name,val in [('id',_next_id()),('author',_AUTHOR),('date',_iso_now())]:
                ins.set(qn('w:'+name),val)
            run._r.addprevious(ins); ins.append(run._r)
            if successor is not None:
                successor.addprevious(p._p)
            if with_comments:
                _mark_comment(ins,cid)
                action='在签名/附件说明前新增' if anchor.get('kind')=='before_text' else '文末新增'
                comments.append((cid,_comment_body(risks[entry['risk_id']],action)))
                cid+=1
    if with_comments:
        _add_comments(doc,comments)
    else:
        _remove_comments(doc)
        # 清洁版是终稿：在修订版基础上接受全部修订（含源文档已有修订），再保存。
        _accept_all_revisions(doc)
    _ensure_track_changes(doc,with_comments)
    # Compute the expected final view after replacements, anchored insertions
    # and (for the clean copy) acceptance.  A pre-edit block list no longer works:
    # appends may sit before signatures or after structural revision acceptance.
    expected_text='\n'.join(b['text'] for b in docx_blocks(doc) if b['text'].strip())
    with atomic_output(out_path,[source_docx]) as temporary:
        doc.save(temporary)
        check=Document(temporary)
        actual='\n'.join(b['text'] for b in docx_blocks(check) if b['text'].strip())
        if actual!=expected_text:
            raise ValueError('写回回读文本不匹配，未发布文件 [F03]')
        from wps_compat import validate_review_package
        compatibility=validate_review_package(temporary,[cid for cid,_ in comments],with_comments)
        if file_hash(source_docx)!=source_digest:
            raise SourceVersionMismatch('源文件在写回期间被更改，未发布文件')
    return sanitize({'path':str(Path(out_path).resolve()),'applied':len(replacements)+len(deletions),'appended':len(additions),
                     'skipped':skipped,'source_sha256':source_digest,'output_sha256':file_hash(out_path),
                     'readback_verified':True,'compatibility':compatibility,'plan':plan})


def version_paths(source_docx,out_dir=None):
    from pathlib import Path
    source=Path(source_docx).resolve()
    directory=Path(out_dir).resolve() if out_dir else source.parent
    # Keep the suffix and drop only a partial final UTF-8 character at the byte limit.
    stem = source.stem.encode('utf-8')
    return [str(directory / (stem[:255 - len(suffix.encode('utf-8'))].decode('utf-8', 'ignore') + suffix))
            for suffix in ('_审查修订版.docx', '_审查清洁版.docx')]


def emit_versions(source_docx,result,out_dir=None,plan=None):
    from safe_io import preflight
    paths=version_paths(source_docx,out_dir)
    preflight(paths,[source_docx])
    # Stage both documents before publishing either. Exclusive links never replace prior outputs.
    import tempfile
    from pathlib import Path
    with tempfile.TemporaryDirectory(prefix='contract-review-') as td:
        staged = [Path(td) / 'red.docx', Path(td) / 'clean.docx']
        red=redline(source_docx,result,str(staged[0]),True,plan)
        clean=redline(source_docx,result,str(staged[1]),False,plan)
        from safe_io import atomic_output
        import shutil
        published=[]
        try:
            for info,target,source in zip((red,clean),paths,staged):
                with atomic_output(target,[source_docx]) as temp:
                    # info.path is for display and an ancestor may have been masked.
                    shutil.copyfile(source,temp)
                published.append((target,info['output_sha256']))
                info['path']=str(Path(target).resolve())
        except Exception:
            from document_model import file_hash
            # Only roll back artifacts created by this call and unchanged since publication.
            for path,digest in published:
                if Path(path).is_file() and file_hash(path)==digest:
                    Path(path).unlink()
            raise
    return {'redline':red,'clean':clean}
