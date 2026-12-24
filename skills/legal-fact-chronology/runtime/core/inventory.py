"""Read-only revision and case inventories, adapted from A and B for the v2 schema."""
import json
import re
from pathlib import Path


def _read(path):
    if path.is_symlink() or not path.is_file():
        raise ValueError(f"缺失或链接文件 {path.name}")
    return json.loads(path.read_text(encoding="utf-8"))


def material_summary(revision: Path) -> dict:
    materials = _read(revision / "materials.json")
    routes = _read(revision / "routes.json")
    route_map = {r["material_id"]: r for r in routes}
    if (len(route_map) != len(routes) or len(routes) != len(materials)
            or set(route_map) != {m["material_id"] for m in materials}):
        raise ValueError("材料与路由不匹配")
    files, tasks, exceptions = [], [], []
    for m in materials:
        mid = m["material_id"]
        route = route_map[mid]
        files.append(dict(material_id=mid, name=m["name"], status=m["processing_status"],
                          route=route["route"], verification=m.get("verification_status"),
                          hidden_sheets=route.get("hidden_sheets", [])))
        if m.get("exception"):
            exceptions.append({"material_id": mid, "code": m["exception"]["code"]})
        for item in m.get("processing_items", []):
            if item["status"] != "completed":
                tasks.append({"material_id": mid, **{k: item[k] for k in
                              ("item_id", "kind", "page", "source_part", "status") if k in item}})
    return {"file_count": len(files), "files": files, "verification_tasks": tasks,
            "exceptions": exceptions}


def batch_summary(case_root: Path) -> list[dict]:
    result = []
    for item in _read(case_root / "案件索引.json")["batches"]:
        folder = item["folder"]
        if not folder.startswith("输入案件事实-") or Path(folder).name != folder:
            raise ValueError("批次目录名错误")
        root = case_root / folder
        work = root / "work"
        revisions = work / "revisions"
        if any(p.is_symlink() for p in (root, work, revisions)):
            raise ValueError("批次路径不能为符号链接")
        record = _read(work / "batch.json")
        current = record.get("current_revision_id")
        pending = []
        for rev in sorted(revisions.glob("r*")):
            if rev.is_symlink() or not re.fullmatch(r"r\d{6}", rev.name) or rev.name == current:
                continue
            manifest = _read(rev / "manifest.json")
            if not manifest.get("finalized") and manifest.get("revision_status") != "abandoned":
                pending.append(rev.name)
        excluded = record.get("merge_status") == "excluded"
        result.append({"batch": folder, "current_revision_id": current, "sealed": record["sealed"],
                       "excluded": excluded, "exclusion_reason": record.get("exclusion_reason") if excluded else None,
                       "pending_candidate_revision_ids": pending})
    return result
