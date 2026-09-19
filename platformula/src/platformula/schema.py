"""Minimal, dependency-free JSON Schema (draft-07 subset) validator.

Supported: type, required, properties, patternProperties, additionalProperties,
items, enum, const, pattern, minLength, maxLength, minimum, maximum, minItems,
maxItems, uniqueItems, anyOf, oneOf, allOf, not, $ref (local "#/definitions/x").

Unsupported keywords are ignored rather than silently passing everything: the
validator reports them via `unsupported_keywords()` so tests can assert cover.
"""

from __future__ import annotations

import json
import os
import re
from typing import Any, Dict, List, Optional

SUPPORTED = {
    "$schema", "$id", "$ref", "title", "description", "definitions", "examples", "default",
    "type", "required", "properties", "patternProperties", "additionalProperties",
    "items", "enum", "const", "pattern", "minLength", "maxLength", "minimum", "maximum",
    "minItems", "maxItems", "uniqueItems", "anyOf", "oneOf", "allOf", "not",
}

_TYPES = {
    "object": dict,
    "array": list,
    "string": str,
    "boolean": bool,
    "null": type(None),
}


def _is_type(value: Any, name: str) -> bool:
    if name == "integer":
        return isinstance(value, int) and not isinstance(value, bool)
    if name == "number":
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    if name == "boolean":
        return isinstance(value, bool)
    py = _TYPES.get(name)
    if py is None:
        return False
    if py is str:
        return isinstance(value, str)
    return isinstance(value, py)


def unsupported_keywords(schema: Any) -> List[str]:
    found: List[str] = []

    def walk(node: Any, path: str) -> None:
        if isinstance(node, dict):
            for k, v in node.items():
                if path.endswith(".properties") or path.endswith(".definitions"):
                    walk(v, "%s.%s" % (path, k))
                    continue
                if k not in SUPPORTED:
                    found.append("%s.%s" % (path, k))
                walk(v, "%s.%s" % (path, k))
        elif isinstance(node, list):
            for i, v in enumerate(node):
                walk(v, "%s[%d]" % (path, i))

    walk(schema, "$")
    return found


class Validator:
    def __init__(self, schema: Dict[str, Any]):
        self.schema = schema

    def validate(self, instance: Any) -> List[str]:
        errors: List[str] = []
        self._validate(instance, self.schema, "$", errors)
        return errors

    # -- internals -----------------------------------------------------
    def _resolve(self, schema: Dict[str, Any]) -> Dict[str, Any]:
        ref = schema.get("$ref")
        if not ref:
            return schema
        if not ref.startswith("#/"):
            raise ValueError("only local $ref supported, got %r" % ref)
        node: Any = self.schema
        for part in ref[2:].split("/"):
            node = node[part]
        merged = dict(node)
        for k, v in schema.items():
            if k != "$ref":
                merged[k] = v
        return merged

    def _validate(self, inst: Any, schema: Any, path: str, errors: List[str]) -> None:
        if schema is True or schema == {}:
            return
        if schema is False:
            errors.append("%s: schema forbids any value" % path)
            return
        schema = self._resolve(schema)

        if "type" in schema:
            types = schema["type"]
            types = types if isinstance(types, list) else [types]
            if not any(_is_type(inst, t) for t in types):
                errors.append("%s: expected type %s, got %s" % (path, "|".join(types), type(inst).__name__))
                return

        if "enum" in schema and inst not in schema["enum"]:
            errors.append("%s: %r not in enum %r" % (path, inst, schema["enum"]))
        if "const" in schema and inst != schema["const"]:
            errors.append("%s: expected const %r" % (path, schema["const"]))

        if isinstance(inst, str):
            if "pattern" in schema and not re.search(schema["pattern"], inst):
                errors.append("%s: %r does not match /%s/" % (path, inst[:60], schema["pattern"]))
            if "minLength" in schema and len(inst) < schema["minLength"]:
                errors.append("%s: shorter than minLength %d" % (path, schema["minLength"]))
            if "maxLength" in schema and len(inst) > schema["maxLength"]:
                errors.append("%s: longer than maxLength %d" % (path, schema["maxLength"]))

        if isinstance(inst, (int, float)) and not isinstance(inst, bool):
            if "minimum" in schema and inst < schema["minimum"]:
                errors.append("%s: %r < minimum %r" % (path, inst, schema["minimum"]))
            if "maximum" in schema and inst > schema["maximum"]:
                errors.append("%s: %r > maximum %r" % (path, inst, schema["maximum"]))

        if isinstance(inst, dict):
            for key in schema.get("required", []):
                if key not in inst:
                    errors.append("%s: missing required property %r" % (path, key))
            props = schema.get("properties", {})
            pattern_props = schema.get("patternProperties", {})
            addl = schema.get("additionalProperties", True)
            for key, value in inst.items():
                sub_path = "%s.%s" % (path, key)
                matched = False
                if key in props:
                    matched = True
                    self._validate(value, props[key], sub_path, errors)
                for pat, sub in pattern_props.items():
                    if re.search(pat, key):
                        matched = True
                        self._validate(value, sub, sub_path, errors)
                if not matched:
                    if addl is False:
                        errors.append("%s: additional property %r not allowed" % (path, key))
                    elif isinstance(addl, dict):
                        self._validate(value, addl, sub_path, errors)

        if isinstance(inst, list):
            items = schema.get("items")
            if isinstance(items, list):
                for i, sub in enumerate(items):
                    if i < len(inst):
                        self._validate(inst[i], sub, "%s[%d]" % (path, i), errors)
            elif items is not None:
                for i, value in enumerate(inst):
                    self._validate(value, items, "%s[%d]" % (path, i), errors)
            if "minItems" in schema and len(inst) < schema["minItems"]:
                errors.append("%s: fewer than minItems %d" % (path, schema["minItems"]))
            if "maxItems" in schema and len(inst) > schema["maxItems"]:
                errors.append("%s: more than maxItems %d" % (path, schema["maxItems"]))
            if schema.get("uniqueItems"):
                seen = [json.dumps(x, sort_keys=True) for x in inst]
                if len(set(seen)) != len(seen):
                    errors.append("%s: items are not unique" % path)

        for key in ("allOf",):
            for sub in schema.get(key, []):
                self._validate(inst, sub, path, errors)
        if "anyOf" in schema:
            if not any(not self._sub_errors(inst, sub, path) for sub in schema["anyOf"]):
                errors.append("%s: does not match any of anyOf" % path)
        if "oneOf" in schema:
            hits = sum(1 for sub in schema["oneOf"] if not self._sub_errors(inst, sub, path))
            if hits != 1:
                errors.append("%s: matched %d oneOf branches (expected 1)" % (path, hits))
        if "not" in schema and not self._sub_errors(inst, schema["not"], path):
            errors.append("%s: matched forbidden 'not' schema" % path)

    def _sub_errors(self, inst: Any, schema: Any, path: str) -> List[str]:
        errs: List[str] = []
        self._validate(inst, schema, path, errs)
        return errs


def load_schema(path: str) -> Dict[str, Any]:
    with open(path, "r", encoding="utf-8") as fh:
        return json.load(fh)


def validate(instance: Any, schema: Dict[str, Any]) -> List[str]:
    return Validator(schema).validate(instance)


def validate_file(instance_path: str, schema_path: str) -> List[str]:
    with open(instance_path, "r", encoding="utf-8") as fh:
        return validate(json.load(fh), load_schema(schema_path))


def schema_registry(base: str) -> Dict[str, str]:
    """Map schema `$id` (or filename stem) -> absolute path for a directory tree."""
    out: Dict[str, str] = {}
    for dirpath, _dirs, files in os.walk(base):
        for name in files:
            if not name.endswith(".schema.json"):
                continue
            full = os.path.join(dirpath, name)
            try:
                doc = load_schema(full)
            except (OSError, ValueError):
                continue
            out[doc.get("$id") or name[: -len(".schema.json")]] = full
    return out
