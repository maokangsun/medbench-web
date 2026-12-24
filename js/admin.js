// Admin console, "Ratings" and "Raters" tabs. The only place where GitHub usernames of raters appear;
// the database returns them to admins only.

import { RUBRIC_GROUPS, RUBRIC_CRITERIA } from "./rubric.js";
import {
  RUBRIC_IDS, RECORDS, RECOMMEND_OPTIONS, ROLE_OPTIONS, SCOPE_QUESTIONS, SCOPE_OPTIONS, optionLabel, evidenceStatus, describeRecords, mismatchFor, mismatches, exportColumns,
} from "./rating-form.js";
import { adminListRatings, adminSetRatingHidden, deleteRating } from "./supabase-client.js";
import { esc, showToast, toCsv, downloadText, paperUrl } from "./util.js";

const A = { rows: null, error: "", loading: null, search: "", role: "all", status: "all", open: new Set(), sort: "updated" };

const STATUS_TEXT = {
  fully_reported: ["明确报告", "Fully reported"],
  reported: ["写了", "Reported"],
  not_reported: ["没写", "Not reported"],
};

// ctx: { lang, items: Map(bibkey -> item), onChange(): refresh the public data }
let ctx = null;
let host = null;
const T = (zh, en) => ctx.lang === "zh" ? zh : en;
const day = s => String(s || "").slice(0, 10);
const paperName = r => ctx.items.get(r.bibkey)?.name || r.bibkey;

// The database checks the scores but stores the other answers as sent. Drop anything of the wrong type,
// so one malformed rating cannot stop the console from opening.
function wellTyped(answers) {
  const str = v => typeof v === "string";
  const out = {};
  for (const id of RUBRIC_IDS) {
    const a = answers?.[id] || {};
    const c = { score: Number(a.score) };
    if (str(a.status)) c.status = a.status;
    for (const f of RECORDS[id] || []) {
      const v = a[f.key];
      if (f.type === "many" ? Array.isArray(v) && v.every(str) : f.type === "int" ? Number.isInteger(v) : str(v)) c[f.key] = v;
    }
    out[id] = c;
  }
  const scope = Object.entries(answers?.scope || {}).filter(([, v]) => str(v));
  if (scope.length) out.scope = Object.fromEntries(scope);
  return out;
}

export async function loadAdminRatings(force = false) {
  if (A.rows && !force) return;
  A.loading ||= adminListRatings()
    .then(rows => { A.rows = rows.map(r => ({ ...r, answers: wellTyped(r.answers) })); A.error = ""; }, err => { A.error = err.message || String(err); })
    .finally(() => { A.loading = null; });
  await A.loading;
}

export function searchRatings(text) { A.search = text; A.role = "all"; A.status = "all"; }

// Answers to the scope check of a paper added by its rater, e.g. "Test items ...? No"
function scopeHTML(scope, lang, all = false) {
  const zh = lang === "zh";
  const rows = SCOPE_QUESTIONS.filter(q => scope?.[q.key] && (all || scope[q.key] !== "yes"));
  return rows.map(q => `<div class="admin-rec${scope[q.key] === "yes" ? "" : " warn"}"><span>${esc(zh ? q.zh : q.en)}</span> <b>${esc(optionLabel(SCOPE_OPTIONS, scope[q.key], lang))}</b></div>`).join("");
}

// "Submissions" tab: under each paper, the scores it already has, so they can inform the decision
export async function fillSubmissionRatings(root, lang, onView) {
  const zh = lang === "zh";
  await loadAdminRatings();
  if (!A.rows) return;
  root.querySelectorAll("[data-sub-rating]").forEach(el => {
    const rows = A.rows.filter(r => r.bibkey === el.dataset.subRating);
    el.innerHTML = rows.length ? rows.map(r => {
      const scope = r.answers?.scope;
      const open = scopeHTML(scope, lang);
      return `<div class="mod-rating-row"><b>${esc(r.reviewer)}</b> ${zh ? "评分" : "rated"} <b>${r.overall.toFixed(1)}</b> / 100 · ${zh ? "推荐" : "recommendation"} ${r.recommend} / 5
        <button type="button" class="btn-link" data-view-rating="${esc(r.bibkey)}">${zh ? "查看评分" : "View rating"}</button>
        ${scope ? open || `<div class="admin-rec">${zh ? "收录确认：4 项都是“是”" : "Scope check: all four “Yes”"}</div>` : ""}</div>`;
    }).join("") : `<span class="small-muted">${zh ? "还没有人打分" : "Not scored yet"}</span>`;
  });
  root.querySelectorAll("[data-view-rating]").forEach(b => b.addEventListener("click", () => onView(b.dataset.viewRating)));
}

export function resetAdmin() { A.rows = null; A.open.clear(); }

function filtered() {
  const q = A.search.trim().toLowerCase();
  return (A.rows || []).filter(r =>
    (A.role === "all" || r.role === A.role)
    && (A.status === "all" || (A.status === "hidden") === r.hidden)
    && (!q || [r.github_username, r.reviewer, r.bibkey, paperName(r), ctx.items.get(r.bibkey)?.title].some(v => String(v || "").toLowerCase().includes(q))));
}

function ghLink(name) {
  return name ? `<a href="https://github.com/${encodeURIComponent(name)}" target="_blank" rel="noopener">@${esc(name)}</a>` : "—";
}

function frame(inner) {
  host.innerHTML = inner;
}

function waiting() {
  if (A.error) {
    frame(`<div class="verify-banner err">${T("评分读取失败：", "Ratings could not be loaded: ")}${esc(A.error)}<br>${T("如果刚部署新版本，请确认已在 Supabase 里运行 supabase/ratings.sql。", "If you have just deployed this version, check that supabase/ratings.sql has been run in Supabase.")}</div>`);
    return true;
  }
  if (!A.rows) {
    frame(`<p class="small-muted">${T("加载中…", "Loading…")}</p>`);
    return true;
  }
  return false;
}

export async function renderRatingsTab(el, context) {
  host = el; ctx = context;
  if (!A.rows) { waiting(); await loadAdminRatings(); }
  if (host !== el || waiting()) return;
  drawRatings();
}

function drawRatings() {
  const rows = A.rows;
  const kpi = (label, v, color = "") => `<div class="kpi-box"><div class="kpi-label">${label}</div><div class="kpi-value"${color ? ` style="color:${color}"` : ""}>${v}</div></div>`;
  frame(`
    <div class="mod-summary-grid">
      ${kpi(T("评分总数", "Ratings"), rows.length)}
      ${kpi(T("打分人数", "Raters"), new Set(rows.map(r => r.github_username)).size)}
      ${kpi(T("已评论文", "Papers rated"), new Set(rows.map(r => r.bibkey)).size)}
      ${kpi(T("已隐藏", "Hidden"), rows.filter(r => r.hidden).length)}
    </div>
    <div class="admin-toolbar">
      <input type="search" class="input-ctrl" id="adm-search" value="${esc(A.search)}" placeholder="${T("搜索论文、姓名或 GitHub 用户名", "Search paper, name or GitHub username")}" aria-label="${T("搜索", "Search")}" />
      <select class="filter-select" id="adm-role" aria-label="${T("身份", "Role")}"><option value="all">${T("全部身份", "All roles")}</option>
        ${ROLE_OPTIONS.map(o => `<option value="${esc(o.value)}" ${A.role === o.value ? "selected" : ""}>${esc(T(o.zh, o.en))}</option>`).join("")}</select>
      <select class="filter-select" id="adm-status" aria-label="${T("状态", "Status")}">
        ${[["all", T("全部状态", "All statuses")], ["visible", T("公开中", "Public")], ["hidden", T("已隐藏", "Hidden")]].map(([k, l]) => `<option value="${k}" ${A.status === k ? "selected" : ""}>${l}</option>`).join("")}</select>
      <button type="button" class="btn btn-xs btn-ghost" data-adm="refresh">${T("刷新", "Refresh")}</button>
      <button type="button" class="btn btn-xs btn-secondary" data-adm="export">${T("导出 CSV", "Export CSV")}</button>
    </div>
    <div id="adm-table"></div>`);
  drawTable();

  host.querySelector("#adm-search").addEventListener("input", e => { A.search = e.target.value; drawTable(); });
  host.querySelector("#adm-role").addEventListener("change", e => { A.role = e.target.value; drawTable(); });
  host.querySelector("#adm-status").addEventListener("change", e => { A.status = e.target.value; drawTable(); });
  host.querySelector('[data-adm="refresh"]').addEventListener("click", reload);
  host.querySelector('[data-adm="export"]').addEventListener("click", exportCsv);
  host.querySelector("#adm-table").addEventListener("click", onRowAction);
}

function drawTable() {
  const rows = filtered();
  const el = host.querySelector("#adm-table");
  if (!rows.length) {
    el.innerHTML = `<div class="chart-card"><p class="small-muted">${A.rows.length ? T("没有符合条件的评分。", "No ratings match.") : T("还没有人提交评分。", "No ratings yet.")}</p></div>`;
    return;
  }
  el.innerHTML = `<div class="admin-table-wrap"><table class="admin-table">
    <thead><tr><th>${T("论文", "Paper")}</th><th>${T("姓名", "Name")}</th><th>GitHub</th><th>${T("身份", "Role")}</th>
      <th class="num">${T("总分", "Total")}</th><th class="num">${T("推荐", "Rec.")}</th><th>${T("更新时间", "Updated")}</th><th>${T("操作", "Actions")}</th></tr></thead>
    <tbody>${rows.map(r => {
      const mis = mismatches(r.answers || {});
      const open = A.open.has(r.id);
      return `<tr class="${r.hidden ? "is-hidden" : ""}">
        <td>${["pending", "rejected"].includes(ctx.items.get(r.bibkey)?.status)
          ? `${esc(paperName(r))} <span class="pill pill-amber">${ctx.items.get(r.bibkey).status === "pending" ? T("论文待审核", "Paper pending") : T("论文未通过", "Paper rejected")}</span>`
          : `<button type="button" class="bench-name-link" data-open-bib="${esc(r.bibkey)}">${esc(paperName(r))}</button>`}
          ${r.hidden ? `<span class="pill pill-rose">${T("已隐藏", "Hidden")}</span>` : ""}
          ${mis.length ? `<span class="pill pill-amber" title="${T("分数与记录不一致", "Score and records disagree")}">${T("待核对", "Check")} ${mis.join(" ")}</span>` : ""}</td>
        <td>${esc(r.reviewer)}</td><td>${ghLink(r.github_username)}</td><td>${esc(optionLabel(ROLE_OPTIONS, r.role, ctx.lang))}</td>
        <td class="num"><b>${r.overall.toFixed(1)}</b></td><td class="num">${r.recommend} / 5</td><td>${day(r.updated_at)}</td>
        <td class="admin-actions">
          <button type="button" class="btn btn-xs btn-secondary" data-row="view" data-id="${esc(r.id)}" aria-expanded="${open}">${open ? T("收起", "Close") : T("查看", "View")}</button>
          <button type="button" class="btn btn-xs btn-ghost" data-row="hide" data-id="${esc(r.id)}">${r.hidden ? T("恢复", "Restore") : T("隐藏", "Hide")}</button>
          <button type="button" class="btn btn-xs btn-ghost danger" data-row="delete" data-id="${esc(r.id)}">${T("删除", "Delete")}</button>
        </td></tr>${open ? `<tr class="admin-detail"><td colspan="8">${detailHTML(r)}</td></tr>` : ""}`;
    }).join("")}</tbody></table></div>`;
}

function detailHTML(r) {
  return `
    <div class="admin-detail-head">
      <p><b>${T("推荐程度", "Recommendation")}</b> ${r.recommend} ${esc(optionLabel(RECOMMEND_OPTIONS, r.recommend, ctx.lang))}</p>
      ${r.concern ? `<p><b>${T("最大的顾虑", "Main concern")}</b> ${esc(r.concern)}</p>` : ""}
      ${r.track ? `<p><b>${T("所评测试集", "Test set assessed")}</b> ${esc(r.track)}</p>` : ""}
      ${r.note ? `<p><b>${T("备注", "Notes")}</b> ${esc(r.note)}</p>` : ""}
      ${r.answers?.scope ? `<div><b>${T("收录确认", "Scope check")}</b>${scopeHTML(r.answers.scope, ctx.lang, true)}</div>` : ""}
      <p class="small-muted">${T("首次提交", "First submitted")} ${day(r.created_at)} · ${T("规则版本", "Form")} ${esc(r.form_version)}</p>
    </div>
    ${RUBRIC_GROUPS.map(g => `<h4 class="admin-detail-group">${T(g.zh, g.en)} ${r.group_scores[g.code].toFixed(0)}%</h4>
      ${g.ids.map(id => {
        const c = RUBRIC_CRITERIA.find(x => x.id === id);
        const a = r.answers?.[id] || {};
        const st = STATUS_TEXT[evidenceStatus(id, a)];
        const mis = mismatchFor(id, r.answers || {});
        return `<div class="admin-detail-row"><span class="score-pill sp-${[0, 1, 2].includes(a.score) ? a.score : "na"}">${[0, 1, 2].includes(a.score) ? a.score : "—"}</span>
          <div><b>${id}</b> ${esc(T(c.zh, c.en))}${st ? ` <span class="small-muted">${T(...st)}</span>` : ""}
            ${describeRecords(id, a, ctx.lang).map(d => `<div class="admin-rec"><span>${esc(d.label)}</span> ${esc(d.value)}</div>`).join("")}
            ${mis ? `<div class="admin-rec warn">${esc(T(mis.zh, mis.en))}</div>` : ""}</div></div>`;
      }).join("")}`).join("")}`;
}

async function reload() {
  await loadAdminRatings(true);
  if (!waiting()) drawRatings();
}

async function onRowAction(e) {
  const b = e.target.closest("[data-row]");
  if (!b) return;
  const r = A.rows.find(x => x.id === b.dataset.id);
  if (!r) return;
  if (b.dataset.row === "view") {
    A.open[A.open.has(r.id) ? "delete" : "add"](r.id);
    return drawTable();
  }
  if (b.dataset.row === "delete" && !confirm(T(
    `永久删除 ${r.reviewer}（@${r.github_username}）对“${paperName(r)}”的评分？删除后无法恢复；只想不公开的话，请用“隐藏”。`,
    `Permanently delete the rating of “${paperName(r)}” by ${r.reviewer} (@${r.github_username})? This cannot be undone. To only take it off the site, use Hide.`))) return;
  b.disabled = true;
  try {
    if (b.dataset.row === "delete") await deleteRating(r.id);
    else await adminSetRatingHidden(r.id, !r.hidden);
    showToast(b.dataset.row === "delete" ? T("已删除", "Deleted") : r.hidden ? T("已恢复公开", "Restored") : T("已隐藏，不再公开和计分", "Hidden: no longer shown or counted"));
    await loadAdminRatings(true);
    await ctx.onChange();
  } catch (err) {
    b.disabled = false;
    showToast(err.message || String(err));
  }
}

// One row per rating; the C1–C16 columns follow the fill-in workbook
export function ratingsToRows(rows, lang, itemsMap) {
  const zh = lang === "zh";
  const it = r => itemsMap.get(r.bibkey) || {};
  const cols = [
    [zh ? "标题" : "Title", r => it(r).title || it(r).name || r.bibkey],
    ["DOI", r => it(r).doi || (it(r).arxiv ? `arXiv:${it(r).arxiv}` : "") || paperUrl(it(r))],
    ["bibkey", r => r.bibkey],
    [zh ? "主方向" : "Main area", r => it(r).category || ""],
    [zh ? "所评测试集" : "Test set assessed", r => r.track],
    [zh ? "姓名" : "Name", r => r.reviewer],
    [zh ? "GitHub 用户名" : "GitHub username", r => r.github_username],
    [zh ? "身份" : "Role", r => optionLabel(ROLE_OPTIONS, r.role, lang)],
    [zh ? "推荐程度" : "Recommendation", r => `${r.recommend} ${optionLabel(RECOMMEND_OPTIONS, r.recommend, lang)}`],
    [zh ? "最大的顾虑" : "Main concern", r => r.concern],
    ...exportColumns(lang),
    [zh ? "备注" : "Notes", r => r.note],
    [zh ? "分数与记录不符" : "Score–record mismatch", r => mismatches(r.answers || {}).join(" ")],
    ...RUBRIC_GROUPS.map(g => [`${zh ? g.zh : g.en} (0–100)`, r => r.group_scores[g.code]]),
    [zh ? "总分 (0–100)" : "Total (0–100)", r => r.overall],
    [zh ? "已隐藏" : "Hidden", r => r.hidden ? (zh ? "是" : "Yes") : ""],
    [zh ? "首次提交" : "First submitted", r => r.created_at],
    [zh ? "最后修改" : "Last updated", r => r.updated_at],
    [zh ? "规则版本" : "Form version", r => r.form_version],
    ...SCOPE_QUESTIONS.map(q => [`${zh ? "收录确认" : "Scope check"} | ${zh ? q.zh : q.en}`, r => r.answers?.scope?.[q.key] ? optionLabel(SCOPE_OPTIONS, r.answers.scope[q.key], lang) : ""]),
  ];
  return [cols.map(c => c[0]), ...rows.map(r => cols.map(c => c[1](r)))];
}

function exportCsv() {
  const rows = filtered();
  if (!rows.length) return showToast(T("没有可导出的评分", "Nothing to export"));
  downloadText(`medbench_ratings_${rows.length}_${new Date().toISOString().slice(0, 10)}.csv`,
    toCsv(ratingsToRows(rows, ctx.lang, ctx.items)), "text/csv;charset=utf-8");
}

// ==================== Raters: one line per GitHub account ====================
export async function renderRatersTab(el, context, showRatingsOf) {
  host = el; ctx = context;
  if (!A.rows) { waiting(); await loadAdminRatings(); }
  if (host !== el || waiting()) return;
  const by = new Map();
  for (const r of A.rows) {
    const g = by.get(r.github_username) || { names: new Set(), roles: new Set(), n: 0, sum: 0, last: "", hidden: 0 };
    g.names.add(r.reviewer); g.roles.add(optionLabel(ROLE_OPTIONS, r.role, ctx.lang));
    g.n += 1; g.sum += r.overall; g.hidden += r.hidden ? 1 : 0;
    if (r.updated_at > g.last) g.last = r.updated_at;
    by.set(r.github_username, g);
  }
  const list = [...by].sort((a, b) => b[1].n - a[1].n);
  frame(list.length ? `<div class="admin-table-wrap"><table class="admin-table">
    <thead><tr><th>GitHub</th><th>${T("填写的姓名", "Names used")}</th><th>${T("身份", "Role")}</th><th class="num">${T("评分数", "Ratings")}</th>
      <th class="num">${T("平均总分", "Mean total")}</th><th class="num">${T("已隐藏", "Hidden")}</th><th>${T("最近一次", "Last active")}</th><th></th></tr></thead>
    <tbody>${list.map(([gh, g]) => `<tr><td>${ghLink(gh)}</td><td>${esc([...g.names].join(T("、", ", ")))}</td><td>${esc([...g.roles].join(T("、", ", ")))}</td>
      <td class="num">${g.n}</td><td class="num">${(g.sum / g.n).toFixed(1)}</td><td class="num">${g.hidden || "—"}</td><td>${day(g.last)}</td>
      <td class="admin-actions"><button type="button" class="btn btn-xs btn-secondary" data-gh="${esc(gh)}">${T("查看评分", "View ratings")}</button></td></tr>`).join("")}</tbody></table></div>`
    : `<div class="chart-card"><p class="small-muted">${T("还没有人提交评分。", "No ratings yet.")}</p></div>`);
  host.querySelectorAll("[data-gh]").forEach(b => b.addEventListener("click", () => {
    searchRatings(b.dataset.gh);
    showRatingsOf();
  }));
}
