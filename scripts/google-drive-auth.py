#!/usr/bin/env python3
"""
One-time Google Drive consent for the skills-memory sync.

Run this once on a machine with a browser. It performs the OAuth2 loopback
flow for an "installed app" client and prints the environment variables the
control plane needs. Only the refresh token is ever stored; the control plane
exchanges it for short-lived access tokens at sync time.

    python scripts/google-drive-auth.py --client-id XXX --client-secret YYY

Setup in the Google Cloud console, once:
  1. Create (or pick) a project and enable the **Google Drive API**.
  2. APIs & Services → Credentials → Create credentials → OAuth client ID.
  3. Application type: **Desktop app**. Copy the client id and secret.
  4. If the consent screen is in "Testing", add your own Google account under
     "Test users" or consent will be refused.

--- On the scope, which is a real trade-off ---

Least privilege here would be `drive.file`: access limited to files this app
itself created. But that scope cannot see files *other* applications put in
the folder — which is precisely the point of a shared source of truth. If
another assistant drops `coffee-order.md` into the memory folder, a
`drive.file` token is blind to it.

So the default is the broader `drive` scope, which can read and write
everything in the account's Drive. That is a genuine expansion of access and
you should decide deliberately:

  --scope drive        (default) full Drive; cross-tool sync works
  --scope drive.file   app-created files only; other tools' files are invisible

If you want the narrow scope AND cross-tool sync, the practical answer is to
skip Drive's API entirely: point PF1_MEMORY_LOCAL_DIR at a folder that Drive
Desktop (or Syncthing) already replicates. The sync engine treats a local
directory as a first-class remote, and no OAuth token exists to over-grant.
"""

from __future__ import annotations

import argparse
import http.server
import json
import secrets
import socketserver
import sys
import threading
import urllib.parse
import urllib.request
import webbrowser

AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"

SCOPES = {
    "drive": "https://www.googleapis.com/auth/drive",
    "drive.file": "https://www.googleapis.com/auth/drive.file",
}


class _Catcher(http.server.BaseHTTPRequestHandler):
    """Catches the single redirect Google makes back to localhost."""
    code: str | None = None
    state: str | None = None
    error: str | None = None

    def do_GET(self):  # noqa: N802
        parsed = urllib.parse.urlparse(self.path)
        params = urllib.parse.parse_qs(parsed.query)
        _Catcher.code = (params.get("code") or [None])[0]
        _Catcher.state = (params.get("state") or [None])[0]
        _Catcher.error = (params.get("error") or [None])[0]
        body = (b"<html><body style='font-family:sans-serif;padding:3rem'>"
                b"<h2>You can close this tab.</h2>"
                b"<p>Consent captured; return to the terminal.</p></body></html>")
        self.send_response(200)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):  # silence the default request logging
        pass


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__,
                                 formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--client-id", required=True)
    ap.add_argument("--client-secret", required=True)
    ap.add_argument("--scope", choices=sorted(SCOPES), default="drive",
                    help="drive (default, needed for cross-tool sync) or drive.file")
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--folder", default="PlatFormula Memory",
                    help="Drive folder name for the memory files")
    ap.add_argument("--no-browser", action="store_true",
                    help="print the URL instead of trying to open a browser")
    args = ap.parse_args()

    redirect_uri = f"http://localhost:{args.port}"
    state = secrets.token_urlsafe(24)
    auth_query = urllib.parse.urlencode({
        "client_id": args.client_id,
        "redirect_uri": redirect_uri,
        "response_type": "code",
        "scope": SCOPES[args.scope],
        # Google only returns a refresh token with these two together, and
        # only on the first consent unless prompt=consent forces it.
        "access_type": "offline",
        "prompt": "consent",
        "state": state,
    })
    auth_url = f"{AUTH_URL}?{auth_query}"

    socketserver.TCPServer.allow_reuse_address = True
    server = socketserver.TCPServer(("127.0.0.1", args.port), _Catcher)
    thread = threading.Thread(target=server.handle_request, daemon=True)
    thread.start()

    print(f"\nScope requested: {SCOPES[args.scope]}")
    if args.scope == "drive":
        print("  (full Drive access — see the note at the top of this script)")
    print("\nOpen this URL and grant access:\n")
    print(f"  {auth_url}\n")
    if not args.no_browser:
        try:
            webbrowser.open(auth_url)
        except Exception:
            pass

    print(f"Waiting for the redirect on {redirect_uri} …")
    thread.join(timeout=300)
    server.server_close()

    if _Catcher.error:
        print(f"\nGoogle returned an error: {_Catcher.error}", file=sys.stderr)
        return 1
    if not _Catcher.code:
        print("\nTimed out waiting for consent.", file=sys.stderr)
        return 1
    if _Catcher.state != state:
        # Guards against a stray or forged callback landing on this port.
        print("\nState mismatch — discarding the response.", file=sys.stderr)
        return 1

    data = urllib.parse.urlencode({
        "code": _Catcher.code,
        "client_id": args.client_id,
        "client_secret": args.client_secret,
        "redirect_uri": redirect_uri,
        "grant_type": "authorization_code",
    }).encode()
    try:
        with urllib.request.urlopen(
            urllib.request.Request(TOKEN_URL, data=data,
                                   headers={"Content-Type": "application/x-www-form-urlencoded"})
        ) as resp:
            payload = json.load(resp)
    except urllib.error.HTTPError as e:
        print(f"\nToken exchange failed: HTTP {e.code}\n{e.read().decode()[:400]}", file=sys.stderr)
        return 1

    refresh = payload.get("refresh_token")
    if not refresh:
        print("\nGoogle did not return a refresh token. This usually means the "
              "account already consented — revoke access at "
              "https://myaccount.google.com/permissions and run this again.",
              file=sys.stderr)
        return 1

    print("\nSuccess. Add these to backend/.env (never commit them):\n")
    print(f"PF1_DRIVE_CLIENT_ID={args.client_id}")
    print(f"PF1_DRIVE_CLIENT_SECRET={args.client_secret}")
    print(f"PF1_DRIVE_REFRESH_TOKEN={refresh}")
    print(f"PF1_DRIVE_FOLDER={args.folder}")
    print("PF1_MEMORY_REMOTE=gdrive")
    print("\nThen: curl -X POST localhost:8001/api/memory/sync -d '{}' "
          "-H 'content-type: application/json'")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
