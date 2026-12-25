"""Read inventories and export current sealed revisions without changing their projection."""
from __future__ import annotations
import argparse
from collections import Counter, defaultdict
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "runtime"))
sys.path.insert(0, str(ROOT / "scripts"))
from tables import fill_tables, require, row
from core.case_runtime import batch_dir, case_info, revision_dir
from core.fact_runtime import (_aggregate_case, _merge_revision, validate_report_projection,
                               verify_revision_integrity)
from core.inventory import batch_summary, material_summary
from core.store import read_json, read_jsonl


def checked(root, folder=None):
    area = batch_dir(root, folder) if folder else root / "案件汇总"
    current = read_json(area / ("work" if folder else ".") / "current.json", {})
    require(current.get("status") in {"ready", "partial"}, "无有效当前版本，请先复核定稿或重新汇总")
    rid = current["revision_id"]
    rev = revision_dir(root, folder, rid) if folder else _merge_revision(root, rid)
    scope = "batch" if folder else "case_merge"
    errors = verify_revision_integrity(root, rev, current, scope)
    require(not errors, "；".join(errors[:5]))
    return rev, current


def projection(root, folder=None):
    rev, current = checked(root, folder)
    snapshot = current.copy()
    role_sources = defaultdict(list)
    if folder:
        batches = [(folder, rev, {})]
        people = read_json(rev / "persons.json")
        facts = read_jsonl(rev / "facts.jsonl")
    else:
        batches = []
        mappings = {(p["batch_id"], p["source_person_id"]): p["case_person_id"]
                    for p in read_json(rev / "person_map.json")}
        records = read_json(rev / "source_batches.json")
        inventory = batch_summary(root)
        require({b["batch"] for b in inventory} == {s["batch_folder"] for s in records},
                "批次集合已变化，请重新汇总")
        for s in records:
            if not s["included"]:
                continue
            batch = s["batch_folder"]
            source, ptr = checked(root, batch)
            require(s["revision_digest"] == ptr["revision_digest"] and s["revision_id"] == source.name,
                    "来源批次版本已变化")
            batches.append((batch, source, {pid: cp for (bid, pid), cp in mappings.items()
                                            if bid == s["batch_id"]}))
        people, facts, _ = _aggregate_case(root, rev)
    report = rev / (f"{folder}-案情大事记.md" if folder else "全案案情大事记.md")
    errors = validate_report_projection(rev, report, "batch" if folder else "case_merge", root)
    require(not errors, "；".join(errors[:5]))
    for batch, source, mapping in batches:
        names = {m["material_id"]: m["name"] for m in read_json(source / "materials.json")}
        refs = {q["excerpt_id"]: names[q["material_id"]] + "，" + q["locator"]
                for q in read_jsonl(source / "excerpts.jsonl")}
        for person in read_json(source / "persons.json"):
            pid = person["person_id"]
            key = pid if folder else mapping[pid]
            for item in person.get("roles", []) + person.get("name_variants", []):
                for q in item.get("source_excerpt_ids", []):
                    role_sources[key].append(("" if folder else batch + "／") + refs[q])
    notes = [l for l in report.read_text(encoding="utf-8").splitlines() if l.startswith("> ")]
    if current["status"] == "partial":
        notes.insert(0, "> 本版仍有待核或未纳入内容。")
    events = read_json(rev / "chronology.json")["events"]
    require(events, "尚无可展示事件，不能生成完整两表")
    by_id = {f["fact_id"]: f for f in facts}
    persons = {p["person_id"]: p for p in people if p.get("identity_status") != "retracted"}
    counts = Counter(p["display_name"] for p in persons.values())
    labels = {k: p["display_name"] + (f"（{k}，同名待分辨）" if counts[p["display_name"]] > 1 else "")
              for k, p in persons.items()}
    actions = defaultdict(list)
    erows, prows = [], []
    for event in events:
        members = [by_id[k] for k in event["fact_ids"]]
        who = list(dict.fromkeys(k for f in members for k in f.get("person_ids", [])))
        require(all(k in labels for k in who), "事件含无效人物映射")
        when, statement = event["time_text"], event["statement"]
        sources = event["sources"]
        require(sources and any(s != "来源文本／原件待核" for s in sources), "事件缺少来源")
        for k in who:
            for f in members:
                if k in f.get("person_ids", []) and f.get("presentation", "timeline") == "timeline":
                    stamp = f.get("time_text") or when
                    action = f["statement"]
                    actions[k].append(action if stamp in action else stamp + " " + action)
            role_sources[k].extend(sources)
        title = "、".join(labels[k] for k in who) or "主体待核"
        kind = "陈述" if all(f.get("proof_scope") == "statement_made" for f in members) else "相关记录"
        # Preserve the entire assertion, including negations and status qualifiers.
        short = statement.rstrip("。")
        if short.startswith("材料载明，") and kind != "陈述":
            short = "材料载明，" + short[len("材料载明，"):].replace("于" + when, "", 1)
        elif kind == "陈述":
            for k in who:
                speaker = labels[k]
                prefix = speaker + "于" + when + "称，其"
                if short.startswith(prefix):
                    short = speaker + "称" + short[len(prefix):]
                    break
        if len(short) <= 32 and not any(counts[persons[k]["display_name"]] > 1 for k in who):
            title = short
        else:
            title = title + "的" + kind
        erows.append(row(when, title, statement, "；".join(sources)))
    for k, p in persons.items():
        roles = [r["value"] for r in p.get("roles", [])]
        aliases = [a["value"] for a in p.get("name_variants", []) if a["value"] != p["display_name"]]
        if aliases:
            roles.append("原称呼 " + "、".join(dict.fromkeys(aliases)))
        if p.get("identity_status") == "unresolved":
            roles.append("身份对应待核")
        roles.extend(map(str, p.get("pending", [])))
        require(role_sources[k], f"{k} 缺少身份及行动出处，请回核底稿")
        prows.append(row(labels[k], "；".join(dict.fromkeys(roles)) or "关系待核",
                         "\n".join(dict.fromkeys(actions[k])) or "未见独立可展示行动",
                         "；".join(dict.fromkeys(role_sources[k]))))
    require(prows, "尚无可展示人物，不能生成完整两表")
    result = fill_tables(prows, erows)
    if notes:
        result += "\n" + "\n".join(notes) + "\n"
    ptr = batch_dir(root, folder) / "work" if folder else root / "案件汇总"
    require(read_json(ptr / "current.json") == snapshot, "处理期间当前版本已变化，请重新导出")
    return result


def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest="cmd", required=True)
    for name in ("batches", "materials", "export"):
        cmd = sub.add_parser(name)
        cmd.add_argument("--case-root", type=Path, required=True)
        if name != "batches":
            cmd.add_argument("--batch", required=name == "materials")
        if name == "materials":
            cmd.add_argument("--revision", required=True)
        if name == "export":
            cmd.add_argument("--out", required=True, type=Path)
    a = parser.parse_args()
    root = a.case_root.resolve()
    case_info(root)
    if a.cmd == "export":
        dest = a.out.resolve()
        require(not dest.is_relative_to(root) and not dest.is_relative_to(ROOT),
                "导出副本请放在案库与技能目录之外")
        result = projection(root, a.batch)
        with dest.open("x", encoding="utf-8") as target:
            target.write(result)
        print(dest)
    else:
        data = batch_summary(root) if a.cmd == "batches" else material_summary(
            revision_dir(root, a.batch, a.revision))
        print(json.dumps(data, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    try:
        main()
    except (OSError, KeyError, ValueError, TypeError) as exc:
        sys.exit(f"无法完成 {exc}")
