"""The data bundle and DuckDB access to it.

The bundle is downloaded from the private Hugging Face dataset by `scripts/pull_data.py` into
data/<version>/ (or generated with synthetic values by `tests/fixture.py`). Every Parquet dataset
listed in schema.json becomes a SQL view with the same name, so queries can say `FROM risk`.
Set EW_DATA_DIR to read a bundle from somewhere else.
"""
from __future__ import annotations

import json
import os
import pathlib
from functools import lru_cache

import duckdb

ROOT = pathlib.Path(__file__).resolve().parents[1]
VERSION = os.environ.get("API_VERSION", "v1")
DATA = pathlib.Path(os.environ.get("EW_DATA_DIR") or ROOT / "data" / VERSION)


class MissingData(RuntimeError):
    """No bundle on disk yet."""


def _stamp() -> int:
    manifest = DATA / "manifest.json"
    if not manifest.is_file():
        raise MissingData(f"No data bundle in {DATA}. Run `make pull` (real data, needs HF_TOKEN) "
                          "or `make demo` (synthetic data).")
    return manifest.stat().st_mtime_ns


@lru_cache(maxsize=8)
def _json(name: str, stamp: int):
    return json.loads((DATA / name).read_text(encoding="utf-8"))


def manifest() -> dict:
    return _json("manifest.json", _stamp())


def schema() -> dict:
    return _json("schema.json", _stamp())


def texts() -> dict:
    return _json("texts.json", _stamp())


def raw(name: str) -> bytes:
    """A non-tabular bundle file (boundaries.geojson, graph.json, ...) exactly as published."""
    if name not in schema()["files"]:
        raise KeyError(name)
    return (DATA / name).read_bytes()


def etag(scope: str = "") -> str:
    m = manifest()
    return f'W/"{m["version"]}-{m["generated_at"]}{"-" + scope if scope else ""}"'


def connect() -> duckdb.DuckDBPyConnection:
    """In-memory DuckDB with one view per dataset. Cheap: views only read Parquet metadata."""
    db = duckdb.connect(config={"threads": "4"})
    for name, spec in schema()["datasets"].items():
        path = str(DATA / spec["file"]).replace("'", "''")
        db.execute(f"CREATE VIEW \"{name}\" AS SELECT * FROM read_parquet('{path}')")
    return db
