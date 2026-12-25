"""Atomic, hashed JSON and JSONL storage."""
from __future__ import annotations

import errno
import hashlib
import json
import os
import threading
import time
import uuid
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path


_LOCKS = {}
_LOCKS_GUARD = threading.Lock()
_LOCK_BUSY_ERRNOS = {
    errno.EACCES,
    errno.EAGAIN,
    errno.EDEADLK,
    getattr(errno, "EWOULDBLOCK", errno.EAGAIN),
}


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with Path(path).open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def canonical_digest(value) -> str:
    data = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return sha256_bytes(data)


def atomic_bytes(path: Path, data: bytes) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL
    if hasattr(os, "O_BINARY"):
        flags |= os.O_BINARY
    tmp = None
    fd = None
    for _ in range(100):
        candidate = path.parent / f".{path.name}.{uuid.uuid4().hex[:8]}.tmp"
        try:
            fd = os.open(candidate, flags, 0o600)
        except FileExistsError:
            continue
        tmp = candidate
        break
    if tmp is None or fd is None:
        raise FileExistsError(f"无法创建原子写入临时文件: {path}")
    try:
        with os.fdopen(fd, "wb") as f:
            fd = None
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
        tmp = None
    finally:
        if fd is not None:
            os.close(fd)
        if tmp is not None and tmp.exists():
            try:
                tmp.unlink()
            except OSError:
                pass


def atomic_text(path: Path, text: str) -> None:
    atomic_bytes(Path(path), text.encode("utf-8"))


def write_json(path: Path, value) -> None:
    atomic_text(Path(path), json.dumps(value, ensure_ascii=False, indent=2) + "\n")


def read_json(path: Path, default=None):
    p = Path(path)
    if not p.exists():
        return default
    return json.loads(p.read_text(encoding="utf-8"))


def write_jsonl(path: Path, rows) -> None:
    text = "".join(json.dumps(row, ensure_ascii=False, sort_keys=True) + "\n" for row in rows)
    atomic_text(Path(path), text)


def read_jsonl(path: Path, default=None):
    p = Path(path)
    if not p.exists():
        return [] if default is None else default
    rows = []
    for line_no, line in enumerate(p.read_text(encoding="utf-8").splitlines(), 1):
        if line.strip():
            try:
                rows.append(json.loads(line))
            except json.JSONDecodeError as exc:
                raise ValueError(f"{p}:{line_no}: JSONL 格式错误") from exc
    return rows


def _lock_windows(file, timeout: float | None = None) -> bool:
    import msvcrt

    file.seek(0, os.SEEK_END)
    if file.tell() == 0:
        file.write(b"\0")
        file.flush()
    deadline = None if timeout is None else time.monotonic() + max(0.0, timeout)
    while True:
        try:
            file.seek(0)
            msvcrt.locking(file.fileno(), msvcrt.LK_NBLCK, 1)
            return True
        except OSError as exc:
            if exc.errno not in _LOCK_BUSY_ERRNOS:
                raise
            if deadline is not None and time.monotonic() >= deadline:
                return False
            sleep_for = 0.05 if deadline is None else min(0.05, max(0.0, deadline - time.monotonic()))
            time.sleep(sleep_for)


def _unlock_windows(file) -> None:
    import msvcrt

    file.seek(0)
    msvcrt.locking(file.fileno(), msvcrt.LK_UNLCK, 1)


def _lock_posix(file, timeout: float | None = None) -> bool:
    import fcntl

    if timeout is None:
        while True:
            try:
                fcntl.flock(file.fileno(), fcntl.LOCK_EX)
                return True
            except InterruptedError:
                continue
    deadline = time.monotonic() + max(0.0, timeout)
    while True:
        try:
            fcntl.flock(file.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
            return True
        except InterruptedError:
            continue
        except OSError as exc:
            if exc.errno not in _LOCK_BUSY_ERRNOS:
                raise
            if time.monotonic() >= deadline:
                return False
            time.sleep(min(0.02, max(0.0, deadline - time.monotonic())))


@contextmanager
def file_lock(path: Path, timeout: float | None = None):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    key = str(path.resolve())
    with _LOCKS_GUARD:
        thread_lock = _LOCKS.setdefault(key, threading.Lock())
    deadline = None if timeout is None else time.monotonic() + max(0.0, timeout)
    if deadline is None:
        acquired = thread_lock.acquire()
    else:
        acquired = thread_lock.acquire(timeout=max(0.0, deadline - time.monotonic()))
    if not acquired:
        raise TimeoutError(f"等待文件锁超时: {path}")
    try:
        with path.open("a+b") as f:
            remaining = None if deadline is None else max(0.0, deadline - time.monotonic())
            locked = _lock_windows(f, remaining) if os.name == "nt" else _lock_posix(f, remaining)
            if not locked:
                raise TimeoutError(f"等待文件锁超时: {path}")
            try:
                yield
            finally:
                if os.name == "nt":
                    _unlock_windows(f)
                else:
                    import fcntl
                    fcntl.flock(f.fileno(), fcntl.LOCK_UN)
    finally:
        thread_lock.release()


def _now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def _case_path(case_root: Path, value: str, label: str) -> Path:
    if not isinstance(value, str) or not value:
        raise ValueError(f"事务记录缺少{label}")
    relative = Path(value)
    if relative.is_absolute() or ".." in relative.parts:
        raise ValueError(f"事务记录{label}越界: {value}")
    target = (case_root / relative).resolve()
    try:
        target.relative_to(case_root)
    except ValueError as exc:
        raise ValueError(f"事务记录{label}越界: {value}") from exc
    return target


def _result_digests(case_root: Path, entries: list[dict]) -> dict[str, str | None]:
    digests: dict[str, str | None] = {}
    for entry in entries:
        target = _case_path(case_root, entry.get("path"), "目标路径")
        digests[entry["path"]] = sha256_file(target) if target.is_file() else None
    return digests


def _restore_transaction(case_root: Path, record: dict) -> None:
    case_root = Path(case_root).resolve()
    entries = record.get("files", [])
    if not isinstance(entries, list):
        raise ValueError("事务记录 files 必须是数组")
    plans = []
    for entry in entries:
        if not isinstance(entry, dict):
            raise ValueError("事务记录文件项格式错误")
        target = _case_path(case_root, entry.get("path"), "目标路径")
        existed = bool(entry.get("existed"))
        backup = None
        if existed:
            backup = _case_path(case_root, entry.get("backup"), "备份路径")
            if not backup.is_file():
                raise ValueError(f"事务备份缺失: {entry.get('backup')}")
            expected = entry.get("sha256")
            if expected and sha256_file(backup) != expected:
                raise ValueError(f"事务备份摘要不一致: {entry.get('backup')}")
        plans.append((target, existed, backup))
    for target, existed, backup in plans:
        if existed:
            atomic_bytes(target, backup.read_bytes())
        elif target.exists():
            target.unlink()


@contextmanager
def file_transaction(case_root: Path, work_root: Path, operation: str, paths):
    case_root = Path(case_root).resolve()
    work_root = Path(work_root).resolve()
    try:
        work_root.relative_to(case_root)
    except ValueError as exc:
        raise ValueError(f"事务工作目录越界: {work_root}") from exc
    transaction_id = "TX" + uuid.uuid4().hex[:12].upper()
    directory = work_root / "transactions" / transaction_id
    backup_root = directory / "before"
    backup_root.mkdir(parents=True)
    entries = []
    seen = set()
    for value in paths:
        path = Path(value).resolve()
        if path in seen:
            continue
        seen.add(path)
        relative = path.relative_to(case_root).as_posix()
        backup = backup_root / f"{len(entries):04d}.bak"
        existed = path.exists()
        if existed:
            atomic_bytes(backup, path.read_bytes())
        entries.append({"path": relative, "backup": backup.relative_to(case_root).as_posix(),
                        "existed": existed, "sha256": sha256_file(path) if existed else None})
    journal = directory / "transaction.json"
    record = {"contract_version": "fact-chronology-2.0", "transaction_id": transaction_id,
              "operation": operation, "status": "prepared", "created_at": _now_iso(),
              "planned_writes": [entry["path"] for entry in entries],
              "expected_parent_digests": {entry["path"]: entry["sha256"] for entry in entries},
              "files": entries}
    write_json(journal, record)
    try:
        yield {"transaction_id": transaction_id, "journal": journal}
    except Exception as exc:
        _restore_transaction(case_root, record)
        digests = _result_digests(case_root, entries)
        record.update({"status": "rolled_back", "error": str(exc), "finished_at": _now_iso(),
                       "result_digests": digests, "result_digest": canonical_digest(digests)})
        write_json(journal, record)
        raise
    else:
        digests = _result_digests(case_root, entries)
        record.update({"status": "committed", "finished_at": _now_iso(),
                       "result_digests": digests, "result_digest": canonical_digest(digests)})
        write_json(journal, record)


def _transaction_lock_path(case_root: Path, root: Path) -> Path:
    merge_root = case_root / "案件汇总" / "transactions"
    if root.resolve() == merge_root.resolve():
        return case_root / "案件汇总" / "merge.lock"
    return root.parent / "batch.lock"


def recover_transactions(case_root: Path) -> list[dict]:
    case_root = Path(case_root).resolve()
    roots = [case_root / "案件汇总" / "transactions"]
    roots.extend(sorted(case_root.glob("输入案件事实-*/work/transactions")))
    recovered = []
    for root in roots:
        if not root.is_dir():
            continue
        lock_path = _transaction_lock_path(case_root, root)
        try:
            with file_lock(lock_path, timeout=0):
                for journal in sorted(root.glob("TX*/transaction.json")):
                    record = read_json(journal, {})
                    if record.get("status") != "prepared":
                        continue
                    _restore_transaction(case_root, record)
                    digests = _result_digests(case_root, record.get("files", []))
                    record.update({"status": "recovered", "recovered_at": _now_iso(),
                                   "result_digests": digests,
                                   "result_digest": canonical_digest(digests)})
                    write_json(journal, record)
                    recovered.append({"transaction_id": record.get("transaction_id"),
                                      "operation": record.get("operation"), "status": "recovered"})
        except TimeoutError:
            continue
    return recovered
