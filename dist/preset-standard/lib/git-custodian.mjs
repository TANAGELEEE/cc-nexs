import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve, sep, win32 } from 'node:path';

import { candidateDiff, changesOutsideConflicts } from './git-paths.mjs';
import { matchAny } from './build-selector.mjs';
import { gitIdentityEnv, resolveGitIdentity } from './git-identity.mjs';
import { assertLeanPaths, assertTestResolutionPaths } from './plan-paths.mjs';
import { releaseScope } from './release-scope.mjs';
import { appendMutationEvent, assertCandidateMutationAllowed, readProgressV2, recordRepositoryCandidatePrepared, writeProgressV2 } from './progress-v2.mjs';

function git(repo, args, options = {}) {
  const output = execFileSync('git', ['-C', repo, ...args], {
    encoding: 'utf8',
    stdio: options.stdio || ['ignore', 'pipe', 'pipe'],
    env: options.env || process.env,
  });
  return args.includes('-z') ? output : output.trim();
}

function assertSegment(value, label) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(value || '')) throw new Error(`[cc-nexs] invalid ${label}: ${value}`);
  return value;
}

function assertWithin(root, target) {
  const rel = relative(resolve(root), resolve(target));
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || resolve(rel) === rel) {
    throw new Error(`[cc-nexs] unsafe worktree path: ${target}`);
  }
  return target;
}

// Git prints forward-slash long paths on Windows while realpath returns
// backslashes, and NTFS paths compare case-insensitively. Only the native
// realpath expands 8.3 short names such as RUNNER~1.
export function isWorktreeRegistered(porcelain, worktree, { platform = process.platform, realpath = realpathSync.native } = {}) {
  const key = (value) => {
    let resolved = value;
    try { resolved = realpath(value); } catch {}
    return platform === 'win32' ? win32.normalize(resolved).toLowerCase() : resolved;
  };
  const expected = key(worktree);
  return porcelain.split(/\r?\n/).some((line) => line.startsWith('worktree ') && key(line.slice('worktree '.length)) === expected);
}

// Follow a moved code worktree only when Git identifies one checkout of
// the assigned branch under the configured worktree root. Never recreate it
// or change its files. The docs path anchors the ledger itself.
export function reconcileAssignedWorktrees(workspace, progress, key, progressFile) {
  const branch = (progress.mode === 'hotfix' ? 'hotfix/' : 'feature/') + key;
  const moves = [];
  for (const [id, assignment] of Object.entries(progress.repositories)) {
    const docs = id === workspace.docs_repository;
    if (!docs && progress.delivery?.base?.status === 'succeeded') continue;
    const repo = workspace.repositories.find(item => item.id === id);
    const expected = join(workspace.worktree_root, key, id);
    const recorded = resolve(workspace.projectRoot, assignment?.worktree || '');
    try {
      if (!repo || !assignment?.worktree || assignment.branch !== branch) throw new Error('assignment mismatch');
      const matches = git(repo.absolute_path, ['worktree', 'list', '--porcelain', '-z']).split('\0\0')
        .map(entry => entry.split('\0')).filter(fields => fields.includes(`branch refs/heads/${branch}`));
      if (matches.length !== 1) throw new Error('expected one registered checkout');
      const path = realpathSync(matches[0][0].slice('worktree '.length));
      const within = relative(realpathSync(workspace.worktree_root), path);
      assertWithin(realpathSync(workspace.worktree_root), path);
      if (realpathSync(git(path, ['rev-parse', '--show-toplevel'])) !== path || git(path, ['branch', '--show-current']) !== branch
          || realpathSync(git(path, ['rev-parse', '--path-format=absolute', '--git-common-dir']))
            !== realpathSync(git(repo.absolute_path, ['rev-parse', '--path-format=absolute', '--git-common-dir']))) {
        throw new Error('repository or branch mismatch');
      }
      if (existsSync(recorded) && realpathSync(recorded) === path && (!docs || recorded === expected)) continue;
      if (docs || existsSync(recorded)) throw new Error('recorded location is inconsistent');
      const worktree = relative(workspace.projectRoot, join(workspace.worktree_root, within));
      moves.push({ repository: id, previous: assignment.worktree, worktree });
    } catch (error) {
      throw new Error(`[cc-nexs] cannot resume ${id}: restore the assigned worktree ${recorded} on ${branch} (${error.message})`);
    }
  }
  if (moves.length) {
    for (const move of moves) progress.repositories[move.repository].worktree = move.worktree;
    appendMutationEvent(progress, { type: 'workspace.worktrees_relocated', actor: 'git-custodian', data: { moves } });
    writeProgressV2(progressFile, progress);
  }
}

function refExists(repo, ref) {
  try { git(repo, ['show-ref', '--verify', '--quiet', ref]); return true; } catch { return false; }
}

export function resolveCandidateCommit({ repo, candidateRef }) {
  if (typeof candidateRef !== 'string' || !candidateRef.startsWith('refs/cc-nexs/candidates/')) {
    throw new Error(`[cc-nexs] invalid candidate ref: ${candidateRef || '<missing>'}`);
  }
  if (!refExists(repo, candidateRef)) throw new Error(`[cc-nexs] candidate ref not found: ${candidateRef}`);
  return git(repo, ['rev-parse', candidateRef]);
}

function remoteBranchExists(repo, branch) {
  try { return Boolean(git(repo, ['ls-remote', '--heads', 'origin', `refs/heads/${branch}`])); } catch { return false; }
}

// shortcut: filename heuristics miss custom contracts; use project dependency analysis when available.
export function isSensitiveBasePath(file) {
  const path = String(file || '').replaceAll('\\', '/');
  const name = path.split('/').at(-1);
  return /^(package\.json|package-lock\.json|pnpm-(lock|workspace)\.yaml|yarn\.lock|npm-shrinkwrap\.json|go\.(mod|sum|work)|Cargo\.(toml|lock)|pyproject\.toml|poetry\.lock|uv\.lock|composer\.(json|lock)|Gemfile(\.lock)?|pom\.xml|build\.gradle(\.kts)?|settings\.gradle(\.kts)?|gradle\.properties|requirements[^/]*\.txt)$/.test(name)
    || /(^|\/)(\.github|\.circleci|\.buildkite|migrations?|schemas?|openapi|proto|dto|config|permissions?|generated|contracts?)(\/|$)/i.test(path)
    || /\.(proto|graphql|prisma)$|[.-](dto|schema)\.[^/]+$|(^|\/)openapi\.[^/]+$/i.test(path)
    || /(^|\/)(Dockerfile[^/]*|Makefile|justfile|tsconfig[^/]*\.json|vite\.config\.[^/]+|webpack\.config\.[^/]+|rollup\.config\.[^/]+|\.env[^/]*)$/i.test(path);
}

function fetchBase(repo, branch) {
  assertSegment(branch, 'base branch');
  try {
    git(repo, ['fetch', '--prune', 'origin', `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
  } catch {
    throw new Error(`[cc-nexs] cannot fetch origin/${branch}; refusing to use the caller's current HEAD`);
  }
  const remote = `refs/remotes/origin/${branch}`;
  if (!refExists(repo, remote)) throw new Error(`[cc-nexs] remote base branch not found: origin/${branch}`);
  return remote;
}

function recoverExistingWorkspaceWorktree({ workspace, repo, featureRoot, branch }) {
  const worktree = assertWithin(workspace.worktree_root, join(featureRoot, assertSegment(repo.id, 'repository id')));
  const pathExists = existsSync(worktree);
  const branchExists = refExists(repo.absolute_path, `refs/heads/${branch}`);
  if (!pathExists || !branchExists) {
    throw new Error(`[cc-nexs] incomplete existing worktree/branch pair for ${repo.id}; refusing automatic recovery`);
  }
  const realWorktree = realpathSync(worktree);
  assertWithin(realpathSync(workspace.worktree_root), realWorktree);
  const registered = git(repo.absolute_path, ['worktree', 'list', '--porcelain']);
  if (!isWorktreeRegistered(registered, realWorktree)) {
    throw new Error(`[cc-nexs] existing worktree is not registered for ${repo.id}`);
  }
  if (git(worktree, ['branch', '--show-current']) !== branch) {
    throw new Error(`[cc-nexs] existing worktree branch mismatch for ${repo.id}`);
  }
  if (git(worktree, ['status', '--porcelain'])) {
    throw new Error(`[cc-nexs] existing unassigned worktree is dirty for ${repo.id}`);
  }
  const head = git(worktree, ['rev-parse', 'HEAD']);
  const remoteBase = fetchBase(repo.absolute_path, repo.base_branch);
  if (!isAncestor(repo.absolute_path, head, remoteBase)) {
    throw new Error(`[cc-nexs] existing unassigned worktree for ${repo.id} is not an untouched ${repo.base_branch} baseline`);
  }
  return {
    repository: repo.id,
    source: repo.absolute_path,
    branch,
    worktree,
    baseBranch: repo.base_branch,
    baseCommit: head,
    recovered: true,
  };
}

export function createWorkspaceWorktrees(workspace, {
  featureId,
  featureSlug,
  repositoryIds = null,
  recoverExisting = false,
  mode = 'feature',
}) {
  assertSegment(featureId, 'feature id');
  assertSegment(featureSlug, 'feature slug');
  if (!['feature', 'hotfix'].includes(mode)) throw new Error('[cc-nexs] invalid worktree mode');
  const reservationFile = join(workspace.projectRoot, '.cc-nexs', 'reservations', `${featureId}.json`);
  if (mode === 'feature' && !existsSync(reservationFile)) {
    throw new Error(`[cc-nexs] no reservation for feature ${featureId}; run reserve first`);
  }
  const reservation = mode === 'feature' ? JSON.parse(readFileSync(reservationFile, 'utf8')) : null;
  if (reservation && reservation.feature_slug !== featureSlug) {
    throw new Error(`[cc-nexs] feature ${featureId} is reserved for slug "${reservation.feature_slug}", not "${featureSlug}"`);
  }
  const featureKey = mode === 'hotfix' ? featureId : `${featureId}-${featureSlug}`;
  const featureRoot = assertWithin(workspace.worktree_root, join(workspace.worktree_root, featureKey));
  mkdirSync(featureRoot, { recursive: true });
  const selectedIds = repositoryIds || (workspace.docs_repository ? [workspace.docs_repository] : workspace.repositories.map((repo) => repo.id));
  const unknown = selectedIds.filter((id) => !workspace.repositories.some((repo) => repo.id === id));
  if (unknown.length) throw new Error(`[cc-nexs] unknown repositories: ${unknown.join(', ')}`);
  const selected = workspace.repositories.filter((repo) => selectedIds.includes(repo.id));
  const assignments = [];
  const newlyCreated = [];
  try {
    for (const repo of selected) {
      const branch = `${mode}/${featureKey}`;
      const worktree = assertWithin(workspace.worktree_root, join(featureRoot, assertSegment(repo.id, 'repository id')));
      const pathExists = existsSync(worktree);
      const branchExists = refExists(repo.absolute_path, `refs/heads/${branch}`);
      if (pathExists || branchExists) {
        if (!recoverExisting) {
          if (pathExists) throw new Error(`[cc-nexs] worktree path already exists: ${worktree}`);
          throw new Error(`[cc-nexs] branch already exists in ${repo.id}: ${branch}`);
        }
        assignments.push(recoverExistingWorkspaceWorktree({ workspace, repo, featureRoot, branch }));
        continue;
      }
      const base = fetchBase(repo.absolute_path, repo.base_branch);
      const baseCommit = git(repo.absolute_path, ['rev-parse', base]);
      git(repo.absolute_path, ['worktree', 'add', '--no-track', '-b', branch, worktree, base]);
      const assignment = { repository: repo.id, source: repo.absolute_path, branch, worktree, baseBranch: repo.base_branch, baseCommit };
      assignments.push(assignment);
      newlyCreated.push(assignment);
    }
    return assignments;
  } catch (error) {
    for (const item of newlyCreated.reverse()) {
      try { git(item.source, ['worktree', 'remove', '--force', item.worktree]); } catch {}
      try { git(item.source, ['branch', '-D', item.branch]); } catch {}
    }
    throw error;
  }
}

// Use the actual tree diff, including both sides of a rename, for risk. Keep the
// per-commit staged list separate for ownership, the event ledger and CLI output.
export { candidateDiff } from './git-paths.mjs';

export function commitCandidate({ repositoryId, repo, worktree, branch, featureKey, paths, compileOnly = [], message, progressFile = null, finalDocs = false }) {
  assertSegment(repositoryId, 'repository id');
  if (!Array.isArray(paths) || paths.length === 0) throw new Error('[cc-nexs] candidate paths are required');
  const registered = git(repo, ['worktree', 'list', '--porcelain']);
  const realWorktree = realpathSync(worktree);
  if (!isWorktreeRegistered(registered, realWorktree)) throw new Error('[cc-nexs] unregistered worktree');
  if (git(worktree, ['branch', '--show-current']) !== branch) throw new Error(`[cc-nexs] worktree branch mismatch: expected ${branch}`);
  const identity = resolveGitIdentity(repo);
  const progress = progressFile && !finalDocs ? readProgressV2(progressFile) : null;
  if (progress) assertCandidateMutationAllowed(progress);
  const assignment = progress?.repositories[repositoryId];
  const scope = progress?.mode === 'lean' ? releaseScope(progress, progressFile) : null;
  if (compileOnly.length && !scope) throw new Error('[cc-nexs] --compile-only applies only to approved Lean tasks');
  const baseCommit = assignment?.candidate?.paths_base || assignment?.base_commit;
  if (baseCommit && (!/^[a-f0-9]{40,64}$/.test(baseCommit) || !isAncestor(worktree, baseCommit, 'HEAD'))) {
    throw new Error(`[cc-nexs] ${repositoryId} worktree does not contain its assigned candidate base`);
  }
  const stagedPaths = () => git(worktree, ['diff', '--cached', '--name-only', '-z']).split('\0').filter(Boolean);
  if (stagedPaths().length) {
    throw new Error('[cc-nexs] refusing candidate while unrelated staged changes exist');
  }
  for (const file of paths) {
    const absolute = resolve(realWorktree, file || '');
    const rel = relative(realWorktree, absolute);
    if (typeof file !== 'string' || !file || rel === '..' || rel.startsWith(`..${sep}`) || resolve(rel) === rel) {
      throw new Error(`[cc-nexs] unsafe candidate path: ${file}`);
    }
  }
  git(worktree, ['--literal-pathspecs', 'add', '--', ...paths]);
  let callers;
  try {
    if (scope) callers = assertLeanPaths(progress, scope, repositoryId, repo, git(worktree, ['write-tree']), { compileOnly });
  } catch (error) {
    // This index was clean before staging. Leave all working files untouched.
    git(worktree, ['--literal-pathspecs', 'restore', '--staged', '--', ...paths]);
    throw error;
  }
  let staged = stagedPaths();
  if (!staged.length) throw new Error('[cc-nexs] candidate has no staged changes');
  const candidateRef = `refs/cc-nexs/candidates/${assertSegment(featureKey, 'feature key')}/${repositoryId}`;
  let progressInsideWorktree = false;
  if (progressFile) {
    const progressReal = realpathSync(progressFile);
    const progressRel = relative(realWorktree, progressReal);
    if (progressRel && progressRel !== '..' && !progressRel.startsWith(`..${sep}`) && resolve(progressRel) !== progressRel) {
      progressInsideWorktree = true;
      recordRepositoryCandidatePrepared(progressFile, repositoryId, {
        candidateRef,
        staged,
      }, { finalDocs });
      git(worktree, ['add', '--', progressRel]);
      staged = stagedPaths();
    }
  }
  const raw = git(worktree, ['diff', '--cached', '--raw']);
  if (/\b120000\b/.test(raw)) {
    git(worktree, ['reset']);
    throw new Error('[cc-nexs] refusing candidate containing a symbolic link');
  }
  git(worktree, ['commit', '-m', message], { env: gitIdentityEnv(identity) });
  const commit = git(worktree, ['rev-parse', 'HEAD']);
  git(repo, ['update-ref', candidateRef, commit]);
  if (progressFile && !progressInsideWorktree) {
    recordRepositoryCandidatePrepared(progressFile, repositoryId, {
      candidateRef,
      staged,
      compileOnly: callers,
      ...candidateDiff(repo, baseCommit, commit),
    }, { finalDocs });
  }
  return { branch, commit, candidateRef, staged };
}

export function prepareFeatureForMerge({ repo, worktree, branch, baseBranch, candidateRef = null, preserveConflicts = false }) {
  const realWorktree = realpathSync(worktree);
  const registered = git(repo, ['worktree', 'list', '--porcelain']);
  if (!isWorktreeRegistered(registered, realWorktree)) throw new Error('[cc-nexs] unregistered worktree');
  if (git(worktree, ['branch', '--show-current']) !== branch) throw new Error(`[cc-nexs] worktree branch mismatch: expected ${branch}`);
  if (git(worktree, ['status', '--porcelain'])) throw new Error('[cc-nexs] refusing base synchronization for dirty worktree');
  const base = fetchBase(repo, baseBranch);
  const oldHead = git(worktree, ['rev-parse', 'HEAD']);
  try {
    if (!isAncestor(repo, base, `refs/heads/${branch}`)) {
      const identity = resolveGitIdentity(repo);
      git(worktree, ['merge', '--no-edit', base], { env: gitIdentityEnv(identity) });
    }
  } catch {
    const conflicts = git(worktree, ['diff', '--name-only', '--diff-filter=U', '-z']).split('\0').filter(Boolean);
    if (preserveConflicts && conflicts.length) {
      return { branch, baseBranch, baseCommit: git(repo, ['rev-parse', base]), oldHead, head: oldHead, updated: false, status: 'conflicts', conflicts };
    }
    try { git(worktree, ['merge', '--abort']); } catch {}
    throw new Error(`[cc-nexs] ${branch} conflicts with latest origin/${baseBranch}; resolve before release`);
  }
  const head = git(worktree, ['rev-parse', 'HEAD']);
  if (candidateRef) git(repo, ['update-ref', candidateRef, head]);
  return { branch, baseBranch, baseCommit: git(repo, ['rev-parse', base]), oldHead, head, updated: oldHead !== head };
}

export function assertCandidateContainsRemoteBase({ repo, candidateRef, baseBranch }) {
  const sourceCommit = resolveCandidateCommit({ repo, candidateRef });
  const base = fetchBase(repo, baseBranch);
  const baseCommit = git(repo, ['rev-parse', base]);
  if (!isAncestor(repo, baseCommit, sourceCommit)) {
    throw new Error(`[cc-nexs] BASE_CHANGED: candidate ${sourceCommit} does not contain latest origin/${baseBranch} ${baseCommit}`);
  }
  return { sourceCommit, baseCommit };
}

// Candidates reach test only through --no-ff merges, so the first-parent chain
// of a test branch holds test-side commits that a feature never builds on. A
// candidate containing one has merged, rebased or pulled test and would carry
// other unreleased work into the base branch.
export function assertCandidateExcludesTestHistory({ repo, sourceCommit, baseBranch, testBranches }) {
  const branches = [...new Set(testBranches.filter(Boolean))].map((branch) => assertSegment(branch, 'test branch'));
  if (branches.length === 0) return;
  const base = fetchBase(repo, baseBranch);
  const candidateOnly = new Set(git(repo, ['rev-list', sourceCommit, `^${base}`]).split('\n').filter(Boolean));
  if (candidateOnly.size === 0) return;
  // A test branch absent from origin has no history to leak; an unreachable remote still fails closed.
  const published = git(repo, ['ls-remote', '--heads', 'origin', ...branches.map((branch) => `refs/heads/${branch}`)]);
  for (const branch of branches.filter((name) => published.split('\n').some((line) => line.endsWith(`\trefs/heads/${name}`)))) {
    const test = fetchBase(repo, branch);
    const leaked = git(repo, ['rev-list', '--first-parent', test, `^${base}`]).split('\n').filter((commit) => candidateOnly.has(commit));
    if (leaked.length) {
      throw new Error(`[cc-nexs] TEST_HISTORY: candidate ${sourceCommit} contains ${leaked.length} commit(s) from origin/${branch} that are not in origin/${baseBranch} (${leaked.slice(0, 5).join(', ')}${leaked.length > 5 ? ', ...' : ''}); rebuild the feature branch from origin/${baseBranch} with only its own commits, then re-freeze the candidate`);
    }
  }
}

// CI may deploy a later tip of the shared test branch or report a short SHA.
// The deployment proves the candidate when its full commit contains the
// integration commit; the actual deployed commit is what gets recorded.
export function resolveDeployedRevision({ repo, targetBranch, revision, integrationCommit }) {
  if (!integrationCommit) return null;
  if (revision === integrationCommit) return { revision, relation: 'exact' };
  if (typeof revision !== 'string' || !/^[0-9a-f]{7,40}$/i.test(revision)) return null;
  fetchBase(repo, targetBranch);
  let deployed;
  try { deployed = git(repo, ['rev-parse', '--verify', '--quiet', `${revision}^{commit}`]); } catch { return null; }
  if (!isAncestor(repo, integrationCommit, deployed)) return null;
  return { revision: deployed, relation: deployed === integrationCommit ? 'exact' : 'contains' };
}

// Paths the target changed since the candidate's merge-base. Overlap means the
// tested candidate cannot be released unchanged. Disjoint sensitive paths do not
// block: a configured verify driver checks the merged tree, otherwise they are
// recorded and left to the base branch's own CI.
function assessTargetChanges({ repo, sourceCommit, targetBefore, checkSensitive = true }) {
  const common = git(repo, ['merge-base', sourceCommit, targetBefore]);
  const paths = (commit) => git(repo, ['diff', '--name-only', '--no-renames', '-z', common, commit]).split('\0').filter(Boolean);
  const candidatePaths = new Set(paths(sourceCommit));
  const targetPaths = paths(targetBefore);
  return {
    overlap: targetPaths.filter((path) => candidatePaths.has(path)),
    sensitive: checkSensitive ? targetPaths.filter(isSensitiveBasePath) : [],
  };
}

// Whether the candidate merges into the target without conflicts, computed without
// touching a worktree (git merge-tree, git 2.38+).
function mergesCleanly(repo, sourceCommit, targetBefore) {
  try {
    execFileSync('git', ['-C', repo, 'merge-tree', '--write-tree', '--no-messages', targetBefore, sourceCommit], { stdio: ['ignore', 'pipe', 'pipe'] });
    return true;
  } catch (error) {
    if (error.status === 1) return false;
    throw new Error(`[cc-nexs] git merge-tree failed (git 2.38 or newer is required): ${error.stderr?.toString().trim() || error.message}`);
  }
}

function overlapError(targetBranch) {
  return new Error(`[cc-nexs] BASE_CHANGED: candidate conflicts with origin/${targetBranch}; resolve and verify the affected changes before release`);
}

function assertBranchName(name) {
  if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(name)
    || name.includes('..') || name.includes('//') || name.endsWith('/') || name.endsWith('.lock')) {
    throw new Error(`[cc-nexs] invalid branch name: ${name}`);
  }
  return name;
}

const TARGET_RETRIES = 3;

// Integrates a candidate onto the latest target. When another task pushes between
// the fetch and the push, the merge is redone on the new tip (a few times) instead of
// handing the race to a person.
export function integrateCandidateToTest(options) {
  for (let round = 1; ; round += 1) {
    try { return integrateOnce(options); }
    catch (error) { if (error.code !== 'TARGET_MOVED' || round >= TARGET_RETRIES) throw error; }
  }
}

// Conflicts the task already resolved once are replayed by rerere; paths the workspace
// marks `test_keep_target` take the target's side. When nothing else is left the merge
// completes without a Developer round.
function settleTestConflicts(worktree, keepTarget) {
  const unmerged = () => git(worktree, ['diff', '--name-only', '--diff-filter=U', '-z']).split('\0').filter(Boolean);
  const conflicted = unmerged();
  const remaining = new Set(git(worktree, ['rerere', 'remaining']).split('\n').filter(Boolean));
  const replayed = conflicted.filter((path) => !remaining.has(path) && !hasConflictMarkers(join(worktree, path)));
  for (const path of replayed) git(worktree, ['add', '--', path]);
  const kept = [];
  for (const path of unmerged().filter((item) => keepTarget.length && matchAny(item, keepTarget))) {
    try { git(worktree, ['checkout', '--ours', '--', path]); git(worktree, ['add', '--', path]); kept.push(path); } catch {}
  }
  return { conflicts: unmerged(), replayed, kept };
}

function hasConflictMarkers(file) {
  if (!existsSync(file)) return false;
  const bytes = readFileSync(file);
  if (bytes.includes(0)) return true;
  return /^(<{7}|>{7})( |$)/m.test(bytes.toString('utf8'));
}

// A stopped controller can leave the detached checkout behind before its
// integration is recorded. Reuse only the exact detached target or a clean
// merge of its two parents. Preserve conflicts for the normal handoff.
function recoverIntegrationWorktree({ repo, worktree, root, sourceCommit, targetBefore }) {
  const real = realpathSync.native(worktree);
  const expected = resolve(realpathSync.native(root), relative(root, worktree));
  const refuse = () => { throw new Error(`[cc-nexs] cannot safely resume interrupted test worktree: ${worktree}`); };
  if (relative(expected, real) !== '' || !isWorktreeRegistered(git(repo, ['-c', 'core.quotePath=false', 'worktree', 'list', '--porcelain']), real)
    || git(real, ['branch', '--show-current'])) refuse();
  const head = git(real, ['rev-parse', 'HEAD']);
  if (existsSync(git(real, ['rev-parse', '--path-format=absolute', '--git-path', 'MERGE_HEAD']))) {
    if (git(real, ['rev-parse', 'MERGE_HEAD']) !== sourceCommit || !isAncestor(repo, head, targetBefore)) refuse();
    const conflicts = git(real, ['diff', '--name-only', '--diff-filter=U', '-z']).split('\0').filter(Boolean);
    return { status: 'conflicts', worktree, conflicts, targetBefore: head };
  }
  if (git(real, ['status', '--porcelain', '--ignored', '--untracked-files=all'])) refuse();
  if (head === targetBefore && !isAncestor(repo, sourceCommit, targetBefore)) return { status: 'checkout' };
  if (!isAncestor(repo, head, targetBefore)) {
    const parents = git(real, ['show', '-s', '--format=%P', 'HEAD']).split(' ');
    if (parents.length !== 2 || parents[1] !== sourceCommit || !isAncestor(repo, parents[0], targetBefore)) refuse();
    let automatic;
    try { automatic = git(repo, ['merge-tree', '--write-tree', '--name-only', '--no-messages', '-z', ...parents]).split('\0')[0]; }
    catch (error) {
      // A resolution (including rerere) must go through the same path checks
      // as a recorded conflict before the existing merge can be pushed.
      if (error.status !== 1 || !error.stdout) throw error;
      const conflicts = error.stdout.split('\0').slice(1).filter(Boolean);
      return { status: 'conflicts', worktree, conflicts, targetBefore: parents[0] };
    }
    if (automatic !== git(real, ['rev-parse', 'HEAD^{tree}'])) refuse();
    if (parents[0] === targetBefore) return { status: 'checkout' };
  }
  // A concurrent push changed the target. This pristine checkout is now
  // obsolete and safe to recreate from the new tip.
  git(repo, ['worktree', 'remove', real]);
  return null;
}

function integrateOnce({
  repo,
  repositoryId,
  candidateRef,
  expectedSourceCommit = null,
  targetBranch,
  requireTargetAncestor = false,
  requireDisjointTargetChanges = false,
  verifyIntegration = null,
  preserveConflicts = false,
  conflictWorktree = null,
  resumeWorktreeRoot = null,
  keepTarget = [],
}) {
  assertSegment(repositoryId, 'repository id');
  assertSegment(targetBranch, 'test branch');
  const sourceCommit = resolveCandidateCommit({ repo, candidateRef });
  if (expectedSourceCommit !== null && sourceCommit !== expectedSourceCommit) {
    throw new Error(`[cc-nexs] candidate ref changed during test release for ${repositoryId}`);
  }
  const target = fetchBase(repo, targetBranch);
  const targetBefore = git(repo, ['rev-parse', target]);
  let recovered;
  if (resumeWorktreeRoot && conflictWorktree && existsSync(conflictWorktree)) {
    recovered = recoverIntegrationWorktree({
      repo, worktree: assertWithin(resumeWorktreeRoot, conflictWorktree), root: resumeWorktreeRoot, sourceCommit, targetBefore,
    });
    if (recovered?.status === 'conflicts') return { repository: repositoryId, sourceCommit, targetBranch, ...recovered };
  }
  if (requireTargetAncestor && !isAncestor(repo, targetBefore, sourceCommit)) {
    throw new Error(`[cc-nexs] BASE_CHANGED: candidate ${sourceCommit} does not contain current origin/${targetBranch} ${targetBefore}`);
  }
  if (isAncestor(repo, sourceCommit, targetBefore)) {
    return {
      repository: repositoryId,
      sourceCommit,
      targetBranch,
      targetBefore,
      integrationCommit: targetBefore,
      alreadyIntegrated: true,
    };
  }
  // A base that changed the candidate's own paths still takes the tested candidate when
  // the merge is clean; those paths join the merged-tree checks, and a conflict below
  // sends the task to BASE_CHANGED.
  let sensitive = [];
  let overlap = [];
  if (requireDisjointTargetChanges && !isAncestor(repo, targetBefore, sourceCommit)) {
    const changes = assessTargetChanges({ repo, sourceCommit, targetBefore });
    overlap = changes.overlap;
    sensitive = [...new Set([...changes.sensitive, ...changes.overlap])];
  }
  const tempRoot = conflictWorktree ? null : mkdtempSync(join(tmpdir(), `cc-nexs-test-release-${repositoryId}-`));
  const integrationWorktree = conflictWorktree || join(tempRoot, 'worktree');
  mkdirSync(dirname(integrationWorktree), { recursive: true });
  let registered = false;
  let keepWorktree = false;
  try {
    if (!recovered) git(repo, ['worktree', 'add', '--detach', integrationWorktree, target]);
    registered = true;
    const identity = resolveGitIdentity(repo);
    let autoResolved = null;
    try {
      // rerere replays a recorded resolution if the target advances and the merge is retried.
      git(integrationWorktree, [...(preserveConflicts ? ['-c', 'rerere.enabled=true', '-c', 'rerere.autoupdate=false'] : []), 'merge', '--no-ff', '--no-edit', sourceCommit], { env: gitIdentityEnv(identity) });
    } catch {
      const settled = preserveConflicts
        ? settleTestConflicts(integrationWorktree, keepTarget)
        : { conflicts: git(integrationWorktree, ['diff', '--name-only', '--diff-filter=U', '-z']).split('\0').filter(Boolean), replayed: [], kept: [] };
      const handled = settled.replayed.length + settled.kept.length;
      if (preserveConflicts && settled.conflicts.length === 0 && handled > 0) {
        git(integrationWorktree, ['-c', 'rerere.enabled=true', 'commit', '--no-edit'], { env: gitIdentityEnv(identity) });
        autoResolved = { replayed: settled.replayed, kept: settled.kept };
      } else if (preserveConflicts && settled.conflicts.length) {
        keepWorktree = true;
        return { repository: repositoryId, sourceCommit, targetBranch, targetBefore, status: 'conflicts', conflicts: settled.conflicts, worktree: integrationWorktree,
          ...(handled && { autoResolved: { replayed: settled.replayed, kept: settled.kept } }) };
      } else {
        try { git(integrationWorktree, ['merge', '--abort']); } catch {}
        throw new Error(`[cc-nexs] ${requireDisjointTargetChanges ? 'BASE_CHANGED: ' : ''}candidate ${candidateRef} conflicts with latest origin/${targetBranch}`);
      }
    }
    const integrationCommit = git(integrationWorktree, ['rev-parse', 'HEAD']);
    const integrationVerification = sensitive.length && verifyIntegration
      ? runIntegrationVerification({ verifyIntegration, repositoryId, sourceCommit, targetBefore, integrationCommit, worktree: integrationWorktree, sensitive })
      : null;
    try {
      git(integrationWorktree, ['push', 'origin', `${integrationCommit}:refs/heads/${targetBranch}`]);
    } catch (error) {
      const detail = error.stderr?.toString().trim() || error.message;
      const remote = fetchBase(repo, targetBranch);
      if (git(repo, ['rev-parse', remote]) !== targetBefore) {
        const moved = new Error(`[cc-nexs] origin/${targetBranch} advanced during integration; retry from the new remote tip: ${detail}`);
        moved.code = 'TARGET_MOVED';
        throw moved;
      }
      throw new Error(`[cc-nexs] PUSH_REJECTED: origin/${targetBranch} did not advance; check branch protection/permissions and configure release.base.driver for MR delivery: ${detail}`);
    }
    const remote = fetchBase(repo, targetBranch);
    const remoteCommit = git(repo, ['rev-parse', remote]);
    if (!isAncestor(repo, sourceCommit, remoteCommit) || !isAncestor(repo, integrationCommit, remoteCommit)) {
      throw new Error(`[cc-nexs] remote test integration proof failed for ${repositoryId}`);
    }
    return {
      repository: repositoryId,
      sourceCommit,
      targetBranch,
      targetBefore,
      integrationCommit,
      remoteCommit,
      alreadyIntegrated: false,
      integrationVerification,
      ...(autoResolved && { autoResolved }),
      ...(overlap.length && { overlapPaths: overlap }),
      ...(sensitive.length && !verifyIntegration && { unverifiedSensitivePaths: sensitive }),
    };
  } finally {
    if (registered && !keepWorktree) {
      try { git(repo, ['worktree', 'remove', '--force', integrationWorktree]); } catch {}
      try { git(repo, ['worktree', 'prune']); } catch {}
    }
    if (tempRoot && !keepWorktree) rmSync(tempRoot, { recursive: true, force: true });
  }
}

function runIntegrationVerification({ verifyIntegration, repositoryId, sourceCommit, targetBefore, integrationCommit, worktree, sensitive }) {
  const verification = verifyIntegration({ repository: repositoryId, sourceCommit, targetBefore, integrationCommit, worktree, sensitivePaths: sensitive });
  if (verification?.status !== 'passed'
    || verification.integrationCommit !== integrationCommit
    || typeof verification.proof !== 'string' || !verification.proof.trim()) {
    throw new Error('[cc-nexs] BASE_CHANGED: integration checks did not prove the exact merged candidate; sync and re-verify');
  }
  if (git(worktree, ['rev-parse', 'HEAD']) !== integrationCommit || git(worktree, ['status', '--porcelain'])) {
    throw new Error('[cc-nexs] integration verifier modified the merged candidate');
  }
  return { ...verification, integrationTree: git(worktree, ['rev-parse', 'HEAD^{tree}']) };
}

// Checks a merge of the candidate onto targetBefore in a throwaway worktree. The
// merge commit never leaves this machine; the merge request merges the candidate
// itself, and the proof is bound to the verified tree.
function verifyMergedTree({ repo, repositoryId, sourceCommit, targetBefore, sensitive, verifyIntegration }) {
  const tempRoot = mkdtempSync(join(tmpdir(), `cc-nexs-base-check-${repositoryId}-`));
  const worktree = join(tempRoot, 'worktree');
  let registered = false;
  try {
    git(repo, ['worktree', 'add', '--detach', worktree, targetBefore]);
    registered = true;
    try {
      git(worktree, ['merge', '--no-ff', '--no-edit', sourceCommit], { env: gitIdentityEnv(resolveGitIdentity(repo)) });
    } catch {
      try { git(worktree, ['merge', '--abort']); } catch {}
      throw new Error(`[cc-nexs] BASE_CHANGED: candidate ${sourceCommit} conflicts with origin target ${targetBefore}`);
    }
    const integrationCommit = git(worktree, ['rev-parse', 'HEAD']);
    return runIntegrationVerification({ verifyIntegration, repositoryId, sourceCommit, targetBefore, integrationCommit, worktree, sensitive });
  } finally {
    if (registered) {
      try { git(repo, ['worktree', 'remove', '--force', worktree]); } catch {}
      try { git(repo, ['worktree', 'prune']); } catch {}
    }
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

// Proves the target merged the approved candidate itself: either the candidate
// is on the target's first-parent chain (fast-forward) or a first-parent commit
// has it as a direct parent (merge commit). A target that contains the candidate
// only through other commits merged something beyond what was approved.
export function proveCandidateMerge({ repo, remoteCommit, sourceCommit }) {
  if (remoteCommit === sourceCommit) return { mergeCommit: sourceCommit, relation: 'fast-forward' };
  const lines = git(repo, ['rev-list', '--first-parent', '--parents', remoteCommit, '--not', sourceCommit]).split('\n').filter(Boolean).reverse();
  for (const line of lines) {
    const [commit, firstParent, ...otherParents] = line.split(' ');
    if (firstParent === sourceCommit) return { mergeCommit: sourceCommit, relation: 'fast-forward' };
    if (otherParents.includes(sourceCommit)) return { mergeCommit: commit, relation: 'merge' };
  }
  throw new Error(`[cc-nexs] MR_SOURCE_DRIFT: ${remoteCommit} contains approved candidate ${sourceCommit} only through other commits; the merged source was not the approved candidate`);
}

// Protected-base delivery: the merge request's source is the assigned feature
// branch at the exact approved candidate, so the reviewed head is the tested
// commit. The server creates the merge commit; nothing synthetic is pushed.
export function promoteCandidateViaMergeRequest({
  repo,
  repositoryId,
  branch,
  candidateRef,
  expectedSourceCommit = null,
  targetBranch,
  mergeRequest,
  verifyIntegration = null,
  checkSensitive = true,
}) {
  assertSegment(repositoryId, 'repository id');
  assertSegment(targetBranch, 'base branch');
  assertBranchName(branch);
  if (typeof mergeRequest !== 'function') throw new Error('[cc-nexs] merge request driver is required');
  const sourceCommit = resolveCandidateCommit({ repo, candidateRef });
  if (expectedSourceCommit !== null && sourceCommit !== expectedSourceCommit) {
    throw new Error(`[cc-nexs] candidate ref changed during base release for ${repositoryId}`);
  }
  const targetBefore = git(repo, ['rev-parse', fetchBase(repo, targetBranch)]);
  const base = { repository: repositoryId, sourceCommit, sourceBranch: branch, targetBranch, targetBefore };
  if (isAncestor(repo, sourceCommit, targetBefore)) {
    return { ...base, ...proveCandidateMerge({ repo, remoteCommit: targetBefore, sourceCommit }), remoteCommit: targetBefore, pending: false, integrationVerification: null };
  }
  let integrationVerification = null;
  let unverifiedSensitivePaths = [];
  let overlapPaths = [];
  if (!isAncestor(repo, targetBefore, sourceCommit)) {
    const changes = assessTargetChanges({ repo, sourceCommit, targetBefore, checkSensitive });
    if (changes.overlap.length && !mergesCleanly(repo, sourceCommit, targetBefore)) throw overlapError(targetBranch);
    overlapPaths = changes.overlap;
    const checked = [...new Set([...changes.sensitive, ...changes.overlap])];
    if (checked.length && verifyIntegration) {
      integrationVerification = verifyMergedTree({ repo, repositoryId, sourceCommit, targetBefore, sensitive: checked, verifyIntegration });
    } else {
      unverifiedSensitivePaths = checked;
    }
  }
  // The driver pushes the candidate to the branch itself: GitLab ignores
  // merge_request.* push options when the pushed ref does not change.
  const receipt = mergeRequest({ repository: repositoryId, sourceBranch: branch, sourceCommit, targetBranch, targetBefore });
  if (!receipt || !['pending', 'merged'].includes(receipt.status) || typeof receipt.url !== 'string' || !/^https?:\/\//.test(receipt.url)) {
    throw new Error('[cc-nexs] invalid MR receipt');
  }
  const remoteCommit = git(repo, ['rev-parse', fetchBase(repo, targetBranch)]);
  if (isAncestor(repo, sourceCommit, remoteCommit)) {
    return { ...base, ...proveCandidateMerge({ repo, remoteCommit, sourceCommit }), remoteCommit, pending: false, mergeRequest: { ...receipt, status: 'merged' }, integrationVerification, ...(overlapPaths.length && { overlapPaths }), ...(unverifiedSensitivePaths.length && { unverifiedSensitivePaths }) };
  }
  if (receipt.status === 'merged') throw new Error('[cc-nexs] MR receipt has no remote ancestry proof');
  const pushed = git(repo, ['ls-remote', '--heads', 'origin', `refs/heads/${branch}`]).split(/\s+/)[0] || '';
  if (pushed !== sourceCommit) {
    throw new Error(`[cc-nexs] MR_SOURCE_DRIFT: origin/${branch} is ${pushed || 'absent'}, expected approved candidate ${sourceCommit}; the driver must push exactly the candidate`);
  }
  return { ...base, remoteCommit, pending: true, mergeRequest: receipt, integrationVerification, ...(overlapPaths.length && { overlapPaths }), ...(unverifiedSensitivePaths.length && { unverifiedSensitivePaths }) };
}

// Read-only check that a tested candidate can still be released unchanged. It
// runs before Gateway B is requested so a changed base is synchronized before
// anyone is asked to approve a candidate that would be rejected.
export function checkBaseReadiness({ repo, repositoryId, sourceCommit, targetBranch }) {
  assertSegment(repositoryId, 'repository id');
  const targetBefore = git(repo, ['rev-parse', fetchBase(repo, targetBranch)]);
  const result = { repository: repositoryId, targetBranch, targetBefore, sourceCommit };
  if (isAncestor(repo, sourceCommit, targetBefore)) return { ...result, status: 'merged' };
  if (isAncestor(repo, targetBefore, sourceCommit)) return { ...result, status: 'ready', sensitive: [] };
  const changes = assessTargetChanges({ repo, sourceCommit, targetBefore });
  if (changes.overlap.length && !mergesCleanly(repo, sourceCommit, targetBefore)) {
    return { ...result, status: 'base_changed', reason: overlapError(targetBranch).message, overlap: changes.overlap };
  }
  return { ...result, status: 'ready', sensitive: changes.sensitive, ...(changes.overlap.length && { overlap: changes.overlap }) };
}

// Commits on a Test target that are neither in the base, this candidate, nor this
// task's own integrations: other tasks deployed there too. Test branches are shared
// overlays, so this is recorded for the acceptance evidence, never a refusal; the
// deployed revision only has to contain this task's integration.
export function targetForeignCommits({ repo, targetBranch, baseBranch, sourceCommit, ownCommits = [] }) {
  const target = fetchBase(repo, targetBranch);
  const base = fetchBase(repo, baseBranch);
  const known = ownCommits.filter((commit) => typeof commit === 'string' && /^[0-9a-f]{40}$/.test(commit)
    && (() => { try { git(repo, ['cat-file', '-e', `${commit}^{commit}`]); return true; } catch { return false; } })());
  const foreign = git(repo, ['rev-list', '--no-merges', target, `^${base}`, `^${sourceCommit}`, ...known.map((commit) => `^${commit}`)]).split('\n').filter(Boolean);
  return { targetBranch, foreign };
}

// How a head relates to a base: contained by ancestry, every commit present as
// an equivalent patch (cherry-picked or ported), or still carrying work. Squash
// merges and partial ports land in the last two; only a person can tell which
// unmatched commits are superseded, so nothing here deletes anything.
export function classifyMergedWork({ repo, head, baseBranch, fetch = true }) {
  const base = fetch ? fetchBase(repo, baseBranch) : `refs/remotes/origin/${assertSegment(baseBranch, 'base branch')}`;
  if (!refExists(repo, base)) return { status: 'unknown', reason: `origin/${baseBranch} is not available` };
  if (isAncestor(repo, head, base)) return { status: 'merged', relation: 'ancestor' };
  const lines = git(repo, ['cherry', base, head]).split('\n').filter(Boolean);
  const missing = lines.filter((line) => line.startsWith('+')).map((line) => line.slice(2));
  if (lines.length && !missing.length) return { status: 'merged', relation: 'patch-equivalent', commits: lines.length };
  return { status: 'unmerged', commits: lines.length, equivalent: lines.length - missing.length, missing };
}

export function resolveTestIntegrationConflict({ repo, worktree, targetBranch, sourceCommit, targetBefore, progress, repositoryId }) {
  assertSegment(targetBranch, 'test branch');
  const commonDir = path => realpathSync(git(path, ['rev-parse', '--path-format=absolute', '--git-common-dir']));
  if (commonDir(repo) !== commonDir(worktree)) throw new Error('[cc-nexs] conflict worktree belongs to another repository');
  let mergeHead = null;
  try { mergeHead = git(worktree, ['rev-parse', '--verify', 'MERGE_HEAD']); } catch {}
  if (mergeHead) {
    if (mergeHead !== sourceCommit || git(worktree, ['rev-parse', 'HEAD']) !== targetBefore) throw new Error('[cc-nexs] test merge no longer matches recorded source and target');
    const unresolved = git(worktree, ['diff', '--name-only', '--diff-filter=U', '-z']).split('\0').filter(Boolean);
    if (unresolved.length) throw new Error(`[cc-nexs] unresolved test integration files remain: ${unresolved.join(', ')}`);
    const extra = changesOutsideConflicts(repo, targetBefore, sourceCommit, git(worktree, ['write-tree']));
    assertTestResolutionPaths(progress, repositoryId, extra);
    const identity = resolveGitIdentity(repo);
    git(worktree, ['-c', 'rerere.enabled=true', 'commit', '--no-edit'], { env: gitIdentityEnv(identity) });
  }
  const integrationCommit = git(worktree, ['rev-parse', 'HEAD']);
  const parents = git(worktree, ['show', '-s', '--format=%P', 'HEAD']).split(' ');
  if (parents.length !== 2 || parents[0] !== targetBefore || parents[1] !== sourceCommit) throw new Error('[cc-nexs] resolved test integration must preserve both recorded parents');
  if (git(worktree, ['status', '--porcelain'])) throw new Error('[cc-nexs] conflict worktree must be clean before push');
  // A resumed resolution may already have been committed outside this command.
  assertTestResolutionPaths(progress, repositoryId, changesOutsideConflicts(repo, targetBefore, sourceCommit, integrationCommit));
  try {
    git(worktree, ['push', 'origin', `${integrationCommit}:refs/heads/${targetBranch}`]);
  } catch (error) {
    const detail = error.stderr?.toString().trim() || error.message;
    if (git(repo, ['rev-parse', fetchBase(repo, targetBranch)]) !== targetBefore) {
      const advanced = new Error(`[cc-nexs] TARGET_ADVANCED: origin/${targetBranch} moved during conflict resolution; the resolution is recorded for the next integration: ${detail}`);
      advanced.code = 'TARGET_ADVANCED';
      throw advanced;
    }
    throw error;
  }
  const remote = fetchBase(repo, targetBranch);
  const remoteCommit = git(repo, ['rev-parse', remote]);
  if (!isAncestor(repo, integrationCommit, remoteCommit)) throw new Error('[cc-nexs] resolved test integration remote proof failed');
  return { integrationCommit, remoteCommit, targetBranch };
}

function isAncestor(repo, ancestor, descendant) {
  try { git(repo, ['merge-base', '--is-ancestor', ancestor, descendant]); return true; } catch { return false; }
}

// Removes a preserved test-conflict worktree that no active attempt still needs.
export function removeIntegrationWorktree({ repo, worktree, root }) {
  assertWithin(root, worktree);
  if (existsSync(worktree)) {
    try { git(repo, ['worktree', 'remove', '--force', worktree]); } catch {}
    rmSync(worktree, { recursive: true, force: true });
  }
  try { git(repo, ['worktree', 'prune']); } catch {}
}

export function cleanupMergedWorktree({ repo, worktree, branch, baseBranch, candidateRef = null, deleteRemote = false }) {
  if (!existsSync(worktree) && !refExists(repo, `refs/heads/${branch}`)) {
    // base release already removed the worktree; finalize still owns the merged candidate ref.
    if (candidateRef && refExists(repo, candidateRef)) {
      if (!isAncestor(repo, candidateRef, fetchBase(repo, baseBranch))) throw new Error(`[cc-nexs] candidate ref is not merged into ${baseBranch}`);
      git(repo, ['update-ref', '-d', candidateRef]);
    }
    return { removed: worktree, branchDeleted: branch, alreadyClean: true };
  }
  const realWorktree = realpathSync(worktree);
  const registered = git(repo, ['worktree', 'list', '--porcelain']);
  if (!isWorktreeRegistered(registered, realWorktree)) throw new Error('[cc-nexs] refusing cleanup of unregistered worktree');
  if (git(worktree, ['status', '--porcelain'])) throw new Error('[cc-nexs] refusing cleanup of dirty worktree');
  const base = fetchBase(repo, baseBranch);
  try { git(repo, ['merge-base', '--is-ancestor', `refs/heads/${branch}`, base]); }
  catch { throw new Error(`[cc-nexs] branch is not merged into ${baseBranch}`); }
  let remoteBranchDeleted = false;
  if (deleteRemote && remoteBranchExists(repo, branch)) {
    git(repo, ['fetch', 'origin',
      `+refs/heads/${baseBranch}:refs/remotes/origin/${baseBranch}`,
      `+refs/heads/${branch}:refs/remotes/origin/${branch}`]);
    try { git(repo, ['merge-base', '--is-ancestor', `refs/remotes/origin/${branch}`, `refs/remotes/origin/${baseBranch}`]); }
    catch { throw new Error(`[cc-nexs] remote branch is not merged into origin/${baseBranch}`); }
    git(repo, ['push', 'origin', '--delete', branch]);
    remoteBranchDeleted = true;
  }
  git(repo, ['worktree', 'remove', worktree]);
  // The primary checkout may be on test/develop. `branch -d` compares against
  // that checkout and can reject a branch already proven merged into origin/base.
  // The fresh remote ancestry proof above is authoritative, so force-delete the
  // local ref after removing its worktree.
  git(repo, ['branch', '-D', branch]);
  if (candidateRef && refExists(repo, candidateRef)) git(repo, ['update-ref', '-d', candidateRef]);
  git(repo, ['worktree', 'prune']);
  return { removed: worktree, branchDeleted: branch, remoteBranchDeleted };
}

// This entry point is reserved for an explicitly authorized release merge.
// A release is complete only after both local and remote feature refs are gone;
// callers that merely want local cleanup must use cleanupMergedWorktree().
export function finalizeMergedWorktree(args) {
  return cleanupMergedWorktree({ ...args, deleteRemote: args.keepRemote !== true });
}
