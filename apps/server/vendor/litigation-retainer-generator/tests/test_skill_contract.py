from pathlib import Path
import re
import unittest

from docx import Document


ROOT = Path(__file__).resolve().parents[1]
SKILL_MD = ROOT / "SKILL.md"
OPENAI_YAML = ROOT / "agents" / "openai.yaml"
INTAKE_MD = ROOT / "assets" / "intake" / "诉讼委托案件信息采集模板.md"
INTAKE_DOCX = ROOT / "assets" / "intake" / "诉讼委托案件信息采集模板.docx"


def _docx_text(path: Path) -> str:
    doc = Document(path)
    parts = [paragraph.text for paragraph in doc.paragraphs]
    for table in doc.tables:
        for row in table.rows:
            for cell in row.cells:
                parts.append(cell.text)
    return "\n".join(parts)


class SkillContractTests(unittest.TestCase):
    def test_skill_document_describes_closed_loop_workflow(self):
        text = SKILL_MD.read_text(encoding="utf-8")
        required_sections = [
            "## 核心价值",
            "## 闭环工作流",
            "## 输入契约",
            "## 条件分支",
            "## 执行方式",
            "## 验收门槛",
            "## 交付格式",
            "## 失败处理",
        ]
        for section in required_sections:
            with self.subTest(section=section):
                self.assertIn(section, text)

    def test_skill_document_keeps_reusable_branch_keywords(self):
        text = SKILL_MD.read_text(encoding="utf-8")
        expected_terms = [
            "民事个人",
            "民事组织",
            "刑事辩护",
            "固定收费",
            "半风险收费",
            "案件目录",
            "不得交付",
            "刑事案件不能风险收费",
        ]
        for term in expected_terms:
            with self.subTest(term=term):
                self.assertIn(term, text)

    def test_skill_documents_legal_counsel_inputs(self):
        text = SKILL_MD.read_text(encoding="utf-8")
        for term in [
            "legal_counsel",
            "常年法律顾问",
            "顾问服务开始日",
            "顾问服务结束日",
            "顾问期限文字",
            "年度顾问费",
            "01常年法律顾问服务合同.docx",
            "--counsel-start-date",
            "--counsel-end-date",
            "--counsel-term",
            "legal_counsel_contract",
        ]:
            with self.subTest(term=term):
                self.assertIn(term, text)

    def test_frontmatter_description_is_trigger_focused(self):
        text = SKILL_MD.read_text(encoding="utf-8")
        match = re.match(r"^---\n(.*?)\n---", text, re.S)
        self.assertIsNotNone(match)
        description_line = next(
            line for line in match.group(1).splitlines()
            if line.startswith("description:")
        )
        self.assertIn("Use when", description_line)
        self.assertIn("Chinese civil litigation", description_line)
        self.assertIn("criminal defense", description_line)

    def test_openai_metadata_matches_competition_use_case(self):
        text = OPENAI_YAML.read_text(encoding="utf-8")
        self.assertIn("$litigation-retainer-generator", text)
        self.assertIn("签约", text)
        self.assertIn("闭环", text)

    def test_intake_templates_cover_generation_inputs(self):
        self.assertTrue(INTAKE_MD.is_file(), INTAKE_MD)
        self.assertTrue(INTAKE_DOCX.is_file(), INTAKE_DOCX)
        text = INTAKE_MD.read_text(encoding="utf-8")
        expected_terms = [
            "案件类型",
            "民商事诉讼",
            "刑事辩护",
            "委托方",
            "对方或当事人",
            "案由或罪名",
            "固定收费",
            "半风险收费",
            "刑事案件不能风险收费",
            "律师1姓名",
            "律师1电话",
            "律师2姓名",
            "律师2电话",
            "委托人身份证号码",
            "委托人联系电话",
            "委托人与在押人员关系",
            "签署前待补充事项",
            "可直接复制给 skill 的信息块",
        ]
        for term in expected_terms:
            with self.subTest(term=term):
                self.assertIn(term, text)
        docx_text = _docx_text(INTAKE_DOCX)
        self.assertIn("律师1姓名", docx_text)
        self.assertIn("律师2电话", docx_text)
        self.assertIn("委托人身份证号码", docx_text)
        self.assertIn("委托人联系电话", docx_text)
        self.assertIn("委托人与在押人员关系", docx_text)

    def test_skill_documents_json_version_one_contract(self):
        text = SKILL_MD.read_text(encoding="utf-8")
        # 输出契约章节必须存在并锁住版本号
        self.assertIn("## 输出契约（机器可读）", text)
        self.assertIn('"1"', text)
        for key in [
            "success",
            "version",
            "output_dir",
            "files",
            "manifest",
            "case_dir",
            "pending_items",
            "errors",
        ]:
            with self.subTest(key=key):
                self.assertIn(key, text)
        # 关键 kind 必须出现在 manifest 一览表中
        for kind in [
            "civil_contract",
            "civil_authorization",
            "legal_rep_certificate",
            "law_firm_letter",
            "criminal_contract",
            "criminal_authorization",
            "meeting_letter",
        ]:
            with self.subTest(kind=kind):
                self.assertIn(kind, text)
        # 关键 CLI 开关必须在执行方式段可被检索
        for flag in [
            "--intake",
            "--lawyer",
            "--lawyer-1-name",
            "--lawyer-1-phone",
            "--lawyer-2-name",
            "--lawyer-2-phone",
            "--client-id-no",
            "--client-phone",
            "--client-relationship",
            "--result-file",
            "--quiet",
        ]:
            with self.subTest(flag=flag):
                self.assertIn(flag, text)

    def test_skill_documents_numbered_output_filenames(self):
        text = SKILL_MD.read_text(encoding="utf-8")
        for filename in [
            "01民事委托代理合同.docx",
            "02民事授权委托书.docx",
            "⭐当事人需提供的材料清单.docx",
            "04律师事务所函.docx",
            "03法定代表人身份证明.docx",
            "⭐贵公司需提供的材料清单.docx",
            "05律师事务所函.docx",
            "01刑事辩护委托合同.docx",
            "02刑事授权委托书.docx",
            "⭐贵方需提供的材料清单.docx",
            "04会见信.docx",
        ]:
            with self.subTest(filename=filename):
                self.assertIn(filename, text)


if __name__ == "__main__":
    unittest.main()
