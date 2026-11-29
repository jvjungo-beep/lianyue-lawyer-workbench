#!/usr/bin/env python3
"""将 Word 信息采集表更新为两位律师的按需输入字段。"""

from copy import deepcopy
from pathlib import Path

from docx import Document


PATH = Path(__file__).resolve().parents[1] / "assets" / "intake" / "诉讼委托案件信息采集模板.docx"


def main() -> None:
    document = Document(PATH)
    table = document.tables[0]
    if any(row.cells[0].text == "律师1姓名" for row in table.rows):
        return
    original_attorney_row = table.rows[3]._tr
    for _ in range(3):
        inserted = deepcopy(original_attorney_row)
        original_attorney_row.addnext(inserted)
        original_attorney_row = inserted

    labels = ("律师1姓名", "律师1电话", "律师2姓名", "律师2电话")
    for index, label in enumerate(labels, start=3):
        table.rows[index].cells[0].text = label
        table.rows[index].cells[1].text = ""

    matter_number_row = next(row for row in table.rows if row.cells[0].text == "律所案件编号")
    table._tbl.remove(matter_number_row._tr)
    document.save(PATH)


if __name__ == "__main__":
    main()
