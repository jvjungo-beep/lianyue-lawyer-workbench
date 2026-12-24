#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.9"
# dependencies = [
#   "httpx>=0.27.0",
# ]
# ///

"""配置、状态机与 API 连通性自检。

三层检查（2026-09-27 起**默认完全离线**）：
1. 依赖检查（离线：httpx / pypdfium2 是否可导入）
2. 轮询状态机自检（离线 mock，验证 done / failed / 超时三分支，不消耗 API 配额）
3. 真实 API 连通性测试（提交 → 轮询 → JSONL 下载）——**仅** `--api-test` 时执行

**凭据只在第 3 层读取，且只从进程环境变量取**：本套件禁止技能目录内存在真实 `.env`
（发布安全门禁），故自检刻意**不读** `config/.env`；缺失时以「运行环境」措辞报错。
默认路径不读凭据、不发请求，可在任何环境下安全运行。
"""

from __future__ import annotations

import argparse
import importlib.util
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import lib  # noqa: E402
from lib import parse_document  # noqa: E402

DEFAULT_TEST_URL = (
    "https://paddle-model-ecology.bj.bcebos.com/paddlex/imgs/demo_image/"
    "pp_structure_v3_demo.png"
)


def check_dependencies() -> bool:
    """第 1 层：离线依赖检查（只探测模块可导入，不读凭据、不触网）。"""
    missing = [name for name in ("httpx", "pypdfium2")
               if importlib.util.find_spec(name) is None]
    if missing:
        print("依赖缺失：%s（请用 `python scripts/ocr/smoke_test.py ...` 运行，或先安装依赖）"
              % "、".join(missing))
        return False
    print("依赖检查通过（httpx / pypdfium2 可导入）")
    return True


def get_runtime_config() -> dict:
    """第 3 层的配置读取：**只从进程环境变量**取凭据。

    真实 API 测试须显式设置 LEGAL_FACT_EXTERNAL_OCR_AUTHORIZED=1。
    与 `lib.get_runtime_config()` 的差别是**刻意**的：后者按「显式传入 ＞ 进程环境变量 ＞
    `config/.env` ＞ 默认值」取值，会在技能目录内回落到 `.env`；而本套件的发布安全门禁
    拒绝技能目录内存在真实 `.env`（凭据须由运行环境或密钥管理系统注入）。故自检一律
    **不读 `.env`**，缺失即报错并给出注入示例。
    """
    if os.environ.get("LEGAL_FACT_EXTERNAL_OCR_AUTHORIZED") != "1":
        raise ValueError("真实 API 测试须明确授权并设置 LEGAL_FACT_EXTERNAL_OCR_AUTHORIZED=1")
    api_url = os.environ.get("PADDLEOCR_DOC_PARSING_API_URL", "").strip()
    token = os.environ.get("PADDLEOCR_ACCESS_TOKEN", "").strip()
    model = os.environ.get("PADDLEOCR_MODEL", "").strip() or "PaddleOCR-VL-1.6"
    missing = [
        name for name, value in (
            ("PADDLEOCR_DOC_PARSING_API_URL", api_url),
            ("PADDLEOCR_ACCESS_TOKEN", token),
        ) if not value
    ]
    if missing:
        raise ValueError(
            "未配置运行环境变量：%s。请以**进程环境变量**注入（本套件不在技能目录内使用 .env）：\n"
            '  $env:PADDLEOCR_DOC_PARSING_API_URL = '
            '"https://paddleocr.aistudio-app.com/api/v2/ocr/jobs"\n'
            '  $env:PADDLEOCR_ACCESS_TOKEN = "<由密钥管理系统注入>"\n'
            '  $env:PADDLEOCR_MODEL = "PaddleOCR-VL-1.6"（可选）' % "、".join(missing)
        )
    return {
        "api_url": api_url,
        "access_token": token,
        "model": model,
        "timeout_seconds": lib.parse_positive_float(
            os.environ.get("PADDLEOCR_DOC_PARSING_TIMEOUT"), lib.DEFAULT_TIMEOUT_SECONDS
        ),
        "poll_timeout_seconds": lib.parse_positive_float(
            os.environ.get("PADDLEOCR_JOB_POLL_TIMEOUT"), lib.DEFAULT_POLL_TIMEOUT_SECONDS
        ),
    }


def masked_token(token: str) -> str:
    if len(token) <= 12:
        return "***"
    return f"{token[:8]}...{token[-4:]}"


class _FakeResponse:
    def __init__(self, status_code: int, body: dict):
        self.status_code = status_code
        self._body = body

    def json(self) -> dict:
        return self._body


def _build_fake_httpx(states: list[dict]) -> tuple[object, dict]:
    """构造一个按全局计数器推进状态的假 httpx 模块。

    注意：poll_parsing_job 每轮循环都会新建 httpx.Client 实例，
    因此状态计数器必须是模块级（全局）的，不能用 client 实例属性。
    """
    call = {"n": 0}

    class _FakeClient:
        def __init__(self, *args, **kwargs):
            pass

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def get(self, url, headers=None):
            call["n"] += 1
            return _FakeResponse(200, {"data": states[min(call["n"], len(states)) - 1]})

    class _FakeHttpx:
        Client = _FakeClient

    return _FakeHttpx(), call


def run_state_machine_check() -> bool:
    """离线轮询状态机自检：done / failed / 轮询超时 三个分支。不消耗 API 配额。"""
    print("-" * 60)
    print("状态机自检（离线 mock，不消耗配额）")
    ok = True

    # 1) done 分支：pending → running（含进度）→ done
    done_states = [
        {"state": "pending"},
        {"state": "running", "extractProgress": {"totalPages": 2, "extractedPages": 1}},
        {
            "state": "done",
            "extractProgress": {
                "totalPages": 2,
                "extractedPages": 2,
                "startTime": "s",
                "endTime": "e",
            },
            "resultUrl": {"jsonUrl": "https://result/x.jsonl"},
        },
    ]
    fake_httpx, done_call = _build_fake_httpx(done_states)
    original_loader = lib._load_httpx
    lib._load_httpx = lambda: fake_httpx
    try:
        summary = lib.poll_parsing_job(
            api_url="https://paddleocr.aistudio-app.com/api/v2/ocr/jobs",
            access_token="tok",
            job_id="job_done",
            timeout_seconds=30,
            poll_timeout_seconds=60,
            poll_interval=0.01,
        )
        assert summary["state"] == "done", f"done 分支异常：{summary}"
        assert summary["result_url"] == "https://result/x.jsonl"
        assert summary["extract_progress"]["extracted_pages"] == 2
        assert done_call["n"] == 3, f"期望 3 次轮询，实际 {done_call['n']}"
        print(f"  [1/3] done 分支 OK（{done_call['n']} 次轮询，提取进度 2/2 页）")
    except Exception as error:  # noqa: BLE001
        ok = False
        print(f"  [1/3] done 分支失败：{error}")

    # 2) failed 分支：应抛出包含 errorMsg 的 RuntimeError
    failed_states = [{"state": "failed", "errorMsg": "bad file"}]
    fake_httpx2, _ = _build_fake_httpx(failed_states)
    lib._load_httpx = lambda: fake_httpx2
    try:
        lib.poll_parsing_job(
            api_url="https://paddleocr.aistudio-app.com/api/v2/ocr/jobs",
            access_token="tok",
            job_id="job_fail",
            timeout_seconds=30,
            poll_timeout_seconds=60,
            poll_interval=0.01,
        )
        ok = False
        print("  [2/3] failed 分支失败：未抛出异常")
    except RuntimeError as error:
        if "bad file" in str(error):
            print("  [2/3] failed 分支 OK（错误信息透传）")
        else:
            ok = False
            print(f"  [2/3] failed 分支异常：{error}")

    # 3) 轮询超时分支：极小 poll_timeout 应抛出超时 RuntimeError
    pending_states = [{"state": "pending"}]
    fake_httpx3, _ = _build_fake_httpx(pending_states)
    lib._load_httpx = lambda: fake_httpx3
    try:
        lib.poll_parsing_job(
            api_url="https://paddleocr.aistudio-app.com/api/v2/ocr/jobs",
            access_token="tok",
            job_id="job_timeout",
            timeout_seconds=30,
            poll_timeout_seconds=0.2,
            poll_interval=0.05,
        )
        ok = False
        print("  [3/3] 超时分支失败：未抛出异常")
    except RuntimeError as error:
        if "总时限" in str(error):
            print("  [3/3] 超时分支 OK（0.2 秒总时限正确触发）")
        else:
            ok = False
            print(f"  [3/3] 超时分支异常：{error}")
    finally:
        lib._load_httpx = original_loader

    print("状态机自检：通过" if ok else "状态机自检：失败")
    return ok


def main() -> int:
    parser = argparse.ArgumentParser(
        description="PaddleOCR 子技能自检（默认完全离线：不读凭据、不发请求）")
    parser.add_argument("--api-test", action="store_true",
                        help="追加真实 API 连通性测试（唯一读取凭据并消耗配额的路径）")
    parser.add_argument("--test-url", help="真实 API 测试所用文档 URL（仅可与 --api-test 同用）")
    parser.add_argument("--skip-api-test", action="store_true",
                        help="兼容旧写法：等价于默认离线自检（保留以免既有命令失效）")
    parser.add_argument("--skip-state-check", action="store_true", help="跳过离线状态机自检")
    args = parser.parse_args()

    print("=" * 60)
    print("PaddleOCR Skill Smoke Test")
    print("=" * 60)

    if args.test_url and not args.api_test:
        print("--test-url 仅可与 --api-test 同时使用")
        return 1

    offline_ok = True
    if not check_dependencies():
        offline_ok = False
    if not args.skip_state_check and not run_state_machine_check():
        offline_ok = False

    if not args.api_test:
        if not offline_ok:
            print("默认离线自检未通过；未进入 API 测试")
            return 1
        print("默认离线自检通过（未读取凭据、未发起网络请求）")
        if args.skip_api_test:
            print("（--skip-api-test 为兼容旧写法的等价写法，可省略）")
        return 0

    # ---- 以下为唯一读取凭据、唯一发起真实请求的路径 ----
    try:
        runtime = get_runtime_config()
    except ValueError as error:
        print(f"配置错误：{error}")
        return 1

    print("配置检查通过")
    print(f"API URL: {runtime['api_url']}")
    print("credentials configured: true")
    print(f"Model: {runtime['model']}")
    print(f"Timeout: {runtime.get('timeout_seconds', 180)} 秒")
    print(f"Job poll timeout: {runtime.get('poll_timeout_seconds', 900)} 秒")

    test_url = args.test_url or DEFAULT_TEST_URL
    print(f"测试文档: {test_url}")
    # env_only=True：真实 API 测试也只用进程环境变量，不读取任何候选 .env 文件。
    result = parse_document(file_url=test_url, env_only=True)
    if not result.get("ok"):
        error = result.get("error") or {}
        print(f"API 测试失败：{error.get('message', '未知错误')}")
        return 1

    preview = str(result.get("text", "")).replace("\n", " ")[:200]
    if preview:
        print(f"文本预览: {preview}...")
    print("API 测试通过")
    return 0


def _configure_stdio() -> None:
    """2026-09-28 修正：CLI 输出不得依赖终端 locale／代码页。

    此前子进程 stdout 编码由 locale 决定（Windows 中文环境实测管道下为 gbk）：同一份代码在
    不同环境写出**不同字节流**，而调用方（含套件自测）按 utf-8 去码，中文输出在断言里变成替换
    字符；GBK 无法编码的 `⚠ ✓ ✗` 更会直接抛 UnicodeEncodeError，把「环境不支持某字形」读成
    「判据不通过」（退出码语义被污染）。

    现统一宣告 **UTF-8 输出契约**；`errors="replace"` 兜底：即使 reconfigure 不可用，也只是把
    不可编码字形降级为 `?`，绝不升级为异常。

    依赖自持：函数内局部 `import sys`（不要求宿主文件已有模块级 `import sys`），
    故本 helper 不改写宿主的 import 段（降低影响面与偏差面）。
    """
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
