// Supabase Backend Adapter for MedBench Atlas
// Loads js/vendor/supabase-js only when configured.

import { APP_CONFIG } from "./config.js";

let _client = null;   // a promise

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

// One client per page, also when several parts ask at once: the sign-in code in the address works only once.
export function getSupabase() {
  if (!isSupabaseConfigured()) return Promise.resolve(null);
  _client ??= import("./vendor/supabase-js-2.121.0.js").then(({ createClient }) =>
    createClient(normalizeSupabaseUrl(APP_CONFIG.SUPABASE_URL), APP_CONFIG.SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
        flowType: "pkce",   // sign-in returns a one-time code, so no token ends up in the address bar or history
      },
    }));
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
    // "local": other computers stay signed in, where a rating may be half filled in
    await sb.auth.signOut({ scope: "local" });
  } catch { /* the token is removed below */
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

// A rating as the public list returns it: the name typed by the rater, never the GitHub username.
function mapRating(r) {
  return {
    ...r,
    overall: Number(r.overall),
    group_scores: {
      usable: Number(r.usable),
      trustworthy: Number(r.trustworthy),
      interpretable: Number(r.interpretable),
    },
    created_at: r.created_at || "",
    updated_at: r.updated_at || "",
  };
}

export function mapSubmissionRow(s, maxCitations = 7472, maxCpm = 50) {
  // Before an admin has reviewed the paper, only a count found by the DOI lookup is used, not a typed one
  const typed = Number(s.citations || 0);
  const citations = s.reviewed_at || (s.doi_meta?.source && Number(s.doi_meta.citations) === typed) ? typed : 0;
  // Capped at 100: a submitted paper can have more citations than any paper in the list
  const norm = (x, max) => Math.min(100, 100 * Math.log10(1 + x) / Math.log10(1 + Math.max(1, max)));
  const cNorm = norm(citations, maxCitations);
  // Monthly rate from the publication date if the lookup gave one, else from the middle of the year
  const start = Date.parse(s.doi_meta?.published || `${s.year}-07-01`);
  const months = Math.max(1, (Date.now() - start) / (30.4375 * 864e5) || 12);
  const cpm = Math.round((100 * citations) / months) / 100;
  const vNorm = norm(cpm, maxCpm);
  const citationScore = Math.round((0.65 * cNorm + 0.35 * vNorm) * 10) / 10;

  return {
    id: s.bibkey,
    submission_id: s.id,
    is_mine: Boolean(s.is_mine),
    others_rated: Boolean(s.others_rated),   // hidden ratings count too; known for own papers and to admins
    n_ratings: s.n_ratings || 0,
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
    language_component: true,
    data_access: s.data_access || "not_stated",
    citations,
    citations_typed: typed,   // for the edit form and the admin console
    cit_known: citations > 0,
    cpm,
    citation_score: citationScore,
    audit_status: "community_pending",
    llm_score: null,
    group_scores: null,
    criteria_scores: null,
    flags: [],
    modalities: Array.isArray(s.modalities) ? s.modalities : [],
    submitted_by: s.submitted_by || "Community",
    submitter_github: s.submitter_github || "",
    doi_meta: s.doi_meta || {},
    status: s.status || "pending",
    review_note: s.review_note || "",
    reviewed_by: s.reviewed_by || "",
    reviewed_at: s.reviewed_at || "",
    created_at: s.created_at || "",
    quotes: { resource: s.task || "", test_rule: "", reference: "", result: "" },
  };
}

async function rpc(name, args) {
  const sb = await getSupabase();
  const { data, error } = await sb.rpc(name, args);
  if (error) throw error;
  return data;
}

// { bibkey: Rating[] }, newest first.
export async function fetchRatings() {
  if (!isSupabaseConfigured()) return {};
  const byBib = Object.create(null);   // keys come from users: "constructor" must be an ordinary key
  for (const row of (await rpc("list_ratings")) || []) {
    (byBib[row.bibkey] = byBib[row.bibkey] || []).push(mapRating(row));
  }
  return byBib;
}

export const fetchMyRating = bibkey => rpc("my_rating", { p_bibkey: bibkey });
export const saveRating = payload => rpc("save_rating", { p: payload });
export const deleteRating = id => rpc("delete_rating", { p_id: id });

// Admins only (checked in the database): includes github_username and the full answers.
export const adminListRatings = async () => ((await rpc("admin_list_ratings")) || []).map(mapRating);
export const adminSetRatingHidden = (id, hidden) => rpc("admin_set_rating_hidden", { p_id: id, p_hidden: hidden });

// Columns everyone may read; the rest comes from submission_private().
const PUBLIC_COLUMNS = "id,bibkey,name,title,category,venue,year,doi,repo_url,role,task,citations,modalities,"
  + "data_access,submitted_by,doi_verified,doi_meta,status,reviewed_at,created_at";

// Submitter's GitHub username, review note and "is this mine", for the rows the caller may know them of
async function fetchPrivateFields(sb) {
  const { data: sess } = await sb.auth.getSession();
  const uid = sess?.session?.user?.id;
  if (!uid) return new Map();
  let { data, error } = await sb.rpc("submission_private");
  if (error?.code === "PGRST202") {   // the function is not in the database yet
    ({ data, error } = await sb.from("submissions").select("id,user_id,submitter_github,reviewed_by,review_note"));
    data = (data || []).map(r => ({ ...r, is_mine: r.user_id === uid }));
  }
  if (error) throw error;
  return new Map((data || []).map(r => [r.id, r]));
}

export async function fetchSubmissions(maxCitations, maxCpm) {
  const sb = await getSupabase();
  if (!sb) return [];
  const priv = fetchPrivateFields(sb);
  priv.catch(() => {});   // reported by the await below
  const rows = [];
  for (;;) {   // the API returns at most 1,000 rows per request
    const { data, error } = await sb
      .from("submissions")
      .select(PUBLIC_COLUMNS)
      .order("created_at", { ascending: false })
      .order("id")
      .range(rows.length, rows.length + 999);
    if (error) throw error;
    rows.push(...(data || []));
    if ((data || []).length < 1000) break;
  }
  const extra = await priv;
  return rows.map(row => mapSubmissionRow({ ...row, ...extra.get(row.id) }, maxCitations, maxCpm));
}

async function signedInUserId(sb) {
  const { data } = await sb.auth.getSession();
  const uid = data?.session?.user?.id;
  if (!uid) throw new Error("Sign in with GitHub required");
  return uid;
}

function submissionRow(payload, uid, suffix = "") {
  const cleanSlug = (payload.name || "bench").toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 14) || "bench";
  const bibkey = `community_${payload.year || 2026}_${cleanSlug}_${Date.now().toString(36).slice(-5)}${suffix}`;

  return {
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
    modalities: payload.modalities || [],
    data_access: payload.data_access || "not_stated",
    submitted_by: payload.submitted_by || "",
    doi_meta: payload.doi_meta || {},
    status: "pending",   // the database decides: public at once when review is switched off
  };
}

export async function createPendingSubmission(payload, maxCitations, maxCpm) {
  const sb = await getSupabase();
  const row = submissionRow(payload, await signedInUserId(sb));
  const { data, error } = await sb.from("submissions").insert(row).select(PUBLIC_COLUMNS).single();
  if (error) throw error;
  return mapSubmissionRow({ ...data, is_mine: true }, maxCitations, maxCpm);
}

// Batch import. Returns one entry per payload: "" when stored, otherwise the error message.
export async function createPendingSubmissions(payloads, onProgress = () => {}) {
  const sb = await getSupabase();
  const uid = await signedInUserId(sb);
  const rows = payloads.map((p, i) => submissionRow(p, uid, i.toString(36)));
  const errors = [];
  for (let i = 0; i < rows.length; i += 50) {
    const chunk = rows.slice(i, i + 50);
    const { error } = await sb.from("submissions").insert(chunk);
    if (!error) {
      errors.push(...chunk.map(() => ""));
    } else {
      // One bad row rejects the whole request, so store these one by one to find it
      for (const row of chunk) errors.push((await sb.from("submissions").insert(row)).error?.message || "");
    }
    onProgress(errors.length);
  }
  return errors;
}

// Same decision for many submissions; returns how many rows changed.
export async function moderateSubmissions(ids, status) {
  const sb = await getSupabase();
  let n = 0;
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await sb.from("submissions").update({ status }).in("id", ids.slice(i, i + 100)).select("id");
    if (error) throw error;
    n += (data || []).length;
  }
  return n;
}

export async function moderateSubmission(submissionId, status, reviewNote = "") {
  const sb = await getSupabase();
  const { data, error } = await sb
    .from("submissions")
    .update({ status, review_note: reviewNote })
    .eq("id", submissionId)
    .select("id")
    .single();
  if (error) throw error;
  return data;
}

// Together with its ratings. For the submitter (until somebody else has rated it) and admins.
export async function deleteSubmissionById(submissionId) {
  await rpc("delete_submission", { p_id: submissionId });
}
