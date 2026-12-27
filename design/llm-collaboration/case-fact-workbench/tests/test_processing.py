import copy
import hashlib
import json
import os
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from urllib.parse import quote, unquote

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import jobs as jobs_api
from app.api import results as results_api
from app.processing import service as service_module
from app.processing.gateway import (
    FixtureModelGateway,
    HttpModelGateway,
    ModelGatewayError,
)
from app.processing.local_adapter import LocalFakeCaseState, LocalFakeProvider
from app.processing.service import (
    ProcessingConflict,
    ProcessingNeededDisabled,
    ProcessingNotFound,
    ProcessingService,
    ProcessingValidationError,
)
from app.processing.skill_runner import SkillRunner, SkillValidationError

DELEGATE = object()


def _digest(text):
    return "sha256:" + hashlib.sha256(text.encode("utf-8")).hexdigest()


def _preview_url(material_id, page_no):
    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800">'
        '<text x="20" y="30">合成测试页</text></svg>'
    )
    return "data:image/svg+xml;charset=utf-8," + quote(svg)


class ControlledProvider(object):
    """Mutable local fake implementing the adapter contract for B tests."""

    def __init__(self):
        self.cases = {}
        self.materials = {}

    def add_case(
        self,
        case_id="WB-K17",
        name="青禾设备与明川商贸交付记录",
        case_number="（2025）合测001号",
        parties=None,
        scan_status="completed",
    ):
        self.cases[case_id] = {
            "case_id": case_id,
            "case_number": case_number,
            "name": name,
            "parties": list(parties or ["青禾设备", "明川商贸"]),
            "can_edit": True,
            "scan_status": scan_status,
            "scanned_files": 0,
            "scanned_pages": 0,
            "ocr_pages": 0,
        }
        return self.cases[case_id]

    def add_material(
        self,
        material_id,
        pages,
        case_id="WB-K17",
        name=None,
        file_version="v1",
        scan_status="completed",
        ocr_status="available",
        ocr_version="fixture-v1",
    ):
        material = {
            "material_id": material_id,
            "case_id": case_id,
            "name": name or (material_id + ".txt"),
            "file_version": file_version,
            "content_digest": _digest("\n".join(pages)),
            "page_count": len(pages),
            "scan_status": scan_status,
            "ocr_status": ocr_status,
            "ocr_version": ocr_version,
            "_pages": list(pages),
        }
        self.materials[material_id] = material
        case = self.cases[case_id]
        case["scanned_files"] = sum(
            1
            for item in self.materials.values()
            if item["case_id"] == case_id and item["scan_status"] == "completed"
        )
        case["scanned_pages"] = sum(
            item["page_count"]
            for item in self.materials.values()
            if item["case_id"] == case_id and item["scan_status"] == "completed"
        )
        case["ocr_pages"] = case["scanned_pages"]
        return material

    def update_material(self, material_id, **changes):
        material = self.materials[material_id]
        if "pages" in changes:
            pages = changes.pop("pages")
            material["_pages"] = list(pages)
            material["page_count"] = len(pages)
            material["content_digest"] = _digest("\n".join(pages))
        material.update(changes)

    def _public_material(self, material):
        return {
            key: material[key]
            for key in (
                "material_id",
                "case_id",
                "name",
                "file_version",
                "content_digest",
                "page_count",
                "scan_status",
                "ocr_status",
                "ocr_version",
            )
        }

    def search_cases(self, query, page=1, page_size=20):
        query = (query or "").lower()
        items = []
        for case in self.cases.values():
            haystack = " ".join(
                [case["case_number"], case["name"]] + case["parties"]
            ).lower()
            if not query or query in haystack:
                items.append(dict(case))
        start = (int(page) - 1) * int(page_size)
        return {
            "items": items[start : start + int(page_size)],
            "page": page,
            "page_size": page_size,
            "total": len(items),
        }

    def get_case(self, case_id):
        if case_id not in self.cases:
            raise KeyError(case_id)
        return dict(self.cases[case_id], parties=list(self.cases[case_id]["parties"]))

    def list_materials(self, case_id):
        if case_id not in self.cases:
            raise KeyError(case_id)
        items = [
            self._public_material(item)
            for item in self.materials.values()
            if item["case_id"] == case_id
        ]
        items.sort(key=lambda item: item["material_id"])
        return items

    def read_material_text(self, material_id, page_no=None):
        pages = self.materials[material_id]["_pages"]
        if page_no is None:
            return "\n".join(pages)
        return pages[int(page_no) - 1]

    def get_page(self, material_id, page_no):
        material = self.materials[material_id]
        pages = material["_pages"]
        index = int(page_no) - 1
        if index < 0 or index >= len(pages):
            raise KeyError("bad page")
        return {
            "material_id": material_id,
            "name": material["name"],
            "page_no": int(page_no),
            "text": pages[index],
            "preview_url": _preview_url(material_id, page_no),
            "source_version": material["file_version"],
        }


class CountingCaseState(LocalFakeCaseState):
    def __init__(self):
        super(CountingCaseState, self).__init__()
        self.binding_calls = 0

    def get_or_create_binding(self, case_id, display_name):
        self.binding_calls += 1
        return super(CountingCaseState, self).get_or_create_binding(
            case_id, display_name
        )


class BlockingSkillRunner(SkillRunner):
    """SkillRunner that can block the next build deterministically."""

    def __init__(self):
        super(BlockingSkillRunner, self).__init__()
        self.block_next = True
        self.started = threading.Event()
        self.release = threading.Event()
        self.build_calls = 0

    def run_build(self, draft, combined_text, artifact_dir):
        self.build_calls += 1
        if self.block_next:
            self.block_next = False
            self.started.set()
            if not self.release.wait(5.0):
                raise RuntimeError("blocked build was not released")
        return super(BlockingSkillRunner, self).run_build(
            draft, combined_text, artifact_dir
        )


class ScriptedGateway(object):
    profile_version = "scripted-v1"

    def __init__(self, handler=None):
        self.handler = handler
        self.calls = []
        self.base = FixtureModelGateway()

    def generate(self, request):
        self.calls.append(copy.deepcopy(request))
        if self.handler is not None:
            result = self.handler(request, len(self.calls))
            if result is not DELEGATE:
                return result
        return self.base.generate(request)


def processing_table_counts(service):
    with service.storage.reader() as connection:
        return {
            table: connection.execute(
                "SELECT COUNT(*) FROM %s" % table
            ).fetchone()[0]
            for table in ("snapshots", "jobs", "units", "model_tasks", "revisions")
        }


def enable_needed(service, case_id="WB-K17"):
    state = service._get_case_state()
    current = state.get_needed(case_id)
    return state.set_needed(case_id, True, current["state_version"], "tester")


def make_case_and_material(provider, material_id="WB-K17-M001", pages=None):
    provider.add_case()
    if pages is None:
        pages = [
            "合成测试材料（第1页）\n"
            "2025年3月2日，青禾设备向明川商贸出具订单，约定交付设备一批。",
            "合成测试材料（第2页）\n"
            "2025年3月8日，青禾设备完成交付，明川商贸签收。",
        ]
    provider.add_material(material_id, pages, name=material_id + ".txt")
    return pages


def fixture_request(provider, case_id="WB-K17", material_id="WB-K17-M001"):
    case = provider.get_case(case_id)
    material = next(
        item for item in provider.list_materials(case_id)
        if item["material_id"] == material_id
    )
    pages = []
    for page_no in range(1, material["page_count"] + 1):
        page = provider.get_page(material_id, page_no)
        pages.append(
            {
                "page_no": page["page_no"],
                "text": page["text"],
                "preview_url": page["preview_url"],
                "source_version": page["source_version"],
            }
        )
    return {
        "case_id": case_id,
        "job_id": "JOB-TEST",
        "unit_id": "UNIT-TEST",
        "skill_version": "test-skill",
        "prompt_version": "test-prompt",
        "model_profile_version": "fixture-v1",
        "case": case,
        "materials": [
            {
                "material_id": material_id,
                "name": material["name"],
                "file_version": material["file_version"],
                "content_digest": material["content_digest"],
                "page_count": len(pages),
                "pages": pages,
            }
        ],
        "source_digest": _digest(json.dumps(pages, ensure_ascii=False)),
        "idempotency_key": "test-idem",
        "output_contract": {"top_level_keys": ["sources", "people", "events"]},
    }


class BaseProcessingTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.data_dir = Path(self.tmp.name)
        self.db_path = self.data_dir / "processing.sqlite3"
        self.services = []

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

    def make_standalone(
        self,
        provider=None,
        gateway=None,
        case_state=None,
        skill_runner=None,
        max_model_tasks_per_case=None,
        with_material=True,
    ):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        provider = provider or ControlledProvider()
        if with_material:
            make_case_and_material(provider)
        else:
            provider.add_case()
        service = ProcessingService(
            db_path=Path(tmp.name) / "processing.sqlite3",
            provider=provider,
            case_state=case_state or CountingCaseState(),
            gateway=gateway or ScriptedGateway(),
            skill_runner=skill_runner,
            start_worker=False,
            max_model_tasks_per_case=max_model_tasks_per_case,
        )
        self.services.append(service)
        return service, provider

    def assert_conflict(self, code, callback):
        with self.assertRaises(ProcessingConflict) as context:
            callback()
        self.assertEqual(context.exception.code, code)
        return context.exception

    def tearDown(self):
        for service in reversed(self.services):
            try:
                service.shutdown()
            except Exception:
                pass
        service_module.reset_processing_service()


class FixtureGatewayTests(unittest.TestCase):
    def test_deterministic_fixture_schema_and_citations(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        request = fixture_request(provider)
        gateway = FixtureModelGateway()
        first = gateway.generate(request)
        second = gateway.generate(request)
        self.assertEqual(first, second)
        self.assertEqual(set(first.keys()), {"sources", "people", "events"})
        names = {person["name"] for person in first["people"].values()}
        self.assertEqual(names, {"青禾设备", "明川商贸"})
        self.assertNotIn("云岸", json.dumps(first, ensure_ascii=False))
        all_text = "\n".join(page["text"] for page in request["materials"][0]["pages"])
        for source in first["sources"].values():
            self.assertIn(source["quote"], all_text)
            self.assertTrue(source["locator"])
        self.assertEqual(gateway.generate({"case": {}, "materials": []}), {})

    def test_http_gateway_skeleton_does_not_use_network(self):
        gateway = HttpModelGateway(base_url=None, model=None)
        with self.assertRaises(ModelGatewayError) as context:
            gateway.generate({"case_id": "none"})
        self.assertEqual(context.exception.code, "MODEL_CONFIG_ERROR")


class LocalAdapterTests(unittest.TestCase):
    def test_local_adapter_contract_fields_and_synthetic_preview(self):
        provider = LocalFakeProvider()
        cases = provider.search_cases("青禾", 1, 20)
        self.assertEqual(cases["total"], 1)
        case = provider.get_case("WB-K17")
        self.assertEqual(case["parties"], ["青禾设备", "明川商贸"])
        materials = provider.list_materials("WB-K17")
        self.assertGreaterEqual(len(materials), 1)
        page = provider.get_page(materials[0]["material_id"], 1)
        for key in ("material_id", "name", "page_no", "text", "preview_url", "source_version"):
            self.assertIn(key, page)
        self.assertIn("合成测试页", unquote(page["preview_url"]))
        state = LocalFakeCaseState()
        binding = state.get_or_create_binding("WB-K17", "name")
        self.assertEqual(binding["binding_id"], "binding-WB-K17")
        first = state.get_needed("WB-K17")
        updated = state.set_needed("WB-K17", True, first["state_version"], "tester")
        self.assertTrue(updated["needed"])
        with self.assertRaises(ValueError):
            state.set_needed("WB-K17", False, first["state_version"], "tester")


class SkillRunnerTests(BaseProcessingTest):
    def test_real_tables_build_and_check_artifacts(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        request = fixture_request(provider)
        draft = FixtureModelGateway().generate(request)
        text = "\n".join(
            page["text"] for page in request["materials"][0]["pages"]
        )
        runner = SkillRunner()
        artifact_dir = self.data_dir / "skill-artifacts"
        result = runner.run_build(draft, text, artifact_dir)
        self.assertTrue(result["check_result"]["passed"])
        self.assertEqual(result["check_result"]["build"]["returncode"], 0)
        self.assertEqual(result["check_result"]["check"]["returncode"], 0)
        self.assertIn("结构通过", result["check_result"]["check"]["stdout"])
        self.assertTrue((artifact_dir / "model_input.json").exists())
        self.assertTrue((artifact_dir / "tables.md").exists())
        self.assertTrue((artifact_dir / "check_result.json").exists())
        saved = json.loads((artifact_dir / "model_input.json").read_text(encoding="utf-8"))
        self.assertEqual(saved, draft)
        markdown = (artifact_dir / "tables.md").read_text(encoding="utf-8")
        self.assertIn("## 人物关系表", markdown)
        self.assertIn("## 案情大事记", markdown)

    def test_skill_build_failure_is_saved_and_raised(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        request = fixture_request(provider)
        draft = FixtureModelGateway().generate(request)
        draft["events"][0]["time"] = "2024年1月1日"
        text = "\n".join(
            page["text"] for page in request["materials"][0]["pages"]
        )
        artifact_dir = self.data_dir / "bad-skill-artifacts"
        with self.assertRaises(SkillValidationError) as context:
            SkillRunner().run_build(draft, text, artifact_dir)
        self.assertEqual(context.exception.code, "SKILL_BUILD_FAILED")
        check_result = json.loads(
            (artifact_dir / "check_result.json").read_text(encoding="utf-8")
        )
        self.assertFalse(check_result["passed"])
        self.assertNotEqual(check_result["build"]["returncode"], 0)


class ProcessingFlowTests(BaseProcessingTest):
    def test_snapshot_job_end_to_end_tables_and_persistence(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        provider.add_material(
            "WB-K17-M002",
            [
                "合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"
            ],
            name="对账记录.txt",
        )
        case_state = CountingCaseState()
        gateway = ScriptedGateway()
        service = self.make_service(
            provider=provider, gateway=gateway, case_state=case_state
        )
        enable_needed(service)
        job = service.start_for_case("WB-K17")
        self.assertEqual(job["state"], "queued")
        self.assertTrue(job["snapshot_id"])
        self.assertEqual(job["current_stage"], "prepare")
        self.assertIn("last_progress_at", job)
        self.assertIn("error_summary", job)
        # Repeated start is idempotent: same binding, snapshot and job.
        again = service.start_for_case("WB-K17")
        self.assertEqual(again["job_id"], job["job_id"])
        self.assertEqual(again["snapshot_id"], job["snapshot_id"])
        self.assertGreaterEqual(case_state.binding_calls, 1)
        no_change = service.sync_case("WB-K17")
        self.assertEqual(no_change["snapshot"]["snapshot_id"], job["snapshot_id"])
        self.assertEqual(no_change["job"]["job_id"], job["job_id"])
        self.assertEqual(no_change["job"]["state"], "queued")

        service.drain()
        finished = service.get_job(job["job_id"])
        self.assertEqual(finished["job"]["state"], "completed")
        self.assertIsNone(finished["job"]["error_summary"])
        self.assertEqual(finished["job"]["current_stage"], "completed")
        self.assertEqual(finished["job"]["counters"]["failed"], 0)
        self.assertEqual(finished["job"]["counters"]["model_completed"], 2)
        self.assertEqual(finished["job"]["counters"]["imported"], 1)
        self.assertEqual(len(finished["units"]), 5)
        self.assertTrue(all(unit["state"] == "completed" for unit in finished["units"]))
        self.assertEqual(len(gateway.calls), 2)
        for request in gateway.calls:
            self.assertEqual(request["case_id"], "WB-K17")
            self.assertEqual(len(request["materials"]), 1)
            self.assertTrue(request["source_digest"])
            self.assertTrue(request["idempotency_key"])
            self.assertEqual(request["skill_version"], "case-fact-reader-mvp-v1")
            self.assertTrue(request["prompt_version"])
            self.assertTrue(request["model_profile_version"])
            self.assertGreaterEqual(len(request["materials"][0]["pages"]), 1)

        tables = service.get_tables("WB-K17")
        self.assertEqual(tables["status"], "candidate")
        self.assertFalse(tables["sealed"])
        self.assertEqual(tables["revision_id"], "REV-000001")
        self.assertEqual(len(tables["people"]), 4)
        self.assertEqual(
            {person["name"] for person in tables["people"]},
            {"青禾设备", "明川商贸"},
        )
        self.assertGreaterEqual(len(tables["events"]), 2)
        people_by_material = {}
        for person in tables["people"]:
            for key in ("name", "role", "actions", "sources"):
                self.assertIn(key, person)
            self.assertTrue(person["actions"])
            self.assertTrue(person["sources"])
            material_ids = {source["material_id"] for source in person["sources"]}
            self.assertEqual(len(material_ids), 1)
            material_id = next(iter(material_ids))
            people_by_material.setdefault(material_id, []).append(person)
        self.assertEqual(set(people_by_material), {"WB-K17-M001", "WB-K17-M002"})
        for material_id in ("WB-K17-M001", "WB-K17-M002"):
            self.assertEqual(len(people_by_material[material_id]), 2)
            self.assertEqual(
                {person["name"] for person in people_by_material[material_id]},
                {"青禾设备", "明川商贸"},
            )
        for event in tables["events"]:
            for key in ("time", "title", "detail", "sources"):
                self.assertIn(key, event)
            for source in event["sources"]:
                for key in (
                    "material_id",
                    "name",
                    "page_no",
                    "quote",
                    "preview_url",
                ):
                    self.assertIn(key, source)
                self.assertTrue(source["preview_url"])

        job_artifacts = self.data_dir / "artifacts" / job["job_id"]
        revision_dir = job_artifacts / "REV-000001"
        self.assertTrue((revision_dir / "model_input.json").exists())
        self.assertTrue((revision_dir / "tables.md").exists())
        self.assertTrue((revision_dir / "check_result.json").exists())
        check_result = json.loads(
            (revision_dir / "check_result.json").read_text(encoding="utf-8")
        )
        self.assertTrue(check_result["passed"])
        self.assertEqual(check_result["check"]["returncode"], 0)
        draft = json.loads(
            (revision_dir / "model_input.json").read_text(encoding="utf-8")
        )
        self.assertEqual(set(draft.keys()), {"sources", "people", "events"})
        self.assertEqual(len(list((job_artifacts / "model_requests").glob("*.json"))), 2)
        self.assertEqual(len(list((job_artifacts / "model_responses").glob("*.json"))), 2)

        reviewed = service.review_revision(tables["revision_id"], "复核人", True)
        self.assertTrue(reviewed["sealed"])
        exported = service.get_export("WB-K17")
        markdown_file = (revision_dir / "tables.md").read_text(encoding="utf-8")
        self.assertEqual(exported["markdown"], markdown_file)
        self.assertIn("## 人物关系表", exported["markdown"])
        self.assertIn("## 案情大事记", exported["markdown"])

        # A fresh service instance reads the same persisted job and revision.
        second_service = self.make_service(
            provider=provider, gateway=ScriptedGateway()
        )
        persisted = second_service.get_job(job["job_id"])
        self.assertEqual(persisted["job"]["state"], "completed")
        self.assertEqual(
            second_service.get_tables("WB-K17")["revision_id"], tables["revision_id"]
        )

    def test_background_worker_completes_with_deterministic_drain(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        service = self.make_service(provider=provider, start_worker=True)
        job = service.start_for_case("WB-K17")
        service.drain(timeout=10.0)
        finished = service.get_job(job["job_id"])
        self.assertEqual(finished["job"]["state"], "completed")
        self.assertEqual(service.get_tables("WB-K17")["status"], "candidate")

    def test_pause_resume_checkpoint_and_cancel_resume(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        provider.add_material(
            "WB-K17-M002",
            [
                "合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"
            ],
            name="对账记录.txt",
        )
        service = self.make_service(provider=provider)
        enable_needed(service)
        job = service.start_for_case("WB-K17")
        self.assertTrue(service.run_one_unit())
        after_one = service.get_job(job["job_id"])
        completed_units = [
            unit for unit in after_one["units"] if unit["state"] == "completed"
        ]
        self.assertEqual(len(completed_units), 1)
        self.assertEqual(completed_units[0]["kind"], "prepare")
        self.assertTrue(completed_units[0]["checkpoint"]["page_numbers"])

        paused = service.pause_job(job["job_id"])
        self.assertEqual(paused["job"]["state"], "paused")
        self.assertEqual(paused["job"]["pause_reason"], "paused_by_user")
        self.assertFalse(service.run_one_unit())
        self.assertEqual(service.get_job(job["job_id"])["job"]["state"], "paused")

        # Simulate a service restart while paused on a persisted checkpoint.
        restarted = self.make_service(provider=provider)
        enable_needed(restarted)
        restarted_state = restarted.get_job(job["job_id"])
        self.assertEqual(restarted_state["job"]["state"], "paused")
        resumed = restarted.resume_job(job["job_id"])
        self.assertEqual(resumed["job"]["state"], "queued")
        restarted.drain()
        finished = restarted.get_job(job["job_id"])
        self.assertEqual(finished["job"]["state"], "completed")
        attempts = {
            (unit["kind"], unit["material_id"]): unit["attempts"]
            for unit in finished["units"]
            if unit["kind"] in ("prepare", "model") and unit["material_id"] == "WB-K17-M001"
        }
        self.assertEqual(attempts[("prepare", "WB-K17-M001")], 1)
        self.assertEqual(attempts[("model", "WB-K17-M001")], 1)
        self.assertEqual(finished["job"]["counters"]["imported"], 1)

        # Cancel need pauses at checkpoint; re-enabling resumes the same job.
        service2 = restarted
        enable_needed(service2)
        provider.add_material(
            "WB-K17-M003",
            ["合成测试材料（第1页）\n2025年3月11日，双方确认后续安排。"],
            name="补充记录.txt",
        )
        new_sync = service2.sync_case("WB-K17")
        new_job = new_sync["job"]
        self.assertNotEqual(new_job["job_id"], job["job_id"])
        self.assertTrue(service2.run_one_unit())
        cancelled = service2.cancel_for_case("WB-K17")
        self.assertEqual(cancelled["state"], "paused")
        self.assertEqual(cancelled["pause_reason"], "needed_cancelled")
        self.assertFalse(service2.run_one_unit())
        restarted_again = service2.start_for_case("WB-K17")
        self.assertEqual(restarted_again["job_id"], new_job["job_id"])
        self.assertEqual(restarted_again["state"], "queued")
        service2.drain()
        self.assertEqual(service2.get_job(new_job["job_id"])["job"]["state"], "completed")

    def test_failure_retry_and_partial_failure_recovery(self):
        provider = ControlledProvider()
        make_case_and_material(provider, material_id="WB-K17-M001")
        provider.add_material(
            "WB-K17-M002",
            [
                "合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"
            ],
            name="对账记录.txt",
        )
        failed_once = {"done": False}

        def handler(request, call_number):
            if request["materials"][0]["material_id"] == "WB-K17-M001" and not failed_once["done"]:
                failed_once["done"] = True
                return ""
            return DELEGATE

        gateway = ScriptedGateway(handler)
        service = self.make_service(provider=provider, gateway=gateway)
        enable_needed(service)
        job = service.start_for_case("WB-K17")
        service.drain()
        partial = service.get_job(job["job_id"])
        self.assertEqual(partial["job"]["state"], "partial_failed")
        self.assertIn("WB-K17-M001", partial["job"]["error_summary"])
        failed_units = [
            unit for unit in partial["units"] if unit["state"] == "failed"
        ]
        self.assertTrue(any(unit["error_code"] == "EMPTY_MODEL_RESPONSE" for unit in failed_units))
        # Other independent material still produces a disclosed partial candidate.
        partial_tables = service.get_tables("WB-K17")
        self.assertEqual(partial_tables["status"], "candidate")
        self.assertTrue(any("WB-K17-M001" in note for note in partial_tables["notes"]))
        old_revision_id = partial_tables["revision_id"]

        retried = service.retry_job(job["job_id"])
        self.assertEqual(retried["job"]["state"], "queued")
        service.drain()
        finished = service.get_job(job["job_id"])
        self.assertEqual(finished["job"]["state"], "completed")
        self.assertIsNone(finished["job"]["error_summary"])
        model_unit = next(
            unit
            for unit in finished["units"]
            if unit["kind"] == "model" and unit["material_id"] == "WB-K17-M001"
        )
        self.assertEqual(model_unit["attempts"], 2)
        new_tables = service.get_tables("WB-K17")
        self.assertNotEqual(new_tables["revision_id"], old_revision_id)
        self.assertEqual(new_tables["status"], "candidate")
        # Previous revision remains addressable by its id.
        old_tables = service.get_tables("WB-K17", old_revision_id)
        self.assertEqual(old_tables["revision_id"], old_revision_id)

    def test_all_models_failing_never_creates_no_fact_revision(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        gateway = ScriptedGateway(lambda request, call_number: "")
        service = self.make_service(provider=provider, gateway=gateway)
        job = service.start_for_case("WB-K17")
        service.drain()
        state = service.get_job(job["job_id"])
        self.assertEqual(state["job"]["state"], "partial_failed")
        self.assertEqual(state["job"]["counters"]["imported"], 0)
        build_unit = next(unit for unit in state["units"] if unit["kind"] == "build")
        self.assertEqual(build_unit["state"], "failed")
        self.assertEqual(build_unit["error_code"], "NO_VALID_MODEL_OUTPUT")
        with self.assertRaises(ProcessingNotFound):
            service.get_tables("WB-K17")
        with self.assertRaises(ProcessingNotFound):
            service.get_export("WB-K17")

    def test_model_error_types_enter_failed_units(self):
        provider = ControlledProvider()
        make_case_and_material(provider)

        def bad_json(request, call_number):
            return "{broken json"

        def bad_quote(request, call_number):
            draft = FixtureModelGateway().generate(request)
            for source in draft["sources"].values():
                source["quote"] = "原文中不存在的引文"
            return draft

        def unknown_ref(request, call_number):
            draft = FixtureModelGateway().generate(request)
            first_person = next(iter(draft["people"].values()))
            first_person["refs"] = ["UNKNOWN"]
            return draft

        cases = [
            (bad_json, "MODEL_JSON_ERROR"),
            (bad_quote, "CITATION_ERROR"),
            (unknown_ref, "CITATION_ERROR"),
        ]
        for index, (handler, expected_code) in enumerate(cases):
            with self.subTest(code=expected_code, index=index):
                sub_tmp = tempfile.TemporaryDirectory()
                self.addCleanup(sub_tmp.cleanup)
                service = ProcessingService(
                    db_path=Path(sub_tmp.name) / "p.sqlite3",
                    provider=provider,
                    case_state=CountingCaseState(),
                    gateway=ScriptedGateway(handler),
                    start_worker=False,
                )
                job = service.start_for_case("WB-K17")
                service.drain()
                state = service.get_job(job["job_id"])
                self.assertEqual(state["job"]["state"], "partial_failed")
                model_unit = next(
                    unit for unit in state["units"] if unit["kind"] == "model"
                )
                self.assertEqual(model_unit["state"], "failed")
                self.assertEqual(model_unit["error_code"], expected_code)
                self.assertEqual(state["job"]["counters"]["imported"], 0)
                with self.assertRaises(ProcessingNotFound):
                    service.get_tables("WB-K17")
                service.shutdown()

    def test_skill_validation_failure_keeps_old_revision_available(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        mode = {"bad": False}

        def handler(request, call_number):
            draft = FixtureModelGateway().generate(request)
            if mode["bad"]:
                # 错年已在单件校验拦截。未关联事件的人物仍由汇总校验拒绝。
                draft["people"]["unused"] = {
                    "name": "未关联人物", "role": "记录人", "refs": list(draft["sources"]),
                }
            return draft

        service = self.make_service(
            provider=provider, gateway=ScriptedGateway(handler)
        )
        enable_needed(service)
        job = service.start_for_case("WB-K17")
        service.drain()
        first_revision = service.get_tables("WB-K17")["revision_id"]

        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月11日，双方确认后续安排。"],
            name="补充记录.txt",
        )
        mode["bad"] = True
        new_job = service.sync_case("WB-K17")["job"]
        service.drain()
        failed_state = service.get_job(new_job["job_id"])
        self.assertEqual(failed_state["job"]["state"], "partial_failed")
        build_unit = next(
            unit for unit in failed_state["units"] if unit["kind"] == "build"
        )
        self.assertEqual(build_unit["state"], "failed")
        self.assertEqual(build_unit["error_code"], "SKILL_BUILD_FAILED")
        self.assertIn("缺少关联事件", build_unit["error_message"])
        # Previous effective tables stay readable and are still the latest revision.
        self.assertEqual(service.get_tables("WB-K17")["revision_id"], first_revision)
        # Check result artifact was still saved for the failed build attempt.
        artifact_dirs = list((self.data_dir / "artifacts" / new_job["job_id"]).glob("REV-*"))
        self.assertEqual(len(artifact_dirs), 1)
        self.assertTrue((artifact_dirs[0] / "check_result.json").exists())

    def test_snapshot_fixed_during_run_and_reuses_unchanged_materials(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        gateway = ScriptedGateway()
        service = self.make_service(provider=provider, gateway=gateway)
        enable_needed(service)
        job = service.start_for_case("WB-K17")
        # New material arrives during a fixed snapshot; sync must not expand it.
        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"],
            name="对账记录.txt",
        )
        synced_during_run = service.sync_case("WB-K17")
        self.assertEqual(synced_during_run["snapshot"]["snapshot_id"], job["snapshot_id"])
        self.assertEqual(len(synced_during_run["snapshot"]["entries"]), 1)
        self.assertEqual(synced_during_run["job"]["job_id"], job["job_id"])
        service.drain()
        self.assertEqual(service.get_job(job["job_id"])["job"]["state"], "completed")
        revision_one = service.get_tables("WB-K17")["revision_id"]
        calls_after_first = len(gateway.calls)
        self.assertEqual(calls_after_first, 1)

        # New material arrives after completion: a new snapshot is queued.
        next_sync = service.sync_case("WB-K17")
        next_snapshot = next_sync["snapshot"]
        next_job = next_sync["job"]
        self.assertNotEqual(next_snapshot["snapshot_id"], job["snapshot_id"])
        self.assertNotEqual(next_job["job_id"], job["job_id"])
        self.assertEqual(len(next_snapshot["entries"]), 2)
        # Repeating sync with no changes returns the same snapshot/job.
        no_change = service.sync_case("WB-K17")
        self.assertEqual(no_change["snapshot"]["snapshot_id"], next_snapshot["snapshot_id"])
        self.assertEqual(no_change["job"]["job_id"], next_job["job_id"])
        service.drain()
        finished = service.get_job(next_job["job_id"])
        self.assertEqual(finished["job"]["state"], "completed")
        self.assertGreaterEqual(finished["job"]["counters"]["reused"], 1)
        self.assertEqual(len(gateway.calls), calls_after_first + 1)
        self.assertEqual(gateway.calls[-1]["materials"][0]["material_id"], "WB-K17-M002")
        reused_units = [
            unit
            for unit in finished["units"]
            if unit["state"] == "reused" and unit["material_id"] == "WB-K17-M001"
        ]
        self.assertEqual(len(reused_units), 2)
        new_revision = service.get_tables("WB-K17")["revision_id"]
        self.assertNotEqual(new_revision, revision_one)
        self.assertEqual(service.get_tables("WB-K17", revision_one)["revision_id"], revision_one)

    def test_new_file_version_is_not_reused(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        gateway = ScriptedGateway()
        service = self.make_service(provider=provider, gateway=gateway)
        enable_needed(service)
        service.start_for_case("WB-K17")
        service.drain()
        first_calls = len(gateway.calls)
        provider.update_material(
            "WB-K17-M001",
            file_version="v2",
            pages=[
                "合成测试材料（第1页）\n"
                "2025年3月3日，青禾设备向明川商贸出具修订订单。"
            ],
        )
        sync = service.sync_case("WB-K17")
        service.drain()
        finished = service.get_job(sync["job"]["job_id"])
        self.assertEqual(finished["job"]["state"], "completed")
        self.assertEqual(len(gateway.calls), first_calls + 1)
        self.assertEqual(finished["job"]["counters"]["reused"], 0)
        self.assertEqual(gateway.calls[-1]["materials"][0]["file_version"], "v2")

    def test_sync_requires_needed_and_creates_no_processing_artifacts(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        gateway = ScriptedGateway()
        service = self.make_service(provider=provider, gateway=gateway)
        self.assertEqual(
            processing_table_counts(service),
            {"snapshots": 0, "jobs": 0, "units": 0, "model_tasks": 0, "revisions": 0},
        )
        with self.assertRaises(ProcessingNeededDisabled) as context:
            service.sync_case("WB-K17")
        self.assertEqual(context.exception.code, "needed_disabled")
        self.assertEqual(
            processing_table_counts(service),
            {"snapshots": 0, "jobs": 0, "units": 0, "model_tasks": 0, "revisions": 0},
        )
        service.drain()
        self.assertEqual(gateway.calls, [])

    def test_sync_does_not_supersede_needed_cancelled_job_when_disabled(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        gateway = ScriptedGateway()
        service = self.make_service(provider=provider, gateway=gateway)
        enable_needed(service)
        job = service.start_for_case("WB-K17")
        cancelled = service.cancel_for_case("WB-K17")
        self.assertEqual(cancelled["state"], "paused")
        self.assertEqual(cancelled["pause_reason"], "needed_cancelled")
        state = service._get_case_state()
        current = state.get_needed("WB-K17")
        state.set_needed("WB-K17", False, current["state_version"], "tester")
        before = processing_table_counts(service)
        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"],
            name="对账记录.txt",
        )
        with self.assertRaises(ProcessingNeededDisabled):
            service.sync_case("WB-K17")
        self.assertEqual(processing_table_counts(service), before)
        persisted = service.get_job(job["job_id"])["job"]
        self.assertEqual(persisted["state"], "paused")
        self.assertEqual(persisted["pause_reason"], "needed_cancelled")
        with service.storage.reader() as connection:
            snapshot = connection.execute(
                "SELECT active, state FROM snapshots WHERE snapshot_id = ?",
                (job["snapshot_id"],),
            ).fetchone()
        self.assertEqual(snapshot["active"], 1)
        self.assertNotEqual(snapshot["state"], "superseded")
        service.drain()
        self.assertEqual(gateway.calls, [])
        self.assertEqual(
            processing_table_counts(service)["revisions"],
            before["revisions"],
        )

        enable_needed(service)
        synced = service.sync_case("WB-K17")
        self.assertNotEqual(synced["snapshot"]["snapshot_id"], job["snapshot_id"])
        self.assertNotEqual(synced["job"]["job_id"], job["job_id"])
        service.drain()
        self.assertEqual(
            service.get_job(synced["job"]["job_id"])["job"]["state"], "completed"
        )
        self.assertEqual(service.get_tables("WB-K17")["status"], "candidate")
        self.assertEqual(
            service.get_job(job["job_id"])["job"]["pause_reason"], "superseded"
        )

    def test_sync_with_needed_enabled_stays_noop_or_creates_new_snapshot(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        gateway = ScriptedGateway()
        service = self.make_service(provider=provider, gateway=gateway)
        enable_needed(service)
        job = service.start_for_case("WB-K17")
        no_change = service.sync_case("WB-K17")
        self.assertEqual(no_change["snapshot"]["snapshot_id"], job["snapshot_id"])
        self.assertEqual(no_change["job"]["job_id"], job["job_id"])
        self.assertEqual(no_change["job"]["state"], "queued")
        service.drain()
        first_revision = service.get_tables("WB-K17")["revision_id"]
        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"],
            name="对账记录.txt",
        )
        changed = service.sync_case("WB-K17")
        self.assertNotEqual(changed["snapshot"]["snapshot_id"], job["snapshot_id"])
        self.assertNotEqual(changed["job"]["job_id"], job["job_id"])
        service.drain()
        self.assertEqual(
            service.get_job(changed["job"]["job_id"])["job"]["state"], "completed"
        )
        self.assertNotEqual(service.get_tables("WB-K17")["revision_id"], first_revision)

    def test_waiting_material_and_scanning_material(self):
        provider = ControlledProvider()
        provider.add_case()
        gateway = ScriptedGateway()
        service = self.make_service(provider=provider, gateway=gateway)
        enable_needed(service)
        waiting = service.start_for_case("WB-K17")
        self.assertEqual(waiting["state"], "waiting_material")
        self.assertIsNone(waiting["snapshot_id"])
        self.assertEqual(service.get_job(waiting["job_id"])["units"], [])
        service.drain()
        self.assertEqual(len(gateway.calls), 0)

        make_case_and_material(provider, material_id="WB-K17-M001", pages=[""])
        provider.update_material("WB-K17-M001", scan_status="scanning")
        # Empty pages with scanning status: still waiting, no model call.
        synced = service.sync_case("WB-K17")
        self.assertEqual(synced["job"]["job_id"], waiting["job_id"])
        self.assertEqual(synced["job"]["state"], "waiting_material")
        service.drain()
        self.assertEqual(len(gateway.calls), 0)

        provider.update_material(
            "WB-K17-M001",
            scan_status="completed",
            pages=[
                "合成测试材料（第1页）\n"
                "2025年3月2日，青禾设备向明川商贸出具订单。"
            ],
        )
        synced_again = service.sync_case("WB-K17")
        self.assertEqual(synced_again["job"]["job_id"], waiting["job_id"])
        self.assertEqual(synced_again["job"]["state"], "queued")
        service.drain()
        finished = service.get_job(waiting["job_id"])
        self.assertEqual(finished["job"]["state"], "completed")
        self.assertEqual(len(gateway.calls), 1)

    def test_empty_material_fails_without_no_fact_tables(self):
        provider = ControlledProvider()
        make_case_and_material(provider, pages=["", "   "])
        service = self.make_service(provider=provider)
        job = service.start_for_case("WB-K17")
        service.drain()
        state = service.get_job(job["job_id"])
        self.assertEqual(state["job"]["state"], "partial_failed")
        prepare = next(unit for unit in state["units"] if unit["kind"] == "prepare")
        self.assertEqual(prepare["state"], "failed")
        self.assertEqual(prepare["error_code"], "EMPTY_MATERIAL")
        with self.assertRaises(ProcessingNotFound):
            service.get_tables("WB-K17")

    def test_max_model_tasks_per_case_pauses_job(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"],
            name="对账记录.txt",
        )
        gateway = ScriptedGateway()
        service = self.make_service(
            provider=provider,
            gateway=gateway,
            max_model_tasks_per_case=1,
        )
        job = service.start_for_case("WB-K17")
        service.drain()
        state = service.get_job(job["job_id"])
        self.assertEqual(state["job"]["state"], "paused")
        self.assertEqual(state["job"]["pause_reason"], "model_task_limit")
        self.assertIn("上限", state["job"]["error_summary"])
        self.assertEqual(len(gateway.calls), 1)
        self.assertEqual(state["job"]["counters"]["model_completed"], 1)
        self.assertFalse(service.run_one_unit())


class Batch2CoreTests(BaseProcessingTest):
    def snapshot_row(self, service, snapshot_id):
        with service.storage.reader() as connection:
            row = connection.execute(
                "SELECT * FROM snapshots WHERE snapshot_id = ?", (snapshot_id,)
            ).fetchone()
        return dict(row) if row is not None else None

    def revision_rows(self, service, case_id="WB-K17"):
        with service.storage.reader() as connection:
            rows = connection.execute(
                "SELECT revision_id, job_id, snapshot_id, status, sealed "
                "FROM revisions WHERE case_id = ? ORDER BY rowid",
                (case_id,),
            ).fetchall()
        return [dict(row) for row in rows]

    def test_active_snapshot_checkpoint_publishes_and_resume_does_not_rerun(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        runner = BlockingSkillRunner()
        service = self.make_service(provider=provider, skill_runner=runner)
        enable_needed(service)
        job = service.start_for_case("WB-K17")
        self.assertTrue(service.run_one_unit())
        self.assertTrue(service.run_one_unit())
        thread = threading.Thread(target=service.run_one_unit)
        thread.start()
        try:
            self.assertTrue(runner.started.wait(5.0))
            paused = service.pause_job(job["job_id"])
            self.assertEqual(paused["job"]["state"], "paused")
            self.assertEqual(paused["job"]["pause_reason"], "paused_by_user")
        finally:
            runner.release.set()
            thread.join(5.0)
        self.assertFalse(thread.is_alive())
        state = service.get_job(job["job_id"])
        self.assertEqual(state["job"]["state"], "paused")
        self.assertEqual(state["job"]["pause_reason"], "paused_by_user")
        build = next(u for u in state["units"] if u["kind"] == "build")
        self.assertEqual(build["state"], "completed")
        checkpoint_revision = build["checkpoint"]["revision_id"]
        self.assertTrue(checkpoint_revision)
        tables = service.get_tables("WB-K17")
        self.assertEqual(tables["status"], "candidate")
        self.assertEqual(tables["revision_id"], checkpoint_revision)
        self.assertEqual(runner.build_calls, 1)
        self.assertEqual(
            state["job"]["last_checkpoint"]["revision_id"], checkpoint_revision
        )
        self.assertEqual(state["job"]["last_checkpoint"]["unit_id"], build["unit_id"])

        resumed = service.resume_job(job["job_id"])
        self.assertEqual(resumed["job"]["state"], "completed")
        finished = service.get_job(job["job_id"])
        self.assertTrue(all(unit["attempts"] == 1 for unit in finished["units"]))
        self.assertEqual(runner.build_calls, 1)
        self.assertEqual(service.get_tables("WB-K17")["revision_id"], checkpoint_revision)

    def test_needed_cancelled_active_snapshot_checkpoint_still_publishes(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        runner = BlockingSkillRunner()
        service = self.make_service(provider=provider, skill_runner=runner)
        enable_needed(service)
        job = service.start_for_case("WB-K17")
        self.assertTrue(service.run_one_unit())
        self.assertTrue(service.run_one_unit())
        thread = threading.Thread(target=service.run_one_unit)
        thread.start()
        try:
            self.assertTrue(runner.started.wait(5.0))
            cancelled = service.cancel_for_case("WB-K17")
            self.assertEqual(cancelled["state"], "paused")
            self.assertEqual(cancelled["pause_reason"], "needed_cancelled")
        finally:
            runner.release.set()
            thread.join(5.0)
        self.assertFalse(thread.is_alive())
        state = service.get_job(job["job_id"])
        self.assertEqual(state["job"]["state"], "paused")
        self.assertEqual(state["job"]["pause_reason"], "needed_cancelled")
        build = next(u for u in state["units"] if u["kind"] == "build")
        self.assertEqual(build["state"], "completed")
        tables = service.get_tables("WB-K17")
        self.assertEqual(tables["revision_id"], build["checkpoint"]["revision_id"])
        before = processing_table_counts(service)
        self.assert_conflict(
            "job_not_resumable", lambda: service.resume_job(job["job_id"])
        )
        after = processing_table_counts(service)
        self.assertEqual(after, before)
        self.assertEqual(service.get_job(job["job_id"])["job"]["state"], "paused")
        self.assertEqual(
            service.get_tables("WB-K17")["revision_id"],
            build["checkpoint"]["revision_id"],
        )

    def test_superseded_snapshot_late_build_does_not_publish_or_downgrade(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        runner = BlockingSkillRunner()
        service = self.make_service(provider=provider, skill_runner=runner)
        enable_needed(service)
        runner.block_next = False
        job1 = service.start_for_case("WB-K17")
        service.drain()
        first_revision = service.get_tables("WB-K17")["revision_id"]
        self.assertEqual(first_revision, "REV-000001")
        runner.block_next = True

        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"],
            name="对账记录.txt",
        )
        synced = service.sync_case("WB-K17")
        job2 = synced["job"]
        snapshot2 = synced["snapshot"]["snapshot_id"]
        self.assertNotEqual(job2["job_id"], job1["job_id"])
        while True:
            state = service.get_job(job2["job_id"])
            pending_non_build = [
                unit
                for unit in state["units"]
                if unit["state"] == "pending" and unit["kind"] != "build"
            ]
            if not pending_non_build:
                break
            self.assertTrue(service.run_one_unit())
        thread = threading.Thread(target=service.run_one_unit)
        thread.start()
        try:
            self.assertTrue(runner.started.wait(5.0))
            cancelled = service.cancel_for_case("WB-K17")
            self.assertEqual(cancelled["pause_reason"], "needed_cancelled")
            provider.add_material(
                "WB-K17-M003",
                ["合成测试材料（第1页）\n2025年3月11日，双方确认后续安排。"],
                name="补充记录.txt",
            )
            synced3 = service.sync_case("WB-K17")
            job3 = synced3["job"]
            snapshot3 = synced3["snapshot"]["snapshot_id"]
            self.assertNotEqual(job3["job_id"], job2["job_id"])
            superseded = service.get_job(job2["job_id"])["job"]
            self.assertEqual(superseded["state"], "paused")
            self.assertEqual(superseded["pause_reason"], "superseded")
            service.drain()
            self.assertEqual(
                service.get_job(job3["job_id"])["job"]["state"], "completed"
            )
            new_tables = service.get_tables("WB-K17")
            self.assertEqual(new_tables["snapshot_id"], snapshot3)
            self.assertNotEqual(new_tables["revision_id"], first_revision)
            new_revision = new_tables["revision_id"]
        finally:
            runner.release.set()
            thread.join(5.0)
        self.assertFalse(thread.is_alive())
        old_state = service.get_job(job2["job_id"])
        self.assertEqual(old_state["job"]["state"], "paused")
        self.assertEqual(old_state["job"]["pause_reason"], "superseded")
        build_unit = next(u for u in old_state["units"] if u["kind"] == "build")
        self.assertEqual(build_unit["state"], "completed")
        self.assertTrue(build_unit["checkpoint"]["revision_id"])
        latest = service.get_tables("WB-K17")
        self.assertEqual(latest["revision_id"], new_revision)
        self.assertEqual(latest["snapshot_id"], snapshot3)
        self.assertEqual(latest["status"], "candidate")
        snapshot2_row = self.snapshot_row(service, snapshot2)
        self.assertEqual(snapshot2_row["state"], "superseded")
        self.assertEqual(int(snapshot2_row["active"]), 0)
        revision_ids = [
            row["revision_id"] for row in self.revision_rows(service)
        ]
        self.assertNotIn(build_unit["checkpoint"]["revision_id"], revision_ids)
        rows = self.revision_rows(service)
        first_row = next(row for row in rows if row["revision_id"] == first_revision)
        self.assertEqual(first_row["status"], "superseded")
        latest_row = next(row for row in rows if row["revision_id"] == new_revision)
        self.assertEqual(latest_row["status"], "candidate")
        self.assertFalse(
            any(
                row["job_id"] == job2["job_id"]
                or row["snapshot_id"] == snapshot2
                for row in rows
            )
        )

    def test_resume_requires_needed_and_active_states_are_idempotent(self):
        service, provider = self.make_standalone()
        enable_needed(service)
        job = service.start_for_case("WB-K17")
        waiting_counts = processing_table_counts(service)
        resumed = service.resume_job(job["job_id"])
        self.assertEqual(resumed["job"]["state"], "queued")
        self.assertEqual(resumed["job"]["job_id"], job["job_id"])
        self.assertEqual(processing_table_counts(service), waiting_counts)

        claimed = service._claim_next_unit()
        self.assertIsNotNone(claimed)
        self.assertEqual(service.get_job(job["job_id"])["job"]["state"], "running")
        units_before = service.get_job(job["job_id"])["units"]
        counts_before = processing_table_counts(service)
        still_running = service.resume_job(job["job_id"])
        self.assertEqual(still_running["job"]["state"], "running")
        self.assertEqual(still_running["units"], units_before)
        self.assertEqual(processing_table_counts(service), counts_before)

        service2, provider2 = self.make_standalone(with_material=False)
        enable_needed(service2)
        waiting = service2.start_for_case("WB-K17")
        self.assertEqual(waiting["state"], "waiting_material")
        counts_before_wait = processing_table_counts(service2)
        waiting_again = service2.resume_job(waiting["job_id"])
        self.assertEqual(waiting_again["job"]["state"], "waiting_material")
        self.assertEqual(waiting_again["job"]["job_id"], waiting["job_id"])
        self.assertEqual(processing_table_counts(service2), counts_before_wait)

    def test_resume_gate_needed_and_terminal_states(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        service = self.make_service(provider=provider)
        job = service.start_for_case("WB-K17")
        self.assertTrue(service.run_one_unit())
        paused = service.pause_job(job["job_id"])
        self.assertEqual(paused["job"]["pause_reason"], "paused_by_user")
        before_counts = processing_table_counts(service)
        before_units = service.get_job(job["job_id"])["units"]
        error = self.assert_conflict(
            "needed_disabled", lambda: service.resume_job(job["job_id"])
        )
        self.assertEqual(error.code, "needed_disabled")
        self.assertEqual(service.get_job(job["job_id"])["job"]["state"], "paused")
        self.assertEqual(service.get_job(job["job_id"])["units"], before_units)
        self.assertEqual(processing_table_counts(service), before_counts)

        enable_needed(service)
        resumed = service.resume_job(job["job_id"])
        self.assertEqual(resumed["job"]["state"], "queued")
        service.drain()
        finished = service.get_job(job["job_id"])
        self.assertEqual(finished["job"]["state"], "completed")
        revision_id = service.get_tables("WB-K17")["revision_id"]
        self.assert_conflict(
            "job_not_resumable", lambda: service.resume_job(job["job_id"])
        )
        self.assertEqual(service.get_job(job["job_id"])["job"]["state"], "completed")
        self.assertEqual(service.get_tables("WB-K17")["revision_id"], revision_id)

    def test_resume_rejects_cancelled_superseded_and_invalid_ownership(self):
        # needed_cancelled is always rejected by public resume, even if needed=false.
        service, provider = self.make_standalone()
        enable_needed(service)
        job = service.start_for_case("WB-K17")
        self.assertTrue(service.run_one_unit())
        service.cancel_for_case("WB-K17")
        state_before = service.get_job(job["job_id"])
        self.assertEqual(state_before["job"]["pause_reason"], "needed_cancelled")
        counts_before = processing_table_counts(service)
        self.assert_conflict(
            "job_not_resumable", lambda: service.resume_job(job["job_id"])
        )
        enable_needed(service)
        self.assert_conflict(
            "job_not_resumable", lambda: service.resume_job(job["job_id"])
        )
        with service.storage.transaction() as connection:
            connection.execute(
                "UPDATE jobs SET cancel_requested = 0 WHERE job_id = ?",
                (job["job_id"],),
            )
        self.assert_conflict(
            "job_not_resumable", lambda: service.resume_job(job["job_id"])
        )
        self.assertEqual(processing_table_counts(service), counts_before)
        self.assertEqual(
            service.get_job(job["job_id"])["units"], state_before["units"]
        )
        self.assertEqual(
            service.get_job(job["job_id"])["job"]["state"], "paused"
        )

        # superseded: resume/retry rejected with zero side effects, latest stays new.
        service2, provider2 = self.make_standalone()
        enable_needed(service2)
        old_job = service2.start_for_case("WB-K17")
        self.assertTrue(service2.run_one_unit())
        service2.cancel_for_case("WB-K17")
        provider2.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"],
            name="对账记录.txt",
        )
        synced = service2.sync_case("WB-K17")
        new_job = synced["job"]
        service2.drain()
        latest_revision = service2.get_tables("WB-K17")["revision_id"]
        self.assertEqual(
            service2.get_job(old_job["job_id"])["job"]["pause_reason"], "superseded"
        )
        old_state = service2.get_job(old_job["job_id"])
        old_counts = processing_table_counts(service2)
        old_revisions = self.revision_rows(service2)
        self.assert_conflict(
            "job_not_resumable", lambda: service2.resume_job(old_job["job_id"])
        )
        self.assert_conflict(
            "job_not_retryable", lambda: service2.retry_job(old_job["job_id"])
        )
        self.assertEqual(service2.get_job(old_job["job_id"])["job"], old_state["job"])
        self.assertEqual(processing_table_counts(service2), old_counts)
        self.assertEqual(self.revision_rows(service2), old_revisions)
        self.assertEqual(
            service2.get_tables("WB-K17")["revision_id"], latest_revision
        )
        self.assertEqual(service2.get_tables("WB-K17")["job_id"], new_job["job_id"])
        started_again = service2.start_for_case("WB-K17")
        self.assertEqual(started_again["job_id"], new_job["job_id"])
        self.assertEqual(
            service2.get_job(old_job["job_id"])["job"]["pause_reason"], "superseded"
        )

        # non-active snapshot: resume/retry must reject without modifying rows.
        service3, provider3 = self.make_standalone()
        enable_needed(service3)
        job3 = service3.start_for_case("WB-K17")
        self.assertTrue(service3.run_one_unit())
        service3.pause_job(job3["job_id"])
        with service3.storage.transaction() as connection:
            connection.execute(
                "UPDATE snapshots SET state = 'closed', active = 0, closed_at = ? "
                "WHERE snapshot_id = ?",
                ("2026-12-24T00:00:00Z", job3["snapshot_id"]),
            )
        paused_state = service3.get_job(job3["job_id"])
        counts3 = processing_table_counts(service3)
        self.assert_conflict(
            "snapshot_not_active", lambda: service3.resume_job(job3["job_id"])
        )
        self.assertEqual(service3.get_job(job3["job_id"])["job"], paused_state["job"])
        self.assertEqual(processing_table_counts(service3), counts3)

        # unknown pause reason fails closed.
        service4, provider4 = self.make_standalone()
        enable_needed(service4)
        job4 = service4.start_for_case("WB-K17")
        service4.pause_job(job4["job_id"])
        with service4.storage.transaction() as connection:
            connection.execute(
                "UPDATE jobs SET pause_reason = 'mystery_reason' WHERE job_id = ?",
                (job4["job_id"],),
            )
        self.assert_conflict(
            "job_not_resumable", lambda: service4.resume_job(job4["job_id"])
        )
        self.assert_conflict(
            "job_not_retryable", lambda: service4.retry_job(job4["job_id"])
        )
        self.assertEqual(service4.get_job(job4["job_id"])["job"]["state"], "paused")

        # non-latest job for the snapshot is rejected as job_not_current.
        service5, provider5 = self.make_standalone()
        enable_needed(service5)
        job5 = service5.start_for_case("WB-K17")
        self.assertTrue(service5.run_one_unit())
        service5.pause_job(job5["job_id"])
        with service5.storage.transaction() as connection:
            connection.execute(
                "INSERT INTO jobs(job_id, case_id, snapshot_id, trigger_type, scope, "
                "state, current_stage, current_unit, counters_json, last_progress_at, "
                "error_summary, pause_reason, cancel_requested, "
                "configuration_versions_json, created_at, updated_at) "
                "VALUES (?, ?, ?, 'needed', 'initial', 'completed', 'completed', NULL, "
                "'{}', NULL, NULL, NULL, 0, '{}', ?, ?)",
                (
                    "JOB-999999",
                    "WB-K17",
                    job5["snapshot_id"],
                    "2099-01-01T00:00:00Z",
                    "2099-01-01T00:00:00Z",
                ),
            )
        self.assert_conflict(
            "job_not_current", lambda: service5.resume_job(job5["job_id"])
        )
        self.assertEqual(
            service5.get_job(job5["job_id"])["job"]["state"], "paused"
        )

    def test_model_task_limit_resume_rechecks_limit_without_spin(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"],
            name="对账记录.txt",
        )
        gateway = ScriptedGateway()
        service = self.make_service(
            provider=provider,
            gateway=gateway,
            max_model_tasks_per_case=1,
        )
        job = service.start_for_case("WB-K17")
        service.drain()
        state = service.get_job(job["job_id"])
        self.assertEqual(state["job"]["state"], "paused")
        self.assertEqual(state["job"]["pause_reason"], "model_task_limit")
        self.assertEqual(len(gateway.calls), 1)
        self.assert_conflict(
            "needed_disabled", lambda: service.resume_job(job["job_id"])
        )
        enable_needed(service)
        refused = self.assert_conflict(
            "model_task_limit", lambda: service.resume_job(job["job_id"])
        )
        self.assertIn("已用 1 / 上限 1", refused.message)
        self.assert_conflict(
            "model_task_limit", lambda: service.retry_job(job["job_id"])
        )
        service.drain()
        repaused = service.get_job(job["job_id"])
        self.assertEqual(repaused["job"]["state"], "paused")
        self.assertEqual(repaused["job"]["pause_reason"], "model_task_limit")
        self.assertEqual(len(gateway.calls), 1)

    def test_start_for_case_restore_only_cancelled_with_needed_and_same_materials(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        service = self.make_service(provider=provider)
        enable_needed(service)
        job = service.start_for_case("WB-K17")
        self.assertTrue(service.run_one_unit())
        cancelled = service.cancel_for_case("WB-K17")
        self.assertEqual(cancelled["pause_reason"], "needed_cancelled")
        state = service._get_case_state()
        current = state.get_needed("WB-K17")
        state.set_needed("WB-K17", False, current["state_version"], "tester")
        not_restored = service.start_for_case("WB-K17")
        self.assertEqual(not_restored["job_id"], job["job_id"])
        self.assertEqual(not_restored["state"], "paused")
        self.assertEqual(not_restored["pause_reason"], "needed_cancelled")

        enable_needed(service)
        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"],
            name="对账记录.txt",
        )
        new_job = service.start_for_case("WB-K17")
        self.assertNotEqual(new_job["job_id"], job["job_id"])
        self.assertEqual(new_job["state"], "queued")
        old = service.get_job(job["job_id"])["job"]
        self.assertEqual(old["state"], "paused")
        self.assertEqual(old["pause_reason"], "superseded")
        service.drain()
        self.assertEqual(service.get_job(new_job["job_id"])["job"]["state"], "completed")

    def test_restart_recovers_running_units_for_paused_job_and_preserves_reason(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        case_state = CountingCaseState()
        service = self.make_service(provider=provider, case_state=case_state)
        enable_needed(service)
        job = service.start_for_case("WB-K17")
        self.assertTrue(service.run_one_unit())
        claimed = service._claim_next_unit()
        self.assertIsNotNone(claimed)
        self.assertEqual(claimed["unit"]["kind"], "model")
        paused = service.pause_job(job["job_id"])
        self.assertEqual(paused["job"]["state"], "paused")
        self.assertEqual(paused["job"]["pause_reason"], "paused_by_user")
        running_unit = next(
            unit
            for unit in paused["units"]
            if unit["unit_id"] == claimed["unit"]["unit_id"]
        )
        self.assertEqual(running_unit["state"], "running")
        attempts_before = running_unit["attempts"]

        restarted = self.make_service(provider=provider, case_state=case_state)
        recovered = restarted.get_job(job["job_id"])
        self.assertEqual(recovered["job"]["state"], "paused")
        self.assertEqual(recovered["job"]["pause_reason"], "paused_by_user")
        self.assertIsNone(recovered["job"]["current_unit"])
        self.assertTrue(
            all(unit["state"] != "running" for unit in recovered["units"])
        )
        recovered_unit = next(
            unit
            for unit in recovered["units"]
            if unit["unit_id"] == claimed["unit"]["unit_id"]
        )
        self.assertEqual(recovered_unit["state"], "pending")
        self.assertIsNone(recovered_unit["started_at"])
        self.assertEqual(recovered_unit["attempts"], attempts_before)

        resumed = restarted.resume_job(job["job_id"])
        self.assertEqual(resumed["job"]["state"], "queued")
        restarted.drain()
        finished = restarted.get_job(job["job_id"])
        self.assertEqual(finished["job"]["state"], "completed")
        final_unit = next(
            unit
            for unit in finished["units"]
            if unit["unit_id"] == claimed["unit"]["unit_id"]
        )
        self.assertEqual(final_unit["attempts"], attempts_before + 1)
        self.assertEqual(restarted.get_tables("WB-K17")["status"], "candidate")

    def test_restart_recovers_running_unit_for_cancelled_job_and_resume_rejected(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        case_state = CountingCaseState()
        service = self.make_service(provider=provider, case_state=case_state)
        enable_needed(service)
        job = service.start_for_case("WB-K17")
        self.assertTrue(service.run_one_unit())
        claimed = service._claim_next_unit()
        self.assertIsNotNone(claimed)
        self.assertEqual(claimed["unit"]["kind"], "model")
        cancelled = service.cancel_for_case("WB-K17")
        self.assertEqual(cancelled["state"], "paused")
        self.assertEqual(cancelled["pause_reason"], "needed_cancelled")

        restarted = self.make_service(provider=provider, case_state=case_state)
        recovered = restarted.get_job(job["job_id"])
        self.assertEqual(recovered["job"]["state"], "paused")
        self.assertEqual(recovered["job"]["pause_reason"], "needed_cancelled")
        self.assertIsNone(recovered["job"]["current_unit"])
        self.assertTrue(
            all(unit["state"] != "running" for unit in recovered["units"])
        )
        model_unit = next(
            unit
            for unit in recovered["units"]
            if unit["unit_id"] == claimed["unit"]["unit_id"]
        )
        self.assertEqual(model_unit["state"], "pending")
        counts_before = processing_table_counts(restarted)
        self.assert_conflict(
            "job_not_resumable", lambda: restarted.resume_job(job["job_id"])
        )
        self.assertEqual(processing_table_counts(restarted), counts_before)
        self.assertEqual(
            restarted.get_job(job["job_id"])["job"]["pause_reason"],
            "needed_cancelled",
        )

        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"],
            name="对账记录.txt",
        )
        synced = restarted.sync_case("WB-K17")
        self.assertNotEqual(synced["job"]["job_id"], job["job_id"])
        self.assertEqual(
            restarted.get_job(job["job_id"])["job"]["pause_reason"], "superseded"
        )
        restarted.drain()
        self.assertEqual(
            restarted.get_job(synced["job"]["job_id"])["job"]["state"], "completed"
        )
        final_old = restarted.get_job(job["job_id"])
        self.assertTrue(
            all(unit["state"] != "running" for unit in final_old["units"])
        )

    def test_restart_recovers_running_job_without_pause(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        case_state = CountingCaseState()
        service = self.make_service(provider=provider, case_state=case_state)
        enable_needed(service)
        job = service.start_for_case("WB-K17")
        self.assertTrue(service.run_one_unit())
        claimed = service._claim_next_unit()
        self.assertIsNotNone(claimed)
        self.assertEqual(service.get_job(job["job_id"])["job"]["state"], "running")

        restarted = self.make_service(provider=provider, case_state=case_state)
        recovered = restarted.get_job(job["job_id"])
        self.assertEqual(recovered["job"]["state"], "queued")
        self.assertIsNone(recovered["job"]["current_unit"])
        self.assertTrue(
            all(unit["state"] != "running" for unit in recovered["units"])
        )
        unit = next(
            u for u in recovered["units"] if u["unit_id"] == claimed["unit"]["unit_id"]
        )
        self.assertEqual(unit["state"], "pending")
        self.assertEqual(unit["attempts"], 1)
        restarted.drain()
        self.assertEqual(
            restarted.get_job(job["job_id"])["job"]["state"], "completed"
        )
        self.assertEqual(restarted.get_tables("WB-K17")["status"], "candidate")

    def test_worker_does_not_spin_on_unclaimable_pending_units(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        service = self.make_service(provider=provider)
        job = service.start_for_case("WB-K17")
        self.assertTrue(service.run_one_unit())
        claimed = service._claim_next_unit()
        self.assertIsNotNone(claimed)
        self.assertEqual(claimed["unit"]["kind"], "model")
        # Leave model running with build pending; build is not claimable yet.
        self.assertFalse(service._has_runnable_jobs_locked())
        claim_calls = {"count": 0}
        original_claim = service._claim_next_unit

        def counting_claim():
            claim_calls["count"] += 1
            return original_claim()

        service._claim_next_unit = counting_claim
        worker = threading.Thread(target=service._worker_loop, name="test-idle-worker")
        worker.daemon = True
        service._worker_thread = worker
        worker.start()
        time.sleep(0.15)
        self.assertEqual(claim_calls["count"], 0)
        started = time.monotonic()
        service.shutdown()
        elapsed = time.monotonic() - started
        self.assertFalse(worker.is_alive())
        self.assertLess(elapsed, 1.5)
        self.assertEqual(claim_calls["count"], 0)
        self.assertEqual(service.get_job(job["job_id"])["job"]["state"], "running")

    def test_partial_failed_retry_reactivates_closed_snapshot_and_sync_stays_single(self):
        provider = ControlledProvider()
        make_case_and_material(provider, material_id="WB-K17-M001")
        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"],
            name="对账记录.txt",
        )
        failed_once = {"done": False}

        def handler(request, call_number):
            if (
                request["materials"][0]["material_id"] == "WB-K17-M001"
                and not failed_once["done"]
            ):
                failed_once["done"] = True
                return ""
            return DELEGATE

        gateway = ScriptedGateway(handler)
        service = self.make_service(provider=provider, gateway=gateway)
        enable_needed(service)
        job = service.start_for_case("WB-K17")
        service.drain()
        partial = service.get_job(job["job_id"])
        self.assertEqual(partial["job"]["state"], "partial_failed")
        snapshot_id = job["snapshot_id"]
        snapshot = self.snapshot_row(service, snapshot_id)
        self.assertEqual(snapshot["state"], "closed")
        self.assertEqual(int(snapshot["active"]), 0)
        old_revision = service.get_tables("WB-K17")["revision_id"]
        service.review_revision(old_revision, "张复核", True)
        counts_before = processing_table_counts(service)
        calls_before = len(gateway.calls)

        retried = service.retry_job(job["job_id"])
        self.assertEqual(retried["job"]["state"], "queued")
        self.assertEqual(retried["job"]["snapshot_id"], snapshot_id)
        self.assertEqual(retried["job"]["job_id"], job["job_id"])
        self.assertEqual(processing_table_counts(service), counts_before)
        snapshot = self.snapshot_row(service, snapshot_id)
        self.assertEqual(snapshot["state"], "fixed")
        self.assertEqual(int(snapshot["active"]), 1)
        self.assertIsNone(snapshot["closed_at"])

        provider.add_material(
            "WB-K17-M003",
            ["合成测试材料（第1页）\n2025年3月11日，双方确认后续安排。"],
            name="补充记录.txt",
        )
        synced = service.sync_case("WB-K17")
        self.assertEqual(synced["snapshot"]["snapshot_id"], snapshot_id)
        self.assertEqual(synced["job"]["job_id"], job["job_id"])
        entry_ids = [entry["material_id"] for entry in synced["snapshot"]["entries"]]
        self.assertEqual(entry_ids, ["WB-K17-M001", "WB-K17-M002"])
        self.assertEqual(processing_table_counts(service)["snapshots"], counts_before["snapshots"])
        self.assertEqual(processing_table_counts(service)["jobs"], counts_before["jobs"])

        service.drain()
        finished = service.get_job(job["job_id"])
        self.assertEqual(finished["job"]["state"], "completed")
        snapshot = self.snapshot_row(service, snapshot_id)
        self.assertEqual(snapshot["state"], "closed")
        self.assertEqual(int(snapshot["active"]), 0)
        tables = service.get_tables("WB-K17")
        self.assertNotEqual(tables["revision_id"], old_revision)
        self.assertEqual(tables["snapshot_id"], snapshot_id)
        old_tables = service.get_tables("WB-K17", old_revision)
        self.assertEqual(old_tables["status"], "sealed")
        self.assertTrue(old_tables["sealed"])
        self.assertGreater(len(gateway.calls), calls_before)

        next_sync = service.sync_case("WB-K17")
        self.assertNotEqual(next_sync["snapshot"]["snapshot_id"], snapshot_id)
        self.assertNotEqual(next_sync["job"]["job_id"], job["job_id"])
        self.assertEqual(len(next_sync["snapshot"]["entries"]), 3)

    def test_stale_partial_failed_retry_rejected_without_side_effects(self):
        provider = ControlledProvider()
        make_case_and_material(provider)
        failed_once = {"done": False}

        def handler(request, call_number):
            if not failed_once["done"]:
                failed_once["done"] = True
                return ""
            return DELEGATE

        gateway = ScriptedGateway(handler)
        service = self.make_service(provider=provider, gateway=gateway)
        enable_needed(service)
        old_job = service.start_for_case("WB-K17")
        service.drain()
        self.assertEqual(
            service.get_job(old_job["job_id"])["job"]["state"], "partial_failed"
        )
        snapshot1 = old_job["snapshot_id"]
        provider.add_material(
            "WB-K17-M002",
            ["合成测试材料（第1页）\n2025年3月9日，双方核对交付数量并记录差异。"],
            name="对账记录.txt",
        )
        synced = service.sync_case("WB-K17")
        new_job = synced["job"]
        snapshot2 = synced["snapshot"]["snapshot_id"]
        self.assertNotEqual(new_job["job_id"], old_job["job_id"])
        old_state = service.get_job(old_job["job_id"])
        old_revision_rows = self.revision_rows(service)
        calls_before = len(gateway.calls)
        counts_before = processing_table_counts(service)

        self.assert_conflict(
            "snapshot_not_active", lambda: service.retry_job(old_job["job_id"])
        )
        self.assertEqual(service.get_job(old_job["job_id"]), old_state)
        self.assertEqual(self.snapshot_row(service, snapshot1)["state"], "closed")
        self.assertEqual(int(self.snapshot_row(service, snapshot1)["active"]), 0)
        self.assertEqual(self.snapshot_row(service, snapshot2)["state"], "fixed")
        self.assertEqual(int(self.snapshot_row(service, snapshot2)["active"]), 1)
        self.assertEqual(self.revision_rows(service), old_revision_rows)
        self.assertEqual(processing_table_counts(service), counts_before)
        self.assertEqual(len(gateway.calls), calls_before)

        service.drain()
        self.assertEqual(service.get_job(new_job["job_id"])["job"]["state"], "completed")
        latest_revision = service.get_tables("WB-K17")["revision_id"]
        latest_snapshot = service.get_tables("WB-K17")["snapshot_id"]
        self.assertEqual(latest_snapshot, snapshot2)
        old_state_after = service.get_job(old_job["job_id"])
        old_revisions_after = self.revision_rows(service)
        calls_after = len(gateway.calls)
        counts_after = processing_table_counts(service)
        self.assert_conflict(
            "snapshot_not_active", lambda: service.retry_job(old_job["job_id"])
        )
        self.assertEqual(service.get_job(old_job["job_id"]), old_state_after)
        self.assertEqual(self.revision_rows(service), old_revisions_after)
        self.assertEqual(len(gateway.calls), calls_after)
        self.assertEqual(processing_table_counts(service), counts_after)
        self.assertEqual(service.get_tables("WB-K17")["revision_id"], latest_revision)
        self.assertEqual(service.get_tables("WB-K17")["snapshot_id"], snapshot2)
        self.assertEqual(self.snapshot_row(service, snapshot1)["state"], "closed")
        self.assertEqual(int(self.snapshot_row(service, snapshot1)["active"]), 0)

    def test_retry_gates_non_partial_states_running_units_and_completed_compat(self):
        def fail_gateway():
            return ScriptedGateway(lambda request, call_number: "")

        service, provider = self.make_standalone(gateway=fail_gateway())
        enable_needed(service)
        job = service.start_for_case("WB-K17")
        service.drain()
        self.assertEqual(
            service.get_job(job["job_id"])["job"]["state"], "partial_failed"
        )
        snapshot_id = job["snapshot_id"]

        with service.storage.transaction() as connection:
            connection.execute(
                "UPDATE jobs SET state = 'paused', pause_reason = 'paused_by_user', "
                "cancel_requested = 0 WHERE job_id = ?",
                (job["job_id"],),
            )
        state_before = service.get_job(job["job_id"])
        counts_before = processing_table_counts(service)
        revisions_before = self.revision_rows(service)
        self.assert_conflict(
            "job_not_retryable", lambda: service.retry_job(job["job_id"])
        )
        self.assertEqual(service.get_job(job["job_id"]), state_before)
        self.assertEqual(processing_table_counts(service), counts_before)
        self.assertEqual(self.revision_rows(service), revisions_before)

        service2, provider2 = self.make_standalone(gateway=fail_gateway())
        job2 = service2.start_for_case("WB-K17")
        service2.drain()
        self.assertEqual(
            service2.get_job(job2["job_id"])["job"]["state"], "partial_failed"
        )
        counts2 = processing_table_counts(service2)
        self.assert_conflict(
            "needed_disabled", lambda: service2.retry_job(job2["job_id"])
        )
        self.assertEqual(processing_table_counts(service2), counts2)
        enable_needed(service2)

        for bad_state in ("paused", "queued", "running", "waiting_material"):
            with self.subTest(state=bad_state):
                with service2.storage.transaction() as connection:
                    connection.execute(
                        "UPDATE jobs SET state = ? WHERE job_id = ?",
                        (bad_state, job2["job_id"]),
                    )
                snapshot_before = self.snapshot_row(service2, job2["snapshot_id"])
                state_before = service2.get_job(job2["job_id"])
                self.assert_conflict(
                    "job_not_retryable", lambda: service2.retry_job(job2["job_id"])
                )
                self.assertEqual(service2.get_job(job2["job_id"]), state_before)
                self.assertEqual(
                    self.snapshot_row(service2, job2["snapshot_id"]), snapshot_before
                )

        with service2.storage.transaction() as connection:
            connection.execute(
                "UPDATE jobs SET state = 'partial_failed' WHERE job_id = ?",
                (job2["job_id"],),
            )
            build_unit = connection.execute(
                "SELECT unit_id FROM units WHERE job_id = ? AND kind = 'build'",
                (job2["job_id"],),
            ).fetchone()
            connection.execute(
                "UPDATE units SET state = 'running' WHERE unit_id = ?",
                (build_unit["unit_id"],),
            )
        snapshot_before = self.snapshot_row(service2, job2["snapshot_id"])
        self.assert_conflict(
            "job_not_retryable", lambda: service2.retry_job(job2["job_id"])
        )
        self.assertEqual(
            self.snapshot_row(service2, job2["snapshot_id"]), snapshot_before
        )
        self.assertEqual(int(snapshot_before["active"]), 0)

        # Completed job with no failed/skipped units keeps 200/no-op compatibility,
        # without requiring needed or ownership changes.
        service3, provider3 = self.make_standalone()
        job3 = service3.start_for_case("WB-K17")
        service3.drain()
        completed = service3.get_job(job3["job_id"])
        self.assertEqual(completed["job"]["state"], "completed")
        counts3 = processing_table_counts(service3)
        revisions3 = self.revision_rows(service3)
        snapshot3_before = self.snapshot_row(service3, job3["snapshot_id"])
        retried = service3.retry_job(job3["job_id"])
        self.assertEqual(retried["job"]["state"], "completed")
        self.assertEqual(processing_table_counts(service3), counts3)
        self.assertEqual(self.revision_rows(service3), revisions3)
        self.assertEqual(
            self.snapshot_row(service3, job3["snapshot_id"]), snapshot3_before
        )

    def test_repeated_partial_failure_can_retry_again_on_same_snapshot(self):
        provider = ControlledProvider()
        make_case_and_material(provider)

        def handler(request, call_number):
            if call_number <= 2:
                return ""
            return DELEGATE

        service = self.make_service(provider=provider, gateway=ScriptedGateway(handler))
        enable_needed(service)
        job = service.start_for_case("WB-K17")
        service.drain()
        snapshot_id = job["snapshot_id"]
        self.assertEqual(
            service.get_job(job["job_id"])["job"]["state"], "partial_failed"
        )
        counts_before = processing_table_counts(service)

        first = service.retry_job(job["job_id"])
        self.assertEqual(first["job"]["state"], "queued")
        self.assertEqual(first["job"]["snapshot_id"], snapshot_id)
        service.drain()
        second_partial = service.get_job(job["job_id"])
        self.assertEqual(second_partial["job"]["state"], "partial_failed")
        snapshot = self.snapshot_row(service, snapshot_id)
        self.assertEqual(snapshot["state"], "closed")
        self.assertEqual(int(snapshot["active"]), 0)
        after_first_retry = processing_table_counts(service)
        for key in ("snapshots", "jobs", "units", "revisions"):
            self.assertEqual(after_first_retry[key], counts_before[key])
        with self.assertRaises(ProcessingNotFound):
            service.get_tables("WB-K17")

        second = service.retry_job(job["job_id"])
        self.assertEqual(second["job"]["state"], "queued")
        self.assertEqual(second["job"]["snapshot_id"], snapshot_id)
        service.drain()
        final = service.get_job(job["job_id"])
        self.assertEqual(final["job"]["state"], "completed")
        self.assertEqual(final["job"]["snapshot_id"], snapshot_id)
        final_counts = processing_table_counts(service)
        for key in ("snapshots", "jobs", "units"):
            self.assertEqual(final_counts[key], counts_before[key])
        self.assertEqual(service.get_tables("WB-K17")["snapshot_id"], snapshot_id)


class ProcessingApiTests(BaseProcessingTest):
    def setUp(self):
        super(ProcessingApiTests, self).setUp()
        self.provider = ControlledProvider()
        make_case_and_material(self.provider)
        self.service = self.make_service(provider=self.provider)
        service_module.set_processing_service(self.service)
        app = FastAPI()
        app.include_router(jobs_api.router)
        app.include_router(results_api.router)
        self.client = TestClient(app)

    def _start_and_finish(self):
        job = self.service.start_for_case("WB-K17")
        self.service.drain()
        return job

    def test_job_endpoints_pause_resume_and_not_found(self):
        enable_needed(self.service)
        job = self.service.start_for_case("WB-K17")
        response = self.client.get("/api/jobs/%s" % job["job_id"])
        self.assertEqual(response.status_code, 200)
        payload = response.json()
        self.assertIn("job", payload)
        self.assertIn("units", payload)
        for key in (
            "job_id",
            "case_id",
            "snapshot_id",
            "state",
            "current_stage",
            "current_unit",
            "counters",
            "last_progress_at",
            "error_summary",
        ):
            self.assertIn(key, payload["job"])

        paused = self.client.post("/api/jobs/%s/pause" % job["job_id"])
        self.assertEqual(paused.status_code, 200)
        self.assertEqual(paused.json()["job"]["state"], "paused")
        resumed = self.client.post("/api/jobs/%s/resume" % job["job_id"])
        self.assertEqual(resumed.status_code, 200)
        self.assertEqual(resumed.json()["job"]["state"], "queued")
        self.service.drain()
        finished = self.client.get("/api/jobs/%s" % job["job_id"]).json()
        self.assertEqual(finished["job"]["state"], "completed")
        retry_again = self.client.post("/api/jobs/%s/retry" % job["job_id"])
        self.assertEqual(retry_again.status_code, 200)
        self.assertEqual(retry_again.json()["job"]["state"], "completed")
        self.assertEqual(self.client.get("/api/jobs/NOPE").status_code, 404)
        self.assertEqual(self.client.post("/api/jobs/NOPE/pause").status_code, 404)

    def test_tables_review_and_export_endpoints(self):
        job = self._start_and_finish()
        tables_response = self.client.get("/api/cases/WB-K17/tables?revision=latest")
        self.assertEqual(tables_response.status_code, 200)
        tables = tables_response.json()
        for key in ("revision_id", "status", "people", "events", "notes"):
            self.assertIn(key, tables)
        self.assertEqual(tables["status"], "candidate")
        revision_id = tables["revision_id"]
        specific = self.client.get(
            "/api/cases/WB-K17/tables?revision=%s" % revision_id
        )
        self.assertEqual(specific.status_code, 200)
        self.assertEqual(specific.json()["revision_id"], revision_id)
        self.assertEqual(
            self.client.get("/api/cases/UNKNOWN/tables").status_code, 404
        )

        invalid_reviewer = self.client.post(
            "/api/revisions/%s/review" % revision_id,
            json={"reviewer": "  ", "confirmation": True},
        )
        self.assertEqual(invalid_reviewer.status_code, 400)
        invalid_confirmation = self.client.post(
            "/api/revisions/%s/review" % revision_id,
            json={"reviewer": "张复核", "confirmation": False},
        )
        self.assertEqual(invalid_confirmation.status_code, 400)
        review = self.client.post(
            "/api/revisions/%s/review" % revision_id,
            json={"reviewer": "张复核", "confirmation": True},
        )
        self.assertEqual(review.status_code, 200)
        self.assertEqual(
            review.json(),
            {"revision_id": revision_id, "status": "sealed", "sealed": True},
        )
        sealed_tables = self.client.get("/api/cases/WB-K17/tables").json()
        self.assertEqual(sealed_tables["status"], "sealed")
        self.assertTrue(sealed_tables["sealed"])
        self.assertEqual(sealed_tables["reviewer"], "张复核")
        reviewed_at = sealed_tables["reviewed_at"]
        self.assertTrue(reviewed_at)

        export = self.client.get("/api/cases/WB-K17/export?revision=latest")
        self.assertEqual(export.status_code, 200)
        self.assertEqual(
            export.headers["content-type"].replace(" ", "").lower(),
            "text/markdown;charset=utf-8",
        )
        artifact_markdown = (
            self.data_dir
            / "artifacts"
            / job["job_id"]
            / revision_id
            / "tables.md"
        ).read_text(encoding="utf-8")
        self.assertEqual(export.text, artifact_markdown)
        self.assertEqual(
            self.client.get("/api/cases/UNKNOWN/export").status_code, 404
        )
        self.assertEqual(
            self.client.post(
                "/api/revisions/NOPE/review",
                json={"reviewer": "张复核", "confirmation": True},
            ).status_code,
            404,
        )

    def test_retry_endpoint_recovers_failed_job(self):
        failed = {"done": False}

        def handler(request, call_number):
            if not failed["done"]:
                failed["done"] = True
                return "not-json"
            return DELEGATE

        gateway = ScriptedGateway(handler)
        service = ProcessingService(
            db_path=self.data_dir / "retry-api.sqlite3",
            provider=self.provider,
            case_state=CountingCaseState(),
            gateway=gateway,
            start_worker=False,
        )
        self.services.append(service)
        service_module.set_processing_service(service)
        enable_needed(service)
        job = service.start_for_case("WB-K17")
        service.drain()
        self.assertEqual(service.get_job(job["job_id"])["job"]["state"], "partial_failed")
        response = self.client.post("/api/jobs/%s/retry" % job["job_id"])
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["job"]["state"], "queued")
        service.drain()
        finished = service.get_job(job["job_id"])
        self.assertEqual(finished["job"]["state"], "completed")
        self.assertEqual(service.get_tables("WB-K17")["status"], "candidate")


if __name__ == "__main__":
    unittest.main()
