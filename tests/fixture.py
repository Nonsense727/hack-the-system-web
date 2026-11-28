"""Generate a small synthetic data bundle that follows contract/schema.json.

No real data and no HF token needed: CI uses it, and `make demo` runs the dashboard on it.
Columns come from the contract; a column the fixture sets but the contract no longer has is an
error (a breaking contract change), a new contract column the fixture does not know is just null.
Run: python tests/fixture.py [out_dir]   (default data/fixture/v1)
"""
from __future__ import annotations

import hashlib
import json
import pathlib
import shutil
import sys

import duckdb

ROOT = pathlib.Path(__file__).resolve().parents[1]
CONTRACT = ROOT / "contract/schema.json"

UB, AIMAG = "Улаанбаатар", "Жишээ аймаг"
PLACES = [("01101", "011", UB, "Жишээ дүүрэг А", 106.90, 47.92), ("01102", "011", UB, "Жишээ дүүрэг Б", 106.95, 47.90),
          ("04101", "041", AIMAG, "Жишээ сум", 103.00, 46.00)]
CENTER = {code: (lon, lat) for code, *_, lon, lat in PLACES}


def square(lon, lat, d=0.002):
    ring = [[lon - d, lat - d], [lon + d, lat - d], [lon + d, lat + d], [lon - d, lat + d], [lon - d, lat - d]]
    return {"type": "Polygon", "coordinates": [ring]}


def j(value):
    return json.dumps(value, ensure_ascii=False)


def rows() -> dict[str, list[dict]]:
    out: dict[str, list[dict]] = {k: [] for k in ("places", "risk", "explanations", "stability", "alerts", "alerts_live",
                                                  "checks", "signals", "flags", "cells", "officers",
                                                  "auctions", "auction_pairs")}
    for code, au1, au1_name, name, *_ in PLACES:
        out["places"].append({"au2": code, "au1": au1, "au1_name": au1_name, "au2_name": name})
    for rank, (code, au1, au1_name, name, lon, lat) in enumerate(PLACES):
        for period, risk in (("2023", 1.5 + rank), ("2024", 9.0 - 3 * rank), ("2024-05", 6.0 - rank)):
            top = [{"signal_id": "S1_allocation_spike", "period": "2024-05" if period != "2023" else "2023-03",
                    "reason": "Жишээ: шинэ олголт огцом өссөн", "contrib": round(risk * 0.6, 2), "value": 120.0,
                    "baseline": 30.0, "zscore": 4.1, "parcel_ids": ["10001", "10002"]},
                   {"signal_id": "S10a_plan_conflict", "period": period[:4], "reason": "Жишээ: төлөвлөгөөтэй зөрсөн",
                    "contrib": round(risk * 0.4, 2)}]
            out["risk"].append({"au2": code, "au1": au1, "au1_name": au1_name, "au2_name": name, "period": period,
                                "risk": risk, "n_signals": 2, "top_signals": j(top)})
            out["explanations"].append({"au2": code, "period": period, "headline": f"{name}: жишээ тайлбар",
                                        "bullets": j(["Жишээ өгүүлбэр 1.", "Жишээ өгүүлбэр 2."]),
                                        "checklist": j(["Жишээ шалгах зүйл"]), "text_md": "**Жишээ** тайлбар"})
            out["stability"].append({"au2": code, "period": period, "base_rank": float(rank + 1),
                                     "top10_freq": 0.9 - 0.2 * rank, "robust": rank == 0})
            out["checks"] += [{"au2": code, "period": period, "check_id": "C1", "signal_id": "S1_allocation_spike",
                               "title": "Жишээ автомат шалгалт", "mode": "auto", "status": "confirmed",
                               "result_text": "Жишээ үр дүн", "sources": j(["egazar"]), "request_md": None},
                              {"au2": code, "period": period, "check_id": "C2", "signal_id": "S10a_plan_conflict",
                               "title": "Жишээ мэдээлэл хүсэх", "mode": "manual", "status": "request",
                               "result_text": None, "sources": j([]), "request_md": "Жишээ албан бичгийн төсөл"}]
        for sid, period, value, base, z, ev in (
                ("S1_allocation_spike", "2024-05", 120.0, 30.0, 4.1,
                 {"reason": "Жишээ огцом өсөлт", "campaign_like": True, "weekend_share": 0.4, "active_days": 3,
                  "max_per_day": 80, "parcel_ids": ["10001", "10002"]}),
                ("S1_allocation_spike", "2023-03", 40.0, 30.0, 0.8, {"reason": "Жишээ"}),
                ("S10a_plan_conflict", "2024", 0.12, 0.02, 3.6,
                 {"reason": "Жишээ зөрчил", "in_other_plan": 12, "alloc": 100, "conflict_zones": {"Жишээ бүс": 12}}),
                ("S10a_plan_conflict", "2023", 0.01, 0.02, 0.0, {"reason": "Жишээ"}),
                ("S11a_licence_protected", "2024", 1.0, None, 3.2,
                 {"reason": "Жишээ лиценз", "licences": [{"code": "MV-000123"}]}),
                ("S12_new_cluster", "2024-05", 25.0, 2.0, 5.0, {"reason": "Жишээ шинэ кластер"})):
            out["signals"].append({"signal_id": sid, "au2": code, "period": period, "value": value, "baseline": base,
                                   "zscore": z - 0.5 * rank, "n": 100, "evidence": j(ev),
                                   "sentence": f"Жишээ өгүүлбэр ({sid})", "caveat": "Жишээ анхааруулга"})
        for i in range(3):
            g = square(lon + 0.01 * i, lat)
            out["flags"].append({"parcel_id": str(10001 + i), "licence_code": None, "au2": code, "period": "2024-05",
                                 "signal_id": "S1_allocation_spike", "reason": "Жишээ шалтгаан",
                                 "description": "Жишээ тайлбар", "geometry": j(g), "lon": lon + 0.01 * i, "lat": lat})
        out["flags"].append({"parcel_id": None, "licence_code": "MV-000123", "au2": code, "period": "2024",
                             "signal_id": "S11a_licence_protected", "reason": "Жишээ: хамгаалалттай бүс",
                             "description": None, "geometry": j(square(lon, lat + 0.05, 0.01)),
                             "lon": lon, "lat": lat + 0.05})
        out["flags"].append({"parcel_id": "10009", "licence_code": None, "au2": code, "period": "2024",
                             "signal_id": "S10a_plan_conflict", "reason": "Жишээ", "description": None,
                             "geometry": None, "lon": None, "lat": None})        # unmapped parcel
        cell = hashlib.md5(f"cell-{code}".encode()).hexdigest()
        out["cells"].append({"cell_id": cell, "au2": code, "period": "2024-05", "n6": 25 - rank,
                             "geometry": j(square(lon, lat - 0.05, 0.01)), "xmin": lon - 0.01, "ymin": lat - 0.06,
                             "xmax": lon + 0.01, "ymax": lat - 0.04})
        out["flags"].append({"parcel_id": str(20001 + rank), "licence_code": None, "au2": code, "period": "2024-05",
                             "signal_id": "S12_new_cluster", "reason": "Жишээ", "description": None,
                             "geometry": j(square(lon, lat - 0.05)), "lon": lon, "lat": lat - 0.05})
        out["alerts"].append({"au2": code, "au1_name": au1_name, "au2_name": name, "period": "2024-05",
                              "signal_id": "S1_allocation_spike", "signal_name": "Жишээ дохио", "zscore": 4.1 - rank,
                              "value": 120.0, "baseline": 30.0, "sentence": "Жишээ сэрэмжлүүлэг", "strength": "хүчтэй",
                              "when": "2024 оны 5-р сар", "checklist": j(["Жишээ"]), "caveat": "Жишээ",
                              "parcel_ids": j(["10001"])})
        out["alerts_live"].append({"au2": code, "au1_name": au1_name, "au2_name": name, "month": "2026-01",
                                   "days_elapsed": 10, "count_so_far": 50, "projected": 150.0, "baseline": 40.0,
                                   "zscore": 3.5 - rank, "weekend_share": 0.3, "top_landuse": "2201",
                                   "parcel_ids": j(["10001"]), "sentence": "Жишээ урьдчилсан", "strength": "дунд",
                                   "as_of": "2026-01-10T00:00:00"})
    officer_rows = [("Б.Жишээ", "01101", 40, 12, 0.6, 0.5, 0.4, 0.3, 0.7, 2, '["MV-000123"]',
                     '[{"name": "Жишээ ХХК", "register": "1234567", "parcels": 5}]'),
                    ("Д.Туршилт", "01101", 15, 3, 0.1, 0.0, 0.0, 0.05, 0.2, 0, "[]", "[]")]
    officer_rows += [(f"Х.Бусад{i}", "04101", 20 + i, 2 + i % 3, 0.1, 0.05, 0.0, 0.1, 0.2, 0, "[]", "[]") for i in range(10)]
    for name, au2, parcels, day, hv, hu, lic, nc, fl, risky, licences, companies in officer_rows:
        out["officers"].append({"officer": name, "au2": au2, "parcels": parcels, "decisions": parcels // 4,
                                "grants": parcels, "share_of_soum_crawled": 0.5, "active_days": 10, "max_parcels_day": day,
                                "busiest_day": "2026-05-10", "busiest_year": "2026", "value_mnt": 1.5e9,
                                "value_median_mnt": 3.0e6, "high_value_share": hv, "high_use_share": hu,
                                "mining_use_parcels": 1, "in_licence_share": lic, "licences": licences,
                                "noncompetitive_share": nc, "before_app_share": 0.25, "repeat_free": 0, "flagged_share": fl,
                                "flag_signals": '{"S1": 3}', "entity_parcels": 5, "licence_holder_parcels": 2,
                                "contractor_parcels": 1, "risky_company_parcels": risky, "companies": companies,
                                "first_decision": "2024-01-02", "last_decision": "2026-06-01", "parcel_ids": '["10001"]'})
    # auctions: 04101 has a companion pair (#500 always beats #501) and lone participants; 01101 is ordinary
    auction_rows = [("04101", 2026, 2, 2, 500, 501), ("04101", 2026, 2, 2, 500, 501), ("04101", 2026, 2, 2, 500, 501),
                    ("04101", 2026, 1, 1, 600, None), ("04101", 2025, 3, 3, 700, None)]
    auction_rows += [("01101", 2026, 4, 4, 800 + i, None) for i in range(6)] + [("01101", 2026, 1, 1, 900, None)]
    for i, (au2, year, part, bidders, winner, companion) in enumerate(auction_rows):
        out["auctions"].append({"auction_id": 1000 + i, "code": f"{year}-{i:05d}", "au2": au2, "year": str(year),
                                "start_date": f"{year}-05-{i % 27 + 1:02d} 10:00", "end_date": f"{year}-05-{i % 27 + 1:02d} 15:00",
                                "land_type": "Газар өмчлөх", "landuse_code": "3401", "area_m2": 400.0,
                                "is_reauction": False, "start_price": 320000.0, "final_bid": 420000.0, "uplift": 1.3125,
                                "participants": part, "n_bidders": bidders, "n_bids": bidders * 2, "winner_entity": winner,
                                "bids_fetched": True, "single_participant": part == 1, "ghost_bidders": False,
                                "cover_bidder": companion is not None, "companion_entity": companion})
    out["auction_pairs"].append({"winner_entity": 500, "companion_entity": 501, "together": 8, "winner_wins": 8,
                                 "cover_auctions": 3, "soums": 1, "au2_list": '["04101"]', "first_year": "2026",
                                 "last_year": "2026", "start_value_mnt": 960000.0, "final_value_mnt": 1260000.0,
                                 "median_uplift": 1.3125, "id_gap": 1, "auction_codes": '["2026-00000"]'})
    return out


def files() -> dict:
    nodes = [{"id": f"au2:{c}", "label": n, "kind": "au2", "degree": 2, "community": 0, "au2": c, "risk_max": 9.0,
              "risk_latest": 6.0, "risk_latest_year": "2024"} for c, _, _, n, *_ in PLACES]
    nodes += [{"id": "company:1234567", "label": "Жишээ ХХК", "kind": "company", "degree": 1, "community": 0,
               "projects": 2, "au2_count": 1, "flags": 1, "status": "active", "ownership": None, "licences": 0,
               "also_licence_holder": False},
              {"id": "signal:S1_allocation_spike", "label": "S1", "kind": "signal", "degree": 3, "community": 1}]
    edges = [{"source": f"au2:{c}", "target": "signal:S1_allocation_spike", "kind": "flagged", "weight": 1,
              "years": {"2024": 1}} for c, *_ in PLACES]
    edges.append({"source": "company:1234567", "target": "au2:01101", "kind": "works_in", "weight": 2})
    return {
        "boundaries.geojson": {"type": "FeatureCollection", "features": [
            {"type": "Feature", "properties": {"au2": c, "boundary_name": n}, "geometry": square(lon, lat, 0.1)}
            for c, _, _, n, lon, lat in PLACES]},
        "graph.json": {"nodes": nodes, "edges": edges, "signal_titles": {"S1": "Жишээ дохио"},
                       "unresolved_years": 0, "undated_links": 0},
        "texts.json": {"published_names": {"S1_allocation_spike": "Жишээ дохио", "S10a_plan_conflict": "Жишээ 10"},
                       "campaign_caveat": "Жишээ кампанит ажлын анхааруулга", "weights": {"S1": 1.0}},
        "alignment.json": {},
    }


def build(out: pathlib.Path) -> pathlib.Path:
    schema = json.loads(CONTRACT.read_text(encoding="utf-8"))
    data = rows()
    shutil.rmtree(out, ignore_errors=True)
    out.mkdir(parents=True)
    db = duckdb.connect()
    counts = {}
    for name, spec in schema["datasets"].items():
        cols = [(c["name"], c["type"]) for c in spec["columns"]]
        names = [c for c, _ in cols]
        for row in data.get(name, []):
            extra = set(row) - set(names)
            if extra:
                raise SystemExit(f"contract change: {name} no longer has {sorted(extra)} — update server/ and tests/")
        db.execute(f'CREATE TABLE "{name}" ({", ".join(f"{chr(34)}{c}{chr(34)} {t}" for c, t in cols)})')
        values = [tuple(row.get(c) for c in names) for row in data.get(name, [])]
        if values:
            db.executemany(f'INSERT INTO "{name}" VALUES ({", ".join("?" * len(names))})', values)
        target = str(out / spec["file"]).replace("'", "''")
        db.execute(f"COPY \"{name}\" TO '{target}' (FORMAT PARQUET)")
        counts[name] = len(values)
    for name, content in files().items():
        if name in schema["files"]:
            (out / name).write_text(json.dumps(content, ensure_ascii=False), encoding="utf-8")
    shutil.copyfile(CONTRACT, out / "schema.json")
    manifest = {"version": schema["version"], "generated_at": "2026-01-01T00:00:00+00:00", "backend_commit": "fixture",
                "backend_dirty": False, "rows": counts,
                "files": {p.name: {"bytes": p.stat().st_size, "sha256": hashlib.sha256(p.read_bytes()).hexdigest()}
                          for p in sorted(out.iterdir())}}
    (out / "manifest.json").write_text(json.dumps(manifest, indent=1), encoding="utf-8")
    return out


if __name__ == "__main__":
    target = pathlib.Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "data/fixture/v1"
    print(f"synthetic bundle -> {build(target)}")
