"""工作台只读适配器入口。"""
from __future__ import annotations

import threading
from pathlib import Path
from typing import Optional

from app.settings import get_settings
from app.workbench.provider import WorkbenchNotFound, WorkbenchProvider
from app.workbench.synthetic import SyntheticWorkbenchProvider

__all__ = [
    "WorkbenchNotFound",
    "WorkbenchProvider",
    "SyntheticWorkbenchProvider",
    "get_provider",
    "reset_provider",
]

_LOCK = threading.Lock()
_PROVIDER = None
_PROVIDER_KEY = None


def get_provider() -> WorkbenchProvider:
    """返回当前合成工作台 provider 单例。

    fixture 目录变化时自动重建，便于测试隔离。
    """
    global _PROVIDER, _PROVIDER_KEY
    fixtures_dir = get_settings().fixtures_dir
    key = str(Path(fixtures_dir).resolve())
    with _LOCK:
        if _PROVIDER is None or _PROVIDER_KEY != key:
            _PROVIDER = SyntheticWorkbenchProvider(fixtures_dir)
            _PROVIDER_KEY = key
        return _PROVIDER


def reset_provider() -> None:
    """清空 provider 缓存（测试使用）。"""
    global _PROVIDER, _PROVIDER_KEY
    with _LOCK:
        _PROVIDER = None
        _PROVIDER_KEY = None
