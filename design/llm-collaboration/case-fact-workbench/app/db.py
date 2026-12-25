"""SQLite 持久化与适配层表结构。"""
from __future__ import annotations

import sqlite3
import threading
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator, Optional, Union

from app.settings import get_settings

PathLike = Union[str, Path]

SCHEMA = """
CREATE TABLE IF NOT EXISTS case_bindings (
    workbench_case_id TEXT PRIMARY KEY,
    reader_case_id TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    binding_status TEXT NOT NULL DEFAULT 'active',
    bound_by TEXT NOT NULL DEFAULT 'system',
    bound_at TEXT NOT NULL,
    integrity_status TEXT NOT NULL DEFAULT 'ok'
);

CREATE TABLE IF NOT EXISTS needed_subscriptions (
    workbench_case_id TEXT PRIMARY KEY,
    needed INTEGER NOT NULL DEFAULT 0 CHECK (needed IN (0, 1)),
    state_version INTEGER NOT NULL DEFAULT 1,
    effective_state TEXT NOT NULL DEFAULT 'disabled',
    pause_reason TEXT,
    marked_by TEXT,
    marked_at TEXT,
    last_trigger_at TEXT,
    updated_at TEXT NOT NULL
);
"""

_INIT_LOCK = threading.Lock()
_INITIALIZED_PATHS = set()


def get_db_path() -> Path:
    """返回当前配置的 SQLite 数据库路径。"""
    return get_settings().database_path


def connect(db_path: Optional[PathLike] = None) -> sqlite3.Connection:
    """打开一个新的 SQLite 连接。

    每个调用方持有独立连接，避免 FastAPI 线程与后台工作线程共享连接。
    """
    path = Path(db_path).expanduser() if db_path is not None else get_db_path()
    if str(path) != ":memory:":
        path.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(
        str(path),
        timeout=30.0,
        isolation_level=None,
        check_same_thread=False,
    )
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    connection.execute("PRAGMA busy_timeout = 30000")
    if str(path) != ":memory:":
        try:
            connection.execute("PRAGMA journal_mode = WAL")
        except sqlite3.OperationalError:
            pass
    return connection


def get_connection() -> sqlite3.Connection:
    """`connect()` 的别名，供其他模块按需获取连接。"""
    return connect()


def init_db(db_path: Optional[PathLike] = None) -> None:
    """幂等创建适配层所需表结构。"""
    connection = connect(db_path)
    try:
        connection.executescript(SCHEMA)
    finally:
        connection.close()


def ensure_db(db_path: Optional[PathLike] = None) -> None:
    """确保当前数据库文件已初始化表结构。"""
    path = Path(db_path).expanduser() if db_path is not None else get_db_path()
    key = str(path)
    with _INIT_LOCK:
        if key in _INITIALIZED_PATHS and (key == ":memory:" or path.exists()):
            return
        init_db(path)
        _INITIALIZED_PATHS.add(key)


def reset_initialization_cache() -> None:
    """测试删除或替换数据库文件后清理初始化缓存。"""
    with _INIT_LOCK:
        _INITIALIZED_PATHS.clear()


@contextmanager
def transaction(connection: sqlite3.Connection) -> Iterator[sqlite3.Connection]:
    """显式写事务，使用 BEGIN IMMEDIATE 串行化并发写入。"""
    connection.execute("BEGIN IMMEDIATE")
    try:
        yield connection
    except BaseException:
        try:
            connection.execute("ROLLBACK")
        except sqlite3.Error:
            pass
        raise
    else:
        connection.execute("COMMIT")
