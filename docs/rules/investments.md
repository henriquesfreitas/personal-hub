# Investments Rules

Module rules for Investments, Orders & positions, Portfolio values, and Comments. Also see [`general.md`](general.md) (requires `INVESTMENTS` permission) and [`corporate-events.md`](corporate-events.md) (corporate event approvals can create orders/comments, scale targets, and rename tickers).

## Asset types & classification

- An investment is a `STOCK`, `TREASURY`, or `FIXED_INCOME` asset:
  - `STOCK`: tickers are stored uppercase and unique. Fixed-income ETFs (`ETF Renda Fixa`, e.g. `GPCA11`, `LFTB11`, `IMAB11`) are stored as `STOCK` with sector `Renda Fixa — ETF` so they keep live market quotes, daily variation, price charts, and target alerts while grouping under `Renda Fixa` in portfolio allocation.
  - `TREASURY`: references a catalog entry (`TreasuryProduct`, not hardcoded options); its slug is used as its unique ticker and its sector is `Renda Fixa — Tesouro`.
  - `FIXED_INCOME`: tracks private fixed-income titles (`CDB`, `LCI`, `LCA`, or `DEBENTURE`) with a human-readable `displayName`, an explicit or slug-derived unique uppercase ticker, and an automatic `Renda Fixa — CDB` / `LCI` / `LCA` / `Debênture` sector.
- Stock sectors must come from the server's `INVESTMENT_SECTORS` list; the client list is for display and must stay aligned with the server.
- FIIs use `FIIs — Tijolo`, `FIIs — Papel`, or `FIIs — Misto` based on primary strategy (`Misto` when property and credit strategies are both material). New stock records cannot use the legacy generic `FIIs` or `Renda Fixa` labels; those remain available only for legacy records and sector edits.

## Archiving & user targets

- Active investments can be archived and later restored. Archived investments remain visible in the archive, cannot receive new, edited, or deleted orders, and archived stocks do not fetch live quotes.
- Optional user-entered fields: `targetBuyPrice`, `targetSellPrice`, `targetBuyQuantity`, `targetSellQuantity`, `currentValue` (manual), and `recommendation`.
  - Prices and quantities must be positive when set and can be cleared.
  - `recommendation` is an integer from `1` through `5`, or unset.
- A `BUY` order reduces `targetBuyQuantity` by the order quantity, down to zero. A `SELL` order reduces `targetSellQuantity` by the order quantity, down to zero. Other order types do not consume planned quantities.
- Buy and sell target prices are user-defined thresholds: a sell target is reached when `currentPrice >= targetSellPrice`; a buy target is reached when `currentPrice <= targetBuyPrice`.

## Orders & positions

- **Single source of truth**: order history is the sole source of truth for position quantity and weighted average price (*preço médio*). Current position is computed chronologically by `orderDate`, with `createdAt` breaking same-day ties. Never store a second authoritative position.
- **Order type math** (rounded to 8 decimal places):
  - `BUY` and `BONUS`: add quantity and apply the order price in the weighted-average formula.
  - `SELL`: reduces quantity and keeps the weighted average price unchanged.
  - `SPLIT`: multiplies quantity by its factor and divides average price by that factor, preserving total cost.
- **Zero reset**: when a position reaches zero, its average price resets to zero; a subsequent `BUY` starts a new average at that order's price.
- **Non-negative invariant**: a `SELL` cannot exceed available quantity at that point in order history. Creating, editing, or deleting any order must not produce a negative position at any point. Orders on archived investments cannot be mutated.
- **Realized P&L snapshot**: a `SELL` records `averagePriceAtSell` as a snapshot of the weighted average at creation. A caller-supplied value may override the computed snapshot, and users may edit it later. Older `SELL` orders may lack a snapshot; `BUY`, `BONUS`, and `SPLIT` do not use this field.
  - Recorded `SELL` invested amount = `quantity × averagePriceAtSell`.
  - Realized profit/loss = sale proceeds − invested amount. When the snapshot is absent, these derived values are unavailable.
- **Fixed-income & tranche fields**:
  - `contractedRate` (optional, up to `999.99%`) is purchase-time metadata for treasury and fixed-income orders and is not used in the stock-style weighted average.
  - Orders may store an optional uppercase `code` (e.g., B3 contract code like `CDB52675207` or `PETR17`, max 50 chars) and optional `maturityDate` (`YYYY-MM-DD`) per tranche.
  - Grouped `CDB`, `LCI`, and `LCA` rows use **principal-based orders**: `BUY` stores `quantity = principal (R$)` and `price = 1`; `SELL` stores `quantity = redeemedPrincipal` and `price = receivedAmount / redeemedPrincipal`. This preserves exact remaining invested principal and exact realized P&L when tranches mature out of a grouped row.
  - `DEBENTURE`, `TREASURY`, and `STOCK` (including `ETF Renda Fixa`) use standard `quantity × unitPrice`.
- **Future order dates**: allowed (e.g. scheduled corporate redemptions), but the UI alerts the user and asks for confirmation before creating or updating an order dated after today.

## Portfolio values & allocation

- **Invested amount** = `positionQuantity × weightedAveragePrice`.
- **Current value**:
  - `STOCK` (live market quotes) and `TREASURY` / `DEBENTURE` (manual unit `currentValue`): `positionQuantity × currentUnitPrice`.
  - Grouped `CDB`, `LCI`, and `LCA`: the manually entered `currentValue` represents the total current value of the position directly (or `0` when position quantity is zero).
- **Allocation grouping**: groups `TREASURY`, `FIXED_INCOME`, and any `Renda Fixa` / `Renda Fixa — *` sector (including `Renda Fixa — ETF`) under `Renda Fixa`, with sector drill-down breaking out each sub-sector separately.
- **Unavailable prices & graceful degradation**:
  - Market quote failures must never hide an otherwise valid investment; show quote-dependent values as unavailable.
  - If a required current price is unavailable, current value, profit/loss, and variation are unavailable (never treated as zero). Variation is unavailable when invested amount is zero.
  - Portfolio weight uses current values when available; if an asset lacks a current value, that asset falls back to its invested amount so portfolio weights can still be calculated.
- **Allocation projection**: applies planned buys and sells at the latest available price, caps planned sells at the current position, and excludes sale proceeds from the allocation. Planned transactions lacking a current price are omitted and mark the projection as partial.

## Comments

- Investment comments belong to one investment and are listed newest first. Updating or deleting an investment comment must verify it belongs to the investment in the request.
- Portfolio plan comments are shared across users with `INVESTMENTS` permission and are listed newest first.
- Both comment types must be `1–10000` characters long.
