"use strict";
// Small force-directed network for the land tool's unit view (SVG, no dependencies).
// Solid edge = the two records share a key in one dataset; dashed edge = matched by name only (not verified).

const GRAPH_KINDS = {
  cell: {shape: "circle", r: 15, fill: "var(--primary)", label: true},
  component: {shape: "circle", r: 11, label: true},
  parcel: {shape: "circle", r: 6, fill: "var(--outline)", label: false},
  officer: {shape: "square", r: 11, fill: "var(--accent)", label: true},
  official: {shape: "square", r: 9, fill: "var(--surface-high)", dashed: true, label: true},
  company: {shape: "diamond", r: 12, fill: "var(--primary-container)", label: true},
  registry_company: {shape: "diamond", r: 9, fill: "var(--surface-high)", label: true},
  project: {shape: "circle", r: 5, fill: "var(--on-surface-variant)", label: false},
  licence: {shape: "square", r: 5, fill: "var(--on-surface-variant)", label: false},
};
const EDGE_LENGTH = {contains: 110, flagged: 60, decided: 95, owner: 95, name_match: 120};
const SVG_NS = "http://www.w3.org/2000/svg";

function svgEl(tag, attrs) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs || {})) node.setAttribute(k, v);
  return node;
}

function shapeFor(kind, x, y, scale = 1) {
  const spec = GRAPH_KINDS[kind] || GRAPH_KINDS.parcel;
  const r = spec.r * scale;
  if (spec.shape === "square") return svgEl("rect", {x: x - r, y: y - r, width: 2 * r, height: 2 * r, rx: 3});
  if (spec.shape === "diamond") return svgEl("path", {d: `M${x} ${y - r}L${x + r} ${y}L${x} ${y + r}L${x - r} ${y}Z`});
  return svgEl("circle", {cx: x, cy: y, r});
}

function layoutNetwork(nodes, edges, width, height) {
  const index = new Map(nodes.map((n, i) => [n.id, i]));
  const links = edges.map(e => [index.get(e.source), index.get(e.target), EDGE_LENGTH[e.kind] || 80])
    .filter(([a, b]) => a !== undefined && b !== undefined);
  const rings = {cell: 0, component: 1, parcel: 1, officer: 2, company: 2, official: 3, registry_company: 3, project: 4, licence: 4};
  let seed = 7;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const pos = nodes.map((n, i) => {
    const ring = rings[n.kind] ?? 2;
    const angle = (i / Math.max(nodes.length, 1)) * Math.PI * 2 + rand() * 0.4;
    return {x: width / 2 + Math.cos(angle) * ring * 70, y: height / 2 + Math.sin(angle) * ring * 70, vx: 0, vy: 0};
  });
  const n = nodes.length;
  const labeled = nodes.map(nd => Boolean((GRAPH_KINDS[nd.kind] || {}).label));
  for (let step = 0, temp = 40; step < 420; step++, temp *= 0.985) {
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        let dx = pos[i].x - pos[j].x, dy = pos[i].y - pos[j].y;
        const d2 = Math.max(dx * dx + dy * dy, 25);
        const f = (labeled[i] && labeled[j] ? 7800 : 2600) / d2;
        const d = Math.sqrt(d2);
        dx /= d; dy /= d;
        pos[i].vx += dx * f; pos[i].vy += dy * f; pos[j].vx -= dx * f; pos[j].vy -= dy * f;
      }
    }
    for (const [a, b, length] of links) {
      const dx = pos[b].x - pos[a].x, dy = pos[b].y - pos[a].y;
      const d = Math.max(Math.hypot(dx, dy), 1);
      const f = (d - length) * 0.06;
      pos[a].vx += (dx / d) * f; pos[a].vy += (dy / d) * f; pos[b].vx -= (dx / d) * f; pos[b].vy -= (dy / d) * f;
    }
    for (const p of pos) {
      p.vx += (width / 2 - p.x) * 0.012; p.vy += (height / 2 - p.y) * 0.012;
      const speed = Math.hypot(p.vx, p.vy);
      const limit = Math.min(speed, temp) / (speed || 1);
      p.x += p.vx * limit; p.y += p.vy * limit;
      p.vx *= 0.5; p.vy *= 0.5;
    }
  }
  return pos;
}

// data: {nodes, edges}; opts: {label(node), tip(node), edgeTip(edge), onOpen(node)}
function drawNetwork(container, data, opts) {
  const width = 900, height = 560;
  const nodes = data.nodes || [], edges = data.edges || [];
  const pos = layoutNetwork(nodes, edges, width, height);
  // Bounds include each label's approximate width so names are not cut at the edge.
  const right = pos.map((p, i) => {
    const spec = GRAPH_KINDS[nodes[i].kind] || GRAPH_KINDS.parcel;
    return p.x + spec.r + (spec.label ? 6 + String(opts.label(nodes[i]) || "").length * 8 : 0);
  });
  const xs = pos.map(p => p.x), ys = pos.map(p => p.y);
  const pad = 30;
  const minX = Math.min(...xs) - pad, minY = Math.min(...ys) - pad;
  const vbW = Math.max(Math.max(...right) + pad - minX, 200), vbH = Math.max(Math.max(...ys) + pad - minY, 200);
  const svg = svgEl("svg", {class: "graph", viewBox: `${minX} ${minY} ${vbW} ${vbH}`, role: "img",
    "aria-label": opts.title || ""});
  const index = new Map(nodes.map((nd, i) => [nd.id, i]));
  const lineLayer = svgEl("g"), nodeLayer = svgEl("g"), labelLayer = svgEl("g");
  for (const e of edges) {
    const a = pos[index.get(e.source)], b = pos[index.get(e.target)];
    if (!a || !b) continue;
    const line = svgEl("line", {x1: a.x, y1: a.y, x2: b.x, y2: b.y, class: e.basis === "name" ? "name" : "key"});
    lineLayer.append(line);
    const hit = svgEl("line", {x1: a.x, y1: a.y, x2: b.x, y2: b.y, stroke: "transparent", "stroke-width": 10});
    hit.dataset.tip = opts.edgeTip(e);
    lineLayer.append(hit);
  }
  nodes.forEach((nd, i) => {
    const p = pos[i];
    const spec = GRAPH_KINDS[nd.kind] || GRAPH_KINDS.parcel;
    const g = svgEl("g", {class: "node", tabindex: "0", role: "button"});
    const shape = shapeFor(nd.kind, p.x, p.y);
    shape.setAttribute("fill", spec.fill || `var(--series-${nd.label})`);
    if (spec.dashed) shape.setAttribute("stroke-dasharray", "3 2");
    g.append(shape);
    g.dataset.tip = opts.tip(nd);
    g.setAttribute("aria-label", opts.tip(nd).split("\n")[0]);
    const open = () => opts.onOpen(nd);
    g.addEventListener("click", open);
    g.addEventListener("keydown", ev => { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); open(); } });
    nodeLayer.append(g);
    if (spec.label) {
      const text = svgEl("text", {x: p.x + spec.r + 4, y: p.y + 5});
      text.textContent = opts.label(nd);
      labelLayer.append(text);
    }
  });
  svg.append(lineLayer, nodeLayer, labelLayer);
  container.replaceChildren(svg);
}

function networkLegend(kinds, label) {
  const wrap = document.createElement("div");
  wrap.className = "legend";
  for (const kind of kinds) {
    const spec = GRAPH_KINDS[kind];
    if (!spec) continue;
    const icon = svgEl("svg", {width: 16, height: 16, viewBox: "0 0 16 16", "aria-hidden": "true"});
    const shape = shapeFor(kind, 8, 8, Math.min(1, 6 / spec.r));
    shape.setAttribute("fill", spec.fill || "var(--outline)");
    icon.append(shape);
    const item = document.createElement("span");
    item.append(icon, label(kind));
    wrap.append(item);
  }
  for (const [cls, text] of [["key", label("edgeKey")], ["name", label("edgeName")]]) {
    const icon = svgEl("svg", {width: 28, height: 10, viewBox: "0 0 28 10", "aria-hidden": "true"});
    icon.append(svgEl("line", {x1: 1, y1: 5, x2: 27, y2: 5, stroke: "var(--on-surface-variant)", "stroke-width": 1.5,
      ...(cls === "name" ? {"stroke-dasharray": "5 4"} : {})}));
    const item = document.createElement("span");
    item.append(icon, text);
    wrap.append(item);
  }
  return wrap;
}
