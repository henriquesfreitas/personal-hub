# Instructions for AI contributors

## Before changing code

- Read this file, [`docs/rules/general.md`](docs/rules/general.md), [`docs/ENGINEERING_STANDARDS.md`](docs/ENGINEERING_STANDARDS.md) (when adding features, routes, scripts, or refactoring), and **only** the relevant module rule file(s) from the map below before changing business behavior. Skip unrelated module rule files unless your change crosses modules.
- Inspect the implementation and nearby tests before editing. Treat the code as the current behavior; if documentation disagrees, verify the intended behavior and update the stale documentation when appropriate.
- Keep changes focused on the user's request. Follow existing patterns in the affected area instead of introducing a new architecture or abstraction without a concrete need.
- Ask a question only when an ambiguity blocks a safe, correct implementation. Do not add approval gates to routine code changes.

## Business rules map

| Area / Module | Rule file | Notes |
|---|---|---|
| Cross-app (auth, sessions, permissions, shared Gemini/SSRF/notification policies) | [`docs/rules/general.md`](docs/rules/general.md) | Always read for any behavior change |
| Investments, orders, positions, portfolio values, comments | [`docs/rules/investments.md`](docs/rules/investments.md) | Core portfolio invariants |
| Corporate Events Monitor | [`docs/rules/corporate-events.md`](docs/rules/corporate-events.md) | Also read `investments.md` when touching approvals |
| Bills Control | [`docs/rules/bills.md`](docs/rules/bills.md) | Shared monthly expenses & settlement |
| Budgets | [`docs/rules/budgets.md`](docs/rules/budgets.md) | User-owned budgets & signed items |
| News feed | [`docs/rules/news.md`](docs/rules/news.md) | RSS proxy, rebranding & source filters |
| Concursos | [`docs/rules/concursos.md`](docs/rules/concursos.md) | IT public exams discovery & alerts |
| Promotions | [`docs/rules/promotions.md`](docs/rules/promotions.md) | Price watches, cooldown alerts & coupons |
| Streaming Catalog & IMDb Watchlist | [`docs/rules/streaming.md`](docs/rules/streaming.md) | HBO Max / Globoplay sync & watchlist |

## Project conventions

- This is a TypeScript React client and Express server. Both use strict TypeScript and Zod validation.
- Keep responsibilities clear: client pages compose screens, hooks coordinate server state, API services handle HTTP, and components primarily render UI. Follow local patterns; form schemas may stay beside the form when that is how the feature is structured.
- Validate untrusted input at the server boundary. Keep business rules enforced on the server even when the client also validates for usability.
- Use `unknown` and narrow values instead of `any`. Add explicit types at public boundaries when they improve clarity; avoid annotations that only restate obvious inference.
- Add code comments when they explain why a choice exists, not merely what the next line does.
- Keep local and VPS setup paths reproducible and in sync. When setup requirements or runtime configuration change, inspect and update the applicable local setup flow (`README.md`, `docs/LOCAL_SETUP.md`, `docker-compose.dev.yml`, and `scripts/dev.mjs`) and VPS setup/deploy scripts (`docs/PRODUCTION_VPS_SETUP.md`, `scripts/setup-vps.sh`, `scripts/setup-prod-config.sh`, `scripts/deploy.sh`, `scripts/install-prod-test-schedule.sh`, and the SSL installers). Preserve environment-specific settings and never put secrets in repository setup files.
- Preserve the existing English and Portuguese UI support when changing user-facing copy.
- Do not hand-edit generated shadcn primitives under `client/src/components/ui/`; update them through the project's shadcn tooling when needed.
- Preserve security boundaries and public-repo privacy: do not expose secrets, password hashes, or session tokens in client responses or logs. Never commit real secrets, production domains/URLs, VPS IPs, personal financial data/ledgers/one-off seed scripts, personal account IDs (e.g. IMDb user IDs), or real personal/third-party names or paths—always use `*.example.com` domains, placeholder IDs, environment variables, or DB config (see [`docs/ENGINEERING_STANDARDS.md`](docs/ENGINEERING_STANDARDS.md)). When changing routes, preserve authentication and permission checks.

## Documentation maintenance (existing & new modules)

Keep markdown documentation accurate and modular in the same change as code edits:

- **Changing an existing module**:
  - Update the module's file in `docs/rules/<module>.md` whenever business behavior, invariants, schedules, fallback rules, or UI defaults change.
  - Update [`docs/rules/general.md`](docs/rules/general.md) whenever cross-app rules change (permissions, auth/session behavior, shared Gemini quota/fallback, SSRF/anti-bot policy, or shared notification rules). Do not duplicate those shared rules inside individual module files—reference `general.md` instead.
  - Update [`docs/DATABASE_SCHEMA.md`](docs/DATABASE_SCHEMA.md) when adding/removing Prisma models, changing relationships, or changing non-obvious schema conventions (`server/prisma/schema.prisma` remains the source of truth for columns, types, indexes, and enums).
- **Creating a new module**:
  1. Create a dedicated rule file at `docs/rules/<module>.md` using concise subsections and bullets (domain invariants only; link to `general.md` for shared policies instead of repeating them).
  2. Add the new module to the **Business rules map** in `AGENTS.md` and the **Modules** list in [`README.md`](README.md).
  3. If the module adds a new `AppPermission` or cross-app behavior, document it in [`docs/rules/general.md`](docs/rules/general.md).
  4. If the module adds Prisma models, update [`docs/DATABASE_SCHEMA.md`](docs/DATABASE_SCHEMA.md) (ER diagram and module table summary).
  5. If the module stores persistent data, add its tables to `scripts/backup-db.sh` so inserts, updates, and deletions trigger a backup, and update the backup table inventory in [`README.md`](README.md) and [`docs/PRODUCTION_VPS_SETUP.md`](docs/PRODUCTION_VPS_SETUP.md).
  6. If the module adds scheduled jobs, environment variables, or Telegram bot commands, update [`docs/PRODUCTION_VPS_SETUP.md`](docs/PRODUCTION_VPS_SETUP.md) (and [`docs/LOCAL_SETUP.md`](docs/LOCAL_SETUP.md) if relevant).

## Tests, QA and checks

- For behavior changes, add or update focused tests where the project has test coverage for that area. Prefer tests for the changed behavior over arbitrary coverage targets.
- Keep `npm --prefix server run lint`, `npm --prefix client run lint`, builds, and affected tests clean (0 lint/type errors). Run the relevant checks when the user asks for verification or the task requires it. Report checks that were not run; do not claim they passed.
- **Implementation-phase verification (before `qa-review`):**
  - **Prisma schema or migration changes** (`server/prisma/schema.prisma` or `server/prisma/migrations/`): ensure local PostgreSQL is running (`docker compose -f docker-compose.dev.yml up -d`), create/apply the migration locally (`npm --prefix server run db:migrate` for new migrations, or `db:migrate:prod` + `db:generate`), and run `npm run test:integration` so migrations are verified against a real PostgreSQL instance.
  - **User-facing UI, routing, auth, or API contract changes:** verify the implemented flow in the running app by running the relevant Playwright E2E spec (e.g. `npm --prefix client run test:e2e -- e2e/<spec>.spec.ts` or `npm run test:e2e`), adding or updating an E2E spec when introducing a new user-facing feature.
  - **Isolated test database:** `npm run test:integration` and `npm run test:e2e` automatically run via `scripts/with-test-db.mjs`, which creates and migrates a dedicated `finance_manager_test` database on the local PostgreSQL container (and uses isolated E2E ports `3001` / `5174`), so local `finance_manager` dev data and running `npm run dev` servers are never modified. If local Docker PostgreSQL is unavailable, report that explicitly instead of skipping silently.
  - **Conditional checks:**
    - When changing `client/index.html`, `client/nginx.conf`, or external script/style/asset loading: run `npm --prefix client run test:csp`.
    - When changing `scripts/`: run the applicable script tests (`node --test scripts/test-qa-tools.mjs scripts/test-with-test-db.mjs`, `python -m unittest discover -s scripts -p "test_*.py"`, or `bash -n scripts/<file>.sh`).
- **After completing code modifications (and before committing/pushing)**:
  - Run `node scripts/qa-check.mjs --diff` (fast Sonar-style static checks for architecture boundaries, type safety, security hotspots, complexity/length smells, and public-repo privacy) and fix all `ERROR` blockers plus any newly introduced maintainability regressions.
  - For non-trivial code changes (new features, refactors, security/performance changes, or before committing/pushing), run the `qa-review` skill ([`.agents/skills/qa-review/SKILL.md`](.agents/skills/qa-review/SKILL.md)) so a fresh read-only subagent audits the diff against [`docs/ENGINEERING_STANDARDS.md`](docs/ENGINEERING_STANDARDS.md) and the affected `docs/rules/<module>.md` files, then sign off via `node scripts/qa-gate.mjs --mark-reviewed`.
  - [`.agents/hooks.json`](.agents/hooks.json) enforces protected `master` branch checks, Layer-1 static checks, and `qa-review` sign-off automatically via `PreToolUse` on `git commit` and `git push`.

## Git & Pull Request delivery workflow

`master` is protected. Never commit directly to `master` and never run `git push origin master`. Follow the `pr-delivery` skill ([`.agents/skills/pr-delivery/SKILL.md`](.agents/skills/pr-delivery/SKILL.md)) whenever shipping changes:

1. **Create a feature branch** from `origin/master` (e.g. `feat/<slug>`, `fix/<slug>`, `chore/<slug>`) before committing.
2. **Verify locally & pass `qa-review`**: run applicable lint/build/unit/integration/E2E/script checks, `node scripts/qa-check.mjs --diff`, the `qa-review` skill, and `node scripts/qa-gate.mjs --mark-reviewed`.
3. **Commit & push the feature branch** (`git push -u origin <branch>`).
4. **Open a Pull Request into `master`** (`gh pr create --base master --head <branch>`). If `gh` is not installed or authenticated, report the pushed branch and compare URL clearly instead of bypassing the PR flow.
5. **Watch GitHub Actions CI & fix failures automatically**: run `gh pr checks --watch`. If any required check (`server`, `client`, `ops-scripts`, `server-integration`, `e2e`) fails, inspect `gh run view <run-id> --log-failed`, fix the issue locally, re-run `qa-review` + `--mark-reviewed`, push to the same PR branch, and re-watch until all checks pass.
6. **Merge only when CI is green**: merge with `gh pr merge --squash --delete-branch` (when the user asked to push/merge/deploy) and sync local `master` (`git checkout master` + `git pull --ff-only origin master`). Production image publishing (`docker-images.yml`) and VPS auto-deploy are additionally gated on `ci.yml` passing on `master`.

## Sources of truth

- `docs/rules/general.md` and `docs/rules/<module>.md` contain domain behavior and business invariants only.
- `docs/ENGINEERING_STANDARDS.md` contains cross-app engineering patterns, security standards, and operational guidelines for new development and refactors.
- `server/prisma/schema.prisma` is the authoritative database schema; `docs/DATABASE_SCHEMA.md` summarizes entity relationships and schema conventions.
- For implementation details (routes, components, scripts), inspect the relevant code and `package.json` scripts rather than maintaining a second, potentially stale architecture inventory.
