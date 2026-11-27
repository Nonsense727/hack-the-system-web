"use strict";

const mn = JSON.parse(document.getElementById("mn-messages").textContent);
function t(key, values = {}) {
  return mn["ui." + key].replace(/\{(\w+)\}/g, (_, name) => values[name]);
}
const numeric = [0, 1, 2].map(digits => new Intl.NumberFormat("en-US", {maximumFractionDigits: digits}));
function number(value, digits = 1) {
  if (!Number.isFinite(value)) return t("common.missing");
  return numeric[Math.abs(value) >= 10 ? 0 : digits].formatToParts(value)
    .map(part => part.type === "group" ? " " : part.value).join("");
}
function percentage(share) {
  return Number.isFinite(share) ? t("format.percent", {number: number(share * 100)}) : t("common.missing");
}
function dateLabel(raw) {
  if (raw === "all") return t("date.undated");
  const parts = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(String(raw));
  if (!parts) return t("common.missing");
  const [, year, month, day] = parts;
  return t(day ? "date.day" : month ? "date.month" : "date.year", {year, month: Number(month), day: Number(day)});
}
function signalName(id, published) {
  return mn["ui.signal." + id?.split("_")[0]] || (published && published !== id ? published : t("kind.signal"));
}
function strengthBadge(z, published) {
  if (!published && !Number.isFinite(z)) return null;
  const level = z >= 5 ? "very" : z >= 3 ? "strong" : z >= 2 ? "medium" : "weak";
  const badge = element("span", published || t("strength." + level), "strength-badge " + level);
  if (Number.isFinite(z)) badge.title = t("strength.tooltip", {value: number(z, 2)});
  return badge;
}
