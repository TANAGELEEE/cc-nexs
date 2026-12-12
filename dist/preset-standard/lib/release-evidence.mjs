// Shared by automatic routing, approval and integration. A verdict belongs
// to one plan, deployment and candidate, including after a proven base sync.
import { jsonValuesEqual } from './canonical-json.mjs';
import { assertDeferredChecksClosed, assertTestAttemptNotInvalidated, candidateFingerprint, deferredChecksForAttempt, deploymentContainsIntegration } from './progress-v2.mjs';
import { planCheckRows } from './plan-contract.mjs';
import { assertVerificationIdentity, verificationCoverage, verificationDecisions, verificationScopeHash } from './verification-evidence.mjs';

export function derivedBinding(progress, fingerprint) {
  const scope = verificationScopeHash(progress);
  const event = progress.events.findLast(item => item.type === 'derived.bound' || item.type === 'gate.release.change_requested.scope');
  const data = event?.type === 'derived.bound' && event.data;
  if (!data || !scope || data.scope_sha256 !== scope || !data.after_attempt
      || data.fingerprint !== fingerprint || candidateFingerprint(data.source) !== fingerprint) return null;
  return event;
}

function assertFinalTest(progress, attempt) {
  if (progress.gates?.plan?.binding?.derived_binding !== 'before-final-test') return;
  const binding = derivedBinding(progress, attempt?.fingerprint);
  const started = progress.events.findLast(event => event.type === 'delivery.test.started' && event.data?.attempt === attempt?.id);
  if (!binding || !started || started.sequence <= binding.sequence || binding.data.after_attempt === attempt.id) {
    throw new Error('[cc-nexs] release requires the derived binding and a final test of the generated candidate');
  }
}

// A manual environment exception still needs the same deployed code and
// scope. Only the requirement for a passing environment verdict is waived.
export function assertVerificationBinding(progress, attempt, binding = null) {
  const scopeHash = verificationScopeHash(progress);
  const { verification, integrations = {}, source } = attempt;
  if (!scopeHash || verification?.scope_sha256 !== scopeHash || (attempt.scope_sha256 && attempt.scope_sha256 !== scopeHash)) {
    throw new Error('[cc-nexs] test acceptance is missing or stale for the approved scope');
  }
  const plan = progress.mode === 'lean' ? progress.gates.plan.binding : null;
  const deployed = Object.keys(source || {}).filter(id => plan?.test_delivery?.[id] !== 'local');
  if (!deployed.length || !Object.keys(attempt.pipeline || {}).length
      || attempt.deployment?.environment !== (attempt.environment || 'test')
      || !jsonValuesEqual(attempt.target ?? null, progress.delivery.test.target ?? null)
      || !attempt.environment_revision || Object.keys(integrations || {}).length !== deployed.length
      || deployed.some(id => {
        const integration = integrations[id];
        const branch = attempt.target?.branches?.[id] || plan?.test_targets?.[id];
        return !integration?.integrationCommit || integration.sourceCommit !== source[id]
          || (branch && integration.targetBranch !== branch)
          || !deploymentContainsIntegration(attempt.environment_revision[id], attempt.environment_revision_proof?.[id], integration.integrationCommit);
      })) {
    throw new Error('[cc-nexs] release requires deployment evidence for the exact integrated test revision and target');
  }
  if (binding && (binding.test_attempt !== attempt.id || !jsonValuesEqual(binding.environment_revision, attempt.environment_revision)
      || (progress.mode === 'lean' ? binding.plan_binding : binding.hotfix_scope_binding) !== scopeHash)) {
    throw new Error('[cc-nexs] release approval belongs to a different scope, attempt or environment revision');
  }
  if (!Array.isArray(verification.evidence) || !verification.evidence.length) {
    throw new Error('[cc-nexs] release requires test verification evidence');
  }
  assertVerificationIdentity(attempt, [verification, ...verification.evidence], scopeHash);
  assertFinalTest(progress, attempt);
}

export function assertReleaseAcceptance(progress, attempt, { scope, tested, local = tested, binding = null }) {
  assertTestAttemptNotInvalidated(attempt);
  const verification = attempt?.verification;
  if (!attempt || attempt !== progress.delivery.test.attempts.at(-1) || attempt.status !== 'verified'
      || verification?.result !== 'passed' || attempt.fingerprint !== tested || candidateFingerprint(attempt.source) !== tested) {
    throw new Error('[cc-nexs] release requires verified test evidence on the latest deployed candidate');
  }
  assertVerificationBinding(progress, attempt, binding);
  const target = { fingerprint: local };
  const evidence = verification.evidence;
  assertDeferredChecksClosed(progress, target, evidence);
  // Older ledgers may predate structured coverage. Do not turn individual
  // panel votes into decisions or reopen a check now proved locally.
  if (verification.coverage) {
    const deferred = deferredChecksForAttempt(progress, target).map(row => row.check);
    const originalDeferred = new Set(verification.deferred_checks || []);
    const decisions = verificationDecisions(evidence)
      .filter(row => deferred.includes(row.check) || (!originalDeferred.has(row.check) && !/^LV-/.test(row.check)));
    const requiredChecks = [...planCheckRows(scope, 'TV').map(row => row.check), ...deferred];
    verificationCoverage({ progress, scope, requiredChecks, deferred, decisions, status: 'passed' });
  }
}
