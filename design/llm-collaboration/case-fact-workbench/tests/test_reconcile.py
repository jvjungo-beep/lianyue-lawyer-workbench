"""D06 minimal consistency tests: same-db binding, applied progress, reconcile.

Covers failure injection (binding/processing snapshot/cancel/resume), startup
reconciliation after crash windows, idempotent replay, and two ProcessingService
instances with out-of-order delayed reconciliation.  Uses only temporary SQLite
databases and the synthetic fixture provider.
"""
from __future__ import annotations

import importlib
import os
import sqlite3
import tempfile
import unittest
from pathlib import Path

from fastapi.testclient import TestClient

from app import db as app_db
from app.case_state import CaseStateVersionConflict, get_case_state
from app.db import reset_initialization_cache
from app.main import create_app
from app.workbench import get_provider, reset_provider

ROOT = Path(__file__).resolve().parents[1]


def _service_module():
    # Import lazily so other test modules that temporarily inject/pop
    # app.processing.service cannot leave us with a stale module reference.
    return importlib.import_module("app.processing.service")


class ReconcileTestBase(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory(prefix="workbench-reconcile-")
        self.workbench_db = os.path.join(self.temp_dir.name, "workbench.sqlite3")
        self.processing_db = os.path.join(self.temp_dir.name, "processing.sqlite3")
        self._saved_env = {
            key: os.environ.get(key)
            for key in (
                "WORKBENCH_DB_PATH",
                "CASE_FACT_PROCESSING_DB",
                "CASE_FACT_PROCESSING_AUTOSTART",
            )
        }
        os.environ["WORKBENCH_DB_PATH"] = self.workbench_db
        os.environ["CASE_FACT_PROCESSING_DB"] = self.processing_db
        os.environ["CASE_FACT_PROCESSING_AUTOSTART"] = "0"
        reset_initialization_cache()
        reset_provider()
        _service_module().reset_processing_service()
        self.app = create_app()
        self.client = TestClient(self.app, raise_server_exceptions=False)
        self.services = []

    def tearDown(self):
        self.client.close()
        for service in reversed(self.services):
            try:
                service.shutdown()
            except Exception:
                pass
        _service_module().reset_processing_service()
        reset_provider()
        reset_initialization_cache()
        for key, value in self._saved_env.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        self.temp_dir.cleanup()

    def make_service(self, register=True):
        service_module = _service_module()
        service = service_module.ProcessingService(
            db_path=self.processing_db,
            provider=get_provider(),
            case_state=get_case_state(),
            start_worker=False,
        )
        self.services.append(service)
        if register:
            service_module.set_processing_service(service)
        return service

    def processing_counts(self, service):
        with service.storage.reader() as connection:
            return {
                table: int(
                    connection.execute(
                        "SELECT COUNT(*) FROM %s" % table
                    ).fetchone()[0]
                )
                for table in (
                    "snapshots",
                    "jobs",
                    "units",
                    "model_tasks",
                    "revisions",
                )
            }

    def binding_count(self, case_id="WB-K17"):
        connection = app_db.connect()
        try:
            return int(
                connection.execute(
                    "SELECT COUNT(*) FROM case_bindings WHERE workbench_case_id = ?",
                    (case_id,),
                ).fetchone()[0]
            )
        finally:
            connection.close()

    def job_row(self, service, job_id):
        with service.storage.reader() as connection:
            row = connection.execute(
                "SELECT * FROM jobs WHERE job_id = ?", (job_id,)
            ).fetchone()
        return dict(row) if row is not None else None

    def put_needed(self, needed, expected_version, case_id="WB-K17"):
        return self.client.put(
            "/api/cases/%s/needed" % case_id,
            json={
                "needed": needed,
                "expected_version": expected_version,
                "actor": "D06测试员",
            },
        )


class D06ReconcileTests(ReconcileTestBase):
    def test_binding_and_needed_are_atomic_in_one_transaction(self):
        service = self.make_service()
        state = get_case_state()
        connection = app_db.connect()
        try:
            connection.execute(
                """
                CREATE TRIGGER inject_binding_failure
                BEFORE INSERT ON case_bindings
                WHEN NEW.workbench_case_id = 'WB-K17'
                BEGIN
                    SELECT RAISE(ABORT, 'injected binding failure');
                END;
                """
            )
        finally:
            connection.close()

        failed = self.put_needed(True, 1)
        self.assertEqual(failed.status_code, 500, failed.text)
        current = state.get_needed("WB-K17")
        self.assertFalse(current["needed"])
        self.assertEqual(current["state_version"], 1)
        self.assertIsNone(state.get_binding("WB-K17"))
        self.assertEqual(self.binding_count(), 0)
        counts = self.processing_counts(service)
        self.assertEqual(counts["snapshots"], 0)
        self.assertEqual(counts["jobs"], 0)

        connection = app_db.connect()
        try:
            connection.execute("DROP TRIGGER inject_binding_failure")
        finally:
            connection.close()

        retried = self.put_needed(True, 1)
        self.assertEqual(retried.status_code, 200, retried.text)
        payload = retried.json()
        self.assertEqual(payload["needed"]["state_version"], 2)
        self.assertEqual(payload["needed"]["applied_version"], 2)
        self.assertFalse(payload["needed"]["apply_pending"])
        self.assertIsNotNone(payload["job"])
        self.assertIsNotNone(state.get_binding("WB-K17"))
        self.assertEqual(self.binding_count(), 1)
        counts = self.processing_counts(service)
        self.assertEqual(counts["snapshots"], 1)
        self.assertEqual(counts["jobs"], 1)

    def test_processing_failure_returns_pending_then_startup_reconcile_is_idempotent(self):
        service = self.make_service()
        state = get_case_state()
        original_create = service._create_snapshot_and_job_tx

        def injected_failure(*args, **kwargs):
            raise sqlite3.OperationalError("injected snapshot transaction failure")

        service._create_snapshot_and_job_tx = injected_failure
        response = self.put_needed(True, 1)
        self.assertEqual(response.status_code, 200, response.text)
        payload = response.json()
        self.assertIs(payload.get("processing_synced"), False)
        self.assertIn("warning", payload)
        needed = payload["needed"]
        self.assertTrue(needed["needed"])
        self.assertEqual(needed["state_version"], 2)
        self.assertLess(needed["applied_version"], 2)
        self.assertIn("injected snapshot", needed["apply_error"])
        self.assertTrue(needed["apply_pending"])
        self.assertIsNotNone(state.get_binding("WB-K17"))
        counts = self.processing_counts(service)
        self.assertEqual(counts["snapshots"], 0)
        self.assertEqual(counts["jobs"], 0)

        conflict = self.put_needed(True, 1)
        self.assertEqual(conflict.status_code, 409, conflict.text)
        self.assertEqual(conflict.json()["detail"]["code"], "state_version_conflict")
        self.assertEqual(conflict.json()["detail"]["current"]["state_version"], 2)

        service._create_snapshot_and_job_tx = original_create
        # Recreating the service mirrors a restart: startup scan reconciles the
        # persisted pending row without any client re-submitting the request.
        restarted = self.make_service()
        needed = state.get_needed("WB-K17")
        self.assertEqual(needed["state_version"], 2)
        self.assertEqual(needed["applied_version"], 2)
        self.assertIsNone(needed["apply_error"])
        self.assertFalse(needed["apply_pending"])
        counts = self.processing_counts(restarted)
        self.assertEqual(counts["snapshots"], 1)
        self.assertEqual(counts["jobs"], 1)
        job = restarted.get_latest_job_for_case("WB-K17")
        self.assertEqual(job["state"], "queued")
        self.assertEqual(self.binding_count(), 1)

        first_reconcile = restarted.reconcile_case("WB-K17")
        second_reconcile = restarted.reconcile_case("WB-K17")
        self.assertTrue(first_reconcile["processing_synced"])
        self.assertTrue(second_reconcile["processing_synced"])
        self.assertEqual(first_reconcile["job"]["job_id"], job["job_id"])
        self.assertEqual(second_reconcile["job"]["job_id"], job["job_id"])
        self.assertEqual(self.processing_counts(restarted), counts)
        self.assertEqual(state.get_needed("WB-K17")["state_version"], 2)
        self.assertEqual(state.get_needed("WB-K17")["applied_version"], 2)

        stale_retry = self.put_needed(True, 1)
        self.assertEqual(stale_retry.status_code, 409, stale_retry.text)
        self.assertEqual(
            stale_retry.json()["detail"]["current"]["state_version"], 2
        )

    def test_cancel_failure_stays_pending_then_reconcile_pauses_job(self):
        service = self.make_service()
        state = get_case_state()
        created = self.put_needed(True, 1)
        self.assertEqual(created.status_code, 200, created.text)
        job = created.json()["job"]
        self.assertEqual(job["state"], "queued")

        original_cancel = service.cancel_for_case

        def injected_cancel_failure(case_id):
            raise sqlite3.OperationalError("injected cancel failure")

        service.cancel_for_case = injected_cancel_failure
        cancelled = self.put_needed(False, 2)
        self.assertEqual(cancelled.status_code, 200, cancelled.text)
        payload = cancelled.json()
        self.assertIs(payload["processing_synced"], False)
        needed = payload["needed"]
        self.assertFalse(needed["needed"])
        self.assertEqual(needed["state_version"], 3)
        self.assertEqual(needed["applied_version"], 2)
        self.assertIn("injected cancel", needed["apply_error"])
        still = service.get_latest_job_for_case("WB-K17")
        self.assertEqual(still["job_id"], job["job_id"])
        self.assertEqual(still["state"], "queued")

        service.cancel_for_case = original_cancel
        reconciled = service.reconcile_case("WB-K17")
        self.assertTrue(reconciled["processing_synced"])
        paused = service.get_job(job["job_id"])["job"]
        self.assertEqual(paused["state"], "paused")
        self.assertEqual(paused["pause_reason"], "needed_cancelled")
        self.assertEqual(self.job_row(service, job["job_id"])["cancel_requested"], 1)
        needed = state.get_needed("WB-K17")
        self.assertEqual(needed["applied_version"], 3)
        self.assertIsNone(needed["apply_error"])
        self.assertFalse(needed["apply_pending"])

        before = self.processing_counts(service)
        service.reconcile_case("WB-K17")
        self.assertEqual(self.processing_counts(service), before)
        self.assertEqual(state.get_needed("WB-K17")["state_version"], 3)

    def test_resume_failure_after_recancel_reconciles_same_job_and_snapshot(self):
        service = self.make_service()
        state = get_case_state()
        first = self.put_needed(True, 1)
        self.assertEqual(first.status_code, 200, first.text)
        job = first.json()["job"]
        cancelled = self.put_needed(False, 2)
        self.assertEqual(cancelled.status_code, 200, cancelled.text)
        self.assertEqual(cancelled.json()["job"]["pause_reason"], "needed_cancelled")
        counts_before = self.processing_counts(service)
        self.assertEqual(counts_before["snapshots"], 1)
        self.assertEqual(counts_before["jobs"], 1)

        original_start = service.start_for_case

        def injected_resume_failure(case_id):
            raise sqlite3.OperationalError("injected resume failure")

        service.start_for_case = injected_resume_failure
        reopened = self.put_needed(True, 3)
        self.assertEqual(reopened.status_code, 200, reopened.text)
        payload = reopened.json()
        self.assertIs(payload["processing_synced"], False)
        needed = payload["needed"]
        self.assertTrue(needed["needed"])
        self.assertEqual(needed["state_version"], 4)
        self.assertEqual(needed["applied_version"], 3)
        self.assertIn("injected resume", needed["apply_error"])
        stuck = service.get_job(job["job_id"])["job"]
        self.assertEqual(stuck["state"], "paused")
        self.assertEqual(stuck["pause_reason"], "needed_cancelled")

        service.start_for_case = original_start
        reconciled = service.reconcile_case("WB-K17")
        self.assertTrue(reconciled["processing_synced"])
        restored = service.get_job(job["job_id"])["job"]
        self.assertEqual(restored["state"], "queued")
        self.assertIsNone(restored["pause_reason"])
        self.assertEqual(self.job_row(service, job["job_id"])["cancel_requested"], 0)
        counts_after = self.processing_counts(service)
        self.assertEqual(counts_after["snapshots"], 1)
        self.assertEqual(counts_after["jobs"], 1)
        needed = state.get_needed("WB-K17")
        self.assertEqual(needed["applied_version"], 4)
        self.assertIsNone(needed["apply_error"])

    def test_crash_after_adapter_commit_recovers_on_startup(self):
        state = get_case_state()
        state.set_needed_and_binding(
            "WB-K17", True, 1, "崩溃测试员", display_name="青禾设备与明川商贸交付记录"
        )
        pending = state.get_needed("WB-K17")
        self.assertTrue(pending["needed"])
        self.assertEqual(pending["state_version"], 2)
        self.assertLess(pending["applied_version"], 2)
        self.assertTrue(pending["apply_pending"])

        restarted = self.make_service()
        needed = state.get_needed("WB-K17")
        self.assertEqual(needed["applied_version"], 2)
        self.assertFalse(needed["apply_pending"])
        counts = self.processing_counts(restarted)
        self.assertEqual(counts["snapshots"], 1)
        self.assertEqual(counts["jobs"], 1)
        job = restarted.get_latest_job_for_case("WB-K17")
        self.assertEqual(job["state"], "queued")

        # Now commit needed=false without applying (simulated crash before apply);
        # a new service instance reconciles cancel on startup.
        state.set_needed_and_binding("WB-K17", False, 2, "崩溃测试员")
        cancelled_pending = state.get_needed("WB-K17")
        self.assertFalse(cancelled_pending["needed"])
        self.assertEqual(cancelled_pending["state_version"], 3)
        self.assertEqual(cancelled_pending["applied_version"], 2)

        restarted_again = self.make_service()
        paused = restarted_again.get_job(job["job_id"])["job"]
        self.assertEqual(paused["state"], "paused")
        self.assertEqual(paused["pause_reason"], "needed_cancelled")
        self.assertEqual(
            state.get_needed("WB-K17")["applied_version"], 3
        )
        counts_after = self.processing_counts(restarted_again)
        self.assertEqual(counts_after["snapshots"], 1)
        self.assertEqual(counts_after["jobs"], 1)

    def test_two_instances_delayed_old_version_does_not_restart_job(self):
        service_a = self.make_service(register=False)
        service_b = self.make_service()
        state = get_case_state()
        state.set_needed_and_binding("WB-K17", True, 1, "实例A")
        applied = service_a.reconcile_case("WB-K17")
        self.assertTrue(applied["processing_synced"])
        job_id = applied["job"]["job_id"]
        self.assertEqual(applied["job"]["state"], "queued")

        state.set_needed_and_binding("WB-K17", False, 2, "实例B")
        self.assertEqual(state.get_needed("WB-K17")["state_version"], 3)
        # Delayed reconciliation for the older v2 intent arrives after v3 false
        # was committed; it must apply the latest intent, never restart v2.
        delayed = service_b.reconcile_case("WB-K17", expected_version=2)
        self.assertTrue(delayed["processing_synced"])
        final_job = service_b.get_job(job_id)["job"]
        self.assertEqual(final_job["state"], "paused")
        self.assertEqual(final_job["pause_reason"], "needed_cancelled")
        self.assertEqual(self.job_row(service_b, job_id)["cancel_requested"], 1)
        needed = state.get_needed("WB-K17")
        self.assertFalse(needed["needed"])
        self.assertEqual(needed["state_version"], 3)
        self.assertEqual(needed["applied_version"], 3)

        delayed_again = service_b.reconcile_case("WB-K17", expected_version=2)
        self.assertTrue(delayed_again["processing_synced"])
        final_job = service_b.get_job(job_id)["job"]
        self.assertEqual(final_job["state"], "paused")
        self.assertEqual(final_job["pause_reason"], "needed_cancelled")
        counts = self.processing_counts(service_b)
        self.assertEqual(counts["snapshots"], 1)
        self.assertEqual(counts["jobs"], 1)
        self.assertEqual(state.get_needed("WB-K17")["state_version"], 3)

    def test_version_change_during_apply_is_replayed_to_latest_intent(self):
        service_a = self.make_service(register=False)
        service_b = self.make_service()
        state = get_case_state()
        state.set_needed_and_binding("WB-K17", True, 1, "实例A")
        original_start = service_a.start_for_case
        raced = {"done": False}

        def racing_start(case_id):
            job = original_start(case_id)
            if not raced["done"]:
                raced["done"] = True
                # Another writer commits v3 needed=false while the v2 apply is
                # finishing; post-apply version check must replay v3 cancel.
                state.set_needed_and_binding(case_id, False, 2, "实例B")
            return job

        service_a.start_for_case = racing_start
        result = service_a.reconcile_case("WB-K17")
        self.assertTrue(result["processing_synced"])
        job = service_b.get_latest_job_for_case("WB-K17")
        self.assertEqual(job["state"], "paused")
        self.assertEqual(job["pause_reason"], "needed_cancelled")
        needed = state.get_needed("WB-K17")
        self.assertFalse(needed["needed"])
        self.assertEqual(needed["state_version"], 3)
        self.assertEqual(needed["applied_version"], 3)
        counts = self.processing_counts(service_b)
        self.assertEqual(counts["snapshots"], 1)
        self.assertEqual(counts["jobs"], 1)

    def test_overview_and_search_expose_pending_sync_and_frontend_refreshes_non_409(self):
        service = self.make_service()

        def injected_failure(*args, **kwargs):
            raise sqlite3.OperationalError("injected pending sync")

        service._create_snapshot_and_job_tx = injected_failure
        response = self.put_needed(True, 1)
        self.assertEqual(response.status_code, 200, response.text)

        search = self.client.get("/api/cases", params={"q": "合测001"}).json()
        item = search["items"][0]
        self.assertEqual(item["processing_status"], "sync_pending")
        self.assertTrue(item["needed"]["apply_pending"])
        self.assertLess(
            item["needed"]["applied_version"], item["needed"]["state_version"]
        )
        overview = self.client.get("/api/cases/WB-K17/overview").json()
        self.assertTrue(overview["needed"]["apply_pending"])
        self.assertTrue(overview["needed"]["apply_error"])
        self.assertIsNone(overview["job"])

        js = (ROOT / "app" / "static" / "app.js").read_text(encoding="utf-8")
        self.assertIn("processing_synced === false", js)
        self.assertIn("需办·待同步", js)
        self.assertIn("任务同步", js)
        self.assertIn("待重试", js)
        self.assertIn("已刷新最新状态", js)
        toggle = js[js.index("async function toggleNeeded"):js.index("function stopPolling")]
        self.assertIn("processing_synced", toggle)
        self.assertIn("await loadDetail(caseId, { silent: true })", toggle)
        self.assertIn("await loadCases(state.page, { quiet: true })", toggle)

    def test_set_needed_and_binding_rejects_stale_version_without_side_effects(self):
        state = get_case_state()
        state.set_needed_and_binding("WB-K17", True, 1, "tester")
        with self.assertRaises(CaseStateVersionConflict):
            state.set_needed_and_binding("WB-K17", False, 1, "tester")
        needed = state.get_needed("WB-K17")
        self.assertTrue(needed["needed"])
        self.assertEqual(needed["state_version"], 2)
        self.assertEqual(self.binding_count(), 1)


if __name__ == "__main__":
    unittest.main()
