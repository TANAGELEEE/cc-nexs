// Project verification guides.
//
// A guide (how to launch, check, drive, capture evidence from, and clean up the real
// app) and a feature map are looked up in this order, and the first one found wins:
//
//   1. candidate: the code repository's `.cc-nexs/verify/` in the exact candidate commit;
//   2. docs: the workspace docs repository's `.cc-nexs/verify/<repository-id>/`, read from
//      its committed base branch (`origin/<base>`, else `<base>`);
//   3. workspace: `<workspace>/.cc-nexs/verify/<repository-id>/`, local and unversioned.
//
// `/cc-nexs:verify-skill` writes them.

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { findWorkspaceRoot, loadCandidateConfig, resolveCandidateContext } from './candidate-context.mjs';
import { resolveFeatureProgress } from './approval-command.mjs';
import { loadWorkspaceConfig } from './config-loader.mjs';
import { readProgressV2 } from './progress-v2.mjs';

export const VERIFY_GUIDE = '.cc-nexs/verify/README.md';
const FEATURES_DIR = '.cc-nexs/verify/features/';

function git(repo, args) {
  try {
    return execFileSync('git', ['-C', repo, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
}

function gitLines(repo, args) {
  const output = git(repo, args);
  return output === null ? null : output.split('\n').filter(Boolean);
}

function quote(value) {
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replace(/'/g, `'\\''`)}'`;
}

function featureNames(names) {
  return names.filter((name) => name.endsWith('.md') && name !== 'README.md').map((name) => name.replace(/\.md$/, '')).sort();
}

function readCommittedGuide(repo, commit, guidePath, featuresDir) {
  const guide = gitLines(repo, ['ls-tree', '--name-only', commit, guidePath]);
  if (!guide?.length) return null;
  const features = featureNames((gitLines(repo, ['ls-tree', '--name-only', commit, featuresDir]) || [])
    .map((path) => path.slice(featuresDir.length)));
  return { guide: guidePath, features };
}

export function readVerifyGuide(repo, commit) {
  return readCommittedGuide(repo, commit, VERIFY_GUIDE, FEATURES_DIR) || { guide: null, features: [] };
}

export function readDocsVerifyGuide(docsRepo, baseBranch, repositoryId) {
  const guidePath = `.cc-nexs/verify/${repositoryId}/README.md`;
  for (const ref of [`origin/${baseBranch}`, baseBranch]) {
    const commit = git(docsRepo, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])?.trim();
    if (!commit) continue;
    const found = readCommittedGuide(docsRepo, commit, guidePath, `.cc-nexs/verify/${repositoryId}/features/`);
    return found ? { ref, commit, guide: guidePath, features: found.features } : null;
  }
  return null;
}

export function workspaceVerifyDir(workspaceRoot, repositoryId) {
  return join(workspaceRoot, '.cc-nexs', 'verify', repositoryId);
}

export function readWorkspaceVerifyGuide(workspaceRoot, repositoryId) {
  const dir = workspaceVerifyDir(workspaceRoot, repositoryId);
  const guide = join(dir, 'README.md');
  if (!existsSync(guide)) return { path: null, features: [] };
  let names = [];
  try { names = readdirSync(join(dir, 'features')); } catch { names = []; }
  return { path: guide, features: featureNames(names) };
}

function docsRepository(workspace) {
  return workspace.repositories.find((repository) => repository.id === workspace.docs_repository)
    || workspace.repositories.find((repository) => repository.docs === true)
    || null;
}

export function candidateVerifyGuides({ cwd = process.cwd(), featureId, progressPath = null } = {}) {
  const context = resolveCandidateContext({ cwd, featureId, progressPath });
  const docs = docsRepository(context.workspace);
  return {
    kind: 'verify-guides',
    feature: context.progress.feature,
    repositories: context.repositories.map((item) => guideLocation(item, docs, context.workspaceRoot)),
  };
}

function guideLocation(item, docs, workspaceRoot) {
  const base = { id: item.id, commit: item.sourceCommit };
  const worktree = item.assignment.worktree ? resolve(workspaceRoot, item.assignment.worktree) : item.repository.absolute_path;
  const candidate = item.sourceCommit && readVerifyGuide(item.repository.absolute_path, item.sourceCommit);
  if (candidate?.guide) {
    const path = join(worktree, candidate.guide);
    return { ...base, source: 'candidate', path, read: `git -C ${quote(item.repository.absolute_path)} show ${item.sourceCommit}:${candidate.guide}`, features: candidate.features };
  }
  const fromDocs = docs ? readDocsVerifyGuide(docs.absolute_path, docs.base_branch, item.id) : null;
  if (fromDocs) {
    return { ...base, source: 'docs', path: join(docs.absolute_path, fromDocs.guide), read: `git -C ${quote(docs.absolute_path)} show ${fromDocs.commit}:${fromDocs.guide}`, features: fromDocs.features };
  }
  const workspace = readWorkspaceVerifyGuide(workspaceRoot, item.id);
  return { ...base, source: workspace.path ? 'workspace' : null, path: workspace.path, read: workspace.path ? `cat ${quote(workspace.path)}` : null, features: workspace.features };
}

// Planning is a read-only inventory. No fetch, credential lookup, browser probe,
// branch switch or deployment. The release controller rechecks the actual refs.
function cachedCommit(repo, branch) {
  if (!branch) return null;
  for (const namespace of ['refs/remotes/origin', 'refs/heads']) {
    const commit = git(repo, ['rev-parse', '--verify', '--quiet', `${namespace}/${branch}^{commit}`])?.trim();
    if (commit) return commit;
  }
  return null;
}

export function planningEnvironment({ cwd = process.cwd(), featureId, progressPath = null } = {}) {
  if (!featureId) throw new Error('[cc-nexs] environment requires a feature id');
  const progressFile = resolveFeatureProgress({ cwd, featureId, progressPath });
  const root = findWorkspaceRoot(cwd, progressFile);
  const progress = readProgressV2(progressFile);
  const workspace = loadWorkspaceConfig({ projectRoot: root });
  const config = loadCandidateConfig(root);
  const docs = docsRepository(workspace);
  const test = config.mergedRelease?.test || {};
  const target = progress.delivery?.test?.target;
  const hosts = target?.allowed_hosts ?? test.allowed_hosts;
  const assigned = workspace.repositories.filter(repo => !repo.docs && repo.id !== docs?.id && progress.repositories[repo.id]);
  return {
    kind: 'environment', feature: progress.feature,
    ...(assigned.length === 0 && { available_repositories: workspace.repositories.filter(repo => !repo.docs && repo.id !== docs?.id).map(repo => repo.id) }),
    environment: target?.environment || test.environment || 'test',
    allowed_hosts: Array.isArray(hosts) ? hosts.filter(host => typeof host === 'string' && /^[a-z0-9.-]+$/i.test(host)) : [],
    local_driver: Boolean(config.mergedWorkflow?.local_verify?.driver),
    release_driver: Boolean(test.driver),
    test_account: test.credential_ref ? 'configured (unverified)' : 'reuse signed-in session if available',
    repositories: assigned.map(repository => {
      const { id, absolute_path: repo } = repository;
      const assignment = progress.repositories[id];
      const base = /^[a-f0-9]{40,64}$/.test(assignment.base_commit)
        ? assignment.base_commit : cachedCommit(repo, repository.base_branch);
      const branch = target?.branches?.[id] ?? repository.test_branch;
      const testHead = cachedCommit(repo, branch);
      const behind = base && testHead
        ? git(repo, ['rev-list', '--count', `${testHead}..${base}`])?.trim() : null;
      const delivery = progress.gates?.plan?.binding?.test_delivery?.[id];
      const guide = guideLocation({ id, sourceCommit: base, assignment, repository }, docs, root);
      return {
        id, delivery: delivery || (progress.mode === 'hotfix' ? 'deploy' : 'unbound'), base_branch: repository.base_branch,
        worktree: assignment.worktree, base_commit: base,
        test_branch: delivery === 'local' ? null : branch,
        cached_base_commits_missing_from_test: delivery !== 'local' && behind ? Number(behind) : null,
        configured_checks: ['lint_cmd', 'test_cmd', 'build_cmd'].filter(key => repository[key] || config.mergedStack?.[key]),
        guide: guide.read ? { source: guide.source === 'candidate' ? 'base' : guide.source, read: guide.read, features: guide.features } : null,
      };
    }),
  };
}
