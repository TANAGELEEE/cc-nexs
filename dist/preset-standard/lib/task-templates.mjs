import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { bundledPresetRoot } from './config-root.mjs';

// A localized preset may override only some files. Resolve each file in
// priority order, retaining a bundled fallback for the other templates.
export function taskTemplates(config, mode) {
  const locale = process.env.CC_NEXS_LOCALE || config.locale;
  if (!/^[\w-]+$/.test(locale)) throw new Error('[cc-nexs] invalid template locale');
  const dirs = [...new Set([config.presetRoot, bundledPresetRoot()])].filter(Boolean)
    .flatMap(root => [join(root, 'templates', locale, mode), join(root, 'templates', mode)]);
  return name => {
    const path = dirs.map(dir => join(dir, name)).find(existsSync);
    if (!path) throw new Error(`[cc-nexs] missing ${mode} template ${name}`);
    return readFileSync(path, 'utf8');
  };
}

export function fillTaskTemplate(text, id, slug) {
  return text.replaceAll(/\{(?:编号|編號|id)\}/g, id).replaceAll(/\{(?:需求短名|feature-slug)\}/g, slug);
}
