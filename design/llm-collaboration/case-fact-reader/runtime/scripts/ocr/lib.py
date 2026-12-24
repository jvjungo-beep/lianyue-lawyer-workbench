from __future__ import annotations

import base64
import json
import math
import os
import re
import time
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlparse

# httpx 在 make_request() 内懒加载，避免脚本启动和 --help 阶段加载网络库。

DEFAULT_TIMEOUT_SECONDS = 180
DEFAULT_POLL_TIMEOUT_SECONDS = 900
DEFAULT_BATCH_PAGES = 100
DEFAULT_MAX_FILE_MB = 40.0
DEFAULT_MODEL = "PaddleOCR-VL-1.6"
# 2026-09-27 修正（随套件 V1.25.1）：默认档由 rules 提到 rules+lexicon。
# 原默认下 L2 词表（通用套语／联次说明／药品正名）只在显式设
# PADDLEOCR_NORMALIZE=rules+lexicon 时生效，等价于「词表建了但默认不用」。
# 词表「误识形式不得含数字」已由 load_lexicon 机检（D28），故可默认启用；
# 需回到旧行为者显式设 PADDLEOCR_NORMALIZE=rules。
DEFAULT_NORMALIZE = "rules+lexicon"  # off | rules | rules+lexicon | all
# 归档默认进入显式案件目录；没有案件上下文时拒绝运行，绝不回退到技能安装目录。
ARCHIVE_ROOT_ENV = "PADDLEOCR_ARCHIVE_ROOT"
CASE_ROOT_ENV = "LEGAL_FACT_CASE_ROOT"
DEFAULT_CROSSCHECK = "on"  # on | off（跨页一致性核查；只标记不改写）
DEFAULT_CONSENSUS = "off"
DEFAULT_POSTCHECK = "on"   # 转换后自检（只标记不改写；0 无告警／1 有告警／2 无法运行）

# 官方 v2 Job API 统一端点；旧版个人专属 layout-parsing 端点仍兼容（见 normalize_api_url）
OFFICIAL_JOB_URL = "https://paddleocr.aistudio-app.com/api/v2/ocr/jobs"

SUPPORTED_IMAGE_SUFFIXES = (
    ".png",
    ".jpg",
    ".jpeg",
    ".bmp",
    ".tiff",
    ".tif",
    ".webp",
)
SUPPORTED_LOCAL_SUFFIXES = (".pdf",) + SUPPORTED_IMAGE_SUFFIXES


def get_skill_root() -> Path:
    return Path(__file__).resolve().parents[2]


def get_config_path() -> Path:
    return get_skill_root() / "config" / ".env"


def read_env_file(path: Path) -> dict[str, str]:
    if not path.exists():
        return {}

    env: dict[str, str] = {}
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        env[key.strip()] = value.strip().strip('"').strip("'")
    return env


ENV_FILE_ENV = "PADDLEOCR_ENV_FILE"          # 显式指定凭据文件（最高优先）


def internal_credentials_path() -> Path:
    """内嵌副本的**专用**凭据文件（技能树之外，不进发布物、不改 checksum）。"""
    return Path.home() / ".dsh" / "paddle-ocr-internal" / "config" / ".env"


def upstream_credentials_path() -> Path:
    """同机上游独立技能的凭据（只读回退）。"""
    return Path.home() / ".dsh" / "skills" / "paddle-ocr_V2.5.1" / "config" / ".env"


def env_file_candidates() -> list[Path]:
    """凭据文件候选（先到者优先）：显式 → 本技能 → 内嵌专用（树外）→ 上游。"""
    candidates: list[Path] = []
    explicit = os.environ.get(ENV_FILE_ENV, "").strip()
    if explicit:
        candidates.append(Path(explicit).expanduser())
    candidates.append(get_config_path())
    candidates.append(internal_credentials_path())
    candidates.append(upstream_credentials_path())
    return candidates


def load_env_file() -> dict[str, str]:
    """按候选顺序合并 `.env`（**先到者优先**，后到不覆盖）；全部缺失返回 {}。"""
    merged: dict[str, str] = {}
    for candidate in env_file_candidates():
        if candidate.is_file():
            for key, value in read_env_file(candidate).items():
                merged.setdefault(key, value)
    return merged


def parse_bool(value: str | bool | None, default: bool = False) -> bool:
    if value is None:
        return default
    if isinstance(value, bool):
        return value
    normalized = str(value).strip().lower()
    if not normalized:
        return default
    return normalized in {"1", "true", "yes", "on"}


def parse_positive_int(value: str | None, default: int) -> int:
    if not value or not str(value).strip():
        return default
    try:
        parsed = int(str(value).strip())
    except ValueError as error:
        raise ValueError(f"整数配置无效：{value}") from error
    if parsed <= 0:
        raise ValueError(f"整数配置必须大于 0：{value}")
    return parsed


def parse_positive_float(value: str | None, default: float) -> float:
    if not value or not str(value).strip():
        return default
    try:
        parsed = float(str(value).strip())
    except ValueError as error:
        raise ValueError(f"数字配置无效：{value}") from error
    if not math.isfinite(parsed) or parsed <= 0:
        raise ValueError(f"数字配置必须大于 0：{value}")
    return parsed


def sanitize_name(value: str) -> str:
    sanitized = re.sub(r"[^\w\u4e00-\u9fff.-]+", "_", value, flags=re.UNICODE)
    sanitized = sanitized.strip("._")
    return sanitized or "document"


def first_non_empty(env: dict[str, str], *keys: str) -> str:
    for key in keys:
        value = env.get(key, "").strip()
        if value:
            return value
    return ""


def normalize_api_url(api_url: str) -> str:
    """校验 API 地址。

    支持两种官方端点：
    - v2 Job 端点：https://paddleocr.aistudio-app.com/api/v2/ocr/jobs
    - 旧版个人专属端点：https://xxx.aistudio-app.com/layout-parsing
    也允许自托管 http(s) 地址（http 仅限本机）。
    """
    url = api_url.strip()
    if not url:
        raise ValueError("未配置 PaddleOCR API 地址")
    if "://" not in url:
        url = f"https://{url}"

    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    if parsed.scheme not in {"https", "http"}:
        raise ValueError("PaddleOCR API 地址必须以 https:// 或 http:// 开头")
    if parsed.scheme == "http" and host not in {"127.0.0.1", "localhost"}:
        raise ValueError("仅允许 localhost / 127.0.0.1 使用 http://")
    return url


def get_runtime_config(*, env_only: bool = False) -> dict[str, Any]:
    if os.environ.get("LEGAL_FACT_EXTERNAL_OCR_AUTHORIZED") != "1":
        raise ValueError("外部 OCR 上传案件材料前，须由用户明确授权并设置 LEGAL_FACT_EXTERNAL_OCR_AUTHORIZED=1")
    # 2026-10-01（工程报告 E1）：读取源改为**候选链**——发布物内不得有真实环境文件，
    # 故本副本的凭据默认放在技能树之外（~/.dsh/paddle-ocr-internal/config/.env），
    # 由 `load_env_file()` 按 显式 → 本技能 → 树外专用 → 上游 的顺序合并。
    # env_only=True 仅用于明确声明「不读取任何配置文件」的调用方（如 smoke_test --api-test）。
    file_env = {} if env_only else load_env_file()
    merged_env = {**file_env, **os.environ}

    api_url = first_non_empty(merged_env, "PADDLEOCR_DOC_PARSING_API_URL")
    access_token = first_non_empty(merged_env, "PADDLEOCR_ACCESS_TOKEN")
    model = first_non_empty(merged_env, "PADDLEOCR_MODEL") or DEFAULT_MODEL

    if not api_url:
        raise ValueError(
            "未配置 PADDLEOCR_DOC_PARSING_API_URL。候选文件依次为：%s"
            % "；".join(str(path) for path in env_file_candidates())
        )
    if not access_token:
        raise ValueError(
            "未配置 PADDLEOCR_ACCESS_TOKEN。候选文件依次为：%s"
            % "；".join(str(path) for path in env_file_candidates())
        )

    # 分批大小阈值：优先新名 PADDLEOCR_MAX_FILE_MB（实际文件大小），
    # 兼容旧名 PADDLEOCR_MAX_BASE64_MB（base64 预估大小）。
    max_file_mb = first_non_empty(merged_env, "PADDLEOCR_MAX_FILE_MB", "PADDLEOCR_MAX_BASE64_MB")

    return {
        "api_url": normalize_api_url(api_url),
        "access_token": access_token,
        "model": model,
        "doc_orientation": parse_bool(
            first_non_empty(merged_env, "PADDLEOCR_DOC_ORIENTATION"),
            default=False,
        ),
        "doc_unwarp": parse_bool(
            first_non_empty(merged_env, "PADDLEOCR_DOC_UNWARP"),
            default=False,
        ),
        "chart_recognition": parse_bool(
            first_non_empty(merged_env, "PADDLEOCR_CHART_RECOG"),
            default=False,
        ),
        "timeout_seconds": parse_positive_float(
            first_non_empty(merged_env, "PADDLEOCR_DOC_PARSING_TIMEOUT"),
            default=DEFAULT_TIMEOUT_SECONDS,
        ),
        "poll_timeout_seconds": parse_positive_float(
            first_non_empty(merged_env, "PADDLEOCR_JOB_POLL_TIMEOUT"),
            default=DEFAULT_POLL_TIMEOUT_SECONDS,
        ),
        "batch_pages": parse_positive_int(
            first_non_empty(merged_env, "PADDLEOCR_BATCH_PAGES"),
            default=DEFAULT_BATCH_PAGES,
        ),
        "max_file_mb": parse_positive_float(max_file_mb, default=DEFAULT_MAX_FILE_MB),
        "log_level": first_non_empty(merged_env, "PADDLEOCR_LOG_LEVEL") or "medium",
        "page_anchors": parse_bool(
            first_non_empty(merged_env, "PADDLEOCR_PAGE_ANCHORS"),
            default=True,
        ),
        "normalize": (first_non_empty(merged_env, "PADDLEOCR_NORMALIZE") or DEFAULT_NORMALIZE).strip().lower(),
        "crosscheck": (first_non_empty(merged_env, "PADDLEOCR_CROSSCHECK") or DEFAULT_CROSSCHECK).strip().lower(),
        "postcheck": (first_non_empty(merged_env, "PADDLEOCR_POSTCHECK") or DEFAULT_POSTCHECK).strip().lower(),
        "consensus": (first_non_empty(merged_env, "PADDLEOCR_CONSENSUS") or DEFAULT_CONSENSUS).strip().lower(),
    }


def get_archive_root(env: dict[str, str] | None = None) -> Path:
    """Return a case-local archive; never silently write case data into the skill."""
    merged_env = {**load_env_file(), **os.environ}
    if env:
        merged_env.update(env)
    raw = first_non_empty(merged_env, ARCHIVE_ROOT_ENV)
    if raw:
        root = Path(os.path.expandvars(raw)).expanduser()
    else:
        case_raw = first_non_empty(merged_env, CASE_ROOT_ENV)
        if not case_raw:
            raise ValueError(
                "未指定案件目录。请设置 LEGAL_FACT_CASE_ROOT 为当前案件根目录，"
                "或显式设置 PADDLEOCR_ARCHIVE_ROOT；OCR 归档不得写入技能安装目录。"
            )
        case_root = Path(os.path.expandvars(case_raw)).expanduser().resolve()
        if not (case_root / "案件信息.json").is_file():
            raise ValueError(f"LEGAL_FACT_CASE_ROOT 不是有效案件目录：{case_root}")
        root = case_root / "artifacts" / "ocr-archive"
    if archive_root_inside_skill(root):
        raise ValueError(f"OCR 归档不得位于技能安装目录内：{root}")
    return root


def archive_root_inside_skill(root: Path | str) -> bool:
    """归档根目录是否落在本技能目录内（落在其内即属 stamped 的 checksum 范围，须告警）。"""
    try:
        Path(root).expanduser().resolve().relative_to(get_skill_root().resolve().parent)
        return True
    except ValueError:
        return False


def detect_file_type(path_or_url: str) -> int:
    normalized = path_or_url.lower()
    if normalized.startswith(("http://", "https://")):
        normalized = unquote(urlparse(normalized).path)

    if normalized.endswith(".pdf"):
        return 0
    if normalized.endswith(SUPPORTED_IMAGE_SUFFIXES):
        return 1
    raise ValueError(f"不支持的文件类型：{path_or_url}")


def is_pdf_file(path: Path) -> bool:
    return path.suffix.lower() == ".pdf"


def load_file_as_base64(file_path: str) -> str:
    path = Path(file_path)
    if not path.exists():
        raise FileNotFoundError(f"文件不存在：{file_path}")
    if not path.is_file():
        raise ValueError(f"不是普通文件：{file_path}")
    if path.stat().st_size == 0:
        raise ValueError(f"文件为空：{file_path}")
    return base64.b64encode(path.read_bytes()).decode("utf-8")


def _error(code: str, message: str) -> dict[str, Any]:
    return {
        "ok": False,
        "text": "",
        "result": None,
        "error": {"code": code, "message": message},
    }


def _load_httpx():
    try:
        import httpx
    except ImportError as error:
        raise RuntimeError(
            "缺少依赖 httpx。请使用 `python scripts/ocr/convert.py ...` 运行，"
            "或先安装：python -m pip install httpx"
        ) from error
    return httpx


def _log(message: str) -> None:
    try:
        print(message, flush=True)
    except UnicodeEncodeError:
        safe = message.encode("utf-8", errors="replace").decode("utf-8", errors="replace")
        print(safe, flush=True)


def _auth_headers(access_token: str) -> dict[str, str]:
    # 官方 v2 API 使用 bearer 前缀
    return {"Authorization": f"bearer {access_token}"}


def _build_optional_payload(runtime: dict[str, Any]) -> dict[str, Any]:
    return {
        "useDocOrientationClassify": runtime["doc_orientation"],
        "useDocUnwarping": runtime["doc_unwarp"],
        "useChartRecognition": runtime["chart_recognition"],
    }


def submit_parsing_job(
    *,
    api_url: str,
    access_token: str,
    model: str,
    optional_payload: dict[str, Any],
    file_path: str | None = None,
    file_url: str | None = None,
    timeout_seconds: float,
) -> str:
    """提交 v2 解析任务，返回 jobId。本地文件走 multipart，URL 走 JSON。"""
    httpx = _load_httpx()
    headers = _auth_headers(access_token)

    try:
        with httpx.Client(timeout=timeout_seconds) as client:
            if file_path:
                path = Path(file_path)
                if not path.exists():
                    raise FileNotFoundError(f"文件不存在：{file_path}")
                data = {
                    "model": model,
                    "optionalPayload": json.dumps(optional_payload, ensure_ascii=False),
                }
                with path.open("rb") as handle:
                    response = client.post(
                        api_url,
                        headers=headers,
                        data=data,
                        files={"file": (path.name, handle, "application/octet-stream")},
                    )
            else:
                assert file_url is not None
                headers["Content-Type"] = "application/json"
                payload = {
                    "fileUrl": file_url.strip(),
                    "model": model,
                    "optionalPayload": optional_payload,
                }
                response = client.post(api_url, json=payload, headers=headers)
    except httpx.TimeoutException as error:
        raise RuntimeError(f"提交任务超时：{timeout_seconds} 秒") from error
    except httpx.RequestError as error:
        raise RuntimeError(f"网络请求失败：{error}") from error

    if response.status_code != 200:
        detail = response.text[:500].strip() or "空响应"
        if response.status_code == 401 or response.status_code == 403:
            raise RuntimeError(f"鉴权失败（{response.status_code}）：{detail}")
        if response.status_code == 429:
            raise RuntimeError(f"配额或频率受限（429）：{detail}")
        raise RuntimeError(f"接口错误（{response.status_code}）：{detail}")

    try:
        result = response.json()
    except ValueError as error:
        raise RuntimeError(f"接口返回的不是合法 JSON：{response.text[:200]}") from error

    if not isinstance(result, dict) or not isinstance(result.get("data"), dict):
        raise RuntimeError(f"接口返回结构异常：{str(result)[:200]}")

    job_id = result["data"].get("jobId")
    if not job_id:
        raise RuntimeError(f"接口未返回 jobId：{str(result)[:200]}")
    return str(job_id)


def poll_parsing_job(
    *,
    api_url: str,
    access_token: str,
    job_id: str,
    timeout_seconds: float,
    poll_interval: float = 5.0,
    poll_timeout_seconds: float,
    on_progress=None,
) -> dict[str, Any]:
    """轮询任务状态直到 done / failed，返回包含 result_url 或 error 的摘要。"""
    httpx = _load_httpx()
    headers = _auth_headers(access_token)
    started_at = time.monotonic()

    while True:
        elapsed = time.monotonic() - started_at
        if elapsed > poll_timeout_seconds:
            raise RuntimeError(
                f"任务轮询超过总时限 {int(poll_timeout_seconds)} 秒（job_id={job_id}），"
                "可调大 PADDLEOCR_JOB_POLL_TIMEOUT 后重试"
            )

        try:
            with httpx.Client(timeout=timeout_seconds) as client:
                response = client.get(f"{api_url.rstrip('/')}/{job_id}", headers=headers)
        except httpx.TimeoutException as error:
            raise RuntimeError(f"轮询请求超时：{timeout_seconds} 秒") from error
        except httpx.RequestError as error:
            raise RuntimeError(f"网络请求失败：{error}") from error

        if response.status_code != 200:
            detail = response.text[:300].strip() or "空响应"
            raise RuntimeError(f"轮询接口错误（{response.status_code}）：{detail}")

        try:
            body = response.json()
        except ValueError as error:
            raise RuntimeError(f"轮询返回的不是合法 JSON：{response.text[:200]}") from error

        data = body.get("data") if isinstance(body, dict) else None
        if not isinstance(data, dict):
            raise RuntimeError(f"轮询返回结构异常：{str(body)[:200]}")

        state = str(data.get("state", "")).lower()
        if state == "done":
            result_url = None
            result_url_obj = data.get("resultUrl")
            if isinstance(result_url_obj, dict):
                result_url = result_url_obj.get("jsonUrl")
            if not result_url:
                raise RuntimeError(f"任务完成但缺少 resultUrl.jsonUrl：{str(data)[:300]}")
            summary = {"state": "done", "job_id": job_id, "result_url": str(result_url)}
            progress = data.get("extractProgress")
            if isinstance(progress, dict):
                summary["extract_progress"] = {
                    "total_pages": progress.get("totalPages"),
                    "extracted_pages": progress.get("extractedPages"),
                    "start_time": progress.get("startTime"),
                    "end_time": progress.get("endTime"),
                }
            return summary

        if state == "failed":
            raise RuntimeError(f"任务失败：{data.get('errorMsg', '未知错误')}")

        if state in {"pending", "running"}:
            if on_progress is not None:
                progress = data.get("extractProgress")
                if isinstance(progress, dict):
                    on_progress(
                        state,
                        total_pages=progress.get("totalPages"),
                        extracted_pages=progress.get("extractedPages"),
                    )
                else:
                    on_progress(state)
            time.sleep(poll_interval)
            continue

        raise RuntimeError(f"未知任务状态：{data.get('state')}（{str(data)[:200]}）")


def download_jsonl_result(result_url: str, timeout_seconds: float) -> dict[str, Any]:
    """下载 JSONL 结果，合并为兼容旧版 envelope 的 dict：

    {"errorCode": 0, "result": {"layoutParsingResults": [...]}}
    """
    httpx = _load_httpx()
    try:
        with httpx.Client(timeout=timeout_seconds) as client:
            response = client.get(result_url)
    except httpx.TimeoutException as error:
        raise RuntimeError(f"下载结果超时：{timeout_seconds} 秒") from error
    except httpx.RequestError as error:
        raise RuntimeError(f"下载结果失败：{error}") from error

    if response.status_code != 200:
        raise RuntimeError(f"下载结果错误（{response.status_code}）：{response.text[:300]}")

    merged: list[Any] = []
    for line in response.text.splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            row = json.loads(line)
        except ValueError as error:
            raise RuntimeError(f"JSONL 行解析失败：{line[:200]}") from error
        page_results = row.get("result", {}).get("layoutParsingResults") if isinstance(row, dict) else None
        if isinstance(page_results, list):
            merged.extend(page_results)

    if not merged:
        raise RuntimeError("结果 JSONL 为空或缺少 layoutParsingResults")

    return {
        "errorCode": 0,
        "errorMsg": "",
        "result": {"layoutParsingResults": merged},
    }


def extract_pages(provider_result: dict[str, Any]) -> list[dict[str, Any]]:
    """按页提取 Markdown（页锚定的唯一权威来源）。

    返回 [{index, markdown, images}]，**数组一项即一页**，index 为该批次内的页序号（从 1 起）。
    批次内的页序号需由调用方按批次的页码区间换算为全局页码。
    """
    raw_result = provider_result.get("result")
    if not isinstance(raw_result, dict):
        raise ValueError("接口返回结构异常：缺少 result 对象")

    layout_results = raw_result.get("layoutParsingResults")
    if not isinstance(layout_results, list) or not layout_results:
        raise ValueError("接口未返回 layoutParsingResults")

    pages: list[dict[str, Any]] = []
    for index, page_result in enumerate(layout_results, start=1):
        if not isinstance(page_result, dict):
            raise ValueError(f"第 {index} 页结构异常")
        markdown = page_result.get("markdown")
        if not isinstance(markdown, dict):
            raise ValueError(f"第 {index} 页缺少 markdown 字段")
        text = markdown.get("text")
        page_images: dict[str, str] = {}
        raw_images = markdown.get("images")
        if isinstance(raw_images, dict):
            page_images = {str(key): str(value) for key, value in raw_images.items()}
        pages.append(
            {
                "index": index,
                "markdown": text if isinstance(text, str) else "",
                "images": page_images,
            }
        )
    return pages


def extract_markdown_and_images(provider_result: dict[str, Any]) -> tuple[str, dict[str, str]]:
    raw_result = provider_result.get("result")
    if not isinstance(raw_result, dict):
        raise ValueError("接口返回结构异常：缺少 result 对象")

    layout_results = raw_result.get("layoutParsingResults")
    if not isinstance(layout_results, list) or not layout_results:
        raise ValueError("接口未返回 layoutParsingResults")

    texts: list[str] = []
    images: dict[str, str] = {}

    for index, page_result in enumerate(layout_results):
        if not isinstance(page_result, dict):
            raise ValueError(f"第 {index + 1} 页结构异常")
        markdown = page_result.get("markdown")
        if not isinstance(markdown, dict):
            raise ValueError(f"第 {index + 1} 页缺少 markdown 字段")
        text = markdown.get("text")
        if isinstance(text, str) and text.strip():
            texts.append(text)
        page_images = markdown.get("images")
        if isinstance(page_images, dict):
            for key, value in page_images.items():
                images[str(key)] = str(value)

    return "\n\n".join(texts), images


def parse_document(
    *,
    file_path: str | None = None,
    file_url: str | None = None,
    file_type: int | None = None,
    visualize: bool = False,
    env_only: bool = False,
) -> dict[str, Any]:
    """官方 v2 Job API 完整流程：提交任务 → 轮询 → 下载 JSONL → 合并 envelope。

    签名与返回结构与旧版保持兼容（envelope.result.result.layoutParsingResults），
    使 convert.py / smoke_test.py 无需改动即可复用。
    env_only=True 时只从进程环境变量读取配置，不读取任何候选 `.env` 文件。
    """
    if bool(file_path) == bool(file_url):
        return _error("INPUT_ERROR", "必须在 file_path 和 file_url 中二选一")

    try:
        runtime = get_runtime_config(env_only=env_only)
    except ValueError as error:
        return _error("CONFIG_ERROR", str(error))

    try:
        if file_path:
            resolved_file_type = file_type if file_type is not None else detect_file_type(file_path)
            if resolved_file_type is None:
                raise ValueError("无法识别文件类型")
        else:
            assert file_url is not None
            try:
                resolved_file_type = file_type if file_type is not None else detect_file_type(file_url)
            except ValueError:
                resolved_file_type = None
            if resolved_file_type is None:
                return _error("INPUT_ERROR", f"不支持的文件类型：{file_url}")
    except (ValueError, OSError) as error:
        return _error("INPUT_ERROR", str(error))

    optional_payload = _build_optional_payload(runtime)

    try:
        job_id = submit_parsing_job(
            api_url=runtime["api_url"],
            access_token=runtime["access_token"],
            model=runtime["model"],
            optional_payload=optional_payload,
            file_path=file_path,
            file_url=file_url,
            timeout_seconds=runtime["timeout_seconds"],
        )
        _log(f"任务已提交，job id: {job_id}，模型: {runtime['model']}")

        def on_progress(state: str, *, total_pages=None, extracted_pages=None) -> None:
            if total_pages is not None and extracted_pages is not None:
                _log(f"任务状态 {state}：总页数 {total_pages}，已提取 {extracted_pages}")
            else:
                _log(f"任务状态 {state} ...")

        summary = poll_parsing_job(
            api_url=runtime["api_url"],
            access_token=runtime["access_token"],
            job_id=job_id,
            timeout_seconds=runtime["timeout_seconds"],
            poll_timeout_seconds=runtime["poll_timeout_seconds"],
            on_progress=on_progress,
        )
        progress = summary.get("extract_progress") or {}
        _log(
            "任务完成："
            f"已提取 {progress.get('extracted_pages')} 页，"
            f"开始 {progress.get('start_time')}，结束 {progress.get('end_time')}"
        )

        provider_result = download_jsonl_result(
            summary["result_url"],
            timeout_seconds=runtime["timeout_seconds"],
        )
        text, _images = extract_markdown_and_images(provider_result)
    except (RuntimeError, ValueError) as error:
        return _error("API_ERROR", str(error))

    return {
        "ok": True,
        "text": text,
        "result": provider_result,
        "error": None,
    }
