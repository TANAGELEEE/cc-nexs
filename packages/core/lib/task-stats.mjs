import { readdirSync } from 'node:fs';
import { join } from 'node:path';

import { resolveFeatureProgress } from './approval-command.mjs';
import { readProgressV2, validateProgressV2 } from './progress-v2.mjs';
import { remoteProgressSnapshots } from './progress-share.mjs';
import { findWorkspaceRoot } from './candidate-context.mjs';

const ACTIVE_GAP_MS = 2 * 60 * 60 * 1000;
const CONFLICT_END = new Set(['delivery.test.merge_conflict_resolved', 'delivery.test.target_advanced', 'delivery.test.started']);
const CONFLICT_EXIT_STATES = new Set(['TEST_FIXING', 'PLANNING', 'PLAN_REVIEWING', 'HOTFIX_FIXING']);

// Where a task's time and rework went, from its own event ledger. Gaps longer
// than two hours count as idle, so overnight waits do not inflate active time.
export function computeTaskStats(progress) {
  const events = progress.events || [];
  const at = (event) => Date.parse(event.timestamp);
  const count = (type) => events.filter((event) => event.type === type).length;
  let activeMs = 0;
  for (let index = 1; index < events.length; index += 1) {
    const gap = at(events[index]) - at(events[index - 1]);
    if (gap > 0 && gap < ACTIVE_GAP_MS) activeMs += gap;
  }
  const approvals = {};
  let autoApprovals = 0;
  for (const event of events.filter((item) => item.type === 'gate.approved')) {
    if (event.actor === 'auto-plan') { autoApprovals += 1; continue; }
    const gate = event.data?.gate || 'unknown';
    approvals[gate] = (approvals[gate] || 0) + 1;
  }
  const reviews = { consolidated: 0, closure: 0, gateway_b_delta: 0, blocked: 0 };
  const findings = { blocking: 0, unproven: 0, refuted: 0, advisory: 0, rejected: 0 };
  for (const event of events) {
    const match = /^review\.(consolidated|closure|gateway_b_delta)_(passed|blocked)$/.exec(event.type);
    if (!match) continue;
    reviews[match[1]] += 1;
    if (match[2] === 'blocked') reviews.blocked += 1;
    for (const [key, value] of Object.entries(event.data?.finding_counts || {})) findings[key] = (findings[key] || 0) + value;
  }
  const planReviews = events.filter((event) => event.type === 'plan.reviewed');
  const byAttempt = new Map();
  for (const event of events) {
    const attempt = event.type.startsWith('delivery.test.') ? event.data?.attempt : null;
    if (attempt) byAttempt.set(attempt, [...(byAttempt.get(attempt) || []), event]);
  }
  let conflictMs = 0;
  let deployMs = 0;
  let conflictAttempts = 0;
  for (const list of byAttempt.values()) {
    const conflict = list.find((event) => event.type === 'delivery.test.merge_conflict');
    if (conflict) {
      conflictAttempts += 1;
      const end = events.find((event) => event.sequence > conflict.sequence
        && (CONFLICT_END.has(event.type) || (event.type === 'state.transition' && CONFLICT_EXIT_STATES.has(event.to))));
      if (end) conflictMs += at(end) - at(conflict);
    }
    const waiting = list.find((event) => ['delivery.test.awaiting_receipt', 'delivery.test.deploying'].includes(event.type));
    const done = list.find((event) => ['delivery.test.succeeded', 'delivery.test.failed'].includes(event.type));
    if (waiting && done && at(done) >= at(waiting)) deployMs += at(done) - at(waiting);
  }
  const attempts = progress.delivery?.test?.attempts || [];
  const minutes = (ms) => Math.round(ms / 60000);
  return {
    elapsed_minutes: minutes(Date.parse(progress.updated_at) - Date.parse(progress.created_at)),
    active_minutes: minutes(activeMs),
    automatic_transitions: events.filter(event => event.type === 'state.transition' && event.data?.automatic === true).length,
    latest_coverage: attempts.at(-1)?.invalidated_at ? null : attempts.at(-1)?.verification?.coverage ?? null,
    human_approvals: approvals,
    auto_approvals: autoApprovals,
    plan_reviews: planReviews.filter((event) => event.data?.status !== 'skipped').length,
    plan_review_skips: planReviews.filter((event) => event.data?.status === 'skipped').length,
    reviews,
    findings,
    test_verifications: {
      passed: count('delivery.test.verification_passed'),
      blocked: count('delivery.test.verification_blocked'),
      manual_required: count('delivery.test.verification_manual_required'),
    },
    plan_amendments: count('plan.amendment_requested'),
    candidates: count('repository.candidate_prepared') + count('repository.candidate_recorded'),
    local_verifications: { passed: count('local_verification.passed'), failed: count('local_verification.failed') },
    test_attempts: attempts.length,
    test_deployments: attempts.filter((attempt) => attempt.deployment && attempt.environment_revision).length,
    test_conflict_attempts: conflictAttempts,
    test_target_advances: count('delivery.test.target_advanced'),
    conflict_minutes: minutes(conflictMs),
    deploy_wait_minutes: minutes(deployMs),
    base_attempts: progress.delivery?.base?.attempts?.length || 0,
  };
}

export function taskStats({ cwd = process.cwd(), featureId, progressPath = null } = {}) {
  if (!featureId) throw new Error('feature id is required');
  const progressFile = resolveFeatureProgress({ cwd, featureId, progressPath });
  const progress = readProgressV2(progressFile);
  return { kind: 'task-stats', feature: progress.feature, state: progress.state, stats: computeTaskStats(progress), progressFile };
}

const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', 'target', 'coverage']);

function findProgressFiles(dir, depth = 0, out = []) {
  if (depth > 6) return out;
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    if (entry.isDirectory() && !SKIP_DIRS.has(entry.name)) findProgressFiles(join(dir, entry.name), depth + 1, out);
    else if (entry.isFile() && entry.name === 'progress.json') out.push(join(dir, entry.name));
  }
  return out;
}

function median(values) {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : Math.round((sorted[middle - 1] + sorted[middle]) / 2);
}

// Aggregate every Lean/Hotfix task under a workspace so a workflow change can be
// compared with the tasks before it. An active task's progress lives in its docs
// worktree, and docs checkouts carry copies of other tasks, so each task counts once,
// from its most recently updated copy; --remote adds the snapshots other machines
// shared. Progress files that are not v2 are reported as skipped.
export function workspaceStats({ cwd = process.cwd(), since = null, remote = false } = {}) {
  const sinceMs = since ? Date.parse(since) : null;
  if (since && Number.isNaN(sinceMs)) throw new Error(`--since must be a date, got ${since}`);
  const latest = new Map();
  let skipped = 0;
  const consider = (progress, source) => {
    if (!['lean', 'hotfix'].includes(progress.mode)) { skipped += 1; return; }
    // Templates ship a progress file whose id is still a placeholder; it is not a task.
    if (/[{}]/.test(`${progress.feature?.id}${progress.feature?.slug}`)) return;
    const key = `${progress.mode}:${progress.feature.id}`;
    const known = latest.get(key);
    if (!known || Date.parse(progress.updated_at) > Date.parse(known.progress.updated_at)) latest.set(key, { progress, source });
  };
  for (const file of findProgressFiles(cwd)) {
    let progress;
    try { progress = readProgressV2(file); } catch { skipped += 1; continue; }
    consider(progress, 'local');
  }
  if (remote) {
    for (const snapshot of remoteProgressSnapshots(findWorkspaceRoot(cwd))) {
      if (validateProgressV2(snapshot).length) { skipped += 1; continue; }
      consider(snapshot, 'remote');
    }
  }
  const tasks = [];
  for (const { progress, source } of latest.values()) {
    if (sinceMs !== null && Date.parse(progress.created_at) < sinceMs) continue;
    tasks.push({ feature: progress.feature, mode: progress.mode, state: progress.state, source, stats: computeTaskStats(progress), progress });
  }
  const gardener = recurringCauses(tasks.map((task) => task.progress));
  for (const task of tasks) delete task.progress;
  const sum = (pick) => tasks.reduce((total, task) => total + pick(task.stats), 0);
  const findings = {};
  for (const task of tasks) for (const [key, value] of Object.entries(task.stats.findings)) findings[key] = (findings[key] || 0) + value;
  return {
    kind: 'workspace-stats',
    tasks,
    skipped,
    summary: {
      tasks: tasks.length,
      completed: tasks.filter((task) => task.state === 'COMPLETE').length,
      median_active_minutes: median(tasks.map((task) => task.stats.active_minutes)),
      plan_reviews: sum((stats) => stats.plan_reviews),
      plan_review_skips: sum((stats) => stats.plan_review_skips),
      auto_approvals: sum((stats) => stats.auto_approvals),
      reviews: sum((stats) => stats.reviews.consolidated + stats.reviews.closure + stats.reviews.gateway_b_delta),
      blocked_reviews: sum((stats) => stats.reviews.blocked),
      test_verifications_blocked: sum((stats) => stats.test_verifications.blocked),
      findings,
    },
    gardener,
  };
}

const HUMAN_STOPS = new Set(['HUMAN_INTERVENTION', 'TEST_DEPLOYED_NEEDS_MANUAL_VERIFY', 'TEST_RELEASE_BLOCKED', 'HOTFIX_TEST_DEPLOYED_NEEDS_MANUAL_VERIFY', 'HOTFIX_TEST_RELEASE_BLOCKED']);
const RECURRING = 3;

// Failures that keep coming back across tasks point at a shared cause worth fixing once
// (a generated file every task conflicts on, an environment that cannot be verified)
// rather than in every task.
export function recurringCauses(progresses) {
  const conflicts = new Map();
  const verification = { passed: 0, product_failed: 0, needs_input: 0 };
  const stops = {};
  for (const progress of progresses) {
    for (const event of progress.events || []) {
      if (event.type === 'delivery.test.repository_integrated' && event.data?.status === 'conflicts') {
        for (const path of event.data.conflicts || []) {
          const key = `${event.data.repository}:${path}`;
          const entry = conflicts.get(key) || { path: key, count: 0, tasks: new Set() };
          entry.count += 1;
          entry.tasks.add(progress.feature.id);
          conflicts.set(key, entry);
        }
      }
      if (event.type === 'delivery.test.verification_passed') verification.passed += 1;
      if (event.type === 'delivery.test.verification_blocked') verification.product_failed += 1;
      if (event.type === 'delivery.test.verification_manual_required') verification.needs_input += 1;
      if (event.to && HUMAN_STOPS.has(event.to) && event.from !== event.to) stops[event.to] = (stops[event.to] || 0) + 1;
    }
  }
  const recurringConflicts = [...conflicts.values()].filter((entry) => entry.count >= RECURRING)
    .sort((left, right) => right.count - left.count)
    .map((entry) => ({ path: entry.path, conflicts: entry.count, tasks: entry.tasks.size }));
  const suggestions = recurringConflicts.filter((entry) => entry.tasks >= 2).slice(0, 5).map((entry) => `${entry.path} conflicted ${entry.conflicts} times across ${entry.tasks} tasks: fix that once (a generated file the test pipeline rebuilds goes in test_keep_target; a file every task must edit is a design to split)`);
  const verified = verification.passed + verification.product_failed + verification.needs_input;
  if (verified >= 5 && verification.needs_input * 3 >= verified) {
    suggestions.push(`${verification.needs_input} of ${verified} test verifications needed human input: declare the accounts and data each check needs in the plan's pre-authorized section`);
  }
  return { recurring_conflicts: recurringConflicts, verification, human_stops: stops, suggestions };
}
