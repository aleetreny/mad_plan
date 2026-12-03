"""Somos Madrid (elDiario.es) news.

Two RSS feeds: the «Agenda» section is taken whole; the general Somos Madrid
feed mixes city politics and housing with culture and barrio life, so only
items with a leisure signal and no civic or crime signal in the headline pass.
The feeds embed the full article; only the standfirst is kept.

Output: outputs/noticias_somos_madrid.json
"""

try:
    from .news_feeds import Feed, NewsSource, main
except ImportError:
    from news_feeds import Feed, NewsSource, main

SOURCE = NewsSource(
    name="somos_madrid",
    feeds=(
        Feed(url="https://www.eldiario.es/rss/madrid/somos/agenda/", category="Agenda"),
        Feed(url="https://www.eldiario.es/rss/madrid/somos/", relevance="keywords"),
    ),
)

if __name__ == "__main__":
    raise SystemExit(main(SOURCE))
