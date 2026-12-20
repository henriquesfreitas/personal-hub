# Business Rules — Finance Manager

This document records product behavior and domain invariants. For AI contribution guidance, see [`AGENTS.md`](AGENTS.md). Confirm details in the implementation before changing them; update this document when a business rule changes.

For the database tables, columns, relationships, indexes, and enums, see [`DATABASE_SCHEMA.md`](DATABASE_SCHEMA.md). Update that reference alongside database schema or migration changes.

## Investments

- An investment is a `STOCK`, `TREASURY`, or `FIXED_INCOME` asset. Stock tickers are stored uppercase and unique. A treasury investment refers to a catalog product; its slug is used as its unique ticker and its sector is `Renda Fixa — Tesouro`. A `FIXED_INCOME` investment tracks private fixed-income titles (`CDB`, `LCI`, `LCA`, or `DEBENTURE`) with a human-readable `displayName`, an explicit or slug-derived unique uppercase ticker, and an automatic `Renda Fixa — CDB` / `LCI` / `LCA` / `Debênture` sector.
- Fixed-income ETFs (`ETF Renda Fixa`, e.g. `GPCA11`, `LFTB11`, `IMAB11`) are stored as `STOCK` with sector `Renda Fixa — ETF` so they keep live market quotes, daily variation, price charts, and target alerts while grouping under `Renda Fixa` in portfolio allocation.
- Stock sectors must come from the server's `INVESTMENT_SECTORS` list. The client list is for display and must stay aligned with the server list.
- FIIs use the sector labels `FIIs — Tijolo`, `FIIs — Papel`, or `FIIs — Misto`. Classify by the fund's primary strategy; use Misto when property and credit strategies are both material. New stock records cannot use the legacy generic `FIIs` or `Renda Fixa` labels; they remain available for legacy records and sector edits.
- Treasury products are catalog entries, not hardcoded investment options.
- Active investments can be archived and later restored. Archived investments remain visible in the archive and cannot receive new, edited, or deleted orders. Archived stocks do not fetch live quotes.
- Target buy price, target sell price, intended buy and sell quantities, manual current value, and recommendation are optional user-entered fields. Prices and quantities must be positive when set; they can be cleared. Recommendation is an integer from 1 through 5, or unset.
- A BUY reduces an investment's intended buy quantity by the order quantity, down to zero. Other order types do not consume it.
- A SELL reduces an investment's intended sell quantity by the order quantity, down to zero. Other order types do not consume it.

## Orders and positions

- Order history is the source of truth for position quantity and weighted average price (preço médio). The current position is computed from orders in chronological order, with creation time breaking same-day ties; do not store a second authoritative position.
- `BUY` and `BONUS` both add quantity and apply the order price in the weighted-average formula. `SELL` reduces quantity and keeps the average price. `SPLIT` multiplies quantity by its factor and divides average price by that factor, preserving total cost. Results are rounded to 8 decimal places.
- A position reaching zero resets its average price to zero. A later BUY starts a new average at that order's price.
- A SELL cannot exceed the available quantity at that point in the order history. Creating, editing, or deleting an order must not leave a negative position at any point. Orders on archived investments cannot be changed.
- A SELL records `averagePriceAtSell` as a snapshot of the weighted average at creation. A caller-supplied value may override the computed snapshot; users may edit it later. Older SELL orders may have no snapshot. BUY, BONUS, and SPLIT orders do not use this field.
- A recorded SELL's invested amount is quantity × `averagePriceAtSell`; its realized profit or loss is sale proceeds minus that amount. If the snapshot is absent, these derived values are unavailable.
- `contractedRate` is optional purchase-time information (up to `999.99%`) for treasury and fixed-income orders; it is not used to compute the stock-style weighted average.
- Orders may also store an optional uppercase `code` (e.g. a B3 contract code like `CDB52675207` or `PETR17`, max 50 chars) and an optional `maturityDate` (`YYYY-MM-DD`) per order tranche.
- Grouped `CDB`, `LCI`, and `LCA` rows use principal-based orders: `BUY` stores `quantity = principal (R$)` and `price = 1`; `SELL` stores `quantity = redeemedPrincipal` and `price = receivedAmount / redeemedPrincipal`. This preserves exact remaining invested principal and exact realized P&L when individual tranches mature out of a grouped row. `DEBENTURE`, `TREASURY`, and `STOCK` (including `ETF Renda Fixa`) use standard `quantity × unitPrice`.
- Future order dates are allowed (e.g., scheduled corporate redemptions). The UI alerts the user and asks for confirmation before creating or updating an order with a date after today.

## Portfolio values

- Invested amount is position quantity × weighted average price.
- Current value is position quantity × current unit price for `STOCK` (live market quotes) and `TREASURY` / `DEBENTURE` (manually entered unit `currentValue`). For grouped `CDB`, `LCI`, and `LCA` investments, the manually entered `currentValue` represents the total current value of the position directly (or `0` when the position quantity is zero).
- Portfolio allocation groups `TREASURY`, `FIXED_INCOME`, and any `Renda Fixa` / `Renda Fixa — *` sector (including `Renda Fixa — ETF`) under `Renda Fixa`, with sector drill-down breaking out each sub-sector separately.
- If a required current price is unavailable, current value, profit/loss, and variation are unavailable rather than treated as zero. Variation is unavailable when invested amount is zero.
- Portfolio weight uses current values when available. If any asset lacks a current value, that asset falls back to its invested amount so the portfolio weight can still be calculated.
- Portfolio allocation projection applies planned buys and sells at the latest available price, limits planned sells to the current position, and excludes sale proceeds from the allocation. Planned transactions without a current price are omitted and make the projection partial.
- Market quote failure must not make an otherwise valid investment disappear; show the quote-dependent values as unavailable.
- Buy and sell target prices are user-defined thresholds. A sell target is reached when the current price is at or above it; a buy target is reached when the current price is at or below it.

## Comments

- Investment comments belong to one investment and are listed newest first. Portfolio plan comments are shared across users with `INVESTMENTS` permission and are also listed newest first.
- Both comment types contain 1–10000 characters.
- Updating or deleting an investment comment must verify that it belongs to the investment in the request.

## Bills Control

- Bill types are `INTERNET`, `CLEANING`, `CONDOMINIO`, `ENERGY`, `CARD`, `OTHER`, and `RECEIVED`. `OTHER` and `RECEIVED` can store optional detail, with a maximum length of 500 characters. `RECEIVED` records an amount received for equal sharing; its receiver is stored in `paidBy`, responsibility is always split equally, and its amount is excluded from the monthly bill expense total.
- Bills are allocated to a selected `YYYY-MM` month. By default, the stored date is the last calendar day of that month; users may enable a specific date when adding or editing a bill. The form defaults to the previous month through the 10th day of a month, then to the current month.
- New bills default to paid in the form. The monthly bill total includes paid and unpaid expenses, but excludes `RECEIVED` amounts.
- `paidBy` identifies who paid an expense or received a `RECEIVED` amount; it can be unset. `responsibleBy` assigns the entire expense to one person. If responsibility is assigned, a payer is required and must be the other person. With no responsible person, the expense is split equally.
- Settlement includes only paid bills with a payer or receiver. Equal-split expenses are balanced between Henrique and Amanda. A `RECEIVED` amount is balanced in the opposite direction: its receiver owes the other person half. A bill assigned to one person is reimbursed in full by that person to the other payer. Paid bills without a payer or receiver are excluded from settlement. The displayed settlement rounds to the nearest cent.
- Changing, deleting, or changing the paid status of a bill resets that month's recorded settlement-paid status. Moving a bill between months resets both the old and new month's settlement status.
- The UI asks for confirmation before adding a second or later `INTERNET`, `CONDOMINIO`, or `ENERGY` bill in the same month. This is a warning and may be confirmed; it does not prohibit duplicates.

## News feed

- The public news feed proxies and filters the InfoMoney RSS feed. It is served at `/news/feed` (outside `/api`) so feed readers subscribe to a clean public URL; the JSON for the `/news` page stays at `/api/news`.
- Because InfoMoney's default `/feed/` only exposes 10 items per page — which rolls over faster than low-subscriber feed readers (such as Feedly) poll `/news/feed` — the server fetches multiple paginated upstream pages (`NEWS_FEED_PAGES`, default 10, up to 100 stories), deduplicates overlapping items across page boundaries, and keeps page 1 plus any remaining successful pages if a secondary page fails.
- The feed's channel head is rebranded to this server (title `Finance Manager News`, this server's link and description, no upstream favicon/generator) and its `atom:link rel="self"` points at this server's feed URL. Feed readers use the self link as the feed's canonical identity, so leaving the upstream URL there makes them dedupe the proxy back to the original feed. Item titles, links, and dates keep the original article data.
- Stories with any excluded category (see `EXCLUDED_CATEGORIES` in `news-feed-service.ts`) are removed from the served RSS and reported as excluded by the JSON endpoint.

## Concursos

- The Concursos module tracks open and upcoming (*previsto / autorizado*) permanent (*efetivo* / non-temporary) higher-education Brazilian IT public exams (*concursos públicos*) that accept a **Sistemas de Informação** graduation (including generic IT/computing degrees) and are located in **Santa Catarina**, explicitly allow **remote work / teletrabalho**, or are **Nacional** IT concursos whose agency/career offers (or historically offers) vacancies in **Santa Catarina** or allows (or usually offers) **home office / teletrabalho**.
- Temporary hiring (*temporário*, *Processo Seletivo Simplificado / PSS*, *ACT / Admissão em Caráter Temporário*, *tempo determinado*, *contratação emergencial*, *substituto*) and national concursos that neither historically offer vacancies in Santa Catarina nor usually offer home office are excluded for both `OPEN` and `UPCOMING` concursos.
- Searches scrape configured Brazilian concurso portals (PCI Concursos SC/Nacional/TI and Concursos no Brasil SC/Nacional, including open and *previsto* listings), pre-filter and deduplicate candidates across portals, fetch candidate detail pages, and verify eligibility with Gemini (`gemini-3.5-flash-lite` primary). Requests are batched and paced; per-minute (`PerMinute`) 429 limits wait (`RetryInfo.retryDelay` or 65 s fallback) and retry on the primary model without switching, whereas daily (`PerDay`) quota exhaustion switches to `gemini-3.1-flash-lite` for the rest of the run.
- If `GEMINI_API_KEY` is unset or Gemini fails, affected candidates fall back to keyword filtering tagged `KEYWORD_ONLY` and the run records `PARTIAL` or `FAILED` with explicit limitations.
- Every search execution persists a `ConcursoSearchRun` and per-site `ConcursoSearchSourceLog` entries showing all sites checked, HTTP status, scraped/matched counts, detail page fetch counts, AI verification status/model, and any errors or limitations.
- Concursos found by the module are kept in history after closing. An `OPEN` concurso automatically transitions to `CLOSED` once its `registrationEnd` date passes (`America/Sao_Paulo`), or after it disappears from active listings for 2 consecutive clean full runs when no future deadline is known. Re-syncing preserves user-curated fields (`isFavorite`, `isDismissed`, `notes`).
- The Concursos page defaults to showing both `OPEN` and `UPCOMING` concursos together (`status=ACTIVE`), while keeping separate tabs for Open, Upcoming, Closed, Favorites, Dismissed, and All.
- Scheduled runs execute once per weekday (Monday–Friday, 09:00 `America/Sao_Paulo` / 12:00 UTC) and notify Telegram for both `OPEN` and `UPCOMING` concursos (newly found items, unnotified active non-dismissed items from prior manual runs or failed deliveries, and `UPCOMING` -> `OPEN` transitions), as well as when a run ends with errors or limitations (`PARTIAL` / `FAILED`). Clean runs with no unnotified open/upcoming or newly-opened concursos do not send Telegram notifications.

## Promotions

- The Promotions module tracks shared product watches (`PromotionWatch`) with a direct public HTTP/HTTPS product URL, auto-detected store (`AMAZON_BR`, `MAGALU`, or `OTHER`), optional extracted product identifier (Amazon ASIN or Magalu product code), and a positive 2-decimal BRL `targetPrice`.
- Outbound URL fetches enforce SSRF protection: only public HTTP/HTTPS hosts without embedded credentials are accepted, and every initial request and redirect hop (up to 5) must resolve exclusively to public IP addresses.
- Price checks use a hybrid pluggable fetcher: direct HTTP fetch with store-specific HTML/JSON-LD/`__NEXT_DATA__` parsers by default (`PROMO_FETCH_MODE=direct-first`), with optional fallback to SerpApi (Amazon BR ASINs via `SERPAPI_API_KEY`) and ScraperAPI (`SCRAPER_API_KEY`) when configured. Anti-bot / CAPTCHA responses are reported as `BLOCKED` without attempting to bypass challenges.
- Each check records a `PromotionPriceCheck` entry and updates `currentPrice`, `lowestPrice` / `lowestPriceAt`, `lastCheckedAt`, and `lastFetchStatus`. Only `ACTIVE` watches are checked by the daily routine or on-demand check endpoints; `BOUGHT` and `ARCHIVED` watches retain history without running checks and can be restored back to `ACTIVE`.
- Smart alert cooldown and daily notifications: scheduled daily runs (`12:15 UTC` / `09:15 America/Sao_Paulo`) send a Telegram alert (with Resend email fallback) whenever an active watch succeeds (`OK`) with `currentPrice <= targetPrice`, whenever any active watch check fails (`ERROR`) or is `BLOCKED`, or when the job fails unexpectedly. Once a price alert is delivered, `lastAlertedPrice` is persisted only after delivery succeeds; subsequent checks suppress duplicate price alerts while price stays at or above `lastAlertedPrice`, re-alert if price drops strictly below `lastAlertedPrice`, and automatically clear `lastAlertedPrice` (re-arming alerts) when price rebounds above `targetPrice` or when the user edits `targetPrice`, edits `url`, or restores the item. Fetch failures (`ERROR` / `BLOCKED`) and `OUT_OF_STOCK` statuses preserve `lastAlertedPrice` and never trigger price alerts; clean runs with no newly triggered price alerts and no `ERROR` / `BLOCKED` checks send no notification.

## Corporate Events Monitor

- The Corporate Events Monitor checks active `STOCK` investments (including FIIs and ETFs) daily and on-demand to detect important corporate events: `SPLIT` (desdobramento), `REVERSE_SPLIT` (grupamento), `BONUS` (bonificação), `INCORPORATION`, `TICKER_CHANGE`, `VOTING` (AGE/AGO/consulta formal), `MATERIAL_FACT` (fato relevante), `SUBSCRIPTION` (subscrição), `SPIN_OFF` (cisão), `OPA_DELISTING`, `AMORTIZATION`, and `OTHER` material events. Routine cash dividends, JCP, and monthly FII yield distributions are explicitly excluded.
- An investment is eligible for monitoring when `archivedAt === null` and `type === 'STOCK'` and at least one of the following holds: computed position `quantity > 0`, planned buy `targetBuyQuantity > 0`, or the user explicitly enabled `monitorCorporateEvents` ("Follow corporate events") for a 0-quantity watchlist ticker. Enabling or disabling `monitorCorporateEvents` is only permitted on active `STOCK` investments.
- Event ingestion combines four sources — Yahoo Finance splits, B3 `GetListedSupplementCompany` (which also caches issuer `cvmCode`/`cnpj`), CVM Dados Abertos IPE filings (for stocks), and B3 Fundos.NET / FNET filings (for FIIs and ETFs) — followed by deterministic pre-filtering, cross-source deduplication, and Gemini analysis (`gemini-3.5-flash-lite` primary, waiting/retrying on `PerMinute` 429s and switching to `gemini-3.1-flash-lite` only on `PerDay` quota exhaustion). If `GEMINI_API_KEY` is unset or Gemini fails, structured Yahoo/B3 splits, reverse splits, and bonuses still produce exact `DETERMINISTIC` suggestions while unstructured CVM/FNET filings fall back to `KEYWORD_ONLY` classification and record run limitations.
- Before proposing a `SPLIT` or `BONUS` order, the analyzer checks existing orders on the investment within ±5 calendar days of `eventDate` (within 1% factor tolerance for `SPLIT`, or any `BONUS` order in the window). When a matching order already exists, the suggestion carries `alreadyAppliedOrderId` and warns the user so duplicate orders are not applied accidentally.
- Approving a `PENDING` corporate event executes atomically inside a single database transaction: optionally creating a `SPLIT` (`price === 0`, `quantity = factor > 0`) or `BONUS` (`price > 0` required per Brazilian IRPF *custo atribuído*) order while verifying chronological SELL integrity, optionally scaling existing target prices (`targetBuyPrice / targetFactor`, `targetSellPrice / targetFactor`) and planned quantities (`targetBuyQuantity * targetFactor`, `targetSellQuantity * targetFactor`), optionally renaming `Investment.ticker` in-place (preserving all historical orders and comments; rejected with `409 Conflict` if the target ticker already exists), optionally creating an investment `Comment`, and marking the event `APPROVED` with `appliedAction`, `appliedOrderId`, `appliedCommentId`, and `resolvedAt`. Archived investments cannot be mutated via event approval.
- Events can be dismissed (`DISMISSED`) or reopened back to `PENDING`; re-syncing never overwrites `APPROVED`/`DISMISSED` decisions or resets `notifiedAt`.
- Scheduled runs execute daily at `12:30 UTC` (`09:30 America/Sao_Paulo`) and notify Telegram (with Resend email fallback) only when unnotified `PENDING` events exist or when a run ends in `PARTIAL` or `FAILED` status. `notifiedAt` is persisted only after delivery succeeds.

## Access permissions

- `INVESTMENTS` grants access to investment, order, comment, and treasury-product features. `BILLS_CONTROL` grants access to Bills Control.
- `BUDGET` grants access to the Budgets page and limits users to their own budgets. `ADMIN` allows cross-user budget access, and is granted only to the exact `admin_finance` username by the seed and migration.
- `CONCURSOS` grants access to the Concursos page and `/api/concursos` endpoints, and is granted initially only to the exact `admin_finance` username by the seed and migration.
- `PROMOTIONS` grants access to the Promotions page and `/api/promotions` endpoints, and is granted initially only to the exact `admin_finance` username by the seed and migration.
- A user may have any combination of these permissions. Both the UI and server enforce page access; the server remains authoritative.
- Admin sessions last at least 90 days. Every authenticated request slides both the database expiry and the browser cookie back to the configured lifetime (minimum 90 days), so a user only needs to log in again after 90 days without accessing the app.
- Each budget belongs to the authenticated admin who created it. Users with only `BUDGET` can list, view, and manage items only in their own budgets. Users with `ADMIN` can select users with budgets and view and manage their budget items. Items store signed monetary values and the budget total includes all items regardless of paid status.
- A budget can be deleted only while it has no items; the server enforces this even if the client view is stale.
