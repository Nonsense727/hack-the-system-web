"""The web repo against the backend's data contract (contract/schema.json).

When the backend changes the contract, the sync workflow updates contract/schema.json and runs
these tests: a query that uses a removed or renamed column fails here, before it can break the UI.
"""
from __future__ import annotations

import json
import pathlib
import re

import duckdb
import pytest

from server.query import QUERIES, parse_query

ROOT = pathlib.Path(__file__).resolve().parents[1]
SCHEMA = json.loads((ROOT / "contract/schema.json").read_text(encoding="utf-8"))
SAMPLE = {"VARCHAR": "x", "INTEGER": 1, "BIGINT": 1, "DOUBLE": 1.0, "BOOLEAN": True}


def empty_contract_db():
    db = duckdb.connect()
    for name, spec in SCHEMA["datasets"].items():
        cols = ", ".join(f'"{c["name"]}" {c["type"]}' for c in spec["columns"])
        db.execute(f'CREATE TABLE "{name}" ({cols})')
    return db


def test_contract_shape():
    assert SCHEMA["version"] == "v1"
    for name, spec in SCHEMA["datasets"].items():
        assert spec["file"] == f"{name}.parquet"
        assert all(c["type"] in SAMPLE for c in spec["columns"]), name


@pytest.mark.parametrize("path", sorted(QUERIES.glob("*.sql")), ids=lambda p: p.stem)
def test_query_compiles_against_contract(path):
    spec = parse_query(path)
    used = set(re.findall(r"\$([a-z_][a-z0-9_]*)", spec["sql"]))
    assert used == set(spec["params"]), f"declare exactly the parameters the SQL uses: {sorted(used)}"
    assert spec["description"], "start the file with a -- description line"
    params = {name: SAMPLE[meta["type"]] for name, meta in spec["params"].items()}
    empty_contract_db().execute(spec["sql"], params).fetchall()     # binder error = missing column
