"""JSON-schema validation of the contracts and of the validator itself."""

from __future__ import annotations

import glob
import json
import os
import unittest

from .base import REPO, SRC  # noqa: F401  (sys.path side effect)

from platformula import schema as schema_mod


class TestSchemaValidator(unittest.TestCase):
    def test_type_required_pattern(self):
        sch = {
            "type": "object",
            "required": ["a"],
            "properties": {"a": {"type": "string", "pattern": "^x"}},
            "additionalProperties": False,
        }
        self.assertEqual(schema_mod.validate({"a": "xy"}, sch), [])
        self.assertTrue(schema_mod.validate({}, sch))
        self.assertTrue(schema_mod.validate({"a": "y"}, sch))
        self.assertTrue(schema_mod.validate({"a": "xy", "b": 1}, sch))

    def test_ref_enum_items(self):
        sch = {
            "definitions": {"leaf": {"type": "integer", "minimum": 1}},
            "type": "object",
            "properties": {
                "kind": {"enum": ["a", "b"]},
                "list": {"type": "array", "items": {"$ref": "#/definitions/leaf"}, "minItems": 1},
            },
        }
        self.assertEqual(schema_mod.validate({"kind": "a", "list": [1, 2]}, sch), [])
        self.assertTrue(schema_mod.validate({"kind": "c", "list": [1]}, sch))
        self.assertTrue(schema_mod.validate({"kind": "a", "list": [0]}, sch))
        self.assertTrue(schema_mod.validate({"kind": "a", "list": []}, sch))

    def test_integer_is_not_bool(self):
        self.assertTrue(schema_mod.validate(True, {"type": "integer"}))
        self.assertEqual(schema_mod.validate(3, {"type": "integer"}), [])


class TestContractSchemas(unittest.TestCase):
    def schemas(self):
        out = []
        for pattern in ("protocols/**/*.schema.json", "threadlocker/*.schema.json", "registry/**/*.schema.json"):
            out += glob.glob(os.path.join(REPO, pattern), recursive=True)
        return sorted(out)

    def test_every_schema_uses_supported_keywords_only(self):
        self.assertGreaterEqual(len(self.schemas()), 5)
        for path in self.schemas():
            with self.subTest(path=path):
                doc = schema_mod.load_schema(path)
                unsupported = schema_mod.unsupported_keywords(doc)
                self.assertEqual(unsupported, [], "%s uses unsupported keywords %s" % (path, unsupported))

    def test_registry_instances_validate(self):
        sch = schema_mod.load_schema(os.path.join(REPO, "registry", "resources", "resource.schema.json"))
        for name in ("storage-adapters.json", "capabilities.json"):
            path = os.path.join(REPO, "registry", "resources", name)
            with self.subTest(name=name), open(path, encoding="utf-8") as fh:
                self.assertEqual(schema_mod.validate(json.load(fh), sch), [])

    def test_schema_ids_are_unique(self):
        ids = [schema_mod.load_schema(p).get("$id") for p in self.schemas()]
        self.assertTrue(all(ids), "every schema needs an $id")
        self.assertEqual(len(ids), len(set(ids)))
