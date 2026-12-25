from __future__ import annotations

import copy
import json
import sys
import tempfile
import unittest
from pathlib import Path

SKILL_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SKILL_ROOT))

from core.case_runtime import create_batch, create_case, prepare_batch, revision_dir
from core.fact_runtime import render_records, validate_revision
from core.schema_engine import load_schema, validate_entity
from core.semantic_runtime import (generate_draft_template, generate_semantic_tasks,
                                   import_semantic_draft, preflight_semantic_draft,
                                   structured_field_issues)
from core.store import read_json, read_jsonl, write_json, write_jsonl

CV = "fact-chronology-2.0"
TEXT = "2025年1月1日，周某在微信中称将付款。"


def make_draft(task_id="ST-B000001", fact_overrides=None, extra=None, person_type="natural",
               person_name="周某", excerpt_text=TEXT):
    fact = {
        "ref": "f1", "statement": excerpt_text, "person_refs": ["p1"],
        "source_excerpt_refs": ["q1"], "time_text": "2025年1月1日",
        "sort_time": "2025-01-01T00:00:00+08:00", "time_precision": "exact",
        "time_role": "occurrence", "presentation": "timeline",
        "evidence_form": "party_statement", "content_nature": "unilateral_assertion",
        "proof_scope": "statement_made", "reading_status": "text_read",
        "dispute_status": "unknown", "lifecycle_status": "active",
        "attribution": {"kind": "person_statement", "actor_person_refs": ["p1"],
                        "source_excerpt_refs": ["q1"]},
    }
    if fact_overrides:
        fact.update(fact_overrides)
    draft = {
        "task_id": task_id,
        "excerpts": [{"ref": "q1", "locator": "第1行", "literal_text": excerpt_text,
                      "verification_status": "text_read"}],
        "persons": [{"ref": "p1", "display_name": person_name, "person_type": person_type,
                     "identity_status": "active",
                     "name_variants": [{"value": person_name, "variant_kind": "alias",
                                        "source_excerpt_refs": ["q1"]}],
                     "roles": [{"value": "当事人", "source_excerpt_refs": ["q1"]}]}],
        "facts": [fact], "relations": [],
        "coverage": {"status": "extracted", "reason_code": "semantic_reviewed",
                     "reason": "已完成语义审阅",
                     "items": [{"ref": "i1", "locator": "第1行",
                                "source_excerpt_refs": ["q1"], "status": "extracted",
                                "fact_refs": ["f1"], "reason_code": "semantic_reviewed",
                                "reason": "事项已提取"}]},
    }
    if extra:
        draft.update(extra)
    return draft


class Spec12ContractTests(unittest.TestCase):
    def test_new_optional_schema_fields(self) -> None:
        schema = load_schema(SKILL_ROOT / "schemas" / "fact-chronology-v2.schema.json")
        base_fact = {
            "contract_version": CV, "fact_id": "F000001", "statement": "收据编号NO 5260001，金额100元。",
            "person_ids": [], "block_ids": ["B000001"], "time_text": "时间待核",
            "sort_time": None, "time_precision": "unknown", "time_role": "unknown",
            "presentation": "timeline", "evidence_form": "documentary", "content_nature": "other",
            "proof_scope": "content_recorded", "source_excerpt_ids": ["Q000001"],
            "material_ids": ["M001"], "reading_status": "text_read", "dispute_status": "unknown",
            "lifecycle_status": "active", "revision_log": [],
            "direct_content": "收据载明编号与金额",
            "cannot_infer": ["不能当然证明款项已交付"],
            "identifiers": [{"kind": "receipt_number", "value": "5260001", "raw_text": "收据编号NO 5260001"}],
        }
        self.assertEqual(validate_entity("fact", base_fact, schema, "F1"), [])
        bad = dict(base_fact, identifiers=[{"kind": "bad_kind", "value": "5260001"}])
        self.assertTrue(validate_entity("fact", bad, schema, "F1"))

        person = {
            "contract_version": CV, "person_id": "P0001", "display_name": "账号甲",
            "person_type": "account", "identity_namespace": "account",
            "name_variants": [{"value": "wx_001", "variant_kind": "wechat_id",
                               "source_excerpt_ids": ["Q000001"]}],
            "roles": [], "identity_status": "unresolved", "pending": [], "revision_log": [],
        }
        self.assertEqual(validate_entity("person", person, schema, "P1"), [])

        event = {
            "contract_version": CV, "event_id": "L000001", "summary": "甲向乙交付借款（待证）",
            "time_text": "时间待核", "sort_time": None, "time_precision": "unknown",
            "time_role": "unknown", "claim_status": "alleged", "source_refs": ["Q000001"],
            "presentation": "internal_only", "revision_log": [],
        }
        self.assertEqual(validate_entity("lifeEvent", event, schema, "L1"), [])
        link = {
            "contract_version": CV, "link_id": "EL000001", "event_id": "L000001",
            "fact_id": "F000001", "relation": "insufficient", "basis": "借条不当然证明交付",
            "review_status": "candidate",
        }
        self.assertEqual(validate_entity("eventEvidenceLink", link, schema, "EL1"), [])

    def test_structured_field_identifier_and_time_rules(self) -> None:
        fact = {"amount": {"value": "100", "currency": "CNY"}, "dispute_status": "unknown",
                "reading_status": "text_read", "proof_scope": "content_recorded",
                "time_text": "时间待核", "sort_time": None, "time_precision": "unknown",
                "time_role": "unknown",
                "identifiers": [{"kind": "receipt_number", "value": "5260001",
                                 "raw_text": "收据编号NO 5260001"}]}
        self.assertEqual(structured_field_issues("收据编号NO 5260001，金额100元。", [], fact), [])
        object_prefix = dict(fact)
        object_prefix.pop("identifiers")
        object_prefix["object"] = "收据编号NO 5260001"
        self.assertTrue(any("object 不能替代精确 identifier" in x for x in structured_field_issues(
            "收据编号NO 5260001，金额100元。", [], object_prefix)))
        wrong_id = dict(fact, identifiers=[{"kind": "receipt_number", "value": "5260002"}])
        self.assertTrue(any("identifiers.value 未命中原文" in x for x in structured_field_issues(
            "收据编号NO 5260001，金额100元。", [], wrong_id)))

        invented = {"time_text": "时间待核", "sort_time": "2026-03-22T23:58:05+08:00",
                    "time_precision": "unknown", "time_role": "unknown",
                    "reading_status": "text_read", "proof_scope": "content_recorded"}
        self.assertTrue(any("禁止虚构绝对时间" in x for x in structured_field_issues(
            "某页面显示某人信息。", [], invented)))
        multi = {"time_text": "2025年1月1日、2025年1月2日",
                 "sort_time": "2025-01-01T00:00:00+08:00", "time_precision": "exact",
                 "time_role": "occurrence", "reading_status": "text_read",
                 "proof_scope": "content_recorded"}
        self.assertTrue(any("多个日期" in x for x in structured_field_issues(
            "材料日期2025年1月1日。", [], multi)))
        pending = {"time_text": "时间待核", "sort_time": None, "time_precision": "unknown",
                   "time_role": "unknown", "reading_status": "unresolved",
                   "proof_scope": "content_recorded"}
        self.assertTrue(any("underlying_fact_pending" in x for x in structured_field_issues(
            "手写内容待核。", [], pending)))
        material = {"time_text": "2023年10月17日", "sort_time": "2023-10-17T00:00:00+08:00",
                    "time_precision": "exact", "time_role": "occurrence",
                    "reading_status": "text_read", "proof_scope": "event_recorded",
                    "attribution": {"kind": "material_record", "actor_person_ids": [], "source_excerpt_ids": ["Q1"]}}
        self.assertTrue(any("material_record" in x for x in structured_field_issues(
            "聊天转账卡片截图显示100元。", [], material)))


class Spec12WorkflowTests(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory(prefix="lcfc-spec12-")
        self.library = Path(self.tmp.name) / "案件库"

    def tearDown(self) -> None:
        self.tmp.cleanup()

    def new_batch(self, name="Spec12案件", text=TEXT):
        case = create_case(self.library, name)
        root = create_batch(case)
        (root / "input" / "原件" / "来源.txt").write_text(text, encoding="utf-8")
        revision_id = prepare_batch(case, root.name)
        revision = revision_dir(case, root.name, revision_id)
        generate_semantic_tasks(revision)
        return case, root.name, revision_id, revision

    def test_draft_template_pending_defaults_and_preflight_readonly(self) -> None:
        case, batch, revision_id, revision = self.new_batch()
        template_path = Path(self.tmp.name) / "template.jsonl"
        generate_draft_template(revision, "ST-B000001", template_path)
        raw = template_path.read_text(encoding="utf-8")
        self.assertIn("pending_verification", raw)
        self.assertNotIn("original_checked", raw)
        self.assertNotIn("\"extracted\"", raw)
        template = read_jsonl(template_path)[0]
        self.assertEqual(template["coverage"]["items"][0]["status"], "pending_verification")

        draft = make_draft()
        draft_path = Path(self.tmp.name) / "draft.jsonl"
        write_jsonl(draft_path, [draft])
        before = {p.name: p.read_bytes() for p in revision.iterdir() if p.is_file() and p.name != "semantic_tasks.jsonl"}
        result = preflight_semantic_draft(revision, draft_path)
        self.assertTrue(result["dry_run"])
        after = {p.name: p.read_bytes() for p in revision.iterdir() if p.is_file() and p.name != "semantic_tasks.jsonl"}
        self.assertEqual(before, after)
        imported = import_semantic_draft(revision, draft_path)
        self.assertEqual(imported["added"]["F"], 1)
        self.assertEqual(validate_revision(revision)["errors"], [])

    def test_handwritten_extracted_requires_field_level_verification(self) -> None:
        text = "手写收据：今收到租金1000元。"
        case, batch, revision_id, revision = self.new_batch("手写待核案件", text)
        draft = make_draft(excerpt_text=text, fact_overrides={
            "statement": "手写收据载明收到租金1000元。",
            "time_text": "时间待核", "sort_time": None, "time_precision": "unknown",
            "time_role": "unknown", "evidence_form": "documentary",
            "content_nature": "other", "proof_scope": "content_recorded",
            "amount": {"value": "1000.00", "currency": "CNY"},
            "attribution": None,
        })
        draft["coverage"]["items"][0]["source_form"] = "handwritten"
        draft_path = Path(self.tmp.name) / "handwritten.jsonl"
        write_jsonl(draft_path, [draft])
        with self.assertRaisesRegex(ValueError, "字段级核验记录"):
            import_semantic_draft(revision, draft_path)

        # Add a field-level verification record; extracted then passes.
        record_path = case / "核读记录.json"
        write_json(record_path, {
            "verified_pages": [{"page": 1, "status": "checked"}],
            "required_fields": ["金额"],
            "fields": [{"page": 1, "field": "金额", "status": "source_matched",
                        "first_read": "1000", "second_read": "1000",
                        "first_method": "visual_crop_2x", "second_method": "local_ocr",
                        "agree": True, "evidence_ref": "crop.png"}],
        })
        material = read_json(revision / "materials.json")[0]
        material["verification_ref"] = "核读记录.json"
        write_json(revision / "materials.json", [material])
        draft["excerpts"][0]["verification_status"] = "original_checked"
        draft["facts"][0]["reading_status"] = "original_checked"
        write_jsonl(draft_path, [draft])
        result = import_semantic_draft(revision, draft_path)
        self.assertEqual(result["added"]["F"], 1)
        self.assertEqual(validate_revision(revision)["errors"], [])

    def test_high_risk_dual_read_disagreement_rejected(self) -> None:
        text = "收据载明金额1000元。"
        case, batch, revision_id, revision = self.new_batch("双读核验案件", text)
        record_path = case / "核读记录.json"
        write_json(record_path, {
            "verified_pages": [{"page": 1, "status": "checked"}],
            "required_fields": ["金额"],
            "fields": [{"page": 1, "field": "金额", "status": "source_matched",
                        "first_read": "1000", "second_read": "2000",
                        "first_method": "visual_crop_2x", "second_method": "local_ocr",
                        "agree": True}],
        })
        material = read_json(revision / "materials.json")[0]
        material["verification_ref"] = "核读记录.json"
        write_json(revision / "materials.json", [material])
        draft = make_draft(excerpt_text=text, fact_overrides={
            "statement": text, "time_text": "时间待核", "sort_time": None,
            "time_precision": "unknown", "time_role": "unknown",
            "evidence_form": "documentary", "content_nature": "other",
            "proof_scope": "content_recorded", "amount": {"value": "1000.00", "currency": "CNY"},
            "reading_status": "original_checked", "attribution": None,
        })
        draft["excerpts"][0]["verification_status"] = "original_checked"
        draft_path = Path(self.tmp.name) / "dual.jsonl"
        write_jsonl(draft_path, [draft])
        with self.assertRaisesRegex(ValueError, "二次核读不一致"):
            import_semantic_draft(revision, draft_path)

    def test_identifiers_and_time_rules_through_import(self) -> None:
        text = "收据编号NO 5260001，金额100元。"
        case, batch, revision_id, revision = self.new_batch("标识符案件", text)
        draft = make_draft(excerpt_text=text, fact_overrides={
            "statement": text, "time_text": "时间待核", "sort_time": None,
            "time_precision": "unknown", "time_role": "unknown",
            "evidence_form": "documentary", "content_nature": "other",
            "proof_scope": "content_recorded", "amount": {"value": "100.00", "currency": "CNY"},
            "object": "收据 No.5260001", "attribution": None,
            "identifiers": [{"kind": "receipt_number", "value": "5260001",
                             "raw_text": "收据编号NO 5260001"}],
        })
        draft_path = Path(self.tmp.name) / "identifier.jsonl"
        write_jsonl(draft_path, [draft])
        self.assertEqual(import_semantic_draft(revision, draft_path)["added"]["F"], 1)
        self.assertEqual(validate_revision(revision)["errors"], [])

        bad = copy.deepcopy(draft)
        bad["facts"][0]["identifiers"] = [{"kind": "receipt_number", "value": "5260002"}]
        write_jsonl(draft_path, [bad])
        with self.assertRaisesRegex(ValueError, "identifiers.value 未命中原文"):
            import_semantic_draft(revision, draft_path)

    def test_time_and_person_identity_rules_through_import(self) -> None:
        case, batch, revision_id, revision = self.new_batch("时间与人物案件")
        invented = make_draft(fact_overrides={
            "time_text": "时间待核", "time_precision": "unknown", "time_role": "unknown",
            "sort_time": "2026-03-22T23:58:05+08:00",
        })
        draft_path = Path(self.tmp.name) / "time.jsonl"
        write_jsonl(draft_path, [invented])
        with self.assertRaisesRegex(ValueError, "禁止虚构绝对时间"):
            import_semantic_draft(revision, draft_path)

        bad_account = make_draft(fact_overrides={
            "attribution": {"kind": "account_statement", "actor_person_refs": ["p1"],
                            "account_label": "周某账号", "source_excerpt_refs": ["q1"]},
        }, person_type="natural")
        write_jsonl(draft_path, [bad_account])
        with self.assertRaisesRegex(ValueError, "必须为账号人物"):
            import_semantic_draft(revision, draft_path)

        duplicate_person = make_draft(extra={"persons": [
            {"ref": "p1", "display_name": "周某", "person_type": "natural", "identity_status": "active",
             "name_variants": [{"value": "周某", "variant_kind": "alias", "source_excerpt_refs": ["q1"]}], "roles": []},
            {"ref": "p2", "display_name": "周某", "person_type": "natural", "identity_status": "active",
             "name_variants": [{"value": "周某", "variant_kind": "alias", "source_excerpt_refs": ["q1"]}], "roles": []},
        ]})
        duplicate_person["facts"][0]["person_refs"] = ["p1"]
        write_jsonl(draft_path, [duplicate_person])
        import_semantic_draft(revision, draft_path)
        errors = validate_revision(revision)["errors"]
        self.assertTrue(any("人物身份名称/别名冲突" in e for e in errors))

    def test_life_events_links_and_workpaper(self) -> None:
        case, batch, revision_id, revision = self.new_batch("生活事实案件")
        life = [{
            "ref": "e1", "summary": "周某称将付款（待证）", "time_text": "2025年1月1日",
            "sort_time": "2025-01-01T00:00:00+08:00", "time_precision": "exact",
            "time_role": "occurrence", "participant_refs": ["p1"],
            "claim_status": "alleged", "source_refs": ["q1"], "gaps": ["付款是否实际发生待补"],
            "presentation": "internal_only",
        }]
        links = [{
            "ref": "el1", "event_ref": "e1", "fact_ref": "f1", "relation": "asserts",
            "basis": "仅证明周某作出陈述，不能证明款项已支付",
            "source_excerpt_refs": ["q1"],
        }]
        draft = make_draft(extra={"life_events": life, "event_evidence_links": links})
        draft_path = Path(self.tmp.name) / "life.jsonl"
        write_jsonl(draft_path, [draft])
        result = import_semantic_draft(revision, draft_path)
        self.assertEqual(result["added"]["L"], 1)
        self.assertEqual(result["added"]["EL"], 1)
        self.assertEqual(len(read_jsonl(revision / "life_events.jsonl")), 1)
        self.assertEqual(len(read_jsonl(revision / "event_evidence_links.jsonl")), 1)
        self.assertEqual(validate_revision(revision)["errors"], [])
        from core.fact_runtime import render_batch_revision
        report_path, chronology_path = render_batch_revision(case, batch, revision_id)
        report = report_path.read_text(encoding="utf-8")
        workpaper = (revision / "life_facts_workpaper.md").read_text(encoding="utf-8")
        self.assertIn("生活事实/待证事件工作底稿", workpaper)
        self.assertIn("L000001", workpaper)
        self.assertIn("alleged", workpaper)
        self.assertNotIn("## 三、", report)
        self.assertNotIn("生活事实/待证事件工作底稿", report)

        # Overclaim: asserts only cannot be corroborated.
        bad = copy.deepcopy(draft)
        bad["life_events"][0]["claim_status"] = "corroborated"
        write_jsonl(draft_path, [bad])
        with self.assertRaisesRegex(ValueError, "缺少直接/间接支持证据"):
            import_semantic_draft(revision, draft_path)

    def test_stage_runner_draft_template_and_preflight_cli(self) -> None:
        import os
        import subprocess
        case, batch, revision_id, revision = self.new_batch("CLI模板案件")
        output = Path(self.tmp.name) / "cli-template.jsonl"
        env = os.environ.copy()
        env["PYTHONUTF8"] = "1"
        made = subprocess.run(
            [sys.executable, str(SKILL_ROOT / "scripts" / "stage_runner.py"), "draft-template",
             "--revision", str(revision), "--task", "ST-B000001", "--output", str(output)],
            capture_output=True, text=True, encoding="utf-8", env=env, timeout=60)
        self.assertEqual(made.returncode, 0, made.stdout + made.stderr)
        self.assertIn("pending_verification", output.read_text(encoding="utf-8"))
        draft_path = Path(self.tmp.name) / "cli-draft.jsonl"
        write_jsonl(draft_path, [make_draft()])
        before = (revision / "facts.jsonl").read_bytes()
        checked = subprocess.run(
            [sys.executable, str(SKILL_ROOT / "scripts" / "stage_runner.py"), "draft-preflight",
             "--revision", str(revision), "--draft", str(draft_path)],
            capture_output=True, text=True, encoding="utf-8", env=env, timeout=60)
        self.assertEqual(checked.returncode, 0, checked.stdout + checked.stderr)
        self.assertIn("\"dry_run\": true", checked.stdout)
        self.assertEqual(before, (revision / "facts.jsonl").read_bytes())

    def test_page_item_number_closure_rejects_merged_receipts(self) -> None:
        text = "收据编号NO 5260001，金额100元。\n收据编号NO 5260002，金额200元。"
        case, batch, revision_id, revision = self.new_batch("收据编号闭合案件", text)
        draft = make_draft(excerpt_text="收据编号NO 5260001，金额100元。", fact_overrides={
            "statement": "收据编号NO 5260001，金额100元。",
            "time_text": "时间待核", "sort_time": None, "time_precision": "unknown",
            "time_role": "unknown", "evidence_form": "documentary", "content_nature": "other",
            "proof_scope": "content_recorded", "amount": {"value": "100.00", "currency": "CNY"},
            "attribution": None,
            "identifiers": [{"kind": "receipt_number", "value": "5260001",
                             "raw_text": "收据编号NO 5260001"}],
        })
        draft_path = Path(self.tmp.name) / "closure.jsonl"
        write_jsonl(draft_path, [draft])
        with self.assertRaisesRegex(ValueError, "编号未逐张闭合.*5260002"):
            import_semantic_draft(revision, draft_path)

    def test_grouped_photo_item_and_absence_only_fact_rejected(self) -> None:
        case, batch, revision_id, revision = self.new_batch("照片组合并案件", "手写收据照片多张；暂无对外投资信息")
        draft = make_draft(excerpt_text="手写收据照片多张", fact_overrides={
            "statement": "手写收据照片多张。", "time_text": "时间待核", "sort_time": None,
            "time_precision": "unknown", "time_role": "unknown",
            "evidence_form": "documentary", "content_nature": "other",
            "proof_scope": "content_recorded", "attribution": None,
        })
        draft["coverage"]["items"][0].update({"status": "pending_verification",
                                              "locator": "PDF页序 P2／手写收据照片多张",
                                              "reason_code": "pending_verification",
                                              "reason": "手写收据照片多张，字迹不清"})
        draft_path = Path(self.tmp.name) / "grouped.jsonl"
        write_jsonl(draft_path, [draft])
        with self.assertRaisesRegex(ValueError, "照片组／多张照片合并"):
            import_semantic_draft(revision, draft_path)

        absence = make_draft(excerpt_text="暂无对外投资信息", fact_overrides={
            "statement": "年度报告载明对外投资信息暂无对外投资信息。", "time_text": "时间待核",
            "sort_time": None, "time_precision": "unknown", "time_role": "unknown",
            "evidence_form": "electronic_data", "content_nature": "third_party_record",
            "proof_scope": "content_recorded", "attribution": None,
        })
        absence["coverage"]["items"][0]["locator"] = "PDF页序 P24／对外投资信息栏"
        absence["coverage"]["items"][0]["reason"] = "页面明示暂无对外投资信息"
        write_jsonl(draft_path, [absence])
        with self.assertRaisesRegex(ValueError, "暂无/不公示空栏"):
            import_semantic_draft(revision, draft_path)

    def test_dual_read_methods_must_be_distinct_and_present(self) -> None:
        text = "收据载明金额1000元。"
        case, batch, revision_id, revision = self.new_batch("双读方法案件", text)
        record_path = case / "核读记录.json"
        write_json(record_path, {
            "verified_pages": [{"page": 1, "status": "checked"}],
            "required_fields": ["金额"],
            "fields": [{"page": 1, "field": "金额", "status": "source_matched",
                        "first_read": "1000", "second_read": "1000",
                        "first_method": "visual_crop", "second_method": "visual_crop", "agree": True}],
        })
        material = read_json(revision / "materials.json")[0]
        material["verification_ref"] = "核读记录.json"
        write_json(revision / "materials.json", [material])
        draft = make_draft(excerpt_text=text, fact_overrides={
            "statement": text, "time_text": "时间待核", "sort_time": None,
            "time_precision": "unknown", "time_role": "unknown",
            "evidence_form": "documentary", "content_nature": "other",
            "proof_scope": "content_recorded", "amount": {"value": "1000.00", "currency": "CNY"},
            "reading_status": "original_checked", "attribution": None,
        })
        draft["excerpts"][0]["verification_status"] = "original_checked"
        draft_path = Path(self.tmp.name) / "methods.jsonl"
        write_jsonl(draft_path, [draft])
        with self.assertRaisesRegex(ValueError, "双读方法缺失或相同"):
            import_semantic_draft(revision, draft_path)
        record = read_json(record_path)
        record["fields"][0]["second_method"] = "local_ocr"
        write_json(record_path, record)
        self.assertEqual(import_semantic_draft(revision, draft_path)["added"]["F"], 1)

    def test_pending_item_fact_requires_underlying_pending(self) -> None:
        case, batch, revision_id, revision = self.new_batch("待核三元组案件")
        draft = make_draft()
        draft["coverage"]["status"] = "pending_verification"
        draft["coverage"]["items"][0]["status"] = "pending_verification"
        # fact remains text_read/content/statement -> reject
        draft_path = Path(self.tmp.name) / "pending.jsonl"
        write_jsonl(draft_path, [draft])
        with self.assertRaisesRegex(ValueError, "underlying_fact_pending"):
            import_semantic_draft(revision, draft_path)

    def test_duplicate_projection_includes_pending_members(self) -> None:
        fact1 = {"contract_version": CV, "fact_id": "F000001", "statement": "收据5265845首次展示",
                 "person_ids": [], "block_ids": ["B1"], "time_text": "2025年2月", "sort_time": None,
                 "time_precision": "month", "time_role": "occurrence", "presentation": "timeline",
                 "evidence_form": "documentary", "content_nature": "other",
                 "proof_scope": "content_recorded", "source_excerpt_ids": ["Q1"],
                 "material_ids": ["M1"], "reading_status": "text_read", "dispute_status": "unknown",
                 "lifecycle_status": "active", "revision_log": []}
        fact2 = dict(fact1, fact_id="F000002", statement="收据5265845待核重复展示",
                     source_excerpt_ids=["Q2"], presentation="retained_not_displayed",
                     presentation_reason="手写待核", reading_status="unresolved",
                     proof_scope="underlying_fact_pending")
        rel = {"contract_version": CV, "relation_id": "R1", "relation_type": "duplicates",
               "from_type": "fact", "from_id": "F000001", "to_type": "fact", "to_id": "F000002",
               "basis": "同编号5265845重复展示", "review_status": "confirmed"}
        report, chronology = render_records([], [fact1, fact2], [], [rel], [])
        self.assertEqual(len(chronology["events"]), 1)
        event = chronology["events"][0]
        self.assertEqual(event["fact_ids"], ["F000001", "F000002"])
        self.assertEqual(event["pending_members"], ["F000002"])
        self.assertIn("含待核成员", report)
        self.assertIn("来源文本／原件待核", event["sources"])
        self.assertIn("待核成员", report)

        fact3 = dict(fact2, fact_id="F000003", source_excerpt_ids=["Q3"])
        fact4 = dict(fact2, fact_id="F000004", source_excerpt_ids=["Q4"], presentation="retained_not_displayed")
        rel2 = dict(rel, relation_id="R2", from_id="F000003", to_id="F000004")
        report2, chronology2 = render_records([], [fact3, fact4], [], [rel2], [])
        self.assertEqual(chronology2["events"], [])
        self.assertEqual(chronology2["pending_disclosure"][0]["fact_ids"], ["F000003", "F000004"])
        self.assertIn("待核重复组", report2)


if __name__ == "__main__":
    unittest.main(verbosity=2)
