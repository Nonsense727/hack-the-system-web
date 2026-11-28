"""Team browser for the private Hugging Face dataset (raw crawls, Parquet, pipeline outputs, bundles).

The HF token lives only on the server (environment variable HF_TOKEN, e.g. Vercel project settings) and is never
sent to the browser. Teammates authenticate with a shared team password (environment variable TEAM_KEY), sent as
the X-Team-Key header. Without both variables the routes answer 503 "not configured".
The dataset holds raw source files, some with personal data: it stays private and this is team-only.

  /api/hf/tree?path=       folders and files under a path (sizes)
  /api/hf/preview?path=    a Parquet / CSV / JSON file: columns, row count and the first rows
  /api/hf/file?path=       the file itself, up to MAX_FILE bytes (the serverless response limit)
"""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import pathlib
import re
import tempfile
import urllib.error
import urllib.parse
import urllib.request

REPO = os.environ.get("HF_DATASET", "Nonsense727/hack-the-system-data")
API = "https://huggingface.co"
MAX_FILE = 4_000_000            # bytes returned by /file (Vercel's response limit is 4.5 MB)
MAX_PREVIEW = 300_000_000       # bytes downloaded to /tmp for a preview
PREVIEW_ROWS = 50
CACHE = pathlib.Path(tempfile.gettempdir()) / "hf_preview"
SAFE_PATH = re.compile(r"[\w\-./ ()А-Яа-яЁёӨөҮү,+@&']{0,400}")


class NotConfigured(Exception):
    pass


class Forbidden(Exception):
    pass


class BadPath(Exception):
    pass


class TooLarge(Exception):
    pass


def authorize(key: str | None) -> None:
    team, token = os.environ.get("TEAM_KEY"), os.environ.get("HF_TOKEN")
    if not team or not token:
        raise NotConfigured()
    if not key or not hmac.compare_digest(key.encode(), team.encode()):
        raise Forbidden()


def clean(path: str) -> str:
    path = (path or "").strip().strip("/")
    if ".." in path.split("/") or not SAFE_PATH.fullmatch(path):
        raise BadPath(path)
    return path


def _get(url: str, *, raw: bool = False, limit: int | None = None):
    req = urllib.request.Request(url, headers={"Authorization": "Bearer " + os.environ["HF_TOKEN"],
                                               "User-Agent": "hackathon-research"})
    try:
        with urllib.request.urlopen(req, timeout=25) as r:
            if limit is not None:
                length = int(r.headers.get("Content-Length") or 0)
                if length > limit:
                    raise TooLarge(length)
                data = r.read(limit + 1)
                if len(data) > limit:
                    raise TooLarge(len(data))
                return data, r.headers.get("Content-Type", "application/octet-stream")
            data = r.read()
            return data if raw else json.loads(data)
    except urllib.error.HTTPError as error:
        if error.code in (401, 403):
            raise NotConfigured() from error
        if error.code == 404:
            raise BadPath("not found") from error
        raise


def _quote(path: str) -> str:
    return urllib.parse.quote(path, safe="/")


def tree(path: str) -> dict:
    path = clean(path)
    items = _get(f"{API}/api/datasets/{REPO}/tree/main/{_quote(path)}" if path else f"{API}/api/datasets/{REPO}/tree/main")
    rows = [{"path": i["path"], "name": i["path"].rsplit("/", 1)[-1], "type": i.get("type"),
             "size": (i.get("lfs") or {}).get("size", i.get("size"))} for i in items if i.get("path") != ".gitattributes"]
    rows.sort(key=lambda r: (r["type"] != "directory", r["name"].lower()))
    return {"repo": REPO, "path": path, "items": rows}


def file(path: str) -> tuple[bytes, str, str]:
    path = clean(path)
    if not path:
        raise BadPath(path)
    data, mime = _get(f"{API}/datasets/{REPO}/resolve/main/{_quote(path)}", limit=MAX_FILE)
    return data, mime, path.rsplit("/", 1)[-1]


def preview(path: str) -> dict:
    import duckdb
    path = clean(path)
    kind = path.rsplit(".", 1)[-1].lower()
    if kind not in ("parquet", "csv", "json", "jsonl", "geojson"):
        raise BadPath("preview supports parquet, csv, json, jsonl")
    CACHE.mkdir(parents=True, exist_ok=True)
    local = CACHE / (hashlib.sha1(path.encode()).hexdigest() + "." + kind)
    if not local.exists():
        data, _ = _get(f"{API}/datasets/{REPO}/resolve/main/{_quote(path)}", limit=MAX_PREVIEW)
        local.write_bytes(data)
    reader = {"parquet": "read_parquet", "csv": "read_csv_auto", "json": "read_json_auto",
              "jsonl": "read_json_auto", "geojson": "read_json_auto"}[kind]
    with duckdb.connect() as db:
        rel = f"{reader}('{str(local).replace(chr(39), chr(39) * 2)}')"
        columns = [(c[0], c[1]) for c in db.execute(f"DESCRIBE SELECT * FROM {rel}").fetchall()]
        total = db.execute(f"SELECT count(*) FROM {rel}").fetchone()[0]
        rows = db.execute(f"SELECT * FROM {rel} LIMIT {PREVIEW_ROWS}").fetchall()
    def cell(v):
        text = v if isinstance(v, (int, float, bool)) or v is None else str(v)
        return text[:300] if isinstance(text, str) else text
    return {"path": path, "columns": [{"name": n, "type": t} for n, t in columns], "total": total,
            "rows": [[cell(v) for v in row] for row in rows]}
