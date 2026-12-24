"""D11 + D12 regression tests: model-task budget and call idempotency."""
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

import test_processing as fixtures
from app.processing import service as service_module
from app.processing.gateway import (
    FixtureModelGateway,
    HttpModelGateway,
    build_gateway,
)
from app.processing.service import (
    ProcessingConflict,
    ProcessingNotFound,
    ProcessingService,
)
from app.settings import (
    ConfigurationError,
    get_settings,
    validate_max_model_attempts_per_unit,
)

ControlledProvider = fixtures.ControlledProvider
CountingCaseState = fixtures.CountingCaseState
ScriptedGateway = fixtures.ScriptedGateway
DELEGATE = fixtures.DELEGATE


class CrashDuringCall(BaseException):
    """Simulates abrupt process death in the middle of a model call."""


class CrashGateway(object):
    def __init__(self, retry_safe=False, crash_suffix="", crash=False):
        self.retry_safe = retry_safe
        self.profile_version = "crash-v1"
        self.crash_suffix = crash_suffix
        self.crash = crash
        self.calls = 0
        self.base = FixtureModelGateway()

    def generate(self, request):
        self.calls += 1
        if self.crash:
            raise CrashDuringCall("simulated crash during gateway call")
        return self.base.generate(request)


class InspectingGateway(ScriptedGateway):
    profile_version = "inspecting-v1"

    def __init__(self, service, handler=None):
        super(InspectingGateway, self).__init__(handler)
        self.service = service
        self.observed_running = []

    def generate(self, request):
        with self.service.storage.reader() as connection:
            rows = connection.execute(
                "SELECT model_task_id, state, idempotency_key, request_digest, "
                "attempts FROM model_tasks WHERE state = 'running'"
            ).fetchall()
        self.observed_running.append([dict(row) for row in rows])
        return super(InspectingGateway, self).generate(request)


class BudgetIdempotencyTests(fixtures.BaseProcessingTest):
    def make_budget_service(
        self,
        provider=None,
        gateway=None,
        case_state=None,
        db_path=None,
        max_model_tasks_per_case=None,
        max_model_attempts_per_unit=None,
        skill_runner=None,
    ):
        service = ProcessingService(
            db_path=db_path or self.db_path,
            provider=provider or ControlledProvider(),
            case_state=case_state or CountingCaseState(),
            gateway=gateway or ScriptedGateway(),
            skill_runner=skill_runner,
            start_worker=False,
            max_model_tasks_per_case=max_model_tasks_per_case,
            max_model_attempts_per_unit=max_model_attempts_per_unit,
        )
        self.services.append(service)
        return service

    def _model_rows(self, service, case_id="WB-K17"):
        with service.storage.reader() as connection:
            rows = connection.execute(
                "SELECT * FROM model_tasks WHERE case_id = ? ORDER BY rowid",
                (case_id,),
            ).fetchall()
        return [dict(row) for row in rows]

    def _all_counts(self, service):
        with service.storage.reader() as connection:
            return {
                table: connection.execute(
                    "SELECT COUNT(*) FROM %s" % table
                ).fetchone()[0]
                for table in (
                    "snapshots",
                    "jobs",
                    "units",
                    "model_tasks",
                    "material_cache",
                    "revisions",
                )
            }

    def _state_dump(self, service, job_id):
        state = service.get_job(job_id)
        counts = self._all_counts(service)
        return state, counts

    # ------------------------------------------------------------------
    # D11: stable task identity budget
    # ------------------------------------------------------------------
    def test_failed_attempt_retry_uses_same_task_identity_not_new_quota(self):
        provider = ControlledProvider()
        fixtures.make_case_and_material(provider)
        failed_once = {"done": False}

        def handler(request, call_number):
            if not failed_once["done"]:
                failed_once["done"] = True
                return ""
            return DELEGATE

        gateway = ScriptedGateway(handler)
        case_state = CountingCaseState()
        service = self.make_budget_service(
            provider=provider,
            gateway=gateway,
            case_state=case_state,
            max_model_tasks_per_case=1,
            max_model_attempts_per_unit=3,
        )
        fixtures.enable_needed(service)
        job = service.start_for_case("WB-K17")
        service.drain()
        partial = service.get_job(job["job_id"])
        self.assertEqual(partial["job"]["state"], "partial_failed")
        self.assertEqual(len(gateway.calls), 1)
        rows = self._model_rows(service)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["state"], "failed")
        self.assertEqual(rows[0]["idempotency_key"] is not None, True)
        self.assertEqual(partial["job"]["model_tasks_used"], 1)

        retried = service.retry_job(job["job_id"])
        self.assertEqual(retried["job"]["state"], "queued")
        service.drain()
        finished = service.get_job(job["job_id"])
        self.assertEqual(finished["job"]["state"], "completed")
        self.assertEqual(len(gateway.calls), 2)
        rows = self._model_rows(service)
        self.assertEqual(len(rows), 2)
        self.assertEqual({row["state"] for row in rows}, {"failed", "completed"})
        self.assertEqual(rows[0]["idempotency_key"], rows[1]["idempotency_key"])
        self.assertEqual(rows[0]["request_digest"], rows[1]["request_digest"])
        # Distinct stable task count remains one; both attempts are auditable.
        self.assertEqual(finished["job"]["model_tasks_used"], 1)
        self.assertEqual(finished["job"]["model_tasks_limit"], 1)
        self.assertTrue(service.get_tables("WB-K17")["status"] == "candidate")

    def test_per_unit_attempt_limit_is_configurable_and_blocks_further_calls(self):
        provider = ControlledProvider()
        fixtures.make_case_and_material(provider)
        gateway = ScriptedGateway(lambda request, call_number: "")
        service = self.make_budget_service(
            provider=provider,
            gateway=gateway,
            max_model_tasks_per_case=5,
            max_model_attempts_per_unit=2,
        )
        fixtures.enable_needed(service)
        job = service.start_for_case("WB-K17")
        service.drain()
        first = service.get_job(job["job_id"])
        self.assertEqual(first["job"]["state"], "partial_failed")
        model = next(unit for unit in first["units"] if unit["kind"] == "model")
        self.assertEqual(model["attempts"], 1)
        self.assertEqual(len(gateway.calls), 1)

        service.retry_job(job["job_id"])
        service.drain()
        second = service.get_job(job["job_id"])
        self.assertEqual(second["job"]["state"], "partial_failed")
        model = next(unit for unit in second["units"] if unit["kind"] == "model")
        self.assertEqual(model["attempts"], 2)
        self.assertEqual(len(gateway.calls), 2)

        before = service.get_job(job["job_id"])
        counts_before = self._all_counts(service)
        with self.assertRaises(ProcessingConflict) as context:
            service.retry_job(job["job_id"])
        self.assertEqual(context.exception.code, "job_not_retryable")
        self.assertIn("尝试", context.exception.message)
        self.assertEqual(service.get_job(job["job_id"]), before)
        self.assertEqual(self._all_counts(service), counts_before)
        self.assertEqual(len(gateway.calls), 2)

    def test_attempt_limit_config_from_env_and_validation(self):
        keys = (
            "WORKBENCH_MAX_MODEL_ATTEMPTS_PER_UNIT",
            "WORKBENCH_MODEL_ATTEMPTS_PER_UNIT",
            "CASE_FACT_MAX_MODEL_ATTEMPTS_PER_UNIT",
            "WORKBENCH_DB_PATH",
            "CASE_FACT_PROCESSING_AUTOSTART",
        )
        saved = {key: os.environ.get(key) for key in keys}
        try:
            for key in keys:
                os.environ.pop(key, None)
            os.environ["WORKBENCH_DB_PATH"] = str(
                self.data_dir / "config-check" / "workbench.sqlite3"
            )
            os.environ["CASE_FACT_PROCESSING_AUTOSTART"] = "0"
            os.environ["WORKBENCH_MAX_MODEL_ATTEMPTS_PER_UNIT"] = "2"
            self.assertEqual(get_settings().max_model_attempts_per_unit, 2)
            service = ProcessingService(start_worker=False)
            try:
                self.assertEqual(service.max_model_attempts_per_unit, 2)
            finally:
                service.shutdown()
            for bad in ("0", "-2", "abc", "1.5"):
                os.environ["WORKBENCH_MAX_MODEL_ATTEMPTS_PER_UNIT"] = bad
                with self.assertRaises(ConfigurationError) as context:
                    get_settings()
                self.assertEqual(
                    context.exception.code, "INVALID_MAX_MODEL_ATTEMPTS_PER_UNIT"
                )
            os.environ["WORKBENCH_MAX_MODEL_ATTEMPTS_PER_UNIT"] = "2"
            for bad in (0, -1, "abc", 1.5):
                with self.assertRaises(ConfigurationError):
                    validate_max_model_attempts_per_unit(bad)
                with self.assertRaises(ConfigurationError):
                    ProcessingService(
                        start_worker=False,
                        db_path=self.data_dir / "config-check" / "bad.sqlite3",
                        max_model_attempts_per_unit=bad,
                    )
        finally:
            for key, value in saved.items():
                if value is None:
                    os.environ.pop(key, None)
                else:
                    os.environ[key] = value

    def test_model_limit_pause_rejects_resume_and_retry_without_spin_then_config_expands(self):
        provider = ControlledProvider()
        fixtures.make_case_and_material(provider)
        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"],
            name="对账记录.txt",
        )
        gateway = ScriptedGateway()
        case_state = CountingCaseState()
        service = self.make_budget_service(
            provider=provider,
            gateway=gateway,
            case_state=case_state,
            max_model_tasks_per_case=1,
            max_model_attempts_per_unit=3,
        )
        fixtures.enable_needed(service)
        job = service.start_for_case("WB-K17")
        service.drain()
        state = service.get_job(job["job_id"])
        self.assertEqual(state["job"]["state"], "paused")
        self.assertEqual(state["job"]["pause_reason"], "model_task_limit")
        self.assertEqual(len(gateway.calls), 1)
        budget = state["job"]["model_task_budget"]
        self.assertEqual(budget["used"], 1)
        self.assertEqual(budget["limit"], 1)
        self.assertTrue(budget["exhausted"])
        self.assertIn("恢复条件", budget["recovery_condition"])
        self.assertIn("已用 1 / 上限 1", state["job"]["error_summary"])
        self.assertFalse(state["job"]["resumable"])
        self.assertFalse(state["job"]["retryable"])

        before_state, before_counts = self._state_dump(service, job["job_id"])
        for action in (service.resume_job, service.retry_job):
            with self.assertRaises(ProcessingConflict) as context:
                action(job["job_id"])
            self.assertEqual(context.exception.code, "model_task_limit")
            self.assertIn("已用 1 / 上限 1", context.exception.message)
            self.assertIn("恢复条件", context.exception.message)
        self.assertEqual(self._all_counts(service), before_counts)
        after_state, after_counts = self._state_dump(service, job["job_id"])
        self.assertEqual(after_state, before_state)
        self.assertEqual(after_counts, before_counts)
        self.assertFalse(service.run_one_unit())
        service.drain()
        self.assertEqual(len(gateway.calls), 1)

        # Explicit configuration expansion + service rebuild recovers, without
        # resetting the already-used quota.
        expanded = self.make_budget_service(
            provider=provider,
            gateway=gateway,
            case_state=case_state,
            db_path=self.db_path,
            max_model_tasks_per_case=2,
            max_model_attempts_per_unit=3,
        )
        expanded_state = expanded.get_job(job["job_id"])
        self.assertEqual(expanded_state["job"]["model_task_budget"]["used"], 1)
        self.assertEqual(expanded_state["job"]["model_task_budget"]["limit"], 2)
        self.assertFalse(expanded_state["job"]["model_task_budget"]["exhausted"])
        resumed = expanded.resume_job(job["job_id"])
        self.assertEqual(resumed["job"]["state"], "queued")
        expanded.drain()
        finished = expanded.get_job(job["job_id"])
        self.assertEqual(finished["job"]["state"], "completed")
        self.assertEqual(len(gateway.calls), 2)
        self.assertEqual(finished["job"]["model_tasks_used"], 2)
        self.assertEqual(finished["job"]["model_tasks_limit"], 2)

    def test_cross_job_lifetime_accumulation_and_cache_reuse_do_not_reset_budget(self):
        provider = ControlledProvider()
        fixtures.make_case_and_material(provider)
        gateway = ScriptedGateway()
        case_state = CountingCaseState()
        service = self.make_budget_service(
            provider=provider,
            gateway=gateway,
            case_state=case_state,
            max_model_tasks_per_case=1,
            max_model_attempts_per_unit=3,
        )
        fixtures.enable_needed(service)
        first_job = service.start_for_case("WB-K17")
        service.drain()
        self.assertEqual(service.get_job(first_job["job_id"])["job"]["state"], "completed")
        self.assertEqual(len(gateway.calls), 1)

        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月10日，双方核对后续付款安排。"],
            name="补充记录.txt",
        )
        second_job = service.sync_case("WB-K17")["job"]
        self.assertNotEqual(second_job["job_id"], first_job["job_id"])
        service.drain()
        paused = service.get_job(second_job["job_id"])
        self.assertEqual(paused["job"]["state"], "paused")
        self.assertEqual(paused["job"]["pause_reason"], "model_task_limit")
        self.assertEqual(len(gateway.calls), 1)
        self.assertEqual(paused["job"]["model_tasks_used"], 1)

        expanded = self.make_budget_service(
            provider=provider,
            gateway=gateway,
            case_state=case_state,
            db_path=self.db_path,
            max_model_tasks_per_case=2,
            max_model_attempts_per_unit=3,
        )
        expanded.resume_job(second_job["job_id"])
        expanded.drain()
        finished = expanded.get_job(second_job["job_id"])
        self.assertEqual(finished["job"]["state"], "completed")
        self.assertEqual(len(gateway.calls), 2)
        # Reused unchanged material is visible in cache/tasks but consumes no quota.
        self.assertEqual(finished["job"]["model_tasks_used"], 2)
        reused_rows = [row for row in self._model_rows(expanded) if row["state"] == "reused"]
        self.assertTrue(reused_rows)

    def test_cross_job_attempt_limit_blocks_exhausted_task_before_gateway(self):
        provider = ControlledProvider()
        fixtures.make_case_and_material(provider)
        gateway = ScriptedGateway(lambda request, call_number: "")
        case_state = CountingCaseState()
        service = self.make_budget_service(
            provider=provider,
            gateway=gateway,
            case_state=case_state,
            max_model_tasks_per_case=1,
            max_model_attempts_per_unit=1,
        )
        fixtures.enable_needed(service)
        first_job = service.start_for_case("WB-K17")
        service.drain()
        first = service.get_job(first_job["job_id"])
        self.assertEqual(first["job"]["state"], "partial_failed")
        self.assertEqual(len(gateway.calls), 1)
        m001_rows = [
            row for row in self._model_rows(service)
            if row["material_id"] == "WB-K17-M001"
        ]
        self.assertEqual(len(m001_rows), 1)
        self.assertEqual(m001_rows[0]["state"], "failed")
        self.assertTrue(m001_rows[0]["idempotency_key"])
        self.assertTrue(m001_rows[0]["request_digest"])

        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月10日，双方补充核对交付数量。"],
            name="补充记录.txt",
        )
        second_job = service.sync_case("WB-K17")["job"]
        self.assertNotEqual(second_job["job_id"], first_job["job_id"])
        service.drain()
        self.assertEqual(len(gateway.calls), 1)
        second = service.get_job(second_job["job_id"])
        self.assertEqual(second["job"]["state"], "paused")
        self.assertEqual(second["job"]["pause_reason"], "model_task_limit")
        self.assertEqual(second["job"]["model_tasks_used"], 1)
        m001_model = next(
            unit
            for unit in second["units"]
            if unit["kind"] == "model" and unit["material_id"] == "WB-K17-M001"
        )
        self.assertEqual(m001_model["state"], "failed")
        self.assertEqual(m001_model["error_code"], "MODEL_ATTEMPTS_EXHAUSTED")
        self.assertEqual(m001_model["attempts"], 0)
        m001_rows = [
            row for row in self._model_rows(service)
            if row["material_id"] == "WB-K17-M001"
        ]
        self.assertEqual(len(m001_rows), 1)
        self.assertEqual(len(gateway.calls), 1)
        bound = 1 * 1
        self.assertLessEqual(len(gateway.calls), bound)

        before_state, before_counts = self._state_dump(service, second_job["job_id"])
        for action in (service.resume_job, service.retry_job):
            with self.assertRaises(ProcessingConflict) as context:
                action(second_job["job_id"])
            self.assertEqual(context.exception.code, "model_task_limit")
        after_state, after_counts = self._state_dump(service, second_job["job_id"])
        self.assertEqual(after_state, before_state)
        self.assertEqual(after_counts, before_counts)
        self.assertEqual(len(gateway.calls), 1)

    def test_cross_job_attempt_limit_two_allows_second_call_and_blocks_third(self):
        provider = ControlledProvider()
        fixtures.make_case_and_material(provider)
        gateway = ScriptedGateway(lambda request, call_number: "")
        case_state = CountingCaseState()
        service = self.make_budget_service(
            provider=provider,
            gateway=gateway,
            case_state=case_state,
            max_model_tasks_per_case=1,
            max_model_attempts_per_unit=2,
        )
        fixtures.enable_needed(service)
        first_job = service.start_for_case("WB-K17")
        service.drain()
        first = service.get_job(first_job["job_id"])
        self.assertEqual(first["job"]["state"], "partial_failed")
        self.assertEqual(len(gateway.calls), 1)

        # Pending-scan material changes the manifest digest to force a new
        # snapshot/job while keeping only M001 as an eligible model unit.
        provider.add_material(
            "WB-K17-M002",
            ["未完成扫描的补充材料"],
            name="待扫描记录.txt",
            scan_status="pending",
        )
        second_job = service.sync_case("WB-K17")["job"]
        self.assertNotEqual(second_job["job_id"], first_job["job_id"])
        service.drain()
        second = service.get_job(second_job["job_id"])
        self.assertEqual(second["job"]["state"], "partial_failed")
        self.assertEqual(len(gateway.calls), 2)
        second_model = next(
            unit for unit in second["units"] if unit["kind"] == "model"
        )
        self.assertEqual(second_model["state"], "failed")
        self.assertNotEqual(second_model["error_code"], "MODEL_ATTEMPTS_EXHAUSTED")
        m001_rows = [
            row for row in self._model_rows(service)
            if row["material_id"] == "WB-K17-M001"
        ]
        self.assertEqual(len(m001_rows), 2)
        self.assertEqual({row["state"] for row in m001_rows}, {"failed"})
        self.assertEqual(len({row["idempotency_key"] for row in m001_rows}), 1)

        provider.add_material(
            "WB-K17-M003",
            ["未完成扫描的第三份材料"],
            name="待扫描记录二.txt",
            scan_status="pending",
        )
        third_job = service.sync_case("WB-K17")["job"]
        self.assertNotEqual(third_job["job_id"], second_job["job_id"])
        service.drain()
        self.assertEqual(len(gateway.calls), 2)
        third = service.get_job(third_job["job_id"])
        third_model = next(
            unit for unit in third["units"] if unit["kind"] == "model"
        )
        self.assertEqual(third_model["state"], "failed")
        self.assertEqual(third_model["error_code"], "MODEL_ATTEMPTS_EXHAUSTED")
        self.assertEqual(third_model["attempts"], 0)
        m001_rows = [
            row for row in self._model_rows(service)
            if row["material_id"] == "WB-K17-M001"
        ]
        self.assertEqual(len(m001_rows), 2)
        self.assertLessEqual(len(gateway.calls), 1 * 2)

        before_state, before_counts = self._state_dump(service, third_job["job_id"])
        with self.assertRaises(ProcessingConflict) as context:
            service.retry_job(third_job["job_id"])
        self.assertEqual(context.exception.code, "job_not_retryable")
        self.assertIn("尝试", context.exception.message)
        after_state, after_counts = self._state_dump(service, third_job["job_id"])
        self.assertEqual(after_state, before_state)
        self.assertEqual(after_counts, before_counts)
        self.assertEqual(len(gateway.calls), 2)

        # Explicitly raising the configured attempt limit + service rebuild
        # allows the third call within the new bound without resetting history.
        gateway.handler = lambda request, call_number: DELEGATE
        expanded = self.make_budget_service(
            provider=provider,
            gateway=gateway,
            case_state=case_state,
            db_path=self.db_path,
            max_model_tasks_per_case=1,
            max_model_attempts_per_unit=3,
        )
        retried = expanded.retry_job(third_job["job_id"])
        self.assertEqual(retried["job"]["state"], "queued")
        expanded.drain()
        finished = expanded.get_job(third_job["job_id"])
        self.assertEqual(finished["job"]["state"], "completed")
        self.assertEqual(len(gateway.calls), 3)
        m001_rows = [
            row for row in self._model_rows(expanded)
            if row["material_id"] == "WB-K17-M001"
        ]
        self.assertEqual(len(m001_rows), 3)
        self.assertEqual(len({row["idempotency_key"] for row in m001_rows}), 1)
        self.assertEqual(finished["job"]["model_tasks_used"], 1)

    def test_completed_response_reuse_does_not_consume_attempt_limit_across_job(self):
        provider = ControlledProvider()
        fixtures.make_case_and_material(provider)
        gateway = ScriptedGateway()
        case_state = CountingCaseState()
        service = self.make_budget_service(
            provider=provider,
            gateway=gateway,
            case_state=case_state,
            max_model_tasks_per_case=1,
            max_model_attempts_per_unit=1,
        )
        fixtures.enable_needed(service)
        first_job = service.start_for_case("WB-K17")
        service.drain()
        self.assertEqual(
            service.get_job(first_job["job_id"])["job"]["state"], "completed"
        )
        self.assertEqual(len(gateway.calls), 1)
        with service.storage.transaction() as connection:
            connection.execute(
                "DELETE FROM material_cache WHERE case_id = ?", ("WB-K17",)
            )
        provider.add_material(
            "WB-K17-M002",
            ["未完成扫描的补充材料"],
            name="待扫描记录.txt",
            scan_status="pending",
        )
        second_job = service.sync_case("WB-K17")["job"]
        service.drain()
        third = service.get_job(second_job["job_id"])
        self.assertEqual(third["job"]["state"], "completed")
        self.assertEqual(len(gateway.calls), 1)
        m001_rows = [
            row for row in self._model_rows(service)
            if row["material_id"] == "WB-K17-M001"
        ]
        self.assertEqual(len(m001_rows), 2)
        self.assertEqual(
            [row["state"] for row in m001_rows], ["completed", "reused"]
        )
        self.assertEqual(m001_rows[0]["idempotency_key"], m001_rows[1]["idempotency_key"])
        self.assertEqual(m001_rows[0]["request_digest"], m001_rows[1]["request_digest"])
        self.assertEqual(third["job"]["model_tasks_used"], 1)

    # ------------------------------------------------------------------
    # D12: pre-call idempotency persistence and crash recovery
    # ------------------------------------------------------------------
    def test_intent_is_persisted_before_gateway_call_and_completed_reused_by_key_digest(self):
        provider = ControlledProvider()
        fixtures.make_case_and_material(provider)
        service = self.make_budget_service(provider=provider)
        gateway = InspectingGateway(service)
        service.gateway = gateway
        fixtures.enable_needed(service)
        job = service.start_for_case("WB-K17")
        service.drain()
        self.assertEqual(len(gateway.calls), 1)
        self.assertTrue(gateway.observed_running)
        running = gateway.observed_running[0]
        self.assertEqual(len(running), 1)
        self.assertEqual(running[0]["state"], "running")
        self.assertTrue(running[0]["idempotency_key"])
        self.assertTrue(running[0]["request_digest"])
        rows = self._model_rows(service)
        self.assertEqual(rows[0]["state"], "completed")
        key = rows[0]["idempotency_key"]
        digest = rows[0]["request_digest"]
        self.assertTrue(key)
        self.assertTrue(digest)

        # Remove only the fast cache row so the next snapshot has to execute the
        # same model task again; key+digest must reuse the completed response.
        with service.storage.transaction() as connection:
            connection.execute(
                "DELETE FROM material_cache WHERE case_id = ?", ("WB-K17",)
            )
        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月12日，双方确认验收事项。"],
            name="验收记录.txt",
        )
        second_job = service.sync_case("WB-K17")["job"]
        service.drain()
        self.assertEqual(service.get_job(second_job["job_id"])["job"]["state"], "completed")
        # Only M002 needed a new gateway call; M001 reused the stored response.
        self.assertEqual(len(gateway.calls), 2)
        m001_requests = [
            call for call in gateway.calls
            if call["materials"][0]["material_id"] == "WB-K17-M001"
        ]
        self.assertEqual(len(m001_requests), 1)
        rows = self._model_rows(service)
        m001_rows = [row for row in rows if row["material_id"] == "WB-K17-M001"]
        self.assertEqual(len(m001_rows), 2)
        self.assertEqual(m001_rows[0]["state"], "completed")
        self.assertEqual(m001_rows[1]["state"], "reused")
        self.assertEqual(m001_rows[1]["idempotency_key"], key)
        self.assertEqual(m001_rows[1]["request_digest"], digest)
        finished = service.get_job(second_job["job_id"])
        self.assertEqual(finished["job"]["model_tasks_used"], 2)

    def test_key_match_with_different_request_digest_is_not_reused(self):
        provider = ControlledProvider()
        fixtures.make_case_and_material(provider)
        gateway = ScriptedGateway()
        service = self.make_budget_service(provider=provider, gateway=gateway)
        fixtures.enable_needed(service)
        job = service.start_for_case("WB-K17")
        service.drain()
        self.assertEqual(len(gateway.calls), 1)
        first = self._model_rows(service)[0]
        self.assertEqual(first["state"], "completed")

        with service.storage.transaction() as connection:
            connection.execute(
                "DELETE FROM material_cache WHERE case_id = ?", ("WB-K17",)
            )
        provider.cases["WB-K17"]["parties"] = ["青禾设备", "明川商贸", "新增当事人"]
        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月13日，双方核对新增事项。"],
            name="新增记录.txt",
        )
        synced = service.sync_case("WB-K17")["job"]
        service.drain()
        self.assertEqual(service.get_job(synced["job_id"])["job"]["state"], "completed")
        m001_requests = [
            call for call in gateway.calls
            if call["materials"][0]["material_id"] == "WB-K17-M001"
        ]
        self.assertEqual(len(m001_requests), 2)
        self.assertEqual(
            m001_requests[0]["idempotency_key"], m001_requests[1]["idempotency_key"]
        )
        rows = [
            row for row in self._model_rows(service)
            if row["material_id"] == "WB-K17-M001"
        ]
        self.assertEqual(len(rows), 2)
        self.assertNotEqual(rows[0]["request_digest"], rows[1]["request_digest"])
        self.assertNotEqual(rows[0]["state"], "reused")

    def test_crash_during_call_marks_unknown_and_requires_explicit_retry(self):
        provider = ControlledProvider()
        fixtures.make_case_and_material(provider)
        crash_gateway = CrashGateway(retry_safe=False, crash=True)
        case_state = CountingCaseState()
        service = self.make_budget_service(
            provider=provider,
            gateway=crash_gateway,
            case_state=case_state,
            max_model_tasks_per_case=1,
            max_model_attempts_per_unit=3,
        )
        fixtures.enable_needed(service)
        job = service.start_for_case("WB-K17")
        self.assertTrue(service.run_one_unit())  # prepare
        with self.assertRaises(CrashDuringCall):
            service.run_one_unit()  # model call crashes mid-flight
        self.assertEqual(crash_gateway.calls, 1)
        rows = self._model_rows(service)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["state"], "running")
        self.assertTrue(rows[0]["idempotency_key"])
        self.assertTrue(rows[0]["request_digest"])

        restarted = self.make_budget_service(
            provider=provider,
            gateway=crash_gateway,
            case_state=case_state,
            db_path=self.db_path,
            max_model_tasks_per_case=1,
            max_model_attempts_per_unit=3,
        )
        rows = self._model_rows(restarted)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["state"], "failed")
        self.assertEqual(rows[0]["error_code"], "MODEL_CALL_OUTCOME_UNKNOWN")
        recovered = restarted.get_job(job["job_id"])
        self.assertEqual(recovered["job"]["state"], "partial_failed")
        model = next(unit for unit in recovered["units"] if unit["kind"] == "model")
        self.assertEqual(model["state"], "failed")
        self.assertEqual(model["error_code"], "MODEL_CALL_OUTCOME_UNKNOWN")
        self.assertEqual(crash_gateway.calls, 1)
        self.assertEqual(self._all_counts(restarted)["revisions"], 0)
        with self.assertRaises(ProcessingNotFound):
            restarted.get_tables("WB-K17")
        restarted.drain()
        self.assertEqual(crash_gateway.calls, 1)

        crash_gateway.crash = False
        retried = restarted.retry_job(job["job_id"])
        self.assertEqual(retried["job"]["state"], "queued")
        restarted.drain()
        self.assertEqual(crash_gateway.calls, 2)
        finished = restarted.get_job(job["job_id"])
        self.assertEqual(finished["job"]["state"], "completed")
        self.assertEqual(finished["job"]["model_tasks_used"], 1)
        rows = self._model_rows(restarted)
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0]["error_code"], "MODEL_CALL_OUTCOME_UNKNOWN")
        self.assertEqual(rows[1]["state"], "completed")
        self.assertEqual(rows[0]["idempotency_key"], rows[1]["idempotency_key"])
        self.assertEqual(restarted.get_tables("WB-K17")["status"], "candidate")

    def test_retry_safe_gateway_recovers_automatically_after_unknown_outcome(self):
        provider = ControlledProvider()
        fixtures.make_case_and_material(provider)
        safe_gateway = CrashGateway(retry_safe=True, crash=True)
        case_state = CountingCaseState()
        service = self.make_budget_service(
            provider=provider,
            gateway=safe_gateway,
            case_state=case_state,
            max_model_tasks_per_case=1,
            max_model_attempts_per_unit=3,
        )
        fixtures.enable_needed(service)
        job = service.start_for_case("WB-K17")
        self.assertTrue(service.run_one_unit())
        with self.assertRaises(CrashDuringCall):
            service.run_one_unit()
        self.assertEqual(safe_gateway.calls, 1)

        restarted = self.make_budget_service(
            provider=provider,
            gateway=safe_gateway,
            case_state=case_state,
            db_path=self.db_path,
            max_model_tasks_per_case=1,
            max_model_attempts_per_unit=3,
        )
        rows = self._model_rows(restarted)
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["state"], "failed")
        self.assertEqual(rows[0]["error_code"], "MODEL_CALL_OUTCOME_UNKNOWN")
        recovered = restarted.get_job(job["job_id"])
        self.assertEqual(recovered["job"]["state"], "queued")
        model = next(unit for unit in recovered["units"] if unit["kind"] == "model")
        self.assertEqual(model["state"], "pending")

        safe_gateway.crash = False
        restarted.drain()
        self.assertEqual(safe_gateway.calls, 2)
        finished = restarted.get_job(job["job_id"])
        self.assertEqual(finished["job"]["state"], "completed")
        self.assertEqual(finished["job"]["model_tasks_used"], 1)
        rows = self._model_rows(restarted)
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0]["error_code"], "MODEL_CALL_OUTCOME_UNKNOWN")
        self.assertEqual(rows[1]["state"], "completed")
        self.assertEqual(restarted.get_tables("WB-K17")["status"], "candidate")

    def test_existing_running_record_blocks_concurrent_resend(self):
        provider = ControlledProvider()
        fixtures.make_case_and_material(provider)
        gateway = ScriptedGateway()
        service = self.make_budget_service(provider=provider, gateway=gateway)
        fixtures.enable_needed(service)
        job = service.start_for_case("WB-K17")
        self.assertTrue(service.run_one_unit())  # prepare
        claimed = service._claim_next_unit()
        self.assertEqual(claimed["unit"]["kind"], "model")
        material_id = claimed["unit"]["material_id"]
        unit_id = claimed["unit"]["unit_id"]
        checkpoint = service._find_prepare_checkpoint(job["job_id"], material_id)
        pages = checkpoint["pages"]
        entry = service._model_entry_for(
            service._snapshot_entries(claimed),
            material_id,
            pages,
            checkpoint,
        )
        case_meta = service._snapshot_case_meta(claimed)
        _, _, _, key = service._model_identity_inputs(
            job["case_id"], material_id, entry, pages
        )
        semantic = service._model_semantic_request(
            job["case_id"], material_id, entry, pages, case_meta
        )
        digest = service_module._sha256_json(semantic)
        with service.storage.transaction() as connection:
            connection.execute(
                "INSERT INTO model_tasks("
                "model_task_id, job_id, unit_id, case_id, material_id, state, "
                "attempts, request_json, response_json, request_digest, "
                "response_digest, idempotency_key, error_code, error_message, "
                "config_json, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, 'running', 1, '{}', NULL, ?, NULL, ?, "
                "NULL, NULL, '{}', ?, ?)",
                (
                    "MT-999999",
                    job["job_id"],
                    "UNIT-OTHER",
                    job["case_id"],
                    material_id,
                    digest,
                    key,
                    "2099-01-01T00:00:00Z",
                    "2099-01-01T00:00:00Z",
                ),
            )
            # Restore the model unit to pending so the same worker can claim it.
            connection.execute(
                "UPDATE units SET state = 'pending', started_at = NULL, "
                "attempts = 0 WHERE unit_id = ?",
                (unit_id,),
            )
            connection.execute(
                "UPDATE jobs SET state = 'queued', current_unit = NULL WHERE job_id = ?",
                (job["job_id"],),
            )
        self.assertTrue(service.run_one_unit())
        self.assertEqual(len(gateway.calls), 0)
        state = service.get_job(job["job_id"])
        model = next(unit for unit in state["units"] if unit["unit_id"] == unit_id)
        self.assertEqual(model["state"], "failed")
        self.assertEqual(model["error_code"], "MODEL_CALL_IN_PROGRESS")
        with service.storage.reader() as connection:
            existing = connection.execute(
                "SELECT * FROM model_tasks WHERE model_task_id = 'MT-999999'"
            ).fetchone()
        self.assertEqual(existing["state"], "running")

    def test_fixture_retry_safe_true_and_http_default_false(self):
        self.assertTrue(FixtureModelGateway().retry_safe)
        self.assertFalse(HttpModelGateway().retry_safe)
        self.assertTrue(HttpModelGateway(retry_safe=True).retry_safe)
        self.assertTrue(build_gateway(get_settings()).retry_safe)


class ContractAndStorageMigrationTests(unittest.TestCase):
    def test_storage_migration_adds_lightweight_columns_and_indexes(self):
        from app.processing.storage import Storage

        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        db_path = Path(tmp.name) / "processing.sqlite3"
        import sqlite3

        connection = sqlite3.connect(str(db_path))
        connection.executescript(
            """
            CREATE TABLE model_tasks (
                model_task_id TEXT PRIMARY KEY,
                job_id TEXT NOT NULL,
                unit_id TEXT NOT NULL,
                case_id TEXT NOT NULL,
                material_id TEXT,
                state TEXT NOT NULL,
                attempts INTEGER NOT NULL DEFAULT 0,
                request_json TEXT,
                response_json TEXT,
                response_digest TEXT,
                error_code TEXT,
                error_message TEXT,
                config_json TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            """
        )
        connection.execute(
            "INSERT INTO model_tasks(model_task_id, job_id, unit_id, case_id, "
            "state, created_at, updated_at) VALUES ('MT-1', 'JOB-1', 'UNIT-1', "
            "'CASE-1', 'completed', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')"
        )
        connection.commit()
        connection.close()

        Storage(db_path)
        connection = sqlite3.connect(str(db_path))
        columns = {
            row[1] for row in connection.execute("PRAGMA table_info(model_tasks)")
        }
        indexes = {
            row[1]: row for row in connection.execute("PRAGMA index_list(model_tasks)")
        }
        legacy = connection.execute(
            "SELECT * FROM model_tasks WHERE model_task_id = 'MT-1'"
        ).fetchone()
        connection.close()
        self.assertIn("idempotency_key", columns)
        self.assertIn("request_digest", columns)
        self.assertIn("idx_model_tasks_idempotency", indexes)
        self.assertIn("idx_model_tasks_lookup", indexes)
        self.assertIn("idx_model_tasks_running_idempotency", indexes)
        self.assertEqual(legacy[0], "MT-1")


if __name__ == "__main__":
    unittest.main()
