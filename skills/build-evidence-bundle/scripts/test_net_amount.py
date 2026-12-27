"""仅用合成回答核验净额采用口径。"""
import unittest

from build_evidence_bundle import _field_binding_amount_errors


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
