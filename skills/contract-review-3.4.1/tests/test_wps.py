"""WPS interoperability regressions; XML checks are not a desktop application test."""
import sys
import tempfile
import unittest
import zipfile
from pathlib import Path
from copy import deepcopy
from zipfile import ZipFile
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
from docx import Document
from docx.oxml.ns import qn
from docx.oxml import OxmlElement
from lxml import etree
import docx_redliner as dr
from file_parser import parse_any_file
from risk_engine import analyze
from wps_compat import configure_review,validate_review_package,NS


class WPS(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(); self.root=Path(self.tmp.name)
        self.src=self.root/'source.docx'
        d=Document(); d.add_paragraph('乙方对任何损失概不负责。'); d.add_paragraph('保留内容。'); d.save(self.src)

    def tearDown(self): self.tmp.cleanup()

    def write(self,comments=True):
        r=analyze(parse_any_file(str(self.src)),mode='partial',fix_items='excessive_exemption')
        return dr.redline(str(self.src),r,str(self.root/'out.docx'),comments)

    def xml(self,path,part):
        with ZipFile(path) as z: return etree.fromstring(z.read('word/'+part+'.xml'))

    def test_disabled_tracking_and_hidden_view_repaired(self):
        d=Document(self.src); se=d.settings.element
        se.append(se.makeelement(qn('w:trackRevisions'),{qn('w:val'):'0'}))
        se.append(se.makeelement(qn('w:revisionView'),{qn('w:markup'):'0',qn('w:comments'):'0',qn('w:insDel'):'0'})); d.save(self.src)
        out=self.write(); se=self.xml(out['path'],'settings')
        self.assertEqual(se.find(qn('w:trackRevisions')).get(qn('w:val')),'1')
        self.assertTrue(out['compatibility']['package_verified'])
        self.assertFalse(out['compatibility']['desktop_verified'])

    def test_settings_order_and_idempotence(self):
        d=Document(self.src); configure_review(d,True); configure_review(d,True)
        tags=[etree.QName(n).localname for n in d.settings.element]
        self.assertEqual(tags.count('trackRevisions'),1)
        self.assertLess(tags.index('revisionView'),tags.index('trackRevisions'))
        self.assertLess(tags.index('trackRevisions'),tags.index('defaultTabStop'))

    def test_comment_survives_accept_and_reject_replacement(self):
        out=self.write(); root=self.xml(out['path'],'document')
        for accept in (True,False):
            with self.subTest(accept=accept):
                view=deepcopy(root)
                for n in list(view.xpath('.//w:ins|.//w:del',namespaces=NS)):
                    p=n.getparent(); pos=p.index(n)
                    keep=(n.tag==qn('w:ins'))==accept
                    if keep:
                        for child in list(n):
                            for t in child.iter(qn('w:delText')): t.tag=qn('w:t')
                            p.insert(pos,child); pos+=1
                    p.remove(n)
                start=view.find('.//'+qn('w:commentRangeStart')); end=view.find('.//'+qn('w:commentRangeEnd'))
                p=start.getparent(); selected=list(p)[p.index(start)+1:p.index(end)]
                txt=''.join(t.text or '' for n in selected for t in n.iter(qn('w:t')))
                self.assertTrue(txt.strip())
                if not accept: self.assertEqual(txt,'乙方对任何损失概不负责。')

    def test_comment_reference_and_body_styles(self):
        out=self.write(); body=self.xml(out['path'],'document'); comments=self.xml(out['path'],'comments')
        ref=body.find('.//'+qn('w:commentReference'))
        self.assertEqual(ref.getparent().find(qn('w:rPr')).find(qn('w:rStyle')).get(qn('w:val')),'CommentReference')
        self.assertEqual(comments.find('.//'+qn('w:pStyle')).get(qn('w:val')),'CommentText')
        self.assertEqual(comments.find('.//'+qn('w:sz')).get(qn('w:val')),'21')

    def test_clean_accepts_all_revisions_and_removes_comments(self):
        out=self.write(False); info=out['compatibility']
        self.assertEqual(info['comments'],0); self.assertEqual(info['insertions'],0); self.assertEqual(info['deletions'],0)
        self.assertFalse(info['tracking_enabled'])
        root=self.xml(out['path'],'document')
        self.assertFalse(root.xpath('.//w:ins|.//w:del|.//w:delText',namespaces=NS))
        txt=parse_any_file(out['path'])
        self.assertIn('保留内容。',txt)
        self.assertNotIn('乙方对任何损失概不负责。',txt)
        se=self.xml(out['path'],'settings')
        self.assertEqual(se.find(qn('w:revisionView')).get(qn('w:comments')),'0')
        self.assertEqual(se.find(qn('w:revisionView')).get(qn('w:markup')),'0')
        self.assertIn(se.find(qn('w:trackRevisions')).get(qn('w:val')),('0','false','off'))

    def test_clean_accepts_preexisting_body_and_header_revisions(self):
        d=Document(self.src)
        seq=[0]
        def rev(tag,text,child_tag='w:t'):
            seq[0]+=1
            node=OxmlElement(tag); node.set(qn('w:id'),str(700+seq[0])); node.set(qn('w:author'),'原审阅人'); node.set(qn('w:date'),'2026-01-01T00:00:00Z')
            r=OxmlElement('w:r'); t=OxmlElement(child_tag); t.text=text; r.append(t); node.append(r); return node
        p=d.add_paragraph('原有内容。')
        p._p.append(rev('w:ins','插入保留。'))
        p._p.append(rev('w:del','删除去掉。','w:delText'))
        p._p.append(rev('w:ins','末尾新增。'))
        hp=d.sections[0].header.paragraphs[0]
        hp._p.append(rev('w:ins','页眉插入保留。'))
        fp=d.sections[0].footer.paragraphs[0]
        fp._p.append(rev('w:ins','页脚插入保留。'))
        d.save(self.src)
        out=self.write(False)
        txt=parse_any_file(out['path'])
        self.assertIn('插入保留。',txt); self.assertNotIn('删除去掉。',txt); self.assertIn('末尾新增。',txt)
        root=self.xml(out['path'],'document')
        self.assertFalse(root.xpath('.//w:ins|.//w:del|.//w:delText',namespaces=NS))
        with ZipFile(out['path']) as z:
            headers=[n for n in z.namelist() if n.startswith('word/header') and n.endswith('.xml')]
            self.assertTrue(headers)
            header_text=''.join(''.join(etree.fromstring(z.read(n)).itertext()) for n in headers)
            self.assertIn('页眉插入保留。',header_text)
            for n in headers:
                self.assertFalse(etree.fromstring(z.read(n)).xpath('.//w:ins|.//w:del',namespaces=NS))
            footers=[n for n in z.namelist() if n.startswith('word/footer') and n.endswith('.xml')]
            self.assertTrue(footers)
            footer_text=''.join(''.join(etree.fromstring(z.read(n)).itertext()) for n in footers)
            self.assertIn('页脚插入保留。',footer_text)
            for n in footers:
                self.assertFalse(etree.fromstring(z.read(n)).xpath('.//w:ins|.//w:del',namespaces=NS))

    def test_accept_revision_markup_keeps_current_properties_and_deleted_parts(self):
        W='http://schemas.openxmlformats.org/wordprocessingml/2006/main'
        xml=(
            f'<w:document xmlns:w="{W}"><w:body>'
            '<w:p><w:pPr><w:jc w:val="center"/>'
            '<w:numPr><w:numId w:val="1"/><w:numberingChange w:id="29" w:author="审阅人"/></w:numPr>'
            '<w:pPrChange w:id="1" w:author="审阅人"><w:pPr><w:jc w:val="left"/></w:pPr></w:pPrChange></w:pPr>'
            '<w:r><w:rPr><w:b/><w:rPrChange w:id="2" w:author="审阅人"><w:rPr/></w:rPrChange></w:rPr><w:t>保留</w:t></w:r>'
            '<w:ins w:id="3" w:author="审阅人"><w:r><w:rPr><w:i/></w:rPr><w:t>插入</w:t></w:r></w:ins>'
            '<w:del w:id="4" w:author="审阅人"><w:r><w:delText>删除</w:delText></w:r></w:del>'
            '<w:moveFrom w:id="5" w:author="审阅人"><w:r><w:delText>移出</w:delText></w:r></w:moveFrom>'
            '<w:moveTo w:id="6" w:author="审阅人"><w:r><w:t>移入</w:t></w:r></w:moveTo>'
            '<w:r><w:delText>孤立删除文字</w:delText><w:delInstrText>PAGE</w:delInstrText></w:r>'
            '<w:moveFromRangeStart w:id="7" w:name="move1" w:colFirst="0" w:colLast="0"/><w:moveFromRangeEnd w:id="8"/>'
            '<w:moveToRangeStart w:id="9" w:name="move1" w:colFirst="0" w:colLast="0"/><w:moveToRangeEnd w:id="10"/>'
            '<w:customXmlInsRangeStart w:id="11"/><w:customXmlInsRangeEnd w:id="12"/>'
            '<w:customXmlDelRangeStart w:id="13"/><w:customXmlDelRangeEnd w:id="14"/>'
            '<w:customXmlMoveFromRangeStart w:id="15"/><w:customXmlMoveFromRangeEnd w:id="16"/>'
            '<w:customXmlMoveToRangeStart w:id="17"/><w:customXmlMoveToRangeEnd w:id="18"/>'
            '</w:p>'
            '<w:tbl><w:tblPr><w:tblPrChange w:id="19" w:author="审阅人"><w:tblPr/></w:tblPrChange></w:tblPr>'
            '<w:tblGrid><w:gridCol w:w="100"/><w:tblGridChange w:id="20" w:author="审阅人"><w:tblGrid/></w:tblGridChange></w:tblGrid>'
            '<w:tr><w:tc><w:tcPr><w:tcPrChange w:id="21" w:author="审阅人"><w:tcPr/></w:tcPrChange></w:tcPr>'
            '<w:p><w:r><w:t>原格</w:t></w:r></w:p></w:tc></w:tr>'
            '<w:tr><w:trPr><w:del w:id="22" w:author="审阅人"/></w:trPr><w:tc><w:p><w:r><w:t>删除行</w:t></w:r></w:p></w:tc></w:tr>'
            '<w:tr><w:tblPrEx><w:tblPrExChange w:id="30" w:author="审阅人"><w:tblPrEx/></w:tblPrExChange></w:tblPrEx>'
            '<w:trPr><w:ins w:id="23" w:author="审阅人"/><w:trPrChange w:id="24" w:author="审阅人"><w:trPr/></w:trPrChange></w:trPr>'
            '<w:tc><w:tcPr><w:cellIns w:id="25" w:author="审阅人"/></w:tcPr><w:p><w:r><w:t>保留行</w:t></w:r></w:p></w:tc>'
            '<w:tc><w:tcPr><w:cellDel w:id="26" w:author="审阅人"/></w:tcPr><w:p><w:r><w:t>删除格</w:t></w:r></w:p></w:tc>'
            '<w:tc><w:tcPr><w:cellMerge w:id="27" w:author="审阅人" w:vMerge="rest"/></w:tcPr><w:p><w:r><w:t>合并格</w:t></w:r></w:p></w:tc>'
            '</w:tr></w:tbl>'
            '<w:sectPr><w:sectPrChange w:id="28" w:author="审阅人"><w:sectPr/></w:sectPrChange></w:sectPr>'
            '</w:body></w:document>'
        )
        root=etree.fromstring(xml.encode('utf-8'))
        dr._accept_revisions_in_root(root)
        names={n.tag.rsplit('}',1)[-1] for n in root.iter() if isinstance(n.tag,str)}
        self.assertFalse(names & {'ins','del','delText','delInstrText','moveFrom','moveTo',
            'moveFromRangeStart','moveFromRangeEnd','moveToRangeStart','moveToRangeEnd',
            'customXmlInsRangeStart','customXmlInsRangeEnd','customXmlDelRangeStart','customXmlDelRangeEnd',
            'customXmlMoveFromRangeStart','customXmlMoveFromRangeEnd','customXmlMoveToRangeStart','customXmlMoveToRangeEnd',
            'rPrChange','pPrChange','sectPrChange','tblPrChange','tblPrExChange','tblGridChange',
            'trPrChange','tcPrChange','numberingChange','cellIns','cellDel','cellMerge'})
        self.assertEqual(''.join(t.text or '' for t in root.iter(qn('w:t'))),'保留插入移入原格保留行合并格')
        self.assertEqual(root.find('.//'+qn('w:jc')).get(qn('w:val')),'center')
        self.assertEqual(len(root.findall('.//'+qn('w:b'))),1)
        self.assertEqual(len(root.findall('.//'+qn('w:i'))),1)
        self.assertEqual(len(root.findall('.//'+qn('w:tr'))),2)
        self.assertEqual(len(root.findall('.//'+qn('w:tc'))),3)

    def _add_tracked_notes(self):
        """Add footnotes.xml and endnotes.xml (generic Part blobs) with tracked changes."""
        W='http://schemas.openxmlformats.org/wordprocessingml/2006/main'
        d=Document(self.src)
        for tag in ('w:footnoteReference','w:endnoteReference'):
            r=OxmlElement('w:r'); ref=OxmlElement(tag); ref.set(qn('w:id'),'1'); r.append(ref); d.paragraphs[1]._p.append(r)
        d.save(self.src)
        with ZipFile(self.src) as z: files={n:z.read(n) for n in z.namelist()}
        rels=files['word/_rels/document.xml.rels'].decode('utf-8')
        ct=files['[Content_Types].xml'].decode('utf-8')
        for i,(kind,label) in enumerate((('footnotes','脚注'),('endnotes','尾注'))):
            note=kind[:-1]
            rels=rels.replace('</Relationships>',
                f'<Relationship Id="rId{kind}9101" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/{kind}" Target="{kind}.xml"/></Relationships>')
            ct=ct.replace('</Types>',
                f'<Override PartName="/word/{kind}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.{kind}+xml"/></Types>')
            files[f'word/{kind}.xml']=(
                '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
                f'<w:{kind} xmlns:w="{W}">'
                f'<w:{note} w:id="1"><w:p><w:r><w:t>注：</w:t></w:r>'
                f'<w:ins w:id="{7100+i}" w:author="审阅人" w:date="2026-01-01T00:00:00Z"><w:r><w:t>新增{label}保留</w:t></w:r></w:ins>'
                f'<w:del w:id="{7200+i}" w:author="审阅人" w:date="2026-01-01T00:00:00Z"><w:r><w:delText>删除{label}文字</w:delText></w:r></w:del>'
                f'<w:r><w:rPr><w:rPrChange w:id="{7300+i}" w:author="审阅人"><w:rPr/></w:rPrChange></w:rPr><w:t>原{label}</w:t></w:r>'
                f'</w:p></w:{note}></w:{kind}>').encode('utf-8')
        files['word/_rels/document.xml.rels']=rels.encode('utf-8')
        files['[Content_Types].xml']=ct.encode('utf-8')
        with ZipFile(self.src,'w',zipfile.ZIP_DEFLATED) as z:
            for name,blob in files.items(): z.writestr(name,blob)

    def test_clean_accepts_footnote_and_endnote_revisions_in_generic_parts(self):
        self._add_tracked_notes()
        d=Document(self.src)
        self.assertEqual(type(d.part.package.parts[[str(p.partname) for p in d.part.package.parts].index('/word/footnotes.xml')]).__name__,'Part')
        out=self.write(False)
        with ZipFile(out['path']) as z:
            for kind,label in (('footnotes','脚注'),('endnotes','尾注')):
                root=etree.fromstring(z.read('word/'+kind+'.xml'))
                self.assertFalse(root.xpath('.//w:ins|.//w:del|.//w:delText|.//w:rPrChange',namespaces=NS))
                text=''.join(t.text or '' for t in root.iter(qn('w:t')))
                self.assertIn('新增'+label+'保留',text)
                self.assertNotIn('删除'+label+'文字',text)
                self.assertIn('原'+label,text)

    def test_existing_comment_preserved_and_ids_distinct(self):
        d=Document(self.src); d.add_comment(d.paragraphs[1].runs,text='原有批注',author='原审阅人'); d.save(self.src)
        out=self.write(); comments=self.xml(out['path'],'comments')
        ids=[n.get(qn('w:id')) for n in comments]
        self.assertEqual(len(ids),2); self.assertEqual(len(set(ids)),2)
        self.assertIn('原有批注',''.join(comments.itertext()))

    def test_multiple_replacements_same_paragraph(self):
        d=Document(); d.add_paragraph('乙方对任何损失概不负责。乙方对其他损失概不负责。'); d.save(self.src)
        out=self.write(); self.assertEqual(out['applied'],2); self.assertEqual(out['compatibility']['new_comments'],2)

    def test_broken_generated_anchor_fails_validation(self):
        out=self.write(); d=Document(out['path'])
        ref=d.element.find('.//'+qn('w:commentReference')); cid=ref.get(qn('w:id')); ref.getparent().remove(ref)
        broken=self.root/'broken.docx'; d.save(broken)
        with self.assertRaisesRegex(ValueError,'锚点'): validate_review_package(broken,[cid],True)

    def test_clean_validation_rejects_revision_range_marker_in_any_part(self):
        out=self.write(False)
        with ZipFile(out['path']) as z: files={n:z.read(n) for n in z.namelist()}
        body=files['word/document.xml'].decode('utf-8').replace('</w:body>',
            '<w:p><w:moveFromRangeStart w:id="99001" w:author="审阅人" w:name="m"/></w:p></w:body>')
        files['word/document.xml']=body.encode('utf-8')
        broken=self.root/'broken-range.docx'
        with ZipFile(broken,'w',zipfile.ZIP_DEFLATED) as z:
            for name,blob in files.items(): z.writestr(name,blob)
        with self.assertRaisesRegex(ValueError,'moveFromRangeStart'):
            validate_review_package(broken,(),False)


if __name__=='__main__': unittest.main(verbosity=2)
