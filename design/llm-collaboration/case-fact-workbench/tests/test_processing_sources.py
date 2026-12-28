"""本地合成材料通过处理服务、SQLite 与两表脚本的回归。"""
import json
import re
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app.processing.gateway import FixtureModelGateway
from app.processing.local_adapter import LocalFakeCaseState, LocalFakeProvider
from app.processing.query import ProcessingQuery
from app.processing.service import ProcessingConflict, ProcessingService

CASE = "synthetic-case"


class SyntheticProvider(LocalFakeProvider):
    def __init__(self):
        super().__init__()
        self.case = {"name": "合成案", "parties": ["示例甲", "示例乙"], "can_edit": True}
        self._cases[CASE] = self.case
        self.add("A", ["2026年6月1日 签收", "2026年6月2日 寄出"])

    def add(self, key, pages, version="v1"):
        self._materials[key] = self._material_copy({
            "material_id": key, "case_id": CASE, "name": key + ".txt",
            "pages": pages, "page_count": len(pages), "file_version": version,
            "scan_status": "completed", "ocr_status": "native", "ocr_version": "1",
        })


class RecordingGateway(FixtureModelGateway):
    def __init__(self):
        self.calls = []

    def generate(self, request):
        self.calls.append(request)
        return super().generate(request)


class ProcessingSources(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.provider = SyntheticProvider()
        self.gateway = RecordingGateway()
        state = LocalFakeCaseState()
        state.set_needed(CASE, True, 0, "fixture")
        self.service = ProcessingService(
            db_path=self.root / "processing.sqlite3", provider=self.provider,
            gateway=self.gateway, case_state=state, start_worker=False,
        )
        self.addCleanup(self.service.shutdown)

    def run_job(self, job):
        self.service.drain()
        return self.service.get_job(job["job_id"])

    def sync(self):
        return self.run_job(self.service.sync_case(CASE)["job"])

    def tables_and_markdown(self):
        tables = self.service.get_tables(CASE)
        root = self.root / "artifacts" / tables["job_id"] / tables["revision_id"]
        self.assertTrue(json.loads((root / "check_result.json").read_text(encoding="utf-8"))["passed"])
        return tables, (root / "tables.md").read_text(encoding="utf-8")

    def test_export_uses_the_requested_sealed_revision_even_when_artifact_changes(self):
        query = ProcessingQuery(db_path=self.service.db_path)
        query.set_provider(self.provider)
        self.sync()
        first, original = self.tables_and_markdown()
        revision = first["revision_id"]
        for reader in (query, self.service):
            with self.assertRaises(ProcessingConflict):
                reader.get_export(CASE, revision)
        self.service.review_revision(revision, "合成复核", True)
        self.provider.add("A", ["2026年7月9日 新记录"], "v2")
        self.sync()
        second, updated = self.tables_and_markdown()
        self.service.review_revision(second["revision_id"], "合成复核", True)
        self.assertNotEqual(original, updated)
        copy = self.root / "artifacts" / first["job_id"] / revision / "tables.md"
        copy.write_text(updated, encoding="utf-8")
        for reader in (query, self.service):
            self.assertEqual(reader.get_export(CASE, revision)["markdown"], original)
            self.assertEqual(reader.get_export(CASE)["markdown"], updated)

    def test_both_outputs_sort_full_dates_across_materials_and_keep_same_day_order(self):
        self.sync()
        self.provider.add("B", ["2026年6月1日 补充", "2025年2月1日 最早"])
        self.assertEqual(self.sync()["job"]["state"], "completed")
        tables, markdown = self.tables_and_markdown()
        expected = ["2025年2月1日", "2026年6月1日", "2026年6月1日", "2026年6月2日"]
        self.assertEqual([e["time"] for e in tables["events"]], expected)
        self.assertEqual([e["sources"][0]["name"] for e in tables["events"]],
                         ["B.txt", "A.txt", "B.txt", "A.txt"])
        rows = [line for line in markdown.splitlines() if line.startswith("| 20")]
        self.assertEqual([row.split("|")[1].strip() for row in rows], expected)
        self.assertIn("A.txt 第1页", rows[1])
        self.assertIn("B.txt 第1页", rows[2])
        self.assertTrue(tables["people"][2]["actions"][0].startswith("2025年2月1日"))

    def test_wrong_year_is_retried_only_for_the_event_material(self):
        self.provider.add("B", ["2024年4月3日 独立记录"])
        generate = self.gateway.generate

        def wrong_year(request):
            draft = generate(request)
            if request["materials"][0]["material_id"] == "A":
                draft["events"][0]["time"] = value
            return draft

        for index, value in enumerate(("2024 年4月3日", "2024年4月3日", "2024-04-03",
                                       "2024/4/3", "2024.4.3", "2024-04-03 09:00",
                                       "于2024-04-03", "2024-04-03上午", "2024/04/03至2025/04/03",
                                       "自2025.4.3至2024.4.3下午", "约2024-04-03晚", "截至2024/4/3当天",
                                       "2024.4.3发生", "2024-04-03日", "2025-04-03-2024-04-03",
                                       "2025/4/3 -2024/4/3", "2024-04-03- 2025-04-03",
                                       "２０２４／０４／０３", "2024-04-03T09：30", "2024－04",
                                       "2025/4/3早晨 8 时 15 分 -2024/6/05", "2025-04-03 上午9时 30 分 -2024-06-05",
                                       "2025-04-03晚 -2024-04-03早", "2025.4.3 早-2024.4.3午后")):
            with self.subTest(time=value):
                self.provider.add("A", ["2025年4月3日 签收", "2024年4月3日 另事"], f"v{index}")
                with patch.object(self.gateway, "generate", wrong_year):
                    result = self.sync()
                self.assertEqual(result["job"]["state"], "partial_failed")
                failed = [unit for unit in result["units"] if unit["state"] == "failed"]
                self.assertEqual([(u["kind"], u["material_id"], u["error_code"]) for u in failed],
                                 [("model", "A", "CITATION_ERROR")])
                self.assertIn("2024 年依据", failed[0]["error_message"])
                partial, markdown = self.tables_and_markdown()
                self.assertIn("B.txt 第1页", markdown)
                self.assertNotIn("A.txt", markdown)
                self.assertEqual(len(partial["events"]), 1)
                self.assertEqual(partial["events"][0]["sources"][0]["quote"], "2024年4月3日 独立记录")
                self.gateway.calls.clear()
                job = result["job"]
                self.service.retry_job(job["job_id"])
                self.assertEqual(self.run_job(job)["job"]["state"], "completed")
                self.assertEqual([r["materials"][0]["material_id"] for r in self.gateway.calls], ["A"])
                complete, markdown = self.tables_and_markdown()
                self.assertEqual(len(complete["events"]), 3)
                self.service.review_revision(complete["revision_id"], "合成复核", True)
                self.assertEqual(self.service.get_export(CASE)["markdown"], markdown)
                self.assertIn("2025年4月3日", markdown)

    def test_dated_clock_sort_is_stable_by_day_and_does_not_parse_periods(self):
        times = ["2026年5月4日 09:00", "翌日", "2025年4月3日9时15分",
                 "2025-04-03 08:00", "2024年6月1日 09:00至11:00", "2024年6月1日 24:00",
                 "2024-06-01 09:60", "2025年4月3日8时", "2024-03-01T10:30",
                 "2023年5月1日下午3点30分", "2023-05-01上午09:30", "2022年3月2日 上午 9 时 30 分",
                 "2021年3月2日上午9点至11点", "2020年4月2日至2021年5月1日"]
        self.provider.add("A", [t + " 记载" for t in times])
        generate = self.gateway.generate

        def with_times(request):
            draft = generate(request)
            for event, value in zip(draft["events"], times):
                event["time"] = value
            return draft

        with patch.object(self.gateway, "generate", with_times):
            self.assertEqual(self.sync()["job"]["state"], "completed")
        tables, markdown = self.tables_and_markdown()
        expected = [times[i] for i in (11, 1, 9, 10, 4, 5, 6, 8, 2, 3, 7, 0, 12, 13)]
        self.assertEqual([e["time"] for e in tables["events"]], expected)
        self.service.review_revision(tables["revision_id"], "合成复核", True)
        downloaded = self.service.get_export(CASE)["markdown"]
        self.assertEqual(downloaded, markdown)
        chronology = downloaded.split("## 案情大事记", 1)[1]
        self.assertEqual([row.split("|")[1].strip() for row in chronology.splitlines()
                          if row.startswith(("| 20", "| 翌"))], expected)

    def test_clock_variants_only_sort_explicit_calendar_days(self):
        from app.processing.service import _sort_dated_events

        for clock in ("早晨8时15分", "午后3时30分", "早8时15分", "上午九时十分", "晚上十点半",
                      "中午十二点零五分三十秒", "夜里十一点一刻", "T09:30:00", " ０９：３０：０１",
                      "午后", "早晨", "早", "T09:30:01.123"):
            times = ["2026-03-01", "次日", "2024-06-01 19:30", "2020-01-01 08:00至09:00",
                     "２０２３－０４－０５" + clock, "2024-06-01 08:00", "2022-01-01 08:00:60",
                     "2022年3月2日二十五点", "2021年1月1日至2021年2月1日", "2025/1/2"]
            rows = [{"time": time} for time in times]
            _sort_dated_events(rows)
            with self.subTest(clock=clock):
                self.assertEqual([row["time"] for row in rows],
                                 [times[i] for i in (4, 1, 2, 3, 5, 9, 6, 7, 8, 0)])

    def test_sort_leaves_relative_partial_invalid_and_deadline_text_in_place(self):
        times = ["2026-10-02", "次日", "2026年3月", "2026年2月30日", "2026年1月1日前", "2025 年 8 月 3 日"]
        self.provider.add("A", [t + " 记载" for t in times])
        generate = self.gateway.generate

        def with_times(request):
            draft = generate(request)
            for event, value in zip(draft["events"], times):
                event["time"] = value
            return draft

        with patch.object(self.gateway, "generate", with_times):
            self.assertEqual(self.sync()["job"]["state"], "completed")
        tables, markdown = self.tables_and_markdown()
        expected = [times[-1], *times[1:-1], times[0]]
        self.assertEqual([e["time"] for e in tables["events"]], expected)
        self.assertEqual([line.split("|")[1].strip() for line in markdown.splitlines()
                          if line.startswith(("| 20", "| 次日"))], expected)

    def sync_with_locator(self, locator):
        generate = self.gateway.generate

        def with_locator(request):
            draft = generate(request)
            if request["materials"][0]["material_id"] == "A":
                draft["sources"]["S1"]["locator"] = locator
            return draft

        with patch.object(self.gateway, "generate", with_locator):
            return self.sync()

    def test_wrong_page_is_a_citation_error_before_publishing(self):
        for index, locator in enumerate((
            "A.txt 第2页", "A.txt 第 2 页", "A.txt P2", "A.txt 第二页", "A.txt 第2/2页",
            "A.txt 第2～3页", "A.txt 第1至2页", "A.txt 2页", "A.txt 第1页、第二页",
            "A.txt：2页", "A.txt，2页",
            "A.txt 页码 ：２", "A.txt Ｐ２", "A.txt Ｐａｇｅ ２", "文件名：“A.txt” 2页",
            "A.txt 第1、2页", "A.txt 第1页、2页", "A.txt 第一、二页", "A.txt 第1，1，2页",
            "A.txt P1-2", "A.txt Page 1–2", "A.txt 页码：1、2", "A.txt 第1页至2页",
            "A.txt P1-2（签收段）", "A.txt Page 1–2(签收段)", "A.txt 页码 ：1、2（签收段）",
            "A.txt P1-2：签收", "A.txt P1-2签收段", "A.txt Ｐ１～２【签收】",
            "A.txt 页码：１、２：第一段", "A.txt 第1页、2：签收", "A.txt Page 1 至 P2；签收",
            "A.txt P1〜2：签收", "A.txt 第1页至末页", "A.txt 第1至末页", "A.txt P1到最后一页",
            "A.txt 第1页至最后1页", "A.txt 第一页至最末 １ 页", "A.txt P1，2025-04页",
            "A.txt Ｐ１／２〜２", "A.txt 第1页、尾页", "A.txt P1−2行", "A.txt 第1页，2：签收",
            "A.txt P1，2，123 号回执", "A.txt P2，2025 年 4 月 3 日签收。",
        )):
            with self.subTest(locator=locator):
                self.provider.add("A", ["2026年6月1日 签收", "第二页"], "v%d" % index)
                result = self.sync_with_locator(locator)
                self.assertEqual(result["units"][1]["error_code"], "CITATION_ERROR")
                self.assertEqual(result["job"]["state"], "partial_failed")
                self.assertFalse(list((self.root / "artifacts").glob("*/*/tables.md")))

    def test_same_page_of_another_file_is_a_citation_error_only_for_that_material(self):
        self.provider.add("B", ["2026年6月3日 另件"])
        result = self.sync_with_locator("B.txt 第1页")
        self.assertEqual(result["job"]["state"], "partial_failed")
        self.assertEqual(result["units"][1]["error_code"], "CITATION_ERROR")
        tables, markdown = self.tables_and_markdown()
        self.assertEqual([e["sources"][0]["material_id"] for e in tables["events"]], ["B"])
        self.assertIn("B.txt 第1页", markdown)
        self.assertNotIn("2026年6月1日", markdown)

    def test_missing_name_or_page_uses_verified_source_and_preserves_paragraph(self):
        for index, locator in enumerate(("第1页 签收段", "签收段", "A.txt 签收段")):
            with self.subTest(locator=locator):
                version = "v%d" % index
                self.provider.add("A", ["签收", "寄出"], version)
                self.assertEqual(self.sync_with_locator(locator)["job"]["state"], "completed")
                tables, markdown = self.tables_and_markdown()
                for row in tables["people"] + tables["events"]:
                    for source in row["sources"]:
                        self.assertEqual(source["source_version"], version)
                event_row = next(line for line in markdown.splitlines() if "记录1 |" in line)
                for text in ("A.txt", "第1页", "签收段"):
                    self.assertIn(text, event_row)

    def test_locator_preserves_prefix_and_adjacent_page_and_rejects_another_full_name(self):
        self.provider.add("送达回证", ["材料送达"])
        self.provider.add("补交收款凭证", ["另一份收款凭证"])
        for index, (locator, valid) in enumerate((
            ("见收款凭证.txt 第1页", True), ("收款凭证.txtP.1", True),
            ("第1页 签收段（No.AB）", True), ("第1页 网址 example.com 签收段", True),
            ("第1页 文件名：收款凭证.txt", True), ("第1页 附件目录中提及另件.pdf", True),
            ("第1页 文件名：未入卷.pdf", False), ("第1页（文件名：未入卷.pdf）", False),
            ("未入卷.pdf 第1页", False),
            ("收款凭证.txtP.2", False), ("见收款凭证.txt2页", False),
            ("见补交收款凭证.txt 第1页", False),
            ("收款凭证.txt 原文摘自送达回证.txt 第1页", False),
        )):
            with self.subTest(locator=locator):
                self.provider.add("A", ["2026年6月1日 签收"], "v%d" % index)
                self.provider._materials["A"]["name"] = "收款凭证.txt"
                result = self.sync_with_locator(locator)
                tables, markdown = self.tables_and_markdown()
                if valid:
                    self.assertEqual(result["job"]["state"], "completed")
                    self.assertIn(locator, markdown)
                else:
                    self.assertEqual(result["units"][1]["error_code"], "CITATION_ERROR")
                    self.assertNotIn("2026年6月1日", markdown)
                self.assertEqual(len(tables["events"]), 3 if valid else 2)
                self.service.review_revision(tables["revision_id"], "合成复核", True)
                self.assertEqual(self.service.get_export(CASE)["markdown"], markdown)

    def test_quoted_description_is_not_a_second_citation(self):
        heading = "文件名：收款凭证.txt 第1页"
        description = "（附件目录中提及送达回证.txt 的段落）"
        for index, (locator, other, valid) in enumerate((
            (heading + description, "送达回证.txt", True),
            (heading + description, "签收单.txt", True),
            ("文件名: 收款凭证.txt 第1页(附件目录中提及送达回证.txt 的段落)", "送达回证.txt", True),
            (heading + " 附件目录中提及送达回证.txt 的段落", "送达回证.txt", True),
            (heading + "，附件目录中提及送达回证.txt 的段落", "送达回证.txt", True),
            (heading + "「附件目录中提及送达回证.txt」", "送达回证.txt", True),
            (heading + "（货单中提及送达回证.txt）", "送达回证.txt", False),
            (heading + "（送达回证.txt）", "送达回证.txt", False),
            (heading + "（文件名：送达回证.txt）", "送达回证.txt", False),
            (heading + "（原文摘自送达回证.txt）", "送达回证.txt", False),
            (heading + "（附件目录中提及送达回证.txt 第1页）", "送达回证.txt", False),
            (heading.replace("第1页", "第2页") + description, "送达回证.txt", False),
        )):
            with self.subTest(locator=locator, other=other):
                self.provider.add("A", ["2025年4月3日，甲收款十元。附件目录中提及送达回证.txt。"], "v%d" % index)
                self.provider._materials["A"]["name"] = "收款凭证.txt"
                self.provider.add("B", ["2025年7月6日，乙签收。"], "v%d" % index)
                self.provider._materials["B"]["name"] = other
                result = self.sync_with_locator(locator)
                errors = [unit["error_code"] for unit in result["units"] if unit.get("error_code")]
                self.assertEqual(errors, [] if valid else ["CITATION_ERROR"])
                tables, markdown = self.tables_and_markdown()
                names = [event["sources"][0]["name"] for event in tables["events"]]
                self.assertEqual(names, ["收款凭证.txt", other] if valid else [other])
                self.assertEqual(locator in markdown, valid)
                self.service.review_revision(tables["revision_id"], "合成复核", True)
                self.assertEqual(self.service.get_export(CASE)["markdown"], markdown)

    def test_quoted_mention_after_unlabelled_name_keeps_its_position_in_either_name_order(self):
        self.provider.add("送达回证", ["2025年7月6日，乙签收。"])
        for index, name in enumerate(("收款凭证附件.txt", "收款凭证.txt", "凭证.txt")):
            with self.subTest(name=name):
                self.provider.add("A", ["2025年4月3日，甲收款十元。附件提及送达回证.txt。"], "v%d" % index)
                self.provider._materials["A"]["name"] = name
                locator = name + " 第1 页（附件提及送达回证.txt）"
                self.assertEqual(self.sync_with_locator(locator)["job"]["state"], "completed")
                tables, markdown = self.tables_and_markdown()
                self.assertIn(locator, markdown)
                self.service.review_revision(tables["revision_id"], "合成复核", True)
                self.assertEqual(self.service.get_export(CASE)["markdown"], markdown)

    def test_repeated_quote_needs_a_page_and_explicit_page_disambiguates(self):
        self.provider.add("A", ["重复摘录", "重复摘录"])
        failed = self.sync_with_locator("A.txt 签收段")
        self.assertEqual(failed["units"][1]["error_code"], "CITATION_ERROR")
        self.assertIn("多页", failed["units"][1]["error_message"])
        self.provider.add("A", ["重复摘录", "重复摘录"], "v2")
        self.provider._materials["A"]["name"] = "第1页摘录.txt"
        self.assertEqual(self.sync_with_locator("第1页摘录.txt 第2页")["job"]["state"], "completed")
        tables, markdown = self.tables_and_markdown()
        self.assertEqual(tables["events"][0]["sources"][0]["page_no"], 2)
        self.assertIn("第1页摘录.txt 第2页", markdown)

    def test_unique_quote_allows_nonpage_and_matching_page_locators(self):
        for index, locator in enumerate((
            "A.txt 签收段", "A.txt 第一页", "A.txt 第1/2页", "A.txt 第1页（共2页）", "A.txt：1页",
            "A.txt Ｐ１", "A.txt 页码 ：１", "文件名：A.txtＰ１", "A.txt P1，2026年收件（编号 XP2）",
            "A.txt 第1页 第2段", "A.txt 第1页，2万元收据",
            "A.txt P1，123 号回执", "A.txt P1，123号回执", "A.txt P1，2025 年 4 月 3 日签收。",
            "A.txt P1（签收段）", "A.txt P1，2026-06-01签收", "A.txt 页码：1，123 号收据",
            "A.txt P1，第 2 行", "A.txt 第1页，2.5万元", "A.txt 第1页，10:45签收",
            "A.txt P1，第二笔交易", "A.txt P1，2笔收款", "A.txt P1，3张凭证", "A.txt P1，2次付款",
            "A.txt P1，２０２５－０４签收", "A.txt P1，2名证人", "A.txt P1，20公斤货物",
            "A.txt P1，2.5吨钢材", "A.txt 第1页，3处修改", "A.txt Ｐ１，１，２００．５０元", "A.txt P1，2万元收据", "A.txt 页码：1/2",
        )):
            with self.subTest(locator=locator):
                self.provider.add("A", ["签收", "寄出"], "v%d" % index)
                self.assertEqual(self.sync_with_locator(locator)["job"]["state"], "completed")
                tables, markdown = self.tables_and_markdown()
                self.assertEqual(tables["events"][0]["sources"][0]["page_no"], 1)
                self.assertIn(locator, markdown)

    def test_party_only_change_recomputes_but_scan_progress_does_not(self):
        first = self.sync()["job"]
        self.provider.case.update(scanned_files=5, change_cursor="progress")
        self.assertEqual(self.sync()["job"]["job_id"], first["job_id"])
        self.assertEqual(len(self.gateway.calls), 1)
        self.provider.case["parties"] = ["示例丙", "示例丁"]
        second = self.sync()["job"]
        self.assertNotEqual(second["snapshot_id"], first["snapshot_id"])
        self.assertEqual(second["model_tasks_used"], 2)
        self.assertEqual(self.sync()["job"]["job_id"], second["job_id"])
        self.assertEqual(len(self.gateway.calls), 2)
        tables, markdown = self.tables_and_markdown()
        self.assertEqual([p["name"] for p in tables["people"]], self.provider.case["parties"])
        self.assertNotIn("示例甲", markdown)
        self.assertIn("示例丙", markdown)

    def test_rename_refreshes_both_source_views(self):
        self.sync()
        self.provider._materials["A"]["name"] = "新名称.txt"
        self.assertEqual(self.sync()["job"]["state"], "completed")
        self.assertEqual(len(self.gateway.calls), 2)
        tables, markdown = self.tables_and_markdown()
        self.assertEqual(tables["events"][0]["sources"][0]["name"], "新名称.txt")
        self.assertNotIn("A.txt", markdown)
        self.assertIn("新名称.txt", markdown)

    def test_rename_between_snapshot_and_page_read_requires_resync(self):
        frozen = self.service.start_for_case(CASE)
        self.provider._materials["A"]["name"] = "改名后.txt"
        result = self.run_job(frozen)
        self.assertEqual(result["units"][0]["error_code"], "MATERIAL_READ_ERROR")
        self.assertIn("重新同步", result["units"][0]["error_message"])
        self.assertEqual(self.gateway.calls, [])
        self.assertEqual(self.sync()["job"]["state"], "completed")
        tables, markdown = self.tables_and_markdown()
        self.assertEqual(self.gateway.calls[0]["materials"][0]["name"], "改名后.txt")
        self.assertEqual(tables["events"][0]["sources"][0]["name"], "改名后.txt")
        self.assertIn("改名后.txt 第1页", markdown)
        self.assertNotIn("A.txt", markdown)

    def test_pending_metadata_tracks_latest_parties_without_changing_frozen_job(self):
        job = self.service.start_for_case(CASE)
        self.service.pause_job(job["job_id"])
        self.provider.case["parties"] = ["丙", "丁"]
        pending = self.service.sync_case(CASE)["pending_snapshot"]
        self.provider.case["parties"] = ["戊", "己"]
        changed = self.service.sync_case(CASE)
        self.assertEqual(changed["job"]["job_id"], job["job_id"])
        self.assertEqual(changed["pending_snapshot"]["snapshot_id"], pending["snapshot_id"])
        self.service.resume_job(job["job_id"])
        self.service.drain()
        self.assertEqual([r["case"]["parties"] for r in self.gateway.calls],
                         [["示例甲", "示例乙"], ["戊", "己"]])

    def test_ocr_reflow_rereads_only_changed_material_and_keeps_original_seal(self):
        quote = "2025年4月3日 甲收款"
        self.provider.add("A", ["页眉\n" + quote, "附注"])
        self.provider.add("B", ["2026年4月3日 乙签收"])
        self.sync()
        first, original = self.tables_and_markdown()
        self.service.review_revision(first["revision_id"], "合成复核", True)
        digest = self.provider._materials["A"]["content_digest"]
        self.provider.add("A", ["页眉", quote + "\n附注"])
        self.assertEqual(self.provider._materials["A"]["content_digest"], digest)
        self.provider._materials["A"]["ocr_version"] = "2"
        with patch.object(self.provider, "get_page", wraps=self.provider.get_page) as read:
            result = self.sync()
        self.assertEqual([call.args for call in read.call_args_list], [("A", 1), ("A", 2)])
        self.assertEqual([u["state"] for u in result["units"] if u["material_id"] == "B"],
                         ["reused", "reused"])
        self.assertEqual(len(self.gateway.calls), 3)
        latest, markdown = self.tables_and_markdown()
        source = next(s for event in latest["events"] for s in event["sources"] if s["quote"] == quote)
        self.assertEqual(source["page_no"], 2)
        self.assertIn("A.txt 第2页", markdown)
        self.assertEqual(self.service.get_export(CASE, first["revision_id"])["markdown"], original)

    def test_ocr_status_only_rereads_pages_but_reuses_identical_request(self):
        self.sync()
        self.provider._materials["A"]["ocr_status"] = "available"
        changed = self.sync()
        self.assertEqual([u["state"] for u in changed["units"] if u["material_id"] == "A"],
                         ["completed", "reused"])
        self.assertEqual(len(self.gateway.calls), 1)
        self.provider.add("B", ["2026年7月5日 补充"])
        again = self.sync()
        self.assertEqual([u["state"] for u in again["units"] if u["material_id"] == "A"],
                         ["reused", "reused"])
        self.assertEqual(len(self.gateway.calls), 2)

    def test_extra_material_reuses_only_identical_request_and_keeps_people_separate(self):
        self.sync()
        self.provider.add("B", ["2026年7月5日 补充"])
        result = self.sync()
        self.assertEqual([u["state"] for u in result["units"] if u["material_id"] == "A"],
                         ["reused", "reused"])
        self.assertEqual(result["job"]["model_tasks_used"], 2)
        self.assertEqual(len(self.gateway.calls), 2)
        with self.service.storage.reader() as connection:
            rows = connection.execute(
                "SELECT state, request_digest FROM model_tasks WHERE material_id = 'A' ORDER BY rowid"
            ).fetchall()
        self.assertTrue(rows[0]["request_digest"])
        self.assertEqual(rows[0]["request_digest"], rows[1]["request_digest"])
        self.assertEqual(rows[1]["state"], "reused")
        tables, _ = self.tables_and_markdown()
        self.assertEqual(len(tables["people"]), 4)
        self.assertIn("同名待确认", "".join(tables["notes"]))

    def test_party_change_with_extra_material_does_not_merge_old_result(self):
        self.sync()
        self.provider.case["parties"] = ["示例丙", "示例丁"]
        self.provider.add("B", ["2026年7月5日 补充"])
        result = self.sync()
        self.assertEqual(result["job"]["model_tasks_used"], 3)
        self.assertEqual(len(self.gateway.calls), 3)
        tables, markdown = self.tables_and_markdown()
        self.assertEqual({p["name"] for p in tables["people"]}, {"示例丙", "示例丁"})
        self.assertNotIn("示例甲", markdown)

    def test_cached_material_cannot_skip_task_budget(self):
        self.sync()
        self.service.max_model_tasks_per_case = 1
        self.provider.case["parties"] = ["丙", "丁"]
        paused = self.sync()["job"]
        self.assertEqual(paused["pause_reason"], "model_task_limit")
        self.assertEqual(len(self.gateway.calls), 1)

    def legacy_year_failure(self):
        self.sync()
        tables, markdown = self.tables_and_markdown()
        revision = tables["revision_id"]
        self.service.review_revision(revision, "合成复核", True)
        self.provider.add("B", ["2025年4月3日 补充"])
        generate = self.gateway.generate

        def with_wrong_year(request):
            draft = generate(request)
            draft["events"][0]["time"] = "2024年4月3日"
            return draft

        # 旧版只在独立脚本汇总时拦截，导致模型检查点已完成。
        with patch("app.processing.service._missing_event_year", return_value=None), \
                patch.object(self.gateway, "generate", with_wrong_year):
            result = self.sync()
        self.assertEqual(result["units"][-1]["error_code"], "SKILL_BUILD_FAILED")
        self.assertEqual(result["units"][-2]["state"], "completed")
        self.gateway.calls.clear()
        return result["job"], revision, markdown

    def test_legacy_failed_build_retries_only_unsupported_year_within_attempt_limit(self):
        job, revision, markdown = self.legacy_year_failure()
        self.service.max_model_attempts_per_unit = 1
        with self.assertRaises(ProcessingConflict):
            self.service.retry_job(job["job_id"])
        self.assertEqual(self.gateway.calls, [])
        self.service.max_model_attempts_per_unit = 2
        self.service.retry_job(job["job_id"])
        self.assertEqual(self.run_job(job)["job"]["state"], "completed")
        self.assertEqual([r["materials"][0]["material_id"] for r in self.gateway.calls], ["B"])
        self.assertIn("2025年4月3日", self.tables_and_markdown()[1])
        self.assertEqual(self.service.get_export(CASE, revision)["markdown"], markdown)

    def test_new_job_skips_only_the_invalid_legacy_response(self):
        _, revision, markdown = self.legacy_year_failure()
        self.provider.add("C", ["2026年5月1日 后续"])
        result = self.sync()
        self.assertEqual(result["job"]["state"], "completed")
        self.assertEqual(result["units"][1]["state"], "reused")
        self.assertEqual([r["materials"][0]["material_id"] for r in self.gateway.calls], ["B", "C"])
        self.assertIn("2025年4月3日", self.tables_and_markdown()[1])
        self.assertEqual(self.service.get_export(CASE, revision)["markdown"], markdown)

    def test_legacy_year_cache_cannot_block_retry_in_another_job(self):
        _, revision, markdown = self.legacy_year_failure()
        self.provider.add("C", ["2026年5月1日 后续"])
        # 模拟已在后续任务复用旧响应并被逐件校验拒绝的状态。
        with patch.object(self.service, "_cached_citation_error", return_value=False):
            result = self.sync()
        self.assertEqual(result["units"][3]["error_code"], "CITATION_ERROR")
        self.assertEqual([r["materials"][0]["material_id"] for r in self.gateway.calls], ["C"])
        self.gateway.calls.clear()
        job = result["job"]
        self.service.retry_job(job["job_id"])
        self.assertEqual(self.run_job(job)["job"]["state"], "completed")
        self.assertEqual([r["materials"][0]["material_id"] for r in self.gateway.calls], ["B"])
        self.assertIn("2025年4月3日", self.tables_and_markdown()[1])
        self.assertEqual(self.service.get_export(CASE, revision)["markdown"], markdown)

    def legacy_page_result(self, wrong_year=False):
        self.provider.add("A", ["2025年4月3日 签收"])
        self.provider.add("B", ["2026年5月4日 独立材料"])
        generate = self.gateway.generate

        def with_range(request):
            draft = generate(request)
            if request["materials"][0]["material_id"] == "A":
                draft["sources"]["S1"]["locator"] = "A.txt P1-2"
                if wrong_year:
                    draft["events"][0]["time"] = "2024年4月3日"
            return draft

        # 旧处理器只识别 P1，错年则到独立脚本才失败。
        with patch("app.processing.service._PAGE_TAIL", re.compile(r"(?!)")), \
                patch("app.processing.service._missing_event_year", return_value=None), \
                patch.object(self.gateway, "generate", with_range):
            result = self.sync()
        self.assertEqual(result["units"][-1]["error_code"], "SKILL_BUILD_FAILED" if wrong_year else None)
        self.gateway.calls.clear()
        return result["job"]

    def assert_unsealable(self, old):
        revision = old["revision_id"]
        with self.assertRaises(ProcessingConflict) as rejected:
            self.service.review_revision(revision, "合成复核", True)
        self.assertEqual(rejected.exception.code, "revision_rebuild_required")
        self.assertIn("同步变更", rejected.exception.message)
        self.assertEqual(self.service.get_tables(CASE, revision), old)
        with self.assertRaises(ProcessingConflict):
            self.service.get_export(CASE, revision)

    def test_legacy_candidate_requires_explicit_sync_and_new_confirmation(self):
        job = self.legacy_page_result()
        old, original = self.tables_and_markdown()
        self.assert_unsealable(old)
        self.assertEqual(self.gateway.calls, [])
        with patch.object(self.provider, "get_page", side_effect=AssertionError("不应重读当前页")):
            new_job = self.sync()["job"]
        self.assertNotEqual(new_job["snapshot_id"], job["snapshot_id"])
        self.assertEqual([r["materials"][0]["material_id"] for r in self.gateway.calls], ["A"])
        fresh, markdown = self.tables_and_markdown()
        self.assertNotEqual(fresh["revision_id"], old["revision_id"])
        self.assertIn("P1-2", original)
        self.assertNotIn("P1-2", markdown)
        self.assertEqual(self.service.get_tables(CASE, old["revision_id"])["status"], "superseded")
        with self.assertRaises(ProcessingConflict):
            self.service.get_export(CASE)
        self.service.review_revision(fresh["revision_id"], "重新复核", True)
        self.assertEqual(self.service.get_export(CASE)["markdown"], markdown)

    def test_review_checks_the_frozen_pages_and_both_reviewed_outputs(self):
        for index, sql in enumerate((
            "UPDATE units SET checkpoint_json='{}' WHERE kind='prepare' AND job_id=?",
            "UPDATE model_tasks SET request_json='{}' WHERE job_id=?",
            "UPDATE revisions SET structured_json='{}' WHERE job_id=?",
            "UPDATE revisions SET markdown=markdown || '另附未核内容' WHERE job_id=?",
        )):
            with self.subTest(sql=sql):
                self.provider.add("A", ["2026年9月1日 合成材料"], str(index))
                job = self.sync()["job"]
                with self.service.storage.transaction() as connection:
                    connection.execute(sql, (job["job_id"],))
                old = self.service.get_tables(CASE)
                self.gateway.calls.clear()
                with patch.object(self.provider, "get_page", side_effect=AssertionError("不应读现件")):
                    self.assert_unsealable(old)
                self.assertEqual(self.gateway.calls, [])
                self.assertEqual(self.sync()["job"]["state"], "completed")
                fresh, markdown = self.tables_and_markdown()
                self.assertNotEqual(old["revision_id"], fresh["revision_id"])
                self.assertNotIn("另附未核内容", markdown)
                self.assertEqual(len(self.gateway.calls), int(index == 1))

    def test_review_valid_candidate_uses_frozen_original_after_provider_change(self):
        self.sync()
        old, original = self.tables_and_markdown()
        self.provider.add("A", ["换件后另稿"], "v2")
        with patch.object(self.provider, "get_page", side_effect=AssertionError("不应读现件")):
            self.service.review_revision(old["revision_id"], "核对冻结原件", True)
        self.assertEqual(self.service.get_export(CASE)["markdown"], original)

    def test_new_job_rechecks_only_legacy_range_and_keeps_the_seal(self):
        self.legacy_page_result()
        tables, old = self.tables_and_markdown()
        self.assertIn("A.txt P1-2", old)
        # 只有旧版规则能封存这份历史稿。
        with patch("app.processing.service._PAGE_TAIL", re.compile(r"(?!)")):
            self.service.review_revision(tables["revision_id"], "合成复核", True)
        self.provider.add("C", ["2026年7月2日 新材料"])
        result = self.sync()
        self.assertEqual(result["job"]["state"], "completed")
        self.assertEqual([r["materials"][0]["material_id"] for r in self.gateway.calls], ["A", "C"])
        self.assertEqual(result["units"][3]["state"], "reused")
        self.assertNotIn("P1-2", self.tables_and_markdown()[1])
        self.assertEqual(self.service.get_export(CASE, tables["revision_id"])["markdown"], old)

    def test_valid_quoted_filename_with_page_range_does_not_invalidate_another_material(self):
        self.provider.add("A", ["2025年4月3日，附件提及P1-2（签收段）.txt。"])
        self.provider.add("B", ["2025年4月3日，甲签收。"])
        self.provider._materials["B"]["name"] = "P1-2（签收段）.txt"
        locator = "A.txt 第1页（附件提及P1-2（签收段）.txt）"
        self.assertEqual(self.sync_with_locator(locator)["job"]["state"], "completed")
        self.gateway.calls.clear()
        self.provider.add("C", ["2026年7月2日 新材料"])
        self.assertEqual(self.sync()["job"]["state"], "completed")
        self.assertEqual([r["materials"][0]["material_id"] for r in self.gateway.calls], ["C"])
        self.assertIn(locator, self.tables_and_markdown()[1])

    def test_range_and_year_after_first_failed_upgrade_retry_recompute_only_a(self):
        job = self.legacy_page_result(wrong_year=True)
        # 模拟旧版首轮重试未逐件验检查点，只有组表才拦下错误。
        with patch.object(self.service, "_invalid_checkpoint_units_tx", return_value=[]):
            self.service.retry_job(job["job_id"])
            result = self.run_job(job)
        self.assertEqual(result["units"][-1]["error_code"], "CITATION_ERROR")
        self.assertEqual(self.gateway.calls, [])
        self.service.retry_job(job["job_id"])
        self.assertEqual(self.run_job(job)["job"]["state"], "completed")
        self.assertEqual([r["materials"][0]["material_id"] for r in self.gateway.calls], ["A"])
        self.assertEqual(len(self.tables_and_markdown()[0]["events"]), 2)

    def test_invalid_legacy_location_does_not_bypass_attempt_limit(self):
        self.legacy_page_result()
        self.service.max_model_attempts_per_unit = 1
        self.provider.add("C", ["2026年7月2日 新材料"])
        result = self.sync()
        self.assertEqual(result["units"][1]["error_code"], "MODEL_ATTEMPTS_EXHAUSTED")
        self.assertEqual([r["materials"][0]["material_id"] for r in self.gateway.calls], ["C"])
        job = result["job"]
        with self.assertRaises(ProcessingConflict):
            self.service.retry_job(job["job_id"])
        self.service.max_model_attempts_per_unit = 2
        self.service.retry_job(job["job_id"])
        self.assertEqual(self.run_job(job)["job"]["state"], "completed")
        self.assertEqual([r["materials"][0]["material_id"] for r in self.gateway.calls], ["C", "A"])

    def test_year_requires_cited_quote_not_filename_locator_or_model_description(self):
        generate = self.gateway.generate

        def with_year(request):
            draft = generate(request)
            draft["events"][0].update(time="2025-04-03", detail="模型自述2025年")
            draft["sources"]["S1"]["locator"] = locator
            if extra:
                draft["sources"]["S1"] = [draft["sources"]["S1"], {"quote": extra, "locator": "第1页"}]
            return draft

        with patch.object(self.gateway, "generate", with_year):
            extra = None
            for version, locator in enumerate(("第1页", "第1页（2025年4月3日）")):
                self.provider.add("A", ["4月3日 签收"], str(version))
                self.provider._materials["A"]["name"] = "2025年记录.txt"
                self.assertEqual(self.sync()["units"][1]["error_code"], "CITATION_ERROR")
            extra = "另记2025/4/3当天"
            self.provider.add("A", ["4月3日 签收。" + extra], "v3")
            self.assertEqual(self.sync()["job"]["state"], "completed")
        self.provider.add("B", ["2026年5月1日 后续"])
        self.assertEqual(self.sync()["units"][1]["state"], "reused")
        self.assertIn("2025-04-03", self.tables_and_markdown()[1])

    def test_upgrade_between_model_and_build_preserves_independent_material(self):
        self.provider.add("B", ["2026年5月1日 独立"])
        generate = self.gateway.generate

        def old_gateway(request):
            draft = generate(request)
            draft["sources"]["S1"]["locator"] = "A.txt P1-2：签收"
            return draft

        job = self.service.start_for_case(CASE)
        with patch("app.processing.service._PAGE_TAIL", re.compile(r"(?!)")), \
                patch.object(self.gateway, "generate", old_gateway):
            self.assertTrue(self.service.run_one_unit())  # A 原页
            self.assertTrue(self.service.run_one_unit())  # 旧规则下已完成
        self.assertEqual(self.service.get_job(job["job_id"])["units"][1]["state"], "completed")
        result = self.run_job(job)
        self.assertEqual(result["units"][1]["error_code"], "CITATION_ERROR")
        self.assertEqual(result["units"][-1]["state"], "completed")
        partial, markdown = self.tables_and_markdown()
        self.assertIn("B.txt", markdown)
        self.assertNotIn("A.txt", markdown)
        self.service.review_revision(partial["revision_id"], "合成复核", True)
        self.gateway.calls.clear()
        self.service.retry_job(job["job_id"])
        self.assertEqual(self.run_job(job)["job"]["state"], "completed")
        self.assertEqual([r["materials"][0]["material_id"] for r in self.gateway.calls], ["A"])
        self.assertEqual(self.service.get_export(CASE, partial["revision_id"])["markdown"], markdown)

    def interrupted_build(self, *sql):
        self.provider.add("B", ["2026年5月1日 独立"])
        job = self.service.start_for_case(CASE)
        for _ in range(4):
            self.assertTrue(self.service.run_one_unit())
        self.assertEqual(len(self.gateway.calls), 2)
        self.gateway.calls.clear()
        with self.service.storage.transaction() as db:
            for query in sql:
                db.execute(query)
        return job

    def check_isolated_build(self, job, expected_calls):
        result = self.run_job(job)
        self.assertEqual(result["units"][1]["error_code"], "CITATION_ERROR")
        partial, markdown = self.tables_and_markdown()
        self.assertIn("B.txt", markdown)
        self.assertNotIn("A.txt", markdown)
        self.service.review_revision(partial["revision_id"], "复核独立材料", True)
        self.provider.add("A", ["换件后的新内容"], "v2")
        with patch.object(self.provider, "get_page", side_effect=AssertionError("不得用现件补旧快照")):
            self.service.retry_job(job["job_id"])
            self.assertEqual(self.run_job(job)["job"]["state"], "completed")
        self.assertEqual([r["materials"][0]["material_id"] for r in self.gateway.calls], expected_calls)
        fresh, rebuilt = self.tables_and_markdown()
        self.assertNotEqual(fresh["revision_id"], partial["revision_id"])
        self.assertIn("A.txt", rebuilt)
        self.assertIn("B.txt", rebuilt)
        self.assertNotIn("换件后", rebuilt)
        self.assertNotIn("九千元", rebuilt)
        with self.assertRaises(ProcessingConflict):
            self.service.get_export(CASE)
        self.service.review_revision(fresh["revision_id"], "重新核原件", True)
        self.assertEqual(self.service.get_export(CASE)["markdown"], rebuilt)
        self.assertEqual(self.service.get_export(CASE, partial["revision_id"])["markdown"], markdown)

    def test_corrupt_prepare_before_first_model_cannot_block_another_material(self):
        self.provider.add("B", ["2026年5月1日 独立"])
        job = self.service.start_for_case(CASE)
        self.assertTrue(self.service.run_one_unit())
        with self.service.storage.transaction() as db:
            db.execute("UPDATE units SET checkpoint_json='[1]' WHERE material_id='A' AND kind='prepare'")
        self.assertEqual(self.run_job(job)["job"]["state"], "partial_failed")
        self.assertEqual([r["materials"][0]["material_id"] for r in self.gateway.calls], ["B"])
        self.assertNotIn("A.txt", self.tables_and_markdown()[1])
        with self.assertRaisesRegex(ProcessingConflict, "同步变更"):
            self.service.retry_job(job["job_id"])
        self.assertEqual(self.sync()["job"]["state"], "completed")
        self.assertEqual([r["materials"][0]["material_id"] for r in self.gateway.calls], ["B", "A"])

    def test_missing_prepare_retries_from_frozen_request_only(self):
        job = self.interrupted_build("UPDATE units SET checkpoint_json='{}' WHERE material_id='A' AND kind='prepare'")
        self.check_isolated_build(job, [])

    def test_missing_unit_digest_revalidates_request_without_new_call(self):
        job = self.interrupted_build(
            "UPDATE units SET checkpoint_json=json_remove(checkpoint_json,'$.response_digest') "
            "WHERE material_id='A' AND kind='model'")
        self.check_isolated_build(job, [])

    def test_response_object_change_requires_a_new_model_call(self):
        job = self.interrupted_build(
            "UPDATE model_tasks SET response_json=json_set(response_json,'$.events[0].detail','九千元') "
            "WHERE material_id='A'")
        self.check_isolated_build(job, ["A"])

    def test_lost_request_and_page_require_explicit_new_snapshot(self):
        job = self.interrupted_build(
            "UPDATE units SET checkpoint_json='{}' WHERE material_id='A' AND kind='prepare'",
            "UPDATE model_tasks SET request_json=NULL WHERE material_id='A'")
        self.run_job(job)
        partial, markdown = self.tables_and_markdown()
        self.assertNotIn("A.txt", markdown)
        self.assertIn("B.txt", markdown)
        with self.assertRaisesRegex(ProcessingConflict, "同步变更"):
            self.service.retry_job(job["job_id"])
        self.assertEqual(self.gateway.calls, [])
        self.assertNotEqual(self.sync()["job"]["snapshot_id"], job["snapshot_id"])
        self.assertNotEqual(self.tables_and_markdown()[0]["revision_id"], partial["revision_id"])
        self.assertEqual([r["materials"][0]["material_id"] for r in self.gateway.calls], ["A"])

    def test_old_build_failure_without_candidate_can_sync(self):
        job = self.interrupted_build("UPDATE units SET checkpoint_json='{}' WHERE material_id='A' AND kind='prepare'")
        with patch.object(self.service, "_invalid_checkpoint_units_tx", return_value=[]):
            self.assertEqual(self.run_job(job)["units"][-1]["error_code"], "CITATION_ERROR")
        result = self.sync()["job"]
        self.assertNotEqual(result["snapshot_id"], job["snapshot_id"])
        self.assertEqual(result["state"], "completed")
        self.assertEqual(self.gateway.calls, [])
        self.assertIn("A.txt", self.tables_and_markdown()[1])

    def test_string_response_digest_and_legacy_raw_copy(self):
        generate = self.gateway.generate

        def as_text(request):
            return " \n" + json.dumps(generate(request), ensure_ascii=False, indent=3) + "\r\n"

        with patch.object(self.gateway, "generate", as_text):
            self.assertEqual(self.sync()["job"]["state"], "completed")
        original, markdown = self.tables_and_markdown()
        with self.service.storage.transaction() as db:
            text = db.execute("SELECT response_json FROM model_tasks").fetchone()[0]
            self.assertTrue(text.startswith(" \n") and text.endswith("\r\n"))
            # 老库虽只存标准化对象，但原模型响应文件与摘要均在。
            db.execute("UPDATE model_tasks SET response_json=?",
                       (json.dumps(json.loads(text), ensure_ascii=False, sort_keys=True, separators=(",", ":")),))
        self.service.review_revision(original["revision_id"], "复核原串", True)
        self.provider.add("B", ["2026年3月7日 后续材料"])
        self.assertEqual(self.sync()["units"][1]["state"], "reused")
        fresh, _ = self.tables_and_markdown()
        with self.service.storage.transaction() as db:
            row = db.execute("SELECT response_json FROM model_tasks WHERE state='reused'").fetchone()
            self.assertEqual(row[0], text)
            db.execute("UPDATE model_tasks SET response_json=json_set(response_json,'$.events[0].detail','九千元') "
                       "WHERE state='reused'")
        self.assert_unsealable(fresh)
        self.assertEqual(self.service.get_export(CASE, original["revision_id"])["markdown"], markdown)

    def test_retry_rechecks_successful_legacy_units_even_when_the_build_passed(self):
        self.provider.add("B", ["2026年5月1日 独立"])
        self.provider.add("C", ["2026年5月2日 待重试"])
        generate = self.gateway.generate

        def old_gateway(request):
            draft = generate(request)
            key = request["materials"][0]["material_id"]
            if key == "A":
                draft["sources"]["S1"]["locator"] = "A.txt P1-2：签收"
            if key == "C":
                draft["sources"]["S1"]["quote"] = "旧引文不匹配"
            return draft

        with patch("app.processing.service._PAGE_TAIL", re.compile(r"(?!)")), \
                patch.object(self.gateway, "generate", old_gateway):
            first = self.sync()
        self.assertEqual(first["job"]["state"], "partial_failed")
        self.assertEqual(first["units"][-1]["state"], "completed")
        old, original = self.tables_and_markdown()
        self.assertIn("P1-2", original)
        self.gateway.calls.clear()
        self.service.retry_job(old["job_id"])
        self.assertEqual(self.run_job(first["job"])["job"]["state"], "completed")
        self.assertEqual([r["materials"][0]["material_id"] for r in self.gateway.calls], ["A", "C"])
        fresh, markdown = self.tables_and_markdown()
        self.assertNotEqual(old["revision_id"], fresh["revision_id"])
        self.assertNotIn("P1-2", markdown)
        self.assertEqual(len(fresh["events"]), 4)

    def test_cached_response_is_checked_against_frozen_pages(self):
        self.sync()
        with self.service.storage.transaction() as connection:
            row = connection.execute("SELECT response_json FROM model_tasks").fetchone()
            fragment = json.loads(row["response_json"])
            fragment["sources"]["S1"]["quote"] = "原文不存在"
            connection.execute("UPDATE model_tasks SET response_json = ?", (json.dumps(fragment),))
        self.provider.add("B", ["2026年7月5日 补充"])
        # 即使旧缓存筛选曾漏检，逐件校验仍须隔离，不污染 B。
        with patch.object(self.service, "_cached_citation_error", return_value=False):
            result = self.sync()
        self.assertEqual(result["units"][1]["error_code"], "CITATION_ERROR")
        self.assertEqual(len(self.gateway.calls), 2)
        self.assertNotIn("原文不存在", self.tables_and_markdown()[1])
        self.assertNotIn("A.txt", self.tables_and_markdown()[1])
        self.gateway.calls.clear()
        self.service.retry_job(result["job"]["job_id"])
        self.assertEqual(self.run_job(result["job"])["job"]["state"], "completed")
        self.assertEqual([r["materials"][0]["material_id"] for r in self.gateway.calls], ["A"])
        self.assertIn("A.txt 第1页", self.tables_and_markdown()[1])

    def test_version_drift_fails_before_model_then_syncs_new_snapshot(self):
        original = self.service.start_for_case(CASE)
        self.provider.add("A", ["2026年7月9日 新记录", "2026年7月10日 补充"], "v2")
        failed = self.run_job(original)
        self.assertEqual(failed["job"]["state"], "partial_failed")
        self.assertEqual(failed["units"][0]["error_code"], "MATERIAL_READ_ERROR")
        self.assertIn("重新同步", failed["units"][0]["error_message"])
        self.assertEqual(self.gateway.calls, [])
        updated = self.run_job(self.service.sync_case(CASE)["job"])
        self.assertEqual(updated["job"]["state"], "completed")
        self.assertNotEqual(updated["job"]["snapshot_id"], original["snapshot_id"])
        self.assertEqual(self.gateway.calls[0]["materials"][0]["file_version"], "v2")

    def test_later_page_must_belong_to_the_material_and_requested_page(self):
        original = self.provider.get_page

        def wrong(key, number):
            page = original(key, number)
            if number == 2:
                page.update(self.changed)
            return page

        with patch.object(self.provider, "get_page", wrong):
            for changed in ({"material_id": "B"}, {"page_no": 1}, {"page_no": 0}):
                with self.subTest(changed=changed):
                    self.changed = changed
                    self.provider.add("A", ["第一页", "第二页"], str(changed))
                    result = self.run_job(self.service.sync_case(CASE)["job"])
                    self.assertEqual(result["units"][0]["error_code"], "MATERIAL_READ_ERROR")
                    self.assertEqual(self.gateway.calls, [])

    def test_old_page_without_optional_source_details(self):
        with patch.object(self.provider, "get_page", side_effect=lambda key, n: {"text": "第%d页正文" % n}):
            result = self.run_job(self.service.start_for_case(CASE))
        self.assertEqual(result["job"]["state"], "completed")
        pages = self.gateway.calls[0]["materials"][0]["pages"]
        self.assertEqual([page["page_no"] for page in pages], [1, 2])
        self.assertEqual(pages[1]["source_version"], "v1")
        self.assertEqual(self.tables_and_markdown()[0]["events"][0]["sources"][0]["name"], "A.txt")
