#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.9"
# dependencies = [
#   "httpx>=0.27.0",
#   "pypdfium2>=4.30.0",
# ]
# ///

"""面向法律 PDF 的高层转换入口：产出 Markdown，并写入 archive。"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import unicodedata
import urllib.request
from datetime import datetime
from pathlib import Path
from typing import Any


sys.path.insert(0, str(Path(__file__).resolve().parent))

from lib import (  # noqa: E402
    SUPPORTED_LOCAL_SUFFIXES,
    archive_root_inside_skill,
    extract_markdown_and_images,
    extract_pages,
    get_archive_root,
    get_config_path,
    get_runtime_config,
    is_pdf_file,
    load_env_file,
    parse_document,
    read_env_file,
    sanitize_name,
)

IMAGE_DOWNLOAD_TIMEOUT = 60

# 日志级别（PADDLEOCR_LOG_LEVEL：low／medium／high）。由 main() 依运行配置设定，
# 供模块级 log() 使用（2026-09-27 修复：该配置此前只读不用）。
_LOG_LEVEL = "medium"
_LOG_LEVEL_ALLOWED = ("low", "medium", "high")


def set_log_level(level: str | None) -> None:
    global _LOG_LEVEL
    value = (level or "").strip().lower()
    _LOG_LEVEL = value if value in _LOG_LEVEL_ALLOWED else "medium"


def child_env() -> dict[str, str]:
    """子进程环境：把凭据文件合入进程环境，使其中的键对子脚本同样生效。

    `lib.get_runtime_config()` 只把配置读进**本进程**的 runtime 字典，并不会传给子进程；
    故此前在配置里设的键（如 `PADDLEOCR_LEXICON`）在 convert 自动链中静默不生效（2026-09-27 修复）。

    2026-10-01：读取源改为 `lib.load_env_file()` 的**候选链**
    （`PADDLEOCR_ENV_FILE` → 本技能 `config/.env` → **内嵌副本专用凭据（技能树外）** → 上游技能），
    以兼顾"发布物内不得有真实环境文件"与"内嵌副本要有自己的可用凭据"。
    """
    try:
        file_env = load_env_file()
    except OSError as error:
        # 收窄为 OSError（**不再吞一切异常**）：此前 `except Exception` 会把"编码错误／函数名写错"
        # 一并静默降级为空环境——2026-10-01 实测正因如此，`lib.load_env_file()` 的 NameError 被吞掉，
        # 子进程读不到任何配置键而无任何提示。
        log("配置读取失败（%s），本次子进程仅用进程环境变量：%s" % (type(error).__name__, error), "low")
        file_env = {}
    return {**file_env, **os.environ}   # 进程环境仍优先（行为不变）


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="将法律 PDF / 图片转换为 Markdown，并保留 archive 归档"
    )
    parser.add_argument("inputs", nargs="+", help="本地 PDF / 图片路径；也可传入 PDF 文件夹")
    parser.add_argument("--output", help="输出 Markdown 路径；批量处理时必须是目录或省略")
    parser.add_argument(
        "--pages",
        help='只处理指定页码，例如 "1-20" 或 "1-5,8,10-12"（仅 PDF；批量 PDF 会应用到每个文件）',
    )
    parser.add_argument("--archive-name", help="自定义 archive 目录名后缀；批量处理时作为汇总名前缀")
    parser.add_argument("--no-archive", action="store_true", help="不写入 archive，仅输出 Markdown")
    parser.add_argument(
        "--retries",
        type=int,
        default=0,
        help="单个批次失败后的重试次数，默认不重试；需要抗网络抖动时可设为 1",
    )
    parser.add_argument("--recursive", action="store_true", help="输入为文件夹时递归查找 PDF")
    parser.add_argument(
        "--stop-on-error",
        action="store_true",
        help="批量处理时遇到首个失败即停止；默认继续处理后续文件",
    )
    parser.add_argument(
        "--no-page-anchors",
        action="store_true",
        help="不向 Markdown 写入逐页锚点（默认写入，锚点为 HTML 注释，渲染与 md2docx 不可见）",
    )
    parser.add_argument(
        "--no-normalize",
        action="store_true",
        help="本次不执行 OCR 后自动纠错（覆盖 PADDLEOCR_NORMALIZE 配置）",
    )
    parser.add_argument(
        "--no-postcheck",
        action="store_true",
        help="本次不执行转换后自检（覆盖 PADDLEOCR_POSTCHECK 配置）",
    )
    parser.add_argument(
        "--postcheck",
        action="store_true",
        help="强制执行转换后自检（覆盖 PADDLEOCR_POSTCHECK 配置）",
    )
    parser.add_argument(
        "--no-crosscheck",
        action="store_true",
        help="本次不执行跨页一致性核查（覆盖 PADDLEOCR_CROSSCHECK 配置）",
    )
    parser.add_argument(
        "--consensus",
        action="store_true",
        help="本次执行 L3 一致性定案（覆盖 PADDLEOCR_CONSENSUS 配置；默认 off，需显式开启）",
    )
    parser.add_argument(
        "--no-consensus",
        action="store_true",
        help="本次不执行 L3 一致性定案（覆盖配置）",
    )
    return parser.parse_args()


def load_split_pdf_tools():
    from split_pdf import (  # noqa: PLC0415
        extract_pages_to_pdf,
        format_pages_compact,
        get_pdf_page_count,
        parse_pages_spec,
        split_pdf_by_batch_size,
    )

    return {
        "extract_pages_to_pdf": extract_pages_to_pdf,
        "format_pages_compact": format_pages_compact,
        "get_pdf_page_count": get_pdf_page_count,
        "parse_pages_spec": parse_pages_spec,
        "split_pdf_by_batch_size": split_pdf_by_batch_size,
    }


def normalize_filename_text(value: str) -> str:
    normalized = unicodedata.normalize("NFKC", str(value))
    normalized = normalized.replace("\u00a0", " ").replace("\u3000", " ")
    normalized = re.sub(r"\s+", " ", normalized)
    return normalized.strip()


def safe_print(message: str, *, file: Any | None = None) -> None:
    target = file or sys.stdout
    try:
        print(str(message), file=target, flush=True)
    except UnicodeEncodeError:
        encoding = getattr(target, "encoding", None) or "utf-8"
        safe = str(message).encode(encoding, errors="replace").decode(encoding, errors="replace")
        print(safe, file=target, flush=True)


def resolve_existing_path(raw_input: str) -> Path:
    raw_text = str(raw_input).strip().strip('"').strip("'")
    path = Path(raw_text).expanduser()
    try:
        resolved = path.resolve()
    except OSError:
        resolved = path.absolute()
    if resolved.exists():
        return resolved

    normalized_text = normalize_filename_text(raw_text)
    normalized_path = Path(normalized_text).expanduser()
    try:
        normalized_resolved = normalized_path.resolve()
    except OSError:
        normalized_resolved = normalized_path.absolute()
    if normalized_resolved.exists():
        return normalized_resolved

    parent = normalized_resolved.parent if normalized_resolved.parent != Path("") else Path.cwd()
    target_name = normalize_filename_text(normalized_resolved.name).casefold()
    if parent.exists() and target_name:
        for candidate in parent.iterdir():
            if normalize_filename_text(candidate.name).casefold() == target_name:
                return candidate.resolve()

    raise FileNotFoundError(f"输入路径不存在：{normalized_resolved}")


def safe_output_name(stem: str) -> str:
    name = normalize_filename_text(stem)
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name)
    name = name.rstrip(" .")
    return name or "document"


def log(message: str, level: str = "medium") -> None:
    """按 `PADDLEOCR_LOG_LEVEL` 过滤输出。

    low 只报关键行（开跑／完成）；medium（默认）另报阶段进度；high 连明细（每个文件、每批次）一并报。
    某条消息只在「其级别 ≤ 当前级别」时打印。
    """
    rank = {"low": 0, "medium": 1, "high": 2}
    if rank.get(level, 1) > rank.get(_LOG_LEVEL, 1):
        return
    now = datetime.now().strftime("%H:%M:%S")
    safe_print(f"[{now}] {message}")


def sha256_of_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def file_size_mb(path: Path) -> float:
    return path.stat().st_size / 1024 / 1024


def resolve_output_markdown_path(input_path: Path, output_arg: str | None, batch_mode: bool) -> Path:
    if not output_arg:
        return input_path.with_suffix(".md").resolve()

    output_path = Path(output_arg).expanduser()
    if batch_mode:
        if output_path.suffix.lower() == ".md":
            raise ValueError("批量处理时 --output 必须是目录，不能是单个 .md 文件")
        return (output_path / f"{input_path.stem}.md").resolve()

    if output_path.suffix.lower() == ".md":
        return output_path.resolve()

    if output_arg.endswith(("/", "\\")) or output_path.is_dir() or not output_path.suffix:
        return (output_path / f"{input_path.stem}.md").resolve()

    # 2026-09-27 修正：原实现把「其他扩展名的路径」当文件路径直接返回，于是
    # `--output out.txt` 会静默写出非 Markdown 文件（`test_ocr_helpers` 早已断言须拒）。
    raise ValueError(
        "输出必须是 .md 文件或目录：%s（当前为其他扩展名）" % output_arg
    )


def resolve_images_dir(markdown_path: Path) -> Path:
    """图片目录：**不复用既有目录**（2026-09-27 修正）。

    原实现直接返回 `<stem>_images`，而 `save_images` 会先 `shutil.rmtree` 该目录——
    若同名目录属用户自有（或上一次运行留下），会被静默递归删除。
    现改为：默认名已被占用时另取 `<stem>_images_2`、`_3`…，**绝不删除既有目录**。
    """
    base = markdown_path.with_name(f"{markdown_path.stem}_images")
    if not base.exists():
        return base
    for index in range(2, 100):
        candidate = markdown_path.with_name(f"{markdown_path.stem}_images_{index}")
        if not candidate.exists():
            return candidate
    return markdown_path.with_name(
        f"{markdown_path.stem}_images_{datetime.now().strftime('%H%M%S%f')}"
    )


def write_markdown(markdown_path: Path, content: str) -> None:
    markdown_path.parent.mkdir(parents=True, exist_ok=True)
    markdown_path.write_text(content, encoding="utf-8")


PAGE_ANCHOR_TEMPLATE = "<!-- ===== PDF页序 P{page} ===== -->"


def merge_pages(batch_outputs: list[dict[str, Any]], *, page_anchors: bool) -> str:
    """合并各批次文本。

    page_anchors=True 时按**页**写入锚点（本技能 2.1.0 起的默认行为），
    使主产出可逐页核对；False 时退化为旧行为（仅按批次用空行拼接）。
    """
    if not page_anchors:
        return "\n\n".join(batch["text"].strip() for batch in batch_outputs).strip()

    chunks: list[str] = []
    for batch in batch_outputs:
        for page in batch.get("pages", []):
            body = (page.get("markdown") or "").strip()
            chunks.append(PAGE_ANCHOR_TEMPLATE.format(page=page["page"]))
            if body:
                chunks.append(body)
    return "\n".join(chunks).strip()


def run_normalize_if_enabled(
    args: argparse.Namespace,
    output_md_path: Path,
    runtime: dict[str, Any],
    batch_mode: bool = False,
) -> dict[str, Any] | None:
    """OCR 后自动纠错（B 部分 L1）。纠正结果双份并存，原件不改。

    2026-10-01（P1-5a 移植）：新增 `batch_mode` —— **批量时账本按 `<stem>` 命名**，
    否则多份材料在同一输出目录里互相覆盖（实测：批量 3 份只剩最后一份的 `_corrections.*`）。
    """
    mode = "off" if getattr(args, "no_normalize", False) else str(runtime.get("normalize") or "rules")
    # P1-5a：账本前缀（批量＝`<stem>_`；单文件＝`_`，保留旧名以兼容既有文档与工具）
    ledger_prefix = output_md_path.stem + "_" if batch_mode else "_"
    if mode == "off":
        return {"mode": "off", "skipped": True}

    script = Path(__file__).resolve().parent / "normalize_ocr.py"
    if not script.exists():
        log("未找到 normalize_ocr.py，跳过自动纠错")
        return {"mode": mode, "skipped": True, "reason": "normalize_ocr.py 不存在"}

    command = [
        sys.executable,
        str(script),
        str(output_md_path),
        "--mode",
        mode,
        # P1-5a：**显式传账本路径**（原先不传 ⇒ 子脚本按默认名写在同目录 ⇒ 批量互相覆盖）
        "--json", str(output_md_path.parent / (ledger_prefix + "corrections.json")),
        "--report", str(output_md_path.parent / (ledger_prefix + "corrections.md")),
    ]
    log(f"执行 OCR 后自动纠错（模式 {mode}）")
    try:
        completed = subprocess.run(
            command,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            cwd=str(script.parent),
            env=child_env(),
        )
    except Exception as error:  # noqa: BLE001
        log(f"自动纠错执行失败：{error}")
        return {"mode": mode, "ok": False, "error": str(error)}

    summary: dict[str, Any] = {
        "mode": mode,
        "ok": completed.returncode == 0,
        "returncode": completed.returncode,
        "stdout_tail": (completed.stdout or "").strip()[-2000:],
        "stderr_tail": (completed.stderr or "").strip()[-1000:],
    }
    normalized_path = output_md_path.with_suffix("").with_name(output_md_path.stem + ".normalized.md")
    summary["normalized_markdown"] = str(normalized_path) if normalized_path.exists() else None
    summary["corrections_json"] = str(output_md_path.parent / (ledger_prefix + "corrections.json"))
    summary["corrections_report"] = str(output_md_path.parent / (ledger_prefix + "corrections.md"))
    if completed.returncode != 0:
        # 2026-09-27 修正（P1 B-6）：纠错层非零退出必须**升级为失败信号**。原实现只记 log、
        # 文件仍 ok=True —— "L1 整层失败"时进程返回 0，且 `_corrections.json`／
        # `*.normalized.md` 可能根本不存在，而文档称这些留痕件"恒产出、不可关闭"。
        # 依据：三个纠错脚本均以 0 表示成功、2 表示参数／输入错，故**非零即真失败**。
        raise RuntimeError(
            f"自动纠错（{mode} 档）失败：退出码 {completed.returncode}；"
            f"stderr 摘要：{(completed.stderr or '').strip()[-300:]}"
        )
    return summary


def run_postcheck_if_enabled(
    args: argparse.Namespace,
    input_path: Path,
    output_md_path: Path,
    runtime: dict[str, Any],
    batch_mode: bool = False,
) -> dict[str, Any] | None:
    """转换后自检（**回灌自上游 2.5.0**，2026-10-01）：内容幻觉/退化 + 脚注标记无注释 + 整块漏收录。

    该层查的是**模型结构性缺陷**：① 脚注整块丢弃却保留正文标记（实测 54 页／115 条／10,293 字未收录）；
    ② 重复退化幻觉（实测 P194 同句式循环 179 次、页长由 ~780 字膨胀到 6,566 字）。
    这类缺陷**转换流程不会报错**，不主动核验就静默进入下游。

    与另三层分工：L1 可改写、L1.5 只标记、L3 只在 L1 解集合内择一；
    **本层最严格——只标记、绝不改写**；退出码 0＝无告警／1＝有告警（须回原件核读）／2＝无法运行。
    定位：**质检门**，不是纠错器。
    """
    if getattr(args, "no_postcheck", False):
        return {"mode": "off", "skipped": True}
    mode = "on" if getattr(args, "postcheck", False) else str(runtime.get("postcheck") or "on")
    mode = mode.strip().lower()
    if mode in ("off", "false", "0", "no", "disabled"):
        return {"mode": "off", "skipped": True}

    script = Path(__file__).resolve().parent / "postcheck.py"
    if not script.exists():
        log("未找到 postcheck.py，跳过转换后自检")
        return {"mode": mode, "skipped": True, "reason": "postcheck.py 不存在"}

    ledger_prefix = output_md_path.stem + "_" if batch_mode else "_"
    postcheck_json = output_md_path.parent / (ledger_prefix + "postcheck.json")
    postcheck_md = output_md_path.parent / (ledger_prefix + "postcheck.md")
    command = [sys.executable, str(script), str(output_md_path),
               "--json", str(postcheck_json), "--md", str(postcheck_md)]
    if input_path.exists():
        command += ["--source", str(input_path)]
    log("执行转换后自检（内容幻觉/退化 · 脚注标记无注释 · 整块漏收录；只标记不改写）")
    try:
        completed = subprocess.run(
            command, capture_output=True, text=True, encoding="utf-8",
            errors="replace", cwd=str(script.parent), env=child_env(),
        )
    except Exception as error:  # noqa: BLE001
        log(f"转换后自检执行失败：{error}")
        return {"mode": mode, "ok": False, "error": str(error)}

    alarmed = completed.returncode == 1
    summary: dict[str, Any] = {
        "mode": mode,
        "ok": completed.returncode in (0, 1),
        "returncode": completed.returncode,
        "alarmed": alarmed,
        "stdout_tail": (completed.stdout or "").strip()[-3000:],
        "stderr_tail": (completed.stderr or "").strip()[-1000:],
        "postcheck_json": str(postcheck_json),
        "postcheck_report": str(postcheck_md),
        "batch_mode": batch_mode,
    }
    if alarmed:
        # 显式回显到主日志：确保「不被告知就不知道」不会发生
        log("转换后自检告警：发现内容幻觉/退化或整块漏收录，**须回原件核读**"
            "（详见 _postcheck.md；本层只标记，未改写任何文件）")
    elif completed.returncode not in (0, 1):
        # 与另三层同口径（2026-10-01 对齐）：非零且非「有告警」＝**该层没跑成**，
        # 留痕件可能根本不存在；只记 log 会让"自检缺失"被读成"自检通过"。
        raise RuntimeError(
            f"转换后自检未能完成：退出码 {completed.returncode}；"
            f"stderr 摘要：{(completed.stderr or '').strip()[-300:]}"
        )
    return summary


def run_crosscheck_if_enabled(
    args: argparse.Namespace,
    output_md_path: Path,
    runtime: dict[str, Any],
    page_anchors: bool,
    batch_mode: bool = False,
) -> dict[str, Any] | None:
    """跨页一致性核查（L1.5）。**只标记不改写**，产出 _crosscheck.json / _crosscheck.md。

    与 normalize_ocr.py 分工：后者在单文件单表内做算术闭合（可自动修正）；
    本层跨页／跨单据比对同族文字与取值分布，只把"必须回原件核读"的位置指出来。

    **页锚点是本层的硬前提**：`--no-page-anchors` 时页边界不存在，直接跳过（不是失败），
    否则 cross_check.py 会以退出码 2 报「未发现页锚点」。

    2026-10-01（P1-5a 移植）：新增 `batch_mode` —— 批量时账本按 `<stem>` 命名，避免逐份覆盖。
    """
    # P1-5a：账本前缀（批量＝`<stem>_`；单文件＝`_`）
    ledger_prefix = output_md_path.stem + "_" if batch_mode else "_"
    mode = "off" if getattr(args, "no_crosscheck", False) else str(runtime.get("crosscheck") or "on")
    mode = mode.strip().lower()
    if mode in ("off", "false", "0", "no", "disabled"):
        return {"mode": "off", "skipped": True}
    if not page_anchors:
        log("未写入页锚点（--no-page-anchors），跨页核查无页边界可用，已跳过")
        return {"mode": mode, "skipped": True, "reason": "未写入页锚点，跨页核查无法进行"}

    script = Path(__file__).resolve().parent / "cross_check.py"
    if not script.exists():
        log("未找到 cross_check.py，跳过跨页核查")
        return {"mode": mode, "skipped": True, "reason": "cross_check.py 不存在"}

    # 与 L3 同口径：优先消费本次 L1 产出的 *.normalized.md，使三层在**同一文本**上顺序推进
    # （此前 L1.5 读原始 result.md，会把 L1 已闭合的算术项重新标为待核，虚高「OCR 未决」计数；
    #  normalize_ocr 保留页锚点，故本层硬前提不变。2026-09-27 修复。）
    source = output_md_path
    normalized = output_md_path.with_name(output_md_path.stem + ".normalized.md")
    if normalized.exists():
        source = normalized

    command = [
        sys.executable,
        str(script),
        str(source),
        # P1-5a：显式传账本路径（原先不传 ⇒ 批量互相覆盖）
        "--json", str(output_md_path.parent / (ledger_prefix + "crosscheck.json")),
        "--report", str(output_md_path.parent / (ledger_prefix + "crosscheck.md")),
    ]
    log("执行跨页一致性核查（只标记，不改写）")
    try:
        completed = subprocess.run(
            command,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            cwd=str(script.parent),
            env=child_env(),
        )
    except Exception as error:  # noqa: BLE001
        log(f"跨页核查执行失败：{error}")
        return {"mode": mode, "ok": False, "error": str(error)}

    summary: dict[str, Any] = {
        "mode": mode,
        "ok": completed.returncode == 0,
        "returncode": completed.returncode,
        "source": str(source),
        "stdout_tail": (completed.stdout or "").strip()[-2000:],
        "stderr_tail": (completed.stderr or "").strip()[-1000:],
        "crosscheck_json": str(output_md_path.parent / (ledger_prefix + "crosscheck.json")),
        "crosscheck_report": str(output_md_path.parent / (ledger_prefix + "crosscheck.md")),
    }
    if completed.returncode != 0:
        # 2026-09-27 修正（P1 B-6）：同上——跨页核查失败时留痕缺失，不得静默继续。
        raise RuntimeError(
            f"跨页一致性核查（C1—C6）失败：退出码 {completed.returncode}；"
            f"stderr 摘要：{(completed.stderr or '').strip()[-300:]}"
        )
    return summary


def run_consensus_if_enabled(
    args: argparse.Namespace,
    output_md_path: Path,
    runtime: dict[str, Any],
    batch_mode: bool = False,
) -> dict[str, Any] | None:
    """L3 一致性定案（**只在 L1 已判定的闭合解集合内部择一**；默认 off）。

    与另两层分工（DECISIONS.md D12／D17）：
      L1 `normalize_ocr.py`  单表内算术闭合，唯一解才改；
      L1.5 `cross_check.py`  跨页一致性只标记；
      L3  本层               L1 判出对称多解时，用卷内「同品名同单价且自身闭合」行作证据择一。
    输入优先取 L1 的 `*.normalized.md`（本次已生成时），使三层在同一文本上顺序推进；
    输出 `<输入名>.consensus.md` 与 `_consensus.json`／`_consensus.md`；原件与 L1 输出均不覆盖。
    需显式开启：`--consensus` 或 `PADDLEOCR_CONSENSUS=on`。
    """
    if getattr(args, "no_consensus", False):
        return {"mode": "off", "skipped": True}
    mode = "on" if getattr(args, "consensus", False) else str(runtime.get("consensus") or "off")
    mode = mode.strip().lower()
    if mode in ("off", "false", "0", "no", "disabled"):
        return {"mode": "off", "skipped": True}

    script = Path(__file__).resolve().parent / "consensus_fix.py"
    if not script.exists():
        log("未找到 consensus_fix.py，跳过 L3 一致性定案")
        return {"mode": mode, "skipped": True, "reason": "consensus_fix.py 不存在"}

    source = output_md_path
    normalized = output_md_path.with_name(output_md_path.stem + ".normalized.md")
    if normalized.exists():
        source = normalized

    # 与 normalize／cross_check／postcheck 同口径：批量时账本按 `<stem>` 命名，避免同目录互相覆盖。
    ledger_prefix = output_md_path.stem + "_" if batch_mode else "_"
    consensus_json = output_md_path.parent / (ledger_prefix + "consensus.json")
    consensus_report = output_md_path.parent / (ledger_prefix + "consensus.md")
    command = [
        sys.executable,
        str(script),
        str(source),
        "--json", str(consensus_json),
        "--report", str(consensus_report),
    ]
    log("执行 L3 一致性定案（只在 L1 已判定的闭合解集合内择一）")
    try:
        completed = subprocess.run(
            command,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            cwd=str(script.parent),
            env=child_env(),
        )
    except Exception as error:  # noqa: BLE001
        log(f"L3 一致性定案执行失败：{error}")
        return {"mode": mode, "ok": False, "error": str(error)}

    consensus_md = source.with_name(source.stem + ".consensus.md")
    summary: dict[str, Any] = {
        "mode": mode,
        "ok": completed.returncode == 0,
        "returncode": completed.returncode,
        "input": str(source),
        "stdout_tail": (completed.stdout or "").strip()[-2000:],
        "stderr_tail": (completed.stderr or "").strip()[-1000:],
        "consensus_markdown": str(consensus_md) if consensus_md.exists() else None,
        "consensus_json": str(consensus_json),
        "consensus_report": str(consensus_report),
    }
    if completed.returncode != 0:
        # 2026-09-27 修正（P1 B-6）：同上——L3 定案失败时留痕缺失，不得静默继续。
        raise RuntimeError(
            f"L3 一致性定案失败：退出码 {completed.returncode}；"
            f"stderr 摘要：{(completed.stderr or '').strip()[-300:]}"
        )
    return summary


def decode_base64_image(raw_data: str) -> bytes:
    payload = raw_data.strip()
    if payload.startswith("data:") and "," in payload:
        payload = payload.split(",", 1)[1]
    return base64.b64decode(payload)


def download_url_to_file(url: str, target_path: Path) -> None:
    with urllib.request.urlopen(url, timeout=IMAGE_DOWNLOAD_TIMEOUT) as response:
        target_path.write_bytes(response.read())


def save_images(batch_outputs: list[dict[str, Any]], images_dir: Path) -> list[dict[str, str]]:
    saved: list[dict[str, str]] = []
    if images_dir.exists():
        shutil.rmtree(images_dir)
    if not any(batch["images"] for batch in batch_outputs):
        return saved

    images_dir.mkdir(parents=True, exist_ok=True)
    used_names: set[str] = set()

    for batch in batch_outputs:
        batch_label = sanitize_name(batch["label"])
        for index, (source_path, image_data) in enumerate(sorted(batch["images"].items()), start=1):
            suffix = Path(source_path).suffix.lower() or ".png"
            filename = f"{batch_label}_{index:03d}{suffix}"
            while filename in used_names:
                filename = f"{batch_label}_{index:03d}_{len(used_names):03d}{suffix}"
            used_names.add(filename)

            target_path = images_dir / filename
            if str(image_data).startswith(("http://", "https://")):
                download_url_to_file(str(image_data), target_path)
            else:
                target_path.write_bytes(decode_base64_image(str(image_data)))

            saved.append({"batch": batch["label"], "source": str(source_path), "path": str(target_path), "filename": filename})

    return saved


def resolve_archive_root(input_path: Path | str | None = None) -> Path:
    """Resolve a case-local archive and reject every skill-local destination."""
    env = {}
    if input_path is not None:
        path = Path(input_path).expanduser().resolve()
        for parent in (path.parent, *path.parents):
            if (parent / "案件信息.json").is_file():
                env["LEGAL_FACT_CASE_ROOT"] = str(parent)
                break
    return get_archive_root(env)


# 本次进程已发出的归档路径（2026-09-27 修正）：时间戳只到秒，同秒内处理两个同名
# 文件会拿到同一归档目录，而 copy_into_archive 用 mkdir(exist_ok)+copy2 合并写入
# → 前一件的 input/result.md/batches 被覆盖（`test_ocr_helpers` 早已断言须唯一）。
_ARCHIVE_RESERVED: set[str] = set()


def build_archive_paths(archive_root: Path, archive_name: str) -> dict[str, Path]:
    timestamp = datetime.now().strftime("%Y%m%d_%H%M%S")
    slug = sanitize_name(archive_name)
    base = archive_root / f"{timestamp}_{slug}"
    index = 2
    while base.exists() or str(base) in _ARCHIVE_RESERVED:
        base = archive_root / f"{timestamp}_{slug}_{index}"
        index += 1
    _ARCHIVE_RESERVED.add(str(base))
    return {
        "root": base,
        "input": base / "input",
        "output": base / "output",
        "images": base / "output" / "images",
        "batches": base / "batches",
        "metadata": base / "metadata.json",
        "result_md": base / "output" / "result.md",
        "result_json": base / "output" / "result.json",
        "error_json": base / "error.json",
    }


def copy_into_archive(
    archive_paths: dict[str, Path],
    input_path: Path,
    output_md_path: Path,
    images_dir: Path,
    result_json: dict[str, Any],
    batch_outputs: list[dict[str, Any]],
    metadata: dict[str, Any],
) -> Path:
    archive_paths["input"].mkdir(parents=True, exist_ok=True)
    archive_paths["output"].mkdir(parents=True, exist_ok=True)
    archive_paths["batches"].mkdir(parents=True, exist_ok=True)

    shutil.copy2(input_path, archive_paths["input"] / input_path.name)
    shutil.copy2(output_md_path, archive_paths["result_md"])
    archive_paths["result_json"].write_text(json.dumps(result_json, ensure_ascii=False, indent=2), encoding="utf-8")
    archive_paths["metadata"].write_text(json.dumps(metadata, ensure_ascii=False, indent=2), encoding="utf-8")

    if images_dir.exists():
        shutil.copytree(images_dir, archive_paths["images"], dirs_exist_ok=True)

    for index, batch in enumerate(batch_outputs, start=1):
        label = sanitize_name(batch["label"])
        batch_json_path = archive_paths["batches"] / f"batch_{index:03d}_{label}.json"
        batch_json_path.write_text(json.dumps(batch["envelope"], ensure_ascii=False, indent=2), encoding="utf-8")

    return archive_paths["root"]


def write_failure_archive(
    archive_root: Path,
    archive_name: str,
    input_path: Path,
    output_md_path: Path,
    runtime: dict[str, Any],
    error: Exception,
    started_at: float,
    pdf_info: dict[str, Any] | None,
    batch_outputs: list[dict[str, Any]],
) -> Path:
    archive_paths = build_archive_paths(archive_root, f"{archive_name}_失败")
    archive_paths["input"].mkdir(parents=True, exist_ok=True)
    archive_paths["output"].mkdir(parents=True, exist_ok=True)
    archive_paths["batches"].mkdir(parents=True, exist_ok=True)

    if input_path.exists() and input_path.is_file():
        shutil.copy2(input_path, archive_paths["input"] / input_path.name)
    if output_md_path.exists():
        shutil.copy2(output_md_path, archive_paths["result_md"])

    for index, batch in enumerate(batch_outputs, start=1):
        label = sanitize_name(batch["label"])
        batch_json_path = archive_paths["batches"] / f"batch_{index:03d}_{label}.json"
        batch_json_path.write_text(json.dumps(batch["envelope"], ensure_ascii=False, indent=2), encoding="utf-8")

    failure = {
        "ok": False,
        "created_at": datetime.now().isoformat(timespec="seconds"),
        "elapsed_seconds": round(time.perf_counter() - started_at, 2),
        "error": {"type": type(error).__name__, "message": str(error)},
        "source": {
            "path": str(input_path),
            "name": input_path.name,
            "size_mb": round(file_size_mb(input_path), 2) if input_path.exists() and input_path.is_file() else None,
        },
        "config": {
            "timeout_seconds": runtime.get("timeout_seconds"),
            "poll_timeout_seconds": runtime.get("poll_timeout_seconds"),
            "model": runtime.get("model"),
            "doc_orientation": runtime.get("doc_orientation"),
            "doc_unwarp": runtime.get("doc_unwarp"),
            "chart_recognition": runtime.get("chart_recognition"),
            "batch_pages": runtime.get("batch_pages"),
            "max_file_mb": runtime.get("max_file_mb"),
        },
        "processing": pdf_info or {},
        "completed_batches": [
            {
                "index": index,
                "label": batch["label"],
                "input_path": batch["input_path"],
                "text_length": len(batch["text"]),
                "image_count": len(batch["images"]),
                "elapsed_seconds": batch.get("elapsed_seconds"),
            }
            for index, batch in enumerate(batch_outputs, start=1)
        ],
        "output_markdown": str(output_md_path),
    }
    archive_paths["error_json"].write_text(json.dumps(failure, ensure_ascii=False, indent=2), encoding="utf-8")
    archive_paths["metadata"].write_text(json.dumps(failure, ensure_ascii=False, indent=2), encoding="utf-8")
    return archive_paths["root"]


def build_batch_output(
    label: str,
    input_path: Path,
    index: int,
    total: int,
    retries: int,
    page_numbers: list[int],
) -> dict[str, Any]:
    max_attempts = max(1, retries + 1)
    last_error = "未知错误"

    for attempt in range(1, max_attempts + 1):
        started_at = time.perf_counter()
        log(
            f"开始处理批次 {index}/{total}（页码/标签：{label}，"
            f"文件 {file_size_mb(input_path):.2f} MB，"
            f"第 {attempt}/{max_attempts} 次）"
        )
        envelope = parse_document(file_path=str(input_path))
        elapsed = round(time.perf_counter() - started_at, 2)

        if envelope.get("ok"):
            text, images = extract_markdown_and_images(envelope["result"])
            if not text.strip():
                last_error = "OCR 完成，但未提取到有效文本"
            else:
                pages = extract_pages(envelope["result"])
                # 丢页自检（批次级）：接口返回的页数必须与本批实际页数一致
                if len(pages) != len(page_numbers):
                    raise RuntimeError(
                        f"{label} 丢页：本批应有 {len(page_numbers)} 页，"
                        f"接口仅返回 {len(pages)} 页（页序 {page_numbers}）"
                    )
                anchored = [
                    {"page": page_number, "markdown": page["markdown"], "images": page["images"]}
                    for page_number, page in zip(page_numbers, pages)
                ]
                log(
                    f"批次 {index}/{total} 完成，耗时 {elapsed} 秒，"
                    f"文本 {len(text)} 字，图片 {len(images)} 个，已锚定 {len(anchored)} 页"
                )
                return {
                    "label": label,
                    "input_path": str(input_path),
                    "envelope": envelope,
                    "text": text,
                    "images": images,
                    "pages": anchored,
                    "elapsed_seconds": elapsed,
                }
        else:
            error = envelope.get("error") or {}
            last_error = error.get("message", "未知错误")

        log(f"批次 {index}/{total} 失败：{last_error}")
        if attempt < max_attempts:
            wait_seconds = min(2 * attempt, 5)
            log(f"{wait_seconds} 秒后重试当前批次，不切换其他 skill")
            time.sleep(wait_seconds)

    raise RuntimeError(f"{label} 处理失败：{last_error}")


def page_fingerprints(batch_outputs: list[dict[str, Any]]) -> dict[str, Any]:
    """页级内容指纹与异常提示（P1 B-4，2026-09-27）。

    **为什么不是字段级对账**：PaddleOCR v2 回传体的 `layoutParsingResults` **不含页级索引字段**，
    故"批次内第 k 个结果 = 第 k 页"只能按**位置**配对（`zip(page_numbers, pages)`）；协议层拿不到
    可核对的页序号。因此本函数提供**可事后核验**的替代物——逐页记录内容指纹与字数，并标出两类异常：

      · **非空内容重复页**：同一批次里两页正文完全一致。可能是服务端重复返回（配对可疑），
        也可能是卷内确有重复件（如发票联次、重复提交的证据）——**只提示不阻断**，交人工判读；
      · **空页**：扫描空白面或识别为空，须在底稿/关键缺口可见。

    复核路径：拿指纹与原件**逐页对照**即可发现"页锚点错位"——错位会使指纹与原件页面对不上；
    这是在没有页级索引的前提下能做到的最强信号。
    """
    summary: dict[str, Any] = {"pages": [], "duplicate_pages": [], "empty_pages": []}
    seen: dict[str, int] = {}
    for batch in batch_outputs:
        for page in batch.get("pages", []):
            body = (page.get("markdown") or "").strip()
            digest = hashlib.sha256(body.encode("utf-8")).hexdigest()
            number = page.get("page")
            summary["pages"].append({"page": number, "sha256": digest, "chars": len(body)})
            if not body:
                summary["empty_pages"].append(number)
                continue
            if digest in seen:
                summary["duplicate_pages"].append({"page": number, "same_as": seen[digest]})
            else:
                seen[digest] = number
    return summary


def prepare_pdf_batches(
    input_path: Path,
    pages_spec: str | None,
    temp_dir: Path,
    batch_pages: int,
    max_file_mb: float,
) -> tuple[list[tuple[str, Path]], dict[str, Any]]:
    tools = load_split_pdf_tools()
    log("读取 PDF 页数与大小信息", "high")
    total_pages = tools["get_pdf_page_count"](input_path)
    selected_pages = tools["parse_pages_spec"](pages_spec, total_pages) if pages_spec else list(range(total_pages))
    selected_label = tools["format_pages_compact"](selected_pages)
    processed_page_count = len(selected_pages)

    estimated_subset_mb = file_size_mb(input_path)
    if processed_page_count and total_pages:
        estimated_subset_mb *= processed_page_count / total_pages

    needs_batch = processed_page_count > batch_pages or estimated_subset_mb > max_file_mb
    # 2026-10-01 修（内部 OCR 路由起不来的真因）：本变量在**函数返回字典**（末尾 info）里被无条件引用，
    # 而原先只在 `if needs_batch:` 分支内赋值 ⇒ 不需要分批的常见路径（单份 PDF／页数未超阈值／--pages 1）
    # 走到返回处必然 `UnboundLocalError`，**使内部通道无法完成任何一次转换**。
    # 现改为**分支前单一赋值点**（默认值＝batch_pages），分支内只按体积下调。
    effective_batch_pages = batch_pages

    if needs_batch:
        log(
            f"启用自动分批：总页数 {total_pages}，处理页数 {processed_page_count}，"
            f"每批最多 {batch_pages} 页，预估文件大小 {estimated_subset_mb:.2f} MB"
        )
        # 2026-09-27 修正（P1 B-3）：按**体积**触发分批时必须真正减小每批体积。
        # 原实现无论为何触发都只按 `batch_pages` 切块——30 页 80MB 的高清扫描件仍整份上传，
        # 必然超过服务端 50MB 上限，"自动分批降低失败率"对该情形不成立。
        page_mb = 0.0
        if total_pages and estimated_subset_mb > max_file_mb:
            page_mb = file_size_mb(input_path) / total_pages
            if page_mb > 0:
                effective_batch_pages = max(1, min(batch_pages, int(max_file_mb // page_mb)))
            if effective_batch_pages != batch_pages:
                log("按体积调整批次大小：%d → %d 页/批（单页约 %.2f MB，阈值 %s MB）"
                    % (batch_pages, effective_batch_pages, page_mb, max_file_mb))
        batch_specs = tools["split_pdf_by_batch_size"](
            input_path=input_path,
            output_dir=temp_dir / "pdf-batches",
            batch_size=effective_batch_pages,
            page_indices=selected_pages,
        )
        # 与 split_pdf.split_pdf_by_batch_size 的切块规则保持一致，以便把每批的全局页码附上
        chunks = [
            selected_pages[offset : offset + effective_batch_pages]
            for offset in range(0, len(selected_pages), effective_batch_pages)
        ]
        if len(chunks) != len(batch_specs):
            raise ValueError(
                f"分批结果与切块推算不一致：切块 {len(chunks)}，实际批次 {len(batch_specs)}"
            )
        batches = [
            (spec["label"], spec["path"], [index + 1 for index in chunk])
            for spec, chunk in zip(batch_specs, chunks)
        ]
    else:
        if pages_spec:
            single_path = temp_dir / f"{input_path.stem}_selected.pdf"
            tools["extract_pages_to_pdf"](input_path, single_path, selected_pages)
            batches = [(selected_label, single_path, [index + 1 for index in selected_pages])]
        else:
            batches = [("all-pages", input_path, [index + 1 for index in range(total_pages)])]
        log(f"使用单批处理：总页数 {total_pages}，处理页数 {processed_page_count}，预估文件大小 {estimated_subset_mb:.2f} MB", "high")

    info = {
        "total_pages": total_pages,
        "processed_pages": processed_page_count,
        "selected_pages": selected_label,
        "needs_batch": needs_batch,
        "batch_pages": batch_pages,
        "effective_batch_pages": effective_batch_pages,
        "estimated_file_mb": round(estimated_subset_mb, 2),
    }
    return batches, info


def prepare_inputs(
    input_path: Path,
    pages_spec: str | None,
    batch_pages: int,
    max_file_mb: float,
    temp_dir: Path,
) -> tuple[list[tuple[str, Path]], dict[str, Any]]:
    if is_pdf_file(input_path):
        return prepare_pdf_batches(input_path, pages_spec, temp_dir, batch_pages, max_file_mb)

    if pages_spec:
        raise ValueError("--pages 仅适用于 PDF 文件")
    return [(input_path.stem, input_path, [1])], {
        "total_pages": None,
        "processed_pages": 1,
        "selected_pages": None,
        "needs_batch": False,
        "batch_pages": None,
        "estimated_file_mb": round(file_size_mb(input_path), 2),
    }


def collect_input_files(raw_inputs: list[str], recursive: bool) -> list[Path]:
    collected: list[Path] = []
    seen: set[Path] = set()

    for raw_input in raw_inputs:
        input_path = resolve_existing_path(raw_input)

        if input_path.is_dir():
            # 2026-09-27 修正：目录输入原先只 glob `*.pdf`，图片文件夹永远无法处理
            # （与 SKILL.md「输入可以是…图片」矛盾；`test_ocr_helpers` 早已断言应收图片）。
            # 现按**受支持后缀**收集（PDF ＋ 常见图片），大小写不敏感，其他文件仍排除。
            pattern = "**/*" if recursive else "*"
            candidates = sorted(
                path.resolve() for path in input_path.glob(pattern)
                if path.is_file() and path.suffix.lower() in SUPPORTED_LOCAL_SUFFIXES
            )
            if not candidates:
                scope = "递归" if recursive else "当前目录"
                raise ValueError(
                    "目录中未找到可处理文件（%s）：%s（支持 %s）"
                    % (scope, input_path, "、".join(SUPPORTED_LOCAL_SUFFIXES))
                )
        elif input_path.is_file():
            if input_path.suffix.lower() not in SUPPORTED_LOCAL_SUFFIXES:
                raise ValueError(f"不支持的文件类型：{input_path.suffix.lower()}（{input_path}）")
            candidates = [input_path]
        else:
            raise ValueError(f"不是普通文件或目录：{input_path}")

        for candidate in candidates:
            if candidate not in seen:
                seen.add(candidate)
                collected.append(candidate)

    if not collected:
        raise ValueError("没有可处理的输入文件")
    return collected


def make_temp_dir(prefer: Path | None = None, prefix: str = "paddleocr_convert_") -> Path:
    """取一个**确实可写**的临时目录（P1-5b，与上游同步）。

    受限环境（禁写系统 %TEMP% 且 cwd 不可写）下 `tempfile` 会抛
    `FileNotFoundError: No usable temporary directory found`。取用顺序：
    ① `PADDLEOCR_TMPDIR`；② `prefer`（输出/归档目录旁）；③ 系统临时目录（**调用需保护**）；④ cwd。
    """
    candidates: list[Path] = []
    env_dir = os.environ.get("PADDLEOCR_TMPDIR", "").strip()
    if env_dir:
        candidates.append(Path(env_dir).expanduser())
    if prefer is not None:
        candidates.append(Path(prefer).expanduser())
    try:
        candidates.append(Path(tempfile.gettempdir()))
    except OSError:
        pass
    candidates.append(Path.cwd())
    problems: list[str] = []
    for base in candidates:
        try:
            base.mkdir(parents=True, exist_ok=True)
            return Path(tempfile.mkdtemp(prefix=prefix, dir=str(base)))
        except OSError as error:
            problems.append("%s（%s）" % (base, error.__class__.__name__))
    raise RuntimeError(
        "找不到可写的临时目录：候选全部失败 %s。修法：设 PADDLEOCR_TMPDIR，或把 --output 指到可写位置。"
        % "；".join(problems))


def process_one_file(input_path: Path, args: argparse.Namespace, runtime: dict[str, Any], batch_mode: bool) -> dict[str, Any]:
    started_at = time.perf_counter()
    output_md_path = resolve_output_markdown_path(input_path, args.output, batch_mode)
    archive_name = input_path.stem if batch_mode or not args.archive_name else args.archive_name
    if batch_mode and args.archive_name:
        archive_name = f"{args.archive_name}_{input_path.stem}"

    archive_root: Path | None = None
    archive_path: Path | None = None
    batch_outputs: list[dict[str, Any]] = []
    pdf_info: dict[str, Any] | None = None
    temp_dir: Path | None = None

    try:
        output_images_dir = resolve_images_dir(output_md_path)
        if not args.no_archive:
            archive_root = resolve_archive_root(input_path)
        log(f"输入文件：{input_path}", "high")
        log(f"文件大小：{file_size_mb(input_path):.2f} MB", "high")
        # P1-5b：优先落在**输出目录旁**（可写产物 ⇒ 可写临时件），不依赖系统 %TEMP% 可写。
        temp_dir = make_temp_dir(prefer=output_md_path.parent)
        batch_inputs, pdf_info = prepare_inputs(input_path, args.pages, runtime["batch_pages"], runtime["max_file_mb"], temp_dir)
        log(f"准备完成，共 {len(batch_inputs)} 个批次")

        for index, (label, path, page_numbers) in enumerate(batch_inputs, start=1):
            batch_outputs.append(
                build_batch_output(label, path, index, len(batch_inputs), args.retries, page_numbers)
            )

        # 2026-09-27 修正（P0 B-2）：页数校验**前移到任何写盘之前**。原顺序是先写
        # `<材料名>.md` 再校验，于是唯一会触发该异常的情形（丢页／截断）恰好会在主产出
        # 路径上留下一个「看起来正常」的残缺 Markdown——不删除、不标记，且没有
        # `_corrections.json`（纠错步骤在报错之后）；下游按「目录里有 .md」判定成功，
        # 就会拿半份材料继续提炼。
        pages_extracted = sum(len(batch["pages"]) for batch in batch_outputs)
        expected_pages = pdf_info.get("processed_pages") if pdf_info else None
        if expected_pages is not None and pages_extracted != expected_pages:
            raise RuntimeError(
                f"丢页：应处理 {expected_pages} 页，实际锚定 {pages_extracted} 页"
                "（本次不写主产出，避免留下残缺 Markdown）"
            )
        log(f"页锚定自检通过：共 {pages_extracted} 页")

        # 2026-09-27 新增（P1 B-4）：页级指纹与异常提示（页锚点按位置配对，故留可事后核验的证据）。
        fingerprints = page_fingerprints(batch_outputs)
        if fingerprints["duplicate_pages"]:
            log("提示：存在**非空内容完全重复**的页（服务端重复返回或卷内确有重复件，须人工判读）：%s"
                % "、".join("P%s" % item["page"] for item in fingerprints["duplicate_pages"]))
        if fingerprints["empty_pages"]:
            log("提示：存在空页（扫描空白面或识别为空，须在底稿可见）：%s"
                % "、".join("P%s" % number for number in fingerprints["empty_pages"]))

        page_anchors = bool(runtime.get("page_anchors", True)) and not getattr(args, "no_page_anchors", False)
        merged_text = merge_pages(batch_outputs, page_anchors=page_anchors)
        log("写入 Markdown 文件")
        write_markdown(output_md_path, merged_text)
        saved_images = save_images(batch_outputs, output_images_dir)

        result_json = {
            "ok": True,
            "page_anchors": page_anchors,
            "pages_extracted": pages_extracted,
            "source": {
                "path": str(input_path),
                "name": input_path.name,
                "sha256": sha256_of_file(input_path),
                "kind": "pdf" if is_pdf_file(input_path) else "image",
                "size_mb": round(file_size_mb(input_path), 2),
            },
            "processing": {
                "mode": "batched" if len(batch_outputs) > 1 else "single",
                "batch_count": len(batch_outputs),
                "elapsed_seconds": round(time.perf_counter() - started_at, 2),
                **(pdf_info or {}),
            },
            "text": merged_text,
            "images": [
                {"batch": image["batch"], "source": image["source"], "filename": image["filename"], "path": image["path"]}
                for image in saved_images
            ],
            "batches": [
                {
                    "index": index,
                    "label": batch["label"],
                    "pages": [page["page"] for page in batch["pages"]],
                    "input_path": batch["input_path"],
                    "text_length": len(batch["text"]),
                    "image_count": len(batch["images"]),
                    "elapsed_seconds": batch.get("elapsed_seconds"),
                }
                for index, batch in enumerate(batch_outputs, start=1)
            ],
        }

        metadata = {
            "created_at": datetime.now().isoformat(timespec="seconds"),
            "provider": "PaddleOCR Document Parsing API (v2 Job)",
            "purpose": "法律 PDF / 图片 OCR，主产出为 Markdown，保留 archive 追溯链",
            "elapsed_seconds": round(time.perf_counter() - started_at, 2),
            "total_pages": (pdf_info or {}).get("total_pages"),
            "processed_pages": (pdf_info or {}).get("processed_pages"),
            "selected_pages": (pdf_info or {}).get("selected_pages"),
            "pages_extracted": pages_extracted,
            "page_anchors": page_anchors,
            # P1 B-4：页级内容指纹（页锚点按位置配对时的可事后核验依据；含重复页与空页清单）
            "page_fingerprints": fingerprints,
            "batches": [
                {
                    "index": index,
                    "label": batch["label"],
                    "pages": [page["page"] for page in batch["pages"]],
                    "page_numbers": [page["page"] for page in batch["pages"]],
                    "page_count": len(batch["pages"]),
                }
                for index, batch in enumerate(batch_outputs, start=1)
            ],
            "config": {
                "timeout_seconds": runtime["timeout_seconds"],
                "poll_timeout_seconds": runtime["poll_timeout_seconds"],
                "model": runtime["model"],
                "doc_orientation": runtime["doc_orientation"],
                "doc_unwarp": runtime["doc_unwarp"],
                "chart_recognition": runtime["chart_recognition"],
                "batch_pages": runtime["batch_pages"],
                "max_file_mb": runtime["max_file_mb"],
                "normalize": "off" if getattr(args, "no_normalize", False) else str(runtime.get("normalize") or "rules"),
                "crosscheck": "off" if getattr(args, "no_crosscheck", False) else str(runtime.get("crosscheck") or "on"),
                "consensus": ("off" if getattr(args, "no_consensus", False)
                              else ("on" if getattr(args, "consensus", False)
                                    else str(runtime.get("consensus") or "off"))),
            },
            "output_markdown": str(output_md_path),
            "image_output_dir": str(output_images_dir) if saved_images else None,
        }

        normalize_result = run_normalize_if_enabled(args, output_md_path, runtime, batch_mode=batch_mode)
        if normalize_result:
            metadata["normalize"] = normalize_result
            result_json["normalize"] = normalize_result
        if not page_anchors and normalize_result and not normalize_result.get("skipped"):
            log("提示：本次未写入页锚点，纠错记录中的页码均为 P0，需按正文自行定位")

        crosscheck_result = run_crosscheck_if_enabled(args, output_md_path, runtime, page_anchors, batch_mode=batch_mode)
        if crosscheck_result:
            metadata["crosscheck"] = crosscheck_result
            result_json["crosscheck"] = crosscheck_result
        postcheck_result = run_postcheck_if_enabled(args, input_path, output_md_path, runtime,
                                                    batch_mode=batch_mode)
        if postcheck_result:
            metadata["postcheck"] = postcheck_result
            result_json["postcheck"] = postcheck_result

        consensus_result = run_consensus_if_enabled(args, output_md_path, runtime, batch_mode=batch_mode)
        if consensus_result:
            metadata["consensus"] = consensus_result
            result_json["consensus"] = consensus_result

        if not args.no_archive:
            log("写入 archive 归档")
            assert archive_root is not None
            archive_paths = build_archive_paths(archive_root, archive_name)
            archive_path = copy_into_archive(archive_paths, input_path, output_md_path, output_images_dir, result_json, batch_outputs, metadata)

        elapsed = round(time.perf_counter() - started_at, 2)
        log(f"文件转换完成：{input_path.name}，耗时 {elapsed} 秒")
        safe_print(f"Markdown: {output_md_path}")
        if saved_images:
            safe_print(f"图片目录: {output_images_dir}")
        if archive_path:
            safe_print(f"Archive: {archive_path}")
        safe_print("模式: " + ("自动分批" if len(batch_outputs) > 1 else "单次任务"))
        return {"ok": True, "input": str(input_path), "markdown": str(output_md_path), "archive": str(archive_path) if archive_path else None, "elapsed_seconds": elapsed}
    except Exception as error:  # noqa: BLE001
        safe_print(f"转换失败：{input_path}：{error}", file=sys.stderr)
        failure_archive: Path | None = None
        if not args.no_archive and archive_root is not None:
            try:
                failure_archive = write_failure_archive(
                    archive_root, archive_name, input_path, output_md_path, runtime, error, started_at, pdf_info, batch_outputs
                )
                safe_print(f"失败归档: {failure_archive}", file=sys.stderr)
            except Exception as archive_error:  # noqa: BLE001
                safe_print(f"失败归档写入失败：{archive_error}", file=sys.stderr)
        return {"ok": False, "input": str(input_path), "error": str(error), "archive": str(failure_archive) if failure_archive else None, "elapsed_seconds": round(time.perf_counter() - started_at, 2)}
    finally:
        if temp_dir is not None:
            shutil.rmtree(temp_dir, ignore_errors=True)


def write_batch_summary(results: list[dict[str, Any]], archive_name: str | None) -> Path:
    archive_root = resolve_archive_root(results[0].get("input") if results else None)
    summary_paths = build_archive_paths(archive_root, archive_name or "批量转换汇总")
    summary_paths["root"].mkdir(parents=True, exist_ok=True)
    summary = {
        "ok": all(item.get("ok") for item in results),
        "created_at": datetime.now().isoformat(timespec="seconds"),
        "total": len(results),
        "succeeded": sum(1 for item in results if item.get("ok")),
        "failed": sum(1 for item in results if not item.get("ok")),
        "results": results,
    }
    summary_path = summary_paths["root"] / "batch_summary.json"
    summary_path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    return summary_path


def main() -> int:
    started_at = time.perf_counter()
    args = parse_args()

    # 输入校验先于运行配置：参数／输入错误不应因「尚未配置 API」而被遮蔽为环境错误
    try:
        input_files = collect_input_files(args.inputs, args.recursive)
        batch_mode = len(input_files) > 1
        if batch_mode and args.output and Path(args.output).expanduser().suffix.lower() == ".md":
            raise ValueError("批量处理多个文件时，--output 必须是目录，不能是 .md 文件")
        for input_path in input_files:
            resolve_output_markdown_path(input_path, args.output, batch_mode)
    except Exception as error:  # noqa: BLE001
        safe_print(f"输入错误：{error}", file=sys.stderr)
        return 2

    try:
        runtime = get_runtime_config()
    except Exception as error:  # noqa: BLE001
        safe_print(f"配置或环境错误：{error}", file=sys.stderr)
        return 3
    set_log_level(runtime.get("log_level"))

    if not args.no_archive:
        try:
            for input_path in input_files:
                resolve_archive_root(input_path)
        except (ValueError, OSError) as error:
            safe_print(f"归档路径错误：{error}", file=sys.stderr)
            return 3

    log("PaddleOCR PDF 转 Markdown 开始；本流程不会自动切换其他 skill", "low")
    log(
        f"配置：模型={runtime['model']}，timeout={runtime['timeout_seconds']} 秒，"
        f"poll_timeout={runtime['poll_timeout_seconds']} 秒，batch_pages={runtime['batch_pages']}，"
        f"max_file_mb={runtime['max_file_mb']}"
    )

    log(f"待处理文件数：{len(input_files)}", "high")
    results: list[dict[str, Any]] = []
    for index, input_path in enumerate(input_files, start=1):
        log(f"开始处理文件 {index}/{len(input_files)}", "high")
        try:
            result = process_one_file(input_path, args, runtime, batch_mode)
        except Exception as error:  # noqa: BLE001
            safe_print(f"转换失败：{input_path}：{error}", file=sys.stderr)
            result = {"ok": False, "input": str(input_path), "error": str(error), "archive": None, "elapsed_seconds": 0.0}
        results.append(result)
        if not result.get("ok") and args.stop_on_error:
            log("已按 --stop-on-error 停止后续文件")
            break

    if len(results) > 1 and not args.no_archive:
        summary_path = write_batch_summary(results, args.archive_name)
        safe_print(f"批量汇总: {summary_path}")

    succeeded = sum(1 for item in results if item.get("ok"))
    failed = sum(1 for item in results if not item.get("ok"))
    safe_print(f"处理完成：成功 {succeeded}，失败 {failed}，总耗时 {round(time.perf_counter() - started_at, 2)} 秒")
    return 0 if failed == 0 else 1


def _configure_stdio() -> None:
    """2026-09-28 修正：CLI 输出不得依赖终端 locale／代码页。

    此前子进程 stdout 编码由 locale 决定（Windows 中文环境实测管道下为 gbk）：同一份代码在
    不同环境写出**不同字节流**，而调用方（含套件自测）按 utf-8 去码，中文输出在断言里变成替换
    字符；GBK 无法编码的 `⚠ ✓ ✗` 更会直接抛 UnicodeEncodeError，把「环境不支持某字形」读成
    「判据不通过」（退出码语义被污染）。

    现统一宣告 **UTF-8 输出契约**；`errors="replace"` 兜底：即使 reconfigure 不可用，也只是把
    不可编码字形降级为 `?`，绝不升级为异常。

    环境设置与流重建只在实际 CLI 入口执行，导入 convert 模块不改变同进程环境。

    依赖自持：函数内局部 `import sys`（不要求宿主文件已有模块级 `import sys`），
    故本 helper 不改写宿主的 import 段（降低影响面与偏差面）。
    """
    os.environ.setdefault("PYTHONIOENCODING", "utf-8")
    import sys as _sys

    for stream in (_sys.stdout, _sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is not None:
            try:
                reconfigure(encoding="utf-8", errors="replace")
            except (OSError, ValueError):
                pass


if __name__ == "__main__":
    _configure_stdio()
    raise SystemExit(main())
