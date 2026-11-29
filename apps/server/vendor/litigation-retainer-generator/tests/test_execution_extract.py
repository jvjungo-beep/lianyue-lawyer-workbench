"""Execution extraction tests use invented people and case data only."""
import importlib.util
from pathlib import Path
import tempfile
import unittest

from docx import Document
from pypdf import PdfWriter

ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("execution_extract", ROOT / "execution_extract.py")
EXTRACT = None
if SPEC and SPEC.origin and Path(SPEC.origin).exists():
    EXTRACT = importlib.util.module_from_spec(SPEC)
    SPEC.loader.exec_module(EXTRACT)


def sample_pages(header=True):
    return [
        {"page": 1, "text": ("演示市甲区人民法院\n民事判决书\n" if header else "") + """
（2024）演0101民初123号
原告：甲测试，男，1990年2月3日出生，汉族，住址演示市甲路1号，公民身份号码TEST-ID-A。
委托诉讼代理人：代理甲，演示律师事务所律师。
被告：乙测试，女，1992年4月5日出生，汉族，住址演示市乙路2号，公民身份号码TEST-ID-B。
原告甲测试与被告乙测试民间借贷纠纷一案，本院已审理终结。
原告向本院提出诉讼请求：本金990000元及利息，自起诉状送达之日起计算。
"""},
        {"page": 2, "text": """
本院认为，本案为民间借贷纠纷。判决如下：
一、被告乙测试应于本判决生效之日起十日内偿还原告甲测试借款本金120000元及利息（以120000元为基数，自2024年3月4日起计算，按照年利率3.45%的标准计算至实际清偿之日）；
二、被告乙测试应于本判决生效之日起十日内支付原告甲测试担保费用500元。
"""},
        {"page": 3, "text": """
如果被告未按本判决指定的期间履行给付金钱义务，应当加倍支付迟延履行期间的债务利息。
案件受理费2000元、担保费1500元，由被告负担。原告已预交上述受理费，由本院退回。被告应在本判决生效之日起七日内向本院缴纳上述应负担费用。
如不服本判决，可以在判决书送达之日起十五日内上诉于演示市中级人民法院。
审判员 审判甲
二〇二四年五月六日
"""},
    ]


class ExecutionExtractTests(unittest.TestCase):
    def test_fixed_interest_is_not_dropped_into_zero(self):
        pages=sample_pages()
        pages[1]['text']=pages[1]['text'].replace('本金120000元及利息（','本金120000元及利息1000元，另计利息（')
        result=EXTRACT.extract_elements(pages,'fictional.pdf')
        self.assertEqual(result['fixed_interest']['amount'],'1000')
        self.assertTrue(result['fixed_interest']['source'])

    def setUp(self):
        self.assertIsNotNone(EXTRACT, "execution_extract module must be implemented")

    def test_extracts_awarded_not_requested_money_and_party_fields(self):
        result = EXTRACT.extract_elements(sample_pages(), "fictional.pdf")
        self.assertEqual(result["principal"], "120000")
        self.assertEqual(result["case_number"], "（2024）演0101民初123号")
        self.assertEqual(result["cause"], "民间借贷纠纷")
        self.assertEqual(result["applicants"][0]["name"], "甲测试")
        self.assertEqual(result["respondents"][0]["name"], "乙测试")
        self.assertEqual(result["applicants"][0]["id_number"], "TEST-ID-A")
        self.assertEqual(result["applicants"][0]["birth_date"], "1990-02-03")
        self.assertEqual(result["respondents"][0]["address"], "演示市乙路2号")
        self.assertEqual(result["awarded_costs"][0]["amount"], "500")
        self.assertEqual(len(result["awarded_costs"]), 1)

    def test_court_costs_retained_as_source_but_not_awarded_to_applicant(self):
        result = EXTRACT.extract_elements(sample_pages())
        self.assertIn("向本院缴纳", result["court_costs_text"])
        self.assertIn("2000元", result["operative_text"])
        self.assertNotIn("上诉于", result["operative_text"])
        self.assertEqual(result["sources"]["court_costs_text"]["page"], 3)

    def test_interest_and_performance_period_come_from_dispositive(self):
        result = EXTRACT.extract_elements(sample_pages())
        interest = result["ordinary_interest"]
        self.assertEqual(interest["base"], "120000")
        self.assertEqual(interest["annual_rate"], "3.45")
        self.assertEqual(interest["start_date"], "2024-03-04")
        self.assertEqual(interest["source"]["page"], 2)
        self.assertIn("十日", result["performance_period_text"])
        self.assertNotIn("起诉状送达", interest["text"])

    def test_effective_date_is_never_inferred_from_judgment_date(self):
        result = EXTRACT.extract_elements(sample_pages())
        self.assertIsNone(result["effective_date"])
        self.assertTrue(any("生效" in warning for warning in result["warnings"]))

    def test_missing_header_does_not_use_appellate_court(self):
        result = EXTRACT.extract_elements(sample_pages(False))
        self.assertIsNone(result["issuing_court"])
        self.assertEqual(EXTRACT.extract_elements(sample_pages())["issuing_court"], "演示市甲区人民法院")

    def test_multiple_parties_and_joint_liability_need_review(self):
        pages = sample_pages()
        pages[0]["text"] += "被告：丙测试，男，住址演示市丙路3号。"
        pages[1]["text"] += "三、被告丙测试对上述债务承担连带责任。"
        result = EXTRACT.extract_elements(pages)
        self.assertTrue(result["needs_review"])
        self.assertIsNone(result["principal"])
        self.assertTrue(any("多主体" in warning or "连带" in warning for warning in result["warnings"]))

    def test_unsupported_behavior_judgment_requires_manual_mapping(self):
        pages = sample_pages()
        pages[1]["text"] = "判决如下：一、被告乙测试向原告甲测试交付演示车辆一辆。"
        result = EXTRACT.extract_elements(pages)
        self.assertTrue(result["needs_review"])
        self.assertIsNone(result["principal"])

    def test_reversed_payment_direction_is_not_assumed_from_litigation_role(self):
        pages = sample_pages()
        pages[1]["text"] = "判决如下：一、原告甲测试应于本判决生效之日起十日内支付被告乙测试借款本金120000元。"
        result = EXTRACT.extract_elements(pages)
        self.assertTrue(result["needs_review"])
        self.assertIsNone(result["principal"])

    def test_organization_identification_does_not_require_gender(self):
        pages = sample_pages()
        pages[0]["text"] = pages[0]["text"].replace(
            "原告：甲测试，男，1990年2月3日出生，汉族，住址演示市甲路1号，公民身份号码TEST-ID-A。",
            "原告：演示甲有限公司，住所地演示市甲路1号，统一社会信用代码TEST-ORG-A。",
        ).replace("甲测试", "演示甲有限公司")
        pages[1]["text"] = pages[1]["text"].replace("甲测试", "演示甲有限公司")
        result = EXTRACT.extract_elements(pages)
        self.assertEqual(result["applicants"][0]["kind"], "organization")
        self.assertEqual(result["principal"], "120000")

    def test_multiple_numbered_installments_require_review_even_without_keyword(self):
        pages = sample_pages()
        pages[1]["text"] = "判决如下：一、被告乙测试于2024年8月1日偿还原告甲测试借款本金100000元，于2024年9月1日偿还原告甲测试借款本金20000元。"
        result = EXTRACT.extract_elements(pages)
        self.assertTrue(result["needs_review"])
        self.assertIsNone(result["principal"])

    def test_missing_gender_does_not_turn_natural_person_into_organization(self):
        pages = sample_pages()
        pages[0]["text"] = pages[0]["text"].replace("，男，1990年2月3日出生，汉族", "")
        result = EXTRACT.extract_elements(pages)
        self.assertEqual(result["applicants"][0]["kind"], "individual")

    def test_no_unambiguous_party_type_requires_review(self):
        pages = sample_pages()
        pages[0]["text"] = pages[0]["text"].replace(
            "原告：甲测试，男，1990年2月3日出生，汉族，住址演示市甲路1号，公民身份号码TEST-ID-A。",
            "原告：甲测试，地址待核实。",
        )
        result = EXTRACT.extract_elements(pages)
        self.assertTrue(result["needs_review"])
        self.assertIsNone(result["principal"])

    def test_empty_page_requires_ocr(self):
        with self.assertRaisesRegex(ValueError, "OCR|文字"):
            EXTRACT.extract_elements([{"page": 1, "text": ""}])

    def test_non_civil_document_is_not_mislabeled_as_civil_judgment(self):
        pages = sample_pages()
        pages[0]['text'] = pages[0]['text'].replace('民事判决书', '行政判决书').replace('民初', '行初')
        result = EXTRACT.extract_elements(pages)
        self.assertNotEqual(result['document_type'], '民事判决书')
        self.assertIsNone(result['principal'])
        self.assertTrue(result['needs_review'])

    def test_docx_and_text_sources_are_read(self):
        with tempfile.TemporaryDirectory() as td:
            txt = Path(td) / "fiction.md"
            txt.write_text("判决如下：虚构测试", encoding="utf-8")
            self.assertIn("虚构测试", EXTRACT.read_source(txt)[0]["text"])
            docx = Path(td) / "fiction.docx"
            doc = Document()
            doc.add_paragraph("第一段")
            doc.add_table(rows=1, cols=1).cell(0, 0).text = "表格内容"
            doc.save(docx)
            self.assertIn("表格内容", EXTRACT.read_source(docx)[0]["text"])

    def test_blank_pdf_does_not_silently_succeed(self):
        with tempfile.TemporaryDirectory() as td:
            pdf = Path(td) / "blank.pdf"
            writer = PdfWriter()
            writer.add_blank_page(width=595, height=842)
            writer.write(pdf)
            with self.assertRaisesRegex(ValueError, "OCR|文字"):
                EXTRACT.read_source(pdf)


if __name__ == "__main__":
    unittest.main()
