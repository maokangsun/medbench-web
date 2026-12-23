// "My contributions": what the signed-in user has added and rated, with edit and delete.
// The rules shown here are enforced in the database (own_submission and update_submission in schema.sql).

import { ROLE_OPTIONS, RECOMMEND_OPTIONS, optionLabel } from "./rating-form.js";
import { deleteRating, deleteSubmissionById } from "./supabase-client.js";
import { esc, showToast } from "./util.js";

const M = { tab: "papers", search: "" };
const DRAFT = "medbench_rating_draft_v1:";   // written by rate.js

// ctx: { lang, uid, items: Map(bibkey -> item), papers, ratings, reviewRequired, onEdit(paper), onChange() }
let ctx = null;
let host = null;
const T = (zh, en) => (ctx.lang === "zh" ? zh : en);
const day = s => String(s || "").slice(0, 10);

// Forms started in this browser but not sent
function draftKeys() {
  const prefix = `${DRAFT}${ctx.uid}:`;
  try { return Object.keys(localStorage).filter(k => k.startsWith(prefix)).map(k => k.slice(prefix.length)); } catch { return []; }
}

export function renderMine(el, context) {
  host = el; ctx = context;
  draw();
}

function draw() {
  const drafts = new Set(draftKeys());
  const rated = new Map(ctx.ratings.map(r => [r.bibkey, r]));
  const rows = [
    ...[...drafts].filter(b => !rated.has(b) && ctx.items.has(b)).map(b => ({ bibkey: b, draftOnly: true })),
    ...[...ctx.ratings].sort((a, b) => b.updated_at.localeCompare(a.updated_at)),
  ];
  const tabs = [["papers", T("我添加的论文", "Papers I added"), ctx.papers.length], ["ratings", T("我的评分", "My ratings"), rows.length]];
  host.innerHTML = `
    <div class="admin-tabs" role="tablist">${tabs.map(([k, l, n]) =>
      `<button type="button" role="tab" class="admin-tab ${M.tab === k ? "active" : ""}" aria-selected="${M.tab === k}" data-mine-tab="${k}">${l} (${n})</button>`).join("")}</div>
    ${(M.tab === "papers" ? ctx.papers : rows).length > 8 || M.search ? `<div class="admin-toolbar"><input type="search" class="input-ctrl" id="mine-search" value="${esc(M.search)}" placeholder="${T("搜索名称或标题", "Search name or title")}" aria-label="${T("搜索", "Search")}" /></div>` : ""}
    <div id="mine-table"></div>`;
  const table = () => {
    const q = M.search.trim().toLowerCase();
    const hit = b => { const it = ctx.items.get(b); return !q || `${it?.name || ""} ${it?.title || ""} ${b}`.toLowerCase().includes(q); };
    host.querySelector("#mine-table").innerHTML = M.tab === "papers"
      ? papersHTML(ctx.papers.filter(p => hit(p.bibkey)), rated, drafts)
      : ratingsHTML(rows.filter(r => hit(r.bibkey)), drafts);
  };
  table();
  host.querySelectorAll("[data-mine-tab]").forEach(b => b.addEventListener("click", () => { M.tab = b.dataset.mineTab; M.search = ""; draw(); }));
  host.querySelector("#mine-search")?.addEventListener("input", e => { M.search = e.target.value; table(); });
  host.querySelector("#mine-table").addEventListener("click", onAction);
}

const nameCell = (bibkey, isPublic) => {
  const it = ctx.items.get(bibkey);
  const name = esc(it?.name || bibkey);
  return `${isPublic ? `<button type="button" class="bench-name-link" data-open-bib="${esc(bibkey)}">${name}</button>` : `<b>${name}</b>`}
    ${it?.title && it.title !== it.name ? `<div class="small-muted">${esc(it.title)}</div>` : ""}`;
};
const btn = (act, id, label, cls = "btn-ghost") => `<button type="button" class="btn btn-xs ${cls}" data-mine="${act}" data-id="${esc(id)}">${label}</button>`;
const rateBtn = (bibkey, label, cls) => `<button type="button" class="btn btn-xs ${cls}" data-rate-bib="${esc(bibkey)}">${label}</button>`;
const empty = text => `<div class="chart-card"><p class="small-muted">${text}</p></div>`;

function papersHTML(papers, rated, drafts) {
  if (!papers.length) {
    return empty(M.search ? T("没有符合条件的论文。", "No papers match.") : T("你还没有添加论文。发现名单里缺了某篇时，点右上角的“添加 Benchmark”。", "You have not added any papers. If one is missing from the list, use “Submit Benchmark” at the top right."));
  }
  const status = {
    approved: ["公开中", "Public", "pill-emerald"], pending: ["待审核", "Pending review", "pill-amber"], rejected: ["未通过", "Not accepted", "pill-rose"],
  };
  return `<div class="admin-table-wrap"><table class="admin-table mine-table">
    <thead><tr><th>${T("论文", "Paper")}</th><th>${T("状态", "Status")}</th><th>${T("我的评分", "My rating")}</th><th>${T("添加时间", "Added")}</th><th>${T("操作", "Actions")}</th></tr></thead>
    <tbody>${papers.map(p => {
      const [zh, en, cls] = status[p.status];
      const mine = rated.get(p.bibkey);
      const frozen = ctx.reviewRequired && p.status === "approved";
      const canEdit = p.status === "rejected" || !(p.others_rated || frozen);
      const why = p.others_rated && canEdit ? T("已有其他人评分，删除请联系管理员", "Rated by someone else: ask an admin to delete it")
        : p.others_rated ? T("已有其他人评分，修改或删除请联系管理员", "Rated by someone else: ask an admin to change or delete it")
        : frozen ? T("已通过审核，修改请联系管理员", "Approved: ask an admin to edit it") : "";
      return `<tr>
        <td>${nameCell(p.bibkey, p.status === "approved")}</td>
        <td><span class="pill ${cls}">${T(zh, en)}</span>${p.review_note ? `<div class="small-muted">${T("管理员备注：", "Admin’s note: ")}${esc(p.review_note)}</div>` : ""}</td>
        <td data-label="${T("我的评分", "My rating")}">${mine ? `<b>${mine.overall.toFixed(1)}</b>` : drafts.has(p.bibkey) ? T("草稿", "Draft") : `<span class="small-muted">${T("未打分", "Not rated")}</span>`}</td>
        <td data-label="${T("添加时间", "Added")}">${day(p.created_at)}</td>
        <td class="admin-actions">
          ${p.status === "rejected" ? "" : rateBtn(p.bibkey, mine ? T("修改评分", "Edit rating") : drafts.has(p.bibkey) ? T("继续打分", "Continue") : T("打分", "Rate"), mine ? "btn-secondary" : "btn-primary")}
          ${!canEdit ? "" : btn("edit", p.submission_id, p.status === "rejected" ? T("修改并重新送审", "Edit and resubmit") : T("编辑信息", "Edit details"), "btn-secondary")}
          ${p.others_rated ? "" : btn("delete-paper", p.submission_id, T("删除", "Delete"), "btn-ghost danger")}
          ${why ? `<div class="small-muted mine-why">${why}</div>` : ""}
        </td></tr>`;
    }).join("")}</tbody></table></div>`;
}

function ratingsHTML(rows, drafts) {
  if (!rows.length) {
    return empty(M.search ? T("没有符合条件的评分。", "No ratings match.") : T("你还没有打过分。在排行榜里找到一篇论文，点“打分”就可以开始。", "You have not rated anything yet. Find a paper on the leaderboard and choose “Rate”."));
  }
  return `<div class="admin-table-wrap"><table class="admin-table mine-table">
    <thead><tr><th>${T("论文", "Paper")}</th><th>${T("状态", "Status")}</th><th class="num">${T("总分", "Total")}</th><th>${T("推荐程度", "Recommendation")}</th><th>${T("更新时间", "Updated")}</th><th>${T("操作", "Actions")}</th></tr></thead>
    <tbody>${rows.map(r => {
      const it = ctx.items.get(r.bibkey);
      const isPublic = Boolean(it) && (!it.status || it.status === "approved");
      if (r.draftOnly) {
        return `<tr><td>${nameCell(r.bibkey, isPublic)}</td><td><span class="pill pill-amber">${T("草稿，未提交", "Draft, not submitted")}</span></td><td class="num mine-na">—</td><td class="mine-na">—</td><td class="mine-na">—</td>
          <td class="admin-actions">${it.status === "rejected" ? "" : rateBtn(r.bibkey, T("继续打分", "Continue"), "btn-primary")} ${btn("drop-draft", r.bibkey, T("丢弃草稿", "Discard"), "btn-ghost danger")}</td></tr>`;
      }
      const st = r.hidden ? [T("管理员已隐藏", "Hidden by an admin"), "pill-rose"]
        : isPublic ? [T("公开中", "Public"), "pill-emerald"]
        : it?.status === "rejected" ? [T("论文未通过", "Paper not accepted"), "pill-rose"]
        : it ? [T("论文待审核", "Paper pending"), "pill-amber"] : [T("论文已不在站上", "Paper no longer listed"), "pill-rose"];
      return `<tr><td>${nameCell(r.bibkey, isPublic)}</td>
        <td><span class="pill ${st[1]}">${st[0]}</span>${drafts.has(r.bibkey) ? `<div class="small-muted">${T("有未提交的修改", "Unsent changes")}</div>` : ""}</td>
        <td class="num" data-label="${T("总分", "Total")}"><b>${r.overall.toFixed(1)}</b></td><td data-label="${T("推荐程度", "Recommendation")}">${r.recommend} ${esc(optionLabel(RECOMMEND_OPTIONS, r.recommend, ctx.lang))}</td>
        <td data-label="${T("更新时间", "Updated")}">${day(r.updated_at)}<div class="small-muted">${esc(r.reviewer)} · ${esc(optionLabel(ROLE_OPTIONS, r.role, ctx.lang))}</div></td>
        <td class="admin-actions">${it && it.status !== "rejected" ? rateBtn(r.bibkey, T("修改", "Edit"), "btn-secondary") : ""} ${btn("delete-rating", r.id, T("删除", "Delete"), "btn-ghost danger")}</td></tr>`;
    }).join("")}</tbody></table></div>`;
}

async function onAction(e) {
  const b = e.target.closest("[data-mine]");
  if (!b) return;
  const { mine: act, id } = b.dataset;
  if (act === "edit") return ctx.onEdit(ctx.papers.find(p => p.submission_id === id));
  if (act === "drop-draft") {
    if (!confirm(T("丢弃这份草稿？已填的内容会丢失。", "Discard this draft? What you have filled in will be lost."))) return;
    localStorage.removeItem(`${DRAFT}${ctx.uid}:${id}`);
    return draw();
  }
  const paper = act === "delete-paper" && ctx.papers.find(p => p.submission_id === id);
  const rating = act === "delete-rating" && ctx.ratings.find(r => r.id === id);
  const bibkey = (paper || rating).bibkey;
  const name = ctx.items.get(bibkey)?.name || bibkey;
  const hasRating = ctx.ratings.some(r => r.bibkey === bibkey);
  if (!confirm(paper
    ? T(`永久删除你添加的“${name}”？${hasRating ? "你给它打的分也会一起删除。" : ""}删除后无法恢复。`, `Permanently delete “${name}”, which you added?${hasRating ? " Your rating of it is deleted too." : ""} This cannot be undone.`)
    : T(`永久删除你对“${name}”的评分？删除后无法恢复。`, `Permanently delete your rating of “${name}”? This cannot be undone.`))) return;
  b.disabled = true;
  try {
    await (paper ? deleteSubmissionById(id) : deleteRating(id));
    localStorage.removeItem(`${DRAFT}${ctx.uid}:${bibkey}`);
    showToast(T("已删除", "Deleted"));
  } catch (err) {
    showToast(err.message || String(err));
  }
  await ctx.onChange();   // also after a failure: somebody may have rated the paper meanwhile
}
