import sys
import unittest
from pathlib import Path

root = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(root), str(root / "tests/fixtures/semantic")]
from core.semantic_runtime import check_lines, check_account, check_receipt_fields, add_pending_receipts
from semantic_metrics import _Matcher
from test_spec_1_2 import make_draft, TEXT


class NewControls(unittest.TestCase):
    def test_lines(self):
        d = make_draft()
        with self.assertRaises(ValueError):
            check_lines(d, TEXT, "PDF页序 P2")
        d["line_review"] = [dict(line=1, panel="FULL", item_refs=["i1"], names=["周某"])]
        check_lines(d, TEXT, "")
        with self.assertRaises(ValueError):
            check_lines(d, TEXT + "\n另一消息", "")
        d["line_review"][0]["panel"] = "TR"
        with self.assertRaises(ValueError):
            check_lines(d, TEXT, "")
        d["line_review"][0]["panel"] = "FULL"
        d["line_review"][0]["names"] = ["舟某"]
        with self.assertRaises(ValueError):
            check_lines(d, TEXT, "")

    def test_voice(self):
        d = make_draft()
        d["line_review"] = [dict(line=1, panel="FULL", item_refs=["i1"], kind="voice", side="右绿", actor_ref="p1")]
        d["excerpts"][0]["locator"] = "FULL 右绿 语音条 时间未知"
        check_lines(d, TEXT, "")
        d["facts"][0]["attribution"]["actor_person_refs"] = ["p2"]
        with self.assertRaises(ValueError):
            check_lines(d, TEXT, "")

    def test_receipt(self):
        fields = [dict(page=2, receipt_number="123", field=k, first_read=v, second_read=v,
                       first_method="visual", second_method="ocr", agree=True, status="source_matched")
                  for k, v in zip(["number","amount","date"],["123","60","2020-02-02"])]
        check_receipt_fields(fields, 2, "123")
        for bad in [fields[:2], fields + fields[:1], [dict(x, second_method="visual") for x in fields]]:
            with self.assertRaises(ValueError):
                check_receipt_fields(bad, 2, "123")

    def test_template(self):
        d = dict(line_review=[dict(line=1),dict(line=2)], coverage=dict(items=[{}]), excerpts=[], facts=[], relations=[])
        add_pending_receipts(d, dict(source_text="收据 NO 123\n收据 NO 123"), [])
        self.assertEqual(len(d["facts"]), 2)
        self.assertEqual(d["relations"][0]["review_status"], "candidate")

    def test_key(self):
        a = dict(person_type="account", identity_status="unresolved",
                 anonymous_key=dict(start_page=1, end_page=3, side="left"))
        check_account(a)
        with self.assertRaises(ValueError):
            check_account(dict(a, person_type="natural"))
        b = dict(format_version="semantic-benchmark-format/2.0", persons=[dict(a, person_ref="x")])
        for count in [0, 1, 2]:
            m = _Matcher(b, dict(persons=[dict(a, person_id=str(i)) for i in range(count)]))
            self.assertEqual(m.expected_to_observed_persons["x"], ["0"] if count == 1 else [])
