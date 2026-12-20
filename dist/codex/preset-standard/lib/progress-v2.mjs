import { existsSync, mkdirSync, rmSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { relative, resolve, sep } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { hostname } from 'node:os';

import { currentAmendments, unresolvedAmendment } from './plan-paths.mjs';
import { jsonValuesEqual } from './canonical-json.mjs';
import { assertVerificationIdentity, verificationDecisions, verificationScopeHash } from './verification-evidence.mjs';
import { runtimeIdentity } from './runtime-identity.mjs';
import { TEST_RELEASE_IN_FLIGHT } from './state-machine.mjs';
import { assertRecordedLocalVerification, validateLocalEvidence } from './local-evidence.mjs';

export const PROGRESS_SCHEMA_VERSION = 2;

const TEST_RELEASE_INVALIDATION_STATES = new Set([
  'HOTFIX_TEST_FAILED',
  'HOTFIX_CHANGE_REQUESTED',
]);

export function createProgressV2({
  featureId,
  featureSlug,
  preset,
  mode = 'lean',
  repositories = [],
  deliveryStrategy = 'final_only',
  testReleasePolicy = 'auto_if_ready',
}) {
  const now = new Date().toISOString();
  return {
    schema_version: PROGRESS_SCHEMA_VERSION,
    feature: { id: featureId, slug: featureSlug },
    preset,
    runtime: runtimeIdentity(),
    mode,
    state: 'INIT',
    revision: 0,
    created_at: now,
    updated_at: now,
    counters: { review_revision: 0, fix_per_bug: {} },
    hotfix: null,
    gates: {
      plan: { approved: false, binding: null },
      release: { approved: false, binding: null },
    },
    local_verification: { status: 'idle', context: null, candidate_fingerprint: null, attempts: [] },
    review: { status: 'idle', candidate_fingerprint: null, reviewed_commits: {}, blocking_findings: [], closure_attempts: 0, gateway_b_delta_attempts: 0 },
    change_requests: { current: null, items: [] },
    delivery: {
      strategy: deliveryStrategy,
      test: { policy: testReleasePolicy, status: 'idle', attempts: [] },
      base: { status: 'idle', attempts: [] },
    },
    repositories: Object.fromEntries(repositories.map((id) => [id, { branch: null, worktree: null, candidate: null }])),
    events: [],
  };
}

export function validateProgressV2(progress) {
  const errors = [];
  if (!progress || typeof progress !== 'object') errors.push('progress must be an object');
  if (progress?.schema_version !== PROGRESS_SCHEMA_VERSION) errors.push('schema_version must be 2');
  if (progress?.runtime && (typeof progress.runtime.version !== 'string' || progress.runtime.name !== 'cc-nexs')) errors.push('runtime binding is invalid');
  if (!progress?.feature?.id || !progress?.feature?.slug) errors.push('feature.id and feature.slug are required');
  if (!['lean', 'hotfix'].includes(progress?.mode)) errors.push('mode is invalid');
  if (typeof progress?.state !== 'string' || !progress.state) errors.push('state is required');
  if (!Number.isInteger(progress?.revision) || progress.revision < 0) errors.push('revision must be a non-negative integer');
  if (!Array.isArray(progress?.events)) errors.push('events must be an array');
  else {
    let expected = 1;
    const ids = new Set();
    for (const event of progress.events) {
      if (event.sequence !== expected) errors.push(`event sequence must be contiguous at ${expected}`);
      expected += 1;
      if (!event.id || ids.has(event.id)) errors.push('event ids must be present and unique');
      ids.add(event.id);
    }
    if (progress.revision !== progress.events.length) errors.push('revision must equal events.length');
  }
  for (const [repo, assignment] of Object.entries(progress?.repositories || {})) {
    const worktree = assignment?.worktree;
    if (worktree !== null && (typeof worktree !== 'string' || worktree.startsWith('/') || worktree === '..' || worktree.startsWith('../') || /^[A-Za-z]:[\\/]/.test(worktree))) {
      errors.push(`repository ${repo} worktree must be workspace-relative`);
    }
  }
  if (progress?.delivery !== undefined) {
    if (progress.delivery?.strategy !== 'final_only') errors.push('delivery.strategy is invalid');
    if (!['auto_if_ready', 'manual', 'disabled'].includes(progress.delivery?.test?.policy)) errors.push('delivery.test.policy is invalid');
    if (!Array.isArray(progress.delivery?.test?.attempts)) errors.push('delivery.test.attempts must be an array');
    if (progress.delivery?.base !== undefined && !Array.isArray(progress.delivery.base?.attempts)) errors.push('delivery.base.attempts must be an array');
  }
  if (progress?.hotfix !== undefined && progress.hotfix !== null) {
    if (!['P0', 'P1', 'P2', 'P3'].includes(progress.hotfix?.severity)) errors.push('hotfix.severity is invalid');
    if (typeof progress.hotfix?.review_required !== 'boolean') errors.push('hotfix.review_required must be boolean');
    if (!progress.hotfix?.scope_binding?.hotfix_scope_sha256) errors.push('hotfix.scope_binding is required');
    if (progress.hotfix?.related_feature !== null && typeof progress.hotfix?.related_feature !== 'string') errors.push('hotfix.related_feature must be a string or null');
  }
  if (progress?.change_requests !== undefined) {
    if (!Array.isArray(progress.change_requests?.items)) errors.push('change_requests.items must be an array');
    if (progress.change_requests?.current !== null && typeof progress.change_requests?.current !== 'string') {
      errors.push('change_requests.current must be a string or null');
    }
    const ids = new Set();
    for (const request of progress.change_requests?.items || []) {
      if (!request?.id || ids.has(request.id)) errors.push('change request ids must be present and unique');
      ids.add(request?.id);
      if (!['evidence', 'implementation', 'scope'].includes(request?.kind)) errors.push(`change request ${request?.id || '<missing>'} kind is invalid`);
      if (typeof request?.feedback !== 'string' || !request.feedback) errors.push(`change request ${request?.id || '<missing>'} feedback is required`);
      if (!Array.isArray(request?.affected_acs) || !Array.isArray(request?.paths)) errors.push(`change request ${request?.id || '<missing>'} arrays are invalid`);
      if (!['recorded', 'open', 'addressed', 'approved'].includes(request?.status)) errors.push(`change request ${request?.id || '<missing>'} status is invalid`);
      if (typeof request?.requested_by !== 'string' || typeof request?.requested_at !== 'string') errors.push(`change request ${request?.id || '<missing>'} requester metadata is required`);
    }
    if (progress.change_requests?.current && !ids.has(progress.change_requests.current)) {
      errors.push('change_requests.current must reference an item');
    }
  }
  if (progress?.plan_amendments !== undefined) {
    if (!Array.isArray(progress.plan_amendments?.items)) errors.push('plan_amendments.items must be an array');
    for (const amendment of progress.plan_amendments?.items || []) {
      if (!amendment?.id || !Array.isArray(amendment?.acs) || !Array.isArray(amendment?.paths)) errors.push(`plan amendment ${amendment?.id || '<missing>'} is malformed`);
      if (!['pending_review', 'active', 'blocked'].includes(amendment?.status)) errors.push(`plan amendment ${amendment?.id || '<missing>'} status is invalid`);
    }
  }
  return errors;
}

function releaseFingerprint(source) {
  const normalized = Object.fromEntries(Object.entries(source || {}).sort(([left], [right]) => left.localeCompare(right)));
  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

function requireDelivery(progress) {
  if (!progress.delivery) {
    progress.delivery = {
      strategy: 'final_only',
      test: { policy: 'manual', status: 'idle', attempts: [] },
    };
  }
  if (!progress.delivery.base) progress.delivery.base = { status: 'idle', attempts: [] };
  return progress.delivery;
}

function candidateFingerprint(source) {
  const normalized = Object.fromEntries(Object.entries(source || {}).sort(([left], [right]) => left.localeCompare(right)));
  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

function hasEvidence(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.keys(value).length > 0;
}

export function assertTestAttemptNotInvalidated(attempt) {
  if (attempt?.invalidated_at != null) {
    throw new Error('[cc-nexs] test release attempt was invalidated; create a new attempt for the current scope');
  }
}

export function assertCandidateMutationAllowed(progress) {
  if (TEST_RELEASE_IN_FLIGHT.includes(progress.delivery?.test?.status)) {
    throw new Error('[cc-nexs] cannot update a repository candidate while test release is running or deploying');
  }
}

export function appendMutationEvent(progress, { type, actor, data }) {
  const timestamp = new Date().toISOString();
  progress.revision += 1;
  progress.updated_at = timestamp;
  progress.events.push({
    id: randomUUID(), sequence: progress.revision, timestamp, type, actor, ...(data && { data }),
  });
  return timestamp;
}

// The acceptance contract can change without a code change. Keep the old
// verdict in history, but never attach it to the new scope. An unchanged
// deployment may be observed again without pushing or starting CI again.
export function retireAcceptance(progress, reason) {
  const test = requireDelivery(progress).test;
  const latest = test.attempts.at(-1);
  if (latest && !latest.invalidated_at) {
    latest.invalidated_at = new Date().toISOString();
    latest.invalidation_reason = reason;
    if (latest.status === 'verified') latest.reusable_deployment = true;
  }
  test.status = 'idle';
  progress.base_sync = null;
  progress.gates.release = { approved: false, binding: null };
}

function sameDeployment(previous, { fingerprint, environment, target, deployTargets }) {
  if (!previous?.reusable_deployment || !previous.invalidated_at || previous.status !== 'verified'
      || previous.fingerprint !== fingerprint || !previous.environment_revision || !previous.pipeline
      || previous.deployment?.environment !== environment || !jsonValuesEqual(previous.target, target)
      || !deployTargets || !Object.keys(deployTargets).length) return false;
  const integrations = previous.integrations || {};
  return Object.keys(integrations).length === Object.keys(deployTargets).length
    && Object.entries(deployTargets).every(([id, branch]) => {
      const integration = integrations[id];
      return integration?.targetBranch === branch && integration.sourceCommit === previous.source[id]
        && integration.integrationCommit && deploymentContainsIntegration(previous.environment_revision[id],
          previous.environment_revision_proof?.[id], integration.integrationCommit);
    });
}

export function beginTestRelease(file, {
  source,
  actor = 'release-controller',
  retry = false,
  environment = 'test',
  target = null,
  deployTargets = null,
  expectedRevision = null,
} = {}) {
  if (!source || Object.keys(source).length === 0) throw new Error('[cc-nexs] test release source is required');
  const progress = readProgressV2(file);
  if (expectedRevision !== null && progress.revision !== expectedRevision) {
    throw new Error(`[cc-nexs] stale progress revision: expected ${expectedRevision}, found ${progress.revision}`);
  }
  const testDelivery = requireDelivery(progress).test;
  const fingerprint = releaseFingerprint(source);
  const previous = testDelivery.attempts.at(-1);
  const scope = verificationScopeHash(progress);
  if (previous?.status === 'verified' && !previous.invalidated_at && scope
      && previous.verification?.scope_sha256 !== scope) retireAcceptance(progress, 'acceptance scope changed');
  if (previous?.fingerprint === fingerprint && previous.invalidated_at == null) {
    if ((previous.environment || 'test') !== environment || JSON.stringify(previous.target || null) !== JSON.stringify(target)) throw new Error('[cc-nexs] test target changed; use switch-test-target');
    if (['deploying', 'awaiting_receipt'].includes(previous.status) && retry) {
      throw new Error('[cc-nexs] a deploying test release must be resumed, not retried');
    }
    if (['succeeded', 'verified'].includes(previous.status) || !retry) {
      return { progress, attempt: previous, reused: true };
    }
  }
  if (previous?.status === 'merge_conflict' && previous.invalidated_at == null) {
    previous.invalidated_at = new Date().toISOString();
    previous.invalidation_reason = 'superseded by a new test release attempt';
  }
  const round = testDelivery.attempts.length + 1;
  const attempt = {
    id: `test-release-${round}`,
    round,
    fingerprint,
    environment,
    target,
    status: 'running',
    source,
    integrations: {},
    pipeline: null,
    deployment: null,
    environment_revision: null,
    verification: null,
    started_at: new Date().toISOString(),
    completed_at: null,
  };
  if (scope) attempt.scope_sha256 = scope;
  const reused = sameDeployment(previous, { fingerprint, environment, target, deployTargets });
  if (reused) {
    for (const key of ['integrations', 'pipeline', 'deployment', 'environment_revision', 'environment_revision_proof']) {
      attempt[key] = structuredClone(previous[key]);
    }
    attempt.status = 'succeeded';
    attempt.deployment_from = previous.id;
    attempt.completed_at = attempt.started_at;
  }
  testDelivery.attempts.push(attempt);
  testDelivery.status = attempt.status;
  appendMutationEvent(progress, {
    type: 'delivery.test.started', actor, data: { attempt: attempt.id, round, fingerprint, source, ...(reused && { deployment_from: previous.id }) },
  });
  writeProgressV2(file, progress);
  return { progress, attempt, reused };
}

export function recordTestIntegration(file, {
  attemptId,
  repository,
  sourceCommit,
  targetBranch,
  targetBefore,
  integrationCommit,
  status = null, conflicts = [], worktree = null,
  actor = 'git-custodian',
} = {}) {
  const progress = readProgressV2(file);
  const testDelivery = requireDelivery(progress).test;
  const attempt = testDelivery.attempts.find((item) => item.id === attemptId);
  if (!attempt) throw new Error(`[cc-nexs] unknown test release attempt: ${attemptId}`);
  assertTestAttemptNotInvalidated(attempt);
  if (attempt !== testDelivery.attempts.at(-1) || !['running', 'merge_conflict'].includes(attempt.status)) {
    throw new Error('[cc-nexs] test integration requires the latest running release attempt');
  }
  if (attempt.source?.[repository] !== sourceCommit) {
    throw new Error(`[cc-nexs] test integration source does not match the bound candidate for ${repository}`);
  }
  const existing = attempt.integrations[repository];
  const evidence = { sourceCommit, targetBranch, targetBefore, integrationCommit, ...(status ? { status, conflicts, worktree } : {}) };
  if (existing && !(existing.status === 'conflicts' && status === 'resolved' && existing.sourceCommit === sourceCommit && existing.targetBranch === targetBranch && existing.targetBefore === targetBefore) && JSON.stringify(existing) !== JSON.stringify(evidence)) {
    throw new Error(`[cc-nexs] test integration evidence is immutable for ${repository}`);
  }
  attempt.integrations[repository] = evidence;
  appendMutationEvent(progress, {
    type: 'delivery.test.repository_integrated', actor,
    data: { attempt: attemptId, repository, ...attempt.integrations[repository] },
  });
  writeProgressV2(file, progress);
  return progress;
}

// The release controller proves `contains` with Git before recording it; the
// ledger only accepts that proof for a full commit id.
export function deploymentContainsIntegration(revision, relation, integrationCommit) {
  if (!integrationCommit) return false;
  return revision === integrationCommit || (relation === 'contains' && /^[0-9a-f]{40}$/.test(revision || ''));
}

export function completeTestRelease(file, {
  attemptId,
  status,
  pipeline = null,
  deployment = null,
  environmentRevision = null,
  environmentRevisionProof = null,
  reason = '',
  actor = 'release-controller',
  authorizationEvidence = null,
  expectedRevision = null,
} = {}) {
  const allowed = new Set(['awaiting_receipt', 'deploying', 'merge_conflict', 'configuration_blocked', 'succeeded', 'failed', 'deployed_needs_manual_verification']);
  if (!allowed.has(status)) throw new Error(`[cc-nexs] invalid test release status: ${status}`);
  if (status === 'deploying' && !hasEvidence(pipeline)) {
    throw new Error('[cc-nexs] deploying test release requires pipeline evidence');
  }
  if (['succeeded', 'deployed_needs_manual_verification'].includes(status)
    && (!hasEvidence(pipeline) || !hasEvidence(deployment) || !hasEvidence(environmentRevision))) {
    throw new Error(`[cc-nexs] ${status} test release requires pipeline, deployment, and environment revision evidence`);
  }
  const progress = readProgressV2(file);
  if (expectedRevision !== null && progress.revision !== expectedRevision) {
    throw new Error(`[cc-nexs] stale progress revision: expected ${expectedRevision}, found ${progress.revision}`);
  }
  const testDelivery = requireDelivery(progress).test;
  const attempt = testDelivery.attempts.find((item) => item.id === attemptId);
  if (!attempt) throw new Error(`[cc-nexs] unknown test release attempt: ${attemptId}`);
  assertTestAttemptNotInvalidated(attempt);
  if (attempt !== testDelivery.attempts.at(-1)) {
    throw new Error('[cc-nexs] only the latest test release attempt may be completed');
  }
  if (!['running', 'deploying', 'awaiting_receipt'].includes(attempt.status)) {
    throw new Error(`[cc-nexs] test release attempt cannot transition from ${attempt.status} to ${status}`);
  }
  if (['succeeded', 'deployed_needs_manual_verification'].includes(status)
    && deployment.environment !== (attempt.environment || 'test')) {
    throw new Error('[cc-nexs] deployment evidence must name the bound test environment');
  }
  // Another task's later pipeline may deploy a test tip that contains this integration;
  // that deployment proves the candidate just as well, so it supersedes ours.
  if (attempt.pipeline && pipeline && !jsonValuesEqual(attempt.pipeline, pipeline)) {
    attempt.superseded_pipelines = [...(attempt.superseded_pipelines || []), attempt.pipeline];
  }
  if (['succeeded', 'deployed_needs_manual_verification'].includes(status)) {
    for (const [repository, integration] of Object.entries(attempt.integrations || {})) {
      if (!deploymentContainsIntegration(environmentRevision[repository], environmentRevisionProof?.[repository], integration.integrationCommit)) {
        throw new Error(`[cc-nexs] environment revision for ${repository} does not match its test integration`);
      }
    }
  }
  attempt.status = status;
  attempt.pipeline = pipeline;
  attempt.deployment = deployment;
  attempt.environment_revision = environmentRevision;
  attempt.environment_revision_proof = environmentRevisionProof;
  attempt.completed_at = ['deploying', 'awaiting_receipt', 'merge_conflict', 'configuration_blocked'].includes(status) ? null : new Date().toISOString();
  if (reason) attempt.reason = reason;
  testDelivery.status = status;
  appendMutationEvent(progress, {
    type: `delivery.test.${status}`, actor,
    data: { attempt: attemptId, ...(pipeline && { pipeline }), ...(deployment && { deployment }), ...(environmentRevision && { environment_revision: environmentRevision }), ...(reason && { reason }), ...(authorizationEvidence && { authorization_evidence: authorizationEvidence }) },
  });
  writeProgressV2(file, progress);
  return progress;
}

export function recordTestVerification(file, {
  attemptId,
  result,
  evidence = [],
  actor = 'verifier',
  coverage = null,
  models = null,
  runtime = null,
  expectedRevision = null,
} = {}) {
  if (!['passed', 'blocked', 'manual_required'].includes(result)) {
    throw new Error(`[cc-nexs] invalid verification result: ${result}`);
  }
  const progress = readProgressV2(file);
  const testDelivery = requireDelivery(progress).test;
  const attempt = testDelivery.attempts.find((item) => item.id === attemptId);
  if (!attempt) throw new Error(`[cc-nexs] unknown test release attempt: ${attemptId}`);
  assertTestAttemptNotInvalidated(attempt);
  if (attempt !== testDelivery.attempts.at(-1)) {
    throw new Error('[cc-nexs] only the latest test release attempt may be verified');
  }
  if (expectedRevision !== null && progress.revision !== expectedRevision) throw new Error('[cc-nexs] stale progress revision while recording test verification');
  const scopeHash = verificationScopeHash(progress);
  if (attempt.scope_sha256 && attempt.scope_sha256 !== scopeHash) throw new Error('[cc-nexs] verification attempt belongs to a different scope');
  assertVerificationIdentity(attempt, evidence, scopeHash);
  const previousResult = attempt.verification?.result || null;
  const duplicateBlocked = result === 'blocked' && previousResult === 'blocked' && attempt.status === 'failed';
  if (!['succeeded', 'deployed_needs_manual_verification'].includes(attempt.status) && !duplicateBlocked) {
    throw new Error(`[cc-nexs] test release attempt must be deployed before verification, found ${attempt.status}`);
  }
  if (result === 'passed') assertDeferredChecksClosed(progress, attempt, evidence);
  attempt.verification = {
    result, evidence, attempt: attemptId, environment_revision: attempt.environment_revision,
    ...(models && { models, runtime }), recorded_at: new Date().toISOString(),
  };
  if (scopeHash) attempt.verification.scope_sha256 = scopeHash;
  if (result !== 'manual_required') delete attempt.supplement;
  if (coverage) {
    attempt.verification.coverage = coverage;
    attempt.verification.deferred_checks = deferredChecksForAttempt(progress, attempt).map(row => row.check);
  }
  if (result === 'passed') {
    attempt.status = 'verified';
    testDelivery.status = 'verified';
  } else if (result === 'manual_required') {
    attempt.status = 'deployed_needs_manual_verification';
    testDelivery.status = 'deployed_needs_manual_verification';
  } else {
    attempt.status = 'failed';
    testDelivery.status = 'failed';
    if (progress.mode === 'hotfix' && previousResult !== 'blocked') {
      progress.counters.fix_per_bug ||= {};
      progress.counters.fix_per_bug.HOTFIX_TEST = (progress.counters.fix_per_bug.HOTFIX_TEST || 0) + 1;
    }
  }
  if (progress.mode === 'lean' && result !== 'manual_required' && !duplicateBlocked) {
    // A failed panel vote that was overturned is not a failed check. Count
    // each final decision once per deployment, even across command retries.
    const counts = new Map(Object.entries(progress.counters.fix_per_bug || {}));
    const failed = new Set();
    for (const row of verificationDecisions(evidence)) {
      if (!row?.check) continue;
      if (row.result === 'failed') failed.add(row.check);
      if (row.result === 'passed') counts.delete(row.check);
    }
    for (const check of failed) counts.set(check, (counts.get(check) || 0) + 1);
    progress.counters.fix_per_bug = result === 'passed' ? {} : Object.fromEntries(counts);
  }
  appendMutationEvent(progress, {
    type: `delivery.test.verification_${result}`, actor,
    data: {
      attempt: attemptId,
      evidence,
      ...(models && { models, runtime }),
      ...(progress.mode === 'hotfix' && result === 'blocked'
        ? {
            hotfix_test_failures: progress.counters.fix_per_bug.HOTFIX_TEST || 0,
            duplicate_attempt_result: previousResult === 'blocked',
          }
        : {}),
    },
  });
  writeProgressV2(file, progress);
  return progress;
}

const progressSnapshots = new WeakMap();

export function readProgressV2(file) {
  const value = JSON.parse(readFileSync(file, 'utf8'));
  const errors = validateProgressV2(value);
  if (errors.length) throw new Error(`[cc-nexs] invalid ${basename(file)}: ${errors.join('; ')}`);
  progressSnapshots.set(value, { file: resolve(file), value: JSON.stringify(value) });
  return value;
}

export function writeProgressV2(file, progress) {
  const errors = validateProgressV2(progress);
  if (errors.length) throw new Error(`[cc-nexs] refusing invalid progress: ${errors.join('; ')}`);
  const releaseLease = acquireProgressLease(file);
  try {
    const snapshot = progressSnapshots.get(progress);
    if (snapshot?.file === resolve(file) && JSON.stringify(JSON.parse(readFileSync(file, 'utf8'))) !== snapshot.value) throw new Error('[cc-nexs] stale progress snapshot; reload before writing');
    const temp = join(dirname(file), `.${basename(file)}.${process.pid}.${randomUUID()}.tmp`);
    writeFileSync(temp, `${JSON.stringify(progress, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    renameSync(temp, file);
    progressSnapshots.set(progress, { file: resolve(file), value: JSON.stringify(progress) });
  } finally { releaseLease(); }
}

export function acquireProgressLease(file) {
  const lease = `${file}.lease`;
  try { mkdirSync(lease); } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    let owner;
    try { owner = JSON.parse(readFileSync(join(lease, 'owner.json'), 'utf8')); } catch {}
    if (owner?.hostname === hostname() && Number.isInteger(owner.pid) && owner.pid > 0) {
      try { process.kill(owner.pid, 0); } catch (probe) {
        if (probe.code === 'ESRCH') {
          rmSync(lease, { recursive: true });
          return acquireProgressLease(file);
        }
      }
    }
    throw new Error('[cc-nexs] task is being modified by another session; resume after its lease is released');
  }
  try { writeFileSync(join(lease, 'owner.json'), JSON.stringify({ pid: process.pid, hostname: hostname() })); }
  catch (error) { rmSync(lease, { recursive: true, force: true }); throw error; }
  return () => rmSync(lease, { recursive: true, force: true });
}

export function appendProgressEvent(file, {
  type,
  actor = 'orchestrator',
  from = null,
  to = null,
  reason = '',
  data = {},
  recovery = null,
  expectedRevision = null,
  eventId = randomUUID(),
  timestamp = new Date().toISOString(),
}) {
  const progress = readProgressV2(file);
  if (expectedRevision !== null && progress.revision !== expectedRevision) {
    throw new Error(`[cc-nexs] stale progress revision: expected ${expectedRevision}, found ${progress.revision}`);
  }
  if (progress.events.some((event) => event.id === eventId)) return progress;
  if (from !== null && progress.state !== from) {
    throw new Error(`[cc-nexs] state mismatch: expected ${from}, found ${progress.state}`);
  }
  // A pending receipt has no controller outside its release state. This check
  // covers explicit handoffs, recoveries and automatic moves in the same write.
  if (type === 'state.transition' && to !== null && TEST_RELEASE_IN_FLIGHT.includes(progress.delivery?.test?.status)) {
    // An older controller may already have left the release state. Only an
    // authorized return to the same mode's receipt controller can repair that.
    const release = progress.mode === 'hotfix' ? 'HOTFIX_TEST_RELEASE' : 'TEST_RELEASE';
    if (to !== release || !recovery?.authorization_evidence) {
      throw new Error('[cc-nexs] a test release is in flight; finish it with release-test --resume before moving on');
    }
  }
  if (to === 'COMPLETE' && progress.delivery?.base?.attempts?.length && progress.delivery.base.status !== 'succeeded') throw new Error('[cc-nexs] COMPLETE requires successful base release and cleanup');
  // Persist the authorization and its state change together. An interrupted
  // recovery cannot leave an unrelated future transition looking authorized.
  if (recovery) appendMutationEvent(progress, { type: 'state.recovery_authorized', actor, data: { from, to, ...recovery } });
  if (to !== null) progress.state = to;
  if (to !== null && TEST_RELEASE_INVALIDATION_STATES.has(to)) {
    requireDelivery(progress).test.status = 'idle';
  }
  progress.revision += 1;
  progress.updated_at = timestamp;
  progress.events.push({
    id: eventId,
    sequence: progress.revision,
    timestamp,
    type,
    actor,
    ...(from !== null && { from }),
    ...(to !== null && { to }),
    ...(reason && { reason }),
    ...(Object.keys(data).length && { data }),
  });
  writeProgressV2(file, progress);
  return progress;
}

export function reopenTestRelease(file, { expectedRevision = null, actor = 'release-controller' } = {}) {
  const progress = readProgressV2(file);
  const blocked = progress.mode === 'hotfix' ? 'HOTFIX_TEST_RELEASE_BLOCKED' : 'TEST_RELEASE_BLOCKED';
  const ready = progress.mode === 'hotfix' ? 'HOTFIX_TEST_RELEASE' : 'TEST_RELEASE';
  if (progress.state !== blocked) {
    throw new Error(`[cc-nexs] test release retry requires ${blocked}, found ${progress.mode}/${progress.state}`);
  }
  return appendProgressEvent(file, {
    type: 'delivery.test.retry_requested',
    actor,
    from: blocked,
    to: ready,
    reason: 'explicit test release retry',
    expectedRevision,
  });
}

export function approveProgressGate(file, { gate, approver, binding = null, expectedRevision = null }) {
  const progress = readProgressV2(file);
  if (expectedRevision !== null && progress.revision !== expectedRevision) {
    throw new Error(`[cc-nexs] stale progress revision: expected ${expectedRevision}, found ${progress.revision}`);
  }
  if (!['plan', 'release'].includes(gate)) throw new Error(`[cc-nexs] unknown gate: ${gate}`);
  const timestamp = new Date().toISOString();
  progress.gates[gate] = { ...progress.gates[gate], approved: true, approver, approved_at: timestamp, ...(binding && { binding }) };
  if (gate === 'release' && progress.change_requests?.current) {
    const current = progress.change_requests.items.find((item) => item.id === progress.change_requests.current);
    if (current) {
      current.status = 'approved';
      current.resolved_at = timestamp;
    }
    progress.change_requests.current = null;
  }
  progress.revision += 1;
  progress.updated_at = timestamp;
  progress.events.push({
    id: randomUUID(), sequence: progress.revision, timestamp, type: 'gate.approved', actor: approver,
    data: { gate, ...(binding && { binding }) },
  });
  writeProgressV2(file, progress);
  return progress;
}

export function updateProgressCounters(file, { counters, actor = 'orchestrator', reason = '', expectedRevision = null }) {
  const progress = readProgressV2(file);
  if (expectedRevision !== null && progress.revision !== expectedRevision) {
    throw new Error(`[cc-nexs] stale progress revision: expected ${expectedRevision}, found ${progress.revision}`);
  }
  progress.counters = { ...progress.counters, ...counters };
  const timestamp = new Date().toISOString();
  progress.revision += 1;
  progress.updated_at = timestamp;
  progress.events.push({
    id: randomUUID(), sequence: progress.revision, timestamp, type: 'counters.updated', actor,
    ...(reason && { reason }), data: { counters },
  });
  writeProgressV2(file, progress);
  return progress;
}

export function recordRepositoryAssignments(file, assignments, { workspaceRoot, expectedRevision = null } = {}) {
  if (!workspaceRoot) throw new Error('[cc-nexs] workspaceRoot is required for portable assignments');
  const progress = readProgressV2(file);
  if (expectedRevision !== null && progress.revision !== expectedRevision) {
    throw new Error(`[cc-nexs] stale progress revision: expected ${expectedRevision}, found ${progress.revision}`);
  }
  assertCandidateMutationAllowed(progress);
  for (const item of assignments) {
    const worktree = relative(resolve(workspaceRoot), resolve(item.worktree));
    if (!worktree || worktree === '..' || worktree.startsWith(`..${sep}`) || resolve(worktree) === worktree) {
      throw new Error(`[cc-nexs] worktree escapes workspace root: ${item.repository}`);
    }
    progress.repositories[item.repository] = {
      branch: item.branch,
      worktree,
      base_branch: item.baseBranch || null,
      base_commit: item.baseCommit || null,
      candidate: null,
    };
  }
  const timestamp = new Date().toISOString();
  progress.revision += 1;
  progress.updated_at = timestamp;
  progress.events.push({
    id: randomUUID(), sequence: progress.revision, timestamp, type: 'workspace.worktrees_created', actor: 'git-custodian',
    data: { repositories: Object.entries(progress.repositories).map(([repository, value]) => ({
      repository,
      branch: value.branch,
      worktree: value.worktree,
      base_branch: value.base_branch || null,
      base_commit: value.base_commit || null,
    })) },
  });
  writeProgressV2(file, progress);
  return progress;
}

// Before full diffs were stored, each commit replaced candidate.paths with its own
// staged files. Keep historical paths in the risk decision until the next Git diff
// establishes exactly which changes (including reversions) remain in the candidate.
export function candidatePaths(progress, repository) {
  const candidate = progress.repositories?.[repository]?.candidate;
  if (!candidate) return [];
  if (candidate.paths_base) return candidate.paths;
  const paths = new Set(candidate.paths || []);
  for (const event of progress.events || []) {
    if (event.data?.repository !== repository || !['repository.candidate_recorded', 'repository.candidate_prepared'].includes(event.type)) continue;
    for (const path of event.data.paths || []) paths.add(path);
  }
  return [...paths];
}

function candidateFiles(progress, repository, candidate) {
  if (candidate.baseCommit && Array.isArray(candidate.paths)) {
    const callers = candidate.compileOnly || progress.repositories[repository]?.candidate?.compile_only || {};
    return { paths: candidate.paths, paths_base: candidate.baseCommit, ...(Object.keys(callers).length && { compile_only: callers }) };
  }
  // A pending sync conflict has no new tree yet. Keep the last known
  // base and exact caller blobs until the resolution is committed.
  const previous = progress.repositories[repository]?.candidate;
  return {
    paths: [...new Set([...candidatePaths(progress, repository), ...candidate.staged])],
    ...(previous?.paths_base && { paths_base: previous.paths_base }),
    ...(previous?.compile_only && { compile_only: previous.compile_only }),
  };
}

export function recordRepositoryCandidate(file, repository, candidate, { expectedRevision = null } = {}) {
  const progress = readProgressV2(file);
  if (expectedRevision !== null && progress.revision !== expectedRevision) {
    throw new Error(`[cc-nexs] stale progress revision: expected ${expectedRevision}, found ${progress.revision}`);
  }
  assertCandidateMutationAllowed(progress);
  if (!progress.repositories[repository]) throw new Error(`[cc-nexs] repository is not assigned: ${repository}`);
  progress.repositories[repository].candidate = {
    commit: candidate.commit,
    ref: candidate.candidateRef,
    ...candidateFiles(progress, repository, candidate),
  };
  invalidateLeanCandidateEvidence(progress);
  const timestamp = new Date().toISOString();
  progress.revision += 1;
  progress.updated_at = timestamp;
  progress.events.push({
    id: randomUUID(), sequence: progress.revision, timestamp, type: 'repository.candidate_recorded', actor: 'git-custodian',
    data: { repository, ...progress.repositories[repository].candidate },
  });
  writeProgressV2(file, progress);
  return progress;
}

// Record candidate identity before the commit is created. The immutable Git ref
// is the commit authority; persisting the resulting SHA after a docs commit
// would modify progress.json again and leave that worktree permanently dirty.
export function recordRepositoryCandidatePrepared(file, repository, candidate, { expectedRevision = null, finalDocs = false } = {}) {
  const progress = readProgressV2(file);
  if (expectedRevision !== null && progress.revision !== expectedRevision) {
    throw new Error(`[cc-nexs] stale progress revision: expected ${expectedRevision}, found ${progress.revision}`);
  }
  assertCandidateMutationAllowed(progress);
  if (finalDocs && (progress.state !== 'COMPLETE' || progress.delivery?.base?.status !== 'succeeded')) {
    throw new Error('[cc-nexs] the final docs candidate requires COMPLETE after a succeeded base release');
  }
  if (!progress.repositories[repository]) throw new Error(`[cc-nexs] repository is not assigned: ${repository}`);
  progress.repositories[repository].candidate = {
    commit: null,
    ref: candidate.candidateRef,
    ...candidateFiles(progress, repository, candidate),
  };
  // The final docs candidate archives a released task; its code evidence and
  // release approval are the record being archived, not stale evidence.
  if (!finalDocs) invalidateLeanCandidateEvidence(progress);
  const timestamp = new Date().toISOString();
  progress.revision += 1;
  progress.updated_at = timestamp;
  progress.events.push({
    id: randomUUID(), sequence: progress.revision, timestamp, type: 'repository.candidate_prepared', actor: 'git-custodian',
    data: { repository, ref: candidate.candidateRef, paths: candidate.staged },
  });
  writeProgressV2(file, progress);
  return progress;
}

function invalidateLeanCandidateEvidence(progress) {
  progress.local_verification = {
    status: 'idle',
    context: null,
    candidate_fingerprint: null,
    attempts: progress.local_verification?.attempts || [],
  };
  progress.review = {
    status: 'idle',
    candidate_fingerprint: null,
    reviewed_commits: {},
    blocking_findings: [],
    closure_attempts: progress.review?.closure_attempts || 0,
    gateway_b_delta_attempts: progress.review?.gateway_b_delta_attempts || 0,
  };
  if (progress.delivery?.test) progress.delivery.test.status = 'idle';
  if (progress.gates?.release) progress.gates.release = { approved: false, binding: null };
}

const LEAN_SCOPE_RETURN_STATES = new Set(['LOCAL_VERIFY_FAILED', 'LOCAL_REVERIFY_FAILED', 'TEST_MERGE_CONFLICT', 'TEST_VERIFY_FAILED']);

const AMENDMENT_STATES = new Set([
  'PLAN_APPROVED', 'IMPLEMENTING', 'LOCAL_VERIFY_FAILED', 'LOCAL_REVERIFY_FAILED', 'REVIEW_FIXING',
  'TEST_MERGE_CONFLICT', 'TEST_VERIFY_FAILED', 'TEST_FIXING', 'GATEWAY_B_FIXING',
]);

// Paths needed to close an already-approved AC stay outside the Gateway A hash; a
// reviewed ledger entry extends them without replacing the human approval.
export function recordPlanAmendment(file, { acs, paths, reason, target = 'feature', independentReview = true, actor = 'orchestrator', expectedRevision = null }) {
  if (!['feature', 'test-integration'].includes(target)) throw new Error('[cc-nexs] amendment target must be feature or test-integration');
  if (typeof reason !== 'string' || !reason.trim()) throw new Error('[cc-nexs] amendment requires a reason');
  if (!Array.isArray(acs) || acs.length === 0) throw new Error('[cc-nexs] amendment requires at least one approved AC');
  if (!Array.isArray(paths) || paths.length === 0 || paths.some((item) => typeof item !== 'string' || !item.trim())) {
    throw new Error('[cc-nexs] amendment requires at least one path');
  }
  const unsafe = paths.find(item => /^(?:[^:]+:)?[\\/]/.test(item.trim()) || item.split(/[:\\/]/).includes('..'));
  if (unsafe) throw new Error(`[cc-nexs] amendment paths must stay inside the repository: ${unsafe}`);
  const progress = readProgressV2(file);
  if (expectedRevision !== null && progress.revision !== expectedRevision) {
    throw new Error(`[cc-nexs] stale progress revision: expected ${expectedRevision}, found ${progress.revision}`);
  }
  if (progress.mode !== 'lean') throw new Error('[cc-nexs] plan amendments apply to Lean only');
  if (!AMENDMENT_STATES.has(progress.state)) {
    throw new Error(`[cc-nexs] plan amendment requires ${[...AMENDMENT_STATES].join(', ')}, found ${progress.state}`);
  }
  progress.plan_amendments ||= { items: [] };
  const pending = unresolvedAmendment(progress);
  if (pending?.status === 'blocked') throw new Error(`[cc-nexs] amendment ${pending.id} is blocked; request a scope change`);
  if (pending) throw new Error(`[cc-nexs] amendment ${pending.id} is still waiting for its independent review`);
  const amendment = {
    id: `A-${progress.plan_amendments.items.length + 1}`,
    target,
    plan_sha256: progress.gates.plan.binding?.combined_sha256,
    acs: [...acs],
    paths: [...new Set(paths)],
    reason: reason.trim(),
    status: independentReview ? 'pending_review' : 'active',
    review: independentReview ? 'independent' : 'final-review',
    from_state: progress.state,
    requested_by: actor,
    requested_at: new Date().toISOString(),
  };
  progress.plan_amendments.items.push(amendment);
  appendMutationEvent(progress, { type: 'plan.amendment_requested', actor, data: amendment });
  writeProgressV2(file, progress);
  return { progress, amendment };
}

export function recordPlanAmendmentReview(file, { amendmentId, status, blockingFindings = [], actor = 'lean-plan-reviewer', expectedRevision = null }) {
  if (!['passed', 'blocked'].includes(status)) throw new Error(`[cc-nexs] invalid amendment review status: ${status}`);
  if (status === 'blocked' && blockingFindings.length === 0) throw new Error('[cc-nexs] a blocked amendment review requires at least one P0/P1 finding');
  if (status === 'passed' && blockingFindings.length > 0) throw new Error('[cc-nexs] a passing amendment review cannot contain blocking findings');
  if (blockingFindings.some((item) => typeof item !== 'string' || !/^P[01]\b/.test(item))) {
    throw new Error('[cc-nexs] blocking amendment findings must be P0/P1 strings');
  }
  const progress = readProgressV2(file);
  if (expectedRevision !== null && progress.revision !== expectedRevision) {
    throw new Error(`[cc-nexs] stale progress revision: expected ${expectedRevision}, found ${progress.revision}`);
  }
  const amendment = currentAmendments(progress).find((item) => item.id === amendmentId);
  if (!amendment) throw new Error(`[cc-nexs] plan amendment not found: ${amendmentId || '<missing>'}`);
  if (amendment.status !== 'pending_review') throw new Error(`[cc-nexs] amendment ${amendment.id} is already ${amendment.status}`);
  amendment.status = status === 'passed' ? 'active' : 'blocked';
  amendment.blocking_findings = blockingFindings;
  amendment.reviewed_at = new Date().toISOString();
  appendMutationEvent(progress, { type: 'plan.amendment_reviewed', actor, data: { id: amendment.id, status: amendment.status, blocking_findings: blockingFindings } });
  writeProgressV2(file, progress);
  return { progress, amendment };
}

export function recordReleaseChangeRequest(file, {
  kind,
  feedback,
  authorizationEvidence = null,
  affectedAcs = [],
  paths = [],
  actor = 'human',
  expectedRevision = null,
} = {}) {
  const allowedKinds = new Set(['evidence', 'implementation', 'scope']);
  if (!allowedKinds.has(kind)) throw new Error(`[cc-nexs] invalid Gateway B change kind: ${kind || '<missing>'}`);
  if (typeof feedback !== 'string' || !feedback.trim()) throw new Error('[cc-nexs] Gateway B feedback is required');
  if (!Array.isArray(affectedAcs) || affectedAcs.some((item) => typeof item !== 'string' || !item.trim())) {
    throw new Error('[cc-nexs] affected ACs must be non-empty strings');
  }
  if (!Array.isArray(paths) || paths.some((item) => typeof item !== 'string' || !item.trim())) {
    throw new Error('[cc-nexs] affected paths must be non-empty strings');
  }
  const progress = readProgressV2(file);
  if (!['lean', 'hotfix'].includes(progress.mode)) throw new Error(`[cc-nexs] release-gate changes require lean or hotfix mode, found ${progress.mode}`);
  const pendingState = progress.mode === 'hotfix' ? 'HOTFIX_RELEASE_PENDING_HUMAN' : 'RELEASE_PENDING_HUMAN';
  // A blocked Lean delivery may need a real decision outside the approved plan; scope is its route back to Gateway A.
  const fromExecution = progress.mode === 'lean' && (LEAN_SCOPE_RETURN_STATES.has(progress.state)
    || (AMENDMENT_STATES.has(progress.state) && unresolvedAmendment(progress)));
  if (fromExecution && kind === 'implementation') {
    throw new Error('[cc-nexs] repair a blocked delivery within the approved scope through its fix state such as TEST_FIXING; use amend-plan for extra paths under the same ACs, and --type scope only for a decision the approved plan does not cover');
  }
  if (fromExecution && kind === 'evidence') {
    throw new Error('[cc-nexs] record evidence for a blocked delivery with record-test-verification or verify-local');
  }
  // Manual acceptance normally waits for missing input on the same deployment.
  // Only a recorded user decision that the approved checks must change may
  // discard that deployment and reopen planning.
  const manualScope = progress.mode === 'lean' && progress.state === 'TEST_DEPLOYED_NEEDS_MANUAL_VERIFY' && kind === 'scope';
  if (manualScope && !authorizationEvidence?.trim()) {
    throw new Error('[cc-nexs] returning a deployed candidate from manual acceptance to planning requires --authorization-evidence with the user decision');
  }
  if (progress.state !== pendingState && !fromExecution && !manualScope) {
    const allowed = progress.mode === 'lean' ? `${pendingState} or ${[...LEAN_SCOPE_RETURN_STATES, 'TEST_DEPLOYED_NEEDS_MANUAL_VERIFY'].join('/')} (scope only)` : pendingState;
    throw new Error(`[cc-nexs] release-gate changes require ${allowed}, found ${progress.state}`);
  }
  const fromState = progress.state;
  if (progress.mode === 'hotfix' && kind === 'scope') {
    throw new Error('[cc-nexs] hotfix scope/contract feedback cannot expand the bound patch; initialize a new lean change');
  }
  if (expectedRevision !== null && progress.revision !== expectedRevision) {
    throw new Error(`[cc-nexs] stale progress revision: expected ${expectedRevision}, found ${progress.revision}`);
  }
  progress.change_requests ||= { current: null, items: [] };
  const timestamp = new Date().toISOString();
  if (progress.change_requests.current) {
    const previous = progress.change_requests.items.find((item) => item.id === progress.change_requests.current);
    if (previous && previous.status === 'open') {
      previous.status = 'addressed';
      previous.resolved_at = timestamp;
    }
  }
  const request = {
    id: `gateway-b-${progress.change_requests.items.length + 1}`,
    kind,
    feedback: feedback.trim(),
    affected_acs: [...affectedAcs],
    paths: [...paths],
    status: kind === 'evidence' ? 'recorded' : 'open',
    from_state: fromState,
    requested_by: actor,
    requested_at: timestamp,
    ...(authorizationEvidence?.trim() && { authorization_evidence: authorizationEvidence.trim() }),
  };
  progress.change_requests.items.push(request);
  progress.change_requests.current = kind === 'evidence' ? null : request.id;

  if (kind === 'implementation') {
    invalidateLeanCandidateEvidence(progress);
    requireDelivery(progress).test.status = 'idle';
    progress.state = progress.mode === 'hotfix' ? 'HOTFIX_CHANGE_REQUESTED' : 'GATEWAY_B_CHANGE_REQUESTED';
  } else if (kind === 'scope') {
    invalidateLeanCandidateEvidence(progress);
    progress.review_baseline = null;
    progress.counters.fix_per_bug = {};
    retireAcceptance(progress, 'scope change requested');
    for (const item of currentAmendments(progress)) item.superseded_at = timestamp;
    for (const assignment of Object.values(progress.repositories)) {
      if (assignment?.candidate) delete assignment.candidate.compile_only;
    }
    progress.gates.plan = { approved: false, binding: null, invalidated_at: timestamp, reason: request.id };
    progress.plan_review = null;
    progress.state = 'SCOPE_CHANGE_REQUESTED';
  }

  progress.revision += 1;
  progress.updated_at = timestamp;
  progress.events.push({
    id: randomUUID(),
    sequence: progress.revision,
    timestamp,
    type: `gate.release.change_requested.${kind}`,
    actor,
    from: fromState,
    to: progress.state,
    data: request,
  });
  writeProgressV2(file, progress);
  return { progress, request };
}

export function recordLocalVerification(file, {
  source,
  status,
  context = null,
  evidence = [],
  contractFingerprint = null,
  actor = 'local-verifier',
  expectedRevision = null,
} = {}) {
  if (!source || Object.keys(source).length === 0) throw new Error('[cc-nexs] local verification source is required');
  const progress = readProgressV2(file);
  const allowedStatuses = ['lean', 'hotfix'].includes(progress.mode)
    ? ['passed', 'failed', 'deferred_to_test']
    : ['passed', 'failed'];
  if (!allowedStatuses.includes(status)) throw new Error(`[cc-nexs] invalid local verification status: ${status}`);
  validateLocalEvidence(status, evidence, { allowTestDefer: ['lean', 'hotfix'].includes(progress.mode) });
  if (expectedRevision !== null && progress.revision !== expectedRevision) {
    throw new Error(`[cc-nexs] stale progress revision: expected ${expectedRevision}, found ${progress.revision}`);
  }
  const fingerprint = candidateFingerprint(source);
  const allowedContexts = new Set([null, 'implementation', 'review', 'test', 'gateway_b', 'hotfix_fix']);
  if (!allowedContexts.has(context)) throw new Error(`[cc-nexs] invalid local verification context: ${context}`);
  const attempt = {
    id: `local-verify-${(progress.local_verification?.attempts?.length || 0) + 1}`,
    status,
    context,
    fingerprint,
    contract_fingerprint: contractFingerprint,
    source,
    evidence,
    completed_at: new Date().toISOString(),
  };
  progress.local_verification ||= { status: 'idle', context: null, candidate_fingerprint: null, attempts: [] };
  progress.local_verification.status = status;
  progress.local_verification.context = context;
  progress.local_verification.candidate_fingerprint = fingerprint;
  progress.local_verification.attempts.push(attempt);
  if (status === 'failed') {
    progress.review = {
      status: 'idle',
      candidate_fingerprint: null,
      reviewed_commits: {},
      blocking_findings: [],
      closure_attempts: progress.review?.closure_attempts || 0,
      gateway_b_delta_attempts: progress.review?.gateway_b_delta_attempts || 0,
    };
  }
  appendMutationEvent(progress, { type: `local_verification.${status}`, actor, data: attempt });
  if (status === 'deferred_to_test' && progress.mode === 'lean') reopenDeferredAcceptance(progress, fingerprint);
  writeProgressV2(file, progress);
  return progress;
}

// Local evidence can be updated while waiting for approval. Preserve the
// deployment and completed checks, but revoke approval for any new gap.
function reopenDeferredAcceptance(progress, fingerprint) {
  const test = progress.delivery?.test;
  const latest = test?.attempts.at(-1);
  if (latest?.status !== 'verified' || latest.invalidated_at || !latest.verification) return;
  const missing = deferredChecksForAttempt(progress, { fingerprint }).filter(row =>
    !latest.verification.coverage?.tested?.includes(row.check));
  if (!missing.length) return;
  progress.gates.release = { approved: false, binding: null };
  progress.base_sync = null;
  const from = progress.state;
  if (latest.fingerprint === fingerprint && latest.verification.scope_sha256 === verificationScopeHash(progress)) {
    latest.supplement = latest.verification;
    latest.verification = null;
    latest.status = test.status = 'succeeded';
    if (from === 'RELEASE_PENDING_HUMAN') progress.state = 'TEST_VERIFYING';
  } else if (from === 'RELEASE_PENDING_HUMAN') {
    // A carried sync that now needs a new environment check must deploy
    // its own tree. Do not claim it was the earlier deployment.
    progress.state = 'LOCAL_VERIFYING';
    test.status = 'idle';
  }
  if (from !== progress.state) appendMutationEvent(progress, {
    type: 'delivery.test.verification_reopened', actor: 'local-evidence-controller',
    data: { from, to: progress.state, checks: missing.map(row => row.check) },
  });
}

export function recordHotfixBoundaryEvidence(file, {
  source,
  boundary,
  actor = 'hotfix-boundary-controller',
  expectedRevision = null,
} = {}) {
  if (!source || Object.keys(source).length === 0) throw new Error('[cc-nexs] P3 boundary source is required');
  if (boundary?.files !== 1 || !Number.isInteger(boundary?.lines) || boundary.lines < 0 || boundary.lines > 20) {
    throw new Error('[cc-nexs] invalid P3 boundary evidence');
  }
  const progress = readProgressV2(file);
  if (progress.mode !== 'hotfix' || progress.hotfix?.severity !== 'P3') {
    throw new Error('[cc-nexs] P3 boundary evidence requires a P3 hotfix');
  }
  if (expectedRevision !== null && progress.revision !== expectedRevision) {
    throw new Error(`[cc-nexs] stale progress revision: expected ${expectedRevision}, found ${progress.revision}`);
  }
  const fingerprint = candidateFingerprint(source);
  const attempt = progress.local_verification?.attempts?.findLast((item) => item.status === 'passed' && item.fingerprint === fingerprint);
  if (progress.local_verification?.status !== 'passed' || progress.local_verification.candidate_fingerprint !== fingerprint || !attempt) {
    throw new Error('[cc-nexs] P3 boundary evidence requires passed local verification for the exact candidate');
  }
  const evidence = { type: 'p3_boundary', ...boundary, recorded_at: new Date().toISOString() };
  attempt.evidence = [...(attempt.evidence || []).filter((item) => item?.type !== 'p3_boundary'), evidence];
  appendMutationEvent(progress, { type: 'hotfix.p3_boundary_passed', actor, data: { fingerprint, boundary } });
  writeProgressV2(file, progress);
  return progress;
}

// Gateway A requires a review disposition bound to the exact plan hash being approved.
// Only a blocked first round returns to the Planner; every later result goes to Gateway A,
// so a plan edited at the gate can be re-reviewed without reopening the revision loop.
export function recordPlanReview(file, {
  planSha256,
  reviewScopeSha256 = null,
  carried = false,
  status,
  blockingFindings = [],
  reason = null,
  actor = 'lean-plan-reviewer',
  expectedRevision = null,
} = {}) {
  if (!['passed', 'blocked', 'skipped'].includes(status)) throw new Error(`[cc-nexs] invalid plan review status: ${status}`);
  if (status === 'skipped' && (typeof reason !== 'string' || !reason.trim() || blockingFindings.length > 0)) {
    throw new Error('[cc-nexs] a skipped plan review requires a reason and no findings');
  }
  if (!/^[a-f0-9]{64}$/.test(planSha256 || '')) throw new Error('[cc-nexs] plan review requires the current plan hash');
  if (!Array.isArray(blockingFindings) || blockingFindings.some((item) => typeof item !== 'string' || !/^P[01]\b/.test(item))) {
    throw new Error('[cc-nexs] blocking plan review findings must be P0/P1 strings');
  }
  if (status === 'blocked' && blockingFindings.length === 0) throw new Error('[cc-nexs] a blocked plan review requires at least one P0/P1 finding');
  if (status === 'passed' && blockingFindings.length > 0) throw new Error('[cc-nexs] a passing plan review cannot contain blocking findings');
  const progress = readProgressV2(file);
  if (expectedRevision !== null && progress.revision !== expectedRevision) {
    throw new Error(`[cc-nexs] stale progress revision: expected ${expectedRevision}, found ${progress.revision}`);
  }
  if (progress.mode !== 'lean') throw new Error('[cc-nexs] plan review applies to Lean only');
  if (!['PLANNING', 'PLAN_REVIEWING', 'PARSE_PLAN_REVIEW', 'PLAN_PENDING_HUMAN'].includes(progress.state)) {
    throw new Error(`[cc-nexs] plan review requires PLANNING, PLAN_REVIEWING, or PLAN_PENDING_HUMAN, found ${progress.state}`);
  }
  if (status === 'skipped' && progress.plan_review?.status === 'blocked') {
    throw new Error('[cc-nexs] resolve the blocking plan review before skipping a later round');
  }
  const rounds = (progress.plan_review?.rounds || 0) + (status === 'skipped' ? 0 : 1);
  const from = progress.state;
  const to = status === 'blocked' && rounds === 1 ? 'PLAN_REVIEW_BLOCKED' : 'PLAN_PENDING_HUMAN';
  progress.plan_review = {
    status, plan_sha256: planSha256, rounds, blocking_findings: blockingFindings, ...(reason && { reason }),
    ...(reviewScopeSha256 && { review_scope_sha256: reviewScopeSha256 }), ...(carried && { carried: true }),
    reviewed_at: new Date().toISOString(),
  };
  progress.state = to;
  appendMutationEvent(progress, { type: 'plan.reviewed', actor, data: { status, plan_sha256: planSha256, rounds, blocking_findings: blockingFindings, ...(reason && { reason }), ...(carried && { carried: true }), from, to } });
  writeProgressV2(file, progress);
  return progress;
}

function reviewReproduction({ finding, merged_reports }, source) {
  const { id, severity, evidence, location } = finding;
  const repositories = Object.keys(source);
  const repository = repositories.find(repo => location.startsWith(`${repo}/`) || location.startsWith(`${repo}:`))
    || (repositories.length === 1 ? repositories[0] : null);
  return {
    id, summary: `${severity}: ${id}`, repository, location,
    command: !merged_reports && evidence.kind === 'run' ? evidence.command.trim() : null,
  };
}

export function recordConsolidatedReview(file, {
  source,
  status,
  blockingFindings = [],
  findings = null,
  closure = false,
  gatewayBDelta = false,
  actor = 'lean-reviewer',
  expectedRevision = null,
} = {}) {
  if (closure && gatewayBDelta) throw new Error('[cc-nexs] Review cannot be both closure and Gateway B delta');
  if (!['passed', 'blocked'].includes(status)) throw new Error(`[cc-nexs] invalid review status: ${status}`);
  if (!source || Object.keys(source).length === 0) throw new Error('[cc-nexs] review source is required');
  if (!Array.isArray(blockingFindings) || blockingFindings.some((item) => typeof item !== 'string' || !/^P[01]\b/.test(item))) {
    throw new Error('[cc-nexs] blocking Review findings must be P0/P1 strings');
  }
  if (status === 'blocked' && blockingFindings.length === 0) {
    throw new Error('[cc-nexs] a blocked Review requires at least one P0/P1 finding');
  }
  if (status === 'passed' && blockingFindings.length > 0) {
    throw new Error('[cc-nexs] a passing Review cannot contain blocking findings');
  }
  const progress = readProgressV2(file);
  if (expectedRevision !== null && progress.revision !== expectedRevision) {
    throw new Error(`[cc-nexs] stale progress revision: expected ${expectedRevision}, found ${progress.revision}`);
  }
  if (progress.mode === 'lean' && (closure || gatewayBDelta)
      && (!progress.review_baseline?.fingerprint || !progress.review_baseline.plan_binding
        || progress.review_baseline.plan_binding !== progress.gates.plan?.binding?.combined_sha256)) {
    throw new Error('[cc-nexs] no reviewed baseline for this plan; a delta cannot replace the consolidated Review');
  }
  const fingerprint = candidateFingerprint(source);
  if (!isLocalVerificationReadyStatus(progress.local_verification?.status)
    || progress.local_verification.candidate_fingerprint !== fingerprint) {
    throw new Error('[cc-nexs] consolidated review requires local verification for the same candidate');
  }
  assertRecordedLocalVerification(progress, { source, fingerprint });
  progress.review = {
    status,
    candidate_fingerprint: fingerprint,
    reviewed_commits: source,
    blocking_findings: blockingFindings,
    closure_attempts: (progress.review?.closure_attempts || 0) + (closure ? 1 : 0),
    gateway_b_delta_attempts: (progress.review?.gateway_b_delta_attempts || 0) + (gatewayBDelta ? 1 : 0),
    ...(findings ? { findings: findings.classified, finding_counts: findings.counts, reviewers: findings.reviewers } : {}),
    reviewed_at: new Date().toISOString(),
  };
  // The baseline outlives candidate changes so a later repair can carry this Review
  // (review-carry.mjs); a new Gateway A approval no longer matches its plan binding.
  progress.review_baseline = {
    status,
    round: gatewayBDelta ? 'gateway-b-delta' : closure ? 'closure' : 'consolidated',
    fingerprint,
    source: { ...source },
    blocking: findings
      ? findings.classified.filter((item) => item.class === 'blocking').map(item => reviewReproduction(item, source))
      : blockingFindings.map((summary) => ({ id: null, summary })),
    plan_binding: progress.gates?.plan?.binding?.combined_sha256 || null,
    recorded_at: progress.review.reviewed_at,
  };
  appendMutationEvent(progress, {
    type: gatewayBDelta
      ? `review.gateway_b_delta_${status}`
      : closure ? `review.closure_${status}` : `review.consolidated_${status}`,
    actor,
    data: { fingerprint, source, blocking_findings: blockingFindings, ...(findings ? { finding_counts: findings.counts, reviewers: findings.reviewers } : {}) },
  });
  writeProgressV2(file, progress);
  return progress;
}

// The carry review-carry.mjs computed for the candidate that just passed local verification.
export function recordReviewCarry(file, carry) {
  const progress = readProgressV2(file);
  if (!carry || progress.local_verification?.candidate_fingerprint !== carry.to_fingerprint) return progress;
  progress.review = { ...progress.review, carry };
  appendMutationEvent(progress, {
    type: 'review.carry_computed',
    actor: 'local-evidence-controller',
    data: {
      from_fingerprint: carry.from_fingerprint,
      to_fingerprint: carry.to_fingerprint,
      carried: carry.sensitive_paths.length === 0 && carry.unresolved_findings.length === 0,
      sensitive_paths: carry.sensitive_paths,
      unresolved_findings: carry.unresolved_findings,
      changed_paths: carry.changed_paths.length,
    },
  });
  writeProgressV2(file, progress);
  return progress;
}

export function beginBaseRelease(file, { source, actor = 'base-release-controller', expectedRevision = null } = {}) {
  if (!source || Object.keys(source).length === 0) throw new Error('[cc-nexs] base release source is required');
  const progress = readProgressV2(file);
  if (expectedRevision !== null && progress.revision !== expectedRevision) {
    throw new Error(`[cc-nexs] stale progress revision: expected ${expectedRevision}, found ${progress.revision}`);
  }
  const delivery = requireDelivery(progress);
  const previous = delivery.base.attempts.at(-1);
  if (previous?.status === 'running' && previous.fingerprint === candidateFingerprint(source)) return previous;
  const attempt = {
    id: `base-release-${delivery.base.attempts.length + 1}`,
    status: 'running',
    fingerprint: candidateFingerprint(source),
    source,
    integrations: {},
    started_at: new Date().toISOString(),
    completed_at: null,
  };
  delivery.base.attempts.push(attempt);
  delivery.base.status = 'running';
  appendMutationEvent(progress, { type: 'delivery.base.started', actor, data: attempt });
  writeProgressV2(file, progress);
  return attempt;
}

export function recordBaseIntegration(file, { attemptId, repository, integration, actor = 'git-custodian' } = {}) {
  const progress = readProgressV2(file);
  const attempt = requireDelivery(progress).base.attempts.find((item) => item.id === attemptId);
  if (!attempt) throw new Error(`[cc-nexs] unknown base release attempt: ${attemptId}`);
  attempt.integrations[repository] = integration;
  appendMutationEvent(progress, { type: 'delivery.base.repository_integrated', actor, data: { attempt: attemptId, repository, ...integration } });
  writeProgressV2(file, progress);
  return progress;
}

// Work that reached its bases outside the controller, proven by reconcile, is
// recorded as its own succeeded base attempt so the ledger says how it landed.
export function recordReconciledBase(file, { repositories, actor = 'orchestrator' } = {}) {
  if (!Array.isArray(repositories) || repositories.length === 0) throw new Error('[cc-nexs] reconciled base release requires proven repositories');
  const progress = readProgressV2(file);
  const delivery = requireDelivery(progress);
  const timestamp = new Date().toISOString();
  const attempt = {
    id: `base-release-${delivery.base.attempts.length + 1}`,
    status: 'succeeded',
    reconciled: true,
    fingerprint: null,
    source: Object.fromEntries(repositories.map((item) => [item.repository, item.head])),
    integrations: Object.fromEntries(repositories.map((item) => [item.repository, {
      source_commit: item.head, target_branch: item.baseBranch, merge_relation: item.relation,
    }])),
    started_at: timestamp,
    completed_at: timestamp,
  };
  delivery.base.attempts.push(attempt);
  delivery.base.status = 'succeeded';
  appendMutationEvent(progress, { type: 'delivery.base.reconciled', actor, data: attempt });
  writeProgressV2(file, progress);
  return progress;
}

export function completeBaseRelease(file, { attemptId, status, reason = '', actor = 'base-release-controller' } = {}) {
  if (!['succeeded', 'failed'].includes(status)) throw new Error(`[cc-nexs] invalid base release status: ${status}`);
  const progress = readProgressV2(file);
  const delivery = requireDelivery(progress);
  const attempt = delivery.base.attempts.find((item) => item.id === attemptId);
  if (!attempt) throw new Error(`[cc-nexs] unknown base release attempt: ${attemptId}`);
  attempt.status = status;
  attempt.reason = reason;
  attempt.completed_at = new Date().toISOString();
  delivery.base.status = status;
  appendMutationEvent(progress, { type: `delivery.base.${status}`, actor, data: { attempt: attemptId, reason } });
  writeProgressV2(file, progress);
  return progress;
}

export { candidateFingerprint };

export function isLocalVerificationReadyStatus(status) {
  return status === 'passed' || status === 'deferred_to_test';
}

export function deferredChecksForAttempt(progress, releaseAttempt) {
  const fingerprint = releaseAttempt?.fingerprint;
  if (!fingerprint) return [];
  const localAttempt = progress.local_verification?.attempts?.findLast(item => item.fingerprint === fingerprint);
  if (localAttempt?.status !== 'deferred_to_test') return [];
  return (localAttempt.evidence || []).filter(item => item?.result === 'deferred_to_test')
    .map(item => ({ ...item, check: item.check.trim() }));
}

export function assertDeferredChecksClosed(progress, releaseAttempt, evidence) {
  const deferred = deferredChecksForAttempt(progress, releaseAttempt);
  if (deferred.length === 0) return;
  const decisions = verificationDecisions(evidence || []);
  const missing = deferred
    .map((item) => item.check)
    .filter((check) => !decisions.some((item) => (
      item
      && typeof item === 'object'
      && item.check === check
      && ((item.result === 'passed' && hasPositiveProof(item))
        || (item.result === 'waived' && typeof item.authorization_evidence === 'string' && item.authorization_evidence.trim()))
    )));
  if (missing.length > 0) {
    throw new Error(`[cc-nexs] test verification evidence must close deferred checks: ${missing.join(', ')}`);
  }
}

function hasPositiveProof(item) {
  return ['proof', 'evidence', 'details', 'artifact', 'url']
    .some((field) => typeof item[field] === 'string' && item[field].trim());
}

export function progressJsonForMarkdown(markdownPath) {
  return join(dirname(markdownPath), 'progress.json');
}

export function hasProgressV2(markdownPath) {
  return existsSync(progressJsonForMarkdown(markdownPath));
}
