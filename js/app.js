import { DIRECTIONS, IMAGING_DOMAINS, MODALITIES, modalityLabel, UI_TEXT } from "./i18n.js";
import { computeHumanStats, normalizeWeights, computeTotalScore, buildRecommendationReasons, pickTopRecommendations } from "./scoring.js";
import { renderYearlyTrendSVG, renderCategoryBarsHTML, renderQuadrantScatterSVG, renderDimensionHealthHTML } from "./charts.js";
import {
  isSupabaseConfigured,
  getSupabase,
  signInWithGitHub,
  signOut,
  loadAuthProfile,
  fetchRatings,
  deleteRating,
  fetchSubmissions,
  createPendingSubmission,
  moderateSubmission,
  moderateSubmissions,
  deleteSubmissionById,
} from "./supabase-client.js";
import { RUBRIC_GROUPS, RUBRIC_CRITERIA, RUBRIC_SCHEMA, RUBRIC_DATE, AUDIT_FLAGS, EVIDENCE_STATUS, EVIDENCE_STATUS_FULL, SHORTLIST_BLOCKING_FLAGS } from "./rubric.js";
import { ROLE_OPTIONS, optionLabel } from "./rating-form.js";
import { renderRatingsTab, renderRatersTab, fillSubmissionRatings, searchRatings, resetAdmin } from "./admin.js";
import { renderBatchTab } from "./batch-import.js";
import { fetchReviewRequired, setReviewRequired, updateSubmission } from "./contrib-api.js";
import { renderMine } from "./mine.js";
import { loadCatalog, applyLive, citationCreditHTML, drawerCitationHTML, renderCitationsTab } from "./citations.js";
import { esc, safeHttpUrl, doiToUrl, paperUrl, showToast, csvCell, downloadText } from "./util.js";
import { verifyPaperIdentifier, beforeWindow, buildDuplicateIndex, findDuplicateInCatalog, parsePaperIdentifier } from "./verifier.js";

const LOCAL_STORAGE_KEY = "medbench_atlas_community_v1";
const UI_KEY = "medbench_ui";              // language and theme carried to rate.html and back, this tab only
const RETURN_KEY = "medbench_rate_return"; // set by rate.html before sign-in
const NAME_KEY = "medbench_rater";         // name and role typed last time, shared with rate.html

const WEIGHT_PRESETS = {
  balanced:  { llm: 45, human: 35, cit: 20 },
  rigor:     { llm: 65, human: 25, cit: 10 },
  community: { llm: 25, human: 60, cit: 15 },
  impact:    { llm: 25, human: 20, cit: 55 },
};

const state = {
  lang: "en",
  theme: "light",
  view: "leaderboard",
  backendMode: "static", // "supabase" | "api" | "static"
  meta: null,
  baseItems: [],
  audits: {},
  ratingsByBib: {},      // { bibkey: Rating[] }
  submittedItems: [],    // Publicly visible approved / local benchmarks
  allSubmissions: [],    // All submissions visible to current user/admin in Supabase mode
  reviewRequired: true,  // site setting: new papers wait for an admin before they are public
  editing: null,         // the submission open in the submit window for editing
  adminTab: "ratings",   // "ratings" | "raters" | "submissions" | "batch" | "citations"
  modFilter: "",         // "pending" | "approved" | "rejected" | "all"; empty until the tab is first opened
  modSelected: new Set(), // submission ids ticked for a bulk decision
  auth: {
    user: null,
    profile: null,
    isAdmin: false,
  },
  submitVerifyState: {
    doiVerified: false,
    doiMeta: {},
    duplicate: null,
  },
  cloudReadError: "",    // set when Supabase reads fail, so the page never shows missing data as "0"
  recAuditedOnly: true,
  weights: { llm: 45, human: 35, cit: 20 },
  activePreset: "balanced",
  filters: {
    category: "ALL",
    search: "",
    audit: "all",
    tier: "all",
    imaging: "all",
    year: "all",
  },
  sortBy: "total",
  sortDir: "desc",
  page: 1,
  pageSize: 25,
  compareSet: [],        // up to 3 bibkeys
  activeDrawerBib: null,
};

// ==================== Helpers ====================
function t(key) {
  return (UI_TEXT[state.lang] && UI_TEXT[state.lang][key]) || UI_TEXT.zh[key] || key;
}

function catLabel(catKey) {
  const d = DIRECTIONS.find(x => x.key === catKey);
  if (!d) return catKey;
  return state.lang === "zh" ? d.zh : d.en;
}

function imagingLabel(key) {
  const d = IMAGING_DOMAINS.find(x => x.key === key);
  if (!d) return "";
  return state.lang === "zh" ? d.zh : d.en;
}

// Direction label, with the imaging domain when there is one ("Medical Imaging · Radiology").
function directionLabel(item) {
  const dom = imagingLabel(item.imaging_domain);
  return dom ? `${catLabel(item.category)} · ${dom}` : catLabel(item.category);
}

function shortAuthors(authors, max = 6) {
  const list = authors.split(/,\s*|\s+and\s+/).filter(Boolean);
  return list.length > max ? `${list.slice(0, max).join(", ")}, et al.` : list.join(", ");
}

function formatInt(n) {
  return Number(n || 0).toLocaleString("en-US");
}

function tierBadgeHTML(tier) {
  return `<span class="pill">${esc(tierLabel(tier))}</span>`;
}

function tierLabel(tier) {
  const labels = {
    in_frame: ["顶会/期刊", "Top venue / journal"],
    preprint_only: ["高引预印本", "High-cited preprint"],
    out_of_frame_published: ["其他场所（高引）", "Other venue (high-cited)"],
    community_submitted: ["社区投稿", "Community submission"],
  }[tier];
  return labels ? labels[state.lang === "zh" ? 0 : 1] : tier;
}

// Many venue names already end with the year ("ICML 2025"), so do not print it twice.
function venueYear(item, maxLen = 200) {
  const v = item.venue || "";
  const short = v.length > maxLen ? v.slice(0, maxLen) + "…" : v;
  if (!short) return String(item.year || "—");
  return item.year && !v.includes(String(item.year)) ? `${short} ${item.year}` : short;
}

function auditBadgeHTML(status) {
  const isZh = state.lang === "zh";
  if (status === "audited") return `<span class="pill pill-teal">${isZh ? "已审计" : "Audited"}</span>`;
  if (status === "community_pending") return `<span class="pill">${isZh ? "未审计" : "Not audited"}</span>`;
  return "";   // listed, not audited yet: the score columns already say so
}

function domainClass(val) {
  if (typeof val !== "number") return "dd-na";
  if (val >= 70) return "dd-high";
  if (val >= 40) return "dd-mid";
  return "dd-low";
}

function scorePillClass(val) {
  if (val === 2) return "sp-2";
  if (val === 1) return "sp-1";
  if (val === 0) return "sp-0";
  return "sp-na";
}

function groupLabel(code) {
  const g = RUBRIC_GROUPS.find(x => x.code === code);
  return g ? (state.lang === "zh" ? g.zh : g.en) : code;
}

function criterionLabel(id) {
  const c = RUBRIC_CRITERIA.find(x => x.id === id);
  return c ? (state.lang === "zh" ? c.zh : c.en) : id;
}

function flagTagsHTML(item) {
  const isZh = state.lang === "zh";
  return (item.flags || []).filter(f => AUDIT_FLAGS[f])
    .map(f => `<span class="pill ${SHORTLIST_BLOCKING_FLAGS.includes(f) ? "pill-rose" : "pill-amber"} flag-pill" title="${esc(SHORTLIST_BLOCKING_FLAGS.includes(f) ? (isZh ? "不进入推荐" : "Excluded from recommendations") : (isZh ? "仅作提示，不影响推荐" : "Notice only; does not affect recommendations"))}">${esc(isZh ? AUDIT_FLAGS[f][0] : AUDIT_FLAGS[f][1])}</span>`).join("");
}

// The three group scores as small labelled chips, e.g. "Usable 70"
function groupChipsHTML(groupScores) {
  return `<div class="domain-dots">${RUBRIC_GROUPS.map(g => {
    const v = groupScores[g.code];
    return `<span class="domain-dot ${domainClass(v)}" title="${esc(groupLabel(g.code))}: ${typeof v === "number" ? v.toFixed(0) + "%" : "—"}">${esc(groupLabel(g.code))} ${typeof v === "number" ? v.toFixed(0) : "—"}</span>`;
  }).join("")}</div>`;
}

// ==================== Data Loading & Persistence ====================
async function refreshSupabaseData() {
  const [authRes, reviewsRes, subsRes, reviewOnRes] = await Promise.allSettled([
    loadAuthProfile(),
    fetchRatings(),
    fetchSubmissions(state.meta?.max_citations || 7472, state.meta?.max_cpm || 50),
    fetchReviewRequired(),
  ]);
  const errors = [];
  if (authRes.status === "fulfilled") state.auth = authRes.value;
  else errors.push(authRes.reason);
  // On failure keep whatever was loaded before instead of blanking it.
  if (reviewsRes.status === "fulfilled") state.ratingsByBib = reviewsRes.value;
  else errors.push(reviewsRes.reason);
  if (subsRes.status === "fulfilled") {
    state.allSubmissions = subsRes.value.map(applyLive);
    state.submittedItems = state.allSubmissions.filter(s => s.status === "approved");
  } else {
    errors.push(subsRes.reason);
  }
  if (reviewOnRes.status === "fulfilled") state.reviewRequired = reviewOnRes.value;
  else errors.push(reviewOnRes.reason);
  for (const err of errors) console.error("Supabase read failed:", err);
  state.cloudReadError = errors.map(e => e?.message || String(e)).join(" | ");
}

async function initData() {
  const [catData, audRes] = await Promise.all([
    loadCatalog(),
    fetch("./data/audits.json"),
  ]);
  state.meta = catData.meta;
  state.baseItems = catData.items;
  state.audits = await audRes.json();

  if (isSupabaseConfigured()) {
    state.backendMode = "supabase";
    const sb = await getSupabase();
    await refreshSupabaseData();

    // Surface OAuth callback errors cleanly (e.g. bad_oauth_state) instead of failing silently
    const urlParams = new URLSearchParams(window.location.search);
    const oauthErr = urlParams.get("error_description") || urlParams.get("error");
    if (oauthErr) {
      setTimeout(() => showToast(state.lang === "zh"
        ? `GitHub 登录未完成：${oauthErr}（请重新点右上角 GitHub 登录）`
        : `GitHub sign-in did not complete: ${oauthErr} (please click Sign in with GitHub again)`), 300);
      window.history.replaceState({}, "", window.location.pathname);
    }

    sb?.auth.onAuthStateChange(async (event) => {
      await refreshSupabaseData();
      if (event === "SIGNED_IN" && (window.location.search.includes("code=") || window.location.hash.includes("access_token="))) {
        window.history.replaceState({}, "", window.location.pathname);
      }
      renderAll();
    });
  } else {
    // Only probe local server.py when running on localhost / 127.0.0.1
    const isLocalHost = ["localhost", "127.0.0.1"].includes(window.location.hostname);
    if (isLocalHost) {
      try {
        const apiRes = await fetch("/api/state", { cache: "no-store" });
        if (apiRes.ok) {
          const apiData = await apiRes.json();
          if (apiData && apiData.ok) {
            state.backendMode = "api";
            state.submittedItems = (apiData.submitted || []).map(withoutSelfReportedScores);
          }
        }
      } catch {
        state.backendMode = "static";
      }
    }

    if (state.backendMode !== "api") {
      const savedRaw = localStorage.getItem(LOCAL_STORAGE_KEY);
      const saved = savedRaw ? JSON.parse(savedRaw) : { submitted: [] };
      state.submittedItems = (saved.submitted || []).map(withoutSelfReportedScores);
    }
  }
}

// Community items saved by older versions carried the submitter's self-score as llm_score.
function withoutSelfReportedScores(item) {
  return {
    ...item,
    audit_status: "community_pending",
    llm_score: null,
    group_scores: null,
    criteria_scores: null,
    flags: [],
  };
}

function renderStoragePill() {
  const pill = document.getElementById("storage-pill");
  if (!pill) return;
  const failed = state.backendMode === "supabase" && Boolean(state.cloudReadError);
  const isZh = state.lang === "zh";
  pill.classList.toggle("is-error", failed);
  pill.title = failed ? state.cloudReadError : "";
  pill.classList.toggle("hidden", state.backendMode === "supabase" && !failed);
  pill.textContent = failed
    ? (isZh ? "云端数据读取失败" : "Cloud data unavailable")
    : state.backendMode === "supabase"
    ? "Cloud Persistence (Supabase)"
    : state.backendMode === "api"
    ? "Live Persistence (server.py)"
    : "Static Mode (localStorage)";
}

function renderFooterStats() {
  const host = document.getElementById("footer-stats");
  if (!host || !state.meta) return;
  const isZh = state.lang === "zh";
  const m = state.meta;
  host.innerHTML = [
    [m.total_papers, isZh ? "论文" : "papers"],
    [m.audited_count || 0, isZh ? "已审计" : "audited"],
  ].map(([n, label]) => `<div><dt>${label}</dt><dd>${formatInt(n)}</dd></div>`).join("");
  document.getElementById("footer-citations").innerHTML = citationCreditHTML(m, isZh);
}

function saveLocalFallback(newSubmission) {
  const savedRaw = localStorage.getItem(LOCAL_STORAGE_KEY);
  const saved = savedRaw ? JSON.parse(savedRaw) : { submitted: [] };
  saved.submitted = [newSubmission, ...(saved.submitted || [])];
  localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(saved));
}

// ==================== Enriched Dataset ====================
function getAllItemsEnriched() {
  const normW = normalizeWeights(state.weights);
  const all = [...state.submittedItems, ...state.baseItems];
  return all.map(item => {
    const human = computeHumanStats(state.ratingsByBib[item.bibkey]);
    const { total, coverage } = computeTotalScore(item, human, normW);
    return {
      ...item,
      _human: human,
      _total: total,
      _coverage: coverage,
    };
  });
}

function filterItems(enriched) {
  const f = state.filters;
  const q = f.search.trim().toLowerCase();
  return enriched.filter(item => {
    if (f.category !== "ALL" && item.category !== f.category) return false;
    if (f.audit === "audited_any" && item.llm_score === null) return false;
    if (f.audit === "eligible" && (item.llm_score === null || (item.flags || []).some(x => SHORTLIST_BLOCKING_FLAGS.includes(x)))) return false;
    if (f.audit === "rated" && item._human.count === 0) return false;
    if (f.audit === "unrated" && item._human.count > 0) return false;
    if (f.tier !== "all" && item.tier !== f.tier) return false;
    if (f.imaging !== "all" && item.imaging_domain !== f.imaging) return false;
    if (f.year !== "all" && String(item.year) !== f.year) return false;
    if (q) {
      const hay = `${item.name} ${item.title} ${item.venue} ${item.venue_full || ""} ${item.authors || ""} ${item.bibkey} ${item.task} ${item.resource_desc || ""} ${directionLabel(item)} ${(item.modalities || []).map(k => `${modalityLabel(k, "en")} ${modalityLabel(k, "zh")}`).join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

// First public date as a number, 20260315; an interval counts by its start, a bare year by its first day
function firstPublic(x) {
  return Number(String(x.first_posted || x.year || "0").split("..")[0].replace(/-/g, "").padEnd(8, "0"));
}

function sortItems(items) {
  const dir = state.sortDir === "asc" ? 1 : -1;
  return [...items].sort((a, b) => {
    const val = (x) => {
      switch (state.sortBy) {
        case "llm":       return x.llm_score ?? -1;
        case "human":     return x._human.score ?? -1;
        case "citations": return x.citations ?? 0;
        case "cpm":       return x.cpm ?? 0;
        case "year":      return firstPublic(x);
        case "total":
        default:          return x._total ?? 0;
      }
    };
    const diff = val(a) - val(b);
    if (diff !== 0) return diff * dir;
    return (b.citations - a.citations);
  });
}

// ==================== Rendering ====================
function applyI18n() {
  document.documentElement.lang = state.lang === "zh" ? "zh-CN" : "en";
  document.title = state.lang === "zh"
    ? "MedBench Atlas · 医学 AI 基准全景审计与推荐平台 (Beta)"
    : "MedBench Atlas · Medical AI Benchmark Audit & Recommendation (Beta)";
  document.querySelectorAll("[data-i18n]").forEach(el => {
    const k = el.getAttribute("data-i18n");
    if (UI_TEXT[state.lang][k]) el.textContent = UI_TEXT[state.lang][k];
  });
  // Static markup is English; elements carrying data-zh* hold the Chinese text.
  const isZh = state.lang === "zh";
  const swap = (attr, apply) => document.querySelectorAll(`[${attr}]`).forEach(el => {
    const enKey = `${attr}-en-cache`;
    if (!el.hasAttribute(enKey)) el.setAttribute(enKey, apply(el));
    apply(el, isZh ? el.getAttribute(attr) : el.getAttribute(enKey));
  });
  swap("data-zh", (el, v) => v === undefined ? el.textContent : (el.textContent = v));
  swap("data-zh-placeholder", (el, v) => v === undefined ? el.placeholder : (el.placeholder = v));
  swap("data-zh-title", (el, v) => v === undefined ? el.title : (el.title = v));
  swap("data-zh-aria", (el, v) => v === undefined ? el.getAttribute("aria-label") : el.setAttribute("aria-label", v));
  const sInput = document.getElementById("search-input");
  if (sInput) {
    sInput.placeholder = state.lang === "zh"
      ? "搜索 Benchmark 名称、论文标题、期刊/顶会、任务或 bibkey..."
      : "Search benchmark name, paper title, venue, task, modality, or bibkey...";
  }
  const langBtn = document.getElementById("btn-lang");
  if (langBtn) langBtn.textContent = state.lang === "zh" ? "EN" : "中";
}

function renderKPIs(allEnriched) {
  const totalPapers = state.baseItems.length;   // the screened list; community papers are counted apart
  const communityCount = state.submittedItems.length;
  const auditedCount = allEnriched.filter(x => x.llm_score !== null).length;
  const flaggedCount = allEnriched.filter(x => (x.flags || []).length).length;
  const totalReviews = allEnriched.reduce((acc, x) => acc + x._human.count, 0);
  const ratedBenchmarks = allEnriched.filter(x => x._human.count > 0).length;
  const peerCount = allEnriched.filter(x => x.tier === "in_frame").length;
  const nDirections = DIRECTIONS.length - 1;

  // Papers first made public in the last 12 months of the list's window (an interval date counts by its start).
  const windowEnd = state.meta?.window_end || "2026-10-31";
  const [ey, em] = windowEnd.split("-").map(Number);
  const recentFrom = `${ey - 1}-${String(em + 1 > 12 ? 1 : em + 1).padStart(2, "0")}-01`;
  const recentLabel = `${em + 1 > 12 ? ey : ey - 1}.${String(em + 1 > 12 ? 1 : em + 1).padStart(2, "0")}–${ey}.${String(em).padStart(2, "0")}`;
  const recentCount = state.baseItems.filter(x => (x.first_posted || "").split("..")[0] >= recentFrom).length;
  const recentPct = state.baseItems.length ? Math.round((100 * recentCount) / state.baseItems.length) : 0;

  const isZh = state.lang === "zh";
  document.getElementById("kpi-grid").innerHTML = `
    <div class="kpi-box">
      <div class="kpi-label">${isZh ? "纳入医学基准论文" : "Cataloged Benchmarks"}</div>
      <div class="kpi-value">${formatInt(totalPapers)}</div>
      <div class="kpi-meta">${formatInt(peerCount)} ${isZh ? `篇顶会/期刊 · ${nDirections} 个主方向` : `top venue / journal · ${nDirections} directions`}${communityCount ? (isZh ? ` · 另有社区投稿 ${formatInt(communityCount)} 篇` : ` · plus ${formatInt(communityCount)} community`) : ""}</div>
    </div>
    <div class="kpi-box">
      <div class="kpi-label">${isZh ? "已完成审计" : "Audited Papers"}</div>
      <div class="kpi-value">${formatInt(auditedCount)}</div>
      <div class="kpi-meta">${auditedCount
        ? (isZh ? `16 条标准 · ${flaggedCount} 篇有提示标记` : `16 criteria · ${flaggedCount} flagged`)
        : (isZh ? "16 条标准 · 审计尚未进行" : "16 criteria · audit not started")}</div>
    </div>
    <div class="kpi-box">
      <div class="kpi-label">${isZh ? "近 12 个月新增" : "Added in the Last 12 Months"}</div>
      <div class="kpi-value">${formatInt(recentCount)}</div>
      <div class="kpi-meta">${isZh ? `${recentLabel} 首次公开 · 占 ${recentPct}%` : `First public ${recentLabel} · ${recentPct}% of all`}</div>
    </div>
    <div class="kpi-box">
      <div class="kpi-label">${isZh ? "人工评分" : "Community Ratings"}</div>
      <div class="kpi-value">${state.cloudReadError ? "—" : formatInt(totalReviews)}</div>
      <div class="kpi-meta">${state.cloudReadError ? (isZh ? "云端评分读取失败，请稍后刷新" : "Ratings could not be loaded") : isZh ? `覆盖 ${ratedBenchmarks} 个基准` : `Across ${ratedBenchmarks} benchmark${ratedBenchmarks === 1 ? "" : "s"}`}</div>
    </div>
  `;
}

function renderDirections(allEnriched) {
  const counts = { ALL: allEnriched.length };
  for (const x of allEnriched) {
    counts[x.category] = (counts[x.category] || 0) + 1;
  }
  const host = document.getElementById("direction-pills");
  host.innerHTML = DIRECTIONS.map(d => {
    const active = state.filters.category === d.key ? "active" : "";
    const label = state.lang === "zh" ? d.zh : d.en;
    return `
      <button class="dir-pill ${active}" data-cat="${esc(d.key)}" role="tab" aria-selected="${active ? "true" : "false"}">
        <span>${esc(label)}</span>
        <span class="dir-count">${formatInt(counts[d.key] || 0)}</span>
      </button>
    `;
  }).join("");
}

function renderRecommendations(filteredEnriched) {
  const dirObj = DIRECTIONS.find(d => d.key === state.filters.category) || DIRECTIONS[0];
  const isZh = state.lang === "zh";
  const dirName = isZh ? dirObj.zh : dirObj.en;
  document.getElementById("rec-heading").textContent = isZh
    ? `${dirName} · Top 3 精选推荐`
    : `${dirName} · Top 3 Recommended Benchmarks`;

  const w = normalizeWeights(state.weights).pct;
  const anyAudited = state.baseItems.some(x => typeof x.llm_score === "number");
  document.getElementById("rec-audited-wrap").classList.toggle("hidden", !anyAudited);   // nothing to put first yet
  document.getElementById("rec-subtitle").textContent = !anyAudited
    ? (isZh
      ? "LLM 审计尚未进行，目前只按引用影响和人工评分排序，审计完成后计入审计分。"
      : "The LLM audit has not been run yet; ranking currently uses citation impact and human ratings only.")
    : isZh
      ? `当前权重：${w.llm}% LLM 审计 + ${w.human}% 人工评分 + ${w.cit}% 引用影响，可在下方调整`
      : `Active weights: ${w.llm}% LLM Audit + ${w.human}% Human + ${w.cit}% Citation (adjust sliders below to re-rank)`;

  const top3 = pickTopRecommendations(filteredEnriched, state.recAuditedOnly);
  const grid = document.getElementById("rec-grid");
  if (!top3.length) {
    grid.innerHTML = `<div class="small-muted" style="padding:14px;">${isZh ? "当前筛选条件下暂无匹配基准，请放宽筛选条件。" : "No matching benchmarks under current filters."}</div>`;
    return;
  }

  grid.innerHTML = top3.map((item, idx) => {
    const reasons = buildRecommendationReasons(item, item._human, state.lang);
    const inCmp = state.compareSet.includes(item.bibkey);
    return `
      <article class="rec-card">
        <div class="rec-card-top">
          <span class="rec-rank">${idx + 1}</span>
          <div class="rec-ident">
            <button type="button" class="rec-name" data-open-bib="${esc(item.bibkey)}">${esc(item.name)}</button>
            ${item.unnamed ? `<div class="rec-paper-title" title="${esc(item.title)}">${esc(item.title)}</div>` : ""}
            <div class="rec-meta-line" title="${esc(item.venue)}">${esc(venueYear(item))}</div>
          </div>
          <span class="rec-total">${item._total.toFixed(1)}<small>${isZh ? "综合分" : "Total"}</small></span>
        </div>
        <div class="rec-metrics-strip">
          <div class="rec-metric">
            <div class="rec-metric-lbl">${isZh ? "LLM 审计" : "LLM audit"}</div>
            <div class="rec-metric-val" style="color:${item.llm_score !== null ? "var(--accent)" : "var(--ink-faint)"}">${item.llm_score !== null ? item.llm_score.toFixed(1) : "—"}</div>
          </div>
          <div class="rec-metric">
            <div class="rec-metric-lbl">${isZh ? "人工评分" : "Human"}</div>
            <div class="rec-metric-val" style="color:${item._human.score !== null ? "var(--second)" : "var(--ink-faint)"}">${item._human.score !== null ? item._human.score.toFixed(1) : "—"}</div>
          </div>
          <div class="rec-metric">
            <div class="rec-metric-lbl">${isZh ? "引用" : "Citations"}</div>
            <div class="rec-metric-val">${formatInt(item.citations)}</div>
          </div>
        </div>
        ${reasons.length ? `<div class="rec-reasons">
          ${reasons.map(r => `<span class="reason-tag ${r.positive ? "" : "neutral"}">${esc(r.text)}</span>`).join("")}
        </div>` : ""}
        <div class="rec-card-actions">
          <button class="btn btn-xs btn-secondary" data-open-bib="${esc(item.bibkey)}">${isZh ? "详情" : "Details"}</button>
          <button class="btn btn-xs btn-ghost" data-rate-bib="${esc(item.bibkey)}">${isZh ? "打分" : "Rate"}</button>
          <button class="btn btn-xs btn-ghost" data-toggle-cmp="${esc(item.bibkey)}">${inCmp ? (isZh ? "已对比" : "Added") : (isZh ? "+ 对比" : "+ Compare")}</button>
        </div>
      </article>
    `;
  }).join("");
}

function renderWeightFormula(allEnriched) {
  const norm = normalizeWeights(state.weights);
  document.getElementById("val-w-llm").textContent = `${norm.pct.llm}%`;
  document.getElementById("val-w-human").textContent = `${norm.pct.human}%`;
  document.getElementById("val-w-cit").textContent = `${norm.pct.cit}%`;
  document.getElementById("formula-preview").textContent =
    state.lang === "zh"
      ? `${norm.pct.llm}% LLM 审计 + ${norm.pct.human}% 人工评分 + ${norm.pct.cit}% 引用`
      : `${norm.pct.llm}% LLM audit + ${norm.pct.human}% human + ${norm.pct.cit}% citations`;
  // Same factors as computeTotalScore()
  const citOnly = allEnriched.every(x => x._coverage === "catalog_only");
  document.getElementById("weight-note").textContent = state.lang === "zh"
    ? `缺少某项分数时，其余各项按比例重新分配权重，再打折：没有人工评分 ×0.94，没有 LLM 审计 ×0.86，只有引用 ×0.62。${citOnly ? "目前所有论文都只有引用分，所以调整权重不会改变排名。" : ""}`
    : `When a score is missing, the others share its weight and the total is scaled down: ×0.94 without human ratings, ×0.86 without an LLM audit, ×0.62 with citations only.${citOnly ? " For now every paper has citations only, so changing the weights does not change the ranking." : ""}`;
}

// ==================== Export (.bib / .csv) ====================
function bibEscape(v) {
  return String(v ?? "").replace(/\s+/g, " ").trim().replace(/([&%$#_])/g, "\\$1");
}

function buildBibtex(item) {
  const fields = [
    ["title", `{${bibEscape(item.title || item.name).replace(/\.$/, "")}}`],
    ["author", bibEscape((item.authors || "").split(/,\s*/).filter(Boolean).join(" and "))],
    [item.venue_type === "conference" ? "booktitle" : "journal", item.venue_type === "preprint" ? "" : bibEscape(item.venue_full || item.venue)],
    ["year", item.year || ""],
    ["doi", item.doi],
    ["eprint", item.arxiv],
    ["archiveprefix", item.arxiv ? "arXiv" : ""],
    ["url", !item.doi && !item.arxiv ? item.url : ""],
  ].filter(([, v]) => v);
  const entryType = item.venue_type === "conference" ? "inproceedings" : (item.venue_type === "preprint" ? "misc" : "article");
  return `@${entryType}{${item.bibkey},\n${fields.map(([k, v]) => `  ${k} = {${v}}`).join(",\n")}\n}`;
}

function buildCsv(items) {
  const cols = [
    ["rank", (x, i) => i + 1],
    ["bibkey", x => x.bibkey],
    ["name", x => x.name],
    ["name_note", x => (x.unnamed ? "description by MedBench Atlas; the paper gives no name" : "")],
    ["title", x => x.title],
    ["authors", x => x.authors],
    ["venue", x => x.venue_full || x.venue],
    ["venue_type", x => x.venue_type],
    ["year", x => x.year],
    ["first_public", x => x.first_posted],
    ["tier", x => x.tier],
    ["main_direction", x => x.category],
    ["imaging_domain", x => x.imaging_domain],
    ["citations", x => x.citations],
    ["citations_per_month", x => Number(x.cpm || 0).toFixed(2)],
    ["llm_audit_score", x => x.llm_score === null || x.llm_score === undefined ? "" : x.llm_score.toFixed(1)],
    ["human_score", x => x._human?.score === null || x._human?.score === undefined ? "" : x._human.score.toFixed(1)],
    ["human_votes", x => x._human?.count || 0],
    ["total_score", x => x._total?.toFixed(1)],
    ["doi", x => x.doi],
    ["arxiv", x => x.arxiv],
    ["url", x => paperUrl(x)],
  ];
  const lines = [cols.map(c => c[0]).join(",")];
  items.forEach((x, i) => lines.push(cols.map(([, f]) => csvCell(f(x, i))).join(",")));
  return "﻿" + lines.join("\r\n") + "\r\n";
}

function exportFiltered(kind) {
  const isZh = state.lang === "zh";
  const items = state.lastSorted || [];
  if (!items.length) {
    showToast(isZh ? "当前筛选没有结果，无可导出内容" : "Nothing to export: the current filter is empty");
    return;
  }
  const now = new Date();
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const base = `medbench-atlas_${items.length}_${day}`;
  if (kind === "bib") {
    const head = `% MedBench Atlas export, ${day}\n% ${items.length} papers, in the order shown on the page\n\n`;
    downloadText(`${base}.bib`, head + items.map(buildBibtex).join("\n\n") + "\n", "application/x-bibtex;charset=utf-8");
  } else {
    downloadText(`${base}.csv`, buildCsv(items), "text/csv;charset=utf-8");
  }
  showToast(isZh ? `已导出 ${formatInt(items.length)} 篇` : `Exported ${formatInt(items.length)} papers`);
}

function siteBibtex() {
  const meta = state.meta || {};
  const version = (meta.generated_at || "").slice(0, 10);
  const total = formatInt(meta.total_papers || state.baseItems.length);
  return `@misc{medbenchatlas2026,
  title        = {{MedBench Atlas}: An Audited Catalogue of Medical {AI} Benchmarks},
  year         = {2026},
  howpublished = {\\url{${new URL("./", location.href).href}}},
  note         = {Version ${version || "beta"}, ${total} papers first public 2022.12--2026.10}
}`;
}

function renderCiteBlock() {
  const el = document.getElementById("cite-code");
  if (el) el.textContent = siteBibtex();
}

// Highest and second-highest distinct positive values of one column in the current filter
function topTwo(items, f) {
  const vals = [...new Set(items.map(f).filter(v => typeof v === "number" && v > 0))].sort((a, b) => b - a);
  return [vals[0], vals[1]];
}

function markClass(v, [best, second]) {
  if (v === null || v === undefined) return "";
  if (best !== undefined && v === best) return "is-best";
  if (second !== undefined && v === second) return "is-second";
  return "";
}

function renderTable(sortedItems) {
  const isZh = state.lang === "zh";
  const totalCount = sortedItems.length;
  const totalPages = Math.max(1, Math.ceil(totalCount / state.pageSize));
  if (state.page > totalPages) state.page = totalPages;
  const start = (state.page - 1) * state.pageSize;
  const slice = sortedItems.slice(start, start + state.pageSize);

  document.getElementById("result-counter").textContent = `${formatInt(totalCount)} / ${formatInt(state.baseItems.length + state.submittedItems.length)}`;

  // Sync sort header indicators
  document.querySelectorAll("#leaderboard-table th.sortable").forEach(th => {
    const key = th.getAttribute("data-sort");
    th.classList.toggle("sorted-active", key === state.sortBy);
    const arrow = th.querySelector(".sort-arrow");
    if (arrow) arrow.textContent = key === state.sortBy ? (state.sortDir === "desc" ? " ↓" : " ↑") : "";
  });
  document.querySelectorAll("#sort-pills .sort-pill").forEach(btn => {
    btn.classList.toggle("active", btn.getAttribute("data-sort") === state.sortBy);
  });

  const tbody = document.getElementById("leaderboard-tbody");
  if (!slice.length) {
    const emptyNote = document.getElementById("table-note");
    if (emptyNote) emptyNote.textContent = "";
    tbody.innerHTML = `<tr class="is-empty"><td colspan="8" style="text-align:center;padding:42px;color:var(--ink-muted);">${isZh ? "没有找到匹配的医学 Benchmark，请调整搜索关键词或筛选器。" : "No matching benchmarks found."}</td></tr>`;
    document.getElementById("pagination").innerHTML = "";
    return;
  }

  const marks = {
    cit: topTwo(sortedItems, x => x.citations),
    llm: topTwo(sortedItems, x => x.llm_score),
    human: topTwo(sortedItems, x => x._human.score),
    total: topTwo(sortedItems, x => x._total),
  };
  const note = document.getElementById("table-note");
  if (note) {
    note.textContent = isZh
      ? `排名按当前排序方式。加粗为当前筛选中的最高值，下划线为第二高值。降序排列时，前三名所在行以浅色底标出。导出按钮会导出当前筛选的全部 ${formatInt(totalCount)} 篇，而非仅本页。`
      : `Ranked by the current sort. Bold marks the highest value in the current filter and underline the second highest; in a descending sort the top three rows are shaded. Export covers all ${formatInt(totalCount)} papers in the filter, not only this page.`;
  }

  tbody.innerHTML = slice.map((item, idx) => {
    const rank = start + idx + 1;
    const checked = state.compareSet.includes(item.bibkey) ? "checked" : "";
    const domDots = item.group_scores
      ? groupChipsHTML(item.group_scores) + ((item.flags || []).length ? `<div class="flag-row">${flagTagsHTML(item)}</div>` : "")
      : item.tier === "community_submitted"
      ? `<div class="partial-tag">${isZh ? "社区投稿，尚未筛选" : "Community submission, not screened"}</div>`
      : "";

    const llmCell = item.llm_score !== null
      ? `
        <div class="score-stack">
          <div class="score-row-top">
            <span class="score-val teal ${markClass(item.llm_score, marks.llm)}">${item.llm_score.toFixed(1)}</span>
            <span class="partial-tag">/ 100</span>
          </div>
          <div class="micro-bar"><div class="micro-bar-fill fill-teal" style="width:${Math.min(100, item.llm_score)}%"></div></div>
          ${domDots}
        </div>
      `
      : `
        <div class="score-stack">
          <span class="score-val muted">${isZh ? "待审计" : "Pending"}</span>
          ${domDots}
        </div>
      `;

    const humanCell = item._human.score !== null
      ? `
        <div class="score-stack">
          <div class="score-row-top">
            <span class="score-val indigo ${markClass(item._human.score, marks.human)}">${item._human.score.toFixed(1)}</span>
            <span class="partial-tag">${item._human.count} ${isZh ? "人评" : item._human.count === 1 ? "rating" : "ratings"}</span>
          </div>
          <div class="micro-bar"><div class="micro-bar-fill fill-indigo" style="width:${Math.min(100, item._human.score)}%"></div></div>
        </div>
      `
      : `
        <div class="score-stack">
          <span class="score-val muted">${isZh ? "暂无" : "None"}</span>
        </div>
      `;

    const covLabel = item._coverage === "full" ? ""
      : item._coverage === "audited" ? (isZh ? "无人工分" : "no human")
      : item._coverage === "community_only" ? (isZh ? "待LLM审" : "pending audit")
      : (isZh ? "仅引用分" : "cit-only");

    const showSubTitle = item.resource_name && item.title && item.resource_name.toLowerCase() !== item.title.toLowerCase();

    return `
      <tr class="${rank <= 3 && state.sortDir === "desc" ? "is-top3" : ""}">
        <td class="col-cmp" data-label="${isZh ? "加入对比" : "Compare"}">
          <input type="checkbox" data-toggle-cmp="${esc(item.bibkey)}" ${checked} aria-label="${isZh ? "加入对比：" : "Compare "}${esc(item.name)}" />
        </td>
        <td class="col-rank"><span class="rank-num ${rank <= 3 ? "top-3" : ""}">${rank}</span></td>
        <td class="col-name">
          <div class="bench-cell-title">
            <button type="button" class="bench-name-link" data-open-bib="${esc(item.bibkey)}">${esc(item.name)}</button>
            ${auditBadgeHTML(item.audit_status)}
          </div>
          ${showSubTitle ? `<div class="bench-paper-title" title="${esc(item.title)}">${esc(item.title)}</div>` : ""}
          <div class="bench-meta">${[
            venueYear(item, 40),
            tierLabel(item.tier),
            directionLabel(item),
          ].filter(Boolean).map(esc).join(" · ")}</div>
        </td>
        <td class="col-cit" data-label="${t("thCitations")}" title="${isZh ? "引用影响力指数" : "Citation impact index"}: ${item.citation_score}">
          <div class="cit-main ${markClass(item.citations, marks.cit)}">${formatInt(item.citations)}</div>
          <div class="cit-sub">${Number(item.cpm || 0).toFixed(1)}${isZh ? "/月" : "/mo"}</div>
        </td>
        <td class="col-llm" data-label="${t("sortLLM")}">${llmCell}</td>
        <td class="col-human" data-label="${t("thHuman")}">${humanCell}</td>
        <td class="col-total" data-label="${t("thTotal")}">
          <div class="score-stack">
            <div class="score-row-top">
              <span class="total-badge ${markClass(item._total, marks.total)}">${item._total.toFixed(1)}</span>
              ${covLabel ? `<span class="partial-tag">${covLabel}</span>` : ""}
            </div>
            <div class="micro-bar"><div class="micro-bar-fill ${item._coverage === "catalog_only" ? "fill-muted" : "fill-total"}" style="width:${Math.min(100, item._total)}%"></div></div>
          </div>
        </td>
        <td class="col-actions">
          <div class="row-actions">
            <button class="btn btn-xs btn-ghost" data-rate-bib="${esc(item.bibkey)}">${isZh ? "打分" : "Rate"}</button>
          </div>
        </td>
      </tr>
    `;
  }).join("");

  renderPagination(totalPages);
}

function renderPagination(totalPages) {
  const host = document.getElementById("pagination");
  const cur = state.page;
  const pages = [];
  const add = p => { if (!pages.includes(p) && p >= 1 && p <= totalPages) pages.push(p); };
  add(1);
  for (let i = cur - 2; i <= cur + 2; i++) add(i);
  add(totalPages);
  pages.sort((a, b) => a - b);

  let html = `<button class="page-btn" data-page="${cur - 1}" ${cur <= 1 ? "disabled" : ""}>‹</button>`;
  let prev = 0;
  for (const p of pages) {
    if (prev && p - prev > 1) html += `<span class="mono" style="padding:0 4px;color:var(--ink-faint);">…</span>`;
    html += `<button class="page-btn ${p === cur ? "active" : ""}" data-page="${p}">${p}</button>`;
    prev = p;
  }
  html += `<button class="page-btn" data-page="${cur + 1}" ${cur >= totalPages ? "disabled" : ""}>›</button>`;
  host.innerHTML = html;
}

function renderCompareDock(allEnriched) {
  const dock = document.getElementById("compare-dock");
  const countEl = document.getElementById("compare-count");
  const itemsEl = document.getElementById("compare-dock-items");
  if (!state.compareSet.length) {
    dock.classList.add("hidden");
    return;
  }
  dock.classList.remove("hidden");
  countEl.textContent = String(state.compareSet.length);
  const byBib = new Map(allEnriched.map(x => [x.bibkey, x]));
  itemsEl.innerHTML = state.compareSet.map(bib => {
    const it = byBib.get(bib);
    const name = it ? it.name : bib;
    const label = name.length > 28 ? `${name.slice(0, 27).trimEnd()}…` : name;
    return `<span class="dock-chip">${esc(label)} <button type="button" data-toggle-cmp="${esc(bib)}" aria-label="${state.lang === "zh" ? "移除" : "Remove"}">×</button></span>`;
  }).join("");
}

function renderAnalytics(allEnriched) {
  if (!state.meta) return;
  document.getElementById("chart-yearly").innerHTML = renderYearlyTrendSVG(state.meta.by_year || {});
  document.getElementById("year-count-tag").textContent = `n = ${formatInt(state.meta.total_papers || 0)}`;
  document.getElementById("cat-count-tag").textContent = `n = ${formatInt(state.meta.total_papers || 0)}`;
  document.getElementById("chart-categories").innerHTML = renderCategoryBarsHTML(state.meta.by_category || {}, state.lang);
  const auditedCount = allEnriched.filter(x => typeof x.llm_score === "number").length;
  document.getElementById("scatter-count-tag").textContent = `n = ${auditedCount}`;
  const note = document.getElementById("audit-charts-note");
  note.classList.toggle("hidden", auditedCount > 0);
  note.textContent = state.lang === "zh"
    ? "LLM 审计尚未进行。完成后，这里会显示引用与审计分的关系，以及 16 条标准的得分分布。"
    : "The LLM audit has not been run yet. Once it is done, two more charts will appear here: citations against audit scores, and the score distribution of the 16 criteria.";
  document.getElementById("card-scatter").classList.toggle("hidden", !auditedCount);
  document.getElementById("chart-scatter").innerHTML = auditedCount ? renderQuadrantScatterSVG(allEnriched, state.lang) : "";
  const hasDimData = Object.values(state.meta.dim_distribution || {}).some(c => Object.keys(c || {}).length);
  document.getElementById("card-dimensions").classList.toggle("hidden", !hasDimData);
  document.getElementById("chart-dimensions").innerHTML = hasDimData ? renderDimensionHealthHTML(state.meta.dim_distribution, state.lang) : "";
}

function renderMethodology() {
  const isZh = state.lang === "zh";
  const host = document.getElementById("rubric-grid");
  const byId = new Map(RUBRIC_CRITERIA.map(c => [c.id, c]));
  const tx = (zh, en) => esc(isZh ? zh : en);
  const cell = items => {
    const lis = items.map((c, i) => `<li>${c.tz && c.tz !== items[i - 1]?.tz ? `<span class="rubric-type">${tx(c.tz, c.te)}</span>` : ""}${tx(c.zh, c.en)}</li>`).join("");
    return `<ul class="rubric-list${items.length > 1 ? "" : " single"}">${lis}</ul>`;
  };

  const scoring = `
    <div class="rubric-domain-card rubric-scoring">
      <div class="rubric-domain-head">
        <strong>${isZh ? "得分与总分" : "Scores and Total"}</strong>
        <span class="pill">16 ${isZh ? "条标准" : "criteria"} · 0/1/2</span>
      </div>
      <div class="rubric-scoring-body">
        <div>
          <h5>${isZh ? "计算方式" : "How scores combine"}</h5>
          <ul class="rubric-list">
            <li>${isZh ? "组得分 = 该组得分之和 ÷（2 × 该组标准数），为 0–100%。分母固定：可用 10 分、可信 12 分、可解释 10 分。" : "Group score = sum of the group's scores ÷ (2 × number of criteria), 0–100%. Fixed denominators: Usability 10, Trustworthiness 12, Interpretability 10."}</li>
            <li>${isZh ? "总分 = 三组得分的平均，三组等权，避免条数较多的可信组占更大比重。" : "Total = mean of the three group scores, weighted equally so the larger Trustworthiness group does not dominate."}</li>
            <li>${isZh ? "排名和比较在同一主方向内进行。" : "Rankings and comparisons are made within the same main direction."}</li>
          </ul>
        </div>
        <div>
          <h5>${isZh ? "证据状态" : "Evidence status"}</h5>
          <ul class="rubric-list">
            <li>${isZh ? "只在低于 2 分时判断一件事：得到更高一档所需的信息，论文写了没有。它不影响分数，只说明为什么丢分。" : "For scores below 2 only: did the paper report what the next level needs? It does not change the score; it shows why points were lost."}</li>
            <li><strong>${isZh ? "写了" : "Reported"}</strong>${isZh ? "：论文写到了，只是做法按规则只够这一档（含明确说没有做的）。" : ": the paper describes it, but it only qualifies for this level (including an explicit “no”)."}</li>
            <li><strong>${isZh ? "没写" : "Not reported"}</strong>${isZh ? "：正文、表图和附录中都找不到，或说得含糊、无法确认。缺的不止一项时，有一项没写就算没写。" : ": not found in the text, tables, figures or appendix, or too vague to confirm. If several things are missing, one unreported item is enough."}</li>
            <li>${isZh ? "C11、C12、C15、C16 不记证据状态。" : "C11, C12, C15 and C16 carry no evidence status."}</li>
          </ul>
        </div>
        <div>
          <h5>${isZh ? "提示标记（由程序得出，不进总分）" : "Flags (set by program, not in the total)"}</h5>
          <ul class="rubric-list">
            <li>${isZh ? "C1 = 0 标为“不可获取”，C2 = 0 标为“无法评测”，不进入推荐短名单。" : "C1 = 0 is flagged “not obtainable” and C2 = 0 “not evaluable”; neither enters a shortlist."}</li>
            <li>${isZh ? "快照日不可用：数据链接失效，或评测平台已停止提交且测试数据不发布。" : "Unavailable on the snapshot date: dead data links, or a closed evaluation platform with unreleased test data."}</li>
            <li>${isZh ? "饱和提示：剩余空间 =（满分 − 最好成绩）÷（满分 − 平凡基线）低于 0.1（阈值初定）时，标为“发表时已接近满分”。所需数值另行提取，不属于打分内容。" : "Saturation: when headroom = (max − best) ÷ (max − trivial baseline) is below 0.1 (provisional), flagged “near ceiling at publication”. The numbers are extracted separately, not as part of scoring."}</li>
          </ul>
        </div>
      </div>
    </div>`;

  host.innerHTML = scoring + RUBRIC_GROUPS.map(g => {
    const rows = g.ids.map(id => byId.get(id)).filter(Boolean);
    return `
      <div class="rubric-domain-card">
        <div class="rubric-domain-head">
          <div>
            <strong>${tx(g.zh, g.en)}</strong>
            <span class="rubric-question">${tx(g.qZh, g.qEn)}</span>
          </div>
          <span class="pill">${rows.length} ${isZh ? "条标准" : "criteria"} · ${isZh ? "满分" : "max"} ${rows.length * 2}</span>
        </div>
        <div class="table-scroll">
          <table class="rubric-table">
            <thead>
              <tr>
                <th class="rubric-col-id">ID</th>
                <th class="rubric-col-name">${isZh ? "标准" : "Criterion"}</th>
                <th class="rubric-col-score">2</th>
                <th class="rubric-col-score">1</th>
                <th class="rubric-col-score">0</th>
              </tr>
            </thead>
            <tbody>
              ${rows.map(c => `
                <tr class="${c.notes ? "has-notes" : ""}">
                  <td class="mono rubric-id">${c.id}</td>
                  <td>
                    <strong>${tx(c.zh, c.en)}</strong>
                    <p class="rubric-desc">${tx(c.descZh, c.descEn)}</p>
                  </td>
                  <td class="rubric-s2">${cell(c.s2)}</td>
                  <td>${cell(c.s1)}</td>
                  <td>${cell(c.s0)}</td>
                </tr>
                ${c.notes ? `<tr class="rubric-notes-row"><td></td><td colspan="4"><ul class="rubric-list rubric-notes">${c.notes.map(n => `<li>${tx(n.zh, n.en)}</li>`).join("")}</ul></td></tr>` : ""}
              `).join("")}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }).join("") + `<p class="rubric-source">${isZh
    ? `来源：医学 AI Benchmark 打分审计表（试用版，${RUBRIC_DATE}）。描述项审计只用于区分使用场景、不打分，未在本页列出。`
    : `Source: Medical Benchmark Audit: Scoring Form (pilot version, ${RUBRIC_DATE}). The descriptive items are used only to tell use cases apart, are not scored, and are not listed here.`}</p>`;
}

function renderAll() {
  applyI18n();
  renderModalityOptions();
  renderAuthUI();
  renderStoragePill();
  renderFooterStats();
  const allEnriched = getAllItemsEnriched();
  renderKPIs(allEnriched);
  renderDirections(allEnriched);
  renderWeightFormula(allEnriched);

  const filtered = filterItems(allEnriched);
  renderRecommendations(filtered);
  const sorted = sortItems(filtered);
  state.lastSorted = sorted;
  renderTable(sorted);
  renderCiteBlock();
  renderCompareDock(allEnriched);

  if (state.view === "analytics") renderAnalytics(allEnriched);
  if (state.view === "methodology") renderMethodology();
  if (state.view === "mine") renderMineView();
  if (state.view === "moderation") renderModerationView();

  if (state.activeDrawerBib) {
    const liveItem = allEnriched.find(x => x.bibkey === state.activeDrawerBib);
    if (liveItem) renderDrawerContent(liveItem);
  }
}

function showView(view) {
  state.view = view;
  document.querySelectorAll(".nav-tab").forEach(b => b.classList.toggle("active", b.getAttribute("data-view") === view));
  document.querySelectorAll(".view-section").forEach(sec => sec.classList.toggle("active", sec.id === `view-${view}`));
  document.querySelector(".nav-tab.active")?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function renderAuthUI() {
  const slot = document.getElementById("auth-slot");
  const navMod = document.getElementById("nav-moderation");
  const pendingPill = document.getElementById("pending-count-pill");
  const isZh = state.lang === "zh";

  document.getElementById("nav-mine").classList.toggle("hidden", state.backendMode !== "supabase" || !state.auth.user);
  if (state.view === "mine" && !state.auth.user) showView("leaderboard");

  if (state.backendMode !== "supabase") {
    slot.innerHTML = "";
    navMod.classList.add("hidden");
    return;
  }

  const pendingCount = state.allSubmissions.filter(s => s.status === "pending").length;
  if (state.auth.isAdmin) {
    navMod.classList.remove("hidden");
    pendingPill.textContent = String(pendingCount);
    pendingPill.classList.toggle("hidden", pendingCount === 0);
  } else {
    navMod.classList.add("hidden");
    if (state.view === "moderation") showView("leaderboard");
  }

  if (!state.auth.user) {
    slot.innerHTML = `
      <button type="button" class="btn btn-xs btn-github" id="btn-github-login" aria-label="${esc(t("btnLoginGithub"))}" title="${esc(t("btnLoginGithub"))}">
        <svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">
          <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/>
        </svg>
        <span>${t("btnLoginGithub")}</span>
      </button>
    `;
    document.getElementById("btn-github-login")?.addEventListener("click", async () => {
      try {
        await signInWithGitHub();
      } catch (err) {
        showToast(err.message || "GitHub login failed");
      }
    });
    return;
  }

  const prof = state.auth.profile || {};
  const uname = prof.github_username || prof.full_name || "GitHub User";
  const avatar = prof.avatar_url
    ? `<img class="auth-avatar" src="${esc(prof.avatar_url)}" alt="${esc(uname)}" />`
    : "";
  slot.innerHTML = `
    <div class="auth-user-pill">
      ${avatar}
      <span class="auth-name">@${esc(uname)}</span>
      ${state.auth.isAdmin ? `<span class="pill auth-role">${isZh ? "管理员" : "Admin"}</span>` : ""}
      <button type="button" class="btn-link" id="btn-github-switch" title="${isZh ? "切换到其他 GitHub 账号" : "Switch GitHub account"}" style="font-size:12px;padding:0 4px;">${t("btnSwitchAccount")}</button>
      <button type="button" class="btn-link" id="btn-github-logout" style="font-size:12px;padding:0 4px;">${t("btnLogout")}</button>
    </div>
  `;
  document.getElementById("btn-github-switch")?.addEventListener("click", async () => {
    try {
      await signOut();
      state.auth = { user: null, profile: null, isAdmin: false };
      resetAdmin();
      await signInWithGitHub({ selectAccount: true });
    } catch (err) {
      showToast(err.message || "Switch account failed");
    }
  });
  document.getElementById("btn-github-logout")?.addEventListener("click", async () => {
    await signOut();
    state.auth = { user: null, profile: null, isAdmin: false };
    resetAdmin();
    await refreshSupabaseData();
    renderAll();
    showToast(isZh ? "已退出当前站点登录（下次点击登录可选择其他 GitHub 账号）" : "Signed out (you can pick another GitHub account on next sign-in)");
  });
}

function renderMineView() {
  renderMine(document.getElementById("mine-content"), {
    lang: state.lang,
    uid: state.auth.user.id,
    items: new Map([...state.baseItems, ...state.allSubmissions].map(x => [x.bibkey, x])),
    papers: state.allSubmissions.filter(s => s.is_mine),
    ratings: Object.values(state.ratingsByBib).flat().filter(r => r.is_mine),
    reviewRequired: state.reviewRequired && !state.auth.isAdmin,
    onEdit: openSubmitModal,
    onChange: async () => { await refreshSupabaseData(); renderAll(); },
  });
}

function renderModerationView() {
  const root = document.getElementById("moderation-content");
  if (!root) return;
  const zh = state.lang === "zh";
  if (state.backendMode !== "supabase" || !state.auth.isAdmin) {
    root.innerHTML = `<div class="chart-card"><p class="small-muted">${zh ? "只有管理员的 GitHub 账号可以打开控制台。" : "Admin GitHub authentication required."}</p></div>`;
    return;
  }
  const pending = state.allSubmissions.filter(s => s.status === "pending").length;
  const tabs = [
    ["ratings", zh ? "评分" : "Ratings"],
    ["raters", zh ? "打分人" : "Raters"],
    ["submissions", `${zh ? "投稿" : "Submissions"}${pending ? ` (${pending})` : ""}`],
    ["batch", zh ? "批量导入" : "Batch import"],
    ["citations", zh ? "引用更新" : "Citations"],
  ];
  root.innerHTML = `<div class="admin-tabs" role="tablist">${tabs.map(([k, l]) =>
    `<button type="button" role="tab" class="admin-tab ${state.adminTab === k ? "active" : ""}" aria-selected="${state.adminTab === k}" data-admin-tab="${k}">${l}</button>`).join("")}</div><div id="admin-panel"></div>`;
  root.querySelectorAll("[data-admin-tab]").forEach(b => b.addEventListener("click", () => {
    state.adminTab = b.dataset.adminTab;
    renderModerationView();
  }));
  const panel = document.getElementById("admin-panel");
  const ctx = {
    lang: state.lang,
    items: new Map([...state.baseItems, ...state.allSubmissions].map(x => [x.bibkey, x])),
    onChange: async () => { await refreshSupabaseData(); renderAll(); },
  };
  if (state.adminTab === "ratings") renderRatingsTab(panel, ctx);
  else if (state.adminTab === "raters") renderRatersTab(panel, ctx, () => { state.adminTab = "ratings"; renderModerationView(); });
  else if (state.adminTab === "batch") {
    renderBatchTab(panel, {
      lang: state.lang,
      reviewRequired: state.reviewRequired,
      existing: () => [...state.baseItems, ...state.allSubmissions],
      onImported: async showQueue => {
        if (showQueue) { state.adminTab = "submissions"; state.modFilter = state.reviewRequired ? "pending" : "approved"; }
        await refreshSupabaseData();
        renderAll();
      },
    });
  }
  else if (state.adminTab === "citations") renderCitationsTab(panel, ctx);
  else renderSubmissionsTab(panel);
}

function renderSubmissionsTab(host) {
  const isZh = state.lang === "zh";

  const subs = state.allSubmissions;
  const cntPending = subs.filter(s => s.status === "pending").length;
  const cntApproved = subs.filter(s => s.status === "approved").length;
  const cntRejected = subs.filter(s => s.status === "rejected").length;
  state.modFilter ||= cntPending || state.reviewRequired ? "pending" : "approved";
  const visible = state.modFilter === "all" ? subs : subs.filter(s => s.status === state.modFilter);
  // Submitters cannot see each other's pending papers, so two people may add the same one.
  // Oldest pending first: only the later copies are marked.
  const known = buildDuplicateIndex([...state.baseItems, ...state.submittedItems, ...subs.filter(s => s.status === "pending").reverse()]);
  for (const id of state.modSelected) if (!visible.some(s => s.submission_id === id)) state.modSelected.delete(id);

  host.innerHTML = `
    <div class="chart-card review-switch">
      <label><input type="checkbox" role="switch" id="review-switch" ${state.reviewRequired ? "checked" : ""} /> <b>${isZh ? "新论文需要审核" : "Review new papers"}</b></label>
      <p class="small-muted">${state.reviewRequired
        ? (isZh ? "已开启：新提交的论文先进入待审核，你通过后，论文和评分才会公开。已经公开的论文不受影响。" : "On: a new paper waits in the queue; the paper and its ratings become public once you approve it. Papers already public are not affected.")
        : (isZh ? "已关闭：登录用户提交的论文直接显示在网站上，任何登录用户都可以给它打分。发现不合适的，可以在下面下架。" : "Off: a paper submitted by a signed-in user is public at once, and any signed-in user can rate it. Take down unsuitable ones below.")}</p>
      ${!state.reviewRequired && cntPending ? `<p class="small-muted">${isZh ? `还有 ${cntPending} 篇是之前留下的待审核论文，关闭审核不会自动公开它们，请在下面处理。` : `${cntPending} paper${cntPending === 1 ? " is" : "s are"} still waiting. Switching review off does not publish them; decide below.`}</p>` : ""}
    </div>
    <div class="mod-filter-bar">
      ${[
        ["pending", isZh ? `待审核 (${cntPending})` : `Pending (${cntPending})`],
        ["approved", isZh ? `已公开 (${cntApproved})` : `Public (${cntApproved})`],
        ["rejected", isZh ? `未通过或已下架 (${cntRejected})` : `Not accepted (${cntRejected})`],
        ["all", isZh ? `全部 (${subs.length})` : `All (${subs.length})`],
      ].map(([k, lbl]) => `
        <button type="button" class="preset-btn ${state.modFilter === k ? "active" : ""}" data-mod-filter="${k}">${lbl}</button>
      `).join("")}
    </div>

    ${visible.length ? `<div class="mod-bulk">
      <label><input type="checkbox" id="mod-check-all" /> ${isZh ? `全选本页 ${visible.length} 条` : `Select all ${visible.length}`}</label>
      <span id="mod-sel-count" class="small-muted"></span>
      ${state.modFilter === "approved" ? "" : `<button type="button" class="btn btn-xs btn-primary" data-mod-bulk="approved">${isZh ? "批量通过" : "Approve selected"}</button>`}
      ${state.modFilter === "rejected" ? "" : `<button type="button" class="btn btn-xs btn-secondary" data-mod-bulk="rejected">${state.modFilter === "approved" ? (isZh ? "批量下架" : "Take down selected") : (isZh ? "批量拒绝" : "Reject selected")}</button>`}
    </div>` : ""}

    <div class="mod-list">
      ${visible.length ? visible.map(s => {
        const doiUrl = doiToUrl(s.doi);
        const stPill = s.status === "approved"
          ? `<span class="pill pill-emerald">${isZh ? "已公开" : "Public"}</span>${s.reviewed_at ? "" : ` <span class="pill">${isZh ? "未经审核" : "Not reviewed"}</span>`}`
          : s.status === "rejected"
          ? `<span class="pill pill-rose">${isZh ? "未通过" : "Not accepted"}</span>`
          : `<span class="pill pill-amber">${isZh ? "待审核" : "Pending review"}</span>`;
        const repoUrl = safeHttpUrl(s.repo_url);
        const hit = s.status === "pending" ? known.find({ doi: s.doi, title: s.title })?.item : null;
        const dup = hit && hit.bibkey !== s.bibkey ? hit : null;
        // doi_meta comes from the submitter's browser, so it is only a hint for the admin.
        const verifyPill = s.doi_meta?.source
          ? `<span class="pill pill-amber">${isZh ? `投稿者端查到（${esc(s.doi_meta.source)}），请点链接复核` : `Found by submitter (${esc(s.doi_meta.source)}), please re-check`}</span>`
          : `<span class="pill pill-amber">${isZh ? "DOI 未核验" : "DOI unverified"}</span>`;

        return `
          <article class="mod-card" data-sub-id="${esc(s.submission_id)}">
            <div class="mod-card-head">
              <div>
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                  <input type="checkbox" data-mod-pick="${esc(s.submission_id)}" aria-label="${isZh ? "选择" : "Select"} ${esc(s.name)}" ${state.modSelected.has(s.submission_id) ? "checked" : ""} />
                  <strong style="font-size:15.5px;">${esc(s.name)}</strong>
                  ${stPill}
                  ${verifyPill}
                  <span class="pill">${esc(catLabel(s.category))}</span>
                  ${dup ? `<span class="pill pill-rose">${isZh ? "疑似重复：" : "Possible duplicate of "}${esc(dup.name)}${dup.status === "pending" ? (isZh ? "（待审核）" : " (pending)") : ""}</span>` : ""}
                </div>
                <div style="font-size:13px;color:var(--ink-secondary);margin-top:4px;">${esc(s.title)}</div>
                <div style="font-size:12px;color:var(--ink-muted);margin-top:4px;display:flex;gap:10px;flex-wrap:wrap;">
                  <span>${esc(venueYear(s))}</span>
                  <span>· @${esc(s.submitter_github || "unknown")}</span>
                  <span>· ${esc(s.created_at?.slice(0, 10) || "")}</span>
                  ${doiUrl ? `<span>· <a href="${esc(doiUrl)}" target="_blank" rel="noopener">DOI/arXiv ↗</a></span>` : ""}
                  ${repoUrl ? `<span>· <a href="${esc(repoUrl)}" target="_blank" rel="noopener">${isZh ? "数据或代码" : "Data or code"} ↗</a></span>` : ""}
                </div>
              </div>
              <div class="mono" style="font-size:12px;color:var(--ink-muted);">${isZh ? `引用 ${s.citations}（投稿者填写）` : `${s.citations} citations (self-reported)`}</div>
            </div>
            ${s.task ? `<p style="margin:0;font-size:12.5px;color:var(--ink-secondary);background:var(--bg-subtle);padding:8px 11px;border-radius:7px;">${esc(s.task)}</p>` : ""}
            ${s.modalities.length ? `<p class="small-muted">${isZh ? "模态：" : "Modalities: "}${esc(s.modalities.map(k => modalityLabel(k, state.lang)).join(isZh ? "、" : ", "))}</p>` : ""}
            <div class="mod-rating" data-sub-rating="${esc(s.bibkey)}"></div>
            <div class="mod-card-actions">
              <input type="text" class="mod-note-input" placeholder="${isZh ? "备注（可选，投稿人能看到；拒绝或下架时建议写明原因）" : "Note (optional, the submitter can read it)"}" value="${esc(s.review_note || "")}" />
              ${s.status !== "approved" ? `<button type="button" class="btn btn-xs btn-primary" data-mod-action="approved" data-id="${esc(s.submission_id)}">${isZh ? "通过并上线" : "Approve"}</button>` : ""}
              ${s.status !== "rejected" ? `<button type="button" class="btn btn-xs btn-secondary" data-mod-action="rejected" data-id="${esc(s.submission_id)}">${s.status === "approved" ? (isZh ? "下架" : "Take down") : (isZh ? "拒绝" : "Reject")}</button>` : ""}
              <button type="button" class="btn btn-xs btn-ghost" data-mod-edit="${esc(s.submission_id)}">${isZh ? "编辑信息" : "Edit details"}</button>
              <button type="button" class="btn btn-xs btn-ghost" style="color:var(--rose);" data-mod-action="delete" data-id="${esc(s.submission_id)}">${isZh ? "删除" : "Delete"}</button>
            </div>
          </article>
        `;
      }).join("") : `<div class="chart-card"><p class="small-muted">${isZh ? "当前队列暂无投稿记录。" : "No submissions in this queue."}</p></div>`}
    </div>
  `;

  host.querySelector("#review-switch").addEventListener("change", async e => {
    const on = e.target.checked;
    e.target.disabled = true;
    try {
      await setReviewRequired(on);
      showToast(on ? (isZh ? "已开启审核" : "Review is on") : (isZh ? "已关闭审核，新论文会直接公开" : "Review is off: new papers are public at once"));
    } catch (err) {
      showToast(err.message || String(err));
    }
    await refreshSupabaseData();
    renderAll();
  });
  host.querySelectorAll("[data-mod-edit]").forEach(b => b.addEventListener("click", () =>
    openSubmitModal(subs.find(s => s.submission_id === b.dataset.modEdit))));

  fillSubmissionRatings(host, state.lang, bibkey => {
    searchRatings(bibkey);
    state.adminTab = "ratings";
    renderModerationView();
  });

  const syncBulk = () => {
    const n = state.modSelected.size;
    const all = host.querySelector("#mod-check-all");
    if (!all) return;
    all.checked = n > 0 && n === visible.length;
    all.indeterminate = n > 0 && n < visible.length;
    host.querySelector("#mod-sel-count").textContent = n ? (isZh ? `已选 ${n} 条` : `${n} selected`) : "";
    host.querySelectorAll("[data-mod-bulk]").forEach(b => { b.disabled = !n; });
  };
  syncBulk();
  host.querySelectorAll("[data-mod-pick]").forEach(box => box.addEventListener("change", () => {
    state.modSelected[box.checked ? "add" : "delete"](box.dataset.modPick);
    syncBulk();
  }));
  host.querySelector("#mod-check-all")?.addEventListener("change", e => {
    state.modSelected = new Set(e.target.checked ? visible.map(s => s.submission_id) : []);
    host.querySelectorAll("[data-mod-pick]").forEach(box => { box.checked = e.target.checked; });
    syncBulk();
  });
  host.querySelectorAll("[data-mod-bulk]").forEach(btn => btn.addEventListener("click", async () => {
    const to = btn.dataset.modBulk;
    host.querySelectorAll("[data-mod-bulk]").forEach(b => { b.disabled = true; });
    try {
      const n = await moderateSubmissions([...state.modSelected], to);
      state.modSelected.clear();
      showToast(to === "approved" ? (isZh ? `已通过 ${n} 条，已公开` : `${n} approved and published`) : (isZh ? `${n} 条已不公开` : `${n} no longer public`));
    } catch (err) {
      showToast(err.message || "Moderation failed");
    }
    await refreshSupabaseData();
    renderAll();
  }));

  host.querySelectorAll("[data-mod-filter]").forEach(btn => {
    btn.addEventListener("click", () => {
      state.modFilter = btn.getAttribute("data-mod-filter");
      renderSubmissionsTab(host);
    });
  });

  host.querySelectorAll("[data-mod-action]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const action = btn.getAttribute("data-mod-action");
      const id = btn.getAttribute("data-id");
      const card = btn.closest(".mod-card");
      const note = card?.querySelector(".mod-note-input")?.value?.trim() || "";
      const sub = subs.find(s => s.submission_id === id);
      if (action === "delete" && !confirm(isZh
        ? `永久删除“${sub.name}”${sub.n_ratings ? `和它的 ${sub.n_ratings} 份评分` : ""}？删除后无法恢复；只想不公开的话，请用“${sub.status === "approved" ? "下架" : "拒绝"}”。`
        : `Permanently delete “${sub.name}”${sub.n_ratings ? ` and its ${sub.n_ratings} rating${sub.n_ratings === 1 ? "" : "s"}` : ""}? This cannot be undone. To only keep it off the site, use ${sub.status === "approved" ? "Take down" : "Reject"}.`)) return;
      btn.disabled = true;
      try {
        if (action === "delete") {
          await deleteSubmissionById(id);
          resetAdmin();   // its ratings are gone too
          showToast(isZh ? "已删除投稿记录" : "Submission deleted");
        } else {
          await moderateSubmission(id, action, note);
          showToast(action === "approved" ? (isZh ? "已通过并公开" : "Approved and published") : (isZh ? "已不公开" : "No longer public"));
        }
        await refreshSupabaseData();
        renderAll();
      } catch (err) {
        btn.disabled = false;
        showToast(err.message || "Moderation failed");
      }
    });
  });
}

// ==================== Detail Drawer ====================
function openDrawer(bibkey) {
  const allEnriched = getAllItemsEnriched();
  const item = allEnriched.find(x => x.bibkey === bibkey);
  if (!item) return;
  state.activeDrawerBib = bibkey;
  renderDrawerContent(item);
  document.getElementById("detail-backdrop").classList.remove("hidden");
  document.getElementById("drawer-body").scrollTop = 0;
  document.body.style.overflow = "hidden";
}

function openRatePage(bibkey) {
  window.location.href = `./rate.html?bib=${encodeURIComponent(bibkey)}`;
}

function closeDrawer() {
  state.activeDrawerBib = null;
  document.getElementById("detail-backdrop").classList.add("hidden");
  document.body.style.overflow = "";
}

function renderDrawerContent(item) {
  const isZh = state.lang === "zh";
  const audit = state.audits[item.bibkey] || null;
  const doiUrl = doiToUrl(item.doi);

  document.getElementById("drawer-badges").innerHTML = `
    ${auditBadgeHTML(item.audit_status)}
    ${tierBadgeHTML(item.tier)}
    <span class="pill">${esc(directionLabel(item))}</span>
    <span class="pill mono">${esc(item.bibkey)}</span>
  `;

  // Audit Section
  let auditSectionHTML = "";
  if (audit && audit.schema === RUBRIC_SCHEMA && item.group_scores) {
    const tx = (pair) => esc(isZh ? pair[0] : pair[1]);
    const groupBars = RUBRIC_GROUPS.map(g => {
      const val = item.group_scores[g.code];
      return `
        <div class="domain-bar-row">
          <div class="domain-bar-head">
            <span><strong>${esc(isZh ? g.zh : g.en)}</strong> <span class="small-muted">${g.ids[0]}–${g.ids[g.ids.length - 1]}</span></span>
            <strong class="mono">${typeof val === "number" ? val.toFixed(1) : "—"}%</strong>
          </div>
          <div class="micro-bar"><div class="micro-bar-fill fill-teal" style="width:${val ?? 0}%"></div></div>
        </div>
      `;
    }).join("");

    const groupLists = RUBRIC_GROUPS.map(g => {
      const rows = g.ids.map(id => {
        const c = (audit.criteria || {})[id] || {};
        const sc = c.score;
        const status = sc === 2 ? EVIDENCE_STATUS_FULL : EVIDENCE_STATUS[c.status];
        const quote = (c.quote || "").trim();
        const empty = c.status === "not_reported"
          ? (isZh ? "论文没写" : "Not reported in the paper")
          : (isZh ? "未记录原文摘录" : "No quote recorded");
        return `
          <div class="evidence-row">
            <span class="score-pill ${scorePillClass(sc)}">${typeof sc === "number" ? sc : "—"}</span>
            <div><strong class="mono">${id}</strong><br/><span style="color:var(--ink-muted);font-size:12px;">${esc(criterionLabel(id))}</span>${status ? `<br/><span class="evidence-status st-${esc(c.status)}">${tx(status)}</span>` : ""}</div>
            <p class="evidence-quote ${quote ? "" : "empty"}">${quote ? `“${esc(quote)}”` : empty}${c.loc ? `<span class="evidence-loc">${esc(c.loc)}</span>` : ""}</p>
          </div>
        `;
      }).join("");
      return `<h4 class="evidence-group-title">${esc(isZh ? g.zh : g.en)} <span class="small-muted">${esc(isZh ? g.qZh : g.qEn)}</span></h4><div class="evidence-list">${rows}</div>`;
    }).join("");

    auditSectionHTML = `
      <div class="drawer-section">
        <h3 class="drawer-section-title">
          <span>${isZh ? `审计结果${audit.audited_at ? `（${esc(audit.audited_at)}）` : ""}` : `Audit Result${audit.audited_at ? ` (${esc(audit.audited_at)})` : ""}`}</span>
        </h3>
        <div class="audit-summary">
          <div class="audit-total">
            <div class="audit-total-val mono">${item.llm_score.toFixed(1)}</div>
            <div class="small-muted">${isZh ? "总分（三组平均）" : "Total (mean of groups)"}</div>
            ${item.n_not_reported ? `<div class="small-muted">${isZh ? `${item.n_not_reported} 条因论文没写而丢分` : `Points lost because not reported: ${item.n_not_reported}`}</div>` : ""}
          </div>
          <div class="domain-bars">${groupBars}</div>
        </div>
        ${(item.flags || []).length ? `<div class="flag-row" style="margin-top:10px;">${flagTagsHTML(item)}</div>` : ""}
      </div>

      <div class="drawer-section">
        <h3 class="drawer-section-title">${isZh ? "16 条标准逐条得分与论文原文摘录" : "Scores and Paper Quotes for All 16 Criteria"}</h3>
        ${groupLists}
      </div>
    `;
  } else if (item.tier === "community_submitted") {
    auditSectionHTML = `
      <div class="drawer-section">
        <h3 class="drawer-section-title">${isZh ? "社区投稿" : "Community Submission"}</h3>
        <p class="small-muted">${isZh ? "该条目由社区投稿，尚未经过本项目的全文筛选与 LLM 审计。" : "Submitted by the community; not yet screened or LLM-audited by this project."}</p>
      </div>
    `;
  } else {
    auditSectionHTML = `
      <div class="drawer-section">
        <h3 class="drawer-section-title">${isZh ? "资源说明" : "About this resource"}</h3>
        <div class="resource-note">${esc(item.resource_desc || "—")}</div>
      </div>
    `;
  }

  const ratingsHTML = item._human.all.length
    ? item._human.all.map(r => ratingCardHTML(r)).join("")
    : `<p class="small-muted">${isZh ? "暂无人工评分，欢迎提交第一条！" : "No human ratings yet. Be the first to rate this benchmark!"}</p>`;
  const myRating = item._human.all.find(r => r.is_mine);

  document.getElementById("drawer-body").innerHTML = `
    <div>
      <h2 class="drawer-title" id="drawer-title">${esc(item.name)}</h2>
      <p class="drawer-paper-title">${esc(item.title)}</p>
      ${item.authors ? `<p class="small-muted" style="margin:4px 0 0;">${esc(shortAuthors(item.authors))}</p>` : ""}
      <div class="drawer-links">
        <span>${esc(venueYear(item))}</span>
        ${paperUrl(item) ? `<span>·</span><a href="${esc(paperUrl(item))}" target="_blank" rel="noopener">${doiUrl ? (isZh ? "论文 / DOI" : "Paper / DOI") : (item.arxiv ? "arXiv" : (isZh ? "论文" : "Paper"))} ↗</a>` : ""}
        ${safeHttpUrl(item.repo_url) ? `<span>·</span><a href="${esc(safeHttpUrl(item.repo_url))}" target="_blank" rel="noopener">${isZh ? "数据或代码" : "Data or code"} ↗</a>` : ""}
        <span>·</span>
        <button type="button" class="btn-link" id="btn-copy-bib">${isZh ? "复制 BibTeX" : "Copy BibTeX"}</button>
      </div>
      ${item.task ? `<p style="margin:10px 0 0;font-size:13px;color:var(--ink-secondary);background:var(--bg-subtle);padding:9px 12px;border-radius:8px;"><strong>${isZh ? "核心任务：" : "Task: "}</strong>${esc(item.task)}</p>` : ""}
    </div>

    <div class="drawer-score-summary">
      <div class="summary-tile">
        <div class="summary-tile-label">${isZh ? "综合分" : "Total score"}</div>
        <div class="summary-tile-val">${item._total.toFixed(1)}</div>
        <div class="summary-tile-sub">${item._coverage === "catalog_only" ? (isZh ? "只有引用分" : "Citations only") : (isZh ? "按当前权重计算" : "By current weights")}</div>
      </div>
      <div class="summary-tile">
        <div class="summary-tile-label">${isZh ? "LLM 审计分" : "LLM audit"}</div>
        <div class="summary-tile-val" style="color:var(--accent)">${item.llm_score !== null ? item.llm_score.toFixed(1) : "—"}</div>
        <div class="summary-tile-sub">${item.llm_score !== null ? (isZh ? "16 条标准" : "16 criteria") : (isZh ? "尚未审计" : "Not audited")}</div>
      </div>
      <div class="summary-tile">
        <div class="summary-tile-label">${isZh ? "人工评分" : "Human score"}</div>
        <div class="summary-tile-val" style="color:var(--second)">${item._human.score !== null ? item._human.score.toFixed(1) : "—"}</div>
        <div class="summary-tile-sub">${item._human.count} ${isZh ? "条评分" : item._human.count === 1 ? "rating" : "ratings"}</div>
      </div>
      <div class="summary-tile">
        <div class="summary-tile-label">${isZh ? "引用" : "Citations"}</div>
        <div class="summary-tile-val">${formatInt(item.citations)}</div>
        <div class="summary-tile-sub">${Number(item.cpm || 0).toFixed(1)}${isZh ? "/月 · 指数" : "/mo · index"} ${item.citation_score}</div>
      </div>
    </div>
    ${drawerCitationHTML(item, state.meta, isZh)}

    ${auditSectionHTML}

    <div class="drawer-section" id="drawer-rating-section">
      <h3 class="drawer-section-title">
        <span>${isZh ? "给这个 benchmark 打分" : "Rate this benchmark"}</span>
        <button type="button" class="btn btn-primary" data-rate-bib="${esc(item.bibkey)}">${myRating ? (isZh ? "修改我的评分" : "Edit my rating") : (isZh ? "开始打分" : "Start rating")}</button>
      </h3>
      <p class="small-muted">${isZh
        ? "按 16 条标准逐条选 0、1 或 2 分，需要先通读论文。登录 GitHub 后即可提交，提交后可以修改。"
        : "Score each of the 16 criteria 0, 1 or 2 after reading the paper. Sign in with GitHub to submit; you can edit your rating later."}</p>
      <div class="reviews-list">${ratingsHTML}</div>
    </div>
  `;

  document.querySelectorAll("[data-del-review]").forEach(btn => {
    btn.addEventListener("click", async () => {
      if (!confirm(isZh ? "删除你的这份评分？删除后无法恢复。" : "Delete your rating? This cannot be undone.")) return;
      try {
        await deleteRating(btn.getAttribute("data-del-review"));
        resetAdmin();
        await refreshSupabaseData();
        renderAll();
        showToast(isZh ? "已删除你的评分" : "Your rating was deleted");
      } catch (err) {
        showToast(err.message || "Delete failed");
      }
    });
  });

  // Bind Copy BibTeX
  document.getElementById("btn-copy-bib")?.addEventListener("click", () => {
    const bibtex = buildBibtex(item);
    navigator.clipboard?.writeText(bibtex);
    showToast(isZh ? "已复制 BibTeX 到剪贴板" : "BibTeX copied to clipboard");
  });

}

// One public rating: the name the rater typed, never the GitHub username
function ratingCardHTML(r) {
  const isZh = state.lang === "zh";
  return `
    <div class="review-card">
      <div class="review-head">
        <div>
          <span class="review-author">${esc(r.reviewer)}</span>
          <span class="pill" style="margin-left:6px;">${esc(optionLabel(ROLE_OPTIONS, r.role, state.lang))}</span>
          ${r.is_mine ? `<span class="pill pill-indigo">${isZh ? "我的评分" : "Your rating"}</span>` : ""}
          ${r.hidden ? `<span class="pill pill-rose">${isZh ? "已被管理员隐藏，不计分" : "Hidden by an admin, not counted"}</span>` : ""}
        </div>
        <div class="review-total">
          <span class="mono"><b>${r.overall.toFixed(1)} / 100</b> · ${esc(r.updated_at.slice(0, 10))}</span>
          ${r.is_mine ? `<button type="button" class="btn-link" style="color:var(--rose);font-size:12px;padding:0;" data-del-review="${esc(r.id)}">${isZh ? "删除" : "Delete"}</button>` : ""}
        </div>
      </div>
      <div class="rating-groups">${groupChipsHTML(r.group_scores)}</div>
      ${r.concern ? `<p class="review-comment"><span class="small-muted">${isZh ? "最大的顾虑：" : "Main concern:"}</span> ${esc(r.concern)}</p>` : ""}
      <details class="rating-details">
        <summary>${isZh ? "16 条标准的得分" : "Scores for the 16 criteria"}</summary>
        <div class="rating-score-grid">${RUBRIC_CRITERIA.map(c => `<span title="${esc(criterionLabel(c.id))}"><span class="score-pill ${scorePillClass(r.scores[c.id])}">${r.scores[c.id] ?? "—"}</span> ${c.id} ${esc(criterionLabel(c.id))}</span>`).join("")}</div>
      </details>
    </div>`;
}

// ==================== Compare Modal ====================
function openCompareModal() {
  if (state.compareSet.length < 2) {
    showToast(state.lang === "zh" ? "请至少勾选 2 个 Benchmark 进行对比" : "Select at least 2 benchmarks to compare");
    return;
  }
  const all = getAllItemsEnriched();
  const selected = state.compareSet.map(b => all.find(x => x.bibkey === b)).filter(Boolean);
  const isZh = state.lang === "zh";
  const colors = ["var(--series-1)", "var(--series-2)", "var(--series-3)"];

  // Group scores side by side; unaudited papers are left out rather than drawn as 0 ("missing")
  const auditedSel = selected.map((it, i) => ({ it, color: colors[i] })).filter(x => x.it.group_scores);
  const groupChartHTML = `<div class="compare-groups">${RUBRIC_GROUPS.map(g => `
        <div class="compare-group">
          <div class="compare-group-name">${esc(isZh ? g.zh : g.en)}</div>
          ${auditedSel.map(({ it, color }) => {
            const v = it.group_scores[g.code];
            return `<div class="compare-bar-row" title="${esc(it.name)}: ${v.toFixed(1)}%"><div class="compare-bar"><span style="width:${v}%;background:${color};"></span></div><span class="mono">${v.toFixed(0)}</span></div>`;
          }).join("")}
        </div>`).join("")}</div>`;

  const legendHTML = selected.map((it, i) => `
    <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;">
      <span style="width:12px;height:12px;border-radius:3px;background:${colors[i]};display:inline-block;"></span>
      <strong>${esc(it.name)}</strong>
    </div>
  `).join("");

  const rows = [
    [isZh ? "医学方向" : "Direction", it => esc(catLabel(it.category))],
    [isZh ? "期刊 / 会议 (年份)" : "Venue (Year)", it => esc(venueYear(it))],
    [isZh ? "综合分" : "Total Score", it => `<strong class="mono" style="font-size:15px;">${it._total.toFixed(1)}</strong>`],
    [isZh ? "LLM 审计分" : "LLM Audit Score", it => `<strong class="mono" style="color:var(--accent)">${it.llm_score !== null ? it.llm_score.toFixed(1) : (isZh ? "待审计" : "Pending")}</strong>`],
    [isZh ? "人工社区分" : "Human Score", it => `<strong class="mono" style="color:var(--second)">${it._human.score !== null ? `${it._human.score.toFixed(1)} (${it._human.count})` : (isZh ? "暂无" : "Unrated")}</strong>`],
    [isZh ? "引用（月均）" : "Citations (/mo)", it => `<strong class="mono">${formatInt(it.citations)}</strong> <span class="mono" style="color:var(--ink-muted)">(${Number(it.cpm || 0).toFixed(1)}${isZh ? "/月" : "/mo"})</span>`],
  ];
  // Audit rows only when there is something to compare
  if (auditedSel.length) rows.push(
    [isZh ? "提示标记" : "Flags", it => (flagTagsHTML(it) && `<div class="flag-row" style="margin-top:0;">${flagTagsHTML(it)}</div>`) || `<span style="color:var(--ink-faint)">—</span>`],
    ...RUBRIC_GROUPS.map(g => [
      `${isZh ? g.zh : g.en} <span class="small-muted">${isZh ? "组得分" : "group"}</span>`,
      it => {
        const v = it.group_scores ? it.group_scores[g.code] : null;
        return typeof v === "number" ? `<span class="domain-dot ${domainClass(v)}" style="font-size:12px;padding:2px 8px;">${v.toFixed(1)}%</span>` : `<span style="color:var(--ink-faint)">—</span>`;
      },
    ]),
    ...RUBRIC_CRITERIA.map(c => [
      `<span class="mono">${c.id}</span> · ${esc(isZh ? c.zh : c.en)}`,
      it => {
        const v = it.criteria_scores ? it.criteria_scores[c.id] : null;
        return typeof v === "number" ? `<span class="score-pill ${scorePillClass(v)}">${v}</span>` : `<span style="color:var(--ink-faint)">—</span>`;
      },
    ]),
  );

  document.getElementById("compare-body").innerHTML = `
    ${auditedSel.length ? `<div class="compare-top-grid">
      <div>
        <h4 style="margin:0 0 10px;">${isZh ? "三组得分（0–100%）" : "Group Scores (0–100%)"}</h4>
        ${groupChartHTML}
      </div>
      <div>
        ${legendHTML}
        <p class="small-muted" style="margin-top:10px;">${isZh ? "提示：先看可用组，拿不到或无法评测的基准不进入推荐；再比较可信组，看答案和评分是否可靠。" : "Tip: check the Usability group first, since benchmarks you cannot obtain or evaluate are never recommended; then compare the Trustworthiness group for reliable answers and scoring."}</p>
      </div>
    </div>` : `<p class="small-muted" style="margin:0 0 12px;">${isZh ? "所选基准还没有 LLM 审计。审计完成后，这里会加上三组得分和 16 条标准的对比。" : "None of the selected benchmarks has an LLM audit yet. Once audited, the group scores and all 16 criteria are compared here too."}</p>`}
    <div class="table-scroll">
      <table class="compare-table">
        <thead>
          <tr>
            <th style="width:190px;">${isZh ? "对比指标" : "Metric"}</th>
            ${selected.map((it, i) => `<th style="border-top:3px solid ${colors[i]};">${esc(it.name)}</th>`).join("")}
          </tr>
        </thead>
        <tbody>
          ${rows.map(([label, fn]) => `
            <tr>
              <td><strong>${label}</strong></td>
              ${selected.map(it => `<td>${fn(it)}</td>`).join("")}
            </tr>
          `).join("")}
        </tbody>
      </table>
    </div>
  `;
  document.getElementById("compare-backdrop").classList.remove("hidden");
  document.body.style.overflow = "hidden";
}

function closeCompareModal() {
  document.getElementById("compare-backdrop").classList.add("hidden");
  document.body.style.overflow = "";
}

// ==================== Submit New Benchmark Modal ====================
// Re-rendered on language change with ticks kept
function renderModalityOptions() {
  const host = document.getElementById("sub-modalities");
  const zh = state.lang === "zh";
  const on = new Set([...host.querySelectorAll("input:checked")].map(b => b.value));
  host.innerHTML = MODALITIES.map(o => `
    <label><input type="checkbox" value="${o.key}" ${on.has(o.key) ? "checked" : ""} /><span><b>${esc(zh ? o.zh : o.en)}</b> ${esc(zh ? o.egZh : o.egEn)}</span></label>`).join("");
}

// The paper is already here: say so, and offer to score it instead
function showDuplicate(dup) {
  const isZh = state.lang === "zh";
  const banner = document.getElementById("doi-verify-banner");
  const it = dup.item;
  banner.className = "verify-banner err";
  banner.innerHTML = `${isZh ? `库里已有这篇：「${esc(it.name)}」${it.status === "pending" ? "（待审核）" : ""}，不用重复提交。` : `Already here: “${esc(it.name)}”${it.status === "pending" ? " (pending review)" : ""}. No need to submit it again.`}
    ${it.status === "rejected" || state.backendMode !== "supabase" ? "" : `<button type="button" class="btn btn-xs btn-secondary" data-rate-bib="${esc(it.bibkey)}">${isZh ? "直接给它打分" : "Score it instead"}</button>`}`;
}

function resetSubmitForm() {
  document.getElementById("submit-form").reset();
  document.querySelectorAll("#sub-modalities input").forEach(b => { b.checked = false; });
}

// Everything a new paper could repeat; a paper being edited is not a copy of itself
const existingPapers = () => [...state.allSubmissions, ...state.submittedItems, ...state.baseItems]
  .filter(x => x.bibkey !== state.editing?.bibkey);

function fillSubmitForm(p) {
  const fields = { doi: p.doi, name: p.name, category: p.category, title: p.title, venue: p.venue, year: p.year,
    repo: p.repo_url, role: p.role, citations: p.citations, task: p.task, author: p.submitted_by };
  for (const [k, v] of Object.entries(fields)) document.getElementById(`sub-${k}`).value = v ?? "";
  document.querySelectorAll("#sub-modalities input").forEach(b => { b.checked = p.modalities.includes(b.value); });
}

function lastRater() {
  try { return JSON.parse(localStorage.getItem(NAME_KEY)) || {}; } catch { return {}; }
}

// With a submission: edit its details. Without: add a new paper.
function openSubmitModal(editing = null) {
  if (editing || state.editing) resetSubmitForm();   // never mix a new paper with the one edited before
  state.editing = editing;
  if (editing) fillSubmitForm(editing);
  state.submitVerifyState = { doiVerified: false, doiMeta: {}, duplicate: null };
  const banner = document.getElementById("doi-verify-banner");
  if (banner) {
    banner.className = "verify-banner hidden";
    banner.textContent = "";
  }
  const authGate = document.getElementById("submit-auth-gate");
  const isZh = state.lang === "zh";
  if (state.backendMode === "supabase") {
    if (!state.auth.user) {
      authGate.classList.remove("hidden");
      authGate.innerHTML = `
        <span>${isZh ? "请先用 GitHub 登录再提交。" : "Please sign in with GitHub before submitting."}</span>
        <button type="button" class="btn btn-xs btn-github" id="submit-login-btn">${t("btnLoginGithub")}</button>
      `;
      document.getElementById("submit-login-btn")?.addEventListener("click", async () => {
        try { await signInWithGitHub(); } catch (err) { showToast(err.message || "Login failed"); }
      });
    } else {
      authGate.classList.add("hidden");
      const authorInp = document.getElementById("sub-author");
      if (authorInp && !authorInp.value && !editing) authorInp.value = lastRater().reviewer || "";
    }
  } else {
    authGate.classList.add("hidden");
  }

  // Scoring needs the online database
  const canScore = state.backendMode === "supabase";
  document.getElementById("btn-submit-rate").classList.toggle("hidden", !canScore);
  document.getElementById("btn-submit-later").classList.toggle("hidden", Boolean(editing));
  document.querySelector("#submit-form .step-line").classList.toggle("hidden", !canScore || Boolean(editing));
  // The texts follow the mode through their keys, so a redraw of the page keeps them
  document.getElementById("submit-modal-title").dataset.i18n = editing ? "editModalTitle" : "submitModalTitle";
  document.getElementById("submit-modal-sub").dataset.i18n = editing ? "editModalSub"
    : state.backendMode === "supabase" && state.reviewRequired ? "submitModalSubReview" : "submitModalSub";
  document.getElementById("btn-submit-rate").dataset.i18n = editing ? "btnSaveEdit" : "btnSubmitRate";
  applyI18n();

  if (!editing && state.filters.category !== "ALL") {
    document.getElementById("sub-category").value = state.filters.category;
  }
  document.getElementById("submit-backdrop").classList.remove("hidden");
  document.body.style.overflow = "hidden";
}

function closeSubmitModal() {
  document.getElementById("submit-backdrop").classList.add("hidden");
  document.body.style.overflow = "";
}

// First public before the list's time window
function showTooEarly(when) {
  const banner = document.getElementById("doi-verify-banner");
  banner.className = "verify-banner warn";
  banner.textContent = state.lang === "zh"
    ? `这篇论文发表于 ${when}，早于收录范围（2022 年 12 月起），不能添加。`
    : `This paper cannot be added: it was published before December 2022, where this list starts (${when}).`;
}

function buildSubmissionPayload() {
  const form = document.getElementById("submit-form");
  const fd = new FormData(form);
  const modalities = [...document.querySelectorAll("#sub-modalities input:checked")].map(x => x.value);
  const citations = Math.max(0, Number(fd.get("citations") || 0));
  const maxCit = state.meta?.max_citations || 7472;
  const cNorm = Math.min(100, Math.round((100 * Math.log10(1 + citations) / Math.log10(1 + maxCit)) * 10) / 10);

  return {
    name: String(fd.get("name") || "").trim(),
    title: String(fd.get("title") || "").trim(),
    category: String(fd.get("category") || "other"),
    venue: String(fd.get("venue") || "").trim(),
    year: Number(fd.get("year") || 2026),
    doi: String(fd.get("doi") || "").trim(),
    repo_url: String(fd.get("repo_url") || "").trim(),
    role: String(fd.get("role") || "benchmark 或挑战赛"),
    task: String(fd.get("task") || "").trim(),
    submitted_by: String(fd.get("submitted_by") || "").trim() || "Community Contributor",
    citations,
    citation_score: cNorm,
    modalities,
    data_access: "not_stated",
    tier: "community_submitted",
    llm_score: null,
    group_scores: null,
    criteria_scores: null,
    flags: [],
  };
}

// ==================== Event Wiring ====================
function bindEvents() {
  // Navigation tabs
  document.querySelectorAll(".nav-tab").forEach(btn => {
    btn.addEventListener("click", () => {
      state.view = btn.getAttribute("data-view");
      document.querySelectorAll(".nav-tab").forEach(b => b.classList.toggle("active", b === btn));
      document.querySelectorAll(".view-section").forEach(sec => sec.classList.toggle("active", sec.id === `view-${state.view}`));
      btn.scrollIntoView({ block: "nearest", inline: "nearest" }); // phones: the tab strip scrolls sideways
      renderAll();
    });
  });

  document.getElementById("brand-home").addEventListener("click", () => {
    state.view = "leaderboard";
    document.querySelectorAll(".nav-tab").forEach(b => b.classList.toggle("active", b.getAttribute("data-view") === "leaderboard"));
    document.querySelectorAll(".view-section").forEach(sec => sec.classList.toggle("active", sec.id === "view-leaderboard"));
    renderAll();
  });

  document.getElementById("brand-home").addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      e.currentTarget.click();
    }
  });

  // Language & Theme toggles
  document.getElementById("btn-lang").addEventListener("click", () => {
    state.lang = state.lang === "zh" ? "en" : "zh";
    saveUiPrefs();
    renderAll();
  });

  document.getElementById("btn-theme").addEventListener("click", () => {
    state.theme = state.theme === "light" ? "dark" : "light";
    saveUiPrefs();
    document.documentElement.setAttribute("data-theme", state.theme);
  });

  // Recommendation toggle
  document.getElementById("toggle-rec-audited-only").addEventListener("change", (e) => {
    state.recAuditedOnly = e.target.checked;
    renderAll();
  });

  // Direction pills
  document.getElementById("direction-pills").addEventListener("click", (e) => {
    const btn = e.target.closest(".dir-pill");
    if (!btn) return;
    state.filters.category = btn.getAttribute("data-cat");
    state.page = 1;
    renderAll();
  });

  // Weight sliders & presets
  const syncSliders = () => {
    document.getElementById("slider-llm").value = String(state.weights.llm);
    document.getElementById("slider-human").value = String(state.weights.human);
    document.getElementById("slider-cit").value = String(state.weights.cit);
  };

  document.getElementById("weight-presets").addEventListener("click", (e) => {
    const btn = e.target.closest(".preset-btn");
    if (!btn) return;
    const p = btn.getAttribute("data-preset");
    state.activePreset = p;
    state.weights = { ...WEIGHT_PRESETS[p] };
    syncSliders();
    document.querySelectorAll(".preset-btn").forEach(b => b.classList.toggle("active", b === btn));
    renderAll();
  });

  ["llm", "human", "cit"].forEach(k => {
    document.getElementById(`slider-${k}`).addEventListener("input", (e) => {
      state.weights[k] = Number(e.target.value);
      state.activePreset = null;
      document.querySelectorAll(".preset-btn").forEach(b => b.classList.remove("active"));
      renderAll();
    });
  });

  // Search
  const searchInput = document.getElementById("search-input");
  const clearBtn = document.getElementById("btn-clear-search");
  searchInput.addEventListener("input", (e) => {
    state.filters.search = e.target.value;
    clearBtn.classList.toggle("hidden", !state.filters.search);
    state.page = 1;
    renderAll();
  });
  clearBtn.addEventListener("click", () => {
    searchInput.value = "";
    state.filters.search = "";
    clearBtn.classList.add("hidden");
    state.page = 1;
    renderAll();
  });

  // Sort pills & Table header sort
  const applySort = (key) => {
    if (state.sortBy === key) {
      state.sortDir = state.sortDir === "desc" ? "asc" : "desc";
    } else {
      state.sortBy = key;
      state.sortDir = "desc";
    }
    state.page = 1;
    renderAll();
  };
  document.getElementById("sort-pills").addEventListener("click", (e) => {
    const btn = e.target.closest(".sort-pill");
    if (btn) applySort(btn.getAttribute("data-sort"));
  });
  document.querySelector("#leaderboard-table thead").addEventListener("click", (e) => {
    const th = e.target.closest("th.sortable");
    if (th) applySort(th.getAttribute("data-sort"));
  });

  // Select filters
  const bindSelect = (id, key) => {
    document.getElementById(id).addEventListener("change", (e) => {
      state.filters[key] = e.target.value;
      state.page = 1;
      renderAll();
    });
  };
  bindSelect("filter-audit", "audit");
  bindSelect("filter-tier", "tier");
  bindSelect("filter-imaging", "imaging");
  bindSelect("filter-year", "year");

  document.getElementById("btn-reset-filters").addEventListener("click", () => {
    state.filters = { category: "ALL", search: "", audit: "all", tier: "all", imaging: "all", year: "all" };
    searchInput.value = "";
    clearBtn.classList.add("hidden");
    ["filter-audit", "filter-tier", "filter-imaging", "filter-year"].forEach(id => {
      document.getElementById(id).value = "all";
    });
    state.page = 1;
    renderAll();
  });

  // Page size & pagination
  document.getElementById("page-size").addEventListener("change", (e) => {
    state.pageSize = Number(e.target.value);
    state.page = 1;
    renderAll();
  });
  document.getElementById("pagination").addEventListener("click", (e) => {
    const btn = e.target.closest(".page-btn");
    if (!btn || btn.disabled) return;
    state.page = Number(btn.getAttribute("data-page"));
    renderAll();
    document.getElementById("leaderboard-table").scrollIntoView({ behavior: "smooth", block: "start" });
  });

  // Delegated actions across Recommendations, Table, Dock & Analytics
  document.body.addEventListener("click", (e) => {
    const openEl = e.target.closest("[data-open-bib]");
    if (openEl) {
      openDrawer(openEl.getAttribute("data-open-bib"));
      return;
    }
    const rateEl = e.target.closest("[data-rate-bib]");
    if (rateEl) {
      openRatePage(rateEl.getAttribute("data-rate-bib"));
      return;
    }
    const cmpEl = e.target.closest("[data-toggle-cmp]");
    if (cmpEl) {
      const bib = cmpEl.getAttribute("data-toggle-cmp");
      const idx = state.compareSet.indexOf(bib);
      if (idx >= 0) {
        state.compareSet.splice(idx, 1);
      } else {
        if (state.compareSet.length >= 3) {
          showToast(state.lang === "zh" ? "最多同时对比 3 个 Benchmark" : "You can compare up to 3 benchmarks at once");
          if (cmpEl.type === "checkbox") cmpEl.checked = false;
          return;
        }
        state.compareSet.push(bib);
      }
      renderAll();
      return;
    }
    const jumpCat = e.target.closest("[data-jump-cat]");
    if (jumpCat) {
      state.filters.category = jumpCat.getAttribute("data-jump-cat");
      state.view = "leaderboard";
      state.page = 1;
      document.querySelectorAll(".nav-tab").forEach(b => b.classList.toggle("active", b.getAttribute("data-view") === "leaderboard"));
      document.querySelectorAll(".view-section").forEach(sec => sec.classList.toggle("active", sec.id === "view-leaderboard"));
      renderAll();
    }
  });

  // Drawer close
  document.getElementById("btn-close-drawer").addEventListener("click", closeDrawer);
  document.getElementById("detail-backdrop").addEventListener("click", (e) => {
    if (e.target.id === "detail-backdrop") closeDrawer();
  });

  // Compare modal controls
  document.getElementById("btn-open-compare").addEventListener("click", openCompareModal);
  document.getElementById("btn-clear-compare").addEventListener("click", () => {
    state.compareSet = [];
    renderAll();
  });
  document.getElementById("btn-close-compare").addEventListener("click", closeCompareModal);
  document.getElementById("compare-backdrop").addEventListener("click", (e) => {
    if (e.target.id === "compare-backdrop") closeCompareModal();
  });

  // Submit modal controls
  document.getElementById("btn-open-submit").addEventListener("click", () => openSubmitModal());
  document.getElementById("btn-close-submit").addEventListener("click", closeSubmitModal);
  document.getElementById("submit-backdrop").addEventListener("click", (e) => {
    if (e.target.id === "submit-backdrop") closeSubmitModal();
  });
  let scoreNext = true;   // false: "Save, score later"
  document.getElementById("btn-submit-later").addEventListener("click", () => {
    scoreNext = false;
    document.getElementById("submit-form").requestSubmit();
    scoreNext = true;
  });

  document.getElementById("btn-verify-doi")?.addEventListener("click", async () => {
    const isZh = state.lang === "zh";
    const doiInput = document.getElementById("sub-doi");
    const banner = document.getElementById("doi-verify-banner");
    const btn = document.getElementById("btn-verify-doi");
    const rawVal = doiInput.value.trim();
    const draftTitle = document.getElementById("sub-title").value.trim();
    const draftName = document.getElementById("sub-name").value.trim();

    if (!rawVal) {
      banner.className = "verify-banner warn";
      banner.textContent = isZh ? "请输入 DOI（如 10.1038/...）或 arXiv 编号/链接（如 2503.10694）。" : "Please enter a DOI or arXiv ID/URL.";
      return;
    }

    btn.disabled = true;
    btn.textContent = isZh ? "核验中…" : "Verifying…";
    const existingAll = existingPapers();
    const result = await verifyPaperIdentifier(rawVal, existingAll, draftTitle, draftName);
    btn.disabled = false;
    btn.textContent = t("btnVerifyDoi");

    if (result.duplicate) {
      state.submitVerifyState = { doiVerified: Boolean(result.ok), doiMeta: result.metadata || {}, duplicate: result.duplicate };
      showDuplicate(result.duplicate);
      return;
    }

    if (result.ok && result.metadata) {
      const m = result.metadata;
      state.submitVerifyState = { doiVerified: true, doiMeta: m, duplicate: null };
      if (m.canonicalDoi) doiInput.value = m.canonicalDoi;
      const titleInp = document.getElementById("sub-title");
      const venueInp = document.getElementById("sub-venue");
      const yearInp = document.getElementById("sub-year");
      const citInp = document.getElementById("sub-citations");
      if (m.title && !titleInp.value.trim()) titleInp.value = m.title;
      if (m.venue && !venueInp.value.trim()) venueInp.value = m.venue;
      if (m.year) yearInp.value = String(m.year);
      if (typeof m.citations === "number") citInp.value = String(m.citations);
      if (beforeWindow(m)) return showTooEarly(m.published || m.year);

      banner.className = "verify-banner ok";
      banner.textContent = isZh
        ? `已通过 ${m.source} 核验并自动填充！引用量：${m.citations} · 年份：${m.year || "—"}`
        : `Verified via ${m.source} and autofilled (${m.citations} citations, ${m.year || "—"}).`;
    } else if (result.reason === "invalid_format") {
      state.submitVerifyState = { doiVerified: false, doiMeta: {}, duplicate: null };
      banner.className = "verify-banner warn";
      banner.textContent = isZh
        ? "未识别为标准 DOI 或 arXiv 编号；仍可手动填写，但管理员将标记为未核验来源。"
        : "Unrecognized DOI/arXiv format. Manual submission allowed, flagged as unverified for admin review.";
    } else {
      state.submitVerifyState = { doiVerified: false, doiMeta: {}, duplicate: null };
      banner.className = "verify-banner warn";
      banner.textContent = isZh
        ? "OpenAlex/Crossref 暂未收录该刚发布论文（可继续提交，审核队列将保留未核验标记）。"
        : "Not yet indexed in OpenAlex/Crossref (manual submission allowed; marked unverified in queue).";
    }
  });

  let submitting = false;
  document.getElementById("submit-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const rateNext = scoreNext;
    if (submitting) return;
    const isZh = state.lang === "zh";
    if (state.backendMode === "supabase" && !state.auth.user) {
      showToast(isZh ? "请先使用 GitHub 登录再提交 Benchmark" : "Please sign in with GitHub first");
      return;
    }

    const payload = buildSubmissionPayload();
    if (!payload.name || !payload.title) {
      showToast(isZh ? "请填写 Benchmark 名称与论文标题" : "Please enter Benchmark Name and Paper Title");
      return;
    }

    if (!payload.modalities.length) {
      showToast(isZh ? "请至少选一种模态" : "Choose at least one modality");
      document.querySelector("#sub-modalities input").focus();
      return;
    }

    if (payload.repo_url && !safeHttpUrl(payload.repo_url)) {
      showToast(isZh ? "仓库链接必须以 http:// 或 https:// 开头" : "Repository link must start with http:// or https://");
      return;
    }

    const editing = state.editing;
    const parsedId = parsePaperIdentifier(payload.doi);
    // The lookup result counts only while the DOI is the one that was checked
    const checked = state.submitVerifyState;
    const doiMeta = checked.doiVerified && checked.doiMeta.canonicalDoi === (parsedId.doi || payload.doi) ? checked.doiMeta
      : editing && editing.doi === (parsedId.doi || payload.doi) ? editing.doi_meta : {};
    if (beforeWindow(doiMeta, payload.year)) {
      showTooEarly(doiMeta.published || doiMeta.year || payload.year);
      document.getElementById("doi-verify-banner").scrollIntoView({ block: "center" });
      return;
    }

    // Automatic duplicate guard before writing, on fresh data: someone may have just added the same paper
    if (state.backendMode === "supabase") {
      submitting = true;
      await refreshSupabaseData();
      submitting = false;
    }
    const dup = findDuplicateInCatalog(existingPapers(), {
      doi: parsedId.doi || payload.doi,
      arxivId: parsedId.arxivId,
      title: payload.title,
      name: payload.name,
    });
    if (dup) {
      showDuplicate(dup);
      document.getElementById("doi-verify-banner").scrollIntoView({ block: "center" });
      showToast(isZh ? "检测到重复 Benchmark，请勿重复提交" : "Duplicate benchmark detected");
      return;
    }

    if (state.backendMode === "supabase") {
      submitting = true;
      try {
        if (editing) {
          await updateSubmission(editing.submission_id, { ...payload, submitted_by: document.getElementById("sub-author").value.trim(), doi: parsedId.doi || payload.doi, doi_meta: doiMeta });
          closeSubmitModal();
          await refreshSupabaseData();
          renderAll();
          showToast(editing.status === "rejected" && editing.is_mine ? (isZh ? "已保存，重新进入待审核" : "Saved and sent back for review") : (isZh ? "修改已保存" : "Changes saved"));
          return;
        }
        const saved = await createPendingSubmission(
          {
            ...payload,
            doi: parsedId.doi || payload.doi,
            doi_meta: doiMeta,
          },
          state.meta?.max_citations || 7472,
          state.meta?.max_cpm || 50
        );
        const typedName = document.getElementById("sub-author").value.trim();
        if (typedName) localStorage.setItem(NAME_KEY, JSON.stringify({ ...lastRater(), reviewer: typedName }));
        resetSubmitForm();
        if (rateNext) return openRatePage(saved.bibkey);
        closeSubmitModal();
        await refreshSupabaseData();
        renderAll();
        showToast(saved.status === "approved"
          ? (isZh ? `「${payload.name}」已显示在网站上。在“我的贡献”里可以打分或修改。` : `“${payload.name}” is now on the site. Rate or edit it under “My Contributions”.`)
          : (isZh ? `已保存「${payload.name}」，等待审核。在“我的贡献”里可以打分或修改。` : `“${payload.name}” is saved and waiting for review. Rate or edit it under “My Contributions”.`));
      } catch (err) {
        showToast(err.message || "Submission failed");
      } finally {
        submitting = false;
      }
      return;
    }

    let createdItem = {
      id: `community_${payload.year}_${Date.now()}`,
      bibkey: `community_${payload.year}_${payload.name.toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 12)}_${Date.now().toString().slice(-4)}`,
      first_posted: new Date().toISOString().slice(0, 10),
      cit_known: payload.citations > 0,
      cpm: payload.citations,
      language_component: true,
      tags: ["community_submitted"],
      audit_status: "community_pending",
      quotes: { resource: payload.task, test_rule: "", reference: "", result: "" },
      ...payload,
    };

    if (state.backendMode === "api") {
      try {
        const res = await fetch("/api/submit", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (data.ok && data.item) createdItem = data.item;
      } catch { /* fallback */ }
    } else {
      saveLocalFallback(createdItem);
    }

    state.submittedItems.unshift(createdItem);
    state.filters.category = createdItem.category;
    state.page = 1;
    closeSubmitModal();
    resetSubmitForm();
    renderAll();
    openDrawer(createdItem.bibkey, false);
    showToast(isZh ? `已成功添加「${createdItem.name}」并展示于“${catLabel(createdItem.category)}”方向！` : `Submitted "${createdItem.name}" to ${catLabel(createdItem.category)}!`);
  });

  // Escape key closes drawer/modals
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      closeDrawer();
      closeCompareModal();
      closeSubmitModal();
    }
  });
}

// ==================== Bootstrap ====================
function bindPreviewEvents() {
  document.getElementById("btn-export-bib")?.addEventListener("click", () => exportFiltered("bib"));
  document.getElementById("btn-export-csv")?.addEventListener("click", () => exportFiltered("csv"));
  document.getElementById("btn-cite-copy")?.addEventListener("click", () => {
    navigator.clipboard?.writeText(siteBibtex());
    showToast(state.lang === "zh" ? "已复制 BibTeX 到剪贴板" : "BibTeX copied to clipboard");
  });
  document.getElementById("btn-cite-download")?.addEventListener("click", () => {
    downloadText("medbench-atlas.bib", siteBibtex() + "\n", "application/x-bibtex;charset=utf-8");
  });
}

function saveUiPrefs() {
  sessionStorage.setItem(UI_KEY, JSON.stringify({ lang: state.lang, theme: state.theme }));
}

function loadUiPrefs() {
  try {
    const p = JSON.parse(sessionStorage.getItem(UI_KEY)) || {};
    if (p.lang === "zh" || p.lang === "en") state.lang = p.lang;
    if (p.theme === "light" || p.theme === "dark") state.theme = p.theme;
  } catch { /* keep the defaults */ }
  document.documentElement.setAttribute("data-theme", state.theme);
}

async function boot() {
  loadUiPrefs();
  applyI18n();
  try {
    await initData();
    bindEvents();
    bindPreviewEvents();
    renderAll();
    // Sign-in started on the rating page but GitHub sent the user back here
    const pendingRate = sessionStorage.getItem(RETURN_KEY);
    if (pendingRate) {
      sessionStorage.removeItem(RETURN_KEY);
      if (state.auth.user) return openRatePage(pendingRate);
    }
    const query = new URLSearchParams(window.location.search);
    if (query.has("submit")) {                 // index.html?submit=1, from the rating page
      window.history.replaceState({}, "", window.location.pathname);
      openSubmitModal();
    }
    if (query.get("view") === "mine") {        // index.html?view=mine, from the rating page
      window.history.replaceState({}, "", window.location.pathname);
      if (state.auth.user) showView("mine");
      renderAll();
    }
    const open = query.get("open");            // index.html?open=<bibkey>
    if (open) {
      window.history.replaceState({}, "", window.location.pathname);
      openDrawer(open);
    }
  } catch (err) {
    console.error("Failed to boot MedBench Atlas:", err);
    document.getElementById("leaderboard-tbody").innerHTML =
      `<tr><td colspan="8" style="padding:32px;text-align:center;color:var(--rose);">${state.lang === "zh" ? "数据加载失败，请刷新页面重试。" : "The data could not be loaded. Please refresh the page."}</td></tr>`;
  }
}

boot();
