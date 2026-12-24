"""HTTP endpoints for candidate tables, review and Markdown export."""
from typing import Any, Dict

from fastapi import APIRouter, Body, HTTPException, Request, Response

from ..processing import service as processing_service
from ..processing.service import (
    ProcessingConflict,
    ProcessingForbidden,
    ProcessingNotFound,
    ProcessingValidationError,
)

router = APIRouter()
results_router = router


def _service():
    return processing_service.get_processing_service()


def _actor_from_request(request, payload=None):
    body_actor = payload.get("actor") if isinstance(payload, dict) else None
    if isinstance(body_actor, str) and body_actor.strip():
        return body_actor.strip(), "body"
    header_actor = request.headers.get("X-Actor")
    if isinstance(header_actor, str) and header_actor.strip():
        return header_actor.strip(), "header:X-Actor"
    return processing_service.DEFAULT_ACTOR, "default"


def _conflict_detail(error):
    return {"code": error.code, "message": error.message}


@router.get("/api/cases/{case_id}/tables")
def get_tables(case_id: str, revision: str = "latest"):
    try:
        return processing_service.get_processing_query().get_tables(
            case_id, revision
        )
    except ProcessingNotFound as error:
        raise HTTPException(status_code=404, detail=str(error))


@router.post("/api/revisions/{revision_id}/review")
def review_revision(
    revision_id: str,
    request: Request,
    payload: Dict[str, Any] = Body(...),
):
    reviewer = payload.get("reviewer") if isinstance(payload, dict) else None
    confirmation = payload.get("confirmation") if isinstance(payload, dict) else None
    actor, actor_source = _actor_from_request(request, payload)
    try:
        return _service().review_revision(
            revision_id,
            reviewer,
            confirmation,
            actor=actor,
            actor_source=actor_source,
        )
    except ProcessingNotFound as error:
        raise HTTPException(status_code=404, detail=str(error))
    except ProcessingForbidden as error:
        raise HTTPException(status_code=403, detail=_conflict_detail(error))
    except ProcessingConflict as error:
        raise HTTPException(status_code=409, detail=_conflict_detail(error))
    except ProcessingValidationError as error:
        raise HTTPException(status_code=400, detail=str(error))


@router.get("/api/cases/{case_id}/export")
def export_tables(case_id: str, request: Request, revision: str = "latest"):
    actor, actor_source = _actor_from_request(request)
    # 导出为 D08 受审计动作：默认 GET 走只读查询层校验后仅追加
    # operation_log（不建库/不改业务表），显式注入的写服务同样记日志；
    # 404/409 等失败路径不写日志、不建库。
    existing = processing_service.get_injected_processing_service()
    reader = (
        existing
        if existing is not None
        else processing_service.get_processing_query()
    )
    try:
        exported = reader.get_export(
            case_id, revision, actor=actor, actor_source=actor_source
        )
    except ProcessingNotFound as error:
        raise HTTPException(status_code=404, detail=str(error))
    except ProcessingForbidden as error:
        raise HTTPException(status_code=403, detail=_conflict_detail(error))
    except ProcessingConflict as error:
        raise HTTPException(status_code=409, detail=_conflict_detail(error))
    response = Response(
        content=exported["markdown"],
        media_type="text/markdown; charset=utf-8",
    )
    response.headers["Content-Disposition"] = (
        'attachment; filename="%s"' % exported["filename"]
    )
    return response
