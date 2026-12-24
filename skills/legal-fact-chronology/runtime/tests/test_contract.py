from __future__ import annotations

import sys
import unittest
from decimal import Decimal
from pathlib import Path

SKILL_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SKILL_ROOT))

from core.schema_engine import load_schema, validate_entity
from core.semantic_runtime import (detect_amount_conflicts, parse_chinese_amount_mentions,
                                   structured_field_issues)


class ContractTests(unittest.TestCase):
    def excerpt(self, version: str) -> dict:
        return {
            "contract_version": version,
            "excerpt_id": "Q000001",
            "material_id": "M001",
            "block_ids": ["B000001"],
            "locator": "第1行",
            "literal_text": "原文",
            "carrier_digest": "abc",
            "verification_status": "text_read",
            "verification_ref": None,
            "fact_ids": [],
        }

    def test_v2_rejects_unknown_fields(self) -> None:
        schema = load_schema(SKILL_ROOT / "schemas" / "fact-chronology-v2.schema.json")
        value = self.excerpt("fact-chronology-2.0")
        value["unapproved"] = True
        self.assertTrue(any("未知字段" in error for error in validate_entity("excerpt", value, schema, "Q")))

    def test_v1_schema_remains_readable(self) -> None:
        value = self.excerpt("fact-chronology-1.0")
        value.pop("contract_version")
        schema_v1 = load_schema(SKILL_ROOT / "schemas" / "fact-chronology-v1.schema.json")
        schema_v2 = load_schema(SKILL_ROOT / "schemas" / "fact-chronology-v2.schema.json")
        self.assertEqual(validate_entity("excerpt", value, schema_v1, "Q"), [])
        self.assertTrue(any("contract_version" in error for error in validate_entity("excerpt", value, schema_v2, "Q")))

    def test_v2_requires_explicit_contract_version(self) -> None:
        schema = load_schema(SKILL_ROOT / "schemas" / "fact-chronology-v2.schema.json")
        value = self.excerpt("fact-chronology-1.0")
        errors = validate_entity("excerpt", value, schema, "Q")
        self.assertTrue(any("非法枚举值" in error for error in errors))

    def fact(self, **overrides) -> dict:
        value = {
            "contract_version": "fact-chronology-2.0", "fact_id": "F000001",
            "statement": "周某支付1000元。", "person_ids": ["P0001"],
            "block_ids": ["B000001"], "time_text": "时间待核", "sort_time": None,
            "time_precision": "unknown", "time_role": "unknown",
            "presentation": "timeline", "evidence_form": "documentary",
            "content_nature": "other", "proof_scope": "content_recorded",
            "source_excerpt_ids": ["Q000001"], "material_ids": ["M001"],
            "reading_status": "text_read", "dispute_status": "unknown",
            "lifecycle_status": "active", "revision_log": [],
        }
        value.update(overrides)
        return value

    def test_v2_amount_and_quantity_require_decimal_string_objects(self) -> None:
        schema = load_schema(SKILL_ROOT / "schemas" / "fact-chronology-v2.schema.json")
        self.assertEqual(validate_entity("fact", self.fact(
            amount={"value": "1000.00", "currency": "CNY"},
            quantity={"value": "3", "unit": "张"}), schema, "F"), [])
        errors = validate_entity("fact", self.fact(
            amount={"value": 1000.0, "currency": "CNY"}), schema, "F")
        self.assertTrue(errors)
        self.assertTrue(any("不符合任一允许类型或结构" in error or "类型应为 string" in error
                            for error in errors))
        errors = validate_entity("fact", self.fact(
            amount={"value": "1,000.00", "currency": "CNY"}), schema, "F")
        self.assertTrue(errors)
        errors = validate_entity("fact", self.fact(
            quantity={"value": "3", "unit": "张", "extra": "x"}), schema, "F")
        self.assertTrue(errors)
        self.assertTrue(validate_entity("fact", self.fact(amount={"value": "1000"}), schema, "F"))
        self.assertTrue(validate_entity("fact", self.fact(quantity={"value": "3"}), schema, "F"))
        self.assertEqual(validate_entity("fact", self.fact(amount=None, quantity=None), schema, "F"), [])

    def test_chinese_amount_parse_and_upper_lower_conflict_detection(self) -> None:
        parsed = parse_chinese_amount_mentions("壹拾贰万叁仟肆佰伍拾陆元柒角捌分")
        self.assertEqual(len(parsed), 1)
        self.assertEqual(str(parsed[0][0]), "123456.78")
        self.assertEqual(parse_chinese_amount_mentions("贰拾伍万元整")[0][0], 250000)
        self.assertEqual(parse_chinese_amount_mentions("人民币壹佰元零伍分")[0][0], Decimal("100.05"))
        self.assertEqual(parse_chinese_amount_mentions("人民币壹佰零伍元整")[0][0], Decimal("105"))
        self.assertEqual(detect_amount_conflicts(["付款1000元；另一笔大写贰仟元整。"]), [])
        conflict = detect_amount_conflicts(["金额123456.79元，大写壹拾贰万叁仟肆佰伍拾陆元柒角捌分"])
        self.assertEqual(len(conflict), 1)
        self.assertEqual(conflict[0]["lower_texts"], ["123456.79元"])
        self.assertEqual(detect_amount_conflicts(
            ["金额123,456.78元，大写壹拾贰万叁仟肆佰伍拾陆元柒角捌分"]), [])
        issues = structured_field_issues(
            "收据载明金额1000元，大写壹仟元整。", [],
            {"amount": {"value": "1000.00", "currency": "CNY"},
             "dispute_status": "contested", "reading_status": "text_read",
             "proof_scope": "content_recorded"})
        self.assertEqual(issues, [])
        issues = structured_field_issues(
            "金额1000元，大写壹仟贰佰元整。", [],
            {"amount": {"value": "1000.00", "currency": "CNY"},
             "dispute_status": "unknown", "reading_status": "text_read",
             "proof_scope": "content_recorded"})
        self.assertTrue(any("金额小写与大写冲突" in issue for issue in issues))
        # Pending handwritten wording must not force an invented amount.
        self.assertEqual(structured_field_issues(
            "手写收据金额待核，无法辨认。", [],
            {"reading_status": "unresolved", "proof_scope": "underlying_fact_pending",
             "dispute_status": "unknown"}), [])
        self.assertEqual(structured_field_issues(
            "金额待核（2025年）", [],
            {"reading_status": "unresolved", "proof_scope": "underlying_fact_pending",
             "dispute_status": "unknown"}), [])
        # Date components must not be compared after deleting zeros.
        self.assertTrue(structured_field_issues(
            "材料日期为2025年10月01日。", [],
            {"time_text": "2025年1月1日", "time_precision": "exact",
             "sort_time": "2025-01-01T00:00:00+08:00", "reading_status": "text_read"}))
        # "9个点" is not a quantity of items.
        self.assertEqual(structured_field_issues(
            "聊天提到9个点，25号请款。", [],
            {"time_text": "2025年2月25日", "time_precision": "exact",
             "sort_time": "2025-02-25T00:00:00+08:00", "reading_status": "text_read",
             "proof_scope": "statement_made", "dispute_status": "unknown"}), [])

    def test_contract_docs_record_workflow_risk_and_issuer_rules(self) -> None:
        docs = "\n".join((SKILL_ROOT / name).read_text(encoding="utf-8") for name in (
            "workflow.md", "references/output-contract.md", "references/extraction-rules.md",
            "references/ocr-workflow.md", "references/person-identity-rules.md",
        ))
        for phrase in ("页内事项登记", "原子命题", "机器校验", "独立语义复核", "渲染",
                       "局部放大", "交叉核验", "开票人", "收据经手人", "手写收据",
                       "review-relation"):
            self.assertIn(phrase, docs, phrase)


if __name__ == "__main__":
    unittest.main()
