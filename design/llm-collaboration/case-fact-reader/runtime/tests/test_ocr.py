from __future__ import annotations

import argparse
import ast
import contextlib
import io
import json
import os
import re
import subprocess
import sys
import sysconfig
import tempfile
import unittest
from pathlib import Path

SKILL_ROOT = Path(__file__).resolve().parents[1]
OCR_DIR = SKILL_ROOT / "scripts" / "ocr"
sys.path.insert(0, str(SKILL_ROOT))
sys.path.insert(0, str(OCR_DIR))

import convert  # noqa: E402
import lib  # noqa: E402
import smoke_test  # noqa: E402

KEPT_SCRIPTS = (
    "lib.py",
    "convert.py",
    "smoke_test.py",
    "split_pdf.py",
    "normalize_ocr.py",
    "carrier_markdown.py",
    "cross_check.py",
    "postcheck.py",
    "consensus_fix.py",
    "page_index.py",
    "high_dpi_crop.py",
)
CLI_SCRIPTS = tuple(name for name in KEPT_SCRIPTS if name not in {"lib.py", "carrier_markdown.py"})
ISOLATED_ORPHAN_SCRIPTS = (
    "layout_caller.py",
    "migrate_archive.py",
    "optimize_file.py",
    "build_lexicon.py",
    "check_corrections.py",
    "rebuild_paged.py",
)
LOCAL_IMPORT_ROOTS = {
    "lib",
    "carrier_markdown",
    "normalize_ocr",
    "cross_check",
    "split_pdf",
    "postcheck",
    "consensus_fix",
}
OPTIONAL_THIRD_PARTY = {"httpx", "pypdfium2", "PIL"}


def _is_under(path: str, root: str) -> bool:
    return path == root or path.startswith(root + os.sep)


def _stdlib_module_names() -> set[str]:
    names = getattr(sys, "stdlib_module_names", None)
    if names is not None:
        return set(names)
    names = set(sys.builtin_module_names)
    paths = sysconfig.get_paths()
    excluded = {
        os.path.realpath(paths[key])
        for key in ("purelib", "platlib")
        if paths.get(key)
    }

    def is_excluded(path: str) -> bool:
        real = os.path.realpath(path)
        return (os.path.basename(real) in {"site-packages", "dist-packages"}
                or any(_is_under(real, root) for root in excluded))

    def add_entry(entry: str) -> None:
        stem = entry.split(".", 1)[0]
        if stem and stem != "__init__" and not stem.startswith("."):
            names.add(stem)

    roots: list[str] = []
    for key in ("stdlib", "platstdlib"):
        value = paths.get(key)
        if value and value not in roots:
            roots.append(value)
    for root in roots:
        if not os.path.isdir(root) or is_excluded(root):
            continue
        for entry in os.listdir(root):
            full = os.path.join(root, entry)
            if is_excluded(full):
                continue
            if entry.endswith(".py"):
                add_entry(entry)
            elif os.path.isdir(full):
                if entry == "lib-dynload":
                    for child in os.listdir(full):
                        if child.endswith((".so", ".pyd")):
                            add_entry(child)
                elif os.path.isfile(os.path.join(full, "__init__.py")):
                    names.add(entry)
            elif os.path.isfile(full) and entry.endswith((".so", ".pyd")):
                add_entry(entry)
    return names


def clean_env() -> dict[str, str]:
    """子进程环境：移除全部外部 OCR／案件变量，不带入任何真实配置。"""
    env = {
        key: value
        for key, value in os.environ.items()
        if not key.startswith(("PADDLEOCR_", "LEGAL_FACT_"))
    }
    env["PYTHONUTF8"] = "1"
    return env


class _FakeTimeout(Exception):
    pass


class _FakeRequestError(Exception):
    pass


class _FakeResponse:
    def __init__(self, status_code: int = 200, payload=None, text: str = ""):
        self.status_code = status_code
        self._payload = payload
        self.text = text

    def json(self):
        if self._payload is None:
            raise ValueError("响应不是 JSON")
        return self._payload


class _FakeClient:
    def __init__(self, handler):
        self._handler = handler

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False

    def post(self, url, **kwargs):
        return self._handler("POST", url, kwargs)

    def get(self, url, **kwargs):
        return self._handler("GET", url, kwargs)


class _FakeHttpx:
    TimeoutException = _FakeTimeout
    RequestError = _FakeRequestError

    def __init__(self, handler):
        self._handler = handler

    def Client(self, *args, **kwargs):
        return _FakeClient(self._handler)


def _top_level_import_roots(path: Path) -> set[str]:
    tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
    roots: set[str] = set()

    def visit(nodes) -> None:
        for node in nodes:
            if isinstance(node, ast.Import):
                roots.update(alias.name.split(".")[0] for alias in node.names)
            elif isinstance(node, ast.ImportFrom):
                if node.level == 0 and node.module:
                    roots.add(node.module.split(".")[0])
            elif isinstance(node, ast.Try):
                visit(node.body)

    visit(tree.body)
    return roots


class OcrTestBase(unittest.TestCase):
    def setUp(self) -> None:
        self._saved_env = {
            key: value
            for key, value in os.environ.items()
            if key.startswith(("PADDLEOCR_", "LEGAL_FACT_"))
        }
        for key in self._saved_env:
            os.environ.pop(key, None)
        self.tmpdir = tempfile.TemporaryDirectory(prefix="lcfc-ocr-含空格 ")
        self.tmp = Path(self.tmpdir.name)
        self.addCleanup(self.tmpdir.cleanup)

    def tearDown(self) -> None:
        for key in [k for k in os.environ if k.startswith(("PADDLEOCR_", "LEGAL_FACT_"))]:
            os.environ.pop(key, None)
        os.environ.update(self._saved_env)

    def _patch_attr(self, target, name: str, value) -> None:
        original = getattr(target, name)
        setattr(target, name, value)
        self.addCleanup(setattr, target, name, original)

    def _prevent_env_file_reads(self) -> None:
        """测试中禁止读取任何候选 .env 凭据文件。"""
        self._patch_attr(lib, "load_env_file", lambda: {})
        self._patch_attr(convert, "load_env_file", lambda: {})

    def _runtime(self, **overrides) -> dict:
        runtime = {
            "api_url": "https://api.invalid/api/v2/ocr/jobs",
            "access_token": "dummy-not-real-token",
            "model": "PaddleOCR-VL-1.6",
            "doc_orientation": False,
            "doc_unwarp": False,
            "chart_recognition": False,
            "timeout_seconds": 30,
            "poll_timeout_seconds": 60,
            "batch_pages": 100,
            "max_file_mb": 40.0,
            "log_level": "low",
            "page_anchors": True,
            "normalize": "rules+lexicon",
            "crosscheck": "on",
            "postcheck": "on",
            "consensus": "off",
        }
        runtime.update(overrides)
        return runtime

    def _page_envelope(self, text: str) -> dict:
        return {
            "ok": True,
            "text": text,
            "error": None,
            "result": {
                "errorCode": 0,
                "result": {
                    "layoutParsingResults": [
                        {"markdown": {"text": text, "images": {}}}
                    ]
                },
            },
        }

    def _run_main(self, argv: list[str]) -> tuple[int, str, str]:
        original_argv = sys.argv
        sys.argv = argv
        stdout = io.StringIO()
        stderr = io.StringIO()
        try:
            with contextlib.redirect_stdout(stdout), contextlib.redirect_stderr(stderr):
                code = convert.main()
        finally:
            sys.argv = original_argv
        return code, stdout.getvalue(), stderr.getvalue()


class OcrDependencyClosureTests(unittest.TestCase):
    def test_kept_scripts_present_and_isolated_orphans_removed(self) -> None:
        for name in KEPT_SCRIPTS:
            self.assertTrue((OCR_DIR / name).is_file(), name)
        self.assertTrue((OCR_DIR / "requirements.txt").is_file())
        self.assertTrue((OCR_DIR / "references" / "lexicon.tsv").is_file())
        self.assertTrue((OCR_DIR / "references" / "field_names.txt").is_file())
        for name in ISOLATED_ORPHAN_SCRIPTS:
            self.assertFalse((OCR_DIR / name).exists(), name)

    def test_module_level_imports_are_stdlib_or_local_only(self) -> None:
        allowed = _stdlib_module_names() | LOCAL_IMPORT_ROOTS | {"__future__"}
        for name in KEPT_SCRIPTS:
            with self.subTest(script=name):
                roots = _top_level_import_roots(OCR_DIR / name)
                self.assertEqual(
                    roots - allowed,
                    set(),
                    f"{name} 顶层不得直接导入第三方依赖：{sorted(roots - allowed)}",
                )
                self.assertEqual(
                    roots & OPTIONAL_THIRD_PARTY,
                    set(),
                    f"{name} 的可选依赖必须懒加载：{sorted(roots & OPTIONAL_THIRD_PARTY)}",
                )

    def test_documented_commands_point_to_existing_scripts(self) -> None:
        documents = [
            SKILL_ROOT / "references" / "ocr-workflow.md",
            SKILL_ROOT / "workflow.md",
            OCR_DIR / "references" / "output_schema.md",
        ]
        referenced: set[str] = set()
        for document in documents:
            text = document.read_text(encoding="utf-8")
            found = set(re.findall(r"scripts/ocr/([A-Za-z0-9_]+\.py)", text))
            referenced.update(found)
            for name in found:
                with self.subTest(document=document.name, script=name):
                    self.assertTrue((OCR_DIR / name).is_file(), f"{document.name} 引用不存在脚本 {name}")
        for required in (
            "convert.py",
            "lib.py",
            "smoke_test.py",
            "page_index.py",
            "postcheck.py",
            "cross_check.py",
            "high_dpi_crop.py",
        ):
            self.assertIn(required, referenced)

    def test_cli_help_runs_offline_without_credentials(self) -> None:
        env = clean_env()
        for name in CLI_SCRIPTS:
            with self.subTest(script=name):
                result = subprocess.run(
                    [sys.executable, str(OCR_DIR / name), "--help"],
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    env=env,
                    timeout=60,
                )
                combined = result.stdout + result.stderr
                self.assertEqual(result.returncode, 0, combined)
                self.assertNotIn("Traceback", combined)

    def test_import_convert_does_not_add_or_rewrite_pythonioencoding(self) -> None:
        base_env = clean_env()
        base_env.pop("PYTHONIOENCODING", None)
        base_env.pop("PYTHONUTF8", None)
        script = (
            "import json, os, sys\n"
            "sys.path.insert(0, sys.argv[1])\n"
            "import convert\n"
            "print(json.dumps({"
            "'present': 'PYTHONIOENCODING' in os.environ, "
            "'value': os.environ.get('PYTHONIOENCODING')"
            "}))\n"
        )
        for preset in (None, "latin-1"):
            with self.subTest(preset=preset):
                env = dict(base_env)
                if preset is None:
                    env.pop("PYTHONIOENCODING", None)
                else:
                    env["PYTHONIOENCODING"] = preset
                result = subprocess.run(
                    [sys.executable, "-c", script, str(OCR_DIR)],
                    capture_output=True,
                    text=True,
                    encoding="utf-8",
                    env=env,
                    timeout=60,
                )
                self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
                payload = json.loads(result.stdout.strip())
                if preset is None:
                    self.assertFalse(payload["present"], payload)
                    self.assertIsNone(payload["value"])
                else:
                    self.assertTrue(payload["present"], payload)
                    self.assertEqual(payload["value"], preset)

    def test_convert_help_keeps_utf8_cli_output_without_env_override(self) -> None:
        env = clean_env()
        env.pop("PYTHONIOENCODING", None)
        env.pop("PYTHONUTF8", None)
        result = subprocess.run(
            [sys.executable, str(OCR_DIR / "convert.py"), "--help"],
            capture_output=True,
            env=env,
            timeout=60,
        )
        stderr = result.stderr.decode("utf-8", errors="replace")
        self.assertEqual(result.returncode, 0, stderr)
        stdout = result.stdout.decode("utf-8")
        self.assertIn("usage:", stdout)
        self.assertIn("法律", stdout)
        self.assertNotIn("Traceback", stdout + stderr)


class OcrLibTests(OcrTestBase):
    def test_external_ocr_requires_authorization_before_files_or_network(self) -> None:
        calls = {"load": 0, "httpx": 0}

        def forbidden_load():
            calls["load"] += 1
            raise AssertionError("未授权时不应读取任何候选配置文件")

        def forbidden_httpx():
            calls["httpx"] += 1
            raise AssertionError("未授权时不应加载 httpx 或发起网络请求")

        self._patch_attr(lib, "load_env_file", forbidden_load)
        self._patch_attr(lib, "_load_httpx", forbidden_httpx)

        with self.assertRaisesRegex(ValueError, "明确授权"):
            lib.get_runtime_config()
        with self.assertRaisesRegex(ValueError, "明确授权"):
            lib.get_runtime_config(env_only=True)
        with self.assertRaisesRegex(ValueError, "明确授权"):
            smoke_test.get_runtime_config()

        result = lib.parse_document(file_path=str(self.tmp / "不存在的扫描件.pdf"))
        self.assertFalse(result["ok"])
        self.assertEqual(result["error"]["code"], "CONFIG_ERROR")
        self.assertIn("明确授权", result["error"]["message"])

        os.environ["LEGAL_FACT_EXTERNAL_OCR_AUTHORIZED"] = "0"
        with self.assertRaisesRegex(ValueError, "明确授权"):
            lib.get_runtime_config()
        self.assertEqual(calls, {"load": 0, "httpx": 0})

    def test_runtime_config_env_only_skips_candidate_files(self) -> None:
        calls = {"load": 0}

        def load_called():
            calls["load"] += 1
            return {
                "PADDLEOCR_DOC_PARSING_API_URL": "https://file.invalid/jobs",
                "PADDLEOCR_ACCESS_TOKEN": "file-token",
                "PADDLEOCR_DOC_PARSING_TIMEOUT": "9",
            }

        self._patch_attr(lib, "load_env_file", load_called)
        os.environ["LEGAL_FACT_EXTERNAL_OCR_AUTHORIZED"] = "1"
        os.environ["PADDLEOCR_DOC_PARSING_API_URL"] = "https://env.invalid/jobs"
        os.environ["PADDLEOCR_ACCESS_TOKEN"] = "env-token"
        os.environ["PADDLEOCR_DOC_PARSING_TIMEOUT"] = "7"
        os.environ["PADDLEOCR_JOB_POLL_TIMEOUT"] = "11"

        runtime = lib.get_runtime_config(env_only=True)
        self.assertEqual(calls["load"], 0)
        self.assertEqual(runtime["api_url"], "https://env.invalid/jobs")
        self.assertEqual(runtime["access_token"], "env-token")
        self.assertEqual(runtime["timeout_seconds"], 7.0)
        self.assertEqual(runtime["poll_timeout_seconds"], 11.0)

        # 默认模式仍按“文件 + 进程环境”合并，进程环境优先。
        os.environ.pop("PADDLEOCR_ACCESS_TOKEN")
        os.environ.pop("PADDLEOCR_DOC_PARSING_TIMEOUT")
        merged = lib.get_runtime_config()
        self.assertEqual(calls["load"], 1)
        self.assertEqual(merged["api_url"], "https://env.invalid/jobs")
        self.assertEqual(merged["access_token"], "file-token")
        self.assertEqual(merged["timeout_seconds"], 9.0)

    def test_runtime_config_rejects_insecure_or_invalid_values(self) -> None:
        self.assertEqual(
            lib.normalize_api_url("http://localhost:8080/ocr"),
            "http://localhost:8080/ocr",
        )
        self.assertEqual(
            lib.normalize_api_url("http://127.0.0.1:8080/ocr"),
            "http://127.0.0.1:8080/ocr",
        )
        with self.assertRaisesRegex(ValueError, "仅允许 localhost"):
            lib.normalize_api_url("http://example.invalid/ocr")
        self._patch_attr(lib, "load_env_file", lambda: {})
        os.environ["LEGAL_FACT_EXTERNAL_OCR_AUTHORIZED"] = "1"
        os.environ["PADDLEOCR_DOC_PARSING_API_URL"] = "https://api.invalid/jobs"
        os.environ["PADDLEOCR_ACCESS_TOKEN"] = "dummy"
        os.environ["PADDLEOCR_DOC_PARSING_TIMEOUT"] = "abc"
        with self.assertRaisesRegex(ValueError, "数字配置无效"):
            lib.get_runtime_config(env_only=True)

    def test_archive_root_requires_valid_case_and_rejects_skill_directory(self) -> None:
        self._patch_attr(lib, "load_env_file", lambda: {})
        case = self.tmp / "案件 目录"
        case.mkdir()
        (case / "案件信息.json").write_text('{"case_id": "C1"}', encoding="utf-8")

        os.environ["LEGAL_FACT_CASE_ROOT"] = str(case)
        self.assertEqual(lib.get_archive_root(), case.resolve() / "artifacts" / "ocr-archive")

        invalid = self.tmp / "not-a-case"
        invalid.mkdir()
        os.environ["LEGAL_FACT_CASE_ROOT"] = str(invalid)
        with self.assertRaisesRegex(ValueError, "不是有效案件目录"):
            lib.get_archive_root()

        os.environ.pop("LEGAL_FACT_CASE_ROOT", None)
        with self.assertRaisesRegex(ValueError, "未指定案件目录"):
            lib.get_archive_root()

        os.environ["LEGAL_FACT_CASE_ROOT"] = str(case)
        os.environ["PADDLEOCR_ARCHIVE_ROOT"] = str(SKILL_ROOT / "scripts" / "archive")
        with self.assertRaisesRegex(ValueError, "不得位于技能"):
            lib.get_archive_root()

        external = self.tmp / "external-archive"
        os.environ["PADDLEOCR_ARCHIVE_ROOT"] = str(external)
        self.assertEqual(lib.get_archive_root(), external)

        os.environ.pop("PADDLEOCR_ARCHIVE_ROOT", None)
        os.environ.pop("LEGAL_FACT_CASE_ROOT", None)
        nested = case / "输入案件事实-20260101" / "input" / "原件" / "扫描 件.png"
        nested.parent.mkdir(parents=True)
        nested.write_bytes(b"fake-image")
        self.assertEqual(convert.resolve_archive_root(nested), case.resolve() / "artifacts" / "ocr-archive")

        outside = self.tmp / "outside.png"
        outside.write_bytes(b"fake-image")
        with self.assertRaisesRegex(ValueError, "未指定案件目录"):
            convert.resolve_archive_root(outside)

    def test_parse_document_done_submit_poll_download_flow(self) -> None:
        self._prevent_env_file_reads()
        os.environ["LEGAL_FACT_EXTERNAL_OCR_AUTHORIZED"] = "1"
        os.environ["PADDLEOCR_DOC_PARSING_API_URL"] = "https://api.invalid/jobs"
        os.environ["PADDLEOCR_ACCESS_TOKEN"] = "dummy-token"
        image = self.tmp / "扫描 件.png"
        image.write_bytes(b"fake-image")

        states = [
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
                "resultUrl": {"jsonUrl": "https://result.invalid/result.jsonl"},
            },
        ]
        poll_calls = {"n": 0}
        jsonl_text = "\n".join(
            [
                json.dumps(
                    {
                        "result": {
                            "layoutParsingResults": [
                                {
                                    "markdown": {
                                        "text": "第一页 合同",
                                        "images": {"img/1.png": "data:image/png;base64,AAA"},
                                    }
                                }
                            ]
                        }
                    },
                    ensure_ascii=False,
                ),
                json.dumps(
                    {
                        "result": {
                            "layoutParsingResults": [
                                {"markdown": {"text": "第二页 金额", "images": {}}}
                            ]
                        }
                    },
                    ensure_ascii=False,
                ),
            ]
        )

        def handler(method: str, url: str, kwargs: dict):
            if method == "POST":
                self.assertEqual(url, "https://api.invalid/jobs")
                self.assertEqual(kwargs["headers"]["Authorization"], "bearer dummy-token")
                self.assertIn("file", kwargs["files"])
                return _FakeResponse(200, {"data": {"jobId": "job-1"}})
            if url == "https://api.invalid/jobs/job-1":
                state = states[min(poll_calls["n"], len(states) - 1)]
                poll_calls["n"] += 1
                return _FakeResponse(200, {"data": state})
            if url == "https://result.invalid/result.jsonl":
                return _FakeResponse(200, None, jsonl_text)
            self.fail(f"未预期的请求：{method} {url}")

        self._patch_attr(lib, "_load_httpx", lambda: _FakeHttpx(handler))
        result = lib.parse_document(file_path=str(image))

        self.assertTrue(result["ok"], result)
        self.assertEqual(result["text"], "第一页 合同\n\n第二页 金额")
        self.assertEqual(poll_calls["n"], 3)
        pages = lib.extract_pages(result["result"])
        self.assertEqual([page["index"] for page in pages], [1, 2])
        self.assertEqual(pages[0]["markdown"], "第一页 合同")
        self.assertEqual(pages[0]["images"], {"img/1.png": "data:image/png;base64,AAA"})

    def test_parse_document_maps_failed_and_timeout_branches_to_errors(self) -> None:
        self._prevent_env_file_reads()
        os.environ["LEGAL_FACT_EXTERNAL_OCR_AUTHORIZED"] = "1"
        os.environ["PADDLEOCR_DOC_PARSING_API_URL"] = "https://api.invalid/jobs"
        os.environ["PADDLEOCR_ACCESS_TOKEN"] = "dummy-token"
        image = self.tmp / "scan.png"
        image.write_bytes(b"fake-image")

        # failed 分支
        def failed_handler(method: str, url: str, kwargs: dict):
            if method == "POST":
                return _FakeResponse(200, {"data": {"jobId": "job-fail"}})
            return _FakeResponse(
                200, {"data": {"state": "failed", "errorMsg": "bad file"}}
            )

        self._patch_attr(lib, "_load_httpx", lambda: _FakeHttpx(failed_handler))
        failed = lib.parse_document(file_path=str(image))
        self.assertFalse(failed["ok"])
        self.assertEqual(failed["error"]["code"], "API_ERROR")
        self.assertIn("bad file", failed["error"]["message"])

        # 提交超时
        def submit_timeout_handler(method: str, url: str, kwargs: dict):
            raise _FakeTimeout()

        self._patch_attr(lib, "_load_httpx", lambda: _FakeHttpx(submit_timeout_handler))
        submit_timeout = lib.parse_document(file_path=str(image))
        self.assertFalse(submit_timeout["ok"])
        self.assertEqual(submit_timeout["error"]["code"], "API_ERROR")
        self.assertIn("提交任务超时", submit_timeout["error"]["message"])

        # 下载超时
        def download_timeout_handler(method: str, url: str, kwargs: dict):
            if method == "POST":
                return _FakeResponse(200, {"data": {"jobId": "job-download"}})
            if url.endswith("/job-download"):
                return _FakeResponse(
                    200,
                    {
                        "data": {
                            "state": "done",
                            "resultUrl": {"jsonUrl": "https://result.invalid/x.jsonl"},
                        }
                    },
                )
            raise _FakeTimeout()

        self._patch_attr(lib, "_load_httpx", lambda: _FakeHttpx(download_timeout_handler))
        download_timeout = lib.parse_document(file_path=str(image))
        self.assertFalse(download_timeout["ok"])
        self.assertEqual(download_timeout["error"]["code"], "API_ERROR")
        self.assertIn("下载结果超时", download_timeout["error"]["message"])

    def test_poll_timeout_branch_raises_total_deadline_error(self) -> None:
        def pending_handler(method: str, url: str, kwargs: dict):
            return _FakeResponse(200, {"data": {"state": "pending"}})

        self._patch_attr(lib, "_load_httpx", lambda: _FakeHttpx(pending_handler))
        with self.assertRaisesRegex(RuntimeError, "总时限"):
            lib.poll_parsing_job(
                api_url="https://api.invalid/jobs",
                access_token="dummy",
                job_id="job-timeout",
                timeout_seconds=30,
                poll_timeout_seconds=0.05,
                poll_interval=0.01,
            )


class OcrConversionTests(OcrTestBase):
    def _write_case(self, name: str = "案件 目录") -> Path:
        case = self.tmp / name
        case.mkdir(parents=True, exist_ok=True)
        (case / "案件信息.json").write_text('{"case_id": "C1"}', encoding="utf-8")
        return case

    def test_convert_main_rejects_invalid_archive_path_with_clean_exit(self) -> None:
        self._prevent_env_file_reads()
        image = self.tmp / "scan.png"
        image.write_bytes(b"fake-image")
        output = self.tmp / "raw.md"
        calls = {"parse": 0}

        def forbidden_parse(*args, **kwargs):
            calls["parse"] += 1
            raise AssertionError("归档路径不合法时不应调用外部 OCR")

        self._patch_attr(convert, "get_runtime_config", lambda: self._runtime())
        self._patch_attr(convert, "parse_document", forbidden_parse)

        code, stdout, stderr = self._run_main(
            ["convert.py", str(image), "--output", str(output)]
        )
        self.assertEqual(code, 3)
        self.assertIn("归档路径错误", stderr)
        self.assertNotIn("Traceback", stdout + stderr)
        self.assertEqual(calls["parse"], 0)
        self.assertFalse(output.exists())

        os.environ["PADDLEOCR_ARCHIVE_ROOT"] = str(SKILL_ROOT / "scripts" / "archive")
        code, stdout, stderr = self._run_main(
            ["convert.py", str(image), "--output", str(output)]
        )
        self.assertEqual(code, 3)
        self.assertIn("归档路径错误", stderr)
        self.assertIn("不得位于技能", stderr)
        self.assertNotIn("Traceback", stdout + stderr)
        self.assertEqual(calls["parse"], 0)
        self.assertFalse(output.exists())

    def test_convert_main_rejects_invalid_output_extension_as_usage_error(self) -> None:
        def forbidden_config():
            raise AssertionError("输入校验应在读取运行配置之前完成")

        image = self.tmp / "scan.png"
        image.write_bytes(b"fake-image")
        self._patch_attr(convert, "get_runtime_config", forbidden_config)
        code, stdout, stderr = self._run_main(
            ["convert.py", str(image), "--output", str(self.tmp / "out.txt")]
        )
        self.assertEqual(code, 2)
        self.assertIn("输入错误", stderr)
        self.assertIn("输出必须是 .md", stderr)
        self.assertNotIn("Traceback", stdout + stderr)

    def test_convert_offline_pipeline_writes_case_local_archive(self) -> None:
        self._prevent_env_file_reads()
        os.environ.pop("LEGAL_FACT_CASE_ROOT", None)
        os.environ.pop("PADDLEOCR_ARCHIVE_ROOT", None)
        case = self._write_case()
        original = case / "输入案件事实-20260101" / "input" / "原件" / "扫描 件.png"
        original.parent.mkdir(parents=True)
        original.write_bytes(b"fake-image")
        output = self.tmp / "产物 目录" / "原始OCR.md"
        text = "第一页 合同 金额 100.00 元"
        parsed: list[str] = []

        def fake_parse(*, file_path=None, file_url=None, file_type=None, visualize=False, env_only=False):
            parsed.append(str(file_path))
            return self._page_envelope(text)

        self._patch_attr(convert, "get_runtime_config", lambda: self._runtime())
        self._patch_attr(convert, "parse_document", fake_parse)
        code, stdout, stderr = self._run_main(
            ["convert.py", str(original), "--output", str(output)]
        )
        self.assertEqual(code, 0, stdout + stderr)
        self.assertNotIn("Traceback", stdout + stderr)
        self.assertEqual(parsed, [str(original.resolve())])
        self.assertTrue(output.is_file())
        markdown = output.read_text(encoding="utf-8")
        self.assertIn("<!-- ===== PDF页序 P1 ===== -->", markdown)
        self.assertIn(text, markdown)

        siblings = {path.name for path in output.parent.iterdir()}
        self.assertIn("原始OCR.normalized.md", siblings)
        self.assertIn("_corrections.json", siblings)
        self.assertIn("_corrections.md", siblings)
        self.assertIn("_crosscheck.json", siblings)
        self.assertIn("_crosscheck.md", siblings)
        self.assertIn("_postcheck.json", siblings)
        self.assertIn("_postcheck.md", siblings)
        self.assertFalse(any(name.startswith("paddleocr_convert_") for name in siblings))

        archive_root = case / "artifacts" / "ocr-archive"
        archives = sorted(path for path in archive_root.iterdir() if path.is_dir())
        self.assertEqual(len(archives), 1)
        archive = archives[0]
        self.assertTrue(archive.name.endswith("_扫描_件"), archive.name)
        self.assertTrue((archive / "input" / "扫描 件.png").is_file())
        self.assertTrue((archive / "output" / "result.md").is_file())
        self.assertTrue((archive / "output" / "result.json").is_file())
        batch_files = sorted((archive / "batches").glob("batch_001_*.json"))
        self.assertEqual(len(batch_files), 1)
        metadata = json.loads((archive / "metadata.json").read_text(encoding="utf-8"))
        self.assertEqual(metadata["pages_extracted"], 1)
        self.assertTrue(metadata["page_anchors"])
        result_json = json.loads(
            (archive / "output" / "result.json").read_text(encoding="utf-8")
        )
        self.assertTrue(result_json["ok"])
        self.assertIn(text, result_json["text"])

    def test_convert_no_archive_needs_no_case_context(self) -> None:
        self._prevent_env_file_reads()
        image = self.tmp / "outside" / "scan.png"
        image.parent.mkdir(parents=True)
        image.write_bytes(b"fake-image")
        output = self.tmp / "no-archive" / "raw.md"
        self._patch_attr(convert, "get_runtime_config", lambda: self._runtime())
        self._patch_attr(
            convert, "parse_document", lambda **kwargs: self._page_envelope("第一页 文本")
        )
        code, stdout, stderr = self._run_main(
            ["convert.py", str(image), "--output", str(output), "--no-archive"]
        )
        self.assertEqual(code, 0, stdout + stderr)
        self.assertNotIn("Traceback", stdout + stderr)
        self.assertEqual(output.read_text(encoding="utf-8").count("第一页 文本"), 1)
        self.assertFalse(any(self.tmp.rglob("ocr-archive")))

    def test_convert_failure_writes_failure_archive_and_returns_non_zero(self) -> None:
        self._prevent_env_file_reads()
        case = self._write_case()
        original = case / "input" / "原件" / "scan.png"
        original.parent.mkdir(parents=True)
        original.write_bytes(b"fake-image")
        output = self.tmp / "raw.md"
        failed_envelope = {
            "ok": False,
            "text": "",
            "result": None,
            "error": {"code": "API_ERROR", "message": "任务失败：bad file"},
        }
        self._patch_attr(convert, "get_runtime_config", lambda: self._runtime())
        self._patch_attr(convert, "parse_document", lambda **kwargs: failed_envelope)
        code, stdout, stderr = self._run_main(
            ["convert.py", str(original), "--output", str(output)]
        )
        self.assertEqual(code, 1)
        self.assertIn("转换失败", stderr)
        self.assertNotIn("Traceback", stdout + stderr)
        self.assertFalse(output.exists())
        archive_root = case / "artifacts" / "ocr-archive"
        archives = sorted(path for path in archive_root.iterdir() if path.is_dir())
        self.assertEqual(len(archives), 1)
        archive = archives[0]
        self.assertTrue(archive.name.endswith("_失败"), archive.name)
        error_payload = json.loads((archive / "error.json").read_text(encoding="utf-8"))
        self.assertFalse(error_payload["ok"])
        self.assertIn("bad file", error_payload["error"]["message"])
        self.assertTrue((archive / "metadata.json").is_file())
        self.assertFalse((archive / "output" / "result.json").exists())

    def test_consensus_ledger_names_in_batch_mode_do_not_collide(self) -> None:
        self._prevent_env_file_reads()
        outdir = self.tmp / "consensus"
        outdir.mkdir()
        markdown = outdir / "材料A.md"
        markdown.write_text(
            "<!-- ===== PDF页序 P1 ===== -->\n正文 第一页\n", encoding="utf-8"
        )
        args = argparse.Namespace(no_consensus=False, consensus=True)
        runtime = self._runtime(consensus="on")
        result = convert.run_consensus_if_enabled(
            args, markdown, runtime, batch_mode=True
        )
        self.assertIsNotNone(result)
        self.assertTrue(result["ok"], result)
        self.assertEqual(Path(result["consensus_json"]).name, "材料A_consensus.json")
        self.assertEqual(Path(result["consensus_report"]).name, "材料A_consensus.md")
        self.assertTrue(Path(result["consensus_json"]).is_file())
        self.assertTrue(Path(result["consensus_report"]).is_file())


class OcrSmokeTestTests(OcrTestBase):
    def test_smoke_dependency_check_reports_missing_dependency(self) -> None:
        real_find_spec = smoke_test.importlib.util.find_spec

        def fake_find_spec(name: str):
            if name == "httpx":
                return None
            return real_find_spec(name)

        self._patch_attr(smoke_test.importlib.util, "find_spec", fake_find_spec)
        stdout = io.StringIO()
        with contextlib.redirect_stdout(stdout):
            ok = smoke_test.check_dependencies()
        self.assertFalse(ok)
        output = stdout.getvalue()
        self.assertIn("依赖缺失", output)
        self.assertIn("httpx", output)

    def test_smoke_cli_is_offline_and_api_test_requires_authorization(self) -> None:
        env = clean_env()
        sentinel = self.tmp / "sentinel.env"
        sentinel.write_text("SENTINEL=1\n", encoding="utf-8")
        env["PADDLEOCR_ENV_FILE"] = str(sentinel)

        offline = subprocess.run(
            [sys.executable, str(OCR_DIR / "smoke_test.py")],
            capture_output=True,
            text=True,
            encoding="utf-8",
            env=env,
            timeout=60,
        )
        combined = offline.stdout + offline.stderr
        self.assertEqual(offline.returncode, 0, combined)
        self.assertIn("依赖检查通过", offline.stdout)
        self.assertIn("done 分支 OK", offline.stdout)
        self.assertIn("failed 分支 OK", offline.stdout)
        self.assertIn("超时分支 OK", offline.stdout)
        self.assertIn("未读取凭据、未发起网络请求", offline.stdout)

        api_env = dict(env)
        api_env["PADDLEOCR_DOC_PARSING_API_URL"] = "https://api.invalid/jobs"
        api_env["PADDLEOCR_ACCESS_TOKEN"] = "dummy-token"
        api_env.pop("LEGAL_FACT_EXTERNAL_OCR_AUTHORIZED", None)
        blocked = subprocess.run(
            [
                sys.executable,
                str(OCR_DIR / "smoke_test.py"),
                "--api-test",
                "--skip-state-check",
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
            env=api_env,
            timeout=60,
        )
        blocked_output = blocked.stdout + blocked.stderr
        self.assertEqual(blocked.returncode, 1, blocked_output)
        self.assertIn("明确授权", blocked.stdout)
        self.assertNotIn("API 测试通过", blocked.stdout)
        self.assertNotIn("Traceback", blocked_output)

    def test_convert_cli_requires_authorization_before_writing(self) -> None:
        case = self.tmp / "case"
        case.mkdir()
        (case / "案件信息.json").write_text('{"case_id": "C1"}', encoding="utf-8")
        original = case / "input" / "原件" / "scan.png"
        original.parent.mkdir(parents=True)
        original.write_bytes(b"fake-image")
        output = self.tmp / "raw.md"
        env = clean_env()
        env["LEGAL_FACT_CASE_ROOT"] = str(case)
        env.pop("LEGAL_FACT_EXTERNAL_OCR_AUTHORIZED", None)
        result = subprocess.run(
            [
                sys.executable,
                str(OCR_DIR / "convert.py"),
                str(original),
                "--output",
                str(output),
            ],
            capture_output=True,
            text=True,
            encoding="utf-8",
            env=env,
            timeout=60,
        )
        combined = result.stdout + result.stderr
        self.assertEqual(result.returncode, 3, combined)
        self.assertIn("明确授权", result.stderr)
        self.assertNotIn("Traceback", combined)
        self.assertFalse(output.exists())
        self.assertFalse((case / "artifacts").exists())


if __name__ == "__main__":
    unittest.main()
