#!/usr/bin/env python3
"""
Geocode events that have an address but no coordinates.

Uses Nominatim (free, no API key) with a local JSON cache so that
the same address is never geocoded twice across runs.

Usage:
    python tools/geocode_events.py           # process only events missing coords
    python tools/geocode_events.py --force   # re-geocode everything
"""

from __future__ import annotations

import json
import logging
import re
import time
from pathlib import Path

from geopy.geocoders import Nominatim
from geopy.exc import GeocoderServiceError

try:
    from .pipeline_snapshots import atomic_write
except ImportError:
    from pipeline_snapshots import atomic_write

log = logging.getLogger(__name__)

ROOT = Path(__file__).resolve().parent.parent
EVENTS_FILE = ROOT / "outputs" / "eventos_madrid_all.json"
CACHE_FILE = ROOT / "outputs" / "geocode_cache.json"

# Madrid bounding box for viewbox hint
MADRID_VIEWBOX = ((40.30, -3.85), (40.55, -3.55))
# If geocoded coords are outside metro Madrid, reject
MADRID_BOUNDS = {"lat": (40.30, 40.55), "lon": (-3.85, -3.55)}

# Rate for recurring jobs per the OSMF public service policy.
RATE_LIMIT_SECONDS = 15.1

# Queries too generic to geocode: they all resolve to the city center and
# produce a misleading stack of markers at Puerta del Sol.
GENERIC_QUERIES = {
    "madrid",
    "madrid centro",
    "centro",
    "centro, madrid",
    "online",
    "españa",
    "madrid, españa",
    "comunidad de madrid",
    "varias localizaciones",
    "varios espacios",
    "varias salas",
    "varios locales",
}


def _is_generic_query(query: str) -> bool:
    normalized = " ".join(query.casefold().replace(",", " ").split())
    if normalized in {q.replace(",", "") for q in GENERIC_QUERIES}:
        return True
    return len(normalized) < 8


def _load_cache() -> dict[str, dict]:
    if CACHE_FILE.exists():
        return json.loads(CACHE_FILE.read_text(encoding="utf-8"))
    return {}


def _save_cache(cache: dict[str, dict]):
    atomic_write(CACHE_FILE, json.dumps(cache, indent=2, ensure_ascii=False).encode())


def _clean_address(addr: str) -> str:
    """Normalize an address string for geocoding."""
    addr = addr.strip()
    # Remove common noise
    addr = re.sub(r"\b(España|Spain)\b", "", addr, flags=re.IGNORECASE)
    # Ensure Madrid is in the query for better hit rate
    if "madrid" not in addr.lower():
        addr = addr.rstrip(",. ") + ", Madrid, España"
    elif "españa" not in addr.lower() and "spain" not in addr.lower():
        addr = addr.rstrip(",. ") + ", España"
    return addr.strip()


def _in_madrid_area(lat: float, lon: float) -> bool:
    return (
        MADRID_BOUNDS["lat"][0] <= lat <= MADRID_BOUNDS["lat"][1]
        and MADRID_BOUNDS["lon"][0] <= lon <= MADRID_BOUNDS["lon"][1]
    )


def geocode_events(
    events: list[dict], *, force: bool = False, max_new_lookups: int | None = None
) -> tuple[int, int]:
    """
    Geocode events in-place. Returns (geocoded_count, failed_count).

    `max_new_lookups` caps how many *network* lookups a single run may do;
    cached addresses are always applied. This keeps scheduled runs fast while
    the persisted cache converges over a few days.
    """
    cache = _load_cache()
    geolocator = Nominatim(
        user_agent="madplan_geocoder/1.0",
        timeout=10,
    )

    to_geocode = []
    for event in events:
        lat = event.get("latitud")
        lon = event.get("longitud")
        addr = event.get("direccion", "")
        lugar = event.get("lugar", "")

        try:
            valid_coords = _in_madrid_area(float(lat), float(lon))
        except (ValueError, TypeError):
            valid_coords = False
        if not force and valid_coords:
            continue

        query = addr if addr and not _is_generic_query(addr) else lugar
        if not query or len(query.strip()) < 5 or _is_generic_query(query):
            continue

        to_geocode.append((event, query))

    print(f"Events needing geocoding: {len(to_geocode)}")

    geocoded = 0
    failed = 0
    network_lookups = 0

    geocoder_available = True
    last_request = None
    for i, (event, raw_query) in enumerate(to_geocode):
        clean_q = _clean_address(raw_query)
        cache_key = clean_q.lower().strip()

        # Check cache first
        if cache_key in cache:
            cached = cache[cache_key]
            if cached.get("lat") is not None:
                event["latitud"] = cached["lat"]
                event["longitud"] = cached["lon"]
                geocoded += 1
            else:
                failed += 1
            continue

        if not geocoder_available or (max_new_lookups is not None and network_lookups >= max_new_lookups):
            continue
        network_lookups += 1

        # Rate limit
        if last_request is not None:
            time.sleep(max(0, RATE_LIMIT_SECONDS - (time.monotonic() - last_request)))
        last_request = time.monotonic()

        try:
            location = geolocator.geocode(
                clean_q,
                viewbox=[MADRID_VIEWBOX[0], MADRID_VIEWBOX[1]],
                bounded=True,
                language="es",
            )
        except GeocoderServiceError as exc:
            log.warning("Geocoding provider unavailable: %s", exc)
            geocoder_available = False
            failed += 1
            continue

        # Administrative centroids and postal codes are not points of attendance.
        feature_type = (location.raw.get("addresstype") or location.raw.get("type")) if location else None
        generic_types = {"administrative", "city", "town", "village", "suburb", "neighbourhood", "postcode"}
        if location and feature_type not in generic_types and _in_madrid_area(location.latitude, location.longitude):
            event["latitud"] = round(location.latitude, 6)
            event["longitud"] = round(location.longitude, 6)
            cache[cache_key] = {
                "lat": round(location.latitude, 6),
                "lon": round(location.longitude, 6),
                "query": raw_query,
            }
            geocoded += 1
            if (i + 1) % 100 == 0:
                print(f"  [{i+1}/{len(to_geocode)}] Geocoded: {geocoded}, Failed: {failed}")
        else:
            cache[cache_key] = {"lat": None, "lon": None, "query": raw_query}
            failed += 1

        # Save cache periodically
        if (i + 1) % 50 == 0:
            _save_cache(cache)

    _save_cache(cache)
    return geocoded, failed


def run(force: bool = False):
    events = json.loads(EVENTS_FILE.read_text(encoding="utf-8"))
    geocoded, failed = geocode_events(events, force=force, max_new_lookups=5)
    EVENTS_FILE.write_text(
        json.dumps(events, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    total_with_coords = sum(1 for e in events if e.get("latitud") and e.get("longitud"))
    print(f"\nResults: +{geocoded} geocoded, {failed} failed")
    print(f"Total events with coordinates: {total_with_coords}/{len(events)}")


if __name__ == "__main__":
    import sys
    run(force="--force" in sys.argv)
