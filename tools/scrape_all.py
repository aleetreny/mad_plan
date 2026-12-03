"""Run every scraper in an isolated subprocess, merge feeds and build the web outputs.

Design goals:
  - One flaky source can never break the pipeline: each scraper runs in its own
    subprocess with a hard timeout and a single retry.
  - A failed or empty scrape never destroys data: the previous per-source output
    is restored, so the merge always works with the last good snapshot.
  - The merge step re-applies category normalization, geocoding (rate limited and
    capped) and finally emits the slim web feeds consumed by the frontend.
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import shutil
import signal
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta, timezone
from pathlib import Path

try:
    from .normalization import (
        is_current_plan_record,
        is_recent_news_record,
        merge_news_records,
        merge_plan_records,
        utc_now_iso,
        validate_news_records,
        validate_plan_records,
    )
    from .normalize_categories import normalize_categories
    from .geocode_events import geocode_events
    from .build_web_feeds import build_web_feeds, strip_placeholder_images
    from .pipeline_snapshots import atomic_write, freshness, parse_records, read_records, timestamp, web_url
except ImportError:
    from normalization import (
        is_current_plan_record,
        is_recent_news_record,
        merge_news_records,
        merge_plan_records,
        utc_now_iso,
        validate_news_records,
        validate_plan_records,
    )
    from normalize_categories import normalize_categories
    from geocode_events import geocode_events
    from build_web_feeds import build_web_feeds, strip_placeholder_images
    from pipeline_snapshots import atomic_write, freshness, parse_records, read_records, timestamp, web_url

logging.basicConfig(level=logging.INFO, format="%(levelname)s | %(message)s")
log = logging.getLogger(__name__)

ROOT = Path(__file__).resolve().parent.parent
TOOLS_DIR = Path(__file__).resolve().parent
OUTPUTS_DIR = ROOT / "outputs"

OUTPUT_FILE = OUTPUTS_DIR / "eventos_madrid_all.json"
NEWS_OUTPUT_FILE = OUTPUTS_DIR / "noticias_madrid_all.json"
RUN_MANIFEST_FILE = OUTPUTS_DIR / "pipeline_diario.json"
SOURCE_HEALTH_FILE = OUTPUTS_DIR / ".source_health.json"

MAX_PARALLEL_SCRAPERS = 4
GEOCODE_MAX_NEW_LOOKUPS = 5
SCRAPE_BUDGET_SECONDS = 25 * 60
RETRY_DELAY_SECONDS = 5
MIN_SOURCE_RETENTION = 0.60

# timeout: hard per-subprocess limit in seconds (generous multiples of the
# durations observed in real runs, so slow days do not read as failures).
SCRAPER_JOBS: list[dict] = [
    {"name": "matadero", "kind": "plan", "timeout": 240},
    {"name": "teatros_canal", "kind": "plan", "timeout": 240},
    {"name": "circulo_bellas_artes", "kind": "plan", "timeout": 240},
    {"name": "ifema_madrid", "kind": "plan", "timeout": 300},
    {"name": "casa_mexico", "kind": "plan", "timeout": 420},
    {"name": "espacio_fundacion_telefonica", "kind": "plan", "timeout": 240},
    {"name": "museo_reina_sofia", "kind": "plan", "timeout": 300},
    {"name": "biblioteca_nacional", "kind": "plan", "timeout": 240},
    {"name": "fundacion_canal", "kind": "plan", "timeout": 300},
    {"name": "fundacion_mapfre", "kind": "plan", "timeout": 240},
    {"name": "sala_el_sol", "kind": "plan", "timeout": 240},
    {"name": "fever", "kind": "plan", "timeout": 1200},
    {"name": "eventbrite", "kind": "plan", "timeout": 600},
    {"name": "wegow", "kind": "plan", "timeout": 300},
    {"name": "ticketmaster", "kind": "plan", "timeout": 420},
    {"name": "datos_madrid", "kind": "plan", "timeout": 180},
    {"name": "esmadrid", "kind": "plan", "timeout": 900},
    {"name": "madrid_secreto", "kind": "plan", "timeout": 900},
    {"name": "rockthesport", "kind": "plan", "timeout": 300},
    {"name": "meetup", "kind": "plan", "timeout": 600},
    {"name": "timeout", "kind": "news", "timeout": 900},
    {"name": "gacetin_madrid", "kind": "news", "timeout": 240},
    # RSS/WordPress news feeds (tools/news_feeds.py): one to four requests each,
    # with room for three attempts per request on a slow day.
    {"name": "somos_madrid", "kind": "news", "timeout": 240},
    {"name": "revista_godot", "kind": "news", "timeout": 240},
    {"name": "madrid_secreto_noticias", "kind": "news", "timeout": 240},
    {"name": "telemadrid", "kind": "news", "timeout": 240},
]

OUTPUT_BY_KIND = {"plan": "eventos_{name}.json", "news": "noticias_{name}.json"}


def _job_output_path(job: dict) -> Path:
    return OUTPUTS_DIR / OUTPUT_BY_KIND[job["kind"]].format(name=job["name"])


def _run_scraper_subprocess(job: dict, stage: Path, fever_mode: str, timeout: float) -> str | None:
    """Return an error message on failure, including timeouts in browser children."""
    script = stage / "tools" / f"{job['name']}.py"
    env = {**os.environ, "PYTHONIOENCODING": "utf-8", "MAD_PLAN_FEVER_MODE": fever_mode}
    with tempfile.TemporaryFile() as output:
        try:
            proc = subprocess.Popen(
                [sys.executable, str(script)], stdout=output, stderr=subprocess.STDOUT,
                cwd=stage, env=env, start_new_session=os.name == "posix",
            )
        except OSError as error:
            return str(error)
        try:
            proc.wait(timeout=timeout)
        except subprocess.TimeoutExpired:
            if os.name == "posix":
                try:
                    os.killpg(proc.pid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
            else:
                proc.kill()
            proc.wait()
            return f"timeout after {timeout:.0f}s"
        if proc.returncode == 0:
            return None
        output.seek(max(0, output.tell() - 2000))
        lines = output.read().decode("utf-8", errors="replace").strip().splitlines()
        return f"exit {proc.returncode}: " + "\n".join(lines[-5:])[-800:]


def _current_records(job: dict, records: list[dict]) -> list[dict]:
    current = is_current_plan_record if job["kind"] == "plan" else is_recent_news_record
    return [record for record in records if current(record)]


def _check_candidate(job: dict, payload: bytes | None, previous: bytes | None,
                     previous_records: list[dict], started: datetime) -> tuple[list[dict], str | None]:
    if payload is None or payload == previous:
        return [], "scraper exited successfully without writing a new snapshot"
    records = parse_records(payload)
    if not records:
        return [], "snapshot is empty or invalid JSON"
    kind = "plan" if job["kind"] == "plan" else "noticia"
    if any(
        record.get("fuente") != job["name"]
        or record.get("tipo") != kind
        or not isinstance(record.get("id"), str) or not record["id"]
        or not isinstance(record.get("titulo"), str) or not record["titulo"].strip()
        or not web_url(record.get("url"))
        or timestamp(record.get("scraped_en")) is None
        for record in records
    ):
        return records, "snapshot contains records with invalid identity, URL or scrape date"

    live = _current_records(job, records)
    as_of = datetime.now(timezone.utc)
    refreshed = [
        record for record in live
        if started <= timestamp(record["scraped_en"]) <= as_of + timedelta(minutes=1)
    ]
    # Time Out intentionally carries individual articles within its rolling window.
    required = 1 if job["name"] == "timeout" else len(live)
    if not refreshed or len(refreshed) < required:
        return records, "snapshot contains no complete, current refresh"

    live_count = len({record["id"] for record in live})
    previous_count = len({record["id"] for record in _current_records(job, previous_records)})
    partial = job["name"] == "meetup" and all(
        (record.get("metadata") or {}).get("partial_refresh_reason") for record in live
    )
    if not partial and previous_count >= 10 and live_count < previous_count * MIN_SOURCE_RETENTION:
        return records, f"volume dropped from {previous_count} to {live_count} current records"
    return records, None


def _execute_job(job: dict, *, stage: Path, deadline: float, fever_mode: str,
                 prior: dict, retries: int = 1) -> dict:
    output_path = _job_output_path(job)
    staged_path = stage / "outputs" / output_path.name
    previous = output_path.read_bytes() if output_path.exists() else None
    previous_records = parse_records(previous)
    started_clock = time.monotonic()
    candidate_count = 0
    partial_reason = None
    error = "scrape budget exhausted"
    attempts = 0

    for attempt in range(retries + 1):
        remaining = deadline - time.monotonic()
        # Give queued sources a chance before spending the remaining time on a retry.
        if remaining <= 0 or (attempt and remaining < job["timeout"] + RETRY_DELAY_SECONDS):
            break
        if attempt and job["name"] in {"biblioteca_nacional", "ticketmaster"} and "403 Client Error" in error:
            break
        if attempt:
            log.warning("Retrying %s…", job["name"])
            time.sleep(RETRY_DELAY_SECONDS)
        attempts += 1
        staged_path.unlink(missing_ok=True)
        if previous_records:
            staged_path.write_bytes(previous)
        started = datetime.now(timezone.utc).replace(microsecond=0)
        error = _run_scraper_subprocess(job, stage, fever_mode, min(job["timeout"], remaining))
        if error is None:
            fresh = staged_path.read_bytes() if staged_path.exists() else None
            records, error = _check_candidate(job, fresh, previous, previous_records, started)
            candidate_count = len(records)
            if error is None:
                if job["name"] == "meetup":
                    partial_reason = next((
                        reason for record in records
                        if (reason := (record.get("metadata") or {}).get("partial_refresh_reason"))
                    ), None)
                if partial_reason:
                    combined = {record["id"]: record for record in _current_records(job, previous_records)}
                    combined.update({record["id"]: record for record in records})
                    records = list(combined.values())
                    fresh = json.dumps(records, ensure_ascii=False).encode()
                atomic_write(output_path, fresh)
                break

    accepted = error is None
    ok = accepted and not partial_reason
    records = records if accepted else previous_records
    last_scrape = freshness(records)
    last_refresh_at = last_scrape.isoformat() if last_scrape else None
    last_success_at = last_refresh_at if ok else prior.get("last_success_at")
    if not ok and "last_success_at" not in prior:
        previous_refresh = freshness([
            record for record in previous_records
            if not (record.get("metadata") or {}).get("partial_refresh_reason")
        ])
        last_success_at = previous_refresh.isoformat() if previous_refresh else None
    if not accepted:
        log.error("%s failed: %s (last good output: %d records)", job["name"], error, len(records))
    return {
        "name": job["name"],
        "kind": job["kind"],
        "status": "ok" if ok else "partial" if partial_reason else "failed",
        "count": len(records),
        "current_count": len(_current_records(job, records)),
        "candidate_count": candidate_count,
        "attempts": attempts,
        "duration_seconds": round(time.monotonic() - started_clock, 1),
        "error": error or partial_reason,
        "stale": not ok,
        "stale_since": None if ok else (
            prior.get("stale_since") or prior.get("previous_failed_at") or utc_now_iso()
        ),
        "last_success_at": last_success_at,
        "last_refresh_at": last_refresh_at,
        "consecutive_failures": 0 if ok else (prior.get("consecutive_failures") or 0) + 1,
    }


def merge_and_publish(source_results: list[dict] | None = None, *, geocode: bool = True) -> dict:
    """Merge per-source outputs, post-process and emit the web feeds."""
    plan_records: list[dict] = []
    news_records: list[dict] = []
    for job in SCRAPER_JOBS:
        records = _current_records(job, read_records(_job_output_path(job)))
        if job["kind"] == "plan":
            plan_records.extend(records)
        else:
            news_records.extend(records)

    merged_events = merge_plan_records(plan_records)
    merged_news = merge_news_records(news_records)

    # Post-processing on the merged feed.
    strip_placeholder_images(merged_events)
    strip_placeholder_images(merged_news)
    normalize_categories(merged_events, force_all=True)
    normalize_categories(merged_news, force_all=True)
    if geocode:
        try:
            geocoded, failed = geocode_events(
                merged_events, max_new_lookups=0 if os.getenv("GITHUB_ACTIONS") == "true" else GEOCODE_MAX_NEW_LOOKUPS
            )
            log.info("Geocoding: +%d resolved, %d failed", geocoded, failed)
        except Exception as error:
            log.warning("Geocoding skipped: %s", error)

    OUTPUT_FILE.write_text(
        json.dumps(merged_events, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    NEWS_OUTPUT_FILE.write_text(
        json.dumps(merged_news, indent=2, ensure_ascii=False), encoding="utf-8"
    )

    plan_validation = validate_plan_records(merged_events)
    news_validation = validate_news_records(merged_news)

    publication_errors = []
    if source_results:
        for kind in OUTPUT_BY_KIND:
            if not any(item["kind"] == kind and item["status"] in {"ok", "partial"} for item in source_results):
                publication_errors.append(f"{kind}: no source refreshed current records")
    web_stats = build_web_feeds(merged_events, merged_news, publication_errors=publication_errors)

    manifest_sources = source_results or [
        {
            "name": job["name"],
            "kind": job["kind"],
            "status": "snapshot" if read_records(_job_output_path(job)) else "missing",
            "count": len(read_records(_job_output_path(job))),
        }
        for job in SCRAPER_JOBS
    ]

    return {
        "sources": manifest_sources,
        "publication_errors": web_stats["errors"],
        "feeds": {
            "planes": {
                "output": "outputs/eventos_madrid_all.json",
                "web_output": "outputs/eventos_web.json",
                "count": len(merged_events),
                "web_count": web_stats["events"],
                "validation": plan_validation,
            },
            "noticias": {
                "output": "outputs/noticias_madrid_all.json",
                "web_output": "outputs/noticias_web.json",
                "count": len(merged_news),
                "web_count": web_stats["news"],
                "validation": news_validation,
            },
        },
    }


def run_all(
    *,
    trigger_type: str = "scheduled",
    trigger_schedule: str = "15 4 * * * UTC",
    trigger_source: str = "local",
    fever_mode: str = "full",
    merge_only: bool = False,
    geocode: bool = True,
) -> dict:
    if fever_mode not in {"full", "fast"}:
        raise ValueError(f"Unsupported fever mode: {fever_mode}")

    started_at = utc_now_iso()
    started_clock = time.time()
    results: list[dict] = []

    if not merge_only:
        log.info("=" * 60)
        log.info("PIPELINE MADPLAN — %d scrapers (%d en paralelo, fever=%s)",
                 len(SCRAPER_JOBS), MAX_PARALLEL_SCRAPERS, fever_mode)
        log.info("=" * 60)
        prior = {}
        for path in (RUN_MANIFEST_FILE, SOURCE_HEALTH_FILE):
            try:
                saved = json.loads(path.read_text(encoding="utf-8"))
                for source in saved.get("sources", []):
                    if source.get("attempts") is not None:
                        prior[source["name"]] = source
                    elif source.get("status") == "failed":
                        prior[source["name"]] = {"previous_failed_at": saved.get("started_at")}
            except (OSError, ValueError, TypeError, KeyError, AttributeError):
                continue
        deadline = time.monotonic() + SCRAPE_BUDGET_SECONDS
        # Scrapers resolve outputs relative to their own file. Stage their scripts
        # together so even a killed process can only corrupt its temporary output.
        with tempfile.TemporaryDirectory(prefix="madplan-scrape-") as directory:
            stage = Path(directory)
            shutil.copytree(TOOLS_DIR, stage / "tools", ignore=shutil.ignore_patterns("__pycache__"))
            (stage / "outputs").mkdir()
            with ThreadPoolExecutor(max_workers=MAX_PARALLEL_SCRAPERS) as executor:
                jobs = sorted(SCRAPER_JOBS, key=lambda job: -job["timeout"])
                futures = [
                    executor.submit(_execute_job, job, stage=stage, deadline=deadline,
                                    fever_mode=fever_mode, prior=prior.get(job["name"], {}))
                    for job in jobs
                ]
                for future in as_completed(futures):
                    outcome = future.result()
                    results.append(outcome)
                    marker = outcome["status"].upper()
                    log.info("%s %-30s %4d items (%.0fs)", marker, outcome["name"],
                             outcome["count"], outcome["duration_seconds"])
        results.sort(key=lambda item: item["name"])

    feeds = merge_and_publish(results or None, geocode=geocode)

    manifest = {
        "trigger": {
            "type": trigger_type if not merge_only else "merge-only",
            "source": trigger_source,
            "schedule": trigger_schedule if not merge_only else None,
            "fever_mode": fever_mode if not merge_only else None,
            "run_id": os.getenv("GITHUB_RUN_ID") if not merge_only else None,
        },
        "started_at": started_at,
        "finished_at": utc_now_iso(),
        "duration_seconds": round(time.time() - started_clock, 1),
        "sources": feeds["sources"],
        "feeds": feeds["feeds"],
    }
    manifest["health"] = {
        "status": "blocked" if feeds["publication_errors"] else (
            "snapshot" if merge_only else "degraded" if any(
                source["status"] != "ok" for source in results
            ) else "ok"
        ),
        "publication_errors": feeds["publication_errors"],
    }
    atomic_write(RUN_MANIFEST_FILE, json.dumps(manifest, indent=2, ensure_ascii=False).encode())
    if results:
        atomic_write(SOURCE_HEALTH_FILE, json.dumps({"sources": results}, ensure_ascii=False).encode())
    if feeds["publication_errors"]:
        raise RuntimeError("Web feeds retained: " + "; ".join(feeds["publication_errors"]))

    ok_sources = sum(1 for s in feeds["sources"] if s.get("status") == "ok")
    log.info("=" * 60)
    log.info("Fuentes OK: %d/%d | Planes web: %d | Noticias web: %d",
             ok_sources, len(feeds["sources"]),
             manifest["feeds"]["planes"]["web_count"],
             manifest["feeds"]["noticias"]["web_count"])
    log.info("Manifest: %s", RUN_MANIFEST_FILE)
    return manifest


def _parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Run the MadPlan scraping pipeline")
    parser.add_argument("--merge-only", action="store_true",
                        help="Skip scraping; rebuild feeds from existing per-source outputs")
    parser.add_argument("--no-geocode", action="store_true",
                        help="Skip the geocoding pass")
    parser.add_argument("--fever-mode", choices=("full", "fast"),
                        default=os.getenv("MAD_PLAN_FEVER_MODE", "full"))
    return parser.parse_args()


if __name__ == "__main__":
    args = _parse_args()
    run_all(
        trigger_type="manual",
        trigger_source="cli",
        fever_mode=args.fever_mode,
        merge_only=args.merge_only,
        geocode=not args.no_geocode,
    )
