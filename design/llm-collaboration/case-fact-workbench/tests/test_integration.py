from __future__ import annotations

import os
import shutil
import tempfile
import unittest

from fastapi.testclient import TestClient

_ORIGINAL_DB_ENV = os.environ.get("WORKBENCH_DB_PATH")
_ORIGINAL_AUTOSTART = os.environ.get("CASE_FACT_PROCESSING_AUTOSTART")
_TMP_ROOT = tempfile.mkdtemp(prefix="workbench-integration-module-")
os.environ["WORKBENCH_DB_PATH"] = os.path.join(_TMP_ROOT, "workbench.sqlite3")
os.environ["CASE_FACT_PROCESSING_AUTOSTART"] = "0"

from app.case_state import get_case_state  # noqa: E402
from app.db import reset_initialization_cache  # noqa: E402
from app.main import create_app  # noqa: E402
from app.processing.service import (  # noqa: E402
    get_processing_service,
    reset_processing_service,
)
from app.workbench import reset_provider  # noqa: E402


def tearDownModule():
    reset_processing_service()
    reset_provider()
    reset_initialization_cache()
    if _ORIGINAL_DB_ENV is None:
        os.environ.pop("WORKBENCH_DB_PATH", None)
    else:
        os.environ["WORKBENCH_DB_PATH"] = _ORIGINAL_DB_ENV
    if _ORIGINAL_AUTOSTART is None:
        os.environ.pop("CASE_FACT_PROCESSING_AUTOSTART", None)
    else:
        os.environ["CASE_FACT_PROCESSING_AUTOSTART"] = _ORIGINAL_AUTOSTART
    shutil.rmtree(_TMP_ROOT, ignore_errors=True)


class IntegratedFlowTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory(prefix="workbench-integrated-")
        self.old_db = os.environ.get("WORKBENCH_DB_PATH")
        self.old_autostart = os.environ.get("CASE_FACT_PROCESSING_AUTOSTART")
        os.environ["WORKBENCH_DB_PATH"] = os.path.join(
            self.temp_dir.name, "workbench.sqlite3"
        )
        os.environ["CASE_FACT_PROCESSING_AUTOSTART"] = "0"
        reset_initialization_cache()
        reset_provider()
        reset_processing_service()
        self.app = create_app()
        self.client = TestClient(self.app)

    def tearDown(self):
        self.client.close()
        reset_processing_service()
        reset_provider()
        reset_initialization_cache()
        if self.old_db is None:
            os.environ.pop("WORKBENCH_DB_PATH", None)
        else:
            os.environ["WORKBENCH_DB_PATH"] = self.old_db
        if self.old_autostart is None:
            os.environ.pop("CASE_FACT_PROCESSING_AUTOSTART", None)
        else:
            os.environ["CASE_FACT_PROCESSING_AUTOSTART"] = self.old_autostart
        self.temp_dir.cleanup()

    def test_search_needed_tables_review_and_export(self):
        search = self.client.get("/api/cases", params={"q": "合测001"}).json()
        self.assertEqual(search["total"], 1)
        self.assertEqual(search["items"][0]["case_id"], "WB-K17")

        needed = self.client.put(
            "/api/cases/WB-K17/needed",
            json={"needed": True, "expected_version": 1, "actor": "集成测试员"},
        )
        self.assertEqual(needed.status_code, 200, needed.text)
        job = needed.json()["job"]
        self.assertIsNotNone(job)
        self.assertTrue(get_case_state().get_binding("WB-K17"))

        service = get_processing_service()
        service.drain()
        finished = self.client.get("/api/jobs/" + job["job_id"])
        self.assertEqual(finished.status_code, 200, finished.text)
        self.assertEqual(finished.json()["job"]["state"], "completed")

        tables = self.client.get("/api/cases/WB-K17/tables?revision=latest")
        self.assertEqual(tables.status_code, 200, tables.text)
        payload = tables.json()
        self.assertEqual(payload["status"], "candidate")
        self.assertTrue(payload["people"])
        self.assertTrue(payload["events"])
        source = payload["events"][0]["sources"][0]
        page = self.client.get(source["preview_url"].replace("/preview", ""))
        self.assertEqual(page.status_code, 200, page.text)
        self.assertIn("合成测试材料", page.json()["text"])

        overview = self.client.get("/api/cases/WB-K17/overview").json()
        self.assertEqual(overview["job"]["state"], "completed")
        self.assertEqual(overview["result"]["status"], "candidate")

        reviewed = self.client.post(
            "/api/revisions/%s/review" % payload["revision_id"],
            json={"reviewer": "集成复核人", "confirmation": True},
        )
        self.assertEqual(reviewed.status_code, 200, reviewed.text)
        self.assertTrue(reviewed.json()["sealed"])

        exported = self.client.get("/api/cases/WB-K17/export?revision=latest")
        self.assertEqual(exported.status_code, 200, exported.text)
        self.assertIn("## 人物关系表", exported.text)
        self.assertIn("## 案情大事记", exported.text)
        sealed_tables = self.client.get("/api/cases/WB-K17/tables?revision=latest").json()
        self.assertIn("集成复核人", sealed_tables["reviewer"])
        self.assertNotIn("批次候选，等待人工复核", sealed_tables["notes"])
        self.assertIn("本批次已复核定稿", sealed_tables["notes"])


    def test_sync_requires_needed_and_preserves_cancelled_job(self):
        service = get_processing_service()

        def counts():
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
                        "revisions",
                    )
                }

        empty = {"snapshots": 0, "jobs": 0, "units": 0, "model_tasks": 0, "revisions": 0}
        blocked = self.client.post("/api/cases/WB-K17/sync")
        self.assertEqual(blocked.status_code, 409, blocked.text)
        self.assertEqual(blocked.json()["detail"]["code"], "needed_disabled")
        self.assertEqual(counts(), empty)
        overview = self.client.get("/api/cases/WB-K17/overview").json()
        self.assertIsNone(overview["job"])
        self.assertIsNone(overview["result"])

        marked = self.client.put(
            "/api/cases/WB-K17/needed",
            json={"needed": True, "expected_version": 1, "actor": "D01测试员"},
        )
        self.assertEqual(marked.status_code, 200, marked.text)
        job = marked.json()["job"]
        self.assertIsNotNone(job)
        synced = self.client.post("/api/cases/WB-K17/sync")
        self.assertEqual(synced.status_code, 200, synced.text)
        self.assertEqual(synced.json()["job"]["job_id"], job["job_id"])

        cancelled = self.client.put(
            "/api/cases/WB-K17/needed",
            json={"needed": False, "expected_version": 2, "actor": "D01测试员"},
        )
        self.assertEqual(cancelled.status_code, 200, cancelled.text)
        self.assertEqual(cancelled.json()["job"]["state"], "paused")
        self.assertEqual(
            cancelled.json()["job"]["pause_reason"], "needed_cancelled"
        )
        before = counts()
        blocked_after_cancel = self.client.post("/api/cases/WB-K17/sync")
        self.assertEqual(blocked_after_cancel.status_code, 409)
        self.assertEqual(
            blocked_after_cancel.json()["detail"]["code"], "needed_disabled"
        )
        self.assertEqual(counts(), before)
        preserved = self.client.get("/api/jobs/" + job["job_id"]).json()["job"]
        self.assertEqual(preserved["state"], "paused")
        self.assertEqual(preserved["pause_reason"], "needed_cancelled")

    def test_cancel_needed_preserves_source_tables_and_export(self):
        needed = self.client.put(
            "/api/cases/WB-K17/needed",
            json={"needed": True, "expected_version": 1, "actor": "保留性测试员"},
        ).json()
        service = get_processing_service()
        service.drain()
        before_tables = self.client.get("/api/cases/WB-K17/tables?revision=latest").json()
        unsealed_export = self.client.get("/api/cases/WB-K17/export?revision=latest")
        self.assertEqual(unsealed_export.status_code, 409, unsealed_export.text)
        self.assertEqual(unsealed_export.json()["detail"]["code"], "revision_not_sealed")
        reviewed = self.client.post(
            "/api/revisions/%s/review" % before_tables["revision_id"],
            json={"reviewer": "保留性复核员", "confirmation": True},
        )
        self.assertEqual(reviewed.status_code, 200, reviewed.text)
        before_export = self.client.get("/api/cases/WB-K17/export?revision=latest").text
        source = before_tables["events"][0]["sources"][0]
        page_path = source["preview_url"].replace("/preview", "")
        before_page = self.client.get(page_path).json()

        cancelled = self.client.put(
            "/api/cases/WB-K17/needed",
            json={"needed": False, "expected_version": 2, "actor": "保留性测试员"},
        )
        self.assertEqual(cancelled.status_code, 200, cancelled.text)
        self.assertFalse(cancelled.json()["needed"]["needed"])
        self.assertIn(cancelled.json()["job"]["state"], ("paused", "completed"))
        if cancelled.json()["job"]["state"] == "paused":
            self.assertEqual(cancelled.json()["job"]["pause_reason"], "needed_cancelled")

        after_tables = self.client.get("/api/cases/WB-K17/tables?revision=latest").json()
        after_export = self.client.get("/api/cases/WB-K17/export?revision=latest").text
        after_page = self.client.get(page_path).json()
        self.assertEqual(after_tables["revision_id"], before_tables["revision_id"])
        self.assertEqual(after_tables["events"], before_tables["events"])
        self.assertEqual(after_tables["people"], before_tables["people"])
        self.assertEqual(after_export, before_export)
        self.assertEqual(after_page, before_page)


if __name__ == "__main__":
    unittest.main()
