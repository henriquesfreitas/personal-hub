# Promotions Rules

Module rules for product price tracking, smart price-drop alerts, and coupon matching. Also see [`general.md`](general.md) (requires `PROMOTIONS` permission; shared Gemini quota/fallback, SSRF/anti-bot, and notification rules).

## Watches & store detection

- Tracks shared product watches (`PromotionWatch`) with:
  - a direct public HTTP/HTTPS product URL (enforces SSRF validation from [`general.md`](general.md), up to **5 redirect hops**),
  - auto-detected store (`AMAZON_BR`, `MAGALU`, or `OTHER`),
  - optional extracted product identifier (Amazon ASIN or Magalu product code), and
  - a positive 2-decimal BRL `targetPrice`.
- Watch lifecycle statuses:
  - Only `ACTIVE` watches are checked by scheduled daily runs or on-demand check endpoints.
  - `BOUGHT` and `ARCHIVED` watches retain history without running checks and can be restored back to `ACTIVE`.

## Price fetching & check history

- Uses a hybrid pluggable fetcher: direct HTTP fetch with store-specific HTML / JSON-LD / `__NEXT_DATA__` parsers by default (`PROMO_FETCH_MODE=direct-first`), with optional fallback to SerpApi (Amazon BR ASINs via `SERPAPI_API_KEY`) and ScraperAPI (`SCRAPER_API_KEY`) when configured.
- Follows the shared anti-bot rule in [`general.md`](general.md): CAPTCHA/anti-bot responses are reported as `BLOCKED` without bypassing challenges.
- Each check records a `PromotionPriceCheck` row and updates `currentPrice`, `lowestPrice` / `lowestPriceAt`, `lastCheckedAt`, and `lastFetchStatus`.

## Smart alert cooldown & scheduled notifications

- Runs daily at **12:15 UTC (09:15 `America/Sao_Paulo`)** following the shared delivery rules in [`general.md`](general.md).
- Triggers a summary notification (Telegram with Resend email fallback) **only** when at least one active watch check succeeds (`OK`) with `currentPrice <= targetPrice` (subject to cooldown and the daily cap below), or sends a failure alert if the job itself fails unexpectedly.
- Per-item check errors (`ERROR` / `BLOCKED`) and coupon matches are persisted for the web UI and job logs, and are excluded from Telegram promotion summaries.
- **Single message per day & concise format**:
  - Both the scheduled Telegram summary and `/show promos` list **only** products that reached target, containing only each product's name, target price, and reached price (truncated cleanly if needed so it always fits inside one Telegram message without multi-part splitting).
  - At most **1 promotion summary message per calendar day (`America/Sao_Paulo`)** is sent: if any watch already recorded `lastAlertedAt` on the current Brasília date, additional runs on the same day suppress sending a second message (leaving unalerted drops pending for the next day).
- **Smart price cooldown**:
  - `lastAlertedPrice` and `lastAlertedAt` are persisted only after alert delivery succeeds.
  - Subsequent checks suppress duplicate price alerts while `currentPrice >= lastAlertedPrice`, and re-alert if price drops strictly below `lastAlertedPrice`.
  - `lastAlertedPrice` automatically clears (re-arming alerts) when price rebounds above `targetPrice`, or when the user edits `targetPrice`, edits `url`, or restores the watch.
  - `ERROR`, `BLOCKED`, and `OUT_OF_STOCK` statuses preserve `lastAlertedPrice` and never trigger price alerts.
- **Global navigation bar badge**: `ACTIVE` watches currently at or below target price (`lastFetchStatus === 'OK'` and `currentPrice <= targetPrice`) increment the **Promotions** nav badge while the promotion remains active, clearing automatically when the price rebounds or the watch is bought, archived, or deleted (see [`general.md`](general.md)).

## Coupon discovery & eligibility

- Automated checkout coupon testing is **not** performed (store checkouts require authenticated accounts and anti-bot checks).
- The daily promotions routine and `POST /api/promotions/check-coupons` scrape active coupons for the stores of active watches from:
  - **Melhores Cartões** (`melhorescartoes.com.br/cupom-desconto.html`),
  - **Pelando** (`pelando.com.br/cupons-de-descontos/<store>`), using direct HTTP with optional `SCRAPER_API_KEY` fallback (recording `BLOCKED` without bypassing challenges), and
  - **Amazon BR product pages** (`STORE_PAGE`), extracting public on-page clip-on coupon badges during price checks.
- External candidate coupons are pre-filtered by store and minimum spend, then evaluated per product using Gemini (follows the shared Gemini quota/fallback policy in [`general.md`](general.md)) to keep **only coupons that will probably work** at checkout:
  - Gemini rejects mismatched categories/brands, curated "produtos selecionados" / "itens participantes" lists unless the product is clearly included, restrictive account/payment gates (first purchase, selected accounts, exclusive co-branded cards unless mentioned in watch notes), non-discount/codeless promo links, expired coupons, unmet minimum spend, and uncertain (`LOW`-confidence) matches.
  - Only probable matches (`HIGH`, `MEDIUM`, `ON_PAGE`, or strict deterministic `KEYWORD_ONLY` fallback when Gemini is unavailable) are persisted as active, returned by the API, and shown in the UI; `LOW`-confidence or AI-rejected coupons are excluded and deactivated.
- Matched coupons are persisted in `PromotionCouponMatch` with an `estimatedPrice` clearly marked as **unverified at checkout**.
- Stale coupon matches are deactivated (`isActive = false`) when their source fetch succeeds cleanly, when the AI explicitly rejects them, when they have `LOW` confidence, or when their expiration timestamp passes.
