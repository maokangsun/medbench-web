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

export function normTitle(s) {
  return String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, " ")
    .trim();
}

const arxivDoi = id => (id ? `10.48550/arxiv.${String(id).toLowerCase().replace(/v\d+$/, "")}` : "");

/**
 * Lookup tables over the catalog and the submissions: DOI, arXiv ID, full title (16+ characters), resource name.
 */
export function buildDuplicateIndex(items) {
  const byId = new Map(), byTitle = new Map(), byName = new Map();
  const add = (map, key, it) => { if (key && !map.has(key)) map.set(key, it); };
  for (const it of items) {
    add(byId, String(it.doi || "").toLowerCase().trim(), it);
    add(byId, arxivDoi(it.arxiv), it);
    add(byTitle, normTitle(it.title), it);
    // A description written for an unnamed benchmark is not a name another paper could repeat
    if (!it.unnamed) add(byName, normTitle(it.resource_name || it.name), it);
  }
  return {
    find({ doi = "", arxivId = "", title = "", name = "" }) {
      const d = doi.toLowerCase().trim(), t = normTitle(title), n = normTitle(name);
      if (d && byId.has(d)) return { reason: "doi", item: byId.get(d) };
      if (arxivId && byId.has(arxivDoi(arxivId))) return { reason: "arxiv", item: byId.get(arxivDoi(arxivId)) };
      if (t.length >= 16 && byTitle.has(t)) return { reason: "title", item: byTitle.get(t) };
      if (n.length >= 4 && byName.has(n)) return { reason: "name", item: byName.get(n) };
      return null;
    },
  };
}

/**
 * Check existing catalog + approved/pending submissions for duplicate DOI, arXiv ID, or title/name.
 */
export const findDuplicateInCatalog = (items, query) => buildDuplicateIndex(items).find(query);

function fromOpenAlex(w, doi) {
  const venue = w.primary_location?.source?.display_name || (doi.startsWith("10.48550/arxiv.") ? "arXiv" : "");
  return {
    verified: true,
    source: "OpenAlex",
    canonicalDoi: (w.doi || "").replace(/^https?:\/\/doi\.org\//i, "").toLowerCase() || doi,
    title: w.title,
    venue: /^arxiv\b/i.test(venue) ? "arXiv" : venue,
    year: w.publication_year || null,
    published: w.publication_date || "",
    citations: typeof w.cited_by_count === "number" ? w.cited_by_count : 0,
    openalexId: w.id || "",
  };
}

async function fetchOpenAlexByDoi(doi) {
  const emailParam = APP_CONFIG.POLITE_EMAIL ? `?mailto=${encodeURIComponent(APP_CONFIG.POLITE_EMAIL)}` : "";
  const url = `https://api.openalex.org/works/https://doi.org/${encodeURIComponent(doi)}${emailParam}`;
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) return null;
  const w = await res.json();
  if (!w || !w.title) return null;
  return fromOpenAlex(w, doi);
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
    : "";
  return {
    verified: true,
    source: "Crossref",
    canonicalDoi: (msg.DOI || doi).toLowerCase(),
    title: msg.title[0],
    venue,
    year: issued,
    published: "",
    citations: typeof msg["is-referenced-by-count"] === "number" ? msg["is-referenced-by-count"] : 0,
    openalexId: "",
  };
}

// arXiv registers its DOIs at DataCite, so new preprints are there before OpenAlex has them
async function fetchDataCiteByDoi(doi) {
  const res = await fetch(`https://api.datacite.org/dois/${encodeURIComponent(doi)}`);
  if (!res.ok) return null;
  const a = (await res.json())?.data?.attributes;
  if (!a?.titles?.[0]?.title) return null;
  return {
    verified: true,
    source: "DataCite",
    canonicalDoi: doi,
    title: a.titles[0].title,
    venue: "arXiv",
    year: a.publicationYear || null,
    published: String((a.dates || []).find(d => d.dateType === "Submitted")?.date || "").slice(0, 10),
    citations: 0,
    openalexId: "",
  };
}

// The list takes papers first made public from December 2022 on. A date of 1 January often means
// that only the year is known, so then the year alone decides.
export function beforeWindow(meta, year) {
  const date = meta?.published || "";
  if (date && !date.endsWith("-01-01")) return date < "2022-12-01";
  const y = Number(meta?.year || year);
  return y > 0 && y < 2022;
}

const fallbackLookup = doi => (doi.startsWith("10.48550/arxiv.") ? fetchDataCiteByDoi(doi) : fetchCrossrefByDoi(doi));

/**
 * Many DOIs at once: OpenAlex 50 per call, then Crossref or DataCite one by one for the rest.
 * Returns Map(doi -> metadata); DOIs that no source knows are absent.
 */
export async function lookupPapers(dois, onProgress = () => {}) {
  const found = new Map();
  let done = 0;
  const step = n => onProgress(done += n);
  const rest = [];
  const listable = dois.filter(d => !/[|,]/.test(d));
  rest.push(...dois.filter(d => /[|,]/.test(d)));
  for (let i = 0; i < listable.length; i += 50) {
    const chunk = listable.slice(i, i + 50);
    try {
      const url = `https://api.openalex.org/works?per_page=100&select=id,doi,title,publication_year,publication_date,cited_by_count,primary_location&filter=doi:${chunk.map(encodeURIComponent).join("|")}`;
      const res = await fetch(url);
      for (const w of res.ok ? (await res.json()).results || [] : []) {
        const d = (w.doi || "").replace(/^https?:\/\/doi\.org\//i, "").toLowerCase();
        const old = found.get(d);
        if (w.title && (!old || w.cited_by_count > old.citations)) found.set(d, fromOpenAlex(w, d));
      }
    } catch { /* the fallbacks below still run */ }
    const missing = chunk.filter(d => !found.has(d));
    rest.push(...missing);
    step(chunk.length - missing.length);
  }
  const worker = async () => {
    for (let d = rest.shift(); d; d = rest.shift()) {
      try {
        const m = await fallbackLookup(d);
        if (m) found.set(d, m);
      } catch { /* shown as not found */ }
      step(1);
    }
  };
  await Promise.all(Array.from({ length: 4 }, worker));
  return found;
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
      metadata = await fallbackLookup(parsed.doi);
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
