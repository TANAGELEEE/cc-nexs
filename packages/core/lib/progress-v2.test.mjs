import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  appendProgressEvent,
  assertDeferredChecksClosed,
  beginTestRelease,
  completeTestRelease,
  createProgressV2,
  candidateFingerprint,
  readProgressV2,
  recordConsolidatedReview,
  recordLocalVerification,
  recordRepositoryCandidate,
  recordRepositoryCandidatePrepared,
  recordRepositoryAssignments,
  recordTestIntegration,
  recordTestVerification,
  recordReleaseChangeRequest,
  reopenTestRelease,
  writeProgressV2,
} from './progress-v2.mjs';

test('progress v2 appends idempotent events and rejects stale writers', () => {
  const root = mkdtempSync(join(tmpdir(), 'cc-nexs-progress-'));
  const file = join(root, 'progress.json');
  try {
    writeProgressV2(file, createProgressV2({ featureId: '01', featureSlug: 'demo', preset: 'preset-standard' }));
    appendProgressEvent(file, { type: 'state.transition', from: 'INIT', to: 'REQ_DRAFTED', expectedRevision: 0, eventId: 'event-1' });
    appendProgressEvent(file, { type: 'state.transition', from: 'INIT', to: 'REQ_DRAFTED', eventId: 'event-1' });
    const progress = readProgressV2(file);
    assert.equal(progress.state, 'REQ_DRAFTED');
    assert.equal(progress.revision, 1);
    assert.equal(progress.events.length, 1);
    assert.throws(() => appendProgressEvent(file, { type: 'state.transition', from: 'REQ_DRAFTED', to: 'SPEC_DRAFTED', expectedRevision: 0 }), /stale progress revision/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Gateway B implementation feedback invalidates current evidence and returns to a bounded delta loop', () => {
  const root = mkdtempSync(join(tmpdir(), 'cc-nexs-gateway-b-change-'));
  const file = join(root, 'progress.json');
  try {
    const progress = createProgressV2({ featureId: '03d', featureSlug: 'gateway-change', preset: 'preset-standard' });
    progress.state = 'RELEASE_PENDING_HUMAN';
    progress.local_verification = { status: 'passed', candidate_fingerprint: 'candidate', attempts: [{ fingerprint: 'candidate', status: 'passed' }] };
    progress.review = { status: 'passed', candidate_fingerprint: 'candidate', reviewed_commits: { api: 'abc' }, blocking_findings: [], closure_attempts: 0, gateway_b_delta_attempts: 0 };
    progress.delivery.test.status = 'verified';
    progress.gates.release = { approved: false, binding: null };
    writeProgressV2(file, progress);

    const { request } = recordReleaseChangeRequest(file, {
      kind: 'implementation', feedback: '调整错误提示', affectedAcs: ['AC-001'], paths: ['web/src/error.ts'], actor: 'product-owner',
    });
    const saved = readProgressV2(file);
    assert.equal(request.id, 'gateway-b-1');
    assert.equal(saved.state, 'GATEWAY_B_CHANGE_REQUESTED');
    assert.equal(saved.local_verification.status, 'idle');
    assert.equal(saved.review.status, 'idle');
    assert.equal(saved.delivery.test.status, 'idle');
    assert.equal(saved.change_requests.current, 'gateway-b-1');
    assert.equal(saved.delivery.test.attempts.length, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Gateway B evidence feedback stays at the gate while scope feedback invalidates Gateway A', () => {
  const root = mkdtempSync(join(tmpdir(), 'cc-nexs-gateway-b-kinds-'));
  const file = join(root, 'progress.json');
  try {
    const progress = createProgressV2({ featureId: '03e', featureSlug: 'gateway-kinds', preset: 'preset-standard' });
    progress.state = 'RELEASE_PENDING_HUMAN';
    progress.gates.plan = { approved: true, binding: { combined_sha256: 'approved' } };
    progress.plan_review = { status: 'passed', plan_sha256: 'a'.repeat(64), rounds: 2, blocking_findings: [] };
    writeProgressV2(file, progress);
    recordReleaseChangeRequest(file, { kind: 'evidence', feedback: '补充截图', actor: 'owner' });
    let saved = readProgressV2(file);
    assert.equal(saved.state, 'RELEASE_PENDING_HUMAN');
    assert.equal(saved.gates.plan.approved, true);

    recordReleaseChangeRequest(file, { kind: 'scope', feedback: '新增 AC', affectedAcs: ['AC-002'], actor: 'owner' });
    saved = readProgressV2(file);
    assert.equal(saved.state, 'SCOPE_CHANGE_REQUESTED');
    assert.equal(saved.gates.plan.approved, false);
    assert.equal(saved.plan_review, null);
    assert.equal(saved.change_requests.current, 'gateway-b-2');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a failed Lean test attempt can reopen planning through a scope change only', () => {
  const root = mkdtempSync(join(tmpdir(), 'cc-nexs-test-failed-scope-'));
  const file = join(root, 'progress.json');
  try {
    const progress = createProgressV2({ featureId: '03f', featureSlug: 'test-failed-scope', preset: 'preset-standard' });
    progress.state = 'TEST_VERIFY_FAILED';
    progress.gates.plan = { approved: true, binding: { combined_sha256: 'approved' } };
    progress.plan_review = { status: 'passed', plan_sha256: 'a'.repeat(64), rounds: 1, blocking_findings: [] };
    progress.local_verification = { status: 'passed', candidate_fingerprint: 'candidate', attempts: [{ fingerprint: 'candidate', status: 'passed' }] };
    progress.review = { status: 'passed', candidate_fingerprint: 'candidate', reviewed_commits: { api: 'abc' }, blocking_findings: [], closure_attempts: 0, gateway_b_delta_attempts: 0 };
    progress.delivery.test.status = 'verify_failed';
    progress.delivery.test.attempts = [{ id: 'test-release-1', status: 'succeeded', verification: { status: 'blocked' } }];
    writeProgressV2(file, progress);

    assert.throws(() => recordReleaseChangeRequest(file, { kind: 'implementation', feedback: 'fix', actor: 'owner' }), /TEST_FIXING/);
    assert.throws(() => recordReleaseChangeRequest(file, { kind: 'evidence', feedback: 'proof', actor: 'owner' }), /record-test-verification/);

    const { request } = recordReleaseChangeRequest(file, { kind: 'scope', feedback: 'fix needs an unapproved path', paths: ['src/b.js'], actor: 'owner' });
    const saved = readProgressV2(file);
    assert.equal(request.from_state, 'TEST_VERIFY_FAILED');
    assert.equal(saved.state, 'SCOPE_CHANGE_REQUESTED');
    assert.equal(saved.gates.plan.approved, false);
    assert.equal(saved.plan_review, null);
    assert.equal(saved.local_verification.status, 'idle');
    assert.equal(saved.review.status, 'idle');
    assert.equal(saved.delivery.test.status, 'idle');
    assert.deepEqual(saved.delivery.test.attempts.map((attempt) => attempt.id), ['test-release-1']);
    assert.equal(saved.events.at(-1).from, 'TEST_VERIFY_FAILED');

    saved.state = 'IMPLEMENTING';
    writeProgressV2(file, saved);
    assert.throws(() => recordReleaseChangeRequest(file, { kind: 'scope', feedback: 'too early', actor: 'owner' }), /RELEASE_PENDING_HUMAN or .*TEST_VERIFY_FAILED/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Hotfix Gateway B implementation feedback enters one bounded repair path and scope expansion is rejected', () => {
  const root = mkdtempSync(join(tmpdir(), 'cc-nexs-hotfix-gateway-b-'));
  const file = join(root, 'progress.json');
  try {
    const progress = createProgressV2({ featureId: '03h', featureSlug: 'hotfix-gate', preset: 'preset-standard', mode: 'hotfix' });
    progress.state = 'HOTFIX_RELEASE_PENDING_HUMAN';
    progress.hotfix = {
      severity: 'P2', related_feature: null, review_required: true, scope_bound_at: new Date().toISOString(),
      scope_binding: { hotfix_scope_sha256: 'scope', severity: 'P2', related_feature: null, file: 'hotfix.md' },
    };
    writeProgressV2(file, progress);
    recordReleaseChangeRequest(file, { kind: 'implementation', feedback: '修正边界处理', paths: ['src/a.js'], actor: 'owner' });
    let saved = readProgressV2(file);
    assert.equal(saved.state, 'HOTFIX_CHANGE_REQUESTED');
    saved.state = 'HOTFIX_RELEASE_PENDING_HUMAN';
    writeProgressV2(file, saved);
    assert.throws(() => recordReleaseChangeRequest(file, { kind: 'scope', feedback: '新增接口', actor: 'owner' }), /new lean change|use lean instead/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Hotfix test verification failures increment the persisted circuit-breaker counter', () => {
  const root = mkdtempSync(join(tmpdir(), 'cc-nexs-hotfix-test-counter-'));
  const file = join(root, 'progress.json');
  try {
    const progress = createProgressV2({ featureId: '03i', featureSlug: 'hotfix-counter', preset: 'preset-standard', mode: 'hotfix' });
    writeProgressV2(file, progress);
    const started = beginTestRelease(file, { source: { api: 'abc123' } });
    completeTestRelease(file, {
      attemptId: started.attempt.id,
      status: 'succeeded',
      pipeline: { id: 'hotfix-pipeline' },
      deployment: { environment: 'test' },
      environmentRevision: { api: 'test123' },
    });
    recordTestVerification(file, { attemptId: started.attempt.id, result: 'blocked', evidence: ['BUG still reproduces'] });
    recordTestVerification(file, { attemptId: started.attempt.id, result: 'blocked', evidence: ['duplicate command retry'] });
    const saved = readProgressV2(file);
    assert.equal(saved.counters.fix_per_bug.HOTFIX_TEST, 1);
    assert.equal(saved.events.at(-1).data.hotfix_test_failures, 1);
    assert.equal(saved.events.at(-1).data.duplicate_attempt_result, true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('repository assignments persist only workspace-relative paths', () => {
  const root = mkdtempSync(join(tmpdir(), 'cc-nexs-progress-path-'));
  const file = join(root, 'progress.json');
  try {
    writeProgressV2(file, createProgressV2({ featureId: '02', featureSlug: 'paths', preset: 'preset-standard' }));
    recordRepositoryAssignments(file, [{ repository: 'api', branch: 'feature/02-paths', worktree: join(root, '.worktrees/02-paths/api'), baseBranch: 'master', baseCommit: 'abc123' }], { workspaceRoot: root });
    const progress = readProgressV2(file);
    assert.equal(progress.repositories.api.worktree, '.worktrees/02-paths/api');
    assert.equal(progress.repositories.api.base_branch, 'master');
    assert.equal(progress.repositories.api.base_commit, 'abc123');
    assert.equal(JSON.stringify(progress).includes(root), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('new progress defaults to final-only automatic test delivery', () => {
  const progress = createProgressV2({ featureId: '03', featureSlug: 'delivery', preset: 'preset-standard', mode: 'full' });
  assert.equal(progress.delivery.strategy, 'final_only');
  assert.equal(progress.delivery.test.policy, 'auto_if_ready');
  assert.deepEqual(progress.delivery.test.attempts, []);
});

test('new progress uses lean as the default mode', () => {
  const progress = createProgressV2({ featureId: '03a', featureSlug: 'lean-default', preset: 'preset-standard' });
  assert.equal(progress.mode, 'lean');
  assert.equal(progress.gates.plan.approved, false);
  assert.equal(progress.gates.release.approved, false);
});

test('Lean evidence is candidate-bound and candidate changes invalidate stale approvals', () => {
  const root = mkdtempSync(join(tmpdir(), 'cc-nexs-progress-lean-'));
  const file = join(root, 'progress.json');
  try {
    const progress = createProgressV2({ featureId: '03b', featureSlug: 'lean-evidence', preset: 'preset-standard' });
    progress.repositories.api = { branch: 'feature/03b-lean-evidence', worktree: '.worktrees/03b-lean-evidence/api', candidate: null };
    progress.gates.release = { approved: true, binding: { candidate_fingerprint: 'old' } };
    writeProgressV2(file, progress);
    const source = { api: 'abc123' };
    recordLocalVerification(file, { source, status: 'passed', evidence: [{ check: 'build', result: 'passed', command: 'npm run build', exit_code: 0, proof: 'compiled successfully' }] });
    recordConsolidatedReview(file, { source, status: 'passed' });
    let saved = readProgressV2(file);
    assert.equal(saved.local_verification.candidate_fingerprint, candidateFingerprint(source));
    assert.equal(saved.review.candidate_fingerprint, candidateFingerprint(source));

    recordRepositoryCandidate(file, 'api', {
      commit: 'def456', candidateRef: 'refs/cc-nexs/candidates/03b-lean-evidence/api', staged: ['src/api.js'],
    });
    saved = readProgressV2(file);
    assert.equal(saved.local_verification.status, 'idle');
    assert.equal(saved.review.status, 'idle');
    assert.equal(saved.gates.release.approved, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('consolidated Review rejects a candidate not covered by local verification', () => {
  const root = mkdtempSync(join(tmpdir(), 'cc-nexs-progress-review-bind-'));
  const file = join(root, 'progress.json');
  try {
    writeProgressV2(file, createProgressV2({ featureId: '03c', featureSlug: 'review-bind', preset: 'preset-standard' }));
    recordLocalVerification(file, { source: { api: 'abc123' }, status: 'passed', evidence: [{ check: 'smoke', result: 'passed', command: 'node smoke.mjs', exit_code: 0, proof: 'API smoke passed' }] });
    assert.throws(
      () => recordConsolidatedReview(file, { source: { api: 'def456' }, status: 'passed' }),
      /same candidate/,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Lean Review accepts exact-candidate local evidence deferred to test', () => {
  const root = mkdtempSync(join(tmpdir(), 'cc-nexs-progress-review-deferred-'));
  const file = join(root, 'progress.json');
  try {
    writeProgressV2(file, createProgressV2({ featureId: '03d', featureSlug: 'review-deferred', preset: 'preset-standard' }));
    const source = { api: 'abc123' };
    recordLocalVerification(file, {
      source,
      status: 'deferred_to_test',
      evidence: [{ check: 'compile', result: 'passed', command: 'mvn package', exit_code: 0, proof: 'BUILD SUCCESS' }, {
        check: 'backend-start',
        result: 'deferred_to_test',
        reason: 'required infrastructure is unavailable locally',
        test_action: 'deploy to test and run smoke',
      }],
    });
    recordConsolidatedReview(file, { source, status: 'passed' });
    assert.equal(readProgressV2(file).review.status, 'passed');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Lean rejects mixed failed/deferred evidence and requires every deferral in passing test evidence', () => {
  const root = mkdtempSync(join(tmpdir(), 'cc-nexs-progress-deferral-close-'));
  const file = join(root, 'progress.json');
  try {
    writeProgressV2(file, createProgressV2({ featureId: '03e', featureSlug: 'deferral-close', preset: 'preset-standard' }));
    const source = { api: 'abc123' };
    const deferred = {
      check: 'backend-start', result: 'deferred_to_test',
      reason: 'shared infrastructure unavailable', test_action: 'run API smoke in test',
    };
    assert.throws(() => recordLocalVerification(file, {
      source,
      status: 'deferred_to_test',
      evidence: [deferred, { check: 'compile', result: 'failed', command: 'mvn package', exit_code: 1, proof: 'COMPILATION ERROR' }],
    }), /structured test deferral evidence/);
    assert.throws(() => recordLocalVerification(file, {
      source,
      status: 'deferred_to_test',
      evidence: [deferred, { check: 'lint', result: 'blocked' }],
    }), /structured test deferral evidence/);

    recordLocalVerification(file, { source, status: 'deferred_to_test', evidence: [{ check: 'compile', result: 'passed', command: 'mvn package', exit_code: 0, proof: 'BUILD SUCCESS' }, deferred] });
    const started = beginTestRelease(file, { source });
    completeTestRelease(file, {
      attemptId: started.attempt.id,
      status: 'succeeded',
      pipeline: { id: 'p-deferral' },
      deployment: { environment: 'test' },
      environmentRevision: { api: 'test123' },
    });
    assert.throws(
      () => recordTestVerification(file, { attemptId: started.attempt.id, result: 'passed', evidence: ['API smoke passed'] }),
      /must close deferred checks: backend-start/,
    );
    assert.throws(
      () => recordTestVerification(file, {
        attemptId: started.attempt.id,
        result: 'passed',
        evidence: [{ check: 'backend-start', result: 'passed' }],
      }),
      /must close deferred checks: backend-start/,
    );
    const current = readProgressV2(file);
    const waiver = (authorization_evidence) => [{ check: 'backend-start', result: 'waived', authorization_evidence }];
    assert.doesNotThrow(() => assertDeferredChecksClosed(current, current.delivery.test.attempts.at(-1), waiver('owner e1: skip backend-start')));
    assert.throws(() => assertDeferredChecksClosed(current, current.delivery.test.attempts.at(-1), waiver(' ')), /must close deferred checks: backend-start/);
    recordTestVerification(file, {
      attemptId: started.attempt.id,
      result: 'passed',
      evidence: [{
        check: 'backend-start', result: 'passed',
        proof: 'test deployment started and API smoke returned 200',
      }],
    });
    assert.equal(readProgressV2(file).delivery.test.status, 'verified');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('test release attempts are idempotent and retain integration plus verification evidence', () => {
  const root = mkdtempSync(join(tmpdir(), 'cc-nexs-progress-release-'));
  const file = join(root, 'progress.json');
  try {
    writeProgressV2(file, createProgressV2({ featureId: '04', featureSlug: 'release', preset: 'preset-standard' }));
    const first = beginTestRelease(file, { source: { api: 'abc123', web: 'def456' } });
    const duplicate = beginTestRelease(file, { source: { web: 'def456', api: 'abc123' } });
    assert.equal(duplicate.reused, true);
    assert.equal(duplicate.attempt.id, first.attempt.id);

    recordTestIntegration(file, {
      attemptId: first.attempt.id,
      repository: 'api',
      sourceCommit: 'abc123',
      targetBranch: 'test',
      targetBefore: 'base123',
      integrationCommit: 'merge123',
    });
    completeTestRelease(file, {
      attemptId: first.attempt.id,
      status: 'deploying',
      pipeline: {
        id: '42',
        metadata: { provider: 'ci', run: 42 },
        url: 'https://ci.example/pipelines/42',
      },
    });
    // Another task's later pipeline that deploys a tip containing this integration takes over.
    const later = { id: '43', metadata: { provider: 'ci', run: 43 }, url: 'https://ci.example/pipelines/43' };
    completeTestRelease(file, { attemptId: first.attempt.id, status: 'deploying', pipeline: later });
    assert.deepEqual(readProgressV2(file).delivery.test.attempts.at(-1).superseded_pipelines, [{ id: '42', metadata: { provider: 'ci', run: 42 }, url: 'https://ci.example/pipelines/42' }]);
    completeTestRelease(file, {
      attemptId: first.attempt.id,
      status: 'succeeded',
      pipeline: {
        url: 'https://ci.example/pipelines/43',
        metadata: { run: 43, provider: 'ci' },
        id: '43',
      },
      deployment: { environment: 'test' },
      environmentRevision: { api: 'merge123' },
    });
    recordTestVerification(file, { attemptId: first.attempt.id, result: 'passed', evidence: ['test-report.md'] });

    const progress = readProgressV2(file);
    const attempt = progress.delivery.test.attempts[0];
    assert.equal(attempt.integrations.api.integrationCommit, 'merge123');
    assert.equal(attempt.pipeline.id, '43');
    assert.equal(attempt.verification.result, 'passed');
    assert.equal(attempt.status, 'verified');
    assert.equal(progress.delivery.test.status, 'verified');
    assert.equal(progress.events.length, 6);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('invalidated test attempts retain history and require a fresh release even for the same candidate', () => {
  const root = mkdtempSync(join(tmpdir(), 'cc-nexs-invalidated-release-'));
  try {
    for (const status of ['running', 'succeeded', 'verified', 'deployed_needs_manual_verification']) {
      const file = join(root, `${status}.json`);
      const source = { api: 'abc123' };
      writeProgressV2(file, createProgressV2({ featureId: 'scope-fix', featureSlug: 'fix', preset: 'preset-standard', mode: 'hotfix' }));
      const first = beginTestRelease(file, { source });
      const deployed = {
        attemptId: first.attempt.id, status: 'succeeded', pipeline: { id: '42' },
        deployment: { environment: 'test' }, environmentRevision: { api: 'abc123' },
      };
      if (status !== 'running') completeTestRelease(file, deployed);
      if (status === 'verified' || status === 'deployed_needs_manual_verification') {
        recordTestVerification(file, {
          attemptId: first.attempt.id,
          result: status === 'verified' ? 'passed' : 'manual_required', evidence: ['original evidence'],
        });
      }
      const progress = readProgressV2(file);
      const original = progress.delivery.test.attempts[0];
      original.invalidated_at = new Date().toISOString();
      original.invalidation_reason = 'authorized scope revision';
      progress.delivery.test.status = 'idle';
      writeProgressV2(file, progress);
      assert.throws(() => recordTestVerification(file, { attemptId: original.id, result: 'passed' }), /attempt was invalidated/);
      assert.throws(() => completeTestRelease(file, deployed), /attempt was invalidated/);
      assert.throws(() => recordTestIntegration(file, {
        attemptId: original.id, repository: 'api', sourceCommit: source.api,
        targetBranch: 'test', targetBefore: 'base', integrationCommit: source.api,
      }), /attempt was invalidated/);
      const next = beginTestRelease(file, { source });
      assert.equal(next.reused, false);
      assert.equal(next.attempt.id, 'test-release-2');
      assert.equal(next.attempt.verification, null);
      assert.deepEqual(readProgressV2(file).delivery.test.attempts[0], original);
      assert.equal(beginTestRelease(file, { source }).reused, true);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a deployed attempt can pause for manual verification and later resume as verified', () => {
  const root = mkdtempSync(join(tmpdir(), 'cc-nexs-progress-manual-verify-'));
  const file = join(root, 'progress.json');
  try {
    writeProgressV2(file, createProgressV2({ featureId: '04b', featureSlug: 'manual-verify', preset: 'preset-standard' }));
    const started = beginTestRelease(file, { source: { api: 'abc123' } });
    completeTestRelease(file, {
      attemptId: started.attempt.id,
      status: 'succeeded',
      pipeline: { id: 'p1' },
      deployment: { environment: 'test' },
      environmentRevision: { api: 'merge123' },
    });
    recordTestVerification(file, {
      attemptId: started.attempt.id,
      result: 'manual_required',
      evidence: ['browser session unavailable after deployment'],
    });
    assert.equal(readProgressV2(file).delivery.test.status, 'deployed_needs_manual_verification');

    recordTestVerification(file, {
      attemptId: started.attempt.id,
      result: 'passed',
      evidence: ['manual test evidence'],
    });
    assert.equal(readProgressV2(file).delivery.test.status, 'verified');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a manually deferred verification can record a real product failure and leave the wait state', () => {
  const root = mkdtempSync(join(tmpdir(), 'cc-nexs-progress-manual-failed-'));
  const file = join(root, 'progress.json');
  try {
    writeProgressV2(file, createProgressV2({ featureId: '04c', featureSlug: 'manual-failed', preset: 'preset-standard' }));
    const started = beginTestRelease(file, { source: { api: 'abc123' } });
    completeTestRelease(file, {
      attemptId: started.attempt.id,
      status: 'succeeded',
      pipeline: { id: 'p1' },
      deployment: { environment: 'test' },
      environmentRevision: { api: 'merge123' },
    });
    recordTestVerification(file, {
      attemptId: started.attempt.id,
      result: 'manual_required',
      evidence: ['browser session unavailable'],
    });
    recordTestVerification(file, {
      attemptId: started.attempt.id,
      result: 'blocked',
      evidence: ['uploaded attachment cannot be opened'],
    });
    const saved = readProgressV2(file);
    assert.equal(saved.delivery.test.status, 'failed');
    assert.equal(saved.delivery.test.attempts.at(-1).verification.result, 'blocked');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('retry creates a new attempt instead of resuming a running release implicitly', () => {
  const root = mkdtempSync(join(tmpdir(), 'cc-nexs-progress-release-retry-'));
  const file = join(root, 'progress.json');
  try {
    const progress = createProgressV2({ featureId: '05', featureSlug: 'retry', preset: 'preset-standard' });
    progress.repositories.api = { branch: 'feature/05-retry', worktree: '.worktrees/05-retry/api', candidate: null };
    writeProgressV2(file, progress);
    const first = beginTestRelease(file, { source: { api: 'abc123' } });
    const duplicate = beginTestRelease(file, { source: { api: 'abc123' } });
    assert.equal(duplicate.reused, true);
    assert.equal(duplicate.attempt.status, 'running');
    assert.throws(() => recordRepositoryCandidate(file, 'api', {
      commit: 'def456', candidateRef: 'refs/cc-nexs/candidates/05-retry/api', staged: ['src/api.js'],
    }), /cannot update a repository candidate while test release is running/);
    assert.throws(() => recordRepositoryAssignments(file, [{
      repository: 'api', branch: 'feature/05-reassigned', worktree: join(root, '.worktrees/05-reassigned/api'),
    }], { workspaceRoot: root }), /cannot update a repository candidate while test release is running/);

    const retried = beginTestRelease(file, { source: { api: 'abc123' }, retry: true });
    assert.equal(retried.reused, false);
    assert.notEqual(retried.attempt.id, first.attempt.id);
    assert.equal(readProgressV2(file).delivery.test.attempts.length, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('deploying freezes candidates and a failed blocked release can reopen only by explicit retry', () => {
  const root = mkdtempSync(join(tmpdir(), 'cc-nexs-progress-release-reopen-'));
  const file = join(root, 'progress.json');
  try {
    const progress = createProgressV2({ featureId: '05b', featureSlug: 'reopen', preset: 'preset-standard' });
    progress.repositories.api = { branch: 'feature/05b-reopen', worktree: '.worktrees/05b-reopen/api', candidate: null };
    writeProgressV2(file, progress);
    const deploying = beginTestRelease(file, { source: { api: 'abc123' } });
    completeTestRelease(file, {
      attemptId: deploying.attempt.id,
      status: 'deploying',
      pipeline: { id: 'pipeline-1' },
    });
    assert.throws(() => recordRepositoryCandidate(file, 'api', {
      commit: 'def456', candidateRef: 'refs/cc-nexs/candidates/05b-reopen/api', staged: ['src/api.js'],
    }), /running or deploying/);
    assert.throws(() => recordRepositoryAssignments(file, [{
      repository: 'api', branch: 'feature/05b-reassigned', worktree: join(root, '.worktrees/05b-reassigned/api'),
    }], { workspaceRoot: root }), /running or deploying/);
    assert.throws(() => beginTestRelease(file, { source: { api: 'abc123' }, retry: true }), /must be resumed/);

    const failed = readProgressV2(file);
    failed.delivery.test.status = 'failed';
    failed.delivery.test.attempts.at(-1).status = 'failed';
    failed.state = 'TEST_RELEASE_BLOCKED';
    writeProgressV2(file, failed);
    reopenTestRelease(file, { expectedRevision: failed.revision });
    const retried = beginTestRelease(file, { source: { api: 'abc123' }, retry: true });
    assert.equal(retried.reused, false);
    assert.equal(readProgressV2(file).state, 'TEST_RELEASE');
    assert.equal(readProgressV2(file).delivery.test.attempts.length, 2);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('local verification mutation rejects unstructured and contradictory results before saving', () => {
  const root = mkdtempSync(join(tmpdir(), 'cc-nexs-progress-invalid-evidence-'));
  const file = join(root, 'progress.json');
  try {
    writeProgressV2(file, createProgressV2({ featureId: 'evidence', featureSlug: 'validation', preset: 'preset-standard' }));
    const passed = { check: 'regression', result: 'passed', command: 'node --test bug.test.mjs', exit_code: 0, proof: '1 test passed' };
    for (const evidence of [[], ['passed'], [{ ...passed, result: 'failed', exit_code: 1 }], [{ ...passed, proof: '' }], [passed, passed]]) {
      assert.throws(() => recordLocalVerification(file, { source: { api: 'abc123' }, status: 'passed', evidence }), /local verification|local evidence/);
    }
    assert.equal(readProgressV2(file).revision, 0);
    assert.equal(readProgressV2(file).local_verification.status, 'idle');
    recordLocalVerification(file, { source: { api: 'abc123' }, status: 'passed', evidence: [passed] });
    assert.equal(readProgressV2(file).local_verification.status, 'passed');
    const valid = readProgressV2(file);
    for (const evidence of [[], [{ ...passed, result: 'failed', exit_code: 1 }]]) {
      const old = structuredClone(valid);
      old.local_verification.attempts.at(-1).evidence = evidence;
      writeProgressV2(file, old);
      assert.throws(() => recordConsolidatedReview(file, { source: { api: 'abc123' }, status: 'passed' }), /structured evidence|may contain only passed or baseline_failed evidence/);
      assert.equal(readProgressV2(file).review.status, 'idle');
    }
    const newerFailure = structuredClone(valid);
    newerFailure.local_verification.attempts.push({ ...valid.local_verification.attempts[0], id: 'local-verify-2', status: 'failed' });
    writeProgressV2(file, newerFailure);
    assert.throws(() => recordConsolidatedReview(file, { source: { api: 'abc123' }, status: 'passed' }), /latest passing/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('COMPLETE cannot conceal failed or pending base release', () => {
  const root = mkdtempSync(join(tmpdir(), 'cc-nexs-incomplete-base-'));
  try {
    const file = join(root, 'progress.json');
    const p = createProgressV2({ featureId: 'finalize', featureSlug: 'demo', preset: 'preset-standard' });
    p.state = 'BASE_MERGING';
    p.delivery.base = { status: 'failed', attempts: [{ id: 'base-release-1', status: 'failed' }] };
    writeProgressV2(file, p);
    assert.throws(() => appendProgressEvent(file, { type: 'state.transition', from: 'BASE_MERGING', to: 'COMPLETE' }), /requires successful base release/);
    assert.equal(readProgressV2(file).state, 'BASE_MERGING');
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a deployed test revision that contains the integration is accepted only with a recorded full-commit proof', () => {
  const root = mkdtempSync(join(tmpdir(), 'cc-nexs-progress-contains-'));
  const file = join(root, 'progress.json');
  const integrationCommit = 'a'.repeat(40);
  const laterTip = 'b'.repeat(40);
  const succeed = (environmentRevision, environmentRevisionProof) => completeTestRelease(file, {
    attemptId: 'test-release-1', status: 'succeeded', pipeline: { id: 'p' },
    deployment: { environment: 'test' }, environmentRevision, environmentRevisionProof,
  });
  try {
    writeProgressV2(file, createProgressV2({ featureId: '05', featureSlug: 'contains', preset: 'preset-standard' }));
    beginTestRelease(file, { source: { api: 'abc123' } });
    recordTestIntegration(file, {
      attemptId: 'test-release-1', repository: 'api', sourceCommit: 'abc123',
      targetBranch: 'test', targetBefore: 'base123', integrationCommit,
    });
    completeTestRelease(file, { attemptId: 'test-release-1', status: 'deploying', pipeline: { id: 'p' } });
    assert.throws(() => succeed({ api: laterTip }, null), /does not match its test integration/);
    assert.throws(() => succeed({ api: 'bbbbbbb' }, { api: 'contains' }), /does not match its test integration/);
    succeed({ api: laterTip }, { api: 'contains' });
    const attempt = readProgressV2(file).delivery.test.attempts.at(-1);
    assert.deepEqual(attempt.environment_revision, { api: laterTip });
    assert.deepEqual(attempt.environment_revision_proof, { api: 'contains' });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the final docs candidate keeps a released task\'s evidence; any other candidate still invalidates it', () => {
  const root = mkdtempSync(join(tmpdir(), 'cc-nexs-progress-'));
  const file = join(root, 'progress.json');
  try {
    const progress = createProgressV2({ featureId: '01', featureSlug: 'demo', preset: 'preset-standard', repositories: ['docs', 'api'] });
    progress.gates.release = { approved: true, binding: { candidate_fingerprint: 'f'.repeat(64) } };
    progress.review = { ...progress.review, status: 'passed', candidate_fingerprint: 'f'.repeat(64) };
    writeProgressV2(file, progress);
    const candidate = { candidateRef: 'refs/cc-nexs/candidates/01-demo/docs', staged: ['doc/01.demo/progress.json'] };
    assert.throws(() => recordRepositoryCandidatePrepared(file, 'docs', candidate, { finalDocs: true }), /requires COMPLETE after a succeeded base release/);
    const released = readProgressV2(file);
    released.state = 'COMPLETE';
    released.delivery.base = { status: 'succeeded', attempts: [] };
    writeProgressV2(file, released);
    recordRepositoryCandidatePrepared(file, 'docs', candidate, { finalDocs: true });
    assert.equal(readProgressV2(file).gates.release.approved, true);
    assert.equal(readProgressV2(file).review.status, 'passed');
    recordRepositoryCandidatePrepared(file, 'api', { candidateRef: 'refs/cc-nexs/candidates/01-demo/api', staged: ['a.txt'] });
    assert.equal(readProgressV2(file).gates.release.approved, false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
