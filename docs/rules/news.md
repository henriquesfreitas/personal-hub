# News Feed Rules

Module rules for proxying, rebranding, and filtering upstream RSS news feeds. Also see [`general.md`](general.md) (admin UI/API requires `ADMIN` permission).

## Sources & access

- Proxies and filters three upstream RSS feeds:
  - **InfoMoney**: `/news/feed` and `/news/feed/infomoney`
  - **Tecnoblog**: `/news/feed/tecnoblog` (upstream `http://feeds.feedburner.com/tecnoblog`)
  - **TudoCelular**: `/news/feed/tudocelular` (upstream `https://www.tudocelular.com/feed/`)
- **Public vs. admin boundary**: only the RSS XML endpoints (`/news/feed` and `/news/feed/:source`) are public so external feed readers can poll them without authentication. The `/news` page, its navigation entry, and `/api/news` require authentication with the `ADMIN` permission.

## Pagination & feed rebranding

- **InfoMoney**: default upstream `/feed/` exposes only 10 items per page, which rolls over faster than low-subscriber readers (e.g. Feedly) poll. The server fetches multiple paginated pages (`NEWS_FEED_PAGES`, default 10, up to 100 stories), deduplicates overlapping items across page boundaries, and keeps page 1 plus any other successful pages if a secondary page fails.
- **Tecnoblog**: returns 50 items (~2+ days) on page 1, so it fetches a single page.
- **TudoCelular**: exposes 20 items per page and fetches 3 paginated pages (`TUDOCELULAR_FEED_PAGES`, up to 60 stories, ~2+ days).
- **Canonical channel rebranding**: each feed's channel head is rebranded to this server (source-specific title and description, this server's link, no upstream favicon, generator, or WebSub `rel="hub"` links), and `atom:link rel="self"` is rewritten and deduplicated to point to this server's feed URL. This prevents feed readers from deduping the proxy back to the upstream feed. Item titles, links, and dates preserve the original article data.

## Per-source exclusion filters

Excluded items are removed from the served RSS XML and reported as excluded by `/api/news`:

- **InfoMoney**: excludes stories carrying any category in `EXCLUDED_CATEGORIES` (see `server/src/services/news-feed-service.ts`).
- **Tecnoblog**: excludes promo/deal stories under `/achados/` and sponsored advertorials under `/publieditoriais/`, matched against each item's `<link>` pathname plus `Achados` / `Publieditoriais` categories if present. **Never** match against `<guid>` so regular `/noticias/` stories carrying a legacy `post_type=achados` GUID are not falsely dropped.
- **TudoCelular**: excludes promo/deal stories (`Promoções`) and monthly security-patch announcements (`Pacote de segurança`) via accent-insensitive keyword/slug rules against item title, summary, and URL slug—preserving regular reviews, OS feature updates, and cybersecurity breach news.
