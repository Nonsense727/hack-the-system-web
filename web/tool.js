"use strict";
// Land tool (tool.html): citizen parcel lookup and city-wide check of land given to citizens (every Ulaanbaatar
// district), and the journalist risk index for the pilot areas.
// Data: /api/tool/* (server/tool.py) and /api/live (egazar, one record). UI text: web/i18n/mn.json (tool.*).

const MN = JSON.parse(document.getElementById("mn-messages").textContent);
const COMPONENTS = ["election", "protected", "plan", "cluster", "project", "procedure"];
const SINCE_OPTIONS = ["2012", "2016", "2020", "2024"];
const view = document.getElementById("view");
const tooltip = document.getElementById("tooltip");
let AREAS = null;
let routeToken = 0;
let maps = [];

// ------------------------------------------------------------------------------------------- helpers
function t(key, values = {}) {
  const text = MN["tool." + key] ?? MN[key] ?? key;
  return text.replace(/\{(\w+)\}/g, (_, name) => values[name] ?? "");
}
const numberFormats = [0, 1, 2].map(digits => new Intl.NumberFormat("en-US", {maximumFractionDigits: digits}));
function num(value, digits = 0) {
  if (!Number.isFinite(value)) return t("value.missing");
  return numberFormats[digits].formatToParts(value).map(p => p.type === "group" ? " " : p.value).join("");
}
function share(value, digits = 0) {
  return Number.isFinite(value) ? num(value * 100, digits) + "%" : t("value.missing");
}
function h(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value == null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else if (key === "style" && typeof value === "object") Object.assign(node.style, value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}
const ICON = {
  search: "M9.5 3a6.5 6.5 0 0 1 5.16 10.45l5.2 5.2-1.42 1.41-5.19-5.2A6.5 6.5 0 1 1 9.5 3Zm0 2a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9Z",
  back: "M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2Z",
  person: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm0 2c-4.42 0-8 2.24-8 5v1h16v-1c0-2.76-3.58-5-8-5Z",
  news: "M4 4h13v4h3v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4Zm2 2v12h11V6H6Zm2 2h7v3H8V8Zm0 5h7v1.5H8V13Zm0 3h5v1.5H8V16Z",
  open: "M14 3h7v7h-2V6.41l-9.29 9.3-1.42-1.42L17.59 5H14V3ZM5 5h6v2H5v12h12v-6h2v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z",
  download: "M5 20h14v-2H5v2Zm7-3 5-5-1.41-1.41L13 13.17V4h-2v9.17l-2.59-2.58L7 12l5 5Z",
  copy: "M16 1H4a2 2 0 0 0-2 2v14h2V3h12V1Zm3 4H8a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h11a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2Zm0 16H8V7h11v14Z",
};
function svgIcon(path) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
  p.setAttribute("d", path);
  svg.append(p);
  return svg;
}
const store = {
  get(key, fallback) { try { return localStorage.getItem(key) ?? fallback; } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { /* private mode: keep in memory only */ } },
};
const cache = new Map();
function api(path) {
  if (!cache.has(path)) {
    const request = fetch(path, {headers: {Accept: "application/json"}}).then(async response => {
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw Object.assign(new Error(body.error || t("error")), {status: response.status});
      return body;
    });
    cache.set(path, request);
    request.catch(() => cache.delete(path));
  }
  return cache.get(path);
}
function areaCode() {
  const saved = store.get("gazar-area", "04322");
  return AREAS && AREAS.areas.some(a => a.au2 === saved) ? saved : (AREAS ? AREAS.areas[0].au2 : saved);
}
function areaInfo(code) { return AREAS.areas.find(a => a.au2 === code) || AREAS.areas[0]; }
function signalName(id) { return MN["ui.signal." + String(id).split("_")[0]] || id; }
function dateText(raw) { return raw ? String(raw).slice(0, 10) : t("value.missing"); }
function cssVar(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
function paint(token, ...nodes) {
  if (token !== routeToken) return false;
  view.replaceChildren(...nodes.flat().filter(node => node != null && node !== false));
  return true;
}
function back(href) { return h("a", {class: "back", href}, svgIcon(ICON.back), t("back")); }
function card(title, ...children) { return h("section", {class: "card"}, title ? h("h2", {text: title}) : null, children); }
function kv(pairs) {
  return h("dl", {class: "kv"}, pairs.filter(([, v]) => v != null && v !== "").map(([k, v]) => [h("dt", {text: k}), h("dd", null, v)]));
}
function statusBadge(cls, text) { return h("span", {class: `badge status-${cls}`}, text || t("status." + cls)); }
function areaSwitch(onChange) {
  const current = areaCode();
  return h("div", {class: "segmented", role: "group", "aria-label": t("area.label")},
    AREAS.areas.map(a => h("button", {type: "button", "aria-pressed": String(a.au2 === current),
      onclick: () => { store.set("gazar-area", a.au2); onChange(a.au2); }}, a.name)));
}
// The citizen view covers every Ulaanbaatar district; the journalist view keeps the pilot areas (AREAS.areas).
function citizenAreas() { return AREAS.citizen_areas && AREAS.citizen_areas.length ? AREAS.citizen_areas : AREAS.areas; }
function citizenCode() {
  const list = citizenAreas(), saved = store.get("gazar-citizen-area", "01110");
  return list.some(a => a.au2 === saved) ? saved : list[0].au2;
}
function pressedChip(code, current, label, count, onclick) {
  return h("button", {type: "button", class: "chip", "aria-pressed": String(code === current), onclick,
    style: code === current ? {background: "var(--secondary-container)", color: "var(--on-secondary-container)"} : null},
    label, count == null ? null : h("span", {class: "num", text: num(count)}));
}
function citizenSwitch(onChange) {
  const current = citizenCode();
  return h("div", {class: "chips", role: "group", "aria-label": t("area.label")},
    citizenAreas().map(a => pressedChip(a.au2, current, a.name, null, () => { store.set("gazar-citizen-area", a.au2); onChange(a.au2); })));
}
function downloadCsv(name, rows) {
  if (!rows.length) return;
  const columns = Object.keys(rows[0]);
  const quote = v => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const text = [columns.join(","), ...rows.map(r => columns.map(c => quote(Array.isArray(r[c]) ? r[c].join(" ") : r[c])).join(","))].join("\n");
  const link = h("a", {href: URL.createObjectURL(new Blob(["﻿" + text], {type: "text/csv"})), download: name});
  document.body.append(link);
  link.click();
  setTimeout(() => { URL.revokeObjectURL(link.href); link.remove(); }, 1000);
}

// ------------------------------------------------------------------------------------------- maps
function clearMaps() { maps.forEach(m => m.remove()); maps = []; }
function baseMap(element) {
  const map = L.map(element, {scrollWheelZoom: false, attributionControl: true});
  map.attributionControl.setPrefix(false);
  L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
    maxZoom: 19, attribution: '<a href="https://www.openstreetmap.org/copyright">© OpenStreetMap</a>'}).addTo(map);
  maps.push(map);
  return map;
}
function rampColor(score) {
  if (score == null) return cssVar("--ramp-none");
  return cssVar("--ramp-" + Math.min(5, Math.floor(score / 20) + 1));
}

// ------------------------------------------------------------------------------------------- router
function markNav(section) {
  document.querySelectorAll("[data-nav]").forEach(a => {
    if (a.dataset.nav === section) a.setAttribute("aria-current", "page"); else a.removeAttribute("aria-current");
  });
}
async function route() {
  const token = ++routeToken;
  const [path, query] = location.hash.replace(/^#\/?/, "").split("?");
  const parts = path.split("/").filter(Boolean).map(decodeURIComponent);
  const params = new URLSearchParams(query || "");
  const section = {citizen: "citizen", parcel: "citizen", officer: "citizen", point: "citizen", mine: "citizen", hom: "citizen",
    journalist: "journalist", unit: "journalist", network: "journalist", findings: "journalist", risk: "journalist", signals: "journalist",
    soum: "journalist"}[parts[0]];
  markNav(section);
  clearMaps();
  tooltip.hidden = true;
  view.replaceChildren(h("div", {class: "progress", role: "progressbar", "aria-label": t("loading")}));
  try {
    if (!AREAS) {
      AREAS = await api("/api/tool/areas");
      document.getElementById("data-date").textContent = t("updated", {date: dateText(AREAS.generated_at)});
    }
    if (parts[0] === "citizen") return citizenPage(token);
    if (parts[0] === "parcel" && parts[1]) return await parcelPage(token, parts[1]);
    if (parts[0] === "point" && parts[1]) return await pointPage(token, parts[1]);
    if (parts[0] === "mine") return minePage(token);
    if (parts[0] === "officer" && parts[2]) return await officerPage(token, parts[1], parts[2]);
    if (parts[0] === "hom" && parts[2]) return await homPage(token, parts[1], parts[2]);
    if (parts[0] === "journalist") return await journalistPage(token, params);
    if (parts[0] === "unit" && parts[2]) return await unitPage(token, parts[1], parts[2], params);
    if (parts[0] === "network") return await networkPage(token, params);
    if (parts[0] === "findings") return await findingsPage(token);
    if (parts[0] === "signals") return await signalsPage(token);
    if (parts[0] === "risk") return await riskPage(token, params);
    if (parts[0] === "soum" && parts[1]) return await soumPage(token, parts[1], params);
    return homePage(token);
  } catch (error) {
    paint(token, h("div", {class: "note warn", role: "alert"}, error.message || t("error")));
  }
}

// ------------------------------------------------------------------------------------------- home
function homePage(token) {
  const tile = (href, icon, title, text) => h("a", {class: "home-card", href},
    h("span", {class: "icon"}, svgIcon(icon)), h("h2", {text: title}), h("p", {text: text}), h("span", {class: "go", text: title + " →"}));
  paint(token,
    h("section", {class: "page-head"}, h("div", null, h("h1", {text: t("title")}), h("p", {text: t("tagline")}))),
    h("div", {class: "home-cards"},
      tile("#/citizen", ICON.person, t("nav.citizen"), t("home.citizen.text")),
      tile("#/findings", ICON.news, t("nav.journalist"), t("home.journalist.text"))),
    h("p", {class: "small muted", text: t("home.areas")}));
}

// ------------------------------------------------------------------------------------------- citizen
function citizenPage(token) {
  const area = citizenAreas().find(a => a.au2 === citizenCode());
  const input = h("input", {id: "parcel-id", inputmode: "numeric", autocomplete: "off", spellcheck: "false",
    placeholder: area.examples[0]?.parcel_id || ""});
  const problem = h("p", {class: "small", role: "alert", hidden: true, style: {color: "var(--error)"}});
  const form = h("form", {class: "search-row", onsubmit: event => {
    event.preventDefault();
    const value = input.value.replace(/\s+/g, "");
    if (!/^\d{4,20}$/.test(value)) { problem.textContent = t("search.bad"); problem.hidden = false; return; }
    location.hash = "#/parcel/" + value;
  }}, h("div", {class: "field"}, h("label", {for: "parcel-id", text: t("search.label")}), input),
  h("button", {class: "btn filled big", type: "submit"}, svgIcon(ICON.search), t("search.button")));
  const examples = h("div", {class: "chips"}, area.examples.map(ex =>
    h("a", {class: "chip", href: "#/parcel/" + ex.parcel_id}, h("span", {class: "num", text: ex.parcel_id}), t("example." + ex.kind))));
  const coordInput = h("input", {id: "coord", inputmode: "decimal", autocomplete: "off", spellcheck: "false",
    placeholder: "47.9176, 106.9822"});
  const coordProblem = h("p", {class: "small", role: "alert", hidden: true, style: {color: "var(--error)"}});
  const coordForm = h("form", {class: "search-row", onsubmit: event => {
    event.preventDefault();
    const c = parseCoordinate(coordInput.value);
    if (!c) { coordProblem.textContent = t("search.coordBad"); coordProblem.hidden = false; return; }
    location.hash = `#/point/${c.lat},${c.lon}`;
  }}, h("div", {class: "field"}, h("label", {for: "coord", text: t("search.coordLabel")}), coordInput),
  h("button", {class: "btn filled big", type: "submit"}, svgIcon(ICON.search), t("search.button")));
  form.querySelector("button").className = "btn tonal big";
  paint(token,
    h("section", {class: "page-head"},
      h("div", null, h("h1", {text: t("nav.citizen")}), h("p", {text: t("home.citizen.text")})),
      h("a", {class: "btn outlined", href: "#/mine"}, t("search.mine"))),
    h("section", {class: "card stack", style: {marginBottom: "16px"}}, coordForm, coordProblem,
      h("p", {class: "small muted", text: t("search.coordHint")})),
    h("section", {class: "card stack"}, h("h2", {text: t("search.byNumber")}), citizenSwitch(() => route()), form, problem,
      h("div", {class: "stack", style: {gap: "8px"}}, h("h3", {text: t("search.examples")}), examples),
      h("p", {class: "small muted", text: t("area.stats", {current: num(area.current_parcels), crawled: num(area.crawled_parcels),
        officers: num(area.officers)})})));
  citizenSection().then(node => {
    if (token === routeToken) view.insertBefore(node, view.children[1] || null);
  }).catch(() => {});
}

function detailPairs(d, company) {
  return [
    [t("field.appType"), d.app_type],
    [t("field.appNo"), d.app_no ? h("span", {class: "num", text: d.app_no}) : null],
    [t("field.appRegistered"), d.app_registered ? dateText(d.app_registered) : null],
    [t("field.progress"), d.app_status ? h("span", null, statusBadge(d.status_class || "unknown"), " ", d.app_status,
      d.app_status_date ? ` (${dateText(d.app_status_date)})` : "") : null],
    [t("field.decision"), d.decision_no || d.decision_date ? t("value.decision", {no: d.decision_no || "—", date: dateText(d.decision_date)}) : null],
    [t("field.days"), Number.isFinite(d.days_decision_after_app) ? h("span", null, t("value.days", {n: num(d.days_decision_after_app)}),
      d.decided_before_app ? [" ", h("span", {class: "badge warn", text: t("badge.beforeApp")})] : null) : null],
    [t("field.right"), d.right_type],
    [t("field.owner"), d.owner_is_entity == null ? null : d.owner_is_entity ? (company || t("value.entity")) : t("value.citizen")],
    [t("field.price"), Number.isFinite(d.auction_start_price) ? t("value.mnt", {n: num(d.auction_start_price)}) : null],
    [t("field.plans"), Number.isFinite(d.plans_n) ? num(d.plans_n) : (Array.isArray(d.plans) ? num(d.plans.length) : null)],
  ];
}

function liveBlock(pid) {
  const out = h("div", {class: "stack", style: {gap: "12px"}});
  const button = h("button", {class: "btn tonal", type: "button"}, t("live.button"));
  const link = h("a", {class: "btn text", href: "https://egazar.gov.mn/map?parcel_no=" + encodeURIComponent(pid),
    target: "_blank", rel: "noopener noreferrer"}, svgIcon(ICON.open), t("live.open"));
  button.addEventListener("click", async () => {
    button.disabled = true;
    out.replaceChildren(h("p", {class: "small muted", text: t("live.loading")}));
    try {
      const response = await fetch("/api/live?source=egazar&id=" + encodeURIComponent(pid));
      const data = await response.json();
      if (response.status === 429) throw new Error(t("live.busy"));
      if (!response.ok) throw new Error(t("live.error"));
      if (!data.found) { out.replaceChildren(h("p", {class: "note", text: t("live.notFound")})); return; }
      const f = data.fields || {};
      f.status_class = statusClass(f.app_status);
      out.replaceChildren(kv([[t("field.landuse"), f.landuse_desc], [t("field.area"), Number.isFinite(f.area_m2) ? t("value.m2", {n: num(f.area_m2)}) : null],
        ...detailPairs(f, null)]), h("p", {class: "small muted", text: t("live.note", {time: String(data.fetched_at).replace("T", " ").slice(0, 16)})}));
    } catch (error) {
      out.replaceChildren(h("p", {class: "note warn", text: error.message || t("live.error")}));
      button.disabled = false;
    }
  });
  return h("div", {class: "stack", style: {gap: "12px"}}, h("div", {class: "search-row"}, button, link), out);
}
function statusClass(text) {
  if (!text) return "unknown";
  const lowered = text.toLowerCase();
  if (lowered.includes("боломжгүй") || lowered.includes("татгалз")) return "refused";
  if (lowered.includes("гэрчилгээ олгох") || lowered.includes("өмчлөлийн бүртгэл")) return "granted";
  return "progress";
}

async function parcelPage(token, pid) {
  const p = await api("/api/tool/parcel?id=" + encodeURIComponent(pid));
  if (!p.found) {
    return paint(token, back("#/citizen"), h("section", {class: "page-head"}, h("h1", {text: t("parcel.title", {id: pid})})),
      h("div", {class: "stack"}, h("p", {class: "note", text: t("parcel.notFound", {id: pid})}), card(t("section.application"), liveBlock(pid))));
  }
  if (p.pilot) store.set("gazar-area", p.au2);
  if (p.citizen_area) store.set("gazar-citizen-area", p.au2);
  const cad = p.cadastre || {}, d = p.detail;
  const badges = h("div", {class: "chips"},
    d ? statusBadge(d.status_class) : null,
    p.election ? h("span", {class: "badge primary", text: t("badge.election", {election: t("election." + p.election.type), date: p.election.date})}) : null,
    cad.bulk_day ? h("span", {class: "badge", text: t("badge.bulk")}) : null);
  const mapBox = (p.lat != null && p.lon != null) ? h("div", {class: "map short", role: "img", "aria-label": t("section.land")}) : null;
  const land = card(t("section.land"), mapBox, kv([
    [t("field.landuse"), cad.landuse_desc || d?.landuse_desc],
    [t("field.area"), Number.isFinite(cad.area_m2 ?? d?.area_m2) ? t("value.m2", {n: num(cad.area_m2 ?? d?.area_m2)}) : null],
    [t("field.state"), p.cadastre ? (cad.is_current ? t("value.current") : t("value.endedOn", {date: dateText(cad.valid_till)})) : null],
    [t("field.registered"), cad.valid_from ? dateText(cad.valid_from) : null],
  ]));
  if (mapBox) mapBox.style.marginBottom = "12px";
  const application = card(t("section.application"),
    d ? kv(detailPairs(d, d.company)) : h("p", {class: "note", text: t("notCrawled")}),
    h("div", {style: {marginTop: "12px"}}, liveBlock(pid)));
  const officer = d?.officer ? officerSummary(p.officer || {name: d.officer, au2: p.au2}) : null;
  const signals = card(t("section.signals"),
    p.signals.length ? h("ul", {class: "list"}, p.signals.map(s => h("li", null,
      h("span", null, s.component ? h("span", {class: "badge plain"}, h("i", {class: "swatch", style: {background: `var(--series-${s.component})`}}),
        t("comp." + s.component)) : null, " ", h("strong", {text: signalName(s.signal_id)}),
        s.description ? h("span", {class: "muted", text: " · " + s.description}) : null),
      h("span", {class: "small muted num", text: s.period === "all" ? "" : s.period})))) : h("p", {class: "muted small", text: t("signals.none")}),
    h("p", {class: "small muted", style: {marginTop: "8px"}, text: t("signals.note")}));
  const coords = p.lat != null ? `${Number(p.lat).toFixed(6)}, ${Number(p.lon).toFixed(6)}` : null;
  const owner = d ? (d.owner_is_entity ? (d.company || t("value.entity")) : (d.owner_is_entity === false ? t("value.citizen") : null)) : null;
  const refusedEvent = (p.events || []).find(e => e.relation === "self" && e.status_class === "refused");
  const keyInfo = card(t("key.title"), kv([
    [t("key.coords"), coords ? h("a", {href: `#/point/${p.lat},${p.lon}`, class: "num"}, coords) : null],
    [t("key.owner"), owner],
    [t("key.app"), d?.app_registered ? `${dateText(d.app_registered)}${d.app_no ? " · №" + d.app_no : ""}${d.app_type ? " · " + d.app_type : ""}` : null],
    [t("key.status"), d?.app_status ? h("span", null, statusBadge(d.status_class), " ", d.app_status, d.app_status_date ? ` (${dateText(d.app_status_date)})` : "") : null],
    [t("key.decision"), d?.decision_date ? `${dateText(d.decision_date)}${d.decision_no ? " · №" + d.decision_no : ""}${d.officer ? " · " + d.officer : ""}` : null],
    [t("key.registered"), cad.valid_from ? dateText(cad.valid_from) : null],
    [t("key.ended"), cad.valid_till ? dateText(cad.valid_till) : null],
  ]), refusedEvent ? h("p", {class: "note warn", style: {marginTop: "8px"}, text: `${t("event.refused")}: ${refusedEvent.date}`}) : null);
  const why = (p.violations || []).length ? h("section", {class: "card stack", style: {gap: "8px", borderColor: "var(--error)"}},
    h("h2", {text: t("v.why")}),
    h("ul", {class: "list"}, p.violations.map(v => h("li", {style: {display: "block"}},
      h("div", null, h("span", {class: "badge warn", text: vLabel(v)}), " ", h("strong", {text: vName(v)})),
      h("div", {class: "small", text: vRowText(v)}), h("div", {class: "small muted", text: vWhyOf(v)})))),
    h("p", {class: "small muted", text: t("v.note")})) : null;
  const later = (p.history?.after || []).concat(p.history?.same_place || []).filter(r => r.valid_from && (!cad.valid_from || r.valid_from > cad.valid_from))[0];
  const letterCtx = {parcel: pid, place: [p.place, p.province].filter(Boolean).join(", "), coords, appNo: d?.app_no,
    appDate: d?.app_registered ? dateText(d.app_registered) : null, status: d?.app_status, decisionNo: d?.decision_no,
    decisionDate: d?.decision_date ? dateText(d.decision_date) : null, later: later?.parcel_id, laterDate: later ? dateText(later.valid_from) : null};
  const left = h("div", {class: "stack"}, why, land, historyCard(p));
  const right = h("div", {class: "stack"}, keyInfo, application, officer, lettersCard(letterCtx));
  if (!paint(token, back("#/citizen"),
    h("section", {class: "page-head"},
      h("div", null, h("h1", {text: t("parcel.title", {id: pid})}), h("p", {text: [p.place, p.province, coords].filter(Boolean).join(", ")})),
      badges),
    p.pilot || p.citizen_area ? null : h("p", {class: "note", style: {marginBottom: "16px"}, text: t("parcel.notPilot")}),
    h("div", {class: "split"}, left, right))) return;
  if (mapBox) {
    const map = baseMap(mapBox);
    map.setView([p.lat ?? 47.9, p.lon ?? 106.9], 16);
    const color = cssVar("--primary");
    if (p.geometry) {
      const layer = L.geoJSON(p.geometry, {style: {color, weight: 2, fillOpacity: 0.15}}).addTo(map);
      map.fitBounds(layer.getBounds(), {maxZoom: 18, padding: [20, 20]});
    } else {
      L.circleMarker([p.lat, p.lon], {radius: 8, color: cssVar("--surface-lowest"), weight: 2, fillColor: color, fillOpacity: 1}).addTo(map);
      map.setView([p.lat, p.lon], 16);
    }
  }
}

function officerSummary(o) {
  const prof = o.profile || {};
  const hom = o.hom || {};
  return card(t("section.officer"),
    h("p", null, h("a", {href: `#/officer/${o.au2}/${encodeURIComponent(o.name)}`, style: {fontWeight: 500}}, o.name)),
    prof.parcels != null ? h("p", {class: "small muted", text: t("officer.summary", {parcels: num(prof.parcels), max: num(prof.max_parcels_day)})}) : null,
    homBlock(hom, true),
    h("a", {class: "btn outlined", style: {marginTop: "12px"}, href: `#/hom/${o.au2}/${encodeURIComponent(o.name)}`}, t("hom.open")));
}
function homBlock(hom, compact) {
  if (!hom || hom.available === false) return h("p", {class: "small muted", text: t("officer.homMissing")});
  const rows = compact ? (hom.close || []).slice(0, 2) : (hom.close || []);
  return h("div", {class: "stack", style: {gap: "6px", marginTop: "8px"}},
    h("h3", {text: t("officer.hom")}),
    rows.length ? h("ul", {class: "list"}, rows.map(c => h("li", null,
      h("span", null, h("strong", {text: c.hom_name}), h("span", {class: "muted", text: ` · ${c.organization || ""}${c.position ? ", " + c.position : ""}`})),
      h("span", {class: "small muted num", text: (c.years || []).join(", ")})))) : h("p", {class: "small muted", text: t("officer.homNone")}),
    rows.length ? h("p", {class: "small muted", text: t("officer.homNote")}) : null,
    hom.others ? h("p", {class: "small muted", text: t("officer.homOthers", {n: num(hom.others)})}) : null);
}

function historyCard(p) {
  const history = p.history || {before: [], after: [], same_place: []};
  const link = row => row.outside || !/^\d{10}$/.test(row.parcel_id)
    ? h("span", null, h("span", {class: "num", text: row.parcel_id}), h("span", {class: "muted", text: " · " + t("history.outside")}))
    : h("a", {href: "#/parcel/" + row.parcel_id, class: "num"}, row.parcel_id);
  const describe = row => [row.valid_from ? dateText(row.valid_from) : null, row.landuse_desc,
    Number.isFinite(row.area_m2) ? t("value.m2", {n: num(row.area_m2)}) : null,
    row.is_current === false && row.valid_till ? t("value.endedOn", {date: dateText(row.valid_till)}) : null].filter(Boolean).join(" · ");
  const group = (title, rows) => rows && rows.length ? h("div", {class: "stack", style: {gap: "4px"}}, h("h3", {text: title}),
    h("ul", {class: "list"}, rows.map(r => h("li", null, link(r), h("span", {class: "small muted", text: describe(r)}))))) : null;
  const events = (p.events || []).map(e => {
    const title = e.kind === "status" && e.status_class === "refused" ? t("event.refused") : t("event." + e.kind);
    const who = e.relation && e.relation !== "self" ? h("a", {href: "#/parcel/" + e.parcel_id, class: "small"}, `${t("rel." + e.relation)} ${e.parcel_id}`) : null;
    const extra = e.kind === "decision" ? [e.number ? "№" + e.number : null, e.text].filter(Boolean).join(" · ")
      : e.kind === "application" ? [e.text, e.number].filter(Boolean).join(" · ")
      : e.kind === "registered" && e.bulk ? t("badge.bulk") : e.text || "";
    return h("li", {class: e.status_class === "refused" ? "refused" : e.kind === "signal" ? "signal" : (["decision", "registered"].includes(e.kind) ? "key" : "")},
      h("span", {class: "when", text: e.date}), h("strong", {text: title}), extra ? h("span", {class: "muted", text: " · " + extra}) : null,
      who ? [" · ", who] : null);
  });
  const any = history.before.length || history.after.length || history.same_place.length;
  return card(t("section.history"),
    events.length ? h("div", {class: "stack", style: {gap: "6px"}}, h("h3", {text: t("history.events")}), h("ol", {class: "timeline"}, events)) : null,
    h("div", {class: "stack", style: {marginTop: "12px"}},
      group(t("history.before"), history.before), group(t("history.after"), history.after), group(t("history.samePlace"), history.same_place),
      p.cadastre && !any ? h("p", {class: "small muted", text: t("history.none")}) : null));
}

function nextStepCard(p) {
  const d = p.detail || {};
  const blank = t("next.blank");
  const letter = t("next.letterBody", {
    recipient: t("next.recipient"), appDate: d.app_registered ? dateText(d.app_registered) : blank, appNo: d.app_no || blank,
    parcel: p.parcel_id, place: [p.place, p.province].filter(Boolean).join(", "), status: d.app_status || blank,
    decision: d.decision_no ? t("next.decisionCopy", {no: d.decision_no}) : t("next.decisionNone")});
  const text = h("div", {class: "letter", text: letter});
  const copy = h("button", {class: "btn tonal", type: "button"}, svgIcon(ICON.copy), t("next.copy"));
  copy.addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(letter); copy.lastChild.textContent = t("next.copied"); } catch { /* clipboard blocked */ }
  });
  return card(t("section.next"), h("h3", {text: t("next.letter")}), h("p", {class: "small muted", text: t("next.letterText")}), text, copy);
}

function sourcesCard(p) {
  const items = [];
  if (p.cadastre) items.push(t("source.cadastre"));
  if (p.detail) items.push(t("source.egazar"));
  if (p.signals.length) items.push(t("source.flags"));
  if (p.officer?.hom?.available) items.push(t("source.hom"));
  items.push(t("source.bundle", {date: dateText(AREAS.generated_at)}));
  return card(t("section.sources"), h("ul", {class: "list"}, items.map(i => h("li", {text: i}))));
}

// ------------------------------------------------------------------------------------------- violations 1–12
function vRowText(v) {
  const values = {app: dateText(v.app_registered || v.y_app), decision: dateText(v.decision_date || v.y_decision),
    days: num(v.days_decision_after_app), status: v.app_status || "", waiting: num(v.waiting_days), related: v.related || v.x_id || "",
    xtill: dateText(v.x_till), parcel: v.parcel_id, yfrom: dateText(v.y_from), area: num(v.area_m2), limit: num(v.limit),
    dayn: num(v.day_n), fast: num(v.day_fast), slow: num(v.day_slow), statusdate: dateText(v.app_status_date),
    election: v.election ? `${t("election." + v.election.type)} ${v.election.date}` : "",
    zone: v.zone || "", landuse: v.landuse_desc || "", from: dateText(v.cad_from), transfer: num(v.transfer_days),
    change: v.change || "", apptype: v.app_type || t("value.missing"),
    right: v.right_type ? " · " + t("cv.right." + (v.right_type === "өмчлөх" ? "own" : "possess")) : ""};
  return v.scheme === "citizen" ? t(`cv.${v.key}.row`, values) : t(`v${v.n}.row`, values);
}
function vWhy(n, median) { return t(`v${n}.why`, {median: num(median)}); }
// Two numbering schemes: the pilot «Эрсдэл 1–12» (journalist areas) and the city-wide citizen check (scheme "citizen").
function vName(v) { return v.scheme === "citizen" ? t(`cv.${v.key}.name`) : t(`v${v.n}.name`); }
function vLabel(v) { return v.scheme === "citizen" ? t("cv.label", {n: v.n}) : t("v.label", {n: v.n}); }
function vWhyOf(v) { return v.scheme === "citizen" ? t(`cv.${v.key}.why`, {median: num(v.median_days)}) : vWhy(v.n, v.median_days); }
function officerLink(au2, name) { return name ? h("a", {href: `#/officer/${au2}/${encodeURIComponent(name)}`}, name) : ""; }
function pointLink(r) {
  return r.lat != null ? h("a", {href: `#/point/${r.lat},${r.lon}`, class: "num small"}, `${Number(r.lat).toFixed(6)}, ${Number(r.lon).toFixed(6)}`) : "";
}
function violationTable(rows, au2, withNumber, withCoords = true) {
  // The whole row opens the parcel; the officer cell opens the officer's profile.
  return h("div", {class: "table-wrap"}, h("table", {class: "clickable"},
    h("thead", null, h("tr", null, withNumber ? h("th", {text: t("v.colName")}) : null, h("th", {text: t("v.colParcel")}),
      withCoords ? h("th", {text: t("v.colPoint")}) : null, h("th", {text: t("v.colDetail")}), h("th", {text: t("v.colOfficer")}))),
    h("tbody", null, rows.map(r => h("tr", {tabindex: "0", onclick: () => { location.hash = "#/parcel/" + r.parcel_id; },
      onkeydown: e => { if (e.key === "Enter") location.hash = "#/parcel/" + r.parcel_id; }},
      withNumber ? h("td", {"data-tip": vWhyOf(r)}, h("span", {class: "badge plain", text: vLabel(r)}), " ", vName(r)) : null,
      h("td", null, h("a", {href: "#/parcel/" + r.parcel_id, class: "num", onclick: e => e.stopPropagation()}, r.parcel_id)),
      withCoords ? h("td", {onclick: e => e.stopPropagation()}, pointLink(r)) : null,
      h("td", {class: "small", text: vRowText(r)}),
      h("td", {class: "small", onclick: e => e.stopPropagation()}, officerLink(r.au2 || au2, r.officer)))))));
}
async function violationsSection(au2) {
  const areas = AREAS.areas;
  const all = await Promise.all(areas.map(a => api("/api/tool/cases?au2=" + a.au2).catch(() => null)));
  const byArea = Object.fromEntries(areas.map((a, i) => [a.au2, all[i]]));
  const detail = h("div", {class: "stack", style: {gap: "8px"}});
  const showDetail = n => {
    const data = byArea[au2];
    const v = data && data.violations.find(x => x.n === n);
    const rows = v ? v.rows.map(r => ({...r, n})) : [];
    const box = h("div");
    const render = k => box.replaceChildren(violationTable(rows.slice(0, k), au2, false, false),
      rows.length > k ? h("button", {class: "btn text", type: "button", onclick: () => render(rows.length)}, t("v.more", {n: num(rows.length - k)})) : "");
    render(15);
    detail.replaceChildren(h("h3", {text: t("v.listTitle", {n, name: t(`v${n}.name`), area: areaInfo(au2).name})}),
      h("p", {class: "small muted", text: vWhy(n, (rows.find(r => r.median_days) || {}).median_days)}),
      rows.length ? box : h("p", {class: "small muted", text: t("v.none")}));
    detail.scrollIntoView({behavior: "smooth", block: "nearest"});
  };
  const summary = h("table", null,
    h("thead", null, h("tr", null, h("th", {text: t("v.colN")}), h("th", {text: t("v.colName")}),
      areas.map(a => h("th", {class: "num", text: a.name})), h("th", {text: t("v.colOfficers")}))),
    h("tbody", null, Array.from({length: 12}, (_, i) => i + 1).map(n => {
      const per = areas.map(a => (byArea[a.au2]?.violations || []).find(v => v.n === n));
      const officers = areas.flatMap((a, i) => (per[i]?.officers || []).slice(0, 3).map(o => ({...o, au2: a.au2})))
        .sort((x, y) => y.count - x.count).slice(0, 4);
      return h("tr", {style: {cursor: "pointer"}, onclick: () => showDetail(n)},
        h("td", {class: "num", text: String(n)}),
        h("td", {"data-tip": vWhy(n, null)}, h("strong", {text: t(`v${n}.name`)})),
        per.map(v => h("td", {class: "num", style: {fontWeight: 500}, text: v ? num(v.count) : "—"})),
        h("td", {class: "small"}, officers.map((o, i) => [i ? ", " : "", h("a", {href: `#/officer/${o.au2}/${encodeURIComponent(o.name)}`,
          onclick: e => e.stopPropagation()}, o.name), ` (${num(o.count)})`])));
    })));
  return h("section", {class: "card stack", style: {gap: "12px", marginBottom: "16px"}},
    h("h2", {text: t("v.title")}), h("p", {class: "small muted", text: t("v.text")}),
    h("div", {class: "table-wrap"}, summary), detail, h("p", {class: "small muted", text: t("v.note")}));
}

// ------------------------------------------------------------------------------------------- citizen check (Ulaanbaatar)
// Every Ulaanbaatar district: land given to citizens, 19 types in three groups (server/tool.py CITIZEN_TYPES).
const CV_GROUPS = ["law", "procedure", "rights"];
function citizenOfficerCell(r) {
  if (r.officer) return officerLink(r.au2, r.officer);
  if (r.key === "unregistered") return h("span", {class: "muted", text: t("cv.noDecision")});
  return h("span", {class: "muted", "data-tip": t("cv.notCrawledTip"), text: t("cv.notCrawled")});
}
function citizenTable(rows, areaName) {
  return h("div", {class: "table-wrap"}, h("table", {class: "clickable"},
    h("thead", null, h("tr", null, ["colParcel", "colArea", "colDetail", "colOfficer"].map(k => h("th", {text: t("cv." + k)})))),
    h("tbody", null, rows.map(r => h("tr", {tabindex: "0", onclick: () => { location.hash = "#/parcel/" + r.parcel_id; },
      onkeydown: e => { if (e.key === "Enter") location.hash = "#/parcel/" + r.parcel_id; }},
      h("td", null, h("a", {href: "#/parcel/" + r.parcel_id, class: "num", onclick: e => e.stopPropagation()}, r.parcel_id),
        r.lat != null ? h("div", {onclick: e => e.stopPropagation()}, pointLink(r)) : null),
      h("td", {class: "small", text: areaName(r.au2)}),
      h("td", {class: "small", text: vRowText(r)}),
      h("td", {class: "small", onclick: e => e.stopPropagation()}, citizenOfficerCell(r)))))));
}
function citizenCsvRow(r, areaName) {
  return {parcel_id: r.parcel_id, district: areaName(r.au2), type: `${r.n}. ${vName(r)}`, detail: vRowText(r),
    officer: r.officer || "", app_type: r.app_type || "", decision_no: r.decision_no || "", decision_date: r.decision_date || "",
    area_m2: r.area_m2 ?? "", landuse: r.landuse_desc || "", lat: r.lat ?? "", lon: r.lon ?? ""};
}
async function citizenSection() {
  const data = await api("/api/tool/citizen");
  const areas = data.areas;
  const areaName = code => (areas.find(a => a.au2 === code) || {}).name || code || "";
  const detail = h("div", {class: "stack", style: {gap: "8px"}});
  let filter = "";
  const showDetail = async type => {
    detail.replaceChildren(h("div", {class: "progress", role: "progressbar", "aria-label": t("loading")}));
    detail.scrollIntoView({behavior: "smooth", block: "nearest"});
    const res = await api("/api/tool/citizen?key=" + type.key);
    const all = res.rows.map(r => ({...r, scheme: "citizen", n: type.n, key: type.key}));
    if (filter && !type.by_area[filter]) filter = "";
    const render = () => {
      const rows = all.filter(r => !filter || r.au2 === filter);
      const box = h("div");
      const draw = k => box.replaceChildren(citizenTable(rows.slice(0, k), areaName),
        rows.length > k ? h("button", {class: "btn text", type: "button", onclick: () => draw(k + 100)}, t("cv.more", {n: num(Math.min(100, rows.length - k))})) : "");
      draw(25);
      detail.replaceChildren(
        h("div", {class: "search-row", style: {justifyContent: "space-between", alignItems: "center"}},
          h("h3", {text: t("cv.listTitle", {n: type.n, name: t(`cv.${type.key}.name`)})}),
          rows.length ? h("button", {class: "btn text", type: "button",
            onclick: () => downloadCsv(`irgen-${type.n}-${type.key}${filter ? "-" + filter : ""}.csv`, rows.map(r => citizenCsvRow(r, areaName)))},
            svgIcon(ICON.download), t("cv.csv")) : null),
        h("p", {class: "small muted", text: t(`cv.${type.key}.why`, {median: "—"})}),
        h("div", {class: "chips"}, pressedChip("", filter, t("cv.allAreas"), type.count, () => { filter = ""; render(); }),
          areas.filter(a => type.by_area[a.au2]).map(a => pressedChip(a.au2, filter, a.name, type.by_area[a.au2], () => { filter = a.au2; render(); }))),
        rows.length ? box : h("p", {class: "small muted", text: t("cv.none")}),
        res.total > res.rows.length ? h("p", {class: "small muted", text: t("cv.capped", {n: num(res.rows.length), total: num(res.total)})}) : null);
    };
    render();
  };
  const head = h("tr", null, h("th", {class: "num", text: t("cv.colN")}), h("th", {text: t("cv.colName")}),
    areas.map(a => h("th", {class: "num", text: a.name})), h("th", {class: "num", text: t("cv.colTotal")}), h("th", {text: t("cv.colOfficers")}));
  const body = CV_GROUPS.flatMap(group => [
    h("tr", null, h("td", {colspan: String(areas.length + 4), style: {fontWeight: 500, background: "var(--surface-container)"}, text: t("cv.group." + group)})),
    ...data.types.filter(ty => ty.group === group).map(ty => h("tr", {style: {cursor: "pointer"}, tabindex: "0",
      onclick: () => showDetail(ty), onkeydown: e => { if (e.key === "Enter") showDetail(ty); }},
      h("td", {class: "num", text: String(ty.n)}),
      h("td", {"data-tip": t(`cv.${ty.key}.why`, {median: "—"})}, h("strong", {text: t(`cv.${ty.key}.name`)})),
      areas.map(a => h("td", {class: "num", style: {color: ty.by_area[a.au2] ? null : "var(--on-surface-variant)"}, text: ty.by_area[a.au2] ? num(ty.by_area[a.au2]) : "—"})),
      h("td", {class: "num", style: {fontWeight: 500}, text: num(ty.count)}),
      ty.officers.length || !ty.count
        ? h("td", {class: "small"}, ty.officers.slice(0, 3).map((o, i) => [i ? ", " : "", h("a", {href: `#/officer/${o.au2}/${encodeURIComponent(o.name)}`,
            onclick: e => e.stopPropagation()}, o.name), ` (${num(o.count)})`]))
        : h("td", {class: "small muted", text: t("cv.noOfficer")})))]);
  const cov = Object.values(data.coverage || {});
  const crawled = cov.reduce((s, c) => s + (c.crawled_citizen || 0), 0), family = cov.reduce((s, c) => s + (c.family_parcels || 0), 0);
  const officerBody = h("tbody");
  const drawOfficers = k => officerBody.replaceChildren(...data.officers.slice(0, k).map(o => h("tr", null,
    h("td", null, h("a", {href: `#/officer/${o.au2}/${encodeURIComponent(o.name)}`, style: {fontWeight: 500}}, o.name)),
    h("td", {class: "small", text: areaName(o.au2)}),
    h("td", {class: "num", text: num(o.parcels)}), h("td", {class: "num", style: {fontWeight: 500}, text: num(o.law)}),
    h("td", null, h("span", {class: "chips", style: {gap: "4px"}}, data.types.filter(ty => o.by_key[ty.key]).map(ty =>
      h("span", {class: "badge plain", "data-tip": t(`cv.${ty.key}.name`), text: `${ty.n}. ${t(`cv.${ty.key}.short`)} ${num(o.by_key[ty.key])}`})))))));
  drawOfficers(15);
  const officersCard = h("div", {class: "stack", style: {gap: "8px"}},
    h("h3", {text: t("cv.officers.title")}), h("p", {class: "small muted", text: t("cv.officers.text")}),
    h("div", {class: "table-wrap"}, h("table", null,
      h("thead", null, h("tr", null, h("th", {text: t("cv.officers.colName")}), h("th", {text: t("cv.officers.colArea")}),
        h("th", {class: "num", text: t("cv.officers.colParcels")}), h("th", {class: "num", text: t("cv.officers.colLaw")}),
        h("th", {text: t("cv.officers.colKinds")}))), officerBody)),
    data.officers.length > 15 ? h("button", {class: "btn text", type: "button", onclick: e => { drawOfficers(data.officers.length); e.currentTarget.remove(); }},
      t("cv.officers.more", {n: num(data.officers.length - 15)})) : null);
  return h("section", {class: "card stack", style: {gap: "12px", marginBottom: "16px"}},
    h("h2", {text: t("cv.title")}), h("p", {class: "small muted", text: t("cv.text")}),
    h("p", {class: "small muted", text: t("cv.coverage", {crawled: num(crawled), family: num(family)})}),
    h("div", {class: "table-wrap"}, h("table", null, h("thead", null, head), h("tbody", null, body))),
    detail, officersCard, h("p", {class: "small muted", text: t("cv.note")}));
}

// ------------------------------------------------------------------------------------------- letters
function letterText(type, ctx) {
  const blank = t("letter.blank");
  const v = x => (x == null || x === "" ? blank : x);
  return t("letter.head", {recipient: t("letter.recipient"), blank, title: t(`letter.${type}.name`).toUpperCase()}) +
    t("letter.facts", {parcel: v(ctx.parcel), place: v(ctx.place), coords: v(ctx.coords), app: v(ctx.appNo), appdate: v(ctx.appDate), status: v(ctx.status)}) +
    "\n" + t(`letter.${type}.body`, {blank, appdate: v(ctx.appDate), later: v(ctx.later), laterdate: v(ctx.laterDate),
      decision: ctx.decisionNo ? t("letter.decisionCopy", {no: ctx.decisionNo, date: v(ctx.decisionDate)}) : t("letter.decisionNone")}) +
    t("letter.sign", {blank});
}
let pdfLibrary = null;
function loadPdfLibrary() {
  // pdfmake with its bundled Roboto (Cyrillic, incl. Ө Ү), loaded only when a letter is downloaded.
  const load = src => new Promise((resolve, reject) => {
    const tag = document.createElement("script");
    tag.src = src; tag.onload = resolve; tag.onerror = reject;
    document.head.append(tag);
  });
  if (!pdfLibrary) {
    const base = "https://cdnjs.cloudflare.com/ajax/libs/pdfmake/0.2.10/";
    pdfLibrary = load(base + "pdfmake.min.js").then(() => load(base + "vfs_fonts.js"));
    pdfLibrary.catch(() => { pdfLibrary = null; });
  }
  return pdfLibrary;
}
async function downloadLetter(type, ctx) {
  await loadPdfLibrary();
  const lines = letterText(type, ctx).split("\n");
  const title = t(`letter.${type}.name`).toUpperCase();
  pdfMake.createPdf({
    pageSize: "A4", pageMargins: [60, 56, 56, 56], defaultStyle: {font: "Roboto", fontSize: 11, lineHeight: 1.25},
    content: lines.map(line => line.trim() === title ? {text: line, bold: true, alignment: "center", margin: [0, 6, 0, 10]}
      : {text: line || " ", margin: [0, 0, 0, 3]}),
  }).download(`gazar-${type}-${ctx.parcel || "tseg"}.pdf`);
}
function lettersCard(ctx, types = ["clarify", "info", "access", "later", "complaint", "delay"]) {
  return card(t("letters.title"), h("p", {class: "small muted", style: {marginBottom: "8px"}, text: t("letters.text")}),
    h("ul", {class: "list"}, types.map(type => h("li", null,
      h("span", null, h("strong", {text: t(`letter.${type}.name`)}), h("span", {class: "small muted", text: " · " + t(`letter.${type}.law`)})),
      h("button", {class: "btn tonal", type: "button", onclick: async e => {
        const button = e.currentTarget, label = button.lastChild.textContent;
        button.disabled = true; button.lastChild.textContent = t("letters.loading");
        try { await downloadLetter(type, ctx); } finally { button.disabled = false; button.lastChild.textContent = label; }
      }}, svgIcon(ICON.download), t("letters.download"))))));
}

// ------------------------------------------------------------------------------------------- cases
function caseText(r) {
  const main = r.x_kind === "refused"
    ? t("cases.reallocRefused", {x: r.x_id, xtype: r.x_type || "", xdate: dateText(r.x_app || r.x_from), y: r.y_id, type: r.y_type || ""})
    : t("cases.realloc", {x: r.x_id, till: dateText(r.x_till), gap: num(Math.max(0, r.gap_days)), y: r.y_id, type: r.y_type || ""});
  const mark = approx => approx ? t("cases.approx") : "";
  return main + " " + t("cases.dates", {a: mark(r.a_date_approx) + dateText(r.a_date), b: mark(r.b_date_approx) + dateText(r.b_date)});
}
function refusalText(r) {
  return t("cases.refusal", {parcel: r.parcel_id, type: r.app_type || "", status: r.app_status || "", date: dateText(r.app_status_date)});
}
function criteriaBlock() {
  return h("details", null, h("summary", {class: "small", style: {cursor: "pointer", fontWeight: 500}, text: t("cases.criteria")}),
    h("ol", {class: "small", style: {margin: "8px 0", paddingLeft: "20px"}}, ["c1", "c2", "c3", "c5", "c4", "c6"].map(k => h("li", {text: t("cases." + k)}))),
    h("p", {class: "small muted", text: t("cases.limits")}));
}
function caseRow(r) {
  const href = r.lat != null ? `#/point/${r.lat},${r.lon}` : "#/parcel/" + (r.y_id || r.parcel_id);
  return h("li", null,
    h("span", null,
      h("a", {href, style: {fontWeight: 500}}, r.y_id ? caseText(r) : refusalText(r)),
      r.officer ? h("span", {class: "muted", text: " · " + t("cases.officerLabel", {name: r.officer})}) : null,
      " ", r.officer_overlap ? h("span", {class: "badge warn", text: t("cases.overlap")}) : null,
      r.grant_kind ? [" ", h("span", {class: "badge plain", text: t(r.grant_kind === "new_grant" ? "cases.newGrant" : "cases.privatise")})] : null));
}
const CASE_GROUPS = ["realloc", "refused", "before_app", "fast_track", "stuck", "plan_conflict", "noncompetitive"];
function groupRow(gid, r) {
  const href = r.lat != null ? `#/point/${r.lat},${r.lon}` : "#/parcel/" + r.parcel_id;
  const text = t("g7row." + gid, {parcel: r.parcel_id, decision: dateText(r.decision_date), app: dateText(r.app_registered),
    type: r.app_type || "", days: num(r.days_decision_after_app), status: r.app_status || "", waiting: num(r.waiting_days)});
  return h("li", null, h("span", null, h("a", {href, style: {fontWeight: 500}}, text),
    r.officer ? h("span", {class: "muted", text: " · " + t("cases.officerLabel", {name: r.officer})}) : null,
    " ", r.officer_overlap ? h("span", {class: "badge warn", text: t("cases.overlap")}) : null));
}
function featuredCases(data, n = 6) {
  // A few clear examples across kinds: re-grant with an officer in several kinds, a stuck application, a decision long
  // before the application, the fastest new grant, a refusal.
  const g = data.groups || {};
  const pick = [];
  const realloc = [...data.reallocations].sort((a, b) => (b.officer_overlap - a.officer_overlap) ||
    ((a.grant_kind === "new_grant" ? 0 : 1) - (b.grant_kind === "new_grant" ? 0 : 1)) || String(b.y_from).localeCompare(String(a.y_from)));
  realloc.slice(0, 2).forEach(r => pick.push({kind: "realloc", row: r}));
  (g.stuck || []).slice(0, 1).forEach(r => pick.push({kind: "stuck", row: r}));
  [...(g.before_app || [])].sort((a, b) => (a.days_decision_after_app ?? 0) - (b.days_decision_after_app ?? 0))
    .slice(0, 1).forEach(r => pick.push({kind: "before_app", row: r}));
  [...(g.fast_track || [])].sort((a, b) => (a.days_decision_after_app ?? 9) - (b.days_decision_after_app ?? 9))
    .slice(0, 1).forEach(r => pick.push({kind: "fast_track", row: r}));
  data.refusals.filter(r => r.lat != null).slice(0, 1).forEach(r => pick.push({kind: "refused", row: r}));
  return pick.filter(p => p.row.lat != null).slice(0, n);
}
function featuredList(items, au2) {
  return h("ul", {class: "list"}, items.map(({kind, row}) => h("li", null,
    h("span", null, h("span", {class: "badge plain", text: t("g7." + kind)}), " ",
      h("a", {href: `#/point/${row.lat},${row.lon}`, style: {fontWeight: 500}},
        kind === "realloc" || kind === "refused" ? (row.y_id ? caseText(row) : refusalText(row)) : groupRow(kind, row).querySelector("a").textContent),
      row.officer ? h("span", {class: "muted", text: " · " + t("cases.officerLabel", {name: row.officer})}) : null),
    h("span", {class: "small muted num", text: `${Number(row.lat).toFixed(6)}, ${Number(row.lon).toFixed(6)}`}))));
}
function placesToCheck(data) {
  // One row per parcel: every kind that touches it, newest grant side for re-grants.
  const byParcel = new Map();
  const add = (pid, lat, lon, officer, kind) => {
    if (!pid || lat == null) return;
    const row = byParcel.get(pid) || {parcel_id: pid, lat, lon, officers: new Set(), kinds: new Set()};
    row.kinds.add(kind);
    if (officer) row.officers.add(officer);
    byParcel.set(pid, row);
  };
  data.reallocations.forEach(r => add(r.y_id, r.lat, r.lon, r.officer, "realloc"));
  data.refusals.forEach(r => add(r.parcel_id, r.lat, r.lon, r.officer, "refused"));
  Object.entries(data.groups || {}).forEach(([g, rows]) => rows.forEach(r => add(r.parcel_id, r.lat, r.lon, r.officer, g)));
  return [...byParcel.values()].sort((a, b) => (b.kinds.size - a.kinds.size) || a.parcel_id.localeCompare(b.parcel_id));
}
function featuredCard(au2, withTitle = true) {
  const box = h("section", {class: "card stack", style: {gap: "8px", marginBottom: "16px"}},
    withTitle ? h("h2", {text: t("featured.title") + " · " + (areaInfo(au2).name || "")}) : null,
    h("p", {class: "small muted", text: t("featured.text")}), h("p", {class: "small muted", text: t("featured.loading")}));
  api("/api/tool/cases?au2=" + au2).then(data => {
    const rows = placesToCheck(data);
    const body = h("tbody");
    const show = n => body.replaceChildren(...rows.slice(0, n).map(r => {
      const href = `#/point/${r.lat},${r.lon}`;
      return h("tr", {style: {cursor: "pointer"}, onclick: () => { location.hash = href; }},
        h("td", null, h("a", {href, class: "num", onclick: e => e.stopPropagation()}, r.parcel_id)),
        h("td", {class: "num small muted", text: `${Number(r.lat).toFixed(6)}, ${Number(r.lon).toFixed(6)}`}),
        h("td", null, h("span", {class: "chips", style: {gap: "4px"}}, CASE_GROUPS.filter(k => r.kinds.has(k)).map(k =>
          h("span", {class: "badge plain", "data-tip": t("g7why." + k, {median: num((data.groups?.fast_track?.[0] || {}).median_days)}), text: t("g7." + k)})))),
        h("td", {class: "num", style: {fontWeight: 500}, text: num(r.kinds.size)}),
        h("td", {class: "small", text: [...r.officers].join(", ")}));
    }));
    show(10);
    const more = rows.length > 10 ? h("button", {class: "btn text", type: "button", onclick: e => { show(rows.length); e.target.remove(); }},
      t("featured.more", {n: num(rows.length - 10)})) : null;
    box.lastChild.replaceWith(h("div", {class: "table-wrap"}, h("table", null,
      h("thead", null, h("tr", null, h("th", {text: t("featured.colParcel")}), h("th", {text: t("featured.colPoint")}),
        h("th", {text: t("featured.colReasons")}), h("th", {class: "num", text: t("featured.colCount")}), h("th", {text: t("featured.colOfficer")}))),
      body)));
    if (more) box.append(more);
    box.append(h("p", {class: "small muted", text: t("featured.note")}));
  }).catch(() => box.lastChild.remove());
  return box;
}

async function casesCard(au2) {
  const data = await api("/api/tool/cases?au2=" + au2);
  const realloc = [...data.reallocations].sort((a, b) => (b.officer_overlap - a.officer_overlap) ||
    ((a.grant_kind === "new_grant" ? 0 : 1) - (b.grant_kind === "new_grant" ? 0 : 1)) || String(b.y_from).localeCompare(String(a.y_from)));
  const groups = {realloc, refused: data.refusals, ...(data.groups || {})};
  const median = (data.groups?.fast_track?.[0] || {}).median_days;
  let current = CASE_GROUPS.find(g => (groups[g] || []).length) || "realloc";
  const why = h("p", {class: "small muted"});
  const list = h("ul", {class: "list"});
  const more = h("div");
  const chips = h("div", {class: "chips", role: "tablist"});
  const render = () => {
    chips.replaceChildren(...CASE_GROUPS.map(g => h("button", {type: "button", role: "tab", class: "chip",
      "aria-selected": String(g === current), style: g === current ? {background: "var(--secondary-container)", color: "var(--on-secondary-container)"} : null,
      onclick: () => { current = g; render(); }}, t("g7." + g), h("span", {class: "num", text: num((groups[g] || []).length)}))));
    why.textContent = t("g7why." + current, {median: num(median)});
    const rows = groups[current] || [];
    const item = r => current === "realloc" || current === "refused" ? caseRow(r) : groupRow(current, r);
    const show = n => list.replaceChildren(...rows.slice(0, n).map(item));
    show(10);
    more.replaceChildren(rows.length > 10 ? h("button", {class: "btn text", type: "button", onclick: e => { show(rows.length); e.target.remove(); }},
      t("cases.showAll", {n: num(rows.length)})) : rows.length ? "" : h("p", {class: "small muted", text: t("cases.none")}));
  };
  render();
  const officers = data.officers.filter(o => o.overlap).slice(0, 8);
  return h("section", {class: "card stack", style: {marginTop: "16px", gap: "12px"}},
    h("h2", {text: t("cases.title")}), h("p", {class: "small muted", text: t("cases.text")}),
    chips, why, list, more,
    officers.length ? h("div", {class: "stack", style: {gap: "4px"}}, h("h3", {text: t("cases.officers")}),
      h("ul", {class: "list"}, officers.map(o => h("li", null,
        h("span", null, h("a", {href: `#/officer/${au2}/${encodeURIComponent(o.name)}`, style: {fontWeight: 500}}, o.name),
          h("span", {class: "muted", text: " · " + o.groups.map(g => t("g7." + g)).join(", ")})),
        h("span", {class: "small muted num", text: t("cases.officerGroups", {n: o.groups.length, total: num(o.total)})}))))) : null,
    criteriaBlock());
}

// ------------------------------------------------------------------------------------------- date picker
function datePicker(id, onChange) {
  // A Material-style calendar in Mongolian: month grid, year/month navigation, no dates after today.
  const months = t("date.months").split(","), days = t("date.days").split(",");
  const todayIso = new Date().toISOString().slice(0, 10);
  let value = "", view = new Date();
  const field = h("button", {type: "button", id, class: "date-field", "aria-haspopup": "dialog"}, t("date.pick"));
  const panel = h("div", {class: "date-panel", role: "dialog", hidden: true});
  const wrap = h("div", {class: "date-wrap"}, field, panel);
  const iso = (y, m, d) => `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const set = v => { value = v; field.textContent = v || t("date.pick"); field.classList.toggle("empty", !v); panel.hidden = true; onChange && onChange(v); };
  const render = () => {
    const y = view.getFullYear(), m = view.getMonth();
    const first = (new Date(y, m, 1).getDay() + 6) % 7, count = new Date(y, m + 1, 0).getDate();
    const years = h("select", {"aria-label": "Он", onchange: e => { view = new Date(Number(e.target.value), m, 1); render(); }},
      Array.from({length: 30}, (_, i) => new Date().getFullYear() - i).map(yr => h("option", {value: yr, selected: yr === y}, String(yr))));
    const cells = [...Array(first).fill(null), ...Array.from({length: count}, (_, i) => i + 1)];
    panel.replaceChildren(
      h("div", {class: "date-head"},
        h("button", {type: "button", class: "icon-btn", "aria-label": "<", onclick: () => { view = new Date(y, m - 1, 1); render(); }}, "‹"),
        h("strong", {text: months[m]}), years,
        h("button", {type: "button", class: "icon-btn", "aria-label": ">", onclick: () => { view = new Date(y, m + 1, 1); render(); }}, "›")),
      h("div", {class: "date-grid"}, days.map(d => h("span", {class: "dow", text: d})),
        cells.map(d => d == null ? h("span") : h("button", {type: "button", disabled: iso(y, m, d) > todayIso,
          class: [iso(y, m, d) === value ? "sel" : "", iso(y, m, d) === todayIso ? "today" : ""].join(" "),
          onclick: () => set(iso(y, m, d))}, String(d)))),
      h("div", {class: "date-foot"}, h("button", {type: "button", class: "btn text", onclick: () => set("")}, t("date.clear")),
        h("button", {type: "button", class: "btn text", onclick: () => set(todayIso)}, t("date.today"))));
  };
  field.addEventListener("click", () => { if (panel.hidden) { if (value) view = new Date(value + "T00:00:00"); render(); } panel.hidden = !panel.hidden; });
  document.addEventListener("click", e => { if (!wrap.contains(e.target)) panel.hidden = true; });
  field.classList.add("empty");
  return {element: wrap, get value() { return value; }, set value(v) { set(v); }};
}

// ------------------------------------------------------------------------------------------- point
let session = null;   // {phone, pin}, kept in memory only for this tab
function parseCoordinate(text) {
  const numbers = String(text || "").match(/-?\d+(?:\.\d+)?/g);
  if (!numbers || numbers.length < 2) return null;
  let [a, b] = numbers.slice(0, 2).map(Number);
  if (a > 80 && b < 60) [a, b] = [b, a];            // "106.98, 47.91" written as lon, lat
  if (!(a >= 41 && a <= 52.5 && b >= 87 && b <= 120.5)) return null;
  return {lat: Number(a.toFixed(6)), lon: Number(b.toFixed(6))};
}
async function post(path, body) {
  const response = await fetch(path, {method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body)});
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || t("error"));
  return data;
}
function parcelRow(r, extra) {
  const d = r.detail;
  const state = r.is_current === false ? t("value.endedOn", {date: dateText(r.valid_till)}) : t("value.current");
  return h("li", null,
    h("span", null, h("a", {href: "#/parcel/" + r.parcel_id, class: "num"}, r.parcel_id), " ",
      d ? statusBadge(d.status_class) : null,
      h("span", {class: "muted", text: " · " + [r.landuse_desc, Number.isFinite(r.area_m2) ? t("value.m2", {n: num(r.area_m2)}) : null,
        r.valid_from ? dateText(r.valid_from) : null, state].filter(Boolean).join(" · ")})),
    extra ? h("span", {class: "small muted num", text: extra}) : null);
}
async function pointPage(token, text) {
  const c = parseCoordinate(decodeURIComponent(text));
  if (!c) return paint(token, back("#/citizen"), h("p", {class: "note warn", text: t("search.coordBad")}));
  const p = await api(`/api/tool/point?lat=${c.lat}&lon=${c.lon}`);
  const events = [];
  for (const r of (p.inside.length ? p.inside : p.near.filter(x => x.distance_m <= 15).slice(0, 3))) {
    if (r.valid_from) events.push({date: r.valid_from, kind: "registered", text: r.parcel_id + (r.bulk_day ? " · " + t("badge.bulk") : "")});
    if (r.valid_till) events.push({date: r.valid_till, kind: "ended", text: r.parcel_id});
    if (r.detail?.app_registered) events.push({date: r.detail.app_registered, kind: "application", text: [r.parcel_id, r.detail.app_type].join(" · ")});
    if (r.detail?.decision_date) events.push({date: r.detail.decision_date, kind: "decision", text: [r.parcel_id, r.detail.decision_no ? "№" + r.detail.decision_no : null, r.detail.officer].filter(Boolean).join(" · ")});
  }
  events.sort((a, b) => a.date.localeCompare(b.date));
  const atPoint = p.inside.length ? p.inside : p.near.filter(r => r.distance_m <= 15).slice(0, 3);
  const mapBox = h("div", {class: "map short", role: "img", "aria-label": t("section.land")});
  const inside = card(t("point.inside"), atPoint.length ? h("ul", {class: "list"}, atPoint.map(r => parcelRow(r))) : p.inside.length ? h("ul", {class: "list"}, p.inside.map(r => parcelRow(r))) :
    h("div", {class: "stack", style: {gap: "8px"}}, h("p", {text: t("point.insideNone")}), h("p", {class: "small muted", text: t("point.why")})));
  const history = events.length ? card(t("point.history"), h("ol", {class: "timeline"}, events.map(e =>
    h("li", {class: ["decision", "registered"].includes(e.kind) ? "key" : ""}, h("span", {class: "when", text: e.date}),
      h("strong", {text: t("event." + e.kind)}), h("span", {class: "muted", text: " · " + e.text}))))) : null;
  const near = card(t("point.near"), p.near.length ? h("ul", {class: "list"}, p.near.map(r => parcelRow(r, t("point.distance", {n: num(r.distance_m)})))) :
    h("p", {class: "small muted", text: t("point.nearNone")}));
  const compareOut = h("div", {class: "stack", style: {gap: "8px"}});
  let trackPicker = null;
  const comparePicker = datePicker("applied-on", mine => {
    if (trackPicker && mine && !trackPicker.value) trackPicker.value = mine;
    if (!mine) { compareOut.replaceChildren(); return; }
    const day = s => Date.parse(String(s).slice(0, 10) + "T00:00:00Z");
    const lines = atPoint.filter(r => r.is_current !== false).map(r => {
      const d = r.detail;
      if (!d || !d.app_registered) return h("p", {class: "small", text: t("compare.noDetail", {parcel: r.parcel_id})});
      const diff = Math.round((day(d.app_registered) - day(mine)) / 86400000);
      return h("p", {class: diff > 0 ? "note warn" : "small"}, diff > 0
        ? t("compare.later", {parcel: r.parcel_id, app: dateText(d.app_registered), days: num(diff), decision: d.decision_date ? dateText(d.decision_date) : t("value.missing")})
        : t("compare.earlier", {parcel: r.parcel_id, app: dateText(d.app_registered), days: num(-diff)}));
    });
    compareOut.replaceChildren(...lines, h("p", {class: "small muted", text: t("compare.note")}));
  });
  const compare = card(t("compare.title"), h("p", {class: "small muted", text: t("compare.text")}),
    h("div", {class: "field", style: {margin: "16px 0 8px"}}, h("label", {for: "applied-on", text: t("compare.label")}), comparePicker.element), compareOut);
  const phone = h("input", {id: "save-phone", inputmode: "tel", autocomplete: "tel", value: session?.phone || ""});
  const label = h("input", {id: "save-label", maxlength: "60"});
  trackPicker = datePicker("save-applied");
  const saveOut = h("div");
  const saveBtn = h("button", {class: "btn filled", type: "submit"}, t("track.save"));
  const saveForm = h("form", {class: "stack", hidden: true, onsubmit: async event => {
    event.preventDefault();
    if (!trackPicker.value) { saveOut.replaceChildren(h("p", {class: "note warn", text: t("save.appliedRequired")})); return; }
    saveBtn.disabled = true;
    try {
      const data = await post("/api/tool/watch/save", {phone: phone.value, lat: c.lat, lon: c.lon,
        label: label.value, applied_on: trackPicker.value});
      session = {phone: phone.value};
      saveOut.replaceChildren(h("p", {class: "note"}, t("track.done"), " ", h("a", {href: "#/mine"}, t("search.mine")),
        data.storage === "temporary" ? h("span", {text: " " + t("save.temporary")}) : null));
    } catch (error) {
      saveOut.replaceChildren(h("p", {class: "note warn", text: error.message}));
    } finally { saveBtn.disabled = false; }
  }}, h("div", {class: "field"}, h("label", {for: "save-phone", text: t("save.phone")}), phone),
  h("div", {class: "field"}, h("label", {for: "save-applied", text: t("save.applied")}), trackPicker.element),
  h("div", {class: "field"}, h("label", {for: "save-label", text: t("save.label")}), label), saveBtn, saveOut);
  const trackButton = h("button", {class: "btn filled big", type: "button", onclick: () => {
    saveForm.hidden = false; trackButton.hidden = true; phone.focus(); }}, t("track.button"));
  let why = null;
  if (p.citizen_area && (p.violations || []).length) {
    why = h("section", {class: "card stack", style: {gap: "8px", borderColor: "var(--error)"}},
      h("h2", {text: t("v.why")}), violationTable(p.violations, p.au2, true), h("p", {class: "small muted", text: t("cv.note")}));
  } else if (p.au2 && p.pilot && !p.citizen_area) {
    try {
      const cs = await api("/api/tool/cases?au2=" + p.au2);
      const ids = new Set([...p.inside, ...p.near.filter(r => r.distance_m <= 30)].map(r => r.parcel_id));
      const hits = (cs.violations || []).flatMap(v => v.rows.filter(r => ids.has(r.parcel_id) || ids.has(r.related))
        .map(r => ({...r, n: v.n})));
      if (hits.length) why = h("section", {class: "card stack", style: {gap: "8px", borderColor: "var(--error)"}},
        h("h2", {text: t("v.why")}), violationTable(hits, p.au2, true), h("p", {class: "small muted", text: t("v.note")}));
    } catch { /* the explanation is optional */ }
  }
  const save = card(t("track.title"), h("p", {class: "small muted", style: {marginBottom: "16px"}, text: t("track.text")}), trackButton, saveForm);
  if (!paint(token, back("#/citizen"),
    h("section", {class: "page-head"},
      h("div", null, h("h1", {text: t("point.title", {lat: c.lat, lon: c.lon})}), h("p", {text: [p.place, p.province].filter(Boolean).join(", ")}))),
    p.pilot || p.citizen_area ? null : h("p", {class: "note", style: {marginBottom: "16px"}, text: t("point.notPilot")}),
    h("div", {class: "split"},
      h("div", {class: "stack"}, why, h("section", {class: "card"}, mapBox), inside, history, near),
      h("div", {class: "stack"}, compare, save, lettersCard({coords: `${c.lat}, ${c.lon}`, place: [p.place, p.province].filter(Boolean).join(", "),
        parcel: (p.inside.find(r => r.is_current !== false) || {}).parcel_id}))))) return;
  const map = baseMap(mapBox);
  map.setView([c.lat, c.lon], 17);
  const shapes = L.featureGroup().addTo(map);
  for (const r of p.inside) {
    if (!r.geometry) continue;
    const current = r.is_current !== false;
    L.geoJSON(r.geometry, {style: {color: cssVar(current ? "--primary" : "--outline"), weight: 2, dashArray: current ? null : "6 4",
      fillOpacity: current ? 0.15 : 0.03}}).bindTooltip(r.parcel_id).addTo(shapes);
  }
  L.circleMarker([c.lat, c.lon], {radius: 7, color: cssVar("--surface-lowest"), weight: 2, fillColor: cssVar("--accent"), fillOpacity: 1}).addTo(map);
  if (shapes.getLayers().length) map.fitBounds(shapes.getBounds(), {maxZoom: 18, padding: [20, 20]});
}

function changeText(ch) {
  return t("change." + ch.kind, {parcel: ch.parcel_id, after: ch.after || ""});
}
function minePage(token) {
  const phone = h("input", {id: "mine-phone", inputmode: "tel", autocomplete: "tel", value: session?.phone || ""});
  const out = h("div", {class: "stack"});
  const laterOf = pt => (pt.after || []).find(e => e.kind === "decision" || e.kind === "registered");
  const render = data => {
    if (!data.known) { out.replaceChildren(h("p", {class: "note", text: t("mine.unknown")})); return; }
    if (!data.points.length) { out.replaceChildren(h("p", {class: "note", text: t("mine.none")})); return; }
    const rows = data.points.map(pt => {
      const later = laterOf(pt);
      const ctx = {coords: `${pt.lat}, ${pt.lon}`, place: pt.place, appDate: pt.applied_on, later: later?.parcel_id,
        laterDate: later?.date, status: pt.my_status ? t("mine.status." + pt.my_status) : null};
      const letterButton = type => h("button", {class: "btn tonal", type: "button", onclick: async e => {
        const button = e.currentTarget; button.disabled = true;
        try { await downloadLetter(type, ctx); } finally { button.disabled = false; }
      }}, svgIcon(ICON.download), t(`letter.${type}.name`));
      return h("tr", null,
        h("td", null, h("a", {href: `#/point/${pt.lat},${pt.lon}`, style: {fontWeight: 500}}, pt.label || `${pt.lat}, ${pt.lon}`),
          h("div", {class: "small muted num", text: `${pt.lat}, ${pt.lon}${pt.place ? " · " + pt.place : ""}`})),
        h("td", {class: "num", text: pt.applied_on || "—"}),
        h("td", null, statusBadge(pt.my_status === "refused" ? "refused" : pt.my_status === "pending" ? "progress" : "unknown",
          t("mine.status." + (pt.my_status || "unknown"))), pt.my_status_date ? h("div", {class: "small muted num", text: pt.my_status_date}) : null),
        h("td", {class: "small"}, (pt.after || []).length ? h("ol", {class: "timeline", style: {margin: 0}}, pt.after.slice(0, 5).map(e =>
          h("li", {class: ["decision", "registered"].includes(e.kind) ? "key" : ""}, h("span", {class: "when", text: e.date}),
            h("strong", {text: t("event." + e.kind)}), " · ", h("a", {href: "#/parcel/" + e.parcel_id}, e.parcel_id),
            e.officer ? h("span", {class: "muted", text: " · " + e.officer}) : null)))
          : h("span", {class: "muted", text: t("mine.afterNone")})),
        h("td", null, later ? h("div", {class: "stack", style: {gap: "6px"}},
          h("span", {class: "badge warn", text: t("mine.otherGot")}), letterButton("later"),
          pt.my_status === "refused" ? letterButton("complaint") : null) : letterButton("clarify")));
    });
    out.replaceChildren(h("section", {class: "card"}, h("div", {class: "table-wrap"}, h("table", null,
      h("thead", null, h("tr", null, ["colPlace", "colApplied", "colStatus", "colAfter", "colLetter"].map(k => h("th", {text: t("mine." + k)})))),
      h("tbody", null, rows)))),
      data.points.some(pt => pt.demo) ? h("p", {class: "note", text: t("mine.demo")}) : null,
      data.storage === "temporary" ? h("p", {class: "small muted", text: t("save.temporary")}) : null);
  };
  const button = h("button", {class: "btn filled big", type: "submit"}, t("mine.button"));
  const form = h("form", {class: "search-row", onsubmit: async event => {
    event.preventDefault();
    button.disabled = true;
    try {
      const data = await post("/api/tool/watch/list", {phone: phone.value});
      session = {phone: phone.value};
      render(data);
    } catch (error) {
      out.replaceChildren(h("p", {class: "note warn", text: error.message}));
    } finally { button.disabled = false; }
  }}, h("div", {class: "field"}, h("label", {for: "mine-phone", text: t("save.phone")}), phone), button);
  paint(token, back("#/citizen"),
    h("section", {class: "page-head"}, h("div", null, h("h1", {text: t("mine.title")}), h("p", {text: t("mine.text")}))),
    h("section", {class: "card stack", style: {marginBottom: "16px"}}, form),
    out);
  if (session) form.requestSubmit();
}

// ------------------------------------------------------------------------------------------- officer
async function officerPage(token, au2, name) {
  const o = await api(`/api/tool/officer?au2=${encodeURIComponent(au2)}&name=${encodeURIComponent(name)}`);
  if (!o.found) return paint(token, back("#/citizen"), h("p", {class: "note", text: t("op.notFound")}));
  const prof = o.profile || {}, peers = o.peer_median || {};
  const metrics = [["parcels", "n", false], ["active_days", "n", false], ["max_parcels_day", "n", true], ["before_app_share", "p", true],
    ["noncompetitive_share", "p", true], ["flagged_share", "p", true], ["high_value_share", "p", true]];
  const compare = h("div", null, h("p", {class: "small muted", style: {marginBottom: "8px"}, text: t("peer.intro", {n: num(o.peers)})}),
    metrics.map(([m, kind, risky]) => {
      const value = Number(prof[m]), peers = (o.peer_values || {})[m] || [], med = Number((o.peer_median || {})[m]);
      if (!Number.isFinite(value)) return null;
      const fmt = v => kind === "p" ? share(v) : num(v);
      const n = peers.length + 1;
      const above = peers.filter(v => v > value).length, equal = peers.filter(v => v === value).length;
      const rank = above + 1, pct = peers.length ? (peers.length - above - equal / 2) / peers.length : 0.5;
      let diff = t("peer.similar");
      if (kind === "n" && med > 0) {
        const ratio = value / med;
        if (ratio >= 1.5) diff = t("peer.times", {x: num(ratio, ratio < 10 ? 1 : 0)});
        else if (ratio <= 1 / 1.5) diff = t("peer.timesLess", {x: num(1 / Math.max(ratio, 0.001), 1)});
      } else if (kind === "p" && Number.isFinite(med) && Math.abs(value - med) >= 0.02) {
        diff = t("peer.points", {sign: value > med ? "+" : "−", x: num(Math.abs(value - med) * 100)});
      }
      const top = risky && pct >= 0.9 && value > med;
      const pos = x => `${(Math.min(1, Math.max(0, x)) * 100).toFixed(1)}%`;
      return h("div", {class: "peer-row"},
        h("div", null, h("strong", {text: t("metric." + m)}), h("div", {class: "small muted", text: t("peerDesc." + m)})),
        h("div", {class: "peer-figs"}, h("span", {class: "peer-value num", text: fmt(value)}),
          h("span", {class: "small muted", text: t("peer.median", {v: Number.isFinite(med) ? fmt(med) : "—"})}),
          h("span", {class: top ? "badge warn" : "badge plain", text: diff}), top ? h("span", {class: "badge warn", text: t("peer.top")}) : null),
        h("div", {class: "peer-strip", role: "img", "aria-label": t("peer.rank", {n: num(n), r: num(rank)})},
          h("span", {class: "peer-track"}),
          peers.map((v, i) => h("span", {class: "peer-dot", style: {left: pos(peers.length > 1 ? i / (peers.length - 1) : 0.5)}, "data-tip": fmt(v)})),
          h("span", {class: "peer-median", style: {left: "50%"}}),
          h("span", {class: "peer-me", style: {left: pos(pct)}, "data-tip": `${o.name}: ${fmt(value)}`})),
        h("div", {class: "peer-axis small muted"}, h("span", {text: t("peer.low")}),
          h("span", {style: {fontWeight: 500, color: "var(--on-surface)"}, text: t("peer.rank", {n: num(n), r: num(rank)})}), h("span", {text: t("peer.high")})));
    }));
  const years = Object.entries(o.by_year || {});
  const maxYear = Math.max(1, ...years.map(([, v]) => v));
  const yearChart = years.length ? h("div", null,
    h("div", {class: "columns"}, years.map(([y, v]) => h("div", null, h("i", {style: {height: `${(v / maxYear) * 100}%`}, "data-tip": `${y}: ${num(v)}`})))),
    h("div", {class: "columns-axis"}, years.map(([y], i) => h("span", {text: i % Math.ceil(years.length / 5) === 0 || i === years.length - 1 ? y : ""})))) : null;
  const decisionRow = r => h("tr", null,
    h("td", null, h("a", {href: "#/parcel/" + r.parcel_id, class: "num"}, r.parcel_id)),
    h("td", {text: r.app_type || ""}), h("td", null, statusBadge(r.status_class)),
    h("td", {class: "num", text: dateText(r.app_status_date || r.decision_date)}), h("td", {class: "num", text: num(r.n_signals)}));
  const table = rows => h("div", {class: "table-wrap"}, h("table", null,
    h("thead", null, h("tr", null, ["colParcel", "colType", "colStatus", "colDate", "colSignals"].map((c, i) =>
      h("th", {class: i >= 3 ? "num" : null, text: t("op." + c)})))),
    h("tbody", null, rows.map(decisionRow))));
  const active = o.decisions.filter(r => r.status_class === "progress" || r.status_class === "refused");
  const all = o.decisions.slice(0, 40);
  const statusChips = h("div", {class: "chips"}, ["progress", "refused", "granted"].map(s =>
    h("span", {class: `badge status-${s}`}, `${t("status." + s)}: ${num(o.by_status[s])}`)));
  paint(token, back("#/citizen"),
    h("section", {class: "page-head"},
      h("div", null, h("h1", {text: o.name}), h("p", {text: `${t("op.title")} · ${t("op.subtitle", {place: o.place || "", province: o.province || ""})}`})),
      h("div", {class: "stack", style: {gap: "8px", alignItems: "flex-end"}}, statusChips,
        h("a", {class: "btn outlined", href: `#/hom/${au2}/${encodeURIComponent(name)}`}, t("hom.open")))),
    h("p", {class: "note", style: {marginBottom: "16px"}, text: t("op.coverage", {crawled: num(o.coverage.area_crawled), n: num(o.coverage.officer_parcels)})}),
    h("div", {class: "split"},
      h("div", {class: "stack"},
        card(t("peer.title"), compare),
        card(`${t("op.byStatus")}: ${t("status.progress")}, ${t("status.refused")}`, active.length ? table(active) : h("p", {class: "small muted", text: t("value.missing")})),
        card(t("op.decisions"), table(all), o.decisions.length > all.length ? h("p", {class: "small muted", text: t("op.more", {n: num(o.decisions.length - all.length)})}) : null)),
      h("div", {class: "stack"},
        yearChart ? card(t("op.byYear"), yearChart) : null,
        card(t("op.companies"), o.companies.length ? h("ul", {class: "list"}, o.companies.map(c => h("li", null, h("span", {text: c.name}),
          h("span", {class: "num muted", text: num(c.parcels)})))) : h("p", {class: "small muted", text: t("value.missing")})),
        card(t("section.officer"), homBlock(o.hom, false)))));
  api(`/api/tool/declarations?officer=${encodeURIComponent(name)}&au2=${encodeURIComponent(au2)}`).then(decl => {
    if (token !== routeToken) return;
    const years = decl.years || [];
    const mnt = v => Number.isFinite(v) ? t("value.mnt", {n: num(v)}) : "—";
    const body = years.length ? [h("p", {class: "small muted", style: {marginBottom: "8px"}, text: t("decl.note", {name: decl.hom_name || ""})}),
      h("div", {class: "table-wrap"}, h("table", null,
        h("thead", null, h("tr", null, ["colYear", "colPosition", "colAssets", "colChange", "colIncome"].map((k, i) =>
          h("th", {class: i >= 2 ? "num" : null, text: t("decl." + k)})))),
        h("tbody", null, years.map(y => h("tr", null, h("td", {class: "num", text: String(y.year)}),
          h("td", {class: "small", text: [y.position, y.organization].filter(Boolean).join(", ")}),
          h("td", {class: "num", text: mnt(y.assets_total)}), h("td", {class: "num", text: mnt(y.assets_change)}),
          h("td", {class: "num", text: mnt(y.income_cumulative)}))))))]
      : [h("p", {class: "small muted", text: t("decl.none")})];
    const split = view.querySelector(".split");
    if (split) view.insertBefore(card(t("decl.title"), body), split);
  }).catch(() => {});
  if (token === routeToken) view.insertBefore(card(t("v.officerTitle"),
    (o.violations || []).length ? [violationTable(o.violations, au2, true),
      h("p", {class: "small muted", style: {marginTop: "8px"}, text: t(o.violations[0].scheme === "citizen" ? "cv.note" : "v.note")})]
      : h("p", {class: "small muted", text: t("v.officerNone")})),
  view.querySelector(".split"));
}

// ------------------------------------------------------------------------------------------- ХОМ
async function homPage(token, au2, name) {
  const [decl, o] = await Promise.all([
    api(`/api/tool/declarations?officer=${encodeURIComponent(name)}&au2=${encodeURIComponent(au2)}`),
    api(`/api/tool/officer?au2=${encodeURIComponent(au2)}&name=${encodeURIComponent(name)}`).catch(() => ({found: false}))]);
  const years = (decl.years || []).slice().sort((a, b) => a.year - b.year)
    .map((y, i, all) => ({...y, yoy: i && Number.isFinite(y.assets_total) && Number.isFinite(all[i - 1].assets_total)
      ? y.assets_total - all[i - 1].assets_total : null}));
  const head = h("section", {class: "page-head"},
    h("div", null, h("h1", {text: t("hom.title")}), h("p", {text: t("hom.subtitle", {hom: decl.hom_name || "—", officer: name})})),
    h("a", {class: "btn outlined", href: `#/officer/${au2}/${encodeURIComponent(name)}`}, t("hom.officerPage")));
  if (!years.length) return paint(token, back(`#/officer/${au2}/${encodeURIComponent(name)}`), head, h("p", {class: "note", text: t("hom.none")}));
  const mnt = v => Number.isFinite(v) ? t("value.mnt", {n: num(v)}) : "—";
  const income = y => (Number(y.income_declarant) || 0) + (Number(y.income_family) || 0);
  const first = years[0], last = years[years.length - 1];
  const decisionsByYear = o.by_year || {};
  const tiles = h("div", {class: "grid", style: {marginBottom: "16px"}},
    [[t("hom.assets", {year: last.year}), mnt(last.assets_total)],
     [t("hom.growth", {from: first.year, to: last.year}), mnt((Number(last.assets_total) || 0) - (Number(first.assets_total) || 0))],
     [t("hom.income"), mnt(last.income_cumulative)]].map(([label, value]) =>
      h("section", {class: "card"}, h("h3", {text: label}), h("p", {class: "num", style: {fontSize: "var(--fs-l)", fontWeight: 500, marginTop: "8px"}, text: value}))));
  const maxAssets = Math.max(1, ...years.map(y => Number(y.assets_total) || 0));
  const chart = card(t("hom.chart"), h("div", {class: "columns"}, years.map(y => h("div", null,
    h("i", {style: {height: `${((Number(y.assets_total) || 0) / maxAssets) * 100}%`}, "data-tip": `${y.year}: ${mnt(y.assets_total)}`})))),
    h("div", {class: "columns-axis"}, years.map(y => h("span", {text: String(y.year)}))));
  const table = card(t("hom.byYear"), h("div", {class: "table-wrap"}, h("table", null,
    h("thead", null, h("tr", null, ["year", "position", "income", "realEstate", "land", "vehicles", "savings", "loans", "total", "change", "sinceFirst", "decisions"]
      .map((k, i) => h("th", {class: i >= 2 ? "num" : null, text: t("hom.col." + k)})))),
    h("tbody", null, years.map(y => h("tr", null,
      h("td", {class: "num", text: String(y.year)}), h("td", {class: "small", text: [y.position, y.organization].filter(Boolean).join(", ")}),
      h("td", {class: "num", text: mnt(income(y))}), h("td", {class: "num", text: mnt(y.real_estate_value)}),
      h("td", {class: "num", text: mnt(y.land_value)}), h("td", {class: "num", text: mnt(y.vehicles_value)}),
      h("td", {class: "num", text: mnt(y.savings)}), h("td", {class: "num", text: mnt(y.loans)}),
      h("td", {class: "num", style: {fontWeight: 500}, text: mnt(y.assets_total)}), h("td", {class: "num", text: mnt(y.yoy)}),
      h("td", {class: "num", text: mnt(y.assets_change)}),
      h("td", {class: "num", text: num(decisionsByYear[String(y.year)] || 0)})))))));
  const over = years.filter(y => Number.isFinite(y.yoy) && y.yoy > income(y) && income(y) > 0);
  const cumulative = Number.isFinite(last.assets_change) && Number.isFinite(last.income_cumulative) && years.length > 1
    ? t(last.assets_change > last.income_cumulative ? "hom.cumulativeOver" : "hom.cumulativeOk",
        {from: first.year, to: last.year, change: mnt(last.assets_change), income: mnt(last.income_cumulative)}) : null;
  const riskRows = (o.violations || []).length;
  const compare = card(t("hom.compare"),
    h("ul", {class: "list"},
      over.length ? over.map(y => h("li", null, h("span", {class: "badge warn", text: String(y.year)}),
        h("span", {text: t("hom.growthOverIncome", {year: y.year, change: mnt(y.yoy), income: mnt(income(y))})})))
        : h("li", {text: t("hom.growthOk")}),
      cumulative ? h("li", {style: last.assets_change > last.income_cumulative ? {fontWeight: 500} : null, text: cumulative}) : null,
      o.found ? h("li", null, h("span", {text: t("hom.decisions", {n: num(o.coverage?.officer_parcels || 0)})})) : null,
      o.found ? h("li", null, h("a", {href: `#/officer/${au2}/${encodeURIComponent(name)}`}, t("hom.risks", {n: num(riskRows)}))) : null),
    h("p", {class: "small muted", style: {marginTop: "8px"}, text: t("hom.note")}));
  const texts = card(t("hom.text"), kv([[t("hom.landText"), last.land_text], [t("hom.vehiclesText"), last.vehicles_text],
    [t("hom.investmentsText"), last.investments_text]]));
  paint(token, back(`#/officer/${au2}/${encodeURIComponent(name)}`), head, tiles,
    h("div", {class: "split"}, h("div", {class: "stack"}, compare, table), h("div", {class: "stack"}, chart, texts)));
}

// ------------------------------------------------------------------------------------------- journalist
function loadWeights() {
  try {
    const saved = JSON.parse(store.get("gazar-weights", "{}"));
    return Object.fromEntries(COMPONENTS.map(c => [c, Number.isFinite(saved[c]) ? saved[c] : 1]));
  } catch { return Object.fromEntries(COMPONENTS.map(c => [c, 1])); }
}
function cellScore(cell, weights) {
  let sum = 0, total = 0;
  for (const c of COMPONENTS) {
    const p = cell.pct[c];
    if (p == null || !weights[c]) continue;
    sum += weights[c] * p;
    total += weights[c];
  }
  return total ? sum / total : null;
}
function stackBar(cell, weights) {
  const total = COMPONENTS.reduce((s, c) => s + (cell.pct[c] == null ? 0 : weights[c]), 0) || 1;
  return h("div", {class: "stackbar"}, COMPONENTS.filter(c => cell.pct[c] && weights[c]).map(c =>
    h("i", {style: {width: `${(weights[c] * cell.pct[c]) / total}%`, background: `var(--series-${c})`},
      "data-tip": `${t("comp." + c)}: ${t("u.score", {p: num(cell.pct[c])})}\n${t("u.share", {count: num(cell.counts[c]), p: share(cell.shares[c], 1)})}`})));
}
function seededRandom(seed) {
  return () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
}
function topTenStability(cells, weights, runs = 200) {
  const random = seededRandom(20261128);
  const gauss = () => Math.sqrt(-2 * Math.log(random() || 1e-9)) * Math.cos(2 * Math.PI * random());
  const counts = new Map();
  for (let r = 0; r < runs; r++) {
    const w = Object.fromEntries(COMPONENTS.map(c => [c, weights[c] * Math.exp(gauss() * 0.5)]));
    cells.map(c => [c.id, cellScore(c, w)]).sort((a, b) => b[1] - a[1]).slice(0, 10)
      .forEach(([id]) => counts.set(id, (counts.get(id) || 0) + 1));
  }
  return id => (counts.get(id) || 0) / runs;
}

async function journalistPage(token, params) {
  const au2 = areaCode();
  const since = SINCE_OPTIONS.includes(params.get("since")) ? params.get("since") : store.get("gazar-since", "2016");
  const data = await api(`/api/tool/index?au2=${au2}&since=${since}`);
  const weights = loadWeights();
  const ranked = data.cells.filter(c => c.index != null);
  const list = h("ol", {class: "rank-list"});
  const mapBox = h("div", {class: "map", role: "img", "aria-label": t("j.map")});
  const summary = h("p", {class: "small muted"});
  const rectangles = new Map();
  let order = [];

  function redraw() {
    order = ranked.map(c => ({cell: c, score: cellScore(c, weights)})).sort((a, b) => (b.score ?? -1) - (a.score ?? -1));
    const stable = topTenStability(ranked, weights);
    list.replaceChildren(...order.slice(0, 40).map(({cell, score}, i) => {
      const freq = i < 10 ? stable(cell.id) : null;
      const item = h("li", {"data-cell": cell.id, tabindex: "0"},
        h("span", {class: "rank", text: String(i + 1)}),
        h("span", null, h("strong", {text: t("j.cellLabel", {rank: i + 1})}), " ",
          freq != null ? h("span", {class: freq >= 0.7 ? "badge plain primary" : "badge plain", "data-tip": t("j.stableNote", {p: num(freq * 100)}),
            text: freq >= 0.7 ? t("j.stable") : t("j.unstable")}) : null),
        h("span", {class: "score", text: num(score, 1)}),
        stackBar(cell, weights),
        h("span", {class: "meta"}, h("span", {text: t("j.parcels", {n: num(cell.n)})}),
          h("a", {href: `#/unit/${au2}/${cell.id}?since=${since}`, onclick: e => e.stopPropagation()}, t("j.open"))));
      item.addEventListener("click", () => focusCell(cell.id));
      item.addEventListener("keydown", e => { if (e.key === "Enter") location.hash = `#/unit/${au2}/${cell.id}?since=${since}`; });
      return item;
    }));
    const scores = new Map(order.map(o => [o.cell.id, o.score]));
    for (const [id, rect] of rectangles) rect.setStyle({fillColor: rampColor(scores.get(id) ?? null)});
  }
  function focusCell(id) {
    list.querySelectorAll("li").forEach(li => li.classList.toggle("active", li.dataset.cell === id));
    const rect = rectangles.get(id);
    if (rect) { rect.openPopup(); }
  }

  const sinceSelect = h("select", {id: "since", onchange: e => { store.set("gazar-since", e.target.value); location.hash = `#/journalist?since=${e.target.value}`; }},
    SINCE_OPTIONS.map(y => h("option", {value: y, selected: y === since}, y)));
  const weightInputs = h("div", {class: "weights"}, COMPONENTS.map(c => {
    const out = h("output", {text: String(weights[c])});
    const input = h("input", {type: "range", min: "0", max: "3", step: "1", value: String(weights[c]), "aria-label": t("comp." + c)});
    input.addEventListener("input", () => { weights[c] = Number(input.value); out.textContent = input.value;
      store.set("gazar-weights", JSON.stringify(weights)); redraw(); });
    return h("label", {"data-tip": t("compDesc." + c)}, h("i", {style: {background: `var(--series-${c})`}}), t("comp." + c), input, out);
  }));
  const reset = h("button", {class: "btn text", type: "button", onclick: () => {
    COMPONENTS.forEach(c => { weights[c] = 1; }); store.set("gazar-weights", JSON.stringify(weights));
    weightInputs.querySelectorAll("input").forEach(i => { i.value = "1"; i.nextSibling.textContent = "1"; }); redraw(); }}, t("j.reset"));
  const legend = h("div", {class: "legend"}, COMPONENTS.map(c => h("span", {"data-tip": t("compDesc." + c)},
    h("i", {style: {background: `var(--series-${c})`}}), t("comp." + c))));
  const rampLegend = h("div", {class: "ramp-legend"}, t("j.legend"), [1, 2, 3, 4, 5].map(i =>
    h("i", {style: {background: `var(--ramp-${i})`}, "data-tip": `${(i - 1) * 20}–${i * 20}`})), h("i", {style: {background: "var(--ramp-none)"}}),
    h("span", {text: t("j.small", {n: data.min_parcels})}));
  summary.textContent = t("j.summary", {parcels: num(data.parcels), eligible: num(data.eligible)});
  const table = () => {
    const rows = order.slice(0, 40).map(({cell, score}, i) => ({rank: i + 1, cell: cell.id, score: Math.round(score * 10) / 10, parcels: cell.n,
      ...Object.fromEntries(COMPONENTS.map(c => [c, cell.pct[c]]))}));
    downloadCsv(`gazar-index-${au2}-${since}.csv`, rows);
  };
  if (!paint(token,
    h("section", {class: "page-head"},
      h("div", null, h("h1", {text: t("j.title")}), h("p", {text: t("j.subtitle", {place: data.place || ""})})),
      areaSwitch(() => route())),
    journalistNav("pilot"),
    h("div", {class: "toolbar"},
      h("label", {for: "since"}, t("j.since"), sinceSelect), summary,
      h("button", {class: "btn text", type: "button", onclick: table}, svgIcon(ICON.download), t("u.download"))),
    data.mode === "counts" ? h("p", {class: "note warn", style: {marginBottom: "16px"}, text: t("j.countsMode")}) : null,
    h("div", {class: "stack"},
      h("details", {class: "card"}, h("summary", {text: t("j.method")}), h("p", {class: "small", text: t("j.methodText")}),
        h("ul", {class: "list"}, COMPONENTS.map(c => h("li", null, h("span", null, h("strong", {text: t("comp." + c)})), h("span", {class: "small muted", text: t("compDesc." + c)}))))),
      h("details", {class: "card"}, h("summary", {text: t("j.weights")}), weightInputs, reset),
      h("div", {class: "split"},
        h("section", {class: "card"}, mapBox, rampLegend),
        h("section", {class: "card"}, h("h2", {text: t("j.list")}), legend, h("div", {style: {height: "8px"}}), list))))) return;
  const map = baseMap(mapBox);
  const bounds = [];
  for (const cell of data.cells) {
    const [s, w, n, e] = cell.bounds;
    const rect = L.rectangle([[s, w], [n, e]], {weight: 0.5, color: cssVar("--outline"), fillOpacity: cell.index == null ? 0.25 : 0.7,
      fillColor: rampColor(cell.index)}).addTo(map);
    rect.bindTooltip(`${t("j.parcels", {n: num(cell.n)})}${cell.index != null ? " · " + t("j.score") + " " + num(cell.index, 1) : ""}`, {sticky: true});
    const link = h("a", {href: `#/unit/${au2}/${cell.id}?since=${since}`}, t("j.open"));
    rect.bindPopup(h("div", null, h("strong", {text: t("j.parcels", {n: num(cell.n)})}), h("br"), link));
    rect.on("click", () => list.querySelectorAll("li").forEach(li => li.classList.toggle("active", li.dataset.cell === cell.id)));
    rectangles.set(cell.id, rect);
    bounds.push([s, w], [n, e]);
  }
  if (bounds.length) map.fitBounds(bounds, {padding: [16, 16]});
  redraw();
}

// ------------------------------------------------------------------------------------------- unit
async function unitPage(token, au2, cell, params) {
  const since = SINCE_OPTIONS.includes(params.get("since")) ? params.get("since") : "2016";
  const [u, g] = await Promise.all([api(`/api/tool/unit?au2=${au2}&cell=${cell}&since=${since}`),
    api(`/api/tool/graph?au2=${au2}&cell=${cell}&since=${since}`)]);
  if (!u.found) return paint(token, back("#/journalist"), h("p", {class: "note", text: t("u.notFound")}));
  const c = u.cell;
  const rows = h("div", null, COMPONENTS.map(k => h("div", {class: "comp-row"},
    h("span", {class: "label", "data-tip": t("compDesc." + k)}, h("i", {style: {background: `var(--series-${k})`}}), t("comp." + k)),
    h("div", {class: "meter", "data-tip": `${t("comp." + k)}: ${t("u.score", {p: num(c.pct[k])})}`},
      h("i", {style: {width: `${c.pct[k] ?? 0}%`, background: `var(--series-${k})`}})),
    h("span", {class: "vals"}, h("span", {text: t("u.share", {count: num(c.counts[k]), p: share(c.shares[k], 1)})}),
      h("span", {class: "num", text: c.pct[k] == null ? "" : t("u.score", {p: num(c.pct[k])})})))));
  const graphBox = h("div");
  const kindsPresent = [...new Set(g.nodes.map(n => n.kind))];
  const parcelsTable = h("div", {class: "table-wrap"}, h("table", null,
    h("thead", null, h("tr", null, h("th", {text: t("op.colParcel")}), h("th", {text: t("field.registered")}),
      h("th", {text: t("u.components")}), h("th", {text: t("u.officers")}))),
    h("tbody", null, u.parcels.slice(0, 60).map(p => h("tr", null,
      h("td", null, h("a", {href: "#/parcel/" + p.parcel_id, class: "num"}, p.parcel_id)),
      h("td", {class: "num", text: dateText(p.valid_from)}),
      h("td", null, h("span", {class: "legend"}, p.components.map(k => h("span", {"data-tip": t("comp." + k)}, h("i", {style: {background: `var(--series-${k})`}}))))),
      h("td", {text: p.officer || ""}))))));
  const exportRows = () => downloadCsv(`gazar-unit-${au2}-${cell}.csv`, u.parcels.map(p => ({parcel_id: p.parcel_id, valid_from: p.valid_from,
    components: p.components.map(k => t("comp." + k)), landuse: p.landuse_desc, area_m2: p.area_m2, officer: p.officer, company: p.company,
    status: p.status_class ? t("status." + p.status_class) : ""})));
  const mapBox = h("div", {class: "map short", role: "img", "aria-label": t("j.map")});
  if (!paint(token, back(`#/journalist?since=${since}`),
    h("section", {class: "page-head"},
      h("div", null, h("h1", {text: t("u.title", {rank: c.rank ?? "—"})}),
        h("p", {text: t("u.subtitle", {place: u.place || "", n: num(c.n), since})})),
      h("span", {class: "badge primary plain", text: `${t("j.score")} ${num(c.index, 1)}`})),
    h("div", {class: "split"},
      h("div", {class: "stack"},
        card(t("u.components"), rows, h("p", {class: "small muted", style: {marginTop: "8px"}, text: t("signals.note")})),
        card(t("u.network"), networkLegend(kindsPresent, k => t("g." + k)), h("div", {style: {height: "8px"}}), graphBox,
          h("p", {class: "small muted", style: {marginTop: "8px"}, text: `${t("u.networkNote")} ${t("u.showing", {shown: num(g.parcels_shown), total: num(g.parcels_total)})}`}))),
      h("div", {class: "stack"},
        h("section", {class: "card"}, mapBox),
        card(t("u.officers"), u.officers.length ? h("ul", {class: "list"}, u.officers.map(o => h("li", null,
          h("a", {href: `#/officer/${au2}/${encodeURIComponent(o.name)}`}, o.name), h("span", {class: "num muted", text: num(o.parcels)})))) : h("p", {class: "small muted", text: t("u.none")}),
          h("p", {class: "small muted", style: {marginTop: "8px"}, text: t("u.crawled", {n: num(u.crawled)})})),
        card(t("u.companies"), u.companies.length ? h("ul", {class: "list"}, u.companies.map(o => h("li", null, h("span", {text: o.name}),
          h("span", {class: "num muted", text: num(o.parcels)})))) : h("p", {class: "small muted", text: t("u.none")})),
        card(t("u.parcels"), parcelsTable, h("button", {class: "btn text", type: "button", onclick: exportRows, style: {marginTop: "8px"}},
          svgIcon(ICON.download), t("u.download"))))))) return;
  if (g.nodes.length) {
    drawNetwork(graphBox, g, {
      title: t("u.network"),
      label: n => n.kind === "component" ? t("comp." + n.label) : n.kind === "cell" ? t("u.title", {rank: c.rank ?? "—"}) : n.label,
      tip: n => [t("g." + n.kind) + ": " + (n.kind === "component" ? t("comp." + n.label) : n.label),
        n.organization ? `${n.organization}${n.position ? ", " + n.position : ""}` : null,
        n.kind === "official" ? t("officer.homNote") : null].filter(Boolean).join("\n"),
      edgeTip: e => `${e.basis === "name" ? t("g.edgeName") : t("g.edgeKey")}\n${t("g.source", {source: e.source_dataset})}`,
      onOpen: n => {
        if (n.kind === "parcel") location.hash = "#/parcel/" + n.label;
        else if (n.kind === "officer") location.hash = `#/officer/${au2}/${encodeURIComponent(n.label)}`;
      },
    });
  } else {
    graphBox.replaceChildren(h("p", {class: "small muted", text: t("g.empty")}));
  }
  const map = baseMap(mapBox);
  const [s, w, n, e] = c.bounds;
  L.rectangle([[s, w], [n, e]], {color: cssVar("--primary"), weight: 2, fillOpacity: 0.12}).addTo(map);
  map.fitBounds([[s, w], [n, e]], {padding: [24, 24]});
}

// ------------------------------------------------------------------------------------------- boot
document.getElementById("theme-toggle").addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "blue" ? "orange" : "blue";
  document.documentElement.dataset.theme = next;
  store.set("gazar-theme", next);
  route();
});
document.addEventListener("pointermove", event => {
  const target = event.target.closest ? event.target.closest("[data-tip]") : null;
  if (!target || !target.dataset.tip) { tooltip.hidden = true; return; }
  tooltip.textContent = target.dataset.tip;
  tooltip.hidden = false;
  const x = Math.min(event.clientX + 14, window.innerWidth - tooltip.offsetWidth - 8);
  const y = Math.min(event.clientY + 14, window.innerHeight - tooltip.offsetHeight - 8);
  tooltip.style.left = x + "px";
  tooltip.style.top = y + "px";
});
window.addEventListener("hashchange", route);
route();
