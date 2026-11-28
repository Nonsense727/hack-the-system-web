"use strict";

const byId = id => document.getElementById(id);
const element = (tag, text, className) => {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = text;
  if (className) node.className = className;
  return node;
};
const provinceOrder = new Intl.Collator("mn");
const state = {
  periods: [], places: {}, max: null, scores: new Map(), shapes: new Map(), rows: new Map(), nameNotes: new Map(),
  period: null, selected: null, periodVersion: 0, placeVersion: 0, flagVersion: 0,
  nextFlags: null, shown: 0, view: null, extent: null, fitOnOpen: false, page: "atlas", ready: null,
  ranking: [], stability: new Map(), provinces: new Set(), aimag: "", within: false, activeAlert: null, cell: null
};
const palette = ["#f5e7b4", "#edc27e", "#e29a63", "#c76e53", "#923f44"];
const map = L.map("map", {zoomControl: false, zoomSnap: 0.1, zoomDelta: 1,
  minZoom: 3, maxZoom: 19, preferCanvas: true, scrollWheelZoom: false,
  maxBounds: [[28, 65], [66, 142]], maxBoundsViscosity: 0.7
}).setView([46.8, 104.8], 5);
map.attributionControl.setPrefix(false);
map.attributionControl.addAttribution(t("map.boundaryCredit"));
const osmCredit = element("a", t("map.osmCredit"));
osmCredit.href = "https://www.openstreetmap.org/copyright";
const osm = L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
  maxZoom: 19, updateWhenIdle: true, updateWhenZooming: false,
  attribution: osmCredit.outerHTML
});
const graticule = L.layerGroup();
map.createPane("graticule").style.zIndex = 300;
const footprints = L.layerGroup().addTo(map);
const markers = L.layerGroup().addTo(map);
map.createPane("flagPoints");
map.getPane("flagPoints").style.zIndex = 510;
map.createPane("parcelFootprints").style.zIndex = 440;
const flagRenderer = L.svg({pane: "parcelFootprints"}), flagPointRenderer = L.svg({pane: "flagPoints"});

function showError(error) {
  byId("error").textContent = t(Object.hasOwn(mn, "ui." + error.message) ? error.message : "error.read");
  byId("error").hidden = false;
}
async function api(route, params = {}) {
  const query = new URLSearchParams(params);
  if (state.view && route !== "catalog" && !query.has("view")) query.set("view", state.view);
  const response = await fetch("/api/" + route + (query.size ? "?" + query.toString() : ""));
  const result = await response.json();
  if (!response.ok) throw new Error(result.error_key || "error.read");
  return result;
}
async function readSnapshot(route, tag) {
  const response = await fetch("/api/" + route, {cache: "no-store", headers: tag ? {"If-None-Match": tag} : {}});
  if (response.status === 304) return null;
  if (!response.ok) throw new Error("error.refresh");
  return {data: await response.json(), tag: response.headers.get("ETag")};
}
function riskColor(value) {
  if (!Number.isFinite(value)) return "#d5ded1";
  const index = state.max > 0 ? Math.min(1, Math.max(0, value / state.max)) * 4 : 0;
  const left = Math.floor(index);
  const right = Math.min(4, left + 1);
  const channel = (hex, at) => parseInt(hex.slice(at, at + 2), 16);
  const rgb = [1, 3, 5].map(at => Math.round(channel(palette[left], at) * (1 - index + left)
                                                   + channel(palette[right], at) * (index - left)));
  return "rgb(" + rgb.join(",") + ")";
}
function styleFor(code) {
  const selected = code === state.selected;
  return {color: selected ? "#12594c" : "#829889", weight: selected ? 2.4 : 0.7,
    opacity: selected ? 1 : 0.85, fillColor: riskColor(state.scores.get(code)),
    fillOpacity: map.hasLayer(osm) ? 0.42 : 1};
}
function updateBasemap() {
  if (!state.extent || byId("map-view").hidden) return;
  if (!navigator.onLine) byId("basemap-borders").checked = true;
  if (byId("basemap-osm").checked) {
    graticule.remove();
    osm.addTo(map);
  } else {
    osm.remove();
    graticule.addTo(map);
  }
  state.shapes.forEach((shape, code) => shape.setStyle(styleFor(code)));
}
function boundaryBasemap() {
  byId("basemap-borders").checked = true;
  updateBasemap();
}
function placeName(code) { return state.places[code]?.name || state.shapes.get(code)?.feature.properties.boundary_name || t("detail.unknownPlace"); }
function tooltip(code) {
  const tip = element("div");
  tip.append(element("strong", placeName(code)), element("br"), element("span",
    state.scores.has(code) && Number.isFinite(state.scores.get(code))
      ? t("rank.scoreValue", {score: number(state.scores.get(code))}) : t("rank.noScore")));
  if (state.nameNotes.has(code)) tip.append(element("div", state.nameNotes.get(code), "unit-qa"));
  if (state.stability.get(code)?.robust) tip.append(stabilityBadge(state.period));
  return tip;
}
function overview() {
  if (!state.extent) return;
  state.shapes.forEach(polygon => polygon.closeTooltip());
  map.fitBounds(state.extent, {paddingTopLeft: [16, 18], paddingBottomRight: [38, 24], animate: false});
}
function buildMap(collection) {
  const grid = {pane: "graticule", color: "#d6e1d5", weight: 1, interactive: false, opacity: 0.9, dashArray: "2 6"};
  for (let lon = 80; lon <= 125; lon += 5) L.polyline([[39, lon], [56, lon]], grid).addTo(graticule);
  for (let lat = 40; lat <= 54; lat += 2) L.polyline([[lat, 78], [lat, 127]], grid).addTo(graticule);
  const layer = L.geoJSON(collection, {
    style: feature => styleFor(feature.properties.au2),
    onEachFeature: (feature, polygon) => {
      const code = feature.properties.au2;
      const boundaryName = feature.properties.boundary_name;
      const coreName = state.places[code]?.name;
      const normalize = name => name.toLowerCase().replace(/[\s-]+/gu, "");
      if (boundaryName && (!coreName || normalize(coreName) !== normalize(boundaryName))) {
        state.nameNotes.set(code, t("map.boundaryNote", {name: boundaryName}));
      }
      state.shapes.set(code, polygon);
      if (window.matchMedia("(hover: hover)").matches) {
        polygon.bindTooltip(() => tooltip(code), {sticky: true, direction: "top", opacity: 0.96});
      }
      polygon.on("click", () => selectPlace(code, true));
    }
  }).addTo(map);
  state.extent = layer.getBounds();
  if (byId("map-view").hidden) state.fitOnOpen = true;
  else {
    overview();
    updateBasemap();
  }
}
function stabilityBadge(period) {
  const badge = element("span", t("rank.stable"), "stable-badge");
  badge.title = t("rank.stableTip", {when: dateLabel(period)});
  return badge;
}
function updateProvinceOptions(provinces) {
  for (const province of provinces) if (province) state.provinces.add(province);
  const sorted = [...state.provinces].sort(provinceOrder.compare);
  for (const id of ["rank-aimag", "alerts-aimag"]) {
    const menu = byId(id);
    menu.replaceChildren(new Option(t("rank.all"), ""), ...sorted.map(p => new Option(p, p)));
    menu.value = state.aimag;
  }
}
function rankedForScope(rows) {
  const counts = new Map(), ranked = [];
  rows.forEach((row, index) => {
    const province = row.au1_name || state.places[row.au2]?.province || "";
    const local = (counts.get(province) || 0) + 1;
    counts.set(province, local);
    if (!state.aimag || state.aimag === province) {
      ranked.push({row, province, position: state.within ? (province ? local : null) : index + 1});
    }
  });
  if (state.within && !state.aimag) ranked.sort((a, b) => provinceOrder.compare(a.province, b.province));
  return ranked;
}
function drawRanks() {
  const body = byId("ranks");
  const fragment = document.createDocumentFragment();
  state.rows.clear();
  const ranked = rankedForScope(state.ranking);
  ranked.forEach(({row: r, position}) => {
    const row = element("tr");
    const name = element("td");
    const select = element("button", placeName(r.au2), "rank-link");
    select.setAttribute("aria-label", t("rank.choose", {place: placeName(r.au2), score: number(r.risk, 2)}));
    name.append(select);
    if (r.stability?.robust) name.append(stabilityBadge(state.period));
    name.append(element("span", state.places[r.au2]?.province, "rank-province"));
    if (state.nameNotes.has(r.au2)) name.append(element("span", state.nameNotes.get(r.au2), "rank-province"));
    const points = element("td");
    const badge = element("span", number(r.risk, 2), "rank-score");
    badge.style.background = "color-mix(in srgb, " + riskColor(r.risk) + " 36%, white)";
    points.append(badge);
    row.append(element("td", number(position, 0)), name, points);
    row.classList.toggle("selected", r.au2 === state.selected);
    row.addEventListener("click", () => selectPlace(r.au2, true));
    state.rows.set(r.au2, row);
    fragment.append(row);
  });
  body.replaceChildren(fragment);
  byId("empty-ranking").hidden = ranked.length > 0;
  byId("rank-count").textContent = t("rank.count", {count: number(ranked.length)});
  byId("rank-order").textContent = state.within ? t("rank.local") : t("rank.national");
  body.closest(".rank-scroll").scrollTop = 0;
}
function setRankScope(aimag, within) {
  const changedProvince = state.aimag !== aimag;
  state.aimag = aimag;
  state.within = within;
  for (const prefix of ["rank", "alerts"]) {
    byId(prefix + "-aimag").value = aimag;
    byId(prefix + "-within").checked = within;
  }
  drawRanks();
  drawAlerts();
  if (!changedProvince || state.page !== "atlas") return;
  if (!aimag) { overview(); return; }
  const bounds = L.latLngBounds([]);
  for (const [code, shape] of state.shapes) {
    if (state.places[code]?.province === aimag) bounds.extend(shape.getBounds());
  }
  if (bounds.isValid()) map.fitBounds(bounds, {padding: [22, 22], animate: false});
  if (state.places[state.selected]?.province !== aimag) {
    const first = rankedForScope(state.ranking)[0];
    if (first) selectPlace(first.row.au2, false);
    else clearPlace();
  }
}
// The published templates use **bold** for signal names. All other text stays literal.
function publishedText(tag, value) {
  const parent = element(tag);
  (value || "").split(/\*\*([^*]+)\*\*/g).forEach((part, i) => {
    parent.append(i % 2 ? element("strong", part) : document.createTextNode(part));
  });
  return parent;
}
function appendChecklist(parent, items) {
  if (!items?.length) return;
  const list = element("ol");
  items.forEach(item => list.append(publishedText("li", item)));
  parent.append(element("h4", t("detail.checklist")), list);
}
function renderSummary(explanation, campaigns = [], signals = []) {
  const panel = byId("unit-explanation");
  panel.replaceChildren();
  panel.hidden = !explanation && !campaigns.length;
  if (explanation) {
    // The published headline includes a decimal score. Apply the dashboard's numeric format.
    panel.append(element("h3", explanation.headline.replace(/\b\d+\.\d+\b/g, token => number(Number(token)))));
    if (explanation.bullets.length) {
      const list = element("ul");
      for (const bullet of explanation.bullets) {
        const li = publishedText("li", bullet);
        const item = signals.find(s => s.published_name && bullet.startsWith("**" + s.published_name + "**"));
        if (item?.caveat) li.append(element("p", item.caveat, "caveat"));
        list.append(li);
      }
      panel.append(list);
    }
  }
  const byCaveat = new Map();
  for (const c of campaigns) {
    if (!byCaveat.has(c.caveat)) byCaveat.set(c.caveat, []);
    byCaveat.get(c.caveat).push(c);
  }
  for (const [caveat, months] of byCaveat) {
    const note = element("aside", null, "campaign-note");
    note.append(element("strong", t("detail.campaign") + " · " + months.map(c => dateLabel(c.period)).join(", ")));
    if (caveat) note.append(element("p", caveat));
    for (const c of months) {
      const metrics = [];
      if (Number.isFinite(c.weekend_share)) metrics.push(t("detail.weekend", {pct: percentage(c.weekend_share)}));
      if (Number.isFinite(c.active_days)) metrics.push(t("detail.days", {count: number(c.active_days)}));
      if (Number.isFinite(c.max_per_day)) metrics.push(t("detail.peak", {count: number(c.max_per_day)}));
      if (metrics.length) note.append(element("small", (months.length > 1 ? dateLabel(c.period) + " · " : "") + metrics.join(" · ")));
    }
    panel.append(note);
  }
  if (explanation) appendChecklist(panel, explanation.checklist);
}
function renderStability(stability, period) {
  const panel = byId("unit-stability");
  panel.replaceChildren();
  panel.hidden = !Number.isFinite(stability?.top10_freq);
  if (panel.hidden) return;
  if (stability.robust) panel.append(stabilityBadge(period));
  panel.append(t("rank.stability", {pct: percentage(stability.top10_freq)}));
}
function idChips(values) {
  const group = element("div", null, "ids");
  values.forEach(id => group.append(element("code", id)));
  return group;
}
function renderSignals(items) {
  const area = byId("signals");
  if (!items.length) {
    area.replaceChildren(element("p", t("detail.empty"), "empty"));
    return;
  }
  const cards = items.map(item => {
    const card = element("article", null, "signal");
    const labels = element("div", null, "signal-top");
    labels.append(element("span", dateLabel(item.period), "date-badge"));
    const strength = strengthBadge(item.zscore);
    if (strength) labels.append(strength);
    labels.append(element("span", item.contributed
      ? (Number.isFinite(item.contribution) ? t("detail.contribution", {value: number(item.contribution)}) : t("detail.included"))
      : t("detail.additional")));
    card.append(labels, element("h3", signalName(item.id, item.published_name)), publishedText("p", item.sentence || t("detail.noSentence")));
    if (item.caveat) card.append(element("p", item.caveat, "caveat"));
    const licenceSignal = Array.isArray(item.licence_codes);
    const idLabel = licenceSignal ? t("detail.licenceIds") : t("detail.parcelIds");
    const ids = licenceSignal ? item.licence_codes : (item.parcel_ids || []);
    if (ids.length) {
      card.append(element("p", idLabel, "evidence-label"), idChips(ids.slice(0, 3)));
      if (ids.length > 3) {
        const details = element("details");
        details.append(element("summary", t("detail.moreIds", {count: number(ids.length - 3)})), idChips(ids.slice(3)));
        card.append(details);
      }
    } else {
      card.append(element("p", t("detail.noIds"), "caveat"));
    }
    return card;
  });
  area.replaceChildren(...cards);
}
function updatePeriodControl(index) {
  const end = state.periods.length - 1;
  const time = byId("time");
  time.max = Math.max(0, end);
  time.value = index;
  time.disabled = end < 1;
  time.style.setProperty("--played", (end > 0 ? index / end * 100 : 0) + "%");
  byId("prev").disabled = index <= 0;
  byId("next").disabled = index >= end;
  byId("when").textContent = dateLabel(state.periods[index]);
  time.setAttribute("aria-valuetext", dateLabel(state.periods[index]));
}
async function changePeriod(index, targetCode = null) {
  const version = ++state.periodVersion;
  if (!byId("map-view").hidden) state.placeVersion++;
  state.flagVersion++;
  if (!targetCode) setAlertContext(null);
  const previous = state.selected;
  state.period = state.periods[index];
  state.cell = null;
  updatePeriodControl(index);
  loadCells();
  byId("error").hidden = true;
  clearFlags();
  state.scores.clear();
  state.stability.clear();
  state.ranking = [];
  state.shapes.forEach((shape, code) => shape.setStyle(styleFor(code)));
  drawRanks();
  if (!byId("map-view").hidden) {
    clearChecks();
    renderSummary(null);
    renderStability(null);
    byId("signals").replaceChildren(element("p", t("common.loading"), "empty"));
  }
  try {
    const rows = await api("period", {period: state.period});
    if (version !== state.periodVersion) return;
    state.scores = new Map(rows.map(r => [r.au2, r.risk]));
    state.stability = new Map(rows.map(r => [r.au2, r.stability]));
    state.ranking = rows.filter(r => Number.isFinite(r.risk));
    state.shapes.forEach((shape, code) => shape.setStyle(styleFor(code)));
    drawRanks();
    const next = targetCode || (state.rows.has(previous) ? previous : rankedForScope(state.ranking)[0]?.row.au2);
    if (next) await selectPlace(next, !!targetCode);
    else clearPlace();
  } catch (error) {
    if (version === state.periodVersion) showError(error);
  }
}
function clearPlace() {
  const previous = state.selected;
  state.selected = null;
  state.cell = null;
  state.shapes.get(previous)?.setStyle(styleFor(previous));
  if (state.page !== "atlas") return;
  state.placeVersion++;
  state.flagVersion++;
  setAlertContext(null);
  clearFlags();
  byId("flag-status").textContent = t("flags.choose");
  byId("unit-location").textContent = state.period ? dateLabel(state.period) : "";
  byId("unit-title").textContent = t("detail.choose");
  byId("unit-qa").hidden = true;
  byId("unit-score").textContent = t("common.missing");
  clearChecks();
  renderStability(null);
  renderSummary(null);
  renderSignals([]);
}
async function selectPlace(code, zoom, cell = null) {
  if (!state.period && !state.activeAlert) return;
  state.cell = cell;
  if (state.activeAlert && state.activeAlert.au2 !== code) setAlertContext(null);
  const previous = state.selected;
  state.selected = code;
  const oldShape = state.shapes.get(previous);
  oldShape?.closeTooltip();
  oldShape?.setStyle(styleFor(previous));
  state.rows.get(previous)?.classList.remove("selected");
  state.rows.get(code)?.classList.add("selected");
  const shape = state.shapes.get(code);
  shape?.setStyle(styleFor(code)).bringToFront();
  if (zoom && shape) map.fitBounds(shape.getBounds(), {padding: [28, 28], maxZoom: 14, animate: false});
  if (byId("map-view").hidden) return;
  loadFlags();
  return showPlaceDetail(code, state.period || state.activeAlert.month || state.activeAlert.period, state.scores.get(code));
}
async function showPlaceDetail(code, period, score, fallbackName, view) {
  const version = ++state.placeVersion;
  clearChecks();
  refreshChecks(code, period, version);
  if (typeof refreshOfficers === "function") refreshOfficers(code, version);
  if (typeof refreshAuctions === "function") refreshAuctions(code, version);
  byId("unit-title").textContent = state.places[code]?.name || fallbackName || placeName(code);
  byId("unit-location").textContent = [state.places[code]?.province, dateLabel(period)].filter(Boolean).join(" · ");
  const note = state.nameNotes.get(code) || (state.shapes.size && !state.shapes.has(code) ? t("map.noBoundary") : "");
  byId("unit-qa").textContent = note;
  byId("unit-qa").hidden = !note;
  byId("unit-score").textContent = number(score, 2);
  renderSummary(null);
  renderStability(null);
  byId("signals").replaceChildren(element("p", t("common.loading"), "empty"));
  try {
    const result = await api("detail", {period, au2: code, ...(view ? {view} : {})});
    if (version === state.placeVersion) {
      byId("unit-score").textContent = number(result.risk, 2);
      renderStability(result.stability, result.period);
      renderSummary(result.explanation, result.campaigns, result.signals);
      renderSignals(result.signals);
    }
  } catch (error) { if (version === state.placeVersion) showError(error); }
}
function clearFlags() {
  markers.clearLayers();
  footprints.clearLayers();
  state.nextFlags = null;
  state.shown = 0;
  byId("more-flags").hidden = true;
}
function flagPopup(properties) {
  const panel = element("div");
  const label = properties.licence_code ? t("flags.licence", {id: properties.licence_code})
    : (properties.parcel_id ? t("flags.parcel", {id: properties.parcel_id}) : t("flags.point"));
  panel.append(element("strong", label), element("p", signalName(properties.signal_id)), element("p", dateLabel(properties.period)));
  if (properties.description) panel.append(element("p", properties.description));
  if (properties.parcel_id && typeof parcelSourceActions === "function") panel.append(parcelSourceActions(properties.parcel_id));
  return panel;
}
function drawFlag(feature) {
  const p = feature.properties;
  const geometry = L.geoJSON(feature, {
    pane: "parcelFootprints", renderer: flagRenderer,
    style: {color: "#842f2c", weight: 1.7, fillColor: "#ed8354", fillOpacity: 0.55},
    pointToLayer: (_, point) => L.circleMarker(point, {pane: "parcelFootprints", renderer: flagRenderer, radius: 4, color: "#842f2c", weight: 1.5,
      fillColor: "#ed8354", fillOpacity: 0.95})
  }).bindPopup(() => flagPopup(p)).addTo(footprints);
  const bounds = geometry.getBounds();
  if (bounds.isValid()) {
    L.circleMarker(bounds.getCenter(), {radius: 3.6, color: "#87372c", weight: 1.1,
      fillColor: "#f58d5e", fillOpacity: 0.86, pane: "flagPoints", renderer: flagPointRenderer})
      .bindPopup(() => flagPopup(p)).addTo(markers);
  }
}
function markerVisibility() {
  if (map.getZoom() >= 13) markers.remove();
  else if (!map.hasLayer(markers)) markers.addTo(map);
}
async function loadFlags(more = false) {
  const version = ++state.flagVersion;
  const offset = more ? state.nextFlags : 0;
  if (!more) clearFlags();
  if (state.activeAlert?.month) {
    byId("flag-status").textContent = t("flags.live");
    return;
  }
  if (!byId("flag-toggle").checked || !state.selected) {
    byId("flag-status").textContent = t("flags.off");
    return;
  }
  if (offset === null) return;
  const status = byId("flag-status");
  status.textContent = t("flags.loading");
  byId("more-flags").hidden = true;
  try {
    const alert = state.activeAlert, cell = state.cell;
    const scope = cell ? {period: cell.period, signal_id: "S12_new_cluster", cell: cell.cell_id}
      : (alert ? {period: alert.period, signal_id: alert.signal_id} : {period: state.period});
    const page = await api("flags", {...scope, au2: state.selected, offset});
    if (version !== state.flagVersion) return;
    page.features.forEach(drawFlag);
    state.shown += page.features.length;
    state.nextFlags = page.next;
    markerVisibility();
    const unit = [placeName(state.selected), scope.signal_id && signalName(scope.signal_id), scope.signal_id && dateLabel(scope.period)].filter(Boolean).join(" · ");
    status.textContent = page.total
      ? t("flags.shown", {place: unit, total: number(page.mapped), shown: number(state.shown)})
        + (page.total > page.mapped ? " " + t("flags.noLocation", {count: number(page.total - page.mapped)}) : "")
      : t("flags.empty", {place: unit});
    byId("more-flags").hidden = page.next === null;
  } catch (error) {
    if (version === state.flagVersion) {
      status.textContent = t("flags.error");
      showError(error);
    }
  }
}
byId("time").addEventListener("input", event => changePeriod(Number(event.target.value)));
byId("prev").addEventListener("click", () => changePeriod(Number(byId("time").value) - 1));
byId("next").addEventListener("click", () => changePeriod(Number(byId("time").value) + 1));
byId("basemap-osm").addEventListener("change", updateBasemap);
byId("basemap-borders").addEventListener("change", updateBasemap);
osm.on("tileerror", boundaryBasemap);
window.addEventListener("offline", boundaryBasemap);
byId("flag-toggle").addEventListener("change", () => loadFlags());
byId("more-flags").addEventListener("click", () => loadFlags(true));
byId("zoom-in").addEventListener("click", () => map.zoomIn());
byId("zoom-out").addEventListener("click", () => map.zoomOut());
byId("home").addEventListener("click", overview);
byId("method-open").addEventListener("click", () => byId("method").showModal());
byId("method-close").addEventListener("click", () => byId("method").close());
map.on("zoomend", markerVisibility);
map.on("popupopen", ({popup}) => {
  const close = popup.getElement().querySelector(".leaflet-popup-close-button");
  if (close) {
    close.title = t("map.popupClose");
    close.setAttribute("aria-label", t("map.popupClose"));
  }
});
window.addEventListener("resize", () => map.invalidateSize());

async function initialize() {
  const [catalog, shapes] = await Promise.all([api("catalog"), api("boundaries")]);
  state.periods = catalog.periods;
  state.places = catalog.places;
  updateProvinceOptions(Object.values(state.places).map(place => place.province));
  state.view = catalog.demo ? "demo" : "published";
  state.max = catalog.max_risk;
  if (!byId("map-view").hidden) {
    byId("source-mode").textContent = catalog.demo ? t("atlas.demo") : t("atlas.published");
    byId("source-mode").classList.toggle("demo", catalog.demo);
  }
  byId("method-score").textContent = catalog.demo
    ? t("method.demo")
    : t("method.official");
  byId("scale-max").textContent = number(state.max, 2);
  buildMap(shapes);
  if (state.periods.length) {
    byId("time-first").textContent = dateLabel(state.periods[0]);
    byId("time-last").textContent = dateLabel(state.periods.at(-1));
    await changePeriod(state.periods.length - 1);
  } else {
    drawRanks();
    renderSignals([]);
  }
}
const pages = {atlas: {tab: "map-tab"}, alerts: {tab: "alerts-tab"}, network: {tab: "network-tab"}};
function activatePage(page, alert = null) {
  byId("help-copy").textContent = t("help." + page);
  for (const popover of document.querySelectorAll(".help-popover:popover-open")) popover.hidePopover();
  state.page = page;
  state.placeVersion++;
  state.flagVersion++;
  network.active = page === "network";
  for (const [key, item] of Object.entries(pages)) {
    const tab = byId(item.tab);
    if (key === page) tab.setAttribute("aria-current", "page");
    else tab.removeAttribute("aria-current");
    const prefix = key === "atlas" ? "map" : key;
    byId(prefix + "-view").hidden = key !== page;
    byId(prefix + "-method").hidden = key !== page;
  }
  byId("map-detail-slot").hidden = page !== "atlas";
  byId("view-title").textContent = t(page === "alerts" ? "tab.alerts" : page + ".title");
  byId("view-subtitle").textContent = t(page + ".subtitle");
  byId("method-title").textContent = t(page + ".method");

  byId("source-mode").textContent = page === "atlas" ? (state.view === "demo" ? t("atlas.demo") : t("atlas.published"))
    : (page === "network" ? t("network.published") : t("alerts.published"));
  byId("source-mode").classList.toggle("demo", page === "atlas" && state.view === "demo");
  byId("error").hidden = true;
  if (page !== "atlas") osm.remove();
  if (page !== "alerts") leaveAlerts();
  if (page === "network") { openNetwork(); return; }
  leaveNetwork();
  if (page === "alerts") { openAlerts(); return; }
  const shared = byId("detail-panel");
  byId("map-detail-slot").append(shared);
  shared.hidden = false;
  map.invalidateSize();
  if (state.fitOnOpen) { overview(); state.fitOnOpen = false; }
  if (state.period) loadCells();
  if (alert) focusAlertOnMap(alert);
  else if (state.selected) selectPlace(state.selected, false, state.cell);
  updateBasemap();
}
function navigatePage(page, alert = null) {
  if (location.hash !== "#" + page) history.pushState(null, "", "#" + page);
  activatePage(page, alert);
  window.scrollTo(0, 0);
}
function pageFromHash() {
  const hash = location.hash.slice(1);
  return Object.hasOwn(pages, hash) ? hash : "atlas";
}
document.addEventListener("DOMContentLoaded", () => {
  for (const [page, config] of Object.entries(pages)) {
    byId(config.tab).addEventListener("click", event => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      navigatePage(page);
    });
  }
  for (const prefix of ["rank", "alerts"]) {
    const aimag = byId(prefix + "-aimag"), within = byId(prefix + "-within");
    const sync = () => setRankScope(aimag.value, within.checked);
    aimag.addEventListener("change", sync);
    within.addEventListener("change", sync);
  }
  window.addEventListener("hashchange", () => activatePage(pageFromHash()));
  activatePage(pageFromHash());
  state.ready = initialize().catch(showError);
});
