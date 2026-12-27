"""仅用合成回答核验净额采用口径。"""
import tempfile
import unittest
from decimal import Decimal
from pathlib import Path

from test_v19_intake_interaction import amount_value, intake_data, question

from build_evidence_bundle import (
    _field_binding_amount_errors, _field_binding_question_errors, _intake_clarification_gate,
    _load_json, _numeric_amount,
)


def amount_errors(field="amount.claimed", *, net=80, adopted=80, kind="net_outstanding",
                  status="resolved", expression="100-19.992", result=80.004):
    return _field_binding_amount_errors({
        "field_key": field,
        "answer_binding": {
            "resolution_status": status,
            "normalized_value": {
                "amount_kind": kind, "net_outstanding": net, "adopted_amount": adopted,
                "historical_payments_already_deducted": True, "deduct_historical_payments": False,
                "source_amounts": [{"amount": 100, "source_ref": "合成凭证"}],
                "calculation_results": [
                    {"expression": "100-20", "result": 80, "source_refs": ["合成凭证"]},
                    {"expression": expression, "result": result, "source_refs": ["合成凭证"]},
                ],
            },
        },
    })


class NetAmountTests(unittest.TestCase):
    def test_each_computed_result_must_match_both_net_and_adopted(self):
        for field in ("amount.claimed", "主张本金"):
            for net, adopted in ((80, 80), (80.004, 80), (80, 80.004)):
                with self.subTest(field=field, net=net, adopted=adopted):
                    errors = amount_errors(field, net=net, adopted=adopted)
                    self.assertEqual(len(errors), 1)
                    self.assertIn("所有 calculation_results", errors[0])

    def test_existing_tolerance_and_other_selection_states_are_unchanged(self):
        self.assertEqual(amount_errors(expression="100-19.996"), [])
        self.assertEqual(amount_errors(kind="gross_due"), [])
        self.assertEqual(amount_errors(status="ambiguous"), [])
        self.assertTrue(amount_errors(expression="100-19.996", result=80.008))

    def test_exact_decimal_boundaries_in_question_and_continue_gate(self):
        for base in (50, 80):
            for sign in (-1, 1):
                for delta, accepted in (("0.0049", True), ("0.005", True), ("0.0051", False), ("0.008", False)):
                    offset = sign * Decimal(delta)
                    edge = base + offset
                    middle = str(base + offset / 2)
                    # 分别只让一对差值达到边界。首项始终正确，第二项必须单独复算。
                    for check, computed, declared, net, adopted, paid in (
                        ("expression 与 result", edge, base, middle, middle, 100 - base),
                        ("与 adopted_amount", middle, middle, edge, base, 100 - edge),
                        ("所有 calculation_results", edge, middle, base, base, 100 - base),
                        ("gross_due", base, base, base, base, 100 - edge),
                    ):
                        with self.subTest(base=base, sign=sign, delta=delta, check=check):
                            value = amount_value()
                            value.update(gross_due="0.01万元", historical_paid=str(paid),
                                         net_outstanding=str(net), adopted_amount=str(adopted),
                                         calculation_results=[
                                             dict(expression=str(middle), result=middle, source_refs=["M-A1"]),
                                             dict(expression=f"90+10-{100 - Decimal(computed)}", result=str(declared),
                                                  source_refs=["M-A2"]),
                                         ])
                            item = question("Q1", category="金额", entity_ref="合成",
                                            field_key="amount.claimed", text="本次金额采用哪一口径？",
                                            raw_response=f"采用净额{adopted}元", normalized_value=value)
                            errors, status = _field_binding_question_errors(
                                item, category="金额", choice="provided", seen_question_ids=set(),
                                binding_statuses={}, field_history={}, registered_source_ids={"M-A1", "M-A2"})
                            blockers, issues = _intake_clarification_gate(intake_data([[item]]))
                            self.assertEqual((status, issues), ("resolved", []))
                            for messages in (errors, blockers):
                                self.assertEqual(len(messages), int(not accepted), messages)
                                if not accepted:
                                    self.assertIn(check, messages[0])

    def test_complete_currency_values_and_decimal_expressions(self):
        for value, exact in (("￥50.005元", "50.005"), ("人民币：１，２３０．０５元", "1230.05"),
                             ("５０．００５１元", "50.0051"), ("50元5角", "50.5"), ("50元零壹分", "50.01"),
                             ("５０元伍角肆分", "50.54"), ("人民币 2 万元整", "20000"), ("0.05千元", "50")):
            with self.subTest(value=value):
                self.assertEqual(_numeric_amount(value), Decimal(exact))
        for value in ("50元5", "50元另付1元", "50.0.01元", "50元+1", "5,0元", "50万5千",
                      "人民币50元零壹分整另计", "50.00元5角", "50元5角1", "一万50元", ["50元"]):
            with self.subTest(value=value):
                self.assertIsNone(_numeric_amount(value))
        self.assertEqual(amount_errors(expression="１，０００．００５ － ９２０", result="８０．００５元"), [])
        self.assertTrue(amount_errors(expression="8,0", result=80))
        self.assertTrue(amount_errors(expression="8 0", result=80))

    def test_all_bound_amount_fields_use_complete_text_at_both_gates(self):
        for field, bad in (("adopted_amount", "１２８０００．００５１元"), ("net_outstanding", "128000元零壹分"),
                           ("gross_due", "200000元伍角"), ("historical_paid", "72000．0051元"),
                           ("historical_payment_amount", "72000元5角"), ("source_amounts", "200000元另5角"),
                           ("result", "128000元壹分"), ("expression", "２０００００－７１９９９．９９４９")):
            with self.subTest(field=field):
                value = amount_value()
                if field in ("result", "expression"):
                    value["calculation_results"][0][field] = bad
                elif field == "source_amounts":
                    value[field][0]["amount"] = bad
                else:
                    value[field] = bad
                item = question("Q1", category="金额", entity_ref="合成", field_key="主张本金",
                                text="本次金额采用哪一口径？", raw_response="采用净额128000元", normalized_value=value)
                self.assertTrue(_field_binding_amount_errors(item))
                self.assertTrue(_intake_clarification_gate(intake_data([[item]]))[0])

    def test_json_decimal_input_does_not_round_onto_the_boundary(self):
        with tempfile.TemporaryDirectory() as root:
            manifest = Path(root) / "synthetic.json"
            manifest.write_text('{"amount":50.0050000000000001}', encoding="utf-8")
            self.assertEqual(_numeric_amount(_load_json(manifest)["amount"]), Decimal("50.0050000000000001"))
        self.assertEqual(_numeric_amount("0.050005千元"), Decimal("50.005"))
        self.assertTrue(amount_errors(expression="80.00500000000000000000000000001", result="80.004"))
