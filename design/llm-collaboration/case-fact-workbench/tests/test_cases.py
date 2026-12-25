"""A 侧适配层测试：搜索、只读案卷、需办共享状态、唯一绑定与 cases API。"""
from __future__ import annotations

import os
import shutil
import sqlite3
import sys
import tempfile
import types
import unittest
from concurrent.futures import ThreadPoolExecutor

from fastapi.testclient import TestClient

_ORIGINAL_DB_ENV = os.environ.get("WORKBENCH_DB_PATH")
_ORIGINAL_AUTOSTART = os.environ.get("CASE_FACT_PROCESSING_AUTOSTART")
_TMP_ROOT = tempfile.mkdtemp(prefix="workbench-adapter-tests-")
os.environ["WORKBENCH_DB_PATH"] = os.path.join(_TMP_ROOT, "module-import.sqlite3")
os.environ["CASE_FACT_PROCESSING_AUTOSTART"] = "0"

from app.case_state import CaseStateVersionConflict, get_case_state  # noqa: E402
from app.db import connect, ensure_db, reset_initialization_cache  # noqa: E402
from app.main import create_app  # noqa: E402
from app.workbench import (  # noqa: E402
    WorkbenchNotFound,
    WorkbenchProvider,
    get_provider,
    reset_provider,
)


def tearDownModule():
    if _ORIGINAL_DB_ENV is None:
        os.environ.pop("WORKBENCH_DB_PATH", None)
    else:
        os.environ["WORKBENCH_DB_PATH"] = _ORIGINAL_DB_ENV
    if _ORIGINAL_AUTOSTART is None:
        os.environ.pop("CASE_FACT_PROCESSING_AUTOSTART", None)
    else:
        os.environ["CASE_FACT_PROCESSING_AUTOSTART"] = _ORIGINAL_AUTOSTART
    reset_initialization_cache()
    reset_provider()
    shutil.rmtree(_TMP_ROOT, ignore_errors=True)


class AdapterTestBase(unittest.TestCase):
    def setUp(self):
        self._case_tmp = tempfile.TemporaryDirectory(prefix="case-", dir=_TMP_ROOT)
        os.environ["WORKBENCH_DB_PATH"] = os.path.join(self._case_tmp.name, "workbench.sqlite3")
        reset_initialization_cache()
        reset_provider()
        self.app = create_app()
        self.client = TestClient(self.app)
        self._injected_modules = {}
        self._injected_order = []

    def tearDown(self):
        self.client.close()
        for name in reversed(self._injected_order):
            original = self._injected_modules.get(name)
            if original is None:
                sys.modules.pop(name, None)
            else:
                sys.modules[name] = original
        self._injected_modules = {}
        self._injected_order = []
        self._case_tmp.cleanup()

    def inject_processing(self, fake_service):
        names = ["app.processing.service", "app.processing"]
        if not self._injected_order:
            self._injected_modules = {
                name: sys.modules.get(name) for name in names
            }
            self._injected_order = names
        package = types.ModuleType("app.processing")
        package.__path__ = []  # type: ignore[attr-defined]
        service_module = types.ModuleType("app.processing.service")
        service_module.get_processing_service = lambda: fake_service  # type: ignore[attr-defined]
        service_module.get_processing_query = lambda: fake_service  # type: ignore[attr-defined]
        package.service = service_module  # type: ignore[attr-defined]
        sys.modules["app.processing"] = package
        sys.modules["app.processing.service"] = service_module


class ProviderContractTests(AdapterTestBase):
    def test_provider_public_interface_and_read_only_data(self):
        provider = get_provider()
        self.assertIsInstance(provider, WorkbenchProvider)

        result = provider.search_cases("合测001", 1, 20)
        self.assertEqual(result["total"], 1)
        case = result["items"][0]
        self.assertEqual(case["case_id"], "WB-K17")
        self.assertEqual(case["case_number"], "（2025）合测001号")
        self.assertEqual(case["parties"], ["青禾设备", "明川商贸"])
        self.assertTrue(case["can_edit"])
        self.assertEqual(case["scan_status"], "completed")
        self.assertEqual(case["scanned_files"], 2)
        self.assertEqual(case["scanned_pages"], 4)
        self.assertEqual(case["ocr_pages"], 4)

        # 返回副本，调用方修改不会污染 provider 缓存。
        case["name"] = "被修改"
        self.assertNotEqual(provider.get_case("WB-K17")["name"], "被修改")

        materials = provider.list_materials("WB-K17")
        self.assertEqual(len(materials), 2)
        material = materials[0]
        for field in (
            "material_id",
            "case_id",
            "name",
            "file_version",
            "content_digest",
            "page_count",
            "scan_status",
            "ocr_status",
            "ocr_version",
        ):
            self.assertIn(field, material)
        self.assertTrue(material["content_digest"].startswith("sha256:"))
        self.assertEqual(material["page_count"], 2)
        self.assertEqual(material["ocr_version"], "fixture-v1")

        full_text = provider.read_material_text(material["material_id"])
        self.assertIn("合成测试材料", full_text)
        page_two = provider.read_material_text(material["material_id"], 2)
        self.assertIn("补送单", page_two)

        page = provider.get_page(material["material_id"], 1)
        self.assertEqual(
            set(page.keys()),
            {"material_id", "name", "page_no", "text", "preview_url", "source_version"},
        )
        self.assertEqual(page["source_version"], "v1")
        self.assertEqual(page["preview_url"], "/api/materials/WB-K17-M001/pages/1/preview")
        self.assertIn("合成测试材料", page["text"])

        with self.assertRaises(WorkbenchNotFound):
            provider.get_case("NO-SUCH")
        with self.assertRaises(WorkbenchNotFound):
            provider.list_materials("NO-SUCH")
        with self.assertRaises(WorkbenchNotFound):
            provider.read_material_text("NO-SUCH")
        with self.assertRaises(WorkbenchNotFound):
            provider.get_page(material["material_id"], 3)
        with self.assertRaises(WorkbenchNotFound):
            provider.get_page(material["material_id"], 0)


class CasesApiTests(AdapterTestBase):
    def test_health_and_search_by_number_name_party_with_pagination(self):
        response = self.client.get("/api/health")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), {"status": "ok"})

        response = self.client.get("/api/cases", params={"q": "合测001"})
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(payload["page"], 1)
        self.assertEqual(payload["page_size"], 20)
        self.assertEqual(payload["total"], 1)
        item = payload["items"][0]
        self.assertEqual(item["case_id"], "WB-K17")
        self.assertFalse(item["needed"]["needed"])
        self.assertEqual(item["needed"]["state_version"], 1)
        self.assertEqual(item["needed"]["effective_state"], "disabled")
        self.assertEqual(item["processing_status"], "idle")
        self.assertEqual(item["result_status"], "none")

        response = self.client.get("/api/cases", params={"q": "海岚建材"})
        self.assertEqual(response.json()["total"], 1)
        self.assertEqual(response.json()["items"][0]["case_id"], "WB-K18")
        self.assertEqual(response.json()["items"][0]["scan_status"], "scanning")
        self.assertEqual(response.json()["items"][0]["scanned_files"], 0)

        response = self.client.get("/api/cases", params={"q": "青禾设备"})
        ids = [item["case_id"] for item in response.json()["items"]]
        self.assertEqual(response.json()["total"], 3)
        self.assertEqual(ids, ["WB-K17", "WB-K20", "WB-K21"])

        response = self.client.get("/api/cases", params={"q": "合测", "page": 2, "page_size": 2})
        payload = response.json()
        self.assertEqual(payload["total"], 5)
        self.assertEqual(payload["page"], 2)
        self.assertEqual(payload["page_size"], 2)
        self.assertEqual([item["case_id"] for item in payload["items"]], ["WB-K19", "WB-K20"])

        response = self.client.get("/api/cases", params={"q": "不存在的案件"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["items"], [])
        self.assertEqual(response.json()["total"], 0)

        self.assertEqual(self.client.get("/api/cases", params={"page_size": 0}).status_code, 422)

    def test_overview_materials_pages_and_preview(self):
        response = self.client.get("/api/cases/WB-K17/overview")
        self.assertEqual(response.status_code, 200)
        overview = response.json()
        self.assertEqual(set(overview.keys()), {"case", "materials", "needed", "job", "result"})
        self.assertEqual(overview["case"]["case_id"], "WB-K17")
        self.assertEqual(len(overview["materials"]), 2)
        self.assertFalse(overview["needed"]["needed"])
        self.assertIsNone(overview["job"])
        self.assertIsNone(overview["result"])

        response = self.client.get("/api/cases/WB-K17/materials")
        self.assertEqual(response.status_code, 200)
        materials = response.json()["items"]
        self.assertEqual(materials, overview["materials"])
        self.assertEqual(materials[0]["material_id"], "WB-K17-M001")

        response = self.client.get("/api/materials/WB-K17-M001/pages/1")
        self.assertEqual(response.status_code, 200)
        page = response.json()
        self.assertEqual(
            set(page.keys()),
            {"material_id", "name", "page_no", "text", "preview_url", "source_version"},
        )
        self.assertEqual(page["material_id"], "WB-K17-M001")
        self.assertEqual(page["page_no"], 1)
        self.assertIn("合成测试材料", page["text"])
        self.assertEqual(page["preview_url"], "/api/materials/WB-K17-M001/pages/1/preview")

        preview = self.client.get(page["preview_url"])
        self.assertEqual(preview.status_code, 200)
        self.assertTrue(preview.headers["content-type"].startswith("image/svg+xml"))
        self.assertIn("合成测试页", preview.text)
        self.assertIn("<svg", preview.text)

        self.assertEqual(self.client.get("/api/materials/WB-K17-M001/pages/2").status_code, 200)
        self.assertEqual(self.client.get("/api/materials/WB-K17-M001/pages/0").status_code, 404)
        self.assertEqual(self.client.get("/api/materials/WB-K17-M001/pages/3").status_code, 404)
        self.assertEqual(self.client.get("/api/materials/UNKNOWN/pages/1").status_code, 404)
        self.assertEqual(self.client.get("/api/cases/UNKNOWN/overview").status_code, 404)
        self.assertEqual(self.client.get("/api/cases/UNKNOWN/materials").status_code, 404)

        no_materials = self.client.get("/api/cases/WB-K18/materials")
        self.assertEqual(no_materials.status_code, 200)
        self.assertEqual(no_materials.json(), {"items": []})

        pending_ocr = self.client.get("/api/cases/WB-K20/materials").json()["items"]
        self.assertEqual(pending_ocr[0]["ocr_status"], "pending")

    def test_needed_shared_state_version_conflict_and_binding(self):
        class NullProcessingService:
            def start_for_case(self, case_id):
                return None

            def cancel_for_case(self, case_id):
                return None

            def get_case_summary(self, case_id):
                return {"job": None, "result": None}

            def get_case_summaries(self, case_ids):
                return {case_id: {"job": None, "result": None} for case_id in case_ids}

        self.inject_processing(NullProcessingService())
        state = get_case_state()
        initial = state.get_needed("WB-K17")
        self.assertFalse(initial["needed"])
        self.assertEqual(initial["state_version"], 1)
        self.assertEqual(initial["effective_state"], "disabled")
        self.assertIsNone(initial["marked_by"])
        self.assertIsNone(initial["marked_at"])

        response = self.client.put(
            "/api/cases/WB-K17/needed",
            json={"needed": True, "expected_version": 1},
            headers={"X-Actor": "reviewer-zhang"},
        )
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(set(payload.keys()), {"needed", "job"})
        needed = payload["needed"]
        self.assertTrue(needed["needed"])
        self.assertEqual(needed["state_version"], 2)
        self.assertEqual(needed["effective_state"], "monitoring")
        self.assertEqual(needed["marked_by"], "reviewer-zhang")
        self.assertIsNotNone(needed["marked_at"])
        self.assertIsNone(payload["job"])

        # 案件级共享状态：另一个客户端/会话读取到同一版本和标记人。
        with TestClient(self.app) as second_client:
            overview = second_client.get("/api/cases/WB-K17/overview").json()
        self.assertTrue(overview["needed"]["needed"])
        self.assertEqual(overview["needed"]["state_version"], 2)
        self.assertEqual(overview["needed"]["marked_by"], "reviewer-zhang")

        binding = state.get_binding("WB-K17")
        self.assertIsNotNone(binding)
        self.assertEqual(binding["workbench_case_id"], "WB-K17")
        self.assertEqual(binding["binding_status"], "active")
        self.assertEqual(binding["bound_by"], "reviewer-zhang")
        again = state.get_or_create_binding("WB-K17", "另一个显示名称")
        self.assertEqual(again["reader_case_id"], binding["reader_case_id"])

        conflict = self.client.put(
            "/api/cases/WB-K17/needed",
            json={"needed": True, "expected_version": 1},
        )
        self.assertEqual(conflict.status_code, 409)
        detail = conflict.json()["detail"]
        self.assertEqual(detail["code"], "state_version_conflict")
        self.assertEqual(detail["current"]["state_version"], 2)
        self.assertEqual(state.get_needed("WB-K17")["state_version"], 2)

        response = self.client.put(
            "/api/cases/WB-K17/needed",
            json={"needed": True, "expected_version": 2, "actor": "李复核"},
        )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["needed"]["state_version"], 3)
        self.assertEqual(response.json()["needed"]["marked_by"], "李复核")
        self.assertEqual(state.get_binding("WB-K17")["reader_case_id"], binding["reader_case_id"])

        waiting = self.client.put(
            "/api/cases/WB-K18/needed",
            json={"needed": True, "expected_version": 1},
        )
        self.assertEqual(waiting.status_code, 200)
        self.assertEqual(waiting.json()["needed"]["effective_state"], "waiting_material")
        search = self.client.get("/api/cases", params={"q": "海岚"}).json()
        self.assertEqual(search["items"][0]["processing_status"], "waiting_material")

        cancelled = self.client.put(
            "/api/cases/WB-K17/needed",
            json={"needed": False, "expected_version": 3},
        )
        self.assertEqual(cancelled.status_code, 200)
        self.assertFalse(cancelled.json()["needed"]["needed"])
        self.assertEqual(cancelled.json()["needed"]["state_version"], 4)
        self.assertEqual(cancelled.json()["needed"]["effective_state"], "disabled")

        read_only = self.client.put(
            "/api/cases/WB-K19/needed",
            json={"needed": True, "expected_version": 1},
        )
        self.assertEqual(read_only.status_code, 403)
        self.assertEqual(state.get_needed("WB-K19")["state_version"], 1)

        self.assertEqual(
            self.client.put(
                "/api/cases/UNKNOWN/needed",
                json={"needed": True, "expected_version": 1},
            ).status_code,
            404,
        )
        self.assertEqual(
            self.client.put("/api/cases/WB-K17/needed", json={"needed": True}).status_code,
            422,
        )

    def test_unique_binding_sqlite_constraints_and_concurrency(self):
        state = get_case_state()
        first = state.get_or_create_binding("WB-K17", "青禾设备与明川商贸交付记录")
        self.assertEqual(first["workbench_case_id"], "WB-K17")
        self.assertEqual(first["case_id"], "WB-K17")
        self.assertTrue(first["reader_case_id"])

        ensure_db()
        connection = connect()
        try:
            with self.assertRaises(sqlite3.IntegrityError):
                connection.execute(
                    """
                    INSERT INTO case_bindings (
                        workbench_case_id, reader_case_id, display_name,
                        binding_status, bound_by, bound_at, integrity_status
                    ) VALUES (?, ?, ?, 'active', 'tester', '2026-01-01T00:00:00Z', 'ok')
                    """,
                    ("WB-K17", "RC-DUPLICATE-CASE", "重复案件"),
                )
            with self.assertRaises(sqlite3.IntegrityError):
                connection.execute(
                    """
                    INSERT INTO case_bindings (
                        workbench_case_id, reader_case_id, display_name,
                        binding_status, bound_by, bound_at, integrity_status
                    ) VALUES (?, ?, ?, 'active', 'tester', '2026-01-01T00:00:00Z', 'ok')
                    """,
                    ("WB-OTHER", first["reader_case_id"], "重复上下文"),
                )
        finally:
            connection.close()

        # 并发重复绑定只产生同一条记录。
        with ThreadPoolExecutor(max_workers=8) as pool:
            bindings = list(
                pool.map(
                    lambda _: state.get_or_create_binding("WB-CONCURRENT", "并发绑定测试"),
                    range(16),
                )
            )
        self.assertEqual(len({binding["reader_case_id"] for binding in bindings}), 1)
        connection = connect()
        try:
            count = connection.execute(
                "SELECT COUNT(*) FROM case_bindings WHERE workbench_case_id = ?",
                ("WB-CONCURRENT",),
            ).fetchone()[0]
        finally:
            connection.close()
        self.assertEqual(count, 1)

        # 并发设置需办只有一个成功，其余收到版本冲突。
        def attempt(index):
            try:
                return ("ok", state.set_needed("WB-RACE", True, 1, "线程{}".format(index)))
            except CaseStateVersionConflict as exc:
                return ("conflict", exc)

        with ThreadPoolExecutor(max_workers=8) as pool:
            outcomes = list(pool.map(attempt, range(16)))
        successes = [item for item in outcomes if item[0] == "ok"]
        conflicts = [item for item in outcomes if item[0] == "conflict"]
        self.assertEqual(len(successes), 1)
        self.assertEqual(len(conflicts), 15)
        final = state.get_needed("WB-RACE")
        self.assertTrue(final["needed"])
        self.assertEqual(final["state_version"], 2)

    def test_sync_without_processing_and_optional_processing_hooks(self):
        class NullProcessingService:
            def sync_case(self, case_id):
                return None

            def get_case_summary(self, case_id):
                return {"job": None, "result": None}

            def get_case_summaries(self, case_ids):
                return {case_id: {"job": None, "result": None} for case_id in case_ids}

        self.inject_processing(NullProcessingService())
        state = get_case_state()
        blocked = self.client.post("/api/cases/WB-K17/sync")
        self.assertEqual(blocked.status_code, 409)
        blocked_detail = blocked.json()["detail"]
        self.assertEqual(blocked_detail["code"], "needed_disabled")
        self.assertIn("请先勾选需办", blocked_detail["message"])

        state.set_needed("WB-K17", True, 1, "tester")
        first = self.client.post("/api/cases/WB-K17/sync")
        self.assertEqual(first.status_code, 200)
        first_payload = first.json()
        self.assertEqual(
            set(first_payload.keys()),
            {"snapshot", "job", "pending_snapshot"},
        )
        self.assertIsNone(first_payload["job"])
        self.assertIsNone(first_payload["pending_snapshot"])
        snapshot = first_payload["snapshot"]
        self.assertTrue(snapshot["material_snapshot_id"].startswith("SNAP-"))
        self.assertEqual(snapshot["state"], "fixed")
        self.assertEqual(len(snapshot["entries"]), 2)
        self.assertTrue(snapshot["digest"].startswith("sha256:"))

        # 无变化再次同步返回相同快照摘要，不制造后台任务。
        second = self.client.post("/api/cases/WB-K17/sync").json()
        self.assertEqual(second["snapshot"]["material_snapshot_id"], snapshot["material_snapshot_id"])
        self.assertEqual(second["snapshot"]["digest"], snapshot["digest"])
        self.assertIsNone(second["job"])
        self.assertIsNone(second["pending_snapshot"])

        state.set_needed("WB-K18", True, 1, "tester")
        empty = self.client.post("/api/cases/WB-K18/sync").json()
        self.assertEqual(empty["snapshot"]["entries"], [])
        self.assertEqual(empty["snapshot"]["state"], "collecting")
        self.assertIsNone(empty["job"])

        self.assertEqual(self.client.post("/api/cases/WB-K19/sync").status_code, 403)
        self.assertEqual(self.client.post("/api/cases/UNKNOWN/sync").status_code, 404)

        calls = []

        class FakeProcessingService:
            def start_for_case(self, case_id):
                calls.append(("start", case_id))
                return {"job": {"job_id": "J-1", "case_id": case_id, "state": "queued"}}

            def cancel_for_case(self, case_id):
                calls.append(("cancel", case_id))
                return {"job_id": "J-1", "case_id": case_id, "state": "paused"}

            def sync_case(self, case_id):
                calls.append(("sync", case_id))
                return {
                    "snapshot": {"material_snapshot_id": "SNAP-FAKE", "state": "fixed"},
                    "job": {"job_id": "J-2", "case_id": case_id, "state": "queued"},
                }

            def get_case_summary(self, case_id):
                return {"job": None, "result": None}

            def get_case_summaries(self, case_ids):
                return {case_id: {"job": None, "result": None} for case_id in case_ids}

        self.inject_processing(FakeProcessingService())

        marked = self.client.put(
            "/api/cases/WB-K17/needed",
            json={"needed": True, "expected_version": 2},
        )
        self.assertEqual(marked.status_code, 200)
        self.assertEqual(marked.json()["job"]["job_id"], "J-1")
        self.assertEqual(calls[-1], ("start", "WB-K17"))

        unmarked = self.client.put(
            "/api/cases/WB-K17/needed",
            json={"needed": False, "expected_version": 3},
        )
        self.assertEqual(unmarked.status_code, 200)
        self.assertEqual(unmarked.json()["job"]["state"], "paused")
        self.assertEqual(calls[-1], ("cancel", "WB-K17"))

        calls_before_blocked = list(calls)
        blocked_sync = self.client.post("/api/cases/WB-K17/sync")
        self.assertEqual(blocked_sync.status_code, 409)
        self.assertEqual(blocked_sync.json()["detail"]["code"], "needed_disabled")
        self.assertEqual(calls, calls_before_blocked)

        enabled_again = self.client.put(
            "/api/cases/WB-K17/needed",
            json={"needed": True, "expected_version": 4},
        )
        self.assertEqual(enabled_again.status_code, 200)
        self.assertEqual(calls[-1], ("start", "WB-K17"))

        synced = self.client.post("/api/cases/WB-K17/sync")
        self.assertEqual(synced.status_code, 200)
        self.assertEqual(synced.json()["snapshot"]["material_snapshot_id"], "SNAP-FAKE")
        self.assertEqual(synced.json()["job"]["job_id"], "J-2")
        self.assertIsNone(synced.json()["pending_snapshot"])
        self.assertEqual(calls[-1], ("sync", "WB-K17"))

    def test_sync_passes_through_top_level_pending_snapshot(self):
        state = get_case_state()
        state.set_needed("WB-K17", True, 1, "tester")

        pending = {
            "snapshot_id": "SNAP-PENDING",
            "material_snapshot_id": "SNAP-PENDING",
            "state": "pending",
            "entries": [],
        }
        service_results = [
            {
                "snapshot": {
                    "material_snapshot_id": "SNAP-ACTIVE",
                    "state": "fixed",
                    "pending_snapshot": pending,
                },
                "job": {"job_id": "J-1", "state": "paused"},
                "pending_snapshot": pending,
            },
            {
                "snapshot": {
                    "material_snapshot_id": "SNAP-ACTIVE",
                    "state": "fixed",
                },
                "job": {"job_id": "J-1", "state": "paused"},
                "pending_snapshot": None,
            },
        ]

        class FakeProcessingService:
            def sync_case(self, case_id):
                return service_results.pop(0)

            def get_case_summary(self, case_id):
                return {"job": None, "result": None}

            def get_case_summaries(self, case_ids):
                return {case_id: {"job": None, "result": None} for case_id in case_ids}

        self.inject_processing(FakeProcessingService())

        with_pending = self.client.post("/api/cases/WB-K17/sync")
        self.assertEqual(with_pending.status_code, 200)
        with_pending_payload = with_pending.json()
        self.assertEqual(with_pending_payload["pending_snapshot"], pending)
        self.assertEqual(
            with_pending_payload["pending_snapshot"],
            with_pending_payload["snapshot"]["pending_snapshot"],
        )

        without_pending = self.client.post("/api/cases/WB-K17/sync")
        self.assertEqual(without_pending.status_code, 200)
        without_pending_payload = without_pending.json()
        self.assertEqual(
            set(without_pending_payload.keys()),
            {"snapshot", "job", "pending_snapshot"},
        )
        self.assertIsNone(without_pending_payload["pending_snapshot"])
        self.assertIsNone(
            without_pending_payload["snapshot"].get("pending_snapshot")
        )

    def test_sync_http_paused_pending_snapshot_matches_nested_and_none_when_reverted(self):
        tests_dir = os.path.dirname(__file__)
        if tests_dir not in sys.path:
            sys.path.insert(0, tests_dir)
        import test_processing as processing_fixtures
        from app.processing import service as service_module

        state = get_case_state()
        current = state.get_needed("WB-K17")
        state.set_needed("WB-K17", True, current["state_version"], "tester")

        provider = processing_fixtures.ControlledProvider()
        processing_fixtures.make_case_and_material(provider)
        service = processing_fixtures.ProcessingService(
            db_path=os.path.join(self._case_tmp.name, "processing.sqlite3"),
            provider=provider,
            case_state=processing_fixtures.CountingCaseState(),
            gateway=processing_fixtures.ScriptedGateway(),
            start_worker=False,
        )
        service_module.set_processing_service(service)
        self.addCleanup(service_module.reset_processing_service)
        processing_fixtures.enable_needed(service)

        job = service.start_for_case("WB-K17")
        self.assertTrue(service.run_one_unit())
        paused = service.pause_job(job["job_id"])
        self.assertEqual(paused["job"]["state"], "paused")
        self.assertEqual(paused["job"]["pause_reason"], "paused_by_user")

        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"],
            name="对账记录.txt",
        )
        response = self.client.post("/api/cases/WB-K17/sync")
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertEqual(
            set(payload.keys()),
            {"snapshot", "job", "pending_snapshot"},
        )
        pending = payload["pending_snapshot"]
        self.assertIsInstance(pending, dict)
        self.assertEqual(pending["state"], "pending")
        self.assertTrue(pending["snapshot_id"].startswith("SNAP-"))
        self.assertEqual(
            pending["snapshot_id"],
            payload["snapshot"]["pending_snapshot"]["snapshot_id"],
        )
        self.assertEqual(pending, payload["snapshot"]["pending_snapshot"])
        self.assertEqual(
            [entry["material_id"] for entry in pending["entries"]],
            ["WB-K17-M001", "WB-K17-M002"],
        )
        self.assertEqual(payload["snapshot"]["snapshot_id"], job["snapshot_id"])
        self.assertEqual(payload["job"]["job_id"], job["job_id"])
        self.assertEqual(payload["job"]["state"], "paused")

        # Returning to active material digest clears pending; HTTP response
        # keeps the contract shape with pending_snapshot: null.
        provider.materials.pop("WB-K17-M002", None)
        reverted = self.client.post("/api/cases/WB-K17/sync")
        self.assertEqual(reverted.status_code, 200)
        reverted_payload = reverted.json()
        self.assertEqual(
            set(reverted_payload.keys()),
            {"snapshot", "job", "pending_snapshot"},
        )
        self.assertIsNone(reverted_payload["pending_snapshot"])
        self.assertIsNone(
            reverted_payload["snapshot"].get("pending_snapshot")
        )


if __name__ == "__main__":
    unittest.main()
