import { validateTestTarget } from './test-target.mjs';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { hostname } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';

import { resolveCliCommand } from './cli-command.mjs';
import { loadWorkspaceConfig } from './config-loader.mjs';
import { configuredPluginRoot } from './config-root.mjs';
import { jsonValuesEqual } from './canonical-json.mjs';
import { reviewRequirement, reviewSatisfied } from './review-policy.mjs';
import { assertLocalCandidateWorktree, loadCandidateConfig } from './candidate-context.mjs';
import { assertLeanPaths } from './plan-paths.mjs';
import { releaseScope } from './release-scope.mjs';
import { assertCandidateExcludesTestHistory, integrateCandidateToTest, removeIntegrationWorktree, resolveCandidateCommit, resolveDeployedRevision, targetForeignCommits } from './git-custodian.mjs';
import { approvedPlanDeliveryContract } from './plan-contract.mjs';
import { assertRecordedLocalVerification, extractLocalVerificationChecks } from './local-evidence.mjs';
import {
  acquireProgressLease,
  beginTestRelease,
  assertTestAttemptNotInvalidated,
  completeTestRelease,
  readProgressV2,
  appendProgressEvent,
  recordTestIntegration,
  reopenTestRelease,
  writeProgressV2,
} from './progress-v2.mjs';
import { resolveFeatureProgress } from './approval-command.mjs';
import { TEST_RELEASE_IN_FLIGHT } from './state-machine.mjs';
import { assertRuntimeCompatible, runtimeIdentity } from './runtime-identity.mjs';

const DRIVER_STATUSES = new Set(['awaiting_receipt', 'pending', 'succeeded', 'failed', 'configuration_blocked', 'deployed_needs_manual_verification']);

export function preflightTestRelease({
  cwd = process.cwd(),
  featureId,
  progressPath = null,
  manual = false,
  hotfix = false,
  retry = false,
  resume = false,
  verification = false,
} = {}) {
  if (!featureId) throw new Error('feature id is required');
  const progressFile = resolveFeatureProgress({ cwd, featureId, progressPath });
  const workspaceRoot = findWorkspaceRoot(cwd, progressFile);
  const workspace = loadWorkspaceConfig({ projectRoot: workspaceRoot });
  if (!workspace) throw new Error('[cc-nexs] workspace config is required for automatic test release');
  const config = loadCandidateConfig(workspaceRoot);
  const progress = readProgressV2(progressFile);
  assertRuntimeCompatible(progress, runtimeIdentity(configuredPluginRoot()));
  const planDelivery = progress.mode === 'lean'
    ? approvedPlanDeliveryContract(progress, dirname(progressFile))
    : { version: 0, lane: 'standard', repositories: {} };
  const featureConfig = readFeatureConfig(progressFile);
  rejectPlaintextCredentials({ project: config.project, overlay: config.overlay, feature: featureConfig });
  if (!verification) {
    const configuredOverride = config.project?.workflow?.test_release?.policy
      ?? config.overlay?.workflow?.test_release?.policy;
    const policy = resolveTestReleasePolicy({
      progress,
      featureConfig,
      configured: config.mergedWorkflow?.test_release?.policy,
      configuredOverride,
      manual,
    });
    if (policy !== 'auto_if_ready') throw new Error(`[cc-nexs] automatic test release is ${policy}`);
  }
  if (hotfix) {
    if (progress.mode !== 'hotfix') throw new Error(`[cc-nexs] --hotfix requires mode hotfix, found ${progress.mode}`);
    const allowedStates = verification
      ? ['HOTFIX_TEST_RELEASE', 'HOTFIX_TEST_VERIFYING', 'PARSE_HOTFIX_TEST', 'HOTFIX_TEST_DEPLOYED_NEEDS_MANUAL_VERIFY']
      : retry ? ['HOTFIX_TEST_RELEASE', 'HOTFIX_TEST_RELEASE_BLOCKED', 'HOTFIX_TEST_MERGE_CONFLICT'] : ['HOTFIX_TEST_RELEASE'];
    if (!allowedStates.includes(progress.state)) {
      throw new Error(`[cc-nexs] hotfix test release requires HOTFIX_TEST_RELEASE readiness, found ${progress.state}`);
    }
  } else if (progress.mode === 'hotfix') {
    throw new Error('[cc-nexs] hotfix test release requires the explicit --hotfix control');
  } else if (!(verification
    ? ['TEST_RELEASE', 'TEST_VERIFYING', 'PARSE_TEST_VERIFY', 'TEST', 'REGRESSION', 'FINAL_QA', 'TEST_DEPLOYED_NEEDS_MANUAL_VERIFY'].includes(progress.state)
    : (retry ? ['TEST_RELEASE', 'TEST_RELEASE_BLOCKED', 'TEST_MERGE_CONFLICT'] : ['TEST_RELEASE']).includes(progress.state))) {
    throw new Error(`[cc-nexs] test release requires TEST_RELEASE readiness, found ${progress.state}`);
  }

  const workspaceById = new Map(workspace.repositories.map((repo) => [repo.id, repo]));
  const docsRepositories = new Set(workspace.repositories
    .filter((repo) => repo.docs === true || repo.id === workspace.docs_repository)
    .map((repo) => repo.id));
  const assignedRepositoryIds = Object.entries(progress.repositories || {})
    .filter(([, assignment]) => assignment && (assignment.branch || assignment.worktree || assignment.candidate))
    .map(([id]) => id);
  for (const id of assignedRepositoryIds) {
    if (!workspaceById.has(id)) throw new Error(`[cc-nexs] assigned repository is missing from workspace config: ${id}`);
  }

  const repositories = assignedRepositoryIds
    .filter((id) => !docsRepositories.has(id))
    .map((id) => {
      const configuredRepo = workspaceById.get(id);
      const repo = progress.delivery.test.target
        ? { ...configuredRepo, test_branch: progress.delivery.test.target.branches[id] } : configuredRepo;
      const assignment = progress.repositories[id];
      if (!assignment?.candidate?.ref) {
        throw new Error(`[cc-nexs] assigned repository ${repo.id} is missing a candidate ref`);
      }
      const sourceCommit = resolveCandidateCommit({ repo: repo.absolute_path, candidateRef: assignment.candidate.ref });
      const requestedDelivery = progress.mode === 'lean'
        ? planDelivery.repositories[repo.id] || (planDelivery.version === 0 ? 'deploy' : null)
        : 'deploy';
      if (!requestedDelivery) {
        throw new Error(`[cc-nexs] approved plan is missing test_delivery.${repo.id}: deploy|local`);
      }
      if (requestedDelivery === 'deploy' && !repo.test_branch) {
        throw new Error(`[cc-nexs] repository ${repo.id} is marked deploy but has no test_branch; set test_delivery.${repo.id}: local in the approved plan only when it will run locally`);
      }
      const approvedTestTarget = requestedDelivery === 'deploy' && planDelivery.version >= 2
        ? (progress.delivery.test.target?.branches[repo.id] || planDelivery.targets[repo.id])
        : repo.test_branch;
      if (requestedDelivery === 'deploy' && planDelivery.version >= 2) {
        if (typeof approvedTestTarget !== 'string' || !approvedTestTarget.trim()) {
          throw new Error(`[cc-nexs] Gateway A test target binding is missing for ${repo.id}; re-run approve-plan to bind the deploy target`);
        }
        if (repo.test_branch !== approvedTestTarget) {
          throw new Error(`[cc-nexs] workspace test branch changed after Gateway A for ${repo.id}: approved ${approvedTestTarget}, current ${repo.test_branch}`);
        }
      }
      const worktree = assignment.worktree ? resolve(workspaceRoot, assignment.worktree) : null;
      if (requestedDelivery === 'local') assertLocalCandidateWorktree({
        repository: repo.id,
        worktree,
        branch: assignment.branch,
        sourceCommit,
      });
      return {
        id: repo.id,
        repo: repo.absolute_path,
        candidateRef: assignment.candidate.ref,
        sourceCommit,
        delivery: requestedDelivery === 'local' ? 'local' : 'test_branch',
        targetBranch: requestedDelivery === 'local' ? null : approvedTestTarget,
        worktree,
        releaseOrder: repo.release_order,
        baseBranch: configuredRepo.base_branch,
        keepTarget: configuredRepo.test_keep_target || [],
        testBranches: [configuredRepo.test_branch, repo.test_branch],
        dedicatedTarget: requestedDelivery !== 'local' && Boolean(progress.delivery.test.target?.branches?.[repo.id])
          && approvedTestTarget !== configuredRepo.test_branch,
      };
    })
    .sort((left, right) => left.releaseOrder - right.releaseOrder || left.id.localeCompare(right.id));
  if (repositories.length === 0) throw new Error('[cc-nexs] no code repository candidate is ready for test release');
  const deployRepositories = repositories.filter((repository) => repository.delivery === 'test_branch');
  const localRepositories = repositories.filter((repository) => repository.delivery === 'local');
  if (deployRepositories.length === 0) {
    throw new Error('[cc-nexs] automatic test release requires at least one candidate repository with test_branch');
  }
  if (progress.mode === 'lean' && planDelivery.version >= 2) {
    const expectedTargets = deployRepositories.map((repository) => repository.id).sort();
    const boundTargets = Object.keys(planDelivery.targets || {}).sort();
    if (JSON.stringify(boundTargets) !== JSON.stringify(expectedTargets)) {
      throw new Error('[cc-nexs] Gateway A test target repository set no longer matches the approved deploy topology');
    }
  }
  const source = Object.fromEntries(repositories.map((repo) => [repo.id, repo.sourceCommit]));
  // Older controllers could record a local failure while CI was still deploying,
  // clearing the Review. Only collect that attempt's receipt. The failure stays
  // authoritative and next sends the candidate to repair once CI finishes.
  const latest = progress.delivery.test.attempts.at(-1);
  const local = progress.local_verification;
  const receiptOnly = resume && !verification && progress.state === 'TEST_RELEASE'
    && local?.status === 'failed' && local.candidate_fingerprint === releaseFingerprint(source)
    && local.attempts?.at(-1)?.status === 'failed' && local.attempts.at(-1).fingerprint === local.candidate_fingerprint
    && WAITING_STATUSES.has(latest?.status) && latest.status === progress.delivery.test.status
    && latest.fingerprint === local.candidate_fingerprint && jsonValuesEqual(latest.source, source);
  if (['lean', 'hotfix'].includes(progress.mode)) {
    const scope = releaseScope(progress, progressFile);
    for (const item of repositories) assertLeanPaths(progress, scope, item.id, item.repo, item.sourceCommit);
    if (!receiptOnly) {
      const localChecks = extractLocalVerificationChecks(scope);
      assertRecordedLocalVerification(progress, { source, fingerprint: releaseFingerprint(source), expectedChecks: localChecks });
      if (hotfix) assertHotfixReleaseEvidence(progress, source, config.mergedReview);
      else assertLeanReleaseEvidence(progress, source, config.mergedReview);
    }
  }

  const release = { ...config.mergedRelease?.test, ...progress.delivery.test.target };
  if (progress.delivery.test.target) validateTestTarget(progress.delivery.test.target, workspace.repositories, deployRepositories.map(repo => repo.id));
  if (!progress.delivery.test.target && (release.environment || 'test').toLowerCase() !== 'test') {
    throw new Error('[cc-nexs] automatic release environment must be test');
  }
  rejectProductionVerificationUrls(release);
  const driver = normalizeDriver(release.driver, workspaceRoot);
  if (!verification && !driver) throw new Error('[cc-nexs] release.test.driver is required for auto_if_ready');
  if (!verification) {
    for (const repository of repositories) {
      assertCandidateExcludesTestHistory({ repo: repository.repo, sourceCommit: repository.sourceCommit, baseBranch: repository.baseBranch, testBranches: repository.testBranches });
    }
  }

  return {
    progressFile,
    workspaceRoot,
    workspace,
    progress,
    release,
    driver,
    repositories,
    deployRepositories,
    localRepositories,
    source,
  };
}

// A required Review comes before test, so it gates a test release together with local verification.
function assertLeanReleaseEvidence(progress, source, review) {
  const fingerprint = releaseFingerprint(source);
  if (!['passed', 'deferred_to_test'].includes(progress.local_verification?.status)
    || progress.local_verification.candidate_fingerprint !== fingerprint) {
    throw new Error('[cc-nexs] Lean test release requires passed or test-deferred local verification for the exact candidate');
  }
  const requirement = reviewRequirement(progress, review);
  if (!reviewSatisfied(progress, fingerprint, requirement)) {
    throw new Error(`[cc-nexs] Lean test release requires a passing Review for the exact candidate (${requirement.reasons.join('; ')})`);
  }
}

function assertHotfixReleaseEvidence(progress, source, review) {
  const fingerprint = createHash('sha256').update(JSON.stringify(Object.fromEntries(Object.entries(source).sort(([a], [b]) => a.localeCompare(b))))).digest('hex');
  if (!['passed', 'deferred_to_test'].includes(progress.local_verification?.status) || progress.local_verification.candidate_fingerprint !== fingerprint) {
    throw new Error('[cc-nexs] hotfix test release requires local verification for the exact candidate');
  }
  const requirement = reviewRequirement(progress, review);
  if (!reviewSatisfied(progress, fingerprint, requirement)) {
    throw new Error(`[cc-nexs] hotfix test release requires one passing Review for the exact candidate (${requirement.reasons.join('; ')})`);
  }
}

const WAITING_STATUSES = new Set(['deploying', 'awaiting_receipt']);
const POLL_SECONDS = [30, 60, 120];

function sleepSync(ms) {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Waiting for CI is not a stop: resume the same attempt with backoff until it leaves
// deploying/awaiting_receipt or the wait budget ends (kept under a host tool timeout),
// so one command call replaces a human "continue".
export function waitForTestRelease({ waitMinutes = 8, sleep = sleepSync, ...options } = {}) {
  const deadline = Date.now() + waitMinutes * 60000;
  for (let polls = 1; ; polls += 1) {
    const result = runTestRelease({ ...options, resume: true });
    const waiting = WAITING_STATUSES.has(result.attempt?.status);
    if (!waiting || Date.now() >= deadline) return { ...result, waited: { polls, still_waiting: waiting } };
    sleep(Math.min(POLL_SECONDS[Math.min(polls, POLL_SECONDS.length) - 1] * 1000, Math.max(0, deadline - Date.now())));
  }
}

export function runTestRelease({
  cwd = process.cwd(),
  featureId,
  progressPath = null,
  retry = false,
  dryRun = false,
  hotfix = false,
  resume = false,
  capabilityAttested: _capabilityAttested = false,
} = {}) {
  const options = { cwd, featureId, progressPath, hotfix, retry: retry || resume, resume };
  let context = preflightTestRelease(options);
  if (dryRun) return { kind: 'test-release', dryRun: true, ...summary(context) };

  const releaseLock = acquireTestReleaseLock(context.progressFile, { allowStaleRecovery: retry || resume });
  try {
    context = preflightTestRelease(options);
    const blockedState = hotfix ? 'HOTFIX_TEST_RELEASE_BLOCKED' : 'TEST_RELEASE_BLOCKED';
    if ((retry || resume) && context.progress.state === blockedState) {
      reopenTestRelease(context.progressFile, { expectedRevision: context.progress.revision });
      context = preflightTestRelease({ cwd, featureId, progressPath, hotfix });
    }
    const latest = context.progress.delivery.test.attempts.at(-1);
    // An invalidated or superseded conflict no longer describes the current candidate.
    if (latest?.status === 'merge_conflict' && latest.invalidated_at == null && latest.fingerprint === releaseFingerprint(context.source)) {
      if (resume && context.progress.state === (hotfix ? 'HOTFIX_TEST_RELEASE' : 'TEST_RELEASE')) {
        const conflict = Object.entries(latest.integrations).find(([, entry]) => entry.status === 'conflicts');
        if (conflict) return finishIntegrationConflict(context, latest, ...conflict);
      }
      throw new Error('[cc-nexs] resolve-test-conflict must finish the current integration before retry');
    }
    if (resume) return resumeTestRelease(context);
    const started = beginTestRelease(context.progressFile, {
      source: context.source,
      environment: context.release.environment || 'test',
      target: context.progress.delivery.test.target || null,
      deployTargets: Object.fromEntries(context.deployRepositories.map(item => [item.id, item.targetBranch])),
      retry,
      expectedRevision: context.progress.revision,
    });
    if (started.reused && ['awaiting_receipt', 'deploying', 'succeeded', 'verified'].includes(started.attempt.status)) {
      return { kind: 'test-release', reused: true, attempt: started.attempt, ...summary(context) };
    }
    if (started.reused && started.attempt.status === 'running') {
      throw new Error('[cc-nexs] previous test release is still running; use --resume to continue the same attempt');
    }
    if (started.reused && started.attempt.status === 'failed') {
      throw new Error('[cc-nexs] previous test release failed; pass --retry after resolving the cause');
    }
    if (started.reused) {
      throw new Error(`[cc-nexs] previous test release requires explicit handling: ${started.attempt.status}`);
    }
    const attemptId = started.attempt.id;
    reclaimTestConflictWorktrees(context, { keepAttemptId: attemptId });
    try {
      const integration = integratePendingRepositories(context, attemptId);
      if (integration) return integration;

      const current = readProgressV2(context.progressFile);
      const attempt = current.delivery.test.attempts.find((item) => item.id === attemptId);
      const driverResult = invokeDriver(context, attempt, 'release_test');
      persistDriverResult(context.progressFile, attempt, driverResult);
      return {
        kind: 'test-release',
        reused: false,
        attempt: readProgressV2(context.progressFile).delivery.test.attempts.find((item) => item.id === attemptId),
        ...summary(context),
      };
    } catch (error) {
      const latest = readProgressV2(context.progressFile);
      const attempt = latest.delivery.test.attempts.find((item) => item.id === attemptId);
      if (attempt && attempt.status === 'running') {
        completeTestRelease(context.progressFile, {
          attemptId,
          status: context.deployRepositories.every(repository => attempt.integrations?.[repository.id]?.integrationCommit) ? 'awaiting_receipt' : 'failed',
          reason: error.message,
          expectedRevision: latest.revision,
        });
      }
      throw error;
    }
  } finally {
    releaseLock();
  }
}

// A receipt that can never arrive (a deleted pipeline, a hung CI) would hold
// the task in its release state forever. Only the user can give it up. The
// attempt stays in history as a failure, so --retry or a recovery follows.
export function abandonTestRelease({ cwd = process.cwd(), featureId, progressPath = null, reason = '', authorizationEvidence = '' } = {}) {
  const evidence = String(authorizationEvidence || '').trim();
  if (!evidence) throw new Error('[cc-nexs] release-test --abandon requires --authorization-evidence from the user');
  const progressFile = resolveFeatureProgress({ cwd, featureId, progressPath });
  const unlock = acquireTestReleaseLock(progressFile, { allowStaleRecovery: true });
  try {
    const progress = readProgressV2(progressFile);
    const release = progress.mode === 'hotfix' ? 'HOTFIX_TEST_RELEASE' : 'TEST_RELEASE';
    const attempt = progress.delivery?.test?.attempts?.at(-1);
    if (!TEST_RELEASE_IN_FLIGHT.includes(progress.delivery?.test?.status) || attempt?.status !== progress.delivery.test.status) {
      throw new Error('[cc-nexs] --abandon requires a test release in flight');
    }
    if (progress.state !== release) {
      throw new Error(`[cc-nexs] --abandon requires ${release}; return there with advance --recover --authorization-evidence first`);
    }
    const updated = completeTestRelease(progressFile, {
      attemptId: attempt.id, status: 'failed', reason: `abandoned: ${String(reason).trim() || evidence}`,
      actor: 'user', authorizationEvidence: evidence, expectedRevision: progress.revision,
    });
    return { kind: 'test-release', abandoned: true, attempt: updated.delivery.test.attempts.at(-1), feature: progress.feature, progressFile };
  } finally { unlock(); }
}

function resumeTestRelease(context) {
  let attempt = context.progress.delivery?.test?.attempts?.at(-1);
  assertTestAttemptNotInvalidated(attempt);
  if (!attempt || attempt.fingerprint !== releaseFingerprint(context.source)) {
    throw new Error('[cc-nexs] --resume requires the current exact-candidate test release attempt');
  }
  if ((attempt.environment || 'test') !== (context.release.environment || 'test') || !jsonValuesEqual(attempt.target || null, context.progress.delivery.test.target || null)) throw new Error('[cc-nexs] active test target changed');
  if (attempt.status === 'failed' && !attempt.verification && context.deployRepositories.every(repository => attempt.integrations?.[repository.id]?.integrationCommit)) {
    // A driver failure is not proof CI failed. Poll the existing attempt, never start another deployment.
    const progress = readProgressV2(context.progressFile);
    const recovered = progress.delivery.test.attempts.at(-1);
    recovered.recovery = { previous_status: recovered.status, reason: recovered.reason, completed_at: recovered.completed_at };
    recovered.status = 'awaiting_receipt';
    recovered.completed_at = null;
    progress.delivery.test.status = 'awaiting_receipt';
    writeProgressV2(context.progressFile, progress);
    appendProgressEvent(context.progressFile, { type: 'delivery.test.receipt_recovery', data: { attempt: attempt.id, previous: recovered.recovery } });
    attempt = readProgressV2(context.progressFile).delivery.test.attempts.at(-1);
  }
  if (!['running', 'deploying', 'awaiting_receipt'].includes(attempt.status)) {
    if (['succeeded', 'verified'].includes(attempt.status)) {
      return { kind: 'test-release', reused: true, attempt, ...summary(context) };
    }
    throw new Error(`[cc-nexs] --resume requires a running or deploying attempt, found ${attempt.status}`);
  }
  // An unfinished repository proves the controller never reached the driver.
  // Once integration was recorded, a stopped driver may already have started CI.
  const startDriver = attempt.status === 'running' && !attempt.driver_started
    && (attempt.conflict_resolved || context.deployRepositories.some(repo => !attempt.integrations[repo.id]));
  if (attempt.status === 'running') {
    const integration = integratePendingRepositories(context, attempt.id, { resume: true });
    if (integration) return integration;
    attempt = readProgressV2(context.progressFile).delivery.test.attempts.at(-1);
  }
  if (startDriver) {
    const progress = readProgressV2(context.progressFile);
    progress.delivery.test.attempts.at(-1).driver_started = true;
    writeProgressV2(context.progressFile, progress);
  }
  const driverResult = invokeDriver(context, attempt, startDriver ? 'release_test' : 'release_test_status');
  persistDriverResult(context.progressFile, attempt, driverResult);
  return {
    kind: 'test-release',
    reused: true,
    attempt: readProgressV2(context.progressFile).delivery.test.attempts.find((item) => item.id === attempt.id),
    ...summary(context),
  };
}

// Recording the conflicted repository, the attempt outcome and the handoff
// are separate durable steps. Resume at the first unfinished step.
function finishIntegrationConflict(context, attempt, repository, { conflicts, worktree }) {
  if (attempt.status === 'running') {
    completeTestRelease(context.progressFile, { attemptId: attempt.id, status: 'merge_conflict', reason: `resolve ${conflicts.join(', ')}` });
  }
  const progress = appendProgressEvent(context.progressFile, {
    type: 'delivery.test.merge_conflict', from: context.progress.state,
    to: context.progress.mode === 'hotfix' ? 'HOTFIX_TEST_MERGE_CONFLICT' : 'TEST_MERGE_CONFLICT',
    reason: conflicts.join(', '), data: { repository, worktree },
  });
  return {
    kind: 'test-release', reused: context.progress.delivery.test.attempts.at(-1)?.id === attempt.id,
    attempt: progress.delivery.test.attempts.at(-1), status: 'conflicts', repository, conflicts, worktree, ...summary(context),
  };
}

function integratePendingRepositories(context, attemptId, { resume = false } = {}) {
  let progress = readProgressV2(context.progressFile);
  const conflictRoot = resolve(context.workspaceRoot, '.cc-nexs', 'runtime', 'test-conflicts');
  for (const repository of context.deployRepositories) {
    const attempt = progress.delivery.test.attempts.find((item) => item.id === attemptId);
    const existing = attempt.integrations[repository.id];
    if (existing) {
      if (existing.sourceCommit !== repository.sourceCommit || existing.targetBranch !== repository.targetBranch) {
        throw new Error(`[cc-nexs] recorded test integration does not match the bound candidate for ${repository.id}`);
      }
      if (existing.status === 'conflicts') return finishIntegrationConflict(context, attempt, repository.id, existing);
      continue;
    }
    if (repository.dedicatedTarget) {
      const shared = targetForeignCommits({
        repo: repository.repo,
        targetBranch: repository.targetBranch,
        baseBranch: repository.baseBranch,
        sourceCommit: repository.sourceCommit,
        ownCommits: progress.delivery.test.attempts.map((attempt) => attempt.integrations?.[repository.id]?.integrationCommit),
      });
      if (shared.foreign.length) {
        appendProgressEvent(context.progressFile, { type: 'delivery.test.target_shared', data: {
          attempt: attemptId, repository: repository.id, targetBranch: repository.targetBranch,
          commits: shared.foreign.slice(0, 20), count: shared.foreign.length,
        } });
      }
    }
    const result = integrateCandidateToTest({
      repo: repository.repo,
      repositoryId: repository.id,
      candidateRef: repository.candidateRef,
      expectedSourceCommit: repository.sourceCommit,
      targetBranch: repository.targetBranch,
      preserveConflicts: true,
      conflictWorktree: join(conflictRoot, context.progress.feature.id, attemptId, repository.id),
      resumeWorktreeRoot: resume ? conflictRoot : null,
      keepTarget: repository.keepTarget,
    });
    if (result.autoResolved) {
      appendProgressEvent(context.progressFile, { type: 'delivery.test.conflicts_auto_resolved', data: {
        attempt: attemptId, repository: repository.id, ...result.autoResolved, completed: result.status !== 'conflicts',
      } });
    }
    if (result.status === 'conflicts') {
      recordTestIntegration(context.progressFile, {
        attemptId, repository: repository.id, sourceCommit: result.sourceCommit,
        targetBranch: result.targetBranch, targetBefore: result.targetBefore,
        integrationCommit: null, status: 'conflicts', conflicts: result.conflicts, worktree: result.worktree,
      });
      return finishIntegrationConflict(context, attempt, repository.id, result);
    }
    recordTestIntegration(context.progressFile, {
      attemptId,
      repository: repository.id,
      sourceCommit: result.sourceCommit,
      targetBranch: result.targetBranch,
      targetBefore: result.targetBefore,
      integrationCommit: result.remoteCommit || result.integrationCommit,
    });
    progress = readProgressV2(context.progressFile);
  }
  return null;
}

// Conflict worktrees are full checkouts (often with build output); only the active attempt keeps one.
// Reclaim is best effort: a copy locked by another process (common on Windows) is retried next time
// instead of blocking delivery.
export function reclaimTestConflictWorktrees(context, { keepAttemptId = null } = {}) {
  const root = resolve(context.workspaceRoot, '.cc-nexs', 'runtime', 'test-conflicts');
  const featureRoot = join(root, context.progress.feature.id);
  if (!existsSync(featureRoot)) return { removed: [], retained: [] };
  const removed = [];
  const retained = [];
  for (const attemptId of readdirSync(featureRoot)) {
    if (attemptId === keepAttemptId) continue;
    const attemptRoot = join(featureRoot, attemptId);
    try {
      for (const repositoryId of readdirSync(attemptRoot)) {
        const repository = context.workspace.repositories.find((item) => item.id === repositoryId);
        const worktree = join(attemptRoot, repositoryId);
        if (repository) removeIntegrationWorktree({ repo: repository.absolute_path, worktree, root });
        removed.push(worktree);
      }
      rmSync(attemptRoot, { recursive: true, force: true });
    } catch {
      retained.push(attemptRoot);
    }
  }
  if (readdirSync(featureRoot).length === 0) rmSync(featureRoot, { recursive: true, force: true });
  return { removed, retained };
}

function persistDriverResult(progressFile, attempt, driverResult) {
  const latest = readProgressV2(progressFile);
  const currentAttempt = latest.delivery?.test?.attempts?.at(-1);
  if (!currentAttempt || currentAttempt.id !== attempt.id || currentAttempt.fingerprint !== attempt.fingerprint) {
    throw new Error('[cc-nexs] test release attempt changed before driver evidence could be recorded');
  }
  completeTestRelease(progressFile, {
    attemptId: attempt.id,
    status: driverResult.status === 'pending' ? 'deploying' : driverResult.status,
    pipeline: driverResult.pipeline || currentAttempt.pipeline || null,
    deployment: driverResult.deployment || currentAttempt.deployment || null,
    environmentRevision: driverResult.environment_revision || currentAttempt.environment_revision || null,
    environmentRevisionProof: driverResult.environment_revision_proof || currentAttempt.environment_revision_proof || null,
    reason: driverResult.reason || '',
    expectedRevision: latest.revision,
  });
}

export function acquireTestReleaseLock(progressFile, { allowStaleRecovery = false } = {}) {
  const lockPath = join(dirname(progressFile), `.${basename(progressFile)}.test-release.lock`);
  const ownerPath = join(lockPath, 'owner.json');
  const token = randomUUID();
  try {
    mkdirSync(lockPath, { mode: 0o700 });
    writeFileSync(ownerPath, `${JSON.stringify({ token, pid: process.pid, hostname: hostname(), started_at: new Date().toISOString() })}\n`, {
      encoding: 'utf8', mode: 0o600, flag: 'wx',
    });
  } catch (error) {
    if (error.code === 'EEXIST') {
      if (allowStaleRecovery && removeStaleReleaseLock(lockPath, ownerPath)) {
        return acquireTestReleaseLock(progressFile);
      }
      throw new Error(`[cc-nexs] another test release controller holds ${lockPath}`);
    }
    rmSync(lockPath, { recursive: true, force: true });
    throw error;
  }
  return () => {
    try {
      const owner = JSON.parse(readFileSync(ownerPath, 'utf8'));
      if (owner.token === token) rmSync(lockPath, { recursive: true, force: true });
    } catch {
      // A missing or replaced lock is not ours to remove.
    }
  };
}

function removeStaleReleaseLock(lockPath, ownerPath) {
  let owner;
  try { owner = JSON.parse(readFileSync(ownerPath, 'utf8')); }
  catch { return false; }
  if (owner?.hostname !== hostname() || !Number.isInteger(owner.pid) || owner.pid <= 0) return false;
  try {
    process.kill(owner.pid, 0);
    return false;
  } catch (error) {
    if (error.code !== 'ESRCH') return false;
  }
  // Two resumptions may observe the same dead PID. Serialize reaping with
  // the progress lease and recheck the identity before touching the lock.
  const release = acquireProgressLease(lockPath);
  try {
    const current = JSON.parse(readFileSync(ownerPath, 'utf8'));
    if (!jsonValuesEqual(current, owner)) return false;
    rmSync(lockPath, { recursive: true, force: true });
    return true;
  } catch { return false; }
  finally { release(); }
}

function invokeDriver(context, attempt, operation) {
  for (const repository of context.deployRepositories) {
    const entry = attempt.integrations?.[repository.id];
    if (entry?.targetBranch !== repository.targetBranch || entry?.sourceCommit !== repository.sourceCommit) {
      throw new Error(`[cc-nexs] missing or mismatched test integration for ${repository.id}`);
    }
  }
  const payload = {
    schema_version: 1,
    operation,
    feature: context.progress.feature,
    environment: context.release.environment || 'test',
    attempt: attempt.id,
    integrations: attempt.integrations,
    candidates: attempt.source,
    local_candidates: Object.fromEntries(context.localRepositories.map((repository) => [repository.id, {
      commit: repository.sourceCommit,
      worktree: repository.worktree,
    }])),
    previous: {
      status: attempt.status,
      pipeline: attempt.pipeline,
      deployment: attempt.deployment,
      environment_revision: attempt.environment_revision,
    },
    endpoints: {
      app_url: context.release.app_url || null,
      operations_url: context.release.operations_url || null,
    },
    credential_ref: context.release.credential_ref || null,
  };
  return invokeTestReleaseDriver({
    driver: context.driver,
    workspaceRoot: context.workspaceRoot,
    payload,
    resolveRevision: (repositoryId, revision, integrationCommit) => {
      const repository = context.deployRepositories.find((item) => item.id === repositoryId);
      return repository
        ? resolveDeployedRevision({ repo: repository.repo, targetBranch: repository.targetBranch, revision, integrationCommit })
        : null;
    },
  });
}

export function invokeTestReleaseDriver({ driver, workspaceRoot, payload, resolveRevision = null }) {
  for (const [repository, integration] of Object.entries(payload.integrations || {})) {
    if (!integration?.integrationCommit || integration.status === 'conflicts') {
      throw new Error(`[cc-nexs] missing test integration for ${repository}`);
    }
  }
  let output;
  try {
    const resolved = resolveCliCommand(driver.command, driver.args, { cwd: workspaceRoot, allowPythonLauncher: true });
    output = execFileSync(resolved.command, resolved.args, {
      cwd: workspaceRoot,
      encoding: 'utf8',
      input: `${JSON.stringify(payload)}\n`,
      timeout: driver.timeoutMs,
      maxBuffer: 4 * 1024 * 1024,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, ...resolved.env, CC_NEXS_RELEASE_ATTEMPT: payload.attempt, CC_NEXS_RELEASE_ENVIRONMENT: payload.environment },
    }).trim();
  } catch (error) {
    if (error.code === 'ETIMEDOUT' || /Authenticated CI receipt unavailable|resume this exact attempt/i.test(error.stderr?.toString() || '')) return { status: 'awaiting_receipt', reason: `Driver receipt unavailable: ${error.message}`, pipeline: payload.previous?.pipeline || null, deployment: payload.previous?.deployment || null, environment_revision: payload.previous?.environment_revision || null };
    throw new Error(`[cc-nexs] test release driver failed: ${error.stderr?.toString().trim() || error.message}`);
  }
  let result;
  try { result = JSON.parse(output); }
  catch { throw new Error('[cc-nexs] test release driver must write one JSON object to stdout'); }
  if (result?.status === 'awaiting_receipt' && (typeof result.reason !== 'string' || !result.reason.trim())) {
    throw new Error('[cc-nexs] awaiting_receipt requires an explanation; no success is implied');
  }
  if (!DRIVER_STATUSES.has(result?.status)) {
    throw new Error(`[cc-nexs] invalid test release driver status: ${result?.status || '<missing>'}`);
  }
  const effectivePipeline = result.pipeline || payload.previous?.pipeline;
  const effectiveDeployment = result.deployment || payload.previous?.deployment;
  const effectiveEnvironmentRevision = result.environment_revision || payload.previous?.environment_revision;
  if (payload.operation === 'release_test_status' && !payload.previous?.pipeline
    && ['pending', 'succeeded', 'deployed_needs_manual_verification'].includes(result.status)
    && !isNonEmptyRecord(result.pipeline)) {
    throw new Error('[cc-nexs] release_test_status recovery must discover and return pipeline evidence for the existing attempt');
  }
  if (result.status === 'pending' && !isNonEmptyRecord(effectivePipeline)) {
    throw new Error('[cc-nexs] pending release driver output requires pipeline evidence');
  }
  if (['succeeded', 'deployed_needs_manual_verification'].includes(result.status)
    && (!isNonEmptyRecord(effectivePipeline)
      || !isNonEmptyRecord(effectiveDeployment)
      || !isNonEmptyRecord(effectiveEnvironmentRevision))) {
    throw new Error(`[cc-nexs] ${result.status} release driver output requires pipeline, deployment, and environment_revision evidence`);
  }
  if (['succeeded', 'deployed_needs_manual_verification'].includes(result.status)
    && String(effectiveDeployment.environment || '').toLowerCase() !== String(payload.environment || 'test').toLowerCase()) {
    throw new Error('[cc-nexs] release driver deployment evidence does not match the requested test environment');
  }
  if (['succeeded', 'deployed_needs_manual_verification'].includes(result.status)) {
    const revisions = {};
    const proof = {};
    for (const [repository, integration] of Object.entries(payload.integrations || {})) {
      const revision = effectiveEnvironmentRevision[repository];
      const resolved = resolveRevision
        ? resolveRevision(repository, revision, integration.integrationCommit)
        : revision === integration.integrationCommit ? { revision, relation: 'exact' } : null;
      if (!resolved) {
        throw new Error(`[cc-nexs] release driver environment_revision for ${repository} does not match the integrated commit or a test revision containing it`);
      }
      revisions[repository] = resolved.revision;
      proof[repository] = resolved.relation;
    }
    result.environment_revision = { ...effectiveEnvironmentRevision, ...revisions };
    result.environment_revision_proof = proof;
  }
  if (result?.status === 'failed' && /No (?:release|test) driver configured|driver configuration|not configured/i.test(result.reason || '')) result.status = 'configuration_blocked';
  return result;
}

function isNonEmptyRecord(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0);
}

function normalizeDriver(driver, workspaceRoot) {
  if (!driver || typeof driver !== 'object' || !driver.command) return null;
  const command = isAbsolute(driver.command)
    ? driver.command
    : driver.command.startsWith('.') || driver.command.includes('/')
      ? resolve(workspaceRoot, driver.command)
      : driver.command;
  if (isAbsolute(command) && !existsSync(command)) throw new Error(`[cc-nexs] release driver command not found: ${command}`);
  const timeoutSeconds = Number(driver.timeout_seconds || 1800);
  if (!Number.isFinite(timeoutSeconds) || timeoutSeconds < 1) {
    throw new Error('[cc-nexs] release driver timeout_seconds must be a positive number');
  }
  return {
    command,
    args: Array.isArray(driver.args) ? driver.args.map(String) : [],
    timeoutMs: timeoutSeconds * 1000,
  };
}

function rejectProductionVerificationUrls(release) {
  for (const [name, value] of [['app_url', release.app_url], ['operations_url', release.operations_url]]) {
    if (!value) continue;
    let url;
    try { url = new URL(value); } catch { continue; }
    if (/(^|[.-])(prod|production|live)([.-]|$)/i.test(url.hostname)) throw new Error(`[cc-nexs] production-like host is forbidden for automatic test release: ${url.hostname}`);
  }
}

function rejectPlaintextCredentials(value, path = '') {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    const next = path ? `${path}.${key}` : key;
    if (isSensitiveCredentialKey(key) && hasLiteralCredentialValue(child)) {
      throw new Error(`[cc-nexs] plaintext credential field is forbidden: ${next}`);
    }
    rejectPlaintextCredentials(child, next);
  }
}

function isSensitiveCredentialKey(key) {
  return /^(?:password|passwd|credential|credentials|secret_value|token|api_?key|secret|client_secret|access_key_id|secret_access_key|aws_access_key_id|aws_secret_access_key|private_key)$/i.test(key)
    && !/(?:_ref|_env|_file|_path)$/i.test(key);
}

function hasLiteralCredentialValue(value) {
  if (Array.isArray(value)) return value.length > 0;
  if (value && typeof value === 'object') return false;
  return value !== undefined && value !== null && value !== '' && value !== false;
}

export function resolveTestReleasePolicy({ progress, featureConfig, configured, configuredOverride, manual = false }) {
  if (manual) return 'manual';
  const override = featureConfig?.release?.test;
  if (override && override !== 'inherit') return override === 'auto' ? 'auto_if_ready' : override;
  if (!progress.delivery) return 'manual';
  if (configuredOverride) return configuredOverride === 'auto' ? 'auto_if_ready' : configuredOverride;
  return progress.delivery.test?.policy || configured || 'manual';
}

export function readFeatureConfig(progressFile) {
  const file = join(dirname(progressFile), 'config.json');
  if (!existsSync(file)) return {};
  try { return JSON.parse(readFileSync(file, 'utf8')); }
  catch { throw new Error(`[cc-nexs] invalid feature config: ${file}`); }
}

function releaseFingerprint(source) {
  const normalized = Object.fromEntries(Object.entries(source || {}).sort(([left], [right]) => left.localeCompare(right)));
  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

function findWorkspaceRoot(cwd, progressFile) {
  for (const start of [resolve(cwd), dirname(progressFile)]) {
    let current = start;
    while (true) {
      if (existsSync(join(current, '.cc-nexs', 'workspace.yml')) || existsSync(join(current, '.cc-nexs', 'workspace.json'))) return current;
      const parent = dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
  throw new Error(`[cc-nexs] workspace root not found from ${cwd}`);
}

function summary(context) {
  return {
    feature: context.progress.feature,
    progressFile: context.progressFile,
    repositories: context.repositories.map(({ id, sourceCommit, delivery, targetBranch, worktree }) => ({
      id,
      sourceCommit,
      delivery,
      targetBranch,
      ...(delivery === 'local' && { worktree }),
    })),
    environment: context.release.environment || 'test',
    verificationPrerequisites: inspectVerificationPrerequisites(context.release),
  };
}

function inspectVerificationPrerequisites(release) {
  const missing = [];
  const allowed = new Set(release.allowed_hosts || []);
  for (const [name, value] of [['app_url', release.app_url], ['operations_url', release.operations_url]]) {
    if (!value) { missing.push(`release.test.${name}`); continue; }
    try {
      const url = new URL(value);
      if (url.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(url.hostname)) missing.push(`${name}:https`);
      if (!allowed.has(url.hostname)) missing.push(`allowed_hosts:${url.hostname}`);
    } catch {
      missing.push(`${name}:valid_url`);
    }
  }
  return { ready: missing.length === 0, missing };
}
