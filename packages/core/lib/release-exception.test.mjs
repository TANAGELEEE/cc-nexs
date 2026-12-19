import assert from 'node:assert/strict';
import test from 'node:test';
import { candidateFingerprint, createProgressV2 } from './progress-v2.mjs';
import { createReleaseExceptionBinding, assertReleaseExceptionCurrent } from './release-exception.mjs';
import { mergeVerifierResults } from './verification-panel.mjs';

const authorization = {
  authorizationEvidence: 'User message 42: merge this candidate and perform formal acceptance after deployment',
  reason: 'Shared test account cannot access the required page',
  environmentEvidence: 'HTTP 403 for the test account; administrator confirmed missing environment permissions',
  rollbackEvidence: 'Revert candidate to base commit abc; no data migration',
};

function fixture(mode = 'hotfix') {
  const progress = createProgressV2({ featureId: '1', featureSlug: 'demo', preset: 'preset-standard', mode });
  if (mode === 'lean') progress.gates.plan = { approved: true, binding: { combined_sha256: 'scope' } };
  else progress.hotfix = { scope_binding: { hotfix_scope_sha256: 'scope' } };
  const source = { api: 'a'.repeat(40) };
  const fingerprint = candidateFingerprint(source);
  const attempt = {
    id: 'test-release-1', status: 'deployed_needs_manual_verification', source, fingerprint,
    pipeline: { id: 'pipeline-1' }, deployment: { environment: 'test' },
    integrations: { api: { sourceCommit: source.api, integrationCommit: 'b'.repeat(40) } },
    environment_revision: { api: 'b'.repeat(40) },
    verification: { result: 'manual_required', scope_sha256: 'scope', evidence: ['Permission missing'], recorded_at: '2026-09-26T00:00:00Z' },
  };
  progress.delivery.test.attempts = [attempt];
  progress.local_verification = {
    status: 'passed', candidate_fingerprint: fingerprint,
    attempts: [{ id: 'local-verify-1', status: 'passed', source, fingerprint, evidence: [{ check: 'repro', result: 'passed', command: 'node repro.mjs', exit_code: 0, proof: 'regression passed' }] }],
  };
  progress.review = { status: 'passed', candidate_fingerprint: fingerprint };
  return progress;
}

test('explicit environment exception preserves unverified test and binds exact evidence', () => {
  for (const mode of ['lean', 'hotfix']) {
    const progress = fixture(mode);
    const original = structuredClone(progress);
    const attempt = progress.delivery.test.attempts[0];
    const binding = {
      source: attempt.source, candidate_fingerprint: attempt.fingerprint,
      [mode === 'lean' ? 'plan_binding' : 'hotfix_scope_binding']: 'scope',
      test_attempt: attempt.id, environment_revision: attempt.environment_revision,
      test_exception: createReleaseExceptionBinding(progress, authorization),
    };
    assert.doesNotThrow(() => assertReleaseExceptionCurrent(progress, binding));
    assert.deepEqual(progress, original);
    const changed = structuredClone(progress);
    changed.delivery.test.attempts[0].verification.evidence = ['different reason'];
    assert.throws(() => assertReleaseExceptionCurrent(changed, binding), /evidence changed/);
    changed.delivery.test.attempts[0] = { ...attempt, id: 'test-release-2' };
    assert.throws(() => assertReleaseExceptionCurrent(changed, binding), /evidence changed/);
  }
});

test('exception refuses missing authorization, product failure, incomplete deployment, and stale validation', () => {
  for (const field of Object.keys(authorization)) {
    assert.throws(() => createReleaseExceptionBinding(fixture(), { ...authorization, [field]: '' }), new RegExp(field));
  }
  const mutations = [
    (p) => { p.delivery.test.attempts[0].invalidated_at = '2026-09-26T01:00:00Z'; },
    (p) => { p.delivery.test.attempts[0].status = 'failed'; },
    (p) => { p.delivery.test.attempts[0].verification.result = 'blocked'; },
    (p) => { p.delivery.test.attempts[0].verification.evidence = []; },
    (p) => { p.events.push({ type: 'delivery.test.verification_blocked', data: { attempt: 'test-release-1' } }); },
    (p) => { p.delivery.test.target = { environment: 'other' }; },
    (p) => { p.delivery.test.attempts[0].verification.scope_sha256 = 'outdated'; },
    (p) => { p.delivery.test.attempts[0].verification.attempt = 'old-attempt'; },
    (p) => { p.delivery.test.attempts[0].verification.environment_revision = { api: 'other' }; },
    (p) => { p.delivery.test.attempts[0].pipeline = null; },
    (p) => { p.delivery.test.attempts[0].deployment.environment = 'production'; },
    (p) => { p.delivery.test.attempts[0].environment_revision.api = 'other'; },
    (p) => { p.delivery.test.attempts[0].integrations.api.sourceCommit = 'other'; },
    (p) => { p.delivery.test.attempts[0].integrations = {}; },
    (p) => { p.delivery.test.attempts[0].source.api = 'other'; },
    (p) => { p.local_verification.status = 'deferred_to_test'; },
    (p) => { p.local_verification.attempts[0].evidence = []; },
    (p) => { p.local_verification.attempts[0].evidence[0].result = 'failed'; },
    (p) => { p.local_verification.candidate_fingerprint = 'old'; },
    (p) => { p.review.status = 'blocked'; },
    (p) => { p.review.candidate_fingerprint = 'old'; },
  ];
  for (const mutate of mutations) {
    const progress = fixture();
    mutate(progress);
    assert.throws(() => createReleaseExceptionBinding(progress, authorization), /\[cc-nexs\]/);
  }
});

test('an exception for checks the standing authorization excluded is recorded as that gap', () => {
  const progress = fixture('lean');
  const blocker = { type: 'human_input_required', cause: 'outside_authorization', check: 'TV-002', reason: 'needs a real payment', attempted: 'test card flow', required_input: 'approve a real payment', resume_action: 'rerun TV-002' };
  progress.delivery.test.attempts[0].verification.evidence = [blocker];
  assert.equal(createReleaseExceptionBinding(progress, authorization).kind, 'test_authorization_gap');
  progress.delivery.test.attempts[0].verification.evidence = [blocker, { ...blocker, check: 'TV-003', cause: 'environment_unavailable' }];
  assert.equal(createReleaseExceptionBinding(progress, authorization).kind, 'test_environment_unavailable');
});

test('a mixed panel exception remains mixed in either submission order', () => {
  const progress = fixture('lean');
  const vote = (verifier, cause, required_input) => ({ verifier, model: 'test',
    checks: [{ check: 'TV-001', result: 'not_run', cause, reason: 'cannot proceed', attempted: 'tried checkout', required_input, resume_action: 'retry checkout' }],
  });
  const gap = vote('v1', 'outside_authorization', 'authorize a real payment');
  const outage = vote('v2', 'environment_unavailable', 'restore the test site');
  for (const votes of [[gap, outage], [outage, gap]]) {
    progress.delivery.test.attempts[0].verification.evidence = mergeVerifierResults(votes).evidence;
    assert.equal(createReleaseExceptionBinding(progress, authorization).kind, 'test_environment_unavailable');
  }
});

test('v0.21.7 approvals of a pure authorization gap survive an upgrade with all evidence still bound', () => {
  for (const mode of ['lean', 'hotfix']) {
    const progress = fixture(mode);
    const attempt = progress.delivery.test.attempts[0];
    attempt.verification.evidence = [{ type: 'human_input_required', cause: 'outside_authorization', check: 'TV-002', required_input: 'approve a real payment' }];
    const binding = {
      source: attempt.source, candidate_fingerprint: attempt.fingerprint,
      [mode === 'lean' ? 'plan_binding' : 'hotfix_scope_binding']: 'scope',
      test_attempt: attempt.id, environment_revision: attempt.environment_revision,
      test_exception: { ...createReleaseExceptionBinding(progress, authorization), kind: 'test_environment_unavailable' },
    };
    const original = structuredClone(binding);
    assert.doesNotThrow(() => assertReleaseExceptionCurrent(progress, binding));
    assert.deepEqual(binding, original);
    for (const change of [
      p => { p.delivery.test.attempts[0].verification.evidence[0].required_input = 'different request'; },
      p => { p.delivery.test.attempts[0].verification.evidence[0].cause = 'environment_unavailable'; },
      p => { p.local_verification.attempts[0].id = 'other'; },
      p => { p.delivery.test.attempts[0].id = 'other'; },
    ]) {
      const changed = structuredClone(progress);
      change(changed);
      assert.throws(() => assertReleaseExceptionCurrent(changed, binding), /evidence changed/);
    }
    attempt.verification.evidence[0].cause = 'environment_unavailable';
    binding.test_exception = { ...createReleaseExceptionBinding(progress, authorization), kind: 'test_authorization_gap' };
    assert.throws(() => assertReleaseExceptionCurrent(progress, binding), /evidence changed/);
  }
});
