// Zero-dependency crisp SVG visualizations for MedBench Atlas

import { DIRECTIONS } from "./i18n.js";
import { RUBRIC_GROUPS, RUBRIC_CRITERIA, NO_STATUS_CRITERIA } from "./rubric.js";

function dirLabel(key, lang) {
  const d = DIRECTIONS.find(x => x.key === key);
  return d ? (lang === "zh" ? d.zh : d.en) : key;
}

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * Yearly Trend Column Chart (2022-2026)
 */
export function renderYearlyTrendSVG(byYear) {
  const years = Object.keys(byYear).sort();
  const vals = years.map(y => byYear[y] || 0);
  const rawStep = Math.max(...vals, 10) / 4;   // axis step: the next 1, 2, 2.5 or 5 × 10ⁿ
  const mag = 10 ** Math.floor(Math.log10(rawStep));
  const maxVal = 4 * mag * [1, 2, 2.5, 5, 10].find(k => k * mag >= rawStep);
  const W = 520, H = 220;
  const padL = 44, padR = 20, padT = 26, padB = 34;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const step = plotW / Math.max(years.length, 1);
  const barW = Math.min(54, step * 0.56);

  const gridLines = [0, 0.25, 0.5, 0.75, 1].map(f => {
    const y = padT + plotH * (1 - f);
    const v = Math.round(maxVal * f);
    return `
      <line x1="${padL}" y1="${y.toFixed(1)}" x2="${W - padR}" y2="${y.toFixed(1)}" stroke="var(--border)" stroke-dasharray="${f === 0 ? "" : "3 3"}" />
      <text x="${padL - 8}" y="${y.toFixed(1)}" text-anchor="end" dominant-baseline="middle" fill="var(--ink-muted)" font-size="10.5" font-family="var(--font-num)">${v}</text>
    `;
  }).join("");

  const bars = years.map((yr, i) => {
    const v = vals[i];
    const h = (v / maxVal) * plotH;
    const x = padL + i * step + (step - barW) / 2;
    const y = padT + plotH - h;
    const cx = x + barW / 2;
    return `
      <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="1"
            fill="var(--series-1)" />
      <text x="${cx.toFixed(1)}" y="${(y - 7).toFixed(1)}" text-anchor="middle" fill="var(--ink-primary)" font-size="11.5" font-weight="700" font-family="var(--font-num)">${v}</text>
      <text x="${cx.toFixed(1)}" y="${H - 12}" text-anchor="middle" fill="var(--ink-secondary)" font-size="11.5" font-weight="600" font-family="var(--font-num)">${esc(yr)}</text>
    `;
  }).join("");


  return `<svg viewBox="0 0 ${W} ${H}" width="100%" style="max-height:240px;display:block;">${gridLines}${bars}</svg>`;
}

/**
 * Horizontal bar chart of the main directions (clickable)
 */
export function renderCategoryBarsHTML(byCategory, lang = "zh") {
  const dirs = DIRECTIONS.filter(d => d.key !== "ALL").map(d => ({
    ...d,
    count: byCategory[d.key] || 0,
  })).sort((a, b) => b.count - a.count);
  const maxVal = Math.max(...dirs.map(d => d.count), 1);

  return `
    <div style="display:flex;flex-direction:column;gap:9px;">
      ${dirs.map(d => {
        const pct = Math.max(2, (d.count / maxVal) * 100);
        const label = lang === "zh" ? `${d.zh}` : d.en;
        return `
          <button type="button" class="cat-bar-btn" data-jump-cat="${esc(d.key)}"
                  style="display:grid;grid-template-columns:minmax(120px,170px) 1fr 48px;gap:10px;align-items:center;border:none;background:none;padding:3px 4px;border-radius:6px;cursor:pointer;text-align:left;color:var(--ink-primary);">
            <span style="font-size:12px;font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${esc(label)}</span>
            <span style="height:10px;background:var(--bg-subtle);overflow:hidden;display:block;">
              <span style="display:block;height:100%;width:${pct.toFixed(1)}%;background:var(--accent);"></span>
            </span>
            <span class="mono" style="font-size:12px;font-weight:700;text-align:right;color:var(--ink-secondary);">${d.count}</span>
          </button>
        `;
      }).join("")}
    </div>
  `;
}

/**
 * Citation Impact vs. LLM Audit Score Quadrant Scatter Plot (SVG)
 */
export function renderQuadrantScatterSVG(items, lang = "zh") {
  const audited = items.filter(x => typeof x.llm_score === "number");
  const W = 820, H = 300;
  const padL = 52, padR = 26, padT = 26, padB = 40;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const midX = padL + plotW * 0.5;
  const midY = padT + plotH * 0.5;

  const qLabels = lang === "zh"
    ? ["审计分高 · 引用少", "审计分高 · 引用多", "审计分低 · 引用少", "审计分低 · 引用多"]
    : ["High audit · few citations", "High audit · many citations", "Low audit · few citations", "Low audit · many citations"];

  const grid = `
    <rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="var(--bg-subtle)" rx="8" />
    <line x1="${midX}" y1="${padT}" x2="${midX}" y2="${padT + plotH}" stroke="var(--border-strong)" stroke-dasharray="4 4" />
    <line x1="${padL}" y1="${midY}" x2="${padL + plotW}" y2="${midY}" stroke="var(--border-strong)" stroke-dasharray="4 4" />
    <text x="${padL + 10}" y="${padT + 16}" font-size="11" fill="var(--ink-muted)">${qLabels[0]}</text>
    <text x="${padL + plotW - 10}" y="${padT + 16}" text-anchor="end" font-size="11" fill="var(--ink-muted)">${qLabels[1]}</text>
    <text x="${padL + 10}" y="${padT + plotH - 8}" font-size="11" fill="var(--ink-muted)">${qLabels[2]}</text>
    <text x="${padL + plotW - 10}" y="${padT + plotH - 8}" text-anchor="end" font-size="11" fill="var(--ink-muted)">${qLabels[3]}</text>
    ${[0, 25, 50, 75, 100].map(v => {
      const y = padT + plotH * (1 - v / 100);
      return `<text x="${padL - 8}" y="${y.toFixed(1)}" text-anchor="end" dominant-baseline="middle" font-size="10.5" font-family="var(--font-num)" fill="var(--ink-muted)">${v}</text>`;
    }).join("")}
    ${[0, 25, 50, 75, 100].map(v => {
      const x = padL + plotW * (v / 100);
      return `<text x="${x.toFixed(1)}" y="${H - 20}" text-anchor="middle" font-size="10.5" font-family="var(--font-num)" fill="var(--ink-muted)">${v}</text>`;
    }).join("")}
    <text x="${padL + plotW / 2}" y="${H - 4}" text-anchor="middle" font-size="11" font-weight="600" fill="var(--ink-secondary)">${lang === "zh" ? "引用影响力指数（0–100，对数）" : "Citation Impact Index (0–100, log)"}</text>
    <text x="14" y="${padT + plotH / 2}" text-anchor="middle" font-size="11" font-weight="600" fill="var(--ink-secondary)" transform="rotate(-90 14 ${padT + plotH / 2})">${lang === "zh" ? "LLM 审计分 (0–100)" : "LLM Audit Score (0–100)"}</text>
  `;

  // Sort label priority: high-citation landmarks first, then top LLM scores, with collision avoidance
  const placedBoxes = [];
  const prioritized = [...audited].sort((a, b) => ((b.citations >= 100 ? 1000 : 0) + b.llm_score + b.citation_score) - ((a.citations >= 100 ? 1000 : 0) + a.llm_score + a.citation_score));
  const labels = [];
  const dotPos = audited.map(item => ({
    bib: item.bibkey,
    x: padL + (Math.max(0, Math.min(100, item.citation_score || 0)) / 100) * plotW,
    y: padT + (1 - Math.max(0, Math.min(100, item.llm_score)) / 100) * plotH,
  }));
  for (const item of prioritized) {
    if (labels.length >= 10) break;
    if (!(item.citations >= 60 || item.llm_score >= 68)) continue;
    const rawName = (item.resource_name || item.name || item.bibkey).trim();
    const shortName = rawName.length > 16 ? rawName.slice(0, 15).trimEnd() + "…" : rawName;
    const cx = padL + (Math.max(0, Math.min(100, item.citation_score || 0)) / 100) * plotW;
    const cy = padT + (1 - Math.max(0, Math.min(100, item.llm_score)) / 100) * plotH;
    // CJK glyphs are about twice as wide as Latin ones
    const estW = [...shortName].reduce((w, ch) => w + (ch.charCodeAt(0) > 0x2e80 ? 10.5 : 6.2), 8);
    // Try the right side of the dot, then the left; skip the label if both hit another label or dot
    for (const toLeft of [false, true]) {
      const x1 = toLeft ? cx - 8 - estW : cx + 8;
      const x2 = x1 + estW;
      const y1 = cy - 7;
      const y2 = cy + 7;
      if (x1 < padL || x2 > W) continue;
      if (placedBoxes.some(b => !(x2 + 4 < b.x1 || x1 - 4 > b.x2 || y2 + 3 < b.y1 || y1 - 3 > b.y2))) continue;
      if (dotPos.some(d => d.bib !== item.bibkey && d.x > x1 - 6 && d.x < x2 + 6 && d.y > y1 - 5 && d.y < y2 + 5)) continue;
      placedBoxes.push({ x1, x2, y1, y2 });
      labels.push(`<text x="${(cx + (toLeft ? -9 : 9)).toFixed(1)}" y="${(cy + 3.5).toFixed(1)}" text-anchor="${toLeft ? "end" : "start"}" font-size="10" font-weight="600" fill="var(--ink-primary)" data-open-bib="${esc(item.bibkey)}" style="cursor:pointer;">${esc(shortName)}</text>`);
      break;
    }
  }

  const dots = audited.map(item => {
    const cx = padL + (Math.max(0, Math.min(100, item.citation_score || 0)) / 100) * plotW;
    const cy = padT + (1 - Math.max(0, Math.min(100, item.llm_score)) / 100) * plotH;
    const color = (item.flags || []).length ? "var(--series-3)" : "var(--series-1)";
    const r = item.citations >= 100 ? 6.5 : 5;
    return `
      <g class="scatter-pt" data-open-bib="${esc(item.bibkey)}" style="cursor:pointer;">
        <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r}" fill="${color}" fill-opacity="0.82" stroke="var(--bg-surface)" stroke-width="1.5">
          <title>${esc(item.name)} | ${lang === "zh" ? "LLM 审计" : "LLM"}: ${item.llm_score} | ${lang === "zh" ? "引用" : "Citations"}: ${item.citations}${item.category ? ` (${esc(dirLabel(item.category, lang))})` : ""}</title>
        </circle>
      </g>
    `;
  }).join("");

  return `<svg viewBox="0 0 ${W} ${H}" width="100%" style="max-height:440px;display:block;">${grid}${dots}${labels.join("")}</svg>`;
}

/**
 * Per-criterion score distribution (C1–C16), grouped.
 * dimDist: { C1: { "2": n, "1": n, "0": n, not_reported: n }, ... }
 */
export function renderDimensionHealthHTML(dimDist, lang = "zh") {
  const zh = lang === "zh";
  return RUBRIC_GROUPS.map(g => `
    <div style="margin-bottom:12px;">
      <div style="font-size:12px;font-weight:600;color:var(--ink-secondary);margin:0 0 6px;">${esc(zh ? g.zh : g.en)}</div>
      <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,340px),1fr));gap:8px 18px;">
        ${g.ids.map(id => {
          const d = RUBRIC_CRITERIA.find(x => x.id === id);
          const counts = dimDist[id] || {};
          const c2 = counts["2"] || 0;
          const c1 = counts["1"] || 0;
          const c0 = counts["0"] || 0;
          const nr = counts.not_reported || 0;
          const total = Math.max(1, c2 + c1 + c0);
          const rate2 = Math.round((100 * c2) / total);
          const name = zh ? d.zh : d.en;
          const tip = (zh ? `2 分 ${c2} · 1 分 ${c1} · 0 分 ${c0}` : `2: ${c2} · 1: ${c1} · 0: ${c0}`)
            + (NO_STATUS_CRITERIA.includes(id) ? "" : zh ? `（因没写而丢分 ${nr}）` : ` (points lost as not reported: ${nr})`);
          return `
            <div style="display:grid;grid-template-columns:170px 1fr 44px;gap:8px;align-items:center;">
              <div style="font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${esc(id + " · " + name)}">
                <strong class="mono" style="color:var(--accent);font-size:11px;">${id}</strong>
                <span style="color:var(--ink-secondary);margin-left:4px;">${esc(name)}</span>
              </div>
              <div style="display:flex;height:12px;border-radius:4px;overflow:hidden;background:var(--bg-subtle);" title="${esc(tip)}">
                <span style="width:${(100 * c2 / total).toFixed(1)}%;background:var(--level-2);"></span>
                <span style="width:${(100 * c1 / total).toFixed(1)}%;background:var(--level-1);"></span>
                <span style="width:${(100 * c0 / total).toFixed(1)}%;background:var(--level-0);"></span>
              </div>
              <span class="mono" style="font-size:11px;color:var(--ink-muted);text-align:right;" title="${zh ? "得 2 分的比例" : "Share scoring 2"}">${rate2}%</span>
            </div>
          `;
        }).join("")}
      </div>
    </div>
  `).join("");
}
