#!/usr/bin/env python3
"""
Weekly citation refresh. Run by .github/workflows/update-citations.yml; can also be run by hand:

    python3 -I scripts/update_citations.py        # standard library only

Rule (the same as the 2026-11-28 snapshot used for screening): the count of a paper is the larger of
OpenAlex and Semantic Scholar, using only records whose title matches the paper.

Reads   data/catalog.json        the papers with their snapshot counts (never changed here)
        data/citation_ids.json   record ids found during screening
        data/citations_live.json the previous run, if any
        approved submissions     public rows, read with the public key in js/config.js
Writes  data/citations_live.json, which the site shows in place of the snapshot counts

Safeguards: a source that does not answer keeps its last known number; a count that would drop by more
than 20% keeps the old value and is listed under "held"; if OpenAlex finds far fewer papers than
expected, nothing is written and the run fails.

Optional environment variables: OPENALEX_API_KEY, S2_API_KEY. They are never printed.
"""

import calendar
import datetime as dt
import difflib
import html
import json
import math
import os
import re
import ssl
import sys
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request

WEB_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUT_DIR = os.path.join(WEB_DIR, "data")
LIVE = os.path.join(OUT_DIR, "citations_live.json")
OA_KEY = os.environ.get("OPENALEX_API_KEY", "").strip()
S2_KEY = os.environ.get("S2_API_KEY", "").strip()
DROP = 0.8            # a new count below 80% of the old one is not trusted
MIN_FOUND = 0.8       # share of the papers with OpenAlex records that must be found again
S2_BUDGET = 12 * 60   # seconds; without a key Semantic Scholar often refuses calls (HTTP 429)
TODAY = dt.datetime.now(dt.timezone.utc).date()

# Python from python.org on macOS has no certificate bundle of its own
_ctx = ssl.create_default_context()
if not _ctx.get_ca_certs() and os.path.exists("/etc/ssl/cert.pem"):
    _ctx = ssl.create_default_context(cafile="/etc/ssl/cert.pem")


def day(s):
    """ISO date; a day past the end of the month (2025-02-29) means the last day."""
    y, m, d = map(int, s.split("-"))
    return dt.date(y, m, min(d, calendar.monthrange(y, m)[1]))


def mid_date(first_public):
    """First-public date; an interval 'a..b' or a bare year is taken at its midpoint."""
    s = (first_public or "").strip()
    if ".." in s:
        a, b = (day(x) for x in s.split(".."))
        return a + (b - a) / 2
    if re.fullmatch(r"\d{4}", s):
        return dt.date(int(s), 7, 2)
    return day(s) if s else None


def norm_title(t):
    """Title in plain lower-case letters and digits, for comparison."""
    t = html.unescape(html.unescape(t or ""))
    t = re.sub(r"<[^>]+>", " ", t)
    t = re.sub(r"\\[a-zA-Z]+\s*", " ", t)
    t = re.sub(r"['\u2018\u2019\u02bc`]", "", t)
    t = re.sub(r"[\u2010-\u2015\u2212]", " ", t)
    t = unicodedata.normalize("NFKD", t).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", " ", t.lower()).strip()


def same_title(a, b):
    """Same paper: the normalised titles are equal or nearly equal."""
    a, b = norm_title(a), norm_title(b)
    return bool(a) and (a == b or difflib.SequenceMatcher(None, a, b).ratio() >= 0.9)


def add_citation_scores(items):
    """Set citation_score (log-normalised by the corpus maximum) on every item; return the two maxima."""
    max_cit = max((x["citations"] for x in items), default=1)
    max_cpm = max((x["cpm"] for x in items), default=1.0)
    log_max_cit = math.log10(1 + max_cit)
    log_max_cpm = math.log10(1 + max_cpm)
    for x in items:
        c_norm = 100.0 * math.log10(1 + x["citations"]) / log_max_cit if log_max_cit > 0 else 0.0
        v_norm = 100.0 * math.log10(1 + x["cpm"]) / log_max_cpm if log_max_cpm > 0 else 0.0
        x["citation_score"] = round(0.65 * c_norm + 0.35 * v_norm, 1)
    return max_cit, max_cpm


class LookupFailed(Exception):
    pass


def call(url, params=None, body=None, headers=None, tries=6, deadline=None):
    """GET or POST JSON with retries. Errors name the host only, because the URL can hold a key."""
    host = urllib.parse.urlsplit(url).netloc
    if params:
        url += "?" + urllib.parse.urlencode(params, safe="|:/().,")
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, headers={"User-Agent": "citation-refresh/1.0", "Content-Type": "application/json", **(headers or {})})
    last = ""
    for i in range(tries):
        try:
            with urllib.request.urlopen(req, timeout=90, context=_ctx) as r:
                return json.loads(r.read())
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            last = f"HTTP {e.code}"
            if e.code not in (429, 500, 502, 503, 504):
                break
        except (urllib.error.URLError, TimeoutError, ConnectionError, ValueError) as e:
            last = type(e).__name__
        wait = min(60, 4 * 2 ** i)
        if i == tries - 1 or (deadline and time.monotonic() + wait > deadline):
            break
        time.sleep(wait)
    raise LookupFailed(f"{host}: {last}")


def chunks(xs, n):
    xs = list(xs)
    return [xs[i:i + n] for i in range(0, len(xs), n)]


def openalex(params):
    if OA_KEY:
        params = {**params, "api_key": OA_KEY}
    d = call("https://api.openalex.org/works", {"per_page": 100, "select": "id,doi,title,cited_by_count,publication_date", **params})
    return (d or {}).get("results") or []


_s2_deadline = [None]


def semantic_scholar(path, params, body=None):
    if _s2_deadline[0] is None:
        _s2_deadline[0] = time.monotonic() + S2_BUDGET
    if time.monotonic() > _s2_deadline[0]:
        raise LookupFailed("Semantic Scholar: time limit for this run reached")
    return call("https://api.semanticscholar.org/graph/v1/paper/" + path, params, body, {"x-api-key": S2_KEY} if S2_KEY else {}, tries=8, deadline=_s2_deadline[0])


def clean_doi(d):
    d = (d or "").strip().lower()
    return d if re.fullmatch(r"10\.\d{4,9}/[^\s|,]+", d) else ""


def dois_of(p):
    arxiv = re.sub(r"v\d+$", "", (p.get("arxiv") or "").strip().lower())
    return {d for d in (clean_doi(p.get("doi")), f"10.48550/arxiv.{arxiv}" if arxiv else "") if d}


def approved_submissions():
    """Community papers shown on the site. Public rows only; no answer means they are skipped this week."""
    cfg = open(os.path.join(WEB_DIR, "js", "config.js"), encoding="utf-8").read()
    url, key = (re.search(rf'^\s*{k}:\s*"([^"]*)"', cfg, re.M) for k in ("SUPABASE_URL", "SUPABASE_ANON_KEY"))
    if not (url and key and url.group(1) and key.group(1)):
        return []
    out = []
    while True:
        page = call(url.group(1).rstrip("/") + "/rest/v1/submissions",
                    {"select": "bibkey,title,doi,citations", "status": "eq.approved", "order": "created_at", "limit": 1000, "offset": len(out)},
                    headers={"apikey": key.group(1)}) or []
        out += page
        if len(page) < 1000:
            return out


def fetch_openalex(papers, ids):
    """bibkey -> [count, earliest publication date]. Looks up the known records and every DOI."""
    works = {}
    lists = [("ids.openalex", c) for c in chunks(sorted({w for p in papers for w in ids[p["bibkey"]]["oa"]}), 100)]
    lists += [("doi", c) for c in chunks(sorted({d for p in papers for d in dois_of(p)}), 100)]
    by_doi = {}
    for field, c in lists:
        for w in openalex({"filter": f"{field}:{'|'.join(c)}"}):
            wid = w["id"].rsplit("/", 1)[-1]
            works[wid] = w
            if w.get("doi"):
                by_doi.setdefault(w["doi"].lower().replace("https://doi.org/", ""), set()).add(wid)
        time.sleep(0.15)
    out = {}
    for p in papers:
        hit = set(ids[p["bibkey"]]["oa"]) | {w for d in dois_of(p) for w in by_doi.get(d, ())}
        ok = [works[w] for w in hit if w in works and same_title(works[w].get("title"), p["title"])]
        if ok:
            out[p["bibkey"]] = [max(w["cited_by_count"] for w in ok), min((w["publication_date"] for w in ok if w.get("publication_date")), default="")]
    return out


def fetch_s2(papers, ids):
    """bibkey -> count, and the batches that failed."""
    want = {}
    for p in papers:
        for i in ids[p["bibkey"]]["s2"] or [("ARXIV:" + d[15:]) if d.startswith("10.48550/arxiv.") else "DOI:" + d for d in dois_of(p)]:
            want.setdefault(i, []).append(p)
    out, failed, retried = {}, 0, set()
    todo = chunks(sorted(want), 500)
    while todo:
        c = todo.pop(0)
        try:
            res = semantic_scholar("batch", {"fields": "title,citationCount"}, {"ids": c}) or []
        except LookupFailed as e:
            print("  batch failed:", e, flush=True)
            if c[0] in retried:
                failed += 1
            else:
                retried.add(c[0])
                todo.append(c)   # once more after the others
            continue
        for i, x in zip(c, res):
            for p in want[i] if x else ():
                if same_title(x.get("title"), p["title"]):
                    out[p["bibkey"]] = max(out.get(p["bibkey"], 0), x.get("citationCount") or 0)
        time.sleep(1.5)
    return out, failed


def find_by_title(p, oa, s2):
    """For a paper with no record id yet: add its counts to oa and s2, return the ids to remember."""
    bib, got = p["bibkey"], {"oa": [], "s2": []}
    try:
        q = re.sub(r"[,:|]", " ", p["title"])
        hits = [w for w in openalex({"filter": f"title.search:{q}", "per_page": 10}) if same_title(w.get("title"), p["title"])]
        if hits:
            got["oa"] = sorted(w["id"].rsplit("/", 1)[-1] for w in hits)
            oa[bib] = [max(w["cited_by_count"] for w in hits), min((w["publication_date"] for w in hits if w.get("publication_date")), default="")]
    except LookupFailed as e:
        print("  title lookup failed:", e, flush=True)
    try:
        time.sleep(1.2)
        m = semantic_scholar("search/match", {"query": p["title"], "fields": "title,citationCount"}) or {}
        hits = [w for w in m.get("data") or [] if same_title(w.get("title"), p["title"])]
        if hits:
            got["s2"] = sorted(w["paperId"] for w in hits)
            s2[bib] = max(w.get("citationCount") or 0 for w in hits)
    except LookupFailed as e:
        print("  title lookup failed:", e, flush=True)
    return got if got["oa"] or got["s2"] else None


def known(*values):
    return max((v for v in values if v is not None), default=None)


def merge(papers, prev, ids, oa, s2):
    """Combine the two sources with last week's numbers. Returns (items, held, not_found)."""
    items, held, not_found = [], [], []
    for p in papers:
        bib = p["bibkey"]
        old = prev.get(bib)
        snap = ids[bib].get("n") or [None, None]
        n_oa = oa[bib][0] if bib in oa else (old[3] if old else snap[0])
        n_s2 = s2[bib] if bib in s2 else (old[4] if old else snap[1])
        was = old[0] if old else p["citations"]
        now = known(n_oa, n_s2)
        if bib not in oa and bib not in s2:
            not_found.append(bib)
        if now is None:
            now = was
        elif now < DROP * was:
            held.append({"bibkey": bib, "was": was, "now": now})
            now = was
        start = mid_date(p.get("first_posted")) or (dt.date.fromisoformat(oa[bib][1]) if bib in oa and oa[bib][1] else None)
        months = max(1.0, (TODAY - start).days / 30.4375) if start else 12.0
        items.append({"bibkey": bib, "citations": now, "cpm": round(now / months, 2), "oa": n_oa, "s2": n_s2})
    return items, held, not_found


def main():
    catalog = json.load(open(os.path.join(OUT_DIR, "catalog.json"), encoding="utf-8"))["items"]
    ids = json.load(open(os.path.join(OUT_DIR, "citation_ids.json"), encoding="utf-8"))
    last = json.load(open(LIVE, encoding="utf-8")) if os.path.exists(LIVE) else {}
    prev, learned = last.get("items") or {}, last.get("learned_ids") or {}
    try:
        community = approved_submissions()
    except LookupFailed as e:
        print("Submissions not read, kept as last week:", e)
        community = None
    papers = catalog + (community or [])
    empty = {"oa": [], "s2": []}
    by_title = [p for p in papers if not dois_of(p) and not any((ids.get(p["bibkey"]) or empty)[k] for k in empty)]
    ids = {p["bibkey"]: {**empty, **(ids.get(p["bibkey"]) or {}), **learned.get(p["bibkey"], {})} for p in papers}
    print(f"{len(catalog)} catalog papers, {len(community or [])} community papers", flush=True)

    oa = fetch_openalex(papers, ids)
    expected = sum(1 for p in catalog if (ids[p["bibkey"]].get("n") or [None])[0] is not None)
    got = sum(1 for p in catalog if p["bibkey"] in oa)
    print(f"OpenAlex: {got} catalog papers found ({expected} at the snapshot)", flush=True)
    if got < MIN_FOUND * expected:
        sys.exit("OpenAlex returned far fewer papers than expected; nothing was written.")
    s2, failed = fetch_s2(papers, ids)
    print(f"Semantic Scholar: {len(s2)} papers found, {failed} batches failed", flush=True)
    for p in by_title:   # no record ids from the screening: search again until both sources are known
        e = ids[p["bibkey"]]
        if not e["oa"] or not e["s2"]:
            found = find_by_title(p, oa, s2)
            if found:
                learned[p["bibkey"]] = {k: found[k] or e[k] for k in empty}

    items, held, not_found = merge(papers, prev, ids, oa, s2)
    max_cit, max_cpm = add_citation_scores(items)
    out = {x["bibkey"]: [x["citations"], x["cpm"], x["citation_score"], x["oa"], x["s2"]] for x in items}
    if community is None:
        out.update({k: v for k, v in prev.items() if k.startswith("community_")})
    before = {p["bibkey"]: (prev.get(p["bibkey"]) or [p["citations"]])[0] for p in papers}
    changed = sum(1 for x in items if x["citations"] != before[x["bibkey"]])
    head = {"updated": TODAY.isoformat(), "fields": ["citations", "per_month", "citation_score", "openalex", "semantic_scholar"],
            "max_citations": max_cit, "max_cpm": max_cpm, "found_openalex": len(oa), "found_s2": len(s2), "s2_failed_batches": failed,
            "changed": changed, "held": held, "not_found": not_found, "learned_ids": learned}
    c = lambda v: json.dumps(v, ensure_ascii=False, separators=(",", ":"))  # noqa: E731
    body = "".join(f"{c(k)}:{c(v)},\n" for k, v in head.items()) + '"items":{\n' + ",\n".join(f"{c(k)}:{c(v)}" for k, v in out.items()) + "\n}"
    tmp = LIVE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fp:
        fp.write("{\n" + body + "\n}\n")
    json.load(open(tmp, encoding="utf-8"))
    os.replace(tmp, LIVE)

    lines = [f"Citations updated {TODAY}: {len(out)} papers, {changed} changed, {len(held)} held, {len(not_found)} found in neither source.",
             f"OpenAlex {len(oa)}, Semantic Scholar {len(s2)} ({failed} batches failed)."]
    lines += [f"- held: {h['bibkey']} stays at {h['was']} (sources now say {h['now']})" for h in held]
    print("\n".join(lines))
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as fp:
            fp.write("\n".join(lines) + "\n")


if __name__ == "__main__":
    main()
