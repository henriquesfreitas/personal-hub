# Concursos Rules

Module rules for discovering, verifying, and tracking Brazilian IT public exams (*concursos públicos*). Also see [`general.md`](general.md) (requires `CONCURSOS` permission; shared Gemini quota/fallback and notification rules).

## Eligibility & exclusions

- Tracks **open** (`OPEN`) and **upcoming** (*previsto / autorizado*, `UPCOMING`) **permanent** (*efetivo* / non-temporary) higher-education Brazilian IT concursos that:
  - accept a **Sistemas de Informação** degree (including generic IT/computing degrees), AND
  - are located in **Santa Catarina**, explicitly allow **remote work / teletrabalho**, or are **Nacional** IT concursos whose agency/career offers (or historically offers) vacancies in **Santa Catarina** or allows (or usually offers) **home office / teletrabalho**.
- **Explicitly excluded** (for both `OPEN` and `UPCOMING`):
  - Temporary hiring: *temporário*, *Processo Seletivo Simplificado / PSS*, *ACT / Admissão em Caráter Temporário*, *tempo determinado*, *contratação emergencial*, *substituto*.
  - National concursos that neither historically offer vacancies in Santa Catarina nor usually offer home office.

## Scraping, AI verification & run logs

- Scrapes configured Brazilian concurso portals (PCI Concursos SC/Nacional/TI and Concursos no Brasil SC/Nacional, covering open and *previsto* listings), pre-filters and deduplicates candidates across portals, fetches candidate detail pages (strictly allowlisted to `pciconcursos.com.br` and `concursosnobrasil.com` with IP-pinned SSRF checks, manual redirect validation, and 2 MB bounded reads per [`general.md`](general.md)), and verifies eligibility with Gemini (follows the shared Gemini quota/fallback policy in [`general.md`](general.md), with 65 s fallback wait on `PerMinute` 429s).
- Every search run persists a `ConcursoSearchRun` and per-site `ConcursoSearchSourceLog` entries recording all checked sites, HTTP status, scraped/matched counts, detail page fetch counts, AI verification status/model, and any errors or limitations.

## Lifecycle, history & UI defaults

- Discovered concursos are retained in history after closing.
- An `OPEN` concurso automatically transitions to `CLOSED` once its `registrationEnd` date passes (`America/Sao_Paulo`), or after it disappears from active listings for **2 consecutive clean full runs** when no future deadline is known.
- Re-syncing always preserves user-curated fields (`isFavorite`, `isDismissed`, `notes`).
- The Concursos page defaults to showing both `OPEN` and `UPCOMING` concursos together (`status=ACTIVE`), while keeping separate tabs for Open, Upcoming, Closed, Favorites, Dismissed, and All.

## Scheduled runs & notifications

- Runs once per weekday: **Monday–Friday at 12:00 UTC (09:00 `America/Sao_Paulo`)**.
- Follows the shared notification delivery rules in [`general.md`](general.md) and sends Telegram alerts for:
  - newly found `OPEN` or `UPCOMING` concursos,
  - unnotified active non-dismissed items from prior manual runs or failed deliveries,
  - `UPCOMING` → `OPEN` status transitions, and
  - runs ending with errors or limitations (`PARTIAL` / `FAILED`).
- **In-app notifications & nav badge**: independently of Telegram delivery, newly discovered active (`OPEN`/`UPCOMING`) concursos and non-dismissed `UPCOMING` → `OPEN` transitions record `notificationAt` with `notificationSeenAt = null`. Unread active exams increment the **Public Exams** global navigation bar badge (see [`general.md`](general.md)), render a `"New"` card badge, and display a toast + persistent dismissible banner on `/concursos` until dismissed via `POST /api/concursos/notifications/dismiss`, dismissed individually (`isDismissed = true`), or closed (`status = CLOSED`).
