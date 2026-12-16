import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

import { loadWorkspaceConfig } from './config-loader.mjs';
import { classifyMergedWork, cleanupMergedWorktree, isWorktreeRegistered, removeIntegrationWorktree } from './git-custodian.mjs';
import { readProgressV2 } from './progress-v2.mjs';
import {
  UNMANAGED_IDLE_DAYS,
  classifyLegacyDrafts,
  classifyTaskFiles,
  classifyUnmanaged,
  classifyVerifyArtifacts,
  idleDays,
  legacyDraftsRoot,
  taskFilesRoot,
  verifyArtifactRoot,
} from './verify-artifacts.mjs';

function git(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function findProgressFiles(dir, depth = 0) {
  if (!existsSync(dir) || depth > 8) return [];
  const files = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    // Worktrees carry installed dependencies; progress state never lives inside them.
    if ((entry.name.startsWith('.') && depth > 0) || entry.name === 'node_modules') continue;
    const target = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...findProgressFiles(target, depth + 1));
    else if (entry.isFile() && entry.name === 'progress.json') files.push(target);
  }
  return files;
}

export function discoverProgressFiles(root, workspace) {
  const docsSource = workspace?.repositories.find((repo) => repo.id === workspace.docs_repository)?.absolute_path || join(root, 'all-docs');
  return new Set([
    ...findProgressFiles(join(docsSource, 'doc')),
    ...findProgressFiles(join(docsSource, 'hotfix')),
    ...findProgressFiles(join(root, '.cc-nexs', 'hotfixes')),
    ...(workspace ? findProgressFiles(workspace.worktree_root) : []),
  ]);
}

export function findWorkspaceRoot(cwd) {
  let current = resolve(cwd);
  while (true) {
    if (existsSync(join(current, '.cc-nexs', 'workspace.yml')) || existsSync(join(current, '.cc-nexs', 'workspace.json'))) return current;
    const parent = dirname(current);
    if (parent === current) throw new Error(`[cc-nexs] workspace root not found from ${cwd}`);
    current = parent;
  }
}

// Progress from a retired mode no longer validates, yet its worktrees and state
// still decide what may be reclaimed, so it is read as legacy, never skipped.
export function readTaskProgress(file) {
  try { return { progress: readProgressV2(file), legacy: false }; } catch {}
  let progress;
  try { progress = JSON.parse(readFileSync(file, 'utf8')); } catch { return null; }
  if (!progress?.feature?.id || typeof progress.state !== 'string') return null;
  return { progress, legacy: true };
}

export function readTasks(root, workspace) {
  const byWorktree = new Map();
  const byFeature = new Map();
  for (const file of discoverProgressFiles(root, workspace)) {
    const read = readTaskProgress(file);
    if (!read) continue;
    const { progress, legacy } = read;
    const task = { id: progress.feature?.id, state: progress.state, active: progress.state !== 'COMPLETE', progress, legacy, file };
    if (task.id) byFeature.set(task.id, task);
    for (const [repositoryId, assignment] of Object.entries(progress.repositories || {})) {
      if (!assignment?.worktree) continue;
      byWorktree.set(resolve(root, assignment.worktree), { ...task, repositoryId, assignment });
    }
  }
  return { byWorktree, byFeature };
}

function directories(path) {
  if (!existsSync(path)) return [];
  return readdirSync(path, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
}

function isAncestor(repo, ancestor, descendant) {
  try { git(repo, ['merge-base', '--is-ancestor', ancestor, descendant]); return true; } catch { return false; }
}

// A `.git` pointer file whose gitdir is gone marks a worktree Git already forgot.
function isStaleWorktreePointer(path) {
  const pointer = join(path, '.git');
  if (!existsSync(pointer) || !lstatSync(pointer).isFile()) return false;
  const match = readFileSync(pointer, 'utf8').match(/^gitdir:\s*(.+)$/m);
  if (!match) return false;
  const gitdir = isAbsolute(match[1].trim()) ? match[1].trim() : resolve(path, match[1].trim());
  return !existsSync(gitdir);
}

function sizeOf(path) {
  let total = 0;
  const stack = [path];
  while (stack.length) {
    const current = stack.pop();
    let stat;
    try { stat = lstatSync(current); } catch { continue; }
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      try { for (const name of readdirSync(current)) stack.push(join(current, name)); } catch {}
    } else total += stat.size;
  }
  return total;
}

// A worktree no task owns (an agent added it by hand) is rebuildable from its branch when
// it is clean: removing it loses nothing, and the branch stays. Only an idle one goes.
function classifyOrphanWorktree(entry, why) {
  const keep = (reason) => ({ ...entry, action: 'keep', reason });
  let common;
  try { common = git(entry.path, ['rev-parse', '--path-format=absolute', '--git-common-dir']); } catch { return keep(`${why}; inspect manually`); }
  let branch;
  try {
    if (git(entry.path, ['status', '--porcelain'])) return keep(`${why}; uncommitted or untracked changes`);
    branch = git(entry.path, ['branch', '--show-current']);
  } catch { return keep(`${why}; inspect manually`); }
  if (!branch) return keep(`${why}; detached HEAD`);
  const idle = Math.min(idleDays(entry.path), Math.floor((Date.now() / 1000 - Number(git(entry.path, ['log', '-1', '--format=%ct']))) / 86400));
  if (idle < UNMANAGED_IDLE_DAYS) return keep(`${why}; clean, idle ${idle} days`);
  return { ...entry, kind: 'idle-worktree', gitDir: common, branch, head: git(entry.path, ['rev-parse', 'HEAD']), action: 'reclaim', reason: `${why}; clean and idle ${idle} days; branch ${branch} is kept` };
}

function isWorktreePointer(path) {
  const pointer = join(path, '.git');
  return existsSync(pointer) && lstatSync(pointer).isFile();
}

function classifyWorktree({ workspace, tasks, worktree, repositoryId }) {
  const entry = { kind: 'worktree', path: worktree, repository: repositoryId };
  const repository = workspace.repositories.find((item) => item.id === repositoryId);
  if (!repository) {
    return isWorktreePointer(worktree) && !isStaleWorktreePointer(worktree)
      ? classifyOrphanWorktree(entry, 'not a configured repository')
      : { ...entry, action: 'keep', reason: 'not a configured repository' };
  }
  entry.repo = repository.absolute_path;
  const registered = isWorktreeRegistered(git(repository.absolute_path, ['worktree', 'list', '--porcelain']), worktree);
  if (!registered) {
    return isStaleWorktreePointer(worktree)
      ? { ...entry, kind: 'stale-worktree', action: 'reclaim', reason: 'Git no longer tracks this worktree' }
      : { ...entry, action: 'keep', reason: 'not a registered worktree; inspect manually' };
  }
  const task = tasks.byWorktree.get(resolve(worktree));
  if (task?.active) {
    const idle = Math.floor((Date.now() - Date.parse(task.progress.updated_at || '')) / 86400000);
    const hint = task.legacy ? `; legacy ${task.progress.mode || 'unknown'}-mode task, run reconcile ${task.id} once its work is merged`
      : /BASE_MERGE_BLOCKED$/.test(task.state) ? '; rerun release-base to finish cleanup'
        : idle >= 14 ? `; idle ${idle} days, run reconcile ${task.id} if its work was merged outside the workflow` : '';
    return { ...entry, action: 'keep', reason: `active task ${task.id} (${task.state})${hint}` };
  }
  // A fresh worktree sits on its base tip and would look merged; only completed tasks prove it is done.
  if (!task) return classifyOrphanWorktree(entry, 'no task state found');
  if (git(worktree, ['status', '--porcelain'])) return { ...entry, action: 'keep', reason: 'uncommitted or untracked changes' };
  const branch = git(worktree, ['branch', '--show-current']);
  if (!branch) return { ...entry, action: 'keep', reason: 'detached HEAD' };
  const baseBranch = task?.assignment?.base_branch || repository.base_branch;
  const base = `refs/remotes/origin/${baseBranch}`;
  const head = git(worktree, ['rev-parse', 'HEAD']);
  // Uses the last fetched base; reclaim re-fetches and re-proves before removal.
  if (!isAncestor(repository.absolute_path, head, base)) {
    return { ...entry, branch, head, action: 'keep', reason: unmergedReason(repository.absolute_path, head, baseBranch) };
  }
  return {
    ...entry, branch, head, baseBranch, action: 'reclaim',
    candidateRef: task.assignment?.candidate?.ref || null,
    reason: `task ${task.id} complete and merged`,
  };
}

function unmergedReason(repo, head, baseBranch) {
  let work;
  try { work = classifyMergedWork({ repo, head, baseBranch, fetch: false }); } catch { return `not merged into origin/${baseBranch}`; }
  if (work.status === 'merged') return `not merged by ancestry, but all ${work.commits} commit(s) are patch-equivalent in origin/${baseBranch}; confirm and delete the branch manually`;
  if (work.status === 'unmerged' && work.commits) return `not merged into origin/${baseBranch}; ${work.equivalent} of ${work.commits} commit(s) patch-equivalent, ${work.missing.length} not found`;
  return `not merged into origin/${baseBranch}`;
}

// Temporary MR branches from releases before 0.11.0 are reported, never deleted.
function legacyMergeRequestBranches(workspace) {
  const entries = [];
  const seen = new Set();
  for (const repository of workspace.repositories) {
    if (seen.has(repository.absolute_path) || !existsSync(join(repository.absolute_path, '.git'))) continue;
    seen.add(repository.absolute_path);
    let listing;
    try {
      listing = execFileSync('git', ['-C', repository.absolute_path, 'ls-remote', '--heads', 'origin', 'cc-nexs-mr-*'], {
        encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 20000, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      }).trim();
    } catch { continue; }
    for (const line of listing.split('\n').filter(Boolean)) {
      const [sha, ref] = line.split(/\s+/);
      const branch = ref.replace(/^refs\/heads\//, '');
      let known = true;
      try { git(repository.absolute_path, ['cat-file', '-e', `${sha}^{commit}`]); } catch { known = false; }
      const reason = !known ? 'legacy cc-nexs MR branch; not fetched locally, inspect manually'
        : isAncestor(repository.absolute_path, sha, `refs/remotes/origin/${repository.base_branch}`)
          ? `legacy cc-nexs MR branch merged into origin/${repository.base_branch}; delete with git push origin --delete ${branch}`
          : `legacy cc-nexs MR branch not merged into origin/${repository.base_branch}; ${unmergedReason(repository.absolute_path, sha, repository.base_branch)}`;
      entries.push({ kind: 'remote-branch', path: repository.absolute_path, repository: repository.id, branch, head: sha, action: 'keep', reason, display: `origin/${branch} (${repository.id})` });
    }
  }
  return entries;
}

function classifyTestConflict({ workspace, tasks, worktree, featureId, attemptId, repositoryId }) {
  const entry = { kind: 'test-conflict', path: worktree, repository: repositoryId, repo: workspace.repositories.find((item) => item.id === repositoryId)?.absolute_path || null };
  const latest = tasks.byFeature.get(featureId)?.progress.delivery?.test?.attempts?.at(-1);
  if (latest?.id === attemptId && latest.status === 'merge_conflict' && latest.invalidated_at == null) {
    return { ...entry, action: 'keep', reason: `active conflict for ${featureId} ${attemptId}` };
  }
  return { ...entry, action: 'reclaim', reason: tasks.byFeature.has(featureId) ? `${attemptId} is no longer the active conflict` : 'no task state found' };
}

export function inventoryWorktrees({ cwd = process.cwd(), sizes = false } = {}) {
  const root = findWorkspaceRoot(cwd);
  const workspace = loadWorkspaceConfig({ projectRoot: root });
  if (!workspace) throw new Error('[cc-nexs] workspace config is required for worktree inventory');
  const tasks = readTasks(root, workspace);
  const entries = [];
  for (const key of directories(workspace.worktree_root)) {
    // A checkout placed directly at <worktree_root>/<key> is one worktree, not a task folder.
    if (isWorktreePointer(join(workspace.worktree_root, key))) {
      const path = join(workspace.worktree_root, key);
      entries.push(isStaleWorktreePointer(path)
        ? { kind: 'worktree', path, repository: null, action: 'keep', reason: 'not in the <task>/<repository> layout and Git no longer tracks it; inspect manually' }
        : classifyOrphanWorktree({ kind: 'worktree', path, repository: null }, 'not in the <task>/<repository> layout'));
      continue;
    }
    for (const repositoryId of directories(join(workspace.worktree_root, key))) {
      entries.push(classifyWorktree({ workspace, tasks, worktree: join(workspace.worktree_root, key, repositoryId), repositoryId }));
    }
  }
  const conflictRoot = join(root, '.cc-nexs', 'runtime', 'test-conflicts');
  for (const featureId of directories(conflictRoot)) {
    for (const attemptId of directories(join(conflictRoot, featureId))) {
      for (const repositoryId of directories(join(conflictRoot, featureId, attemptId))) {
        entries.push(classifyTestConflict({ workspace, tasks, worktree: join(conflictRoot, featureId, attemptId, repositoryId), featureId, attemptId, repositoryId }));
      }
    }
  }
  entries.push(...classifyVerifyArtifacts({ root, tasks }));
  entries.push(...classifyTaskFiles({ root, tasks }));
  entries.push(...classifyLegacyDrafts({ root, tasks }));
  entries.push(...classifyUnmanaged({ root, tasks }));
  entries.push(...legacyMergeRequestBranches(workspace));
  for (const entry of entries) {
    entry.display ??= relative(root, entry.path) || '.';
    if (sizes && entry.kind !== 'remote-branch') entry.bytes = sizeOf(entry.path);
  }
  return {
    kind: 'worktree-inventory', root, workspace, conflictRoot,
    verifyRoot: verifyArtifactRoot(root), taskFilesRoot: taskFilesRoot(root), draftsRoot: legacyDraftsRoot(root),
    entries, token: planToken(entries),
  };
}

// Preflight needs no confirmation because it removes only rebuildable scratch (of inactive
// verify attempts and idle task files), never logs or worktrees.
export function reclaimInactiveVerifyScratch({ root, workspace }) {
  const removed = [];
  const tasks = readTasks(root, workspace);
  for (const entry of [...classifyVerifyArtifacts({ root, tasks }), ...classifyTaskFiles({ root, tasks })]) {
    if (!['verify-scratch', 'task-scratch'].includes(entry.kind) || entry.action !== 'reclaim') continue;
    try {
      rmSync(entry.path, { recursive: true, force: true, maxRetries: 3 });
      removed.push({ ...entry, display: relative(root, entry.path) });
    } catch { /* The free-space recheck decides whether this was enough. */ }
  }
  return removed;
}

// The token binds confirmation to the exact set and HEADs that were shown.
function planToken(entries) {
  const plan = entries.filter((entry) => entry.action === 'reclaim')
    .map(({ kind, display, branch = null, head = null }) => ({ kind, path: display.replaceAll('\\', '/'), branch, head }))
    .sort((left, right) => left.path.localeCompare(right.path));
  return createHash('sha256').update(JSON.stringify(plan)).digest('hex').slice(0, 12);
}

export function reclaimWorktrees({ cwd = process.cwd(), confirm = null, sizes = false } = {}) {
  const inventory = inventoryWorktrees({ cwd, sizes });
  if (confirm === null) return { ...inventory, kind: 'worktree-reclaim', applied: false };
  if (confirm !== inventory.token) {
    throw new Error('[cc-nexs] reclaim plan changed since it was shown; rerun reclaim-worktrees without --confirm and review the new plan');
  }
  return { ...inventory, kind: 'worktree-reclaim', applied: true, ...applyReclaim(inventory, inventory.entries.filter((item) => item.action === 'reclaim')) };
}

// After a task completes, its own merged worktrees, conflict copies, verification
// artifacts and task files go without a confirmation round: classification already
// keeps anything unmerged, dirty, or belonging to an active task.
export function reclaimTaskArtifacts({ cwd = process.cwd(), featureId, exclude = [] } = {}) {
  const inventory = inventoryWorktrees({ cwd });
  const id = String(featureId);
  const tasks = readTasks(inventory.root, inventory.workspace);
  const under = (root, path) => { const rel = relative(join(root, id), path); return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel)); };
  const excluded = new Set(exclude.map((path) => resolve(path)));
  const owned = inventory.entries.filter((entry) => entry.action === 'reclaim' && !excluded.has(resolve(entry.path)) && (
    (entry.kind === 'worktree' && tasks.byWorktree.get(resolve(entry.path))?.id === id)
    || (entry.kind === 'test-conflict' && under(inventory.conflictRoot, entry.path))
    || (entry.kind.startsWith('verify-') && under(inventory.verifyRoot, entry.path))
    || (['task-files', 'task-scratch'].includes(entry.kind) && under(inventory.taskFilesRoot, entry.path))
    || (['unmanaged', 'unmanaged-runtime', 'draft-cache'].includes(entry.kind) && String(entry.task) === id)
  ));
  // Whatever still names this task is reported, including a listed reclaim this path does not own.
  const kept = inventory.entries.filter((entry) => entry.path && !owned.includes(entry) && !excluded.has(resolve(entry.path)) && relative(inventory.root, entry.path).split(/[\\/]/).some((part) => part === id || part.startsWith(`${id}-`)));
  return { kind: 'task-reclaim', feature: id, ...applyReclaim(inventory, owned), kept: kept.map(({ display, reason }) => ({ display, reason })) };
}

function applyReclaim(inventory, entries) {
  const removed = [];
  const failed = [];
  for (const entry of entries) {
    try {
      if (entry.kind === 'worktree') {
        cleanupMergedWorktree({ repo: entry.repo, worktree: entry.path, branch: entry.branch, baseBranch: entry.baseBranch, candidateRef: entry.candidateRef });
      } else if (entry.kind === 'idle-worktree') {
        // No --force: Git itself refuses if the worktree turned dirty since it was listed.
        execFileSync('git', [`--git-dir=${entry.gitDir}`, 'worktree', 'remove', entry.path], { stdio: ['ignore', 'pipe', 'pipe'] });
      } else if (entry.kind === 'test-conflict' && entry.repo) {
        removeIntegrationWorktree({ repo: entry.repo, worktree: entry.path, root: inventory.conflictRoot });
      } else {
        const within = entry.kind === 'test-conflict' ? inventory.conflictRoot
          : entry.kind.startsWith('verify-') ? inventory.verifyRoot
            : ['task-files', 'task-scratch'].includes(entry.kind) ? inventory.taskFilesRoot
              : entry.kind === 'draft-cache' ? inventory.draftsRoot
                : entry.kind.startsWith('unmanaged') ? join(inventory.root, '.cc-nexs') : inventory.workspace.worktree_root;
        const rel = relative(within, entry.path);
        if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error(`[cc-nexs] unsafe reclaim path: ${entry.path}`);
        rmSync(entry.path, { recursive: true, force: true });
        if (entry.repo) { try { git(entry.repo, ['worktree', 'prune']); } catch {} }
      }
      removed.push(entry);
    } catch (error) {
      failed.push({ ...entry, error: error.message });
    }
  }
  pruneEmptyParents(inventory.workspace.worktree_root, 1);
  pruneEmptyParents(inventory.conflictRoot, 2);
  pruneEmptyParents(inventory.verifyRoot, 1);
  pruneEmptyParents(inventory.taskFilesRoot, 1);
  return { removed, failed };
}

function pruneEmptyParents(root, depth) {
  for (const name of directories(root)) {
    const path = join(root, name);
    if (depth > 1) pruneEmptyParents(path, depth - 1);
    if (readdirSync(path).length === 0) rmSync(path, { recursive: true, force: true });
  }
}

function formatBytes(bytes) {
  if (bytes === undefined) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return ` [${value.toFixed(unit ? 1 : 0)} ${units[unit]}]`;
}

export function formatInventory(result) {
  const reclaimable = result.entries.filter((entry) => entry.action === 'reclaim');
  const lines = [`Worktree inventory: ${reclaimable.length} reclaimable, ${result.entries.length - reclaimable.length} kept`];
  for (const entry of result.entries) {
    lines.push(`  ${entry.action === 'reclaim' ? 'RECLAIM' : 'KEEP   '} ${entry.kind.padEnd(14)} ${entry.display}  ${entry.reason}${formatBytes(entry.bytes)}`);
  }
  if (reclaimable.length) {
    const total = reclaimable.every((entry) => entry.bytes !== undefined) ? `, ${formatBytes(reclaimable.reduce((sum, entry) => sum + entry.bytes, 0)).trim()}` : '';
    lines.push(`Reclaim locally (remote branches are never deleted)${total}: cc-nexs reclaim-worktrees --confirm ${result.token}`);
  }
  return lines;
}
