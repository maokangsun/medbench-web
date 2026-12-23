#!/usr/bin/env python3
"""
Compile the benchmark list into compact JSON files for the MedBench Atlas Beta Web App.

Inputs (read-only):
  - search_filter/final_list/audit_master.csv : the audit master list (in-frame venues +
    high-cited preprints), with main direction and imaging domain labels
  - search_filter/data/subdir/input.jsonl     : resource and task descriptions recorded at
    full-text review, used for the display name and the task line
  - web/data/citations_manual.csv             : citation counts filled in by hand (or by a later
    lookup) for papers that have none in the master list; used only where the master list is empty
  - web/data/display_names.csv                : display names set by hand, used before any name taken from
    the resource description or the title. named_in_paper = no marks a short description written for
    papers that give their benchmark no name; the CSV export says so
  - web/data/audits.json                      : audit records under the scoring form (SCHEMA below),
    keyed by bibkey, written by the audit pipeline. Empty until the audit is run. One record:
      {"schema": "form-2026-12-10", "audited_at": "YYYY-MM-DD",
       "criteria": {"C1": {"score": 0|1|2, "status": "reported|not_reported",
                           "quote": "shortest supporting text", "loc": "p. 4, Table 2"}, ... "C16": {...}},
       "snapshot_unavailable": false,          # link check on the snapshot date
       "saturation": {"best": 92.1, "max": 100, "baseline": 25}}   # optional, extracted separately
    "status" answers, for scores below 2, whether the paper reported what the next level needs;
    C11, C12, C15 and C16 carry none. Criteria and rules: web/js/rubric.js.

Outputs (strictly inside web/data/):
  - web/data/catalog.json : every paper on the master list + citations + direction labels
  - web/data/citation_ids.json : OpenAlex and Semantic Scholar record ids per paper, matched by title
    during screening; scripts/update_citations.py looks these records up every week
  (web/data/audits.json is read only; the page also reads it to show quotes per criterion)
"""

import calendar
import csv
import datetime as dt
import difflib
import gzip
import html
import json
import math
import html
import os
import re
import unicodedata
from collections import Counter

WEB_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ROOT_DIR = os.path.dirname(WEB_DIR)
OUT_DIR = os.path.join(WEB_DIR, "data")
os.makedirs(OUT_DIR, exist_ok=True)

MASTER_CSV = os.path.join(ROOT_DIR, "search_filter", "final_list", "audit_master.csv")
WINDOW_END = "2026-10-31"  # last day of the list's time window (first public 2022-12-01 to 2026-10-31)
SUBDIR_INPUT = os.path.join(ROOT_DIR, "search_filter", "data", "subdir", "input.jsonl")
CITATIONS_SNAPSHOT = "2026-11-28"  # citation counts used for screening and in the paper; they stay fixed
CITATION_RECORDS = os.path.join(ROOT_DIR, "search_filter", "data", "records", "citations.jsonl.gz")
TITLE_LOOKUPS = os.path.join(ROOT_DIR, "search_filter", "data", "harvest", "citations", "title")
MANUAL_CITATIONS = os.path.join(OUT_DIR, "citations_manual.csv")
DISPLAY_NAMES = os.path.join(OUT_DIR, "display_names.csv")

GENERIC_HEADS = ("a ", "an ", "the ", "this ", "our ", "new ", "novel ", "dataset", "benchmark", "corpus", "large ", "first ")


# ---------- Text taken from the sources: HTML entities, LaTeX accents and mixed author formats ----------
_ACCENTS = {'"': "\u0308", "'": "\u0301", "`": "\u0300", "^": "\u0302", "~": "\u0303", "=": "\u0304", ".": "\u0307",
            "c": "\u0327", "v": "\u030c", "u": "\u0306", "H": "\u030b", "k": "\u0328", "r": "\u030a"}
_LETTERS = {"ss": "ß", "o": "ø", "O": "Ø", "l": "ł", "L": "Ł", "ae": "æ", "AE": "Æ", "aa": "å", "AA": "Å", "i": "i", "j": "j"}
_SUPER = str.maketrans("0123456789", "⁰¹²³⁴⁵⁶⁷⁸⁹")


def clean_text(s):
    """Readable text: entities decoded, LaTeX accents and simple math turned into characters."""
    s = html.unescape(html.unescape(s or ""))
    s = re.sub(r"\s+", " ", s).strip()
    s = s.replace("\\Delta", "Δ")
    s = re.sub(r"\$([^$]{1,12})\$", lambda m: re.sub(r"\^\{?(\d+)\}?", lambda n: n.group(1).translate(_SUPER), m.group(1)), s)
    if "\\" in s:
        s = re.sub(r"\\(ss|ae|AE|aa|AA|[oOlLij])(?![A-Za-z])(?:\{\})?(?:\s(?!and\b)(?=[a-z]))?", lambda m: _LETTERS[m.group(1)], s)
        accent = lambda m: unicodedata.normalize("NFC", m.group(2) + _ACCENTS[m.group(1)])
        s = re.sub(r"""\\(["'`^~=.])\s*\{?([A-Za-z])\}?""", accent, s)
        s = re.sub(r"\\([cvuHkr])(?:\{([A-Za-z])\}|\s+([A-Za-z]))",
                   lambda m: unicodedata.normalize("NFC", (m.group(2) or m.group(3)) + _ACCENTS[m.group(1)]), s)
        # Braces lost at the source: "Fran\\ccois", "\\Lukasz", "Q\\&A"
        s = re.sub(r"\\(DJ|ss|[lL])", lambda m: {"DJ": "Đ", **_LETTERS}[m.group(1)], s)
        s = re.sub(r"\\([cv])([A-Za-z])", accent, s)
        s = re.sub(r"\\([&#%_$])", r"\1", s)
    return re.sub(r"[{}]", "", s)


def clean_title(s):
    return re.sub(r"(?<!\.)\.$", "", clean_text(s))


def clean_authors(s):
    """'First Last, First Last' whatever the source used ('Last, First and ...', 'Last, F.; ...', 'A and B')."""
    s = clean_text(s)
    if not s:
        return ""
    # Affiliations: "Name (1,2)", "Name (Some University, USA)" and the numbered list after the names
    s = re.sub(r"\s*\(\s*\(1\).*$", "", s)
    s = re.sub(r"\s*\((?=[^()]*(?:\d|,|Universit|Colleg|Hospital|Institut|Centre|Center|School))[^()]*(?:\([^()]*\)[^()]*)*\)", "", s)
    people = [p.strip() for p in (s.split(";") if ";" in s else re.split(r"\s+and\s+", s)) if p.strip()]
    if len(people) == 1 and re.fullmatch(r"[^\s,]+, [^\s,]+", s):   # one author, "Last, First"
        people = [" ".join(reversed(s.split(", ")))]
    elif len(people) > 1 and sum(p.count(",") == 1 for p in people) * 2 > len(people):
        # "Last, First" or "Last, Jr., First"
        people = [" ".join([q[-1], *q[:-1]]) for q in ([x.strip() for x in p.split(",")] for p in people)]
    return ", ".join(people)


def short_head(text, max_len=40, max_words=6):
    """Leading name in 'Name: description' / 'Name, a ...' / 'Name (ABBR) ...', or None."""
    text = (text or "").strip().strip("“”\"'")
    if not text:
        return None
    m = re.match(r"^(.{2,%d}?)(?:\s*[:,—]\s|\s+\(|\s+-\s)" % max_len, text)
    head = (m.group(1) if m else (text if len(text) <= max_len else "")).strip().strip("“”\"'")
    if not head or len(head) > max_len or len(head.split()) > max_words:
        return None
    if head[0].islower() or head.lower().startswith(GENERIC_HEADS):
        return None
    return head


def display_name(title, described):
    for d in described:
        h = short_head(d.get("resource"))
        if h:
            return h
    h = short_head(title, max_len=32, max_words=4)
    if h:
        return h
    return title[:64] + ("…" if len(title) > 64 else "")


def day(s):
    """ISO date; a day past the end of the month (2025-02-29) means the last day, as in preprint_gate.py."""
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


def load_manual_citations():
    """bibkey -> (citations, looked_up date) for rows with a number filled in."""
    out = {}
    if not os.path.exists(MANUAL_CITATIONS):
        return out
    with open(MANUAL_CITATIONS, encoding="utf-8-sig") as fp:
        for r in csv.DictReader(fp):
            c = (r.get("citations") or "").strip()
            if c.isdigit():
                day = (r.get("looked_up") or "").strip()
                out[r["bibkey"].strip()] = (int(c), dt.date.fromisoformat(day) if day else dt.date.today())
    return out


def load_display_names():
    """bibkey -> (display name, unnamed) for rows with a name filled in."""
    out = {}
    if not os.path.exists(DISPLAY_NAMES):
        return out
    with open(DISPLAY_NAMES, encoding="utf-8-sig") as fp:
        for r in csv.DictReader(fp):
            bib, name = (r.get("bibkey") or "").strip(), (r.get("name") or "").strip()
            named = (r.get("named_in_paper") or "").strip().lower()
            if not name:
                continue
            if named not in ("yes", "no"):
                raise SystemExit(f"display_names.csv: named_in_paper must be yes or no for {bib}")
            out[bib] = (name, named == "no")
    return out


def norm_title(t):
    """Same normalisation as search_filter/scripts/dedup.py ntitle()."""
    t = html.unescape(html.unescape(t or ""))
    t = re.sub(r"<[^>]+>", " ", t)
    t = re.sub(r"\\[a-zA-Z]+\s*", " ", t)
    t = re.sub(r"['\u2018\u2019\u02bc`]", "", t)
    t = re.sub(r"[\u2010-\u2015\u2212]", " ", t)
    t = unicodedata.normalize("NFKD", t).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", " ", t.lower()).strip()


def same_title(a, b):
    """Title rule of the citation snapshot (search_filter/scripts/citations.py)."""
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


def write_citation_ids(rows):
    """bibkey -> record ids and per-source counts at the snapshot, one paper per line."""
    snap = {}
    with gzip.open(CITATION_RECORDS, "rt", encoding="utf-8") as fp:
        for line in fp:
            o = json.loads(line)
            snap[o["pid"]] = o
    out = {}
    for r in rows:
        o = snap.get(r["id"]) or {}
        e = {"oa": o.get("openalex_ids") or [], "s2": o.get("s2_ids") or [], "n": [o.get("openalex"), o.get("s2")]}
        # Papers with no identifier were looked up by title; the raw answers hold the record ids
        raw = os.path.join(TITLE_LOOKUPS, r["id"].replace(":", "_").replace("/", "_") + ".json")
        if not e["oa"] and not e["s2"] and os.path.exists(raw):
            t = json.load(open(raw, encoding="utf-8"))
            oa = [w for w in t["openalex"] or [] if same_title(w.get("title"), t["title"])]
            s2 = [w for w in t["s2"] or [] if same_title(w.get("title"), t["title"])]
            e = {"oa": sorted(w["id"].rsplit("/", 1)[-1] for w in oa), "s2": sorted(w["paperId"] for w in s2),
                 "n": [max((w["cited_by_count"] for w in oa), default=None), max((w["citationCount"] for w in s2), default=None)]}
        out[r["bibkey"].strip()] = e
    body = ",\n".join(f"{json.dumps(k)}:{json.dumps(v, separators=(',', ':'))}" for k, v in out.items())
    with open(os.path.join(OUT_DIR, "citation_ids.json"), "w", encoding="utf-8") as fp:
        fp.write("{\n" + body + "\n}\n")
    print(f"Built web/data/citation_ids.json ({sum(bool(e['oa'] or e['s2']) for e in out.values())} of {len(out)} papers with record ids)")


# Rule set the audit records must follow; keep equal to RUBRIC_SCHEMA in web/js/rubric.js.
SCHEMA = "form-2026-12-10"
NO_STATUS = {"C11", "C12", "C15", "C16"}

# Three equally weighted groups with fixed denominators.
GROUPS = {
    "usable": ["C1", "C2", "C3", "C4", "C5"],
    "trustworthy": ["C6", "C7", "C8", "C9", "C10", "C11"],
    "interpretable": ["C12", "C13", "C14", "C15", "C16"],
}
CRITERIA = [c for ids in GROUPS.values() for c in ids]
SATURATION_THRESHOLD = 0.1  # provisional


def load_audits():
    """bibkey -> audit record; records with another schema or missing criteria are dropped."""
    path = os.path.join(OUT_DIR, "audits.json")
    if not os.path.exists(path):
        return {}
    with open(path, encoding="utf-8") as fp:
        raw = json.load(fp) or {}
    out = {}
    for bib, rec in raw.items():
        crit = (rec or {}).get("criteria") or {}
        if rec.get("schema") != SCHEMA or any(not isinstance((crit.get(c) or {}).get("score"), int) for c in CRITERIA):
            print(f"  skipped audit record {bib}: not a complete {SCHEMA} record")
            continue
        out[bib] = rec
    return out


def derive_audit(rec):
    """Group scores (0-100), total (mean of groups) and flags from one audit record."""
    scores = {c: rec["criteria"][c]["score"] for c in CRITERIA}
    groups = {g: round(100.0 * sum(scores[c] for c in ids) / (2 * len(ids)), 1) for g, ids in GROUPS.items()}
    total = round(sum(groups.values()) / len(groups), 1)
    flags = []
    if scores["C1"] == 0:
        flags.append("not_obtainable")
    if scores["C2"] == 0:
        flags.append("not_evaluable")
    if rec.get("snapshot_unavailable"):
        flags.append("snapshot_unavailable")
    sat = rec.get("saturation") or {}
    best, top, base = (to_float(sat.get(k)) for k in ("best", "max", "baseline"))
    if None not in (best, top, base) and top - base > 0 and (top - best) / (top - base) < SATURATION_THRESHOLD:
        flags.append("saturated")
    not_reported = sum(1 for c in CRITERIA if lost_unreported(rec, c))
    return scores, groups, total, flags, not_reported


def lost_unreported(rec, c):
    """True when criterion c scored below 2 because the paper did not report what was needed."""
    r = rec["criteria"][c]
    return c not in NO_STATUS and r["score"] < 2 and r.get("status") == "not_reported"


def to_float(v):
    try:
        return float(v)
    except (TypeError, ValueError):
        return None


def main():
    with open(MASTER_CSV, encoding="utf-8-sig") as fp:
        rows = list(csv.DictReader(fp))
    described = {}
    with open(SUBDIR_INPUT, encoding="utf-8") as fp:
        for line in fp:
            o = json.loads(line)
            described[o["bibkey"]] = o.get("described") or []

    audits = load_audits()
    manual = load_manual_citations()
    names = load_display_names()
    unknown = sorted(set(names) - {r["bibkey"].strip() for r in rows})
    if unknown:
        print(f"  display_names.csv: not on the master list, ignored: {', '.join(unknown)}")

    catalog = []
    for r in rows:
        bib = r["bibkey"].strip()
        title = (r.get("title") or "").strip()
        desc = described.get(bib, [])
        name, unnamed = names.get(bib) or (display_name(title, desc), False)
        cit_raw = (r.get("citations") or "").strip()
        cit_known = cit_raw.isdigit()
        cpm = to_float(r.get("per_month"))
        cit_source = "master" if cit_known else ""
        if not cit_known and bib in manual:
            c, day = manual[bib]
            start = mid_date(r.get("first_public"))
            months = max(1.0, (day - start).days / 30.4375) if start else 1.0
            cit_raw, cit_known, cpm, cit_source = str(c), True, c / months, "manual"
        year = (r.get("year") or "").strip()
        catalog.append({
            "id": bib,
            "bibkey": bib,
            "name": clean_text(name),
            "unnamed": unnamed,
            "resource_name": name if clean_title(name) != clean_title(title) else "",
            "resource_desc": (desc[0].get("resource") or "").strip() if desc else "",
            "title": clean_title(title),
            "authors": clean_authors(r.get("authors")),
            "year": int(year) if year.isdigit() else None,
            "first_posted": (r.get("first_public") or "").strip(),
            "date_uncertain": (r.get("date_uncertain") or "").strip() == "yes",
            "half": (r.get("half") or "").strip(),
            "venue": clean_text(r.get("venue_short") or r.get("venue")),
            "venue_full": clean_text(r.get("venue")),
            "venue_type": (r.get("venue_type") or "").strip(),
            "doi": (r.get("doi") or "").strip(),
            "arxiv": (r.get("arxiv") or "").strip(),
            "url": (r.get("url") or "").strip(),
            "category": (r.get("main_direction") or "other").strip(),
            "imaging_domain": (r.get("imaging_domain") or "none").strip(),
            "multi_direction": (r.get("multi_direction") or "").strip() == "yes",
            "tier": (r.get("tier") or "in_frame").strip(),
            "task": (desc[0].get("task") or "").strip() if desc else "",
            "fulltext_version": (r.get("fulltext_version") or "").strip(),
            "data_access": "not_stated",
            "citations": int(cit_raw) if cit_known else 0,
            "cit_known": cit_known,
            "cit_source": cit_source,
            "cpm": round(cpm, 2) if cpm is not None else 0.0,
            "audit_status": "pending",
            "llm_score": None,
            "group_scores": None,
            "criteria_scores": None,
            "flags": [],
            "n_not_reported": 0,
            "modalities": [],
        })
        if bib in audits:
            scores, groups, total, flags, n_nr = derive_audit(audits[bib])
            catalog[-1].update({
                "audit_status": "audited",
                "llm_score": total,
                "group_scores": groups,
                "criteria_scores": scores,
                "flags": flags,
                "n_not_reported": n_nr,
            })

    # Corpus-level log normalization for the citation impact index
    max_cit, max_cpm = add_citation_scores(catalog)

    summary = {
        "generated_at": dt.datetime.now().isoformat(timespec="seconds"),
        "source_list": "search_filter/final_list/audit_master.csv",
        "window_end": WINDOW_END,
        "total_papers": len(catalog),
        "audit_schema": SCHEMA,
        "audited_count": sum(1 for x in catalog if x["audit_status"] == "audited"),
        "citations_snapshot": CITATIONS_SNAPSHOT,
        "citations_matched": sum(1 for x in catalog if x["cit_known"]),
        "citations_manual": sum(1 for x in catalog if x["cit_source"] == "manual"),
        "max_citations": max_cit,
        "max_cpm": max_cpm,
        "by_category": dict(Counter(x["category"] for x in catalog)),
        "by_imaging_domain": dict(Counter(x["imaging_domain"] for x in catalog if x["imaging_domain"] != "none")),
        "by_year": dict(sorted(Counter(str(x["year"]) for x in catalog if x["year"]).items())),
        "by_tier": dict(Counter(x["tier"] for x in catalog)),
        # Per criterion: how many audited papers scored 2 / 1 / 0, and how many lost points as "not reported"
        "dim_distribution": {
            c: {
                **{str(k): sum(1 for x in catalog if x["criteria_scores"] and x["criteria_scores"][c] == k) for k in (2, 1, 0)},
                "not_reported": sum(1 for r in audits.values() if lost_unreported(r, c)),
            }
            for c in CRITERIA
        } if audits else {},
    }

    with open(os.path.join(OUT_DIR, "catalog.json"), "w", encoding="utf-8") as fp:
        json.dump({"meta": summary, "items": catalog}, fp, ensure_ascii=False, separators=(",", ":"))

    write_citation_ids(rows)
    print(f"Built web/data/catalog.json ({len(catalog)} papers, {summary['citations_matched']} with citations)")
    print(f"Read web/data/audits.json ({len(audits)} audit records; the file is not modified)")


if __name__ == "__main__":
    main()
