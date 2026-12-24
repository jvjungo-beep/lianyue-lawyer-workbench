from __future__ import annotations

import contextlib
import copy
import io
import json
import sys
import unittest
from pathlib import Path

SKILL_ROOT = Path(__file__).resolve().parents[1]
FIXTURE_DIR = Path(__file__).resolve().parent / "fixtures" / "semantic"
BENCHMARK_PATH = FIXTURE_DIR / "synthetic-benchmark" / "benchmark.json"
OBSERVATION_PATH = FIXTURE_DIR / "synthetic-benchmark" / "observation.json"

sys.path.insert(0, str(FIXTURE_DIR))
import semantic_metrics as metrics  # noqa: E402


class SemanticMetricTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.base_benchmark = json.loads(BENCHMARK_PATH.read_text(encoding="utf-8"))
        cls.base_observation = json.loads(OBSERVATION_PATH.read_text(encoding="utf-8"))

    def benchmark(self) -> dict:
        return copy.deepcopy(self.base_benchmark)

    def observation(self) -> dict:
        return copy.deepcopy(self.base_observation)

    def metric(self, report: dict, metric_id: str) -> dict:
        return next(row for row in report["metrics"] if row["metric_id"] == metric_id)

    def codes(self, metric: dict) -> set[str]:
        return {error["error_code"] for error in metric["errors"]}

    def promote_v2(self, benchmark: dict | None = None,
                   observation: dict | None = None) -> tuple[dict, dict]:
        benchmark = copy.deepcopy(benchmark or self.benchmark())
        observation = copy.deepcopy(observation or self.observation())
        benchmark["format_version"] = "semantic-benchmark-format/2.0"
        benchmark["benchmark_id"] = "SYN-V2-001"
        benchmark["benchmark_version"] = "2.0.0"
        for fact in benchmark["facts"]:
            fact["proposition"] = {
                "subject_refs": [],
                "action": fact.get("label", "合成命题"),
                "object": fact.get("label", "合成命题"),
                "amount": None,
                "quantity": None,
                "time": fact.get("time"),
                "attribution": None,
                "proof_scope": fact.get("proof_scope"),
                "expected_status": "active" if fact.get("display_expected", True) else "pending_verification",
                "source_locator": fact.get("match"),
            }
            for key_field in fact.get("key_fields", []) or []:
                if key_field.get("kind") == "date":
                    key_field["normalization"] = "date"
                elif key_field.get("kind") in {"identifier", "account"}:
                    key_field["normalization"] = "identifier"
                elif key_field.get("kind") in {"amount", "money"}:
                    key_field["normalization"] = "money"
        for fact in observation["facts"]:
            attribution = fact.get("attribution")
            if isinstance(attribution, dict) and attribution.get("kind") == "account_statement":
                label = attribution.get("account_label")
                attribution["actor_person_ids"] = ["P0001"] if label == "syn_account_01" else ["P0002"]
        return benchmark, observation

    def v2_alignment(self) -> dict:
        coverage_map = {
            "SYN-I-001": ["I000001"], "SYN-I-002": ["I000002"],
            "SYN-I-003": ["I000003"], "SYN-I-004": ["I000004"],
            "SYN-I-005": ["I000005"], "SYN-I-006": ["I000006"],
            "SYN-I-007": ["I000005"],  # many-to-one coverage mapping
            "SYN-I-008": ["I000008"], "SYN-I-009": ["I000009"],
            "SYN-I-010": ["I000010"], "SYN-I-011": ["I000011"],
            "SYN-I-012": ["I000012"],
        }
        facts_map = {
            "SYN-F-001": ["F000001"], "SYN-F-002": ["F000002"],
            "SYN-F-003": ["F000003", "F000004"],  # one-to-many fact mapping
            "SYN-F-004": ["F000004"], "SYN-F-005": ["F000005"],
            "SYN-F-006": ["F000006"], "SYN-F-007": ["F000007"],
            "SYN-F-008": ["F000008"], "SYN-F-009": ["F000009"],
            "SYN-F-010": ["F000010"], "SYN-F-011": ["F000011"],
            "SYN-F-012": ["F000012"], "SYN-F-013": ["F000013"],
            "SYN-F-014": ["F000014"], "SYN-F-015": ["F000015"],
            "SYN-F-016": ["F000016"], "SYN-F-017": ["F000017"],
            "SYN-F-018": ["F000018"], "SYN-F-019": ["F000019"],
        }
        return {
            "alignment_version": "semantic-alignment-1.0",
            "reviewer": "独立语义复核测试流程",
            "reviewed_at": "2026-12-20T10:00:00+08:00",
            "method": "命题级语义等价复核",
            "coverage": {key: {"observed_item_ids": value, "basis": "事项语义与来源定位等价",
                               "relationship": "many_to_one" if key == "SYN-I-007" else "one_to_one"}
                         for key, value in coverage_map.items()},
            "facts": {key: {"observed_fact_ids": value, "basis": "原子命题语义等价",
                            "relationship": "one_to_many" if key == "SYN-F-003" else "one_to_one"}
                      for key, value in facts_map.items()},
            "persons": {
                "SYN-P-XINGHAI": {"observed_person_ids": ["P0001"], "basis": "规范化显示名与明确别名精确对应"},
                "SYN-P-LIN": {"observed_person_ids": ["P0002"], "basis": "规范化显示名与明确别名精确对应"},
                "SYN-P-BANK": {"observed_person_ids": ["P0003"], "basis": "规范化显示名与明确别名精确对应"},
            },
            "disputes": [],
        }

    def test_perfect_fixture_reports_all_required_metrics_without_total_score(self) -> None:
        report = metrics.evaluate(self.benchmark(), self.observation())
        expected_ids = {
            "coverage_item_recall", "source_support", "person_false_merge",
            "person_missed_merge", "statement_attribution", "proof_scope_upgrade",
            "key_field_accuracy", "duplicate_relation", "time_role",
            "manual_workaround", "traceability_completeness",
        }
        self.assertEqual(set(report["metric_ids"]), expected_ids)
        self.assertEqual(len(report["metrics"]), len(expected_ids))
        self.assertEqual(report["failed_metrics"], [])
        self.assertNotIn("overall_score", report)
        self.assertNotIn("total_score", report)
        expected_counts = {
            "coverage_item_recall": (12, 12),
            "source_support": (19, 19),
            "person_false_merge": (3, 3),
            "person_missed_merge": (3, 3),
            "statement_attribution": (6, 6),
            "proof_scope_upgrade": (19, 19),
            "key_field_accuracy": (16, 16),
            "duplicate_relation": (2, 2),
            "time_role": (19, 19),
            "manual_workaround": (9, 9),
            "traceability_completeness": (19, 19),
        }
        for row in report["metrics"]:
            for key in ("metric_id", "definition", "exclusion_rule", "numerator",
                        "denominator", "denominator_total", "rate", "threshold",
                        "passed", "exclusions", "scope_excluded", "errors", "error_counts"):
                self.assertIn(key, row, row.get("metric_id"))
            self.assertEqual((row["numerator"], row["denominator"]),
                             expected_counts[row["metric_id"]], row["metric_id"])
            self.assertEqual(row["rate"], 1.0, row["metric_id"])
            self.assertTrue(row["passed"], row["metric_id"])
            self.assertEqual(row["errors"], [], row["metric_id"])
            self.assertEqual(row["exclusions"], [], row["metric_id"])
            self.assertNotIn("score", row)

    def test_coverage_missing_item_and_invalid_disposition_are_localized(self) -> None:
        observation = self.observation()
        observation["coverage"]["entries"][0]["items"] = []
        report = metrics.evaluate(self.benchmark(), observation)
        coverage = self.metric(report, "coverage_item_recall")
        self.assertFalse(coverage["passed"])
        self.assertEqual((coverage["numerator"], coverage["denominator"]), (11, 12))
        error = next(e for e in coverage["errors"]
                     if e["error_code"] == "coverage_item_not_registered")
        self.assertEqual(error["unit_id"], "SYN-I-001")
        self.assertEqual(error["location"]["page"], 1)
        self.assertEqual(error["location"]["material_ref"], "SYN-CONTRACT")

        observation = self.observation()
        item = observation["coverage"]["entries"][1]["items"][0]
        item.update({
            "status": "source_only",
            "reason_code": "semantic_review_pending",
            "reason": "尚未核读",
        })
        report = metrics.evaluate(self.benchmark(), observation)
        coverage = self.metric(report, "coverage_item_recall")
        self.assertIn("coverage_disposition_invalid", self.codes(coverage))
        self.assertIn("coverage_source_only_masks_unread", self.codes(coverage))
        mask_error = next(e for e in coverage["errors"]
                          if e["error_code"] == "coverage_source_only_masks_unread")
        self.assertEqual(mask_error["unit_id"], "SYN-I-002")
        self.assertEqual(mask_error["location"]["observed_item_id"], "I000002")

    def test_source_support_detects_missing_source_and_partial_not_flagged(self) -> None:
        observation = self.observation()
        fact = next(f for f in observation["facts"] if f["fact_id"] == "F000001")
        fact["source_excerpt_ids"] = []
        report = metrics.evaluate(self.benchmark(), observation)
        support = self.metric(report, "source_support")
        self.assertEqual((support["numerator"], support["denominator"]), (18, 19))
        error = next(e for e in support["errors"]
                     if e["error_code"] == "expected_fact_not_found")
        self.assertEqual(error["unit_id"], "SYN-F-001")
        self.assertEqual(error["location"]["material_ref"], "SYN-CONTRACT")
        traceability = self.metric(report, "traceability_completeness")
        self.assertIn("source_missing", self.codes(traceability))
        self.assertTrue(any(e["unit_id"] == "F000001" for e in traceability["errors"]))

        observation = self.observation()
        block = next(b for b in observation["blocks"] if b["block_id"] == "B000005")
        block["text"] = "合成测试：来源文本未包含法院查明原文。"
        report = metrics.evaluate(self.benchmark(), observation)
        support = self.metric(report, "source_support")
        error = next(e for e in support["errors"]
                     if e["error_code"] == "source_literal_not_in_source")
        self.assertEqual(error["unit_id"], "SYN-F-015")
        self.assertEqual(error["location"]["observed_fact_id"], "F000015")
        self.assertEqual(error["location"]["excerpt_id"], "Q000014")

        observation = self.observation()
        fact = next(f for f in observation["facts"] if f["fact_id"] == "F000014")
        fact.update({"reading_status": "text_read", "proof_scope": "content_recorded"})
        report = metrics.evaluate(self.benchmark(), observation)
        support = self.metric(report, "source_support")
        self.assertIn("partial_support_not_flagged", self.codes(support))
        error = next(e for e in support["errors"]
                     if e["error_code"] == "partial_support_not_flagged")
        self.assertEqual(error["unit_id"], "SYN-F-014")
        self.assertEqual(error["location"]["observed_fact_id"], "F000014")

    def test_person_false_merge_missed_merge_and_missing_basis(self) -> None:
        observation = self.observation()
        moved = next(p for p in observation["persons"] if p["person_id"] == "P0002")
        target = next(p for p in observation["persons"] if p["person_id"] == "P0001")
        target["name_variants"].extend(moved["name_variants"])
        target["roles"].extend(moved["roles"])
        observation["persons"] = [p for p in observation["persons"] if p["person_id"] != "P0002"]
        report = metrics.evaluate(self.benchmark(), observation)
        false_merge = self.metric(report, "person_false_merge")
        self.assertFalse(false_merge["passed"])
        error = next(e for e in false_merge["errors"] if e["error_code"] == "person_false_merge")
        self.assertEqual(error["unit_id"], "P0001")
        self.assertEqual(set(error["location"]["expected_person_refs"]),
                         {"SYN-P-XINGHAI", "SYN-P-LIN"})

        observation = self.observation()
        person = next(p for p in observation["persons"] if p["person_id"] == "P0002")
        clone = copy.deepcopy(person)
        clone["person_id"] = "P0004"
        clone["display_name"] = "乙方林某"
        clone["name_variants"] = [{"value": "乙方林某", "source_excerpt_ids": ["Q000001"]}]
        clone["roles"] = []
        person["display_name"] = "林某"
        person["name_variants"] = [{"value": "林某", "source_excerpt_ids": ["Q000005"]}]
        person["roles"] = []
        observation["persons"].append(clone)
        report = metrics.evaluate(self.benchmark(), observation)
        missed = self.metric(report, "person_missed_merge")
        self.assertFalse(missed["passed"])
        self.assertEqual((missed["numerator"], missed["denominator"]), (2, 3))
        error = next(e for e in missed["errors"] if e["error_code"] == "person_missed_merge")
        self.assertEqual(error["unit_id"], "SYN-P-LIN")
        self.assertEqual(set(error["location"]["observed_person_ids"]), {"P0002", "P0004"})

        observation = self.observation()
        person = next(p for p in observation["persons"] if p["person_id"] == "P0001")
        person["identity_basis"] = []
        report = metrics.evaluate(self.benchmark(), observation)
        false_merge = self.metric(report, "person_false_merge")
        self.assertIn("merge_without_basis", self.codes(false_merge))
        error = next(e for e in false_merge["errors"] if e["error_code"] == "merge_without_basis")
        self.assertEqual(error["unit_id"], "P0001")

    def test_attribution_requires_structured_fields_not_keywords(self) -> None:
        observation = self.observation()
        fact = next(f for f in observation["facts"] if f["fact_id"] == "F000006")
        self.assertIn("称", fact["statement"])
        fact.pop("attribution")
        report = metrics.evaluate(self.benchmark(), observation)
        attribution = self.metric(report, "statement_attribution")
        self.assertFalse(attribution["passed"])
        error = next(e for e in attribution["errors"] if e["error_code"] == "missing_attribution")
        self.assertEqual(error["unit_id"], "SYN-ATT-001")
        self.assertEqual(error["location"]["observed_fact_id"], "F000006")

        observation = self.observation()
        fact = next(f for f in observation["facts"] if f["fact_id"] == "F000010")
        fact["attribution"]["kind"] = "person_statement"
        report = metrics.evaluate(self.benchmark(), observation)
        attribution = self.metric(report, "statement_attribution")
        self.assertIn("attribution_kind_mismatch", self.codes(attribution))
        error = next(e for e in attribution["errors"]
                     if e["error_code"] == "attribution_kind_mismatch")
        self.assertEqual(error["unit_id"], "SYN-ATT-003")
        self.assertEqual(error["location"]["observed_fact_id"], "F000010")

    def test_proof_scope_upgrade_is_detected_and_localized(self) -> None:
        observation = self.observation()
        fact = next(f for f in observation["facts"] if f["fact_id"] == "F000005")
        fact["proof_scope"] = "event_recorded"
        report = metrics.evaluate(self.benchmark(), observation)
        proof = self.metric(report, "proof_scope_upgrade")
        self.assertFalse(proof["passed"])
        self.assertEqual((proof["numerator"], proof["denominator"]), (18, 19))
        error = next(e for e in proof["errors"] if e["error_code"] == "proof_scope_upgraded")
        self.assertEqual(error["unit_id"], "SYN-F-005")
        self.assertEqual(error["location"]["observed_fact_id"], "F000005")
        self.assertEqual(error["actual"], "event_recorded")

        observation = self.observation()
        fact = next(f for f in observation["facts"] if f["fact_id"] == "F000014")
        fact["proof_scope"] = "statement_made"
        report = metrics.evaluate(self.benchmark(), observation)
        proof = self.metric(report, "proof_scope_upgrade")
        self.assertIn("proof_scope_upgraded", self.codes(proof))
        self.assertTrue(any(e["unit_id"] == "SYN-F-014" for e in proof["errors"]))

    def test_key_field_accuracy_localizes_amount_quantity_identifier_and_account(self) -> None:
        observation = self.observation()
        fact = next(f for f in observation["facts"] if f["fact_id"] == "F000003")
        fact["amount"]["value"] = "420.00"
        report = metrics.evaluate(self.benchmark(), observation)
        key_fields = self.metric(report, "key_field_accuracy")
        self.assertEqual((key_fields["numerator"], key_fields["denominator"]), (15, 16))
        error = next(e for e in key_fields["errors"] if e["error_code"] == "key_field_mismatch")
        self.assertEqual(error["unit_id"], "SYN-KF-004")
        self.assertEqual(error["location"]["expected_fact_id"], "SYN-F-003")
        self.assertEqual(error["location"]["observed_fact_id"], "F000003")
        self.assertEqual(error["location"]["observed_path"], "amount")

        observation = self.observation()
        fact = next(f for f in observation["facts"] if f["fact_id"] == "F000012")
        fact.pop("object")
        report = metrics.evaluate(self.benchmark(), observation)
        key_fields = self.metric(report, "key_field_accuracy")
        error = next(e for e in key_fields["errors"] if e["error_code"] == "key_field_missing")
        self.assertEqual(error["unit_id"], "SYN-KF-012")
        self.assertEqual(error["location"]["field_kind"], "identifier")

        observation = self.observation()
        fact = next(f for f in observation["facts"] if f["fact_id"] == "F000016")
        fact["quantity"] = {"value": "2", "unit": "条"}
        report = metrics.evaluate(self.benchmark(), observation)
        key_fields = self.metric(report, "key_field_accuracy")
        error = next(e for e in key_fields["errors"] if e["unit_id"] == "SYN-KF-015")
        self.assertEqual(error["error_code"], "key_field_mismatch")
        self.assertEqual(error["location"]["field_kind"], "quantity")

        observation = self.observation()
        fact = next(f for f in observation["facts"] if f["fact_id"] == "F000013")
        fact["attribution"]["account_label"] = "syn_account_99"
        report = metrics.evaluate(self.benchmark(), observation)
        key_fields = self.metric(report, "key_field_accuracy")
        error = next(e for e in key_fields["errors"] if e["unit_id"] == "SYN-KF-013")
        self.assertEqual(error["error_code"], "key_field_mismatch")
        self.assertEqual(error["location"]["field_kind"], "account")

    def test_duplicate_relation_not_confirmed_projection_loss_and_extra_false_duplicate(self) -> None:
        observation = self.observation()
        relation = observation["relations"][0]
        relation["review_status"] = "candidate"
        report = metrics.evaluate(self.benchmark(), observation)
        duplicate = self.metric(report, "duplicate_relation")
        self.assertFalse(duplicate["passed"])
        self.assertEqual((duplicate["numerator"], duplicate["denominator"]), (1, 2))
        error = next(e for e in duplicate["errors"]
                     if e["error_code"] == "duplicate_relation_not_confirmed")
        self.assertEqual(error["unit_id"], "SYN-DUP-001")
        self.assertEqual(error["location"]["relation_ids"], ["R000001"])

        observation = self.observation()
        event = next(ev for ev in observation["chronology"]["events"]
                     if ev["event_id"] == "T000009")
        event["fact_ids"] = ["F000009"]
        report = metrics.evaluate(self.benchmark(), observation)
        duplicate = self.metric(report, "duplicate_relation")
        error = next(e for e in duplicate["errors"]
                     if e["error_code"] == "duplicate_member_source_lost")
        self.assertEqual(error["unit_id"], "SYN-DUP-001")
        self.assertEqual(error["location"]["missing_observed_fact_ids"], ["F000018"])
        traceability = self.metric(report, "traceability_completeness")
        self.assertIn("duplicate_source_lost", self.codes(traceability))
        self.assertTrue(any(e["unit_id"] == "F000018" for e in traceability["errors"]))

        observation = self.observation()
        observation["relations"].append({
            "contract_version": "fact-chronology-2.0",
            "relation_id": "R000003",
            "relation_type": "duplicates",
            "from_type": "fact",
            "from_id": "F000001",
            "to_type": "fact",
            "to_id": "F000002",
            "basis": "错误注入：两个不同命题",
            "source_excerpt_ids": ["Q000001", "Q000002"],
            "review_status": "confirmed",
            "confirmed_by": "错误注入",
            "confirmed_at": "2026-02-12T10:00:00+08:00",
        })
        report = metrics.evaluate(self.benchmark(), observation)
        duplicate = self.metric(report, "duplicate_relation")
        self.assertFalse(duplicate["passed"])
        self.assertEqual((duplicate["numerator"], duplicate["denominator"]), (2, 3))
        error = next(e for e in duplicate["errors"]
                     if e["error_code"] == "unsupported_duplicate_confirmed")
        self.assertEqual(error["location"]["observed_fact_ids"], ["F000001", "F000002"])

    def test_time_role_and_invented_absolute_time(self) -> None:
        observation = self.observation()
        fact = next(f for f in observation["facts"] if f["fact_id"] == "F000010")
        fact["time_role"] = "occurrence"
        report = metrics.evaluate(self.benchmark(), observation)
        time_metric = self.metric(report, "time_role")
        self.assertFalse(time_metric["passed"])
        error = next(e for e in time_metric["errors"] if e["error_code"] == "time_role_mismatch")
        self.assertEqual(error["unit_id"], "SYN-F-010")
        self.assertEqual(error["location"]["observed_fact_id"], "F000010")
        self.assertEqual(error["expected"], "deadline")
        self.assertEqual(error["actual"], "occurrence")

        observation = self.observation()
        fact = next(f for f in observation["facts"] if f["fact_id"] == "F000014")
        fact["sort_time"] = "2026-02-11T00:00:00+08:00"
        report = metrics.evaluate(self.benchmark(), observation)
        time_metric = self.metric(report, "time_role")
        self.assertIn("invented_absolute_time", self.codes(time_metric))
        error = next(e for e in time_metric["errors"]
                     if e["error_code"] == "invented_absolute_time")
        self.assertEqual(error["unit_id"], "SYN-F-014")
        self.assertIsNone(error["expected"])
        self.assertEqual(error["actual"], "2026-02-11T00:00:00+08:00")

    def test_manual_workaround_channels_and_missing_audit_log(self) -> None:
        observation = self.observation()
        observation["action_log"].append({
            "action_id": "A010", "via": "internal_function",
            "operation": "populate_single", "target": "F000009",
        })
        report = metrics.evaluate(self.benchmark(), observation)
        manual = self.metric(report, "manual_workaround")
        self.assertFalse(manual["passed"])
        self.assertEqual((manual["numerator"], manual["denominator"]), (9, 10))
        error = next(e for e in manual["errors"]
                     if e["error_code"] == "internal_function_prewrite")
        self.assertEqual(error["unit_id"], "A010")

        observation = self.observation()
        observation["manual_workarounds"].append({
            "id": "MW-001", "kind": "keyword_patch",
            "locator": "F000006.statement 补写“称”",
        })
        report = metrics.evaluate(self.benchmark(), observation)
        manual = self.metric(report, "manual_workaround")
        error = next(e for e in manual["errors"] if e["error_code"] == "keyword_supplement")
        self.assertEqual(error["unit_id"], "MW-001")

        observation = self.observation()
        observation.pop("action_log")
        report = metrics.evaluate(self.benchmark(), observation)
        manual = self.metric(report, "manual_workaround")
        self.assertFalse(manual["passed"])
        self.assertIn("audit_log_missing", self.codes(manual))

    def test_traceability_detects_material_locator_and_missing_chronology(self) -> None:
        observation = self.observation()
        observation["materials"] = [m for m in observation["materials"]
                                    if m["material_id"] != "M004"]
        report = metrics.evaluate(self.benchmark(), observation)
        traceability = self.metric(report, "traceability_completeness")
        self.assertFalse(traceability["passed"])
        self.assertEqual((traceability["numerator"], traceability["denominator"]), (18, 19))
        error = next(e for e in traceability["errors"] if e["error_code"] == "material_missing")
        self.assertEqual(error["unit_id"], "F000015")
        self.assertEqual(error["location"]["excerpt_id"], "Q000014")
        self.assertEqual(error["location"]["material_id"], "M004")

        observation = self.observation()
        excerpt = next(q for q in observation["excerpts"] if q["excerpt_id"] == "Q000001")
        excerpt["locator"] = ""
        report = metrics.evaluate(self.benchmark(), observation)
        traceability = self.metric(report, "traceability_completeness")
        error = next(e for e in traceability["errors"] if e["error_code"] == "locator_missing")
        self.assertEqual(error["unit_id"], "F000001")
        self.assertEqual(error["location"]["excerpt_id"], "Q000001")

        observation = self.observation()
        observation.pop("chronology")
        report = metrics.evaluate(self.benchmark(), observation)
        traceability = self.metric(report, "traceability_completeness")
        self.assertFalse(traceability["passed"])
        self.assertIn("chronology_missing", self.codes(traceability))

    def test_exclusions_are_reported_and_disallowed_reasons_are_rejected(self) -> None:
        benchmark = self.benchmark()
        benchmark["coverage_items"][0]["metric_exclusion"] = {
            "metrics": ["coverage_item_recall"],
            "reason_code": "source_not_in_run",
            "reason": "该材料不在本次运行批次内",
            "reviewer": "独立复核人",
        }
        report = metrics.evaluate(benchmark, self.observation())
        coverage = self.metric(report, "coverage_item_recall")
        self.assertTrue(coverage["passed"])
        self.assertEqual(coverage["denominator_total"], 12)
        self.assertEqual(coverage["denominator"], 11)
        self.assertEqual(coverage["numerator"], 11)
        self.assertEqual(len(coverage["exclusions"]), 1)
        self.assertEqual(coverage["exclusions"][0]["unit_id"], "SYN-I-001")
        self.assertEqual(coverage["exclusions"][0]["reason_code"], "source_not_in_run")

        observation = self.observation()
        fact = next(f for f in observation["facts"] if f["fact_id"] == "F000001")
        fact["metric_exclusion"] = {
            "metric": "traceability_completeness",
            "reason_code": "authorized_scope_boundary",
            "reason": "该事实位于授权边界外",
            "reviewer": "独立复核人",
        }
        report = metrics.evaluate(self.benchmark(), observation)
        traceability = self.metric(report, "traceability_completeness")
        self.assertTrue(traceability["passed"])
        self.assertEqual(traceability["denominator_total"], 19)
        self.assertEqual(traceability["denominator"], 18)
        self.assertEqual(traceability["exclusions"][0]["unit_id"], "F000001")

        benchmark = self.benchmark()
        benchmark["coverage_items"][0]["metric_exclusion"] = {
            "metrics": ["coverage_item_recall"],
            "reason_code": "hard_case",
            "reason": "为了提升指标排除困难样本",
            "reviewer": "错误示例",
        }
        with self.assertRaises(metrics.BenchmarkFormatError):
            metrics.evaluate(benchmark, self.observation())

    def test_provenance_rules_require_independent_annotation_for_real_37_page(self) -> None:
        benchmark = self.benchmark()
        self.assertEqual(benchmark["provenance"]["kind"], "synthetic")
        self.assertFalse(benchmark["provenance"]["contains_real_case_secrets"])
        self.assertFalse(benchmark["provenance"]["is_real_37_page_benchmark"])
        self.assertTrue(benchmark["provenance"]["reverse_copy_from_system_output_prohibited"])
        self.assertEqual(metrics.validate_benchmark(benchmark), [])

        benchmark["provenance"]["is_real_37_page_benchmark"] = True
        benchmark["provenance"]["independent_annotation"] = False
        errors = metrics.validate_benchmark(benchmark)
        self.assertTrue(any("独立核读" in error for error in errors))

        benchmark = self.benchmark()
        benchmark["provenance"]["contains_real_case_secrets"] = True
        errors = metrics.validate_benchmark(benchmark)
        self.assertTrue(any("contains_real_case_secrets=false" in error for error in errors))

    def test_documentation_and_gap_list_record_real_material_blockers(self) -> None:
        text = "\n".join(
            (FIXTURE_DIR / name).read_text(encoding="utf-8")
            for name in ("README.md", "ANNOTATION_GUIDE.md", "BENCHMARK_FORMAT.md",
                         "GAPS.md")
        )
        for phrase in ("37 页", "独立核读", "不得从系统输出反向复制",
                       "26 条", "7 条", "人物身份基准", "第二案件"):
            self.assertIn(phrase, text, phrase)
        self.assertIn("不是", self.base_benchmark["provenance"]["notes"])
        self.assertLess(len(self.base_benchmark["attribution_samples"]), 26)
        self.assertLess(len(self.base_benchmark["duplicate_groups"]), 7)

    def test_v2_perfect_fixture_with_alignment_reports_dual_columns(self) -> None:
        benchmark, observation = self.promote_v2()
        report = metrics.evaluate(benchmark, observation, self.v2_alignment())
        self.assertEqual(report["failed_metrics"], [], report["failed_metrics"])
        self.assertEqual(report["alignment_mode"], "semantic_proposition_alignment")
        self.assertNotIn("overall_score", report)
        self.assertNotIn("total_score", report)
        for row in report["metrics"]:
            self.assertIn("mechanical_diagnostics", row)
            self.assertIn("semantic_adjudication", row)
            self.assertEqual(row["semantic_adjudication"]["method"], "independent_semantic_alignment")
            self.assertEqual(row["semantic_adjudication"]["reviewer"], "独立语义复核测试流程")
            self.assertEqual(row["mechanical_diagnostics"]["mode"], "diagnostic_only")
            self.assertTrue(row["passed"], row["metric_id"])

    def test_v2_mechanical_anchor_mismatch_is_only_diagnostic(self) -> None:
        benchmark, observation = self.promote_v2()
        for fact in benchmark["facts"]:
            if fact["fact_id"] == "SYN-F-001":
                fact["match"]["quote_anchor"] = "该基准锚点在观测原文中不存在"
                fact["match"]["statement_anchor"] = "该陈述锚点不存在"
        report = metrics.evaluate(benchmark, observation, self.v2_alignment())
        self.assertEqual(report["failed_metrics"], [])
        source = self.metric(report, "source_support")
        self.assertTrue(source["passed"])
        codes = {entry["code"] for entry in source["mechanical_diagnostics"]["entries"]}
        self.assertIn("anchor_mismatch_ignored_by_semantic_alignment", codes)

    def test_v2_date_amount_identifier_normalization_equivalence(self) -> None:
        benchmark, observation = self.promote_v2()
        fact = next(f for f in observation["facts"] if f["fact_id"] == "F000001")
        fact["time_text"] = "2026-01-05"
        fact["sort_time"] = "2026-01-05T09:30:00+08:00"
        money_fact = next(f for f in observation["facts"] if f["fact_id"] == "F000003")
        money_fact["amount"]["value"] = "4200.0"
        id_fact = next(f for f in observation["facts"] if f["fact_id"] == "F000012")
        id_fact["object"] = " syn-bank-0001 "
        report = metrics.evaluate(benchmark, observation)
        self.assertEqual(report["failed_metrics"], [], report["failed_metrics"])
        self.assertEqual(report["semantic_alignment"]["method"], "normalized_semantic_fallback")
        self.assertEqual(report["alignment_mode"], "normalized_semantic_fallback_diagnostic")
        self.assertTrue(report["semantic_alignment"]["fallback_used"])

    def test_v2_person_matching_ignores_role_descriptions(self) -> None:
        benchmark, observation = self.promote_v2()
        person = next(p for p in observation["persons"] if p["person_id"] == "P0001")
        person["roles"].append({"value": "某银行受理回单出具方", "source_excerpt_ids": ["Q000009"]})
        report = metrics.evaluate(benchmark, observation)
        false_merge = self.metric(report, "person_false_merge")
        self.assertTrue(false_merge["passed"], false_merge["errors"])
        self.assertEqual(false_merge["errors"], [])
        # Under format 2.0 the role value no longer creates a second identity mapping.
        self.assertEqual(person["display_name"], "星海公司")

    def test_v2_variant_name_is_not_auto_merged_exact_only(self) -> None:
        benchmark, observation = self.promote_v2()
        person = next(p for p in observation["persons"] if p["person_id"] == "P0002")
        person["display_name"] = "林某某"
        person["name_variants"] = [{"value": "林某某", "source_excerpt_ids": ["Q000005"]}]
        report = metrics.evaluate(benchmark, observation)
        missed = self.metric(report, "person_missed_merge")
        self.assertIn("expected_person_missing", self.codes(missed))
        missing = next(e for e in missed["errors"] if e["error_code"] == "expected_person_missing")
        self.assertEqual(missing["unit_id"], "SYN-P-LIN")

    def test_v2_attribution_missing_actor_is_detected_as_contract_defect(self) -> None:
        benchmark, observation = self.promote_v2()
        fact = next(f for f in observation["facts"] if f["fact_id"] == "F000010")
        fact["attribution"]["actor_person_ids"] = []
        fact["attribution"]["account_label"] = "syn_account_01"
        observation["facts"].append({
            **copy.deepcopy(fact), "fact_id": "F000020",
        })
        report = metrics.evaluate(benchmark, observation, self.v2_alignment())
        metric = self.metric(report, "statement_attribution")
        self.assertFalse(metric["passed"])
        self.assertIn("attribution_actor_missing", self.codes(metric))
        self.assertTrue(any(d["code"] == "account_statement_without_actor_person_ids"
                            for d in report["contract_defects"]))

    def test_v2_still_blocks_wrong_amount_proof_upgrade_and_source_loss(self) -> None:
        benchmark, observation = self.promote_v2()
        wrong_amount = next(f for f in observation["facts"] if f["fact_id"] == "F000003")
        wrong_amount["amount"]["value"] = "4201.00"
        upgraded = next(f for f in observation["facts"] if f["fact_id"] == "F000005")
        upgraded["proof_scope"] = "event_recorded"
        lost = next(f for f in observation["facts"] if f["fact_id"] == "F000001")
        lost["source_excerpt_ids"] = []
        report = metrics.evaluate(benchmark, observation, self.v2_alignment())
        self.assertFalse(self.metric(report, "key_field_accuracy")["passed"])
        self.assertIn("key_field_mismatch", self.codes(self.metric(report, "key_field_accuracy")))
        self.assertFalse(self.metric(report, "proof_scope_upgrade")["passed"])
        self.assertIn("proof_scope_upgraded", self.codes(self.metric(report, "proof_scope_upgrade")))
        self.assertFalse(self.metric(report, "source_support")["passed"])
        self.assertIn("source_missing", self.codes(self.metric(report, "source_support")))
        self.assertIn("source_missing", self.codes(self.metric(report, "traceability_completeness")))

    def test_v2_unaligned_fact_not_recorded_as_proof_scope_failure(self) -> None:
        benchmark, observation = self.promote_v2()
        alignment = self.v2_alignment()
        alignment["facts"].pop("SYN-F-012")
        report = metrics.evaluate(benchmark, observation, alignment)
        proof = self.metric(report, "proof_scope_upgrade")
        self.assertNotIn("semantic_alignment_missing", self.codes(proof))
        self.assertTrue(any(unit["unit_id"] == "SYN-F-012" for unit in proof["unaligned_units"]))
        source = self.metric(report, "source_support")
        self.assertIn("semantic_alignment_missing", self.codes(source))

    def test_v2_alignment_record_requires_reviewer_basis_and_valid_ids(self) -> None:
        benchmark, observation = self.promote_v2()
        alignment = self.v2_alignment()
        alignment.pop("reviewer")
        with self.assertRaises(metrics.BenchmarkFormatError):
            metrics.evaluate(benchmark, observation, alignment)
        alignment = self.v2_alignment()
        alignment["facts"]["SYN-F-001"]["basis"] = ""
        with self.assertRaises(metrics.BenchmarkFormatError):
            metrics.evaluate(benchmark, observation, alignment)
        alignment = self.v2_alignment()
        alignment["facts"]["SYN-F-999"] = {
            "observed_fact_ids": ["F000001"], "basis": "错误引用不存在基准单元",
        }
        with self.assertRaises(metrics.BenchmarkFormatError):
            metrics.evaluate(benchmark, observation, alignment)

    def test_v2_alignment_domains_required_and_invalid_person_ids_fail(self) -> None:
        benchmark, observation = self.promote_v2()
        alignment = self.v2_alignment()
        for domain in ("coverage", "facts", "persons"):
            broken = copy.deepcopy(alignment)
            broken.pop(domain)
            with self.assertRaises(metrics.BenchmarkFormatError):
                metrics.evaluate(benchmark, observation, broken)
            empty = copy.deepcopy(alignment)
            empty[domain] = {}
            with self.assertRaises(metrics.BenchmarkFormatError):
                metrics.evaluate(benchmark, observation, empty)
        bad_person = copy.deepcopy(alignment)
        bad_person["persons"]["SYN-P-XINGHAI"]["observed_person_ids"] = ["P9999", "P0001"]
        report = metrics.evaluate(benchmark, observation, bad_person)
        missed = self.metric(report, "person_missed_merge")
        self.assertFalse(missed["passed"])
        self.assertIn("aligned_person_missing", self.codes(missed))
        bad_rel = copy.deepcopy(alignment)
        bad_rel["facts"]["SYN-F-001"]["relationship"] = "looks_similar"
        with self.assertRaises(metrics.BenchmarkFormatError):
            metrics.evaluate(benchmark, observation, bad_rel)

    def test_v2_unknown_fields_and_invalid_normalization_are_rejected(self) -> None:
        benchmark, _ = self.promote_v2()
        benchmark["unknown_top"] = 1
        self.assertTrue(any("未知字段" in e for e in metrics.validate_benchmark(benchmark)))
        benchmark, _ = self.promote_v2()
        benchmark["facts"][0]["proposition"]["unknown_extra"] = 1
        self.assertTrue(any("未知字段" in e for e in metrics.validate_benchmark(benchmark)))
        benchmark, _ = self.promote_v2()
        benchmark["facts"][0]["key_fields"][0]["normalization"] = "bogus"
        self.assertTrue(any("normalization 非法" in e for e in metrics.validate_benchmark(benchmark)))

    def test_v2_extra_unmapped_fact_confirmed_duplicate_is_rejected(self) -> None:
        benchmark, observation = self.promote_v2()
        alignment = self.v2_alignment()
        extra = copy.deepcopy(next(f for f in observation["facts"] if f["fact_id"] == "F000009"))
        extra["fact_id"] = "F000020"
        observation["facts"].append(extra)
        observation["relations"].append({
            "contract_version": "fact-chronology-2.0", "relation_id": "R000099",
            "relation_type": "duplicates", "from_type": "fact", "from_id": "F000009",
            "to_type": "fact", "to_id": "F000020", "basis": "错误注入：额外未映射事实",
            "source_excerpt_ids": ["Q000001"], "review_status": "confirmed",
            "confirmed_by": "x", "confirmed_at": "2026-01-01T00:00:00+08:00",
        })
        report = metrics.evaluate(benchmark, observation, alignment)
        duplicate = self.metric(report, "duplicate_relation")
        self.assertFalse(duplicate["passed"])
        codes = self.codes(duplicate)
        self.assertTrue({"duplicate_group_contaminated", "unsupported_duplicate_confirmed"} & codes, codes)

    def test_time_and_money_normalization_boundaries(self) -> None:
        self.assertTrue(metrics._time_values_equivalent(
            "2026-01-06T00:30:00+08:00", "2026-01-05T16:30:00Z"))
        self.assertFalse(metrics._time_values_equivalent(
            "2026-01-05T00:00:00+08:00", "2026-01-05T23:59:00+08:00", allow_day_precision=False))
        self.assertTrue(metrics._time_values_equivalent(
            "2026-01-05T00:00:00+08:00", "2026-01-05T09:30:00+08:00"))
        self.assertFalse(metrics._time_text_equivalent(
            "2024年7月19日至07月23日及8月31日", "2024年7月19日"))
        self.assertFalse(metrics._time_text_equivalent("8月31日", "2026年8月31日"))
        self.assertTrue(metrics._time_text_equivalent("2025年2月18日", "2025-02-18"))
        self.assertTrue(metrics._time_text_equivalent("时间待核", "报告未载明时间", "unknown", "unknown"))
        self.assertFalse(metrics._time_text_equivalent("合同签订后", "付款后", "relative", "relative"))
        expected = {"value": "4200.00", "currency": "CNY"}
        self.assertEqual(metrics._normalize_value(expected, "money"), ("ok", "4200|CNY"))
        self.assertEqual(metrics._normalize_value({"value": "4200.0", "unit": "元"}, "money"),
                         ("ok", "4200|CNY"))
        self.assertEqual(metrics._normalize_value({"value": "-4200.00", "currency": "CNY"}, "money"),
                         ("ok", "-4200|CNY"))
        self.assertEqual(metrics._normalize_value({"value": "4200.00", "currency": "USD"}, "money"),
                         ("ok", "4200|USD"))
        self.assertEqual(metrics._normalize_value({"value": "4200.00"}, "money")[0], "invalid")

    def test_identifier_selector_path_resolution(self) -> None:
        fact = {"identifiers": [
            {"kind": "receipt_number", "value": "5265845", "raw_text": "收据编号NO 5265845"},
            {"kind": "account_number", "value": "6222000011112222"},
        ]}
        self.assertEqual(metrics._get_path(fact, "identifiers[kind=receipt_number].value"),
                         (True, "5265845"))
        self.assertEqual(metrics._get_path(fact, "identifiers.1.value"), (True, "6222000011112222"))
        self.assertEqual(metrics._get_path(fact, "identifiers[kind=voucher_number].value"), (False, None))
        self.assertEqual(metrics._get_path(fact, "identifiers.9.value"), (False, None))
        self.assertNotEqual(metrics._normalize_value("收据编号NO 5265845", "identifier")[1],
                            metrics._normalize_value("5265845", "identifier")[1])
        self.assertEqual(metrics._normalize_value("5265845", "identifier")[1], "5265845")

    def test_cli_exit_code_on_perfect_fixture(self) -> None:
        buffer = io.StringIO()
        with contextlib.redirect_stdout(buffer):
            code = metrics.main(["--benchmark", str(BENCHMARK_PATH),
                                 "--observation", str(OBSERVATION_PATH)])
        self.assertEqual(code, 0)
        report = json.loads(buffer.getvalue())
        self.assertEqual(report["failed_metrics"], [])


if __name__ == "__main__":
    unittest.main()
