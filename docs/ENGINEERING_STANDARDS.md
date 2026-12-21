# Engineering Standards & Security Guidelines

Technical patterns, code organization, and security rules for **new development** and **refactors**.

> Domain behavior and business invariants live in [`docs/rules/general.md`](rules/general.md) and `docs/rules/<module>.md`. Database relationships live in [`docs/DATABASE_SCHEMA.md`](DATABASE_SCHEMA.md). Older modules may predate some standards below—follow these standards for all new code and when refactoring an area, without mixing unrelated cleanups into small changes.

---

## 1. Backend (`server/`)

### Module structure & boundaries
- **Keep a clear layered split** for every new module:
  - `server/src/routes/<module>-routes.ts` — HTTP parsing, validation, response status/serialization only. Do not embed Prisma queries or domain calculations directly in route handlers.
  - `server/src/services/<module>/` — domain services, external clients/scrapers, and module-local types (group multi-file modules in a subfolder rather than adding flat files to `server/src/services/`).
  - `server/src/validators/<module>-validator.ts` — Zod schemas (singular `*-validator.ts`).
- **No sibling cross-imports or layer inversion:** Do not import helpers from one feature folder into another (e.g. `corporate-events/` importing from `concursos/`) or import from `server/src/jobs/` inside `server/src/services/`. Extract shared cross-cutting logic (Gemini client, Telegram/Resend transport, SSRF fetcher, date/text helpers, sync-run locking) into `server/src/lib/`.
- **Mount routers behind explicit permission prefixes:** Pair each router directly with its guard (`app.use('/api/<resource>', requirePermission('<PERM>'), createRouter())`) instead of mounting routers generically at `/api` and relying on separate prefix middleware.

### Validation, error handling & Express 5
- **Validate all untrusted inputs at the boundary:** body, query params, and path params (validate `:id` params as UUIDs with Zod rather than casting `req.params['id'] as string`). Do not re-run the exact same Zod schema inside the service layer after the route already validated it.
- **Use Zod v4 idioms consistently:** prefer `z.uuid()`, `z.iso.date()`, and `'custom'` issue codes instead of deprecated Zod v3 APIs or hand-rolled date regexes.
- **Use typed domain errors + centralized Express 5 error middleware:** Express 5 forwards rejected `async` handler promises automatically. Throw typed `AppError` subclasses (`NotFoundError`, `ConflictError`, `BadRequestError`, etc.) rather than matching strings with `err.message.includes(...)`.
- **Keep `400` validation responses uniform** across routes (one consistent `details` shape).
- **Safe structured error logging:** Never pass raw `Error` instances into `JSON.stringify` (non-enumerable fields serialize as `{}` and circular metadata can throw). Log explicit safe fields (`name`, `message`, error code, and stack where appropriate) without leaking secrets, tokens, or connection strings.

### Async endpoints, reliability & performance
- **Use `202 Accepted` for slow external work:** Any endpoint that scrapes sites, runs paginated third-party API loops, or calls Gemini (which may hit 429 retry waits) must reserve a DB run and execute asynchronously instead of holding an HTTP request open against Nginx timeouts.
- **Bound concurrency and caches:** Never fire unbounded `Promise.all` across external HTTP calls. Use bounded concurrency, `AbortSignal.timeout(...)` on every outbound `fetch`, and bounded/evicting in-memory caches with in-flight request coalescing.
- **Graceful shutdown & lazy DB clients:** Do not instantiate `PrismaClient` at module top level in CLI/job scripts (create and `$disconnect()` inside `main()`). Handle `SIGTERM`/`SIGINT` in the HTTP entrypoint to close the server and disconnect Prisma cleanly.

---

## 2. Database & Concurrency (`server/prisma/`)

- **Transactions for multi-step mutations:** Always wrap multi-record invariants (e.g. order validation + target quantity updates, bill mutations + settlement resets) in `prisma.$transaction(...)`. Never mutate a row first and issue a manual compensating rollback on validation failure.
- **Database-enforced concurrency locks:** Never rely on in-memory booleans (`let isRunning = false`) or non-transactional `findFirst` → `create` checks to prevent overlapping runs across the Express server and cron jobs. Enforce single-active-run locks with a PostgreSQL partial unique index (`WHERE status = 'RUNNING'`) and handle unique conflicts (`P2002`).
- **Index foreign keys and hot query paths:** Add indexes on every foreign key queried by joins/filters, plus common filter columns (e.g. `status` on run tables, `archivedAt` on soft-archived entities). Avoid redundant `@@index` on columns already marked `@unique`.
- **Real foreign keys & consistent date storage:** Prefer actual FK relations (with explicit `onDelete` behavior) over untyped string ID columns. Use one consistent UTC convention for `@db.Date` writes across the app.
- **Aggregate and paginate in PostgreSQL:** Compute summary counts, facets, and totals via `count`/`groupBy`/SQL rather than loading entire tables into Node memory. Add pagination or explicit limits to growing lists and history tables.
- **No personal data in schema or committed scripts:** Never hardcode personal user IDs, personal URLs, or personal financial ledgers in `schema.prisma` defaults, seed files, or repository scripts.

---

## 3. Security Checklist

### Authentication, sessions & access control
- **Hash session tokens at rest:** Store `SHA-256(token)` in `admin_sessions` and keep the raw random token only in the `httpOnly`, `Secure`, `SameSite=Strict` cookie. Prune expired sessions and avoid unnecessary per-request DB write amplification on long sliding windows.
- **Constant-time login verification:** Always execute `bcrypt.compare` (using a dummy hash of equal cost when the username is not found) to prevent username enumeration via timing differences.
- **Throttle login by IP and username:** Bound in-memory rate-limiter maps (max size + TTL eviction) and ensure expired lockouts reset cleanly to a fresh attempt window.
- **Route-level body limits go *after* auth:** Attach elevated `express.json({ limit: '...' })` middleware only on the specific authenticated + permission-checked route, never globally before `authMiddleware`.
- **Explicit allowlist for test-only endpoints:** Gate any test reset/helper route behind an explicit opt-in (`NODE_ENV === 'test' && ALLOW_TEST_RESET === 'true'`), never a denylist like `NODE_ENV !== 'production'`.

### SSRF & outbound HTTP
- **Prevent DNS rebinding (TOCTOU):** Validate resolved IPs at socket-connect time (IP-pinned `undici` dispatcher / `connect.lookup`) rather than resolving DNS before `fetch()` and letting `fetch()` resolve again.
- **Strict IP, scheme & port rules:** Allow only `http:` / `https:` (prefer `https:` whenever upstream supports it), reject embedded credentials, restrict ports to `80` / `443`, use `redirect: 'manual'` and validate every hop, and reject all non-global IPv4/IPv6 ranges (including IPv4-mapped/compatible IPv6, NAT64, 6to4, Teredo, link-local, CGNAT, and loopback).
- **Allowlist third-party detail fetches:** When scraping links discovered on external sites, restrict outbound detail fetches to an explicit allowlist of expected portal domains.
- **Bound every response & archive:** Cap response body reads (`readBoundedText` / byte limit) and set `maxOutputLength` + async decompression for any downloaded ZIP/compressed stream.

### Public endpoints, Nginx & headers
- **Protect public endpoints from amplification:** Any unauthenticated endpoint that proxies upstream data (e.g. `/news/feed`) must use a short-TTL cache with in-flight coalescing, bounded upstream reads, and Nginx `limit_req`.
- **Do not trust raw `Host` headers:** Configure explicit `server_name <domain>` (with a `default_server` returning `444`) and derive canonical self-links/redirects from configured `CORS_ORIGIN`/`DOMAIN`, not `req.get('host')`.
- **Watch Nginx `add_header` inheritance:** Any `location` block that adds a header (such as `Cache-Control` on static assets) drops all `server`-level `add_header` directives unless they are re-included inside that block.
- **Consistent security headers:** Use `X-Frame-Options: DENY` (matching CSP `frame-ancestors 'none'`), omit deprecated `X-XSS-Protection`, and set `Cache-Control: no-store` on authenticated `/api/*` responses.

### LLM / Gemini prompt safety
- **Separate instructions from untrusted content:** Put rules in Gemini's `systemInstruction` field and pass scraped HTML/filings/user-submitted coupons strictly as untrusted data.
- **Never trust LLM output over deterministic facts:** Keep structured source numbers (e.g. official split/bonus ratios) authoritative over LLM guesses, and validate any LLM-returned URLs against strict `http:`/`https:` and domain rules before persisting or alerting.

### Client-side XSS & redirects
- **Safe `returnTo` validation:** Validate redirect targets using `new URL(value, window.location.origin)` with `target.origin === window.location.origin`, rejecting backslashes (`\`) and ASCII control characters. Reuse one shared helper everywhere.
- **Safe dynamic links & HTML:** Validate DB/external URLs for `http:`/`https:` before binding to `href`, always pair `target="_blank"` with `rel="noopener noreferrer"`, and pass any rich text through the sanitizer before rendering.

---

## 4. Frontend (`client/`)

### Structure & routing
- **Organize new features cleanly:** Prefer co-located feature folders (`client/src/features/<module>/`) or keep components, hooks, types, and i18n well-separated and focused. Avoid monolithic files (>400–500 LOC): extract pure calculations into `lib/` and split large pages/modals into subcomponents.
- **Keep routing & permissions in one place:** Avoid duplicating route/permission tables across multiple files, and never trigger navigation side effects (`location.replace`) synchronously inside React render bodies.
- **Use SPA navigation & error boundaries:** Prefer client-side routing with `React.lazy()` code splitting and a top-level `ErrorBoundary` so switching tabs preserves TanStack Query cache and a single widget crash cannot white-screen the app.

### Data fetching, forms & UI primitives
- **One HTTP client:** Route all API requests through `client/src/services/api-client.ts` (never duplicate `fetch` wrappers), always `encodeURIComponent(...)` dynamic path parameters, and handle `401` session expiration centrally.
- **Consistent TanStack Query conventions:** Define a query-key factory per module, import keys instead of hardcoding cross-module strings, avoid redundant prefix invalidations (`['x']` already invalidates `['x', 'y']`), and extract reusable hooks for shared behaviors (such as polling background job runs).
- **Forms & dialogs:** Prefer `react-hook-form` + Zod for non-trivial forms. Reset dialog form state by remounting via `key` (or `form.reset()`) rather than syncing props inside `useEffect`.
- **Standardize on Radix UI primitives:** Use shadcn components backed by `@radix-ui/react-*` in `client/src/components/ui/`. Do **not** add `@base-ui/react` or files under `client/@/`. Style with semantic Tailwind theme tokens (`bg-background`, `bg-popover`, `text-foreground`) instead of hardcoded `bg-white` or dark-mode CSS hacks.
- **Shared i18n & formatters:** Keep all user-facing copy bilingual (EN/PT) using shared language state and `client/src/i18n/` modules, and reuse shared currency/date formatters (`lib/format.ts`) rather than copy-pasting `Intl.NumberFormat` helpers per component.

---

## 5. Ops, Docker & Scripts (`scripts/`, `nginx/`, Dockerfiles)

- **Reproducible, type-checked images:** Use `npm ci` (not `npm install`) in Dockerfiles, run `npm run build` (`tsc -b && vite build`) in `client/Dockerfile`, keep `@types/*` and build/dev tools out of production `dependencies`, pin base image tags, and keep `.dockerignore` updated so local secret/credential files can never enter a build context.
- **Container stability on low-RAM hosts:** Configure container log rotation, healthchecks, `condition: service_healthy` dependencies, and memory limits in `docker-compose.prod.yml`. Run `prisma migrate deploy` before cutting over the app container.
- **Safe shell & Python scripts:**
  - Never pass secrets (`RESEND_API_KEY`, `TELEGRAM_BOT_TOKEN`, etc.) on CLI arguments where `ps aux` can read them—use stdin (`curl -K -`) or env vars in Python.
  - Use `mktemp` + `trap` cleanup instead of hardcoded `/tmp/...` paths, set `umask 077` / `chmod 600 .env` / `chmod 700 backups/`, and HTML-escape dynamic error text before emailing.
  - Wrap scheduled scripts with `flock` (no overlapping runs) and `timeout`, and keep cron logs rotated.
  - Keep Telegram bot auto-deploy output scrubbing comprehensive (redact env secrets, `postgresql://user:pass@` URIs, and `Bearer` tokens).
- **Backup hygiene:** Exclude ephemeral session rows (`--exclude-table-data=admin_sessions`) from database dumps, encrypt offsite backups, and register every new persistent table in `scripts/backup-db.sh` and the backup inventory docs.
