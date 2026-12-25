"""D15 配置统一、隔离与 fail-closed 测试。"""
from __future__ import annotations

import os
import sys
import tempfile
import unittest
import warnings
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from app import settings as settings_module
from app.processing import storage as storage_module
from app.processing.gateway import (
    FixtureModelGateway,
    HttpModelGateway,
    ModelGatewayError,
    build_gateway,
)
from app.processing.service import (
    ProcessingService,
    get_processing_service,
    reset_processing_service,
)
from app.processing.skill_runner import SkillRunner, resolve_tables_script
from app.settings import (
    ConfigurationError,
    ConfigurationWarning,
    Settings,
    get_settings,
)

ENV_PREFIXES = ("WORKBENCH_", "CASE_FACT_")


def _config_env():
    return {
        key: value
        for key, value in os.environ.items()
        if key.startswith(ENV_PREFIXES)
    }


def _clear_config_env():
    for key in list(os.environ):
        if key.startswith(ENV_PREFIXES):
            os.environ.pop(key, None)


def _repo_db_files():
    files = set()
    for name in ("var", "data"):
        directory = ROOT / name
        if directory.exists():
            for path in directory.rglob("*"):
                if path.is_file():
                    files.add(str(path))
    return files


class ConfigTestBase(unittest.TestCase):
    def setUp(self):
        self._saved_env = _config_env()
        _clear_config_env()
        self.tmp = tempfile.TemporaryDirectory(prefix="workbench-config-")
        self.addCleanup(self.tmp.cleanup)
        self.addCleanup(self._restore_env)
        reset_processing_service()
        from app.db import reset_initialization_cache

        reset_initialization_cache()

    def _restore_env(self):
        reset_processing_service()
        forced = _config_env()
        for key in forced:
            os.environ.pop(key, None)
        os.environ.update(self._saved_env)

    def tearDown(self):
        reset_processing_service()

    def temp_path(self, *parts):
        return Path(self.tmp.name).joinpath(*parts)


class DatabasePathConfigTests(ConfigTestBase):
    def test_any_workbench_db_env_puts_both_databases_under_same_root(self):
        cases = [
            ("WORKBENCH_DB_PATH", "wb"),
            ("WORKBENCH_DATABASE_PATH", "wb-db"),
            ("CASE_FACT_WORKBENCH_DB", "legacy"),
        ]
        for env_name, folder in cases:
            with self.subTest(env=env_name):
                _clear_config_env()
                expected_db = self.temp_path(folder, "workbench.sqlite3")
                os.environ[env_name] = str(expected_db)
                settings = get_settings()
                self.assertEqual(settings.database_path, expected_db)
                self.assertEqual(
                    settings.processing_db_path,
                    expected_db.parent / "processing.sqlite3",
                )
                self.assertEqual(
                    storage_module.resolve_processing_db_path(),
                    settings.processing_db_path,
                )
                service = ProcessingService(start_worker=False)
                self.assertEqual(service.db_path, settings.processing_db_path)
                self.assertEqual(service.settings.configuration_fingerprint(),
                                 settings.configuration_fingerprint())
                service.shutdown()

    def test_data_dir_controls_both_databases(self):
        for env_name, folder in (
            ("WORKBENCH_DATA_DIR", "new-data"),
            ("CASE_FACT_WORKBENCH_DATA_DIR", "legacy-data"),
        ):
            with self.subTest(env=env_name):
                _clear_config_env()
                data_dir = self.temp_path(folder)
                os.environ[env_name] = str(data_dir)
                settings = get_settings()
                self.assertEqual(
                    settings.database_path, data_dir / "workbench.sqlite3"
                )
                self.assertEqual(
                    settings.processing_db_path, data_dir / "processing.sqlite3"
                )

    def test_default_data_root_is_outside_repo_tree(self):
        _clear_config_env()
        settings = get_settings()
        self.assertEqual(settings.database_path, settings_module.DEFAULT_DATABASE_PATH)
        self.assertNotIn(ROOT, settings.database_path.parents, '默认库不得回退到代码仓库工作树')
        self.assertNotIn(
            ROOT,
            settings.processing_db_path.parents,
            '默认处理库不得回退到代码仓库工作树',
        )
        self.assertEqual(settings.database_path.parent, settings.processing_db_path.parent)

    def test_processing_db_override_and_legacy_alias_precedence(self):
        database_path = self.temp_path("separate", "workbench.sqlite3")
        explicit_processing = self.temp_path("explicit", "processing.sqlite3")
        legacy_processing = self.temp_path("legacy", "processing.sqlite3")
        os.environ["WORKBENCH_DATABASE_PATH"] = str(database_path)
        os.environ["CASE_FACT_PROCESSING_DB"] = str(legacy_processing)
        settings = get_settings()
        self.assertEqual(settings.database_path, database_path)
        self.assertEqual(settings.processing_db_path, legacy_processing)

        os.environ["WORKBENCH_PROCESSING_DB"] = str(explicit_processing)
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            settings = get_settings()
        self.assertTrue(
            any(issubclass(item.category, ConfigurationWarning) for item in caught)
        )
        self.assertEqual(settings.processing_db_path, explicit_processing)

    def test_temporary_db_env_does_not_create_repo_var_or_data_files(self):
        before = _repo_db_files()
        os.environ["WORKBENCH_DB_PATH"] = str(
            self.temp_path("isolated", "workbench.sqlite3")
        )
        os.environ["CASE_FACT_PROCESSING_AUTOSTART"] = "0"
        service = ProcessingService(start_worker=False)
        try:
            self.assertEqual(
                service.db_path,
                self.temp_path("isolated", "processing.sqlite3"),
            )
            from app.db import init_db, reset_initialization_cache

            reset_initialization_cache()
            init_db()
            self.assertTrue(
                self.temp_path("isolated", "workbench.sqlite3").exists()
            )
            self.assertTrue(
                self.temp_path("isolated", "processing.sqlite3").exists()
            )
        finally:
            service.shutdown()
        self.assertEqual(_repo_db_files(), before)


class PrecedenceAndInjectionTests(ConfigTestBase):
    def test_max_workbench_beats_legacy_and_is_consumed_by_service(self):
        os.environ["WORKBENCH_DB_PATH"] = str(self.temp_path("workbench.sqlite3"))
        os.environ["WORKBENCH_MAX_MODEL_TASKS_PER_CASE"] = "1"
        os.environ["CASE_FACT_MAX_MODEL_TASKS_PER_CASE"] = "7"
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            settings = get_settings()
        self.assertTrue(
            any(issubclass(item.category, ConfigurationWarning) for item in caught)
        )
        self.assertEqual(settings.max_model_tasks_per_case, 1)
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", ConfigurationWarning)
            service = ProcessingService(start_worker=False)
        try:
            self.assertEqual(service.max_model_tasks_per_case, 1)
        finally:
            service.shutdown()

    def test_max_legacy_and_short_alias_supported(self):
        os.environ["WORKBENCH_MODEL_TASKS_PER_CASE"] = "3"
        self.assertEqual(get_settings().max_model_tasks_per_case, 3)
        _clear_config_env()
        os.environ["CASE_FACT_MAX_MODEL_TASKS_PER_CASE"] = "4"
        self.assertEqual(get_settings().max_model_tasks_per_case, 4)

    def test_tables_script_priority_and_consumers(self):
        workbench_script = self.temp_path("new", "tables.py")
        legacy_script = self.temp_path("legacy", "tables.py")
        os.environ["WORKBENCH_DB_PATH"] = str(self.temp_path("workbench.sqlite3"))
        os.environ["WORKBENCH_TABLES_SCRIPT"] = str(workbench_script)
        os.environ["CASE_FACT_TABLES_SCRIPT"] = str(legacy_script)
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            settings = get_settings()
        self.assertTrue(
            any(issubclass(item.category, ConfigurationWarning) for item in caught)
        )
        self.assertEqual(settings.tables_script, workbench_script)
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", ConfigurationWarning)
            self.assertEqual(resolve_tables_script(), workbench_script)
            self.assertEqual(SkillRunner().script_path, workbench_script)
            service = ProcessingService(start_worker=False)
        try:
            self.assertEqual(service.skill_runner.script_path, workbench_script)
        finally:
            service.shutdown()

    def test_skill_root_alias_and_default_tables_script(self):
        workbench_root = self.temp_path("wb-skill")
        legacy_root = self.temp_path("legacy-skill")
        os.environ["WORKBENCH_SKILL_ROOT"] = str(workbench_root)
        os.environ["CASE_FACT_SKILL_ROOT"] = str(legacy_root)
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            settings = get_settings()
        self.assertTrue(
            any(issubclass(item.category, ConfigurationWarning) for item in caught)
        )
        self.assertEqual(settings.skill_root, workbench_root)
        self.assertEqual(
            settings.tables_script, workbench_root / "scripts" / "tables.py"
        )
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", ConfigurationWarning)
            self.assertEqual(SkillRunner().script_path, settings.tables_script)

    def test_configured_tables_script_is_actually_invoked(self):
        script = self.temp_path("custom", "tables.py")
        script.parent.mkdir(parents=True, exist_ok=True)
        marker = script.parent / "invoked.txt"
        script.write_text(
            "import sys\n"
            "from pathlib import Path\n"
            "if sys.argv[1] == 'build':\n"
            "    out = Path(sys.argv[sys.argv.index('--out') + 1])\n"
            "    out.write_text('## 人物关系表\\n\\n## 案情大事记\\n', encoding='utf-8')\n"
            "    Path(__file__).with_name('invoked.txt').write_text('build', encoding='utf-8')\n"
            "    sys.exit(0)\n"
            "if sys.argv[1] == 'check':\n"
            "    sys.exit(0)\n"
            "sys.exit(2)\n",
            encoding="utf-8",
        )
        os.environ["WORKBENCH_TABLES_SCRIPT"] = str(script)
        runner = SkillRunner()
        result = runner.run_build(
            {"sources": {}, "people": {}, "events": []},
            "text",
            self.temp_path("artifacts"),
        )
        self.assertTrue(result["check_result"]["passed"])
        self.assertTrue(marker.exists())
        self.assertIn("人物关系表", result["markdown"])

    def test_model_settings_priority_and_gateway_construction(self):
        os.environ["WORKBENCH_MODEL_GATEWAY"] = "http"
        os.environ["WORKBENCH_MODEL_BASE_URL"] = "http://127.0.0.1:9/v1"
        os.environ["WORKBENCH_MODEL_NAME"] = "new-model"
        os.environ["CASE_FACT_MODEL_BASE_URL"] = "http://127.0.0.1:10/v1"
        os.environ["CASE_FACT_MODEL_NAME"] = "legacy-model"
        with warnings.catch_warnings(record=True) as caught:
            warnings.simplefilter("always")
            settings = get_settings()
        self.assertTrue(
            any(issubclass(item.category, ConfigurationWarning) for item in caught)
        )
        self.assertEqual(settings.model_base_url, "http://127.0.0.1:9/v1")
        self.assertEqual(settings.model_name, "new-model")
        gateway = build_gateway(settings)
        self.assertIsInstance(gateway, HttpModelGateway)
        self.assertEqual(gateway.base_url, "http://127.0.0.1:9/v1")
        self.assertEqual(gateway.model, "new-model")

        os.environ["WORKBENCH_DB_PATH"] = str(self.temp_path("workbench.sqlite3"))
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", ConfigurationWarning)
            service = ProcessingService(start_worker=False)
        try:
            self.assertIsInstance(service.gateway, HttpModelGateway)
            self.assertEqual(service.gateway.base_url, "http://127.0.0.1:9/v1")
            self.assertEqual(service.gateway.model, "new-model")
        finally:
            service.shutdown()

    def test_legacy_model_env_aliases_are_consumed(self):
        os.environ["CASE_FACT_MODEL_GATEWAY"] = "http"
        os.environ["CASE_FACT_MODEL_BASE_URL"] = "http://127.0.0.1:9/v1"
        os.environ["CASE_FACT_MODEL_NAME"] = "legacy-model"
        settings = get_settings()
        self.assertEqual(settings.model_gateway, "http")
        gateway = build_gateway(settings)
        self.assertIsInstance(gateway, HttpModelGateway)
        self.assertEqual(gateway.base_url, "http://127.0.0.1:9/v1")
        self.assertEqual(gateway.model, "legacy-model")


class ValidationAndFailClosedTests(ConfigTestBase):
    def test_invalid_max_values_are_rejected_by_settings_and_service(self):
        for raw in ("0", "-5", "abc", "1.5"):
            with self.subTest(raw=raw):
                _clear_config_env()
                os.environ["WORKBENCH_MAX_MODEL_TASKS_PER_CASE"] = raw
                with self.assertRaises(ConfigurationError) as context:
                    get_settings()
                self.assertEqual(
                    context.exception.code, "INVALID_MAX_MODEL_TASKS_PER_CASE"
                )
        _clear_config_env()
        os.environ["WORKBENCH_DB_PATH"] = str(self.temp_path("workbench.sqlite3"))
        for value in (0, -5, "abc", 1.5):
            with self.subTest(explicit=value):
                with self.assertRaises(ConfigurationError):
                    ProcessingService(
                        start_worker=False, max_model_tasks_per_case=value
                    )
        with self.assertRaises(ConfigurationError):
            Settings(
                app_root=settings_module.APP_ROOT,
                project_root=settings_module.PROJECT_ROOT,
                database_path=self.temp_path("a.sqlite3"),
                processing_db_path=self.temp_path("b.sqlite3"),
                fixtures_dir=settings_module.DEFAULT_FIXTURES_DIR,
                static_dir=settings_module.DEFAULT_STATIC_DIR,
                skill_root=settings_module.DEFAULT_SKILL_ROOT,
                tables_script=self.temp_path("tables.py"),
                max_model_tasks_per_case=0,
            )

    def test_default_and_fixture_gateway_stay_offline_fixture(self):
        self.assertEqual(get_settings().model_gateway, "fixture")
        self.assertIsInstance(build_gateway(), FixtureModelGateway)
        os.environ["WORKBENCH_MODEL_GATEWAY"] = "fixture"
        self.assertEqual(get_settings().model_gateway, "fixture")
        self.assertIsInstance(build_gateway(), FixtureModelGateway)
        os.environ["WORKBENCH_DB_PATH"] = str(self.temp_path("workbench.sqlite3"))
        service = ProcessingService(start_worker=False)
        try:
            self.assertIsInstance(service.gateway, FixtureModelGateway)
        finally:
            service.shutdown()

    def test_http_gateway_missing_fields_fail_closed(self):
        os.environ["WORKBENCH_DB_PATH"] = str(self.temp_path("workbench.sqlite3"))
        os.environ["WORKBENCH_MODEL_GATEWAY"] = "http"
        os.environ["WORKBENCH_MODEL_BASE_URL"] = "http://127.0.0.1:9/v1"
        with self.assertRaises(ModelGatewayError) as context:
            build_gateway()
        self.assertEqual(context.exception.code, "MODEL_CONFIG_ERROR")
        with self.assertRaises(ModelGatewayError) as context:
            ProcessingService(start_worker=False)
        self.assertEqual(context.exception.code, "MODEL_CONFIG_ERROR")
        os.environ.pop("WORKBENCH_MODEL_BASE_URL")
        os.environ["WORKBENCH_MODEL_NAME"] = "demo-model"
        with self.assertRaises(ModelGatewayError) as context:
            build_gateway()
        self.assertEqual(context.exception.code, "MODEL_CONFIG_ERROR")

    def test_unknown_gateway_fails_closed_without_fixture_fallback(self):
        os.environ["WORKBENCH_DB_PATH"] = str(self.temp_path("workbench.sqlite3"))
        os.environ["WORKBENCH_MODEL_GATEWAY"] = "unknown-provider"
        with self.assertRaises(ModelGatewayError) as context:
            build_gateway()
        self.assertEqual(context.exception.code, "MODEL_GATEWAY_UNSUPPORTED")
        with self.assertRaises(ModelGatewayError) as context:
            ProcessingService(start_worker=False)
        self.assertEqual(context.exception.code, "MODEL_GATEWAY_UNSUPPORTED")

    def test_create_app_fails_closed_on_invalid_gateway_config(self):
        os.environ["WORKBENCH_DB_PATH"] = str(self.temp_path("workbench.sqlite3"))
        os.environ["CASE_FACT_PROCESSING_AUTOSTART"] = "0"
        # 先以临时 DB 和默认 fixture 导入，避免模块级 create_app 触碰仓库 var/。
        from app.main import create_app

        os.environ["WORKBENCH_MODEL_GATEWAY"] = "http"
        os.environ["WORKBENCH_MODEL_BASE_URL"] = "http://127.0.0.1:9/v1"
        with self.assertRaises(ModelGatewayError):
            create_app()
        os.environ["WORKBENCH_MODEL_GATEWAY"] = "bogus"
        with self.assertRaises(ModelGatewayError) as context:
            create_app()
        self.assertEqual(context.exception.code, "MODEL_GATEWAY_UNSUPPORTED")

    def test_http_gateway_does_not_read_config_env_in_constructor(self):
        os.environ["WORKBENCH_MODEL_BASE_URL"] = "http://127.0.0.1:9/v1"
        os.environ["WORKBENCH_MODEL_NAME"] = "env-model"
        gateway = HttpModelGateway()
        self.assertIsNone(gateway.base_url)
        self.assertIsNone(gateway.model)
        with self.assertRaises(ModelGatewayError) as context:
            gateway.generate({"case_id": "none"})
        self.assertEqual(context.exception.code, "MODEL_CONFIG_ERROR")


class SingletonFingerprintTests(ConfigTestBase):
    def test_processing_service_singleton_rebuilds_when_settings_change(self):
        os.environ["WORKBENCH_DB_PATH"] = str(
            self.temp_path("first", "workbench.sqlite3")
        )
        os.environ["CASE_FACT_PROCESSING_AUTOSTART"] = "0"
        os.environ["WORKBENCH_MAX_MODEL_TASKS_PER_CASE"] = "2"
        first = get_processing_service()
        self.assertIs(get_processing_service(), first)
        self.assertEqual(first.max_model_tasks_per_case, 2)

        os.environ["WORKBENCH_MAX_MODEL_TASKS_PER_CASE"] = "1"
        second = get_processing_service()
        self.assertIsNot(second, first)
        self.assertEqual(second.max_model_tasks_per_case, 1)

        script = self.temp_path("custom", "tables.py")
        os.environ["WORKBENCH_TABLES_SCRIPT"] = str(script)
        third = get_processing_service()
        self.assertIsNot(third, second)
        self.assertEqual(third.skill_runner.script_path, script)

        os.environ["WORKBENCH_MODEL_GATEWAY"] = "http"
        os.environ["WORKBENCH_MODEL_BASE_URL"] = "http://127.0.0.1:9/v1"
        os.environ["WORKBENCH_MODEL_NAME"] = "model-a"
        fourth = get_processing_service()
        self.assertIsNot(fourth, third)
        self.assertIsInstance(fourth.gateway, HttpModelGateway)
        self.assertEqual(fourth.gateway.model, "model-a")

        os.environ["WORKBENCH_MODEL_NAME"] = "model-b"
        fifth = get_processing_service()
        self.assertIsNot(fifth, fourth)
        self.assertEqual(fifth.gateway.model, "model-b")

        os.environ["WORKBENCH_DB_PATH"] = str(
            self.temp_path("second", "workbench.sqlite3")
        )
        sixth = get_processing_service()
        self.assertIsNot(sixth, fifth)
        self.assertEqual(
            sixth.db_path,
            self.temp_path("second", "processing.sqlite3"),
        )


class DeadConfigCleanupTests(ConfigTestBase):
    def test_runtime_dir_and_dead_storage_probe_removed(self):
        os.environ["WORKBENCH_RUNTIME_DIR"] = str(self.temp_path("runtime"))
        os.environ["WORKBENCH_DB_PATH"] = str(self.temp_path("workbench.sqlite3"))
        settings = get_settings()
        self.assertFalse(hasattr(settings, "runtime_dir"))
        self.assertFalse(hasattr(settings_module, "DEFAULT_RUNTIME_DIR"))
        self.assertFalse(hasattr(storage_module, "_resolve_settings_data_dir"))
        self.assertEqual(
            settings.processing_db_path,
            self.temp_path("processing.sqlite3"),
        )


if __name__ == "__main__":
    unittest.main()
