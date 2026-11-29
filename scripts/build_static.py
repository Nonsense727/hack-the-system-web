"""Build the dashboard as static files for a static host (Vercel): dist/ = rendered index.html, the UI
strings and every web asset at the root URLs the page uses. The page calls /api/... on its own origin, so the
static host must forward /api/* to the API server (see vercel.json). Standard library only.
Run: python3 scripts/build_static.py [out_dir]   (default dist)
"""
from __future__ import annotations

import pathlib
import shutil
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from server.i18n import LOCALE, WEB, index_page, registry_page, tool_page  # noqa: E402

ALIASES = {"cosmos-3.6.1.min.js": "vendor/cosmos-3.6.1/cosmos.min.js", "leaflet.js": "vendor/leaflet/leaflet.js",
           "leaflet.css": "vendor/leaflet/leaflet.css"}


def main() -> None:
    out = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else ROOT / "dist")
    shutil.rmtree(out, ignore_errors=True)
    out.mkdir(parents=True)
    (out / "index.html").write_bytes(tool_page())            # the land tool is the home page
    (out / "dashboard.html").write_bytes(index_page())       # the early-warning dashboard (vercel.json: /dashboard)
    (out / "dashboard").mkdir()
    (out / "dashboard/index.html").write_bytes(index_page())
    (out / "registry.html").write_bytes(registry_page())
    (out / "registry").mkdir()
    (out / "registry/index.html").write_bytes(registry_page())
    (out / "i18n").mkdir()
    shutil.copyfile(LOCALE, out / "i18n/mn.json")
    for path in WEB.iterdir():
        if path.is_file() and (path.suffix in {".js", ".css", ".svg"} or (path.suffix == ".html" and path.name not in ("index.html", "tool.html", "registry.html"))):
            shutil.copyfile(path, out / path.name)
    for name, rel in ALIASES.items():
        shutil.copyfile(WEB / rel, out / name)
    print(f"static site: {out} ({sum(1 for _ in out.rglob('*') if _.is_file())} files)")


if __name__ == "__main__":
    main()
