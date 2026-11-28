"""Live look-ups at the sources, one record at a time: egazar parcel detail and MLE auction + bids.

The bundle (data/v1) is what the analysis uses; these calls only let a viewer open the current source record.
Rate rule (same as the crawlers): one request per second per source host, one at a time. Each host has a lock
and a pacing clock in this process; a caller that would wait longer than MAX_WAIT gets Busy instead. Answers are
cached in memory and the routes send Cache-Control s-maxage, so a CDN serves repeated views without reaching the
source. HTTP 403 / 429 / captcha pauses that source for PAUSE seconds (nothing is sent meanwhile).
egazar answers are shown as egazar publishes them, except a citizen owner's name and (partly masked) register,
which are blanked: the team's rule is no citizen names next to risk flags. Companies stay visible.
"""
from __future__ import annotations

import base64
import datetime
import html as H
import http.cookiejar
import json
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

UA = "hackathon-research"
INTERVAL, MAX_WAIT, PAUSE, TTL, TIMEOUT = 1.05, 8.0, 900, 3600, 20
EGAZAR = "https://egazar.gov.mn"
MLE_API, MLE_SITE = "https://api.mle.mn", "https://www.mle.mn"


class Busy(Exception):
    """The source's one-request-per-second budget is taken right now; retry in a moment."""


class Unavailable(Exception):
    """The source is paused (it refused us) or unreachable."""


class Host:
    def __init__(self) -> None:
        self.lock = threading.Lock()
        self.last = 0.0
        self.paused_until = 0.0

    def call(self, fetch):
        if time.time() < self.paused_until:
            raise Unavailable("paused after the source refused a request")
        start = time.monotonic()
        if not self.lock.acquire(timeout=MAX_WAIT):
            raise Busy()
        try:
            wait = self.last + INTERVAL - time.monotonic()
            if wait > 0:
                if time.monotonic() - start + wait > MAX_WAIT:
                    raise Busy()
                time.sleep(wait)
            try:
                status, body = fetch()
            finally:
                self.last = time.monotonic()
            if status in (403, 429) or b"captcha" in body[:2000].lower():
                self.paused_until = time.time() + PAUSE
                raise Unavailable(f"source answered HTTP {status}; paused for {PAUSE // 60} minutes")
            return status, body
        finally:
            self.lock.release()


_hosts = {"egazar": Host(), "mle": Host()}
_cache: dict[tuple, tuple[float, dict]] = {}
_cache_lock = threading.Lock()


def _cached(key):
    with _cache_lock:
        hit = _cache.get(key)
        return hit[1] if hit and hit[0] > time.time() else None


def _store(key, value):
    with _cache_lock:
        if len(_cache) > 2000:
            _cache.clear()
        _cache[key] = (time.time() + TTL, value)
    return value


def _open(opener, req):
    def fetch():
        try:
            with opener.open(req, timeout=TIMEOUT) as r:
                return r.status, r.read()
        except urllib.error.HTTPError as e:
            return e.code, e.read()
        except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as e:
            raise Unavailable(f"source unreachable: {e}") from e
    return fetch


def _now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")


# ------------------------------------------------------------------------------------------- egazar
_eg = {"opener": None, "csrf": None, "at": 0.0}
_eg_lock = threading.Lock()


def _eg_refresh():
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
    opener.addheaders = [("User-Agent", UA)]
    status, body = _hosts["egazar"].call(_open(opener, urllib.request.Request(EGAZAR + "/map")))
    page = body.decode("utf-8", "replace")
    m = re.search(r"csrf\s*=\s*['\"]([^'\"]+)", page) or re.search(r'name="csrf-token"\s+content="([^"]+)"', page)
    if status != 200 or not m:
        raise Unavailable(f"egazar map page: HTTP {status}, no session token")
    _eg.update(opener=opener, csrf=m.group(1), at=time.time())


def _decode(text):
    if not text:
        return None
    try:
        return base64.b64decode(text).decode("utf-8", "replace")
    except ValueError:
        return text


PAIR = re.compile(r"(<td[^>]*>\s*([^<]{2,80}?):\s*</td>\s*(?:<input[^>]*>\s*)?<td[^>]*>)(.*?)(</td>)", re.S)
OWNER_LABELS = {"Иргэн/Хуулийн этгээд", "Хуулийн этгээдийн төрөл", "Регистрийн дугаар", "Оролцогчийн төрөл"}
HIDDEN = "<em>иргэн — нэр, регистрийг энд харуулахгүй</em>"


def hide_citizens(page: str) -> str:
    """Blank the name and register cells of owners whose type is a citizen (egazar code 1 / '...иргэн')."""
    owners, current = [], []
    for m in PAIR.finditer(page):
        label = m.group(2).strip()
        if label == "Иргэн/Хуулийн этгээд":
            if current:
                owners.append(current)
            current = [m]
        elif current and label in OWNER_LABELS:
            current.append(m)
        elif current:
            owners.append(current)
            current = []
    if current:
        owners.append(current)
    spans = []
    for owner in owners:
        kind = next((H.unescape(re.sub(r"<[^>]+>", " ", m.group(3))) for m in owner
                     if m.group(2).strip() == "Хуулийн этгээдийн төрөл"), "")
        if re.match(r"\s*1\s*:", kind) or "иргэн" in kind.lower() or not kind.strip():
            spans += [(m.start(3), m.end(3)) for m in owner
                      if m.group(2).strip() in ("Иргэн/Хуулийн этгээд", "Регистрийн дугаар")]
    for start, end in sorted(spans, reverse=True):
        page = page[:start] + HIDDEN + page[end:]
    return page


def egazar_parcel(parcel_id: str) -> dict:
    key = ("egazar", parcel_id)
    if (hit := _cached(key)) is not None:
        return hit
    if not _eg_lock.acquire(timeout=2 * MAX_WAIT):
        raise Busy()
    try:
        for attempt in range(2):
            if not _eg["csrf"] or time.time() - _eg["at"] > 1200 or attempt:
                _eg_refresh()
            req = urllib.request.Request(EGAZAR + "/api/parcel/detail/by/id",
                                         data=urllib.parse.urlencode({"id": parcel_id, "_token": _eg["csrf"]}).encode(),
                                         headers={"X-Requested-With": "XMLHttpRequest",
                                                  "Referer": EGAZAR + "/map?parcel_no=" + parcel_id,
                                                  "Accept": "application/json, text/javascript, */*; q=0.01"})
            status, body = _hosts["egazar"].call(_open(_eg["opener"], req))
            if status != 419:                     # 419 = session token expired: refresh once
                break
    finally:
        _eg_lock.release()
    if status != 200:
        raise Unavailable(f"egazar answered HTTP {status}")
    try:
        data = json.loads(body.decode("utf-8", "replace"))
    except ValueError as e:
        raise Unavailable("egazar answer was not JSON") from e
    html = _decode(data.get("html"))
    html = hide_citizens(html) if html else html
    return _store(key, {"source": "egazar", "id": parcel_id, "fetched_at": _now(),
                        "source_url": f"{EGAZAR}/map?parcel_no={parcel_id}",
                        "found": bool(data.get("success") and html), "html": html})


# ---------------------------------------------------------------------------------------------- MLE
def _mle_get(path):
    req = urllib.request.Request(MLE_API + path, headers={"User-Agent": UA, "Accept": "application/json"})
    status, body = _hosts["mle"].call(_open(urllib.request.build_opener(), req))
    if status != 200:
        raise Unavailable(f"mle answered HTTP {status}")
    try:
        data = json.loads(body.decode("utf-8", "replace"))
    except ValueError as e:
        raise Unavailable("mle answer was not JSON") from e
    if not isinstance(data, dict) or data.get("status") is not True:
        raise Unavailable("mle answer had no data")
    return data


def _name(obj, key="name"):
    return obj.get(key) if isinstance(obj, dict) else None


def mle_auction(auction_id: str) -> dict:
    key = ("mle", auction_id)
    if (hit := _cached(key)) is not None:
        return hit
    detail = _mle_get(f"/auction/detail/{auction_id}").get("data") or {}
    bids = _mle_get(f"/auction/bids?auction_id={auction_id}").get("data") or []
    land = detail.get("land") if isinstance(detail.get("land"), dict) else {}
    auction = {"code": detail.get("code"), "status": _name(detail.get("status")),
               "place": _name(detail.get("admin_unit_two")), "address": detail.get("address"),
               "start_date": detail.get("start_date"), "end_date": detail.get("end_date"),
               "start_price": detail.get("auction_price"), "participants": detail.get("totalParticipant"),
               "area_m2": land.get("area_m2"), "landuse_code": land.get("landuse_code"),
               "decision": " ".join(str(x) for x in (detail.get("decision_code"), detail.get("decision_date")) if x)}
    rows = sorted(({"entity_id": b.get("entity_id"), "bid": b.get("bid"), "created_at": b.get("created_at")}
                   for b in bids if isinstance(b, dict)), key=lambda b: str(b["created_at"]), reverse=True)
    return _store(key, {"source": "mle", "id": auction_id, "fetched_at": _now(),
                        "source_url": f"{MLE_SITE}/auction/detail/{auction_id}", "auction": auction, "bids": rows})


def lookup(source: str, record_id: str) -> dict:
    if source == "egazar":
        return egazar_parcel(record_id)
    if source == "mle":
        return mle_auction(record_id)
    raise KeyError(source)
