"use strict";

const checkModes = ["auto", "partial", "manual"];
const checkStatuses = ["flag", "ok", "info", "todo"];
const checkSources = {
  "geoware__view_parcel_all": "parcels", "geoware__view_parcel_all (old_parcel_id chains)": "chains",
  "geoware__view_mpa_zone.geojson": "zones", "done_list.csv": "projects", "plot_size_limits.csv": "limits",
  "gzbt_parcels (egazar annual plans)": "plan",
  "entities.csv": "companies", "bans.csv": "bans"
};
function sourceTitle(path) {
  const name = typeof path === "string" ? path.split("/").at(-1) : "";
  return t("source." + (name.startsWith("9250__") ? "licences" : checkSources[name] || "other"));
}
let checkTimer;

function requestDraft(text) {
  const draft = element("div", null, "check-draft");
  const content = publishedText("pre", text);
  const copy = element("button", t("checks.copy"), "text-button");
  copy.type = "button";
  const feedback = element("span");
  feedback.setAttribute("role", "status");
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const field = element("textarea");
      field.value = text;
      draft.append(field);
      field.focus();
      field.select();
      const copied = document.execCommand?.("copy");
      if (copied) field.remove();
      if (!copied) {
        field.addEventListener("blur", () => field.remove(), {once: true});
        feedback.textContent = t("checks.copyManually");
        return;
      }
    }
    feedback.textContent = t("checks.copied");
  });
  draft.append(element("strong", t("checks.draft")), content, copy, feedback);
  return draft;
}

function checkRow(check) {
  const row = element("article", null, "check-row");
  const meta = element("div", null, "signal-top");
  if (check.signal_id) meta.append(element("span", signalName(check.signal_id), "signal-name"));
  if (checkModes.includes(check.mode)) meta.append(element("span", t("checks." + check.mode)));
  if (checkStatuses.includes(check.status)) {
    const badge = element("span", null, "check-status " + check.status);
    const icon = element("span", t("icon." + check.status));
    icon.setAttribute("aria-hidden", "true");
    badge.append(icon, " " + t("checks." + check.status));
    meta.append(badge);
  }
  row.append(meta, element("h4", check.title));
  if (check.result_text) row.append(publishedText("p", check.result_text));
  const sources = (Array.isArray(check.sources) ? check.sources : [check.sources]).filter(s => s != null && s !== "");
  if (sources.length) {
    const refs = element("details"), list = element("ul");
    for (const s of sources) list.append(element("li", sourceTitle(s)));
    refs.append(element("summary", t("checks.sources")), list);
    row.append(refs);
  }
  if (check.mode === "manual" && check.request_md) row.append(requestDraft(check.request_md));
  return row;
}

function renderChecks(rows) {
  byId("check-rows").replaceChildren(...rows.map(checkRow));
  byId("unit-checks").hidden = !rows.length;
}

function clearChecks() {
  clearTimeout(checkTimer);
  renderChecks([]);
}

async function refreshChecks(code, period, version, tag = null) {
  if (version !== state.placeVersion) return;
  if (!document.hidden) {
    try {
      const query = new URLSearchParams({au2: code, period});
      const snapshot = await readSnapshot("checks?" + query, tag);
      if (version !== state.placeVersion) return;
      if (snapshot) {
        renderChecks(snapshot.data);
        tag = snapshot.tag;
      }
    } catch {
      if (version !== state.placeVersion) return;
      renderChecks([]);
      tag = null;
    }
  }
  checkTimer = setTimeout(() => refreshChecks(code, period, version, tag), 15000);
}
