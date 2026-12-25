from __future__ import annotations

import hashlib
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path

SKILL_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SKILL_ROOT))

from core.store import (atomic_bytes, canonical_digest, file_lock, file_transaction,
                        read_json, recover_transactions, sha256_file, write_json)


CHILD_ENV = {
    "PYTHONUTF8": "1",
}


def child_env() -> dict[str, str]:
    env = os.environ.copy()
    env.update(CHILD_ENV)
    env["PYTHONPATH"] = str(SKILL_ROOT)
    return env


class FileLockTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(prefix="lcfc-lock-含空格 ")
        self.root = Path(self.tmp.name)
        self.lock = self.root / "进程 锁.lock"

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_threads_are_mutually_exclusive(self) -> None:
        entered = threading.Event()
        release = threading.Event()
        order: list[str] = []

        def holder() -> None:
            with file_lock(self.lock):
                order.append("holder-in")
                entered.set()
                release.wait(timeout=5)

        thread = threading.Thread(target=holder)
        thread.start()
        self.assertTrue(entered.wait(timeout=5))
        acquired = threading.Event()

        def contender() -> None:
            with file_lock(self.lock):
                order.append("contender-in")
                acquired.set()

        second = threading.Thread(target=contender)
        second.start()
        time.sleep(0.2)
        self.assertFalse(acquired.is_set(), "同进程线程不应同时取得文件锁")
        release.set()
        thread.join(timeout=5)
        second.join(timeout=5)
        self.assertTrue(acquired.is_set())
        self.assertEqual(order, ["holder-in", "contender-in"])

    def test_lock_timeout_reports_contention(self) -> None:
        with file_lock(self.lock):
            started = time.monotonic()
            with self.assertRaises(TimeoutError):
                with file_lock(self.lock, timeout=0.1):
                    pass
            self.assertGreaterEqual(time.monotonic() - started, 0.05)
        with file_lock(self.lock, timeout=2):
            pass

    def test_cross_process_lock_blocks_until_release(self) -> None:
        child_code = (
            "import sys,time\n"
            "from pathlib import Path\n"
            "from core.store import file_lock\n"
            "with file_lock(Path(sys.argv[1])):\n"
            " print('acquired',flush=True)\n"
            " time.sleep(1.0)\n"
        )
        child = subprocess.Popen(
            [sys.executable, "-c", child_code, str(self.lock)],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
            encoding="utf-8", env=child_env())
        try:
            self.assertEqual(child.stdout.readline().strip(), "acquired")
            started = time.monotonic()
            with file_lock(self.lock):
                elapsed = time.monotonic() - started
            self.assertGreaterEqual(elapsed, 0.5, "第二个独立进程未等待首进程释放锁")
        finally:
            child.wait(timeout=15)
            child.stdout.close()
            child.stderr.close()

    def test_cross_process_lock_released_when_holder_terminated(self) -> None:
        child_code = (
            "import sys,time\n"
            "from pathlib import Path\n"
            "from core.store import file_lock\n"
            "with file_lock(Path(sys.argv[1])):\n"
            " print('acquired',flush=True)\n"
            " time.sleep(30)\n"
        )
        child = subprocess.Popen(
            [sys.executable, "-c", child_code, str(self.lock)],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
            encoding="utf-8", env=child_env())
        try:
            self.assertEqual(child.stdout.readline().strip(), "acquired")
            child.kill()
            child.wait(timeout=15)
        finally:
            try:
                child.stdout.close()
                child.stderr.close()
            except Exception:
                pass
        contender_code = (
            "import sys,time\n"
            "from pathlib import Path\n"
            "from core.store import file_lock\n"
            "started=time.monotonic()\n"
            "with file_lock(Path(sys.argv[1]), timeout=5):\n"
            " print(f'{time.monotonic()-started:.3f}',flush=True)\n"
        )
        result = subprocess.run(
            [sys.executable, "-c", contender_code, str(self.lock)],
            capture_output=True, text=True, encoding="utf-8", env=child_env(), timeout=15)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertLess(float(result.stdout.strip()), 5.0)


class TransactionTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(prefix="lcfc-tx-含空格 ")
        self.case = (Path(self.tmp.name) / "案件 库").resolve()
        self.batch = self.case / "输入案件事实-20260101"
        self.work = self.batch / "work"
        (self.work / "revisions").mkdir(parents=True)

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def test_rollback_restores_existing_and_removes_new_files(self) -> None:
        existing = self.work / "state" / "existing.json"
        second = self.work / "state" / "second.json"
        created = self.work / "state" / "created.json"
        write_json(existing, {"version": 1})
        write_json(second, {"version": 1})
        before = {path: path.read_bytes() for path in (existing, second)}
        with self.assertRaisesRegex(RuntimeError, "注入回滚"):
            with file_transaction(self.case, self.work, "probe_rollback",
                                  [existing, second, created]) as transaction:
                journal = read_json(transaction["journal"])
                self.assertEqual(journal["status"], "prepared")
                write_json(existing, {"version": 2})
                write_json(second, {"version": 2})
                write_json(created, {"version": 2})
                raise RuntimeError("注入回滚")
        self.assertEqual(existing.read_bytes(), before[existing])
        self.assertEqual(second.read_bytes(), before[second])
        self.assertFalse(created.exists())
        journal = read_json(transaction["journal"])
        self.assertEqual(journal["status"], "rolled_back")
        self.assertIn("注入回滚", journal["error"])
        self.assertEqual(journal["result_digests"][existing.relative_to(self.case).as_posix()],
                         sha256_file(existing))

    def test_commit_records_parent_and_result_digests(self) -> None:
        target = self.work / "state" / "target.json"
        write_json(target, {"version": 1})
        parent_digest = sha256_file(target)
        with file_transaction(self.case, self.work, "probe_commit", [target]) as transaction:
            write_json(target, {"version": 2})
        journal = read_json(transaction["journal"])
        relative = target.relative_to(self.case).as_posix()
        self.assertEqual(journal["status"], "committed")
        self.assertEqual(journal["planned_writes"], [relative])
        self.assertEqual(journal["expected_parent_digests"], {relative: parent_digest})
        self.assertEqual(journal["result_digests"], {relative: sha256_file(target)})
        self.assertEqual(journal["result_digest"], canonical_digest(journal["result_digests"]))

    def test_hard_process_exit_transaction_is_recovered(self) -> None:
        existing = self.work / "state" / "existing.json"
        created = self.work / "state" / "created.json"
        write_json(existing, {"version": 1})
        before = existing.read_bytes()
        child_code = (
            "import os,sys\n"
            "from pathlib import Path\n"
            "from core.store import file_transaction, write_json\n"
            "case=Path(sys.argv[1]); work=Path(sys.argv[2]); paths=[Path(x) for x in sys.argv[3:]]\n"
            "with file_transaction(case, work, 'hard_exit_probe', paths):\n"
            " for p in paths:\n"
            "  write_json(p, {'stage': 'partial'})\n"
            " print('ready',flush=True)\n"
            " os._exit(9)\n"
        )
        child = subprocess.run(
            [sys.executable, "-c", child_code, str(self.case), str(self.work),
             str(existing), str(created)],
            capture_output=True, text=True, encoding="utf-8", env=child_env(), timeout=20)
        self.assertEqual(child.returncode, 9, child.stdout + child.stderr)
        self.assertEqual(child.stdout.strip(), "ready")
        self.assertEqual(read_json(existing), {"stage": "partial"})
        self.assertTrue(created.exists())
        journals = list((self.work / "transactions").glob("TX*/transaction.json"))
        self.assertEqual(len(journals), 1)
        self.assertEqual(read_json(journals[0])["status"], "prepared")

        recovered = recover_transactions(self.case)
        self.assertEqual(len(recovered), 1)
        self.assertEqual(recovered[0]["status"], "recovered")
        self.assertEqual(existing.read_bytes(), before)
        self.assertFalse(created.exists())
        journal = read_json(journals[0])
        self.assertEqual(journal["status"], "recovered")
        self.assertEqual(journal["result_digests"][existing.relative_to(self.case).as_posix()],
                         sha256_file(existing))
        self.assertEqual(recover_transactions(self.case), [])

    def test_recovery_skips_committed_transaction(self) -> None:
        target = self.work / "state" / "committed.json"
        with file_transaction(self.case, self.work, "committed_probe", [target]):
            write_json(target, {"version": "new"})
        self.assertEqual(read_json(target), {"version": "new"})
        self.assertEqual(recover_transactions(self.case), [])
        self.assertEqual(read_json(target), {"version": "new"})

    def test_recovery_skips_transaction_owned_by_live_process(self) -> None:
        target = self.work / "state" / "live.json"
        write_json(target, {"version": 1})
        before = target.read_bytes()
        child_code = (
            "import sys,time\n"
            "from pathlib import Path\n"
            "from core.store import file_lock, file_transaction, write_json\n"
            "case=Path(sys.argv[1]); work=Path(sys.argv[2]); target=Path(sys.argv[3])\n"
            "with file_lock(work / 'batch.lock'):\n"
            " with file_transaction(case, work, 'live_probe', [target]):\n"
            "  write_json(target, {'version': 2})\n"
            "  print('ready',flush=True)\n"
            "  time.sleep(30)\n"
        )
        child = subprocess.Popen(
            [sys.executable, "-c", child_code, str(self.case), str(self.work), str(target)],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
            encoding="utf-8", env=child_env())
        try:
            self.assertEqual(child.stdout.readline().strip(), "ready")
            self.assertEqual(recover_transactions(self.case), [])
            self.assertEqual(read_json(target), {"version": 2})
        finally:
            child.kill()
            child.wait(timeout=15)
            child.stdout.close()
            child.stderr.close()
        recovered = recover_transactions(self.case)
        self.assertEqual(len(recovered), 1)
        self.assertEqual(target.read_bytes(), before)

    def test_recovery_rejects_path_traversal_journal(self) -> None:
        sentinel = (Path(self.tmp.name) / "sentinel.txt").resolve()
        sentinel.write_text("do not delete", encoding="utf-8")
        tx_dir = self.work / "transactions" / "TXEVIL"
        tx_dir.mkdir(parents=True)
        write_json(tx_dir / "transaction.json", {
            "contract_version": "fact-chronology-2.0",
            "transaction_id": "TXEVIL",
            "operation": "traversal_probe",
            "status": "prepared",
            "files": [{"path": "../sentinel.txt", "backup": "x", "existed": False, "sha256": None}],
        })
        with self.assertRaisesRegex(ValueError, "越界"):
            recover_transactions(self.case)
        self.assertTrue(sentinel.exists(), "恢复事务不得删除案件目录之外的文件")

    def test_atomic_bytes_writes_exact_content_without_leftover_temps(self) -> None:
        target = self.work / "state" / "原子 写入.bin"
        data = "中文内容\r\n".encode("utf-8") * 128
        atomic_bytes(target, data)
        self.assertEqual(target.read_bytes(), data)
        self.assertEqual(hashlib.sha256(data).hexdigest(), sha256_file(target))
        leftovers = [p for p in target.parent.iterdir() if p.name != target.name]
        self.assertEqual(leftovers, [])
        atomic_bytes(target, b"replacement")
        self.assertEqual(target.read_bytes(), b"replacement")


class CoreBoundaryTransactionTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(prefix="lcfc-core-tx-")
        self.root = Path(self.tmp.name)
        sys.path.insert(0, str(SKILL_ROOT / "tests"))
        from test_workflow import CONTRACT_TEXT, populate_single, publish_batch
        self.contract_text = CONTRACT_TEXT
        self.populate_single = populate_single
        self.publish_batch = publish_batch

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def _text_revision(self, name: str):
        from core.case_runtime import create_case, create_batch, prepare_batch, revision_dir
        case = create_case(self.root / "案件库", name)
        batch = create_batch(case)
        (batch / "input" / "原件" / "合同.txt").write_text(self.contract_text, encoding="utf-8")
        revision_id = prepare_batch(case, batch.name)
        return case, batch, revision_dir(case, batch.name, revision_id)

    @staticmethod
    def _tree(root: Path) -> dict[str, bytes]:
        return {p.relative_to(root).as_posix(): p.read_bytes()
                for p in root.rglob("*")
                if p.is_file() and "transactions" not in p.parts}

    @staticmethod
    def _tree_entries(root: Path) -> dict[str, bytes | None]:
        return {p.relative_to(root).as_posix(): (p.read_bytes() if p.is_file() else None)
                for p in root.rglob("*") if "transactions" not in p.parts}

    def test_import_effective_text_rolls_back_all_writes_deletes_and_exceptions(self) -> None:
        from unittest import mock
        from core import case_runtime as runtime
        from core.store import sha256_bytes
        case, batch, revision = self._text_revision("导入有效文本回滚")
        self.populate_single(case, batch.name, revision.name)
        request = read_json(revision / "request.normalized.json")
        exception = {"material_id": "M001", "file": "合同.txt", "code": "pending",
                     "message": "待补有效文本", "status": "open",
                     "history": [{"event": "registered", "at": "2026-12-19T00:00:00+08:00"}]}
        request["exceptions"] = [exception]
        write_json(revision / "request.normalized.json", request)
        manifest = read_json(revision / "manifest.json")
        manifest["exceptions"] = [dict(exception)]
        manifest["blocking_items"] = [dict(exception)]
        write_json(revision / "manifest.json", manifest)
        write_json(revision / "content_review.json", {
            "contract_version": "fact-chronology-2.0", "status": "passed", "sentinel": "keep"})
        write_json(revision / "chronology.json", {"sentinel": "keep", "events": []})
        report = revision / f"{batch.name}-案情大事记.md"
        report.write_text("# 旧报告\n", encoding="utf-8")
        new_text = self.contract_text + "\n新增一行待提取"
        text_path = self.root / "有效文本.md"
        text_path.write_text(new_text, encoding="utf-8")
        verification = self.root / "核读.json"
        write_json(verification, {"verified_pages": []})
        raw_ocr = self.root / "原始OCR.md"
        raw_ocr.write_text("原始OCR", encoding="utf-8")
        ledger = self.root / "修正账本.json"
        write_json(ledger, {"changes": []})
        artifact_path = (case / "artifacts" / sha256_bytes(new_text.encode("utf-8"))
                         / "effective_text.md")
        before_revision = self._tree(revision)
        before_artifacts = self._tree(case / "artifacts")
        original_write = runtime.write_json

        def fail_manifest(path, value):
            if Path(path).name == "manifest.json":
                raise OSError("注入：manifest 写入失败")
            return original_write(path, value)

        with mock.patch("core.case_runtime.write_json", side_effect=fail_manifest):
            with self.assertRaisesRegex(OSError, "注入"):
                runtime.import_effective_text(case, batch.name, revision.name, "M001",
                                              text_path, verification, raw_ocr, ledger)
        self.assertEqual(self._tree(revision), before_revision)
        self.assertEqual(self._tree(case / "artifacts"), before_artifacts)
        self.assertFalse(artifact_path.exists())
        journals = sorted((batch / "work" / "transactions").glob("TX*/transaction.json"))
        import_records = [read_json(path) for path in journals]
        import_records = [item for item in import_records
                          if item.get("operation") == "import_effective_text"]
        self.assertEqual(len(import_records), 1)
        journal = import_records[0]
        self.assertEqual(journal["status"], "rolled_back")
        self.assertIn("注入", journal["error"])

        runtime.import_effective_text(case, batch.name, revision.name, "M001",
                                      text_path, verification, raw_ocr, ledger)
        journals = sorted((batch / "work" / "transactions").glob("TX*/transaction.json"))
        records = [read_json(path) for path in journals]
        records = [item for item in records if item.get("operation") == "import_effective_text"]
        self.assertEqual(len(records), 2)
        committed = [item for item in records if item["status"] == "committed"]
        self.assertEqual(len(committed), 1)
        self.assertEqual(committed[0]["operation"], "import_effective_text")
        self.assertTrue(artifact_path.is_file())
        self.assertTrue((revision / "verification-M001.json").is_file())
        self.assertTrue((revision / "raw-ocr-M001.md").is_file())
        self.assertTrue((revision / "correction-ledger-M001.json").is_file())
        self.assertFalse((revision / "content_review.json").exists())
        self.assertFalse((revision / "chronology.json").exists())
        self.assertFalse(report.exists())
        self.assertEqual(read_json(revision / "request.normalized.json")["exceptions"][0]["status"],
                         "resolved")
        self.assertEqual(read_json(revision / "manifest.json")["exceptions"][0]["status"],
                         "resolved")

    def test_render_batch_reads_snapshot_under_batch_lock_and_rolls_back(self) -> None:
        from unittest import mock
        from core import fact_runtime as runtime
        case, batch, revision = self._text_revision("渲染快照与事务")
        self.populate_single(case, batch.name, revision.name)
        original_projection = runtime.batch_projection
        checks = {"count": 0}

        def guarded_projection(rev):
            checks["count"] += 1
            with self.assertRaises(TimeoutError):
                with file_lock(batch / "work" / "batch.lock", timeout=0):
                    pass
            return original_projection(rev)

        with mock.patch("core.fact_runtime.batch_projection", side_effect=guarded_projection):
            report_path, chronology_path = runtime.render_batch_revision(
                case, batch.name, revision.name)
        self.assertEqual(checks["count"], 1)
        report_path.write_text("旧报告", encoding="utf-8")
        chronology_path.write_text('{"old": true}', encoding="utf-8")
        before = (report_path.read_bytes(), chronology_path.read_bytes())
        original_write = runtime.write_json

        def fail_chronology(path, value):
            if Path(path).name == "chronology.json":
                raise OSError("注入：chronology 写入失败")
            return original_write(path, value)

        with mock.patch("core.fact_runtime.write_json", side_effect=fail_chronology):
            with self.assertRaisesRegex(OSError, "注入"):
                runtime.render_batch_revision(case, batch.name, revision.name)
        self.assertEqual(report_path.read_bytes(), before[0])
        self.assertEqual(chronology_path.read_bytes(), before[1])
        journals = sorted((batch / "work" / "transactions").glob("TX*/transaction.json"))
        self.assertTrue(any(read_json(path)["status"] == "rolled_back" for path in journals))

    def test_case_render_uses_merge_lock_and_transaction(self) -> None:
        from unittest import mock
        from core import fact_runtime as runtime
        case, batch, revision = self._text_revision("全案渲染锁与事务")
        self.populate_single(case, batch.name, revision.name)
        self.publish_batch(case, batch.name, revision.name)
        revision_id = runtime.prepare_case_merge(case)
        case_revision = runtime._merge_revision(case, revision_id)
        before_journals = {p.parent.name: p for p in (case / "案件汇总" / "transactions").glob(
            "TX*/transaction.json")}
        original_aggregate = runtime._aggregate_case

        def guarded_aggregate(root, rev):
            with self.assertRaises(TimeoutError):
                with file_lock(case / "案件汇总" / "merge.lock", timeout=0):
                    pass
            return original_aggregate(root, rev)

        with mock.patch("core.fact_runtime._aggregate_case", side_effect=guarded_aggregate):
            runtime._render_case_candidate(case, case_revision)
        after_journals = {p.parent.name: p for p in (case / "案件汇总" / "transactions").glob(
            "TX*/transaction.json")}
        new_journals = [after_journals[name] for name in after_journals if name not in before_journals]
        self.assertEqual(len(new_journals), 1)
        journal = read_json(new_journals[0])
        self.assertEqual(journal["operation"], "render_case_merge")
        self.assertEqual(journal["status"], "committed")
        report_path = case_revision / "全案案情大事记.md"
        chronology_path = case_revision / "chronology.json"
        merge_notes_path = case_revision / "merge_notes.json"
        report_path.write_bytes(b"old report")
        chronology_path.write_bytes(b'{"old": true}')
        merge_notes_path.write_bytes(b'["old"]')
        before = {path: path.read_bytes() for path in (report_path, chronology_path, merge_notes_path)}
        original_write = runtime.write_json

        def fail_chronology(path, value):
            if Path(path).name == "chronology.json":
                raise OSError("注入：全案 chronology 写入失败")
            return original_write(path, value)

        with mock.patch("core.fact_runtime.write_json", side_effect=fail_chronology):
            with self.assertRaisesRegex(OSError, "注入"):
                runtime._render_case_candidate(case, case_revision)
        for path, data in before.items():
            self.assertEqual(path.read_bytes(), data)

    def test_finalize_case_merge_locks_batches_before_case_and_rolls_back(self) -> None:
        from unittest import mock
        from core import fact_runtime as runtime
        case, batch, revision = self._text_revision("全案定稿锁顺序")
        self.populate_single(case, batch.name, revision.name)
        self.publish_batch(case, batch.name, revision.name)
        revision_id = runtime.prepare_case_merge(case)
        case_revision = runtime._merge_revision(case, revision_id)
        runtime._render_case_candidate(case, case_revision)
        runtime.record_content_review(case_revision, "测试复核员", runtime.REVIEW_CONFIRMATION,
                                      "case_merge")
        before_tree = self._tree(case)
        original_write = runtime.write_json

        def fail_batch_record(path, value):
            if Path(path).name == "batch.json" and "输入案件事实-" in str(path):
                raise OSError("注入：批次记录写入失败")
            return original_write(path, value)

        with mock.patch("core.fact_runtime.write_json", side_effect=fail_batch_record):
            with self.assertRaisesRegex(OSError, "注入"):
                runtime.finalize_case_merge(case, revision_id)
        self.assertEqual(self._tree(case), before_tree)
        journals = sorted((case / "案件汇总" / "transactions").glob("TX*/transaction.json"))
        self.assertTrue(any(read_json(path)["operation"] == "finalize_case_merge"
                            and read_json(path)["status"] == "rolled_back" for path in journals))

        child_code = (
            "import sys,time\n"
            "from pathlib import Path\n"
            "from core.store import file_lock\n"
            "with file_lock(Path(sys.argv[1])):\n"
            " print('locked',flush=True)\n"
            " time.sleep(30)\n"
        )
        child = subprocess.Popen(
            [sys.executable, "-c", child_code, str(batch / "work" / "batch.lock")],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
            encoding="utf-8", env=child_env())
        result: dict[str, object] = {}

        def run_finalize() -> None:
            try:
                result["value"] = runtime.finalize_case_merge(case, revision_id)
            except Exception as exc:
                result["error"] = exc

        try:
            self.assertEqual(child.stdout.readline().strip(), "locked")
            thread = threading.Thread(target=run_finalize)
            thread.start()
            time.sleep(0.4)
            self.assertTrue(thread.is_alive(), "全案定稿应在批次锁处等待，而非先持全案锁")
            with file_lock(case / "案件汇总" / "merge.lock", timeout=0.3):
                pass
            child.kill()
            child.wait(timeout=15)
            thread.join(timeout=20)
            self.assertFalse(thread.is_alive())
            self.assertNotIn("error", result)
            self.assertEqual(result["value"]["revision_id"], revision_id)
        finally:
            if child.poll() is None:
                child.kill()
                child.wait(timeout=15)
            try:
                child.stdout.close()
                child.stderr.close()
            except Exception:
                pass

    def test_update_batch_record_acquires_batch_lock_before_case_lock(self) -> None:
        from unittest import mock
        from core import case_runtime as runtime
        from core.case_runtime import case_index, update_batch_record
        case, batch, revision = self._text_revision("批次记录锁顺序")
        child_code = (
            "import sys,time\n"
            "from pathlib import Path\n"
            "from core.store import file_lock\n"
            "with file_lock(Path(sys.argv[1])):\n"
            " print('locked',flush=True)\n"
            " time.sleep(30)\n"
        )
        child = subprocess.Popen(
            [sys.executable, "-c", child_code, str(batch / "work" / "batch.lock")],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
            encoding="utf-8", env=child_env())
        result: dict[str, object] = {}

        def run_update() -> None:
            try:
                update_batch_record(case, batch.name, processing_status="processing",
                                    current_revision_digest="probe")
            except Exception as exc:
                result["error"] = exc

        try:
            self.assertEqual(child.stdout.readline().strip(), "locked")
            thread = threading.Thread(target=run_update)
            thread.start()
            time.sleep(0.4)
            self.assertTrue(thread.is_alive(), "更新批次记录应在批次锁处等待")
            with file_lock(case / "案件汇总" / "merge.lock", timeout=0.3):
                pass
            child.kill()
            child.wait(timeout=15)
            thread.join(timeout=20)
            self.assertFalse(thread.is_alive())
            self.assertNotIn("error", result)
        finally:
            if child.poll() is None:
                child.kill()
                child.wait(timeout=15)
            try:
                child.stdout.close()
                child.stderr.close()
            except Exception:
                pass
        self.assertEqual(read_json(batch / "work" / "batch.json")["current_revision_digest"],
                         "probe")
        entry = case_index(case)["batches"][0]
        self.assertEqual(entry["current_revision_digest"], "probe")
        journals = [read_json(path) for path in
                    (batch / "work" / "transactions").glob("TX*/transaction.json")]
        updates = [item for item in journals
                   if item.get("operation") == "update_batch_record"]
        self.assertEqual(len(updates), 1)
        self.assertEqual(updates[0]["status"], "committed")

        before = self._tree_entries(case)
        original_write = runtime.write_json

        def fail_index(path, value):
            if Path(path).name == "案件索引.json":
                raise OSError("注入：索引写入失败")
            return original_write(path, value)

        with mock.patch("core.case_runtime.write_json", side_effect=fail_index):
            with self.assertRaisesRegex(OSError, "注入"):
                update_batch_record(case, batch.name, processing_status="ready")
        self.assertEqual(self._tree_entries(case), before)
        journals = [read_json(path) for path in
                    (batch / "work" / "transactions").glob("TX*/transaction.json")]
        self.assertTrue(any(item.get("operation") == "update_batch_record"
                            and item.get("status") == "rolled_back" for item in journals))

    def test_prepare_batch_failure_rolls_back_and_keeps_valid_current(self) -> None:
        from unittest import mock
        from core import case_runtime as runtime
        from core.case_runtime import create_batch, prepare_batch, revision_dir
        case, batch, revision = self._text_revision("准备失败回滚")
        self.populate_single(case, batch.name, revision.name)
        self.publish_batch(case, batch.name, revision.name)
        published_current = (batch / "output" / "current.json").read_bytes()
        second = create_batch(case)
        (second / "input" / "原件" / "合同2.txt").write_text(
            "2025年1月2日，周某提交补充材料。", encoding="utf-8")
        with file_lock(second / "work" / "batch.lock"):
            pass
        before = self._tree_entries(case)
        original_write = runtime.write_json

        def fail_run_summary(path, value):
            if Path(path).name == "run_summary.json":
                raise OSError("注入：准备写入失败")
            return original_write(path, value)

        with mock.patch("core.case_runtime.write_json", side_effect=fail_run_summary):
            with self.assertRaisesRegex(OSError, "注入"):
                prepare_batch(case, second.name)
        self.assertEqual(self._tree_entries(case), before)
        self.assertFalse((second / "work" / "revisions" / "r000001").exists())
        self.assertEqual((batch / "output" / "current.json").read_bytes(), published_current)
        journals = [read_json(path) for path in
                    (second / "work" / "transactions").glob("TX*/transaction.json")]
        prepared = [item for item in journals if item.get("operation") == "prepare_batch"]
        self.assertEqual(len(prepared), 1)
        self.assertEqual(prepared[0]["status"], "rolled_back")

        revision_id = prepare_batch(case, second.name)
        self.assertEqual(revision_id, "r000001")
        revision_dir_path = revision_dir(case, second.name, revision_id)
        for name in ("materials.json", "routes.json", "submissions.json",
                     "request.normalized.json", "excerpts.jsonl", "facts.jsonl",
                     "relations.jsonl", "persons.json", "blocks.jsonl", "coverage.json",
                     "manifest.json", "run_summary.json"):
            self.assertTrue((revision_dir_path / name).is_file(), name)
        self.assertEqual((batch / "output" / "current.json").read_bytes(), published_current)
        self.assertFalse((second / "output" / "current.json").exists())

    def test_prepare_batch_after_sealed_does_not_double_lock(self) -> None:
        from core.case_runtime import prepare_batch
        case, batch, revision = self._text_revision("密封后重准备")
        self.populate_single(case, batch.name, revision.name)
        self.publish_batch(case, batch.name, revision.name)
        current_before = (batch / "output" / "current.json").read_bytes()
        self.assertTrue(read_json(batch / "work" / "batch.json")["sealed"])
        new_revision = prepare_batch(case, batch.name)
        self.assertEqual(new_revision, "r000002")
        record = read_json(batch / "work" / "batch.json")
        self.assertFalse(record["sealed"])
        self.assertEqual(record["processing_status"], "processing")
        self.assertEqual((batch / "output" / "current.json").read_bytes(), current_before)

    def test_prepare_case_merge_rolls_back_candidate_without_replacing_current(self) -> None:
        from unittest import mock
        from core import fact_runtime as runtime
        case, batch, revision = self._text_revision("全案准备回滚")
        self.populate_single(case, batch.name, revision.name)
        self.publish_batch(case, batch.name, revision.name)
        first = runtime.prepare_case_merge(case)
        first_revision = runtime._merge_revision(case, first)
        runtime.record_content_review(first_revision, "测试复核员", runtime.REVIEW_CONFIRMATION,
                                      "case_merge")
        runtime.finalize_case_merge(case, first)
        current_paths = [case / "案件汇总" / "current.json",
                         case / "案件汇总" / "output" / "current.json",
                         case / "案件信息.json", case / "案件索引.json"]
        current_before = {path: path.read_bytes() for path in current_paths}
        before = self._tree_entries(case)
        original_write = runtime.write_json

        def fail_chronology(path, value):
            if Path(path).name == "source_batches.json":
                with self.assertRaises(TimeoutError):
                    with file_lock(case / "案件汇总" / "merge.lock", timeout=0):
                        pass
            if Path(path).name == "chronology.json":
                raise OSError("注入：全案准备渲染失败")
            return original_write(path, value)

        with mock.patch("core.fact_runtime.write_json", side_effect=fail_chronology):
            with self.assertRaisesRegex(OSError, "注入"):
                runtime.prepare_case_merge(case)
        self.assertEqual(self._tree_entries(case), before)
        self.assertFalse((case / "案件汇总" / "revisions" / "c000002").exists())
        for path, data in current_before.items():
            self.assertEqual(path.read_bytes(), data)
        journals = [read_json(path) for path in
                    (case / "案件汇总" / "transactions").glob("TX*/transaction.json")]
        rolled = [item for item in journals if item.get("operation") == "prepare_case_merge"
                  and item.get("status") == "rolled_back"]
        self.assertEqual(len(rolled), 1)

        second = runtime.prepare_case_merge(case)
        self.assertEqual(second, "c000002")
        second_revision = case / "案件汇总" / "revisions" / second
        for name in ("source_batches.json", "person_map.json", "identity_candidates.json",
                     "person_map_history.jsonl", "case_fact_index.jsonl",
                     "cross_batch_relations.jsonl", "manifest.json", "merge_notes.json",
                     "全案案情大事记.md", "chronology.json"):
            self.assertTrue((second_revision / name).is_file(), name)
        for path, data in current_before.items():
            self.assertEqual(path.read_bytes(), data)

    def test_set_batch_exclusion_lock_order_and_rollback(self) -> None:
        from unittest import mock
        from core import fact_runtime as runtime
        from core.case_runtime import case_index
        case, batch, revision = self._text_revision("批次排除锁与事务")
        current_path = case / "案件汇总" / "current.json"
        write_json(current_path, {"revision_id": "c000001", "status": "ready"})
        child_code = (
            "import sys,time\n"
            "from pathlib import Path\n"
            "from core.store import file_lock\n"
            "with file_lock(Path(sys.argv[1])):\n"
            " print('locked',flush=True)\n"
            " time.sleep(30)\n"
        )
        child = subprocess.Popen(
            [sys.executable, "-c", child_code, str(batch / "work" / "batch.lock")],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
            encoding="utf-8", env=child_env())
        result: dict[str, object] = {}

        def run_exclusion() -> None:
            try:
                result["value"] = runtime.set_batch_exclusion(case, batch.name, True, "测试排除")
            except Exception as exc:
                result["error"] = exc

        try:
            self.assertEqual(child.stdout.readline().strip(), "locked")
            thread = threading.Thread(target=run_exclusion)
            thread.start()
            time.sleep(0.4)
            self.assertTrue(thread.is_alive(), "批次排除应在批次锁处等待")
            with file_lock(case / "案件汇总" / "merge.lock", timeout=0.3):
                pass
            child.kill()
            child.wait(timeout=15)
            thread.join(timeout=20)
            self.assertFalse(thread.is_alive())
            self.assertNotIn("error", result)
            self.assertEqual(result["value"]["merge_status"], "excluded")
        finally:
            if child.poll() is None:
                child.kill()
                child.wait(timeout=15)
            try:
                child.stdout.close()
                child.stderr.close()
            except Exception:
                pass
        record = read_json(batch / "work" / "batch.json")
        self.assertEqual(record["merge_status"], "excluded")
        self.assertEqual(record["exclusion_reason"], "测试排除")
        self.assertEqual(read_json(current_path)["status"], "stale")
        self.assertEqual(case_index(case)["batches"][0]["merge_status"], "excluded")
        journals = [read_json(path) for path in
                    (batch / "work" / "transactions").glob("TX*/transaction.json")]
        exclusions = [item for item in journals
                      if item.get("operation") == "set_batch_exclusion"]
        self.assertEqual(len(exclusions), 1)
        self.assertEqual(exclusions[0]["status"], "committed")

        before = self._tree_entries(case)
        original_write = runtime.write_json

        def fail_current(path, value):
            if Path(path) == current_path:
                raise OSError("注入：全案 current 写入失败")
            return original_write(path, value)

        with mock.patch("core.fact_runtime.write_json", side_effect=fail_current):
            with self.assertRaisesRegex(OSError, "注入"):
                runtime.set_batch_exclusion(case, batch.name, False)
        self.assertEqual(self._tree_entries(case), before)
        self.assertEqual(read_json(batch / "work" / "batch.json")["merge_status"], "excluded")
        self.assertEqual(read_json(current_path)["status"], "stale")
        journals = [read_json(path) for path in
                    (batch / "work" / "transactions").glob("TX*/transaction.json")]
        self.assertTrue(any(item.get("operation") == "set_batch_exclusion"
                            and item.get("status") == "rolled_back" for item in journals))

    @staticmethod
    def _invalidate_module():
        import importlib.util
        path = SKILL_ROOT / "scripts" / "invalidate_affected.py"
        spec = importlib.util.spec_from_file_location("lcfc_invalidate_affected_test", path)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        return module

    def test_invalidate_affected_lock_order(self) -> None:
        case, batch, revision = self._text_revision("失效分析锁顺序")
        self.populate_single(case, batch.name, revision.name)
        self.publish_batch(case, batch.name, revision.name)
        module = self._invalidate_module()
        child_code = (
            "import sys,time\n"
            "from pathlib import Path\n"
            "from core.store import file_lock\n"
            "with file_lock(Path(sys.argv[1])):\n"
            " print('locked',flush=True)\n"
            " time.sleep(30)\n"
        )
        child = subprocess.Popen(
            [sys.executable, "-c", child_code, str(batch / "work" / "batch.lock")],
            stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True,
            encoding="utf-8", env=child_env())
        result: dict[str, object] = {}

        def run_invalidate() -> None:
            try:
                result["plan"] = module.run(case, batch.name, "render")
            except Exception as exc:
                result["error"] = exc

        try:
            self.assertEqual(child.stdout.readline().strip(), "locked")
            thread = threading.Thread(target=run_invalidate)
            thread.start()
            time.sleep(0.4)
            self.assertTrue(thread.is_alive(), "失效分析应在批次锁处等待")
            with file_lock(case / "案件汇总" / "merge.lock", timeout=0.3):
                pass
            child.kill()
            child.wait(timeout=15)
            thread.join(timeout=20)
            self.assertFalse(thread.is_alive())
            self.assertNotIn("error", result)
            self.assertEqual(result["plan"]["change_type"], "render")
        finally:
            if child.poll() is None:
                child.kill()
                child.wait(timeout=15)
            try:
                child.stdout.close()
                child.stderr.close()
            except Exception:
                pass
        self.assertTrue((batch / "work" / "invalidation.json").is_file())
        journals = [read_json(path) for path in
                    (batch / "work" / "transactions").glob("TX*/transaction.json")]
        self.assertTrue(any(item.get("operation") == "invalidate_affected"
                            and item.get("status") == "committed" for item in journals))

    def test_invalidate_affected_rolls_back_and_retries(self) -> None:
        from unittest import mock
        case, batch, revision = self._text_revision("失效分析回滚")
        self.populate_single(case, batch.name, revision.name)
        self.publish_batch(case, batch.name, revision.name)
        module = self._invalidate_module()
        record_path = batch / "work" / "batch.json"
        record = read_json(record_path)
        record["merge_status"] = "merged"
        write_json(record_path, record)
        current_path = case / "案件汇总" / "current.json"
        write_json(current_path, {"revision_id": "c000001", "status": "ready"})
        before = self._tree_entries(case)
        original_write = module.write_json

        def fail_current(path, value):
            if Path(path) == current_path:
                raise OSError("注入：全案 current 写入失败")
            return original_write(path, value)

        with mock.patch.object(module, "write_json", side_effect=fail_current):
            with self.assertRaisesRegex(OSError, "注入"):
                module.run(case, batch.name, "ocr_text")
        self.assertEqual(self._tree_entries(case), before)
        self.assertFalse((batch / "work" / "invalidation.json").exists())
        self.assertEqual(read_json(record_path)["merge_status"], "merged")
        self.assertEqual(read_json(current_path)["status"], "ready")
        journals = [read_json(path) for path in
                    (batch / "work" / "transactions").glob("TX*/transaction.json")]
        self.assertTrue(any(item.get("operation") == "invalidate_affected"
                            and item.get("status") == "rolled_back" for item in journals))

        plan = module.run(case, batch.name, "ocr_text")
        self.assertEqual(plan["change_type"], "ocr_text")
        self.assertTrue((batch / "work" / "invalidation.json").is_file())
        self.assertEqual(read_json(record_path)["merge_status"], "stale")
        self.assertEqual(read_json(case / "案件索引.json")["batches"][0]["merge_status"], "stale")
        self.assertEqual(read_json(current_path)["status"], "stale")
        journals = [read_json(path) for path in
                    (batch / "work" / "transactions").glob("TX*/transaction.json")]
        self.assertTrue(any(item.get("operation") == "invalidate_affected"
                            and item.get("status") == "committed" for item in journals))

    def test_finalize_validation_failure_transaction_preserves_valid_current(self) -> None:
        from unittest import mock
        from core import case_runtime as cr_runtime
        from core import fact_runtime as runtime
        from core.store import write_jsonl
        case, batch, revision = self._text_revision("定稿失败事务")
        self.populate_single(case, batch.name, revision.name)
        self.publish_batch(case, batch.name, revision.name)
        new_id = cr_runtime.prepare_batch(case, batch.name)
        self.assertEqual(new_id, "r000002")
        target = cr_runtime.revision_dir(case, batch.name, new_id)
        write_jsonl(target / "facts.jsonl", [])
        current_path = batch / "output" / "current.json"
        report_path = batch / "output" / f"{batch.name}-案情大事记.md"
        current_before = current_path.read_bytes()
        report_before = report_path.read_bytes()
        before = self._tree_entries(case)
        original_write = runtime.write_json

        def fail_run_summary(path, value):
            if Path(path).name == "run_summary.json":
                raise OSError("注入：定稿失败记录写入失败")
            return original_write(path, value)

        with mock.patch("core.fact_runtime.write_json", side_effect=fail_run_summary):
            with self.assertRaisesRegex(OSError, "注入"):
                runtime.finalize_batch(case, batch.name, new_id)
        self.assertEqual(self._tree_entries(case), before)
        self.assertEqual(current_path.read_bytes(), current_before)
        self.assertEqual(report_path.read_bytes(), report_before)
        journals = [read_json(path) for path in
                    (batch / "work" / "transactions").glob("TX*/transaction.json")]
        blocked = [item for item in journals
                   if item.get("operation") == "finalize_batch_blocked"]
        self.assertEqual(len(blocked), 1)
        self.assertEqual(blocked[0]["status"], "rolled_back")

        with self.assertRaisesRegex(ValueError, "事实校验未通过"):
            runtime.finalize_batch(case, batch.name, new_id)
        self.assertEqual(current_path.read_bytes(), current_before)
        self.assertEqual(report_path.read_bytes(), report_before)
        self.assertEqual(read_json(target / "manifest.json")["revision_status"], "failed")
        self.assertEqual(read_json(target / "run_summary.json")["status"], "blocked")
        self.assertTrue((target / "validation.json").is_file())
        record = read_json(batch / "work" / "batch.json")
        self.assertNotEqual(record["processing_status"], "blocked")
        self.assertEqual(record["current_revision_id"], revision.name)
        journals = [read_json(path) for path in
                    (batch / "work" / "transactions").glob("TX*/transaction.json")]
        self.assertTrue(any(item.get("operation") == "finalize_batch_blocked"
                            and item.get("status") == "committed" for item in journals))


if __name__ == "__main__":
    unittest.main()
