"""运行配置。

`Settings` 是唯一配置源：所有环境变量读取、别名优先级与取值校验都在本模块
完成，处理服务、网关、SkillRunner 与存储层只消费 `Settings` 快照。配置保持
无状态读取，便于测试通过环境变量切换到临时 SQLite 与 fixture 目录；不读取
任何凭据文件。
"""
from __future__ import annotations

import os
import warnings
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, List, Optional, Tuple

APP_ROOT = Path(__file__).resolve().parent
PROJECT_ROOT = APP_ROOT.parent
# 默认落到用户本机私有目录，绝不能回退到代码仓库工作树（真实案卷/事实数据不得入库目录）。
DEFAULT_DATA_DIR = Path.home() / ".litigation-harness" / "case-fact-workbench"
DEFAULT_DATABASE_PATH = DEFAULT_DATA_DIR / "workbench.sqlite3"
DEFAULT_FIXTURES_DIR = PROJECT_ROOT / "fixtures"
DEFAULT_STATIC_DIR = APP_ROOT / "static"
DEFAULT_SKILL_ROOT = PROJECT_ROOT.parent / "case-fact-reader"
DEFAULT_MAX_MODEL_TASKS_PER_CASE = 50
DEFAULT_MAX_MODEL_ATTEMPTS_PER_UNIT = 3


class ConfigurationError(ValueError):
    """配置值非法或不完整时抛出的明确错误。"""

    def __init__(self, code: str, message: str):
        super(ConfigurationError, self).__init__("%s: %s" % (code, message))
        self.code = code
        self.message = message


class ConfigurationWarning(RuntimeWarning):
    """配置别名冲突但可确定优先级时的明确告警。"""


def _read_env(name: str) -> Optional[str]:
    value = os.environ.get(name)
    if value is None or value.strip() == "":
        return None
    return value.strip()


def _select_env(
    primary_names: Iterable[str],
    legacy_names: Iterable[str] = (),
) -> Tuple[Optional[str], Optional[str]]:
    """按“新规范名优先于旧别名”选择环境变量；冲突时发出明确告警。"""
    ordered: List[Tuple[str, str]] = []
    for name in primary_names:
        value = _read_env(name)
        if value is not None:
            ordered.append((name, value))
    for name in legacy_names:
        value = _read_env(name)
        if value is not None:
            ordered.append((name, value))
    if not ordered:
        return None, None
    chosen_name, chosen_value = ordered[0]
    conflicts = [(name, value) for name, value in ordered[1:] if value != chosen_value]
    if conflicts:
        details = "、".join("%s=%r" % (name, value) for name, value in conflicts)
        warnings.warn(
            "配置冲突：%s=%r 与 %s 不一致，按 WORKBENCH_* 优先于 CASE_FACT_* 的规则采用 %s"
            % (chosen_name, chosen_value, details, chosen_name),
            ConfigurationWarning,
            stacklevel=3,
        )
    return chosen_name, chosen_value


def _env_path(default: Path, primary_names: Iterable[str], legacy_names: Iterable[str] = ()) -> Path:
    _, value = _select_env(primary_names, legacy_names)
    if value is None:
        return default
    return Path(value).expanduser()


def _env_text(primary_names: Iterable[str], legacy_names: Iterable[str] = ()) -> Optional[str]:
    _, value = _select_env(primary_names, legacy_names)
    return value


def _validate_positive_int(value, source, code):
    if isinstance(value, bool):
        raise ConfigurationError(
            code,
            "%s 必须是正整数，当前为 %r" % (source, value),
        )
    if isinstance(value, int):
        parsed = value
    elif isinstance(value, str):
        try:
            parsed = int(value.strip())
        except (TypeError, ValueError):
            raise ConfigurationError(
                code,
                "%s 必须是正整数，当前为 %r" % (source, value),
            )
    else:
        try:
            parsed = int(value)
        except (TypeError, ValueError):
            raise ConfigurationError(
                code,
                "%s 必须是正整数，当前为 %r" % (source, value),
            )
        if parsed != value:
            raise ConfigurationError(
                code,
                "%s 必须是正整数，当前为 %r" % (source, value),
            )
    if parsed <= 0:
        raise ConfigurationError(
            code,
            "%s 必须是正整数，当前为 %r" % (source, value),
        )
    return parsed


def validate_max_model_tasks_per_case(value, source: str = "max_model_tasks_per_case") -> int:
    """校验每案模型任务上限必须是正整数；非法值一律明确拒绝。"""
    return _validate_positive_int(
        value, source, "INVALID_MAX_MODEL_TASKS_PER_CASE"
    )


def validate_max_model_attempts_per_unit(
    value, source: str = "max_model_attempts_per_unit"
) -> int:
    """校验每单元模型尝试上限必须是正整数；非法值一律明确拒绝。"""
    return _validate_positive_int(
        value, source, "INVALID_MAX_MODEL_ATTEMPTS_PER_UNIT"
    )


@dataclass(frozen=True)
class Settings:
    """应用配置快照。"""

    app_root: Path
    project_root: Path
    database_path: Path
    processing_db_path: Path
    fixtures_dir: Path
    static_dir: Path
    skill_root: Path
    tables_script: Path
    max_model_tasks_per_case: int = DEFAULT_MAX_MODEL_TASKS_PER_CASE
    model_gateway: str = "fixture"
    model_base_url: Optional[str] = None
    model_name: Optional[str] = None
    max_model_attempts_per_unit: int = DEFAULT_MAX_MODEL_ATTEMPTS_PER_UNIT

    def __post_init__(self):
        validate_max_model_tasks_per_case(
            self.max_model_tasks_per_case, source="max_model_tasks_per_case"
        )
        validate_max_model_attempts_per_unit(
            self.max_model_attempts_per_unit,
            source="max_model_attempts_per_unit",
        )

    @property
    def db_path(self) -> Path:
        """`database_path` 的常用别名。"""
        return self.database_path

    @property
    def tables_path(self) -> Path:
        """真实 Skill 的 tables.py 路径别名。"""
        return self.tables_script

    def configuration_fingerprint(self):
        """用于默认服务单例检测配置变化的最小指纹。"""
        return (
            str(self.database_path),
            str(self.processing_db_path),
            str(self.tables_script),
            self.max_model_tasks_per_case,
            self.max_model_attempts_per_unit,
            self.model_gateway,
            self.model_base_url or "",
            self.model_name or "",
        )


def get_settings() -> Settings:
    """读取当前环境配置。

    不做缓存，确保测试切换环境变量后立即生效。优先级统一为：
    `WORKBENCH_*` 优先于旧别名 `CASE_FACT_*`。
    """
    data_dir_value = _env_text(
        ("WORKBENCH_DATA_DIR",),
        ("CASE_FACT_WORKBENCH_DATA_DIR",),
    )
    data_dir = Path(data_dir_value).expanduser() if data_dir_value else None
    has_data_dir = data_dir is not None
    default_database_path = (
        data_dir / "workbench.sqlite3" if data_dir is not None else DEFAULT_DATABASE_PATH
    )
    database_path = _env_path(
        default_database_path,
        ("WORKBENCH_DB_PATH", "WORKBENCH_DATABASE_PATH"),
        ("CASE_FACT_WORKBENCH_DB",),
    )
    processing_db_value = _env_text(
        ("WORKBENCH_PROCESSING_DB",),
        ("CASE_FACT_PROCESSING_DB",),
    )
    if processing_db_value is not None:
        processing_db_path = Path(processing_db_value).expanduser()
    elif has_data_dir:
        processing_db_path = data_dir / "processing.sqlite3"
    else:
        processing_db_path = database_path.parent / "processing.sqlite3"

    fixtures_dir = _env_path(DEFAULT_FIXTURES_DIR, ("WORKBENCH_FIXTURES_DIR",))
    static_dir = _env_path(DEFAULT_STATIC_DIR, ("WORKBENCH_STATIC_DIR",))
    skill_root = _env_path(
        DEFAULT_SKILL_ROOT,
        ("WORKBENCH_SKILL_ROOT",),
        ("CASE_FACT_SKILL_ROOT",),
    )
    tables_script = _env_path(
        skill_root / "scripts" / "tables.py",
        ("WORKBENCH_TABLES_SCRIPT",),
        ("CASE_FACT_TABLES_SCRIPT",),
    )

    max_name, max_value = _select_env(
        ("WORKBENCH_MAX_MODEL_TASKS_PER_CASE", "WORKBENCH_MODEL_TASKS_PER_CASE"),
        ("CASE_FACT_MAX_MODEL_TASKS_PER_CASE",),
    )
    if max_value is None:
        max_tasks = DEFAULT_MAX_MODEL_TASKS_PER_CASE
    else:
        max_tasks = validate_max_model_tasks_per_case(max_value, source=max_name or "")

    attempts_name, attempts_value = _select_env(
        (
            "WORKBENCH_MAX_MODEL_ATTEMPTS_PER_UNIT",
            "WORKBENCH_MODEL_ATTEMPTS_PER_UNIT",
        ),
        ("CASE_FACT_MAX_MODEL_ATTEMPTS_PER_UNIT",),
    )
    if attempts_value is None:
        max_attempts = DEFAULT_MAX_MODEL_ATTEMPTS_PER_UNIT
    else:
        max_attempts = validate_max_model_attempts_per_unit(
            attempts_value, source=attempts_name or ""
        )

    gateway_value = (
        _env_text(("WORKBENCH_MODEL_GATEWAY",), ("CASE_FACT_MODEL_GATEWAY",))
        or "fixture"
    )
    model_gateway = gateway_value.strip().lower() or "fixture"
    model_base_url = _env_text(
        ("WORKBENCH_MODEL_BASE_URL",), ("CASE_FACT_MODEL_BASE_URL",)
    )
    model_name = _env_text(
        ("WORKBENCH_MODEL_NAME",), ("CASE_FACT_MODEL_NAME",)
    )
    return Settings(
        app_root=APP_ROOT,
        project_root=PROJECT_ROOT,
        database_path=database_path,
        processing_db_path=processing_db_path,
        fixtures_dir=fixtures_dir,
        static_dir=static_dir,
        skill_root=skill_root,
        tables_script=tables_script,
        max_model_tasks_per_case=max_tasks,
        max_model_attempts_per_unit=max_attempts,
        model_gateway=model_gateway,
        model_base_url=model_base_url,
        model_name=model_name,
    )


def reset_settings_cache() -> None:
    """兼容显式重置调用；当前配置不缓存。"""
    return None
