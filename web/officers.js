"use strict";
// Responsible officers of the selected soum/district (/api/officers). Values in the top 10% among all
// officers are highlighted. Names are public officials; citizens are never shown.
const OFFICER_SHARES = ["high_value_share", "high_use_share", "in_licence_share", "noncompetitive_share",
  "before_app_share", "flagged_share"];

function officerChip(label, text, pct) {
  const chip = element("span", label + ": " + text, "officer-chip" + (pct >= 0.9 ? " high" : ""));
  if (pct !== undefined) chip.title = t("officers.percentile", {pct: Math.round(pct * 100)});
  return chip;
}

function renderOfficers(data) {
  const box = byId("officer-rows");
  const rows = (data && data.officers) || [];
  byId("unit-officers").hidden = rows.length === 0;
  box.replaceChildren(...rows.slice(0, 8).map(o => {
    const card = element("div", null, "officer-row");
    const p = o.percentile || {};
    card.append(element("h4", o.officer));
    card.append(element("p", t("officers.summary", {parcels: number(o.parcels, 0), decisions: number(o.decisions, 0),
      day: number(o.max_parcels_day, 0), date: o.busiest_day || "—", value: number((o.value_mnt || 0) / 1e6, 1)}), "minor"));
    const chips = element("div", null, "officer-chips");
    chips.append(officerChip(t("officers.burst"), number(o.max_parcels_day, 0), p.max_parcels_day));
    for (const key of OFFICER_SHARES) {
      chips.append(officerChip(t("officers." + key), Math.round((o[key] || 0) * 100) + "%", p[key]));
    }
    if (o.risky_company_parcels) chips.append(officerChip(t("officers.risky"), number(o.risky_company_parcels, 0), 1));
    card.append(chips);
    const companies = (o.companies || []).filter(c => c.name).map(c => c.name + " (" + c.parcels + ")");
    if (companies.length) card.append(element("p", t("officers.companies", {list: companies.join(", ")})));
    if ((o.licences || []).length) card.append(element("p", t("officers.licences", {list: o.licences.join(", ")})));
    const links = [];
    if (o.licence_holder_parcels) links.push(t("officers.holder", {n: o.licence_holder_parcels}));
    if (o.contractor_parcels) links.push(t("officers.contractor", {n: o.contractor_parcels}));
    if (links.length) card.append(element("p", links.join(" · ")));
    return card;
  }));
}

async function refreshOfficers(code, version) {
  renderOfficers(null);
  try {
    const snapshot = await readSnapshot("officers?" + new URLSearchParams({au2: code}), null);
    if (version === state.placeVersion && snapshot) renderOfficers(snapshot.data);
  } catch { /* the panel stays hidden; officers are optional */ }
}
