"""LLM-first protocol tests: guidance prompt, evidence validation and real writeback.

These tests do not call any model. They verify the deterministic contract around a
model draft: the protocol guides the LLM, unverifiable output is rejected with
feedback, and only validated edits reach the existing tracked-changes writer.
"""
import copy
import json
import sys
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from docx import Document
import llm_review as lr
import report_writer as rw

PARAS = [
    '二手设备买卖合同',
    '甲方（出卖人）：测试卖方甲',
    '乙方（买受人）：测试买方乙',
    '第一条 标的与价款',
    '乙方向甲方购买TEST-MODEL-01设备一台，合同总价款为人民币12,000元。',
    '第二条 交付',
    '甲方应于2026年12月22日交付设备。',
    '第三条 付款',
    '乙方应在收货后及时付款。',
    '第四条 违约责任',
    '任何一方违约的，应承担违约责任。',
    '第五条 争议解决',
    '因本合同发生争议，由合同签订地人民法院管辖。',
    '甲方（签字）：测试卖方甲',
    '乙方（签字）：测试买方乙',
    '签订日期：2026年12月22日',
]


def text_of(block_id):
    return PARAS[int(block_id.split('/')[-1])]


class LlmReviewTests(unittest.TestCase):
    def setUp(self):
        self.td = tempfile.TemporaryDirectory(prefix='llm-review-test-')
        self.root = Path(self.td.name)
        self.source = self.root / 'sample.docx'
        doc = Document()
        for line in PARAS:
            doc.add_paragraph(line)
        doc.save(self.source)
        self.bid = {}
        _, blocks = lr.load_docx(str(self.source))
        for block in blocks:
            self.bid[block['text']] = block['block_id']
        self.prompt = lr.build_prompt(self.source, '乙方', 'full-fix', '设备买卖')

    def tearDown(self):
        self.td.cleanup()

    def base_draft(self):
        p = PARAS
        b = self.bid
        return {
            'contract_understanding': {
                'contract_type': '买卖合同（二手设备买卖）',
                'type_reasoning': '一方转移设备所有权，另一方支付价款，属于买卖合同；不能仅凭文件名称判断。',
                'our_role': '乙方',
                'parties': [{'name': '测试卖方甲', 'capacity': '出卖人/甲方'}, {'name': '测试买方乙', 'capacity': '买受人/乙方'}],
                'subject_matter': 'TEST-MODEL-01设备一台，价款人民币12,000元。',
                'performance_structure': ['甲方于2026年12月22日交付设备', '乙方收货后付款（期限约定不明）'],
                'cross_references': ['付款条款未引用验收标准；违约责任未与具体义务对应。'],
                'summary': '测试买方乙向测试卖方甲购买一台设备，我方为买受人。',
            },
            'findings': [
                {'id': 'F1', 'category': '付款义务可操作性', 'severity': 'high', 'title': '付款时间仅写“及时”，履行期限不明确',
                 'block_ids': [b[p[8]]], 'quote': p[8],
                 'analysis': '“及时”没有可计算的起算点，乙方无法确定何时付款，甲方也可能据此主张逾期。',
                 'agreed_consequence': '付款期限约定不明，需依补充协议或交易习惯确定，易生争议。',
                 'statutory_analysis': '即使期限约定不明，也不等于乙方无须付款；可能依法律关于履行期限确定和逾期责任的规则处理，具体适用待律师核验。',
                 'legal_basis_candidates': ['《中华人民共和国民法典》关于合同履行期限确定及买受人支付价款义务的条文（具体条号待核验）'],
                 'recommendation': '将付款期限写成明确的工作日及计算起点，并与交付验收衔接。', 'action': 'replace'},
                {'id': 'F2', 'category': '违约责任可操作性', 'severity': 'high', 'title': '违约责任无计算方式，等于未约定具体救济',
                 'block_ids': [b[p[10]]], 'quote': p[10],
                 'analysis': '仅写承担违约责任，没有违约金基数、比例、起算日与上限，无法直接计算。',
                 'agreed_consequence': '难以依约主张具体违约金数额。',
                 'statutory_analysis': '未约定违约金不当然等于没有责任，守约方仍可能依法主张继续履行、赔偿损失等；具体责任与举证待律师判断。',
                 'legal_basis_candidates': ['《中华人民共和国民法典》关于违约责任与损失赔偿的条文（候选，待核验）'],
                 'recommendation': '分别约定甲方逾期交付和乙方逾期付款的计算方式、起算日及上限。', 'action': 'replace'},
                {'id': 'F3', 'category': '缺失条款', 'severity': 'medium', 'title': '未约定保密义务',
                 'block_ids': [], 'quote': '',
                 'analysis': '设备交易中可能交接受图纸、参数等经营信息，合同没有保密范围和期限。',
                 'agreed_consequence': '不存在约定保密义务。',
                 'statutory_analysis': '是否可依反不正当竞争或商业秘密规则获得保护取决于信息是否符合法定要件及披露行为，不能以合同未约定否定可能的法定保护；待律师核验。',
                 'legal_basis_candidates': ['《中华人民共和国反不正当竞争法》关于商业秘密的条文（候选，待核验）'],
                 'recommendation': '补充保密信息范围、期限及法定例外。', 'action': 'append'},
                {'id': 'F4', 'category': '争议解决', 'severity': 'low', 'title': '合同签订地管辖可能带来异地应诉成本',
                 'block_ids': [b[p[12]]], 'quote': p[12],
                 'analysis': '签订地未必等同我方所在地，乙方作为原告时可能增加成本。',
                 'agreed_consequence': '如约定有效，可能由签订地法院管辖。',
                 'statutory_analysis': '协议管辖需符合法定连接点与形式要求，是否有效待律师核验。',
                 'legal_basis_candidates': ['《中华人民共和国民事诉讼法》关于协议管辖的条文（候选，待核验）'],
                 'recommendation': '结合谈判地位考虑改为被告住所地或乙方所在地法院，并核实合法性。', 'action': 'advice_only'},
                {'id': 'F5', 'category': '标的与质量', 'severity': 'medium', 'title': '质量标准与验收依据不明确',
                 'block_ids': [b[p[4]]], 'quote': p[4],
                 'analysis': '合同只写型号与价款，没有成色、质量等级及验收标准，乙方难以拒收或主张瑕疵。',
                 'agreed_consequence': '只能依法律补充解释质量标准，争议风险较高。',
                 'statutory_analysis': '质量要求不明确时可能依法律关于质量条款补充规则处理；是否构成瑕疵及救济待律师核验。',
                 'legal_basis_candidates': ['《中华人民共和国民法典》关于买卖合同标的物质量及瑕疵责任的条文（候选，待核验）'],
                 'recommendation': '先向经办人确认设备成色、检测标准及验收方式，再决定是否补充修订。', 'action': 'advice_only'},
            ],
            'edits': [
                {'finding_id': 'F1', 'action': 'replace', 'block_id': b[p[8]], 'target_quote': p[8],
                 'revised': '乙方应于设备验收合格后3个工作日内一次性支付全部价款人民币12,000元。', 'reason': '把“及时”换成可计算的起算日与期限。'},
                {'finding_id': 'F2', 'action': 'replace', 'block_id': b[p[10]], 'target_quote': p[10],
                 'revised': '甲方逾期交付的，每逾期一日按合同总价款的0.05%向乙方支付违约金，累计不超过合同总价款的10%；乙方逾期付款的，按未付款项每日0.05%支付违约金，累计不超过未付款项的10%。',
                 'reason': '把责任方式、基数、起算日与上限写清。'},
                {'finding_id': 'F3', 'action': 'append',
                 'revised': '双方对履约中知悉的对方商业秘密承担保密义务，保密期限至合同终止后三年。',
                 'anchor_hint': '可放在争议解决条款之后', 'reason': '补充必要的保密安排。'},
            ],
            'questions': [
                {'id': 'Q1', 'related_finding_ids': ['F5'], 'issue': '设备成色与验收标准不明确',
                 'ask': '请确认设备成色、是否为全新或二手、需符合的质量等级及验收检测方式。',
                 'why_it_matters': '这些事实决定质量条款和验收条款如何写具体，不能由模型虚构。'},
            ],
            'assumptions': ['假设价款为含税总价；如不含税需调整付款条款。'],
            'not_reviewed': ['甲方实际履约能力与设备现状未核实。'],
            'overall_conclusion': '付款期限、违约责任和质量标准存在主要风险，建议优先补实付款与质量参数并与对方协商修订。',
        }

    def compile_ok(self, draft=None, role='乙方', mode='full-fix'):
        result, errors = lr.compile_draft(self.source, draft or self.base_draft(), role, mode, '测试模型桩')
        self.assertEqual(errors, [], errors)
        self.assertIsNotNone(result)
        return result

    def test_prompt_is_guided_by_protocol_and_contains_real_blocks(self):
        self.assertEqual(self.prompt['protocol_version'], lr.PROTOCOL_VERSION)
        system, user = self.prompt['messages'][0]['content'], self.prompt['messages'][1]['content']
        for phrase in ('读懂交易', '实质审查', '法律分析', '起草修订', '自我复核与追问', '不得把关键词命中', 'advice_only', 'questions'):
            self.assertIn(phrase, system)
        self.assertIn('role（审查立场）：乙方', user)
        self.assertIn('contract_type_hint（仅供参考，不是判型结论）：设备买卖', user)
        for line in PARAS:
            self.assertIn(json.dumps(line, ensure_ascii=False), user)
        self.assertEqual(self.prompt['context']['block_count'], len(PARAS))
        self.assertNotIn('risk_engine', json.dumps(self.prompt, ensure_ascii=False))

    def test_compile_maps_llm_findings_to_verified_evidence_and_plan(self):
        result = self.compile_ok()
        self.assertEqual(result['review_engine'], 'llm')
        self.assertEqual(result['role'], '乙方')
        self.assertEqual(result['contract_type'], '买卖合同（二手设备买卖）')
        self.assertEqual([r['fix_scope'] for r in result['risks']], ['in', 'in', 'in', 'out', 'out'])
        self.assertEqual(result['outcome'], 'edits_proposed')
        self.assertEqual(len(result['questions']), 1)
        self.assertIn('甲方实际履约能力', ' '.join(result['not_reviewed']))
        # Evidence is located in the real document, not trusted from model offsets.
        for finding in result['findings']:
            for ev in finding['evidence']:
                self.assertEqual(ev['text_hash'], lr.text_hash(ev['quote']))
                self.assertIn(ev['quote'], text_of(ev['block_id']))
        plan = lr.build_revision_plan(str(self.source), result)
        self.assertEqual(len(plan['entries']), 3)
        self.assertTrue(all(e['status'] == 'ready' for e in plan['entries']))
        append_entry = next(e for e in plan['entries'] if e['risk_id'] == 'F3')
        self.assertEqual(append_entry['edits'][0]['action'], 'append')
        self.assertEqual(append_entry['edits'][0]['anchor']['kind'], 'before_text')
        replace_entry = next(e for e in plan['entries'] if e['risk_id'] == 'F1')
        self.assertRegex(replace_entry['revised'], '验收合格后3个工作日')

    def test_review_emits_real_tracked_changes_clean_copy_and_report_only_from_validated_edits(self):
        before = lr.file_hash(str(self.source))
        out = self.root / 'out' / 'report.json'
        summary = lr.review_contract(str(self.source), self.base_draft(), '乙方', 'full-fix', '测试模型桩', str(out), True)
        self.assertTrue(summary['success'], summary)
        self.assertEqual(summary['outcome'], 'revisions_emitted')
        self.assertEqual(lr.file_hash(str(self.source)), before, '原件必须保持不变')
        envelope = json.loads(out.read_text(encoding='utf-8'))
        data = envelope['data']
        red = data['emitted']['redline']; clean = data['emitted']['clean']
        self.assertEqual((red['applied'], red['appended']), (2, 1))
        self.assertEqual((clean['applied'], clean['appended']), (2, 1))
        self.assertTrue(red['readback_verified'] and clean['readback_verified'])
        self.assertEqual(red['skipped'], [])
        red_path = Path(red['path']); clean_path = Path(clean['path'])
        self.assertTrue(red_path.is_file() and clean_path.is_file())
        with ZipFile(red_path) as z:
            xml = z.read('word/document.xml').decode('utf-8')
            comments = z.read('word/comments.xml').decode('utf-8')
            self.assertGreaterEqual(xml.count('<w:ins '), 3)
            self.assertGreaterEqual(xml.count('<w:del '), 2)
            self.assertEqual(comments.count('<w:comment '), 3)
            self.assertIn('LLM审查建议', comments)
            self.assertIn('模型审查建议稿', comments)
            self.assertNotIn('以引擎规则为底稿', comments)
        with ZipFile(clean_path) as z:
            self.assertNotIn('word/comments.xml', z.namelist())
            clean_xml = z.read('word/document.xml').decode('utf-8')
            self.assertNotIn('<w:ins ', clean_xml)
            self.assertNotIn('<w:del ', clean_xml)
            self.assertIn('验收合格后3个工作日内一次性支付', clean_xml)
            self.assertIn('保密期限至合同终止后三年', clean_xml)
        # New clause sits before the signature blocks, not at document end.
        clean_doc = Document(str(clean_path))
        full = '\n'.join(p.text for p in clean_doc.paragraphs)
        self.assertLess(full.index('保密期限至合同终止后三年'), full.index('甲方（签字）'))
        # Report is a human-readable LLM-first draft with explicit provenance.
        md = rw.render_markdown(data)
        for phrase in ('LLM 主审', '待执业律师核验', '读懂交易', '付款义务可操作性', 'F5', '需要追问/补充',
                       '请确认设备成色', '未审/无法确认事项', '替换 2 处、新增 1 处', '桌面实测=False', '未约定不当然等于没有法律责任'):
            self.assertIn(phrase, md)
        self.assertNotIn('规则筛查', md)
        self.assertEqual(data['reviewer']['label'], '测试模型桩')

    def test_append_only_is_valid_tracked_revision_without_forced_deletion(self):
        draft = self.base_draft()
        draft['findings'] = [f for f in draft['findings'] if f['id'] == 'F3']
        draft['edits'] = [e for e in draft['edits'] if e['finding_id'] == 'F3']
        draft['questions'] = []
        out = self.root / 'append-only' / 'report.json'
        summary = lr.review_contract(str(self.source), draft, '乙方', 'full-fix', '测试模型桩', str(out), True)
        self.assertTrue(summary['success'], summary)
        data = json.loads(out.read_text(encoding='utf-8'))['data']
        red = data['emitted']['redline']
        self.assertEqual((red['applied'], red['appended']), (0, 1))
        self.assertEqual(red['compatibility']['insertions'], 1)
        self.assertEqual(red['compatibility']['deletions'], 0)
        self.assertEqual(red['compatibility']['comments'], 1)
        self.assertTrue(Path(red['path']).is_file())
        self.assertTrue(Path(data['emitted']['clean']['path']).is_file())

    def test_advice_only_needs_no_forced_redline_and_emits_report(self):
        draft = self.base_draft()
        draft['findings'] = [f for f in draft['findings'] if f['id'] in ('F4', 'F5')]
        draft['edits'] = []
        out = self.root / 'advice' / 'report.json'
        summary = lr.review_contract(str(self.source), draft, '乙方', 'full-fix', '测试模型桩', str(out), True)
        self.assertTrue(summary['success'], summary)
        self.assertEqual(summary['outcome'], 'no_revisions')
        self.assertIsNone(summary['emitted'])
        self.assertTrue(out.is_file())
        self.assertEqual(list((self.root / 'advice').glob('*.docx')), [], '不得为了过关伪造修订文件')
        data = json.loads(out.read_text(encoding='utf-8'))['data']
        self.assertNotIn('emitted', data)
        md = rw.render_markdown(data)
        self.assertIn('未提出可执行修订', md)
        self.assertIn('仅提示/建议', md)

    def assert_invalid(self, draft, expected, role='乙方', mode='full-fix'):
        result, errors = lr.compile_draft(self.source, draft, role, mode, '测试模型桩')
        self.assertIsNone(result)
        joined = '\n'.join(errors)
        self.assertIn(expected, joined)
        return joined

    def test_rejects_fabricated_or_ambiguous_quote(self):
        d = self.base_draft(); d['findings'][0]['quote'] = '乙方应在收货后立即付款。'
        self.assert_invalid(d, '不是 block_ids 所指原文的逐字摘录')
        # An ambiguous quote repeated in the listed blocks must be rejected, not guessed.
        ambiguous = self.root / 'ambiguous.docx'
        doc = Document()
        doc.add_paragraph('设备。')
        doc.add_paragraph('设备。')
        doc.save(ambiguous)
        _, blocks = lr.load_docx(str(ambiguous))
        ids = [b['block_id'] for b in blocks]
        d = self.base_draft()
        d['findings'][0]['block_ids'] = ids
        d['findings'][0]['quote'] = '设备。'
        result, errors = lr.compile_draft(ambiguous, d, '乙方', 'full-fix')
        self.assertIsNone(result)
        self.assertIn('出现 2 次，无法唯一定位', '\n'.join(errors))

    def test_rejects_partial_sentence_target_and_wrong_block(self):
        d = self.base_draft(); d['edits'][0]['target_quote'] = '及时付款'
        self.assert_invalid(d, '完整句段')
        d = self.base_draft(); d['edits'][0]['block_id'] = self.bid[PARAS[6]]
        self.assert_invalid(d, '不是所在正文块的逐字原文')
        d = self.base_draft(); d['edits'][0]['target_quote'] = '乙方应在收货后及时付款'
        self.assert_invalid(d, '完整句段')

    def test_rejects_placeholder_revised_text(self):
        d = self.base_draft(); d['edits'][0]['revised'] = '乙方应于验收合格后【待填】个工作日内支付。'
        self.assert_invalid(d, '不得包含【…】或连续下划线等占位符')
        d = self.base_draft(); d['edits'][2]['revised'] = '保密期限为____年。'
        self.assert_invalid(d, '占位符')

    def test_rejects_wrong_role_and_action_inconsistency(self):
        d = self.base_draft(); d['contract_understanding']['our_role'] = '甲方'
        self.assert_invalid(d, '必须站在给定立场审查')
        d = self.base_draft(); d['findings'][3]['action'] = 'replace'
        self.assert_invalid(d, '必须在 edits 中提供恰好一条对应的可执行编辑')
        d = self.base_draft(); d['edits'] = [e for e in d['edits'] if e['finding_id'] != 'F1']
        self.assert_invalid(d, 'findings[F1]')
        d = self.base_draft(); d['edits'].append({'finding_id': 'F9', 'action': 'replace', 'block_id': self.bid[PARAS[8]], 'target_quote': PARAS[8], 'revised': 'x。', 'reason': ''})
        self.assert_invalid(d, '引用不存在的 finding')
        d = self.base_draft(); d['edits'].append({'finding_id': 'F4', 'action': 'append', 'revised': '新增。', 'reason': ''})
        self.assert_invalid(d, '不允许附带编辑')

    def test_rejects_overlapping_replace_targets_and_unknown_block(self):
        d = self.base_draft()
        d['findings'].append({'id': 'F6', 'category': '重复编辑', 'severity': 'low', 'title': '与F2重叠', 'block_ids': [self.bid[PARAS[10]]], 'quote': PARAS[10], 'analysis': '测试重叠。', 'agreed_consequence': '', 'statutory_analysis': '', 'legal_basis_candidates': [], 'recommendation': '测试。', 'action': 'replace'})
        d['edits'].append({'finding_id': 'F6', 'action': 'replace', 'block_id': self.bid[PARAS[10]], 'target_quote': PARAS[10], 'revised': '另一种写法。', 'reason': '测试'})
        self.assert_invalid(d, '替换区间重叠')
        d = self.base_draft(); d['findings'][0]['block_ids'] = ['body/999']
        self.assert_invalid(d, '不存在的 block_id')

    def test_risk_only_rejects_edits_and_accepts_advice(self):
        d = self.base_draft()
        self.assert_invalid(d, 'edits 必须为空', mode='risk-only')
        d['findings'] = [f for f in d['findings'] if f['id'] in ('F4', 'F5')]; d['edits'] = []
        result, errors = lr.compile_draft(self.source, d, '乙方', 'risk-only', '测试模型桩')
        self.assertEqual(errors, [])
        self.assertEqual(result['risks'][0]['fix_scope'], 'out')
        self.assertTrue(all(r['origin'] == 'llm' for r in result['risks']))


if __name__ == '__main__':
    unittest.main(verbosity=2)
