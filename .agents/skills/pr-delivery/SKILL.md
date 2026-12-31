---
name: pr-delivery
description: >-
  Deliver changes safely via a feature branch, Pull Request into master,
  GitHub Actions CI verification (with automatic failure diagnosis and fix
  loop), and clean squash merge + local master sync. Use whenever committing,
  pushing, or shipping changes in this repository.
---

# Pull Request Delivery Workflow

`master` is a protected branch. Never commit directly to `master` and never run
`git push origin master`. All changes ship through a feature branch + Pull
Request that passes every required GitHub Actions CI check before merging.

## Procedure

### 1. Ensure you are on a feature branch off `origin/master`

If you are currently on `master`, create a descriptive branch first (uncommitted
working-tree edits move cleanly onto the new branch):

```powershell
git fetch origin master
git checkout -b <type>/<short-slug> origin/master
```

Use conventional branch prefixes: `feat/`, `fix/`, `refactor/`, `test/`, `chore/`,
or `docs/`.

If you already made uncommitted changes on `master` without switching first, run
`git checkout -b <type>/<short-slug>` (without `origin/master`) to keep your edits
and move them onto the new branch, then verify `git status` and rebase onto
`origin/master` if needed.

### 2. Complete local verification and `qa-review` sign-off

1. Run the implementation-phase verification required by `AGENTS.md` (lint,
   build, affected unit tests, plus Prisma migration + `npm run test:integration`,
   Playwright E2E / `test:csp`, or `scripts/` tests when applicable).
2. Run Layer-1 static QA:
   ```powershell
   node scripts/qa-check.mjs --diff
   ```
3. Run the `qa-review` skill (`.agents/skills/qa-review/SKILL.md`) so a fresh
   read-only `research` subagent audits the diff.
4. Once Layer-1 has 0 errors and `qa-review` returns `PASS`, record sign-off:
   ```powershell
   node scripts/qa-gate.mjs --mark-reviewed
   ```

### 3. Commit and push the feature branch

Stage only the intended files (never unrelated untracked local files), commit
with a conventional commit message, and push the branch:

```powershell
git add <files>
git commit -m "<type>(<scope>): <concise summary>"
git push -u origin <branch>
```

> Note: `.agents/hooks.json` (`scripts/qa-gate.mjs`) blocks commits on `master`,
> direct pushes to `master`, Layer-1 errors, and unsigned diffs automatically.

### 4. Open or update the Pull Request

Verify GitHub CLI (`gh`) is installed and authenticated:

```powershell
gh auth status
```

If `gh` is missing or not logged in, stop and tell the user the branch is pushed
along with the one-time setup commands (`winget install GitHub.cli` and
`gh auth login`) and the GitHub compare URL so they can open or enable `gh` PRs.

Otherwise, create the PR (or reuse an existing open PR for this branch):

```powershell
gh pr create --base master --head <branch> --title "<type>(<scope>): <concise summary>" --body "## Summary
- <bullet list of key changes>

## Verification
- <checks run locally + qa-review PASS>"
```

### 5. Watch GitHub Actions CI and self-heal on failure

Wait for all 5 required CI checks (`Server (lint, build, test)`, `Client (lint, build, test)`,
`Ops scripts & QA checks (Python, Bash, Node)`, `Server DB integration tests`,
and `Playwright E2E & CSP tests`) to complete:

```powershell
gh pr checks --watch
```

**If any check fails:**
1. Identify the failing workflow run and inspect the failed logs:
   ```powershell
   gh run list --branch <branch> --limit 5
   gh run view <run-id> --log-failed
   ```
2. Diagnose the root cause and fix the code/tests locally.
3. Re-run the affected local checks, `node scripts/qa-check.mjs --diff`,
   `qa-review`, and `node scripts/qa-gate.mjs --mark-reviewed`.
4. Commit the fix on the same feature branch and push (`git push`).
5. Run `gh pr checks --watch` again and repeat until every required check passes.
6. If a failure is caused by an external outage or missing repo secret/setting
   that cannot be fixed in code, stop and report the exact failing log and blocker
   to the user.

### 6. Merge the PR and sync local `master`

Once all required CI checks are green (and merging is within the user's request —
do not merge draft or unrequested work-in-progress):

```powershell
gh pr merge --squash --delete-branch
```

Then return to `master` and fast-forward it cleanly:

```powershell
git checkout master
git pull --ff-only origin master
```

After merging to `master`:
- GitHub Actions runs `ci.yml` on the merged `master` commit.
- Only after `ci.yml` succeeds does `docker-images.yml` build and publish multi-arch
  GHCR images (`sha-<commit>` and `latest`).
- The VPS auto-deploy bot waits for `ci.yml` to succeed on `origin/master` before
  pulling and deploying, leaving production untouched if CI ever fails.
