"""Mongolian UI strings (web/i18n/mn.json) and the index page template.

The product UI is Mongolian because its users are; all code and docs are English.
To add a language, add web/i18n/<lang>.json with the same keys.
"""
from __future__ import annotations

import html
import json
import pathlib
import re
from functools import lru_cache

ROOT = pathlib.Path(__file__).resolve().parents[1]       # no server.data import: the static build needs no DuckDB

WEB = ROOT / "web"
LOCALE = WEB / "i18n/mn.json"


@lru_cache(maxsize=1)
def _load(mtime: int) -> dict:
    return json.loads(LOCALE.read_text(encoding="utf-8"))


def messages() -> dict:
    return _load(LOCALE.stat().st_mtime_ns)


def ui(key: str, **values) -> str:
    return messages()["ui." + key].format(**values)


def index_page() -> bytes:
    """The early-warning dashboard (served at /dashboard)."""
    return render("index.html")


def tool_page() -> bytes:
    """The land tool (served at /): citizen and journalist views."""
    return render("tool.html")


def registry_page() -> bytes:
    """The source-16 registry dashboard (served at /registry)."""
    return render("registry.html")


def render(template_name: str) -> bytes:
    words = messages()
    # Translations stay plain text in HTML and cannot close the JSON script element.
    packed = json.dumps(words, ensure_ascii=False).replace("<", r"<").replace("&", r"&")
    template = (WEB / template_name).read_text(encoding="utf-8")
    return re.sub(r"\{\{([\w.]+)\}\}", lambda m: packed if m[1] == "messages" else html.escape(words[m[1]]),
                  template).encode("utf-8")
