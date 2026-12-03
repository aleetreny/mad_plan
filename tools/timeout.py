"""
Time Out Madrid news scraper.

Time Out relaunched timeout.es in late November 2026 ("to2026" skin): the old
`/madrid/es/sitemaps` and `/madrid/es/noticias/...` URLs are gone and the whole
site sits behind an Akamai wall that answers 403 to scripted clients (headless
Chromium included). Articles now live at `/madrid/<seccion>/<slug>_<id>`.

Strategy:
    1. Discover article URLs from the "Noticias de Madrid" topic page.
    2. Fetch each article directly (JSON-LD NewsArticle) when Akamai lets us
       through; otherwise read it through the r.jina.ai reader proxy.
    3. Keep only recent news and fold in still-recent items from the previous
       run, because the topic page only lists the last ~20 articles.

Exits non-zero when nothing fresh could be scraped, so `scrape_all.py` marks the
source as failed instead of silently republishing the previous output.

Output: outputs/noticias_timeout.json
"""

import concurrent.futures
import json
import logging
import re
import sys
import threading
import time
import unicodedata
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urljoin, urlparse

import requests
from bs4 import BeautifulSoup, Tag

try:
    from .normalization import is_recent_news_record, normalize_news_records
except ImportError:
    from normalization import is_recent_news_record, normalize_news_records

logging.basicConfig(level=logging.INFO, format="%(levelname)s | %(message)s")
log = logging.getLogger(__name__)

BASE_URL = "https://www.timeout.es"
LISTING_URLS = [f"{BASE_URL}/temas/noticias-madrid"]
MAX_WORKERS = 2
NEWS_LOOKBACK_DAYS = 21
OUTPUT_FILE = Path(__file__).resolve().parent.parent / "outputs" / "noticias_timeout.json"

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"
    ),
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "es-ES,es;q=0.9,en;q=0.8",
    "Referer": BASE_URL,
}

PROXY_PREFIX = "https://r.jina.ai/"

# /madrid/<seccion>/<slug>_<id>, absolute (markdown) or relative (HTML href).
ARTICLE_URL_RE = re.compile(
    r"(?P<url>(?:https://www\.timeout\.es)?/madrid/(?!es/)[a-z0-9-]+/[a-z0-9-]+_\d+)(?=[\"')\s?#])"
)
PROXY_IMAGE_URL_RE = re.compile(r"!\[[^\]]*\]\((?P<url>[^)\s]+)\)")
PROXY_AUTHOR_RE = re.compile(r"\[(?P<author>[^\]]+)\]\(https://www\.timeout\.es/autores/[^)]+\)")
PROXY_SECTION_RE = re.compile(
    r"\[(?P<label>[^\]]+)\]\(https://www\.timeout\.es/madrid/[a-z0-9-]+(?:\s+\"[^\"]*\")?\)"
)
# Evergreen guides (e.g. "los 50 mejores restaurantes", id _7810) also appear
# in listings; real news items carry recent, seven-digit ids.
MIN_NEWS_ARTICLE_ID = 1_000_000

# Matched against accent-stripped, lowercased text.
PROXY_STOP_LINE_SNIPPETS = {
    "no te lo pierdas",
    "un email que realmente te encantara",
    "popular en time out",
    "ultimas noticias",
    "mas noticias",
    "time out en tu buzon de entrada",
    "quienes somos",
}

IGNORED_PARAGRAPH_SNIPPETS = {
    "gracias por suscribirte",
    "apuntate a nuestras newsletters",
    "apuntate a nuestra newsletter",
    "facilitando tu correo electronico",
    "terminos de uso",
    "politica de privacidad",
    "tu ciudad te encanta",
    "time out en tu buzon de entrada",
    "introduce tu email",
    "administrar cookies",
    "buscas mas planes",
    "publicidad",
    "comunidad rba",
}

IGNORED_HEADING_SNIPPETS = {
    "no te lo pierdas",
    "buscas mas planes",
    "newsletter",
}

_thread_local = threading.local()
_direct_blocked = threading.Event()


def _clean_text(value: str | None) -> str:
    if not value:
        return ""
    return " ".join(value.replace("\xa0", " ").split())


def _fold(value: str) -> str:
    """Lowercase and strip accents, for snippet matching."""
    decomposed = unicodedata.normalize("NFKD", value.lower())
    return "".join(char for char in decomposed if not unicodedata.combining(char))


def _parse_iso_datetime(value: str | None) -> datetime | None:
    if not value:
        return None
    try:
        return datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None


def _news_cutoff() -> datetime:
    return datetime.now(timezone.utc) - timedelta(days=NEWS_LOOKBACK_DAYS)


def _is_recent_news(item: dict, cutoff: datetime) -> bool:
    published = _parse_iso_datetime(item.get("fecha_publicacion"))
    if published is None:
        return False
    if published.tzinfo is None:
        published = published.replace(tzinfo=timezone.utc)
    return published >= cutoff


def _article_id(url: str) -> int:
    match = re.search(r"_(\d+)$", urlparse(url).path)
    return int(match.group(1)) if match else 0


def _extract_article_urls(text: str) -> list[str]:
    urls: list[str] = []
    seen: set[str] = set()
    for match in ARTICLE_URL_RE.finditer(text):
        url = urljoin(BASE_URL, match.group("url"))
        if url in seen or _article_id(url) < MIN_NEWS_ARTICLE_ID:
            continue
        seen.add(url)
        urls.append(url)
    return urls


def _is_ignored(text: str, snippets: set[str]) -> bool:
    folded = _fold(text)
    return any(snippet in folded for snippet in snippets)


# --------------------------------------------------------------------------
# HTTP: direct first, reader proxy once Akamai blocks us
# --------------------------------------------------------------------------

def _session(name: str, headers: dict) -> requests.Session:
    session = getattr(_thread_local, name, None)
    if session is None:
        session = requests.Session()
        session.headers.update(headers)
        setattr(_thread_local, name, session)
    return session


def _get_direct(url: str) -> requests.Response | None:
    """Return the page, or None when Time Out's bot wall answers instead."""
    if _direct_blocked.is_set():
        return None
    try:
        response = _session("direct", HEADERS).get(url, timeout=20)
    except requests.RequestException as error:
        log.debug("Direct fetch failed for %s: %s", url, error)
        return None
    if response.status_code in {401, 403, 405, 429} or "Access Denied" in response.text[:500]:
        if not _direct_blocked.is_set():
            log.warning("Time Out blocks direct requests (HTTP %s); using reader proxy", response.status_code)
        _direct_blocked.set()
        return None
    if response.status_code != 200:
        return None
    return response


def _get_proxy(url: str) -> requests.Response:
    session = _session("proxy", {"User-Agent": HEADERS["User-Agent"]})
    last_error: Exception | None = None
    for attempt in range(5):
        try:
            response = session.get(f"{PROXY_PREFIX}{url}", timeout=60)
            if response.status_code == 429:
                last_error = requests.HTTPError(f"Reader proxy rate limited for {url}", response=response)
                time.sleep(5.0 * (attempt + 1))
                continue
            response.raise_for_status()
            if "Warning: Target URL returned error" in response.text[:1000]:
                raise requests.HTTPError(f"Time Out returned an error page for {url}", response=response)
            return response
        except requests.RequestException as error:
            last_error = error
            time.sleep(1.0 + attempt)
    assert last_error is not None
    raise last_error


# --------------------------------------------------------------------------
# Direct HTML parsing (JSON-LD NewsArticle)
# --------------------------------------------------------------------------

def _extract_meta(soup: BeautifulSoup, key: str) -> str | None:
    tag = soup.find("meta", attrs={"property": key}) or soup.find("meta", attrs={"name": key})
    if tag:
        return tag.get("content")
    return None


def _load_news_article_json_ld(soup: BeautifulSoup) -> dict | None:
    for tag in soup.find_all("script", type="application/ld+json"):
        try:
            data = json.loads(tag.string)
        except (json.JSONDecodeError, TypeError):
            continue
        items = data if isinstance(data, list) else data.get("@graph", [data]) if isinstance(data, dict) else []
        for item in items:
            if isinstance(item, dict) and item.get("@type") in {"NewsArticle", "Article"}:
                return item
    return None


def _extract_author(article: dict) -> str | None:
    author = article.get("author") or article.get("creator")
    if isinstance(author, dict):
        return author.get("name")
    if isinstance(author, list):
        names = [a.get("name") for a in author if isinstance(a, dict) and a.get("name")]
        return ", ".join(names) if names else None
    if isinstance(author, str):
        return author
    return None


def _extract_image(article: dict) -> str | None:
    image = article.get("image") or article.get("thumbnailUrl")
    if isinstance(image, list):
        image = image[0] if image else None
    if isinstance(image, dict):
        return image.get("url")
    if isinstance(image, str):
        return image
    return None


def _extract_keywords(article: dict) -> list[str]:
    keywords = article.get("keywords")
    if isinstance(keywords, str):
        keywords = keywords.split(",")
    if isinstance(keywords, list):
        return [value for value in (_clean_text(k) for k in keywords) if value]
    return []


def _extract_category(article: dict, keywords: list[str]) -> str | None:
    category = _clean_text(article.get("articleSection"))
    if category and category.lower() not in {"madrid", "noticias"}:
        return category
    if keywords:
        return keywords[0].split(":", 1)[0].strip()
    return None


def _find_article_container(soup: BeautifulSoup, title: str) -> Tag:
    title_text = _clean_text(title).lower()
    best_node: Tag | None = None
    best_score = -1
    for node in soup.find_all(["article", "main", "section"]):
        node_text = _clean_text(node.get_text(" ", strip=True)).lower()
        if title_text and title_text not in node_text:
            continue
        score = sum(
            1
            for paragraph in node.find_all("p")
            if len(_clean_text(paragraph.get_text(" ", strip=True))) >= 40
        )
        if score > best_score:
            best_node, best_score = node, score
    if best_node is not None:
        return best_node
    main = soup.find("main")
    return main if isinstance(main, Tag) else soup


def _extract_body_data(soup: BeautifulSoup, title: str) -> tuple[str, list[str]]:
    container = _find_article_container(soup, title)
    paragraphs: list[str] = []
    for paragraph in container.find_all("p"):
        text = _clean_text(paragraph.get_text(" ", strip=True))
        if len(text) < 40 or _is_ignored(text, IGNORED_PARAGRAPH_SNIPPETS) or text in paragraphs:
            continue
        paragraphs.append(text)
    sections: list[str] = []
    for heading in container.find_all(["h2", "h3"]):
        text = _clean_text(heading.get_text(" ", strip=True))
        if text and not _is_ignored(text, IGNORED_HEADING_SNIPPETS) and text not in sections:
            sections.append(text)
    return " ".join(paragraphs), sections


def _scrape_article_direct(url: str, html: str) -> dict | None:
    soup = BeautifulSoup(html, "html.parser")
    article = _load_news_article_json_ld(soup)
    if not article:
        return None
    canonical_url = article.get("url") or url
    title = _clean_text(article.get("headline") or article.get("name"))
    if not title:
        return None
    subtitle = _clean_text(_extract_meta(soup, "description") or _extract_meta(soup, "og:description"))
    keywords = _extract_keywords(article)
    body, sections = _extract_body_data(soup, title)
    return {
        "id": urlparse(canonical_url).path.rstrip("/").rsplit("/", 1)[-1] or title,
        "titulo": title,
        "subtitulo": subtitle,
        "categoria": _extract_category(article, keywords),
        "etiquetas": keywords,
        "autor": _extract_author(article),
        "fecha_publicacion": article.get("datePublished"),
        "fecha_actualizacion": article.get("dateModified"),
        "url": canonical_url,
        "imagen": _extract_image(article) or _extract_meta(soup, "og:image"),
        "descripcion": subtitle or body[:500],
        "contenido": body or subtitle,
        "secciones": sections,
        "fuente": "timeout",
    }


# --------------------------------------------------------------------------
# Reader-proxy markdown parsing
# --------------------------------------------------------------------------

def _strip_markdown(value: str) -> str:
    text = re.sub(r"!\[[^\]]*\]\([^)]+\)", " ", value)
    text = re.sub(r"\[([^\]]*)\]\([^)]+\)", r"\1", text)
    text = text.replace("**", " ").replace("__", " ").replace("`", "")
    text = re.sub(r"^#+\s*", "", text.strip())
    text = re.sub(r"^[*-]\s+", "", text)
    return _clean_text(text)


def _proxy_meta_line(text: str, prefix: str) -> str | None:
    for line in text.splitlines()[:12]:
        if line.startswith(prefix):
            return _clean_text(line.split(":", 1)[1])
    return None


def _proxy_markdown_lines(text: str) -> list[str]:
    _, _, content = text.partition("Markdown Content:")
    return (content or text).splitlines()


def _find_heading_index(lines: list[str]) -> int | None:
    for index, line in enumerate(lines):
        if line.startswith("# "):
            return index
    return None


def _is_article_image(url: str) -> bool:
    lowered = url.lower()
    if "logo" in lowered or lowered.endswith(".svg") or "300x300" in lowered:
        return False
    return "content.timeout.es/medio/" in lowered or "media.timeout.com" in lowered


def _proxy_image(lines: list[str], title_index: int) -> str | None:
    # The hero image sits just above the headline in the new layout.
    for line in lines[: title_index + 40]:
        for match in PROXY_IMAGE_URL_RE.finditer(line):
            if _is_article_image(match.group("url")):
                return match.group("url")
    return None


def _proxy_author(lines: list[str], title_index: int) -> str | None:
    for line in lines[title_index : title_index + 40]:
        match = PROXY_AUTHOR_RE.search(line)
        if match:
            return _clean_text(match.group("author"))
    return None


def _proxy_section(lines: list[str], title_index: int) -> str | None:
    # Breadcrumb right above the headline: [Qué hacer](.../madrid/que-hacer "Qué hacer")
    for line in reversed(lines[max(0, title_index - 6) : title_index]):
        match = PROXY_SECTION_RE.search(line)
        if match:
            return _clean_text(match.group("label"))
    return None


def _proxy_body(lines: list[str], title_index: int) -> tuple[str, list[str]]:
    start = title_index + 1
    for index in range(title_index + 1, min(len(lines), title_index + 60)):
        if _fold(lines[index]).startswith("actualizado a "):
            start = index + 1
            break

    paragraphs: list[str] = []
    sections: list[str] = []
    for raw_line in lines[start:]:
        cleaned = _strip_markdown(raw_line)
        if not cleaned:
            continue
        if _is_ignored(cleaned, PROXY_STOP_LINE_SNIPPETS):
            break
        if raw_line.lstrip().startswith("#"):
            if not _is_ignored(cleaned, IGNORED_HEADING_SNIPPETS) and cleaned not in sections:
                sections.append(cleaned)
            continue
        if len(cleaned) < 60 or _is_ignored(cleaned, IGNORED_PARAGRAPH_SNIPPETS):
            continue
        if cleaned not in paragraphs:
            paragraphs.append(cleaned)
    return " ".join(paragraphs), sections


def _scrape_article_proxy(url: str) -> dict | None:
    text = _get_proxy(url).text
    lines = _proxy_markdown_lines(text)
    title_index = _find_heading_index(lines)
    title = _strip_markdown(lines[title_index]) if title_index is not None else _proxy_meta_line(text, "Title:")
    if not title:
        return None
    title_index = title_index or 0
    canonical_url = _proxy_meta_line(text, "URL Source:") or url
    body, sections = _proxy_body(lines, title_index)
    return {
        "id": urlparse(canonical_url).path.rstrip("/").rsplit("/", 1)[-1] or title,
        "titulo": title,
        "subtitulo": "",
        "categoria": _proxy_section(lines, title_index) or "Noticias",
        "etiquetas": [],
        "autor": _proxy_author(lines, title_index),
        "fecha_publicacion": _proxy_meta_line(text, "Published Time:"),
        "fecha_actualizacion": None,
        "url": canonical_url,
        "imagen": _proxy_image(lines, title_index),
        "descripcion": body[:500],
        "contenido": body,
        "secciones": sections,
        "fuente": "timeout",
    }


# --------------------------------------------------------------------------
# Pipeline
# --------------------------------------------------------------------------

def _collect_article_urls() -> list[str]:
    urls: list[str] = []
    for listing_url in LISTING_URLS:
        response = _get_direct(listing_url)
        try:
            text = response.text if response is not None else _get_proxy(listing_url).text
        except requests.RequestException as error:
            log.warning("Failed to fetch Time Out listing %s: %s", listing_url, error)
            continue
        for url in _extract_article_urls(text):
            if url not in urls:
                urls.append(url)
    log.info("Found %d Time Out article URLs", len(urls))
    return urls


def _scrape_article(url: str) -> dict | None:
    response = _get_direct(url)
    if response is not None:
        item = _scrape_article_direct(url, response.text)
        if item:
            return item
    return _scrape_article_proxy(url)


def _load_previous_items() -> list[dict]:
    try:
        data = json.loads(OUTPUT_FILE.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return []
    return [item for item in data if isinstance(item, dict)] if isinstance(data, list) else []


def _write_news_output(news_items: list[dict]) -> None:
    ordered = sorted(
        news_items,
        key=lambda item: (item.get("sort_datetime") or item.get("publicado_en") or "", item.get("id") or ""),
        reverse=True,
    )
    OUTPUT_FILE.write_text(json.dumps(ordered, indent=2, ensure_ascii=False), encoding="utf-8")


def scrape_timeout_news() -> list[dict]:
    """Scrape recent Time Out Madrid news; returns only the fresh items."""
    article_urls = _collect_article_urls()
    cutoff = _news_cutoff()
    fresh: list[dict] = []
    seen_urls: set[str] = set()

    with concurrent.futures.ThreadPoolExecutor(max_workers=MAX_WORKERS) as executor:
        futures = {executor.submit(_scrape_article, url): url for url in article_urls}
        for future in concurrent.futures.as_completed(futures):
            url = futures[future]
            try:
                item = future.result()
            except Exception as error:
                log.warning("Failed to fetch article %s: %s", url, error)
                continue
            if not item or not _is_recent_news(item, cutoff):
                continue
            if item["url"] in seen_urls:
                continue
            seen_urls.add(item["url"])
            fresh.append(item)

    fresh = normalize_news_records(fresh, source="timeout")
    if not fresh:
        log.error("No fresh Time Out news scraped; keeping the previous output untouched")
        return []

    # The topic page only lists ~20 articles, so carry over earlier ones that
    # are still inside the lookback window.
    fresh_ids = {item["id"] for item in fresh}
    fresh_urls = {item.get("url") for item in fresh}
    carried = [
        item
        for item in _load_previous_items()
        if item.get("id") not in fresh_ids
        and item.get("url") not in fresh_urls
        and is_recent_news_record(item)
    ]
    _write_news_output(fresh + carried)
    log.info(
        "Saved %d Time Out news items (%d fresh, %d carried over) to %s",
        len(fresh) + len(carried), len(fresh), len(carried), OUTPUT_FILE,
    )
    return fresh


if __name__ == "__main__":
    results = scrape_timeout_news()
    if not results:
        sys.exit(1)
    log.info("Summary: %d fresh Time Out news items", len(results))
