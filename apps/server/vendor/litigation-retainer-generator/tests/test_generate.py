from concurrent.futures import ThreadPoolExecutor
import copy
from datetime import date
import hashlib
import importlib.util
import json
import os
from decimal import Decimal
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile


ROOT = Path(__file__).resolve().parents[1]
SPEC = importlib.util.spec_from_file_location("retainer_generate", ROOT / "generate.py")
g = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(g)


def document_paragraph_xml(path: Path) -> list[str]:
    with zipfile.ZipFile(path) as archive:
        xml = archive.read("word/document.xml").decode("utf-8")
    return re.findall(r"<w:p(?:\s[^>]*)?>.*?</w:p>", xml, flags=re.DOTALL)


def paragraph_xml_with_text(path: Path, expected_text: str) -> str:
    for paragraph in document_paragraph_xml(path):
        text = re.sub(r"<[^>]+>", "", paragraph)
        if expected_text in text:
            return paragraph
    raise AssertionError(f"未找到包含 {expected_text!r} 的段落：{path}")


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
    }
    params.update(overrides)
    return params


def criminal_params(**overrides):
    params = {
        "case_type": "criminal",
        "client": "张父",
        "plaintiff": "张父",
        "defendant": "张某",
        "crime": "集资诈骗",
        "fee_desc": "5万元",
        "fee_type": "fixed",
        "fee_info": {
            "upfront": "伍万元整",
            "upfront_short": "¥50,000",
            "risk_rate": "百分之___（___%）",
        },
        "stage": "侦查、审查起诉、一审",
        "party_type": "individual",
        "detention": "深圳市第一看守所",
        "client_id_no": "440300199001011234",
        "client_phone": "13800138000",
        "client_relationship": "父子",
    }
    params.update(overrides)
    return params


def legal_counsel_params(**overrides):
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
        "lawyer_2_name": "李律师",
        "lawyer_2_phone": "13800000002",
    }
    params.update(overrides)
    return params


class MoneyParsingTests(unittest.TestCase):
    def test_arabic_amount_variants(self):
        cases = {
            "100000元": Decimal("100000"),
            "30,000元": Decimal("30000"),
            "3.5万元": Decimal("35000"),
            "1.5亿元": Decimal("150000000"),
            "5000.50元": Decimal("5000.50"),
        }
        for text, expected in cases.items():
            with self.subTest(text=text):
                self.assertEqual(g.parse_money(text), expected)

    def test_chinese_amount_variants(self):
        self.assertEqual(g.parse_money("人民币五万元"), Decimal("50000"))
        self.assertEqual(g.parse_money("壹拾万元"), Decimal("100000"))

    def test_currency_uppercase_preserves_cents(self):
        self.assertEqual(g.format_rmb_upper(Decimal("5000.50")), "伍仟元伍角")
        self.assertEqual(g.format_rmb_upper(Decimal("5000.05")), "伍仟元零伍分")

    def test_one_hundred_percent_is_supported(self):
        info = g.parse_fee("前期2万元+100%风险", "semi_risk")
        self.assertEqual(info["risk_rate"], "百分之一百（100%）")

    def test_percentage_is_not_treated_as_upfront_fee(self):
        with self.assertRaises(g.ValidationError):
            g.parse_fee("仅按回款20%风险", "semi_risk")

    def test_money_requires_complete_parse_and_positive_amount(self):
        for text in ["1e5", "0x10", "5万元律师费", "abc五万元", "0元"]:
            with self.subTest(text=text):
                with self.assertRaises(g.ValidationError):
                    g.parse_money(text)

    def test_risk_rate_is_strict_decimal_with_at_most_two_places(self):
        for rate in ["1e1", "0x10", "5%风险", "1.234", "NaN", "Infinity", "0", "100.01"]:
            with self.subTest(rate=rate):
                with self.assertRaises(g.ValidationError):
                    g.parse_fee("前期2万元加回款5%", "semi_risk", risk_rate_override=rate)
        info = g.parse_fee("前期2万元加回款12.34%", "semi_risk", risk_rate_override="12.34%")
        self.assertEqual(info["risk_rate_value"], "12.34")
        with self.assertRaises(g.ValidationError):
            g.parse_fee("前期2万元加回款1e1%", "semi_risk")

    def test_amount_and_risk_description_cannot_hide_conflicting_values(self):
        for description in ["-1000元", "1000元或2000元"]:
            with self.subTest(description=description), self.assertRaises(g.ValidationError):
                g.parse_fee(description, "fixed")
        with self.assertRaisesRegex(g.ValidationError, "矛盾"):
            g.parse_fee("前期3万元加回款5%", "semi_risk", "12000", "7.25")

    def test_fee_does_not_join_digits_round_or_accept_ambiguous_chinese(self):
        for value in ["1,2元", "4 5元", "100.001元", "一二元", "零百元", "一万二元", "9" * 45 + "元"]:
            with self.subTest(value=value), self.assertRaises(g.ValidationError):
                g.parse_money(value)
        self.assertEqual(g.parse_money("人民币 12，345.67 元"), Decimal("12345.67"))
        self.assertEqual(g.parse_money("一万零二元"), Decimal("10002.00"))
        self.assertEqual(g.parse_money("90071992547409.91元"), Decimal("90071992547409.91"))
        self.assertEqual(g.parse_fee("前期 12,345.67 元，按 执行回款 7.25％", "semi_risk")["risk_rate_value"], "7.25")
        with self.assertRaises(g.ValidationError):
            g.parse_fee("前期4 5元加回款5%", "semi_risk")


class ClassificationTests(unittest.TestCase):
    def test_common_fraud_offenses_are_criminal(self):
        self.assertEqual(g.detect_case_type("张某涉嫌集资诈骗罪，一审"), "criminal")
        self.assertEqual(g.detect_case_type("张某诈骗罪，一审"), "criminal")

    def test_public_and_social_bodies_are_organizations(self):
        names = ["深圳市人民政府", "深圳市市场监督管理局", "某某基金会", "某某居民委员会"]
        for name in names:
            with self.subTest(name=name):
                self.assertEqual(g.detect_party_type(name), "organization")

    def test_explicit_override_wins(self):
        self.assertEqual(g.choose_case_type("普通合同纠纷", "criminal"), "criminal")
        self.assertEqual(g.choose_party_type("张三", "organization"), "organization")


class PathSafetyTests(unittest.TestCase):
    def test_path_component_is_sanitized(self):
        value = g.sanitize_path_component("../A&B:公司/测试\\材料")
        self.assertNotIn("/", value)
        self.assertNotIn("\\", value)
        self.assertNotIn("..", value)
        self.assertNotIn(":", value)

    def test_collision_creates_numbered_sibling(self):
        with tempfile.TemporaryDirectory() as td:
            first = g.select_output_directory(td, "案件", overwrite=False)
            first.mkdir()
            second = g.select_output_directory(td, "案件", overwrite=False)
            self.assertEqual(second.name, "案件（2）")

    def test_overwrite_reuses_exact_target(self):
        with tempfile.TemporaryDirectory() as td:
            target = Path(td) / "案件"
            target.mkdir()
            self.assertEqual(g.select_output_directory(td, "案件", overwrite=True), target.resolve())


class TemplateSafetyTests(unittest.TestCase):
    def test_legal_counsel_template_is_a_real_docx_with_required_slots(self):
        template = g.TEMPLATE_DIR / "常年法律顾问" / "01常年法律顾问服务合同.docx"
        with zipfile.ZipFile(template) as archive:
            text = archive.read("word/document.xml").decode("utf-8")
        for placeholder in [
            "{{CLIENT_NAME}}",
            "{{LAWYER_TEAM}}",
            "{{COUNSEL_START_DATE}}",
            "{{COUNSEL_END_DATE}}",
            "{{COUNSEL_TERM}}",
            "{{COUNSEL_FEE_UPPER}}",
            "{{COUNSEL_FEE_SHORT}}",
        ]:
            self.assertIn(placeholder, text)

    def test_template_source_filenames_are_unified(self):
        expected = {
            "个人-半风险": [
                "01民事委托代理合同.docx",
                "02民事授权委托书.docx",
                "⭐当事人需提供的材料清单.docx",
                "04律师事务所函.docx",
                "06诉讼风险告知书.docx",
            ],
            "个人-固定": [
                "01民事委托代理合同.docx",
                "02民事授权委托书.docx",
                "⭐当事人需提供的材料清单.docx",
                "04律师事务所函.docx",
                "06诉讼风险告知书.docx",
            ],
            "公司-半风险": [
                "01民事委托代理合同.docx",
                "02民事授权委托书.docx",
                "03法定代表人身份证明.docx",
                "⭐贵公司需提供的材料清单.docx",
                "05律师事务所函.docx",
                "06诉讼风险告知书.docx",
            ],
            "公司-固定": [
                "01民事委托代理合同.docx",
                "02民事授权委托书.docx",
                "03法定代表人身份证明.docx",
                "⭐贵公司需提供的材料清单.docx",
                "05律师事务所函.docx",
                "06诉讼风险告知书.docx",
            ],
            "刑事": [
                "01刑事辩护委托合同.docx",
                "02刑事授权委托书.docx",
                "⭐贵方需提供的材料清单.docx",
                "04会见信.docx",
            ],
            "常年法律顾问": ["01常年法律顾问服务合同.docx"],
        }
        self.assertEqual(g.TEMPLATE_MANIFEST, expected)
        for profile, names in expected.items():
            actual = sorted(path.name for path in (g.TEMPLATE_DIR / profile).glob("*.docx"))
            self.assertEqual(actual, sorted(names), profile)

    def test_material_checklist_item_numbers_are_two_digit_and_sequential(self):
        for profile, names in g.TEMPLATE_MANIFEST.items():
            for name in names:
                if "材料清单" not in name:
                    continue
                path = g.TEMPLATE_DIR / profile / name
                doc = g.Document(path)
                serials = []
                for table in doc.tables:
                    for row in table.rows:
                        value = row.cells[0].text.strip()
                        if re.fullmatch(r"\d+", value):
                            serials.append(value)
                expected = [f"{index:02d}" for index in range(1, len(serials) + 1)]
                self.assertEqual(serials, expected, f"{profile}/{name}")

    def test_manifest_counts(self):
        self.assertEqual(len(g.TEMPLATE_MANIFEST["个人-固定"]), 5)
        self.assertEqual(len(g.TEMPLATE_MANIFEST["公司-固定"]), 6)
        self.assertEqual(len(g.TEMPLATE_MANIFEST["刑事"]), 4)
        self.assertEqual(len(g.TEMPLATE_MANIFEST["常年法律顾问"]), 1)
        for profile in ["个人-固定", "个人-半风险"]:
            self.assertIn("04律师事务所函.docx", g.TEMPLATE_MANIFEST[profile])
            self.assertNotIn("一审所函.docx", g.TEMPLATE_MANIFEST[profile])
        for profile in ["公司-固定", "公司-半风险"]:
            self.assertIn("05律师事务所函.docx", g.TEMPLATE_MANIFEST[profile])
            self.assertNotIn("一审所函.docx", g.TEMPLATE_MANIFEST[profile])
        for profile in ["个人-固定", "个人-半风险", "公司-固定", "公司-半风险"]:
            self.assertIn("06诉讼风险告知书.docx", g.TEMPLATE_MANIFEST[profile])
        for profile in ["刑事", "常年法律顾问"]:
            self.assertNotIn("06诉讼风险告知书.docx", g.TEMPLATE_MANIFEST[profile])

    def test_litigation_risk_notice_is_static_confirmed_text(self):
        profiles = ["个人-固定", "个人-半风险", "公司-固定", "公司-半风险"]
        hashes = set()
        for profile in profiles:
            path = g.TEMPLATE_DIR / profile / "06诉讼风险告知书.docx"
            text = g._document_text(g.Document(path))
            self.assertNotIn("{{", text, path)
            self.assertIn("诉讼风险告知书", text)
            self.assertIn("为了充分保护当事人的合法权益，使当事人悉知诉讼中存在的风险", text)
            self.assertIn("7、诉讼时效风险。当事人应在法律规定的诉讼时效内向法院提起诉讼，逾期则其权利不受法律保护。（以下无正文）", text)
            self.assertIn("委托人确认（签章）：", text)
            self.assertIn("签署时间：202   年      月     日", text)
            self.assertEqual(g._kind_for_template(profile, path.name), "litigation_risk_notice")
            hashes.add(hashlib.sha256(path.read_bytes()).hexdigest())
        self.assertEqual(len(hashes), 1, "四个民事分支应使用同一份固定风险告知书")
        self.assertEqual(g.REQUIRED_PLACEHOLDERS["litigation_risk_notice"], ())

    def test_missing_template_fails_without_deleting_others(self):
        with tempfile.TemporaryDirectory() as td:
            root = Path(td) / "templates"
            shutil.copytree(g.TEMPLATE_DIR, root)
            victim = root / "个人-固定" / g.TEMPLATE_MANIFEST["个人-固定"][0]
            victim.unlink()
            before = sorted(str(p.relative_to(root)) for p in root.rglob("*.docx"))
            with self.assertRaises(g.TemplateError):
                g.validate_template_profile("个人-固定", root)
            after = sorted(str(p.relative_to(root)) for p in root.rglob("*.docx"))
            self.assertEqual(after, before)

    def test_template_installer_requires_explicit_force(self):
        script = ROOT / "scripts" / "rebuild_templates.py"
        spec = importlib.util.spec_from_file_location("rebuild_templates", script)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        with tempfile.TemporaryDirectory() as td:
            destination = Path(td) / "installed"
            module.install_templates(g.TEMPLATE_DIR, destination)
            expected_count = sum(len(names) for names in g.TEMPLATE_MANIFEST.values())
            self.assertEqual(len(list(destination.rglob("*.docx"))), expected_count)
            with self.assertRaises(FileExistsError):
                module.install_templates(g.TEMPLATE_DIR, destination)

    def test_company_contract_templates_have_title(self):
        for profile in ["公司-固定", "公司-半风险"]:
            path = g.TEMPLATE_DIR / profile / "01民事委托代理合同.docx"
            text = "".join(paragraph.text for paragraph in g.Document(path).paragraphs)
            self.assertIn("委托代理合同", re.sub(r"\s+", "", text), profile)

    def test_civil_letter_templates_use_generation_date_placeholder(self):
        for profile, names in g.TEMPLATE_MANIFEST.items():
            for name in names:
                if "律师事务所函" not in name:
                    continue
                path = g.TEMPLATE_DIR / profile / name
                text = g._document_text(g.Document(path))
                self.assertIn("{{LETTER_DATE}}", text, path)

    def test_civil_contract_and_authorization_use_tabs_for_law_firm_fields(self):
        for profile in ["个人-固定", "个人-半风险", "公司-固定", "公司-半风险"]:
            contract = g.TEMPLATE_DIR / profile / "01民事委托代理合同.docx"
            authorization = g.TEMPLATE_DIR / profile / "02民事授权委托书.docx"
            signature = paragraph_xml_with_text(contract, "乙  方：广东")
            self.assertIn("<w:tab/>", signature, contract)
            self.assertNotIn('xml:space="preserve">             </w:t>', signature, contract)
            authorization_lines = [
                paragraph for paragraph in document_paragraph_xml(authorization)
                if "受委托人" in re.sub(r"<[^>]+>", "", paragraph)
                and "工作单位：" in re.sub(r"<[^>]+>", "", paragraph)
                and "广东连越（深圳）律师事务所" in re.sub(r"<[^>]+>", "", paragraph)
            ]
            self.assertEqual(len(authorization_lines), 2, authorization)
            for paragraph in authorization_lines:
                self.assertIn("<w:tab/>", paragraph, authorization)
                self.assertNotIn('xml:space="preserve">      工作单位：</w:t>', paragraph, authorization)


class GenerationIntegrationTests(unittest.TestCase):
    def test_personal_checklists_request_both_sides_of_client_identity_card(self):
        for profile in ("个人-固定", "个人-半风险", "刑事"):
            template = next(item for item in g.ensure_templates(profile) if "材料清单" in item.name)
            doc = g.Document(template)
            self.assertIn("委托人身份证正反面复印件", g._document_text(doc))

    def test_standalone_letters_use_a_single_underline_and_confirmed_authority(self):
        for fee_type in ("fixed", "semi_risk"):
            for party_type in ("individual", "organization"):
                with tempfile.TemporaryDirectory() as td:
                    inputs = civil_params(
                        output_base=td, party_type=party_type, fee_type=fee_type,
                        fee_info={}, court="仿真仲裁委员会：",
                    )
                    result = g.generate_documents(inputs, document_kinds=["law_firm_letter"])
                    self.assertTrue(result["success"], result["errors"])
                    doc = g.Document(next(iter(result["files"].values())))
                    heading = next(para for para in doc.paragraphs if "仿真仲裁委员会" in para.text)
                    self.assertEqual(heading.text, "仿真仲裁委员会：")
                    self.assertEqual([run.text for run in heading.runs if run.underline], ["仿真仲裁委员会"])
                    self.assertIn("贵委受理", g._document_text(doc))

    def test_template_year_is_variable_for_all_six_profiles(self):
        for profile in g.TEMPLATE_MANIFEST:
            for template in g.ensure_templates(profile):
                text = g._document_text(g.Document(template))
                self.assertNotIn("2026", text, template)
                if "清单" not in template.name and "身份证明" not in template.name and "诉讼风险告知书" not in template.name:
                    self.assertIn("{{YEAR}}", text, template)

    def test_selected_civil_authorization_keeps_the_signer_and_neutral_case_caption(self):
        with tempfile.TemporaryDirectory() as td:
            params = civil_params(output_base=td)
            result = g.generate_documents(params, document_kinds=["civil_authorization"])
            self.assertTrue(result["success"], result["errors"])
            self.assertEqual(len(result["files"]), 1)
            self.assertFalse(any("法院" in item for item in result["pending_items"]))
            text = g._document_text(g.Document(next(iter(result["files"].values()))))
            self.assertIn(params["plaintiff"], text)
            self.assertIn("签字：", text)
            self.assertIn("我方与", text)
            self.assertNotIn("我方诉", text)

    def test_dual_counsel_titles_are_in_the_civil_contract(self):
        with tempfile.TemporaryDirectory() as td:
            params = civil_params(
                output_base=td, lawyer_1_name="仿真顾一", lawyer_2_name="仿真顾二", lawyer_2_title="实习律师",
            )
            result = g.generate_documents(params, document_kinds=["civil_contract"])
            self.assertTrue(result["success"], result["errors"])
            text = g._document_text(g.Document(next(iter(result["files"].values()))))
            self.assertIn("仿真顾一律师、仿真顾二实习律师", text)

    def test_legal_counsel_generation_replaces_declared_slots(self):
        with tempfile.TemporaryDirectory() as td:
            result = g.generate_documents(legal_counsel_params(output_base=td))
            self.assertTrue(result["success"], result["errors"])
            self.assertEqual(set(result["files"]), {"01常年法律顾问服务合同.docx"})
            contract = Path(result["files"]["01常年法律顾问服务合同.docx"])
            text = g._document_text(g.Document(contract))
            for value in [
                "深圳示例科技有限公司",
                "王律师",
                "李律师",
                "2026年8月3日",
                "2027年8月2日",
                "壹年",
                "叁万元整",
                "30,000",
            ]:
                self.assertIn(value, text)
            self.assertNotIn("{{", text)

    def test_empty_required_fields_fail_without_writing(self):
        with tempfile.TemporaryDirectory() as td:
            params = civil_params(plaintiff="", output_base=td)
            result = g.generate_documents(params)
            self.assertFalse(result["success"])
            self.assertEqual(result["files"], {})

    def test_fake_criminal_facts_and_invalid_lawyer_titles_are_rejected(self):
        with tempfile.TemporaryDirectory() as td:
            for params in [
                criminal_params(defendant="张父", output_base=td),
                criminal_params(crime="案件", output_base=td),
                criminal_params(crime="案件罪", output_base=td),
                civil_params(lawyer_1_title="合伙人", output_base=td),
            ]:
                with self.subTest(params=params):
                    result = g.generate_documents(params)
                    self.assertFalse(result["success"])
                    self.assertEqual(result["files"], {})

    def test_expected_count_and_unique_case_directory(self):
        with tempfile.TemporaryDirectory() as td:
            params = civil_params(output_base=td)
            first = g.generate_documents(copy.deepcopy(params))
            second = g.generate_documents(copy.deepcopy(params))
            self.assertTrue(first["success"], first["errors"])
            self.assertTrue(second["success"], second["errors"])
            self.assertEqual(len(first["files"]), 5)
            self.assertNotEqual(first["output_dir"], second["output_dir"])
            self.assertIn("张三", Path(first["output_dir"]).name)
            self.assertIn("李四", Path(first["output_dir"]).name)

    def test_generated_filenames_use_starred_checklists_by_branch(self):
        with tempfile.TemporaryDirectory() as td:
            individual = g.generate_documents(civil_params(output_base=td))
            organization = g.generate_documents(civil_params(
                party_type="organization",
                plaintiff="深圳某科技有限公司",
                legal_rep="王某",
                legal_rep_position="执行董事",
                output_base=td,
            ))
            criminal = g.generate_documents(criminal_params(output_base=td))

            self.assertTrue(individual["success"], individual["errors"])
            self.assertEqual(list(individual["files"]), [
                "01民事委托代理合同.docx",
                "02民事授权委托书.docx",
                "⭐当事人需提供的材料清单.docx",
                "04律师事务所函.docx",
                "06诉讼风险告知书.docx",
            ])
            self.assertEqual(individual["manifest"]["01民事委托代理合同.docx"]["kind"], "civil_contract")
            self.assertEqual(individual["manifest"]["02民事授权委托书.docx"]["kind"], "civil_authorization")
            self.assertEqual(individual["manifest"]["06诉讼风险告知书.docx"]["kind"], "litigation_risk_notice")

            self.assertTrue(organization["success"], organization["errors"])
            self.assertEqual(list(organization["files"]), [
                "01民事委托代理合同.docx",
                "02民事授权委托书.docx",
                "03法定代表人身份证明.docx",
                "⭐贵公司需提供的材料清单.docx",
                "05律师事务所函.docx",
                "06诉讼风险告知书.docx",
            ])
            self.assertEqual(organization["manifest"]["01民事委托代理合同.docx"]["kind"], "civil_contract_org")
            self.assertEqual(organization["manifest"]["02民事授权委托书.docx"]["kind"], "civil_authorization_org")
            self.assertEqual(organization["manifest"]["06诉讼风险告知书.docx"]["kind"], "litigation_risk_notice")

            self.assertTrue(criminal["success"], criminal["errors"])
            self.assertEqual(list(criminal["files"]), [
                "01刑事辩护委托合同.docx",
                "02刑事授权委托书.docx",
                "⭐贵方需提供的材料清单.docx",
                "04会见信.docx",
            ])
            self.assertEqual(criminal["manifest"]["01刑事辩护委托合同.docx"]["kind"], "criminal_contract")
            self.assertEqual(criminal["manifest"]["02刑事授权委托书.docx"]["kind"], "criminal_authorization")

    def test_special_xml_characters_generate_readable_docs(self):
        with tempfile.TemporaryDirectory() as td:
            params = civil_params(
                plaintiff="深圳A&B科技有限公司",
                defendant="广州甲<乙公司",
                party_type="organization",
                legal_rep="王某",
                legal_rep_position="执行董事",
                output_base=td,
            )
            result = g.generate_documents(params)
            self.assertTrue(result["success"], result["errors"])
            self.assertEqual(len(result["files"]), 6)
            for path in result["files"].values():
                self.assertTrue(zipfile.is_zipfile(path), path)
                g.Document(path)

    def test_explicit_overwrite_replaces_generated_files_only(self):
        with tempfile.TemporaryDirectory() as td:
            params = civil_params(output_base=td)
            first = g.generate_documents(copy.deepcopy(params))
            output = Path(first["output_dir"])
            legacy = output / "一审所函.docx"
            unrelated = output / "用户备注.txt"
            legacy.write_text("legacy", encoding="utf-8")
            unrelated.write_text("keep", encoding="utf-8")
            second = g.generate_documents(copy.deepcopy(params), overwrite=True)
            self.assertEqual(second["output_dir"], first["output_dir"])
            self.assertFalse(legacy.exists())
            self.assertTrue(unrelated.exists())

    def test_empty_template_profile_is_failure(self):
        with tempfile.TemporaryDirectory() as td:
            old = g.TEMPLATE_DIR
            try:
                g.TEMPLATE_DIR = Path(td)
                params = civil_params(output_base=td)
                result = g.generate_documents(params)
            finally:
                g.TEMPLATE_DIR = old
            self.assertFalse(result["success"])
            self.assertEqual(result["files"], {})

    def test_case_folder_contains_only_legal_documents(self):
        with tempfile.TemporaryDirectory() as td:
            params = civil_params(
                party_type="organization",
                plaintiff="深圳某科技有限公司",
                defendant="广州某公司",
                cause="买卖合同纠纷",
                court="______人民法院",
                legal_rep="______",
                legal_rep_position="______",
                output_base=td,
            )
            result = g.generate_documents(params, create_case=True)
            self.assertTrue(result["success"], result["errors"])
            self.assertEqual(len(result["files"]), 6)
            self.assertIsNone(result["delivery_checklist"])
            copied_names = {path.name for path in (Path(result["case_dir"]) / "01委托手续").iterdir()}
            self.assertEqual(copied_names, set(result["files"]))

    def test_result_includes_version_and_manifest(self):
        with tempfile.TemporaryDirectory() as td:
            params = civil_params(output_base=td)
            result = g.generate_documents(params)
            self.assertTrue(result["success"], result["errors"])
            self.assertEqual(result["version"], "1")
            self.assertIsInstance(result["manifest"], dict)
            self.assertGreater(len(result["manifest"]), 0)
            for name, entry in result["manifest"].items():
                self.assertIn("kind", entry, name)
                self.assertIn("role", entry, name)
                self.assertIn("path", entry, name)
                self.assertIn(entry["kind"], set(g.FILE_KINDS.values()) | {"other"})
            self.assertIsNone(result["delivery_checklist"])
            self.assertNotIn("00委托材料交付清单.docx", result["manifest"])

    def test_criminal_self_retention_requires_explicit_relationship(self):
        with tempfile.TemporaryDirectory() as td:
            result = g.generate_documents(criminal_params(
                output_base=td, plaintiff="张某", client="张某", defendant="张某",
            ))
            self.assertFalse(result["success"])
            self.assertTrue(any("本人" in error for error in result["errors"]), result["errors"])
        with tempfile.TemporaryDirectory() as td:
            result = g.generate_documents(criminal_params(
                output_base=td, plaintiff="张某", client="张某", defendant="张某",
                client_relationship="本人",
            ))
            self.assertTrue(result["success"], result["errors"])
            contract = g._document_text(g.Document(result["files"]["01刑事辩护委托合同.docx"]))
            self.assertIn("张某", contract)

    def test_single_lawyer_outputs_have_no_dangling_lawyer_2_slots(self):
        single = {"lawyer_1_name": "王五", "lawyer_1_phone": "13800000001",
                  "lawyer_1_title": "律师", "lawyer_2_name": "", "lawyer_2_phone": ""}
        with tempfile.TemporaryDirectory() as td:
            result = g.generate_documents(civil_params(output_base=td, **single))
            self.assertTrue(result["success"], result["errors"])
            letter = g._document_text(g.Document(result["files"]["04律师事务所函.docx"]))
            self.assertIn("王五律师", letter)
            self.assertNotIn("、律师", letter, letter)
            self.assertEqual(letter.count("，电话"), 1, letter)
            poa = g._document_text(g.Document(result["files"]["02民事授权委托书.docx"]))
            self.assertEqual(poa.count("受委托人：姓"), 1, poa)
        with tempfile.TemporaryDirectory() as td:
            result = g.generate_documents(criminal_params(output_base=td, **single))
            self.assertTrue(result["success"], result["errors"])
            meeting = g._document_text(g.Document(result["files"]["04会见信.docx"]))
            self.assertIn("王五律师", meeting)
            self.assertNotIn("、律师", meeting, meeting)
            self.assertEqual(meeting.count("，电话"), 1, meeting)
            poa = g._document_text(g.Document(result["files"]["02刑事授权委托书.docx"]))
            self.assertEqual(poa.count("联系方式（电话）"), 1, poa)
            self.assertIn("王五律师联系方式（电话）： 13800000001", poa.replace("  ", " ").replace(" ", " "), poa)

    def test_pending_items_do_not_require_optional_second_lawyer(self):
        with tempfile.TemporaryDirectory() as td:
            params = civil_params(
                party_type="organization",
                plaintiff="深圳某科技有限公司",
                defendant="广州某公司",
                cause="买卖合同纠纷",
                court="______人民法院",
                legal_rep="______",
                legal_rep_position="______",
                lawyer_1_name="",
                lawyer_1_phone="",
                lawyer_2_name="",
                lawyer_2_phone="",
                output_base=td,
            )
            result = g.generate_documents(params)
            self.assertTrue(result["success"], result["errors"])
            joined = "\n".join(result["pending_items"])
            self.assertIn("律师1姓名", joined)
            self.assertIn("律师1电话", joined)
            self.assertNotIn("律师2", joined, "未选择第二名律师时不应产生律师2待办")
            self.assertIn("补充办案机关", joined)
            self.assertIn("法定代表人", joined)

            single = g.generate_documents(civil_params(
                lawyer_1_name="王律师", lawyer_1_phone="13800000001", output_base=td,
            ))
            self.assertTrue(single["success"], single["errors"])
            self.assertNotIn("律师", "\n".join(single["pending_items"]))

    def test_criminal_authorization_fills_client_identity_phone_and_relationship(self):
        with tempfile.TemporaryDirectory() as td:
            params = criminal_params(output_base=td)
            result = g.generate_documents(params)
            self.assertTrue(result["success"], result["errors"])
            authorization = Path(result["files"]["02刑事授权委托书.docx"])
            text = g._document_text(g.Document(authorization))
            self.assertIn("440300199001011234", text)
            self.assertIn("13800138000", text)
            self.assertIn("父子", text)

    def test_criminal_authorization_does_not_duplicate_relationship_suffix(self):
        with tempfile.TemporaryDirectory() as td:
            params = criminal_params(client_relationship="父子关系", output_base=td)
            result = g.generate_documents(params)
            self.assertTrue(result["success"], result["errors"])
            authorization = Path(result["files"]["02刑事授权委托书.docx"])
            text = g._document_text(g.Document(authorization))
            self.assertIn("是父子关系", text)
            self.assertNotIn("父子关系关系", text)

    def test_attorney_fields_fill_templates_and_remove_legacy_personal_data(self):
        with tempfile.TemporaryDirectory() as td:
            params = civil_params(
                lawyer_1_name="王律师",
                lawyer_1_phone="13800000001",
                lawyer_2_name="李律师",
                lawyer_2_phone="13800000002",
                output_base=td,
            )
            result = g.generate_documents(params)
            self.assertTrue(result["success"], result["errors"])
            all_text = "\n".join(
                g._document_text(g.Document(path)) for path in result["files"].values()
            )
            self.assertIn("王律师", all_text)
            self.assertIn("13800000001", all_text)
            self.assertIn("李律师", all_text)
            self.assertIn("13800000002", all_text)
            for legacy_value in g.LEGACY_ATTORNEY_VALUES:
                self.assertNotIn(legacy_value, all_text)

    def test_every_template_branch_removes_legacy_attorney_data(self):
        with tempfile.TemporaryDirectory() as td:
            cases = [
                civil_params(fee_type="fixed"),
                civil_params(fee_type="semi_risk", fee_info=g.parse_fee("前期3万元加回款5%", "semi_risk")),
                civil_params(party_type="organization", plaintiff="深圳某科技有限公司", legal_rep="王某", legal_rep_position="执行董事"),
                civil_params(
                    party_type="organization", plaintiff="深圳某科技有限公司", legal_rep="王某",
                    legal_rep_position="执行董事", fee_type="semi_risk",
                    fee_info=g.parse_fee("前期3万元加回款5%", "semi_risk"),
                ),
                criminal_params(),
            ]
            for params in cases:
                params.update({
                    "lawyer_1_name": "王律师", "lawyer_1_phone": "13800000001",
                    "lawyer_2_name": "李律师", "lawyer_2_phone": "13800000002", "output_base": td,
                })
                result = g.generate_documents(params)
                self.assertTrue(result["success"], result["errors"])
                raw_parts = []
                for path in result["files"].values():
                    with zipfile.ZipFile(path) as archive:
                        raw_parts.extend(archive.read(name) for name in archive.namelist())
                raw = b"".join(raw_parts)
                for legacy_value in g.LEGACY_ATTORNEY_VALUES:
                    self.assertNotIn(legacy_value.encode(), raw)

    def test_law_firm_letters_use_the_current_office_address(self):
        expected = "广东省深圳市福田区莲花街道福中三路1006号诺德中心三楼连越律所"
        for profile, names in g.TEMPLATE_MANIFEST.items():
            for name in names:
                path = g.TEMPLATE_DIR / profile / name
                text = g._document_text(g.Document(path))
                self.assertNotIn("航天大厦", text, path)
                if "律师事务所函" in name:
                    self.assertIn(expected, text, path)

    def test_generated_law_firm_letter_uses_today_date(self):
        with tempfile.TemporaryDirectory() as td:
            result = g.generate_documents(civil_params(output_base=td))
            self.assertTrue(result["success"], result["errors"])
            expected = f"{date.today().year}年{date.today().month}月{date.today().day}日"
            letter = Path(result["files"]["04律师事务所函.docx"])
            text = g._document_text(g.Document(letter))
            self.assertIn(expected, text)
            self.assertNotIn("{{LETTER_DATE}}", text)

    def test_template_formatting_is_unchanged_outside_text_replacements(self):
        with tempfile.TemporaryDirectory() as td:
            result = g.generate_documents(civil_params(
                lawyer_1_name="王律师", lawyer_1_phone="13800000001", output_base=td,
            ))
            self.assertTrue(result["success"], result["errors"])
            profile = g._profile_for("civil", "individual", "fixed")
            for name, output_path in result["files"].items():
                template_path = g.TEMPLATE_DIR / profile / name
                self.assertEqual(
                    g.docx_nontext_fingerprint(template_path),
                    g.docx_nontext_fingerprint(output_path),
                    name,
                )

    def test_parse_markdown_intake_extracts_civil_fields(self):
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "intake.md"
            path.write_text(
                "\n".join([
                    "案件类型：民商事诉讼",
                    "是否创建案件目录：是",
                    "委托方：深圳某科技有限公司",
                    "委托方主体类型：民事组织",
                    "对方或当事人：广州某公司",
                    "案由或罪名：买卖合同纠纷",
                    "律师费：前期3万元加回款5%",
                    "收费方式：半风险收费",
                    "代理阶段：一审、二审",
                    "管辖法院：深圳市福田区人民法院",
                    "法定代表人：王某",
                    "法定代表人职务：执行董事",
                    "律师1姓名：张律师",
                    "律师1电话：13800000001",
                    "律师2姓名：李律师",
                    "律师2电话：13800000002",
                ]),
                encoding="utf-8",
            )
            intake = g.parse_intake_file(path)
            self.assertEqual(intake["case_type"], "civil")
            self.assertTrue(intake["case_folder"])
            self.assertEqual(intake["party_type"], "organization")
            self.assertEqual(intake["fee_type"], "semi_risk")
            self.assertEqual(intake["plaintiff"], "深圳某科技有限公司")
            self.assertEqual(intake["defendant"], "广州某公司")
            self.assertEqual(intake["cause"], "买卖合同纠纷")
            self.assertEqual(intake["risk_rate"], "5%")
            self.assertEqual(intake["lawyer_1_name"], "张律师")
            self.assertEqual(intake["lawyer_2_phone"], "13800000002")

    def test_parse_docx_intake_extracts_criminal_fields(self):
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "intake.docx"
            doc = g.Document()
            table = doc.add_table(rows=1, cols=2)
            table.rows[0].cells[0].text = "项目"
            table.rows[0].cells[1].text = "填写内容"
            for key, value in [
                ("案件类型", "刑事辩护"),
                ("是否创建案件目录", "否"),
                ("委托方", "张父"),
                ("对方或当事人", "张某"),
                ("案由或罪名", "集资诈骗"),
                ("律师费", "5万元"),
                ("收费方式", "固定收费"),
                ("代理阶段", "侦查、审查起诉、一审"),
                ("监管场所", "深圳市第一看守所"),
                ("委托人身份证号码", "440300199001011234"),
                ("委托人联系电话", "13800138000"),
                ("委托人与在押人员关系", "父子"),
                ("律师1姓名", "张律师"),
                ("律师1电话", "13800000001"),
                ("律师2姓名", "李律师"),
                ("律师2电话", "13800000002"),
            ]:
                cells = table.add_row().cells
                cells[0].text = key
                cells[1].text = value
            doc.save(path)
            intake = g.parse_intake_file(path)
            self.assertEqual(intake["case_type"], "criminal")
            self.assertFalse(intake["case_folder"])
            self.assertEqual(intake["client"], "张父")
            self.assertEqual(intake["defendant"], "张某")
            self.assertEqual(intake["crime"], "集资诈骗")
            self.assertEqual(intake["detention"], "深圳市第一看守所")
            self.assertEqual(intake["client_id_no"], "440300199001011234")
            self.assertEqual(intake["client_phone"], "13800138000")
            self.assertEqual(intake["client_relationship"], "父子")
            self.assertEqual(intake["lawyer_1_name"], "张律师")
            self.assertEqual(intake["lawyer_2_phone"], "13800000002")

    def test_parse_checkbox_intake_uses_only_checked_options(self):
        with tempfile.TemporaryDirectory() as td:
            path = Path(td) / "intake.md"
            path.write_text(
                "\n".join([
                    "| 项目 | 填写内容 |",
                    "|---|---|",
                    "| 案件类型 | ☑ 民商事诉讼　□ 刑事辩护 |",
                    "| 是否创建案件目录 | ☑ 是　□ 否 |",
                    "| 委托方 | 张三 |",
                    "| 委托方主体类型 | ☑ 个人　□ 民事组织 |",
                    "| 对方或当事人 | 李四 |",
                    "| 案由或罪名 | 民间借贷纠纷 |",
                    "| 律师费 | 5万元 |",
                    "| 收费方式 | ☑ 固定收费　□ 半风险收费 |",
                    "| 代理阶段 | ☑ 一审　☑ 二审　□ 执行 |",
                ]),
                encoding="utf-8",
            )
            intake = g.parse_intake_file(path)
            self.assertEqual(intake["case_type"], "civil")
            self.assertTrue(intake["case_folder"])
            self.assertEqual(intake["party_type"], "individual")
            self.assertEqual(intake["fee_type"], "fixed")
            self.assertEqual(intake["stage"], "一审、二审")


class CliTests(unittest.TestCase):
    def test_parallel_cli_keeps_each_requested_word_and_case_folder_separate(self):
        with tempfile.TemporaryDirectory() as td:
            def run(amount):
                cli = [
                    sys.executable, str(ROOT / "generate.py"),
                    "--quiet", "--case-folder", "--case-type", "civil", "--party-type", "individual",
                    "--document-kind", "civil_contract", "仿真委托方", "仿真相对方", "服务合同纠纷",
                    f"{amount}元", "一审",
                ]
                result = subprocess.run(cli, cwd=td, capture_output=True, text=True, timeout=30)
                self.assertEqual(result.returncode, 0, result.stderr)
                return json.loads(result.stdout.split("---RESULT_JSON---")[-1])

            amounts = list(range(23000, 23012))
            with ThreadPoolExecutor(max_workers=len(amounts)) as executor:
                results = list(executor.map(run, amounts))
            for key in ("output_dir", "case_dir"):
                self.assertEqual(len({result[key] for result in results}), len(amounts))
            for amount, result in zip(amounts, results):
                self.assertEqual(len(result["files"]), 1)
                name, file = next(iter(result["files"].items()))
                self.assertIn(f"{amount:,}", g._document_text(g.Document(file)))
                self.assertEqual(Path(file).read_bytes(), (Path(result["case_dir"]) / "01委托手续" / name).read_bytes())

    def test_cli_requires_confirmed_client_and_stage_for_a_single_word(self):
        with tempfile.TemporaryDirectory() as td:
            for client, stage in (("______", "一审"), ("仿真甲", "待核实")):
                cli = [
                    sys.executable, str(ROOT / "generate.py"),
                    "--quiet", "--case-type", "civil", "--document-kind", "civil_contract",
                    client, "仿真乙", "服务合同纠纷", "12000元", stage,
                ]
                process = subprocess.run(cli, cwd=td, capture_output=True, text=True, timeout=10)
                self.assertNotEqual(process.returncode, 0)
                result = json.loads(process.stdout.split("---RESULT_JSON---")[-1])
                self.assertEqual(result.get("error_kind"), "input")
                self.assertEqual(result["files"], {})
            self.assertEqual(list(Path(td).iterdir()), [])

    def test_criminal_out_of_order_or_duplicate_stages_do_not_create_documents(self):
        with tempfile.TemporaryDirectory() as td:
            for stage in ("二审、一审", "一审、一审阶段", "再审、申请再审"):
                result = g.generate_documents(criminal_params(output_base=td, stage=stage), document_kinds=["criminal_authorization"])
                self.assertEqual(result.get("error_kind"), "input", result)
                self.assertRegex(result["errors"][0], "先后顺序")
            self.assertEqual(list(Path(td).iterdir()), [])

    def test_legal_counsel_cli_generates_contract(self):
        with tempfile.TemporaryDirectory() as td:
            result_file = Path(td) / "result.json"
            cmd = [
                sys.executable,
                str(ROOT / "generate.py"),
                "--case-type", "legal_counsel",
                "--counsel-start-date", "2026-08-03",
                "--counsel-end-date", "2027-08-02",
                "--counsel-term", "壹年",
                "--lawyer-1-name", "王律师",
                "--lawyer-2-name", "李律师",
                "--quiet",
                "--result-file", str(result_file),
                "深圳示例科技有限公司", "30000元",
            ]
            result = subprocess.run(cmd, cwd=td, text=True, capture_output=True)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            payload = json.loads(result_file.read_text(encoding="utf-8"))
            self.assertEqual(set(payload["files"]), {"01常年法律顾问服务合同.docx"})
            self.assertEqual(payload["manifest"]["01常年法律顾问服务合同.docx"]["kind"], "legal_counsel_contract")

    def test_invalid_input_returns_nonzero(self):
        cmd = [
            sys.executable,
            str(ROOT / "generate.py"),
            "--case-type", "civil",
            "", "", "", "5万元", "一审",
        ]
        result = subprocess.run(cmd, cwd=tempfile.gettempdir(), text=True, capture_output=True)
        self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_explicit_criminal_type_returns_zero(self):
        with tempfile.TemporaryDirectory() as td:
            target = Path(td) / "result.json"
            cmd = [
                sys.executable,
                str(ROOT / "generate.py"),
                "--case-type", "criminal",
                "--client-id-no", "440300199001011234",
                "--client-phone", "13800138000",
                "--client-relationship", "父子",
                "--result-file", str(target),
                "张父", "张某", "集资诈骗", "5万元", "一审",
            ]
            result = subprocess.run(cmd, cwd=td, text=True, capture_output=True)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertIn('"success": true', result.stdout)
            payload = json.loads(target.read_text(encoding="utf-8"))
            authorization_text = g._document_text(g.Document(payload["files"]["02刑事授权委托书.docx"]))
            self.assertIn("440300199001011234", authorization_text)
            self.assertIn("13800138000", authorization_text)
            self.assertIn("父子", authorization_text)

    def test_criminal_semi_risk_fee_type_is_rejected(self):
        with tempfile.TemporaryDirectory() as td:
            cmd = [
                sys.executable,
                str(ROOT / "generate.py"),
                "--case-type", "criminal",
                "--fee-type", "semi-risk",
                "张父", "张某", "集资诈骗", "前期5万元加回款10%", "一审",
            ]
            result = subprocess.run(cmd, cwd=td, text=True, capture_output=True)
            self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertIn("刑事案件不能风险收费", result.stdout + result.stderr)

    def test_criminal_fee_description_with_risk_rate_is_rejected(self):
        with tempfile.TemporaryDirectory() as td:
            cmd = [
                sys.executable,
                str(ROOT / "generate.py"),
                "--case-type", "criminal",
                "张父", "张某", "集资诈骗", "前期5万元+10%风险", "一审",
            ]
            result = subprocess.run(cmd, cwd=td, text=True, capture_output=True)
            self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
            self.assertIn("刑事案件不能风险收费", result.stdout + result.stderr)

    def test_cli_quiet_flag_silences_human_output_but_prints_json(self):
        with tempfile.TemporaryDirectory() as td:
            cmd = [
                sys.executable,
                str(ROOT / "generate.py"),
                "--quiet",
                "王某", "李某", "民间借贷纠纷", "5万元", "一审",
            ]
            result = subprocess.run(cmd, cwd=td, text=True, capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertNotIn("诉讼委托材料生成器", result.stdout)
            self.assertNotIn("输出目录：", result.stdout)
            self.assertIn("---RESULT_JSON---", result.stdout)
            self.assertIn('"success": true', result.stdout)
            self.assertIn('"version": "1"', result.stdout)

    def test_cli_result_file_writes_json(self):
        with tempfile.TemporaryDirectory() as td:
            target = Path(td) / "result.json"
            cmd = [
                sys.executable,
                str(ROOT / "generate.py"),
                "--quiet",
                "--result-file", str(target),
                "王某", "李某", "民间借贷纠纷", "5万元", "一审",
            ]
            result = subprocess.run(cmd, cwd=td, text=True, capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertTrue(target.is_file(), target)
            payload = json.loads(target.read_text(encoding="utf-8"))
            self.assertEqual(payload["version"], "1")
            self.assertTrue(payload["success"])
            self.assertIn("manifest", payload)
            self.assertIsInstance(payload["manifest"], dict)
            self.assertIn("delivery_checklist", payload)

    def test_cli_intake_file_generates_documents(self):
        with tempfile.TemporaryDirectory() as td:
            intake = Path(td) / "intake.md"
            result_file = Path(td) / "result.json"
            intake.write_text(
                "\n".join([
                    "案件类型：民商事诉讼",
                    "是否创建案件目录：是",
                    "委托方：深圳某科技有限公司",
                    "委托方主体类型：民事组织",
                    "对方或当事人：广州某公司",
                    "案由或罪名：买卖合同纠纷",
                    "律师费：前期3万元加回款5%",
                    "收费方式：半风险收费",
                    "代理阶段：一审、二审",
                    "管辖法院：深圳市福田区人民法院",
                    "法定代表人：王某",
                    "法定代表人职务：执行董事",
                    "律师1姓名：张律师",
                    "律师1电话：13800000001",
                    "律师2姓名：李律师",
                    "律师2电话：13800000002",
                ]),
                encoding="utf-8",
            )
            cmd = [
                sys.executable,
                str(ROOT / "generate.py"),
                "--quiet",
                "--intake", str(intake),
                "--result-file", str(result_file),
            ]
            result = subprocess.run(cmd, cwd=td, text=True, capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr)
            payload = json.loads(result_file.read_text(encoding="utf-8"))
            self.assertTrue(payload["success"], payload["errors"])
            self.assertEqual(len(payload["files"]), 6)
            self.assertIsNotNone(payload["case_dir"])
            self.assertIsNone(payload["delivery_checklist"])
            self.assertNotIn("00委托材料交付清单.docx", payload["manifest"])
            all_text = "\n".join(g._document_text(g.Document(path)) for path in payload["files"].values())
            self.assertIn("张律师", all_text)
            self.assertIn("13800000002", all_text)


if __name__ == "__main__":
    unittest.main()
