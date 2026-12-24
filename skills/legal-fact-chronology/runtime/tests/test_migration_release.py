from __future__ import annotations

import hashlib
import sys
import tempfile
import unittest
from pathlib import Path

SKILL_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SKILL_ROOT))
sys.path.insert(0, str(SKILL_ROOT / "tests"))

from core.case_runtime import (batch_dir, create_batch, create_case, migrate_batch_contract,
                               prepare_batch, revision_dir)
from core.fact_runtime import content_source_digests, seal_revision_integrity, validate_revision
from core.store import read_json, read_jsonl, write_json, write_jsonl
from test_workflow import CONTRACT_TEXT, populate_single, publish_batch


def tree_hashes(root: Path) -> dict[str, str]:
    return {p.relative_to(root).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
            for p in root.rglob("*") if p.is_file()}


class MigrationTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(prefix="lcfc-migration-")
        self.case = create_case(Path(self.tmp.name) / "案件库", "v1迁移")
        batch = create_batch(self.case)
        (batch / "input" / "原件" / "合同.txt").write_text(CONTRACT_TEXT, encoding="utf-8")
        revision_id = prepare_batch(self.case, batch.name)
        populate_single(self.case, batch.name, revision_id)
        publish_batch(self.case, batch.name, revision_id)
        self.batch = batch.name
        self.source = revision_dir(self.case, batch.name, revision_id)
        self.make_v1()

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def make_v1(self) -> None:
        for name in ("excerpts.jsonl", "facts.jsonl", "relations.jsonl"):
            rows = read_jsonl(self.source / name)
            for row in rows:
                row.pop("contract_version", None)
            write_jsonl(self.source / name, rows)
        persons = read_json(self.source / "persons.json")
        for person in persons:
            person.pop("contract_version", None)
        write_json(self.source / "persons.json", persons)
        for name in ("materials.json",):
            rows = read_json(self.source / name)
            for row in rows:
                row.pop("contract_version", None)
            write_json(self.source / name, rows)
        blocks = read_jsonl(self.source / "blocks.jsonl")
        for block in blocks:
            block.pop("contract_version", None)
        write_jsonl(self.source / "blocks.jsonl", blocks)
        coverage = read_json(self.source / "coverage.json")
        coverage.pop("contract_version", None)
        for entry in coverage["entries"]:
            entry.pop("contract_version", None)
        write_json(self.source / "coverage.json", coverage)
        request = read_json(self.source / "request.normalized.json")
        request["contract_version"] = "fact-chronology-1.0"
        write_json(self.source / "request.normalized.json", request)
        review = read_json(self.source / "content_review.json")
        review.pop("contract_version", None)
        review.pop("block_results", None)
        review["source_digests"] = content_source_digests(self.source)
        write_json(self.source / "content_review.json", review)
        manifest = read_json(self.source / "manifest.json")
        manifest.update({"schema_version": "fact-chronology-1.0", "skill_version": "1.2.0"})
        manifest.pop("contract_version", None)
        manifest.pop("revision_status", None)
        write_json(self.source / "manifest.json", manifest)
        digest = seal_revision_integrity(self.case, self.source)
        for path in (self.source.parents[2] / "output" / "current.json",
                     self.source.parents[1] / "current.json"):
            current = read_json(path)
            current["revision_digest"] = digest
            write_json(path, current)
        batch_record_path = batch_dir(self.case, self.batch) / "work" / "batch.json"
        record = read_json(batch_record_path)
        record["current_revision_digest"] = digest
        write_json(batch_record_path, record)

    def test_v1_dry_run_and_apply_preserve_sealed_source(self) -> None:
        before = tree_hashes(self.case)
        plan = migrate_batch_contract(self.case, self.batch)
        self.assertEqual(plan["status"], "dry_run")
        self.assertEqual(tree_hashes(self.case), before)
        old_source = tree_hashes(self.source)
        old_current = (batch_dir(self.case, self.batch) / "output" / "current.json").read_bytes()
        result = migrate_batch_contract(self.case, self.batch, apply=True)
        self.assertEqual(result["status"], "migrated_candidate")
        self.assertNotEqual(result["revision"], self.source.name)
        self.assertEqual(tree_hashes(self.source), old_source)
        self.assertEqual((batch_dir(self.case, self.batch) / "output" / "current.json").read_bytes(), old_current)
        target = revision_dir(self.case, self.batch, result["revision"])
        self.assertEqual(validate_revision(target)["errors"], [])
        self.assertEqual(read_json(target / "manifest.json")["schema_version"], "fact-chronology-2.0")

    def test_migrate_apply_failure_rolls_back_and_retries_same_candidate(self) -> None:
        from unittest import mock

        def tree_entries(root: Path) -> dict[str, bytes | None]:
            return {p.relative_to(root).as_posix(): (p.read_bytes() if p.is_file() else None)
                    for p in root.rglob("*") if "transactions" not in p.parts}

        before = tree_entries(self.case)
        old_source = tree_hashes(self.source)
        current_path = batch_dir(self.case, self.batch) / "output" / "current.json"
        old_current = current_path.read_bytes()
        with mock.patch("core.fact_runtime.validate_revision",
                        side_effect=OSError("注入：迁移校验失败")):
            with self.assertRaisesRegex(OSError, "注入"):
                migrate_batch_contract(self.case, self.batch, apply=True)
        self.assertEqual(tree_entries(self.case), before)
        self.assertEqual(tree_hashes(self.source), old_source)
        self.assertEqual(current_path.read_bytes(), old_current)
        target_path = batch_dir(self.case, self.batch) / "work" / "revisions" / "r000002"
        self.assertFalse(target_path.exists())
        record = read_json(batch_dir(self.case, self.batch) / "work" / "batch.json")
        self.assertTrue(record["sealed"])
        self.assertEqual(record["current_revision_id"], self.source.name)
        journals = [read_json(path) for path in
                    (batch_dir(self.case, self.batch) / "work" / "transactions").glob(
                        "TX*/transaction.json")]
        rolled = [item for item in journals
                  if item.get("operation") == "migrate_batch_contract"
                  and item.get("status") == "rolled_back"]
        self.assertEqual(len(rolled), 1)

        result = migrate_batch_contract(self.case, self.batch, apply=True)
        self.assertEqual(result["status"], "migrated_candidate")
        self.assertEqual(result["revision"], "r000002")
        self.assertEqual(tree_hashes(self.source), old_source)
        self.assertEqual(current_path.read_bytes(), old_current)
        target = revision_dir(self.case, self.batch, result["revision"])
        self.assertEqual(validate_revision(target)["errors"], [])
        for name in ("excerpts.jsonl", "facts.jsonl", "relations.jsonl"):
            for row in read_jsonl(target / name):
                self.assertEqual(row.get("contract_version"), "fact-chronology-2.0")
        for person in read_json(target / "persons.json"):
            self.assertEqual(person.get("contract_version"), "fact-chronology-2.0")
        manifest = read_json(target / "manifest.json")
        self.assertEqual(manifest["schema_version"], "fact-chronology-2.0")
        self.assertEqual(manifest["migration"]["source_revision"], self.source.name)
        journals = [read_json(path) for path in
                    (batch_dir(self.case, self.batch) / "work" / "transactions").glob(
                        "TX*/transaction.json")]
        self.assertTrue(any(item.get("operation") == "migrate_batch_contract"
                            and item.get("status") == "committed" for item in journals))


if __name__ == "__main__":
    unittest.main()
