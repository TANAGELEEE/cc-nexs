import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, readlinkSync, statSync } from 'node:fs';
import { join } from 'node:path';

// The human-facing part of the approval scope: a plain-language summary and,
// for a user-visible UI change, the current-state screenshots and 2-3 drafts
// under design/. Both are hashed with the plan, so Gateway A binds what the
// human saw and chose.

export const SUMMARY_HEADINGS = ['给人看的说明', '給人看的說明', 'Plain-language summary'];
export const DESIGN_HEADINGS = ['界面草稿', '介面草稿', 'UI drafts'];
const OPTION_FILES = ['draft.html', 'desktop.png', 'mobile.png'];
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
// Files whose change can alter what a user sees. A task touching one with
// `ui_change: no` must say why the change is not visible.
const VIEW_FILE = /\.(vue|tsx|jsx|svelte|html?|css|scss|sass|less)$/i;
const VIEW_SEGMENT = new Set(['pages', 'views', 'components', 'layouts', 'templates']);

export function section(text, headings) {
  const lines = String(text).replace(/\r\n/g, '\n').split('\n');
  const start = lines.findIndex((line) => {
    const match = line.match(/^##\s+(.+?)\s*$/);
    return match && headings.includes(match[1]);
  });
  if (start < 0) return null;
  const end = lines.findIndex((line, index) => index > start && /^##\s/.test(line));
  return lines.slice(start + 1, end < 0 ? undefined : end).join('\n').trim();
}

function field(text, name) {
  const values = [...String(text).matchAll(new RegExp(`^\\s*-\\s*${name}:\\s*(.*?)\\s*$`, 'gmi'))].map((match) => match[1]);
  if (values.length > 1) throw new Error(`[cc-nexs] plan.md approval scope must contain at most one ${name}`);
  return values[0] ?? null;
}

export function extractUiChange(scope) {
  const value = field(scope, 'ui_change');
  if (value === null) return null;
  const normalized = value.toLowerCase();
  if (!['yes', 'no'].includes(normalized)) throw new Error('[cc-nexs] plan.md ui_change must be yes or no');
  return normalized;
}

// Every entry under design/, sorted by code point so the order does not
// depend on the machine's locale. Hidden files (.DS_Store) are ignored so that
// browsing the folder does not invalidate an approval. Symbolic links are
// listed, not followed: Gateway A rejects them, and one added later changes
// the manifest.
function designEntries(reqDir) {
  const root = join(reqDir, 'design');
  const top = lstatSync(root, { throwIfNoEntry: false });
  if (!top) return [];
  if (top.isSymbolicLink()) return [{ path: 'design', link: true }];
  const entries = [];
  const walk = (dir, prefix) => {
    const names = readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of names) {
      if (entry.name.startsWith('.')) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isSymbolicLink()) entries.push({ path: `design/${rel}`, link: true });
      else if (entry.isDirectory()) walk(join(dir, entry.name), rel);
      else if (entry.isFile()) entries.push({ path: `design/${rel}`, link: false });
    }
  };
  walk(root, '');
  return entries;
}

export function designFiles(reqDir) {
  return designEntries(reqDir).map((entry) => entry.path);
}

// PNGs are hashed as they are. Other files are text (draft.html) and are
// hashed with LF line endings, as plan.md is, because a Windows checkout with
// core.autocrlf rewrites them.
export function designManifest(reqDir) {
  return designEntries(reqDir).map(({ path, link }) => {
    if (link) return `${path} -> ${readlinkSync(join(reqDir, path))}`;
    const bytes = readFileSync(join(reqDir, path));
    const content = bytes.subarray(0, 8).equals(PNG_SIGNATURE) ? bytes : Buffer.from(bytes.toString('latin1').replace(/\r\n/g, '\n'), 'latin1');
    return `${path} ${createHash('sha256').update(content).digest('hex')}`;
  }).join('\n');
}

function designOptions(reqDir) {
  const root = join(reqDir, 'design');
  if (!existsSync(root)) return [];
  return readdirSync(root).filter((name) => /^[A-Z]$/.test(name) && statSync(join(root, name), { throwIfNoEntry: false })?.isDirectory()).sort();
}

function isPng(path) {
  try { return readFileSync(path).subarray(0, 8).equals(PNG_SIGNATURE); } catch { return false; }
}

// Parsed design section. `current` is null when the page is new and the plan
// says so with `design_current: none ...`.
export function planDesign(reqDir, scope) {
  const uiChange = extractUiChange(scope);
  const text = section(scope, DESIGN_HEADINGS) || '';
  const currentValue = field(text, 'design_current');
  const current = currentValue === null || /^none\b/i.test(currentValue)
    ? null
    : currentValue.split(/[,，\s]+/).map((path) => path.replace(/^`|`$/g, '')).filter(Boolean);
  const options = designOptions(reqDir).map((id) => {
    const heading = text.match(new RegExp(`^###\\s+${id}\\b[^\\n]*\\n([\\s\\S]*?)(?=^###\\s|(?![\\s\\S]))`, 'm'));
    return { id, title: heading ? heading[0].split('\n')[0].replace(/^###\s+/, '') : id, notes: heading ? heading[1].trim() : '' };
  });
  return {
    uiChange,
    text,
    current,
    currentNote: currentValue,
    // `- design_choice: B — why` names the chosen draft and the recommendation.
    choice: field(text, 'design_choice')?.match(/^([A-Z])\b/)?.[1] || null,
    choiceNote: field(text, 'design_choice'),
    options,
  };
}

// Gateway A rules for the human summary and UI drafts.
export function assertPlanDesignContract(reqDir, scope, taskPaths) {
  const gaps = [];
  const summary = section(scope, SUMMARY_HEADINGS);
  if (!summary) gaps.push(`approval scope needs a non-empty "## ${SUMMARY_HEADINGS[0]}" section for the human reader`);
  const design = planDesign(reqDir, scope);
  if (!design.uiChange) gaps.push('approval scope must declare `- ui_change: yes` or `- ui_change: no`');
  if (design.uiChange === 'no') {
    if (designFiles(reqDir).length) gaps.push('ui_change is no but design/ holds drafts; remove them or set ui_change: yes');
    const views = taskPaths.filter(isViewPath);
    if (views.length && !field(scope, 'ui_change_reason')) {
      gaps.push(`ui_change is no but tasks touch view files (${views.join(', ')}); add \`- ui_change_reason: <why users see no layout or interaction change>\` or set ui_change: yes`);
    }
  }
  const links = designEntries(reqDir).filter((entry) => entry.link).map((entry) => entry.path);
  if (links.length) gaps.push(`design/ must hold real files, not symbolic links (${links.join(', ')})`);
  if (design.uiChange === 'yes') {
    if (!section(scope, DESIGN_HEADINGS)) gaps.push(`ui_change is yes but the "## ${DESIGN_HEADINGS[0]}" section is missing`);
    if (design.currentNote === null) gaps.push('design_current must list current-state screenshots under design/ or say `none` with the reason');
    for (const path of design.current || []) {
      if (!path.startsWith('design/') || path.split(/[\\/]/).includes('..') || !isPng(join(reqDir, path))) gaps.push(`design_current ${path} is not a PNG under design/`);
    }
    if (design.options.length < 2 || design.options.length > 3) {
      gaps.push(`ui_change is yes and needs 2-3 drafts as design/A, design/B[, design/C]; found ${design.options.length}`);
    }
    for (const option of design.options) {
      for (const file of OPTION_FILES) {
        const path = join(reqDir, 'design', option.id, file);
        if (file.endsWith('.png') ? !isPng(path) : !existsSync(path)) gaps.push(`design/${option.id}/${file} is missing${file.endsWith('.png') ? ' or not a PNG' : ''}`);
      }
      if (!option.notes) gaps.push(`draft ${option.id} needs a "### ${option.id}" entry with its idea, strengths and cost`);
    }
    if (!design.options.some((option) => option.id === design.choice)) {
      gaps.push(`design_choice must name one of the drafts (${design.options.map((option) => option.id).join(', ') || 'none'})`);
    }
  }
  if (gaps.length) throw new Error(`[cc-nexs] plan.md is not ready for Gateway A (${gaps.join('; ')})`);
  return design;
}

export function isViewPath(path) {
  const normalized = String(path).replace(/\\/g, '/').replace(/^[\w.-]+:/, '');
  if (VIEW_FILE.test(normalized)) return true;
  return normalized.split('/').some((segment) => VIEW_SEGMENT.has(segment.toLowerCase()));
}
