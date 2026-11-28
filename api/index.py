"""Vercel Python function serving the read API (/api/*) with the same Handler as `python -m server`.

vercel.json rewrites every /api/... request here (the handler sees the original path); the static dashboard
is served from dist/ (scripts/build_static.py). Data: the committed bundle data/v1, bundled via includeFiles.
"""
import os
import pathlib
import sys

os.environ.setdefault("HOME", "/tmp")             # the function filesystem is read-only except /tmp
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from urllib.parse import parse_qsl, urlencode, urlsplit  # noqa: E402

from server.app import Handler  # noqa: E402


class handler(Handler):  # noqa: N801 — Vercel looks for a BaseHTTPRequestHandler subclass named `handler`
    def do_GET(self):
        # A rewrite may append the matched route as ?path=...; the API would read it as a filter column.
        url = urlsplit(self.path)
        query = [(k, v) for k, v in parse_qsl(url.query, keep_blank_values=True)
                 if not (k == "path" and url.path.rstrip("/").endswith(v.rstrip("/")))]
        self.path = url.path + ("?" + urlencode(query) if query else "")
        return super().do_GET()
