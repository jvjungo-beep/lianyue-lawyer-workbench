"""HTTP 请求与响应数据结构。"""
from __future__ import annotations

from typing import Any, Dict, List, Optional

try:  # Pydantic v2（FastAPI 0.115 默认）
    from pydantic import BaseModel, ConfigDict
except ImportError:  # pragma: no cover - 兼容旧版 Pydantic
    from pydantic import BaseModel  # type: ignore

    ConfigDict = None  # type: ignore


class NeededUpdate(BaseModel):
    """设置案件需办状态的请求体。"""

    needed: bool
    expected_version: int
    actor: Optional[str] = None

    if ConfigDict is not None:
        model_config = ConfigDict(extra="ignore")


class BindingRecord(BaseModel):
    workbench_case_id: str
    reader_case_id: str
    display_name: str
    binding_status: str
    bound_by: str
    bound_at: str
    integrity_status: str


class NeededRecord(BaseModel):
    case_id: str
    workbench_case_id: str
    needed: bool
    state_version: int
    effective_state: str
    pause_reason: Optional[str] = None
    marked_by: Optional[str] = None
    marked_at: Optional[str] = None
    last_trigger_at: Optional[str] = None
    updated_at: Optional[str] = None


class CaseRecord(BaseModel):
    case_id: str
    case_number: str
    name: str
    parties: List[str]
    can_edit: bool
    scan_status: str
    scanned_files: int
    scanned_pages: int
    ocr_pages: int


class MaterialRecord(BaseModel):
    material_id: str
    case_id: str
    name: str
    file_version: str
    content_digest: str
    page_count: int
    scan_status: str
    ocr_status: str
    ocr_version: str


class PageRecord(BaseModel):
    material_id: str
    name: str
    page_no: int
    text: str
    preview_url: str
    source_version: str


class ApiErrorDetail(BaseModel):
    code: str
    message: str
    current: Optional[Dict[str, Any]] = None
