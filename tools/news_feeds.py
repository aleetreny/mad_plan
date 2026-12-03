"""Shared scraper for Madrid news published as RSS/Atom feeds or WordPress REST.

Each news source keeps a thin `tools/<name>.py` that declares a `NewsSource`
and calls `main()`. This module fetches the declared feeds with an honest
User-Agent, keeps culture, leisure and city-life items, and writes
`outputs/noticias_<name>.json` through `normalize_news_records`.

Only headline, a short summary, the lead image and the link are kept: the
full article text that some feeds embed is never stored.

The script exits non-zero when a feed cannot be read or nothing relevant is
left, so `scrape_all.py` keeps the previous snapshot and counts the failure.
"""

from __future__ import annotations

import json
import logging
import re
import time
import unicodedata
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from html import unescape
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

import requests
from bs4 import BeautifulSoup

try:
    from .normalization import MADRID_TZ, NEWS_LOOKBACK_DAYS, news_title_key, news_url_key, normalize_news_records
    from .pipeline_snapshots import web_url
except ImportError:
    from normalization import MADRID_TZ, NEWS_LOOKBACK_DAYS, news_title_key, news_url_key, normalize_news_records
    from pipeline_snapshots import web_url

logging.basicConfig(level=logging.INFO, format="%(levelname)s | %(message)s")
log = logging.getLogger(__name__)

OUTPUTS_DIR = Path(__file__).resolve().parent.parent / "outputs"
USER_AGENT = "Mozilla/5.0 (compatible; MadPlanBot/1.0; +https://aleetreny.github.io/mad_plan/)"
REQUEST_TIMEOUT = 30
REQUEST_ATTEMPTS = 3
REQUEST_DELAY_SECONDS = 1.5
MAX_FEED_BYTES = 8 * 1024 * 1024
SUMMARY_MAX_CHARS = 300
MIN_SUMMARY_CHARS = 25
MIN_IMAGE_WIDTH = 300

NS = {
    "atom": "http://www.w3.org/2005/Atom",
    "content": "http://purl.org/rss/1.0/modules/content/",
    "dc": "http://purl.org/dc/elements/1.1/",
    "dcterms": "http://purl.org/dc/terms/",
    "media": "http://search.yahoo.com/mrss/",
}


def _terms(*patterns: str) -> re.Pattern[str]:
    """Word-start alternatives matched against accent-folded, lowercased text."""
    return re.compile(r"\b(?:" + "|".join(patterns) + ")")


# Signals that an item is about culture, leisure, plans or city life. Each
# alternative is anchored at a word start, so "ocio" does not match "negocio".
LEISURE_TERMS = _terms(
    r"exposici", r"expos?\b", r"muestras?\b", r"museos?\b", r"conciertos?\b", r"festival", r"teatros?\b",
    r"danza", r"ballet", r"cines?\b", r"pelicula", r"estreno", r"musical", r"musica\b", r"musicos?\b",
    r"operas?\b", r"zarzuela", r"flamenco", r"jazz", r"orquesta", r"coros?\b", r"auditorio", r"libreria",
    r"libros?\b", r"literatur", r"poesia", r"escritor", r"ferias?\b", r"mercadillo",
    r"mercados? (?:de|navide|gastro)",
    r"navidad", r"navide", r"belen", r"luces\b", r"alumbrado", r"pistas? de hielo", r"cabalgata",
    r"reyes magos", r"carnaval", r"verbena", r"fiestas?\b", r"restaurantes?\b", r"gastronom", r"tapas?\b",
    r"chefs?\b", r"tabernas?\b", r"cafeteria", r"pasteleria", r"bomboneria", r"churreria", r"visitas?\b",
    r"rutas?\b", r"recorridos?\b", r"paseos?\b", r"planes\b", r"que hacer", r"ocio\b", r"agenda",
    r"gratis\b", r"gratuit", r"palacios?\b", r"jardin", r"parques?\b", r"patrimonio", r"monumento",
    r"arte\b", r"artistas?\b", r"galeria", r"fotograf", r"ilustraci", r"espectaculo", r"circo", r"comedia",
    r"monologo", r"infantil", r"talleres?\b", r"nochevieja", r"campanadas", r"programacion",
    r"centenario", r"guia\b", r"placa\b", r"cultura", r"videojuego", r"geek",
)
# Obituaries and crime that leak into culture sections. Kept narrow because
# play and film titles often contain words such as "muerte".
HARD_NEWS_TERMS = _terms(
    r"fallec", r"muere a los", r"detenid", r"detien", r"heridos?\b", r"heridas?\b", r"asesinad",
    r"apunal", r"homicid", r"atropell", r"incendio", r"juzgado", r"tribunal",
)
# Politics, crime and public services that dominate general city feeds.
CIVIC_NEWS_TERMS = _terms(
    r"elecci", r"electoral", r"pp\b", r"psoe", r"vox\b", r"mas madrid", r"sumar\b", r"podemos",
    r"feijoo", r"sanchez", r"ayuso", r"almeida", r"asamblea", r"presupuesto", r"desahuci", r"huelga",
    r"sindicato", r"manifestaci", r"viviendas?\b", r"alquiler", r"inmobiliari", r"pisos?\b", r"sanidad",
    r"hospital", r"urgencias", r"colegios?\b", r"institutos?\b", r"profesor", r"votos?\b", r"votar",
    r"votad", r"diputad", r"averia", r"basura", r"multas?\b", r"contamina", r"emisiones", r"gripe",
    r"sepe\b", r"subsidio", r"impuesto", r"tasa\b", r"tarifa", r"muert", r"muere\b", r"policia",
    r"guardia civil", r"accidente", r"robos?\b", r"juez", r"fiscal", r"condena", r"denuncia",
    r"cierres\b", r"educacion publica",
)
# Paid placements are never news, whatever the feed calls them.
SPONSORED_TERMS = _terms(r"promocionado", r"patrocinado", r"publirreportaje", r"contenido de marca", r"notas? de prensa")
# For feeds that mix national culture with Madrid: the city, its region and
# venues that headlines name without saying "Madrid".
MADRID_TERMS = _terms(
    r"madrid", r"madrilen", r"prado\b", r"reina sofia", r"thyssen", r"caixaforum", r"circulo de bellas artes",
    r"colecciones reales", r"palacio real", r"museo del traje", r"teatro real", r"zarzuela", r"gran via",
    r"matadero", r"conde ?duque", r"fernan gomez", r"teatro espanol", r"maria guerrero", r"lope de vega",
    r"la abadia", r"price\b", r"cineteca", r"teatros del canal", r"puerta del sol", r"real casa de correos",
    r"retiro\b", r"daoiz", r"alcala de henares", r"movistar arena", r"bernabeu", r"ifema", r"lavapies",
    r"malasana", r"chueca", r"cibeles", r"plaza mayor", r"biblioteca nacional",
)

# Lead images that are actually site chrome, trackers or stock fillers.
NON_PHOTO_IMAGE_TOKENS = (
    "logo", "placeholder", "no-image", "noimage", "sin-imagen", "sin_imagen", "default-image",
    "default_image", "avatar", "gravatar", "favicon", "/icon", "sprite", "pixel", "blank.", "spacer",
    "imrworldwide", "1x1", "unsplash.com",
)
NON_PHOTO_EXTENSIONS = (".svg", ".gif", ".ico")

# Link-only descriptions ("Leer", "Seguir leyendo") and WordPress boilerplate.
READ_MORE_RE = re.compile(r"^(?:leer(?: mas)?|seguir leyendo|leer noticia completa|read more)$")
READ_MORE_TAIL_RE = re.compile(r"\s*(?:…|\.\.\.)?\s*(?:\[\s*(?:…|\.\.\.)\s*\]|Leer más|Seguir leyendo|Read more)\s*$", re.I)
WP_APPEARED_RE = re.compile(r"\s*The post .{1,300} appeared first on .{1,120}\.?\s*$", re.S)
# WordPress builds missing excerpts from the article's subheadings, e.g.
# "Una obra declarada ilegal Subastas fallidas", with no punctuation at all.
PROSE_PUNCTUATION_RE = re.compile(r"[.,;:!?…]")


class FeedBlocked(requests.RequestException):
    """A bot wall answered with an HTML page; retrying would not help."""


@dataclass(frozen=True)
class Feed:
    url: str
    kind: str = "rss"  # "rss" (RSS 2.0 or Atom) or "wordpress" (WP REST posts)
    relevance: str = "section"  # "section": trusted section; "keywords": general feed
    params: dict[str, Any] = field(default_factory=dict)
    category: str | None = None
    # Require a Madrid signal (MADRID_TERMS) in headline, summary, tags or categories.
    madrid_only: bool = False
    # Keep only article URLs under these paths; for feeds that inject other sections.
    url_paths: tuple[str, ...] = ()
    # WordPress category slugs, resolved to IDs on every run.
    wp_categories: tuple[str, ...] = ()
    wp_exclude_categories: tuple[str, ...] = ()


@dataclass(frozen=True)
class NewsSource:
    name: str
    feeds: tuple[Feed, ...]
    exclude_title: re.Pattern[str] | None = None
    exclude_categories: tuple[str, ...] = ()
    max_items: int = 80
    wp_max_pages: int = 3


# --------------------------------------------------------------------------
# Text helpers
# --------------------------------------------------------------------------

def _clean(value: Any) -> str:
    if value is None:
        return ""
    return " ".join(unescape(str(value)).replace("\xa0", " ").split())


def fold(value: Any) -> str:
    text = unicodedata.normalize("NFKD", _clean(value)).encode("ascii", "ignore").decode("ascii")
    return " ".join(text.lower().split())


SPACE_BEFORE_PUNCT_RE = re.compile(r"\s+([,.;:!?…»”’)\]])")
SPACE_AFTER_OPENER_RE = re.compile(r"([«“‘(\[¿¡])\s+")


def _node_text(node: Any) -> str:
    text = _clean(node.get_text(" ", strip=True))
    # Inline tags (<i>, <a>) split strings; joining them must not detach punctuation.
    return SPACE_AFTER_OPENER_RE.sub(r"\1", SPACE_BEFORE_PUNCT_RE.sub(r"\1", text))


def _html_text(value: Any) -> str:
    markup = str(value or "")
    if "<" not in markup:
        return _clean(markup)
    return _node_text(BeautifulSoup(markup, "html.parser"))


def _cap(text: str, limit: int = SUMMARY_MAX_CHARS) -> str:
    if len(text) <= limit:
        return text
    cut = text[:limit]
    sentence_end = max(cut.rfind(". "), cut.rfind("? "), cut.rfind("! "))
    if sentence_end >= limit * 0.6:
        return cut[: sentence_end + 1]
    return cut.rsplit(" ", 1)[0].rstrip(",;:") + "…"


def summarize(markup: Any, title: str = "", *, prose_only: bool = False) -> str | None:
    """Return a short standfirst from feed HTML, never the article body.

    Prefers an explicit subtitle (elDiario.es), then the first substantial
    paragraph, then the plain text. Link-only teasers and copies of the
    title return None, and so does text without punctuation when
    `prose_only` (WordPress excerpts stitched from subheadings).
    """
    raw = str(markup or "")
    text = ""
    if "<" in raw:
        soup = BeautifulSoup(raw, "html.parser")
        subtitle = soup.select_one(".subtitle, .subtitulo, .entradilla, .standfirst")
        if subtitle:
            text = _node_text(subtitle)
        if not text:
            for paragraph in soup.find_all("p"):
                candidate = _node_text(paragraph)
                if len(candidate) >= 40:
                    text = candidate
                    break
        if not text:
            text = _node_text(soup)
    else:
        text = _clean(raw)
    text = WP_APPEARED_RE.sub("", text)
    # A "[…]" cut marks an excerpt taken from a paragraph, so it counts as prose.
    stitched = prose_only and not PROSE_PUNCTUATION_RE.search(text)
    text = READ_MORE_TAIL_RE.sub("", text).strip()
    if not text or stitched or READ_MORE_RE.match(fold(text)) or len(text) < MIN_SUMMARY_CHARS:
        return None
    if news_title_key(text) and news_title_key(text) == news_title_key(title):
        return None
    return _cap(text)


# --------------------------------------------------------------------------
# Dates and images
# --------------------------------------------------------------------------

def parse_feed_datetime(value: Any, *, assume_utc: bool = False) -> str | None:
    """RFC 822 or ISO 8601 → ISO 8601 in Europe/Madrid.

    Naive values are Madrid local time unless `assume_utc` (WordPress `*_gmt`).
    """
    text = _clean(value)
    if not text:
        return None
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        try:
            parsed = parsedate_to_datetime(text)
        except (TypeError, ValueError, IndexError):
            return None
        # RFC 822 "-0000" means UTC with no local offset.
        assume_utc = True
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc if assume_utc else MADRID_TZ)
    return parsed.astimezone(MADRID_TZ).replace(microsecond=0).isoformat()


def is_real_image(url: Any, width: Any = None) -> bool:
    if not web_url(url):
        return False
    lowered = str(url).lower()
    path = urlsplit(lowered).path
    if path.endswith(NON_PHOTO_EXTENSIONS) or any(token in lowered for token in NON_PHOTO_IMAGE_TOKENS):
        return False
    try:
        return width in (None, "") or int(width) >= MIN_IMAGE_WIDTH
    except (TypeError, ValueError):
        return True


def _first_inline_image(markup: Any) -> str | None:
    raw = str(markup or "")
    if "<img" not in raw:
        return None
    for img in BeautifulSoup(raw, "html.parser").find_all("img"):
        src = img.get("src") or img.get("data-src")
        if is_real_image(src, img.get("width")):
            return src
    return None


# --------------------------------------------------------------------------
# Feed parsing
# --------------------------------------------------------------------------

def _child_text(node: ET.Element, *paths: str) -> str:
    for path in paths:
        child = node.find(path, NS)
        if child is not None and _clean(child.text):
            return child.text or ""
    return ""


def _rss_image(item: ET.Element, description: str, content: str) -> str | None:
    candidates: list[tuple[str | None, Any]] = []
    for media in item.findall("media:content", NS) + item.findall("media:group/media:content", NS):
        medium = (media.get("medium") or "").lower()
        mime = (media.get("type") or "").lower()
        if medium in {"", "image"} and (not mime or mime.startswith("image/")):
            candidates.append((media.get("url"), media.get("width")))
    for enclosure in item.findall("enclosure"):
        if (enclosure.get("type") or "image/").lower().startswith("image/"):
            candidates.append((enclosure.get("url"), None))
    for thumbnail in item.findall("media:thumbnail", NS) + item.findall("media:group/media:thumbnail", NS):
        candidates.append((thumbnail.get("url"), thumbnail.get("width")))
    for url, width in candidates:
        if is_real_image(_clean(url), width):
            return _clean(url)
    return _first_inline_image(description) or _first_inline_image(content)


def parse_rss(content: bytes) -> list[dict[str, Any]]:
    """Parse RSS 2.0 or Atom into plain entry dicts."""
    if len(content) > MAX_FEED_BYTES:
        raise ValueError(f"feed larger than {MAX_FEED_BYTES} bytes")
    root = ET.fromstring(content)
    entries: list[dict[str, Any]] = []
    if root.tag == f"{{{NS['atom']}}}feed":
        for entry in root.findall("atom:entry", NS):
            link = next(
                (el.get("href") for el in entry.findall("atom:link", NS) if el.get("rel") in (None, "alternate")),
                None,
            )
            summary = _child_text(entry, "atom:summary")
            body = _child_text(entry, "atom:content")
            entries.append({
                "id": _child_text(entry, "atom:id"),
                "title": _child_text(entry, "atom:title"),
                "url": link,
                "published": _child_text(entry, "atom:published", "atom:updated"),
                "updated": _child_text(entry, "atom:updated"),
                "summary_html": summary or body,
                "image": _rss_image(entry, summary, body),
                "categories": [el.get("term") or el.text for el in entry.findall("atom:category", NS)],
                "tags": [],
                "author": _child_text(entry, "atom:author/atom:name"),
            })
        return entries

    for item in root.iter("item"):
        description = _child_text(item, "description")
        body = _child_text(item, "content:encoded")
        keywords = _child_text(item, "media:keywords")
        entries.append({
            "id": _child_text(item, "guid"),
            "title": _child_text(item, "title"),
            "url": _child_text(item, "link"),
            "published": _child_text(item, "pubDate", "dc:date"),
            "updated": _child_text(item, "dcterms:modified"),
            "summary_html": description or body,
            "image": _rss_image(item, description, body),
            "categories": [el.text for el in item.findall("category")],
            "tags": keywords.split(",") if keywords else [],
            "author": _child_text(item, "dc:creator", "author"),
        })
    return entries


def _wp_image(post: dict[str, Any]) -> str | None:
    media = (post.get("_embedded") or {}).get("wp:featuredmedia") or []
    if not media or not isinstance(media[0], dict):
        return None
    sizes = (media[0].get("media_details") or {}).get("sizes") or {}
    for size in ("large", "medium_large", "1536x1536", "full"):
        candidate = sizes.get(size) or {}
        if is_real_image(candidate.get("source_url"), candidate.get("width")):
            return candidate["source_url"]
    source = media[0].get("source_url")
    return source if is_real_image(source) else None


def _wp_terms(post: dict[str, Any], taxonomy: str) -> list[str]:
    return [
        term.get("name")
        for group in (post.get("_embedded") or {}).get("wp:term") or []
        if isinstance(group, list)
        for term in group
        if isinstance(term, dict) and term.get("taxonomy") == taxonomy
    ]


def parse_wordpress(content: bytes) -> list[dict[str, Any]]:
    posts = json.loads(content)
    if not isinstance(posts, list):
        raise ValueError("WordPress response is not a list of posts")
    entries: list[dict[str, Any]] = []
    for post in posts:
        if not isinstance(post, dict):
            continue
        authors = (post.get("_embedded") or {}).get("author") or []
        entries.append({
            "id": str(post.get("id") or ""),
            "title": (post.get("title") or {}).get("rendered"),
            "url": post.get("link"),
            "published": parse_feed_datetime(post.get("date_gmt"), assume_utc=True)
            or parse_feed_datetime(post.get("date")),
            "updated": parse_feed_datetime(post.get("modified_gmt"), assume_utc=True),
            "summary_html": (post.get("excerpt") or {}).get("rendered"),
            "image": _wp_image(post),
            "categories": _wp_terms(post, "category"),
            "tags": _wp_terms(post, "post_tag"),
            "author": authors[0].get("name") if authors and isinstance(authors[0], dict) else None,
        })
    return entries


# --------------------------------------------------------------------------
# Records and relevance
# --------------------------------------------------------------------------

def _entry_id(entry: dict[str, Any], url: str) -> str:
    guid = _clean(entry.get("id"))
    if guid and not web_url(guid):
        return guid
    slug = urlsplit(url).path.rstrip("/").rsplit("/", 1)[-1]
    return re.sub(r"\.(?:s?html?|php)$", "", slug) or url


def build_record(entry: dict[str, Any], feed: Feed) -> dict[str, Any] | None:
    title = _html_text(entry.get("title"))
    url = _clean(entry.get("url"))
    published = parse_feed_datetime(entry.get("published"))
    if not title or not web_url(url) or not published:
        return None
    summary = summarize(entry.get("summary_html"), title, prose_only=feed.kind == "wordpress")
    categories = [_clean(value) for value in entry.get("categories") or [] if _clean(value)]
    if feed.category and feed.category not in categories:
        categories.insert(0, feed.category)
    return {
        "id": _entry_id(entry, url),
        "titulo": title,
        "descripcion": summary,
        "contenido": summary,
        "categorias": categories,
        "etiquetas": [_clean(value) for value in entry.get("tags") or [] if _clean(value)],
        "autor": _clean(entry.get("author")) or None,
        "url": url,
        "imagen": entry.get("image"),
        "fecha_publicacion": published,
        "fecha_actualizacion": parse_feed_datetime(entry.get("updated")),
    }


def relevance_reason(record: dict[str, Any], feed: Feed, source: NewsSource) -> str | None:
    """Return why a record is dropped, or None when it belongs in MadPlan."""
    title = fold(record.get("titulo"))
    categories = {fold(value) for value in record.get("categorias") or []}
    tags = {fold(value) for value in record.get("etiquetas") or []}
    if any(SPONSORED_TERMS.search(value) for value in categories | tags) or SPONSORED_TERMS.search(title):
        return "sponsored"
    if feed.url_paths and not urlsplit(record["url"]).path.startswith(feed.url_paths):
        return "other section"
    if categories & {fold(value) for value in source.exclude_categories}:
        return "excluded category"
    if source.exclude_title and source.exclude_title.search(title):
        return "excluded title"
    if HARD_NEWS_TERMS.search(title):
        return "hard news"
    blob = " ".join([title, fold(record.get("descripcion")), *categories, *tags])
    if feed.relevance == "keywords":
        if CIVIC_NEWS_TERMS.search(title):
            return "civic news"
        if not LEISURE_TERMS.search(blob):
            return "no leisure signal"
    if feed.madrid_only and not MADRID_TERMS.search(blob):
        return "not about Madrid"
    return None


# --------------------------------------------------------------------------
# HTTP
# --------------------------------------------------------------------------

def _session() -> requests.Session:
    session = requests.Session()
    session.headers.update({
        "User-Agent": USER_AGENT,
        "Accept": "application/rss+xml, application/atom+xml, application/xml;q=0.9, application/json;q=0.9, */*;q=0.5",
        "Accept-Language": "es-ES,es;q=0.9",
    })
    return session


def fetch(session: requests.Session, url: str, params: dict[str, Any] | None = None) -> requests.Response:
    """GET with retries on timeouts and 429/5xx; other HTTP errors and walls fail at once."""
    last_error: Exception | None = None
    for attempt in range(REQUEST_ATTEMPTS):
        if attempt:
            time.sleep(REQUEST_DELAY_SECONDS * 2 * attempt)
        try:
            response = session.get(url, params=params, timeout=REQUEST_TIMEOUT)
        except (requests.ConnectionError, requests.Timeout) as error:
            last_error = error
            continue
        if response.status_code in {429, 500, 502, 503, 504}:
            last_error = requests.HTTPError(f"HTTP {response.status_code} for {response.url}", response=response)
            continue
        response.raise_for_status()
        if "text/html" in response.headers.get("content-type", "").lower():
            raise FeedBlocked(f"HTML page instead of a feed at {response.url}", response=response)
        return response
    assert last_error is not None
    raise last_error


def _wp_category_ids(session: requests.Session, feed: Feed) -> dict[str, str]:
    slugs = (*feed.wp_categories, *feed.wp_exclude_categories)
    if not slugs:
        return {}
    url = feed.url.rsplit("/posts", 1)[0] + "/categories"
    found = {
        item.get("slug"): str(item.get("id"))
        for item in json.loads(fetch(session, url, {"slug": ",".join(slugs), "per_page": 100, "_fields": "id,slug"}).content)
        if isinstance(item, dict)
    }
    missing = [slug for slug in slugs if slug not in found]
    if missing:
        raise ValueError(f"WordPress categories not found at {url}: {', '.join(missing)}")
    time.sleep(REQUEST_DELAY_SECONDS)
    params = {}
    if feed.wp_categories:
        params["categories"] = ",".join(found[slug] for slug in feed.wp_categories)
    if feed.wp_exclude_categories:
        params["categories_exclude"] = ",".join(found[slug] for slug in feed.wp_exclude_categories)
    return params


def _read_feed(session: requests.Session, feed: Feed, source: NewsSource) -> list[dict[str, Any]]:
    if feed.kind == "rss":
        return parse_rss(fetch(session, feed.url).content)
    if feed.kind != "wordpress":
        raise ValueError(f"Unsupported feed kind: {feed.kind}")
    after = datetime.now(timezone.utc) - timedelta(days=NEWS_LOOKBACK_DAYS)
    params = {
        "per_page": 50,
        "orderby": "date",
        "order": "desc",
        "after": after.replace(microsecond=0, tzinfo=None).isoformat(),
        "_embed": "author,wp:featuredmedia,wp:term",
        # Never download the article body.
        "_fields": "id,date,date_gmt,modified_gmt,link,title,excerpt,_links,_embedded",
        **_wp_category_ids(session, feed),
        **feed.params,
    }
    entries: list[dict[str, Any]] = []
    for page in range(1, source.wp_max_pages + 1):
        if page > 1:
            time.sleep(REQUEST_DELAY_SECONDS)
        response = fetch(session, feed.url, {**params, "page": page})
        entries.extend(parse_wordpress(response.content))
        if page >= int(response.headers.get("X-WP-TotalPages") or 1):
            break
    return entries


# --------------------------------------------------------------------------
# Pipeline
# --------------------------------------------------------------------------

def collect(source: NewsSource, session: requests.Session | None = None) -> list[dict[str, Any]]:
    """Fetch every feed of a source and return relevant, normalized records.

    Raises when any feed fails, so a partial read never replaces a snapshot.
    """
    session = session or _session()
    records: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    dropped: dict[str, int] = {}
    for index, feed in enumerate(source.feeds):
        if index:
            time.sleep(REQUEST_DELAY_SECONDS)
        entries = _read_feed(session, feed, source)
        log.info("%s: %d entries from %s", source.name, len(entries), feed.url)
        for entry in entries:
            record = build_record(entry, feed)
            if record is None:
                dropped["incomplete"] = dropped.get("incomplete", 0) + 1
                continue
            keys = {
                (kind, key)
                for kind, key in (("url", news_url_key(record["url"])), ("title", news_title_key(record["titulo"])))
                if key
            }
            if keys & seen:
                continue
            reason = relevance_reason(record, feed, source)
            if reason:
                dropped[reason] = dropped.get(reason, 0) + 1
                continue
            seen.update(keys)
            records.append(record)

    normalized = normalize_news_records(records, source=source.name)[: source.max_items]
    if dropped:
        log.info("%s: dropped %s", source.name, ", ".join(f"{count} {why}" for why, count in sorted(dropped.items())))
    return normalized


def output_path(source: NewsSource) -> Path:
    return OUTPUTS_DIR / f"noticias_{source.name}.json"


def main(source: NewsSource) -> int:
    try:
        records = collect(source)
    except (requests.RequestException, ET.ParseError, ValueError) as error:
        log.error("%s: feed failed, keeping the previous output: %s", source.name, error)
        return 1
    if not records:
        log.error("%s: no recent relevant news, keeping the previous output", source.name)
        return 1
    output_path(source).write_text(json.dumps(records, indent=2, ensure_ascii=False), encoding="utf-8")
    with_image = sum(1 for record in records if record.get("imagen"))
    with_summary = sum(
        1 for record in records
        if news_title_key(record.get("resumen")) != news_title_key(record.get("titulo"))
    )
    log.info(
        "%s: saved %d news (%d with image, %d with summary, newest %s) to %s",
        source.name, len(records), with_image, with_summary, records[0]["publicado_en"], output_path(source),
    )
    return 0
