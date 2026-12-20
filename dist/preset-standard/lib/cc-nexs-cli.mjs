#!/usr/bin/env node

import { resolveTestConflict } from './test-conflict.mjs';
import { finishBaseSync, syncReleaseBase } from './base-sync.mjs';
import { switchTestTarget } from './test-target.mjs';

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

import { approveFeatureGate } from './approval-command.mjs';
import { preflightBaseRelease, runBaseRelease } from './base-release.mjs';
import { finalizeDocs } from './docs-finalize.mjs';
import { reconcileTask } from './task-reconcile.mjs';
import { taskStats, workspaceStats } from './task-stats.mjs';
import { candidateVerifyGuides, planningEnvironment } from './verify-guide.mjs';
import { browserProviderStatus, testAccount } from './test-session.mjs';
import { runHeavy } from './heavy-slots.mjs';
import { shareProgress } from './progress-share.mjs';
import { assertHotfixCandidate, startHotfix } from './hotfix-control.mjs';
import { initializeLean } from './lean-init.mjs';
import { initializeHotfix } from './hotfix-init.mjs';
import { reviseHotfix } from './hotfix-revision.mjs';
import { runLocalVerification } from './local-verify.mjs';
import { recordLeanPlanReview, recordLeanReview } from './review-control.mjs';
import { requestReleaseChanges } from './release-change-command.mjs';
import { renderLeanPlan } from './plan-render.mjs';
import { requestPlanAmendment, reviewPlanAmendment } from './plan-amendment.mjs';
import { abandonTestRelease, runTestRelease, waitForTestRelease } from './test-release.mjs';
import { recordEnvironmentVerification, verifyPanelStatus } from './test-verification-control.mjs';
import { migrateFeatureConfig } from './feature-config.mjs';
import { commitTaskCandidate } from './candidate-commit.mjs';
import { dispatchRoles, recordDispatchResult } from './dispatch.mjs';
import { modelGateway } from './model-gateway.mjs';
import { recordPanelReviewer, reviewPanelStatus, runPanelReviewer } from './review-panel.mjs';
import { formatInventory, reclaimWorktrees } from './worktree-reclaim.mjs';
import { advanceFeatureState, advanceReadySteps, featureStatus, recordDerivedBinding } from './workflow-snapshot.mjs';

export function runCcNexsCommand(argv, { cwd = process.cwd() } = {}) {
  const [command, ...args] = argv;
  if (command === 'switch-test-target') {
    if (args.length !== 2 || args[0] !== '--request') throw new Error('switch-test-target --request <json-file>');
    return switchTestTarget({ ...JSON.parse(readFileSync(args[1], 'utf8')), cwd });
  }
  if (command === 'model-gateway') {
    if (args.length !== 3 || args[1] !== '--request') throw new Error('model-gateway <inspect|prepare|view|start|feedback|result> --request <json-file>');
    return modelGateway(args[0], JSON.parse(readFileSync(args[2], 'utf8')), { cwd });
  }
  if (command === 'commit-candidate') return commitTaskCandidate({ cwd, ...parseCandidateOptions(args) });
  if (command === 'dispatch') return dispatchRoles({ cwd, ...parseDispatchOptions(args) });
  if (command === 'dispatch-result') return recordDispatchResult({ cwd, ...parseDispatchOptions(args) });
  if (command === 'reclaim-worktrees') {
    const options = { sizes: false, confirm: null };
    for (let index = 0; index < args.length; index += 1) {
      if (args[index] === '--sizes') options.sizes = true;
      else if (args[index] === '--confirm') options.confirm = requireValue(args, ++index, '--confirm');
      else if (args[index].startsWith('--confirm=')) options.confirm = args[index].slice('--confirm='.length);
      else throw new Error(`unknown option: ${args[index]}`);
    }
    return reclaimWorktrees({ cwd, ...options });
  }
  if (command === 'next') return advanceReadySteps({ cwd, ...parseStatusOptions(args) });
  if (command === 'environment') return planningEnvironment({ cwd, ...parseFeatureOptions(args) });
  if (command === 'status') return featureStatus({ cwd, ...parseStatusOptions(args) });
  if (command === 'reconcile') {
    const confirmAt = args.findIndex((token) => token === '--confirm' || token.startsWith('--confirm='));
    let confirm = null;
    const rest = [...args];
    if (confirmAt >= 0) {
      const token = rest[confirmAt];
      confirm = token.includes('=') ? token.slice(token.indexOf('=') + 1) : requireValue(rest, confirmAt + 1, '--confirm');
      rest.splice(confirmAt, token.includes('=') ? 1 : 2);
    }
    return reconcileTask({ cwd, ...parseFeatureOptions(rest), confirm });
  }
  if (command === 'advance') return advanceFeatureState({ cwd, ...parseAdvanceOptions(args) });
  if (command === 'record-derived-binding') return recordDerivedBinding({ cwd, ...parseFeatureOptions(args) });
  if (command === 'verify-guides') return candidateVerifyGuides({ cwd, ...parseFeatureOptions(args) });
  if (command === 'review-panel') return reviewPanelStatus({ cwd, ...parseReviewerOptions(args) });
  if (command === 'run-reviewer') return runPanelReviewer({ cwd, ...parseReviewerOptions(args) });
  if (command === 'record-reviewer') return recordPanelReviewer({ cwd, ...parseReviewerOptions(args) });
  if (command === 'browser-provider') {
    const runtimeIndex = args.indexOf('--runtime');
    const runtime = runtimeIndex >= 0 ? requireValue(args, runtimeIndex + 1, '--runtime') : args.find((token) => token.startsWith('--runtime='))?.slice('--runtime='.length);
    return browserProviderStatus({ cwd, runtime });
  }
  if (command === 'test-account') {
    const separator = args.indexOf('--');
    if (separator < 0 && args.length > 0 && !(args.length === 1 && args[0] === '--check')) throw new Error('usage: test-account [--check] | test-account -- <command> [args...]');
    return testAccount({ cwd, command: separator >= 0 ? args.slice(separator + 1) : [] });
  }
  if (command === 'heavy') {
    const separator = args.indexOf('--');
    if (separator !== 0) throw new Error('usage: heavy -- <command> [args...]');
    return runHeavy({ cwd, command: args.slice(1) });
  }
  if (command === 'share-progress') return shareProgress({ cwd, ...parseFeatureOptions(args) });
  if (command === 'stats') {
    if (args.includes('--all')) return workspaceStats({ cwd, ...parseWorkspaceStatsOptions(args) });
    return taskStats({ cwd, ...parseFeatureOptions(args) });
  }
  if (command === 'init-lean') return initializeLean({ cwd, ...parseLifecycleOptions(args, command) });
  if (command === 'init-hotfix') return initializeHotfix({ cwd, ...parseLifecycleOptions(args, command) });
  if (command === 'revise-hotfix') return reviseHotfix({ cwd, ...parseLifecycleOptions(args, command) });
  if (command === 'release-test') {
    const { wait, waitMinutes, ...options } = parseReleaseOptions(args);
    if (options.abandon) return abandonTestRelease({ cwd, ...options });
    return wait ? waitForTestRelease({ cwd, ...options, ...(waitMinutes && { waitMinutes }) }) : runTestRelease({ cwd, ...options });
  }
  if (command === 'resolve-test-conflict') return resolveTestConflict({ cwd, ...parseFeatureOptions(args) });
  if (command === 'sync-base') return syncReleaseBase({ cwd, ...parseFeatureOptions(args) });
  if (command === 'finish-base-sync') {
    const paths = [];
    const rest = [];
    for (let index = 0; index < args.length; index += 1) {
      if (args[index] === '--path') paths.push(requireValue(args, ++index, '--path'));
      else if (args[index].startsWith('--path=')) paths.push(args[index].slice('--path='.length));
      else rest.push(args[index]);
    }
    return finishBaseSync({ cwd, ...parseFeatureOptions(rest), paths });
  }
  if (command === 'release-base') {
    return runBaseRelease({ cwd, ...parseFeatureOptions(args) });
  }
  if (command === 'base-preflight') return preflightBaseRelease({ cwd, ...parseFeatureOptions(args) });
  if (command === 'finalize-docs') return finalizeDocs({ cwd, ...parseFeatureOptions(args) });
  if (command === 'verify-local') {
    return recordAndAdvance(runLocalVerification, cwd, parseLocalVerificationOptions(args));
  }
  if (command === 'record-review') {
    const options = parseReviewOptions(args);
    if (options.status === 'skipped') throw new Error('record-review does not accept --skipped; only a plan review may be skipped');
    return recordAndAdvance(recordLeanReview, cwd, options);
  }
  if (command === 'record-plan-review') {
    const options = parseReviewOptions(args);
    if (options.advance || options.noAutoTestRelease) throw new Error('record-plan-review already routes the plan');
    if (options.closure || options.gatewayBDelta) throw new Error('record-plan-review does not accept delta review flags');
    if (options.documentFindings) throw new Error('record-plan-review does not accept --document-findings');
    return recordLeanPlanReview({ cwd, featureId: options.featureId, progressPath: options.progressPath, status: options.status, blockingFindings: options.blockingFindings, reason: options.reason });
  }
  if (command === 'amend-plan') return requestPlanAmendment({ cwd, ...parseAmendmentOptions(args) });
  if (command === 'record-amendment-review') {
    const { amendmentId, status, blockingFindings, featureId, progressPath } = parseAmendmentOptions(args);
    return reviewPlanAmendment({ cwd, featureId, progressPath, amendmentId, status, blockingFindings });
  }
  if (command === 'start-hotfix') {
    return startHotfix({ cwd, ...parseStartHotfixOptions(args) });
  }
  if (command === 'assert-hotfix-candidate') {
    return assertHotfixCandidate({ cwd, ...parseFeatureOptions(args) });
  }
  if (command === 'verify-panel') return verifyPanelStatus({ cwd, ...parseReviewerOptions(args) });
  if (command === 'record-test-verification') {
    return recordAndAdvance(recordEnvironmentVerification, cwd, parseTestVerificationOptions(args));
  }
  if (command === 'render-plan') {
    return renderLeanPlan({ cwd, ...parseFeatureOptions(args) });
  }
  if (command === 'request-release-changes') {
    return requestReleaseChanges({ cwd, ...parseReleaseChangeOptions(args) });
  }
  if (command === 'migrate-feature-config') {
    return migrateFeatureConfig({ cwd, ...parseFeatureMigrationOptions(args) });
  }
  const gate = command === 'approve-plan' ? 'plan'
    : command === 'approve-release' ? 'release' : null;
  if (!gate) throw new Error(`unsupported command: ${command || '(missing)'}`);

  const options = parseApprovalOptions(args);
  if (options.testException && gate !== 'release') throw new Error('--test-exception is only valid for approve-release');
  if (options.auto && gate !== 'plan') throw new Error('--auto is only valid for approve-plan');
  if (options.design && gate !== 'plan') throw new Error('--design is only valid for approve-plan');
  return approveFeatureGate({ cwd, gate, ...options });
}

// Bind evidence first. A resume can finish routing it without replaying the action.
function recordAndAdvance(record, cwd, options) {
  const { advance, noAutoTestRelease, ...input } = options;
  if (noAutoTestRelease && !advance) throw new Error('--no-auto-test-release requires --advance here');
  if (advance && input.preflightOnly) throw new Error('--preflight cannot advance the workflow');
  const result = record({ cwd, ...input });
  if (!advance) return result;
  try {
    const route = advanceReadySteps({ cwd, featureId: input.featureId, progressPath: input.progressPath, noAutoTestRelease });
    return { ...result, route };
  } catch (error) {
    throw new Error(`[cc-nexs] Evidence recorded. Resume with next ${input.featureId} instead of recording again. ${error.message}`);
  }
}

function parseLifecycleOptions(args, command) {
  const initialize = command !== 'revise-hotfix';
  const fields = command === 'init-lean'
    ? { '--description': 'description', '--id': 'featureId', '--repos': 'repositoryIds', '--risk-tier': 'riskTier' }
    : initialize
    ? { '--description': 'description', '--bug-key': 'bugKey', '--related': 'relatedFeature', '--repos': 'repositoryIds', '--bug-file': 'bugFile' }
    : { '--reason': 'reason', '--authorization-evidence': 'authorizationEvidence', '--progress': 'progressPath' };
  const options = {};
  const positional = [];
  for (let i = 0; i < args.length; i += 1) {
    const token = args[i];
    if (command === 'init-lean' && token === '--auto-plan') {
      if (options.autoPlan) throw new Error('duplicate --auto-plan');
      options.autoPlan = true;
      continue;
    }
    if (!initialize && token === '--promote-lean') { options.promoteLean = true; continue; }
    const equals = token.indexOf('=');
    const flag = equals < 0 ? token : token.slice(0, equals);
    if (Object.hasOwn(fields, flag)) {
      if (command === 'init-lean' && Object.hasOwn(options, fields[flag])) throw new Error(`duplicate ${flag}`);
      const value = equals < 0 ? requireValue(args, ++i, flag) : token.slice(equals + 1);
      if (!value.trim()) throw new Error(`${flag} requires a value`);
      options[fields[flag]] = flag === '--repos' ? value.split(',').map((id) => id.trim()).filter(Boolean) : value;
      if (flag === '--repos' && !options.repositoryIds.length) throw new Error('--repos requires repository ids');
    } else if (token.startsWith('-')) throw new Error(`unknown option: ${token}`);
    else positional.push(token);
  }
  if (positional.length !== 1) throw new Error(initialize ? `${command} requires one slug` : 'revise-hotfix requires one BUG key');
  options[initialize ? 'slug' : 'featureId'] = positional[0];
  return options;
}

function parseStartHotfixOptions(args) {
  const positional = [];
  const options = { featureId: null, progressPath: null, severity: null, relatedFeature: null };
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === '--level') options.severity = requireValue(args, ++index, token);
    else if (token.startsWith('--level=')) options.severity = token.slice('--level='.length);
    else if (token === '--related') options.relatedFeature = requireValue(args, ++index, token);
    else if (token.startsWith('--related=')) options.relatedFeature = token.slice('--related='.length);
    else if (token === '--progress') options.progressPath = requireValue(args, ++index, token);
    else if (token.startsWith('--progress=')) options.progressPath = token.slice('--progress='.length);
    else if (token.startsWith('-')) throw new Error(`unknown option: ${token}`);
    else positional.push(token);
  }
  options.featureId = positional[0] || null;
  if (positional.length > 1) throw new Error(`unexpected arguments: ${positional.slice(1).join(' ')}`);
  return options;
}

function parseTestVerificationOptions(args) {
  const positional = [];
  const options = { featureId: null, progressPath: null, status: null, attemptId: null, evidence: [], shards: [], verifiers: [], confirmations: [] };
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === '--advance') { options.advance = true; continue; }
    if (token === '--no-auto-test-release') { options.noAutoTestRelease = true; continue; }
    if (token === '--passed') options.status = options.status ? 'invalid' : 'passed';
    else if (token === '--blocked') options.status = options.status ? 'invalid' : 'blocked';
    else if (token === '--manual-required') options.status = options.status ? 'invalid' : 'manual_required';
    else if (token === '--attempt') options.attemptId = requireValue(args, ++index, token);
    else if (token.startsWith('--attempt=')) options.attemptId = token.slice('--attempt='.length);
    else if (token === '--verifier-json') options.verifiers.push(parseEvidenceJson(requireValue(args, ++index, token)));
    else if (token.startsWith('--verifier-json=')) options.verifiers.push(parseEvidenceJson(token.slice('--verifier-json='.length)));
    else if (token === '--confirm-json') options.confirmations.push(parseEvidenceJson(requireValue(args, ++index, token)));
    else if (token.startsWith('--confirm-json=')) options.confirmations.push(parseEvidenceJson(token.slice('--confirm-json='.length)));
    else if (token === '--shard-json') options.shards.push(parseEvidenceJson(requireValue(args, ++index, token)));
    else if (token.startsWith('--shard-json=')) options.shards.push(parseEvidenceJson(token.slice('--shard-json='.length)));
    else if (token === '--evidence') options.evidence.push(requireValue(args, ++index, token));
    else if (token.startsWith('--evidence=')) options.evidence.push(token.slice('--evidence='.length));
    else if (token === '--evidence-json') options.evidence.push(parseEvidenceJson(requireValue(args, ++index, token)));
    else if (token.startsWith('--evidence-json=')) options.evidence.push(parseEvidenceJson(token.slice('--evidence-json='.length)));
    else if (token === '--progress') options.progressPath = requireValue(args, ++index, token);
    else if (token.startsWith('--progress=')) options.progressPath = token.slice('--progress='.length);
    else if (token.startsWith('-')) throw new Error(`unknown option: ${token}`);
    else positional.push(token);
  }
  options.featureId = positional[0] || null;
  if (options.confirmations.length > 0 && options.verifiers.length === 0) throw new Error('--confirm-json goes with the --verifier-json results it settles');
  if (options.verifiers.length > 0) {
    if (positional.length > 1) throw new Error(`unexpected arguments: ${positional.slice(1).join(' ')}`);
    if (options.status || options.evidence.length > 0 || options.shards.length > 0) throw new Error('--verifier-json derives status and evidence; do not pass a status flag, --evidence, or --shard-json');
    delete options.shards;
    return { ...options, status: null };
  }
  delete options.verifiers;
  delete options.confirmations;
  if (options.shards.length > 0) {
    if (positional.length > 1) throw new Error(`unexpected arguments: ${positional.slice(1).join(' ')}`);
    if (options.status || options.evidence.length > 0) throw new Error('--shard-json derives status and evidence; do not pass --passed, --blocked, --manual-required, or --evidence');
    return { ...options, status: null };
  }
  delete options.shards;
  if (!['passed', 'blocked', 'manual_required'].includes(options.status)) {
    throw new Error('record-test-verification requires exactly one of --passed, --blocked, or --manual-required, or two or more --shard-json results');
  }
  if (positional.length > 1) throw new Error(`unexpected arguments: ${positional.slice(1).join(' ')}`);
  return options;
}

function parseLocalVerificationOptions(args) {
  const positional = [];
  const options = { featureId: null, progressPath: null, recordStatus: null, evidence: [], preflightOnly: false };
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === '--advance') { options.advance = true; continue; }
    if (token === '--no-auto-test-release') { options.noAutoTestRelease = true; continue; }
    if (token === '--preflight') options.preflightOnly = true;
    else if (token === '--passed') options.recordStatus = options.recordStatus ? 'invalid' : 'passed';
    else if (token === '--failed') options.recordStatus = options.recordStatus ? 'invalid' : 'failed';
    else if (token === '--deferred-to-test') options.recordStatus = options.recordStatus ? 'invalid' : 'deferred_to_test';
    else if (token === '--evidence-json') options.evidence.push(parseEvidenceJson(requireValue(args, ++index, token)));
    else if (token.startsWith('--evidence-json=')) options.evidence.push(parseEvidenceJson(token.slice('--evidence-json='.length)));
    else if (token === '--progress') options.progressPath = requireValue(args, ++index, token);
    else if (token.startsWith('--progress=')) options.progressPath = token.slice('--progress='.length);
    else if (token.startsWith('-')) throw new Error(`unknown option: ${token}`);
    else positional.push(token);
  }
  options.featureId = positional[0] || null;
  if (options.recordStatus === 'invalid') {
    throw new Error('verify-local accepts only one of --passed, --failed, or --deferred-to-test');
  }
  if (options.evidence.length > 0 && !options.recordStatus) {
    throw new Error('verify-local --evidence-json requires --passed, --failed, or --deferred-to-test');
  }
  if (options.preflightOnly && options.recordStatus) {
    throw new Error('verify-local --preflight cannot record evidence');
  }
  if (positional.length > 1) throw new Error(`unexpected arguments: ${positional.slice(1).join(' ')}`);
  return options;
}

function parseEvidenceJson(value) {
  let parsed;
  try { parsed = JSON.parse(value); }
  catch { throw new Error('--evidence-json must be valid JSON'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('--evidence-json must be a JSON object');
  }
  return parsed;
}

function parseFeatureOptions(args) {
  const positional = [];
  const options = { featureId: null, progressPath: null };
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === '--progress') options.progressPath = requireValue(args, ++index, token);
    else if (token.startsWith('--progress=')) options.progressPath = token.slice('--progress='.length);
    else if (token.startsWith('-')) throw new Error(`unknown option: ${token}`);
    else positional.push(token);
  }
  options.featureId = positional[0] || null;
  if (positional.length > 1) throw new Error(`unexpected arguments: ${positional.slice(1).join(' ')}`);
  return options;
}

function parseWorkspaceStatsOptions(args) {
  const options = { since: null };
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === '--all') continue;
    if (token === '--remote') { options.remote = true; continue; }
    if (token === '--since') options.since = requireValue(args, ++index, token);
    else if (token.startsWith('--since=')) options.since = token.slice('--since='.length);
    else throw new Error(`unexpected stats --all argument: ${token}`);
  }
  return options;
}

function parseStatusOptions(args) {
  const rest = args.filter((token) => token !== '--no-auto-test-release');
  return { ...parseFeatureOptions(rest), noAutoTestRelease: rest.length !== args.length };
}

function parseAdvanceOptions(args) {
  const fields = { '--from': 'from', '--to': 'to', '--reason': 'reason', '--authorization-evidence': 'authorizationEvidence' };
  const options = {};
  const rest = [];
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === '--recover') { options.recover = true; continue; }
    const equals = token.indexOf('=');
    const flag = equals < 0 ? token : token.slice(0, equals);
    if (fields[flag]) options[fields[flag]] = equals < 0 ? requireValue(args, ++index, flag) : token.slice(equals + 1);
    else rest.push(token);
  }
  return { ...parseFeatureOptions(rest), ...options };
}

function parseFeatureMigrationOptions(args) {
  const positional = [];
  const options = { featureId: null, progressPath: null, dryRun: false, bindPlanRisk: false };
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === '--progress') options.progressPath = requireValue(args, ++index, token);
    else if (token.startsWith('--progress=')) options.progressPath = token.slice('--progress='.length);
    else if (token === '--dry-run') options.dryRun = true;
    else if (token === '--bind-plan-risk') options.bindPlanRisk = true;
    else if (token.startsWith('-')) throw new Error(`unknown option: ${token}`);
    else positional.push(token);
  }
  options.featureId = positional[0] || null;
  if (positional.length > 1) throw new Error(`unexpected arguments: ${positional.slice(1).join(' ')}`);
  return options;
}

function parseReviewerOptions(args) {
  const values = { '--runtime': 'runtime', '--reviewer': 'reviewerId', '--round': 'round', '--brief': 'briefFile', '--model': 'model', '--findings-file': 'findingsFile', '--progress': 'progressPath' };
  const options = { progressPath: null };
  const positional = [];
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    const equals = token.indexOf('=');
    const flag = equals < 0 ? token : token.slice(0, equals);
    if (values[flag]) options[values[flag]] = equals < 0 ? requireValue(args, ++index, flag) : token.slice(equals + 1);
    else if (token.startsWith('-')) throw new Error(`unknown option: ${token}`);
    else positional.push(token);
  }
  options.featureId = positional[0] || null;
  if (positional.length > 1) throw new Error(`unexpected arguments: ${positional.slice(1).join(' ')}`);
  return options;
}

function parseCandidateOptions(args) {
  const values = { '--repo': 'repositoryId', '--message': 'message', '--progress': 'progressPath' };
  const options = { paths: [], compileOnly: [], progressPath: null };
  const positional = [];
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    const equals = token.indexOf('=');
    const flag = equals < 0 ? token : token.slice(0, equals);
    const value = () => (equals < 0 ? requireValue(args, ++index, flag) : token.slice(equals + 1));
    if (flag === '--path') options.paths.push(value());
    else if (flag === '--compile-only') options.compileOnly.push(value());
    else if (values[flag]) options[values[flag]] = value();
    else if (token.startsWith('-')) throw new Error(`unknown option: ${token}`);
    else positional.push(token);
  }
  options.featureId = positional[0] || null;
  if (positional.length > 1) throw new Error(`unexpected arguments: ${positional.slice(1).join(' ')}`);
  return options;
}

function parseDispatchOptions(args) {
  const values = { '--runtime': 'runtime', '--difficulty': 'difficulty', '--reason': 'reason', '--context': 'context', '--batch': 'batchId', '--outcome': 'outcome', '--evidence': 'evidence', '--progress': 'progressPath' };
  const options = { roles: [], progressPath: null };
  const positional = [];
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    const equals = token.indexOf('=');
    const flag = equals < 0 ? token : token.slice(0, equals);
    const value = () => (equals < 0 ? requireValue(args, ++index, flag) : token.slice(equals + 1));
    if (flag === '--role') options.roles.push(value());
    else if (values[flag]) options[values[flag]] = value();
    else if (token.startsWith('-')) throw new Error(`unknown option: ${token}`);
    else positional.push(token);
  }
  options.featureId = positional[0] || null;
  if (positional.length > 1) throw new Error(`unexpected arguments: ${positional.slice(1).join(' ')}`);
  options.role = options.roles[0] || null;
  return options;
}

function parseAmendmentOptions(args) {
  const lists = { '--ac': 'acs', '--path': 'paths', '--finding': 'blockingFindings' };
  const values = { '--reason': 'reason', '--target': 'target', '--amendment': 'amendmentId', '--progress': 'progressPath' };
  const flags = { '--passed': 'passed', '--blocked': 'blocked' };
  const options = { acs: [], paths: [], blockingFindings: [], progressPath: null };
  const positional = [];
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    const equals = token.indexOf('=');
    const flag = equals < 0 ? token : token.slice(0, equals);
    if (flags[token]) options.status = flags[token];
    else if (lists[flag] || values[flag]) {
      const value = equals < 0 ? requireValue(args, ++index, flag) : token.slice(equals + 1);
      if (lists[flag]) options[lists[flag]].push(value);
      else options[values[flag]] = value;
    } else if (token.startsWith('-')) throw new Error(`unknown option: ${token}`);
    else positional.push(token);
  }
  options.featureId = positional[0] || null;
  if (positional.length > 1) throw new Error(`unexpected arguments: ${positional.slice(1).join(' ')}`);
  return options;
}

function parseReviewOptions(args) {
  const positional = [];
  const options = { featureId: null, progressPath: null, closure: false, gatewayBDelta: false, blockingFindings: [], documentFindings: false, notReproduced: [], reason: null };
  let passed = false;
  let blocked = false;
  let skipped = false;
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === '--advance') { options.advance = true; continue; }
    if (token === '--no-auto-test-release') { options.noAutoTestRelease = true; continue; }
    if (token === '--passed') passed = true;
    else if (token === '--blocked') blocked = true;
    else if (token === '--skipped') skipped = true;
    else if (token === '--reason') options.reason = requireValue(args, ++index, token);
    else if (token.startsWith('--reason=')) options.reason = token.slice('--reason='.length);
    else if (token === '--document-findings') options.documentFindings = true;
    else if (token === '--not-reproduced') options.notReproduced.push(requireValue(args, ++index, token));
    else if (token.startsWith('--not-reproduced=')) options.notReproduced.push(token.slice('--not-reproduced='.length));
    else if (token === '--closure') options.closure = true;
    else if (token === '--gateway-b-delta') options.gatewayBDelta = true;
    else if (token === '--progress') options.progressPath = requireValue(args, ++index, token);
    else if (token.startsWith('--progress=')) options.progressPath = token.slice('--progress='.length);
    else if (token === '--finding') options.blockingFindings.push(requireValue(args, ++index, token));
    else if (token.startsWith('--finding=')) options.blockingFindings.push(token.slice('--finding='.length));
    else if (token.startsWith('-')) throw new Error(`unknown option: ${token}`);
    else positional.push(token);
  }
  if (options.closure && options.gatewayBDelta) throw new Error('record-review accepts only one delta review type');
  options.featureId = positional[0] || null;
  if (positional.length > 1) throw new Error(`unexpected arguments: ${positional.slice(1).join(' ')}`);
  if (options.documentFindings) {
    if (passed || blocked || skipped || options.blockingFindings.length > 0) {
      throw new Error('--document-findings derives the Review status; do not pass --passed, --blocked, or --finding');
    }
    return { ...options, status: null };
  }
  if (options.notReproduced.length > 0) throw new Error('--not-reproduced requires --document-findings');
  if ([passed, blocked, skipped].filter(Boolean).length !== 1) throw new Error('a Review record requires exactly one of --passed, --blocked, or --skipped');
  if (passed && options.blockingFindings.length > 0) throw new Error('a passing Review cannot contain blocking findings');
  if (options.reason && !skipped) throw new Error('--reason is only valid with --skipped');
  return { ...options, status: passed ? 'passed' : blocked ? 'blocked' : 'skipped' };
}

function parseReleaseChangeOptions(args) {
  const positional = [];
  const options = {
    featureId: null,
    progressPath: null,
    kind: null,
    feedback: null,
    authorizationEvidence: null,
    affectedAcs: [],
    paths: [],
    actor: null,
  };
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === '--type') options.kind = requireValue(args, ++index, token);
    else if (token.startsWith('--type=')) options.kind = token.slice('--type='.length);
    else if (token === '--feedback') options.feedback = requireValue(args, ++index, token);
    else if (token.startsWith('--feedback=')) options.feedback = token.slice('--feedback='.length);
    else if (token === '--authorization-evidence') options.authorizationEvidence = requireValue(args, ++index, token);
    else if (token.startsWith('--authorization-evidence=')) options.authorizationEvidence = token.slice('--authorization-evidence='.length);
    else if (token === '--ac') options.affectedAcs.push(requireValue(args, ++index, token));
    else if (token.startsWith('--ac=')) options.affectedAcs.push(token.slice('--ac='.length));
    else if (token === '--path') options.paths.push(requireValue(args, ++index, token));
    else if (token.startsWith('--path=')) options.paths.push(token.slice('--path='.length));
    else if (token === '--actor') options.actor = requireValue(args, ++index, token);
    else if (token.startsWith('--actor=')) options.actor = token.slice('--actor='.length);
    else if (token === '--progress') options.progressPath = requireValue(args, ++index, token);
    else if (token.startsWith('--progress=')) options.progressPath = token.slice('--progress='.length);
    else if (token.startsWith('-')) throw new Error(`unknown option: ${token}`);
    else positional.push(token);
  }
  options.featureId = positional[0] || null;
  if (positional.length > 1) throw new Error(`unexpected arguments: ${positional.slice(1).join(' ')}`);
  return options;
}

function parseReleaseOptions(args) {
  const positional = [];
  const options = { featureId: null, progressPath: null, retry: false, resume: false, dryRun: false, hotfix: false, capabilityAttested: false };
  const abandon = { abandon: false, authorizationEvidence: null, reason: null };
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    if (token === '--progress') options.progressPath = requireValue(args, ++index, token);
    else if (token.startsWith('--progress=')) options.progressPath = token.slice('--progress='.length);
    else if (token === '--retry') options.retry = true;
    else if (token === '--resume') options.resume = true;
    else if (token === '--abandon') abandon.abandon = true;
    else if (token === '--authorization-evidence') abandon.authorizationEvidence = requireValue(args, ++index, token);
    else if (token.startsWith('--authorization-evidence=')) abandon.authorizationEvidence = token.slice('--authorization-evidence='.length);
    else if (token === '--reason') abandon.reason = requireValue(args, ++index, token);
    else if (token.startsWith('--reason=')) abandon.reason = token.slice('--reason='.length);
    else if (token === '--dry-run') options.dryRun = true;
    else if (token === '--hotfix') options.hotfix = true;
    else if (token === '--capability-attested') options.capabilityAttested = true;
    else if (token === '--wait' || token.startsWith('--wait=')) {
      options.wait = true;
      if (token.startsWith('--wait=')) {
        options.waitMinutes = Number(token.slice('--wait='.length));
        if (!Number.isFinite(options.waitMinutes) || options.waitMinutes <= 0) throw new Error('--wait=<minutes> must be a positive number');
      }
    }
    else if (token.startsWith('-')) throw new Error(`unknown option: ${token}`);
    else positional.push(token);
  }
  options.featureId = positional[0] || null;
  if (options.resume && options.retry) throw new Error('--resume and --retry are mutually exclusive');
  if (options.wait && !options.resume) throw new Error('--wait polls an existing attempt; use it with --resume');
  if (positional.length > 1) throw new Error(`unexpected arguments: ${positional.slice(1).join(' ')}`);
  if (abandon.abandon) {
    if (options.resume || options.retry || options.wait || options.dryRun) throw new Error('--abandon cannot be combined with --resume, --retry, --wait or --dry-run');
    return { featureId: options.featureId, progressPath: options.progressPath, ...abandon };
  }
  if (abandon.authorizationEvidence !== null || abandon.reason !== null) throw new Error('--authorization-evidence and --reason are used with --abandon');
  return options;
}

export function splitCommandArguments(text = '') {
  const tokens = [];
  const pattern = /"((?:\\.|[^"\\])*)"|'([^']*)'|(\S+)/g;
  let match;
  while ((match = pattern.exec(text)) !== null) tokens.push((match[1] ?? match[2] ?? match[3]).replace(/\\"/g, '"'));
  return tokens;
}

function parseApprovalOptions(args) {
  const positional = [];
  const options = { featureId: null, approver: null, progressPath: null, auto: false, design: null };
  const exceptionFields = { '--authorization-evidence': 'authorizationEvidence', '--reason': 'reason', '--environment-evidence': 'environmentEvidence', '--rollback-evidence': 'rollbackEvidence' };
  const exception = {};
  let exceptionRequested = false;
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index];
    const flag = token.split('=')[0];
    if (token === '--test-exception') exceptionRequested = true;
    else if (token === '--auto') options.auto = true;
    else if (exceptionFields[flag]) exception[exceptionFields[flag]] = token.includes('=') ? token.slice(token.indexOf('=') + 1) : requireValue(args, ++index, token);
    else if (token === '--design') options.design = requireValue(args, ++index, token);
    else if (token.startsWith('--design=')) options.design = token.slice('--design='.length);
    else if (token === '--approver') options.approver = requireValue(args, ++index, token);
    else if (token.startsWith('--approver=')) options.approver = token.slice('--approver='.length);
    else if (token === '--progress') options.progressPath = requireValue(args, ++index, token);
    else if (token.startsWith('--progress=')) options.progressPath = token.slice('--progress='.length);
    else if (token.startsWith('-')) throw new Error(`unknown option: ${token}`);
    else positional.push(token);
  }
  options.featureId = positional[0] || null;
  if (positional.length > 1) throw new Error(`unexpected arguments: ${positional.slice(1).join(' ')}`);
  if (Object.keys(exception).length && !exceptionRequested) throw new Error('exception evidence requires --test-exception');
  if (exceptionRequested) options.testException = exception;
  return options;
}

function requireValue(args, index, option) {
  if (!args[index]) throw new Error(`${option} requires a value`);
  return args[index];
}

function printCoverage(coverage) {
  if (!coverage) return;
  console.log(`Evidence: ${Object.entries(coverage).map(([key, ids]) => `${key}=${ids.length}`).join(', ')}`);
}

function printResult(result) {
  if (['test-target', 'base-sync', 'base-sync-finished', 'derived-binding', 'review-panel', 'reviewer-result'].includes(result.kind)) { console.log(JSON.stringify(result, null, 2)); return; }
  if (['lean-init', 'hotfix-init', 'hotfix-revision'].includes(result.kind)) {
    console.log(`cc-nexs ${result.kind}: ${result.feature.id}${result.resumed ? ' (resumed)' : ''}`);
    console.log(`${result.kind === 'lean-init' ? 'Requirements' : 'BUG'}: ${result.document}`);
    console.log(`Progress: ${result.progressFile}`);
    if (result.state) console.log(`State: ${result.state}`);
    return;
  }
  if (result.kind === 'environment') {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  if (result.kind === 'feature-status') {
    if (result.advanced?.length) console.log(`Advanced: ${result.advanced.join(' -> ')}`);
    const { next } = result;
    console.log(`cc-nexs status: ${result.feature.id} ${result.feature.slug}`);
    console.log(`Mode: ${result.input.mode}`);
    console.log(`State: ${result.input.state} (revision ${result.revision})`);
    console.log(`Next: ${next.next}`);
    console.log(`Action: ${next.action}${next.role ? ` (role: ${next.role})` : ''}${next.stop ? ' [stop]' : ''}`);
    if (result.hint) console.log(`Action detail: ${result.hint}`);
    if (result.attempt) console.log(`Test: ${result.attempt.id} (${result.attempt.environment}) ${result.attempt.status}`);
    printCoverage(result.attempt?.coverage);
    if (next.circuitBreaker) console.log(`Circuit breaker: ${next.circuitBreaker}${next.bug ? ` (${next.bug})` : ''}`);
    console.log(`Milestones: ${result.milestones.map((item) => `${item.id}=${item.status}${item.detail ? ` (${item.detail})` : ''}`).join(', ')}`);
    const review = result.input.workflow?.review;
    if (review && (result.input.workflow.plan_approved || result.input.workflow.hotfix)) console.log(`Review: ${!review.required ? 'not required' : review.carried ? 'carried' : 'required'} (${(review.required_reasons || []).join('; ')})`);
    if (result.taskFiles) console.log(`Task files: ${result.taskFiles} (rebuildable copies only in scratch/)`);
    if (result.unrecognizedEvents?.length) console.log(`Warning: the ledger holds events no controller writes (${result.unrecognizedEvents.slice(0, 6).join(", ")}${result.unrecognizedEvents.length > 6 ? ", ..." : ""}); they were written around the CLI and prove nothing. Drive the task only through cc-nexs commands.`);
    if (result.postRelease?.length) console.log(`Post-release pending: ${result.postRelease.join('; ')}`);
    console.log(`Progress: ${result.progressFile}`);
    return;
  }
  if (result.kind === 'task-stats') {
    const s = result.stats;
    const hours = (value) => `${(value / 60).toFixed(1)}h`;
    console.log(`cc-nexs stats: ${result.feature.id} ${result.feature.slug} (${result.state})`);
    console.log(`Time: elapsed ${hours(s.elapsed_minutes)}, active ${hours(s.active_minutes)} (gaps over 2h excluded)`);
    console.log(`Test: ${s.test_attempts} attempt(s), ${s.test_deployments} deployed, ${s.test_conflict_attempts} with merge conflicts (${hours(s.conflict_minutes)}), ${s.test_target_advances} target advance(s), deploy wait ${hours(s.deploy_wait_minutes)}`);
    console.log(`Automatic state transitions: ${s.automatic_transitions}`);
    printCoverage(s.latest_coverage);
    console.log(`Human approvals: ${Object.entries(s.human_approvals).map(([gate, n]) => `${gate} ${n}`).join(', ') || 'none'}; auto ${s.auto_approvals}; plan reviews ${s.plan_reviews} (skipped ${s.plan_review_skips}), amendments ${s.plan_amendments}`);
    console.log(`Review: ${s.reviews.consolidated} consolidated, ${s.reviews.closure} closure, ${s.reviews.gateway_b_delta} Gateway B delta, ${s.reviews.blocked} blocked; findings ${Object.entries(s.findings).map(([key, n]) => `${key} ${n}`).join(', ')}`);
    console.log(`Test verification: ${s.test_verifications.passed} passed, ${s.test_verifications.blocked} blocked, ${s.test_verifications.manual_required} manual`);
    console.log(`Candidates: ${s.candidates}; local verification ${s.local_verifications.passed} passed, ${s.local_verifications.failed} failed; base attempts ${s.base_attempts}`);
    return;
  }
  if (result.kind === 'browser-provider') {
    console.log(result.provider
      ? `cc-nexs browser provider (${result.runtime}): ${result.provider}${result.fallback ? ` (fallback: ${result.reason})` : ''}`
      : `cc-nexs browser provider (${result.runtime}): none available (${result.reason}); record manual_required`);
    return;
  }
  if (result.kind === 'candidate-commit') {
    console.log(`cc-nexs candidate: ${result.repository} ${result.commit} on ${result.branch} (${result.staged.length} path(s)); ref ${result.candidateRef}`);
    return;
  }
  if (result.kind === 'dispatch') {
    console.log(`cc-nexs dispatch (${result.runtime}) batch ${result.batch}`);
    for (const row of result.rows) console.log(`- ${row.role}: execution=${row.execution} profile=${row.profile} risk=${row.risk_tier}${row.feature_override ? ' feature_override=true' : ''} model=${row.model} effort=${row.effort}${row.fallback_models.length ? ` fallback=${row.fallback_models.join(',')}` : ''} (${row.source})`);
    if (result.preview) console.log(`Preview (advisory, do not wait for a reply): ${result.preview}`);
    console.log(`After each role really ran: cc-nexs dispatch-result ${result.feature.id} --batch ${result.batch} --role <role> --outcome succeeded|task-failed|model-unavailable --evidence "<what ran>"`);
    return;
  }
  if (result.kind === 'dispatch-result') { console.log(`cc-nexs dispatch result: ${result.role} ${result.outcome} (batch ${result.batch})`); return; }
  if (result.kind === 'verify-panel') {
    if (result.attempt) console.log(`--attempt ${result.attempt} environment_revision=${JSON.stringify(result.environment_revision)}`);
    if (!result.verifiers.length) console.log(`cc-nexs verify panel (${result.runtime}): one Verifier runs ${result.checks.join(', ') || 'the bound smoke and regression checks'}`);
    else {
      console.log(`cc-nexs verify panel (${result.runtime}): ${result.strategy === 'complementary' ? 'divide checks across Verifiers, together cover' : 'each Verifier runs'} ${result.checks.join(', ') || 'the whole matrix'} on the same revision`);
      for (const { id, model } of result.verifiers) {
        const fallback = model.fallback_models?.length ? ` fallback=${model.fallback_models.join(',')}` : '';
        console.log(`- ${id}: ${typeof model === 'string' ? model : `${model.model} (${model.effort}, ${model.source})${fallback}`}`);
      }
    }
    return;
  }
  if (result.kind === 'heavy') {
    console.error(`cc-nexs heavy: ${result.ran} exited ${result.signal || result.status} (slot ${result.slot}${result.waited_ms >= 1000 ? `, waited ${Math.round(result.waited_ms / 1000)}s` : ''})`);
    if (result.status !== 0) process.exitCode = result.status || 1;
    return;
  }
  if (result.kind === 'test-account') {
    if (!result.configured) console.log(`cc-nexs test account: not configured. ${result.message}`);
    else if (result.ran) console.log(`cc-nexs test account: ran ${result.ran} with the account from ${result.source}`);
    else console.log(`cc-nexs test account: ${result.ready ? 'ready' : 'incomplete'} from ${result.source} (user ${result.user}, password ${result.password})`);
    return;
  }
  if (result.kind === 'verify-guides') {
    console.log(`cc-nexs verify guides: ${result.feature.id} ${result.feature.slug}`);
    for (const item of result.repositories) {
      console.log(item.path
        ? `${item.id}@${item.commit.slice(0, 12)}: ${item.source} guide; read with: ${item.read}; features ${item.features.join(', ') || 'none'}`
        : `${item.id}@${item.commit.slice(0, 12)}: no verification guide (run /cc-nexs:verify-skill ${item.id} [--docs|--workspace])`);
    }
    return;
  }
  if (result.kind === 'workspace-stats') {
    for (const task of result.tasks) {
      const s = task.stats;
      console.log(`${task.mode} ${task.feature.id} ${task.feature.slug} (${task.state}${task.source === 'remote' ? ', shared' : ''}): active ${(s.active_minutes / 60).toFixed(1)}h, plan reviews ${s.plan_reviews}/${s.plan_review_skips} skipped, reviews ${s.reviews.consolidated + s.reviews.closure + s.reviews.gateway_b_delta} (${s.reviews.blocked} blocked), test blocked ${s.test_verifications.blocked}`);
    }
    const m = result.summary;
    console.log(`Total: ${m.tasks} task(s), ${m.completed} complete, median active ${(m.median_active_minutes / 60).toFixed(1)}h; plan reviews ${m.plan_reviews} (skipped ${m.plan_review_skips}), auto approvals ${m.auto_approvals}; reviews ${m.reviews} (${m.blocked_reviews} blocked); test verifications blocked ${m.test_verifications_blocked}; findings ${Object.entries(m.findings).map(([key, n]) => `${key} ${n}`).join(', ') || 'none'}; ${result.skipped} non-v2 progress file(s) skipped`);
    const g = result.gardener;
    if (g) {
      console.log(`Verification outcomes: ${g.verification.passed} passed, ${g.verification.product_failed} product failure(s), ${g.verification.needs_input} needed human input`);
      if (Object.keys(g.human_stops).length) console.log(`Stops for a person: ${Object.entries(g.human_stops).map(([state, n]) => `${state} ${n}`).join(', ')}`);
      for (const entry of g.recurring_conflicts.slice(0, 10)) console.log(`Recurring test conflict: ${entry.path} ${entry.conflicts}x in ${entry.tasks} task(s)`);
      for (const suggestion of g.suggestions) console.log(`Shared cause: ${suggestion}`);
    }
    return;
  }
  if (result.kind === 'progress-share') {
    console.log(`cc-nexs progress ${result.unchanged ? 'already shared' : 'shared'}: ${result.feature.id} ${result.state} on ${result.branch} (${result.commit.slice(0, 12)})`);
    return;
  }
  if (result.kind === 'task-reconcile') {
    console.log(`cc-nexs reconcile ${result.status}: ${result.feature.id} ${result.feature.slug} (${result.state}${result.legacy ? ', legacy mode' : ''})`);
    for (const item of result.repositories) {
      const detail = item.status === 'merged' ? `${item.relation}${item.commits ? `, ${item.commits} commit(s)` : ''}`
        : item.reason || `${item.equivalent ?? 0} of ${item.commits ?? 0} commit(s) patch-equivalent, ${item.missing?.length ?? 0} not found`;
      console.log(`  ${item.repository}: ${item.status} in origin/${item.baseBranch || '?'} (${detail})`);
    }
    if (result.reason) console.log(`Reason: ${result.reason}`);
    if (result.status === 'ready') console.log(`Record COMPLETE and reclaim the task's merged worktrees and files after review: cc-nexs reconcile ${result.feature.id} --confirm ${result.token}`);
    if (result.reclaimed) {
      console.log(`Reclaimed: ${result.reclaimed.removed.map((entry) => entry.display).join(', ') || 'nothing left to remove'}`);
      for (const entry of result.reclaimed.failed) console.log(`Not reclaimed: ${entry.display}: ${entry.error}`);
      for (const entry of result.reclaimed.kept) console.log(`Kept: ${entry.display} (${entry.reason})`);
    }
    if (result.status === 'reconciled') console.log('Next: archive docs if needed');
    return;
  }
  if (result.kind === 'plan-amendment') {
    console.log(`cc-nexs plan amendment ${result.amendment.id}: ${result.amendment.status}`);
    console.log(`Feature: ${result.feature.id} ${result.feature.slug}`);
    console.log(`Target: ${result.amendment.target}`);
    console.log(`ACs: ${result.amendment.acs.join(', ')}`);
    console.log(`Paths: ${result.amendment.paths.join(', ')}`);
    console.log(`State: ${result.state}`);
    console.log(`Progress: ${result.progressFile}`);
    return;
  }
  if (result.kind === 'feature-advance') {
    console.log(`cc-nexs advance: ${result.feature.id} ${result.from} -> ${result.to} (revision ${result.revision})`);
    if (result.expectedNext && result.expectedNext !== result.to) {
      console.log(`Note: nextStep() expected ${result.expectedNext}; confirm the active rule's failure mapping requires ${result.to}`);
    }
    console.log(`Progress: ${result.progressFile}`);
    return;
  }
  if (result.kind === 'feature-config-migration') {
    console.log(`cc-nexs feature config ${result.changed ? (result.dryRun ? 'needs migration' : 'migrated') : 'is current'}`);
    console.log(`Feature: ${result.feature.id} ${result.feature.slug}`);
    console.log(`Legacy roles removed: ${result.removedLegacyRoles}`);
    console.log(`risk_tier added: ${result.addedRiskTier}`);
    console.log(`config_version upgraded: ${result.upgradedConfigVersion}`);
    console.log(`Gateway A risk binding: ${result.planRiskBindingStatus}${result.planRiskTier ? ` (${result.planRiskTier})` : ''}`);
    console.log(`Gateway A risk backfilled: ${result.planRiskBindingChanged}`);
    console.log(`Config: ${result.configFile}`);
    return;
  }
  if (result.kind === 'plan-render') {
    console.log(`cc-nexs plan rendered: ${result.output}`);
    return;
  }
  if (result.kind === 'local-verification') {
    console.log(`cc-nexs local verification ${result.status}${result.reused ? ' (reused)' : ''}`);
    console.log(`Feature: ${result.feature.id} ${result.feature.slug}`);
    if (result.attemptDir) console.log(`Attempt: ${result.attemptDir}`);
    console.log(`Progress: ${result.progressFile}`);
    return;
  }
  if (result.kind === 'local-verification-preflight') {
    console.log(`cc-nexs local verification preflight passed (minimum ${result.disk.min_free_gb} GB free)`);
    console.log(result.driver ? 'Use the configured driver.' : 'Run the bound commands and record --evidence-json for each check (check, result, command, exit_code, proof).');
    for (const row of result.checks) console.log(`  ${row.check}: ${row.method}${row.compile ? ' (must run locally)' : row.method === 'browser' ? ' (method=browser, omit exit_code)' : ''}`);
    for (const path of result.disk.reclaimed) console.log(`  reclaimed ${path}`);
    return;
  }
  if (result.kind === 'hotfix-start') {
    console.log(`cc-nexs hotfix ${result.hotfix.severity} scope bound`);
    console.log(`Feature: ${result.feature.id} ${result.feature.slug}`);
    console.log(`Progress: ${result.progressFile}`);
    return;
  }
  if (result.kind === 'hotfix-candidate-boundary') {
    console.log(`cc-nexs P3 candidate boundary ${result.status}`);
    if (result.reason) console.log(`Reason: ${result.reason}`);
    console.log(`Progress: ${result.progressFile}`);
    return;
  }
  if (result.kind === 'test-verification') {
    console.log(`cc-nexs test verification ${result.status}`);
    if (result.coverage && !result.route?.attempt?.coverage) {
      for (const [kind, ids] of Object.entries(result.coverage)) {
        console.log(`  ${kind} (${ids.length}): ${ids.join(', ') || '-'}`);
      }
    }
    console.log(`Attempt: ${result.attempt}`);
    console.log(`Progress: ${result.progressFile}`);
    return;
  }
  if (result.kind === 'release-change-request') {
    console.log(`cc-nexs Gateway B change ${result.request.id} recorded`);
    console.log(`Type: ${result.request.kind}`);
    console.log(`State: ${result.state}`);
    console.log(`Plan: ${result.planHtml}`);
    console.log(`Progress: ${result.progressFile}`);
    return;
  }
  if (result.kind === 'base-preflight') {
    console.log(`cc-nexs base preflight ${result.status}`);
    console.log(`Feature: ${result.feature.id} ${result.feature.slug}`);
    for (const item of result.results) console.log(`Repository: ${item.repository} ${item.status}${item.reason ? ` (${item.reason})` : ''}`);
    console.log(`State: ${result.state}`);
    console.log(`Progress: ${result.progressFile}`);
    return;
  }
  if (result.kind === 'docs-finalize') {
    console.log(`cc-nexs docs finalize ${result.status}${result.alreadyFinalized ? ' (already finalized)' : ''}`);
    console.log(`Feature: ${result.feature.id} ${result.feature.slug}`);
    if (result.sourceCommit) console.log(`Docs candidate: ${result.sourceCommit}`);
    if (result.mergeRequest?.url) console.log(`Merge request: ${result.mergeRequest.url}`);
    if (result.status === 'pending') console.log('Next: rerun finalize-docs after the merge request is merged');
    if (result.reclaimed) {
      console.log(`Reclaimed: ${result.reclaimed.removed.map((entry) => entry.display).join(', ') || 'nothing left to remove'}`);
      for (const entry of result.reclaimed.failed) console.log(`Not reclaimed: ${entry.display}: ${entry.error}`);
      for (const entry of result.reclaimed.kept) console.log(`Kept: ${entry.display} (${entry.reason})`);
    }
    if (result.postRelease?.length) console.log(`Post-release pending (not done by this release): ${result.postRelease.join('; ')}`);
    return;
  }
  if (result.kind === 'base-release') {
    console.log(`cc-nexs base release ${result.status}`);
    console.log(`Feature: ${result.feature.id} ${result.feature.slug}`);
    console.log(`Attempt: ${result.attempt?.id || 'unknown'}`);
    console.log(`Progress: ${result.progressFile}`);
    return;
  }
  if (result.review) {
    console.log(`cc-nexs ${result.mode} review ${result.review.status}`);
    console.log(`Feature: ${result.feature.id} ${result.feature.slug}`);
    return;
  }
  if (result.kind === 'plan-review') {
    console.log(`cc-nexs plan review ${result.status} (round ${result.rounds})`);
    console.log(`State: ${result.state}`);
    console.log(`Feature: ${result.feature.id} ${result.feature.slug}`);
    console.log(`Progress: ${result.progressFile}`);
    return;
  }
  if (result.kind === 'worktree-reclaim') {
    if (!result.applied) { for (const line of formatInventory(result)) console.log(line); return; }
    console.log(`cc-nexs reclaimed ${result.removed.length} item(s)`);
    for (const entry of result.removed) console.log(`  removed ${entry.display}`);
    for (const entry of result.failed) console.log(`  failed  ${entry.display}: ${entry.error}`);
    if (result.failed.length) process.exitCode = 1;
    return;
  }
  if (result.kind === 'test-conflict-resolved') {
    console.log('cc-nexs test conflict resolved and pushed');
    console.log(`Attempt: ${result.attempt.id}`);
    console.log('Next: release-test --resume (add --hotfix in Hotfix mode) continues this exact attempt');
    console.log(`Progress: ${result.progressFile}`);
    return;
  }
  if (result.kind === 'test-conflict-target-advanced') {
    console.log(`cc-nexs test target advanced during conflict resolution (${result.repository}); nothing was pushed`);
    console.log(`Retired attempt: ${result.attempt.id}`);
    console.log('Next: release-test (add --hotfix in Hotfix mode) integrates the new tip; recorded resolutions are replayed for confirmation');
    console.log(`Progress: ${result.progressFile}`);
    return;
  }
  if (result.kind === 'test-release' && result.abandoned) {
    console.log(`cc-nexs test release abandoned: attempt ${result.attempt.id} recorded as failed`);
    console.log('Next: release-test --retry (add --hotfix in Hotfix mode) deploys again, or advance --recover returns the candidate for repair');
    console.log(`Progress: ${result.progressFile}`);
    return;
  }
  if (result.kind === 'test-release') {
    const status = result.dryRun ? 'preflight passed' : result.attempt?.status || 'unknown';
    console.log(`cc-nexs test release ${status}`);
    console.log(`Feature: ${result.feature.id} ${result.feature.slug}`);
    console.log(`Environment: ${result.environment}`);
    for (const repo of result.repositories) {
      console.log(`Repository: ${repo.id} ${repo.sourceCommit} -> ${repo.delivery === 'local' ? `local:${repo.worktree}` : repo.targetBranch}`);
    }
    if (result.attempt) console.log(`Attempt: ${result.attempt.id}`);
    if (['deploying', 'awaiting_receipt'].includes(result.attempt?.status)) {
      console.log(result.waited
        ? `CI/CD: still deploying after ${result.waited.polls} poll(s); keep waiting with release-test --resume --wait (not a stop)`
        : 'CI/CD: deploying; wait with release-test --resume --wait (not a stop)');
      if (result.attempt.reason) console.log(`Waiting for: ${result.attempt.reason}`);
    }
    if (result.verificationPrerequisites?.ready === false) {
      console.log(`Post-deploy verification prerequisites pending: ${result.verificationPrerequisites.missing.join(', ')}`);
    }
    console.log(`Progress: ${result.progressFile}`);
    return;
  }
  if (typeof result.gate !== 'string') { console.log(JSON.stringify(result, null, 2)); return; }
  const gate = result.gate.toUpperCase();
  const status = result.alreadyApproved ? 'already approved' : 'approved';
  console.log(`cc-nexs ${gate} ${status}`);
  console.log(`Feature: ${result.feature.id} ${result.feature.slug}`);
  console.log(`State: ${result.state}`);
  console.log(`Approver: ${result.approver}`);
  console.log(`Approved at: ${result.approvedAt}`);
  console.log(`Progress: ${result.progressFile}`);
}

function printUsage() {
  console.error('Usage:');
  console.error('  cc-nexs init-lean <slug> --description <text> [--id <id>] [--repos a,b] [--risk-tier auto|low|medium|high|critical] [--auto-plan]');
  console.error('  cc-nexs init-hotfix <slug> --description <text> [--bug-key <key>] [--repos a,b] [--related <id>] [--bug-file <path>]');
  console.error('  cc-nexs environment <feature-id> [--progress <path>]');
  console.error('  cc-nexs next <feature-id> [--no-auto-test-release] [--progress <path>]');
  console.error('  cc-nexs status <feature-id> [--no-auto-test-release] [--progress <path>]');
  console.error('  cc-nexs advance <feature-id> --from <state> --to <state> [--reason <text>] [--recover [--authorization-evidence <text>]] [--progress <path>]');
  console.error('  cc-nexs record-derived-binding <feature-id> [--progress <path>]');
  console.error('  cc-nexs stats <feature-id> [--progress <path>]');
  console.error('  cc-nexs stats --all [--since <date>] [--remote]');
  console.error('  cc-nexs share-progress <feature-id> [--progress <path>]');
  console.error('  cc-nexs verify-guides <feature-id> [--progress <path>]');
  console.error('  cc-nexs review-panel <feature-id> [--runtime <claude|codex|pi>] [--round <consolidated|closure|gateway-b-delta>] [--progress <path>]');
  console.error('  cc-nexs run-reviewer <feature-id> --reviewer <id> --brief <file> [--round <round>] [--progress <path>]');
  console.error('  cc-nexs record-reviewer <feature-id> --reviewer <id> --model <model> --findings-file <file> [--round <round>] [--progress <path>]');
  console.error('  cc-nexs browser-provider --runtime <claude|codex|pi>');
  console.error('  cc-nexs test-account [--check] | test-account -- <command> [args...]');
  console.error('  cc-nexs heavy -- <command> [args...]');
  console.error('  cc-nexs resolve-test-conflict <feature-id> [--progress <path>]');
  console.error('  cc-nexs reclaim-worktrees [--sizes] [--confirm <token>]');
  console.error('  cc-nexs reconcile <feature-id> [--confirm <token>] [--progress <path>]');
  console.error('  cc-nexs switch-test-target --request <json-file>');
  console.error('  cc-nexs revise-hotfix <bug-key> --reason <text> --authorization-evidence <text> [--promote-lean] [--progress <path>]');
  console.error('  cc-nexs approve-plan <feature-id> [--approver <name>] [--auto] [--design <draft>] [--progress <path>]');
  console.error('  cc-nexs approve-release <feature-id> [--approver <name>] [--progress <path>]');
  console.error('    [--test-exception --authorization-evidence <text> --reason <text> --environment-evidence <text> --rollback-evidence <text>]');
  console.error('  cc-nexs release-test <feature-id> [--resume [--wait[=<minutes>]] | --retry] [--dry-run] [--hotfix] [--progress <path>]');
  console.error('  cc-nexs release-test <feature-id> --abandon --authorization-evidence <text> [--reason <text>] [--progress <path>]');
  console.error('  Evidence controls verify-local, record-review and record-test-verification accept --advance [--no-auto-test-release]');
  console.error('  cc-nexs verify-local <feature-id> [--preflight|--passed|--failed|--deferred-to-test --evidence-json <json>] [--progress <path>]');
  console.error('  cc-nexs record-review <feature-id> --document-findings [--not-reproduced <finding-id>]... [--closure|--gateway-b-delta] [--progress <path>]');
  console.error('  cc-nexs record-plan-review <feature-id> <--passed|--blocked|--skipped --reason <text>> [--finding <P0/P1 text>] [--progress <path>]');
  console.error('  cc-nexs amend-plan <feature-id> --ac <id> --path <path> --reason <text> [--target <feature|test-integration>] [--progress <path>]');
  console.error('  cc-nexs record-amendment-review <feature-id> --amendment <id> <--passed|--blocked> [--finding <P0/P1 text>] [--progress <path>]');
  console.error('  cc-nexs start-hotfix <feature-id> [--level <P0|P1|P2|P3>] [--related <feature-id>] [--progress <path>]');
  console.error('  cc-nexs assert-hotfix-candidate <feature-id> [--progress <path>]');
  console.error('  cc-nexs record-test-verification <feature-id> <--passed|--blocked|--manual-required> --evidence-json <json>... --attempt <id> [--progress <path>]');
  console.error('  cc-nexs record-test-verification <feature-id> --verifier-json <json> --verifier-json <json>... [--confirm-json <json>]... --attempt <id> [--progress <path>]');
  console.error('  cc-nexs verify-panel <feature-id> [--runtime <claude|codex|pi>] [--progress <path>]');
  console.error('  cc-nexs commit-candidate <feature-id> --repo <repository-id> --message <text> --path <path> [--path <path>] [--compile-only <caller>]');
  console.error('  cc-nexs dispatch <feature-id> --role <role> [--role <role>] --reason <text> [--difficulty routine|moderate|complex] [--runtime <claude|codex|pi>] [--context <key>]');
  console.error('  cc-nexs dispatch-result <feature-id> --batch <id> --role <role> --outcome succeeded|task-failed|model-unavailable --evidence <text>');
  console.error('  cc-nexs record-test-verification <feature-id> --shard-json <json> --shard-json <json>... --attempt <id> [--progress <path>]');
  console.error('  cc-nexs request-release-changes <feature-id> --type <evidence|implementation|scope> --feedback <text> [--authorization-evidence <text>] [--ac <id>] [--path <path>] [--progress <path>]');
  console.error('  cc-nexs release-base <feature-id> [--progress <path>]');
  console.error('  cc-nexs base-preflight <feature-id> [--progress <path>]');
  console.error('  cc-nexs finish-base-sync <feature-id> [--path <repo>:<path>] [--progress <path>]');
  console.error('  cc-nexs finalize-docs <feature-id> [--progress <path>]');
  console.error('  cc-nexs render-plan <feature-id> [--progress <path>]');
  console.error('  cc-nexs migrate-feature-config <feature-id> [--dry-run] [--bind-plan-risk] [--progress <path>]');
  console.error('  cc-nexs model-gateway <inspect|prepare|view|start|feedback|result> --request <json-file>');
}

const invokedDirectly = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (invokedDirectly) {
  let result;
  try {
    result = runCcNexsCommand(process.argv.slice(2));
  } catch (error) {
    // Controller errors may follow durable side effects; usage text would imply a syntax mistake.
    if (!error.message.startsWith('[cc-nexs]')) printUsage();
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  }
  if (result) {
    try { printResult(result); if (result.route) printResult(result.route); }
    catch (error) { console.error(`Warning: command completed; output rendering failed: ${error.message}`); console.log(JSON.stringify({ kind: result.kind, progressFile: result.progressFile }, null, 2)); }
  }
}
