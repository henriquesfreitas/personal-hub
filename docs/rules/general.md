# General Business Rules

Cross-app domain rules and operational invariants that apply across multiple modules. Always read this file alongside the specific module rule file under `docs/rules/`. For AI contribution conventions, see [`AGENTS.md`](../../AGENTS.md). For the data model overview, see [`DATABASE_SCHEMA.md`](../DATABASE_SCHEMA.md) and [`server/prisma/schema.prisma`](../../server/prisma/schema.prisma).

## Authentication & sessions

- Admin sessions default to **90 days** and honour `SESSION_EXPIRY_DAYS` from `.env` (any positive integer; unset or invalid values fall back to 90 days).
- Session tokens are stored at rest as `SHA-256(token)` in `admin_sessions.token`; only the raw 256-bit random token is kept in the browser cookie.
- Every authenticated request slides the browser cookie back to the configured lifetime; the database session expiry is refreshed when it is more than **24 hours** stale (avoiding per-request write amplification), and expired sessions are opportunistically pruned on login.

## Access permissions

- A user may hold any combination of `AppPermission` values. Both the client UI and server enforce access; **the server is always authoritative**.
- `INVESTMENTS`: grants access to Investments, Orders, Comments, Treasury products, and Corporate Events Monitor features.
- `BILLS_CONTROL`: grants access to Bills Control.
- `BUDGET`: grants access to the Budgets page and restricts users to their own budgets.
- `ADMIN`: grants cross-user budget access, access to the News module (`/news` page, navigation entry, and `/api/news`), and access to the Streaming Catalog & IMDb Watchlist module (`/streaming` page, navigation entry, and `/api/streaming`). Granted only to the exact `admin_finance` username by seed and migration.
- `CONCURSOS`: grants access to the Concursos page and `/api/concursos` endpoints. Granted initially only to the exact `admin_finance` username by seed and migration.
- `PROMOTIONS`: grants access to the Promotions page and `/api/promotions` endpoints. Granted initially only to the exact `admin_finance` username by seed and migration.

## Shared Gemini AI verification & quota policy

Applies to modules using Gemini for candidate/event/coupon verification (Concursos, Promotions coupons, Corporate Events Monitor):

- **Primary model**: `gemini-3.5-flash-lite`, with batched and paced requests.
- **Per-minute (`PerMinute`) 429 limits**: wait (`RetryInfo.retryDelay` or fallback backoff, e.g. 65 s) and retry on the primary model without switching models.
- **Daily (`PerDay`) quota exhaustion**: switch to `gemini-3.1-flash-lite` for the remainder of the run.
- **Transient 5xx and response-format recovery**: retry `5xx`/network errors with short backoff (3 s, 8 s) and retry malformed JSON/schema responses once (accepting both wrapped envelope objects and bare top-level arrays); if `gemini-3.5-flash-lite` still returns `5xx` or invalid format on a batch, retry that batch once on `gemini-3.1-flash-lite` without permanently switching away from the primary model.
- **Fallback on unavailability**: if `GEMINI_API_KEY` is unset or Gemini fails, affected unstructured items fall back to deterministic `KEYWORD_ONLY` filtering, and the run records `PARTIAL` or `FAILED` with explicit limitations.

## Shared outbound fetch, SSRF & anti-bot policy

Applies to modules that fetch external user-configured or third-party web pages (Promotions, Concursos detail pages):

- **SSRF protection**: only public HTTP/HTTPS hosts on ports 80/443 without embedded credentials are accepted, every initial request and manual redirect hop resolves exclusively to global unicast public IP addresses (IP-pinned at socket-connect time via `undici` + `ipaddr.js`), and response bodies are size-bounded (module rules may further restrict scheme or hostnames).
- **No anti-bot bypassing**: CAPTCHA, AWS WAF, and anti-bot challenge responses are never bypassed. They are recorded transparently as `BLOCKED`.

## Shared scheduled notifications & delivery guarantees

Applies to automated background alert jobs (Concursos, Promotions, Corporate Events Monitor, Streaming):

- **Delivery channels**: alerts send to Telegram with Resend email fallback (and error reporting on unexpected failures).
- **Persist markers only after delivery succeeds**: deduplication/notification timestamps and markers (`notifiedAt`, `notifiedOpenAt`, `notifiedUpcomingAt`, `lastAlertedPrice`, `watchlistAvailableNotifiedAt`) are saved **only after** delivery succeeds, so failed deliveries retry and successful ones are not re-sent.
- **Silent clean runs**: scheduled runs with nothing new/unnotified to alert and no errors, blocks, or limitations do not send notifications.

## Global navigation notification badges

- `GET /api/notifications/summary` returns lightweight numeric counts (`investments`, `concursos`, `promotions`, `streaming`) for the top navigation bar (desktop segmented nav pills, mobile drawer items, and an indicator dot on the mobile menu button).
- **Server-side permission gating**: counts are computed **only** for modules the authenticated user holds permission for (`INVESTMENTS`, `CONCURSOS`, `PROMOTIONS`, `ADMIN`); unpermitted modules are never queried and always return `0`.
- **Per-module triggers**:
  - `investments`: `PENDING` corporate events.
  - `concursos`: active (`OPEN`/`UPCOMING`), non-dismissed exams with `notificationAt !== null` and `notificationSeenAt === null`.
  - `promotions`: `ACTIVE` watches currently at or below target price (`lastFetchStatus === 'OK'` and `currentPrice <= targetPrice`), shown only while the promotion is still on.
  - `streaming`: unviewed watchlist titles currently available on HBO Max or Globoplay with `watchlistAvailableAt !== null` and `watchlistAvailableSeenAt === null`.
