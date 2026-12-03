"""Offline tests for the RSS/Atom/WordPress news sources (no network)."""

from datetime import datetime, timedelta, timezone
from email.utils import format_datetime
import importlib
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

from tools import build_web_feeds as web
from tools import news_feeds as nf
from tools import scrape_all as pipeline
from tools.normalization import MADRID_TZ, merge_news_records, news_title_key, news_url_key, normalize_news_records

FIXTURES = Path(__file__).resolve().parent / "fixtures"
NEW_NEWS_SOURCES = ("somos_madrid", "revista_godot", "madrid_secreto_noticias", "telemadrid")


def _fixture(name: str) -> bytes:
    """Fill date placeholders relative to now so the 21-day window never expires them."""
    now = datetime.now(timezone.utc).replace(microsecond=0)
    days = {"DAY1": now - timedelta(days=1), "DAY2": now - timedelta(days=2),
            "DAY3": now - timedelta(days=3), "OLD": now - timedelta(days=60)}
    text = (FIXTURES / name).read_text(encoding="utf-8")
    for label, moment in days.items():
        text = (
            text.replace(f"{{{{RFC_{label}}}}}", format_datetime(moment.astimezone(MADRID_TZ)))
            .replace(f"{{{{ISO_{label}_UTC}}}}", moment.isoformat().replace("+00:00", "Z"))
            .replace(f"{{{{WP_{label}_GMT}}}}", moment.replace(tzinfo=None).isoformat())
            .replace(f"{{{{WP_{label}_LOCAL}}}}", moment.astimezone(MADRID_TZ).replace(tzinfo=None).isoformat())
        )
    return text.encode("utf-8")


class FakeResponse:
    def __init__(self, content: bytes, *, status: int = 200, content_type: str = "application/xml",
                 headers: dict | None = None, url: str = "https://example.org/feed"):
        self.content = content
        self.status_code = status
        self.headers = {"content-type": content_type, **(headers or {})}
        self.url = url

    def raise_for_status(self):
        if self.status_code >= 400:
            import requests
            raise requests.HTTPError(f"HTTP {self.status_code}", response=self)


class FakeSession:
    def __init__(self, routes: dict):
        self.routes = routes
        self.calls: list[tuple[str, dict | None]] = []

    def get(self, url, params=None, timeout=None):
        self.calls.append((url, params))
        route = self.routes[url]
        if isinstance(route, Exception):
            raise route
        return route


class ParsingTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.object(nf.time, "sleep"))

    def test_section_feed_without_standfirst_keeps_photo_and_madrid_time(self):
        feed = nf.Feed(url="https://noticias.example.org/rss/cultura/", category="Cultura y ocio")
        source = nf.NewsSource(name="diario", feeds=(feed,))
        entries = nf.parse_rss(_fixture("rss_link_teaser.xml"))
        record = nf.build_record(entries[0], feed)

        self.assertEqual(record["titulo"], "Inverfest amplía escenarios en su 13ª edición con 139 conciertos en Madrid")
        self.assertIsNone(record["descripcion"], "a bare 'Leer' link is not a summary")
        self.assertEqual(record["imagen"], "https://noticias.example.org/fotos/1/em_inverfest_A1B2C3.jpeg")
        self.assertEqual(record["categorias"], ["Cultura y ocio", "Música"])
        published = datetime.fromisoformat(record["fecha_publicacion"])
        expected = (datetime.now(timezone.utc) - timedelta(days=1)).astimezone(MADRID_TZ)
        self.assertLess(abs(published - expected), timedelta(minutes=1))
        self.assertEqual(published.utcoffset(), expected.utcoffset(), "stored in Europe/Madrid")

        obituary = nf.build_record(entries[1], feed)
        self.assertEqual(nf.relevance_reason(obituary, feed, source), "hard news")
        self.assertIsNone(nf.build_record(entries[2], feed)["imagen"], "site logo is not a lead photo")

        records = nf.collect(source, FakeSession({feed.url: FakeResponse(_fixture("rss_link_teaser.xml"))}))
        self.assertEqual([r["fuente_id"] for r in records],
                         ["inverfest-amplia-escenarios-139-conciertos", "pistas-hielo"])
        slim = web.slim_news(records[0])
        self.assertNotIn("resumen", slim, "the web must not repeat the headline as summary")

    def test_eldiario_keeps_standfirst_not_article_body_and_filters_politics(self):
        agenda = nf.Feed(url="https://www.eldiario.es/rss/madrid/somos/agenda/", category="Agenda")
        general = nf.Feed(url="https://www.eldiario.es/rss/madrid/somos/", relevance="keywords")
        source = nf.NewsSource(name="somos_madrid", feeds=(agenda, general))
        payload = _fixture("somos_madrid.xml")
        records = nf.collect(source, FakeSession({agenda.url: FakeResponse(payload), general.url: FakeResponse(payload)}))

        # The agenda section is trusted; the general feed only adds leisure items.
        titles = [record["titulo"] for record in records]
        self.assertEqual(len(titles), len(set(titles)), "an item in both feeds appears once")
        self.assertIn("Una exposición gratuita reúne arte digital y obras de artistas emergentes en Lavapiés", titles)
        self.assertIn("Nuevo giro en Pérgamo: la librería reabrirá el 9 de diciembre", titles)
        exhibition = next(record for record in records if record["titulo"].startswith("Una exposición"))
        self.assertEqual(
            exhibition["resumen"],
            "La galería abre del 2 al 5 de diciembre con proyecciones, piezas físicas y música en directo",
        )
        self.assertEqual(exhibition["imagen"], "https://static.eldiario.es/clip/aaaa_16-9-discover-aspect-ratio_default_0.jpg")
        self.assertNotIn("CUERPO DEL ARTÍCULO", json.dumps(records, ensure_ascii=False))

        general_only = nf.NewsSource(name="somos_madrid", feeds=(general,))
        filtered = nf.collect(general_only, FakeSession({general.url: FakeResponse(payload)}))
        self.assertEqual(
            [record["titulo"][:20] for record in filtered],
            ["Una exposición gratu", "Nuevo giro en Pérgam"],
            "politics and service news without leisure signal are dropped",
        )

    def test_atom_entry_uses_alternate_link_and_thumbnail(self):
        entry = nf.parse_rss(_fixture("atom_feed.xml"))[0]
        record = nf.build_record(entry, nf.Feed(url="https://blog.example.org/feed.atom"))
        self.assertEqual(record["url"], "https://blog.example.org/ruta-belenes-centro")
        self.assertEqual(record["imagen"], "https://blog.example.org/media/belen-sol.jpg")
        self.assertEqual(record["descripcion"], "Siete nacimientos gratuitos entre Sol y el Palacio Real, con horarios y cómo llegar.")
        self.assertEqual(record["autor"], "Ana")
        self.assertEqual(record["categorias"], ["Navidad"])

    def test_wordpress_post_uses_large_image_excerpt_and_gmt_date(self):
        entries = nf.parse_wordpress(_fixture("wordpress_posts.json"))
        feed = nf.Feed(url="https://revistagodot.com/wp-json/wp/v2/posts", kind="wordpress", category="Artes escénicas")
        source = nf.NewsSource(name="revista_godot", feeds=(feed,), exclude_categories=("Opinión",))
        record = nf.build_record(entries[0], feed)

        self.assertEqual(record["id"], "134123")
        self.assertEqual(record["titulo"], "A puerta cerrada, el infierno tiene espejos")
        self.assertEqual(record["descripcion"], "Ainhoa Amestoy dirige esta nueva versión de A puerta cerrada de Jean-Paul Sartre")
        self.assertTrue(record["imagen"].endswith("-1024x683.jpg"))
        self.assertEqual(record["categorias"], ["Artes escénicas", "Teatro", "Estrenos"])
        self.assertEqual(record["etiquetas"], ["Sartre"])
        local = json.loads(_fixture("wordpress_posts.json"))[0]["date"]
        self.assertEqual(record["fecha_publicacion"][:19], local, "date_gmt is converted to Madrid time")

        opinion = nf.build_record(entries[1], feed)
        self.assertIsNone(opinion["imagen"])
        self.assertEqual(nf.relevance_reason(opinion, feed, source), "excluded category")

        stitched = nf.build_record(entries[2], feed)
        self.assertIsNone(stitched["descripcion"], "an excerpt stitched from subheadings is not a summary")
        self.assertEqual(
            nf.summarize("<p>Una obra declarada ilegal Subastas fallidas</p>"),
            "Una obra declarada ilegal Subastas fallidas",
            "RSS standfirsts without punctuation are kept",
        )

    def test_mixed_culture_feed_keeps_madrid_items_from_culture_sections(self):
        culture = nf.Feed(
            url="https://www.telemadrid.es/rss/category/section/1000002/", relevance="keywords", madrid_only=True,
            url_paths=("/noticias/cultura/", "/noticias/madrid/", "/ocio-planes-madrid/"),
        )
        source = nf.NewsSource(name="telemadrid", feeds=(culture,))
        entries = nf.parse_rss(_fixture("telemadrid_cultura.xml"))
        reasons = {
            entry["title"][:30]: nf.relevance_reason(nf.build_record(entry, culture), culture, source)
            for entry in entries
        }
        self.assertEqual(reasons, {
            "La magia de la Navidad se sube": None,
            "Granada, elegida Capital Europ": "not about Madrid",
            "El Museo del Prado dedica una ": None,
            "El árbol del Rockefeller Cente": "other section",
            "Madrid, arte más allá de los g": "sponsored",
            "Ayuso confirma que aspirará a ": "civic news",
            "Muere Michael Caine, leyenda d": "civic news",
        })

        records = nf.collect(source, FakeSession({culture.url: FakeResponse(_fixture("telemadrid_cultura.xml"))}))
        self.assertEqual(len(records), 2)
        calderon, prado = records
        self.assertEqual(calderon["resumen"], "Un viaje para soñar en familia que estará en cartel hasta el 4 de enero")
        self.assertEqual(calderon["imagen"], "https://static.telemadrid.es/clip/1111_source-aspect-ratio_default_0.jpg")
        self.assertEqual(calderon["etiquetas"], ["Teatro musical", "madrid", "Musicales"])
        self.assertEqual(calderon["fuente_id"], "magia-navidad-teatro-calderon_1_2855001")
        self.assertNotIn("resumen", web.slim_news(prado), "an empty description leaves only the headline")

    def test_wordpress_category_slugs_resolve_or_fail_loudly(self):
        feed = nf.Feed(url="https://madridsecreto.co/wp-json/wp/v2/posts", kind="wordpress",
                       wp_categories=("cultura",), wp_exclude_categories=("que-hacer",))
        categories = "https://madridsecreto.co/wp-json/wp/v2/categories"
        session = FakeSession({categories: FakeResponse(b'[{"id": 11, "slug": "cultura"}, {"id": 112, "slug": "que-hacer"}]',
                                                        content_type="application/json")})
        self.assertEqual(nf._wp_category_ids(session, feed), {"categories": "11", "categories_exclude": "112"})
        session = FakeSession({categories: FakeResponse(b'[{"id": 11, "slug": "cultura"}]', content_type="application/json")})
        with self.assertRaisesRegex(ValueError, "que-hacer"):
            nf._wp_category_ids(session, feed)

    def test_image_filter_rejects_chrome_trackers_and_thumbnails(self):
        for url, width in (
            ("https://noticias.example.org/images/logo.png", None),
            ("https://example.org/img/placeholder.jpg", None),
            ("https://example.org/icon.svg", None),
            ("https://secure-uk.imrworldwide.com/cgi-bin/m?ci=x", None),
            ("https://example.org/pixel.gif", None),
            ("https://images.unsplash.com/photo-1", None),
            ("https://img.europapress.es/fotoweb/fotonoticia_120.jpg", 120),
            ("/relative/path.jpg", None),
        ):
            with self.subTest(url=url):
                self.assertFalse(nf.is_real_image(url, width))
        self.assertTrue(nf.is_real_image("https://static.eldiario.es/clip/x_16-9-discover-aspect-ratio_default_0.jpg", "1200"))

    def test_summary_is_short_and_never_repeats_the_title(self):
        long_body = "<p>" + "Una frase larga sobre la programación cultural de Madrid. " * 20 + "</p>"
        summary = nf.summarize(long_body)
        self.assertLessEqual(len(summary), nf.SUMMARY_MAX_CHARS)
        self.assertTrue(summary.endswith("."))
        self.assertIsNone(nf.summarize("<p>Belenes de Madrid 2026: guía completa</p>", "Belenes de Madrid 2026: guía completa"))
        self.assertIsNone(nf.summarize("The post Belenes appeared first on Blog."))


class FailClosedTests(unittest.TestCase):
    def setUp(self):
        self.enterContext(patch.object(nf.time, "sleep"))
        self.outputs = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.enterContext(patch.object(nf, "OUTPUTS_DIR", self.outputs))
        self.first = nf.Feed(url="https://www.eldiario.es/rss/madrid/somos/agenda/")
        self.second = nf.Feed(url="https://www.eldiario.es/rss/madrid/somos/", relevance="keywords")
        self.source = nf.NewsSource(name="somos_madrid", feeds=(self.first, self.second))

    def run_main(self, routes):
        with patch.object(nf, "_session", return_value=FakeSession(routes)):
            return nf.main(self.source)

    def test_one_failed_feed_writes_nothing(self):
        import requests
        code = self.run_main({self.first.url: FakeResponse(_fixture("somos_madrid.xml")),
                              self.second.url: requests.ConnectionError("down")})
        self.assertEqual(code, 1)
        self.assertFalse((self.outputs / "noticias_somos_madrid.json").exists())

    def test_bot_wall_html_is_a_failure_not_an_empty_feed(self):
        wall = FakeResponse(b"<!DOCTYPE html><title>Just a moment...</title>", content_type="text/html")
        session = FakeSession({self.first.url: wall})
        with self.assertRaises(nf.FeedBlocked):
            nf.fetch(session, self.first.url)
        self.assertEqual(len(session.calls), 1, "a challenge page is not retried")
        self.assertEqual(self.run_main({self.first.url: wall}), 1)

    def test_success_writes_normalized_snapshot(self):
        payload = _fixture("somos_madrid.xml")
        self.assertEqual(self.run_main({self.first.url: FakeResponse(payload), self.second.url: FakeResponse(payload)}), 0)
        records = json.loads((self.outputs / "noticias_somos_madrid.json").read_text(encoding="utf-8"))
        self.assertTrue(records)
        self.assertTrue(all(r["fuente"] == "somos_madrid" and r["tipo"] == "noticia" for r in records))


class MergeTests(unittest.TestCase):
    def test_news_merge_dedupes_by_canonical_url_and_normalized_title(self):
        published = (datetime.now(MADRID_TZ) - timedelta(hours=3)).isoformat()
        gacetin = normalize_news_records([
            {"id": "1", "titulo": "El Palacio del Capricho abre sus puertas al público", "url": "https://gacetinmadrid.com/capricho/",
             "fecha_publicacion": published},
            {"id": "2", "titulo": "Inverfest amplía escenarios con 139 conciertos", "url": "https://gacetinmadrid.com/inverfest/",
             "fecha_publicacion": published, "imagen": None},
        ], source="gacetin_madrid")
        telemadrid = normalize_news_records([
            {"id": "a", "titulo": "INVERFEST amplía escenarios, con 139 conciertos", "url": "https://www.telemadrid.es/inverfest",
             "fecha_publicacion": published, "imagen": "https://static.telemadrid.es/clip/inverfest.jpg"},
        ], source="telemadrid")
        somos = normalize_news_records([
            {"id": "b", "titulo": "Otro titular sobre el Palacio del Capricho", "url": "http://gacetinmadrid.com/capricho?utm_source=rss#top",
             "fecha_publicacion": published},
            {"id": "c", "titulo": "Madrid estrena un gran centro cultural en Plaza de España", "url": "https://www.eldiario.es/c.html",
             "fecha_publicacion": published},
        ], source="somos_madrid")

        merged = merge_news_records(gacetin + telemadrid + somos)
        by_title = {record["titulo"]: record for record in merged}
        self.assertEqual(len(merged), 3)
        capricho = by_title["El Palacio del Capricho abre sus puertas al público"]
        self.assertEqual(capricho["fuentes_relacionadas"], ["gacetin_madrid", "somos_madrid"])
        inverfest = by_title["Inverfest amplía escenarios con 139 conciertos"]
        self.assertEqual(inverfest["fuentes_relacionadas"], ["gacetin_madrid", "telemadrid"])
        self.assertEqual(inverfest["imagen"], "https://static.telemadrid.es/clip/inverfest.jpg")

    def test_key_helpers(self):
        self.assertEqual(news_url_key("https://www.Example.org/a/?utm_medium=x&id=3#f"), "example.org/a?id=3")
        self.assertIsNone(news_url_key("mailto:a@b.c"))
        self.assertEqual(news_title_key("¡Teatro  en  Lavapiés, gratis!"), "teatro en lavapies gratis")
        self.assertIsNone(news_title_key("Agenda"), "short labels never merge unrelated items")


class PipelineRegistrationTests(unittest.TestCase):
    def test_new_sources_are_news_jobs_with_matching_scripts(self):
        jobs = {job["name"]: job for job in pipeline.SCRAPER_JOBS}
        for name in NEW_NEWS_SOURCES:
            with self.subTest(name=name):
                self.assertEqual(jobs[name]["kind"], "news")
                self.assertLessEqual(jobs[name]["timeout"], 300)
                self.assertTrue((pipeline.TOOLS_DIR / f"{name}.py").exists())
                self.assertEqual(importlib.import_module(f"tools.{name}").SOURCE.name, name)

    def test_new_sources_go_through_the_same_snapshot_guards(self):
        job = {"name": "revista_godot", "kind": "news", "timeout": 120}
        now = datetime.now(timezone.utc).replace(microsecond=0)
        published = (now - timedelta(days=1)).isoformat()

        def snapshot(count, scraped):
            return [{"id": f"noticia:revista_godot:{i}", "tipo": "noticia", "fuente": "revista_godot",
                     "titulo": f"Estreno {i}", "url": f"https://revistagodot.com/{i}/", "publicado_en": published,
                     "scraped_en": scraped.isoformat()} for i in range(count)]

        previous = snapshot(20, now - timedelta(days=1))
        raw_previous = json.dumps(previous).encode()
        fresh = json.dumps(snapshot(20, now)).encode()
        _, error = pipeline._check_candidate(job, fresh, raw_previous, previous, now - timedelta(seconds=5))
        self.assertIsNone(error)
        shrunk = json.dumps(snapshot(5, now)).encode()
        _, error = pipeline._check_candidate(job, shrunk, raw_previous, previous, now - timedelta(seconds=5))
        self.assertIn("volume dropped", error)
        stale = json.dumps(snapshot(20, now - timedelta(hours=2))).encode()
        _, error = pipeline._check_candidate(job, stale, raw_previous, previous, now - timedelta(seconds=5))
        self.assertIn("no complete, current refresh", error)


if __name__ == "__main__":
    unittest.main()
