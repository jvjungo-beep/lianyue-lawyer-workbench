#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Traditional-mode conversion + validation wrapper.

Builds a docx from the cleaned document.sections (or delegates to KAI's
md2word_converter when --kai-converter is supplied), then runs the traditional
audit and writes document.output_path / document.audit / document.conversion.
"""
import argparse
import datetime as dt
import json
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import postfill_audit
import pyproc


def _docx_from_sections(sections, out_path):
    from docx import Document
    doc = Document()
    for s in sections:
        title = (s.get('title') or '').strip()
        if title:
            doc.add_heading(title, level=1)
        for para in (s.get('text') or '').split('\n'):
            if para.strip():
                doc.add_paragraph(para)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    doc.save(str(out_path))


def _md_from_sections(sections):
    parts = []
    for s in sections:
        parts.append('## ' + (s.get('title') or '').strip())
        parts.append((s.get('text') or '').strip())
        parts.append('')
    return '\n'.join(parts)


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument('--pack', required=True)
    ap.add_argument('--output', default=None)
    ap.add_argument('--kai-converter', default=None, help='path to KAI md2word_converter.py (optional)')
    ap.add_argument('--kai-doc-type', default='auto')
    args = ap.parse_args(argv)
    pack_path = Path(args.pack)
    pack = json.loads(pack_path.read_text(encoding='utf-8-sig'))
    doc = pack.get('document') or {}
    sections = doc.get('sections') or []
    if not sections:
        raise SystemExit('document.sections is empty; complete S1/S4 first')
    out = Path(args.output or doc.get('output_path') or (pack_path.parent / 'traditional-output.docx'))
    if args.kai_converter:
        md_path = out.with_suffix('.md')
        md_path.write_text(_md_from_sections(sections), encoding='utf-8')
        r = pyproc.run_py([args.kai_converter, str(md_path), '-o', str(out),
                           '--doc-type', args.kai_doc_type])
        if r.returncode != 0:
            print(pyproc.tail(r.stdout, 2000)); print(pyproc.tail(r.stderr, 2000))
            raise SystemExit('KAI converter failed; use built-in converter or fix the environment')
        converter = 'kai:' + str(args.kai_converter)
    else:
        if out.suffix.lower() == '.md':
            out.write_text(_md_from_sections(sections), encoding='utf-8')
            converter = 'builtin-markdown'
        else:
            _docx_from_sections(sections, out)
            converter = 'builtin-docx'
    doc['output_path'] = str(out.resolve())
    doc['conversion'] = {'converter': converter, 'converted_at': dt.datetime.now().astimezone().isoformat(timespec='seconds')}
    pack['document'] = doc
    audit = postfill_audit.audit_traditional(pack)
    doc['audit'] = {'status': audit['status'], 'checked_at': dt.datetime.now().astimezone().isoformat(timespec='seconds'),
                    'failures': audit.get('failures', []), 'ai_tells': audit.get('ai_tells', {})}
    pack['document'] = doc
    pack_path.write_text(json.dumps(pack, ensure_ascii=False, indent=2), encoding='utf-8')
    print(json.dumps({'output_path': doc['output_path'], 'converter': converter,
                      'audit_status': audit['status']}, ensure_ascii=False, indent=2))
    return 0 if audit['status'] == 'pass' else 1


if __name__ == '__main__':
    sys.exit(main())