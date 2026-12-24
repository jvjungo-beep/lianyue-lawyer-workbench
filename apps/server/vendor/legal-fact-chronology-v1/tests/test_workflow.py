from __future__ import annotations

import base64
import importlib.util
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

SKILL_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SKILL_ROOT))

from core.case_runtime import (  # noqa: E402
    batch_dir,
    batch_status,
    case_index,
    check_case_tree,
    create_batch,
    create_case,
    import_effective_text,
    prepare_batch,
)
from core.case_runtime import revision_dir  # noqa: E402
from core.fact_runtime import (  # noqa: E402
    REVIEW_CONFIRMATION,
    batch_projection,
    finalize_batch,
    finalize_case_merge,
    prepare_case_merge,
    record_content_review,
    render_batch_revision,
    render_records,
    validate_report_projection,
    validate_report_text,
    validate_revision,
    verify_revision_integrity,
)
from core.store import read_json, read_jsonl, sha256_file, write_json, write_jsonl  # noqa: E402

CONTRACT_TEXT = "2025年1月1日，甲方周某与乙方李某签订租赁合同。"
SIGN_FACT = "材料载明，周某与李某于2025年1月1日签订租赁合同。"
PAID_TEXT = "2025年2月10日，李某称其已支付2025年1月租金。"
UNPAID_TEXT = "2025年2月10日，周某称其未收到2025年1月租金。"


def _write_jsonl(path: Path, rows: list[dict]) -> None:
    write_jsonl(path, rows)


def _persons(qids=("Q000001",)) -> list[dict]:
    return [
        {
            "person_id": "P0001",
            "display_name": "周某",
            "person_type": "natural",
            "name_variants": [{"value": "甲方周某", "source_excerpt_ids": ["Q000001"]}],
            "roles": [{"value": "材料载明的甲方", "source_excerpt_ids": ["Q000001"]}],
            "identity_status": "active",
            "pending": [],
            "revision_log": [],
        },
        {
            "person_id": "P0002",
            "display_name": "李某",
            "person_type": "natural",
            "name_variants": [{"value": "乙方李某", "source_excerpt_ids": ["Q000001"]}],
            "roles": [{"value": "材料载明的乙方", "source_excerpt_ids": ["Q000001"]}],
            "identity_status": "active",
            "pending": [],
            "revision_log": [],
        },
    ]


def populate_single(case: Path, batch: str, revision_id: str, material_id: str | None = None,
                    original_checked: bool = False) -> None:
    revision = revision_dir(case, batch, revision_id)
    materials = read_json(revision / "materials.json", [])
    if material_id is None:
        material = next(m for m in materials if m.get("effective_text"))
    else:
        material = next(m for m in materials if m["material_id"] == material_id)
    blocks = read_jsonl(revision / "blocks.jsonl", [])
    block = next(b for b in blocks if b["material_id"] == material["material_id"])
    verification = "original_checked" if original_checked else "text_read"
    excerpt = {
        "excerpt_id": "Q000001",
        "material_id": material["material_id"],
        "block_ids": [block["block_id"]],
        "locator": "第1行",
        "literal_text": CONTRACT_TEXT,
        "carrier_digest": material["effective_text_digest"],
        "verification_status": verification,
        "verification_ref": material.get("verification_ref"),
        "fact_ids": ["F000001"],
    }
    fact = {
        "fact_id": "F000001",
        "statement": SIGN_FACT,
        "person_ids": ["P0001", "P0002"],
        "block_ids": [block["block_id"]],
        "time_text": "2025年1月1日",
        "sort_time": "2025-01-01T00:00:00+08:00",
        "time_precision": "exact",
        "evidence_form": "documentary",
        "content_nature": "bilateral_record",
        "proof_scope": "document_formed",
        "source_excerpt_ids": ["Q000001"],
        "material_ids": [material["material_id"]],
        "reading_status": verification,
        "dispute_status": "uncontested_record",
        "lifecycle_status": "active",
        "revision_log": [],
    }
    _write_jsonl(revision / "excerpts.jsonl", [excerpt])
    _write_jsonl(revision / "facts.jsonl", [fact])
    _write_jsonl(revision / "relations.jsonl", [])
    write_json(revision / "persons.json", _persons())
    coverage = read_json(revision / "coverage.json", {"entries": []})
    for entry in coverage["entries"]:
        if entry["block_id"] == block["block_id"]:
            entry.update({"status": "extracted", "fact_ids": ["F000001"], "reason": "已提取签约事实"})
    write_json(revision / "coverage.json", coverage)


def populate_second(case: Path, batch: str, revision_id: str) -> None:
    revision = revision_dir(case, batch, revision_id)
    materials = read_json(revision / "materials.json", [])
    mm = {m["name"]: m for m in materials}
    blocks = read_jsonl(revision / "blocks.jsonl", [])
    bm = {b["material_id"]: b for b in blocks}
    contract, note = mm["合同摘录.txt"], mm["补充说明.md"]
    excerpts = [
        {"excerpt_id": "Q000001", "material_id": contract["material_id"],
         "block_ids": [bm[contract["material_id"]]["block_id"]], "locator": "第1行",
         "literal_text": CONTRACT_TEXT, "carrier_digest": contract["effective_text_digest"],
         "verification_status": "text_read", "verification_ref": None, "fact_ids": ["F000001"]},
        {"excerpt_id": "Q000002", "material_id": note["material_id"],
         "block_ids": [bm[note["material_id"]]["block_id"]], "locator": "第1行",
         "literal_text": PAID_TEXT, "carrier_digest": note["effective_text_digest"],
         "verification_status": "text_read", "verification_ref": None, "fact_ids": ["F000002"]},
        {"excerpt_id": "Q000003", "material_id": note["material_id"],
         "block_ids": [bm[note["material_id"]]["block_id"]], "locator": "第2行",
         "literal_text": UNPAID_TEXT, "carrier_digest": note["effective_text_digest"],
         "verification_status": "text_read", "verification_ref": None, "fact_ids": ["F000003"]},
    ]
    common = {
        "sort_time": "2025-02-10T00:00:00+08:00", "time_precision": "exact",
        "evidence_form": "party_statement", "content_nature": "unilateral_assertion",
        "proof_scope": "statement_made", "reading_status": "text_read",
        "dispute_status": "contested", "lifecycle_status": "active", "revision_log": [],
    }
    facts = [
        {"fact_id": "F000001", "statement": SIGN_FACT, "person_ids": ["P0001", "P0002"],
         "block_ids": [bm[contract["material_id"]]["block_id"]], "time_text": "2025年1月1日",
         "sort_time": "2025-01-01T00:00:00+08:00", "time_precision": "exact",
         "evidence_form": "documentary", "content_nature": "bilateral_record",
         "proof_scope": "document_formed", "source_excerpt_ids": ["Q000001"],
         "material_ids": [contract["material_id"]], "reading_status": "text_read",
         "dispute_status": "uncontested_record", "lifecycle_status": "active", "revision_log": []},
        dict(common, fact_id="F000002", statement="李某于2025年2月10日称，其已支付2025年1月租金。",
             person_ids=["P0002"], block_ids=[bm[note["material_id"]]["block_id"]],
             time_text="2025年2月10日", source_excerpt_ids=["Q000002"], material_ids=[note["material_id"]]),
        dict(common, fact_id="F000003", statement="周某于2025年2月10日称，其未收到2025年1月租金。",
             person_ids=["P0001"], block_ids=[bm[note["material_id"]]["block_id"]],
             time_text="2025年2月10日", source_excerpt_ids=["Q000003"], material_ids=[note["material_id"]]),
    ]
    relations = [{"relation_id": "R000001", "relation_type": "contradicts", "from_type": "fact",
                  "from_id": "F000002", "to_type": "fact", "to_id": "F000003",
                  "basis": "双方就是否收到2025年1月租金作出相反陈述", "review_status": "confirmed"}]
    _write_jsonl(revision / "excerpts.jsonl", excerpts)
    _write_jsonl(revision / "facts.jsonl", facts)
    _write_jsonl(revision / "relations.jsonl", relations)
    write_json(revision / "persons.json", _persons())
    coverage = read_json(revision / "coverage.json", {"entries": []})
    for entry in coverage["entries"]:
        if entry["material_id"] == contract["material_id"]:
            entry.update({"status": "extracted", "fact_ids": ["F000001"], "reason": "已提取签约事实"})
        elif entry["material_id"] == note["material_id"]:
            entry.update({"status": "extracted", "fact_ids": ["F000002", "F000003"], "reason": "已提取双方陈述"})
    write_json(revision / "coverage.json", coverage)


def publish_batch(case: Path, batch: str, revision_id: str) -> dict:
    render_batch_revision(case, batch, revision_id)
    revision = revision_dir(case, batch, revision_id)
    record_content_review(revision, "测试语义复核员", REVIEW_CONFIRMATION, "batch")
    return finalize_batch(case, batch, revision_id)


def publish_case(case: Path, revision_id: str) -> dict:
    from core.fact_runtime import _merge_revision, _render_case_candidate
    revision = _merge_revision(case, revision_id)
    _render_case_candidate(case, revision)
    record_content_review(revision, "测试语义复核员", REVIEW_CONFIRMATION, "case_merge")
    return finalize_case_merge(case, revision_id)


class FactChronologyTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(prefix="lcfc-tests-")
        self.library = Path(self.tmp.name) / "案件库"

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def new_case(self, name="测试租赁案") -> Path:
        return create_case(self.library, name)

    def new_text_batch(self, case: Path, text=CONTRACT_TEXT) -> tuple[str, str]:
        root = create_batch(case)
        (root / "input" / "原件" / "合同摘录.txt").write_text(text, encoding="utf-8")
        return root.name, prepare_batch(case, root.name)

    def test_full_batch_and_case_merge_workflow(self) -> None:
        case = self.new_case()
        b1, r1 = self.new_text_batch(case)
        populate_single(case, b1, r1)
        first = publish_batch(case, b1, r1)
        self.assertEqual(first["status"], "ready")
        c1 = prepare_case_merge(case)
        publish_case(case, c1)

        b2_path = create_batch(case)
        b2 = b2_path.name
        self.assertTrue(b2.endswith("-02"))
        shutil.copyfile(batch_dir(case, b1) / "input" / "原件" / "合同摘录.txt",
                        b2_path / "input" / "原件" / "合同摘录.txt")
        (b2_path / "input" / "补充说明.md").write_text(PAID_TEXT + "\n" + UNPAID_TEXT, encoding="utf-8")
        r2 = prepare_batch(case, b2)
        populate_second(case, b2, r2)
        publish_batch(case, b2, r2)
        self.assertEqual(read_json(case / "案件汇总" / "current.json")["status"], "stale")
        first_report = (batch_dir(case, b1) / "output" / f"{b1}-案情大事记.md").read_text(encoding="utf-8")
        self.assertIn(SIGN_FACT, first_report)
        self.assertTrue((batch_dir(case, b1) / "output" / f"{b1}-案情大事记.md").is_file())
        self.assertTrue((batch_dir(case, b2) / "output" / f"{b2}-案情大事记.md").is_file())

        c2 = prepare_case_merge(case)
        cross = read_jsonl(case / "案件汇总" / "revisions" / c2 / "cross_batch_relations.jsonl", [])
        self.assertEqual(len(cross), 1)
        self.assertEqual(cross[0]["review_status"], "confirmed")
        publish_case(case, c2)
        report = (case / "案件汇总" / "output" / "全案案情大事记.md").read_text(encoding="utf-8")
        people = report.split("## 一、人物表", 1)[1].split("## 二、案情大事记", 1)[0]
        self.assertEqual(people.count("| 周某 |"), 2)
        self.assertEqual(people.count("| 李某 |"), 2)

        c3 = prepare_case_merge(case)
        revision = case / "案件汇总" / "revisions" / c3
        person_map = read_json(revision / "person_map.json", [])
        first_batch = person_map[0]["batch_id"]
        first = {p["source_person_id"]: p["case_person_id"] for p in person_map if p["batch_id"] == first_batch}
        for person in person_map:
            person["case_person_id"] = first[person["source_person_id"]]
            person["status"] = "confirmed"
            person["basis"] = "测试确认：跨批次姓名与合同角色一致"
        write_json(revision / "person_map.json", person_map)
        publish_case(case, c3)
        report = (case / "案件汇总" / "output" / "全案案情大事记.md").read_text(encoding="utf-8")
        people = report.split("## 一、人物表", 1)[1].split("## 二、案情大事记", 1)[0]
        self.assertEqual(people.count("| 周某 |"), 1)
        self.assertEqual(people.count("| 李某 |"), 1)
        self.assertIn("李某于2025年2月10日称，其已支付2025年1月租金。", report)
        self.assertIn("周某于2025年2月10日称，其未收到2025年1月租金。", report)
        self.assertIn(f"{b2}／补充说明.md", report)
        chronology = read_json(revision / "chronology.json")
        self.assertEqual(len(chronology["events"]), 3)
        self.assertEqual(validate_report_text(report), [])

    def test_exceptions_ocr_import_and_partial_report(self) -> None:
        case = self.new_case("异常与OCR测试")
        root = create_batch(case)
        source = root / "input" / "原件"
        files = {
            "案卷.zip": b"fake zip", "录音.mp3": b"fake audio", "凭证.xyz": b"unknown",
            "损坏文档.docx": b"bad docx", "损坏扫描.pdf": b"bad pdf",
            "扫描合同.png": base64.b64decode(
                "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="),
        }
        for name, data in files.items():
            (source / name).write_bytes(data)
        before = {name: sha256_file(source / name) for name in files}
        revision_id = prepare_batch(case, root.name)
        revision = revision_dir(case, root.name, revision_id)
        request = read_json(revision / "request.normalized.json")
        exceptions = {e["file"]: e["code"] for e in request["exceptions"]}
        self.assertEqual(exceptions, {
            "案卷.zip": "unsupported_container", "录音.mp3": "unsupported_media",
            "凭证.xyz": "unknown_format", "损坏文档.docx": "corrupted", "损坏扫描.pdf": "corrupted",
        })
        materials = read_json(revision / "materials.json", [])
        image = next(m for m in materials if m["name"] == "扫描合同.png")
        self.assertNotIn("effective_text", image)
        self.assertNotIn("raw_text", image)
        effective = Path(self.tmp.name) / "有效文本.md"
        effective.write_text(CONTRACT_TEXT, encoding="utf-8")
        verification = Path(self.tmp.name) / "核读记录.json"
        write_json(verification, {"material": "扫描合同.png", "checked": True, "method": "测试核读"})
        raw_ocr = Path(self.tmp.name) / "原始OCR.md"
        raw_ocr.write_text(CONTRACT_TEXT.replace("签订", "签认"), encoding="utf-8")
        ledger = Path(self.tmp.name) / "修正账本.json"
        write_json(ledger, {"changes": [{"from": "签认", "to": "签订", "reason": "原件核读"}]})
        import_effective_text(case, root.name, revision_id, image["material_id"], effective, verification,
                              raw_ocr, ledger)
        populate_single(case, root.name, revision_id, image["material_id"], original_checked=True)
        result = publish_batch(case, root.name, revision_id)
        self.assertEqual(result["status"], "partial")
        sealed = revision_dir(case, root.name, revision_id)
        current = read_json(root / "work" / "current.json")
        self.assertEqual(verify_revision_integrity(case, sealed, current), [])
        ocr_material = next(m for m in read_json(sealed / "materials.json", []) if m["material_id"] == image["material_id"])
        self.assertTrue((case / ocr_material["raw_ocr"]).is_file())
        self.assertTrue((case / ocr_material["correction_ledger"]).is_file())
        report = Path(result["report"]).read_text(encoding="utf-8")
        self.assertIn("待核提示", report)
        self.assertIn("暂不支持直接读取压缩包", report)
        self.assertIn(SIGN_FACT, report)
        self.assertEqual(validate_report_text(report), [])
        self.assertEqual(before, {name: sha256_file(source / name) for name in files})
        with self.assertRaises(ValueError):
            import_effective_text(case, root.name, revision_id, image["material_id"], effective)

    def test_revision_parent_input_hash_and_stale_guards(self) -> None:
        case = self.new_case("修订测试")
        batch, r1 = self.new_text_batch(case)
        source = batch_dir(case, batch) / "input" / "原件" / "合同摘录.txt"
        original = source.read_text(encoding="utf-8")
        populate_single(case, batch, r1)
        source.write_text("准备后被替换", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "输入在准备后已变化"):
            publish_batch(case, batch, r1)
        source.write_text(original, encoding="utf-8")
        publish_batch(case, batch, r1)
        c1 = prepare_case_merge(case)
        publish_case(case, c1)

        r2 = prepare_batch(case, batch)
        r3 = prepare_batch(case, batch)
        for revision in (r2, r3):
            for name in ("excerpts.jsonl", "facts.jsonl", "relations.jsonl", "persons.json", "coverage.json"):
                shutil.copyfile(revision_dir(case, batch, r1) / name, revision_dir(case, batch, revision) / name)
        publish_batch(case, batch, r2)
        self.assertEqual(read_json(case / "案件汇总" / "current.json")["status"], "stale")
        self.assertEqual(read_json(batch_dir(case, batch) / "output" / "current.json")["revision_id"], r2)
        with self.assertRaises(ValueError):
            publish_batch(case, batch, r3)

        (source.parent / "新增材料.txt").write_text("新事实", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "新材料必须创建新批次"):
            prepare_batch(case, batch)
        self.assertFalse((batch_dir(case, batch) / "work" / "revisions" / "r000004").exists())

    def test_move_recovery_and_index_drift(self) -> None:
        case = self.new_case("移动测试")
        batch, revision_id = self.new_text_batch(case)
        populate_single(case, batch, revision_id)
        publish_batch(case, batch, revision_id)
        moved = Path(self.tmp.name) / "整体移动后的案件"
        shutil.move(str(case), str(moved))
        self.assertEqual(batch_status(moved)["tree_problems"], [])
        sealed_revision = revision_dir(moved, batch, revision_id)
        projected, _ = batch_projection(sealed_revision)
        report = moved / batch / "output" / f"{batch}-案情大事记.md"
        self.assertEqual(report.read_text(encoding="utf-8"), projected)
        self.assertEqual(verify_revision_integrity(moved, sealed_revision), [])
        with self.assertRaisesRegex(ValueError, "只读"):
            render_batch_revision(moved, batch, revision_id)
        self.assertEqual(validate_revision(revision_dir(moved, batch, revision_id))["errors"], [])
        materials = read_json(revision_dir(moved, batch, revision_id) / "materials.json", [])
        self.assertFalse(Path(materials[0]["path"]).is_absolute())
        self.assertFalse(Path(materials[0]["effective_text"]).is_absolute())

        stray = moved / "输入案件事实-20990101"
        stray.mkdir()
        self.assertIn(f"目录未登记到案件索引: {stray.name}", check_case_tree(moved))
        stray.rmdir()
        index = case_index(moved)
        index["batches"].append(dict(index["batches"][0], folder="输入案件事实-20990102"))
        write_json(moved / "案件索引.json", index)
        self.assertIn("索引中的批次目录不存在: 输入案件事实-20990102", check_case_tree(moved))

    def test_parallel_batches_and_shared_index_safety(self) -> None:
        case = self.new_case("并发测试")
        with ThreadPoolExecutor(max_workers=6) as pool:
            roots = list(pool.map(lambda _: create_batch(case), range(6)))
        names = {r.name for r in roots}
        self.assertEqual(len(names), 6)
        self.assertEqual(len(case_index(case)["batches"]), 6)

        prepared = []
        for root in roots[:2]:
            (root / "input" / "原件" / "合同摘录.txt").write_text(CONTRACT_TEXT, encoding="utf-8")
            revision_id = prepare_batch(case, root.name)
            populate_single(case, root.name, revision_id)
            prepared.append((root.name, revision_id))
        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda item: publish_batch(case, item[0], item[1]), prepared))
        self.assertEqual({r["status"] for r in results}, {"ready"})
        index = case_index(case)
        for batch, revision_id in prepared:
            entry = next(e for e in index["batches"] if e["folder"] == batch)
            self.assertEqual(entry["current_revision_id"], revision_id)
            self.assertEqual(entry["processing_status"], "ready")

        third = roots[2]
        (third / "input" / "原件" / "合同摘录.txt").write_text(CONTRACT_TEXT, encoding="utf-8")
        with ThreadPoolExecutor(max_workers=2) as pool:
            revisions = list(pool.map(lambda _: prepare_batch(case, third.name), range(2)))
        self.assertEqual(sorted(revisions), ["r000001", "r000002"])

    def test_validation_and_duplicate_confirmation(self) -> None:
        case = self.new_case("校验测试")
        batch, revision_id = self.new_text_batch(case)
        populate_single(case, batch, revision_id)
        revision = revision_dir(case, batch, revision_id)
        excerpts = read_jsonl(revision / "excerpts.jsonl")
        excerpts[0]["literal_text"] = "原文不存在的话"
        _write_jsonl(revision / "excerpts.jsonl", excerpts)
        self.assertTrue(any("逐字命中" in e for e in validate_revision(revision)["errors"]))

        populate_single(case, batch, revision_id)
        facts = read_jsonl(revision / "facts.jsonl")
        facts[0]["statement"] = "2025年1月1日签订租赁合同。"
        facts[0]["proof_scope"] = "statement_made"
        facts[0]["reading_status"] = "original_checked"
        _write_jsonl(revision / "facts.jsonl", facts)
        _write_jsonl(revision / "relations.jsonl", [{"relation_id": "R000001", "relation_type": "supports",
            "from_type": "fact", "from_id": "F000001", "to_type": "fact", "to_id": "F999999",
            "basis": "测试悬空关系", "review_status": "candidate"}])
        errors = validate_revision(revision)["errors"]
        self.assertTrue(any("陈述归属" in e for e in errors))
        self.assertTrue(any("来源摘录未完成原件核读" in e for e in errors))
        self.assertTrue(any("外键悬空" in e for e in errors))

        base = facts[0]
        second = dict(base, fact_id="F000002")
        relation = {"relation_id": "R1", "relation_type": "duplicates", "review_status": "candidate",
                    "from_id": "F000001", "to_id": "F000002"}
        _, candidate = render_records([], [base, second], [], [relation], [])
        relation["review_status"] = "confirmed"
        _, confirmed = render_records([], [base, second], [], [relation], [])
        self.assertEqual(len(candidate["events"]), 2)
        self.assertEqual(len(confirmed["events"]), 1)
        self.assertTrue(validate_report_text("# 案件事实整理\n## 一、人物表\n## 二、案情大事记\n## 三、诉讼策略"))

    def test_office_extraction_and_hidden_sheet(self) -> None:
        case = self.new_case("Office测试")
        root = create_batch(case)
        docx = root / "input" / "原件" / "合同.docx"
        with zipfile.ZipFile(docx, "w") as z:
            z.writestr("word/document.xml",
                       '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
                       f'<w:body><w:p><w:r><w:t>{CONTRACT_TEXT}</w:t></w:r></w:p></w:body></w:document>')
            z.writestr("word/media/image1.png", b"pending")
        import openpyxl
        workbook = openpyxl.Workbook()
        workbook.active["A1"] = "周某"
        hidden = workbook.create_sheet("隐藏流水")
        hidden["B2"] = "10000"
        hidden.sheet_state = "hidden"
        workbook.save(root / "input" / "原件" / "台账.xlsx")
        revision_id = prepare_batch(case, root.name)
        revision = revision_dir(case, root.name, revision_id)
        materials = read_json(revision / "materials.json", [])
        doc = next(m for m in materials if m["name"] == "合同.docx")
        text = (case / doc["effective_text"]).read_text(encoding="utf-8")
        self.assertIn(CONTRACT_TEXT, text)
        self.assertEqual(doc["processing_status"], "partial")
        routes = read_json(revision / "routes.json", [])
        xlsx_route = next(r for r in routes if r["material_id"] != doc["material_id"])
        self.assertEqual(xlsx_route["hidden_sheets"], ["隐藏流水"])

    @unittest.skip("工作台版已移除 PaddleOCR 子流程；OCR 统一由 PRO 4000 接管，见 INTEGRATION.md")
    def test_ocr_offline_smoke_and_resource_paths(self) -> None:
        result = subprocess.run([sys.executable, str(SKILL_ROOT / "scripts" / "ocr" / "smoke_test.py")],
                                capture_output=True, text=True, timeout=60)
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("默认离线自检通过", result.stdout)
        self.assertTrue((SKILL_ROOT / "scripts" / "ocr" / "references" / "lexicon.tsv").is_file())
        self.assertTrue((SKILL_ROOT / "scripts" / "ocr" / "references" / "field_names.txt").is_file())
        raw = Path(self.tmp.name) / "原始OCR.md"
        normalized = Path(self.tmp.name) / "有效文本.md"
        raw.write_text("答辨状", encoding="utf-8")
        normalized_result = subprocess.run([
            sys.executable, str(SKILL_ROOT / "scripts" / "ocr" / "normalize_ocr.py"), str(raw),
            "--mode", "rules+lexicon", "--output", str(normalized),
            "--json", str(Path(self.tmp.name) / "修正记录.json"),
            "--report", str(Path(self.tmp.name) / "修正报告.md"),
        ], capture_output=True, text=True, timeout=60)
        self.assertEqual(normalized_result.returncode, 0, normalized_result.stdout + normalized_result.stderr)
        self.assertEqual(normalized.read_text(encoding="utf-8").strip(), "答辩状")
        self.assertEqual(raw.read_text(encoding="utf-8"), "答辨状")

    def test_zero_facts_and_missing_semantic_review_are_blocked(self) -> None:
        case = self.new_case("发布阻断测试")
        batch, revision_id = self.new_text_batch(case)
        revision = revision_dir(case, batch, revision_id)
        populate_single(case, batch, revision_id)
        render_batch_revision(case, batch, revision_id)
        with self.assertRaisesRegex(ValueError, "缺少独立语义复核"):
            finalize_batch(case, batch, revision_id)
        self.assertFalse((batch_dir(case, batch) / "output" / "current.json").exists())

        record_content_review(revision, "测试复核员", REVIEW_CONFIRMATION)
        facts_path = revision / "facts.jsonl"
        original_facts = facts_path.read_bytes()
        facts_path.write_bytes(b"")
        render_batch_revision(case, batch, revision_id)
        record_content_review(revision, "测试复核员", REVIEW_CONFIRMATION)
        with self.assertRaisesRegex(ValueError, "零事实|没有可展示"):
            finalize_batch(case, batch, revision_id)
        facts_path.write_bytes(original_facts)
        self.assertFalse((batch_dir(case, batch) / "output" / "current.json").exists())

        unreadable = create_batch(case)
        (unreadable / "input" / "原件" / "录音.mp3").write_bytes(b"not audio")
        r2 = prepare_batch(case, unreadable.name)
        rev2 = revision_dir(case, unreadable.name, r2)
        render_batch_revision(case, unreadable.name, r2)
        record_content_review(rev2, "测试复核员", REVIEW_CONFIRMATION)
        with self.assertRaisesRegex(ValueError, "零事实|没有可展示"):
            finalize_batch(case, unreadable.name, r2)
        self.assertFalse((unreadable / "output" / "current.json").exists())
        self.assertEqual(read_json(unreadable / "work" / "batch.json")["processing_status"], "blocked")

        stable_case = self.new_case("上一可用成果保护")
        stable_batch, stable_r1 = self.new_text_batch(stable_case)
        populate_single(stable_case, stable_batch, stable_r1)
        publish_batch(stable_case, stable_batch, stable_r1)
        stable_root = batch_dir(stable_case, stable_batch)
        old_report = (stable_root / "output" / f"{stable_batch}-案情大事记.md").read_bytes()
        stable_r2 = prepare_batch(stable_case, stable_batch)
        stable_rev2 = revision_dir(stable_case, stable_batch, stable_r2)
        write_jsonl(stable_rev2 / "facts.jsonl", [])
        write_jsonl(stable_rev2 / "excerpts.jsonl", [])
        write_json(stable_rev2 / "persons.json", [])
        coverage = read_json(stable_rev2 / "coverage.json")
        for entry in coverage["entries"]:
            entry.update({"status": "source_only", "fact_ids": [], "reason": "测试零事实修订"})
        write_json(stable_rev2 / "coverage.json", coverage)
        render_batch_revision(stable_case, stable_batch, stable_r2)
        record_content_review(stable_rev2, "测试复核员", REVIEW_CONFIRMATION)
        with self.assertRaisesRegex(ValueError, "零事实|没有可展示"):
            finalize_batch(stable_case, stable_batch, stable_r2)
        self.assertEqual(read_json(stable_root / "output" / "current.json")["revision_id"], stable_r1)
        self.assertEqual((stable_root / "output" / f"{stable_batch}-案情大事记.md").read_bytes(), old_report)

    def test_report_and_artifact_tampering_must_fail_closed(self) -> None:
        case = self.new_case("篡改反向测试")
        batch, revision_id = self.new_text_batch(case)
        populate_single(case, batch, revision_id)
        publish_batch(case, batch, revision_id)
        revision = revision_dir(case, batch, revision_id)
        current = read_json(batch_dir(case, batch) / "work" / "current.json")
        self.assertEqual(verify_revision_integrity(case, revision, current), [])
        names = ["facts.jsonl", "excerpts.jsonl", "relations.jsonl", "persons.json",
                 "coverage.json", "chronology.json", "content_review.json",
                 f"{batch}-案情大事记.md", "validation.json", "run_summary.json"]
        for name in names:
            with self.subTest(artifact=name):
                path = revision / name
                original = path.read_bytes()
                path.write_bytes(original + b"\n ")
                try:
                    self.assertTrue(any("摘要变化" in e or "发布摘要" in e
                                        for e in verify_revision_integrity(case, revision, current)))
                finally:
                    path.write_bytes(original)
        report = batch_dir(case, batch) / "output" / current["report"]
        report.write_text(report.read_text(encoding="utf-8") + "\n| 2025年3月1日 | 周某 | 周某确认全部款项已经结清 | 无来源 |\n",
                          encoding="utf-8")
        gate = subprocess.run([sys.executable, str(SKILL_ROOT / "scripts" / "run_gates.py"),
                               "--case-root", str(case), "--batch", batch], capture_output=True, text=True)
        self.assertEqual(gate.returncode, 1, gate.stdout + gate.stderr)
        self.assertIn("投影不一致", gate.stdout)
        before = {p: sha256_file(p) for p in revision.rglob("*") if p.is_file()}
        subprocess.run([sys.executable, str(SKILL_ROOT / "scripts" / "validate_facts.py"),
                        "--revision", str(revision)], capture_output=True)
        after = {p: sha256_file(p) for p in revision.rglob("*") if p.is_file()}
        self.assertEqual(before, after, "校验不得改写封存历史")

    def test_source_text_and_current_pointer_tampering_fail(self) -> None:
        case = self.new_case("来源摘要测试")
        batch, revision_id = self.new_text_batch(case)
        populate_single(case, batch, revision_id)
        publish_batch(case, batch, revision_id)
        revision = revision_dir(case, batch, revision_id)
        current = read_json(batch_dir(case, batch) / "work" / "current.json")
        material = read_json(revision / "materials.json", [])[0]
        effective = case / material["effective_text"]
        original = effective.read_bytes()
        effective.write_bytes(original + b"tampered")
        try:
            self.assertTrue(any("来源文本产物摘要变化" in e for e in verify_revision_integrity(case, revision, current)))
        finally:
            effective.write_bytes(original)
        bad_current = dict(current, revision_digest="0" * 64)
        self.assertTrue(any("current 指针摘要" in e for e in verify_revision_integrity(case, revision, bad_current)))

    @unittest.skipUnless(importlib.util.find_spec("yaml"), "可选依赖 PyYAML 未安装；工作台服务不依赖材料清单 YAML")
    def test_material_manifest_office_details_and_formula_cache(self) -> None:
        case = self.new_case("清单与Office测试")
        root = create_batch(case)
        (root / "input" / "材料清单.yaml").write_text(
            "materials:\n  - path: 合同.docx\n    supplied_by: 测试提供人\n    received_date: '2026-12-18'\n    source_note: 测试清单\n  - path: 缺失.txt\n",
            encoding="utf-8")
        docx = root / "input" / "原件" / "合同.docx"
        with zipfile.ZipFile(docx, "w") as z:
            z.writestr("word/document.xml",
                       '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
                       f'<w:p><w:r><w:t>{CONTRACT_TEXT}</w:t></w:r></w:p>'
                       '<w:p><w:ins><w:r><w:t>插入条款</w:t></w:r></w:ins><w:del><w:r><w:delText>删除条款</w:delText></w:r></w:del></w:p>'
                       '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>表格金额10000元</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
                       '</w:body></w:document>')
            z.writestr("word/comments.xml",
                       '<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
                       '<w:comment w:id="1" w:author="测试批注人"><w:p><w:r><w:t>批注内容</w:t></w:r></w:p></w:comment></w:comments>')
            z.writestr("word/media/image1.png", b"pending")
        import openpyxl
        workbook = openpyxl.Workbook()
        workbook.active["A1"] = "周某"
        workbook.active["C1"] = "=1+2"
        xlsx = root / "input" / "原件" / "台账.xlsx"
        workbook.save(xlsx)
        with zipfile.ZipFile(xlsx) as source:
            members = {n: source.read(n) for n in source.namelist()}
        sheet = "xl/worksheets/sheet1.xml"
        members[sheet] = members[sheet].replace(b"<c r=\"C1\"><f>1+2</f><v></v></c>",
                                                b"<c r=\"C1\"><f>1+2</f><v>3</v></c>")
        with zipfile.ZipFile(xlsx, "w") as target:
            for name, data in members.items():
                target.writestr(name, data)
        revision_id = prepare_batch(case, root.name)
        revision = revision_dir(case, root.name, revision_id)
        materials = read_json(revision / "materials.json", [])
        doc = next(m for m in materials if m["name"] == "合同.docx")
        self.assertEqual(doc["supplied_by"], "测试提供人")
        self.assertEqual(doc["received_date"], "2026-12-18")
        self.assertEqual(doc["processing_items"][0]["parent_material_id"], doc["material_id"])
        self.assertTrue((case / doc["processing_items"][0]["path"]).is_file())
        text = (case / doc["effective_text"]).read_text(encoding="utf-8")
        for expected in ("修订插入", "修订删除", "批注内容", "表 1 行 1 列 1"):
            self.assertIn(expected, text)
        sheet_material = next(m for m in materials if m["name"] == "台账.xlsx")
        sheet_text = (case / sheet_material["effective_text"]).read_text(encoding="utf-8")
        self.assertIn("公式:=1+2", sheet_text)
        self.assertIn("显示值:3", sheet_text)
        request = read_json(revision / "request.normalized.json")
        kinds = {d["type"] for d in request["intake_discrepancies"]}
        self.assertIn("declared_but_missing", kinds)
        self.assertIn("supplied_but_not_declared", kinds)

    def test_mixed_pdf_requires_every_pending_page(self) -> None:
        from pypdf import PdfWriter
        from core.case_runtime import _native_pdf_text_usable
        self.assertTrue(_native_pdf_text_usable("2025年1月1日双方签订合同并盖章"))
        self.assertFalse(_native_pdf_text_usable("00000000000000000000"))
        case = self.new_case("混合PDF测试")
        root = create_batch(case)
        pdf = root / "input" / "原件" / "扫描.pdf"
        writer = PdfWriter()
        writer.add_blank_page(width=100, height=100)
        writer.add_blank_page(width=100, height=100)
        with pdf.open("wb") as handle:
            writer.write(handle)
        revision_id = prepare_batch(case, root.name)
        revision = revision_dir(case, root.name, revision_id)
        material = read_json(revision / "materials.json", [])[0]
        self.assertEqual(len(material["processing_items"]), 2)
        incomplete = Path(self.tmp.name) / "缺页.md"
        incomplete.write_text("<!-- ===== PDF页序 P1 ===== -->\n第一页文本", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "P2"):
            import_effective_text(case, root.name, revision_id, material["material_id"], incomplete)
        complete = Path(self.tmp.name) / "完整.md"
        complete.write_text("<!-- ===== PDF页序 P1 ===== -->\n第一页文本\n<!-- ===== PDF页序 P2 ===== -->\n第二页文本",
                            encoding="utf-8")
        import_effective_text(case, root.name, revision_id, material["material_id"], complete)
        updated = read_json(revision / "materials.json", [])[0]
        self.assertEqual(updated["processing_status"], "ready")
        self.assertTrue(all(i["status"] == "completed" for i in updated["processing_items"]))

    @unittest.skip("工作台版已移除 PaddleOCR 子流程；OCR 归档由 PRO 4000 适配层负责，见 INTEGRATION.md")
    def test_ocr_archive_is_case_local_and_never_inside_skill(self) -> None:
        sys.path.insert(0, str(SKILL_ROOT / "scripts" / "ocr"))
        from lib import CASE_ROOT_ENV, get_archive_root
        case = self.new_case("OCR归档测试")
        old = {k: os.environ.get(k) for k in (CASE_ROOT_ENV, "PADDLEOCR_ARCHIVE_ROOT")}
        try:
            os.environ.pop("PADDLEOCR_ARCHIVE_ROOT", None)
            os.environ[CASE_ROOT_ENV] = str(case)
            archive = get_archive_root()
            self.assertEqual(archive, case / "artifacts" / "ocr-archive")
            self.assertFalse(archive.is_relative_to(SKILL_ROOT))
            os.environ["PADDLEOCR_ARCHIVE_ROOT"] = str(SKILL_ROOT / "scripts" / "archive")
            with self.assertRaisesRegex(ValueError, "不得位于技能"):
                get_archive_root()
            os.environ.pop("PADDLEOCR_ARCHIVE_ROOT", None)
            os.environ.pop(CASE_ROOT_ENV, None)
            with self.assertRaisesRegex(ValueError, "未指定案件目录"):
                get_archive_root()
        finally:
            for key, value in old.items():
                if value is None:
                    os.environ.pop(key, None)
                else:
                    os.environ[key] = value

    def test_new_revision_preserves_unaffected_facts_on_text_change(self) -> None:
        case = self.new_case("细粒度失效测试")
        b1, r1 = self.new_text_batch(case)
        (batch_dir(case, b1) / "input" / "补充说明.md").write_text(PAID_TEXT + "\n" + UNPAID_TEXT, encoding="utf-8")
        # Reprepare because the note was added before the first preparation revision is sealed.
        batch = create_batch(case)
        shutil.copyfile(batch_dir(case, b1) / "input" / "原件" / "合同摘录.txt", batch / "input" / "原件" / "合同摘录.txt")
        (batch / "input" / "补充说明.md").write_text(PAID_TEXT + "\n" + UNPAID_TEXT, encoding="utf-8")
        revision_id = prepare_batch(case, batch.name)
        populate_second(case, batch.name, revision_id)
        publish_batch(case, batch.name, revision_id)
        r2 = prepare_batch(case, batch.name)
        rev2 = revision_dir(case, batch.name, r2)
        self.assertEqual(len(read_jsonl(rev2 / "facts.jsonl")), 3)
        note = next(m for m in read_json(rev2 / "materials.json", []) if m["name"] == "补充说明.md")
        changed = Path(self.tmp.name) / "修正说明.md"
        changed.write_text(PAID_TEXT + "\n" + UNPAID_TEXT + "\n新增一行待提取", encoding="utf-8")
        import_effective_text(case, batch.name, r2, note["material_id"], changed)
        remaining = read_jsonl(rev2 / "facts.jsonl")
        self.assertEqual([f["fact_id"] for f in remaining], ["F000001"])
        self.assertEqual(read_jsonl(rev2 / "relations.jsonl"), [])
        impact = read_json(rev2 / "impact.json")
        self.assertEqual(impact["preserved_fact_ids"], ["F000001"])
        coverage = read_json(rev2 / "coverage.json")["entries"]
        contract_entry = next(e for e in coverage if e["material_id"] != note["material_id"])
        self.assertEqual(contract_entry["status"], "extracted")
        self.assertFalse((rev2 / "content_review.json").exists())

    def test_cross_batch_conflict_candidate_requires_review_and_person_split(self) -> None:
        case = self.new_case("跨批候选与拆分测试")
        batches = []
        for text in (CONTRACT_TEXT, "2025年1月2日，李某称未收到款项。"):
            root = create_batch(case)
            (root / "input" / "原件" / "材料.txt").write_text(text, encoding="utf-8")
            revision_id = prepare_batch(case, root.name)
            populate_single(case, root.name, revision_id)
            batches.append((root.name, revision_id))
        first_rev = revision_dir(case, batches[0][0], batches[0][1])
        facts = read_jsonl(first_rev / "facts.jsonl")
        facts[0]["action"] = "付款"
        facts[0]["object"] = "租金"
        write_jsonl(first_rev / "facts.jsonl", facts)
        publish_batch(case, batches[0][0], batches[0][1])
        second_rev = revision_dir(case, batches[1][0], batches[1][1])
        facts = read_jsonl(second_rev / "facts.jsonl")
        facts[0].update({"statement": "李某于2025年1月2日称，其未收到款项。", "action": "付款", "object": "租金",
                         "time_text": "2025年1月2日", "sort_time": "2025-01-02T00:00:00+08:00",
                         "proof_scope": "statement_made"})
        write_jsonl(second_rev / "facts.jsonl", facts)
        excerpts = read_jsonl(second_rev / "excerpts.jsonl")
        excerpts[0]["literal_text"] = "2025年1月2日，李某称未收到款项。"
        write_jsonl(second_rev / "excerpts.jsonl", excerpts)
        publish_batch(case, batches[1][0], batches[1][1])
        c1 = prepare_case_merge(case)
        revision = case / "案件汇总" / "revisions" / c1
        relations = read_jsonl(revision / "cross_batch_relations.jsonl")
        self.assertEqual([r["relation_type"] for r in relations], ["contradicts"])
        self.assertEqual(relations[0]["review_status"], "candidate")
        from core.fact_runtime import _render_case_candidate
        _render_case_candidate(case, revision)
        record_content_review(revision, "测试复核员", REVIEW_CONFIRMATION, "case_merge")
        with self.assertRaisesRegex(ValueError, "尚未复核"):
            finalize_case_merge(case, c1)
        relations[0]["review_status"] = "confirmed"
        write_jsonl(revision / "cross_batch_relations.jsonl", relations)
        person_map = read_json(revision / "person_map.json", [])
        by_source = {}
        for p in person_map:
            key = p["source_person_id"]
            if key not in by_source:
                by_source[key] = p["case_person_id"]
            p["case_person_id"] = by_source[key]
            p["status"] = "confirmed"
            p["basis"] = "测试确认身份"
        write_json(revision / "person_map.json", person_map)
        publish_case(case, c1)
        c2 = prepare_case_merge(case)
        rev2 = case / "案件汇总" / "revisions" / c2
        inherited = read_json(rev2 / "person_map.json", [])
        self.assertTrue(all(p["status"] == "confirmed" for p in inherited))
        self.assertTrue(all(p["inherited_from_revision"] == c1 for p in inherited))
        from core.fact_runtime import split_case_person
        target = inherited[0]
        split = split_case_person(case, c2, target["case_person_id"],
                                  [f"{target['batch_id']}:{target['source_person_id']}"])
        self.assertNotEqual(split["from"], split["to"])
        self.assertTrue(any(h["event"] == "split" for h in read_jsonl(rev2 / "person_map_history.jsonl")))

    def test_case_gate_exclusion_recovery_and_concurrent_parent_guard(self) -> None:
        from core.case_runtime import repair_case_index
        from core.fact_runtime import set_batch_exclusion
        case = self.new_case("全案门禁与恢复测试")
        batch, revision_id = self.new_text_batch(case)
        populate_single(case, batch, revision_id)
        publish_batch(case, batch, revision_id)
        c1, c2 = prepare_case_merge(case), prepare_case_merge(case)
        publish_case(case, c1)
        with self.assertRaisesRegex(ValueError, "父版本"):
            publish_case(case, c2)
        gate = subprocess.run([sys.executable, str(SKILL_ROOT / "scripts" / "run_gates.py"),
                               "--case-root", str(case), "--scope", "case"], capture_output=True, text=True)
        self.assertEqual(gate.returncode, 0, gate.stdout + gate.stderr)
        set_batch_exclusion(case, batch, True, "测试排除")
        self.assertEqual(read_json(case / "案件汇总" / "current.json")["status"], "stale")
        set_batch_exclusion(case, batch, False)
        index = case_index(case)
        entry = index["batches"][0]
        index["batches"] = []
        write_json(case / "案件索引.json", index)
        plan = repair_case_index(case, apply=False)
        self.assertEqual(plan["actions"][0]["action"], "register_batch")
        self.assertEqual(case_index(case)["batches"], [])
        repair_case_index(case, apply=True)
        self.assertEqual(case_index(case)["batches"][0]["batch_id"], entry["batch_id"])

    def test_synthetic_semantic_matrix_and_unknown_subject(self) -> None:
        case = self.new_case("合成语义矩阵")
        text = "\n".join([
            "2025年1月1日，周某向李某发出催款函。",
            "2025年1月2日，李某在答辩中称其已经付款。",
            "2025年1月3日，双方对账单载明尚欠10000元。",
            "2025年1月4日，李某在微信中称下周付款。",
            "2025年1月5日，银行流水显示李某向周某转账5000元。",
            "2025年1月6日，周某称其未收到全部款项。",
            "本院查明：2025年1月7日双方进行对账。",
            "某材料载明某事件发生，但主体无法识别。",
        ])
        batch, revision_id = self.new_text_batch(case, text)
        revision = revision_dir(case, batch, revision_id)
        material = read_json(revision / "materials.json", [])[0]
        block = read_jsonl(revision / "blocks.jsonl")[0]
        lines = text.splitlines()
        excerpts, facts = [], []
        classifications = [
            ("documentary", "unilateral_assertion", "event_recorded"),
            ("party_statement", "unilateral_assertion", "statement_made"),
            ("documentary", "bilateral_record", "bilateral_confirmation_appearance"),
            ("electronic_data", "unilateral_assertion", "statement_made"),
            ("electronic_data", "transaction_record", "event_recorded"),
            ("party_statement", "unilateral_assertion", "statement_made"),
            ("documentary", "court_finding", "court_found"),
            ("documentary", "other", "underlying_fact_pending"),
        ]
        for i, (line, classes) in enumerate(zip(lines, classifications), 1):
            qid, fid = f"Q{i:06d}", f"F{i:06d}"
            excerpts.append({"excerpt_id": qid, "material_id": material["material_id"], "block_ids": [block["block_id"]],
                "locator": "本院查明部分" if i == 7 else f"第{i}行", "literal_text": line,
                "carrier_digest": material["effective_text_digest"], "verification_status": "text_read",
                "verification_ref": None, "fact_ids": [fid]})
            facts.append({"fact_id": fid, "statement": ("李某于2025年1月2日称，其已经付款。" if i == 2 else
                "李某于2025年1月4日在微信中称，下周付款。" if i == 4 else
                "周某于2025年1月6日称，其未收到全部款项。" if i == 6 else line),
                "person_ids": [] if i == 8 else ["P0001", "P0002"], "block_ids": [block["block_id"]],
                "time_text": f"2025年1月{i}日", "sort_time": f"2025-01-0{i}T00:00:00+08:00",
                "time_precision": "exact", "evidence_form": classes[0], "content_nature": classes[1],
                "proof_scope": classes[2], "source_excerpt_ids": [qid], "material_ids": [material["material_id"]],
                "reading_status": "text_read", "dispute_status": "unknown", "lifecycle_status": "active", "revision_log": []})
        write_jsonl(revision / "excerpts.jsonl", excerpts)
        write_jsonl(revision / "facts.jsonl", facts)
        persons = _persons()
        for p in persons:
            for item in p["name_variants"] + p["roles"]:
                item["source_excerpt_ids"] = ["Q000001"]
        write_json(revision / "persons.json", persons)
        coverage = read_json(revision / "coverage.json")
        coverage["entries"][0].update({"status": "extracted", "fact_ids": [f["fact_id"] for f in facts], "reason": "合成矩阵全量提取"})
        write_json(revision / "coverage.json", coverage)
        result = validate_revision(revision)
        self.assertEqual(result["errors"], [])
        self.assertTrue(any("主体待核" in w for w in result["warnings"]))
        report, chronology = render_records(persons, facts, excerpts, [], [material])
        self.assertIn("主体待核", report)
        self.assertEqual(len(chronology["events"]), 8)
        self.assertIn("李某于2025年1月2日称", report)
        self.assertNotIn("已经付款。\n", report.split("李某于2025年1月2日称，其已经付款。", 1)[0][-10:])


if __name__ == "__main__":
    unittest.main(verbosity=2)
