// Independent Verifiers share a revision. A configured panel covers the full
// matrix per member, or assigns complementary checks by risk.
//   - failed when two Verifiers failed it, or one did and an independent rerun confirmed it;
//   - a single unconfirmed failure must be rerun (--confirm-json) before it is recorded;
//   - passed when at least one Verifier passed it and none failed;
//   - not_run when no Verifier could run it (it becomes a human-input blocker).
//
//   verify:
//     panel:            # a list for every runtime, or a map of claude/codex/pi lists
//       - id: v1        # native Verifier on the role routing
//       - id: v2
//         profile: acceptance-alt   # or model: <id> (+ effort)

import { assertCheckEvidence, checkDetail } from './verification-evidence.mjs';
import { nativeReviewerModel } from './review-panel.mjs';

const ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
const RUNTIMES = new Set(['claude', 'codex', 'pi']);
export function verificationStrategy(verify = {}) {
  const strategy = verify.strategy ?? 'full';
  if (!['full', 'complementary'].includes(strategy)) throw new Error('[cc-nexs] verify.strategy must be full or complementary');
  return strategy;
}

const CONCLUSION = { passed: '测试结论: 通过', blocked: '测试结论: 阻塞' };

export function resolveVerifyPanel(verify = {}, runtime) {
  verificationStrategy(verify);
  if (!RUNTIMES.has(runtime)) throw new Error(`[cc-nexs] invalid verification runtime: ${runtime}`);
  let entries = verify.panel;
  if (entries === undefined) return [];
  if (entries && typeof entries === 'object' && !Array.isArray(entries)) {
    const unknown = Object.keys(entries).filter((key) => !RUNTIMES.has(key));
    if (unknown.length) throw new Error(`[cc-nexs] verify.panel keys must be claude, codex, or pi: ${unknown.join(', ')}`);
    entries = entries[runtime];
    if (entries === undefined) return [];
  }
  if (!Array.isArray(entries) || entries.length < 2) throw new Error('[cc-nexs] verify.panel needs at least two Verifiers; leave it unset for a single Verifier');
  const seen = new Set();
  return entries.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('[cc-nexs] each verify.panel entry must be an object');
    const verifier = { ...entry, id: entry.id ?? `v${index + 1}` };
    if (!ID.test(verifier.id)) throw new Error(`[cc-nexs] verify.panel id must be lowercase letters, digits, and dashes: ${verifier.id}`);
    if (seen.has(verifier.id)) throw new Error(`[cc-nexs] duplicate verify.panel id: ${verifier.id}`);
    seen.add(verifier.id);
    for (const field of ['profile', 'model', 'effort']) {
      if (verifier[field] !== undefined && (typeof verifier[field] !== 'string' || !verifier[field].trim())) {
        throw new Error(`[cc-nexs] verify.panel ${verifier.id} ${field} must be a non-empty string`);
      }
    }
    if (verifier.fallback_models !== undefined && (!Array.isArray(verifier.fallback_models) || verifier.fallback_models.some(id => !text(id)))) {
      throw new Error(`[cc-nexs] verify.panel ${verifier.id} fallback_models must be model ids`);
    }
    return verifier;
  });
}

export function verifyPanelModels(panel, { runtime, models, roleSelection = null }) {
  return panel.map(verifier => {
    const selected = nativeReviewerModel(verifier, { runtime, models });
    const model = roleSelection?.source === 'feature' ? roleSelection : selected || roleSelection;
    const fallback = model?.source === 'feature' ? model.fallback_models : verifier.fallback_models ?? model?.fallback_models;
    if (fallback && (!Array.isArray(fallback) || fallback.some(id => !text(id)))) {
      throw new Error(`[cc-nexs] invalid fallback models for Verifier ${verifier.id}`);
    }
    return { id: verifier.id, model: model ? { ...model, ...(fallback && { fallback_models: fallback }) } : 'role routing' };
  });
}

function text(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function mergeVerifierResults(verifiers, { requiredChecks = [], confirmations = [], panel = [], strategy = 'full' } = {}) {
  if (!Array.isArray(verifiers) || verifiers.length < 2) throw new Error('[cc-nexs] a verification panel needs at least two Verifier results');
  const ids = verifiers.map((item) => item?.verifier);
  if (ids.some((id) => !text(id)) || new Set(ids).size !== ids.length) throw new Error('[cc-nexs] each Verifier result needs a unique verifier id');
  if (panel.length) {
    const expected = panel.map((item) => item.id).sort();
    if (JSON.stringify([...ids].sort()) !== JSON.stringify(expected)) {
      throw new Error(`[cc-nexs] the verification panel is ${expected.join(', ')}; got results from ${ids.join(', ')}`);
    }
  }
  verificationStrategy({ strategy });
  const checks = new Set(requiredChecks);
  const votes = new Map();
  for (const verifier of verifiers) {
    if (!text(verifier.model)) throw new Error(`[cc-nexs] Verifier ${verifier.verifier} must name the model it ran on`);
    const member = panel.find(item => item.id === verifier.verifier);
    const selection = typeof member?.model === 'object' ? member.model : member;
    const pinned = selection?.model;
    if (pinned && !['inherit', 'role routing'].includes(pinned)
        && ![pinned, ...(selection.fallback_models || [])].includes(verifier.model)) {
      throw new Error(`[cc-nexs] Verifier ${verifier.verifier} reported model ${verifier.model}; use the selected model ${pinned} or a configured fallback`);
    }
    if (!Array.isArray(verifier.checks) || !verifier.checks.length) throw new Error(`[cc-nexs] Verifier ${verifier.verifier} has no checks`);
    const byCheck = new Map();
    for (const entry of verifier.checks) {
      if ((entry?.model && entry.model !== verifier.model) || (entry?.verifier && entry.verifier !== verifier.verifier)) {
        throw new Error(`[cc-nexs] check does not match Verifier ${verifier.verifier} and its model`);
      }
      assertCheckEvidence(entry);
      if (byCheck.has(entry.check)) throw new Error(`[cc-nexs] duplicate result from ${verifier.verifier} for ${entry.check}`);
      byCheck.set(entry.check, { ...entry, verifier: verifier.verifier });
      checks.add(entry.check);
    }
    votes.set(verifier.verifier, byCheck);
  }
  if (strategy === 'full') {
    for (const [id, byCheck] of votes) {
      // A new probe may be specific to one client. Never discard its failures.
      for (const check of requiredChecks.length ? requiredChecks : checks) {
        if (!byCheck.has(check)) throw new Error(`[cc-nexs] Verifier ${id} did not report ${check}`);
      }
    }
  }
  const confirmed = new Map();
  for (const item of confirmations) {
    if (!checks.has(item?.check) || !['passed', 'failed'].includes(item.result) || !text(item.proof) || !ids.includes(item.verifier)) {
      throw new Error('[cc-nexs] a confirmation needs a matrix check, result passed or failed, proof, and the verifier that reran it');
    }
    if (item.model && item.model !== verifiers.find(member => member.verifier === item.verifier).model) {
      throw new Error('[cc-nexs] confirmation model does not match the assigned Verifier');
    }
    assertCheckEvidence(item);
    if (confirmed.has(item.check)) throw new Error(`[cc-nexs] duplicate confirmation for ${item.check}`);
    confirmed.set(item.check, item);
  }
  const rows = [];
  const disputed = [];
  for (const check of checks) {
    const entries = [...votes.values()].map((byCheck) => byCheck.get(check)).filter(Boolean);
    if (!entries.length) throw new Error(`[cc-nexs] no Verifier reported ${check}`);
    const failed = entries.filter((entry) => entry.result === 'failed');
    const passed = entries.filter((entry) => entry.result === 'passed');
    const rerun = confirmed.get(check);
    if (rerun && failed.length !== 1) throw new Error(`[cc-nexs] ${check} has no single failure to confirm`);
    let result;
    if (failed.length >= 2) result = 'failed';
    else if (failed.length === 1) {
      if (!rerun) { disputed.push(`${check} (failed only by ${failed[0].verifier})`); continue; }
      if (rerun.verifier === failed[0].verifier) throw new Error(`[cc-nexs] ${check} must be confirmed by a Verifier other than ${failed[0].verifier}`);
      result = rerun.result;
    } else if (passed.length) result = 'passed';
    else {
      const other = new Set(entries.filter((entry) => entry.result !== 'not_run').map((entry) => entry.result));
      if (other.size > 1) throw new Error(`[cc-nexs] ${check} has conflicting carried and waived evidence`);
      result = [...other][0] || 'not_run';
    }
    const decision = rerun || (result === 'not_run' && entries.find(entry => text(entry.required_input) || text(entry.blocked_by)))
      || entries.find((entry) => entry.result === result);
    rows.push({ check, result, entries, decision, ...(rerun && { confirmation: rerun }) });
  }
  if (disputed.length) {
    throw new Error(`[cc-nexs] rerun these checks with another Verifier and record the outcome with --confirm-json before recording the panel: ${disputed.join('; ')}`);
  }
  const notRun = rows.filter((row) => row.result === 'not_run');
  // One matrix decision can still require several independent inputs. Keep each
  // request for validation and approval, even when the check IDs are identical.
  const blockers = notRun.flatMap((row) => {
    const requests = row.entries.filter(entry => text(entry.required_input))
      .sort((a, b) => a.verifier.localeCompare(b.verifier));
    // A row with no concrete request must still fail the manual blocker check.
    return (requests.length ? requests : [row.decision]).map(entry => ({
      ...entry, type: 'human_input_required',
      attempted: entry.attempted || row.entries.map((item) => `${item.verifier}: ${item.reason}`).join('; '),
      required_input: entry.required_input || '', resume_action: entry.resume_action || '',
    }));
  });
  const status = rows.some((row) => row.result === 'failed') ? 'blocked' : notRun.length ? 'manual_required' : 'passed';
  const evidence = [
    ...rows.flatMap((row) => row.entries.map(({ type, ...entry }) => entry)),
    ...rows.filter((row) => row.confirmation).map((row) => ({ check: row.check, verifier: row.confirmation.verifier, result: row.confirmation.result, proof: row.confirmation.proof, type: 'confirmation' })),
    ...rows.map((row) => ({ ...row.decision, type: 'panel_result' })),
    ...(status === 'manual_required' ? blockers : []),
  ];
  return { status, rows, evidence, models: Object.fromEntries(verifiers.map((item) => [item.verifier, item.model])) };
}

function cell(value) {
  return String(value ?? '').replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim();
}

export function renderPanelVerification({ attemptId, environmentRevision = {}, status, rows, models }) {
  const ids = Object.keys(models);
  const revision = Object.entries(environmentRevision).map(([repo, sha]) => `${repo}@${String(sha).slice(0, 12)}`).join(', ');
  return [
    `### ${attemptId} — verification panel`,
    '',
    `- Environment revision: ${revision || 'n/a'}`,
    `- Verifiers: ${ids.map((id) => `${id} (${models[id]})`).join(', ')}`,
    '',
    `| Check | ${ids.join(' | ')} | Result |`,
    `|---|${ids.map(() => '---|').join('')}---|`,
    ...rows.map((row) => `| ${cell(row.check)} | ${ids.map((id) => {
      const entry = row.entries.find((item) => item.verifier === id);
      return entry ? cell(`${entry.result}: ${checkDetail(entry)}`) : '—';
    }).join(' | ')} | ${cell(row.confirmation ? `${row.result} (rerun by ${row.confirmation.verifier})` : row.result)} |`),
    '',
    CONCLUSION[status] || '- Result: manual_required (see the human-input blockers above)',
    '',
  ].join('\n');
}
