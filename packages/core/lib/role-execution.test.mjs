import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { roleExecution } from './role-execution.mjs';
import { runCcNexsCommand } from './cc-nexs-cli.mjs';
import { createProgressV2, writeProgressV2 } from './progress-v2.mjs';

const config = { mergedWorkflow: { delegation: 'adaptive' } };
const selection = { model: 'inherit', model_profile: 'balanced', model_routing: { risk_tier: 'medium' } };
const planner = { config, selection, role: 'lean-planner', difficulty: 'routine', progress: { mode: 'lean', state: 'INIT' } };

test('routine same-session scope stays behind the plan or hotfix binding', () => {
  const developer = { ...planner, role: 'lean-developer', progress: { mode: 'lean', state: 'PLAN_APPROVED' } };
  const hotfix = { ...planner, role: 'hotfix-developer', progress: { mode: 'hotfix', state: 'HOTFIX_IMPLEMENTING', hotfix: { severity: 'P2' } } };
  assert.equal(roleExecution(developer), 'isolated');
  assert.equal(roleExecution(hotfix), 'isolated');
  developer.progress.gates = { plan: { approved: true, binding: { risk_tier: 'medium' } } };
  hotfix.progress.hotfix.scope_binding = { hotfix_scope_sha256: 'scope' };
  for (const task of [planner, developer, hotfix]) {
    assert.equal(roleExecution(task), 'adaptive');
    for (const changes of [
      { difficulty: 'complex' }, { config: { mergedWorkflow: { delegation: 'isolated' } } },
      { selection: { ...selection, model: 'pinned' } },
      { selection: { ...selection, model_routing: { risk_tier: 'high' } } },
      { selection: { ...selection, model_routing: { risk_tier: 'medium', feature_override: true } } },
      { config: { ...config, overlay: { models: { profiles: { balanced: {} } } } } },
      { role: 'lean-plan-reviewer' }, { role: 'lean-reviewer' }, { role: 'hotfix-reviewer' },
      { role: 'lean-verifier' }, { role: 'hotfix-verifier' },
    ]) assert.equal(roleExecution({ ...task, ...changes }), 'isolated');
  }
  hotfix.progress.hotfix.severity = 'P1';
  assert.equal(roleExecution(hotfix), 'isolated');
});

test('all hosts receive the same choice and preserve private model settings', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'cc-nexs-role-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, '.cc-nexs'));
  writeFileSync(join(cwd, '.cc-nexs/workspace.json'), JSON.stringify({ version: 1, repositories: [{ id: 'app', path: 'app' }] }));
  const progress = join(cwd, 'progress.json');
  writeProgressV2(progress, createProgressV2({ featureId: '01', featureSlug: 'report', preset: 'preset-standard' }));
  for (const runtime of ['claude', 'codex', 'pi']) {
    const dispatch = () => runCcNexsCommand(['dispatch', '01', '--progress', progress, '--runtime', runtime, '--role', 'lean-planner', '--reason', 'plan an existing page change'], { cwd }).rows[0];
    const feature = join(cwd, 'config.json');
    writeFileSync(feature, JSON.stringify({ mode: 'lean' }));
    assert.equal(dispatch().execution, 'adaptive');
    const batch = runCcNexsCommand(['dispatch', '01', '--progress', progress, '--runtime', runtime,
      '--role', 'lean-planner', '--role', 'lean-plan-reviewer', '--reason', 'separate sessions'], { cwd });
    assert.deepEqual(batch.rows.map(row => row.execution), ['isolated', 'isolated']);
    writeFileSync(feature, JSON.stringify({ mode: 'lean', models: { roles: { 'lean-planner': 'balanced' } } }));
    assert.equal(dispatch().execution, 'isolated');
  }
});

test('conflicting initialization metadata and preflight advancement fail before touching a workspace', () => {
  assert.throws(() => runCcNexsCommand(['init-lean', 'x', '--risk-tier', 'high', '--risk-tier=low']), /duplicate/);
  assert.throws(() => runCcNexsCommand(['init-lean', 'x', '--id', '01', '--id=02']), /duplicate/);
  assert.throws(() => runCcNexsCommand(['init-lean', 'x', '--repos=,']), /repository ids/);
  assert.throws(() => runCcNexsCommand(['verify-local', '01', '--preflight', '--advance']), /preflight cannot advance/);
});
