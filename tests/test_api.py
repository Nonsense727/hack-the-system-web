"""HTTP tests for the dashboard endpoints and the flexible /api/v1 API (synthetic bundle)."""
from __future__ import annotations

import json


# ------------------------------------------------------------------------------- dashboard + static
def test_index_page_renders_with_messages(client):
    status, headers, body = client.get("/")
    text = body.decode()
    assert status == 200 and headers["Content-Type"].startswith("text/html")
    assert '<script id="mn-messages"' in text and "{{" not in text


def test_static_assets_and_path_traversal(client):
    for path in ("/app.js", "/app.css", "/leaflet.js", "/leaflet.css", "/cosmos-3.6.1.min.js", "/icon.svg"):
        assert client.get(path)[0] == 200, path
    assert client.get("/app.js")[1]["Content-Type"] == "text/javascript"
    for path in ("/../server/app.py", "/%2e%2e/server/app.py", "/missing.js", "/index.html"):
        assert client.get(path)[0] == 404, path


def test_catalog(client):
    cat = client.json("/api/catalog")
    assert cat["periods"] == ["2023", "2024", "2024-05"]
    assert cat["demo"] is False and set(cat["places"]) == {"01101", "01102", "04101"}
    assert cat["max_risk"] == 9.0 and cat["disclaimer"]


def test_period_ranking_is_sorted_with_stability(client):
    rows = client.json("/api/period?period=2024&view=published")
    assert [r["au2"] for r in rows] == ["01101", "01102", "04101"]
    assert rows[0]["stability"]["robust"] is True


def test_detail_uses_precomputed_wording(client):
    d = client.json("/api/detail?period=2024&au2=01101&view=published")
    ids = [s["id"] for s in d["signals"]]
    assert ids[:2] == ["S1_allocation_spike", "S10a_plan_conflict"]
    s1 = d["signals"][0]
    assert s1["contributed"] and s1["sentence"].startswith("Жишээ") and s1["caveat"]
    assert s1["period"] == "2024-05" and s1["published_name"] == "Жишээ дохио"
    assert d["campaigns"] and d["campaigns"][0]["caveat"] == "Жишээ кампанит ажлын анхааруулга"
    assert d["explanation"]["headline"] and d["stability"]["top10_freq"] == 0.9
    lic = next(s for s in d["signals"] if s["id"] == "S11a_licence_protected")
    assert lic["licence_codes"] == ["MV-000123"]


def test_dashboard_input_validation(client):
    assert client.json("/api/detail?period=20x&au2=01101", 400)["error_key"] == "error.period"
    assert client.json("/api/detail?period=2024&au2=abc", 400)["error_key"] == "error.place"
    assert client.json("/api/flags?period=2024&au2=01101&offset=-1", 400)["error_key"] == "error.offset"
    assert client.json("/api/flags?period=2024&au2=01101&signal_id=DROP", 400)["error_key"] == "error.signal"
    assert client.json("/api/nope", 404)["error_key"] == "error.page"


def test_flags_paging_and_filters(client):
    page = client.json("/api/flags?period=2024&au2=01101")
    assert page["total"] == 6 and page["mapped"] == 5 and page["next"] is None
    assert all(f["geometry"]["type"] == "Polygon" for f in page["features"])
    only = client.json("/api/flags?period=2024-05&au2=01101&signal_id=S1_allocation_spike")
    assert only["total"] == 3 and {f["properties"]["parcel_id"] for f in only["features"]} == {"10001", "10002", "10003"}


def test_cell_layer_and_cell_flags(client):
    layer = client.json("/api/cells?period=2024")
    assert layer["available"] and len(layer["features"]) == 3 and layer["max_n6"] == 25
    cell = next(f["properties"]["cell_id"] for f in layer["features"] if f["properties"]["au2"] == "01101")
    page = client.json(f"/api/flags?period=2024-05&au2=01101&signal_id=S12_new_cluster&cell={cell}")
    assert [f["properties"]["parcel_id"] for f in page["features"]] == ["20001"]


def test_checks_order_and_sources(client):
    rows = client.json("/api/checks?period=2024&au2=01101")
    assert [r["mode"] for r in rows] == ["auto", "manual"] and rows[0]["sources"] == ["egazar"]


def test_alerts_graph_boundaries_use_etags(client):
    for route in ("alerts", "graph", "boundaries"):
        status, headers, body = client.get(f"/api/{route}")
        assert status == 200 and headers.get("ETag"), route
        assert client.get(f"/api/{route}", {"If-None-Match": headers["ETag"]})[0] == 304, route
    alerts = client.json("/api/alerts")
    assert len(alerts["rows"]) == 3 and alerts["live"]["as_of"].startswith("2026-01-10")
    assert alerts["rows"][0]["annual_stability"]["robust"] is True
    graph = client.json("/api/graph")
    assert {n["kind"] for n in graph["nodes"]} >= {"au2", "company", "signal"}


# ---------------------------------------------------------------------------------- /api/v1
def test_v1_index_meta_schema_docs(client):
    index = client.json("/api/v1")
    assert index["docs"] == "/api/v1/docs"
    assert client.json("/api/v1/meta")["backend_commit"] == "fixture"
    assert "signals" in client.json("/api/v1/datasets")["datasets"]
    status, headers, body = client.get("/api/v1/docs")
    assert status == 200 and b"top_districts" in body and b"flags" in body


def test_dataset_select_filter_order_limit(client):
    r = client.json("/api/v1/datasets/signals?select=au2,period,zscore&zscore=gte.3&order=-zscore,au2&limit=2")
    assert r["columns"] == ["au2", "period", "zscore"] and r["count"] == 2
    assert r["rows"][0]["zscore"] >= r["rows"][1]["zscore"] >= 3
    assert r["total"] > 2


def test_dataset_in_like_isnull_and_plain_equality(client):
    assert client.json("/api/v1/datasets/places?au2=in.01101,04101")["total"] == 2
    assert client.json("/api/v1/datasets/places?au2_name=like.*сум*")["total"] == 1
    assert client.json("/api/v1/datasets/flags?geometry=is.null&count=false&limit=50")["count"] == 3
    assert "total" not in client.json("/api/v1/datasets/places?count=false")
    assert client.json("/api/v1/datasets/places?au2=01102")["rows"][0]["au2_name"] == "Жишээ дүүрэг Б"


def test_dataset_rejects_unsafe_or_bad_input(client):
    for path in ("/api/v1/datasets/places?select=au2;DROP TABLE risk", "/api/v1/datasets/places?nope=eq.1",
                 "/api/v1/datasets/places?order=-nope", "/api/v1/datasets/places?limit=0",
                 "/api/v1/datasets/places?limit=99999", "/api/v1/datasets/signals?zscore=gte.abc",
                 "/api/v1/datasets/flags?geometry=is.maybe", "/api/v1/datasets/places?format=xml"):
        assert "error" in client.json(path, 400), path
    assert "error" in client.json("/api/v1/datasets/nope", 404)
    assert "error" in client.json("/api/v1/whatever", 404)


def test_dataset_csv(client):
    status, headers, body = client.get("/api/v1/datasets/places?select=au2,au2_name&format=csv")
    assert status == 200 and headers["Content-Type"].startswith("text/csv")
    assert body.decode().splitlines()[0] == "au2,au2_name" and len(body.decode().splitlines()) == 4


def test_every_query_file_runs(client):
    queries = client.json("/api/v1/queries")
    assert {q["name"] for q in queries} >= {"top_districts", "district_timeline", "flag_points"}
    for q in queries:
        required = {p: "01101" for p, meta in q["params"].items() if meta["default"] is None}
        query = "&".join(f"{k}={v}" for k, v in required.items())
        r = client.json(f"/api/v1/queries/{q['name']}" + (f"?{query}" if query else ""))
        assert "rows" in r, q["name"]
    top = client.json("/api/v1/queries/top_districts?period=2024&limit=2")
    assert [row["au2"] for row in top["rows"]] == ["01101", "01102"]


def test_query_parameter_validation(client):
    assert "error" in client.json("/api/v1/queries/top_districts?limit=ten", 400)
    assert "error" in client.json("/api/v1/queries/top_districts?drop=1", 400)
    assert "error" in client.json("/api/v1/queries/district_timeline", 400)          # au2 is required
    assert "error" in client.json("/api/v1/queries/..%2Fsecret", 404)


def test_files_endpoint(client):
    geo = client.json("/api/v1/files/boundaries.geojson")
    assert geo["type"] == "FeatureCollection" and len(geo["features"]) == 3
    assert "error" in client.json("/api/v1/files/manifest.json", 404)


def test_cors_only_for_local_origins(client):
    _, headers, _ = client.get("/api/v1/meta", {"Origin": "http://localhost:5173"})
    assert headers.get("Access-Control-Allow-Origin") == "http://localhost:5173"
    _, headers, _ = client.get("/api/v1/meta", {"Origin": "https://evil.example"})
    assert "Access-Control-Allow-Origin" not in headers


def test_missing_bundle_is_a_clear_503(monkeypatch, client):
    import pathlib

    from server import data as D
    monkeypatch.setattr(D, "DATA", pathlib.Path("/nonexistent/v1"))
    body = client.json("/api/v1/meta", 503)
    assert "make pull" in body["error"] and json.dumps(body)


def test_auctions_panel(client):
    data = client.json("/api/auctions?au2=04101")
    assert [y["year"] for y in data["years"]] == ["2026", "2025"]
    y = data["years"][0]
    assert y["with_participants"] == 4 and y["single_participant"] == 1 and y["cover_bidder"] == 3 and y["won"] == 4
    assert y["national"]["cover_share"] == 3 / 11 and y["national"]["single_share"] == 2 / 11
    assert data["flagged_total"] == 4 and data["flagged"][0]["cover_bidder"] and data["flagged"][0]["companion_entity"] == 501
    assert [(p["winner_entity"], p["companion_entity"]) for p in data["pairs"]] == [(500, 501)]
    other = client.json("/api/auctions?au2=01101")
    assert other["pairs"] == [] and other["flagged_total"] == 1
    assert client.json("/api/auctions?au2=99999")["years"] == []
    assert client.json("/api/auctions?au2=abc", 400)["error_key"] == "error.place"


def test_officers_panel_highlights_unusual_values(client):
    data = client.json("/api/officers?au2=01101")
    names = [o["officer"] for o in data["officers"]]
    assert names == ["Б.Жишээ", "Д.Туршилт"] and data["peer_officers"] == 12
    top = data["officers"][0]
    assert top["companies"][0]["register"] == "1234567" and top["licences"] == ["MV-000123"]
    assert top["percentile"]["max_parcels_day"] >= 0.9 and top["percentile"]["flagged_share"] >= 0.9
    low = data["officers"][1]["percentile"]
    assert low["in_licence_share"] == 0.0 and low["risky_company_parcels"] == 0.0     # zeros are never "high"
    assert client.json("/api/officers?au2=abc", 400)["error_key"] == "error.place"
    assert client.json("/api/officers?au2=04101")["officers"][0]["officer"].startswith("Х.Бусад")


def test_live_lookup_route(monkeypatch, client):
    from server import live as L
    assert client.json("/api/live?source=x&id=1", 400)["error_key"] == "error.live"
    assert client.json("/api/live?source=egazar&id=12a", 400)["error_key"] == "error.live"
    monkeypatch.setattr(L, "lookup", lambda s, i: {"source": s, "id": i, "found": True, "html": "<p>x</p>",
                                                   "source_url": "https://egazar.gov.mn/map?parcel_no=" + i,
                                                   "fetched_at": "2026-11-28T00:00:00+00:00"})
    status, headers, _ = client.get("/api/live?source=egazar&id=123")
    assert status == 200 and "s-maxage" in headers["Cache-Control"]

    def busy(s, i):
        raise L.Busy()
    monkeypatch.setattr(L, "lookup", busy)
    assert client.json("/api/live?source=mle&id=5", 429)["error_key"] == "error.busy"

    def down(s, i):
        raise L.Unavailable("refused")
    monkeypatch.setattr(L, "lookup", down)
    assert client.json("/api/live?source=mle&id=5", 503)["error_key"] == "error.source"


def test_live_host_paces_and_pauses():
    import time

    from server import live as L
    host, stamps = L.Host(), []

    def ok():
        stamps.append(time.monotonic())
        return 200, b"{}"
    host.call(ok)
    host.call(ok)
    assert stamps[1] - stamps[0] >= L.INTERVAL - 0.01
    try:
        host.call(lambda: (429, b"slow down"))
        raise AssertionError("429 must pause the host")
    except L.Unavailable:
        pass
    try:
        host.call(ok)
        raise AssertionError("a paused host must not be called")
    except L.Unavailable:
        assert len(stamps) == 2



def test_hf_browser_needs_server_config_and_team_key(monkeypatch, client):
    from server import hf as HF
    monkeypatch.delenv("HF_TOKEN", raising=False)
    monkeypatch.delenv("TEAM_KEY", raising=False)
    assert client.json("/api/hf/tree?path=", 503)["error_key"] == "hf.notConfigured"
    monkeypatch.setenv("HF_TOKEN", "x")
    monkeypatch.setenv("TEAM_KEY", "secret")
    assert client.json("/api/hf/tree?path=", 401)["error_key"] == "hf.forbidden"
    monkeypatch.setattr(HF, "tree", lambda path: {"repo": "r", "path": path, "items": []})
    status, headers, body = client.get("/api/hf/tree?path=raw_loose", {"X-Team-Key": "secret"})
    assert status == 200 and json.loads(body)["path"] == "raw_loose" and "no-store" in headers["Cache-Control"]
    assert client.get("/api/hf/tree?path=x", {"X-Team-Key": "wrong"})[0] == 401


def test_hf_file_pieces(monkeypatch, client):
    from server import hf as HF
    monkeypatch.setenv("HF_TOKEN", "x")
    monkeypatch.setenv("TEAM_KEY", "secret")
    blob = bytes(range(256)) * 40   # 10240-byte "file" in storage
    seen = []

    def fake_get(url, *, raw=False, limit=None, extra=None, meta=None):
        a, b = (int(x) for x in extra["Range"].removeprefix("bytes=").split("-"))
        seen.append((a, b))
        if a >= len(blob):
            raise HF.BadPath("offset is past the end of the file")
        part = blob[a:b + 1]
        meta.update(status=206, content_range=f"bytes {a}-{a + len(part) - 1}/{len(blob)}")
        return part, "application/octet-stream"

    monkeypatch.setattr(HF, "_get", fake_get)
    key = {"X-Team-Key": "secret"}
    status, headers, body = client.get("/api/hf/file?path=raw_loose/x.zip&offset=4096&length=4096", key)
    assert status == 206 and body == blob[4096:8192] and headers["Content-Range"] == "bytes 4096-8191/10240"
    status, headers, body = client.get("/api/hf/file?path=raw_loose/x.zip&offset=8192&length=4096", key)
    assert status == 206 and body == blob[8192:] and headers["Content-Range"] == "bytes 8192-10239/10240"
    assert client.get("/api/hf/file?path=raw_loose/x.zip&offset=99999&length=10", key)[0] == 400
    assert client.get(f"/api/hf/file?path=raw_loose/x.zip&offset=0&length={HF.MAX_FILE + 1}", key)[0] == 400
    assert client.get("/api/hf/file?path=raw_loose/x.zip&offset=-1&length=10", key)[0] == 400
    assert client.get("/api/hf/file?path=raw_loose/x.zip&offset=a", key)[0] == 400
    assert client.get("/api/hf/file?path=raw_loose/x.zip&offset=0&length=10")[0] == 401
    assert client.get("/api/hf/file?path=../etc&offset=0&length=10", key)[0] == 400


def test_hf_paths_are_cleaned():
    import pytest

    from server import hf as HF
    assert HF.clean("/raw_loose/20/") == "raw_loose/20"
    assert HF.clean("raw_loose/25/js/[id]-5f25a5d7739361c4.js") == "raw_loose/25/js/[id]-5f25a5d7739361c4.js"
    assert HF._quote("raw_loose/27/js/%5B%5B...slug%5D%5D-4063ae339f473727.js").startswith("raw_loose/27/js/%255B")
    for bad in ("../secret", "raw/../../etc", "a\x00b"):
        with pytest.raises(HF.BadPath):
            HF.clean(bad)


def test_hf_stats_on_bundle_dataset(monkeypatch, client):
    monkeypatch.setenv("HF_TOKEN", "x")
    monkeypatch.setenv("TEAM_KEY", "secret")
    key = {"X-Team-Key": "secret"}
    status, _, body = client.get("/api/hf/stats?path=bundle:risk&group=period&agg=count,avg:risk,max:risk&order=period", key)
    data = json.loads(body)
    assert status == 200 and data["columns"] == ["period", "count", "avg_risk", "max_risk"]
    assert [(r["period"], r["count"]) for r in data["rows"]] == [("2023", 3), ("2024", 3), ("2024-05", 3)]
    status, _, body = client.get("/api/hf/stats?path=bundle:risk&agg=count&au2=in.01101,01102&period=eq.2024", key)
    assert json.loads(body)["rows"] == [{"count": 2}]
    status, headers, body = client.get("/api/hf/stats?path=bundle:risk&group=au2&agg=sum:risk&format=csv", key)
    assert status == 200 and headers["Content-Type"].startswith("text/csv") and body.decode().startswith("au2,sum_risk")
    for bad in ("group=nope", "agg=sum:nope", "agg=drop:risk", "order=-nope", "risk=gte.abc"):
        assert client.get(f"/api/hf/stats?path=bundle:risk&{bad}", key)[0] == 400, bad
    assert client.get("/api/hf/stats?path=bundle:nope", key)[0] == 400
    assert client.get("/api/hf/stats?path=bundle:risk")[0] == 401


def test_kit_upload_route_guards(monkeypatch, client):
    import gzip
    import urllib.error
    import urllib.request

    from server import hf as HF
    monkeypatch.setenv("HF_TOKEN", "x")
    monkeypatch.setenv("TEAM_KEY", "secret")
    calls = []
    monkeypatch.setattr(HF, "upload", lambda dest, body: calls.append((dest, len(body))) or {"uploaded": dest})

    def post(dest, body, key="secret"):
        req = urllib.request.Request(client.base + "/api/hf/upload?dest=" + dest, data=body, method="POST",
                                     headers={"X-Team-Key": key, "Content-Type": "application/gzip"})
        try:
            with urllib.request.urlopen(req) as r:
                return r.status
        except urllib.error.HTTPError as e:
            return e.code
    body = gzip.compress(b'{"parcel_id": "1"}\n')
    assert post("incoming/parcel_detail_kit/mac1/responses-kit-mac1-00001.jsonl.gz", body) == 200 and len(calls) == 1
    assert post("incoming/parcel_detail_kit/mac1/x.jsonl.gz", body, key="wrong") == 401
    assert len(calls) == 1


def test_kit_upload_validation():
    import pytest

    from server import hf as HF
    for dest in ("raw_loose/20/x.jsonl.gz", "incoming/parcel_detail_kit/../x.jsonl.gz", "incoming/parcel_detail_kit/a/b.txt"):
        with pytest.raises(HF.BadPath):
            HF.upload(dest, b"\x1f\x8b")
    with pytest.raises(HF.BadPath):
        HF.upload("incoming/parcel_detail_kit/a/b.jsonl.gz", b"not gzip")


def test_hom_review_list_and_entry_rules(monkeypatch, client):
    import pytest

    from server import data as D
    from server import hom_review as HR
    with D.connect() as db:
        data = HR.review_list(db, ("01101", "04101"))
    assert data["officers"] and data["officers"][0]["officer"] == "Б.Жишээ"
    allowed = {(o["au2"], o["officer"]) for o in data["officers"]}
    ok = HR.clean_entry({"officer": "Б.Жишээ", "au2": "01101", "year": "2024", "same_person": "yes", "land_parcels": "3",
                         "notes": "2023 онд 2 газар нэмэгдсэн"}, allowed)
    assert ok["land_parcels"] == 3 and ok["year"] == 2024 and ok["hom_id"] is None
    for bad in ({"officer": "Х.Хэн нэгэн", "au2": "01101", "year": "2024", "same_person": "yes"},
                {"officer": "Б.Жишээ", "au2": "01101", "same_person": "yes"},
                {"officer": "Б.Жишээ", "au2": "01101", "year": "2024", "same_person": "yes", "notes": "эхнэр Д.Сарантуяа"},
                {"officer": "Б.Жишээ", "au2": "01101", "year": "2024", "same_person": "yes", "notes": "регистр УБ12345678"},
                {"officer": "Б.Жишээ", "au2": "01101", "year": "2024", "same_person": "maybe"},
                {"officer": "Б.Жишээ", "au2": "01101", "year": "2024", "same_person": "yes", "vehicles": "-1"}):
        with pytest.raises(HR.BadEntry):
            HR.clean_entry(bad, allowed)
    monkeypatch.delenv("TEAM_KEY", raising=False)
    assert client.get("/api/hf/hom/list")[0] == 503


def test_tool_network_overview_search_and_node(monkeypatch, client):
    from server import tool_network as TN
    monkeypatch.setattr(TN, "PILOT", ("01101", "04101"))
    monkeypatch.setattr(TN, "PLACE", {"01101": "Жишээ дүүрэг А", "04101": "Жишээ сум"})
    TN._build.cache_clear()
    data = client.json("/api/tool/network")
    assert data["found"] and data["mode"] == "overview" and data["counts"]["place"] == 2
    assert all(e["basis"] in ("key", "name", "spatial") for e in data["edges"])
    bidders = [n for n in data["nodes"] if n["kind"] == "bidder"]
    assert bidders and all(n["label"].startswith("№") for n in bidders)
    hit = client.json("/api/tool/network?q=500")
    assert hit["found"] and "bidder:500" in hit["hits"]
    node = client.json("/api/tool/network?node=bidder:500")
    assert node["mode"] == "node" and any(e["kind"] == "companion" for e in node["edges"])
    assert client.json("/api/tool/network?node=nope:1")["found"] is False
    assert client.json("/api/tool/network?au2=99999", 400)["error_key"] == "error.place"
    TN._build.cache_clear()


def test_declarations_endpoint_without_dataset(client):
    data = client.json("/api/tool/declarations?officer=Б.Жишээ")
    assert data["available"] is False and data["years"] == []
    assert client.json("/api/tool/declarations?officer=<x>", 400)


def test_linked_tables_endpoints(monkeypatch, client):
    from server import tool_network as TN
    monkeypatch.setattr(TN, "PILOT", ("01101", "04101"))
    monkeypatch.setattr(TN, "PLACE", {"01101": "Жишээ дүүрэг А", "04101": "Жишээ сум"})
    TN._build.cache_clear()
    start = client.json("/api/tool/entities")
    assert start["schema"]["nodes"]["place"] == 2 and all({"a", "b", "kind", "count"} <= set(l) for l in start["schema"]["links"])
    assert start["start"]["bidder"]
    bidder = client.json("/api/tool/entity?id=bidder:500")
    assert bidder["found"] and "auction" in bidder["groups"] and "bidder" in bidder["groups"]
    assert client.json("/api/tool/entities?q=500")["rows"]
    assert client.json("/api/tool/entity?id=nope:1")["found"] is False
    assert client.json("/api/tool/entity?id=", 400)
    TN._build.cache_clear()


def test_findings_endpoint(client):
    f = client.json("/api/tool/findings")
    assert f["year"] and f["top_risk"] and "ub" in f and "auction_signals" in f and "officers" in f
