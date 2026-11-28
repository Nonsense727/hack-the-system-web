"""Vercel Python function serving the read API (/api/*) with the same Handler as `python -m server`.

vercel.json rewrites every /api/... request here (the handler sees the original path); the static dashboard
is served from dist/ (scripts/build_static.py). Data: the committed bundle data/v1, bundled via includeFiles.
"""
import os
import pathlib
import sys

os.environ.setdefault("HOME", "/tmp")             # the function filesystem is read-only except /tmp
sys.path.insert(0, str(pathlib.Path(__file__).resolve().parents[1]))

from server.app import Handler  # noqa: E402


class handler(Handler):  # noqa: N801 — Vercel looks for a BaseHTTPRequestHandler subclass named `handler`
    pass
