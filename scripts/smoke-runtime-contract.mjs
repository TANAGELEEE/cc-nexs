#!/usr/bin/env node
// Deterministic runtime contract smoke for cc-nexs document locations and mode semantics.
//
// This does not invoke an LLM. It proves the packaged templates, state-machine module,
// Lean state and hotfix document locations line up with the shared SOP.

import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL, fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(import.meta.url), '../..');
const DIST = join(ROOT, 'dist', 'preset-standard');
const TEMPLATES = join(DIST, 'templates');
const errors = [];
const tmp = mkdtempSync(join(tmpdir(), 'cc-nexs-runtime-contract-'));
const repo = join(tmp, 'repo');
const allDocs = join(repo, 'all-docs');

function fail(message) {
  errors.push(message);
}

function assert(condition, message) {
  if (!condition) fail(message);
}

function run(command, args, options = {}) {
  return execFileSync(command, args, {
    cwd: options.cwd || repo,
    encoding: 'utf-8',
    stdio: options.stdio || 'pipe',
  });
}

function copyDir(src, dst) {
  mkdirSync(dst, { recursive: true });
  for (const entry of readdirSync(src)) {
    const s = join(src, entry);
    const d = join(dst, entry);
    const st = statSync(s);
    if (st.isDirectory()) copyDir(s, d);
    else if (st.isFile()) copyFileSync(s, d);
  }
}

function rewritePlaceholders(dir, id, slug) {
  for (const entry of readdirSync(dir)) {
    const p = join(dir, entry);
    const st = statSync(p);
    if (st.isDirectory()) {
      rewritePlaceholders(p, id, slug);
    } else if (st.isFile() && /\.(md|json)$/.test(entry)) {
      const text = readFileSync(p, 'utf-8')
        .replaceAll('{编号}', id)
        .replaceAll('{需求短名}', slug);
      writeFileSync(p, text, 'utf-8');
    }
  }
}

async function exerciseLeanDelivery({ id, slug }) {
  const git = (cwd, ...args) => run('git', args, { cwd }).trim();
  const docsRemote = join(tmp, 'docs.git');
  const apiRemote = join(tmp, 'api.git');
  const repositories = ['docs', 'api'].map(name => {
    const path = name === 'docs' ? 'all-docs' : 'api';
    const local = join(repo, path);
    const remote = join(tmp, name + '.git');
    git(repo, 'init', '--bare', remote);
    git(repo, 'init', '-b', 'main', local);
    git(local, 'config', 'user.name', 'Fixture');
    git(local, 'config', 'user.email', 'fixture@example.com');
    git(local, 'commit', '--allow-empty', '-m', 'base');
    git(local, 'remote', 'add', 'origin', remote);
    git(local, 'push', '-u', 'origin', 'main');
    if (name === 'api') git(local, 'push', 'origin', 'main:test');
    return { id: name, path, base_branch: 'main', ...(name === 'api' && { test_branch: 'test' }) };
  });
  const start = git(docsRemote, 'rev-parse', 'main');
  mkdirSync(join(repo, '.cc-nexs'));
  writeFileSync(join(repo, '.cc-nexs', 'workspace.json'), JSON.stringify({ version: 1, docs_repository: 'docs', repositories }));
  writeFileSync(join(repo, 'cc-nexs.config.json'), JSON.stringify({
    workflow: { local_verify: { min_free_gb: 0 } },
    release: { test: { environment: 'test', driver: { command: 'node', args: ['release-driver.mjs'] } } },
  }));
  writeFileSync(join(repo, 'release-driver.mjs'), [
    "let body = '';",
    'for await (const chunk of process.stdin) body += chunk;',
    'const request = JSON.parse(body);',
    "console.log(JSON.stringify({ status: 'succeeded', pipeline: { id: 'ci-1' }, deployment: { id: 'deployment-1', environment: 'test' },",
    '  environment_revision: { api: request.integrations.api.integrationCommit } }));',
  ].join('\n'));
  const { runCcNexsCommand } = await import(pathToFileURL(join(DIST, 'lib', 'cc-nexs-cli.mjs')).href);
  const call = (command, ...args) => runCcNexsCommand([command, id, ...args], { cwd: repo });
  const task = runCcNexsCommand(['init-lean', slug, '--id', id, '--description', 'Expose the verified value', '--repos', 'api'], { cwd: repo });
  const dir = dirname(task.progressFile);
  assertLeanDocs(dir);
  assertNoWrongLocations(id, slug);
  const inventory = call('environment');
  assert(inventory.release_driver && inventory.repositories[0].id === 'api', 'planning inventory must include test delivery');
  for (const runtime of ['claude', 'codex', 'pi']) {
    const dispatch = call('dispatch', '--role', 'lean-planner', '--runtime', runtime, '--reason', 'plan a small change');
    assert(dispatch.rows[0].execution === 'adaptive', `${runtime}: bundled planner should support adaptive execution`);
    const verifier = call('dispatch', '--role', 'lean-verifier', '--runtime', runtime, '--reason', 'read the deployed value');
    assert(verifier.rows[0].execution === 'isolated', `${runtime}: Verifier must remain independent`);
  }
  writeFileSync(task.document, '| AC-001 | Store a value |\n| AC-002 | Read it from test |\n');
  writeFileSync(join(dir, 'plan.md'), [
    '<!-- APPROVAL-SCOPE START -->',
    '## 给人看的说明',
    'The published value can be read back in test.',
    '- ui_change: no',
    '- risk_tier: low',
    '- delivery_lane: fast-track',
    '- test_delivery.api: deploy',
    '| T-001 | AC-001 AC-002 | api | result.txt | Publish the value |',
    '',
    '| Check | AC | Type | Command |',
    '|---|---|---|---|',
    '| LV-001 | AC-001 | smoke | git show HEAD:result.txt |',
    '',
    '## Test Environment Acceptance',
    '| Check | AC | Journey |',
    '|---|---|---|',
    '| TV-001 | AC-002 | Read deployed value |',
    '<!-- APPROVAL-SCOPE END -->',
  ].join('\n'));
  call('advance', '--from', 'INIT', '--to', 'PLANNING');
  assert(call('next').next.action === 'record_plan_review', 'simple plans can record an eligible skip');
  call('record-plan-review', '--skipped', '--reason', 'low risk fixture');
  assert(call('next').next.action === 'await_plan_approval', 'next must stop at Gateway A');
  call('approve-plan', '--approver', 'Fixture');
  const developer = call('dispatch', '--runtime', 'codex', '--role', 'lean-developer', '--reason', 'implement the approved change');
  assert(developer.rows[0].execution === 'adaptive', 'approved routine implementation may use the same session');
  const worktree = task.assignments.find(entry => entry.repository === 'api').worktree;
  writeFileSync(join(worktree, 'result.txt'), 'verified value\n');
  call('commit-candidate', '--repo', 'api', '--path', 'result.txt', '--message', 'Publish value');
  call('advance', '--from', 'PLAN_APPROVED', '--to', 'IMPLEMENTING');
  const local = call('verify-local', '--passed', '--evidence-json', JSON.stringify({
    check: 'LV-001', result: 'passed', command: 'git show HEAD:result.txt', exit_code: 0, proof: git(worktree, 'show', 'HEAD:result.txt'),
  }), '--advance');
  assert(local.route.input.state === 'TEST_RELEASE' && local.route.next.action === 'release_test', 'local evidence must route to test');
  assert(git(apiRemote, 'rev-parse', 'main') === git(apiRemote, 'rev-parse', 'test'), 'next must not start test delivery');
  const release = call('release-test');
  assert(release.attempt.status === 'succeeded', 'fixture driver must deploy the candidate');
  const observed = git(apiRemote, 'show', 'test:result.txt');
  assert(observed === 'verified value', 'consumer must read the value from test');
  const verified = call('record-test-verification', '--attempt', release.attempt.id, '--passed', '--evidence-json',
    JSON.stringify({ check: 'TV-001', result: 'passed', proof: observed }), '--advance');
  assert(verified.route.input.state === 'RELEASE_PENDING_HUMAN', 'test evidence must stop at Gateway B');
  assert(git(apiRemote, 'ls-tree', '--name-only', 'main') === '', 'base must not change before approval');
  assert(call('base-preflight').status === 'ready', 'base preflight must pass');
  call('approve-release', '--approver', 'Fixture');
  assert(call('next').input.state === 'BASE_MERGING', 'approved release should be ready to merge');
  assert(call('release-base').status === 'succeeded', 'release-base must confirm the remote merge');
  assert(git(apiRemote, 'show', 'main:result.txt') === observed, 'base must include the verified change');
  assert(call('next').input.state === 'COMPLETE', 'remote proof must allow completion');
  assert(call('finalize-docs').status === 'merged', 'final docs must merge without deleting the reservation');
  const paths = git(docsRemote, 'diff', '--name-only', start, 'main').split('\n');
  const prefix = `doc/${id}.${slug}/`;
  assert(paths.every(path => path.startsWith(prefix)), 'final docs must be scoped to the assigned feature');
  for (const name of ['README.md', '.cc-nexs-reservation.json', 'plan.md', 'progress.json']) {
    assert(paths.includes(prefix + name), `missing final docs file ${name}`);
  }
}

// Run on top of the Lean fixture. The integration and docs branches survive
// between tasks, while each task has its own scope, evidence and approvals.
async function exerciseHotfixDelivery() {
  const { runCcNexsCommand } = await import(pathToFileURL(join(DIST, 'lib', 'cc-nexs-cli.mjs')).href);
  const id = '20260101-poll';
  const call = (command, ...args) => runCcNexsCommand([command, id, ...args], { cwd: repo });
  const config = join(repo, 'cc-nexs.config.json');
  const project = JSON.parse(readFileSync(config, 'utf8'));
  project.verify = { strategy: 'complementary', panel: [{ id: 'wire' }, { id: 'client' }] };
  writeFileSync(config, JSON.stringify(project));
  const task = runCcNexsCommand(['init-hotfix', 'poll', '--bug-key', id, '--description', 'Restore completion polling', '--repos', 'api'], { cwd: repo });
  assert(!task.reserved, 'Hotfix must not consume a Lean feature number');
  const bug = readFileSync(task.document, 'utf8')
    .replace('intended_paths: -', 'intended_paths: api/job.json')
    .replace(/\| Check \|[\s\S]*?(?=<!-- HOTFIX-SCOPE END -->)/, [
      '| Check | Type | Command |', '|---|---|---|', '| parse | smoke | git show HEAD:job.json |', '',
      '| Check | Journey |', '|---|---|', '| TV-001 | Decode the timeout |', '| TV-002 | Consume the terminal result |', '',
    ].join('\n'));
  writeFileSync(task.document, bug);
  assert(!call('start-hotfix').hotfix.review_required, 'a bounded P2 follows the default risk policy');
  const worktree = task.assignments.find(entry => entry.repository === 'api').worktree;
  writeFileSync(join(worktree, 'job.json'), JSON.stringify({ ttlMs: 5000, resultType: 'complete', value: 'ready' }));
  call('commit-candidate', '--repo', 'api', '--path', 'job.json', '--message', 'Restore completion payload');
  const parsed = JSON.parse(run('git', ['show', 'HEAD:job.json'], { cwd: worktree }));
  const local = call('verify-local', '--passed', '--evidence-json', JSON.stringify({
    check: 'parse', result: 'passed', command: 'git show HEAD:job.json', exit_code: 0, proof: 'parsed ' + Object.keys(parsed).join(', '),
  }), '--advance');
  assert(local.route.next.action === 'release_test_hotfix', 'Hotfix must route to its own test deployment');
  const attempt = call('release-test', '--hotfix').attempt;
  const panel = call('verify-panel');
  assert(panel.strategy === 'complementary' && panel.checks.join(',') === 'TV-001,TV-002', 'panel must use the bound BUG matrix');
  const record = (...args) => call('record-test-verification', '--attempt', attempt.id, '--advance', ...args);
  const blocker = { type: 'human_input_required', cause: 'user_sign_in', check: 'TV-002', reason: 'fixture session expired',
    attempted: 'read the fixture session', required_input: 'restore test login', resume_action: 'read the terminal result' };
  const paused = record('--manual-required', '--evidence-json', JSON.stringify(blocker));
  assert(paused.route.input.state === 'HOTFIX_TEST_DEPLOYED_NEEDS_MANUAL_VERIFY' && paused.route.hint.includes('restore test login'),
    'missing login must preserve the deployed attempt and the specific recovery action');
  const readJob = () => JSON.parse(run('git', ['show', 'test:job.json'], { cwd: join(tmp, 'api.git') }));
  const timeout = readJob().ttlMs;
  const job = readJob();
  assert(Number.isInteger(timeout), 'consumer expects a numeric timeout');
  assert(job.resultType === 'complete' && job.value === 'ready', 'consumer needs a terminal result');
  const member = (verifier, check, proof) => JSON.stringify({ verifier, model: 'fixture', checks: [{ check, result: 'passed', proof }] });
  const accepted = record('--verifier-json', member('wire', 'TV-001', 'numeric timeout ' + timeout),
    '--verifier-json', member('client', 'TV-002', 'consumed ' + job.resultType + ' with value ' + job.value));
  assert(accepted.route.input.state === 'HOTFIX_RELEASE_PENDING_HUMAN', 'a verified Hotfix must stop at Gateway B');
  assert(accepted.coverage.tested.length === 2 && accepted.coverage.local.length === 1, 'count local and live outcomes separately');
  const stats = call('stats').stats;
  assert(stats.automatic_transitions > 0 && stats.latest_coverage.tested.length === 2, 'stats must retain evidence and count automatic transitions');
  assert(accepted.progress.delivery.test.attempts.length === 1, 'restoring login must reuse the deployed attempt');
  assert(call('base-preflight').status === 'ready', 'Hotfix preflight must be ready');
  call('approve-release', '--approver', 'Fixture');
  assert(call('next').input.state === 'HOTFIX_BASE_MERGING', 'Hotfix approval must enable base release');
  assert(call('release-base').status === 'succeeded', 'Hotfix must merge');
  assert(call('next').input.state === 'COMPLETE', 'Hotfix requires remote merge proof');
  assert(call('finalize-docs').status === 'merged', 'Hotfix BUG must merge');
  const archive = run('git', ['ls-tree', '--name-only', 'main:hotfix/' + id], { cwd: join(tmp, 'docs.git') });
  assert(archive.trim() === 'BUG-001.md', 'Hotfix archive must exclude machine state');
}

function initHotfixFeature({ id, slug }) {
  const reqDir = join(allDocs, 'doc', `${id}.${slug}`);
  copyDir(join(TEMPLATES, 'hotfix'), reqDir);
  rewritePlaceholders(reqDir, id, slug);
  return reqDir;
}

function assertHotfixDocs(reqDir) {
  for (const rel of ['hotfix.md', 'config.json', 'progress.json', 'progress.md']) {
    assert(existsSync(join(reqDir, rel)), `${reqDir}: missing Hotfix artifact ${rel}`);
  }
  for (const rel of ['README.md', 'requirements.md', 'plan.md', 'spec.md', 'bugs', 'qa-scripts']) {
    assert(!existsSync(join(reqDir, rel)), `${reqDir}: Hotfix must not create ${rel}`);
  }
  assert(readFileSync(join(reqDir, 'hotfix.md'), 'utf8').includes('HOTFIX-SCOPE START'), 'Hotfix scope marker missing');
  const config = JSON.parse(readFileSync(join(reqDir, 'config.json'), 'utf8'));
  assert(config.mode === 'hotfix', 'Hotfix config mode must be hotfix');
  assert(config.config_version === 2, 'Hotfix config_version must be 2');
  assert(config.risk_tier === 'auto', 'Hotfix risk_tier must default to auto');
  assert(!config.models?.roles, 'Hotfix template must not shadow project models.roles');
  assert(JSON.parse(readFileSync(join(reqDir, 'progress.json'), 'utf8')).mode === 'hotfix', 'Hotfix progress mode must be hotfix');
}

function assertLeanDocs(reqDir) {
  for (const rel of ['README.md', '.cc-nexs-reservation.json', 'requirements.md', 'plan.md', 'config.json', 'progress.json', 'progress.md']) {
    assert(existsSync(join(reqDir, rel)), `${reqDir}: missing Lean artifact ${rel}`);
  }
  for (const rel of ['spec.md', 'test-report.md', 'acceptance.md', 'bugs']) {
    assert(!existsSync(join(reqDir, rel)), `${reqDir}: Lean must not create ${rel}`);
  }
  assert(readFileSync(join(reqDir, 'plan.md'), 'utf8').includes('APPROVAL-SCOPE START'), 'Lean plan approval marker missing');
  const config = JSON.parse(readFileSync(join(reqDir, 'config.json'), 'utf8'));
  assert(config.mode === 'lean', 'Lean config mode must be lean');
  assert(config.config_version === 2, 'Lean config_version must be 2');
  assert(config.risk_tier === 'auto', 'Lean risk_tier must default to auto');
  assert(!config.models?.roles, 'Lean template must not shadow project models.roles');
  assert(JSON.parse(readFileSync(join(reqDir, 'progress.json'), 'utf8')).mode === 'lean', 'Lean progress mode must be lean');
}

function assertNoWrongLocations(id, slug) {
  const wrong = [
    join(repo, 'doc', `${id}.${slug}`),
    join(repo, 'codex-docs'),
    join(repo, 'bugs'),
    join(repo, 'qa-scripts'),
    join(allDocs, 'all-docs'),
    join(allDocs, 'codex-docs'),
  ];
  for (const p of wrong) {
    assert(!existsSync(p), `unexpected wrong document location exists: ${p}`);
  }
}

function expectStep(actual, expected, label) {
  for (const [key, value] of Object.entries(expected)) {
    assert(actual[key] === value, `${label}: expected ${key}=${value}, got ${actual[key]}`);
  }
}

async function assertStateMachine() {
  const mod = await import(pathToFileURL(join(DIST, 'lib', 'state-machine.mjs')).href);
  const leanRoles = ['lean-planner', 'lean-developer', 'lean-reviewer', 'lean-verifier'];
  const hotfixRoles = ['hotfix-developer', 'hotfix-reviewer', 'hotfix-verifier'];

  expectStep(
    mod.nextStep({ state: 'INIT', enabledRoles: leanRoles, mode: 'lean' }),
    { next: 'PLANNING', role: 'lean-planner', action: 'draft_plan' },
    'lean INIT',
  );
  expectStep(
    mod.nextStep({ state: 'IMPLEMENTING', enabledRoles: leanRoles, mode: 'lean' }),
    { next: 'LOCAL_VERIFYING', role: null, action: 'verify_local' },
    'lean local verification',
  );
  expectStep(
    mod.nextStep({ state: 'LOCAL_VERIFYING', enabledRoles: leanRoles, mode: 'lean', workflow: { review: { required: true } } }),
    { next: 'CONSOLIDATED_REVIEW', role: 'lean-reviewer', action: 'review_candidate' },
    'lean required Review before test',
  );
  expectStep(
    mod.nextStep({ state: 'LOCAL_VERIFYING', enabledRoles: leanRoles, mode: 'lean', workflow: { review: { required: false } } }),
    { next: 'CANDIDATE_READY', role: null, action: 'continue_to_test' },
    'lean without a required Review goes to test',
  );
  const leanReleaseGate = mod.nextStep({ state: 'TEST_VERIFIED', enabledRoles: leanRoles, mode: 'lean', workflow: { review: { required: false } } });
  expectStep(leanReleaseGate, { next: 'RELEASE_PENDING_HUMAN', action: 'await_release_approval' }, 'lean release gate');
  assert(leanReleaseGate.stop === true, 'Lean release gate must stop for human approval');

  expectStep(
    mod.nextStep({ state: 'HOTFIX_LOCAL_VERIFYING', enabledRoles: hotfixRoles, mode: 'hotfix', workflow: { hotfix: { severity: 'P1' }, review: { required: true } } }),
    { next: 'HOTFIX_REVIEWING', role: 'hotfix-reviewer', action: 'review_hotfix' },
    'hotfix concentrated Review',
  );
  expectStep(
    mod.nextStep({ state: 'HOTFIX_LOCAL_VERIFYING', enabledRoles: hotfixRoles, mode: 'hotfix', workflow: { hotfix: { severity: 'P3' }, review: { required: false } } }),
    { next: 'HOTFIX_CANDIDATE_READY', role: null, action: 'continue_to_test' },
    'hotfix P3 is gated by test verification',
  );
  const hotfixGate = mod.nextStep({ state: 'HOTFIX_TEST_VERIFIED', enabledRoles: hotfixRoles, mode: 'hotfix' });
  expectStep(hotfixGate, { next: 'HOTFIX_RELEASE_PENDING_HUMAN', action: 'await_release_approval' }, 'hotfix Gateway B');
  assert(hotfixGate.stop === true, 'Hotfix release gate must stop for human approval');

  for (const mode of ['fast', 'full']) {
    let rejected = false;
    try { mod.nextStep({ state: 'INIT', enabledRoles: leanRoles, mode }); } catch { rejected = true; }
    assert(rejected, `removed ${mode} mode must be rejected`);
  }
}

async function assertModelRouting() {
  const { loadConfig } = await import(pathToFileURL(join(DIST, 'lib', 'config-loader.mjs')).href);
  const { resolveRoleRuntime } = await import(pathToFileURL(join(DIST, 'lib', 'runtime-resolver.mjs')).href);
  const config = loadConfig({ projectRoot: repo, presetRoot: DIST });
  for (const runtime of ['claude', 'codex', 'pi']) {
    const planner = resolveRoleRuntime(config.preset, 'lean-planner', runtime, {
      models: config.mergedModels,
      featureConfig: { config_version: 2, mode: 'lean', risk_tier: 'auto' },
      progress: { mode: 'lean' },
      planText: '<!-- APPROVAL-SCOPE START -->\n- risk_tier: high\n<!-- APPROVAL-SCOPE END -->',
    });
    assert(planner.model_profile === 'escalated', `${runtime}: high-risk Planner must use escalated`);
    assert(planner.model === 'inherit' && planner.effort === 'xhigh', `${runtime}: public escalated must be inherit/xhigh`);
    assert(planner.model_routing.matched_rules.includes('lean-high-risk'), `${runtime}: missing Lean routing rule evidence`);
    const reviewer = resolveRoleRuntime(config.preset, 'hotfix-reviewer', runtime, {
      models: config.mergedModels,
      featureConfig: { config_version: 2, mode: 'hotfix', risk_tier: 'auto' },
      progress: { mode: 'hotfix', hotfix: { severity: 'P1' } },
    });
    assert(reviewer.model_profile === 'escalated', `${runtime}: P1 Hotfix Reviewer must use escalated`);
    assert(reviewer.model_routing.matched_rules.includes('hotfix-p0-p1'), `${runtime}: missing Hotfix routing rule evidence`);
  }

  const legacyPlanText = '<!-- APPROVAL-SCOPE START -->\n- risk_tier: critical\n<!-- APPROVAL-SCOPE END -->\n';
  const legacyScopeHash = createHash('sha256').update('\n- risk_tier: critical\n').digest('hex');
  const legacyReviewer = resolveRoleRuntime(config.preset, 'lean-reviewer', 'codex', {
    models: config.mergedModels,
    featureConfig: { config_version: 2, mode: 'lean', risk_tier: 'auto' },
    progress: { mode: 'lean', gates: { plan: { approved: true, binding: { plan_scope_sha256: legacyScopeHash } } } },
    planText: legacyPlanText,
  });
  assert(legacyReviewer.model_profile === 'escalated', 'legacy hash-derived critical risk must escalate Reviewer');
  assert(legacyReviewer.model_routing.source === 'gateway_a_hashed_scope_derived', 'legacy risk source must be hash-derived');

  const unknownLegacyReviewer = resolveRoleRuntime(config.preset, 'lean-reviewer', 'codex', {
    models: config.mergedModels,
    featureConfig: { config_version: 2, mode: 'lean', risk_tier: 'auto' },
    progress: { mode: 'lean', gates: { plan: { approved: true, binding: {} } } },
    planText: legacyPlanText,
  });
  assert(unknownLegacyReviewer.model_routing.risk_tier === 'high', 'unknown legacy Gateway A risk must use high floor');
  assert(unknownLegacyReviewer.model_profile === 'escalated', 'unknown legacy Gateway A risk must escalate Reviewer');
}

try {
  if (!existsSync(join(DIST, '.codex-plugin', 'plugin.json'))) {
    fail(`${DIST}: missing built plugin artifacts; run pnpm build first`);
  }
  mkdirSync(repo, { recursive: true });
  run('git', ['init', '-q'], { cwd: repo });
  for (const name of ['CC_NEXS_PLUGIN_ROOT', 'CLAUDE_PLUGIN_ROOT', 'CODEX_PLUGIN_ROOT', 'PLUGIN_ROOT', 'CC_NEXS_PRESETS_DIR', 'CC_NEXS_LOCALE']) {
    delete process.env[name];
  }
  await exerciseLeanDelivery({ id: '03', slug: 'runtime-lean' });

  await exerciseHotfixDelivery();

  const hotfixReq = initHotfixFeature({ id: '04', slug: 'runtime-hotfix' });
  assertHotfixDocs(hotfixReq);
  assertNoWrongLocations('04', 'runtime-hotfix');

  await assertStateMachine();
  await assertModelRouting();

  const solutionDir = join(repo, 'docs', 'solutions');
  mkdirSync(solutionDir, { recursive: true });
  writeFileSync(join(solutionDir, 'payment-callback-timeout.md'), '# payment callback timeout\n', 'utf-8');
  assert(existsSync(join(repo, 'docs', 'solutions', 'payment-callback-timeout.md')), 'compound learning must be under docs/solutions/');
  assert(!existsSync(join(allDocs, 'docs', 'solutions')), 'compound learning must not be under all-docs/docs/solutions/');

  if (errors.length > 0) {
    console.error('Runtime contract smoke failed:');
    for (const error of errors) console.error(`- ${error}`);
    process.exitCode = 1;
  } else {
    console.log('Runtime contract smoke passed: packaged Lean and Hotfix delivery, approval gates, manual recovery, complementary checks and scoped archives');
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
