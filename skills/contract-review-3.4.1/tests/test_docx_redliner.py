"""Whole-text, source preservation and adverse-input tests for Word changes."""
import copy
import json
import os
import sys
import tempfile
import unittest
from unittest.mock import patch
import zipfile
from pathlib import Path
from xml.etree import ElementTree
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'scripts'))
from docx import Document
from docx.enum.style import WD_STYLE_TYPE
from docx.oxml.ns import qn
from docx.oxml import OxmlElement
from docx.shared import Cm
import risk_engine as e
import docx_redliner as dr
from document_model import file_hash,text_hash,docx_blocks
from file_parser import parse_any_file,_parse_docx
from revision_plan import build_revision_plan,validate_plan


class Redline(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(); self.root=Path(self.temp.name)

    def tearDown(self):
        self.temp.cleanup()

    def source(self,text,name='source.docx'):
        path=self.root/name; doc=Document()
        for line in text.split('\n'): doc.add_paragraph(line)
        doc.save(path); return path

    def result(self,path,items='excessive_exemption'):
        return e.analyze(parse_any_file(str(path)),mode='partial',fix_items=items)

    def test_F02_full_sentence_and_unchanged_neighbor(self):
        src=self.source('本合同为服务合同。\n乙方对任何损失概不负责。\n交货地点为北京。')
        r=self.result(src); expected=next(x['revised'] for x in r['risks'] if x['id']=='excessive_exemption')
        digest=file_hash(src); target=self.root/'result.docx'
        out=dr.redline(str(src),r,str(target),True)
        self.assertEqual(out['applied'],1)
        self.assertEqual(parse_any_file(str(target)),f'本合同为服务合同。\n{expected}\n交货地点为北京。')
        self.assertEqual(file_hash(src),digest)
        self.assertEqual(_parse_docx(str(target),'original'),parse_any_file(str(src)))

    def test_full_fix_plan_and_readback(self):
        src=self.source('本合同为服务合同。\n乙方对任何损失概不负责。\n交货地点为北京。')
        r=e.analyze(parse_any_file(str(src)),mode='full-fix')
        out=dr.redline(str(src),r,str(self.root/'full.docx'),True)
        self.assertGreaterEqual(out['applied'],1)
        self.assertTrue(out['readback_verified'])
        self.assertIn('交货地点为北京。',parse_any_file(out['path']))
        self.assertEqual(_parse_docx(out['path'],'original'),parse_any_file(str(src)))

    def test_F02_short_statistic_not_replaced(self):
        text='本合同为服务合同。甲方有权检查进度。甲方有权要求汇报。'
        src=self.source(text); r=self.result(src,'unilateral_rights')
        out=dr.redline(str(src),r,str(self.root/'result.docx'),False)
        self.assertEqual(out['applied'],0); self.assertTrue(out['skipped'])
        self.assertEqual(parse_any_file(out['path']),text)

    def test_F02_amount_target_not_price(self):
        text='本合同总价款100万元。违约金50万元。'
        src=self.source(text); r=self.result(src,'penalty_high')
        plan=build_revision_plan(src,r)
        edit=plan['entries'][0]['edits'][0]
        self.assertEqual(text[edit['start']:edit['end']],'违约金50万元。')
        out=dr.redline(str(src),r,str(self.root/'result.docx'),False)
        self.assertEqual(parse_any_file(out['path']),text)

    def test_F02_reviewed_plan_fills_exact_target(self):
        src=self.source('本合同总价款100万元。违约金50万元。')
        r=self.result(src,'penalty_high'); plan=build_revision_plan(src,r)
        entry=plan['entries'][0]
        entry.update(status='ready',reviewed=True,revised='违约金按双方确认的实际损失承担。',reasons=[])
        target=self.root/'reviewed.docx'
        out=dr.redline(str(src),r,str(target),False,plan)
        self.assertEqual(out['applied'],1)
        self.assertEqual(parse_any_file(str(target)),'本合同总价款100万元。违约金按双方确认的实际损失承担。')

    def test_F02_repeated_occurrences_all_handled(self):
        src=self.source('乙方对损失概不负责。\n乙方对损失概不负责。')
        r=self.result(src); out=dr.redline(str(src),r,str(self.root/'r.docx'),False)
        revised=next(x['revised'] for x in r['risks'] if x['id']=='excessive_exemption')
        self.assertEqual(out['applied'],2)
        self.assertEqual(parse_any_file(out['path']),revised+'\n'+revised)

    def test_F02_stale_source_rejected(self):
        src=self.source('乙方对损失概不负责。'); r=self.result(src)
        d=Document(src); d.add_paragraph('新增条款。'); d.save(src)
        with self.assertRaises(ValueError): dr.redline(str(src),r,str(self.root/'r.docx'))
        self.assertFalse((self.root/'r.docx').exists())

    def test_F02_changed_plan_target_rejected(self):
        src=self.source('乙方对损失概不负责。'); r=self.result(src); plan=build_revision_plan(src,r)
        plan['entries'][0]['edits'][0]['start']=1
        with self.assertRaises(ValueError): dr.redline(str(src),r,str(self.root/'r.docx'),False,plan)

    def test_F02_rich_runs_not_duplicate(self):
        src=self.root/'rich.docx'; d=Document(); p=d.add_paragraph()
        p.add_run('乙方对任何损失').bold=True; p.add_run('概不负责。'); d.save(src)
        out=dr.redline(str(src),self.result(src),str(self.root/'r.docx'),False)
        self.assertEqual(out['applied'],1)
        with zipfile.ZipFile(out['path']) as z:
            self.assertIn(b'<w:b',z.read('word/document.xml'))

    def test_format_history_is_not_split_or_copied_to_new_text(self):
        src = self.source('本合同为服务合同。\n乙方对任何损失概不负责。')
        doc = Document(src)
        change = OxmlElement('w:rPrChange')
        change.set(qn('w:id'), '86')
        change.set(qn('w:author'), '旧审阅人')
        old = OxmlElement('w:rPr')
        old.append(OxmlElement('w:vanish'))
        change.append(old)
        doc.paragraphs[0].runs[0]._r.get_or_add_rPr().append(change)
        doc.paragraphs[1].runs[0].bold = True
        doc.save(src)
        first, other = docx_blocks(doc)
        self.assertFalse(dr._editable(first))
        self.assertTrue(dr._editable(other))
        with self.assertRaisesRegex(ValueError, '不能安全拆分'):
            dr._split_paragraph_at(doc.paragraphs[0], 2)
        both = dr.emit_versions(src, self.result(src), self.root)
        for kind, info in both.items():
            self.assertEqual(info['applied'], 1)
            xml = Document(info['path']).element
            history = list(xml.iter(qn('w:rPrChange')))
            self.assertEqual(len(history), 1 if kind == 'redline' else 0)
            for insertion in xml.iter(qn('w:ins')):
                self.assertFalse(list(insertion.iter(qn('w:rPrChange'))))
                self.assertTrue(list(insertion.iter(qn('w:b'))))

    def test_style_hidden_runs_do_not_shift_edit_or_signature_offsets(self):
        doc = Document()
        base = doc.styles.add_style('HiddenBase', WD_STYLE_TYPE.PARAGRAPH)
        base.font.hidden = True
        child = doc.styles.add_style('ChildBody', WD_STYLE_TYPE.PARAGRAPH)
        child.base_style = base
        p = doc.add_paragraph(style=child)
        p.add_run('本合同为服务合同。').font.hidden = False
        middle = p.add_run('不显示')
        p.add_run('甲方（盖章）').font.hidden = False
        block = docx_blocks(doc)[0]
        self.assertEqual(block['text'], '本合同为服务合同。甲方（盖章）')
        self.assertFalse(dr._editable(block))
        with self.assertRaisesRegex(ValueError, '不能安全拆分'):
            dr._split_paragraph_at(p, len('本合同为服务合同。'))
        middle.font.hidden = False
        self.assertTrue(dr._editable(docx_blocks(doc)[0]))

    def test_hidden_default_does_not_conceal_the_new_clause(self):
        doc = Document()
        props = doc.styles.element.find(qn('w:docDefaults') + '/' + qn('w:rPrDefault') + '/' + qn('w:rPr'))
        props.append(OxmlElement('w:vanish'))
        body = '本合同为服务合同。双方应按期履行。'
        doc.add_paragraph(body).runs[0].font.hidden = False
        doc.add_paragraph('隐藏的编号')
        doc.add_paragraph('甲方（签字）').runs[0].font.hidden = False
        src = self.root / 'default-hidden.docx'
        doc.save(src)
        self.assertEqual(parse_any_file(str(src)), body + '\n甲方（签字）')
        result = self.result(src, 'notice_delivery')
        notice = next(r['revised'] for r in result['risks'] if r['id'] == 'notice_delivery')
        for info in dr.emit_versions(src, result, self.root).values():
            self.assertEqual(parse_any_file(info['path']), body + '\n' + notice + '\n甲方（签字）')
            with zipfile.ZipFile(info['path']) as archive:
                xml = ElementTree.fromstring(archive.read('word/document.xml'))
            new = next(r for r in xml.iter(qn('w:r')) if any(t.text == notice for t in r.iter(qn('w:t'))))
            self.assertEqual(new.find(qn('w:rPr') + '/' + qn('w:vanish')).get(qn('w:val')), '0')

    def test_original_paragraph_mark_history_stays_only_with_signature(self):
        for split in (False, True):
            with self.subTest(split=split):
                src = self.source('本合同为服务合同。', f'props-{split}.docx')
                doc = Document(src)
                p = doc.paragraphs[0] if split else doc.add_paragraph()
                p.add_run('甲方（盖章）')
                props = p._p.get_or_add_pPr()
                props.append(OxmlElement('w:keepNext'))
                mark = OxmlElement('w:rPr')
                mark.append(OxmlElement('w:b'))
                props.append(mark)
                for parent, tag, ident in [(mark, 'rPr', '301'), (props, 'pPr', '302')]:
                    change = OxmlElement('w:' + tag + 'Change')
                    change.set(qn('w:id'), ident)
                    change.set(qn('w:author'), '旧作者')
                    change.append(OxmlElement('w:' + tag))
                    parent.append(change)
                doc.save(src)
                for kind, info in dr.emit_versions(src, self.result(src, 'notice_delivery'), self.root).items():
                    with zipfile.ZipFile(info['path']) as archive:
                        xml = ElementTree.fromstring(archive.read('word/document.xml'))
                    rows = list(xml.iter(qn('w:p')))
                    self.assertEqual(len(rows), 3)
                    self.assertEqual(''.join(t.text for t in rows[-1].iter(qn('w:t'))), '甲方（盖章）')
                    for tag, ident in [('rPrChange', '301'), ('pPrChange', '302')]:
                        history = [(i, n.get(qn('w:id')), n.get(qn('w:author')))
                                   for i, row in enumerate(rows) for n in row.iter(qn('w:' + tag))]
                        self.assertEqual(history, [(2, ident, '旧作者')] if kind == 'redline' else [])
                    for i in ([0, 2] if split else [2]):
                        self.assertIsNotNone(rows[i].find('./' + qn('w:pPr') + '/' + qn('w:keepNext')))
                        self.assertIsNotNone(rows[i].find('./' + qn('w:pPr') + '/' + qn('w:rPr') + '/' + qn('w:b')))

    def test_hidden_runs_do_not_enter_visible_offsets_or_supply_replacement_style(self):
        old = '乙方对任何损失概不负责。'
        for value in (None, 'true', 'on', '1', '0', 'false', 'off'):
            with self.subTest(vanish=value):
                src = self.root / f'run-{value}.docx'
                doc = Document()
                doc.add_paragraph().add_run('隐藏整段').font.hidden = True
                p = doc.add_paragraph()
                prefix = p.add_run('内部标记：')
                prefix.bold = True
                prop = OxmlElement('w:vanish')
                if value is not None:
                    prop.set(qn('w:val'), value)
                prefix._r.get_or_add_rPr().append(prop)
                p.add_run(old)
                doc.save(src)
                hidden = value not in ('0', 'false', 'off')
                self.assertEqual(parse_any_file(str(src)), old if hidden else '内部标记：' + old)
                result = self.result(src)
                both = dr.emit_versions(src, result, self.root)
                for info in both.values():
                    self.assertEqual(info['applied'], 0 if hidden else 1)
                    with zipfile.ZipFile(info['path']) as z:
                        xml = ElementTree.fromstring(z.read('word/document.xml'))
                    para = list(xml.iter(qn('w:p')))[1]
                    if hidden:
                        self.assertTrue(info['skipped'])
                        self.assertIsNone(para.find(qn('w:ins')))
                        self.assertEqual([n.text for n in para.iter(qn('w:t'))], ['内部标记：', old])
                    else:
                        run = next(r for r in para.iter(qn('w:r')) if r.find(qn('w:t')) is not None)
                        revised = next(r['revised'] for r in result['risks'] if r['id'] == 'excessive_exemption')
                        self.assertEqual(run.findtext(qn('w:t')), revised)
                        props = run.find(qn('w:rPr'))
                        self.assertEqual(props.find(qn('w:vanish')).get(qn('w:val')), value)
                        self.assertIsNotNone(props.find(qn('w:b')))

    def test_F02_break_run_is_withheld(self):
        src=self.root/'break.docx'; d=Document(); p=d.add_paragraph(); run=p.add_run('乙方'); run.add_break(); run.add_text('对损失概不负责。'); d.save(src)
        out=dr.redline(str(src),self.result(src),str(self.root/'r.docx'),False)
        self.assertEqual(out['applied'],0); self.assertTrue(out['skipped'])
        self.assertEqual(parse_any_file(out['path']),parse_any_file(str(src)))

    def test_tab_stop_is_not_text_and_does_not_shift_the_next_sentence(self):
        first, old, last = '按期交货。', '乙方对任何损失概不负责。', '保留条款独立生效。'
        src = self.source(first + old + last + '\n真实\t制表符')
        doc = Document(src)
        doc.paragraphs[0].paragraph_format.tab_stops.add_tab_stop(Cm(2))
        doc.save(src)
        self.assertEqual(parse_any_file(str(src)), first + old + last + '\n真实\t制表符')
        result = self.result(src)
        revised = next(r['revised'] for r in result['risks'] if r['id'] == 'excessive_exemption')
        both = dr.emit_versions(src, result, self.root)
        for kind in ('redline', 'clean'):
            with zipfile.ZipFile(both[kind]['path']) as z:
                xml = ElementTree.fromstring(z.read('word/document.xml'))
            para = next(xml.iter(qn('w:p')))
            self.assertEqual(''.join(t.text for t in para.iter(qn('w:t'))), first + revised + last)
            self.assertEqual(''.join(t.text for t in para.iter(qn('w:delText'))), old if kind == 'redline' else '')

        # Even if a future splitter drifts, never publish a different deletion.
        align = dr._align_run_boundary
        with patch.object(dr, '_align_run_boundary', lambda p, a, b: align(p, a + 1, b + 1)):
            with self.assertRaisesRegex(ValueError, '待删除原文指纹'):
                dr.redline(src, result, self.root / 'drift.docx')
        self.assertFalse((self.root / 'drift.docx').exists())

    def test_F03_table_order(self):
        src=self.root/'table.docx'; d=Document(); d.add_paragraph('第一条')
        d.add_table(rows=1,cols=1).cell(0,0).text='第二条'; d.add_paragraph('第三条'); d.save(src)
        self.assertEqual(parse_any_file(str(src)),'第一条\n第二条\n第三条')

    def test_F03_append_readback(self):
        src=self.source('本合同为服务合同。双方按约履行。'); r=self.result(src,'notice_delivery')
        plan=build_revision_plan(src,r)
        append_edit=next(e['edits'][0] for e in plan['entries'] if e['risk_id']=='notice_delivery')
        self.assertEqual(append_edit['anchor']['kind'],'document_end')
        out=dr.redline(str(src),r,str(self.root/'r.docx'),False)
        revised=next(x['revised'] for x in r['risks'] if x['id']=='notice_delivery')
        self.assertEqual(out['appended'],1)
        self.assertEqual(parse_any_file(out['path']),parse_any_file(str(src))+'\n'+revised)

    def test_F03_append_anchor_before_signature_block(self):
        src=self.source('本合同为买卖合同。\n买方对此概不负责。\n甲方：________\n____年__月__日')
        r=self.result(src,'excessive_exemption,notice_delivery')
        plan=build_revision_plan(src,r)
        entry=next(e for e in plan['entries'] if e['risk_id']=='notice_delivery')
        anchor=entry['edits'][0]['anchor']
        self.assertEqual(anchor['kind'],'before_text')
        self.assertEqual(anchor['offset'],0)
        out=dr.redline(str(src),r,str(self.root/'signed.docx'),False)
        self.assertEqual((out['applied'],out['appended']),(1,1))
        lines=parse_any_file(out['path']).splitlines()
        notice_index=lines.index(entry['revised'])
        signature_index=next(i for i,line in enumerate(lines) if line.startswith('甲方：'))
        self.assertLess(notice_index,signature_index)
        self.assertGreater(len(lines)-1,signature_index)

    def test_earlier_signing_lines_do_not_override_later_substantive_clauses(self):
        src = self.source('服务合同。\n甲方（签字）：甲\n乙方（签字）：乙\n双方应按期核对进度。\n付款后留存单据。')
        result = self.result(src, 'notice_delivery')
        out = dr.redline(src, result, self.root / 'later.docx', False)
        revised = next(r['revised'] for r in result['risks'] if r['id'] == 'notice_delivery')
        self.assertEqual(parse_any_file(out['path']), parse_any_file(str(src)) + '\n' + revised)

    def test_transition_requires_a_heading_not_a_clause_about_signing(self):
        body = ['服务合同', '甲方：虚构甲', '乙方：虚构乙', '以下条款经双方签署后生效。',
                '甲方按时交付。', '以下资料须由双方签字确认。', '乙方按时付款。']
        for tail in (['以下为签署页', '甲方（签字）：', '乙方（签字）：', '附件：清单。'],
                     ['（以下签署页）', '甲方（签字）：', '乙方（签字）：'],
                     ['（以下为本合同签章页，无正文）', '甲方（签章）：', '乙方（签章）：'],
                     ['甲方（盖章）', '乙方（盖章）', '签署日期：2026年12月22日'],
                     ['甲方（盖章）：', '联系人：甲', '乙方（盖章）：', '联系人：乙']):
            with self.subTest(tail=tail):
                src = self.source('\n'.join(body + tail))
                plan = build_revision_plan(src, self.result(src, 'notice_delivery'))
                anchor = next(e['edits'][0]['anchor'] for e in plan['entries'] if e['risk_id'] == 'notice_delivery')
                self.assertEqual((anchor['block_id'], anchor['offset']), (f'body/{len(body)}', 0))

    def test_append_after_body_before_contiguous_signature_or_whole_table(self):
        body = '本合同为服务合同。\n甲方：虚构甲\n乙方：虚构乙\n双方按约履行。'
        tables = {
            'table': ('甲方（签章）：', '乙方（签章）：'),
            'no_colon': ('甲方（盖章）', '乙方（盖章）'),
            'mixed': ('另行约定的条款。', '乙方（签章）：'),
            'mixed_end': ('甲方（盖章）', '另行约定的条款。'),
        }
        for tail in ('none', 'paragraphs', 'unknown', 'unknown_field', *tables):
            with self.subTest(tail=tail):
                src = self.source(body)
                doc = Document(src)
                if tail in ('paragraphs', 'unknown', 'unknown_field'):
                    doc.add_paragraph('甲方（签章）：')
                    doc.add_paragraph('另附一项说明。' if tail == 'unknown' else '经办人：虚构经办')
                    doc.add_paragraph('乙方（签章）：')
                    if tail == 'unknown_field':
                        doc.add_paragraph('另附项目：待确认')
                if tail in tables:
                    table = doc.add_table(rows=1, cols=2)
                    table.cell(0, 0).text, table.cell(0, 1).text = tables[tail]
                doc.save(src)
                result = self.result(src, 'notice_delivery')
                if tail in ('mixed', 'mixed_end', 'unknown', 'unknown_field'):
                    with self.assertRaisesRegex(ValueError, '不能确定追加位置'):
                        build_revision_plan(src, result)
                    continue
                revised = next(r['revised'] for r in result['risks'] if r['id'] == 'notice_delivery')
                target = self.root / f'{tail}.docx'
                dr.redline(src, result, target, False)
                paragraphs = [p.text for p in Document(target).paragraphs]
                self.assertEqual(paragraphs[:5], body.splitlines() + [revised])
                if tail in tables:
                    self.assertEqual(Document(target).paragraphs[4]._p.getnext().tag, qn('w:tbl'))

    def test_append_respects_inline_and_paired_seals_and_substantive_dates(self):
        body = '本合同为服务合同。双方按约交付。'
        seals = ['甲方（盖章）', '乙方（盖章）：']
        date_clause = '签署日期以最后一方盖章之日为准。'
        paired = '甲方（盖章）\t乙方（盖章）'
        cases = [
            ([body + seals[0], seals[1]], [body], seals),
            ([body, paired], [body], [paired]),
            ([body, '　甲方（签章）　乙方（签章）'], [body], ['　甲方（签章）　乙方（签章）']),
            ([body, date_clause] + seals, [body, date_clause], seals),
            ([body + date_clause] + seals, [body + date_clause], seals),
            ([body, date_clause], [body, date_clause], []),
            ([body + '甲方（盖章）后生效。'], [body + '甲方（盖章）后生效。'], []),
        ]
        for field in ('签署日期：____年__月__日', '签约日期 2026年12月22日', '签订日期：2026-12-22', '签署日期：',
                      '签署日期：　　', '签署日期　：　　年　　月　　日　　', '签订日期：　2026-12-22　'):
            cases.append(([body, field] + seals, [body], [field] + seals))
        for i, (source, before, after) in enumerate(cases):
            with self.subTest(source=source):
                src = self.source('\n'.join(source), f'signature-{i}.docx')
                result = self.result(src, 'notice_delivery')
                revised = next(r['revised'] for r in result['risks'] if r['id'] == 'notice_delivery')
                for info in dr.emit_versions(src, result, self.root).values():
                    final = [b['text'] for b in docx_blocks(Document(info['path']))]
                    self.assertEqual(final, before + [revised] + after)
        mixed = self.source(body + seals[0] + '\n继续履行其他约定。\n' + seals[1])
        with self.assertRaisesRegex(ValueError, '签署区与正文交错'):
            build_revision_plan(mixed, self.result(mixed, 'notice_delivery'))

    def test_append_before_date_and_neighboring_signature_fields(self):
        body = '本合同为服务合同。双方按约交付。'
        seals = ['甲方（盖章）：', '乙方（盖章）：']
        date = '签署日期：____年__月__日'
        pair = '甲方（签章）　乙方（签章）'
        cases = [
            ([body], seals + ['签署日期：2026年12月27日。']),
            ([body], [date + '　' + pair]),
            ([body], [date + '。' + pair]),
            ([body], seals + [date + '　签署地点：____']),
            ([body], [pair, date + '\t' + date]),
            ([body], [pair, (date + '\t' + date).replace('：', '')]),
            ([body], seals + ['签约日期：2026-12-27；　签订地点：合成市。']),
            ([body, '签署日期以最后签字日为准。'], seals),
            ([body, '签署日期：2026年12月27日。双方应另行核对。'], seals),
            ([body, date + '　签署地点：合成市，双方应另行确认。'], seals),
            ([body, date + '起计算交付期限。'], seals),
        ]
        for i, (before, after) in enumerate(cases):
            with self.subTest(before=before, after=after):
                src = self.source('\n'.join(before + after), f'date-group-{i}.docx')
                result = self.result(src, 'notice_delivery')
                notice = next(r['revised'] for r in result['risks'] if r['id'] == 'notice_delivery')
                output = dr.emit_versions(src, result, self.root)
                for kind in ('redline', 'clean'):
                    final = [b['text'] for b in docx_blocks(Document(output[kind]['path']))]
                    self.assertEqual(final, before + [notice] + after)

        doc = Document()
        doc.add_paragraph(body + date + '\t' + pair)
        src = self.root / 'date-complex.docx'
        doc.save(src)
        with self.assertRaisesRegex(ValueError, '不能安全拆分'):
            dr.emit_versions(src, self.result(src, 'notice_delivery'), self.root)

    def test_full_signing_rows_precede_no_new_clause_in_either_word(self):
        body = '本合同为服务合同。双方按约履行。'
        left, right = '甲方（盖章）', '乙方（盖章）'
        date = '签署日期：____年__月__日'
        tails = [[left + '　' + right + '　' + date], [left + '；' + right],
                 [left + '、' + right + '。'], [left + '\n' + right + '\n' + date],
                 [left, right, '2026年12月27日。'], [left + '　' + right + '　法定代表人：____'],
                 [left + '　' + right + '　签署地点：合成市'], ['签署地点：合成市', left, date, right],
                 [date + '；' + left + '；签署地点：合成市；' + right]]
        for i, tail in enumerate(tails):
            with self.subTest(tail=tail):
                src = self.root / f'fields-{i}.docx'
                doc = Document()
                for line in [body] + tail:
                    doc.add_paragraph(line)
                doc.save(src)
                result = self.result(src, 'notice_delivery')
                notice = next(r['revised'] for r in result['risks'] if r['id'] == 'notice_delivery')
                for info in dr.emit_versions(src, result, self.root).values():
                    with zipfile.ZipFile(info['path']) as archive:
                        xml = ElementTree.fromstring(archive.read('word/document.xml'))
                    rows = [''.join(n.text if n.tag == qn('w:t') else '\n' if n.tag == qn('w:br') else ''
                                    for n in p.iter()) for p in xml.iter(qn('w:p'))]
                    self.assertEqual(rows, [body, notice] + tail)

    def test_signed_names_and_short_dates_stay_in_one_tail_in_both_versions(self):
        body = '本合同为服务合同。甲方应于签署后两日内交付。'
        left, right = '甲方（盖章）', '乙方（盖章）'
        date = '日期：2026年12月27日'
        pairs = [
            ([], [left + '　' + right + '　' + date]),
            ([], [date, left, right]),
            ([], [left + '；' + right + '：合成乙公司', '签署' + date]),
            ([], [left + '\n' + right + '\n日期：____年__月__日']),
            ([], [left + ' 合成甲公司　' + right + ' 合成乙公司', '签署' + date]),
            ([], [left + '：合成甲公司', '法定代表人（签字）：____',
                  right + '：合成乙公司', '法定代表人（签字）：____']),
            ([], ['日期: 2026/12/27；签署地点：合成区', '授权代表（签名）：合成人',
                  '采购方（签章） 合成（设备、服务）有限公司；供应方（签字）：合成乙']),
            ([], ['委托方（签字）：合成甲\t受托方（签字） 合成乙', '日期：____年__月__日']),
            ([], [left + '合成甲有限公司；' + right + '合成乙有限公司', date]),
            ([], ['甲方（签字）张明；乙方（签字）李云；签署日期：2026年12月1日']),
            ([], ['授权代表（签名）欧阳安宁', '授权代表（签名）苏云青', date]),
            ([], ['委托方（签字） 林 青\t受托方（签字）李云', date]),
            ([], ['甲方（签字）张明 乙方（签字）李云 2026年12月1日']),
            ([], ['甲方（签字）王一。乙方（签字）赵二。', date]),
            ([], ['甲方（签字）乙方（盖章）2026年12月27日']),
            (['乙方（盖章）后应在三日内提交证明。'], [left, right]),
            (['甲方（盖章） 后应立即出具收据。'], [left, right]),
            (['甲方（盖章） 视为已确认收货。'], [left + '；' + right + '　' + date]),
            (['乙方（签字）视为签收。'], [left, right]),
            (['乙方（签字）　确认交付。'], [left, right]),
            (['甲方（盖章） 合同生效。'], [left, right]),
            (['乙方（签字）即为同意。'], [left, right]),
            (['甲方（盖章） 有权追偿。'], [left, right]),
            (['甲方（盖章） 表示已接受全部货物。'], []),
            (['日期：2026年12月27日起计算交付期限。'], [left, right]),
            (['签署日期：2026年12月27日。双方应另行确认。'], [left, right]),
            (['日期以实际交货日为准。'], []),
        ]
        for i, (clauses, fields) in enumerate(pairs):
            with self.subTest(clauses=clauses, fields=fields):
                src = self.root / f'named-{i}.docx'
                doc = Document()
                for line in [body] + clauses + fields:
                    doc.add_paragraph(line)
                doc.save(src)
                result = self.result(src, 'notice_delivery')
                notice = next(r['revised'] for r in result['risks'] if r['id'] == 'notice_delivery')
                outputs = dr.emit_versions(src, result, self.root)
                for kind in ('redline', 'clean'):
                    with zipfile.ZipFile(outputs[kind]['path']) as archive:
                        xml = ElementTree.fromstring(archive.read('word/document.xml'))
                    separators = {qn('w:br'): '\n', qn('w:tab'): '\t'}
                    rows = [''.join(n.text if n.tag == qn('w:t') else separators.get(n.tag, '')
                                    for n in p.iter()) for p in xml.iter(qn('w:p'))]
                    self.assertEqual(rows, [body] + clauses + [notice] + fields)

    def test_signed_names_follow_short_predicates_even_with_two_appends(self):
        body = '本合同为服务合同。甲方应于签署后两日内交付。'
        pair = '甲方（签字）郭平；乙方（签字）常宁'
        date = '签署日期：2026年12月27日'
        fields = [pair, date]
        designated = '乙方指定的签署人为应晓梅。'
        signer = '乙方（签字）应晓梅'
        appointment = '甲方指定应清宁为本合同签署人。'
        appointed = '甲方（签字）应清宁'
        duty = '甲方（签字）应付款。'
        additions = ['双方应保存送达记录。', '双方应核对收件地址。']
        # Mark the final substantive sentence and the first field independently
        # of the plan. Some originals need a split, others have no fields at all.
        cases = [
            ('甲方（签字）即付款。', fields, False),
            ('甲方（签字） 即付款。', fields, False),
            ('甲方（盖章） 才生效。', fields, False),
            ('甲方（签字）即付款。', [], False),
            ('乙方（签字）　便交货；', fields, True),
            ('委托方（签名）即开票。', fields, True),
            ('甲方（签章）须退还', [], False),
            ('甲方（签字）随即离场。', fields, False),
            ('甲方（签字）后应通知公司。', fields, False),
            ('乙方（签字）就结清。', ['签署地点：合成县', date, pair], False),
            ('', ['甲方（签字）时雨', '乙方（签字）应宁', date], False),
            ('', ['甲方（盖章）即时通公司', '授权代表（签字）付明', date], False),
            (designated, [signer], False),
            (designated, [signer, '甲方（签字）郑亮', date], False),
            (designated, [signer + '。甲方（签字）郑亮。', date], True),
            (designated, ['乙方（签字）：应晓梅'], False),
            ('乙方指定的签署人为时明远。', ['乙方（签字）时明远', date], False),
            ('乙方指定的签署人为应梅。', ['乙方（签字）应梅'], False),
            ('受托方的授权代表是方可安宁。', ['授权代表（签名）方可安宁', date], False),
            ('甲方指定时明远为签字人。', ['甲方（签字） 时 明远；乙方（签字）顾晓梅', date], False),
            (designated + '\n乙方（签字）应付款。', [signer + '；甲方（盖章）合成公司', date], True),
            (designated + '\n乙方（签字）应付款。', [], False),
            ('本合同约定的应付款为五元。\n乙方（签字）应付款。', fields, False),
            ('乙方指定的签署人为应付。\n乙方（签字）应付款。', ['乙方（签字）应付'], False),
            ('乙方（签字）即付清。', ['甲方（盖章）合成公司', '乙方（签字）顾晓梅'], False),
            (appointment, [appointed], False),
            (appointment + '\n' + duty, [appointed], False),
            (appointment + '\n' + duty, [appointed + '；乙方（签字）郑亮', date], True),
            ('乙方签署人：时云舒\n双方应共同核对交货清单。', ['乙方（签字）时云舒'], False),
            ('双方应核对本月应付款。\n' + duty, [], False),
            ('乙方委托时云舒作为本协议的签字人。', ['乙方（签字）时云舒', date], False),
            ('受托方指定时一平作为其签约代表。', ['受托方（签字）时一平'], False),
            ('甲方授权应清宁担任本合同项下的授权代表。', ['授权代表（签名）应清宁'], False),
            ('甲方指定应清宁作为本合同甲方的签署代表。', [appointed, date], False),
            ('乙方指定的本协议签署人为时云舒。', ['乙方（签字）时云舒'], False),
            ('甲方指定应付款为本合同的履行条件。\n' + duty, [], False),
        ]
        for i, (clause, tail, inline) in enumerate(cases):
            for count in (1, 2):
                with self.subTest(clause=clause, tail=tail, count=count):
                    before = [body] + clause.splitlines()
                    rows = before + tail
                    if inline:
                        rows = before[:-1] + [before[-1] + tail[0]] + tail[1:]
                    src = self.source('\n'.join(rows), f'predicate-{i}-{count}.docx')
                    result = self.result(src, 'notice_delivery')
                    risk = next(r for r in result['risks'] if r['id'] == 'notice_delivery')
                    result['risks'] = [dict(risk, id=f'append-{j}', revised=t)
                                       for j, t in enumerate(additions[:count])]
                    outputs = dr.emit_versions(src, result, self.root)
                    for kind in ('redline', 'clean'):
                        with zipfile.ZipFile(outputs[kind]['path']) as archive:
                            xml = ElementTree.fromstring(archive.read('word/document.xml'))
                        actual = [''.join(n.text or '' for n in p.iter(qn('w:t')))
                                  for p in xml.iter(qn('w:p'))]
                        self.assertEqual(actual, before + additions[:count] + tail, kind)
                        self.assertEqual(len(list(xml.iter(qn('w:ins')))), count if kind == 'redline' else 0)

        mixed = self.source('\n'.join([body, designated, signer, '乙方还应交付原件。', pair]))
        with self.assertRaisesRegex(ValueError, '签署区与正文交错'):
            build_revision_plan(mixed, self.result(mixed, 'notice_delivery'))

    def test_complex_signature_can_be_preceded_but_not_split(self):
        for index, separator in enumerate(('\t', '\n')):
            seal = '甲方（盖章）：' + separator + '乙方（盖章）：'
            src = self.source('本合同为服务合同。\n乙方概不负责。', f'seal{index}.docx')
            doc = Document(src)
            doc.add_paragraph(seal)
            doc.save(src)
            result = self.result(src, 'excessive_exemption,notice_delivery')
            notice = next(r['revised'] for r in result['risks'] if r['id'] == 'notice_delivery')
            for info in dr.emit_versions(src, result, self.root).values():
                self.assertEqual((info['applied'], info['appended']), (1, 1))
                self.assertTrue(parse_any_file(info['path']).endswith('\n' + notice + '\n' + seal))
        for separator in ('\t', '\n', '隐藏'):
            doc = Document()
            p = doc.add_paragraph('本合同为服务合同。')
            if separator == '隐藏':
                p.add_run(separator).font.hidden = True
                separator = ' '
            p.add_run('甲方（盖章）：' + separator + '乙方（盖章）：')
            doc.save(src)
            with self.assertRaisesRegex(ValueError, '不能安全拆分'):
                dr.redline(src, self.result(src, 'notice_delivery'), self.root / 'mixed.docx')
            self.assertFalse((self.root / 'mixed.docx').exists())

    def test_F03_append_anchor_split_inside_paragraph_preserves_replacement(self):
        src=self.source('本合同为买卖合同。买方对此概不负责。卖方：____ 买方：____')
        r=self.result(src,'excessive_exemption,notice_delivery')
        plan=build_revision_plan(src,r)
        notice=next(e for e in plan['entries'] if e['risk_id']=='notice_delivery')
        anchor=notice['edits'][0]['anchor']
        self.assertEqual(anchor['kind'],'before_text')
        self.assertGreater(anchor['offset'],0)
        out=dr.redline(str(src),r,str(self.root/'embedded.docx'),False)
        self.assertEqual((out['applied'],out['appended']),(1,1))
        text=parse_any_file(out['path'])
        self.assertNotIn('买方对此概不负责。',text)
        lines=text.splitlines()
        self.assertIn(notice['revised'],lines)
        self.assertLess(lines.index(notice['revised']),next(i for i,line in enumerate(lines) if line.startswith('卖方：')))
        self.assertTrue(text.endswith('卖方：____ 买方：____'))

    def test_F03_append_anchor_before_attachment_transition(self):
        src=self.source('本合同为服务合同。双方按约履行。\n（以上为本合同标准条款部分，以下连接本合同附属条款部分）')
        r=self.result(src,'notice_delivery')
        plan=build_revision_plan(src,r)
        notice=next(e for e in plan['entries'] if e['risk_id']=='notice_delivery')
        anchor=notice['edits'][0]['anchor']
        self.assertIn('以上为本合同标准条款部分',next(
            b['text'] for b in self._blocks(src) if b['block_id']==anchor['block_id']))
        out=dr.redline(str(src),r,str(self.root/'attachment.docx'),False)
        lines=parse_any_file(out['path']).splitlines()
        self.assertEqual(lines[-2],notice['revised'])
        self.assertTrue(lines[-1].startswith('（以上为本合同标准条款部分'))

    def test_F03_tampered_append_anchor_rejected(self):
        src=self.source('本合同为服务合同。\n甲方：________')
        r=self.result(src,'notice_delivery')
        plan=build_revision_plan(src,r)
        entry=next(e for e in plan['entries'] if e['risk_id']=='notice_delivery')
        entry['edits'][0]['anchor']['offset']=0
        entry['edits'][0]['anchor']['block_id']='body/999'
        with self.assertRaises(ValueError):
            dr.redline(str(src),r,str(self.root/'tampered.docx'),False,plan)
        self.assertFalse((self.root/'tampered.docx').exists())

    def _blocks(self,path):
        return docx_blocks(Document(path))

    def test_F10_risk_only_api_denied(self):
        src=self.source('乙方对损失概不负责。'); r=e.analyze(parse_any_file(str(src)),mode='risk-only')
        with self.assertRaises(ValueError): dr.redline(str(src),r,str(self.root/'r.docx'))
        self.assertFalse((self.root/'r.docx').exists())

    def test_F10_partial_preserves_other_sentence(self):
        text='乙方对损失概不负责。\n本合同押金1000元。'
        src=self.source(text); r=self.result(src)
        out=dr.redline(str(src),r,str(self.root/'r.docx'),False)
        self.assertEqual(out['applied'],1)
        self.assertIn('本合同押金1000元。',parse_any_file(out['path']))

    def test_F10_outside_scope_plan_rejected(self):
        src=self.source('乙方对损失概不负责。'); r=self.result(src); plan=build_revision_plan(src,r)
        plan['entries'][0]['risk_id']='notice_delivery'
        with self.assertRaises(ValueError): validate_plan(src,r,plan)

    def test_F11_missing_revised_never_deletes(self):
        src=self.source('乙方对损失概不负责。'); r=self.result(src)
        next(x for x in r['risks'] if x['id']=='excessive_exemption').pop('revised')
        out=dr.redline(str(src),r,str(self.root/'r.docx'),False)
        self.assertEqual(out['applied'],0); self.assertTrue(out['skipped'])
        self.assertEqual(parse_any_file(out['path']),parse_any_file(str(src)))

    def test_F12_old_comments_removed(self):
        src=self.source('乙方对损失概不负责。'); d=Document(src)
        dr._add_comments(d,[(100,'OLD_COMMENT')]); d.save(src)
        out=dr.redline(str(src),self.result(src),str(self.root/'r.docx'),False)
        with zipfile.ZipFile(out['path']) as z:
            self.assertNotIn('word/comments.xml',z.namelist())
            self.assertNotIn(b'commentReference',z.read('word/document.xml'))

    def test_F12_new_comments_and_revision_setting(self):
        src=self.source('乙方对损失概不负责。')
        out=dr.redline(str(src),self.result(src),str(self.root/'r.docx'),True)
        with zipfile.ZipFile(out['path']) as z:
            self.assertIn('word/comments.xml',z.namelist())
            self.assertIn(b'trackRevisions',z.read('word/settings.xml'))
            self.assertNotIn(b'trackChanges',z.read('word/settings.xml'))

    def test_F01_redline_same_source_denied(self):
        src=self.source('乙方对损失概不负责。'); before=file_hash(src)
        with self.assertRaises(ValueError): dr.redline(str(src),self.result(src),str(src))
        self.assertEqual(file_hash(src),before)

    def test_F01_two_versions_preflight(self):
        src=self.source('乙方对损失概不负责。'); paths=dr.version_paths(src,self.root)
        Path(paths[1]).write_bytes(b'existing')
        with self.assertRaises(FileExistsError): dr.emit_versions(str(src),self.result(src),str(self.root))
        self.assertFalse(Path(paths[0]).exists()); self.assertEqual(Path(paths[1]).read_bytes(),b'existing')

    def test_version_names_reserve_suffix_bytes_and_keep_exclusive_publication(self):
        suffixes = ('_审查修订版.docx', '_审查清洁版.docx')
        budget = 255 - len(suffixes[0].encode())
        prefix = 'a' * (budget - 2)
        for end, kept in [('ab', 'ab'), ('abc', 'ab'), ('😀', ''), ('合同', '')]:
            src = self.source('乙方对损失概不负责。', prefix + end + '.docx')
            paths = dr.version_paths(src, self.root)
            self.assertEqual([Path(path).name for path in paths], [prefix + kept + suffix for suffix in suffixes])
        before = file_hash(src)
        Path(paths[1]).write_bytes(b'existing')
        with self.assertRaises(FileExistsError):
            dr.emit_versions(src, self.result(src), self.root)
        self.assertFalse(Path(paths[0]).exists())
        self.assertEqual(Path(paths[1]).read_bytes(), b'existing')
        self.assertEqual(file_hash(src), before)

    def test_masked_numeric_temp_directory_does_not_change_staging_path(self):
        src = self.source('乙方对任何损失概不负责。')
        stage = self.root / '编号10000000000'
        stage.mkdir()
        with patch.object(tempfile, 'tempdir', str(stage)):
            both = dr.emit_versions(src, self.result(src), self.root)
        for kind in ('redline', 'clean'):
            self.assertEqual(file_hash(both[kind]['path']), both[kind]['output_sha256'])

    def test_two_versions_identical_visible_text(self):
        src=self.source('乙方对损失概不负责。')
        out=dr.emit_versions(str(src),self.result(src),str(self.root))
        self.assertEqual(parse_any_file(out['redline']['path']),parse_any_file(out['clean']['path']))
        with zipfile.ZipFile(out['redline']['path']) as z:
            red=z.read('word/document.xml')
            self.assertIn(b'<w:ins',red); self.assertIn(b'<w:del',red)
            self.assertIn('word/comments.xml',z.namelist())
        with zipfile.ZipFile(out['clean']['path']) as z:
            clean=z.read('word/document.xml')
            self.assertNotIn(b'<w:ins',clean); self.assertNotIn(b'<w:del',clean); self.assertNotIn(b'<w:delText',clean)
            self.assertNotIn('word/comments.xml',z.namelist())
        self.assertEqual(out['clean']['compatibility']['insertions'],0)
        self.assertEqual(out['clean']['compatibility']['deletions'],0)
        self.assertFalse(out['clean']['compatibility']['tracking_enabled'])

    def test_only_current_paragraph_mark_deletions_require_a_merge(self):
        src = self.source('乙方对任何损失概不负责。\n保留内容。')
        doc = Document(src)
        para = doc.paragraphs[1]._p
        props = OxmlElement('w:rPr')
        props.append(OxmlElement('w:del'))
        old = OxmlElement('w:pPrChange')
        old_props = OxmlElement('w:pPr')
        old_props.append(props)
        old.append(old_props)
        para.get_or_add_pPr().append(old)
        deleted = OxmlElement('w:del')
        run = OxmlElement('w:r')
        text = OxmlElement('w:delText')
        text.text = '旧删除内容'
        run.append(text)
        deleted.append(run)
        para.append(deleted)
        doc.save(src)
        out = dr.emit_versions(src, self.result(src), self.root)
        self.assertEqual(out['clean']['applied'], 1)
        self.assertEqual(Document(out['clean']['path']).paragraphs[1].text, '保留内容。')
        para.get_or_add_pPr().append(copy.deepcopy(props))
        with self.assertRaisesRegex(ValueError, '已删除的段落标记'):
            dr._accept_revisions_in_root(doc.element)

    def test_moving_a_paragraph_break_requires_a_merge_but_moving_text_does_not(self):
        def tag(local, ident, **attrs):
            node = OxmlElement('w:' + local)
            node.set(qn('w:id'), str(ident))
            for key, value in attrs.items():
                node.set(qn('w:' + key), value)
            return node

        actor = dict(author='原审阅人', date='2026-12-25T10:00:00Z')
        for move_break in (True, False):
            with self.subTest(move_break=move_break):
                prefix = '除非已按约交货，' if move_break else '核对履约记录。'
                src = self.source(prefix + '\n乙方对任何损失概不负责。\n\n保留内容。')
                doc = Document(src)
                for p, direction, base in [(doc.paragraphs[0]._p, 'moveFrom', 10),
                                           (doc.paragraphs[2]._p, 'moveTo', 20)]:
                    p.append(tag(direction + 'RangeStart', base, name='move1', **actor))
                    move = tag(direction, base + 1, **actor)
                    run = OxmlElement('w:r')
                    text = OxmlElement('w:delText' if direction == 'moveFrom' else 'w:t')
                    text.text = '双方应核对库存。'
                    run.append(text)
                    move.append(run)
                    p.append(move)
                    end = tag(direction + 'RangeEnd', base)
                    if move_break:
                        props = OxmlElement('w:rPr')
                        props.append(tag(direction, base + 2, **actor))
                        p.get_or_add_pPr().append(props)
                        p.addnext(end)
                    else:
                        p.append(end)
                doc.save(src)
                if move_break:
                    with self.assertRaisesRegex(ValueError, '段落标记'):
                        build_revision_plan(src, self.result(src))
                    with self.assertRaisesRegex(ValueError, '段落标记'):
                        dr._accept_revisions_in_root(doc.element)
                else:
                    out = dr.emit_versions(src, self.result(src), self.root)
                    self.assertEqual(out['clean']['applied'], 1)
                    for kind in ('redline', 'clean'):
                        lines = parse_any_file(out[kind]['path']).splitlines()
                        self.assertEqual(lines[0], prefix)
                        self.assertEqual(lines[2:], ['双方应核对库存。', '保留内容。'])

    def test_clean_accepts_tracked_deleted_table_row_and_cell(self):
        src=self.source('乙方对任何损失概不负责。\n保留内容。')
        d=Document(src); table=d.add_table(rows=3,cols=2)
        for r,texts in enumerate((('表头A','表头B'),('正常格','删除格'),('删除整行','行二'))):
            for c,text in enumerate(texts): table.cell(r,c).text=text
        trPr=table.rows[2]._tr.get_or_add_trPr()
        row_del=OxmlElement('w:del'); row_del.set(qn('w:id'),'501'); row_del.set(qn('w:author'),'原审阅人'); trPr.append(row_del)
        tcPr=table.cell(1,1)._tc.get_or_add_tcPr()
        cell_del=OxmlElement('w:cellDel'); cell_del.set(qn('w:id'),'502'); cell_del.set(qn('w:author'),'原审阅人'); tcPr.append(cell_del)
        d.save(src)
        self.assertEqual(parse_any_file(str(src)).splitlines()[2:], ['表头A','表头B','正常格'])
        self.assertEqual(_parse_docx(str(src), 'original').splitlines()[-3:], ['删除格','删除整行','行二'])
        r=self.result(src); out=dr.redline(str(src),r,str(self.root/'clean.docx'),False)
        tracked = dr.redline(str(src), r, str(self.root / 'tracked.docx'), True)
        self.assertEqual(parse_any_file(tracked['path']), parse_any_file(out['path']))
        self.assertEqual(out['applied'],1)
        revised=next(x['revised'] for x in r['risks'] if x['id']=='excessive_exemption')
        self.assertEqual(parse_any_file(out['path']),'\n'.join([revised,'保留内容。','表头A','表头B','正常格']))
        with zipfile.ZipFile(out['path']) as z:
            xml=z.read('word/document.xml').decode('utf-8')
            self.assertNotIn('删除整行',xml); self.assertNotIn('删除格',xml)
            for tag in ('ins','del','delText','cellDel','cellIns','cellMerge'):
                self.assertNotIn('<w:'+tag,xml)


if __name__=='__main__':
    unittest.main(verbosity=2)
