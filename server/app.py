"""Local HTTP server: the dashboard (web/), its endpoints (/api/<route>) and the flexible API (/api/v1/...).

Run: python -m server [--port 8765]   then open http://127.0.0.1:8765/ and http://127.0.0.1:8765/api/v1/docs
Binds to 127.0.0.1 only. CORS is allowed for localhost origins, so a separate dev server
(Vite, Next, ...) on another port can call this API.
"""
from __future__ import annotations

import argparse
import gzip
import json
import mimetypes
import re
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, quote, unquote, urlsplit

from server import dashboard as B
from server import data as D
from server import docs
from server import hf as HF
from server import hom_review as HR
from server import live as L
from server import query as Q
from server import tool as T
from server import tool_network as TN
from server import findings as FD
from server import watch as W
from server.i18n import WEB, index_page, messages, registry_page, tool_page, ui

# Root URLs used by web/index.html for vendored libraries.
ALIASES = {"/cosmos-3.6.1.min.js": "vendor/cosmos-3.6.1/cosmos.min.js", "/leaflet.js": "vendor/leaflet/leaflet.js",
           "/leaflet.css": "vendor/leaflet/leaflet.css"}
LOCAL_ORIGIN = re.compile(r"https?://(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?\Z")
DASHBOARD = {"catalog", "period", "detail", "flags", "cells", "checks"}


class Handler(BaseHTTPRequestHandler):
    server_version = "ew-web/1"

    # ------------------------------------------------------------------ replies
    def reply(self, status, body, mime="application/json", cache="no-store", etag=None):
        if mime == "application/json" and not isinstance(body, bytes):
            body = json.dumps(body, ensure_ascii=False, allow_nan=False, separators=(",", ":"), default=str).encode()
        zipped = len(body) > 8192 and "gzip" in self.headers.get("Accept-Encoding", "")
        if zipped:
            body = gzip.compress(body, compresslevel=3)
        self.send_response(status)
        self.send_header("Content-Type", mime + ("; charset=utf-8" if mime == "application/json" else ""))
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Vary", "Accept-Encoding, Origin")
        origin = self.headers.get("Origin", "")
        if LOCAL_ORIGIN.fullmatch(origin):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Access-Control-Expose-Headers", "ETag")
        if etag:
            self.send_header("ETag", etag)
        if zipped:
            self.send_header("Content-Encoding", "gzip")
        self.end_headers()
        self.wfile.write(body)

    def snapshot(self, scope, load, mime="application/json"):
        etag = D.etag(scope)
        if self.headers.get("If-None-Match") == etag:
            self.send_response(304)
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", "private, no-cache")
            self.end_headers()
            return None
        return self.reply(200, load(), mime, cache="private, no-cache", etag=etag)

    def dashboard_error(self, status, key):
        return self.reply(status, {"error": ui(key), "error_key": key})

    def do_POST(self):
        """Write routes: saved points of the land tool (server/watch.py) and a crawl kit's result shard (server/hf.py)."""
        url = urlsplit(self.path)
        if url.path == "/api/hf/hom/entry":
            return self.hom_entry()
        if url.path.startswith("/api/tool/watch/"):
            return self.tool_watch(url.path.removeprefix("/api/tool/watch/"))
        if url.path != "/api/hf/upload":
            return self.reply(404, {"error": "not found"})
        private = "no-store, private"
        try:
            HF.authorize(self.headers.get("X-Team-Key"))
            length = int(self.headers.get("Content-Length") or 0)
            if length > HF.MAX_UPLOAD:
                return self.reply(413, {"error": "shard too large"}, cache=private)
            body = self.rfile.read(length)
            dest = parse_qs(url.query).get("dest", [""])[-1]
            return self.reply(200, HF.upload(dest, body), cache=private)
        except HF.NotConfigured:
            return self.reply(503, {"error": ui("hf.notConfigured"), "error_key": "hf.notConfigured"}, cache=private)
        except HF.Forbidden:
            return self.reply(401, {"error": ui("hf.forbidden"), "error_key": "hf.forbidden"}, cache=private)
        except HF.BadPath as error:
            return self.reply(400, {"error": str(error)}, cache=private)
        except HF.TooLarge:
            return self.reply(413, {"error": "shard too large"}, cache=private)
        except HF.ReadOnly as error:
            return self.reply(503, {"error": str(error), "error_key": "hf.readOnly"}, cache=private)
        except Exception as error:  # noqa: BLE001
            print(f"upload error: {type(error).__name__}: {error}", file=sys.stderr, flush=True)
            return self.reply(502, {"error": "upload to Hugging Face failed; the kit keeps the file and retries"}, cache=private)

    def hom_entry(self):
        """Save one hand-recorded asset-declaration entry (server/hom_review.py)."""
        private = "no-store, private"
        try:
            HF.authorize(self.headers.get("X-Team-Key"))
            length = int(self.headers.get("Content-Length") or 0)
            if length > 20_000:
                return self.reply(413, {"error": "entry too large"}, cache=private)
            raw = json.loads(self.rfile.read(length) or b"{}")
            allowed = {(o["au2"], o["officer"]) for o in _with(HR.review_list, HR.PILOT, 10_000)["officers"]}
            return self.reply(200, HR.save(HR.clean_entry(raw, allowed), HF.REPO), cache=private)
        except HF.NotConfigured:
            return self.reply(503, {"error": ui("hf.notConfigured"), "error_key": "hf.notConfigured"}, cache=private)
        except HF.Forbidden:
            return self.reply(401, {"error": ui("hf.forbidden"), "error_key": "hf.forbidden"}, cache=private)
        except (HR.BadEntry, ValueError) as error:
            return self.reply(400, {"error": str(error)}, cache=private)
        except Exception as error:  # noqa: BLE001
            print(f"hom entry error: {type(error).__name__}: {error}", file=sys.stderr, flush=True)
            return self.reply(502, {"error": "saving to Hugging Face failed; try again"}, cache=private)

    def tool_watch(self, action):
        """Saved points: list | save | seen | delete. JSON body {phone, pin, ...}; answers never echo the phone."""
        private = "no-store, private"
        try:
            length = int(self.headers.get("Content-Length") or 0)
            if length > 4096:
                return self.reply(413, {"error": "too large"}, cache=private)
            body = json.loads(self.rfile.read(length) or b"{}")
            if not isinstance(body, dict):
                raise W.BadInput("body")
            if action not in ("list", "save", "seen", "delete"):
                return self.reply(404, {"error": "not found"}, cache=private)
            if action == "list" and W.clean_phone(body.get("phone")) == W.DEMO_PHONE:
                demo_key, _ = W.open_account(W.DEMO_PHONE, None, create=True)
                if not W.points(demo_key):
                    with D.connect() as db:
                        for lat, lon, label, applied, status, status_date in W.DEMO_POINTS:
                            W.save_point(demo_key, lat, lon, label, applied, T.point(db, lat, lon)["snapshot"],
                                         status, status_date, demo=True)
            key, created = W.open_account(body.get("phone"), body.get("pin"), create=action == "save")
            if action == "save":
                lat, lon = _coordinate(body.get("lat"), body.get("lon"))
                with D.connect() as db:
                    snap = T.point(db, lat, lon)["snapshot"]
                if not body.get("applied_on"):
                    raise W.BadInput("date")
                W.save_point(key, lat, lon, body.get("label"), body.get("applied_on"), snap)
            elif not W.known(key):
                return self.reply(200, {"known": False, "points": [], "storage": W.storage()}, cache=private)
            elif action in ("seen", "delete"):
                point_id = int(body.get("id") or 0)
                if action == "delete":
                    W.delete_point(key, point_id)
                else:
                    match = next((p for p in W.points(key) if p["id"] == point_id), None)
                    if match:
                        with D.connect() as db:
                            W.mark_seen(key, point_id, T.point(db, match["lat"], match["lon"])["snapshot"])
            listed = []
            with D.connect() as db:
                for saved in W.points(key):
                    now = T.point(db, saved["lat"], saved["lon"])
                    listed.append({k: saved[k] for k in ("id", "lat", "lon", "label", "applied_on", "created_at", "seen_at",
                                                          "my_status", "my_status_date", "demo")}
                                  | {"place": now["place"], "parcels": len(now["inside"]),
                                     "changes": W.changes(saved["snapshot"], now["snapshot"]),
                                     "after": T.events_after(now, saved.get("applied_on"))})
            return self.reply(200, {"known": True, "created": created, "points": listed, "storage": W.storage()},
                              cache=private)
        except (W.BadInput, ValueError, TypeError) as error:
            return self.reply(400, {"error": ui("error.watch"), "error_key": "error.watch", "field": str(error)}, cache=private)
        except W.WrongPin:
            return self.reply(401, {"error": ui("error.pin"), "error_key": "error.pin"}, cache=private)
        except W.Locked:
            return self.reply(429, {"error": ui("error.locked"), "error_key": "error.locked"}, cache=private)

    def do_OPTIONS(self):  # CORS preflight from a local dev server
        self.send_response(204)
        origin = self.headers.get("Origin", "")
        if LOCAL_ORIGIN.fullmatch(origin):
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Access-Control-Allow-Methods", "GET, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "If-None-Match, Content-Type")
        self.end_headers()

    # ------------------------------------------------------------------ routing
    def do_GET(self):
        url = urlsplit(self.path)
        path, params = url.path, parse_qs(url.query, keep_blank_values=True)
        try:
            if path == "/api/v1" or path.startswith("/api/v1/"):
                return self.api_v1(path.rstrip("/"), params)
            if path.startswith("/api/"):
                return self.api_dashboard(path.removeprefix("/api/"), params)
            return self.static(path)
        except (BrokenPipeError, ConnectionResetError):
            return None
        except D.MissingData as error:
            return self.reply(503, {"error": str(error), "error_key": "error.read"})
        except Q.BadRequest as error:
            return self.reply(400, {"error": str(error)})
        except (Q.NotFound, KeyError) as error:
            return self.reply(404, {"error": str(error).strip("'")})
        except Exception as error:  # noqa: BLE001
            print(f"error {path}: {type(error).__name__}: {error}", file=sys.stderr, flush=True)
            return self.reply(503, {"error": "read error", "error_key": "error.read"})

    def static(self, path):
        if path == "/":
            return self.reply(200, tool_page(), "text/html; charset=utf-8")
        if path in ("/registry", "/registry/", "/registry.html"):
            return self.reply(200, registry_page(), "text/html; charset=utf-8")
        if path in ("/dashboard", "/dashboard/"):
            return self.reply(200, index_page(), "text/html; charset=utf-8")
        if path == "/i18n/mn.json":
            return self.reply(200, messages())
        rel = ALIASES.get(path, unquote(path).lstrip("/"))
        target = (WEB / rel).resolve()
        if WEB.resolve() not in target.parents or not target.is_file() or target.name in ("index.html", "tool.html"):
            return self.reply(404, {"error": "not found"})
        mime = "text/javascript" if target.suffix == ".js" else (mimetypes.guess_type(target.name)[0]
                                                                  or "application/octet-stream")
        return self.reply(200, target.read_bytes(), mime, cache="no-cache")

    def api_hf(self, action, path, params=None):
        """Team-only browser for the private HF dataset (server/hf.py); never cached."""
        private = "no-store, private"
        try:
            HF.authorize(self.headers.get("X-Team-Key"))
            if action == "tree":
                return self.reply(200, HF.tree(path), cache=private)
            if action == "preview":
                return self.reply(200, HF.preview(path), cache=private)
            if action == "hom/list":
                return self.reply(200, _with(HR.review_list), cache=private)
            if action == "hom/entries":
                return self.reply(200, {"entries": HR.entries(HF.REPO)}, cache=private)
            if action == "stats":
                payload = HF.stats(path, params or {})
                if (params or {}).get("format", [""])[-1] == "csv":
                    return self.reply(200, Q.to_csv(payload), "text/csv; charset=utf-8", cache=private)
                return self.reply(200, payload, cache=private)
            if action == "file" and (params or {}).get("offset"):
                one = lambda k: (params.get(k) or [""])[-1]  # noqa: E731
                try:
                    offset, length = int(one("offset")), int(one("length") or HF.MAX_FILE)
                except ValueError:
                    raise HF.BadPath("offset and length must be whole numbers") from None
                data, name, first, total = HF.piece(path, offset, length)
                self.send_response(206)
                self.send_header("Content-Type", "application/octet-stream")
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Content-Range", f"bytes {first}-{first + len(data) - 1}/{total}")
                self.send_header("Cache-Control", private)
                self.send_header("X-Content-Type-Options", "nosniff")
                self.send_header("Content-Disposition", "attachment; filename*=UTF-8''" + quote(name))
                self.end_headers()
                self.wfile.write(data)
                return None
            if action == "file":
                data, mime, name = HF.file(path)
                self.send_response(200)
                self.send_header("Content-Type", mime)
                self.send_header("Content-Length", str(len(data)))
                self.send_header("Cache-Control", private)
                self.send_header("X-Content-Type-Options", "nosniff")
                self.send_header("Content-Disposition", "attachment; filename*=UTF-8''" + quote(name))
                self.end_headers()
                self.wfile.write(data)
                return None
            return self.reply(404, {"error": "unknown hf action"}, cache=private)
        except HF.NotConfigured:
            return self.reply(503, {"error": ui("hf.notConfigured"), "error_key": "hf.notConfigured"}, cache=private)
        except HF.Forbidden:
            return self.reply(401, {"error": ui("hf.forbidden"), "error_key": "hf.forbidden"}, cache=private)
        except HF.BadPath as error:
            return self.reply(400, {"error": ui("hf.badPath"), "detail": str(error)}, cache=private)
        except HF.TooLarge:
            return self.reply(413, {"error": ui("hf.tooLarge")}, cache=private)
        except Q.BadRequest as error:
            return self.reply(400, {"error": str(error)}, cache=private)

    def api_dashboard(self, route, params):
        one = lambda key, default="": params.get(key, [default])[-1]  # noqa: E731
        if route == "boundaries":
            return self.snapshot("boundaries", lambda: D.raw("boundaries.geojson"))
        if route == "graph":
            return self.snapshot("graph", lambda: D.raw("graph.json"))
        if route == "alerts":
            return self.snapshot("alerts", lambda: _with(B.alerts))
        if route == "officers":
            code = one("au2")
            if not B.AU2.fullmatch(code):
                return self.dashboard_error(400, "error.place")
            return self.snapshot(f"officers-{code}", lambda: _with(B.officers, code))
        if route == "auctions":
            code = one("au2")
            if not B.AU2.fullmatch(code):
                return self.dashboard_error(400, "error.place")
            return self.snapshot(f"auctions-{code}", lambda: _with(B.auctions, code))
        if route.startswith("hf/"):
            return self.api_hf(route.removeprefix("hf/"), one("path"), params)
        if route.startswith("tool/"):
            return self.api_tool(route.removeprefix("tool/"), params)
        if route == "live":
            source, record = one("source"), one("id")
            if source not in ("egazar", "mle") or not re.fullmatch(r"\d{1,12}", record):
                return self.dashboard_error(400, "error.live")
            try:
                return self.reply(200, L.lookup(source, record), cache="public, max-age=300, s-maxage=3600")
            except L.Busy:
                return self.dashboard_error(429, "error.busy")
            except L.Unavailable as error:
                return self.reply(503, {"error": ui("error.source"), "error_key": "error.source", "detail": str(error)})
        if route not in DASHBOARD:
            return self.dashboard_error(404, "error.page")
        period, code = one("period"), one("au2")
        if route != "catalog" and not B.PERIOD.fullmatch(period):
            return self.dashboard_error(400, "error.period")
        if route == "cells":
            return self.reply(200, B.cell_layer(period))
        if route in ("detail", "flags", "checks") and not B.AU2.fullmatch(code):
            return self.dashboard_error(400, "error.place")
        if route == "checks":
            return self.snapshot(f"checks-{code}-{period}", lambda: _with(B.district_checks, code, period))
        with D.connect() as db:
            if route == "catalog":
                return self.reply(200, B.catalog(db))
            if route == "period":
                return self.reply(200, B.ranking(db, period))
            if route == "detail":
                return self.reply(200, B.signal_detail(db, period, code))
            offset = one("offset", "0")
            if not re.fullmatch(r"[0-9]{1,9}", offset):
                return self.dashboard_error(400, "error.offset")
            signal_id = one("signal_id") or None
            if signal_id and not re.fullmatch(r"S[0-9]+[a-z]?_[a-z0-9_]+", signal_id):
                return self.dashboard_error(400, "error.signal")
            cell = params.get("cell", [None])[-1]
            if cell is not None:
                if not re.fullmatch(r"[a-f0-9]{32}", cell) or signal_id != "S12_new_cluster":
                    return self.dashboard_error(400, "error.cell")
                return self.reply(200, B.cell_flags(db, period, code, cell, int(offset)))
            return self.reply(200, B.flags(db, period, code, int(offset), signal_id))

    def api_tool(self, action, params):
        """Land tool (server/tool.py): citizen parcel lookup and journalist index for the pilot areas."""
        one = lambda key, default="": params.get(key, [default])[-1].strip()  # noqa: E731
        if action not in ("areas", "parcel", "officer", "index", "unit", "graph", "point", "cases", "citizen", "network",
                          "declarations", "entity", "entities", "findings"):
            return self.dashboard_error(404, "error.page")
        if action == "findings":
            return self.snapshot("tool-findings", lambda: _with(FD.findings))
        if action == "entity":
            nid = one("id")[:160]
            if not nid or ":" not in nid:
                return self.dashboard_error(400, "error.page")
            return self.snapshot(f"tool-entity-{quote(nid)}", lambda: _with(TN.entity, nid))
        if action == "entities":
            q = one("q")[:80]
            return self.snapshot(f"tool-entities-{quote(q)}", lambda: _with(TN.entities, q))
        if action == "declarations":
            name, code = one("officer")[:80], one("au2")
            if not T.OFFICER.fullmatch(name) or (code and code not in TN.PILOT and not T.citizen_area(code)):
                return self.dashboard_error(400, "error.place")
            return self.snapshot(f"tool-decl-{quote(name)}-{code}", lambda: _with(TN.declarations, name, code or None))
        if action == "network":
            code, q, node = one("au2"), one("q")[:80], one("node")[:160]
            if code and code not in TN.PILOT:
                return self.dashboard_error(400, "error.place")
            depth = 2 if one("depth") == "2" else 1
            limit = int(one("limit")) if one("limit").isdigit() else 200
            return self.snapshot(f"tool-network-{code}-{quote(q)}-{quote(node)}-{depth}-{limit}",
                                 lambda: _with(TN.network, code or None, q, node, depth, limit))
        if action == "point":
            try:
                lat, lon = _coordinate(one("lat"), one("lon"))
            except ValueError:
                return self.dashboard_error(400, "error.point")
            return self.snapshot(f"tool-point-{lat}-{lon}", lambda: _with(T.point, lat, lon))
        if action == "areas":
            return self.snapshot("tool-areas", lambda: _with(T.areas))
        if action == "citizen":
            key, code = one("key"), one("au2")
            if key and key not in {k for _, k in T.CITIZEN_TYPES}:
                return self.dashboard_error(400, "error.page")
            if code and not T.citizen_area(code):
                return self.dashboard_error(400, "error.place")
            return self.snapshot(f"tool-citizen-{key}-{code}", lambda: _with(T.citizen, key or None, code or None))
        if action == "parcel":
            pid = one("id")
            if not T.PARCEL.fullmatch(pid):
                return self.dashboard_error(400, "error.parcel")
            return self.snapshot(f"tool-parcel-{pid}", lambda: _with(T.parcel, pid))
        code = one("au2")
        if code not in T.PILOT and not (action == "officer" and T.citizen_area(code)):
            return self.dashboard_error(400, "error.place")
        if action == "cases":
            return self.snapshot(f"tool-cases-{code}", lambda: _with(T.cases, code))
        if action == "officer":
            name = one("name")
            if not T.OFFICER.fullmatch(name):
                return self.dashboard_error(400, "error.officer")
            return self.snapshot(f"tool-officer-{code}-{quote(name)}", lambda: _with(T.officer, code, name))
        since = one("since", "2016")
        if not T.SINCE.fullmatch(since):
            return self.dashboard_error(400, "error.since")
        if action == "index":
            return self.snapshot(f"tool-index-{code}-{since}", lambda: _with(T.index, code, int(since)))
        cell = one("cell")
        if not T.CELL.fullmatch(cell):
            return self.dashboard_error(400, "error.cell")
        if action == "unit":
            return self.snapshot(f"tool-unit-{code}-{cell}-{since}", lambda: _with(T.unit, code, cell, int(since)))
        if action == "graph":
            return self.snapshot(f"tool-graph-{code}-{cell}-{since}", lambda: _with(T.graph, code, cell, int(since)))
        return self.dashboard_error(404, "error.page")

    def api_v1(self, path, params):
        parts = path.split("/")[3:]          # "", "api", "v1", ...
        fmt = params.get("format", ["json"])[-1]
        if fmt not in ("json", "csv"):
            raise Q.BadRequest("format must be json or csv")
        if not parts:
            return self.reply(200, {"version": D.VERSION, "docs": "/api/v1/docs", "meta": "/api/v1/meta",
                                    "datasets": "/api/v1/datasets", "queries": "/api/v1/queries",
                                    "files": [f"/api/v1/files/{n}" for n in D.schema()["files"]]})
        head, rest = parts[0], parts[1:]
        if head == "docs" and not rest:
            return self.reply(200, docs.page(), "text/html; charset=utf-8")
        if head == "meta" and not rest:
            return self.reply(200, D.manifest())
        if head == "datasets" and not rest:
            return self.reply(200, D.schema())
        if head == "queries" and not rest:
            return self.reply(200, Q.list_queries())
        if head == "files" and len(rest) == 1:
            name = rest[0]
            mime = "application/geo+json" if name.endswith(".geojson") else "application/json"
            return self.snapshot(f"file-{name}", lambda: D.raw(name), mime)
        if head in ("datasets", "queries") and len(rest) == 1:
            with D.connect() as db:
                payload = (Q.dataset_query if head == "datasets" else Q.run_query)(
                    db, rest[0], {k: v for k, v in params.items() if k != "format"})
            if fmt == "csv":
                return self.reply(200, Q.to_csv(payload), "text/csv; charset=utf-8")
            return self.reply(200, payload)
        raise Q.NotFound(f"no route {path} — see /api/v1/docs")


def _coordinate(lat, lon) -> tuple[float, float]:
    """Latitude/longitude inside Mongolia's bounding box, rounded to 6 decimals (about 0.1 m)."""
    lat, lon = round(float(lat), 6), round(float(lon), 6)
    low_lat, high_lat, low_lon, high_lon = T.PILOT_BOX
    if not (low_lat <= lat <= high_lat and low_lon <= lon <= high_lon):
        raise ValueError("outside Mongolia")
    return lat, lon


def _with(function, *args):
    with D.connect() as db:
        return function(db, *args)


def main() -> None:
    parser = argparse.ArgumentParser(description="Land early-warning web server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    with ThreadingHTTPServer((args.host, args.port), Handler) as server:
        try:
            m = D.manifest()
            state = f"data {m['version']} generated {m['generated_at']}"
        except D.MissingData as error:
            state = str(error)
        print(f"http://{args.host}:{server.server_port}/   API docs: /api/v1/docs   ({state})", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
