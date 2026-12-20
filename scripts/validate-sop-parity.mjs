#!/usr/bin/env node
// Validate the load-bearing SOP parity contract shared by Claude Code, Codex, and Pi.

import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(import.meta.url), '../..');
const SRC_NEXS = join(ROOT, 'packages', 'preset-standard');
const DIST_NEXS = join(ROOT, 'dist', 'preset-standard');

const errors = [];

function fail(message) {
  errors.push(message);
}

function read(path) {
  if (!existsSync(path)) {
    fail(`${path}: missing`);
    return '';
  }
  return readFileSync(path, 'utf-8');
}

function mustContain(path, text, patterns) {
  for (const pattern of patterns) {
    const ok = pattern instanceof RegExp ? pattern.test(text) : text.includes(pattern);
    if (!ok) fail(`${path}: missing required SOP marker ${pattern.toString()}`);
  }
}

function normalizeSkillName(raw) {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^\//, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-+/g, '-');
}

function extractCommandName(commandText, commandFile) {
  const h1 = commandText.match(/^#\s+(\/[^\s]+)/m);
  if (h1) return h1[1].trim();
  return `/cc-nexs:${basename(commandFile, extname(commandFile))}`;
}

function validatePresetModes() {
  const path = join(SRC_NEXS, 'preset.yml');
  const text = read(path);
  mustContain(path, text, [
    'modes:',
    'lean:',
    'hotfix:',
    'state_machine: lean',
    'state_machine: hotfix',
    '- lean-planner',
    '- lean-plan-reviewer',
    '- lean-developer',
    '- lean-reviewer',
    '- lean-verifier',
    '- hotfix-developer',
    '- hotfix-reviewer',
    '- hotfix-verifier',
    'default_mode: lean',
    'model_profile: review',
    'routing:',
    'lean-high-risk',
    'hotfix-p0-p1',
    'escalated:',
    'delegation: adaptive',
    'local_verify:',
    'fix_per_bug: 2',
    'doc_dir: "all-docs/doc/{id}.{slug}/"',
    'doc_repo: "all-docs/"',
    'bugs_dir: "bugs/"',
    'policy: auto_if_ready',
    'claude_provider: ego-lite',
    'claude_fallback: chrome-devtools-mcp',
    'codex_provider: current-browser-session',
    'pi_provider: ego-lite',
    'provider: "@injaneity/pi-computer-use@0.4.3"',
    'headless: true',
  ]);
}

const CORE = join(ROOT, 'packages', 'core');

function check(file, required, forbidden = []) {
  const text = read(file);
  mustContain(file, text, required);
  for (const pattern of forbidden) {
    if (pattern.test(text)) fail(`${file}: obsolete workflow instruction ${pattern}`);
  }
}

function validateInitCommand() {
  check(join(SRC_NEXS, 'commands/init.md'), [
    '--mode=lean|hotfix', '--risk-tier=auto|low|medium|high|critical', 'init-hotfix',
    'cc-nexs-cli.mjs init-lean <slug> --description', '--repos', '--auto-plan', 'reservation README',
  ], [/rm\s+.*README/, /writeFileSync|createProgressV2|createWorkspaceWorktrees/]);
}

function validateRunCommand() {
  check(join(CORE, 'commands/run.md'), [
    'cc-nexs next <id>', 'status <id>', '--advance', '--no-auto-test-release',
    'rules/run-lean.md', 'rules/run-hotfix.md', 'Git Custodian', 'commit-candidate',
    'migrate-feature-config', 'cc-nexs dispatch <id>', 'execution=adaptive', 'dispatch-result',
    'environment <id>', 'verify-guides <id>', '/cc-nexs:verify-local <id>', '/cc-nexs:release-test <id>',
    '--resume --wait', '--manual-required --evidence-json', 'human_input_required',
    'check, reason, attempted, required_input, resume_action', 'base-preflight <id>',
    '/cc-nexs:approve-release <id>', '--test-exception', 'finalize-docs <id>',
  ], [/MODE=\$\(grep/, /--manual-required --evidence\s/, /writeProgressV2|appendProgressEvent/]);
  check(join(CORE, 'commands/status.md'), ['cc-nexs-cli.mjs status <id>', 'read-only'], [/cc-nexs-cli\.mjs (?:advance|next)\b/]);
  check(join(CORE, 'rules/run-lean.md'), [
    '/cc-nexs:plan <id>', '/cc-nexs:execute <id>', '/cc-nexs:lean-review <id>', '/cc-nexs:lean-verify <id>',
    'PLAN_PENDING_HUMAN', 'RELEASE_PENDING_HUMAN', 'record-plan-review', 'record-amendment-review',
    'review_delta', 'review_gateway_b_delta', 'before test', '/cc-nexs:request-release-changes <id>',
  ]);
  check(join(CORE, 'rules/run-hotfix.md'), [
    'CC_NEXS_PROGRESS_FILE', 'BUG_FILE', 'progress.hotfix_document', 'hotfix-developer', 'hotfix-reviewer', 'hotfix-verifier',
    'record-review <id> --document-findings --advance', '--closure', 'release-test <id> --hotfix', 'HOTFIX_RELEASE_PENDING_HUMAN',
  ]);
  check(join(SRC_NEXS, 'commands/lean-verify.md'), [
    'verify-panel', 'complementary', '--verifier-json', '--shard-json', '--confirm-json', '--evidence-json',
    'from_attempt', 'authorization_evidence', 'fresh evidence',
  ]);
  check(join(CORE, 'commands/verify-local.md'), ['--preflight', '--advance', 'deferred_to_test', 'baseline_failed', 'test_action'],
    [/Lean-only deferral|Hotfix .*never defers|deferred_to_test. is Lean-only/i]);
}

function validatePlanReview() {
  check(join(SRC_NEXS, 'commands/plan.md'), [
    'environment <id>', 'PLAN_REVIEWING', 'lean-plan-reviewer', 'record-plan-review', '计划审核结论:',
    'PLAN_REVIEW_BLOCKED', '--skipped', '--auto', 'LV, TV or both',
  ]);
  check(join(SRC_NEXS, 'agents/lean-plan-reviewer.md'), ['计划审核结论: PASS', '计划审核结论: NEEDS_REVISION', 'P0/P1']);
  for (const locale of ['', 'zh-TW', 'en-US']) {
    const dir = join(SRC_NEXS, 'templates', locale);
    const file = join(dir, 'lean/plan.md');
    const scope = read(file).split('<!-- APPROVAL-SCOPE START -->')[1]?.split('<!-- APPROVAL-SCOPE END -->')[0] || '';
    if (/- (?:结论：待执行|結論：待執行|Conclusion: (?:To be executed|Pending execution))/.test(read(file))) {
      fail(`${file}: an optional code Review must not default to pending`);
    }
    mustContain(file, scope, ['T-001', 'LV-001', 'TV-001', 'risk_tier:', 'delivery_lane:', 'test_delivery.', 'ui_change:', 'design_current:', 'design_choice:']);
    check(join(dir, 'hotfix/progress.md'), ['cc-nexs next', 'P0/P1', 'review.policy: always', 'Gateway B', 'revise-hotfix'],
      [/P3 (?:likewise|同样|同樣)/]);
    const bug = join(dir, 'hotfix/hotfix.md');
    const bound = read(bug).split('<!-- HOTFIX-SCOPE START -->')[1]?.split('<!-- HOTFIX-SCOPE END -->')[0] || '';
    mustContain(bug, bound, ['intended_paths:', 'affected_acs:', 'rollback_owner:', 'rollback_steps:', '| Check |', /(?:命令|Command)\/Driver/, 'TV-001']);
  }
}

function validateHotfixCommand() {
  check(join(SRC_NEXS, 'commands/hotfix.md'), [
    'mode=hotfix', 'hotfix.md', 'init-hotfix', 'hotfix/<key>', '.cc-nexs/hotfixes/<key>/', 'progress.hotfix_document',
    'doc/<id>.<slug>/bugs/BUG-<key>.md', 'hotfix/<key>/BUG-001.md', 'revise-hotfix', '--authorization-evidence',
    '--promote-lean', '--test-exception', 'P0/P1 get an independent Review before test', 'P2/P3 are gated by test verification',
    'review.policy: always', 'HOTFIX-SCOPE', 'start-hotfix', 'HOTFIX_RELEASE_PENDING_HUMAN', 'Git Custodian',
    'release-test <id> --hotfix', '/cc-nexs:approve-release <id>', /No .test -> base. merge/,
  ], [/完成新编号、占号和 worktree 初始化|机器边界证明后跳过模型 Review|P3 also requires Review/]);
  check(join(CORE, 'commands/approve-release.md'), [
    '--test-exception', '--authorization-evidence', '--environment-evidence', '--rollback-evidence', 'manual_required',
  ], [/P3 also requires Review/]);
  check(join(CORE, 'commands/revise-hotfix.md'), ['# /cc-nexs:revise-hotfix', 'cc-nexs-cli.mjs revise-hotfix']);
}

function validateAllGeneratedMirrors() {
  const commandsRoot = join(DIST_NEXS, 'commands');
  for (const fileName of readdirSync(commandsRoot).filter(entry => entry.endsWith('.md'))) {
    const command = read(join(commandsRoot, fileName));
    const skillName = normalizeSkillName(extractCommandName(command, fileName));
    const markers = [`../../commands/${fileName}`, 'single source of truth', '../../lib/cc-nexs-cli.mjs'];
    const forbidden = [/Dispatch every requested role|Hotfix accepts passed\/failed only|--manual-required --evidence\s/];
    if (command.includes('rules/model-discovery.md')) {
      markers.push('execution=adaptive', 'cc-nexs dispatch', 'dispatch-result', 'independent native subagent');
    } else {
      forbidden.push(/model-discovery\.md/);
    }
    check(join(DIST_NEXS, 'codex-skills', skillName, 'SKILL.md'), markers, forbidden);
  }
}

validatePresetModes();
validateInitCommand();
validateRunCommand();
validatePlanReview();
validateHotfixCommand();
validateAllGeneratedMirrors();

for (const file of [
  join(DIST_NEXS, 'commands', 'init-hotfix.md'),
  join(DIST_NEXS, 'codex-skills', 'cc-nexs-init-hotfix', 'SKILL.md'),
  join(ROOT, 'pi', 'skills', 'cc-nexs-init-hotfix', 'SKILL.md'),
]) {
  if (existsSync(file)) fail(`${file}: redundant public Hotfix initialization entry`);
}

if (errors.length > 0) {
  console.error('SOP parity validation failed:');
  for (const error of errors) console.error(`- ${error}`);
  process.exit(1);
}

console.log('SOP parity validation passed: lean, plan review, hotfix, document paths, Codex mirrors');
