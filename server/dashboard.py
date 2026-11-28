"""Endpoints used by the bundled dashboard in web/ (`/api/<route>`).

Ported from the backend's ew/app/server.py so the existing UI works unchanged, but reading the
published bundle: wording and GeoJSON are precomputed by the backend, so nothing here needs the
backend code or a spatial extension. Every function takes an open connection from server.data.connect().
Change these freely: they are the frontend's own response shapes.
"""
from __future__ import annotations

import json
import math
import re
from functools import lru_cache

from server import data as D
from server.i18n import messages, ui

PERIOD = re.compile(r"[0-9]{4}(?:-(?:0[1-9]|1[0-2]))?\Z")
AU2 = re.compile(r"[0-9]{5}\Z")
FLAG_PAGE = 250
# The scorer collapses monthly signals into years and broadcasts undated signals.
IN_PERIOD = """(period = ? OR (length(?) = 4 AND starts_with(period, ? || '-'))
                OR (length(?) = 7 AND period = left(?, 4)) OR period = 'all')"""


def clean_number(value):
    return value if isinstance(value, (float, int)) and not isinstance(value, bool) and math.isfinite(value) else None


def parse_json(value, default):
    if isinstance(value, (list, dict)):
        return value
    try:
        return json.loads(value) if value else default
    except (ValueError, TypeError):
        return default


def text_items(value):
    items = parse_json(value, [])
    return [item for item in items if isinstance(item, str) and item] if isinstance(items, list) else []


def parcel_ids(values):
    return [str(v) for v in values if re.fullmatch(r"[0-9]+", str(v))][:20] if isinstance(values, list) else []


def places(db) -> dict:
    rows = db.execute("SELECT au2, au1_name, au2_name FROM places").fetchall()
    return {code: {"province": province, "name": name} for code, province, name in rows}


def catalog(db) -> dict:
    rows = db.execute("""
        SELECT period, max(risk) FILTER (WHERE isfinite(risk))
        FROM risk WHERE regexp_full_match(period, '[0-9]{4}(-[0-9]{2})?')
        GROUP BY period ORDER BY period
    """).fetchall()
    return {"periods": [p for p, _ in rows], "max_risk": max((r for _, r in rows if r is not None), default=None),
            "demo": False, "places": places(db), "disclaimer": ui("common.disclaimer")}


def period_stability(db, period) -> dict:
    rows = db.execute("SELECT au2, top10_freq, robust FROM stability WHERE period = ?", [period]).fetchall()
    return {code: {"top10_freq": clean_number(freq), "robust": robust} for code, freq, robust in rows}


def ranking(db, period) -> list:
    rows = db.execute("""
        SELECT au2, risk FROM risk WHERE period = ?
        ORDER BY CASE WHEN isfinite(risk) THEN risk END DESC NULLS LAST, au2
    """, [period]).fetchall()
    stability = period_stability(db, period)
    return [{"au2": code, "risk": clean_number(score), "stability": stability.get(code)} for code, score in rows]


def explanation(db, period, code):
    row = db.execute("SELECT headline, bullets, checklist FROM explanations WHERE period = ? AND au2 = ?",
                     [period, code]).fetchone()
    return {"headline": row[0], "bullets": text_items(row[1]), "checklist": text_items(row[2])} if row else None


def district_checks(db, code, period) -> list:
    result = db.execute("""
        SELECT check_id, signal_id, title, mode, status, result_text, sources, request_md
        FROM checks WHERE au2 = ? AND period = ?
        ORDER BY CASE mode WHEN 'auto' THEN 1 WHEN 'partial' THEN 2 ELSE 3 END, check_id, signal_id
    """, [code, period])
    fields = [column[0] for column in result.description]
    rows = [dict(zip(fields, row)) for row in result.fetchall()]
    for row in rows:
        row["sources"] = parse_json(row["sources"], [])
    return rows


def current_alerts(db) -> dict:
    rows = db.execute("""
        SELECT au2, au1_name, au2_name, period, signal_id, signal_name, zscore, sentence, checklist, caveat,
               parcel_ids, strength, "when"
        FROM alerts ORDER BY zscore DESC NULLS LAST, period DESC, au2, signal_id
    """).fetchall()
    annual = {year: period_stability(db, year) for year in {row[3][:4] for row in rows}}
    return {"available": True, "rows": [
        {"au2": code, "au1_name": province, "au2_name": name, "period": period,
         "signal_id": sid, "signal_name": title, "zscore": clean_number(z), "sentence": sentence,
         "checklist": text_items(checks), "caveat": caveat, "parcel_ids": parcel_ids(parse_json(ids, [])),
         "strength": strength, "when": when, "annual_stability": annual[period[:4]].get(code)}
        for code, province, name, period, sid, title, z, sentence, checks, caveat, ids, strength, when in rows]}


def provisional_alerts(db) -> dict:
    result = db.execute("""
        SELECT au2, au1_name, au2_name, month, days_elapsed, count_so_far, projected, baseline, zscore,
               weekend_share, sentence, as_of, strength
        FROM alerts_live
        QUALIFY dense_rank() OVER (ORDER BY as_of DESC NULLS LAST) = 1
        ORDER BY zscore DESC NULLS LAST, au2, month
    """)
    fields = [col[0] for col in result.description]
    rows = [dict(zip(fields, (clean_number(v) if isinstance(v, (float, int)) and not isinstance(v, bool) else v
                              for v in row))) for row in result.fetchall()]
    return {"available": True, "as_of": rows[0]["as_of"] if rows else None, "rows": rows}


def alerts(db) -> dict:
    return {**current_alerts(db), "live": provisional_alerts(db)}


@lru_cache(maxsize=1)
def _caveats(stamp) -> dict:
    """Fallback caveat per signal for contributions that have no measured row in the bundle."""
    with D.connect() as db:
        return dict(db.execute("SELECT signal_id, any_value(caveat) FROM signals WHERE caveat IS NOT NULL "
                               "GROUP BY signal_id").fetchall())


def signal_detail(db, period, code) -> dict:
    risk = db.execute("SELECT risk, top_signals FROM risk WHERE period = ? AND au2 = ?", [period, code]).fetchone()
    packed = parse_json(risk[1], []) if risk else []
    top = {x["signal_id"]: x for x in packed if isinstance(x, dict) and x.get("signal_id")}
    names = D.texts().get("published_names", {})
    data, campaigns = {}, []
    rows = db.execute(f"""
        SELECT signal_id, period, value, baseline, zscore, n, evidence, sentence, caveat
        FROM signals WHERE au2 = ? AND {IN_PERIOD}
        ORDER BY signal_id, CASE WHEN isfinite(zscore) THEN zscore END DESC NULLS LAST, value DESC NULLS LAST, period
    """, [code, *([period] * 5)]).fetchall()
    for sid, when, value, baseline, z, n, evidence, sentence, caveat in rows:
        expected = top.get(sid, {}).get("period")
        chosen = sid not in data and (not expected or expected == when)
        if not chosen and sid != "S1_allocation_spike":
            continue
        ev = parse_json(evidence, {})
        if sid == "S1_allocation_spike" and ev.get("campaign_like") is True:
            campaigns.append({"period": when, "caveat": D.texts().get("campaign_caveat"),
                              **{key: clean_number(ev.get(key)) for key in ("weekend_share", "active_days", "max_per_day")}})
        # A scored year points to the actual contributing month. Other signals use their highest
        # measured z in the requested year, with the period visible.
        if not chosen:
            continue
        data[sid] = {"period": when, "value": clean_number(value), "baseline": clean_number(baseline),
                     "zscore": clean_number(z), "n": n, "reason": ev.get("reason"),
                     "sentence": sentence, "caveat": caveat, "parcel_ids": parcel_ids(ev.get("parcel_ids")),
                     "sources": ev.get("sources") or ([ev["source"]] if isinstance(ev.get("source"), str) else [])}
        if sid in ("S11a_licence_protected", "S11b_licence_holder"):
            data[sid]["licence_codes"] = [lic["code"] for lic in ev.get("licences", [])
                                          if isinstance(lic, dict) and isinstance(lic.get("code"), str)
                                          and re.fullmatch(r"[A-Z]+-[0-9]+", lic["code"])]
    fallback = _caveats(D.manifest()["generated_at"])
    result = []
    for sid in dict.fromkeys([*top, *data]):
        saved = top.get(sid, {})
        item = data.get(sid, {"sentence": None, "caveat": fallback.get(sid)})
        # The score snapshot's saved numbers stay authoritative for contributed points.
        item.update({k: saved[k] for k in ("period", "value", "baseline", "zscore", "reason")
                     if saved.get(k) is not None})
        item["parcel_ids"] = parcel_ids(saved.get("parcel_ids")) or item.get("parcel_ids", [])
        key = sid.split("_")[0]
        item.update({"id": sid, "published_name": names.get(sid),
                     "title": messages().get("ui.signal." + key, names.get(sid, ui("kind.signal"))),
                     "contributed": sid in top, "contribution": clean_number(saved.get("contrib"))})
        result.append(item)
    return {"au2": code, "period": period, "risk": clean_number(risk[0]) if risk else None, "signals": result,
            "explanation": explanation(db, period, code), "stability": period_stability(db, period).get(code),
            "campaigns": sorted(campaigns, key=lambda item: item["period"])}


def _flag_page(db, offset) -> dict:
    total, mapped = db.execute("SELECT count(*), count(geometry) FROM selection").fetchone()
    rows = db.execute("""
        SELECT parcel_id, licence_code, signal_id, period, reason, description, geometry
        FROM selection WHERE geometry IS NOT NULL
        ORDER BY signal_id, period, parcel_id, licence_code LIMIT ? OFFSET ?
    """, [FLAG_PAGE, offset]).fetchall()
    features = [{"type": "Feature", "properties": {"parcel_id": pid, "licence_code": licence, "signal_id": sid,
                                                   "period": when, "reason": why, "description": text},
                 "geometry": json.loads(geom)} for pid, licence, sid, when, why, text, geom in rows]
    end = offset + len(features)
    return {"features": features, "total": total, "mapped": mapped, "next": end if end < mapped else None}


def flags(db, period, code, offset, signal_id=None) -> dict:
    condition = "period = ? AND signal_id = ?" if signal_id else IN_PERIOD
    params = [period, signal_id] if signal_id else [period] * 5
    db.execute(f"""
        CREATE TEMP TABLE selection AS
        SELECT parcel_id, licence_code, signal_id, period, reason, description, geometry
        FROM flags WHERE au2 = ? AND {condition}
    """, [code, *params])
    return _flag_page(db, offset)


def cell_flags(db, period, code, cell_id, offset) -> dict:
    # A cell's au2 is the majority district; participating parcels may cross its boundary.
    db.execute("""
        CREATE TEMP TABLE selection AS
        WITH cell AS (SELECT xmin, xmax, ymin, ymax FROM cells WHERE period = ? AND au2 = ? AND cell_id = ?)
        SELECT f.parcel_id, NULL::VARCHAR licence_code, f.signal_id, f.period, f.reason, f.description, f.geometry
        FROM flags f CROSS JOIN cell
        WHERE f.period = ? AND f.signal_id = 'S12_new_cluster'
          AND f.lon >= cell.xmin AND f.lon < cell.xmax AND f.lat >= cell.ymin AND f.lat < cell.ymax
    """, [period, code, cell_id, period])
    return _flag_page(db, offset)


@lru_cache(maxsize=1)
def _all_cells(stamp):
    with D.connect() as db:
        rows = db.execute("SELECT au2, period, n6, cell_id, geometry FROM cells ORDER BY period, au2, cell_id").fetchall()
    features = [{"type": "Feature", "properties": {"au2": code, "period": period, "n6": n, "cell_id": cell},
                 "geometry": json.loads(geom)} for code, period, n, cell, geom in rows if geom]
    counts = [f["properties"]["n6"] for f in features if f["properties"]["n6"] is not None]
    return features, min(counts, default=None), max(counts, default=None)


def cell_layer(period) -> dict:
    features, low, high = _all_cells(D.manifest()["generated_at"])
    selected = [f for f in features if f["properties"]["period"] == period or
                (len(period) == 4 and f["properties"]["period"].startswith(period + "-"))]
    return {"type": "FeatureCollection", "available": bool(features), "min_n6": low, "max_n6": high,
            "features": selected}


OFFICER_METRICS = ("max_parcels_day", "high_value_share", "high_use_share", "in_licence_share", "noncompetitive_share",
                   "before_app_share", "flagged_share", "risky_company_parcels")
OFFICER_PEER_MIN = 10


def officers(db, code) -> dict:
    """Responsible officers of one soum/district with each metric's percentile among all officers
    (>= OFFICER_PEER_MIN crawled parcels), so the UI can highlight what is unusual."""
    result = db.execute("SELECT * FROM officers WHERE au2 = ? ORDER BY parcels DESC, officer", [code])
    fields = [c[0] for c in result.description]
    rows = [dict(zip(fields, r)) for r in result.fetchall()]
    cols = ", ".join(OFFICER_METRICS)
    peers = db.execute(f"SELECT {cols} FROM officers WHERE parcels >= ?", [OFFICER_PEER_MIN]).fetchall()
    columns = {m: sorted(v for v in (row[i] for row in peers) if v is not None) for i, m in enumerate(OFFICER_METRICS)}
    for row in rows:
        for key in ("companies", "licences", "flag_signals", "parcel_ids"):
            row[key] = parse_json(row.get(key), [] if key != "flag_signals" else {})
        row["percentile"] = {}
        for m in OFFICER_METRICS:
            value, ref = row.get(m), columns[m]
            if value is not None and ref and row["parcels"] >= OFFICER_PEER_MIN:
                row["percentile"][m] = round(sum(v < value for v in ref) / len(ref), 3)   # strictly below: ties at 0 are not "high"
        for key, value in list(row.items()):
            if isinstance(value, float):
                row[key] = clean_number(value)
    return {"au2": code, "peer_officers": len(peers), "officers": rows}


AUCTION_LIST = 40


def _records(result) -> list[dict]:
    fields = [c[0] for c in result.description]
    return [{k: clean_number(v) if isinstance(v, float) else v for k, v in zip(fields, row)} for row in result.fetchall()]


def auctions(db, code) -> dict:
    """Land-exchange (MLE.MN) auctions of one soum/district: competition per year next to the national
    shares, the auctions flagged by S18 and the always-losing companion pairs that met here.
    Bidders are the exchange's own entity numbers; they are never resolved."""
    per_year = """
        SELECT year, count(*) ended, count(*) FILTER (WHERE participants >= 1) with_participants,
               count(*) FILTER (WHERE single_participant) single_participant,
               count(*) FILTER (WHERE participants >= 2 AND n_bidders >= 1) multi_bid,
               count(*) FILTER (WHERE ghost_bidders) ghost_bidders,
               count(*) FILTER (WHERE winner_entity IS NOT NULL) won,
               count(*) FILTER (WHERE cover_bidder) cover_bidder,
               median(uplift) median_uplift, sum(start_price) FILTER (WHERE participants >= 1) start_value
        FROM auctions {where} GROUP BY year ORDER BY year DESC"""
    years = _records(db.execute(per_year.format(where="WHERE au2 = ?"), [code]))
    national = {r["year"]: r for r in _records(db.execute(per_year.format(where="")))}
    for row in years:
        ref = national.get(row["year"]) or {}
        row["national"] = {
            "single_share": clean_number(ref["single_participant"] / ref["with_participants"]) if ref.get("with_participants") else None,
            "ghost_share": clean_number(ref["ghost_bidders"] / ref["multi_bid"]) if ref.get("multi_bid") else None,
            "cover_share": clean_number(ref["cover_bidder"] / ref["won"]) if ref.get("won") else None,
            "median_uplift": ref.get("median_uplift")}
    flagged_where = "au2 = ? AND (single_participant OR ghost_bidders OR cover_bidder)"
    total = db.execute(f"SELECT count(*) FROM auctions WHERE {flagged_where}", [code]).fetchone()[0]
    flagged = _records(db.execute(f"""
        SELECT auction_id, code, year, start_date, land_type, landuse_code, area_m2, start_price, final_bid, uplift, participants,
               n_bidders, winner_entity, companion_entity, single_participant, ghost_bidders, cover_bidder
        FROM auctions WHERE {flagged_where}
        ORDER BY cover_bidder DESC, ghost_bidders DESC, start_date DESC LIMIT ?""", [code, AUCTION_LIST]))
    pairs = _records(db.execute("""
        SELECT winner_entity, companion_entity, together, winner_wins, cover_auctions, soums, first_year, last_year,
               start_value_mnt, median_uplift, id_gap
        FROM auction_pairs WHERE list_contains(CAST(au2_list AS JSON)::VARCHAR[], ?)
        ORDER BY cover_auctions DESC, together DESC""", [code]))
    return {"au2": code, "years": years, "flagged": flagged, "flagged_total": total, "pairs": pairs}
