# Streaming Catalog & IMDb Watchlist Rules

Module rules for tracking Brazilian subscription catalogs (HBO Max & Globoplay) and matching titles against an IMDb Watchlist. Also see [`general.md`](general.md) (admin-only: requires `ADMIN` permission; shared SSRF/anti-bot and notification rules).

## Catalog scope & media classification

- Tracks movies, TV series, and novelas (`MOVIE`, `SERIES`, `NOVELA`) included in standard subscription plans (`FLATRATE`) on **HBO Max (Max)** and **Globoplay** in **Brazil (`BR`)** with an **IMDb rating ≥ 7.0** (configurable via `StreamingConfig.minImdbRating`).
- Rent/buy offers and paid add-on channels (e.g., Telecine, Premiere, Globoplay Canais, Amazon/Prime Video Channels) are excluded both remotely and via defensive local verification.
- **Novela classification**: titles identified as soap operas / telenovelas via genre (`Soap` / `Novela` / `Telenovela`), URL path, synopsis cues (excluding *novela gráfica*), or curated Globoplay/telenovela title matching (with original-title disambiguation) are classified as `NOVELA` separately from `SERIES`.
- **Vote count handling**: all titles meeting `minImdbRating` are stored regardless of vote count. The UI catalog exposes a minimum IMDb votes filter defaulting to `1,000+` (`Any`, `500+`, `1,000+`, `5,000+`, `10,000+`).

## Syncing & partial-failure safety

- Syncs catalogs using JustWatch's public GraphQL API (`https://apis.justwatch.com/graphql`) with dynamic `BR` flatrate package resolution across 4 slices (`HBO_MAX` × `MOVIE`/`SERIES`, `GLOBOPLAY` × `MOVIE`/`SERIES`), deduplicating by `imdbId` first and then `justwatchId`.
- **Strict partial-failure safety**:
  - Platform availability flags (`HBO_MAX` / `GLOBOPLAY`) are pruned for disappeared catalog titles **only** when both `MOVIE` and `SERIES` slices for that platform succeed (`OK`).
  - `inWatchlist` flags are managed exclusively via authoritative IMDb CSV Export uploads (`POST /api/streaming/watchlist/import-csv`); automated catalog syncs preserve imported `inWatchlist` flags and refresh streaming availability (including bounded JustWatch lookups for unmatched watchlist titles).
- **User state preservation**: `isViewed`, `viewedAt`, `notes`, `watchlistAvailableAt`, `watchlistAvailableNotifiedAt`, and `watchlistAvailableSeenAt` are preserved across syncs and CSV imports for titles that remain available. When a title cleanly leaves both HBO Max and Globoplay (`platforms` pruned to empty after both slices for the platform succeed), its availability notification markers (`watchlistAvailableAt`, `watchlistAvailableNotifiedAt`, `watchlistAvailableSeenAt`) are cleared so a future return triggers a fresh notification.
- Marking a title as viewed automatically sets `viewedAt` (and clears it when unmarked). The catalog defaults to showing `Unviewed` titles.

## IMDb Watchlist import & media security

- IMDb blocks automated public watchlist fetches with anti-bot / AWS WAF challenges, and this app never bypasses CAPTCHAs or WAF challenges (per [`general.md`](general.md)). Therefore, watchlist ingestion uses 1-click **IMDb CSV Export** upload (`POST /api/streaming/watchlist/import-csv`, up to 5 MB) exclusively—no outbound HTTP requests are made to IMDb watchlist URLs.
- Persisted `posterUrl` values are strictly sanitized server-side to `https://images.justwatch.com` and `https://m.media-amazon.com`, matching the `img-src` Content-Security-Policy in `client/nginx.conf`.

## Scheduled runs & notifications

- Runs daily at **12:45 UTC (09:45 `America/Sao_Paulo`)**, staggered after `check-corporate-events.sh`, syncing HBO Max & Globoplay catalogs and checking JustWatch availability for CSV-imported watchlist titles.
- **Telegram notifications**: follows the shared notification delivery rules in [`general.md`](general.md). Scheduled runs alert on newly available unviewed watchlist titles on HBO Max or Globoplay and on `PARTIAL` or `FAILED` runs (with Resend email fallback). Manual UI syncs (`POST /api/streaming/sync`) and CSV imports (`POST /api/streaming/watchlist/import-csv`) also send Telegram alerts for newly available unviewed watchlist titles when Telegram is configured (never alerting Telegram for manual `PARTIAL`/`FAILED` run status). `watchlistAvailableNotifiedAt` is persisted only after Telegram delivery succeeds.
- **In-module notifications & nav badge**: whenever an unviewed watchlist title becomes available on HBO Max or Globoplay (via scheduled sync, manual sync, or CSV import), `watchlistAvailableAt` is recorded independently of Telegram delivery with `watchlistAvailableSeenAt = null`. Unread items increment the **Streaming** global navigation bar badge (see [`general.md`](general.md)), and opening `/streaming` displays both a toast notification and a persistent dismissible banner listing unread newly available watchlist titles (plus a `"New"` card badge and tab counter) until dismissed via `POST /api/streaming/notifications/dismiss` or marked as viewed.
