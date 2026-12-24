"""Small deterministic validator for the public fact contract."""
from __future__ import annotations

import json
import re
from pathlib import Path


def load_schema(path: Path) -> dict:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def validate_against(definition: dict, value, path: str) -> list[str]:
    errors = []
    expected = definition.get("type")
    if expected:
        allowed = expected if isinstance(expected, list) else [expected]
        checks = {
            "object": lambda x: isinstance(x, dict),
            "array": lambda x: isinstance(x, list),
            "string": lambda x: isinstance(x, str),
            "null": lambda x: x is None,
        }
        if not any(checks[t](value) for t in allowed if t in checks):
            errors.append(f"{path}: 类型应为 {expected}")
            return errors
    if "enum" in definition and value not in definition["enum"]:
        errors.append(f"{path}: 非法枚举值 {value!r}")
    if isinstance(value, str):
        if len(value) < definition.get("minLength", 0):
            errors.append(f"{path}: 字符串过短或为空")
        pattern = definition.get("pattern")
        if pattern and not re.search(pattern, value):
            errors.append(f"{path}: 格式不符合 {pattern}")
    if isinstance(value, list):
        if len(value) < definition.get("minItems", 0):
            errors.append(f"{path}: 数组不能为空")
        if definition.get("uniqueItems") and len({json.dumps(x, sort_keys=True, ensure_ascii=False) for x in value}) != len(value):
            errors.append(f"{path}: 存在重复项")
        item_def = definition.get("items")
        if item_def:
            for i, item in enumerate(value):
                errors.extend(validate_against(item_def, item, f"{path}[{i}]"))
    if isinstance(value, dict):
        for key in definition.get("required", []):
            if key not in value:
                errors.append(f"{path}: 缺少字段 {key}")
        for key, child in value.items():
            child_def = (definition.get("properties") or {}).get(key)
            if child_def:
                errors.extend(validate_against(child_def, child, f"{path}.{key}"))
    return errors


def validate_entity(kind: str, value, schema: dict, path: str) -> list[str]:
    return validate_against(schema["$defs"][kind], value, path)
