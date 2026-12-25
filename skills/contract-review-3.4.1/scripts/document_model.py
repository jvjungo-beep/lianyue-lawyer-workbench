"""Ordered document blocks and explicit revision views (F02/F03)."""
import hashlib
import re


def text_hash(text):
    return hashlib.sha256(text.encode('utf-8')).hexdigest()


def file_hash(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as stream:
        for chunk in iter(lambda: stream.read(65536), b''):
            digest.update(chunk)
    return digest.hexdigest()


def visible_text(element, view='final'):
    from docx.oxml.ns import qn
    if view not in ('final', 'original'):
        raise ValueError('view 必须为 final 或 original')
    excluded = {'del', 'moveFrom'} if view == 'final' else {'ins', 'moveTo'}
    def walk(node):
        local = node.tag.rsplit('}', 1)[-1]
        if local in excluded or local in {'txbxContent', 'instrText'}:
            return ''
        if node.tag == qn('w:t') or (view == 'original' and node.tag == qn('w:delText')):
            return node.text or ''
        if node.tag == qn('w:tab'):
            return '\t'
        if local in {'br', 'cr'}:
            return '\n'
        return ''.join(walk(child) for child in node)
    return walk(element)


def docx_blocks(doc, view='final'):
    from docx.oxml.ns import qn
    blocks = []
    def walk(node, path, in_table=False, excluded=False):
        local = node.tag.rsplit('}', 1)[-1]
        skip = {'del', 'moveFrom'} if view == 'final' else {'ins', 'moveTo'}
        if local in skip or local == 'txbxContent':
            return
        if node.tag == qn('w:p'):
            text = visible_text(node, view)
            blocks.append({'block_id': path, 'text': text, 'element': node,
                           'in_table': in_table, 'text_hash': text_hash(text)})
            return
        for index, child in enumerate(node):
            walk(child, f'{path}/{index}', in_table or local == 'tbl')
    walk(doc.element.body, 'body')
    return blocks


def load_docx(path, view='final'):
    from docx import Document
    doc = Document(path)
    return doc, docx_blocks(doc, view)


def sentences(text):
    # Keep punctuation and absolute offsets; decimal dots are not sentence separators.
    for match in re.finditer(r'[^。！？；;\n]+[。！？；;]?|[^\n]+$', text):
        if match.group().strip():
            yield {'start': match.start(), 'end': match.end(), 'text': match.group(),
                   'text_hash': text_hash(match.group())}
