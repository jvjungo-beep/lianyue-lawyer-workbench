from __future__ import annotations

import os
import sys
import tempfile
import time
import unittest
from pathlib import Path

SKILL_ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SKILL_ROOT))

from core.case_runtime import _split_blocks, create_batch, create_case, prepare_batch, revision_dir
from core.fact_runtime import render_records
from core.store import read_json


@unittest.skipUnless(os.environ.get("LEGAL_FACT_RUN_SCALE") == "1", "规模验收设置 LEGAL_FACT_RUN_SCALE=1")
class ScaleTests(unittest.TestCase):
    def test_500_page_pdf_routing(self) -> None:
        from pypdf import PdfWriter
        with tempfile.TemporaryDirectory(prefix="lcfc-scale-pdf-") as tmp:
            case = create_case(Path(tmp) / "案件库", "500页路由")
            batch = create_batch(case)
            writer = PdfWriter()
            for _ in range(500):
                writer.add_blank_page(width=100, height=100)
            with (batch / "input" / "原件" / "500页.pdf").open("wb") as handle:
                writer.write(handle)
            started = time.monotonic()
            revision_id = prepare_batch(case, batch.name)
            revision = revision_dir(case, batch.name, revision_id)
            material = read_json(revision / "materials.json")[0]
            self.assertEqual(len(material["processing_items"]), 500)
            print(f"500页路由耗时: {time.monotonic() - started:.3f}s")

    def test_1000_blocks_and_10000_facts_projection(self) -> None:
        text = "".join(f"<!-- ===== PDF页序 P{i} ===== -->\n第{i}页材料\n" for i in range(1, 1001))
        blocks = _split_blocks(text, "M001", 1)
        self.assertEqual(len(blocks), 1000)
        excerpts = []
        facts = []
        for i in range(1, 10001):
            qid = f"Q{i:06d}"
            fid = f"F{i:06d}"
            excerpts.append({"excerpt_id": qid, "material_id": "M001", "block_ids": ["B000001"],
                             "locator": "第1行", "literal_text": f"记录{i}",
                             "carrier_digest": "fixture", "verification_status": "text_read",
                             "verification_ref": None, "fact_ids": [fid]})
            facts.append({"contract_version": "fact-chronology-2.0", "fact_id": fid,
                          "statement": f"材料载明记录{i}。", "person_ids": [], "block_ids": ["B000001"],
                          "time_text": "时间待核", "sort_time": None, "time_precision": "unknown",
                          "time_role": "unknown", "presentation": "timeline", "presentation_reason": "",
                          "event_group": None, "evidence_form": "other", "content_nature": "other",
                          "proof_scope": "content_recorded", "source_excerpt_ids": [qid],
                          "material_ids": ["M001"], "reading_status": "text_read",
                          "dispute_status": "unknown", "lifecycle_status": "active", "revision_log": []})
        started = time.monotonic()
        report, chronology = render_records([], facts, excerpts, [], [{"material_id": "M001", "name": "规模夹具"}])
        self.assertEqual(len(chronology["events"]), 10000)
        self.assertIn("记录10000", report)
        print(f"1000块／10000事实投影耗时: {time.monotonic() - started:.3f}s")


if __name__ == "__main__":
    unittest.main()
