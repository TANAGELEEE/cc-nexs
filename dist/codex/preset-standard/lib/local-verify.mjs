import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';

import { assertLocalCandidateWorktree, resolveCandidateContext } from './candidate-context.mjs';
import { TEST_RELEASE_IN_FLIGHT } from './state-machine.mjs';
import { resolveCliCommand } from './cli-command.mjs';
import { assertHotfixCandidatePaths } from './hotfix-contract.mjs';
import { assertCompileChecksNotDeferred, assertRecordedLocalVerification, compileLevelChecks, extractLocalVerificationChecks, validateLocalEvidence } from './local-evidence.mjs';
import { transitionMarkdown } from './progress-io.mjs';
import { assertLeanPaths } from './plan-paths.mjs';
import { releaseScope } from './release-scope.mjs';
import {
  candidateFingerprint,
  isLocalVerificationReadyStatus,
  readProgressV2,
  recordLocalVerification,
  recordReviewCarry,
} from './progress-v2.mjs';
import { computeReviewCarry } from './review-carry.mjs';
import {
  beginVerifyAttempt,
  finishVerifyAttempt,
  formatGb,
  freeBytesAt,
  lowVolumes,
  minFreeGb,
  saveDriverOutput,
} from './verify-artifacts.mjs';
import { reclaimInactiveVerifyScratch } from './worktree-reclaim.mjs';
import { acquireHeavySlot, heavySettings } from './heavy-slots.mjs';

// A baseline_failed item must name the commit this candidate was built on: the merge-base
// of the candidate and its base branch, so a failure the candidate introduced cannot pass
// as pre-existing.
function assertBaselineCommits(context, evidence) {
  for (const item of evidence.filter((entry) => entry?.result === 'baseline_failed')) {
    const target = context.repositories.find((entry) => entry.id === item.repository);
    if (!target) throw new Error(`[cc-nexs] baseline_failed ${item.check} names repository ${item.repository}, which has no candidate`);
    const base = target.assignment.base_branch || target.repository.base_branch;
    const mergeBase = spawnSync('git', ['-C', target.repository.absolute_path, 'merge-base', target.sourceCommit, `refs/remotes/origin/${base}`], { encoding: 'utf8' });
    if (mergeBase.status !== 0 || mergeBase.stdout.trim() !== item.baseline_commit) {
      throw new Error(`[cc-nexs] baseline_failed ${item.check}: baseline_commit must be the candidate's merge-base with origin/${base} (${mergeBase.stdout.trim() || 'unavailable'})`);
    }
  }
}

export function runLocalVerification({
  cwd = process.cwd(),
  featureId,
  progressPath = null,
  recordStatus = null,
  evidence: recordedEvidence = [],
  preflightOnly = false,
  freeBytes = freeBytesAt,
} = {}) {
  const context = resolveCandidateContext({ cwd, featureId, progressPath });
  const scope = releaseScope(context.progress, context.progressFile);
  if (context.progress.mode === 'hotfix') assertHotfixCandidatePaths(context);
  else for (const item of context.repositories) assertLeanPaths(context.progress, scope, item.id, item.repository.absolute_path, item.sourceCommit);
  const allowedStates = context.progress.mode === 'hotfix'
    ? ['HOTFIX_IMPLEMENTING', 'HOTFIX_IMPLEMENTED', 'HOTFIX_FIXING', 'HOTFIX_LOCAL_VERIFYING', 'HOTFIX_LOCAL_REVERIFYING']
    : ['BUILD', 'TEST_RELEASE', 'FINAL_QA', 'ACCEPTANCE', 'RELEASE_PENDING_HUMAN', 'IMPLEMENTING', 'REVIEW_FIXING', 'TEST_FIXING', 'GATEWAY_B_FIXING', 'LOCAL_VERIFYING', 'LOCAL_REVERIFYING', 'GATEWAY_B_LOCAL_REVERIFYING'];
  if (!allowedStates.includes(context.progress.state)) {
    throw new Error(`[cc-nexs] local verification is not valid from ${context.progress.state}`);
  }
  // A local result would replace the evidence the in-flight deployment is bound to.
  if (TEST_RELEASE_IN_FLIGHT.includes(context.progress.delivery?.test?.status)) {
    throw new Error('[cc-nexs] a test release is in flight; finish it with release-test --resume, then rerun local verification');
  }
  const driver = normalizeDriver(context.config.mergedWorkflow?.local_verify?.driver, context.workspaceRoot);
  const expectedChecks = extractLocalVerificationChecks(scope);
  const compileChecks = compileLevelChecks(scope);
  const evidencePolicy = { allowTestDefer: ['lean', 'hotfix'].includes(context.progress.mode), expectedChecks };
  const contractFingerprint = createHash('sha256').update(JSON.stringify({ driver, ...evidencePolicy })).digest('hex');
  assertVerificationWorktrees(context);
  const fingerprint = candidateFingerprint(context.source);
  const verificationContext = resolveVerificationContext(context.progress);
  if (recordStatus !== null) {
    if (driver) {
      throw new Error('[cc-nexs] workflow.local_verify.driver is configured; run verify-local without direct evidence flags');
    }
    validateLocalEvidence(recordStatus, recordedEvidence, evidencePolicy);
    assertCompileChecksNotDeferred(recordedEvidence, compileChecks);
    assertBaselineCommits(context, recordedEvidence);
    recordLocalVerification(context.progressFile, {
      source: context.source,
      status: recordStatus,
      context: verificationContext,
      evidence: recordedEvidence,
      contractFingerprint,
      expectedRevision: context.progress.revision,
      actor: 'local-evidence-controller',
    });
    recordCarry(context, recordedEvidence);
    return {
      kind: 'local-verification',
      feature: context.progress.feature,
      status: recordStatus,
      context: verificationContext,
      evidence: recordedEvidence,
      source: context.source,
      progress: readProgressV2(context.progressFile),
      progressFile: context.progressFile,
    };
  }
  if (preflightOnly) {
    return {
      kind: 'local-verification-preflight',
      feature: context.progress.feature,
      disk: ensureDiskSpace(context, freeBytes),
      driver: Boolean(driver),
      checks: expectedChecks.map(({ check, method }) => ({
        check, method: method || 'command', compile: compileChecks.includes(check),
      })),
      progressFile: context.progressFile,
    };
  }
  if (
    context.config.mergedWorkflow?.local_verify?.reuse_passed !== false
    && isLocalVerificationReadyStatus(context.progress.local_verification?.status)
    && context.progress.local_verification?.candidate_fingerprint === fingerprint
    && context.progress.local_verification?.context === verificationContext
  ) {
    // Reuse only the authoritative latest attempt. An older success with the
    // same SHA cannot replace a later result or a changed command contract.
    let previous = null;
    const latest = context.progress.local_verification.attempts?.at(-1);
    if (latest?.context === verificationContext && latest.contract_fingerprint === contractFingerprint) {
      try {
        assertCompileChecksNotDeferred(latest.evidence, compileChecks);
        previous = assertRecordedLocalVerification(context.progress, { source: context.source, fingerprint, expectedChecks });
      } catch { /* Rerun the driver or request fresh direct evidence below. */ }
    }
    if (previous) return {
      kind: 'local-verification',
      feature: context.progress.feature,
      status: previous.status,
      context: context.progress.local_verification?.context || verificationContext,
      evidence: previous.evidence,
      source: context.source,
      reused: true,
      progress: context.progress,
      progressFile: context.progressFile,
    };
  }

  if (!driver) {
    const flags = '--passed, --failed, or --deferred-to-test';
    throw new Error(`[cc-nexs] workflow.local_verify.driver is not configured; run scope-bound local commands in the exact candidate worktrees, then use verify-local ${flags} with structured --evidence-json records`);
  }
  ensureDiskSpace(context, freeBytes);
  const attempt = beginVerifyAttempt({
    root: context.workspaceRoot,
    taskId: context.progress.feature.id,
    source: context.source,
    fingerprint,
    timeoutMs: driver.timeoutMs,
  });
  const payload = {
    schema_version: 1,
    operation: 'verify_local',
    feature: context.progress.feature,
    source: context.source,
    reused: false,
    scratch_dir: attempt.scratchDir,
    artifacts_dir: attempt.artifactsDir,
    repositories: Object.fromEntries(context.repositories.map((item) => [item.id, {
      worktree: item.assignment.worktree ? resolve(context.workspaceRoot, item.assignment.worktree) : null,
      branch: item.assignment.branch,
      commit: item.sourceCommit,
    }])),
    policy: {
      allow_test_defer: evidencePolicy.allowTestDefer,
      expected_checks: expectedChecks,
      defer_contract: {
        status: 'deferred_to_test',
        evidence: { check: '<check>', result: 'deferred_to_test', reason: '<environment limitation>', test_action: '<test action>' },
      },
    },
  };
  // Scratch outlives evidence recording so nothing the driver proved is removed first.
  const ending = { status: 'error', error: null };
  try {
    // The driver runs the heavy checks, so it holds one workspace-wide heavy slot.
    const heavy = heavySettings(context.config);
    const slot = acquireHeavySlot({ root: context.workspaceRoot, slots: heavy.slots, label: `verify-local ${context.progress.feature.id}`, waitMs: heavy.wait_minutes * 60000 });
    let result;
    try { result = invokeLocalVerifyDriver({ driver, workspaceRoot: context.workspaceRoot, payload, attempt }); }
    finally { slot.release(); }
    assertVerificationWorktrees(context);
    const evidence = result.evidence || [];
    assertCompileChecksNotDeferred(evidence, compileChecks);
    assertBaselineCommits(context, evidence);
    recordLocalVerification(context.progressFile, {
      source: context.source,
      status: result.status,
      context: verificationContext,
      evidence,
      contractFingerprint,
      expectedRevision: context.progress.revision,
    });
    recordCarry(context, evidence);
    ending.status = result.status;
    return {
      kind: 'local-verification',
      feature: context.progress.feature,
      status: result.status,
      context: verificationContext,
      evidence,
      source: context.source,
      attemptDir: attempt.dir,
      progress: readProgressV2(context.progressFile),
      progressFile: context.progressFile,
    };
  } catch (error) {
    ending.error = error.message;
    throw error;
  } finally {
    finishVerifyAttempt(attempt, ending);
  }
}

// A repaired Lean candidate that passed local verification is checked against the last
// Review; review-carry.mjs decides whether that Review still covers it.
function recordCarry(context, evidence) {
  if (context.progress.mode !== 'lean') return;
  const progress = readProgressV2(context.progressFile);
  if (progress.state !== context.progress.state && progress.events.at(-1)?.type === 'delivery.test.verification_reopened') {
    const markdown = join(dirname(context.progressFile), 'progress.md');
    if (existsSync(markdown)) transitionMarkdown(markdown, {
      from: context.progress.state, to: progress.state, reason: 'additional checks deferred to test',
    });
  }
  if (!isLocalVerificationReadyStatus(progress.local_verification?.status)) return;
  const carry = computeReviewCarry({
    progress,
    repositories: context.repositories,
    fingerprint: candidateFingerprint(context.source),
    evidence,
    review: context.config.mergedReview || {},
  });
  if (carry) recordReviewCarry(context.progressFile, carry);
}

// One reclaim, one recheck: a blocker never moves outputs to another disk and never loops.
function ensureDiskSpace(context, freeBytes) {
  const thresholdGb = minFreeGb(context.config.mergedWorkflow?.local_verify);
  const paths = [context.workspaceRoot, ...context.repositories.map((item) => resolve(context.workspaceRoot, item.assignment.worktree))];
  if (lowVolumes({ paths, thresholdGb, freeBytes }).length === 0) return { min_free_gb: thresholdGb, reclaimed: [] };
  const reclaimed = reclaimInactiveVerifyScratch({ root: context.workspaceRoot, workspace: context.workspace });
  const low = lowVolumes({ paths, thresholdGb, freeBytes });
  if (low.length > 0) {
    const volumes = low.map((volume) => `${volume.path} has ${formatGb(volume.freeBytes)} GB free`).join('; ');
    throw new Error(`[cc-nexs] local verification blocked by low disk space: ${volumes}; workflow.local_verify.min_free_gb requires ${thresholdGb} GB after reclaiming ${reclaimed.length} inactive verification artifact(s). Free space on that volume (cc-nexs reclaim-worktrees lists what can go), then rerun verify-local; do not move outputs to another disk.`);
  }
  return { min_free_gb: thresholdGb, reclaimed: reclaimed.map((entry) => entry.display) };
}

function assertVerificationWorktrees(context) {
  for (const item of context.repositories) {
    assertLocalCandidateWorktree({
      repository: item.id,
      worktree: item.assignment.worktree ? resolve(context.workspaceRoot, item.assignment.worktree) : null,
      branch: item.assignment.branch,
      sourceCommit: item.sourceCommit,
    });
  }
}

function resolveVerificationContext(progress) {
  const existing = progress.local_verification?.context || null;
  if (progress.mode === 'hotfix') {
    if (['HOTFIX_FIXING', 'HOTFIX_LOCAL_REVERIFYING'].includes(progress.state)) return 'hotfix_fix';
    return existing || 'implementation';
  }
  if (['TEST_FIXING', 'TEST_RELEASE'].includes(progress.state)) return 'test';
  if (['GATEWAY_B_FIXING', 'GATEWAY_B_LOCAL_REVERIFYING'].includes(progress.state)) return 'gateway_b';
  if (['REVIEW_FIXING', 'LOCAL_REVERIFYING'].includes(progress.state)) return existing || 'review';
  return existing || 'implementation';
}

export function invokeLocalVerifyDriver({ driver, workspaceRoot, payload, attempt = null }) {
  const resolved = resolveCliCommand(driver.command, driver.args, { cwd: workspaceRoot, allowPythonLauncher: true });
  const run = spawnSync(resolved.command, resolved.args, {
    cwd: workspaceRoot,
    encoding: 'utf8',
    input: `${JSON.stringify(payload)}\n`,
    timeout: driver.timeoutMs,
    maxBuffer: 8 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, ...resolved.env, CC_NEXS_FEATURE_ID: String(payload.feature.id) },
  });
  if (attempt) saveDriverOutput(attempt, run);
  if (run.error || run.status !== 0) {
    throw new Error(`[cc-nexs] local verification driver failed: ${run.stderr?.trim() || run.error?.message || `exit ${run.status ?? run.signal}`}`);
  }
  let result;
  try { result = JSON.parse(run.stdout.trim()); }
  catch { throw new Error('[cc-nexs] local verification driver must write one JSON object to stdout'); }
  if (!['passed', 'failed', 'deferred_to_test'].includes(result?.status)) {
    throw new Error(`[cc-nexs] invalid local verification status: ${result?.status || '<missing>'}`);
  }
  validateLocalEvidence(result.status, result.evidence, {
    allowTestDefer: payload.policy?.allow_test_defer === true,
    expectedChecks: payload.policy?.expected_checks || [],
  });
  return result;
}

function normalizeDriver(driver, workspaceRoot) {
  if (!driver || typeof driver !== 'object' || !driver.command) return null;
  const command = isAbsolute(driver.command)
    ? driver.command
    : driver.command.startsWith('.') || driver.command.includes('/')
      ? resolve(workspaceRoot, driver.command)
      : driver.command;
  if (isAbsolute(command) && !existsSync(command)) throw new Error(`[cc-nexs] local verification driver not found: ${command}`);
  const timeoutSeconds = Number(driver.timeout_seconds || 1200);
  if (!Number.isFinite(timeoutSeconds) || timeoutSeconds < 1) throw new Error('[cc-nexs] local verification timeout_seconds must be positive');
  return { command, args: Array.isArray(driver.args) ? driver.args.map(String) : [], timeoutMs: timeoutSeconds * 1000 };
}
