import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { hotfixScopeBinding } from './hotfix-contract.mjs';
import { planApprovalBinding } from './plan-contract.mjs';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { runCcNexsCommand } from './cc-nexs-cli.mjs';
import { recordReviewFixture } from '../test/review-fixture.mjs';
import { createProgressV2, readProgressV2, writeProgressV2 } from './progress-v2.mjs';
import { advanceFeatureState, buildWorkflowSnapshot, featureStatus, unrecognizedEvents } from './workflow-snapshot.mjs';
import { acquireTestReleaseLock } from './test-release.mjs';

function fixture(mutate = () => {}) {
  const root = mkdtempSync(join(tmpdir(), 'cc-nexs-snapshot-'));
  mkdirSync(join(root, '.cc-nexs'), { recursive: true });
  copyFileSync(join(dirname(fileURLToPath(import.meta.url)), '../../preset-standard/preset.yml'), join(root, '.cc-nexs', 'preset.yml'));
  writeFileSync(join(root, 'cc-nexs.config.yml'), 'preset_path: .cc-nexs\n');
  writeFileSync(join(root, '.cc-nexs', 'workspace.yml'), 'version: 1\n');
  const docs = join(root, 'all-docs', 'doc', '51.snapshot');
  mkdirSync(docs, { recursive: true });
  const progress = createProgressV2({ featureId: '51', featureSlug: 'snapshot', preset: 'preset-standard', mode: 'lean' });
  mutate(progress);
  writeProgressV2(join(docs, 'progress.json'), progress);
  writeFileSync(join(docs, 'progress.md'), `## 当前状态\n\n\`\`\`yaml\ncurrent_state: ${progress.state}\nupdated_at: null\n\`\`\`\n\n## 历史轨迹\n\n- (尚无)\n`);
  return { root, docs };
}

function withPluginRoot(root, fn) {
  const saved = process.env.CC_NEXS_PLUGIN_ROOT;
  process.env.CC_NEXS_PLUGIN_ROOT = join(root, '.cc-nexs');
  try { return fn(); } finally {
    if (saved === undefined) delete process.env.CC_NEXS_PLUGIN_ROOT;
    else process.env.CC_NEXS_PLUGIN_ROOT = saved;
  }
}

test('snapshot mirrors the run.md workflow rules from authoritative progress', () => {
  const current = fixture((progress) => {
    progress.state = 'LOCAL_VERIFYING';
    progress.gates.plan = { approved: true, binding: { delivery_lane: 'fast_track' } };
    progress.local_verification = { status: 'passed', context: null, candidate_fingerprint: 'fp', attempts: [{ fingerprint: 'old' }, { fingerprint: 'fp' }] };
    progress.review = { status: 'passed', candidate_fingerprint: 'fp', reviewed_commits: {}, blocking_findings: [], closure_attempts: 1, gateway_b_delta_attempts: 0 };
    progress.delivery.test.attempts = [{ id: 'a', deployment: { environment: 'test' }, environment_revision: { api: 'x' } }, { id: 'b' }];
    progress.counters = { fix_per_bug: { 'BUG-1': 1 } };
  });
  try {
    withPluginRoot(current.root, () => {
      const { input } = buildWorkflowSnapshot({ cwd: current.root, featureId: '51' });
      assert.equal(input.mode, 'lean');
      assert.equal(input.state, 'LOCAL_VERIFYING');
      assert.deepEqual(input.counters, { fix_per_bug: { 'BUG-1': 1 } });
      assert.deepEqual(input.thresholds, { review_revision: 3, fix_per_bug: 2 });
      assert.ok(input.enabledRoles.includes('lean-developer'));
      assert.equal(input.workflow.plan_approved, true);
      assert.equal(input.workflow.delivery_lane, 'fast_track');
      assert.equal(input.workflow.review.exact, true);
      assert.equal(input.workflow.review.closure_attempts, 1);
      assert.equal(input.workflow.test_release.attempt, 1);
      assert.equal(buildWorkflowSnapshot({ cwd: current.root, featureId: '51', noAutoTestRelease: true }).input.workflow.test_release.policy, 'manual');
    });
  } finally { rmSync(current.root, { recursive: true, force: true }); }
});

test('review evidence for another fingerprint is not exact', () => {
  const current = fixture((progress) => {
    progress.state = 'LOCAL_VERIFYING';
    progress.local_verification = { status: 'passed', context: null, candidate_fingerprint: 'new', attempts: [{ fingerprint: 'new' }] };
    progress.review = { status: 'passed', candidate_fingerprint: 'old', reviewed_commits: {}, blocking_findings: [], closure_attempts: 0, gateway_b_delta_attempts: 0 };
  });
  try {
    withPluginRoot(current.root, () => {
      assert.equal(buildWorkflowSnapshot({ cwd: current.root, featureId: '51' }).input.workflow.review.exact, false);
    });
  } finally { rmSync(current.root, { recursive: true, force: true }); }
});

test('status reports nextStep for the current state', () => {
  const current = fixture((progress) => { progress.state = 'PLANNING'; });
  try {
    withPluginRoot(current.root, () => {
      const status = runCcNexsCommand(['status', '51'], { cwd: current.root });
      assert.equal(status.kind, 'feature-status');
      assert.deepEqual(status.next, { next: 'PLAN_REVIEWING', role: 'lean-plan-reviewer', action: 'review_plan' });
      assert.equal(featureStatus({ cwd: current.root, featureId: '51' }).revision, status.revision);
    });
  } finally { rmSync(current.root, { recursive: true, force: true }); }
});

test('manual verification hint lists every recorded human blocker at once', () => {
  const blocker = (check, input) => ({ type: 'human_input_required', cause: 'user_sign_in', check, reason: 'r', attempted: 'a', required_input: input, resume_action: `rerun ${check}` });
  const current = fixture((progress) => {
    progress.state = 'TEST_DEPLOYED_NEEDS_MANUAL_VERIFY';
    progress.delivery.test.attempts = [{ id: 'a', verification: { result: 'manual_required', evidence: [
      blocker('TV-001', 'sign in to the dashboard'),
      blocker('TV-001', 'sign in to GitLab'),
      blocker('TV-001', 'sign in to the dashboard'),
      blocker('TV-002', 'restore the GitLab login'),
    ] } }];
  });
  try {
    withPluginRoot(current.root, () => {
      const { hint } = featureStatus({ cwd: current.root, featureId: '51' });
      assert.equal(hint.match(/TV-001: sign in to the dashboard — rerun TV-001/g)?.length, 1);
      assert.match(hint, /TV-001: sign in to GitLab — rerun TV-001/);
      assert.match(hint, /TV-002: restore the GitLab login — rerun TV-002/);
    });
  } finally { rmSync(current.root, { recursive: true, force: true }); }
});

test('advance persists one guarded transition and rejects stale or empty moves', () => {
  const current = fixture((progress) => { progress.state = 'PLANNING'; });
  try {
    withPluginRoot(current.root, () => {
      const result = runCcNexsCommand(['advance', '51', '--from', 'PLANNING', '--to', 'PLAN_REVIEWING', '--reason', 'planner done'], { cwd: current.root });
      assert.equal(result.to, 'PLAN_REVIEWING');
      assert.equal(result.expectedNext, 'PLAN_REVIEWING');
      const progress = readProgressV2(join(current.docs, 'progress.json'));
      assert.equal(progress.state, 'PLAN_REVIEWING');
      assert.equal(progress.events.at(-1).reason, 'planner done');
      assert.match(readFileSync(join(current.docs, 'progress.md'), 'utf8'), /current_state: PLAN_REVIEWING/);
      assert.throws(() => advanceFeatureState({ cwd: current.root, featureId: '51', from: 'PLANNING', to: 'PLAN_REVIEWING' }), /state mismatch/);
      assert.throws(() => advanceFeatureState({ cwd: current.root, featureId: '51', from: 'PLAN_REVIEWING', to: 'PLAN_REVIEWING' }), /equals the current state/);
      assert.throws(() => runCcNexsCommand(['advance', '51', '--to', 'X'], { cwd: current.root }), /--from/);
      assert.equal(readProgressV2(join(current.docs, 'progress.json')).revision, progress.revision);
    });
  } finally { rmSync(current.root, { recursive: true, force: true }); }
});

test('advance refuses a jump the workflow does not take unless a human authorizes the recovery', () => {
  const current = fixture((progress) => { progress.state = 'PLANNING'; });
  try {
    withPluginRoot(current.root, () => {
      const file = join(current.docs, 'progress.json');
      assert.throws(() => runCcNexsCommand(['advance', '51', '--from', 'PLANNING', '--to', 'TEST_RELEASE', '--reason', 'skip ahead'], { cwd: current.root }),
        /PLANNING -> TEST_RELEASE is not a workflow transition \(next: PLAN_REVIEWING\)/);
      assert.throws(() => runCcNexsCommand(['advance', '51', '--from', 'PLANNING', '--to', 'TEST_RELEASE', '--recover'], { cwd: current.root }), /requires --authorization-evidence/);
      assert.equal(readProgressV2(file).state, 'PLANNING');
      runCcNexsCommand(['advance', '51', '--from', 'PLANNING', '--to', 'HUMAN_INTERVENTION', '--reason', 'needs a decision'], { cwd: current.root });
      assert.throws(() => runCcNexsCommand(['advance', '51', '--from', 'HUMAN_INTERVENTION', '--to', 'PLANNING'], { cwd: current.root }), /not a workflow transition/);
      runCcNexsCommand(['advance', '51', '--from', 'HUMAN_INTERVENTION', '--to', 'PLANNING', '--recover', '--authorization-evidence', 'user: replan with the new scope'], { cwd: current.root });
      const recovered = readProgressV2(file);
      assert.equal(recovered.state, 'PLANNING');
      assert.deepEqual(recovered.events.at(-2).data, { from: 'HUMAN_INTERVENTION', to: 'PLANNING', candidate: null, authorization_evidence: 'user: replan with the new scope' });
    });
  } finally { rmSync(current.root, { recursive: true, force: true }); }
});

test('the Orchestrator returns a stuck candidate in test to repair on observed evidence, and nothing else', () => {
  const roots = [];
  const make = (state, { reviewed = true, status = 'idle' } = {}) => {
    const current = fixture((progress) => {
      progress.state = state;
      progress.gates.plan = { approved: true, binding: { combined_sha256: 'plan' } };
      progress.local_verification = { status: 'passed', context: 'implementation', candidate_fingerprint: 'fp', attempts: [{ fingerprint: 'fp', status: 'passed' }] };
      progress.delivery.test.status = status;
      if (reviewed) progress.review_baseline = { status: 'passed', round: 'consolidated', fingerprint: 'fp', plan_binding: 'plan' };
    });
    roots.push(current.root);
    return current;
  };
  const advance = (current, ...args) => withPluginRoot(current.root, () => runCcNexsCommand(['advance', '51', ...args], { cwd: current.root }));
  try {
    const blocked = make('TEST_RELEASE_BLOCKED');
    assert.throws(() => advance(blocked, '--from', 'TEST_RELEASE_BLOCKED', '--to', 'TEST_FIXING', '--recover'), /requires --reason/);
    advance(blocked, '--from', 'TEST_RELEASE_BLOCKED', '--to', 'TEST_FIXING', '--recover', '--reason', 'the deploy job fails compiling the candidate');
    const repaired = readProgressV2(join(blocked.docs, 'progress.json'));
    assert.equal(repaired.state, 'TEST_FIXING');
    assert.deepEqual(repaired.events.at(-2).data, { from: 'TEST_RELEASE_BLOCKED', to: 'TEST_FIXING', candidate: 'fp', orchestrator_reason: 'the deploy job fails compiling the candidate' });
    const next = withPluginRoot(blocked.root, () => featureStatus({ cwd: blocked.root, featureId: '51' }).next);
    assert.deepEqual([next.role, next.action], ['lean-developer', 'fix_test'], 'the earlier local pass does not replace the repair');

    const manual = make('TEST_DEPLOYED_NEEDS_MANUAL_VERIFY');
    assert.throws(() => advance(manual, '--from', 'TEST_DEPLOYED_NEEDS_MANUAL_VERIFY', '--to', 'TEST_VERIFIED', '--recover', '--reason', 'looks fine'), /requires --authorization-evidence/);
    const pending = make('PLAN_PENDING_HUMAN');
    assert.throws(() => advance(pending, '--from', 'PLAN_PENDING_HUMAN', '--to', 'IMPLEMENTING', '--recover', '--reason', 'start'), /requires --authorization-evidence/);
    const implementing = make('IMPLEMENTING');
    assert.throws(() => advance(implementing, '--from', 'IMPLEMENTING', '--to', 'TEST_FIXING', '--recover', '--reason', 'skip'), /requires --authorization-evidence/);
    assert.throws(() => advance(blocked, '--from', 'TEST_FIXING', '--to', 'HOTFIX_FIXING', '--recover', '--authorization-evidence', 'user: go'), /not a lean state/);
    const running = make('TEST_RELEASE', { status: 'running' });
    assert.throws(() => advance(running, '--from', 'TEST_RELEASE', '--to', 'BASE_CHANGED', '--recover', '--reason', 'base moved'), /in flight/);
    const locked = make('TEST_RELEASE_BLOCKED');
    const unlock = acquireTestReleaseLock(join(locked.docs, 'progress.json'));
    try {
      assert.throws(() => advance(locked, '--from', 'TEST_RELEASE_BLOCKED', '--to', 'BASE_CHANGED', '--recover', '--reason', 'base moved'), /a test release is running/);
    } finally { unlock(); }
    assert.equal(readProgressV2(join(locked.docs, 'progress.json')).events.filter((event) => event.type === 'state.recovery_authorized').length, 0);
    for (const to of ['PARSE_HOTFIX_REVIEW', 'PARSE_HOTFIX_DELTA_REVIEW', 'PARSE_HOTFIX_TEST']) {
      assert.throws(() => advance(locked, '--from', 'TEST_RELEASE_BLOCKED', '--to', to, '--recover', '--authorization-evidence', 'user: go'), /not a lean state/);
    }
    const unreviewed = make('TEST_RELEASE_BLOCKED', { reviewed: false });
    assert.throws(() => advance(unreviewed, '--from', 'TEST_RELEASE_BLOCKED', '--to', 'TEST_FIXING', '--recover', '--reason', 'deploy failed'), /no full Review/);
  } finally { for (const root of roots) rmSync(root, { recursive: true, force: true }); }
});

test('in-flight releases stay with their receipt controller even when recovery is authorized', t => {
  for (const mode of ['lean', 'hotfix']) {
    const prefix = mode === 'lean' ? '' : 'HOTFIX_';
    const release = prefix + 'TEST_RELEASE';
    const verifying = prefix + 'TEST_VERIFYING';
    const repair = mode === 'lean' ? 'TEST_FIXING' : 'HOTFIX_FIXING';
    const authorized = ['--recover', '--authorization-evidence', 'user: recover'];
    for (const status of ['running', 'deploying', 'awaiting_receipt']) {
      const current = fixture(progress => {
        progress.mode = mode;
        progress.state = release;
        progress.delivery.test.status = status;
      });
      t.after(() => rmSync(current.root, { recursive: true, force: true }));
      withPluginRoot(current.root, () => {
        const move = (from, to, ...args) => runCcNexsCommand(['advance', '51', '--from', from, '--to', to, ...args], { cwd: current.root });
        assert.throws(() => move(release, verifying), /in flight/);
        assert.throws(() => move(release, 'HUMAN_INTERVENTION'), /in flight/);
        assert.throws(() => move(release, repair, ...authorized), /in flight/);
        const file = join(current.docs, 'progress.json');
        const stranded = readProgressV2(file);
        assert.equal(stranded.revision, 0);
        // v0.21.8 could leave the receipt in the wrong state. Return only to
        // the original controller without starting a different deployment.
        stranded.state = verifying;
        writeProgressV2(file, stranded);
        assert.throws(() => move(verifying, repair, ...authorized), /in flight/);
        move(verifying, release, ...authorized);
        assert.equal(featureStatus({ cwd: current.root, featureId: '51' }).next.action, 'poll_test_release');
      });
    }
  }
});

test('events no controller writes are reported', () => {
  const events = ['state.transition', 'delivery.test.verification_passed', 'review.closure_passed', 'local_verification.deferred_to_test', 'hotfix.scope_revised', 'gate.release.change_requested.scope']
    .map((type) => ({ type }));
  assert.deepEqual(unrecognizedEvents({ events }), []);
  assert.deepEqual(unrecognizedEvents({ events: [...events, { type: 'hotfix.review_accepted' }, { type: 'delivery.test.priority_repair_authorized' }, { type: 'runtime.migrated' }] }),
    ['hotfix.review_accepted', 'delivery.test.priority_repair_authorized', 'runtime.migrated']);
});

function routedFixture(t, { hotfix = false } = {}) {
  const { root, docs } = fixture(progress => {
    progress.mode = hotfix ? 'hotfix' : 'lean';
    progress.state = hotfix ? 'HOTFIX_IMPLEMENTING' : 'IMPLEMENTING';
  });
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, '.cc-nexs', 'workspace.yml'), 'version: 1\nrepositories:\n  - id: api\n    path: api\n    base_branch: main\n    test_branch: test\n');
  const api = join(root, 'api');
  mkdirSync(api);
  const git = (...args) => execFileSync('git', args, { cwd: api, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'feature/demo');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  git('commit', '--allow-empty', '-m', 'base');
  const base = git('rev-parse', 'HEAD');
  writeFileSync(join(api, 'app.js'), 'const a = 1;\n');
  git('add', 'app.js');
  git('commit', '-m', 'implementation');
  const commit = git('rev-parse', 'HEAD');
  const ref = 'refs/cc-nexs/candidates/51-snapshot/api';
  git('update-ref', ref, commit);
  const file = join(docs, 'progress.json');
  const p = readProgressV2(file);
  p.repositories.api = { branch: 'feature/demo', worktree: 'api', base_branch: 'main', base_commit: base, candidate: { ref, commit, paths: ['app.js'] } };
  const matrix = '| Check | AC | Type | Command |\n|---|---|---|---|\n| LV-001 | AC-001 | unit | node test |';
  if (hotfix) {
    writeFileSync(join(docs, 'hotfix.md'), [
      '<!-- HOTFIX-SCOPE START -->', '- severity: P2', '- related_feature: -', '- intended_paths: app.js',
      '- acceptance_contract_change: no', '- api_contract_change: no', '- database_schema_change: no',
      '- permission_model_change: no', '- broad_refactor: no', matrix, '<!-- HOTFIX-SCOPE END -->',
    ].join('\n'));
    p.hotfix = { severity: 'P2', related_feature: null, scope_binding: hotfixScopeBinding(docs), review_required: false };
  } else {
    writeFileSync(join(docs, 'requirements.md'), '# Requirements\n- AC-001\n');
    writeFileSync(join(docs, 'plan.md'), [
      '<!-- APPROVAL-SCOPE START -->', '- risk_tier: high', '- delivery_lane: standard',
      '- test_delivery.api: deploy', matrix, '<!-- APPROVAL-SCOPE END -->',
    ].join('\n'));
    p.gates.plan = { approved: true, binding: planApprovalBinding(docs) };
  }
  writeProgressV2(file, p);
  const run = (command, ...args) => withPluginRoot(root, () =>
    runCcNexsCommand([command, '51', '--progress', file, ...args], { cwd: root }));
  const verify = (ok = true, ...flags) => run('verify-local', ok ? '--passed' : '--failed', '--evidence-json',
    JSON.stringify({ check: 'LV-001', command: 'node test', proof: 'result', result: ok ? 'passed' : 'failed', exit_code: ok ? 0 : 1 }), ...flags);
  const review = (blocked = false, ...flags) => withPluginRoot(root, () => recordReviewFixture(root, file, { blocked, flags: ['--advance', ...flags] }));
  return { file, run, verify, review, moveRef: () => git('update-ref', ref, base) };
}

test('next consumes recorded facts, stops for independent review, manual deploy and Gateway B', t => {
  const { file, run, verify, review } = routedFixture(t);
  const local = verify(true, '--advance').route;
  assert.deepEqual(local.advanced, ['LOCAL_VERIFYING']);
  assert.equal(local.next.action, 'review_candidate');
  assert.match(run('review-panel').brief_inputs.role_file, /lean-reviewer\.md$/);
  run('advance', '--from', 'LOCAL_VERIFYING', '--to', 'CONSOLIDATED_REVIEW');
  assert.throws(() => run('advance', '--from', 'CONSOLIDATED_REVIEW', '--to', 'PARSE_CONSOLIDATED_REVIEW'), /record-review/);
  assert.equal(run('next').next.action, 'record_review');
  assert.throws(() => run('record-review', '--passed', '--advance'), /stored panel/);
  const manual = review(false, '--no-auto-test-release').route;
  assert.deepEqual(manual.advanced, ['PARSE_CONSOLIDATED_REVIEW', 'CANDIDATE_READY', 'TEST_RELEASE']);
  assert.equal(manual.next.action, 'await_deploy_approval');
  assert.equal(manual.next.stop, true);
  const resumed = run('next');
  assert.deepEqual(resumed.advanced, []);
  assert.equal(resumed.revision, manual.revision);
  assert.equal(resumed.next.action, 'release_test');
  const p = readProgressV2(file);
  assert.deepEqual(p.delivery.test.attempts, []);
  p.delivery.test.status = 'verified';
  const attempt = {
    id: 'test-release-1', fingerprint: p.local_verification.candidate_fingerprint,
    status: 'verified', deployment: { environment: 'test' }, environment_revision: { api: 'sha' },
    source: p.local_verification.attempts.at(-1).source, pipeline: { id: 'p' },
    integrations: { api: { sourceCommit: p.local_verification.attempts.at(-1).source.api, integrationCommit: 'sha' } },
    verification: { result: 'passed', evidence: ['smoke passed'], scope_sha256: p.gates.plan.binding.combined_sha256 },
    invalidated_at: '2026-06-30',
  };
  p.delivery.test.attempts = [attempt];
  writeProgressV2(file, p);
  assert.throws(() => run('next'), /record test verification/);
  delete attempt.invalidated_at;
  writeProgressV2(file, p);
  const gate = run('next');
  assert.deepEqual(gate.advanced, ['TEST_VERIFIED', 'RELEASE_PENDING_HUMAN']);
  assert.equal(gate.next.action, 'await_release_approval');
  assert.equal(gate.input.workflow.release_approved, false);
  assert.equal(run('next').revision, gate.revision);
});

test('legacy parse states can bind an outstanding result without recovery or skipping blockers', t => {
  const { file, run, verify, review } = routedFixture(t);
  verify(true, '--advance');
  const p = readProgressV2(file);
  p.state = 'PARSE_CONSOLIDATED_REVIEW';
  writeProgressV2(file, p);
  assert.match(run('next').hint, /record-review 51/);
  const result = review(true).route;
  assert.deepEqual(result.advanced, ['CONSOLIDATED_REVIEW_BLOCKED']);
  assert.equal(result.next.action, 'fix_review');
});

test('a repair needing its first Review cannot substitute a delta for the full candidate', t => {
  const { file, run, verify, review } = routedFixture(t);
  const progress = readProgressV2(file);
  progress.state = 'TEST_FIXING';
  writeProgressV2(file, progress);
  const local = verify(true, '--advance').route;
  assert.equal(local.input.state, 'LOCAL_REVERIFYING');
  assert.equal(local.next.action, 'review_candidate');
  assert.throws(() => run('record-review', '--closure', '--passed'), /no reviewed baseline/);
  const reviewed = review().route;
  assert.equal(reviewed.input.state, 'TEST_RELEASE');
  assert.equal(readProgressV2(file).review.closure_attempts, 0);
});

test('hotfix without required review has no pending review or implicit deployment', t => {
  const { verify } = routedFixture(t, { hotfix: true });
  const status = verify(true, '--advance', '--no-auto-test-release').route;
  assert.deepEqual(status.advanced, ['HOTFIX_IMPLEMENTED', 'HOTFIX_LOCAL_VERIFYING', 'HOTFIX_CANDIDATE_READY', 'HOTFIX_TEST_RELEASE']);
  assert.equal(status.milestones.find(row => row.id === 'review').status, 'skipped');
  assert.equal(status.next.action, 'await_deploy_approval');
});

for (const hotfix of [false, true]) {
  test(`local failures stop for repair in ${hotfix ? 'Hotfix' : 'Lean'}`, t => {
    const { verify } = routedFixture(t, { hotfix });
    const status = verify(false, '--advance').route;
    assert.equal(status.input.state, hotfix ? 'HOTFIX_LOCAL_VERIFY_FAILED' : 'LOCAL_VERIFY_FAILED');
    assert.equal(status.next.action, 'fix_local');
  });
}

test('next refuses stale local evidence after a ref moves', t => {
  const { file, verify, moveRef, run } = routedFixture(t);
  verify();
  moveRef();
  assert.throws(() => run('next'), /current candidate refs|candidate.*match/);
  assert.equal(readProgressV2(file).state, 'IMPLEMENTING');
});
