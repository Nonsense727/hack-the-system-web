"use strict";
// Journalist tab: how our sources connect, as a schema plus linked tables (/api/tool/entities, /api/tool/entity).
// #/network            schema of entity types with live counts + starting tables
// #/network?q=...      search results
// #/network?id=<id>    one entity and everything linked to it, grouped by kind; every row links on
// "баттай" = same record in one dataset; "нэрээр" / dashed = name match only (not verified).
// Uses helpers from tool.js (h, t, api, paint, num, signalName).

const SCHEMA_POS = {
  official: [120, 60], officer: [380, 60], company: [640, 60], licence: [900, 60],
  signal: [120, 210], parcel: [380, 210], place: [640, 210], project: [900, 210],
  auction: [640, 350], bidder: [900, 470],
};
// Where along a line the label sits (0..1 from the first kind), to keep crossing lines' labels apart.
const LABEL_AT = {"officer-place": 0.28, "company-parcel": 0.28};
const KIND_ORDER = ["officer", "company", "official", "signal", "auction", "bidder", "project", "licence", "place", "parcel"];

function entityHref(id) { return `#/network?id=${encodeURIComponent(id)}`; }
function kindLabel(kind) { return t("g." + kind); }
function entityName(n) { return n.kind === "signal" ? signalName(n.label) : String(n.label); }
function link(n) { return h("a", {href: entityHref(n.id)}, entityName(n)); }
function basisBadge(basis) {
  return h("span", {class: "badge plain" + (basis === "name" ? "" : " primary"), text: basis === "name" ? t("x.byName") : t("x.byKey")});
}
function mln(v, d = 1) { return v == null ? "—" : num(v / 1e6, d); }

function schemaSvg(schema, onPick) {
  const NS = "http://www.w3.org/2000/svg";
  const el = (tag, attrs, text) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); if (text != null) e.textContent = text; return e; };
  const svg = el("svg", {viewBox: "0 -40 1020 610", class: "schema", role: "img", "aria-label": t("x.schema")});
  const W = 168, H = 52;
  const pairs = new Map();
  for (const l of schema.links) {
    if (!SCHEMA_POS[l.a] || !SCHEMA_POS[l.b] || !schema.nodes[l.a] || !schema.nodes[l.b]) continue;
    const key = `${l.a}|${l.b}`;
    const p = pairs.get(key) || {a: l.a, b: l.b, name: true, parts: []};
    p.name = p.name && l.basis === "name";
    p.parts.push(`${t("x.rel." + l.kind)} ${num(l.count)}`);
    pairs.set(key, p);
  }
  const labels = [];
  for (const p of pairs.values()) {
    let [x1, y1] = SCHEMA_POS[p.a], [x2, y2] = SCHEMA_POS[p.b];
    let d, lx, ly;
    if (p.a === p.b) {
      d = `M${x1 + 30} ${y1 + H / 2} C ${x1 + 80} ${y1 + 90}, ${x1 - 80} ${y1 + 90}, ${x1 - 30} ${y1 + H / 2}`;
      lx = x1; ly = y1 + 80;
    } else if (y1 === y2 && Math.abs(x2 - x1) > 300) {
      const mx = (x1 + x2) / 2;
      d = `M${x1} ${y1 - H / 2} Q ${mx} ${y1 - 75}, ${x2} ${y2 - H / 2}`;
      lx = mx; ly = y1 - 50;
    } else {
      d = `M${x1} ${y1} L${x2} ${y2}`;
      const f = LABEL_AT[`${p.a}-${p.b}`] ?? LABEL_AT[`${p.b}-${p.a}`] ?? 0.5;
      const flip = LABEL_AT[`${p.b}-${p.a}`] != null && LABEL_AT[`${p.a}-${p.b}`] == null;
      const k = flip ? 1 - f : f;
      lx = x1 + (x2 - x1) * k; ly = y1 + (y2 - y1) * k;
    }
    svg.append(el("path", {d, class: "schema-link" + (p.name ? " name" : "")}));
    labels.push([lx, ly, p.parts.join(" · ")]);
  }
  for (const [lx, ly, text] of labels) {
    const w = text.length * 6.2 + 14;
    const g = el("g", {class: "schema-edge-label"});
    g.append(el("rect", {x: lx - w / 2, y: ly - 10, width: w, height: 20, rx: 10}), el("text", {x: lx, y: ly + 4, "text-anchor": "middle"}, text));
    svg.append(g);
  }
  for (const k of Object.keys(SCHEMA_POS).filter(k => schema.nodes[k])) {
    const [x, y] = SCHEMA_POS[k];
    const g = el("g", {class: `schema-node k-${k}`, tabindex: "0", role: "button"});
    g.append(el("rect", {x: x - W / 2, y: y - H / 2, width: W, height: H, rx: 12}),
      el("text", {x, y: y - 4, "text-anchor": "middle", class: "t1"}, kindLabel(k)),
      el("text", {x, y: y + 16, "text-anchor": "middle", class: "t2"}, num(schema.nodes[k])));
    g.addEventListener("click", () => onPick(k));
    g.addEventListener("keydown", e => { if (e.key === "Enter") onPick(k); });
    svg.append(g);
  }
  return svg;
}

const COLUMNS = {
  officer: [["x.name", r => link(r)], ["x.parcels", r => num(r.parcels ?? r.edge?.weight ?? r.degree)],
    ["x.flaggedShare", r => r.flagged_share != null ? num(r.flagged_share * 100) + "%" : "—"], ["x.links", r => num(r.degree)]],
  company: [["x.name", r => link(r)], ["x.viaLinks", r => num(r.edge?.weight ?? r.degree)], ["x.status", r => r.status || "—"]],
  official: [["x.name", r => link(r)], ["x.org", r => r.organization || "—"], ["x.position", r => r.position || "—"],
    ["x.years", r => (r.years || []).join(", ") || "—"], ["x.match", r => basisBadge(r.edge?.basis || "name")]],
  signal: [["x.signal", r => link(r)], ["x.viaLinks", r => num(r.edge?.weight ?? r.degree)]],
  auction: [["x.code", r => link(r)], ["x.year", r => r.year || "—"], ["x.start", r => mln(r.start_price, 2)],
    ["x.final", r => mln(r.final_bid, 2)], ["x.participants", r => `${r.participants ?? "—"} / ${r.bidders ?? "—"}`],
    ["x.flags", r => (r.flags || []).map(f => t("n.flag." + f)).join(", ") || "—"]],
  bidder: [["x.bidder", r => link(r)], ["x.relation", r => r.edge ? t("n.edge." + r.edge.kind) : "—"], ["x.links", r => num(r.degree)]],
  parcel: [["x.parcel", r => h("a", {href: entityHref(r.id)}, r.label)], ["x.date", r => r.decision_date ? String(r.decision_date).slice(0, 10) : "—"],
    ["x.appType", r => r.app_type || "—"], ["x.value", r => mln(r.value_mnt, 1)],
    ["x.signals", r => (r.signals || []).map(s => signalName(s)).join(", ") || "—"]],
  place: [["x.name", r => link(r)]],
  project: [["x.name", r => link(r)], ["x.match", r => basisBadge(r.edge?.basis || "key")]],
  licence: [["x.name", r => link(r)]],
};

function table(kind, rows) {
  const cols = COLUMNS[kind] || COLUMNS.place;
  return h("div", {class: "table-wrap"}, h("table", {class: "linked"},
    h("thead", null, h("tr", null, cols.map(([key]) => h("th", {text: t(key)})))),
    h("tbody", null, rows.map(r => h("tr", null, cols.map(([, cell]) => h("td", null, cell(r))))))));
}

function factsOf(n) {
  const out = [[t("x.kind"), kindLabel(n.kind)]];
  if (n.au2) out.push([t("x.area"), (AREAS.areas.find(a => a.au2 === n.au2) || {}).name || n.au2]);
  if (n.parcels != null) out.push([t("x.parcels"), num(n.parcels)]);
  if (n.flagged_share != null) out.push([t("x.flaggedShare"), num(n.flagged_share * 100) + "%"]);
  if (n.organization) out.push([t("x.org"), n.organization]);
  if (n.position) out.push([t("x.position"), n.position]);
  if (n.years && n.years.length) out.push([t("x.years"), n.years.join(", ")]);
  if (n.app_type) out.push([t("x.appType"), n.app_type]);
  if (n.decision_date) out.push([t("x.date"), String(n.decision_date).slice(0, 10)]);
  if (n.value_mnt != null) out.push([t("x.value"), mln(n.value_mnt) + " " + t("x.mln")]);
  if (n.start_price != null) out.push([t("x.start"), mln(n.start_price, 2) + " " + t("x.mln")]);
  if (n.final_bid != null) out.push([t("x.final"), mln(n.final_bid, 2) + " " + t("x.mln")]);
  if (n.flags && n.flags.length) out.push([t("x.flags"), n.flags.map(f => t("n.flag." + f)).join(", ")]);
  if (n.status) out.push([t("x.status"), n.status]);
  out.push([t("x.links"), num(n.degree || 0)]);
  return out;
}

async function networkPage(token, params) {
  const id = params.get("id"), q = params.get("q") || "";
  const input = h("input", {type: "search", placeholder: t("n.searchHint"), "aria-label": t("n.search"), value: q});
  const search = h("form", {class: "toolbar", onsubmit: e => { e.preventDefault();
    location.hash = input.value.trim() ? `#/network?q=${encodeURIComponent(input.value.trim())}` : "#/network"; }},
    input, h("button", {class: "btn", type: "submit"}, t("n.search")));
  const head = h("section", {class: "page-head"},
    h("div", null, h("h1", {text: t("x.title")}), h("p", {text: t("x.subtitle")})),
    h("a", {class: "btn text", href: id || q ? "#/network" : "#/journalist"}, id || q ? t("x.backSchema") : t("n.back")));
  const note = h("p", {class: "small muted", text: t("n.note")});

  if (id) {
    const data = await api(`/api/tool/entity?id=${encodeURIComponent(id)}`);
    if (!data.found) return paint(token, head, search, h("p", {class: "note warn", text: t("n.notFound")}));
    const n = data.node;
    const actions = [];
    if (n.kind === "officer") actions.push(h("a", {class: "btn text", href: `#/officer/${n.au2}/${encodeURIComponent(n.label)}`}, t("n.openOfficer")));
    if (n.kind === "parcel") actions.push(h("a", {class: "btn text", href: `#/parcel/${n.label}`}, t("n.openParcel")));
    if (n.kind === "auction" && n.auction_id) actions.push(h("a", {class: "btn text", href: `https://www.mle.mn/auction/detail/${n.auction_id}`, target: "_blank", rel: "noopener noreferrer"}, "mle.mn ↗"));
    const summary = h("section", {class: "card"}, h("h2", {text: entityName(n)}),
      h("dl", {class: "kv"}, factsOf(n).map(([k, v]) => [h("dt", {text: k}), h("dd", {text: String(v)})])),
      actions.length ? h("div", {class: "toolbar"}, actions) : null,
      n.kind === "bidder" ? h("p", {class: "small muted", text: t("n.bidderNote")}) : null,
      n.kind === "official" ? h("p", {class: "small muted", text: t("officer.homNote")}) : null);
    const groups = KIND_ORDER.filter(k => data.groups[k]).map(k => {
      const g = data.groups[k];
      return h("section", {class: "card"},
        h("h2", {text: `${kindLabel(k)} · ${num(g.total)}`}),
        g.total > g.rows.length ? h("p", {class: "small muted", text: t("x.shown", {shown: num(g.rows.length), total: num(g.total)})}) : null,
        table(k, g.rows));
    });
    if (!paint(token, head, search, h("div", {class: "stack"}, summary, ...groups, note))) return;
    if (n.kind === "officer") declarationsCard(n).then(card => { if (card && token === routeToken) summary.after(card); }).catch(() => {});
    return;
  }

  if (q) {
    const data = await api(`/api/tool/entities?q=${encodeURIComponent(q)}`);
    const byKind = {};
    for (const r of data.rows) (byKind[r.kind] = byKind[r.kind] || []).push(r);
    const cards = KIND_ORDER.filter(k => byKind[k]).map(k => h("section", {class: "card"}, h("h2", {text: `${kindLabel(k)} · ${num(byKind[k].length)}`}), table(k, byKind[k])));
    return paint(token, head, search, h("p", {class: "small muted", text: t("x.results", {n: num(data.total), q})}),
      h("div", {class: "stack"}, cards.length ? cards : h("p", {class: "note", text: t("n.notFound")}), note));
  }

  const data = await api("/api/tool/entities");
  const tables = {};
  const startCards = ["officer", "company", "auction", "bidder", "signal"].filter(k => (data.start[k] || []).length).map(k => {
    const card = h("section", {class: "card", id: `start-${k}`}, h("h2", {text: t("x.start." + k)}), table(k, data.start[k]));
    tables[k] = card;
    return card;
  });
  const pick = kind => {
    const card = tables[kind];
    if (!card) return;
    card.scrollIntoView({behavior: "smooth", block: "start"});
    card.classList.add("flash");
    setTimeout(() => card.classList.remove("flash"), 1200);
  };
  paint(token, head, search,
    h("section", {class: "card"}, h("h2", {text: t("x.schema")}), h("p", {class: "small muted", text: t("x.schemaNote")}),
      h("div", {class: "schema-wrap"}, schemaSvg(data.schema, pick))),
    h("div", {class: "stack"}, startCards, note));
}

// Hand-exported asset declarations (ХОМ) of an officer, by year (/api/tool/declarations).
const DECL_ROWS = [["income_declarant", "money"], ["income_family", "money"], ["real_estate_units", "count"],
  ["real_estate_value", "money"], ["land_value", "money"], ["vehicles_value", "money"], ["savings", "money"],
  ["loans", "money"], ["assets_total", "money"], ["assets_change", "money"], ["income_cumulative", "money"]];

async function declarationsCard(n) {
  const data = await api(`/api/tool/declarations?${new URLSearchParams({officer: n.label, au2: n.au2 || ""})}`);
  if (!data.available || !data.years.length) return null;
  const years = data.years;
  const fmt = (v, kind) => v == null ? "—" : kind === "count" ? num(v) : num(v / 1e6, 1);
  const tbl = h("table", {class: "decl"},
    h("thead", null, h("tr", null, h("th", {text: ""}), years.map(y => h("th", {text: String(y.year)})))),
    h("tbody", null, DECL_ROWS.map(([key, kind]) => h("tr", {class: key === "assets_change" ? "strong" : ""},
      h("th", {text: t("d." + key)}), years.map(y => h("td", {text: fmt(y[key], kind)}))))));
  const last = years[years.length - 1];
  const growth = last.assets_change != null && last.income_cumulative != null && last.assets_change > last.income_cumulative;
  return h("section", {class: "card"},
    h("h2", {text: t("d.title")}),
    h("p", {class: "small muted", text: t("d.who", {name: data.hom_name || "", position: last.position || "", org: last.organization || ""})}),
    h("div", {style: {overflowX: "auto"}}, tbl),
    h("p", {class: "small muted", text: t("d.unit")}),
    growth ? h("p", {class: "note warn", text: t("d.growth", {change: num(last.assets_change / 1e6, 1), income: num(last.income_cumulative / 1e6, 1)})}) : null,
    last.land_text ? h("p", {class: "small", text: t("d.land", {text: last.land_text})}) : null,
    last.investments_text ? h("p", {class: "small", text: t("d.investments", {text: last.investments_text})}) : null,
    h("p", {class: "small muted", text: t("d.note")}));
}
