// Smoke tests for state-machine.
// Run: npm run test:hooks

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isAllowedTransition, nextStep } from './state-machine.mjs';

const leanRoles = ['lean-planner', 'lean-plan-reviewer', 'lean-developer', 'lean-reviewer', 'lean-verifier'];

test('resume records outstanding results in place and rejects unsupported modes even mid-action', () => {
  for (const [mode, state, action] of [
    ['lean', 'PARSE_PLAN_REVIEW', 'record_plan_review'],
    ['lean', 'PARSE_TEST_VERIFY', 'record_test_verification'],
    ['hotfix', 'PARSE_HOTFIX_TEST', 'record_test_verification'],
    ['lean', 'PARSE_CONSOLIDATED_REVIEW', 'record_review'],
    ['hotfix', 'PARSE_HOTFIX_REVIEW', 'record_review'],
  ]) {
    const step = nextStep({ mode, state, enabledRoles: leanRoles });
    assert.equal(step.action, action);
    assert.equal(step.next, state);
    assert.equal(step.role, null);
  }
  assert.throws(() => nextStep({ mode: 'full', state: 'CONSOLIDATED_REVIEW' }), /unsupported mode/);
});

test('manual advances cannot substitute for a required Review, verification, release consent or merge proof', () => {
  for (const mode of ['lean', 'hotfix']) {
    const prefix = mode === 'lean' ? '' : 'HOTFIX_';
    for (const [from, to] of [
      ['LOCAL_VERIFYING', 'CANDIDATE_READY'], ['TEST_RELEASE', 'TEST_VERIFIED'],
      ['TEST_VERIFIED', 'RELEASE_PENDING_HUMAN'], ['RELEASE_PENDING_HUMAN', 'BASE_MERGING'], ['BASE_MERGING', 'COMPLETE'],
    ]) {
      const move = { mode, from: prefix + from, to: to === 'COMPLETE' ? to : prefix + to };
      assert.equal(isAllowedTransition({ ...move, next: move.from }), false);
      assert.equal(isAllowedTransition({ ...move, next: move.to }), true);
    }
  }
});

test('lean mode: plan is the first role call, then an independent plan review, then the plan gate', () => {
  const planning = nextStep({ state: 'INIT', enabledRoles: leanRoles, mode: 'lean' });
  assert.deepEqual(planning, { next: 'PLANNING', role: 'lean-planner', action: 'draft_plan' });
  assert.deepEqual(nextStep({ state: 'PLANNING', enabledRoles: leanRoles, mode: 'lean' }), {
    next: 'PLAN_REVIEWING', role: 'lean-plan-reviewer', action: 'review_plan',
  });
  assert.deepEqual(nextStep({ state: 'PLAN_REVIEWING', enabledRoles: leanRoles, mode: 'lean' }), {
    next: 'PLAN_REVIEWING', role: null, action: 'record_plan_review',
  });
  assert.deepEqual(nextStep({ state: 'PLAN_REVIEW_BLOCKED', enabledRoles: leanRoles, mode: 'lean' }), {
    next: 'PLANNING', role: 'lean-planner', action: 'revise_plan',
  });
  const gate = nextStep({ state: 'PLAN_PENDING_HUMAN', enabledRoles: leanRoles, mode: 'lean' });
  assert.equal(gate.next, 'PLAN_PENDING_HUMAN');
  assert.equal(gate.stop, true);
});

test('lean mode: approved plan executes, verifies locally, then reviews when required or goes to test', () => {
  const approved = nextStep({
    state: 'PLAN_PENDING_HUMAN', enabledRoles: leanRoles, mode: 'lean', workflow: { plan_approved: true },
  });
  assert.equal(approved.next, 'PLAN_APPROVED');
  assert.deepEqual(nextStep({ state: 'PLAN_APPROVED', enabledRoles: leanRoles, mode: 'lean' }), {
    next: 'IMPLEMENTING', role: 'lean-developer', action: 'execute_plan',
  });
  assert.deepEqual(nextStep({ state: 'IMPLEMENTING', enabledRoles: leanRoles, mode: 'lean' }), {
    next: 'LOCAL_VERIFYING', role: null, action: 'verify_local',
  });
  assert.deepEqual(nextStep({ state: 'LOCAL_VERIFYING', enabledRoles: leanRoles, mode: 'lean', workflow: { review: { required: true } } }), {
    next: 'CONSOLIDATED_REVIEW', role: 'lean-reviewer', action: 'review_candidate',
  }, 'a required Review runs before test');
  assert.deepEqual(nextStep({ state: 'LOCAL_VERIFYING', enabledRoles: leanRoles, mode: 'lean', workflow: { review: { required: false } } }), {
    next: 'CANDIDATE_READY', role: null, action: 'continue_to_test',
  }, 'without a required Review the candidate goes straight to test');
});

test('lean mode: a required Review passes before test; otherwise verification is the gate', () => {
  const reviewedBeforeTest = {
    review: { status: 'passed', exact: true, required: true },
    test_release: { policy: 'auto_if_ready', status: 'idle', attempt: 0 },
  };
  assert.deepEqual(nextStep({ state: 'CANDIDATE_READY', enabledRoles: leanRoles, mode: 'lean', workflow: reviewedBeforeTest }), {
    next: 'TEST_RELEASE', role: null, action: 'continue',
  });
  assert.deepEqual(nextStep({
    state: 'TEST_VERIFIED', enabledRoles: leanRoles, mode: 'lean', workflow: { ...reviewedBeforeTest, test_release: { status: 'verified' } },
  }), { next: 'RELEASE_PENDING_HUMAN', role: null, action: 'await_release_approval', stop: true });
  assert.deepEqual(nextStep({
    state: 'TEST_VERIFIED', enabledRoles: leanRoles, mode: 'lean', workflow: { review: { status: 'idle', required: true }, test_release: { status: 'verified' } },
  }), {
    next: 'CONSOLIDATED_REVIEW', role: 'lean-reviewer', action: 'review_tested_candidate',
  }, 'a task that reached test without its required Review still gets it before Gateway B');
  const reviewed = nextStep({
    state: 'CANDIDATE_READY', enabledRoles: leanRoles, mode: 'lean',
    workflow: { review: { status: 'passed', exact: true, required: true }, test_release: { status: 'verified', exact: true } },
  });
  assert.equal(reviewed.next, 'RELEASE_PENDING_HUMAN');
  assert.equal(reviewed.stop, true);

  const verificationOnly = { review: { status: 'idle', required: false }, test_release: { status: 'verified', exact: true } };
  assert.deepEqual(nextStep({ state: 'TEST_VERIFIED', enabledRoles: leanRoles, mode: 'lean', workflow: verificationOnly }),
    { next: 'RELEASE_PENDING_HUMAN', role: null, action: 'await_release_approval', stop: true });
  assert.equal(nextStep({ state: 'CANDIDATE_READY', enabledRoles: leanRoles, mode: 'lean', workflow: verificationOnly }).next, 'RELEASE_PENDING_HUMAN');
  assert.equal(nextStep({
    state: 'CANDIDATE_READY', enabledRoles: leanRoles, mode: 'lean',
    workflow: { ...verificationOnly, test_release: { status: 'verified', exact: false } },
  }).next, 'TEST_RELEASE', 'a changed candidate needs its own test attempt');
  assert.deepEqual(nextStep({
    state: 'GATEWAY_B_LOCAL_REVERIFYING', enabledRoles: leanRoles, mode: 'lean', workflow: verificationOnly,
  }), { next: 'CANDIDATE_READY', role: null, action: 'continue_to_test' });
});

test('lean mode: a test fix goes back to test, through a delta closure only when the earlier Review does not carry', () => {
  const fix = (required, carried = false) => nextStep({
    state: 'LOCAL_REVERIFYING', enabledRoles: leanRoles, mode: 'lean',
    workflow: { review: { status: 'idle', required, carried }, local_verification: { context: 'test' } },
  });
  assert.deepEqual(fix(false), { next: 'CANDIDATE_READY', role: null, action: 'continue_to_test' });
  assert.deepEqual(fix(true, true), { next: 'CANDIDATE_READY', role: null, action: 'continue_to_test' });
  assert.deepEqual(fix(true), { next: 'REVIEW_CLOSURE', role: 'lean-reviewer', action: 'review_delta' });
});

test('lean mode: a carried Review lets a repaired candidate reach test and Gateway B without another Review', () => {
  const carried = { review: { status: 'idle', required: true, carried: true } };
  assert.deepEqual(nextStep({ state: 'LOCAL_VERIFYING', enabledRoles: leanRoles, mode: 'lean', workflow: carried }),
    { next: 'CANDIDATE_READY', role: null, action: 'continue_to_test' });
  assert.deepEqual(nextStep({ state: 'GATEWAY_B_LOCAL_REVERIFYING', enabledRoles: leanRoles, mode: 'lean', workflow: carried }),
    { next: 'CANDIDATE_READY', role: null, action: 'continue_to_test' });
  assert.deepEqual(nextStep({
    state: 'TEST_VERIFIED', enabledRoles: leanRoles, mode: 'lean',
    workflow: { ...carried, test_release: { status: 'verified', exact: true } },
  }), { next: 'RELEASE_PENDING_HUMAN', role: null, action: 'await_release_approval', stop: true });
  assert.deepEqual(nextStep({ state: 'LOCAL_VERIFYING', enabledRoles: leanRoles, mode: 'lean', workflow: { review: { status: 'idle', required: true } } }),
    { next: 'CONSOLIDATED_REVIEW', role: 'lean-reviewer', action: 'review_candidate' }, 'a first candidate still gets its full Review before test');
});

test('lean mode: review findings are repaired and closed against the delta without a human stop', () => {
  assert.deepEqual(nextStep({ state: 'CONSOLIDATED_REVIEW_BLOCKED', enabledRoles: leanRoles, mode: 'lean' }), {
    next: 'REVIEW_FIXING', role: 'lean-developer', action: 'fix_review',
  });
  assert.deepEqual(nextStep({ state: 'LOCAL_REVERIFYING', enabledRoles: leanRoles, mode: 'lean', workflow: { local_verification: { context: 'review' } } }), {
    next: 'REVIEW_CLOSURE', role: 'lean-reviewer', action: 'review_delta',
  });
  const closure = (closure_attempts) => nextStep({ state: 'REVIEW_CLOSURE_BLOCKED', enabledRoles: leanRoles, mode: 'lean', workflow: { review: { closure_attempts } } });
  for (const attempts of [1, 3, 8]) {
    assert.deepEqual(closure(attempts), { next: 'REVIEW_FIXING', role: 'lean-developer', action: 'fix_review' }, 'a blocked closure repairs again without a human');
  }
});

test('lean mode: recorded exact Review survives a crash before the state transition', () => {
  assert.deepEqual(nextStep({
    state: 'TEST_VERIFIED', enabledRoles: leanRoles, mode: 'lean',
    workflow: { delivery_lane: 'fast-track', review: { status: 'passed', exact: true } },
  }), { next: 'RELEASE_PENDING_HUMAN', role: null, action: 'await_release_approval', stop: true });
  assert.deepEqual(nextStep({
    state: 'TEST_VERIFIED', enabledRoles: leanRoles, mode: 'lean',
    workflow: { delivery_lane: 'fast-track', review: { status: 'passed', exact: false } },
  }), { next: 'CONSOLIDATED_REVIEW', role: 'lean-reviewer', action: 'review_tested_candidate' });
  assert.deepEqual(nextStep({
    state: 'LOCAL_REVERIFYING', enabledRoles: leanRoles, mode: 'lean',
    workflow: { review: { status: 'passed', exact: true, closure_attempts: 1 }, local_verification: { context: 'review' } },
  }), { next: 'REVIEW_CLOSURE', role: null, action: 'continue' });
  assert.deepEqual(nextStep({
    state: 'GATEWAY_B_LOCAL_REVERIFYING', enabledRoles: leanRoles, mode: 'lean',
    workflow: { review: { status: 'passed', exact: true, gateway_b_delta_attempts: 1 } },
  }), { next: 'GATEWAY_B_DELTA_REVIEW', role: null, action: 'continue' });
});

test('lean mode: local reverify failures return to the originating repair path', () => {
  const review = nextStep({
    state: 'LOCAL_REVERIFY_FAILED', enabledRoles: leanRoles, mode: 'lean',
    workflow: { local_verification: { context: 'review' } },
  });
  assert.equal(review.next, 'REVIEW_FIXING');

  const testFix = nextStep({
    state: 'LOCAL_REVERIFY_FAILED', enabledRoles: leanRoles, mode: 'lean',
    workflow: { local_verification: { context: 'test' } },
  });
  assert.equal(testFix.next, 'TEST_FIXING');

  const gateway = nextStep({
    state: 'LOCAL_REVERIFY_FAILED', enabledRoles: leanRoles, mode: 'lean',
    workflow: { local_verification: { context: 'gateway_b' } },
  });
  assert.equal(gateway.next, 'GATEWAY_B_FIXING');
});

test('lean mode: verified test release pauses at release gate then merges base', () => {
  const verified = nextStep({ state: 'TEST_VERIFIED', enabledRoles: leanRoles, mode: 'lean', workflow: { review: { status: 'passed', exact: true } } });
  assert.equal(verified.next, 'RELEASE_PENDING_HUMAN');
  assert.equal(verified.stop, true);
  const merge = nextStep({
    state: 'RELEASE_PENDING_HUMAN', enabledRoles: leanRoles, mode: 'lean', workflow: { release_approved: true },
  });
  assert.deepEqual(merge, { next: 'BASE_MERGING', role: null, action: 'release_base' });
  assert.deepEqual(nextStep({
    state: 'BASE_MERGING', enabledRoles: leanRoles, mode: 'lean',
    workflow: { base_release: { status: 'idle' } },
  }), { next: 'BASE_MERGING', role: null, action: 'release_base' });
  assert.deepEqual(nextStep({
    state: 'BASE_MERGING', enabledRoles: leanRoles, mode: 'lean',
    workflow: { base_release: { status: 'succeeded' } },
  }), { next: 'COMPLETE', role: null, action: 'complete' });
  assert.deepEqual(nextStep({
    state: 'BASE_MERGING', enabledRoles: leanRoles, mode: 'lean',
    workflow: { base_release: { status: 'failed' } },
  }), { next: 'BASE_MERGE_BLOCKED', role: null, action: 'await_human', stop: true });
});

test('lean mode: candidate enters TEST_RELEASE before invoking the controller', () => {
  assert.deepEqual(nextStep({ state: 'CANDIDATE_READY', enabledRoles: leanRoles, mode: 'lean' }), {
    next: 'TEST_RELEASE', role: null, action: 'continue',
  });
  assert.equal(nextStep({
    state: 'TEST_RELEASE', enabledRoles: leanRoles, mode: 'lean',
    workflow: { test_release: { policy: 'auto_if_ready', status: 'idle' } },
  }).action, 'release_test');
});

test('lean mode: a deploying CI attempt resumes without another test merge', () => {
  assert.deepEqual(nextStep({
    state: 'TEST_RELEASE', enabledRoles: leanRoles, mode: 'lean',
    workflow: { test_release: { policy: 'auto_if_ready', status: 'deploying' } },
  }), { next: 'TEST_RELEASE', role: null, action: 'poll_test_release' });
});

test('lean mode: unavailable browser after deployment becomes a resumable manual verification state', () => {
  const manual = nextStep({
    state: 'TEST_VERIFYING',
    enabledRoles: leanRoles,
    mode: 'lean',
    workflow: { test_release: { status: 'deployed_needs_manual_verification' } },
  });
  assert.equal(manual.next, 'TEST_DEPLOYED_NEEDS_MANUAL_VERIFY');
  assert.equal(manual.stop, true);

  const resumed = nextStep({
    state: 'TEST_DEPLOYED_NEEDS_MANUAL_VERIFY',
    enabledRoles: leanRoles,
    mode: 'lean',
    workflow: { test_release: { status: 'verified' } },
  });
  assert.deepEqual(resumed, { next: 'TEST_VERIFIED', role: null, action: 'continue' });

  const failed = nextStep({
    state: 'TEST_DEPLOYED_NEEDS_MANUAL_VERIFY',
    enabledRoles: leanRoles,
    mode: 'lean',
    workflow: { test_release: { status: 'failed' } },
  });
  assert.deepEqual(failed, { next: 'TEST_VERIFY_FAILED', role: null, action: 'continue' });
});

test('lean mode: a recorded verification resumes idempotently after an orchestrator crash', () => {
  assert.deepEqual(nextStep({
    state: 'TEST_RELEASE',
    enabledRoles: leanRoles,
    mode: 'lean',
    workflow: { test_release: { policy: 'auto_if_ready', status: 'verified', attempt: 1 } },
  }), { next: 'TEST_VERIFIED', role: null, action: 'continue' });
});

test('lean mode: Gateway B implementation feedback is repaired through delta reviews before a new test release', () => {
  assert.deepEqual(nextStep({ state: 'GATEWAY_B_CHANGE_REQUESTED', enabledRoles: leanRoles, mode: 'lean' }), {
    next: 'GATEWAY_B_FIXING', role: 'lean-developer', action: 'fix_gateway_b_feedback',
  });
  assert.deepEqual(nextStep({ state: 'GATEWAY_B_FIXING', enabledRoles: leanRoles, mode: 'lean' }), {
    next: 'GATEWAY_B_LOCAL_REVERIFYING', role: null, action: 'verify_local',
  });
  assert.deepEqual(nextStep({ state: 'GATEWAY_B_LOCAL_REVERIFYING', enabledRoles: leanRoles, mode: 'lean' }), {
    next: 'GATEWAY_B_DELTA_REVIEW', role: 'lean-reviewer', action: 'review_gateway_b_delta',
  });
  const delta = (gateway_b_delta_attempts) => nextStep({ state: 'GATEWAY_B_DELTA_REVIEW_BLOCKED', enabledRoles: leanRoles, mode: 'lean', workflow: { review: { gateway_b_delta_attempts } } });
  for (const attempts of [1, 3, 8]) {
    assert.deepEqual(delta(attempts), { next: 'GATEWAY_B_FIXING', role: 'lean-developer', action: 'fix_review' }, 'a blocked delta repairs again without a human');
  }
});

test('lean mode: a local failure found in TEST_RELEASE before deployment returns to repair', () => {
  const step = (status) => nextStep({
    state: 'TEST_RELEASE', enabledRoles: leanRoles, mode: 'lean',
    workflow: { local_verification: { status: 'failed', exact: true, context: 'implementation' }, test_release: { policy: 'auto_if_ready', status } },
  });
  assert.deepEqual(step('idle'), { next: 'LOCAL_REVERIFY_FAILED', role: null, action: 'continue' });
  assert.deepEqual(step('deploying'), { next: 'TEST_RELEASE', role: null, action: 'poll_test_release' }, 'an in-flight deployment is finished first');
  assert.notEqual(step('running').next, 'LOCAL_REVERIFY_FAILED', 'a running integration is finished first');
  assert.deepEqual(nextStep({ state: 'LOCAL_REVERIFY_FAILED', enabledRoles: leanRoles, mode: 'lean', workflow: { local_verification: { status: 'failed', exact: true, context: 'test' } } }),
    { next: 'TEST_FIXING', role: 'lean-developer', action: 'fix_local' });
});

test('a recovered repair state stays with the Developer while repair_pending holds', () => {
  for (const [mode, state, role, action] of [['lean', 'TEST_FIXING', 'lean-developer', 'fix_test'], ['hotfix', 'HOTFIX_FIXING', 'hotfix-developer', 'fix_hotfix']]) {
    const roles = mode === 'lean' ? leanRoles : ['hotfix-developer', 'hotfix-reviewer', 'hotfix-verifier'];
    const passed = { status: 'passed', exact: true, context: mode === 'lean' ? 'test' : 'hotfix_fix' };
    assert.deepEqual(nextStep({ state, mode, enabledRoles: roles, workflow: { repair_pending: true, local_verification: passed } }), { next: state, role, action });
    assert.notEqual(nextStep({ state, mode, enabledRoles: roles, workflow: { local_verification: passed } }).action, action);
  }
});

test('lean mode: a plan Gateway A would reject returns to the Planner from review or the approval wait', () => {
  for (const state of ['PLAN_REVIEWING', 'PARSE_PLAN_REVIEW', 'PLAN_PENDING_HUMAN']) {
    assert.deepEqual(nextStep({ state, enabledRoles: leanRoles, mode: 'lean', workflow: { plan_issue: 'unknown repository: docs' } }),
      { next: 'PLANNING', role: 'lean-planner', action: 'correct_plan', issue: 'unknown repository: docs' });
  }
});

test('lean mode: Gateway B scope feedback returns to Planner and Gateway A', () => {
  assert.deepEqual(nextStep({ state: 'SCOPE_CHANGE_REQUESTED', enabledRoles: leanRoles, mode: 'lean' }), {
    next: 'PLANNING', role: 'lean-planner', action: 'revise_plan_for_gateway_b',
  });
  assert.equal(nextStep({ state: 'PLANNING', enabledRoles: leanRoles, mode: 'lean' }).next, 'PLAN_REVIEWING');
});

const hotfixRoles = ['hotfix-developer', 'hotfix-reviewer', 'hotfix-verifier'];

test('hotfix mode: independently bound scope starts implementation and P3 also requires independent Review', () => {
  const init = nextStep({ state: 'INIT', enabledRoles: hotfixRoles, mode: 'hotfix' });
  assert.equal(init.action, 'bind_hotfix_scope');
  assert.equal(init.stop, true);
  assert.deepEqual(nextStep({ state: 'HOTFIX_IMPLEMENTING', enabledRoles: hotfixRoles, mode: 'hotfix' }), {
    next: 'HOTFIX_IMPLEMENTED', role: 'hotfix-developer', action: 'implement_hotfix',
  });
  assert.deepEqual(nextStep({ state: 'HOTFIX_IMPLEMENTED', enabledRoles: hotfixRoles, mode: 'hotfix' }), {
    next: 'HOTFIX_LOCAL_VERIFYING', role: null, action: 'verify_local',
  });
  assert.deepEqual(nextStep({
    state: 'HOTFIX_LOCAL_VERIFYING', enabledRoles: hotfixRoles, mode: 'hotfix', workflow: { hotfix: { severity: 'P3' } },
  }), { next: 'HOTFIX_REVIEWING', role: 'hotfix-reviewer', action: 'review_hotfix' });
  assert.deepEqual(nextStep({
    state: 'HOTFIX_LOCAL_VERIFYING', enabledRoles: hotfixRoles, mode: 'hotfix', workflow: { hotfix: { severity: 'P2' } },
  }), { next: 'HOTFIX_REVIEWING', role: 'hotfix-reviewer', action: 'review_hotfix' });
});

test('hotfix mode: a blocked delta Review returns to repair', () => {
  assert.deepEqual(nextStep({ state: 'HOTFIX_REVIEW_BLOCKED', enabledRoles: hotfixRoles, mode: 'hotfix' }), {
    next: 'HOTFIX_FIXING', role: 'hotfix-developer', action: 'fix_hotfix',
  });
  assert.deepEqual(nextStep({ state: 'HOTFIX_LOCAL_REVERIFYING', enabledRoles: hotfixRoles, mode: 'hotfix' }), {
    next: 'HOTFIX_DELTA_REVIEW', role: 'hotfix-reviewer', action: 'review_hotfix_delta',
  });
  assert.deepEqual(nextStep({
    state: 'HOTFIX_LOCAL_REVERIFYING', enabledRoles: hotfixRoles, mode: 'hotfix', workflow: { hotfix: { severity: 'P3' } },
  }), { next: 'HOTFIX_DELTA_REVIEW', role: 'hotfix-reviewer', action: 'review_hotfix_delta' });
  assert.deepEqual(nextStep({ state: 'HOTFIX_DELTA_REVIEW_BLOCKED', enabledRoles: hotfixRoles, mode: 'hotfix' }), {
    next: 'HOTFIX_FIXING', role: 'hotfix-developer', action: 'fix_hotfix',
  });
});

test('hotfix mode: repeated test failures and change requests keep returning to repair', () => {
  const firstFailure = nextStep({
    state: 'HOTFIX_TEST_FAILED', enabledRoles: hotfixRoles, mode: 'hotfix',
    counters: { review_revision: 0, fix_per_bug: { HOTFIX_TEST: 1 } },
    thresholds: { review_revision: 1, fix_per_bug: 1 },
    workflow: { hotfix: { severity: 'P3', delta_attempts: 0 } },
  });
  assert.equal(firstFailure.next, 'HOTFIX_FIXING');

  const repeatedFailure = nextStep({
    state: 'HOTFIX_TEST_FAILED', enabledRoles: hotfixRoles, mode: 'hotfix',
    counters: { review_revision: 0, fix_per_bug: { HOTFIX_TEST: 2 } },
    thresholds: { review_revision: 1, fix_per_bug: 1 },
    workflow: { hotfix: { severity: 'P3', delta_attempts: 0 } },
  });
  assert.equal(repeatedFailure.next, 'HOTFIX_FIXING');
  assert.equal(repeatedFailure.stop, undefined);

  const consumedDelta = nextStep({
    state: 'HOTFIX_CHANGE_REQUESTED', enabledRoles: hotfixRoles, mode: 'hotfix',
    workflow: { hotfix: { severity: 'P2', delta_attempts: 1 } },
  });
  assert.equal(consumedDelta.next, 'HOTFIX_FIXING');
  assert.equal(consumedDelta.stop, undefined);
});

test('hotfix mode: a P3 boundary violation stops in a named human state', () => {
  const result = nextStep({ state: 'HOTFIX_P3_BOUNDARY_BLOCKED', enabledRoles: hotfixRoles, mode: 'hotfix' });
  assert.equal(result.next, 'HUMAN_INTERVENTION');
  assert.equal(result.circuitBreaker, 'hotfix_boundary');
  assert.equal(result.stop, true);
});

test('hotfix mode: exact candidate goes test then pauses at Gateway B before base merge', () => {
  assert.deepEqual(nextStep({
    state: 'HOTFIX_CANDIDATE_READY', enabledRoles: hotfixRoles, mode: 'hotfix',
    workflow: { test_release: { policy: 'auto_if_ready', status: 'idle', attempt: 0 } },
  }), { next: 'HOTFIX_TEST_RELEASE', role: null, action: 'continue' });
  assert.deepEqual(nextStep({
    state: 'HOTFIX_TEST_RELEASE', enabledRoles: hotfixRoles, mode: 'hotfix',
    workflow: { test_release: { policy: 'auto_if_ready', status: 'idle', attempt: 0 } },
  }), { next: 'HOTFIX_TEST_RELEASE', role: null, action: 'release_test_hotfix' });
  assert.deepEqual(nextStep({
    state: 'HOTFIX_TEST_RELEASE', enabledRoles: hotfixRoles, mode: 'hotfix',
    workflow: { test_release: { policy: 'auto_if_ready', status: 'succeeded', attempt: 1 } },
  }), { next: 'HOTFIX_TEST_VERIFYING', role: 'hotfix-verifier', action: 'verify_hotfix_test' });
  const gate = nextStep({ state: 'HOTFIX_TEST_VERIFIED', enabledRoles: hotfixRoles, mode: 'hotfix' });
  assert.equal(gate.next, 'HOTFIX_RELEASE_PENDING_HUMAN');
  assert.equal(gate.stop, true);
  assert.deepEqual(nextStep({
    state: 'HOTFIX_RELEASE_PENDING_HUMAN', enabledRoles: hotfixRoles, mode: 'hotfix', workflow: { release_approved: true },
  }), { next: 'HOTFIX_BASE_MERGING', role: null, action: 'release_base' });
  assert.deepEqual(nextStep({
    state: 'HOTFIX_BASE_MERGING', enabledRoles: hotfixRoles, mode: 'hotfix',
    workflow: { base_release: { status: 'succeeded' } },
  }), { next: 'COMPLETE', role: null, action: 'complete' });
  assert.deepEqual(nextStep({
    state: 'HOTFIX_BASE_MERGING', enabledRoles: hotfixRoles, mode: 'hotfix',
    workflow: { base_release: { status: 'running' } },
  }), { next: 'HOTFIX_BASE_MERGING', role: null, action: 'release_base' });
});

test('base changes dispatch automatic development-branch repair without a human stop', () => {
  for (const [mode, state, next, role] of [
    ['lean', 'BASE_CHANGED', 'IMPLEMENTING', 'lean-developer'],
    ['hotfix', 'HOTFIX_BASE_CHANGED', 'HOTFIX_FIXING', 'hotfix-developer'],
  ]) {
    assert.deepEqual(nextStep({ mode, state, workflow: {}, counters: {}, enabledRoles: [role] }), { next, role, action: 'sync_base' });
  }
});

for (const [mode, role] of [['lean', 'lean-developer'], ['hotfix', 'hotfix-developer']]) {
  test(`${mode} test conflict dispatches Developer without a human gate`, () => {
    const state = mode === 'hotfix' ? 'HOTFIX_TEST_MERGE_CONFLICT' : 'TEST_MERGE_CONFLICT';
    assert.deepEqual(nextStep({ mode, state, enabledRoles: [role] }), { next: state, role, action: 'resolve_test_conflict' });
  });
}

test('removed Fast and Full modes are rejected', () => {
  for (const mode of ['fast', 'full', 'lite']) {
    assert.throws(() => nextStep({ mode, state: 'INIT', enabledRoles: [] }), /unsupported mode/);
  }
});

test('hotfix mode: P0/P1 are reviewed before test, P2/P3 go from local checks straight to test', () => {
  const hotfixRoles = ['hotfix-developer', 'hotfix-reviewer', 'hotfix-verifier'];
  const step = (state, required) => nextStep({ state, enabledRoles: hotfixRoles, mode: 'hotfix', workflow: { review: { required, status: 'idle' } } });
  assert.deepEqual(step('HOTFIX_LOCAL_VERIFYING', true), { next: 'HOTFIX_REVIEWING', role: 'hotfix-reviewer', action: 'review_hotfix' });
  assert.deepEqual(step('HOTFIX_LOCAL_VERIFYING', false), { next: 'HOTFIX_CANDIDATE_READY', role: null, action: 'continue_to_test' });
  assert.deepEqual(step('HOTFIX_LOCAL_REVERIFYING', false), { next: 'HOTFIX_CANDIDATE_READY', role: null, action: 'continue_to_test' });
  assert.equal(step('HOTFIX_LOCAL_REVERIFYING', true).next, 'HOTFIX_DELTA_REVIEW');
  const carried = nextStep({ state: 'HOTFIX_LOCAL_REVERIFYING', enabledRoles: hotfixRoles, mode: 'hotfix', workflow: { review: { required: true }, base_sync: { carried: true, approved: true } } });
  assert.deepEqual(carried, { next: 'HOTFIX_BASE_MERGING', role: null, action: 'release_base' }, 'a synced tested Hotfix goes to its MR');
});

test('an interrupted integration that is still running is polled, not restarted', () => {
  for (const [mode, state, roles] of [['lean', 'TEST_RELEASE', ['lean-developer', 'lean-verifier']], ['hotfix', 'HOTFIX_TEST_RELEASE', ['hotfix-developer', 'hotfix-verifier']]]) {
    const step = nextStep({ state, mode, enabledRoles: roles, workflow: { test_release: { policy: 'auto_if_ready', status: 'running' } } });
    assert.deepEqual(step, { next: state, role: null, action: 'poll_test_release' });
  }
});
