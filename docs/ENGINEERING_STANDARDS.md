# Engineering Standards & Security Guidelines

Technical patterns, shared utilities, privacy rules, and security standards enforced across the codebase (established in Phases 1–4). Follow these for all **new features**, **fixes**, and **refactors**.

> Domain behavior and business invariants live in [`docs/rules/general.md`](rules/general.md) and `docs/rules/<module>.md`. Database relationships live in [`docs/DATABASE_SCHEMA.md`](DATABASE_SCHEMA.md).

---

## 1. Repository Privacy & Sensitive Data (Public Repo Policy)

This repository is **public**. Never commit sensitive or personally identifying data to any tracked file (source, tests, migrations, scripts, or docs):

- **Secrets & credentials:** Never commit `.env*`, private keys (`*.key`, `*.pem`), API keys, tokens, password hashes of real accounts, or cloud provider notes (`oracleCloud.txt`). Keep ignore rules in `.gitignore` and `.dockerignore` intact.
- **Production infrastructure:** Never hardcode real production domains/URLs (use `*.example.com`, e.g. `finance.example.com`) or real VPS IP addresses (use `127.0.0.1` or RFC 5737 test ranges like `198.51.100.x` in tests).
- **Personal financial data & one-off import scripts:** Never commit personal portfolios, real order ledgers, real budgets, or one-off personal seed scripts. Production backups (`scripts/backup-db.sh` + `scripts/restore-db.sh`) are the source of truth for restoring production data onto a new VPS.
- **Personal IDs & PII:** Never hardcode real personal account URLs/IDs (e.g. IMDb user IDs—use env vars or placeholders like `https://www.imdb.com/user/ur0000000/watchlist/`), real third-party/vendor names, real personal emails, or local workstation paths (`C:\Users\...`).

---

## 2. Backend (`server/`)

### Module structure & boundaries
- **Keep a strict layered split** for every module:
  - `server/src/routes/<module>-routes.ts` — thin HTTP controllers only (request parsing, validation, response status/body). Do **not** put `prisma.*` queries, inline Zod schemas, DTO serializers, or domain transitions inside route handlers.
  - `server/src/services/<module>/` — domain services, external clients/scrapers, and module-local types (group multi-file modules in a subfolder rather than adding flat files to `server/src/services/`).
  - `server/src/validators/<module>-validator.ts` — Zod schemas (singular `*-validator.ts`).
- **No sibling cross-imports or layer inversion:** Never import from one feature folder into another (`corporate-events/` ↔ `concursos/`, etc.) and never import from `server/src/jobs/` inside `server/src/services/` or `routes/`. Put shared cross-cutting utilities in `server/src/lib/`.
- **Mount routers behind explicit permission prefixes:** Pair each router directly with its guard in `server/src/app.ts` (`app.use('/api/<resource>', requirePermission('<PERM>'), createRouter())`) instead of mounting routers generically at `/api`.

### Reusable `server/src/lib/` primitives (reuse—do not duplicate)
- **`lib/errors.ts` + `middleware/error-middleware.ts`:** Throw typed `AppError` subclasses (`BadRequestError`, `NotFoundError`, `ConflictError`, `ForbiddenError`, `UnprocessableEntityError`, etc.) and let Express 5 forward rejected `async` promises to `errorHandler`. Never string-match `err.message.includes(...)` in routes. `errorHandler` maps `AppError`, `ZodError`, Prisma (`P2025`/`P2002`/`P2003`), malformed JSON `SyntaxError` (400), and `PayloadTooLargeError` (413), and logs explicit safe fields (never raw `JSON.stringify({ err })`).
- **`lib/validation.ts`:** Use `parseOrThrow`, `parseUuidParam`, and `flattenZodErrors` to validate bodies, query params, and `:id` UUID path params with a uniform `400` payload. Use Zod v4 idioms (`z.uuid()`, `z.iso.date()`, `'custom'`) and do not duplicate the same schema check in both route and service.
- **`lib/http-safe.ts`:** Use `fetchWithSsrfRedirects` / `fetchWithSsrfProtection`, `assertSafePublicUrl`, `readBoundedText`, and `readBoundedBuffer` for external HTTP calls (IP-pinned `undici` dispatcher, `ipaddr.js` CIDR/IPv6 checks, ports `80`/`443`, `redirect: 'manual'`, `response.body?.cancel()` on 3xx hops, bounded body/JSON reads).
- **`lib/gemini-client.ts`:** Use `runGeminiBatches` (puts rules in `systemInstruction`, keeps untrusted data separate, enforces `PerMinute` 429 wait + `PerDay` fallback + `5xx` transient retry).
- **`lib/notifications.ts`:** Use `sendTelegramMessage`, `sendResendEmail`, `sendJobErrorEmail`, and `deliverWithTelegramFallback` (chunking, 15s timeouts, shared `escapeHtml`).
- **`lib/sync-run.ts`:** Use `recoverStaleRuns` and `reserveSingleActiveRun` (paired with PostgreSQL partial unique indexes `WHERE status = 'RUNNING'`).
- **`lib/cron-runner.ts`:** Use `runCronJob` and `isDirectExecution` in all `server/src/jobs/*.ts` entrypoints, creating and `$disconnect()`ing `PrismaClient` inside `main()` (never at module top level).
- **`lib/text.ts` & `lib/date.ts`:** Reuse `normalizeText`, `escapeHtml`, `toNumberOrNull`, `toIsoOrNull`, `formatCurrencyBrl`, `getTodaySaoPauloIso`, `isoDateToUtcMidnight`, and `isoDateToUtcNoon`.
- **`services/weighted-average-calculator.ts`:** Use the shared position and chronological SELL-integrity helper rather than duplicating position math.

### Async endpoints, reliability & performance
- **Use `202 Accepted` for slow external work:** Any endpoint that scrapes sites, runs paginated third-party loops, or calls Gemini (with potential 429 waits) should reserve a DB run and execute asynchronously instead of risking Nginx proxy timeouts.
- **Bound concurrency, caches & shutdown:** Never run unbounded `Promise.all` across external fetches; enforce bounded concurrency, `AbortSignal.timeout(...)`, LRU/TTL cache caps with in-flight request coalescing (as in `yahoo-finance-quote-service.ts`), and keep `SIGTERM`/`SIGINT` graceful shutdown intact in `server/src/index.ts`.

---

## 3. Database & Concurrency (`server/prisma/`)

- **Transactions for multi-step mutations:** Wrap multi-record invariants (e.g. order validation + target updates, bill mutations + settlement resets) in `prisma.$transaction(...)`. Never mutate first and issue a manual compensating rollback on failure.
- **Database-enforced concurrency locks:** Enforce single-active-run locks with a PostgreSQL partial unique index (`WHERE status = 'RUNNING'`) and catch `P2002`—never rely on process-local booleans or non-transactional `findFirst` → `create` checks.
- **Index foreign keys and hot query paths:** Add indexes on queried FKs and common filter columns (`status` on run tables, `archivedAt`, etc.). Do not add redundant `@@index` on `@unique` columns.
- **Real foreign keys & DB-side aggregation:** Prefer real FK relations with explicit `onDelete` rules over untyped string IDs. Compute counts/facets in SQL/Prisma (`count`/`groupBy`) and paginate growing lists rather than loading full tables into Node memory.
- **Migrations:** Never put personal data/IDs in `schema.prisma` defaults or new migrations.

---

## 4. Security Checklist

### Authentication, sessions & headers
- **Session storage:** Store only `SHA-256(token)` in `admin_sessions` (raw token stays in the `httpOnly`, `Secure`, `SameSite=Strict` cookie). Keep 24h sliding-window DB write throttling and expired-session pruning.
- **Brute-force & timing protection:** Always execute `bcrypt.compare` (using the dummy cost-12 hash when the user does not exist) and throttle login attempts by **both IP and username** with bounded map eviction and clean post-lockout reset (`lib/rate-limiter.ts`).
- **Headers & body limits:** Keep `helmet` enabled in `server/src/app.ts`, apply `Cache-Control: no-store` **before** `/api/auth` and all authenticated `/api/*` routes, attach elevated route-specific `express.json({ limit })` parsers **after** `authMiddleware` and `requirePermission(...)`, and gate test-only routes behind an explicit allowlist (`NODE_ENV === 'test' && ALLOW_TEST_RESET === 'true'` **and** a dedicated `*_test`/`*_e2e` database via `lib/test-db-guard.ts`).

### SSRF, outbound HTTP & archives
- Always route untrusted/external page fetches through `lib/http-safe.ts` (`fetchWithSsrfRedirects`, IP-pinned dispatcher, `ipaddr.js` global-unicast check, ports `80`/`443` only, `https:` preferred).
- Restrict third-party scraped detail fetches to explicit portal domain allowlists (e.g. Concursos portals).
- Bound every response body/JSON read and use async decompression with explicit `maxOutputLength` for archives (e.g. CVM ZIPs).

### Public endpoints, Nginx & LLM safety
- **Public proxy endpoints (e.g. `/news/feed`):** Require short-TTL caching with in-flight coalescing, bounded upstream reads, HTTPS upstream, configured canonical origin (never raw `req.get('host')`), and Nginx `limit_req`.
- **Nginx rules:** Use explicit `server_name <domain>` + `default_server` drop blocks (`444` / `ssl_reject_handshake on`), validate `$DOMAIN` before `sed` substitution in SSL scripts, set `X-Frame-Options: DENY` (matching CSP `frame-ancestors 'none'`), `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, and `Permissions-Policy: camera=(), microphone=(), geolocation=()` (with `proxy_hide_header` on the TLS edge proxy so upstream `client`/`server` copies are not duplicated or conflicting), omit deprecated `X-XSS-Protection`, and **re-declare all security `add_header` directives inside any `location` block that sets `add_header`** (such as static asset `Cache-Control`).
- **LLM / Gemini prompt safety:** Keep instructions in `systemInstruction`, treat scraped HTML/filings/coupons strictly as untrusted data, keep deterministic structured source values authoritative over LLM guesses, and validate LLM-returned URLs strictly before persisting or alerting.

### Client-side XSS & redirects
- Validate login/guard redirect targets exclusively via `client/src/lib/safe-return-to.ts` (`getSafeReturnTo`).
- Validate every external DB-sourced URL bound to `href` or remote `img src` via `client/src/lib/safe-url.ts` (`safeHttpUrl`), always pair `target="_blank"` with `rel="noopener noreferrer"`, and pass rich comment HTML through `client/src/lib/sanitize-comment-html.ts` (avoid catastrophic-backtracking regexes).

---

## 5. Frontend (`client/`)

### Structure, routing & state
- **Keep pages thin and decompose large views:** Place complex feature subcomponents under `client/src/features/<module>/` and pure domain calculations under `client/src/lib/` (e.g. `bills-settlement.ts`, `portfolio-allocation.ts`, `fii-sales.ts`). Avoid files >400–500 LOC.
- **Single route manifest & SPA navigation:** Register every route and its required permission once in `client/src/routes/manifest.tsx` with `React.lazy()`. Use `react-router` `<Link>` / `<Navigate>` (never raw internal `<a href>` full reloads or render-time `location.replace` side effects), wrapped in `<ErrorBoundary>`.
- **Single HTTP client & centralized React Query:** Route all requests through `client/src/services/api-client.ts` (global 401 handler, `encodeURIComponent` on dynamic params), define keys in `client/src/hooks/query-keys.ts` (never hardcode cross-module key arrays or over-invalidate broad prefixes), and reuse `client/src/hooks/usePollingJobRuns.ts` for background run polling.

### UI primitives, forms, i18n & formatters
- **Standardize on Radix UI primitives:** Use components in `client/src/components/ui/` (`alert-dialog`, `badge`, `button`, `checkbox`, `dialog`, `input`, `label`, `native-select`, `sheet`, `table`, `textarea`) and shared composites (`ConfirmDialog.tsx`, `SyncRunLogsView.tsx`). Do **not** add `@base-ui/react` or `client/@/`, do not import `@radix-ui/*` directly outside `components/ui/`, and style with semantic Tailwind theme tokens (`bg-background`, `bg-popover`, `text-foreground`) instead of hardcoded `bg-white` or dark-mode CSS hacks.
- **Forms & dialogs:** Prefer `react-hook-form` + Zod for non-trivial forms. Reset dialog state via React `key` remounting or `form.reset()` instead of prop-syncing `useEffect`s.
- **Shared language & formatting:** Read/update language via `useLanguage()` (`contexts/language-context.tsx`), keep EN/PT copy in `client/src/i18n/`, and use `client/src/lib/format.ts` (`formatCurrency`, `formatDate`, `formatDateOnly`, `formatDateTime`, `formatDuration`, etc.) instead of ad-hoc `Intl.NumberFormat` / `toLocaleDateString` helpers.

---

## 6. Quality Gates, Docker & Ops (`scripts/`, `nginx/`, Dockerfiles)

- **Zero-error lint, typecheck, QA & tests:** Keep `npm --prefix server run lint`, `npm --prefix client run lint`, `npm --prefix server run build`, `npm --prefix client run build`, `node scripts/qa-check.mjs --all`, and `npm test` passing cleanly with 0 errors. `npm run test:integration` and `npm run test:e2e` use `scripts/with-test-db.mjs` to auto-provision and migrate an isolated `*_test` database (and isolated E2E ports `3001`/`5174`) so local dev data is never modified. For AGY workflows, [`.agents/skills/qa-review/SKILL.md`](../.agents/skills/qa-review/SKILL.md) and [`.agents/hooks.json`](../.agents/hooks.json) (`scripts/qa-gate.mjs`) enforce static checks + fresh-eyes review sign-off on `git commit` and `git push`.
- **Reproducible, type-checked images:** Use `npm ci` in Dockerfiles, run `npm run build` (`tsc -b && vite build`) in `client/Dockerfile`, keep `@types/*` out of production `dependencies`, pin base tags where practical, and keep `.dockerignore` updated against local secret files.
- **Container & backup resilience:** Maintain log rotation, `mem_limit`, `pids_limit`, `security_opt: [no-new-privileges:true]`, `cap_drop: [ALL]` (with minimal `cap_add` only where required), `read_only: true` + bounded `tmpfs` where compatible (`server`, `client`, `nginx`), `NODE_OPTIONS=--max-old-space-size=256` on `server`, SSD/512 MB PostgreSQL flags, healthchecks, and `condition: service_healthy` in `docker-compose.prod.yml`. Avoid `chown -R` over `node_modules` in final Docker layers (rely on world-readable files + `read_only: true` + non-root `USER`). Run `prisma migrate deploy` before cutting over `server`. Keep CI tests in `.github/workflows/ci.yml` rather than running heavy `test-runner` builds on 1 GB RAM VPS tiers.
- **Safe shell & Python scripts:**
  - Never pass secrets (`RESEND_API_KEY`, `TELEGRAM_BOT_TOKEN`, etc.) on CLI arguments (`ps aux`)—use `curl -K` temp config or env vars in Python.
  - Use `mktemp` + `trap` cleanup, `umask 077` / `chmod 600 .env` / `chmod 700 backups/`, `html_escape` for email bodies, `flock` overlap locking, and `timeout` / `curl --connect-timeout --max-time` in scheduled scripts.
  - Exclude ephemeral sessions (`--exclude-table-data=admin_sessions`) from `pg_dump`, support encrypted offsite backups (`age` / `rclone crypt`), register every new persistent table in `scripts/backup-db.sh` and backup docs, and keep `scripts/telegram-update-bot.py` output redaction and `/show` commands in sync with scheduled jobs.
