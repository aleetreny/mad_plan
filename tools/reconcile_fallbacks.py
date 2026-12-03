"""Reconcile committed snapshots after restoring the GitHub Actions cache."""

from __future__ import annotations

import argparse
import subprocess
from pathlib import Path

try:
    from .pipeline_snapshots import atomic_write, freshness, parse_records, read_records
except ImportError:
    from pipeline_snapshots import atomic_write, freshness, parse_records, read_records

ROOT = Path(__file__).resolve().parent.parent
FALLBACK_FILES = [
    "outputs/eventos_eventbrite.json",
    "outputs/eventos_ticketmaster.json",
    "outputs/eventos_biblioteca_nacional.json",
]
# The legacy cache glob also included the committed events web feed.
LEGACY_WEB_FILE = "outputs/eventos_web.json"


def _committed(path: str) -> bytes | None:
    result = subprocess.run(["git", "show", f"HEAD:{path}"], capture_output=True, cwd=ROOT)
    return result.stdout if result.returncode == 0 else None


def reconcile(*, restore_legacy_web: bool = False) -> None:
    if restore_legacy_web:
        raw = _committed(LEGACY_WEB_FILE)
        if raw is None:
            raise RuntimeError(f"Missing committed publication baseline: {LEGACY_WEB_FILE}")
        atomic_write(ROOT / LEGACY_WEB_FILE, raw)

    for path in FALLBACK_FILES:
        file = ROOT / path
        current = freshness(read_records(file))
        raw = _committed(path)
        committed = freshness(parse_records(raw))
        if committed and (current is None or committed >= current):
            if not file.exists() or file.read_bytes() != raw:
                atomic_write(file, raw)
                print(f"{path}: restored committed fallback ({committed}, cache {current})")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--restore-legacy-web", action="store_true")
    reconcile(restore_legacy_web=parser.parse_args().restore_legacy_web)
