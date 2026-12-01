"""Team browser for the private Hugging Face dataset (raw crawls, Parquet, pipeline outputs, bundles).

The HF token lives only on the server (environment variable HF_TOKEN, e.g. Vercel project settings) and is never
sent to the browser. Teammates authenticate with a shared team password (environment variable TEAM_KEY), sent as
the X-Team-Key header. Without both variables the routes answer 503 "not configured".
The dataset holds raw source files, some with personal data: it stays private and this is team-only.

  /api/hf/tree?path=       folders and files under a path (sizes)
  /api/hf/preview?path=    a Parquet / CSV / JSON file: columns, row count and the first rows
  /api/hf/file?path=       the file itself, up to MAX_FILE bytes (the serverless response limit)
  /api/hf/file?path=&offset=&length=
                           one piece of a file of any size (HTTP 206, Content-Range: bytes a-b/total), length up
                           to MAX_FILE: larger files are downloaded piece by piece and joined by the caller
  /api/hf/stats?path=&group=&agg=&<col>=<op>.<value>&order=&limit=&format=csv
                           numeric statistics (GROUP BY + count/sum/avg/min/max/median/stddev/distinct) over one
                           file; path may also be bundle:<dataset> (the deployed data/v1, no download)
  POST /api/hf/upload?dest=incoming/parcel_detail_kit/<machine>/<file>.jsonl.gz
                           a teammate's crawl kit sends its gzipped result shards here (needs HF_TOKEN with write
                           access to the dataset; only that folder, only gzip, up to MAX_UPLOAD bytes)
"""
from __future__ import annotations

import hashlib
import hmac
import json
import math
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
SAFE_PATH = re.compile(r"[\w\-./ ()\[\]%А-Яа-яЁёӨөҮү,+@&']{0,400}")   # [ ] %: crawled Next.js chunk names


class NotConfigured(Exception):
    pass


class Forbidden(Exception):
    pass


class BadPath(Exception):
    pass


class TooLarge(Exception):
    pass


class ReadOnly(Exception):
    pass


UPLOAD_DEST = re.compile(r"incoming/parcel_detail_kit/[A-Za-z0-9]{1,32}/[A-Za-z0-9._-]{1,80}\.jsonl\.gz")
MAX_UPLOAD = 4_000_000


def upload(dest: str, body: bytes) -> dict:
    """Store one gzipped crawl shard in the private dataset (overwrites the same name: a resumed shard grows)."""
    from huggingface_hub import HfApi
    if not UPLOAD_DEST.fullmatch(dest or ""):
        raise BadPath("dest must be incoming/parcel_detail_kit/<machine>/<file>.jsonl.gz")
    if len(body) > MAX_UPLOAD:
        raise TooLarge(len(body))
    if body[:2] != b"\x1f\x8b":
        raise BadPath("gzip body expected")
    api = HfApi(token=os.environ["HF_TOKEN"])
    try:
        if not api.dataset_info(REPO).private:
            raise ReadOnly("refusing: dataset is not private")
        api.upload_file(path_or_fileobj=body, path_in_repo=dest, repo_id=REPO, repo_type="dataset",
                        commit_message=f"crawl kit shard {dest.rsplit('/', 2)[-2]}/{dest.rsplit('/', 1)[-1]}")
    except ReadOnly:
        raise
    except Exception as error:  # noqa: BLE001 — a read-only token answers 401/403
        if "403" in str(error) or "401" in str(error) or "Forbidden" in str(error):
            raise ReadOnly("the server's HF_TOKEN cannot write to the dataset") from error
        raise
    return {"uploaded": dest, "bytes": len(body)}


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


def _get(url: str, *, raw: bool = False, limit: int | None = None, extra: dict | None = None, meta: dict | None = None):
    req = urllib.request.Request(url, headers={"Authorization": "Bearer " + os.environ["HF_TOKEN"],
                                               "User-Agent": "hackathon-research", **(extra or {})})
    try:
        with urllib.request.urlopen(req, timeout=25) as r:
            if meta is not None:
                meta.update(status=r.status, content_range=r.headers.get("Content-Range"))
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
        if error.code == 416:
            raise BadPath("offset is past the end of the file") from error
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


CONTENT_RANGE = re.compile(r"bytes (\d+)-(\d+)/(\d+)")


def piece(path: str, offset: int, length: int) -> tuple[bytes, str, int, int]:
    """Bytes [offset, offset + length) of a file of any size: (data, name, first byte, total size).
    The serverless response limit stops /file at MAX_FILE, so big files come down in pieces of up to MAX_FILE."""
    path = clean(path)
    if not path:
        raise BadPath(path)
    if offset < 0 or not 0 < length <= MAX_FILE:
        raise BadPath(f"offset >= 0 and 0 < length <= {MAX_FILE}")
    meta: dict = {}
    data, _ = _get(f"{API}/datasets/{REPO}/resolve/main/{_quote(path)}", limit=MAX_FILE,
                   extra={"Range": f"bytes={offset}-{offset + length - 1}"}, meta=meta)
    match = CONTENT_RANGE.fullmatch(meta.get("content_range") or "")
    if meta.get("status") == 206 and match:
        first, total = int(match[1]), int(match[3])
    elif offset == 0:          # whole file is small enough: the server answered 200 without a range
        first, total = 0, len(data)
    else:
        raise BadPath("the storage did not honour the byte range")
    if first != offset:
        raise BadPath("the storage returned a different range")
    return data, path.rsplit("/", 1)[-1], first, total


READERS = {"parquet": "read_parquet", "csv": "read_csv_auto", "json": "read_json_auto", "jsonl": "read_json_auto",
           "geojson": "read_json_auto"}


def _relation(path: str) -> tuple[str, str]:
    """(clean path, DuckDB relation) for an HF file (downloaded once to /tmp) or bundle:<dataset> (local data/v1)."""
    if path.startswith("bundle:"):
        from server import data as D
        name = path.split(":", 1)[1]
        spec = D.schema()["datasets"].get(name)
        if spec is None:
            raise BadPath(f"unknown bundle dataset {name}")
        local = D.DATA / spec["file"]
        return path, f"read_parquet('{str(local).replace(chr(39), chr(39) * 2)}')"
    path = clean(path)
    kind = path.rsplit(".", 1)[-1].lower()
    if kind not in READERS:
        raise BadPath("supported files: parquet, csv, json, jsonl, geojson")
    CACHE.mkdir(parents=True, exist_ok=True)
    local = CACHE / (hashlib.sha1(path.encode()).hexdigest() + "." + kind)
    if not local.exists():
        data, _ = _get(f"{API}/datasets/{REPO}/resolve/main/{_quote(path)}", limit=MAX_PREVIEW)
        local.write_bytes(data)
    return path, f"{READERS[kind]}('{str(local).replace(chr(39), chr(39) * 2)}')"


def preview(path: str) -> dict:
    import duckdb
    path, rel = _relation(path)
    with duckdb.connect() as db:
        columns = [(c[0], c[1]) for c in db.execute(f"DESCRIBE SELECT * FROM {rel}").fetchall()]
        total = db.execute(f"SELECT count(*) FROM {rel}").fetchone()[0]
        rows = db.execute(f"SELECT * FROM {rel} LIMIT {PREVIEW_ROWS}").fetchall()
    def cell(v):
        text = v if isinstance(v, (int, float, bool)) or v is None else str(v)
        return text[:300] if isinstance(text, str) else text
    return {"path": path, "columns": [{"name": n, "type": t} for n, t in columns], "total": total,
            "rows": [[cell(v) for v in row] for row in rows]}


AGGS = {"count": "count(*)", "sum": "sum({})", "avg": "avg({})", "min": "min({})", "max": "max({})",
        "median": "median({})", "stddev": "stddev_samp({})", "distinct": "count(DISTINCT {})"}
STATS_RESERVED = {"path", "group", "agg", "order", "limit", "format", "key"}


def stats(path: str, params: dict) -> dict:
    """GROUP BY statistics over one file. agg items: count | <fn>:<column> with fn in AGGS (max 12);
    group: up to 5 columns; filters use the dataset grammar (<col>=gte.3, like.*сум*, in.a,b, is.null)."""
    import duckdb

    from server import query as Q
    path, rel = _relation(path)
    one = lambda k, d=None: (params.get(k) or [d])[-1]  # noqa: E731
    with duckdb.connect() as db:
        db.execute(f"CREATE TEMP VIEW t AS SELECT * FROM {rel}")
        types = {c[0]: c[1] for c in db.execute("DESCRIBE t").fetchall()}
        group = [g.strip() for g in (one("group") or "").split(",") if g.strip()]
        if len(group) > 5 or any(g not in types for g in group):
            raise Q.BadRequest(f"group: up to 5 of {', '.join(types)}")
        select, aliases = [f'"{g}"' for g in group], list(group)
        for item in [a.strip() for a in (one("agg") or "count").split(",") if a.strip()][:12]:
            fn, _, col = item.partition(":")
            if fn not in AGGS or (fn != "count" and col not in types) or (fn == "count" and col):
                raise Q.BadRequest(f"agg '{item}': use count or <fn>:<column>, fn in {', '.join(AGGS)}")
            alias = fn if fn == "count" else f"{fn}_{col}"
            select.append(f'{AGGS[fn].format(chr(34) + col + chr(34))} AS "{alias}"')
            aliases.append(alias)
        where, args = Q.filters(params, types, STATS_RESERVED)
        order = []
        for item in [o.strip() for o in (one("order") or "").split(",") if o.strip()]:
            name, desc = (item[1:], True) if item.startswith("-") else (item, False)
            if name not in aliases:
                raise Q.BadRequest(f"order by one of {', '.join(aliases)}")
            order.append(f'"{name}" {"DESC" if desc else "ASC"} NULLS LAST')
        if not order and group:
            order = [f'"{aliases[len(group)]}" DESC NULLS LAST']
        limit = Q._int(one("limit", 100), "limit", 1, 5000)
        sql = (f"SELECT {', '.join(select)} FROM t" + (f" WHERE {' AND '.join(where)}" if where else "")
               + (f" GROUP BY {', '.join(chr(34) + g + chr(34) for g in group)}" if group else "")
               + (f" ORDER BY {', '.join(order)}" if order else "") + f" LIMIT {limit}")
        try:
            result = db.execute(sql, args)
        except Exception as error:  # noqa: BLE001 — type errors etc. are the caller's
            if type(error).__name__ in ("ConversionException", "InvalidInputException", "BinderException"):
                raise Q.BadRequest(str(error).splitlines()[0]) from None
            raise
        columns = [c[0] for c in result.description]
        def value(v):
            if isinstance(v, float):
                return v if math.isfinite(v) else None
            return v if isinstance(v, (int, str, bool)) or v is None else str(v)
        rows = [dict(zip(columns, [value(v) for v in r])) for r in result.fetchall()]
    return {"path": path, "group": group, "columns": columns, "rows": rows, "count": len(rows),
            "schema": [{"name": n, "type": t} for n, t in types.items()]}
