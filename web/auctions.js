"use strict";
// Land-exchange auctions (MLE.MN) of the selected soum/district (/api/auctions): competition per year next to
// the national share, always-losing companion pairs (S18c) and the flagged auctions. Bidders are the exchange's
// own entity numbers, shown as published and never resolved to a person or company.
const AUCTION_FLAGS = ["cover_bidder", "ghost_bidders", "single_participant"];

function shareCell(count, total, national) {
  const td = element("td", total ? count + " (" + percentage(count / total) + ")" : t("common.missing"));
  if (total && Number.isFinite(national)) {
    td.title = t("auctions.national", {pct: percentage(national)});
    if (count >= 3 && count / total >= 2 * national) td.className = "auction-high";
  }
  return td;
}

function auctionYears(years) {
  const table = element("table", null, "auction-table");
  const head = element("tr");
  for (const key of ["year", "with", "single", "ghost", "cover", "uplift"]) head.append(element("th", t("auctions.col." + key)));
  table.append(element("thead"), element("tbody"));
  table.tHead.append(head);
  for (const y of years) {
    const n = y.national || {};
    const row = element("tr");
    row.append(element("td", y.year), element("td", number(y.with_participants, 0)),
      shareCell(y.single_participant, y.with_participants, n.single_share),
      shareCell(y.ghost_bidders, y.multi_bid, n.ghost_share),
      shareCell(y.cover_bidder, y.won, n.cover_share),
      element("td", Number.isFinite(y.median_uplift) ? "×" + number(y.median_uplift, 2) : t("common.missing")));
    table.tBodies[0].append(row);
  }
  return table;
}

function auctionPair(p) {
  const card = element("div", null, "officer-row");
  card.append(element("h4", t("auctions.pair", {winner: p.winner_entity, companion: p.companion_entity})));
  card.append(element("p", t("auctions.pairSummary", {together: number(p.together, 0), wins: number(p.winner_wins, 0),
    alone: number(p.cover_auctions, 0), soums: number(p.soums, 0), years: p.first_year === p.last_year ? p.first_year :
      p.first_year + "–" + p.last_year, value: number((p.start_value_mnt || 0) / 1e6, 1)}), "minor"));
  if (p.id_gap !== null && p.id_gap <= 100) card.append(element("p", t("auctions.idGap", {gap: p.id_gap})));
  return card;
}

function auctionRow(a) {
  const card = element("div", null, "officer-row");
  card.append(element("h4", a.code + " · " + (a.start_date || "").slice(0, 10)));
  const price = Number.isFinite(a.final_bid)
    ? t("auctions.sold", {start: number(a.start_price / 1e6, 2), final: number(a.final_bid / 1e6, 2), uplift: number(a.uplift, 2)})
    : t("auctions.started", {start: number(a.start_price / 1e6, 2)});
  card.append(element("p", [a.land_type, a.area_m2 ? number(a.area_m2, 0) + " м²" : null, price,
    t("auctions.people", {registered: number(a.participants, 0), bidders: Number.isFinite(a.n_bidders) ? number(a.n_bidders, 0) : "—"})]
    .filter(Boolean).join(" · "), "minor"));
  const chips = element("div", null, "officer-chips");
  for (const key of AUCTION_FLAGS) if (a[key]) chips.append(element("span", t("auctions.flag." + key), "officer-chip high"));
  card.append(chips);
  if (a.cover_bidder) card.append(element("p", t("auctions.coverPair", {winner: a.winner_entity, companion: a.companion_entity})));
  if (a.auction_id && typeof auctionSourceActions === "function") card.append(auctionSourceActions(a.auction_id, a.code));
  return card;
}

function renderAuctions(data) {
  const years = ((data && data.years) || []).filter(y => y.with_participants > 0);
  byId("unit-auctions").hidden = years.length === 0;
  byId("auction-years").replaceChildren(...(years.length ? [auctionYears(years)] : []));
  const pairs = (data && data.pairs) || [];
  byId("auction-pairs").replaceChildren(...(pairs.length ? [element("h4", t("auctions.pairsTitle")), ...pairs.map(auctionPair)] : []));
  const rows = (data && data.flagged) || [];
  const title = rows.length ? [element("h4", t("auctions.flaggedTitle", {shown: rows.length, total: data.flagged_total}))] : [];
  byId("auction-rows").replaceChildren(...title, ...rows.map(auctionRow));
}

async function refreshAuctions(code, version) {
  renderAuctions(null);
  try {
    const snapshot = await readSnapshot("auctions?" + new URLSearchParams({au2: code}), null);
    if (version === state.placeVersion && snapshot) renderAuctions(snapshot.data);
  } catch { /* the panel stays hidden; auctions are optional */ }
}
