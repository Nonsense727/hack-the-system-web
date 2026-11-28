"use strict";
// Journalist tab, everything in one place (data from the dashboard API, rendered in the tool's style):
// #/findings              key findings from the final data (/api/tool/findings)
// #/risk?period=YYYY      national ranking of soums/districts (/api/period, /api/catalog)
// #/soum/<au2>?period=    one soum: explanation, signals, checks + drafted information requests, auctions, officers
// Uses helpers from tool.js (h, t, api, paint, num, signalName, card).

let CATALOG = null;
async function catalog() { CATALOG = CATALOG || await api("/api/catalog"); return CATALOG; }
function placeOf(code) { const p = (CATALOG && CATALOG.places[code]) || {}; return {name: p.name || code, province: p.province || ""}; }
function soumHref(code, period) { return `#/soum/${code}?period=${period}`; }
function md(text) {
  // Minimal **bold** support for the precomputed Mongolian explanations; everything else stays text.
  const out = h("span");
  String(text || "").split(/(\*\*[^*]+\*\*)/).forEach(part => out.append(part.startsWith("**") ? h("strong", {text: part.slice(2, -2)}) : part));
  return out;
}
function strength(z) {
  const level = z >= 5 ? "very" : z >= 3 ? "strong" : z >= 2 ? "medium" : "weak";
  return h("span", {class: "badge plain" + (z >= 3 ? " primary" : ""), text: t("r.strength." + level)});
}
function journalistNav(active) {
  const item = (href, key) => h("a", {class: "btn" + (active === key ? "" : " text"), href}, t("r.nav." + key));
  return h("div", {class: "toolbar"}, item("#/findings", "findings"), item("#/signals", "signals"), item("#/risk", "risk"), item("#/journalist", "pilot"), item("#/network", "network"));
}

async function findingsPage(token) {
  await catalog();
  const f = await api("/api/tool/findings");
  const all = await api(`/api/period?period=${f.year}&view=published`).catch(() => []);
  const provinces = typeof provinceSummary === "function" ? provinceSummary(all, placeOf) : [];
  const rows = f.rows || {};
  const stat = (label, value) => h("div", {class: "stat"}, h("strong", {text: num(value)}), h("span", {class: "small muted", text: label}));
  const kpis = h("div", {class: "kpis"}, stat(t("r.f.soums"), Object.keys(CATALOG.places).length), stat(t("r.f.signals"), rows.signals || 0),
    stat(t("r.f.details"), rows.parcel_details || 0), stat(t("r.f.cadastre"), rows.cadastre_parcels || 0),
    stat(t("r.f.auctions"), rows.auctions || 0), stat(t("r.f.declarants"), f.declarants || 0));
  const charts = typeof findingsCharts === "function" ? findingsCharts(f, provinces) : [];
  const cards = [
    h("section", {class: "card"}, h("h2", {text: t("r.f.top", {year: f.year})}),
      table2([t("r.c.rank"), t("r.c.place"), t("r.c.score"), t("r.c.signals")], f.top_risk.map((r, i) => [i + 1,
        h("a", {href: soumHref(r.au2, f.year)}, `${r.au2_name} (${r.au1_name})`), num(r.risk, 1), r.signals.map(signalName).join(", ")]))),
    h("section", {class: "card"}, h("h2", {text: t("r.f.ub", {year: f.year})}),
      table2([t("r.c.place"), t("r.c.rankNational"), t("r.c.score"), t("r.c.nsignals")], f.ub.map(r => [
        h("a", {href: soumHref(r.au2, f.year)}, r.au2_name), `${num(r.rank)}`, num(r.risk, 1), num(r.n_signals)]))),
    h("section", {class: "card"}, h("h2", {text: t("r.f.auctions")}), h("p", {class: "small muted", text: t("r.f.auctionsNote")}),
      table2([t("r.c.signal"), t("r.c.place"), t("r.c.year"), t("r.c.share"), t("r.c.peers")], f.auction_signals.map(r => [
        signalName(r.signal_id), h("a", {href: soumHref(r.au2, r.period)}, `${r.au2_name} (${r.au1_name})`), r.period,
        num(r.value * 100) + "%", num(r.baseline * 100) + "%"]))),
    f.companions ? h("section", {class: "card"}, h("h2", {text: t("r.f.companions")}), h("p", {class: "small muted", text: t("n.bidderNote")}),
      table2([t("r.c.pair"), t("r.c.together"), t("r.c.alone"), t("r.c.soums"), t("r.c.value")], f.companions.map(r => [
        h("a", {href: `#/network?id=${encodeURIComponent("bidder:" + r.winner_entity)}`}, `№${r.winner_entity} ← №${r.companion_entity}`),
        num(r.together), num(r.cover_auctions), num(r.soums), num((r.start_value_mnt || 0) / 1e6, 1)]))) : null,
    h("section", {class: "card"}, h("h2", {text: t("r.f.officers")}),
      table2([t("r.c.place"), t("r.c.officer"), t("r.c.decisions"), t("r.c.dims")], f.officers.flatMap(r => r.officers.slice(0, 1).map(o => [
        h("a", {href: soumHref(r.au2, r.period)}, r.au2_name), o.name, num(o.n), o.dims.map(d => t("r.dim." + d)).join(", ")])))),
    f.declarations ? h("section", {class: "card"}, h("h2", {text: t("r.f.declarations")}), h("p", {class: "small muted", text: t("r.f.declNote")}),
      table2([t("r.c.officer"), t("r.c.position"), t("r.c.year"), t("r.c.assetsChange"), t("r.c.income")], f.declarations.slice(0, 12).map(r => [
        r.au2 ? h("a", {href: `#/network?id=${encodeURIComponent(`officer:${r.au2}:${r.officer_key}`)}`}, r.officer_key) : r.officer_key,
        r.position || "—", r.year, num((r.assets_change || 0) / 1e6, 1), num((r.income_cumulative || 0) / 1e6, 1)]))) : null,
  ];
  paint(token, h("section", {class: "page-head"}, h("div", null, h("h1", {text: t("r.f.title")}), h("p", {text: t("r.f.subtitle")}))),
    journalistNav("findings"), kpis, h("div", {class: "chart-grid"}, charts),
    h("h2", {class: "section-title", text: t("r.d.tables")}), h("div", {class: "table-grid"}, cards),
    h("p", {class: "small muted", text: t("disclaimerLong")}));
}

function table2(headers, rows) {
  return h("div", {class: "table-wrap"}, h("table", {class: "linked"},
    h("thead", null, h("tr", null, headers.map(x => h("th", {text: x})))),
    h("tbody", null, rows.map(r => h("tr", null, r.map(c => h("td", null, c)))))));
}

async function riskPage(token, params) {
  const cat = await catalog();
  const years = cat.periods.filter(p => /^\d{4}$/.test(p));
  const period = years.includes(params.get("period")) ? params.get("period") : years[years.length - 1];
  const rows = await api(`/api/period?period=${period}&view=published`);
  const q = (params.get("q") || "").trim().toLowerCase();
  const filtered = rows.filter(r => !q || `${placeOf(r.au2).name} ${placeOf(r.au2).province}`.toLowerCase().includes(q));
  const select = h("select", {"aria-label": t("r.year"), onchange: e => { location.hash = `#/risk?period=${e.target.value}`; }},
    years.map(y => h("option", {value: y, selected: y === period}, y)));
  const input = h("input", {type: "search", placeholder: t("r.searchPlace"), value: params.get("q") || ""});
  const form = h("form", {class: "toolbar", onsubmit: e => { e.preventDefault(); location.hash = `#/risk?period=${period}&q=${encodeURIComponent(input.value)}`; }},
    h("label", null, t("r.year"), " ", select), input, h("button", {class: "btn", type: "submit"}, t("n.search")));
  paint(token, h("section", {class: "page-head"}, h("div", null, h("h1", {text: t("r.title")}), h("p", {text: t("r.subtitle")}))),
    journalistNav("risk"), form,
    h("section", {class: "card"}, h("p", {class: "small muted", text: t("r.count", {n: num(filtered.length), year: period})}),
      table2([t("r.c.rank"), t("r.c.place"), t("r.c.province"), t("r.c.score"), t("r.c.stable")], filtered.slice(0, 150).map(r => [
        num(rows.indexOf(r) + 1), h("a", {href: soumHref(r.au2, period)}, placeOf(r.au2).name), placeOf(r.au2).province,
        num(r.risk, 1), r.stability ? (r.stability.robust ? t("r.stableYes") : t("r.stableNo")) : "—"]))));
}

async function soumPage(token, au2, params) {
  await catalog();
  const period = /^\d{4}$/.test(params.get("period") || "") ? params.get("period") : CATALOG.periods.filter(p => /^\d{4}$/.test(p)).pop();
  const place = placeOf(au2);
  const [detail, checks, auctions, officers] = await Promise.all([
    api(`/api/detail?period=${period}&au2=${au2}&view=published`).catch(() => null),
    api(`/api/checks?period=${period}&au2=${au2}`).catch(() => []),
    api(`/api/auctions?au2=${au2}`).catch(() => null),
    api(`/api/officers?au2=${au2}`).catch(() => null)]);
  const ex = detail && detail.explanation;
  const signals = (detail && detail.signals || []).filter(s => s.sentence);
  const sections = [];
  sections.push(h("section", {class: "card"},
    h("h2", {text: ex && ex.headline ? ex.headline : `${place.name} (${place.province}), ${period}`}),
    detail ? h("p", null, h("span", {class: "badge primary plain", text: `${t("r.c.score")} ${num(detail.risk, 1)}`}), " ",
      detail.stability ? h("span", {class: "badge plain", text: detail.stability.robust ? t("r.stableYes") : t("r.stableNo")}) : null) : null,
    ex && ex.bullets && ex.bullets.length ? h("ul", {class: "list"}, ex.bullets.map(b => h("li", null, md(b)))) : h("p", {class: "small muted", text: t("r.noSignals")})));
  if (signals.length) sections.push(h("section", {class: "card"}, h("h2", {text: t("r.signals")}),
    h("div", {class: "stack"}, signals.map(s => h("div", {class: "signal-row"},
      h("p", null, h("strong", {text: s.published_name || signalName(s.id)}), " ", strength(s.zscore || 0), " ",
        h("span", {class: "small muted", text: s.period || ""})),
      h("p", {text: s.sentence}), s.caveat ? h("p", {class: "small muted", text: s.caveat}) : null)))));
  if (checks.length) sections.push(h("section", {class: "card"}, h("h2", {text: t("r.checks")}), h("p", {class: "small muted", text: t("r.checksNote")}),
    h("div", {class: "stack"}, checks.map(c => h("details", {class: "check"},
      h("summary", null, h("span", {class: "badge plain" + (c.mode === "auto" ? " primary" : ""), text: t("r.mode." + c.mode)}), " ", c.title),
      c.result_text ? h("p", {text: c.result_text}) : null,
      c.request_md ? h("div", null, h("pre", {class: "request", text: c.request_md}),
        h("button", {class: "btn text", type: "button", onclick: e => { navigator.clipboard?.writeText(c.request_md); e.target.textContent = t("r.copied"); }}, t("r.copy"))) : null)))));
  if (auctions && auctions.years && auctions.years.some(y => y.with_participants > 0)) {
    sections.push(h("section", {class: "card"}, h("h2", {text: t("r.auctions")}),
      table2([t("r.c.year"), t("r.c.withPart"), t("r.c.single"), t("r.c.ghost"), t("r.c.cover"), t("r.c.uplift")],
        auctions.years.filter(y => y.with_participants > 0).map(y => [y.year, num(y.with_participants), num(y.single_participant),
          y.multi_bid ? num(y.ghost_bidders) : "—", y.won ? num(y.cover_bidder) : "—", y.median_uplift != null ? "×" + num(y.median_uplift, 2) : "—"])),
      auctions.pairs && auctions.pairs.length ? table2([t("r.c.pair"), t("r.c.together"), t("r.c.alone"), t("r.c.value")], auctions.pairs.map(p => [
        h("a", {href: `#/network?id=${encodeURIComponent("bidder:" + p.winner_entity)}`}, `№${p.winner_entity} ← №${p.companion_entity}`),
        num(p.together), num(p.cover_auctions), num((p.start_value_mnt || 0) / 1e6, 1)])) : null,
      h("p", {class: "small muted", text: t("n.bidderNote")})));
  }
  if (officers && officers.officers && officers.officers.length) {
    const pilot = ["01110", "04322"].includes(au2);
    sections.push(h("section", {class: "card"}, h("h2", {text: t("r.officers")}),
      table2([t("r.c.officer"), t("r.c.decisions"), t("r.c.flagged"), t("r.c.companies")], officers.officers.slice(0, 12).map(o => [
        pilot ? h("a", {href: `#/network?id=${encodeURIComponent(`officer:${au2}:${o.officer}`)}`}, o.officer) : o.officer,
        num(o.parcels), o.flagged_share != null ? num(o.flagged_share * 100) + "%" : "—",
        (o.companies || []).slice(0, 3).map(c => c.name).filter(Boolean).join(", ") || "—"]))));
  }
  paint(token, h("section", {class: "page-head"}, h("div", null, h("h1", {text: `${place.name}`}), h("p", {text: `${place.province} · ${period}`})),
    h("a", {class: "btn text", href: `#/risk?period=${period}`}, t("r.back"))), journalistNav("risk"), h("div", {class: "stack"}, sections,
    h("p", {class: "small muted", text: t("disclaimerLong")})));
}

// #/signals — the 22 risk signals: what each one detects, its source, how often it fired and where it was strongest.
const SIGNAL_GROUPS = [
  ["egazar", ["S1_allocation_spike", "S2_pre_election", "S3_protected_zone", "S5_non_auction_share", "S6_unregistered_dispute",
              "S7a_split", "S7b_purpose_mismatch", "S9_oversize_batch", "S10a_plan_conflict", "S12_new_cluster",
              "S13_purpose_upgrade", "S14_decision_before_app", "S16_noncompetitive", "S17_officer_pattern"]],
  ["mle", ["S18a_single_participant", "S18b_ghost_bidders", "S18c_cover_bidder"]],
  ["invest", ["S4_parcel_before_project", "S8a_risky_contractor", "S8b_contractor_concentration"]],
  ["licence", ["S11a_licence_protected", "S11b_licence_holder"]],
];
async function signalsPage(token) {
  await catalog();
  // Own URL so a browser that cached the findings response from before this page existed still gets the catalog.
  const f = await api("/api/tool/findings?v=signals");
  const byId = Object.fromEntries((f.signal_catalog || []).map(r => [r.signal_id, r]));
  const code = id => id.split("_")[0];
  const order = SIGNAL_GROUPS.flatMap(g => g[1]).filter(id => byId[id]);
  const chart = typeof chartCard === "function" ? chartCard(t("r.s.chart"), t("r.s.chartNote"), 560,
    hbar(order.map(id => `${code(id)} ${t("r.s.n." + code(id))}`), [{name: t("r.s.strongSoums"), data: order.map(id => byId[id].strong_soums || 0),
      color: cssVar("--primary")}], {labelWidth: 230, labels: p => p.value}),
    p => { const id = order[order.length - 1 - p.dataIndex]; document.getElementById("sig-" + id)?.scrollIntoView({behavior: "smooth", block: "center"}); }) : null;
  const groups = SIGNAL_GROUPS.map(([key, ids]) => h("section", {class: "card"},
    h("h2", {text: t("r.s.g." + key)}),
    table2([t("r.s.c.code"), t("r.s.c.signal"), t("r.s.c.values"), t("r.s.strong"), t("r.s.c.soums"), t("r.s.c.top")], ids.map(id => {
      const r = byId[id] || {};
      return [h("span", {class: "badge plain primary", id: "sig-" + id, text: code(id)}),
        h("div", null, h("strong", {text: t("r.s.n." + code(id))}), h("p", {class: "small muted", text: t("r.s.d." + code(id))})),
        num(r.n || 0), num(r.strong || 0), num(r.soums || 0),
        r.top_au2 ? h("a", {href: soumHref(r.top_au2, r.top_period)}, `${r.top_name || r.top_au2}, ${r.top_period}`) : "—"];
    }))));
  paint(token, h("section", {class: "page-head"}, h("div", null, h("h1", {text: t("r.s.title")}), h("p", {text: t("r.s.subtitle")}))),
    journalistNav("signals"), h("div", {class: "stack"}, chart, groups,
      h("p", {class: "small muted", text: t("r.s.s15")}), h("p", {class: "small muted", text: t("disclaimerLong")})));
}
