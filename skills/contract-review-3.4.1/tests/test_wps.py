"""WPS interoperability regressions; XML checks are not a desktop application test."""
import sys
import tempfile
import unittest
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


if __name__=='__main__': unittest.main(verbosity=2)
