# Database Schema Overview

High-level map of the PostgreSQL data model managed by Prisma.

> **Source of truth**: [`server/prisma/schema.prisma`](../server/prisma/schema.prisma) is the sole authoritative definition for columns, types, constraints, indexes, and enums. This document tracks the entity relationships, module ownership, and non-obvious schema conventions—update it whenever models, relationships, or schema conventions change.

## Relationships

```mermaid
erDiagram
    TREASURY_PRODUCTS o|--o{ INVESTMENTS : "catalog product"
    INVESTMENTS ||--o{ ORDERS : has
    INVESTMENTS ||--o{ COMMENTS : has
    INVESTMENTS ||--o{ CORPORATE_EVENTS : tracks
    ADMIN_USERS ||--o{ ADMIN_SESSIONS : has
    ADMIN_USERS ||--o{ BUDGETS : owns
    BUDGETS ||--o{ BUDGET_ITEMS : contains
    CONCURSO_SEARCH_RUNS ||--o{ CONCURSO_SEARCH_SOURCE_LOGS : records
    PROMOTION_WATCHES ||--o{ PROMOTION_PRICE_CHECKS : records
    PROMOTION_WATCHES ||--o{ PROMOTION_COUPON_MATCHES : "matches coupons"
    CORPORATE_EVENT_CHECK_RUNS ||--o{ CORPORATE_EVENT_CHECK_SOURCE_LOGS : records
    STREAMING_SYNC_RUNS ||--o{ STREAMING_SYNC_SOURCE_LOGS : records
```

## Tables by module

| Module | Tables (`PrismaModel`) | Delete / ownership notes |
|---|---|---|
| **Auth & Permissions** | `admin_users` (`AdminUser`), `admin_sessions` (`AdminSession`) | Deleting an `AdminUser` cascades to `admin_sessions` and `budgets`. `admin_sessions` is ephemeral and intentionally excluded from backup change detection. |
| **Investments** | `treasury_products` (`TreasuryProduct`), `investments` (`Investment`), `orders` (`Order`), `comments` (`Comment`), `portfolio_comments` (`PortfolioComment`) | `orders` and `comments` restrict deletion of their parent `Investment`. Current positions are computed from `orders`, never stored separately. |
| **Corporate Events** | `corporate_events` (`CorporateEvent`), `corporate_event_check_runs` (`CorporateEventCheckRun`), `corporate_event_check_source_logs` (`CorporateEventCheckSourceLog`) | `corporate_events` restricts deletion of its parent `Investment`; `source_logs` cascade on run deletion. Deduplicated by `fingerprint` and grouped per ticker/theme via `themeKey`, `sourceFingerprints`, and `updates`. |
| **Bills Control** | `bills` (`Bill`), `bill_month_settlements` (`BillMonthSettlement`) | `bill_month_settlements` is keyed by `YYYY-MM` (`month` PK). |
| **Budgets** | `budgets` (`Budget`), `budget_items` (`BudgetItem`) | Deleting a `Budget` cascades at the DB level, but the server blocks deletion while items exist. |
| **Concursos** | `concursos` (`Concurso`), `concurso_search_runs` (`ConcursoSearchRun`), `concurso_search_source_logs` (`ConcursoSearchSourceLog`) | Deduplicated and grouped across portals/pages via `fingerprint`, `sourceFingerprints`, `canonicalKey`, and `sources` (JSON list of unique portal listings). `source_logs` cascade on run deletion. |
| **Promotions** | `promotion_watches` (`PromotionWatch`), `promotion_price_checks` (`PromotionPriceCheck`), `promotion_coupon_matches` (`PromotionCouponMatch`) | Price checks and coupon matches cascade on watch deletion. Coupon matches are unique on `(watchId, fingerprint)`. |
| **Streaming** | `streaming_titles` (`StreamingTitle`), `streaming_config` (`StreamingConfig`), `streaming_sync_runs` (`StreamingSyncRun`), `streaming_sync_source_logs` (`StreamingSyncSourceLog`) | `streaming_config` is a singleton row (`id = 'default'`) seeded by migration. `streaming_titles` deduplicates by `imdbId` then `justwatchId`. `source_logs` cascade on run deletion. |

*(The **News** module proxies and filters upstream RSS feeds on the fly and has no database tables.)*

## Schema conventions

- **Primary keys**: standard tables use UUID strings (`@default(uuid())`); exceptions are `bill_month_settlements.month` (`VARCHAR(7)`) and singleton `streaming_config.id` (`'default'`).
- **Monetary & quantity precision**: investment quantities, prices, and averages use `NUMERIC(18, 8)`; bills, budgets, and promotion prices use `NUMERIC(18, 2)`; `contractedRate` uses `NUMERIC(5, 2)`; IMDb ratings use `NUMERIC(3, 1)`.
- **Calendar dates vs. timestamps**: date-only fields (`orderDate`, `maturityDate`, `billDate`, `itemDate`, `registrationStart`, `registrationEnd`, `eventDate`) use PostgreSQL `DATE` (`@db.Date`); all other instants use `TIMESTAMP`.
- **Indexes & single-active-run locks**: foreign keys and hot filters (`admin_sessions.adminId`, `investments(archivedAt, type)`, `orders(investmentId, orderDate, createdAt)`, `comments(investmentId, createdAt)`, and `status` on run tables) are indexed. PostgreSQL partial unique indexes (`WHERE status = 'RUNNING'`) enforce at most one active run on `concurso_search_runs`, `corporate_event_check_runs`, and `streaming_sync_runs`.
- **Backup coverage**: every persistent table above (all tables except `admin_sessions`) must be included in `backup_tables` in [`scripts/backup-db.sh`](../scripts/backup-db.sh) and listed in [`README.md`](../README.md#backup-change-detection-inventory).
