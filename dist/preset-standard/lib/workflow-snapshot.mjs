import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { assertGatewayAPlanContract, resolveFeatureProgress } from './approval-command.mjs';
import { findWorkspaceRoot, loadCandidateConfig, resolveCandidateContext } from './candidate-context.mjs';
import { assertPlanReviewHandoff, planReviewPolicy } from './plan-contract.mjs';
import { transitionMarkdown } from './progress-io.mjs';
import { appendMutationEvent, appendProgressEvent, candidateFingerprint, readProgressV2, retireAcceptance, writeProgressV2 } from './progress-v2.mjs';
import { isAllowedTransition, isRecoveredRepairState, nextStep } from './state-machine.mjs';
import { hasReviewBaseline, reviewRequirement, reviewSatisfied } from './review-policy.mjs';
import { reviewCarried } from './review-carry.mjs';
import { baseSyncCarryReady, provenBaseSyncCarry } from './base-sync-carry.mjs';
import { assertRecordedLocalVerification, extractLocalVerificationChecks } from './local-evidence.mjs';
import { assertReleaseExceptionCurrent } from './release-exception.mjs';
import { assertReleaseAcceptance, derivedBinding } from './release-evidence.mjs';
import { unresolvedAmendment } from './plan-paths.mjs';
import { releaseScope } from './release-scope.mjs';
import { acquireTestReleaseLock, readFeatureConfig, resolveTestReleasePolicy } from './test-release.mjs';
import { taskFilesDir } from './verify-artifacts.mjs';

/** Build the nextStep() input that commands/run.md describes, from authoritative progress and config. */
export function buildWorkflowSnapshot({ cwd = process.cwd(), featureId, progressPath = null, noAutoTestRelease = false } = {}) {
  if (!featureId) throw new Error('feature id is required');
  const progressFile = resolveFeatureProgress({ cwd, featureId, progressPath });
  let projectRoot = cwd;
  try { projectRoot = findWorkspaceRoot(cwd, progressFile); } catch {}
  const config = loadCandidateConfig(projectRoot);
  const progress = readProgressV2(progressFile);
  const featureConfig = readFeatureConfig(progressFile);
  const mode = progress.mode;

  const persistedPolicy = resolveTestReleasePolicy({
    progress,
    featureConfig,
    configured: config.mergedWorkflow?.test_release?.policy,
    configuredOverride: config.project?.workflow?.test_release?.policy ?? config.overlay?.workflow?.test_release?.policy,
  });
  const latestLocalAttempt = progress.local_verification?.attempts?.at(-1);
  const fingerprint = progress.local_verification?.candidate_fingerprint;
  const exactLocal = Boolean(fingerprint && latestLocalAttempt?.fingerprint === fingerprint);
  const exactRecordedReview = exactLocal && ['passed', 'blocked'].includes(progress.review?.status)
    && progress.review?.candidate_fingerprint === fingerprint;
  const testAttempts = progress.delivery?.test?.attempts || [];
  const reviewNeed = reviewRequirement(progress, config.mergedReview);
  const workflow = {
    amendment: unresolvedAmendment(progress),
    plan_approved: progress.gates?.plan?.approved === true,
    delivery_lane: progress.gates?.plan?.binding?.delivery_lane || 'standard',
    release_approved: progress.gates?.release?.approved === true,
    hotfix: progress.hotfix ? {
      ...progress.hotfix,
      review_required: reviewNeed.required,
      delta_attempts: progress.review?.closure_attempts || 0,
    } : null,
    local_verification: {
      status: progress.local_verification?.status || 'idle',
      context: progress.local_verification?.context || null,
      // Committing a repair clears the context; the failed attempt keeps where it came from.
      last_context: latestLocalAttempt?.context || null,
      exact: exactLocal && latestLocalAttempt.status === progress.local_verification.status,
    },
    review: {
      status: progress.review?.status || 'idle',
      exact: exactRecordedReview,
      has_baseline: hasReviewBaseline(progress),
      round: exactRecordedReview ? progress.review_baseline?.round : null,
      closure_attempts: progress.review?.closure_attempts || 0,
      gateway_b_delta_attempts: progress.review?.gateway_b_delta_attempts || 0,
      required: reviewNeed.required,
      required_reasons: reviewNeed.reasons,
      carried: reviewCarried(progress, progress.local_verification?.candidate_fingerprint),
    },
    test_release: {
      policy: noAutoTestRelease ? 'manual' : persistedPolicy,
      status: progress.delivery?.test?.status || 'idle',
      exact: Boolean(fingerprint && testAttempts.at(-1)?.fingerprint === fingerprint && !testAttempts.at(-1)?.invalidated_at),
      attempt: testAttempts.filter((item) => item.deployment && item.environment_revision).length,
      prerequisites_met: true,
    },
    base_release: {
      status: progress.delivery?.base?.status || 'idle',
      attempt: progress.delivery?.base?.attempts?.length || 0,
    },
    base_sync: { carried: baseSyncCarryReady(progress), approved: Boolean(progress.base_sync?.release_gate) },
    derived_binding: progress.gates?.plan?.binding?.derived_binding === 'before-final-test'
      ? { mode: 'before-final-test', status: derivedBinding(progress, fingerprint) ? 'bound' : 'pending' }
      : null,
  };
  // Every step before Gateway A checks the plan as approval would, so a plan it
  // would reject goes back to the Planner before a review is recorded or the human is asked.
  const planStates = ['PLANNING', 'PLAN_REVIEWING', 'PARSE_PLAN_REVIEW', ...(workflow.plan_approved ? [] : ['PLAN_PENDING_HUMAN'])];
  if (mode === 'lean' && planStates.includes(progress.state)) {
    const directory = dirname(progressFile);
    if (existsSync(join(directory, 'plan.md')) && existsSync(join(directory, 'requirements.md'))) {
      try {
        const binding = assertGatewayAPlanContract({ progressFile, progress });
        workflow.plan_sha256 = binding.combined_sha256;
        assertPlanReviewHandoff(progress, binding);
        if (progress.state === 'PLANNING') workflow.plan_review = planReviewPolicy(binding, progress.plan_review);
        else if (progress.state === 'PLAN_PENDING_HUMAN' && progress.plan_review?.plan_sha256 && progress.plan_review.plan_sha256 !== binding.combined_sha256) {
          workflow.plan_issue = 'the plan changed after its review; return to PLANNING so the corrected plan is reviewed before approval';
        }
      } catch (error) {
        workflow.plan_issue = error.message;
      }
    }
  }
  // Only the recovery paired with this entry into repair can hold it open.
  const entered = progress.events.findLastIndex(event => event.to);
  const recovery = progress.events[entered - 1];
  workflow.repair_pending = Boolean(isRecoveredRepairState(progress.state) && fingerprint
    && recovery?.type === 'state.recovery_authorized' && recovery.data?.to === progress.state
    && progress.events[entered].to === progress.state && recovery.data.candidate === fingerprint);
  const modeConfig = config.preset?.modes?.[mode];
  return {
    progressFile,
    feature: progress.feature,
    revision: progress.revision,
    input: {
      state: progress.state,
      counters: progress.counters || {},
      thresholds: {
        ...config.mergedThresholds, ...modeConfig?.thresholds_override,
        ...config.overlay?.workflow?.thresholds, ...config.overlay?.modes?.[mode]?.thresholds_override,
        ...config.project?.workflow?.thresholds, ...config.project?.thresholds,
      },
      enabledRoles: modeConfig?.enabled || config.preset?.roles?.enabled || [],
      humanGateApproved: workflow.plan_approved,
      workflow,
      mode,
    },
  };
}

// Event types the controllers write. Anything else in the ledger was written around them
// (a script importing controller modules), and the state it claims was never checked.
const CONTROLLER_EVENT = /^(?:state\.(?:transition|recovery_authorized)|gate\.[a-z_.]+|plan\.(?:reviewed|amendment_requested|amendment_reviewed)|review\.[a-z_]+|local_verification\.[a-z_]+|repository\.candidate_(?:prepared|recorded)|workspace\.worktrees_(?:created|relocated)|base\.(?:synced|sync_carry_recorded|sync_carry_completed)|derived\.bound|counters\.updated|migration\.[a-z_]+|hotfix\.(?:scope_[a-z_]+|promoted_to_lean)|delivery\.base\.[a-z_]+|delivery\.test\.(?:started|awaiting_receipt|deploying|succeeded|failed|merge_conflict|merge_conflict_resolved|conflicts_auto_resolved|receipt_recovery|repository_integrated|retry_requested|target_advanced|target_changed|target_shared|verification_[a-z_]+))$/;

export function unrecognizedEvents(progress) {
  return [...new Set((progress.events || []).map((event) => event.type).filter((type) => !CONTROLLER_EVENT.test(type)))];
}

export function featureStatus(options = {}) {
  const snapshot = buildWorkflowSnapshot(options);
  const progress = readProgressV2(snapshot.progressFile);
  if (progress.revision !== snapshot.revision) throw new Error('[cc-nexs] stale progress snapshot; reload status');
  const milestones = deliveryMilestones(progress, snapshot.input.workflow.review);
  let taskFiles = null;
  try { taskFiles = taskFilesDir(findWorkspaceRoot(options.cwd || process.cwd(), snapshot.progressFile), snapshot.feature.id); } catch {}
  const postRelease = pendingPostRelease(snapshot.progressFile);
  const next = nextStep(snapshot.input);
  const latest = progress.delivery?.test?.attempts?.at(-1);
  const attempt = latest && !latest.invalidated_at && (snapshot.input.workflow.test_release.exact || baseSyncCarryReady(progress))
    ? { id: latest.id, environment: latest.environment || 'test', status: latest.status, coverage: latest.verification?.coverage } : null;
  return { kind: 'feature-status', ...snapshot, milestones, attempt, taskFiles, postRelease, unrecognizedEvents: unrecognizedEvents(progress), next, hint: actionHint(progress, next) };
}

function actionHint(progress, { action, round, circuitBreaker, issue, policy }) {
  const id = progress.feature.id;
  const test = `release-test ${id}${progress.mode === 'hotfix' ? ' --hotfix' : ''}`;
  if (circuitBreaker) return `Resolve the ${circuitBreaker} circuit breaker before resuming.`;
  switch (action) {
    case 'review_amendment': return `Review the amendment and run record-amendment-review ${id} --amendment ${unresolvedAmendment(progress).id} with the independent result.`;
    case 'request_scope_change': return `The amendment was blocked. Use request-release-changes ${id} --type scope --feedback "<decision needed>" to return to planning.`;
    case 'correct_plan': return issue;
    case 'execute_plan': return `Implement the approved plan, then advance ${id} --from PLAN_APPROVED --to IMPLEMENTING and verify locally.`;
    case 'implement_hotfix': return `Repair the bound BUG, commit the candidate and run verify-local ${id} --advance.`;
    case 'draft_plan': return `Use environment ${id} for assigned repositories, test targets and guides before planning.`;
    case 'bind_hotfix_scope': return `Fill the assigned BUG scope and checks, then run start-hotfix ${id}.`;
    case 'record_plan_review': return `Bind the plan with record-plan-review ${id} (${policy ? '--skipped --reason for an eligible skip, or ' : ''}--passed or --blocked for an independent result).`;
    case 'verify_local': return `verify-local ${id} --advance (without a driver use --preflight, then record the bound command results)`;
    case 'record_review': case 'review_candidate': case 'review_hotfix': case 'review_tested_candidate':
    case 'review_delta': case 'review_hotfix_delta': case 'review_gateway_b_delta': {
      const flag = round === 'gateway-b-delta' || action === 'review_gateway_b_delta' ? ' --gateway-b-delta'
        : round === 'closure' || action.endsWith('_delta') ? ' --closure' : '';
      return `Bind the independent review for this candidate with record-review ${id} --document-findings${flag} --advance`;
    }
    case 'release_test': case 'release_test_hotfix': return test;
    case 'poll_test_release': return `${test} --resume --wait`;
    case 'configure_test_release': return 'Check the test target and release.test.driver before retrying the same task.';
    case 'verify_test': case 'verify_test_regression': case 'verify_hotfix_test': case 'verify_hotfix_regression':
    case 'record_test_verification': return `Check the deployed revision with verify-guides ${id} and bind the results with record-test-verification ${id} --attempt ${progress.delivery.test.attempts.at(-1)?.id || '<attempt>'} --advance`;
    case 'await_plan_approval': return `Await Gateway A authorization for the current plan before approve-plan ${id}.`;
    case 'await_deploy_approval': return 'Automatic test deployment is disabled for this run. Follow the authorized delivery policy.';
    case 'await_release_approval': return `Run base-preflight ${id} before requesting Gateway B. Only approve the tested candidate with explicit authorization.`;
    case 'release_base': return `release-base ${id}`;
    case 'await_human': {
      const blockers = progress.delivery?.test?.attempts?.at(-1)?.verification?.evidence;
      const needed = blockers?.filter(item => item?.type === 'human_input_required') || [];
      if (needed.length && progress.state.endsWith('DEPLOYED_NEEDS_MANUAL_VERIFY')) {
        // Keep each request once, even when several Verifiers need the same input.
        const requests = new Set(needed.map(item => `${item.check}: ${item.required_input} — ${item.resume_action}`));
        return [...requests].join('; ');
      }
      return 'Resolve the recorded blocker before resuming this task.';
    }
    case 'continue': case 'continue_to_test': case 'complete': return `next ${id}`;
    default: return null;
  }
}

// Apply only transitions whose evidence is already recorded. This never runs a
// role, approves a gate, starts CI or merges a branch. Each event is resumable.
export function advanceReadySteps(options = {}) {
  const advanced = [];
  let status = featureStatus(options);
  let context;
  while (true) {
    const { input, next, revision, progressFile } = status;
    const from = input.state;
    const to = next.next;
    if (from === to || next.role || next.circuitBreaker ||
      !['continue', 'continue_to_test', 'await_release_approval', 'release_base', 'complete'].includes(next.action)) break;
    if (advanced.includes(to)) throw new Error(`[cc-nexs] automatic transition cycle at ${to}`);
    if (from === 'PLAN_PENDING_HUMAN') {
      releaseScope(readProgressV2(progressFile), progressFile);
    } else {
      context ||= resolveCandidateContext({ ...options, progressPath: progressFile });
      if (context.progress.revision !== revision) throw new Error('[cc-nexs] task changed while advancing; resume with next');
      assertTransitionEvidence(context, status);
    }
    const markdown = join(dirname(progressFile), 'progress.md');
    if (!existsSync(markdown)) throw new Error(`[cc-nexs] progress.md not found beside ${progressFile}`);
    const reason = `recorded evidence: ${next.action}`;
    const saved = appendProgressEvent(progressFile, {
      type: 'state.transition', from, to, reason, expectedRevision: revision, data: { automatic: true, action: next.action },
    });
    if (context) context.progress = saved;
    transitionMarkdown(markdown, { from, to, reason });
    advanced.push(to);
    status = featureStatus({ ...options, progressPath: progressFile });
    if (next.stop) break;
  }
  return { ...status, advanced };
}

function assertTransitionEvidence(context, { input, next }) {
  const { progress, progressFile, source } = context;
  const fingerprint = candidateFingerprint(source);
  const local = progress.local_verification;
  const scope = releaseScope(progress, progressFile);
  const expectedChecks = extractLocalVerificationChecks(scope);
  if (local?.candidate_fingerprint !== fingerprint) {
    throw new Error('[cc-nexs] local verification does not match current candidate refs; verify the current candidate');
  }
  if (local.status === 'failed' && input.workflow.local_verification.exact && /(?:_FAILED|HOTFIX_IMPLEMENTED)$/.test(next.next)) return;
  assertRecordedLocalVerification(progress, { source, fingerprint, expectedChecks });
  const carry = input.workflow.base_sync.carried && provenBaseSyncCarry(context, { expectedChecks });
  const tested = carry ? carry.from_fingerprint : fingerprint;
  const reviewed = carry ? { ...progress, review: carry.review } : progress;
  if (next.next.endsWith('CANDIDATE_READY') || next.next.endsWith('TEST_RELEASE')
    || ['await_release_approval', 'release_base', 'complete'].includes(next.action)) {
    if (!reviewSatisfied(reviewed, tested, input.workflow.review)) {
      throw new Error('[cc-nexs] record a passing Review for this candidate before proceeding');
    }
  }
  const gate = progress.gates?.release?.approved ? progress.gates.release : carry?.release_gate;
  if (['release_base', 'complete'].includes(next.action) &&
      (!gate?.approved || ![tested, fingerprint].includes(gate.binding?.candidate_fingerprint))) {
    throw new Error('[cc-nexs] release approval is missing or belongs to another candidate');
  }
  if (next.action === 'release_base' && gate.binding.test_exception) {
    assertReleaseExceptionCurrent(progress, gate.binding, context.config.mergedReview);
  }
  if (next.next.endsWith('TEST_VERIFIED') || next.action === 'await_release_approval'
    || (next.action === 'release_base' && !gate.binding.test_exception)) {
    const attempt = progress.delivery.test.attempts.at(-1);
    if (attempt?.fingerprint !== tested || attempt.invalidated_at || attempt.status !== 'verified'
      || attempt.verification?.result !== 'passed' || !attempt.environment_revision || !attempt.deployment) {
      throw new Error('[cc-nexs] record test verification for the deployed candidate before Gateway B');
    }
    if (['await_release_approval', 'release_base'].includes(next.action)) {
      assertReleaseAcceptance(progress, attempt, { scope, tested, local: fingerprint, binding: gate?.approved ? gate.binding : null });
    }
  }
  if (next.action === 'complete') {
    const attempt = progress.delivery.base.attempts.at(-1);
    if (attempt?.fingerprint !== fingerprint || attempt.status !== 'succeeded') {
      throw new Error('[cc-nexs] completion requires a successful base release for this candidate');
    }
  }
}

// Steps the plan lists for after the base merge (production deploy, data
// rebuild). They are reported, not tracked as states: COMPLETE means merged.
export function postReleaseItems(markdown) {
  const lines = String(markdown).replace(/\r\n/g, '\n').split('\n');
  const start = lines.findIndex((line) => /^##\s+(Post-release|上线后|上線後)/i.test(line));
  if (start < 0) return [];
  const items = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,2}\s/.test(line)) break;
    const match = line.match(/^\s*-\s*\[( |x|X)\]\s+(.+)$/);
    if (match) items.push({ done: match[1] !== ' ', text: match[2].trim() });
  }
  return items;
}

export function pendingPostRelease(progressFile) {
  const plan = join(dirname(progressFile), 'plan.md');
  if (!existsSync(plan)) return [];
  try { return postReleaseItems(readFileSync(plan, 'utf8')).filter((item) => !item.done).map((item) => item.text); } catch { return []; }
}

/** Distance to delivery for the current candidate; attempts of an older candidate do not count. */
export function deliveryMilestones(progress, requirement = reviewRequirement(progress)) {
  const local = progress.local_verification || {};
  const fingerprint = local.candidate_fingerprint || null;
  const latest = progress.delivery?.test?.attempts?.at(-1);
  const attempt = latest && fingerprint && latest.fingerprint === fingerprint && !latest.invalidated_at ? latest : null;
  const deployed = Boolean(attempt?.deployment && attempt?.environment_revision);
  const failedAttempt = attempt?.status === 'failed' || attempt?.status === 'merge_conflict';
  const row = (id, done, blocked, detail = '') => ({ id, status: done ? 'done' : blocked ? 'blocked' : 'pending', ...(detail && !done && { detail }) });
  const review = progress.review || {};
  const reviewed = Boolean(fingerprint && review.candidate_fingerprint === fingerprint);
  const synced = baseSyncCarryReady(progress);
  const carried = reviewCarried(progress, fingerprint) || (synced && Boolean(progress.base_sync.review));
  const reviewRow = !requirement.required ? { id: 'review', status: 'skipped' }
    : carried ? { id: 'review', status: 'carried' }
      : row('review', reviewed && review.status === 'passed', reviewed && review.status === 'blocked');
  const base = progress.delivery?.base?.status || 'idle';
  return [
    progress.mode === 'hotfix'
      ? row('scope', Boolean(progress.hotfix?.scope_binding), false)
      : row('plan', progress.gates?.plan?.approved === true, false),
    row('implementation', Object.values(progress.repositories || {}).some((repository) => repository.candidate?.ref || repository.candidate?.commit), false),
    row('local_verification', ['passed', 'deferred_to_test'].includes(local.status), local.status === 'failed'),
    synced ? { id: 'test_deployment', status: 'carried' } : row('test_deployment', deployed, !deployed && failedAttempt, attempt ? `${attempt.id} ${attempt.status}` : ''),
    synced ? { id: 'test_acceptance', status: 'carried' } : row('test_acceptance', attempt?.status === 'verified', deployed && (failedAttempt || attempt?.status === 'deployed_needs_manual_verification'), attempt && deployed ? `${attempt.id} ${attempt.status}` : ''),
    reviewRow,
    row('base_merge', base === 'succeeded', !['idle', 'running', 'succeeded'].includes(base)),
  ];
}

/** CLI form of the run loop's persist step: move from the captured state to effectiveNext exactly once. */
const MAX_REASON_LENGTH = 300;

// A candidate stuck in test may return to repair or base sync on observed evidence
// without the user: both re-run every later check, Review and gate. Any other recovery,
// including one before the first full Review, needs the user's instruction.
const SELF_RECOVERY = {
  lean: {
    from: ['TEST_RELEASE', 'TEST_RELEASE_BLOCKED', 'TEST_VERIFYING', 'TEST_DEPLOYED_NEEDS_MANUAL_VERIFY'],
    to: ['TEST_FIXING', 'BASE_CHANGED'],
  },
  hotfix: {
    from: ['HOTFIX_TEST_RELEASE', 'HOTFIX_TEST_RELEASE_BLOCKED', 'HOTFIX_TEST_VERIFYING', 'HOTFIX_TEST_DEPLOYED_NEEDS_MANUAL_VERIFY'],
    to: ['HOTFIX_FIXING', 'HOTFIX_BASE_CHANGED'],
  },
};

function selfRecoveryRefusal(status, progress, from, to) {
  const rule = SELF_RECOVERY[status.input.mode];
  if (!rule?.from.includes(from) || !rule.to.includes(to)) {
    return `--recover from ${from} to ${to} requires --authorization-evidence with the user's actual instruction; without it only a candidate stuck in test may return to repair or base sync`;
  }
  const review = status.input.workflow.review;
  const fullReview = status.input.mode === 'lean' ? hasReviewBaseline(progress) : Boolean(progress.review_baseline?.fingerprint);
  if (review.required && !review.carried && !fullReview) return 'the candidate has no full Review yet; a recovery past it requires --authorization-evidence with the user\'s actual instruction';
  return null;
}

export function advanceFeatureState({ cwd = process.cwd(), featureId, progressPath = null, from, to, reason = '', recover = false, authorizationEvidence = '' } = {}) {
  if (!from || !to) throw new Error('advance requires --from <state> and --to <state>');
  if (String(reason).length > MAX_REASON_LENGTH) {
    throw new Error(`[cc-nexs] advance --reason must be at most ${MAX_REASON_LENGTH} characters of plain sentences; put details in the plan`);
  }
  if (from === to) throw new Error(`[cc-nexs] advance target equals the current state ${from}; nothing to persist`);
  const status = featureStatus({ cwd, featureId, progressPath });
  const markdown = join(dirname(status.progressFile), 'progress.md');
  if (!existsSync(markdown)) throw new Error(`[cc-nexs] progress.md not found beside ${status.progressFile}`);
  if (from !== status.input.state) throw new Error(`[cc-nexs] state mismatch: expected ${from}, found ${status.input.state}`);
  const evidence = String(authorizationEvidence).trim();
  if (evidence && !recover) throw new Error('[cc-nexs] --authorization-evidence requires --recover to record the authorized move');
  if (to !== 'HUMAN_INTERVENTION' && !recover
      && !(status.next.action === 'correct_plan' && to === status.next.next)
      && (status.next.circuitBreaker || ['record_review', 'record_test_verification', 'correct_plan', 'review_amendment', 'request_scope_change'].includes(status.next.action))) {
    throw new Error(`[cc-nexs] ${status.hint}`);
  }
  // A recovered repair belongs to the Developer until the candidate changes.
  if (status.input.workflow.repair_pending && to !== 'HUMAN_INTERVENTION' && !evidence) {
    throw new Error('[cc-nexs] the recovered repair has not changed the candidate yet; commit the repair before moving on');
  }
  if (!recover && !isAllowedTransition({ mode: status.input.mode, from, to, next: status.next.next, hasBaseline: status.input.workflow.review.has_baseline, reviewRequired: status.input.workflow.review.required && !status.input.workflow.review.carried })) {
    throw new Error(`[cc-nexs] ${from} -> ${to} is not a workflow transition (next: ${status.next.next}). Run the controller for the current step; a return to repair or base sync uses --recover --reason "<observed evidence>"; any other recovery adds --authorization-evidence "<the user's instruction>"`);
  }
  // Ordinary release outcomes also compete with a deployment starting or resuming.
  let unlock = () => {};
  if (recover || /^(?:HOTFIX_)?TEST_(?:RELEASE(?:_BLOCKED)?|MERGE_CONFLICT)$/.test(from)) {
    try { unlock = acquireTestReleaseLock(status.progressFile, { allowStaleRecovery: true }); }
    catch { throw new Error('[cc-nexs] a test release is running for this task; resume it before moving on'); }
  }
  try {
    let recovery = null;
    if (recover) {
      const progress = readProgressV2(status.progressFile);
      if (progress.revision !== status.revision || progress.state !== from) throw new Error('[cc-nexs] the task changed while recovering; resume with next');
      const hotfixState = /(?:^|_)HOTFIX_/.test(to);
      if (status.input.mode === 'lean' ? hotfixState : !(hotfixState || ['INIT', 'HUMAN_INTERVENTION', 'COMPLETE'].includes(to))) {
        throw new Error(`[cc-nexs] ${to} is not a ${status.input.mode} state`);
      }
      if (!evidence) {
        const refusal = selfRecoveryRefusal(status, progress, from, to);
        if (refusal) throw new Error(`[cc-nexs] ${refusal}`);
        if (!String(reason).trim()) throw new Error('[cc-nexs] a recovery to a repair or sync state requires --reason with the observed evidence');
      }
      recovery = {
        candidate: progress.local_verification?.candidate_fingerprint || null,
        ...(evidence ? { authorization_evidence: evidence } : { orchestrator_reason: String(reason).trim() }),
      };
    }
    const data = to === 'PLAN_REVIEWING' && status.input.workflow.plan_sha256 ? { plan_sha256: status.input.workflow.plan_sha256 } : {};
    appendProgressEvent(status.progressFile, { type: 'state.transition', from, to, reason, expectedRevision: status.revision, recovery, data });
    transitionMarkdown(markdown, { from, to, reason });
  } finally { unlock(); }
  const progress = readProgressV2(status.progressFile);
  return {
    kind: 'feature-advance',
    feature: progress.feature,
    from,
    to: progress.state,
    revision: progress.revision,
    expectedNext: status.next.next,
    progressFile: status.progressFile,
  };
}

// Marks that the bind_derived round generated the deferred derived paths into
// the current candidate; later rounds regenerate them like any other source.
export function recordDerivedBinding({ cwd = process.cwd(), featureId, progressPath = null } = {}) {
  if (!featureId) throw new Error('feature id is required');
  const progressFile = resolveFeatureProgress({ cwd, featureId, progressPath });
  const progress = readProgressV2(progressFile);
  if (progress.mode !== 'lean' || progress.gates?.plan?.binding?.derived_binding !== 'before-final-test') {
    throw new Error('[cc-nexs] the approved plan does not defer derived bindings (derived_binding: before-final-test)');
  }
  const result = { kind: 'derived-binding', feature: progress.feature, progressFile };
  const previous = progress.delivery.test.attempts.at(-1);
  const scopeHash = progress.gates.plan.binding.combined_sha256;
  const generated = progress.events.findLast(event => event.type === 'derived.bound' || event.type === 'gate.release.change_requested.scope');
  const repair = generated?.type === 'derived.bound' && generated.data?.scope_sha256 === scopeHash;
  if (!repair && progress.state !== 'TEST_FIXING') {
    throw new Error(`[cc-nexs] record-derived-binding requires the TEST_FIXING bind_derived round, found ${progress.state}`);
  }
  if (!previous || (previous.invalidated_at && !repair) || (!repair && (previous.status !== 'verified'
      || previous.verification?.scope_sha256 !== scopeHash || previous.verification.result !== 'passed'))) {
    throw new Error('[cc-nexs] derived binding requires the verified source attempt for this plan');
  }
  releaseScope(progress, progressFile);
  const { source } = resolveCandidateContext({ cwd, featureId, progressPath: progressFile });
  const fingerprint = candidateFingerprint(source);
  if (derivedBinding(progress, fingerprint)) return { ...result, status: 'bound', alreadyRecorded: true };
  if (!['TEST_FIXING', 'REVIEW_FIXING', 'GATEWAY_B_FIXING'].includes(progress.state)) {
    throw new Error('[cc-nexs] record the generated candidate during its authorized repair');
  }
  // A generator can produce an identical tree. Still require a fresh
  // acceptance after binding, without repeating deployment of that tree.
  if (previous.fingerprint === fingerprint) retireAcceptance(progress, 'derived binding needs a final test');
  appendMutationEvent(progress, { type: 'derived.bound', actor: 'git-custodian',
    data: { source, fingerprint, scope_sha256: scopeHash, after_attempt: previous.id } });
  writeProgressV2(progressFile, progress);
  return { ...result, status: 'bound' };
}
