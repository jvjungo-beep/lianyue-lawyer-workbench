"""Case, batch, intake and text-preparation runtime."""
from __future__ import annotations

import csv
import io
import json
import re
import shutil
import uuid
import zipfile
from datetime import datetime
from pathlib import Path
from xml.etree import ElementTree as ET

from .paths import ensure_within, relative_to_case, safe_component
from .store import (atomic_bytes, canonical_digest, file_lock, file_transaction, read_json,
                    read_jsonl, sha256_bytes, sha256_file, write_json, write_jsonl)

TEXT_SUFFIXES = {".txt", ".md", ".csv"}
OFFICE_SUFFIXES = {".docx", ".xlsx", ".pptx"}
IMAGE_SUFFIXES = {".jpg", ".jpeg", ".png", ".tif", ".tiff", ".bmp", ".webp"}
AUDIO_VIDEO = {".mp3", ".wav", ".m4a", ".aac", ".flac", ".mp4", ".mov", ".avi", ".mkv", ".wmv", ".flv"}
UNSUPPORTED = {".zip", ".rar", ".7z", ".tar", ".gz", ".eml", ".msg"}
CONTRACT_VERSION = "fact-chronology-2.0"
SKILL_VERSION = "2.0.0-dev"
PAGE_RE = re.compile(r"<!--\s*=+\s*PDF页序\s+P(\d+)\s*=+\s*-->", re.I)


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def case_info(case_root: Path) -> dict:
    info = read_json(Path(case_root) / "案件信息.json")
    if not info or not info.get("case_id"):
        raise ValueError(f"不是有效案件目录: {case_root}")
    return info


def case_index(case_root: Path) -> dict:
    return read_json(Path(case_root) / "案件索引.json", {"batches": []})


def save_case_index(case_root: Path, index: dict) -> None:
    write_json(Path(case_root) / "案件索引.json", index)


def create_case(library: Path, name: str) -> Path:
    library = Path(library)
    library.mkdir(parents=True, exist_ok=True)
    case_id = "C" + uuid.uuid4().hex[:12].upper()
    root = library / f"{case_id}-{safe_component(name)}"
    if root.exists():
        raise FileExistsError(root)
    root.mkdir(parents=True)
    (root / "artifacts").mkdir()
    (root / "案件汇总" / "revisions").mkdir(parents=True)
    (root / "案件汇总" / "output").mkdir(parents=True)
    write_json(root / "案件信息.json", {
        "case_id": case_id, "display_name": name, "created_at": now_iso(),
        "directory_schema_version": "1.0", "case_status": "active",
        "current_case_revision": None, "timezone": str(datetime.now().astimezone().tzinfo),
    })
    save_case_index(root, {"case_id": case_id, "batches": []})
    return root


def batch_dir(case_root: Path, batch: str) -> Path:
    root = ensure_within(Path(case_root), Path(case_root) / batch)
    if root.parent != Path(case_root).resolve() or not batch.startswith("输入案件事实-"):
        raise ValueError("批次必须直接位于案件目录下，且名称以‘输入案件事实-’开头")
    return root


def create_batch(case_root: Path) -> Path:
    case_root = Path(case_root)
    info = case_info(case_root)
    if info.get("case_status") == "archived":
        raise ValueError("归档案件不得新增批次")
    lock = case_root / "案件汇总" / "merge.lock"
    with file_lock(lock):
        date = datetime.now().astimezone().strftime("%Y%m%d")
        base = f"输入案件事实-{date}"
        existing = {p.name for p in case_root.iterdir() if p.is_dir() and p.name.startswith(base)}
        candidate = base
        seq = 2
        while candidate in existing:
            candidate = f"{base}-{seq:02d}"
            seq += 1
        root = case_root / candidate
        root.mkdir()
        (root / "input" / "原件").mkdir(parents=True)
        (root / "work" / "revisions").mkdir(parents=True)
        (root / "output").mkdir()
        batch_id = "IB" + date + ("-%02d" % (seq - 1) if candidate != base else "-01")
        write_json(root / "work" / "batch.json", {
            "batch_id": batch_id, "case_id": info["case_id"], "folder": candidate,
            "created_at": now_iso(), "processing_status": "open", "merge_status": "not_merged",
            "current_revision_id": None, "current_revision_digest": None, "sealed": False,
        })
        index = case_index(case_root)
        index.setdefault("batches", []).append({
            "batch_id": batch_id, "folder": candidate, "created_at": now_iso(),
            "processing_status": "open", "merge_status": "not_merged",
            "current_revision_id": None, "current_revision_digest": None,
            "included_in_case": False,
        })
        save_case_index(case_root, index)
    return root


def _update_batch_record_unlocked(case_root: Path, batch: str, **updates) -> None:
    root = batch_dir(case_root, batch)
    path = root / "work" / "batch.json"
    record = read_json(path, {})
    record.update(updates)
    write_json(path, record)
    index = case_index(case_root)
    for item in index.get("batches", []):
        if item["folder"] == batch:
            item.update({k: v for k, v in updates.items() if k in {
                "processing_status", "merge_status", "current_revision_id", "current_revision_digest"}})
            item["included_in_case"] = record.get("merge_status") == "merged"
    save_case_index(case_root, index)


def update_batch_record(case_root: Path, batch: str, **updates) -> None:
    # The index is shared by all batches, even though their fact stores are independent.
    case_root = Path(case_root)
    root = batch_dir(case_root, batch)
    with file_lock(root / "work" / "batch.lock"):
        with file_lock(case_root / "案件汇总" / "merge.lock"):
            paths = [root / "work" / "batch.json", case_root / "案件索引.json"]
            with file_transaction(case_root, root / "work", "update_batch_record", paths):
                _update_batch_record_unlocked(case_root, batch, **updates)


def _update_batch_record_batch_locked(case_root: Path, batch: str, **updates) -> None:
    """Update batch record/index when the caller already holds this batch lock."""
    case_root = Path(case_root)
    with file_lock(case_root / "案件汇总" / "merge.lock"):
        _update_batch_record_unlocked(case_root, batch, **updates)


def next_revision(work_root: Path, prefix: str) -> str:
    revisions = work_root / "revisions"
    numbers = []
    if revisions.exists():
        for p in revisions.iterdir():
            if p.is_dir() and p.name.startswith(prefix) and p.name[len(prefix):].isdigit():
                numbers.append(int(p.name[len(prefix):]))
    return f"{prefix}{(max(numbers) + 1 if numbers else 1):06d}"


def _read_text_file(path: Path) -> str:
    data = path.read_bytes()
    for encoding in ("utf-8-sig", "gb18030"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    raise ValueError("文本编码无法识别")


def _load_material_list(root: Path) -> tuple[dict[str, dict], list[dict]]:
    """Read optional input/材料清单.yaml and retain file/list reconciliation."""
    path = root / "input" / "材料清单.yaml"
    if not path.exists():
        return {}, []
    try:
        import yaml
        value = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
        rows = value.get("materials", []) if isinstance(value, dict) else value
        if not isinstance(rows, list):
            raise ValueError("materials 必须为列表")
    except Exception as exc:
        return {}, [{"type": "invalid_manifest", "path": "input/材料清单.yaml", "message": str(exc)}]
    declared, discrepancies = {}, []
    for index, row in enumerate(rows, 1):
        if not isinstance(row, dict) or not str(row.get("path") or row.get("name") or "").strip():
            discrepancies.append({"type": "invalid_manifest_entry", "entry": index,
                                  "message": "每项须填写 path 或 name"})
            continue
        relative = str(row.get("path") or row.get("name")).replace("\\", "/").lstrip("/")
        if relative in declared:
            discrepancies.append({"type": "duplicate_manifest_entry", "path": relative})
        declared[relative] = dict(row, path=relative)
    return declared, discrepancies


def _reconcile_materials(files: list[Path], root: Path, declared: dict[str, dict]) -> list[dict]:
    actual = set()
    for path in files:
        if path == root / "input" / "补充说明.md":
            relative = "补充说明.md"
        else:
            relative = path.relative_to(root / "input" / "原件").as_posix()
        actual.add(relative)
    differences = []
    for relative in sorted(set(declared) - actual):
        differences.append({"type": "declared_but_missing", "path": relative})
    for relative in sorted(actual - set(declared)):
        differences.append({"type": "supplied_but_not_declared", "path": relative})
    return differences


def _declared_metadata(relative: str, declared: dict[str, dict], note: bool) -> dict:
    row = declared.get(relative, {})
    return {"declared_type": row.get("declared_type") or row.get("type"),
            "received_date": row.get("received_date"),
            "supplied_by": row.get("supplied_by") or ("用户补充说明" if note else None),
            "source_note": row.get("source_note")}


def _processing_items(pending: list, prefix: str) -> list[dict]:
    items = []
    for index, value in enumerate(pending, 1):
        if isinstance(value, dict):
            item = dict(value)
        else:
            item = {"source_part": str(value)}
        item.update({"item_id": f"E{index:04d}", "kind": item.get("kind", "ocr"),
                     "status": "pending"})
        items.append(item)
    return items


def _docx_node_text(node) -> str:
    tag = node.tag.rsplit("}", 1)[-1]
    if tag in {"t", "delText"}:
        return node.text or ""
    if tag == "tab":
        return "\t"
    if tag in {"br", "cr"}:
        return "\n"
    body = "".join(_docx_node_text(child) for child in list(node))
    if tag == "del" and body:
        return f"【修订删除：{body}】"
    if tag == "ins" and body:
        return f"【修订插入：{body}】"
    return body


def _docx_text(path: Path) -> tuple[str, list[dict]]:
    lines, pending = [], []
    with zipfile.ZipFile(path) as z:
        names = set(z.namelist())
        targets = ["word/document.xml"] + sorted(n for n in names if re.fullmatch(r"word/(header|footer)\d+\.xml", n))
        ns = {"w": "http://schemas.openxmlformats.org/wordprocessingml/2006/main"}
        for target in targets:
            root = ET.fromstring(z.read(target))
            lines.append(f"<!-- {target} -->")
            table_paragraphs = {id(p) for table in root.findall(".//w:tbl", ns)
                                for p in table.findall(".//w:p", ns)}
            for index, p in enumerate(root.findall(".//w:p", ns), 1):
                if id(p) in table_paragraphs:
                    continue
                text = _docx_node_text(p)
                if text.strip():
                    lines.append(f"<!-- {target} 段落 {index} -->")
                    lines.append(text)
            for table_index, table in enumerate(root.findall(".//w:tbl", ns), 1):
                for row_index, row in enumerate(table.findall("./w:tr", ns), 1):
                    for col_index, cell in enumerate(row.findall("./w:tc", ns), 1):
                        text = "".join(_docx_node_text(p) for p in cell.findall(".//w:p", ns)).strip()
                        if text:
                            lines.append(f"<!-- 表 {table_index} 行 {row_index} 列 {col_index} -->")
                            lines.append(text)
        if "word/comments.xml" in names:
            comments = ET.fromstring(z.read("word/comments.xml"))
            for comment in comments.findall(".//w:comment", ns):
                cid = comment.get(f"{{{ns['w']}}}id", "未编号")
                author = comment.get(f"{{{ns['w']}}}author", "作者未载明")
                text = _docx_node_text(comment).strip()
                if text:
                    lines.extend([f"<!-- 批注 {cid}；作者 {author} -->", text])
        for name in sorted(n for n in names if n.startswith("word/media/") and not n.endswith("/")):
            pending.append({"kind": "embedded_image", "source_part": name})
    return "\n".join(lines), pending


def _pptx_text(path: Path) -> tuple[str, list[dict]]:
    lines, pending = [], []
    with zipfile.ZipFile(path) as z:
        names = set(z.namelist())
        slides = sorted((n for n in names if re.fullmatch(r"ppt/slides/slide\d+\.xml", n)),
                        key=lambda n: int(re.search(r"(\d+)", Path(n).stem).group(1)))
        for i, name in enumerate(slides, 1):
            root = ET.fromstring(z.read(name))
            lines.append(f"<!-- 幻灯片 {i} -->")
            for node in root.iter():
                if node.tag.endswith("}t") and node.text:
                    lines.append(node.text)
        for name in sorted(n for n in names if n.startswith("ppt/media/") and not n.endswith("/")):
            pending.append({"kind": "embedded_image", "source_part": name})
    return "\n".join(lines), pending


def _xlsx_text(path: Path) -> tuple[str, list[dict], list[str]]:
    try:
        import openpyxl
    except ImportError as exc:
        raise ValueError("读取 XLSX 需要 openpyxl") from exc
    formula_book = openpyxl.load_workbook(path, read_only=True, data_only=False)
    value_book = openpyxl.load_workbook(path, read_only=True, data_only=True)
    try:
        lines = []
        for ws in formula_book.worksheets:
            value_ws = value_book[ws.title]
            lines.append(f"<!-- 工作表: {ws.title}; 状态: {ws.sheet_state} -->")
            for row in ws.iter_rows():
                values = []
                for cell in row:
                    if cell.value is None:
                        continue
                    displayed = value_ws[cell.coordinate].value
                    if isinstance(cell.value, str) and cell.value.startswith("="):
                        values.append(f"{cell.coordinate}=公式:{cell.value}；显示值:{displayed if displayed is not None else '缓存值未提供'}")
                    else:
                        values.append(f"{cell.coordinate}={cell.value}")
                if values:
                    lines.append(" | ".join(values))
        pending = []
        with zipfile.ZipFile(path) as z:
            for name in sorted(n for n in z.namelist() if n.startswith("xl/media/") and not n.endswith("/")):
                pending.append({"kind": "embedded_image", "source_part": name})
        hidden = [ws.title for ws in formula_book.worksheets if ws.sheet_state != "visible"]
        return "\n".join(lines), pending, hidden
    finally:
        value_book.close()
        formula_book.close()


def _native_pdf_text_usable(text: str) -> bool:
    compact = re.sub(r"\s+", "", text or "")
    if len(compact) < 10 or compact.count("�") > max(1, len(compact) // 20):
        return False
    meaningful = sum(ch.isalnum() or "\u4e00" <= ch <= "\u9fff" or ch in "，。；：、（）《》【】年月日-+/%¥$" for ch in compact)
    if meaningful / len(compact) < 0.65:
        return False
    # OCR garbage often consists mostly of Latin-looking fragments rather than a
    # genuinely English document.  Keep normal bilingual material, but do not let
    # long random identifier strings make a page look readable.
    latin = sum(ch.isascii() and ch.isalpha() for ch in compact)
    cjk = sum("\u4e00" <= ch <= "\u9fff" for ch in compact)
    if len(compact) >= 40 and latin / len(compact) > 0.30 and cjk / len(compact) < 0.35:
        return False
    # A long repetition of one or two glyphs is usually a broken text layer.
    return len(set(compact)) >= min(6, max(2, len(compact) // 3))


def _pdf_page_requires_visual_review(text: str, page) -> tuple[bool, str]:
    """Return whether text availability is insufficient for reliable extraction."""
    try:
        image_count = len(page.images)
    except Exception:
        image_count = 0
    if image_count >= 8:
        return True, f"页面含 {image_count} 个图像对象，可能为聊天、单据或多图截图，须按页内材料核读"
    high_risk = re.search(r"补充协议|收据|电子回单|电子发票|微信|聊天|语音|限制高消费|签字|盖章|手写|企业信用信息公示报告|统一社会信用代码|法定代表人|注册资本|投资人变更|变更信息|政府部门公示信息|行政许可信息|企业资产状况信息|社保信息", text or "")
    if high_risk:
        return True, "含合同签署、票据、聊天、手写或企业登记等高风险内容，须核读关键字段"
    return False, ""


def _pdf_text(path: Path) -> tuple[str, list[dict], list[dict]]:
    try:
        from pypdf import PdfReader
    except ImportError as exc:
        raise ValueError("读取 PDF 需要 pypdf") from exc
    reader = PdfReader(path)
    if reader.is_encrypted:
        try:
            if reader.decrypt("") == 0:
                raise ValueError("加密 PDF")
        except Exception as exc:
            raise ValueError("加密 PDF") from exc
    chunks, routes, pending = [], [], []
    for i, page in enumerate(reader.pages, 1):
        try:
            text = (page.extract_text() or "").strip()
        except Exception:
            text = ""
        chunks.append(f"<!-- ===== PDF页序 P{i} ===== -->")
        if _native_pdf_text_usable(text):
            chunks.append(text)
            visual_review, review_reason = _pdf_page_requires_visual_review(text, page)
            if visual_review:
                routes.append({"page": i, "route": "visual_review", "status": "pending",
                               "text_length": len(re.sub(r"\s+", "", text)), "reason": review_reason})
                pending.append({"kind": "pdf_visual_review", "page": i,
                                "source_part": f"PDF页序 P{i}", "reason": review_reason})
            else:
                routes.append({"page": i, "route": "native_text", "status": "ready",
                               "text_length": len(re.sub(r"\s+", "", text))})
        else:
            chunks.append("[待核：本页需要OCR]")
            routes.append({"page": i, "route": "ocr", "status": "pending",
                           "reason": "无文字层或文字层质量不足"})
            pending.append({"kind": "pdf_page", "page": i, "source_part": f"PDF页序 P{i}"})
    return "\n".join(chunks), routes, pending


def detect_type(path: Path) -> tuple[str, str, str | None]:
    suffix = path.suffix.lower()
    if suffix in TEXT_SUFFIXES:
        return suffix[1:], "native_text", None
    if suffix in OFFICE_SUFFIXES:
        return suffix[1:], "office_extract", None
    if suffix == ".pdf":
        return "pdf", "mixed_per_page", None
    if suffix in IMAGE_SUFFIXES:
        return "image", "ocr", None
    if suffix == ".zip":
        return "zip", "unsupported", "unsupported_container"
    if suffix in AUDIO_VIDEO:
        return "audio_video", "unsupported", "unsupported_media"
    if suffix in {".eml", ".msg"}:
        return suffix[1:], "unsupported", "unsupported_email"
    if suffix in UNSUPPORTED:
        return suffix[1:], "unsupported", "unsupported_container"
    return "unknown", "needs_route", "unknown_format"


def _artifact(case_root: Path, digest: str) -> Path:
    root = ensure_within(case_root, case_root / "artifacts" / digest)
    root.mkdir(parents=True, exist_ok=True)
    return root


def _write_artifact_text(case_root: Path, digest: str, name: str, text: str) -> tuple[str, str]:
    root = _artifact(case_root, digest)
    path = root / name
    data = text.encode("utf-8")
    atomic_bytes(path, data)
    return relative_to_case(case_root, path), sha256_bytes(data)


def _extract_material(case_root: Path, path: Path, digest: str, detected: str, route: str
                      ) -> tuple[dict, dict[Path, bytes]]:
    result = {"status": "ready", "pending": [], "hidden_sheets": [], "page_routes": [], "processing_items": []}
    writes: dict[Path, bytes] = {}
    try:
        if detected in {"txt", "md", "csv"}:
            text = _read_text_file(path)
        elif detected == "docx":
            text, result["pending"] = _docx_text(path)
        elif detected == "pptx":
            text, result["pending"] = _pptx_text(path)
        elif detected == "xlsx":
            text, result["pending"], result["hidden_sheets"] = _xlsx_text(path)
        elif detected == "pdf":
            text, result["page_routes"], result["pending"] = _pdf_text(path)
        elif detected == "image":
            result["pending"] = [{"kind": "image", "source_part": path.name}]
            result["processing_items"] = _processing_items(result["pending"], "image")
            result["status"] = "pending"
            return result, writes
        else:
            result["status"] = "unsupported"
            return result, writes
        result["processing_items"] = _processing_items(result["pending"], detected)
        if detected in {"docx", "xlsx", "pptx"} and result["processing_items"]:
            media_root = ensure_within(case_root, case_root / "artifacts" / digest) / "embedded"
            with zipfile.ZipFile(path) as z:
                for item in result["processing_items"]:
                    source_part = item.get("source_part", "")
                    if source_part not in z.namelist():
                        continue
                    target = media_root / f"{item['item_id']}-{Path(source_part).name}"
                    data = z.read(source_part)
                    item["path"] = relative_to_case(case_root, target)
                    item["sha256"] = sha256_bytes(data)
                    writes[target] = data
        artifact_root = ensure_within(case_root, case_root / "artifacts" / digest)
        effective_path = artifact_root / "effective_text.md"
        effective_data = text.encode("utf-8")
        effective = relative_to_case(case_root, effective_path)
        text_digest = sha256_bytes(effective_data)
        writes[effective_path] = effective_data
        raw_path = artifact_root / ("raw_ocr.md" if detected == "image" else "raw_text.md")
        raw_data = text.encode("utf-8")
        raw = relative_to_case(case_root, raw_path)
        writes[raw_path] = raw_data
        result.update({"effective_text": effective, "effective_text_digest": text_digest,
                       "raw_text": raw, "text_digest": text_digest})
        if result["pending"]:
            result["status"] = "partial" if text.strip() else "pending"
        return result, writes
    except Exception as exc:
        # Parser exceptions differ across third-party libraries.  Isolate every
        # failure at material level so one damaged file cannot abort the batch.
        message = str(exc) or exc.__class__.__name__
        code = "encrypted" if "加密" in message or "encrypted" in message.lower() else "corrupted"
        result.update({"status": "failed", "error_code": code, "error": message})
        return result, {}


def _extract_to_artifact(case_root: Path, path: Path, digest: str, detected: str, route: str) -> dict:
    result, writes = _extract_material(case_root, path, digest, detected, route)
    for target, data in writes.items():
        atomic_bytes(target, data)
    return result


def _split_blocks(text: str, material_id: str, start_number: int) -> list[dict]:
    if not text:
        return []
    pages = []
    current, current_page = [], None
    for line in text.splitlines():
        match = PAGE_RE.match(line.strip())
        if match:
            if current:
                pages.append((current_page, current))
            current_page, current = int(match.group(1)), []
        else:
            current.append(line)
    if current:
        pages.append((current_page, current))
    blocks = []
    number = start_number
    for page, lines in pages or [(None, text.splitlines())]:
        for offset in range(0, len(lines), 30):
            chunk = lines[offset:offset + 30]
            body = "\n".join(chunk).strip()
            if not body:
                continue
            locator = f"PDF页序 P{page}" if page else f"行 {offset + 1}-{offset + len(chunk)}"
            blocks.append({"contract_version": CONTRACT_VERSION, "block_id": f"B{number:06d}", "material_id": material_id,
                           "locator": locator, "text": body, "status": "pending"})
            number += 1
    return blocks


def _rebuild_blocks(case_root: Path, revision: Path) -> None:
    materials = read_json(revision / "materials.json", [])
    route_map = {r.get("material_id"): {p.get("page"): p for p in r.get("page_routes", [])}
                 for r in read_json(revision / "routes.json", [])}
    blocks, coverage = [], []
    number = 1
    for material in materials:
        text = ""
        if material.get("effective_text"):
            path = case_root / material["effective_text"]
            if path.exists():
                text = path.read_text(encoding="utf-8")
        current = _split_blocks(text, material["material_id"], number)
        if not current:
            current = [{"contract_version": CONTRACT_VERSION, "block_id": f"B{number:06d}", "material_id": material["material_id"],
                        "locator": "文件级", "text": "", "status": "unreadable"}]
        number += len(current)
        blocks.extend(current)
        for block in current:
            initial = "unreadable" if block["status"] == "unreadable" else "pending"
            reason_code = "illegible" if initial == "unreadable" else "semantic_review_pending"
            reason = "无可用有效文本" if initial == "unreadable" else "待逐块阅读、拆分页内材料并处置"
            page_match = re.search(r"PDF页序\s+P(\d+)", block.get("locator", ""))
            page_route = route_map.get(material["material_id"], {}).get(
                int(page_match.group(1)) if page_match else None)
            source_pending = bool(page_route and page_route.get("status") == "pending") or (
                not route_map.get(material["material_id"]) and material.get("processing_status") in {"pending", "partial"})
            if initial != "unreadable" and source_pending:
                initial = "pending_verification"
                reason_code = "ocr_unverified"
                reason = (page_route or {}).get("reason") or "来源文本、嵌图或原件尚未完成核读"
            coverage.append({"contract_version": CONTRACT_VERSION, "block_id": block["block_id"], "material_id": material["material_id"],
                             "locator": block.get("locator"), "status": initial, "fact_ids": [],
                             "reason_code": reason_code, "reason": reason,
                             "expected_item_count": None, "resolved_item_count": 0})
    write_jsonl(revision / "blocks.jsonl", blocks)
    write_json(revision / "coverage.json", {"entries": coverage, "counts": {
        "total": len(coverage), "resolved": sum(e["status"] not in {"pending", "pending_verification"} for e in coverage)}})


def _cleanup_empty_artifact_dirs(case_root: Path, paths) -> None:
    artifacts_root = (Path(case_root) / "artifacts").resolve()
    for target in paths:
        parent = Path(target).resolve().parent
        while parent != artifacts_root and artifacts_root in parent.parents:
            try:
                parent.rmdir()
            except OSError:
                break
            parent = parent.parent


def _prepare_batch_unlocked(case_root: Path, batch: str, *, operation: str = "prepare_batch",
                            after_prepare=None) -> str:
    case_root = Path(case_root)
    info = case_info(case_root)
    root = batch_dir(case_root, batch)
    record = read_json(root / "work" / "batch.json", {})
    if record.get("sealed") and not record.get("current_revision_id"):
        raise ValueError("批次封存状态异常")
    revision_id = next_revision(root / "work", "r")
    revision = root / "work" / "revisions" / revision_id
    materials, routes, submissions, exceptions = [], [], [], []
    artifact_writes: dict[Path, bytes] = {}
    files = sorted(p for p in (root / "input" / "原件").rglob("*") if p.is_file() and not p.is_symlink())
    note = root / "input" / "补充说明.md"
    if note.exists():
        files.append(note)
    declared, intake_discrepancies = _load_material_list(root)
    if (root / "input" / "材料清单.yaml").exists():
        intake_discrepancies.extend(_reconcile_materials(files, root, declared))
    relative_inputs = {p: ("补充说明.md" if p == note else p.relative_to(root / "input" / "原件").as_posix())
                       for p in files}
    sealed_reset = False
    if record.get("sealed"):
        previous = read_json(revision_dir(case_root, batch, record["current_revision_id"]) / "submissions.json", [])
        old_pairs = sorted((x.get("path") or x["name"], x["sha256"]) for x in previous)
        new_pairs = sorted((relative_to_case(case_root, p), sha256_file(p)) for p in files)
        if old_pairs != new_pairs:
            raise ValueError("已封存批次输入发生变化；新材料必须创建新批次")
        record["sealed"] = False
        record["merge_status"] = "stale" if record.get("merge_status") == "merged" else record.get("merge_status", "not_merged")
        sealed_reset = True
    for i, path in enumerate(files, 1):
        material_id = f"M{i:03d}"
        detected, route, error_code = detect_type(path)
        digest = sha256_file(path)
        material = {
            "contract_version": CONTRACT_VERSION,
            "material_id": material_id, "material_key": f"{info['case_id']}:{record['batch_id']}:{material_id}",
            "submission_id": f"S{i:06d}", "submission_batch": record["batch_id"], "name": path.name,
            "relative_path": relative_inputs[path], "path": relative_to_case(case_root, path),
            "declared_type": None, "detected_type": detected,
            "processing_route": route, "original_status": "unchanged", "original_sha256": digest,
            "ocr_status": "not_required" if route in {"native_text", "office_extract"} else "pending",
            "source_status": "pending", "verification_status": "pending",
            "semantic_status": "pending", "review_status": "pending",
            "received_date": None, "supplied_by": "用户补充说明" if path == note else None,
            "source_note": None,
        }
        material.update(_declared_metadata(relative_inputs[path], declared, path == note))
        extracted, writes = _extract_material(case_root, path, digest, detected, route)
        for target, data in writes.items():
            artifact_writes.setdefault(target, data)
        material.update({k: v for k, v in extracted.items() if k in {
            "effective_text", "effective_text_digest", "raw_text", "text_digest", "processing_items"}})
        for item in material.get("processing_items", []):
            item["parent_material_id"] = material_id
            item["item_key"] = f"{info['case_id']}:{record['batch_id']}:{material_id}:{item['item_id']}"
        status = extracted["status"]
        material["processing_status"] = status
        material["source_status"] = {"ready": "available", "partial": "partial", "failed": "failed",
                                     "unsupported": "unsupported"}.get(status, "pending")
        material["verification_status"] = "pending" if extracted.get("pending") else "not_required"
        if extracted.get("pending"):
            material["ocr_status"] = "partial" if status == "partial" else "pending"
        elif status == "ready":
            material["ocr_status"] = "not_required"
        if status in {"failed", "unsupported"} or error_code:
            code = extracted.get("error_code") or error_code or "unreadable"
            exception = {"material_id": material_id, "file": path.name, "code": code,
                         "message": extracted.get("error") or code, "status": "open",
                         "history": [{"event": "registered", "at": now_iso()}]}
            exceptions.append(exception)
            material["exception"] = exception
        materials.append(material)
        submissions.append({"submission_id": material["submission_id"], "material_id": material_id,
                            "name": path.name, "path": relative_to_case(case_root, path),
                            "relative_path": relative_inputs[path], "sha256": digest,
                            "supplied_by": material.get("supplied_by"),
                            "received_date": material.get("received_date"),
                            "source_note": material.get("source_note")})
        routes.append({"material_id": material_id, "route": route, "status": status,
                       "page_routes": extracted.get("page_routes", []), "pending": extracted.get("pending", []),
                       "processing_items": material.get("processing_items", []),
                       "hidden_sheets": extracted.get("hidden_sheets", [])})
    revision_paths = [revision / name for name in (
        "materials.json", "routes.json", "submissions.json", "request.normalized.json",
        "excerpts.jsonl", "facts.jsonl", "relations.jsonl", "persons.json",
        "blocks.jsonl", "coverage.json", "manifest.json", "run_summary.json",
        "validation.json")]
    transaction_paths = [*artifact_writes.keys(), *revision_paths,
                         root / "work" / "batch.json", case_root / "案件索引.json"]
    try:
        with file_transaction(case_root, root / "work", operation, transaction_paths):
            revision.mkdir(parents=True, exist_ok=True)
            if sealed_reset:
                write_json(root / "work" / "batch.json", record)
            for target, data in artifact_writes.items():
                atomic_bytes(target, data)
            write_json(revision / "materials.json", materials)
            write_json(revision / "routes.json", routes)
            write_json(revision / "submissions.json", submissions)
            write_json(revision / "request.normalized.json", {
                "contract_version": CONTRACT_VERSION, "run_id": "R" + uuid.uuid4().hex[:12],
                "case_id": info["case_id"], "batch_id": record["batch_id"], "batch_folder": batch,
                "task_goal": "fact_chronology", "batch_root": relative_to_case(case_root, root),
                "processing_profile": "complex" if len(materials) > 3 else "standard",
                "interaction_mode": "batch", "output_language": "zh-CN", "exceptions": exceptions,
                "material_manifest": "input/材料清单.yaml" if (root / "input" / "材料清单.yaml").exists() else None,
                "intake_discrepancies": intake_discrepancies,
            })
            for name in ("excerpts.jsonl", "facts.jsonl", "relations.jsonl"):
                write_jsonl(revision / name, [])
            write_json(revision / "persons.json", [])
            _rebuild_blocks(case_root, revision)
            if record.get("current_revision_id"):
                # Same sealed inputs: carry forward all structured work as an editable baseline.
                # Subsequent OCR/person/fact edits invalidate only their dependency subgraph.
                previous_revision = revision_dir(case_root, batch, record["current_revision_id"])
                for name in ("excerpts.jsonl", "facts.jsonl", "relations.jsonl", "persons.json", "coverage.json"):
                    shutil.copyfile(previous_revision / name, revision / name)
            write_json(revision / "manifest.json", {
                "contract_version": CONTRACT_VERSION,
                "revision_id": revision_id, "case_id": info["case_id"], "batch_id": record["batch_id"],
                "scope": "batch", "parent_revision_id": record.get("current_revision_id"), "created_at": now_iso(),
                "skill_version": SKILL_VERSION, "schema_version": CONTRACT_VERSION, "status": "prepared", "revision_status": "prepared",
                "source_digests": {"request": canonical_digest(submissions)}, "exceptions": exceptions,
                "intake_discrepancies": intake_discrepancies,
                "blocking_items": exceptions, "content_review_status": "pending", "content_reviewer": None,
                "lawyer_confirmation_items": [], "finalized": False,
            })
            write_json(revision / "run_summary.json", {
                "scope": "batch", "revision_id": revision_id, "status": "prepared",
                "completed_stages": ["intake", "text_preparation"],
                "pending_stages": ["fact_extraction", "semantic_review", "projection", "seal"],
                "created_at": now_iso(), "resumable": True,
            })
            if after_prepare is not None:
                after_prepare(revision)
            _update_batch_record_batch_locked(case_root, batch, processing_status="processing")
    except Exception:
        shutil.rmtree(revision, ignore_errors=True)
        _cleanup_empty_artifact_dirs(case_root, artifact_writes.keys())
        raise
    return revision_id


def prepare_batch(case_root: Path, batch: str) -> str:
    """Serialize revisions within one batch; independent batches use distinct locks."""
    case_root = Path(case_root)
    root = batch_dir(case_root, batch)
    with file_lock(root / "work" / "batch.lock"):
        return _prepare_batch_unlocked(case_root, batch)


def revision_dir(case_root: Path, batch: str, revision_id: str) -> Path:
    if not re.fullmatch(r"r\d{6}", revision_id):
        raise ValueError("非法批次修订号")
    path = batch_dir(case_root, batch) / "work" / "revisions" / revision_id
    if not path.is_dir():
        raise FileNotFoundError(path)
    return path


def _import_effective_text_unlocked(case_root: Path, batch: str, revision_id: str, material_id: str,
                          text_path: Path, verification_path: Path | None = None,
                          raw_ocr_path: Path | None = None, correction_ledger_path: Path | None = None) -> None:
    case_root = Path(case_root)
    revision = revision_dir(case_root, batch, revision_id)
    manifest = read_json(revision / "manifest.json", {})
    if manifest.get("finalized"):
        raise ValueError("已封存修订不得修改；请创建新处理修订")
    record = read_json(batch_dir(case_root, batch) / "work" / "batch.json", {})
    if manifest.get("parent_revision_id") != record.get("current_revision_id"):
        raise ValueError("批次父版本已变化，请重新准备修订")
    materials = read_json(revision / "materials.json", [])
    target = next((m for m in materials if m["material_id"] == material_id), None)
    if not target:
        raise ValueError(f"材料不存在: {material_id}")
    old_excerpts = read_jsonl(revision / "excerpts.jsonl", [])
    old_facts = read_jsonl(revision / "facts.jsonl", [])
    old_persons = read_json(revision / "persons.json", [])
    old_relations = read_jsonl(revision / "relations.jsonl", [])
    old_coverage = read_json(revision / "coverage.json", {"entries": []})
    affected_q = {q["excerpt_id"] for q in old_excerpts if q.get("material_id") == material_id}
    affected_f = {f["fact_id"] for f in old_facts if f.get("material_id") == material_id or affected_q.intersection(f.get("source_excerpt_ids", []))}
    affected_p = {p["person_id"] for p in old_persons if any(affected_q.intersection(item.get("source_excerpt_ids", []))
                   for item in p.get("name_variants", []) + p.get("roles", []))}
    text = Path(text_path).read_text(encoding="utf-8")
    verification_data = read_json(verification_path, {}) if verification_path else {}
    verified_pages = set()
    for value in verification_data.get("verified_pages", []):
        if isinstance(value, dict):
            if value.get("status") == "checked":
                verified_pages.add(value.get("page"))
        else:
            verified_pages.add(value)
    for value in verification_data.get("high_resolution_pages", []):
        if isinstance(value, dict) and value.get("status") == "checked":
            verified_pages.add(value.get("page"))
    pending_items = [i for i in target.get("processing_items", []) if i.get("status") != "completed"]
    missing = []
    for item in pending_items:
        if item.get("kind") in {"pdf_page", "pdf_visual_review"}:
            marker = f"PDF页序 P{item['page']}"
            if not re.search(rf"<!--\s*=+\s*{re.escape(marker)}\s*=+\s*-->", text, re.I):
                missing.append(marker)
        elif item.get("kind") == "embedded_image":
            marker = f"OCR_ITEM {item['item_id']}"
            if marker not in text:
                missing.append(marker)
    if missing:
        raise ValueError("有效文本未完整覆盖待处理项: " + "、".join(missing))
    if "[待核：本页需要OCR]" in text:
        raise ValueError("有效文本仍含待OCR占位符，不得标记完成")
    visual_pages = {i.get("page") for i in pending_items if i.get("kind") == "pdf_visual_review"}
    if visual_pages and not verification_path:
        raise ValueError("需要原件核读的页面必须提供逐页核读记录，不得仅凭文本导入标记完成")
    digest = sha256_bytes(text.encode("utf-8"))
    work_root = revision.parents[1]
    report_paths = list(revision.glob("*案情大事记.md"))
    transaction_paths = [
        ensure_within(case_root, case_root / "artifacts" / digest) / "effective_text.md",
        revision / "materials.json", revision / "routes.json", revision / "blocks.jsonl",
        revision / "coverage.json", revision / "excerpts.jsonl", revision / "facts.jsonl",
        revision / "relations.jsonl", revision / "persons.json", revision / "impact.json",
        revision / "request.normalized.json", revision / "manifest.json",
        revision / "content_review.json", revision / "chronology.json", *report_paths,
    ]
    if verification_path:
        transaction_paths.append(revision / f"verification-{material_id}.json")
    if raw_ocr_path:
        transaction_paths.append(
            revision / f"raw-ocr-{material_id}{Path(raw_ocr_path).suffix or '.txt'}")
    if correction_ledger_path:
        transaction_paths.append(
            revision / f"correction-ledger-{material_id}{Path(correction_ledger_path).suffix or '.txt'}")
    with file_transaction(case_root, work_root, "import_effective_text", transaction_paths):
        effective, text_digest = _write_artifact_text(case_root, digest, "effective_text.md", text)
        for item in target.get("processing_items", []):
            if item.get("kind") == "pdf_visual_review" and item.get("status") != "completed":
                if item.get("page") in verified_pages:
                    item["status"] = "completed"
                    item["verification_status"] = "original_checked"
                else:
                    item["status"] = "pending"
                    item["verification_status"] = "unresolved"
            else:
                item["status"] = "completed"
                item["verification_status"] = "source_matched" if item.get("page") in verified_pages else "text_imported"
            if item["status"] == "completed":
                item["effective_text_digest"] = text_digest
        all_completed = all(i.get("status") == "completed" for i in target.get("processing_items", []))
        target.update({"effective_text": effective, "effective_text_digest": text_digest,
                       "processing_status": "ready" if all_completed else "partial",
                       "source_status": "available" if all_completed else "partial",
                       "ocr_status": "completed" if all_completed else "partial",
                       "verification_status": (("checked" if all_completed else "partial") if visual_pages else "not_required"),
                       "semantic_status": "pending",
                       "review_status": "stale" if (revision / "content_review.json").exists() else "pending"})
        if target.get("exception"):
            target["exception"]["status"] = "resolved"
            target["exception"].setdefault("history", []).append({"event": "resolved", "at": now_iso()})
        verification_ref = None
        if verification_path:
            dest = revision / f"verification-{material_id}.json"
            if Path(verification_path).resolve() != dest.resolve():
                shutil.copyfile(verification_path, dest)
            verification_ref = relative_to_case(case_root, dest)
            target["verification_sha256"] = sha256_file(dest)
        else:
            target.pop("verification_sha256", None)
        target["verification_ref"] = verification_ref
        for source, prefix, field, digest_field in (
            (raw_ocr_path, "raw-ocr", "raw_ocr", "raw_ocr_digest"),
            (correction_ledger_path, "correction-ledger", "correction_ledger", "correction_ledger_digest"),
        ):
            if source:
                suffix = Path(source).suffix or ".txt"
                dest = revision / f"{prefix}-{material_id}{suffix}"
                if Path(source).resolve() != dest.resolve():
                    shutil.copyfile(source, dest)
                target[field] = relative_to_case(case_root, dest)
                target[digest_field] = sha256_file(dest)
        write_json(revision / "materials.json", materials)
        routes = read_json(revision / "routes.json", [])
        completed_pages = {i.get("page") for i in target.get("processing_items", [])
                           if i.get("status") == "completed" and i.get("page") is not None}
        for route in routes:
            if route["material_id"] == material_id:
                for page in route.get("page_routes", []):
                    if page.get("page") in completed_pages:
                        page["status"] = "ready"
                        page["effective_text_digest"] = text_digest
                    elif page.get("status") != "ready":
                        page["status"] = "pending"
                route.update({"status": "ready" if all_completed else "partial",
                              "pending": [] if all_completed else [{"kind": "visual_or_ocr_review"}],
                              "processing_items": target.get("processing_items", [])})
        write_json(revision / "routes.json", routes)
        _rebuild_blocks(case_root, revision)
        new_blocks = [b for b in read_jsonl(revision / "blocks.jsonl", []) if b.get("material_id") == material_id]
        material_q_ids = set(affected_q)
        for q in old_excerpts:
            if q["excerpt_id"] not in material_q_ids:
                continue
            normalized = re.sub(r"\s+", "", q.get("literal_text", ""))
            matches = [b for b in new_blocks if normalized and normalized in re.sub(r"\s+", "", b.get("text", ""))]
            if len(matches) == 1:
                q["block_ids"] = [matches[0]["block_id"]]
                q["carrier_digest"] = text_digest
        affected_q = material_q_ids - {q["excerpt_id"] for q in old_excerpts
                                       if q["excerpt_id"] in material_q_ids and q.get("carrier_digest") == text_digest}
        affected_f = {f["fact_id"] for f in old_facts
                      if affected_q.intersection(f.get("source_excerpt_ids", []))}
        affected_p = {p["person_id"] for p in old_persons if any(
            affected_q.intersection(item.get("source_excerpt_ids", []))
            for item in p.get("name_variants", []) + p.get("roles", []))}
        remaining_q = [q for q in old_excerpts if q["excerpt_id"] not in affected_q]
        remaining_f = [f for f in old_facts if f["fact_id"] not in affected_f]
        q_blocks = {q["excerpt_id"]: q.get("block_ids", []) for q in remaining_q}
        for fact in remaining_f:
            if material_id in fact.get("material_ids", []):
                fact["block_ids"] = sorted({bid for qid in fact.get("source_excerpt_ids", [])
                                            for bid in q_blocks.get(qid, [])})
        for q in remaining_q:
            q["fact_ids"] = [f["fact_id"] for f in remaining_f if q["excerpt_id"] in f.get("source_excerpt_ids", [])]
        for p in old_persons:
            for field in ("name_variants", "roles"):
                p[field] = [item for item in p.get(field, []) if not affected_q.intersection(item.get("source_excerpt_ids", []))]
            if p["person_id"] in affected_p:
                p["identity_status"] = "unresolved"
                p.setdefault("pending", []).append("该人物部分名称或角色来源随文本变更失效，须重新提取")
                p.setdefault("revision_log", []).append({"at": now_iso(), "event": "source_text_changed", "material_id": material_id})
        affected_entities = affected_f | affected_p | {material_id}
        remaining_r = [r for r in old_relations if r.get("from_id") not in affected_entities and r.get("to_id") not in affected_entities]
        write_jsonl(revision / "excerpts.jsonl", remaining_q)
        write_jsonl(revision / "facts.jsonl", remaining_f)
        write_jsonl(revision / "relations.jsonl", remaining_r)
        write_json(revision / "persons.json", old_persons)
        new_coverage = read_json(revision / "coverage.json", {"entries": []})
        preserved = [e for e in old_coverage.get("entries", []) if e.get("material_id") != material_id]
        for entry in new_coverage.get("entries", []):
            if entry.get("material_id") != material_id:
                continue
            related = [f for f in remaining_f if entry["block_id"] in f.get("block_ids", [])]
            if not related:
                continue
            related_ids = {f["fact_id"] for f in related}
            previous = max(old_coverage.get("entries", []),
                           key=lambda e: len(related_ids & set(e.get("fact_ids", []))), default={})
            entry.update({"status": previous.get("status", "extracted"),
                          "reason_code": previous.get("reason_code", "semantic_reviewed"),
                          "reason": previous.get("reason", "原文重新定位，既有事实保留"),
                          "fact_ids": sorted(related_ids)})
            old_items = [dict(item) for e in old_coverage.get("entries", []) for item in e.get("items", [])
                         if related_ids.intersection(item.get("fact_ids", []))]
            for item in old_items:
                item["block_ids"] = [entry["block_id"]]
            if old_items:
                entry["items"] = old_items
                entry["expected_item_count"] = len(old_items)
                entry["resolved_item_count"] = sum(i.get("status") not in {"pending", "pending_verification", "unreadable"}
                                                   for i in old_items)
            else:
                entry["expected_item_count"] = previous.get("expected_item_count", len(related_ids))
                entry["resolved_item_count"] = previous.get("resolved_item_count", len(related_ids))
        preserved.extend(e for e in new_coverage.get("entries", []) if e.get("material_id") == material_id)
        write_json(revision / "coverage.json", {"contract_version": CONTRACT_VERSION, "entries": preserved, "counts": {
            "total": len(preserved), "resolved": sum(e.get("status") not in {"pending", "pending_verification", "unreadable"}
                                                   for e in preserved)}})
        write_json(revision / "impact.json", {"change_type": "ocr_text", "material_id": material_id,
            "affected": {"Q": sorted(affected_q), "P": sorted(affected_p), "F": sorted(affected_f)},
            "preserved_fact_ids": [f["fact_id"] for f in remaining_f],
            "rerun_stages": ["affected_excerpts", "affected_persons", "affected_facts", "relations", "coverage", "projection", "semantic_review"]})
        for name in ("content_review.json", "chronology.json"):
            path_to_remove = revision / name
            if path_to_remove.exists():
                path_to_remove.unlink()
        for candidate in revision.glob("*案情大事记.md"):
            candidate.unlink()
        request = read_json(revision / "request.normalized.json", {})
        for exception in request.get("exceptions", []):
            if exception.get("material_id") == material_id and exception.get("status") != "resolved":
                exception["status"] = "resolved"
                exception["resolved_at"] = now_iso()
                exception["resolution"] = "有效文本及核读记录已导入，需完成后续语义复核"
                exception.setdefault("history", []).append({"event": "resolved", "at": now_iso()})
        write_json(revision / "request.normalized.json", request)
        manifest["exceptions"] = request["exceptions"]
        manifest["blocking_items"] = request["exceptions"]
        write_json(revision / "manifest.json", manifest)


def import_effective_text(case_root: Path, batch: str, revision_id: str, material_id: str,
                          text_path: Path, verification_path: Path | None = None,
                          raw_ocr_path: Path | None = None, correction_ledger_path: Path | None = None) -> None:
    case_root = Path(case_root)
    root = batch_dir(case_root, batch)
    with file_lock(root / "work" / "batch.lock"):
        _import_effective_text_unlocked(case_root, batch, revision_id, material_id,
                                        text_path, verification_path, raw_ocr_path, correction_ledger_path)


def _migration_plan(case_root: Path, batch: str):
    root = batch_dir(case_root, batch)
    current = read_json(root / "output" / "current.json", {})
    if not current:
        raise ValueError("没有可迁移的已发布批次修订")
    source = revision_dir(case_root, batch, current["revision_id"])
    source_manifest = read_json(source / "manifest.json", {})
    if source_manifest.get("schema_version") == CONTRACT_VERSION:
        return {"status": "noop", "source_revision": source.name,
                "target_contract": CONTRACT_VERSION}, None
    issues = []
    facts = read_jsonl(source / "facts.jsonl", [])
    for fact in facts:
        if fact.get("proof_scope") == "statement_made" and not fact.get("attribution"):
            issues.append({"code": "attribution_review_required", "entity_id": fact.get("fact_id")})
    plan = {"status": "dry_run", "source_revision": source.name,
            "source_contract": source_manifest.get("schema_version", "fact-chronology-1.0"),
            "target_contract": CONTRACT_VERSION,
            "counts": {"Q": len(read_jsonl(source / "excerpts.jsonl", [])),
                       "P": len(read_json(source / "persons.json", [])),
                       "F": len(facts), "R": len(read_jsonl(source / "relations.jsonl", []))},
            "issues": issues, "apply": False,
            "rollback": "旧封存及 output/current.json 保持不变；删除新候选即可回滚"}
    return plan, {"source": source, "current": current, "issues": issues}


def migrate_batch_contract(case_root: Path, batch: str, apply: bool = False) -> dict:
    case_root = Path(case_root)
    root = batch_dir(case_root, batch)
    if not apply:
        plan, _ = _migration_plan(case_root, batch)
        return plan
    with file_lock(root / "work" / "batch.lock"):
        plan, context = _migration_plan(case_root, batch)
        if context is None:
            return plan
        source = context["source"]
        current = context["current"]
        issues = context["issues"]
        migration_result: dict = {}

        def migrate_target(target: Path) -> None:
            for name in ("excerpts.jsonl", "facts.jsonl", "relations.jsonl"):
                rows = read_jsonl(target / name, [])
                for row in rows:
                    row["contract_version"] = CONTRACT_VERSION
                write_jsonl(target / name, rows)
            persons = read_json(target / "persons.json", [])
            for person in persons:
                person["contract_version"] = CONTRACT_VERSION
            write_json(target / "persons.json", persons)
            manifest = read_json(target / "manifest.json", {})
            manifest["migration"] = {"source_revision": source.name,
                                     "source_digest": current.get("revision_digest"),
                                     "source_contract": plan["source_contract"], "issues": issues,
                                     "migrated_at": now_iso()}
            write_json(target / "manifest.json", manifest)
            from .fact_runtime import validate_revision
            migration_result["validation"] = validate_revision(target)

        new_id = _prepare_batch_unlocked(case_root, batch, operation="migrate_batch_contract",
                                         after_prepare=migrate_target)
        validation = migration_result["validation"]
        return dict(plan, status="migrated_candidate" if not validation["errors"] else "migration_review_required",
                    apply=True, revision=new_id, validation=validation)


def check_case_tree(case_root: Path) -> list[str]:
    case_root = Path(case_root)
    info = case_info(case_root)
    index = case_index(case_root)
    expected = {b["folder"] for b in index.get("batches", [])}
    actual = {p.name for p in case_root.iterdir() if p.is_dir() and p.name.startswith("输入案件事实-")}
    problems = []
    for name in sorted(expected - actual):
        problems.append(f"索引中的批次目录不存在: {name}")
    for name in sorted(actual - expected):
        problems.append(f"目录未登记到案件索引: {name}")
    for entry in index.get("batches", []):
        root = case_root / entry["folder"]
        record = read_json(root / "work" / "batch.json", {})
        if record and record.get("case_id") != info.get("case_id"):
            problems.append(f"批次属于其他案件，不得纳入: {entry['folder']}")
        current = read_json(root / "output" / "current.json", {})
        if not current:
            continue
        try:
            from .fact_runtime import verify_revision_integrity
            revision = revision_dir(case_root, entry["folder"], current["revision_id"])
            problems.extend(f"{entry['folder']}: {e}" for e in
                            verify_revision_integrity(case_root, revision, current))
            report = root / "output" / current.get("report", "")
            sealed_report = revision / current.get("report", "")
            if not report.is_file() or not sealed_report.is_file() or report.read_bytes() != sealed_report.read_bytes():
                problems.append(f"{entry['folder']}: 对外报告与封存报告不一致")
        except (FileNotFoundError, ValueError) as exc:
            problems.append(f"{entry['folder']}: 当前修订不可用 {exc}")
    return problems


def case_index_recovery_plan(case_root: Path) -> dict:
    """Dry-run index recovery; never silently discard or import another case."""
    case_root = Path(case_root)
    info = case_info(case_root)
    index = case_index(case_root)
    expected = {b["folder"] for b in index.get("batches", [])}
    actual = {p.name for p in case_root.iterdir() if p.is_dir() and p.name.startswith("输入案件事实-")}
    actions = []
    for folder in sorted(actual - expected):
        record = read_json(case_root / folder / "work" / "batch.json", {})
        if record.get("case_id") == info.get("case_id") and record.get("batch_id"):
            actions.append({"action": "register_batch", "folder": folder, "batch_id": record["batch_id"]})
        else:
            actions.append({"action": "manual_review", "folder": folder,
                            "reason": "缺少有效批次记录或批次属于其他案件"})
    for folder in sorted(expected - actual):
        actions.append({"action": "manual_review", "folder": folder, "reason": "索引存在但目录缺失，不自动删除"})
    return {"applied": False, "actions": actions}


def repair_case_index(case_root: Path, apply: bool = False) -> dict:
    case_root = Path(case_root)
    with file_lock(case_root / "案件汇总" / "merge.lock"):
        plan = case_index_recovery_plan(case_root)
        if apply:
            index = case_index(case_root)
            for action in plan["actions"]:
                if action["action"] != "register_batch":
                    continue
                record = read_json(case_root / action["folder"] / "work" / "batch.json", {})
                index.setdefault("batches", []).append({
                    "batch_id": record["batch_id"], "folder": action["folder"],
                    "created_at": record.get("created_at"),
                    "processing_status": record.get("processing_status", "open"),
                    "merge_status": record.get("merge_status", "not_merged"),
                    "current_revision_id": record.get("current_revision_id"),
                    "current_revision_digest": record.get("current_revision_digest"),
                    "included_in_case": record.get("merge_status") == "merged",
                })
            save_case_index(case_root, index)
        plan["applied"] = bool(apply)
        return plan


def batch_status(case_root: Path) -> dict:
    info = case_info(case_root)
    index = case_index(case_root)
    return {"case": info, "batches": index.get("batches", []), "tree_problems": check_case_tree(case_root)}
