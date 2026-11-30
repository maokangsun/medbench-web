// Zero-dependency crisp SVG visualizations for MedBench Atlas

import { DOMAIN_META, DIM_RUBRIC, DIRECTIONS } from "./i18n.js";

function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const COMPARE_COLORS = ["var(--series-1)", "var(--series-2)", "var(--series-3)"];

/**
 * 5-Axis Pentagon Radar Chart (CV, DP, RS, EV, TR)
 * seriesList: [{ label, scores: {CV, DP, RS, EV, TR}, color? }]
 */
export function renderRadarSVG(seriesList, size = 220, lang = "zh") {
  const cx = size / 2;
  const cy = size / 2 + 4;
  const r = size * 0.34;
  const axes = DOMAIN_META.map((d, i) => {
    const angle = (-Math.PI / 2) + (i * 2 * Math.PI) / DOMAIN_META.length;
    return {
      ...d,
      angle,
      cos: Math.cos(angle),
      sin: Math.sin(angle),
    };
  });

  const rings = [0.25, 0.5, 0.75, 1.0].map(frac => {
    const pts = axes.map(a => `${(cx + r * frac * a.cos).toFixed(1)},${(cy + r * frac * a.sin).toFixed(1)}`).join(" ");
    return `<polygon points="${pts}" fill="none" stroke="var(--border-strong)" stroke-width="0.9" stroke-dasharray="${frac === 1 ? "" : "2 2"}" opacity="${frac === 1 ? 0.9 : 0.65}" />`;
  }).join("");

  const spokes = axes.map(a => {
    const x2 = (cx + r * a.cos).toFixed(1);
    const y2 = (cy + r * a.sin).toFixed(1);
    const lx = (cx + (r + 22) * a.cos).toFixed(1);
    const ly = (cy + (r + 17) * a.sin).toFixed(1);
    const anchor = Math.abs(a.cos) < 0.2 ? "middle" : (a.cos > 0 ? "start" : "end");
    return `
      <line x1="${cx}" y1="${cy}" x2="${x2}" y2="${y2}" stroke="var(--border)" stroke-width="1" />
      <text x="${lx}" y="${ly}" text-anchor="${anchor}" dominant-baseline="middle" fill="var(--ink-secondary)" font-size="10.5" font-weight="700" font-family="var(--font-num)">${a.code}</text>
    `;
  }).join("");

  const polygons = seriesList.map((s, idx) => {
    const color = s.color || COMPARE_COLORS[idx % COMPARE_COLORS.length];
    const pts = axes.map(a => {
      const val = s.scores && typeof s.scores[a.code] === "number" ? s.scores[a.code] : 0;
      const frac = Math.max(0.04, Math.min(1, val / 100));
      return `${(cx + r * frac * a.cos).toFixed(1)},${(cy + r * frac * a.sin).toFixed(1)}`;
    });
    const dots = axes.map(a => {
      const raw = s.scores ? s.scores[a.code] : null;
      const val = typeof raw === "number" ? raw : 0;
      const frac = Math.max(0.04, Math.min(1, val / 100));
      const x = (cx + r * frac * a.cos).toFixed(1);
      const y = (cy + r * frac * a.sin).toFixed(1);
      return `<circle cx="${x}" cy="${y}" r="3.2" fill="${color}" stroke="var(--bg-surface)" stroke-width="1.4"><title>${a.code} (${lang === "zh" ? a.zh : a.en}): ${raw ?? "NA"}</title></circle>`;
    }).join("");
    return `
      <polygon points="${pts.join(" ")}" fill="${color}" fill-opacity="${seriesList.length > 1 ? 0.14 : 0.22}" stroke="${color}" stroke-width="2" stroke-linejoin="round" />
      ${dots}
    `;
  }).join("");

  return `<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" style="display:block;margin:0 auto;overflow:visible;">${rings}${spokes}${polygons}</svg>`;
}

/**
 * Yearly Trend Column Chart (2022-2026)
 */
export function renderYearlyTrendSVG(byYear) {
  const years = Object.keys(byYear).sort();
  const vals = years.map(y => byYear[y] || 0);
  const maxVal = Math.max(...vals, 10);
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
 * 9 Medical Directions Horizontal Bar Chart (clickable)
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
                  style="display:grid;grid-template-columns:126px 1fr 48px;gap:10px;align-items:center;border:none;background:none;padding:3px 4px;border-radius:6px;cursor:pointer;text-align:left;color:var(--ink-primary);">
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
  const labelEligible = new Set();
  const prioritized = [...audited].sort((a, b) => ((b.citations >= 100 ? 1000 : 0) + b.llm_score + b.citation_score) - ((a.citations >= 100 ? 1000 : 0) + a.llm_score + a.citation_score));
  const labelTextMap = new Map();
  for (const item of prioritized) {
    if (!(item.citations >= 60 || item.llm_score >= 68)) continue;
    const rawName = (item.resource_name || item.name || item.bibkey).trim();
    const shortName = rawName.length > 16 ? rawName.slice(0, 15).trimEnd() + "…" : rawName;
    const cx = padL + (Math.max(0, Math.min(100, item.citation_score || 0)) / 100) * plotW;
    const cy = padT + (1 - Math.max(0, Math.min(100, item.llm_score)) / 100) * plotH;
    const alignRight = cx > W - 155;
    const estW = shortName.length * 6.2 + 8;
    const bx1 = alignRight ? cx - 8 - estW : cx + 8;
    const bx2 = bx1 + estW;
    const by1 = cy - 7;
    const by2 = cy + 7;
    const overlaps = placedBoxes.some(b => !(bx2 + 4 < b.x1 || bx1 - 4 > b.x2 || by2 + 3 < b.y1 || by1 - 3 > b.y2));
    if (!overlaps && placedBoxes.length < 10) {
      placedBoxes.push({ x1: bx1, x2: bx2, y1: by1, y2: by2 });
      labelEligible.add(item.bibkey);
      labelTextMap.set(item.bibkey, shortName);
    }
  }

  const dots = audited.map(item => {
    const cx = padL + (Math.max(0, Math.min(100, item.citation_score || 0)) / 100) * plotW;
    const cy = padT + (1 - Math.max(0, Math.min(100, item.llm_score)) / 100) * plotH;
    const color = item.audit_status === "pilot_v0.8" ? "var(--series-2)" : "var(--series-1)";
    const r = item.citations >= 100 ? 6.5 : 5;
    const showLabel = labelEligible.has(item.bibkey);
    const alignRight = cx > W - 155;
    return `
      <g class="scatter-pt" data-open-bib="${esc(item.bibkey)}" style="cursor:pointer;">
        <circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${r}" fill="${color}" fill-opacity="0.82" stroke="var(--bg-surface)" stroke-width="1.5">
          <title>${esc(item.name)} | LLM: ${item.llm_score} | Citations: ${item.citations} (${item.category})</title>
        </circle>
        ${showLabel ? `<text x="${(cx + (alignRight ? -8 : 8)).toFixed(1)}" y="${(cy + 3.5).toFixed(1)}" text-anchor="${alignRight ? "end" : "start"}" font-size="10" font-weight="600" fill="var(--ink-primary)">${esc(labelTextMap.get(item.bibkey))}</text>` : ""}
      </g>
    `;
  }).join("");

  return `<svg viewBox="0 0 ${W} ${H}" width="100%" style="max-height:440px;display:block;">${grid}${dots}</svg>`;
}

/**
 * 21-Dimension Stacked Health Bar Chart (v1.5 n=70)
 */
export function renderDimensionHealthHTML(dimDist, lang = "zh") {
  return `
    <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(340px,1fr));gap:8px 18px;">
      ${DIM_RUBRIC.map(d => {
        const counts = dimDist[d.id] || {};
        const c2 = counts["2"] || 0;
        const c1 = counts["1"] || 0;
        const c0 = counts["0"] || 0;
        const cna = counts["NA"] || 0;
        const total = Math.max(1, c2 + c1 + c0 + cna);
        const appTotal = c2 + c1 + c0;
        const passRate = appTotal > 0 ? Math.round((100 * c2) / appTotal) : 0;
        return `
          <div style="display:grid;grid-template-columns:152px 1fr 44px;gap:8px;align-items:center;">
            <div style="font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${esc(d.id + " · " + d.zh + " / " + d.en)}">
              <strong class="mono" style="color:var(--accent);font-size:11px;">${d.id}</strong>
              <span style="color:var(--ink-secondary);margin-left:4px;">${esc(lang === "zh" ? d.zh : d.en)}</span>
            </div>
            <div style="display:flex;height:12px;border-radius:4px;overflow:hidden;background:var(--bg-subtle);" title="2: ${c2} | 1: ${c1} | 0: ${c0} | NA: ${cna}">
              <span style="width:${(100 * c2 / total).toFixed(1)}%;background:var(--level-2);"></span>
              <span style="width:${(100 * c1 / total).toFixed(1)}%;background:var(--level-1);"></span>
              <span style="width:${(100 * c0 / total).toFixed(1)}%;background:var(--level-0);"></span>
              <span style="width:${(100 * cna / total).toFixed(1)}%;background:var(--slate-na);"></span>
            </div>
            <span class="mono" style="font-size:11px;color:var(--ink-muted);text-align:right;" title="Score=2 rate among applicable papers">${passRate}%</span>
          </div>
        `;
      }).join("")}
    </div>
  `;
}
