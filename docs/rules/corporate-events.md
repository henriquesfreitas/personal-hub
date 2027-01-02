# Corporate Events Monitor Rules

Module rules for automated and on-demand detection and approval of stock/FII/ETF corporate events. Also see [`general.md`](general.md) (requires `INVESTMENTS` permission; shared Gemini quota/fallback and notification rules) and [`investments.md`](investments.md) (order, target, ticker, and comment invariants).

## Monitored scope & event types

- Monitors active `STOCK` investments (including FIIs and ETFs) daily and on-demand.
- **Tracked event types**: `SPLIT` (*desdobramento*), `REVERSE_SPLIT` (*grupamento*), `BONUS` (*bonificação*), `INCORPORATION` (*fusão* / *incorporação*), `TICKER_CHANGE`, `VOTING` (material AGE/AGO/*consulta formal* agendas only), `MATERIAL_FACT` (high-impact *fato relevante* only), `SUBSCRIPTION` (*subscrição*), `SPIN_OFF` (*cisão*), `OPA_DELISTING`, `AMORTIZATION`, and `OTHER` high-impact structural events.
- **Importance filtering & exclusions**:
  - Routine cash dividends, JCP, monthly FII yield distributions, and purely procedural voting companion filings (*boletim de voto a distância*, voting tally maps, participation manuals, attendance sheets) are excluded deterministically.
  - Gemini AI analyzes the materiality (`importanceReason` + `isImportant`) of every unstructured filing, especially `VOTING` (AGE/AGO/*consulta formal*) and `MATERIAL_FACT`/`OTHER`: only major structural/patrimonial changes or high-impact votes (e.g., mergers/*fusão*, *incorporação*, *cisão*, splits/reverse splits/bonuses, ticker/share-class/B3-segment changes, subscriptions/new unit issuances, OPA/delisting/fund liquidation, capital reduction/amortization, FII manager/administrator/fee/investment-policy changes, control changes, judicial recovery) produce alerts.
  - Less important / routine votings (routine annual AGO account approvals, board/fiscal-council/auditor elections, management compensation/ILP, minor bureaucratic bylaw updates, generic assemblies without a material agenda) and routine market notices are suppressed (`isImportant = false`).
- **Investment eligibility**: an investment is monitored when `archivedAt === null`, `type === 'STOCK'`, and at least one of:
  - computed position `quantity > 0`,
  - planned buy `targetBuyQuantity > 0`, or
  - user explicitly enabled `monitorCorporateEvents` ("Follow corporate events") on a 0-quantity watchlist ticker.
- Enabling or disabling `monitorCorporateEvents` is only permitted on active `STOCK` investments.

## Ingestion, analysis & deduplication

- Combines four sources:
  1. Yahoo Finance splits
  2. B3 `GetListedSupplementCompany` (unwraps B3's double-encoded JSON responses, caches positive issuer `cvmCode` and `cnpj`, and resolves B3 `tradingName` in-memory for FNET fund lookup)
  3. CVM Dados Abertos IPE filings (for stocks with a cached `cvmCode` or `cnpj`)
  4. B3 Fundos.NET / FNET filings (for FIIs, Fiagros, and ETFs; strictly queries by cached `cnpjFundo` or an exact `idFundo` resolved via `listarFundos` from the B3 `tradingName`, sorted newest-first for active filings only, and skips unresolved funds instead of issuing unfiltered queries)
- Pipeline: deterministic pre-filtering → cross-source deduplication → best-effort SSRF-safe official filing document extraction → ticker-aware Gemini analysis (follows the shared Gemini quota/fallback policy in [`general.md`](general.md)) → same-ticker thematic grouping & incremental updates.
- **Official filing document enrichment & impact details**:
  - Before calling Gemini on new/pending unstructured CVM IPE or B3 FNET filings, the sync performs a best-effort, bounded, SSRF-safe download (`rad.cvm.gov.br`, `dados.cvm.gov.br`, `fnet.bmfbovespa.com.br`, `sistemaswebb3-listados.b3.com.br`; up to 15 unique documents per run, 4 MB cap, 5,000-char extracted excerpt) supporting PDF (including `FlateDecode` + `ToUnicode` CMap), ZIP-wrapped PDF/HTML, HTML/XML (with B3 FNET `baixarDocumento` fallback when `visualizarDocumento` serves only a viewer shell), and plain text.
  - Gemini uses the extracted document excerpt to write structured, investor-focused `summary` and `suggestedComment` details explaining concrete facts (entities, numbers, ratios, dates), what might change and shareholder/unitholder impacts (position quantity, average price, ticker, dilution, exchange ratio, withdrawal/preference rights, or confirming no dilution for internal subsidiary reorganizations), and practical next steps. When full text is unavailable (e.g. scanned PDF), the summary explicitly flags what is missing and what to verify in the source document instead of merely restating the filing title.
  - Every analyzed event also carries `actionSeverity` (`HIGH` | `MEDIUM` | `LOW`) and a concise one-sentence `actionSummary` inside `suggestedAction` (enforced deterministically so any suggested portfolio mutation — `applyOrder`, `adjustTargets`, or `renameTicker` — or critical event such as `OPA_DELISTING` / unapplied `SPLIT` / `REVERSE_SPLIT` / `BONUS` / `TICKER_CHANGE` is always `HIGH`, while an already-applied order within ±5 days without further mutations is capped at `MEDIUM`). The review card displays this callout directly beneath the summary in red (`HIGH`), amber (`MEDIUM`), or neutral (`LOW`), and banner ticker pills mark `HIGH`-severity tickers with a red dot.
  - Every analyzed event also carries `stockChangeLikelihood` (`LIKELY` | `POSSIBLE` | `UNLIKELY`) and a one-sentence `stockChangeSummary` inside `suggestedAction` (enforced deterministically as `LIKELY` for any suggested portfolio mutation or direct structural stock change such as `SPLIT`/`REVERSE_SPLIT`/`BONUS`/`TICKER_CHANGE`/`OPA_DELISTING`/`SPIN_OFF`/`AMORTIZATION`, with deterministic fallback for legacy rows and `KEYWORD_ONLY` items — e.g. `POSSIBLE` for unconfirmed incorporation/reorganization votes and `UNLIKELY` for internal wholly-owned subsidiary reorganizations or reserve capitalizations without bonus shares). The review card renders a dedicated **Stock change** (*Mudança na ação*) topic directly beneath the summary.
- **Same-ticker thematic grouping & incremental updates**:
  - Filings for the same ticker (`investmentId`) about the same corporate theme (e.g. launch, schedule change, pricing, and closing of a public share offering, or multiple filings for the same merger/subscription/OPA) are grouped into a single `CorporateEvent` via Gemini `themeKey` / `mergeIntoEventId` (with deterministic structural theme-key fallback when Gemini is unavailable) within a 60-day theme window.
  - Absorbed filing fingerprints are persisted in `sourceFingerprints` so re-syncs never recreate already-absorbed filings (including filings belonging to `APPROVED` or `DISMISSED` events).
  - Grouped events maintain a newest-first `updates` timeline showing only the incremental new developments (suppressing redundant companion filings with `hasNewUpdate = false`), refresh headline `title`/`summary`/`eventDate`/`sourceUrl` to the latest state, keep structured Yahoo/B3 numeric suggestions authoritative over unstructured follow-up filings, and reset `notifiedAt` only when a genuinely new material update is merged into an already-notified `PENDING` event.
  - Legacy ungrouped `PENDING` events on the same ticker (`themeKey === null`) are consolidated atomically during sync without re-notifying when all merged events were already notified.
- When `GEMINI_API_KEY` is unset or Gemini fails, structured Yahoo/B3 splits, reverse splits, and bonuses still produce exact `DETERMINISTIC` suggestions while unstructured CVM/FNET filings fall back to `KEYWORD_ONLY` classification (requiring explicit high-impact structural keywords for `VOTING`/`MATERIAL_FACT`/`OTHER` to set `isImportant = true`, excluding negated bonus phrases like *sem bonificação* and routine debenture/offering settlements like *liquidação da emissão de debêntures*) and record run limitations.
- Existing `PENDING` events still tagged `KEYWORD_ONLY` (including grouped events or filings older than the 14-day source lookback window) are automatically re-queued on subsequent sync runs with official document enrichment so Gemini can upgrade them to full AI analysis or auto-dismiss false-positive `KEYWORD_ONLY` alerts.
- **Duplicate-order guard**: before proposing a `SPLIT` or `BONUS` order, the analyzer checks existing orders on the investment within **±5 calendar days** of `eventDate` (within 1% factor tolerance for `SPLIT`, or any `BONUS` order in the window). When a match exists, the suggestion includes `alreadyAppliedOrderId` and warns the user to avoid accidental duplicate application.

## Approval, dismissal & lifecycle

- Approving a `PENDING` corporate event executes **atomically inside a single database transaction**:
  - Optionally creates a `SPLIT` (`price === 0`, `quantity = factor > 0`) or `BONUS` (`price > 0` required per Brazilian IRPF *custo atribuído*) order while enforcing chronological `SELL` integrity.
  - Optionally scales existing target prices (`targetBuyPrice / targetFactor`, `targetSellPrice / targetFactor`) and planned quantities (`targetBuyQuantity * targetFactor`, `targetSellQuantity * targetFactor`).
  - Optionally renames `Investment.ticker` in-place (preserving all historical orders and comments; rejected with `409 Conflict` if the target ticker already exists).
  - Optionally creates an investment `Comment`.
  - Marks the event `APPROVED` with `appliedAction`, `appliedOrderId`, `appliedCommentId`, and `resolvedAt`.
- Archived investments cannot be mutated via event approval.
- Events can be dismissed (`DISMISSED`) or reopened back to `PENDING`.
- Re-syncing never overwrites `APPROVED`/`DISMISSED` decisions or resets `notifiedAt`.

## Scheduled runs & notifications

- Runs daily at **12:30 UTC (09:30 `America/Sao_Paulo`)**.
- Follows the shared notification delivery rules in [`general.md`](general.md): automatic Telegram alerts (and Resend email fallback) fire **only** when there is at least one unnotified `PENDING` event that either suggests a portfolio adjustment (`applyOrder`, `adjustTargets`, or `renameTicker`) **or** has `actionSeverity === 'HIGH'` (serious risk / urgent investor action), or when a run ends in `PARTIAL` or `FAILED` status.
- Informational `LOW`/`MEDIUM` events without portfolio adjustments stay silent on automatic Telegram pushes and keep `notifiedAt = null` (they are not re-analyzed on subsequent runs once `actionSeverity` is recorded, and will trigger Telegram automatically if a follow-up filing upgrades them to `HIGH` or adds a portfolio mutation).
- Automatic Telegram alerts render a concise list prefixed with `🔴`, the ticker, compact action/severity tags (`[Ordem]`, `[Ordem BONUS]`, `[Alvos]`, `[Renomear]`, or `[Alerta grave]`), and why the event is important, directing the user to open the web app for full details, source links, and approval controls.
- Telegram `/show events` lists **all** `PENDING` events (sorted with `🔴` actionable/high-severity items first, followed by `🟡` attention items and neutral monitoring-only items).
- All `PENDING` corporate events (including `LOW`/`MEDIUM` informational alerts) remain visible in the web app banner, review dialog, and increment the **Investments** global navigation bar badge (see [`general.md`](general.md)) until approved or dismissed.
