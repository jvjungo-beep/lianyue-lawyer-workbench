"""Transitional DOCX review interoperability. Does not automate or configure WPS."""
from collections import Counter
from zipfile import ZipFile
from lxml import etree
from docx.oxml.ns import qn

W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
NS = {'w': W}


def configure_review(doc, with_comments):
    """Write explicit enabled flags in CT_Settings order, including false-source cases."""
    settings = doc.settings.element
    # All standard elements preceding revisionView in CT_Settings.
    before = set(('writeProtection view zoom removePersonalInformation removeDateAndTime '
                  'doNotDisplayPageBoundaries displayBackgroundShape printPostScriptOverText '
                  'printFractionalCharacterWidth printFormsData embedTrueTypeFonts embedSystemFonts '
                  'saveSubsetFonts saveFormsData mirrorMargins alignBordersAndEdges '
                  'bordersDoNotSurroundHeader bordersDoNotSurroundFooter gutterAtTop '
                  'hideSpellingErrors hideGrammaticalErrors activeWritingStyle proofState '
                  'formsDesign attachedTemplate linkStyles stylePaneFormatFilter stylePaneSortMethod '
                  'documentType mailMerge').split())
    views = settings.findall(qn('w:revisionView'))
    view = views[0] if views else settings.makeelement(qn('w:revisionView'), {})
    for name in ('revisionView', 'trackRevisions', 'trackChanges'):
        for item in list(settings.findall(qn('w:'+name))):
            settings.remove(item)
    for name, value in {
        'markup': '1' if with_comments else '0',
        'comments': '1' if with_comments else '0',
        'insDel': '1' if with_comments else '0'
    }.items():
        view.set(qn('w:'+name), value)
    tracking = settings.makeelement(qn('w:trackRevisions'), {qn('w:val'): '1' if with_comments else '0'})
    offset = next((i for i,n in enumerate(settings) if n.tag not in {qn('w:'+x) for x in before}),len(settings))
    settings.insert(offset,view); settings.insert(offset+1,tracking)


def add_comment_styles(doc):
    """Define missing legacy comment styles without changing source body styles."""
    from docx.enum.style import WD_STYLE_TYPE
    from docx.shared import Pt
    known = {s.style_id for s in doc.styles}
    for style_id, name, kind in [('CommentText','Comment Text',WD_STYLE_TYPE.PARAGRAPH),
                                  ('CommentReference','Comment Reference',WD_STYLE_TYPE.CHARACTER)]:
        if style_id in known:
            continue
        style = doc.styles.add_style(name,kind)
        style.element.set(qn('w:styleId'),style_id)
        style.font.name='Arial'; style.font.size=Pt(10.5)
        if style_id=='CommentReference': style.font.superscript=True


def validate_review_package(path, new_comment_ids=(), with_comments=True):
    """Fail before publication on broken generated IDs, anchors, styles, visibility or clean-version revisions."""
    errors=[]
    revision_locals={'ins','del','delText','delInstrText','moveFrom','moveTo',
                     'moveFromRangeStart','moveFromRangeEnd','moveToRangeStart','moveToRangeEnd',
                     'customXmlInsRangeStart','customXmlInsRangeEnd','customXmlDelRangeStart','customXmlDelRangeEnd',
                     'customXmlMoveFromRangeStart','customXmlMoveFromRangeEnd',
                     'customXmlMoveToRangeStart','customXmlMoveToRangeEnd',
                     'rPrChange','pPrChange','sectPrChange','tblPrChange','tblPrExChange','tblGridChange',
                     'trPrChange','tcPrChange','numberingChange','cellIns','cellDel','cellMerge'}
    comment_locals={'commentRangeStart','commentRangeEnd','commentReference'}
    with ZipFile(path) as z:
        main=etree.fromstring(z.read('word/document.xml'))
        settings=etree.fromstring(z.read('word/settings.xml'))
        tracks=settings.findall(qn('w:trackRevisions'))
        enabled=lambda v: v is None or v in ('true','1','on')
        if len(tracks)!=1:
            errors.append('修订跟踪设置缺失或重复')
        elif with_comments and not enabled(tracks[0].get(qn('w:val'))):
            errors.append('修订跟踪未启用')
        elif not with_comments and enabled(tracks[0].get(qn('w:val'))):
            errors.append('清洁版不应开启修订跟踪')
        views=settings.findall(qn('w:revisionView'))
        expected_view={'markup':'1' if with_comments else '0','insDel':'1' if with_comments else '0'}
        if len(views)!=1 or any(views[0].get(qn('w:'+k))!=v for k,v in expected_view.items()):
            errors.append('修订显示标记与版本不符')
        if len(views)==1 and views[0].get(qn('w:comments'))!=('1' if with_comments else '0'):
            errors.append('批注显示设置与版本不符')
        rels=etree.fromstring(z.read('word/_rels/document.xml.rels'))
        comment_rels=[r for r in rels if r.get('Type','').endswith('/comments')]
        comments=[]
        if comment_rels:
            from posixpath import normpath
            if len(comment_rels)!=1: errors.append('批注关系重复')
            for r in comment_rels:
                target=r.get('Target','')
                name=target.lstrip('/') if target.startswith('/') else normpath('word/'+target)
                if r.get('TargetMode')=='External' or name not in z.namelist():
                    errors.append('批注关系目标无效'); continue
                comments.extend(etree.fromstring(z.read(name)).findall(qn('w:comment')))
        ids=[c.get(qn('w:id')) for c in comments]
        if len(set(ids))!=len(ids): errors.append('批注ID重复')
        ordered=list(main.iter())
        positions={id(n):i for i,n in enumerate(ordered)}
        for cid in map(str,new_comment_ids):
            if ids.count(cid)!=1: errors.append('新增批注正文缺失: '+cid)
            nodes=[]
            for tag in ('commentRangeStart','commentRangeEnd','commentReference'):
                matches=main.xpath('.//w:'+tag+'[@w:id="'+cid+'"]',namespaces=NS)
                if len(matches)!=1: errors.append('新增批注锚点缺失或重复: '+cid)
                else: nodes.append(matches[0])
            if len(nodes)==3:
                if not positions[id(nodes[0])]<positions[id(nodes[1])]<positions[id(nodes[2])]: errors.append('批注锚点顺序非法: '+cid)
                if any(n.getparent().tag!=qn('w:p') for n in nodes[:2]): errors.append('批注范围必须位于段落层: '+cid)
        if not with_comments:
            residual=set()
            residual_comments=set()
            for name in z.namelist():
                if not name.startswith('word/') or not name.endswith('.xml'):
                    continue
                try:
                    part=etree.fromstring(z.read(name))
                except Exception:
                    continue
                for node in part.iter():
                    if not isinstance(node.tag,str) or not node.tag.startswith('{'+W+'}'):
                        continue
                    local=node.tag.rsplit('}',1)[-1]
                    if local in revision_locals:
                        residual.add(local)
                    elif local in comment_locals:
                        residual_comments.add(local)
            if comments or comment_rels or residual_comments:
                errors.append('清洁版残留批注')
            if residual:
                errors.append('清洁版残留修订痕迹: '+','.join(sorted(residual)))
        revisions=main.xpath('.//w:ins|.//w:del',namespaces=NS)
        stats=Counter(n.tag.rsplit('}',1)[-1] for n in revisions)
    if errors: raise ValueError('DOCX审阅兼容校验失败: '+'；'.join(errors))
    return {'profile':'wps-word-transitional-v1','package_verified':True,'desktop_verified':False,
            'insertions':stats['ins'],'deletions':stats['del'],'comments':len(comments),
            'new_comments':len(list(new_comment_ids)),'tracking_enabled':bool(with_comments)}
