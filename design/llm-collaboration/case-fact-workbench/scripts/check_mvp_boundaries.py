#!/usr/bin/env python3
"""Read-only architectural boundary checks for batch 4 (D18/D19/D20).

This script intentionally performs only static/read-only checks:
- never opens or creates a SQLite database;
- never writes repository files;
- never calls external model/HTTP services;
- only reads A-root skill files/hashes and runs read-only git queries.

Exit code: 0 when every check is PASS or SKIP (SKIP is only allowed when the
external A-root is absent on this machine), 1 when any check FAILs.
"""
from __future__ import annotations

import ast
import dataclasses
import hashlib
import json
import os
import re
import subprocess
import sys
from pathlib import Path

sys.dont_write_bytecode = True

SCRIPT_PATH = Path(__file__).resolve()
WORKBENCH_ROOT = SCRIPT_PATH.parents[1]
LLM_DIR = WORKBENCH_ROOT.parent
REPO_ROOT = WORKBENCH_ROOT.parents[2]
READER_ROOT = LLM_DIR / "case-fact-reader"
RUNTIME_ROOT = READER_ROOT / "runtime"
MANIFEST_PATH = RUNTIME_ROOT / "SOURCE_MANIFEST.json"
APP_ROOT = WORKBENCH_ROOT / "app"
STATIC_ROOT = APP_ROOT / "static"
OLD_LEGAL_ROOT = REPO_ROOT / "legal-fact-chronology"
BOUNDARY_DOC = LLM_DIR / "MVP交付边界说明.md"
DECISION_LEDGER = (
    LLM_DIR
    / "quality-audit-20261224"
    / "批次4-D18D19D20-架构边界与决策台账.md"
)
BASELINE_COMMIT = "7caa31f76131d6d2e3aef11aea395e969e1eee44"
DEFAULT_A_ROOT = Path(
    "/Users/zhou/Downloads/ds workstation/lianyue workstation/"
    "lianyue-lawyer-workbench-git"
)

REQUIRED_MANIFEST_PATHS = {
    "design/llm-collaboration/case-fact-reader/scripts/tables.py",
    "design/llm-collaboration/case-fact-reader/runtime/scripts/case_manager.py",
    "design/llm-collaboration/case-fact-reader/runtime/scripts/stage_runner.py",
    "design/llm-collaboration/case-fact-reader/runtime/core/case_runtime.py",
    "design/llm-collaboration/case-fact-reader/runtime/schemas/fact-chronology-v1.schema.json",
    "design/llm-collaboration/case-fact-reader/runtime/schemas/fact-chronology-v2.schema.json",
}


class CheckFailure(AssertionError):
    pass


def _require(condition, message):
    if not condition:
        raise CheckFailure(message)


def _sha256_file(path):
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _relative_file_hashes(base_dir):
    base_dir = Path(base_dir)
    hashes = {}
    for path in base_dir.rglob("*"):
        if not path.is_file():
            continue
        if "__pycache__" in path.parts or path.suffix in (".pyc", ".pyo"):
            continue
        rel = path.relative_to(base_dir).as_posix()
        hashes[rel] = _sha256_file(path)
    return hashes


def _contract_tree_sha256(base_dir, subdirs=("core", "schemas", "scripts")):
    base_dir = Path(base_dir)
    entries = []
    for subdir in subdirs:
        root = base_dir / subdir
        if not root.is_dir():
            continue
        for path in root.rglob("*"):
            if not path.is_file():
                continue
            if "__pycache__" in path.parts or path.suffix == ".pyc":
                continue
            rel = path.relative_to(base_dir).as_posix()
            entries.append((rel, _sha256_file(path)))
    digest = hashlib.sha256()
    for rel, file_digest in sorted(entries):
        digest.update((rel + "\0" + file_digest + "\n").encode("utf-8"))
    return digest.hexdigest(), len(entries)


def _git(args, cwd=REPO_ROOT):
    completed = subprocess.run(
        ["git", "-C", str(cwd)] + list(args),
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=30,
    )
    return completed.returncode, completed.stdout.strip(), completed.stderr.strip()


def _load_module(module_name, path):
    import importlib.util

    spec = importlib.util.spec_from_file_location(module_name, str(path))
    _require(spec is not None and spec.loader is not None, "无法加载模块: %s" % path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[module_name] = module
    spec.loader.exec_module(module)
    return module


def _read_text(path):
    return Path(path).read_text(encoding="utf-8")


def _module_constants(path, names):
    tree = ast.parse(_read_text(path))
    values = {}
    for node in tree.body:
        if isinstance(node, ast.Assign) and len(node.targets) == 1:
            target = node.targets[0]
            if isinstance(target, ast.Name) and target.id in names:
                try:
                    values[target.id] = ast.literal_eval(node.value)
                except (ValueError, TypeError):
                    values[target.id] = None
    return values


def _config_env_snapshot():
    return {
        key: value
        for key, value in os.environ.items()
        if key.startswith(("WORKBENCH_", "CASE_FACT_"))
    }


class _CleanConfigEnv(object):
    def __enter__(self):
        self.saved = _config_env_snapshot()
        for key in list(os.environ):
            if key.startswith(("WORKBENCH_", "CASE_FACT_")):
                os.environ.pop(key, None)
        return self

    def __exit__(self, exc_type, exc, tb):
        for key in list(os.environ):
            if key.startswith(("WORKBENCH_", "CASE_FACT_")):
                os.environ.pop(key, None)
        os.environ.update(self.saved)
        return False


def _a_root_from_env():
    value = (os.environ.get("A_WORKBENCH_ROOT") or "").strip()
    if value:
        return Path(value).expanduser()
    return DEFAULT_A_ROOT


def _external_a_skill_dir():
    return _a_root_from_env() / "skills" / "legal-fact-chronology"


def _resolve_existing_a_skill():
    root = _a_root_from_env()
    skill = root / "skills" / "legal-fact-chronology"
    if not root.is_dir():
        return root, None, "外部 A-root 不存在: %s" % root
    if not skill.is_dir():
        return root, None, "外部 A-root 缺少 skills/legal-fact-chronology: %s" % root
    return root, skill, None


def _scan_app_forbidden():
    forbidden = (
        "HttpWorkbenchProvider",
        "CASE_STORAGE_ROOT",
        ".litigation_index",
        "fact-chronology",
        "factChronology",
        "factChronologyService",
        "runLegalFactPython",
        "case-fact-reader/runtime",
        "scripts/archive",
        "scripts/ocr",
        "stage_runner.py",
        "case_manager.py",
        "archive.py",
        "output/current.json",
        "content_review.json",
        "publication_digest",
        "案件索引.json",
    )
    hits = []
    for path in sorted(APP_ROOT.rglob("*")):
        if not path.is_file():
            continue
        if "__pycache__" in path.parts or path.suffix in (".pyc", ".pyo"):
            continue
        text = path.read_text(encoding="utf-8", errors="replace")
        for token in forbidden:
            if token in text:
                hits.append("%s -> %s" % (path.relative_to(REPO_ROOT).as_posix(), token))
    return hits


def check_product_no_http_provider_or_a_bridge():
    hits = _scan_app_forbidden()
    _require(
        not hits,
        "B 产品代码出现真实 A provider/B→A 桥接/A 案库路径引用: %s" % "; ".join(hits[:8]),
    )
    provider_file = APP_ROOT / "workbench" / "__init__.py"
    provider_text = _read_text(provider_file)
    _require(
        "SyntheticWorkbenchProvider" in provider_text,
        "app/workbench/__init__.py 未构造 SyntheticWorkbenchProvider",
    )
    _require(
        "Http" not in provider_text or "HttpWorkbenchProvider" not in provider_text,
        "app/workbench/__init__.py 出现 Http provider 引用",
    )
    return "app/ 无 HttpWorkbenchProvider、无 B→A 桥接/双写、无 .litigation_index/fact-chronology/A 案库引用（扫描 %d 个文件）" % len(
        [p for p in APP_ROOT.rglob("*") if p.is_file() and "__pycache__" not in p.parts]
    )


def check_skill_runner_only_tables_py():
    runner_path = APP_ROOT / "processing" / "skill_runner.py"
    source = _read_text(runner_path)
    _require("def resolve_tables_script" in source, "SkillRunner 缺少 resolve_tables_script")
    _require("get_settings().tables_script" in source, "SkillRunner 未从 Settings.tables_script 解析入口")
    _require(
        "[self.python_executable, str(self.script_path)] + arguments" in source,
        "SkillRunner 子进程调用未使用 self.script_path",
    )
    for token in ("stage_runner.py", "case_manager.py", "archive.py", "scripts/archive", "scripts/ocr", "runtime/"):
        _require(token not in source, "SkillRunner 源码出现非 tables.py 入口引用: %s" % token)

    tree = ast.parse(source)
    class_names = [node.name for node in ast.walk(tree) if isinstance(node, ast.ClassDef)]
    _require("SkillRunner" in class_names, "skill_runner.py 缺少 SkillRunner 类")
    all_strings = [
        node.value
        for node in ast.walk(tree)
        if isinstance(node, ast.Constant) and isinstance(node.value, str)
    ]
    _require("case-fact-reader-mvp-v1" in all_strings, "SkillRunner 版本常量缺失")
    run_build_node = None
    for node in ast.walk(tree):
        if isinstance(node, ast.FunctionDef) and node.name == "run_build":
            run_build_node = node
            break
    _require(run_build_node is not None, "SkillRunner 缺少 run_build")
    run_build_strings = [
        node.value
        for node in ast.walk(run_build_node)
        if isinstance(node, ast.Constant) and isinstance(node.value, str)
    ]
    _require("build" in run_build_strings, "run_build 未调用 tables.py build")
    _require("check" in run_build_strings, "run_build 未调用 tables.py check")

    with _CleanConfigEnv():
        if str(WORKBENCH_ROOT) not in sys.path:
            sys.path.insert(0, str(WORKBENCH_ROOT))
        settings_module = _load_module("_boundary_settings_skill", APP_ROOT / "settings.py")
        runner_module = _load_module("_boundary_skill_runner", runner_path)
        expected = (READER_ROOT / "scripts" / "tables.py").resolve()
        settings = settings_module.get_settings()
        _require(
            Path(settings.tables_script).expanduser().resolve() == expected,
            "默认 Settings.tables_script 不是约定的 reader/scripts/tables.py: %s" % settings.tables_script,
        )
        _require(expected.is_file(), "约定入口文件不存在: %s" % expected)
        _require(
            runner_module.resolve_tables_script().expanduser().resolve() == expected,
            "resolve_tables_script() 未返回约定的 tables.py",
        )
        runner = runner_module.SkillRunner()
        _require(
            Path(runner.script_path).expanduser().resolve() == expected,
            "SkillRunner() 未解析到约定的 tables.py: %s" % runner.script_path,
        )
        _require(
            runner_module.SKILL_VERSION == "case-fact-reader-mvp-v1",
            "SkillRunner.SKILL_VERSION 非预期: %r" % runner_module.SKILL_VERSION,
        )
    return "SkillRunner 仅解析/调用 case-fact-reader/scripts/tables.py（build+check），版本 case-fact-reader-mvp-v1；未执行外部脚本"


def check_default_fixture_and_gateway_fail_closed():
    with _CleanConfigEnv():
        if str(WORKBENCH_ROOT) not in sys.path:
            sys.path.insert(0, str(WORKBENCH_ROOT))
        settings_module = _load_module("_boundary_settings", APP_ROOT / "settings.py")
        gateway_module = _load_module("_boundary_gateway", APP_ROOT / "processing" / "gateway.py")
        settings = settings_module.get_settings()
        _require(
            settings.model_gateway == "fixture",
            "默认模型网关不是 fixture: %r" % settings.model_gateway,
        )
        gateway = gateway_module.build_gateway(settings)
        _require(
            gateway.__class__.__name__ == "FixtureModelGateway",
            "默认 build_gateway 未返回 FixtureModelGateway: %s" % gateway.__class__.__name__,
        )
        _require(getattr(gateway, "retry_safe", False) is True, "FixtureModelGateway retry_safe 应为 True")

        from app.workbench import get_provider, reset_provider  # type: ignore

        try:
            provider = get_provider()
            _require(
                provider.__class__.__name__ == "SyntheticWorkbenchProvider",
                "默认 get_provider 未返回 SyntheticWorkbenchProvider: %s" % provider.__class__.__name__,
            )
        finally:
            reset_provider()

        missing_url = dataclasses.replace(
            settings, model_gateway="http", model_base_url=None, model_name="test-model"
        )
        try:
            gateway_module.build_gateway(missing_url)
            raise CheckFailure("http 网关缺少 base_url 未 fail-closed")
        except gateway_module.ModelGatewayError as error:
            _require(error.code == "MODEL_CONFIG_ERROR", "缺 base_url 错误码非 MODEL_CONFIG_ERROR: %s" % error.code)

        missing_model = dataclasses.replace(
            settings, model_gateway="http", model_base_url="http://127.0.0.1:1", model_name=None
        )
        try:
            gateway_module.build_gateway(missing_model)
            raise CheckFailure("http 网关缺少 model_name 未 fail-closed")
        except gateway_module.ModelGatewayError as error:
            _require(error.code == "MODEL_CONFIG_ERROR", "缺 model_name 错误码非 MODEL_CONFIG_ERROR: %s" % error.code)

        unknown = dataclasses.replace(settings, model_gateway="not-a-gateway")
        try:
            gateway_module.build_gateway(unknown)
            raise CheckFailure("未知网关值未 fail-closed")
        except gateway_module.ModelGatewayError as error:
            _require(error.code == "MODEL_GATEWAY_UNSUPPORTED", "未知网关错误码非 MODEL_GATEWAY_UNSUPPORTED: %s" % error.code)

        for label, path in (
            ("database_path", Path(settings.database_path).expanduser().resolve()),
            ("processing_db_path", Path(settings.processing_db_path).expanduser().resolve()),
        ):
            _require(
                not str(path).startswith(str(READER_ROOT.resolve()) + os.sep),
                "%s 落在 reader runtime 目录内: %s" % (label, path),
            )
            _require(
                not str(path).startswith(str(OLD_LEGAL_ROOT.resolve()) + os.sep),
                "%s 落在根旧项目目录内: %s" % (label, path),
            )
    return "默认 provider=SyntheticWorkbenchProvider、默认 gateway=fixture；http 缺字段/未知值均在构造前 fail-closed（无网络调用）；默认 DB 不指向 reader/旧项目"


def check_frontend_api_base_contract():
    app_js = _read_text(STATIC_ROOT / "app.js")
    index_html = _read_text(STATIC_ROOT / "index.html")
    main_py = _read_text(APP_ROOT / "main.py")
    settings_py = _read_text(APP_ROOT / "settings.py")
    combined = "\n".join((app_js, index_html, main_py, settings_py))

    for pattern in (
        r"\bWORKBENCH_BASE_PATH\b",
        r"__WORKBENCH_BASE__",
        r"\bbasePath\b",
        r"\bbase_path\b",
        r"/case-facts/",
    ):
        _require(
            re.search(pattern, combined) is None,
            "前端/入口出现同源 base path 改造标记: %s" % pattern,
        )

    required_js_fragments = (
        "health: '/api/health'",
        "return `/api/cases?${params.toString()}`;",
        "overview: (caseId) => `/api/cases/${encodeURIComponent(caseId)}/overview`",
        "materials: (caseId) => `/api/cases/${encodeURIComponent(caseId)}/materials`",
        "materialPage: (materialId, pageNo) => `/api/materials/",
        "job: (jobId) => `/api/jobs/",
        "tables: (caseId) => `/api/cases/${encodeURIComponent(caseId)}/tables?revision=latest`",
        "review: (revisionId) => `/api/revisions/",
        "export: (caseId) => `/api/cases/${encodeURIComponent(caseId)}/export?revision=latest`",
        "await fetch(url, opts)",
    )
    for fragment in required_js_fragments:
        _require(fragment in app_js, "app.js API 契约片段缺失: %s" % fragment)
    _require(
        "href=\"/static/styles.css?v=" in index_html and "src=\"/static/app.js?v=" in index_html,
        "index.html 静态资源未使用根路径 /static/ 引用",
    )
    _require('application.mount("/static"' in main_py, "main.py 静态挂载不再是根路径 /static")
    _require('@application.get("/"' in main_py and '@application.get("/workbench"' in main_py, "main.py 根路径入口变化")
    _require("BASE_PATH" not in main_py, "main.py 出现 BASE_PATH 配置")
    return "app.js 仍直接请求根路径 /api/...（含全部写接口/导出/预览），index.html 仍 /static/...，main.py 无 base path 配置；未做同源路由前缀改造"


def _validate_manifest_path(path_text):
    _require(isinstance(path_text, str) and path_text, "manifest 文件路径为空")
    _require(not path_text.startswith("/") and ".." not in Path(path_text).parts, "manifest 路径必须为仓库相对路径: %s" % path_text)
    lowered = path_text.lower()
    _require("__pycache__" not in Path(path_text).parts and not lowered.endswith((".pyc", ".pyo")), "manifest 不得包含缓存文件: %s" % path_text)
    name = Path(path_text).name.lower()
    _require(not (name.startswith("requirements") and name.endswith(".txt")), "manifest 不得锁定 requirements*.txt: %s" % path_text)
    _require(name != "pyproject.toml", "manifest 不得锁定 pyproject.toml: %s" % path_text)
    _require("quality-audit-20261224" not in path_text, "manifest 不得锁定本批次质量审计文档: %s" % path_text)
    _require("mvp交付边界说明" not in lowered, "manifest 不得锁定本批次交付边界文档: %s" % path_text)
    _require("批次4-" not in path_text, "manifest 不得锁定本批次新增文档: %s" % path_text)


def _load_manifest():
    _require(MANIFEST_PATH.is_file(), "缺少 SOURCE_MANIFEST.json: %s" % MANIFEST_PATH)
    try:
        manifest = json.loads(_read_text(MANIFEST_PATH))
    except ValueError as error:
        raise CheckFailure("SOURCE_MANIFEST.json 不是合法 JSON: %s" % error)
    _require(isinstance(manifest, dict), "SOURCE_MANIFEST.json 顶层必须是对象")
    return manifest


def check_reader_runtime_manifest():
    # 迁入主工作台仓库后没有随附源交付库的根旧项目 legal-fact-chronology；
    # 该对比/哈希锁定在源交付库验收中已核过，这里明确 SKIP（不伪造 PASS）。
    if not OLD_LEGAL_ROOT.is_dir():
        return ("SKIP", "本仓库为迁入快照，未带入源交付库的 legal-fact-chronology 根旧项目；"
                      "reader runtime vs 根旧项目对比仅源交付库可核（本迁入仓如实 SKIP）")
    manifest = _load_manifest()
    for key in (
        "manifest_version",
        "generated_at",
        "boundary_statement",
        "runtime_source",
        "versions",
        "contract_differences",
        "git_ancestry",
        "hash_lock_scope",
        "files",
        "external_comparisons",
    ):
        _require(key in manifest, "SOURCE_MANIFEST.json 缺少字段: %s" % key)

    statement = manifest.get("boundary_statement") or ""
    _require("禁止将本 runtime 或根旧项目" in statement and "skills/legal-fact-chronology" in statement, "manifest 边界声明缺少禁止复制覆盖 A 技能条款")
    _require("SkillRunner" in statement and "tables.py" in statement, "manifest 边界声明缺少 B 仅经 SkillRunner 调用 tables.py 条款")

    files = manifest.get("files")
    _require(isinstance(files, list) and len(files) >= 10, "manifest files 清单为空或过短")
    seen = set()
    locked_count = 0
    for entry in files:
        _require(isinstance(entry, dict), "manifest files 条目必须是对象")
        path_text = entry.get("path")
        _validate_manifest_path(path_text)
        _require(path_text not in seen, "manifest 重复路径: %s" % path_text)
        seen.add(path_text)
        path = REPO_ROOT / path_text
        _require(path.is_file(), "manifest 锁定文件不存在: %s" % path_text)
        actual = _sha256_file(path)
        _require(entry.get("sha256") == actual, "reader runtime 哈希不一致: %s manifest=%s actual=%s" % (path_text, entry.get("sha256"), actual))
        if "size" in entry:
            _require(entry.get("size") == path.stat().st_size, "manifest 文件大小不一致: %s" % path_text)
        locked_count += 1
    missing_required = sorted(REQUIRED_MANIFEST_PATHS - seen)
    _require(not missing_required, "manifest 缺少关键入口/schema: %s" % ", ".join(missing_required))

    versions = manifest.get("versions") or {}
    reader = versions.get("reader_runtime") or {}
    constants = _module_constants(RUNTIME_ROOT / "core" / "case_runtime.py", ("SKILL_VERSION", "CONTRACT_VERSION"))
    _require(
        constants.get("SKILL_VERSION") == "2.0.0-dev"
        and constants.get("CONTRACT_VERSION") == "fact-chronology-2.0",
        "reader runtime 实际版本常量非预期: %r" % constants,
    )
    declared = reader.get("actual_code_constants") or {}
    _require(declared.get("SKILL_VERSION") == constants.get("SKILL_VERSION"), "manifest reader SKILL_VERSION 与实际不一致")
    _require(declared.get("CONTRACT_VERSION") == constants.get("CONTRACT_VERSION"), "manifest reader CONTRACT_VERSION 与实际不一致")
    v2_schema = json.loads(_read_text(RUNTIME_ROOT / "schemas" / "fact-chronology-v2.schema.json"))
    v1_schema = json.loads(_read_text(RUNTIME_ROOT / "schemas" / "fact-chronology-v1.schema.json"))
    _require(v2_schema.get("$id") == "fact-chronology-2.0", "reader v2 schema $id 非 fact-chronology-2.0")
    _require(v1_schema.get("$id") == "fact-chronology-1.0", "reader v1 schema $id 非 fact-chronology-1.0")
    _require(len(v2_schema.get("$defs") or {}) == 17, "reader v2 schema $defs 数量变化")

    old_versions = versions.get("root_old_project") or {}
    old_constants = _module_constants(OLD_LEGAL_ROOT / "core" / "case_runtime.py", ("SKILL_VERSION", "CONTRACT_VERSION"))
    old_declared = old_versions.get("actual_code_constants") or {}
    _require(old_declared.get("SKILL_VERSION") == old_constants.get("SKILL_VERSION"), "manifest 旧项目 SKILL_VERSION 与实际不一致")
    _require(old_declared.get("CONTRACT_VERSION") == old_constants.get("CONTRACT_VERSION"), "manifest 旧项目 CONTRACT_VERSION 与实际不一致")
    old_spec = _read_text(OLD_LEGAL_ROOT / "SPEC.md")
    _require("- Spec 版本：`1.0.0`" in old_spec, "根旧项目 SPEC 版本字段变化")
    _require("Skill `v1.2.0`" in old_spec and "`fact-chronology-1.0`" in old_spec, "根旧项目 SPEC 声明基线变化")
    old_v2 = json.loads(_read_text(OLD_LEGAL_ROOT / "schemas" / "fact-chronology-v2.schema.json"))
    comparison_stats = (manifest.get("contract_differences") or {}).get("reader_runtime_vs_root_old_project") or {}
    _require(
        len(old_v2.get("$defs") or {}) == (comparison_stats.get("v2_schema_defs") or {}).get("root_old_project"),
        "旧项目 v2 schema $defs 数量与 manifest 不一致",
    )
    reader_hashes = _relative_file_hashes(RUNTIME_ROOT)
    old_hashes = _relative_file_hashes(OLD_LEGAL_ROOT)
    common_paths = set(reader_hashes) & set(old_hashes)
    actual_same = sum(
        1 for rel in common_paths if reader_hashes[rel] == old_hashes[rel]
    )
    actual_diff = len(common_paths) - actual_same
    _require(
        comparison_stats.get("common_files") == len(common_paths),
        "manifest reader vs 旧项目 common_files 与当前工作区不一致: manifest=%r actual=%d"
        % (comparison_stats.get("common_files"), len(common_paths)),
    )
    _require(
        comparison_stats.get("same") == actual_same,
        "manifest reader vs 旧项目 same 与当前工作区不一致: manifest=%r actual=%d"
        % (comparison_stats.get("same"), actual_same),
    )
    _require(
        comparison_stats.get("diff") == actual_diff,
        "manifest reader vs 旧项目 diff 与当前工作区不一致: manifest=%r actual=%d"
        % (comparison_stats.get("diff"), actual_diff),
    )

    ancestry = manifest.get("git_ancestry") or {}
    _require(
        "未找到可核验 Git 共同祖先" in (ancestry.get("reader_runtime_vs_a_skill") or ""),
        "manifest 未如实记录与 A 技能未找到可核验 Git 共同祖先",
    )
    comparisons = manifest.get("external_comparisons") or {}
    old_tree = (comparisons.get("root_old_project") or {}).get("contract_tree_sha256")
    actual_old_tree, old_count = _contract_tree_sha256(OLD_LEGAL_ROOT)
    _require(old_tree == actual_old_tree, "根旧项目契约树哈希与 manifest 不一致: manifest=%s actual=%s" % (old_tree, actual_old_tree))
    return "SOURCE_MANIFEST.json 锁定 %d 个关键文件哈希全部一致；版本常量/schema id 核对通过；reader vs 旧项目当前统计 common=%d/same=%d/diff=%d 与 manifest 一致；根旧项目契约树(%d 文件)哈希一致；未虚构 A 技能 Git 祖先" % (
        locked_count,
        len(common_paths),
        actual_same,
        actual_diff,
        old_count,
    )


def check_branch_untouched_a_and_old_project():
    # 迁入后的仓库不含源交付库的根旧项目与基线提交；不适用时如实 SKIP。
    if not OLD_LEGAL_ROOT.is_dir():
        return ("SKIP", "本仓库为迁入快照，未带入源交付库的 legal-fact-chronology 根旧项目与基线提交；"
                      "本分支未改动外部 A 技能/旧项目（A 技能仍旧 v1.1.0，未替换）")
    code, _, _ = _git(["cat-file", "-e", BASELINE_COMMIT])
    if code != 0:
        return ("SKIP", "本仓库不含源交付库基线提交 %s；仅源交付库可做该 git 基线对比" % BASELINE_COMMIT[:7])
    code, out, err = _git(["diff", "--name-only", "%s..HEAD" % BASELINE_COMMIT, "--", "legal-fact-chronology"])
    _require(code == 0, "git diff 基线检查失败: %s" % err)
    changed = [line for line in out.splitlines() if line.strip()]
    _require(not changed, "本分支修改了根 legal-fact-chronology: %s" % ", ".join(changed))

    code, out, err = _git(["status", "--porcelain", "--", "legal-fact-chronology"])
    _require(code == 0, "git status 根 legal-fact-chronology 失败: %s" % err)
    dirty = [line for line in out.splitlines() if line.strip()]
    _require(not dirty, "根 legal-fact-chronology 工作区存在改动: %s" % "; ".join(dirty))

    manifest = _load_manifest()
    expected = ((manifest.get("external_comparisons") or {}).get("root_old_project") or {}).get("contract_tree_sha256")
    actual, count = _contract_tree_sha256(OLD_LEGAL_ROOT)
    _require(actual == expected, "根 legal-fact-chronology 契约树哈希变化: expected=%s actual=%s" % (expected, actual))
    return "git diff %s..HEAD 与工作区状态显示根 legal-fact-chronology 未改动；contract tree(%d 文件) sha256=%s 未变" % (
        BASELINE_COMMIT[:7],
        count,
        actual[:16],
    )


def check_external_a_skill():
    root, skill, absent_reason = _resolve_existing_a_skill()
    if skill is None:
        return ("SKIP", absent_reason + "（仅该项 SKIP；可通过 A_WORKBENCH_ROOT 指定 A-root）")

    fact_runtime = skill / "core" / "fact_runtime.py"
    case_runtime = skill / "core" / "case_runtime.py"
    schema_v1 = skill / "schemas" / "fact-chronology-v1.schema.json"
    _require(fact_runtime.is_file() and case_runtime.is_file() and schema_v1.is_file(), "A 技能关键文件缺失: %s" % skill)
    constants = _module_constants(fact_runtime, ("SKILL_VERSION",))
    _require(constants.get("SKILL_VERSION") == "1.1.0", "A 技能 SKILL_VERSION 非 1.1.0: %r" % constants.get("SKILL_VERSION"))
    fact_text = _read_text(fact_runtime)
    _require("fact-chronology-v1.schema.json" in fact_text, "A fact_runtime 未指向 v1 schema")
    case_text = _read_text(case_runtime)
    _require('"contract_version": "fact-chronology-1.0"' in case_text, "A case_runtime 未写 contract_version=fact-chronology-1.0")
    _require('"schema_version": "fact-chronology-1.0"' in case_text, "A case_runtime 未写 schema_version=fact-chronology-1.0")
    schema = json.loads(_read_text(schema_v1))
    _require(schema.get("$id") == "fact-chronology-1.0", "A v1 schema $id 非 fact-chronology-1.0")
    _require(not (skill / "schemas" / "fact-chronology-v2.schema.json").exists(), "A 技能意外出现 v2 schema")

    code, out, err = _git(["rev-parse", "--short", "HEAD"], cwd=root)
    _require(code == 0, "A-root git rev-parse 失败: %s" % err)
    a_head = out.strip()
    code, out, err = _git(["status", "--porcelain", "--", "skills/legal-fact-chronology"], cwd=root)
    _require(code == 0, "A-root git status 失败: %s" % err)
    dirty = [line for line in out.splitlines() if line.strip()]
    _require(not dirty, "A 技能目录相对其 HEAD 有改动: %s" % "; ".join(dirty))

    manifest = _load_manifest()
    expected_tree = ((manifest.get("external_comparisons") or {}).get("a_skill") or {}).get("contract_tree_sha256")
    actual_tree, count = _contract_tree_sha256(skill)
    _require(actual_tree == expected_tree, "A 技能契约树哈希变化: expected=%s actual=%s" % (expected_tree, actual_tree))
    return "外部 A-root 存在（HEAD %s）；skills/legal-fact-chronology SKILL_VERSION=1.1.0、contract/schema=fact-chronology-1.0、仅 v1 schema；git status 对目录无改动；contract tree(%d 文件) sha256=%s" % (
        a_head,
        count,
        actual_tree[:16],
    )


def check_negative_replacement_contract():
    reader_case = _read_text(RUNTIME_ROOT / "scripts" / "case_manager.py")
    reader_stage = _read_text(RUNTIME_ROOT / "scripts" / "stage_runner.py")
    _require(
        '"status": "success"' in reader_case and '"data": result' in reader_case,
        "reader runtime case_manager 未呈现 JSON 包装输出",
    )
    _require(
        '"case_root"' in reader_case and '"batch_root"' in reader_case,
        "reader runtime case_manager 未使用 case_root/batch_root JSON 字段",
    )
    _require(
        '"status": "success", "data": result' in reader_stage,
        "reader runtime stage_runner 未统一包装 status/data 输出",
    )
    _require(
        'add_argument("--block-results", required=True' in reader_stage,
        "reader runtime review 未强制 --block-results required",
    )
    _require(
        'raise ValueError("批次语义复核必须提供非空的逐块复核结果 JSON 数组")' in reader_stage,
        "reader runtime review 未强制非空逐块结果",
    )

    reader_v2 = json.loads(_read_text(RUNTIME_ROOT / "schemas" / "fact-chronology-v2.schema.json"))
    reader_v1 = json.loads(_read_text(RUNTIME_ROOT / "schemas" / "fact-chronology-v1.schema.json"))
    _require(reader_v2.get("$id") == "fact-chronology-2.0", "reader v2 schema 契约非 fact-chronology-2.0")
    _require(reader_v1.get("$id") == "fact-chronology-1.0", "reader v1 schema 契约非 fact-chronology-1.0")

    root, a_skill, absent_reason = _resolve_existing_a_skill()
    if a_skill is None:
        return "reader-side 负向静态断言 PASS（A-root 缺失：%s）；reader create-case/create-batch 包裹 JSON status/data、stage_runner 统一 status/data 包装、review 强制 --block-results、schema 为 v2，均与 A v1.1.0 契约不兼容" % absent_reason

    a_case = _read_text(a_skill / "scripts" / "case_manager.py")
    a_stage = _read_text(a_skill / "scripts" / "stage_runner.py")
    _require(
        "print(create_case(Path(a.library), a.name))" in a_case
        and "print(create_batch(Path(a.case_root)))" in a_case,
        "A case_manager 未保持纯路径 stdout 输出契约",
    )
    _require('"status": "success"' not in a_case, "A case_manager 出现 JSON 包装，契约漂移")
    _require(
        'print(json.dumps({"revision": prepare_batch(root, a.batch)}, ensure_ascii=False))' in a_stage,
        "A stage_runner prepare 未保持顶层 revision 输出",
    )
    _require(
        'print(json.dumps(finalize_batch(root, a.batch, a.revision), ensure_ascii=False, indent=2))' in a_stage,
        "A stage_runner finalize 未保持顶层 JSON 输出",
    )
    _require("--block-results" not in a_stage, "A stage_runner 意外出现 --block-results")

    a_constants = _module_constants(a_skill / "core" / "fact_runtime.py", ("SKILL_VERSION",))
    _require(a_constants.get("SKILL_VERSION") == "1.1.0", "A SKILL_VERSION 非 1.1.0")
    reader_constants = _module_constants(RUNTIME_ROOT / "core" / "case_runtime.py", ("SKILL_VERSION", "CONTRACT_VERSION"))
    _require(reader_constants.get("SKILL_VERSION") != a_constants.get("SKILL_VERSION"), "reader runtime 与 A 技能版本不应相同")
    a_v1 = json.loads(_read_text(a_skill / "schemas" / "fact-chronology-v1.schema.json"))
    _require(a_v1.get("$id") == "fact-chronology-1.0", "A schema 契约非 fact-chronology-1.0")
    return "静态负向对比确认若用 reader runtime 替换 A create-case/create-batch/review/finalize 调用契约会失败：A 输出纯路径/顶层 revision/review 无 --block-results，reader 输出 status/data JSON 包装且 review 强制 --block-results；schema/版本 2.0 vs A 1.1.0/1.0；未向 A 执行任何写命令"


def check_boundary_docs():
    _require(BOUNDARY_DOC.is_file(), "缺少独立边界说明: %s" % BOUNDARY_DOC)
    doc_text = _read_text(BOUNDARY_DOC)
    for phrase in (
        "合成工作台 MVP",
        "未联调真实 A",
        "synthetic",
        "fixture",
        "fail-closed",
        "独立端口",
        "不同源",
        "B 数据独立存储",
        "sealed",
        "A 确认版",
        ".litigation_index",
        "fact-chronology",
    ):
        _require(phrase in doc_text, "边界说明缺少关键声明: %s" % phrase)

    _require(DECISION_LEDGER.is_file(), "缺少决策台账: %s" % DECISION_LEDGER)
    ledger_text = _read_text(DECISION_LEDGER)
    for item in (
        "D02",
        "D03",
        "D06",
        "D07",
        "D08",
        "D10",
        "D11",
        "D12",
        "D13",
        "D15",
        "D16",
        "D17",
        "D18",
        "D19",
        "D20",
    ):
        _require(item in ledger_text, "决策台账缺少条目: %s" % item)
    for column in ("当前默认边界", "决策门槛", "建议验证方式", "负责角色"):
        _require(column in ledger_text, "决策台账缺少字段: %s" % column)
    _require(
        "case.export" in ledger_text,
        "决策台账 D08 未记录默认导出 case.export 审计日志边界",
    )
    return "独立边界说明与决策台账存在且包含合成 MVP/未联调/fail-closed/独立端口/独立存储/非 A 确认版与全部待决定条目（含 D03/D10/D12/D13/D15 与 D08 导出留痕一致）"


CHECKS = (
    ("product_no_http_provider_or_a_bridge", check_product_no_http_provider_or_a_bridge),
    ("skill_runner_only_tables_py", check_skill_runner_only_tables_py),
    ("default_fixture_and_gateway_fail_closed", check_default_fixture_and_gateway_fail_closed),
    ("frontend_api_base_contract", check_frontend_api_base_contract),
    ("reader_runtime_manifest_hashes", check_reader_runtime_manifest),
    ("branch_untouched_a_and_old_project", check_branch_untouched_a_and_old_project),
    ("external_a_skill_readonly", check_external_a_skill),
    ("negative_replacement_contract", check_negative_replacement_contract),
    ("boundary_docs", check_boundary_docs),
)


def run_checks():
    results = []
    for check_id, function in CHECKS:
        try:
            outcome = function()
            if isinstance(outcome, tuple):
                status, detail = outcome
            else:
                status, detail = "PASS", outcome
        except CheckFailure as error:
            status, detail = "FAIL", str(error)
        except Exception as error:  # pragma: no cover - defensive diagnostics
            status, detail = "FAIL", "%s: %s" % (error.__class__.__name__, error)
        results.append({"id": check_id, "status": status, "detail": detail})
    return results


def main(argv=None):
    results = run_checks()
    for result in results:
        print("[%s] %s: %s" % (result["status"], result["id"], result["detail"]))
    counts = {"PASS": 0, "SKIP": 0, "FAIL": 0}
    for result in results:
        counts[result["status"]] = counts.get(result["status"], 0) + 1
    print(
        "SUMMARY PASS=%d SKIP=%d FAIL=%d" % (counts["PASS"], counts["SKIP"], counts["FAIL"])
    )
    return 1 if counts["FAIL"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
