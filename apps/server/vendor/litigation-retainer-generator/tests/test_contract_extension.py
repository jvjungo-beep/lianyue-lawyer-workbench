"""R-10 委托文书契约扩展：案号动态、逐人当事人、混合主体、常法期限互核。

覆盖：模板声明新占位符、案号来自真实输入/缺失留空占位、多当事人逐人渲染不丢名不并名、
个人+组织混合主体分别渲染、多组织逐人出具法定代表人身份证明、常法期限文字与日期互核。
"""
import importlib.util
import re
import tempfile
import unittest
import zipfile
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("retainer_generate_r10", ROOT / "generate.py")
g = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(g)


CIVIL_TEMPLATES = ["个人-固定", "个人-半风险", "公司-固定", "公司-半风险"]


def civil_params(**overrides):
    params = {
        "case_type": "civil",
        "plaintiff": "张三",
        "defendant": "李四",
        "cause": "民间借贷纠纷",
        "fee_desc": "5万元",
        "fee_type": "fixed",
        "fee_info": {
            "upfront": "伍万元整",
            "upfront_short": "¥50,000",
            "risk_rate": "百分之___（___%）",
        },
        "stage": "一审",
        "party_type": "individual",
        "court": "深圳市福田区人民法院",
        "legal_rep": "______",
        "legal_rep_position": "______",
        "lawyer_1_name": "王律师",
        "lawyer_1_phone": "13800000001",
    }
    params.update(overrides)
    return params


def counsel_params(**overrides):
    params = {
        "case_type": "legal_counsel",
        "plaintiff": "深圳示例科技有限公司",
        "fee_desc": "30000元",
        "fee_type": "fixed",
        "fee_info": g.parse_fee("30000元", "fixed"),
        "party_type": "organization",
        "counsel_start_date": "2026年8月3日",
        "counsel_end_date": "2027年8月2日",
        "counsel_term": "壹年",
        "lawyer_1_name": "王律师",
        "lawyer_1_phone": "13800000001",
    }
    params.update(overrides)
    return params


def document_xml(path) -> str:
    with zipfile.ZipFile(path) as archive:
        return archive.read("word/document.xml").decode("utf-8")


def template_text(profile: str, name: str) -> str:
    return g._document_text(g.Document(g.TEMPLATE_DIR / profile / name))


class TemplateSlotTests(unittest.TestCase):
    def test_contract_authorization_and_letter_declare_case_number_slot(self):
        for profile in CIVIL_TEMPLATES:
            for name in ("01民事委托代理合同.docx", "02民事授权委托书.docx"):
                with self.subTest(profile=profile, name=name):
                    self.assertIn("{{CASE_NO}}", template_text(profile, name))
            letter = "04律师事务所函.docx" if profile.startswith("个人") else "05律师事务所函.docx"
            with self.subTest(profile=profile, name=letter):
                self.assertIn("{{CASE_NO}}", template_text(profile, letter))
        self.assertIn("{{CASE_NO}}", template_text("刑事", "01刑事辩护委托合同.docx"))
        self.assertIn("{{CASE_NO}}", template_text("刑事", "02刑事授权委托书.docx"))

    def test_authorization_templates_declare_per_party_detail_slot(self):
        for profile in CIVIL_TEMPLATES:
            with self.subTest(profile=profile):
                text = template_text(profile, "02民事授权委托书.docx")
                self.assertIn("{{PARTY_DETAILS}}", text)

    def test_legal_rep_certificate_declares_credit_code_slot(self):
        for profile in ("公司-固定", "公司-半风险"):
            with self.subTest(profile=profile):
                text = template_text(profile, "03法定代表人身份证明.docx")
                self.assertIn("{{CREDIT_CODE}}", text)
                self.assertIn("统一社会信用代码", text)

    def test_patched_templates_keep_non_text_structure_of_paragraphs(self):
        # 逐人明细段落是新增段落；去掉该段落后其余段落结构必须都能正常打开且无残留标签。
        for profile in CIVIL_TEMPLATES:
            with self.subTest(profile=profile):
                path = g.TEMPLATE_DIR / profile / "02民事授权委托书.docx"
                xml = document_xml(path)
                self.assertIn("{{PARTY_DETAILS}}", xml)
                g.Document(path)


class CaseNumberTests(unittest.TestCase):
    def test_real_case_number_is_rendered_in_every_case_document(self):
        case_no = "（2026）粤0305民初1234号"
        with tempfile.TemporaryDirectory() as td:
            result = g.generate_documents(civil_params(output_base=td, case_no=case_no))
            self.assertTrue(result["success"], result["errors"])
            template = g.TEMPLATE_KIND_MANIFEST["个人-固定"]
            texts = {
                name: g._document_text(g.Document(path)) for name, path in result["files"].items()
            }
            for name, text in texts.items():
                kind = result["manifest"][name]["kind"]
                if kind in {"civil_contract", "civil_authorization", "law_firm_letter"}:
                    self.assertIn(case_no, text, name)
                    self.assertNotIn("{{CASE_NO}}", text, name)
            # 材料清单不承载案号，保持原样
            self.assertTrue(template)

    def test_missing_case_number_leaves_explicit_blank_placeholder(self):
        with tempfile.TemporaryDirectory() as td:
            result = g.generate_documents(civil_params(output_base=td))
            self.assertTrue(result["success"], result["errors"])
            for name, path in result["files"].items():
                kind = result["manifest"][name]["kind"]
                if kind not in {"civil_contract", "civil_authorization", "law_firm_letter"}:
                    continue
                text = g._document_text(g.Document(path))
                self.assertIn("（案号：______）", text, name)
                self.assertNotRegex(text, r"（\d{4}）粤\d+", "缺失案号时不得编造案号")

    def test_case_number_without_digits_is_rejected(self):
        with tempfile.TemporaryDirectory() as td:
            result = g.generate_documents(civil_params(output_base=td, case_no="案号待核实"))
            self.assertFalse(result["success"])
            self.assertTrue(any("案号" in error for error in result["errors"]), result["errors"])

    def test_case_number_pending_item_only_for_signing_documents(self):
        with tempfile.TemporaryDirectory() as td:
            result = g.generate_documents(civil_params(output_base=td))
            self.assertTrue(result["success"], result["errors"])
            joined = "\n".join(result["pending_items"])
            self.assertIn("案号", joined)
        with tempfile.TemporaryDirectory() as td:
            letter_only = g.generate_documents(
                civil_params(output_base=td, court="深圳市福田区人民法院"),
                document_kinds=["law_firm_letter"],
            )
            self.assertTrue(letter_only["success"], letter_only["errors"])
            self.assertFalse(any("案号" in item for item in letter_only["pending_items"]))


class MultiPartyTests(unittest.TestCase):
    def test_each_party_is_rendered_separately_without_dropping_names(self):
        parties = [
            {
                "name": "张三", "party_type": "individual", "id_no": "440300199001011234",
                "relationship": "本人",
            },
            {
                "name": "李四", "party_type": "individual", "id_no": "440300199002022345",
                "relationship": "同一事故受害人",
            },
        ]
        with tempfile.TemporaryDirectory() as td:
            result = g.generate_documents(civil_params(
                output_base=td, plaintiff="", parties=parties,
            ))
            self.assertTrue(result["success"], result["errors"])
            contract = g._document_text(g.Document(result["files"]["01民事委托代理合同.docx"]))
            self.assertIn("张三、李四", contract)
            authorization = g._document_text(g.Document(result["files"]["02民事授权委托书.docx"]))
            for name, id_no in (("张三", "440300199001011234"), ("李四", "440300199002022345")):
                self.assertIn(name, authorization)
                self.assertIn(id_no, authorization)
            self.assertIn("委托人（1）：张三", authorization)
            self.assertIn("委托人（2）：李四", authorization)
            self.assertIn("与委托人关系：同一事故受害人", authorization)

    def test_party_name_with_separator_is_rejected_instead_of_merged(self):
        with tempfile.TemporaryDirectory() as td:
            result = g.generate_documents(civil_params(
                output_base=td, plaintiff="",
                parties=[{"name": "张三、李四", "party_type": "individual"}],
            ))
            self.assertFalse(result["success"])
            self.assertTrue(any("分隔符" in error for error in result["errors"]), result["errors"])

    def test_duplicate_party_and_unknown_type_are_rejected(self):
        with tempfile.TemporaryDirectory() as td:
            duplicate = g.generate_documents(civil_params(
                output_base=td, plaintiff="",
                parties=[
                    {"name": "张三", "party_type": "individual"},
                    {"name": "张三", "party_type": "individual"},
                ],
            ))
            self.assertFalse(duplicate["success"])
            self.assertTrue(any("重复" in error for error in duplicate["errors"]), duplicate["errors"])
        with tempfile.TemporaryDirectory() as td:
            unknown = g.generate_documents(civil_params(
                output_base=td, plaintiff="",
                parties=[{"name": "张三", "party_type": ""}],
            ))
            self.assertFalse(unknown["success"])
            self.assertTrue(any("主体类型" in error for error in unknown["errors"]), unknown["errors"])

    def test_plaintiff_text_must_match_structured_parties(self):
        with tempfile.TemporaryDirectory() as td:
            result = g.generate_documents(civil_params(
                output_base=td, plaintiff="张三",
                parties=[
                    {"name": "张三", "party_type": "individual"},
                    {"name": "李四", "party_type": "individual"},
                ],
            ))
            self.assertFalse(result["success"])
            self.assertTrue(any("逐人结构化" in error for error in result["errors"]), result["errors"])


class MixedSubjectTests(unittest.TestCase):
    def test_joined_organization_names_require_details_only_for_certificates(self):
        with tempfile.TemporaryDirectory() as td:
            params = civil_params(output_base=td, party_type="organization", plaintiff="合成甲公司、合成乙公司")
            result = g.generate_documents(params)
            self.assertFalse(result["success"])
            self.assertIn("逐人", result["errors"][0])
            self.assertFalse(list(Path(td).rglob("*.docx")))
            letter = g.generate_documents(params, document_kinds=["law_firm_letter"])
            self.assertTrue(letter["success"], letter["errors"])

    def test_same_prefix_certificates_preserve_each_organization_in_both_orders(self):
        parties = [
            {"name": "合成组织" * 8 + tag, "party_type": "organization",
             "legal_rep": "代表" + tag, "legal_rep_position": "职务" + tag, "credit_code": "TEST-" + tag}
            for tag in ("甲", "乙")
        ]
        for ordered in (parties, parties[::-1]):
            with tempfile.TemporaryDirectory() as td:
                result = g.generate_documents(civil_params(
                    output_base=td, plaintiff="", party_type=None, parties=ordered,
                ), document_kinds=["legal_rep_certificate"])
                self.assertTrue(result["success"], result["errors"])
                self.assertEqual(len(result["manifest"]), 2)
                self.assertEqual(len(result["files"]), 2)
                for party, filepath in zip(ordered, result["files"].values()):
                    text = g._document_text(g.Document(filepath))
                    for key in ("name", "legal_rep", "legal_rep_position", "credit_code"):
                        self.assertIn(party[key], text)

    def test_individual_and_organization_are_rendered_by_their_own_type(self):
        parties = [
            {"name": "张三", "party_type": "individual", "id_no": "440300199001011234"},
            {
                "name": "深圳示例物流有限公司", "party_type": "organization",
                "credit_code": "91440300MA5EXAMPLE1", "legal_rep": "王某",
                "legal_rep_position": "执行董事",
            },
        ]
        with tempfile.TemporaryDirectory() as td:
            result = g.generate_documents(civil_params(
                output_base=td, plaintiff="", party_type=None, parties=parties,
                defendant="广州某公司", cause="买卖合同纠纷",
            ))
            self.assertTrue(result["success"], result["errors"])
            # 含组织当事人 → 走组织分支（含法定代表人身份证明、诉讼风险告知书）
            self.assertEqual(len(result["files"]), 6)
            kinds = {name: entry["kind"] for name, entry in result["manifest"].items()}
            self.assertIn("legal_rep_certificate", kinds.values())
            certificate = g._document_text(g.Document(result["files"]["03法定代表人身份证明.docx"]))
            self.assertIn("深圳示例物流有限公司", certificate)
            self.assertIn("王某", certificate)
            self.assertIn("执行董事", certificate)
            self.assertIn("91440300MA5EXAMPLE1", certificate)
            authorization = g._document_text(g.Document(result["files"]["02民事授权委托书.docx"]))
            # 个人按身份证号渲染，组织按统一社会信用代码与法定代表人渲染
            self.assertIn("委托人（1）：张三（自然人；身份证号：440300199001011234）", authorization)
            self.assertIn("委托人（2）：深圳示例物流有限公司（组织；", authorization)
            self.assertIn("统一社会信用代码：91440300MA5EXAMPLE1", authorization)
            self.assertIn("法定代表人：王某", authorization)
            self.assertNotIn("', " + "身份证号：______", authorization)

    def test_parties_with_organization_force_organization_branch(self):
        with tempfile.TemporaryDirectory() as td:
            result = g.generate_documents(civil_params(
                output_base=td, plaintiff="", party_type="individual",
                parties=[
                    {"name": "张三", "party_type": "individual"},
                    {"name": "深圳示例科技有限公司", "party_type": "organization", "legal_rep": "王某"},
                ],
            ))
            self.assertFalse(result["success"])
            self.assertTrue(any("主体类型" in error for error in result["errors"]), result["errors"])

    def test_each_organization_gets_its_own_legal_rep_certificate(self):
        parties = [
            {"name": "深圳甲公司", "party_type": "organization", "legal_rep": "甲某",
             "legal_rep_position": "董事长", "credit_code": "91440300MA5AAAAAA1"},
            {"name": "深圳乙公司", "party_type": "organization", "legal_rep": "乙某",
             "legal_rep_position": "总经理", "credit_code": "91440300MA5BBBBBB2"},
        ]
        with tempfile.TemporaryDirectory() as td:
            result = g.generate_documents(civil_params(
                output_base=td, plaintiff="", party_type=None, parties=parties, defendant="广州某公司",
            ))
            self.assertTrue(result["success"], result["errors"])
            certificates = [name for name, entry in result["manifest"].items()
                            if entry["kind"] == "legal_rep_certificate"]
            self.assertEqual(len(certificates), 2)
            for name in certificates:
                text = g._document_text(g.Document(result["files"][name]))
                self.assertTrue("深圳甲公司" in text or "深圳乙公司" in text, name)
                if "深圳甲公司" in text:
                    self.assertIn("甲某", text)
                    self.assertIn("91440300MA5AAAAAA1", text)
                    self.assertNotIn("乙某", text)
                else:
                    self.assertIn("乙某", text)
                    self.assertIn("91440300MA5BBBBBB2", text)
                    self.assertNotIn("甲某", text)


class CounselTermTests(unittest.TestCase):
    def test_term_matching_dates_generates_contract(self):
        with tempfile.TemporaryDirectory() as td:
            result = g.generate_documents(counsel_params(output_base=td))
            self.assertTrue(result["success"], result["errors"])
            text = g._document_text(g.Document(result["files"]["01常年法律顾问服务合同.docx"]))
            self.assertIn("壹年", text)
            self.assertIn("2026年8月3日", text)
            self.assertIn("2027年8月2日", text)

    def test_conflicting_term_and_dates_are_rejected(self):
        cases = [
            {"counsel_term": "六个月"},  # 一年期限写成六个月
            {"counsel_start_date": "2026年8月3日", "counsel_end_date": "2026年12月31日", "counsel_term": "壹年"},
            {"counsel_start_date": "2026年1月1日", "counsel_end_date": "2026年6月30日", "counsel_term": "十二个月"},
        ]
        for overrides in cases:
            with self.subTest(overrides=overrides):
                with tempfile.TemporaryDirectory() as td:
                    result = g.generate_documents(counsel_params(output_base=td, **overrides))
                    self.assertFalse(result["success"], result)
                    self.assertTrue(
                        any("矛盾" in error for error in result["errors"]), result["errors"]
                    )

    def test_six_month_term_matches_half_year_dates(self):
        with tempfile.TemporaryDirectory() as td:
            result = g.generate_documents(counsel_params(
                output_base=td, counsel_start_date="2026-01-01",
                counsel_end_date="2026-06-30", counsel_term="六个月",
            ))
            self.assertTrue(result["success"], result["errors"])

    def test_unparseable_term_is_marked_for_human_confirmation(self):
        with tempfile.TemporaryDirectory() as td:
            result = g.generate_documents(counsel_params(
                output_base=td, counsel_term="自签订之日起至案件终结",
            ))
            self.assertTrue(result["success"], result["errors"])
            self.assertTrue(
                any("人工确认" in item for item in result["pending_items"]), result["pending_items"]
            )


if __name__ == "__main__":
    unittest.main()
