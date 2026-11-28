// Supabase Backend Adapter for MedBench Atlas
// Dynamically imports @supabase/supabase-js v2 from jsDelivr ESM ONLY when configured.

import { APP_CONFIG } from "./config.js";

let _client = null;

export function normalizeSupabaseUrl(rawUrl) {
  const s = String(rawUrl || "").trim();
  if (!s) return "";
  try {
    return new URL(s).origin;
  } catch {
    return s.replace(/\/rest\/v1\/?$/i, "").replace(/\/+$/, "");
  }
}

export function isSupabaseConfigured() {
  const cleanUrl = normalizeSupabaseUrl(APP_CONFIG.SUPABASE_URL);
  return Boolean(
    cleanUrl &&
    cleanUrl.startsWith("https://") &&
    APP_CONFIG.SUPABASE_ANON_KEY &&
    APP_CONFIG.SUPABASE_ANON_KEY.length > 20
  );
}

export async function getSupabase() {
  if (!isSupabaseConfigured()) return null;
  if (_client) return _client;
  const { createClient } = await import("https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm");
  _client = createClient(normalizeSupabaseUrl(APP_CONFIG.SUPABASE_URL), APP_CONFIG.SUPABASE_ANON_KEY, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
    },
  });
  return _client;
}

export async function signInWithGitHub({ selectAccount = true, loginHint = "" } = {}) {
  const sb = await getSupabase();
  if (!sb) throw new Error("Supabase is not configured");
  const redirectTo = `${window.location.origin}${window.location.pathname}`;
  const queryParams = {};
  if (selectAccount) {
    queryParams.prompt = "select_account";
  }
  if (loginHint && loginHint.trim()) {
    queryParams.login = loginHint.trim();
  }
  const { error } = await sb.auth.signInWithOAuth({
    provider: "github",
    options: {
      redirectTo,
      queryParams,
    },
  });
  if (error) throw error;
}

export async function signOut() {
  const sb = await getSupabase();
  if (!sb) return;
  try {
    await sb.auth.signOut({ scope: "global" });
  } catch {
    try {
      await sb.auth.signOut({ scope: "local" });
    } catch { /* ignore */ }
  } finally {
    // Ensure no stale Supabase auth tokens remain in localStorage
    try {
      for (const k of Object.keys(window.localStorage)) {
        if (k.startsWith("sb-") && k.includes("-auth-token")) {
          window.localStorage.removeItem(k);
        }
      }
    } catch { /* ignore */ }
  }
}

export async function loadAuthProfile() {
  const sb = await getSupabase();
  if (!sb) return { user: null, profile: null, isAdmin: false };
  const { data: sessData } = await sb.auth.getSession();
  const user = sessData?.session?.user || null;
  if (!user) return { user: null, profile: null, isAdmin: false };

  const { data: rows, error } = await sb.rpc("get_my_profile");
  if (!error && Array.isArray(rows) && rows[0]) {
    return {
      user,
      profile: rows[0],
      isAdmin: Boolean(rows[0].is_admin),
    };
  }
  // Fallback display profile if trigger hasn't settled yet (never grants admin!)
  const meta = user.user_metadata || {};
  return {
    user,
    profile: {
      id: user.id,
      github_username: meta.user_name || meta.preferred_username || "",
      full_name: meta.full_name || meta.name || "",
      avatar_url: meta.avatar_url || "",
      is_admin: false,
    },
    isAdmin: false,
  };
}

export function mapReviewRow(r) {
  return {
    id: r.id,
    bibkey: r.bibkey,
    user_id: r.user_id,
    github_username: r.github_username || "",
    reviewer: r.reviewer || (r.github_username ? `@${r.github_username}` : "Reviewer"),
    role: r.role || "Medical AI Researcher",
    scores: {
      clinical: Number(r.clinical),
      trust: Number(r.trust),
      usability: Number(r.usability),
      discrimination: Number(r.discrimination),
    },
    overall: Number(r.overall ?? (20 * (Number(r.clinical) + Number(r.trust) + Number(r.usability) + Number(r.discrimination)) / 4)),
    comment: r.comment || "",
    created_at: (r.created_at || "").slice(0, 10),
    is_demo: false,
    source: "supabase",
  };
}

export function mapSubmissionRow(s, maxCitations = 7472, maxCpm = 50) {
  const citations = Number(s.citations || 0);
  const cNorm = 100 * Math.log10(1 + citations) / Math.log10(1 + Math.max(1, maxCitations));
  const cpm = citations;
  const vNorm = 100 * Math.log10(1 + cpm) / Math.log10(1 + Math.max(1, maxCpm));
  const citationScore = Math.round((0.65 * cNorm + 0.35 * vNorm) * 10) / 10;

  return {
    id: s.bibkey,
    submission_id: s.id,
    user_id: s.user_id,
    bibkey: s.bibkey,
    name: s.name,
    resource_name: s.name,
    title: s.title,
    category: s.category,
    venue: s.venue,
    year: s.year,
    first_posted: (s.created_at || "").slice(0, 10),
    doi: s.doi || "",
    repo_url: s.repo_url || "",
    role: s.role || "benchmark 或挑战赛",
    tier: "community_submitted",
    task: s.task || "",
    tags: ["community_submitted"],
    llm_evaluated: Boolean(s.llm_evaluated),
    language_component: true,
    items_released: Boolean(s.items_released),
    data_access: s.data_access || (s.items_released ? "public" : "on_request"),
    citations,
    cit_known: citations > 0,
    cpm,
    citation_score: citationScore,
    audit_status: s.llm_score !== null && s.llm_score !== undefined ? "self_audited" : "community_pending",
    llm_score: s.llm_score !== null && s.llm_score !== undefined ? Number(s.llm_score) : null,
    domain_scores: s.domain_scores || null,
    n_scored_dims: Number(s.n_scored_dims || 0),
    modalities: Array.isArray(s.modalities) ? s.modalities : ["text"],
    highlights: Array.isArray(s.highlights) ? s.highlights : [],
    self_audit_dimensions: s.self_audit_dimensions || {},
    submitted_by: s.submitted_by || (s.submitter_github ? `@${s.submitter_github}` : "Community"),
    submitter_github: s.submitter_github || "",
    doi_verified: Boolean(s.doi_verified),
    doi_meta: s.doi_meta || {},
    status: s.status || "pending",
    review_note: s.review_note || "",
    reviewed_by: s.reviewed_by || "",
    reviewed_at: s.reviewed_at || "",
    created_at: s.created_at || "",
    quotes: { resource: s.task || "", test_rule: "", reference: "", result: "" },
  };
}

export async function fetchAllReviews() {
  const sb = await getSupabase();
  if (!sb) return {};
  const { data, error } = await sb
    .from("reviews")
    .select("*")
    .order("updated_at", { ascending: false })
    .limit(5000);
  if (error) throw error;
  const byBib = {};
  for (const row of data || []) {
    const mapped = mapReviewRow(row);
    byBib[mapped.bibkey] = byBib[mapped.bibkey] || [];
    byBib[mapped.bibkey].push(mapped);
  }
  return byBib;
}

export async function upsertReview({ bibkey, reviewer, role, scores, comment }) {
  const sb = await getSupabase();
  const { data: sessData } = await sb.auth.getSession();
  const uid = sessData?.session?.user?.id;
  if (!uid) throw new Error("Sign in with GitHub required");

  const payload = {
    bibkey,
    user_id: uid,
    reviewer,
    role,
    clinical: scores.clinical,
    trust: scores.trust,
    usability: scores.usability,
    discrimination: scores.discrimination,
    comment: comment || "",
  };
  const { data, error } = await sb
    .from("reviews")
    .upsert(payload, { onConflict: "bibkey,user_id" })
    .select()
    .single();
  if (error) throw error;
  return mapReviewRow(data);
}

export async function deleteReviewById(reviewId) {
  const sb = await getSupabase();
  const { error } = await sb.from("reviews").delete().eq("id", reviewId);
  if (error) throw error;
}

export async function fetchSubmissions(maxCitations, maxCpm) {
  const sb = await getSupabase();
  if (!sb) return [];
  const { data, error } = await sb
    .from("submissions")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(1000);
  if (error) throw error;
  return (data || []).map(row => mapSubmissionRow(row, maxCitations, maxCpm));
}

export async function createPendingSubmission(payload, maxCitations, maxCpm) {
  const sb = await getSupabase();
  const { data: sessData } = await sb.auth.getSession();
  const uid = sessData?.session?.user?.id;
  if (!uid) throw new Error("Sign in with GitHub required");

  const cleanSlug = (payload.name || "bench").toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 14) || "bench";
  const bibkey = `community_${payload.year || 2026}_${cleanSlug}_${Date.now().toString(36).slice(-5)}`;

  const row = {
    bibkey,
    user_id: uid,
    name: payload.name,
    title: payload.title,
    category: payload.category,
    venue: payload.venue,
    year: payload.year,
    doi: payload.doi || "",
    repo_url: payload.repo_url || "",
    role: payload.role || "benchmark 或挑战赛",
    task: payload.task || "",
    citations: payload.citations || 0,
    modalities: payload.modalities || ["text"],
    llm_evaluated: Boolean(payload.llm_evaluated),
    items_released: Boolean(payload.items_released),
    data_access: payload.data_access || "public",
    submitted_by: payload.submitted_by || "",
    self_audit_dimensions: payload.self_audit_dimensions || {},
    llm_score: payload.llm_score,
    domain_scores: payload.domain_scores,
    n_scored_dims: payload.n_scored_dims || 0,
    highlights: payload.highlights || [],
    doi_verified: Boolean(payload.doi_verified),
    doi_meta: payload.doi_meta || {},
    status: "pending",
  };

  const { data, error } = await sb.from("submissions").insert(row).select().single();
  if (error) throw error;
  return mapSubmissionRow(data, maxCitations, maxCpm);
}

export async function moderateSubmission(submissionId, status, reviewNote = "") {
  const sb = await getSupabase();
  const { data, error } = await sb
    .from("submissions")
    .update({ status, review_note: reviewNote })
    .eq("id", submissionId)
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function deleteSubmissionById(submissionId) {
  const sb = await getSupabase();
  const { error } = await sb.from("submissions").delete().eq("id", submissionId);
  if (error) throw error;
}
