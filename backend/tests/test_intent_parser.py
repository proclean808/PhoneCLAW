"""Unit tests for the rule-based intent parser.

This is the planner the assistant falls back to whenever no local model is
loaded, so on a fresh phone it *is* the assistant's understanding. It runs
in-process here — no server required.
"""
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from server import rule_based_intent, _unquote  # noqa: E402


class TestUnquote:
    @pytest.mark.parametrize("raw,expected", [
        ('"hello there"', "hello there"),
        ("'hello there'", "hello there"),
        ("hello there", "hello there"),
        ('  padded  ', "padded"),
        ('"unbalanced', '"unbalanced'),
        ("", ""),
    ])
    def test_strips_one_layer(self, raw, expected):
        assert _unquote(raw) == expected


class TestWriteIntent:
    def test_captures_content_and_path(self):
        # Regression: this used to yield content="" so every write died at the
        # gateway's required-argument check.
        step = rule_based_intent("write hello to /tmp/note.txt")
        assert step is not None
        assert step.capability_id == "fs.write"
        assert step.args == {"path": "/tmp/note.txt", "content": "hello"}

    def test_multiword_content(self):
        step = rule_based_intent("write the meeting is at noon to ~/workspace/note.txt")
        assert step.args["content"] == "the meeting is at noon"
        assert step.args["path"] == "~/workspace/note.txt"

    def test_quoted_content(self):
        step = rule_based_intent('save "buy milk" to ~/todo.txt')
        assert step.capability_id == "fs.write"
        assert step.args["content"] == "buy milk"

    def test_never_emits_empty_content(self):
        # An fs.write plan with no content is unrunnable; the parser should
        # decline rather than build one.
        for phrase in ["write to /tmp/x.txt", "save to /tmp/x.txt"]:
            step = rule_based_intent(phrase)
            assert step is None or step.args.get("content"), \
                f"{phrase!r} produced an unrunnable write: {step}"


class TestOtherIntents:
    @pytest.mark.parametrize("phrase,cap", [
        ("show me uptime", "proc.uptime"),
        ("how long has this been up", "proc.uptime"),
        ("list files in ~/workspace", "fs.list"),
        ("git status in ~/workspace", "git.status"),
        ("read /etc/hostname", "fs.read"),
        ("install package htop", "pkg.install"),
    ])
    def test_maps_to_expected_capability(self, phrase, cap):
        step = rule_based_intent(phrase)
        assert step is not None, f"no intent parsed from {phrase!r}"
        assert step.capability_id == cap

    def test_list_captures_path(self):
        step = rule_based_intent("list files in ~/workspace")
        assert step.args["path"] == "~/workspace"

    def test_unparseable_returns_none(self):
        assert rule_based_intent("what is the meaning of life") is None
