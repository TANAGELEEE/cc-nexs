import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import { createProgressV2, writeProgressV2 } from './progress-v2.mjs';

import {
  isGitMutation,
  isProgressMutation,
  normalizeRole,
  roleBoundaryViolation,
} from './role-boundary.mjs';

test('Pi package-qualified roles resolve to core boundary roles', () => {
  assert.equal(normalizeRole('cc-nexs.lean-reviewer'), 'lean-reviewer');
  assert.equal(normalizeRole('cc-nexs.lean-verifier-computer-use'), 'lean-verifier');
  assert.equal(normalizeRole('cc-nexs.hotfix-verifier-computer-use'), 'hotfix-verifier');
});

test('lean planner blocks the Codex executable without mistaking .codex paths for commands', () => {
  assert.match(roleBoundaryViolation({ role: 'lean-planner', command: 'codex exec review' }), /Lean Planner/);
  assert.match(roleBoundaryViolation({ role: 'lean-planner', command: 'cd repo && codex exec review' }), /Lean Planner/);
  assert.equal(roleBoundaryViolation({ role: 'lean-planner', command: "sed -n '1,40p' /tmp/.codex/skills/demo/SKILL.md" }), null);
});

test('git mutation detection covers history and worktree changes', () => {
  assert.equal(isGitMutation('git status --short'), false);
  assert.equal(isGitMutation('git -C api commit -m test'), true);
  assert.equal(isGitMutation('git worktree remove .worktrees/01'), true);
});

test('git mutation detection covers repository, index, working tree and remote-ref changes', () => {
  for (const command of [
    'git init -q probe-repo',
    'git clone https://example.test/repo.git',
    'git stash',
    'git restore src/app.ts',
    'git pull --ff-only',
    'git fetch origin',
    'git rm -r --cached src',
    'git mv a.ts b.ts',
    'git apply fix.patch',
    'git am < series.mbox',
    'git submodule update --init',
    'git update-index --assume-unchanged a.ts',
    'git gc --prune=now',
    'git notes add -m x',
  ]) {
    assert.equal(isGitMutation(command), true, command);
  }
});

test('git mutation detection sees through global options before the subcommand', () => {
  assert.equal(isGitMutation('git -c user.name=x commit -m test'), true);
  assert.equal(isGitMutation('git --no-pager -C api push origin HEAD'), true);
  assert.equal(isGitMutation('git --git-dir=.git --work-tree=. reset --hard'), true);
  for (const command of ['git log --oneline -5', 'git diff base...HEAD', 'git show HEAD:a.ts', 'git -C api rev-parse HEAD', 'git config user.name', 'git remote -v', 'cat .git/config']) {
    assert.equal(isGitMutation(command), false, command);
  }
});

test('progress mutation detection blocks shell writes but allows inspection', () => {
  assert.equal(isProgressMutation("cat all-docs/doc/01/progress.md"), false);
  assert.equal(isProgressMutation("rg 'state' all-docs/doc/01/progress.json"), false);
  assert.equal(isProgressMutation("printf '%s' ok > all-docs/doc/01/progress.md"), true);
  assert.equal(isProgressMutation("jq '.state = \"BUILD\"' progress.json | tee progress.json"), true);
  assert.equal(isProgressMutation("sed -i '' 's/A/B/' ./progress.md"), true);
});

test('Lean planning and evidence roles write only their two-document contract', () => {
  assert.equal(roleBoundaryViolation({ role: 'lean-planner', toolName: 'write', filePath: 'docs/doc/01/plan.md' }), null);
  assert.match(roleBoundaryViolation({ role: 'lean-planner', toolName: 'write', filePath: 'docs/doc/01/notes.md' }), /write denied/);
  for (const filePath of ['docs/doc/01/design/current-desktop.png', 'docs/doc/01/design/B/draft.html', 'docs/doc/01/design/C/mobile.png']) {
    assert.equal(roleBoundaryViolation({ role: 'lean-planner', toolName: 'write', filePath }), null);
    assert.match(roleBoundaryViolation({ role: 'lean-developer', toolName: 'write', filePath }), /approved design drafts/);
    assert.match(roleBoundaryViolation({ role: 'lean-verifier', toolName: 'write', filePath }), /write denied/);
  }
  assert.match(roleBoundaryViolation({ role: 'lean-planner', toolName: 'write', filePath: 'docs/doc/01/design/B/app.js' }), /write denied/);
  assert.equal(roleBoundaryViolation({ role: 'lean-reviewer', toolName: 'edit', filePath: 'docs/doc/01/plan.md' }), null);
  assert.match(roleBoundaryViolation({ role: 'lean-reviewer', toolName: 'write', filePath: 'docs/doc/01/review.md' }), /write denied/);
  assert.match(roleBoundaryViolation({ role: 'lean-verifier', toolName: 'write', filePath: 'docs/doc/01/test-report.md' }), /write denied/);
});

test('Hotfix evidence roles and Claude hook write only the current assigned BUG document', () => {
  const root = mkdtempSync(join(tmpdir(), 'cc-nexs-role-bug-'));
  try {
    const stateDir = join(root, '.cc-nexs', 'hotfixes', 'fix-1');
    const docs = join(root, 'docs');
    mkdirSync(stateDir, { recursive: true });
    mkdirSync(join(docs, 'notes'), { recursive: true });
    writeFileSync(join(root, '.cc-nexs', 'workspace.json'), '{}');
    writeFileSync(join(docs, 'notes', 'custom-bug.md'), '# Current BUG\n');
    writeFileSync(join(docs, 'notes', 'other.md'), '# Other task\n');
    writeFileSync(join(docs, 'hotfix.md'), '# Legacy name in another task\n');
    const progressPath = join(stateDir, 'progress.json');
    const progress = createProgressV2({ featureId: 'fix-1', featureSlug: 'fix', preset: 'preset-standard', mode: 'hotfix' });
    progress.repositories.docs = { worktree: 'docs', branch: 'hotfix/fix-1', candidate: null };
    progress.hotfix_document = { repository: 'docs', path: 'notes/custom-bug.md' };
    writeProgressV2(progressPath, progress);
    for (const role of ['hotfix-reviewer', 'hotfix-verifier', 'cc-nexs.hotfix-verifier-computer-use']) {
      const args = { role, toolName: 'write', progressPath, cwd: docs };
      assert.equal(roleBoundaryViolation({ ...args, filePath: 'notes/custom-bug.md' }), null);
      assert.match(roleBoundaryViolation({ ...args, filePath: 'notes/other.md' }), /write denied/);
      assert.match(roleBoundaryViolation({ ...args, filePath: 'hotfix.md' }), /write denied/);
      assert.match(roleBoundaryViolation({ ...args, progressPath: null, filePath: 'notes/custom-bug.md' }), /write denied/);
    }
    const hook = join(dirname(fileURLToPath(import.meta.url)), '..', 'hooks', 'role-boundary-guard.mjs');
    for (const [filePath, status] of [['notes/custom-bug.md', 0], ['notes/other.md', 2]]) {
      const result = spawnSync(process.execPath, [hook], {
        cwd: docs, input: JSON.stringify({ tool_name: 'Write', tool_input: { file_path: filePath } }), encoding: 'utf8',
        env: { ...process.env, CC_NEXS_ROLE: 'hotfix-reviewer', CC_NEXS_PROGRESS_FILE: progressPath, CC_NEXS_REQ_DIR: '' },
      });
      assert.equal(result.status, status, result.stderr);
    }
    const fallback = spawnSync(process.execPath, [hook], {
      cwd: docs, input: JSON.stringify({ tool_name: 'Edit', tool_input: { file_path: 'notes/custom-bug.md' } }), encoding: 'utf8',
      env: { ...process.env, CC_NEXS_ROLE: 'hotfix-verifier', CC_NEXS_PROGRESS_FILE: '', CC_NEXS_REQ_DIR: stateDir },
    });
    assert.equal(fallback.status, 0, fallback.stderr);
    const outside = join(root, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'custom-bug.md'), '# Outside\n');
    rmSync(join(docs, 'notes'), { recursive: true });
    symlinkSync(outside, join(docs, 'notes'));
    assert.match(roleBoundaryViolation({ role: 'hotfix-reviewer', toolName: 'write', progressPath, cwd: docs, filePath: 'notes/custom-bug.md' }), /cannot resolve assigned document/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('lean plan reviewer reads source but writes only plan.md', () => {
  assert.equal(roleBoundaryViolation({ role: 'cc-nexs.lean-plan-reviewer', toolName: 'read', filePath: 'api/src/main.ts' }), null);
  assert.equal(roleBoundaryViolation({ role: 'cc-nexs.lean-plan-reviewer', toolName: 'edit', filePath: 'all-docs/doc/01/plan.md' }), null);
  assert.match(roleBoundaryViolation({ role: 'cc-nexs.lean-plan-reviewer', toolName: 'write', filePath: 'all-docs/doc/01/requirements.md' }), /Plan Reviewer/);
  assert.match(roleBoundaryViolation({ role: 'cc-nexs.lean-plan-reviewer', toolName: 'edit', filePath: 'api/src/main.ts' }), /Plan Reviewer/);
  assert.match(roleBoundaryViolation({ role: 'cc-nexs.lean-plan-reviewer', toolName: 'write', filePath: 'all-docs/doc/01/progress.json' }), /Plan Reviewer/);
});
