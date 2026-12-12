import { appendFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { runCcNexsCommand } from '../lib/cc-nexs-cli.mjs';
import { readProgressV2 } from '../lib/progress-v2.mjs';

export function recordReviewFixture(root, file, { blocked = false, flags = [] } = {}) {
  const progress = readProgressV2(file);
  const run = (command, ...args) => runCcNexsCommand([command, progress.feature.id, '--progress', file, ...args], { cwd: root });
  const findings = blocked ? [{
    id: 'F-1', severity: 'P1', anchor: 'regression', location: 'api/app.js:1', failure_scenario: 'smoke failed',
    evidence: { kind: 'run', command: 'node test', observed: 'failed' },
  }] : [];
  const path = join(root, 'reviewer.json');
  writeFileSync(path, JSON.stringify(findings));
  run('record-reviewer', '--reviewer', 'r1', '--model', 'fixture', '--findings-file', path);
  const block = {
    round: 'consolidated', candidate: progress.local_verification.attempts.at(-1).source,
    reviewers: [{ id: 'r1', executor: 'native', model: 'fixture' }],
    findings: findings.map(finding => ({ ...finding, found_by: ['r1'], judge: { verdict: 'confirmed', rerun: 'failed' } })),
  };
  appendFileSync(join(dirname(file), 'plan.md'), ['','```cc-nexs-review', JSON.stringify(block), '```', ''].join('\n'));
  return run('record-review', '--document-findings', ...flags);
}
