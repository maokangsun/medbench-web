#!/usr/bin/env python3
"""
Compile real medbench-audit data (read-only from ../data/) into compact JSON files
for the MedBench Atlas Beta Web App inside web/data/.

Outputs (strictly inside web/data/):
  - web/data/catalog.json         : All 2,138 medical AI benchmark papers + citations + audit summaries
  - web/data/audits.json          : Full 21-dimension v1.4/v1.5 audit facts, scores & verbatim quotes (70 papers)
                                    + v0.8 pilot audit records (10 papers)
  - web/data/seed_community.json  : Clearly-marked beta demo community reviews across all 9 directions
"""

import csv
import datetime as dt
import glob
import hashlib
import json
import math
import os
import re
from collections import Counter

WEB_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ROOT_DIR = os.path.dirname(WEB_DIR)
OUT_DIR = os.path.join(WEB_DIR, "data")
os.makedirs(OUT_DIR, exist_ok=True)

SNAPSHOT_DATE = dt.date(2026, 11, 1)

# --- Exact v1.5 scoring rules mirrored from scripts/audit_rules.py ---
NA = "NA"
DOMAINS = {
    "CV": ["CV2", "CV3"],
    "DP": ["DP1", "DP2", "DP3", "DP4"],
    "RS": ["RS1", "RS2", "RS3", "RS4", "RS5", "RS6", "RS7"],
    "EV": ["EV1", "EV2", "EV3", "EV4", "EV5"],
    "TR": ["TR1", "TR2", "TR3"],
}
ALL_DIMS = [d for dims in DOMAINS.values() for d in dims]


def score_v15(f, has_cv3=True):
    s = {}
    s["CV2"] = 2 if f.get("clinician_baseline") or f.get("real_world_validation") else (1 if f.get("clinician_judged_relevance") else 0)
    if has_cv3 and "reference_baseline" in f:
        s["CV3"] = {"none": 0, "trivial": 1, "input_ablation": 2}[f["reference_baseline"]]
    else:
        s["CV3"] = NA
    s["DP1"] = (2 if f.get("period_or_version_stated") else 1) if f.get("source_named") else 0
    s["DP2"] = {"none": 0, "criteria": 1, "criteria_with_counts": 2}[f["selection_detail"]]
    people = f.get("human_subject_data", False)
    s["DP3"] = {"none": 0, "partial": 1, "quantitative": 2}[f["demographics"]] if people else NA
    s["DP4"] = (int(bool(f.get("ethics_statement"))) + int(bool(f.get("privacy_statement")))) if people else NA
    new = bool(f.get("new_human_reference_work"))
    s["RS1"] = {"none": 0, "advice_only": 1, "sample": 1, "all": 2}[f["clinician_check"]] if new else NA
    s["RS2"] = (int(f.get("annotator_n") is not None) + int(bool(f.get("annotator_profession")))) if new else NA
    s["RS3"] = {"not_stated": 0, "one": 0, "multi_some": 1, "multi_all": 2}[f["readers_per_item"]] if new else NA
    s["RS4"] = {"none": 0, "described": 1, "full_available": 2}[f["annotation_protocol"]] if new else NA
    s["RS5"] = {"none": 0, "raw_or_qualitative": 1, "statistic": 2}[f["agreement"]] if new else NA
    s["RS6"] = {"none": 0, "discussion": 1, "explicit_rule": 2}[f["disagreement_rule"]] if new and f.get("readers_per_item") in ("multi_some", "multi_all") else NA
    s["RS7"] = {"none": 0, "sample_or_nonclinician": 1, "all_clinician": 2}[f["automated_check"]] if f.get("automated_reference") != "none" else NA
    design, unit = f.get("eval_design"), f.get("split_unit")
    if design == "not_stated":
        s["EV1"] = 0
    elif design == "test_only":
        s["EV1"] = 2 if f.get("leakage_control") else 1
    else:
        s["EV1"] = 2 if f.get("leakage_control") or unit in ("patient_or_subject", "site") else 1
    s["EV2"] = {"none": 0, "shift_or_perturbation": 1, "independent_external": 2}[f["external_evaluation"]]
    s["EV3"] = {"none": 0, "variability": 1, "interval_or_test": 2}[f["uncertainty"]]
    s["EV4"] = {"none": 0, "non_demographic": 1, "demographic_or_site": 2}[f["subgroup_analysis"]]
    s["EV5"] = {"none": 0, "partial": 1, "validated": 2}[f["scorer_validation"]] if f.get("scorer_type") != "deterministic" else NA
    s["TR1"] = {"public": 2, "registered": 2, "on_request": 1, "not_available": 0, "not_stated": 0}[f["data_access"]]
    s["TR2"] = {"none": 0, "model_only": 1, "evaluation": 2}[f["code_available"]]
    s["TR3"] = {"none": 0, "generic": 1, "specific": 2}[f["limitations"]]
    return s


def summarize_scores(dim_scores):
    domain_pct = {}
    for dom, dims in DOMAINS.items():
        vals = [dim_scores[d] for d in dims if isinstance(dim_scores.get(d), int)]
        domain_pct[dom] = round(100.0 * sum(vals) / (2 * len(vals)), 1) if vals else None
    all_vals = [dim_scores[d] for d in ALL_DIMS if isinstance(dim_scores.get(d), int)]
    overall = round(100.0 * sum(all_vals) / (2 * len(all_vals)), 1) if all_vals else None
    return overall, domain_pct, len(all_vals)


def parse_date(date_str, year_str):
    s = (date_str or "").strip()
    m = re.match(r"^(\d{4})-(\d{2})-(\d{2})", s)
    if m:
        try:
            return dt.date(int(m.group(1)), int(m.group(2)), int(m.group(3)))
        except ValueError:
            pass
    m = re.match(r"^(\d{4})-(\d{2})", s)
    if m:
        try:
            return dt.date(int(m.group(1)), int(m.group(2)), 15)
        except ValueError:
            pass
    if year_str and str(year_str).isdigit():
        return dt.date(int(year_str), 6, 15)
    return dt.date(2025, 1, 1)


def load_citation_caches():
    oa = {}
    oa_path = os.path.join(ROOT_DIR, "data", "tier", "openalex_cache.jsonl")
    if os.path.exists(oa_path):
        with open(oa_path, encoding="utf-8") as fp:
            for line in fp:
                o = json.loads(line)
                val = o.get("value")
                if isinstance(val, dict) and val.get("cited") is not None:
                    oa[o["key"].strip().lower()] = int(val["cited"])
    s2 = {}
    s2_path = os.path.join(ROOT_DIR, "data", "tier", "s2_cache.jsonl")
    if os.path.exists(s2_path):
        with open(s2_path, encoding="utf-8") as fp:
            for line in fp:
                o = json.loads(line)
                val = o.get("value")
                if isinstance(val, dict) and val.get("cited") is not None:
                    s2[o["key"].strip().lower()] = int(val["cited"])
    return oa, s2


def load_audits():
    audits = {}
    sources = [
        ("v1.5_gt", os.path.join(ROOT_DIR, "data", "audit", "gt")),
        ("v1.5_test", os.path.join(ROOT_DIR, "data", "audit", "claude_v1.5_test")),
    ]
    for src_tag, folder in sources:
        if not os.path.isdir(folder):
            continue
        for path in sorted(glob.glob(os.path.join(folder, "*.json"))):
            bib = os.path.basename(path)[:-5]
            with open(path, encoding="utf-8") as fp:
                rec = json.load(fp)
            facts = rec.get("facts", {})
            has_cv3 = "reference_baseline" in facts
            dim_scores = score_v15(facts, has_cv3=has_cv3)
            overall, domain_pct, n_scored = summarize_scores(dim_scores)
            desc = rec.get("descriptors", {})
            evid = rec.get("evidence", {})
            audits[bib] = {
                "schema": "v1.5" if has_cv3 else "v1.4",
                "source": src_tag,
                "llm_score": overall,
                "domain_scores": domain_pct,
                "n_scored_dims": n_scored,
                "dimensions": dim_scores,
                "evidence": {d: evid.get(d) for d in ALL_DIMS if evid.get(d)},
                "descriptors": {
                    "resource_type": desc.get("resource_type"),
                    "data_relation": desc.get("data_relation") or [],
                    "modalities": desc.get("modalities") or [],
                    "input_modalities": desc.get("input_modalities") or [],
                    "item_composition": desc.get("item_composition"),
                    "task_types": desc.get("task_types") or [],
                    "clinical_stage": desc.get("clinical_stage") or [],
                    "specialties": desc.get("specialties") or [],
                    "languages": desc.get("languages") or [],
                    "data_origin": desc.get("data_origin") or [],
                    "countries": desc.get("countries") or [],
                    "n_centers": desc.get("n_centers"),
                    "n_patients": desc.get("n_patients"),
                    "n_items": desc.get("n_items"),
                    "n_test_items": desc.get("n_test_items"),
                    "interaction": desc.get("interaction"),
                    "n_methods_evaluated": desc.get("n_methods_evaluated"),
                    "metrics": desc.get("metrics") or [],
                    "best_result": desc.get("best_result"),
                    "evaluated_llms": desc.get("evaluated_llms") or [],
                    "generator_models": desc.get("generator_models") or [],
                    "generator_overlap": desc.get("generator_overlap"),
                    "judge_models": desc.get("judge_models") or [],
                    "judge_overlap": desc.get("judge_overlap"),
                    "llm_eval_disclosure": desc.get("llm_eval_disclosure") or [],
                },
                "key_facts": {
                    "reference_sources": facts.get("reference_sources") or [],
                    "clinician_check": facts.get("clinician_check"),
                    "annotator_n": facts.get("annotator_n"),
                    "annotator_profession": facts.get("annotator_profession") or [],
                    "readers_per_item": facts.get("readers_per_item"),
                    "agreement": facts.get("agreement"),
                    "agreement_value": facts.get("agreement_value"),
                    "automated_reference": facts.get("automated_reference"),
                    "eval_design": facts.get("eval_design"),
                    "split_unit": facts.get("split_unit"),
                    "leakage_control": facts.get("leakage_control"),
                    "external_evaluation": facts.get("external_evaluation"),
                    "data_access": facts.get("data_access"),
                    "code_available": facts.get("code_available"),
                    "license_stated": facts.get("license_stated"),
                },
            }

    # Also ingest the 10 iconic pilot v0.8 records (only if not already in v1.4/v1.5)
    pilot_path = os.path.join(ROOT_DIR, "data", "pilot", "ground_truth.csv")
    if os.path.exists(pilot_path):
        v08_dims = ["C1", "C2", "C3", "C4", "C5", "A1", "A2", "A3", "A4", "L2", "L3", "K1", "U1", "U4"]
        with open(pilot_path, encoding="utf-8-sig") as fp:
            for row in csv.DictReader(fp):
                bib = row["bibkey"].strip()
                if bib in audits:
                    continue
                dims = {}
                for d in v08_dims:
                    v = (row.get(d) or "").strip()
                    dims[d] = int(v) if v.isdigit() else NA
                vals = [v for v in dims.values() if isinstance(v, int)]
                overall = round(100.0 * sum(vals) / (2 * len(vals)), 1) if vals else None
                # Approximate domain mapping for visual radar compatibility (clearly marked pilot_v08)
                def avg_of(keys):
                    vs = [dims[k] for k in keys if isinstance(dims.get(k), int)]
                    return round(100.0 * sum(vs) / (2 * len(vs)), 1) if vs else None
                domain_pct = {
                    "CV": avg_of(["U1"]),
                    "DP": avg_of(["K1", "L3"]),
                    "RS": avg_of(["C1", "C2", "C3", "C4", "C5", "A1", "L2"]),
                    "EV": avg_of(["A2", "A3", "A4"]),
                    "TR": avg_of(["U4"]),
                }
                audits[bib] = {
                    "schema": "pilot_v0.8",
                    "source": "pilot_gt_v0.8",
                    "llm_score": overall,
                    "domain_scores": domain_pct,
                    "n_scored_dims": len(vals),
                    "dimensions": dims,
                    "evidence": {},
                    "descriptors": {
                        "resource_type": row.get("unit_type") or "benchmark",
                        "modalities": [x for x in (row.get("modality") or "").split("|") if x],
                        "task_types": [x for x in (row.get("answer_format") or "").split("|") if x],
                        "clinical_stage": [x for x in (row.get("scenario") or "").split("|") if x],
                        "specialties": [],
                        "data_origin": [x for x in (row.get("input_source") or "").split("|") if x],
                        "interaction": row.get("interaction") or "static",
                        "metrics": [x for x in (row.get("evaluation_protocol") or "").split("|") if x],
                    },
                    "key_facts": {
                        "reference_sources": [x for x in (row.get("gold_source") or "").split("|") if x],
                        "annotator_n": int(row["n_clinicians"]) if (row.get("n_clinicians") or "").isdigit() else None,
                        "verification_fraction": float(row["verification_fraction"]) if row.get("verification_fraction") else None,
                        "data_access": "public" if dims.get("U4") == 2 else ("on_request" if dims.get("U4") == 1 else "not_stated"),
                    },
                }
    return audits


def build_seed_community(catalog, audits):
    """
    Create realistic, clearly-labeled beta demo community ratings (is_demo=True)
    across all 9 medical directions so every direction's Human Score, Total Score,
    and Top Recommendations can be explored immediately out of the box.
    """
    reviews_by_bib = {}
    by_cat = {}
    for item in catalog:
        by_cat.setdefault(item["category"], []).append(item)

    reviewers = [
        ("Dr. Lin Chen", "Clinician", "Attending Physician · Internal Medicine"),
        ("Prof. Sarah Miller", "Medical AI Researcher", "Biomedical Informatics"),
        ("Dr. Kenji Sato", "Clinician", "Radiologist · Academic Medical Center"),
        ("Alex Rivera", "AI Engineer", "Clinical NLP & Evaluation"),
        ("Dr. Wei Zhang", "Clinician", "Pathology & Diagnostics"),
        ("Maya Patel", "Medical AI Researcher", "Health ML Safety"),
        ("Dr. Hannah Brooks", "Clinician", "Emergency Medicine"),
        ("Jun Li", "AI Engineer", "Multimodal Medical VLM"),
    ]

    comment_templates = {
        "high_audit": [
            "Strong clinician verification protocol and transparent selection criteria; one of our go-to benchmarks in this direction.",
            "Well-documented reference standard with clear leakage prevention. Solid choice for reproducible model comparisons.",
            "High methodological rigor compared to peers—explicitly states annotator credentials and evaluation splits.",
        ],
        "high_cit": [
            "Widely adopted baseline across recent medical AI papers; great for comparability, though watch for potential saturation.",
            "Essential community anchor benchmark—easy to compare against frontier models, works best paired with a newer clinical audit set.",
            "Very broad community adoption and clear task framing; useful standard reference in evaluation suites.",
        ],
        "balanced": [
            "Practical clinical framing and clean task specification; additional multi-center external validation would strengthen it further.",
            "Good balance of clinical relevance and reproducible evaluation setup for this sub-domain.",
            "Useful benchmark with clear data provenance; straightforward to integrate into evaluation harnesses.",
        ],
    }

    selected_bibs = set()
    # Select top audited + top cited in EVERY category (so all 9 directions are richly populated)
    for cat, items in by_cat.items():
        audited_items = sorted([x for x in items if x["llm_score"] is not None], key=lambda x: (x["llm_score"], x["citations"]), reverse=True)
        cited_items = sorted(items, key=lambda x: x["citations"], reverse=True)
        for x in audited_items[:4]:
            selected_bibs.add(x["bibkey"])
        for x in cited_items[:3]:
            selected_bibs.add(x["bibkey"])

    # Also ensure top 15 overall cited benchmarks get demo reviews
    for x in sorted(catalog, key=lambda x: x["citations"], reverse=True)[:15]:
        selected_bibs.add(x["bibkey"])

    by_bib = {x["bibkey"]: x for x in catalog}
    for bib in sorted(selected_bibs):
        item = by_bib[bib]
        h = int(hashlib.md5(bib.encode("utf-8")).hexdigest()[:8], 16)
        n_reviews = 2 + (h % 4)  # 2 to 5 demo reviews
        llm = item["llm_score"]
        cit = item["citations"]
        # Deterministic realistic scores grounded gently in real audit / openness / citation signals
        base = 3.55
        if llm is not None:
            base = 2.6 + (llm / 100.0) * 2.35
        elif cit >= 500:
            base = 4.25
        elif cit >= 100:
            base = 3.95
        elif cit >= 20:
            base = 3.70
        if item.get("items_released"):
            base += 0.15

        item_reviews = []
        for i in range(n_reviews):
            rh = int(hashlib.md5(f"{bib}:{i}".encode("utf-8")).hexdigest()[:8], 16)
            name, role, affil = reviewers[(rh + i) % len(reviewers)]
            def jitter(shift):
                raw = base + (((rh >> shift) % 11) - 5) * 0.12
                return round(max(1.5, min(5.0, raw)) * 2) / 2  # half-star increments

            clinical = jitter(0)
            trust = jitter(4)
            usability = jitter(8)
            discrimination = jitter(12)
            kind = "high_audit" if (llm is not None and llm >= 60) else ("high_cit" if cit >= 150 else "balanced")
            comment = comment_templates[kind][(rh >> 16) % len(comment_templates[kind])]
            days_ago = 3 + (rh % 45)
            created = (dt.date(2026, 11, 25) - dt.timedelta(days=days_ago)).isoformat()
            item_reviews.append({
                "id": f"seed-{bib}-{i+1}",
                "reviewer": name,
                "role": role,
                "affiliation": affil,
                "scores": {
                    "clinical": clinical,
                    "trust": trust,
                    "usability": usability,
                    "discrimination": discrimination,
                },
                "overall": round(20.0 * (clinical + trust + usability + discrimination) / 4.0, 1),
                "comment": comment,
                "created_at": created,
                "is_demo": True,
            })
        reviews_by_bib[bib] = item_reviews
    return reviews_by_bib


def main():
    oa, s2 = load_citation_caches()
    audits = load_audits()

    csv_path = os.path.join(ROOT_DIR, "data", "final", "benchmarks_final.csv")
    with open(csv_path, encoding="utf-8-sig") as fp:
        rows = list(csv.DictReader(fp))

    catalog = []
    for r in rows:
        bib = r["bibkey"].strip()
        doi = (r.get("doi") or "").strip()
        doi_l = doi.lower()

        cit_vals = []
        if r.get("citations") and r["citations"].strip().isdigit():
            cit_vals.append(int(r["citations"].strip()))
        if doi_l:
            if doi_l in oa:
                cit_vals.append(oa[doi_l])
            if ("doi:" + doi_l) in s2:
                cit_vals.append(s2["doi:" + doi_l])
            if doi_l.startswith("10.48550/arxiv."):
                aid = "arxiv:" + doi_l.replace("10.48550/arxiv.", "")
                if aid in s2:
                    cit_vals.append(s2[aid])
        citations = max(cit_vals) if cit_vals else 0
        cit_known = bool(cit_vals)

        pub_date = parse_date(r.get("first_posted"), r.get("year"))
        months_alive = max(1.0, (SNAPSHOT_DATE - pub_date).days / 30.4375)
        if r.get("citations_per_month"):
            try:
                cpm = round(float(r["citations_per_month"]), 2)
            except ValueError:
                cpm = round(citations / months_alive, 2)
        else:
            cpm = round(citations / months_alive, 2)

        audit = audits.get(bib)
        res_name = (r.get("resource_name") or "").strip()
        title = (r.get("title") or "").strip()
        display_name = res_name if res_name else (title[:64] + ("…" if len(title) > 64 else ""))

        # Extract compact highlights for table & recommendation badges
        highlights = []
        modalities = []
        data_access = "public" if r.get("items_released") == "True" else "not_stated"
        if audit:
            dims = audit["dimensions"]
            modalities = audit["descriptors"].get("modalities", [])[:4]
            if audit["schema"].startswith("v1."):
                data_access = audit["key_facts"].get("data_access") or data_access
                if dims.get("RS1") == 2:
                    highlights.append("clinician_full")
                if dims.get("RS3") == 2:
                    highlights.append("multi_annotator")
                if dims.get("RS5") == 2:
                    highlights.append("agreement_stat")
                if dims.get("CV2") == 2:
                    highlights.append("clinical_baseline")
                if dims.get("EV1") == 2:
                    highlights.append("leakage_guard")
                if dims.get("EV2") == 2:
                    highlights.append("external_val")
                if dims.get("TR1") == 2:
                    highlights.append("open_data")
                if dims.get("TR2") == 2:
                    highlights.append("eval_code")
            else:
                # pilot v0.8
                if dims.get("C3") == 2:
                    highlights.append("clinician_full")
                if dims.get("C4") == 2:
                    highlights.append("multi_annotator")
                if dims.get("A1") == 2 or dims.get("A3") == 2:
                    highlights.append("agreement_stat")
                if dims.get("U4") == 2:
                    highlights.append("open_data")

        catalog.append({
            "id": r.get("benchmark_id", bib).strip() or bib,
            "bibkey": bib,
            "name": display_name,
            "resource_name": res_name,
            "title": title,
            "year": int(r["year"]) if (r.get("year") or "").isdigit() else None,
            "first_posted": (r.get("first_posted") or "").strip(),
            "venue": (r.get("venue") or "").strip(),
            "doi": doi,
            "category": (r.get("medical_category") or "其他医学").strip(),
            "role": (r.get("benchmark_role") or "").strip(),
            "tier": (r.get("evidence_tier") or "peer_reviewed").strip(),
            "task": (r.get("task") or "").strip(),
            "tags": [t for t in (r.get("tags") or "").split(";") if t],
            "llm_evaluated": r.get("llm_evaluated") == "True",
            "language_component": r.get("language_component") == "True",
            "items_released": r.get("items_released") == "True",
            "data_access": data_access,
            "citations": citations,
            "cit_known": cit_known,
            "cpm": cpm,
            "audit_status": audit["schema"] if audit else "pending",
            "llm_score": audit["llm_score"] if audit else None,
            "domain_scores": audit["domain_scores"] if audit else None,
            "n_scored_dims": audit["n_scored_dims"] if audit else 0,
            "modalities": modalities,
            "highlights": highlights,
            "quotes": {
                "resource": (r.get("resource_quote") or "").strip(),
                "test_rule": (r.get("test_rule_quote") or "").strip(),
                "reference": (r.get("reference_quote") or "").strip(),
                "result": (r.get("result_quote") or "").strip(),
            },
        })

    # Compute corpus-level max citations & max cpm for transparent log normalization
    max_cit = max((x["citations"] for x in catalog), default=1)
    max_cpm = max((x["cpm"] for x in catalog), default=1.0)
    log_max_cit = math.log10(1 + max_cit)
    log_max_cpm = math.log10(1 + max_cpm)
    for x in catalog:
        c_norm = 100.0 * math.log10(1 + x["citations"]) / log_max_cit if log_max_cit > 0 else 0.0
        v_norm = 100.0 * math.log10(1 + x["cpm"]) / log_max_cpm if log_max_cpm > 0 else 0.0
        x["citation_score"] = round(0.65 * c_norm + 0.35 * v_norm, 1)

    # Corpus summary stats for fast rendering & analytics tab
    dim_dist = {}
    for d in ALL_DIMS:
        cnt = Counter()
        for bib, a in audits.items():
            if not a["schema"].startswith("v1."):
                continue
            v = a["dimensions"].get(d, NA)
            cnt[str(v)] += 1
        dim_dist[d] = dict(cnt)

    summary = {
        "generated_at": dt.datetime.now().isoformat(timespec="seconds"),
        "snapshot_date": SNAPSHOT_DATE.isoformat(),
        "total_papers": len(catalog),
        "distinct_benchmarks": len({x["id"] for x in catalog}),
        "audited_v15_count": sum(1 for x in catalog if x["audit_status"].startswith("v1.")),
        "audited_pilot_count": sum(1 for x in catalog if x["audit_status"] == "pilot_v0.8"),
        "citations_matched": sum(1 for x in catalog if x["cit_known"]),
        "max_citations": max_cit,
        "max_cpm": max_cpm,
        "by_category": dict(Counter(x["category"] for x in catalog)),
        "by_year": dict(sorted(Counter(str(x["year"]) for x in catalog if x["year"]).items())),
        "by_tier": dict(Counter(x["tier"] for x in catalog)),
        "by_role": dict(Counter(x["role"] for x in catalog)),
        "dim_distribution": dim_dist,
    }

    seed_community = build_seed_community(catalog, audits)

    with open(os.path.join(OUT_DIR, "catalog.json"), "w", encoding="utf-8") as fp:
        json.dump({"meta": summary, "items": catalog}, fp, ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(OUT_DIR, "audits.json"), "w", encoding="utf-8") as fp:
        json.dump(audits, fp, ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(OUT_DIR, "seed_community.json"), "w", encoding="utf-8") as fp:
        json.dump({"reviews": seed_community, "submitted": []}, fp, ensure_ascii=False, indent=2)

    print(f"Built web/data/catalog.json ({len(catalog)} benchmarks, {summary['audited_v15_count']} v1.4/1.5 audited, {summary['audited_pilot_count']} pilot v0.8)")
    print(f"Built web/data/audits.json ({len(audits)} detailed audit records)")
    print(f"Built web/data/seed_community.json ({len(seed_community)} seeded benchmarks, {sum(len(v) for v in seed_community.values())} demo reviews)")


if __name__ == "__main__":
    main()
