---
name: qa-review
description: >-
  Run a fresh-eyes QA and code review on the current git diff against
  docs/ENGINEERING_STANDARDS.md and affected docs/rules/<module>.md files.
  Use after completing code modifications, before committing or pushing, or
  when the PreToolUse QA gate requires sign-off.
---

# QA & Code Review Skill

Perform a structured, unbiased QA pass over the current workspace changes before
finalizing work or committing/pushing.

## Procedure

### 1. Run Layer-1 static checks first

Run the fast Sonar-style static analyzer on the current diff:

```powershell
node scripts/qa-check.mjs --diff
```

- Fix **every `ERROR`** (hard blocker) before proceeding.
- Inspect any **`WARN`** findings (file length > 500 LOC, high cyclomatic complexity,
  long functions, deep nesting, unresolved `TODO`/`FIXME` markers) and address any
  newly introduced maintainability regressions.
- Check **`INFO`** doc-sync reminders to see which `docs/rules/<module>.md` files
  may need updates.

### 2. Gather diff & relevant rule files

1. Inspect `git status --short` and `git diff` (include `git diff origin/master...HEAD`
   if reviewing unpushed commits).
2. Using the **Business rules map** in `AGENTS.md`, identify which rule file(s) apply
   to the changed modules (always include `docs/rules/general.md` and
   `docs/ENGINEERING_STANDARDS.md`).

### 3. Run a fresh-eyes review via a read-only `research` subagent

Delegate the semantic review to a fresh `research` subagent (role: `QA Code Reviewer`)
so the audit is free from confirmation bias from the conversation that wrote the code.

Give the subagent:
- The list of changed files and how to inspect the diff (`git diff`, `git diff --cached`,
  or `git diff origin/master...HEAD`).
- The exact paths to `docs/ENGINEERING_STANDARDS.md`, `docs/rules/general.md`, and the
  affected `docs/rules/<module>.md` files.
- A brief summary of the implementation-phase verification already executed (lint, build,
  unit tests, local Prisma migration / `test:integration`, Playwright E2E / `test:csp`,
  or script tests — explicitly noting anything skipped or blocked, e.g. Docker unavailable).
- This review checklist:
  1. **Security:** auth/RBAC guards, owner scoping, CSRF, SSRF (`lib/http-safe.ts`),
     bounded response reads, XSS (`safeHttpUrl`, `sanitizeCommentHtml`, `noopener`),
     LLM `systemInstruction` isolation, and public-repo privacy (no secrets, real domains,
     personal IDs, or workstation paths).
  2. **Performance & Reliability:** no full-table scans into Node memory for counts/facets,
     no unnecessary DB writes on GET requests, `db.$transaction(...)` for multi-step
     invariants, bounded concurrency / TTL caching for external APIs, debounced server
     searches with `AbortSignal`, no leaked timers/listeners.
  3. **Architecture & Reuse:** thin routes (no `prisma.*`), no cross-module sibling
     imports, reuse of `server/src/lib/*` and `client/src/lib/*`, EN/PT UI copy parity,
     and clean file/function decomposition.
  4. **Tests, Runtime Verification & Docs:**
     - Focused unit/route/UI tests cover changed behavior.
     - If `server/prisma/schema.prisma` changed: verify the migration SQL exists and follows
       `docs/ENGINEERING_STANDARDS.md`, `docs/DATABASE_SCHEMA.md` and `scripts/backup-db.sh`
       are updated when needed, and local Prisma migration + `npm run test:integration`
       were executed (flag missing verification as a Blocker or Warning).
     - If user-facing UI, routing, auth, or API contracts changed: verify affected Playwright
       E2E / live-app checks (and `test:csp` when touching HTML/Nginx/CSP) were run against
       the isolated test DB.
     - Relevant `docs/rules/<module>.md` or setup/ops docs are updated if behavior changed.

Require the subagent to reply with:
- **Verdict:** `PASS` or `FAIL`
- **Findings** grouped as `Blocker`, `Warning`, and `Nit` with exact `file:line` references.

### 4. Resolve blockers & record QA sign-off

- If the verdict is **`FAIL`** (any `Blocker` findings): fix every blocker, re-run the
  affected lint/build/test checks and `node scripts/qa-check.mjs --diff`, and confirm
  the fixes resolve all blockers.
- Once Layer-1 passes and the review verdict is **`PASS`**, sign off the exact current
  diff so the `.agents/hooks.json` commit/push gate allows committing and pushing:

```powershell
node scripts/qa-gate.mjs --mark-reviewed
```

> Note: If you modify any file after signing off, the diff digest changes and the
> commit/push gate will require a fresh review and `--mark-reviewed`.
