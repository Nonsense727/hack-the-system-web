"""Key findings for the journalist tab (/api/tool/findings), computed from the published bundle only.

Each block is a list of rows with the numbers behind it, so the page can show and link them. Risk signals point
to places to check; they are not evidence of wrongdoing.
"""
from __future__ import annotations

from server import data as D
from server.dashboard import clean_number, parse_json

UB = ("01101", "01104", "01107", "01110", "01113", "01116", "01119", "01122", "01125")


def _rows(db, sql, args=()):
    res = db.execute(sql, args)
    cols = [c[0] for c in res.description]
    return [{k: clean_number(v) if isinstance(v, float) else v for k, v in zip(cols, r)} for r in res.fetchall()]


def _have(db) -> set:
    rows = D.manifest().get("rows") or {}
    tables = {r[0] for r in db.execute("SELECT table_name FROM information_schema.tables").fetchall()}
    return {t for t in tables if rows.get(t, 1) > 0}


def findings(db) -> dict:
    have = _have(db)
    m = D.manifest()
    year = db.execute("SELECT max(period) FROM risk WHERE length(period) = 4").fetchone()[0]
    out = {"year": year, "generated_at": m.get("generated_at"), "rows": m.get("rows", {})}
    top = _rows(db, """SELECT au2, au1_name, au2_name, risk, n_signals, top_signals FROM risk WHERE period = ?
                       ORDER BY risk DESC LIMIT 8""", [year])
    for r in top:
        r["signals"] = [s.get("signal_id") for s in parse_json(r.pop("top_signals"), [])][:3]
    out["top_risk"] = top
    out["ub"] = _rows(db, f"""SELECT r.au2, r.au2_name, r.risk, r.n_signals,
                                     (SELECT count(*) FROM risk x WHERE x.period = r.period AND x.risk > r.risk) + 1 AS rank
                              FROM risk r WHERE r.period = ? AND r.au2 IN ({", ".join("?" * len(UB))}) ORDER BY r.risk DESC""",
                      [year, *UB])
    out["auction_signals"] = _rows(db, """SELECT s.signal_id, s.au2, p.au2_name, p.au1_name, s.period, s.value, s.baseline, s.zscore, s.n
                                          FROM signals s JOIN places p USING (au2)
                                          WHERE s.signal_id LIKE 'S18%' AND s.zscore >= 3 ORDER BY s.zscore DESC, s.value DESC LIMIT 8""")
    if "auction_pairs" in have:
        out["companions"] = _rows(db, """SELECT winner_entity, companion_entity, together, cover_auctions, soums, first_year, last_year,
                                                start_value_mnt, id_gap FROM auction_pairs ORDER BY cover_auctions DESC LIMIT 8""")
    out["officers"] = _rows(db, """SELECT s.au2, p.au2_name, s.period, s.zscore, s.evidence FROM signals s JOIN places p USING (au2)
                                   WHERE s.signal_id = 'S17_officer_pattern' ORDER BY s.zscore DESC LIMIT 8""")
    for r in out["officers"]:
        offs = parse_json(r.pop("evidence"), {}).get("officers") or []
        r["officers"] = [{"name": o.get("name"), "n": o.get("n"), "dims": list((o.get("dims") or {}).keys())} for o in offs[:3]]
    out["signal_catalog"] = _rows(db, """
        SELECT s.signal_id, count(*) AS n, count(*) FILTER (WHERE s.zscore >= 3) AS strong, count(DISTINCT s.au2) AS soums, count(DISTINCT s.au2) FILTER (WHERE s.zscore >= 3) AS strong_soums,
               arg_max(s.au2, s.zscore) AS top_au2, arg_max(s.period, s.zscore) AS top_period, max(s.zscore) AS top_z
        FROM signals s GROUP BY 1""")
    names = dict(db.execute("SELECT au2, au2_name || ' (' || au1_name || ')' FROM places").fetchall())
    for r in out["signal_catalog"]:
        r["top_name"] = names.get(r["top_au2"])
    if "hom_declarations" in have:
        out["declarations"] = _rows(db, """
            WITH last AS (SELECT *, row_number() OVER (PARTITION BY hom_name ORDER BY year DESC) rn FROM hom_declarations)
            SELECT officer_key, hom_name, au2, position, year, assets_total, assets_change, income_cumulative, parcels
            FROM last WHERE rn = 1 AND assets_change IS NOT NULL ORDER BY assets_change - coalesce(income_cumulative, 0) DESC""")
        out["declarants"] = db.execute("SELECT count(DISTINCT hom_name) FROM hom_declarations").fetchone()[0]
    return out
