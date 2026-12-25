import sys
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
sys.path[:0] = [str(ROOT/"scripts"), str(ROOT/"runtime"), str(ROOT/"runtime/tests")]
from archive import projection, batch_summary, material_summary
from tables import validate_report_text
from test_workflow import (create_case, create_batch, prepare_batch, populate_single, populate_second,
                           publish_batch, publish_case, prepare_case_merge, CONTRACT_TEXT, PAID_TEXT, UNPAID_TEXT)
from core.fact_runtime import (validate_report_text as legacy_check, render_records, review_case_relation,
                               set_batch_exclusion)
from core.store import read_jsonl


class Archive(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name).resolve()
        self.case = create_case(self.root, "迁移测试")

    def add(self, second=False):
        batch = create_batch(self.case)
        (batch/"input/原件/合同摘录.txt").write_text(CONTRACT_TEXT, encoding="utf-8")
        if second:
            (batch/"input/补充说明.md").write_text(PAID_TEXT+"\n"+UNPAID_TEXT, encoding="utf-8")
        rid = prepare_batch(self.case, batch.name)
        self.assertIn(rid, batch_summary(self.case)[-1]["pending_candidate_revision_ids"])
        (populate_second if second else populate_single)(self.case, batch.name, rid)
        publish_batch(self.case, batch.name, rid)
        return batch

    def test_batch(self):
        b = self.add()
        self.assertEqual(validate_report_text(projection(self.case, b.name)), [2, 1])
        self.assertFalse(batch_summary(self.case)[0]["pending_candidate_revision_ids"])
        set_batch_exclusion(self.case, b.name, True, "重复材料")
        self.assertEqual(batch_summary(self.case)[0]["exclusion_reason"], "重复材料")
        (b/"input/原件/合同摘录.txt").write_text("变化", encoding="utf-8")
        with self.assertRaises(ValueError):
            projection(self.case, b.name)

    def test_cross_batch(self):
        b1 = self.add()
        publish_case(self.case, prepare_case_merge(self.case))
        self.assertIn(b1.name, projection(self.case))
        b2 = self.add(True)
        with self.assertRaises(ValueError):
            projection(self.case)
        rid = prepare_case_merge(self.case)
        cross = read_jsonl(self.case/"案件汇总/revisions"/rid/"cross_batch_relations.jsonl")
        review_case_relation(self.case, rid, cross[0]["relation_id"], "confirmed", "合成测试", "合同原文相同")
        publish_case(self.case, rid)
        text = projection(self.case)
        self.assertEqual(validate_report_text(text), [4, 3])
        for word in (b1.name, b2.name, "已支付", "未收到", "同名待分辨"):
            self.assertIn(word, text)
        cmd = [sys.executable, str(ROOT/"scripts/archive.py"), "export", "--case-root", str(self.case),
               "--out", str(self.root/"成品.md")]
        subprocess.run(cmd, check=True, capture_output=True)
        self.assertEqual((self.root/"成品.md").read_text(encoding="utf-8"), text)
        self.assertNotEqual(subprocess.run(cmd, capture_output=True).returncode, 0)

    def test_inventory(self):
        from pypdf import PdfWriter
        b = create_batch(self.case)
        writer = PdfWriter()
        writer.add_blank_page(width=72, height=72)
        with (b/"input/原件/扫描.pdf").open("wb") as target:
            writer.write(target)
        (b/"input/原件/未知.zip").write_bytes(b"unsupported")
        rid = prepare_batch(self.case, b.name)
        data = material_summary(b/"work/revisions"/rid)
        self.assertEqual(data["file_count"], 2)
        self.assertEqual(len(data["verification_tasks"]), 1)
        self.assertEqual(len(data["exceptions"]), 1)

    def test_validator(self):
        text, _ = render_records([], [], [], [], [])
        self.assertFalse(legacy_check(text))
        for bad in ("# 案件事实整理\n## 一、人物表\n## 二、案情大事记",
                    text+"| 1 | 2 | 3 | 4 | 5 |", text+"| 1 | 2 | 3 | |"):
            self.assertTrue(legacy_check(bad))
