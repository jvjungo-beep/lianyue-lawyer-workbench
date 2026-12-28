"""长合同分段审查辅助：document_manifest 与分段结果校验（SPEC §5.10 情况 C）。

- 只按真实正文块边界顺序切分，不拆块、不改写原文、不做摘要替代。
- manifest 记录全量原件/正文 SHA、分段边界、block→segment 映射与相邻段关系。
- 分段结果只作候选；最终必须通过 compile_draft 对全量原文的统一校验。
- 本模块不调用模型。
"""
from __future__ import annotations

import hashlib
import os
import re

from document_model import text_hash

MANIFEST_VERSION = 'document-manifest/1'
DEFAULT_SEGMENT_MAX_CHARS = 6000
DEFAULT_SEGMENT_MAX_BLOCKS = 60
_ID_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_-]{0,31}$")


def _int_env(name, default):
    try:
        value = int(os.environ.get(name, ""))
    except (TypeError, ValueError):
        return default
    return value if value > 0 else default


def segment_limits(max_chars=None, max_blocks=None):
    """分段预算：显式参数 > 环境变量 > 默认值（6000 字 / 60 块）。"""
    return (
        int(max_chars) if max_chars else _int_env('CONTRACT_REVIEW_SEGMENT_MAX_CHARS', DEFAULT_SEGMENT_MAX_CHARS),
        int(max_blocks) if max_blocks else _int_env('CONTRACT_REVIEW_SEGMENT_MAX_BLOCKS', DEFAULT_SEGMENT_MAX_BLOCKS),
    )


def build_document_manifest(blocks, source_file_sha256, source_text_sha256, max_chars=None, max_blocks=None):
    """按正文块边界贪心分段并生成 document_manifest。块/句子不会被切碎。"""
    max_chars, max_blocks = segment_limits(max_chars, max_blocks)
    blocks = [b for b in blocks if str(b.get('text') or '').strip()]
    if not blocks:
        raise ValueError('合同没有可审查的正文文本，无法生成 document_manifest')
    chunks = []
    current = []
    current_chars = 0
    for block in blocks:
        length = len(str(block.get('text') or ''))
        if current and (current_chars + length > max_chars or len(current) + 1 > max_blocks):
            chunks.append(current)
            current = []
            current_chars = 0
        current.append(block)
        current_chars += length
    if current:
        chunks.append(current)

    segments = []
    block_to_segment = {}
    total = len(chunks)
    for index, chunk in enumerate(chunks, 1):
        segment_id = 'seg-%02d' % index
        block_ids = [b['block_id'] for b in chunk]
        for block_id in block_ids:
            block_to_segment[block_id] = segment_id
        segments.append({
            'segment_id': segment_id,
            'index': index,
            'block_ids': block_ids,
            'block_count': len(block_ids),
            'char_count': sum(len(str(b.get('text') or '')) for b in chunk),
            'text_sha256': text_hash('\n'.join(str(b.get('text') or '') for b in chunk)),
            'id_prefix': 'S%02d-' % index,
            'previous_segment_id': ('seg-%02d' % (index - 1)) if index > 1 else None,
            'next_segment_id': ('seg-%02d' % (index + 1)) if index < total else None,
        })
    return {
        'manifest_version': MANIFEST_VERSION,
        'source_file_sha256': source_file_sha256,
        'source_text_sha256': source_text_sha256,
        'block_count': len(blocks),
        'char_count': sum(len(str(b.get('text') or '')) for b in blocks),
        'segment_count': total,
        'segmentation': {
            'max_chars': max_chars,
            'max_blocks': max_blocks,
            'rule': '按原正文块顺序贪心切分；不拆块、不改写、不压缩；单块超过预算时独占一段',
        },
        'segments': segments,
        'block_to_segment': block_to_segment,
    }


def manifest_consistency_errors(manifest, blocks):
    """核对 manifest 的块映射完整、无重复、无缺漏。供测试与校验共用。"""
    errors = []
    if not isinstance(manifest, dict):
        return ['manifest 必须是 JSON 对象']
    segs = manifest.get('segments')
    if not isinstance(segs, list) or not segs:
        return ['manifest.segments 必须是非空数组']
    block_ids = [b['block_id'] for b in blocks]
    by_id = {b['block_id']: b for b in blocks}
    seen = []
    for i, seg in enumerate(segs):
        if not isinstance(seg, dict):
            errors.append('manifest.segments[%d] 必须是对象' % i)
            continue
        if seg.get('index') != i + 1:
            errors.append('manifest.segments[%d].index 不连续' % i)
        if seg.get('segment_id') != 'seg-%02d' % (i + 1):
            errors.append('manifest.segments[%d].segment_id 与 index 不一致' % i)
        for bid in seg.get('block_ids') or []:
            if bid not in by_id:
                errors.append('manifest 引用不存在的 block_id：%s' % bid)
                continue
            seen.append(bid)
        if seg.get('block_count') != len(seg.get('block_ids') or []):
            errors.append('manifest.segments[%d].block_count 不一致' % i)
    if seen != block_ids:
        errors.append('manifest 的 block→segment 映射必须按原文顺序覆盖全部正文块且不重不漏')
    if manifest.get('block_count') != len(blocks):
        errors.append('manifest.block_count 与真实正文块数不一致')
    if manifest.get('block_to_segment') != {bid: seg['segment_id'] for seg in segs if isinstance(seg, dict) for bid in (seg.get('block_ids') or [])}:
        errors.append('manifest.block_to_segment 与 segments 不一致')
    return errors


def _hits(texts, quote):
    count = 0
    for text in texts:
        start = 0
        while True:
            found = text.find(quote, start)
            if found < 0:
                break
            count += 1
            start = found + 1
    return count


def validate_segment_result(segment, result, blocks):
    """校验单个分段模型输出的最小证据/命名空间约束（不替代全局 compile_draft）。"""
    errors = []
    if not isinstance(result, dict):
        return ['分段结果顶层必须是 JSON 对象']
    if result.get('segment_id') != segment.get('segment_id'):
        errors.append('segment_id 必须为 %s' % segment.get('segment_id'))
    summary = result.get('segment_summary')
    if not isinstance(summary, str) or not summary.strip():
        errors.append('segment_summary 必须是非空字符串')
    allowed = set(segment.get('block_ids') or [])
    block_by_id = {b['block_id']: b for b in blocks}

    def check_quote(bids, block_path, quote, quote_path, required=True):
        texts = []
        for bid in bids:
            if not isinstance(bid, str) or bid not in allowed or bid not in block_by_id:
                errors.append('%s: 只能引用本段 block_id，不得引用其他段或不存在块：%s' % (block_path, bid))
            else:
                texts.append(block_by_id[bid]['text'])
        if not required and quote in (None, ''):
            return
        if not isinstance(quote, str) or not quote.strip():
            errors.append('%s: 必须是非空原文字符串' % quote_path)
            return
        count = _hits(texts, quote)
        if count == 0:
            errors.append('%s: 不是本段指定块的逐字摘录（不得跨段伪造引文）' % quote_path)
        elif count > 1:
            errors.append('%s: 在本段所列块中出现 %d 次，无法唯一定位' % (quote_path, count))

    prefix = segment.get('id_prefix') or ('S%02d-' % int(segment.get('index') or 0))
    findings = result.get('findings')
    if findings is None:
        findings = []
    if not isinstance(findings, list):
        errors.append('findings 必须是数组')
        findings = []
    local_ids = set()
    for i, finding in enumerate(findings):
        path = 'findings[%d]' % i
        if not isinstance(finding, dict):
            errors.append('%s 必须是对象' % path)
            continue
        fid = finding.get('id')
        if not isinstance(fid, str) or not _ID_RE.match(fid.strip()):
            errors.append('%s.id 必须是字母开头的合法唯一标识（≤32）' % path)
            continue
        fid = fid.strip()
        if not fid.startswith(prefix):
            errors.append('%s.id 必须以本段命名空间 %s 开头（如 %sF1）' % (path, prefix, prefix))
        if fid in local_ids:
            errors.append('%s.id 重复：%s' % (path, fid))
        local_ids.add(fid)
        bids = finding.get('block_ids')
        if bids is None:
            bids = []
        if not isinstance(bids, list):
            errors.append('%s.block_ids 必须是数组' % path)
            bids = []
        check_quote(bids, path + '.block_ids', finding.get('quote'), path + '.quote', required=False)
        related = finding.get('related_quotes')
        if related is None:
            continue
        if not isinstance(related, list):
            errors.append('%s.related_quotes 必须是数组' % path)
            continue
        for j, item in enumerate(related):
            ref = '%s.related_quotes[%d]' % (path, j)
            if not isinstance(item, dict):
                errors.append('%s 必须是对象' % ref)
                continue
            check_quote([item.get('block_id')], ref + '.block_id', item.get('quote'), ref + '.quote')
    edits = result.get('edits')
    if edits is None:
        edits = []
    if not isinstance(edits, list):
        errors.append('edits 必须是数组')
        edits = []
    for i, edit in enumerate(edits):
        if not isinstance(edit, dict):
            errors.append('edits[%d] 必须是对象' % i)
            continue
        fid = edit.get('finding_id')
        if not isinstance(fid, str) or fid not in local_ids:
            errors.append('edits[%d].finding_id 必须引用本段 findings 中的 id' % i)
        range_edit = edit.get('action') in ('replace', 'delete')
        if range_edit or edit.get('target_quote') or edit.get('block_id'):
            check_quote([edit.get('block_id')], 'edits[%d].block_id' % i,
                        edit.get('target_quote'), 'edits[%d].target_quote' % i, required=range_edit)
    questions = result.get('questions')
    if questions is not None and not isinstance(questions, list):
        errors.append('questions 必须是数组')
    return errors

