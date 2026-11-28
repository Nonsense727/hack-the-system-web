"""Structured fields from one egazar parcel-detail answer (the public map's HTML), for the land tool's live view.

Ported from the backend parser (hack-the-system ew/core/parcel_detail.py) so a parcel that the crawl has not reached
can still be shown with the same fields. Owner names and register numbers are never returned: only the owner kind
(citizen / legal entity) and, for legal entities, nothing beyond what the bundle already publishes.
"""
from __future__ import annotations

import html as H
import json
import re

BLOCK = re.compile(r'<div class="block_title">\s*(.*?)\s*</div>(.*?)(?=<div class="block_content|\Z)', re.S)
PAIR = re.compile(r"<td[^>]*>\s*([^<]{2,80}?):\s*</td>\s*(?:<input[^>]*>\s*)?<td[^>]*>(.*?)</td>", re.S)
ROW = re.compile(r"<tr[^>]*>(.*?)</tr>", re.S)
CELL = re.compile(r"<t[dh][^>]*>(.*?)</t[dh]>", re.S)
CODE = re.compile(r"^\s*(\d+)\s*:\s*(.*)$", re.S)
MONEY = re.compile(r"[^\d.]")


def _text(fragment: str) -> str | None:
    value = H.unescape(re.sub(r"<[^>]+>", " ", re.sub(r"<!--.*?-->", "", fragment, flags=re.S)))
    value = re.sub(r"\s+", " ", value).strip()
    return value or None


def _money(value):
    digits = MONEY.sub("", value or "")
    try:
        return float(digits) if digits not in ("", ".") else None
    except ValueError:
        return None


def _code(value):
    m = CODE.match(value or "")
    return (int(m[1]), m[2].strip()) if m else (None, value)


def _date(value):
    m = re.search(r"\d{4}-\d{2}-\d{2}", value or "")
    return m[0] if m else None


def parse(html: str | None) -> dict:
    if not html:
        return {}
    blocks: dict[str, list[str]] = {}
    for title, body in BLOCK.findall(re.sub(r"<!--.*?-->", "", html, flags=re.S)):
        blocks.setdefault(_text(title) or "", []).append(body)
    out: dict = {}
    kinds = []
    for body in blocks.get("ГАЗАР ӨМЧЛӨГЧ, ЭЗЭМШИГЧ, АШИГЛАГЧИЙН МЭДЭЭЛЭЛ", []):
        for label, value in PAIR.findall(body):
            if _text(label) == "Хуулийн этгээдийн төрөл":
                kinds.append(_code(_text(value))[1])
    if kinds:
        kind = kinds[0] or ""
        out["owner_count"] = len(kinds)
        out["owner_is_entity"] = not ("иргэн" in kind.lower())
    app: dict = {}
    for body in blocks.get("Өргөдлийн мэдээлэл", []):
        for label, value in PAIR.findall(body):
            app[_text(label)] = _text(value)
    out.update({"right_type": app.get("Эрхийн төрөл"), "app_no": app.get("Өргөдлийн дугаар"),
                "app_registered": _date(app.get("Бүртгэсэн огноо")), "app_type": _code(app.get("Өргөдлийн төрөл"))[1],
                "app_status": _code(app.get("Өргөдлийн явц"))[1], "app_status_date": _date(app.get("Явцын огноо")),
                "officer": app.get("Хариуцсан мэргэжилтэн"), "decision_no": app.get("Шийдвэрийн дугаар"),
                "decision_date": _date(app.get("Шийдвэрийн огноо"))})
    for body in blocks.get("Үнэлгээний мэдээлэл", []):
        rows = [[_text(c) for c in CELL.findall(r)] for r in ROW.findall(body)]
        data = [r for r in rows if len(r) == 5 and r[0] and r[0].isdigit()]
        if data:
            out.update({"fee_zone": data[0][1], "base_price_ha": _money(data[0][2]),
                        "auction_start_price": _money(data[0][4])})
    plans = []
    for body in blocks.get("Газрын байршил дээр хэрэгжсэн төлөвлөгөөнүүд", []):
        for r in ROW.findall(body):
            cells = [_text(c) for c in CELL.findall(r)]
            if len(cells) == 6 and cells[0] and cells[0].isdigit():
                plans.append({"name": cells[2], "type": cells[3], "date": cells[5]})
    out["plans"] = plans
    parcel: dict = {}
    for body in blocks.get("Нэгж талбарын дэлгэрэнгүй", []):
        for label, value in PAIR.findall(body):
            parcel[_text(label)] = _text(value)
    out.update({"landuse_desc": parcel.get("Газар ашиглалтын төрөл"), "area_m2": _money(parcel.get("Талбай /м2/")),
                "bag": parcel.get("Баг\\Хороо")})
    return {k: v for k, v in out.items() if v not in (None, "", [])}


def dumps(fields: dict) -> str:
    return json.dumps(fields, ensure_ascii=False)
