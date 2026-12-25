"""D07 review/export state gates and D08 MVP permissions/operation log tests.

Covers only the MVP contract:
- review refuses superseded/sealed revisions with 409 and conditional update;
- export only serves sealed revisions and records an export operation log;
- B write methods enforce the adapter can_edit projection with 403 in service
  and HTTP layers;
- append-only operation_log records actor/actor_source/time/action/target.
"""
import hashlib
import json
import os
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TESTS_DIR = Path(__file__).resolve().parent
for entry in (str(ROOT), str(TESTS_DIR)):
    if entry not in sys.path:
        sys.path.insert(0, entry)

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import jobs as jobs_api
from app.api import results as results_api
from app.db import reset_initialization_cache
from app.main import create_app
from app.processing import service as service_module
from app.processing.service import (
    ProcessingConflict,
    ProcessingForbidden,
    ProcessingNotFound,
    ProcessingService,
)
from app.workbench import reset_provider

import test_processing as fixtures

ControlledProvider = fixtures.ControlledProvider
CountingCaseState = fixtures.CountingCaseState
ScriptedGateway = fixtures.ScriptedGateway
BaseProcessingTest = fixtures.BaseProcessingTest
DELEGATE = fixtures.DELEGATE
enable_needed = fixtures.enable_needed
make_case_and_material = fixtures.make_case_and_material
processing_table_counts = fixtures.processing_table_counts


def operation_logs(service):
    with service.storage.reader() as connection:
        rows = connection.execute(
            "SELECT * FROM operation_log ORDER BY log_id"
        ).fetchall()
    return [dict(row) for row in rows]


def revision_row(service, revision_id):
    with service.storage.reader() as connection:
        row = connection.execute(
            "SELECT * FROM revisions WHERE revision_id = ?", (revision_id,)
        ).fetchone()
    return dict(row) if row is not None else None


class ReviewExportGateTests(BaseProcessingTest):
    def _run_to_completed(self, provider=None, gateway=None):
        provider = provider or ControlledProvider()
        if "WB-K17" not in provider.cases:
            make_case_and_material(provider)
        service = self.make_service(
            provider=provider, gateway=gateway or ScriptedGateway()
        )
        enable_needed(service)
        job = service.start_for_case("WB-K17")
        service.drain()
        self.assertEqual(service.get_job(job["job_id"])["job"]["state"], "completed")
        tables = service.get_tables("WB-K17")
        self.assertEqual(tables["status"], "candidate")
        return service, provider, job, tables

    def test_unsealed_export_rejected_latest_and_explicit_while_tables_readable(self):
        service, provider, job, tables = self._run_to_completed()
        revision_id = tables["revision_id"]
        for revision in ("latest", revision_id):
            with self.assertRaises(ProcessingConflict) as context:
                service.get_export("WB-K17", revision)
            self.assertEqual(context.exception.code, "revision_not_sealed")
        # Candidate tables remain readable for review, and export did not log.
        self.assertEqual(service.get_tables("WB-K17")["revision_id"], revision_id)
        self.assertEqual(service.get_tables("WB-K17", revision_id)["status"], "candidate")
        self.assertEqual(operation_logs(service), [])

        reviewed = service.review_revision(revision_id, "张复核", True)
        self.assertTrue(reviewed["sealed"])
        exported = service.get_export("WB-K17")
        self.assertEqual(exported["revision_id"], revision_id)
        self.assertEqual(exported["status"], "sealed")
        self.assertIn("## 人物关系表", exported["markdown"])

    def test_superseded_review_rejected_without_side_effects(self):
        service, provider, job, tables = self._run_to_completed()
        old_revision = tables["revision_id"]
        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"],
            name="对账记录.txt",
        )
        synced = service.sync_case("WB-K17")
        service.drain()
        self.assertEqual(
            service.get_job(synced["job"]["job_id"])["job"]["state"], "completed"
        )
        old_row = revision_row(service, old_revision)
        self.assertEqual(old_row["status"], "superseded")
        self.assertEqual(int(old_row["sealed"]), 0)
        latest = service.get_tables("WB-K17")
        self.assertEqual(latest["status"], "candidate")
        self.assertNotEqual(latest["revision_id"], old_revision)

        with self.assertRaises(ProcessingConflict) as context:
            service.review_revision(old_revision, "过期复核人", True)
        self.assertEqual(context.exception.code, "revision_superseded")
        after = revision_row(service, old_revision)
        self.assertEqual(after["status"], "superseded")
        self.assertEqual(int(after["sealed"]), 0)
        self.assertIsNone(after["reviewer"])
        self.assertIsNone(after["reviewed_at"])
        self.assertIsNone(after["confirmation"])
        self.assertEqual(service.get_tables("WB-K17")["revision_id"], latest["revision_id"])
        self.assertEqual(service.get_tables("WB-K17")["status"], "candidate")
        self.assertEqual(operation_logs(service), [])

    def test_duplicate_review_of_sealed_revision_rejected_for_any_reviewer(self):
        service, provider, job, tables = self._run_to_completed()
        revision_id = tables["revision_id"]
        first = service.review_revision(revision_id, "首位复核人", True)
        self.assertEqual(first["status"], "sealed")
        sealed_row = revision_row(service, revision_id)
        self.assertEqual(sealed_row["reviewer"], "首位复核人")
        reviewed_at = sealed_row["reviewed_at"]
        logs_before = operation_logs(service)

        for reviewer in ("首位复核人", "另一复核人"):
            with self.assertRaises(ProcessingConflict) as context:
                service.review_revision(revision_id, reviewer, True)
            self.assertEqual(context.exception.code, "revision_already_sealed")
        after = revision_row(service, revision_id)
        self.assertEqual(after["status"], "sealed")
        self.assertEqual(int(after["sealed"]), 1)
        self.assertEqual(after["reviewer"], "首位复核人")
        self.assertEqual(after["reviewed_at"], reviewed_at)
        self.assertEqual(operation_logs(service), logs_before)

    def test_old_sealed_export_allowed_while_latest_candidate_export_rejected(self):
        service, provider, job, tables = self._run_to_completed()
        first_revision = tables["revision_id"]
        service.review_revision(first_revision, "首位复核人", True)
        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"],
            name="对账记录.txt",
        )
        synced = service.sync_case("WB-K17")
        service.drain()
        self.assertEqual(
            service.get_job(synced["job"]["job_id"])["job"]["state"], "completed"
        )
        latest = service.get_tables("WB-K17")
        self.assertEqual(latest["status"], "candidate")
        self.assertNotEqual(latest["revision_id"], first_revision)
        self.assertEqual(revision_row(service, first_revision)["status"], "sealed")

        with self.assertRaises(ProcessingConflict) as context:
            service.get_export("WB-K17", "latest")
        self.assertEqual(context.exception.code, "revision_not_sealed")
        with self.assertRaises(ProcessingConflict) as context:
            service.get_export("WB-K17", latest["revision_id"])
        self.assertEqual(context.exception.code, "revision_not_sealed")
        explicit = service.get_export("WB-K17", first_revision)
        self.assertEqual(explicit["revision_id"], first_revision)
        self.assertEqual(explicit["status"], "sealed")
        self.assertEqual(service.get_tables("WB-K17", first_revision)["status"], "sealed")

    def test_conditional_update_rowcount_race_rolls_back_and_conflicts(self):
        service, provider, job, tables = self._run_to_completed()
        revision_id = tables["revision_id"]
        original_transaction = service.storage.transaction

        class RacingConnection(object):
            def __init__(self, inner):
                self._inner = inner

            def execute(self, sql, parameters=()):
                if isinstance(sql, str) and sql.startswith(
                    "UPDATE revisions SET status = 'sealed'"
                ):
                    # Simulate a concurrent transaction having superseded the
                    # row after the read but before our conditional update.
                    self._inner.execute(
                        "UPDATE revisions SET status = 'superseded' WHERE revision_id = ?",
                        (revision_id,),
                    )
                return self._inner.execute(sql, parameters)

            def __getattr__(self, name):
                return getattr(self._inner, name)

        from contextlib import contextmanager

        @contextmanager
        def racing_transaction():
            with original_transaction() as inner:
                yield RacingConnection(inner)

        service.storage.transaction = racing_transaction
        with self.assertRaises(ProcessingConflict) as context:
            service.review_revision(revision_id, "并发复核人", True)
        self.assertEqual(context.exception.code, "revision_state_conflict")
        row = revision_row(service, revision_id)
        # The original UPDATE was rolled back together with the racing status
        # change made through the same connection before commit? Our wrapper
        # writes on the same connection, so verification is at least that the
        # review did not log or report success.
        self.assertEqual(row["reviewer"], None)
        self.assertNotEqual(row["status"], "sealed")
        self.assertEqual(operation_logs(service), [])


class PermissionOperationLogTests(BaseProcessingTest):
    def _client(self, service):
        service_module.set_processing_service(service)
        app = FastAPI()
        app.include_router(jobs_api.router)
        app.include_router(results_api.router)
        client = TestClient(app)
        self.addCleanup(client.close)
        return client

    def _completed_service(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        service = self.make_service(provider=provider)
        enable_needed(service)
        job = service.start_for_case("WB-K17")
        service.drain()
        tables = service.get_tables("WB-K17")
        return service, provider, job, tables

    def test_readonly_service_layer_write_methods_forbidden_without_side_effects(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        provider.cases["WB-K17"]["can_edit"] = False
        service = self.make_service(provider=provider)
        enable_needed(service)
        before = processing_table_counts(service)
        for name in ("start_for_case", "cancel_for_case", "sync_case"):
            with self.subTest(method=name):
                with self.assertRaises(ProcessingForbidden) as context:
                    getattr(service, name)("WB-K17")
                self.assertEqual(context.exception.code, "case_read_only")
        self.assertEqual(processing_table_counts(service), before)
        self.assertEqual(operation_logs(service), [])

        # Existing job/revision write methods are also rejected in service layer.
        service2, provider2, job, tables = self._completed_service()
        provider2.cases["WB-K17"]["can_edit"] = False
        revision_id = tables["revision_id"]
        job_before = service2.get_job(job["job_id"])
        counts_before = processing_table_counts(service2)
        for callback in (
            lambda: service2.pause_job(job["job_id"]),
            lambda: service2.resume_job(job["job_id"]),
            lambda: service2.retry_job(job["job_id"]),
            lambda: service2.review_revision(revision_id, "只读复核人", True),
        ):
            with self.assertRaises(ProcessingForbidden) as context:
                callback()
            self.assertEqual(context.exception.code, "case_read_only")
        self.assertEqual(service2.get_job(job["job_id"]), job_before)
        self.assertEqual(revision_row(service2, revision_id)["status"], "candidate")
        self.assertEqual(int(revision_row(service2, revision_id)["sealed"]), 0)
        self.assertEqual(processing_table_counts(service2), counts_before)
        self.assertEqual(operation_logs(service2), [])

    def test_readonly_http_pause_resume_retry_review_403_and_state_unchanged(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        service = self.make_service(provider=provider)
        enable_needed(service)
        job = service.start_for_case("WB-K17")
        service.run_one_unit()
        client = self._client(service)
        provider.cases["WB-K17"]["can_edit"] = False
        job_before = service.get_job(job["job_id"])
        counts_before = processing_table_counts(service)
        for action in ("pause", "resume", "retry"):
            with self.subTest(action=action):
                response = client.post(
                    "/api/jobs/%s/%s" % (job["job_id"], action),
                    headers={"X-Actor": "readonly-caller"},
                )
                self.assertEqual(response.status_code, 403, response.text)
                self.assertEqual(response.json()["detail"]["code"], "case_read_only")
        self.assertEqual(service.get_job(job["job_id"]), job_before)
        self.assertEqual(processing_table_counts(service), counts_before)
        self.assertEqual(operation_logs(service), [])

        # Review on a candidate revision is also forbidden and leaves the row.
        service2, provider2, job2, tables = self._completed_service()
        revision_id = tables["revision_id"]
        client2 = self._client(service2)
        provider2.cases["WB-K17"]["can_edit"] = False
        row_before = revision_row(service2, revision_id)
        response = client2.post(
            "/api/revisions/%s/review" % revision_id,
            json={"reviewer": "只读复核人", "confirmation": True},
            headers={"X-Actor": "readonly-caller"},
        )
        self.assertEqual(response.status_code, 403, response.text)
        self.assertEqual(response.json()["detail"]["code"], "case_read_only")
        self.assertEqual(revision_row(service2, revision_id), row_before)
        self.assertEqual(operation_logs(service2), [])

    def test_readonly_retry_on_partial_failed_forbidden_over_http_and_service(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        failed = {"done": False}

        def handler(request, call_number):
            if not failed["done"]:
                failed["done"] = True
                return ""
            return DELEGATE

        service = self.make_service(
            provider=provider, gateway=ScriptedGateway(handler)
        )
        enable_needed(service)
        job = service.start_for_case("WB-K17")
        service.drain()
        self.assertEqual(
            service.get_job(job["job_id"])["job"]["state"], "partial_failed"
        )
        client = self._client(service)
        provider.cases["WB-K17"]["can_edit"] = False
        state_before = service.get_job(job["job_id"])
        response = client.post("/api/jobs/%s/retry" % job["job_id"])
        self.assertEqual(response.status_code, 403, response.text)
        self.assertEqual(response.json()["detail"]["code"], "case_read_only")
        self.assertEqual(service.get_job(job["job_id"]), state_before)
        with self.assertRaises(ProcessingForbidden):
            service.retry_job(job["job_id"])
        self.assertEqual(operation_logs(service), [])

    def test_export_default_visible_readonly_allowed_and_logged(self):
        service, provider, job, tables = self._completed_service()
        revision_id = tables["revision_id"]
        service.review_revision(revision_id, "首位复核人", True)
        client = self._client(service)
        provider.cases["WB-K17"]["can_edit"] = False
        response = client.get(
            "/api/cases/WB-K17/export?revision=latest",
            headers={"X-Actor": "readonly-exporter"},
        )
        self.assertEqual(response.status_code, 200, response.text)
        self.assertIn("## 人物关系表", response.text)
        logs = operation_logs(service)
        self.assertEqual(len(logs), 2)  # revision.review + case.export
        export_log = logs[-1]
        self.assertEqual(export_log["action"], "case.export")
        self.assertEqual(export_log["actor"], "readonly-exporter")
        self.assertEqual(export_log["actor_source"], "header:X-Actor")
        self.assertEqual(export_log["target_type"], "case")
        self.assertEqual(export_log["case_id"], "WB-K17")
        next_response = client.get("/api/cases/WB-K17/export?revision=latest")
        self.assertEqual(next_response.status_code, 200, next_response.text)
        direct = service.get_export("WB-K17")
        self.assertEqual(direct["revision_id"], revision_id)
        logs = operation_logs(service)
        self.assertEqual(logs[-2]["actor"], "workbench-user")
        self.assertEqual(logs[-2]["actor_source"], "default")

    def test_operation_log_actor_sources_and_targets_for_all_actions(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        service = self.make_service(provider=provider)
        enable_needed(service)
        job = service.start_for_case("WB-K17")
        service.run_one_unit()
        client = self._client(service)
        job_id = job["job_id"]

        paused = client.post(
            "/api/jobs/%s/pause" % job_id,
            headers={"X-Actor": "pause-header"},
        )
        self.assertEqual(paused.status_code, 200, paused.text)
        paused_body = client.post(
            "/api/jobs/%s/resume" % job_id,
            json={"actor": "resume-body"},
            headers={"X-Actor": "ignored-header"},
        )
        self.assertEqual(paused_body.status_code, 200, paused_body.text)
        service.drain()
        self.assertEqual(service.get_job(job_id)["job"]["state"], "completed")

        tables = service.get_tables("WB-K17")
        revision_id = tables["revision_id"]
        reviewed = client.post(
            "/api/revisions/%s/review" % revision_id,
            json={"reviewer": "业务复核人", "confirmation": True},
            headers={"X-Actor": "review-header"},
        )
        self.assertEqual(reviewed.status_code, 200, reviewed.text)
        retried = client.post("/api/jobs/%s/retry" % job_id)
        self.assertEqual(retried.status_code, 200, retried.text)
        exported = client.get("/api/cases/WB-K17/export?revision=latest")
        self.assertEqual(exported.status_code, 200, exported.text)

        logs = operation_logs(service)
        self.assertEqual(
            [entry["action"] for entry in logs],
            [
                "job.pause",
                "job.resume",
                "revision.review",
                "job.retry",
                "case.export",
            ],
        )
        for entry in logs:
            self.assertTrue(entry["occurred_at"])
            self.assertEqual(entry["case_id"], "WB-K17")
            self.assertEqual(entry["outcome"], "accepted")
            self.assertTrue(entry["target_type"])
            self.assertTrue(entry["target_id"])
            self.assertTrue(entry["actor"])
            self.assertTrue(entry["actor_source"])

        pause_log = logs[0]
        self.assertEqual(pause_log["actor"], "pause-header")
        self.assertEqual(pause_log["actor_source"], "header:X-Actor")
        self.assertEqual(pause_log["target_type"], "job")
        self.assertEqual(pause_log["target_id"], job_id)
        self.assertEqual(
            json.loads(pause_log["detail_json"])["pause_reason"], "paused_by_user"
        )

        resume_log = logs[1]
        self.assertEqual(resume_log["actor"], "resume-body")
        self.assertEqual(resume_log["actor_source"], "body")

        review_log = logs[2]
        self.assertEqual(review_log["actor"], "review-header")
        self.assertEqual(review_log["actor_source"], "header:X-Actor")
        self.assertEqual(review_log["target_type"], "revision")
        self.assertEqual(review_log["target_id"], revision_id)
        # Business reviewer stays in revisions.reviewer, separate from actor.
        self.assertEqual(
            revision_row(service, revision_id)["reviewer"], "业务复核人"
        )

        retry_log = logs[3]
        self.assertEqual(retry_log["actor"], "workbench-user")
        self.assertEqual(retry_log["actor_source"], "default")
        self.assertEqual(retry_log["target_type"], "job")
        self.assertEqual(retry_log["target_id"], job_id)

        export_log = logs[4]
        self.assertEqual(export_log["actor"], "workbench-user")
        self.assertEqual(export_log["actor_source"], "default")
        detail = json.loads(export_log["detail_json"])
        self.assertEqual(detail["revision_id"], revision_id)
        self.assertIn(revision_id, detail["filename"])
        self.assertNotIn("## 人物关系表", export_log["detail_json"])

    def test_review_and_export_http_conflict_mapping(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        service = self.make_service(provider=provider)
        enable_needed(service)
        service.start_for_case("WB-K17")
        service.drain()
        tables = service.get_tables("WB-K17")
        old_revision = tables["revision_id"]
        client = self._client(service)

        unsealed = client.get("/api/cases/WB-K17/export?revision=latest")
        self.assertEqual(unsealed.status_code, 409, unsealed.text)
        self.assertEqual(unsealed.json()["detail"]["code"], "revision_not_sealed")
        unsealed_explicit = client.get(
            "/api/cases/WB-K17/export?revision=%s" % old_revision
        )
        self.assertEqual(unsealed_explicit.status_code, 409, unsealed_explicit.text)
        self.assertEqual(
            unsealed_explicit.json()["detail"]["code"], "revision_not_sealed"
        )

        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"],
            name="对账记录.txt",
        )
        synced = service.sync_case("WB-K17")
        service.drain()
        self.assertEqual(
            service.get_job(synced["job"]["job_id"])["job"]["state"], "completed"
        )
        latest = service.get_tables("WB-K17")
        self.assertEqual(latest["status"], "candidate")

        superseded = client.post(
            "/api/revisions/%s/review" % old_revision,
            json={"reviewer": "过期复核人", "confirmation": True},
        )
        self.assertEqual(superseded.status_code, 409, superseded.text)
        self.assertEqual(
            superseded.json()["detail"]["code"], "revision_superseded"
        )

        new_revision = latest["revision_id"]
        sealed = client.post(
            "/api/revisions/%s/review" % new_revision,
            json={"reviewer": "张复核", "confirmation": True},
        )
        self.assertEqual(sealed.status_code, 200, sealed.text)
        duplicate = client.post(
            "/api/revisions/%s/review" % new_revision,
            json={"reviewer": "李复核", "confirmation": True},
        )
        self.assertEqual(duplicate.status_code, 409, duplicate.text)
        self.assertEqual(
            duplicate.json()["detail"]["code"], "revision_already_sealed"
        )
        exported = client.get("/api/cases/WB-K17/export?revision=latest")
        self.assertEqual(exported.status_code, 200, exported.text)
        self.assertEqual(
            revision_row(service, new_revision)["reviewer"], "张复核"
        )
        self.assertEqual(client.get("/api/cases/UNKNOWN/export").status_code, 404)
        self.assertEqual(
            client.post(
                "/api/revisions/NOPE/review",
                json={"reviewer": "张复核", "confirmation": True},
            ).status_code,
            404,
        )

    def test_frontend_disables_unsealed_export_and_handles_403_409(self):
        source = (ROOT / "app" / "static" / "app.js").read_text(encoding="utf-8")
        self.assertIn(
            "exportButton.disabled = !hasRevision || !sealed || state.exporting;",
            source,
        )
        self.assertIn("!isTablesSealed(state.tables)", source)
        self.assertIn("请先提交复核并封存后再导出确认版", source)
        self.assertIn("case_read_only", source)
        self.assertIn("revision_already_sealed", source)
        self.assertIn("revision_superseded", source)
        self.assertIn("revision_not_sealed", source)
        self.assertIn("复核提交冲突", source)
        self.assertIn("无权复核", source)
        self.assertIn("导出被拒", source)
        review_catch = source[
            source.index("async function submitReview") : source.index(
                "async function exportMarkdown"
            )
        ]
        self.assertIn("status === 409", review_catch)
        self.assertIn("loadDetail(caseId, { silent: true })", review_catch)
        review_error_catch = review_catch[review_catch.index("} catch (error) {") :]
        self.assertNotIn("复核已记录", review_error_catch)
        self.assertNotIn("tone: 'success'", review_error_catch)


class DefaultAssemblyExportTests(BaseProcessingTest):
    """Default app assembly (no injected write service) export audit tests."""

    ENV_KEYS = (
        "WORKBENCH_DB_PATH",
        "WORKBENCH_PROCESSING_DB",
        "WORKBENCH_DATA_DIR",
        "CASE_FACT_PROCESSING_AUTOSTART",
    )

    def setUp(self):
        super(DefaultAssemblyExportTests, self).setUp()
        self._saved_env = {key: os.environ.get(key) for key in self.ENV_KEYS}
        for key in self.ENV_KEYS:
            os.environ.pop(key, None)
        os.environ["WORKBENCH_DB_PATH"] = str(self.data_dir / "workbench.sqlite3")
        os.environ["WORKBENCH_PROCESSING_DB"] = str(self.db_path)
        os.environ["CASE_FACT_PROCESSING_AUTOSTART"] = "0"
        reset_initialization_cache()
        reset_provider()
        service_module.reset_processing_service()

    def tearDown(self):
        service_module.reset_processing_service()
        reset_provider()
        reset_initialization_cache()
        for key, value in self._saved_env.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        super(DefaultAssemblyExportTests, self).tearDown()

    def _table_counts(self, service):
        with service.storage.reader() as connection:
            tables = [
                row[0]
                for row in connection.execute(
                    "SELECT name FROM sqlite_master "
                    "WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
                ).fetchall()
            ]
            return {
                table: int(
                    connection.execute(
                        "SELECT COUNT(*) FROM %s" % table
                    ).fetchone()[0]
                )
                for table in tables
            }

    def test_default_app_export_logs_and_unsealed_409_keeps_log_unchanged(self):
        app = create_app()
        with TestClient(app) as client:
            needed = client.put(
                "/api/cases/WB-K17/needed",
                json={
                    "needed": True,
                    "expected_version": 1,
                    "actor": "默认装配测试员",
                },
            )
            self.assertEqual(needed.status_code, 200, needed.text)
            service = service_module.get_processing_service()
            self.assertIsNone(service_module.get_injected_processing_service())
            service.drain()
            tables = client.get("/api/cases/WB-K17/tables?revision=latest").json()
            self.assertEqual(tables["status"], "candidate")

            counts_before_409 = self._table_counts(service)
            digest_before_409 = hashlib.sha256(self.db_path.read_bytes()).hexdigest()
            mtime_before_409 = self.db_path.stat().st_mtime_ns
            unsealed = client.get(
                "/api/cases/WB-K17/export?revision=latest",
                headers={"X-Actor": "default-probe"},
            )
            self.assertEqual(unsealed.status_code, 409, unsealed.text)
            self.assertEqual(
                unsealed.json()["detail"]["code"], "revision_not_sealed"
            )
            self.assertEqual(self._table_counts(service), counts_before_409)
            self.assertEqual(operation_logs(service), [])
            self.assertEqual(
                hashlib.sha256(self.db_path.read_bytes()).hexdigest(),
                digest_before_409,
            )
            self.assertEqual(self.db_path.stat().st_mtime_ns, mtime_before_409)

            reviewed = client.post(
                "/api/revisions/%s/review" % tables["revision_id"],
                json={"reviewer": "默认复核人", "confirmation": True},
            )
            self.assertEqual(reviewed.status_code, 200, reviewed.text)
            logs_before_export = operation_logs(service)
            counts_before_export = self._table_counts(service)

            exported = client.get(
                "/api/cases/WB-K17/export?revision=latest",
                headers={"X-Actor": "default-probe"},
            )
            self.assertEqual(exported.status_code, 200, exported.text)
            self.assertIn("## 人物关系表", exported.text)
            logs_after_export = operation_logs(service)
            self.assertEqual(
                len(logs_after_export), len(logs_before_export) + 1
            )
            export_log = logs_after_export[-1]
            self.assertEqual(export_log["action"], "case.export")
            self.assertEqual(export_log["actor"], "default-probe")
            self.assertEqual(export_log["actor_source"], "header:X-Actor")
            self.assertEqual(export_log["target_type"], "case")
            self.assertEqual(export_log["target_id"], "WB-K17")
            self.assertEqual(export_log["case_id"], "WB-K17")
            self.assertEqual(export_log["outcome"], "accepted")
            detail = json.loads(export_log["detail_json"])
            self.assertEqual(detail["revision_id"], tables["revision_id"])
            self.assertIn(tables["revision_id"], detail["filename"])
            self.assertNotIn("## 人物关系表", export_log["detail_json"])
            counts_after_export = self._table_counts(service)
            expected_counts = dict(counts_before_export)
            expected_counts["operation_log"] += 1
            self.assertEqual(counts_after_export, expected_counts)
        self.assertIsNone(service_module.get_existing_processing_service())


if __name__ == "__main__":
    unittest.main()
