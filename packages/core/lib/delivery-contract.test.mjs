// Run the public commands against disposable Git remotes. The deployment
// driver echoes the integration SHA; the verification reads the actual test tree.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir, devNull } from 'node:os';
import { fileURLToPath } from 'node:url';
import { runCcNexsCommand } from './cc-nexs-cli.mjs';

for (const name of Object.keys(process.env)) {
  if (/^(?:GIT_|CC_NEXS_|CLAUDE_PLUGIN_ROOT$|CODEX_PLUGIN_ROOT$|PLUGIN_ROOT$)/.test(name)) delete process.env[name];
}
Object.assign(process.env, {
  GIT_CONFIG_GLOBAL: devNull,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_ALLOW_PROTOCOL: 'file',
  GIT_TERMINAL_PROMPT: '0',
  CC_NEXS_RUNTIME: 'codex',
  CC_NEXS_LOCALE: 'en-US',
});
const json = JSON.stringify;
const cli = fileURLToPath(new URL('./cc-nexs-cli.mjs', import.meta.url));
const panelText = f => execFileSync(process.execPath, [cli, 'verify-panel', f.ledger().feature.id], { cwd: f.cwd, encoding: 'utf8' });
const read = path => readFileSync(path, 'utf8');
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();
const localCommand = 'git show HEAD:result.txt';
const reproCommand = 'git grep -q expected-fixed HEAD -- result.txt';
const issue = {
  id: 'F-1',
  severity: 'P1',
  location: 'api/result.txt:1',
  anchor: 'AC-001',
  failure_scenario: 'The required string expected-fixed is missing',
  evidence: { kind: 'run', command: reproCommand, observed: 'exit 1', expected: 'exit 0' },
};

function fixture(t, opts = {}) {
  const root = mkdtempSync(join(tmpdir(), 'cc-nexs-delivery-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, 'work');
  const api = join(cwd, 'api');
  const remote = join(root, 'api.git');
  mkdirSync(cwd);
  git(cwd, 'init', '-b', 'main');
  const repositories = ['docs', 'api'].map(id => {
    const local = join(cwd, id);
    const origin = join(root, id + '.git');
    git(cwd, 'init', '--bare', origin);
    git(cwd, 'init', '-b', 'main', local);
    git(local, 'config', 'user.name', 'Review fixture');
    git(local, 'config', 'user.email', 'fixture@example.com');
    if (id === 'api' && opts.caller) {
      writeFileSync(join(local, 'caller.js'), 'value();\n');
      git(local, 'add', 'caller.js');
    }
    git(local, 'commit', '--allow-empty', '-m', 'base');
    git(local, 'remote', 'add', 'origin', origin);
    git(local, 'push', '-u', 'origin', 'main');
    if (id === 'api') git(local, 'push', 'origin', 'main:test');
    return { id, path: id, base_branch: 'main', ...(id === 'api' && { test_branch: 'test' }) };
  });
  mkdirSync(join(cwd, '.cc-nexs'));
  writeFileSync(join(cwd, '.cc-nexs/workspace.json'), json({ version: 1, docs_repository: 'docs', repositories }));
  writeFileSync(
    join(cwd, 'cc-nexs.config.json'),
    json({
      workflow: { local_verify: { min_free_gb: 0 } },
      release: { test: { environment: 'test', driver: { command: process.execPath, args: ['fixture.mjs'] } } },
      ...opts.config,
    })
  );
  writeFileSync(
    join(cwd, 'fixture.mjs'),
    [
      "let input=''; for await(const part of process.stdin) input+=part;",
      'const req = JSON.parse(input);',
      "console.log(JSON.stringify({status:'succeeded', pipeline:{id:'fixture-ci'},",
      "deployment:{id:'local',environment:'test'},environment_revision:{api:req.integrations.api.integrationCommit}}));",
    ].join('\n')
  );
  const id = opts.hotfix ? '20261212-review' : '03';
  const cmd = (...args) => runCcNexsCommand(args, { cwd });
  const call = (name, ...args) => cmd(name, id, ...args);
  const task = opts.hotfix
    ? cmd('init-hotfix', 'review', '--bug-key', id, '--description', 'Fix the result', '--repos', 'api')
    : cmd(
        'init-lean',
        'review',
        '--id',
        id,
        '--description',
        'Publish a result',
        '--repos',
        'api',
        ...(opts.auto ? ['--auto-plan'] : [])
      );
  const tree = task.assignments.find(item => item.repository === 'api').worktree;
  const plan = opts.hotfix ? task.document : join(dirname(task.progressFile), 'plan.md');
  const ledger = () => JSON.parse(read(task.progressFile));
  const step = (from, to) => call('advance', '--from', from, '--to', to);
  const commit = (value, extra = null) => {
    writeFileSync(join(tree, 'result.txt'), value + '\n');
    if (extra) {
      mkdirSync(dirname(join(tree, extra)), { recursive: true });
      writeFileSync(join(tree, extra), 'extra change\n');
    }
    call('commit-candidate', '--repo', 'api', '--path', 'result.txt', ...(extra ? ['--path', extra] : []), '--message', 'Set result');
  };
  const localRow = (check = 'LV-001') => ({
    check,
    result: 'passed',
    command: localCommand,
    exit_code: 0,
    proof: git(tree, 'show', 'HEAD:result.txt'),
  });
  const local = (...extra) => call('verify-local', '--passed', '--evidence-json', json(localRow()), ...extra, '--advance');
  const deploy = () => call('release-test', ...(opts.hotfix ? ['--hotfix'] : [])).attempt;
  const liveRow = (check = 'TV-001') => ({ check, result: 'passed', proof: git(remote, 'show', 'test:result.txt') });
  const verify = (attempt, ...extra) =>
    call('record-test-verification', '--attempt', attempt.id, '--passed', '--evidence-json', json(liveRow()), ...extra, '--advance');
  const accept = () => {
    local();
    const a = deploy();
    verify(a);
    return a;
  };
  const rejectTV = attempt =>
    call(
      'record-test-verification',
      '--attempt',
      attempt.id,
      '--blocked',
      '--evidence-json',
      json({ ...liveRow(), result: 'failed', proof: 'Result does not include expected-fixed' }),
      '--advance'
    );
  const approve = () => call('approve-release', '--approver', 'Fixture');
  const merge = () => {
    assert.equal(call('next').next.action, 'release_base');
    assert.equal(call('release-base').status, 'succeeded');
    assert.equal(call('next').input.state, 'COMPLETE');
  };
  const planGrant = () => {
    call('record-plan-review', '--skipped', '--reason', 'low-risk fixture');
    call('approve-plan', '--approver', 'Fixture');
  };
  const documentReview = (reported = [], decided = [], round = 'consolidated') => {
    const file = join(cwd, 'findings.json');
    writeFileSync(file, json(reported));
    const reviewers = call('review-panel', '--round', round).reviewers.map(({ id, executor }) => {
      call('record-reviewer', '--reviewer', id, '--round', round, '--model', 'fixture', '--findings-file', file);
      return { id, executor, model: 'fixture' };
    });
    const block = { round, candidate: ledger().local_verification.attempts.at(-1).source, reviewers, findings: decided };
    const fence = String.fromCharCode(96).repeat(3);
    writeFileSync(plan, read(plan) + '\n\n## Consolidated Review\n' + fence + 'cc-nexs-review\n' + json(block) + '\n' + fence + '\n');
    return call('record-review', '--document-findings', ...(round === 'closure' ? ['--closure'] : []), '--advance');
  };
  const sync = (extra = false) => {
    approve();
    call('next');
    writeFileSync(join(api, 'result.txt'), 'new upstream text\n');
    git(api, 'add', 'result.txt');
    git(api, 'commit', '-m', 'Update upstream');
    git(api, 'push', 'origin', 'main');
    assert.throws(() => call('release-base'), /BASE_CHANGED/);
    assert.deepEqual(call('sync-base').results[0].conflicts, ['result.txt']);
    writeFileSync(join(tree, 'result.txt'), 'first value\nnew upstream text\n');
    if (extra) writeFileSync(join(tree, 'unrelated.txt'), 'not part of the merge\n');
    if (extra === 'staged') git(tree, 'add', 'unrelated.txt');
    call('finish-base-sync', ...(extra === true ? ['--path', 'api:unrelated.txt'] : []));
    return local().route;
  };
  const base = {
    root,
    cwd,
    tree,
    remote,
    call,
    plan,
    ledger,
    step,
    commit,
    local,
    localRow,
    deploy,
    liveRow,
    verify,
    accept,
    approve,
    merge,
    sync,
    planGrant,
    documentReview,
    rejectTV,
  };
  if (opts.hotfix) {
    const bug = read(plan)
      .replace('intended_paths: -', 'intended_paths: api/result.txt')
      .replace(
        /\| Check \|[\s\S]*?(?=<!-- HOTFIX-SCOPE END -->)/,
        [
          '| Check | Type | Command |',
          '|---|---|---|',
          '| LV-001 | smoke | ' + localCommand + ' |',
          '',
          '| Check | Journey |',
          '|---|---|',
          '| TV-001 | Client reads the value |',
          '| TV-002 | Client displays the value |',
          '',
        ].join('\n')
      );
    writeFileSync(plan, bug);
    call('start-hotfix');
    commit('first value');
    return base;
  }
  writeFileSync(task.document, '| AC-001 | Persist a result |\n| AC-002 | Read the result from test |\n');
  writeFileSync(
    plan,
    [
      '<!-- APPROVAL-SCOPE START -->',
      '## 给人看的说明',
      'The saved result can be read back from test.',
      '- ui_change: no',
      '- risk_tier: low',
      '- delivery_lane: fast-track',
      '- test_delivery.api: deploy',
      ...(opts.derived ? ['- derived_binding: before-final-test'] : []),
      '| T-001 | AC-001 AC-002 | api | ' + (opts.paths || 'result.txt') + ' | Publish value |',
      '',
      '| Check | AC | Type | ' + (opts.header || 'Command') + ' |',
      '|---|---|---|---|',
      '| LV-001 | AC-001 | smoke | ' + localCommand + ' |',
      ...(opts.twoLocal ? ['| LV-002 | AC-001 | smoke | ' + localCommand + ' |'] : []),
      '',
      '| Check | AC | Journey |',
      '|---|---|---|',
      '| TV-001 | AC-002 | Read result |',
      '<!-- APPROVAL-SCOPE END -->',
      '',
      '## Test Environment Acceptance',
      '',
    ].join('\n')
  );
  step('INIT', 'PLANNING');
  if (opts.phase === 'planning') return base;
  planGrant();
  if (opts.phase === 'approved') return base;
  commit('first value');
  step('PLAN_APPROVED', 'IMPLEMENTING');
  return base;
}
const always = { review: { policy: 'always', panel: [{ id: 'r1' }, { id: 'r2' }] } };
const defer = check => ({ check, result: 'deferred_to_test', reason: 'Fixture offline', test_action: 'Check the live result' });
const reproExit = tree =>
  spawnSync('git', ['grep', '-q', 'expected-fixed', 'HEAD', '--', 'result.txt'], { cwd: tree, stdio: 'ignore' }).status;

// Green controls distinguish a broken setup from a policy counterexample.
test('C1 · Lean normal delivery still completes after approval', t => {
  const f = fixture(t);
  f.accept();
  assert.throws(() => f.call('release-base'), /BASE_MERGING/);
  f.approve();
  const { ref } = f.ledger().repositories.api.candidate;
  const tested = git(f.tree, 'rev-parse', ref);
  git(f.tree, 'update-ref', ref, 'HEAD^');
  assert.throws(f.approve, /candidate ref moved/);
  git(f.tree, 'update-ref', ref, tested);
  f.approve();
  f.merge();
  assert.equal(git(f.remote, 'show', 'main:result.txt'), 'first value');
});

test('C2 · Hotfix complementary checks resume on the original attempt', t => {
  const f = fixture(t, { hotfix: true, config: { verify: { strategy: 'complementary', panel: [{ id: 'a' }, { id: 'b' }] } } });
  f.local();
  const a = f.deploy();
  const missing = {
    type: 'human_input_required',
    cause: 'user_sign_in',
    check: 'TV-002',
    reason: 'login expired',
    attempted: 'open test page',
    required_input: 'restore login',
    resume_action: 'check display',
  };
  const record = (...args) => f.call('record-test-verification', '--attempt', a.id, '--advance', ...args);
  assert.equal(record('--manual-required', '--evidence-json', json(missing)).status, 'manual_required');
  const member = (verifier, check) => json({ verifier, model: 'fixture', checks: [f.liveRow(check)] });
  const result = record('--verifier-json', member('a', 'TV-001'), '--verifier-json', member('b', 'TV-002'));
  assert.deepEqual(result.coverage.tested.sort(), ['TV-001', 'TV-002']);
  assert.equal(f.ledger().delivery.test.attempts.length, 1);
  f.approve();
  f.merge();
});

test('C3 · Explicit missing TV and wrong attempt are rejected', t => {
  const f = fixture(t);
  f.local();
  const a = f.deploy();
  assert.throws(() => f.verify({ id: 'unknown' }), /attempt/i);
  assert.throws(
    () => f.call('record-test-verification', '--attempt', a.id, '--passed', '--evidence-json', json(f.liveRow('TV-999'))),
    /TV-001/
  );
  assert.throws(
    () => f.call('record-test-verification', '--attempt', a.id, '--passed', '--evidence-json', json({ ...f.liveRow(), method: 'local' })),
    /local/
  );
});

test('C4 · Missing panel member is rejected', t => {
  const f = fixture(t, { config: { verify: { panel: [{ id: 'a' }, { id: 'b' }] } } });
  f.local();
  const a = f.deploy();
  assert.throws(() => f.verify(a), /panel/);
});

test('I1 · A subtask with a dotted ID must not hide the existing parent on resume', t => {
  const f = fixture(t, { phase: 'planning' });
  const init = (id, slug) =>
    runCcNexsCommand(['init-lean', slug, '--id', id, '--description', 'Publish a result', '--repos', 'api'], { cwd: f.cwd });
  assert.equal(init('03', 'review').resumed, true);
  const snapshot = json(f.ledger());
  const child = init('03.2', 'child');
  assert.equal(child.feature.id, '03.2');
  const listings = git(join(f.root, 'docs.git'), 'ls-tree', '-d', '--name-only', 'main:doc');
  assert.deepEqual(listings.split('\n').sort(), ['03.2.child', '03.review']);
  const resume = init('03', 'review');
  assert.equal(resume.resumed, true);
  assert.equal(resume.progressFile, join(dirname(f.plan), 'progress.json'));
  assert.equal(json(f.ledger()), snapshot);
});

test('I2 · Resume must not silently report a missing requested code worktree as ready', t => {
  const f = fixture(t, { phase: 'planning' });
  const resume = () =>
    runCcNexsCommand(['init-lean', 'review', '--id', '03', '--description', 'Publish a result', '--repos', 'api'], { cwd: f.cwd });
  assert.equal(resume().resumed, true);
  const api = join(f.cwd, 'api'),
    moved = join(f.root, 'moved-api');
  const branch = git(f.tree, 'branch', '--show-current');
  git(api, 'worktree', 'move', f.tree, moved);
  assert.equal(git(moved, 'branch', '--show-current'), branch);
  assert.equal(git(moved, 'status', '--porcelain'), '');
  assert.throws(resume, /api.*worktree/);
  const relocated = join(dirname(f.tree), 'renamed api');
  git(api, 'worktree', 'move', moved, relocated);
  writeFileSync(join(relocated, 'uncommitted.txt'), 'preserve me');
  assert.equal(resume().resumed, true);
  assert.equal(resolve(f.cwd, f.ledger().repositories.api.worktree), relocated);
  assert.equal(read(join(relocated, 'uncommitted.txt')), 'preserve me');
  assert.equal(f.ledger().events.at(-1).type, 'workspace.worktrees_relocated');
  git(api, 'worktree', 'move', relocated, f.tree);
  assert.equal(resume().resumed, true);
  assert.equal(resolve(f.cwd, f.ledger().repositories.api.worktree), f.tree);
});

test('I3 · A Hotfix for a missing parent must not write its BUG into a subtask', t => {
  const f = fixture(t, { phase: 'planning' });
  const init = (...args) => runCcNexsCommand(args, { cwd: f.cwd });
  init('init-lean', 'child', '--id', '14.2', '--description', 'Only the child exists');
  const directories = git(join(f.root, 'docs.git'), 'ls-tree', '-d', '--name-only', 'main:doc');
  assert.deepEqual(directories.split('\n').sort(), ['03.review', '14.2.child']);
  const start = (id, key) =>
    init('init-hotfix', 'repair', '--bug-key', key, '--related', id, '--description', 'Correct a display issue', '--repos', 'api');
  const target = start('14.2', '20261212-child');
  assert.ok(target.document.endsWith(join('doc', '14.2.child', 'bugs', 'BUG-20261212-child.md')));
  assert.throws(
    () => start('14', '20261212-parent'),
    /related|feature|document|not found|missing/i,
    'Only 14.2 exists but a request for 14 created a BUG in the child'
  );
});

test('I4 · Numeric aliases must not create tasks the CLI can no longer distinguish', t => {
  const f = fixture(t, { phase: 'planning' });
  const status = id => runCcNexsCommand(['status', id], { cwd: f.cwd });
  assert.equal(status('03').feature.id, '03');
  assert.equal(status('3').feature.id, '03');
  const init = () =>
    runCcNexsCommand(['init-lean', 'second', '--id', '3', '--description', 'Another request', '--repos', 'api'], { cwd: f.cwd });
  assert.throws(init, /already exists/);
  const alias = runCcNexsCommand(['init-lean', 'review', '--id', '3', '--description', 'Publish a result'], { cwd: f.cwd });
  assert.equal(alias.resumed, true);
  assert.equal(alias.feature.id, '03');
  assert.equal(status('03').feature.id, '03');
});

test('I4 · A local alias blocks publication and large numeric IDs retain precision', t => {
  const f = fixture(t, { phase: 'planning' });
  const run = (...args) => runCcNexsCommand(['init-lean', 'another', '--description', 'Request', ...args], { cwd: f.cwd });
  const remote = join(f.root, 'docs.git');
  const head = git(remote, 'rev-parse', 'main');
  const id = '9007199254740992';
  writeFileSync(join(f.cwd, '.cc-nexs', 'reservations', id + '.json'), json({ feature_id: id, feature_slug: 'other' }));
  assert.throws(() => run('--id', '0' + id), /locally reserved/);
  assert.equal(git(remote, 'rev-parse', 'main'), head);
  assert.equal(run().feature.id, '9007199254740993');
});

test('A1 · additional approved paths during conflict resolution need fresh evidence', t => {
  const f = fixture(t, { paths: 'result.txt unrelated.txt' });
  f.accept();
  const route = f.sync(true);
  assert.equal(route.next.action, 'release_test');
  assert.equal(f.ledger().gates.release.approved, false);
  assert.equal(f.ledger().base_sync, null);
  assert.throws(() => f.call('release-base'), /BASE_MERGING/);
  assert.doesNotMatch(git(f.remote, 'ls-tree', '--name-only', 'main'), /unrelated\.txt/);
});

test('S2 · normal sync carries approval and supersedes the failed base route, keeping history', t => {
  const f = fixture(t);
  f.accept();
  const route = f.sync();
  assert.equal(route.next.action, 'release_base');
  assert.deepEqual(
    route.milestones.filter(row => row.id.startsWith('test_')).map(row => row.status),
    ['carried', 'carried']
  );
  f.merge();
  assert.deepEqual(
    f.ledger().delivery.base.attempts.map(row => row.status),
    ['failed', 'succeeded']
  );
  assert.equal(f.ledger().delivery.test.attempts.length, 1);
});

test('A2 · a changed scope can reuse deployment but requires a new verification', t => {
  const f = fixture(t);
  const first = f.accept();
  f.call('request-release-changes', '--type', 'scope', '--feedback', 'Also check a second client', '--ac', 'AC-002');
  f.step('SCOPE_CHANGE_REQUESTED', 'PLANNING');
  writeFileSync(
    f.plan,
    read(f.plan).replace('<!-- APPROVAL-SCOPE END -->', '| TV-002 | AC-002 | Second client |\n<!-- APPROVAL-SCOPE END -->')
  );
  f.planGrant();
  f.step('PLAN_APPROVED', 'IMPLEMENTING');
  f.local();
  assert.throws(f.approve, /invalidated|verified test/);
  const later = f.deploy();
  assert.notEqual(later.id, first.id);
  assert.equal(later.deployment_from, first.id);
  assert.deepEqual(later.environment_revision, first.environment_revision);
  assert.equal(later.verification, null);
  assert.throws(f.approve, /verified test/);
  assert.throws(() => f.verify(later), /TV-002/);
  f.verify(later, '--evidence-json', json(f.liveRow('TV-002')));
  f.approve();
  f.merge();
});

for (const changed of [true, false])
  test('A3 · derived binding requires a final test even if the generated tree is unchanged (' + changed + ')', t => {
    const f = fixture(t, { derived: true });
    const first = f.accept();
    assert.equal(f.call('status').next.action, 'bind_derived');
    assert.throws(f.approve, /derived/);
    f.step('TEST_VERIFIED', 'TEST_FIXING');
    if (changed) f.commit('generated');
    assert.equal(f.call('record-derived-binding').status, 'bound');
    assert.ok(f.call('record-derived-binding').alreadyRecorded);
    f.local();
    const last = f.deploy();
    assert.notEqual(last.id, first.id);
    assert.throws(f.approve, /verified test/);
    f.verify(last);
    f.approve();
    f.merge();
  });

test('V3 · a new deferral reopens only the missing check on the same deployment', t => {
  const f = fixture(t);
  const first = f.accept();
  f.call('verify-local', '--deferred-to-test', '--evidence-json', json(f.localRow('smoke')), '--evidence-json', json(defer('LV-001')));
  assert.throws(f.approve, /verified test/);
  assert.deepEqual(f.call('verify-panel').checks, ['LV-001']);
  const done = f.call(
    'record-test-verification',
    '--attempt',
    first.id,
    '--passed',
    '--evidence-json',
    json(f.liveRow('LV-001')),
    '--advance'
  );
  assert.deepEqual(done.coverage.tested.sort(), ['LV-001', 'TV-001']);
  assert.equal(f.ledger().delivery.test.attempts.length, 1);
  f.approve();
  f.merge();
});

test('V4 · deferred checks are taken from the latest local attempt on the current candidate', t => {
  const f = fixture(t, { twoLocal: true });
  f.call('verify-local', '--deferred-to-test', '--evidence-json', json(f.localRow()), '--evidence-json', json(defer('LV-002')));
  f.local('--evidence-json', json(f.localRow('LV-002')));
  const a = f.deploy();
  assert.deepEqual(f.call('verify-panel').checks, ['TV-001']);
  f.verify(a);
});

test('S1 · repeated test failures keep returning to repair without a human stop', t => {
  const f = fixture(t, { config: { thresholds: { fix_per_bug: 1 } } });
  f.local();
  assert.equal(f.rejectTV(f.deploy()).route.next.action, 'fix_test');
  f.step('TEST_VERIFY_FAILED', 'TEST_FIXING');
  f.commit('retry');
  f.local();
  const second = f.rejectTV(f.deploy());
  assert.equal(second.route.next.action, 'fix_test');
  assert.equal(second.route.next.circuitBreaker, undefined);
  assert.deepEqual(f.ledger().counters.fix_per_bug, { 'TV-001': 2 });
  f.step('TEST_VERIFY_FAILED', 'TEST_FIXING');
});

test('S2 · a local failure found in TEST_RELEASE is repaired, committed and released without a recovery', t => {
  const f = fixture(t);
  f.local();
  assert.equal(f.ledger().state, 'TEST_RELEASE');
  const failed = f.call('verify-local', '--failed', '--evidence-json',
    json({ ...f.localRow(), result: 'failed', exit_code: 1, proof: 'result.txt is stale' }), '--advance');
  assert.equal(f.ledger().state, 'LOCAL_REVERIFY_FAILED', 'the failure is persisted before the repair');
  assert.deepEqual([failed.route.next.next, failed.route.next.role, failed.route.next.action], ['TEST_FIXING', 'lean-developer', 'fix_local']);
  f.commit('repaired value');
  f.step('LOCAL_REVERIFY_FAILED', failed.route.next.next);
  f.local();
  assert.equal(f.ledger().state, 'TEST_RELEASE');
  f.verify(f.deploy());
  assert.equal(f.ledger().state, 'RELEASE_PENDING_HUMAN');
});

test('S3 · a recovery into repair dispatches the Developer until the candidate changes', t => {
  const f = fixture(t);
  f.local();
  const attempt = f.deploy();
  const state = f.ledger().state;
  f.call('advance', '--from', state, '--to', 'TEST_FIXING', '--recover', '--reason', 'TV-001 shows the candidate keeps the stale result');
  assert.deepEqual([f.call('next').next.role, f.call('next').next.action], ['lean-developer', 'fix_test']);
  f.call('verify-local', '--passed', '--evidence-json', json(f.localRow()), '--advance');
  assert.equal(f.ledger().state, 'TEST_FIXING', 'the earlier local pass cannot replace the repair');
  assert.equal(f.call('next').next.action, 'fix_test');
  f.commit('repaired value');
  assert.equal(f.call('next').next.action, 'verify_local');
  f.local();
  assert.notEqual(f.deploy().id, attempt.id);
});

test('S4 · a deployment in flight finishes before a local result or a recovery can replace its evidence', t => {
  const f = fixture(t);
  f.local();
  const driver = join(f.cwd, 'fixture.mjs');
  const succeeded = read(driver);
  writeFileSync(driver, succeeded.replace("status:'succeeded'", "status:'pending'"));
  const attempt = f.deploy();
  assert.equal(f.ledger().delivery.test.status, 'deploying');
  const failedRow = json({ ...f.localRow(), result: 'failed', exit_code: 1, proof: 'result.txt is stale' });
  assert.throws(() => f.call('verify-local', '--failed', '--evidence-json', failedRow), /test release is in flight/);
  assert.throws(() => f.call('advance', '--from', 'TEST_RELEASE', '--to', 'TEST_FIXING', '--recover', '--reason', 'stale result'), /in flight|running/);
  assert.throws(() => f.step('TEST_RELEASE', 'TEST_VERIFYING'), /in flight/);
  assert.throws(() => f.call('advance', '--from', 'TEST_RELEASE', '--to', 'TEST_FIXING', '--recover', '--authorization-evidence', 'user: repair'), /in flight/);
  assert.equal(f.ledger().events.some(event => event.type === 'state.recovery_authorized'), false);
  assert.equal(f.call('next').next.action, 'poll_test_release');
  writeFileSync(driver, succeeded);
  assert.equal(f.call('release-test', '--resume').attempt.id, attempt.id);
  const failed = f.call('verify-local', '--failed', '--evidence-json', failedRow, '--advance');
  assert.equal(f.ledger().state, 'LOCAL_REVERIFY_FAILED');
  assert.equal(failed.route.next.next, 'TEST_FIXING');
  f.commit('repaired value');
  assert.equal(f.call('next').next.next, 'TEST_FIXING', 'committing the repair keeps the same repair target');
  f.step('LOCAL_REVERIFY_FAILED', 'TEST_FIXING');
  f.local();
  assert.equal(f.ledger().state, 'TEST_RELEASE');
});

test('S5 · a recovered repair cannot be advanced past until the candidate changes', t => {
  const f = fixture(t);
  f.local();
  f.deploy();
  f.call('advance', '--from', f.ledger().state, '--to', 'TEST_FIXING', '--recover', '--reason', 'TV-001 shows the stale result');
  assert.throws(() => f.step('TEST_FIXING', 'LOCAL_REVERIFYING'), /has not changed the candidate/);
  assert.throws(() => f.call('advance', '--from', 'TEST_FIXING', '--to', 'LOCAL_REVERIFYING', '--authorization-evidence', 'user: recheck'), /requires --recover/);
  f.commit('repaired value');
  f.local();
  assert.equal(f.ledger().state, 'TEST_RELEASE');
});

test('S6 · returning to deployment is not a repair and a failed build can still return to the Developer', t => {
  const f = fixture(t);
  f.local();
  f.step('TEST_RELEASE', 'HUMAN_INTERVENTION');
  f.call('advance', '--from', 'HUMAN_INTERVENTION', '--to', 'TEST_RELEASE', '--recover', '--authorization-evidence', 'user: resume test deployment');
  const driver = join(f.cwd, 'fixture.mjs');
  writeFileSync(driver, read(driver).replace("status:'succeeded'", "status:'failed',reason:'compilation failed'"));
  f.deploy();
  const result = f.call('next');
  assert.equal(result.input.workflow.repair_pending, false);
  f.step('TEST_RELEASE', result.next.next);
  f.call('advance', '--from', 'TEST_RELEASE_BLOCKED', '--to', 'TEST_FIXING', '--recover', '--reason', 'compilation failed');
  assert.equal(f.call('next').next.action, 'fix_test');
  f.call('advance', '--from', 'TEST_FIXING', '--to', 'LOCAL_REVERIFYING', '--recover', '--authorization-evidence', 'user: recheck after CI correction');
  assert.equal(f.ledger().events.at(-2).data.authorization_evidence, 'user: recheck after CI correction');
});

test('S7 · recovery and sync reclaim only a dead local controller lock', t => {
  const f = fixture(t);
  f.local();
  const file = f.call('status').progressFile;
  const module = new URL('./test-release.mjs', import.meta.url).href;
  const interrupt = () => execFileSync(process.execPath, ['--input-type=module', '-e',
    `import { acquireTestReleaseLock } from ${json(module)}; acquireTestReleaseLock(${json(file)});`]);
  interrupt();
  f.call('advance', '--from', 'TEST_RELEASE', '--to', 'BASE_CHANGED', '--recover', '--reason', 'base moved');
  interrupt();
  assert.equal(f.call('sync-base').state, 'LOCAL_VERIFYING');
});

test('S8 · only the user can abandon a deployment whose receipt never arrives, and a live controller keeps it', async t => {
  const f = fixture(t);
  f.local();
  const driver = join(f.cwd, 'fixture.mjs');
  const succeeded = read(driver);
  writeFileSync(driver, succeeded.replace("status:'succeeded'", "status:'pending'"));
  const attempt = f.deploy();
  assert.throws(() => f.call('release-test', '--abandon'), /requires --authorization-evidence/);
  assert.throws(() => f.call('release-test', '--abandon', '--resume', '--authorization-evidence', 'user: drop it'), /cannot be combined/);
  const { acquireTestReleaseLock } = await import('./test-release.mjs');
  const unlock = acquireTestReleaseLock(f.call('status').progressFile);
  try {
    assert.throws(() => f.call('release-test', '--abandon', '--authorization-evidence', 'user: drop it'), /another test release controller/);
  } finally { unlock(); }
  const abandoned = f.call('release-test', '--abandon', '--authorization-evidence', 'user: pipeline was deleted', '--reason', 'no receipt');
  assert.deepEqual([abandoned.attempt.id, abandoned.attempt.status], [attempt.id, 'failed']);
  assert.equal(f.ledger().events.at(-1).data.authorization_evidence, 'user: pipeline was deleted');
  assert.throws(() => f.call('release-test', '--abandon', '--authorization-evidence', 'user: again'), /requires a test release in flight/);
  writeFileSync(driver, succeeded);
  const retried = f.call('release-test', '--retry').attempt;
  assert.notEqual(retried.id, attempt.id);
  assert.equal(retried.status, 'succeeded');
});

test('A6 · the Planner can finish a correction while Review is active and a stale result cannot bind the revised plan', t => {
  const f = fixture(t, { phase: 'planning' });
  const original = read(f.plan).replace('risk_tier: low', 'risk_tier: high').replace('delivery_lane: fast-track', 'delivery_lane: standard');
  writeFileSync(f.plan, original);
  f.step('PLANNING', 'PLAN_REVIEWING');
  writeFileSync(f.plan, original.replace('| api | result.txt |', '| docs | result.txt |'));
  const handoff = f.call('next').next;
  assert.deepEqual([handoff.next, handoff.action], ['PLANNING', 'correct_plan']);
  writeFileSync(f.plan, original.replace('result.txt | Publish', 'other.txt | Publish'));
  assert.throws(() => f.call('record-plan-review', '--passed'), /plan changed during review/);
  assert.equal(f.call('next').next.next, handoff.next);
  f.step('PLAN_REVIEWING', handoff.next);
  assert.equal(f.call('next').next.action, 'review_plan');
  f.step('PLANNING', 'PLAN_REVIEWING');
  f.call('record-plan-review', '--passed');
  assert.equal(f.ledger().state, 'PLAN_PENDING_HUMAN');
});

test('A4 · Skipping a blocked plan cannot turn it into an automatic approval', t => {
  const f = fixture(t, { auto: true, phase: 'planning' });
  f.call('record-plan-review', '--blocked', '--finding', 'P1 incorrect scope');
  f.step('PLAN_REVIEW_BLOCKED', 'PLANNING');
  assert.throws(() => f.call('record-plan-review', '--skipped', '--reason', 'low risk'), /independent plan review/);
  assert.equal(f.ledger().plan_review.status, 'blocked');
  assert.throws(() => f.call('approve-plan', '--auto'), /plan gate/);
  f.call('record-plan-review', '--passed');
  f.call('approve-plan', '--auto');
  assert.equal(f.ledger().state, 'PLAN_APPROVED');
});

test('V2 · Every LV row binds its command at plan approval and local verification', t => {
  const f = fixture(t, { phase: 'planning', header: 'Run locally' });
  assert.throws(f.planGrant, /LV-001.*Command/);
  writeFileSync(f.plan, read(f.plan).replace('Run locally', 'Command/Driver'));
  f.planGrant();
  f.commit('first value');
  f.step('PLAN_APPROVED', 'IMPLEMENTING');
  const wrong = { ...f.localRow(), command: 'git --version', proof: git(f.tree, '--version') };
  assert.throws(() => f.call('verify-local', '--passed', '--evidence-json', json(wrong)), /command.*LV-001/);
  f.local();
});

test('A1 · Pre-staging an extra file cannot bypass the declared sync paths', t => {
  const f = fixture(t);
  f.accept();
  assert.throws(() => f.sync('staged'), /staged changes outside.*unrelated/);
  assert.doesNotMatch(git(f.remote, 'ls-tree', '--name-only', 'main'), /unrelated/);
});

test('A5 · A blocked amendment directs execution back to planning and cannot ship', t => {
  const f = fixture(t, { phase: 'approved' });
  const path = 'auth/other.txt';
  const a = f.call('amend-plan', '--ac', 'AC-001', '--path', 'api:' + path, '--reason', 'Caller change');
  assert.equal(f.call('next').next.action, 'review_amendment');
  assert.throws(() => f.commit('first value', path), /pending_review/);
  f.call('record-amendment-review', '--amendment', a.amendment.id, '--blocked', '--finding', 'P1 outside approved scope');
  assert.equal(f.call('next').next.action, 'request_scope_change');
  assert.throws(() => f.commit('first value', path), /blocked/);
  assert.throws(() => f.step('PLAN_APPROVED', 'IMPLEMENTING'), /scope/);
  assert.equal(git(f.tree, 'rev-parse', 'HEAD'), f.ledger().repositories.api.base_commit);
  f.call('request-release-changes', '--type', 'scope', '--feedback', 'Review caller', '--ac', 'AC-001');
  assert.ok(f.ledger().plan_amendments.items[0].superseded_at);
  f.step('SCOPE_CHANGE_REQUESTED', 'PLANNING');
  f.planGrant();
  assert.throws(() => f.commit('first value', path), /outside approved scope/);
  const b = f.call('amend-plan', '--ac', 'AC-001', '--path', path, '--reason', 'Narrower repair');
  f.call('record-amendment-review', '--amendment', b.amendment.id, '--passed');
  f.commit('first value', path);
  f.step('PLAN_APPROVED', 'IMPLEMENTING');
  assert.equal(f.local().route.next.action, 'review_candidate');
});

test('A5 · Directory staging, exemptions and active amendments are checked on the full candidate', t => {
  const f = fixture(t, { phase: 'approved', caller: true });
  const commit = (...args) => f.call('commit-candidate', '--repo', 'api', '--message', 'Changes', ...args);
  mkdirSync(join(f.tree, 'extra'));
  writeFileSync(join(f.tree, 'extra/helper.js'), 'export {};\n');
  assert.throws(() => commit('--path', 'extra'), /extra\/helper.js.*amend-plan/);
  assert.equal(git(f.tree, 'diff', '--cached', '--name-only'), '');
  assert.equal(read(join(f.tree, 'extra/helper.js')), 'export {};\n');
  assert.throws(() => commit('--compile-only', 'extra/helper.js'), /scope|existing/);
  const a = f.call('amend-plan', '--ac', 'AC-001', '--path', 'api:extra/*.js', '--reason', 'Caller change');
  assert.equal(a.amendment.status, 'active');
  writeFileSync(join(f.tree, 'caller.js'), 'value(1);\n');
  commit('--compile-only', 'caller.js', '--path', 'extra');
  f.commit('first value', 'tests/smoke.js');
  f.step('PLAN_APPROVED', 'IMPLEMENTING');
  f.local();
  f.verify(f.deploy());
  assert.equal(f.sync().next.action, 'release_base');
  f.merge();
  assert.equal(git(f.remote, 'show', 'main:extra/helper.js'), 'export {};');
  assert.equal(git(f.remote, 'show', 'main:caller.js'), 'value(1);');
});

test('A5 · Integration amendments do not permit unrelated feature changes', t => {
  const f = fixture(t, { phase: 'approved' });
  const a = f.call('amend-plan', '--ac', 'AC-001', '--path', 'extra.js', '--target', 'test-integration', '--reason', 'Test only');
  f.call('record-amendment-review', '--amendment', a.amendment.id, '--passed');
  assert.throws(() => f.commit('first value', 'extra.js'), /outside approved scope/);
  assert.equal(git(f.tree, 'diff', '--cached', '--name-only'), '');
});

test('R1 · A new task with two configured reviewers cannot use legacy pass without either', t => {
  const f = fixture(t, { config: always });
  f.local();
  const reviewers = f.call('review-panel').reviewers;
  assert.equal(reviewers.length, 2);
  assert.ok(reviewers.every(r => !r.stored));
  assert.throws(
    () => f.call('record-review', '--passed', '--advance'),
    /review|panel|document|legacy|stored/i,
    'Neither reviewer has a result'
  );
});

test('R2 · A reported P1 requires a matching decision with a verdict', t => {
  const f = fixture(t, { config: { review: { policy: 'always' } } });
  f.local();
  assert.equal(reproExit(f.tree), 1);
  for (const omission of [[], [issue], [{ ...issue, severity: 'P3' }]]) {
    assert.throws(() => f.documentReview([issue], omission), /missing explicit Judge disposition.*P1/);
  }
  const verdict = { ...issue, found_by: ['r1'], judge: { verdict: 'refuted', rerun: 'The AC permits the current value' } };
  assert.equal(f.documentReview([issue], [verdict]).review.finding_counts.refuted, 1);
});

for (const fixed of [false, true])
  test('R3 · Carry requires the original reproduction, fixed=' + fixed, t => {
    const f = fixture(t, { config: { review: { policy: 'always' } } });
    f.local();
    assert.equal(reproExit(f.tree), 1);
    const decision = { ...issue, found_by: ['r1'], judge: { verdict: 'confirmed', rerun: 'exit 1' } };
    assert.equal(f.documentReview([issue], [decision]).route.next.action, 'fix_review');
    f.step('CONSOLIDATED_REVIEW_BLOCKED', 'REVIEW_FIXING');
    f.commit(fixed ? 'expected-fixed' : 'still wrong');
    assert.equal(reproExit(f.tree), fixed ? 0 : 1);
    const check = {
      ...f.localRow('F-1'),
      command: fixed ? reproCommand : 'git --version',
      proof: fixed ? 'matched expected-fixed' : git(f.tree, '--version'),
    };
    const result = f.local('--evidence-json', json(check));
    assert.equal(result.route.next.action, fixed ? 'release_test' : 'review_delta');
    assert.deepEqual(f.ledger().review.carry.unresolved_findings, fixed ? [] : ['F-1']);
    if (!fixed) assert.equal(f.documentReview([], [], 'closure').route.next.action, 'release_test');
  });

test('R4 · A first sensitive repair cannot enter a closure without a baseline', t => {
  const f = fixture(t, { paths: 'result.txt auth/session.txt' });
  f.local();
  f.rejectTV(f.deploy());
  f.step('TEST_VERIFY_FAILED', 'TEST_FIXING');
  f.commit('expected-fixed', 'auth/session.txt');
  assert.equal(f.local().route.next.action, 'review_candidate');
  assert.ok(!f.ledger().review_baseline);
  assert.throws(() => f.step('LOCAL_REVERIFYING', 'REVIEW_CLOSURE'), /workflow transition/);
  assert.throws(() => f.call('review-panel', '--round', 'closure'), /no reviewed baseline/);
  assert.throws(() => f.call('record-review', '--document-findings', '--closure'), /no reviewed baseline/);
  assert.equal(f.documentReview().route.next.action, 'release_test');
});

test('V1 · Delayed rows, shards, panel votes and confirmations cannot move between deployments', t => {
  const f = fixture(t);
  const old = f.accept();
  const delayed = { ...f.liveRow(), attempt: old.id, environment_revision: old.environment_revision };
  f.call('request-release-changes', '--type', 'implementation', '--feedback', 'Second value', '--ac', 'AC-002', '--path', 'result.txt');
  f.step('GATEWAY_B_CHANGE_REQUESTED', 'GATEWAY_B_FIXING');
  f.commit('second value');
  f.local();
  const newer = f.deploy();
  const panel = f.call('verify-panel');
  assert.equal(panel.attempt, newer.id);
  assert.deepEqual(panel.environment_revision, newer.environment_revision);
  const output = panelText(f);
  assert.ok(output.includes(`--attempt ${newer.id} environment_revision=${json(newer.environment_revision)}`));
  assert.ok(!output.includes(old.environment_revision.api));
  assert.notEqual(old.environment_revision.api, newer.environment_revision.api);
  const record = (...args) => f.call('record-test-verification', ...args);
  const live = { ...f.liveRow(), attempt: newer.id, environment_revision: newer.environment_revision };
  const current = (...args) => record('--attempt', newer.id, ...args);
  assert.throws(() => record('--passed', '--evidence-json', json(delayed)), /--attempt/);
  assert.throws(() => record('--attempt', old.id, '--passed', '--evidence-json', json(delayed)), /latest deployed attempt/);
  for (const item of [
    delayed,
    { ...live, environment_revision: old.environment_revision },
    { ...live, candidate_fingerprint: old.fingerprint },
  ]) {
    assert.throws(() => current('--passed', '--evidence-json', json(item)), /stale verification/);
  }
  const member = (verifier, check, extra) => json({ verifier, model: 'fixture', checks: [check], ...extra });
  const members = ['--verifier-json', member('a', live), '--verifier-json', member('b', live)];
  assert.throws(() => current('--verifier-json', member('a', delayed), ...members.slice(2)), /stale verification/);
  assert.throws(() => current('--verifier-json', member('a', live, { attempt: old.id }), ...members.slice(2)), /stale verification/);
  assert.throws(() => current(...members, '--confirm-json', json({ ...delayed, verifier: 'b' })), /stale verification/);
  const shard = (shard, row) => json({ shard, result: 'passed', checks: [row.check], evidence: [row] });
  assert.throws(() => current('--shard-json', shard('a', delayed), '--shard-json', shard('b', live)), /stale verification/);
  assert.equal(f.ledger().delivery.test.attempts.at(-1).verification, null);
  current('--passed', '--evidence-json', json(live));
  f.approve();
  f.merge();
});

test('V5 · Panel model pins and configured profile fallbacks match the recorded member results', t => {
  const f = fixture(t, {
    hotfix: true,
    config: {
      models: { profiles: { alternate: { codex: { model: 'fixture-two', fallback_models: ['backup'] } } } },
      verify: {
        strategy: 'complementary',
        panel: [
          { id: 'v1', model: 'fixture-one' },
          { id: 'v2', profile: 'alternate' },
        ],
      },
    },
  });
  f.local();
  const a = f.deploy();
  const member = (verifier, check, model) => json({ verifier, model, checks: [f.liveRow(check)] });
  const submit = (first, second) =>
    f.call(
      'record-test-verification',
      '--attempt',
      a.id,
      '--verifier-json',
      member('v1', 'TV-001', first),
      '--verifier-json',
      member('v2', 'TV-002', second),
      '--advance'
    );
  const plan = f.call('verify-panel');
  assert.equal(plan.verifiers[0].model.model, 'fixture-one');
  assert.deepEqual(plan.verifiers[1].model.fallback_models, ['backup']);
  assert.match(panelText(f), /fixture-two .*fallback=backup/);
  assert.throws(() => submit('other-model', 'fixture-two'), /selected model fixture-one/);
  assert.throws(() => submit('fixture-one', 'other-model'), /selected model fixture-two/);
  submit('fixture-one', 'backup');
  const verification = f.ledger().delivery.test.attempts.at(-1).verification;
  assert.deepEqual(verification.models, { v1: 'fixture-one', v2: 'backup' });
  assert.equal(verification.runtime, 'codex');
  f.approve();
  f.merge();
});

test('V3 · A panel can supplement a previous single-verifier result on the same deployment', t => {
  const f = fixture(t);
  const first = f.accept();
  f.call('verify-local', '--deferred-to-test', '--evidence-json', json(f.localRow('smoke')), '--evidence-json', json(defer('LV-001')));
  const result = f.call(
    'record-test-verification',
    '--attempt',
    first.id,
    '--advance',
    ...['a', 'b'].flatMap(verifier => ['--verifier-json', json({ verifier, model: 'fixture', checks: [f.liveRow('LV-001')] })])
  );
  assert.deepEqual(result.coverage.tested.sort(), ['LV-001', 'TV-001']);
  f.approve();
  f.merge();
});

test('V5 · A feature model override stays authoritative for the panel and its receipts', t => {
  const f = fixture(t, {
    hotfix: true,
    config: {
      verify: { panel: [{ id: 'a', model: 'panel-model', fallback_models: ['panel-backup'] }, { id: 'b' }] },
    },
  });
  const path = join(f.cwd, '.cc-nexs', 'hotfixes', f.ledger().feature.id, 'config.json');
  const config = JSON.parse(read(path));
  config.models = { roles: { 'hotfix-verifier': { codex: { model: 'feature-model', fallback_models: ['feature-backup'] } } } };
  writeFileSync(path, json(config));
  const panel = f.call('verify-panel');
  assert.equal(panel.attempt, null);
  for (const { model } of panel.verifiers) {
    assert.equal(model.source, 'feature');
    assert.equal(model.model, 'feature-model');
    assert.deepEqual(model.fallback_models, ['feature-backup']);
  }
  f.local();
  const attempt = f.deploy();
  const submit = first =>
    f.call(
      'record-test-verification',
      '--attempt',
      attempt.id,
      ...['a', 'b'].flatMap(verifier => [
        '--verifier-json',
        json({ verifier, model: verifier === 'a' ? first : 'feature-model', checks: [f.liveRow(), f.liveRow('TV-002')] }),
      ])
    );
  assert.throws(() => submit('panel-backup'), /selected model feature-model/);
  assert.equal(submit('feature-backup').status, 'passed');
});
