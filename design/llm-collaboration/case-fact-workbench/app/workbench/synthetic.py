"""基于本地合成 fixture 的工作台 provider。"""
from __future__ import annotations

import hashlib
import json
from copy import deepcopy
from pathlib import Path
from typing import Dict, List, Optional
from urllib.parse import quote

from app.settings import get_settings
from app.workbench.provider import WorkbenchNotFound, WorkbenchProvider


class SyntheticWorkbenchProvider(WorkbenchProvider):
    """从 `fixtures/workbench.json` 读取合成案件与已扫描案卷。

    只读取合成测试文本，不访问 validation 目录、真实文件系统案卷或网络。
    """

    def __init__(self, fixtures_dir: Optional[Path] = None) -> None:
        self.fixtures_dir = Path(fixtures_dir) if fixtures_dir is not None else get_settings().fixtures_dir
        self._cases: Dict[str, Dict] = {}
        self._case_order: List[str] = []
        self._materials: Dict[str, Dict] = {}
        self._material_order: Dict[str, List[str]] = {}
        self._pages: Dict[str, List[str]] = {}
        self._load()

    def _load(self) -> None:
        fixture_path = self.fixtures_dir / "workbench.json"
        data = json.loads(fixture_path.read_text(encoding="utf-8"))
        for case in data.get("cases", []):
            case_copy = deepcopy(case)
            case_id = str(case_copy["case_id"])
            self._cases[case_id] = case_copy
            self._case_order.append(case_id)
            self._material_order.setdefault(case_id, [])

        for raw_material in data.get("materials", []):
            material = deepcopy(raw_material)
            pages = [str(page) for page in material.pop("pages", [])]
            material_id = str(material["material_id"])
            case_id = str(material["case_id"])
            full_text = "\n\n".join(pages)
            digest = "sha256:" + hashlib.sha256(full_text.encode("utf-8")).hexdigest()
            material["content_digest"] = digest
            material["page_count"] = int(material.get("page_count", len(pages)))
            material["file_version"] = str(material.get("file_version", "v1"))
            material["scan_status"] = str(material.get("scan_status", "completed"))
            material["ocr_status"] = str(material.get("ocr_status", "available"))
            material["ocr_version"] = str(material.get("ocr_version", "fixture-v1"))
            self._materials[material_id] = material
            self._pages[material_id] = pages
            self._material_order.setdefault(case_id, []).append(material_id)

    def _require_case(self, case_id: str) -> Dict:
        try:
            return self._cases[case_id]
        except KeyError:
            raise WorkbenchNotFound("案件不存在: {}".format(case_id))

    def _require_material(self, material_id: str) -> Dict:
        try:
            return self._materials[material_id]
        except KeyError:
            raise WorkbenchNotFound("材料不存在: {}".format(material_id))

    def _page_text(self, material_id: str, page_no: int) -> str:
        self._require_material(material_id)
        pages = self._pages.get(material_id, [])
        try:
            number = int(page_no)
        except (TypeError, ValueError):
            raise WorkbenchNotFound("页码无效: {}".format(page_no))
        if isinstance(page_no, bool) or number < 1 or number > len(pages):
            raise WorkbenchNotFound("页面不存在: {} 第 {} 页".format(material_id, page_no))
        return pages[number - 1]

    def search_cases(self, query: str, page: int, page_size: int) -> Dict:
        try:
            page_no = max(1, int(page))
        except (TypeError, ValueError):
            page_no = 1
        try:
            size = int(page_size)
        except (TypeError, ValueError):
            size = 20
        size = max(1, min(size, 100))

        terms = [term.lower() for term in str(query or "").split() if term.strip()]
        matched: List[Dict] = []
        for case_id in self._case_order:
            case = self._cases[case_id]
            haystack = " ".join(
                [
                    str(case.get("case_id", "")),
                    str(case.get("case_number", "")),
                    str(case.get("name", "")),
                    " ".join(str(party) for party in case.get("parties", [])),
                ]
            ).lower()
            if all(term in haystack for term in terms):
                matched.append(deepcopy(case))

        total = len(matched)
        start = (page_no - 1) * size
        items = matched[start:start + size]
        return {
            "items": items,
            "page": page_no,
            "page_size": size,
            "total": total,
        }

    def get_case(self, case_id: str) -> Dict:
        return deepcopy(self._require_case(str(case_id)))

    def list_materials(self, case_id: str) -> List[Dict]:
        key = str(case_id)
        self._require_case(key)
        return [
            deepcopy(self._materials[material_id])
            for material_id in self._material_order.get(key, [])
        ]

    def read_material_text(self, material_id: str, page_no: Optional[int] = None) -> str:
        key = str(material_id)
        self._require_material(key)
        if page_no is None:
            return "\n\n".join(self._pages.get(key, []))
        return self._page_text(key, page_no)

    def get_page(self, material_id: str, page_no: int) -> Dict:
        key = str(material_id)
        material = self._require_material(key)
        text = self._page_text(key, page_no)
        number = int(page_no)
        encoded = quote(key, safe="")
        return {
            "material_id": key,
            "name": material["name"],
            "page_no": number,
            "text": text,
            "preview_url": "/api/materials/{}/pages/{}/preview".format(encoded, number),
            "source_version": material["file_version"],
        }
