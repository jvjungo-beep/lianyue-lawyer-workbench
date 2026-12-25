#!/usr/bin/env python3
import argparse
import json
from pathlib import Path
import sys
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from core.case_runtime import import_effective_text, prepare_batch, revision_dir
from core.fact_runtime import (REVIEW_CONFIRMATION, finalize_batch, record_content_review,
                               render_batch_revision)
from core.semantic_runtime import (generate_draft_template, generate_semantic_tasks,
                                   import_semantic_draft, preflight_semantic_draft, review_relation)


def main():
    p = argparse.ArgumentParser(description="批次事实流程")
    sub = p.add_subparsers(dest="cmd", required=True)
    for name in ("prepare", "render", "review", "finalize"):
        x = sub.add_parser(name)
        x.add_argument("--case-root", required=True)
        x.add_argument("--batch", required=True)
        if name != "prepare":
            x.add_argument("--revision", required=True)
        if name == "review":
            x.add_argument("--reviewer", required=True)
            x.add_argument("--confirmation", required=True, help=f"必须完整填写：{REVIEW_CONFIRMATION}")
            x.add_argument("--notes", default="")
            x.add_argument("--defects", help="可选：结构化语义缺陷 JSON 数组文件")
            x.add_argument("--block-results", required=True, help="逐块复核结果 JSON 数组文件")
    x = sub.add_parser("import-text")
    for arg in ("--case-root", "--batch", "--revision", "--material", "--text"):
        x.add_argument(arg, required=True)
    x.add_argument("--verification")
    x.add_argument("--raw-ocr")
    x.add_argument("--correction-ledger")
    x = sub.add_parser("semantic-tasks")
    x.add_argument("--revision", required=True)
    x = sub.add_parser("draft-template")
    x.add_argument("--revision", required=True)
    x.add_argument("--task", required=True)
    x.add_argument("--output", required=True)
    x = sub.add_parser("draft-preflight")
    x.add_argument("--revision", required=True)
    x.add_argument("--draft", required=True)
    x = sub.add_parser("import-semantic-draft")
    x.add_argument("--revision", required=True)
    x.add_argument("--draft", required=True)
    x = sub.add_parser("review-relation")
    for arg in ("--case-root", "--batch", "--revision", "--relation", "--decision",
                "--reviewer", "--basis"):
        x.add_argument(arg, required=True)
    a = p.parse_args()
    root = Path(a.case_root) if hasattr(a, "case_root") else None
    if a.cmd == "prepare":
        result = {"revision": prepare_batch(root, a.batch)}
    elif a.cmd == "import-text":
        import_effective_text(root, a.batch, a.revision, a.material, Path(a.text),
                              Path(a.verification) if a.verification else None,
                              Path(a.raw_ocr) if a.raw_ocr else None,
                              Path(a.correction_ledger) if a.correction_ledger else None)
        result = {"imported": True, "revision": a.revision, "material": a.material}
    elif a.cmd == "semantic-tasks":
        result = {"tasks": str(generate_semantic_tasks(Path(a.revision)))}
    elif a.cmd == "draft-template":
        result = {"template": str(generate_draft_template(Path(a.revision), a.task, Path(a.output)))}
    elif a.cmd == "draft-preflight":
        result = preflight_semantic_draft(Path(a.revision), Path(a.draft))
    elif a.cmd == "import-semantic-draft":
        result = import_semantic_draft(Path(a.revision), Path(a.draft))
    elif a.cmd == "review-relation":
        revision = revision_dir(root, a.batch, a.revision)
        result = review_relation(revision, a.relation, a.decision, a.reviewer, a.basis)
    elif a.cmd == "render":
        result = {"report": render_batch_revision(root, a.batch, a.revision)[0].as_posix()}
    elif a.cmd == "review":
        revision = revision_dir(root, a.batch, a.revision)
        defects = json.loads(Path(a.defects).read_text(encoding="utf-8")) if a.defects else []
        block_results = json.loads(Path(a.block_results).read_text(encoding="utf-8"))
        if not isinstance(block_results, list) or not block_results:
            raise ValueError("批次语义复核必须提供非空的逐块复核结果 JSON 数组")
        result = record_content_review(revision, a.reviewer, a.confirmation, "batch", a.notes,
                                       defects, block_results)
    else:
        result = finalize_batch(root, a.batch, a.revision)
    print(json.dumps({"status": "success", "data": result}, ensure_ascii=False, default=str))
    return 0


def run() -> int:
    try:
        return main()
    except ValueError as exc:
        code, exit_code, message = "E_VALIDATION", 1, str(exc)
    except ImportError as exc:
        code, exit_code, message = "E_DEPENDENCY", 3, str(exc)
    except OSError as exc:
        code, exit_code, message = "E_STORAGE", 5, str(exc)
    except Exception as exc:
        code, exit_code, message = "E_INTERNAL", 70, str(exc)
    print(json.dumps({"status": "error", "errors": [{"error_code": code, "message": message}]},
                     ensure_ascii=False))
    return exit_code


if __name__ == "__main__":
    raise SystemExit(run())
