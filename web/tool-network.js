"use strict";
// Journalist tab: cross-source connection network (/api/tool/network). Search, open a node, expand its links.
// Solid edge = the two records share a key in one dataset; dashed edge = matched by name only (not verified).
// Uses helpers from tool.js (h, t, api, paint, num, svgIcon, ICON) and tool-graph.js (drawNetwork, networkLegend).

Object.assign(GRAPH_KINDS, {
  place: {shape: "circle", r: 16, fill: "var(--primary)", label: true},
  auction: {shape: "circle", r: 8, fill: "var(--series-procedure, #b5562f)", label: true},
  bidder: {shape: "diamond", r: 8, fill: "var(--series-cluster, #6c5ba7)", label: true},
  signal: {shape: "circle", r: 10, fill: "var(--series-protected, #c0392b)", label: true},
  project: {shape: "circle", r: 7, fill: "var(--on-surface-variant)", label: true},
  licence: {shape: "square", r: 7, fill: "var(--on-surface-variant)", label: true},
});
const NETWORK_KINDS = ["place", "officer", "official", "company", "parcel", "signal", "auction", "bidder", "project", "licence"];
const NETWORK_CAP = 260;

function networkLabel(n) {
  if (n.kind === "signal") return signalName(n.label);
  if (n.kind === "parcel") return n.label;
  return String(n.label || "").length > 28 ? String(n.label).slice(0, 27) + "…" : n.label;
}

function networkTip(n) {
  const lines = [`${t("g." + n.kind)}: ${n.kind === "signal" ? signalName(n.label) : n.label}`];
  if (n.organization) lines.push(`${n.organization}${n.position ? ", " + n.position : ""}`);
  if (n.years && n.years.length) lines.push(t("n.years", {years: n.years.join(", ")}));
  if (n.parcels != null) lines.push(t("n.parcels", {n: num(n.parcels)}));
  if (n.flagged_share != null) lines.push(t("n.flagged", {p: num(n.flagged_share * 100)}));
  if (n.flags && n.flags.length) lines.push(n.flags.map(f => t("n.flag." + f)).join(", "));
  if (n.start_price != null) lines.push(t("n.price", {start: num(n.start_price / 1e6, 1), final: n.final_bid != null ? num(n.final_bid / 1e6, 1) : "—"}));
  if (n.kind === "official") lines.push(t("officer.homNote"));
  if (n.kind === "bidder") lines.push(t("n.bidderNote"));
  lines.push(t("n.degree", {n: num(n.degree || 0)}));
  return lines.join("\n");
}

async function networkPage(token, params) {
  const area = params.get("area") || "";
  const state = {nodes: new Map(), edges: new Map(), focus: null};
  const graphBox = h("div", {class: "graph-box"});
  const info = h("div", {class: "stack"});
  const stats = h("p", {class: "small muted"});
  const input = h("input", {type: "search", placeholder: t("n.searchHint"), "aria-label": t("n.search"), value: params.get("q") || ""});

  function merge(data, replace) {
    if (replace) { state.nodes.clear(); state.edges.clear(); }
    for (const n of data.nodes || []) state.nodes.set(n.id, {...(state.nodes.get(n.id) || {}), ...n});
    for (const e of data.edges || []) state.edges.set(`${e.source}|${e.target}|${e.kind}`, e);
    if (state.nodes.size > NETWORK_CAP) {
      const keep = new Set([...state.nodes.keys()].slice(-NETWORK_CAP));
      if (state.focus) keep.add(state.focus);
      for (const id of [...state.nodes.keys()]) if (!keep.has(id)) state.nodes.delete(id);
    }
    for (const [k, e] of [...state.edges]) if (!state.nodes.has(e.source) || !state.nodes.has(e.target)) state.edges.delete(k);
  }

  function draw() {
    const data = {nodes: [...state.nodes.values()], edges: [...state.edges.values()]};
    if (!data.nodes.length) { graphBox.replaceChildren(h("p", {class: "small muted", text: t("g.empty")})); return; }
    drawNetwork(graphBox, data, {
      title: t("n.title"), label: networkLabel, tip: networkTip,
      edgeTip: e => `${t("n.edge." + e.kind) || e.kind}\n${e.basis === "name" ? t("g.edgeName") : e.basis === "spatial" ? t("n.edgeSpatial") : t("g.edgeKey")}` +
        `${e.weight > 1 ? "\n" + t("n.weight", {n: num(e.weight)}) : ""}\n${t("g.source", {source: e.source_dataset})}`,
      onOpen: n => select(n),
    });
  }

  function select(n) {
    state.focus = n.id;
    const actions = h("div", {class: "toolbar"},
      h("button", {class: "btn", type: "button", onclick: () => load({node: n.id}, false)}, t("n.expand")),
      h("button", {class: "btn text", type: "button", onclick: () => load({node: n.id}, true)}, t("n.only")));
    const links = [];
    if (n.kind === "officer") links.push(h("a", {href: `#/officer/${n.au2}/${encodeURIComponent(n.label)}`}, t("n.openOfficer")));
    if (n.kind === "parcel") links.push(h("a", {href: `#/parcel/${n.label}`}, t("n.openParcel")));
    if (n.kind === "auction" && n.auction_id) links.push(h("a", {href: `https://www.mle.mn/auction/detail/${n.auction_id}`, target: "_blank", rel: "noopener noreferrer"}, "mle.mn ↗"));
    info.replaceChildren(h("section", {class: "card"},
      h("h2", {text: n.kind === "signal" ? signalName(n.label) : n.label}),
      h("p", {class: "small muted", text: t("g." + n.kind)}),
      h("pre", {class: "small", style: {whiteSpace: "pre-wrap", fontFamily: "inherit"}, text: networkTip(n)}),
      actions, links.length ? h("p", null, ...links) : null));
    if (n.kind === "officer") declarationsCard(n).then(card => { if (card && state.focus === n.id) info.append(card); }).catch(() => {});
  }

  async function load(query, replace) {
    const qs = new URLSearchParams({...(area ? {au2: area} : {}), ...query});
    graphBox.replaceChildren(h("div", {class: "progress", role: "progressbar", "aria-label": t("loading")}));
    const data = await api(`/api/tool/network?${qs}`);
    if (token !== routeToken) return;
    stats.textContent = t("n.stats", {officers: num(data.counts.officer || 0), companies: num(data.counts.company || 0),
      officials: num(data.counts.official || 0), auctions: num(data.counts.auction || 0), bidders: num(data.counts.bidder || 0),
      parcels: num(data.counts.parcel || 0), edges: num(data.edges_total || 0)});
    if (data.found === false) { graphBox.replaceChildren(h("p", {class: "small muted", text: t("n.notFound")})); return; }
    merge(data, replace);
    draw();
    const hidden = data.hidden && Object.values(data.hidden)[0];
    if (hidden) info.append(h("p", {class: "small muted", text: t("n.hidden", {n: num(hidden)})}));
  }

  const search = h("form", {class: "toolbar", onsubmit: e => { e.preventDefault(); state.focus = null;
    load(input.value.trim() ? {q: input.value.trim()} : {}, true); }},
    input, h("button", {class: "btn", type: "submit"}, t("n.search")),
    h("button", {class: "btn text", type: "button", onclick: () => { input.value = ""; load({}, true); }}, t("n.overview")));
  const areaSelect = h("select", {"aria-label": t("n.area"), onchange: e => { location.hash = `#/network?area=${e.target.value}`; }},
    h("option", {value: "", selected: !area}, t("n.allAreas")),
    AREAS.areas.map(a => h("option", {value: a.au2, selected: a.au2 === area}, a.name || a.au2)));
  if (!paint(token,
    h("section", {class: "page-head"},
      h("div", null, h("h1", {text: t("n.title")}), h("p", {text: t("n.subtitle")})),
      h("a", {class: "btn text", href: "#/journalist"}, t("n.back"))),
    h("div", {class: "toolbar"}, areaSelect, stats),
    search,
    h("div", {class: "split"},
      h("section", {class: "card"}, networkLegend(NETWORK_KINDS, k => t("g." + k)), h("div", {style: {height: "8px"}}), graphBox,
        h("p", {class: "small muted", style: {marginTop: "8px"}, text: t("n.note")})),
      info))) return;
  info.replaceChildren(h("section", {class: "card"}, h("h2", {text: t("n.howTitle")}), h("p", {class: "small", text: t("n.how")})));
  await load(input.value.trim() ? {q: input.value.trim()} : {}, true);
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
  const table = h("table", {class: "decl"},
    h("thead", null, h("tr", null, h("th", {text: ""}), years.map(y => h("th", {text: String(y.year)})))),
    h("tbody", null, DECL_ROWS.map(([key, kind]) => h("tr", {class: key === "assets_change" ? "strong" : ""},
      h("th", {text: t("d." + key)}), years.map(y => h("td", {text: fmt(y[key], kind)}))))));
  const last = years[years.length - 1];
  const growth = last.assets_change != null && last.income_cumulative != null && last.assets_change > last.income_cumulative;
  return h("section", {class: "card"},
    h("h2", {text: t("d.title")}),
    h("p", {class: "small muted", text: t("d.who", {name: data.hom_name || "", position: last.position || "", org: last.organization || ""})}),
    h("div", {style: {overflowX: "auto"}}, table),
    h("p", {class: "small muted", text: t("d.unit")}),
    growth ? h("p", {class: "note warn", text: t("d.growth", {change: num(last.assets_change / 1e6, 1), income: num(last.income_cumulative / 1e6, 1)})}) : null,
    last.land_text ? h("p", {class: "small", text: t("d.land", {text: last.land_text})}) : null,
    last.investments_text ? h("p", {class: "small", text: t("d.investments", {text: last.investments_text})}) : null,
    h("p", {class: "small muted", text: t("d.note")}));
}
