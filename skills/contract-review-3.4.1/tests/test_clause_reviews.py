"""Regression tests for the two mandatory independent clause reviews."""
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import risk_engine as e
import report_writer as rw


GOOD_CONTRACT = '''第一条 双方权利义务
甲方应于2027年1月1日前交付符合国家标准的货物，并提供验收单。
乙方应于收货后10日内支付价款10000元，并提供付款凭证。
第二条 违约责任
甲方逾期交付的，每逾期一日按合同总价款0.1%支付违约金，累计不超过合同总价款的10%；经书面催告后15日内仍未交付，乙方有权解除合同。
乙方逾期付款的，每逾期一日按未付款项0.05%支付违约金，累计不超过未付款项的10%；甲方有权解除合同。'''


def review(result, review_id):
    return next(x for x in result['clause_reviews'] if x['id'] == review_id)


def check(item, check_id):
    return next(x for x in item['checklist'] if x['id'] == check_id)


class ClauseReviews(unittest.TestCase):
    def test_required_reviews_always_present_with_all_checkpoints(self):
        r = e.analyze(GOOD_CONTRACT, mode='full-fix', filename='买卖合同.docx')
        self.assertEqual([x['id'] for x in r['clause_reviews']],
                         ['rights_obligations', 'breach_operability'])
        rights = review(r, 'rights_obligations')
        breach = review(r, 'breach_operability')
        self.assertTrue(rights['screened'] and breach['screened'])
        self.assertEqual(
            {x['id'] for x in rights['checklist']},
            {'clause_coverage', 'completeness', 'reciprocity', 'operability',
             'liability_link', 'legal_consequence'},
        )
        self.assertEqual(
            {x['id'] for x in breach['checklist']},
            {'breach_event', 'liable_party', 'remedy', 'amount_formula', 'start_date',
             'cap', 'notice_cure_termination_evidence', 'legal_consequence'},
        )
        self.assertTrue(all(x.get('label') and x.get('finding') for x in rights['checklist']))
        self.assertTrue(all(x.get('label') and x.get('finding') for x in breach['checklist']))
        self.assertTrue(r['review_scope']['not_reviewed'])

    def test_legal_consequence_is_not_replaced_by_contract_only_review(self):
        r = e.analyze(GOOD_CONTRACT, mode='risk-only')
        for rid in ('rights_obligations', 'breach_operability'):
            legal = check(review(r, rid), 'legal_consequence')
            self.assertEqual(legal['status'], 'unverified')
            self.assertIn('民法典', legal['finding'])
            self.assertIn('法定', legal['finding'])
            self.assertIn('待核验', legal['finding'])
        rendered = rw.render_markdown(r)
        self.assertIn('不履行/履行不符的法定后果', rendered)
        self.assertIn('未审（不得默认为无风险）', rendered)

    def test_missing_breach_clause_reports_statutory_fallback_and_no_false_certainty(self):
        text = ('第一条 双方权利义务\n甲方应于3日内交付1000元货物。\n'
                '乙方应于5日内支付价款1000元。')
        r = e.analyze(text, mode='full-fix', filename='买卖合同.docx')
        breach = review(r, 'breach_operability')
        self.assertEqual(check(breach, 'breach_event')['status'], 'gap')
        missing = next(f for f in breach['findings'] if f['id'] == 'breach_operability.missing')
        self.assertEqual(missing['severity'], 'medium')
        self.assertIn('民法典', missing['problem'])
        self.assertIn('未约定不当然等于没有责任', missing['problem'])
        self.assertEqual(missing['auto_fixable'], False)
        self.assertIn('法定', missing['recommendation'])
        rights = review(r, 'rights_obligations')
        liability = next(f for f in rights['findings'] if f['id'] == 'rights_obligations.liability_link')
        self.assertEqual(liability['severity'], 'medium')
        self.assertIn('未约定不当然等于没有责任', liability['problem'])

    def test_blank_penalty_amount_is_a_gap_and_legal_fallback_is_disclosed(self):
        text = ('第一条 双方权利义务\n甲方应于3日内交货。\n乙方应于5日内付款1000元。\n'
                '第二条 违约责任\n任何一方违约，应承担违约金____元。')
        r = e.analyze(text, mode='full-fix')
        breach = review(r, 'breach_operability')
        self.assertEqual(check(breach, 'amount_formula')['status'], 'gap')
        finding = next(f for f in breach['findings'] if f['id'] == 'breach_operability.amount_formula')
        self.assertEqual(finding['severity'], 'high')
        self.assertIn('空白', finding['problem'])
        self.assertIn('民法典', finding['problem'])
        self.assertIn('不能把法定救济等同于约定金额清楚', finding['problem'])

    def test_single_sided_rights_are_an_independent_finding(self):
        text = ('第一条 双方权利义务\n'
                '甲方有权要求乙方交付货物。甲方有权要求乙方支付违约金。'
                '甲方有权要求乙方赔偿损失。甲方有权解除合同。\n'
                '乙方应于3日内交付货物。')
        r = e.analyze(text, mode='risk-only')
        rights = review(r, 'rights_obligations')
        self.assertEqual(check(rights, 'reciprocity')['status'], 'gap')
        finding = next(f for f in rights['findings'] if f['id'] == 'rights_obligations.reciprocity')
        self.assertIn('文本结构线索', finding['problem'])
        self.assertIn('不是效力结论', check(rights, 'reciprocity')['finding'])
        self.assertTrue(any(x['id'] == 'rights_obligations' for x in r['risks']))

    def test_evidence_locations_standards_and_report_are_explicit(self):
        r = e.analyze(GOOD_CONTRACT, mode='full-fix')
        rights = review(r, 'rights_obligations')
        located = [ev for c in rights['checklist'] for ev in c['evidence']]
        self.assertTrue(located)
        self.assertTrue(all('location' in ev for ev in located))
        self.assertTrue(any('第一条' in ev['location'] for ev in located))
        for rv in r['clause_reviews']:
            for finding in rv['findings']:
                self.assertTrue(finding.get('standard'))
                self.assertTrue(finding.get('grade'))
                self.assertFalse(finding['auto_fixable'])
        rendered = rw.render_markdown(r)
        for expected in ('独立审查项（必查', '审查分级', '全国律协指引', '是否可自动写回：否',
                         '未审查/适用边界'):
            self.assertIn(expected, rendered)
        self.assertIn('审查范围与未审项', rendered)
        self.assertIn('法定违约责任', rendered)

    def test_risk_only_keeps_reviews_read_only(self):
        r = e.analyze(GOOD_CONTRACT, mode='risk-only')
        for item in r['risks']:
            if item.get('independent_review'):
                self.assertEqual(item['fix_scope'], 'out')
                self.assertNotIn('revised', item)
                self.assertTrue(item['manual_only'])


if __name__ == '__main__':
    unittest.main(verbosity=2)
