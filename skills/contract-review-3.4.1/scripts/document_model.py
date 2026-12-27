"""Ordered document blocks and explicit revision views (F02/F03)."""
import hashlib
from io import BytesIO
from pathlib import Path
import re
from zipfile import is_zipfile


def text_hash(text):
    return hashlib.sha256(text.encode('utf-8')).hexdigest()


def file_hash(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as stream:
        for chunk in iter(lambda: stream.read(65536), b''):
            digest.update(chunk)
    return digest.hexdigest()


class SourceVersionMismatch(ValueError):
    """The input no longer matches the version used for review."""


def docx_snapshot(path, expected_version=None):
    """Parse and fingerprint the same bytes, even if the source path changes."""
    data = Path(path).read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    if expected_version is not None and expected_version.get('source_file_sha256') != digest:
        raise SourceVersionMismatch('原文件已改变，需重新审查 [F02]')
    stream = BytesIO(data)
    # python-docx only checks the ZIP container up front for filename inputs.
    if not is_zipfile(stream):
        from docx.opc.exceptions import PackageNotFoundError
        raise PackageNotFoundError('Package not found（合同文件不是有效的 DOCX 包）')
    stream.seek(0)
    return stream, digest


def word_local(el):
    """WordprocessingML local name (including strict XML), or '' for other elements."""
    tag = el.tag
    if not isinstance(tag, str) or not tag.startswith('{'):
        return ''
    namespace, _, local = tag[1:].partition('}')
    if namespace == 'http://schemas.openxmlformats.org/wordprocessingml/2006/main' or namespace.endswith('/wordprocessingml/main'):
        return local
    return ''


_DELETION_MARKERS = {'tr': ('trPr', 'del'), 'tc': ('tcPr', 'cellDel')}


def deleted_table_item(node):
    """The deletion marker lives in the row/cell properties, outside its text."""
    marker = _DELETION_MARKERS.get(word_local(node))
    return bool(marker and any(word_local(child) == marker[1]
                               for props in node if word_local(props) == marker[0]
                               for child in props))


def check_paragraph_break(paragraph):
    """Deleting or moving out a current paragraph mark joins adjacent paragraphs."""
    # Only inspect p/pPr/rPr, never moves of text or previous properties.
    marks = (word_local(mark)
             for props in paragraph if word_local(props) == 'pPr'
             for run_props in props if word_local(run_props) == 'rPr'
             for mark in run_props)
    for kind in marks:
        if kind in ('del', 'moveFrom'):
            action = '删除' if kind == 'del' else '移出'
            raise ValueError(f'原件含已{action}的段落标记，无法安全合并相邻段落。请先处理该修订或仅提供意见，不写回 Word')


def _on(prop):
    from docx.oxml.ns import qn
    return prop is not None and prop.get(qn('w:val'), '1').lower() not in ('0', 'false', 'off')


def run_hidden(run, inherited=False):
    """A direct on/off setting is absolute. Ignore previous values in rPrChange."""
    from docx.oxml.ns import qn
    prop = run.find(qn('w:rPr') + '/' + qn('w:vanish'))
    return inherited if prop is None else _on(prop)


class RunVisibility:
    """Resolve w:vanish once per style in this document, including basedOn chains."""
    def __init__(self, doc):
        from docx.oxml.ns import qn
        root = doc.styles.element
        self.default = _on(root.find('/'.join(qn('w:' + name) for name in
                                               ('docDefaults', 'rPrDefault', 'rPr', 'vanish'))))
        self.styles = {}
        self.defaults = {}
        self.cache = {}
        for el in root.findall(qn('w:style')):
            kind, key = el.get(qn('w:type')), el.get(qn('w:styleId'))
            if kind not in ('character', 'paragraph') or not key:
                continue
            self.styles[kind, key] = el
            if el.get(qn('w:default'), '').lower() in ('true', 'on', '1'):
                self.defaults[kind] = key

    def _toggle(self, kind, key):
        from docx.oxml.ns import qn
        if (kind, key) not in self.styles:
            key = self.defaults.get(kind)
        cache_key = (kind, key)
        if cache_key not in self.cache:
            seen = set()
            hidden = False
            # In a style w:vanish is a toggle. A repeated on reverses the
            # inherited state; off leaves it alone. Never follow a style cycle.
            while key not in seen and (kind, key) in self.styles:
                seen.add(key)
                style = self.styles[kind, key]
                hidden ^= run_hidden(style)
                base = style.find(qn('w:basedOn'))
                key = base.get(qn('w:val')) if base is not None else None
            self.cache[cache_key] = hidden
        return self.cache[cache_key]

    def hidden_runs(self, paragraph):
        from docx.oxml.ns import qn
        pstyle = paragraph.find(qn('w:pPr') + '/' + qn('w:pStyle'))
        inherited = self.default ^ self._toggle('paragraph', pstyle.get(qn('w:val')) if pstyle is not None else None)
        hidden = set()
        for run in paragraph.iter(qn('w:r')):
            style = run.find(qn('w:rPr') + '/' + qn('w:rStyle'))
            char = self._toggle('character', style.get(qn('w:val')) if style is not None else None)
            if run_hidden(run, inherited ^ char):
                hidden.add(run)
        return hidden


def visible_text(element, view='final', *, hidden_runs=None):
    if view not in ('final', 'original'):
        raise ValueError('view 必须为 final 或 original')
    excluded = {'del', 'moveFrom'} if view == 'final' else {'ins', 'moveTo'}
    def walk(node, in_run=False):
        local = word_local(node)
        # A paragraph tab stop (pPr/tabs/tab) is not a body tab (r/tab).
        if local in excluded or local in {'pPr', 'rPr', 'txbxContent', 'instrText'}:
            return ''
        if local == 'r' and (node in hidden_runs if hidden_runs is not None else run_hidden(node)):
            return ''
        if view == 'final' and local in ('tr', 'tc') and deleted_table_item(node):
            return ''
        if local == 't' or (view == 'original' and local == 'delText'):
            return node.text or ''
        # Positional and ordinary tabs both separate visible characters. Only
        # count run content, never tab stops or other formatting metadata.
        if in_run and local in {'tab', 'ptab'}:
            return '\t'
        if in_run and local == 'noBreakHyphen':
            return '-'
        if in_run and local in {'br', 'cr'}:
            return '\n'
        return ''.join(walk(child, local == 'r') for child in node)
    return walk(element)


def docx_blocks(doc, view='final'):
    from docx.oxml.ns import qn
    blocks = []
    visibility = RunVisibility(doc)
    def walk(node, path, in_table=False):
        local = node.tag.rsplit('}', 1)[-1]
        skip = {'del', 'moveFrom'} if view == 'final' else {'ins', 'moveTo'}
        if local in skip or local == 'txbxContent':
            return
        if view == 'final' and local in ('tr', 'tc') and deleted_table_item(node):
            return
        if node.tag == qn('w:p'):
            hidden = visibility.hidden_runs(node)
            text = visible_text(node, view, hidden_runs=hidden)
            blocks.append({'block_id': path, 'text': text, 'element': node,
                           'in_table': in_table, 'has_hidden_runs': bool(hidden), 'text_hash': text_hash(text)})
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
