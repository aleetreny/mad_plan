"""
datos.madrid.es cultural events scraper.

Uses the official Madrid open data API for cultural/leisure events.
Extracts: title, price, coordinates, category, dates, venue, description.

Output: eventos_datos_madrid.json
"""

import json
import logging
import os
import re
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timedelta
from pathlib import Path

import requests

try:
    from .normalization import PLAN_LOOKAHEAD_DAYS, madrid_today, normalize_plan_records
except ImportError:
    from normalization import PLAN_LOOKAHEAD_DAYS, madrid_today, normalize_plan_records

logging.basicConfig(level=logging.INFO, format="%(levelname)s | %(message)s")
log = logging.getLogger(__name__)

API_URL = "https://datos.madrid.es/api/3/action/package_show?id=206974-0-agenda-eventos-culturales-100"
OUTPUT_FILE = Path(__file__).resolve().parent.parent / "outputs" / "eventos_datos_madrid.json"
JINA_PREFIX = "https://r.jina.ai/http://"
IMAGE_LINK_RE = re.compile(r"!\[Image[^\]]*\]\(([^)]+)\)")
GENERIC_IMAGE_TOKENS = (
    "logo-madrid",
    "Actualidad_1400X351",
    "infoVisitas.jsp",
)
IMAGE_ENRICHMENT_WORKERS = 6
IMAGE_ENRICHMENT_ENABLED = os.getenv("DATOS_MADRID_IMAGE_ENRICHMENT") == "1"
HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36"
    ),
    "Accept-Language": "es-ES,es;q=0.9,en;q=0.8",
}


def _normalize_madrid_url(url: str | None) -> str | None:
    """Normalize municipal links to HTTPS (www.madrid.es serves HSTS)."""
    if not url:
        return None
    cleaned = str(url).strip()
    if not cleaned:
        return None
    if cleaned.startswith("http://www.madrid.es/") or cleaned.startswith("http://madrid.es/") or cleaned.startswith("http://datos.madrid.es/"):
        cleaned = "https://" + cleaned[len("http://"):]
    return cleaned


def _format_district(district_id: str) -> str:
    if "/" not in district_id:
        return ""
    raw = district_id.rstrip("/").rsplit("/", 1)[-1]
    if not raw:
        return ""
    readable = re.sub(r"(?<=[a-z])(?=[A-Z])", " ", raw)
    return re.sub(r"\b(De|Del|La|Las|Los|El|Y)\b", lambda m: m.group(0).lower(), readable)


def _parse_price(item: dict) -> tuple[float | None, str | None]:
    """Try to extract a numeric price from the free-text 'price' field and 'free' flag."""
    raw = item.get("price")
    if raw in (None, ""):
        raw = item.get("economy-free")

    raw_text = str(raw).strip().lower() if raw not in (None, "") else ""

    # Explicit numeric price takes precedence when present (e.g. "15,75 euros - 21 euros").
    if raw_text:
        match = re.search(r"(\d+(?:[.,]\d{1,2})?)\s*(?:€|euros?\b)", raw_text)
        if not match:
            match = re.fullmatch(r"(\d+(?:[.,]\d{1,2})?)", raw_text)
        if match:
            price_str = match.group(1).replace(",", ".")
            try:
                return float(price_str), "EUR"
            except ValueError:
                pass

        if any(
            token in raw_text
            for token in ("gratis", "gratuit", "free", "entrada libre", "acceso libre", "sin coste")
        ) or raw_text == "0":
            return 0.0, "EUR"

    # Municipal boolean flag (`free: 1`) must still apply when `price` only has
    # non-monetary notes like "Hasta completar aforo".
    if item.get("free") in (1, "1", True) or "gratis" in str(item.get("title", "")).lower():
        return 0.0, "EUR"

    if raw_text:
        return None, "EUR"
    return None, None


def _classify_category(item: dict) -> list[str]:
    """Extract category from the @type URI (e.g. '.../actividades/DanzaBaile')."""
    raw = item.get("@type", "")
    if "/" in raw:
        # Extract last segment: 'DanzaBaile' from '.../actividades/DanzaBaile'
        segment = raw.rstrip("/").rsplit("/", 1)[-1]
        if segment:
            # Split CamelCase into readable form: 'DanzaBaile' → 'Danza Baile'
            readable = re.sub(r"(?<=[a-z])(?=[A-Z])", " ", segment)
            return [readable]
    return ["Cultura"]


def _parse_dt(value: str | None) -> datetime | None:
    if not value:
        return None
    value = value.strip()
    for fmt in ("%Y-%m-%d %H:%M:%S.%f", "%Y-%m-%d %H:%M:%S"):
        try:
            return datetime.strptime(value, fmt)
        except ValueError:
            continue
    return None


def _build_available_datetimes(item: dict) -> list[str]:
    start_dt = _parse_dt(item.get("dtstart"))
    end_dt = _parse_dt(item.get("dtend"))
    if not start_dt:
        return []

    recurrence = item.get("recurrence") or {}
    recurrence_days = recurrence.get("days")
    recurrence_freq = recurrence.get("frequency")
    recurrence_interval = recurrence.get("interval", 1)

    excluded_days_raw = (item.get("excluded-days") or "").strip()
    excluded_dates: set[str] = set()
    for token in re.split(r"[,;]", excluded_days_raw):
        token = token.strip()
        if not token:
            continue
        try:
            if "/" in token:
                token = datetime.strptime(token, "%d/%m/%Y").date().isoformat()
            excluded_dates.add(token)
        except ValueError:
            log.debug("Ignoring unrecognized calendar exception %r", token)

    if not (end_dt and recurrence_days and recurrence_freq == "WEEKLY"):
        return [start_dt.isoformat()]

    day_code_to_weekday = {
        "MO": 0,
        "TU": 1,
        "WE": 2,
        "TH": 3,
        "FR": 4,
        "SA": 5,
        "SU": 6,
    }
    target_weekdays = {
        day_code_to_weekday[d.strip()]
        for d in recurrence_days.split(",")
        if d.strip() in day_code_to_weekday
    }
    if not target_weekdays:
        return [start_dt.isoformat()]

    if not isinstance(recurrence_interval, int) or recurrence_interval < 1:
        recurrence_interval = 1

    expanded: list[str] = []
    current_day = max(start_dt.date(), madrid_today())
    final_day = min(end_dt.date(), madrid_today() + timedelta(days=PLAN_LOOKAHEAD_DAYS))
    start_week_anchor = start_dt.date() - timedelta(days=start_dt.weekday())

    while current_day <= final_day:
        if current_day.weekday() in target_weekdays:
            current_week_anchor = current_day - timedelta(days=current_day.weekday())
            week_distance = (current_week_anchor - start_week_anchor).days // 7
            if week_distance % recurrence_interval == 0:
                current_day_str = current_day.isoformat()
                if current_day_str not in excluded_dates:
                    candidate = datetime.combine(current_day, start_dt.time())
                    expanded.append(candidate.isoformat())
        current_day += timedelta(days=1)

    return expanded


def _build_jina_url(url: str | None) -> str | None:
    if not url:
        return None
    cleaned = str(url).strip()
    if not cleaned:
        return None
    cleaned = cleaned.removeprefix("http://").removeprefix("https://")
    return f"{JINA_PREFIX}{cleaned}"


def _extract_image_from_markdown(markdown: str) -> str | None:
    for image_url in IMAGE_LINK_RE.findall(markdown or ""):
        if any(token in image_url for token in GENERIC_IMAGE_TOKENS):
            continue
        return image_url
    return None


def _fetch_event_image(*urls: str | None) -> str | None:
    for url in urls:
        jina_url = _build_jina_url(url)
        if not jina_url:
            continue

        try:
            response = requests.get(jina_url, headers=HEADERS, timeout=30)
            response.raise_for_status()
        except requests.RequestException:
            continue

        image = _extract_image_from_markdown(response.text)
        if image:
            return image

    return None


def _enrich_images(events: list[dict]) -> None:
    pending_by_url: dict[tuple[str, str], list[int]] = {}
    for index, event in enumerate(events):
        if event.get("imagen") or not event.get("url"):
            continue
        key = (event["url"], event.get("referencia_url") or "")
        pending_by_url.setdefault(key, []).append(index)

    if not pending_by_url:
        return

    total = len(pending_by_url)
    log.info("Resolving %d datos.madrid images via r.jina.ai …", total)
    resolved = 0

    with ThreadPoolExecutor(max_workers=IMAGE_ENRICHMENT_WORKERS) as executor:
        future_to_url = {
            executor.submit(_fetch_event_image, url, reference_url): (url, reference_url)
            for url, reference_url in pending_by_url
        }
        for processed, future in enumerate(as_completed(future_to_url), start=1):
            key = future_to_url[future]
            image = future.result()
            if image:
                for index in pending_by_url[key]:
                    events[index]["imagen"] = image
                resolved += len(pending_by_url[key])

            if processed % 100 == 0 or processed == total:
                log.info(
                    "  datos.madrid image enrichment: %d/%d urls processed, %d events resolved",
                    processed,
                    total,
                    resolved,
                )


def scrape_datos_madrid() -> list[dict]:
    """Fetch and parse Madrid open data cultural events."""
    log.info("Fetching API metadata …")
    response = requests.get(API_URL, timeout=15)
    response.raise_for_status()
    resources = response.json().get("result", {}).get("resources", [])
    data_url = next((resource.get("url") for resource in resources
                     if str(resource.get("format", "")).upper() == "JSON" and resource.get("url")), None)
    if not data_url:
        raise RuntimeError("No JSON resource advertised by the Madrid open data catalogue")

    log.info("Fetching event data from %s …", data_url)
    response = requests.get(data_url, timeout=30)
    response.raise_for_status()
    data = response.json()
    graph = data.get("@graph")
    if not isinstance(graph, list) or not graph:
        raise RuntimeError("Madrid open data JSON does not contain an event graph")
    log.info("Raw items: %d", len(graph))

    events = []
    for item in graph:
        loc = item.get("location", {})
        price, currency = _parse_price(item)

        # Address from nested structure
        address_obj = item.get("address", {})
        area = address_obj.get("area", {})
        street = area.get("street-address", "")
        district_id = address_obj.get("district", {}).get("@id", "")
        district = _format_district(district_id)

        addr_parts = [p for p in [street, district] if p]
        venue = item.get("event-location", "")
        event_url = _normalize_madrid_url(item.get("link"))
        reference_url = _normalize_madrid_url((item.get("references") or {}).get("@id"))

        event = {
            "id": str(item.get("id", item.get("@id", ""))),
            "titulo": item.get("title", ""),
            "precio": price,
            "moneda": currency,
            "lugar": venue,
            "direccion": ", ".join(addr_parts) if addr_parts else None,
            "latitud": loc.get("latitude"),
            "longitud": loc.get("longitude"),
            "fecha_inicio": item.get("dtstart"),
            "fecha_fin": item.get("dtend"),
            "fechas_disponibles": _build_available_datetimes(item),
            "categorias": _classify_category(item),
            "url": event_url or reference_url,
            "imagen": None,
            "descripcion": (item.get("description") or "")[:500],
            "fuente": "datos_madrid",
        }
        if IMAGE_ENRICHMENT_ENABLED:
            event["referencia_url"] = reference_url
        events.append(event)

    if IMAGE_ENRICHMENT_ENABLED:
        log.info("datos.madrid image enrichment enabled via DATOS_MADRID_IMAGE_ENRICHMENT=1")
        _enrich_images(events)
        for event in events:
            event.pop("referencia_url", None)

    events = normalize_plan_records(events, source="datos_madrid")

    if not events:
        raise RuntimeError("Madrid open data did not yield any current events")
    # Save
    OUTPUT_FILE.write_text(
        json.dumps(events, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    log.info("Saved %d events to %s", len(events), OUTPUT_FILE)
    return events


if __name__ == "__main__":
    results = scrape_datos_madrid()
    with_price = sum(1 for e in results if e["precio"] is not None)
    with_coords = sum(1 for e in results if e["latitud"] is not None)
    cats = set()
    for e in results:
        cats.update(e["categorias"])
    log.info(
        "Summary: %d events, %d with coords, %d with price, %d categories",
        len(results), with_coords, with_price, len(cats),
    )