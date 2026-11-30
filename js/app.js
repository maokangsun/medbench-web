import { DIRECTIONS, DOMAIN_META, DIM_RUBRIC, HIGHLIGHT_LABELS, UI_TEXT } from "./i18n.js";
import { computeHumanStats, normalizeWeights, computeTotalScore, buildRecommendationReasons, pickTopRecommendations } from "./scoring.js";
import { renderRadarSVG, renderYearlyTrendSVG, renderCategoryBarsHTML, renderQuadrantScatterSVG, renderDimensionHealthHTML } from "./charts.js";
import {
  isSupabaseConfigured,
  getSupabase,
  signInWithGitHub,
  signOut,
  loadAuthProfile,
  fetchAllReviews,
  upsertReview,
  deleteReviewById,
  fetchSubmissions,
  createPendingSubmission,
  moderateSubmission,
  deleteSubmissionById,
} from "./supabase-client.js";
import { verifyPaperIdentifier, findDuplicateInCatalog, parsePaperIdentifier } from "./verifier.js";

const LOCAL_STORAGE_KEY = "medbench_atlas_community_v1";

const WEIGHT_PRESETS = {
  balanced:  { llm: 45, human: 35, cit: 20 },
  rigor:     { llm: 65, human: 25, cit: 10 },
  community: { llm: 25, human: 60, cit: 15 },
  impact:    { llm: 25, human: 20, cit: 55 },
};

const state = {
  lang: "zh",
  theme: "light",
  view: "leaderboard",
  backendMode: "static", // "supabase" | "api" | "static"
  meta: null,
  baseItems: [],
  audits: {},
  reviewsByBib: {},      // { bibkey: Review[] }
  submittedItems: [],    // Publicly visible approved / local benchmarks
  allSubmissions: [],    // All submissions visible to current user/admin in Supabase mode
  modFilter: "pending",  // "pending" | "approved" | "rejected" | "all"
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
    role: "all",
    llmEval: "all",
    year: "all",
    openOnly: false,
  },
  sortBy: "total",
  sortDir: "desc",
  page: 1,
  pageSize: 25,
  compareSet: [],        // up to 3 bibkeys
  activeDrawerBib: null,
};

// ==================== Helpers ====================
function esc(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function t(key) {
  return (UI_TEXT[state.lang] && UI_TEXT[state.lang][key]) || UI_TEXT.zh[key] || key;
}

function catLabel(catKey) {
  const d = DIRECTIONS.find(x => x.key === catKey);
  if (!d) return catKey;
  return state.lang === "zh" ? d.zh : d.en;
}

function showToast(msg) {
  const host = document.getElementById("toast-container");
  const el = document.createElement("div");
  el.className = "toast";
  el.textContent = msg;
  host.appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

function formatInt(n) {
  return Number(n || 0).toLocaleString("en-US");
}

// Only http(s) links are rendered, so user-supplied javascript:/data: URLs never become clickable.
function safeHttpUrl(raw) {
  try {
    const u = new URL(String(raw || "").trim());
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : "";
  } catch {
    return "";
  }
}

function doiToUrl(doi) {
  if (!doi) return "";
  if (doi.startsWith("http://") || doi.startsWith("https://")) return doi;
  if (doi.toLowerCase().startsWith("10.48550/arxiv.")) {
    return "https://arxiv.org/abs/" + doi.slice(15);
  }
  return "https://doi.org/" + doi;
}

function tierBadgeHTML(tier) {
  return `<span class="pill">${esc(tierLabel(tier))}</span>`;
}

function tierLabel(tier) {
  const labels = {
    peer_reviewed: ["同行评审", "Peer-reviewed"],
    high_cited_preprint: ["高引预印本", "High-cited preprint"],
    published_other_high_cited: ["其他高引发表", "Other high-cited"],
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
  if (status === "v1.5") return `<span class="pill pill-teal">${isZh ? "v1.5 审计" : "Audit v1.5"}</span>`;
  if (status === "v1.4") return `<span class="pill pill-teal">${isZh ? "v1.4 审计" : "Audit v1.4"}</span>`;
  if (status === "pilot_v0.8") return `<span class="pill pill-indigo">${isZh ? "v0.8 试点" : "Pilot v0.8"}</span>`;
  if (status === "self_audited") return `<span class="pill">${isZh ? "投稿者自评" : "Self-reported"}</span>`;
  if (status === "community_pending") return `<span class="pill">${isZh ? "未审计" : "Not audited"}</span>`;
  return `<span class="pill">${isZh ? "仅筛选" : "Screened"}</span>`;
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

// ==================== Data Loading & Persistence ====================
async function refreshSupabaseData() {
  const [authRes, reviewsRes, subsRes] = await Promise.allSettled([
    loadAuthProfile(),
    fetchAllReviews(),
    fetchSubmissions(state.meta?.max_citations || 7472, state.meta?.max_cpm || 50),
  ]);
  const errors = [];
  if (authRes.status === "fulfilled") state.auth = authRes.value;
  else errors.push(authRes.reason);
  // On failure keep whatever was loaded before instead of blanking it.
  if (reviewsRes.status === "fulfilled") state.reviewsByBib = reviewsRes.value;
  else errors.push(reviewsRes.reason);
  if (subsRes.status === "fulfilled") {
    state.allSubmissions = subsRes.value;
    state.submittedItems = subsRes.value.filter(s => s.status === "approved");
  } else {
    errors.push(subsRes.reason);
  }
  for (const err of errors) console.error("Supabase read failed:", err);
  state.cloudReadError = errors.map(e => e?.message || String(e)).join(" | ");
}

async function initData() {
  const [catRes, audRes] = await Promise.all([
    fetch("./data/catalog.json"),
    fetch("./data/audits.json"),
  ]);
  const catData = await catRes.json();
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
      setTimeout(() => showToast(`GitHub 登录未完成：${oauthErr}（请重新点右上角 GitHub 登录）`), 300);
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
            state.reviewsByBib = apiData.reviews || {};
            state.submittedItems = (apiData.submitted || []).map(withoutSelfReportedScores);
          }
        }
      } catch {
        state.backendMode = "static";
      }
    }

    if (state.backendMode !== "api") {
      const savedRaw = localStorage.getItem(LOCAL_STORAGE_KEY);
      const saved = savedRaw ? JSON.parse(savedRaw) : { reviews: {}, submitted: [] };
      state.reviewsByBib = saved.reviews || {};
      state.submittedItems = (saved.submitted || []).map(withoutSelfReportedScores);
    }
  }
}

// Community items saved by older versions carried the submitter's self-score as llm_score.
function withoutSelfReportedScores(item) {
  const hasSelf = Object.keys(item.self_audit_dimensions || {}).length > 0;
  return {
    ...item,
    audit_status: hasSelf ? "self_audited" : "community_pending",
    llm_score: null,
    domain_scores: null,
    n_scored_dims: 0,
    highlights: [],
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
    [m.distinct_benchmarks, isZh ? "基准" : "benchmarks"],
    [(m.audited_v15_count || 0) + (m.audited_pilot_count || 0), isZh ? "已审计" : "audited"],
  ].map(([n, label]) => `<div><dt>${label}</dt><dd>${formatInt(n)}</dd></div>`).join("");
}

function saveLocalFallback(newReviewBib, newReview, newSubmission) {
  const savedRaw = localStorage.getItem(LOCAL_STORAGE_KEY);
  const saved = savedRaw ? JSON.parse(savedRaw) : { reviews: {}, submitted: [] };
  if (newReviewBib && newReview) {
    saved.reviews[newReviewBib] = [newReview, ...(saved.reviews[newReviewBib] || [])];
  }
  if (newSubmission) {
    saved.submitted = [newSubmission, ...(saved.submitted || [])];
  }
  localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(saved));
}

// ==================== Enriched Dataset ====================
function getAllItemsEnriched() {
  const normW = normalizeWeights(state.weights);
  const all = [...state.submittedItems, ...state.baseItems];
  return all.map(item => {
    const human = computeHumanStats(state.reviewsByBib[item.bibkey]);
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
    if (f.audit === "v15" && !(item.audit_status === "v1.5" || item.audit_status === "v1.4")) return false;
    if (f.audit === "rated" && item._human.count === 0) return false;
    if (f.audit === "community" && item.tier !== "community_submitted") return false;
    if (f.tier !== "all" && item.tier !== f.tier) return false;
    if (f.role !== "all" && item.role !== f.role) return false;
    if (f.llmEval === "yes" && !item.llm_evaluated) return false;
    if (f.llmEval === "no" && item.llm_evaluated) return false;
    if (f.year !== "all" && String(item.year) !== f.year) return false;
    if (f.openOnly && !(item.items_released || item.data_access === "public" || item.data_access === "registered")) return false;
    if (q) {
      const hay = `${item.name} ${item.title} ${item.venue} ${item.bibkey} ${item.task} ${item.category} ${(item.modalities || []).join(" ")}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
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
        case "year":      return x.year ?? 0;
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
  document.querySelectorAll("[data-i18n]").forEach(el => {
    const k = el.getAttribute("data-i18n");
    if (UI_TEXT[state.lang][k]) el.textContent = UI_TEXT[state.lang][k];
  });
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
  const totalPapers = allEnriched.length;
  const auditedCount = allEnriched.filter(x => x.llm_score !== null).length;
  const v15Count = allEnriched.filter(x => x.audit_status === "v1.5" || x.audit_status === "v1.4").length;
  const totalReviews = allEnriched.reduce((acc, x) => acc + x._human.count, 0);
  const ratedBenchmarks = allEnriched.filter(x => x._human.count > 0).length;
  const peerCount = allEnriched.filter(x => x.tier === "peer_reviewed").length;

  const isZh = state.lang === "zh";
  document.getElementById("kpi-grid").innerHTML = `
    <div class="kpi-box">
      <div class="kpi-label">${isZh ? "纳入医学基准论文" : "Cataloged Benchmarks"}</div>
      <div class="kpi-value">${formatInt(totalPapers)}</div>
      <div class="kpi-meta">${formatInt(peerCount)} ${isZh ? "同行评审 · 9 医学方向" : "peer-reviewed · 9 directions"}</div>
    </div>
    <div class="kpi-box">
      <div class="kpi-label">${isZh ? "已完成 LLM 证据审计" : "LLM Audited Records"}</div>
      <div class="kpi-value">${formatInt(auditedCount)}</div>
      <div class="kpi-meta">${v15Count} v1.4/1.5 + ${auditedCount - v15Count} ${isZh ? "试点" : "pilot"}</div>
    </div>
    <div class="kpi-box">
      <div class="kpi-label">${isZh ? "有引用数据" : "Citation Coverage"}</div>
      <div class="kpi-value">${formatInt(state.meta?.citations_matched || 0)}</div>
      <div class="kpi-meta">OpenAlex + Semantic Scholar</div>
    </div>
    <div class="kpi-box">
      <div class="kpi-label">${isZh ? "人工评分" : "Community Ratings"}</div>
      <div class="kpi-value">${state.cloudReadError ? "—" : formatInt(totalReviews)}</div>
      <div class="kpi-meta">${state.cloudReadError ? (isZh ? "云端评分读取失败，请稍后刷新" : "Ratings could not be loaded") : isZh ? `覆盖 ${ratedBenchmarks} 个基准` : `Across ${ratedBenchmarks} benchmarks`}</div>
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
  document.getElementById("rec-subtitle").textContent = isZh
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
        <div class="rec-reasons">
          ${reasons.map(r => `<span class="reason-tag ${r.positive ? "" : "neutral"}">${esc(r.text)}</span>`).join("")}
        </div>
        <div class="rec-card-actions">
          <button class="btn btn-xs btn-secondary" data-open-bib="${esc(item.bibkey)}">${isZh ? "审计详情" : "Audit Card"}</button>
          <button class="btn btn-xs btn-ghost" data-rate-bib="${esc(item.bibkey)}">${isZh ? "打分" : "Rate"}</button>
          <button class="btn btn-xs btn-ghost" data-toggle-cmp="${esc(item.bibkey)}">${inCmp ? (isZh ? "已对比" : "Added") : (isZh ? "+ 对比" : "+ Compare")}</button>
        </div>
      </article>
    `;
  }).join("");
}

function renderWeightFormula() {
  const norm = normalizeWeights(state.weights);
  document.getElementById("val-w-llm").textContent = `${norm.pct.llm}%`;
  document.getElementById("val-w-human").textContent = `${norm.pct.human}%`;
  document.getElementById("val-w-cit").textContent = `${norm.pct.cit}%`;
  document.getElementById("formula-preview").textContent =
    state.lang === "zh"
      ? `${norm.pct.llm}% LLM 审计 + ${norm.pct.human}% 人工评分 + ${norm.pct.cit}% 引用`
      : `${norm.pct.llm}% LLM audit + ${norm.pct.human}% human + ${norm.pct.cit}% citations`;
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
    tbody.innerHTML = `<tr class="is-empty"><td colspan="8" style="text-align:center;padding:42px;color:var(--ink-muted);">${isZh ? "没有找到匹配的医学 Benchmark，请调整搜索关键词或筛选器。" : "No matching benchmarks found."}</td></tr>`;
    document.getElementById("pagination").innerHTML = "";
    return;
  }

  tbody.innerHTML = slice.map((item, idx) => {
    const rank = start + idx + 1;
    const checked = state.compareSet.includes(item.bibkey) ? "checked" : "";
    const domDots = item.domain_scores
      ? `<div class="domain-dots">${DOMAIN_META.map(dm => {
          const v = item.domain_scores[dm.code];
          const cls = domainClass(v);
          const title = `${dm.code} (${isZh ? dm.zh : dm.en}): ${v ?? "NA"}`;
          return `<span class="domain-dot ${cls}" title="${esc(title)}">${dm.code}</span>`;
        }).join("")}</div>`
      : item.tier === "community_submitted"
      ? `<div class="partial-tag">${isZh ? "社区投稿，尚未筛选" : "Community submission, not screened"}</div>`
      : `<div class="partial-tag">${isZh ? "已通过全文筛选" : "Passed full-text screening"}</div>`;

    const llmCell = item.llm_score !== null
      ? `
        <div class="score-stack">
          <div class="score-row-top">
            <span class="score-val teal">${item.llm_score.toFixed(1)}</span>
            <span class="partial-tag">${esc(item.audit_status.replace("pilot_", ""))}</span>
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
            <span class="score-val indigo">${item._human.score.toFixed(1)}</span>
            <span class="partial-tag">${item._human.count} ${isZh ? "人评" : "votes"}</span>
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
      <tr>
        <td class="col-cmp" data-label="${isZh ? "加入对比" : "Compare"}">
          <input type="checkbox" data-toggle-cmp="${esc(item.bibkey)}" ${checked} aria-label="Compare ${esc(item.name)}" />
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
            catLabel(item.category),
            item.llm_evaluated ? (isZh ? "评测 LLM" : "LLM-evaluated") : "",
          ].filter(Boolean).map(esc).join(" · ")}</div>
        </td>
        <td class="col-cit" data-label="${t("thCitations")}" title="${isZh ? "引用影响力指数" : "Citation impact index"}: ${item.citation_score}">
          <div class="cit-main">${formatInt(item.citations)}</div>
          <div class="cit-sub">${Number(item.cpm || 0).toFixed(1)}${isZh ? "/月" : "/mo"}</div>
        </td>
        <td class="col-llm" data-label="${t("sortLLM")}">${llmCell}</td>
        <td class="col-human" data-label="${t("thHuman")}">${humanCell}</td>
        <td class="col-total" data-label="${t("thTotal")}">
          <div class="score-stack">
            <div class="score-row-top">
              <span class="total-badge">${item._total.toFixed(1)}</span>
              ${covLabel ? `<span class="partial-tag">${covLabel}</span>` : ""}
            </div>
            <div class="micro-bar"><div class="micro-bar-fill ${item._coverage === "catalog_only" ? "fill-muted" : "fill-total"}" style="width:${Math.min(100, item._total)}%"></div></div>
          </div>
        </td>
        <td class="col-actions">
          <div class="row-actions">
            <button class="btn btn-xs btn-ghost" data-open-bib="${esc(item.bibkey)}">${isZh ? "详情" : "Audit"}</button>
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
    const label = it ? it.name.slice(0, 26) : bib;
    return `<span class="dock-chip">${esc(label)} <button type="button" data-toggle-cmp="${esc(bib)}" aria-label="Remove">×</button></span>`;
  }).join("");
}

function renderAnalytics(allEnriched) {
  if (!state.meta) return;
  document.getElementById("chart-yearly").innerHTML = renderYearlyTrendSVG(state.meta.by_year || {});
  document.getElementById("chart-categories").innerHTML = renderCategoryBarsHTML(state.meta.by_category || {}, state.lang);
  document.getElementById("chart-scatter").innerHTML = renderQuadrantScatterSVG(allEnriched, state.lang);
  const auditedCount = allEnriched.filter(x => typeof x.llm_score === "number").length;
  document.getElementById("scatter-count-tag").textContent = `n = ${auditedCount}`;
  document.getElementById("chart-dimensions").innerHTML = renderDimensionHealthHTML(state.meta.dim_distribution || {}, state.lang);
}

function renderMethodology() {
  const isZh = state.lang === "zh";
  const host = document.getElementById("rubric-grid");
  host.innerHTML = DOMAIN_META.map(dom => {
    const dims = DIM_RUBRIC.filter(d => d.domain === dom.code);
    return `
      <div class="rubric-domain-card">
        <div class="rubric-domain-head">
          <div>
            <strong class="mono" style="color:var(--accent);margin-right:8px;">${dom.code}</strong>
            <strong>${isZh ? dom.zh : dom.en}</strong>
            <span style="color:var(--ink-muted);margin-left:10px;font-size:12.5px;">${isZh ? dom.questionZh : dom.questionEn}</span>
          </div>
          <span class="pill">${dims.length} ${isZh ? "维度" : "Dims"}</span>
        </div>
        <div class="table-scroll">
          <table class="rubric-table">
            <thead>
              <tr>
                <th style="width:64px;">ID</th>
                <th style="width:170px;">${isZh ? "维度" : "Dimension"}</th>
                <th>0</th>
                <th>1</th>
                <th>2</th>
                <th style="width:140px;">NA</th>
              </tr>
            </thead>
            <tbody>
              ${dims.map(d => `
                <tr>
                  <td class="mono" style="font-weight:700;color:var(--accent);">${d.id}</td>
                  <td><strong>${esc(isZh ? d.zh : d.en)}</strong></td>
                  <td>${esc(d.s0)}</td>
                  <td>${esc(d.s1)}</td>
                  <td style="color:var(--emerald);font-weight:600;">${esc(d.s2)}</td>
                  <td style="color:var(--ink-muted);">${esc(d.na)}</td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }).join("");
}

function renderAll() {
  applyI18n();
  renderAuthUI();
  renderStoragePill();
  renderFooterStats();
  renderMySubmissionsBanner();
  const allEnriched = getAllItemsEnriched();
  renderKPIs(allEnriched);
  renderDirections(allEnriched);
  renderWeightFormula();

  const filtered = filterItems(allEnriched);
  renderRecommendations(filtered);
  const sorted = sortItems(filtered);
  renderTable(sorted);
  renderCompareDock(allEnriched);

  if (state.view === "analytics") renderAnalytics(allEnriched);
  if (state.view === "methodology") renderMethodology();
  if (state.view === "moderation") renderModerationView();

  if (state.activeDrawerBib) {
    const liveItem = allEnriched.find(x => x.bibkey === state.activeDrawerBib);
    if (liveItem) renderDrawerContent(liveItem, false);
  }
}

function renderAuthUI() {
  const slot = document.getElementById("auth-slot");
  const navMod = document.getElementById("nav-moderation");
  const pendingPill = document.getElementById("pending-count-pill");
  const isZh = state.lang === "zh";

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
    if (state.view === "moderation") {
      state.view = "leaderboard";
      document.querySelectorAll(".nav-tab").forEach(b => b.classList.toggle("active", b.getAttribute("data-view") === "leaderboard"));
      document.querySelectorAll(".view-section").forEach(sec => sec.classList.toggle("active", sec.id === "view-leaderboard"));
    }
  }

  if (!state.auth.user) {
    slot.innerHTML = `
      <button type="button" class="btn btn-xs btn-github" id="btn-github-login">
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
      await signInWithGitHub({ selectAccount: true });
    } catch (err) {
      showToast(err.message || "Switch account failed");
    }
  });
  document.getElementById("btn-github-logout")?.addEventListener("click", async () => {
    await signOut();
    state.auth = { user: null, profile: null, isAdmin: false };
    await refreshSupabaseData();
    renderAll();
    showToast(isZh ? "已退出当前站点登录（下次点击登录可选择其他 GitHub 账号）" : "Signed out (you can pick another GitHub account on next sign-in)");
  });
}

function renderMySubmissionsBanner() {
  const banner = document.getElementById("my-sub-banner");
  if (!banner) return;
  if (state.backendMode !== "supabase" || !state.auth.user) {
    banner.classList.add("hidden");
    return;
  }
  const mine = state.allSubmissions.filter(s => s.user_id === state.auth.user.id && s.status !== "approved");
  if (!mine.length) {
    banner.classList.add("hidden");
    return;
  }
  const isZh = state.lang === "zh";
  banner.classList.remove("hidden");
  banner.innerHTML = `
    <div>
      <strong>${isZh ? "我的投稿审核状态" : "My Submitted Benchmarks"}</strong>
      <div class="my-sub-list">
        ${mine.map(m => {
          const stBadge = m.status === "pending"
            ? `<span class="pill pill-amber">${isZh ? "待审核 Pending" : "Pending"}</span>`
            : `<span class="pill pill-rose">${isZh ? "未通过 Rejected" : "Rejected"}</span>`;
          const note = m.review_note ? ` — ${esc(m.review_note)}` : "";
          return `<span class="pill">${esc(m.name)} ${stBadge}${note}</span>`;
        }).join("")}
      </div>
    </div>
    ${state.auth.isAdmin ? `<button type="button" class="btn btn-xs btn-secondary" id="btn-jump-mod">${isZh ? "前往审核队列 →" : "Open Moderation →"}</button>` : ""}
  `;
  document.getElementById("btn-jump-mod")?.addEventListener("click", () => {
    state.view = "moderation";
    document.querySelectorAll(".nav-tab").forEach(b => b.classList.toggle("active", b.getAttribute("data-view") === "moderation"));
    document.querySelectorAll(".view-section").forEach(sec => sec.classList.toggle("active", sec.id === "view-moderation"));
    renderAll();
  });
}

function selfChecklistSummary(dims) {
  const vals = Object.values(dims || {});
  return vals.length ? { yes: vals.filter(v => v === 2).length, total: vals.length } : null;
}

function renderModerationView() {
  const host = document.getElementById("moderation-content");
  if (!host) return;
  const isZh = state.lang === "zh";

  if (state.backendMode !== "supabase" || !state.auth.isAdmin) {
    host.innerHTML = `<div class="chart-card"><p class="small-muted">${isZh ? "仅已验证的管理员 GitHub 账号可访问审核队列。" : "Admin GitHub authentication required."}</p></div>`;
    return;
  }

  const subs = state.allSubmissions;
  const cntPending = subs.filter(s => s.status === "pending").length;
  const cntApproved = subs.filter(s => s.status === "approved").length;
  const cntRejected = subs.filter(s => s.status === "rejected").length;
  const visible = state.modFilter === "all" ? subs : subs.filter(s => s.status === state.modFilter);

  host.innerHTML = `
    <div class="mod-summary-grid">
      <div class="kpi-box"><div class="kpi-label">${isZh ? "待审核 Pending" : "Pending"}</div><div class="kpi-value" style="color:var(--amber)">${cntPending}</div></div>
      <div class="kpi-box"><div class="kpi-label">${isZh ? "已通过上线 Approved" : "Approved"}</div><div class="kpi-value" style="color:var(--emerald)">${cntApproved}</div></div>
      <div class="kpi-box"><div class="kpi-label">${isZh ? "已拒绝 Rejected" : "Rejected"}</div><div class="kpi-value" style="color:var(--rose)">${cntRejected}</div></div>
      <div class="kpi-box"><div class="kpi-label">${isZh ? "总投稿数 Total" : "Total Submissions"}</div><div class="kpi-value">${subs.length}</div></div>
    </div>

    <div class="mod-filter-bar">
      ${[
        ["pending", isZh ? `待审核 (${cntPending})` : `Pending (${cntPending})`],
        ["approved", isZh ? `已通过 (${cntApproved})` : `Approved (${cntApproved})`],
        ["rejected", isZh ? `已拒绝 (${cntRejected})` : `Rejected (${cntRejected})`],
        ["all", isZh ? `全部 (${subs.length})` : `All (${subs.length})`],
      ].map(([k, lbl]) => `
        <button type="button" class="preset-btn ${state.modFilter === k ? "active" : ""}" data-mod-filter="${k}">${lbl}</button>
      `).join("")}
    </div>

    <div class="mod-list">
      ${visible.length ? visible.map(s => {
        const doiUrl = doiToUrl(s.doi);
        const stPill = s.status === "approved"
          ? `<span class="pill pill-emerald">Approved</span>`
          : s.status === "rejected"
          ? `<span class="pill pill-rose">Rejected</span>`
          : `<span class="pill pill-amber">Pending Review</span>`;
        const repoUrl = safeHttpUrl(s.repo_url);
        const selfRate = selfChecklistSummary(s.self_audit_dimensions);
        // doi_meta comes from the submitter's browser, so it is only a hint for the admin.
        const verifyPill = s.doi_meta?.source
          ? `<span class="pill pill-amber">${isZh ? `投稿者端查到（${esc(s.doi_meta.source)}），请点链接复核` : `Found by submitter (${esc(s.doi_meta.source)}), please re-check`}</span>`
          : `<span class="pill pill-amber">DOI Unverified</span>`;

        return `
          <article class="mod-card" data-sub-id="${esc(s.submission_id)}">
            <div class="mod-card-head">
              <div>
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                  <strong style="font-size:15.5px;">${esc(s.name)}</strong>
                  ${stPill}
                  ${verifyPill}
                  <span class="pill">${esc(catLabel(s.category))}</span>
                  ${selfRate ? `<span class="pill">${isZh ? `投稿者自评 ${selfRate.yes}/${selfRate.total} 项` : `Self-checklist ${selfRate.yes}/${selfRate.total}`}</span>` : ""}
                </div>
                <div style="font-size:13px;color:var(--ink-secondary);margin-top:4px;">${esc(s.title)}</div>
                <div style="font-size:12px;color:var(--ink-muted);margin-top:4px;display:flex;gap:10px;flex-wrap:wrap;">
                  <span>${esc(s.venue)} (${s.year})</span>
                  <span>· @${esc(s.submitter_github || "unknown")}</span>
                  <span>· ${esc(s.created_at?.slice(0, 10) || "")}</span>
                  ${doiUrl ? `<span>· <a href="${esc(doiUrl)}" target="_blank" rel="noopener">DOI/arXiv ↗</a></span>` : ""}
                  ${repoUrl ? `<span>· <a href="${esc(repoUrl)}" target="_blank" rel="noopener">Repo ↗</a></span>` : ""}
                </div>
              </div>
              <div class="mono" style="font-size:12px;color:var(--ink-muted);">${s.citations} citations ${isZh ? "（投稿者填写）" : "(self-reported)"}</div>
            </div>
            <p style="margin:0;font-size:12.5px;color:var(--ink-secondary);background:var(--bg-subtle);padding:8px 11px;border-radius:7px;">${esc(s.task || "—")}</p>
            <div class="mod-card-actions">
              <input type="text" class="mod-note-input" placeholder="${isZh ? "审核备注（可选，拒绝时建议写明原因）" : "Review note (optional)"}" value="${esc(s.review_note || "")}" />
              ${s.status !== "approved" ? `<button type="button" class="btn btn-xs btn-primary" data-mod-action="approved" data-id="${esc(s.submission_id)}">${isZh ? "通过并上线" : "Approve"}</button>` : ""}
              ${s.status !== "rejected" ? `<button type="button" class="btn btn-xs btn-secondary" data-mod-action="rejected" data-id="${esc(s.submission_id)}">${isZh ? "拒绝" : "Reject"}</button>` : ""}
              <button type="button" class="btn btn-xs btn-ghost" style="color:var(--rose);" data-mod-action="delete" data-id="${esc(s.submission_id)}">${isZh ? "删除" : "Delete"}</button>
            </div>
          </article>
        `;
      }).join("") : `<div class="chart-card"><p class="small-muted">${isZh ? "当前队列暂无投稿记录。" : "No submissions in this queue."}</p></div>`}
    </div>
  `;

  host.querySelectorAll("[data-mod-filter]").forEach(btn => {
    btn.addEventListener("click", () => {
      state.modFilter = btn.getAttribute("data-mod-filter");
      renderModerationView();
    });
  });

  host.querySelectorAll("[data-mod-action]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const action = btn.getAttribute("data-mod-action");
      const id = btn.getAttribute("data-id");
      const card = btn.closest(".mod-card");
      const note = card?.querySelector(".mod-note-input")?.value?.trim() || "";
      btn.disabled = true;
      try {
        if (action === "delete") {
          await deleteSubmissionById(id);
          showToast(isZh ? "已删除投稿记录" : "Submission deleted");
        } else {
          await moderateSubmission(id, action, note);
          showToast(action === "approved" ? (isZh ? "已通过审核并发布到排行榜！" : "Approved and published!") : (isZh ? "已拒绝该投稿" : "Submission rejected"));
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

// ==================== Detail Drawer & Live Rating ====================
function openDrawer(bibkey, scrollToRating = false) {
  const allEnriched = getAllItemsEnriched();
  const item = allEnriched.find(x => x.bibkey === bibkey);
  if (!item) return;
  state.activeDrawerBib = bibkey;
  renderDrawerContent(item, scrollToRating);
  document.getElementById("detail-backdrop").classList.remove("hidden");
  document.body.style.overflow = "hidden";
}

function closeDrawer() {
  state.activeDrawerBib = null;
  document.getElementById("detail-backdrop").classList.add("hidden");
  document.body.style.overflow = "";
}

function renderDrawerContent(item, scrollToRating) {
  const isZh = state.lang === "zh";
  const audit = state.audits[item.bibkey] || null;
  const doiUrl = doiToUrl(item.doi);

  document.getElementById("drawer-badges").innerHTML = `
    ${auditBadgeHTML(item.audit_status)}
    ${tierBadgeHTML(item.tier)}
    <span class="pill">${esc(catLabel(item.category))}</span>
    <span class="pill mono">${esc(item.bibkey)}</span>
  `;

  // Audit Section
  let auditSectionHTML = "";
  if (audit && audit.schema.startsWith("v1.")) {
    const radar = renderRadarSVG([{ label: item.name, scores: audit.domain_scores }], 210, state.lang);
    const domainBars = DOMAIN_META.map(dm => {
      const val = audit.domain_scores[dm.code];
      return `
        <div class="domain-bar-row">
          <div class="domain-bar-head">
            <span><strong class="mono">${dm.code}</strong> ${isZh ? dm.zh : dm.en}</span>
            <strong class="mono">${val !== null ? val.toFixed(1) : "NA"}</strong>
          </div>
          <div class="micro-bar"><div class="micro-bar-fill fill-teal" style="width:${val ?? 0}%"></div></div>
        </div>
      `;
    }).join("");

    const d = audit.descriptors || {};
    const kf = audit.key_facts || {};
    const overlapWarning = (d.generator_overlap === "same_model" || d.generator_overlap === "same_family" || d.judge_overlap === "same_model" || d.judge_overlap === "same_family")
      ? `<span class="pill pill-rose">Circularity Risk: Generator/Judge Overlap (${esc(d.generator_overlap)} / ${esc(d.judge_overlap)})</span>`
      : "";

    const evidenceRows = DIM_RUBRIC.map(dr => {
      const sc = audit.dimensions[dr.id];
      const q = audit.evidence[dr.id];
      const lbl = sc === 2 ? "2 · Full" : sc === 1 ? "1 · Part" : sc === 0 ? "0 · None" : "NA";
      return `
        <div class="evidence-row">
          <span class="score-pill ${scorePillClass(sc)}">${lbl}</span>
          <div><strong class="mono">${dr.id}</strong><br/><span style="color:var(--ink-muted);font-size:12px;">${esc(isZh ? dr.zh : dr.en)}</span></div>
          <p class="evidence-quote ${q ? "" : "empty"}">${q ? `“${esc(q)}”` : (sc === "NA" ? (isZh ? "该维度不适用" : "Not applicable") : (isZh ? "论文正文未报告相关证据" : "Not reported in paper text"))}</p>
        </div>
      `;
    }).join("");

    auditSectionHTML = `
      <div class="drawer-section">
        <h3 class="drawer-section-title">
          <span>${isZh ? `LLM 证据审计详情 (${audit.schema} · ${audit.n_scored_dims} 适用维度)` : `LLM Evidence Audit (${audit.schema} · ${audit.n_scored_dims} dims)`}</span>
          ${overlapWarning}
        </h3>
        <div class="radar-layout">
          <div>${radar}</div>
          <div class="domain-bars">${domainBars}</div>
        </div>
        <div class="facts-grid">
          <div class="fact-box"><div class="fact-box-label">${isZh ? "模态 & 输入构成" : "Modalities & Composition"}</div><div>${esc((d.modalities || []).join(", ") || "—")} (${esc(d.item_composition || "—")})</div></div>
          <div class="fact-box"><div class="fact-box-label">${isZh ? "任务 & 临床环节" : "Task & Clinical Stage"}</div><div>${esc((d.task_types || []).join(", ") || "—")} · ${esc((d.clinical_stage || []).join(", ") || "—")}</div></div>
          <div class="fact-box"><div class="fact-box-label">${isZh ? "规模 (总样本 / 测试集)" : "Scale (Total / Test Items)"}</div><div class="mono">${d.n_items ?? "—"} / ${d.n_test_items ?? "—"} ${d.n_centers ? `(${d.n_centers} centers)` : ""}</div></div>
          <div class="fact-box"><div class="fact-box-label">${isZh ? "参考标准 & 一致性" : "Reference & Agreement"}</div><div>${esc((kf.reference_sources || []).join(", ") || "—")} ${kf.agreement_value ? `· <strong>${esc(kf.agreement_value)}</strong>` : ""}</div></div>
          <div class="fact-box"><div class="fact-box-label">${isZh ? "评测划分 & 外部验证" : "Eval Split & External Val"}</div><div>${esc(kf.eval_design || "—")} (${esc(kf.split_unit || "—")}) · ${esc(kf.external_evaluation || "none")}</div></div>
          <div class="fact-box"><div class="fact-box-label">${isZh ? "最佳报道结果" : "Best Reported Result"}</div><div>${esc(d.best_result || "—")}</div></div>
        </div>
      </div>

      <div class="drawer-section">
        <h3 class="drawer-section-title">${isZh ? "21 维度逐项得分与论文原文引证" : "21-Dimension Scores & Verbatim Paper Quotes"}</h3>
        <div class="evidence-list">${evidenceRows}</div>
      </div>
    `;
  } else if (audit && audit.schema === "pilot_v0.8") {
    const kf = audit.key_facts || {};
    const dimPills = Object.entries(audit.dimensions).map(([k, v]) => `
      <span class="score-pill ${scorePillClass(v)}" style="margin:2px;">${esc(k)}=${esc(v)}</span>
    `).join("");
    auditSectionHTML = `
      <div class="drawer-section">
        <h3 class="drawer-section-title">${isZh ? "Pilot v0.8 真实人工裁定审计记录" : "Pilot v0.8 Adjudicated Ground-Truth Audit"}</h3>
        <p class="small-muted" style="margin-bottom:10px;">${isZh ? "该知名基准来自前期 10 篇 Pilot Ground-Truth 精标集，待下一轮统一重跑 v1.5 21 维度审计。" : "Audited in the adjudicated Pilot v0.8 ground-truth set; queued for unified v1.5 re-audit."}</p>
        <div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:12px;">${dimPills}</div>
        <div class="facts-grid">
          <div class="fact-box"><div class="fact-box-label">Gold Source</div><div>${esc((kf.reference_sources || []).join(", ") || "—")}</div></div>
          <div class="fact-box"><div class="fact-box-label">Clinicians / Verification</div><div class="mono">${kf.annotator_n ?? "—"} clinicians · ${kf.verification_fraction != null ? Math.round(kf.verification_fraction * 100) + "%" : "—"}</div></div>
        </div>
      </div>
    `;
  } else if (item.audit_status === "self_audited") {
    const dimPills = Object.entries(item.self_audit_dimensions || {}).map(([k, v]) =>
      `<span class="score-pill ${scorePillClass(v)}">${esc(k)}=${esc(v)}</span>`
    ).join(" ");
    auditSectionHTML = `
      <div class="drawer-section">
        <h3 class="drawer-section-title">${isZh ? "投稿者自评清单（未经核验，不计入任何分数）" : "Submitter's Own Checklist (unverified, not scored)"}</h3>
        <div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:10px;">${dimPills}</div>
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
        <h3 class="drawer-section-title">${isZh ? "全文入库四闭环核验引文 (待全量 v1.5 审计)" : "Full-Text Screening Evidence (Queued for Full v1.5 Audit)"}</h3>
        <div class="evidence-list">
          <div class="evidence-row"><span class="score-pill sp-2">Resource</span><div><strong>${isZh ? "提出基准" : "Proposed"}</strong></div><p class="evidence-quote">${esc(item.quotes?.resource || "—")}</p></div>
          <div class="evidence-row"><span class="score-pill sp-2">Test Rule</span><div><strong>${isZh ? "测试集规则" : "Test Split"}</strong></div><p class="evidence-quote">${esc(item.quotes?.test_rule || "—")}</p></div>
          <div class="evidence-row"><span class="score-pill sp-2">Reference</span><div><strong>${isZh ? "参考标准" : "Reference"}</strong></div><p class="evidence-quote">${esc(item.quotes?.reference || "—")}</p></div>
          <div class="evidence-row"><span class="score-pill sp-2">Result</span><div><strong>${isZh ? "评测结果" : "Result"}</strong></div><p class="evidence-quote">${esc(item.quotes?.result || "—")}</p></div>
        </div>
      </div>
    `;
  }

  // Reviews List
  const reviewsHTML = item._human.list.length
    ? item._human.list.map(r => {
        const canDelete = state.backendMode === "supabase" && state.auth.user && (state.auth.isAdmin || r.user_id === state.auth.user.id);
        return `
        <div class="review-card">
          <div class="review-head">
            <div>
              <span class="review-author">${esc(r.reviewer)}</span>
              ${r.github_username ? `<span class="mono" style="font-size:12px;color:var(--ink-muted);margin-left:4px;">@${esc(r.github_username)}</span>` : ""}
              <span class="pill" style="margin-left:6px;">${esc(r.role)}</span>
            </div>
            <div style="display:flex;align-items:center;gap:8px;">
              <span class="mono" style="font-weight:700;color:var(--second);">${r.overall.toFixed(1)} / 100 · <span style="color:var(--ink-muted);font-weight:400;">${esc(r.created_at)}</span></span>
              ${canDelete ? `<button type="button" class="btn-link" style="color:var(--rose);font-size:12px;padding:0;" data-del-review="${esc(r.id)}">${isZh ? "删除" : "Delete"}</button>` : ""}
            </div>
          </div>
          <div class="review-aspects">
            <span>${isZh ? "临床相关性" : "Clinical"} ${r.scores.clinical}/5</span>
            <span>${isZh ? "可信度" : "Trust"} ${r.scores.trust}/5</span>
            <span>${isZh ? "易用" : "Usability"} ${r.scores.usability}/5</span>
            <span>${isZh ? "区分度" : "Discrimination"} ${r.scores.discrimination}/5</span>
          </div>
          ${r.comment ? `<p class="review-comment">${esc(r.comment)}</p>` : ""}
        </div>
      `;
      }).join("")
    : `<p class="small-muted">${isZh ? "暂无人工评分，欢迎提交第一条临床或科研使用评价！" : "No human ratings yet. Be the first to rate this benchmark!"}</p>`;

  const needGithubForRate = state.backendMode === "supabase" && !state.auth.user;
  const existingMyReview = (state.backendMode === "supabase" && state.auth.user)
    ? item._human.list.find(r => r.user_id === state.auth.user.id)
    : null;
  const initScores = existingMyReview?.scores || { clinical: 4, trust: 4, usability: 4, discrimination: 4 };
  const initOverall = (20 * (initScores.clinical + initScores.trust + initScores.usability + initScores.discrimination) / 4).toFixed(1);
  const defaultReviewerName = existingMyReview?.reviewer
    || (state.auth.profile?.github_username ? `@${state.auth.profile.github_username}` : "");

  document.getElementById("drawer-body").innerHTML = `
    <div>
      <h2 class="drawer-title" id="drawer-title">${esc(item.name)}</h2>
      <p class="drawer-paper-title">${esc(item.title)}</p>
      <div class="drawer-links">
        <span>${esc(venueYear(item))}</span>
        ${doiUrl ? `<span>·</span><a href="${esc(doiUrl)}" target="_blank" rel="noopener">Paper / DOI ↗</a>` : ""}
        ${safeHttpUrl(item.repo_url) ? `<span>·</span><a href="${esc(safeHttpUrl(item.repo_url))}" target="_blank" rel="noopener">Dataset / Code ↗</a>` : ""}
        <span>·</span>
        <button type="button" class="btn-link" id="btn-copy-bib">Copy BibTeX</button>
      </div>
      ${item.task ? `<p style="margin:10px 0 0;font-size:13px;color:var(--ink-secondary);background:var(--bg-subtle);padding:9px 12px;border-radius:8px;"><strong>${isZh ? "核心任务：" : "Task: "}</strong>${esc(item.task)}</p>` : ""}
    </div>

    <div class="drawer-score-summary">
      <div class="summary-tile">
        <div class="summary-tile-label">${isZh ? "综合分" : "Total score"}</div>
        <div class="summary-tile-val">${item._total.toFixed(1)}</div>
        <div class="summary-tile-sub">${isZh ? "按当前权重实时计算" : "Live weighted"}</div>
      </div>
      <div class="summary-tile">
        <div class="summary-tile-label">${isZh ? "LLM 审计分" : "LLM audit"}</div>
        <div class="summary-tile-val" style="color:var(--accent)">${item.llm_score !== null ? item.llm_score.toFixed(1) : "—"}</div>
        <div class="summary-tile-sub">${item.llm_score !== null ? esc(item.audit_status) : (isZh ? "尚未审计" : "Not audited")}</div>
      </div>
      <div class="summary-tile">
        <div class="summary-tile-label">${isZh ? "人工评分" : "Human score"}</div>
        <div class="summary-tile-val" style="color:var(--second)">${item._human.score !== null ? item._human.score.toFixed(1) : "—"}</div>
        <div class="summary-tile-sub">${item._human.count} ${isZh ? "条评分" : "ratings"}</div>
      </div>
      <div class="summary-tile">
        <div class="summary-tile-label">${isZh ? "引用" : "Citations"}</div>
        <div class="summary-tile-val">${formatInt(item.citations)}</div>
        <div class="summary-tile-sub">${Number(item.cpm || 0).toFixed(1)}${isZh ? "/月 · 指数" : "/mo · index"} ${item.citation_score}</div>
      </div>
    </div>

    ${auditSectionHTML}

    <div class="drawer-section" id="drawer-rating-section">
      <h3 class="drawer-section-title">
        <span>${isZh ? "我要打分" : "Rate this benchmark"}</span>
        <span class="mono" style="color:var(--second);" id="rate-live-preview">${initOverall} / 100</span>
      </h3>
      ${needGithubForRate ? `
        <div class="auth-gate-box">
          <span>${isZh ? "为防止脚本刷分，请先使用 GitHub 一键登录后提交评分（每人每个基准保留 1 条可修改评分）。" : "Please sign in with GitHub to submit a rating (1 updatable vote per benchmark)."}</span>
          <button type="button" class="btn btn-xs btn-github" id="drawer-login-btn">${t("btnLoginGithub")}</button>
        </div>
      ` : ""}
      <form class="rate-form ${needGithubForRate ? "hidden" : ""}" id="drawer-rate-form" data-bibkey="${esc(item.bibkey)}">
        <div class="rate-sliders-grid">
          <div class="rate-slider-box">
            <div class="rate-slider-top"><span>${isZh ? "临床相关性" : "Clinical Relevance"}</span><span class="mono" id="rv-clinical">${initScores.clinical.toFixed(1)} / 5</span></div>
            <input type="range" name="clinical" min="1" max="5" step="0.5" value="${initScores.clinical}" />
          </div>
          <div class="rate-slider-box">
            <div class="rate-slider-top"><span>${isZh ? "标准答案可信度" : "Gold Standard Trust"}</span><span class="mono" id="rv-trust">${initScores.trust.toFixed(1)} / 5</span></div>
            <input type="range" name="trust" min="1" max="5" step="0.5" value="${initScores.trust}" />
          </div>
          <div class="rate-slider-box">
            <div class="rate-slider-top"><span>${isZh ? "易用与可复现" : "Usability & Repro"}</span><span class="mono" id="rv-usability">${initScores.usability.toFixed(1)} / 5</span></div>
            <input type="range" name="usability" min="1" max="5" step="0.5" value="${initScores.usability}" />
          </div>
          <div class="rate-slider-box">
            <div class="rate-slider-top"><span>${isZh ? "区分度与时效" : "Discrimination"}</span><span class="mono" id="rv-discrimination">${initScores.discrimination.toFixed(1)} / 5</span></div>
            <input type="range" name="discrimination" min="1" max="5" step="0.5" value="${initScores.discrimination}" />
          </div>
        </div>
        <div class="rate-identity-row">
          <input type="text" name="reviewer" class="input-ctrl" value="${esc(defaultReviewerName)}" placeholder="${isZh ? "署名或昵称（可选，如 Dr. Wang）" : "Your name (optional, e.g. Dr. Wang)"}" />
          <select name="role" class="input-ctrl">
            <option value="Clinician" ${existingMyReview?.role === "Clinician" ? "selected" : ""}>${isZh ? "临床医生 · Clinician" : "Clinician"}</option>
            <option value="Medical AI Researcher" ${!existingMyReview || existingMyReview?.role === "Medical AI Researcher" ? "selected" : ""}>${isZh ? "医学 AI 研究者 · Medical AI Researcher" : "Medical AI Researcher"}</option>
            <option value="AI Engineer" ${existingMyReview?.role === "AI Engineer" ? "selected" : ""}>${isZh ? "算法工程师 · AI Engineer" : "AI Engineer"}</option>
            <option value="Student / Learner" ${existingMyReview?.role === "Student / Learner" ? "selected" : ""}>${isZh ? "学生 · Student" : "Student / Learner"}</option>
          </select>
        </div>
        <textarea name="comment" rows="2" class="input-ctrl" placeholder="${isZh ? "简短评语（可选）：例如临床场景贴合度、数据获取难度、是否存在答案噪声或饱和..." : "Short review note (optional): clinical fidelity, label noise, saturation, usability..."}">${esc(existingMyReview?.comment || "")}</textarea>
        <div style="display:flex;justify-content:flex-end;">
          <button type="submit" class="btn btn-primary">${existingMyReview ? (isZh ? "更新我的评分" : "Update My Rating") : (isZh ? "提交人工评分并实时更新排名" : "Submit Rating & Update Rank")}</button>
        </div>
      </form>

      <div class="reviews-list">${reviewsHTML}</div>
    </div>
  `;

  document.getElementById("drawer-login-btn")?.addEventListener("click", async () => {
    try { await signInWithGitHub(); } catch (err) { showToast(err.message || "Login failed"); }
  });

  document.querySelectorAll("[data-del-review]").forEach(btn => {
    btn.addEventListener("click", async () => {
      const rid = btn.getAttribute("data-del-review");
      try {
        await deleteReviewById(rid);
        await refreshSupabaseData();
        renderAll();
        showToast(isZh ? "已删除该评分记录" : "Review deleted");
      } catch (err) {
        showToast(err.message || "Delete failed");
      }
    });
  });

  // Bind Copy BibTeX
  document.getElementById("btn-copy-bib")?.addEventListener("click", () => {
    const bibtex = `@article{${item.bibkey},\n  title={${item.title}},\n  journal={${item.venue}},\n  year={${item.year || 2026}},\n  doi={${item.doi || ""}}\n}`;
    navigator.clipboard?.writeText(bibtex);
    showToast(isZh ? "已复制 BibTeX 到剪贴板" : "BibTeX copied to clipboard");
  });

  // Bind live rating preview & submission
  const rateForm = document.getElementById("drawer-rate-form");
  const updateRatePreview = () => {
    const fd = new FormData(rateForm);
    const c = Number(fd.get("clinical")), tr = Number(fd.get("trust")), u = Number(fd.get("usability")), d = Number(fd.get("discrimination"));
    document.getElementById("rv-clinical").textContent = `${c.toFixed(1)} / 5`;
    document.getElementById("rv-trust").textContent = `${tr.toFixed(1)} / 5`;
    document.getElementById("rv-usability").textContent = `${u.toFixed(1)} / 5`;
    document.getElementById("rv-discrimination").textContent = `${d.toFixed(1)} / 5`;
    const ov = (20 * (c + tr + u + d) / 4).toFixed(1);
    document.getElementById("rate-live-preview").textContent = `${ov} / 100`;
  };
  rateForm.addEventListener("input", updateRatePreview);
  rateForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(rateForm);
    const payload = {
      bibkey: item.bibkey,
      reviewer: String(fd.get("reviewer") || "").trim() || (isZh ? "匿名评审" : "Anonymous"),
      role: String(fd.get("role") || "Medical AI Researcher"),
      comment: String(fd.get("comment") || "").trim(),
      scores: {
        clinical: Number(fd.get("clinical")),
        trust: Number(fd.get("trust")),
        usability: Number(fd.get("usability")),
        discrimination: Number(fd.get("discrimination")),
      },
    };
    let createdReview = {
      id: `local-${Date.now()}`,
      ...payload,
      overall: Math.round(20 * (payload.scores.clinical + payload.scores.trust + payload.scores.usability + payload.scores.discrimination) / 4 * 10) / 10,
      created_at: new Date().toISOString().slice(0, 10),
    };

    if (state.backendMode === "supabase") {
      try {
        await upsertReview(payload);
        await refreshSupabaseData();
        renderAll();
        showToast(isZh ? `已保存您的评分 (${createdReview.overall} 分)！` : `Rating saved (${createdReview.overall}/100)!`);
      } catch (err) {
        showToast(err.message || "Failed to save rating");
      }
      return;
    }

    if (state.backendMode === "api") {
      try {
        const res = await fetch("/api/rate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (data.ok && data.review) createdReview = data.review;
      } catch { /* fall back to local memory */ }
    } else {
      saveLocalFallback(item.bibkey, createdReview, null);
    }

    state.reviewsByBib[item.bibkey] = [createdReview, ...(state.reviewsByBib[item.bibkey] || [])];
    renderAll();
    showToast(isZh ? `评分已提交 (${createdReview.overall} 分)，综合排名已更新！` : `Rating submitted (${createdReview.overall}/100)! Leaderboard updated.`);
  });

  if (scrollToRating) {
    setTimeout(() => {
      document.getElementById("drawer-rating-section")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 60);
  }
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

  const radarSeries = selected.map((it, i) => ({
    label: it.name,
    scores: it.domain_scores || { CV: 0, DP: 0, RS: 0, EV: 0, TR: 0 },
    color: colors[i],
  }));

  const legendHTML = selected.map((it, i) => `
    <div style="display:flex;align-items:center;gap:8px;margin-bottom:6px;">
      <span style="width:12px;height:12px;border-radius:3px;background:${colors[i]};display:inline-block;"></span>
      <strong>${esc(it.name)}</strong>
      <span class="mono" style="margin-left:auto;color:var(--ink-muted);">Total ${it._total.toFixed(1)}</span>
    </div>
  `).join("");

  const rows = [
    [isZh ? "医学方向" : "Direction", it => esc(catLabel(it.category))],
    [isZh ? "期刊 / 会议 (年份)" : "Venue (Year)", it => esc(venueYear(it))],
    [isZh ? "综合分" : "Total Score", it => `<strong class="mono" style="font-size:15px;">${it._total.toFixed(1)}</strong>`],
    [isZh ? "LLM 审计分" : "LLM Audit Score", it => `<strong class="mono" style="color:var(--accent)">${it.llm_score !== null ? it.llm_score.toFixed(1) : (isZh ? "待审计" : "Pending")}</strong>`],
    [isZh ? "人工社区分" : "Human Score", it => `<strong class="mono" style="color:var(--second)">${it._human.score !== null ? `${it._human.score.toFixed(1)} (${it._human.count})` : (isZh ? "暂无" : "Unrated")}</strong>`],
    [isZh ? "引用（月均）" : "Citations (/mo)", it => `<strong class="mono">${formatInt(it.citations)}</strong> <span class="mono" style="color:var(--ink-muted)">(${it.cpm}/mo)</span>`],
    [isZh ? "数据获取" : "Data Access", it => esc(it.data_access || (it.items_released ? "public" : "not_stated"))],
    [isZh ? "涵盖模态" : "Modalities", it => esc((it.modalities || []).join(", ") || "—")],
    ...DOMAIN_META.map(dm => [
      `${dm.code} · ${isZh ? dm.zh : dm.en}`,
      it => {
        const v = it.domain_scores ? it.domain_scores[dm.code] : null;
        return typeof v === "number" ? `<span class="domain-dot ${domainClass(v)}" style="font-size:12px;padding:2px 8px;">${v.toFixed(1)}</span>` : `<span style="color:var(--ink-faint)">—</span>`;
      },
    ]),
  ];

  document.getElementById("compare-body").innerHTML = `
    <div class="compare-top-grid">
      <div>${renderRadarSVG(radarSeries, 240, state.lang)}</div>
      <div>
        <h4 style="margin:0 0 10px;">${isZh ? "5 域审计雷达叠加图 (CV · DP · RS · EV · TR)" : "5-Domain Audit Radar Overlay"}</h4>
        ${legendHTML}
        <p class="small-muted" style="margin-top:10px;">${isZh ? "提示：可优先挑选在 RS (参考标准) 与 EV (评测设计) 均衡突出的 2–3 个基准组合，兼顾高引老牌基线与高严谨新基准。" : "Tip: Pair 1 widely cited anchor with 1–2 benchmarks strong in RS (Reference Standard) & EV (Evaluation Design)."}</p>
      </div>
    </div>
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
function computeSelfAuditDraft() {
  const checkedDims = {};
  const boxes = document.querySelectorAll("#self-audit-grid input[type='checkbox']");
  boxes.forEach(b => {
    const dim = b.getAttribute("data-dim");
    checkedDims[dim] = b.checked ? 2 : 0;
  });
  const vals = Object.values(checkedDims);
  const overall = Math.round((100 * vals.reduce((a, b) => a + b, 0)) / (2 * vals.length) * 10) / 10;
  return { overall, checkedDims };
}

function updateSelfAuditPreview() {
  const { overall } = computeSelfAuditDraft();
  document.getElementById("self-audit-preview-score").textContent = `${overall.toFixed(1)} / 100`;
}

function setSubmitStep(step) {
  document.querySelectorAll(".form-tab").forEach(btn => btn.classList.toggle("active", btn.getAttribute("data-step") === String(step)));
  document.getElementById("submit-step-1").classList.toggle("active", step === 1);
  document.getElementById("submit-step-2").classList.toggle("active", step === 2);
  if (step === 2) {
    state.selfChecklistSeen = true;
    updateSelfAuditPreview();
  }
}

function openSubmitModal() {
  setSubmitStep(1);
  state.selfChecklistSeen = false;
  state.submitVerifyState = { doiVerified: false, doiMeta: {}, duplicate: null };
  const banner = document.getElementById("doi-verify-banner");
  if (banner) {
    banner.className = "verify-banner hidden";
    banner.textContent = "";
  }
  const authGate = document.getElementById("submit-auth-gate");
  const isZh = state.lang === "zh";
  const subTitleEl = document.querySelector("[data-i18n='submitModalSub']");
  if (state.backendMode === "supabase") {
    if (subTitleEl) {
      subTitleEl.textContent = isZh
        ? "为防垃圾信息，投稿将先进入「待审核队列」，管理员在审核通过后即公开展示于排行榜。"
        : "Submissions enter the moderation queue first and become public once approved by an admin.";
    }
    if (!state.auth.user) {
      authGate.classList.remove("hidden");
      authGate.innerHTML = `
        <span>${isZh ? "提交新 Benchmark 前请先使用 GitHub 登录（每 24 小时限提交 5 条，自动核验 DOI 防垃圾）。" : "Please sign in with GitHub before submitting a benchmark."}</span>
        <button type="button" class="btn btn-xs btn-github" id="submit-login-btn">${t("btnLoginGithub")}</button>
      `;
      document.getElementById("submit-login-btn")?.addEventListener("click", async () => {
        try { await signInWithGitHub(); } catch (err) { showToast(err.message || "Login failed"); }
      });
    } else {
      authGate.classList.add("hidden");
      const authorInp = document.getElementById("sub-author");
      if (authorInp && !authorInp.value && state.auth.profile?.github_username) {
        authorInp.value = `@${state.auth.profile.github_username}`;
      }
    }
  } else {
    authGate.classList.add("hidden");
  }

  if (state.filters.category !== "ALL") {
    document.getElementById("sub-category").value = state.filters.category;
  }
  document.getElementById("submit-backdrop").classList.remove("hidden");
  document.body.style.overflow = "hidden";
}

function closeSubmitModal() {
  document.getElementById("submit-backdrop").classList.add("hidden");
  document.body.style.overflow = "";
}

function buildSubmissionPayload() {
  const form = document.getElementById("submit-form");
  const fd = new FormData(form);
  const modalities = [...document.querySelectorAll("#sub-modalities input:checked")].map(x => x.value);
  const citations = Math.max(0, Number(fd.get("citations") || 0));
  const maxCit = state.meta?.max_citations || 7472;
  const cNorm = Math.round((100 * Math.log10(1 + citations) / Math.log10(1 + maxCit)) * 10) / 10;

  // Some boxes are pre-checked, so only record the checklist if the submitter opened it.
  const selfAudit = state.selfChecklistSeen ? computeSelfAuditDraft() : null;

  return {
    name: String(fd.get("name") || "").trim(),
    title: String(fd.get("title") || "").trim(),
    category: String(fd.get("category") || "临床诊疗"),
    venue: String(fd.get("venue") || "").trim(),
    year: Number(fd.get("year") || 2026),
    doi: String(fd.get("doi") || "").trim(),
    repo_url: String(fd.get("repo_url") || "").trim(),
    role: String(fd.get("role") || "benchmark 或挑战赛"),
    task: String(fd.get("task") || "").trim(),
    submitted_by: String(fd.get("submitted_by") || "").trim() || "Community Contributor",
    citations,
    citation_score: cNorm,
    modalities: modalities.length ? modalities : ["text"],
    llm_evaluated: document.getElementById("sub-llm-eval").checked,
    items_released: document.getElementById("sub-released").checked,
    data_access: document.getElementById("sub-released").checked ? "public" : "on_request",
    tier: "community_submitted",
    llm_score: null,
    domain_scores: null,
    n_scored_dims: 0,
    highlights: [],
    self_audit_dimensions: selfAudit ? selfAudit.checkedDims : {},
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
    renderAll();
  });

  document.getElementById("btn-theme").addEventListener("click", () => {
    state.theme = state.theme === "light" ? "dark" : "light";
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
  bindSelect("filter-role", "role");
  bindSelect("filter-llm", "llmEval");
  bindSelect("filter-year", "year");

  document.getElementById("filter-open").addEventListener("change", (e) => {
    state.filters.openOnly = e.target.checked;
    state.page = 1;
    renderAll();
  });

  document.getElementById("btn-reset-filters").addEventListener("click", () => {
    state.filters = { category: "ALL", search: "", audit: "all", tier: "all", role: "all", llmEval: "all", year: "all", openOnly: false };
    searchInput.value = "";
    clearBtn.classList.add("hidden");
    ["filter-audit", "filter-tier", "filter-role", "filter-llm", "filter-year"].forEach(id => {
      document.getElementById(id).value = "all";
    });
    document.getElementById("filter-open").checked = false;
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
      openDrawer(openEl.getAttribute("data-open-bib"), false);
      return;
    }
    const rateEl = e.target.closest("[data-rate-bib]");
    if (rateEl) {
      openDrawer(rateEl.getAttribute("data-rate-bib"), true);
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
  document.getElementById("btn-open-submit").addEventListener("click", openSubmitModal);
  document.getElementById("btn-close-submit").addEventListener("click", closeSubmitModal);
  document.getElementById("submit-backdrop").addEventListener("click", (e) => {
    if (e.target.id === "submit-backdrop") closeSubmitModal();
  });
  document.querySelectorAll(".form-tab").forEach(btn => {
    btn.addEventListener("click", () => setSubmitStep(Number(btn.getAttribute("data-step"))));
  });
  document.getElementById("btn-next-step").addEventListener("click", () => setSubmitStep(2));
  document.getElementById("btn-prev-step").addEventListener("click", () => setSubmitStep(1));
  document.getElementById("self-audit-grid").addEventListener("change", updateSelfAuditPreview);

  document.getElementById("btn-export-draft").addEventListener("click", () => {
    const payload = buildSubmissionPayload();
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(payload.name || "benchmark").toLowerCase().replace(/[^a-z0-9]+/g, "_")}_submission.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast(state.lang === "zh" ? "已导出 Benchmark 审计 JSON" : "Exported benchmark JSON");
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
    const existingAll = [...state.allSubmissions, ...state.submittedItems, ...state.baseItems];
    const result = await verifyPaperIdentifier(rawVal, existingAll, draftTitle, draftName);
    btn.disabled = false;
    btn.textContent = t("btnVerifyDoi");

    if (result.duplicate) {
      state.submitVerifyState = { doiVerified: Boolean(result.ok), doiMeta: result.metadata || {}, duplicate: result.duplicate };
      banner.className = "verify-banner err";
      banner.textContent = isZh
        ? `疑似重复收录：库中已存在「${result.duplicate.item.name}」(${result.duplicate.item.bibkey})，匹配依据：${result.duplicate.reason}`
        : `Possible duplicate: "${result.duplicate.item.name}" (${result.duplicate.item.bibkey}) matched by ${result.duplicate.reason}.`;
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

  document.getElementById("submit-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const isZh = state.lang === "zh";
    if (state.backendMode === "supabase" && !state.auth.user) {
      showToast(isZh ? "请先使用 GitHub 登录再提交 Benchmark" : "Please sign in with GitHub first");
      return;
    }

    const payload = buildSubmissionPayload();
    if (!payload.name || !payload.title) {
      setSubmitStep(1);
      showToast(isZh ? "请填写 Benchmark 名称与论文标题" : "Please enter Benchmark Name and Paper Title");
      return;
    }

    if (payload.repo_url && !safeHttpUrl(payload.repo_url)) {
      setSubmitStep(1);
      showToast(isZh ? "仓库链接必须以 http:// 或 https:// 开头" : "Repository link must start with http:// or https://");
      return;
    }

    // Automatic duplicate guard before writing
    const existingAll = [...state.allSubmissions, ...state.submittedItems, ...state.baseItems];
    const parsedId = parsePaperIdentifier(payload.doi);
    const dup = findDuplicateInCatalog(existingAll, {
      doi: parsedId.doi || payload.doi,
      arxivId: parsedId.arxivId,
      title: payload.title,
      name: payload.name,
    });
    if (dup) {
      setSubmitStep(1);
      const banner = document.getElementById("doi-verify-banner");
      if (banner) {
        banner.className = "verify-banner err";
        banner.textContent = isZh
          ? `禁止重复提交：库中已存在「${dup.item.name}」(${dup.item.bibkey})`
          : `Duplicate blocked: "${dup.item.name}" (${dup.item.bibkey}) already exists.`;
      }
      showToast(isZh ? "检测到重复 Benchmark，请勿重复提交" : "Duplicate benchmark detected");
      return;
    }

    if (state.backendMode === "supabase") {
      try {
        await createPendingSubmission(
          {
            ...payload,
            doi: parsedId.doi || payload.doi,
            // Drop the lookup result if the DOI was edited after it was checked
            doi_meta: state.submitVerifyState.doiVerified
              && state.submitVerifyState.doiMeta.canonicalDoi === (parsedId.doi || payload.doi)
              ? state.submitVerifyState.doiMeta : {},
          },
          state.meta?.max_citations || 7472,
          state.meta?.max_cpm || 50
        );
        closeSubmitModal();
        document.getElementById("submit-form").reset();
        await refreshSupabaseData();
        renderAll();
        showToast(isZh ? `「${payload.name}」已提交至审核队列！管理员通过后将公开上线。` : `"${payload.name}" submitted for admin review!`);
      } catch (err) {
        showToast(err.message || "Submission failed");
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
      audit_status: Object.keys(payload.self_audit_dimensions).length ? "self_audited" : "community_pending",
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
      saveLocalFallback(null, null, createdItem);
    }

    state.submittedItems.unshift(createdItem);
    state.filters.category = createdItem.category;
    state.page = 1;
    closeSubmitModal();
    document.getElementById("submit-form").reset();
    renderAll();
    openDrawer(createdItem.bibkey, false);
    showToast(isZh ? `已成功添加「${createdItem.name}」并展示于 ${createdItem.category} 方向！` : `Submitted "${createdItem.name}" to ${createdItem.category}!`);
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
async function boot() {
  try {
    await initData();
    bindEvents();
    renderAll();
  } catch (err) {
    console.error("Failed to boot MedBench Atlas:", err);
    document.getElementById("leaderboard-tbody").innerHTML =
      `<tr><td colspan="8" style="padding:32px;text-align:center;color:var(--rose);">Failed to load dataset. Start with <code>python3 web/server.py</code> and open <code>http://127.0.0.1:8765</code>.</td></tr>`;
  }
}

boot();
