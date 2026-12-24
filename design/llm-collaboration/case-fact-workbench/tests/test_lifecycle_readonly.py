"""D16 regression tests: fixed query contract, read-only GET paths, lifespan
worker lifecycle and clean import/test isolation.

All tests use temporary SQLite paths and the synthetic fixture provider; no
network or real case data is accessed.
"""
from __future__ import annotations

import hashlib
import importlib
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TESTS_DIR = Path(__file__).resolve().parent
for entry in (str(ROOT), str(TESTS_DIR)):
    if entry not in sys.path:
        sys.path.insert(0, entry)

from fastapi.testclient import TestClient

from app.db import reset_initialization_cache
from app.main import create_app
from app.workbench import reset_provider

import test_processing as fixtures


def _service_module():
    return importlib.import_module("app.processing.service")


def _query_class():
    return importlib.import_module("app.processing.query").ProcessingQuery


def _processing_service_class():
    return _service_module().ProcessingService


def _active_worker_threads():
    return [
        thread
        for thread in threading.enumerate()
        if thread.name == "case-fact-processing-worker" and thread.is_alive()
    ]


def _sqlite_files(root):
    return sorted(
        str(path.relative_to(root))
        for path in Path(root).rglob("*")
        if path.is_file() and (".sqlite" in path.name or path.name.endswith(".db"))
    )


def _table_counts(db_path):
    import sqlite3

    connection = sqlite3.connect(str(db_path))
    try:
        tables = [
            row[0]
            for row in connection.execute(
                "SELECT name FROM sqlite_master "
                "WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
            ).fetchall()
        ]
        return {
            table: int(
                connection.execute("SELECT COUNT(*) FROM %s" % table).fetchone()[0]
            )
            for table in tables
        }
    finally:
        connection.close()


def _file_digest(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def _operation_logs(db_path):
    import sqlite3

    connection = sqlite3.connect(str(db_path))
    connection.row_factory = sqlite3.Row
    try:
        rows = connection.execute(
            "SELECT * FROM operation_log ORDER BY log_id"
        ).fetchall()
    finally:
        connection.close()
    return [dict(row) for row in rows]


class D16TestBase(unittest.TestCase):
    ENV_KEYS = (
        "WORKBENCH_DB_PATH",
        "WORKBENCH_PROCESSING_DB",
        "WORKBENCH_DATA_DIR",
        "CASE_FACT_PROCESSING_AUTOSTART",
    )

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(prefix="workbench-d16-")
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.workbench_db = self.root / "workbench.sqlite3"
        self.processing_db = self.root / "processing.sqlite3"
        self._saved_env = {key: os.environ.get(key) for key in self.ENV_KEYS}
        for key in self.ENV_KEYS:
            os.environ.pop(key, None)
        os.environ["WORKBENCH_DB_PATH"] = str(self.workbench_db)
        os.environ["WORKBENCH_PROCESSING_DB"] = str(self.processing_db)
        os.environ["CASE_FACT_PROCESSING_AUTOSTART"] = "0"
        reset_initialization_cache()
        reset_provider()
        _service_module().reset_processing_service()

    def tearDown(self):
        _service_module().reset_processing_service()
        reset_provider()
        reset_initialization_cache()
        for key, value in self._saved_env.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value


class FixedQueryContractTests(D16TestBase):
    def test_alias_probing_removed_and_batch_single_query_contract(self):
        source = (ROOT / "app" / "api" / "cases.py").read_text(encoding="utf-8")
        for alias in (
            "get_current_job",
            "get_case_job",
            "get_job_for_case",
            "get_latest_job",
            "get_latest_job_for_case",
            "latest_job_for_case",
            "get_case_result",
            "get_latest_result",
            "get_latest_result_for_case",
            "get_result_for_case",
            "get_case_tables",
            "get_latest_tables",
        ):
            self.assertNotIn(alias, source, alias)

        calls = {"summaries": [], "summary": []}

        class FakeQueryService(object):
            def get_case_summaries(self, case_ids):
                calls["summaries"].append(list(case_ids))
                return {
                    case_id: {
                        "job": {
                            "job_id": "JOB-" + case_id,
                            "case_id": case_id,
                            "state": "paused",
                        },
                        "result": {
                            "revision_id": "REV-" + case_id,
                            "status": "sealed",
                        },
                    }
                    for case_id in case_ids
                }

            def get_case_summary(self, case_id):
                calls["summary"].append(case_id)
                return {
                    "job": {"job_id": "JOB-" + case_id, "case_id": case_id, "state": "paused"},
                    "result": {"revision_id": "REV-" + case_id, "status": "sealed"},
                }

        service_module = _service_module()
        original = service_module.get_processing_query
        service_module.get_processing_query = lambda: FakeQueryService()
        self.addCleanup(
            lambda: setattr(service_module, "get_processing_query", original)
        )
        client = TestClient(create_app())

        search = client.get("/api/cases", params={"q": "合测"})
        self.assertEqual(search.status_code, 200, search.text)
        payload = search.json()
        self.assertGreater(len(payload["items"]), 1)
        self.assertEqual(len(calls["summaries"]), 1)
        self.assertEqual(
            calls["summaries"][0],
            [item["case_id"] for item in payload["items"]],
        )
        for item in payload["items"]:
            self.assertIn("needed", item)
            self.assertEqual(item["processing_status"], "paused")
            self.assertEqual(item["result_status"], "sealed")
            self.assertNotIn("job", item)

        overview = client.get("/api/cases/WB-K17/overview")
        self.assertEqual(overview.status_code, 200, overview.text)
        body = overview.json()
        self.assertEqual(calls["summary"], ["WB-K17"])
        self.assertEqual(body["job"]["job_id"], "JOB-WB-K17")
        self.assertEqual(body["result"]["revision_id"], "REV-WB-K17")
        self.assertIn("needed", body)

    def test_missing_fixed_query_methods_fail_explicitly(self):
        class MissingSummary(object):
            def get_case_summaries(self, case_ids):
                return {case_id: {"job": None, "result": None} for case_id in case_ids}

        service_module = _service_module()
        original = service_module.get_processing_query
        service_module.get_processing_query = lambda: MissingSummary()
        self.addCleanup(
            lambda: setattr(service_module, "get_processing_query", original)
        )
        client = TestClient(create_app())
        with self.assertRaises(RuntimeError):
            client.get("/api/cases/WB-K17/overview")

        class MissingBatch(object):
            def get_case_summary(self, case_id):
                return {"job": None, "result": None}

        service_module.get_processing_query = lambda: MissingBatch()
        with self.assertRaises(RuntimeError):
            client.get("/api/cases", params={"q": "合测001"})

    def test_missing_query_provider_does_not_fall_back_to_write_service(self):
        service_module = _service_module()
        original_query = getattr(service_module, "get_processing_query", None)
        original_service = getattr(service_module, "get_processing_service", None)
        calls = {"write_service": 0}

        def forbidden_service():
            calls["write_service"] += 1
            raise AssertionError("write service fallback must not be used")

        if original_query is not None:
            delattr(service_module, "get_processing_query")

        def restore():
            if original_query is not None:
                setattr(service_module, "get_processing_query", original_query)
            if original_service is not None:
                setattr(service_module, "get_processing_service", original_service)

        self.addCleanup(restore)
        service_module.get_processing_service = forbidden_service
        client = TestClient(create_app())
        with self.assertRaises(RuntimeError):
            client.get("/api/cases/WB-K17/overview")
        self.assertEqual(calls["write_service"], 0)

    def test_service_summary_contract_matches_status_wrapper(self):
        provider = fixtures.ControlledProvider()
        fixtures.make_case_and_material(provider)
        service = _processing_service_class()(
            db_path=self.processing_db,
            provider=provider,
            case_state=fixtures.CountingCaseState(),
            gateway=fixtures.ScriptedGateway(),
            start_worker=False,
        )
        self.addCleanup(service.shutdown)
        fixtures.enable_needed(service)
        job = service.start_for_case("WB-K17")
        service.drain()
        summary = service.get_case_summary("WB-K17")
        self.assertEqual(summary, service.get_case_status("WB-K17"))
        self.assertEqual(summary["job"]["job_id"], job["job_id"])
        self.assertEqual(summary["job"]["state"], "completed")
        self.assertEqual(summary["result"]["status"], "candidate")
        batch = service.get_case_summaries(["WB-K17", "UNKNOWN", "WB-K17"])
        self.assertEqual(set(batch.keys()), {"WB-K17", "UNKNOWN"})
        self.assertIsNone(batch["UNKNOWN"]["job"])
        self.assertIsNone(batch["UNKNOWN"]["result"])
        self.assertEqual(batch["WB-K17"], summary)


class ReadOnlyPathTests(D16TestBase):
    def test_fresh_environment_get_requests_have_no_db_thread_or_singleton_side_effects(self):
        for autostart in ("0", "1"):
            with self.subTest(autostart=autostart):
                root = self.root / ("fresh-" + autostart)
                root.mkdir()
                os.environ["WORKBENCH_DB_PATH"] = str(root / "workbench.sqlite3")
                os.environ["WORKBENCH_PROCESSING_DB"] = str(root / "processing.sqlite3")
                os.environ["CASE_FACT_PROCESSING_AUTOSTART"] = autostart
                service_module = _service_module()
                service_module.reset_processing_service()
                reset_initialization_cache()
                reset_provider()
                client = TestClient(create_app())
                checks = [
                    ("GET", "/api/cases", 200),
                    ("GET", "/api/cases/WB-K17/overview", 200),
                    ("GET", "/api/jobs/NOPE", 404),
                    ("GET", "/api/cases/WB-K17/tables", 404),
                    ("GET", "/api/cases/WB-K17/export", 404),
                    ("GET", "/api/cases/WB-K17/materials", 200),
                ]
                for method, path, expected in checks:
                    response = client.get(path)
                    self.assertEqual(response.status_code, expected, path)
                self.assertEqual(_sqlite_files(root), [])
                self.assertFalse((root / "processing.sqlite3").exists())
                self.assertFalse((root / "workbench.sqlite3").exists())
                self.assertEqual(_active_worker_threads(), [])
                self.assertIsNone(service_module.get_existing_processing_service())
                self.assertIsNone(service_module.get_injected_processing_service())

    def test_existing_db_get_is_read_only_and_works_without_write_permissions(self):
        provider = fixtures.ControlledProvider()
        fixtures.make_case_and_material(provider)
        service = _processing_service_class()(
            db_path=self.processing_db,
            provider=provider,
            case_state=fixtures.CountingCaseState(),
            gateway=fixtures.ScriptedGateway(),
            start_worker=False,
        )
        fixtures.enable_needed(service)
        job = service.start_for_case("WB-K17")
        service.drain()
        tables = service.get_tables("WB-K17")
        service.review_revision(tables["revision_id"], "D16复核人", True)
        service.shutdown()
        service_module = _service_module()
        service_module.reset_processing_service()
        self.assertTrue(self.processing_db.is_file())
        before_digest = _file_digest(self.processing_db)
        before_mtime = self.processing_db.stat().st_mtime_ns
        before_counts = _table_counts(self.processing_db)
        sidecars_before = sorted(
            path.name
            for path in self.root.iterdir()
            if path.name.startswith("processing.sqlite3")
        )

        client = TestClient(create_app())
        self.assertEqual(client.get("/api/cases", params={"q": "合测001"}).status_code, 200)
        overview = client.get("/api/cases/WB-K17/overview")
        self.assertEqual(overview.status_code, 200, overview.text)
        self.assertEqual(overview.json()["job"]["job_id"], job["job_id"])
        self.assertEqual(
            overview.json()["result"]["revision_id"], tables["revision_id"]
        )
        job_response = client.get("/api/jobs/" + job["job_id"])
        self.assertEqual(job_response.status_code, 200, job_response.text)
        self.assertEqual(job_response.json()["job"]["job_id"], job["job_id"])
        tables_response = client.get("/api/cases/WB-K17/tables?revision=latest")
        self.assertEqual(tables_response.status_code, 200, tables_response.text)
        self.assertEqual(tables_response.json()["revision_id"], tables["revision_id"])

        # Pure-read GETs (cases/overview/jobs/tables) keep D16 zero side effects.
        self.assertEqual(_file_digest(self.processing_db), before_digest)
        self.assertEqual(self.processing_db.stat().st_mtime_ns, before_mtime)
        self.assertEqual(_table_counts(self.processing_db), before_counts)
        self.assertEqual(
            sorted(
                path.name
                for path in self.root.iterdir()
                if path.name.startswith("processing.sqlite3")
            ),
            sidecars_before,
        )
        self.assertEqual(_active_worker_threads(), [])
        self.assertIsNone(service_module.get_existing_processing_service())

        # Read-only query layer: one batch connection for a page of case ids.
        ProcessingQuery = _query_class()
        query = ProcessingQuery(db_path=self.processing_db)
        reader_calls = {"count": 0}
        original_reader = query.storage.reader

        def counting_reader():
            reader_calls["count"] += 1
            return original_reader()

        query.storage.reader = counting_reader
        batch = query.get_case_summaries(["WB-K17", "UNKNOWN", "WB-K17"])
        self.assertEqual(reader_calls["count"], 1)
        self.assertEqual(batch["WB-K17"]["job"]["job_id"], job["job_id"])
        self.assertIsNone(batch["UNKNOWN"]["job"])
        summary = query.get_case_summary("WB-K17")
        self.assertEqual(summary["result"]["revision_id"], tables["revision_id"])
        self.assertEqual(
            query.get_job(job["job_id"])["job"]["job_id"], job["job_id"]
        )
        self.assertEqual(
            query.get_tables("WB-K17")["revision_id"], tables["revision_id"]
        )
        self.assertEqual(_file_digest(self.processing_db), before_digest)

        # Successful export is an audited action (D08): only one new
        # operation_log row, all other table row counts unchanged.
        logs_before_export = _operation_logs(self.processing_db)
        export_response = client.get("/api/cases/WB-K17/export?revision=latest")
        self.assertEqual(export_response.status_code, 200, export_response.text)
        self.assertIn("## 人物关系表", export_response.text)
        after_counts = _table_counts(self.processing_db)
        expected_counts = dict(before_counts)
        expected_counts["operation_log"] = before_counts.get("operation_log", 0) + 1
        self.assertEqual(after_counts, expected_counts)
        logs_after_export = _operation_logs(self.processing_db)
        self.assertEqual(len(logs_after_export), len(logs_before_export) + 1)
        export_log = logs_after_export[-1]
        self.assertEqual(export_log["action"], "case.export")
        self.assertEqual(export_log["actor"], "workbench-user")
        self.assertEqual(export_log["actor_source"], "default")
        self.assertEqual(export_log["target_type"], "case")
        self.assertEqual(export_log["target_id"], "WB-K17")
        self.assertEqual(export_log["case_id"], "WB-K17")
        self.assertIn(tables["revision_id"], export_log["detail_json"])

        # Simulate a read-only file/directory (no write permission): pure
        # reads still work; export is an audited write and is not part of the
        # D16 read-only permission guarantee.
        self.processing_db.chmod(0o444)
        self.root.chmod(0o555)
        try:
            ro_query = ProcessingQuery(db_path=self.processing_db)
            self.assertEqual(
                ro_query.get_case_summary("WB-K17")["result"]["revision_id"],
                tables["revision_id"],
            )
            self.assertEqual(
                ro_query.get_tables("WB-K17")["revision_id"],
                tables["revision_id"],
            )
            self.assertEqual(
                ro_query.get_job(job["job_id"])["job"]["job_id"], job["job_id"]
            )
        finally:
            self.root.chmod(0o755)
            self.processing_db.chmod(0o644)


class LifespanTests(D16TestBase):
    def test_autostart_zero_lifespan_creates_no_processing_db_or_worker(self):
        service_module = _service_module()
        self.assertFalse(self.processing_db.exists())
        app = create_app()
        self.assertFalse(self.processing_db.exists())
        self.assertEqual(_active_worker_threads(), [])
        with TestClient(app) as client:
            self.assertEqual(client.get("/api/cases").status_code, 200)
            self.assertEqual(client.get("/api/cases/WB-K17/overview").status_code, 200)
            self.assertEqual(client.get("/api/jobs/NOPE").status_code, 404)
            self.assertEqual(client.get("/api/cases/WB-K17/tables").status_code, 404)
            self.assertEqual(client.get("/api/cases/WB-K17/export").status_code, 404)
            self.assertFalse(self.processing_db.exists())
            self.assertEqual(_active_worker_threads(), [])
            self.assertIsNone(service_module.get_existing_processing_service())
        self.assertFalse(self.processing_db.exists())
        self.assertEqual(_active_worker_threads(), [])

    def test_autostart_zero_lifespan_cleans_runtime_write_service_singleton(self):
        service_module = _service_module()
        app = create_app()
        with TestClient(app) as client:
            self.assertEqual(client.get("/api/cases").status_code, 200)
            service = service_module.get_processing_service()
            self.assertIsNotNone(service_module.get_existing_processing_service())
            self.assertIsNone(service_module.get_injected_processing_service())
            worker = service.start_worker()
            self.assertTrue(worker.is_alive())
            self.assertEqual(len(_active_worker_threads()), 1)
        self.assertFalse(worker.is_alive())
        self.assertEqual(_active_worker_threads(), [])
        self.assertIsNone(service_module.get_existing_processing_service())

    def test_lifespan_starts_unique_worker_recovers_once_and_stops_on_shutdown(self):
        os.environ["CASE_FACT_PROCESSING_AUTOSTART"] = "1"
        service_module = _service_module()
        ProcessingService = service_module.ProcessingService
        recovery_calls = {"count": 0}
        reconcile_calls = {"count": 0}
        original_recover = ProcessingService._recover_interrupted
        original_reconcile = ProcessingService._startup_reconcile_pending

        def counting_recover(self):
            recovery_calls["count"] += 1
            return original_recover(self)

        def counting_reconcile(self):
            reconcile_calls["count"] += 1
            return original_reconcile(self)

        ProcessingService._recover_interrupted = counting_recover
        ProcessingService._startup_reconcile_pending = counting_reconcile
        self.addCleanup(
            lambda: setattr(
                ProcessingService, "_recover_interrupted", original_recover
            )
        )
        self.addCleanup(
            lambda: setattr(
                ProcessingService, "_startup_reconcile_pending", original_reconcile
            )
        )

        app = create_app()
        self.assertFalse(self.processing_db.exists())
        self.assertEqual(_active_worker_threads(), [])
        self.assertEqual(recovery_calls["count"], 0)

        with TestClient(app) as client:
            service = service_module.get_existing_processing_service()
            self.assertIsNotNone(service)
            worker = service._worker_thread
            self.assertIsNotNone(worker)
            self.assertTrue(worker.is_alive())
            self.assertEqual(len(_active_worker_threads()), 1)
            self.assertEqual(recovery_calls["count"], 1)
            self.assertEqual(reconcile_calls["count"], 1)
            self.assertTrue(self.processing_db.is_file())
            self.assertEqual(client.get("/api/cases/WB-K17/overview").status_code, 200)
            self.assertEqual(len(_active_worker_threads()), 1)
            self.assertEqual(recovery_calls["count"], 1)

        self.assertFalse(worker.is_alive())
        self.assertEqual(_active_worker_threads(), [])
        self.assertIsNone(service_module.get_existing_processing_service())


class ImportIsolationTests(unittest.TestCase):
    def test_clean_copy_imports_do_not_create_default_var_data_or_cache_files(self):
        with tempfile.TemporaryDirectory(prefix="workbench-import-isolation-") as tmp:
            tmp_path = Path(tmp)
            copy_root = tmp_path / "workbench"
            shutil.copytree(
                ROOT,
                copy_root,
                ignore=shutil.ignore_patterns(
                    "__pycache__",
                    "*.pyc",
                    "*.sqlite",
                    "*.sqlite3",
                    "*.sqlite3-*",
                    "var",
                    "data",
                    "*.log",
                ),
            )
            env = {
                key: value
                for key, value in os.environ.items()
                if not key.startswith(("WORKBENCH_", "CASE_FACT_"))
            }
            env["PYTHONDONTWRITEBYTECODE"] = "1"
            env["TMPDIR"] = str(tmp_path / "tmp")
            Path(env["TMPDIR"]).mkdir()
            scripts = [
                (
                    "app_main",
                    "import sys; sys.path.insert(0, %r); import app.main"
                    % str(copy_root),
                ),
                (
                    "test_integration_and_modules",
                    "import sys; sys.path[:0] = [%r, %r]; "
                    "import test_integration; "
                    "import test_processing, test_config, test_reconcile, "
                    "test_state_machine, test_review_permissions, test_queue, "
                    "test_budget_idempotency, test_identity, test_ui_static; "
                    "import test_cases; test_cases.tearDownModule(); "
                    "test_integration.tearDownModule()"
                    % (str(copy_root), str(copy_root / "tests")),
                ),
            ]
            for label, script in scripts:
                completed = subprocess.run(
                    [sys.executable, "-c", script],
                    cwd=str(tmp_path),
                    env=env,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    text=True,
                )
                self.assertEqual(
                    completed.returncode,
                    0,
                    "%s failed: %s" % (label, completed.stderr),
                )
                self.assertFalse((copy_root / "var").exists(), label)
                self.assertFalse((copy_root / "data").exists(), label)
                self.assertEqual(_sqlite_files(copy_root), [], label)
                leaked = [
                    str(path.relative_to(copy_root))
                    for path in copy_root.rglob("*")
                    if path.name == "__pycache__"
                    or path.suffix in (".pyc", ".log")
                    or ".sqlite3" in path.name
                ]
                self.assertEqual(leaked, [], label)

    def test_repository_has_no_residual_processing_sqlite(self):
        self.assertFalse(
            (ROOT / "data" / "processing.sqlite3").exists(),
            "repository must not retain data/processing.sqlite3",
        )


if __name__ == "__main__":
    unittest.main()
