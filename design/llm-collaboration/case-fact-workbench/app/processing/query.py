"""Read-only query layer for processing state (D16).

This layer never creates directories or SQLite files, never creates tables or
runs migrations/recovery, never opens write transactions and never starts a
worker thread.  Missing databases or tables are treated as an empty/fresh
state so GET requests remain side-effect free.
"""
from __future__ import annotations

import sqlite3
import threading
from pathlib import Path

from app.settings import get_settings

from .gateway import build_gateway
from .service import (
    ProcessingConflict,
    ProcessingNotFound,
    ProcessingService,
)
from .storage import Storage, resolve_processing_db_path, readonly_sqlite_uri


def _empty_summary():
    return {"job": None, "result": None}


def _is_missing_schema(error):
    message = str(error).lower()
    return "no such table" in message or "no such column" in message


class ReadOnlyCaseState(object):
    """只读取适配层需办状态；不 ensure_db、不建表、不写 WAL/迁移列。"""

    def __init__(self, settings):
        self.settings = settings

    @staticmethod
    def _default_needed(case_id):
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

    def get_needed(self, case_id):
        key = str(case_id)
        path = Path(self.settings.database_path).expanduser()
        if not path.is_file():
            return self._default_needed(key)
        connection = None
        try:
            connection = sqlite3.connect(
                readonly_sqlite_uri(path),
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
            return self._default_needed(key)
        finally:
            if connection is not None:
                connection.close()
        if row is None:
            return self._default_needed(key)
        keys = set(row.keys())
        applied_version = (
            int(row["applied_version"]) if "applied_version" in keys else 0
        )
        apply_error = row["apply_error"] if "apply_error" in keys else None
        state_version = int(row["state_version"])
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


class ProcessingQuery(ProcessingService):
    """ProcessingService 的只读视图，复用同一序列化/判定逻辑。"""

    def __init__(self, db_path=None, settings=None):
        self.settings = settings or get_settings()
        self.db_path = resolve_processing_db_path(db_path, settings=self.settings)
        self.storage = Storage(self.db_path, initialize=False, read_only=True)
        self.data_dir = self.db_path.parent
        self.artifacts_dir = self.data_dir / "artifacts"
        self._provider = None
        self._case_state = ReadOnlyCaseState(self.settings)
        self.gateway = build_gateway(self.settings)
        self.max_model_tasks_per_case = self.settings.max_model_tasks_per_case
        self.max_model_attempts_per_unit = self.settings.max_model_attempts_per_unit
        self._lock = threading.RLock()
        self._cond = threading.Condition(self._lock)
        self._stop_event = True
        self._worker_busy = False
        self._worker_thread = None

    def _database_exists(self):
        return Path(self.db_path).exists() and Path(self.db_path).is_file()

    def get_case_summary(self, case_id):
        if not self._database_exists():
            return _empty_summary()
        try:
            return super(ProcessingQuery, self).get_case_summary(case_id)
        except sqlite3.OperationalError as error:
            if _is_missing_schema(error):
                return _empty_summary()
            raise

    def get_case_summaries(self, case_ids):
        ordered = []
        for case_id in case_ids or ():
            key = str(case_id)
            if key not in ordered:
                ordered.append(key)
        if not ordered:
            return {}
        if not self._database_exists():
            return {case_id: _empty_summary() for case_id in ordered}
        try:
            return super(ProcessingQuery, self).get_case_summaries(ordered)
        except sqlite3.OperationalError as error:
            if _is_missing_schema(error):
                return {case_id: _empty_summary() for case_id in ordered}
            raise

    def get_job(self, job_id):
        if not self._database_exists():
            raise ProcessingNotFound("任务不存在: %s" % job_id)
        try:
            return super(ProcessingQuery, self).get_job(job_id)
        except sqlite3.OperationalError as error:
            if _is_missing_schema(error):
                raise ProcessingNotFound("任务不存在: %s" % job_id)
            raise

    def get_tables(self, case_id, revision="latest"):
        if not self._database_exists():
            raise ProcessingNotFound("没有可用的两表修订")
        try:
            return super(ProcessingQuery, self).get_tables(case_id, revision)
        except sqlite3.OperationalError as error:
            if _is_missing_schema(error):
                raise ProcessingNotFound("没有可用的两表修订")
            raise

    def get_export(self, case_id, revision="latest", actor=None, actor_source=None):
        # Export is an audited action (D08), not a zero-side-effect read:
        # validate through the read-only connection first, and only after a
        # sealed revision is found append the case.export operation_log row
        # in a write transaction. Failed exports never open a write connection
        # or create/migrate the processing DB.
        self._case_for_permission(case_id)
        if not self._database_exists():
            raise ProcessingNotFound("没有可导出的两表修订")
        try:
            with self.storage.reader() as connection:
                row = self._find_revision_row(connection, case_id, revision)
        except sqlite3.OperationalError as error:
            if _is_missing_schema(error):
                row = None
            else:
                raise
        if row is None:
            raise ProcessingNotFound("没有可导出的两表修订")
        if row["status"] != "sealed" or int(row["sealed"] or 0) != 1:
            raise ProcessingConflict(
                "revision_not_sealed",
                "当前修订尚未复核封存，不能导出确认版",
            )
        markdown_path = row["markdown_path"]
        if markdown_path and Path(markdown_path).exists():
            markdown = Path(markdown_path).read_text(encoding="utf-8")
        else:
            markdown = row["markdown"]
        filename = "%s-%s.md" % (case_id, row["revision_id"])
        writer = Storage(self.db_path, initialize=False, read_only=False)
        with writer.transaction() as connection:
            self._log_operation_tx(
                connection,
                "case.export",
                case_id,
                "case",
                case_id,
                actor,
                actor_source,
                detail={"revision_id": row["revision_id"], "filename": filename},
            )
        return {
            "revision_id": row["revision_id"],
            "status": row["status"],
            "markdown": markdown,
            "filename": filename,
        }
