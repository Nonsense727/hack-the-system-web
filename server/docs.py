"""/api/v1/docs — a live reference page generated from schema.json and queries/*.sql."""
from __future__ import annotations

import html
from urllib.parse import quote

from server import data as D
from server.query import list_queries

STYLE = """
:root{--bg:#fbfcfa;--fg:#17211b;--muted:#5d6b61;--line:#dbe3dc;--accent:#12594c;--code:#eef3ef}
@media (prefers-color-scheme:dark){:root{--bg:#111714;--fg:#e4ece6;--muted:#9aa9a0;--line:#2a352f;--accent:#7fd1bd;--code:#1b2420}}
body{margin:0 auto;max-width:1100px;padding:24px 16px 64px;font:15px/1.5 system-ui,sans-serif;background:var(--bg);color:var(--fg)}
h1{font-size:26px;margin:0 0 4px}h2{margin-top:40px;border-bottom:1px solid var(--line);padding-bottom:6px}
h3{margin:28px 0 4px;font-size:18px}p.muted,span.muted{color:var(--muted)}a{color:var(--accent)}
code{background:var(--code);padding:1px 5px;border-radius:4px;font-size:13px}
table{border-collapse:collapse;width:100%;margin-top:8px;font-size:14px}
th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line);vertical-align:top}
th{color:var(--muted);font-weight:600}.wrap{overflow-x:auto}
"""


def page() -> bytes:
    m, s = D.manifest(), D.schema()
    e = html.escape
    out = [f"<!doctype html><html lang=en><meta charset=utf-8><meta name=viewport content='width=device-width,initial-scale=1'>"
           f"<title>Data API</title><style>{STYLE}</style><body>",
           "<h1>Land early-warning data API</h1>",
           f"<p class=muted>Contract <code>{e(m['version'])}</code> · generated {e(m['generated_at'])} · backend "
           f"<code>{e(m.get('backend_commit', '')[:7])}</code> · <a href='/api/v1/meta'>manifest</a> · "
           f"<a href='/api/v1/datasets'>schema JSON</a> · <a href='/'>dashboard</a></p>",
           "<h2>Query a dataset</h2>",
           "<p><code>GET /api/v1/datasets/&lt;name&gt;?select=a,b&amp;&lt;column&gt;=&lt;op&gt;.&lt;value&gt;&amp;order=-col"
           "&amp;limit=100&amp;offset=0&amp;format=json|csv</code></p>",
           "<p class=muted>ops: <code>eq neq gt gte lt lte like in is</code> — e.g. <code>zscore=gte.3</code>, "
           "<code>period=like.2024*</code>, <code>au2=in.01116,01117</code>, <code>geometry=is.notnull</code>. "
           "Add <code>count=false</code> to skip the total.</p>"]
    for name, spec in s["datasets"].items():
        rows = m.get("rows", {}).get(name)
        example = f"/api/v1/datasets/{name}?limit=5"
        out.append(f"<h3 id='{e(name)}'>{e(name)} <span class=muted>({rows:,} rows)</span></h3>" if rows is not None
                   else f"<h3 id='{e(name)}'>{e(name)}</h3>")
        out.append(f"<p>{e(spec['description'])} <a href='{e(example)}'>try</a></p><div class=wrap><table>"
                   "<tr><th>column</th><th>type</th><th>description</th></tr>")
        out += [f"<tr><td><code>{e(c['name'])}</code></td><td>{e(c['type'])}</td><td>{e(c['description'])}</td></tr>"
                for c in spec["columns"]]
        out.append("</table></div>")
    out.append("<h2>Query files (<code>queries/*.sql</code>)</h2>"
               "<p class=muted>Add a <code>.sql</code> file to get a new endpoint. "
               "<code>GET /api/v1/queries/&lt;name&gt;?param=value</code></p>")
    for q in list_queries():
        link = f"/api/v1/queries/{quote(q['name'])}"
        params = ", ".join(f"<code>{e(p)}</code> {e(meta['type'])}" + (f" = {e(str(meta['default']))}"
                                                                         if meta["default"] is not None else " (required)")
                           for p, meta in q["params"].items()) or "none"
        out.append(f"<h3>{e(q['name'])}</h3><p>{e(q['description'])}</p><p class=muted>params: {params} · "
                   f"<a href='{e(link)}'>run with defaults</a></p>")
    out.append("<h2>Files</h2><table><tr><th>file</th><th>description</th></tr>")
    out += [f"<tr><td><a href='/api/v1/files/{e(n)}'>{e(n)}</a></td><td>{e(d)}</td></tr>" for n, d in s["files"].items()]
    out.append("</table></body></html>")
    return "".join(out).encode("utf-8")
