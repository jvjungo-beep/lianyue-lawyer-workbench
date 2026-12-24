from __future__ import annotations

import os
import subprocess
import sys
import tempfile
import time
import unittest
import zipfile
from unittest import mock
from pathlib import Path

SKILL_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SKILL_ROOT))

from core.case_runtime import create_batch, create_case, import_effective_text, prepare_batch, revision_dir
from core.fact_runtime import REVIEW_CONFIRMATION, finalize_batch, record_content_review, render_batch_revision
from core.semantic_runtime import generate_semantic_tasks, import_semantic_draft
from core.store import (file_transaction, read_json, read_jsonl, recover_transactions,
                        write_json, write_jsonl)

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_workflow import populate_single


class V1RegressionReproTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(prefix="lcfc-v1-repro-")
        self.case = create_case(Path(self.tmp.name) / "案件库", "缺陷复现")

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def new_text_revision(self) -> tuple[str, Path]:
        batch = create_batch(self.case)
        (batch / "input" / "原件" / "合同.txt").write_text(
            "2025年1月1日，甲方周某与乙方李某签订租赁合同。", encoding="utf-8")
        revision_id = prepare_batch(self.case, batch.name)
        return batch.name, revision_dir(self.case, batch.name, revision_id)

    def draft_path(self, **fact_updates) -> Path:
        fact = {
            "ref": "f1",
            "statement": "材料载明，周某与李某于2025年1月1日签订租赁合同。",
            "person_refs": ["p1"],
            "source_excerpt_refs": ["q1"],
            "time_text": "2025年1月1日",
            "sort_time": "2025-01-01T00:00:00+08:00",
            "time_precision": "exact",
            "time_role": "document_date",
            "presentation": "timeline",
            "evidence_form": "documentary",
            "content_nature": "contractual_terms",
            "proof_scope": "document_formed",
            "reading_status": "text_read",
            "dispute_status": "unknown",
            "quantity": {"value": "1", "unit": "份"},
        }
        fact.update(fact_updates)
        draft = [{
            "task_id": "ST-B000001",
            "excerpts": [{
                "ref": "q1",
                "locator": "第1行",
                "literal_text": "2025年1月1日，甲方周某与乙方李某签订租赁合同。",
                "verification_status": "text_read",
            }],
            "persons": [{
                "ref": "p1",
                "display_name": "周某",
                "person_type": "natural",
                "identity_status": "active",
                "name_variants": [{"value": "甲方周某", "source_excerpt_refs": ["q1"]}],
                "roles": [{"value": "甲方", "source_excerpt_refs": ["q1"]}],
            }],
            "facts": [fact],
            "relations": [],
            "coverage": {
                "status": "extracted",
                "reason_code": "semantic_reviewed",
                "reason": "已完成来源阅读",
                "items": [{"ref": "i1", "locator": "第1行", "source_excerpt_refs": ["q1"],
                           "status": "extracted", "fact_refs": ["f1"],
                           "reason_code": "semantic_reviewed", "reason": "合同事项已提取"}],
            },
        }]
        path = Path(self.tmp.name) / "语义草稿.jsonl"
        write_jsonl(path, draft)
        return path

    def test_a01_official_semantic_tasks_cli(self) -> None:
        batch, revision = self.new_text_revision()
        env = os.environ.copy()
        env["PYTHONUTF8"] = "1"
        result = subprocess.run(
            [sys.executable, str(SKILL_ROOT / "scripts" / "stage_runner.py"),
             "semantic-tasks", "--revision", str(revision)],
            cwd=SKILL_ROOT, env=env, capture_output=True, text=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertTrue((revision / "semantic_tasks.jsonl").is_file())

    def test_a02_identical_import_is_byte_stable_noop(self) -> None:
        _, revision = self.new_text_revision()
        generate_semantic_tasks(revision)
        draft = self.draft_path()
        import_semantic_draft(revision, draft)
        names = ("excerpts.jsonl", "persons.json", "facts.jsonl", "relations.jsonl",
                 "coverage.json", "impact.json")
        before = {name: (revision / name).read_bytes() for name in names}
        receipt = import_semantic_draft(revision, draft)
        after = {name: (revision / name).read_bytes() for name in names}
        self.assertEqual(before, after)
        self.assertTrue(receipt.get("noop"))

    def test_a03_reimport_preserves_formal_fact_id(self) -> None:
        _, revision = self.new_text_revision()
        generate_semantic_tasks(revision)
        draft = self.draft_path()
        import_semantic_draft(revision, draft)
        first_id = read_jsonl(revision / "facts.jsonl")[0]["fact_id"]
        import_semantic_draft(revision, draft)
        second_id = read_jsonl(revision / "facts.jsonl")[0]["fact_id"]
        self.assertEqual(first_id, second_id)

    def test_a04_quantity_round_trips(self) -> None:
        _, revision = self.new_text_revision()
        generate_semantic_tasks(revision)
        import_semantic_draft(revision, self.draft_path())
        fact = read_jsonl(revision / "facts.jsonl")[0]
        self.assertEqual(fact.get("quantity"), {"value": "1", "unit": "份"})

    def test_modified_draft_reuses_id_and_records_audit(self) -> None:
        _, revision = self.new_text_revision()
        generate_semantic_tasks(revision)
        path = self.draft_path()
        import_semantic_draft(revision, path)
        rows = read_jsonl(path)
        rows[0]["facts"][0]["statement"] = "材料载明，周某与李某于2025年1月1日订立书面租赁合同。"
        write_jsonl(path, rows)
        result = import_semantic_draft(revision, path)
        fact = read_jsonl(revision / "facts.jsonl")[0]
        self.assertEqual(fact["fact_id"], "F000001")
        self.assertEqual(result["reused"]["F"], 1)
        self.assertEqual(result["added"]["F"], 0)
        self.assertEqual(fact["revision_log"][-1]["event"], "corrected")

    def test_batch_person_reuse_and_cross_block_relation(self) -> None:
        batch = create_batch(self.case)
        (batch / "input" / "原件" / "合同一.txt").write_text(
            "2025年1月1日，甲方周某与乙方李某签订租赁合同。", encoding="utf-8")
        (batch / "input" / "原件" / "合同二.txt").write_text(
            "2025年1月2日，周某确认收到合同文本。", encoding="utf-8")
        revision_id = prepare_batch(self.case, batch.name)
        revision = revision_dir(self.case, batch.name, revision_id)
        generate_semantic_tasks(revision)
        import_semantic_draft(revision, self.draft_path())
        second = {
            "task_id": "ST-B000002",
            "excerpts": [{"ref": "q1", "locator": "第1行",
                          "literal_text": "2025年1月2日，周某确认收到合同文本。",
                          "verification_status": "text_read"}],
            "persons": [{"ref": "p1", "display_name": "周某", "person_type": "natural",
                         "reuse_person_id": "P0001", "identity_basis": ["同一合同材料明确对应周某"],
                         "identity_status": "active",
                         "name_variants": [{"value": "周某", "source_excerpt_refs": ["q1"]}],
                         "roles": [{"value": "接收确认人", "source_excerpt_refs": ["q1"]}]}],
            "facts": [{"ref": "f1", "statement": "周某于2025年1月2日确认收到合同文本。",
                       "person_refs": ["p1"], "source_excerpt_refs": ["q1"],
                       "time_text": "2025年1月2日", "sort_time": "2025-01-02T00:00:00+08:00",
                       "time_precision": "exact", "time_role": "occurrence", "presentation": "timeline",
                       "evidence_form": "documentary", "content_nature": "unilateral_assertion",
                       "proof_scope": "statement_made", "reading_status": "text_read",
                       "dispute_status": "unknown",
                       "attribution": {"kind": "person_statement", "actor_person_refs": ["p1"],
                                       "source_excerpt_refs": ["q1"]}}],
            "relations": [{"from_ref": "F000001", "to_ref": "f1", "relation_type": "supports",
                           "basis": "同一合同的签订及接收记录"}],
            "coverage": {"status": "extracted", "reason_code": "semantic_reviewed",
                         "reason": "接收事项已提取", "items": [{
                             "ref": "i1", "source_excerpt_refs": ["q1"], "status": "extracted",
                             "fact_refs": ["f1"], "reason_code": "semantic_reviewed",
                             "reason": "接收事项"}]},
        }
        path = Path(self.tmp.name) / "第二块.jsonl"
        write_jsonl(path, [second])
        result = import_semantic_draft(revision, path)
        persons = read_json(revision / "persons.json")
        relations = read_jsonl(revision / "relations.jsonl")
        self.assertEqual(len(persons), 1)
        self.assertEqual(result["reused"]["P"], 1)
        self.assertEqual(relations[0]["from_id"], "F000001")
        self.assertEqual(relations[0]["to_id"], "F000002")
        coverage = read_json(revision / "coverage.json")
        self.assertEqual(sum(e["expected_item_count"] for e in coverage["entries"]), 2)
        self.assertEqual(sum(e["resolved_item_count"] for e in coverage["entries"]), 2)

    def test_unknown_draft_field_is_rejected(self) -> None:
        _, revision = self.new_text_revision()
        generate_semantic_tasks(revision)
        path = self.draft_path()
        rows = read_jsonl(path)
        rows[0]["facts"][0]["unapproved_field"] = "不得静默丢弃"
        write_jsonl(path, rows)
        with self.assertRaisesRegex(ValueError, "未知字段"):
            import_semantic_draft(revision, path)

    def test_import_write_failure_rolls_back_every_file(self) -> None:
        _, revision = self.new_text_revision()
        generate_semantic_tasks(revision)
        path = self.draft_path()
        import_semantic_draft(revision, path)
        names = ("excerpts.jsonl", "persons.json", "facts.jsonl", "relations.jsonl",
                 "coverage.json", "impact.json", "entity_bindings.jsonl", "import_receipts.jsonl")
        before = {name: (revision / name).read_bytes() for name in names}
        rows = read_jsonl(path)
        rows[0]["facts"][0]["statement"] = "材料载明，合同签署日期为2025年1月1日。"
        write_jsonl(path, rows)
        original = __import__("core.semantic_runtime", fromlist=["write_jsonl"]).write_jsonl

        def fail_facts(file_path, rows_value) -> None:
            if Path(file_path).name == "facts.jsonl":
                raise OSError("注入：事实写入失败")
            original(file_path, rows_value)

        with mock.patch("core.semantic_runtime.write_jsonl", side_effect=fail_facts):
            with self.assertRaisesRegex(OSError, "注入"):
                import_semantic_draft(revision, path)
        after = {name: (revision / name).read_bytes() for name in names}
        self.assertEqual(before, after)

    def test_prepared_transaction_can_be_recovered(self) -> None:
        batch = create_batch(self.case)
        work = batch / "work"
        target = work / "recovery-probe.json"
        with self.assertRaises(KeyboardInterrupt):
            with file_transaction(self.case, work, "recovery_probe", [target]):
                write_json(target, {"partial": True})
                raise KeyboardInterrupt
        self.assertTrue(target.exists())
        result = recover_transactions(self.case)
        self.assertEqual(len(result), 1)
        self.assertEqual(result[0]["status"], "recovered")
        self.assertFalse(target.exists())

    def test_a05_page_two_cannot_reuse_page_one_verification(self) -> None:
        from pypdf import PdfWriter

        batch = create_batch(self.case)
        pdf = batch / "input" / "原件" / "两页收据.pdf"
        writer = PdfWriter()
        writer.add_blank_page(width=100, height=100)
        writer.add_blank_page(width=100, height=100)
        with pdf.open("wb") as handle:
            writer.write(handle)
        revision_id = prepare_batch(self.case, batch.name)
        revision = revision_dir(self.case, batch.name, revision_id)
        effective = Path(self.tmp.name) / "两页有效文本.md"
        effective.write_text(
            "<!-- ===== PDF页序 P1 ===== -->\n第一页收据金额100元\n"
            "<!-- ===== PDF页序 P2 ===== -->\n第二页收据金额200元",
            encoding="utf-8")
        verification = Path(self.tmp.name) / "只核读第一页.json"
        write_json(verification, {"verified_pages": [{"page": 1, "status": "checked"}]})
        import_effective_text(self.case, batch.name, revision_id, "M001", effective, verification)
        generate_semantic_tasks(revision)
        draft = {
            "task_id": "ST-B000002",
            "excerpts": [{
                "ref": "q1", "locator": "PDF页序 P2",
                "literal_text": "第二页收据金额200元", "verification_status": "original_checked",
            }],
            "persons": [],
            "facts": [{
                "ref": "f1", "statement": "收据载明金额为200元。",
                "person_refs": [], "source_excerpt_refs": ["q1"],
                "time_text": "时间待核", "sort_time": None,
                "time_precision": "unknown", "time_role": "unknown",
                "presentation": "timeline", "evidence_form": "documentary",
                "content_nature": "other", "proof_scope": "content_recorded",
                "reading_status": "original_checked", "dispute_status": "unknown",
            }],
            "relations": [],
            "coverage": {"status": "extracted", "reason_code": "semantic_reviewed",
                         "reason": "已提取第二页收据",
                         "items": [{"ref": "i1", "source_excerpt_refs": ["q1"],
                                    "status": "extracted", "fact_refs": ["f1"],
                                    "reason_code": "semantic_reviewed", "reason": "收据事项"}]},
        }
        draft_path = Path(self.tmp.name) / "第二页草稿.jsonl"
        write_jsonl(draft_path, [draft])
        with self.assertRaisesRegex(ValueError, "核读"):
            import_semantic_draft(revision, draft_path)

    def test_rechunking_preserves_excerpt_identity(self) -> None:
        batch_name, revision = self.new_text_revision()
        batch = revision.parents[2]
        original = batch / "input" / "原件" / "合同.txt"
        original.write_text(
            "2025年1月1日，甲方周某与乙方李某签订租赁合同。\n"
            + "\n".join(f"背景第{i}行" for i in range(1, 31)), encoding="utf-8")
        batch_name = batch.name
        prepare_batch(self.case, batch_name)
        revision = revision_dir(self.case, batch_name, "r000002")
        populate_single(self.case, batch_name, "r000002")
        coverage = read_json(revision / "coverage.json")
        for entry in coverage["entries"]:
            entry["expected_item_count"] = 1
            entry["resolved_item_count"] = 1
            if not entry["fact_ids"]:
                entry.update({"status": "source_only", "reason_code": "semantic_reviewed",
                              "reason": "背景行不产生独立事实"})
        write_json(revision / "coverage.json", coverage)
        render_batch_revision(self.case, batch_name, "r000002")
        record_content_review(revision, "复现复核员", REVIEW_CONFIRMATION, "batch")
        finalize_batch(self.case, batch_name, "r000002")
        revision_id = prepare_batch(self.case, batch_name)
        revision = revision_dir(self.case, batch_name, revision_id)
        changed = Path(self.tmp.name) / "重新分块.md"
        changed.write_text(
            "\n".join(f"新增背景第{i}行" for i in range(1, 32))
            + "\n2025年1月1日，甲方周某与乙方李某签订租赁合同。", encoding="utf-8")
        import_effective_text(self.case, batch_name, revision_id, "M001", changed)
        excerpts = [q for q in read_jsonl(revision / "excerpts.jsonl")
                    if q["literal_text"] == "2025年1月1日，甲方周某与乙方李某签订租赁合同。"]
        self.assertEqual(len(excerpts), 1)
        self.assertEqual(excerpts[0]["excerpt_id"], "Q000001")

    def test_publication_failure_does_not_leave_sealed_unpublished_revision(self) -> None:
        batch_name, revision = self.new_text_revision()
        populate_single(self.case, batch_name, revision.name)
        render_batch_revision(self.case, batch_name, revision.name)
        record_content_review(revision, "复现复核员", REVIEW_CONFIRMATION, "batch")
        original_write_json = __import__("core.fact_runtime", fromlist=["write_json"]).write_json
        current_path = revision.parents[2] / "output" / "current.json"

        def fail_current(path, value) -> None:
            if Path(path) == current_path:
                raise OSError("注入：current 写入失败")
            original_write_json(path, value)

        with mock.patch("core.fact_runtime.write_json", side_effect=fail_current):
            with self.assertRaisesRegex(OSError, "注入"):
                finalize_batch(self.case, batch_name, revision.name)
        manifest = read_json(revision / "manifest.json")
        self.assertFalse(manifest.get("finalized") and not current_path.exists())

    def test_abandoned_revision_cannot_continue(self) -> None:
        _, revision = self.new_text_revision()
        env = os.environ.copy()
        env["PYTHONUTF8"] = "1"
        result = subprocess.run([
            sys.executable, str(SKILL_ROOT / "scripts" / "revision_manager.py"),
            "--case-root", str(self.case), "--batch", revision.parents[2].name,
            "--action", "abandon", "--target", revision.name],
            capture_output=True, text=True, encoding="utf-8", env=env, timeout=30)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertEqual(read_json(revision / "manifest.json")["revision_status"], "abandoned")
        with self.assertRaisesRegex(ValueError, "放弃"):
            generate_semantic_tasks(revision)

    @unittest.skipUnless(os.name == "nt", "Windows 基线缺陷")
    def test_windows_file_lock_excludes_another_process(self) -> None:
        lock = Path(self.tmp.name) / "process.lock"
        child_code = (
            "import sys,time\nfrom pathlib import Path\nfrom core.store import file_lock\n"
            "with file_lock(Path(sys.argv[1])):\n"
            " print('acquired',flush=True); time.sleep(1.5)\n"
        )
        env = os.environ.copy()
        env["PYTHONPATH"] = str(SKILL_ROOT)
        env["PYTHONUTF8"] = "1"
        child = subprocess.Popen(
            [sys.executable, "-c", child_code, str(lock)],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, encoding="utf-8", env=env)
        try:
            self.assertEqual(child.stdout.readline().strip(), "acquired")
            from core.store import file_lock
            started = time.monotonic()
            with file_lock(lock):
                elapsed = time.monotonic() - started
            self.assertGreaterEqual(elapsed, 1.0)
        finally:
            child.wait(timeout=10)
            child.stdout.close()
            child.stderr.close()

    def test_a06_docx_table_field_is_extracted_once(self) -> None:
        batch = create_batch(self.case)
        docx = batch / "input" / "原件" / "表格.docx"
        unique_text = "DOCX表格唯一字段ZXQ-2025-001"
        with zipfile.ZipFile(docx, "w") as archive:
            archive.writestr(
                "word/document.xml",
                '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
                '<w:body><w:tbl><w:tr><w:tc><w:p><w:r><w:t>'
                + unique_text
                + '</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>')
        revision_id = prepare_batch(self.case, batch.name)
        revision = revision_dir(self.case, batch.name, revision_id)
        material = read_json(revision / "materials.json")[0]
        text = (self.case / material["effective_text"]).read_text(encoding="utf-8")
        self.assertEqual(text.count(unique_text), 1)


if __name__ == "__main__":
    unittest.main()
