import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { approveFeatureGate, resolveFeatureProgress } from './approval-command.mjs';
import { runCcNexsCommand } from './cc-nexs-cli.mjs';
import { runBaseRelease } from './base-release.mjs';
import { acquireTestReleaseLock } from './test-release.mjs';
import { hotfixScopeBinding } from './hotfix-contract.mjs';
import { assertPlanApprovalCurrent, planApprovalBinding } from './plan-contract.mjs';
import {
  appendMutationEvent,
  beginTestRelease,
  completeTestRelease,
  createProgressV2,
  readProgressV2,
  recordConsolidatedReview,
  recordLocalVerification,
  recordTestIntegration,
  recordTestVerification,
  writeProgressV2,
} from './progress-v2.mjs';

const HUMAN_SUMMARY = ['## 给人看的说明', '', 'The export finishes and the user downloads the file.', '', '- ui_change: no', ''];
const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function createFeature({ id = '01', mode = 'lean', state, worktree = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cc-nexs-approval-'));
  roots.push(root);
  mkdirSync(join(root, '.cc-nexs'), { recursive: true });
  copyFileSync(
    join(dirname(fileURLToPath(import.meta.url)), '../../preset-standard/preset.yml'),
    join(root, '.cc-nexs', 'preset.yml'),
  );
  writeFileSync(join(root, 'cc-nexs.config.yml'), 'preset_path: .cc-nexs\n');
  writeFileSync(join(root, '.cc-nexs', 'workspace.yml'), [
    'version: 1',
    'docs_repository: docs',
    'repositories:',
    '  - id: docs',
    '    path: all-docs',
    '    docs: true',
    '    base_branch: main',
    '  - id: api',
    '    path: api',
    '    base_branch: main',
    '    test_branch: test',
    '',
  ].join('\n'));
  const docs = worktree
    ? join(root, '.worktrees', `${id}-demo`, 'all-docs', 'doc', `${id}.demo`)
    : join(root, 'all-docs', 'doc', `${id}.demo`);
  mkdirSync(docs, { recursive: true });
  const progress = createProgressV2({
    featureId: id,
    featureSlug: 'demo',
    preset: 'preset-standard',
    mode,
    repositories: mode === 'lean' ? ['docs', 'api'] : [],
  });
  progress.state = state;
  const progressFile = join(docs, 'progress.json');
  writeProgressV2(progressFile, progress);
  writeFileSync(join(docs, 'progress.md'), progressMarkdown(state));
  if (mode === 'lean') {
    writeFileSync(join(docs, 'requirements.md'), '# Requirements\n\n| AC-ID | Then |\n|---|---|\n| AC-001 | works |\n');
    writeFileSync(join(docs, 'plan.md'), [
      '# Plan',
      '<!-- APPROVAL-SCOPE START -->',
      ...HUMAN_SUMMARY,
      '## Tasks',
      '| T-001 | AC-001 | api | candidate.txt |',
      '| Check | AC | Type | Command |',
      '|---|---|---|---|',
      '| LV-001 | AC-001 | compile | node build.mjs |',
      '',
      '| TV-001 | AC-001 |',
      '- risk_tier: medium',
      '- delivery_lane: fast-track',
      '- test_delivery.api: deploy',
      '<!-- APPROVAL-SCOPE END -->',
      '## Evidence',
      '',
    ].join('\n'));
    markPlanReviewed({ docs, progressFile });
  }
  if (mode === 'hotfix') {
    writeFileSync(join(docs, 'hotfix.md'), [
      '# Hotfix',
      '<!-- HOTFIX-SCOPE START -->',
      '- severity: P2',
      '- related_feature: -',
      '- intended_paths: src/a.ts',
      '- acceptance_contract_change: no',
      '- api_contract_change: no',
      '- database_schema_change: no',
      '- permission_model_change: no',
      '- broad_refactor: no',
      '- non_behavioral_change: no',
      '<!-- HOTFIX-SCOPE END -->',
      '## Gateway B 变更请求',
      '',
    ].join('\n'));
    const hotfixProgress = readProgressV2(progressFile);
    const binding = hotfixScopeBinding(docs);
    hotfixProgress.hotfix = {
      severity: 'P2', related_feature: null, scope_binding: binding,
      scope_bound_at: new Date().toISOString(), review_required: true,
    };
    writeProgressV2(progressFile, hotfixProgress);
  }
  return { root, docs, progressFile };
}

function progressMarkdown(state) {
  return [
    '## 当前状态',
    '',
    '```yaml',
    `current_state: ${state}`,
    'updated_at: null',
    '```',
    '',
    '## 历史轨迹',
    '',
    '- (尚无)',
    '',
  ].join('\n');
}

function markPlanReviewed({ docs, progressFile }, status = 'passed') {
  const progress = readProgressV2(progressFile);
  progress.plan_review = {
    status,
    plan_sha256: planApprovalBinding(docs, { requireRiskTier: true, requireDeliveryLane: true }).combined_sha256,
    rounds: 1,
    blocking_findings: status === 'blocked' ? ['P1: missing rollback'] : [],
  };
  writeProgressV2(progressFile, progress);
}

function writeLeanPlan(docs, scopeLines) {
  writeFileSync(join(docs, 'plan.md'), [
    '# Plan',
    '<!-- APPROVAL-SCOPE START -->',
    ...HUMAN_SUMMARY,
    ...scopeLines.flatMap(line => line.startsWith('| LV-')
      ? ['| Check | AC | Type | Command |', '|---|---|---|---|', line === '| LV-001 | AC-001 |' ? '| LV-001 | AC-001 | compile | node build.mjs |' : line, '']
      : [line]),
    '<!-- APPROVAL-SCOPE END -->',
    '',
  ].join('\n'));
}

function bindCandidate(fixture, repository = 'api', content = 'candidate\n') {
  const repo = join(fixture.root, repository);
  mkdirSync(repo, { recursive: true });
  for (const args of [
    ['init'],
    ['config', 'user.name', 'Approval Test'],
    ['config', 'user.email', 'approval@example.com'],
  ]) {
    const result = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
    if (result.status !== 0) throw new Error(result.stderr);
  }
  writeFileSync(join(repo, 'candidate.txt'), content);
  for (const args of [['add', 'candidate.txt'], ['commit', '-m', 'candidate']]) {
    const result = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
    if (result.status !== 0) throw new Error(result.stderr);
  }
  const commit = spawnSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout.trim();
  const candidateRef = `refs/cc-nexs/candidates/${repository}`;
  spawnSync('git', ['-C', repo, 'update-ref', candidateRef, commit], { encoding: 'utf8' });
  const progress = readProgressV2(fixture.progressFile);
  progress.repositories[repository] = {
    branch: 'feature/test', worktree: repository, base_branch: 'main', base_commit: commit,
    candidate: { commit: null, ref: candidateRef, paths: ['candidate.txt'] },
  };
  writeProgressV2(fixture.progressFile, progress);
  return commit;
}

test('feature resolution prefers the matching worktree and never another feature gate', () => {
  const fixture = createFeature({ id: '04', state: 'PLAN_PENDING_HUMAN', worktree: true });
  const other = join(fixture.root, 'all-docs', 'doc', '99.other');
  mkdirSync(other, { recursive: true });
  const otherProgress = createProgressV2({ featureId: '99', featureSlug: 'other', preset: 'preset-standard' });
  otherProgress.state = 'PLAN_PENDING_HUMAN';
  writeProgressV2(join(other, 'progress.json'), otherProgress);

  assert.equal(resolveFeatureProgress({ cwd: fixture.root, featureId: '04' }), fixture.progressFile);
});

test('terminal CLI executes the same deterministic approval path', () => {
  const fixture = createFeature({ id: '05', state: 'PLAN_PENDING_HUMAN' });
  const cli = join(dirname(fileURLToPath(import.meta.url)), 'cc-nexs-cli.mjs');
  const result = spawnSync(process.execPath, [
    cli,
    'approve-plan',
    '05',
    '--progress',
    fixture.progressFile,
    '--approver',
    'CLI User',
  ], { cwd: fixture.root, encoding: 'utf8' });

  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /cc-nexs PLAN approved/);
  assert.equal(readProgressV2(fixture.progressFile).gates.plan.approver, 'CLI User');
});

test('Lean Gateway A hashes requirements and plan scope before advancing', () => {
  const fixture = createFeature({ id: '20', mode: 'lean', state: 'PLAN_PENDING_HUMAN' });
  const result = approveFeatureGate({ cwd: fixture.root, featureId: '20', gate: 'plan', approver: 'Plan Owner' });
  const progress = readProgressV2(fixture.progressFile);

  assert.equal(result.state, 'PLAN_APPROVED');
  assert.equal(progress.gates.plan.approved, true);
  assert.match(progress.gates.plan.binding.combined_sha256, /^[a-f0-9]{64}$/);
  assert.equal(progress.gates.plan.binding.risk_tier, 'medium');
  assert.equal(progress.gates.plan.binding.delivery_lane, 'fast-track');
  assert.deepEqual(progress.gates.plan.binding.test_delivery, { api: 'deploy' });
  assert.equal(progress.gates.plan.binding.delivery_contract_version, 2);
  assert.deepEqual(progress.gates.plan.binding.test_targets, { api: 'test' });
  assert.deepEqual(progress.events.map((event) => event.type), ['gate.approved', 'state.transition']);
});

test('Lean Gateway A requires a plan review bound to the exact plan and full requirement traceability', () => {
  const fixture = createFeature({ id: '20r', mode: 'lean', state: 'PLAN_PENDING_HUMAN' });
  const approve = () => approveFeatureGate({ cwd: fixture.root, featureId: '20r', gate: 'plan', approver: 'Plan Owner' });
  const scope = ['| T-001 | AC-001 | api | candidate.txt |', '| LV-001 | AC-001 |', '| TV-001 | AC-001 |', '- risk_tier: medium', '- delivery_lane: fast-track', '- test_delivery.api: deploy'];

  writeLeanPlan(fixture.docs, [...scope, '- note: changed after review']);
  assert.throws(approve, /recorded disposition for the current plan/);

  writeFileSync(join(fixture.docs, 'requirements.md'), '| AC-ID | Then |\n|---|---|\n| AC-001 | works |\n| AC-002 | audited |\n');
  writeLeanPlan(fixture.docs, scope);
  markPlanReviewed(fixture);
  assert.throws(approve, /does not trace every requirement \(task: AC-002; local or test check: AC-002\)/);

  // A local invariant and client journey use different forms of proof.
  writeLeanPlan(fixture.docs, ['| T-001 | AC-001, AC-002 | api | candidate.txt |', '| LV-001 | AC-001 |', '| TV-002a | AC-002 |', ...scope.slice(3)]);
  markPlanReviewed(fixture, 'blocked');
  const approved = approveFeatureGate({ cwd: fixture.root, featureId: '20r', gate: 'plan', approver: 'Plan Owner' });
  assert.equal(approved.state, 'PLAN_APPROVED');
  assert.deepEqual(readProgressV2(fixture.progressFile).gates.plan.binding.plan_review, { status: 'blocked', rounds: 1, blocking_findings: ['P1: missing rollback'] });
});

test('plan review sends only a blocked first round back to the Planner', () => {
  const fixture = createFeature({ id: '20s', mode: 'lean', state: 'PLAN_REVIEWING' });
  const reset = readProgressV2(fixture.progressFile);
  reset.plan_review = null;
  writeProgressV2(fixture.progressFile, reset);
  const cli = join(dirname(fileURLToPath(import.meta.url)), 'cc-nexs-cli.mjs');
  const record = (...flags) => spawnSync(process.execPath, [cli, 'record-plan-review', '20s', '--progress', fixture.progressFile, ...flags], { cwd: fixture.root, encoding: 'utf8' });
  const setState = (state) => { const p = readProgressV2(fixture.progressFile); p.state = state; writeProgressV2(fixture.progressFile, p); };

  const first = record('--blocked', '--finding', 'P1: AC-001 has no rollback check');
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /plan review blocked \(round 1\)/);
  assert.equal(readProgressV2(fixture.progressFile).state, 'PLAN_REVIEW_BLOCKED');

  setState('PLAN_REVIEWING');
  assert.equal(record('--blocked', '--finding', 'P1: still no rollback check').status, 0);
  assert.equal(readProgressV2(fixture.progressFile).state, 'PLAN_PENDING_HUMAN');

  // A plan edited at Gateway A can be reviewed again without reopening the revision loop.
  const third = record('--passed');
  assert.equal(third.status, 0, third.stderr);
  const saved = readProgressV2(fixture.progressFile);
  assert.equal(saved.state, 'PLAN_PENDING_HUMAN');
  assert.equal(saved.plan_review.rounds, 3);

  setState('IMPLEMENTING');
  assert.match(record('--passed').stderr, /plan review requires PLANNING, PLAN_REVIEWING, or PLAN_PENDING_HUMAN/);
});

test('only a low or medium plan may skip the independent plan review', () => {
  const fixture = createFeature({ id: '20k', mode: 'lean', state: 'PLANNING' });
  const reset = readProgressV2(fixture.progressFile);
  reset.plan_review = null;
  writeProgressV2(fixture.progressFile, reset);
  const cli = join(dirname(fileURLToPath(import.meta.url)), 'cc-nexs-cli.mjs');
  const record = (...flags) => spawnSync(process.execPath, [cli, 'record-plan-review', '20k', '--progress', fixture.progressFile, ...flags], { cwd: fixture.root, encoding: 'utf8' });

  assert.match(record('--skipped').stderr, /skipped plan review requires a reason/);
  assert.match(record('--passed', '--reason', 'x').stderr, /--reason is only valid with --skipped/);
  const skipped = record('--skipped', '--reason', 'user-authored medium plan; the human reviews it at Gateway A');
  assert.equal(skipped.status, 0, skipped.stderr);
  const saved = readProgressV2(fixture.progressFile);
  assert.equal(saved.state, 'PLAN_PENDING_HUMAN');
  assert.equal(saved.plan_review.status, 'skipped');
  assert.equal(saved.plan_review.rounds, 0);
  assert.equal(approveFeatureGate({ cwd: fixture.root, featureId: '20k', gate: 'plan', approver: 'Plan Owner' }).state, 'PLAN_APPROVED');

  const high = createFeature({ id: '20h', mode: 'lean', state: 'PLANNING' });
  writeLeanPlan(high.docs, ['| T-001 | AC-001 | api | candidate.txt |', '| LV-001 | AC-001 |', '| TV-001 | AC-001 |', '- risk_tier: high', '- delivery_lane: standard', '- test_delivery.api: deploy']);
  const refused = spawnSync(process.execPath, [cli, 'record-plan-review', '20h', '--progress', high.progressFile, '--skipped', '--reason', 'small'], { cwd: high.root, encoding: 'utf8' });
  assert.match(refused.stderr, /a high plan requires an independent plan review/);
  assert.match(spawnSync(process.execPath, [cli, 'record-review', '20h', '--progress', high.progressFile, '--skipped'], { cwd: high.root, encoding: 'utf8' }).stderr, /does not accept --skipped/);
});

test('a high plan keeps its passed review across edits outside the requirements, tasks and classification', () => {
  const high = createFeature({ id: '20c', mode: 'lean', state: 'PLAN_REVIEWING' });
  const reset = readProgressV2(high.progressFile);
  reset.plan_review = null;
  writeProgressV2(high.progressFile, reset);
  const cli = join(dirname(fileURLToPath(import.meta.url)), 'cc-nexs-cli.mjs');
  const record = (...flags) => spawnSync(process.execPath, [cli, 'record-plan-review', '20c', '--progress', high.progressFile, ...flags], { cwd: high.root, encoding: 'utf8' });
  const setState = (state) => { const p = readProgressV2(high.progressFile); p.state = state; writeProgressV2(high.progressFile, p); };
  const plan = (lv, prose = 'Design: reuse the export service.') => writeLeanPlan(high.docs, [prose, '| T-001 | AC-001 | api | api/src/export.ts |', lv, '| TV-001 | AC-001 |', '- risk_tier: high', '- delivery_lane: standard', '- test_delivery.api: deploy']);
  plan('| LV-001 | AC-001 | targeted test | npm test |');
  assert.equal(record('--passed').status, 0);

  setState('PLANNING');
  plan('| LV-001 | AC-001 | targeted test | npm test -- export |', 'Design: reuse the export service and its retry.');
  const carried = record('--skipped', '--reason', 'only the LV command and design prose changed');
  assert.equal(carried.status, 0, carried.stderr);
  assert.equal(readProgressV2(high.progressFile).plan_review.carried, true);
  assert.equal(approveFeatureGate({ cwd: high.root, featureId: '20c', gate: 'plan', approver: 'Plan Owner' }).state, 'PLAN_APPROVED');

  const changedTasks = createFeature({ id: '20d', mode: 'lean', state: 'PLAN_REVIEWING' });
  const fresh = readProgressV2(changedTasks.progressFile);
  fresh.plan_review = null;
  writeProgressV2(changedTasks.progressFile, fresh);
  const recordD = (...flags) => spawnSync(process.execPath, [cli, 'record-plan-review', '20d', '--progress', changedTasks.progressFile, ...flags], { cwd: changedTasks.root, encoding: 'utf8' });
  writeLeanPlan(changedTasks.docs, ['| T-001 | AC-001 | api | api/src/export.ts |', '| LV-001 | AC-001 |', '| TV-001 | AC-001 |', '- risk_tier: high', '- delivery_lane: standard', '- test_delivery.api: deploy']);
  assert.equal(recordD('--passed').status, 0);
  const p = readProgressV2(changedTasks.progressFile); p.state = 'PLANNING'; writeProgressV2(changedTasks.progressFile, p);
  writeLeanPlan(changedTasks.docs, ['| T-001 | AC-001 | api | api/src/export.ts, api/src/billing/charge.ts |', '| LV-001 | AC-001 |', '| TV-001 | AC-001 |', '- risk_tier: high', '- delivery_lane: standard', '- test_delivery.api: deploy']);
  assert.match(recordD('--skipped', '--reason', 'small').stderr, /may skip a re-review only when the requirements, task table and classification lines are unchanged/);
});

test('approve-plan --auto passes Gateway A only for an eligible plan authorized at init', () => {
  const fixture = createFeature({ id: '20u', mode: 'lean', state: 'PLAN_PENDING_HUMAN' });
  const scope = (paths, risk = 'low', lane = 'fast-track') => ['| Task | AC | Repo | Paths |', '|---|---|---|---|', `| T-001 | AC-001 | api | ${paths} |`, '| LV-001 | AC-001 |', '| TV-001 | AC-001 |', `- risk_tier: ${risk}`, `- delivery_lane: ${lane}`, '- test_delivery.api: deploy'];
  const auto = () => approveFeatureGate({ cwd: fixture.root, featureId: '20u', gate: 'plan', auto: true });
  const config = join(fixture.docs, 'config.json');

  writeLeanPlan(fixture.docs, scope('`api/src/report/export.ts`'));
  markPlanReviewed(fixture);
  writeFileSync(config, JSON.stringify({ config_version: 2, mode: 'lean', risk_tier: 'auto' }));
  assert.throws(auto, /auto_plan is not true/);

  writeFileSync(config, JSON.stringify({ config_version: 2, mode: 'lean', risk_tier: 'auto', auto_plan: true }));
  writeLeanPlan(fixture.docs, scope('`api/src/report/export.ts`, `api/db/migration/V12__add_export.sql`'));
  markPlanReviewed(fixture);
  assert.throws(auto, /task paths need human review: api\/db\/migration\/V12__add_export.sql/);

  writeLeanPlan(fixture.docs, scope('`api/src/report/export.ts`', 'medium', 'standard'));
  markPlanReviewed(fixture);
  assert.throws(auto, /delivery_lane is standard, not fast-track/);

  writeLeanPlan(fixture.docs, scope('`api/src/report/export.ts`'));
  markPlanReviewed(fixture, 'blocked');
  assert.throws(auto, /plan review is blocked/);
  assert.throws(() => approveFeatureGate({ cwd: fixture.root, featureId: '20u', gate: 'release', auto: true }), /only valid for the plan gate/);
  assert.equal(readProgressV2(fixture.progressFile).state, 'PLAN_PENDING_HUMAN');

  markPlanReviewed(fixture);
  const approved = auto();
  assert.equal(approved.state, 'PLAN_APPROVED');
  const gate = readProgressV2(fixture.progressFile).gates.plan;
  assert.equal(gate.approver, 'auto-plan');
  assert.equal(gate.binding.auto_plan.authorization, 'init --auto-plan');
});

test('Lean Gateway A rejects incomplete or mistyped test delivery topology before approval', () => {
  const fixture = createFeature({ id: '20a', mode: 'lean', state: 'PLAN_PENDING_HUMAN' });
  const approve = () => approveFeatureGate({
    cwd: fixture.root,
    featureId: '20a',
    gate: 'plan',
    approver: 'Plan Owner',
  });

  writeLeanPlan(fixture.docs, [
    '- risk_tier: medium',
    '- delivery_lane: fast-track',
  ]);
  assert.throws(approve, /missing test_delivery coverage.*api/);

  writeLeanPlan(fixture.docs, [
    '- risk_tier: medium',
    '- delivery_lane: fast-track',
    '- test_delivery.api: deploy',
    '- test_delivery.typo: local',
  ]);
  assert.throws(approve, /unknown or unassigned test_delivery repositories: typo/);

  assert.equal(readProgressV2(fixture.progressFile).gates.plan.approved, false);
  assert.equal(readProgressV2(fixture.progressFile).state, 'PLAN_PENDING_HUMAN');
});

test('a plan that Gateway A would reject is corrected during planning, before the human is asked', () => {
  const fixture = createFeature({ id: '20p', mode: 'lean', state: 'PLANNING' });
  if (!existsSync(join(fixture.docs, 'requirements.md'))) writeFileSync(join(fixture.docs, 'requirements.md'), '# Requirements\n');
  writeLeanPlan(fixture.docs, [
    '- risk_tier: medium',
    '- delivery_lane: fast-track',
    '- test_delivery.api: deploy',
    '- test_delivery.docs: local',
  ]);
  const status = withPresetEnv(fixture, () => runCcNexsCommand(['status', '20p'], { cwd: fixture.root }));
  assert.equal(status.next.action, 'correct_plan');
  assert.match(status.next.issue, /unknown or unassigned test_delivery repositories: docs/);
  const valid = ['| T-001 | AC-001 | api | candidate.txt |', '| LV-001 | AC-001 |', '| TV-001 | AC-001 |', '- risk_tier: medium', '- delivery_lane: fast-track', '- test_delivery.api: deploy'];
  withPresetEnv(fixture, () => {
    const cli = (...args) => runCcNexsCommand(args, { cwd: fixture.root });
    assert.throws(() => cli('record-plan-review', '20p', '--skipped', '--reason', 'low risk'), /unknown or unassigned test_delivery repositories: docs/);
    writeLeanPlan(fixture.docs, valid);
    cli('record-plan-review', '20p', '--skipped', '--reason', 'low risk');
    assert.equal(readProgressV2(fixture.progressFile).state, 'PLAN_PENDING_HUMAN');
    writeLeanPlan(fixture.docs, [...valid, '- test_delivery.docs: local']);
    const broken = cli('status', '20p').next;
    assert.deepEqual([broken.next, broken.action], ['PLANNING', 'correct_plan'], 'a plan broken while waiting for approval goes back before the human is asked');
    writeLeanPlan(fixture.docs, [...valid, '- note: corrected after review']);
    const corrected = cli('status', '20p').next;
    assert.deepEqual([corrected.next, corrected.action], ['PLANNING', 'correct_plan'], 'a corrected plan is reviewed again, not sent for approval');
    assert.match(corrected.issue, /changed after its review/);
    cli('advance', '20p', '--from', 'PLAN_PENDING_HUMAN', '--to', 'PLANNING', '--reason', 'plan corrected');
    assert.equal(readProgressV2(fixture.progressFile).state, 'PLANNING');
  });
});

test('Lean Gateway A requires an explicit lane and a deployable test target', () => {
  const fixture = createFeature({ id: '20b', mode: 'lean', state: 'PLAN_PENDING_HUMAN' });
  const approve = () => approveFeatureGate({
    cwd: fixture.root,
    featureId: '20b',
    gate: 'plan',
    approver: 'Plan Owner',
  });

  writeLeanPlan(fixture.docs, [
    '- risk_tier: medium',
    '- test_delivery.api: deploy',
  ]);
  assert.throws(approve, /requires plan\.md delivery_lane/);

  writeLeanPlan(fixture.docs, [
    '- risk_tier: medium',
    '- delivery_lane: fast-track',
    '- test_delivery.api: local',
  ]);
  assert.throws(approve, /requires at least one assigned code repository.*deploy/);

  writeFileSync(join(fixture.root, '.cc-nexs', 'workspace.yml'), [
    'version: 1',
    'docs_repository: docs',
    'repositories:',
    '  - id: docs',
    '    path: all-docs',
    '    docs: true',
    '  - id: api',
    '    path: api',
    '',
  ].join('\n'));
  writeLeanPlan(fixture.docs, [
    '- risk_tier: medium',
    '- delivery_lane: fast-track',
    '- test_delivery.api: deploy',
  ]);
  assert.throws(approve, /api is marked deploy but has no test_branch/);
});

test('Lean Gateway A preserves already-approved legacy early-return compatibility', () => {
  const fixture = createFeature({ id: '20c', mode: 'lean', state: 'PLAN_APPROVED' });
  const progress = readProgressV2(fixture.progressFile);
  progress.gates.plan = {
    approved: true,
    approver: 'Legacy Owner',
    approved_at: new Date().toISOString(),
    binding: { combined_sha256: 'legacy' },
  };
  writeProgressV2(fixture.progressFile, progress);
  writeFileSync(join(fixture.root, '.cc-nexs', 'workspace.yml'), 'version: 1\n');
  writeLeanPlan(fixture.docs, ['- risk_tier: medium']);

  const result = approveFeatureGate({
    cwd: fixture.root,
    featureId: '20c',
    gate: 'plan',
    approver: 'New Owner',
  });

  assert.equal(result.alreadyApproved, true);
  assert.equal(result.approver, 'Legacy Owner');
  assert.equal(readProgressV2(fixture.progressFile).revision, progress.revision);
});

test('Lean Gateway A explicitly upgrades an approved v1 delivery contract with exact test targets', () => {
  const fixture = createFeature({ id: '20d', mode: 'lean', state: 'PLAN_APPROVED' });
  const progress = readProgressV2(fixture.progressFile);
  progress.gates.plan = {
    approved: true,
    approver: 'Legacy Owner',
    approved_at: new Date().toISOString(),
    binding: planApprovalBinding(fixture.docs, { requireRiskTier: true, requireDeliveryLane: true }),
  };
  writeProgressV2(fixture.progressFile, progress);

  const result = approveFeatureGate({
    cwd: fixture.root,
    featureId: '20d',
    gate: 'plan',
    approver: 'Target Owner',
  });
  const upgraded = readProgressV2(fixture.progressFile);
  assert.equal(result.alreadyApproved, false);
  assert.equal(upgraded.gates.plan.binding.delivery_contract_version, 2);
  assert.deepEqual(upgraded.gates.plan.binding.test_targets, { api: 'test' });
  assert.equal(upgraded.gates.plan.approver, 'Target Owner');

  const crashed = createFeature({ id: '20e', mode: 'lean', state: 'PLAN_PENDING_HUMAN' });
  const crashedProgress = readProgressV2(crashed.progressFile);
  crashedProgress.gates.plan = {
    approved: true,
    approver: 'Original Owner',
    approved_at: new Date().toISOString(),
    binding: planApprovalBinding(crashed.docs, { requireRiskTier: true, requireDeliveryLane: true }),
  };
  writeProgressV2(crashed.progressFile, crashedProgress);
  approveFeatureGate({ cwd: crashed.root, featureId: '20e', gate: 'plan', approver: 'Retry Owner' });
  const recovered = readProgressV2(crashed.progressFile);
  assert.equal(recovered.state, 'PLAN_APPROVED');
  assert.equal(recovered.gates.plan.binding.delivery_contract_version, 2);
  assert.deepEqual(recovered.gates.plan.binding.test_targets, { api: 'test' });
});

for (const initialReleaseState of ['RELEASE_PENDING_HUMAN', 'TEST_RELEASE']) test(`Lean Gateway B binds verified evidence from ${initialReleaseState}`, () => {
  const fixture = createFeature({ id: '21', mode: 'lean', state: 'PLAN_PENDING_HUMAN' });
  approveFeatureGate({ cwd: fixture.root, featureId: '21', gate: 'plan', approver: 'Plan Owner' });
  const source = { api: bindCandidate(fixture) };
  recordLocalVerification(fixture.progressFile, { source, status: 'passed', evidence: [{ check: 'LV-001', result: 'passed', command: 'node build.mjs', exit_code: 0, proof: 'regression passed' }] });
  recordConsolidatedReview(fixture.progressFile, { source, status: 'passed' });
  const release = beginTestRelease(fixture.progressFile, { source });
  recordTestIntegration(fixture.progressFile, {
    attemptId: release.attempt.id, repository: 'api', sourceCommit: source.api, targetBranch: 'test', integrationCommit: source.api,
  });
  completeTestRelease(fixture.progressFile, {
    attemptId: release.attempt.id,
    status: 'succeeded',
    pipeline: { id: 'p1' },
    deployment: { id: 'd1', environment: 'test' },
    environmentRevision: source,
  });
  recordTestVerification(fixture.progressFile, { attemptId: release.attempt.id, result: 'passed', evidence: ['test.json'] });
  const ready = readProgressV2(fixture.progressFile);
  ready.state = initialReleaseState;
  ready.change_requests = {
    current: 'gateway-b-1',
    items: [{
      id: 'gateway-b-1',
      kind: 'implementation',
      feedback: 'fix',
      affected_acs: ['AC-001'],
      paths: ['src/a.ts'],
      status: 'open',
      requested_by: 'owner',
      requested_at: new Date().toISOString(),
    }],
  };
  writeProgressV2(fixture.progressFile, ready);
  writeFileSync(join(fixture.docs, 'plan.md'), `${readFileSync(join(fixture.docs, 'plan.md'), 'utf8')}\n## Gateway B 变更请求\n\n| ID | 类型 | 提出人 | 影响 AC | 允许修改路径 | 意见 | 状态 |\n|---|---|---|---|---|---|---|\n| gateway-b-1 | implementation | owner | AC-001 | src/a.ts | fix | open |\n`);

  writeFileSync(join(fixture.root, 'api', 'candidate.txt'), 'moved candidate\n');
  for (const args of [['add', 'candidate.txt'], ['commit', '-m', 'moved candidate'], ['update-ref', 'refs/cc-nexs/candidates/api', 'HEAD']]) {
    const gitResult = spawnSync('git', ['-C', join(fixture.root, 'api'), ...args], { encoding: 'utf8' });
    if (gitResult.status !== 0) throw new Error(gitResult.stderr);
  }
  assert.throws(
    () => approveFeatureGate({ cwd: fixture.root, featureId: '21', gate: 'release', approver: 'Release Owner' }),
    /candidate ref moved after test verification/,
  );
  spawnSync('git', ['-C', join(fixture.root, 'api'), 'update-ref', 'refs/cc-nexs/candidates/api', source.api], { encoding: 'utf8' });

  const validLocal = readProgressV2(fixture.progressFile);
  const invalidLocal = structuredClone(validLocal);
  invalidLocal.local_verification.attempts.at(-1).evidence = [];
  writeProgressV2(fixture.progressFile, invalidLocal);
  assert.throws(() => approveFeatureGate({ cwd: fixture.root, featureId: '21', gate: 'release', approver: 'Release Owner' }), /structured evidence/);
  writeProgressV2(fixture.progressFile, structuredClone(validLocal));

  const result = approveFeatureGate({ cwd: fixture.root, featureId: '21', gate: 'release', approver: 'Release Owner' });
  const progress = readProgressV2(fixture.progressFile);
  assert.equal(result.state, 'RELEASE_PENDING_HUMAN');
  assert.equal(progress.gates.release.approved, true);
  assert.deepEqual(progress.gates.release.binding.source, source);
  assert.deepEqual(progress.gates.release.binding.base_targets, { api: 'main' });
  assert.equal(progress.gates.release.binding.test_attempt, release.attempt.id);
  assert.equal(progress.gates.release.binding.candidate_fingerprint, progress.review.candidate_fingerprint);
  assert.equal(progress.change_requests.current, null);
  assert.match(readFileSync(join(fixture.docs, 'plan.md'), 'utf8'), /gateway-b-1 .*\| approved \|/);

  progress.state = 'BASE_MERGING';
  writeProgressV2(fixture.progressFile, progress);
  const invalidBaseEvidence = structuredClone(progress);
  invalidBaseEvidence.local_verification.attempts.at(-1).evidence = [];
  writeProgressV2(fixture.progressFile, invalidBaseEvidence);
  assert.throws(() => approveFeatureGate({ cwd: fixture.root, featureId: '21', gate: 'release', approver: 'Release Owner' }), /structured evidence/);
  withPresetEnv(fixture, () => {
  assert.throws(() => runBaseRelease({ cwd: fixture.root, featureId: '21' }), /structured evidence/);
  });
  assert.equal(readProgressV2(fixture.progressFile).state, 'BASE_MERGE_BLOCKED');
  writeProgressV2(fixture.progressFile, structuredClone(progress));

  writeFileSync(join(fixture.root, '.cc-nexs', 'workspace.yml'), [
    'version: 1',
    'docs_repository: docs',
    'repositories:',
    '  - id: docs',
    '    path: all-docs',
    '    docs: true',
    '    base_branch: main',
    '  - id: api',
    '    path: api',
    '    base_branch: release',
    '    test_branch: test',
    '',
  ].join('\n'));
  withPresetEnv(fixture, () => {
  assert.throws(
    () => runBaseRelease({ cwd: fixture.root, featureId: '21' }),
    /workspace base branch changed after release approval for api/,
  );
  });
  assert.equal(readProgressV2(fixture.progressFile).state, 'BASE_MERGE_BLOCKED');
});

test('Lean release approval fails closed when approved plan scope changed', () => {
  const fixture = createFeature({ id: '22', mode: 'lean', state: 'PLAN_PENDING_HUMAN' });
  approveFeatureGate({ cwd: fixture.root, featureId: '22', gate: 'plan', approver: 'Plan Owner' });
  writeFileSync(join(fixture.docs, 'plan.md'), [
    '# Plan',
    '<!-- APPROVAL-SCOPE START -->',
    '- changed scope',
    '<!-- APPROVAL-SCOPE END -->',
  ].join('\n'));
  const changed = readProgressV2(fixture.progressFile);
  changed.state = 'RELEASE_PENDING_HUMAN';
  writeProgressV2(fixture.progressFile, changed);
  assert.throws(
    () => approveFeatureGate({ cwd: fixture.root, featureId: '22', gate: 'release', approver: 'Release Owner' }),
    /changed after Gateway A/,
  );
});

test('Hotfix Gateway B binds the same reviewed and test-verified feature candidate', () => {
  const fixture = createFeature({ id: '23', mode: 'hotfix', state: 'HOTFIX_RELEASE_PENDING_HUMAN' });
  const source = { api: bindCandidate(fixture, 'api', 'hotfix candidate\n') };
  recordLocalVerification(fixture.progressFile, { source, status: 'passed', evidence: [{ check: 'LV-001', result: 'passed', command: 'node build.mjs', exit_code: 0, proof: 'regression passed' }] });
  recordConsolidatedReview(fixture.progressFile, { source, status: 'passed' });
  const release = beginTestRelease(fixture.progressFile, { source });
  recordTestIntegration(fixture.progressFile, {
    attemptId: release.attempt.id, repository: 'api', sourceCommit: source.api, targetBranch: 'test', integrationCommit: source.api,
  });
  completeTestRelease(fixture.progressFile, {
    attemptId: release.attempt.id, status: 'succeeded', pipeline: { id: 'p-hotfix' },
    deployment: { id: 'd-hotfix', environment: 'test' }, environmentRevision: source,
  });
  recordTestVerification(fixture.progressFile, { attemptId: release.attempt.id, result: 'passed', evidence: ['repro passed'] });
  const ready = readProgressV2(fixture.progressFile);
  ready.state = 'HOTFIX_RELEASE_PENDING_HUMAN';
  writeProgressV2(fixture.progressFile, ready);

  approveFeatureGate({ cwd: fixture.root, featureId: '23', gate: 'release', approver: 'Hotfix Owner' });
  const approved = readProgressV2(fixture.progressFile);
  assert.equal(approved.gates.release.approved, true);
  assert.equal(approved.gates.release.binding.candidate_fingerprint, approved.review.candidate_fingerprint);
  assert.deepEqual(approved.gates.release.binding.base_targets, { api: 'main' });
  assert.equal(approved.gates.release.binding.hotfix_scope_binding, approved.hotfix.scope_binding.hotfix_scope_sha256);
});

test('Lean release approval needs no Review for a verified low-risk candidate unless the policy asks for one', () => {
  const fixture = createFeature({ id: '24', mode: 'lean', state: 'PLAN_PENDING_HUMAN' });
  approveFeatureGate({ cwd: fixture.root, featureId: '24', gate: 'plan', approver: 'Plan Owner' });
  const source = { api: bindCandidate(fixture, 'api', 'verified candidate\n') };
  recordLocalVerification(fixture.progressFile, { source, status: 'passed', evidence: [{ check: 'LV-001', result: 'passed', command: 'node build.mjs', exit_code: 0, proof: 'unit passed' }] });
  const release = beginTestRelease(fixture.progressFile, { source });
  recordTestIntegration(fixture.progressFile, {
    attemptId: release.attempt.id, repository: 'api', sourceCommit: source.api, targetBranch: 'test', integrationCommit: source.api,
  });
  completeTestRelease(fixture.progressFile, {
    attemptId: release.attempt.id, status: 'succeeded', pipeline: { id: 'p-24' },
    deployment: { id: 'd-24', environment: 'test' }, environmentRevision: source,
  });
  recordTestVerification(fixture.progressFile, { attemptId: release.attempt.id, result: 'passed', evidence: ['journeys passed'] });
  const ready = readProgressV2(fixture.progressFile);
  ready.state = 'RELEASE_PENDING_HUMAN';
  writeProgressV2(fixture.progressFile, ready);
  writeFileSync(join(fixture.root, 'cc-nexs.config.yml'), 'preset_path: .cc-nexs\nreview:\n  policy: always\n');
  withPresetEnv(fixture, () => assert.throws(
    () => approveFeatureGate({ cwd: fixture.root, featureId: '24', gate: 'release', approver: 'Release Owner' }),
    /requires a consolidated review for the tested candidate \(review.policy is always\)/,
  ));
  writeFileSync(join(fixture.root, 'cc-nexs.config.yml'), 'preset_path: .cc-nexs\n');
  withPresetEnv(fixture, () => approveFeatureGate({ cwd: fixture.root, featureId: '24', gate: 'release', approver: 'Release Owner' }));
  const approved = readProgressV2(fixture.progressFile);
  assert.equal(approved.gates.release.approved, true);
  assert.deepEqual(approved.gates.release.binding.review, { required: false, reasons: ['risk_tier is medium and no sensitive path changed'] });
});

const testException = {
  authorizationEvidence: 'User explicitly authorized this candidate to proceed to base and formal acceptance',
  reason: 'Test account permissions prevent the required acceptance path',
  environmentEvidence: 'Test administrator confirmed the missing role; request returned HTTP 403',
  rollbackEvidence: 'Revert to the recorded base commit; no data migration',
};

function withPresetEnv(fixture, fn) {
  const saved = process.env.CC_NEXS_PLUGIN_ROOT;
  try {
    process.env.CC_NEXS_PLUGIN_ROOT = join(fixture.root, '.cc-nexs');
    return fn();
  } finally {
    if (saved === undefined) delete process.env.CC_NEXS_PLUGIN_ROOT;
    else process.env.CC_NEXS_PLUGIN_ROOT = saved;
  }
}

function createEnvironmentBlockedCandidate(mode, id, { mergeTest = false } = {}) {
  const fixture = createFeature({ id, mode, state: mode === 'lean' ? 'PLAN_PENDING_HUMAN' : 'HOTFIX_TEST_VERIFYING' });
  if (mergeTest) {
    // Both files are in scope so the independent test-history check is exercised.
    const plan = join(fixture.docs, 'plan.md');
    writeFileSync(plan, readFileSync(plan, 'utf8').replace('| candidate.txt |', '| candidate.txt other-feature.txt |'));
    markPlanReviewed(fixture);
  }
  if (mode === 'lean') approveFeatureGate({ cwd: fixture.root, featureId: id, gate: 'plan', approver: 'Owner' });
  const base = bindCandidate(fixture);
  const repo = join(fixture.root, 'api');
  const git = (path, args) => {
    const result = spawnSync('git', ['-C', path, ...args], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
  };
  git(repo, ['branch', '-M', 'main']);
  git(repo, ['init', '--bare', join(fixture.root, 'remote.git')]);
  git(repo, ['remote', 'add', 'origin', join(fixture.root, 'remote.git')]);
  git(repo, ['push', 'origin', 'main']);
  const worktree = join(fixture.root, 'api-feature');
  git(repo, ['worktree', 'add', '-b', 'feature/test', worktree, 'main']);
  writeFileSync(join(worktree, 'candidate.txt'), 'fixed\n');
  git(worktree, ['add', 'candidate.txt']);
  git(worktree, ['commit', '-m', 'fix']);
  if (mergeTest) {
    const testWorktree = join(fixture.root, 'api-test');
    git(repo, ['worktree', 'add', '-b', 'test', testWorktree, 'main']);
    writeFileSync(join(testWorktree, 'other-feature.txt'), 'unreleased\n');
    git(testWorktree, ['add', 'other-feature.txt']);
    git(testWorktree, ['commit', '-m', 'other unreleased feature']);
    git(testWorktree, ['push', 'origin', 'test']);
    git(worktree, ['fetch', 'origin']);
    git(worktree, ['merge', '--no-edit', 'origin/test']);
  }
  const source = { api: git(worktree, ['rev-parse', 'HEAD']) };
  git(repo, ['update-ref', 'refs/cc-nexs/candidates/api', source.api]);
  const assigned = readProgressV2(fixture.progressFile);
  assigned.repositories.api.worktree = 'api-feature';
  writeProgressV2(fixture.progressFile, assigned);
  recordLocalVerification(fixture.progressFile, {
    source, status: 'passed', evidence: [{ check: 'LV-001', result: 'passed', command: 'node build.mjs', exit_code: 0, proof: 'regression passed' }],
  });
  recordConsolidatedReview(fixture.progressFile, { source, status: 'passed' });
  const { attempt } = beginTestRelease(fixture.progressFile, { source });
  recordTestIntegration(fixture.progressFile, {
    attemptId: attempt.id, repository: 'api', sourceCommit: source.api,
    targetBranch: 'test', targetBefore: base, integrationCommit: source.api,
  });
  completeTestRelease(fixture.progressFile, {
    attemptId: attempt.id, status: 'succeeded', pipeline: { id: 'pipeline-1' },
    deployment: { environment: 'test' }, environmentRevision: source,
  });
  recordTestVerification(fixture.progressFile, { attemptId: attempt.id, result: 'manual_required', evidence: [testException.environmentEvidence] });
  const blocked = readProgressV2(fixture.progressFile);
  blocked.state = mode === 'hotfix' ? 'HOTFIX_TEST_DEPLOYED_NEEDS_MANUAL_VERIFY' : 'TEST_DEPLOYED_NEEDS_MANUAL_VERIFY';
  writeProgressV2(fixture.progressFile, blocked);
  return { ...fixture, git, repo, source };
}

test('explicit test-environment exception reaches base release without claiming test passed', () => {
  for (const [mode, id] of [['lean', '24'], ['hotfix', '25']]) {
    const fixture = createEnvironmentBlockedCandidate(mode, id);
    withPresetEnv(fixture, () => {
    const initialAttempt = readProgressV2(fixture.progressFile).delivery.test.attempts.at(-1);
    assert.throws(() => approveFeatureGate({ cwd: fixture.root, featureId: id, gate: 'release', approver: 'Owner' }), /release gate requires/);
    const approval = approveFeatureGate({ cwd: fixture.root, featureId: id, gate: 'release', approver: 'Owner', testException });
    const approved = readProgressV2(fixture.progressFile);
    assert.equal(approval.state, mode === 'hotfix' ? 'HOTFIX_RELEASE_PENDING_HUMAN' : 'RELEASE_PENDING_HUMAN');
    assert.deepEqual(approved.delivery.test.attempts.at(-1), initialAttempt);
    assert.equal(approved.gates.release.binding.test_exception.authorization_evidence, testException.authorizationEvidence);
    approved.state = mode === 'hotfix' ? 'HOTFIX_BASE_MERGING' : 'BASE_MERGING';
    writeProgressV2(fixture.progressFile, approved);
    const leftoverConflict = join(fixture.root, '.cc-nexs', 'runtime', 'test-conflicts', approved.feature.id, 'test-release-1', 'api');
    mkdirSync(dirname(leftoverConflict), { recursive: true });
    fixture.git(fixture.repo, ['worktree', 'add', '--detach', leftoverConflict, 'origin/main']);
    assert.equal(runBaseRelease({ cwd: fixture.root, featureId: id }).status, 'succeeded');
    assert.equal(existsSync(join(fixture.root, '.cc-nexs', 'runtime', 'test-conflicts', approved.feature.id)), false);
    assert.doesNotMatch(fixture.git(fixture.repo, ['worktree', 'list', '--porcelain']), /test-conflicts/);
    const released = readProgressV2(fixture.progressFile);
    assert.equal(released.delivery.test.status, 'deployed_needs_manual_verification');
    assert.deepEqual(released.delivery.test.attempts.at(-1), initialAttempt);
    fixture.git(fixture.repo, ['merge-base', '--is-ancestor', fixture.source.api, 'origin/main']);
    });
  }
});

test('base release still requires unchanged exception evidence', () => {
  const fixture = createEnvironmentBlockedCandidate('hotfix', '26-evidence');
  withPresetEnv(fixture, () => {
    approveFeatureGate({ cwd: fixture.root, featureId: '26-evidence', gate: 'release', approver: 'Owner', testException });
    const approved = readProgressV2(fixture.progressFile);
    approved.state = 'HOTFIX_BASE_MERGING';
    approved.delivery.test.attempts.at(-1).verification.evidence = ['changed'];
    writeProgressV2(fixture.progressFile, approved);
    assert.throws(() => runBaseRelease({ cwd: fixture.root, featureId: '26-evidence' }), /exception evidence changed/);
    assert.equal(readProgressV2(fixture.progressFile).state, 'HOTFIX_BASE_MERGE_BLOCKED');
  });
});

test('base release integrates a newer non-conflicting base without invalidating the tested candidate', () => {
  const fixture = createEnvironmentBlockedCandidate('hotfix', '26-base');
  withPresetEnv(fixture, () => {
    approveFeatureGate({ cwd: fixture.root, featureId: '26-base', gate: 'release', approver: 'Owner', testException });
    const approved = readProgressV2(fixture.progressFile);
    const testAttempt = approved.delivery.test.attempts.at(-1);
    approved.state = 'HOTFIX_BASE_MERGING';
    writeFileSync(join(fixture.repo, 'unrelated.txt'), 'another team\n');
    fixture.git(fixture.repo, ['add', 'unrelated.txt']);
    fixture.git(fixture.repo, ['commit', '-m', 'unrelated base change']);
    fixture.git(fixture.repo, ['push', 'origin', 'main']);
    const newerBase = fixture.git(fixture.repo, ['rev-parse', 'HEAD']);
    writeProgressV2(fixture.progressFile, approved);
    assert.equal(runBaseRelease({ cwd: fixture.root, featureId: '26-base' }).status, 'succeeded');
    const released = readProgressV2(fixture.progressFile);
    assert.equal(released.delivery.test.attempts.length, 1);
    assert.deepEqual(released.delivery.test.attempts.at(-1), testAttempt);
    fixture.git(fixture.repo, ['merge-base', '--is-ancestor', newerBase, 'origin/main']);
    fixture.git(fixture.repo, ['merge-base', '--is-ancestor', fixture.source.api, 'origin/main']);
    assert.equal(fixture.git(fixture.repo, ['show', 'origin/main:unrelated.txt']), 'another team');
  });
});

test('base release refuses conflicting paths without mutating candidate or test evidence', () => {
  const changedPath = 'candidate.txt';
  const fixture = createEnvironmentBlockedCandidate('lean', '26-overlap');
  withPresetEnv(fixture, () => {
    approveFeatureGate({ cwd: fixture.root, featureId: '26-overlap', gate: 'release', approver: 'Owner', testException });
    const approved = readProgressV2(fixture.progressFile);
    approved.state = 'BASE_MERGING';
    writeProgressV2(fixture.progressFile, approved);
    writeFileSync(join(fixture.repo, changedPath), 'other implementation\n');
    fixture.git(fixture.repo, ['add', changedPath]);
    fixture.git(fixture.repo, ['commit', '-m', 'overlapping change']);
    fixture.git(fixture.repo, ['push', 'origin', 'main']);
    const remoteBefore = fixture.git(fixture.repo, ['rev-parse', 'origin/main']);
    assert.throws(() => runBaseRelease({ cwd: fixture.root, featureId: '26-overlap' }), /BASE_CHANGED.*conflicts/);
    const blocked = readProgressV2(fixture.progressFile);
    assert.equal(blocked.state, 'BASE_CHANGED');
    assert.deepEqual(blocked.delivery.test, approved.delivery.test);
    assert.equal(fixture.git(fixture.repo, ['rev-parse', 'refs/cc-nexs/candidates/api']), fixture.source.api);
    assert.equal(fixture.git(fixture.repo, ['rev-parse', 'origin/main']), remoteBefore);
  });
});

test('base release keeps the tested candidate when the base only changed disjoint sensitive paths', () => {
  const fixture = createEnvironmentBlockedCandidate('lean', '26-sensitive');
  withPresetEnv(fixture, () => {
    approveFeatureGate({ cwd: fixture.root, featureId: '26-sensitive', gate: 'release', approver: 'Owner', testException });
    const approved = readProgressV2(fixture.progressFile);
    approved.state = 'BASE_MERGING';
    writeProgressV2(fixture.progressFile, approved);
    writeFileSync(join(fixture.repo, 'package.json'), '{"name":"other"}\n');
    fixture.git(fixture.repo, ['add', 'package.json']);
    fixture.git(fixture.repo, ['commit', '-m', 'unrelated dependency change']);
    fixture.git(fixture.repo, ['push', 'origin', 'main']);
    assert.equal(runBaseRelease({ cwd: fixture.root, featureId: '26-sensitive' }).status, 'succeeded');
    const released = readProgressV2(fixture.progressFile);
    assert.deepEqual(released.delivery.test, approved.delivery.test);
    assert.deepEqual(released.delivery.base.attempts.at(-1).integrations.api.unverified_sensitive_paths, ['package.json']);
    fixture.git(fixture.repo, ['merge-base', '--is-ancestor', fixture.source.api, 'origin/main']);
  });
});

test('base release refuses a candidate that merged the test branch', () => {
  const fixture = createEnvironmentBlockedCandidate('lean', '26-test-history', { mergeTest: true });
  withPresetEnv(fixture, () => {
    approveFeatureGate({ cwd: fixture.root, featureId: '26-test-history', gate: 'release', approver: 'Owner', testException });
    const approved = readProgressV2(fixture.progressFile);
    approved.state = 'BASE_MERGING';
    writeProgressV2(fixture.progressFile, approved);
    const remoteBefore = fixture.git(fixture.repo, ['ls-remote', 'origin', 'refs/heads/main']);
    assert.throws(() => runBaseRelease({ cwd: fixture.root, featureId: '26-test-history' }), /TEST_HISTORY: .*origin\/test/);
    assert.equal(readProgressV2(fixture.progressFile).state, 'BASE_MERGE_BLOCKED');
    assert.equal(fixture.git(fixture.repo, ['ls-remote', 'origin', 'refs/heads/main']), remoteBefore);
  });
});

test('scope-invalidated test attempts cannot retain release approval or authorize base integration', () => {
  const fixture = createEnvironmentBlockedCandidate('hotfix', '27');
  withPresetEnv(fixture, () => {
  approveFeatureGate({ cwd: fixture.root, featureId: '27', gate: 'release', approver: 'Owner', testException });
  const progress = readProgressV2(fixture.progressFile);
  progress.delivery.test.attempts.at(-1).invalidated_at = new Date().toISOString();
  writeProgressV2(fixture.progressFile, progress);
  assert.throws(() => approveFeatureGate({ cwd: fixture.root, featureId: '27', gate: 'release', approver: 'Owner', testException }), /attempt was invalidated/);
  progress.state = 'HOTFIX_BASE_MERGING';
  writeProgressV2(fixture.progressFile, progress);
  assert.throws(() => approveFeatureGate({ cwd: fixture.root, featureId: '27', gate: 'release', approver: 'Owner' }), /attempt was invalidated/);
  assert.throws(() => runBaseRelease({ cwd: fixture.root, featureId: '27' }), /attempt was invalidated/);
  assert.equal(readProgressV2(fixture.progressFile).state, 'HOTFIX_BASE_MERGE_BLOCKED');
  });
});


test('feature discovery follows configured docs and external worktrees after Hotfix promotion', () => {
  const fixture = createFeature({ id: '20260926-repair', mode: 'lean', state: 'PLANNING' });
  const worktrees = mkdtempSync(join(tmpdir(), 'cc-nexs-custom-worktrees-'));
  roots.push(worktrees);
  rmSync(fixture.progressFile);
  rmSync(join(fixture.root, '.cc-nexs', 'workspace.yml'));
  writeFileSync(join(fixture.root, '.cc-nexs', 'workspace.json'), JSON.stringify({
    version: 1, docs_repository: 'docs', worktree_root: worktrees,
    repositories: [{ id: 'docs', path: 'knowledge', docs: true }],
  }));
  const archived = join(fixture.root, 'knowledge', 'doc', '09.parent', 'bugs', 'BUG-repair.lean', 'progress.json');
  const active = join(worktrees, '20260926-repair', 'docs', 'doc', '09.parent', 'bugs', 'BUG-repair.lean', 'progress.json');
  const progress = createProgressV2({ featureId: '20260926-repair', featureSlug: 'repair', preset: 'preset-standard', mode: 'lean' });
  for (const file of [archived, active]) {
    mkdirSync(dirname(file), { recursive: true });
    writeProgressV2(file, progress);
  }
  const nested = join(fixture.root, 'services', 'nested');
  mkdirSync(nested, { recursive: true });
  assert.equal(resolveFeatureProgress({ cwd: nested, featureId: progress.feature.id }), active);
  rmSync(active);
  assert.equal(resolveFeatureProgress({ cwd: fixture.root, featureId: progress.feature.id }), archived);
});

test('feature discovery ignores copies in other tasks\' docs worktrees and prefers a newer completed source', () => {
  const fixture = createFeature({ id: '485', state: 'COMPLETE' });
  const copy = (key) => {
    const file = join(fixture.root, '.worktrees', key, 'all-docs', 'doc', '485.demo', 'progress.json');
    mkdirSync(dirname(file), { recursive: true });
    copyFileSync(fixture.progressFile, file);
    return file;
  };
  copy('20261204-banana-config');
  copy('20261204-media-oss');
  assert.equal(resolveFeatureProgress({ cwd: fixture.root, featureId: '485' }), fixture.progressFile);

  const own = copy('485-demo');
  const active = readProgressV2(own);
  active.state = 'BASE_MERGING';
  writeProgressV2(own, active);
  assert.equal(resolveFeatureProgress({ cwd: fixture.root, featureId: '485' }), own);

  const merged = readProgressV2(fixture.progressFile);
  appendMutationEvent(merged, { type: 'delivery.base.reconciled', actor: 'release-controller' });
  writeProgressV2(fixture.progressFile, merged);
  assert.equal(resolveFeatureProgress({ cwd: fixture.root, featureId: '485' }), fixture.progressFile);
});

test('explicit progress paths reject a different task while keeping numeric ID aliases', () => {
  const fixture = createFeature({ id: '04', state: 'PLAN_PENDING_HUMAN' });
  assert.equal(resolveFeatureProgress({ cwd: fixture.root, featureId: '4', progressPath: fixture.progressFile }), fixture.progressFile);
  assert.throws(() => runCcNexsCommand(['revise-hotfix', 'BUG-other', '--progress', fixture.progressFile, '--reason', 'same failure', '--authorization-evidence', 'user requested repair'], { cwd: fixture.root }), /feature mismatch: requested BUG-other, found 04/);
  assert.equal(readProgressV2(fixture.progressFile).revision, 0);
});

test('BASE_CHANGED clean sync resumes verification; real conflict remains developer-owned', () => {
  for (const file of ['package.json', 'candidate.txt']) {
    const fixture = createEnvironmentBlockedCandidate('lean', `sync-${file.replace('.', '-')}`);
    withPresetEnv(fixture, () => {
      const state = readProgressV2(fixture.progressFile);
      state.state = 'BASE_CHANGED';
      writeProgressV2(fixture.progressFile, state);
      writeFileSync(join(fixture.repo, file), 'upstream\n');
      fixture.git(fixture.repo, ['add', file]);
      fixture.git(fixture.repo, ['commit', '-m', 'upstream']);
      fixture.git(fixture.repo, ['push', 'origin', 'main']);
      const result = runCcNexsCommand(['sync-base', state.feature.id], { cwd: fixture.root });
      assert.equal(result.conflicts, file === 'candidate.txt');
      assert.equal(result.state, file === 'candidate.txt' ? 'IMPLEMENTING' : 'LOCAL_VERIFYING');
      const after = readProgressV2(fixture.progressFile);
      assert.equal(after.gates.release.approved, false);
      assert.equal(after.local_verification.status, 'idle');
      assert.deepEqual(after.delivery.test.attempts, state.delivery.test.attempts);
    });
  }
});

test('deferred derived bindings route a Test-verified candidate through one bind round', () => {
  const fixture = createFeature({ id: 'derived', state: 'PLAN_PENDING_HUMAN' });
  withPresetEnv(fixture, () => {
    const plan = readFileSync(join(fixture.docs, 'plan.md'), 'utf8').replace('- test_delivery.api: deploy', '- test_delivery.api: deploy\n- derived_binding: before-final-test');
    writeFileSync(join(fixture.docs, 'plan.md'), plan);
    markPlanReviewed(fixture);
    approveFeatureGate({ cwd: fixture.root, featureId: 'derived', gate: 'plan', approver: 'Owner' });
    assert.equal(readProgressV2(fixture.progressFile).gates.plan.binding.derived_binding, 'before-final-test');
    const progress = readProgressV2(fixture.progressFile);
    progress.state = 'TEST_VERIFIED';
    writeProgressV2(fixture.progressFile, progress);
    const pending = runCcNexsCommand(['status', 'derived'], { cwd: fixture.root });
    assert.deepEqual(pending.next, { next: 'TEST_FIXING', role: 'lean-developer', action: 'bind_derived' });
    assert.throws(() => runCcNexsCommand(['record-derived-binding', 'derived'], { cwd: fixture.root }), /requires the TEST_FIXING bind_derived round/);
    assert.throws(() => runCcNexsCommand(['advance', 'derived', '--from', 'TEST_VERIFIED', '--to', 'TEST_FIXING', '--reason', 'x'.repeat(301)], { cwd: fixture.root }), /at most 300 characters/);
    runCcNexsCommand(['advance', 'derived', '--from', 'TEST_VERIFIED', '--to', 'TEST_FIXING', '--reason', 'bind deferred derived data'], { cwd: fixture.root });
    assert.ok(runCcNexsCommand(['status', 'derived'], { cwd: fixture.root }).taskFiles.endsWith(join('.cc-nexs', 'runtime', 'tasks', 'derived')));
    assert.throws(() => runCcNexsCommand(['record-derived-binding', 'derived'], { cwd: fixture.root }), /verified source attempt/);
  });
});

test('finish-base-sync completes a resolved sync merge on the development branch and moves the candidate', () => {
  const fixture = createEnvironmentBlockedCandidate('lean', 'finish-sync');
  withPresetEnv(fixture, () => {
    const state = readProgressV2(fixture.progressFile);
    state.state = 'BASE_CHANGED';
    writeProgressV2(fixture.progressFile, state);
    writeFileSync(join(fixture.repo, 'candidate.txt'), 'upstream\n');
    writeFileSync(join(fixture.repo, 'upstream-only.txt'), 'upstream\n');
    fixture.git(fixture.repo, ['add', '.']);
    fixture.git(fixture.repo, ['commit', '-m', 'upstream']);
    fixture.git(fixture.repo, ['push', 'origin', 'main']);
    const base = fixture.git(fixture.repo, ['rev-parse', 'HEAD']);
    const synced = runCcNexsCommand(['sync-base', 'finish-sync'], { cwd: fixture.root });
    assert.equal(synced.conflicts, true);
    const worktree = join(fixture.root, 'api-feature');
    assert.throws(() => runCcNexsCommand(['finish-base-sync', 'finish-sync'], { cwd: fixture.root }), /unresolved conflicts remain in api: candidate\.txt/);
    writeFileSync(join(worktree, 'candidate.txt'), 'fixed and upstream\n');
    writeFileSync(join(worktree, 'notes.txt'), 'stray\n');
    assert.throws(() => runCcNexsCommand(['finish-base-sync', 'finish-sync'], { cwd: fixture.root }), /changes outside the resolution \(notes\.txt\)/);
    rmSync(join(worktree, 'notes.txt'));
    const finished = runCcNexsCommand(['finish-base-sync', 'finish-sync'], { cwd: fixture.root });
    assert.equal(finished.state, 'IMPLEMENTING');
    const head = fixture.git(worktree, ['rev-parse', 'HEAD']);
    assert.deepEqual(fixture.git(worktree, ['show', '-s', '--format=%P', 'HEAD']).split(' '), [fixture.source.api, base]);
    assert.equal(fixture.git(fixture.repo, ['rev-parse', 'refs/cc-nexs/candidates/api']), head);
    assert.equal(fixture.git(worktree, ['show', 'HEAD:upstream-only.txt']), 'upstream');
    assert.equal(readProgressV2(fixture.progressFile).local_verification.status, 'idle');
    assert.equal(runCcNexsCommand(['finish-base-sync', 'finish-sync'], { cwd: fixture.root }).results[0].alreadyFinished, true);
  });
});

for (const approvedBefore of [true, false]) test(`a tested candidate that conflicts with a moved base is synced, built locally and merged without another test (approved before sync: ${approvedBefore})`, () => {
  const id = approvedBefore ? 'carry-approved' : 'carry-pending';
  const fixture = createEnvironmentBlockedCandidate('lean', id);
  withPresetEnv(fixture, () => {
    const attempt = readProgressV2(fixture.progressFile).delivery.test.attempts.at(-1);
    recordTestVerification(fixture.progressFile, { attemptId: attempt.id, result: 'passed', evidence: ['journeys passed on test'] });
    const verified = readProgressV2(fixture.progressFile);
    verified.state = 'RELEASE_PENDING_HUMAN';
    writeProgressV2(fixture.progressFile, verified);
    if (approvedBefore) approveFeatureGate({ cwd: fixture.root, featureId: id, gate: 'release', approver: 'Owner' });
    const moved = readProgressV2(fixture.progressFile);
    moved.state = 'BASE_CHANGED';
    writeProgressV2(fixture.progressFile, moved);
    writeFileSync(join(fixture.repo, 'candidate.txt'), 'upstream\n');
    fixture.git(fixture.repo, ['add', '.']); fixture.git(fixture.repo, ['commit', '-m', 'another task changed the same line']); fixture.git(fixture.repo, ['push', 'origin', 'main']);
    assert.equal(runCcNexsCommand(['sync-base', id], { cwd: fixture.root }).conflicts, true);
    const worktree = join(fixture.root, 'api-feature');
    writeFileSync(join(worktree, 'candidate.txt'), 'fixed and upstream\n');
    runCcNexsCommand(['finish-base-sync', id], { cwd: fixture.root });
    const head = fixture.git(worktree, ['rev-parse', 'HEAD']);
    assert.throws(() => runBaseRelease({ cwd: fixture.root, featureId: id }), /base release requires BASE_MERGING/);
    recordLocalVerification(fixture.progressFile, {
      source: { api: head }, status: 'passed', evidence: [{ check: 'LV-001', result: 'passed', command: 'node build.mjs', exit_code: 0, proof: 'build ok on the synced candidate' }],
    });
    runCcNexsCommand(['advance', id, '--from', 'IMPLEMENTING', '--to', 'LOCAL_VERIFYING', '--reason', 'synced candidate built'], { cwd: fixture.root });
    const status = runCcNexsCommand(['status', id], { cwd: fixture.root });
    if (!approvedBefore) {
      assert.deepEqual([status.next.next, status.next.stop], ['RELEASE_PENDING_HUMAN', true], 'Gateway B is asked for the synced candidate, without another test');
      runCcNexsCommand(['advance', id, '--from', 'LOCAL_VERIFYING', '--to', 'RELEASE_PENDING_HUMAN', '--reason', 'synced candidate carries test evidence'], { cwd: fixture.root });
      approveFeatureGate({ cwd: fixture.root, featureId: id, gate: 'release', approver: 'Owner' });
      const binding = readProgressV2(fixture.progressFile).gates.release.binding;
      assert.deepEqual([binding.source, binding.test_attempt, binding.base_sync.tested_again], [{ api: head }, attempt.id, false]);
      runCcNexsCommand(['advance', id, '--from', 'RELEASE_PENDING_HUMAN', '--to', 'BASE_MERGING', '--reason', 'approved'], { cwd: fixture.root });
    } else {
      assert.deepEqual([status.next.next, status.next.action], ['BASE_MERGING', 'release_base'], 'the earlier approval carries to the synced candidate');
      runCcNexsCommand(['advance', id, '--from', 'LOCAL_VERIFYING', '--to', 'BASE_MERGING', '--reason', 'synced candidate carries approval'], { cwd: fixture.root });
    }
    const released = runBaseRelease({ cwd: fixture.root, featureId: id });
    assert.equal(released.status, 'succeeded');
    fixture.git(fixture.repo, ['fetch', 'origin']);
    assert.equal(fixture.git(fixture.repo, ['merge-base', '--is-ancestor', head, 'origin/main']), '');
    assert.equal(readProgressV2(fixture.progressFile).delivery.test.attempts.length, 1, 'no new test attempt');
  });
});

test('a carried candidate with anything beyond the base merge is not released on the old evidence', () => {
  const fixture = createEnvironmentBlockedCandidate('lean', 'carry-extra');
  withPresetEnv(fixture, () => {
    const attempt = readProgressV2(fixture.progressFile).delivery.test.attempts.at(-1);
    recordTestVerification(fixture.progressFile, { attemptId: attempt.id, result: 'passed', evidence: ['journeys passed on test'] });
    const moved = readProgressV2(fixture.progressFile);
    moved.state = 'BASE_CHANGED';
    writeProgressV2(fixture.progressFile, moved);
    writeFileSync(join(fixture.repo, 'candidate.txt'), 'upstream\n');
    fixture.git(fixture.repo, ['add', '.']); fixture.git(fixture.repo, ['commit', '-m', 'upstream']); fixture.git(fixture.repo, ['push', 'origin', 'main']);
    runCcNexsCommand(['sync-base', 'carry-extra'], { cwd: fixture.root });
    const worktree = join(fixture.root, 'api-feature');
    writeFileSync(join(worktree, 'candidate.txt'), 'fixed and upstream\n');
    runCcNexsCommand(['finish-base-sync', 'carry-extra'], { cwd: fixture.root });
    writeFileSync(join(worktree, 'extra.txt'), 'new behavior\n');
    fixture.git(worktree, ['add', '.']); fixture.git(worktree, ['commit', '-m', 'sneak in a change']);
    const extra = fixture.git(worktree, ['rev-parse', 'HEAD']);
    fixture.git(fixture.repo, ['update-ref', 'refs/cc-nexs/candidates/api', extra]);
    recordLocalVerification(fixture.progressFile, { source: { api: extra }, status: 'passed', evidence: [{ check: 'LV-001', result: 'passed', command: 'node build.mjs', exit_code: 0, proof: 'build ok' }] });
    runCcNexsCommand(['advance', 'carry-extra', '--from', 'IMPLEMENTING', '--to', 'LOCAL_VERIFYING', '--reason', 'built'], { cwd: fixture.root });
    const status = runCcNexsCommand(['status', 'carry-extra'], { cwd: fixture.root });
    assert.notEqual(status.next.next, 'BASE_MERGING', 'a candidate that is more than the base merge goes back through review/test');
    assert.notEqual(status.next.next, 'RELEASE_PENDING_HUMAN');
  });
});

test('base preflight moves a drifted candidate to BASE_CHANGED before Gateway B is requested', () => {
  const fixture = createEnvironmentBlockedCandidate('lean', 'preflight');
  withPresetEnv(fixture, () => {
    const ready = runCcNexsCommand(['base-preflight', 'preflight'], { cwd: fixture.root });
    assert.equal(ready.status, 'ready');
    assert.equal(ready.state, 'TEST_DEPLOYED_NEEDS_MANUAL_VERIFY');
    writeFileSync(join(fixture.repo, 'unrelated.txt'), 'another team\n');
    fixture.git(fixture.repo, ['add', 'unrelated.txt']);
    fixture.git(fixture.repo, ['commit', '-m', 'unrelated']);
    fixture.git(fixture.repo, ['push', 'origin', 'main']);
    assert.equal(runCcNexsCommand(['base-preflight', 'preflight'], { cwd: fixture.root }).status, 'ready');
    writeFileSync(join(fixture.repo, 'candidate.txt'), 'other implementation\n');
    fixture.git(fixture.repo, ['add', 'candidate.txt']);
    fixture.git(fixture.repo, ['commit', '-m', 'overlap']);
    fixture.git(fixture.repo, ['push', 'origin', 'main']);
    const before = readProgressV2(fixture.progressFile);
    const drift = runCcNexsCommand(['base-preflight', 'preflight'], { cwd: fixture.root });
    assert.equal(drift.status, 'base_changed');
    assert.equal(drift.state, 'BASE_CHANGED');
    const after = readProgressV2(fixture.progressFile);
    assert.equal(after.state, 'BASE_CHANGED');
    assert.deepEqual(after.delivery.test, before.delivery.test);
    assert.equal(fixture.git(fixture.repo, ['rev-parse', 'refs/cc-nexs/candidates/api']), fixture.source.api);
  });
});

test('base preflight in TEST_RELEASE moves to BASE_CHANGED unless a deployment is in flight', () => {
  const fixture = createEnvironmentBlockedCandidate('lean', 'preflight-release');
  withPresetEnv(fixture, () => {
    writeFileSync(join(fixture.repo, 'candidate.txt'), 'other implementation\n');
    fixture.git(fixture.repo, ['add', 'candidate.txt']);
    fixture.git(fixture.repo, ['commit', '-m', 'overlap']);
    fixture.git(fixture.repo, ['push', 'origin', 'main']);
    for (const status of ['running', 'deploying', 'awaiting_receipt']) {
      const inFlight = readProgressV2(fixture.progressFile);
      inFlight.state = 'TEST_RELEASE';
      inFlight.delivery.test.status = status;
      writeProgressV2(fixture.progressFile, inFlight);
      const held = runCcNexsCommand(['base-preflight', 'preflight-release'], { cwd: fixture.root });
      assert.equal(held.status, 'base_changed');
      assert.equal(held.state, 'TEST_RELEASE', `a ${status} test release keeps its state`);
    }
    const starting = readProgressV2(fixture.progressFile);
    starting.delivery.test.status = 'idle';
    writeProgressV2(fixture.progressFile, starting);
    const unlock = acquireTestReleaseLock(fixture.progressFile);
    try {
      assert.equal(runCcNexsCommand(['base-preflight', 'preflight-release'], { cwd: fixture.root }).state, 'TEST_RELEASE', 'a release holding the lock keeps its state');
    } finally { unlock(); }
    const idle = readProgressV2(fixture.progressFile);
    idle.delivery.test.status = 'idle';
    writeProgressV2(fixture.progressFile, idle);
    const moved = runCcNexsCommand(['base-preflight', 'preflight-release'], { cwd: fixture.root });
    assert.equal(moved.state, 'BASE_CHANGED', 'an undeployed candidate syncs without a recovery authorization');
    assert.equal(readProgressV2(fixture.progressFile).state, 'BASE_CHANGED');
  });
});

test('protected MR pending is resumed and remote merge reconciles ledger and cleanup', () => {
  const fixture = createEnvironmentBlockedCandidate('hotfix', 'mr-resume');
  withPresetEnv(fixture, () => {
    const remote = join(fixture.root, 'remote.git');
    writeFileSync(join(fixture.root, 'cc-nexs.config.yml'), `preset_path: .cc-nexs\nrelease:\n  base:\n    driver:\n      command: ${process.execPath}\n      args: [mr.mjs]\n`);
    writeFileSync(join(fixture.root, 'mr.mjs'), `import {appendFileSync} from 'node:fs'; import {execFileSync} from 'node:child_process'; let s=''; for await(const c of process.stdin)s+=c; const p=JSON.parse(s); appendFileSync('mr.log',JSON.stringify(p)+'\\n'); execFileSync('git',['-C',${JSON.stringify(fixture.repo)},'push','-q','origin',p.sourceCommit+':refs/heads/'+p.sourceBranch]); console.log(JSON.stringify({status:'pending',url:'https://git.example/mr/1'}));`);
    approveFeatureGate({ cwd: fixture.root, featureId: 'mr-resume', gate: 'release', approver: 'Owner', testException });
    const p = readProgressV2(fixture.progressFile); p.state = 'HOTFIX_BASE_MERGING'; writeProgressV2(fixture.progressFile, p);
    const firstTarget = fixture.git(fixture.repo, ['rev-parse', 'origin/main']);
    assert.equal(runBaseRelease({ cwd: fixture.root, featureId: 'mr-resume' }).status, 'running');
    const server = join(fixture.root, 'server');
    fixture.git(fixture.root, ['clone', '-q', remote, server]);
    fixture.git(server, ['config', 'user.name', 'Server']);
    fixture.git(server, ['config', 'user.email', 'server@example.com']);
    fixture.git(server, ['checkout', '-q', 'main']);
    writeFileSync(join(server, 'unrelated.txt'), 'another team\n');
    fixture.git(server, ['add', 'unrelated.txt']);
    fixture.git(server, ['commit', '-q', '-m', 'unrelated']);
    fixture.git(server, ['push', '-q', 'origin', 'main']);
    assert.equal(runBaseRelease({ cwd: fixture.root, featureId: 'mr-resume' }).status, 'running');
    const calls = readFileSync(join(fixture.root, 'mr.log'), 'utf8').trim().split('\n').map(JSON.parse);
    assert.equal(calls.length, 2);
    for (const call of calls) {
      assert.equal(call.sourceBranch, 'feature/test');
      assert.equal(call.sourceCommit, fixture.source.api);
      assert.equal('integrationCommit' in call, false);
    }
    const pending = readProgressV2(fixture.progressFile).delivery.base.attempts.at(-1).integrations.api;
    assert.equal(pending.merge_request.status, 'pending');
    assert.equal(pending.integration_commit, null);
    assert.equal(pending.target_before, firstTarget);
    fixture.git(server, ['fetch', '-q', 'origin']);
    fixture.git(server, ['merge', '--no-ff', '--no-edit', 'origin/feature/test']);
    fixture.git(server, ['push', '-q', 'origin', 'main']);
    const mergeCommit = fixture.git(server, ['rev-parse', 'HEAD']);
    assert.equal(runBaseRelease({ cwd: fixture.root, featureId: 'mr-resume' }).status, 'succeeded');
    const released = readProgressV2(fixture.progressFile).delivery.base;
    assert.equal(released.attempts.length, 1);
    const merged = released.attempts[0].integrations.api;
    assert.deepEqual(merged.merge_request, { status: 'merged', url: 'https://git.example/mr/1' });
    assert.equal(merged.target_before, firstTarget);
    assert.equal(merged.integration_commit, mergeCommit);
    assert.equal(merged.merge_relation, 'merge');
    assert.equal(merged.source_branch, 'feature/test');
    assert.equal(fixture.git(fixture.repo, ['ls-remote', '--heads', 'origin', 'refs/heads/feature/test']), '');
    assert.equal(fixture.git(fixture.repo, ['ls-remote', '--heads', 'origin', 'cc-nexs-mr-*']), '');
    assert.equal(runBaseRelease({ cwd: fixture.root, featureId: 'mr-resume' }).status, 'succeeded');
  });
});

test('environment exception accepts CI-closed local deferrals but never unclosed checks', () => {
  const fixture = createEnvironmentBlockedCandidate('lean', '98');
  const progress = readProgressV2(fixture.progressFile);
  const attempt = progress.delivery.test.attempts.at(-1);
  const local = progress.local_verification.attempts.at(-1);
  progress.local_verification.status = local.status = 'deferred_to_test';
  local.evidence.push({ check: 'docs-bootstrap', result: 'deferred_to_test', reason: 'test docs API unavailable locally', test_action: 'CI must bootstrap docs and compile the exact integrated candidate' });
  writeProgressV2(fixture.progressFile, progress);
  assert.throws(() => approveFeatureGate({ cwd: fixture.root, featureId: '98', gate: 'release', approver: 'Owner', testException }), /close deferred checks/);
  const closed = readProgressV2(fixture.progressFile);
  closed.delivery.test.attempts.at(-1).verification.evidence.push({ check: 'docs-bootstrap', result: 'passed', proof: 'CI job completed bootstrap and compilation for the bound revision' });
  writeProgressV2(fixture.progressFile, closed);
  approveFeatureGate({ cwd: fixture.root, featureId: '98', gate: 'release', approver: 'Owner', testException });
  const approved = readProgressV2(fixture.progressFile);
  assert.equal(approved.gates.release.approved, true);
  assert.equal(approved.delivery.test.attempts.at(-1).id, attempt.id);
  assert.equal(approved.delivery.test.status, 'deployed_needs_manual_verification');
});

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

function writeUiPlan(docs, { current = '- design_current: design/current-desktop.png', choice = 'B', paths = 'web/src/pages/Auth.vue', ui = 'yes', extra = [] } = {}) {
  writeFileSync(join(docs, 'plan.md'), [
    '# Plan',
    '<!-- APPROVAL-SCOPE START -->',
    '## 给人看的说明',
    '',
    '授权页改成一步确认。',
    '',
    '## 界面草稿',
    '',
    `- ui_change: ${ui}`,
    ...(current ? [current] : []),
    `- design_choice: ${choice} — 步骤最少`,
    ...extra,
    '',
    '### A — 两步向导',
    '- 思路：分两步。',
    '',
    '### B — 单页确认',
    '- 思路：一页完成。',
    '',
    '## Tasks',
    `| T-001 | AC-001 | api | ${paths} |`,
    '| Check | AC | Type | Command |',
    '|---|---|---|---|',
    '| LV-001 | AC-001 | compile | node build.mjs |',
    '',
    '| TV-001 | AC-001 |',
    '- risk_tier: medium',
    '- delivery_lane: fast-track',
    '- test_delivery.api: deploy',
    '<!-- APPROVAL-SCOPE END -->',
    '',
  ].join('\n'));
}

function writeDraft(docs, id) {
  mkdirSync(join(docs, 'design', id), { recursive: true });
  writeFileSync(join(docs, 'design', id, 'draft.html'), `<!doctype html><title>${id}</title>`);
  writeFileSync(join(docs, 'design', id, 'desktop.png'), PNG);
  writeFileSync(join(docs, 'design', id, 'mobile.png'), PNG);
}

test('a UI plan cannot reach Gateway A without current-state screenshots and 2-3 drafts', () => {
  const fixture = createFeature({ id: '31', state: 'PLAN_PENDING_HUMAN' });
  const approve = (options = {}) => approveFeatureGate({ cwd: fixture.root, featureId: '31', gate: 'plan', approver: 'Owner', ...options });
  writeUiPlan(fixture.docs, { current: null });
  writeDraft(fixture.docs, 'A');
  assert.throws(() => approve({ design: 'B' }), /design_current must list current-state screenshots[\s\S]*needs 2-3 drafts[\s\S]*design_choice must name one of the drafts/);

  writeUiPlan(fixture.docs);
  writeDraft(fixture.docs, 'B');
  rmSync(join(fixture.docs, 'design', 'B', 'mobile.png'));
  assert.throws(() => approve({ design: 'B' }), /design_current design\/current-desktop\.png is not a PNG[\s\S]*design\/B\/mobile\.png is missing/);

  // A new page has no current state; saying so is enough.
  writeUiPlan(fixture.docs, { current: '- design_current: none（新页面）' });
  writeFileSync(join(fixture.docs, 'design', 'B', 'mobile.png'), PNG);
  markPlanReviewed(fixture);
  assert.throws(() => approve({ design: 'A' }), /--design A differs from plan\.md design_choice B/);
  assert.throws(() => approve({ auto: true, approver: null }), /ui_change is yes; the human chooses the draft/);
  // Approving the plan approves its recommended draft; --design is optional.
  approve();
  const approved = readProgressV2(fixture.progressFile);
  assert.equal(approved.state, 'PLAN_APPROVED');
  assert.equal(approved.gates.plan.binding.ui_change, 'yes');
  assert.equal(approved.gates.plan.binding.design.choice, 'B');
});

test('changing a draft or the chosen draft after Gateway A invalidates the approval', () => {
  for (const change of ['draft', 'choice', 'added']) {
    const fixture = createFeature({ id: '32', state: 'PLAN_PENDING_HUMAN' });
    writeUiPlan(fixture.docs);
    writeDraft(fixture.docs, 'A');
    writeDraft(fixture.docs, 'B');
    writeFileSync(join(fixture.docs, 'design', 'current-desktop.png'), PNG);
    markPlanReviewed(fixture);
    approveFeatureGate({ cwd: fixture.root, featureId: '32', gate: 'plan', approver: 'Owner', design: 'B' });
    const progress = readProgressV2(fixture.progressFile);
    assert.doesNotThrow(() => assertPlanApprovalCurrent(progress, fixture.docs));
    // Hidden files written by a file browser do not count as a change.
    writeFileSync(join(fixture.docs, 'design', '.DS_Store'), 'x');
    assert.doesNotThrow(() => assertPlanApprovalCurrent(progress, fixture.docs));
    if (change === 'draft') writeFileSync(join(fixture.docs, 'design', 'B', 'draft.html'), '<!doctype html><title>B v2</title>');
    if (change === 'choice') writeUiPlan(fixture.docs, { choice: 'A' });
    if (change === 'added') writeDraft(fixture.docs, 'C');
    assert.throws(() => assertPlanApprovalCurrent(progress, fixture.docs), /changed after Gateway A/, change);
  }
});

test('a Windows checkout of the drafts keeps the approval', () => {
  const fixture = createFeature({ id: '35', state: 'PLAN_PENDING_HUMAN' });
  writeUiPlan(fixture.docs, { current: '- design_current: none（新页面）' });
  writeDraft(fixture.docs, 'A');
  writeDraft(fixture.docs, 'B');
  writeFileSync(join(fixture.docs, 'design', 'B', 'draft.html'), '<!doctype html>\n<title>B</title>\n');
  markPlanReviewed(fixture);
  approveFeatureGate({ cwd: fixture.root, featureId: '35', gate: 'plan', approver: 'Owner', design: 'B' });
  const progress = readProgressV2(fixture.progressFile);
  // git core.autocrlf rewrites text files on checkout; PNGs stay binary.
  writeFileSync(join(fixture.docs, 'design', 'B', 'draft.html'), '<!doctype html>\r\n<title>B</title>\r\n');
  assert.doesNotThrow(() => assertPlanApprovalCurrent(progress, fixture.docs));
  writeFileSync(join(fixture.docs, 'design', 'B', 'draft.html'), '<!doctype html>\r\n<title>B v2</title>\r\n');
  assert.throws(() => assertPlanApprovalCurrent(progress, fixture.docs), /changed after Gateway A/);
});

test('drafts must be real files under design/', () => {
  const fixture = createFeature({ id: '36', state: 'PLAN_PENDING_HUMAN' });
  const approve = () => approveFeatureGate({ cwd: fixture.root, featureId: '36', gate: 'plan', approver: 'Owner' });
  const outside = join(fixture.root, 'outside');
  writeDraft(outside, 'B');
  writeFileSync(join(outside, 'current.png'), PNG);
  const escape = `design/${relative(join(fixture.docs, 'design'), join(outside, 'current.png')).replace(/\\/g, '/')}`;
  assert.ok(existsSync(join(fixture.docs, escape)));
  writeUiPlan(fixture.docs, { current: `- design_current: ${escape}` });
  writeDraft(fixture.docs, 'A');
  // A linked draft would not be hashed by its content, so it could change after approval.
  symlinkSync(join(outside, 'design', 'B'), join(fixture.docs, 'design', 'B'), 'junction');
  markPlanReviewed(fixture);
  assert.throws(approve, /not symbolic links \(design\/B\); design_current design\/\.\.\/[^ ]*outside\/current\.png is not a PNG under design\//);

  rmSync(join(fixture.docs, 'design', 'B'));
  writeDraft(fixture.docs, 'B');
  writeUiPlan(fixture.docs, { ui: 'no', current: null, paths: 'api/src/AuthService.java' });
  markPlanReviewed(fixture);
  assert.throws(approve, /ui_change is no but design\/ holds drafts/);
});

test('a plan touching view files must declare a UI change or say why users see none', () => {
  const fixture = createFeature({ id: '33', state: 'PLAN_PENDING_HUMAN' });
  const approve = () => approveFeatureGate({ cwd: fixture.root, featureId: '33', gate: 'plan', approver: 'Owner' });
  writeUiPlan(fixture.docs, { ui: 'no', current: null });
  assert.throws(approve, /ui_change is no but tasks touch view files \(web\/src\/pages\/Auth\.vue\)/);
  writeUiPlan(fixture.docs, { ui: 'no', current: null, paths: 'api/src/AuthService.java' });
  markPlanReviewed(fixture);
  assert.throws(() => approveFeatureGate({ cwd: fixture.root, featureId: '33', gate: 'plan', approver: 'Owner', design: 'A' }), /--design applies only to a plan with ui_change: yes/);
  approve();
  assert.equal(readProgressV2(fixture.progressFile).state, 'PLAN_APPROVED');

  const reasoned = createFeature({ id: '34', state: 'PLAN_PENDING_HUMAN' });
  writeUiPlan(reasoned.docs, { ui: 'no', current: null, extra: ['- ui_change_reason: only the request payload changes'] });
  markPlanReviewed(reasoned);
  approveFeatureGate({ cwd: reasoned.root, featureId: '34', gate: 'plan', approver: 'Owner' });
  assert.equal(readProgressV2(reasoned.progressFile).state, 'PLAN_APPROVED');
});
