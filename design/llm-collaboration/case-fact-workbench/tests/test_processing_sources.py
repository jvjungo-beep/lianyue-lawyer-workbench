"""本地合成材料通过处理服务、SQLite 与两表脚本的回归。"""
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.processing.gateway import FixtureModelGateway
from app.processing.local_adapter import LocalFakeCaseState, LocalFakeProvider
from app.processing.service import ProcessingService

CASE = "synthetic-case"


class SyntheticProvider(LocalFakeProvider):
    def __init__(self):
        super().__init__()
        self.case = {"name": "合成案", "parties": ["示例甲", "示例乙"], "can_edit": True}
        self._cases[CASE] = self.case
        self.add("A", ["2026年6月1日 签收", "2026年6月2日 寄出"])

    def add(self, key, pages, version="v1"):
        self._materials[key] = self._material_copy({
            "material_id": key, "case_id": CASE, "name": key + ".txt",
            "pages": pages, "page_count": len(pages), "file_version": version,
            "scan_status": "completed", "ocr_status": "native", "ocr_version": "1",
        })


class RecordingGateway(FixtureModelGateway):
    def __init__(self):
        self.calls = []

    def generate(self, request):
        self.calls.append(request)
        return super().generate(request)


class ProcessingSources(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.provider = SyntheticProvider()
        self.gateway = RecordingGateway()
        state = LocalFakeCaseState()
        state.set_needed(CASE, True, 0, "fixture")
        self.service = ProcessingService(
            db_path=self.root / "processing.sqlite3", provider=self.provider,
            gateway=self.gateway, case_state=state, start_worker=False,
        )
        self.addCleanup(self.service.shutdown)

    def run_job(self, job):
        self.service.drain()
        return self.service.get_job(job["job_id"])

    def test_version_drift_fails_before_model_then_syncs_new_snapshot(self):
        original = self.service.start_for_case(CASE)
        self.provider.add("A", ["2026年7月9日 新记录", "2026年7月10日 补充"], "v2")
        failed = self.run_job(original)
        self.assertEqual(failed["job"]["state"], "partial_failed")
        self.assertEqual(failed["units"][0]["error_code"], "MATERIAL_READ_ERROR")
        self.assertIn("重新同步", failed["units"][0]["error_message"])
        self.assertEqual(self.gateway.calls, [])
        updated = self.run_job(self.service.sync_case(CASE)["job"])
        self.assertEqual(updated["job"]["state"], "completed")
        self.assertNotEqual(updated["job"]["snapshot_id"], original["snapshot_id"])
        self.assertEqual(self.gateway.calls[0]["materials"][0]["file_version"], "v2")

    def test_later_page_must_belong_to_the_material_and_requested_page(self):
        original = self.provider.get_page

        def wrong(key, number):
            page = original(key, number)
            if number == 2:
                page.update(self.changed)
            return page

        with patch.object(self.provider, "get_page", wrong):
            for changed in ({"material_id": "B"}, {"page_no": 1}, {"page_no": 0}):
                with self.subTest(changed=changed):
                    self.changed = changed
                    self.provider.add("A", ["第一页", "第二页"], str(changed))
                    result = self.run_job(self.service.sync_case(CASE)["job"])
                    self.assertEqual(result["units"][0]["error_code"], "MATERIAL_READ_ERROR")
                    self.assertEqual(self.gateway.calls, [])

    def test_old_page_without_optional_source_details(self):
        with patch.object(self.provider, "get_page", side_effect=lambda key, n: {"text": "第%d页正文" % n}):
            result = self.run_job(self.service.start_for_case(CASE))
        self.assertEqual(result["job"]["state"], "completed")
        pages = self.gateway.calls[0]["materials"][0]["pages"]
        self.assertEqual([page["page_no"] for page in pages], [1, 2])
        self.assertEqual(pages[1]["source_version"], "v1")
