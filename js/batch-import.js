// Admin console, "Batch import" tab: paste DOIs / arXiv IDs or load a CSV, look the papers up,
// correct them in a table, then store them as ordinary submissions (public at once when review is off).

import { DIRECTIONS } from "./i18n.js";
import { createPendingSubmissions } from "./supabase-client.js";
import { buildDuplicateIndex, lookupPapers, normTitle, parsePaperIdentifier } from "./verifier.js";
import { esc, showToast, toCsv, downloadText, safeHttpUrl, doiToUrl } from "./util.js";

const MAX_ROWS = 500;
const SUBMITTED_BY = "MedBench Atlas team";
const FIELDS = ["doi_or_arxiv", "name", "title", "category", "venue", "year", "task", "repo_url"];
const HEADER_ALIASES = { doi: "doi_or_arxiv", arxiv: "doi_or_arxiv", id: "doi_or_arxiv", direction: "category", repo: "repo_url" };
const CATEGORIES = DIRECTIONS.filter(d => d.key !== "ALL");

const B = { text: "", rows: [], busy: "", note: "", nextKey: 1 };
let ctx = null;   // { lang, existing(): items to check duplicates against, onImported() }
let host = null;
const T = (zh, en) => (ctx.lang === "zh" ? zh : en);

// ---------- Input ----------
export function parseCsv(text) {
  const rows = [[]];
  let cell = "", quoted = false;
  const s = String(text).replace(/^\uFEFF/, "");
  const sep = (s.split(/\r?\n/, 1)[0].match(/\t/g) || []).length > 1 ? "\t" : ",";
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === sep) { rows.at(-1).push(cell); cell = ""; }
    else if (c === "\n") { rows.at(-1).push(cell); cell = ""; rows.push([]); }
    else if (c !== "\r") cell += c;
  }
  rows.at(-1).push(cell);
  return rows.map(r => r.map(x => x.trim())).filter(r => r.some(Boolean));
}

export function categoryKey(v) {
  const n = String(v || "").trim().toLowerCase();
  return n ? CATEGORIES.find(d => [d.key, d.zh, d.en].some(x => x.toLowerCase() === n))?.key || "" : "";
}

// Rows of { doi_or_arxiv, name, ... } from a CSV with a header line
export function rowsFromCsv(text) {
  const [head = [], ...body] = parseCsv(text);
  const cols = head.map(h => { const k = h.toLowerCase().replace(/[\s/-]+/g, "_"); return HEADER_ALIASES[k] || k; });
  if (!cols.includes("doi_or_arxiv") && !cols.includes("title")) return null;
  // csvCell() puts ' before = + - @ when it writes a file; take it off again
  return body.map(r => Object.fromEntries(cols.map((c, i) => [c, (r[i] || "").replace(/^'(?=[=+\-@])/, "")]).filter(([c]) => FIELDS.includes(c))));
}

export const idsFromText = text => String(text).split(/[\s,;，；、]+/).filter(Boolean);

export function shortName(title) {
  const t = String(title || "").trim();
  const head = t.match(/^(.{2,40}?)(?:\s*[:：,—]\s|：|\s+\(|\s+-\s)/)?.[1]?.trim() || "";
  return head && head.split(/\s+/).length <= 6 && !/^(a|an|the|towards?|on)\s/i.test(head) ? head : t.slice(0, 64) + (t.length > 64 ? "…" : "");
}

function makeRow(raw) {
  const input = raw.doi_or_arxiv || "";
  const parsed = parsePaperIdentifier(input);
  const year = Number(raw.year);
  return {
    key: B.nextKey++, input, doi: parsed.doi, arxivId: parsed.arxivId, badId: Boolean(input) && parsed.kind === "unknown",
    name: raw.name || "", title: raw.title || "", venue: raw.venue || "", year: Number.isInteger(year) && year > 0 ? year : "",
    category: categoryKey(raw.category), task: (raw.task || "").slice(0, 1000), repo_url: safeHttpUrl(raw.repo_url),
    citations: 0, meta: null, dup: null, selected: true, error: "",
  };
}

// ---------- Checks ----------
export function missingFields(r) {
  const out = [];
  if (r.name.trim().length < 2 || r.name.length > 140) out.push("name");
  if (r.title.trim().length < 5 || r.title.length > 350) out.push("title");
  if (!r.category) out.push("category");
  if (r.venue.trim().length < 2 || r.venue.length > 160) out.push("venue");
  if (!(r.year >= 2015 && r.year <= 2030)) out.push("year");
  return out;
}

// Duplicates against the site and within the list itself
export function markDuplicates(rows, existing) {
  const index = buildDuplicateIndex(existing);
  const seen = new Map();
  for (const r of rows) {
    const hit = index.find({ doi: r.doi, arxivId: r.arxivId, title: r.title })
      || (r.meta?.canonicalDoi && index.find({ doi: r.meta.canonicalDoi }));
    const t = normTitle(r.title);
    const keys = [r.doi, r.meta?.canonicalDoi, t.length >= 16 ? t : ""].filter(Boolean);
    const twin = keys.map(k => seen.get(k)).find(Boolean);
    r.dup = hit ? { item: hit.item, reason: hit.reason } : twin ? { row: twin, reason: "list" } : null;
    if (!r.dup) keys.forEach(k => seen.set(k, r));
  }
}

export function rowStatus(r) {
  if (r.dup) return "duplicate";
  if (missingFields(r).length) return !r.meta && !r.title ? "not_found" : "missing";
  return "ready";
}

const importable = () => B.rows.filter(r => r.selected && rowStatus(r) === "ready");

// ---------- Actions ----------
async function addRows(raws) {
  raws = raws.filter(r => r.doi_or_arxiv || r.title);
  const room = MAX_ROWS - B.rows.length;
  B.note = raws.length > room ? T(`一次最多处理 ${MAX_ROWS} 篇，后面的 ${raws.length - room} 篇没有读入。`, `At most ${MAX_ROWS} papers at a time; the last ${raws.length - room} were not read.`) : "";
  const rows = raws.slice(0, Math.max(0, room)).map(makeRow);
  if (!rows.length) { draw(); return; }
  B.rows.push(...rows);
  const ids = [...new Set(rows.map(r => r.doi).filter(Boolean))];
  const progress = n => { B.busy = T(`正在查询 ${n} / ${ids.length}`, `Looking up ${n} / ${ids.length}`); const el = host?.querySelector("#bi-busy"); if (el) el.textContent = B.busy; };
  progress(0);
  draw();
  try {
    const found = await lookupPapers(ids, progress);
    for (const r of rows) {
      const m = found.get(r.doi);
      if (!m) continue;
      r.meta = m;
      r.title = r.title || m.title.slice(0, 350);
      r.venue = r.venue || m.venue.slice(0, 160);
      r.year = r.year || m.year || "";
      r.citations = m.citations;
    }
  } finally {
    for (const r of rows) if (!r.name && r.title) r.name = shortName(r.title);
    B.busy = "";
    markDuplicates(B.rows, ctx.existing());
    draw();
  }
}

async function readFile(file) {
  const buf = await file.arrayBuffer();
  let text;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(buf); }
  catch { text = new TextDecoder("gb18030").decode(buf); }   // CSV saved by Excel in Chinese Windows
  const raws = rowsFromCsv(text);
  if (!raws) {
    B.note = T("没有找到表头。第一行需要包含 doi_or_arxiv 或 title，可以先下载模板。", "No header line found. The first line needs doi_or_arxiv or title; see the template.");
    return draw();
  }
  await addRows(raws);
}

async function submit() {
  const rows = importable();
  if (!rows.length || B.busy) return;
  B.busy = T(`正在导入 0 / ${rows.length}`, `Importing 0 / ${rows.length}`);
  draw();
  const results = await createPendingSubmissions(rows.map(r => ({
    name: r.name.trim(), title: r.title.trim(), category: r.category, venue: r.venue.trim(), year: r.year,
    doi: r.doi, repo_url: r.repo_url, task: r.task, citations: r.citations, data_access: "not_stated", submitted_by: SUBMITTED_BY, doi_meta: r.meta || {},
  })), n => { const el = host?.querySelector("#bi-busy"); if (el) el.textContent = T(`正在导入 ${n} / ${rows.length}`, `Importing ${n} / ${rows.length}`); });
  const done = new Set();
  results.forEach((err, i) => { if (err) rows[i].error = err; else done.add(rows[i].key); });
  B.rows = B.rows.filter(r => !done.has(r.key));
  B.busy = "";
  B.note = done.size < rows.length ? T(`${rows.length - done.size} 篇导入失败，原因见表格。`, `${rows.length - done.size} papers failed; see the table.`) : "";
  if (done.size) showToast(ctx.reviewRequired
    ? T(`已导入 ${done.size} 篇，等待审核`, `${done.size} papers added to the review queue`)
    : T(`已导入 ${done.size} 篇，已公开`, `${done.size} papers imported and public`));
  // Show the queue only when nothing is left to fix here
  await ctx.onImported(done.size > 0 && !B.rows.length);
}

function template() {
  downloadText("medbench_batch_template.csv", toCsv([FIELDS,
    ["10.1038/s41586-023-06291-2", "MultiMedQA", "", "text_language", "", "", "", ""],
    ["2503.10694", "", "", "text_language", "", "", "", ""]]), "text/csv;charset=utf-8");
}

// ---------- Drawing ----------
export function renderBatchTab(el, context) {
  host = el; ctx = context;
  markDuplicates(B.rows, ctx.existing());
  draw();
}

const STATUS = {
  ready: ["可导入", "Ready", "pill-emerald"],
  missing: ["缺信息", "Incomplete", "pill-amber"],
  not_found: ["查不到", "Not found", "pill-amber"],
  duplicate: ["重复", "Duplicate", "pill-rose"],
};
const FIELD_TEXT = { name: ["名称", "name"], title: ["标题", "title"], category: ["方向", "direction"], venue: ["发表处", "venue"], year: ["年份", "year"] };

function statusHTML(r) {
  const st = rowStatus(r);
  const [zh, en, cls] = STATUS[st];
  let why = "";
  if (r.dup) {
    const d = r.dup.item || r.dup.row;
    const where = r.dup.row ? T("本次列表中已有", "already in this list") : d.status && d.status !== "approved" ? T("投稿中已有", "already submitted") : T("库中已有", "already on the site");
    why = `${where}: ${esc(d.name || d.title)}`;
  } else {
    const miss = missingFields(r).map(f => T(...FIELD_TEXT[f]));
    if (r.badId) why = T("无法识别编号，请核对", "identifier not recognised");
    else if (r.doi && !r.meta) why = T("没查到这篇论文，请核对编号", "no record found, please check the identifier");
    if (st === "not_found") why += T("；也可以手动填写后导入", "; or fill in the row by hand");
    else if (miss.length) why += `${why ? "; " : ""}${T("需补：", "needs: ")}${miss.join(T("、", ", "))}`;
  }
  return `<span class="pill ${cls}">${T(zh, en)}</span>${why ? `<div class="bi-why">${why}</div>` : ""}${r.error ? `<div class="bi-why err">${esc(r.error)}</div>` : ""}`;
}

function catOptions(sel) {
  return `<option value="">${T("选择方向", "Choose")}</option>` + CATEGORIES.map(d => `<option value="${d.key}" ${sel === d.key ? "selected" : ""}>${esc(T(d.zh, d.en))}</option>`).join("");
}

function draw() {
  if (!host?.isConnected) return;
  const n = k => B.rows.filter(r => rowStatus(r) === k).length;
  const lock = B.busy ? "disabled" : "";
  host.innerHTML = `
    <div class="chart-card bi-input">
      <label for="bi-text"><strong>${T("粘贴 DOI 或 arXiv 编号", "Paste DOIs or arXiv IDs")}</strong></label>
      <p class="small-muted">${T("每行一个，也可以粘贴链接。", "One per line; links also work. ")}${ctx.reviewRequired ? T("导入后先进入待审核，通过后才公开。", "Papers go to the review queue first. ") : T("导入后直接公开。", "Papers are public as soon as they are imported. ")}${T("这些论文标为社区投稿，不计入筛选得到的论文。", "They are shown as community submissions, separate from the screened list.")}</p>
      <textarea id="bi-text" class="input-ctrl" rows="5" placeholder="10.1038/s41586-023-06291-2&#10;2503.10694" ${lock}>${esc(B.text)}</textarea>
      <div class="bi-actions">
        <button type="button" class="btn btn-primary" data-bi="lookup" ${lock}>${T("查询", "Look up")}</button>
        <label class="btn btn-secondary bi-file">${T("上传 CSV", "Upload CSV")}<input type="file" id="bi-file" accept=".csv,text/csv" ${lock} /></label>
        <button type="button" class="btn btn-ghost" data-bi="template">${T("下载 CSV 模板", "CSV template")}</button>
        <span id="bi-busy" class="small-muted" role="status">${esc(B.busy)}</span>
      </div>
      ${B.note ? `<div class="verify-banner warn">${esc(B.note)}</div>` : ""}
    </div>
    ${B.rows.length ? `
    <div class="admin-toolbar bi-toolbar">
      <span id="bi-counts" class="small-muted">${countsText(n)}</span>
      <select class="filter-select" id="bi-all-cat" aria-label="${T("把勾选的论文设为同一方向", "Set direction of checked papers")}" ${lock}><option value="">${T("勾选的设为同一方向", "Set checked to…")}</option>${CATEGORIES.map(d => `<option value="${d.key}">${esc(T(d.zh, d.en))}</option>`).join("")}</select>
      <button type="button" class="btn btn-xs btn-ghost" data-bi="drop" ${lock}>${T("移除重复", "Remove duplicates")}</button>
      <button type="button" class="btn btn-xs btn-ghost" data-bi="clear" ${lock}>${T("清空列表", "Clear list")}</button>
      <button type="button" class="btn btn-primary" id="bi-submit" data-bi="submit" ${lock || (importable().length ? "" : "disabled")}>${submitText()}</button>
    </div>
    <div class="admin-table-wrap"><table class="admin-table bi-table">
      <thead><tr><th><input type="checkbox" id="bi-check-all" aria-label="${T("全选", "Select all")}" ${B.rows.every(r => r.selected) ? "checked" : ""} /></th><th>${T("状态", "Status")}</th><th>${T("名称和标题", "Name and title")}</th><th>${T("方向", "Direction")}</th><th>${T("发表处和年份", "Venue and year")}</th><th class="num">${T("引用", "Citations")}</th><th></th></tr></thead>
      <tbody>${B.rows.map(rowHTML).join("")}</tbody></table></div>` : ""}`;
  bind();
}

const countsText = n => [["ready", "可导入", "ready"], ["missing", "缺信息", "incomplete"], ["not_found", "查不到", "not found"], ["duplicate", "重复", "duplicate"]]
  .map(([k, zh, en]) => `${T(zh, en)} ${n(k)}`).join(" · ");
const submitText = () => T(`导入 ${importable().length} 篇`, `Import ${importable().length}`);

function rowHTML(r) {
  const lock = B.busy ? "disabled" : "";
  const inp = (f, label, extra = "") => `<input class="input-ctrl" data-f="${f}" value="${esc(r[f])}" aria-label="${label}" placeholder="${label}" ${extra} ${lock} />`;
  const url = doiToUrl(r.doi);
  return `<tr data-key="${r.key}">
    <td><input type="checkbox" data-f="selected" aria-label="${T("选择", "Select")}" ${r.selected ? "checked" : ""} ${lock} /></td>
    <td class="bi-status">${statusHTML(r)}</td>
    <td class="bi-main">${inp("name", T("名称", "Name"), 'maxlength="140"')}${inp("title", T("论文标题", "Paper title"), 'maxlength="350"')}
      ${url ? `<a href="${esc(url)}" target="_blank" rel="noopener">${esc(r.arxivId ? `arXiv:${r.arxivId}` : r.doi)} ↗</a>` : `<span class="small-muted">${esc(r.input || "—")}</span>`}</td>
    <td><select class="input-ctrl" data-f="category" aria-label="${T("方向", "Direction")}" ${lock}>${catOptions(r.category)}</select></td>
    <td class="bi-venue">${inp("venue", T("发表处", "Venue"), 'maxlength="160"')}${inp("year", T("年份", "Year"), 'inputmode="numeric" maxlength="4"')}</td>
    <td class="num">${r.meta && r.meta.source !== "DataCite" ? r.citations : "—"}</td>
    <td><button type="button" class="btn btn-xs btn-ghost" data-bi="remove" ${lock}>${T("移除", "Remove")}</button></td></tr>`;
}

// Typing keeps the focus: only the status cells and the counts are redrawn
function refresh() {
  markDuplicates(B.rows, ctx.existing());
  for (const r of B.rows) {
    const cell = host.querySelector(`tr[data-key="${r.key}"] .bi-status`);
    if (cell) cell.innerHTML = statusHTML(r);
  }
  host.querySelector("#bi-counts").textContent = countsText(k => B.rows.filter(r => rowStatus(r) === k).length);
  const btn = host.querySelector("#bi-submit");
  btn.textContent = submitText();
  btn.disabled = !importable().length;
}

function bind() {
  host.querySelector("#bi-text").addEventListener("input", e => { B.text = e.target.value; });
  host.querySelector("#bi-file").addEventListener("change", e => { const f = e.target.files[0]; if (f) readFile(f); });
  host.querySelectorAll("[data-bi]").forEach(b => b.addEventListener("click", () => {
    const a = b.dataset.bi;
    if (a === "template") return template();
    if (a === "submit") return submit();
    if (a === "lookup") {
      const ids = idsFromText(B.text);
      if (!ids.length) { B.note = T("请先粘贴 DOI 或 arXiv 编号。", "Paste at least one DOI or arXiv ID first."); return draw(); }
      B.text = "";
      return addRows(ids.map(doi_or_arxiv => ({ doi_or_arxiv })));
    }
    if (a === "remove") B.rows = B.rows.filter(r => r.key !== Number(b.closest("tr").dataset.key));
    if (a === "drop") B.rows = B.rows.filter(r => !r.dup);
    if (a === "clear") { B.rows = []; B.note = ""; }
    markDuplicates(B.rows, ctx.existing());
    draw();
  }));
  host.querySelector("#bi-all-cat")?.addEventListener("change", e => {
    if (e.target.value) B.rows.forEach(r => { if (r.selected) r.category = e.target.value; });
    draw();
  });
  host.querySelector("#bi-check-all")?.addEventListener("change", e => { B.rows.forEach(r => { r.selected = e.target.checked; }); draw(); });
  const onField = e => {
    const f = e.target.dataset.f;
    const r = f && B.rows.find(x => x.key === Number(e.target.closest("tr").dataset.key));
    if (!r) return;
    r[f] = f === "selected" ? e.target.checked : f === "year" ? Number(e.target.value) || "" : e.target.value;
    refresh();
  };
  host.querySelector(".bi-table")?.addEventListener("input", onField);
}
