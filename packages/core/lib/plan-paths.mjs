import { candidateDiff, implementationPathAllowed, regularFileEntry } from './git-paths.mjs';
import { isSensitivePlanPath, planTasks } from './plan-contract.mjs';

function qualified(path, repositories) {
  const value = String(path).trim().replaceAll('\\', '/').replace(/^\.\//, '');
  const prefix = /^([\w.-]+)([:/])(.+)$/.exec(value);
  const explicit = prefix && (prefix[2] === ':' || repositories.includes(prefix[1]));
  const repository = explicit ? prefix[1] : null;
  const relative = explicit ? prefix[3] : value;
  if (!relative || ['-', 'pending'].includes(relative) || relative.startsWith('/') || relative.includes(':')
      || relative.split('/').includes('..') || (repository && !repositories.includes(repository))) {
    throw new Error(`[cc-nexs] path must stay inside the repository assigned to its task: ${path}`);
  }
  return { repository, relative };
}

export function taskPaths(scope, repositories, { strict = false } = {}) {
  const tasks = planTasks(scope);
  // Older bound plans may predate both repository and path columns.
  if (!strict && tasks.every(task => !task.paths.length && !task.repositories.length)) return null;
  const paths = new Map(repositories.map(id => [id, []]));
  for (const task of tasks) {
    if (!task.paths.length || !task.repositories.length || task.repositories.some(id => !paths.has(id))) {
      throw new Error(`[cc-nexs] ${task.task} requires assigned code repositories and allowed paths in the approved task table`);
    }
    for (const path of task.paths) {
      const { repository, relative } = qualified(path, task.repositories);
      for (const id of repository ? [repository] : task.repositories) paths.get(id).push(relative);
    }
  }
  return paths;
}

export function currentAmendments(progress) {
  const binding = progress.gates?.plan?.binding?.combined_sha256;
  return (progress.plan_amendments?.items || []).filter(item => !item.superseded_at && (!item.plan_sha256 || item.plan_sha256 === binding));
}

export function unresolvedAmendment(progress) {
  return currentAmendments(progress).find(item => item.status !== 'active');
}

export function assertAmendmentsResolved(progress) {
  const pending = unresolvedAmendment(progress);
  if (pending) {
    const action = pending.status === 'blocked' ? 'request-release-changes --type scope' : 'record-amendment-review';
    throw new Error(`[cc-nexs] plan amendment ${pending.id} is ${pending.status}; use ${action}`);
  }
}

export function amendmentPaths(paths, repositories) {
  return paths.map(path => {
    const entry = qualified(path, repositories);
    if (!entry.repository && repositories.length > 1) {
      throw new Error(`[cc-nexs] name the repository for the amendment path with --path <repo>:${path}`);
    }
    return entry;
  });
}

function extensionAllows(progress, id, path, target) {
  const repositories = Object.keys(progress.gates.plan.binding.test_delivery || {});
  return currentAmendments(progress).some(item => item.status === 'active' && item.target === target
    && (item.review === 'independent' || !isSensitivePlanPath(path))
    && amendmentPaths(item.paths, repositories).some(({ repository, relative }) =>
      (!repository || repository === id) && implementationPathAllowed(path, [relative])));
}

export function assertTestResolutionPaths(progress, id, extra) {
  if (!extra.length) return;
  const outside = extra.filter(path => progress?.mode !== 'lean' || !extensionAllows(progress, id, path, 'test-integration'));
  if (outside.length) throw new Error(`[cc-nexs] ${id} changes outside the recorded test conflicts require a test-integration amendment: ${outside.join(', ')}`);
}

const TEST_PATH = /(^|\/)(?:tests?|__tests__|fixtures?|__fixtures__|snapshots?|__snapshots__|specs?)(\/|$)|\.(?:spec|test)\.[^/]+$|\.snap$|_test\.[^/]+$/i;

// Compare the full candidate tree with its assigned base. Looking only at
// --path would miss directory contents, deletions and earlier commits.
export function assertLeanPaths(progress, scope, id, repo, tree, { base, compileOnly = [] } = {}) {
  if (progress.mode !== 'lean') return;
  assertAmendmentsResolved(progress);
  const binding = progress.gates.plan.binding;
  const tasks = taskPaths(scope, Object.keys(binding.test_delivery || {}));
  if (!tasks) return;
  const assignment = progress.repositories[id];
  const candidate = assignment.candidate;
  const from = base || candidate?.paths_base || assignment.base_commit;
  if (!from || !tasks.has(id)) throw new Error(`[cc-nexs] missing approved candidate base or repository for ${id}`);
  const { paths } = candidateDiff(repo, from, tree);
  const declared = new Set(compileOnly);
  const callers = {};
  const outside = paths.filter(path => {
    const sensitive = isSensitivePlanPath(path);
    if (declared.has(path) || candidate?.compile_only?.[path]) {
      const original = regularFileEntry(repo, from, path);
      const current = regularFileEntry(repo, tree, path);
      if (original && current && original.slice(0, 6) === current.slice(0, 6) && !sensitive
          && (declared.has(path) || candidate.compile_only[path] === current)) {
        callers[path] = current;
        return false;
      }
    }
    return !implementationPathAllowed(path, tasks.get(id)) && !extensionAllows(progress, id, path, 'feature')
      && (sensitive || !TEST_PATH.test(path));
  });
  if (outside.length) throw new Error(`[cc-nexs] ${id} paths outside approved scope: ${outside.join(', ')}; use amend-plan for the same AC`);
  if (compileOnly.some(path => !Object.hasOwn(callers, path))) {
    throw new Error('[cc-nexs] --compile-only requires a modified existing non-sensitive caller');
  }
  return callers;
}
