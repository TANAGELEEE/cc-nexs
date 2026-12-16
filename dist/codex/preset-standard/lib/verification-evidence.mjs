import { jsonValuesEqual } from './canonical-json.mjs';
import { planCheckRows } from './plan-contract.mjs';

const text = (value) => typeof value === 'string' && value.trim();

// A pass describes a fresh observation on the deployed revision. An inspection
// or earlier run has a separate place in the report, never a second TEST pass.
export function assertCheckEvidence(item) {
  const check = item?.check;
  if (!text(check) || check !== check.trim()) throw new Error('[cc-nexs] test verification requires structured evidence with check IDs');
  const problem = (reason) => { throw new Error(`[cc-nexs] test verification ${check}: ${reason}`); };
  switch (item.result) {
    case 'passed':
    case 'failed':
      if (!text(item.proof)) problem(`${item.result} needs proof`);
      if (item.from_attempt || item.local_check || item.authorization_evidence
        || ['local', 'static', 'inspection', 'carried', 'waived'].includes(item.method?.toLowerCase?.())
        || /^(?:N\/A\b|not executed\b|carried from\b|LV-\d+\b|local (?:only|evidence|check)\b|(?:引用|沿用)?本地(?:验证|驗證|检查|檢查|证据|證據))/i.test(item.proof.trim())) {
        problem('use a fresh environment observation, record carried evidence separately and keep local checks in LV');
      }
      break;
    case 'carried':
      if (!text(item.from_attempt) || !text(item.reason)) problem('carried needs from_attempt and reason');
      break;
    case 'waived':
      if (!text(item.authorization_evidence)) problem("waived needs the user's authorization_evidence");
      break;
    case 'not_run':
      if (!text(item.reason)) problem('not_run needs a reason');
      break;
    default:
      problem(`result must be passed, failed, not_run, waived, or carried, found ${item.result ?? '<missing>'}`);
  }
}

export function checkDetail(item) {
  if (item.result === 'waived') return item.authorization_evidence;
  if (item.result === 'carried') return `${item.from_attempt}: ${item.reason}`;
  return item.proof || item.reason;
}

export function verificationScopeHash(progress) {
  return progress.mode === 'hotfix' ? progress.hotfix?.scope_binding?.hotfix_scope_sha256 : progress.gates?.plan?.binding?.combined_sha256;
}

// The shared test environment keeps moving as other tasks deploy. A later
// revision that still contains this candidate's integration proves the same
// candidate, so its evidence is kept under observed_environment_revision.
// resolve(repository, revision, integrationCommit) is the Git ancestry check.
export function adoptContainingRevisions(attempt, items, resolve) {
  const bound = attempt.environment_revision || {};
  const repositories = Object.keys(attempt.integrations || {});
  const resolved = new Map();
  const contains = (repository, revision) => {
    const key = `${repository}\0${revision}`;
    if (!resolved.has(key)) resolved.set(key, resolve(repository, revision, attempt.integrations[repository].integrationCommit));
    return resolved.get(key);
  };
  for (const item of items) {
    if (!item || typeof item !== 'object' || !Object.hasOwn(item, 'environment_revision')) continue;
    let observed = item.environment_revision;
    if (typeof observed === 'string' && repositories.length === 1) observed = { [repositories[0]]: observed };
    if (!observed || typeof observed !== 'object' || jsonValuesEqual(observed, bound)) continue;
    const adopted = {};
    for (const repository of repositories) {
      const revision = observed[repository] ?? bound[repository];
      adopted[repository] = revision === bound[repository] ? revision : contains(repository, revision)?.revision;
    }
    if (Object.values(adopted).some((revision) => !revision)) continue;
    delete item.environment_revision;
    item.observed_environment_revision = adopted;
  }
  return items;
}

// Check a worker's envelope as well as individual rows before reducing them
// to panel votes or shard evidence. from_attempt is separate carry provenance.
export function assertVerificationIdentity(attempt, items, scope = attempt.scope_sha256) {
  const expected = {
    attempt: attempt.id, attempt_id: attempt.id, environment: attempt.environment,
    environment_revision: attempt.environment_revision, scope_sha256: scope,
    candidate: attempt.source, candidate_fingerprint: attempt.fingerprint,
  };
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    for (const [field, value] of Object.entries(expected)) {
      if (Object.hasOwn(item, field) && !jsonValuesEqual(item[field], value)) {
        if (field === 'environment_revision') {
          throw new Error(`[cc-nexs] stale verification evidence for ${item.check || item.verifier || item.shard || 'result'}: test revision ${JSON.stringify(item[field])} does not contain this candidate's integration; verify on a deployment that includes it`);
        }
        throw new Error(`[cc-nexs] stale verification evidence for ${item.check || item.verifier || item.shard || 'result'}: ${field} does not match attempt ${attempt.id}`);
      }
    }
  }
}

// A supplement can contain both single-verifier checks and a panel decision.
// Only the votes on the same check are superseded by that decision.
export function verificationDecisions(evidence = []) {
  const panel = new Set(evidence.filter(row => row?.type === 'panel_result').map(row => row.check));
  return evidence.filter(row => !panel.has(row?.check) || row.type === 'panel_result');
}

// Carry only a check that actually ran. In particular, a panel member's
// individual pass cannot overrule the panel's final failure on that check.
function assertCarry(item, attempts, scopeHash) {
  const current = attempts.at(-1);
  let from = item.from_attempt;
  for (let i = attempts.length - 2; i >= 0; i -= 1) {
    const previous = attempts[i];
    const result = previous.verification;
    if (!result) continue;
    if (!scopeHash || previous.id !== from || previous.invalidated_at || !previous.environment_revision
      || previous.environment !== current.environment || !jsonValuesEqual(previous.target, current.target)
      || result.scope_sha256 !== scopeHash || !['passed', 'blocked'].includes(result.result)) break;
    const decision = verificationDecisions(result.evidence).find(row => row?.check === item.check);
    if (decision?.result === 'passed') {
      assertCheckEvidence(decision);
      return;
    }
    if (decision?.result !== 'carried' || !text(decision.from_attempt)) break;
    from = decision.from_attempt;
  }
  throw new Error(`[cc-nexs] ${item.check} requires passing proof from the previous valid verification on the same scope and test target`);
}

// Validate the decisions, not individual panel votes. Keep a local-only AC
// grounded in the exact candidate even when its command fails on the baseline.
export function verificationCoverage({ progress, scope, requiredChecks, deferred, decisions, status }) {
  const coverage = { local: [], tested: [], carried: [], waived: [] };
  const local = progress.local_verification?.attempts?.at(-1);
  coverage.local = (local?.evidence || []).filter((item) => item.result === 'passed').map((item) => item.check.trim());
  const seen = new Set();
  for (const item of decisions) {
    assertCheckEvidence(item);
    if ((/^LV-/.test(item.check) || coverage.local.includes(item.check)) && !deferred.includes(item.check)) {
      throw new Error(`[cc-nexs] ${item.check} is a local check, not a deployed acceptance check`);
    }
    if (seen.has(item.check)) throw new Error(`[cc-nexs] duplicate test verification check: ${item.check}`);
    seen.add(item.check);
    if (item.result === 'carried') assertCarry(item, progress.delivery.test.attempts, verificationScopeHash(progress));
    if (item.result === 'passed') coverage.tested.push(item.check);
    else if (item.result === 'waived' || item.result === 'carried') coverage[item.result].push(item.check);
    else if (status === 'passed') throw new Error(`[cc-nexs] cannot pass with ${item.check} ${item.result}`);
  }
  if (status !== 'passed') return coverage;
  const missing = requiredChecks.filter((check) => !seen.has(check));
  if (missing.length) throw new Error(`[cc-nexs] missing test verification checks: ${missing.join(', ')}`);
  const unclosed = deferred.filter((check) => !coverage.tested.includes(check) && !coverage.waived.includes(check));
  if (unclosed.length) throw new Error(`[cc-nexs] deferred checks require fresh test evidence or the user's waiver: ${unclosed.join(', ')}`);
  const tvRows = planCheckRows(scope, 'TV');
  if (!coverage.tested.length || (tvRows.length && !tvRows.some(({ check }) => coverage.tested.includes(check)))) {
    throw new Error('[cc-nexs] acceptance requires a fresh environment check on the deployed revision');
  }
  if (progress.mode === 'lean') {
    const lvRows = planCheckRows(scope, 'LV');
    const covered = new Set(tvRows.flatMap((row) => row.acs));
    for (const row of lvRows) {
      if (coverage.local.includes(row.check) || deferred.includes(row.check)) {
        for (const ac of row.acs) covered.add(ac);
      }
    }
    const unsupported = [...new Set(lvRows.flatMap((row) => row.acs).filter((ac) => !covered.has(ac)))];
    if (unsupported.length) throw new Error(`[cc-nexs] local-only ACs need passing candidate evidence: ${unsupported.join(', ')}`);
  }
  return coverage;
}
