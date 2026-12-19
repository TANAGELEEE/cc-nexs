import assert from 'node:assert/strict';
import { adoptContainingRevisions, assertVerificationIdentity, verificationCoverage } from './verification-evidence.mjs';
import test from 'node:test';
import { assertCompleteFailureRecord, assertVerificationBlocker, verificationResultState } from './test-verification-control.mjs';

test('unfinished verification cannot masquerade as a human-input blocker', () => {
  assert.throws(() => assertVerificationBlocker('manual_required', ['not tested yet']), /unfinished automated verification must continue/);
  const blocker = { type: 'human_input_required', cause: 'user_sign_in', check: 'authorized-tools-list', reason: 'test account lacks permission', attempted: 'existing authenticated test session returned 403', required_input: 'grant the test account the required role', resume_action: 'repeat tools/list against the same deployed revision' };
  assert.doesNotThrow(() => assertVerificationBlocker('manual_required', [blocker]));
  assert.throws(() => assertVerificationBlocker('manual_required', [{ ...blocker, result: 'passed' }]), /only be not_run/);
  assert.throws(() => assertVerificationBlocker('manual_required', [blocker, failed('TV-002')]), /product failure/);
  for (const field of ['check', 'reason', 'attempted', 'required_input', 'resume_action']) assert.throws(() => assertVerificationBlocker('manual_required', [{ ...blocker, [field]: '' }]), /manual_required needs/);
  for (const cause of [undefined, 'test_account', 'credits', 'paid_call', 'candidate_fault']) {
    assert.throws(() => assertVerificationBlocker('manual_required', [{ ...blocker, cause }]), /prepare accounts, credits, fixtures and paid test calls yourself/, `${cause} cannot stop for the user`);
  }
  assert.doesNotThrow(() => assertVerificationBlocker('manual_required', [{ ...blocker, cause: 'environment_unavailable' }]));
  for (const input of ['register a test account and add credits', '在運維後台給測試帳號加積分', 'seed data for the order table']) {
    assert.throws(() => assertVerificationBlocker('manual_required', [{ ...blocker, required_input: input }]), /prepare them within the project's standing test authorization/);
    assert.doesNotThrow(() => assertVerificationBlocker('manual_required', [{ ...blocker, cause: 'outside_authorization', required_input: input }]));
  }
  const untyped = { check: 'TV-003', result: 'not_run', reason: 'needs input', required_input: 'restore the external site login' };
  assert.throws(() => assertVerificationBlocker('manual_required', [blocker, untyped]), /record each input request as human_input_required with its cause: TV-003/);
  assert.throws(() => assertVerificationBlocker('manual_required', [blocker, { ...untyped, check: blocker.check }]), /record each input request/);
  assert.doesNotThrow(() => assertVerificationBlocker('passed', ['real evidence']));
});

test('a blocker names the user action separately from the affected service and the Verifier’s setup', () => {
  const request = (cause, required_input, requested_action) => assertVerificationBlocker('manual_required', [{
    type: 'human_input_required', check: 'TV-007', cause, requested_action, required_input, attempted: 'checked test site',
    reason: 'test site access required', resume_action: 'retry on the deployed candidate',
  }]);
  for (const [cause, action, text] of [
    ['user_sign_in', 'sign_in', '請登入運維後台，讓驗收員在測試帳號自行補積分'],
    ['user_sign_in', 'sign_in', 'Sign in to the credits dashboard so I can add test credits'],
    ['user_sign_in', 'sign_in', '請登入充值後台'],
    ['environment_unavailable', 'restore_service', '請恢復測試環境的積分服務（連續 503）'],
    ['environment_unavailable', 'restore_service', '請恢復註冊服務'],
    ['environment_unavailable', 'restore_service', 'Restore the sign-up form'],
    ['environment_unavailable', 'restore_service', 'Restore the fixtures API, HTTP 503'],
  ]) {
    assert.doesNotThrow(() => request(cause, text));
    assert.doesNotThrow(() => request(cause, text, action));
    assert.throws(() => request(cause, text, 'create_account'), /requires requested_action/);
  }
  for (const text of ['請幫我建立一個測試帳號', '帮我创建一个测试账号', 'create a new test account', '給測試帳號補積分', 'add 50 credits', 'Sign in and add credits', '請登入並幫我註冊']) {
    assert.throws(() => request('user_sign_in', text), /prepare them/);
    assert.throws(() => request('environment_unavailable', text, 'restore_service'), /prepare them/);
    assert.doesNotThrow(() => request('outside_authorization', text));
  }
});

test('verification results persist actionable Lean and Hotfix states rather than TEST_RELEASE', () => {
  for (const [mode, prefix] of [['lean', ''], ['hotfix', 'HOTFIX_']]) {
    assert.equal(verificationResultState(mode, 'passed'), `${prefix}TEST_VERIFIED`);
    assert.equal(verificationResultState(mode, 'manual_required'), `${prefix}TEST_DEPLOYED_NEEDS_MANUAL_VERIFY`);
    assert.equal(verificationResultState(mode, 'blocked'), mode === 'lean' ? 'TEST_VERIFY_FAILED' : 'HOTFIX_TEST_FAILED');
  }
  assert.equal(verificationResultState('full', 'passed'), null);
});

test('pre-existing defects require comparative evidence, not an unsupported unrelated-bug label', () => {
  const blocker = {
    type: 'human_input_required', cause: 'pre_existing_defect', check: 'existing-result-read',
    reason: 'upstream query fails before adapter runs', attempted: 'compared baseline and candidate',
    required_input: 'provide a working dataset or explicitly accept this uncovered check',
    resume_action: 'verify the same deployed candidate with the supplied dataset',
    baseline_commit: 'a'.repeat(40), baseline_proof: 'baseline reproduction log',
    candidate_proof: 'candidate reproduction log', impact: 'result reads unverified; staging checks pass',
    alternative_attempted: 'other approved representative dataset also unavailable',
    tracking: 'separate upstream defect record', review_proof: 'independent review of reproduction and affected call chain',
  };
  assert.doesNotThrow(() => assertVerificationBlocker('manual_required', [blocker]));
  for (const field of ['baseline_commit', 'baseline_proof', 'candidate_proof', 'impact', 'alternative_attempted', 'tracking', 'review_proof']) {
    assert.throws(() => assertVerificationBlocker('manual_required', [{ ...blocker, [field]: '' }]), /pre_existing_defect requires/);
  }
});

const failed = (check) => ({ check, result: 'failed', proof: 'observed failure' });
const passed = (check) => ({ check, result: 'passed', proof: 'ok' });

test('a blocked verification must report every check before the repair round', () => {
  assert.doesNotThrow(() => assertCompleteFailureRecord([
    failed('TV-001'), passed('TV-002'),
    { check: 'TV-003', result: 'not_run', reason: 'upload page never loads', blocked_by: 'TV-001' },
    { check: 'TV-004', result: 'not_run', reason: 'needs a paid account', required_input: 'a test02 account with credits' },
    { check: 'TV-005', result: 'waived', proof: 'skipped', authorization_evidence: 'user: skip the GIF check this round' },
    passed('LV-007'),
  ], ['TV-001', 'TV-002', 'TV-003', 'TV-004', 'TV-005', 'LV-007']));
  assert.throws(() => assertCompleteFailureRecord([failed('TV-001')], ['TV-001', 'TV-002', 'LV-007']), /must report every check.*missing: TV-002, LV-007/);
  assert.throws(() => assertCompleteFailureRecord([passed('TV-001')], ['TV-001']), /at least one failed check/);
  assert.throws(() => assertCompleteFailureRecord([failed('TV-001'), { check: 'TV-002', result: 'partial', proof: 'half' }], ['TV-001', 'TV-002']), /result must be passed, failed, not_run, waived, or carried, found partial/);
  assert.throws(() => assertCompleteFailureRecord([failed('TV-001'), { check: 'TV-002', result: 'not_run', reason: 'later' }], ['TV-001', 'TV-002']), /not_run needs reason and blocked_by/);
  assert.throws(() => assertCompleteFailureRecord([failed('TV-001'), { check: 'TV-002', result: 'not_run', reason: 'x', blocked_by: 'TV-009' }], ['TV-001', 'TV-002']), /blocked_by TV-009 names no failed check/);
  assert.throws(() => assertCompleteFailureRecord([failed('TV-001'), { check: 'TV-002', result: 'waived', proof: 'x' }], ['TV-001', 'TV-002']), /waived needs the user's authorization_evidence/);
});

test('a single acceptance needs fresh proof, full coverage and separately attributed exceptions', () => {
  const scope = '| LV-001 | AC-001 |\n| TV-001 | AC-002 |\n| TV-002 | AC-002 |';
  const progress = { mode: 'lean', local_verification: { attempts: [{ evidence: [passed('LV-001')] }] } };
  const check = (decisions, deferred = []) => verificationCoverage({
    progress, scope, requiredChecks: ['TV-001', 'TV-002', ...deferred], deferred, decisions, status: 'passed',
  });
  const waived = (id) => ({ check: id, result: 'waived', authorization_evidence: 'owner approved skipping this variant' });
  const run = passed('TV-001');
  assert.deepEqual(check([run, waived('TV-002')]), { local: ['LV-001'], tested: ['TV-001'], waived: ['TV-002'], carried: [] });
  assert.throws(() => check(['passed']), /structured evidence/);
  assert.throws(() => check([run, passed('TV-002'), passed('LV-001')]), /local check/);
  assert.throws(() => check([run, { ...passed('TV-002'), proof: '引用本地验证 LV-001' }]), /fresh environment observation/);
  assert.throws(() => check([run]), /missing test verification checks: TV-002/);
  assert.throws(() => check([run, run]), /duplicate/);
  assert.throws(() => check([run, failed('TV-002')]), /cannot pass/);
  assert.throws(() => check([run, { ...passed('TV-002'), proof: '' }]), /needs proof/);
  assert.throws(() => check([run, { ...passed('TV-002'), method: 'local' }]), /fresh environment observation/);
  assert.throws(() => check([run, { ...passed('TV-002'), proof: 'N\/A-by-inspection: LV-001' }]), /fresh environment observation/);
  assert.throws(() => check([run, { ...waived('TV-002'), authorization_evidence: '' }]), /authorization_evidence/);
  assert.throws(() => check([waived('TV-001'), waived('TV-002'), passed('extra')]), /fresh environment check/);
  assert.deepEqual(check([run, passed('TV-002'), waived('LV-002')], ['LV-002']).waived, ['LV-002']);
  assert.throws(() => check([run, passed('TV-002'), { check: 'LV-002', result: 'not_run', reason: 'no stub' }], ['LV-002']), /cannot pass with LV-002 not_run/);
  progress.local_verification.attempts[0].evidence[0].result = 'baseline_failed';
  assert.throws(() => check([run, passed('TV-002')]), /local-only ACs.*AC-001/);
});

test('evidence from a later test deployment that still contains the candidate is accepted', () => {
  const attempt = { id: 'a', environment_revision: { web: 'old', api: 'api-1' }, integrations: { web: { integrationCommit: 'merge' }, api: { integrationCommit: 'api-1' } } };
  const lookups = [];
  const resolve = (repository, revision, integrationCommit) => {
    lookups.push(revision);
    return repository === 'web' && revision === 'newer' && integrationCommit === 'merge' ? { revision: 'newer-full', relation: 'contains' } : null;
  };
  const row = (check, environment_revision) => ({ check, result: 'passed', proof: 'p', environment_revision });
  const later = row('TV-001', { web: 'newer' });
  const single = { ...row('TV-002', 'newer'), environment_revision: 'newer' };
  const same = row('TV-003', { web: 'old', api: 'api-1' });
  const reset = row('TV-004', { web: 'unrelated' });
  adoptContainingRevisions({ ...attempt, integrations: { web: attempt.integrations.web }, environment_revision: { web: 'old' } }, [single], resolve);
  adoptContainingRevisions(attempt, [later, same, reset, row('TV-005', { web: 'newer' })], resolve);
  assert.deepEqual(later, { check: 'TV-001', result: 'passed', proof: 'p', observed_environment_revision: { web: 'newer-full', api: 'api-1' } });
  assert.deepEqual(single.observed_environment_revision, { web: 'newer-full' });
  assert.deepEqual(same.environment_revision, { web: 'old', api: 'api-1' });
  assert.equal(lookups.filter((revision) => revision === 'newer').length, 2, 'each revision is resolved once per attempt');
  assert.doesNotThrow(() => assertVerificationIdentity(attempt, [later, same]));
  assert.throws(() => assertVerificationIdentity(attempt, [reset]), /test revision .* does not contain this candidate/);
});

test('repair carries only an actual previous pass for an unchanged scope and target', () => {
  const previous = {
    id: 'test-release-1', environment: 'test', environment_revision: { web: 'rev1' }, target: null,
    verification: { result: 'blocked', scope_sha256: 'binding', evidence: [failed('TV-001'), passed('TV-002')] },
  };
  const current = { id: 'test-release-2', environment: 'test', target: null };
  const progress = { mode: 'lean', gates: { plan: { binding: { combined_sha256: 'binding' } } }, delivery: { test: { attempts: [previous, current] } } };
  const carried = { check: 'TV-002', result: 'carried', from_attempt: previous.id, reason: 'repair affects only upload' };
  const verify = () => verificationCoverage({
    progress, scope: '| TV-001 | AC-001 |\n| TV-002 | AC-002 |', status: 'passed', requiredChecks: ['TV-001', 'TV-002'],
    deferred: [], decisions: [passed('TV-001'), carried],
  });
  assert.deepEqual(verify().carried, ['TV-002']);
  current.environment = 'test02';
  assert.throws(verify, /same scope and test target/);
  current.environment = 'test';
  previous.invalidated_at = 'now';
  assert.throws(verify, /previous valid verification/);
  delete previous.invalidated_at;
  previous.verification.scope_sha256 = 'other';
  assert.throws(verify, /previous valid verification/);
  previous.verification.scope_sha256 = 'binding';
  previous.verification.result = 'manual_required';
  assert.throws(verify, /previous valid verification/);
  previous.verification.result = 'blocked';
  previous.verification.evidence.push({ ...failed('TV-002'), type: 'panel_result' });
  assert.throws(verify, /previous valid verification/);
});
