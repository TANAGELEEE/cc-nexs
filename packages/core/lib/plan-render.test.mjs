import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, test } from 'node:test';

import { renderLeanPlan } from './plan-render.mjs';
import { createProgressV2, writeProgressV2 } from './progress-v2.mjs';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const roots = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function feature(id, scope) {
  const root = mkdtempSync(join(tmpdir(), 'cc-nexs-render-'));
  roots.push(root);
  const progressFile = join(root, 'progress.json');
  writeProgressV2(progressFile, createProgressV2({ featureId: id, featureSlug: 'demo', preset: 'preset-standard', mode: 'lean', repositories: [] }));
  writeFileSync(join(root, 'plan.md'), [
    '# 计划',
    '<!-- APPROVAL-SCOPE START -->',
    ...scope,
    '## 任务',
    '| Task | AC | 仓库 | 允许修改路径 |',
    '|---|---|---|---|',
    '| T-001 | AC-001 | api | src/Auth.java |',
    '',
    '| Check | AC | 命令 |',
    '|---|---|---|',
    '| LV-001 | AC-001 | mvn -q test |',
    '<!-- APPROVAL-SCOPE END -->',
    '',
  ].join('\n'));
  return { root, render: () => renderLeanPlan({ cwd: root, featureId: id, progressPath: progressFile }) };
}

const SUMMARY = [
  '## 给人看的说明',
  '',
  '### 要解决的问题与改完后的变化',
  '授权页改成一页确认，用户少点一次。',
  '',
  '### 怎么验收',
  '- 在测试环境走一遍授权。',
  '',
];

test('the plan page is a plain-language summary with the drafts on top and the full plan linked', () => {
  const { root, render } = feature('41', [
    ...SUMMARY,
    '## 界面草稿',
    '',
    '- ui_change: yes',
    '- design_current: design/current-desktop.png',
    '- design_choice: B — 步骤最少',
    '',
    '### A — 两步向导',
    '- 思路：分两步。',
    '',
    '### B — 单页确认',
    '- 代价：页面更长。',
    '',
  ]);
  for (const id of ['A', 'B']) {
    mkdirSync(join(root, 'design', id), { recursive: true });
    writeFileSync(join(root, 'design', id, 'draft.html'), '<!doctype html>');
    writeFileSync(join(root, 'design', id, 'desktop.png'), PNG);
    writeFileSync(join(root, 'design', id, 'mobile.png'), PNG);
  }
  writeFileSync(join(root, 'design', 'current-desktop.png'), PNG);
  const result = render();
  const html = readFileSync(result.output, 'utf8');
  assert.equal(result.summary, true);
  assert.equal(result.drafts, true);
  assert.ok(html.indexOf('class="drafts"') < html.indexOf('class="summary"'), 'drafts come first');
  assert.match(html, /授权页改成一页确认/);
  assert.equal((html.match(/src="data:image\/png;base64,/g) || []).length, 5);
  assert.match(html, /B — 单页确认 <span class="badge">推荐<\/span>/);
  assert.match(html, /步骤最少/);
  assert.match(html, /href="file:\/\/[^"]+\/design\/A\/draft\.html"/);
  assert.match(html, /href="plan-full\.html"/);
  assert.doesNotMatch(html, /T-001|LV-001|mvn -q test/);
  assert.match(readFileSync(result.full, 'utf8'), /LV-001/);
});

test('a plan without a UI change has no draft section and an old plan falls back to the full plan', () => {
  const plain = feature('42', [...SUMMARY, '## 界面草稿', '', '- ui_change: no', '']).render();
  const html = readFileSync(plain.output, 'utf8');
  assert.equal(plain.drafts, false);
  assert.match(html, /授权页改成一页确认/);
  assert.doesNotMatch(html, /class="drafts"|<img/);

  const legacy = feature('43', ['## 目标', '旧计划。', '']).render();
  assert.equal(legacy.summary, false);
  assert.equal(legacy.output, legacy.full);
  assert.match(readFileSync(legacy.output, 'utf8'), /旧计划。/);
});
