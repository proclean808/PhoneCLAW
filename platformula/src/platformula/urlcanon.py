"""URL canonicalization used for source dedup.

Dedup happens on the canonical form; the raw form is always retained on the
provenance edge, so canonicalization can never lose a discovery.
"""

from __future__ import annotations

from urllib.parse import parse_qsl, urlsplit, urlunsplit, urlencode

from .util import sha256_text

TRACKING_PREFIXES = ("utm_",)
TRACKING_PARAMS = {
    "fbclid", "gclid", "gbraid", "wbraid", "msclkid", "mc_cid", "mc_eid",
    "igshid", "ref_src", "ref_url", "s_kwcid", "yclid", "_hsenc", "_hsmi",
    "vero_id", "spm", "scm",
}
DEFAULT_PORTS = {"http": "80", "https": "443"}


def canonicalize(url: str) -> str:
    """Lossy-for-dedup, deterministic canonical form. Never raises on junk."""
    if not url:
        return ""
    raw = url.strip()
    if "://" not in raw:
        if raw.lower().startswith("www."):
            raw = "http://" + raw
        elif raw.startswith("//"):
            raw = "http:" + raw
    try:
        parts = urlsplit(raw)
    except ValueError:
        return raw
    scheme = (parts.scheme or "http").lower()
    host = (parts.hostname or "").lower()
    if not host:
        return raw
    if host.startswith("www."):
        host = host[4:]
    netloc = host
    if parts.port and str(parts.port) != DEFAULT_PORTS.get(scheme):
        netloc = "%s:%d" % (host, parts.port)
    path = parts.path or "/"
    if len(path) > 1 and path.endswith("/"):
        path = path.rstrip("/") or "/"
    keep = []
    for key, value in parse_qsl(parts.query, keep_blank_values=True):
        low = key.lower()
        if low in TRACKING_PARAMS or any(low.startswith(p) for p in TRACKING_PREFIXES):
            continue
        keep.append((key, value))
    query = urlencode(sorted(keep), doseq=True)
    return urlunsplit((scheme, netloc, path, query, ""))


def content_hash(canonical_url: str) -> str:
    """Identity hash for an un-captured source: sha256 of the canonical URL.

    Kind is reported alongside as `canonical_url_sha256` so a consumer can never
    mistake this for a hash of fetched bytes.
    """
    return sha256_text(canonical_url)
