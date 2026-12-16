"""Read-only release diagnostics. No environment files or application bootstrap."""

from __future__ import annotations

import argparse
import hashlib
import json
import re
import sqlite3
import time
from collections import Counter
from contextlib import closing
from datetime import UTC, datetime
from http.client import HTTPException
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import ProxyHandler, build_opener


def probe_failure(root: Path) -> str | None:
    """Check one pinned release without exposing local paths or raw HTTP errors."""
    try:
        manifest = json.loads((root / "release.json").read_text())
        build = manifest["build_id"]
        head = manifest["head"]
        if not re.fullmatch(r"[\w-]{1,128}", build) or not isinstance(head, str) or not head:
            return "INVALID_RELEASE"
        asset = f"static/{build}/_buildManifest.js"
        expected = (root / "console/.next" / asset).read_bytes()
        if not expected:
            return "INVALID_RELEASE"
        digest = hashlib.sha256()
        for path in sorted((root / "src").rglob("*.py")):
            digest.update(path.relative_to(root / "src").as_posix().encode() + b"\0")
            digest.update(hashlib.sha256(path.read_bytes()).digest())
    except (OSError, KeyError, ValueError, TypeError):
        return "INVALID_RELEASE"

    opener = build_opener(ProxyHandler({}))
    url = "http://127.0.0.1:3000"
    try:
        with opener.open(url + "/api/console/api/runtime-identity", timeout=3) as response:
            if response.status != 200:
                return "IDENTITY_UNAVAILABLE"
            state = json.load(response)["runtime_identity"]
            if (response.headers.get("X-Trading-Partner-Web-Build") != build
                    or state["next_build_id"] != build):
                return "BUILD_MISMATCH"
            if state["schema_compatible"] is not True or state["schema_actual_heads"] != [head]:
                return "SCHEMA_MISMATCH"
            if (state["python_source_sha256_at_start"] != digest.hexdigest()
                    or state["python_source_sha256_on_disk"] != digest.hexdigest()):
                return "SOURCE_MISMATCH"
        with opener.open(url + "/_next/" + asset, timeout=3) as static:
            # A 200 from a fallback page or a truncated asset cannot prove readiness.
            if static.status != 200 or static.read(len(expected) + 1) != expected:
                return "STATIC_MISMATCH"
    except HTTPError as error:
        error.close()
        return "TEMPORARY_UNAVAILABLE" if error.code in (502, 503, 504) else "HTTP_ERROR"
    except (URLError, OSError, HTTPException):
        return "TEMPORARY_UNAVAILABLE"
    except (KeyError, ValueError, TypeError):
        return "INVALID_IDENTITY"
    return None


def ready(root: Path) -> bool:
    return probe_failure(root) is None


def review_launches(runtime: Path, start: datetime, end: datetime, now: datetime) -> dict:
    """Entry-point receipts do not prove who requested a run or whether it was delivered."""
    directory = runtime / "data" / "diagnostics" / "review-launches"
    counts: dict[str, dict[str, Counter[str]]] = {k: {} for k in ("daily", "weekly", "monthly")}
    invalid = 0
    if directory.resolve() != directory:
        return {"state": "UNAVAILABLE"}
    for path in directory.glob("*.json"):
        try:
            if path.is_symlink() or not path.is_file() or path.stat().st_size > 1024:
                raise ValueError
            item = json.loads(path.read_bytes())
            at = datetime.fromisoformat(item["started_at"])
            done = datetime.fromisoformat(item["completed_at"])
            role, status, digest = item["role"], item["status"], item["digest"]
            if (role not in counts or status not in ("EXIT_OK", "FAILED", "WARNINGS")
                    or not re.fullmatch("[a-f0-9]{64}", digest) or not at <= done <= now):
                raise ValueError
            if start <= at < end:
                counts[role].setdefault(digest, Counter())[status] += 1
        except (OSError, TypeError, KeyError, ValueError):
            invalid += 1
    return {"counts_by_digest": counts, "invalid": invalid, "attribution": "ENTRY_POINT_ONLY"}


def audit(database: Path, start: datetime, end: datetime, now: datetime) -> dict:
    if any(d.utcoffset() is None for d in (start, end, now)) or start >= end:
        raise ValueError("Expected an ordered window with time zones")
    with closing(
        sqlite3.connect(database.resolve(strict=True).as_uri() + "?mode=ro", uri=True)
    ) as db:
        db.execute("BEGIN")
        groups = {}
        for label, sql in (
            ("post_market", "SELECT completed_at, status FROM post_market_sync_runs"),
            ("review", "SELECT generated_at, status FROM trade_retro_runs"),
            ("exports", "SELECT exported_at, 'EXPORTED' FROM trade_retro_export_receipts"),
            ("delivery", "SELECT created_at, status FROM notification_outbox"),
        ):
            samples: Counter[str] = Counter()
            for stamp, outcome in db.execute(sql):
                at = datetime.fromisoformat(stamp)
                if start <= at < end and at <= now and re.fullmatch("[A-Z_]{1,32}", outcome):
                    samples[outcome] += 1
            groups[label] = dict(samples)
        rows = db.execute(
            "SELECT job_name,status,started_at,completed_at,result_code,error_code,attempt "
            "FROM operational_job_runs WHERE job_name='monitor.due' "
            "OR job_name GLOB 'post_market.*' ORDER BY julianday(started_at) DESC"
        )
        runs = []
        for job, status, at, done, result, error, attempt in rows:
            if not start <= datetime.fromisoformat(at) < end or datetime.fromisoformat(at) > now:
                continue
            if not re.fullmatch(r"monitor\.due|post_market\.[a-z_]{1,64}", job):
                continue
            codes = [v for v in (result, error) if v and re.fullmatch("[A-Z][A-Z0-9_]{0,127}", v)]
            runs.append(
                dict(
                    job=job,
                    started_at=at,
                    completed_at=done,
                    status=status,
                    attempt=attempt,
                    codes=codes,
                )
            )
    state = "NOT_DUE" if now < start else "OPEN" if now < end else "NO_RECEIPT"
    return {
        "state": "RECEIPTS" if runs else state,
        "runs": runs,
        "window_totals": groups,
        "attribution": "UNLINKED_WINDOW_COUNTS",
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("store", type=Path)
    parser.add_argument("--start", type=datetime.fromisoformat, required=True)
    parser.add_argument("--end", type=datetime.fromisoformat, required=True)
    args = parser.parse_args()
    selected = json.loads((args.store / "selection.json").read_text())
    root = args.store / selected["active"]["name"]
    before = time.monotonic()
    failure = probe_failure(root)
    now = datetime.now(UTC)
    print(
        json.dumps(
            {
                "selected_now": root.name,
                "ready": failure is None,
                "probe_failure": failure,
                "probe_ms": round((time.monotonic() - before) * 1000),
                **audit(Path(selected["database"]), args.start, args.end, now),
                "review_launches": review_launches(
                    Path(selected["runtime"]), args.start, args.end, now
                ),
            }
        )
    )
