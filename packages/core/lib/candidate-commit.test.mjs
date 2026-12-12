import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { runCcNexsCommand } from './cc-nexs-cli.mjs';
import { planApprovalBinding } from './plan-contract.mjs';
import { reviewRequirement } from './review-policy.mjs';
import { createProgressV2, readProgressV2, writeProgressV2 } from './progress-v2.mjs';

const git = (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

test('commit-candidate commits declared paths from the assigned worktree and records the candidate', () => {
  const root = mkdtempSync(join(tmpdir(), 'cc-nexs-candidate-'));
  try {
    const code = join(root, 'code');
    mkdirSync(code);
    git(code, ['init', '-q', '-b', 'master']);
    git(code, ['config', 'user.name', 'tester']);
    git(code, ['config', 'user.email', 'tester@example.invalid']);
    writeFileSync(join(code, 'app.txt'), 'one\n');
    git(code, ['add', '.']);
    git(code, ['commit', '-q', '-m', 'init']);
    const worktree = join(root, '.worktrees', 'h-1', 'code');
    git(code, ['worktree', 'add', '-q', '-b', 'hotfix/h-1', worktree]);
    const dir = join(root, '.cc-nexs', 'hotfixes', 'h-1');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(root, '.cc-nexs', 'workspace.json'), `${JSON.stringify({ version: 1, repositories: [{ id: 'code', path: 'code', base_branch: 'master' }] })}\n`);
    const progress = createProgressV2({ featureId: 'h-1', featureSlug: 'h-1', preset: 'preset-standard', mode: 'hotfix', repositories: ['code'] });
    progress.repositories.code = { branch: 'hotfix/h-1', worktree: join('.worktrees', 'h-1', 'code'), base_branch: 'master', candidate: null };
    const file = join(dir, 'progress.json');
    writeProgressV2(file, progress);
    writeFileSync(join(worktree, 'app.txt'), 'two\n');
    writeFileSync(join(worktree, 'stray.txt'), 'not declared\n');
    const args = ['commit-candidate', 'h-1', '--progress', file, '--message', 'fix: two'];
    assert.throws(() => runCcNexsCommand([...args, '--path', 'app.txt'], { cwd: root }), /requires --repo/);
    assert.throws(() => runCcNexsCommand([...args, '--repo', 'web', '--path', 'app.txt'], { cwd: root }), /no assigned worktree.*assigned: code/);
    const result = runCcNexsCommand([...args, '--repo', 'code', '--path', 'app.txt'], { cwd: root });
    assert.equal(result.candidateRef, 'refs/cc-nexs/candidates/h-1/code');
    assert.deepEqual(result.staged, ['app.txt']);
    assert.equal(git(code, ['rev-parse', result.candidateRef]), result.commit);
    assert.equal(git(worktree, ['status', '--porcelain']), '?? stray.txt', 'undeclared files stay out of the candidate');
    assert.equal(readProgressV2(file).repositories.code.candidate.ref, result.candidateRef);
    const unicode = '示例 空格.txt';
    writeFileSync(join(worktree, unicode), 'example\n');
    assert.deepEqual(runCcNexsCommand([...args, '--repo', 'code', '--path', unicode], { cwd: root }).staged, [unicode]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('Lean risk follows the full candidate diff across repairs, renames and reversions', () => {
  const root = mkdtempSync(join(tmpdir(), 'cc-nexs-candidate-risk-'));
  try {
    const code = join(root, 'api');
    mkdirSync(join(code, 'src', 'auth'), { recursive: true });
    git(code, ['init', '-q', '-b', 'main']);
    git(code, ['config', 'user.name', 'tester']);
    git(code, ['config', 'user.email', 'tester@example.invalid']);
    const sensitive = 'src/auth/login.js';
    writeFileSync(join(code, sensitive), 'before\n');
    git(code, ['add', '.']);
    git(code, ['commit', '-qm', 'initial']);
    const base = git(code, ['rev-parse', 'HEAD']);
    const worktree = join(root, '.worktrees/01-demo/api');
    git(code, ['worktree', 'add', '-q', '-b', 'feature/01-demo', worktree]);
    const dir = join(root, '.cc-nexs');
    mkdirSync(dir);
    writeFileSync(join(dir, 'workspace.json'), JSON.stringify({ version: 1, repositories: [{ id: 'api', path: 'api', base_branch: 'main' }] }));
    const file = join(dir, 'progress.json');
    const progress = createProgressV2({ featureId: '01', featureSlug: 'demo', preset: 'preset-standard' });
    progress.repositories.api = { branch: 'feature/01-demo', worktree: '.worktrees/01-demo/api', base_commit: base };
    writeProgressV2(file, progress);
    const commit = (...paths) => runCcNexsCommand(['commit-candidate', '01', '--progress', file, '--message', 'fix: demo', '--repo', 'api',
      ...paths.flatMap(path => ['--path', path])], { cwd: root });
    writeFileSync(join(worktree, sensitive), 'after\n');
    assert.throws(() => commit(sensitive), /has not passed Gateway A/);
    assert.equal(git(worktree, ['diff', '--cached', '--name-only']), '');
    writeFileSync(join(dir, 'requirements.md'), '| AC-001 | Update login |\n');
    writeFileSync(join(dir, 'plan.md'), [
      '<!-- APPROVAL-SCOPE START -->', '- risk_tier: medium', '- test_delivery.api: deploy',
      '| T-001 | AC-001 | api | src/auth/login.js app.js login.js | Update login |',
      '<!-- APPROVAL-SCOPE END -->',
    ].join('\n'));
    progress.gates.plan = { approved: true, binding: planApprovalBinding(dir) };
    writeProgressV2(file, progress);
    commit(sensitive);
    writeFileSync(join(worktree, 'app.js'), 'repair\n');
    assert.deepEqual(commit('app.js').staged, ['app.js']);
    const repaired = readProgressV2(file);
    assert.deepEqual(repaired.repositories.api.candidate.paths, ['app.js', sensitive]);
    assert.deepEqual(repaired.events.at(-1).data.paths, ['app.js']);
    assert.equal(reviewRequirement(repaired).required, true);
    writeFileSync(join(worktree, sensitive), 'before\n');
    commit(sensitive);
    assert.equal(reviewRequirement(readProgressV2(file)).required, false, 'a reverted sensitive edit is absent from the final diff');
    renameSync(join(worktree, sensitive), join(worktree, 'login.js'));
    commit(sensitive, 'login.js');
    assert.equal(reviewRequirement(readProgressV2(file)).required, true, 'moving a file out of auth still touches auth');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
