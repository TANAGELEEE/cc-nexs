import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { resolveCandidateContext } from './candidate-context.mjs';
import { resolveHotfixDocument } from './hotfix-contract.mjs';
import { transitionMarkdown } from './progress-io.mjs';
import { releaseScope } from './release-scope.mjs';
import { assertPlanReviewHandoff, planApprovalBinding, planReviewPolicy } from './plan-contract.mjs';
import { assertRecordedLocalVerification, extractLocalVerificationChecks } from './local-evidence.mjs';
import { assertTestAttemptNotInvalidated, candidateFingerprint, readProgressV2, recordConsolidatedReview, recordPlanReview } from './progress-v2.mjs';
import { assertGatewayAPlanContract, resolveFeatureProgress } from './approval-command.mjs';
import { verificationScopeHash } from './verification-evidence.mjs';
import { assertReportedFindings, readReviewFindings } from './finding-contract.mjs';
import { readReviewerResult, resolveReviewPanel } from './review-panel.mjs';
import { assertReviewRequired, hasReviewBaseline } from './review-policy.mjs';
import { detectRuntime } from './runtime-resolver.mjs';

// Every reviewer the Judge lists must have stored its own findings for this round and
// candidate, on the model the block names.
function assertReviewerResults(context, round, findings, runtime) {
  const fingerprint = candidateFingerprint(context.source);
  const results = [];
  for (const reviewer of findings.reviewers) {
    const result = readReviewerResult({ workspaceRoot: context.workspaceRoot, featureId: context.progress.feature.id, round, reviewerId: reviewer.id });
    if (!result) {
      throw new Error(`[cc-nexs] reviewer ${reviewer.id} has no stored ${round} result; run it with run-reviewer (CLI) or record it with record-reviewer (native)`);
    }
    if (result.reviewer !== reviewer.id || result.executor !== reviewer.executor || result.round !== round
        || result.scope_sha256 !== verificationScopeHash(context.progress)) {
      throw new Error(`[cc-nexs] reviewer ${reviewer.id} has no matching result for this executor, round and approved scope`);
    }
    results.push(result);
    if (result.fingerprint !== fingerprint) throw new Error(`[cc-nexs] reviewer ${reviewer.id}'s stored result is for another candidate`);
    if (result.runtime && result.runtime !== runtime) throw new Error(`[cc-nexs] reviewer ${reviewer.id}'s stored result came from the ${result.runtime} panel, not ${runtime}`);
    if (result.model !== reviewer.model) throw new Error(`[cc-nexs] reviewer ${reviewer.id} ran on ${result.model}, but the review block says ${reviewer.model}`);
  }
  assertReportedFindings(findings.classified, results);
}

export function recordLeanReview({
  cwd = process.cwd(),
  featureId,
  progressPath = null,
  status,
  closure = false,
  gatewayBDelta = false,
  blockingFindings = [],
  documentFindings = false,
  notReproduced = [],
} = {}) {
  if (documentFindings && (status || blockingFindings.length > 0)) {
    throw new Error('[cc-nexs] --document-findings derives the Review status; do not pass --passed, --blocked, or --finding');
  }
  if (!documentFindings && notReproduced.length > 0) throw new Error('[cc-nexs] --not-reproduced requires --document-findings');
  const context = resolveCandidateContext({ cwd, featureId, progressPath });
  const scope = releaseScope(context.progress, context.progressFile);
  assertReviewRequired(context.progress, context.config.mergedReview);
  // A required Lean Review normally runs before test. A Review recorded after test (a task
  // that reached test before its Review) must be of the exact tested candidate.
  if (context.progress.mode === 'lean') {
    const testedStates = ['TEST_VERIFIED', 'TEST_DEPLOYED_NEEDS_MANUAL_VERIFY', 'RELEASE_PENDING_HUMAN'];
    if (!closure && !gatewayBDelta && testedStates.includes(context.progress.state)) {
      const attempt = context.progress.delivery?.test?.attempts?.at(-1);
      assertTestAttemptNotInvalidated(attempt);
      const deployedForManualVerification = attempt?.status === 'deployed_needs_manual_verification'
        && attempt.verification?.result === 'manual_required'
        && attempt.deployment?.environment === (attempt.environment || 'test')
        && Object.keys(attempt.pipeline || {}).length > 0
        && Object.keys(attempt.environment_revision || {}).length > 0;
      if ((!deployedForManualVerification && attempt?.status !== 'verified')
        || attempt.fingerprint !== candidateFingerprint(context.source)) {
        throw new Error('[cc-nexs] consolidated Review requires verified test or a deployed manual-verification attempt for the exact candidate');
      }
    }
  }
  if (closure && gatewayBDelta) throw new Error('[cc-nexs] review cannot be both closure and Gateway B delta');
  const firstReviewOnRepair = context.progress.mode === 'lean' && !hasReviewBaseline(context.progress)
    && ['LOCAL_REVERIFYING', 'GATEWAY_B_LOCAL_REVERIFYING'].includes(context.progress.state);
  if (context.progress.mode === 'lean' && (closure || gatewayBDelta) && !hasReviewBaseline(context.progress)) {
    throw new Error('[cc-nexs] no reviewed baseline exists for this plan; record a consolidated Review before test');
  }
  const expectedStates = context.progress.mode === 'hotfix'
    ? (closure || gatewayBDelta ? ['HOTFIX_LOCAL_REVERIFYING', 'HOTFIX_DELTA_REVIEW', 'PARSE_HOTFIX_DELTA_REVIEW'] : ['HOTFIX_LOCAL_VERIFYING', 'HOTFIX_REVIEWING', 'PARSE_HOTFIX_REVIEW'])
    : gatewayBDelta
      ? ['GATEWAY_B_LOCAL_REVERIFYING', 'GATEWAY_B_DELTA_REVIEW', 'PARSE_GATEWAY_B_DELTA_REVIEW']
      : closure
        ? ['LOCAL_REVERIFYING', 'REVIEW_CLOSURE', 'PARSE_REVIEW_CLOSURE']
        : ['RELEASE_PENDING_HUMAN', 'LOCAL_VERIFYING', 'CONSOLIDATED_REVIEW', 'PARSE_CONSOLIDATED_REVIEW', 'TEST_VERIFIED', 'TEST_DEPLOYED_NEEDS_MANUAL_VERIFY'];
  if (!firstReviewOnRepair && !expectedStates.includes(context.progress.state)) {
    throw new Error(`[cc-nexs] ${closure ? 'review closure' : 'consolidated review'} requires ${expectedStates.join(' or ')}, found ${context.progress.state}`);
  }
  const localChecks = extractLocalVerificationChecks(scope);
  assertRecordedLocalVerification(context.progress, { source: context.source, fingerprint: candidateFingerprint(context.source), expectedChecks: localChecks });
  if (!documentFindings) {
    throw new Error('[cc-nexs] a new Review requires stored panel results; record it with --document-findings');
  }
  const featureDir = dirname(context.progressFile);
  const document = context.progress.mode === 'hotfix' ? resolveHotfixDocument(context.progress, featureDir) : join(featureDir, 'plan.md');
  const round = gatewayBDelta ? 'gateway-b-delta' : closure ? 'closure' : 'consolidated';
  const runtime = detectRuntime();
  const panel = resolveReviewPanel(context.config.mergedReview, runtime);
  const findings = readReviewFindings(readFileSync(document, 'utf8'), { round, source: context.source, panel, notReproduced });
  assertReviewerResults(context, round, findings, runtime);
  blockingFindings = findings.blockingFindings;
  status = blockingFindings.length > 0 ? 'blocked' : 'passed';
  return recordConsolidatedReview(context.progressFile, {
    source: context.source,
    status,
    blockingFindings,
    findings,
    closure: context.progress.mode === 'hotfix' ? (closure || gatewayBDelta) : closure,
    gatewayBDelta: context.progress.mode === 'hotfix' ? false : gatewayBDelta,
    actor: context.progress.mode === 'hotfix' ? 'hotfix-reviewer' : 'lean-reviewer',
    expectedRevision: context.progress.revision,
  });
}

export function recordLeanPlanReview({ cwd = process.cwd(), featureId, progressPath = null, status, blockingFindings = [], reason = null } = {}) {
  const progressFile = resolveFeatureProgress({ cwd, featureId, progressPath });
  const progress = readProgressV2(progressFile);
  // A passing or skipped review is checked as Gateway A will check it; a blocked one
  // records the problem so the Planner corrects it.
  const binding = status === 'blocked'
    ? planApprovalBinding(dirname(progressFile), { requireRiskTier: true, requireDeliveryLane: true })
    : assertGatewayAPlanContract({ progressFile, progress });
  assertPlanReviewHandoff(progress, binding);
  const policy = planReviewPolicy(binding, progress.plan_review);
  const carried = status === 'skipped' && policy === 'carry';
  if (status === 'skipped' && policy === 'required') {
    throw new Error(`[cc-nexs] a ${binding.risk_tier} plan requires an independent plan review; it may skip a re-review only when the requirements, task table and classification lines are unchanged since a passed review`);
  }
  const after = recordPlanReview(progressFile, {
    planSha256: binding.combined_sha256, reviewScopeSha256: binding.review_scope_sha256, carried, status, blockingFindings, reason, expectedRevision: progress.revision,
  });
  const markdown = join(dirname(progressFile), 'progress.md');
  if (after.state !== progress.state && existsSync(markdown)) {
    transitionMarkdown(markdown, { from: progress.state, to: after.state, reason: `plan review: ${status}` });
  }
  return { kind: 'plan-review', feature: after.feature, status, rounds: after.plan_review.rounds, state: after.state, progressFile };
}
