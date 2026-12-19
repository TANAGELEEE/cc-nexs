import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { resolveFeatureProgress } from './approval-command.mjs';
import { transitionMarkdown } from './progress-io.mjs';
import { extractApprovalScope } from './plan-contract.mjs';
import { extractHotfixScope, resolveHotfixDocument } from './hotfix-contract.mjs';
import { appendProgressEvent, deferredChecksForAttempt, readProgressV2, recordTestVerification } from './progress-v2.mjs';
import { preflightTestRelease, readFeatureConfig } from './test-release.mjs';
import { acceptanceCheckIds, insertVerificationSection, mergeShardResults, renderShardedVerification } from './verification-shards.mjs';
import { adoptContainingRevisions, assertCheckEvidence, assertVerificationIdentity, verificationCoverage, verificationDecisions, verificationScopeHash } from './verification-evidence.mjs';
import { resolveDeployedRevision } from './git-custodian.mjs';
import { mergeVerifierResults, renderPanelVerification, resolveVerifyPanel, verificationStrategy, verifyPanelModels } from './verification-panel.mjs';
import { findWorkspaceRoot, loadCandidateConfig } from './candidate-context.mjs';
import { resolveFeatureModelRouting } from './model-routing.mjs';
import { detectRuntime, resolveRoleRuntime } from './runtime-resolver.mjs';

export function recordEnvironmentVerification({ cwd = process.cwd(), featureId, progressPath = null, status, attemptId = null, evidence = [], shards = null, verifiers = null, confirmations = [], runtime = detectRuntime() } = {}) {
  const progressFile = resolveFeatureProgress({ cwd, featureId, progressPath });
  const before = readProgressV2(progressFile);
  const context = preflightTestRelease({
    cwd,
    featureId,
    progressPath,
    hotfix: before.mode === 'hotfix',
    verification: true,
  });
  const progress = context.progress;
  const expectedStates = progress.mode === 'hotfix'
    ? ['HOTFIX_TEST_RELEASE', 'HOTFIX_TEST_VERIFYING', 'PARSE_HOTFIX_TEST', 'HOTFIX_TEST_DEPLOYED_NEEDS_MANUAL_VERIFY']
    : ['TEST_RELEASE', 'TEST_VERIFYING', 'PARSE_TEST_VERIFY', 'TEST_DEPLOYED_NEEDS_MANUAL_VERIFY'];
  if (!expectedStates.includes(progress.state)) {
    throw new Error(`[cc-nexs] environment verification requires an active test-verifying state, found ${progress.mode}/${progress.state}`);
  }
  const attempt = progress.delivery?.test?.attempts?.at(-1);
  if (!attempt) throw new Error('[cc-nexs] no test release attempt is available');
  if (!attemptId || attempt.id !== attemptId || attempt.invalidated_at) {
    throw new Error('[cc-nexs] specify --attempt with the latest deployed attempt ID from verify-panel');
  }
  if (JSON.stringify(sortedObject(attempt.source)) !== JSON.stringify(sortedObject(context.source))) {
    throw new Error('[cc-nexs] test verification candidate no longer matches the current immutable refs');
  }
  if (!['succeeded', 'deployed_needs_manual_verification'].includes(attempt.status)) {
    throw new Error(`[cc-nexs] test release attempt must be deployed before verification, found ${attempt.status}`);
  }
  if (!attempt.environment_revision) throw new Error('[cc-nexs] test verification requires an environment_revision');
  const planFile = join(dirname(progressFile), 'plan.md');
  const { scope, requiredChecks, deferred, completed } = acceptanceMatrix(progress, progressFile);
  const config = loadCandidateConfig(context.workspaceRoot);
  const panel = verificationPanel(config, progress, progressFile, runtime);
  const submitted = [
    ...evidence, ...confirmations, ...(shards || []), ...(verifiers || []),
    ...(shards || []).flatMap(shard => shard?.evidence || []),
    ...(verifiers || []).flatMap(verifier => verifier?.checks || []),
  ];
  adoptContainingRevisions(attempt, submitted, (repositoryId, revision, integrationCommit) => {
    const repository = context.deployRepositories.find((item) => item.id === repositoryId);
    try { return repository ? resolveDeployedRevision({ repo: repository.repo, targetBranch: repository.targetBranch, revision, integrationCommit }) : null; }
    catch { return null; }
  });
  assertVerificationIdentity(attempt, submitted, verificationScopeHash(progress));
  if (panel.length && !verifiers && status !== 'manual_required') {
    throw new Error('[cc-nexs] a configured verification panel requires --verifier-json for each member');
  }
  if (shards) {
    if (status || evidence.length > 0) throw new Error('[cc-nexs] sharded verification derives status and evidence; do not pass --passed, --blocked, --manual-required, or --evidence');
    if (progress.mode !== 'lean') throw new Error('[cc-nexs] sharded verification applies to Lean only');
    const merged = mergeShardResults(shards, { requiredChecks });
    status = merged.status;
    evidence = merged.evidence;
  }
  let panelResult = null;
  if (verifiers) {
    if (shards || status || evidence.length > 0) throw new Error('[cc-nexs] a verification panel derives status and evidence; do not combine --verifier-json with --shard-json, a status flag, or --evidence');
    panelResult = mergeVerifierResults(verifiers, { requiredChecks, confirmations, panel, strategy: verificationStrategy(config.mergedVerify) });
    status = panelResult.status;
    evidence = panelResult.evidence;
  }
  if (!Array.isArray(evidence) || evidence.length === 0) throw new Error('[cc-nexs] test verification requires at least one evidence item');
  const result = ['passed', 'blocked', 'manual_required'].includes(status) ? status : null;
  if (!result) throw new Error('[cc-nexs] verification status must be passed, blocked, or manual_required');
  // A blocked sibling takes priority over a missing input. Keep that input
  // as an explained, unexecuted check alongside the failure in the same round.
  const decisions = panelResult ? panelResult.rows.map((row) => row.decision) : evidence.map(item => {
    if (result !== 'blocked' || item?.type !== 'human_input_required') return item;
    assertBlockerDetails(item);
    const { type, ...details } = item;
    return { ...details, result: 'not_run' };
  });
  if (result !== 'manual_required' && completed.length) {
    const reported = new Set(decisions.map(row => row.check));
    const keep = new Set(completed.filter(row => !reported.has(row.check)).map(row => row.check));
    decisions.push(...completed.filter(row => keep.has(row.check)));
    evidence = [...attempt.supplement.evidence.filter(row => keep.has(row.check)), ...evidence];
  }
  assertVerificationBlocker(result, evidence, decisions);
  if (result === 'blocked') assertCompleteFailureRecord(decisions, requiredChecks);
  const coverage = result === 'manual_required' ? null
    : verificationCoverage({ progress, scope, requiredChecks, deferred, decisions, status: result });
  const actor = progress.mode === 'hotfix' ? 'hotfix-verifier' : progress.mode === 'lean' ? 'lean-verifier' : 'verifier';
  let after = recordTestVerification(progressFile, { attemptId: attempt.id, result, evidence, actor, coverage, models: panelResult?.models, runtime, expectedRevision: progress.revision });
  if (shards) {
    const section = renderShardedVerification({ attemptId: attempt.id, environmentRevision: attempt.environment_revision, status: result, evidence });
    writeFileSync(planFile, insertVerificationSection(readFileSync(planFile, 'utf8'), section));
  }
  if (panelResult) {
    const section = renderPanelVerification({ attemptId: attempt.id, environmentRevision: attempt.environment_revision, status: result, rows: panelResult.rows, models: panelResult.models });
    const document = verificationDocument(progress, progressFile);
    writeFileSync(document, insertVerificationSection(readFileSync(document, 'utf8'), section));
  }
  // Persist the next actionable state before returning, including on a forked run.
  const target = verificationResultState(progress.mode, result);
  if (target && after.state !== target) {
    const from = after.state;
    after = appendProgressEvent(progressFile, {
      type: 'delivery.test.verification_reconciled', from, to: target, expectedRevision: after.revision,
      actor, data: { attempt: attempt.id, result },
    });
    const markdown = join(dirname(progressFile), 'progress.md');
    if (existsSync(markdown)) transitionMarkdown(markdown, { from, to: target, reason: result });
  }
  return { kind: 'test-verification', feature: after.feature, status: result, attempt: attempt.id, coverage, progressFile, progress: after };
}

export function assertVerificationBlocker(result, evidence, decisions = evidence) {
  if (result !== 'manual_required') return;
  const blockers = evidence.filter((item) => item?.type === 'human_input_required');
  if (!blockers.length) throw new Error('[cc-nexs] manual_required needs human_input_required evidence; unfinished automated verification must continue');
  for (const blocker of blockers) assertBlockerDetails(blocker);
  // Every input the round asks for is a typed blocker, so it is checked and shown to the user.
  // A panel decision repeats a Verifier's request. The check ID alone cannot
  // establish that a different request on the same check was validated.
  const requestKey = item => JSON.stringify([item.check, item.verifier, item.required_input, item.cause]);
  const asked = new Set(blockers.map(requestKey));
  const untyped = decisions.filter((item) => item?.type !== 'human_input_required' && item?.result === 'not_run'
    && typeof item.required_input === 'string' && item.required_input.trim() && !asked.has(requestKey(item)));
  if (untyped.length) {
    throw new Error(`[cc-nexs] record each input request as human_input_required with its cause: ${untyped.map((item) => item.check).join(', ')}`);
  }
  for (const item of decisions) {
    if (item?.result === 'failed') throw new Error('[cc-nexs] a product failure requires a blocked result, even when another check needs human input');
    if (item?.type !== 'human_input_required') assertCheckEvidence(item);
  }
}

const HUMAN_BLOCKER_CAUSES = ['user_sign_in', 'environment_unavailable', 'outside_authorization', 'pre_existing_defect'];
const BLOCKER_ACTION = { user_sign_in: 'sign_in', environment_unavailable: 'restore_service' };
const SETUP_REQUESTS = [
  /\b(?:register|sign[ -]?up|create (?:a |an )?(?:new )?(?:test )?account)\b/i,
  /\b(?:(?:add|grant|supply) (?:\d+ )?(?:test )?credits?|top[ -]?up|recharge)\b/i,
  /\b(?:(?:create|prepare|provide|load|seed) (?:test )?fixtures?|seed (?:test )?data)\b/i,
  /註冊|注册|(?:建立|創建|创建|新增|開通|开通)(?:一[個个])?(?:測試|测试)?[帳账][號号戶户]/,
  /(?:加|補|补|充|發放|发放)\s*\d*\s*[積积]分|充值|(?:建立|準備|准备|寫入|写入|提供|新增|导入|匯入)[種种]子/,
];

// Older Verifiers only supply prose. Check requests to perform setup, allowing
// service names and descriptions of what the Verifier will do after access.
function requestsTestSetup(input) {
  const [request] = input.split(/\bso (?:that )?(?:I|we|the verifier)\b|\bfor (?:me|us|the verifier) to\b|以便|[讓让由](?:我|驗收|验收)/i, 1);
  return request.split(/[,，;；並并]|\b(?:and|then)\b/i).some(clause => {
    const [action] = clause.split(/\b(?:sign[ -]?in|log[ -]?in|restore|restart)\b|登入|登[錄录]|恢[復复]|重[啟启]|修[復复]/i, 1);
    return SETUP_REQUESTS.some(pattern => pattern.test(action));
  });
}

function assertBlockerDetails(blocker) {
  if (blocker.result !== undefined && blocker.result !== 'not_run') {
    throw new Error('[cc-nexs] a human_input_required check can only be not_run');
  }
  if (['check', 'reason', 'attempted', 'required_input', 'resume_action']
    .some(field => typeof blocker[field] !== 'string' || !blocker[field].trim())) {
    throw new Error('[cc-nexs] manual_required needs human_input_required evidence with check, reason, attempted, required_input and resume_action; unfinished automated verification must continue');
  }
  // Only blockers the task cannot clear itself stop for the user. Test accounts, credits,
  // fixtures and paid test calls are the Verifier's to prepare; a candidate fault is a failure.
  if (!HUMAN_BLOCKER_CAUSES.includes(blocker.cause)) {
    throw new Error(`[cc-nexs] human_input_required needs cause ${HUMAN_BLOCKER_CAUSES.join(', ')}: a sign-in only the user holds, an unavailable test environment or verification tool, an action the project's standing test authorization excludes, or a pre-existing defect; within that authorization prepare accounts, credits, fixtures and paid test calls yourself and report candidate faults as failures`);
  }
  const expectedAction = BLOCKER_ACTION[blocker.cause];
  if (expectedAction && blocker.requested_action !== undefined && blocker.requested_action !== expectedAction) {
    throw new Error('[cc-nexs] ' + blocker.cause + ' requires requested_action ' + expectedAction);
  }
  if (expectedAction && requestsTestSetup(blocker.required_input)) {
    throw new Error(`[cc-nexs] ${blocker.check} asks for test accounts, credits or fixtures; prepare them within the project's standing test authorization, or use cause outside_authorization when that authorization excludes them`);
  }
  if (blocker.cause === 'pre_existing_defect') {
    if (['baseline_commit', 'baseline_proof', 'candidate_proof', 'impact', 'alternative_attempted', 'tracking', 'review_proof']
      .some(field => typeof blocker[field] !== 'string' || !blocker[field].trim())
      || !/^[a-f0-9]{40,64}$/i.test(blocker.baseline_commit)) {
      throw new Error('[cc-nexs] pre_existing_defect requires baseline commit/reproduction, candidate reproduction, impact, alternative attempt, tracking and independent review proof');
    }
  }
}

// A failed verification goes to one repair round, so it must report the whole
// matrix: every TV check and every check deferred from local verification, each passed,
// failed, not_run (with why, and which failure blocks it or what input it needs), or
// waived by the user. A run that stops at the first failure is refused.
export function assertCompleteFailureRecord(evidence, requiredChecks) {
  const byCheck = new Map();
  for (const item of evidence) {
    if (!item || typeof item !== 'object' || item.type === 'human_input_required') continue;
    if (typeof item.check !== 'string' || !item.check.trim()) continue;
    assertCheckEvidence(item);
    if (byCheck.has(item.check)) throw new Error(`[cc-nexs] duplicate test verification check: ${item.check}`);
    if (item.result === 'not_run') {
      const why = typeof item.reason === 'string' && item.reason.trim();
      const cause = (typeof item.blocked_by === 'string' && item.blocked_by.trim()) || (typeof item.required_input === 'string' && item.required_input.trim());
      if (!why || !cause) throw new Error(`[cc-nexs] test verification ${item.check}: not_run needs reason and blocked_by (the failed check that prevents it) or required_input`);
    }
    byCheck.set(item.check.trim(), item);
  }
  if (![...byCheck.values()].some((item) => item.result === 'failed')) {
    throw new Error('[cc-nexs] a blocked test verification needs at least one failed check');
  }
  const missing = [...new Set(requiredChecks)].filter((check) => !byCheck.has(check));
  if (missing.length) {
    throw new Error(`[cc-nexs] a blocked test verification must report every check before the repair round; missing: ${missing.join(', ')}. Run the remaining checks (not_run with blocked_by when an earlier failure prevents one)`);
  }
  for (const item of byCheck.values()) {
    if (item.result === 'not_run' && item.blocked_by && !(byCheck.get(item.blocked_by.trim())?.result === 'failed')) {
      throw new Error(`[cc-nexs] test verification ${item.check}: blocked_by ${item.blocked_by} names no failed check in this run`);
    }
  }
}

export function verificationResultState(mode, result) {
  if (result === 'manual_required') return mode === 'hotfix' ? 'HOTFIX_TEST_DEPLOYED_NEEDS_MANUAL_VERIFY' : 'TEST_DEPLOYED_NEEDS_MANUAL_VERIFY';
  if (mode === 'lean') return result === 'passed' ? 'TEST_VERIFIED' : 'TEST_VERIFY_FAILED';
  if (mode === 'hotfix') return result === 'passed' ? 'HOTFIX_TEST_VERIFIED' : 'HOTFIX_TEST_FAILED';
  return null;
}

function sortedObject(value) {
  return Object.fromEntries(Object.entries(value || {}).sort(([left], [right]) => left.localeCompare(right)));
}

// Lean keeps its acceptance matrix in plan.md; a Hotfix in its BUG document.
function verificationDocument(progress, progressFile) {
  return progress.mode === 'hotfix' ? resolveHotfixDocument(progress, dirname(progressFile)) : join(dirname(progressFile), 'plan.md');
}

function acceptanceMatrix(progress, progressFile) {
  const text = readFileSync(verificationDocument(progress, progressFile), 'utf8');
  const scope = progress.mode === 'hotfix' ? extractHotfixScope(text).raw : extractApprovalScope(text);
  // Older BUG documents sometimes put the matrix before the evidence section
  // outside HOTFIX-SCOPE. Never turn previous panel output into new obligations.
  let checks = acceptanceCheckIds(scope);
  if (progress.mode === 'hotfix' && !checks.length) {
    checks = acceptanceCheckIds(text.split(/^##\s+(?:Test 环境验收|Test 環境驗收|Test Environment Acceptance)\s*$/m)[0]);
  }
  const attempt = progress.delivery?.test?.attempts?.at(-1);
  const deferred = deferredChecksForAttempt(progress, attempt).map((item) => item.check);
  const matrix = [...new Set([...checks, ...deferred])];
  const saved = attempt?.supplement?.evidence || [];
  const completed = verificationDecisions(saved).filter(row => matrix.includes(row.check)
    && ['passed', 'carried', 'waived'].includes(row.result) && (!deferred.includes(row.check) || row.result === 'passed'));
  return { scope, deferred, completed, requiredChecks: matrix.filter(check => !completed.some(row => row.check === check)) };
}

// Dispatch and receipt validation use the same selection, including feature
// overrides and runtime-specific profile fallbacks. Unpinned roles stay adaptive.
function verificationPanel(config, progress, progressFile, runtime) {
  const panel = resolveVerifyPanel(config.mergedVerify, runtime);
  if (!panel.length) return [];
  const featureConfig = readFeatureConfig(progressFile);
  const role = `${progress.mode}-verifier`;
  const planText = progress.mode === 'lean' ? readFileSync(verificationDocument(progress, progressFile), 'utf8') : '';
  const options = { models: config.mergedModels, featureConfig, progress, planText };
  const { models } = resolveFeatureModelRouting(options);
  let roleSelection = null;
  if (config.preset?.roles?.definitions?.[role]) {
    const resolved = resolveRoleRuntime(config.preset, role, runtime, options);
    if (resolved.model !== 'inherit') {
      roleSelection = { model: resolved.model, effort: resolved.effort, fallback_models: resolved.fallback_models,
        source: resolved.model_routing.feature_override ? 'feature' : 'role' };
    }
  }
  return verifyPanelModels(panel, { runtime, models, roleSelection });
}

// Which Verifiers to dispatch on the same matrix and revision, and on which models.
export function verifyPanelStatus({ cwd = process.cwd(), featureId, progressPath = null, runtime = detectRuntime() } = {}) {
  const progressFile = resolveFeatureProgress({ cwd, featureId, progressPath });
  const config = loadCandidateConfig(findWorkspaceRoot(cwd, progressFile));
  const progress = readProgressV2(progressFile);
  const latest = progress.delivery?.test?.attempts?.at(-1);
  const attempt = latest && !latest.invalidated_at && latest.environment_revision ? latest : null;
  return {
    kind: 'verify-panel', feature: progress.feature, runtime,
    attempt: attempt?.id || null, environment_revision: attempt?.environment_revision || null,
    candidate_fingerprint: attempt?.fingerprint || null, scope_sha256: verificationScopeHash(progress),
    verifiers: verificationPanel(config, progress, progressFile, runtime),
    strategy: verificationStrategy(config.mergedVerify),
    checks: acceptanceMatrix(progress, progressFile).requiredChecks,
  };
}
