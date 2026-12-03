"""Read and promote validated snapshots without exposing a partial JSON file."""

from __future__ import annotations

import json
import os
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit


def parse_records(raw: str | bytes | None) -> list[dict]:
    try:
        records = json.loads(raw) if raw else []
    except (ValueError, UnicodeError):
        return []
    if not isinstance(records, list) or not all(isinstance(record, dict) for record in records):
        return []
    return records


def read_records(path: Path) -> list[dict]:
    try:
        return parse_records(path.read_bytes())
    except FileNotFoundError:
        return []


def timestamp(value: object) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        parsed = datetime.fromisoformat(value)
    except ValueError:
        return None
    return parsed.astimezone(timezone.utc) if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def freshness(records: list[dict]) -> datetime | None:
    return max(
        (stamp for record in records if (stamp := timestamp(record.get("scraped_en")))),
        default=None,
    )


def web_url(value: object) -> bool:
    if not isinstance(value, str) or any(char.isspace() for char in value):
        return False
    try:
        parsed = urlsplit(value)
        return parsed.scheme in {"http", "https"} and bool(parsed.hostname) and not parsed.username
    except ValueError:
        return False


def atomic_write(path: Path, payload: bytes) -> None:
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as handle:
        temporary = Path(handle.name)
        try:
            handle.write(payload)
            handle.close()
            temporary.replace(path)
        finally:
            temporary.unlink(missing_ok=True)
