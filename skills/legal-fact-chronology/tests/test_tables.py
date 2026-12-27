import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from tables import render_records, validate_report_text, unique


class Tables(unittest.TestCase):
    def setUp(self):
        self.data = json.loads((ROOT/"assets/example.json").read_text(encoding="utf-8"))
        self.text = (ROOT/"assets/source.txt").read_text(encoding="utf-8")
        self.report = render_records(self.data, self.text)

    def test_both_tables(self):
        self.assertEqual(validate_report_text(self.report), [5, 8])
        for part in self.report.split("## 案情大事记"):
            for term in ("X27", "退回", "6月9日", "F 银行结果第1行"):
                self.assertIn(term, part)

    def test_empty_or_broken(self):
        for bad in ("", "## 人物关系表\n## 案情大事记", self.report.split("## 案情")[0],
                    self.report+"| 1 | 2 | 3 | 4 | 5 |", self.report+"| 1 | 2 | 3 | |",
                    self.report+"| 1 | 2 | 3 | 同上 |"):
            with self.subTest(bad=bad[-25:]), self.assertRaises(ValueError):
                validate_report_text(bad)

    def test_quote(self):
        with self.assertRaises(ValueError):
            render_records(self.data, self.text.replace("X27", "X72"))

    def test_person(self):
        del self.data["people"]["L"]
        with self.assertRaises(ValueError):
            render_records(self.data)

    def test_source(self):
        del self.data["sources"]["F"]
        with self.assertRaises(ValueError):
            render_records(self.data)

    def test_action(self):
        self.data["events"][2]["actions"]["Y"]["refs"] = ["A"]
        with self.assertRaises(ValueError):
            render_records(self.data)

    def test_duplicate_key(self):
        with self.assertRaises(ValueError):
            json.loads('{"a":1,"a":2}', object_pairs_hook=unique)

    def test_escape(self):
        self.data["events"][0]["detail"] = 'a|b\nc<d'
        self.assertIn('a\\|b<br>c&lt;d', render_records(self.data))

    def test_multi_location(self):
        self.data["sources"]["D"] = [{"locator":"D 14:02","quote":"两张掉漆，请换。"},
                                     {"locator":"D 14:05","quote":"明天安排人看看。"}]
        result = render_records(self.data, self.text)
        self.assertIn("D 14:02；D 14:05", result)
        self.data["sources"]["D"][1]["quote"] = "明天一定换货"
        with self.assertRaises(ValueError):
            render_records(self.data, self.text)

    def test_inferred_year(self):
        self.data["events"][1]["time"] = "2026年6月7日"
        with self.assertRaisesRegex(ValueError, "年份|年依据"):
            render_records(self.data)

    def test_numeric_event_year_uses_the_same_cited_year_rule(self):
        event = self.data["events"][0]
        for time in ("2025-06-01", "2025/6/1", "2025.6.1", "2025-06-01 09:00",
                     "约2025-06-01晚", "截至2025/6/1当天", "2025.6.1发生", "2025-06-01日",
                     "2026-06-01—2025-06-01", "2026-06-01-2025-06-01", "于2025-06-01", "2025-06-01上午", "2025/6/1至2026/6/1", "自2026.6.1到2025.6.1下午"):
            event["time"] = time
            with self.subTest(time=time), self.assertRaisesRegex(ValueError, "2025 年依据"):
                render_records(self.data, self.text)
        for time in ("2026-06-01", "2026/6/1", "2026.6.1", "编号A2025-06-01", "2025-001-01",
                     "2025-06-01-001", "6月1日", "2025.13.40", "于2026-06-01上午",
                     "2026/6/1至2026/6/2", "编号2025-06-01"):
            event["time"] = time
            self.assertIn(time, render_records(self.data, self.text))
        self.data["sources"]["A"] = [
            self.data["sources"]["A"], {"locator": "2025/6/1 收据", "quote": "另一出处"},
        ]
        event["time"] = "2025-06-01"
        event["detail"] += "。模型推测为2025年"
        with self.assertRaisesRegex(ValueError, "2025 年依据"):
            render_records(self.data)
        with self.assertRaisesRegex(ValueError, "2025 年依据"):
            render_records(self.data, self.text + "另一出处")
        self.data["sources"]["A"][1]["quote"] = "另一出处记载2025/6/1当天"
        with self.assertRaisesRegex(ValueError, "引文未命中"):
            render_records(self.data, self.text)
        self.assertIn(event["time"], render_records(self.data, self.text + "另一出处记载2025/6/1当天"))

    def test_month_width_and_range_endpoints_preserve_quote_boundaries(self):
        event = self.data["events"][0]
        for time in ("2026/6/1 -2025/4/3", "2025-04-03- 2026-06-01", "２０２５／０４／０３",
                     "2025-04-03T09：30", "2026年6月1日-2025-04", "2026.6.1 早-2025.04.03午后",
                     "2026/6/1早晨 8 时 15 分 -2025/4/3", "2026-06-01 上午9时 30 分 -2025-04-03",
                     "2026年6月1日九 点 三十 分 十 秒-2025.04.03", "2026-06-01T09 : 30 -2025-04-03",
                     "2026-06-01晚 -2025-04-03早", "2026年6月1日上午九时十分-2025/04/03", "2025-04", "２０２５年４月"):
            event["time"] = time
            with self.subTest(time=time), self.assertRaisesRegex(ValueError, "2025 年依据"):
                render_records(self.data, self.text)
        event["time"] = "２０２５-０４-０３"
        source = self.data["sources"]["A"]
        for quote in ("编号：2025-04", "流水号2025/04/03", "A2025-04", "2025.04元", "2025-04-03-001"):
            source["quote"] = quote
            with self.subTest(quote=quote), self.assertRaisesRegex(ValueError, "2025 年依据"):
                render_records(self.data, self.text + quote)
        for quote in ("签收于2025-04。", "２０２５年４月", "2025/4/3T09：30"):
            source["quote"] = quote
            self.assertIn(event["time"], render_records(self.data, self.text + quote))
        with self.assertRaisesRegex(ValueError, "引文未命中"):
            render_records(self.data, self.text + "2025/4/3T09:30")

    def test_spaced_year_still_requires_matching_source_and_exact_quote(self):
        event = self.data["events"][0]
        event["time"] = "2025 年6月1日"
        with self.assertRaisesRegex(ValueError, "2025 年依据"):
            render_records(self.data, self.text)
        event["time"] = "2026年6月1日"
        source = self.data["sources"]["A"]
        original = source["quote"]
        source["quote"] = original.replace("2026年", "2026　年")
        with self.assertRaisesRegex(ValueError, "引文未命中"):
            render_records(self.data, self.text)
        report = render_records(self.data, self.text.replace(original, source["quote"]))
        self.assertIn(event["time"], report)
