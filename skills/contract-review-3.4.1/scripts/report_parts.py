"""内部审查底稿分节存储与完整性校验（SPEC §5.10 情况 C）。

- 完整 `审查底稿.json` 仍保留（向后兼容）；另外按逻辑单元写 `report_parts/part-XX.json` + `internal_report_manifest.json`。
- 每个 part 有 index/scope/title/block_ids/content_sha256；manifest 校验齐全、顺序正确、无缺漏才视为可发布。
- parts 合并后必须与完整底稿规范化 JSON 完全一致（sha256 校验）。
"""
from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path

REPORT_MANIFEST_VERSION = 'internal-report-manifest/1'
REPORT_PART_DIR = 'report_parts'
DEFAULT_PART_MAX_CHARS = 12000
_PART_FILE_RE = re.compile(r"^report_parts/part-[0-9]{2,}\.json$")

_GROUPS = [
    ('meta_contract_map', '审查范围、合同地图与尺度审计', [
        'schema_version', 'engine_version', 'review_engine', 'review_protocol_version',
        'source_file_sha256', 'source_text_sha256', 'role', 'review_mode', 'contract_type',
        'type_note', 'applicability', 'effective_scale', 'scale_triggers', 'gate_profile',
        'document_manifest', 'segmentation', 'contract_understanding', 'review_scope',
        'reviewer', 'reviewed_at', 'disclaimer'
    ]),
    ('findings', '实质审查发现台账', ['findings']),
    ('edits_outcome', '修订计划、结果与写回状态', ['edits', 'outcome', 'emitted']),
    ('review_core', '自我复核、追问、假设与总体意见', ['self_review', 'questions', 'assumptions', 'not_reviewed', 'recommended_next_step', 'overall_conclusion']),
    ('risk_summary', '写回兼容风险摘要', ['risks']),
]


def _canonical(obj):
    return json.dumps(obj, ensure_ascii=False, sort_keys=True, separators=(',', ':'))


def _sha_obj(obj):
    return hashlib.sha256(_canonical(obj).encode('utf-8')).hexdigest()


def _collect_block_ids(obj):
    found = set()

    def walk(node):
        if isinstance(node, dict):
            for key, value in node.items():
                if key == 'block_id' and isinstance(value, str):
                    found.add(value)
                elif key == 'block_ids' and isinstance(value, list):
                    found.update(item for item in value if isinstance(item, str))
                else:
                    walk(value)
        elif isinstance(node, list):
            for item in node:
                walk(item)

    walk(obj)
    return sorted(found)


def _chunk_list(items, budget):
    chunks = []
    current = []
    current_len = 0
    for item in items:
        size = len(json.dumps(item, ensure_ascii=False))
        if current and current_len + size > budget:
            chunks.append(current)
            current = []
            current_len = 0
        current.append(item)
        current_len += size
    if current:
        chunks.append(current)
    return chunks


def build_report_parts(result, max_part_chars=None):
    """返回 (manifest, parts)；parts 为 [{meta, payload}]，合并后与 result 完全一致。"""
    if not isinstance(result, dict):
        raise ValueError('report result 必须是 JSON 对象')
    budget = max_part_chars if isinstance(max_part_chars, int) and max_part_chars > 0 else DEFAULT_PART_MAX_CHARS
    payloads = []  # (scope, title, payload)
    used = set()
    for scope, title, keys in _GROUPS:
        present = [k for k in keys if k in result]
        if not present:
            continue
        used.update(present)
        if scope == 'findings':
            items = result.get('findings') or []
            chunks = _chunk_list(items, budget) if items else [[]]
            for ci, chunk in enumerate(chunks, 1):
                scope_i = scope if len(chunks) == 1 else "%s[%d]" % (scope, ci)
                payloads.append((scope_i, title, {'findings': chunk}))
        else:
            payloads.append((scope, title, {k: result[k] for k in present}))
    leftover = {k: v for k, v in result.items() if k not in used}
    if leftover:
        payloads.append(('other', '其他字段', leftover))
    if not payloads:
        payloads.append(('other', '其他字段', {}))

    parts = []
    manifest_parts = []
    for index, (scope, title, payload) in enumerate(payloads, 1):
        file_name = '%s/part-%02d.json' % (REPORT_PART_DIR, index)
        entry = {
            'part_id': 'part-%02d' % index,
            'index': index,
            'scope': scope,
            'title': title,
            'block_ids': _collect_block_ids(payload),
            'content_sha256': _sha_obj(payload),
            'file_name': file_name,
            'required': True,
        }
        manifest_parts.append(entry)
        parts.append({'meta': entry, 'payload': payload})
    manifest = {
        'manifest_version': REPORT_MANIFEST_VERSION,
        'source_file_sha256': result.get('source_file_sha256', ''),
        'source_text_sha256': result.get('source_text_sha256', ''),
        'reviewed_at': result.get('reviewed_at', ''),
        'part_count': len(parts),
        'parts': manifest_parts,
        'full_report_sha256': _sha_obj(result),
        'completeness': {'all_required': True, 'gaps': []},
    }
    return manifest, parts


def merge_part_payloads(payloads):
    merged = {}
    for payload in payloads:
        for key, value in payload.items():
            if key == 'findings' and 'findings' in merged and isinstance(value, list):
                merged['findings'] = list(merged['findings']) + list(value)
            else:
                merged[key] = value
    return merged


def write_report_parts(out_dir, result, max_part_chars=None):
    """写分节文件与 manifest 并校验完整性；返回 manifest。仅用于新的审查输出目录。"""
    from safe_io import write_text

    base = Path(out_dir)
    manifest, parts = build_report_parts(result, max_part_chars)
    part_dir = base / REPORT_PART_DIR
    for part in parts:
        target = base / part['meta']['file_name']
        write_text(str(target), json.dumps(part['payload'], ensure_ascii=False, indent=2, sort_keys=True))
    write_text(str(base / 'internal_report_manifest.json'), json.dumps(manifest, ensure_ascii=False, indent=2))
    errors = verify_report_parts(base)
    if errors:
        raise ValueError('内部底稿分节完整性校验失败：' + '；'.join(errors[:5]))
    return manifest


def stage_report_parts(out_dir, result, staging_dir, staged, max_part_chars=None):
    """在临时目录搭出 parts 文件并把目标路径→临时路径加入 staged，供 publish_bundle 原子发布。"""
    manifest, parts = build_report_parts(result, max_part_chars)
    staging = Path(staging_dir)
    staging.mkdir(parents=True, exist_ok=True)
    for part in parts:
        temp_file = staging / ('part-%02d.json' % part['meta']['index'])
        temp_file.write_text(json.dumps(part['payload'], ensure_ascii=False, indent=2, sort_keys=True), encoding='utf-8')
        staged[str(Path(out_dir) / part['meta']['file_name'])] = str(temp_file)
    manifest_file = staging / 'internal_report_manifest.json'
    manifest_file.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding='utf-8')
    staged[str(Path(out_dir) / 'internal_report_manifest.json')] = str(manifest_file)
    return manifest


def verify_report_parts(out_dir):
    """校验分节齐全、顺序正确、指纹一致、合并后与完整底稿一致。返回错误列表。"""
    base = Path(out_dir)
    errors = []
    manifest_path = base / 'internal_report_manifest.json'
    if not manifest_path.is_file():
        return ['缺少 internal_report_manifest.json']
    try:
        manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
    except Exception as exc:
        return ['internal_report_manifest.json 不是合法 JSON：%s' % exc]
    parts = manifest.get('parts')
    if not isinstance(parts, list) or not parts:
        return ['manifest.parts 必须是非空数组']
    if manifest.get('part_count') != len(parts):
        errors.append('manifest.part_count 与 parts 数量不一致')
    payloads = []
    for expected, entry in enumerate(parts, 1):
        if not isinstance(entry, dict):
            errors.append('parts[%d] 必须是对象' % (expected - 1))
            continue
        if entry.get('index') != expected:
            errors.append('part index 不连续/顺序错误：期望 %d' % expected)
        if entry.get('required') is not True:
            errors.append('part %s 未标记 required' % entry.get('part_id'))
        file_name = entry.get('file_name') or ''
        if not _PART_FILE_RE.match(file_name):
            errors.append('part %s file_name 非法' % entry.get('part_id'))
            continue
        path = base / file_name
        if not path.is_file():
            errors.append('缺少 part 文件：%s' % file_name)
            continue
        try:
            payload = json.loads(path.read_text(encoding='utf-8'))
        except Exception as exc:
            errors.append('part 文件不是合法 JSON：%s（%s）' % (file_name, exc))
            continue
        if _sha_obj(payload) != entry.get('content_sha256'):
            errors.append('part %s content_sha256 不一致' % entry.get('part_id'))
        payloads.append(payload)
    if errors:
        return errors
    merged = merge_part_payloads(payloads)
    if _sha_obj(merged) != manifest.get('full_report_sha256'):
        errors.append('全部 parts 合并后与完整底稿指纹不一致（缺漏/重复/被改）')
    return errors


def load_report_part(out_dir, index):
    """按 index 读取单个 part（仅做索引/结构校验；完整性见 verify_report_parts）。"""
    base = Path(out_dir)
    manifest = json.loads((base / 'internal_report_manifest.json').read_text(encoding='utf-8'))
    for entry in manifest.get('parts') or []:
        if entry.get('index') == index:
            payload = json.loads((base / entry['file_name']).read_text(encoding='utf-8'))
            return {'manifest': manifest, 'part': entry, 'payload': payload}
    raise KeyError('报告分节不存在：%s' % index)
