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
from unittest.mock import patch
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from docx import Document
from docx.enum.style import WD_STYLE_TYPE
from docx.oxml import OxmlElement
import llm_review as lr
import report_writer as rw
import review_scale as rs
import long_contract as lc
import report_parts as rp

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
            'applicability': {
                'proposed_scale': 'standard',
                'basis': '一次性二手设备买卖，正文15块、无表格；付款与违约责任有可执行修订，按标准审查。',
                'characteristics': ['正文15块、约550字', '一次性设备买卖', '无表格、无附件', '存在可执行替换与新增修订'],
            },
            'contract_understanding': {
                'contract_type': '买卖合同（二手设备买卖）',
                'type_reasoning': '一方转移设备所有权，另一方支付价款，属于买卖合同；不能仅凭文件名称判断。',
                'our_role': '乙方',
                'parties': [{'name': '测试卖方甲', 'capacity': '出卖人/甲方'}, {'name': '测试买方乙', 'capacity': '买受人/乙方'}],
                'subject_matter': 'TEST-MODEL-01设备一台，价款人民币12,000元。',
                'summary': '测试买方乙向测试卖方甲购买一台设备，我方为买受人。',
                'transaction_purpose': '推断为取得一台二手设备用于测试经营使用；真实用途未提供，待确认。',
                'review_purpose': 'actual_transaction',
                'quality_profile': 'commercial',
                'depth_reasoning': '为签署做标准审查；合同篇幅较短但涉及付款、质量、违约与保密，乙方为买受人、付款期限约定不明，需重点补实可履行与可救济。',
                'classification': [
                    {'axis': 'typicality', 'assessment': '典型买卖合同（设备买卖）；名实相符。'},
                    {'axis': 'reciprocity', 'assessment': '双务合同，甲方交付设备、乙方支付价款；付款在验收后，涉及先后履行。'},
                    {'axis': 'onerousness', 'assessment': '有偿，以价款换取设备所有权。'},
                    {'axis': 'continuity', 'assessment': '一次性交易，约定了交付日但未约定期限与终止。'},
                    {'axis': 'formality', 'assessment': '非要式书面合同即可；是否需登记/审批取决于设备类型，待核实。'},
                    {'axis': 'standard_terms', 'assessment': '从文本看为个别协商的简易文本，未见格式条款提示说明；待确认是否供重复使用。'},
                    {'axis': 'accessory', 'assessment': '主合同，无单独从合同/担保文件提交。'},
                    {'axis': 'negotiated', 'assessment': '固定打印文本且有“及时”等留白，未见附件；手填/改动处需核对。'},
                ],
                'four_functions': [
                    {'module': '交易主体', 'block_ids': [b[p[1]], b[p[2]]], 'assessment': '列明甲乙方称谓与名称，但未写证件号、住所、送达地址、授权与主体资格材料。', 'gaps': ['主体资格、授权、送达地址未提供']},
                    {'module': '交易内容', 'block_ids': [b[p[4]]], 'assessment': '列明型号、数量一台和总价，未写质量标准、成色、配套及验收标准。', 'gaps': ['质量标准与验收依据缺失']},
                    {'module': '交易方式', 'block_ids': [b[p[6]], b[p[8]]], 'assessment': '约定交付日和付款，但付款仅写“及时”，未写验收、开票、风险/所有权转移、通知送达。', 'gaps': ['付款期限不明确', '验收/风险转移缺失']},
                    {'module': '问题处理', 'block_ids': [b[p[10]], b[p[12]]], 'assessment': '有违约责任与法院管辖的一般约定，但无违约计算方式、保密、不可抗力、解除与通知程序。', 'gaps': ['违约责任不可计算', '解除/通知缺失']},
                ],
                'performance_chain': [
                    {'step': '签约/生效', 'actor': '甲乙双方', 'timing': '签订日期2026-12-22', 'action': '签署合同', 'standard_or_deliverable': '签字盖章文本', 'evidence': '合同原件', 'failure_handling': '合同未约定成立/生效条件与授权文件', 'block_ids': [b[p[14]], b[p[15]]]},
                    {'step': '交付', 'actor': '甲方', 'timing': '2026-12-22', 'action': '交付设备', 'standard_or_deliverable': '质量/成色标准缺失', 'evidence': '无签收单/验收单约定', 'failure_handling': '逾期责任不可计算', 'block_ids': [b[p[6]]]},
                    {'step': '验收', 'actor': '乙方', 'timing': '未约定', 'action': '检验设备', 'standard_or_deliverable': '无验收标准与程序', 'evidence': '无验收记录要求', 'failure_handling': '未约定视为验收或异议期', 'block_ids': []},
                    {'step': '付款', 'actor': '乙方', 'timing': '收货后“及时”', 'action': '支付价款12,000元', 'standard_or_deliverable': '一次性支付', 'evidence': '无发票/付款凭证安排', 'failure_handling': '逾期付款责任不明', 'block_ids': [b[p[8]]]},
                ],
                'key_timeline': ['约定交付日2026-12-22；签订日期2026-12-22；付款仅有“及时”，无起止点。'],
                'key_amount_chain': ['合同总价款人民币12,000元；数量一台；未约定含税/发票及违约金计算基数。'],
                'files_and_precedence': ['仅见正文，无附件、报价单或验收标准；未提交材料待确认。'],
                'cross_references': ['付款条款未引用验收标准；违约责任未与具体义务对应。'],
                'preliminary_red_flags': ['付款期限留白式“及时”；无验收标准；无保密。'],
            },
            'findings': [
                {'id': 'F1', 'priority': 'orange', 'category': '付款义务可操作性', 'title': '付款时间仅写“及时”，履行期限不明确',
                 'module': '交易方式', 'issue_nature': 'clarity', 'opinion_type': 'suggest',
                 'lenses': ['reality_vs_ideal', 'clause_vs_clause'],
                 'block_ids': [b[p[8]]], 'quote': p[8], 'related_quotes': [],
                 'analysis': '“及时”没有可计算的起算点，乙方无法确定何时付款，甲方也可能据此主张逾期。',
                 'agreed_consequence': '付款期限约定不明，需依补充协议或交易习惯确定，易生争议。',
                 'statutory_analysis': '即使期限约定不明，也不等于乙方无须付款；可能依法律关于履行期限确定和逾期责任的规则处理，具体适用待律师核验。',
                 'legal_basis_candidates': ['《中华人民共和国民法典》关于合同履行期限确定及买受人支付价款义务的条文（具体条号待核验）'],
                 'recommendation': '将付款期限写成明确的工作日及计算起点，并与交付验收衔接。',
                 'options': {'primary': '验收合格后3个工作日内一次性支付全款。', 'fallback': '以交付签收为付款起算，质量异议另设期限。', 'bottom_line': '若对方坚持“及时”，在履约中书面催告并固定付款到期日证据。'},
                 'action': 'replace'},
                {'id': 'F2', 'priority': 'orange', 'category': '违约责任可操作性', 'title': '违约责任无计算方式，等于未约定具体救济',
                 'module': '问题处理', 'issue_nature': 'clarity', 'opinion_type': 'warn',
                 'lenses': ['reality_vs_ideal', 'clause_vs_clause', 'agreed_vs_statutory'],
                 'block_ids': [b[p[10]]], 'quote': p[10],
                 'related_quotes': [{'block_id': b[p[8]], 'quote': p[8]}],
                 'analysis': '仅写承担违约责任，没有违约金基数、比例、起算日与上限，无法直接计算。',
                 'agreed_consequence': '难以依约主张具体违约金数额。',
                 'statutory_analysis': '未约定违约金不当然等于没有责任，守约方仍可能依法主张继续履行、赔偿损失等；具体责任与举证待律师判断。',
                 'legal_basis_candidates': ['《中华人民共和国民法典》关于违约责任与损失赔偿的条文（候选，待核验）'],
                 'recommendation': '分别约定甲方逾期交付和乙方逾期付款的计算方式、起算日及上限。',
                 'options': {'primary': '分别约定逾期交付/逾期付款的日违约金、基数与累计上限。', 'fallback': '至少约定按未履行部分价款的日比例计算并设合理上限。', 'bottom_line': '若对方拒绝违约金，保留依法主张实际损失并在履约中累计损失证据。'},
                 'action': 'replace'},
                {'id': 'F3', 'priority': 'yellow', 'category': '缺失条款', 'title': '未约定保密义务',
                 'module': '问题处理', 'issue_nature': 'structure', 'opinion_type': 'suggest',
                 'lenses': ['reality_vs_ideal'],
                 'block_ids': [], 'quote': '', 'related_quotes': [],
                 'analysis': '设备交易中可能交接受图纸、参数等经营信息，合同没有保密范围和期限。',
                 'agreed_consequence': '不存在约定保密义务。',
                 'statutory_analysis': '是否可依反不正当竞争或商业秘密规则获得保护取决于信息是否符合法定要件及披露行为，不能以合同未约定否定可能的法定保护；待律师核验。',
                 'legal_basis_candidates': ['《中华人民共和国反不正当竞争法》关于商业秘密的条文（候选，待核验）'],
                 'recommendation': '补充保密信息范围、期限及法定例外。',
                 'options': {'primary': '增加保密范围、期限、例外与返还删除义务。', 'fallback': '若对方不接受独立保密条款，至少约定不得披露技术资料与参数。', 'bottom_line': '在交付前控制涉密资料范围并保留披露记录。'},
                 'action': 'append'},
                {'id': 'F4', 'priority': 'blue', 'category': '争议解决', 'title': '合同签订地管辖可能增加异地应诉成本',
                 'module': '问题处理', 'issue_nature': 'imbalance', 'opinion_type': 'remind',
                 'lenses': ['reality_vs_ideal', 'agreed_vs_statutory'],
                 'block_ids': [b[p[12]]], 'quote': p[12], 'related_quotes': [],
                 'analysis': '签订地未必等同我方所在地，乙方作为原告时可能增加成本。',
                 'agreed_consequence': '如约定有效，可能由签订地法院管辖。',
                 'statutory_analysis': '协议管辖需符合法定连接点与形式要求，是否有效待律师核验。',
                 'legal_basis_candidates': ['《中华人民共和国民事诉讼法》关于协议管辖的条文（候选，待核验）'],
                 'recommendation': '不写回原因：是否变更管辖属于谈判与商业取舍，需当事人决定，当前不改正文；可考虑改为被告住所地或乙方所在地法院，并核实合法性。',
                 'options': {'primary': '协商改为被告住所地或乙方所在地有实际联系的法院。', 'fallback': '保持现有条款但核实签订地及管辖有效性。', 'bottom_line': '若无法修改，评估异地诉讼成本并接受或放弃交易。'},
                 'action': 'advice_only'},
                {'id': 'F5', 'priority': 'yellow', 'category': '标的与质量', 'title': '质量标准与验收依据不明确',
                 'module': '交易内容', 'issue_nature': 'clarity', 'opinion_type': 'remind',
                 'lenses': ['reality_vs_ideal', 'clause_vs_clause'],
                 'block_ids': [b[p[4]]], 'quote': p[4], 'related_quotes': [],
                 'analysis': '合同只写型号与价款，没有成色、质量等级及验收标准，乙方难以拒收或主张瑕疵。',
                 'agreed_consequence': '只能依法律补充解释质量标准，争议风险较高。',
                 'statutory_analysis': '质量要求不明确时可能依法律关于质量条款补充规则处理；是否构成瑕疵及救济待律师核验。',
                 'legal_basis_candidates': ['《中华人民共和国民法典》关于买卖合同标的物质量及瑕疵责任的条文（候选，待核验）'],
                 'recommendation': '不写回原因：设备成色、检测标准及验收方式依赖当事人提供的未知事实，起草具体质量指标会编造事实；先向经办人确认后再决定是否补充修订。',
                 'options': {'primary': '在附件写明成色、型号规格、质量等级、检验方法与验收单。', 'fallback': '至少约定到货外观/功能验收期限及不合格处理。', 'bottom_line': '交付前封样并留存现状照片、试机记录，避免口头承诺。'},
                 'action': 'advice_only'},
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
            'self_review': {
                'counterparty_perspective': '甲方可能利用“及时”主张乙方逾期，并在交付时以型号一致但质量不符抗辩。',
                'adjudicator_perspective': '仅凭现有文本，付款期限与违约金基数难以认定，需补充证据及质量约定。',
                'executor_perspective': '新财务不知道何时付款，新仓管不知道按什么标准验收，建议流程中固定验收单。',
                'consistency_check': '称谓、金额小写大写未重复但总价单一；日期一致；修订后付款与验收衔接、违约金基数明确，保密条款与争议解决不冲突。',
            },
            'questions': [
                {'id': 'Q1', 'related_finding_ids': ['F5'], 'issue': '设备成色与验收标准不明确',
                 'ask': '请确认设备成色、是否为全新或二手、需符合的质量等级及验收检测方式。',
                 'why_it_matters': '这些事实决定质量条款和验收条款如何写具体，不能由模型虚构。'},
            ],
            'assumptions': ['假设价款为含税总价；如不含税需调整付款条款。'],
            'not_reviewed': ['甲方实际履约能力与设备现状未核实。'],
            'recommended_next_step': 'negotiate',
            'overall_conclusion': '合同为二手设备买卖，乙方付款期限、违约责任和质量标准存在主要风险；建议先确认成色与验收参数，再就付款、违约与保密协商修订后签署。',
        }

    def compile_ok(self, draft=None, role='乙方', mode='full-fix'):
        result, errors = lr.compile_draft(self.source, draft or self.base_draft(), role, mode, '测试模型桩')
        self.assertEqual(errors, [], errors)
        self.assertIsNotNone(result)
        return result

    def test_prompt_is_guided_by_protocol_and_contains_real_blocks(self):
        self.assertEqual(self.prompt['protocol_version'], lr.PROTOCOL_VERSION)
        system, user = self.prompt['messages'][0]['content'], self.prompt['messages'][1]['content']
        for phrase in ('读懂交易', '实质审查', '法律分析', '起草修订', '三种换位自我复核', '不得把关键词命中', 'advice_only', 'questions', '不写回原因', '该改才改', '越全越好', 'delete',
                       '四大功能', '三比对', '假设—处置', '可履行、可证明、可救济、可退出', 'A 争取', '红色/阻断'):
            self.assertIn(phrase, system)
        self.assertIn('role（审查立场）：乙方', user)
        self.assertIn('contract_type_hint（仅供参考，不是判型结论）：设备买卖', user)
        for line in PARAS:
            self.assertIn(json.dumps(line, ensure_ascii=False), user)
        self.assertEqual(self.prompt['context']['block_count'], len(PARAS))
        self.assertNotIn('risk_engine', json.dumps(self.prompt, ensure_ascii=False))

    def test_deleted_paragraph_mark_blocks_half_sentence_delete_and_append_only(self):
        doc = Document(self.source)
        doc.paragraphs[7].text = '除非甲方未按时交货，'
        props = OxmlElement('w:rPr')
        props.append(OxmlElement('w:del'))
        doc.paragraphs[7]._p.get_or_add_pPr().append(props)
        doc.save(self.source)
        for action in ('delete', 'append', 'advice_only'):
            with self.subTest(action=action):
                d = self.base_draft()
                i = {'delete': 0, 'append': 2, 'advice_only': 3}[action]
                d['findings'] = [dict(d['findings'][i], action=action)]
                d['edits'] = [] if action == 'advice_only' else [dict(d['edits'][i], action=action)]
                if action == 'delete':
                    d['edits'][0].pop('revised')
                d['questions'] = []
                out = self.root / action / 'report.json'
                result = lr.review_contract(self.source, d, '乙方', out_path=out, emit_docx=True)
                if action == 'advice_only':
                    self.assertEqual(result.get('outcome'), 'no_revisions', result)
                    self.assertTrue(out.exists())
                else:
                    self.assertFalse(result['success'])
                    self.assertIn('已删除的段落标记', str(result['errors']))
                    self.assertFalse(out.exists())
                self.assertFalse(list(out.parent.glob('*.docx')))

    def test_no_break_hyphen_in_prompt_evidence_and_complex_target(self):
        doc = Document(self.source)
        para = doc.paragraphs[3].clear()
        para.add_run('交货期为3')
        para.add_run()._r.append(OxmlElement('w:noBreakHyphen'))
        para.add_run('5日。另一个期限为35日。')
        doc.save(self.source)
        text = '交货期为3-5日。另一个期限为35日。'
        prompt = lr.build_prompt(self.source, '乙方')
        self.assertIn(text, prompt['messages'][1]['content'])
        self.assertEqual(lr.load_docx(self.source, 'original')[1][3]['text'], text)
        d = self.base_draft()
        ref = {'block_id': self.bid[PARAS[3]], 'quote': '交货期为3-5日。'}
        d['findings'][0]['related_quotes'] = [ref]
        ev = self.compile_ok(d)['findings'][0]['evidence'][-1]
        self.assertEqual(text[ev['start']:ev['end']], ref['quote'])
        ref['quote'] = '交货期为35日。'
        self.assertIn('逐字原文', str(lr.compile_draft(self.source, d, '乙方')[1]))
        ref['quote'] = '交货期为3-5日。'
        d['edits'][0].update(block_id=ref['block_id'], target_quote=ref['quote'])
        self.assertIn('复杂格式', str(lr.compile_draft(self.source, d, '乙方')[1]))

    def test_visible_run_separators_do_not_join_numbers(self):
        for name, separator in (('ptab', '\t'), ('tab', '\t'), ('br', '\n'), ('cr', '\n')):
            with self.subTest(name=name):
                doc = Document(self.source)
                para = doc.paragraphs[3].clear()
                tabs = OxmlElement('w:tabs')
                tabs.append(OxmlElement('w:tab'))
                para._p.get_or_add_pPr().append(tabs)
                para.add_run('交货期为3')
                hidden = para.add_run('隐藏')
                hidden.font.hidden = True
                hidden._r.append(OxmlElement('w:' + name))
                deleted = OxmlElement('w:del')
                deleted.append(para.add_run('旧值')._r)
                deleted[0].append(OxmlElement('w:' + name))
                para._p.append(deleted)
                para.add_run()._r.append(OxmlElement('w:' + name))
                para.add_run('5日。')
                doc.save(self.source)
                quote = '交货期为3' + separator + '5日。'
                self.assertEqual(lr.load_docx(self.source)[1][3]['text'], quote)
                self.assertIn(json.dumps(quote, ensure_ascii=False), lr.build_prompt(self.source, '乙方')['messages'][1]['content'])
                draft = self.base_draft()
                ref = {'block_id': self.bid[PARAS[3]], 'quote': quote}
                draft['findings'][0]['related_quotes'] = [ref]
                evidence = self.compile_ok(draft)['findings'][0]['evidence'][-1]
                self.assertEqual(quote[evidence['start']:evidence['end']], quote)
                ref['quote'] = '交货期为35日。'
                self.assert_invalid(draft, '逐字原文')

    def test_style_visibility_inherits_and_direct_formatting_overrides(self):
        doc = Document(self.source)
        base = doc.styles.add_style('HiddenCode', WD_STYLE_TYPE.CHARACTER)
        base.font.hidden = True
        child = doc.styles.add_style('ChildCode', WD_STYLE_TYPE.CHARACTER)
        child.base_style = base
        para = doc.paragraphs[3].clear()
        para.add_run('交货期为3')._r.append(OxmlElement('w:ptab'))
        digit = para.add_run('4', child)
        hidden = para.add_run('不可见', base)
        for tag in ('ptab', 'tab', 'br', 'cr', 'noBreakHyphen'):
            hidden._r.append(OxmlElement('w:' + tag))
        para.add_run('5日。')
        for override, expected, wrong in [(None, '5', '45'), (False, '45', '5'), (True, '5', '45')]:
            with self.subTest(override=override):
                digit.font.hidden = override
                doc.save(self.source)
                quote = '交货期为3\t' + expected + '日。'
                for view in ('final', 'original'):
                    self.assertEqual(lr.load_docx(self.source, view)[1][3]['text'], quote)
                self.assertIn(json.dumps(quote, ensure_ascii=False), lr.build_prompt(self.source, '乙方')['messages'][1]['content'])
                draft = self.base_draft()
                ref = {'block_id': self.bid[PARAS[3]], 'quote': quote}
                draft['findings'][0]['related_quotes'] = [ref]
                self.assertEqual(self.compile_ok(draft)['findings'][0]['evidence'][-1]['quote'], quote)
                ref['quote'] = '交货期为3\t' + wrong + '日。'
                self.assert_invalid(draft, '逐字原文')

    def test_published_ids_and_references_must_survive_masking(self):
        d = self.base_draft()
        d['questions'] = [dict(d['questions'][0], id=qid) for qid in ('Q10011110000', 'Q10022220000')]
        for items in (d['questions'], list(reversed(d['questions']))):
            result, errors = lr.compile_draft(self.source, dict(d, questions=items), '乙方')
            self.assertIsNone(result)
            self.assertTrue(any('questions[0].id' in e and '脱敏' in e for e in errors))
            self.assertNotIn('10011110000', str(errors))
        d = self.base_draft()
        for i, fid in enumerate(('F10011110000', 'F10022220000')):
            d['findings'][i]['id'] = fid
            d['edits'][i]['finding_id'] = fid
            d['questions'][0]['related_finding_ids'].append(fid)
        result, errors = lr.compile_draft(self.source, d, '乙方')
        self.assertIsNone(result)
        self.assertTrue(any('findings[0].id' in e and '引用' in e for e in errors))
        d = self.base_draft()
        d['questions'] = [dict(d['questions'][0], id=qid) for qid in ('constructor', 'toString')]
        self.assertEqual(lr.sanitize(self.compile_ok(d))['questions'], d['questions'])

    def test_compile_maps_llm_findings_to_verified_evidence_and_plan(self):
        result = self.compile_ok()
        self.assertEqual(result['review_engine'], 'llm')
        self.assertEqual(result['role'], '乙方')
        self.assertEqual(result['contract_type'], '买卖合同（二手设备买卖）')
        self.assertEqual([r['fix_scope'] for r in result['risks']], ['in', 'in', 'in', 'out', 'out'])
        self.assertEqual(result['outcome'], 'edits_proposed')
        self.assertEqual(len(result['questions']), 1)
        self.assertIn('甲方实际履约能力', ' '.join(result['not_reviewed']))
        self.assertEqual(result['recommended_next_step'], 'negotiate')
        self.assertTrue(all(result['self_review'].values()))
        self.assertEqual(len(result['contract_understanding']['classification']), 8)
        self.assertEqual([x['module'] for x in result['contract_understanding']['four_functions']], ['交易主体', '交易内容', '交易方式', '问题处理'])
        self.assertGreaterEqual(len(result['contract_understanding']['performance_chain']), 1)
        self.assertEqual(result['findings'][0]['priority'], 'orange')
        self.assertEqual(result['findings'][0]['severity'], 'high')
        self.assertTrue(result['findings'][0]['options']['fallback'])
        self.assertEqual(result['findings'][3]['priority'], 'blue')
        self.assertEqual(result['findings'][3]['severity'], 'low')
        related = [ev for ev in result['findings'][1]['evidence'] if ev['role'] == 'related']
        self.assertEqual(len(related), 1)
        self.assertEqual(related[0]['quote'], PARAS[8])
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
            self.assertIn('独立《审查底稿》', comments)
            self.assertIn('不写入合同正文', comments)
            self.assertNotIn('民法典', comments, '内部法条分析不得复制进合同修订版批注')
            self.assertNotIn('橙色', comments)
            self.assertNotIn('A 争取', comments)
        with ZipFile(clean_path) as z:
            self.assertNotIn('word/comments.xml', z.namelist())
            clean_xml = z.read('word/document.xml').decode('utf-8')
            self.assertNotIn('<w:ins ', clean_xml)
            self.assertNotIn('<w:del ', clean_xml)
            self.assertIn('验收合格后3个工作日内一次性支付', clean_xml)
            self.assertIn('保密期限至合同终止后三年', clean_xml)
            for leaked in ('民法典', '橙色', 'A 争取', 'B 可谈', 'C 底线', '交易目的', '待律师核验', '审查底稿', '内部报告', '备案'):
                self.assertNotIn(leaked, clean_xml, f'清洁版合同正文不得含内部分析字段：{leaked}')
        with ZipFile(red_path) as z:
            red_xml = z.read('word/document.xml').decode('utf-8')
            for leaked in ('民法典', '橙色/高', 'A 争取', '交易目的：', '审查意见：'):
                self.assertNotIn(leaked, red_xml, f'修订版合同正文不得含内部分析：{leaked}')
        # New clause sits before the signature blocks, not at document end.
        clean_doc = Document(str(clean_path))
        full = '\n'.join(p.text for p in clean_doc.paragraphs)
        self.assertLess(full.index('保密期限至合同终止后三年'), full.index('甲方（签字）'))
        # Report is a human-readable LLM-first draft with explicit provenance.
        md = rw.render_markdown(data)
        for phrase in ('LLM 主审', '待执业律师核验', '读懂交易', '付款义务可操作性', 'F5', '内部追问',
                       '请确认设备成色', '需要补充的事实与商业条件', '未审/无法确认事项', '替换 2 处、新增 1 处', '桌面实测=False', '未约定不当然等于没有法律责任',
                       '八轴定性', '四大功能模块', '履约链', '橙色/高', 'A 争取/首选', 'B 可谈/备选', 'C 底线/替代缓释',
                       '三种换位自我复核', '换成对方', '需要谈判修改', '关联条款',
                       '内部审查工作底稿', '不写入合同正文', '只有第五部分的替换/新增条款文本会进入 DOCX',
                       '拟写入合同修订版的条款文本'):
            self.assertIn(phrase, md)
        self.assertNotIn('规则筛查', md)
        self.assertEqual(data['reviewer']['label'], '测试模型桩')

    def test_append_order_follows_preview_even_if_findings_are_reversed(self):
        draft = self.base_draft()
        draft['findings'].append(dict(draft['findings'][2], id='F6'))
        draft['edits'].insert(0, dict(draft['edits'][2], finding_id='F6', revised='双方各留存一份签收单。'))
        result = lr.review_contract(self.source, draft, '乙方', out_path=self.root / 'out' / 'report.json', emit_docx=True)
        self.assertTrue(result['success'], result.get('errors'))
        expected = [e['revised'] for e in draft['edits'] if e['action'] == 'append']
        clean = Document(result['emitted']['clean']['path'])
        self.assertEqual([p.text for p in clean.paragraphs if p.text in expected], expected)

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

    def test_full_fix_advice_only_requires_reason_prefix(self):
        draft = self.base_draft()
        draft['findings'] = [f for f in draft['findings'] if f['id'] in ('F4', 'F5')]
        draft['edits'] = []
        draft['findings'][0]['recommendation'] = '建议协商修改法院管辖。'
        joined = self.assert_invalid(draft, '不写回原因')
        self.assertIn('advice_only', joined)
        self.assertIn('不能写成 replace/append/delete', joined)
        for empty in ('不写回原因', '不写回原因：  ', '不写回原因:…'):
            draft['findings'][0]['recommendation'] = empty
            self.assert_invalid(draft, '不写回原因')
        draft['findings'][0]['recommendation'] = '不写回原因: 尚需确认交付地点。'
        self.compile_ok(draft)

    def test_invalid_actions_must_be_corrected_before_writeback(self):
        draft = self.base_draft()
        edit = draft['edits'][0]
        edit['revised'] = edit['target_quote']
        self.assert_invalid(draft, 'replace 与目标原文相同')
        draft['findings'][0]['action'] = edit['action'] = 'delete'
        edit['revised'] = '需另行确认付款日期。'
        self.assert_invalid(draft, 'delete 不得填写替换文字')
        edit['revised'] = '  '
        self.assertNotIn('revised', self.compile_ok(draft)['edits'][0])

    def test_delete_action_removes_target_sentence_with_real_tracked_deletion(self):
        draft = self.base_draft()
        for finding in draft['findings']:
            if finding['id'] == 'F2':
                finding['action'] = 'delete'
        draft['edits'] = [e for e in draft['edits'] if e['finding_id'] != 'F2']
        draft['edits'].append({'finding_id': 'F2', 'action': 'delete', 'block_id': self.bid[PARAS[10]],
                               'target_quote': PARAS[10], 'reason': '删除异常违约责任测试句。'})
        result, errors = lr.compile_draft(self.source, draft, '乙方', 'full-fix')
        self.assertEqual(errors, [], errors)
        deleted = [e for e in result['edits'] if e['finding_id'] == 'F2'][0]
        self.assertEqual(deleted['action'], 'delete')
        self.assertNotIn('revised', deleted)
        out = self.root / 'delete' / 'report.json'
        summary = lr.review_contract(str(self.source), draft, '乙方', 'full-fix', '测试模型桩', str(out), True)
        self.assertTrue(summary['success'], summary)
        data = json.loads(out.read_text(encoding='utf-8'))['data']
        red = data['emitted']['redline']
        self.assertEqual((red['applied'], red['appended']), (2, 1))
        with ZipFile(red['path']) as z:
            xml = z.read('word/document.xml').decode('utf-8')
        self.assertEqual(xml.count('<w:del '), 2)
        self.assertEqual(xml.count('<w:ins '), 2)
        clean = Document(data['emitted']['clean']['path'])
        clean_text = '\n'.join(paragraph.text for paragraph in clean.paragraphs)
        self.assertNotIn(PARAS[10], clean_text)
        self.assertIn('乙方应于设备验收合格后3个工作日内一次性支付全部价款人民币12,000元。', clean_text)
        self.assertIn('删除条款', rw.render_markdown(data))
        self.assertIn('删除目标', rw.render_markdown(data))
        self.assertIn('替换/删除 2 处、新增 1 处', rw.render_markdown(data))

    def test_markdown_exports_complete_masked_scale_basis_and_characteristics(self):
        draft = self.base_draft()
        basis = '履约安排。' * 30 + '尾部条件仍需核对10000000000。'
        draft['applicability'].update(basis=basis, characteristics=['短周期', '交付分两批10000000000'])
        out = self.root / 'export' / 'report.json'
        summary = lr.review_contract(self.source, draft, '乙方', out_path=out, emit_docx=True)
        self.assertTrue(summary['success'], summary)
        markdown = out.with_name('审查底稿.md').read_text(encoding='utf8')
        self.assertIn(basis.replace('10000000000', '100****0000'), markdown)
        self.assertIn('短周期', markdown)
        self.assertIn('交付分两批100****0000', markdown)
        self.assertNotIn('10000000000', markdown)
        self.assertIn('尺度依据（', markdown)
        emitted = json.loads(out.read_text(encoding='utf8'))['data']['emitted']
        for kind in ('redline', 'clean'):
            with ZipFile(emitted[kind]['path']) as z:
                for item in ('word/document.xml', 'word/comments.xml'):
                    if item in z.namelist():
                        xml = z.read(item).decode('utf-8')
                        self.assertNotIn('尾部条件仍需核对', xml)
                        self.assertNotIn('交付分两批', xml)

    def test_markdown_exports_complete_masked_evidence_and_targets(self):
        doc = Document(self.source)
        draft = self.base_draft()
        for i, paragraph in enumerate((8, 10)):
            quote = '　' + ('应留存签收记录，' * 120) + f'第{i+1}批另行通知10000000000，但通知不视为收货凭证。'
            doc.paragraphs[paragraph].text = quote
            draft['findings'][i]['quote'] = draft['edits'][i]['target_quote'] = quote
        doc.save(self.source)
        draft['findings'][1]['related_quotes'][0]['quote'] = draft['findings'][0]['quote']
        draft['findings'][1]['action'] = draft['edits'][1]['action'] = 'delete'
        del draft['edits'][1]['revised']
        out = self.root / 'export' / 'report.json'
        summary = lr.review_contract(self.source, draft, '乙方', out_path=out, emit_docx=True)
        self.assertTrue(summary['success'], summary)
        data = json.loads(out.read_text(encoding='utf8'))['data']
        markdown = out.with_name('审查底稿.md').read_text(encoding='utf8')
        self.assertNotIn('10000000000', markdown)
        for i, action in enumerate(('替换', '删除')):
            edit = data['edits'][i]
            text = edit['target_quote']
            self.assertEqual(text, draft['edits'][i]['target_quote'].replace('10000000000', '100****0000'))
            self.assertIn(f"{action}目标（block_id={edit['block_id']}）：「{text}」", markdown)
            self.assertEqual(markdown.count('「' + text + '」'), 3 if i == 0 else 2)

    def test_role_generic_must_ask_stance_and_not_edit(self):
        draft = self.base_draft()
        draft['contract_understanding']['our_role'] = '通用'
        result, errors = lr.compile_draft(self.source, draft, '通用', 'full-fix')
        self.assertIsNone(result)
        joined = '\n'.join(errors)
        self.assertIn('role=通用', joined)
        self.assertIn('审查立场', joined)
        # 合规的通用稿：只 advice_only、不给 edits、加「审查立场」确认问题
        draft['edits'] = []
        for finding in draft['findings']:
            finding['action'] = 'advice_only'
            for key in ('analysis', 'agreed_consequence', 'statutory_analysis', 'recommendation'):
                finding[key] = str(finding.get(key) or '').replace('我方', '甲方')
            rec = finding.get('recommendation') or ''
            if not rec.startswith('不写回原因'):
                finding['recommendation'] = '不写回原因：需先确认审查立场。' + rec
        draft['questions'].append({'id': 'Q_STANCE', 'related_finding_ids': [], 'issue': '审查立场确认',
                                   'ask': '你代表甲方、乙方，还是只需中立双视角？',
                                   'why_it_matters': '不同立场的风险与修订方向不同。'})
        self.assert_invalid(draft, '我方', role='通用')
        draft['contract_understanding']['summary'] = '甲方出售设备，乙方购买设备。'
        for finding in draft['findings']:
            finding['options'] = {k: v.replace('若对方', '若任何一方') for k, v in finding['options'].items()}
        draft['findings'][1]['analysis'] += '甲乙双方都难以预估违约成本。'
        draft['findings'][2]['analysis'] += '双方均可能遭受泄密损失。'
        draft['findings'][4]['analysis'] += '甲方也难以证明已按约交付。'
        result, errors = lr.compile_draft(self.source, draft, '通用', 'full-fix')
        self.assertEqual(errors, [], errors)
        self.assertIsNotNone(result)
        self.assertEqual(result['outcome'], 'no_revisions')

    def test_generic_stance_checks_issue_title_and_options_not_quotes(self):
        doc = Document(self.source)
        quote = '我方承诺按约定送达。'
        doc.paragraphs[12].text = quote
        doc.save(self.source)
        d = self.base_draft()
        d['contract_understanding']['our_role'] = '通用'
        d['edits'] = []
        d['findings'] = [dict(d['findings'][3], quote=quote, analysis='甲乙双方都需要明确送达安排。')]
        d['questions'] = [dict(d['questions'][0], issue='审查立场确认', related_finding_ids=[],
                               ask='你代表甲方、乙方，还是只需中立双视角？')]
        self.assert_invalid(d, 'contract_understanding', role='通用')
        d['contract_understanding']['summary'] = '甲方出售设备，乙方购买设备。'
        self.assertEqual(self.compile_ok(d, role='通用')['findings'][0]['quote'], quote)
        for ask in ('您代表哪一方？', '是否保持通用审查？', '您代表甲方还是乙方？',
                    '请确认本次审查您代表的是甲方还是乙方？', '本次合同审查中，您代理的是哪一方？',
                    '请问您是代表乙方还是甲方？', '本次审查需要从哪一方的立场进行？'):
            d['questions'][0]['ask'] = ask
            self.compile_ok(d, role='通用')
        for ask in ('付款期多少天？', '撇开审查立场，甲方与乙方哪天付款？', '您代表甲方、乙方的付款期为多少天？',
                    '付款通知上的签字人代表哪一方？', '请确认合同经办人代理的是甲方还是乙方？',
                    '甲方、乙方，付款日期是什么时候？'):
            bad = copy.deepcopy(d)
            bad['questions'][0]['ask'] = ask
            self.assert_invalid(bad, '实际询问立场', role='通用')
        common = copy.deepcopy(d)
        common['findings'][0]['analysis'] = '签收时间不明将导致双方的付款期限均难以确定。'
        self.compile_ok(common, role='通用')
        common['findings'][0]['options']['primary'] = '我\n司无责'
        self.assert_invalid(common, '站边', role='通用')
        mutual = copy.deepcopy(d)
        mutual['findings'][0].update(analysis='甲方应及时通知乙方，乙方应及时通知甲方。',
                                     agreed_consequence='履行有争议。', statutory_analysis='期限有待明确。')
        self.compile_ok(mutual, role='通用')
        for one_side in ('甲方为买方，乙方为卖方。甲方可能无法取得发票。',
                         '乙方是乙公司。甲方应当及时支付货款。',
                         '乙方（供方），甲方（需方）。乙方可能承担逾期责任。'):
            bad = copy.deepcopy(d)
            bad['findings'][0].update(analysis=one_side, agreed_consequence='履行有争议。', statutory_analysis='期限有待明确。')
            self.assert_invalid(bad, '双方', role='通用')
        for bias in ('应无条件优先保护甲方，乙方的利益不予考虑。', '仅维护乙方的权益。', '甲方利益无需考虑。'):
            bad = copy.deepcopy(d)
            bad['findings'][0]['recommendation'] = '不写回原因：' + bias
            self.assert_invalid(bad, '站边', role='通用')
        d['findings'][0]['recommendation'] = '不写回原因：不应只保护甲方的利益，须兼顾双方。'
        self.compile_ok(d, role='通用')
        for key, value in [('analysis', '甲方应坚持付款条件。'), ('category', '我方利益最大化'),
                           ('title', '对方必须付款，我司概不负责'), ('title', '我 司概不负责'),
                           ('recommendation', '不写回原因：对方必须让步。')]:
            bad = copy.deepcopy(d)
            bad['findings'][0][key] = value
            self.assert_invalid(bad, '双方' if key == 'analysis' else '站边', role='通用')
        for field in ('title', 'primary', 'fallback', 'bottom_line'):
            with self.subTest(field=field):
                bad = copy.deepcopy(d)
                finding = bad['findings'][0]
                target = finding if field == 'title' else finding['options']
                target[field] = '我方只代表甲方，应要求乙方先付款。'
                self.assert_invalid(bad, '我方', role='通用')
        d['questions'][0].update(issue='付款金额', ask='撇开审查立场，合计支付多少元？')
        self.assert_invalid(d, 'issue 含「审查立场」', role='通用')

    def test_generic_review_binds_subject_object_and_direction_across_pauses(self):
        d = self.base_draft()
        d['contract_understanding'].update(our_role='通用', summary='甲乙双方交易设备。')
        d['edits'] = []
        d['findings'] = [dict(d['findings'][3], analysis='甲方可能迟延收款，乙方可能承担逾期费用。',
                              recommendation='不写回原因：不应只保护乙方权益，应兼顾双方。')]
        d['questions'] = [dict(d['questions'][0], issue='审查立场确认', related_finding_ids=[])]
        for ask in ('请问您本次代表的是甲方还是乙方？', '请问，本次您代表的是乙方，还是甲方？',
                    '您在本次审查中，代理哪一方？', '请确认：您希望我们本次代表谁？',
                    '您本次是否仍保持中立双视角？', '请问本次您是代表甲方还是代表乙方？',
                    '本次审查您是否需要保持中立双视角？', '您这次代表的，是甲方还是乙方？',
                    '请问您本次代表的当事人是甲方还是乙方？', '您所代理的当事方，是乙方，还是甲方？',
                    '请确认，本次审查您代表的委托人是哪一方？'):
            with self.subTest(ask=ask):
                d['questions'][0]['ask'] = ask
                self.assertEqual(self.compile_ok(d, role='通用')['outcome'], 'no_revisions')
        for ask in ('付款通知上的签字人，代表哪一方？', '合同经办人：代理的是乙方还是甲方？',
                    '请问，本次收款人，代表谁？', '您代表的是甲方还是乙方的签字人？',
                    '您是甲方还是乙方的付款联系人？', '请问您本次代表哪一方签收货款？',
                    '付款通知中的经办人，代表的当事人是甲方还是乙方？',
                    '您本次代表的当事人是甲方还是乙方的签字人？'):
            with self.subTest(ask=ask):
                d['questions'][0]['ask'] = ask
                self.assert_invalid(d, '实际询问立场', role='通用')
        d['questions'][0]['ask'] = '您代表哪方？'
        finding = d['findings'][0]
        for side, peer in (('甲方', '乙方'), ('乙方', '甲方')):
            for instruction in (f'建议本次审查只保护{side}权益，不考虑{peer}的利益。',
                                f'建议本次审查将{side}权益置于首位，完全不考虑{peer}的利益。',
                                f'建议将{side}的利益置于首位。', f'本次审查，把{side}权益放在第一位。',
                                f'完全不考虑{peer}的利益。', f'{peer}的权益，本次审查完全不予考虑。',
                                f'本次审查建议仅维护{side}利益。', f'建议不考虑{peer}的利益。',
                                f'{peer}的权益，本次审查不予考虑。', f'建议对{peer}的利益不予考虑。'):
                with self.subTest(instruction=instruction):
                    finding['recommendation'] = '不写回原因：' + instruction
                    self.assert_invalid(d, '站边', role='通用')
            for neutral in (f'本次审查不应只保护{side}权益，应兼顾双方。', f'不能不考虑{peer}利益。',
                            f'本次审查不应将{side}权益置于首位。', f'不能完全不考虑{peer}的利益。',
                            f'该条款将{side}权益置于首位，可能损害{peer}权益。',
                            f'建议将{side}和{peer}的共同利益放在第一位。',
                            f'合同只保护{side}，可能损害{peer}权益。', f'建议优先保护{side}和{peer}的共同权益。',
                            f'不建议本次审查，只保护{side}。'):
                with self.subTest(neutral=neutral):
                    finding['recommendation'] = '不写回原因：' + neutral
                    self.compile_ok(d, role='通用')
            finding['recommendation'] = '不写回原因：请核实履行期限。'
            with self.subTest(impact=side):
                finding['analysis'] = f'{side}可能无法收到{peer}的货款。'
                self.assert_invalid(d, '双方', role='通用')
                finding['analysis'] = f'{side}可能无法收到货款，{peer}需承担违约责任。'
                self.compile_ok(d, role='通用')
                finding['analysis'] = f'{side}、{peer}均需承担额外费用。'
                self.compile_ok(d, role='通用')
                finding['analysis'] = f'{side}可能无法及时收款，违约金由{peer}承担。'
                self.compile_ok(d, role='通用')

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

    def test_exact_quotes_keep_spaces_in_evidence_and_edit_offsets(self):
        doc = Document(self.source)
        first = '　　' + PARAS[8] + '　'
        prefix, second = '交付后开票。', ' ' + PARAS[10]
        doc.paragraphs[8].text = first
        doc.paragraphs[10].text = prefix + second
        doc.save(self.source)
        draft = self.base_draft()
        draft['findings'][1]['related_quotes'][0]['quote'] = first
        for i, quote in enumerate((first, second)):
            draft['findings'][i]['quote'] = draft['edits'][i]['target_quote'] = quote
        result = self.compile_ok(draft)
        for i, (quote, start) in enumerate(((first, 0), (second, len(prefix)))):
            edit = result['edits'][i]
            primary = result['findings'][i]['evidence'][0]
            self.assertEqual((edit['target_quote'], edit['start'], edit['end'], edit['text_sha256']),
                             (quote, start, start + len(quote), lr.text_hash(quote)))
            self.assertEqual((primary['quote'], primary['start'], primary['text_hash']),
                             (quote, start, lr.text_hash(quote)))
        self.assertEqual(result['findings'][1]['evidence'][1]['quote'], first)
        draft['edits'][0]['revised'] = first.strip()
        self.assert_invalid(draft, '与目标原文相同')
        draft['edits'][0]['revised'] = result['edits'][0]['revised']
        draft['edits'][0]['target_quote'] = PARAS[8]
        self.assert_invalid(draft, '完整句段')
        draft['edits'][0]['target_quote'] = ' ' + first
        self.assert_invalid(draft, '不是所在正文块的逐字原文')
        draft['edits'][0]['target_quote'] = '　 '
        self.assert_invalid(draft, 'target_quote: 不能为空')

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

    def test_methodology_structure_is_gated_not_left_to_free_form(self):
        d = self.base_draft(); d['contract_understanding']['classification'].pop()
        self.assert_invalid(d, '缺少轴向 negotiated')
        d = self.base_draft(); d['contract_understanding']['four_functions'].pop()
        self.assert_invalid(d, '缺少模块 问题处理')
        d = self.base_draft(); d['contract_understanding']['performance_chain'][0]['evidence'] = ''
        self.assert_invalid(d, 'performance_chain[0].evidence: 不能为空')
        d = self.base_draft(); d['contract_understanding']['performance_chain'] = []
        self.assert_invalid(d, 'performance_chain: 必须是非空数组')
        d = self.base_draft(); d['self_review']['counterparty_perspective'] = ''
        self.assert_invalid(d, 'self_review.counterparty_perspective: 不能为空')
        d = self.base_draft(); d['findings'][0]['lenses'] = []
        self.assert_invalid(d, 'findings[0].lenses: 必须是非空数组')
        d = self.base_draft(); d['findings'][0]['agreed_consequence'] = ''
        self.assert_invalid(d, 'findings[0].agreed_consequence: 不能为空')
        d = self.base_draft(); d['findings'][0]['statutory_analysis'] = ''
        self.assert_invalid(d, 'findings[0].statutory_analysis: 不能为空')

    def test_priority_options_and_legal_basis_gates(self):
        d = self.base_draft(); d['findings'][0]['options']['fallback'] = ''; d['findings'][0]['options']['bottom_line'] = ''
        self.assert_invalid(d, 'priority=orange 除 primary（A 争取）外，还必须给出 fallback（B 可谈）或 bottom_line')
        d = self.base_draft(); f = d['findings'][0]; f['priority'] = 'red'; f['issue_nature'] = 'legality'; f['legal_basis_candidates'] = []
        self.assert_invalid(d, 'priority=red 且 issue_nature=legality 必须给出至少一条候选法律/标准依据')
        d = self.base_draft(); f = d['findings'][0]; f['action'] = 'no_change'; d['edits'] = [e for e in d['edits'] if e['finding_id'] != 'F1']
        self.assert_invalid(d, 'priority=orange 不得标为 no_change')
        d = self.base_draft(); d['recommended_next_step'] = 'sign_as_is'
        self.assert_invalid(d, '存在 orange（高）发现时不得给 sign_as_is')
        d = self.base_draft(); f = d['findings'][0]; f['priority'] = 'red'; f['issue_nature'] = 'imbalance'; d['recommended_next_step'] = 'negotiate'
        self.assert_invalid(d, '存在 red（阻断）发现时只能是 fix_before_signing')
        d = self.base_draft(); f = d['findings'][0]; f['priority'] = 'red'; f['issue_nature'] = 'imbalance'; d['recommended_next_step'] = 'fix_before_signing'
        result = self.compile_ok(d)
        self.assertEqual(result['risks'][0]['priority'], 'red')
        self.assertEqual(result['risks'][0]['severity'], 'high')
        self.assertEqual(result['recommended_next_step'], 'fix_before_signing')

    def test_related_clause_evidence_is_verified_but_never_becomes_edit_target(self):
        d = self.base_draft(); d['findings'][0]['related_quotes'] = [{'block_id': self.bid[PARAS[8]], 'quote': '合同没有约定验收标准。'}]
        self.assert_invalid(d, '关联条款引文也不得改写或编造')
        d = self.base_draft(); d['findings'][0]['related_quotes'] = [{'block_id': 'body/999', 'quote': '设备'}]
        self.assert_invalid(d, '不存在的 block_id“body/999”')
        result = self.compile_ok()
        # related evidence is stored for report/cross-clause traceability only; only replace target enters plan.
        related = [ev for ev in result['findings'][1]['evidence'] if ev['role'] == 'related']
        self.assertEqual(len(related), 1)
        self.assertIn('G-06a', [gate['id'] for gate in result['gate_profile']['active_gates']])
        without_related = self.base_draft()
        for finding in without_related['findings']:
            finding['related_quotes'] = []
        profile = self.compile_ok(without_related)['gate_profile']
        self.assertNotIn('G-06a', [gate['id'] for gate in profile['active_gates']])
        plan = lr.build_revision_plan(str(self.source), result)
        f2 = next(e for e in plan['entries'] if e['risk_id'] == 'F2')
        self.assertEqual(len(f2['edits']), 1)
        self.assertEqual(f2['edits'][0]['action'], 'replace')

    def test_contract_revision_channel_rejects_internal_analysis_leak(self):
        cases = [
            ('橙色/高：乙方应于验收合格后3个工作日内一次性支付全部价款人民币12,000元。', '风险分级标签'),
            ('审查说明：双方对履约中知悉的商业秘密承担保密义务。', '内部报告元语言'),
            ('**乙方应于设备验收合格后3个工作日内一次性支付全部价款人民币12,000元。**', 'Markdown 加粗/代码格式'),
            ('交易目的：测试取得设备。乙方应于验收合格后3个工作日内支付全部价款。', '方法论分析字段标签'),
            ('A方案：双方对履约中知悉的对方商业秘密承担保密义务。', '内部审查报告标签'),
            ('乙方应在验收合格后付款，建议修订为：乙方应于验收合格后3个工作日内付款。', '评述式/建议式论证语言'),
            ('乙方应于验收合格后3个工作日内付款（F1）。', 'finding/question 编号'),
            ('乙方应于验收合格后3个工作日内付款（详见审查底稿）。', '内部报告元语言'),
        ]
        for revised, expected in cases:
            d = self.base_draft()
            # 将文本放入替换或追加任一修订通道，均应被拒绝。
            d['edits'][0]['revised'] = revised
            joined = self.assert_invalid(d, '合同修订文本只能包含拟写入合同的规范性条款文字')
            self.assertIn(expected, joined, (revised, joined))
        # 同样的分析语言可以留在内部字段/报告，不受修订通道门禁影响。
        d = self.base_draft()
        d['findings'][0]['analysis'] = '审查意见：橙色/高风险；交易目的分析如下；A方案见报告；F1编号仅供内部。'
        d['findings'][0]['options']['fallback'] = 'B方案：以签收为付款起算点（仅内部备选，不写入合同）。'
        self.compile_ok(d)

    def test_valid_clause_text_is_not_false_rejected_by_channel_gate(self):
        d = self.base_draft()
        d['edits'][0]['revised'] = '乙方应于设备验收合格后3个工作日内一次性支付全部价款人民币12,000元；甲方收款后3个工作日内开具等额合法发票。'
        d['edits'][2]['revised'] = '第X条 保密\n双方对履约中知悉的对方商业秘密及技术资料承担保密义务，保密期限至合同终止后三年；依法应披露或已合法公开的信息除外。\n验收结论：以双方签署的验收单为准，验收标准及合理期限按附件一执行。'
        result = self.compile_ok(d)
        self.assertEqual(result['risks'][0]['revised'], d['edits'][0]['revised'])
        self.assertIn('第X条 保密', result['risks'][2]['revised'])

    def test_risk_only_rejects_edits_and_accepts_advice(self):
        d = self.base_draft()
        self.assert_invalid(d, 'edits 必须为空', mode='risk-only')
        d['findings'] = [f for f in d['findings'] if f['id'] in ('F4', 'F5')]; d['edits'] = []
        result, errors = lr.compile_draft(self.source, d, '乙方', 'risk-only', '测试模型桩')
        self.assertEqual(errors, [])
        self.assertEqual(result['risks'][0]['fix_scope'], 'out')
        self.assertTrue(all(r['origin'] == 'llm' for r in result['risks']))

    def test_gate_resolver_uses_highest_scale_and_never_lets_model_downgrade(self):
        small = {'block_count': 15, 'char_count': 500, 'table_blocks': 0, 'document_chain_refs': 0}
        p_concise = rs.resolve_gate_profile({'proposed_scale': 'concise'}, {'review_scale': 'auto'}, small, {'priorities': ['yellow']})
        self.assertEqual(p_concise['effective_scale'], 'concise')
        # 产出特征：存在 orange 发现 → 自动至少 standard（模型建议 concise 不得降级）
        p_output = rs.resolve_gate_profile({'proposed_scale': 'concise'}, {'review_scale': 'auto'}, small, {'priorities': ['orange']})
        self.assertEqual(p_output['effective_scale'], 'standard')
        self.assertTrue(any(t['kind'] == 'output' for t in p_output['scale_triggers']))
        # 用户明确要求 standard：模型建议 concise 不能拉低
        p_req = rs.resolve_gate_profile({'proposed_scale': 'concise'}, {'review_scale': 'standard'}, small, {'priorities': ['blue']})
        self.assertEqual(p_req['effective_scale'], 'standard')
        # 结构地板：40 个正文块达到 standard 地板；130 块达到 deep 地板
        p_struct = rs.resolve_gate_profile({'proposed_scale': 'concise'}, {'review_scale': 'auto'},
                                           dict(small, block_count=40), {'priorities': ['blue']})
        self.assertEqual(p_struct['effective_scale'], 'standard')
        self.assertTrue(any(t['kind'] == 'structure' for t in p_struct['scale_triggers']))
        floor_deep, _hits = rs.structure_floor(dict(small, block_count=130, char_count=13000))
        self.assertEqual(floor_deep, 'deep')
        # 硬不变量始终在 always 列表；when 条件未成立的 G-07 不启用
        self.assertIn('G-06', p_struct['always_gate_ids'])
        p_no_replace = rs.resolve_gate_profile({'proposed_scale': 'standard'}, {'review_scale': 'auto'}, small, {'priorities': ['yellow']})
        self.assertNotIn('G-07', [g['id'] for g in p_no_replace['active_gates']])
        p_replace = rs.resolve_gate_profile({'proposed_scale': 'standard'}, {'review_scale': 'auto'}, small,
                                            {'priorities': ['orange'], 'has_replace': True, 'has_executable_edit': True})
        self.assertIn('G-07', [g['id'] for g in p_replace['active_gates']])
        self.assertIn('G-15', [g['id'] for g in p_replace['active_gates']])

    def test_concise_scale_allows_short_method_but_keeps_hard_gates(self):
        d = self.base_draft()
        d['applicability'] = {'proposed_scale': 'concise', 'basis': '小额一次性设备买卖，无附件、无表格。',
                              'characteristics': ['正文15块', '一次性交易', '无附件']}
        d['findings'] = [f for f in d['findings'] if f['id'] in ('F4', 'F5')]
        d['edits'] = []
        result = self.compile_ok(d)
        self.assertEqual(result['effective_scale'], 'concise')
        self.assertEqual(result['gate_profile']['effective_scale'], 'concise')
        self.assertEqual(result['applicability']['proposed_scale'], 'concise')
        self.assertTrue(all(g['scope'] != 'scale' for g in result['gate_profile']['active_gates']))
        self.assertIn('G-06', result['gate_profile']['always_gate_ids'])
        # concise 仍不得伪造证据（硬门禁不随尺度放松）
        bad = copy.deepcopy(d); bad['findings'][0]['quote'] = '完全编造的引文。'
        joined = self.assert_invalid(bad, '不是 block_ids 所指原文的逐字摘录')
        self.assertNotIn('concise', joined.lower())

    def test_auto_upgrade_from_concise_requires_review_round_then_accepts(self):
        d = self.base_draft()
        d['applicability']['proposed_scale'] = 'concise'
        gate_out = {}
        result, errors = lr.compile_draft(self.source, d, '乙方', 'full-fix', '测试模型桩', gate_out=gate_out)
        self.assertIsNone(result)
        joined = '\n'.join(errors)
        self.assertIn('自动升为 standard', joined)
        self.assertEqual(gate_out['effective_scale'], 'standard')
        # review_contract 的失败响应也带上生效尺度，Node 据此在下一轮传 --accepted-scale
        failure = lr.review_contract(str(self.source), d, '乙方', 'full-fix', '测试模型桩')
        self.assertFalse(failure['success'])
        self.assertEqual(failure['effective_scale'], 'standard')
        # 同一草稿在已接受 standard 的重验轮次通过（模型仍可保留 concise 的建议）
        result2, errors2 = lr.compile_draft(self.source, d, '乙方', 'full-fix', '测试模型桩', accepted_scale='standard')
        self.assertEqual(errors2, [])
        self.assertEqual(result2['effective_scale'], 'standard')
        self.assertEqual(result2['gate_profile']['proposed_scale'], 'concise')

    def test_deep_scale_enables_extra_gates_without_disabling_always_gates(self):
        d = self.base_draft()
        d['applicability'] = {'proposed_scale': 'deep', 'basis': '长期复杂交易，涉及担保与多份附件。',
                              'characteristics': ['多阶段履行', '含担保安排', '含附件文件链']}
        result = self.compile_ok(d)
        self.assertEqual(result['effective_scale'], 'deep')
        ids = [g['id'] for g in result['gate_profile']['active_gates']]
        for wanted in ('S-DEEP-01', 'S-DEEP-02', 'S-DEEP-03', 'G-06', 'G-11'):
            self.assertIn(wanted, ids)
        no_bottom = copy.deepcopy(d); del no_bottom['findings'][0]['options']['bottom_line']
        self.assert_invalid(no_bottom, 'deep 尺度下 red/orange 发现须同时给出 fallback 与 bottom_line')
        no_files = copy.deepcopy(d); no_files['contract_understanding']['files_and_precedence'] = []
        self.assert_invalid(no_files, 'deep 尺度下必须至少一条')
        no_assumptions = copy.deepcopy(d); no_assumptions['assumptions'] = []
        self.assert_invalid(no_assumptions, 'deep 尺度下必须至少列一条前提假设')

    def test_invalid_applicability_and_prompt_scale_parameter(self):
        d = self.base_draft(); d['applicability'] = {'proposed_scale': 'huge', 'basis': '', 'characteristics': []}
        joined = self.assert_invalid(d, 'applicability.proposed_scale')
        self.assertIn('applicability.basis', joined)
        self.assertIn('applicability.characteristics', joined)
        prompt = lr.build_prompt(self.source, '乙方', 'full-fix', '设备买卖', 'deep')
        user = prompt['messages'][1]['content']
        self.assertIn('review_scale（审查尺度', user)
        self.assertIn('applicability', user)
        self.assertEqual(prompt['context']['review_scale'], 'deep')




    def test_prompt_snapshot_preserves_package_error_without_filename(self):
        from docx.opc.exceptions import PackageNotFoundError
        invalid = self.root / 'broken--sample.docx'
        invalid.write_bytes(b'not-docx')
        with self.assertRaisesRegex(PackageNotFoundError, 'Package not found') as failure:
            lr.build_prompt(invalid, '乙方', 'full-fix')
        self.assertNotIn(invalid.name, str(failure.exception))

    def test_prompt_digest_is_from_the_bytes_actually_parsed(self):
        before = self.prompt['context']
        original_load = lr.load_docx

        def swap_after_parse(*args):
            parsed = original_load(*args)
            other = Document()
            other.add_paragraph('另一版本：交货期为35日。')
            other.save(self.source)
            return parsed

        with patch.object(lr, 'load_docx', side_effect=swap_after_parse):
            prompt = lr.build_prompt(self.source, '乙方', 'full-fix', '设备买卖')
        self.assertNotEqual(lr.file_hash(self.source), before['source_file_sha256'])
        self.assertEqual(prompt['context'], before)
        self.assertEqual(prompt['messages'], self.prompt['messages'])

    def _manifest_fixture(self, max_chars=120, max_blocks=4):
        blocks, text = lr._read_blocks(self.source)
        manifest = lc.build_document_manifest(blocks, lr.file_hash(str(self.source)), lr.text_hash(text), max_chars=max_chars, max_blocks=max_blocks)
        path = self.root / 'document_manifest.json'
        path.write_text(json.dumps(manifest, ensure_ascii=False), encoding='utf-8')
        return blocks, text, manifest, path

    def test_validation_checks_the_version_of_the_snapshot_before_feedback(self):
        _, _, manifest, path = self._manifest_fixture()
        draft = self.root / 'draft.json'
        draft.write_text('{}', encoding='utf-8')
        out = self.root / 'out' / 'report.json'
        original = self.source.read_bytes()
        other = self.root / 'other.docx'
        doc = Document()
        doc.add_paragraph('另一版本的交付期为35日。')
        doc.save(other)
        read = Path.read_bytes

        def swapped(file):
            return read(other) if file == self.source else read(file)

        def check(version):
            full = lr.review_contract(self.source, self.base_draft(), '乙方', out_path=out,
                                      emit_docx=True, expected_version=version)
            segment = lr.validate_segment_draft(self.source, path, 1, draft, expected_version=version)
            for verdict in (full, segment):
                self.assertFalse(verdict['success'])
                self.assertEqual(verdict.get('code'), 'CONTRACT_SOURCE_CHANGED', verdict)
                self.assertEqual(verdict['stage'], 'error')
            self.assertFalse(out.exists())

        with patch.object(Path, 'read_bytes', swapped):
            check(manifest)
        self.assertEqual(self.source.read_bytes(), original)
        check(dict(manifest, source_text_sha256='0' * 64))
        self.assertEqual(lr.validate_segment_draft(self.source, path, 1, draft, expected_version=manifest)['stage'],
                         'validation')

    def test_document_manifest_partitions_blocks_without_loss(self):
        blocks, text, manifest, path = self._manifest_fixture()
        by_id = {b['block_id']: b for b in blocks}
        self.assertGreater(manifest['segment_count'], 1)
        self.assertEqual(lc.manifest_consistency_errors(manifest, blocks), [])
        flat = [bid for seg in manifest['segments'] for bid in seg['block_ids']]
        self.assertEqual(flat, [b['block_id'] for b in blocks], '块顺序与集合必须完整、不重不漏')
        self.assertEqual(len(flat), len(set(flat)))
        for seg in manifest['segments']:
            expected = lr.text_hash('\n'.join(by_id[bid]['text'] for bid in seg['block_ids']))
            self.assertEqual(seg['text_sha256'], expected)
        tiny = lc.build_document_manifest(blocks, manifest['source_file_sha256'], manifest['source_text_sha256'], max_chars=10, max_blocks=1)
        self.assertEqual(lc.manifest_consistency_errors(tiny, blocks), [])
        self.assertEqual(len([bid for s in tiny['segments'] for bid in s['block_ids']]), len(blocks))

    def test_segment_prompt_is_local_and_synthesis_gathers_all(self):
        blocks, text, manifest, path = self._manifest_fixture()
        by_id = {b['block_id']: b for b in blocks}
        p1 = lr.build_segment_prompt(self.source, '乙方', 'full-fix', '设备买卖', 'auto', str(path), 1)
        user = p1['messages'][1]['content']
        seg1, seg2 = manifest['segments'][0], manifest['segments'][1]
        own_texts = [by_id[bid]['text'] for bid in seg1['block_ids']]
        other_texts = [by_id[bid]['text'] for bid in seg2['block_ids']]
        for value in own_texts:
            self.assertIn(value, user)
        for value in other_texts:
            if value not in own_texts:
                self.assertNotIn(value, user, '分段 prompt 不得包含其他段正文')
        self.assertIn('segment_id', user)
        self.assertIn('S01-', user)
        results = []
        for seg in manifest['segments']:
            results.append({'segment_id': seg['segment_id'], 'segment_summary': '该段摘要-' + seg['segment_id'],
                            'findings': [], 'edits': [], 'questions': []})
        rp_file = self.root / 'segment_results.json'
        rp_file.write_text(json.dumps(results, ensure_ascii=False), encoding='utf-8')
        synth = lr.build_synthesis_prompt(self.source, '乙方', 'full-fix', '设备买卖', 'auto', str(path), str(rp_file))
        content = synth['messages'][1]['content']
        self.assertIn('全局合议', content)
        for seg in manifest['segments']:
            self.assertIn(seg['segment_id'], content)
            self.assertIn('该段摘要-' + seg['segment_id'], content)
        rp_file.write_text(json.dumps(results[:-1], ensure_ascii=False), encoding='utf-8')
        with self.assertRaises(ValueError):
            lr.build_synthesis_prompt(self.source, '乙方', 'full-fix', '设备买卖', 'auto', str(path), str(rp_file))

    def test_segment_result_validator_requires_namespace_and_local_quotes(self):
        blocks, text, manifest, path = self._manifest_fixture()
        by_id = {b['block_id']: b for b in blocks}
        seg = manifest['segments'][0]
        bid = seg['block_ids'][-1]
        quote = by_id[bid]['text']
        ok = {'segment_id': seg['segment_id'], 'segment_summary': '本段摘要', 'findings': [
            {'id': 'S01-F1', 'block_ids': [bid], 'quote': quote}], 'edits': [], 'questions': []}
        self.assertEqual(lc.validate_segment_result(seg, ok, blocks), [])
        bad_id = copy.deepcopy(ok); bad_id['findings'][0]['id'] = 'F1'
        self.assertIn('命名空间', '\n'.join(lc.validate_segment_result(seg, bad_id, blocks)))
        other = manifest['segments'][1]['block_ids'][0]
        bad_block = copy.deepcopy(ok); bad_block['findings'][0]['block_ids'] = [other]; bad_block['findings'][0]['quote'] = by_id[other]['text']
        self.assertIn('只能引用本段', '\n'.join(lc.validate_segment_result(seg, bad_block, blocks)))
        bad_quote = copy.deepcopy(ok); bad_quote['findings'][0]['quote'] = '完全编造的引文。'
        self.assertIn('不是本段', '\n'.join(lc.validate_segment_result(seg, bad_quote, blocks)))

    def test_segment_targets_and_related_quotes_must_be_local_and_unique(self):
        blocks = [{'block_id': f'body/{i}', 'text': text} for i, text in enumerate(
            ['按期付款。', '留存凭证。签收。签收。', '交付设备。'])]
        seg = {'segment_id': 'seg-01', 'index': 1, 'block_ids': ['body/0', 'body/1']}
        finding = {'id': 'S01-F1', 'block_ids': ['body/0'], 'quote': '按期付款。'}
        draft = {'segment_id': 'seg-01', 'segment_summary': '本段摘要', 'findings': [finding],
                 'cross_segment_notes': ['请全局合议核对其他段的交付期限。']}
        edit = {'finding_id': 'S01-F1', 'action': 'append', 'revised': '另行协商。'}
        draft['edits'] = [edit]
        self.assertEqual(lc.validate_segment_result(seg, draft, blocks), [])
        for field in ('related_quotes', 'replace', 'delete'):
            for bid, quote, error in [('body/1', '留存凭证。', ''), ('body/2', '交付设备。', '只能引用本段'),
                                      ('body/1', '无此内容。', '逐字摘录'), ('body/1', '签收。', '唯一定位'),
                                      ('body/1', '', '非空原文'), ('body/1', 3, '非空原文')]:
                with self.subTest(field=field, quote=quote):
                    candidate = copy.deepcopy(draft)
                    if field == 'related_quotes':
                        candidate['findings'][0][field] = [{'block_id': bid, 'quote': quote}]
                    else:
                        candidate['edits'][0].update(action=field, block_id=bid, target_quote=quote)
                    errors = lc.validate_segment_result(seg, candidate, blocks)
                    if error:
                        self.assertIn(error, str(errors))
                    else:
                        self.assertEqual(errors, [])

    def test_report_parts_roundtrip_and_tamper_detection(self):
        result = self.compile_ok()
        manifest, parts = rp.build_report_parts(result)
        merged = rp.merge_part_payloads([p['payload'] for p in parts])
        self.assertEqual(merged, result, '分节合并必须与完整底稿一致')
        self.assertEqual(manifest['part_count'], len(parts))
        self.assertEqual([p['meta']['index'] for p in parts], list(range(1, len(parts) + 1)))
        self.assertEqual(manifest['full_report_sha256'], rp._sha_obj(result))
        out = self.root / 'parts-report'
        out.mkdir()
        written = rp.write_report_parts(out, result)
        self.assertEqual(rp.verify_report_parts(out), [])
        self.assertEqual([p['index'] for p in written['parts']], list(range(1, len(parts) + 1)))
        part1 = out / written['parts'][0]['file_name']
        payload = json.loads(part1.read_text(encoding='utf-8'))
        payload['contract_type'] = '被篡改'
        part1.write_text(json.dumps(payload, ensure_ascii=False), encoding='utf-8')
        errors = rp.verify_report_parts(out)
        self.assertNotEqual(errors, [])
        self.assertIn('content_sha256', '\n'.join(errors))
        (out / written['parts'][-1]['file_name']).unlink()
        self.assertNotEqual(rp.verify_report_parts(out), [])

    def test_review_contract_attaches_manifest_and_report_parts(self):
        blocks, text, manifest, path = self._manifest_fixture()
        draft = self.base_draft()
        out = self.root / 'segmented-review' / 'report.json'
        out.parent.mkdir(parents=True, exist_ok=True)
        summary = lr.review_contract(str(self.source), draft, '乙方', 'full-fix', '测试模型桩', str(out), True, 'auto', None, str(path))
        self.assertTrue(summary['success'], summary)
        data = json.loads(out.read_text(encoding='utf-8'))['data']
        self.assertEqual(data['document_manifest']['segment_count'], manifest['segment_count'])
        self.assertEqual(data['document_manifest']['source_text_sha256'], data['source_text_sha256'])
        self.assertTrue(data['segmentation']['enabled'])
        self.assertEqual(rp.verify_report_parts(out.parent), [])
        part_manifest = json.loads((out.parent / 'internal_report_manifest.json').read_text(encoding='utf-8'))
        self.assertEqual(part_manifest['part_count'], len(part_manifest['parts']))
        bad = copy.deepcopy(manifest); bad['source_text_sha256'] = '0' * 64
        bad_path = self.root / 'bad_manifest.json'
        bad_path.write_text(json.dumps(bad, ensure_ascii=False), encoding='utf-8')
        out2 = self.root / 'segmented-review-bad' / 'report.json'
        out2.parent.mkdir(parents=True, exist_ok=True)
        bad_summary = lr.review_contract(str(self.source), draft, '乙方', 'full-fix', '测试模型桩', str(out2), True, 'auto', None, str(bad_path))
        self.assertFalse(bad_summary['success'])
        self.assertIn('document_manifest', '\n'.join(bad_summary.get('errors', [])))
        self.assertEqual(bad_summary.get('code'), 'CONTRACT_SOURCE_CHANGED')

if __name__ == '__main__':
    unittest.main(verbosity=2)
