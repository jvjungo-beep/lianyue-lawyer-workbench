"""Path safety and portable case paths."""
from __future__ import annotations

import re
from pathlib import Path

_INVALID = re.compile(r'[<>:"/\\|?*\x00-\x1f]')


def safe_component(value: str, fallback: str = "案件") -> str:
    value = _INVALID.sub("_", str(value or "")).strip().strip(".")
    return value[:100] or fallback


def ensure_within(root: Path, candidate: Path) -> Path:
    root = root.resolve()
    candidate = candidate.resolve()
    try:
        candidate.relative_to(root)
    except ValueError as exc:
        raise ValueError(f"路径越界: {candidate}") from exc
    return candidate


def relative_to_case(case_root: Path, path: Path) -> str:
    return ensure_within(case_root, path).relative_to(case_root.resolve()).as_posix()


def resolve_case_path(case_root: Path, value: str) -> Path:
    p = Path(value)
    if p.is_absolute() or ".." in p.parts:
        raise ValueError(f"只允许案件根目录内的相对路径: {value}")
    return ensure_within(case_root, case_root / p)
