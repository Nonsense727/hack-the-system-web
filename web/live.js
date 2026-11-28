"use strict";
// Open one record live from its official source (/api/live): an egazar parcel or an MLE auction with its bids.
// egazar's own HTML is shown in a sandboxed iframe (no scripts, no forms, no access to this page).

function sourceLink(url, label) {
  const a = element("a", label, "live-link");
  a.href = url;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  return a;
}

function liveButton(label, onClick) {
  const b = element("button", label, "text-button live-button");
  b.type = "button";
  b.addEventListener("click", onClick);
  return b;
}

function egazarUrl(id) {
  return "https://egazar.gov.mn/map?parcel_no=" + encodeURIComponent(id);
}

function mleUrl(id) {
  return "https://www.mle.mn/auction/detail/" + encodeURIComponent(id);
}

function liveEgazar(data) {
  if (!data.found) return [element("p", t("live.notFound"))];
  const frame = document.createElement("iframe");
  frame.className = "live-frame";
  frame.setAttribute("sandbox", "");
  frame.setAttribute("referrerpolicy", "no-referrer");
  frame.srcdoc = '<!doctype html><meta charset="utf-8"><base href="https://egazar.gov.mn/" target="_blank">' +
    '<style>body{font:14px/1.45 system-ui,sans-serif;margin:10px;color:#1d2b22}table{border-collapse:collapse;width:100%}' +
    'td,th{border:1px solid #d6dccf;padding:4px 6px;text-align:left;vertical-align:top}img{max-width:100%}</style>' + data.html;
  return [frame];
}

function liveMle(data) {
  const a = data.auction || {};
  const out = [element("p", t("live.summary", {status: a.status || "—", place: a.place || "—",
    price: number(Number(a.start_price), 0), participants: a.participants ?? "—", area: number(Number(a.area_m2), 0)}))];
  if (a.address) out.push(element("p", a.address, "minor"));
  const bids = data.bids || [];
  out.push(element("h4", t("live.bidsTitle", {n: bids.length})));
  if (!bids.length) return [...out, element("p", t("live.noBids"))];
  const table = element("table", null, "auction-table");
  const head = element("tr");
  for (const key of ["entity", "bid", "time"]) head.append(element("th", t("live.col." + key)));
  table.append(element("thead"), element("tbody"));
  table.tHead.append(head);
  for (const b of bids) {
    const row = element("tr");
    row.append(element("td", "№" + b.entity_id), element("td", number(Number(b.bid), 0)),
      element("td", String(b.created_at || "").replace("T", " ").slice(0, 19)));
    table.tBodies[0].append(row);
  }
  const wrap = element("div", null, "auction-scroll");
  wrap.append(table);
  return [...out, wrap];
}

async function openLive(source, id, title) {
  const dialog = byId("live-dialog");
  byId("live-title").textContent = title;
  byId("live-note").textContent = "";
  byId("live-body").replaceChildren(element("p", t("live.loading")));
  if (!dialog.open) dialog.showModal();
  const fallback = sourceLink(source === "egazar" ? egazarUrl(id) : mleUrl(id), t("live.open"));
  try {
    const response = await fetch("/api/live?" + new URLSearchParams({source, id}));
    const data = await response.json();
    if (!response.ok) {
      byId("live-body").replaceChildren(element("p", data.error || t("error.read")), fallback);
      return;
    }
    byId("live-note").textContent = t("live.note", {time: (data.fetched_at || "").replace("T", " ").slice(0, 16) + " UTC"});
    byId("live-body").replaceChildren(...(source === "egazar" ? liveEgazar(data) : liveMle(data)),
      sourceLink(data.source_url, t("live.open")));
  } catch {
    byId("live-body").replaceChildren(element("p", t("error.read")), fallback);
  }
}

function parcelSourceActions(parcelId) {
  const box = element("div", null, "live-actions");
  box.append(liveButton(t("live.egazarButton"), () => openLive("egazar", parcelId, t("live.egazarTitle", {id: parcelId}))),
    sourceLink(egazarUrl(parcelId), t("live.egazarLink")));
  return box;
}

function auctionSourceActions(auctionId, code) {
  const box = element("div", null, "live-actions");
  box.append(liveButton(t("live.mleButton"), () => openLive("mle", auctionId, t("live.mleTitle", {code}))),
    sourceLink(mleUrl(auctionId), t("live.mleLink")));
  return box;
}

document.addEventListener("DOMContentLoaded", () => {
  const dialog = byId("live-dialog");
  byId("live-close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", event => { if (event.target === dialog) dialog.close(); });
});
