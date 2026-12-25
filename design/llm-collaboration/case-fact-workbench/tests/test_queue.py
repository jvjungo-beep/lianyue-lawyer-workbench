"""D13 regression tests: pending snapshot queue during resumable pause.

All tests use temporary SQLite databases, the local synthetic provider and the
scripted/fixture model gateway. No external model or network call is made.
"""
import copy
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TESTS_DIR = Path(__file__).resolve().parent
for entry in (str(ROOT), str(TESTS_DIR)):
    if entry not in sys.path:
        sys.path.insert(0, entry)

from app.processing.service import ProcessingNeededDisabled

import test_processing as fixtures

ControlledProvider = fixtures.ControlledProvider
CountingCaseState = fixtures.CountingCaseState
ScriptedGateway = fixtures.ScriptedGateway
make_case_and_material = fixtures.make_case_and_material
enable_needed = fixtures.enable_needed
processing_table_counts = fixtures.processing_table_counts
DELEGATE = fixtures.DELEGATE


class QueueTests(fixtures.BaseProcessingTest):
    def _pending_rows(self, service, case_id="WB-K17"):
        with service.storage.reader() as connection:
            rows = connection.execute(
                "SELECT * FROM snapshots WHERE case_id = ? AND state = 'pending' "
                "ORDER BY rowid",
                (case_id,),
            ).fetchall()
        return [dict(row) for row in rows]

    def _active_rows(self, service, case_id="WB-K17"):
        with service.storage.reader() as connection:
            rows = connection.execute(
                "SELECT * FROM snapshots WHERE case_id = ? AND active = 1 "
                "ORDER BY rowid",
                (case_id,),
            ).fetchall()
        return [dict(row) for row in rows]

    def _snapshot_row(self, service, snapshot_id):
        with service.storage.reader() as connection:
            row = connection.execute(
                "SELECT * FROM snapshots WHERE snapshot_id = ?", (snapshot_id,)
            ).fetchone()
        return dict(row) if row is not None else None

    def _job_rows_for_snapshot(self, service, snapshot_id):
        with service.storage.reader() as connection:
            rows = connection.execute(
                "SELECT * FROM jobs WHERE snapshot_id = ? ORDER BY rowid",
                (snapshot_id,),
            ).fetchall()
        return [dict(row) for row in rows]

    def _paused_first_job(self, provider=None, gateway=None, run_first=True):
        if provider is None:
            provider = ControlledProvider()
            make_case_and_material(provider)
        case_state = CountingCaseState()
        service = self.make_service(
            provider=provider,
            gateway=gateway or ScriptedGateway(),
            case_state=case_state,
        )
        enable_needed(service)
        job = service.start_for_case("WB-K17")
        if run_first:
            self.assertTrue(service.run_one_unit())
        paused = service.pause_job(job["job_id"])
        self.assertEqual(paused["job"]["state"], "paused")
        self.assertEqual(paused["job"]["pause_reason"], "paused_by_user")
        return provider, case_state, service, job

    def _retry_queued_with_pending(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        failed_once = {"done": False}

        def handler(request, call_number):
            if not failed_once["done"]:
                failed_once["done"] = True
                return ""
            return DELEGATE

        gateway = ScriptedGateway(handler)
        provider, case_state, service, job = self._paused_first_job(
            provider=provider, gateway=gateway
        )
        old_job_id = job["job_id"]
        old_snapshot_id = job["snapshot_id"]
        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"],
            name="对账记录.txt",
        )
        provider.add_material(
            "WB-K17-M003",
            ["合成测试材料（第1页）\n2025年3月11日，双方确认后续安排。"],
            name="补充记录.txt",
        )
        synced = service.sync_case("WB-K17")
        pending_id = synced["pending_snapshot"]["snapshot_id"]
        self.assertEqual(len(synced["pending_snapshot"]["entries"]), 3)

        service.resume_job(old_job_id)
        service.drain()
        self.assertEqual(
            service.get_job(old_job_id)["job"]["state"], "partial_failed"
        )
        self.assertEqual(
            [row["snapshot_id"] for row in self._pending_rows(service)],
            [pending_id],
        )
        self.assertEqual(self._active_rows(service), [])

        retried = service.retry_job(old_job_id)
        self.assertEqual(retried["job"]["state"], "queued")
        self.assertEqual(
            [row["snapshot_id"] for row in self._pending_rows(service)],
            [pending_id],
        )
        self.assertEqual(
            [row["snapshot_id"] for row in self._active_rows(service)],
            [old_snapshot_id],
        )
        return {
            "provider": provider,
            "case_state": case_state,
            "service": service,
            "gateway": gateway,
            "old_job_id": old_job_id,
            "old_snapshot_id": old_snapshot_id,
            "pending_id": pending_id,
        }

    def test_paused_user_sync_persists_single_pending_without_job_and_survives_restart(self):
        provider, case_state, service, job = self._paused_first_job()
        active_snapshot_id = job["snapshot_id"]
        before = processing_table_counts(service)
        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"],
            name="对账记录.txt",
        )

        synced = service.sync_case("WB-K17")
        self.assertEqual(synced["snapshot"]["snapshot_id"], active_snapshot_id)
        self.assertEqual(synced["snapshot"]["state"], "fixed")
        self.assertEqual(synced["job"]["job_id"], job["job_id"])
        self.assertEqual(synced["job"]["state"], "paused")
        self.assertEqual(synced["job"]["pause_reason"], "paused_by_user")
        pending = synced["pending_snapshot"]
        self.assertIsNotNone(pending)
        pending_id = pending["snapshot_id"]
        self.assertNotEqual(pending_id, active_snapshot_id)
        self.assertEqual(pending["state"], "pending")
        self.assertEqual(
            [entry["material_id"] for entry in pending["entries"]],
            ["WB-K17-M001", "WB-K17-M002"],
        )
        self.assertEqual(
            synced["snapshot"]["pending_snapshot"]["snapshot_id"], pending_id
        )

        after = processing_table_counts(service)
        self.assertEqual(after["jobs"], before["jobs"])
        self.assertEqual(after["units"], before["units"])
        self.assertEqual(after["model_tasks"], before["model_tasks"])
        self.assertEqual(after["revisions"], before["revisions"])
        self.assertEqual(after["snapshots"], before["snapshots"] + 1)
        pending_rows = self._pending_rows(service)
        self.assertEqual(len(pending_rows), 1)
        self.assertEqual(pending_rows[0]["snapshot_id"], pending_id)
        self.assertEqual(int(pending_rows[0]["active"]), 0)
        active_rows = self._active_rows(service)
        self.assertEqual(len(active_rows), 1)
        self.assertEqual(active_rows[0]["snapshot_id"], active_snapshot_id)

        # Restart retains the pending row; repeating sync is idempotent and
        # creates no executable job/unit/model work.
        restarted = self.make_service(
            provider=provider,
            gateway=ScriptedGateway(),
            case_state=case_state,
        )
        self.assertEqual(
            [row["snapshot_id"] for row in self._pending_rows(restarted)],
            [pending_id],
        )
        before_repeat = processing_table_counts(restarted)
        repeated = restarted.sync_case("WB-K17")
        self.assertEqual(repeated["pending_snapshot"]["snapshot_id"], pending_id)
        self.assertEqual(processing_table_counts(restarted), before_repeat)
        self.assertEqual(
            [row["snapshot_id"] for row in self._pending_rows(restarted)],
            [pending_id],
        )

    def test_pending_update_idempotency_and_revert_cleanup(self):
        provider, case_state, service, job = self._paused_first_job()
        active_snapshot_id = job["snapshot_id"]
        baseline = processing_table_counts(service)
        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"],
            name="对账记录.txt",
        )
        first = service.sync_case("WB-K17")
        pending_id = first["pending_snapshot"]["snapshot_id"]

        repeated = service.sync_case("WB-K17")
        self.assertEqual(repeated["pending_snapshot"]["snapshot_id"], pending_id)
        self.assertEqual(len(self._pending_rows(service)), 1)
        self.assertEqual(
            processing_table_counts(service)["snapshots"],
            baseline["snapshots"] + 1,
        )

        provider.add_material(
            "WB-K17-M003",
            ["合成测试材料（第1页）\n2025年3月11日，双方确认后续安排。"],
            name="补充记录.txt",
        )
        updated = service.sync_case("WB-K17")
        self.assertEqual(updated["pending_snapshot"]["snapshot_id"], pending_id)
        self.assertEqual(len(updated["pending_snapshot"]["entries"]), 3)
        pending_rows = self._pending_rows(service)
        self.assertEqual(len(pending_rows), 1)
        self.assertIn("WB-K17-M003", pending_rows[0]["manifest_json"])
        self.assertEqual(
            processing_table_counts(service)["snapshots"],
            baseline["snapshots"] + 1,
        )

        # Materials return to the active snapshot digest: pending is removed
        # and no empty batch/job is created.
        provider.materials.pop("WB-K17-M003", None)
        provider.materials.pop("WB-K17-M002", None)
        reverted = service.sync_case("WB-K17")
        self.assertIsNone(reverted["pending_snapshot"])
        self.assertEqual(reverted["snapshot"]["snapshot_id"], active_snapshot_id)
        self.assertEqual(reverted["job"]["job_id"], job["job_id"])
        self.assertEqual(self._pending_rows(service), [])
        self.assertEqual(processing_table_counts(service), baseline)

    def test_resume_does_not_promote_until_old_batch_completes_then_promotes_unique_active(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        gateway = ScriptedGateway()
        provider, case_state, service, job = self._paused_first_job(
            provider=provider, gateway=gateway
        )
        old_job_id = job["job_id"]
        old_snapshot_id = job["snapshot_id"]
        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"],
            name="对账记录.txt",
        )
        synced = service.sync_case("WB-K17")
        pending_id = synced["pending_snapshot"]["snapshot_id"]
        before_resume = processing_table_counts(service)

        resumed = service.resume_job(old_job_id)
        self.assertEqual(resumed["job"]["state"], "queued")
        self.assertEqual(len(self._pending_rows(service)), 1)
        self.assertEqual(self._pending_rows(service)[0]["snapshot_id"], pending_id)
        self.assertEqual(
            [row["snapshot_id"] for row in self._active_rows(service)],
            [old_snapshot_id],
        )
        self.assertEqual(processing_table_counts(service), before_resume)

        # Drive only the old batch until its last unit completes. Promotion
        # happens in the same transaction as the old snapshot closing.
        guard = 0
        while service.get_job(old_job_id)["job"]["state"] != "completed":
            self.assertTrue(service.run_one_unit())
            guard += 1
            self.assertLess(guard, 20)

        self.assertEqual(len(gateway.calls), 1)
        self.assertEqual(
            gateway.calls[0]["materials"][0]["material_id"], "WB-K17-M001"
        )
        old_state = service.get_job(old_job_id)
        self.assertEqual(old_state["job"]["state"], "completed")
        self.assertFalse(
            any(
                unit["material_id"] == "WB-K17-M002"
                for unit in old_state["units"]
            )
        )
        old_snapshot = self._snapshot_row(service, old_snapshot_id)
        self.assertEqual(old_snapshot["state"], "closed")
        self.assertEqual(int(old_snapshot["active"]), 0)

        promoted = self._snapshot_row(service, pending_id)
        self.assertEqual(promoted["state"], "fixed")
        self.assertEqual(int(promoted["active"]), 1)
        self.assertIsNotNone(promoted["fixed_at"])
        self.assertEqual(self._pending_rows(service), [])
        active_rows = self._active_rows(service)
        self.assertEqual(len(active_rows), 1)
        self.assertEqual(active_rows[0]["snapshot_id"], pending_id)

        promoted_jobs = self._job_rows_for_snapshot(service, pending_id)
        self.assertEqual(len(promoted_jobs), 1)
        new_job = promoted_jobs[0]
        self.assertNotEqual(new_job["job_id"], old_job_id)
        self.assertEqual(new_job["state"], "queued")
        new_job_state = service.get_job(new_job["job_id"])
        self.assertTrue(
            any(
                unit["kind"] == "model"
                and unit["material_id"] == "WB-K17-M002"
                for unit in new_job_state["units"]
            )
        )

        service.drain()
        self.assertEqual(service.get_job(new_job["job_id"])["job"]["state"], "completed")
        self.assertEqual(len(gateway.calls), 2)
        self.assertEqual(
            gateway.calls[-1]["materials"][0]["material_id"], "WB-K17-M002"
        )
        tables = service.get_tables("WB-K17")
        self.assertEqual(tables["snapshot_id"], pending_id)
        self.assertEqual(tables["job_id"], new_job["job_id"])
        self.assertEqual(self._active_rows(service), [])
        self.assertEqual(self._pending_rows(service), [])

    def test_model_task_limit_pause_queues_pending_and_resumes_after_limit_raised(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"],
            name="对账记录.txt",
        )
        case_state = CountingCaseState()
        gateway = ScriptedGateway()
        service = self.make_service(
            provider=provider,
            gateway=gateway,
            case_state=case_state,
            max_model_tasks_per_case=1,
        )
        enable_needed(service)
        job = service.start_for_case("WB-K17")
        service.drain()
        paused = service.get_job(job["job_id"])["job"]
        self.assertEqual(paused["state"], "paused")
        self.assertEqual(paused["pause_reason"], "model_task_limit")
        self.assertEqual(len(gateway.calls), 1)
        old_job_id = job["job_id"]

        provider.add_material(
            "WB-K17-M003",
            ["合成测试材料（第1页）\n2025年3月11日，双方确认后续安排。"],
            name="补充记录.txt",
        )
        counts_before = processing_table_counts(service)
        synced = service.sync_case("WB-K17")
        pending_id = synced["pending_snapshot"]["snapshot_id"]
        self.assertEqual(synced["pending_snapshot"]["state"], "pending")
        self.assertEqual(len(synced["pending_snapshot"]["entries"]), 3)
        self.assertEqual(processing_table_counts(service)["jobs"], counts_before["jobs"])
        self.assertEqual(processing_table_counts(service)["units"], counts_before["units"])
        self.assertEqual(len(gateway.calls), 1)
        self.assertEqual(len(self._pending_rows(service)), 1)

        # Resume still obeys D03 gates and does not promote before the old
        # batch finishes; raising the limit allows the old batch then pending.
        gateway2 = ScriptedGateway()
        restarted = self.make_service(
            provider=provider,
            gateway=gateway2,
            case_state=case_state,
            max_model_tasks_per_case=10,
        )
        resumed = restarted.resume_job(old_job_id)
        self.assertEqual(resumed["job"]["state"], "queued")
        self.assertEqual(len(self._pending_rows(restarted)), 1)
        self.assertEqual(
            self._pending_rows(restarted)[0]["snapshot_id"], pending_id
        )
        restarted.drain()
        self.assertEqual(
            restarted.get_job(old_job_id)["job"]["state"], "completed"
        )
        promoted_jobs = self._job_rows_for_snapshot(restarted, pending_id)
        self.assertEqual(len(promoted_jobs), 1)
        self.assertEqual(
            restarted.get_job(promoted_jobs[0]["job_id"])["job"]["state"],
            "completed",
        )
        self.assertTrue(
            any(
                request["materials"][0]["material_id"] == "WB-K17-M003"
                for request in gateway2.calls
            )
        )
        old_snapshot = self._snapshot_row(restarted, job["snapshot_id"])
        self.assertEqual(old_snapshot["state"], "closed")
        self.assertEqual(int(old_snapshot["active"]), 0)
        self.assertEqual(self._pending_rows(restarted), [])
        self.assertEqual(
            restarted.get_tables("WB-K17")["snapshot_id"], pending_id
        )

    def test_waiting_material_paused_snapshot_null_dedup_and_binds_same_job(self):
        provider = ControlledProvider()
        provider.add_case()
        gateway = ScriptedGateway()
        service = self.make_service(provider=provider, gateway=gateway)
        enable_needed(service)
        waiting = service.start_for_case("WB-K17")
        self.assertEqual(waiting["state"], "waiting_material")
        self.assertIsNone(waiting["snapshot_id"])
        paused = service.pause_job(waiting["job_id"])
        self.assertEqual(paused["job"]["state"], "paused")
        self.assertEqual(paused["job"]["pause_reason"], "paused_by_user")
        self.assertIsNone(paused["job"]["snapshot_id"])

        # Still no materials: keep the same paused waiting job, no new job.
        empty_sync = service.sync_case("WB-K17")
        self.assertEqual(empty_sync["job"]["job_id"], waiting["job_id"])
        self.assertEqual(empty_sync["job"]["state"], "paused")
        self.assertEqual(empty_sync["job"]["pause_reason"], "paused_by_user")
        self.assertIsNone(empty_sync["snapshot"])
        self.assertEqual(processing_table_counts(service)["jobs"], 1)
        self.assertEqual(processing_table_counts(service)["snapshots"], 0)

        # Still scanning: keep the same paused waiting job, no snapshot/job.
        provider.add_material("WB-K17-M001", [""], scan_status="scanning")
        scanning_sync = service.sync_case("WB-K17")
        self.assertEqual(scanning_sync["job"]["job_id"], waiting["job_id"])
        self.assertEqual(scanning_sync["job"]["state"], "paused")
        self.assertIsNone(scanning_sync["snapshot"])
        self.assertEqual(processing_table_counts(service)["jobs"], 1)
        self.assertEqual(processing_table_counts(service)["snapshots"], 0)

        provider.update_material(
            "WB-K17-M001",
            scan_status="completed",
            pages=[
                "合成测试材料（第1页）\n"
                "2025年3月2日，青禾设备向明川商贸出具订单。"
            ],
        )
        synced = service.sync_case("WB-K17")
        self.assertEqual(synced["job"]["job_id"], waiting["job_id"])
        self.assertEqual(synced["job"]["state"], "paused")
        self.assertEqual(synced["job"]["pause_reason"], "paused_by_user")
        self.assertIsNone(synced["pending_snapshot"])
        snapshot_id = synced["snapshot"]["snapshot_id"]
        self.assertEqual(synced["snapshot"]["state"], "fixed")
        self.assertEqual(processing_table_counts(service)["jobs"], 1)
        self.assertEqual(processing_table_counts(service)["snapshots"], 1)
        with service.storage.reader() as connection:
            job_row = connection.execute(
                "SELECT state, pause_reason, cancel_requested, snapshot_id "
                "FROM jobs WHERE job_id = ?",
                (waiting["job_id"],),
            ).fetchone()
        self.assertEqual(job_row["state"], "paused")
        self.assertEqual(job_row["pause_reason"], "paused_by_user")
        self.assertEqual(int(job_row["cancel_requested"]), 0)
        self.assertEqual(job_row["snapshot_id"], snapshot_id)
        units_after_bind = processing_table_counts(service)["units"]
        self.assertGreater(units_after_bind, 0)

        repeated = service.sync_case("WB-K17")
        self.assertEqual(repeated["job"]["job_id"], waiting["job_id"])
        self.assertEqual(repeated["job"]["state"], "paused")
        self.assertEqual(repeated["snapshot"]["snapshot_id"], snapshot_id)
        self.assertEqual(processing_table_counts(service)["jobs"], 1)
        self.assertEqual(processing_table_counts(service)["snapshots"], 1)
        self.assertEqual(processing_table_counts(service)["units"], units_after_bind)

        resumed = service.resume_job(waiting["job_id"])
        self.assertEqual(resumed["job"]["state"], "queued")
        service.drain()
        finished = service.get_job(waiting["job_id"])
        self.assertEqual(finished["job"]["state"], "completed")
        self.assertEqual(processing_table_counts(service)["jobs"], 1)
        self.assertEqual(len(gateway.calls), 1)
        self.assertEqual(service.get_tables("WB-K17")["status"], "candidate")

    def test_needed_false_blocks_sync_and_pending_promotion_until_reenabled(self):
        provider, case_state, service, job = self._paused_first_job()
        old_job_id = job["job_id"]
        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"],
            name="对账记录.txt",
        )
        synced = service.sync_case("WB-K17")
        pending_id = synced["pending_snapshot"]["snapshot_id"]

        state = service._get_case_state()
        current = state.get_needed("WB-K17")
        state.set_needed("WB-K17", False, current["state_version"], "tester")
        before = processing_table_counts(service)
        with self.assertRaises(ProcessingNeededDisabled):
            service.sync_case("WB-K17")
        self.assertEqual(processing_table_counts(service), before)
        self.assertEqual(
            [row["snapshot_id"] for row in self._pending_rows(service)],
            [pending_id],
        )

        # Complete the old batch while needed=false: pending must stay queued.
        current = state.get_needed("WB-K17")
        state.set_needed("WB-K17", True, current["state_version"], "tester")
        resumed = service.resume_job(old_job_id)
        self.assertEqual(resumed["job"]["state"], "queued")
        current = state.get_needed("WB-K17")
        state.set_needed("WB-K17", False, current["state_version"], "tester")
        service.drain()
        self.assertEqual(service.get_job(old_job_id)["job"]["state"], "completed")
        self.assertEqual(self._pending_rows(service)[0]["snapshot_id"], pending_id)
        self.assertEqual(self._active_rows(service), [])
        self.assertEqual(len(self._job_rows_for_snapshot(service, pending_id)), 0)

        # Re-enable need: start_for_case promotes the persisted pending snapshot.
        current = state.get_needed("WB-K17")
        state.set_needed("WB-K17", True, current["state_version"], "tester")
        new_job = service.start_for_case("WB-K17")
        self.assertNotEqual(new_job["job_id"], old_job_id)
        self.assertEqual(new_job["state"], "queued")
        self.assertEqual(new_job["snapshot_id"], pending_id)
        pending_row = self._snapshot_row(service, pending_id)
        self.assertEqual(pending_row["state"], "fixed")
        self.assertEqual(int(pending_row["active"]), 1)
        self.assertEqual(len(self._active_rows(service)), 1)
        self.assertEqual(self._pending_rows(service), [])
        service.drain()
        self.assertEqual(service.get_job(new_job["job_id"])["job"]["state"], "completed")
        self.assertEqual(service.get_tables("WB-K17")["snapshot_id"], pending_id)

    def test_needed_cancelled_reenable_with_pending_supersedes_old_and_updates_pending(self):
        provider, case_state, service, job = self._paused_first_job()
        old_job_id = job["job_id"]
        old_snapshot_id = job["snapshot_id"]
        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"],
            name="对账记录.txt",
        )
        synced = service.sync_case("WB-K17")
        pending_id = synced["pending_snapshot"]["snapshot_id"]
        cancelled = service.cancel_for_case("WB-K17")
        self.assertEqual(cancelled["state"], "paused")
        self.assertEqual(cancelled["pause_reason"], "needed_cancelled")
        self.assertEqual(len(self._pending_rows(service)), 1)

        # Materials change again before re-enable; pending updates in place.
        provider.add_material(
            "WB-K17-M003",
            ["合成测试材料（第1页）\n2025年3月11日，双方确认后续安排。"],
            name="补充记录.txt",
        )
        new_job = service.start_for_case("WB-K17")
        self.assertNotEqual(new_job["job_id"], old_job_id)
        self.assertEqual(new_job["state"], "queued")
        self.assertEqual(new_job["snapshot_id"], pending_id)
        old_job = service.get_job(old_job_id)["job"]
        self.assertEqual(old_job["state"], "paused")
        self.assertEqual(old_job["pause_reason"], "superseded")
        old_snapshot = self._snapshot_row(service, old_snapshot_id)
        self.assertEqual(old_snapshot["state"], "superseded")
        self.assertEqual(int(old_snapshot["active"]), 0)
        promoted = self._snapshot_row(service, pending_id)
        self.assertEqual(promoted["state"], "fixed")
        self.assertEqual(int(promoted["active"]), 1)
        self.assertIn("WB-K17-M003", promoted["manifest_json"])
        active_rows = self._active_rows(service)
        self.assertEqual(len(active_rows), 1)
        self.assertEqual(active_rows[0]["snapshot_id"], pending_id)
        self.assertEqual(self._pending_rows(service), [])
        service.drain()
        self.assertEqual(service.get_job(new_job["job_id"])["job"]["state"], "completed")
        self.assertEqual(service.get_tables("WB-K17")["snapshot_id"], pending_id)

    def test_partial_failed_keeps_pending_without_parallel_and_promotes_after_retry_completion(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        failed_once = {"done": False}

        def handler(request, call_number):
            if not failed_once["done"]:
                failed_once["done"] = True
                return ""
            return DELEGATE

        gateway = ScriptedGateway(handler)
        provider, case_state, service, job = self._paused_first_job(
            provider=provider, gateway=gateway
        )
        old_job_id = job["job_id"]
        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"],
            name="对账记录.txt",
        )
        synced = service.sync_case("WB-K17")
        pending_id = synced["pending_snapshot"]["snapshot_id"]

        service.resume_job(old_job_id)
        service.drain()
        partial = service.get_job(old_job_id)["job"]
        self.assertEqual(partial["state"], "partial_failed")
        self.assertEqual(self._active_rows(service), [])
        self.assertEqual(
            [row["snapshot_id"] for row in self._pending_rows(service)],
            [pending_id],
        )
        self.assertEqual(
            len(self._job_rows_for_snapshot(service, pending_id)), 0
        )
        self.assertEqual(len(gateway.calls), 1)
        self.assertEqual(
            gateway.calls[0]["materials"][0]["material_id"], "WB-K17-M001"
        )

        # Explicit sync during partial_failed updates the single pending row
        # without promoting a parallel second active job.
        provider.add_material(
            "WB-K17-M003",
            ["合成测试材料（第1页）\n2025年3月11日，双方确认后续安排。"],
            name="补充记录.txt",
        )
        synced_partial = service.sync_case("WB-K17")
        self.assertEqual(
            synced_partial["pending_snapshot"]["snapshot_id"], pending_id
        )
        self.assertEqual(synced_partial["pending_snapshot"]["state"], "pending")
        self.assertEqual(synced_partial["job"]["job_id"], old_job_id)
        self.assertEqual(synced_partial["job"]["state"], "partial_failed")
        self.assertEqual(
            len(synced_partial["pending_snapshot"]["entries"]), 3
        )
        self.assertEqual(self._active_rows(service), [])
        self.assertEqual(
            len(self._job_rows_for_snapshot(service, pending_id)), 0
        )
        self.assertEqual(len(self._pending_rows(service)), 1)

        retried = service.retry_job(old_job_id)
        self.assertEqual(retried["job"]["state"], "queued")
        self.assertEqual(len(self._active_rows(service)), 1)
        self.assertEqual(
            self._active_rows(service)[0]["snapshot_id"], job["snapshot_id"]
        )
        self.assertEqual(
            [row["snapshot_id"] for row in self._pending_rows(service)],
            [pending_id],
        )
        self.assertEqual(
            len(self._job_rows_for_snapshot(service, pending_id)), 0
        )
        service.drain()
        self.assertEqual(service.get_job(old_job_id)["job"]["state"], "completed")
        promoted_jobs = self._job_rows_for_snapshot(service, pending_id)
        self.assertEqual(len(promoted_jobs), 1)
        self.assertEqual(
            service.get_job(promoted_jobs[0]["job_id"])["job"]["state"],
            "completed",
        )
        self.assertEqual(self._pending_rows(service), [])
        self.assertEqual(self._active_rows(service), [])
        self.assertTrue(
            any(
                request["materials"][0]["material_id"] == "WB-K17-M003"
                for request in gateway.calls
            )
        )
        tables = service.get_tables("WB-K17")
        self.assertEqual(tables["snapshot_id"], pending_id)
        self.assertEqual(tables["job_id"], promoted_jobs[0]["job_id"])

    def test_retry_queued_sync_updates_existing_pending_in_place_and_promotes_with_new_material(self):
        ctx = self._retry_queued_with_pending()
        service = ctx["service"]
        provider = ctx["provider"]
        gateway = ctx["gateway"]
        old_job_id = ctx["old_job_id"]
        old_snapshot_id = ctx["old_snapshot_id"]
        pending_id = ctx["pending_id"]

        pending_before = self._snapshot_row(service, pending_id)
        active_before = self._snapshot_row(service, old_snapshot_id)
        counts_before = processing_table_counts(service)
        calls_before = len(gateway.calls)

        provider.add_material(
            "WB-K17-M004",
            ["合成测试材料（第1页）\n2025年3月12日，双方签署补充确认单。"],
            name="补充确认.txt",
        )
        synced = service.sync_case("WB-K17")
        pending = synced["pending_snapshot"]
        self.assertEqual(pending["snapshot_id"], pending_id)
        self.assertEqual(pending["state"], "pending")
        self.assertEqual(
            [entry["material_id"] for entry in pending["entries"]],
            ["WB-K17-M001", "WB-K17-M002", "WB-K17-M003", "WB-K17-M004"],
        )
        self.assertEqual(synced["snapshot"]["snapshot_id"], old_snapshot_id)
        self.assertEqual(
            synced["snapshot"]["manifest_digest"],
            active_before["manifest_digest"],
        )
        self.assertEqual(
            [entry["material_id"] for entry in synced["snapshot"]["entries"]],
            ["WB-K17-M001"],
        )
        self.assertEqual(synced["job"]["job_id"], old_job_id)
        self.assertEqual(synced["job"]["state"], "queued")
        self.assertEqual(synced["snapshot"]["pending_snapshot"], pending)

        pending_rows = self._pending_rows(service)
        self.assertEqual(len(pending_rows), 1)
        self.assertEqual(pending_rows[0]["snapshot_id"], pending_id)
        self.assertEqual(pending_rows[0]["state"], "pending")
        self.assertEqual(int(pending_rows[0]["active"]), 0)
        self.assertIn("WB-K17-M004", pending_rows[0]["manifest_json"])
        self.assertNotEqual(
            pending_rows[0]["manifest_digest"],
            pending_before["manifest_digest"],
        )
        self.assertEqual(
            pending_rows[0]["manifest_digest"], pending["manifest_digest"]
        )
        active_after = self._snapshot_row(service, old_snapshot_id)
        self.assertEqual(
            active_after["manifest_json"], active_before["manifest_json"]
        )
        self.assertEqual(
            active_after["manifest_digest"], active_before["manifest_digest"]
        )
        self.assertEqual(processing_table_counts(service), counts_before)
        self.assertEqual(len(gateway.calls), calls_before)
        self.assertFalse(
            any(
                unit["material_id"] == "WB-K17-M004"
                for unit in service.get_job(old_job_id)["units"]
            )
        )

        # Completing the old retried batch promotes the already-updated
        # pending snapshot to a single active snapshot/job containing M004.
        guard = 0
        while service.get_job(old_job_id)["job"]["state"] != "completed":
            self.assertTrue(service.run_one_unit())
            guard += 1
            self.assertLess(guard, 20)
        promoted_row = self._snapshot_row(service, pending_id)
        self.assertEqual(promoted_row["state"], "fixed")
        self.assertEqual(int(promoted_row["active"]), 1)
        self.assertIn("WB-K17-M004", promoted_row["manifest_json"])
        self.assertEqual(self._pending_rows(service), [])
        active_rows = self._active_rows(service)
        self.assertEqual(len(active_rows), 1)
        self.assertEqual(active_rows[0]["snapshot_id"], pending_id)
        promoted_jobs = self._job_rows_for_snapshot(service, pending_id)
        self.assertEqual(len(promoted_jobs), 1)
        new_job_id = promoted_jobs[0]["job_id"]
        self.assertNotEqual(new_job_id, old_job_id)
        self.assertTrue(
            any(
                unit["kind"] == "model"
                and unit["material_id"] == "WB-K17-M004"
                for unit in service.get_job(new_job_id)["units"]
            )
        )
        service.drain()
        self.assertEqual(
            service.get_job(new_job_id)["job"]["state"], "completed"
        )
        self.assertTrue(
            any(
                request["materials"][0]["material_id"] == "WB-K17-M004"
                for request in gateway.calls
            )
        )
        self.assertEqual(service.get_tables("WB-K17")["snapshot_id"], pending_id)

    def test_retry_queued_pending_update_does_not_promote_when_needed_disabled(self):
        ctx = self._retry_queued_with_pending()
        service = ctx["service"]
        provider = ctx["provider"]
        old_job_id = ctx["old_job_id"]
        pending_id = ctx["pending_id"]

        provider.add_material(
            "WB-K17-M004",
            ["合成测试材料（第1页）\n2025年3月12日，双方签署补充确认单。"],
            name="补充确认.txt",
        )
        synced = service.sync_case("WB-K17")
        self.assertEqual(synced["pending_snapshot"]["snapshot_id"], pending_id)
        self.assertEqual(
            [entry["material_id"] for entry in synced["pending_snapshot"]["entries"]],
            ["WB-K17-M001", "WB-K17-M002", "WB-K17-M003", "WB-K17-M004"],
        )
        self.assertEqual(len(self._pending_rows(service)), 1)

        state = service._get_case_state()
        current = state.get_needed("WB-K17")
        state.set_needed("WB-K17", False, current["state_version"], "tester")
        service.drain()
        self.assertEqual(
            service.get_job(old_job_id)["job"]["state"], "completed"
        )
        self.assertEqual(
            self._snapshot_row(service, ctx["old_snapshot_id"])["state"], "closed"
        )
        pending_rows = self._pending_rows(service)
        self.assertEqual(len(pending_rows), 1)
        self.assertEqual(pending_rows[0]["snapshot_id"], pending_id)
        self.assertEqual(pending_rows[0]["state"], "pending")
        self.assertEqual(int(pending_rows[0]["active"]), 0)
        self.assertIn("WB-K17-M004", pending_rows[0]["manifest_json"])
        self.assertEqual(self._active_rows(service), [])
        self.assertEqual(
            self._job_rows_for_snapshot(service, pending_id), []
        )

    def test_cancel_with_pending_only_pauses_active_job(self):
        provider, case_state, service, job = self._paused_first_job()
        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"],
            name="对账记录.txt",
        )
        synced = service.sync_case("WB-K17")
        pending_id = synced["pending_snapshot"]["snapshot_id"]
        counts_before = processing_table_counts(service)
        cancelled = service.cancel_for_case("WB-K17")
        self.assertEqual(cancelled["job_id"], job["job_id"])
        self.assertEqual(cancelled["state"], "paused")
        self.assertEqual(cancelled["pause_reason"], "needed_cancelled")
        self.assertEqual(processing_table_counts(service), counts_before)
        self.assertEqual(
            [row["snapshot_id"] for row in self._pending_rows(service)],
            [pending_id],
        )
        self.assertEqual(
            [row["snapshot_id"] for row in self._active_rows(service)],
            [job["snapshot_id"]],
        )
        self.assertEqual(len(self._job_rows_for_snapshot(service, pending_id)), 0)

    def test_running_sync_keeps_current_snapshot_without_creating_pending(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        gateway = ScriptedGateway()
        service = self.make_service(provider=provider, gateway=gateway)
        enable_needed(service)
        job = service.start_for_case("WB-K17")
        self.assertEqual(job["state"], "queued")
        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"],
            name="对账记录.txt",
        )
        synced = service.sync_case("WB-K17")
        self.assertIsNone(synced["pending_snapshot"])
        self.assertEqual(synced["snapshot"]["snapshot_id"], job["snapshot_id"])
        self.assertEqual(len(synced["snapshot"]["entries"]), 1)
        self.assertEqual(synced["job"]["job_id"], job["job_id"])
        self.assertEqual(self._pending_rows(service), [])
        self.assertEqual(processing_table_counts(service)["jobs"], 1)


class QueueFrontendStaticTests(unittest.TestCase):
    def test_run_sync_parses_pending_snapshot_and_prompts_queued(self):
        js_path = (
            ROOT / "app" / "static" / "app.js"
        )
        source = js_path.read_text(encoding="utf-8")
        self.assertIn("pending_snapshot", source)
        self.assertIn("data.pending_snapshot", source)
        self.assertIn("snapshot && snapshot.pending_snapshot", source)
        self.assertIn("已记录变更并排队，将在当前批次结束后处理", source)
        self.assertIn(
            "`已记录变更并排队，将在当前批次结束后处理（快照 ${pendingSnapshotId}）。`",
            source,
        )
        run_sync = source[
            source.index("async function runSync") : source.index(
                "function renderTablesStatusBar"
            )
        ]
        pending_branch = run_sync.index("if (pendingSnapshot)")
        synced_branch = run_sync.index("message = `已同步案卷变更，快照")
        self.assertLess(pending_branch, synced_branch)

    def test_contract_documents_pending_snapshot_and_pause_queue(self):
        contract_path = ROOT.parent / "WORKBENCH_MVP_CONTRACT.md"
        contract = contract_path.read_text(encoding="utf-8")
        for marker in (
            "pending_snapshot",
            "state='pending'",
            "active=0",
            "pause",
            "resumable",
            "partial_failed",
        ):
            self.assertIn(marker, contract)


if __name__ == "__main__":
    unittest.main()
