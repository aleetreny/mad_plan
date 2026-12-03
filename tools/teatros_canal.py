"""Teatros del Canal programme and show pages on the public CDCM site."""

from __future__ import annotations

import json
import logging
import re
import time
from datetime import datetime, timedelta
from pathlib import Path
from urllib.parse import parse_qs, urljoin, urlsplit
from zoneinfo import ZoneInfo

import requests
from bs4 import BeautifulSoup

try:
    from .normalization import normalize_plan_records, plan_merge_key
    from .pipeline_snapshots import read_records
except ImportError:
    from normalization import normalize_plan_records, plan_merge_key
    from pipeline_snapshots import read_records

logging.basicConfig(level=logging.INFO, format="%(levelname)s | %(message)s")
log = logging.getLogger(__name__)

BASE_URL = "https://www.cdcm.madrid"
AGENDA_URL = f"{BASE_URL}/teatroscanal/programacion"
OUTPUT_FILE = Path(__file__).resolve().parent.parent / "outputs" / "eventos_teatros_canal.json"
SOURCE_NAME = "teatros_canal"
MADRID_TZ = ZoneInfo("Europe/Madrid")
TIME_RE = re.compile(r"\b([012]?\d)[.:]([0-5]\d)\s*h\b", re.I)
WEEKDAYS = ("lunes", "martes", "miércoles", "jueves", "viernes", "sábado", "domingo")


def _get(session: requests.Session, url: str, **kwargs) -> requests.Response:
    response = session.get(url, timeout=(8, 20), **kwargs)
    response.raise_for_status()
    return response


def _settings(soup: BeautifulSoup) -> dict:
    node = soup.select_one('script[data-drupal-selector="drupal-settings-json"]')
    return json.loads(node.string) if node and node.string else {}


def _discover(session: requests.Session) -> list[str]:
    soup = BeautifulSoup(_get(session, AGENDA_URL).content, "html.parser")
    views = _settings(soup).get("views") or {}
    view = next(iter(views.get("ajaxViews", {}).values()), None)
    urls = {}
    visited = set()
    while True:
        for link in soup.select('a[href*="/teatroscanal/espectaculo/"]'):
            url = urljoin(BASE_URL, link["href"]).split("?", 1)[0]
            if url.startswith(f"{BASE_URL}/teatroscanal/espectaculo/"):
                urls[url] = None
        next_link = soup.select_one('a[rel="next"][href*="page="]')
        if not next_link:
            break
        page = parse_qs(urlsplit(next_link["href"]).query)["page"][0]
        if not view or not views.get("ajax_path") or page in visited or len(visited) >= 20:
            raise RuntimeError("CDCM programme pagination did not advance")
        visited.add(page)
        time.sleep(0.5)
        commands = _get(session, urljoin(BASE_URL, views["ajax_path"]), params={
            **view, "page": page, "_wrapper_format": "drupal_ajax",
        }).json()
        html = next((command.get("data") for command in commands
                     if command.get("method") == "infiniteScrollInsertView"), None)
        if not html:
            raise RuntimeError(f"CDCM did not return programme page {page}")
        soup = BeautifulSoup(html, "html.parser")
    return list(urls)


def _event_schema(soup: BeautifulSoup) -> dict:
    for node in soup.select('script[type="application/ld+json"]'):
        try:
            schema = json.loads(node.string or "")
        except ValueError:
            continue
        if isinstance(schema, dict) and schema.get("@type") == "Event":
            return schema
    return {}


def _local_time(value: str) -> datetime:
    parsed = datetime.fromisoformat(value)
    return parsed.astimezone(MADRID_TZ) if parsed.tzinfo else parsed.replace(tzinfo=MADRID_TZ)


def _text(soup: BeautifulSoup, selector: str) -> str:
    node = soup.select_one(selector)
    return " ".join(node.stripped_strings) if node else ""


def _clock(text: str) -> str | None:
    times = {(int(hour), minute) for hour, minute in TIME_RE.findall(text) if int(hour) < 24}
    if len(times) != 1:
        return None
    hour, minute = times.pop()
    return f"{hour:02}:{minute}"


def _weekday_times(soup: BeautifulSoup) -> dict[int, str]:
    timetable = {}
    for row in soup.select(".field--name-field-dates-times tr"):
        cells = row.find_all("td", recursive=False)
        if len(cells) != 2 or not (hour := _clock(cells[1].get_text(" ", strip=True))):
            continue
        days = cells[0].get_text(" ", strip=True).casefold()
        matched = [index for index, day in enumerate(WEEKDAYS) if day in days]
        if len(matched) == 2 and " a " in days:
            matched = list(range(matched[0], matched[-1] + 1))
        for day in matched:
            if day in timetable and timetable[day] != hour:
                return {}
            timetable[day] = hour
    return timetable


def _schedule(schema: dict, soup: BeautifulSoup) -> tuple[str | None, str | None, list[str]]:
    spans = []
    for item in schema.get("eventSchedule") or [schema]:
        if item.get("startDate"):
            start = _local_time(item["startDate"])
            end = _local_time(item["endDate"]) if item.get("endDate") else start
            if end.date() >= start.date():
                spans.append((start, end))
    if not spans:
        return None, None, []
    spans.sort()
    start, end = spans[0][0], max(last for _, last in spans)
    if start.date() == end.date():
        # The schema often gives midnight; the visible block gives showtime.
        hour = _clock(_text(soup, ".field--name-field-dates-times"))
        if hour or start.hour or start.minute:
            begins = f"{start.date()}T{hour}" if hour else start.isoformat()
            ends = end.isoformat() if end != start and end.hour < 23 else None
            return begins, ends, []
        return start.date().isoformat(), end.date().isoformat(), []

    timetable = _weekday_times(soup)
    dates = set()
    for first, last in spans:
        if first.date() == last.date():
            dates.add(f"{first.date()}T{timetable[first.weekday()]}"
                      if first.weekday() in timetable else first.date().isoformat())
        elif timetable and (last.date() - first.date()).days <= 180:
            day = first.date()
            while day <= last.date():
                if day.weekday() in timetable:
                    dates.add(f"{day}T{timetable[day.weekday()]}")
                day += timedelta(days=1)
    return start.date().isoformat(), end.date().isoformat(), sorted(dates)


def _record(session: requests.Session, url: str) -> dict | None:
    soup = BeautifulSoup(_get(session, url).content, "html.parser")
    schema = _event_schema(soup)
    if not schema or not schema.get("name") or schema.get("additionalType") not in (None, "show"):
        return None
    start, end, sessions = _schedule(schema, soup)
    if not start:
        return None
    address = (schema.get("location") or {}).get("address") or {}
    room = _text(soup, ".field--name-field-dates-times p strong")
    if not room.startswith("Sala "):
        room = ""
    venue = f"Teatros del Canal · {room}" if room else "Teatros del Canal"
    price_text = _text(soup, ".field--name-field-price")
    schedule_text = _text(soup, ".field--name-field-dates-times")
    price_match = re.search(r"(\d+(?:[.,]\d+)?)\s*€", price_text)
    price = float(price_match[1].replace(",", ".")) if price_match else None
    if price is None and re.search(r"\b(?:entrada libre|gratuit[oa]|gratis)\b",
                                   f"{price_text} {schedule_text}", re.I):
        price = 0.0
    ticket = soup.select_one('.content-header a[href^="https://entradas.teatroscanal.com/"]')
    description = _text(soup, ".field--name-field-info") or schema.get("description")
    return {
        "id": urlsplit(url).path.rstrip("/").rsplit("/", 1)[-1],
        "titulo": schema["name"],
        "subtitulo": schema.get("description"),
        "descripcion": description,
        "precio": price,
        "moneda": "EUR" if price is not None else None,
        "lugar": venue,
        "direccion": address.get("streetAddress"),
        "fecha_inicio": start,
        "fecha_fin": end,
        "fechas_disponibles": sessions,
        "sesiones_explicitas": True,
        "categorias": [_text(soup, ".field--name-field-main-event-category")],
        "url": url,
        "url_compra": ticket["href"] if ticket else None,
        "imagen": schema.get("image") if isinstance(schema.get("image"), str) else None,
    }


def scrape_teatros_canal() -> list[dict]:
    with requests.Session() as session:
        session.headers.update({
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36",
            "Accept-Language": "es-ES,es;q=0.9",
        })
        urls = _discover(session)
        records = []
        for url in urls:
            time.sleep(0.4)
            try:
                record = _record(session, url)
            except (requests.RequestException, ValueError) as error:
                log.warning("Skipping CDCM detail %s: %s", url, error)
                continue
            if record:
                records.append(record)

    # Keep shared plan IDs when a previous website used a WordPress numeric ID
    # for the same show and either the slug or the vendor's event ID still matches.
    previous = read_records(OUTPUT_FILE)
    previous_ids = {}
    for item in previous:
        if item.get("fuente_id"):
            previous_ids[plan_merge_key(item)] = item["fuente_id"]
            path = urlsplit(item.get("url") or "").path.rstrip("/")
            if "/espectaculo/" in path:
                previous_ids[path.rsplit("/", 1)[-1]] = item["fuente_id"]
    for item in records:
        item["id"] = previous_ids.get(plan_merge_key(item)) or previous_ids.get(item["id"], item["id"])
    normalized = normalize_plan_records(records, source=SOURCE_NAME)
    if not normalized:
        raise RuntimeError("CDCM returned no current shows")
    OUTPUT_FILE.write_text(json.dumps(normalized, indent=2, ensure_ascii=False), encoding="utf-8")
    log.info("Saved %d current shows from %d programme links", len(normalized), len(urls))
    return normalized


if __name__ == "__main__":
    scrape_teatros_canal()
