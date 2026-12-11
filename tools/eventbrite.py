"""
Eventbrite Madrid scraper.

Scrapes LD+JSON structured data from Eventbrite category listings.
Extracts: title, price, coordinates, category, dates, venue, description.

Output: eventos_eventbrite.json
"""

import json
import logging
import re
import time
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import cloudscraper
import requests
from bs4 import BeautifulSoup

try:
    from .normalization import normalize_plan_records
except ImportError:
    from normalization import normalize_plan_records

logging.basicConfig(level=logging.INFO, format="%(levelname)s | %(message)s")
log = logging.getLogger(__name__)

PAGES_PER_CATEGORY = 3
REQUEST_DELAY = 1.0
OUTPUT_FILE = Path(__file__).resolve().parent.parent / "outputs" / "eventos_eventbrite.json"

CATEGORIAS = {
    "Negocios": "business",
    "Gastronomía": "food-and-drink",
    "Salud": "health",
    "Música": "music",
    "Motores": "auto-boat-and-air",
    "Solidaridad": "charity-and-causes",
    "Comunidad": "community",
    "Familia": "family-and-education",
    "Moda": "fashion",
    "Cine": "film-and-media",
    "Aficiones": "hobbies",
    "Hogar": "home-and-lifestyle",
    "Artes": "arts",
    "Gobierno": "government",
    "Espiritualidad": "spirituality",
    "Escolares": "school-activities",
    "Ciencia": "science-and-tech",
    "Vacaciones": "holiday",
    "Deportes": "sports-and-fitness",
    "Viajes": "travel-and-outdoor",
    "Otro": "other",
}

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36"
    )
}
GENERIC_IMAGE_TOKENS = (
    "eb_orange_on_white_1200x630",
    "/django/images/logos/",
    "/static/media/map.",
    "map.84ed7a7f",
)
DETAIL_IMAGE_CACHE: dict[str, str | None] = {}


def _extract_price(info: dict) -> tuple[float | None, str | None]:
    """Extract lowest price and currency from LD+JSON offers."""
    if info.get("isAccessibleForFree") is True:
        return 0.0, "EUR"
    offers = info.get("offers")
    if not offers:
        return None, None

    # offers can be a single dict or a list
    if isinstance(offers, dict):
        offers = [offers]
    if not isinstance(offers, list):
        return None, None

    prices = []
    currency = None
    for offer in offers:
        if not isinstance(offer, dict):
            continue
        p = offer.get("price") if offer.get("price") is not None else offer.get("lowPrice")
        if p is not None:
            try:
                prices.append(float(p))
            except (ValueError, TypeError):
                pass
        if not currency:
            currency = offer.get("priceCurrency")

    if prices:
        return min(prices), currency or "EUR"
    return None, currency


def _extract_eventbrite_image(value: Any) -> str | None:
    if isinstance(value, str):
        text = value.strip()
        return text or None

    if isinstance(value, list):
        for item in value:
            image = _extract_eventbrite_image(item)
            if image:
                return image
        return None

    if isinstance(value, dict):
        for key in ("url", "src", "original", "image"):
            if key not in value:
                continue
            image = _extract_eventbrite_image(value.get(key))
            if image:
                return image
    return None


def _is_generic_image(url: str | None) -> bool:
    text = (url or "").strip().casefold()
    if not text:
        return True
    return any(token in text for token in GENERIC_IMAGE_TOKENS)


def _pick_first_real_image(candidates: list[str | None]) -> str | None:
    for candidate in candidates:
        if candidate and not _is_generic_image(candidate):
            return candidate
    return None


def _listing_events(soup: BeautifulSoup) -> dict[str, dict]:
    for script in soup.find_all("script"):
        text = script.string or ""
        assignment = re.search(r"window\.__SERVER_DATA__\s*=\s*", text)
        if not assignment:
            continue
        try:
            state, _ = json.JSONDecoder().raw_decode(text[assignment.end():])
        except (ValueError, TypeError):
            return {}
        results = state.get("search_data", {}).get("events", {}).get("results") or []
        return {str(item["id"]): item for item in results if item.get("id")}
    return {}


def _listing_date(item: dict, prefix: str, fallback: str | None) -> str | None:
    day = item.get(f"{prefix}_date")
    clock = item.get(f"{prefix}_time")
    if day and clock and item.get("timezone") == "Europe/Madrid" and not item.get(f"hide_{prefix}_date"):
        return f"{day}T{clock}"
    return fallback


def _extract_eventbrite_detail_image(session: requests.Session, url: str | None) -> str | None:
    link = (url or "").strip()
    if not link:
        return None
    if link in DETAIL_IMAGE_CACHE:
        return DETAIL_IMAGE_CACHE[link]

    image = None
    try:
        response = session.get(link, timeout=15)
        response.raise_for_status()
        soup = BeautifulSoup(response.text, "html.parser")
        next_tag = soup.find("script", id="__NEXT_DATA__")
        if next_tag and next_tag.string:
            data = json.loads(next_tag.string)
            page_props = data.get("props", {}).get("pageProps", {})
            context = page_props.get("context", {})
            basic_info = context.get("basicInfo") or {}
            gallery = context.get("gallery") or {}
            candidates = [
                _extract_eventbrite_image(basic_info.get("image")),
                *[
                    _extract_eventbrite_image(item)
                    for item in gallery.get("images") or []
                ],
            ]
            image = _pick_first_real_image(candidates)
    except (requests.RequestException, json.JSONDecodeError, TypeError, ValueError):
        image = None

    DETAIL_IMAGE_CACHE[link] = image
    return image


def scrape_eventbrite() -> list[dict]:
    """Scrape Eventbrite Madrid events across all categories."""
    # cloudscraper: Eventbrite rechaza requests planos desde IPs de datacenter
    session = cloudscraper.create_scraper()
    session.headers.update(HEADERS)
    seen_ids: set[str] = set()
    events: list[dict] = []
    last_status: int | None = None
    consecutive_blocks = 0

    for nombre, slug in CATEGORIAS.items():
        if consecutive_blocks >= 4 and not events:
            log.warning("Stopping Eventbrite after %d consecutive blocked responses (HTTP %s)", consecutive_blocks, last_status)
            break
        base_url = f"https://www.eventbrite.es/d/spain--madrid/{slug}--events/?sort_by=date"
        cat_count = 0

        for page in range(1, PAGES_PER_CATEGORY + 1):
            url = f"{base_url}&page={page}"
            res = None
            for attempt in range(2):
                try:
                    res = session.get(url, timeout=15)
                    last_status = res.status_code
                    if res.status_code == 200:
                        consecutive_blocks = 0
                        break
                    if res.status_code in (429, 500, 502, 503, 504) and attempt == 0:
                        time.sleep(2.5)
                        continue
                    log.warning("Eventbrite %s page %d returned HTTP %d", slug, page, res.status_code)
                    if res.status_code in (403, 429):
                        consecutive_blocks += 1
                    res = None
                    break
                except requests.RequestException as e:
                    log.warning("Request failed for %s page %d: %s", slug, page, e)
                    res = None
                    break
            if res is None:
                break

            soup = BeautifulSoup(res.text, "html.parser")
            scripts = soup.find_all("script", type="application/ld+json")
            listing_events = _listing_events(soup)

            page_count = 0
            for s in scripts:
                try:
                    data = json.loads(s.string)
                except (json.JSONDecodeError, TypeError):
                    continue

                items = data.get("itemListElement", []) if isinstance(data, dict) else []
                for entry in items:
                    info = entry.get("item", {})
                    link = info.get("url")
                    event_match = re.search(r"(\d+)$", urlsplit(link).path.rstrip("/")) if isinstance(link, str) else None
                    if not event_match or (event_id := event_match[1]) in seen_ids:
                        continue
                    listing = listing_events.get(event_id, {})
                    if listing.get("is_cancelled") or listing.get("is_online_event"):
                        continue
                    seen_ids.add(event_id)

                    loc = info.get("location", {})
                    geo = loc.get("geo", {})
                    addr = loc.get("address", {})
                    price, currency = _extract_price(info)
                    image = _pick_first_real_image([
                        _extract_eventbrite_image(info.get("image")),
                        _extract_eventbrite_image(listing.get("image")),
                    ])
                    if not image:
                        time.sleep(0.5)
                        image = _extract_eventbrite_detail_image(session, link)
                    start = _listing_date(listing, "start", info.get("startDate"))
                    end = _listing_date(listing, "end", info.get("endDate")) or start

                    events.append({
                        "id": event_id,
                        "titulo": info.get("name"),
                        "precio": price,
                        "moneda": currency,
                        "lugar": loc.get("name"),
                        "direccion": addr.get("streetAddress")
                            or addr.get("addressLocality")
                            or "Madrid",
                        "latitud": geo.get("latitude"),
                        "longitud": geo.get("longitude"),
                        "fecha_inicio": start,
                        "fecha_fin": end,
                        "fechas_disponibles": [start] if start else [],
                        "hora_explicita": bool(listing.get("start_time") and listing.get("timezone") == "Europe/Madrid"),
                        "categorias": [nombre],
                        "url": link,
                        "url_compra": listing.get("tickets_url"),
                        "imagen": image,
                        "descripcion": (info.get("description") or "")[:500],
                        "fuente": "eventbrite",
                    })
                    page_count += 1

            cat_count += page_count
            time.sleep(REQUEST_DELAY)

        if cat_count > 0:
            log.info("%-20s: %3d events", nombre, cat_count)

    events = normalize_plan_records(events, source="eventbrite")

    if not events:
        # Nunca sobrescribir el último output bueno con una lista vacía:
        # cero eventos aquí significa scrape bloqueado, no "no hay planes".
        detail = f" (last HTTP {last_status})" if last_status is not None else ""
        raise RuntimeError(f"No Eventbrite events collected{detail}")

    # Save
    OUTPUT_FILE.write_text(
        json.dumps(events, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    log.info("Saved %d events to %s", len(events), OUTPUT_FILE)
    return events


if __name__ == "__main__":
    results = scrape_eventbrite()
    with_price = sum(1 for e in results if e["precio"] is not None)
    with_coords = sum(1 for e in results if e["latitud"] is not None)
    log.info(
        "Summary: %d events, %d with coords, %d with price",
        len(results), with_coords, with_price,
    )