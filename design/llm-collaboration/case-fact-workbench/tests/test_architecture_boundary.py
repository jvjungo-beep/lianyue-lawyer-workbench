"""Read-only architectural boundary tests for batch 4 (D18/D19/D20).

These tests are intentionally static/read-only and use a temporary TMPDIR for
the standalone-script subprocess check. They never touch a database, network,
real case files, or the external A repository working tree.
"""
from __future__ import annotations

import importlib.util
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

sys.dont_write_bytecode = True

WORKBENCH_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = WORKBENCH_ROOT.parents[2]
SCRIPT_PATH = WORKBENCH_ROOT / "scripts" / "check_mvp_boundaries.py"
DEFAULT_A_ROOT = Path(
    "/Users/zhou/Downloads/ds workstation/lianyue workstation/"
    "lianyue-lawyer-workbench-git"
)


def _load_check_script():
    spec = importlib.util.spec_from_file_location("_check_mvp_boundaries_test_mod", str(SCRIPT_PATH))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _residue_snapshot():
    snapshot = set()
    for path in REPO_ROOT.rglob("*"):
        if ".git" in path.parts:
            continue
        if path.name == "__pycache__" or ".sqlite" in path.name or path.name.endswith(".pyc"):
            snapshot.add(str(path))
    return snapshot


class ArchitectureBoundaryTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.module = _load_check_script()
        cls.results = cls.module.run_checks()
        cls.by_id = {item["id"]: item for item in cls.results}

    def _assert_check_passed(self, check_id):
        self.assertIn(check_id, self.by_id, "缺少检查项: %s" % check_id)
        result = self.by_id[check_id]
        self.assertEqual(
            result["status"],
            "PASS",
            "%s 未通过: %s" % (check_id, result["detail"]),
        )

    def test_standalone_script_exit_zero_and_read_only(self):
        before = _residue_snapshot()
        with tempfile.TemporaryDirectory(prefix="workbench-boundary-") as tmpdir:
            env = dict(os.environ)
            env["PYTHONDONTWRITEBYTECODE"] = "1"
            env["TMPDIR"] = tmpdir
            completed = subprocess.run(
                [sys.executable, str(SCRIPT_PATH)],
                cwd=tmpdir,
                env=env,
                capture_output=True,
                text=True,
                encoding="utf-8",
                timeout=60,
            )
        self.assertEqual(
            completed.returncode,
            0,
            "standalone boundary check 失败:\n%s\n%s" % (completed.stdout, completed.stderr),
        )
        output = completed.stdout
        self.assertIn("SUMMARY PASS=", output)
        self.assertNotIn("[FAIL]", output)
        self.assertIn("[PASS] product_no_http_provider_or_a_bridge", output)
        self.assertIn("[PASS] skill_runner_only_tables_py", output)
        self.assertIn("[PASS] default_fixture_and_gateway_fail_closed", output)
        self.assertIn("[PASS] frontend_api_base_contract", output)
        self.assertIn("reader_runtime_manifest_hashes", output)
        self.assertIn("branch_untouched_a_and_old_project", output)
        self.assertIn("negative_replacement_contract", output)
        self.assertIn("[PASS] boundary_docs", output)
        self.assertIn("external_a_skill_readonly", output)
        after = _residue_snapshot()
        self.assertEqual(
            sorted(after - before),
            [],
            "边界检查在仓库内新增了 sqlite/__pycache__ 残留: %s" % sorted(after - before),
        )

    def test_product_has_no_http_provider_or_a_bridge(self):
        self._assert_check_passed("product_no_http_provider_or_a_bridge")

    def test_skill_runner_only_calls_tables_py(self):
        self._assert_check_passed("skill_runner_only_tables_py")

    def test_default_provider_gateway_and_fail_closed(self):
        self._assert_check_passed("default_fixture_and_gateway_fail_closed")

    def test_frontend_api_base_contract_unchanged(self):
        self._assert_check_passed("frontend_api_base_contract")

    def _assert_check_passed_or_skipped(self, check_id):
        self.assertIn(check_id, self.by_id, "缺少检查项: %s" % check_id)
        self.assertIn(
            self.by_id[check_id]["status"],
            ("PASS", "SKIP"),
            "%s 未通过: %s" % (check_id, self.by_id[check_id]["detail"]),
        )

    def test_reader_runtime_manifest_hashes(self):
        # 迁入主工作台仓库后无源交付库根旧项目 legal-fact-chronology：允许如实 SKIP。
        self._assert_check_passed_or_skipped("reader_runtime_manifest_hashes")

    def test_branch_does_not_modify_old_project(self):
        # 迁入后的仓库无源交付库基线提交/根旧项目：允许如实 SKIP。
        self._assert_check_passed_or_skipped("branch_untouched_a_and_old_project")

    def test_external_a_skill_readonly_contract(self):
        result = self.by_id.get("external_a_skill_readonly")
        self.assertIsNotNone(result)
        self.assertNotEqual(result["status"], "FAIL", result["detail"])
        configured = (os.environ.get("A_WORKBENCH_ROOT") or "").strip()
        local_exists = (Path(configured).expanduser() if configured else DEFAULT_A_ROOT).is_dir()
        if result["status"] == "SKIP":
            if local_exists:
                self.fail("本机 A-root 存在但 external_a_skill_readonly 被 SKIP: %s" % result["detail"])
            self.skipTest(result["detail"])
        self.assertEqual(result["status"], "PASS", result["detail"])

    def test_negative_replacement_contract_differences(self):
        # D20 后续决定已直接替换旧技能；源交付期负向对比不再适用，允许如实 SKIP。
        self._assert_check_passed_or_skipped("negative_replacement_contract")

    def test_boundary_docs_and_decision_ledger_exist(self):
        self._assert_check_passed("boundary_docs")


if __name__ == "__main__":
    unittest.main()
