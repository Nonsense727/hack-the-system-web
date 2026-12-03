"""Land tool: pages, /api/tool/* on the synthetic bundle, and the pure helpers (server/tool.py, server/egazar_fields.py).

The fixture has no pilot areas and no cadastre_parcels/officer_hom datasets, so the API runs in its fallback mode
(flag counts, no history); PILOT is pointed at fixture areas where a test needs it.
"""
from __future__ import annotations

import json

import pytest

from server import egazar_fields as EF
from server import tool as T


@pytest.fixture()
def pilot(monkeypatch):
    monkeypatch.setattr(T, "PILOT", ("01101", "04101"))


def test_tool_is_home_and_dashboard_moves(client):
    status, headers, body = client.get("/")
    text = body.decode()
    assert status == 200 and '<script id="mn-messages"' in text and "{{" not in text and "/tool.js" in text
    status, _, body = client.get("/dashboard")
    assert status == 200 and "/app.js" in body.decode()
    for path in ("/tool.js", "/tool.css", "/tool-graph.js"):
        assert client.get(path)[0] == 200, path
    assert client.get("/tool.html")[0] == 404          # the template is only served rendered


def test_tool_input_validation(client, pilot):
    assert client.json("/api/tool/parcel?id=12ab", 400)["error_key"] == "error.parcel"
    assert client.json("/api/tool/index?au2=01102", 400)["error_key"] == "error.place"      # not a pilot area
    assert client.json("/api/tool/index?au2=01101&since=1850", 400)["error_key"] == "error.since"
    assert client.json("/api/tool/unit?au2=01101&cell=1;2", 400)["error_key"] == "error.cell"
    assert client.json("/api/tool/officer?au2=01101&name=%3Cb%3E", 400)["error_key"] == "error.officer"
    assert client.json("/api/tool/nothing?au2=01101", 404)["error_key"] == "error.page"


def test_areas_lists_pilot_areas(client, pilot):
    data = client.json("/api/tool/areas")
    assert [a["au2"] for a in data["areas"]] == ["01101", "04101"]
    assert data["datasets"] == {"cadastre": False, "hom": False, "geom": False}
    assert all(a["current_parcels"] is None for a in data["areas"])     # no cadastre in this bundle
    assert [e["date"] for e in data["elections"]] == sorted(e["date"] for e in data["elections"])


def test_parcel_from_flags_and_not_found(client):
    p = client.json("/api/tool/parcel?id=10001")
    assert p["found"] and p["cadastre"] is None and p["detail"] is None and p["signals"]
    assert {e["kind"] for e in p["events"]} == {"signal"}
    text = json.dumps(p, ensure_ascii=False)
    assert "owner_name" not in text and "owner_register" not in text
    assert client.json("/api/tool/parcel?id=99999999") == {"found": False, "parcel_id": "99999999",
                                                          "datasets": {"cadastre": False, "hom": False, "geom": False}}


def test_index_unit_graph_in_counts_mode(client, pilot):
    index = client.json("/api/tool/index?au2=01101&since=2020")
    assert index["mode"] == "counts" and index["cells"]
    top = index["cells"][0]
    assert top["rank"] == 1 and set(top["pct"]) == set(T.COMPONENTS) and len(top["bounds"]) == 4
    unit = client.json(f"/api/tool/unit?au2=01101&cell={top['id']}&since=2020")
    assert unit["found"] and unit["parcels_total"] == top["n"]
    graph = client.json(f"/api/tool/graph?au2=01101&cell={top['id']}&since=2020")
    kinds = {n["kind"] for n in graph["nodes"]}
    assert {"cell", "parcel"} <= kinds
    ids = {n["id"] for n in graph["nodes"]}
    assert all(e["source"] in ids and e["target"] in ids and e["basis"] in ("key", "name") for e in graph["edges"])
    assert client.json("/api/tool/unit?au2=01101&cell=1_1&since=2020")["found"] is False


def test_officer_profile(client, pilot):
    o = client.json("/api/tool/officer?au2=01101&name=" + "Б.Жишээ")
    assert o["found"] and o["profile"]["parcels"] == 40 and o["hom"] == {"available": False, "close": [], "others": 0}
    assert client.json("/api/tool/officer?au2=01101&name=" + "Х.Байхгүй")["found"] is False


def test_status_classes_follow_egazar_wording():
    assert T.status_class("Гэрээ байгуулж гэрчилгээ олгох / Өмчлөлийн бүртгэл") == "granted"
    assert T.status_class("Захирамж/Тушаалын хариу мэдэгдэх / Шийдвэрлэх боломжгүй") == "refused"
    assert T.status_class("Улсын Бүртгэл татгалзсан") == "refused"
    assert T.status_class("Захирамж/Тушаалын төсөлд явуулах") == "progress"
    assert T.status_class(None) == "unknown"


def test_election_window_is_six_months_before():
    assert T.election_before("2024-06-28") == {"date": "2024-06-28", "type": "УИХ"}
    assert T.election_before("2023-12-29")["date"] == "2024-06-28"
    assert T.election_before("2023-12-28") is None          # exactly six months before is outside
    assert T.election_before("2024-06-29")["type"] == "ИТХ"  # inside the local election's window (2024-10-11)
    assert T.election_before("2024-10-12") is None
    assert T.election_before(None) is None


def test_percentiles_share_ties_and_zero_scores_zero():
    assert T._percentiles([1, 2, 3]) == [0.0, 50.0, 100.0]
    assert T._percentiles([5, 5, 9]) == [25.0, 25.0, 100.0]
    assert T._percentiles([7]) == [50.0]


def test_cells_and_company_names():
    cell = T.cell_of(48.645, 106.762)
    s, w, n, e = T.cell_bounds(cell)
    assert s <= 48.645 < n and w <= 106.762 < e
    assert T.company_name("С.") is None and T.company_name("А.Б.") is None and T.company_name("") is None
    assert T.company_name(" Таун констракшн ") == "Таун констракшн"


def test_egazar_fields_never_return_owner_names():
    html = ('<div class="block_title">ГАЗАР ӨМЧЛӨГЧ, ЭЗЭМШИГЧ, АШИГЛАГЧИЙН МЭДЭЭЛЭЛ</div><table>'
            '<tr><td>Иргэн/Хуулийн этгээд:</td><td>Б.Бат</td></tr><tr><td>Регистрийн дугаар:</td><td>УБ12****34</td></tr>'
            '<tr><td>Хуулийн этгээдийн төрөл:</td><td>1: Иргэн</td></tr></table>'
            '<div class="block_content"></div><div class="block_title">Өргөдлийн мэдээлэл</div><table>'
            '<tr><td>Эрхийн төрөл:</td><td>эзэмших</td></tr><tr><td>Өргөдлийн дугаар:</td><td>04322-1-0001-26</td></tr>'
            '<tr><td>Өргөдлийн явц:</td><td>12: Захирамж/Тушаалын төсөлд явуулах</td></tr>'
            '<tr><td>Шийдвэрийн огноо:</td><td>2026-03-01 00:00:00</td></tr>'
            '<tr><td>Хариуцсан мэргэжилтэн:</td><td>А.Уранзаяа</td></tr></table>')
    fields = EF.parse(html)
    assert fields["owner_is_entity"] is False and fields["owner_count"] == 1
    assert fields["app_no"] == "04322-1-0001-26" and fields["app_status"] == "Захирамж/Тушаалын төсөлд явуулах"
    assert fields["decision_date"] == "2026-03-01" and fields["officer"] == "А.Уранзаяа"
    text = json.dumps(fields, ensure_ascii=False)
    assert "Б.Бат" not in text and "УБ12" not in text
    assert EF.parse(None) == {} and EF.parse("") == {}


def test_polygon_contains_handles_holes_and_multipolygons():
    square = {"type": "Polygon", "coordinates": [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]],
                                                 [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]]]}
    assert T.polygon_contains(square, 1, 1) and not T.polygon_contains(square, 5, 5) and not T.polygon_contains(square, 11, 5)
    multi = {"type": "MultiPolygon", "coordinates": [[[[0, 0], [1, 0], [1, 1], [0, 0]]], [[[5, 5], [7, 5], [7, 7], [5, 7], [5, 5]]]]}
    assert T.polygon_contains(multi, 6, 6) and not T.polygon_contains(multi, 3, 3)


def test_point_lookup_validates_and_answers_without_polygons(client):
    assert client.json("/api/tool/point?lat=10&lon=106.9", 400)["error_key"] == "error.point"
    assert client.json("/api/tool/point?lat=abc&lon=106.9", 400)["error_key"] == "error.point"
    p = client.json("/api/tool/point?lat=47.9176&lon=106.9822")
    assert p["inside"] == [] and p["near"] == [] and p["snapshot"] == {} and p["datasets"]["geom"] is False


def _post(client, path, body):
    import urllib.request
    request = urllib.request.Request(client.base + path, data=json.dumps(body).encode(), method="POST",
                                     headers={"Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(request) as response:
            return response.status, json.loads(response.read())
    except urllib.error.HTTPError as error:
        return error.code, json.loads(error.read())


def test_saved_points_with_phone_and_pin(client, tmp_path, monkeypatch):
    import urllib.error  # noqa: F401 — used by _post
    monkeypatch.setenv("EW_STATE_DIR", str(tmp_path))
    status, data = _post(client, "/api/tool/watch/list", {"phone": "99112233", "pin": "1234"})
    assert status == 200 and data == {"known": False, "points": [], "storage": "local"}
    status, data = _post(client, "/api/tool/watch/save", {"phone": "9911 2233", "pin": "1234", "lat": 47.9176,
                                                          "lon": 106.9822, "label": "Миний газар", "applied_on": "2026-03-02"})
    assert status == 200 and data["created"] and data["points"][0]["label"] == "Миний газар"
    assert "99112233" not in (tmp_path / "watch.sqlite").read_bytes().decode("latin-1")    # phone never stored
    assert _post(client, "/api/tool/watch/save", {"phone": "123", "pin": "1234", "lat": 47.9, "lon": 106.9})[0] == 400
    assert _post(client, "/api/tool/watch/save", {"phone": "88001133", "lat": 47.9, "lon": 106.9})[0] == 400   # date required
    status, data2 = _post(client, "/api/tool/watch/save", {"phone": "88001122", "lat": 47.9, "lon": 106.9,
                                                           "applied_on": "2026-01-05"})   # no PIN -> 0000
    assert status == 200 and _post(client, "/api/tool/watch/list", {"phone": "88001122", "pin": "0000"})[1]["known"]
    for _ in range(5):
        assert _post(client, "/api/tool/watch/list", {"phone": "99112233", "pin": "0000"})[0] == 401
    assert _post(client, "/api/tool/watch/list", {"phone": "99112233", "pin": "1234"})[0] == 429      # locked
    from server import watch as W
    with W._connect() as db:
        db.execute("UPDATE users SET locked_until = 0")
    status, data = _post(client, "/api/tool/watch/delete", {"phone": "99112233", "pin": "1234", "id": data["points"][0]["id"]})
    assert status == 200 and data["points"] == []


def test_snapshot_changes():
    from server import watch as W
    before = {"1": {"is_current": True, "app_status": "Өргөдөл хүлээн авч бүртгэсэн"}, "2": {"is_current": True}}
    after = {"1": {"is_current": True, "app_status": "Захирамж/Тушаалын төсөлд явуулах"}, "3": {"is_current": True}}
    kinds = {c["parcel_id"]: c["kind"] for c in W.changes(before, after)}
    assert kinds == {"1": "status", "3": "new", "2": "gone"}
    assert W.changes(after, after) == []


def test_cases_endpoint(client, pilot):
    data = client.json("/api/tool/cases?au2=01101")
    assert set(data) >= {"reallocations", "refusals", "officers", "criteria"}
    assert data["criteria"]["same_place_m"] == 10 and data["criteria"]["gap_days"] == [-30, 730]
    assert client.json("/api/tool/cases?au2=01102", 400)["error_key"] == "error.place"


def test_violations_numbered_one_to_twelve(client, pilot):
    data = client.json("/api/tool/cases?au2=01101")
    assert [v["n"] for v in data["violations"]] == list(range(1, 13))
    assert all({"key", "count", "officers", "rows"} <= set(v) for v in data["violations"])


def test_citizen_check_covers_every_ulaanbaatar_district(client):
    data = client.json("/api/tool/citizen")
    assert [a["au2"] for a in data["areas"]] == ["01101", "01102"]          # au1 011 only, not the aimag soum
    assert [t["n"] for t in data["types"]] == list(range(1, len(T.CITIZEN_TYPES) + 1))
    assert {t["group"] for t in data["types"]} == {"law", "procedure", "rights"}
    assert all(set(t["by_area"]) == {"01101", "01102"} for t in data["types"])
    assert "_rows" not in data and "_by_parcel" not in data
    rows = client.json("/api/tool/citizen?key=oversize&au2=01101")
    assert rows["key"] == "oversize" and rows["n"] == 1 and rows["rows"] == []
    assert client.json("/api/tool/citizen?key=nope", 400)["error_key"] == "error.page"
    assert client.json("/api/tool/citizen?au2=04101", 400)["error_key"] == "error.place"
    assert [a["au2"] for a in client.json("/api/tool/areas")["citizen_areas"]] == ["01101", "01102"]


def test_citizen_rows_find_oversize_flip_zone_and_unregistered():
    import duckdb
    db = duckdb.connect()
    db.execute("""CREATE TABLE places AS SELECT * FROM (VALUES ('01101', '011', 'Улаанбаатар', 'А'),
                  ('04101', '041', 'Аймаг', 'Б')) t(au2, au1, au1_name, au2_name)""")
    db.execute("""CREATE TABLE cadastre_parcels (parcel_id VARCHAR, old_parcel_id VARCHAR, au2 VARCHAR, valid_from VARCHAR,
                  valid_till VARCHAR, is_current BOOLEAN, landuse VARCHAR, landuse_desc VARCHAR, area_m2 DOUBLE, lon DOUBLE,
                  lat DOUBLE, bulk_day BOOLEAN)""")
    family = "Гэр, орон сууцны хашааны газар"
    db.executemany("INSERT INTO cadastre_parcels VALUES (?, NULL, ?, ?, NULL, true, '2205', ?, ?, 106.9, ?, false)", [
        ("1000000001", "01101", "2015-05-01", family, 900.0, 47.91),      # oversize, not crawled
        ("1000000002", "01101", "2010-05-01", family, 700.0, 47.92),      # within the limit; sold after 31 days
        ("1000000003", "01101", "2020-05-01", family, 600.0, 47.93),      # owned by a legal entity: left out
        ("1000000004", "04101", "2015-05-01", family, 5000.0, 46.00),     # not Ulaanbaatar
        ("1000000006", "01101", "2001-05-01", family, 1500.0, 47.94)])    # before the law
    db.execute("""CREATE TABLE parcel_details (parcel_id VARCHAR, au2 VARCHAR, app_type VARCHAR, app_status VARCHAR,
                  app_registered VARCHAR, app_status_date VARCHAR, decision_date VARCHAR, decision_no VARCHAR, officer VARCHAR,
                  days_decision_after_app BIGINT, grant_app BOOLEAN, decided_before_app BOOLEAN, right_type VARCHAR,
                  landuse_desc VARCHAR, area_m2 DOUBLE, repeat_free BOOLEAN, owner_is_entity BOOLEAN)""")
    db.executemany("INSERT INTO parcel_details VALUES (?, '01101', ?, NULL, ?, NULL, ?, 'D1', ?, NULL, false, false, "
                   "'эзэмших', ?, ?, false, ?)", [
        ("1000000002", "Газар эзэмших эрхийг бусдад шилжүүлэх", "2010-06-01", "2010-06-10", "Б.Жишээ", family, 700.0, False),
        ("1000000003", "Шинээр газар эзэмших", "2020-04-01", "2020-04-20", "Б.Жишээ", family, 600.0, True),
        ("1000000005", "Шинээр газар эзэмших", "2021-04-01", "2021-04-20", "Д.Туршилт", family, 1000.0, False)])
    db.execute("""CREATE TABLE flags AS SELECT * FROM (VALUES
        ('1000000002', '01101', 'S3_protected_zone', 'S3 хамгаалалтын/онцгой бүс: protect — Цэвэр усны шугамын хамгаалалтын бүс', 47.92, 106.9),
        ('1000000003', '01101', 'S3_protected_zone', 'S3 хамгаалалтын/онцгой бүс: spa — Хөшигийн хөндийн хурдны зам', 47.93, 106.9),
        ('777', '01101', 'S6_unregistered_dispute', 'S6 анхааруулгатай талбай: Мэдээллийн санд бүртгэгдээгүй', 47.95, 106.9),
        ('778', '01101', 'S6_unregistered_dispute', 'S6 анхааруулгатай талбай: Мэдээллийн санд бүртгэгдсэн', 47.96, 106.9))
        t(parcel_id, au2, signal_id, reason, lat, lon)""")
    rows = T._citizen_rows(db, {"cadastre": True, "hom": False, "geom": False})
    ids = {key: sorted(r["parcel_id"] for r in items) for key, items in rows.items()}
    assert ids["oversize"] == ["1000000001", "1000000005"]
    assert ids["flip"] == ["1000000002"] and rows["flip"][0]["transfer_days"] == 31 and rows["flip"][0]["officer"] == "Б.Жишээ"
    assert ids["protection_zone"] == ["1000000002"] and rows["protection_zone"][0]["zone"] == "Цэвэр усны шугамын хамгаалалтын бүс"
    assert ids["protected_area"] == []                                      # the only one belongs to a legal entity
    assert ids["unregistered"] == ["777"]
