"""pla-ingest-ai — normalize AI exports into threads / sources / artifacts.

Rules held by this module:
  * originals in exports/incoming are opened read-only and never moved,
    rewritten or deleted;
  * every emitted object carries a provenance record pointing back to the
    source file sha256 + JSON pointer (or archive member);
  * re-ingesting the same bytes is idempotent (manifest dedup by sha256).
"""

from __future__ import annotations

import io
import json
import os
import zipfile
from dataclasses import dataclass, field
from typing import Any, Dict, Iterable, List, Optional, Tuple

from . import __version__, artifacts as artifact_store, extract, parsers, provenance
from .config import Workspace
from .util import (
    append_jsonl,
    canonical_hash,
    ensure_dir,
    iter_jsonl,
    read_json,
    sha256_bytes,
    sha256_file,
    sha256_text,
    stable_id,
    utcnow,
    write_json,
)

JSON_EXT = {".json"}
JSONL_EXT = {".jsonl", ".ndjson"}
MD_EXT = {".md", ".markdown", ".txt"}
ZIP_EXT = {".zip"}
SUPPORTED_EXT = JSON_EXT | JSONL_EXT | MD_EXT | ZIP_EXT
MAX_MEMBER_BYTES = 256 * 1024 * 1024


@dataclass
class IngestResult:
    workspace: str
    started_at: str = field(default_factory=utcnow)
    finished_at: Optional[str] = None
    inputs_seen: int = 0
    inputs_ingested: int = 0
    inputs_skipped: List[Dict[str, Any]] = field(default_factory=list)
    threads: List[str] = field(default_factory=list)
    thread_paths: List[str] = field(default_factory=list)
    artifacts: int = 0
    files: int = 0
    urls: int = 0
    citations: int = 0
    web_sources: int = 0
    errors: List[Dict[str, Any]] = field(default_factory=list)

    def as_dict(self) -> Dict[str, Any]:
        return {
            "schema": "platformula.ingest-result/v1",
            "workspace": self.workspace,
            "started_at": self.started_at,
            "finished_at": self.finished_at or utcnow(),
            "inputs_seen": self.inputs_seen,
            "inputs_ingested": self.inputs_ingested,
            "inputs_skipped": self.inputs_skipped,
            "threads": sorted(set(self.threads)),
            "thread_count": len(set(self.threads)),
            "artifacts": self.artifacts,
            "files": self.files,
            "urls": self.urls,
            "citations": self.citations,
            "web_sources": self.web_sources,
            "errors": self.errors,
        }


# ----------------------------------------------------------------- scanning
def scan_inputs(incoming: str) -> List[str]:
    out: List[str] = []
    if not os.path.isdir(incoming):
        return out
    for dirpath, _dirs, files in os.walk(incoming):
        for name in sorted(files):
            if name.startswith("."):
                continue
            if os.path.splitext(name)[1].lower() in SUPPORTED_EXT:
                out.append(os.path.join(dirpath, name))
    return sorted(out)


def already_ingested(ws: Workspace) -> Dict[str, Dict[str, Any]]:
    out: Dict[str, Dict[str, Any]] = {}
    for rec in iter_jsonl(ws.ingest_manifest):
        if rec.get("source_sha256"):
            out[rec["source_sha256"]] = rec
    return out


# ------------------------------------------------------------- member walk
def _members(path: str, digest: str) -> List[Tuple[str, bytes, str]]:
    """Return [(member_name, data, ext)] without mutating the original file."""
    ext = os.path.splitext(path)[1].lower()
    if ext in ZIP_EXT:
        out: List[Tuple[str, bytes, str]] = []
        with zipfile.ZipFile(path, "r") as zf:
            for info in zf.infolist():
                if info.is_dir():
                    continue
                mext = os.path.splitext(info.filename)[1].lower()
                if info.file_size > MAX_MEMBER_BYTES:
                    continue
                with zf.open(info, "r") as fh:
                    data = fh.read()
                out.append((info.filename, data, mext))
        return out
    with open(path, "rb") as fh:
        return [(None, fh.read(), ext)]


def _decode(data: bytes) -> str:
    for encoding in ("utf-8", "utf-8-sig", "latin-1"):
        try:
            return data.decode(encoding)
        except UnicodeDecodeError:
            continue
    return data.decode("utf-8", errors="replace")


# ------------------------------------------------------------ normalization
def _thread_id(raw: Dict[str, Any], source_sha256: str) -> str:
    provider = raw.get("provider") or "generic"
    provider_thread_id = raw.get("provider_thread_id")
    if provider_thread_id:
        return stable_id("th", provider, provider_thread_id)
    return stable_id("th", provider, source_sha256, raw.get("pointer"), raw.get("title"))


def normalize_thread(
    raw: Dict[str, Any],
    ws: Workspace,
    base_prov: Dict[str, Any],
    result: IngestResult,
    store_blobs: bool = True,
) -> Dict[str, Any]:
    provider = raw.get("provider") or "generic"
    thread_id = _thread_id(raw, base_prov["source_sha256"])
    thread_prov = provenance.child(base_prov, pointer=raw.get("pointer"), provider=provider)

    messages: List[Dict[str, Any]] = []
    t_urls: List[Dict[str, Any]] = []
    t_citations: List[Dict[str, Any]] = []
    t_web: List[Dict[str, Any]] = []
    t_artifacts: List[Dict[str, Any]] = []
    t_files: List[Dict[str, Any]] = []

    for index, raw_message in enumerate(raw.get("messages") or []):
        pointer = raw_message.get("pointer") or "%s.messages[%d]" % (raw.get("pointer", "$"), index)
        message_id = stable_id("msg", thread_id, raw_message.get("provider_message_id") or index)
        msg_prov = provenance.child(base_prov, pointer=pointer, provider=provider)
        text = raw_message.get("text") or ""

        links = extract.text_links(text, pointer)
        raw_payload = raw_message.get("raw")
        if isinstance(raw_payload, (dict, list)):
            links += [
                link
                for link in extract.link_records(raw_payload, pointer)
                if link["discovered_from"] != "text_scan" or link["url"] not in {l["url"] for l in links}
            ]

        msg_urls, msg_cites, msg_web = _split_links(links)

        msg_artifacts: List[Dict[str, Any]] = []
        found = extract.code_artifacts(text, pointer)
        if isinstance(raw_payload, (dict, list)):
            found += extract.structured_artifacts(raw_payload, pointer)
        for art in found:
            stub = _store_artifact(ws, art, msg_prov, provider, thread_id, message_id, store_blobs)
            msg_artifacts.append(stub)
        msg_files = _message_files(ws, raw_payload, msg_prov, provider, thread_id, message_id, store_blobs)

        messages.append(
            {
                "message_id": message_id,
                "provider_message_id": raw_message.get("provider_message_id"),
                "index": index,
                "role": raw_message.get("role") or "unknown",
                "author": raw_message.get("author"),
                "model": raw_message.get("model"),
                "created_at": raw_message.get("created_at"),
                "text": text,
                "text_sha256": sha256_text(text),
                "urls": [u["url"] for u in msg_urls],
                "citations": msg_cites,
                "files": [f["file_id"] for f in msg_files],
                "artifacts": [a["artifact_id"] for a in msg_artifacts],
                "provenance": msg_prov,
            }
        )
        for bucket, items in ((t_urls, msg_urls), (t_citations, msg_cites), (t_web, msg_web)):
            for item in items:
                enriched = dict(item)
                enriched["message_id"] = message_id
                bucket.append(enriched)
        t_artifacts.extend(msg_artifacts)
        t_files.extend(msg_files)

    # Thread-level payload sweep: catches links/citations that live outside the
    # message array (conversation metadata, search groups, project notes).
    raw_thread = raw.get("raw")
    if isinstance(raw_thread, (dict, list)):
        message_pointers = {m.get("pointer") for m in (raw.get("messages") or [])}
        for link in extract.link_records(raw_thread, raw.get("pointer", "$")):
            if any(link["pointer"].startswith(str(p)) for p in message_pointers if p):
                continue
            link = dict(link)
            link["message_id"] = None
            if link["kind"] == "citation":
                t_citations.append(link)
            elif link["kind"] == "web_source":
                t_web.append(link)
            else:
                t_urls.append(link)

    thread = {
        "schema": "platformula.thread/v1",
        "thread_id": thread_id,
        "provider": provider,
        "provider_thread_id": raw.get("provider_thread_id"),
        "title": raw.get("title"),
        "created_at": raw.get("created_at"),
        "updated_at": raw.get("updated_at"),
        "project": raw.get("project"),
        "messages": messages,
        "files": t_files,
        "artifacts": t_artifacts,
        "urls": t_urls,
        "citations": t_citations,
        "web_sources": t_web,
        "counts": {
            "messages": len(messages),
            "files": len(t_files),
            "artifacts": len(t_artifacts),
            "urls": len(t_urls),
            "citations": len(t_citations),
            "web_sources": len(t_web),
        },
        "unrecognised_shape": bool(raw.get("unrecognised")),
        "provenance": thread_prov,
    }
    result.artifacts += len(t_artifacts)
    result.files += len(t_files)
    result.urls += len(t_urls)
    result.citations += len(t_citations)
    result.web_sources += len(t_web)
    return thread


def _split_links(links: Iterable[Dict[str, Any]]):
    urls, cites, web = [], [], []
    for link in links:
        kind = link.get("kind") or "url"
        if kind == "citation":
            cites.append(link)
        elif kind == "web_source":
            web.append(link)
        else:
            urls.append(link)
    return urls, cites, web


def _store_artifact(ws, art, prov, provider, thread_id, message_id, store_blobs):
    prov_art = provenance.child(prov, pointer=art.get("pointer"))
    content = art["content"].encode("utf-8")
    if store_blobs:
        return artifact_store.store(
            ws,
            content,
            kind=art.get("kind", "artifact"),
            provenance=prov_art,
            language=art.get("language"),
            title=art.get("title"),
            thread_id=thread_id,
            message_id=message_id,
            provider=provider,
        )
    return {
        "artifact_id": stable_id("art", art["content_sha256"]),
        "kind": art.get("kind", "artifact"),
        "language": art.get("language"),
        "title": art.get("title"),
        "size": len(content),
        "content_sha256": art["content_sha256"],
        "stored_path": None,
        "message_id": message_id,
        "provenance": prov_art,
    }


FILE_KEYS = ("attachments", "files", "file_attachments", "uploaded_files")


def _message_files(ws, raw_payload, prov, provider, thread_id, message_id, store_blobs) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    if not isinstance(raw_payload, dict):
        return out
    for key in FILE_KEYS:
        entries = raw_payload.get(key)
        if not isinstance(entries, list):
            continue
        for i, entry in enumerate(entries):
            if not isinstance(entry, dict):
                continue
            pointer = "%s.%s[%d]" % (prov.get("source_pointer") or "$", key, i)
            name = entry.get("file_name") or entry.get("name") or entry.get("id") or "file-%d" % i
            body = entry.get("extracted_content")
            file_prov = provenance.child(prov, pointer=pointer)
            content_sha = None
            stored_path = None
            if isinstance(body, str) and body:
                data = body.encode("utf-8")
                content_sha = sha256_bytes(data)
                if store_blobs:
                    stub = artifact_store.store(
                        ws,
                        data,
                        kind="file",
                        provenance=file_prov,
                        name=name,
                        mime=entry.get("file_type") or entry.get("mime_type"),
                        thread_id=thread_id,
                        message_id=message_id,
                        provider=provider,
                    )
                    stored_path = stub["stored_path"]
            out.append(
                {
                    "file_id": stable_id("file", thread_id, message_id, name, content_sha or pointer),
                    "name": name,
                    "mime": entry.get("file_type") or entry.get("mime_type"),
                    "size": entry.get("file_size") if isinstance(entry.get("file_size"), int) else None,
                    "content_sha256": content_sha,
                    "stored_path": stored_path,
                    "message_id": message_id,
                    "provenance": file_prov,
                }
            )
    return out


# -------------------------------------------------------------- persistence
def write_thread(ws: Workspace, thread: Dict[str, Any]) -> str:
    path = ws.path("threads", thread["provider"], thread["thread_id"] + ".json")
    existing = read_json(path)
    if existing:
        history = existing.get("provenance_edges") or [existing.get("provenance")]
        edge = thread["provenance"]
        if all(canonical_hash(h) != canonical_hash(edge) for h in history if h):
            history.append(edge)
        thread["provenance_edges"] = [h for h in history if h]
        thread["first_ingested_at"] = existing.get("first_ingested_at") or existing.get("ingested_at") or utcnow()
    else:
        thread["provenance_edges"] = [thread["provenance"]]
        thread["first_ingested_at"] = utcnow()
    thread["ingested_at"] = utcnow()
    write_json(path, thread)
    return path


# ------------------------------------------------------------------- driver
def ingest_path(ws: Workspace, path: str, result: IngestResult, store_blobs: bool = True) -> List[Dict[str, Any]]:
    digest = sha256_file(path)
    donor = provenance.donor_id(digest)
    threads: List[Dict[str, Any]] = []
    for member, data, ext in _members(path, digest):
        base_prov = provenance.make(
            source_file=os.path.abspath(path),
            source_sha256=digest,
            source_member=member,
            donor_id=donor,
        )
        raw_threads: List[Dict[str, Any]] = []
        try:
            if ext in JSON_EXT:
                doc = json.loads(_decode(data))
                raw_threads = parsers.parse_document(doc, "$")
            elif ext in JSONL_EXT:
                docs = [json.loads(line) for line in _decode(data).splitlines() if line.strip()]
                if docs and all(parsers._looks_like_message(d) for d in docs):
                    raw_threads = parsers.parse_generic(docs, "$")
                else:
                    for i, doc in enumerate(docs):
                        raw_threads.extend(parsers.parse_document(doc, "$[%d]" % i))
            elif ext in MD_EXT:
                raw_threads = parsers.parse_markdown(
                    _decode(data), member or os.path.basename(path), "$"
                )
            else:
                continue
        except (ValueError, UnicodeError) as exc:
            result.errors.append(
                {"path": path, "member": member, "error": "%s: %s" % (type(exc).__name__, exc)}
            )
            continue

        for raw in raw_threads:
            thread = normalize_thread(raw, ws, base_prov, result, store_blobs=store_blobs)
            threads.append(thread)
    return threads


def run(
    ws: Workspace,
    incoming: Optional[str] = None,
    *,
    force: bool = False,
    store_blobs: bool = True,
    limit: Optional[int] = None,
) -> IngestResult:
    ws.ensure()
    incoming = incoming or ws.path("incoming")
    ensure_dir(incoming)
    result = IngestResult(workspace=ws.root)
    seen = already_ingested(ws)
    manifest_records: List[Dict[str, Any]] = []

    for path in scan_inputs(incoming):
        result.inputs_seen += 1
        if limit is not None and result.inputs_ingested >= limit:
            break
        digest = sha256_file(path)
        if digest in seen and not force:
            result.inputs_skipped.append(
                {"path": path, "source_sha256": digest, "reason": "already_ingested"}
            )
            continue
        before_mtime = os.path.getmtime(path)
        threads = ingest_path(ws, path, result, store_blobs=store_blobs)
        for thread in threads:
            written = write_thread(ws, thread)
            result.threads.append(thread["thread_id"])
            result.thread_paths.append(written)
        # Non-destructive contract: the original must be byte-identical after.
        after_digest = sha256_file(path)
        if after_digest != digest or os.path.getmtime(path) != before_mtime:
            result.errors.append({"path": path, "error": "ORIGINAL_MUTATED", "before": digest, "after": after_digest})
        result.inputs_ingested += 1
        manifest_records.append(
            {
                "schema": "platformula.ingest-manifest/v1",
                "ingested_at": utcnow(),
                "path": os.path.abspath(path),
                "relpath": os.path.relpath(path, incoming),
                "source_sha256": digest,
                "size": os.path.getsize(path),
                "donor_id": provenance.donor_id(digest),
                "threads": [t["thread_id"] for t in threads],
                "thread_count": len(threads),
                "extractor": provenance.EXTRACTOR,
                "extractor_version": __version__,
                "original_verified_unchanged": after_digest == digest,
            }
        )
    if manifest_records:
        append_jsonl(ws.ingest_manifest, manifest_records)
    result.finished_at = utcnow()
    write_json(ws.path("state", "last-ingest.json"), result.as_dict())
    return result
