"""案件搜索、只读案卷、需办状态与变更同步 API（A 侧）。"""
from __future__ import annotations

import hashlib
import html
import importlib
import json
import sqlite3
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import quote

from fastapi import APIRouter, HTTPException, Query, Request, Response

from app.case_state import CaseStateVersionConflict, get_case_state
from app.schemas import NeededUpdate
from app.settings import get_settings
from app.workbench import WorkbenchNotFound, get_provider

router = APIRouter(tags=["cases"])


def _require_case(case_id: str) -> Dict:
    try:
        return get_provider().get_case(case_id)
    except LookupError:
        raise HTTPException(status_code=404, detail="案件不存在: {}".format(case_id))


def _optional_processing_service() -> Optional[Any]:
    """延迟导入 processing 服务；processing 包暂不存在时返回 None。"""
    module_name = "app.processing.service"
    try:
        module = importlib.import_module(module_name)
    except ModuleNotFoundError as exc:
        if exc.name in (module_name, "app.processing"):
            return None
        raise
    getter = getattr(module, "get_processing_service", None)
    if not callable(getter):
        return None
    return getter()


def _extract_job_from_result(result: Any) -> Optional[Dict]:
    if isinstance(result, dict):
        if "job" in result:
            job = result.get("job")
            return job if isinstance(job, dict) else None
        if "job_id" in result:
            return result
    return None


def _invoke_processing(action: str, case_id: str) -> Optional[Dict]:
    service = _optional_processing_service()
    if service is None:
        return None
    method = getattr(service, action, None)
    if not callable(method):
        return None
    result = method(case_id)
    return _extract_job_from_result(result)


def _record_apply_error(state: Any, case_id: str, version: int, message: str) -> None:
    recorder = getattr(state, "record_apply_error", None)
    if not callable(recorder):
        return
    try:
        recorder(case_id, version, message)
    except Exception:
        pass


def _reconcile_processing(
    case_id: str,
    version: int,
    needed: bool,
    state: Any,
) -> Any:
    warning = "需办状态已保存，后台任务同步待重试"
    service = _optional_processing_service()
    if service is None:
        _record_apply_error(state, case_id, version, "processing service unavailable")
        return None, False, warning
    reconcile = getattr(service, "reconcile_case", None)
    if callable(reconcile):
        try:
            try:
                result = reconcile(case_id, expected_version=version)
            except TypeError:
                result = reconcile(case_id)
        except Exception as error:
            _record_apply_error(
                state,
                case_id,
                version,
                str(error) or error.__class__.__name__,
            )
            return None, False, warning
        if isinstance(result, dict):
            job = result.get("job")
            if not isinstance(job, dict):
                job = _extract_job_from_result(result)
            if bool(result.get("processing_synced", True)):
                return job, True, None
            return job, False, result.get("warning") or warning
        return None, True, None
    action = "start_for_case" if needed else "cancel_for_case"
    method = getattr(service, action, None)
    if not callable(method):
        _record_apply_error(
            state, case_id, version, "processing method unavailable: " + action
        )
        return None, False, warning
    try:
        result = method(case_id)
    except Exception as error:
        _record_apply_error(
            state,
            case_id,
            version,
            str(error) or error.__class__.__name__,
        )
        return None, False, warning
    job = _extract_job_from_result(result)
    marker = getattr(state, "mark_applied", None)
    if callable(marker):
        try:
            marked = bool(marker(case_id, version))
        except Exception as error:
            _record_apply_error(
                state,
                case_id,
                version,
                str(error) or error.__class__.__name__,
            )
            return job, False, warning
        if not marked:
            return job, False, warning
    return job, True, None


def _empty_case_summary() -> Dict[str, Optional[Dict]]:
    return {"job": None, "result": None}


def _processing_query_provider() -> Optional[Any]:
    """固定查询端口：只读查询层，不实例化可写 processing 服务单例。

    仅保留“app.processing 包整体不存在”时的无处理状态兼容；模块存在但
    缺少固定查询方法时显式报错，不静默退化为 None。
    """
    module_name = "app.processing.service"
    try:
        module = importlib.import_module(module_name)
    except ModuleNotFoundError as exc:
        if exc.name in (module_name, "app.processing"):
            return None
        raise
    getter = getattr(module, "get_processing_query", None)
    if callable(getter):
        return getter()
    raise RuntimeError(
        "processing query interface unavailable: %s.get_processing_query"
        % module_name
    )


def _require_query_method(query: Any, method_name: str):
    method = getattr(query, method_name, None)
    if not callable(method):
        raise RuntimeError(
            "processing query contract method missing: %s" % method_name
        )
    return method


def _normalize_case_summary(value: Any) -> Dict:
    if value is None:
        return _empty_case_summary()
    if not isinstance(value, dict):
        raise RuntimeError("processing query returned invalid case summary")
    job = value.get("job")
    result = value.get("result")
    if job is not None and not isinstance(job, dict):
        raise RuntimeError("processing query returned invalid job summary")
    if result is not None and not isinstance(result, dict):
        raise RuntimeError("processing query returned invalid result summary")
    return {"job": job, "result": result}


def _case_summary(case_id: str) -> Dict:
    query = _processing_query_provider()
    if query is None:
        return _empty_case_summary()
    method = _require_query_method(query, "get_case_summary")
    return _normalize_case_summary(method(case_id))


def _case_summaries(case_ids: List[str]) -> Dict[str, Dict]:
    ordered = []
    for case_id in case_ids:
        key = str(case_id)
        if key not in ordered:
            ordered.append(key)
    if not ordered:
        return {}
    query = _processing_query_provider()
    if query is None:
        return {case_id: _empty_case_summary() for case_id in ordered}
    method = _require_query_method(query, "get_case_summaries")
    raw = method(ordered)
    if not isinstance(raw, dict):
        raise RuntimeError("processing query returned invalid case summaries")
    return {
        case_id: _normalize_case_summary(raw.get(case_id))
        for case_id in ordered
    }


def _default_needed(case_id: str) -> Dict:
    return {
        "case_id": case_id,
        "workbench_case_id": case_id,
        "needed": False,
        "state_version": 1,
        "effective_state": "disabled",
        "pause_reason": None,
        "marked_by": None,
        "marked_at": None,
        "last_trigger_at": None,
        "updated_at": None,
        "applied_version": 0,
        "apply_error": None,
        "apply_pending": False,
    }


def _read_needed(case_id: str) -> Dict:
    """只读查询适配层需办状态；不建库、不建表、不改写已有库。"""
    key = str(case_id)
    path = Path(get_settings().database_path).expanduser()
    if not path.is_file():
        return _default_needed(key)
    uri = "file:%s?mode=ro" % quote(str(path.resolve()), safe="/:")
    connection = None
    try:
        connection = sqlite3.connect(
            uri,
            uri=True,
            timeout=30.0,
            isolation_level=None,
            check_same_thread=False,
        )
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA query_only = ON")
        connection.execute("PRAGMA busy_timeout = 30000")
        row = connection.execute(
            "SELECT * FROM needed_subscriptions WHERE workbench_case_id = ?",
            (key,),
        ).fetchone()
    except sqlite3.Error:
        return _default_needed(key)
    finally:
        if connection is not None:
            connection.close()
    if row is None:
        return _default_needed(key)
    keys = set(row.keys())
    state_version = int(row["state_version"])
    applied_version = (
        int(row["applied_version"]) if "applied_version" in keys else 0
    )
    apply_error = row["apply_error"] if "apply_error" in keys else None
    return {
        "case_id": key,
        "workbench_case_id": key,
        "needed": bool(row["needed"]),
        "state_version": state_version,
        "effective_state": row["effective_state"],
        "pause_reason": row["pause_reason"],
        "marked_by": row["marked_by"],
        "marked_at": row["marked_at"],
        "last_trigger_at": row["last_trigger_at"],
        "updated_at": row["updated_at"],
        "applied_version": applied_version,
        "apply_error": apply_error,
        "apply_pending": applied_version < state_version or bool(apply_error),
    }


def _derive_processing_status(needed: Dict, job: Optional[Dict]) -> str:
    if needed.get("apply_pending") or needed.get("apply_error"):
        return "sync_pending"
    if isinstance(job, dict):
        state = job.get("state") or job.get("status")
        if isinstance(state, str) and state:
            return state
    if not needed.get("needed"):
        return "idle"
    effective = needed.get("effective_state")
    if effective in ("waiting_material", "paused", "disabled"):
        return effective
    return "monitoring"


def _derive_result_status(result: Optional[Dict]) -> str:
    if isinstance(result, dict):
        status = result.get("status") or result.get("result_status")
        if isinstance(status, str) and status:
            return status
        if result.get("revision_id"):
            return "candidate"
    return "none"


def _fallback_snapshot(case: Dict, materials: List[Dict]) -> Dict:
    entries = []
    for material in materials:
        entries.append(
            {
                "material_id": material.get("material_id"),
                "workbench_file_id": material.get("material_id"),
                "file_version": material.get("file_version"),
                "content_digest": material.get("content_digest"),
                "page_count": material.get("page_count"),
                "scan_status": material.get("scan_status"),
                "ocr_status": material.get("ocr_status"),
                "ocr_version": material.get("ocr_version"),
            }
        )
    canonical = json.dumps(entries, ensure_ascii=False, sort_keys=True).encode("utf-8")
    digest = hashlib.sha256(canonical).hexdigest()
    return {
        "material_snapshot_id": "SNAP-" + digest[:16],
        "workbench_case_id": case.get("case_id"),
        "state": "fixed" if entries else "collecting",
        "entries": entries,
        "workbench_change_cursor": None,
        "reader_batch_id": None,
        "digest": "sha256:" + digest,
    }


@router.get("/api/health")
def health() -> Dict[str, str]:
    return {"status": "ok"}


@router.get("/api/cases")
def search_cases(
    q: str = Query("", description="案件编号、名称或当事人"),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
) -> Dict:
    provider = get_provider()
    result = provider.search_cases(q, page, page_size)
    case_ids = [case["case_id"] for case in result["items"]]
    summaries = _case_summaries(case_ids)
    items: List[Dict] = []
    for case in result["items"]:
        case_id = case["case_id"]
        needed = _read_needed(case_id)
        summary = summaries.get(case_id) or _empty_case_summary()
        job = summary["job"]
        job_result = summary["result"]
        enriched = dict(case)
        enriched["needed"] = needed
        enriched["processing_status"] = _derive_processing_status(needed, job)
        enriched["result_status"] = _derive_result_status(job_result)
        items.append(enriched)
    return {
        "items": items,
        "page": result["page"],
        "page_size": result["page_size"],
        "total": result["total"],
    }


@router.get("/api/cases/{case_id}/overview")
def case_overview(case_id: str) -> Dict:
    case = _require_case(case_id)
    materials = get_provider().list_materials(case_id)
    needed = _read_needed(case_id)
    summary = _case_summary(case_id)
    return {
        "case": case,
        "materials": materials,
        "needed": needed,
        "job": summary["job"],
        "result": summary["result"],
    }


@router.get("/api/cases/{case_id}/materials")
def case_materials(case_id: str) -> Dict:
    _require_case(case_id)
    return {"items": get_provider().list_materials(case_id)}


@router.get("/api/materials/{material_id}/pages/{page_no}")
def material_page(material_id: str, page_no: int) -> Dict:
    try:
        return get_provider().get_page(material_id, page_no)
    except (LookupError, ValueError):
        raise HTTPException(
            status_code=404,
            detail="材料或页面不存在: {} / {}".format(material_id, page_no),
        )


@router.get("/api/materials/{material_id}/pages/{page_no}/preview")
def material_page_preview(material_id: str, page_no: int) -> Response:
    try:
        page = get_provider().get_page(material_id, page_no)
    except (LookupError, ValueError):
        raise HTTPException(
            status_code=404,
            detail="材料或页面不存在: {} / {}".format(material_id, page_no),
        )
    text_lines = [html.escape(line) for line in page["text"].splitlines()[:8]]
    tspans = "".join(
        '<tspan x="36" dy="{}">{}</tspan>'.format(0 if index == 0 else 24, line)
        for index, line in enumerate(text_lines)
    )
    svg = (
        '<svg xmlns="http://www.w3.org/2000/svg" width="720" height="960" viewBox="0 0 720 960">'
        "<title>合成测试页</title>"
        '<rect width="720" height="960" fill="#ffffff"/>'
        '<rect x="20" y="20" width="680" height="920" fill="none" stroke="#17243a" stroke-width="2"/>'
        '<text x="36" y="58" font-family="sans-serif" font-size="22" fill="#b42343">合成测试页</text>'
        '<text x="36" y="88" font-family="sans-serif" font-size="14" fill="#17243a">{}</text>'
        '<text x="36" y="118" font-family="sans-serif" font-size="16" fill="#17243a">{}</text>'
        '<text x="684" y="58" text-anchor="end" font-family="sans-serif" font-size="14" fill="#b42343">第 {} 页</text>'
        '<text x="36" y="158" font-family="sans-serif" font-size="14" fill="#17243a">{}</text>'
        "</svg>"
    ).format(
        html.escape("合成测试页"),
        html.escape(page["name"]),
        page["page_no"],
        tspans,
    )
    return Response(content=svg, media_type="image/svg+xml")


@router.put("/api/cases/{case_id}/needed")
def update_needed(case_id: str, body: NeededUpdate, request: Request) -> Dict:
    case = _require_case(case_id)
    if not case.get("can_edit", False):
        raise HTTPException(status_code=403, detail="案件只读或无权编辑，不能修改需办状态")
    actor = (body.actor or request.headers.get("X-Actor") or "workbench-user").strip()
    if not actor:
        actor = "workbench-user"
    state = get_case_state()
    try:
        updated = state.set_needed_and_binding(
            case_id,
            body.needed,
            body.expected_version,
            actor,
            display_name=case.get("name") or case_id,
        )
    except CaseStateVersionConflict as exc:
        raise HTTPException(
            status_code=409,
            detail={
                "code": "state_version_conflict",
                "message": str(exc),
                "current": exc.current,
            },
        )
    version = int(updated["state_version"])
    job, synced, warning = _reconcile_processing(
        case_id, version, bool(body.needed), state
    )
    latest = state.get_needed(case_id)
    if not synced and job is None:
        job = _case_summary(case_id)["job"]
    result: Dict[str, Any] = {"needed": latest, "job": job}
    if not synced:
        result["processing_synced"] = False
        result["warning"] = warning or "需办状态已保存，后台任务同步待重试"
    return result


def _needed_disabled_http_error() -> HTTPException:
    return HTTPException(
        status_code=409,
        detail={
            "code": "needed_disabled",
            "message": "请先勾选需办后再同步变更",
        },
    )


@router.post("/api/cases/{case_id}/sync")
def sync_case(case_id: str) -> Dict:
    case = _require_case(case_id)
    if not case.get("can_edit", False):
        raise HTTPException(status_code=403, detail="案件只读或无权编辑，不能同步变更")
    needed = get_case_state().get_needed(case_id)
    if not (needed.get("needed") if isinstance(needed, dict) else needed):
        raise _needed_disabled_http_error()
    service = _optional_processing_service()
    if service is not None:
        method = getattr(service, "sync_case", None)
        if callable(method):
            try:
                result = method(case_id)
            except Exception as exc:
                if getattr(exc, "code", None) == "needed_disabled":
                    detail = _needed_disabled_http_error().detail
                    custom_message = getattr(exc, "message", None)
                    if custom_message:
                        detail["message"] = custom_message
                    raise HTTPException(status_code=409, detail=detail)
                raise
            if isinstance(result, dict):
                if "snapshot" in result or "job" in result:
                    return {
                        "snapshot": result.get("snapshot"),
                        "job": result.get("job"),
                        "pending_snapshot": result.get("pending_snapshot"),
                    }
                if "job_id" in result or "state" in result:
                    return {
                        "snapshot": None,
                        "job": result,
                        "pending_snapshot": result.get("pending_snapshot"),
                    }
                if "material_snapshot_id" in result or "snapshot_id" in result:
                    return {
                        "snapshot": result,
                        "job": None,
                        "pending_snapshot": result.get("pending_snapshot"),
                    }
            elif result is None:
                pass
            else:
                return {"snapshot": None, "job": None, "pending_snapshot": None}
    materials = get_provider().list_materials(case_id)
    return {
        "snapshot": _fallback_snapshot(case, materials),
        "job": None,
        "pending_snapshot": None,
    }
