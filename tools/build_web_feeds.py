"""Build the slim, minified JSON feeds consumed by the MadPlan frontend.

The merged archive feeds (`eventos_madrid_all.json`) keep every field for
debugging, but the web only needs a fraction of them. This module produces
`eventos_web.json` and `noticias_web.json`: current records only, capped text,
capped sessions and no placeholder images — roughly 4x smaller on disk.
"""

from __future__ import annotations

import json
import re
import unicodedata
from datetime import date, datetime
from html import unescape
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

try:
    from .normalization import MADRID_TZ, is_current_plan_record, is_recent_news_record, madrid_today
    from .pipeline_snapshots import atomic_write, read_records, web_url
except ImportError:
    from normalization import MADRID_TZ, is_current_plan_record, is_recent_news_record, madrid_today
    from pipeline_snapshots import atomic_write, read_records, web_url

ROOT = Path(__file__).resolve().parent.parent
OUTPUTS_DIR = ROOT / "outputs"
EVENTS_WEB_FILE = OUTPUTS_DIR / "eventos_web.json"
NEWS_WEB_FILE = OUTPUTS_DIR / "noticias_web.json"

SUMMARY_MAX_CHARS = 260
DESCRIPTION_MAX_CHARS = 900
MAX_SESSIONS = 8
MAX_SOURCE_LINKS = 6

PLACEHOLDER_IMAGE_TOKENS = (
    "images.unsplash.com", "source.unsplash.com", "/img/ifema-madrid/rrss-ifema.jpg",
)

# Madrid metro bounding box: coordinates outside it are either wrong venue
# data or events genuinely outside the city; both pollute the map.
MADRID_BOUNDS = {"lat": (40.25, 40.60), "lon": (-3.92, -3.48)}

GENERIC_PLACES = {
    "madrid", "madrid centro", "centro", "online", "espana", "comunidad de madrid",
    "varias localizaciones", "varias ubicaciones", "varios espacios", "varias salas",
}


def strip_placeholder_images(events: list[dict]) -> int:
    """Remove legacy Unsplash placeholder images so covers stay honest."""
    stripped = 0
    for event in events:
        image = event.get("imagen") or ""
        if (image and not web_url(image)) or event.get("imagen_placeholder") or any(
            token in image.lower() for token in PLACEHOLDER_IMAGE_TOKENS
        ):
            event["imagen"] = None
            event.pop("imagen_placeholder", None)
            stripped += 1
    return stripped


def _text(value: Any) -> str:
    """Whitespace-collapse + decode stray HTML entities (&amp;, &quot;…)."""
    return " ".join(unescape(unescape(str(value or ""))).split())


def _cap(text: Any, limit: int) -> str | None:
    if not text:
        return None
    value = _text(text)
    if not value:
        return None
    if len(value) <= limit:
        return value
    return value[: limit - 1].rsplit(" ", 1)[0] + "…"


ROMAN_NUMERAL_RE = re.compile(
    r"\b(?:xl(?:ix|iv|v?i{0,3})|x{1,3}(?:ix|iv|v?i{0,3})|ix|iv|vi{1,3}|i{2,3}|v|x)\b",
    re.IGNORECASE,
)
UPPERCASE_ACRONYMS_RE = re.compile(
    r"\b(?:dj|ai|ia|tv|vip|vr|3d|vose|ifema|bne|ucm|csic|adn|fm|edm|mncn|cba|cdcm|bpm)\b",
    re.IGNORECASE,
)
HTTPS_UPGRADE_HOSTS = {"www.madrid.es", "madrid.es", "datos.madrid.es"}


def _smart_title(title: str) -> str:
    """Sentence-case shouty ALL-CAPS titles ("DINOLANDIA…" → "Dinolandia…")
    while keeping Roman numerals (XXI, XLV, IV) and known acronyms uppercase."""
    if len(title) <= 12 or not title.isupper():
        return title
    lowered = title.lower()
    chars = list(lowered)
    capitalize_next = True
    for index, char in enumerate(chars):
        if capitalize_next and char.isalpha():
            chars[index] = char.upper()
            capitalize_next = False
        elif char in ":.¡!¿?":
            capitalize_next = True
    cased = "".join(chars)
    cased = ROMAN_NUMERAL_RE.sub(lambda m: m.group(0).upper(), cased)
    cased = UPPERCASE_ACRONYMS_RE.sub(lambda m: m.group(0).upper(), cased)
    return cased


def _normalize_place_token(value: Any) -> str:
    text = " ".join(str(value or "").lower().replace(",", " ").split())
    for suffix in (" españa", " spain"):
        text = text.removesuffix(suffix)
    return (
        unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode().strip(" .,")
    )


def _clean_coordinates(event: dict) -> tuple[float | None, float | None]:
    lat = _round_coord(event.get("latitud"))
    lon = _round_coord(event.get("longitud"))
    if lat is None or lon is None:
        return None, None
    # Out of the metro area: wrong venue data or a plan outside the city.
    if not (
        MADRID_BOUNDS["lat"][0] <= lat <= MADRID_BOUNDS["lat"][1]
        and MADRID_BOUNDS["lon"][0] <= lon <= MADRID_BOUNDS["lon"][1]
    ):
        return None, None
    # Coordinates without a concrete venue are just "somewhere in Madrid":
    # they stack hundreds of markers on Puerta del Sol.
    lugar = _normalize_place_token(event.get("lugar"))
    direccion = _normalize_place_token(event.get("direccion"))
    if (not lugar or lugar in GENERIC_PLACES) and (not direccion or direccion in GENERIC_PLACES):
        return None, None
    return lat, lon


def _round_coord(value: Any) -> float | None:
    if value is None:
        return None
    try:
        return round(float(value), 5)
    except (TypeError, ValueError):
        return None


def _slim_sessions(event: dict, today: date) -> list[dict]:
    # For "rango"/"puntual" plans the stored sessions are just the window
    # endpoints, not real dates a user can attend — showing them as
    # "próximas fechas" is misleading, so the web feed only keeps sessions
    # for genuinely multi-date plans.
    if event.get("modo_fecha") != "multiple":
        return []
    now = datetime.now(MADRID_TZ)
    future = []
    for session in event.get("sesiones") or []:
        day = session.get("fecha") or ""
        if day < today.isoformat():
            continue
        if day == now.date().isoformat() and session.get("datetime"):
            try:
                instant = datetime.fromisoformat(session["datetime"])
                if (instant if instant.tzinfo else instant.replace(tzinfo=MADRID_TZ)) < now:
                    continue
            except ValueError:
                continue
        future.append(session)
    return future[:MAX_SESSIONS]


def _web_url(value: Any) -> str | None:
    """Only http(s) URLs reach the web feed (drops mailto:, tel:, etc.).
    Upgrades known HSTS municipal hosts from http:// to https://."""
    url = str(value or "").strip()
    if not web_url(url):
        return None
    parsed = urlsplit(url)
    if parsed.scheme == "http" and (parsed.hostname or "").lower() in HTTPS_UPGRADE_HOSTS:
        return "https://" + url[len("http://"):]
    return url


def _canonical_link_key(url: str) -> str:
    parsed = urlsplit(url)
    host = (parsed.hostname or "").lower()
    path = parsed.path.rstrip("/")
    query = f"?{parsed.query}" if parsed.query else ""
    return f"{host}{path}{query}"


def _slim_source_links(event: dict) -> list[dict]:
    metadata = event.get("metadata") or {}
    links = metadata.get("source_links") or []
    slim: list[dict] = []
    index_by_url: dict[str, int] = {}
    for link in links:
        if not isinstance(link, dict):
            continue
        cleaned_url = _web_url(link.get("url"))
        if not cleaned_url:
            continue
        url_key = _canonical_link_key(cleaned_url)
        kind = link.get("kind") or "detalle"
        existing_idx = index_by_url.get(url_key)
        if existing_idx is not None:
            existing = slim[existing_idx]
            if existing.get("kind") != "compra" and kind == "compra":
                existing["kind"] = "compra"
            if existing.get("precio") is None and link.get("precio") is not None:
                existing["precio"] = link.get("precio")
            if existing.get("es_gratis") is None and link.get("es_gratis") is not None:
                existing["es_gratis"] = link.get("es_gratis")
            continue
        if len(slim) >= MAX_SOURCE_LINKS:
            continue
        index_by_url[url_key] = len(slim)
        slim.append(
            {
                "fuente": link.get("fuente"),
                "url": cleaned_url,
                "kind": kind,
                "precio": link.get("precio"),
                "es_gratis": link.get("es_gratis"),
            }
        )
    return slim


def slim_event(event: dict, today: date) -> dict:
    resumen = _cap(event.get("resumen"), SUMMARY_MAX_CHARS)
    titulo = _smart_title(_text(event.get("titulo")))
    if resumen and titulo and resumen.casefold().rstrip(".…") == titulo.casefold().rstrip("."):
        resumen = None

    contenido = event.get("contenido") or ""
    descripcion = event.get("descripcion") or ""
    body = contenido if len(contenido) > len(descripcion) else descripcion
    body_capped = _cap(body, DESCRIPTION_MAX_CHARS)
    if body_capped and titulo and body_capped.casefold().rstrip(".…") == titulo.casefold().rstrip("."):
        body_capped = None

    metadata = event.get("metadata") or {}
    related_sources = event.get("fuentes_relacionadas") or []
    lat, lon = _clean_coordinates(event)

    slim = {
        "id": event.get("id"),
        "titulo": titulo,
        "subtitulo": _cap(event.get("subtitulo"), SUMMARY_MAX_CHARS),
        "resumen": resumen,
        "descripcion": body_capped,
        "imagen": event.get("imagen") or None,
        "fuente": event.get("fuente"),
        "fuentes_relacionadas": related_sources if len(related_sources) > 1 else None,
        "categorias_normalizadas": event.get("categorias_normalizadas") or [],
        "categoria_principal_norm": event.get("categoria_principal_norm"),
        "url": _web_url(event.get("url")),
        "url_compra": _web_url(event.get("url_compra")),
        "lugar": _text(event.get("lugar")) or None,
        "direccion": _text(event.get("direccion")) or None,
        "latitud": lat,
        "longitud": lon,
        "precio": event.get("precio"),
        "moneda": event.get("moneda"),
        "es_gratis": event.get("es_gratis"),
        "modo_fecha": event.get("modo_fecha"),
        "estado_temporal": event.get("estado_temporal"),
        "fecha_inicio": event.get("fecha_inicio"),
        "fecha_fin": event.get("fecha_fin"),
        "datetime_inicio": event.get("datetime_inicio"),
        "proxima_fecha": event.get("proxima_fecha"),
        "proximo_datetime": event.get("proximo_datetime"),
        "sort_datetime": event.get("sort_datetime"),
        "vigente_hasta": event.get("vigente_hasta"),
        "sesiones": _slim_sessions(event, today),
        "source_links": _slim_source_links(event),
        "valoracion": metadata.get("valoracion"),
    }
    return {key: value for key, value in slim.items() if value not in (None, [], "")}


def slim_news(item: dict) -> dict:
    titulo = _smart_title(_text(item.get("titulo")))
    resumen = _cap(item.get("resumen"), 280)
    # normalize_news_records falls back to the headline when a feed has no standfirst.
    if resumen and resumen.casefold().rstrip(".…") == titulo.casefold().rstrip(".…"):
        resumen = None
    slim = {
        "id": item.get("id"),
        "titulo": titulo,
        "resumen": resumen,
        "imagen": item.get("imagen") or None,
        "fuente": item.get("fuente"),
        "categoria_principal_norm": item.get("categoria_principal_norm"),
        "url": _web_url(item.get("url")),
        "publicado_en": item.get("publicado_en"),
        "sort_datetime": item.get("sort_datetime"),
    }
    return {key: value for key, value in slim.items() if value not in (None, "")}


def _publication_errors(path: Path, records: list[dict], eligible) -> list[str]:
    if not records:
        return [f"{path.name}: empty candidate"]
    previous_count = sum(1 for record in read_records(path) if eligible(record))
    ids = {record.get("id") for record in records}
    errors = []
    if len(records) < previous_count * 0.70:
        errors.append(f"{path.name}: {len(records)}/{previous_count} still-current published records")
    if len(ids) != len(records) or any(
        not record.get("id") or not record.get("titulo") or not record.get("url")
        or not record.get("categoria_principal_norm")
        for record in records
    ):
        errors.append(f"{path.name}: duplicate IDs or missing required fields")
    return errors


def build_web_feeds(
    events: list[dict], news: list[dict], *, publication_errors: list[str] | None = None,
) -> dict:
    today = madrid_today()
    current_events = [
        slim_event(event, today)
        for event in events
        if is_current_plan_record(event, today=today)
    ]
    recent_news = [slim_news(item) for item in news if is_recent_news_record(item)]
    errors = list(publication_errors or [])
    errors.extend(_publication_errors(EVENTS_WEB_FILE, current_events, is_current_plan_record))
    errors.extend(_publication_errors(NEWS_WEB_FILE, recent_news, is_recent_news_record))
    if not errors:
        # Serialize both before either output moves. A rejected build leaves the
        # exact web feeds in place and CI commits/publishes only on success.
        outputs = {
            EVENTS_WEB_FILE: json.dumps(current_events, ensure_ascii=False, separators=(",", ":"), allow_nan=False),
            NEWS_WEB_FILE: json.dumps(recent_news, ensure_ascii=False, separators=(",", ":"), allow_nan=False),
        }
        for path, payload in outputs.items():
            atomic_write(path, payload.encode())
    return {"events": len(current_events), "news": len(recent_news), "errors": errors}


if __name__ == "__main__":
    events_source = OUTPUTS_DIR / "eventos_madrid_all.json"
    news_source = OUTPUTS_DIR / "noticias_madrid_all.json"
    events = json.loads(events_source.read_text(encoding="utf-8")) if events_source.exists() else []
    news = json.loads(news_source.read_text(encoding="utf-8")) if news_source.exists() else []
    stats = build_web_feeds(events, news)
    print(json.dumps(stats))
    if stats["errors"]:
        raise SystemExit(1)
