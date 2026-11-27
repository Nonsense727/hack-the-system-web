"use strict";

const network = {
  active: false, loading: null, data: null, nodes: new Map(), view: null,
  graph: null, selected: null, highlighted: null, labels: new Map(), labelFrame: 0,
  lastLabels: 0, settled: 0, manualCamera: false, tag: null, version: 0
};
const kindColors = {au2: [0.333, 0.824, 0.678], company: [0.965, 0.722, 0.345],
  project: [0.482, 0.667, 0.953], licence: [1, 0.53, 0.48], signal: [0.906, 0.639, 0.953]};
const companyLink = {project: "built_by", licence: "held_by"};
const signalCode = n => n.id.slice(7).split("_")[0];
function networkName(n) {
  if (n.kind === "signal") return signalName(n.id.slice(7), network.data.signal_titles?.[signalCode(n)]);
  if (n.kind === "project" && (!n.label || n.label === n.id.slice(8))) return t("network.projectId", {id: n.id.slice(8)});
  return n.label || t("kind." + n.kind);
}

// Keep the original project paths for inspection even while drawing their projection.
function networkView(data, year, showProjects) {
  const all = year === "all";
  const records = data.nodes.filter(n => companyLink[n.kind] && (all || String(n.year) === year));
  const active = new Set(records.map(n => n.id));
  const recordKinds = new Map(records.map(n => [n.id, n.kind]));
  const adjacency = new Map();
  const displayEdges = [];
  function add(id, edge) {
    if (!adjacency.has(id)) adjacency.set(id, []);
    adjacency.get(id).push(edge);
    active.add(id);
  }
  for (const raw of data.edges) {
    let edge = raw;
    if (raw.kind === "flagged") {
      if (!all) {
        const weight = raw.years?.[year];
        if (!weight) continue;
        edge = {...raw, weight};
      }
    } else if (!recordKinds.has(raw.source)) continue;
    add(edge.source, edge);
    add(edge.target, edge);
    if (showProjects || recordKinds.get(edge.source) !== "project") displayEdges.push(edge);
  }
  if (!showProjects) {
    const pairs = new Map();
    for (const record of records) {
      if (record.kind !== "project") continue;
      const paths = adjacency.get(record.id) || [];
      const places = new Set(paths.filter(e => e.kind === "located_in").map(e => e.target));
      const firms = new Set(paths.filter(e => e.kind === "built_by").map(e => e.target));
      for (const place of places) for (const company of firms) {
        const key = place + "|" + company;
        if (!pairs.has(key)) pairs.set(key, {source: place, target: company, kind: "contract", weight: 0});
        pairs.get(key).weight++;
      }
    }
    displayEdges.push(...pairs.values());
  }
  const nodes = data.nodes.filter(n => (all || active.has(n.id)) && (showProjects || n.kind !== "project"));
  return {nodes, edges: displayEdges, adjacency, year, index: new Map(nodes.map((n,i) => [n.id,i]))};
}
function neighborhood(node) {
  const ids = new Set([node.id]);
  for (const e of network.view.adjacency.get(node.id) || []) {
    const other = e.source === node.id ? e.target : e.source;
    ids.add(other);
    const toCompany = companyLink[network.nodes.get(other).kind];
    if ((node.kind === "au2" || node.kind === "company") && toCompany) {
      const nextKind = node.kind === "au2" ? toCompany : "located_in";
      for (const path of network.view.adjacency.get(other) || []) if (path.kind === nextKind) ids.add(path.target);
    }
  }
  return ids;
}
function applyHighlight(ids) {
  network.highlighted = ids;
  const graph = network.graph;
  if (!graph?.isReady || !network.view) return;
  const points = [], links = [];
  if (ids) {
    for (const id of ids) if (network.view.index.has(id)) points.push(network.view.index.get(id));
    network.view.edges.forEach((e, i) => { if (ids.has(e.source) && ids.has(e.target)) links.push(i); });
  }
  graph.setConfigPartial({highlightedPointIndices: ids ? points : undefined,
    highlightedLinkIndices: ids ? links : undefined, focusedPointIndex: network.view.index.get(network.selected)});
  graph.render(undefined, 0);
  for (const [i, label] of network.labels) label.classList.toggle("dim", !!ids && !ids.has(network.view.nodes[i].id));
}

// Seed disjoint community discs before the GPU forces move individual nodes.
// The coordinates are layout coordinates only. The hubs have stable label anchors.
function layoutSeed(nodes) {
  const groups = new Map(), hubs = [];
  nodes.forEach((n,i) => {
    if (n.kind === "signal") { hubs.push(i); return; }
    if (!groups.has(n.community)) groups.set(n.community, []);
    groups.get(n.community).push(i);
  });
  const angle = Math.PI * (3 - Math.sqrt(5)), origin = 2048;
  const pos = new Float32Array(nodes.length * 2), discs = [];
  const ordered = [...groups.entries()].sort((a,b) => b[1].length - a[1].length || a[0]-b[0]);
  for (const [community, indices] of ordered) {
    const radius = 5 + 3.8 * Math.sqrt(indices.length);
    let x, y;
    for (let k=0; ; k++) {
      const r = 6 * Math.sqrt(k);
      x = 1.38 * r * Math.cos(k*angle); y = r * Math.sin(k*angle);
      if (discs.every(d => (d.x-x)**2 + (d.y-y)**2 >= (d.r+radius+2)**2)) break;
    }
    discs.push({x, y, r: radius});
    indices.forEach((index, j) => {
      const a = (j + community) * angle, r = 3.8 * Math.sqrt(j + 0.3);
      pos[index*2] = origin + x + r*Math.cos(a);
      pos[index*2+1] = origin + y + r*Math.sin(a);
    });
  }
  const extent = Math.max(65, ...discs.map(d => Math.hypot(d.x,d.y) + d.r));
  hubs.forEach((index,j) => {
    const a = j * Math.PI * 2 / hubs.length + Math.PI / 7;
    pos[index*2] = origin + Math.cos(a)*extent*0.93;
    pos[index*2+1] = origin + Math.sin(a)*extent*0.66;
  });
  return {pos, hubs};
}

function queueHubLabels() {
  if (!network.active || network.labelFrame) return;
  network.labelFrame = requestAnimationFrame(() => {
    network.labelFrame = 0;
    if (!network.graph?.isReady || !network.active) return;
    const coords = network.graph.getTrackedPointPositionsMap({nonBlocking:true});
    const stage = byId("net-labels");
    const width = stage.clientWidth, height = stage.clientHeight;
    const used = [[width - 53, 0, width, 125]]; // Keep the zoom controls clear.
    for (const [i, label] of network.labels) {
      const pos = coords.get(i);
      if (!pos) { label.hidden = true; continue; }
      const [x, y] = network.graph.spaceToScreenPosition(pos);
      if (!Number.isFinite(x + y) || x < 0 || y < 0 || x > width || y > height) { label.hidden = true; continue; }
      label.hidden = false;
      const w = label.offsetWidth, h = label.offsetHeight;
      const candidates = [[x + 7, y - h / 2], [x - w - 7, y - h / 2], [x - w / 2, y + 7], [x - w / 2, y - h - 7]];
      let placed = false;
      for (const [left, top] of candidates) {
        const l = Math.round(Math.max(3, Math.min(width - w - 3, left)));
        const u = Math.round(Math.max(3, Math.min(height - h - 3, top)));
        if (used.some(([l0, u0, r0, b0]) => l < r0 + 2 && l + w > l0 - 2 && u < b0 + 2 && u + h > u0 - 2)) continue;
        label.style.transform = "translate(" + l + "px," + u + "px)";
        used.push([l, u, l + w, u + h]);
        placed = true;
        break;
      }
      label.hidden = !placed;
    }
  });
}
function renderNetwork() {
  const graph = network.graph, v = network.view;
  if (!graph?.isReady || !network.active) return;
  const {pos, hubs} = layoutSeed(v.nodes);
  const sizes = new Float32Array(v.nodes.length), colors = new Float32Array(v.nodes.length*4), outlined = [];
  const shapes = new Float32Array(v.nodes.length), strokes = new Float32Array(v.nodes.length);
  const strokeColors = new Float32Array(v.nodes.length * 4).fill(NaN);
  v.nodes.forEach((n,i) => {
    colors.set([...kindColors[n.kind], 1], i*4);
    if (n.kind === "au2") sizes[i] = 4 + 1.35*Math.sqrt(n.risk_max ?? 0);
    else if (n.kind === "company") {
      sizes[i] = 4.2 + 1.5*Math.sqrt(n.au2_count ?? 0);
      if (n.flags?.length) outlined.push(i);
      if (n.also_licence_holder) {
        shapes[i] = 3; // Cosmos PointShape.Diamond
        strokes[i] = 1.4;
        strokeColors.set([1, 1, 1, 1], i*4);
      }
    } else sizes[i] = n.kind === "signal" ? 17 : (n.kind === "licence" ? 3.4 : 2.6);
  });
  const links = new Float32Array(v.edges.length*2), edgeColors = new Float32Array(v.edges.length*4);
  v.edges.forEach((e,i) => {
    links.set([v.index.get(e.source),v.index.get(e.target)], i*2);
    const rgb = e.kind === "flagged" ? [0.85,0.65,0.92] : [0.62,0.81,0.82];
    edgeColors.set([...rgb, 0.19 + 0.74*(1 - 1/Math.sqrt(e.weight))], i*4);
  });
  graph.setPointPositions(pos, true); graph.setPointColors(colors); graph.setPointSizes(sizes);
  graph.setPointShapes(shapes); graph.setPointStrokeWidths(strokes); graph.setPointStrokeColors(strokeColors);
  graph.setLinks(links); graph.setLinkColors(edgeColors); graph.setPinnedPoints(hubs);
  graph.setPointRenderOrder(v.nodes.map((n,i) => i).sort((a,b) => shapes[a]-shapes[b] || sizes[a]-sizes[b]));
  graph.setConfigPartial({outlinedPointIndices: outlined, highlightedPointIndices: undefined,
    highlightedLinkIndices: undefined, focusedPointIndex: undefined});
  network.labels.clear(); byId("net-labels").replaceChildren();
  for (const i of hubs) {
    const n = v.nodes[i], tag = element("button", mn["ui.hub." + signalCode(n)] || networkName(n), "net-hub");
    tag.title = networkName(n); tag.setAttribute("aria-label",tag.title); tag.hidden = true;
    tag.addEventListener("click", () => selectNetwork(n.id));
    network.labels.set(i, tag); byId("net-labels").append(tag);
  }
  graph.trackPointPositionsByIndices(hubs);
  network.manualCamera = false;
  graph.render(undefined, 0);
  graph.fitViewByPointPositions(Array.from(pos), 0, 0.12, true);
  graph.start(0.45);
  queueHubLabels();
  // Bound work on software GL and leave picking, pan and zoom active after settling.
  clearTimeout(network.settled);
  network.settled = setTimeout(() => {
    graph.stop();
    if (!network.manualCamera && !network.selected) graph.fitView(180,0.1,false);
    queueHubLabels();
  }, 3200);
}

function nodeButton(n, suffix) {
  const row = element("button", null, "net-item");
  row.type = "button"; row.dataset.node = n.id;
  row.append(element("span",networkName(n)));
  if (suffix) row.append(element("small",suffix));
  row.addEventListener("click", () => {
    closeSearch(); selectNetwork(n.id);
    if (network.graph?.isReady && network.highlighted) {
      network.manualCamera=true;
      const indices=[...network.highlighted].filter(id=>network.view.index.has(id)).map(id=>network.view.index.get(id));
      if (indices.length>1) network.graph.fitViewByPointIndices(indices,200,0.16,false);
      else network.graph.zoomToPointByIndex(network.view.index.get(n.id),200,2,false,false);
    }
  });
  return row;
}
function byLabel(a,b) { return networkName(a).localeCompare(networkName(b),"mn") || a.id.localeCompare(b.id); }
function defaultInspector() {
  const panel = byId("net-inspector");
  byId("net-side-title").textContent = t("network.connected");
  const dual = network.view.nodes.filter(n => n.also_licence_holder).sort(byLabel);
  panel.replaceChildren();
  if (dual.length) listNodes(panel, t("network.dualFirm"), dual);
  const bridges = network.view.nodes.filter(n => n.kind === "company" && n.projects > 0 && n.au2_count > 1)
    .sort((a,b) => b.au2_count-a.au2_count || b.projects-a.projects || byLabel(a,b)).slice(0,10);
  panel.append(element("h4", t("network.bridgeTitle")), element("p", t("network.bridgeScope"), "net-fact"));
  bridges.forEach(n => panel.append(nodeButton(n,t("network.placesCount", {count: number(n.au2_count)}))));
  if (!bridges.length) panel.append(element("p",t("network.noBridge"),"net-fact"));
}
function listNodes(parent, title, nodes, suffix) {
  parent.append(element("h4",title+" · "+number(nodes.length,0)));
  for (const n of nodes) parent.append(nodeButton(n,suffix ? suffix(n) : ""));
}
function selectNetwork(id) {
  if (!network.active || !network.view) return;
  const node = network.view.index.has(id) ? network.nodes.get(id) : null;
  network.selected = node?.id || null;
  const ids = node ? neighborhood(node) : null;
  applyHighlight(ids);
  byId("net-clear").hidden = !node;
  byId("net-side-scroll").scrollTop = 0;
  const panel = byId("net-inspector"), shared = byId("detail-panel");
  state.placeVersion++;
  shared.hidden = node?.kind !== "au2";
  if (!node) { defaultInspector(); return; }
  const all = [...ids].filter(k => k !== id).map(k => network.nodes.get(k));
  const places = all.filter(n => n.kind === "au2").sort(byLabel);
  const firms = all.filter(n => n.kind === "company").sort(byLabel);
  const projects = all.filter(n => n.kind === "project").sort((a,b) => (b.year||0)-(a.year||0) || byLabel(a,b));
  const licences = all.filter(n => n.kind === "licence").sort((a,b) => (b.year||0)-(a.year||0) || byLabel(a,b));
  const title = networkName(node);
  byId("net-side-title").textContent = t("network.selection", {kind: t("kind." + node.kind)});
  panel.replaceChildren();
  if (node.kind === "au2") {
    panel.append(element("p", t("network.neighbours", {projects: number(projects.length), licences: number(licences.length),
      companies: number(firms.length), signals: number(all.filter(n => n.kind === "signal").length)}), "net-fact"));
    panel.append(element("p", t("network.peak", {score: number(node.risk_max)}), "net-fact"));
    byId("net-detail-slot").append(shared);
    const period = network.view.year !== "all" ? network.view.year
      : (node.risk_latest_year || state.periods.at(-1) || network.years.at(-1));
    if (period) showPlaceDetail(node.au2,String(period),null,node.label,"published");
    else { shared.hidden=true; panel.append(element("p",t("network.noPeriod"),"net-fact")); }
    return;
  }
  panel.append(element("h3",title));
  if (node.kind === "company") {
    panel.append(element("p", t(node.projects > 0 ? "network.firmProjects" : "network.firmLicences", {count: number(node.au2_count)}),
      node.au2_count > 1 ? "net-bridge" : "net-fact"));
    if (node.also_licence_holder) panel.append(element("p", t("network.dualRole"), "dual-role"));
    if (node.status || node.ownership) panel.append(element("p",[node.status,node.ownership].filter(Boolean).join(" · "),"net-fact"));
    if (node.flags?.length) panel.append(element("p",node.flags.filter(f => ["young","banned","closed"].includes(f)).map(f => t("network." + f)).join(" · "),"net-flag"));
    listNodes(panel,t("network.linkedPlaces"),places);
    if (licences.length || node.licences || node.also_licence_holder) {
      listNodes(panel, t("kind.licence"), licences, l => l.year ? dateLabel(l.year) : "");
    }
    if (node.projects > 0) panel.append(element("h4",t("network.projects")+" · "+number(projects.length)));
    projects.forEach(p => {
      const yrs = p.year ? dateLabel(p.year) : t("date.undated");
      const sites = (network.view.adjacency.get(p.id)||[]).filter(e=>e.kind==="located_in").map(e=>network.nodes.get(e.target).label);
      // Projects remain inspectable in the collapsed view without adding invisible graph nodes.
      const row = element("div",null,"net-item");
      row.append(element("span",networkName(p)), element("small",yrs));
      panel.append(row,element("p",sites.join(", ") || t("network.noPlace"),"net-fact"));
    });
  } else if (node.kind === "signal") {
    const weights = new Map((network.view.adjacency.get(id)||[]).map(e => [e.source,e.weight]));
    places.sort((a,b) => weights.get(b.id)-weights.get(a.id) || byLabel(a,b));
    listNodes(panel,t("network.signalPlaces"),places,n=>t("network.periodCount", {count: number(weights.get(n.id))}));
  } else if (node.kind === "licence") {
    if (node.type) panel.append(element("p", node.type, "net-fact"));
    if (node.year) panel.append(element("p", t("network.grantYear", {when: dateLabel(node.year)}), "net-fact"));
    if (node.in_protected != null) {
      panel.append(element("p", node.in_protected ? t("network.overlap") : t("network.noOverlap"),
        node.in_protected ? "net-flag" : "net-fact"));
    }
    listNodes(panel, t("network.holder"), firms);
    listNodes(panel, t("kind.au2"), places);
  } else {
    panel.append(element("p",[t("network.projectId", {id: node.id.slice(8)}), node.year && dateLabel(node.year)].filter(Boolean).join(" · "),"net-fact"));
    listNodes(panel,t("network.contractor"),firms); listNodes(panel,t("kind.au2"),places);
  }
}
function refreshNetwork() {
  if (!network.data || !network.active) return;
  closeSearch(); byId("net-hover").hidden = true;
  network.view = networkView(network.data,byId("net-year").value,byId("net-projects").checked);
  const v = network.view;
  byId("net-count").textContent = t("network.count", {nodes: number(v.nodes.length), edges: number(v.edges.length)});
  byId("net-signal-list").replaceChildren(...v.nodes.filter(n => n.kind === "signal").sort(byLabel).map(n => nodeButton(n)));
  renderNetwork();
  selectNetwork(network.selected);
}
function closeSearch() { byId("net-results").hidden=true; byId("net-search").setAttribute("aria-expanded","false"); }
function searchNetwork() {
  const input=byId("net-search"), menu=byId("net-results"), query=input.value.trim().toLowerCase();
  if (!query || !network.view) { closeSearch(); return; }
  const matches=network.view.nodes.filter(n => ["au2", "company", "licence"].includes(n.kind) &&
    (networkName(n).toLowerCase().includes(query) || n.au2?.startsWith(query)));
  matches.sort((a,b)=>Number(networkName(b).toLowerCase().startsWith(query))-Number(networkName(a).toLowerCase().startsWith(query)) || byLabel(a,b));
  menu.replaceChildren(...matches.slice(0,25).map(n=>nodeButton(n,t("kind." + n.kind))));
  if (!matches.length) menu.append(element("p",t("network.noMatch"),"empty"));
  menu.hidden=false; input.setAttribute("aria-expanded","true");
}
byId("net-search").addEventListener("input",searchNetwork);
byId("net-search").addEventListener("focus",searchNetwork);
byId("net-search").addEventListener("keydown",e=>{
  const first=byId("net-results").querySelector("button");
  if (e.key==="Escape") closeSearch();
  if (!byId("net-results").hidden && first && (e.key==="ArrowDown" || e.key==="Enter")) {
    e.preventDefault(); if (e.key==="Enter") first.click(); else first.focus();
  }
});
byId("net-results").addEventListener("keydown",e=>{
  if (e.key==="Escape") { byId("net-search").focus(); closeSearch(); }
  if (e.key==="ArrowDown" || e.key==="ArrowUp") {
    e.preventDefault(); const next=e.key==="ArrowDown" ? e.target.nextElementSibling : e.target.previousElementSibling;
    (next || byId("net-search")).focus();
  }
});
document.addEventListener("pointerdown",e=>{if (!e.target.closest(".net-search-wrap")) closeSearch();});
byId("net-year").addEventListener("change",refreshNetwork);
byId("net-projects").addEventListener("change",refreshNetwork);
byId("net-clear").addEventListener("click",()=>selectNetwork(null));
byId("net-in").addEventListener("click",()=>{const g=network.graph;if(g?.isReady){network.manualCamera=true;g.setZoomLevel(g.getZoomLevel()*1.5,180,false);}});
byId("net-out").addEventListener("click",()=>{const g=network.graph;if(g?.isReady){network.manualCamera=true;g.setZoomLevel(g.getZoomLevel()/1.5,180,false);}});
byId("net-fit").addEventListener("click",()=>network.graph?.fitView(200,0.12,false));
window.addEventListener("resize",queueHubLabels);

function useGraphSnapshot(snapshot) {
    const data = snapshot.data, menu = byId("net-year"), selectedYear = menu.value;
    network.data=data; network.tag=snapshot.tag; network.nodes=new Map(data.nodes.map(n=>[n.id,n]));
    const years=new Set(data.nodes.filter(n=>companyLink[n.kind] && n.year).map(n=>String(n.year)));
    for (const e of data.edges) for (const y of Object.keys(e.years||{})) years.add(y);
    network.years=[...years].sort();
    menu.replaceChildren(new Option(t("network.allYears"), "all"), ...[...network.years].reverse().map(y=>new Option(dateLabel(y),y)));
    if (years.has(selectedYear)) menu.value=selectedYear;
    byId("net-year-note").hidden=true;
    if (data.undated_links || data.unresolved_years) {
      const notes=[];
      if(data.undated_links) notes.push(t("network.undated", {count: number(data.undated_links)}));
      if(data.unresolved_years) notes.push(t("network.incomplete", {count: number(data.unresolved_years)}));
      byId("net-year-note").textContent=notes.join(" ");
      byId("net-year-note").hidden=false;
    }
}
async function openNetwork() {
  const version = ++network.version, revalidate = !!network.data;
  if (!network.loading) network.loading = (async()=>{
    const [snapshot] = await Promise.all([readSnapshot("graph", null),import("/cosmos-3.6.1.min.js")]);
    useGraphSnapshot(snapshot);
    network.graph=new Cosmos.Graph(byId("net-canvas"),{
      backgroundColor:"#10292d", randomSeed:7, rescalePositions:false, fitViewOnInit:false,
      transitionDuration:0, pixelRatio:Math.min(devicePixelRatio,1.5), scalePointsOnZoom:false,
      linkDefaultWidth:0.6, linkVisibilityMinTransparency:1, linkGreyoutOpacity:0.035,
      pointGreyoutOpacity:0.15, outlinedPointRingColor:"#ff5559", focusedPointRingColor:"#ffffff",
      simulationRepulsionSamples:24, simulationLinkDistance:24, simulationLinkSpring:0.34,
      simulationGravity:0.07, simulationRepulsionFromMouse:0,
      onPointClick:i=>selectNetwork(network.view?.nodes[i]?.id), onBackgroundClick:()=>selectNetwork(null),
      onPointMouseOver:i=>{const n=network.view?.nodes[i];if(n){byId("net-hover").textContent=networkName(n);byId("net-hover").hidden=false;}},
      onPointMouseOut:()=>{byId("net-hover").hidden=true;},
      onSimulationTick:()=>{if(performance.now()-network.lastLabels>90){network.lastLabels=performance.now();queueHubLabels();}},
      onSimulationEnd:queueHubLabels,onZoom:queueHubLabels,onZoomEnd:queueHubLabels,
      onZoomStart:(_,userDriven)=>{ if (userDriven) network.manualCamera=true; }
    });
    await network.graph.ready;
    byId("net-loading").hidden=true;
  })();
  try { await network.loading; }
  catch (error) {
    byId("net-loading").textContent = network.data ? t("network.noDrawing") : t("network.error");
    if (!network.data) network.loading = null;
  }
  if (version !== network.version || !network.active) return;
  if (!network.view) refreshNetwork();
  else { selectNetwork(network.selected); queueHubLabels(); }
  if (revalidate) {
    try {
      const snapshot = await readSnapshot("graph", network.tag);
      if (version === network.version && snapshot) { useGraphSnapshot(snapshot); refreshNetwork(); }
    } catch (error) { if (version === network.version) showError(error); }
  }
}
function leaveNetwork() {
  network.version++;
  clearTimeout(network.settled);
  if (network.graph?.isReady) network.graph.stop();
  closeSearch();
}
