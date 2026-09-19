"""Format-agnostic extraction of links, citations and artifacts from AI exports.

Deliberately generic: providers change their export shapes constantly, so the
extractors walk the document and classify by *shape*, recording the JSON pointer
of every hit as provenance instead of assuming a schema.
"""

from __future__ import annotations

import re
from typing import Any, Dict, Iterable, List, Optional

from .urlcanon import canonicalize
from .util import extract_urls, sha256_text, truncate, walk

URL_KEYS = ("url", "link", "href", "uri", "source_url", "canonical_url", "page_url")
TITLE_KEYS = ("title", "name", "page_title", "heading", "site_name", "attribution")
SNIPPET_KEYS = ("snippet", "text", "quote", "description", "content", "summary", "excerpt")

CITATION_HINTS = ("citation", "reference", "footnote", "grounding")
WEB_HINTS = ("search", "web", "result", "browsing", "tool_result", "retrieval")

_CODE_FENCE = re.compile(r"^```([^\n`]*)\n(.*?)^```[ \t]*$", re.S | re.M)
_MD_LINK = re.compile(r"\[[^\]]*\]\((<?)(https?://[^\s\)>]+)\1\)")


def _classify(pointer: str) -> str:
    low = pointer.lower()
    if any(h in low for h in CITATION_HINTS):
        return "citation"
    if any(h in low for h in WEB_HINTS):
        return "web_source"
    return "url"


def link_records(obj: Any, pointer_prefix: str = "$") -> List[Dict[str, Any]]:
    """Every URL-bearing node in a JSON document, with its pointer retained."""
    out: List[Dict[str, Any]] = []
    seen = set()
    for pointer, node in walk(obj, pointer_prefix):
        if isinstance(node, dict):
            url = None
            url_key = None
            for key in URL_KEYS:
                value = node.get(key)
                if isinstance(value, str) and ("://" in value or value.startswith("www.")):
                    url, url_key = value.strip(), key
                    break
            if not url:
                continue
            kind = _classify(pointer)
            rec = {
                "url": url,
                "canonical_url": canonicalize(url),
                "title": _first(node, TITLE_KEYS),
                "snippet": truncate(_first(node, SNIPPET_KEYS), 500),
                "pointer": "%s.%s" % (pointer, url_key),
                "kind": kind,
                "discovered_from": "json_field:%s" % url_key,
            }
            key = (rec["url"], rec["pointer"])
            if key not in seen:
                seen.add(key)
                out.append(rec)
        elif isinstance(node, str) and len(node) <= 200000:
            if "http" not in node and "www." not in node:
                continue
            for url in extract_urls(node):
                rec = {
                    "url": url,
                    "canonical_url": canonicalize(url),
                    "title": None,
                    "snippet": None,
                    "pointer": pointer,
                    "kind": _classify(pointer) if pointer != pointer_prefix else "url",
                    "discovered_from": "text_scan",
                }
                key = (rec["url"], rec["pointer"])
                if key not in seen:
                    seen.add(key)
                    out.append(rec)
    return out


def _first(node: Dict[str, Any], keys: Iterable[str]) -> Optional[str]:
    for key in keys:
        value = node.get(key)
        if isinstance(value, str) and value.strip():
            return value.strip()
    return None


def text_links(text: str, pointer: str) -> List[Dict[str, Any]]:
    """URLs in message prose: bare URLs plus markdown link targets."""
    out: List[Dict[str, Any]] = []
    seen = set()
    for url in extract_urls(text or ""):
        if url in seen:
            continue
        seen.add(url)
        out.append(
            {
                "url": url,
                "canonical_url": canonicalize(url),
                "title": None,
                "snippet": None,
                "pointer": pointer,
                "kind": "url",
                "discovered_from": "message_text",
            }
        )
    for _, url in _MD_LINK.findall(text or ""):
        if url in seen:
            continue
        seen.add(url)
        out.append(
            {
                "url": url,
                "canonical_url": canonicalize(url),
                "title": None,
                "snippet": None,
                "pointer": pointer,
                "kind": "url",
                "discovered_from": "markdown_link",
            }
        )
    return out


def code_artifacts(text: str, pointer: str) -> List[Dict[str, Any]]:
    """Fenced code blocks become first-class artifacts with their own hashes."""
    out: List[Dict[str, Any]] = []
    for match in _CODE_FENCE.finditer(text or ""):
        info = (match.group(1) or "").strip()
        body = match.group(2)
        if not body.strip():
            continue
        language = info.split()[0] if info else None
        out.append(
            {
                "kind": "code",
                "language": language or None,
                "title": None,
                "content": body,
                "content_sha256": sha256_text(body),
                "size": len(body.encode("utf-8")),
                "pointer": "%s#codeblock@%d" % (pointer, match.start()),
                "discovered_from": "fenced_code_block",
            }
        )
    return out


def structured_artifacts(obj: Any, pointer_prefix: str = "$") -> List[Dict[str, Any]]:
    """Provider artifact objects (Claude artifacts, canvas/canmore documents)."""
    out: List[Dict[str, Any]] = []
    for pointer, node in walk(obj, pointer_prefix):
        if not isinstance(node, dict):
            continue
        low = pointer.lower()
        is_artifact_ptr = "artifact" in low or "canvas" in low or "canmore" in low
        has_marker = node.get("type") in ("artifact", "application/vnd.ant.code") or "artifact_id" in node
        if not (is_artifact_ptr or has_marker):
            continue
        content = node.get("content") or node.get("text") or node.get("body")
        if not isinstance(content, str) or not content.strip():
            continue
        out.append(
            {
                "kind": "artifact",
                "language": node.get("language") or node.get("lang"),
                "title": node.get("title") or node.get("name"),
                "content": content,
                "content_sha256": sha256_text(content),
                "size": len(content.encode("utf-8")),
                "pointer": pointer,
                "discovered_from": "structured_artifact",
                "provider_artifact_id": node.get("artifact_id") or node.get("id"),
            }
        )
    return out
