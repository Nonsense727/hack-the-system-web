"use strict";
// Source 16 (УБЕГ open business registry) dashboard: inventory of all 23 tables, aggregate charts for
// every domain, a searchable legal-entity registry and the preserved 2026-11-26 share snapshot.
// Data: /api/v1/datasets/registry_* (built by ew/burtgel/build.py in the backend repo).
// Privacy: company names and company register numbers only; shareholders are BODS mn-person-<hash> pseudonyms.

const MN = JSON.parse(document.getElementById("mn-messages").textContent);
const view = document.getElementById("view");
const TABS = ["overview", "tables", "companies", "shares"];
const state = {
  tab: "overview", token: 0, companyToken: 0, charts: [],
  tables: null, stats: null, statsIndex: new Map(), entitiesTotal: null,
  companies: {q: "", unit: "", type: "", status: "", offset: 0, limit: 50},
};

// ------------------------------------------------------------------------------------------- helpers
function t(key, values = {}) {
  const text = MN["registry." + key] ?? MN["tool." + key] ?? MN[key] ?? key;
  return text.replace(/\{(\w+)\}/g, (_, name) => values[name] ?? "");
}
const numberFormats = [0, 1, 2].map(digits => new Intl.NumberFormat("en-US", {maximumFractionDigits: digits}));
function num(value, digits = 0) {
  if (!Number.isFinite(value)) return "—";
  return numberFormats[digits].formatToParts(value).map(p => p.type === "group" ? " " : p.value).join("");
}
function pct(value, digits = 0) {
  return Number.isFinite(value) ? num(value * 100, digits) + "%" : "—";
}
function bytes(value) {
  if (!Number.isFinite(value)) return "—";
  const units = ["B", "KB", "MB", "GB"];
  let index = 0;
  while (value >= 1024 && index < units.length - 1) { value /= 1024; index += 1; }
  return num(value, index === 0 ? 0 : 1) + " " + units[index];
}
function dateText(raw) { return raw ? String(raw).slice(0, 10) : "—"; }
function h(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value == null || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : value);
  }
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}
function cssVar(name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); }
function card(title, ...children) {
  return h("section", {class: "card"}, title ? h("h2", {text: title}) : null, children);
}
function kv(pairs) {
  return h("dl", {class: "kv"}, pairs
    .filter(([, value]) => value != null && value !== "" && value !== "—")
    .map(([key, value]) => [h("dt", {text: key}), h("dd", null, value)]));
}
function badge(text) { return h("span", {class: "badge plain"}, text); }

const cache = new Map();
function api(path) {
  if (!cache.has(path)) {
    const request = fetch(path, {headers: {Accept: "application/json"}}).then(async response => {
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw Object.assign(new Error(body.error || t("error")), {status: response.status});
      return body;
    });
    cache.set(path, request);
    request.catch(() => cache.delete(path));
  }
  return cache.get(path);
}
function dataset(name, params = {}) {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value != null && value !== "") query.set(key, value);
  }
  return api(`/api/v1/datasets/${name}?${query}`);
}

// ------------------------------------------------------------------------------------------- stats
function indexStats(rows) {
  const index = new Map();
  for (const row of rows) {
    const key = row.topic + "/" + row.dimension;
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(row);
  }
  for (const rows of index.values()) rows.sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));
  return index;
}
function series(topic, dimension, limit) {
  const rows = state.statsIndex.get(topic + "/" + dimension) || [];
  return limit ? rows.slice(0, limit) : rows;
}
function noteFor(topic, dimension) {
  const first = series(topic, dimension)[0];
  return (first && first.note) || MN["registry.chart.note." + dimension] || "";
}
function summary(topic) {
  return Object.fromEntries(series(topic, "summary").map(row => [row.bucket, row.value]));
}

// ------------------------------------------------------------------------------------------- charts
function chartColors() {
  return ["--primary", "--accent", "--ramp-3", "--ramp-4", "--ramp-5", "--ramp-2", "--ramp-1"].map(cssVar);
}
function axisText() {
  return {color: cssVar("--on-surface-variant"), fontSize: 11, fontFamily: "Roboto, sans-serif"};
}
function splitLine() {
  return {lineStyle: {color: cssVar("--outline-variant")}};
}
function barOption(rows, options = {}) {
  const horizontal = options.horizontal !== false;
  const valueKey = options.value || "n";
  const labels = rows.map(row => row.bucket);
  const values = rows.map(row => row[valueKey]);
  const label = axisText();
  const short = value => String(value).length > 26 ? String(value).slice(0, 25) + "…" : String(value);
  return {
    animationDuration: 300,
    textStyle: {fontFamily: "Roboto, sans-serif", color: cssVar("--on-surface")},
    grid: horizontal
      ? {left: 8, right: 24, top: 8, bottom: 8, containLabel: true}
      : {left: 8, right: 8, top: 16, bottom: labels.some(item => String(item).length > 6) ? 54 : 30, containLabel: true},
    tooltip: {trigger: "axis", axisPointer: {type: "shadow"}, valueFormatter: value => num(value)},
    xAxis: horizontal
      ? {type: "value", axisLabel: {...label, formatter: value => num(value)}, splitLine: splitLine()}
      : {type: "category", data: labels, axisTick: {show: false},
         axisLabel: {...label, interval: 0, rotate: labels.some(item => String(item).length > 6) ? 35 : 0}},
    yAxis: horizontal
      ? {type: "category", data: labels, inverse: true, axisTick: {show: false}, axisLine: {show: false},
         axisLabel: {...label, formatter: short}}
      : {type: "value", axisLabel: {...label, formatter: value => num(value)}, splitLine: splitLine()},
    series: [{type: "bar", data: values, barMaxWidth: 22,
              itemStyle: {color: cssVar("--primary"), borderRadius: horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0]}}],
  };
}
function donutOption(rows, options = {}) {
  const valueKey = options.value || "n";
  return {
    animationDuration: 300,
    color: chartColors(),
    textStyle: {fontFamily: "Roboto, sans-serif", color: cssVar("--on-surface")},
    tooltip: {trigger: "item", formatter: params => `${params.name}: ${num(params.value)} (${params.percent}%)`},
    legend: {type: "scroll", bottom: 0, textStyle: {color: cssVar("--on-surface-variant"), fontSize: 11}},
    series: [{type: "pie", radius: ["42%", "68%"], center: ["50%", "44%"], label: {show: false},
              itemStyle: {borderColor: cssVar("--surface-lowest"), borderWidth: 2},
              data: rows.map(row => ({name: row.bucket, value: row[valueKey]}))}],
  };
}
function chartCard(panel, pending, title, note, option, tall = false) {
  const element = h("div", {class: "registry-chart" + (tall ? " tall" : "")});
  panel.append(h("section", {class: "card registry-chart-card"},
    h("h2", {text: title}), note ? h("p", {class: "chart-note", text: note}) : null, element));
  pending.push([element, option]);
}
function flushCharts(pending, token) {
  requestAnimationFrame(() => {
    if (token !== state.token) return;
    for (const [element, option] of pending.splice(0)) {
      if (!window.echarts) {
        element.append(h("div", {class: "registry-chart-empty", text: t("error")}));
        continue;
      }
      const chart = window.echarts.init(element);
      chart.setOption(option);
      state.charts.push(chart);
    }
  });
}

// ------------------------------------------------------------------------------------------- shell
function kpi(label, value) {
  return h("div", {class: "stat"}, h("span", {text: label}), h("strong", {text: value}));
}
function shell() {
  const rows = state.tables.reduce((sum, table) => sum + Number(table.rows || 0), 0);
  const size = state.tables.reduce((sum, table) => sum + Number(table.bytes || 0), 0);
  const interests = state.tables.find(table => table.table_name === "interests");
  const shareSummary = summary("shares");
  const hero = h("section", {class: "registry-hero"},
    h("h1", {text: t("title")}),
    h("p", {text: t("tagline")}),
    h("div", {class: "registry-badges"},
      badge(t("badge.snapshot")), badge(t("badge.license")), badge(t("privacy"))),
    h("div", {class: "registry-kpis"},
      kpi(t("kpi.tables"), num(state.tables.length)),
      kpi(t("kpi.rows"), num(rows)),
      kpi(t("kpi.bytes"), bytes(size)),
      kpi(t("kpi.entities"), num(state.entitiesTotal)),
      kpi(t("kpi.interests"), num(interests ? interests.rows : null)),
      kpi(t("kpi.shares"), num(shareSummary.relationships || null))));
  const tabs = h("div", {class: "registry-tabs", role: "tablist", "aria-label": t("title")},
    TABS.map(tab => h("button", {type: "button", role: "tab", "data-tab": tab,
      "aria-selected": String(tab === state.tab), "aria-controls": "panel",
      onclick: () => { if (state.tab !== tab) location.hash = tab; }}, t("tab." + tab))));
  const panel = h("div", {id: "panel", role: "tabpanel", tabindex: "0"});
  view.replaceChildren(hero, tabs, panel);
  return panel;
}

function renderTab() {
  const token = ++state.token;
  state.charts.forEach(chart => chart.dispose());
  state.charts = [];
  const panel = document.getElementById("panel");
  if (!panel) return;
  panel.replaceChildren();
  const pending = [];
  const render = {overview: renderOverview, tables: renderTables, companies: renderCompanies, shares: renderShares}[state.tab];
  if (render) render(panel, pending);
  document.querySelectorAll(".registry-tabs button").forEach(button => {
    button.setAttribute("aria-selected", String(button.dataset.tab === state.tab));
  });
  flushCharts(pending, token);
}

// ------------------------------------------------------------------------------------------- overview
function renderOverview(panel) {
  panel.append(h("h2", {class: "section-title", text: t("section.entities")}));
  const grid = h("div", {class: "registry-chart-grid"});
  panel.append(grid);
  chartCard(grid, [], t("chart.entity_type"), noteFor("entities", "entity_type"),
    barOption(series("entities", "entity_type", 12)));
  chartCard(grid, [], t("chart.registry_unit"), noteFor("entities", "registry_unit"),
    barOption(series("entities", "registry_unit")));
  chartCard(grid, [], t("chart.founded_year"), noteFor("entities", "founded_year"),
    barOption(series("entities", "founded_year"), {horizontal: false}));
  chartCard(grid, [], t("chart.status"), noteFor("entities", "status"),
    donutOption(series("entities", "status")));

  panel.append(h("h2", {class: "section-title", text: t("section.interests")}));
  const interests = h("div", {class: "registry-chart-grid"});
  panel.append(interests);
  chartCard(interests, [], t("chart.interest_type"), noteFor("interests", "type"),
    donutOption(series("interests", "type")));
  chartCard(interests, [], t("chart.share_qty"), noteFor("shares", "share_qty_bucket"),
    barOption(series("shares", "share_qty_bucket"), {horizontal: false}));
  chartCard(interests, [], t("chart.share_exact"), noteFor("shares", "share_exact_bucket"),
    barOption(series("shares", "share_exact_bucket"), {horizontal: false}));
  chartCard(interests, [], t("chart.share_class"), noteFor("shares", "share_class"),
    donutOption(series("shares", "share_class")));

  panel.append(h("h2", {class: "section-title", text: t("section.assets")}));
  const assets = h("div", {class: "registry-chart-grid"});
  panel.append(assets);
  chartCard(assets, [], t("chart.property_type"), noteFor("properties", "type"),
    barOption(series("properties", "type")));
  chartCard(assets, [], t("chart.property_aimag"), noteFor("properties", "aimag"),
    barOption(series("properties", "aimag")));
  chartCard(assets, [], t("chart.ban_year"), noteFor("bans", "ban_year"),
    barOption(series("bans", "ban_year"), {horizontal: false}));
  chartCard(assets, [], t("chart.capital"), noteFor("capital", "amount_bucket"),
    barOption(series("capital", "amount_bucket"), {horizontal: false}));

  panel.append(h("h2", {class: "section-title", text: t("section.activity")}));
  const activity = h("div", {class: "registry-chart-grid"});
  panel.append(activity);
  chartCard(activity, [], t("chart.activity_code"), noteFor("activities", "code"),
    barOption(series("activities", "code", 15)));
  chartCard(activity, [], t("chart.event_year"), noteFor("events", "closure_year"),
    barOption(series("events", "closure_year"), {horizontal: false}));
  chartCard(activity, [], t("chart.address_city"), noteFor("addresses", "city"),
    barOption(series("addresses", "city")));

  panel.append(h("h2", {class: "section-title", text: t("notes.title")}));
  panel.append(card(null, h("div", {class: "registry-notes"},
    ["source", "snapshot", "stats", "shareqty", "privacy", "properties", "counts", "evidence", "excluded"]
      .map(key => h("p", {text: t("notes." + key)})))));
}

// ------------------------------------------------------------------------------------------- tables
function renderTables(panel) {
  panel.append(h("h2", {class: "section-title", text: t("tables.title")}));
  panel.append(h("p", {text: t("tables.subtitle")}));
  const search = h("input", {type: "search", placeholder: t("tables.search"), "aria-label": t("tables.search")});
  const wrap = h("div", {class: "registry-table-wrap"});
  panel.append(h("div", {class: "registry-toolbar"},
    h("div", {class: "field"}, h("label", null, t("tables.search"), search))), wrap);

  function draw() {
    const needle = search.value.trim().toLowerCase();
    const rows = state.tables.filter(table => !needle ||
      table.label_mn.toLowerCase().includes(needle) || table.table_name.toLowerCase().includes(needle));
    const head = h("tr", null,
      h("th", {text: t("tables.name")}), h("th", {class: "num", text: t("tables.rows")}),
      h("th", {class: "num", text: t("tables.columns")}), h("th", {class: "num", text: t("tables.size")}),
      h("th", {class: "num", text: t("tables.fill")}), h("th", {text: t("tables.stats")}),
      h("th", {text: t("tables.kind")}));
    const body = rows.map(table => h("tr", null,
      h("td", null, h("div", {class: "name", text: table.label_mn}),
        h("div", {class: "muted registry-mono", text: table.table_name + ".csv"})),
      h("td", {class: "num", text: num(table.rows)}),
      h("td", {class: "num", text: num(table.columns)}),
      h("td", {class: "num", text: bytes(table.bytes)}),
      h("td", {class: "num", text: pct(table.fill_rate)}),
      h("td", null, badge(table.rows_match ? t("tables.match.yes") : t("tables.match.no"))),
      h("td", null, badge(table.kind))));
    const total = h("tr", null,
      h("td", {class: "name", text: t("tables.total")}),
      h("td", {class: "num", text: num(rows.reduce((sum, table) => sum + Number(table.rows || 0), 0))}),
      h("td", {class: "num", text: "—"}),
      h("td", {class: "num", text: bytes(rows.reduce((sum, table) => sum + Number(table.bytes || 0), 0))}),
      h("td", {class: "num", text: rows.length ? pct(rows.reduce((sum, table) => sum + Number(table.fill_rate || 0), 0) / rows.length) : "—"}),
      h("td", null, ""), h("td", null, ""));
    wrap.replaceChildren(h("table", {class: "registry-table"}, h("thead", null, head),
      h("tbody", null, body, total)));
    if (!rows.length) wrap.append(h("p", {class: "registry-empty", text: t("companies.empty")}));
  }
  search.addEventListener("input", draw);
  draw();
  panel.append(h("div", {class: "note", text: t("tables.note")}));
}

// ------------------------------------------------------------------------------------------- companies
function optionRow(value, label) { return h("option", {value}, label); }
function fillSelect(select, rows, allLabel) {
  select.replaceChildren(optionRow("", allLabel), rows.map(row => optionRow(row.bucket, row.bucket)));
}
function renderCompanies(panel, pending) {
  panel.append(h("h2", {class: "section-title", text: t("companies.title")}));
  panel.append(h("p", {text: t("companies.subtitle")}));

  const search = h("input", {type: "search", placeholder: t("companies.search"), "aria-label": t("companies.search"),
    value: state.companies.q});
  const unit = h("select", {"aria-label": t("companies.aimag")});
  const type = h("select", {"aria-label": t("companies.type")});
  const status = h("select", {"aria-label": t("companies.status")});
  fillSelect(unit, series("entities", "registry_unit"), t("companies.all"));
  fillSelect(type, series("entities", "entity_type"), t("companies.all"));
  fillSelect(status, series("entities", "status"), t("companies.all"));
  unit.value = state.companies.unit;
  type.value = state.companies.type;
  status.value = state.companies.status;

  const statusLine = h("p", {class: "chart-note"});
  const wrap = h("div", {class: "registry-table-wrap"});
  const pager = h("div", {class: "registry-toolbar"});
  const detail = h("div", {class: "registry-detail"});
  const button = h("button", {type: "button", class: "btn primary", text: t("companies.button")});
  const reset = h("button", {type: "button", class: "btn", text: t("companies.reset")});

  panel.append(h("div", {class: "registry-toolbar"},
    h("div", {class: "field"}, h("label", null, t("companies.search"), search)),
    h("div", {class: "field"}, h("label", null, t("companies.aimag"), unit)),
    h("div", {class: "field"}, h("label", null, t("companies.type"), type)),
    h("div", {class: "field"}, h("label", null, t("companies.status"), status)),
    button, reset), statusLine, wrap, pager, detail);

  async function load(offset) {
    const token = ++state.companyToken;
    state.companies.offset = offset || 0;
    state.companies.q = search.value.trim();
    state.companies.unit = unit.value;
    state.companies.type = type.value;
    state.companies.status = status.value;
    wrap.replaceChildren(h("div", {class: "progress"}));
    pager.replaceChildren();
    statusLine.textContent = t("loading");
    const filters = {};
    if (state.companies.unit) filters.registry_unit = "eq." + state.companies.unit;
    if (state.companies.type) filters.entity_type = "eq." + state.companies.type;
    if (state.companies.status) filters.status = "eq." + state.companies.status;
    const select = "entity_id,name,company_register,entity_type,registry_unit,founded,status," +
      "n_shareholders,total_shares,n_bans";
    try {
      let rows, total;
      if (state.companies.q) {
        const [byName, byRegister] = await Promise.all([
          dataset("registry_entities", {select, ...filters, name: "like.*" + state.companies.q + "*",
            order: "-total_shares", limit: 50, count: "false"}),
          dataset("registry_entities", {select, ...filters, company_register: "like." + state.companies.q + "*",
            order: "-total_shares", limit: 50, count: "false"}),
        ]);
        const merged = new Map();
        [...byName.rows, ...byRegister.rows].forEach(row => merged.set(row.entity_id, row));
        rows = [...merged.values()].sort((a, b) => (b.total_shares || 0) - (a.total_shares || 0)).slice(0, 50);
        total = rows.length;
      } else {
        const result = await dataset("registry_entities", {select, ...filters,
          order: "-total_shares", limit: state.companies.limit, offset: state.companies.offset, count: "true"});
        rows = result.rows;
        total = result.total;
      }
      if (token !== state.companyToken) return;
      statusLine.textContent = t("companies.results", {n: num(total)});
      drawRows(rows);
      drawPager(total);
    } catch (error) {
      if (token !== state.companyToken) return;
      statusLine.textContent = t("error");
      wrap.replaceChildren(h("p", {class: "registry-empty", text: error.message}));
    }
  }

  function drawRows(rows) {
    if (!rows.length) {
      wrap.replaceChildren(h("p", {class: "registry-empty", text: t("companies.empty")}));
      return;
    }
    const head = h("tr", null,
      h("th", {text: t("companies.name")}), h("th", {text: t("companies.register")}),
      h("th", {text: t("companies.entity_type")}), h("th", {text: t("companies.registry_unit")}),
      h("th", {text: t("companies.founded")}), h("th", {class: "num", text: t("companies.shareholders")}),
      h("th", {class: "num", text: t("companies.total_shares")}), h("th", {class: "num", text: t("companies.bans")}));
    const body = rows.map(row => h("tr", {class: "clickable", tabindex: "0", role: "button",
      onclick: () => showEntity(row.entity_id),
      onkeydown: event => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); showEntity(row.entity_id); } }},
      h("td", {class: "name", text: row.name || t("companies.unknown")}),
      h("td", {class: "registry-mono", text: row.company_register || "—"}),
      h("td", {text: row.entity_type || "—"}),
      h("td", {text: row.registry_unit || "—"}),
      h("td", {text: dateText(row.founded)}),
      h("td", {class: "num", text: num(row.n_shareholders)}),
      h("td", {class: "num", text: num(row.total_shares)}),
      h("td", {class: "num", text: num(row.n_bans)})));
    wrap.replaceChildren(h("table", {class: "registry-table"}, h("thead", null, head), h("tbody", null, body)));
  }

  function drawPager(total) {
    if (state.companies.q) return;
    const offset = state.companies.offset;
    const prev = h("button", {type: "button", class: "btn", text: t("companies.prev"), disabled: offset <= 0,
      onclick: () => load(Math.max(0, offset - state.companies.limit))});
    const next = h("button", {type: "button", class: "btn", text: t("companies.next"),
      disabled: offset + state.companies.limit >= total,
      onclick: () => load(offset + state.companies.limit)});
    pager.append(prev, h("span", {class: "chart-note",
      text: t("companies.showing", {from: num(total ? offset + 1 : 0), to: num(Math.min(offset + state.companies.limit, total)), n: num(total)})}), next);
  }

  async function showEntity(id) {
    detail.replaceChildren(h("div", {class: "progress"}));
    try {
      const [entity, shares] = await Promise.all([
        dataset("registry_entities", {entity_id: "eq." + id, limit: 1}),
        dataset("registry_shares", {entity_id: "eq." + id, order: "-share_qty", limit: 200}),
      ]);
      const row = entity.rows[0];
      if (!row) { detail.replaceChildren(h("p", {class: "registry-empty", text: t("companies.empty")})); return; }
      const pairs = [
        [t("companies.register"), row.company_register],
        [t("companies.state_register"), row.state_register],
        [t("companies.entity_type"), row.entity_type],
        [t("companies.company_type"), row.company_type],
        [t("companies.ownership"), row.ownership_type],
        [t("companies.profit"), row.profit_type],
        [t("companies.status"), row.status],
        [t("companies.registry_unit"), row.registry_unit],
        [t("companies.jurisdiction"), row.jurisdiction],
        [t("companies.founded"), dateText(row.founded)],
        [t("companies.dissolved"), dateText(row.dissolved)],
        [t("companies.founders"), num(row.founder_count)],
        [t("companies.interests"), num(row.n_interests)],
        [t("companies.shareholders"), num(row.n_shareholders)],
        [t("companies.beneficial"), num(row.n_beneficial)],
        [t("companies.officers"), num(row.n_officers)],
        [t("companies.entity_owners"), num(row.n_entity_owners)],
        [t("companies.total_shares"), num(row.total_shares)],
        [t("companies.max_shares"), num(row.max_shares)],
        [t("companies.bans"), num(row.n_bans) + (row.n_active_bans ? " (" + num(row.n_active_bans) + " " + t("companies.active") + ")" : "")],
        [t("companies.activities"), num(row.n_activities)],
        [t("companies.branches"), num(row.n_branches)],
        [t("companies.capital"), row.capital_mnt == null ? null : num(row.capital_mnt) + " ₮"],
      ];
      const holders = shares.rows.length
        ? h("table", {class: "registry-table"}, h("thead", null, h("tr", null,
            h("th", {text: t("companies.holder")}), h("th", {text: t("companies.holder_type")}),
            h("th", {class: "num", text: t("companies.share_qty")}),
            h("th", {class: "num", text: t("companies.share_exact")}),
            h("th", {text: t("companies.share_class")}), h("th", {text: t("companies.period")}))),
          h("tbody", null, shares.rows.map(share => h("tr", null,
            h("td", {class: "registry-mono", text: share.holder}),
            h("td", {text: share.holder_type === "person" ? t("companies.person") : t("companies.entity")}),
            h("td", {class: "num", text: num(share.share_qty)}),
            h("td", {class: "num", text: share.share_exact == null ? "—" : num(share.share_exact, 2) + "%"}),
            h("td", {text: share.share_class || "—"}),
            h("td", {text: dateText(share.start_date) + (share.end_date ? " – " + dateText(share.end_date) : "")})))))
        : h("p", {class: "registry-empty", text: t("companies.no_holders")});
      detail.replaceChildren(h("section", {class: "card registry-detail"},
        h("div", {class: "registry-detail-head"},
          h("div", null, h("h2", {text: row.name || t("companies.unknown")}),
            h("p", {class: "registry-mono", text: row.entity_id})),
          h("button", {type: "button", class: "btn", text: t("companies.close"),
            onclick: () => detail.replaceChildren()})),
        kv(pairs),
        h("h3", {class: "section-title", text: t("companies.holders")}),
        h("div", {class: "registry-table-wrap"}, holders),
        h("p", {class: "chart-note", text: t("shares.holder_note")})));
      detail.scrollIntoView({behavior: "smooth", block: "start"});
    } catch (error) {
      detail.replaceChildren(h("p", {class: "registry-empty", text: error.message}));
    }
  }

  button.addEventListener("click", () => load(0));
  reset.addEventListener("click", () => {
    search.value = ""; unit.value = ""; type.value = ""; status.value = "";
    detail.replaceChildren(); load(0);
  });
  search.addEventListener("keydown", event => { if (event.key === "Enter") load(0); });
  [unit, type, status].forEach(select => select.addEventListener("change", () => load(0)));
  load(state.companies.offset);
}

// ------------------------------------------------------------------------------------------- shares
function renderShares(panel) {
  panel.append(h("h2", {class: "section-title", text: t("shares.title")}));
  panel.append(h("p", {text: t("shares.subtitle")}));
  const values = summary("shares");
  panel.append(h("div", {class: "registry-share-kpis"},
    [["relationships", values.relationships], ["companies", values.companies], ["total", values.total_shares],
     ["median", values.median], ["p90", values.p90], ["max", values.max]]
      .map(([key, value]) => h("div", {class: "stat"}, h("span", {text: t("shares.kpi." + key)}),
        h("strong", {text: num(value)})))));

  const grid = h("div", {class: "registry-chart-grid"});
  panel.append(grid);
  chartCard(grid, [], t("chart.share_qty"), noteFor("shares", "share_qty_bucket"),
    barOption(series("shares", "share_qty_bucket"), {horizontal: false}));
  chartCard(grid, [], t("chart.share_exact"), noteFor("shares", "share_exact_bucket"),
    barOption(series("shares", "share_exact_bucket"), {horizontal: false}));
  chartCard(grid, [], t("chart.share_class"), noteFor("shares", "share_class"),
    donutOption(series("shares", "share_class")));
  chartCard(grid, [], t("chart.share_holder_type"), noteFor("shares", "holder_type"),
    donutOption(series("shares", "holder_type")));

  panel.append(h("h2", {class: "section-title", text: t("shares.top")}));
  const wrap = h("div", {class: "registry-table-wrap"});
  panel.append(wrap, h("div", {class: "note", text: t("shares.note")}));
  dataset("registry_entities", {select: "entity_id,name,company_register,entity_type,registry_unit,total_shares,n_shareholders,max_shares",
    total_shares: "gt.0", order: "-total_shares", limit: 25}).then(result => {
    wrap.replaceChildren(h("table", {class: "registry-table"},
      h("thead", null, h("tr", null,
        h("th", {text: t("companies.name")}), h("th", {text: t("companies.register")}),
        h("th", {text: t("companies.entity_type")}), h("th", {text: t("companies.registry_unit")}),
        h("th", {class: "num", text: t("companies.total_shares")}),
        h("th", {class: "num", text: t("companies.max_shares")}),
        h("th", {class: "num", text: t("companies.shareholders")}))),
      h("tbody", null, result.rows.map(row => h("tr", null,
        h("td", {class: "name", text: row.name || t("companies.unknown")}),
        h("td", {class: "registry-mono", text: row.company_register || "—"}),
        h("td", {text: row.entity_type || "—"}),
        h("td", {text: row.registry_unit || "—"}),
        h("td", {class: "num", text: num(row.total_shares)}),
        h("td", {class: "num", text: num(row.max_shares)}),
        h("td", {class: "num", text: num(row.n_shareholders)}))))));
  }).catch(error => wrap.replaceChildren(h("p", {class: "registry-empty", text: error.message})));
}

// ------------------------------------------------------------------------------------------- boot
function errorCard(error) {
  view.replaceChildren(h("section", {class: "registry-hero"},
    h("h1", {text: t("title")}), h("p", {text: t("error")}),
    h("div", {class: "note warn", text: error.message}),
    h("button", {type: "button", class: "btn primary", text: t("retry"), onclick: () => boot()})));
}

async function boot() {
  view.replaceChildren(h("div", {class: "progress"}));
  try {
    const [tables, stats, total] = await Promise.all([
      dataset("registry_tables", {order: "sort_order", limit: 100}),
      dataset("registry_stats", {limit: 10000}),
      dataset("registry_entities", {select: "entity_id", limit: 1, count: "true"}),
    ]);
    state.tables = tables.rows;
    state.stats = stats.rows;
    state.statsIndex = indexStats(state.stats);
    state.entitiesTotal = total.total;
    shell();
    renderTab();
  } catch (error) {
    errorCard(error);
  }
}

function currentTab() {
  const raw = location.hash.replace(/^#\/?/, "").split("?")[0];
  return TABS.includes(raw) ? raw : "overview";
}

window.addEventListener("hashchange", () => {
  const tab = currentTab();
  if (tab !== state.tab) { state.tab = tab; renderTab(); }
});
window.addEventListener("resize", () => state.charts.forEach(chart => chart.resize()));
document.getElementById("theme-toggle")?.addEventListener("click", () => {
  const root = document.documentElement;
  root.dataset.theme = root.dataset.theme === "blue" ? "orange" : "blue";
  try { localStorage.setItem("gazar-theme", root.dataset.theme); } catch { /* private mode */ }
  renderTab();
});

const dataDate = document.getElementById("data-date");
if (dataDate) dataDate.textContent = t("badge.snapshot");
state.tab = currentTab();
boot();
