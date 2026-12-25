"""Local synthetic adapter used only when the adapter branch is absent.

The production integration replaces this with ``app.workbench.get_provider``
and ``app.case_state.get_case_state``.  Data here is entirely synthetic and is
never read from the validation directory.
"""
import hashlib
import threading
from urllib.parse import quote


def _digest(text):
    return "sha256:" + hashlib.sha256(text.encode("utf-8")).hexdigest()


_FIXTURE_MATERIALS = {
    "WB-K17": [
        {
            "material_id": "WB-K17-M001",
            "case_id": "WB-K17",
            "name": "订单与送货记录.txt",
            "file_version": "v1",
            "page_count": 2,
            "scan_status": "completed",
            "ocr_status": "available",
            "ocr_version": "fixture-v1",
            "pages": [
                "合成测试材料：订单与送货记录（第1页）\n"
                "2025年3月2日，青禾设备向明川商贸出具订单，约定交付设备一批。\n"
                "2025年3月5日，明川商贸确认订单内容。",
                "合成测试材料：订单与送货记录（第2页）\n"
                "2025年3月8日，青禾设备完成首批交付，明川商贸签收。",
            ],
        },
        {
            "material_id": "WB-K17-M002",
            "case_id": "WB-K17",
            "name": "对账与沟通记录.txt",
            "file_version": "v1",
            "page_count": 2,
            "scan_status": "completed",
            "ocr_status": "available",
            "ocr_version": "fixture-v1",
            "pages": [
                "合成测试材料：对账与沟通记录（第1页）\n"
                "2025年3月9日，双方核对交付数量并记录差异。",
                "合成测试材料：对账与沟通记录（第2页）\n"
                "2025年3月10日，明川商贸提出补交请求，青禾设备答复安排核对。",
            ],
        },
    ],
}

_FIXTURE_CASES = {
    "WB-K17": {
        "case_id": "WB-K17",
        "case_number": "（2025）合测001号",
        "name": "青禾设备与明川商贸交付记录",
        "parties": ["青禾设备", "明川商贸"],
        "can_edit": True,
        "scan_status": "completed",
        "scanned_files": 2,
        "scanned_pages": 4,
        "ocr_pages": 4,
    },
    "WB-K18": {
        "case_id": "WB-K18",
        "case_number": "（2025）合测002号",
        "name": "等待扫描的合成案件",
        "parties": ["合成甲", "合成乙"],
        "can_edit": True,
        "scan_status": "scanning",
        "scanned_files": 0,
        "scanned_pages": 0,
        "ocr_pages": 0,
    },
}


class LocalFakeProvider(object):
    def __init__(self):
        self._lock = threading.RLock()
        self._cases = {}
        for case_id, case in _FIXTURE_CASES.items():
            self._cases[case_id] = dict(case, parties=list(case["parties"]))
        self._materials = {}
        for case_id, materials in _FIXTURE_MATERIALS.items():
            for material in materials:
                self._materials[material["material_id"]] = self._material_copy(material)

    @staticmethod
    def _material_copy(material):
        result = {
            key: value
            for key, value in material.items()
            if key != "pages"
        }
        result["pages"] = list(material["pages"])
        result["content_digest"] = _digest("\n".join(material["pages"]))
        return result

    def _public_material(self, material):
        return {
            "material_id": material["material_id"],
            "case_id": material["case_id"],
            "name": material["name"],
            "file_version": material["file_version"],
            "content_digest": material["content_digest"],
            "page_count": material["page_count"],
            "scan_status": material["scan_status"],
            "ocr_status": material["ocr_status"],
            "ocr_version": material["ocr_version"],
        }

    def search_cases(self, query, page=1, page_size=20):
        query = (query or "").strip().lower()
        matched = []
        for case_id in sorted(self._cases):
            case = self._cases[case_id]
            haystack = " ".join(
                [case["case_id"], case.get("case_number", ""), case.get("name", "")]
                + list(case.get("parties", []))
            ).lower()
            if not query or query in haystack:
                matched.append(dict(case, parties=list(case["parties"])))
        start = max(0, (int(page) - 1) * int(page_size))
        end = start + int(page_size)
        return {
            "items": matched[start:end],
            "page": page,
            "page_size": page_size,
            "total": len(matched),
        }

    def get_case(self, case_id):
        with self._lock:
            if case_id not in self._cases:
                raise KeyError("未知案件 %s" % case_id)
            return dict(
                self._cases[case_id],
                parties=list(self._cases[case_id]["parties"]),
            )

    def list_materials(self, case_id):
        with self._lock:
            if case_id not in self._cases:
                raise KeyError("未知案件 %s" % case_id)
            items = [
                self._public_material(material)
                for material in self._materials.values()
                if material["case_id"] == case_id
            ]
        items.sort(key=lambda item: item["material_id"])
        return items

    def _get_material(self, material_id):
        if material_id not in self._materials:
            raise KeyError("未知材料 %s" % material_id)
        return self._materials[material_id]

    def read_material_text(self, material_id, page_no=None):
        with self._lock:
            material = self._get_material(material_id)
            pages = material["pages"]
            if page_no is None:
                return "\n".join(pages)
            index = int(page_no) - 1
            if index < 0 or index >= len(pages):
                raise KeyError("页码不存在")
            return pages[index]

    def get_page(self, material_id, page_no):
        with self._lock:
            material = self._get_material(material_id)
            index = int(page_no) - 1
            pages = material["pages"]
            if index < 0 or index >= len(pages):
                raise KeyError("页码不存在")
            text = pages[index]
            svg = (
                '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800">'
                '<rect width="100%" height="100%" fill="#ffffff"/>'
                '<text x="40" y="60" font-size="24" fill="#17243a">合成测试页</text>'
                '<text x="40" y="110" font-size="16" fill="#333333">{name} 第{page}页</text>'
                "</svg>"
            ).format(name=material["name"], page=page_no)
            preview_url = "data:image/svg+xml;charset=utf-8," + quote(svg)
            return {
                "material_id": material["material_id"],
                "name": material["name"],
                "page_no": int(page_no),
                "text": text,
                "preview_url": preview_url,
                "source_version": material["file_version"],
            }


class LocalFakeCaseState(object):
    def __init__(self):
        self._lock = threading.RLock()
        self._bindings = {}
        self._needed = {}

    def get_or_create_binding(self, case_id, display_name):
        with self._lock:
            if case_id not in self._bindings:
                self._bindings[case_id] = {
                    "case_id": case_id,
                    "binding_id": "binding-" + case_id,
                    "display_name": display_name,
                    "binding_status": "active",
                    "created": True,
                }
            return dict(self._bindings[case_id])

    def get_needed(self, case_id):
        with self._lock:
            record = self._needed.get(case_id)
            if record is None:
                record = {
                    "needed": False,
                    "state_version": 0,
                    "effective_state": "disabled",
                    "marked_by": None,
                    "marked_at": None,
                }
            return dict(record)

    def set_needed(self, case_id, needed, expected_version, actor):
        with self._lock:
            current = self.get_needed(case_id)
            if current["state_version"] != expected_version:
                raise ValueError("需办状态版本冲突")
            new_version = expected_version + 1
            record = {
                "needed": bool(needed),
                "state_version": new_version,
                "effective_state": "monitoring" if needed else "disabled",
                "marked_by": actor,
                "marked_at": "fixture",
            }
            self._needed[case_id] = record
            return dict(record)


_local_lock = threading.RLock()
_local_provider = None
_local_case_state = None


def get_local_provider():
    global _local_provider
    with _local_lock:
        if _local_provider is None:
            _local_provider = LocalFakeProvider()
        return _local_provider


def get_local_case_state():
    global _local_case_state
    with _local_lock:
        if _local_case_state is None:
            _local_case_state = LocalFakeCaseState()
        return _local_case_state


def reset_local_adapter():
    global _local_provider, _local_case_state
    with _local_lock:
        _local_provider = None
        _local_case_state = None
