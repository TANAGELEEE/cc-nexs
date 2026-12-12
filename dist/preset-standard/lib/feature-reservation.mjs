import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

// Keep numeric aliases compatible with status (3 = 03). Dotted IDs are
// distinct identities. Only the last dot separates an ID from a kebab slug.
export function sameFeatureId(left, right) {
  const key = value => String(value).replace(/^0+(?=\d+$)/, '');
  return left != null && right != null && key(left) === key(right);
}

export function docFeatureId(name) {
  const end = name.lastIndexOf('.');
  return end > 0 && end < name.length - 1 ? name.slice(0, end) : null;
}

function assertIdentity(value, label) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(value || '')) throw new Error(`[cc-nexs] invalid ${label}: ${value}`);
  return value;
}

function reservationPath(workspace, featureId) {
  return join(workspace.projectRoot, '.cc-nexs', 'reservations', `${featureId}.json`);
}

function featureExistsInDocs(workspace, featureId) {
  const docs = workspace.repositories.find((repo) => repo.id === workspace.docs_repository);
  const root = docs && join(docs.absolute_path, 'doc');
  return Boolean(root && existsSync(root) && readdirSync(root).some((name) => sameFeatureId(docFeatureId(name), featureId)));
}

function featureExistsInWorktrees(workspace, featureId) {
  return existsSync(workspace.worktree_root)
    && readdirSync(workspace.worktree_root).some((name) => name.startsWith(`${featureId}-`) || sameFeatureId(name.split('-')[0], featureId));
}

export function localReservationIds(workspace) {
  const dir = join(workspace.projectRoot, '.cc-nexs', 'reservations');
  return existsSync(dir) ? readdirSync(dir).filter(name => name.endsWith('.json')).map(name => name.slice(0, -5)) : [];
}

export function assertPublishableId(workspace, featureId, featureSlug) {
  const aliases = localReservationIds(workspace).filter(id => sameFeatureId(id, featureId));
  for (const id of aliases) {
    const existing = JSON.parse(readFileSync(reservationPath(workspace, id), 'utf8'));
    if (id !== featureId || existing.feature_slug !== featureSlug) {
      throw new Error(`[cc-nexs] feature id ${featureId} is locally reserved as ${id} for ${existing.feature_slug}`);
    }
  }
}

export function reserveFeatureId(workspace, { featureId, featureSlug }) {
  assertIdentity(featureId, 'feature id');
  assertIdentity(featureSlug, 'feature slug');
  if (featureExistsInDocs(workspace, featureId) || featureExistsInWorktrees(workspace, featureId)) {
    throw new Error(`[cc-nexs] feature id is already in use: ${featureId}`);
  }
  const file = reservationPath(workspace, featureId);
  mkdirSync(join(workspace.projectRoot, '.cc-nexs', 'reservations'), { recursive: true });
  const alias = localReservationIds(workspace).find(id => sameFeatureId(id, featureId));
  if (alias) throw new Error(`[cc-nexs] feature id ${featureId} is already reserved as ${alias}`);
  let fd;
  try {
    fd = openSync(file, 'wx', 0o600);
    writeFileSync(fd, `${JSON.stringify({ feature_id: featureId, feature_slug: featureSlug, reserved_at: new Date().toISOString() }, null, 2)}\n`);
  } catch (error) {
    if (error?.code === 'EEXIST') {
      const existing = JSON.parse(readFileSync(file, 'utf8'));
      throw new Error(`[cc-nexs] feature id ${featureId} is reserved for ${existing.feature_slug || 'another feature'}`);
    }
    throw error;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
  return file;
}

export function recordPublishedFeatureReservation(workspace, { featureId, featureSlug, commit, baseBranch }) {
  assertIdentity(featureId, 'feature id');
  assertIdentity(featureSlug, 'feature slug');
  const file = reservationPath(workspace, featureId);
  mkdirSync(join(workspace.projectRoot, '.cc-nexs', 'reservations'), { recursive: true });
  const value = {
    feature_id: featureId,
    feature_slug: featureSlug,
    remote_commit: commit,
    base_branch: baseBranch,
    reserved_at: new Date().toISOString(),
  };
  assertPublishableId(workspace, featureId, featureSlug);
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  return file;
}

export function releaseFeatureReservation(workspace, featureId) {
  const file = reservationPath(workspace, assertIdentity(featureId, 'feature id'));
  if (existsSync(file)) unlinkSync(file);
}

export function nextFeatureId(workspace) {
  const ids = new Set();
  const docs = workspace.repositories.find((repo) => repo.id === workspace.docs_repository);
  const docsRoot = docs && join(docs.absolute_path, 'doc');
  if (docsRoot && existsSync(docsRoot)) {
    for (const name of readdirSync(docsRoot)) if (/^\d+\./.test(name)) ids.add(BigInt(name.match(/^\d+/)[0]));
  }
  if (existsSync(workspace.worktree_root)) {
    for (const name of readdirSync(workspace.worktree_root)) if (/^\d+-/.test(name)) ids.add(BigInt(name.match(/^\d+/)[0]));
  }
  for (const id of localReservationIds(workspace)) if (/^\d+$/.test(id)) ids.add(BigInt(id));
  return String([...ids].reduce((max, id) => id > max ? id : max, 0n) + 1n);
}
