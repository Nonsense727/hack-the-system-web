"use strict";

let alertData = null, alertLoad = 0, alertTimer = 0, alertTag = null;

function alertPeriod(row) {
  return row.when || dateLabel(row.month || row.period);
}

function alertBadges(row) {
  const badges = element("div", null, "alert-badges");
  badges.append(element("span", alertPeriod(row), "date-badge"));
  const strength = strengthBadge(row.zscore, row.strength);
  if (strength) badges.append(strength);
  return badges;
}

function liveMetrics(row) {
  const box = element("details"), list = element("dl", null, "live-metrics");
  for (const [key, field] of [["observed","count_so_far"], ["projected","projected"], ["baseline","baseline"],
                              ["weekend","weekend_share"], ["elapsed","days_elapsed"]]) {
    if (!Number.isFinite(row[field])) continue;
    list.append(element("dt", t("live." + key)), element("dd", field === "weekend_share" ? percentage(row[field]) : number(row[field])));
  }
  box.append(element("summary", t("live.details")), list);
  return box;
}

function alertRow({row, province, position}) {
  const tr = element("tr"), place = element("td"), finding = element("td");
  const label = row.au2_name || placeName(row.au2);
  const button = element("button", label, "rank-link");
  const signal = row.signal_name || t("alerts.provisional");
  button.setAttribute("aria-label", t("alerts.openMap", {place: label, when: alertPeriod(row), signal}));
  place.append(button);
  if (row.annual_stability?.robust) place.append(stabilityBadge(row.period.slice(0, 4)));
  if (province) place.append(element("span", province, "rank-province"));
  finding.append(alertBadges(row), publishedText("p", row.sentence || signal));
  if (row.caveat || row.month) finding.append(element("p", row.caveat || t("live.unscored"), "caveat"));
  if (row.month) finding.append(liveMetrics(row));
  tr.append(element("td", number(position, 0), "alert-position"), place, finding);
  tr.addEventListener("click", async event => {
    if (event.target.closest("details")) return;
    await state.ready;
    if (state.page === "alerts") navigatePage("atlas", row);
  });
  return tr;
}

function liveTable(ranked) {
  const table = element("table", null, "alert-list");
  const head = table.createTHead().insertRow();
  for (const key of [state.within ? "rank.local" : "rank.national", "kind.au2", "alerts.finding"]) {
    const th = element("th", t(key));
    th.scope = "col";
    head.append(th);
  }
  table.createTBody().append(...ranked.map(alertRow));
  return table;
}

function drawLiveAlerts(live) {
  const ranked = rankedForScope(live.rows);
  const hot = ranked.filter(({row}) => Number.isFinite(row.zscore) && row.zscore >= 3);
  const others = ranked.filter(({row}) => !Number.isFinite(row.zscore) || row.zscore < 3);
  byId("live-as-of").hidden = !live.as_of;
  if (live.as_of) byId("live-as-of").textContent = t("live.asOf", {when: dateLabel(live.as_of)});
  byId("live-count").textContent = t("live.count", {total: number(ranked.length), hot: number(hot.length)});
  byId("live-table").replaceChildren(...(hot.length ? [liveTable(hot)] : []));
  byId("live-empty").hidden = hot.length > 0;
  byId("live-empty").textContent = t(live.available ? "live.empty" : "live.absent");
  byId("live-others").hidden = !others.length;
  byId("live-others-title").textContent = t("live.others", {count: number(others.length)});
  byId("live-other-table").replaceChildren(...(others.length ? [liveTable(others)] : []));
}

function drawAlerts() {
  if (!alertData) return;
  drawLiveAlerts(alertData.live);
  const ranked = rankedForScope(alertData.rows);
  byId("alerts-rows").replaceChildren(...ranked.map(alertRow));
  byId("alerts-count").textContent = t("alerts.count", {count: number(ranked.length)});
  byId("alerts-order").textContent = t(state.within ? "rank.local" : "rank.national");
  const empty = byId("alerts-empty");
  empty.hidden = ranked.length > 0;
  empty.textContent = t(alertData.available ? "alerts.empty" : "alerts.absent");
}

function openAlerts() {
  drawAlerts();
  refreshAlerts();
}

function leaveAlerts() {
  clearTimeout(alertTimer);
  alertLoad++;
}

async function refreshAlerts() {
  clearTimeout(alertTimer);
  const version = ++alertLoad;
  try {
    const snapshot = await readSnapshot("alerts", alertTag);
    if (version !== alertLoad) return;
    byId("error").hidden = true;
    if (!snapshot) return;
    const result = snapshot.data;
    alertData = result;
    alertTag = snapshot.tag;
    updateProvinceOptions([...result.rows, ...result.live.rows].map(r => r.au1_name));
    drawAlerts();
  } catch (error) {
    if (version === alertLoad && state.page === "alerts") showError(error);
  } finally {
    if (version === alertLoad && state.page === "alerts" && !document.hidden) {
      alertTimer = setTimeout(refreshAlerts, 15000);
    }
  }
}

document.addEventListener("visibilitychange", () => {
  if (state.page !== "alerts") return;
  if (document.hidden) leaveAlerts();
  else refreshAlerts();
});

function setAlertContext(row) {
  state.activeAlert = row;
  const panel = byId("alert-context");
  panel.replaceChildren();
  panel.hidden = !row;
  if (!row) return;
  const heading = element("div", null, "alert-context-head");
  const title = element("h2", row.au2_name || placeName(row.au2));
  const clear = element("button", t("common.close"), "text-button");
  clear.addEventListener("click", () => { setAlertContext(null); loadFlags(); });
  heading.append(title, clear);
  panel.append(heading, alertBadges(row), publishedText("p", row.sentence || row.signal_name));
  if (row.caveat) panel.append(element("p", row.caveat, "caveat"));
  if (row.month) {
    if (row.as_of) panel.append(element("p", t("live.asOf", {when: dateLabel(row.as_of)}), "net-fact"));
    panel.append(liveMetrics(row), element("p", t("live.caveat"), "caveat"));
    return;
  }
  if (row.checklist.length || row.parcel_ids.length) {
    const details = element("details");
    details.append(element("summary", t("alerts.evidence")));
    appendChecklist(details, row.checklist);
    if (row.parcel_ids.length) details.append(element("h4", t("detail.parcelIds")), idChips(row.parcel_ids));
    panel.append(details);
  }
}

function focusAlertOnMap(row) {
  setAlertContext(row);
  // The alert keeps its own observation period. The map uses the matching published score period.
  const observed = row.month || row.period;
  const period = [observed, observed.slice(0, 4)].find(p => state.periods.includes(p));
  if (!period) {
    byId("alert-context").append(element("p", t("alerts.noScore"), "alert-caveat"));
    selectPlace(row.au2, true);
    return;
  }
  if (state.period === period) selectPlace(row.au2, true);
  else changePeriod(state.periods.indexOf(period), row.au2);
}
