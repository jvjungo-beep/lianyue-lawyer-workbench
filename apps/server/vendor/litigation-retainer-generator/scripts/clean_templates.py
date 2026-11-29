#!/usr/bin/env python3
"""
模板预处理：合并相邻同格式 run，消除碎片化
Clean Template Run Merger

将 模板-不能修改/ 下所有 .docx 的相邻同格式 run 合并，
输出到 模板-清洁版/，之后 generator 改为引用清洁版。
"""

import argparse
import os
import shutil
from docx import Document
from lxml import etree


def runs_equal(a, b):
    """仅在完整 run 属性一致时合并，避免丢失颜色、语言或上下标等格式。"""
    return etree.tostring(a._r.rPr) == etree.tostring(b._r.rPr)


def merge_para_runs(para):
    """合并段落内相邻同格式 run，清除空 run"""
    runs = para.runs
    if len(runs) < 2:
        return

    merged = []
    current = runs[0]
    current_text = current.text

    for r in runs[1:]:
        if runs_equal(current, r):
            current_text += r.text
        else:
            merged.append(current_text)
            current = r
            current_text = r.text
    merged.append(current_text)

    # 写入合并结果 (重用现存 run)
    for i, text in enumerate(merged):
        if i < len(runs):
            runs[i].text = text
        else:
            para.add_run(text)
    # 清空多余 run
    for i in range(len(merged), len(runs)):
        runs[i].text = ""


def clean_docx(src_path, dst_path):
    """合并一个 docx 中所有 run"""
    shutil.copy2(src_path, dst_path)
    doc = Document(dst_path)

    def process(paragraphs):
        for para in paragraphs:
            merge_para_runs(para)

    process(doc.paragraphs)

    for table in doc.tables:
        for row in table.rows:
            for cell in row.cells:
                process(cell.paragraphs)

    for section in doc.sections:
        for h in [section.header, section.footer,
                  section.first_page_header, section.first_page_footer,
                  section.even_page_header, section.even_page_footer]:
            if h:
                process(h.paragraphs)
                for table in h.tables:
                    for row in table.rows:
                        for cell in row.cells:
                            process(cell.paragraphs)

    doc.save(dst_path)


def main():
    parser = argparse.ArgumentParser(description="合并DOCX中相邻且格式完全相同的文本run")
    parser.add_argument("source", help="原始模板目录")
    parser.add_argument("destination", help="清理后模板目录")
    parser.add_argument("--force", action="store_true", help="明确删除并重建目标目录")
    args = parser.parse_args()
    src_root = os.path.abspath(os.path.expanduser(args.source))
    dst_root = os.path.abspath(os.path.expanduser(args.destination))

    if not os.path.isdir(src_root):
        parser.error(f"源目录不存在：{src_root}")
    if os.path.exists(dst_root):
        if not args.force:
            parser.error(f"目标目录已存在：{dst_root}；如需重建请加 --force")
        shutil.rmtree(dst_root)

    os.makedirs(dst_root, exist_ok=True)

    total_files = 0
    total_runs_before = 0
    total_runs_after = 0

    for root, dirs, files in os.walk(src_root):
        for fname in files:
            if not fname.endswith('.docx'):
                continue
            src_path = os.path.join(root, fname)
            rel_path = os.path.relpath(src_path, src_root)
            dst_path = os.path.join(dst_root, rel_path)
            os.makedirs(os.path.dirname(dst_path), exist_ok=True)

            # 统计原始 run 数
            orig_doc = Document(src_path)
            orig_runs = sum(1 for p in orig_doc.paragraphs for r in p.runs if r.text.strip())

            clean_docx(src_path, dst_path)

            # 统计清理后 run 数
            new_doc = Document(dst_path)
            new_runs = sum(1 for p in new_doc.paragraphs for r in p.runs if r.text.strip())

            reduction = orig_runs - new_runs
            pct = f"-{reduction}/{orig_runs}" if reduction > 0 else "no change"
            print(f"  {rel_path}: {orig_runs} → {new_runs} runs ({pct})")

            total_files += 1
            total_runs_before += orig_runs
            total_runs_after += new_runs

    print(f"\n完成: {total_files} 文件, {total_runs_before} → {total_runs_after} runs"
          f" (-{total_runs_before - total_runs_after}, {(total_runs_before - total_runs_after)*100//max(total_runs_before,1)}%)")


if __name__ == "__main__":
    main()
