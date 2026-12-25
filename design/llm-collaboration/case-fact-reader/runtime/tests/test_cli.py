from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

SKILL_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SKILL_ROOT))

from core.store import file_transaction, read_json, write_json


class CliTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(prefix="lcfc-cli-含空格 ")
        self.env = os.environ.copy()
        self.env["PYTHONUTF8"] = "1"

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def run_cli(self, script: str, *args: str, expected: int = 0) -> dict:
        result = subprocess.run([sys.executable, str(SKILL_ROOT / "scripts" / script), *args],
                                capture_output=True, text=True, encoding="utf-8", env=self.env, timeout=60)
        self.assertEqual(result.returncode, expected, result.stdout + result.stderr)
        self.assertNotIn("Traceback", result.stdout + result.stderr)
        return json.loads(result.stdout)

    def test_official_end_to_end_workflow(self) -> None:
        created = self.run_cli("case_manager.py", "create-case", "--library",
                               str(Path(self.tmp.name) / "案件 库"), "--name", "正式入口测试")
        case = Path(created["data"]["case_root"])
        batch_result = self.run_cli("case_manager.py", "create-batch", "--case-root", str(case))
        batch = Path(batch_result["data"]["batch_root"])
        text = "2025年1月1日，甲方周某与乙方李某签订租赁合同。"
        (batch / "input" / "原件" / "合同.txt").write_text(text, encoding="utf-8")
        prepared = self.run_cli("stage_runner.py", "prepare", "--case-root", str(case),
                                "--batch", batch.name)
        revision_id = prepared["data"]["revision"]
        revision = batch / "work" / "revisions" / revision_id
        tasks = self.run_cli("stage_runner.py", "semantic-tasks", "--revision", str(revision))
        self.assertTrue(Path(tasks["data"]["tasks"]).is_file())
        draft = [{
            "task_id": "ST-B000001",
            "excerpts": [{"ref": "q1", "locator": "第1行", "literal_text": text,
                          "verification_status": "text_read"}],
            "persons": [{"ref": "p1", "display_name": "周某", "person_type": "natural",
                         "identity_status": "active",
                         "name_variants": [{"value": "甲方周某", "source_excerpt_refs": ["q1"]}],
                         "roles": [{"value": "甲方", "source_excerpt_refs": ["q1"]}]}],
            "facts": [{"ref": "f1", "statement": "材料载明，周某与李某于2025年1月1日签订租赁合同。",
                       "person_refs": ["p1"], "source_excerpt_refs": ["q1"],
                       "time_text": "2025年1月1日", "sort_time": "2025-01-01T00:00:00+08:00",
                       "time_precision": "exact", "time_role": "occurrence", "presentation": "timeline",
                       "evidence_form": "documentary", "content_nature": "contractual_terms",
                       "proof_scope": "document_formed", "reading_status": "text_read",
                       "dispute_status": "unknown"}],
            "relations": [],
            "coverage": {"status": "extracted", "reason_code": "semantic_reviewed",
                         "reason": "合同事项已提取", "items": [{
                             "ref": "i1", "source_excerpt_refs": ["q1"], "status": "extracted",
                             "fact_refs": ["f1"], "reason_code": "semantic_reviewed",
                             "reason": "签约事项"}]},
        }]
        draft_path = Path(self.tmp.name) / "草稿.jsonl"
        draft_path.write_text(json.dumps(draft[0], ensure_ascii=False) + "\n", encoding="utf-8")
        imported = self.run_cli("stage_runner.py", "import-semantic-draft", "--revision",
                                str(revision), "--draft", str(draft_path))
        self.assertEqual(imported["data"]["added"]["F"], 1)
        repeated = self.run_cli("stage_runner.py", "import-semantic-draft", "--revision",
                                str(revision), "--draft", str(draft_path))
        self.assertTrue(repeated["data"]["noop"])
        self.run_cli("stage_runner.py", "render", "--case-root", str(case),
                     "--batch", batch.name, "--revision", revision_id)
        blocks = Path(self.tmp.name) / "逐块复核.json"
        blocks.write_text(json.dumps([{"block_id": "B000001", "status": "passed",
                                       "checks": ["person", "attribution", "fact", "coverage", "projection"]}],
                                     ensure_ascii=False), encoding="utf-8")
        confirmation = "已逐项复核人物、原文、事实、关系、覆盖账及两表投影"
        empty_blocks = Path(self.tmp.name) / "空逐块复核.json"
        empty_blocks.write_text("[]", encoding="utf-8")
        rejected = self.run_cli("stage_runner.py", "review", "--case-root", str(case),
                                "--batch", batch.name, "--revision", revision_id,
                                "--reviewer", "CLI测试复核员", "--confirmation", confirmation,
                                "--block-results", str(empty_blocks), expected=1)
        self.assertEqual(rejected["status"], "error")
        self.assertEqual(rejected["errors"][0]["error_code"], "E_VALIDATION")
        self.run_cli("stage_runner.py", "review", "--case-root", str(case), "--batch", batch.name,
                     "--revision", revision_id, "--reviewer", "CLI测试复核员",
                     "--confirmation", confirmation, "--block-results", str(blocks))
        finalized = self.run_cli("stage_runner.py", "finalize", "--case-root", str(case),
                                 "--batch", batch.name, "--revision", revision_id)
        self.assertEqual(finalized["data"]["status"], "ready")
        gate = self.run_cli("run_gates.py", "--case-root", str(case), "--batch", batch.name)
        self.assertEqual(gate["status"], "PASS")

    def test_error_is_structured(self) -> None:
        result = self.run_cli("stage_runner.py", "semantic-tasks", "--revision",
                              str(Path(self.tmp.name) / "不存在"), expected=5)
        self.assertEqual(result["status"], "error")
        self.assertEqual(result["errors"][0]["error_code"], "E_STORAGE")

    def test_recover_command_restores_prepared_transaction(self) -> None:
        created = self.run_cli("case_manager.py", "create-case", "--library",
                               str(Path(self.tmp.name) / "案件 库"), "--name", "恢复测试")
        case = Path(created["data"]["case_root"])
        batch = Path(self.run_cli("case_manager.py", "create-batch",
                                  "--case-root", str(case))["data"]["batch_root"])
        work = batch / "work"
        existing = work / "恢复探测.json"
        created_file = work / "恢复新建.json"
        write_json(existing, {"version": 1})
        before = existing.read_bytes()
        with self.assertRaises(KeyboardInterrupt):
            with file_transaction(case, work, "cli_recover_probe", [existing, created_file]):
                write_json(existing, {"version": 2})
                write_json(created_file, {"version": 2})
                raise KeyboardInterrupt
        journals = list((work / "transactions").glob("TX*/transaction.json"))
        self.assertEqual(len(journals), 1)
        self.assertEqual(read_json(journals[0])["status"], "prepared")
        recovered = self.run_cli("case_manager.py", "recover", "--case-root", str(case))
        self.assertEqual(recovered["status"], "success")
        self.assertEqual(len(recovered["data"]["recovered"]), 1)
        self.assertEqual(recovered["data"]["recovered"][0]["status"], "recovered")
        self.assertEqual(existing.read_bytes(), before)
        self.assertFalse(created_file.exists())
        self.assertEqual(read_json(journals[0])["status"], "recovered")
        repeated = self.run_cli("case_manager.py", "recover", "--case-root", str(case))
        self.assertEqual(repeated["data"]["recovered"], [])

    def test_import_text_command_commits_single_transaction(self) -> None:
        created = self.run_cli("case_manager.py", "create-case", "--library",
                               str(Path(self.tmp.name) / "案件 库"), "--name", "文本导入事务")
        case = Path(created["data"]["case_root"])
        batch = Path(self.run_cli("case_manager.py", "create-batch",
                                  "--case-root", str(case))["data"]["batch_root"])
        text = "2025年1月1日，甲方周某与乙方李某签订租赁合同。"
        (batch / "input" / "原件" / "合同.txt").write_text(text, encoding="utf-8")
        prepared = self.run_cli("stage_runner.py", "prepare", "--case-root", str(case),
                                "--batch", batch.name)
        revision_id = prepared["data"]["revision"]
        text_file = Path(self.tmp.name) / "有效文本.md"
        text_file.write_text(text + "\n补充：合同已履行。", encoding="utf-8")
        imported = self.run_cli("stage_runner.py", "import-text", "--case-root", str(case),
                                "--batch", batch.name, "--revision", revision_id,
                                "--material", "M001", "--text", str(text_file))
        self.assertTrue(imported["data"]["imported"])
        journals = [read_json(path) for path in
                    (batch / "work" / "transactions").glob("TX*/transaction.json")]
        import_journals = [item for item in journals
                           if item.get("operation") == "import_effective_text"]
        self.assertEqual(len(import_journals), 1)
        self.assertEqual(import_journals[0]["status"], "committed")

    def test_invalidate_affected_cli_commits_transaction(self) -> None:
        created = self.run_cli("case_manager.py", "create-case", "--library",
                               str(Path(self.tmp.name) / "案件 库"), "--name", "失效分析事务")
        case = Path(created["data"]["case_root"])
        batch = Path(self.run_cli("case_manager.py", "create-batch",
                                  "--case-root", str(case))["data"]["batch_root"])
        text = "2025年1月1日，甲方周某与乙方李某签订租赁合同。"
        (batch / "input" / "原件" / "合同.txt").write_text(text, encoding="utf-8")
        prepared = self.run_cli("stage_runner.py", "prepare", "--case-root", str(case),
                                "--batch", batch.name)
        revision_id = prepared["data"]["revision"]
        self.run_cli("stage_runner.py", "render", "--case-root", str(case),
                     "--batch", batch.name, "--revision", revision_id)
        result = self.run_cli("invalidate_affected.py", "--case-root", str(case),
                              "--batch", batch.name, "--revision", revision_id,
                              "--change-type", "render")
        self.assertEqual(result["change_type"], "render")
        self.assertEqual(result["analyzed_revision"], revision_id)
        self.assertTrue((batch / "work" / "invalidation.json").is_file())
        journals = [read_json(path) for path in
                    (batch / "work" / "transactions").glob("TX*/transaction.json")]
        self.assertTrue(any(item.get("operation") == "invalidate_affected"
                            and item.get("status") == "committed" for item in journals))


if __name__ == "__main__":
    unittest.main()
