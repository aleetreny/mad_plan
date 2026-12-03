"""Revista Godot news: Madrid performing arts (theatre, dance, circus, opera).

Public WordPress REST API, last 21 days, excerpt and featured image only.
Opinion columns are left out.

Output: outputs/noticias_revista_godot.json
"""

try:
    from .news_feeds import Feed, NewsSource, main
except ImportError:
    from news_feeds import Feed, NewsSource, main

SOURCE = NewsSource(
    name="revista_godot",
    feeds=(
        Feed(
            url="https://revistagodot.com/wp-json/wp/v2/posts",
            kind="wordpress",
            category="Teatro y danza",
        ),
    ),
    exclude_categories=("Opinión",),
)

if __name__ == "__main__":
    raise SystemExit(main(SOURCE))
