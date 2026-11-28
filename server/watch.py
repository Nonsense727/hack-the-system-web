"""Saved points of the land tool ("Миний цэгүүд"): a citizen keeps the places they asked for and sees what changed.

Hackathon storage: one SQLite file on the server (stdlib sqlite3), no external database.
  EW_STATE_DIR (default data/.state, git-ignored). On Vercel the filesystem is read-only except /tmp, which is
  per instance and temporary, so saved points do not survive there; `storage()` says which case applies.
Identity without OTP: phone number + an optional 4–6 digit PIN (default 0000). Not authentication, so
  - the phone number is never stored: only HMAC-SHA256(server secret, phone); the secret lives in the state dir;
  - the PIN is stored as PBKDF2-SHA256 with a per-user salt;
  - after 5 wrong PINs a phone is locked for 15 minutes.
What is stored per point: latitude, longitude, an optional label and application date, and a snapshot of the
parcels at the point (ids and statuses) to show changes on the next visit. Nothing else about the person.
"""
from __future__ import annotations

import datetime
import hashlib
import hmac
import json
import os
import pathlib
import re
import secrets
import sqlite3
import threading
import time

ROOT = pathlib.Path(__file__).resolve().parents[1]
PHONE = re.compile(r"[0-9]{8}\Z")
PIN = re.compile(r"[0-9]{4,6}\Z")
MAX_POINTS, MAX_FAILS, LOCK_SECONDS = 20, 5, 900
_lock = threading.Lock()


class BadInput(ValueError):
    """Malformed phone, PIN or point -> 400."""


class WrongPin(PermissionError):
    """Known phone, wrong PIN -> 401."""


class Locked(PermissionError):
    """Too many wrong PINs -> 429."""


def state_dir() -> pathlib.Path:
    if os.environ.get("EW_STATE_DIR"):
        return pathlib.Path(os.environ["EW_STATE_DIR"])
    return pathlib.Path("/tmp/ew-state") if os.environ.get("VERCEL") else ROOT / "data/.state"


def storage() -> str:
    return "temporary" if os.environ.get("VERCEL") and not os.environ.get("EW_STATE_DIR") else "local"


def _connect() -> sqlite3.Connection:
    folder = state_dir()
    folder.mkdir(parents=True, exist_ok=True)
    db = sqlite3.connect(folder / "watch.sqlite", timeout=10)
    db.execute("CREATE TABLE IF NOT EXISTS users (user_key TEXT PRIMARY KEY, salt BLOB, pin_hash BLOB, created_at TEXT, "
               "fails INTEGER DEFAULT 0, locked_until REAL DEFAULT 0)")
    db.execute("CREATE TABLE IF NOT EXISTS points (id INTEGER PRIMARY KEY AUTOINCREMENT, user_key TEXT, lat REAL, lon REAL, "
               "label TEXT, applied_on TEXT, created_at TEXT, seen_at TEXT, snapshot TEXT)")
    for column in ("my_status TEXT", "my_status_date TEXT", "demo INTEGER DEFAULT 0"):
        try:
            db.execute(f"ALTER TABLE points ADD COLUMN {column}")
        except sqlite3.OperationalError:
            pass                                  # column already there
    return db


def _secret() -> bytes:
    path = state_dir() / "secret.key"
    if not path.is_file():
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(secrets.token_bytes(32))
        os.chmod(path, 0o600)
    return path.read_bytes()


def _user_key(phone: str) -> str:
    return hmac.new(_secret(), phone.encode(), hashlib.sha256).hexdigest()


def _pin_hash(pin: str, salt: bytes) -> bytes:
    return hashlib.pbkdf2_hmac("sha256", pin.encode(), salt, 120_000)


def _now() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")


def clean_phone(phone) -> str:
    digits = re.sub(r"\D", "", str(phone or ""))
    if digits.startswith("976") and len(digits) == 11:
        digits = digits[3:]
    if not PHONE.fullmatch(digits):
        raise BadInput("phone")
    return digits


DEFAULT_PIN = "0000"   # hackathon demo: the PIN is optional; a citizen who leaves it empty uses 0000


def clean_pin(pin) -> str:
    pin = str(pin or "").strip() or DEFAULT_PIN
    if not PIN.fullmatch(pin):
        raise BadInput("pin")
    return pin


def open_account(phone, pin, create: bool) -> tuple[str, bool]:
    """(user_key, created). Creates the account on first use when `create` is set; otherwise checks the PIN."""
    phone, pin = clean_phone(phone), clean_pin(pin)
    key = _user_key(phone)
    with _lock, _connect() as db:
        row = db.execute("SELECT salt, pin_hash, fails, locked_until FROM users WHERE user_key = ?", [key]).fetchone()
        if row is None:
            if not create:
                return key, False
            salt = secrets.token_bytes(16)
            db.execute("INSERT INTO users (user_key, salt, pin_hash, created_at) VALUES (?, ?, ?, ?)",
                       [key, salt, _pin_hash(pin, salt), _now()])
            return key, True
        salt, stored, fails, locked_until = row
        if locked_until and locked_until > time.time():
            raise Locked()
        ok = hmac.compare_digest(_pin_hash(pin, salt), stored)
        fails = 0 if ok else fails + 1
        db.execute("UPDATE users SET fails = ?, locked_until = ? WHERE user_key = ?",
                   [0 if fails >= MAX_FAILS else fails, time.time() + LOCK_SECONDS if fails >= MAX_FAILS else 0, key])
    # raised after the block: an exception inside `with connection` would roll the failure count back
    if not ok:
        raise WrongPin()
    return key, False


def known(key: str) -> bool:
    with _connect() as db:
        return db.execute("SELECT 1 FROM users WHERE user_key = ?", [key]).fetchone() is not None


def save_point(key: str, lat: float, lon: float, label: str, applied_on: str | None, snapshot: dict,
               my_status: str | None = None, my_status_date: str | None = None, demo: bool = False) -> int:
    label = re.sub(r"\s+", " ", str(label or "")).strip()[:60]
    if applied_on and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", applied_on):
        raise BadInput("date")
    with _lock, _connect() as db:
        count = db.execute("SELECT count(*) FROM points WHERE user_key = ?", [key]).fetchone()[0]
        if count >= MAX_POINTS:
            raise BadInput("too_many")
        now = _now()
        cur = db.execute("INSERT INTO points (user_key, lat, lon, label, applied_on, created_at, seen_at, snapshot, "
                         "my_status, my_status_date, demo) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                         [key, round(lat, 6), round(lon, 6), label, applied_on or None, now, now,
                          json.dumps(snapshot, ensure_ascii=False), my_status, my_status_date, int(demo)])
        return cur.lastrowid


def points(key: str) -> list[dict]:
    with _connect() as db:
        rows = db.execute("SELECT id, lat, lon, label, applied_on, created_at, seen_at, snapshot, my_status, my_status_date, "
                          "demo FROM points WHERE user_key = ? ORDER BY id", [key]).fetchall()
    return [{"id": r[0], "lat": r[1], "lon": r[2], "label": r[3], "applied_on": r[4], "created_at": r[5],
             "seen_at": r[6], "snapshot": json.loads(r[7] or "{}"), "my_status": r[8], "my_status_date": r[9],
             "demo": bool(r[10])} for r in rows]


def mark_seen(key: str, point_id: int, snapshot: dict) -> None:
    with _lock, _connect() as db:
        db.execute("UPDATE points SET seen_at = ?, snapshot = ? WHERE id = ? AND user_key = ?",
                   [_now(), json.dumps(snapshot, ensure_ascii=False), point_id, key])


def delete_point(key: str, point_id: int) -> bool:
    with _lock, _connect() as db:
        return db.execute("DELETE FROM points WHERE id = ? AND user_key = ?", [point_id, key]).rowcount > 0


def changes(before: dict, after: dict) -> list[dict]:
    """Differences between two point snapshots {parcel_id: {is_current, app_status, decision_date}}."""
    out = []
    for pid, now in after.items():
        old = before.get(pid)
        if old is None:
            out.append({"parcel_id": pid, "kind": "new"})
        elif old.get("is_current") and not now.get("is_current"):
            out.append({"parcel_id": pid, "kind": "ended"})
        elif (old.get("app_status") or "") != (now.get("app_status") or ""):
            out.append({"parcel_id": pid, "kind": "status", "before": old.get("app_status"), "after": now.get("app_status")})
        elif (old.get("decision_date") or "") != (now.get("decision_date") or ""):
            out.append({"parcel_id": pid, "kind": "decision", "after": now.get("decision_date")})
    out += [{"parcel_id": pid, "kind": "gone"} for pid in before if pid not in after]
    return out


# Demo account for the hackathon presentation: synthetic tracked points at real places, labelled «ЖИШЭЭ».
DEMO_PHONE = "99266664"
DEMO_POINTS = (
    # place where a new parcel was granted after the (synthetic) refusal of this citizen's application
    (48.862118, 106.465811, "ЖИШЭЭ: Мандал, хашааны газар", "2026-08-03", "refused", "2026-09-05"),
    (48.058391, 107.225444, "ЖИШЭЭ: Баянзүрх, гэр хорооллын газар", "2025-06-10", "pending", None),
    (48.648431, 106.762018, "ЖИШЭЭ: Мандал, өөрчлөлтгүй цэг", "2026-03-01", "pending", None),
)
