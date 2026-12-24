"""案件级需办共享状态与唯一内部整理绑定。"""
from __future__ import annotations

import sqlite3
import uuid
from datetime import datetime, timezone
from typing import Dict, List, Optional

from app.db import connect, ensure_db, transaction


class CaseStateError(Exception):
    """需办或绑定状态错误基类。"""


class CaseStateVersionConflict(CaseStateError):
    """需办状态并发版本冲突。"""

    def __init__(self, case_id: str, expected_version: int, current: Dict) -> None:
        self.case_id = case_id
        self.expected_version = expected_version
        self.current = current
        super().__init__(
            "需办状态已被其他操作更新：期望版本 {}，当前版本 {}".format(
                expected_version, current.get("state_version")
            )
        )


def utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _ensure_progress_columns(connection: sqlite3.Connection) -> None:
    """Lazily add D06 progress columns to existing adapter databases.

    The adapter schema lives in ``app/db.py``; keeping the additive migration
    here lets older workbench databases upgrade in place without touching the
    A/B storage boundary or sharing a transaction with the processing DB.
    """
    columns = {
        row["name"] for row in connection.execute("PRAGMA table_info(needed_subscriptions)")
    }
    if "applied_version" not in columns:
        try:
            connection.execute(
                "ALTER TABLE needed_subscriptions "
                "ADD COLUMN applied_version INTEGER NOT NULL DEFAULT 0"
            )
        except sqlite3.OperationalError as exc:
            if "duplicate column" not in str(exc).lower():
                raise
    if "apply_error" not in columns:
        try:
            connection.execute(
                "ALTER TABLE needed_subscriptions ADD COLUMN apply_error TEXT"
            )
        except sqlite3.OperationalError as exc:
            if "duplicate column" not in str(exc).lower():
                raise


class CaseStateService:
    """基于 SQLite 的共享需办与唯一绑定服务。"""

    def _connect(self) -> sqlite3.Connection:
        ensure_db()
        connection = connect()
        try:
            _ensure_progress_columns(connection)
        except BaseException:
            connection.close()
            raise
        return connection

    def _default_needed(self, case_id: str) -> Dict:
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

    def _needed_from_row(self, case_id: str, row: Optional[sqlite3.Row]) -> Dict:
        if row is None:
            return self._default_needed(case_id)
        state_version = int(row["state_version"])
        applied_version = int(row["applied_version"])
        apply_error = row["apply_error"]
        return {
            "case_id": case_id,
            "workbench_case_id": case_id,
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

    def _binding_from_row(self, row: sqlite3.Row) -> Dict:
        return {
            "case_id": row["workbench_case_id"],
            "workbench_case_id": row["workbench_case_id"],
            "reader_case_id": row["reader_case_id"],
            "display_name": row["display_name"],
            "binding_status": row["binding_status"],
            "bound_by": row["bound_by"],
            "bound_at": row["bound_at"],
            "integrity_status": row["integrity_status"],
        }

    def _effective_state_for_needed(self, case_id: str) -> str:
        try:
            from app.workbench import get_provider

            materials = get_provider().list_materials(case_id)
        except Exception:
            return "waiting_material"
        has_completed = any(
            material.get("scan_status") == "completed" and int(material.get("page_count", 0)) > 0
            for material in materials
        )
        return "monitoring" if has_completed else "waiting_material"

    def _ensure_binding_tx(
        self,
        connection: sqlite3.Connection,
        key: str,
        name: str,
        actor: str,
        now: str,
    ) -> sqlite3.Row:
        row = connection.execute(
            "SELECT * FROM case_bindings WHERE workbench_case_id = ?", (key,)
        ).fetchone()
        if row is not None:
            return row
        reader_case_id = "RC-" + uuid.uuid4().hex
        connection.execute(
            """
            INSERT INTO case_bindings (
                workbench_case_id, reader_case_id, display_name,
                binding_status, bound_by, bound_at, integrity_status
            ) VALUES (?, ?, ?, 'active', ?, ?, 'ok')
            """,
            (key, reader_case_id, name, actor, now),
        )
        return connection.execute(
            "SELECT * FROM case_bindings WHERE workbench_case_id = ?", (key,)
        ).fetchone()

    def get_or_create_binding(
        self,
        case_id: str,
        display_name: str,
        bound_by: str = "system",
    ) -> Dict:
        """获取或创建唯一内部整理绑定。

        `workbench_case_id` 为主键、`reader_case_id` 唯一约束，配合写事务保证
        重复调用和多线程/多进程并发调用都不会产生第二份有效绑定。
        """
        key = str(case_id or "").strip()
        if not key:
            raise ValueError("case_id 不能为空")
        name = str(display_name or key).strip() or key
        actor = str(bound_by or "system").strip() or "system"
        connection = self._connect()
        try:
            with transaction(connection):
                row = self._ensure_binding_tx(
                    connection, key, name, actor, utc_now()
                )
            return self._binding_from_row(row)
        finally:
            connection.close()

    def get_binding(self, case_id: str) -> Optional[Dict]:
        connection = self._connect()
        try:
            row = connection.execute(
                "SELECT * FROM case_bindings WHERE workbench_case_id = ?", (str(case_id),)
            ).fetchone()
            return self._binding_from_row(row) if row is not None else None
        finally:
            connection.close()

    def get_needed(self, case_id: str) -> Dict:
        key = str(case_id)
        connection = self._connect()
        try:
            row = connection.execute(
                "SELECT * FROM needed_subscriptions WHERE workbench_case_id = ?", (key,)
            ).fetchone()
            return self._needed_from_row(key, row)
        finally:
            connection.close()

    def set_needed(
        self,
        case_id: str,
        needed: bool,
        expected_version: int,
        actor: str,
        ensure_binding: bool = False,
        display_name: Optional[str] = None,
    ) -> Dict:
        """设置案件级共享需办状态并做乐观版本校验。

        ``ensure_binding=True`` 时，needed=true 的唯一绑定在同一 ``BEGIN
        IMMEDIATE`` 事务内创建/复用，绑定写入失败会连同需办状态和版本一起
        回滚。``applied_version`` 与 ``apply_error`` 保留/清空为待应用进度，
        由 processing 侧对账在成功后按版本条件推进。
        """
        key = str(case_id or "").strip()
        if not key:
            raise ValueError("case_id 不能为空")
        if not isinstance(needed, bool):
            raise ValueError("needed 必须为布尔值")
        if not isinstance(expected_version, int) or isinstance(expected_version, bool):
            raise ValueError("expected_version 必须为整数")
        actor_name = str(actor or "system").strip() or "system"
        now = utc_now()
        connection = self._connect()
        try:
            with transaction(connection):
                row = connection.execute(
                    "SELECT * FROM needed_subscriptions WHERE workbench_case_id = ?", (key,)
                ).fetchone()
                current = self._needed_from_row(key, row)
                if expected_version != current["state_version"]:
                    raise CaseStateVersionConflict(key, expected_version, current)

                new_version = current["state_version"] + 1
                if needed:
                    effective_state = self._effective_state_for_needed(key)
                    pause_reason = None
                    last_trigger_at = now
                else:
                    effective_state = "disabled"
                    pause_reason = None
                    last_trigger_at = current.get("last_trigger_at")

                connection.execute(
                    """
                    INSERT INTO needed_subscriptions (
                        workbench_case_id, needed, state_version, effective_state,
                        pause_reason, marked_by, marked_at, last_trigger_at, updated_at,
                        applied_version, apply_error
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
                    ON CONFLICT(workbench_case_id) DO UPDATE SET
                        needed = excluded.needed,
                        state_version = excluded.state_version,
                        effective_state = excluded.effective_state,
                        pause_reason = excluded.pause_reason,
                        marked_by = excluded.marked_by,
                        marked_at = excluded.marked_at,
                        last_trigger_at = excluded.last_trigger_at,
                        updated_at = excluded.updated_at,
                        apply_error = NULL
                    """,
                    (
                        key,
                        1 if needed else 0,
                        new_version,
                        effective_state,
                        pause_reason,
                        actor_name,
                        now,
                        last_trigger_at,
                        now,
                        int(current.get("applied_version") or 0),
                    ),
                )
                if needed and ensure_binding:
                    name = str(display_name or key).strip() or key
                    self._ensure_binding_tx(connection, key, name, actor_name, now)
                updated_row = connection.execute(
                    "SELECT * FROM needed_subscriptions WHERE workbench_case_id = ?", (key,)
                ).fetchone()
                return self._needed_from_row(key, updated_row)
        finally:
            connection.close()

    def set_needed_and_binding(
        self,
        case_id: str,
        needed: bool,
        expected_version: int,
        actor: str,
        display_name: Optional[str] = None,
    ) -> Dict:
        """在同一适配层事务内更新需办并确保 needed=true 的唯一绑定。"""
        return self.set_needed(
            case_id,
            needed,
            expected_version,
            actor,
            ensure_binding=True,
            display_name=display_name,
        )

    def mark_applied(self, case_id: str, version: int) -> bool:
        """仅当当前 state_version 仍等于 version 时推进 applied_version。"""
        key = str(case_id)
        connection = self._connect()
        try:
            with transaction(connection):
                row = connection.execute(
                    "SELECT * FROM needed_subscriptions WHERE workbench_case_id = ?", (key,)
                ).fetchone()
                if row is None or int(row["state_version"]) != int(version):
                    return False
                connection.execute(
                    "UPDATE needed_subscriptions SET applied_version = ?, apply_error = NULL "
                    "WHERE workbench_case_id = ? AND state_version = ?",
                    (int(version), key, int(version)),
                )
                return True
        finally:
            connection.close()

    def record_apply_error(self, case_id: str, version: int, message: str) -> bool:
        """记录应用失败但保留期望需办与旧 applied_version 待对账。"""
        key = str(case_id)
        text = str(message or "processing apply failed")[:1000]
        connection = self._connect()
        try:
            with transaction(connection):
                row = connection.execute(
                    "SELECT * FROM needed_subscriptions WHERE workbench_case_id = ?", (key,)
                ).fetchone()
                if row is None or int(row["state_version"]) != int(version):
                    return False
                connection.execute(
                    "UPDATE needed_subscriptions SET apply_error = ? "
                    "WHERE workbench_case_id = ? AND state_version = ?",
                    (text, key, int(version)),
                )
                return True
        finally:
            connection.close()

    def list_pending_reconciles(self) -> List[Dict]:
        """返回期望版本尚未应用到 processing 的需办记录。"""
        connection = self._connect()
        try:
            rows = connection.execute(
                "SELECT * FROM needed_subscriptions "
                "WHERE applied_version < state_version OR apply_error IS NOT NULL "
                "ORDER BY updated_at, workbench_case_id"
            ).fetchall()
            return [
                self._needed_from_row(row["workbench_case_id"], row) for row in rows
            ]
        finally:
            connection.close()


_SERVICE = CaseStateService()


def get_case_state() -> CaseStateService:
    return _SERVICE
