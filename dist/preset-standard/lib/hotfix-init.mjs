import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative } from 'node:path';

import { findWorkspaceRoot, loadCandidateConfig } from './candidate-context.mjs';
import { loadWorkspaceConfig } from './config-loader.mjs';
import { docFeatureId, sameFeatureId } from './feature-reservation.mjs';
import { reconcileAssignedWorktrees, cleanupMergedWorktree, createWorkspaceWorktrees } from './git-custodian.mjs';
import { resolveHotfixDocument } from './hotfix-contract.mjs';
import { createProgressV2, readProgressV2, recordRepositoryAssignments, writeProgressV2 } from './progress-v2.mjs';
import { fillTaskTemplate, taskTemplates } from './task-templates.mjs';
import { transitionMarkdown } from './progress-io.mjs';

function relatedFeaturePath(worktree, relatedFeature) {
  const dir = join(worktree, 'doc');
  const matches = lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()
    ? readdirSync(dir, { withFileTypes: true }).filter(entry =>
      entry.isDirectory() && sameFeatureId(docFeatureId(entry.name), relatedFeature)) : [];
  const ambiguous = '[cc-nexs] related feature must identify one existing docs directory; use --bug-file to resolve ambiguity';
  if (matches.length !== 1) throw new Error(ambiguous);
  const { name } = matches[0];
  // Older directories have no marker. When identity was recorded, do not
  // let a renamed directory silently redirect a BUG to another requirement.
  for (const file of ['.cc-nexs-reservation.json', 'progress.json']) {
    const path = join(dir, name, file);
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (!info) continue;
    if (!info.isFile()) throw new Error(ambiguous);
    let record;
    try { record = JSON.parse(readFileSync(path, 'utf8')); } catch { throw new Error(ambiguous); }
    const id = file === 'progress.json' ? record?.feature?.id : record?.feature_id;
    if (!sameFeatureId(id, relatedFeature)) throw new Error(ambiguous);
  }
  return `doc/${name}`;
}

export function initializeHotfix({ cwd = process.cwd(), slug, description, bugKey = null, relatedFeature = null, repositoryIds = [], bugFile = null } = {}) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(slug || '')) throw new Error('[cc-nexs] Hotfix slug must be lowercase letters, digits, and hyphens');
  if (typeof description !== 'string' || !description.trim()) throw new Error('[cc-nexs] Hotfix description is required');
  const key = bugKey || `${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${slug}`;
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(key)) throw new Error('[cc-nexs] invalid BUG key');
  if (relatedFeature !== null && !/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(String(relatedFeature))) throw new Error('[cc-nexs] invalid related feature');
  if (bugFile && (isAbsolute(bugFile) || bugFile.split(/[\\/]/).some((part) => ['..', '.'].includes(part)) || !bugFile.endsWith('.md'))) throw new Error('[cc-nexs] BUG file must be a safe docs-relative Markdown path');
  const root = findWorkspaceRoot(cwd);
  const workspace = loadWorkspaceConfig({ projectRoot: root });
  if (!workspace.docs_repository) throw new Error('[cc-nexs] Hotfix requires a configured docs repository');
  const stateDir = join(root, '.cc-nexs', 'hotfixes', key);
  const progressFile = join(stateDir, 'progress.json');
  if (existsSync(progressFile)) {
    const progress = readProgressV2(progressFile);
    if (progress.feature.id !== key || progress.feature.slug !== slug || progress.mode !== 'hotfix') throw new Error('[cc-nexs] BUG key belongs to another task');
    const document = resolveHotfixDocument(progress, stateDir);
    if (!existsSync(document) || !progress.repositories?.[workspace.docs_repository]?.branch || !existsSync(join(stateDir, 'config.json')) || !existsSync(join(stateDir, 'progress.md'))) throw new Error('[cc-nexs] incomplete Hotfix initialization; inspect the recorded task before resuming');
    reconcileAssignedWorktrees(workspace, progress, key, progressFile);
    return { kind: 'hotfix-init', feature: progress.feature, progressFile, document, resumed: true };
  }
  if (existsSync(stateDir)) throw new Error('[cc-nexs] incomplete Hotfix initialization; inspect the existing state directory before retrying');
  const settings = loadCandidateConfig(root);
  const read = taskTemplates(settings, 'hotfix');
  const template = fillTaskTemplate(read('hotfix.md'), key, slug);
  const config = read('config.json');
  const markdown = fillTaskTemplate(read('progress.md'), key, slug);
  const selected = [...new Set([workspace.docs_repository, ...repositoryIds])];
  mkdirSync(dirname(stateDir), { recursive: true });
  mkdirSync(stateDir);
  let assignments = [];
  let createdDocument = null;
  try {
    assignments = createWorkspaceWorktrees(workspace, { featureId: key, featureSlug: slug, repositoryIds: selected, mode: 'hotfix' });
    const docs = assignments.find((item) => item.repository === workspace.docs_repository);
    let documentPath = bugFile;
    if (!documentPath && relatedFeature !== null) {
      documentPath = `${relatedFeaturePath(docs.worktree, relatedFeature)}/bugs/BUG-${key}.md`;
    }
    documentPath ||= `hotfix/${key}/BUG-001.md`;
    const document = resolveHotfixDocument({ hotfix_document: { repository: workspace.docs_repository, path: documentPath }, repositories: { [workspace.docs_repository]: { worktree: relative(root, docs.worktree) } } }, stateDir);
    if (existsSync(document)) throw new Error('[cc-nexs] BUG document already exists; resume its recorded task instead');
    mkdirSync(dirname(document), { recursive: true });
    const body = template
      .replace('related_feature: -', `related_feature: ${relatedFeature || '-'}`)
      .replace(/^- (?:现象：|現象：|Symptom:)/m, label => `${label} ${description.trim().replace(/\r?\n/g, '\n  ')}`);
    writeFileSync(document, body, { flag: 'wx' });
    createdDocument = { path: document, body };
    writeFileSync(join(stateDir, 'config.json'), config);
    writeFileSync(join(stateDir, 'progress.md'), markdown);
    transitionMarkdown(join(stateDir, 'progress.md'), { from: '(init)', to: 'INIT', reason: 'init-hotfix' });
    const progress = createProgressV2({ featureId: key, featureSlug: slug, preset: settings.preset?.name || 'preset-standard', mode: 'hotfix' });
    progress.hotfix_document = { repository: workspace.docs_repository, path: documentPath };
    const preparedFile = join(stateDir, 'progress.initializing.json');
    writeProgressV2(preparedFile, progress);
    recordRepositoryAssignments(preparedFile, assignments, { workspaceRoot: root });
    renameSync(preparedFile, progressFile);
    return { kind: 'hotfix-init', feature: progress.feature, progressFile, document, assignments, reserved: false };
  } catch (error) {
    if (createdDocument && existsSync(createdDocument.path) && readFileSync(createdDocument.path, 'utf8') === createdDocument.body) rmSync(createdDocument.path);
    const retained = [];
    for (const item of assignments.reverse()) {
      try { cleanupMergedWorktree({ repo: item.source, worktree: item.worktree, branch: item.branch, baseBranch: item.baseBranch }); }
      catch { retained.push(item.worktree); }
    }
    rmSync(stateDir, { recursive: true, force: true });
    throw new Error(`${error.message}${retained.length ? `; preserved worktrees requiring inspection: ${retained.join(', ')}` : ''}`);
  }
}
