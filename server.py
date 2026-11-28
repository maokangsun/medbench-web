#!/usr/bin/env python3
"""
Lightweight zero-dependency local server for MedBench Atlas (Beta).
Serves static files from /web and persists live community ratings & submitted
benchmarks to web/data/community_state.json via clean JSON REST endpoints.

Usage:
    python3 web/server.py --port 8765
"""

import argparse
import datetime as dt
import json
import os
import re
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

WEB_DIR = os.path.dirname(os.path.abspath(__file__))
DATA_DIR = os.path.join(WEB_DIR, "data")
STATE_PATH = os.path.join(DATA_DIR, "community_state.json")
SEED_PATH = os.path.join(DATA_DIR, "seed_community.json")
STATE_LOCK = threading.Lock()


def load_state():
    if os.path.exists(STATE_PATH):
        try:
            with open(STATE_PATH, encoding="utf-8") as fp:
                data = json.load(fp)
            if isinstance(data, dict):
                data.setdefault("reviews", {})
                data.setdefault("submitted", [])
                return data
        except Exception:
            pass
    if os.path.exists(SEED_PATH):
        with open(SEED_PATH, encoding="utf-8") as fp:
            seed = json.load(fp)
        save_state(seed)
        return seed
    return {"reviews": {}, "submitted": []}


def save_state(state):
    os.makedirs(DATA_DIR, exist_ok=True)
    tmp = STATE_PATH + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fp:
        json.dump(state, fp, ensure_ascii=False, indent=2)
    os.replace(tmp, STATE_PATH)


def slugify_bibkey(name, year):
    clean = re.sub(r"[^a-z0-9]+", "", (name or "custom").lower())[:14] or "custom"
    ts = dt.datetime.now().strftime("%H%M%S")
    return f"community_{year or 2026}_{clean}_{ts}"


class AtlasHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=WEB_DIR, **kwargs)

    def _send_json(self, code, payload):
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _read_json(self):
        length = int(self.headers.get("Content-Length", "0"))
        if length <= 0 or length > 2_000_000:
            return {}
        raw = self.rfile.read(length)
        return json.loads(raw.decode("utf-8"))

    def do_GET(self):
        parsed = urlparse(self.path)
        if parsed.path == "/api/state":
            with STATE_LOCK:
                state = load_state()
            self._send_json(200, {"ok": True, "backend": "python-file-store", **state})
            return
        if parsed.path == "/api/health":
            self._send_json(200, {"ok": True, "service": "medbench-atlas-beta"})
            return
        super().do_GET()

    def do_POST(self):
        parsed = urlparse(self.path)
        try:
            payload = self._read_json()
        except Exception as e:
            self._send_json(400, {"ok": False, "error": f"Invalid JSON: {e}"})
            return

        if parsed.path == "/api/rate":
            bibkey = str(payload.get("bibkey") or "").strip()
            scores = payload.get("scores") or {}
            if not bibkey:
                self._send_json(400, {"ok": False, "error": "Missing bibkey"})
                return
            try:
                cl = max(1.0, min(5.0, float(scores.get("clinical", 3))))
                tr = max(1.0, min(5.0, float(scores.get("trust", 3))))
                us = max(1.0, min(5.0, float(scores.get("usability", 3))))
                di = max(1.0, min(5.0, float(scores.get("discrimination", 3))))
            except (TypeError, ValueError):
                self._send_json(400, {"ok": False, "error": "Scores must be numeric 1-5"})
                return

            review = {
                "id": f"rev-{dt.datetime.now().strftime('%Y%m%d%H%M%S%f')}",
                "reviewer": (str(payload.get("reviewer") or "").strip()[:60]) or "Anonymous Reviewer",
                "role": (str(payload.get("role") or "Medical AI Researcher").strip()[:40]),
                "affiliation": (str(payload.get("affiliation") or "").strip()[:80]),
                "scores": {"clinical": cl, "trust": tr, "usability": us, "discrimination": di},
                "overall": round(20.0 * (cl + tr + us + di) / 4.0, 1),
                "comment": str(payload.get("comment") or "").strip()[:600],
                "created_at": dt.date.today().isoformat(),
                "is_demo": False,
            }
            with STATE_LOCK:
                state = load_state()
                state["reviews"].setdefault(bibkey, []).insert(0, review)
                save_state(state)
            self._send_json(200, {"ok": True, "review": review})
            return

        if parsed.path == "/api/submit":
            name = str(payload.get("name") or "").strip()
            title = str(payload.get("title") or "").strip()
            if not name or not title:
                self._send_json(400, {"ok": False, "error": "Benchmark name and paper title are required"})
                return
            year = int(payload.get("year") or 2026)
            bibkey = slugify_bibkey(name, year)
            citations = max(0, int(payload.get("citations") or 0))
            record = {
                "id": bibkey,
                "bibkey": bibkey,
                "name": name[:120],
                "resource_name": name[:120],
                "title": title[:300],
                "year": year,
                "first_posted": dt.date.today().isoformat(),
                "venue": str(payload.get("venue") or "Community Submission").strip()[:120],
                "doi": str(payload.get("doi") or "").strip()[:160],
                "repo_url": str(payload.get("repo_url") or "").strip()[:240],
                "category": str(payload.get("category") or "临床诊疗").strip(),
                "role": str(payload.get("role") or "benchmark 或挑战赛").strip(),
                "tier": str(payload.get("tier") or "community_submitted").strip(),
                "task": str(payload.get("task") or "").strip()[:400],
                "tags": ["community_submitted"],
                "llm_evaluated": bool(payload.get("llm_evaluated", True)),
                "language_component": True,
                "items_released": bool(payload.get("items_released", True)),
                "data_access": str(payload.get("data_access") or "public"),
                "citations": citations,
                "cit_known": citations > 0,
                "cpm": round(citations / 1.0, 2),
                "citation_score": float(payload.get("citation_score") or 0.0),
                "audit_status": "self_audited" if payload.get("llm_score") is not None else "community_pending",
                "llm_score": payload.get("llm_score"),
                "domain_scores": payload.get("domain_scores"),
                "n_scored_dims": int(payload.get("n_scored_dims") or 0),
                "modalities": payload.get("modalities") or ["text"],
                "highlights": payload.get("highlights") or [],
                "submitted_by": str(payload.get("submitted_by") or "Community Contributor").strip()[:80],
                "submitted_at": dt.date.today().isoformat(),
                "self_audit_dimensions": payload.get("self_audit_dimensions") or {},
                "quotes": {
                    "resource": str(payload.get("task") or "").strip()[:300],
                    "test_rule": "",
                    "reference": "",
                    "result": "",
                },
            }
            with STATE_LOCK:
                state = load_state()
                state["submitted"].insert(0, record)
                save_state(state)
            self._send_json(200, {"ok": True, "item": record})
            return

        self._send_json(404, {"ok": False, "error": "Unknown API endpoint"})

    def log_message(self, fmt, *args):
        # Keep console output clean
        return


def main():
    parser = argparse.ArgumentParser(description="Run MedBench Atlas Beta Server")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8765)
    args = parser.parse_args()
    srv = ThreadingHTTPServer((args.host, args.port), AtlasHandler)
    print(f"MedBench Atlas Beta running at http://{args.host}:{args.port}")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down.")


if __name__ == "__main__":
    main()
