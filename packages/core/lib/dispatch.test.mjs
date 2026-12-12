import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { runCcNexsCommand } from './cc-nexs-cli.mjs';
import { createProgressV2, writeProgressV2 } from './progress-v2.mjs';

test('dispatch resolves role models from the task without a request file and records the result', () => {
  const root = mkdtempSync(join(tmpdir(), 'cc-nexs-dispatch-'));
  const saved = process.env.CC_NEXS_PLUGIN_ROOT;
  process.env.CC_NEXS_PLUGIN_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'preset-standard');
  try {
    const dir = join(root, '.cc-nexs', 'hotfixes', 'h-1');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(root, '.cc-nexs', 'workspace.json'), `${JSON.stringify({ version: 1, repositories: [{ id: 'code', path: 'code', base_branch: 'master' }] })}\n`);
    writeFileSync(join(root, '.cc-nexs', 'overlay.yml'), 'models:\n  roles:\n    hotfix-developer:\n      codex:\n        model: dev-model\n        effort: high\n');
    const progress = createProgressV2({ featureId: 'h-1', featureSlug: 'h-1', preset: 'preset-standard', mode: 'hotfix' });
    writeProgressV2(join(dir, 'progress.json'), progress);
    const args = ['h-1', '--runtime', 'codex', '--progress', join(dir, 'progress.json')];
    assert.throws(() => runCcNexsCommand(['dispatch', ...args, '--role', 'hotfix-developer'], { cwd: root }), /requires --reason/);
    const result = runCcNexsCommand(['dispatch', ...args, '--role', 'hotfix-developer', '--role', 'hotfix-verifier', '--reason', 'bound two-file fix'], { cwd: root });
    assert.equal(result.kind, 'dispatch');
    assert.deepEqual(result.rows.map((row) => row.role), ['hotfix-developer', 'hotfix-verifier']);
    assert.equal(result.rows[0].model, 'dev-model');
    assert.equal(result.rows[0].effort, 'high');
    const recorded = runCcNexsCommand(['dispatch-result', ...args, '--batch', result.batch, '--role', 'hotfix-developer', '--outcome', 'succeeded', '--evidence', 'developer returned a candidate'], { cwd: root });
    assert.equal(recorded.outcome, 'succeeded');
  } finally {
    if (saved === undefined) delete process.env.CC_NEXS_PLUGIN_ROOT; else process.env.CC_NEXS_PLUGIN_ROOT = saved;
    rmSync(root, { recursive: true, force: true });
  }
});

test('the bundled preset resolves roles across hosts without plugin environment variables and preserves feature pins', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cc-nexs-dispatch-bundled-'));
  const directory = join(root, '.cc-nexs', 'task');
  mkdirSync(directory, { recursive: true });
  const variables = ['CC_NEXS_PLUGIN_ROOT', 'CLAUDE_PLUGIN_ROOT', 'CODEX_PLUGIN_ROOT', 'PLUGIN_ROOT', 'CC_NEXS_PRESETS_DIR'];
  const saved = variables.map(name => process.env[name]);
  variables.forEach(name => delete process.env[name]);
  t.after(() => {
    variables.forEach((name, i) => { if (saved[i] !== undefined) process.env[name] = saved[i]; });
    rmSync(root, { recursive: true, force: true });
  });
  writeFileSync(join(root, '.cc-nexs', 'workspace.json'), JSON.stringify({ version: 1, repositories: [{ id: 'code', path: 'code' }] }));
  writeFileSync(join(root, '.cc-nexs', 'overlay.json'), JSON.stringify({ models: { profiles: { team: { codex: { model: 'team-model' } } } } }));
  writeFileSync(join(root, 'cc-nexs.config.json'), JSON.stringify({ preset: 'preset-standard' }));
  const path = join(directory, 'progress.json');
  const dispatch = (role, runtime) => runCcNexsCommand(['dispatch', '01', '--runtime', runtime, '--progress', path, '--role', role, '--reason', 'test routing'], { cwd: root }).rows[0];
  for (const [mode, role] of [['lean', 'lean-planner'], ['hotfix', 'hotfix-developer']]) {
    writeProgressV2(path, createProgressV2({ featureId: '01', featureSlug: 'fixture', preset: 'preset-standard', mode }));
    writeFileSync(join(directory, 'config.json'), JSON.stringify({ mode, risk_tier: 'medium' }));
    for (const runtime of ['claude', 'codex', 'pi']) {
      const row = dispatch(role, runtime);
      assert.equal(row.feature_override, false);
      assert.equal(row.profile, 'balanced');
      assert.equal(row.risk_tier, 'medium');
    }
    writeFileSync(join(directory, 'config.json'), JSON.stringify({ mode, risk_tier: 'high', models: { roles: { [role]: 'team' } } }));
    const pinned = dispatch(role, 'codex');
    assert.equal(pinned.feature_override, true);
    assert.equal(pinned.model, 'team-model');
    assert.equal(pinned.profile, 'team');
    assert.equal(pinned.risk_tier, 'high');
    assert.equal(pinned.execution, 'isolated');
  }
  writeFileSync(join(root, 'cc-nexs.config.json'), JSON.stringify({ preset: 'private' }));
  assert.throws(() => dispatch('hotfix-developer', 'codex'), /preset_path/);
});
