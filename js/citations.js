// Citation counts shown on the site. data/catalog.json holds the fixed snapshot used for the paper;
// data/citations_live.json (scripts/update_citations.py, weekly) replaces the shown numbers.

import { esc } from "./util.js";

let live = null;

// Loads the catalog and puts the latest counts on its items. Without the live file the snapshot is shown.
export async function loadCatalog() {
  const [catalog, latest] = await Promise.all([
    fetch("./data/catalog.json").then(r => r.json()),
    fetch("./data/citations_live.json").then(r => (r.ok ? r.json() : null)).catch(() => null),
  ]);
  live = latest?.items ? latest : null;
  if (live) {
    catalog.items.forEach(applyLive);
    catalog.meta.max_citations = live.max_citations;
    catalog.meta.max_cpm = live.max_cpm;
  }
  return catalog;
}

export function applyLive(item) {
  const row = live?.items[item.bibkey];
  if (!row) return item;
  const [citations, cpm, citation_score, openalex, s2] = row;
  return Object.assign(item, { citations, cpm, citation_score, cit_known: true, cit_openalex: openalex, cit_s2: s2 });
}

export const citationsDate = meta => live?.updated || meta?.citations_snapshot || "";

export const scholarUrl = title => `https://scholar.google.com/scholar?q=${encodeURIComponent(`"${String(title).replace(/[.\s]+$/, "")}"`)}`;

// Semantic Scholar asks for a visible credit and link wherever its data are shown.
export function citationCreditHTML(meta, zh) {
  const link = (url, name) => `<a href="${url}" target="_blank" rel="noopener">${name}</a>`;
  const src = `${link("https://openalex.org", "OpenAlex")}${zh ? " 与 " : " and "}${link("https://www.semanticscholar.org", "Semantic Scholar")}`;
  const day = esc(citationsDate(meta));
  return zh ? `引用数取自 ${src} 中较大的一个，更新于 ${day}` : `Citation counts: the larger of ${src}, updated ${day}`;
}

export function drawerCitationHTML(item, meta, zh) {
  const n = v => (typeof v === "number" ? v.toLocaleString("en-US") : "—");
  const parts = live?.items[item.bibkey]
    ? [`OpenAlex ${n(item.cit_openalex)}`, `Semantic Scholar ${n(item.cit_s2)}`, `${zh ? "更新于" : "updated"} ${esc(citationsDate(meta))}`]
    : [];
  parts.push(`<a href="${esc(scholarUrl(item.title))}" target="_blank" rel="noopener">${zh ? "在 Google Scholar 查看" : "See on Google Scholar"} ↗</a>`);
  return `<p class="cit-detail"><strong>${zh ? "引用：" : "Citations:"}</strong> ${parts.join(" · ")}</p>`;
}

// Admin console tab: what the last weekly run changed, held back or could not find.
export function renderCitationsTab(host, ctx) {
  const zh = ctx.lang === "zh";
  const T = (a, b) => (zh ? a : b);
  if (!live) {
    host.innerHTML = `<div class="chart-card"><p class="small-muted">${T("还没有每周更新的数据，页面显示的是筛选时的引用快照。", "No weekly update yet; the site shows the screening snapshot.")}</p></div>`;
    return;
  }
  const kpi = (l, v) => `<div class="kpi-box"><div class="kpi-label">${l}</div><div class="kpi-value">${v}</div></div>`;
  const paper = bib => `<button type="button" class="bench-name-link" data-open-bib="${esc(bib)}">${esc(ctx.items.get(bib)?.name || bib)}</button>`;
  const scholar = bib => (ctx.items.get(bib) ? `<a href="${esc(scholarUrl(ctx.items.get(bib).title))}" target="_blank" rel="noopener">Google Scholar ↗</a>` : "");
  const table = (head, rows) => `<div class="admin-table-wrap"><table class="admin-table"><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
  host.innerHTML = `
    <div class="mod-summary-grid">
      ${kpi(T("更新日期", "Updated"), esc(live.updated))}
      ${kpi(T("本次有变化", "Changed"), live.changed)}
      ${kpi(T("保留旧值", "Held"), live.held.length)}
      ${kpi(T("本次没查到", "Not found"), live.not_found.length)}
    </div>
    ${live.s2_failed_batches ? `<div class="verify-banner warn" style="margin-bottom:14px;">${T("Semantic Scholar 本次没有全部返回，缺的部分沿用上次数字。", "Semantic Scholar did not answer every request; its last known numbers were kept.")}</div>` : ""}
    <h3 class="cit-tab-title">${T("保留旧值：新数字比原来少 20% 以上，请核对", "Held: the new count is more than 20% lower, please check")}</h3>
    ${live.held.length
      ? table(`<th>${T("论文", "Paper")}</th><th class="num">${T("页面显示", "Shown")}</th><th class="num">${T("新查到", "New count")}</th><th></th>`,
        live.held.map(h => `<tr><td>${paper(h.bibkey)}</td><td class="num">${h.was}</td><td class="num">${h.now}</td><td>${scholar(h.bibkey)}</td></tr>`).join(""))
      : `<p class="small-muted">${T("没有。", "None.")}</p>`}
    <h3 class="cit-tab-title">${T("两个来源都没查到，沿用原来的数字", "Found in neither source, the old number is kept")}</h3>
    ${live.not_found.length
      ? table(`<th>${T("论文", "Paper")}</th><th class="num">${T("页面显示", "Shown")}</th><th></th>`,
        live.not_found.map(b => `<tr><td>${paper(b)}</td><td class="num">${ctx.items.get(b)?.citations ?? "—"}</td><td>${scholar(b)}</td></tr>`).join(""))
      : `<p class="small-muted">${T("没有。", "None.")}</p>`}`;
}
