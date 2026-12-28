import copy
import hashlib
import json
import sys
import tempfile
import unittest
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.processing import service as service_module
from app.processing.local_adapter import LocalFakeCaseState
from app.processing.service import ProcessingService


def _digest(text):
    return "sha256:" + hashlib.sha256(text.encode("utf-8")).hexdigest()


class MemoryProvider(object):
    """Minimal provider fixture for identity/action preservation tests."""

    def __init__(self, case_id="WB-K17"):
        self.case_id = case_id
        self.case = {
            "case_id": case_id,
            "case_number": "（2025）身份测试001号",
            "name": "同名人物身份与行动保留测试",
            "parties": ["王总", "青禾设备"],
            "can_edit": True,
            "scan_status": "completed",
            "scanned_files": 0,
            "scanned_pages": 0,
            "ocr_pages": 0,
        }
        self.materials = {}

    def add_material(self, material_id, text, name=None):
        pages = [text]
        material = {
            "material_id": material_id,
            "case_id": self.case_id,
            "name": name or (material_id + ".txt"),
            "file_version": "v1",
            "content_digest": _digest(text),
            "page_count": 1,
            "scan_status": "completed",
            "ocr_status": "available",
            "ocr_version": "identity-test-v1",
            "_pages": pages,
        }
        self.materials[material_id] = material
        completed = [
            item for item in self.materials.values()
            if item["scan_status"] == "completed"
        ]
        self.case["scanned_files"] = len(completed)
        self.case["scanned_pages"] = sum(item["page_count"] for item in completed)
        self.case["ocr_pages"] = self.case["scanned_pages"]
        return material

    def get_case(self, case_id):
        if case_id != self.case_id:
            raise KeyError(case_id)
        return dict(self.case, parties=list(self.case["parties"]))

    def list_materials(self, case_id):
        if case_id != self.case_id:
            raise KeyError(case_id)
        items = []
        for material in self.materials.values():
            items.append(
                {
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
            )
        items.sort(key=lambda item: item["material_id"])
        return items

    def get_page(self, material_id, page_no):
        material = self.materials[material_id]
        index = int(page_no) - 1
        text = material["_pages"][index]
        svg = (
            '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800">'
            '<text x="20" y="30">身份测试页</text></svg>'
        )
        return {
            "material_id": material_id,
            "name": material["name"],
            "page_no": int(page_no),
            "text": text,
            "preview_url": "data:image/svg+xml;charset=utf-8," + quote(svg),
            "source_version": material["file_version"],
        }

    def read_material_text(self, material_id, page_no=None):
        material = self.materials[material_id]
        if page_no is None:
            return "\n".join(material["_pages"])
        return material["_pages"][int(page_no) - 1]


class FragmentGateway(object):
    profile_version = "identity-test-v1"

    def __init__(self, handler):
        self.handler = handler
        self.calls = []

    def generate(self, request):
        self.calls.append(copy.deepcopy(request))
        return copy.deepcopy(self.handler(request))


class IdentityPreservationTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.data_dir = Path(self.tmp.name)
        self.db_path = self.data_dir / "processing.sqlite3"
        self.services = []

    def tearDown(self):
        for service in reversed(self.services):
            try:
                service.shutdown()
            except Exception:
                pass

    def make_service(self, provider, handler):
        service = ProcessingService(
            db_path=self.db_path,
            provider=provider,
            case_state=LocalFakeCaseState(),
            gateway=FragmentGateway(handler),
            start_worker=False,
        )
        self.services.append(service)
        return service

    def run_case(self, provider, handler):
        service = self.make_service(provider, handler)
        job = service.start_for_case("WB-K17")
        service.drain()
        finished = service.get_job(job["job_id"])
        self.assertEqual(finished["job"]["state"], "completed")
        tables = service.get_tables("WB-K17")
        self.assertEqual(tables["status"], "candidate")
        return service, job, finished, tables

    def revision_dir(self, job_id, revision_id):
        return self.data_dir / "artifacts" / job_id / revision_id

    def test_merge_helper_removed_and_duplicate_detection_is_read_only(self):
        self.assertFalse(hasattr(service_module, "_merge_duplicate_people"))
        draft = {
            "people": {
                "P1": {"name": "王总", "role": "经办人", "refs": ["S1"]},
                "P2": {"name": "王总", "role": "经办人", "refs": ["S1"]},
            },
            "events": [
                {
                    "actions": {"P1": "签约", "P2": "收款"},
                    "refs": ["S1"],
                }
            ],
        }
        before = copy.deepcopy(draft)
        notes = service_module._duplicate_person_notes(draft)
        self.assertEqual(draft, before)
        self.assertTrue(any("同名待确认" in note and "同名同身份人物 2 处" in note for note in notes))
        self.assertTrue(any("王总/经办人" in note for note in notes))
        self.assertTrue(any("人工确认" in note for note in notes))

    def test_same_fragment_two_actions_build_check_and_export_complete(self):
        provider = MemoryProvider()
        text = "2025年3月1日，王总签订合同并约定收款。"
        provider.add_material("WB-K17-M001", text, name="订单.txt")

        def handler(request):
            return {
                "sources": {
                    "S1": {"locator": "订单.txt 第1页", "quote": text}
                },
                "people": {
                    "P1": {
                        "name": "王总",
                        "role": "经办人",
                        "refs": ["S1"],
                        "id_number": "ID-A",
                    },
                    "P2": {
                        "name": "王总",
                        "role": "经办人",
                        "refs": ["S1"],
                        "id_number": "ID-B",
                    },
                },
                "events": [
                    {
                        "time": "2025年3月1日",
                        "title": "签约与收款",
                        "detail": "同一事件中王总分别签约和收款。",
                        "refs": ["S1"],
                        "actions": {"P1": "签约", "P2": "收款"},
                    }
                ],
            }

        service, job, finished, tables = self.run_case(provider, handler)
        self.assertEqual(len(tables["people"]), 2)
        self.assertEqual(
            [person["name"] for person in tables["people"]], ["王总", "王总"]
        )
        self.assertEqual(
            [person["role"] for person in tables["people"]], ["经办人", "经办人"]
        )
        signed = [
            person
            for person in tables["people"]
            if any("签约" in action for action in person["actions"])
        ]
        collected = [
            person
            for person in tables["people"]
            if any("收款" in action for action in person["actions"])
        ]
        self.assertEqual(len(signed), 1)
        self.assertEqual(len(collected), 1)
        self.assertNotEqual(signed[0], collected[0])
        self.assertEqual(len(signed[0]["actions"]), 1)
        self.assertEqual(len(collected[0]["actions"]), 1)
        self.assertNotIn("收款", " ".join(signed[0]["actions"]))
        self.assertNotIn("签约", " ".join(collected[0]["actions"]))
        self.assertTrue(
            any(
                "同名待确认" in note
                and "同名同身份人物 2 处" in note
                and "王总/经办人" in note
                and "人工确认" in note
                for note in tables["notes"]
            )
        )

        revision_dir = self.revision_dir(job["job_id"], tables["revision_id"])
        check_result = json.loads(
            (revision_dir / "check_result.json").read_text(encoding="utf-8")
        )
        self.assertTrue(check_result["passed"])
        self.assertEqual(check_result["build"]["returncode"], 0)
        self.assertEqual(check_result["check"]["returncode"], 0)
        self.assertIn(
            "结构通过，人物 2 行，事件 1 行", check_result["check"]["stdout"]
        )
        draft = json.loads(
            (revision_dir / "model_input.json").read_text(encoding="utf-8")
        )
        self.assertEqual(len(draft["people"]), 2)
        self.assertEqual(
            {person["id_number"] for person in draft["people"].values()},
            {"ID-A", "ID-B"},
        )

        reviewed = service.review_revision(tables["revision_id"], "复核人", True)
        self.assertTrue(reviewed["sealed"])
        exported = service.get_export("WB-K17")
        markdown = exported["markdown"]
        self.assertEqual(
            markdown, (revision_dir / "tables.md").read_text(encoding="utf-8")
        )
        person_rows = [
            line
            for line in markdown.splitlines()
            if line.startswith("| 王总 | 经办人 |")
        ]
        self.assertEqual(len(person_rows), 2)
        self.assertTrue(any("签约" in row for row in person_rows))
        self.assertTrue(any("收款" in row for row in person_rows))
        self.assertIn("订单.txt 第1页", markdown)

    def test_cross_material_same_name_keeps_independent_sources(self):
        provider = MemoryProvider()
        quote_one = "2025年3月1日，王总签订合同。"
        quote_two = "2025年3月2日，王总收取款项。"
        provider.add_material("WB-K17-M001", quote_one, name="合同.txt")
        provider.add_material("WB-K17-M002", quote_two, name="收款记录.txt")

        fragments = {
            "WB-K17-M001": {"quote": quote_one, "action": "签约"},
            "WB-K17-M002": {"quote": quote_two, "action": "收款"},
        }

        def handler(request):
            material_id = request["materials"][0]["material_id"]
            item = fragments[material_id]
            material_name = request["materials"][0]["name"]
            return {
                "sources": {
                    "S1": {
                        "locator": "%s 第1页" % material_name,
                        "quote": item["quote"],
                    }
                },
                "people": {
                    "P1": {"name": "王总", "role": "经办人", "refs": ["S1"]}
                },
                "events": [
                    {
                        "time": item["quote"].split("，")[0],
                        "title": "材料记录",
                        "detail": item["quote"],
                        "refs": ["S1"],
                        "actions": {"P1": item["action"]},
                    }
                ],
            }

        service, job, finished, tables = self.run_case(provider, handler)
        self.assertEqual(len(tables["people"]), 2)
        prefix_by_material = {
            unit["material_id"]: "U%s_" % unit["seq"]
            for unit in finished["units"]
            if unit["kind"] == "model"
        }
        seen_actions = set()
        for person in tables["people"]:
            self.assertEqual(person["name"], "王总")
            self.assertEqual(person["role"], "经办人")
            self.assertEqual(len(person["sources"]), 1)
            material_id = person["sources"][0]["material_id"]
            action_text = " ".join(person["actions"])
            self.assertEqual(
                person["sources"][0]["quote"], fragments[material_id]["quote"]
            )
            self.assertIn(prefix_by_material[material_id] + "S1", action_text)
            expected_action = fragments[material_id]["action"]
            self.assertIn(expected_action, action_text)
            other_action = "收款" if expected_action == "签约" else "签约"
            self.assertNotIn(other_action, action_text)
            seen_actions.add(expected_action)
        self.assertEqual(seen_actions, {"签约", "收款"})
        self.assertTrue(
            any(
                "同名待确认" in note
                and "同名同身份人物 2 处" in note
                and "人工确认" in note
                for note in tables["notes"]
            )
        )

        revision_dir = self.revision_dir(job["job_id"], tables["revision_id"])
        check_result = json.loads(
            (revision_dir / "check_result.json").read_text(encoding="utf-8")
        )
        self.assertTrue(check_result["passed"])
        self.assertEqual(check_result["build"]["returncode"], 0)
        self.assertEqual(check_result["check"]["returncode"], 0)
        self.assertIn(
            "结构通过，人物 2 行，事件 2 行", check_result["check"]["stdout"]
        )

        reviewed = service.review_revision(tables["revision_id"], "复核人", True)
        self.assertTrue(reviewed["sealed"])
        markdown = service.get_export("WB-K17")["markdown"]
        person_rows = [
            line
            for line in markdown.splitlines()
            if line.startswith("| 王总 | 经办人 |")
        ]
        self.assertEqual(len(person_rows), 2)
        self.assertTrue(
            any("签约" in row and "合同.txt" in row for row in person_rows)
        )
        self.assertTrue(
            any("收款" in row and "收款记录.txt" in row for row in person_rows)
        )
        self.assertIn("合同.txt", markdown)
        self.assertIn("收款记录.txt", markdown)

    def test_same_name_distinct_fields_and_roles_are_not_dropped(self):
        provider = MemoryProvider()
        text = "2025年3月3日，王总签约，王总经办收款，王总审批。"
        provider.add_material("WB-K17-M001", text, name="审批记录.txt")

        def handler(request):
            return {
                "sources": {
                    "S1": {"locator": "审批记录.txt 第1页", "quote": text}
                },
                "people": {
                    "P1": {
                        "name": "王总",
                        "role": "经办人",
                        "refs": ["S1"],
                        "id_number": "ID-A",
                        "contact": "渠道甲",
                    },
                    "P2": {
                        "name": "王总",
                        "role": "经办人",
                        "refs": ["S1"],
                        "id_number": "ID-B",
                        "contact": "渠道乙",
                    },
                    "P3": {
                        "name": "王总",
                        "role": "审批人",
                        "refs": ["S1"],
                        "id_number": "ID-C",
                        "contact": "审批岗",
                    },
                },
                "events": [
                    {
                        "time": "2025年3月3日",
                        "title": "三名王总分别行动",
                        "detail": "同名人物分别签约、收款和审批。",
                        "refs": ["S1"],
                        "actions": {"P1": "签约", "P2": "收款", "P3": "审批"},
                    }
                ],
            }

        service, job, finished, tables = self.run_case(provider, handler)
        self.assertEqual(len(tables["people"]), 3)
        action_texts = [" ".join(person["actions"]) for person in tables["people"]]
        for expected in ("签约", "收款", "审批"):
            self.assertTrue(any(expected in text for text in action_texts))
        self.assertTrue(
            any(
                "同名待确认" in note
                and "同名人物 3 处" in note
                and "王总" in note
                and "人工确认" in note
                for note in tables["notes"]
            )
        )

        revision_dir = self.revision_dir(job["job_id"], tables["revision_id"])
        check_result = json.loads(
            (revision_dir / "check_result.json").read_text(encoding="utf-8")
        )
        self.assertTrue(check_result["passed"])
        self.assertEqual(check_result["build"]["returncode"], 0)
        self.assertEqual(check_result["check"]["returncode"], 0)
        draft = json.loads(
            (revision_dir / "model_input.json").read_text(encoding="utf-8")
        )
        self.assertEqual(len(draft["people"]), 3)
        self.assertEqual(
            {
                (person["id_number"], person["contact"], person["role"])
                for person in draft["people"].values()
            },
            {
                ("ID-A", "渠道甲", "经办人"),
                ("ID-B", "渠道乙", "经办人"),
                ("ID-C", "审批岗", "审批人"),
            },
        )


if __name__ == "__main__":
    unittest.main()
