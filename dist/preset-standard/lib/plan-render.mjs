import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { resolveFeatureProgress } from './approval-command.mjs';
import { extractApprovalScope } from './plan-contract.mjs';
import { planDesign, section, SUMMARY_HEADINGS } from './plan-design.mjs';

const LABELS = {
  '给人看的说明': {
    lang: 'zh-CN', title: '方案说明', drafts: '界面草稿', current: '现状', none: '无现状', recommended: '推荐',
    desktop: '桌面', mobile: '手机', open: '打开草稿 HTML', choice: '选定 / 推荐', full: '想看技术细节：完整 plan.md',
  },
  '給人看的說明': {
    lang: 'zh-TW', title: '方案說明', drafts: '介面草稿', current: '現狀', none: '無現狀', recommended: '推薦',
    desktop: '桌面', mobile: '手機', open: '打開草稿 HTML', choice: '選定 / 推薦', full: '想看技術細節：完整 plan.md',
  },
  'Plain-language summary': {
    lang: 'en', title: 'Plan summary', drafts: 'UI drafts', current: 'Current', none: 'No current page', recommended: 'Recommended',
    desktop: 'Desktop', mobile: 'Mobile', open: 'Open draft HTML', choice: 'Chosen / recommended', full: 'Technical detail: full plan.md',
  },
};

// Writes a generated, never-committed page under the OS temporary directory:
// index.html for the human reader (summary and UI drafts from the approval
// scope) and plan-full.html with the whole plan.md. A plan without the
// plain-language summary renders only the full plan.
export function renderLeanPlan({ cwd = process.cwd(), featureId, progressPath = null } = {}) {
  const progressFile = resolveFeatureProgress({ cwd, featureId, progressPath });
  const reqDir = dirname(progressFile);
  const progress = JSON.parse(readFileSync(progressFile, 'utf8'));
  if (progress.mode !== 'lean') throw new Error(`[cc-nexs] HTML plan rendering requires lean mode, found ${progress.mode}`);
  const source = join(reqDir, 'plan.md');
  const markdown = readFileSync(source, 'utf8');
  const outputDir = join(tmpdir(), 'cc-nexs-rendered-plans', `${progress.feature.id}-${progress.feature.slug}`);
  mkdirSync(outputDir, { recursive: true });
  const name = `${progress.feature.id}.${progress.feature.slug}`;
  const full = join(outputDir, 'plan-full.html');
  writeFileSync(full, page(`${name} plan.md`, 'zh-CN', `<div class="meta">Generated from plan.md; edit the Markdown source only.</div>${markdownToHtml(markdown)}`), 'utf8');

  let scope = '';
  try { scope = extractApprovalScope(markdown); } catch { /* a draft without markers has no summary */ }
  const heading = SUMMARY_HEADINGS.find((candidate) => section(scope, [candidate]));
  if (!heading) return { kind: 'plan-render', feature: progress.feature, output: full, full, source, summary: false };

  const labels = LABELS[heading];
  const design = planDesign(reqDir, scope);
  const body = [
    `<h1>${escapeHtml(name)} · ${labels.title}</h1>`,
    design.uiChange === 'yes' ? draftsHtml(reqDir, design, labels) : '',
    `<section class="summary">${markdownToHtml(section(scope, [heading]))}</section>`,
    `<footer><a href="plan-full.html">${labels.full}</a><div class="meta">${escapeHtml(source)}</div></footer>`,
  ].join('\n');
  const output = join(outputDir, 'index.html');
  writeFileSync(output, page(`${name} ${labels.title}`, labels.lang, body), 'utf8');
  return { kind: 'plan-render', feature: progress.feature, output, full, source, summary: true, drafts: design.uiChange === 'yes' };
}

function draftsHtml(reqDir, design, labels) {
  const current = design.current
    ? design.current.map((path) => (/mobile/i.test(path) ? figure(reqDir, path, labels.mobile, true) : figure(reqDir, path, labels.desktop))).join('')
    : `<p class="meta">${labels.none}: ${escapeHtml((design.currentNote || '').replace(/^none\s*[:：]?\s*/i, ''))}</p>`;
  const cards = [`<article class="card"><h3>${labels.current}</h3>${current}</article>`];
  for (const option of design.options) {
    const chosen = option.id === design.choice;
    const draft = join(reqDir, 'design', option.id, 'draft.html');
    cards.push(`<article class="card${chosen ? ' chosen' : ''}"><h3>${escapeHtml(option.title)}${chosen ? ` <span class="badge">${labels.recommended}</span>` : ''}</h3>`
      + figure(reqDir, `design/${option.id}/desktop.png`, labels.desktop)
      + figure(reqDir, `design/${option.id}/mobile.png`, labels.mobile, true)
      + `${markdownToHtml(option.notes)}<p><a href="${pathToFileURL(draft).href}">${labels.open}</a></p></article>`);
  }
  return `<section class="drafts"><h2>${labels.drafts}</h2><div class="grid">${cards.join('')}</div>`
    + `<p class="choice"><strong>${labels.choice}:</strong> ${inline(design.choiceNote || '')}</p></section>`;
}

// Each screenshot links to its full-size file; a 1440 px capture is small in a card.
function figure(reqDir, path, caption, mobile = false) {
  const file = join(reqDir, path);
  if (!existsSync(file)) return `<p class="meta">${escapeHtml(path)} missing</p>`;
  return `<figure${mobile ? ' class="mobile"' : ''}><a href="${pathToFileURL(file).href}" target="_blank"><img alt="${escapeHtml(path)}" src="data:image/png;base64,${readFileSync(file).toString('base64')}"></a><figcaption>${caption}</figcaption></figure>`;
}

function page(title, lang, body) {
  return `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title><style>
body{font-family:ui-sans-serif,system-ui,-apple-system,"PingFang SC",sans-serif;max-width:1280px;margin:0 auto;padding:32px;color:#1f2937;background:#f8fafc;line-height:1.65}main{background:white;border:1px solid #e5e7eb;border-radius:14px;padding:32px;box-shadow:0 8px 24px #0f172a0d}h1,h2,h3{color:#0f172a}h2{border-bottom:1px solid #e5e7eb;padding-bottom:6px}table{border-collapse:collapse;width:100%;display:block;overflow:auto}th,td{border:1px solid #d1d5db;padding:7px 10px;text-align:left;vertical-align:top}th{background:#f1f5f9}code,pre{font-family:ui-monospace,SFMono-Regular,monospace}code{background:#f1f5f9;padding:.1em .3em;border-radius:4px}pre{background:#0f172a;color:#e2e8f0;padding:14px;border-radius:8px;overflow:auto}.meta{color:#64748b;font-size:14px}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:16px;align-items:start}.card{border:1px solid #e5e7eb;border-radius:12px;padding:14px}.card.chosen{border:2px solid #2563eb}.card h3{margin-top:0}.badge{background:#2563eb;color:white;border-radius:999px;padding:1px 10px;font-size:13px}figure{margin:0 0 10px}figure.mobile img{max-width:45%}img{max-width:100%;border:1px solid #e5e7eb;border-radius:6px;display:block}figcaption{color:#64748b;font-size:13px}.choice{font-size:17px}footer{margin-top:32px;border-top:1px solid #e5e7eb;padding-top:12px}</style></head><body><main>${body}</main></body></html>`;
}

function markdownToHtml(markdown) {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let code = false;
  let list = false;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (line.startsWith('```')) {
      if (list) { out.push('</ul>'); list = false; }
      out.push(code ? '</code></pre>' : '<pre><code>');
      code = !code;
      continue;
    }
    if (code) { out.push(`${escapeHtml(line)}\n`); continue; }
    const heading = line.match(/^(#{1,3})\s+(.+)$/);
    if (heading) {
      if (list) { out.push('</ul>'); list = false; }
      const level = heading[1].length;
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      continue;
    }
    if (/^\|.*\|$/.test(line) && /^\|(?:\s*:?-+:?\s*\|)+$/.test(lines[index + 1] || '')) {
      if (list) { out.push('</ul>'); list = false; }
      const headers = cells(line);
      const rows = [];
      index += 2;
      while (index < lines.length && /^\|.*\|$/.test(lines[index])) { rows.push(cells(lines[index])); index += 1; }
      index -= 1;
      out.push(`<table><thead><tr>${headers.map((cell) => `<th>${inline(cell)}</th>`).join('')}</tr></thead><tbody>${rows.map((row) => `<tr>${row.map((cell) => `<td>${inline(cell)}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
      continue;
    }
    const item = line.match(/^[-*]\s+(.+)$/);
    if (item) {
      if (!list) { out.push('<ul>'); list = true; }
      out.push(`<li>${inline(item[1])}</li>`);
      continue;
    }
    if (list) { out.push('</ul>'); list = false; }
    if (!line.trim() || line.startsWith('<!--')) continue;
    out.push(`<p>${inline(line)}</p>`);
  }
  if (list) out.push('</ul>');
  if (code) out.push('</code></pre>');
  return out.join('\n');
}

function cells(line) {
  return line.slice(1, -1).split('|').map((cell) => cell.trim());
}

function inline(value) {
  return escapeHtml(value).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}
