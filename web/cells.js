"use strict";

map.createPane("emergingCells").style.zIndex = 410;
map.createPane("cellLocators").style.zIndex = 420;
const cellRenderer = L.svg({pane: "emergingCells"});
const cellSquares = L.layerGroup().addTo(map), cellLocators = L.layerGroup();
let cellRequest = 0;

function updateCellLocators() {
  if (byId("cell-toggle").checked && map.getZoom() < 10) cellLocators.addTo(map);
  else cellLocators.remove();
}

function cellColor(n, low, high) {
  if (!Number.isFinite(n)) return "#a1a1a1";
  const ratio = high > low ? Math.log(n / low) / Math.log(high / low) : 0;
  const light = [217, 191, 233], dark = [98, 35, 131];
  return "rgb(" + light.map((v, i) => Math.round(v + (dark[i] - v) * ratio)).join(",") + ")";
}

function chooseCell(properties, bounds) {
  setAlertContext(null);
  byId("flag-toggle").checked = true;
  selectPlace(properties.au2, false, properties);
  map.fitBounds(bounds, {padding: [36, 36], maxZoom: 15, animate: false});
  const popup = element("div");
  popup.append(element("strong", t("cells.popup", {place: placeName(properties.au2)})),
    element("p", t("cells.month", {when: dateLabel(properties.period)})),
    element("p", t("cells.sixMonths", {count: number(properties.n6)})));
  L.popup().setLatLng(bounds.getCenter()).setContent(popup).openOn(map);
}

function drawCell(feature, low, high) {
  const p = feature.properties, color = cellColor(p.n6, low, high);
  const square = L.geoJSON(feature, {pane: "emergingCells", renderer: cellRenderer, bubblingMouseEvents: false,
    style: {color: "#552476", weight: 1.4, fillColor: color, fillOpacity: 0.75}}).addTo(cellSquares);
  const bounds = square.getBounds();
  const pick = () => chooseCell(p, bounds);
  square.on("click", pick);
  const dot = element("span");
  dot.style.backgroundColor = color;
  L.marker(bounds.getCenter(), {pane: "cellLocators", title: t("cells.marker", {place: placeName(p.au2), when: dateLabel(p.period)}),
    keyboard: false, icon: L.divIcon({html: dot, className: "cell-locator", iconSize: [7, 7], iconAnchor: [3.5, 3.5]})})
    .on("click", pick).addTo(cellLocators);
}

async function loadCells() {
  const version = ++cellRequest;
  cellSquares.clearLayers();
  cellLocators.clearLayers();
  const enabled = byId("cell-toggle").checked;
  byId("cell-foot").hidden = !enabled;
  byId("cell-key").hidden = true;
  updateCellLocators();
  if (!enabled || !state.period || state.page !== "atlas") return;
  const status = byId("cell-status"), period = state.period;
  status.textContent = t("cells.loading");
  try {
    const data = await api("cells", {period});
    if (version !== cellRequest || state.page !== "atlas") return;
    data.features.forEach(f => drawCell(f, data.min_n6, data.max_n6));
    byId("cell-key").hidden = !data.features.length;
    byId("cell-low").textContent = number(data.min_n6, 0);
    byId("cell-high").textContent = number(data.max_n6, 0);
    status.textContent = data.available
      ? t("cells.count", {when: dateLabel(period), count: number(data.features.length)}) + (data.features.length ? " · " + t("cells.pick") : "")
      : t("cells.absent");
  } catch (error) {
    if (version === cellRequest && state.page === "atlas") status.textContent = t("cells.error");
  }
}

byId("cell-toggle").addEventListener("change", () => {
  if (!byId("cell-toggle").checked && state.cell) {
    state.cell = null;
    map.closePopup();
    loadFlags();
  }
  loadCells();
});
map.on("zoomend", updateCellLocators);
