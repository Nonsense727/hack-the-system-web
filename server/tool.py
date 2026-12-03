"""Land tool API (/api/tool/...): the citizen parcel lookup and the journalist risk index.

Journalist view: pilot areas Мандал, Сэлэнгэ (04322) and Баянзүрх, Улаанбаатар (01110). Citizen view: every Ulaanbaatar
district (au1 011), with a city-wide check of land given to citizens (`citizen`). Everything is read-only over the bundle
(server.data). cadastre_parcels and officer_hom are optional contract datasets built by the backend
(ew/tool/pilot.py); without them the tool still answers from parcel_details, flags and officers and says what is
missing.

Risk index (journalist view)
  unit       grid cells of about 1.1 × 1.1 km (CELL_LAT° latitude × CELL_LON° longitude)
  parcels    cadastral parcels first registered from `since` on; bulk-import days are not allocations and are left out
  component  share of those parcels that carry at least one flag of the component's signals
             (election: registered in the 6 months before an election day, the S2 window)
  rank       percentile of each share among cells with at least MIN_PARCELS parcels (a share of 0 scores 0)
  index      mean of the component percentiles (equal weights; the browser re-weights and tests the rank's stability)
The index ranks places to look at first. It is not evidence of wrongdoing.
"""
from __future__ import annotations

import json
import math
import re
from functools import lru_cache
from statistics import median

from server import data as D
from server.dashboard import clean_number, parse_json

PILOT = ("04322", "01110")
CELL_LAT, CELL_LON = 0.01, 0.015
MIN_PARCELS = 20
PARCEL = re.compile(r"[0-9]{4,20}\Z")
OFFICER = re.compile(r"[А-ЯӨҮЁа-яөүёA-Za-z.\- ]{2,80}\Z")
CELL = re.compile(r"-?[0-9]{1,6}_-?[0-9]{1,6}\Z")
SINCE = re.compile(r"(19[89][0-9]|20[0-3][0-9])\Z")
# Election days: backend ew/elections.json (sources and verification notes there).
ELECTIONS = (("2012-06-28", "УИХ"), ("2012-11-21", "ИТХ"), ("2013-06-26", "Ерөнхийлөгч"), ("2016-06-29", "УИХ"),
             ("2017-06-26", "Ерөнхийлөгч"), ("2020-06-24", "УИХ"), ("2020-10-15", "ИТХ"),
             ("2021-06-09", "Ерөнхийлөгч"), ("2024-06-28", "УИХ"), ("2024-10-11", "ИТХ"))
COMPONENTS = {
    "election": (),
    "protected": ("S3_protected_zone",),
    "plan": ("S10a_plan_conflict", "S7b_purpose_mismatch", "S13_purpose_upgrade"),
    "cluster": ("S12_new_cluster", "S9_oversize_batch", "S7a_split", "S1_allocation_spike"),
    "project": ("S4_parcel_before_project",),
    "procedure": ("S16_noncompetitive", "S14_decision_before_app", "S6_unregistered_dispute", "S15_repeat_free"),
}
OFFICER_METRICS = ("parcels", "decisions", "grants", "active_days", "max_parcels_day", "before_app_share",
                   "noncompetitive_share", "flagged_share", "high_value_share", "entity_parcels", "value_median_mnt")
MASKED_NAME = re.compile(r"(?:[А-ЯӨҮЁA-Z]\.\s*){1,2}\Z|.{0,2}\Z")


# ------------------------------------------------------------------------------------------------ helpers
def available() -> dict:
    """A tool dataset counts only when the bundle has it with rows: the contract always lists it, an older or
    synthetic bundle may carry it empty."""
    datasets, rows = D.schema()["datasets"], D.manifest().get("rows") or {}
    has = lambda name: name in datasets and (rows.get(name) or 0) > 0  # noqa: E731
    return {"cadastre": has("cadastre_parcels"), "hom": has("officer_hom"), "geom": has("cadastre_geom")}


def _rows(db, sql, args=()) -> list[dict]:
    result = db.execute(sql, args if isinstance(args, dict) else list(args))
    columns = [c[0] for c in result.description]
    return [dict(zip(columns, [_clean(v) for v in row])) for row in result.fetchall()]


def _row(db, sql, args=()) -> dict | None:
    rows = _rows(db, sql, args)
    return rows[0] if rows else None


def _clean(value):
    if isinstance(value, float):
        return clean_number(value)
    return value


def status_class(text: str | None) -> str:
    """egazar application progress → refused | granted | progress | unknown (wording as published)."""
    if not text:
        return "unknown"
    lowered = text.lower()
    if "боломжгүй" in lowered or "татгалз" in lowered:
        return "refused"
    if "гэрчилгээ олгох" in lowered or "өмчлөлийн бүртгэл" in lowered:
        return "granted"
    return "progress"


def election_before(day: str | None) -> dict | None:
    """The election whose 6-month pre-election window holds this date, if any."""
    if not day or len(day) < 10:
        return None
    y, m, d = int(day[:4]), int(day[5:7]), int(day[8:10])
    for date, kind in ELECTIONS:
        ey, em, ed = int(date[:4]), int(date[5:7]), int(date[8:10])
        start_m, start_y = em - 6, ey
        if start_m <= 0:
            start_m, start_y = start_m + 12, ey - 1
        if (start_y, start_m, ed) < (y, m, d) <= (ey, em, ed):
            return {"date": date, "type": kind}
    return None


def company_name(name: str | None) -> str | None:
    """Legal-entity names only; egazar masks some names to initials, which are dropped."""
    if not name or MASKED_NAME.fullmatch(name.strip()):
        return None
    return name.strip()


def cell_of(lat, lon) -> str:
    return f"{math.floor(lat / CELL_LAT)}_{math.floor(lon / CELL_LON)}"


def cell_bounds(cell: str) -> list[float]:
    iy, ix = (int(v) for v in cell.split("_"))
    return [round(iy * CELL_LAT, 6), round(ix * CELL_LON, 6), round((iy + 1) * CELL_LAT, 6), round((ix + 1) * CELL_LON, 6)]


def signal_names() -> dict:
    try:
        return D.texts().get("published_names") or {}
    except (KeyError, ValueError):
        return {}


# ------------------------------------------------------------------------------------------------ areas
def areas(db) -> dict:
    have = available()
    out = []
    for code in PILOT:
        place = _row(db, "SELECT au1_name, au2_name FROM places WHERE au2 = ?", [code]) or {}
        crawled = _row(db, "SELECT count(*) n, count(DISTINCT officer) officers FROM parcel_details WHERE au2 = ?", [code])
        flagged = db.execute("SELECT count(DISTINCT parcel_id) FROM flags WHERE au2 = ? AND parcel_id IS NOT NULL",
                             [code]).fetchone()[0]
        auctions = _row(db, "SELECT count(*) n, count(*) FILTER (WHERE single_participant) single FROM auctions "
                            "WHERE au2 = ?", [code])
        current = db.execute("SELECT count(*) FILTER (WHERE is_current) FROM cadastre_parcels WHERE au2 = ?",
                             [code]).fetchone()[0] if have["cadastre"] else None
        out.append({"au2": code, "name": place.get("au2_name"), "province": place.get("au1_name"),
                    "current_parcels": current, "crawled_parcels": crawled["n"], "officers": crawled["officers"],
                    "flagged_parcels": flagged, "auctions": auctions["n"], "single_participant": auctions["single"],
                    "examples": examples(db, code, have)})
    citizen_out = []
    for place in _rows(db, "SELECT au2, au1_name, au2_name FROM places WHERE au1 = ? ORDER BY au2", [UB_AU1]):
        code = place["au2"]
        crawled = _row(db, "SELECT count(*) n, count(DISTINCT officer) officers FROM parcel_details WHERE au2 = ?", [code])
        current = db.execute("SELECT count(*) FILTER (WHERE is_current) FROM cadastre_parcels WHERE au2 = ?",
                             [code]).fetchone()[0] if have["cadastre"] else None
        citizen_out.append({"au2": code, "name": place["au2_name"], "province": place["au1_name"],
                            "current_parcels": current or None, "crawled_parcels": crawled["n"],
                            "officers": crawled["officers"], "examples": examples(db, code, have)})
    m = D.manifest()
    return {"areas": out, "citizen_areas": citizen_out, "datasets": have, "generated_at": m.get("generated_at"),
            "min_parcels": MIN_PARCELS,
            "components": {k: list(v) for k, v in COMPONENTS.items()},
            "elections": [{"date": d, "type": t} for d, t in ELECTIONS]}


def examples(db, code: str, have: dict) -> list[dict]:
    """Three parcels that show what the lookup can tell: much data, a refusal or open application, crawl not reached."""
    picks = []
    rich = _row(db, """
        SELECT d.parcel_id FROM parcel_details d JOIN flags f USING (parcel_id)
        WHERE d.au2 = ? AND d.officer IS NOT NULL
        GROUP BY d.parcel_id ORDER BY count(DISTINCT f.signal_id) DESC, d.parcel_id LIMIT 1""", [code])
    if rich:
        picks.append({"parcel_id": rich["parcel_id"], "kind": "rich"})
    for row in _rows(db, "SELECT parcel_id, app_status FROM parcel_details WHERE au2 = ? AND app_status IS NOT NULL "
                         "ORDER BY app_status_date DESC NULLS LAST, parcel_id", [code]):
        if status_class(row["app_status"]) in ("refused", "progress") and row["parcel_id"] not in [p["parcel_id"] for p in picks]:
            picks.append({"parcel_id": row["parcel_id"], "kind": status_class(row["app_status"])})
            break
    if have["cadastre"]:
        plain = _row(db, """
            SELECT c.parcel_id FROM cadastre_parcels c
            WHERE c.au2 = ? AND c.is_current AND NOT c.bulk_day AND c.valid_from >= '2020-01-01'
              AND c.parcel_id NOT IN (SELECT parcel_id FROM parcel_details)
            ORDER BY c.valid_from DESC, c.parcel_id LIMIT 1""", [code])
        if plain:
            picks.append({"parcel_id": plain["parcel_id"], "kind": "not_crawled"})
    return picks


# ------------------------------------------------------------------------------------------------ parcel
def parcel(db, pid: str) -> dict:
    have = available()
    cad = _row(db, "SELECT * FROM cadastre_parcels WHERE parcel_id = ?", [pid]) if have["cadastre"] else None
    det = _row(db, "SELECT * FROM parcel_details WHERE parcel_id = ?", [pid])
    flags = _rows(db, "SELECT signal_id, period, description, geometry, lon, lat, au2 FROM flags WHERE parcel_id = ? "
                      "ORDER BY period, signal_id", [pid])
    if not (cad or det or flags):
        return {"found": False, "parcel_id": pid, "datasets": have}
    au2 = (cad or det or flags[0])["au2"]
    place = _row(db, "SELECT au1_name, au2_name FROM places WHERE au2 = ?", [au2]) or {}
    names = signal_names()
    geometry = next((parse_json(f["geometry"], None) for f in flags if f.get("geometry")), None)
    lon = (cad or {}).get("lon") or next((f["lon"] for f in flags if f.get("lon") is not None), None)
    lat = (cad or {}).get("lat") or next((f["lat"] for f in flags if f.get("lat") is not None), None)
    signals = []
    for f in flags:
        signals.append({"signal_id": f["signal_id"], "name": names.get(f["signal_id"], f["signal_id"]),
                        "period": f["period"], "description": f["description"],
                        "component": next((c for c, s in COMPONENTS.items() if f["signal_id"] in s), None)})
    detail = None
    if det:
        detail = {k: det.get(k) for k in ("right_type", "app_no", "app_registered", "app_type", "app_status",
                                          "app_status_date", "officer", "decision_no", "decision_date",
                                          "days_decision_after_app", "decided_before_app", "grant_app",
                                          "landuse_desc", "area_m2", "owner_is_entity", "repeat_free",
                                          "base_price_ha", "auction_start_price", "plans_n", "has_soum_plan",
                                          "has_protection_zone")}
        detail["status_class"] = status_class(det.get("app_status"))
        detail["company"] = company_name(det.get("entity_name")) if det.get("owner_is_entity") else None
    officer = officer_brief(db, det["officer"], au2, have) if det and det.get("officer") else None
    history = parcel_history(db, pid, cad) if cad else None
    related_events = []
    if history:
        for group in ("before", "after", "same_place"):
            for row in history[group]:
                rd = _row(db, "SELECT app_type, app_status, app_registered, app_status_date, decision_date, decision_no, officer, "
                              "owner_is_entity, entity_name, right_type FROM parcel_details WHERE parcel_id = ?", [row["parcel_id"]])
                if rd:
                    rd["status_class"] = status_class(rd.get("app_status"))
                    rd["company"] = company_name(rd.get("entity_name")) if rd.get("owner_is_entity") else None
                    rd.pop("entity_name", None)
                    row["detail"] = rd
                for e in parcel_events(row if row.get("valid_from") else None, rd, []):
                    related_events.append(dict(e, parcel_id=row["parcel_id"], relation=group))
    violations = []
    if citizen_area(au2):
        violations = citizen_for_parcels([pid])
    elif au2 in PILOT:
        for v in cases(db, au2)["violations"]:
            violations += [_violation_brief(v, r) for r in v["rows"]
                           if pid in (r.get("parcel_id"), r.get("related"), r.get("x_id"), r.get("y_id"))]
    first_day = (cad or {}).get("valid_from") or (det or {}).get("valid_from")
    return {"found": True, "parcel_id": pid, "au2": au2, "place": place.get("au2_name"), "province": place.get("au1_name"),
            "pilot": au2 in PILOT, "citizen_area": citizen_area(au2), "datasets": have, "lon": lon, "lat": lat,
            "geometry": geometry,
            "cadastre": cad, "detail": detail, "signals": signals, "officer": officer, "history": history,
            "election": election_before(first_day) if not (cad or {}).get("bulk_day") else None,
            "events": sorted([dict(e, parcel_id=pid, relation="self") for e in parcel_events(cad, det, signals)] + related_events,
                             key=lambda e: (e["date"], e["kind"])),
            "violations": violations}


def parcel_history(db, pid: str, cad: dict) -> dict:
    """Earlier ids (old_parcel_id chain), later ids (records that name this one as old) and records at the same point."""
    before, seen, current = [], {pid}, cad.get("old_parcel_id")
    while current and current not in seen and len(before) < 6:
        seen.add(current)
        row = _row(db, "SELECT parcel_id, old_parcel_id, valid_from, valid_till, is_current, landuse_desc, area_m2 "
                       "FROM cadastre_parcels WHERE parcel_id = ?", [current])
        if not row:
            before.append({"parcel_id": current, "outside": True})
            break
        before.append(row)
        current = row.get("old_parcel_id")
    after = _rows(db, "SELECT parcel_id, valid_from, valid_till, is_current, landuse_desc, area_m2 FROM cadastre_parcels "
                      "WHERE old_parcel_id = ? ORDER BY valid_from, parcel_id LIMIT 20", [pid])
    same_place = []
    if cad.get("lat") is not None and cad.get("lon") is not None:
        same_place = _rows(db, """
            SELECT parcel_id, valid_from, valid_till, is_current, landuse_desc, area_m2 FROM cadastre_parcels
            WHERE au2 = ? AND parcel_id <> ? AND abs(lat - ?) < 0.0001 AND abs(lon - ?) < 0.00015
            ORDER BY valid_from, parcel_id LIMIT 12""", [cad["au2"], pid, cad["lat"], cad["lon"]])
    return {"before": before, "after": after, "same_place": same_place}


def parcel_events(cad: dict | None, det: dict | None, signals: list[dict]) -> list[dict]:
    events = []
    if cad:
        if cad.get("valid_from"):
            events.append({"date": cad["valid_from"], "kind": "registered", "bulk": bool(cad.get("bulk_day")),
                           "source": "cadastre"})
        if cad.get("valid_till"):
            events.append({"date": cad["valid_till"], "kind": "ended", "source": "cadastre"})
    if det:
        if det.get("app_registered"):
            events.append({"date": det["app_registered"], "kind": "application", "text": det.get("app_type"),
                           "number": det.get("app_no"), "source": "egazar"})
        if det.get("decision_date"):
            events.append({"date": det["decision_date"], "kind": "decision", "number": det.get("decision_no"),
                           "text": det.get("officer"), "source": "egazar"})
        if det.get("app_status_date"):
            events.append({"date": det["app_status_date"], "kind": "status", "text": det.get("app_status"),
                           "status_class": status_class(det.get("app_status")), "source": "egazar"})
    for s in signals:
        if s["period"] and s["period"] != "all":
            events.append({"date": s["period"], "kind": "signal", "text": s["name"], "source": "flags"})
    return sorted(events, key=lambda e: (e["date"], e["kind"]))


# ------------------------------------------------------------------------------------------------ officer
def hom_candidates(db, name: str, au2: str, have: dict, limit: int | None = None) -> dict:
    if not have["hom"]:
        return {"available": False, "close": [], "others": 0}
    rows = _rows(db, "SELECT hom_name, organization, position, years, land_related, same_area FROM officer_hom "
                     "WHERE officer = ? AND au2 = ? ORDER BY land_related DESC, same_area DESC, hom_name", [name, au2])
    close = [dict(r, years=parse_json(r["years"], [])) for r in rows if r["land_related"] or r["same_area"]]
    return {"available": True, "close": close[:limit] if limit else close, "others": len(rows) - len(close)}


def officer_brief(db, name: str, au2: str, have: dict) -> dict:
    prof = _row(db, "SELECT parcels, decisions, max_parcels_day, busiest_day, flagged_share, before_app_share "
                    "FROM officers WHERE officer = ? AND au2 = ?", [name, au2])
    return {"name": name, "au2": au2, "profile": prof, "hom": hom_candidates(db, name, au2, have, limit=2)}


def officer(db, au2: str, name: str) -> dict:
    have = available()
    prof = _row(db, "SELECT * FROM officers WHERE officer = ? AND au2 = ?", [name, au2])
    decisions = _rows(db, """
        SELECT d.parcel_id, d.app_type, d.app_status, d.app_status_date, d.app_registered, d.decision_date,
               d.decision_no, d.days_decision_after_app, d.decided_before_app, d.right_type, d.landuse_desc, d.area_m2,
               (SELECT count(DISTINCT f.signal_id) FROM flags f WHERE f.parcel_id = d.parcel_id) n_signals
        FROM parcel_details d WHERE d.officer = ? AND d.au2 = ?
        ORDER BY coalesce(d.app_status_date, d.decision_date) DESC NULLS LAST, d.parcel_id""", [name, au2])
    if not prof and not decisions:
        return {"found": False, "name": name, "au2": au2}
    for row in decisions:
        row["status_class"] = status_class(row["app_status"])
    by_status = {k: sum(1 for r in decisions if r["status_class"] == k) for k in ("progress", "refused", "granted", "unknown")}
    by_year: dict[str, int] = {}
    for row in decisions:
        year = (row.get("decision_date") or "")[:4]
        if year:
            by_year[year] = by_year.get(year, 0) + 1
    peers = _rows(db, f"SELECT {', '.join(OFFICER_METRICS)} FROM officers WHERE au2 = ? AND officer <> ? AND parcels >= 5",
                  [au2, name])
    peer_median, peer_values = {}, {}
    for metric in OFFICER_METRICS:
        values = [r[metric] for r in peers if isinstance(r.get(metric), (int, float))]
        peer_median[metric] = median(values) if values else None
        peer_values[metric] = sorted(values)          # the distribution, without names
    place = _row(db, "SELECT au1_name, au2_name FROM places WHERE au2 = ?", [au2]) or {}
    crawled = db.execute("SELECT count(*) FROM parcel_details WHERE au2 = ?", [au2]).fetchone()[0]
    current = db.execute("SELECT count(*) FILTER (WHERE is_current) FROM cadastre_parcels WHERE au2 = ?",
                         [au2]).fetchone()[0] if have["cadastre"] else None
    companies = parse_json((prof or {}).get("companies"), [])
    violations = []
    if citizen_area(au2):
        violations = citizen_for_officer(name, au2)
    elif au2 in PILOT:
        for v in cases(db, au2)["violations"]:
            violations += [dict(_violation_brief(v, r)) for r in v["rows"] if r.get("officer") == name]
    return {"found": True, "name": name, "au2": au2, "place": place.get("au2_name"), "province": place.get("au1_name"),
            "violations": violations, "datasets": have, "profile": {k: (prof or {}).get(k) for k in (*OFFICER_METRICS, "busiest_day", "busiest_year",
                                                                           "first_decision", "last_decision")},
            "peer_median": peer_median, "peer_values": peer_values, "peers": len(peers),
            "companies": [c for c in companies if isinstance(c, dict) and company_name(c.get("name"))],
            "by_status": by_status, "by_year": dict(sorted(by_year.items())), "decisions": decisions[:300],
            "hom": hom_candidates(db, name, au2, have),
            "coverage": {"officer_parcels": len(decisions), "area_crawled": crawled, "area_current": current}}


# ------------------------------------------------------------------------------------------------ index
def _base_sql(have: dict) -> tuple[str, str]:
    """(CTE body for the area's parcels with a cell, mode). Rates need the cadastre; without it, flagged parcels only."""
    if have["cadastre"]:
        return ("""
            SELECT parcel_id, lat, lon, valid_from
            FROM cadastre_parcels
            WHERE au2 = $au2 AND NOT bulk_day AND lat IS NOT NULL AND lon IS NOT NULL AND valid_from >= $since_day""",
                "rates")
    return ("""
        SELECT parcel_id, any_value(lat) lat, any_value(lon) lon, NULL::VARCHAR valid_from
        FROM flags WHERE au2 = $au2 AND parcel_id IS NOT NULL AND lat IS NOT NULL
          AND (period = 'all' OR left(period, 4) >= $since_year)
        GROUP BY parcel_id""", "counts")


def parcel_components(db, au2: str, since: int, have: dict):
    """One row per parcel of the area (cell, valid_from) with the set of components it carries."""
    base, mode = _base_sql(have)
    mapping = ", ".join(f"('{s}', '{c}')" for c, sigs in COMPONENTS.items() for s in sigs)
    windows = " OR ".join(f"(b.valid_from > strftime(DATE '{d}' - INTERVAL 6 MONTH, '%Y-%m-%d') AND b.valid_from <= '{d}')"
                          for d, _ in ELECTIONS)
    sql = f"""
        WITH b AS ({base}),
        sig AS (
            SELECT DISTINCT parcel_id, signal_id FROM flags
            WHERE au2 = $au2 AND parcel_id IS NOT NULL AND (period = 'all' OR left(period, 4) >= $since_year)
            UNION
            SELECT parcel_id, 'S14_decision_before_app' FROM parcel_details WHERE au2 = $au2 AND decided_before_app),
        m (signal_id, component) AS (VALUES {mapping}),
        pc AS (
            SELECT DISTINCT sig.parcel_id, m.component FROM sig JOIN m USING (signal_id)
            UNION
            SELECT parcel_id, 'election' FROM b WHERE b.valid_from IS NOT NULL AND ({windows}))
        SELECT b.parcel_id, b.lat, b.lon, b.valid_from, list(DISTINCT pc.component) FILTER (WHERE pc.component IS NOT NULL) comps
        FROM b LEFT JOIN pc USING (parcel_id)
        GROUP BY b.parcel_id, b.lat, b.lon, b.valid_from"""
    args = {"au2": au2, "since_year": str(since), "since_day": f"{since}-01-01"}
    if not have["cadastre"]:
        args.pop("since_day")
    return db.execute(sql, args).fetchall(), mode


def _percentiles(values: list[float]) -> list[float]:
    """Percentile rank (0–100, ties share the mean rank) of each value among the list."""
    if len(values) < 2:
        return [50.0 for _ in values]
    order = sorted(range(len(values)), key=lambda i: values[i])
    ranks = [0.0] * len(values)
    i = 0
    while i < len(order):
        j = i
        while j + 1 < len(order) and values[order[j + 1]] == values[order[i]]:
            j += 1
        for k in range(i, j + 1):
            ranks[order[k]] = (i + j) / 2
        i = j + 1
    return [round(100 * r / (len(values) - 1), 1) for r in ranks]


def index(db, au2: str, since: int) -> dict:
    have = available()
    rows, mode = parcel_components(db, au2, since, have)
    cells: dict[str, dict] = {}
    for _pid, lat, lon, _day, comps in rows:
        cid = cell_of(lat, lon)
        cell = cells.setdefault(cid, {"id": cid, "n": 0, "flagged": 0, "counts": {c: 0 for c in COMPONENTS}})
        cell["n"] += 1
        if comps:
            cell["flagged"] += 1
            for c in comps:
                cell["counts"][c] += 1
    eligible = [c for c in cells.values() if c["n"] >= (MIN_PARCELS if mode == "rates" else 1)]
    for c in cells.values():
        c["shares"] = {k: round(v / c["n"], 4) if mode == "rates" and c["n"] else None for k, v in c["counts"].items()}
        c["pct"] = {k: None for k in COMPONENTS}
        c["bounds"] = cell_bounds(c["id"])
    for component in COMPONENTS:
        values = [(c["shares"][component] if mode == "rates" else c["counts"][component]) for c in eligible]
        for c, value, p in zip(eligible, values, _percentiles(values)):
            c["pct"][component] = p if value else 0.0     # no flagged parcel = no evidence, not a mid rank
    for c in cells.values():
        pcts = [p for p in c["pct"].values() if p is not None]
        c["index"] = round(sum(pcts) / len(pcts), 1) if pcts and c in eligible else None
    ranked = sorted(cells.values(), key=lambda c: (c["index"] is None, -(c["index"] or 0), -c["n"], c["id"]))
    for rank, c in enumerate(ranked, 1):
        c["rank"] = rank if c["index"] is not None else None
    place = _row(db, "SELECT au1_name, au2_name FROM places WHERE au2 = ?", [au2]) or {}
    return {"au2": au2, "place": place.get("au2_name"), "province": place.get("au1_name"), "since": since, "mode": mode,
            "min_parcels": MIN_PARCELS, "parcels": len(rows), "eligible": len(eligible), "datasets": have,
            "components": {k: list(v) for k, v in COMPONENTS.items()}, "cells": ranked}


def unit(db, au2: str, cell: str, since: int) -> dict:
    have = available()
    whole = index(db, au2, since)
    found = next((c for c in whole["cells"] if c["id"] == cell), None)
    if not found:
        return {"found": False, "au2": au2, "cell": cell}
    rows, _ = parcel_components(db, au2, since, have)
    inside = [(pid, day, comps or []) for pid, lat, lon, day, comps in rows if cell_of(lat, lon) == cell]
    ids = [pid for pid, _, _ in inside]
    details = {r["parcel_id"]: r for r in _rows(db, f"""
        SELECT parcel_id, app_type, app_status, officer, decision_date, decision_no, owner_is_entity, entity_name,
               landuse_desc, area_m2 FROM parcel_details WHERE parcel_id IN (SELECT unnest(?::VARCHAR[]))""", [ids])}
    landuse = {r["parcel_id"]: r for r in _rows(db, """
        SELECT parcel_id, landuse_desc, area_m2 FROM cadastre_parcels WHERE parcel_id IN (SELECT unnest(?::VARCHAR[]))""",
                                              [ids])} if have["cadastre"] else {}
    parcels = []
    for pid, day, comps in inside:
        d, c = details.get(pid, {}), landuse.get(pid, {})
        parcels.append({"parcel_id": pid, "valid_from": day, "components": sorted(comps),
                        "landuse_desc": d.get("landuse_desc") or c.get("landuse_desc"),
                        "area_m2": d.get("area_m2") or c.get("area_m2"), "officer": d.get("officer"),
                        "app_type": d.get("app_type"), "status_class": status_class(d.get("app_status")) if d else None,
                        "company": company_name(d.get("entity_name")) if d.get("owner_is_entity") else None,
                        "election": election_before(day)})
    parcels.sort(key=lambda p: (-len(p["components"]), -(p["officer"] is not None), p["valid_from"] or "", p["parcel_id"]))
    officers: dict[str, int] = {}
    companies: dict[str, int] = {}
    for p in parcels:
        if p["officer"]:
            officers[p["officer"]] = officers.get(p["officer"], 0) + 1
        if p["company"]:
            companies[p["company"]] = companies.get(p["company"], 0) + 1
    return {"found": True, "au2": au2, "place": whole["place"], "since": since, "mode": whole["mode"], "cell": found,
            "cells_ranked": whole["eligible"], "crawled": len(details), "datasets": have,
            "parcels": parcels[:120], "parcels_total": len(parcels),
            "officers": sorted(({"name": k, "parcels": v} for k, v in officers.items()), key=lambda o: -o["parcels"]),
            "companies": sorted(({"name": k, "parcels": v} for k, v in companies.items()), key=lambda o: -o["parcels"])}


# ------------------------------------------------------------------------------------------------ graph
@lru_cache(maxsize=2)
def _graph(stamp):
    graph = json.loads(D.raw("graph.json"))
    companies: dict[str, dict] = {}
    for node in graph.get("nodes", []):
        if node.get("kind") == "company" and node.get("label"):
            companies.setdefault(_norm(node["label"]), node)
    neighbours: dict[str, list] = {}
    nodes = {n["id"]: n for n in graph.get("nodes", [])}
    for edge in graph.get("edges", []):
        for a, b in ((edge["source"], edge["target"]), (edge["target"], edge["source"])):
            if a.startswith("company:") and not b.startswith(("au2:", "signal:")):
                neighbours.setdefault(a, []).append((nodes.get(b), edge.get("kind")))
    return companies, neighbours


def _norm(name: str) -> str:
    return re.sub(r"\s+", " ", name or "").strip().lower()


def graph(db, au2: str, cell: str, since: int) -> dict:
    have = available()
    data = unit(db, au2, cell, since)
    if not data.get("found"):
        return {"found": False, "au2": au2, "cell": cell}
    nodes: dict[str, dict] = {}
    edges: list[dict] = []

    def node(nid, kind, label, **extra):
        nodes.setdefault(nid, {"id": nid, "kind": kind, "label": label, **extra})

    def edge(a, b, kind, basis, source):
        edges.append({"source": a, "target": b, "kind": kind, "basis": basis, "source_dataset": source})

    root = f"cell:{cell}"
    node(root, "cell", data["place"] or au2, rank=data["cell"].get("rank"), index=data["cell"].get("index"))
    chosen = [p for p in data["parcels"] if p["components"] or p["officer"] or p["company"]][:30]
    for p in chosen:
        pid = f"parcel:{p['parcel_id']}"
        node(pid, "parcel", p["parcel_id"], components=p["components"])
        if not p["components"]:
            edge(root, pid, "contains", "key", "cadastre_parcels" if have["cadastre"] else "flags")
        for component in p["components"]:
            cid = f"component:{component}"
            if cid not in nodes:
                node(cid, "component", component)
                edge(root, cid, "contains", "key", "flags")
            edge(pid, cid, "flagged", "key", "flags")
        if p["officer"]:
            oid = f"officer:{p['officer']}"
            node(oid, "officer", p["officer"])
            edge(pid, oid, "decided", "key", "parcel_details")
        if p["company"]:
            kid = f"company:{_norm(p['company'])}"
            node(kid, "company", p["company"])
            edge(pid, kid, "owner", "key", "parcel_details")
    for o in [n for n in list(nodes.values()) if n["kind"] == "officer"]:
        for i, cand in enumerate(hom_candidates(db, o["label"], au2, have)["close"][:3]):
            hid = f"hom:{o['label']}:{i}"
            node(hid, "official", cand["hom_name"], organization=cand["organization"], position=cand["position"])
            edge(o["id"], hid, "name_match", "name", "officer_hom")
    try:
        companies, neighbours = _graph(D.etag("graph"))
    except (KeyError, ValueError):
        companies, neighbours = {}, {}
    for k in [n for n in list(nodes.values()) if n["kind"] == "company"]:
        match = companies.get(_norm(k["label"]))
        if not match:
            continue
        rid = f"registry:{match['id']}"
        node(rid, "registry_company", match["label"], status=match.get("status"), ownership=match.get("ownership"))
        edge(k["id"], rid, "name_match", "name", "graph.json")
        for other, kind in neighbours.get(match["id"], [])[:8]:
            if other:
                node(f"registry:{other['id']}", other["kind"], other.get("label") or other["id"])
                edge(rid, f"registry:{other['id']}", kind or "linked", "key", "graph.json")
    return {"found": True, "au2": au2, "cell": cell, "since": since, "nodes": list(nodes.values()), "edges": edges,
            "parcels_shown": len(chosen), "parcels_total": data["parcels_total"]}


# ------------------------------------------------------------------------------------------------ point
NEAR_LAT, NEAR_LON = 0.00045, 0.00067          # about 50 m at Mongolian latitudes
PILOT_BOX = (41.0, 52.5, 87.0, 120.5)           # Mongolia: lat range, lon range


def _ring_contains(ring, x, y) -> bool:
    inside = False
    for (x1, y1), (x2, y2) in zip(ring, ring[1:] + ring[:1]):
        if (y1 > y) != (y2 > y) and x < (x2 - x1) * (y - y1) / ((y2 - y1) or 1e-15) + x1:
            inside = not inside
    return inside


def polygon_contains(geometry: dict, x: float, y: float) -> bool:
    """Point in a GeoJSON Polygon / MultiPolygon (outer ring in, holes out)."""
    polygons = [geometry["coordinates"]] if geometry.get("type") == "Polygon" else geometry.get("coordinates", [])
    for rings in polygons:
        if rings and _ring_contains([tuple(p[:2]) for p in rings[0]], x, y) and \
                not any(_ring_contains([tuple(p[:2]) for p in hole], x, y) for hole in rings[1:]):
            return True
    return False


def _parcel_brief(db, pid: str) -> dict:
    row = _row(db, "SELECT parcel_id, au2, valid_from, valid_till, is_current, landuse_desc, area_m2, bulk_day "
                   "FROM cadastre_parcels WHERE parcel_id = ?", [pid]) or {"parcel_id": pid}
    det = _row(db, "SELECT app_type, app_status, app_registered, decision_date, decision_no, officer, right_type "
                   "FROM parcel_details WHERE parcel_id = ?", [pid])
    row["detail"] = dict(det, status_class=status_class(det.get("app_status"))) if det else None
    row["signals"] = [r["signal_id"] for r in _rows(db, "SELECT DISTINCT signal_id FROM flags WHERE parcel_id = ? "
                                                        "ORDER BY signal_id", [pid])]
    return row


def point(db, lat: float, lon: float) -> dict:
    """Parcels that contain the point (polygons), parcels within about 50 m, and the history at that place."""
    have = available()
    inside, ids = [], set()
    if have["geom"]:
        for pid, au2, geometry in db.execute(
                "SELECT parcel_id, au2, geometry FROM cadastre_geom WHERE xmin <= ? AND xmax >= ? AND ymin <= ? AND ymax >= ?",
                [lon, lon, lat, lat]).fetchall():
            shape = parse_json(geometry, None)
            if shape and pid not in ids and polygon_contains(shape, lon, lat):
                ids.add(pid)
                inside.append(dict(_parcel_brief(db, pid), geometry=shape))
    near = []
    if have["cadastre"]:
        for row in _rows(db, """
                SELECT parcel_id, lat, lon FROM cadastre_parcels
                WHERE abs(lat - ?) < ? AND abs(lon - ?) < ? ORDER BY (lat - ?) ^ 2 + ((lon - ?) * 0.67) ^ 2 LIMIT 40""",
                         [lat, NEAR_LAT, lon, NEAR_LON, lat, lon]):
            if row["parcel_id"] in ids:
                continue
            brief = _parcel_brief(db, row["parcel_id"])
            brief["distance_m"] = round(math.hypot((row["lat"] - lat) * 111_320, (row["lon"] - lon) * 111_320 * math.cos(math.radians(lat))))
            near.append(brief)
    inside.sort(key=lambda r: (r.get("valid_from") or "", r["parcel_id"]))
    au2 = next((r.get("au2") for r in inside + near if r.get("au2")), None)
    place = _row(db, "SELECT au1_name, au2_name FROM places WHERE au2 = ?", [au2]) if au2 else None
    ub = citizen_area(au2) if au2 else False
    ids = [r["parcel_id"] for r in inside] + [r["parcel_id"] for r in near if r.get("distance_m", 999) <= 30]
    return {"lat": lat, "lon": lon, "au2": au2, "place": (place or {}).get("au2_name"), "province": (place or {}).get("au1_name"),
            "pilot": au2 in PILOT if au2 else False, "citizen_area": ub, "datasets": have, "inside": inside, "near": near[:15],
            "snapshot": snapshot_of(inside, near), "violations": citizen_for_parcels(ids) if ub else None}


def snapshot_of(inside: list[dict], near: list[dict]) -> dict:
    """What a saved point remembers: per parcel, whether it is current, its application status and decision date."""
    out = {}
    for row in inside + [r for r in near if r.get("distance_m", 999) <= 30]:
        det = row.get("detail") or {}
        out[row["parcel_id"]] = {"is_current": row.get("is_current"), "app_status": det.get("app_status"),
                                 "decision_date": det.get("decision_date")}
    return out


# ------------------------------------------------------------------------------------------------ cases
# Places to check first: a parcel ended and, at the same spot, a new parcel was granted to an applicant within two
# years; and applications that egazar shows as refused. Built from the published cadastre and egazar detail only.
# A case says "look here", never "this was corrupt": holders are masked, so a new parcel may go to the same person.
NEW_GRANT = r"(Шинээр газар эзэмших|Дуудлага худалдаа|Давуу эрхээр|Төсөл сонгон|Төсөвт байгууллага|дүйцүүлэн газар олгох)"
PRIVATISE = r"(нэг удаа үнэгүй|Худалдах, худалдан авах)"
CASE_PLACE_LAT, CASE_PLACE_LON = 0.0001, 0.00015      # about 10 m: the same spot
CASE_GAP_DAYS = (-30, 730)
# Land Ownership Law 7.1: a citizen's family plot is up to 0.07 ha in the capital, 0.5 ha in a soum centre or village.
CITIZEN_MAX_M2 = {"01110": 700, "04322": 5000}


@lru_cache(maxsize=4)
def _cases(stamp, au2):
    with D.connect() as db:
        return _build_cases(db, au2)


def cases(db, au2: str) -> dict:
    return _cases(D.etag("cases"), au2)


def _build_cases(db, au2: str) -> dict:
    have = available()
    out = {"au2": au2, "datasets": have, "criteria": {"same_place_m": 10, "gap_days": list(CASE_GAP_DAYS)},
           "reallocations": [], "refusals": [], "officers": []}
    if have["cadastre"]:
        limit = CITIZEN_MAX_M2.get(au2, 700)
        out["criteria"]["max_area_m2"] = limit
        out["reallocations"] = _rows(db, f"""
            WITH y AS (
                SELECT c.parcel_id, c.valid_from, c.landuse_desc, c.area_m2, c.lat, c.lon, c.old_parcel_id,
                       d.app_type, d.app_registered, d.decision_date, d.decision_no, d.officer, d.app_status,
                       CASE WHEN regexp_matches(d.app_type, '{NEW_GRANT}') THEN 'new_grant' ELSE 'privatise' END grant_kind
                FROM cadastre_parcels c JOIN parcel_details d USING (parcel_id)
                WHERE c.au2 = $au2 AND NOT c.bulk_day AND c.lat IS NOT NULL AND coalesce(c.area_m2, 0) <= $limit
                  AND d.app_status NOT ILIKE '%боломжгүй%' AND d.app_status NOT ILIKE '%татгалз%'
                  AND (regexp_matches(d.app_type, '{NEW_GRANT}') OR regexp_matches(d.app_type, '{PRIVATISE}'))),
            -- A's side: a parcel that ended, or a parcel whose application egazar shows as refused
            x AS (
                SELECT c.parcel_id, c.valid_from, c.valid_till, c.landuse_desc, c.area_m2, c.lat, c.lon,
                       d.app_registered, d.app_type x_type, d.app_status x_status, d.officer x_officer,
                       CASE WHEN d.app_status ILIKE '%боломжгүй%' OR d.app_status ILIKE '%татгалз%' THEN 'refused' ELSE 'ended' END x_kind
                FROM cadastre_parcels c LEFT JOIN parcel_details d USING (parcel_id)
                WHERE c.au2 = $au2 AND c.lat IS NOT NULL AND coalesce(c.area_m2, 0) <= $limit
                  AND ((NOT c.is_current AND c.valid_till IS NOT NULL)
                       OR d.app_status ILIKE '%боломжгүй%' OR d.app_status ILIKE '%татгалз%')),
            pairs AS (
                SELECT x.parcel_id x_id, x.x_kind, x.valid_from x_from, x.valid_till x_till, x.landuse_desc x_use,
                       x.area_m2 x_area, x.app_registered x_app, x.x_type, x.x_status, x.x_officer,
                       y.parcel_id y_id, y.valid_from y_from, y.landuse_desc y_use, y.area_m2 y_area, y.lat, y.lon,
                       y.app_type y_type, y.app_registered y_app, y.decision_date y_decision, y.decision_no y_decision_no,
                       y.officer, y.app_status y_status, y.grant_kind,
                       CASE WHEN x.x_kind = 'ended' THEN date_diff('day', CAST(x.valid_till AS DATE), CAST(y.valid_from AS DATE)) END gap_days,
                       -- A's date: the application date when crawled, else the cadastre start date (an approximation)
                       coalesce(x.app_registered, x.valid_from) a_date, x.app_registered IS NULL a_date_approx,
                       coalesce(y.app_registered, y.valid_from) b_date, y.app_registered IS NULL b_date_approx
                FROM x JOIN y ON y.parcel_id <> x.parcel_id AND coalesce(y.old_parcel_id, '') <> x.parcel_id
                     AND y.lat BETWEEN x.lat - {CASE_PLACE_LAT} AND x.lat + {CASE_PLACE_LAT}
                     AND y.lon BETWEEN x.lon - {CASE_PLACE_LON} AND x.lon + {CASE_PLACE_LON}
                WHERE (x.x_kind = 'ended' AND y.valid_from >= x.valid_from
                       AND date_diff('day', CAST(x.valid_till AS DATE), CAST(y.valid_from AS DATE))
                           BETWEEN {CASE_GAP_DAYS[0]} AND {CASE_GAP_DAYS[1]})
                   OR (x.x_kind = 'refused' AND y.valid_from > coalesce(x.app_registered, x.valid_from))),
            sig AS (SELECT parcel_id, list(DISTINCT signal_id) signals FROM flags
                    WHERE au2 = $au2 AND parcel_id IS NOT NULL GROUP BY parcel_id)
            SELECT p.*, date_diff('day', CAST(p.a_date AS DATE), CAST(p.b_date AS DATE)) b_after_a_days,
                   list_distinct(flatten([coalesce(sx.signals, []), coalesce(sy.signals, [])])) signals
            FROM pairs p LEFT JOIN sig sx ON sx.parcel_id = p.x_id LEFT JOIN sig sy ON sy.parcel_id = p.y_id
            ORDER BY p.x_kind DESC, p.grant_kind, p.y_from DESC, p.x_id""", {"au2": au2, "limit": limit})
    out["refusals"] = _rows(db, """
        SELECT d.parcel_id, d.app_type, d.app_status, d.app_status_date, d.app_registered, d.officer,
               c.lat, c.lon, c.landuse_desc, c.area_m2
        FROM parcel_details d LEFT JOIN cadastre_parcels c USING (parcel_id)
        WHERE d.au2 = ? AND (d.app_status ILIKE '%боломжгүй%' OR d.app_status ILIKE '%татгалз%')
        ORDER BY d.app_status_date DESC NULLS LAST""".replace("LEFT JOIN cadastre_parcels c USING (parcel_id)",
                                                          "LEFT JOIN cadastre_parcels c USING (parcel_id)" if have["cadastre"]
                                                          else "LEFT JOIN (SELECT NULL::VARCHAR parcel_id, NULL::DOUBLE lat, NULL::DOUBLE lon, NULL::VARCHAR landuse_desc, NULL::DOUBLE area_m2) c USING (parcel_id)"),
                           [au2])
    out["groups"] = _fairness_groups(db, au2, have)
    out["violations"] = _violations(db, au2, out, have)
    officers: dict[str, dict] = {}
    for gid, rows in out["groups"].items():
        for row in rows:
            if row.get("officer"):
                o = officers.setdefault(row["officer"], {"name": row["officer"], "new_grant": 0, "privatise": 0, "refusals": 0})
                o[gid] = o.get(gid, 0) + 1
    for row in out["reallocations"]:
        if row["officer"]:
            o = officers.setdefault(row["officer"], {"name": row["officer"], "new_grant": 0, "privatise": 0, "refusals": 0})
            o[row["grant_kind"]] += 1
    for row in out["refusals"]:
        if row["officer"]:
            officers.setdefault(row["officer"], {"name": row["officer"], "new_grant": 0, "privatise": 0, "refusals": 0})["refusals"] += 1
    for o in officers.values():
        o["groups"] = sorted(k for k in FAIRNESS_GROUPS if o.get(k)) + (["realloc"] if o["new_grant"] + o["privatise"] else []) \
            + (["refused"] if o["refusals"] else [])
        o["total"] = o["new_grant"] + o["privatise"] + o["refusals"] + sum(o.get(k, 0) for k in FAIRNESS_GROUPS)
        o["overlap"] = len(o["groups"]) >= 3           # the same officer in three or more patterns
    out["officers"] = sorted(officers.values(), key=lambda o: (-len(o["groups"]), -o["total"], o["name"]))
    by_officer = {o["name"]: o for o in out["officers"]}
    for row in out["reallocations"] + out["refusals"] + [r for rows in out["groups"].values() for r in rows]:
        o = by_officer.get(row.get("officer"))
        row["officer_cases"] = o["total"] if o else 0
        row["officer_overlap"] = bool(o and o["overlap"])
    out.pop("groups", None)          # the same rows are in violations
    return out



# Other events that may have been unfair to a citizen, all from egazar detail of crawled parcels (citizen-sized plots):
FAIRNESS_GROUPS = ("before_app", "fast_track", "stuck", "plan_conflict", "noncompetitive")
NEW_OR_FREE = r"(Шинээр газар эзэмших|нэг удаа үнэгүй|Давуу эрхээр)"
STUCK_STATUS = r"(Өргөдөл хүлээн авч бүртгэсэн|Захирамж/Тушаалын төсөлд явуулах)"
FAST_DAYS, STUCK_DAYS = 3, 90          # Land Ownership Law 20.6: an ownership application is decided within 3 months


def _fairness_groups(db, au2: str, have: dict) -> dict:
    limit = CITIZEN_MAX_M2.get(au2, 700)
    today = (D.manifest().get("generated_at") or "")[:10] or "2026-11-28"
    loc = ("LEFT JOIN cadastre_parcels c USING (parcel_id)" if have["cadastre"] else
           "LEFT JOIN (SELECT NULL::VARCHAR parcel_id, NULL::DOUBLE lat, NULL::DOUBLE lon) c USING (parcel_id)")
    base = f"""
        SELECT d.parcel_id, c.lat, c.lon, d.app_type, d.app_status, d.app_registered, d.app_status_date, d.decision_date,
               d.decision_no, d.officer, d.days_decision_after_app, coalesce(d.area_m2, 0) area_m2, d.landuse_desc,
               (SELECT list(DISTINCT f.signal_id) FROM flags f WHERE f.parcel_id = d.parcel_id) signals
        FROM parcel_details d {loc}
        WHERE d.au2 = $au2 AND coalesce(d.area_m2, 0) <= $limit"""
    args = {"au2": au2, "limit": limit}
    median_days = db.execute(f"""SELECT median(days_decision_after_app) FROM parcel_details WHERE au2 = $au2 AND grant_app
                                 AND days_decision_after_app >= 0 AND regexp_matches(app_type, '{NEW_OR_FREE}')""",
                             {"au2": au2}).fetchone()[0]
    groups = {
        "before_app": _rows(db, base + " AND d.decided_before_app ORDER BY d.decision_date DESC", args),
        "fast_track": _rows(db, base + f""" AND d.grant_app AND d.days_decision_after_app BETWEEN 0 AND {FAST_DAYS}
                                 AND regexp_matches(d.app_type, '{NEW_OR_FREE}') ORDER BY d.decision_date DESC""", args),
        "stuck": _rows(db, base + f""" AND regexp_matches(d.app_status, '{STUCK_STATUS}')
                            AND date_diff('day', CAST(d.app_registered AS DATE), DATE '{today}') > {STUCK_DAYS}
                            ORDER BY d.app_registered""", args),
        "plan_conflict": _rows(db, base + f""" AND regexp_matches(d.app_type, '{NEW_OR_FREE}')
                                    AND d.parcel_id IN (SELECT parcel_id FROM flags WHERE au2 = $au2
                                        AND signal_id IN ('S10a_plan_conflict', 'S3_protected_zone'))
                                    ORDER BY d.decision_date DESC""", args),
        "noncompetitive": _rows(db, base + """ AND d.parcel_id IN (SELECT parcel_id FROM flags WHERE au2 = $au2
                                     AND signal_id = 'S16_noncompetitive') ORDER BY d.decision_date DESC""", args),
    }
    for row in groups["stuck"]:
        row["waiting_days"] = (db.execute("SELECT date_diff('day', CAST(? AS DATE), CAST(? AS DATE))",
                                          [row["app_registered"], today]).fetchone()[0] if row["app_registered"] else None)
    for rows in groups.values():
        for row in rows:
            row["median_days"] = median_days
    return groups


# ------------------------------------------------------------------------------------------------ violations 1–12
# The citizen view numbers every pattern "Эрсдэл 1–12": each row is a place to check, never a finding.
VIOLATIONS = ("fast_track", "before_app", "stuck", "realloc", "plan_conflict", "noncompetitive", "oversize",
              "same_day", "refused", "registration_delay", "bulk_day", "pre_election")
REGISTRATION_DELAY_DAYS, BULK_DAY, MAX_VIOLATION_ROWS = 180, 50, 300


def _violations(db, au2: str, cases: dict, have: dict) -> list[dict]:
    limit = CITIZEN_MAX_M2.get(au2, 700)
    today = (D.manifest().get("generated_at") or "")[:10] or "2026-11-28"
    loc = ("LEFT JOIN cadastre_parcels c USING (parcel_id)" if have["cadastre"] else
           "LEFT JOIN (SELECT NULL::VARCHAR parcel_id, NULL::DOUBLE lat, NULL::DOUBLE lon) c USING (parcel_id)")
    cols = f"""d.parcel_id, c.lat, c.lon, d.app_type, d.app_status, d.app_registered, d.app_status_date, d.decision_date,
               d.decision_no, d.officer, d.days_decision_after_app, coalesce(d.area_m2, 0) area_m2
        FROM parcel_details d {loc} WHERE d.au2 = $au2"""
    small = " AND coalesce(d.area_m2, 0) <= $limit"
    args = {"au2": au2, "limit": limit}
    g = cases["groups"]
    rows = {k: g.get(k, []) for k in ("fast_track", "before_app", "stuck", "plan_conflict", "noncompetitive")}
    rows["realloc"] = [dict(r, parcel_id=r["y_id"], related=r["x_id"]) for r in cases["reallocations"]]
    rows["refused"] = cases["refusals"]
    rows["oversize"] = [dict(r, limit=limit) for r in _rows(db, "SELECT " + cols +
                        " AND d.app_type ILIKE '%нэг удаа үнэгүй%' AND d.area_m2 > $limit * 1.05 ORDER BY d.area_m2 DESC", args)]
    flags_sql = ("CASE WHEN d.days_decision_after_app BETWEEN 0 AND 7 THEN 1 ELSE 0 END fast, "
                 "CASE WHEN d.app_status ILIKE '%боломжгүй%' OR d.app_status ILIKE '%татгалз%' OR d.decision_date IS NULL "
                 "THEN 1 ELSE 0 END slow FROM")
    same = _rows(db, f"""
        WITH t AS (SELECT {cols.replace('FROM', ', ' + flags_sql, 1)} {small} AND d.app_type ILIKE '%Шинээр газар эзэмших%')
        SELECT t.*, sum(fast) OVER w day_fast, sum(slow) OVER w day_slow, count(*) OVER w day_n
        FROM t WINDOW w AS (PARTITION BY app_registered) QUALIFY day_fast > 0 AND day_slow > 0
        ORDER BY app_registered DESC, parcel_id""", args)
    rows["same_day"] = same
    rows["registration_delay"] = _rows(db, f"""
        SELECT {cols} {small} AND d.app_status ILIKE '%Нотариат бүртгэх%' AND d.decision_date IS NOT NULL
          AND d.grant_app AND regexp_matches(d.app_type, '{NEW_OR_FREE}')
          AND date_diff('day', CAST(d.decision_date AS DATE), DATE '{today}') > {REGISTRATION_DELAY_DAYS}
        ORDER BY d.decision_date""", args)
    for r in rows["registration_delay"]:
        r["waiting_days"] = db.execute("SELECT date_diff('day', CAST(? AS DATE), DATE '" + today + "')",
                                       [r["decision_date"]]).fetchone()[0]
    rows["bulk_day"] = _rows(db, f"""
        WITH t AS (SELECT {cols} {small} AND d.decision_date IS NOT NULL AND d.officer IS NOT NULL
                   AND d.grant_app AND regexp_matches(d.app_type, '{NEW_OR_FREE}'))
        SELECT t.*, count(*) OVER (PARTITION BY officer, decision_date) day_n FROM t
        QUALIFY day_n >= {BULK_DAY} ORDER BY day_n DESC, decision_date DESC, parcel_id""", args)
    pre = []
    for r in _rows(db, "SELECT " + cols + small + f" AND d.grant_app AND regexp_matches(d.app_type, '{NEW_OR_FREE}')", args):
        hit = election_before(r.get("decision_date"))
        if hit:
            pre.append(dict(r, election=hit))
    rows["pre_election"] = sorted(pre, key=lambda r: r["decision_date"], reverse=True)
    out = []
    for number, key in enumerate(VIOLATIONS, 1):
        items = [r for r in rows[key] if r.get("parcel_id")]
        officers: dict[str, int] = {}
        for r in items:
            if r.get("officer"):
                officers[r["officer"]] = officers.get(r["officer"], 0) + 1
        out.append({"n": number, "key": key, "count": len({r["parcel_id"] for r in items}),
                    "officers": [{"name": k, "count": v} for k, v in sorted(officers.items(), key=lambda kv: -kv[1])],
                    "rows": items[:MAX_VIOLATION_ROWS]})
    return out



def _violation_brief(v: dict, r: dict) -> dict:
    """One violation row in the shape every page uses: number, key, parcel, place, the dates that matter, officer."""
    keep = ("parcel_id", "related", "lat", "lon", "officer", "app_type", "app_status", "app_registered", "app_status_date",
            "decision_date", "decision_no", "days_decision_after_app", "waiting_days", "area_m2", "limit", "day_n",
            "day_fast", "day_slow", "election", "x_id", "x_till", "x_kind", "y_id", "y_from", "y_type", "y_app",
            "y_decision", "gap_days", "a_date", "b_date", "a_date_approx", "b_date_approx", "median_days")
    return {"n": v["n"], "key": v["key"], **{k: r.get(k) for k in keep if r.get(k) is not None}}



def events_after(point_answer: dict, applied_on: str | None) -> list[dict]:
    """Registrations, applications and decisions at a saved point on or after the citizen's own application date."""
    if not applied_on:
        return []
    out = []
    rows = point_answer["inside"] + [r for r in point_answer["near"] if r.get("distance_m", 999) <= 30]
    for r in rows:
        det = r.get("detail") or {}
        for kind, day in (("registered", r.get("valid_from")), ("ended", r.get("valid_till")),
                          ("application", det.get("app_registered")), ("decision", det.get("decision_date"))):
            if day and day >= applied_on:
                out.append({"date": day, "kind": kind, "parcel_id": r["parcel_id"], "app_type": det.get("app_type"),
                            "officer": det.get("officer") if kind == "decision" else None,
                            "status_class": det.get("status_class")})
    return sorted(out, key=lambda e: (e["date"], e["kind"]))


# ------------------------------------------------------------------------------------------------ citizen: Ulaanbaatar
# The citizen view checks land given to citizens in every Ulaanbaatar district (au1 011), not only the pilot areas.
# Citizen rows: egazar detail whose owner is not a legal entity or state body (officer and decision known), plus
# family-use parcels of the cadastre (by law only citizens get family-use land; owner and officer are unknown until the
# parcel is crawled). Each row is a place to check, never a finding.
UB_AU1 = "011"
FAMILY_USE = ("2204", "2205", "2206")                        # амины орон сууц, гэр хашаа, гэр бүлийн зуслан
FAMILY_DESC = ("Амины орон сууц", "Гэр, орон сууцны хашааны газар", "Гэр бүлийн хэрэгцээний зуслангийн газар")
PUBLIC_USE = r"^(Авто замын|Төмөр замын|Нийтийн эзэмшлийн|Төрийн захиргааны|Батлан хамгаалах|Хилийн)"
TRANSFER = r"(Газар эзэмших эрхийг бусдад шилжүүлэх|Эзэмшил газраа хэсэгчлэн шилжүүлэх)"
LAW_START = "2003-05-01"            # Land Ownership Law (Газар өмчлүүлэх тухай хууль) in force
CITIZEN_LIMIT_M2, OVERSIZE_FACTOR, FLIP_DAYS, FAST_CITIZEN_DAYS = 700, 1.05, 365, 7
CITIZEN_TYPES = (("law", "oversize"), ("law", "protected_area"), ("law", "protection_zone"), ("law", "plan_conflict"),
                 ("law", "public_use"), ("law", "unregistered"), ("law", "repeat_free"),
                 ("procedure", "before_app"), ("procedure", "fast_track"), ("procedure", "bulk_day"),
                 ("procedure", "pre_election"), ("procedure", "noncompetitive"), ("procedure", "flip"),
                 ("procedure", "realloc"), ("procedure", "purpose_change"),
                 ("rights", "stuck"), ("rights", "same_day"), ("rights", "refused"), ("rights", "registration_delay"))
CITIZEN_KEEP = ("parcel_id", "au2", "lat", "lon", "officer", "app_type", "app_status", "app_registered", "app_status_date",
                "decision_date", "decision_no", "days_decision_after_app", "area_m2", "landuse_desc", "cad_from",
                "right_type", "crawled", "zone", "limit", "waiting_days", "day_n", "day_fast", "day_slow", "election",
                "related", "x_till", "y_from", "gap_days", "transfer_days", "median_days", "change")
MAX_CITIZEN_ROWS = 20000


@lru_cache(maxsize=2)
def ub_codes(stamp=None) -> tuple:
    with D.connect() as db:
        return tuple(r[0] for r in db.execute("SELECT au2 FROM places WHERE au1 = ? ORDER BY au2", [UB_AU1]).fetchall())


def citizen_area(code: str) -> bool:
    return bool(code) and code in ub_codes(D.etag("places"))


def _citizen_tables(db, have: dict) -> None:
    """Temp tables: ub (districts), cz (crawled parcels of citizen owners), fam (family-use cadastre parcels granted
    since the law, not owned by a crawled legal entity), cp (both, one row per parcel)."""
    db.execute("CREATE TEMP TABLE ub AS SELECT au2, au2_name FROM places WHERE au1 = ?", [UB_AU1])
    db.execute("""CREATE TEMP TABLE fl AS SELECT parcel_id, any_value(lat) lat, any_value(lon) lon FROM flags
                  WHERE au2 IN (SELECT au2 FROM ub) AND parcel_id IS NOT NULL AND lat IS NOT NULL GROUP BY parcel_id""")
    cad = ("cadastre_parcels" if have["cadastre"] else
           "(SELECT NULL::VARCHAR parcel_id, NULL::VARCHAR au2, NULL::DOUBLE lat, NULL::DOUBLE lon, NULL::VARCHAR valid_from, "
           "NULL::BOOLEAN bulk_day, NULL::VARCHAR landuse, NULL::VARCHAR landuse_desc, NULL::DOUBLE area_m2, "
           "NULL::BOOLEAN is_current WHERE false)")
    db.execute(f"""
        CREATE TEMP TABLE cz AS
        SELECT d.parcel_id, d.au2, coalesce(c.lat, fl.lat) lat, coalesce(c.lon, fl.lon) lon, d.app_type, d.app_status,
               d.app_registered, d.app_status_date, d.decision_date, d.decision_no, d.officer, d.days_decision_after_app,
               coalesce(d.grant_app, false) grant_app, coalesce(d.decided_before_app, false) decided_before_app,
               d.right_type, coalesce(d.landuse_desc, c.landuse_desc) landuse_desc, coalesce(d.area_m2, c.area_m2) area_m2,
               coalesce(d.repeat_free, false) repeat_free, c.valid_from cad_from, coalesce(c.bulk_day, false) bulk_day,
               c.parcel_id IS NOT NULL in_cadastre
        FROM parcel_details d LEFT JOIN {cad} c USING (parcel_id) LEFT JOIN fl USING (parcel_id)
        WHERE d.au2 IN (SELECT au2 FROM ub) AND d.owner_is_entity IS FALSE""")
    db.execute(f"""
        CREATE TEMP TABLE fam AS
        SELECT c.parcel_id, c.au2, c.lat, c.lon, c.valid_from cad_from, c.landuse_desc, c.area_m2 FROM {cad} c
        WHERE c.au2 IN (SELECT au2 FROM ub) AND c.is_current AND NOT coalesce(c.bulk_day, false)
          AND c.landuse IN {FAMILY_USE} AND c.valid_from >= '{LAW_START}'
          AND c.parcel_id NOT IN (SELECT parcel_id FROM parcel_details WHERE owner_is_entity)""")
    db.execute("""
        CREATE TEMP TABLE cp AS
        SELECT parcel_id, coalesce(z.au2, f.au2) au2, coalesce(z.lat, f.lat) lat, coalesce(z.lon, f.lon) lon, z.officer,
               z.app_type, z.app_status, z.app_registered, z.decision_date, z.decision_no, z.right_type,
               coalesce(f.area_m2, z.area_m2) area_m2, coalesce(f.landuse_desc, z.landuse_desc) landuse_desc,
               coalesce(f.cad_from, z.cad_from) cad_from, z.au2 IS NOT NULL crawled
        FROM cz z FULL OUTER JOIN fam f USING (parcel_id)""")


def _citizen_rows(db, have: dict) -> dict[str, list[dict]]:
    _citizen_tables(db, have)
    today = (D.manifest().get("generated_at") or "")[:10] or "2026-11-28"
    big = CITIZEN_LIMIT_M2 * OVERSIZE_FACTOR
    cz_cols = """parcel_id, au2, lat, lon, officer, app_type, app_status, app_registered, app_status_date, decision_date,
                 decision_no, days_decision_after_app, area_m2, landuse_desc, cad_from, right_type, true crawled"""
    cp_cols = """cp.parcel_id, cp.au2, cp.lat, cp.lon, cp.officer, cp.app_type, cp.app_status, cp.app_registered,
                 cp.decision_date, cp.decision_no, cp.area_m2, cp.landuse_desc, cp.cad_from, cp.right_type, cp.crawled"""
    grant = f"grant_app AND regexp_matches(app_type, '{NEW_OR_FREE}')"
    rows: dict[str, list[dict]] = {}
    # law: land that the law does not allow to give this way
    rows["oversize"] = _rows(db, f"""
        SELECT {cp_cols}, {CITIZEN_LIMIT_M2} "limit" FROM cp
        WHERE cp.area_m2 > {big} AND (cp.landuse_desc IN {FAMILY_DESC})
          AND (cp.parcel_id IN (SELECT parcel_id FROM fam) OR cp.parcel_id NOT IN (SELECT parcel_id FROM cz WHERE in_cadastre))
        ORDER BY cp.area_m2 DESC""")
    s3 = """SELECT parcel_id, CASE WHEN regexp_extract(reason, 'бүс: ([a-z_]+)', 1) = 'protect' THEN 'protection_zone'
                                   ELSE 'protected_area' END cls,
                   string_agg(DISTINCT regexp_extract(reason, '— (.*)$', 1), '; ') zone
            FROM flags WHERE signal_id = 'S3_protected_zone' AND au2 IN (SELECT au2 FROM ub) AND parcel_id IS NOT NULL
            GROUP BY ALL"""
    for cls in ("protected_area", "protection_zone"):
        rows[cls] = _rows(db, f"""SELECT {cp_cols}, s.zone FROM ({s3}) s JOIN cp USING (parcel_id) WHERE s.cls = ?
                                  ORDER BY cp.crawled DESC, cp.cad_from DESC NULLS LAST, cp.parcel_id""", [cls])
    special = _rows(db, f"""SELECT {cz_cols}, app_type zone FROM cz
                           WHERE regexp_matches(app_type, 'Тусгай (хамгаалалтай|хэрэгцээний) газар нутагт')""")
    seen = {r["parcel_id"] for r in rows["protected_area"]}
    rows["protected_area"] += [r for r in special if r["parcel_id"] not in seen]
    rows["plan_conflict"] = _rows(db, f"""
        SELECT {cp_cols}, string_agg(DISTINCT regexp_extract(f.reason, '«\\s*(.*?)\\s*»', 1), '; ') zone
        FROM flags f JOIN cp USING (parcel_id)
        WHERE f.signal_id = 'S10a_plan_conflict' AND f.au2 IN (SELECT au2 FROM ub)
        GROUP BY ALL ORDER BY cp.crawled DESC, cp.cad_from DESC NULLS LAST, cp.parcel_id""")
    rows["public_use"] = _rows(db, f"SELECT {cz_cols} FROM cz WHERE regexp_matches(landuse_desc, '{PUBLIC_USE}') "
                                   "ORDER BY decision_date DESC NULLS LAST")
    rows["unregistered"] = _rows(db, """
        SELECT f.parcel_id, f.au2, f.lat, f.lon, z.officer, z.app_type, z.app_status, z.decision_date, z.decision_no,
               z.area_m2, z.landuse_desc, z.right_type, z.parcel_id IS NOT NULL crawled,
               regexp_extract(f.reason, ': (.*)$', 1) zone
        FROM (SELECT DISTINCT parcel_id, au2, lat, lon, reason FROM flags
              WHERE signal_id = 'S6_unregistered_dispute' AND au2 IN (SELECT au2 FROM ub) AND parcel_id IS NOT NULL
                AND (reason ILIKE '%бүртгэгдээгүй%' OR reason ILIKE '%Илүү ашиглаж%')) f
        LEFT JOIN cz z USING (parcel_id)
        WHERE f.parcel_id NOT IN (SELECT parcel_id FROM parcel_details WHERE owner_is_entity)
        ORDER BY f.au2, f.parcel_id""")
    rows["repeat_free"] = _rows(db, f"SELECT {cz_cols} FROM cz WHERE repeat_free ORDER BY decision_date DESC")
    # procedure: how the decision was made
    rows["before_app"] = _rows(db, f"SELECT {cz_cols} FROM cz WHERE decided_before_app ORDER BY decision_date DESC")
    medians = {code: days for code, days in db.execute(f"""
        SELECT au2, median(days_decision_after_app) FROM cz WHERE {grant} AND days_decision_after_app >= 0 GROUP BY au2""").fetchall()}
    rows["fast_track"] = [dict(r, median_days=medians.get(r["au2"])) for r in _rows(db, f"""
        SELECT {cz_cols} FROM cz WHERE {grant} AND days_decision_after_app BETWEEN 0 AND {FAST_DAYS}
        ORDER BY days_decision_after_app, decision_date DESC""")]
    rows["bulk_day"] = _rows(db, f"""
        WITH t AS (SELECT {cz_cols} FROM cz WHERE {grant} AND decision_date IS NOT NULL AND officer IS NOT NULL)
        SELECT t.*, count(*) OVER (PARTITION BY au2, officer, decision_date) day_n FROM t
        QUALIFY day_n >= {BULK_DAY} ORDER BY day_n DESC, decision_date DESC, parcel_id""")
    rows["pre_election"] = sorted(
        (dict(r, election=hit) for r in _rows(db, f"SELECT {cz_cols} FROM cz WHERE {grant}")
         if (hit := election_before(r.get("decision_date")))), key=lambda r: r["decision_date"], reverse=True)
    rows["noncompetitive"] = _rows(db, f"""SELECT {cz_cols} FROM cz WHERE parcel_id IN (
        SELECT parcel_id FROM flags WHERE signal_id = 'S16_noncompetitive' AND au2 IN (SELECT au2 FROM ub))
        ORDER BY decision_date DESC""")
    rows["flip"] = _rows(db, f"""
        SELECT {cz_cols}, date_diff('day', CAST(cad_from AS DATE), CAST(app_registered AS DATE)) transfer_days FROM cz
        WHERE regexp_matches(app_type, '{TRANSFER}') AND NOT bulk_day AND cad_from >= '{LAW_START}'
          AND date_diff('day', CAST(cad_from AS DATE), CAST(app_registered AS DATE)) BETWEEN 0 AND {FLIP_DAYS}
        ORDER BY transfer_days, app_registered DESC""")
    rows["realloc"] = _citizen_realloc(db, have)
    rows["purpose_change"] = _rows(db, """
        SELECT f.parcel_id, f.au2, f.lat, f.lon, z.officer, z.app_type, z.app_status, z.decision_date, z.decision_no,
               coalesce(z.area_m2, c.area_m2) area_m2, coalesce(z.landuse_desc, c.landuse_desc) landuse_desc,
               c.valid_from cad_from, z.parcel_id IS NOT NULL crawled, regexp_extract(f.reason, 'Зориулалт: (.*)$', 1) change
        FROM (SELECT DISTINCT parcel_id, au2, lat, lon, reason FROM flags WHERE signal_id = 'S13_purpose_upgrade'
              AND au2 IN (SELECT au2 FROM ub) AND parcel_id IS NOT NULL
              AND regexp_matches(reason, 'Зориулалт: (Гэр, орон сууцны хашааны газар|Амины орон сууц|Гэр бүлийн хэрэгцээний зуслангийн газар) →')) f
        LEFT JOIN cz z USING (parcel_id) LEFT JOIN """ + ("cadastre_parcels" if have["cadastre"] else
                                                          "(SELECT NULL::VARCHAR parcel_id, NULL::DOUBLE area_m2, NULL::VARCHAR landuse_desc, NULL::VARCHAR valid_from WHERE false)") +
        """ c USING (parcel_id)
        WHERE f.parcel_id NOT IN (SELECT parcel_id FROM parcel_details WHERE owner_is_entity)
        ORDER BY cad_from DESC NULLS LAST, f.parcel_id""")
    # rights: the citizen applicant may have been treated unfairly
    rows["stuck"] = _rows(db, f"""
        SELECT {cz_cols}, date_diff('day', CAST(app_registered AS DATE), DATE '{today}') waiting_days FROM cz
        WHERE regexp_matches(app_status, '{STUCK_STATUS}') AND app_registered IS NOT NULL
          AND date_diff('day', CAST(app_registered AS DATE), DATE '{today}') > {STUCK_DAYS}
        ORDER BY app_registered""")
    rows["same_day"] = _rows(db, f"""
        WITH t AS (SELECT {cz_cols},
                          CASE WHEN days_decision_after_app BETWEEN 0 AND {FAST_CITIZEN_DAYS} THEN 1 ELSE 0 END fast,
                          CASE WHEN app_status ILIKE '%боломжгүй%' OR app_status ILIKE '%татгалз%' OR decision_date IS NULL
                               THEN 1 ELSE 0 END slow
                   FROM cz WHERE app_type ILIKE '%Шинээр газар эзэмших%' AND app_registered IS NOT NULL)
        SELECT t.*, sum(fast) OVER w day_fast, sum(slow) OVER w day_slow, count(*) OVER w day_n
        FROM t WINDOW w AS (PARTITION BY au2, app_registered) QUALIFY day_fast > 0 AND day_slow > 0
        ORDER BY app_registered DESC, parcel_id""")
    rows["refused"] = _rows(db, f"""SELECT {cz_cols} FROM cz
        WHERE app_status ILIKE '%боломжгүй%' OR app_status ILIKE '%татгалз%' ORDER BY app_status_date DESC NULLS LAST""")
    rows["registration_delay"] = _rows(db, f"""
        SELECT {cz_cols}, date_diff('day', CAST(decision_date AS DATE), DATE '{today}') waiting_days FROM cz
        WHERE app_status ILIKE '%Нотариат бүртгэх%' AND decision_date IS NOT NULL AND {grant}
          AND date_diff('day', CAST(decision_date AS DATE), DATE '{today}') > {REGISTRATION_DELAY_DAYS}
        ORDER BY decision_date""")
    return rows


def _citizen_realloc(db, have: dict) -> list[dict]:
    """A parcel ended (or its application was refused) and at the same spot a new parcel went to a citizen within two
    years: the citizen-side version of the pilot `reallocations`, for every Ulaanbaatar district."""
    if not have["cadastre"]:
        return []
    return _rows(db, f"""
        WITH y AS (
            SELECT z.*, c.old_parcel_id FROM cz z JOIN cadastre_parcels c USING (parcel_id)
            WHERE NOT z.bulk_day AND z.lat IS NOT NULL
              AND z.app_status NOT ILIKE '%боломжгүй%' AND z.app_status NOT ILIKE '%татгалз%'
              AND (regexp_matches(z.app_type, '{NEW_GRANT}') OR regexp_matches(z.app_type, '{PRIVATISE}'))),
        x AS (
            SELECT c.parcel_id, c.au2, c.valid_from, c.valid_till, c.lat, c.lon, d.app_registered,
                   CASE WHEN d.app_status ILIKE '%боломжгүй%' OR d.app_status ILIKE '%татгалз%' THEN 'refused' ELSE 'ended' END x_kind
            FROM cadastre_parcels c LEFT JOIN parcel_details d USING (parcel_id)
            WHERE c.au2 IN (SELECT au2 FROM ub) AND c.lat IS NOT NULL
              AND ((NOT c.is_current AND c.valid_till IS NOT NULL)
                   OR d.app_status ILIKE '%боломжгүй%' OR d.app_status ILIKE '%татгалз%'))
        SELECT y.parcel_id, y.au2, y.lat, y.lon, y.officer, y.app_type, y.app_status, y.app_registered, y.decision_date,
               y.decision_no, y.area_m2, y.landuse_desc, y.cad_from, y.right_type, true crawled,
               x.parcel_id related, x.valid_till x_till, y.cad_from y_from,
               CASE WHEN x.x_kind = 'ended' THEN date_diff('day', CAST(x.valid_till AS DATE), CAST(y.cad_from AS DATE)) END gap_days
        FROM x JOIN y ON y.au2 = x.au2 AND y.parcel_id <> x.parcel_id AND coalesce(y.old_parcel_id, '') <> x.parcel_id
             AND y.lat BETWEEN x.lat - {CASE_PLACE_LAT} AND x.lat + {CASE_PLACE_LAT}
             AND y.lon BETWEEN x.lon - {CASE_PLACE_LON} AND x.lon + {CASE_PLACE_LON}
        WHERE (x.x_kind = 'ended' AND y.cad_from >= x.valid_from
               AND date_diff('day', CAST(x.valid_till AS DATE), CAST(y.cad_from AS DATE)) BETWEEN {CASE_GAP_DAYS[0]} AND {CASE_GAP_DAYS[1]})
           OR (x.x_kind = 'refused' AND y.cad_from > coalesce(x.app_registered, x.valid_from))
        ORDER BY y.cad_from DESC, y.parcel_id""")


@lru_cache(maxsize=2)
def _citizen(stamp) -> dict:
    have = available()
    with D.connect() as db:
        places = _rows(db, "SELECT au2, au2_name name FROM places WHERE au1 = ? ORDER BY au2", [UB_AU1])
        raw = _citizen_rows(db, have)
        coverage = {r["au2"]: r for r in _rows(db, """
            SELECT u.au2, (SELECT count(*) FROM cz WHERE cz.au2 = u.au2) crawled_citizen,
                   (SELECT count(DISTINCT officer) FROM cz WHERE cz.au2 = u.au2) officers,
                   (SELECT count(*) FROM fam WHERE fam.au2 = u.au2) family_parcels
            FROM ub u""")}
    codes = [p["au2"] for p in places]
    types, rows_by_key, officers = [], {}, {}
    for n, (group, key) in enumerate(CITIZEN_TYPES, 1):
        items, seen = [], set()
        for r in raw.get(key, []):
            if r.get("parcel_id") and (r["parcel_id"], r.get("related")) not in seen:
                seen.add((r["parcel_id"], r.get("related")))
                items.append({k: r[k] for k in CITIZEN_KEEP if r.get(k) is not None})
        rows_by_key[key] = items
        by_area = {c: len({r["parcel_id"] for r in items if r["au2"] == c}) for c in codes}
        counted: dict[tuple, set] = {}
        for r in items:
            if r.get("officer"):
                counted.setdefault((r["officer"], r["au2"]), set()).add(r["parcel_id"])
                o = officers.setdefault((r["officer"], r["au2"]), {"name": r["officer"], "au2": r["au2"],
                                                                   "parcels": set(), "law": set(), "by_key": {}})
                o["parcels"].add(r["parcel_id"])
                o["by_key"].setdefault(key, set()).add(r["parcel_id"])
                if group == "law":
                    o["law"].add(r["parcel_id"])
        counted = {k: len(v) for k, v in counted.items()}
        types.append({"n": n, "key": key, "group": group, "count": len({r["parcel_id"] for r in items}),
                      "by_area": by_area, "with_officer": len({r["parcel_id"] for r in items if r.get("officer")}),
                      "officers": [{"name": k[0], "au2": k[1], "count": v}
                                   for k, v in sorted(counted.items(), key=lambda kv: (-kv[1], kv[0]))[:12]]})
    # Distinct parcels: one parcel can show up under several types.
    officer_rows = sorted(({"name": o["name"], "au2": o["au2"], "parcels": len(o["parcels"]), "law": len(o["law"]),
                            "by_key": {k: len(v) for k, v in o["by_key"].items()}, "kinds": len(o["by_key"])}
                           for o in officers.values()), key=lambda o: (-o["law"], -o["parcels"], o["name"]))
    by_parcel: dict[str, list] = {}
    for key, items in rows_by_key.items():
        for r in items:
            by_parcel.setdefault(r["parcel_id"], []).append((key, r))
            if r.get("related"):
                by_parcel.setdefault(r["related"], []).append((key, r))
    return {"areas": places, "datasets": have, "types": types, "officers": officer_rows, "coverage": coverage,
            "criteria": {"limit_m2": CITIZEN_LIMIT_M2, "oversize_factor": OVERSIZE_FACTOR, "law_start": LAW_START,
                         "flip_days": FLIP_DAYS, "fast_days": FAST_DAYS, "stuck_days": STUCK_DAYS,
                         "bulk_day": BULK_DAY, "registration_delay_days": REGISTRATION_DELAY_DAYS},
            "_rows": rows_by_key, "_by_parcel": by_parcel}


def _citizen_data() -> dict:
    return _citizen(D.etag("citizen"))


def citizen(db, key: str | None = None, au2: str | None = None) -> dict:
    """Summary of every type (counts per district, officers), or with `key` the rows of one type."""
    data = _citizen_data()
    if not key:
        return {k: v for k, v in data.items() if not k.startswith("_")} | {"generated_at": D.manifest().get("generated_at")}
    n = next(t["n"] for t in data["types"] if t["key"] == key)
    rows = [r for r in data["_rows"][key] if not au2 or r["au2"] == au2]
    return {"key": key, "n": n, "au2": au2, "total": len(rows), "rows": rows[:MAX_CITIZEN_ROWS]}


def _citizen_brief(key: str, r: dict) -> dict:
    n = next(i for i, (_, k) in enumerate(CITIZEN_TYPES, 1) if k == key)
    return {"scheme": "citizen", "n": n, "key": key, **r}


def citizen_for_parcels(ids) -> list[dict]:
    data, out, seen = _citizen_data(), [], set()
    for pid in ids:
        for key, r in data["_by_parcel"].get(pid, []):
            if (key, r["parcel_id"], r.get("related")) not in seen:
                seen.add((key, r["parcel_id"], r.get("related")))
                out.append(_citizen_brief(key, r))
    return sorted(out, key=lambda v: (v["n"], v["parcel_id"]))


def citizen_for_officer(name: str, au2: str) -> list[dict]:
    data = _citizen_data()
    return [_citizen_brief(key, r) for key, items in data["_rows"].items() for r in items
            if r.get("officer") == name and r["au2"] == au2][:MAX_VIOLATION_ROWS * 2]
