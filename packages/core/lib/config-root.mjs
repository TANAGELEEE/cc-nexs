import { existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export function findProjectConfigRoot(start = process.cwd()) {
  let current = resolve(start);
  while (true) {
    if (
      existsSync(join(current, 'cc-nexs.config.yml'))
      || existsSync(join(current, 'cc-nexs.config.json'))
      || existsSync(join(current, '.cc-nexs', 'workspace.yml'))
      || existsSync(join(current, '.cc-nexs', 'workspace.json'))
    ) return current;
    const parent = dirname(current);
    if (parent === current) return resolve(start);
    current = parent;
  }
}

export function configuredPluginRoot(env = process.env) {
  return env.CC_NEXS_PLUGIN_ROOT
    || env.CLAUDE_PLUGIN_ROOT
    || env.CODEX_PLUGIN_ROOT
    || env.PLUGIN_ROOT
    || null;
}

// A CLI launched by absolute path need not inherit its host's plugin variables.
// Resolve against this module so a workspace cannot impersonate a bundled preset.
export function bundledPresetRoot() {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const hasPreset = (dir) => existsSync(join(dir, 'preset.yml')) || existsSync(join(dir, 'preset.json'));
  if (hasPreset(root)) return resolve(root);
  if (basename(root) === 'core' && basename(dirname(root)) === 'packages') {
    const source = resolve(root, '..', 'preset-standard');
    if (hasPreset(source)) return source;
  }
  return null;
}
