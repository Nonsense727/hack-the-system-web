"use strict";
// Team page: record asset-declaration (ХОМ) facts by hand. The declaration itself is opened by a person on the
// official site (it is behind reCAPTCHA; nothing here automates that). Entries go to the private HF dataset.
let words = {};
const $ = id => document.getElementById(id);
const tr = (key, values = {}) => (words["ui." + key] || key).replace(/\{(\w+)\}/g, (_, k) => values[k]);
const node = (tag, text, cls) => { const e = document.createElement(tag); if (text !== undefined && text !== null) e.textContent = text; if (cls) e.className = cls; return e; };
const key = () => { try { return localStorage.getItem("hf-team-key") || ""; } catch { return ""; } };
const PLACE = {"01110": "Баянзүрх", "04322": "Мандал"};
const SITE = "https://xacxom.iaac.mn/xacxom";

async function api(path, body) {
  const res = await fetch(path, {method: body ? "POST" : "GET", cache: "no-store",
    headers: {"X-Team-Key": key(), ...(body ? {"Content-Type": "application/json"} : {})}, body: body ? JSON.stringify(body) : undefined});
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), {status: res.status});
  return data;
}

function field(label, input, wide) {
  const l = node("label", null, wide ? "wide" : "");
  l.append(node("span", label), input);
  return l;
}

function input(type, name, attrs = {}) {
  const i = document.createElement(type === "textarea" ? "textarea" : "input");
  if (type !== "textarea") i.type = type;
  i.name = name;
  Object.assign(i, attrs);
  return i;
}

function form(o) {
  const f = node("form", null, "hom-form");
  const cand = document.createElement("select");
  cand.name = "hom_id";
  cand.append(new Option(tr("hom.noCandidate"), ""));
  for (const c of o.candidates) cand.append(new Option(`${c.hom_name} · ${c.position || ""} · ${c.organization || ""}`.slice(0, 120), c.hom_id || ""));
  const year = document.createElement("select");
  year.name = "year";
  for (const y of [2025, 2024, 2023, 2022, 2021]) year.append(new Option(String(y), String(y)));
  const same = document.createElement("select");
  same.name = "same_person";
  for (const v of ["yes", "unsure", "no"]) same.append(new Option(tr("hom.same." + v), v));
  f.append(field(tr("hom.f.candidate"), cand, true), field(tr("hom.f.year"), year), field(tr("hom.f.same"), same),
    field(tr("hom.f.land"), input("number", "land_parcels", {min: 0, max: 999})),
    field(tr("hom.f.apartments"), input("number", "apartments", {min: 0, max: 999})),
    field(tr("hom.f.otherRe"), input("number", "other_real_estate", {min: 0, max: 999})),
    field(tr("hom.f.vehicles"), input("number", "vehicles", {min: 0, max: 999})),
    field(tr("hom.f.income"), input("number", "income_mnt", {min: 0})));
  const biz = input("checkbox", "business_interests");
  const bizLabel = node("label");
  bizLabel.append(biz, node("span", tr("hom.f.business")));
  f.append(bizLabel, field(tr("hom.f.notes"), input("textarea", "notes", {maxLength: 300, rows: 2, placeholder: tr("hom.f.notesHint")}), true));
  const msg = node("p", "", "hom-msg");
  const send = node("button", tr("hom.save"), "text-button");
  send.type = "submit";
  f.append(send, msg);
  f.addEventListener("submit", async event => {
    event.preventDefault();
    const d = Object.fromEntries(new FormData(f).entries());
    d.business_interests = biz.checked;
    d.officer = o.officer;
    d.au2 = o.au2;
    msg.className = "hom-msg";
    msg.textContent = tr("hom.saving");
    try {
      await api("/api/hf/hom/entry", d);
      msg.className = "hom-msg ok";
      msg.textContent = tr("hom.saved");
      loadSaved();
    } catch (error) {
      msg.className = "hom-msg err";
      msg.textContent = error.message;
    }
  });
  return f;
}

function card(o, i) {
  const c = node("section", null, "hom-card");
  const head = node("div", null, "hom-head");
  head.append(node("h3", `${i + 1}. ${o.officer} — ${PLACE[o.au2] || o.au2}`),
    node("span", tr("hom.stats", {parcels: o.parcels ?? "—", decisions: o.decisions ?? "—"}), "minor"));
  c.append(head);
  const chips = node("p");
  for (const r of o.reasons) chips.append(node("span", tr("hom.reason." + r), "hom-chip hot"));
  if (!o.reasons.length) chips.append(node("span", tr("hom.reason.parcels"), "hom-chip"));
  c.append(chips);
  if (o.candidates.length) {
    c.append(node("p", tr("hom.candidates", {n: o.candidates_total}), "minor"));
    for (const k of o.candidates) c.append(node("p", `${k.hom_name} · ${k.organization || "—"} · ${k.position || "—"} · ${(k.years || []).join(", ")}`, "hom-cand"));
  } else {
    c.append(node("p", tr("hom.noCandidates"), "hom-cand"));
  }
  const open = node("button", tr("hom.record"), "text-button");
  open.type = "button";
  open.onclick = () => { open.replaceWith(form(o)); };
  c.append(open);
  return c;
}

async function loadList() {
  $("hom-list").replaceChildren(node("p", tr("hom.loading")));
  try {
    const data = await api("/api/hf/hom/list");
    $("hom-login").hidden = true;
    $("hom-list").replaceChildren(node("p", tr("hom.listNote", {shown: data.officers.length, total: data.total}), "minor"),
      ...data.officers.map(card));
    loadSaved();
  } catch (error) {
    if (error.status === 401 || error.status === 503) {
      $("hom-login").hidden = false;
      $("hom-login-error").textContent = error.message;
      $("hom-list").replaceChildren();
    } else {
      $("hom-list").replaceChildren(node("p", error.message, "hom-msg err"));
    }
  }
}

async function loadSaved() {
  try {
    const data = await api("/api/hf/hom/entries");
    $("hom-saved-box").hidden = !data.entries.length;
    const t = node("table");
    const head = node("tr");
    for (const k of ["officer", "year", "same", "land", "apartments", "otherRe", "vehicles", "income", "business", "at"]) head.append(node("th", tr("hom.col." + k)));
    t.append(node("thead"), node("tbody"));
    t.tHead.append(head);
    for (const e of data.entries) {
      const row = node("tr");
      for (const v of [e.officer, e.year, tr("hom.same." + e.same_person), e.land_parcels, e.apartments, e.other_real_estate,
        e.vehicles, e.income_mnt, e.business_interests ? "✓" : "", (e.entered_at || "").slice(0, 16).replace("T", " ")]) row.append(node("td", v ?? ""));
      t.tBodies[0].append(row);
    }
    $("hom-saved").replaceChildren(t);
  } catch { /* saved list is optional */ }
}

document.addEventListener("DOMContentLoaded", async () => {
  words = await fetch("/i18n/mn.json").then(r => r.json()).catch(() => ({}));
  document.title = tr("hom.title");
  $("hom-title").textContent = tr("hom.title");
  $("hom-saved-title").textContent = tr("hom.savedTitle");
  const steps = $("hom-steps");
  for (const k of ["s1", "s2", "s3", "s4"]) steps.append(node("li", tr("hom." + k)));
  const site = node("a", SITE, "live-link");
  site.href = SITE; site.target = "_blank"; site.rel = "noopener noreferrer";
  steps.children[1].append(" ", site);
  $("hom-key-label").textContent = tr("hf.keyLabel");
  $("hom-key-button").textContent = tr("hf.keyButton");
  $("hom-key-button").onclick = () => { try { localStorage.setItem("hf-team-key", $("hom-key").value); } catch { /* private mode */ } loadList(); };
  $("hom-key").addEventListener("keydown", e => { if (e.key === "Enter") $("hom-key-button").click(); });
  if (key()) loadList(); else $("hom-login").hidden = false;
});
