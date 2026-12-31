import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { inspectFileContent, runQaCheck, stripCommentsAndStrings } from './qa-check.mjs';
import {
  analyzeGitCommand,
  detectGitAction,
  evaluateToolCall,
  markDiffReviewed,
  pushTargetsProtectedBranch,
} from './qa-gate.mjs';

test('qa-check detects architecture, type, security, and reliability blockers', () => {
  const routeFindings = inspectFileContent(
    'server/src/routes/example-routes.ts',
    `// prisma.user.findMany() in comment is fine
     export async function handler() {
       return prisma.investment.findMany();
     }`,
  );
  assert.ok(routeFindings.some((f) => f.rule === 'arch/no-prisma-in-routes' && f.severity === 'error'));

  const siblingFindings = inspectFileContent(
    'server/src/services/concursos/foo.ts',
    `import { bar } from '../streaming/streaming-service.js';\nimport { job } from '../../jobs/concursos-search.js';`,
  );
  assert.ok(siblingFindings.some((f) => f.rule === 'arch/no-sibling-service-import'));
  assert.ok(siblingFindings.some((f) => f.rule === 'arch/no-jobs-import-inversion'));

  const secFindings = inspectFileContent(
    'server/src/services/example.ts',
    `export function bad(x: any) {
       try {
         return db.$queryRawUnsafe(x);
       } catch {}
     }`,
  );
  assert.ok(secFindings.some((f) => f.rule === 'types/no-explicit-any'));
  assert.ok(secFindings.some((f) => f.rule === 'security/no-unsafe-raw-sql'));
  assert.ok(secFindings.some((f) => f.rule === 'reliability/no-empty-catch'));

  const clientFindings = inspectFileContent(
    'client/src/pages/DemoPage.tsx',
    `import * as Dialog from '@radix-ui/react-dialog';
     export function DemoPage({ html }: { html: string }) {
       console.log(html);
       return (
         <div>
           <p>Don't break scanning across lines</p>
           <a href="https://example.com" onClick={() => {}} target="_blank">Link</a>
           <div dangerouslySetInnerHTML={{ __html: html }} />
         </div>
       );
     }`,
  );
  assert.ok(clientFindings.some((f) => f.rule === 'arch/no-direct-radix'));
  assert.ok(clientFindings.some((f) => f.rule === 'reliability/no-console-log-client'));
  assert.ok(clientFindings.some((f) => f.rule === 'security/no-unsafe-target-blank'));
  assert.ok(clientFindings.some((f) => f.rule === 'security/no-unsanitized-html'));
});

test('qa-check allows sanitized HTML, noopener links with inline arrows, commented catches, and ui/ Radix imports', () => {
  const cleanClient = inspectFileContent(
    'client/src/components/ui/custom-dialog.tsx',
    `import * as Dialog from '@radix-ui/react-dialog';
     export function CustomDialog({ html }: { html: string }) {
       try {
         return (
           <div>
             <p>Don't desync quotes</p>
             <a href="https://example.com" target="_blank" onClick={() => {}} rel="noopener noreferrer">Link</a>
             <div dangerouslySetInnerHTML={{ __html: sanitizeCommentHtml(html) }} />
           </div>
         );
       } catch {
         // Intentional fallback
         return null;
       }
     }`,
  );
  const errors = cleanClient.filter((f) => f.severity === 'error');
  assert.equal(errors.length, 0);
});

test('stripCommentsAndStrings does not desync across lines on JSX apostrophes', () => {
  const src = `const x = <p>Don't panic</p>;\nconst y: any = 1;\n`;
  const stripped = stripCommentsAndStrings(src, { keepStrings: false });
  assert.match(stripped, /const y: any = 1;/);
});

test('qa-check emits Sonar maintainability warnings for complex/long functions and TODOs', () => {
  const branches = Array.from({ length: 30 }, (_, i) => `  if (x === ${String(i)}) total += 1;`).join('\n');
  const complexCode = `// TODO: simplify\nexport function bigCalc(x: number) {\n  let total = 0;\n${branches}\n  return total;\n}\n`;
  const findings = inspectFileContent('server/src/lib/complex.ts', complexCode);
  assert.ok(findings.some((f) => f.rule === 'sonar/cyclomatic-complexity' && f.severity === 'warn'));
  assert.ok(findings.some((f) => f.rule === 'sonar/todo-marker' && f.severity === 'warn'));
});

test('qa-gate analyzeGitCommand and detectGitAction handle flags, staging, and compound commands', () => {
  assert.equal(detectGitAction('git commit -m "feat: hello"'), 'commit');
  assert.equal(detectGitAction('git add -A; if ($LASTEXITCODE -eq 0) { git commit -m "hi" }'), 'commit');
  assert.equal(detectGitAction('git push origin master'), 'push');
  assert.equal(detectGitAction('git -C repo push'), 'push');
  assert.equal(detectGitAction('git --git-dir .git --work-tree . push'), 'push');
  assert.equal(detectGitAction('git status'), null);
  assert.equal(detectGitAction('git log --grep="git push"'), null);
  assert.equal(detectGitAction('echo "git commit"'), null);
  assert.equal(detectGitAction('npm test'), null);

  const commitAm = analyzeGitCommand('git commit -am "add feature"');
  assert.deepEqual(commitAm.actions, ['commit']);
  assert.equal(commitAm.stagesWorkingTree, true);

  const commitPlain = analyzeGitCommand('git commit -m "add feature"');
  assert.deepEqual(commitPlain.actions, ['commit']);
  assert.equal(commitPlain.stagesWorkingTree, false);

  const compound = analyzeGitCommand('git commit --allow-empty -m "bump"; git push origin feat/demo');
  assert.deepEqual(compound.actions, ['commit', 'push']);

  assert.equal(pushTargetsProtectedBranch(['origin', 'master'], 'feat/demo'), true);
  assert.equal(pushTargetsProtectedBranch(['origin', 'HEAD:master'], 'feat/demo'), true);
  assert.equal(pushTargetsProtectedBranch(['origin', 'feat/demo:refs/heads/master'], 'feat/demo'), true);
  assert.equal(pushTargetsProtectedBranch([], 'master'), true);
  assert.equal(pushTargetsProtectedBranch(['--all'], 'feat/demo'), true);
  assert.equal(pushTargetsProtectedBranch(['--branches'], 'feat/demo'), true);
  assert.equal(pushTargetsProtectedBranch(['--force-with-lease', 'origin', 'master'], 'feat/demo'), true);
  assert.equal(pushTargetsProtectedBranch(['--signed', 'origin', 'master'], 'feat/demo'), true);
  assert.equal(pushTargetsProtectedBranch(['origin', '--delete', 'master'], 'feat/demo'), true);
  assert.equal(pushTargetsProtectedBranch(['-u', 'origin', 'feat/demo'], 'feat/demo'), false);
  assert.equal(pushTargetsProtectedBranch(['--force-with-lease', 'origin', 'feat/demo'], 'feat/demo'), false);
  assert.equal(pushTargetsProtectedBranch([], 'feat/demo'), false);
  assert.equal(pushTargetsProtectedBranch(['origin', '--delete', 'feat/demo'], 'master'), false);
  assert.equal(pushTargetsProtectedBranch(['origin', ':feat/demo'], 'master'), false);
});

test('qa-gate enforces protected master branch, Layer-1 + review sign-off, and blocks bypass patterns', () => {
  const root = mkdtempSync(join(tmpdir(), 'qa-gate-test-'));
  const repoDir = join(root, 'work');

  try {
    mkdirSync(repoDir);
    execFileSync('git', ['init', '-b', 'master'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: repoDir, stdio: 'ignore' });

    const routesDir = join(repoDir, 'server', 'src', 'routes');
    mkdirSync(routesDir, { recursive: true });
    writeFileSync(join(routesDir, 'ok-routes.ts'), 'export const ok = 1;\n');
    writeFileSync(join(routesDir, 'other-routes.ts'), 'export const other = 1;\n');
    execFileSync('git', ['add', '-A'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['update-ref', 'refs/remotes/origin/master', 'HEAD'], {
      cwd: repoDir,
      stdio: 'ignore',
    });

    // 0. Direct commit or push on protected master branch is blocked (including quote/flag/ordering bypasses)
    const blockedMasterCommit = evaluateToolCall({ commandLine: 'git commit -m "direct"', cwd: repoDir });
    assert.equal(blockedMasterCommit.decision, 'deny');
    assert.match(blockedMasterCommit.reason, /protected branch `master`/);

    const blockedPostCommitBranch = evaluateToolCall({
      commandLine: 'git commit -m "direct"; git checkout -b feat/after',
      cwd: repoDir,
    });
    assert.equal(blockedPostCommitBranch.decision, 'deny');
    assert.match(blockedPostCommitBranch.reason, /protected branch `master`/);

    const blockedMasterPush = evaluateToolCall({ commandLine: 'git push origin master', cwd: repoDir });
    assert.equal(blockedMasterPush.decision, 'deny');
    assert.match(blockedMasterPush.reason, /protected branch/);

    assert.equal(
      evaluateToolCall({ commandLine: 'git push origin "master"', cwd: repoDir }).decision,
      'deny',
    );
    assert.equal(
      evaluateToolCall({ commandLine: "git push origin 'HEAD:master'", cwd: repoDir }).decision,
      'deny',
    );
    assert.equal(
      evaluateToolCall({ commandLine: 'git push --force-with-lease origin master', cwd: repoDir }).decision,
      'deny',
    );
    assert.equal(
      evaluateToolCall({ commandLine: 'git push --signed origin master', cwd: repoDir }).decision,
      'deny',
    );
    assert.equal(
      evaluateToolCall({ commandLine: 'git push --branches', cwd: repoDir }).decision,
      'deny',
    );

    // Remote feature-branch deletion while on master is allowed
    assert.equal(
      evaluateToolCall({ commandLine: 'git push origin --delete feat/merged', cwd: repoDir }).decision,
      'allow',
    );

    // Switch to a feature branch for normal PR workflow tests
    execFileSync('git', ['checkout', '-b', 'feat/demo'], { cwd: repoDir, stdio: 'ignore' });

    // Switching back to master inside a compound command is blocked
    assert.equal(
      evaluateToolCall({ commandLine: 'git checkout master; git commit -m "direct"', cwd: repoDir }).decision,
      'deny',
    );
    assert.equal(
      evaluateToolCall({ commandLine: 'git switch master; git push', cwd: repoDir }).decision,
      'deny',
    );

    // 1. Layer-1 blocker in unstaged file caught when using `git commit -am`
    writeFileSync(join(routesDir, 'ok-routes.ts'), 'export const bad = () => prisma.user.findMany();\n');
    const blockedAm = evaluateToolCall({ commandLine: 'git commit -am "bad"', cwd: repoDir });
    assert.equal(blockedAm.decision, 'deny');
    assert.match(blockedAm.reason, /Layer-1 static check/);

    // 2. Subdirectory cwd still checks repo files properly
    const subQa = runQaCheck({ mode: 'diff', cwd: routesDir });
    assert.equal(subQa.ok, false);
    assert.ok(subQa.errors.some((e) => e.rule === 'arch/no-prisma-in-routes'));

    // 3. Stage clean A and sign off; then edit unstaged B and run `git add other-routes.ts; git commit` -> must DENY
    writeFileSync(join(routesDir, 'ok-routes.ts'), 'export const ok = 2;\r\n');
    execFileSync('git', ['add', 'server/src/routes/ok-routes.ts'], { cwd: repoDir, stdio: 'ignore' });
    assert.equal(markDiffReviewed(repoDir).ok, true);

    writeFileSync(join(routesDir, 'other-routes.ts'), 'export const other = 2;\n');
    const bypassAddCommit = evaluateToolCall({
      commandLine: 'git add server/src/routes/other-routes.ts; git commit -m "sneak"',
      cwd: repoDir,
    });
    assert.equal(bypassAddCommit.decision, 'deny');
    assert.match(bypassAddCommit.reason, /qa-review/);

    // 4. Sign off full diff -> commit allowed, feature branch push allowed automatically (CRLF->LF safe),
    //    but direct push to master from feature branch is still blocked
    execFileSync('git', ['add', '-A'], { cwd: repoDir, stdio: 'ignore' });
    assert.equal(markDiffReviewed(repoDir).ok, true);
    assert.equal(evaluateToolCall({ commandLine: 'git commit -m "good"', cwd: repoDir }).decision, 'allow');

    execFileSync('git', ['commit', '-m', 'good'], { cwd: repoDir, stdio: 'ignore' });
    assert.equal(evaluateToolCall({ commandLine: 'git push -u origin feat/demo', cwd: repoDir }).decision, 'allow');
    assert.equal(evaluateToolCall({ commandLine: 'git push origin HEAD:master', cwd: repoDir }).decision, 'deny');

    // 5. Add an unreviewed commit -> both plain `git push` AND compound `git commit --allow-empty; git push` denied
    writeFileSync(join(routesDir, 'ok-routes.ts'), 'export const ok = 3;\n');
    execFileSync('git', ['add', '-A'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'unreviewed'], { cwd: repoDir, stdio: 'ignore' });

    const deniedPush = evaluateToolCall({ commandLine: 'git push -u origin feat/demo', cwd: repoDir });
    assert.equal(deniedPush.decision, 'deny');

    const deniedCompound = evaluateToolCall({
      commandLine: 'git commit --allow-empty -m "noop"; git push -u origin feat/demo',
      cwd: repoDir,
    });
    assert.equal(deniedCompound.decision, 'deny');
    assert.match(deniedCompound.reason, /git push/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('.agents/hooks.json is valid and subprocess stdin/stdout emits strict protojson', () => {
  const repoRoot = resolve(import.meta.dirname, '..');
  const hooksPath = resolve(repoRoot, '.agents', 'hooks.json');
  const parsed = JSON.parse(readFileSync(hooksPath, 'utf8'));
  const preTool = parsed['qa-commit-push-gate']?.PreToolUse?.[0];
  assert.equal(preTool?.matcher, 'run_command');
  assert.equal(preTool?.hooks?.[0]?.command, 'node ../scripts/qa-gate.mjs');

  const benignOut = execFileSync('node', ['../scripts/qa-gate.mjs'], {
    cwd: resolve(repoRoot, '.agents'),
    input: JSON.stringify({ toolCall: { name: 'run_command', args: { CommandLine: 'git status' } }, cwd: repoRoot }),
    encoding: 'utf8',
  });
  assert.deepEqual(JSON.parse(benignOut), {});
});
