# Finance Manager

A personal finance and productivity web application built with React, Express, TypeScript, and PostgreSQL.

## Modules

- **Investments** — Brazilian stocks, FIIs, ETFs, Tesouro Direto, and private fixed income (`CDB`, `LCI`, `LCA`, `Debênture`), order history with weighted average price, live Yahoo Finance quotes, allocation projections, targets, and comments.
- **Corporate Events Monitor** — Automated detection and atomic approval of splits, reverse splits, bonuses, ticker changes, and material filings across Yahoo Finance, B3, CVM, and Fundos.NET.
- **Bills Control** — Shared monthly expense tracking and settlement calculation.
- **Budgets** — User-owned budgets with signed monetary items and admin cross-user views.
- **News Feed** — Filtered, rebranded RSS proxy for InfoMoney, Tecnoblog, and TudoCelular.
- **IT Concursos** — Automated discovery, Gemini eligibility verification, and Telegram alerts for Brazilian IT public exams.
- **Promotions** — Product price tracking, smart cooldown alerts, and Gemini-evaluated coupon matching.
- **Streaming Catalog & IMDb Watchlist** — Subscription catalog tracking for HBO Max and Globoplay (BR) with IMDb Watchlist matching and CSV import.

## Tech Stack

| Layer | Technology |
|-------|-----------|
| Frontend | React 19 + Vite 8 |
| UI Components | shadcn/ui + Tailwind CSS v4 |
| Data Fetching | TanStack Query v5 |
| Forms | React Hook Form + Zod |
| Backend | Express 5 + TypeScript |
| ORM | Prisma 7 |
| Database | PostgreSQL 16 (Docker) |
| Market Data | yahoo-finance2 (no API key required) |
| Unit Testing | Vitest |
| E2E Testing | Playwright |

## Installation & Setup

Keep local and production environment files separate: `server/.env` for local development and the project root `.env` on the VPS.

### Local development

Prerequisites: [Docker Desktop](https://www.docker.com/products/docker-desktop/) and Node.js `24.22.1` (pinned in `.nvmrc`; `>= 22.23.4` supported).

```bash
git clone <repo-url>
cd finance-manager

# Install dependencies
npm --prefix server install
npm --prefix client install

# Configure local environment and start PostgreSQL
cp .env.example server/.env
docker compose -f docker-compose.dev.yml up -d

# Apply migrations and generate Prisma client
npm --prefix server run db:migrate:prod
npm --prefix server run db:generate

# Start API (http://localhost:3000) and client (http://localhost:5173)
npm run dev
```

See [Local Development Setup](docs/LOCAL_SETUP.md) for Windows (`cmd`) notes and optional environment variables.

### Production VPS (Ubuntu / Debian, `x86_64` or `arm64`)

```bash
# 1. On a fresh VPS (with ports 22, 80, 443 open), clone and harden the host once:
sudo apt update && sudo apt install -y git
git clone <repo-url> ~/finance-manager
cd ~/finance-manager
sudo bash scripts/setup-vps.sh

# 2. Log out and back in so Docker group access takes effect, then configure secrets:
cd ~/finance-manager
cp .env.production.example .env && chmod 600 .env
nano .env
rclone config   # configure the 'r2' remote for Cloudflare R2 backups/restores

# 3. Run the guided bootstrap (fresh install OR R2 migration, SSL, cron, Telegram bot, verify):
bash scripts/bootstrap-vps.sh
```

See [Production VPS Setup](docs/PRODUCTION_VPS_SETUP.md) for the manual step-by-step commands, database restore (`scripts/restore-db.sh`), verification (`scripts/verify-prod.sh`), scheduled jobs, Telegram auto-deploy bot, and the zero-conflict VPS-to-VPS cutover procedure.

## Documentation

- **Local setup**: [Local Development Setup](docs/LOCAL_SETUP.md) (`docker-compose.dev.yml`, `server/.env`)
- **Production VPS setup**: [Production VPS Setup](docs/PRODUCTION_VPS_SETUP.md) (`docker-compose.prod.yml`, root `.env`)
- **Business rules**: [General Rules](docs/rules/general.md) and per-module rules under `docs/rules/` (see the module map in [AGENTS.md](AGENTS.md))
- **Engineering & security standards**: [Engineering Standards & Security Guidelines](docs/ENGINEERING_STANDARDS.md)
- **Data model**: [Database Schema Overview](docs/DATABASE_SCHEMA.md) and [`server/prisma/schema.prisma`](server/prisma/schema.prisma)
- **AI contributor guide & workflow**: [AGENTS.md](AGENTS.md) and [FEATURE_WORKFLOW.md](FEATURE_WORKFLOW.md)

For routes and UI screens, inspect `server/src/routes/` and `client/src/pages/` directly.

## Available Scripts

From the project root, `npm test` runs the client and server unit test suites, and `npm run dev` starts both API and client dev servers together. The server authentication integration test uses PostgreSQL and is kept separate; start the development database with `docker compose -f docker-compose.dev.yml up -d`, then run `npm run test:integration` when you want to include it.

### Server (`server/`)

| Command | Description |
|---------|-------------|
| `npm run dev` | Start Express server with hot reload (tsx watch) |
| `npm run build` | Compile TypeScript to `dist/` |
| `npm start` | Run compiled server |
| `npm test` | Run unit tests (Vitest) |
| `npm run test:integration` | Run PostgreSQL-backed authentication integration tests (requires the development database) |
| `npm run test:coverage` | Run tests with coverage report |
| `npm run lint` | Run ESLint |
| `npm run db:migrate` | Create and apply a new migration |
| `npm run db:migrate:prod` | Apply existing migrations (production) |
| `npm run db:studio` | Open Prisma Studio |
| `npm run db:reset` | Delete all investments (dev/test only) |

### Client (`client/`)

| Command | Description |
|---------|-------------|
| `npm run dev` | Start Vite dev server |
| `npm run build` | Build for production |
| `npm test` | Run unit tests (Vitest) |
| `npm run test:coverage` | Run tests with coverage report |
| `npm run test:e2e` | Run Playwright E2E tests |
| `npm run lint` | Run ESLint |

> **E2E tests require both the API server and Vite dev server to be running.**

## Data Model

See [`docs/DATABASE_SCHEMA.md`](docs/DATABASE_SCHEMA.md) for the entity-relationship overview and [`server/prisma/schema.prisma`](server/prisma/schema.prisma) for exact columns, types, indexes, and enums.

### Backup Change-Detection Inventory

`scripts/backup-db.sh` dumps the full PostgreSQL database to Cloudflare R2 whenever any row is inserted, updated, or deleted in: `investments`, `orders`, `comments`, `portfolio_comments`, `treasury_products`, `admin_users`, `budgets`, `budget_items`, `bills`, `bill_month_settlements`, `concursos`, `concurso_search_runs`, `concurso_search_source_logs`, `promotion_watches`, `promotion_price_checks`, `promotion_coupon_matches`, `corporate_events`, `corporate_event_check_runs`, `corporate_event_check_source_logs`, `streaming_titles`, `streaming_config`, `streaming_sync_runs`, and `streaming_sync_source_logs`.

## Troubleshooting

**"Can't reach database server"** — Make sure Docker is running and `docker compose -f docker-compose.dev.yml up -d` was executed from the project root.

**Yahoo Finance shows N/A** — The `yahoo-finance2` package is unofficial and may be rate-limited or blocked. The app degrades gracefully: stored fields still display, calculated fields show N/A.

**Port already in use** — Change `PORT` in `server/.env` (default: 3000) or `VITE_API_BASE_URL` in `client/.env` (default: `http://localhost:3000`).
