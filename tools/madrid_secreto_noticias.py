"""Madrid Secreto news: «Cultura» and «Gastronomía» posts.

Same public WordPress REST API as the plans scraper (`madrid_secreto.py`), but
excludes its `que-hacer` category, which already feeds the plans, and the
sponsored `promocionado` category. Celebrity real-estate pieces, which the
site files under culture, are dropped by headline.

Output: outputs/noticias_madrid_secreto_noticias.json
"""

import re

try:
    from .news_feeds import Feed, NewsSource, main
except ImportError:
    from news_feeds import Feed, NewsSource, main

SOURCE = NewsSource(
    name="madrid_secreto_noticias",
    feeds=(
        Feed(
            url="https://madridsecreto.co/wp-json/wp/v2/posts",
            kind="wordpress",
            wp_categories=("cultura", "gastronomia"),
            wp_exclude_categories=("que-hacer", "promocionado"),
        ),
    ),
    exclude_title=re.compile(r"\b(?:su casa|mansion|chalet|atico|casoplon)\b"),
)

if __name__ == "__main__":
    raise SystemExit(main(SOURCE))
