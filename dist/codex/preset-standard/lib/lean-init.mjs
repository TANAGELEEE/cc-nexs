import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

import { findWorkspaceRoot, loadCandidateConfig } from './candidate-context.mjs';
import { loadWorkspaceConfig } from './config-loader.mjs';
import { fillTaskTemplate, taskTemplates } from './task-templates.mjs';
import { publishDocsReservation } from './docs-reservation.mjs';
import { cleanupMergedWorktree, createWorkspaceWorktrees, isWorktreeRegistered } from './git-custodian.mjs';
import { normalizeRiskTier } from './model-routing.mjs';
import { transitionMarkdown } from './progress-io.mjs';
import { createProgressV2, readProgressV2, recordRepositoryAssignments, writeProgressV2 } from './progress-v2.mjs';

function templates(config) {
  const read = taskTemplates(config, 'lean');
  return {
    requirements: read('requirements.md'),
    plan: read('plan.md'),
    progress: read('progress.md'),
    config: JSON.parse(read('config.json')),
  };
}

function inside(root, path) {
  const rel = relative(root, path);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep);
}

function assertSafePath(root, path) {
  if (!inside(root, path)) throw new Error('[cc-nexs] initialization path escapes workspace');
  for (let dir = path; dir !== root; dir = dirname(dir)) {
    if (lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('[cc-nexs] refusing initialization through a symbolic link: ' + dir);
  }
}

function resume({ workspace, docs, worktree, result, riskTier, autoPlan }) {
  const dir = dirname(result.progressFile);
  for (const name of ['progress.json', 'progress.md', 'config.json', 'requirements.md', 'plan.md']) {
    if (!lstatSync(join(dir, name), { throwIfNoEntry: false })?.isFile()) {
      throw new Error('[cc-nexs] incomplete Lean initialization; inspect ' + join(dir, name));
    }
  }
  const progress = readProgressV2(result.progressFile);
  const assignment = progress.repositories[docs.id];
  const git = (...args) => execFileSync('git', ['-C', docs.absolute_path, ...args], { encoding: 'utf8' }).trim();
  if (progress.mode !== 'lean' || progress.feature.id !== result.feature.id || progress.feature.slug !== result.feature.slug
    || !assignment?.worktree || resolve(workspace.projectRoot, assignment.worktree) !== worktree
    || !isWorktreeRegistered(git('worktree', 'list', '--porcelain'), worktree)
    || assignment.branch !== 'feature/' + result.feature.id + '-' + result.feature.slug
    || git('-C', worktree, 'branch', '--show-current') !== assignment.branch) {
    throw new Error('[cc-nexs] existing task does not match the reserved Lean worktree and branch');
  }
  const config = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'));
  if ((autoPlan && !config.auto_plan) || (riskTier !== 'auto' && config.risk_tier !== riskTier)) {
    throw new Error('[cc-nexs] resume cannot change existing risk or auto-plan authorization');
  }
  return progress;
}

// Publish progress.json last. Keep the remote reservation and both its tracked
// files untouched so a retry reuses the number and finalize-docs sees no strays.
export function initializeLean({
  cwd = process.cwd(), slug, description, featureId = null, repositoryIds = [], riskTier = 'auto', autoPlan = false,
} = {}) {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug || '')) throw new Error('[cc-nexs] Lean slug must be lowercase kebab-case');
  if (typeof description !== 'string' || !description.trim()) throw new Error('[cc-nexs] Lean description is required');
  if (featureId !== null && (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(featureId) || String(featureId).includes('..'))) throw new Error('[cc-nexs] invalid feature id');
  if (typeof autoPlan !== 'boolean' || !riskTier) throw new Error('[cc-nexs] invalid Lean initialization options');
  riskTier = normalizeRiskTier(riskTier);
  const root = findWorkspaceRoot(cwd);
  const workspace = loadWorkspaceConfig({ projectRoot: root });
  const docs = workspace.repositories.find(repo => repo.id === workspace.docs_repository);
  if (!docs) throw new Error('[cc-nexs] Lean requires a configured docs repository');
  if (inside(workspace.worktree_root, resolve(cwd))) throw new Error('[cc-nexs] run init-lean from the workspace, outside task worktrees');
  assertSafePath(root, join(workspace.worktree_root, '.reservations'));
  assertSafePath(root, join(root, '.cc-nexs', 'reservations'));
  const selected = [...new Set([docs.id, ...repositoryIds])];
  const unknown = selected.filter(id => !workspace.repositories.some(repo => repo.id === id));
  if (unknown.length) throw new Error('[cc-nexs] unknown repositories: ' + unknown.join(', '));
  const config = loadCandidateConfig(root);
  const template = templates(config);
  const reservation = publishDocsReservation(workspace, { featureId, featureSlug: slug, description });
  const id = reservation.featureId;
  const featureRoot = join(workspace.worktree_root, id + '-' + slug);
  const worktree = join(featureRoot, docs.id);
  const dir = join(worktree, 'doc', id + '.' + slug);
  assertSafePath(root, dir);
  const progressFile = join(dir, 'progress.json');
  const result = {
    kind: 'lean-init', feature: { id, slug }, progressFile, document: join(dir, 'requirements.md'),
    resumed: existsSync(progressFile), reservation, assignments: [],
  };
  const previous = result.resumed ? resume({ workspace, docs, worktree, result, riskTier, autoPlan }) : null;
  const missing = selected.filter(repo => !previous?.repositories[repo]?.worktree);
  if (!missing.length) return result;
  if (previous && (previous.gates.plan.approved || !['INIT', 'PLANNING'].includes(previous.state))) {
    throw new Error('[cc-nexs] repository assignments can only be expanded before plan review');
  }
  for (const repo of missing) assertSafePath(root, join(featureRoot, repo));
  const written = new Map();
  const temp = mkdtempSync(join(root, '.cc-nexs', 'lean-init-'));
  try {
    result.assignments = createWorkspaceWorktrees(workspace, {
      featureId: id, featureSlug: slug, repositoryIds: missing, recoverExisting: reservation.alreadyReserved,
    });
    if (previous) {
      recordRepositoryAssignments(progressFile, result.assignments, { workspaceRoot: root, expectedRevision: previous.revision });
      return result;
    }
    assertSafePath(root, dir);
    const marker = join(dir, '.cc-nexs-reservation.json');
    if (!lstatSync(marker, { throwIfNoEntry: false })?.isFile()) throw new Error('[cc-nexs] missing docs reservation in assigned worktree');
    const seat = JSON.parse(readFileSync(marker, 'utf8'));
    if (seat.feature_id !== id || seat.feature_slug !== slug || seat.status !== 'RESERVED') throw new Error('[cc-nexs] docs reservation mismatch');
    const prepared = join(temp, 'progress.json');
    writeProgressV2(prepared, createProgressV2({ featureId: id, featureSlug: slug, preset: config.preset?.name || 'preset-standard' }));
    recordRepositoryAssignments(prepared, result.assignments, { workspaceRoot: root });
    const fill = text => fillTaskTemplate(text, id, slug);
    const markdown = join(temp, 'progress.md');
    writeFileSync(markdown, fill(template.progress));
    transitionMarkdown(markdown, { from: '(init)', to: 'INIT', reason: 'init-lean' });
    const settings = { ...template.config, config_version: 2, mode: 'lean', risk_tier: riskTier };
    if (autoPlan) settings.auto_plan = true;
    else delete settings.auto_plan;
    const write = (name, body) => {
      const path = join(dir, name);
      writeFileSync(path, body, { flag: 'wx', mode: 0o600 });
      written.set(path, body);
    };
    const request = description.trim().replace(/^/gm, '> ');
    write('requirements.md', fill(template.requirements).replace(/^#[^\r\n]*/, heading => heading + '\n\n' + request + '\n'));
    write('plan.md', fill(template.plan));
    write('config.json', JSON.stringify(settings, null, 2) + '\n');
    write('progress.md', readFileSync(markdown, 'utf8'));
    write('progress.json', readFileSync(prepared, 'utf8'));
    return result;
  } catch (error) {
    const retained = [];
    for (const [path, body] of written) {
      if (lstatSync(path, { throwIfNoEntry: false })?.isFile() && readFileSync(path, 'utf8') === body) rmSync(path);
    }
    for (const item of result.assignments.reverse()) {
      if (item.recovered) continue;
      try { cleanupMergedWorktree({ repo: item.source, worktree: item.worktree, branch: item.branch, baseBranch: item.baseBranch }); }
      catch { retained.push(item.worktree); }
    }
    throw new Error(error.message + '; retry with --id ' + id + (retained.length ? '; preserved worktrees: ' + retained.join(', ') : ''));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
