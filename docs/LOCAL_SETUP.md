# Local Development Setup

This guide sets up Finance Manager on a developer machine with PostgreSQL in Docker and the API and client running locally. For a fresh Ubuntu VPS, use [Production VPS Setup](PRODUCTION_VPS_SETUP.md).

## Prerequisites

- [Docker Desktop](https://www.docker.com/products/docker-desktop/) (for PostgreSQL)
- [Node.js 24.22.1](https://nodejs.org/) (the repository pins this patched LTS release in `.nvmrc`; Node 22.23.4 or newer also meets the package engine requirement)
- [GitHub CLI (`gh`)](https://cli.github.com/) *(optional, recommended for PR-based delivery and watching CI checks: install via `winget install GitHub.cli` on Windows and run `gh auth login`)*
- **Windows users**: run all commands in **Command Prompt (cmd)**, not PowerShell. PowerShell may block npm scripts due to execution policy. Open cmd with `Win + R → cmd`.

## Set up the local development environment

### 1. Clone and install

```cmd
git clone <repo-url>
cd finance-manager

:: Install server dependencies
cd server
npm install

:: Install client dependencies (uses legacy-peer-deps via .npmrc — required for eslint-plugin-react)
cd ..\client
npm install
```

### 2. Configure environment variables

```cmd
:: Return from client/ to the project root
cd ..
copy .env.example server\.env
:: Edit server\.env if you need non-default DB credentials, GEMINI_API_KEY
:: for AI verification in the Concursos module, or optional SERPAPI_API_KEY / SCRAPER_API_KEY
:: fallback providers for the Promotions module (defaults to direct HTTP fetch)
```

### 3. Start PostgreSQL

This Compose file starts PostgreSQL for local development. Production uses a separate guide and Compose file. The port is published on `127.0.0.1` only, so the database is reachable from this machine (the API, Prisma, and tests) but not from other devices on the network.

```cmd
:: From the project root
docker compose -f docker-compose.dev.yml up -d
```

### 4. Run database migrations

```cmd
cd server
npx prisma migrate deploy
npx prisma generate
```

### 5. Start development servers

Return to the project root, then start the API and client together in one terminal:

```cmd
cd ..
npm run dev
```

The API runs at http://localhost:3000 and the Vite dev server at http://localhost:5173. Press Ctrl+C to stop both.

Open [http://localhost:5173](http://localhost:5173) in your browser.

## Running tests locally

With Docker PostgreSQL running (`docker compose -f docker-compose.dev.yml up -d`):

```cmd
:: Unit tests (client + server, no database required)
npm test

:: PostgreSQL integration tests (auto-creates/migrates finance_manager_test)
npm run test:integration

:: Playwright E2E tests (auto-creates/migrates/seeds finance_manager_test on ports 3001/5174)
npm run test:e2e

:: Production CSP header test (builds client and previews on port 4173)
npm --prefix client run test:csp
```

`npm run test:integration` and `npm run test:e2e` run through `scripts/with-test-db.mjs`, which automatically creates and migrates a dedicated `finance_manager_test` database on your local PostgreSQL container and uses isolated E2E ports (`3001` / `5174`). Your local `finance_manager` development data and running `npm run dev` servers are left untouched. To point tests at a custom test database, set `TEST_DATABASE_URL` (the database name must end with `_test` or `_e2e`).
