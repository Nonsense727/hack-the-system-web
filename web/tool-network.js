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
// 3D view: 3d-force-graph (three.js / WebGL, MIT), pinned and loaded only when the network page opens.
const FG3D_URL = "https://cdn.jsdelivr.net/npm/3d-force-graph@1.80.1/dist/3d-force-graph.min.js";
const KIND_COLOR = {place: "#ffffff", officer: "#ff7043", official: "#b0bec5", company: "#42a5f5", parcel: "#78909c",
  signal: "#ef5350", auction: "#66bb6a", bidder: "#ba68c8", project: "#26c6da", licence: "#ffca28"};
const KIND_SIZE = {place: 14, officer: 5, company: 4, signal: 5, auction: 2.5, bidder: 2.5, official: 2, project: 2,
  licence: 2, parcel: 0.7};
let fg3dPromise = null;
function loadForceGraph() {
  if (typeof ForceGraph3D === "function") return Promise.resolve();
  fg3dPromise = fg3dPromise || new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = FG3D_URL; s.async = true; s.crossOrigin = "anonymous";
    s.onload = resolve; s.onerror = () => { fg3dPromise = null; reject(new Error("3d library")); };
    document.head.append(s);
  });
  return fg3dPromise;
}
function webglOk() {
  try { const c = document.createElement("canvas"); return !!(c.getContext("webgl2") || c.getContext("webgl")); } catch { return false; }
}
function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, ch => ({"&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"}[ch]));
}
function edgeTipText(e) {
  return `${t("n.edge." + e.kind) || e.kind}\n${e.basis === "name" ? t("g.edgeName") : e.basis === "spatial" ? t("n.edgeSpatial") : t("g.edgeKey")}` +
    `${e.weight > 1 ? "\n" + t("n.weight", {n: num(e.weight)}) : ""}\n${t("g.source", {source: e.source_dataset})}`;
}
function legend3d() {
  const wrap = h("div", {class: "legend"});
  for (const kind of NETWORK_KINDS) wrap.append(h("span", null, h("i", {style: {background: KIND_COLOR[kind], borderRadius: "50%"}}), t("g." + kind)));
  for (const [color, key] of [["#9fb3c8", "g.edgeKey"], ["#ffb74d", "g.edgeName"], ["#ce93d8", "n.edge.companion"]]) {
    wrap.append(h("span", null, h("i", {style: {background: color, height: "3px", width: "16px"}}), t(key)));
  }
  return wrap;
}
let fg3d = null;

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
  const legendBox = h("div");
  const status = h("p", {class: "small muted", style: {minHeight: "1.2em"}});
  let mode = store.get("gazar-net-mode", webglOk() ? "3d" : "2d");
  const info = h("div", {class: "stack"});
  const stats = h("p", {class: "small muted"});
  const input = h("input", {type: "search", placeholder: t("n.searchHint"), "aria-label": t("n.search"), value: params.get("q") || ""});

  function merge(data, replace) {
    if (replace) { state.nodes.clear(); state.edges.clear(); state.zoomed = false; }
    for (const n of data.nodes || []) state.nodes.set(n.id, {...(state.nodes.get(n.id) || {}), ...n});
    for (const e of data.edges || []) state.edges.set(`${e.source}|${e.target}|${e.kind}`, e);
    if (state.nodes.size > NETWORK_CAP) {
      const keep = new Set([...state.nodes.keys()].slice(-NETWORK_CAP));
      if (state.focus) keep.add(state.focus);
      for (const id of [...state.nodes.keys()]) if (!keep.has(id)) state.nodes.delete(id);
    }
    for (const [k, e] of [...state.edges]) if (!state.nodes.has(e.source) || !state.nodes.has(e.target)) state.edges.delete(k);
  }

  async function draw3d(data) {
    try { await loadForceGraph(); } catch { mode = "2d"; status.textContent = t("n.no3d"); return draw(); }
    if (token !== routeToken) return;
    let host = graphBox.querySelector(".graph3d");
    if (!host || !fg3d) {
      if (fg3d && fg3d._destructor) fg3d._destructor();
      host = h("div", {class: "graph3d"});
      graphBox.replaceChildren(host);
      try { fg3d = new ForceGraph3D(host); } catch { fg3d = ForceGraph3D()(host); }
      fg3d.width(host.clientWidth || 800).height(600).backgroundColor("#0e1216").showNavInfo(false)
        .nodeId("id").nodeOpacity(0.95).nodeResolution(14)
        .nodeVal(n => (KIND_SIZE[n.kind] || 1) * (1 + Math.log1p(n.degree || 1) / 2))
        .nodeColor(n => n.id === state.focus ? "#fff59d" : (KIND_COLOR[n.kind] || "#90a4ae"))
        .nodeLabel(n => `<div class="fg-tip">${escapeHtml(networkTip(n)).replace(/\n/g, "<br>")}</div>`)
        .linkColor(l => l.basis === "name" ? "#ffb74d" : l.kind === "companion" ? "#ce93d8" : "#9fb3c8")
        .linkOpacity(0.45)
        .linkWidth(l => l.basis === "name" ? 0.3 : Math.min(2.5, 0.4 + Math.log1p(l.weight || 1) * 0.5))
        .linkDirectionalParticles(l => ["companion", "won", "decided_for"].includes(l.kind) ? 2 : 0)
        .linkDirectionalParticleWidth(1.6)
        .linkLabel(l => `<div class="fg-tip">${escapeHtml(edgeTipText(l)).replace(/\n/g, "<br>")}</div>`)
        .cooldownTicks(200)
        .onEngineStop(() => { if (!state.zoomed && fg3d) { state.zoomed = true; fg3d.zoomToFit(700, 40); } })
        .onNodeClick(n => {
          const r = 1 + 90 / Math.max(1, Math.hypot(n.x || 0, n.y || 0, n.z || 0));
          fg3d.cameraPosition({x: (n.x || 0) * r, y: (n.y || 0) * r, z: (n.z || 0) * r}, n, 900);
          select(n);
        });
      fg3d.d3Force("charge").strength(-110);
      fg3d.d3Force("link").distance(l => l.basis === "name" ? 80 : 50);
      window.addEventListener("resize", () => { if (fg3d && host.isConnected) fg3d.width(host.clientWidth); });
      const layer = h("div", {class: "fg-labels"});
      host.append(layer);
      const tick = () => {
        if (!host.isConnected || !fg3d) return;
        for (const el of layer.children) {
          const n = el._node;
          if (n.x == null) continue;
          const c = fg3d.graph2ScreenCoords(n.x, n.y, n.z);
          el.style.transform = `translate(${Math.round(c.x)}px, ${Math.round(c.y)}px)`;
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }
    fg3d.graphData({nodes: data.nodes, links: data.edges.map(e => ({...e}))});
    // Labels for the hubs (places, officers, companies, signals, auctions), most connected first, plus the focus.
    const layer = graphBox.querySelector(".fg-labels");
    const labelled = data.nodes.filter(n => n.id === state.focus || ["place", "officer", "company", "signal"].includes(n.kind))
      .sort((a, b) => (b.id === state.focus) - (a.id === state.focus) || (b.kind === "place") - (a.kind === "place") ||
        (b.degree || 0) - (a.degree || 0)).slice(0, 18);
    layer.replaceChildren(...labelled.map(n => {
      const el = h("span", {class: "fg-label" + (n.kind === "place" ? " big" : ""), text: networkLabel(n)});
      el._node = n;
      return el;
    }));
  }

  function draw() {
    const data = {nodes: [...state.nodes.values()], edges: [...state.edges.values()]};
    if (!data.nodes.length) { graphBox.replaceChildren(h("p", {class: "small muted", text: t("g.empty")})); return; }
    legendBox.replaceChildren(mode === "3d" ? legend3d() : networkLegend(NETWORK_KINDS, k => t("g." + k)));
    if (mode === "3d") return draw3d(data);
    if (fg3d && fg3d._destructor) { fg3d._destructor(); fg3d = null; }
    drawNetwork(graphBox, data, {
      title: t("n.title"), label: networkLabel, tip: networkTip,
      edgeTip: e => `${t("n.edge." + e.kind) || e.kind}\n${e.basis === "name" ? t("g.edgeName") : e.basis === "spatial" ? t("n.edgeSpatial") : t("g.edgeKey")}` +
        `${e.weight > 1 ? "\n" + t("n.weight", {n: num(e.weight)}) : ""}\n${t("g.source", {source: e.source_dataset})}`,
      onOpen: n => select(n),
    });
  }

  function select(n) {
    state.focus = n.id;
    if (fg3d && mode === "3d") fg3d.nodeColor(fg3d.nodeColor());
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
    status.textContent = t("loading");
    if (mode !== "3d" || !fg3d) graphBox.replaceChildren(h("div", {class: "progress", role: "progressbar", "aria-label": t("loading")}));
    const data = await api(`/api/tool/network?${qs}`);
    status.textContent = "";
    if (token !== routeToken) return;
    stats.textContent = t("n.stats", {officers: num(data.counts.officer || 0), companies: num(data.counts.company || 0),
      officials: num(data.counts.official || 0), auctions: num(data.counts.auction || 0), bidders: num(data.counts.bidder || 0),
      parcels: num(data.counts.parcel || 0), edges: num(data.edges_total || 0)});
    if (data.found === false) { status.textContent = t("n.notFound"); return; }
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
      h("section", {class: "card"}, h("div", {class: "toolbar"}, legendBox,
          h("button", {class: "btn text", type: "button", onclick: () => { mode = mode === "3d" ? "2d" : "3d";
            store.set("gazar-net-mode", mode); if (fg3d && fg3d._destructor) { fg3d._destructor(); fg3d = null; } draw(); }},
            t("n.toggle"))), status, graphBox,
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
