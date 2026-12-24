"""FastAPI 应用入口。"""
from __future__ import annotations

import importlib
from contextlib import asynccontextmanager
from typing import Optional

from fastapi import FastAPI
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles

from app.api import cases
from app.processing.gateway import build_gateway
from app.settings import get_settings


@asynccontextmanager
async def _lifespan(application: FastAPI):
    """启动时初始化适配层库并按 AUTOSTART 创建唯一 worker；关闭时停机。"""
    from app.db import init_db
    from app.processing import service as processing_service

    init_db()
    started = None
    autostart = getattr(processing_service, "processing_autostart_enabled", None)
    start = getattr(processing_service, "start_processing_service", None)
    if callable(autostart) and callable(start) and autostart():
        started = start()
    try:
        yield
    finally:
        existing_getter = getattr(
            processing_service, "get_existing_processing_service", None
        )
        injected_getter = getattr(
            processing_service, "get_injected_processing_service", None
        )
        existing = existing_getter() if callable(existing_getter) else None
        injected = injected_getter() if callable(injected_getter) else None
        if started is not None or (existing is not None and injected is None):
            processing_service.reset_processing_service()


def _optional_router(module_name: str) -> Optional[object]:
    """延迟加载 B 侧或其它分支提供的路由模块；模块不存在时跳过。"""
    try:
        module = importlib.import_module(module_name)
    except ModuleNotFoundError as exc:
        if exc.name in (module_name, ".".join(module_name.split(".")[:2])):
            return None
        if exc.name and module_name.startswith(exc.name):
            return None
        raise
    return getattr(module, "router", None)


def _include_optional_router(app: FastAPI, module_name: str) -> None:
    router = _optional_router(module_name)
    if router is None:
        return
    routes = getattr(router, "routes", [])
    paths = [getattr(route, "path", "") for route in routes]
    prefix = "" if any(path.startswith("/api") for path in paths) else "/api"
    app.include_router(router, prefix=prefix)


def create_app() -> FastAPI:
    settings = get_settings()
    # 构造阶段只校验模型网关配置（fail-closed），不做任何 DB/线程 I/O。
    build_gateway(settings)
    application = FastAPI(
        title="案件事实整理工作台",
        version="0.1.0",
        description="案件事实整理 B 侧 MVP 适配模块",
        lifespan=_lifespan,
    )
    application.include_router(cases.router)

    # processing / results 路由在本分支可能尚不存在，存在时自动挂载。
    _include_optional_router(application, "app.api.jobs")
    _include_optional_router(application, "app.api.results")

    static_dir = settings.static_dir
    if static_dir.is_dir():
        application.mount("/static", StaticFiles(directory=str(static_dir)), name="static")
        index_file = static_dir / "index.html"
        if index_file.is_file():
            @application.get("/", include_in_schema=False)
            def index() -> FileResponse:
                return FileResponse(str(index_file))

            @application.get("/workbench", include_in_schema=False)
            def workbench_index() -> FileResponse:
                return FileResponse(str(index_file))

    return application


app = create_app()
