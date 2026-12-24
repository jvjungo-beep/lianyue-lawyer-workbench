"""Small deterministic validator for the public fact contract."""
from __future__ import annotations

import json
import re
from pathlib import Path


def load_schema(path: Path) -> dict:
    return json.loads(Path(path).read_text(encoding="utf-8"))


def _resolve_ref(schema: dict, reference: str) -> dict:
    if not reference.startswith("#/"):
        raise ValueError(f"仅支持本地 Schema 引用: {reference}")
    target = schema
    for part in reference[2:].split("/"):
        target = target[part.replace("~1", "/").replace("~0", "~")]
    return target


def _validate(definition: dict, value, path: str, schema: dict) -> list[str]:
    if "$ref" in definition:
        return _validate(_resolve_ref(schema, definition["$ref"]), value, path, schema)
    if "anyOf" in definition:
        if not any(not _validate(option, value, path, schema) for option in definition["anyOf"]):
            return [f"{path}: 不符合任一允许类型或结构"]
        # Continue validating sibling keywords (if any) after a successful branch.
    errors = []
    expected = definition.get("type")
    if expected:
        allowed = expected if isinstance(expected, list) else [expected]
        checks = {
            "object": lambda x: isinstance(x, dict),
            "array": lambda x: isinstance(x, list),
            "string": lambda x: isinstance(x, str),
            "integer": lambda x: isinstance(x, int) and not isinstance(x, bool),
            "number": lambda x: isinstance(x, (int, float)) and not isinstance(x, bool),
            "boolean": lambda x: isinstance(x, bool),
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
                errors.extend(_validate(item_def, item, f"{path}[{i}]", schema))
    if isinstance(value, dict):
        properties = definition.get("properties") or {}
        for key in definition.get("required", []):
            if key not in value:
                errors.append(f"{path}: 缺少字段 {key}")
        if definition.get("additionalProperties") is False:
            for key in value.keys() - properties.keys():
                errors.append(f"{path}: 未知字段 {key}")
        for key, child in value.items():
            child_def = properties.get(key)
            if child_def:
                errors.extend(_validate(child_def, child, f"{path}.{key}", schema))
    return errors


def validate_against(definition: dict, value, path: str, schema: dict | None = None) -> list[str]:
    return _validate(definition, value, path, schema or {"$defs": {}})


def validate_entity(kind: str, value, schema: dict, path: str) -> list[str]:
    errors = _validate(schema["$defs"][kind], value, path, schema)
    if kind == "person" and isinstance(value, dict) and "anonymous_key" in value:
        from .semantic_runtime import check_account
        try:
            check_account(value)
        except ValueError as exc:
            errors.append(f"{path}: {exc}")
    return errors
