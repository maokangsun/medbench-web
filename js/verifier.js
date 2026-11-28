// CORS-safe academic paper verification & duplicate detection
// Queries OpenAlex (CORS-enabled) with Crossref fallback (CORS-enabled)

import { APP_CONFIG } from "./config.js";

/**
 * Parse raw user input (DOI, DOI URL, arXiv ID, arXiv URL) into normalized identifiers.
 */
export function parsePaperIdentifier(rawInput) {
  const raw = String(rawInput || "").trim();
  if (!raw) return { raw: "", kind: "empty", doi: "", arxivId: "" };

  // arXiv URL or prefix e.g. https://arxiv.org/abs/2503.10694v1 or arXiv:2503.10694
  const arxivMatch = raw.match(/(?:arxiv\.org\/(?:abs|pdf)\/|arxiv:\s*)(\d{4}\.\d{4,5})(?:v\d+)?/i)
    || (/^\d{4}\.\d{4,5}(?:v\d+)?$/i.test(raw) ? [raw, raw.replace(/v\d+$/i, "")] : null);
  if (arxivMatch) {
    const arxivId = arxivMatch[1];
    return {
      raw,
      kind: "arxiv",
      arxivId,
      doi: `10.48550/arxiv.${arxivId}`,
    };
  }

  // Standard DOI or doi.org URL
  const cleaned = raw
    .replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "")
    .replace(/^doi:\s*/i, "")
    .trim();

  if (/^10\.\d{4,9}\/\S+$/i.test(cleaned)) {
    const lower = cleaned.toLowerCase();
    const axFromDoi = lower.startsWith("10.48550/arxiv.") ? lower.slice(15) : "";
    return {
      raw,
      kind: axFromDoi ? "arxiv" : "doi",
      arxivId: axFromDoi,
      doi: lower,
    };
  }

  return { raw, kind: "unknown", doi: "", arxivId: "" };
}

function normTitle(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, " ")
    .trim();
}

/**
 * Check existing catalog + approved/pending submissions for duplicate DOI, arXiv ID, or title/name.
 */
export function findDuplicateInCatalog(items, { doi = "", arxivId = "", title = "", name = "" }) {
  const targetDoi = doi.toLowerCase().trim();
  const targetTitle = normTitle(title);
  const targetName = normTitle(name);

  for (const it of items) {
    const itDoi = String(it.doi || "").toLowerCase().trim();
    if (targetDoi && itDoi) {
      if (itDoi === targetDoi) return { reason: "doi", item: it };
      if (arxivId && itDoi.includes(arxivId.toLowerCase())) return { reason: "arxiv", item: it };
    }
    if (targetTitle && targetTitle.length >= 16 && normTitle(it.title) === targetTitle) {
      return { reason: "title", item: it };
    }
    if (targetName && targetName.length >= 4 && normTitle(it.resource_name || it.name) === targetName) {
      return { reason: "name", item: it };
    }
  }
  return null;
}

async function fetchOpenAlexByDoi(doi) {
  const emailParam = APP_CONFIG.POLITE_EMAIL ? `?mailto=${encodeURIComponent(APP_CONFIG.POLITE_EMAIL)}` : "";
  const url = `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(doi)}${emailParam}`;
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) return null;
  const w = await res.json();
  if (!w || !w.title) return null;
  const venue = w.primary_location?.source?.display_name
    || (doi.startsWith("10.48550/arxiv.") ? "arXiv Preprint" : "");
  return {
    verified: true,
    source: "OpenAlex",
    canonicalDoi: (w.doi || "").replace(/^https?:\/\/doi\.org\//i, "").toLowerCase() || doi,
    title: w.title,
    venue,
    year: w.publication_year || null,
    citations: typeof w.cited_by_count === "number" ? w.cited_by_count : 0,
    openalexId: w.id || "",
  };
}

async function fetchCrossrefByDoi(doi) {
  const url = `https://api.crossref.org/works/${encodeURIComponent(doi)}`;
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) return null;
  const data = await res.json();
  const msg = data?.message;
  if (!msg || !Array.isArray(msg.title) || !msg.title[0]) return null;
  const issued = msg.issued?.["date-parts"]?.[0]?.[0] || msg.published?.["date-parts"]?.[0]?.[0] || null;
  const venue = Array.isArray(msg["container-title"]) && msg["container-title"][0]
    ? msg["container-title"][0]
    : (doi.startsWith("10.48550/arxiv.") ? "arXiv Preprint" : "");
  return {
    verified: true,
    source: "Crossref",
    canonicalDoi: (msg.DOI || doi).toLowerCase(),
    title: msg.title[0],
    venue,
    year: issued,
    citations: typeof msg["is-referenced-by-count"] === "number" ? msg["is-referenced-by-count"] : 0,
    openalexId: "",
  };
}

/**
 * Verify DOI / arXiv online + check local duplicates.
 */
export async function verifyPaperIdentifier(rawInput, existingItems = [], draftTitle = "", draftName = "") {
  const parsed = parsePaperIdentifier(rawInput);
  if (parsed.kind === "empty") {
    const dup = findDuplicateInCatalog(existingItems, { title: draftTitle, name: draftName });
    return { ok: false, reason: "empty", parsed, duplicate: dup, metadata: null };
  }
  if (parsed.kind === "unknown") {
    const dup = findDuplicateInCatalog(existingItems, { title: draftTitle, name: draftName });
    return { ok: false, reason: "invalid_format", parsed, duplicate: dup, metadata: null };
  }

  let metadata = null;
  try {
    metadata = await fetchOpenAlexByDoi(parsed.doi);
  } catch { /* ignore network errors */ }

  if (!metadata) {
    try {
      metadata = await fetchCrossrefByDoi(parsed.doi);
    } catch { /* ignore */ }
  }

  const dup = findDuplicateInCatalog(existingItems, {
    doi: metadata?.canonicalDoi || parsed.doi,
    arxivId: parsed.arxivId,
    title: metadata?.title || draftTitle,
    name: draftName,
  });

  return {
    ok: Boolean(metadata),
    reason: metadata ? "verified" : "not_found",
    parsed,
    duplicate: dup,
    metadata,
  };
}
