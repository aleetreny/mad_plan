"""Telemadrid news: the «Ocio y planes por Madrid» and «Cultura» section feeds.

The leisure section is taken whole. The culture feed also covers national
and international culture and slips in a few items from other sections, so
it keeps only culture, Madrid and leisure URLs with a Madrid signal and no
civic or crime signal in the headline. Both feeds tag branded pieces as
«Contenido Patrocinado», which are dropped.

Output: outputs/noticias_telemadrid.json
"""

try:
    from .news_feeds import Feed, NewsSource, main
except ImportError:
    from news_feeds import Feed, NewsSource, main

SOURCE = NewsSource(
    name="telemadrid",
    feeds=(
        Feed(url="https://www.telemadrid.es/rss/category/section/1004261/", category="Ocio y planes"),
        Feed(
            url="https://www.telemadrid.es/rss/category/section/1000002/",
            relevance="keywords",
            madrid_only=True,
            url_paths=("/noticias/cultura/", "/noticias/madrid/", "/ocio-planes-madrid/"),
        ),
    ),
)

if __name__ == "__main__":
    raise SystemExit(main(SOURCE))
