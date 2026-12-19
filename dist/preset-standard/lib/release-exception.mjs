import { assertVerificationBinding } from './release-evidence.mjs';
import { verificationScopeHash } from './verification-evidence.mjs';
import { assertTestAttemptNotInvalidated, assertDeferredChecksClosed, candidateFingerprint } from './progress-v2.mjs';
import { jsonValuesEqual } from './canonical-json.mjs';
import { assertRecordedLocalVerification } from './local-evidence.mjs';
import { reviewRequirement, reviewSatisfied } from './review-policy.mjs';

// This authorizes base integration with an acknowledged test-environment gap;
// it neither verifies test nor authorizes a production deployment.
export function createReleaseExceptionBinding(progress, options, review = {}) {
  for (const field of ['authorizationEvidence', 'reason', 'environmentEvidence', 'rollbackEvidence']) {
    if (typeof options?.[field] !== 'string' || !options[field].trim()) {
      throw new Error(`[cc-nexs] test exception requires ${field}`);
    }
  }
  const { attempt, local } = assertExceptionPrerequisites(progress, review);
  // An exception for checks the standing test authorization excluded is recorded as
  // that gap, not as an environment outage.
  const blockers = attempt.verification.evidence.filter((item) => item?.type === 'human_input_required');
  const gap = blockers.length > 0 && blockers.every((item) => item.cause === 'outside_authorization');
  return {
    kind: gap ? 'test_authorization_gap' : 'test_environment_unavailable',
    authorization_evidence: options.authorizationEvidence.trim(),
    reason: options.reason.trim(),
    environment_evidence: options.environmentEvidence.trim(),
    rollback_evidence: options.rollbackEvidence.trim(),
    local_verification_attempt: local.id,
    test_verification: structuredClone(attempt.verification),
  };
}

export function assertReleaseExceptionCurrent(progress, binding, review = {}) {
  const exception = binding?.test_exception;
  if (!['test_environment_unavailable', 'test_authorization_gap'].includes(exception?.kind)) {
    throw new Error('[cc-nexs] release test exception is missing or invalid');
  }
  const rebuilt = createReleaseExceptionBinding(progress, {
    authorizationEvidence: exception.authorization_evidence,
    reason: exception.reason,
    environmentEvidence: exception.environment_evidence,
    rollbackEvidence: exception.rollback_evidence,
  }, review);
  // Through v0.21.7, even a pure authorization gap was saved as an outage.
  // Compare in that legacy format without rewriting the approval or its evidence.
  if (rebuilt.kind === 'test_authorization_gap' && exception.kind === 'test_environment_unavailable') {
    rebuilt.kind = exception.kind;
  }
  const attempt = progress.delivery.test.attempts.at(-1);
  if (!jsonValuesEqual(rebuilt, exception)
    || (progress.mode === 'lean' ? binding.plan_binding : binding.hotfix_scope_binding) !== verificationScopeHash(progress)
    || binding.test_attempt !== attempt.id
    || binding.candidate_fingerprint !== attempt.fingerprint
    || !jsonValuesEqual(binding.source, attempt.source)
    || !jsonValuesEqual(binding.environment_revision, attempt.environment_revision)) {
    throw new Error('[cc-nexs] release test exception evidence changed after approval');
  }
}

function assertExceptionPrerequisites(progress, review) {
  if (!['lean', 'hotfix'].includes(progress.mode)) throw new Error('[cc-nexs] test exception requires Lean or Hotfix');
  const attempt = progress.delivery?.test?.attempts?.at(-1);
  assertTestAttemptNotInvalidated(attempt);
  if (!attempt || attempt.status !== 'deployed_needs_manual_verification'
    || attempt.verification?.result !== 'manual_required'
    || !Array.isArray(attempt.verification.evidence) || attempt.verification.evidence.length === 0) {
    throw new Error('[cc-nexs] test exception requires the latest deployed manual-required test attempt');
  }
  if (progress.events.some((event) => event.type === 'delivery.test.verification_blocked'
    && event.data?.attempt === attempt.id)) {
    throw new Error('[cc-nexs] a product verification failure cannot become an environment exception');
  }
  const fingerprint = candidateFingerprint(attempt.source || {});
  if (Object.keys(attempt.source || {}).length === 0 || attempt.fingerprint !== fingerprint) {
    throw new Error('[cc-nexs] test exception candidate fingerprint is invalid');
  }
  assertVerificationBinding(progress, attempt);
  if (!['passed', 'deferred_to_test'].includes(progress.local_verification?.status)) {
    throw new Error('[cc-nexs] test exception requires passed local verification for the same candidate');
  }
  const local = assertRecordedLocalVerification(progress, { source: attempt.source, fingerprint });
  assertDeferredChecksClosed(progress, attempt, attempt.verification.evidence);
  if (!reviewSatisfied(progress, fingerprint, reviewRequirement(progress, review))) {
    throw new Error('[cc-nexs] test exception requires a passing consolidated Review for the same candidate');
  }
  return { attempt, local };
}
