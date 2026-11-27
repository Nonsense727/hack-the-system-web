"""Tests always run on the synthetic bundle (tests/fixture.py), never on real data."""
from __future__ import annotations

import json
import os
import pathlib
import sys
import tempfile
import threading
import urllib.error
import urllib.parse
import urllib.request

import pytest

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from tests.fixture import build  # noqa: E402

FIXTURE = build(pathlib.Path(tempfile.mkdtemp(prefix="ew-fixture-")) / "v1")
os.environ["EW_DATA_DIR"] = str(FIXTURE)          # must be set before server.data is imported


class Client:
    def __init__(self, base):
        self.base = base

    def get(self, path, headers=None):
        safe = urllib.parse.quote(path, safe=":/?&=%,*;-._~+")   # spaces/Cyrillic -> percent-encoded
        request = urllib.request.Request(self.base + safe, headers=headers or {})
        try:
            with urllib.request.urlopen(request) as response:
                return response.status, dict(response.headers), response.read()
        except urllib.error.HTTPError as error:
            return error.code, dict(error.headers), error.read()

    def json(self, path, expect=200):
        status, _, body = self.get(path)
        assert status == expect, (path, status, body[:300])
        return json.loads(body)


@pytest.fixture(scope="session")
def client():
    from http.server import ThreadingHTTPServer

    from server.app import Handler
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    yield Client(f"http://127.0.0.1:{server.server_port}")
    server.shutdown()
