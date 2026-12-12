// A tested candidate that conflicts with a moved base is synced (base merged into the
// feature branch, conflicts resolved), built locally, and released through the MR; it
// is not reviewed or tested again. Syncing a candidate clears its evidence, so the
// tested candidate's evidence is kept here first, and is carried over only when Git
// proves the new candidate is that candidate plus the base and nothing else, and the
// new candidate passed local verification.

import { execFileSync } from 'node:child_process';

import { changesOutsideConflicts } from './git-paths.mjs';
import { assertRecordedLocalVerification } from './local-evidence.mjs';
import { appendMutationEvent, candidateFingerprint, readProgressV2, writeProgressV2 } from './progress-v2.mjs';
import { verificationScopeHash } from './verification-evidence.mjs';
import { reviewCarried } from './review-carry.mjs';

const LOCAL_READY = { lean: ['passed', 'deferred_to_test'], hotfix: ['passed', 'deferred_to_test'] };

function git(repo, args) {
  const output = execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return args.includes('-z') ? output : output.trim();
}

// The evidence worth carrying: the latest verified test attempt of the candidate being
// synced, with its Review and any release approval for that same candidate.
export function captureBaseSyncCarry(progress, source) {
  const fingerprint = candidateFingerprint(source);
  const attempt = progress.delivery?.test?.attempts?.at(-1);
  if (!attempt || attempt.invalidated_at || attempt.status !== 'verified' || attempt.fingerprint !== fingerprint) {
    // A candidate that is itself a carried sync keeps the original tested evidence when
    // the base moves again; the proof walks the chain of base merges back to it.
    if (!baseSyncCarryReady(progress) || progress.base_sync.to_fingerprint !== fingerprint) return null;
    const gate = progress.gates?.release;
    const releaseGate = progress.base_sync.release_gate || (gate?.approved && gate.binding?.candidate_fingerprint === fingerprint ? structuredClone(gate) : null);
    return { ...progress.base_sync, release_gate: releaseGate, to_source: null, to_fingerprint: null };
  }
  const reviewed = (progress.review?.status === 'passed' && progress.review.candidate_fingerprint === fingerprint) || reviewCarried(progress, fingerprint);
  const review = reviewed ? structuredClone(progress.review) : null;
  const gate = progress.gates?.release;
  const releaseGate = gate?.approved && gate.binding?.candidate_fingerprint === fingerprint ? structuredClone(gate) : null;
  return { from_fingerprint: fingerprint, from_source: { ...source }, test_attempt: attempt.id, review, release_gate: releaseGate, to_source: null, to_fingerprint: null };
}

export function recordBaseSyncCarry(file, carry) {
  const progress = readProgressV2(file);
  progress.base_sync = carry;
  // The failed attempt remains in the history. It no longer describes
  // the candidate being prepared by this sync.
  if (progress.delivery?.base?.status === 'failed') progress.delivery.base.status = 'idle';
  appendMutationEvent(progress, { type: 'base.sync_carry_recorded', actor: 'git-custodian', data: carry && { from_fingerprint: carry.from_fingerprint, test_attempt: carry.test_attempt, approved: Boolean(carry.release_gate) } });
  writeProgressV2(file, progress);
  return progress;
}

// Once the synced candidate refs exist, name the candidate the evidence may carry to.
export function completeBaseSyncCarry(file, context) {
  const progress = readProgressV2(file);
  if (!progress.base_sync) return progress;
  if (!onlyBaseMerges(context, progress.base_sync)) return recordBaseSyncCarry(file, null);
  const { source } = context;
  progress.base_sync = { ...progress.base_sync, to_source: { ...source }, to_fingerprint: candidateFingerprint(source) };
  appendMutationEvent(progress, { type: 'base.sync_carry_completed', actor: 'git-custodian', data: { to_fingerprint: progress.base_sync.to_fingerprint } });
  writeProgressV2(file, progress);
  return progress;
}

// Cheap check for the state machine: the current local verification is for the synced candidate.
export function baseSyncCarryReady(progress) {
  const carry = progress.base_sync;
  const local = progress.local_verification;
  const attempt = progress.delivery?.test?.attempts?.at(-1);
  return Boolean(carry?.test_attempt && attempt?.id === carry.test_attempt && !attempt.invalidated_at
    && attempt.status === 'verified' && attempt.verification?.scope_sha256 === verificationScopeHash(progress)
    && carry.to_fingerprint && local?.candidate_fingerprint === carry.to_fingerprint
    && (LOCAL_READY[progress.mode] || []).includes(local.status));
}

function onlyBaseMerges(context, carry) {
  for (const item of context.repositories) {
    const tested = carry.from_source[item.id];
    if (!tested) return false;
    const base = item.assignment.base_branch || item.repository.base_branch;
    let commit = item.sourceCommit;
    while (commit !== tested) {
      const parents = git(item.repository.absolute_path, ['show', '-s', '--format=%P', commit]).split(' ').filter(Boolean);
      if (parents.length !== 2) return false;
      try { git(item.repository.absolute_path, ['merge-base', '--is-ancestor', parents[1], `refs/remotes/origin/${base}`]); } catch { return false; }
      if (changesOutsideConflicts(item.repository.absolute_path, parents[0], parents[1], commit).length) return false;
      commit = parents[0];
    }
  }
  return Object.keys(carry.from_source).length === context.repositories.length;
}

export function provenBaseSyncCarry(context, { expectedChecks = [] } = {}) {
  const carry = context.progress.base_sync;
  if (!carry?.to_fingerprint || carry.to_fingerprint !== candidateFingerprint(context.source)) return null;
  if (!baseSyncCarryReady(context.progress) || !onlyBaseMerges(context, carry)) return null;
  assertRecordedLocalVerification(context.progress, { source: context.source, fingerprint: carry.to_fingerprint, expectedChecks });
  return carry;
}
