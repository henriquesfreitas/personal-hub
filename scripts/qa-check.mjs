#!/usr/bin/env node
/**
 * Layer 1 QA static analyzer — fast Sonar-style code quality, security,
 * architecture, and repo-privacy checker aligned with docs/ENGINEERING_STANDARDS.md.
 *
 * Usage:
 *   node scripts/qa-check.mjs --all [--strict] [--json]
 *   node scripts/qa-check.mjs --staged [--strict] [--json]
 *   node scripts/qa-check.mjs --diff [baseRef] [--strict] [--json]
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const DEFAULT_REPO_ROOT = resolve(__dirname, '..');

const FEATURE_SERVICE_DIRS = new Set([
  'concursos',
  'corporate-events',
  'promotions',
  'streaming',
]);

const MAX_FILE_LINES = 500;
const MAX_FUNCTION_LINES = 120;
const MAX_TSX_COMPONENT_LINES = 260;
const MAX_CYCLOMATIC_COMPLEXITY = 25;
const MAX_NESTING_DEPTH = 6;

const MODULE_DOC_RULES = [
  { pattern: /^server\/src\/(?:routes|services|validators)\/(?:.*investment|.*order|.*comment|.*treasury)/, doc: 'docs/rules/investments.md' },
  { pattern: /^server\/src\/(?:routes|services|validators)\/.*corporate-event/, doc: 'docs/rules/corporate-events.md' },
  { pattern: /^server\/src\/(?:routes|services|validators)\/.*bill/, doc: 'docs/rules/bills.md' },
  { pattern: /^server\/src\/(?:routes|services|validators)\/.*budget/, doc: 'docs/rules/budgets.md' },
  { pattern: /^server\/src\/(?:routes|services|validators)\/.*news/, doc: 'docs/rules/news.md' },
  { pattern: /^server\/src\/(?:routes|services|validators)\/.*concurso/, doc: 'docs/rules/concursos.md' },
  { pattern: /^server\/src\/(?:routes|services|validators)\/.*promotion/, doc: 'docs/rules/promotions.md' },
  { pattern: /^server\/src\/(?:routes|services|validators)\/.*streaming/, doc: 'docs/rules/streaming.md' },
];

function toPosix(filePath) {
  return filePath.replace(/\\/g, '/');
}

function isTestFile(relPath) {
  return (
    relPath.includes('/__tests__/') ||
    relPath.includes('/e2e/') ||
    /\.(?:test|spec)\.[cm]?[jt]sx?$/.test(relPath) ||
    relPath === 'scripts/test-qa-tools.mjs'
  );
}

function isGeneratedFile(relPath) {
  return (
    relPath.startsWith('server/src/generated/') ||
    relPath.startsWith('client/dist/') ||
    relPath.startsWith('server/dist/')
  );
}

function isCodeSource(relPath) {
  return (
    (relPath.startsWith('server/src/') || relPath.startsWith('client/src/')) &&
    /\.[cm]?[jt]sx?$/.test(relPath) &&
    !isGeneratedFile(relPath)
  );
}

/**
 * Strips comments (and optionally string/template literals) while preserving line
 * numbers. Single/double-quoted literals stop at unescaped newlines so JSX text
 * apostrophes (e.g. `Don't`) or regex quotes never desynchronize subsequent lines.
 */
export function stripCommentsAndStrings(source, options = { keepStrings: false }) {
  let out = '';
  const len = source.length;
  let i = 0;

  while (i < len) {
    const ch = source[i];
    const next = source[i + 1];

    // Line comment
    if (ch === '/' && next === '/') {
      while (i < len && source[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }

    // Block comment
    if (ch === '/' && next === '*') {
      out += '  ';
      i += 2;
      while (i < len && !(source[i] === '*' && source[i + 1] === '/')) {
        out += source[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      if (i < len) {
        out += '  ';
        i += 2;
      }
      continue;
    }

    // String / template literals — consume whole literals so `//` or `/*` inside
    // URLs like "https://example.com" are never mistaken for comments.
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      const allowMultiline = quote === '`';
      out += quote;
      i += 1;
      while (i < len && source[i] !== quote) {
        if (!allowMultiline && source[i] === '\n') {
          break;
        }
        if (source[i] === '\\' && i + 1 < len) {
          out += options.keepStrings
            ? `${source[i]}${source[i + 1]}`
            : source[i + 1] === '\n'
              ? '\n'
              : '  ';
          i += 2;
          continue;
        }
        out += options.keepStrings ? source[i] : source[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      if (i < len && source[i] === quote) {
        out += quote;
        i += 1;
      }
      continue;
    }

    out += ch;
    i += 1;
  }

  return out;
}

function lineNumberAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text[i] === '\n') line += 1;
  }
  return line;
}

/** Finds the closing `>` of a JSX opening tag, skipping `=>` arrow operators and quoted attributes. */
function findJsxTagEnd(source, startIndex) {
  let quote = null;
  for (let i = startIndex; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (ch === '\\') {
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '>' && source[i - 1] !== '=') {
      return i;
    }
  }
  return -1;
}

function analyzeFunctionMetrics(strippedCode, relPath, findings) {
  const fnDeclRegex =
    /(?:^|[;\s])(?:export\s+)?(?:default\s+)?(?:async\s+)?function(?:\s+([A-Za-z_$][\w$]*))?\s*\([^)]*\)(?:\s*:\s*[^={]+)?\s*\{|(?:const|let)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*(?::\s*[^=]+)?=>\s*\{/g;
  const branchRegex = /\b(?:if|case|for|while|catch)\b|\?\?|\&\&|\|\||\?(?!\s*:|\.)/g;
  const reportedLines = new Set();

  for (const match of strippedCode.matchAll(fnDeclRegex)) {
    const fnName = match[1] ?? match[2] ?? '<anonymous>';
    const openBraceOffset = match.index + match[0].lastIndexOf('{');
    const startLine = lineNumberAt(strippedCode, openBraceOffset);
    if (reportedLines.has(startLine)) continue;

    let depth = 0;
    let maxDepth = 0;
    let endOffset = -1;

    for (let i = openBraceOffset; i < strippedCode.length; i += 1) {
      const ch = strippedCode[i];
      if (ch === '{') {
        depth += 1;
        if (depth > maxDepth) maxDepth = depth;
      } else if (ch === '}') {
        depth -= 1;
        if (depth === 0) {
          endOffset = i;
          break;
        }
      }
    }

    if (endOffset === -1) continue;
    const endLine = lineNumberAt(strippedCode, endOffset);
    const fnLength = endLine - startLine + 1;
    const body = strippedCode.slice(openBraceOffset, endOffset + 1);
    const branches = body.match(branchRegex);
    const complexity = 1 + (branches ? branches.length : 0);

    const isFactoryWrapper = /^create[A-Z]/.test(fnName);
    const isTsxComponent = relPath.endsWith('.tsx') && /^[A-Z]/.test(fnName);
    const lineLimit = isTsxComponent ? MAX_TSX_COMPONENT_LINES : MAX_FUNCTION_LINES;

    if (!isFactoryWrapper && fnLength > lineLimit) {
      reportedLines.add(startLine);
      findings.push({
        severity: 'warn',
        rule: 'sonar/max-function-lines',
        file: relPath,
        line: startLine,
        message: `Function "${fnName}" is ${String(fnLength)} lines (guideline <= ${String(lineLimit)}).`,
      });
    }

    if (!isFactoryWrapper && complexity > MAX_CYCLOMATIC_COMPLEXITY) {
      findings.push({
        severity: 'warn',
        rule: 'sonar/cyclomatic-complexity',
        file: relPath,
        line: startLine,
        message: `Function "${fnName}" has cyclomatic complexity ${String(complexity)} (guideline <= ${String(MAX_CYCLOMATIC_COMPLEXITY)}).`,
      });
    }

    const interiorNesting = maxDepth - 1;
    if (!isFactoryWrapper && !isTsxComponent && interiorNesting > MAX_NESTING_DEPTH) {
      findings.push({
        severity: 'warn',
        rule: 'sonar/max-nesting-depth',
        file: relPath,
        line: startLine,
        message: `Function "${fnName}" reaches nesting depth ${String(interiorNesting)} (guideline <= ${String(MAX_NESTING_DEPTH)}).`,
      });
    }
  }
}

function checkPrivacyAndSecrets(relPath, lines, findings) {
  if (relPath === 'scripts/qa-check.mjs' || relPath === 'scripts/test-qa-tools.mjs') {
    return;
  }

  const secretChecks = [
    {
      regex: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/,
      message: 'Private key material detected in tracked file.',
    },
    {
      regex: /\bAIza[0-9A-Za-z_-]{35}\b/,
      message: 'Possible Google/Gemini API key literal detected.',
    },
    {
      regex: /\bghp_[0-9A-Za-z]{36}\b/,
      message: 'Possible GitHub personal access token detected.',
    },
    {
      regex: /\bre_[A-Za-z0-9_]{24,}\b/,
      message: 'Possible Resend API key literal detected.',
    },
    {
      regex: /[A-Za-z]:\\Users\\(?!\.\.\.)[A-Za-z0-9._-]+\\/,
      message: 'Hardcoded Windows workstation user path detected (public repo policy).',
    },
  ];

  lines.forEach((line, idx) => {
    for (const check of secretChecks) {
      if (check.regex.test(line)) {
        findings.push({
          severity: 'error',
          rule: 'security/no-secrets-or-local-paths',
          file: relPath,
          line: idx + 1,
          message: check.message,
        });
      }
    }
  });
}

function checkArchitectureRules(relPath, codeNoComments, strippedLines, findings) {
  if (relPath.startsWith('server/src/routes/')) {
    strippedLines.forEach((line, idx) => {
      if (/\bprisma\.[a-zA-Z]/.test(line) || /\bnew\s+PrismaClient\b/.test(line)) {
        findings.push({
          severity: 'error',
          rule: 'arch/no-prisma-in-routes',
          file: relPath,
          line: idx + 1,
          message: 'Route handler accesses Prisma directly; move DB queries into a domain service.',
        });
      }
    });
  }

  const importRegex = /(?:import|export)\s+[^'"]*?from\s+['"]([^'"]+)['"]/g;

  if (relPath.startsWith('server/src/services/') || relPath.startsWith('server/src/routes/')) {
    const serviceMatch = /^server\/src\/services\/([^/]+)\//.exec(relPath);
    const currentFeatureDir =
      serviceMatch && FEATURE_SERVICE_DIRS.has(serviceMatch[1]) ? serviceMatch[1] : null;

    for (const match of codeNoComments.matchAll(importRegex)) {
      const specifier = match[1];
      if (!specifier.startsWith('.')) continue;

      const resolved = posix.normalize(posix.join(posix.dirname(relPath), specifier));
      const line = lineNumberAt(codeNoComments, match.index);

      if (resolved.startsWith('server/src/jobs/')) {
        findings.push({
          severity: 'error',
          rule: 'arch/no-jobs-import-inversion',
          file: relPath,
          line,
          message: `Layer inversion: "${relPath}" must not import from server/src/jobs/ (${specifier}).`,
        });
      }

      if (currentFeatureDir) {
        const targetMatch = /^server\/src\/services\/([^/]+)\//.exec(resolved);
        if (
          targetMatch &&
          FEATURE_SERVICE_DIRS.has(targetMatch[1]) &&
          targetMatch[1] !== currentFeatureDir
        ) {
          findings.push({
            severity: 'error',
            rule: 'arch/no-sibling-service-import',
            file: relPath,
            line,
            message: `Cross-module sibling import from "${currentFeatureDir}" into "${targetMatch[1]}" (${specifier}). Move shared logic to server/src/lib/.`,
          });
        }
      }
    }
  }

  if (relPath.startsWith('client/src/')) {
    for (const match of codeNoComments.matchAll(importRegex)) {
      const specifier = match[1];
      const line = lineNumberAt(codeNoComments, match.index);
      if (specifier === '@base-ui/react' || specifier.startsWith('@base-ui/')) {
        findings.push({
          severity: 'error',
          rule: 'arch/no-base-ui',
          file: relPath,
          line,
          message: 'Do not import @base-ui/*; use Radix UI primitives in client/src/components/ui/.',
        });
      }
      if (specifier.startsWith('@radix-ui/') && !relPath.startsWith('client/src/components/ui/')) {
        findings.push({
          severity: 'error',
          rule: 'arch/no-direct-radix',
          file: relPath,
          line,
          message: `Direct @radix-ui import (${specifier}) outside client/src/components/ui/.`,
        });
      }
    }
  }
}

function checkSecurityAndReliabilityRules(
  relPath,
  content,
  codeNoComments,
  noCommentLines,
  strippedLines,
  findings,
) {
  if (relPath.startsWith('server/src/')) {
    strippedLines.forEach((line, idx) => {
      if (/\$(?:queryRawUnsafe|executeRawUnsafe)\b/.test(line) || /\bPrisma\.raw\s*\(/.test(line)) {
        findings.push({
          severity: 'error',
          rule: 'security/no-unsafe-raw-sql',
          file: relPath,
          line: idx + 1,
          message: 'Unsafe raw SQL API detected; use parameterized Prisma queries or tagged $queryRaw.',
        });
      }
    });
  }

  strippedLines.forEach((line, idx) => {
    if (/\beval\s*\(/.test(line) || /\bnew\s+Function\s*\(/.test(line)) {
      findings.push({
        severity: 'error',
        rule: 'security/no-eval',
        file: relPath,
        line: idx + 1,
        message: 'Dynamic code execution (eval / new Function) is forbidden.',
      });
    }
    if (/(?:^|[;{\s])debugger(?:\s*;|\s*$)/.test(line)) {
      findings.push({
        severity: 'error',
        rule: 'reliability/no-debugger',
        file: relPath,
        line: idx + 1,
        message: 'Remove leftover debugger statement.',
      });
    }
    if (relPath.startsWith('client/src/') && /\bconsole\.log\s*\(/.test(line)) {
      findings.push({
        severity: 'error',
        rule: 'reliability/no-console-log-client',
        file: relPath,
        line: idx + 1,
        message: 'Avoid console.log() in client production code.',
      });
    }
  });

  if (relPath.startsWith('client/src/')) {
    noCommentLines.forEach((line, idx) => {
      if (line.includes('dangerouslySetInnerHTML')) {
        const windowText = noCommentLines.slice(idx, idx + 3).join(' ');
        if (!windowText.includes('sanitizeCommentHtml(')) {
          findings.push({
            severity: 'error',
            rule: 'security/no-unsanitized-html',
            file: relPath,
            line: idx + 1,
            message: 'dangerouslySetInnerHTML must sanitize content via sanitizeCommentHtml().',
          });
        }
      }
      if (/\.innerHTML\s*=/.test(line) && relPath !== 'client/src/lib/sanitize-comment-html.ts') {
        findings.push({
          severity: 'error',
          rule: 'security/no-unsanitized-html',
          file: relPath,
          line: idx + 1,
          message: 'Direct innerHTML assignment is forbidden.',
        });
      }
    });

    if (relPath.endsWith('.tsx')) {
      const targetBlankRegex = /target\s*=\s*["']_blank["']/g;
      for (const match of codeNoComments.matchAll(targetBlankRegex)) {
        const tagStart = codeNoComments.lastIndexOf('<', match.index);
        const tagEnd = findJsxTagEnd(codeNoComments, match.index);
        const tagSnippet =
          tagStart >= 0 && tagEnd > tagStart ? codeNoComments.slice(tagStart, tagEnd + 1) : '';
        if (!/\brel\s*=\s*["'][^"']*noopener[^"']*["']/.test(tagSnippet)) {
          findings.push({
            severity: 'error',
            rule: 'security/no-unsafe-target-blank',
            file: relPath,
            line: lineNumberAt(codeNoComments, match.index),
            message: 'Links with target="_blank" must include rel="noopener noreferrer".',
          });
        }
      }
    }
  }

  // Detect empty catch blocks while ignoring catches that contain an explanatory comment
  // (verify the raw slice between `{` and `}` is whitespace-only after locating catch in stripped code).
  const emptyCatchRegex = /\bcatch\s*(?:\([^)]*\))?\s*\{(\s*)\}/g;
  for (const match of codeNoComments.matchAll(emptyCatchRegex)) {
    const rawSlice = content.slice(match.index, match.index + match[0].length);
    if (/\{\s*\}$/.test(rawSlice)) {
      findings.push({
        severity: 'error',
        rule: 'reliability/no-empty-catch',
        file: relPath,
        line: lineNumberAt(content, match.index),
        message: 'Empty catch block swallows errors silently; handle it or add an explanatory comment.',
      });
    }
  }
}

/**
 * Runs all Layer-1 static rules against a single file's content.
 * Exported for unit testing.
 */
export function inspectFileContent(relPathInput, content) {
  const relPath = toPosix(relPathInput);
  const findings = [];
  const testFile = isTestFile(relPath);
  const codeSource = isCodeSource(relPath);
  const lines = content.split(/\r?\n/);

  checkPrivacyAndSecrets(relPath, lines, findings);

  if (!codeSource) {
    return findings;
  }

  const codeNoComments = stripCommentsAndStrings(content, { keepStrings: true });
  const codeStripped = stripCommentsAndStrings(content, { keepStrings: false });
  const strippedLines = codeStripped.split(/\r?\n/);
  const noCommentLines = codeNoComments.split(/\r?\n/);

  // Type safety applies to both production and test code.
  strippedLines.forEach((line, idx) => {
    if (/:\s*any\b/.test(line) || /\bas\s+any\b/.test(line)) {
      findings.push({
        severity: 'error',
        rule: 'types/no-explicit-any',
        file: relPath,
        line: idx + 1,
        message: 'Explicit "any" type detected; use "unknown" and narrow instead.',
      });
    }
  });

  if (!testFile) {
    checkArchitectureRules(relPath, codeNoComments, strippedLines, findings);
    checkSecurityAndReliabilityRules(
      relPath,
      content,
      codeNoComments,
      noCommentLines,
      strippedLines,
      findings,
    );

    if (lines.length > MAX_FILE_LINES) {
      findings.push({
        severity: 'warn',
        rule: 'sonar/max-file-lines',
        file: relPath,
        line: 1,
        message: `File has ${String(lines.length)} lines (guideline <= ${String(MAX_FILE_LINES)}). Consider decomposing into cohesive submodules.`,
      });
    }

    analyzeFunctionMetrics(codeStripped, relPath, findings);

    lines.forEach((line, idx) => {
      if (/\/\/\s*(?:TODO|FIXME|HACK|XXX)\b/.test(line)) {
        findings.push({
          severity: 'warn',
          rule: 'sonar/todo-marker',
          file: relPath,
          line: idx + 1,
          message: `Unresolved marker: ${line.trim().slice(0, 100)}`,
        });
      }
    });
  }

  return findings;
}

function runGit(args, cwd) {
  return execFileSync('git', ['-c', 'core.quotepath=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

function resolveRepoRoot(cwd) {
  try {
    const top = runGit(['rev-parse', '--show-toplevel'], cwd);
    if (top) return resolve(top);
  } catch {
    // Fall back to caller cwd if outside a git repo.
  }
  return resolve(cwd);
}

function resolveBaseRef(repoRoot, explicitBase) {
  if (explicitBase) return explicitBase;
  for (const candidate of ['origin/master', 'origin/main', 'HEAD~1']) {
    try {
      runGit(['rev-parse', '--verify', candidate], repoRoot);
      return candidate;
    } catch {
      // Try next candidate ref.
    }
  }
  return 'HEAD';
}

export function collectTargetFiles({ mode, baseRef, cwd = DEFAULT_REPO_ROOT }) {
  const repoRoot = resolveRepoRoot(cwd);

  if (mode === 'all') {
    const output = runGit(['ls-files'], repoRoot);
    return output ? output.split(/\r?\n/).filter(Boolean).map(toPosix) : [];
  }

  if (mode === 'staged') {
    const output = runGit(['diff', '--cached', '--name-only', '--diff-filter=ACMR'], repoRoot);
    return output ? output.split(/\r?\n/).filter(Boolean).map(toPosix) : [];
  }

  // mode === 'diff': union of committed diff vs baseRef + working tree + untracked files
  const files = new Set();
  const resolvedBase = resolveBaseRef(repoRoot, baseRef);
  try {
    const committed = runGit(
      ['diff', '--name-only', '--diff-filter=ACMR', `${resolvedBase}...HEAD`],
      repoRoot,
    );
    for (const f of committed.split(/\r?\n/).filter(Boolean)) files.add(toPosix(f));
  } catch {
    // Ignore when no common ancestor exists yet.
  }
  try {
    const working = runGit(['diff', '--name-only', '--diff-filter=ACMR', 'HEAD'], repoRoot);
    for (const f of working.split(/\r?\n/).filter(Boolean)) files.add(toPosix(f));
  } catch {
    // Ignore on initial unborn HEAD.
  }
  try {
    const untracked = runGit(['ls-files', '--others', '--exclude-standard'], repoRoot);
    for (const f of untracked.split(/\r?\n/).filter(Boolean)) files.add(toPosix(f));
  } catch {
    // Ignore if git ls-files fails.
  }
  return Array.from(files).sort();
}

function readTargetFileContent(repoRoot, relPath, mode) {
  if (mode === 'staged') {
    try {
      const buf = execFileSync('git', ['-c', 'core.quotepath=false', 'show', `:${relPath}`], {
        cwd: repoRoot,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return buf.includes(0) ? null : buf.toString('utf8');
    } catch {
      return null;
    }
  }

  const absPath = resolve(repoRoot, relPath);
  if (!existsSync(absPath)) return null;
  try {
    if (!statSync(absPath).isFile()) return null;
    const buf = readFileSync(absPath);
    return buf.includes(0) ? null : buf.toString('utf8');
  } catch {
    return null;
  }
}

export function runQaCheck({ mode = 'diff', baseRef, strict = false, cwd = DEFAULT_REPO_ROOT }) {
  const repoRoot = resolveRepoRoot(cwd);
  const files = collectTargetFiles({ mode, baseRef, cwd: repoRoot });
  const findings = [];
  const fileSet = new Set(files);

  for (const relPath of files) {
    if (/\.(?:png|jpe?g|gif|webp|ico|woff2?|ttf|eot|pdf|zip|lock)$/i.test(relPath)) continue;
    const content = readTargetFileContent(repoRoot, relPath, mode);
    if (content === null) continue;
    findings.push(...inspectFileContent(relPath, content));
  }

  if (mode !== 'all') {
    const remindedDocs = new Set();
    for (const relPath of files) {
      if (isTestFile(relPath)) continue;
      for (const mapping of MODULE_DOC_RULES) {
        if (
          mapping.pattern.test(relPath) &&
          !fileSet.has(mapping.doc) &&
          !remindedDocs.has(mapping.doc)
        ) {
          remindedDocs.add(mapping.doc);
          findings.push({
            severity: 'info',
            rule: 'docs/rules-sync-reminder',
            file: mapping.doc,
            line: 1,
            message: `Module files changed (${relPath}); verify ${mapping.doc} is still up to date.`,
          });
        }
      }
    }
  }

  const errors = findings.filter((f) => f.severity === 'error');
  const warnings = findings.filter((f) => f.severity === 'warn');
  const infos = findings.filter((f) => f.severity === 'info');
  const ok = errors.length === 0 && (!strict || warnings.length === 0);

  return {
    ok,
    mode,
    filesChecked: files.length,
    errors,
    warnings,
    infos,
    findings,
  };
}

function parseCliArgs(argv) {
  let mode = 'diff';
  let baseRef;
  let strict = false;
  let json = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--all') mode = 'all';
    else if (arg === '--staged') mode = 'staged';
    else if (arg === '--diff') {
      mode = 'diff';
      const next = argv[i + 1];
      if (next && !next.startsWith('-')) {
        baseRef = next;
        i += 1;
      }
    } else if (arg === '--strict') strict = true;
    else if (arg === '--json') json = true;
  }

  return { mode, baseRef, strict, json };
}

function formatReport(result) {
  const lines = [];
  lines.push(
    `[qa-check] mode=${result.mode} files=${String(result.filesChecked)} errors=${String(result.errors.length)} warnings=${String(result.warnings.length)} info=${String(result.infos.length)}`,
  );

  for (const item of [...result.errors, ...result.warnings, ...result.infos]) {
    const tag = item.severity.toUpperCase().padEnd(5);
    lines.push(`  ${tag} [${item.rule}] ${item.file}:${String(item.line)} — ${item.message}`);
  }

  return lines.join('\n');
}

const isDirectExecution =
  process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(__filename);

if (isDirectExecution) {
  const opts = parseCliArgs(process.argv.slice(2));
  const result = runQaCheck(opts);
  if (opts.json) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(formatReport(result));
  }
  process.exitCode = result.ok ? 0 : 1;
}
