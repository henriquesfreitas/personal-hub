# Corporate Events Monitor Rules

Module rules for automated and on-demand detection and approval of stock/FII/ETF corporate events. Also see [`general.md`](general.md) (requires `INVESTMENTS` permission; shared Gemini quota/fallback and notification rules) and [`investments.md`](investments.md) (order, target, ticker, and comment invariants).

## Monitored scope & event types

- Monitors active `STOCK` investments (including FIIs and ETFs) daily and on-demand.
- **Tracked event types**: `SPLIT` (*desdobramento*), `REVERSE_SPLIT` (*grupamento*), `BONUS` (*bonificação*), `INCORPORATION`, `TICKER_CHANGE`, `VOTING` (AGE/AGO/*consulta formal*), `MATERIAL_FACT` (*fato relevante*), `SUBSCRIPTION` (*subscrição*), `SPIN_OFF` (*cisão*), `OPA_DELISTING`, `AMORTIZATION`, and `OTHER` material events.
- **Excluded**: routine cash dividends, JCP, and monthly FII yield distributions are explicitly excluded.
- **Investment eligibility**: an investment is monitored when `archivedAt === null`, `type === 'STOCK'`, and at least one of:
  - computed position `quantity > 0`,
  - planned buy `targetBuyQuantity > 0`, or
  - user explicitly enabled `monitorCorporateEvents` ("Follow corporate events") on a 0-quantity watchlist ticker.
- Enabling or disabling `monitorCorporateEvents` is only permitted on active `STOCK` investments.

## Ingestion, analysis & deduplication

- Combines four sources:
  1. Yahoo Finance splits
  2. B3 `GetListedSupplementCompany` (also caches issuer `cvmCode` and `cnpj`)
  3. CVM Dados Abertos IPE filings (for stocks)
  4. B3 Fundos.NET / FNET filings (for FIIs and ETFs)
- Pipeline: deterministic pre-filtering → cross-source deduplication → Gemini analysis (follows the shared Gemini quota/fallback policy in [`general.md`](general.md)).
- When `GEMINI_API_KEY` is unset or Gemini fails, structured Yahoo/B3 splits, reverse splits, and bonuses still produce exact `DETERMINISTIC` suggestions while unstructured CVM/FNET filings fall back to `KEYWORD_ONLY` classification and record run limitations.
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
- Follows the shared notification delivery rules in [`general.md`](general.md): notifies only when unnotified `PENDING` events exist or when a run ends in `PARTIAL` or `FAILED` status.
