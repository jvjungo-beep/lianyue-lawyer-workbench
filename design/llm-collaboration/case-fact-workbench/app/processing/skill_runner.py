"""Subprocess runner for the real case-fact-reader tables.py build/check."""
import json
import os
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

SKILL_VERSION = "case-fact-reader-mvp-v1"
PROMPT_VERSION = "tables-draft-v1"


def utc_now():
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


class SkillValidationError(RuntimeError):
    def __init__(self, code, message, check_result=None):
        super(SkillValidationError, self).__init__("%s: %s" % (code, message))
        self.code = code
        self.message = message
        self.check_result = check_result or {}


def resolve_tables_script():
    from app.settings import get_settings  # type: ignore

    return Path(get_settings().tables_script).expanduser()


class SkillRunner(object):
    def __init__(self, script_path=None, python_executable=None, timeout=60):
        if script_path:
            resolved_script = Path(script_path).expanduser()
        else:
            resolved_script = resolve_tables_script()
        self.script_path = resolved_script
        self.python_executable = python_executable or sys.executable
        self.timeout = timeout

    def _run(self, arguments):
        environment = dict(os.environ)
        environment["PYTHONIOENCODING"] = "utf-8"
        return subprocess.run(
            [self.python_executable, str(self.script_path)] + arguments,
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=self.timeout,
            env=environment,
        )

    def run_build(self, draft, text, artifact_dir):
        artifact_dir = Path(artifact_dir)
        artifact_dir.mkdir(parents=True, exist_ok=True)

        draft_path = artifact_dir / "model_input.json"
        text_path = artifact_dir / "source_text.txt"
        markdown_path = artifact_dir / "tables.md"
        check_path = artifact_dir / "check_result.json"

        draft_path.write_text(
            json.dumps(draft, ensure_ascii=False, indent=2, sort_keys=True),
            encoding="utf-8",
        )
        text_path.write_text(text, encoding="utf-8")
        if markdown_path.exists():
            markdown_path.unlink()

        if not self.script_path.exists():
            raise SkillValidationError(
                "SKILL_SCRIPT_MISSING", "未找到 tables.py: %s" % self.script_path
            )

        build_result = self._run(
            [
                "build",
                str(draft_path),
                "--text",
                str(text_path),
                "--out",
                str(markdown_path),
            ]
        )
        check_result = {
            "passed": False,
            "draft_path": str(draft_path),
            "text_path": str(text_path),
            "markdown_path": str(markdown_path),
            "check_path": str(check_path),
            "build": {
                "returncode": build_result.returncode,
                "stdout": build_result.stdout.strip(),
                "stderr": build_result.stderr.strip(),
            },
            "check": None,
            "checked_at": utc_now(),
        }
        if build_result.returncode != 0:
            check_path.write_text(
                json.dumps(check_result, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
            message = (
                build_result.stderr.strip()
                or build_result.stdout.strip()
                or "tables.py build 失败"
            )
            raise SkillValidationError("SKILL_BUILD_FAILED", message, check_result)

        check_command_result = self._run(["check", str(markdown_path)])
        check_result["check"] = {
            "returncode": check_command_result.returncode,
            "stdout": check_command_result.stdout.strip(),
            "stderr": check_command_result.stderr.strip(),
        }
        check_result["checked_at"] = utc_now()
        if check_command_result.returncode != 0:
            check_path.write_text(
                json.dumps(check_result, ensure_ascii=False, indent=2),
                encoding="utf-8",
            )
            message = (
                check_command_result.stderr.strip()
                or check_command_result.stdout.strip()
                or "tables.py check 失败"
            )
            raise SkillValidationError("SKILL_CHECK_FAILED", message, check_result)

        check_result["passed"] = True
        check_path.write_text(
            json.dumps(check_result, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        markdown = markdown_path.read_text(encoding="utf-8")
        return {
            "draft_path": str(draft_path),
            "text_path": str(text_path),
            "markdown_path": str(markdown_path),
            "check_path": str(check_path),
            "markdown": markdown,
            "check_result": check_result,
            "build_stdout": build_result.stdout.strip(),
            "check_stdout": check_command_result.stdout.strip(),
        }
