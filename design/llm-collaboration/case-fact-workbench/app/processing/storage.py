"""SQLite persistence for the workbench processing branch.

This module deliberately owns only processing tables.  The adapter branch keeps
the workbench case/binding tables in its own module; mutual isolation keeps the
two parallel branches mergeable.
"""
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from urllib.parse import quote


SCHEMA = """
CREATE TABLE IF NOT EXISTS sequences (
    name TEXT PRIMARY KEY,
    value INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS snapshots (
    snapshot_id TEXT PRIMARY KEY,
    case_id TEXT NOT NULL,
    state TEXT NOT NULL,
    change_cursor TEXT,
    manifest_json TEXT NOT NULL,
    manifest_digest TEXT NOT NULL,
    meta_json TEXT NOT NULL,
    binding_json TEXT,
    created_at TEXT NOT NULL,
    fixed_at TEXT,
    closed_at TEXT,
    active INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_snapshots_case ON snapshots(case_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_active_snapshot_case
    ON snapshots(case_id) WHERE active = 1;

CREATE TABLE IF NOT EXISTS jobs (
    job_id TEXT PRIMARY KEY,
    case_id TEXT NOT NULL,
    snapshot_id TEXT,
    trigger_type TEXT NOT NULL,
    scope TEXT NOT NULL,
    state TEXT NOT NULL,
    current_stage TEXT,
    current_unit TEXT,
    counters_json TEXT NOT NULL,
    last_progress_at TEXT,
    error_summary TEXT,
    pause_reason TEXT,
    cancel_requested INTEGER NOT NULL DEFAULT 0,
    configuration_versions_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_jobs_case ON jobs(case_id, created_at);
CREATE INDEX IF NOT EXISTS idx_jobs_state ON jobs(state);

CREATE TABLE IF NOT EXISTS units (
    unit_id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL,
    seq INTEGER NOT NULL,
    kind TEXT NOT NULL,
    material_id TEXT,
    state TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    error_code TEXT,
    error_message TEXT,
    checkpoint_json TEXT,
    created_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT,
    updated_at TEXT NOT NULL,
    UNIQUE(job_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_units_job ON units(job_id, seq);
CREATE INDEX IF NOT EXISTS idx_units_material ON units(job_id, material_id);

CREATE TABLE IF NOT EXISTS model_tasks (
    model_task_id TEXT PRIMARY KEY,
    job_id TEXT NOT NULL,
    unit_id TEXT NOT NULL,
    case_id TEXT NOT NULL,
    material_id TEXT,
    state TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    request_json TEXT,
    response_json TEXT,
    request_digest TEXT,
    response_digest TEXT,
    idempotency_key TEXT,
    error_code TEXT,
    error_message TEXT,
    config_json TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_model_tasks_case ON model_tasks(case_id);
CREATE INDEX IF NOT EXISTS idx_model_tasks_unit ON model_tasks(unit_id);

CREATE TABLE IF NOT EXISTS material_cache (
    case_id TEXT NOT NULL,
    material_id TEXT NOT NULL,
    file_version TEXT NOT NULL,
    content_digest TEXT NOT NULL,
    config_version TEXT NOT NULL,
    fragment_json TEXT NOT NULL,
    pages_json TEXT NOT NULL,
    source_digest TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (case_id, material_id, file_version, content_digest, config_version)
);

CREATE TABLE IF NOT EXISTS revisions (
    revision_id TEXT PRIMARY KEY,
    case_id TEXT NOT NULL,
    job_id TEXT NOT NULL,
    snapshot_id TEXT,
    status TEXT NOT NULL,
    sealed INTEGER NOT NULL DEFAULT 0,
    structured_json TEXT NOT NULL,
    notes_json TEXT NOT NULL,
    markdown TEXT NOT NULL,
    check_result_json TEXT,
    draft_path TEXT,
    markdown_path TEXT,
    check_path TEXT,
    reviewer TEXT,
    reviewed_at TEXT,
    confirmation TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_revisions_case ON revisions(case_id, status);
CREATE INDEX IF NOT EXISTS idx_revisions_job ON revisions(job_id);

CREATE TABLE IF NOT EXISTS operation_log (
    log_id INTEGER PRIMARY KEY AUTOINCREMENT,
    occurred_at TEXT NOT NULL,
    action TEXT NOT NULL,
    case_id TEXT,
    target_type TEXT NOT NULL,
    target_id TEXT,
    actor TEXT NOT NULL,
    actor_source TEXT NOT NULL,
    outcome TEXT NOT NULL,
    detail_json TEXT
);
CREATE INDEX IF NOT EXISTS idx_operation_log_case
    ON operation_log(case_id, occurred_at);
"""


def resolve_processing_db_path(db_path=None, settings=None):
    """解析处理库路径；显式 db_path 优先，其余统一委托 Settings。"""
    if db_path:
        return Path(db_path).expanduser()
    if settings is None:
        from app.settings import get_settings  # type: ignore

        settings = get_settings()
    return Path(settings.processing_db_path).expanduser()


def readonly_sqlite_uri(db_path):
    """构造 SQLite URI 只读连接串（用于零写入副作用的查询路径）。"""
    path = Path(db_path).expanduser().resolve()
    return "file:%s?mode=ro" % quote(str(path), safe="/:")


class Storage(object):
    def __init__(self, db_path, initialize=True, read_only=False):
        self.db_path = Path(db_path)
        self.read_only = bool(read_only)
        if self.read_only:
            # 只读查询层不创建目录、不建表、不迁移、不执行恢复。
            return
        if initialize:
            self.db_path.parent.mkdir(parents=True, exist_ok=True)
            self._initialize()

    def connect(self):
        if self.read_only:
            connection = sqlite3.connect(
                readonly_sqlite_uri(self.db_path),
                uri=True,
                timeout=30.0,
                isolation_level=None,
                check_same_thread=False,
            )
            connection.row_factory = sqlite3.Row
            connection.execute("PRAGMA query_only = ON")
            connection.execute("PRAGMA busy_timeout = 30000")
            return connection
        connection = sqlite3.connect(str(self.db_path), timeout=30.0, isolation_level=None)
        connection.row_factory = sqlite3.Row
        connection.execute("PRAGMA foreign_keys = ON")
        connection.execute("PRAGMA busy_timeout = 30000")
        return connection

    def _initialize(self):
        connection = self.connect()
        try:
            connection.executescript(SCHEMA)
            self._migrate_model_tasks(connection)
        finally:
            connection.close()

    @staticmethod
    def _migrate_model_tasks(connection):
        """仅对 model_tasks 做轻量列/索引迁移，兼容历史库。"""
        columns = {
            row[1]
            for row in connection.execute("PRAGMA table_info(model_tasks)").fetchall()
        }
        if "idempotency_key" not in columns:
            connection.execute(
                "ALTER TABLE model_tasks ADD COLUMN idempotency_key TEXT"
            )
        if "request_digest" not in columns:
            connection.execute(
                "ALTER TABLE model_tasks ADD COLUMN request_digest TEXT"
            )
        connection.execute(
            "CREATE INDEX IF NOT EXISTS idx_model_tasks_idempotency "
            "ON model_tasks(idempotency_key, state)"
        )
        connection.execute(
            "CREATE INDEX IF NOT EXISTS idx_model_tasks_lookup "
            "ON model_tasks(case_id, idempotency_key, request_digest, state)"
        )
        try:
            connection.execute(
                "CREATE UNIQUE INDEX IF NOT EXISTS "
                "idx_model_tasks_running_idempotency "
                "ON model_tasks(idempotency_key) "
                "WHERE state = 'running' AND idempotency_key IS NOT NULL"
            )
        except sqlite3.IntegrityError:
            # 历史库里若已存在同键 running 冲突数据，不因迁移阻断启动；
            # 随后的启动恢复会把 running 记录标为未知结果。
            pass

    @contextmanager
    def transaction(self):
        if self.read_only:
            raise RuntimeError("只读查询连接不允许开启写事务")
        connection = self.connect()
        try:
            connection.execute("BEGIN IMMEDIATE")
            yield connection
            connection.execute("COMMIT")
        except Exception:
            try:
                connection.execute("ROLLBACK")
            except Exception:
                pass
            raise
        finally:
            connection.close()

    @contextmanager
    def reader(self):
        connection = self.connect()
        try:
            yield connection
        finally:
            connection.close()

    @staticmethod
    def next_id(connection, prefix):
        row = connection.execute(
            "SELECT value FROM sequences WHERE name = ?", (prefix,)
        ).fetchone()
        if row is None:
            value = 1
            connection.execute(
                "INSERT INTO sequences(name, value) VALUES (?, ?)", (prefix, value)
            )
        else:
            value = int(row["value"]) + 1
            connection.execute(
                "UPDATE sequences SET value = ? WHERE name = ?", (value, prefix)
            )
        return "%s-%06d" % (prefix, value)
