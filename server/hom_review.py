"""Manual review of asset declarations (ХОМ) for the journalist tab, team-only (/api/hf/hom/...).

Individual declarations on the public ХОМ site sit behind reCAPTCHA. We never automate that: a teammate opens a
declaration by hand and records a few facts here. This module
  * ranks the pilot areas' responsible officers to review first (public data only: officers, officer_hom, S17), and
  * stores each hand-made entry as JSON in the private dataset (incoming/hom_manual/), through the server's HF token.
Entries hold only the declarant's own aggregate facts. Family members' names or details, registers, addresses and
phone numbers are refused; free text is short and checked.
"""
from __future__ import annotations

import datetime
import hashlib
import json
import os
import re

from server.dashboard import clean_number, parse_json

PILOT = ("01110", "04322")
PREFIX = "incoming/hom_manual"
COUNTS = ("land_parcels", "apartments", "other_real_estate", "vehicles")
NAME_LIKE = re.compile(r"(?:^|[\s,;(])[А-ЯӨҮЁ]{1,2}\.\s?[А-ЯӨҮЁ][а-яөүё]{2,}")
REGISTER_LIKE = re.compile(r"[А-ЯӨҮЁ]{2}\s?\d{8}|\b\d{8}\b|\+?976")
SLUG = re.compile(r"[^0-9A-Za-zА-ЯӨҮЁа-яөүё]+")


class BadEntry(ValueError):
    pass


def _rows(db, sql, args=()):
    res = db.execute(sql, args)
    cols = [c[0] for c in res.description]
    return [dict(zip(cols, r)) for r in res.fetchall()]


def _datasets(db) -> set:
    return {r[0] for r in db.execute("SELECT table_name FROM information_schema.tables").fetchall()}


def review_list(db, areas=PILOT, limit: int = 25) -> dict:
    """Officers to review first: S17-flagged, then those with a land-office declaration candidate, then by parcels."""
    have = _datasets(db)
    if "officers" not in have:
        return {"officers": [], "areas": list(areas)}
    marks = ", ".join("?" * len(areas))
    officers = _rows(db, f"SELECT officer, au2, parcels, decisions, max_parcels_day, busiest_day, flagged_share, "
                         f"before_app_share, noncompetitive_share FROM officers WHERE au2 IN ({marks})", list(areas))
    flagged = set()
    for (au2, evidence) in db.execute(f"SELECT au2, evidence FROM signals WHERE signal_id = 'S17_officer_pattern' "
                                      f"AND au2 IN ({marks})", list(areas)).fetchall():
        for o in parse_json(evidence, {}).get("officers") or []:
            flagged.add((au2, o.get("name")))
    candidates: dict = {}
    if "officer_hom" in have:
        for r in _rows(db, f"SELECT officer, au2, hom_id, hom_name, organization, position, years, land_related "
                           f"FROM officer_hom WHERE au2 IN ({marks}) ORDER BY land_related DESC, hom_name", list(areas)):
            candidates.setdefault((r["au2"], r["officer"]), []).append(
                {**r, "years": parse_json(r["years"], []), "hom_id": str(r["hom_id"]) if r["hom_id"] is not None else None})
    out = []
    for o in officers:
        key = (o["au2"], o["officer"])
        cands = candidates.get(key, [])
        land = [c for c in cands if c["land_related"]]
        reasons = (["S17"] if key in flagged else []) + (["ХОМ"] if land else [])
        out.append({**{k: clean_number(v) if isinstance(v, float) else v for k, v in o.items()},
                    "s17": key in flagged, "candidates": (land or cands)[:5], "candidates_total": len(cands),
                    "reasons": reasons})
    out.sort(key=lambda r: (not r["s17"], not r["candidates"] or not r["candidates"][0]["land_related"],
                            -(r["parcels"] or 0)))
    return {"officers": out[:limit], "total": len(out), "areas": list(areas)}


def _int(value, name, low=0, high=10_000_000_000_000):
    if value in (None, ""):
        return None
    if not re.fullmatch(r"\d{1,14}", str(value)):
        raise BadEntry(f"{name}: whole number expected")
    number = int(value)
    if not low <= number <= high:
        raise BadEntry(f"{name}: out of range")
    return number


def clean_entry(raw: dict, allowed: set) -> dict:
    officer, au2 = str(raw.get("officer") or "").strip(), str(raw.get("au2") or "").strip()
    if (au2, officer) not in allowed:
        raise BadEntry("officer is not on the review list")
    year = _int(raw.get("year"), "year", 2015, 2030)
    if year is None:
        raise BadEntry("year is required")
    notes = re.sub(r"\s+", " ", str(raw.get("notes") or "")).strip()
    if len(notes) > 300:
        raise BadEntry("notes: at most 300 characters")
    if NAME_LIKE.search(notes) or REGISTER_LIKE.search(notes):
        raise BadEntry("notes must not contain names, register or phone numbers (family members included)")
    same = str(raw.get("same_person") or "")
    if same not in ("yes", "unsure", "no"):
        raise BadEntry("same_person: yes, unsure or no")
    entry = {"officer": officer, "au2": au2, "year": year, "hom_id": re.sub(r"\D", "", str(raw.get("hom_id") or ""))[:12] or None,
             "same_person": same, "business_interests": bool(raw.get("business_interests")),
             "income_mnt": _int(raw.get("income_mnt"), "income_mnt"), "notes": notes or None}
    for key in COUNTS:
        entry[key] = _int(raw.get(key), key, 0, 999)
    entry["entered_at"] = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")
    return entry


def _path(entry: dict) -> str:
    slug = SLUG.sub("-", entry["officer"]).strip("-")[:40]
    digest = hashlib.sha1(f"{entry['au2']}|{entry['officer']}".encode()).hexdigest()[:8]
    return f"{PREFIX}/{entry['au2']}__{slug}-{digest}__{entry['year']}.json"


def save(entry: dict, repo: str) -> dict:
    from huggingface_hub import HfApi
    api = HfApi(token=os.environ["HF_TOKEN"])
    if not api.dataset_info(repo).private:
        raise BadEntry("refusing: dataset is not private")
    path = _path(entry)
    api.upload_file(path_or_fileobj=json.dumps(entry, ensure_ascii=False, indent=1).encode(), path_in_repo=path,
                    repo_id=repo, repo_type="dataset", commit_message=f"ХОМ manual entry {entry['au2']} {entry['year']}")
    return {"saved": path}


def entries(repo: str) -> list:
    from huggingface_hub import HfApi, hf_hub_download
    api = HfApi(token=os.environ["HF_TOKEN"])
    try:
        files = [f.path for f in api.list_repo_tree(repo, repo_type="dataset", path_in_repo=PREFIX) if f.path.endswith(".json")]
    except Exception:  # noqa: BLE001 — folder does not exist yet
        return []
    out = []
    for path in sorted(files):
        local = hf_hub_download(repo, path, repo_type="dataset", token=os.environ["HF_TOKEN"])
        with open(local, encoding="utf-8") as f:
            out.append(json.load(f))
    return out
