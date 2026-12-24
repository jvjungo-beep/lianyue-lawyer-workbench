"""HTTP endpoints for persistent background jobs."""
from typing import Any, Dict, Optional

from fastapi import APIRouter, Body, HTTPException, Request

from ..processing import service as processing_service
from ..processing.service import ProcessingForbidden, ProcessingNotFound

router = APIRouter()
jobs_router = router


def _service():
    return processing_service.get_processing_service()


def _business_conflict_detail(error):
    """Return the stable 409 detail for service-layer business conflicts.

    Service conflicts expose a stable ``code`` and human readable ``message``.
    Anything else is not a business conflict and must not be converted into a
    409 (nor swallowed as a 500).
    """
    code = getattr(error, "code", None)
    if not isinstance(code, str) or not code:
        return None
    message = getattr(error, "message", None)
    if not isinstance(message, str) or not message:
        message = str(error)
    return {"code": code, "message": message}


def _actor_from_request(request, payload=None):
    body_actor = payload.get("actor") if isinstance(payload, dict) else None
    if isinstance(body_actor, str) and body_actor.strip():
        return body_actor.strip(), "body"
    header_actor = request.headers.get("X-Actor")
    if isinstance(header_actor, str) and header_actor.strip():
        return header_actor.strip(), "header:X-Actor"
    return processing_service.DEFAULT_ACTOR, "default"


def _call_service(method_name, *args, **kwargs):
    service = _service()
    try:
        return getattr(service, method_name)(*args, **kwargs)
    except ProcessingNotFound as error:
        raise HTTPException(status_code=404, detail=str(error))
    except ProcessingForbidden as error:
        raise HTTPException(
            status_code=403,
            detail={"code": error.code, "message": error.message},
        )
    except Exception as error:
        detail = _business_conflict_detail(error)
        if detail is None:
            raise
        raise HTTPException(status_code=409, detail=detail)


@router.get("/api/jobs/{job_id}")
def get_job(job_id: str):
    try:
        return processing_service.get_processing_query().get_job(job_id)
    except ProcessingNotFound as error:
        raise HTTPException(status_code=404, detail=str(error))


@router.post("/api/jobs/{job_id}/pause")
def pause_job(
    job_id: str,
    request: Request,
    payload: Optional[Dict[str, Any]] = Body(default=None),
):
    actor, actor_source = _actor_from_request(request, payload)
    return _call_service(
        "pause_job", job_id, actor=actor, actor_source=actor_source
    )


@router.post("/api/jobs/{job_id}/resume")
def resume_job(
    job_id: str,
    request: Request,
    payload: Optional[Dict[str, Any]] = Body(default=None),
):
    actor, actor_source = _actor_from_request(request, payload)
    return _call_service(
        "resume_job", job_id, actor=actor, actor_source=actor_source
    )


@router.post("/api/jobs/{job_id}/retry")
def retry_job(
    job_id: str,
    request: Request,
    payload: Optional[Dict[str, Any]] = Body(default=None),
):
    actor, actor_source = _actor_from_request(request, payload)
    return _call_service(
        "retry_job", job_id, actor=actor, actor_source=actor_source
    )
