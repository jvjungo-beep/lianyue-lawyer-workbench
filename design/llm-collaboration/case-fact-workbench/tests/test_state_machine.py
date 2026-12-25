"""Batch 2 state-machine regression tests (D02/D03/D04/D14).

These tests intentionally target the shared transition matrix documented in
``design/llm-collaboration/quality-audit-20261224/批次2-状态矩阵-预审.md``.
They use only the existing local fixtures, a temporary SQLite database and
threading events for deterministic blocking.  They do not modify product code
or existing test files.
"""
import sys
import threading
import time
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
from app.processing import service as service_module
from app.processing.service import ProcessingNotFound, ProcessingService
from app.processing.skill_runner import SkillRunner

import test_processing as fixtures

ControlledProvider = fixtures.ControlledProvider
CountingCaseState = fixtures.CountingCaseState
ScriptedGateway = fixtures.ScriptedGateway


class GatedSkillRunner(object):
    """Real SkillRunner wrapped with deterministic, event-gated blocking."""

    def __init__(self):
        self._delegate = SkillRunner()
        self._lock = threading.Lock()
        self.started = threading.Event()
        self.release = threading.Event()
        self.calls = 0
        self._block_next = False

    def block_next_build(self):
        with self._lock:
            self._block_next = True

    def run_build(self, draft, text, artifact_dir):
        with self._lock:
            self.calls += 1
            should_block = self._block_next
            if should_block:
                self._block_next = False
        if should_block:
            self.started.set()
            if not self.release.wait(10.0):
                raise RuntimeError("gated build was not released by the test")
        return self._delegate.run_build(draft, text, artifact_dir)


class StateMachineTestBase(fixtures.BaseProcessingTest):
    def make_service(
        self,
        provider=None,
        gateway=None,
        case_state=None,
        start_worker=False,
        max_model_tasks_per_case=None,
        db_path=None,
        skill_runner=None,
    ):
        if skill_runner is None:
            return super(StateMachineTestBase, self).make_service(
                provider=provider,
                gateway=gateway,
                case_state=case_state,
                start_worker=start_worker,
                max_model_tasks_per_case=max_model_tasks_per_case,
                db_path=db_path,
            )
        service = ProcessingService(
            db_path=db_path or self.db_path,
            provider=provider or ControlledProvider(),
            case_state=case_state or CountingCaseState(),
            gateway=gateway or ScriptedGateway(),
            skill_runner=skill_runner,
            start_worker=start_worker,
            max_model_tasks_per_case=max_model_tasks_per_case,
        )
        self.services.append(service)
        return service

    # ------------------------------------------------------------------
    # Shared helpers
    # ------------------------------------------------------------------
    def _set_needed(self, service, enabled, case_id="WB-K17"):
        state = service._get_case_state()
        current = state.get_needed(case_id)
        if bool(current.get("needed")) == bool(enabled):
            return current
        return state.set_needed(case_id, bool(enabled), current["state_version"], "tester")

    def _all_state(self, service):
        specs = (
            ("snapshots", "snapshot_id"),
            ("jobs", "job_id"),
            ("units", "unit_id"),
            ("model_tasks", "model_task_id"),
            ("material_cache", "case_id, material_id, file_version, content_digest, config_version"),
            ("revisions", "revision_id"),
            ("sequences", "name"),
        )
        result = {}
        with service.storage.reader() as connection:
            for table, order_by in specs:
                rows = connection.execute(
                    "SELECT * FROM %s ORDER BY %s" % (table, order_by)
                ).fetchall()
                result[table] = [dict(row) for row in rows]
        return result

    def _job_row(self, service, job_id):
        with service.storage.reader() as connection:
            row = connection.execute(
                "SELECT * FROM jobs WHERE job_id = ?", (job_id,)
            ).fetchone()
        return dict(row) if row is not None else None

    def _snapshot_row(self, service, snapshot_id):
        with service.storage.reader() as connection:
            row = connection.execute(
                "SELECT * FROM snapshots WHERE snapshot_id = ?", (snapshot_id,)
            ).fetchone()
        return dict(row) if row is not None else None

    def _unit_rows(self, service, job_id):
        with service.storage.reader() as connection:
            rows = connection.execute(
                "SELECT * FROM units WHERE job_id = ? ORDER BY seq", (job_id,)
            ).fetchall()
        return [dict(row) for row in rows]

    def _revision_rows(self, service, job_id=None):
        with service.storage.reader() as connection:
            if job_id is None:
                rows = connection.execute(
                    "SELECT * FROM revisions ORDER BY revision_id"
                ).fetchall()
            else:
                rows = connection.execute(
                    "SELECT * FROM revisions WHERE job_id = ? ORDER BY revision_id",
                    (job_id,),
                ).fetchall()
        return [dict(row) for row in rows]

    def _active_snapshot_count(self, service, case_id="WB-K17"):
        with service.storage.reader() as connection:
            row = connection.execute(
                "SELECT COUNT(*) AS total FROM snapshots "
                "WHERE case_id = ? AND active = 1",
                (case_id,),
            ).fetchone()
        return int(row["total"])

    def _assert_conflict_code(self, call, expected_code):
        try:
            value = call()
        except Exception as error:
            if isinstance(error, (AssertionError, ProcessingNotFound)):
                raise
            actual_code = getattr(error, "code", None)
            if actual_code is None:
                message = str(error)
                if message.startswith(expected_code + ":"):
                    actual_code = expected_code
            self.assertEqual(
                actual_code,
                expected_code,
                "unexpected rejection %r (message=%r)"
                % (error, str(error)),
            )
            return error
        self.fail(
            "expected conflict code %r, got success result %r"
            % (expected_code, value)
        )

    def _run_until_build_is_next(self, service, job_id):
        for _ in range(30):
            state = service.get_job(job_id)
            pending = [unit for unit in state["units"] if unit["state"] == "pending"]
            if not pending:
                break
            if pending[0]["kind"] == "build":
                return
            self.assertTrue(service.run_one_unit())
        self.fail("build unit did not become the next pending unit")

    def _start_blocked_build(self, service, runner):
        outcome = {}

        def run_unit():
            try:
                outcome["result"] = service.run_one_unit()
            except BaseException as error:  # capture for assertion after join
                outcome["error"] = error

        thread = threading.Thread(target=run_unit)
        thread.start()
        started = runner.started.wait(5.0)
        self.addCleanup(runner.release.set)
        return thread, outcome, started

    def _release_and_join(self, runner, thread):
        runner.release.set()
        thread.join(10.0)
        self.assertFalse(thread.is_alive(), "blocked build thread did not exit")

    def _make_client(self, service):
        service_module.set_processing_service(service)
        app = FastAPI()
        app.include_router(jobs_api.router)
        return TestClient(app)

    # ------------------------------------------------------------------
    # D02: active snapshot checkpoint publishes; superseded does not
    # ------------------------------------------------------------------
    def test_d02_active_snapshot_pause_checkpoint_publishes_and_resume_does_not_rerun(self):
        provider = ControlledProvider()
        fixtures.make_case_and_material(provider)
        case_state = CountingCaseState()
        gateway = ScriptedGateway()
        runner = GatedSkillRunner()
        service = self.make_service(
            provider=provider,
            gateway=gateway,
            case_state=case_state,
            skill_runner=runner,
        )
        fixtures.enable_needed(service)
        job = service.start_for_case("WB-K17")
        self.assertTrue(service.run_one_unit())  # prepare
        self.assertTrue(service.run_one_unit())  # model
        runner.block_next_build()
        thread, outcome, started = self._start_blocked_build(service, runner)
        self.assertTrue(started, "build unit did not reach the gate")
        paused = service.pause_job(job["job_id"])
        self.assertEqual(paused["job"]["state"], "paused")
        self.assertEqual(paused["job"]["pause_reason"], "paused_by_user")
        with self.assertRaises(ProcessingNotFound):
            service.get_tables("WB-K17")
        self._release_and_join(runner, thread)
        self.assertNotIn("error", outcome, outcome.get("error"))
        self.assertTrue(outcome.get("result"))

        state = service.get_job(job["job_id"])
        self.assertEqual(state["job"]["state"], "paused")
        self.assertEqual(state["job"]["pause_reason"], "paused_by_user")
        build_unit = next(unit for unit in state["units"] if unit["kind"] == "build")
        self.assertEqual(build_unit["state"], "completed")
        revision_id = build_unit["checkpoint"]["revision_id"]
        tables = service.get_tables("WB-K17")
        self.assertEqual(tables["status"], "candidate")
        self.assertEqual(tables["revision_id"], revision_id)
        self.assertEqual(tables["snapshot_id"], job["snapshot_id"])
        self.assertEqual(state["job"]["counters"]["imported"], 1)
        attempts_before = {
            unit["unit_id"]: unit["attempts"] for unit in state["units"]
        }
        build_calls = runner.calls
        model_calls = len(gateway.calls)

        resumed = service.resume_job(job["job_id"])
        self.assertEqual(resumed["job"]["state"], "completed")
        self.assertEqual(runner.calls, build_calls)
        self.assertEqual(len(gateway.calls), model_calls)
        final_units = service.get_job(job["job_id"])["units"]
        self.assertEqual(
            {unit["unit_id"]: unit["attempts"] for unit in final_units},
            attempts_before,
        )
        self.assertEqual(
            service.get_tables("WB-K17")["revision_id"],
            revision_id,
        )

    def test_d02_active_snapshot_cancel_checkpoint_publishes_and_keeps_history(self):
        provider = ControlledProvider()
        fixtures.make_case_and_material(provider)
        case_state = CountingCaseState()
        gateway = ScriptedGateway()
        runner = GatedSkillRunner()
        service = self.make_service(
            provider=provider,
            gateway=gateway,
            case_state=case_state,
            skill_runner=runner,
        )
        fixtures.enable_needed(service)
        first_job = service.start_for_case("WB-K17")
        service.drain()
        first_revision = service.get_tables("WB-K17")["revision_id"]

        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"],
            name="对账记录.txt",
        )
        second_job = service.sync_case("WB-K17")["job"]
        self.assertNotEqual(second_job["job_id"], first_job["job_id"])
        self._run_until_build_is_next(service, second_job["job_id"])
        runner.block_next_build()
        thread, outcome, started = self._start_blocked_build(service, runner)
        self.assertTrue(started, "build unit did not reach the gate")
        cancelled = service.cancel_for_case("WB-K17")
        self.assertEqual(cancelled["state"], "paused")
        self.assertEqual(cancelled["pause_reason"], "needed_cancelled")
        self.assertEqual(service.get_tables("WB-K17")["revision_id"], first_revision)
        self._release_and_join(runner, thread)
        self.assertNotIn("error", outcome, outcome.get("error"))
        self.assertTrue(outcome.get("result"))

        state = service.get_job(second_job["job_id"])
        self.assertEqual(state["job"]["state"], "paused")
        self.assertEqual(state["job"]["pause_reason"], "needed_cancelled")
        self.assertEqual(state["job"]["counters"]["imported"], 1)
        build_unit = next(unit for unit in state["units"] if unit["kind"] == "build")
        self.assertEqual(build_unit["state"], "completed")
        new_revision = build_unit["checkpoint"]["revision_id"]
        latest = service.get_tables("WB-K17")
        self.assertEqual(latest["revision_id"], new_revision)
        self.assertEqual(latest["snapshot_id"], second_job["snapshot_id"])
        old = service.get_tables("WB-K17", first_revision)
        self.assertEqual(old["revision_id"], first_revision)
        self.assertEqual(old["status"], "superseded")
        self.assertEqual(old["people"], service.get_tables("WB-K17", first_revision)["people"])

    def test_d02_superseded_snapshot_late_build_does_not_publish_or_downgrade(self):
        provider = ControlledProvider()
        fixtures.make_case_and_material(provider)
        case_state = CountingCaseState()
        gateway = ScriptedGateway()
        runner = GatedSkillRunner()
        service = self.make_service(
            provider=provider,
            gateway=gateway,
            case_state=case_state,
            skill_runner=runner,
        )
        fixtures.enable_needed(service)
        first_job = service.start_for_case("WB-K17")
        service.drain()
        self.assertEqual(service.get_tables("WB-K17")["snapshot_id"], first_job["snapshot_id"])

        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"],
            name="对账记录.txt",
        )
        second_job = service.sync_case("WB-K17")["job"]
        self._run_until_build_is_next(service, second_job["job_id"])
        runner.block_next_build()
        thread, outcome, started = self._start_blocked_build(service, runner)
        self.assertTrue(started, "build unit did not reach the gate")
        service.cancel_for_case("WB-K17")

        provider.add_material(
            "WB-K17-M003",
            ["合成测试材料（第1页）\n2025年3月11日，双方确认后续安排。"],
            name="补充记录.txt",
        )
        third_job = service.sync_case("WB-K17")["job"]
        self.assertNotEqual(third_job["job_id"], second_job["job_id"])
        self.assertEqual(
            service.get_job(second_job["job_id"])["job"]["pause_reason"],
            "superseded",
        )
        second_snapshot = self._snapshot_row(service, second_job["snapshot_id"])
        self.assertEqual(second_snapshot["state"], "superseded")
        self.assertEqual(second_snapshot["active"], 0)
        service.drain()  # complete the new active snapshot while old build is blocked
        current = service.get_tables("WB-K17")
        self.assertEqual(current["snapshot_id"], third_job["snapshot_id"])
        current_revision = current["revision_id"]
        revision_count_before_release = len(self._revision_rows(service))
        self._release_and_join(runner, thread)
        self.assertNotIn("error", outcome, outcome.get("error"))
        self.assertTrue(outcome.get("result"))

        second_state = service.get_job(second_job["job_id"])
        self.assertEqual(second_state["job"]["state"], "paused")
        self.assertEqual(second_state["job"]["pause_reason"], "superseded")
        stale_build = next(
            unit for unit in second_state["units"] if unit["kind"] == "build"
        )
        self.assertEqual(stale_build["state"], "completed")
        stale_revision_id = stale_build["checkpoint"]["revision_id"]
        self.assertEqual(self._revision_rows(service, second_job["job_id"]), [])
        self.assertEqual(len(self._revision_rows(service)), revision_count_before_release)
        self.assertEqual(second_state["job"]["counters"]["imported"], 0)
        latest_after = service.get_tables("WB-K17")
        self.assertEqual(latest_after["revision_id"], current_revision)
        self.assertEqual(latest_after["status"], "candidate")
        self.assertEqual(latest_after["snapshot_id"], third_job["snapshot_id"])
        with self.assertRaises(ProcessingNotFound):
            service.get_tables("WB-K17", stale_revision_id)

    # ------------------------------------------------------------------
    # D03: cancel/superseded rejection and legal recovery
    # ------------------------------------------------------------------
    def test_d03_resume_requires_needed_and_allows_paused_by_user_recovery(self):
        provider = ControlledProvider()
        fixtures.make_case_and_material(provider)
        case_state = CountingCaseState()
        gateway = ScriptedGateway()
        service = self.make_service(
            provider=provider, gateway=gateway, case_state=case_state
        )
        fixtures.enable_needed(service)
        job = service.start_for_case("WB-K17")
        self.assertTrue(service.run_one_unit())  # prepare
        service.pause_job(job["job_id"])
        self._set_needed(service, False)
        before = self._all_state(service)
        self._assert_conflict_code(
            lambda: service.resume_job(job["job_id"]), "needed_disabled"
        )
        self.assertEqual(self._all_state(service), before)
        self.assertEqual(gateway.calls, [])

        self._set_needed(service, True)
        resumed = service.resume_job(job["job_id"])
        self.assertEqual(resumed["job"]["job_id"], job["job_id"])
        self.assertEqual(resumed["job"]["state"], "queued")
        self.assertIsNone(resumed["job"]["pause_reason"])
        self.assertEqual(self._job_row(service, job["job_id"])["cancel_requested"], 0)
        service.drain()
        finished = service.get_job(job["job_id"])
        self.assertEqual(finished["job"]["state"], "completed")
        prepare = next(unit for unit in finished["units"] if unit["kind"] == "prepare")
        self.assertEqual(prepare["attempts"], 1)
        self.assertEqual(service.get_tables("WB-K17")["status"], "candidate")

    def test_d03_resume_rejects_needed_cancelled_without_side_effects(self):
        provider = ControlledProvider()
        fixtures.make_case_and_material(provider)
        case_state = CountingCaseState()
        gateway = ScriptedGateway()
        service = self.make_service(
            provider=provider, gateway=gateway, case_state=case_state
        )
        fixtures.enable_needed(service)
        job = service.start_for_case("WB-K17")
        self.assertTrue(service.run_one_unit())  # prepare
        service.cancel_for_case("WB-K17")
        row = self._job_row(service, job["job_id"])
        self.assertEqual(row["state"], "paused")
        self.assertEqual(row["pause_reason"], "needed_cancelled")
        self.assertEqual(row["cancel_requested"], 1)
        before = self._all_state(service)
        self._assert_conflict_code(
            lambda: service.resume_job(job["job_id"]), "job_not_resumable"
        )
        self.assertEqual(self._all_state(service), before)
        self.assertEqual(len(gateway.calls), 0)

        self._set_needed(service, False)
        before_needed_false = self._all_state(service)
        self._assert_conflict_code(
            lambda: service.resume_job(job["job_id"]), "job_not_resumable"
        )
        self.assertEqual(self._all_state(service), before_needed_false)
        self._assert_conflict_code(
            lambda: service.retry_job(job["job_id"]), "job_not_retryable"
        )
        self.assertEqual(self._all_state(service), before_needed_false)
        self.assertFalse(service.run_one_unit())
        self.assertEqual(self._all_state(service), before_needed_false)

    def test_d03_resume_and_retry_reject_superseded_without_side_effects(self):
        provider = ControlledProvider()
        fixtures.make_case_and_material(provider)
        case_state = CountingCaseState()
        gateway = ScriptedGateway()
        service = self.make_service(
            provider=provider, gateway=gateway, case_state=case_state
        )
        fixtures.enable_needed(service)
        old_job = service.start_for_case("WB-K17")
        service.cancel_for_case("WB-K17")
        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"],
            name="对账记录.txt",
        )
        # Material changed: start_for_case must create a new snapshot/job and
        # keep the old cancelled task superseded rather than reviving it.
        new_job = service.start_for_case("WB-K17")
        self.assertNotEqual(new_job["job_id"], old_job["job_id"])
        old_row = self._job_row(service, old_job["job_id"])
        self.assertEqual(old_row["state"], "paused")
        self.assertEqual(old_row["pause_reason"], "superseded")
        old_snapshot = self._snapshot_row(service, old_job["snapshot_id"])
        self.assertEqual(old_snapshot["state"], "superseded")
        self.assertEqual(old_snapshot["active"], 0)
        self.assertEqual(
            self._snapshot_row(service, new_job["snapshot_id"])["active"], 1
        )

        before = self._all_state(service)
        self._assert_conflict_code(
            lambda: service.resume_job(old_job["job_id"]), "job_not_resumable"
        )
        self.assertEqual(self._all_state(service), before)
        self._assert_conflict_code(
            lambda: service.retry_job(old_job["job_id"]), "job_not_retryable"
        )
        self.assertEqual(self._all_state(service), before)
        current = service.start_for_case("WB-K17")
        self.assertEqual(current["job_id"], new_job["job_id"])
        self.assertEqual(self._job_row(service, old_job["job_id"])["pause_reason"], "superseded")

        # Synthetic defensive row: even if the latest active task carries
        # pause_reason='superseded', start_for_case must not auto-resume it.
        with service.storage.transaction() as connection:
            connection.execute(
                "UPDATE jobs SET state = 'paused', pause_reason = 'superseded', "
                "cancel_requested = 1, updated_at = ? WHERE job_id = ?",
                ("2026-12-24T00:00:00Z", new_job["job_id"]),
            )
        before_synthetic = self._all_state(service)
        guarded = service.start_for_case("WB-K17")
        self.assertEqual(guarded["job_id"], new_job["job_id"])
        self.assertEqual(guarded["state"], "paused")
        self.assertEqual(guarded["pause_reason"], "superseded")
        self.assertEqual(self._all_state(service), before_synthetic)
        self._assert_conflict_code(
            lambda: service.resume_job(new_job["job_id"]), "job_not_resumable"
        )
        self.assertEqual(self._all_state(service), before_synthetic)

    def test_d03_start_for_case_recovers_cancelled_only_when_needed(self):
        provider = ControlledProvider()
        fixtures.make_case_and_material(provider)
        case_state = CountingCaseState()
        gateway = ScriptedGateway()
        service = self.make_service(
            provider=provider, gateway=gateway, case_state=case_state
        )
        fixtures.enable_needed(service)
        job = service.start_for_case("WB-K17")
        self.assertTrue(service.run_one_unit())  # prepare
        service.cancel_for_case("WB-K17")
        self._set_needed(service, False)
        before = self._all_state(service)
        guarded = service.start_for_case("WB-K17")
        self.assertEqual(guarded["job_id"], job["job_id"])
        self.assertEqual(guarded["state"], "paused")
        self.assertEqual(guarded["pause_reason"], "needed_cancelled")
        self.assertEqual(self._all_state(service), before)

        self._set_needed(service, True)
        recovered = service.start_for_case("WB-K17")
        self.assertEqual(recovered["job_id"], job["job_id"])
        self.assertEqual(recovered["state"], "queued")
        self.assertIsNone(recovered["pause_reason"])
        self.assertEqual(self._job_row(service, job["job_id"])["cancel_requested"], 0)
        service.drain()
        finished = service.get_job(job["job_id"])
        self.assertEqual(finished["job"]["state"], "completed")
        prepare = next(unit for unit in finished["units"] if unit["kind"] == "prepare")
        self.assertEqual(prepare["attempts"], 1)
        self.assertEqual(service.get_tables("WB-K17")["status"], "candidate")

    def test_d03_http_resume_and_retry_conflicts_return_409(self):
        provider = ControlledProvider()
        fixtures.make_case_and_material(provider)
        case_state = CountingCaseState()
        gateway = ScriptedGateway()
        service = self.make_service(
            provider=provider, gateway=gateway, case_state=case_state
        )
        fixtures.enable_needed(service)
        job = service.start_for_case("WB-K17")
        service.cancel_for_case("WB-K17")
        client = self._make_client(service)
        before = self._all_state(service)
        resume = client.post("/api/jobs/%s/resume" % job["job_id"])
        self.assertEqual(resume.status_code, 409, resume.text)
        detail = resume.json()["detail"]
        self.assertEqual(detail["code"], "job_not_resumable")
        self.assertTrue(detail.get("message"))
        self.assertEqual(self._all_state(service), before)
        retry = client.post("/api/jobs/%s/retry" % job["job_id"])
        self.assertEqual(retry.status_code, 409, retry.text)
        detail = retry.json()["detail"]
        self.assertEqual(detail["code"], "job_not_retryable")
        self.assertTrue(detail.get("message"))
        self.assertEqual(self._all_state(service), before)
        self.assertEqual(gateway.calls, [])

    # ------------------------------------------------------------------
    # D04: restart recovery for paused/cancelled/superseded running units
    # ------------------------------------------------------------------
    def _prepare_running_model_job(self):
        provider = ControlledProvider()
        fixtures.make_case_and_material(provider)
        case_state = CountingCaseState()
        gateway = ScriptedGateway()
        service = self.make_service(
            provider=provider, gateway=gateway, case_state=case_state
        )
        fixtures.enable_needed(service)
        job = service.start_for_case("WB-K17")
        self.assertTrue(service.run_one_unit())  # prepare completed
        claimed = service._claim_next_unit()
        self.assertIsNotNone(claimed)
        self.assertEqual(claimed["unit"]["kind"], "model")
        model_unit_id = claimed["unit"]["unit_id"]
        return provider, case_state, gateway, service, job, model_unit_id

    def test_d04_restart_recovers_running_unit_for_paused_job_then_resume_drains(self):
        provider, case_state, gateway, service, job, model_unit_id = (
            self._prepare_running_model_job()
        )
        paused = service.pause_job(job["job_id"])
        self.assertEqual(paused["job"]["state"], "paused")
        self.assertEqual(paused["job"]["pause_reason"], "paused_by_user")
        running_before = self._unit_rows(service, job["job_id"])
        model_before = next(unit for unit in running_before if unit["unit_id"] == model_unit_id)
        self.assertEqual(model_before["state"], "running")
        self.assertEqual(model_before["attempts"], 1)

        restarted = self.make_service(
            provider=provider,
            gateway=gateway,
            case_state=case_state,
            db_path=self.db_path,
        )
        restarted_state = restarted.get_job(job["job_id"])
        self.assertEqual(restarted_state["job"]["state"], "paused")
        self.assertEqual(restarted_state["job"]["pause_reason"], "paused_by_user")
        self.assertIsNone(restarted_state["job"]["current_unit"])
        row = self._job_row(restarted, job["job_id"])
        self.assertEqual(row["cancel_requested"], 0)
        model_after = next(
            unit
            for unit in restarted_state["units"]
            if unit["unit_id"] == model_unit_id
        )
        self.assertEqual(model_after["state"], "pending")
        self.assertIsNone(model_after["started_at"])
        self.assertEqual(model_after["attempts"], 1)
        self.assertEqual(
            [unit for unit in restarted_state["units"] if unit["state"] == "running"],
            [],
        )
        snapshot = self._snapshot_row(restarted, job["snapshot_id"])
        self.assertEqual(snapshot["state"], "fixed")
        self.assertEqual(snapshot["active"], 1)

        resumed = restarted.resume_job(job["job_id"])
        self.assertEqual(resumed["job"]["state"], "queued")
        restarted.drain()
        finished = restarted.get_job(job["job_id"])
        self.assertEqual(finished["job"]["state"], "completed")
        final_model = next(
            unit for unit in finished["units"] if unit["unit_id"] == model_unit_id
        )
        self.assertEqual(final_model["attempts"], 2)
        self.assertEqual(restarted.get_tables("WB-K17")["status"], "candidate")

    def test_d04_restart_recovers_cancelled_job_without_reviving(self):
        provider, case_state, gateway, service, job, model_unit_id = (
            self._prepare_running_model_job()
        )
        cancelled = service.cancel_for_case("WB-K17")
        self.assertEqual(cancelled["state"], "paused")
        self.assertEqual(cancelled["pause_reason"], "needed_cancelled")
        self.assertEqual(
            next(
                unit
                for unit in self._unit_rows(service, job["job_id"])
                if unit["unit_id"] == model_unit_id
            )["state"],
            "running",
        )

        restarted = self.make_service(
            provider=provider,
            gateway=gateway,
            case_state=case_state,
            db_path=self.db_path,
        )
        state = restarted.get_job(job["job_id"])
        self.assertEqual(state["job"]["state"], "paused")
        self.assertEqual(state["job"]["pause_reason"], "needed_cancelled")
        self.assertIsNone(state["job"]["current_unit"])
        row = self._job_row(restarted, job["job_id"])
        self.assertEqual(row["cancel_requested"], 1)
        model = next(
            unit for unit in state["units"] if unit["unit_id"] == model_unit_id
        )
        self.assertEqual(model["state"], "pending")
        self.assertIsNone(model["started_at"])
        self.assertEqual(model["attempts"], 1)
        self.assertEqual(
            [unit for unit in state["units"] if unit["state"] == "running"], []
        )
        self.assertEqual(self._active_snapshot_count(restarted), 1)
        snapshot = self._snapshot_row(restarted, job["snapshot_id"])
        self.assertEqual(snapshot["state"], "fixed")
        self.assertEqual(snapshot["active"], 1)
        before = self._all_state(restarted)
        self._assert_conflict_code(
            lambda: restarted.resume_job(job["job_id"]), "job_not_resumable"
        )
        self.assertEqual(self._all_state(restarted), before)

    def test_d04_restart_recovers_superseded_job_units_without_reviving(self):
        provider = ControlledProvider()
        fixtures.make_case_and_material(provider)
        case_state = CountingCaseState()
        gateway = ScriptedGateway()
        service = self.make_service(
            provider=provider, gateway=gateway, case_state=case_state
        )
        fixtures.enable_needed(service)
        old_job = service.start_for_case("WB-K17")
        self.assertTrue(service.run_one_unit())  # prepare
        claimed = service._claim_next_unit()
        old_model_unit_id = claimed["unit"]["unit_id"]
        service.cancel_for_case("WB-K17")
        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"],
            name="对账记录.txt",
        )
        new_job = service.sync_case("WB-K17")["job"]
        self.assertEqual(
            self._job_row(service, old_job["job_id"])["pause_reason"], "superseded"
        )
        self.assertEqual(
            self._snapshot_row(service, old_job["snapshot_id"])["state"], "superseded"
        )

        restarted = self.make_service(
            provider=provider,
            gateway=gateway,
            case_state=case_state,
            db_path=self.db_path,
        )
        old_state = restarted.get_job(old_job["job_id"])
        self.assertEqual(old_state["job"]["state"], "paused")
        self.assertEqual(old_state["job"]["pause_reason"], "superseded")
        self.assertIsNone(old_state["job"]["current_unit"])
        old_model = next(
            unit
            for unit in old_state["units"]
            if unit["unit_id"] == old_model_unit_id
        )
        self.assertEqual(old_model["state"], "pending")
        self.assertIsNone(old_model["started_at"])
        self.assertEqual(old_model["attempts"], 1)
        for job_id in (old_job["job_id"], new_job["job_id"]):
            self.assertEqual(
                [
                    unit
                    for unit in self._unit_rows(restarted, job_id)
                    if unit["state"] == "running"
                ],
                [],
            )
        before = self._all_state(restarted)
        self._assert_conflict_code(
            lambda: restarted.resume_job(old_job["job_id"]), "job_not_resumable"
        )
        self.assertEqual(self._all_state(restarted), before)
        restarted.drain()
        self.assertEqual(
            restarted.get_job(new_job["job_id"])["job"]["state"], "completed"
        )
        self.assertEqual(
            restarted.get_tables("WB-K17")["snapshot_id"], new_job["snapshot_id"]
        )

    def test_d04_worker_does_not_busy_loop_on_unclaimable_pending_unit(self):
        provider = ControlledProvider()
        fixtures.make_case_and_material(provider)
        case_state = CountingCaseState()
        gateway = ScriptedGateway()
        service = self.make_service(
            provider=provider, gateway=gateway, case_state=case_state
        )
        fixtures.enable_needed(service)
        job = service.start_for_case("WB-K17")
        self.assertTrue(service.run_one_unit())  # prepare
        claimed = service._claim_next_unit()  # model stays running, build pending
        self.assertIsNotNone(claimed)
        self.assertEqual(claimed["unit"]["kind"], "model")
        self.assertEqual(
            self._job_row(service, job["job_id"])["state"], "running"
        )
        self.assertFalse(
            service._has_runnable_jobs_locked(),
            "running model + dependency-blocked build must not be runnable",
        )

        original_claim = service._claim_next_unit
        lock = threading.Lock()
        counts = {"calls": 0}

        def counted_claim():
            result = original_claim()
            with lock:
                counts["calls"] += 1
            return result

        service._claim_next_unit = counted_claim
        worker = threading.Thread(target=service._worker_loop)
        worker.daemon = True
        claims_during_window = None
        shutdown_elapsed = None
        try:
            worker.start()
            # Bounded observation window: with no claimable pending unit the
            # worker must stay alive waiting and must not call claim at all.
            time.sleep(0.3)
            with lock:
                claims_during_window = counts["calls"]
            self.assertTrue(worker.is_alive(), "worker exited before shutdown")
        finally:
            started_shutdown = time.monotonic()
            service.shutdown()
            worker.join(2.0)
            shutdown_elapsed = time.monotonic() - started_shutdown
        with lock:
            total_calls = counts["calls"]
        self.assertFalse(worker.is_alive(), "worker did not exit during shutdown")
        self.assertLess(shutdown_elapsed, 2.0)
        self.assertEqual(
            claims_during_window,
            0,
            "worker claimed unclaimable pending work during observation window",
        )
        self.assertEqual(
            total_calls,
            0,
            "worker called claim on unclaimable pending work (%d calls)"
            % total_calls,
        )
        self.assertEqual(service.get_job(job["job_id"])["job"]["state"], "running")

    # ------------------------------------------------------------------
    # D14: retry re-activation, stale rejection, completed compatibility
    # ------------------------------------------------------------------
    def _make_partial_failed_job(self):
        provider = ControlledProvider()
        fixtures.make_case_and_material(provider, material_id="WB-K17-M001")
        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"],
            name="对账记录.txt",
        )
        failed_once = {"done": False}

        def handler(request, call_number):
            if request["materials"][0]["material_id"] == "WB-K17-M001" and not failed_once["done"]:
                failed_once["done"] = True
                return ""
            return fixtures.DELEGATE

        gateway = ScriptedGateway(handler)
        case_state = CountingCaseState()
        service = self.make_service(
            provider=provider, gateway=gateway, case_state=case_state
        )
        fixtures.enable_needed(service)
        job = service.start_for_case("WB-K17")
        service.drain()
        self.assertEqual(
            service.get_job(job["job_id"])["job"]["state"], "partial_failed"
        )
        return provider, gateway, case_state, service, job

    def test_d14_partial_failed_retry_reactivates_same_snapshot_and_blocks_parallel_sync(self):
        provider, gateway, case_state, service, job = self._make_partial_failed_job()
        job_id = job["job_id"]
        snapshot_id = job["snapshot_id"]
        snapshot_before = self._snapshot_row(service, snapshot_id)
        self.assertEqual(snapshot_before["state"], "closed")
        self.assertEqual(snapshot_before["active"], 0)
        old_revision = service.get_tables("WB-K17")["revision_id"]
        table_counts_before = {
            table: len(rows) for table, rows in self._all_state(service).items()
        }
        units_before = {
            unit["unit_id"]: unit for unit in self._unit_rows(service, job_id)
        }
        reset_ids = {
            unit_id
            for unit_id, unit in units_before.items()
            if unit["state"] in ("failed", "skipped")
            or (
                unit["kind"] == "build"
                and unit["state"] in ("completed", "failed", "skipped")
            )
        }
        self.assertTrue(reset_ids)

        retried = service.retry_job(job_id)
        self.assertEqual(retried["job"]["job_id"], job_id)
        self.assertEqual(retried["job"]["snapshot_id"], snapshot_id)
        self.assertEqual(retried["job"]["state"], "queued")
        snapshot_after = self._snapshot_row(service, snapshot_id)
        self.assertEqual(snapshot_after["state"], "fixed")
        self.assertEqual(snapshot_after["active"], 1)
        self.assertIsNone(snapshot_after["closed_at"])
        self.assertEqual(self._active_snapshot_count(service), 1)
        state_after_retry = self._all_state(service)
        for table in ("snapshots", "jobs"):
            self.assertEqual(len(state_after_retry[table]), table_counts_before[table])
        units_after = {
            unit["unit_id"]: unit for unit in self._unit_rows(service, job_id)
        }
        for unit_id, before in units_before.items():
            after = units_after[unit_id]
            self.assertEqual(after["attempts"], before["attempts"])
            if unit_id in reset_ids:
                self.assertEqual(after["state"], "pending")
            else:
                self.assertEqual(after["state"], before["state"])

        # Sync during retry must reuse the reactivated snapshot/job.
        provider.add_material(
            "WB-K17-M003",
            ["合成测试材料（第1页）\n2025年3月11日，双方确认后续安排。"],
            name="补充记录.txt",
        )
        synced = service.sync_case("WB-K17")
        self.assertEqual(synced["snapshot"]["snapshot_id"], snapshot_id)
        self.assertEqual(synced["job"]["job_id"], job_id)
        self.assertEqual(len(synced["snapshot"]["entries"]), 2)
        state_after_sync = self._all_state(service)
        for table in ("snapshots", "jobs"):
            self.assertEqual(len(state_after_sync[table]), table_counts_before[table])
        self.assertEqual(self._active_snapshot_count(service), 1)

        service.drain()
        finished = service.get_job(job_id)
        self.assertEqual(finished["job"]["state"], "completed")
        final_snapshot = self._snapshot_row(service, snapshot_id)
        self.assertEqual(final_snapshot["state"], "closed")
        self.assertEqual(final_snapshot["active"], 0)
        latest = service.get_tables("WB-K17")
        self.assertEqual(latest["snapshot_id"], snapshot_id)
        self.assertNotEqual(latest["revision_id"], old_revision)
        old = service.get_tables("WB-K17", old_revision)
        self.assertEqual(old["revision_id"], old_revision)
        self.assertEqual(old["status"], "superseded")

        # After completion, a new sync with changed material creates a new snapshot.
        next_sync = service.sync_case("WB-K17")
        self.assertNotEqual(next_sync["snapshot"]["snapshot_id"], snapshot_id)
        self.assertNotEqual(next_sync["job"]["job_id"], job_id)
        service.drain()
        self.assertEqual(
            service.get_job(next_sync["job"]["job_id"])["job"]["state"], "completed"
        )
        self.assertEqual(
            service.get_tables("WB-K17")["snapshot_id"],
            next_sync["snapshot"]["snapshot_id"],
        )

    def test_d14_stale_retry_is_rejected_without_side_effects(self):
        provider, gateway, case_state, service, old_job = (
            self._make_partial_failed_job()
        )
        old_job_id = old_job["job_id"]
        old_snapshot_id = old_job["snapshot_id"]
        self.assertEqual(self._snapshot_row(service, old_snapshot_id)["state"], "closed")
        provider.add_material(
            "WB-K17-M003",
            ["合成测试材料（第1页）\n2025年3月11日，双方确认后续安排。"],
            name="补充记录.txt",
        )
        new_job = service.sync_case("WB-K17")["job"]
        new_snapshot_id = new_job["snapshot_id"]
        self.assertNotEqual(new_snapshot_id, old_snapshot_id)
        self.assertEqual(
            self._snapshot_row(service, new_snapshot_id)["active"], 1
        )

        calls_before = len(gateway.calls)
        before_active_newer = self._all_state(service)
        self._assert_conflict_code(
            lambda: service.retry_job(old_job_id), "snapshot_not_active"
        )
        self.assertEqual(self._all_state(service), before_active_newer)
        self.assertEqual(len(gateway.calls), calls_before)
        self.assertEqual(
            self._snapshot_row(service, old_snapshot_id)["active"], 0
        )
        self.assertEqual(
            self._snapshot_row(service, new_snapshot_id)["active"], 1
        )

        service.drain()
        self.assertEqual(service.get_job(new_job["job_id"])["job"]["state"], "completed")
        latest = service.get_tables("WB-K17")
        self.assertEqual(latest["snapshot_id"], new_snapshot_id)
        calls_before_stale = len(gateway.calls)
        before_completed_newer = self._all_state(service)
        self._assert_conflict_code(
            lambda: service.retry_job(old_job_id), "snapshot_not_active"
        )
        self.assertEqual(self._all_state(service), before_completed_newer)
        self.assertEqual(len(gateway.calls), calls_before_stale)
        latest_after = service.get_tables("WB-K17")
        self.assertEqual(latest_after["revision_id"], latest["revision_id"])
        self.assertEqual(latest_after["snapshot_id"], new_snapshot_id)
        self.assertEqual(latest_after["status"], "candidate")
        self.assertEqual(
            self._job_row(service, old_job_id)["state"], "partial_failed"
        )

    def test_d14_completed_retry_keeps_compatibility_without_side_effects(self):
        provider = ControlledProvider()
        fixtures.make_case_and_material(provider)
        case_state = CountingCaseState()
        gateway = ScriptedGateway()
        service = self.make_service(
            provider=provider, gateway=gateway, case_state=case_state
        )
        fixtures.enable_needed(service)
        job = service.start_for_case("WB-K17")
        service.drain()
        self.assertEqual(service.get_job(job["job_id"])["job"]["state"], "completed")
        snapshot_before = self._snapshot_row(service, job["snapshot_id"])
        self.assertEqual(snapshot_before["state"], "closed")
        self.assertEqual(snapshot_before["active"], 0)
        before = self._all_state(service)
        calls_before = len(gateway.calls)

        retried = service.retry_job(job["job_id"])
        self.assertEqual(retried["job"]["job_id"], job["job_id"])
        self.assertEqual(retried["job"]["state"], "completed")
        self.assertIsNone(retried["job"]["pause_reason"])
        self.assertEqual(self._all_state(service), before)
        self.assertEqual(len(gateway.calls), calls_before)

        client = self._make_client(service)
        response = client.post("/api/jobs/%s/retry" % job["job_id"])
        self.assertEqual(response.status_code, 200, response.text)
        self.assertEqual(response.json()["job"]["state"], "completed")
        self.assertEqual(self._all_state(service), before)
        self.assertEqual(len(gateway.calls), calls_before)


if __name__ == "__main__":
    unittest.main()
