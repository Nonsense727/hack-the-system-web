"""Flexible read API: shape any response yourself, without touching the backend.

1. Dataset endpoint   GET /api/v1/datasets/<name>?select=a,b&<column>=<op>.<value>&order=-col&limit=&offset=
   ops: eq neq gt gte lt lte like (use * or % as wildcard) in (comma list) is (null | notnull)
   e.g. /api/v1/datasets/signals?select=au2,period,zscore&zscore=gte.3&period=like.2024*&order=-zscore&limit=20
2. Query files        GET /api/v1/queries/<name>?<param>=<value>
   Every queries/<name>.sql is an endpoint. Header comments describe it and declare parameters:
       -- Top districts by risk for one period.
       -- @param period VARCHAR = 2024
       -- @param limit INTEGER = 20
       SELECT ... WHERE period = $period LIMIT $limit
   Dataset names (risk, signals, flags, ...) are SQL views. Parameters are always bound, never pasted.

Both return {"columns": [...], "rows": [{...}], "count", "total"?} or CSV with format=csv.
Identifiers are checked against schema.json, so user input never becomes SQL text.
"""
from __future__ import annotations

import csv
import io
import re

from server import data as D

QUERIES = D.ROOT / "queries"
NAME = re.compile(r"[a-z][a-z0-9_]{0,63}\Z")
PARAM = re.compile(r"--\s*@param\s+([a-z_][a-z0-9_]*)\s+(VARCHAR|INTEGER|BIGINT|DOUBLE|BOOLEAN)(?:\s*=\s*(.*?))?\s*$",
                   re.I)
OPS = {"eq": "=", "neq": "<>", "gt": ">", "gte": ">=", "lt": "<", "lte": "<="}
RESERVED = {"select", "order", "limit", "offset", "format", "count"}
MAX_LIMIT = 10_000


class BadRequest(ValueError):
    """Client error -> HTTP 400."""


class NotFound(LookupError):
    """Unknown dataset or query -> HTTP 404."""


def _one(params: dict, key: str, default=None):
    values = params.get(key)
    return values[-1] if values else default


def _int(value, name, low, high):
    if not re.fullmatch(r"[0-9]{1,9}", str(value)):
        raise BadRequest(f"{name} must be a non-negative integer")
    number = int(value)
    if not low <= number <= high:
        raise BadRequest(f"{name} must be between {low} and {high}")
    return number


def _rows(result) -> dict:
    columns = [c[0] for c in result.description]
    rows = [dict(zip(columns, row)) for row in result.fetchall()]
    return {"columns": columns, "rows": rows, "count": len(rows)}


def to_csv(payload: dict) -> bytes:
    out = io.StringIO()
    writer = csv.DictWriter(out, fieldnames=payload["columns"])
    writer.writeheader()
    writer.writerows(payload["rows"])
    return out.getvalue().encode("utf-8")


# ---------------------------------------------------------------------------------------- datasets
def filters(params: dict, types: dict, reserved=RESERVED) -> tuple[list, list]:
    """WHERE parts and bound arguments for `<column>=<op>.<value>` parameters (ops eq neq gt gte lt lte like in is)."""
    where, args = [], []
    for key, values in params.items():
        if key in reserved:
            continue
        if key not in types:
            raise BadRequest(f"unknown filter column '{key}'")
        for raw in values:
            op, _, value = raw.partition(".") if "." in raw and raw.split(".", 1)[0] in {*OPS, "like", "in", "is"} \
                else ("eq", "", raw)
            cast = f"CAST(? AS {types[key]})"
            if op in OPS:
                where.append(f'"{key}" {OPS[op]} {cast}')
                args.append(value)
            elif op == "like":
                where.append(f'CAST("{key}" AS VARCHAR) ILIKE ?')
                args.append(value.replace("*", "%"))
            elif op == "in":
                items = [v for v in value.split(",") if v != ""]
                if not items:
                    raise BadRequest(f"{key}=in. needs at least one value")
                where.append(f'"{key}" IN ({", ".join([cast] * len(items))})')
                args.extend(items)
            elif op == "is" and value in ("null", "notnull"):
                where.append(f'"{key}" IS {"NOT " if value == "notnull" else ""}NULL')
            else:
                raise BadRequest(f"bad filter {key}={raw}; use is.null or is.notnull")
    return where, args


def dataset_query(db, name: str, params: dict) -> dict:
    spec = D.schema()["datasets"].get(name)
    if spec is None:
        raise NotFound(f"unknown dataset '{name}' — see /api/v1/datasets")
    types = {c["name"]: c["type"] for c in spec["columns"]}
    select = _one(params, "select")
    columns = [c.strip() for c in select.split(",") if c.strip()] if select else list(types)
    for column in columns:
        if column not in types:
            raise BadRequest(f"unknown column '{column}' in select; {name} has: {', '.join(types)}")
    where, args = filters(params, types)
    order = []
    for item in (_one(params, "order") or "").split(","):
        item = item.strip()
        if not item:
            continue
        column, desc = (item[1:], True) if item.startswith("-") else (item, False)
        if column not in types:
            raise BadRequest(f"unknown order column '{column}'")
        order.append(f'"{column}" {"DESC" if desc else "ASC"} NULLS LAST')
    limit = _int(_one(params, "limit", 100), "limit", 1, MAX_LIMIT)
    offset = _int(_one(params, "offset", 0), "offset", 0, 10**9)
    clause = f" WHERE {' AND '.join(where)}" if where else ""
    sql = (f'SELECT {", ".join(f"{chr(34)}{c}{chr(34)}" for c in columns)} FROM "{name}"{clause}'
           f'{" ORDER BY " + ", ".join(order) if order else ""} LIMIT {limit} OFFSET {offset}')
    try:
        payload = _rows(db.execute(sql, args))
        if _one(params, "count", "true") != "false":
            payload["total"] = db.execute(f'SELECT count(*) FROM "{name}"{clause}', args).fetchone()[0]
    except Exception as error:  # conversion errors are the client's (e.g. zscore=gte.abc)
        if type(error).__name__ in ("ConversionException", "InvalidInputException", "BinderException"):
            raise BadRequest(str(error).splitlines()[0]) from None
        raise
    payload.update({"dataset": name, "limit": limit, "offset": offset})
    return payload


# ------------------------------------------------------------------------------------ query files
def parse_query(path) -> dict:
    """Read description and declared parameters from a .sql file's header comments."""
    text = path.read_text(encoding="utf-8")
    description, params = [], {}
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped:
            continue
        if not stripped.startswith("--"):
            break
        match = PARAM.match(stripped)
        if match:
            name, kind, default = match.groups()
            params[name] = {"type": kind.upper(), "default": default}
        else:
            description.append(stripped.lstrip("-").strip())
    return {"name": path.stem, "description": " ".join(d for d in description if d), "params": params, "sql": text}


def list_queries() -> list:
    return [{k: v for k, v in parse_query(p).items() if k != "sql"} for p in sorted(QUERIES.glob("*.sql"))]


def _convert(name, kind, value):
    try:
        if kind in ("INTEGER", "BIGINT"):
            return int(value)
        if kind == "DOUBLE":
            return float(value)
        if kind == "BOOLEAN":
            if value.lower() not in ("true", "false", "1", "0"):
                raise ValueError
            return value.lower() in ("true", "1")
        return value
    except ValueError:
        raise BadRequest(f"parameter {name} must be {kind}") from None


def run_query(db, name: str, params: dict) -> dict:
    path = QUERIES / f"{name}.sql"
    if not NAME.fullmatch(name) or not path.is_file():
        raise NotFound(f"unknown query '{name}' — see /api/v1/queries")
    spec = parse_query(path)
    unknown = set(params) - set(spec["params"]) - {"format"}
    if unknown:
        raise BadRequest(f"unknown parameter(s) {sorted(unknown)}; {name} takes {sorted(spec['params'])}")
    bound = {}
    for pname, meta in spec["params"].items():
        value = _one(params, pname, meta["default"])
        if value is None:
            raise BadRequest(f"missing required parameter '{pname}'")
        bound[pname] = _convert(pname, meta["type"], value)
    try:
        payload = _rows(db.execute(spec["sql"], bound) if bound else db.execute(spec["sql"]))
    except Exception as error:
        if type(error).__name__ in ("ConversionException", "InvalidInputException"):
            raise BadRequest(str(error).splitlines()[0]) from None
        raise
    payload.update({"query": name, "params": bound})
    return payload
