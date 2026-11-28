"use strict";
// Dashboard charts for the journalist tab, drawn with Apache ECharts (loaded in tool.html) in the tool's
// Material 3 colours. Each helper returns a chart card; clicking a bar opens the linked page.

function cssVar(name, fallback) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;
}

function chartCard(title, note, height, option, onClick) {
  const box = h("div", {class: "chart-box", style: `height:${height}px`});
  const card = h("section", {class: "card chart-card"}, h("h2", {text: title}), note ? h("p", {class: "small muted", text: note}) : null, box);
  requestAnimationFrame(() => {
    if (!window.echarts || !box.isConnected) { box.replaceWith(h("p", {class: "small muted", text: t("r.d.noCharts")})); return; }
    const chart = echarts.init(box, null, {renderer: "svg"});
    chart.setOption(themed(option));
    if (onClick) chart.on("click", p => onClick(p));
    new ResizeObserver(() => chart.resize()).observe(box);
  });
  return card;
}

function themed(option) {
  const text = cssVar("--on-surface-variant", "#555"), grid = cssVar("--outline-variant", "#ddd");
  const axis = {axisLabel: {color: text, fontFamily: "Roboto"}, axisLine: {lineStyle: {color: grid}},
                splitLine: {lineStyle: {color: grid, type: "dashed"}}, axisTick: {show: false}};
  const merge = a => (Array.isArray(a) ? a : [a]).map(x => ({...axis, ...x, axisLabel: {...axis.axisLabel, ...(x.axisLabel || {})}}));
  return {
    animationDuration: 500, textStyle: {fontFamily: "Roboto, system-ui, sans-serif"},
    grid: {left: 8, right: 24, top: 28, bottom: 8, containLabel: true},
    tooltip: {trigger: "axis", axisPointer: {type: "shadow"}, backgroundColor: cssVar("--surface-high", "#fff"),
              borderColor: grid, textStyle: {color: cssVar("--on-surface", "#222")}},
    legend: option.series.length > 1 ? {top: 0, right: 0, textStyle: {color: text}, icon: "roundRect", itemWidth: 12, itemHeight: 8} : undefined,
    ...option, xAxis: merge(option.xAxis), yAxis: merge(option.yAxis),
  };
}

function hbar(labels, series, opts = {}) {
  // Horizontal bars, first row on top. series: [{name, data, color}]
  return {
    yAxis: {type: "category", data: labels.slice().reverse(), axisLabel: {width: opts.labelWidth || 150, overflow: "truncate"}},
    xAxis: {type: "value", name: opts.unit || "", nameTextStyle: {color: cssVar("--on-surface-variant", "#555")}},
    series: series.map(s => ({type: "bar", name: s.name, data: s.data.slice().reverse(), barMaxWidth: 18,
      itemStyle: {color: s.color, borderRadius: [0, 4, 4, 0]},
      label: opts.labels ? {show: true, position: "right", color: cssVar("--on-surface-variant", "#555"), formatter: opts.labels} : undefined})),
  };
}

function riskColor(value, max) {
  const ramp = ["--ramp-2", "--ramp-3", "--ramp-4", "--ramp-5"].map(v => cssVar(v, "#d9650a"));
  return ramp[Math.min(ramp.length - 1, Math.floor((value / (max || 1)) * ramp.length * 0.999))];
}

function findingsCharts(f, provinces) {
  const primary = cssVar("--primary", "#a04100"), muted = cssVar("--ramp-none", "#bbb"), accent = cssVar("--accent", "#e8710a");
  const out = [];
  const top = f.top_risk.slice(0, 8), maxRisk = Math.max(...top.map(r => r.risk));
  out.push(chartCard(t("r.d.top", {year: f.year}), t("r.d.topNote"), 300, {
    ...hbar(top.map(r => `${r.au2_name} (${r.au1_name})`), [{name: t("r.c.score"), data: top.map(r => ({value: r.risk, itemStyle: {color: riskColor(r.risk, maxRisk)}}))}],
      {labels: p => Number(p.value).toFixed(1), labelWidth: 170}),
  }, p => { const r = top[top.length - 1 - p.dataIndex]; if (r) location.hash = `#/soum/${r.au2}?period=${f.year}`; }));

  if (provinces && provinces.length) {
    out.push(chartCard(t("r.d.provinces", {year: f.year}), t("r.d.provincesNote"), 300, {
      ...hbar(provinces.map(p => p.name), [
        {name: t("r.d.mean"), data: provinces.map(p => +p.mean.toFixed(1)), color: primary},
        {name: t("r.d.max"), data: provinces.map(p => +p.max.toFixed(1)), color: muted}], {labelWidth: 120}),
    }, p => { const r = provinces[provinces.length - 1 - p.dataIndex]; if (r) location.hash = `#/risk?period=${f.year}&q=${encodeURIComponent(r.name)}`; }));
  }

  const auctions = f.auction_signals.slice(0, 6);
  if (auctions.length) out.push(chartCard(t("r.d.auctions"), t("r.f.auctionsNote"), 260, {
    ...hbar(auctions.map(r => `${r.au2_name} ${r.period}`), [
      {name: t("r.d.thisSoum"), data: auctions.map(r => Math.round(r.value * 100)), color: primary},
      {name: t("r.d.others"), data: auctions.map(r => Math.round(r.baseline * 100)), color: muted}], {unit: "%", labelWidth: 140}),
  }, p => { const r = auctions[auctions.length - 1 - p.dataIndex]; if (r) location.hash = `#/soum/${r.au2}?period=${r.period}`; }));

  const decl = (f.declarations || []).slice(0, 8);
  if (decl.length) out.push(chartCard(t("r.d.declarations"), t("r.f.declNote"), 300, {
    ...hbar(decl.map(r => r.officer_key), [
      {name: t("r.c.assetsChange"), data: decl.map(r => Math.round((r.assets_change || 0) / 1e6)), color: accent},
      {name: t("r.c.income"), data: decl.map(r => Math.round((r.income_cumulative || 0) / 1e6)), color: muted}], {unit: "сая ₮", labelWidth: 120}),
  }, p => { const r = decl[decl.length - 1 - p.dataIndex]; if (r && r.au2) location.hash = `#/network?id=${encodeURIComponent(`officer:${r.au2}:${r.officer_key}`)}`; }));

  if (f.ub && f.ub.length) out.push(chartCard(t("r.d.ub", {year: f.year}), t("r.d.ubNote"), 320, {
    ...hbar(f.ub.map(r => r.au2_name), [{name: t("r.c.rankNational"), data: f.ub.map(r => ({value: r.risk, rank: r.rank, itemStyle: {color: primary}}))}],
      {labels: p => `${Number(p.value).toFixed(1)} · #${p.data.rank}`, labelWidth: 130}),
  }, p => { const r = f.ub[f.ub.length - 1 - p.dataIndex]; if (r) location.hash = `#/soum/${r.au2}?period=${f.year}`; }));
  return out;
}

function provinceSummary(rows, placeOf) {
  const groups = {};
  rows.forEach(r => {
    const p = placeOf(r.au2).province || "—";
    (groups[p] = groups[p] || []).push(r.risk || 0);
  });
  return Object.entries(groups).map(([name, v]) => ({name, mean: v.reduce((a, b) => a + b, 0) / v.length, max: Math.max(...v), n: v.length}))
    .sort((a, b) => b.mean - a.mean).slice(0, 10);
}
