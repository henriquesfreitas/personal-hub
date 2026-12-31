#!/usr/bin/env node
/**
 * Layer 3 AGY PreToolUse QA gate for `git commit` and `git push`.
 *
 * Also exposes CLI helpers:
 *   node scripts/qa-gate.mjs --mark-reviewed   # Verify Layer 1 + sign off current diff
 *   node scripts/qa-gate.mjs --status          # Inspect current diff vs recorded sign-off
 *
 * When invoked by `.agents/hooks.json` (PreToolUse on `run_command`), reads
 * camelCase JSON from stdin and emits strict protojson on stdout:
 *   {}                                         # Not a commit/push command (no-op)
 *   {"decision": "allow"}                      # Layer 1 + QA review sign-off valid
 *   {"decision": "deny", "reason": "..."}      # Blocked with actionable explanation
 */

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runQaCheck } from './qa-check.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const DEFAULT_REPO_ROOT = resolve(__dirname, '..');
const MARKER_REL_PATH = '.agents/.qa-reviewed';

function runGit(args, cwd, allowFail = false) {
  try {
    return execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch (error) {
    if (allowFail) return '';
    throw error;
  }
}

function runGitBuffer(args, cwd) {
  try {
    return execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  } catch {
    return null;
  }
}

function resolveRepoRoot(cwd) {
  const top = runGit(['rev-parse', '--show-toplevel'], cwd, true).trim();
  return top ? resolve(top) : resolve(cwd);
}

function resolveMarkerPath(repoRoot) {
  return resolve(repoRoot, MARKER_REL_PATH);
}

function resolveBaseRef(repoRoot) {
  for (const candidate of ['origin/master', 'origin/main']) {
    const ok = runGit(['rev-parse', '--verify', '--quiet', candidate], repoRoot, true).trim();
    if (ok) return candidate;
  }
  return 'HEAD';
}

function resolveMergeBase(repoRoot, baseRef) {
  const mb = runGit(['merge-base', baseRef, 'HEAD'], repoRoot, true).trim();
  return mb || baseRef;
}

function safeReadFileBuffer(absPath) {
  if (!existsSync(absPath)) return null;
  try {
    if (!statSync(absPath).isFile()) return null;
    return readFileSync(absPath);
  } catch {
    return null;
  }
}

function normalizeContentForHash(buf) {
  // Normalize CRLF -> LF for non-binary files so Windows working-tree line endings
  // match Git LF commit blobs when transitioning from pre-commit to post-commit push.
  if (buf.includes(0)) return buf;
  return Buffer.from(buf.toString('utf8').replace(/\r\n/g, '\n'), 'utf8');
}

function hashFileMap(entries) {
  const hash = createHash('sha256');
  const sortedKeys = Array.from(entries.keys()).sort();
  for (const relPath of sortedKeys) {
    const value = entries.get(relPath);
    hash.update(relPath);
    hash.update('\0');
    if (value === null) {
      hash.update('__DELETED__');
    } else {
      hash.update(normalizeContentForHash(value));
    }
    hash.update('\0');
  }
  return hash.digest('hex');
}

function collectWorkingSnapshotAgainst(ref, repoRoot) {
  const files = new Map();

  // `--no-renames` guarantees renames report both deleted old path and added new path cleanly.
  const diffRaw = runGit(['diff', '--no-renames', '--name-status', ref], repoRoot, true).trim();
  for (const line of diffRaw.split(/\r?\n/).filter(Boolean)) {
    const parts = line.split('\t');
    const status = parts[0] ?? '';
    const relPath = (parts[parts.length - 1] ?? '').replace(/\\/g, '/');
    if (!relPath) continue;
    if (status.startsWith('D')) {
      files.set(relPath, null);
    } else {
      files.set(relPath, safeReadFileBuffer(resolve(repoRoot, relPath)));
    }
  }

  const untrackedRaw = runGit(
    ['ls-files', '--others', '--exclude-standard'],
    repoRoot,
    true,
  ).trim();
  for (const relPath of untrackedRaw.split(/\r?\n/).filter(Boolean)) {
    const posixPath = relPath.replace(/\\/g, '/');
    if (posixPath === MARKER_REL_PATH) continue;
    const buf = safeReadFileBuffer(resolve(repoRoot, posixPath));
    if (buf !== null) {
      files.set(posixPath, buf);
    }
  }

  return files;
}

function collectStagedSnapshot(repoRoot) {
  const files = new Map();
  const diffRaw = runGit(['diff', '--cached', '--no-renames', '--name-status'], repoRoot, true).trim();
  for (const line of diffRaw.split(/\r?\n/).filter(Boolean)) {
    const parts = line.split('\t');
    const status = parts[0] ?? '';
    const relPath = (parts[parts.length - 1] ?? '').replace(/\\/g, '/');
    if (!relPath) continue;
    if (status.startsWith('D')) {
      files.set(relPath, null);
    } else {
      files.set(relPath, runGitBuffer(['show', `:${relPath}`], repoRoot));
    }
  }
  return files;
}

function collectCommittedSnapshotAgainst(mergeBase, repoRoot) {
  const files = new Map();
  const diffRaw = runGit(
    ['diff', '--no-renames', '--name-status', `${mergeBase}..HEAD`],
    repoRoot,
    true,
  ).trim();
  for (const line of diffRaw.split(/\r?\n/).filter(Boolean)) {
    const parts = line.split('\t');
    const status = parts[0] ?? '';
    const relPath = (parts[parts.length - 1] ?? '').replace(/\\/g, '/');
    if (!relPath) continue;
    if (status.startsWith('D')) {
      files.set(relPath, null);
    } else {
      files.set(relPath, runGitBuffer(['show', `HEAD:${relPath}`], repoRoot));
    }
  }
  return files;
}

export function computeDiffDigests(cwd = DEFAULT_REPO_ROOT) {
  const repoRoot = resolveRepoRoot(cwd);
  const baseRef = resolveBaseRef(repoRoot);
  const mergeBase = resolveMergeBase(repoRoot, baseRef);
  const headSha = runGit(['rev-parse', '--verify', '--quiet', 'HEAD'], repoRoot, true).trim();

  const workingVsHead = collectWorkingSnapshotAgainst('HEAD', repoRoot);
  const stagedVsHead = collectStagedSnapshot(repoRoot);
  // Both branch snapshots diff against the same merge-base so pre-commit and post-commit
  // digests match even on branches where origin/master has moved ahead.
  const workingVsBase = collectWorkingSnapshotAgainst(mergeBase, repoRoot);
  const committedVsBase = collectCommittedSnapshotAgainst(mergeBase, repoRoot);

  return {
    repoRoot,
    baseRef,
    mergeBase,
    headSha,
    hasWorkingChanges: workingVsHead.size > 0,
    hasStagedChanges: stagedVsHead.size > 0,
    hasUnpushedCommits: committedVsBase.size > 0,
    workingDigest: hashFileMap(workingVsHead),
    stagedDigest: hashFileMap(stagedVsHead),
    branchWorkingDigest: hashFileMap(workingVsBase),
    branchCommittedDigest: hashFileMap(committedVsBase),
  };
}

export function readReviewMarker(cwd = DEFAULT_REPO_ROOT) {
  const repoRoot = resolveRepoRoot(cwd);
  const markerPath = resolveMarkerPath(repoRoot);
  if (!existsSync(markerPath)) return null;
  try {
    return JSON.parse(readFileSync(markerPath, 'utf8'));
  } catch {
    return null;
  }
}

export function markDiffReviewed(cwd = DEFAULT_REPO_ROOT) {
  const repoRoot = resolveRepoRoot(cwd);
  const qa = runQaCheck({ mode: 'diff', cwd: repoRoot });
  if (!qa.ok) {
    return {
      ok: false,
      error: `Cannot mark QA reviewed while Layer-1 static checks have ${String(qa.errors.length)} error(s).`,
      qa,
    };
  }

  const digests = computeDiffDigests(repoRoot);
  const markerPath = resolveMarkerPath(repoRoot);
  mkdirSync(dirname(markerPath), { recursive: true });
  const payload = {
    reviewedAt: new Date().toISOString(),
    baseRef: digests.baseRef,
    mergeBase: digests.mergeBase,
    headSha: digests.headSha,
    workingDigest: digests.workingDigest,
    stagedDigest: digests.stagedDigest,
    branchWorkingDigest: digests.branchWorkingDigest,
    branchCommittedDigest: digests.branchCommittedDigest,
  };
  writeFileSync(markerPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
  return { ok: true, markerPath, payload, qa };
}

// Git global options that take a separate space-delimited argument.
const GIT_GLOBAL_VALUE_FLAGS = new Set([
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--super-prefix',
  '--config-env',
]);

// Commit flags that consume the following token as a flag argument (not a pathspec).
const COMMIT_VALUE_FLAGS = new Set([
  '-m',
  '--message',
  '-F',
  '--file',
  '-C',
  '--reuse-message',
  '-c',
  '--reedit-message',
  '--fixup',
  '--squash',
  '-t',
  '--template',
  '--author',
  '--date',
  '--cleanup',
  '-u',
  '--untracked-files',
  '--trailer',
  '-S',
  '--gpg-sign',
]);

function commitArgsStageWorkingTree(args) {
  let seenDoubleDash = false;
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (seenDoubleDash) {
      return true;
    }
    if (token === '--') {
      seenDoubleDash = true;
      continue;
    }
    if (token === '--all' || token === '--include' || token === '--only' || token === '-i' || token === '-o') {
      return true;
    }
    // Combined short flags like `-am`, `-a`, `-aS`
    if (/^-[A-Za-z]+$/.test(token) && token.includes('a')) {
      return true;
    }
    if (COMMIT_VALUE_FLAGS.has(token)) {
      i += 1;
      continue;
    }
    if (token.startsWith('-')) {
      continue;
    }
    // Any remaining positional token is a pathspec passed directly to `git commit <file>`
    return true;
  }
  return false;
}

const PROTECTED_BRANCHES = new Set(['master', 'main']);

function getCurrentBranch(repoRoot) {
  return runGit(['symbolic-ref', '--quiet', '--short', 'HEAD'], repoRoot, true).trim();
}

function normalizeBranchRef(ref) {
  const cleaned = ref.replace(/^\+/, '');
  if (cleaned.startsWith('refs/heads/')) {
    return cleaned.slice('refs/heads/'.length);
  }
  return cleaned;
}

const PUSH_VALUE_FLAGS = new Set([
  '--repo',
  '--receive-pack',
  '--exec',
  '-o',
  '--push-option',
]);

function splitShellSegments(commandLine) {
  const segments = [];
  let current = '';
  let quote = null;

  for (let i = 0; i < commandLine.length; i += 1) {
    const ch = commandLine[i];
    const next = commandLine[i + 1];

    if (quote === "'") {
      current += ch;
      if (ch === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      if (ch === '\\' && next !== undefined) {
        current += ch + next;
        i += 1;
        continue;
      }
      current += ch;
      if (ch === '"') quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      current += ch;
      continue;
    }
    if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
      segments.push(current);
      current = '';
      i += 1;
      continue;
    }
    if (ch === ';' || ch === '|' || ch === '\n' || ch === '\r') {
      segments.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (current) {
    segments.push(current);
  }
  return segments;
}

function tokenizeShellSegment(segment) {
  const tokens = [];
  let current = '';
  let hasToken = false;
  let quote = null;

  for (let i = 0; i < segment.length; i += 1) {
    const ch = segment[i];
    const next = segment[i + 1];

    if (quote === "'") {
      if (ch === "'") {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (quote === '"') {
      if (ch === '\\' && next !== undefined && (next === '"' || next === '\\')) {
        current += next;
        i += 1;
      } else if (ch === '"') {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }
  if (hasToken) {
    tokens.push(current);
  }
  return tokens;
}

function parsePushArgs(args) {
  let hasAllOrMirror = false;
  let isDelete = false;
  const positional = [];
  let afterDoubleDash = false;

  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (afterDoubleDash) {
      positional.push(token);
      continue;
    }
    if (token === '--') {
      afterDoubleDash = true;
      continue;
    }
    if (token === '--all' || token === '--mirror' || token === '--branches') {
      hasAllOrMirror = true;
      continue;
    }
    if (token === '-d' || token === '--delete') {
      isDelete = true;
      continue;
    }
    if (PUSH_VALUE_FLAGS.has(token)) {
      i += 1;
      continue;
    }
    if (token.startsWith('-')) {
      continue;
    }
    positional.push(token);
  }

  return {
    hasAllOrMirror,
    isDelete,
    refspecs: positional.slice(1),
  };
}

export function pushTargetsProtectedBranch(args, currentBranch) {
  const { hasAllOrMirror, isDelete, refspecs } = parsePushArgs(args);
  if (hasAllOrMirror) {
    return true;
  }
  if (refspecs.length === 0) {
    return PROTECTED_BRANCHES.has(currentBranch);
  }
  for (const rawSpec of refspecs) {
    if (isDelete) {
      if (PROTECTED_BRANCHES.has(normalizeBranchRef(rawSpec))) {
        return true;
      }
      continue;
    }
    const colonIdx = rawSpec.indexOf(':');
    const targetRef = colonIdx >= 0 ? rawSpec.slice(colonIdx + 1) : rawSpec;
    if (!targetRef || targetRef === 'HEAD') {
      if (PROTECTED_BRANCHES.has(currentBranch)) {
        return true;
      }
      continue;
    }
    if (PROTECTED_BRANCHES.has(normalizeBranchRef(targetRef))) {
      return true;
    }
  }
  return false;
}

function isRemoteDeleteOnlyPush(args) {
  const { hasAllOrMirror, isDelete, refspecs } = parsePushArgs(args);
  if (hasAllOrMirror || refspecs.length === 0) {
    return false;
  }
  if (isDelete) {
    return true;
  }
  return refspecs.every((spec) => spec.startsWith(':') && spec.length > 1);
}

const CHECKOUT_VALUE_FLAGS = new Set([
  '--conflict',
  '--orphan',
  '--pathspec-from-file',
  '-U',
  '--unified',
]);

function extractTargetBranchFromSwitch(subcommand, rest) {
  const createFlags =
    subcommand === 'checkout' ? new Set(['-b', '-B']) : new Set(['-c', '-C']);

  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (token === '--') break;
    if (createFlags.has(token) && rest[i + 1]) {
      return normalizeBranchRef(rest[i + 1]);
    }
  }

  // Plain `git checkout <branch>` or `git switch <branch>` (tokens after `--` are pathspecs)
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (token === '--') return null;
    if (CHECKOUT_VALUE_FLAGS.has(token)) {
      i += 1;
      continue;
    }
    if (token.startsWith('-')) {
      continue;
    }
    return normalizeBranchRef(token);
  }
  return null;
}

/**
 * Parses a shell command string to detect all `git commit` / `git push` invocations,
 * whether the command stages working-tree files (`git add`, `git commit -a/-am/--all`,
 * or explicit commit pathspecs), and the simulated branch active at each commit/push.
 */
export function analyzeGitCommand(commandLine) {
  if (typeof commandLine !== 'string' || !commandLine.trim()) {
    return { actions: [], stagesWorkingTree: false, commitEntries: [], pushEntries: [] };
  }

  const segments = splitShellSegments(commandLine);
  const actions = [];
  const seenActions = new Set();
  const commitEntries = [];
  const pushEntries = [];
  let stagesWorkingTree = false;
  let branchOverride = null;

  for (const rawSegment of segments) {
    const cleaned = rawSegment
      .trim()
      .replace(/^if\s*\([^)]*\)\s*\{\s*/i, '')
      .replace(/^\{\s*/, '')
      .replace(/\}\s*$/, '')
      .trim();
    if (!cleaned) continue;

    const tokens = tokenizeShellSegment(cleaned);
    if (!/^git(?:\.exe)?$/i.test(tokens[0] ?? '')) continue;

    // Walk past global git flags before the subcommand.
    let idx = 1;
    while (idx < tokens.length) {
      const tok = tokens[idx];
      if (GIT_GLOBAL_VALUE_FLAGS.has(tok)) {
        idx += 2;
        continue;
      }
      if (tok.startsWith('-')) {
        idx += 1;
        continue;
      }
      break;
    }

    const subcommand = (tokens[idx] ?? '').toLowerCase();
    const rest = tokens.slice(idx + 1);

    if (subcommand === 'checkout' || subcommand === 'switch') {
      const branchName = extractTargetBranchFromSwitch(subcommand, rest);
      if (branchName) {
        branchOverride = branchName;
      }
    } else if (subcommand === 'add') {
      stagesWorkingTree = true;
    } else if (subcommand === 'commit') {
      if (!seenActions.has('commit')) {
        seenActions.add('commit');
        actions.push('commit');
      }
      if (commitArgsStageWorkingTree(rest)) {
        stagesWorkingTree = true;
      }
      commitEntries.push({ branchOverride });
    } else if (subcommand === 'push') {
      if (!seenActions.has('push')) {
        seenActions.add('push');
        actions.push('push');
      }
      pushEntries.push({ args: rest, branchOverride });
    }
  }

  return { actions, stagesWorkingTree, commitEntries, pushEntries };
}

/** Backwards-compatible single-action helper returning the first matched git action or null. */
export function detectGitAction(commandLine) {
  return analyzeGitCommand(commandLine).actions[0] ?? null;
}

function formatBlockerSummary(qa) {
  const top = qa.errors.slice(0, 8).map(
    (err) => `- [${err.rule}] ${err.file}:${String(err.line)} — ${err.message}`,
  );
  const extra =
    qa.errors.length > top.length
      ? `\n- ...and ${String(qa.errors.length - top.length)} more error(s)`
      : '';
  return `${top.join('\n')}${extra}`;
}

/**
 * Evaluates whether a `run_command` tool call should be allowed or denied by the QA gate.
 * Evaluates EVERY matched action (`commit` and/or `push`) so compound commands cannot bypass either check.
 * Exported for unit testing.
 */
export function evaluateToolCall({ commandLine, cwd = DEFAULT_REPO_ROOT }) {
  const { actions, stagesWorkingTree, commitEntries, pushEntries } = analyzeGitCommand(commandLine);
  if (actions.length === 0) {
    return {};
  }

  const repoRoot = resolveRepoRoot(cwd);
  const currentBranch = getCurrentBranch(repoRoot);
  const digests = computeDiffDigests(repoRoot);
  const marker = readReviewMarker(repoRoot);

  // 1. Evaluate commit gate if `git commit` is present.
  if (actions.includes('commit')) {
    const blockedCommit = commitEntries.find((entry) =>
      PROTECTED_BRANCHES.has(entry.branchOverride ?? currentBranch),
    );
    if (blockedCommit) {
      const targetBranch = blockedCommit.branchOverride ?? currentBranch;
      return {
        decision: 'deny',
        reason: `QA gate blocked \`git commit\` on protected branch \`${targetBranch}\`. Create a feature branch first (\`git checkout -b feat/<slug>\`), run \`qa-review\`, commit and push the branch, open a PR (\`gh pr create\`), wait for CI (\`gh pr checks --watch\`), and merge via PR (\`gh pr merge\`).`,
      };
    }

    const qaMode = stagesWorkingTree ? 'diff' : 'staged';
    const qa = runQaCheck({ mode: qaMode, cwd: repoRoot });
    if (!qa.ok) {
      return {
        decision: 'deny',
        reason: `QA gate blocked \`git commit\` due to ${String(qa.errors.length)} Layer-1 static check error(s):\n${formatBlockerSummary(qa)}\nFix these issues and re-run \`node scripts/qa-check.mjs --diff\`.`,
      };
    }

    if (digests.hasWorkingChanges || digests.hasStagedChanges) {
      const matchesWorking =
        marker !== null &&
        marker.headSha === digests.headSha &&
        marker.workingDigest === digests.workingDigest;
      // Only allow staged-only sign-off when the commit command does NOT stage working-tree edits.
      const matchesStagedOnly =
        !stagesWorkingTree &&
        digests.hasStagedChanges &&
        marker !== null &&
        marker.headSha === digests.headSha &&
        marker.stagedDigest === digests.stagedDigest;

      if (!matchesWorking && !matchesStagedOnly) {
        return {
          decision: 'deny',
          reason:
            'QA gate blocked `git commit`: the current diff has not been signed off by the `qa-review` skill. Run `qa-review` (which audits the diff with a fresh subagent and runs `node scripts/qa-gate.mjs --mark-reviewed` on PASS) before committing.',
        };
      }
    }
  }

  // 2. Evaluate push gate if `git push` is present (including compound `git commit; git push`).
  if (actions.includes('push')) {
    if (
      pushEntries.some((entry) =>
        pushTargetsProtectedBranch(entry.args, entry.branchOverride ?? currentBranch),
      )
    ) {
      return {
        decision: 'deny',
        reason:
          'QA gate blocked direct `git push` to protected branch `master`/`main`. Push a feature branch (`git push -u origin <branch>`), open a PR (`gh pr create`), wait for all CI checks (`gh pr checks --watch`), and merge via PR (`gh pr merge`).',
      };
    }

    const deleteOnlyPush =
      pushEntries.length > 0 && pushEntries.every((entry) => isRemoteDeleteOnlyPush(entry.args));

    if (!deleteOnlyPush) {
      const qa = runQaCheck({ mode: 'diff', cwd: repoRoot });
      if (!qa.ok) {
        return {
          decision: 'deny',
          reason: `QA gate blocked \`git push\` due to ${String(qa.errors.length)} Layer-1 static check error(s):\n${formatBlockerSummary(qa)}\nFix these issues and re-run \`node scripts/qa-check.mjs --diff\`.`,
        };
      }

      const willHaveCommitsToPush =
        digests.hasUnpushedCommits ||
        (actions.includes('commit') && (digests.hasWorkingChanges || digests.hasStagedChanges));

      if (willHaveCommitsToPush) {
        const expectedDigest =
          actions.includes('commit') && (digests.hasWorkingChanges || digests.hasStagedChanges)
            ? digests.branchWorkingDigest
            : digests.branchCommittedDigest;

        const matchesPush =
          marker !== null &&
          (marker.branchCommittedDigest === expectedDigest ||
            marker.branchWorkingDigest === expectedDigest);

        if (!matchesPush) {
          return {
            decision: 'deny',
            reason:
              'QA gate blocked `git push`: unpushed commit(s) have not been signed off by the `qa-review` skill. Run `qa-review` on `origin/master...HEAD` and execute `node scripts/qa-gate.mjs --mark-reviewed` on PASS before pushing.',
          };
        }
      }
    }
  }

  return { decision: 'allow' };
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

const isDirectExecution =
  process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(__filename);

if (isDirectExecution) {
  const args = process.argv.slice(2);

  if (args.includes('--mark-reviewed')) {
    const res = markDiffReviewed(DEFAULT_REPO_ROOT);
    if (!res.ok) {
      console.error(res.error);
      for (const err of res.qa.errors) {
        console.error(`  ERROR [${err.rule}] ${err.file}:${String(err.line)} — ${err.message}`);
      }
      process.exitCode = 1;
    } else {
      console.log(
        `[qa-gate] QA review recorded in ${res.markerPath} (branchWorkingDigest=${res.payload.branchWorkingDigest.slice(0, 12)}, warnings=${String(res.qa.warnings.length)}).`,
      );
    }
  } else if (args.includes('--status')) {
    const digests = computeDiffDigests(DEFAULT_REPO_ROOT);
    const marker = readReviewMarker(DEFAULT_REPO_ROOT);
    console.log(JSON.stringify({ digests, marker }, null, 2));
  } else {
    // Hook mode (PreToolUse)
    const raw = await readStdin();
    try {
      const input = raw.trim() ? JSON.parse(raw) : {};
      const commandLine = input?.toolCall?.args?.CommandLine ?? '';
      const cwd = input?.cwd || DEFAULT_REPO_ROOT;
      const result = evaluateToolCall({ commandLine, cwd });
      process.stdout.write(`${JSON.stringify(result)}\n`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      process.stderr.write(`[qa-gate] Hook evaluation failed open: ${message}\n`);
      process.stdout.write('{}\n');
    }
  }
}
