"""工作台只读适配接口。"""
from __future__ import annotations

from typing import Dict, List, Optional


class WorkbenchNotFound(LookupError):
    """工作台案件、材料或页面不存在。"""


class WorkbenchProvider:
    """工作台只读适配器接口。

    生产实现可替换为真实工作台 HTTP 适配器；MVP 使用合成工作台。
    所有返回结构均为契约中的公共字段，调用方不得修改内部缓存对象。
    """

    def search_cases(self, query: str, page: int, page_size: int) -> Dict:
        raise NotImplementedError

    def get_case(self, case_id: str) -> Dict:
        raise NotImplementedError

    def list_materials(self, case_id: str) -> List[Dict]:
        raise NotImplementedError

    def read_material_text(self, material_id: str, page_no: Optional[int] = None) -> str:
        raise NotImplementedError

    def get_page(self, material_id: str, page_no: int) -> Dict:
        raise NotImplementedError
