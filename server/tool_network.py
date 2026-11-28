"""Cross-source connection network for the journalist tab (/api/tool/network), pilot areas only.

Built in memory from the bundle (no extra backend dataset), cached per bundle version:
  parcel  -decided->  officer          parcel_details (key: the decision names the officer)
  parcel  -owner->    company          parcel_details (same record; legal entities only, keyed by normalised name)
  officer - - ->      official         officer_hom (name match only, never an identity)
  officer -decided->  company          aggregated over the officer's parcels (weight = parcels)
  parcel  -flagged->  signal           flags (only parcels already in the network)
  officer -licence->  licence          officers.licences (the officer's parcels lie inside the licence)
  officer -flagged->  signal           aggregated over the officer's flagged parcels (weight = parcels)
  company - - ->      project/licence  graph.json (company matched by name: dashed)
  auction -won/lost-> bidder           auctions (mle.mn; bidders are the exchange's numbers, never resolved)
  bidder  -companion-> bidder          auction_pairs (always-losing companion, S18c)
Answers: an overview of hubs, a search, or one node's neighbourhood, always capped.
"""
from __future__ import annotations

import json
from collections import defaultdict
from functools import lru_cache

from server import data as D
from server.dashboard import clean_number, parse_json
from server.tool import _norm

PILOT = ("01110", "04322")
PLACE = {"01110": "Баянзүрх", "04322": "Мандал"}
MAX_NODES = 400
PER_NODE = 30


def _tables(db) -> set:
    rows = {r[0] for r in db.execute("SELECT table_name FROM information_schema.tables").fetchall()}
    counts = (D.manifest().get("rows") or {})
    return {t for t in rows if counts.get(t, 1) > 0}


def _rows(db, sql, args=()):
    res = db.execute(sql, args)
    cols = [c[0] for c in res.description]
    return [dict(zip(cols, r)) for r in res.fetchall()]


class Network:
    def __init__(self):
        self.nodes: dict[str, dict] = {}
        self.adj: dict[str, dict[str, dict]] = defaultdict(dict)

    def node(self, nid, kind, label, **attrs):
        if nid not in self.nodes:
            self.nodes[nid] = {"id": nid, "kind": kind, "label": label,
                               **{k: clean_number(v) if isinstance(v, float) else v for k, v in attrs.items() if v is not None}}
        return nid

    def edge(self, a, b, kind, basis, source, weight=1):
        if a == b or a not in self.nodes or b not in self.nodes:
            return
        key = self.adj[a].get(b)
        if key:
            key["weight"] += weight
            return
        e = {"source": a, "target": b, "kind": kind, "basis": basis, "source_dataset": source, "weight": weight}
        self.adj[a][b] = e
        self.adj[b][a] = e


@lru_cache(maxsize=2)
def _build(stamp) -> Network:
    net = Network()
    with D.connect() as db:
        have = _tables(db)
        marks = ", ".join("?" * len(PILOT))
        for code in PILOT:
            net.node(f"place:{code}", "place", PLACE[code], au2=code)
        if "parcel_details" in have:
            for r in _rows(db, f"""SELECT parcel_id, au2, officer, decision_no, decision_date, app_type, owner_is_entity,
                                          entity_name, entity_register, auction_start_price
                                   FROM parcel_details WHERE au2 IN ({marks})""", PILOT):
                pid = net.node(f"parcel:{r['parcel_id']}", "parcel", r["parcel_id"], au2=r["au2"], app_type=r["app_type"],
                               decision_date=r["decision_date"], value_mnt=r["auction_start_price"])
                net.edge(pid, f"place:{r['au2']}", "in", "key", "parcel_details")
                if r["officer"]:
                    oid = net.node(f"officer:{r['au2']}:{r['officer']}", "officer", r["officer"], au2=r["au2"])
                    net.edge(pid, oid, "decided", "key", "parcel_details")
                    net.edge(oid, f"place:{r['au2']}", "works_in", "key", "parcel_details")
                if r["owner_is_entity"] and (r["entity_name"] or r["entity_register"]):
                    cid = net.node(f"company:{_norm(r['entity_name'] or r['entity_register'])}", "company",
                                   r["entity_name"] or r["entity_register"], register=r["entity_register"])
                    net.edge(pid, cid, "owner", "key", "parcel_details")
                    if r["officer"]:
                        net.edge(f"officer:{r['au2']}:{r['officer']}", cid, "decided_for", "key", "parcel_details")
        if "officer_hom" in have:
            for r in _rows(db, f"""SELECT officer, au2, hom_id, hom_name, organization, position, years, land_related
                                   FROM officer_hom WHERE au2 IN ({marks})""", PILOT):
                oid = f"officer:{r['au2']}:{r['officer']}"
                if oid not in net.nodes:
                    continue
                hid = net.node(f"official:{r['hom_id']}", "official", r["hom_name"], organization=r["organization"],
                               position=r["position"], years=parse_json(r["years"], []), land_related=bool(r["land_related"]))
                net.edge(oid, hid, "name_match", "name", "officer_hom")
        if "officers" in have:
            for r in _rows(db, f"SELECT officer, au2, licences, parcels, flagged_share FROM officers WHERE au2 IN ({marks})", PILOT):
                oid = f"officer:{r['au2']}:{r['officer']}"
                if oid in net.nodes:
                    net.nodes[oid].update({"parcels": r["parcels"], "flagged_share": clean_number(r["flagged_share"])})
                    for code in parse_json(r["licences"], [])[:20]:
                        lid = net.node(f"licence:{code}", "licence", code)
                        net.edge(oid, lid, "licence_area", "spatial", "officers")
        if "flags" in have:
            for sid, pid in db.execute(f"SELECT DISTINCT signal_id, parcel_id FROM flags WHERE au2 IN ({marks}) AND parcel_id IS NOT NULL",
                                       PILOT).fetchall():
                node = f"parcel:{pid}"
                if node in net.nodes:
                    gid = net.node(f"signal:{sid}", "signal", sid)
                    net.edge(node, gid, "flagged", "key", "flags")
                    for other, e in list(net.adj[node].items()):
                        if net.nodes[other]["kind"] == "officer":
                            net.edge(other, gid, "flagged_decisions", "key", "flags")
        if "auctions" in have:
            for r in _rows(db, f"""SELECT auction_id, code, au2, year, start_price, final_bid, participants, n_bidders,
                                          winner_entity, companion_entity, single_participant, ghost_bidders, cover_bidder
                                   FROM auctions WHERE au2 IN ({marks}) AND winner_entity IS NOT NULL""", PILOT):
                aid = net.node(f"auction:{r['auction_id']}", "auction", r["code"] or str(r["auction_id"]), au2=r["au2"],
                               year=r["year"], start_price=r["start_price"], final_bid=r["final_bid"],
                               participants=r["participants"], bidders=r["n_bidders"], auction_id=r["auction_id"],
                               flags=[k for k in ("single_participant", "ghost_bidders", "cover_bidder") if r[k]])
                net.edge(aid, f"place:{r['au2']}", "in", "key", "auctions")
                wid = net.node(f"bidder:{r['winner_entity']}", "bidder", f"№{r['winner_entity']}")
                net.edge(aid, wid, "won", "key", "auctions")
                if r["companion_entity"]:
                    lid = net.node(f"bidder:{r['companion_entity']}", "bidder", f"№{r['companion_entity']}")
                    net.edge(aid, lid, "lost", "key", "auctions")
        if "auction_pairs" in have:
            for r in _rows(db, "SELECT winner_entity, companion_entity, together, cover_auctions FROM auction_pairs"):
                a, b = f"bidder:{r['winner_entity']}", f"bidder:{r['companion_entity']}"
                if a in net.nodes or b in net.nodes:
                    net.node(a, "bidder", f"№{r['winner_entity']}")
                    net.node(b, "bidder", f"№{r['companion_entity']}")
                    net.edge(a, b, "companion", "key", "auction_pairs", weight=int(r["together"] or 1))
    try:
        graph = json.loads(D.raw("graph.json"))
        gnodes = {n["id"]: n for n in graph.get("nodes", [])}
        by_name = {f"company:{_norm(n['label'])}": n for n in graph.get("nodes", [])
                   if n.get("kind") == "company" and n.get("label")}
        linked = {gid["id"]: ours for ours, gid in by_name.items() if ours in net.nodes}
        for e in graph.get("edges", []):
            for a, b in ((e["source"], e["target"]), (e["target"], e["source"])):
                ours = linked.get(a)
                if ours and b.startswith(("project:", "licence:")):
                    other = gnodes.get(b) or {}
                    net.node(b, b.split(":", 1)[0], other.get("label") or b.split(":", 1)[1])
                    net.edge(ours, b, e.get("kind") or "linked", "name", "graph.json")
                    net.nodes[ours].setdefault("status", (gnodes.get(a) or {}).get("status"))
    except (KeyError, ValueError):
        pass
    return net


def _degree(net: Network, nid: str) -> int:
    return len(net.adj.get(nid, {}))


def _subgraph(net: Network, ids: list[str], limit: int) -> dict:
    keep = list(dict.fromkeys(ids))[:limit]
    chosen = set(keep)
    edges = []
    seen = set()
    for a in keep:
        for b, e in net.adj.get(a, {}).items():
            if b in chosen and id(e) not in seen:
                seen.add(id(e))
                edges.append(e)
    nodes = [{**net.nodes[n], "degree": _degree(net, n)} for n in keep]
    return {"nodes": nodes, "edges": edges}


def _neighbours(net: Network, nid: str, per_node: int = PER_NODE) -> tuple[list[str], int]:
    """Neighbours, non-parcels first (parcels are many), heaviest edges first; capped."""
    items = sorted(net.adj.get(nid, {}).items(),
                   key=lambda kv: (net.nodes[kv[0]]["kind"] == "parcel", -kv[1]["weight"], -_degree(net, kv[0])))
    return [b for b, _ in items[:per_node]], max(0, len(items) - per_node)


def network(db, au2: str | None = None, q: str = "", node: str = "", depth: int = 1, limit: int = 200) -> dict:
    net = _build(D.etag("network"))
    limit = max(10, min(int(limit or 200), MAX_NODES))
    counts = defaultdict(int)
    for n in net.nodes.values():
        counts[n["kind"]] += 1
    meta = {"counts": dict(counts), "edges_total": sum(len(v) for v in net.adj.values()) // 2}
    if node:
        if node not in net.nodes:
            return {"found": False, "node": node, **meta}
        ids, hidden = [node], {}
        frontier = [node]
        for _ in range(max(1, min(depth, 2))):
            nxt = []
            for f in frontier:
                nb, more = _neighbours(net, f, PER_NODE if f == node else 8)
                if more:
                    hidden[f] = more
                nxt += [b for b in nb if b not in ids]
                ids += nb
            frontier = nxt
        return {"found": True, "mode": "node", "focus": node, "hidden": hidden, **_subgraph(net, ids, limit), **meta}
    if q:
        needle = q.strip().lower()
        hits = [n for n in net.nodes.values() if needle in str(n["label"]).lower() or needle == n["id"].split(":")[-1]]
        hits.sort(key=lambda n: (n["kind"] == "parcel", -_degree(net, n["id"])))
        ids = []
        for h in hits[:12]:
            ids.append(h["id"])
            ids += _neighbours(net, h["id"], 10)[0]
        return {"found": bool(hits), "mode": "search", "query": q, "hits": [h["id"] for h in hits[:12]],
                **_subgraph(net, ids, limit), **meta}
    places = [f"place:{au2}"] if au2 in PILOT else [f"place:{c}" for c in PILOT]
    def top(kind, k):
        pool = [n for n in net.nodes.values() if n["kind"] == kind
                and (not au2 or n.get("au2") in (None, au2) or kind in ("company", "bidder", "official", "licence", "project"))]
        return [n["id"] for n in sorted(pool, key=lambda n: -_degree(net, n["id"]))[:k]]
    ids = places + top("officer", 14) + top("company", 14) + top("official", 10) + top("auction", 10) + top("bidder", 12) \
        + top("signal", 8) + top("licence", 6) + top("project", 6)
    sub = _subgraph(net, ids, limit)
    linked = {e["source"] for e in sub["edges"]} | {e["target"] for e in sub["edges"]}
    sub["nodes"] = [n for n in sub["nodes"] if n["id"] in linked or n["kind"] == "place"]   # no floating dots
    return {"found": True, "mode": "overview", **sub, **meta}


DECL_COLUMNS = ("year", "position", "organization", "income_declarant", "income_family", "income_asset_sales",
                "real_estate_units", "real_estate_value", "land_value", "vehicles_value", "savings", "loans",
                "assets_total", "assets_change", "income_cumulative", "land_text", "vehicles_text", "investments_text")


def declarations(db, officer: str, au2: str | None = None) -> dict:
    """Hand-exported asset declarations (backend dataset hom_declarations) of one officer, by year."""
    if "hom_declarations" not in _tables(db):
        return {"available": False, "officer": officer, "years": []}
    cols = ", ".join(DECL_COLUMNS)
    sql = f"SELECT hom_name, au2, {cols} FROM hom_declarations WHERE officer_key = ?" + (" AND (au2 = ? OR au2 IS NULL)" if au2 else "")
    rows = _rows(db, sql + " ORDER BY year", [officer] + ([au2] if au2 else []))
    clean = [{k: clean_number(v) if isinstance(v, float) else v for k, v in r.items()} for r in rows]
    return {"available": True, "officer": officer, "hom_name": clean[0]["hom_name"] if clean else None, "years": clean}


GROUP_ORDER = ("place", "officer", "company", "official", "signal", "auction", "bidder", "project", "licence", "parcel")


def _row(net: Network, nid: str, edge: dict | None = None) -> dict:
    n = net.nodes[nid]
    row = {**n, "degree": _degree(net, nid)}
    if edge:
        row["edge"] = {k: edge[k] for k in ("kind", "basis", "source_dataset", "weight")}
    if n["kind"] == "parcel":
        row["signals"] = [net.nodes[o]["label"] for o in net.adj.get(nid, {}) if net.nodes[o]["kind"] == "signal"]
        row["officers"] = [net.nodes[o]["label"] for o in net.adj.get(nid, {}) if net.nodes[o]["kind"] == "officer"]
    return row


def entity(db, nid: str, cap: int = 150) -> dict:
    """One entity and everything linked to it, grouped by kind (linked-table view)."""
    net = _build(D.etag("network"))
    if nid not in net.nodes:
        return {"found": False, "id": nid}
    groups: dict[str, list] = defaultdict(list)
    for other, e in net.adj.get(nid, {}).items():
        groups[net.nodes[other]["kind"]].append(_row(net, other, e))
    out = {}
    for kind in GROUP_ORDER:
        rows = groups.get(kind)
        if not rows:
            continue
        rows.sort(key=lambda r: (-(r.get("edge") or {}).get("weight", 1), -len(r.get("signals") or []), -r["degree"]))
        out[kind] = {"total": len(rows), "rows": rows[:cap]}
    return {"found": True, "node": _row(net, nid), "groups": out}


def entities(db, q: str = "", limit: int = 40) -> dict:
    """Search hits, or starting points (most connected per kind) when there is no query."""
    net = _build(D.etag("network"))
    if q:
        needle = q.strip().lower()
        hits = [n for n in net.nodes.values() if needle in str(n["label"]).lower() or needle == n["id"].split(":")[-1]]
        hits.sort(key=lambda n: (n["kind"] == "parcel", -_degree(net, n["id"])))
        return {"query": q, "rows": [_row(net, n["id"]) for n in hits[:limit]], "total": len(hits)}
    def top(kind, k, key=None):
        pool = [n for n in net.nodes.values() if n["kind"] == kind]
        pool.sort(key=key or (lambda n: -_degree(net, n["id"])))
        return [_row(net, n["id"]) for n in pool[:k]]
    flagged = lambda n: (-len(n.get("flags") or []), -_degree(net, n["id"]))  # noqa: E731
    companions = lambda n: (-sum(1 for o in net.adj.get(n["id"], {}).values() if o["kind"] == "companion"), -_degree(net, n["id"]))  # noqa: E731
    counts, links, seen = defaultdict(int), defaultdict(lambda: {"count": 0}), set()
    for n in net.nodes.values():
        counts[n["kind"]] += 1
    for a, nbrs in net.adj.items():
        for b, e in nbrs.items():
            if id(e) in seen:
                continue
            seen.add(id(e))
            ka, kb = sorted((net.nodes[a]["kind"], net.nodes[b]["kind"]))
            key = (ka, kb, e["kind"], e["basis"])
            links[key]["count"] += 1
    schema = {"nodes": dict(counts), "links": [{"a": a, "b": b, "kind": k, "basis": basis, "count": v["count"]}
                                               for (a, b, k, basis), v in links.items()]}
    return {"schema": schema, "start": {"officer": top("officer", 12, lambda n: (-(n.get("parcels") or 0),)),
                      "company": top("company", 12), "auction": top("auction", 10, flagged),
                      "bidder": top("bidder", 10, companions), "signal": top("signal", 10)}}
