import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { resolveFeatureProgress } from './approval-command.mjs';
import { runCcNexsCommand } from './cc-nexs-cli.mjs';
import { finalizeDocs } from './docs-finalize.mjs';
import { readProgressV2, writeProgressV2 } from './progress-v2.mjs';

const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'cc-nexs-lean-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, '.cc-nexs'));
  const repositories = ['docs', 'api'].map(id => {
    const local = join(root, id), remote = local + '.git';
    git(root, 'init', '--bare', remote);
    git(root, 'init', '-b', 'main', local);
    git(local, 'config', 'user.name', 'Fixture');
    git(local, 'config', 'user.email', 'fixture@example.com');
    writeFileSync(join(local, 'README.md'), 'base\n');
    git(local, 'add', '.');
    git(local, 'commit', '-m', 'base');
    git(local, 'remote', 'add', 'origin', remote);
    git(local, 'push', 'origin', 'main');
    return { id, path: id, base_branch: 'main' };
  });
  writeFileSync(join(root, '.cc-nexs', 'workspace.json'), JSON.stringify({ version: 1, docs_repository: 'docs', repositories }));
  return root;
}

const init = (cwd, ...options) => runCcNexsCommand(['init-lean', 'search-page', '--description', '搜索 $&\nTest search', ...options], { cwd });

test('init-lean creates valid localized state and the reservation survives through final docs', t => {
  const root = fixture(t);
  writeFileSync(join(root, 'cc-nexs.config.json'), JSON.stringify({ language: 'zh-TW' }));
  const task = init(root, '--auto-plan', '--risk-tier=medium');
  const dir = dirname(task.progressFile);
  assert.deepEqual(task.feature, { id: '01', slug: 'search-page' });
  assert.equal(resolveFeatureProgress({ cwd: root, featureId: '01' }), task.progressFile);
  const progress = readProgressV2(task.progressFile);
  assert.equal(progress.state, 'INIT');
  assert.equal(progress.revision, 1);
  assert.equal(progress.events[0].type, 'workspace.worktrees_created');
  assert.equal(progress.repositories.docs.worktree, join('.worktrees', '01-search-page', 'docs'));
  assert.equal(progress.repositories.docs.base_commit, task.reservation.commit);
  assert.equal(progress.gates.plan.approved, false);
  const config = JSON.parse(readFileSync(join(dir, 'config.json')));
  assert.equal(config.auto_plan, true);
  assert.equal(config.risk_tier, 'medium');
  assert.match(readFileSync(task.document, 'utf8'), /^# 需求 — 01\.search-page\s+> 搜索 \$&\n> Test search/);
  assert.match(readFileSync(join(dir, 'plan.md'), 'utf8'), /01\.search-page/);
  assert.match(readFileSync(join(dir, 'progress.md'), 'utf8'), /updated_at: \d/);
  assert.equal(git(dir, 'status', '--porcelain', '--', 'README.md', '.cc-nexs-reservation.json'), '');
  assert.equal(git(join(root, 'docs.git'), 'ls-tree', '--name-only', 'main:doc/01.search-page'), '.cc-nexs-reservation.json\nREADME.md');
  progress.state = 'COMPLETE';
  progress.delivery.base.status = 'succeeded';
  writeProgressV2(task.progressFile, progress);
  assert.equal(finalizeDocs({ cwd: root, featureId: '01' }).status, 'merged');
  assert.match(git(join(root, 'docs.git'), 'show', 'main:doc/01.search-page/requirements.md'), /搜索/);
  assert.throws(() => init(root), /EEXIST|already exists/);
});

test('init-lean resumes the same task and can add only missing worktrees before plan review', t => {
  const root = fixture(t);
  const task = init(root, '--id=14.2');
  assert.match(readFileSync(task.document, 'utf8'), /^# Requirements — 14\.2\.search-page/);
  writeFileSync(task.document, 'user edits\n');
  const next = init(root, '--id', '14.2', '--repos', 'docs,api,api');
  assert.equal(next.resumed, true);
  assert.deepEqual(next.assignments.map(repo => repo.repository), ['api']);
  assert.equal(readFileSync(next.document, 'utf8'), 'user edits\n');
  assert.equal(init(root, '--repos', 'api').feature.id, '14.2');
  const progress = readProgressV2(next.progressFile);
  assert.equal(progress.revision, 2);
  assert.equal(progress.repositories.api.branch, 'feature/14.2-search-page');
  assert.throws(() => init(root, '--auto-plan'), /cannot change/);
  assert.throws(() => init(next.assignments[0].worktree), /outside task worktrees/);
  assert.equal(git(join(root, 'docs.git'), 'rev-parse', 'main'), task.reservation.commit);
});

test('init-lean validates before reservation and a failed repository fetch resumes without consuming a second number', t => {
  const root = fixture(t);
  const docs = join(root, 'docs.git');
  const base = git(docs, 'rev-parse', 'main');
  assert.throws(() => init(root, '--repos', 'missing'), /unknown repositories/);
  assert.throws(() => init(root, '--risk-tier=unknown'), /risk_tier/);
  assert.throws(() => init(root, '--id', '../escape'), /invalid feature id/);
  assert.equal(git(docs, 'rev-parse', 'main'), base);
  const api = join(root, 'api');
  git(api, 'remote', 'set-url', 'origin', join(root, 'missing.git'));
  assert.throws(() => init(root, '--repos', 'api'), /retry with --id 01/);
  assert.equal(existsSync(join(root, '.worktrees', '01-search-page', 'docs')), false);
  const reservation = git(docs, 'rev-parse', 'main');
  assert.notEqual(reservation, base);
  git(api, 'remote', 'set-url', 'origin', api + '.git');
  assert.equal(init(root, '--repos', 'api').assignments.length, 2);
  assert.equal(git(docs, 'rev-parse', 'main'), reservation);
});

test('init-lean refuses a symbolic doc path before writing any reservation files', t => {
  const root = fixture(t);
  const docs = join(root, 'docs');
  const target = join(root, 'target');
  mkdirSync(target);
  symlinkSync(target, join(docs, 'doc'));
  git(docs, 'add', 'doc');
  git(docs, 'commit', '-m', 'link');
  git(docs, 'push', 'origin', 'main');
  assert.throws(() => init(root), /symlink/);
  assert.equal(existsSync(join(target, '01.search-page')), false);
});
