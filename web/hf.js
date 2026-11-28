"use strict";
// Team browser for the private HF dataset (/api/hf/*). The team password stays in this browser (localStorage)
// and is sent as X-Team-Key; the Hugging Face token never leaves the server.
let words = {};
const $ = id => document.getElementById(id);
const tr = (key, values = {}) => (words["ui." + key] || key).replace(/\{(\w+)\}/g, (_, k) => values[k]);
const node = (tag, text, cls) => { const e = document.createElement(tag); if (text !== undefined && text !== null) e.textContent = text; if (cls) e.className = cls; return e; };
const size = n => n == null ? "" : n < 1e6 ? (n / 1e3).toFixed(1) + " KB" : n < 1e9 ? (n / 1e6).toFixed(1) + " MB" : (n / 1e9).toFixed(2) + " GB";
const key = () => { try { return localStorage.getItem("hf-team-key") || ""; } catch { return ""; } };

async function call(action, path) {
  const res = await fetch(`/api/hf/${action}?` + new URLSearchParams({path}), {headers: {"X-Team-Key": key()}, cache: "no-store"});
  if (action === "file" && res.ok) return res;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(body.error || res.statusText), {status: res.status});
  return body;
}

function showLogin(message) {
  $("hf-login").hidden = false;
  $("hf-browser").hidden = true;
  $("hf-login-error").textContent = message || "";
}

async function open(path) {
  $("hf-preview").hidden = true;
  $("hf-list").replaceChildren(node("p", tr("hf.loading")));
  try {
    const data = await call("tree", path);
    $("hf-login").hidden = true;
    $("hf-browser").hidden = false;
    $("hf-path").textContent = data.repo + "/" + data.path;
    const rows = [];
    if (data.path) {
      const up = node("button", tr("hf.up"), "text-button");
      up.onclick = () => open(data.path.split("/").slice(0, -1).join("/"));
      rows.push(up);
    }
    for (const item of data.items) {
      const row = node("div", null, "hf-row");
      const acts = node("div", null, "acts");
      if (item.type === "directory") {
        const b = node("button", "📁 " + item.name, "text-button");
        b.onclick = () => open(item.path);
        row.append(b, acts);
      } else {
        row.append(node("span", item.name));
        acts.append(node("span", size(item.size), "hf-size"));
        if (/\.(parquet|csv|jsonl?|geojson)$/i.test(item.name)) {
          const p = node("button", tr("hf.preview"), "text-button");
          p.onclick = () => preview(item.path);
          acts.append(p);
        }
        const d = node("button", tr("hf.download"), "text-button");
        d.onclick = () => download(item.path, item.name);
        acts.append(d);
        row.append(acts);
      }
      rows.push(row);
    }
    $("hf-list").replaceChildren(...rows);
  } catch (error) {
    if (error.status === 401 || error.status === 503) return showLogin(error.message);
    $("hf-list").replaceChildren(node("p", error.message, "hf-error"));
  }
}

async function preview(path) {
  const box = $("hf-preview");
  box.hidden = false;
  box.replaceChildren(node("p", tr("hf.loading")));
  try {
    const data = await call("preview", path);
    const table = node("table");
    const head = node("tr");
    data.columns.forEach(c => { const th = node("th", c.name); th.title = c.type; head.append(th); });
    table.append(node("thead"), node("tbody"));
    table.tHead.append(head);
    for (const r of data.rows) {
      const row = node("tr");
      r.forEach(v => row.append(node("td", v === null ? "" : String(v))));
      table.tBodies[0].append(row);
    }
    const wrap = node("div", null, "hf-table");
    wrap.append(table);
    box.replaceChildren(node("div", path, "hf-path"), node("p", tr("hf.rows", {total: data.total, shown: data.rows.length}), "minor"), wrap);
    box.scrollIntoView({behavior: "smooth"});
  } catch (error) {
    box.replaceChildren(node("p", error.message, "hf-error"));
  }
}

async function download(path, name) {
  try {
    const res = await call("file", path);
    const url = URL.createObjectURL(await res.blob());
    const a = node("a");
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  } catch (error) {
    alert(error.message);
  }
}

document.addEventListener("DOMContentLoaded", async () => {
  words = await fetch("/i18n/mn.json").then(r => r.json()).catch(() => ({}));
  document.title = tr("hf.title");
  $("hf-title").textContent = tr("hf.title");
  $("hf-note").textContent = tr("hf.note");
  $("hf-key-label").textContent = tr("hf.keyLabel");
  $("hf-key-button").textContent = tr("hf.keyButton");
  $("hf-key-button").onclick = () => { try { localStorage.setItem("hf-team-key", $("hf-key").value); } catch { /* private mode */ } open(""); };
  $("hf-key").addEventListener("keydown", e => { if (e.key === "Enter") $("hf-key-button").click(); });
  if (key()) open(""); else showLogin();
});
