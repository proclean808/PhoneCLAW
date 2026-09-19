"""Provider-shape parsers. Each returns provider-neutral raw threads.

A raw thread is:
  {provider, provider_thread_id, title, created_at, updated_at, project,
   pointer, messages:[{provider_message_id, role, author, model, created_at,
                       text, pointer, raw}], raw}
"""

from __future__ import annotations

import re
from typing import Any, Dict, List, Optional

from .util import first_str, to_iso

PROVIDER_OPENAI = "openai"
PROVIDER_ANTHROPIC = "anthropic"
PROVIDER_GENERIC = "generic"
PROVIDER_MARKDOWN = "markdown"

ROLE_MAP = {
    "human": "user",
    "user": "user",
    "assistant": "assistant",
    "ai": "assistant",
    "model": "assistant",
    "system": "system",
    "tool": "tool",
    "function": "tool",
}


def normalize_role(value: Any) -> str:
    if not isinstance(value, str) or not value.strip():
        return "unknown"
    return ROLE_MAP.get(value.strip().lower(), value.strip().lower())


# ---------------------------------------------------------------- detection
def detect_provider(doc: Any) -> str:
    items = doc if isinstance(doc, list) else [doc]
    for item in items[:50]:
        if not isinstance(item, dict):
            continue
        if isinstance(item.get("mapping"), dict):
            return PROVIDER_OPENAI
        if isinstance(item.get("chat_messages"), list):
            return PROVIDER_ANTHROPIC
    if isinstance(doc, dict):
        for key in ("conversations", "threads", "chats"):
            if isinstance(doc.get(key), list):
                return detect_provider(doc[key])
    return PROVIDER_GENERIC


# ------------------------------------------------------------------ openai
def _openai_text(message: Dict[str, Any]) -> str:
    content = message.get("content")
    if not isinstance(content, dict):
        return ""
    parts = content.get("parts")
    chunks: List[str] = []
    if isinstance(parts, list):
        for part in parts:
            if isinstance(part, str):
                chunks.append(part)
            elif isinstance(part, dict):
                text = first_str(part, ("text", "content", "transcript", "prompt"))
                if text:
                    chunks.append(text)
    for key in ("text", "result", "thoughts"):
        value = content.get(key)
        if isinstance(value, str) and value.strip():
            chunks.append(value)
    return "\n\n".join(c for c in chunks if c and c.strip())


def _openai_order(mapping: Dict[str, Any]) -> List[str]:
    """Walk parent->children from the root; fall back to create_time order."""
    roots = [nid for nid, node in mapping.items() if isinstance(node, dict) and not node.get("parent")]
    ordered: List[str] = []
    seen = set()
    stack = list(reversed(sorted(roots)))
    while stack:
        nid = stack.pop()
        if nid in seen or nid not in mapping:
            continue
        seen.add(nid)
        ordered.append(nid)
        node = mapping.get(nid) or {}
        children = node.get("children") if isinstance(node, dict) else None
        if isinstance(children, list):
            for child in reversed(children):
                if child not in seen:
                    stack.append(child)
    leftovers = [nid for nid in mapping if nid not in seen]
    leftovers.sort(key=lambda n: (_ct(mapping.get(n)), n))
    return ordered + leftovers


def _ct(node: Any) -> float:
    if isinstance(node, dict):
        message = node.get("message")
        if isinstance(message, dict):
            value = message.get("create_time")
            if isinstance(value, (int, float)):
                return float(value)
    return float("inf")


def parse_openai(doc: Any, pointer: str = "$") -> List[Dict[str, Any]]:
    convs = doc if isinstance(doc, list) else [doc]
    if isinstance(doc, dict):
        for key in ("conversations", "threads", "chats"):
            if isinstance(doc.get(key), list):
                convs = doc[key]
                pointer = "%s.%s" % (pointer, key)
                break
    threads: List[Dict[str, Any]] = []
    for i, conv in enumerate(convs):
        if not isinstance(conv, dict) or not isinstance(conv.get("mapping"), dict):
            continue
        cptr = pointer if not isinstance(convs, list) else "%s[%d]" % (pointer, i)
        mapping = conv["mapping"]
        messages: List[Dict[str, Any]] = []
        for nid in _openai_order(mapping):
            node = mapping.get(nid)
            if not isinstance(node, dict):
                continue
            message = node.get("message")
            if not isinstance(message, dict):
                continue
            text = _openai_text(message)
            author = message.get("author") if isinstance(message.get("author"), dict) else {}
            meta = message.get("metadata") if isinstance(message.get("metadata"), dict) else {}
            if not text and not meta:
                continue
            messages.append(
                {
                    "provider_message_id": message.get("id") or nid,
                    "role": normalize_role(author.get("role")),
                    "author": author.get("name"),
                    "model": meta.get("model_slug") or meta.get("default_model_slug"),
                    "created_at": to_iso(message.get("create_time")),
                    "text": text,
                    "pointer": "%s.mapping.%s.message" % (cptr, nid),
                    "raw": message,
                }
            )
        threads.append(
            {
                "provider": PROVIDER_OPENAI,
                "provider_thread_id": conv.get("conversation_id") or conv.get("id"),
                "title": conv.get("title"),
                "created_at": to_iso(conv.get("create_time")),
                "updated_at": to_iso(conv.get("update_time")),
                "project": _project(conv),
                "pointer": cptr,
                "messages": messages,
                "raw": conv,
            }
        )
    return threads


# --------------------------------------------------------------- anthropic
def _anthropic_text(message: Dict[str, Any]) -> str:
    chunks: List[str] = []
    text = message.get("text")
    if isinstance(text, str) and text.strip():
        chunks.append(text)
    content = message.get("content")
    if isinstance(content, list):
        for part in content:
            if isinstance(part, dict):
                value = first_str(part, ("text", "thinking", "input_text"))
                if value and value not in chunks:
                    chunks.append(value)
            elif isinstance(part, str):
                chunks.append(part)
    return "\n\n".join(chunks)


def parse_anthropic(doc: Any, pointer: str = "$") -> List[Dict[str, Any]]:
    convs = doc if isinstance(doc, list) else [doc]
    if isinstance(doc, dict):
        for key in ("conversations", "threads", "chats"):
            if isinstance(doc.get(key), list):
                convs = doc[key]
                pointer = "%s.%s" % (pointer, key)
                break
    threads: List[Dict[str, Any]] = []
    for i, conv in enumerate(convs):
        if not isinstance(conv, dict) or not isinstance(conv.get("chat_messages"), list):
            continue
        cptr = "%s[%d]" % (pointer, i) if isinstance(convs, list) else pointer
        messages = []
        for j, message in enumerate(conv["chat_messages"]):
            if not isinstance(message, dict):
                continue
            messages.append(
                {
                    "provider_message_id": message.get("uuid") or message.get("id"),
                    "role": normalize_role(message.get("sender") or message.get("role")),
                    "author": message.get("sender"),
                    "model": message.get("model"),
                    "created_at": to_iso(message.get("created_at")),
                    "text": _anthropic_text(message),
                    "pointer": "%s.chat_messages[%d]" % (cptr, j),
                    "raw": message,
                }
            )
        threads.append(
            {
                "provider": PROVIDER_ANTHROPIC,
                "provider_thread_id": conv.get("uuid") or conv.get("id"),
                "title": conv.get("name") or conv.get("title"),
                "created_at": to_iso(conv.get("created_at")),
                "updated_at": to_iso(conv.get("updated_at")),
                "project": _project(conv),
                "pointer": cptr,
                "messages": messages,
                "raw": conv,
            }
        )
    return threads


# ----------------------------------------------------------------- generic
MESSAGE_KEYS = ("messages", "chat_messages", "turns", "history", "entries", "items")


def _looks_like_message(obj: Any) -> bool:
    if not isinstance(obj, dict):
        return False
    has_role = any(k in obj for k in ("role", "sender", "author", "speaker", "from"))
    has_text = any(k in obj for k in ("content", "text", "message", "body", "parts"))
    return has_role and has_text


def _generic_text(message: Dict[str, Any]) -> str:
    for key in ("text", "content", "message", "body"):
        value = message.get(key)
        if isinstance(value, str):
            return value
        if isinstance(value, list):
            chunks = []
            for part in value:
                if isinstance(part, str):
                    chunks.append(part)
                elif isinstance(part, dict):
                    sub = first_str(part, ("text", "content", "thinking"))
                    if sub:
                        chunks.append(sub)
            if chunks:
                return "\n\n".join(chunks)
        if isinstance(value, dict):
            sub = first_str(value, ("text", "content"))
            if sub:
                return sub
    parts = message.get("parts")
    if isinstance(parts, list):
        return "\n\n".join(p for p in parts if isinstance(p, str))
    return ""


def _project(conv: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    for key in ("project", "workspace", "folder", "gizmo"):
        value = conv.get(key)
        if isinstance(value, dict):
            return {"id": value.get("id") or value.get("uuid"), "name": value.get("name") or value.get("title")}
        if isinstance(value, str) and value.strip():
            return {"id": None, "name": value}
    for key in ("project_uuid", "project_id"):
        if isinstance(conv.get(key), str):
            return {"id": conv[key], "name": conv.get("project_name")}
    return None


def _generic_conversation(conv: Dict[str, Any], pointer: str) -> Optional[Dict[str, Any]]:
    msg_key = None
    for key in MESSAGE_KEYS:
        value = conv.get(key)
        if isinstance(value, list) and any(_looks_like_message(m) for m in value):
            msg_key = key
            break
    if msg_key is None:
        return None
    messages = []
    for j, message in enumerate(conv[msg_key]):
        if not isinstance(message, dict):
            continue
        messages.append(
            {
                "provider_message_id": message.get("id") or message.get("uuid") or message.get("message_id"),
                "role": normalize_role(
                    message.get("role") or message.get("sender") or message.get("speaker") or message.get("from")
                ),
                "author": first_str(message, ("author", "name", "sender")),
                "model": first_str(message, ("model", "model_slug")),
                "created_at": to_iso(
                    message.get("created_at") or message.get("create_time") or message.get("timestamp")
                ),
                "text": _generic_text(message),
                "pointer": "%s.%s[%d]" % (pointer, msg_key, j),
                "raw": message,
            }
        )
    return {
        "provider": PROVIDER_GENERIC,
        "provider_thread_id": first_str(conv, ("conversation_id", "thread_id", "id", "uuid", "slug")),
        "title": first_str(conv, ("title", "name", "subject")),
        "created_at": to_iso(conv.get("created_at") or conv.get("create_time")),
        "updated_at": to_iso(conv.get("updated_at") or conv.get("update_time")),
        "project": _project(conv),
        "pointer": pointer,
        "messages": messages,
        "raw": conv,
    }


def parse_generic(doc: Any, pointer: str = "$") -> List[Dict[str, Any]]:
    threads: List[Dict[str, Any]] = []
    if isinstance(doc, dict):
        for key in ("conversations", "threads", "chats"):
            if isinstance(doc.get(key), list):
                return parse_generic(doc[key], "%s.%s" % (pointer, key))
        thread = _generic_conversation(doc, pointer)
        if thread:
            return [thread]
        return [_orphan_thread(doc, pointer)]
    if isinstance(doc, list):
        if any(_looks_like_message(m) for m in doc):
            wrapper = {"messages": doc}
            thread = _generic_conversation(wrapper, pointer)
            if thread:
                thread["pointer"] = pointer
                for k, message in enumerate(thread["messages"]):
                    message["pointer"] = "%s[%d]" % (pointer, k)
                return [thread]
        for i, item in enumerate(doc):
            iptr = "%s[%d]" % (pointer, i)
            if isinstance(item, dict):
                thread = _generic_conversation(item, iptr)
                threads.append(thread or _orphan_thread(item, iptr))
        if threads:
            return threads
    return [_orphan_thread(doc, pointer)]


def _orphan_thread(doc: Any, pointer: str) -> Dict[str, Any]:
    """Unrecognised shape: keep it addressable instead of dropping it.

    Zero messages, but the raw payload is retained so link/artifact extraction
    still runs and provenance still points at the exact JSON pointer.
    """
    title = first_str(doc, ("title", "name", "subject")) if isinstance(doc, dict) else None
    return {
        "provider": PROVIDER_GENERIC,
        "provider_thread_id": first_str(doc, ("id", "uuid", "conversation_id")) if isinstance(doc, dict) else None,
        "title": title,
        "created_at": None,
        "updated_at": None,
        "project": _project(doc) if isinstance(doc, dict) else None,
        "pointer": pointer,
        "messages": [],
        "raw": doc,
        "unrecognised": True,
    }


# ---------------------------------------------------------------- markdown
_MD_ROLE_HEADING = re.compile(
    r"^(?:#{1,6}\s*|\*\*|__)?(user|human|you|assistant|ai|claude|chatgpt|gpt|system|tool)\b[:\*_\s]*$",
    re.I | re.M,
)
_MD_TITLE = re.compile(r"^#\s+(.+?)\s*$", re.M)


def parse_markdown(text: str, name: str, pointer: str = "$") -> List[Dict[str, Any]]:
    title_match = _MD_TITLE.search(text or "")
    title = title_match.group(1).strip() if title_match else name

    boundaries = [(m.start(), m.end(), m.group(1).lower()) for m in _MD_ROLE_HEADING.finditer(text or "")]
    messages: List[Dict[str, Any]] = []
    if boundaries:
        for i, (start, end, role) in enumerate(boundaries):
            stop = boundaries[i + 1][0] if i + 1 < len(boundaries) else len(text)
            body = text[end:stop].strip()
            messages.append(
                {
                    "provider_message_id": None,
                    "role": normalize_role(role),
                    "author": role,
                    "model": None,
                    "created_at": None,
                    "text": body,
                    "pointer": "%s#char@%d" % (pointer, start),
                    "raw": {"markdown_role_heading": role},
                }
            )
    else:
        messages.append(
            {
                "provider_message_id": None,
                "role": "document",
                "author": None,
                "model": None,
                "created_at": None,
                "text": text or "",
                "pointer": "%s#char@0" % pointer,
                "raw": {},
            }
        )
    return [
        {
            "provider": PROVIDER_MARKDOWN,
            "provider_thread_id": None,
            "title": title,
            "created_at": None,
            "updated_at": None,
            "project": None,
            "pointer": pointer,
            "messages": messages,
            "raw": {"markdown_source": name},
        }
    ]


def parse_document(doc: Any, pointer: str = "$") -> List[Dict[str, Any]]:
    provider = detect_provider(doc)
    if provider == PROVIDER_OPENAI:
        threads = parse_openai(doc, pointer)
        if threads:
            return threads
    if provider == PROVIDER_ANTHROPIC:
        threads = parse_anthropic(doc, pointer)
        if threads:
            return threads
    return parse_generic(doc, pointer)
