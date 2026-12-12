import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { runCcNexsCommand } from './cc-nexs-cli.mjs';
import { createProgressV2, writeProgressV2 } from './progress-v2.mjs';

test('planning inventory is scoped, uses cached refs and reveals no credential, command, or URL', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'cc-nexs-env-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const app = join(cwd, 'app');
  mkdirSync(join(app, '.cc-nexs/verify'), { recursive: true });
  const git = (...args) => execFileSync('git', ['-C', app, ...args], { encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  git('config', 'user.name', 'Local test');
  git('config', 'user.email', 'test@example.invalid');
  git('commit', '--allow-empty', '-qm', 'base');
  git('branch', 'test');
  writeFileSync(join(app, '.cc-nexs/verify/README.md'), 'Consumer workflow');
  git('add', '.cc-nexs/verify/README.md');
  git('commit', '-qm', 'guide');
  mkdirSync(join(cwd, '.cc-nexs/verify/app'), { recursive: true });
  writeFileSync(join(cwd, '.cc-nexs/verify/app/README.md'), 'secondary');
  writeFileSync(join(cwd, '.cc-nexs/workspace.json'), JSON.stringify({
    version: 1, docs_repository: 'docs',
    repositories: [{ id: 'app', path: 'app', test_branch: 'test', test_cmd: 'hidden-value' },
      { id: 'docs', path: 'docs' }, { id: 'other', path: 'other' }],
  }));
  writeFileSync(join(cwd, 'cc-nexs.config.json'), JSON.stringify({ release: { test: {
    driver: { command: 'hidden-value' }, credential_ref: 'keychain:hidden-value/account',
    app_url: 'https://test.invalid/?hidden-value', allowed_hosts: ['test.invalid', 'user:hidden-value@example.invalid'],
  } } }));
  const file = join(cwd, 'progress.json');
  const progress = createProgressV2({ featureId: '01', featureSlug: 'report', preset: 'preset-standard' });
  progress.repositories = { app: { branch: 'feature/01-report', worktree: 'app', base_commit: git('rev-parse', 'HEAD') }, docs: { worktree: 'docs', branch: 'feature/01-report' } };
  writeProgressV2(file, progress);
  const before = readFileSync(file, 'utf8');
  const inspect = () => runCcNexsCommand(['environment', '01', '--progress', file], { cwd });
  const result = inspect();
  assert.equal(result.repositories.length, 1);
  assert.equal(result.repositories[0].guide.source, 'base');
  assert.equal(result.repositories[0].cached_base_commits_missing_from_test, 1);
  assert.deepEqual(result.repositories[0].configured_checks, ['test_cmd']);
  assert.equal(result.release_driver, true);
  assert.deepEqual(result.allowed_hosts, ['test.invalid']);
  assert.doesNotMatch(JSON.stringify(result), /hidden-value/);
  assert.equal(readFileSync(file, 'utf8'), before);
  progress.delivery.test.target = { environment: 'test-alt', branches: { app: 'qa' }, allowed_hosts: ['qa.invalid'] };
  writeProgressV2(file, progress);
  const switched = inspect();
  assert.equal(switched.repositories[0].test_branch, 'qa');
  assert.equal(switched.repositories[0].cached_base_commits_missing_from_test, null);
  assert.deepEqual(switched.allowed_hosts, ['qa.invalid']);
});
