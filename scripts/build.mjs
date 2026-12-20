#!/usr/bin/env node
// cc-nexs build: 把 monorepo 源码物化成扁平 plugin。
// 输入：packages/core/* + packages/preset-<name>/*
// 输出：dist/<preset-name>/  ← 自包含 Claude Code + Codex Plugin
//      pi/agents + pi/skills ← preset-standard 的 Pi runtime adapters
//      根 marketplace       ← Claude Code + Codex 分发入口
//
// 物化策略:
//   1. preset 自有资源直接拷（commands / agents / skills / templates / preset.yml）
//   2. core/commands 拷进 dist/commands（preset 同名命令优先，不被覆盖）
//   3. core/hooks 拷进 dist/hooks/（preset 的 hooks/hooks.json 和它们一起）
//   4. core/lib 拷进 dist/lib（commands 文本里引用的 "core/lib/X.mjs" → "lib/X.mjs"）
//   5. core/schemas 拷进 dist/schemas
//   6. core/i18n + preset/i18n（如有）merge 进 dist/i18n
//   7. .claude-plugin/plugin.json + .codex-plugin/plugin.json 从 preset 拷，version 同步根 package.json
//   8. 所有文本类文件做路径 rewrite：
//        "core/lib/"   → "lib/"
//        "_core/"      → ""        (例如 "_core/hooks/x.mjs" → "hooks/x.mjs")
//        "../core/"    → ""        (例如 "../core/commands/run.md" → "commands/run.md")
//   9. Codex 额外生成 command mirror skills：每个 commands/*.md 都成为一个可触发 skill，
//      command 文档始终是事实来源；mirror 只保留 runtime delta。
//  10. preset-standard 同源生成 Pi agents/skills；pi/extensions/cc-nexs.ts 仍是手写 runtime 入口。
//
// 用法:
//   node scripts/build.mjs                # 构建全部 preset
//   node scripts/build.mjs preset-standard     # 仅构建一个

import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve, dirname, basename, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  assertPresetName,
  assertWithin,
  copyTreeNoSymlinks,
  safeRemoveWithin,
} from './lib/safe-fs.mjs';
import { extractFrontmatter, matchFrontmatter } from '../packages/core/lib/frontmatter.mjs';

const ROOT = resolve(fileURLToPath(import.meta.url), '../..');
const PACKAGES = join(ROOT, 'packages');
const DIST = join(ROOT, 'dist');

const ROOT_PKG = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf-8'));
const VERSION = ROOT_PKG.version;
const RELEASE_PRESETS = readReleasePresets();
const PI_ROOT = join(ROOT, 'pi');
const GENERATED_PATHS = [
  'dist',
  'pi/agents',
  'pi/skills',
  '.claude-plugin/marketplace.json',
  '.agents/plugins/marketplace.json',
];
const LEAN_ONLY_CORE_COMMANDS = new Set([
  'approve-plan.md',
  'render-plan.md',
  'request-release-changes.md',
  'migrate-feature-config.md',
  'revise-hotfix.md',
]);
const PI_P2_COMMANDS = new Set([
  'approve-plan',
  'approve-release',
  'brainstorm',
  'build',
  'doctor',
  'git-custodian',
  'hotfix',
  'revise-hotfix',
  'init',
  'lean-review',
  'lean-verify',
  'migrate-feature-config',
  'sync-base',
  'switch-test-target',
  'release-test',
  'resolve-test-conflict',
  'release-base',
  'render-plan',
  'request-release-changes',
  'run',
  'status',
  'verify-local',
  'plan',
  'execute',
  'verify-skill',
]);
const PI_ROLE_SOURCES = {
  'lean-planner': 'lean-planner.md',
  'lean-plan-reviewer': 'lean-plan-reviewer.md',
  'lean-developer': 'lean-developer.md',
  'lean-reviewer': 'lean-reviewer.md',
  'lean-verifier': 'lean-verifier.md',
  'hotfix-developer': 'hotfix-developer.md',
  'hotfix-reviewer': 'hotfix-reviewer.md',
  'hotfix-verifier': 'hotfix-verifier.md',
};
const PI_VERIFIER_ROLES = new Set(['lean-verifier', 'hotfix-verifier']);
const PI_COMPUTER_USE_TOOLS = [
  'find_roots',
  'observe_ui',
  'search_ui',
  'expand_ui',
  'inspect_ui',
  'act_ui',
  'read_text',
  'wait_for',
];

const PI_EGO_LITE_VERIFIER_ADDENDUM = `## Pi Ego Lite Browser Contract

- This agent is the preferred Pi browser verifier and MUST use ego lite exclusively through the \`ego-browser\` CLI and the selected \`ego-browser\` skill.
- Read the selected \`ego-browser\` skill before the first browser operation, then invoke \`ego-browser\` only through Bash as documented by that skill.
- Create or reuse one isolated ego task Space for the feature, release attempt, and environment revision. Reuse its signed-in browser state and close it with \`completeTaskSpace(..., { keep: false })\` only after verification is complete.
- Navigate only to the configured \`allowed_hosts\`, verify the resulting URL after every navigation, and do not bypass browser policy with direct HTTP, CDP, or injected browser automation.
- Never request or expose plaintext credentials. Browser capability is checked only after test merge/CI delivery has deployed the candidate. If ego lite is then unavailable before the first browser action, return a provider-unavailable result so the parent can select the dedicated headless computer-use verifier. If neither provider is usable, return \`manual_required\` with cause \`environment_unavailable\` for recoverable human verification; never roll back delivery or switch providers inside this child.
`;

const PI_COMPUTER_USE_VERIFIER_ADDENDUM = `## Pi Headless Computer Use Browser Contract

- This agent is the fallback Pi browser verifier. Use only the installed \`@injaneity/pi-computer-use@0.4.3\` extension tools and only after the parent has proved the effective extension configuration has \`browser_use: true\` and \`headless: true\`.
- Keep one provider for the complete release attempt. Never invoke ego lite from this child and never use raw pointer/keyboard delivery, foreground focus fallback, cursor takeover, or another foreground interaction path.
- Follow the immutable-state loop: find the exact browser root, observe it, query the saved state, act against the same \`stateId\`, and consume the successor state. Prefer semantic targets; do not guess coordinates when headless policy makes an action unavailable.
- Navigate only to configured \`allowed_hosts\`, verify the resulting URL and test-environment identity after navigation, and never target production.
- Reuse an existing authenticated browser session and never request or expose plaintext credentials. Missing tools, a required interactive desktop session or a missing headless-safe semantic action makes post-deployment verification \`manual_required\` with cause \`environment_unavailable\`; a login, MFA or CAPTCHA only the user can complete uses cause \`user_sign_in\`. Preserve the deployed candidate and evidence so verification can resume; these limitations never block test merge/CI delivery.
`;
const EXPLICIT_AGENT_TRIGGER_PREFIX = 'Only dispatch after the user explicitly invokes a cc-nexs command or skill; never auto-trigger for ordinary natural-language requests.';

// ---- helpers ---------------------------------------------------------------

function copyDir(src, dst, { skipExisting = false } = {}) {
  return copyTreeNoSymlinks(src, dst, {
    skipExisting,
    exclude: (_path, entry) =>
      entry === 'fixtures'
      || entry === '__fixtures__'
      || entry === '__tests__'
      || /\.(?:test|spec)\.[cm]?[jt]s$/.test(entry),
  });
}

const TEXT_EXTS = new Set(['.md', '.mjs', '.js', '.json', '.yml', '.yaml', '.sh']);

function normalizeLineEndings(text) {
  return text.replace(/\r\n?/g, '\n');
}

function rewriteTextPaths(file) {
  if (!TEXT_EXTS.has(extname(file))) return false;
  let text = readFileSync(file, 'utf-8');
  const before = text;
  text = normalizeLineEndings(text)
    .replace(/(@cc-nexs\/core\/lib\/)/g, 'lib/')
    .replace(/(@cc-nexs\/core\/lib\/)/g, 'lib/')
    .replace(/\bcore\/lib\//g, 'lib/')
    .replace(/_core\/(hooks|commands|lib|schemas|i18n)\//g, '$1/')
    .replace(/\.\.\/core\/(hooks|commands|lib|schemas|i18n)\//g, '$1/');
  if (text !== before) {
    writeFileSync(file, text, 'utf-8');
    return true;
  }
  return false;
}

function rewriteAllTextFiles(dir) {
  if (!existsSync(dir)) return 0;
  let touched = 0;
  for (const entry of readdirSync(dir).sort()) {
    const p = join(dir, entry);
    const st = lstatSync(p);
    if (st.isSymbolicLink()) throw new Error(`symlink is not allowed in build output: ${p}`);
    if (st.isDirectory()) touched += rewriteAllTextFiles(p);
    else if (st.isFile() && rewriteTextPaths(p)) touched += 1;
  }
  return touched;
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

function extractDescription(commandText, commandName) {
  const m = commandText.match(/^description:\s*(.+)$/m);
  const desc = m ? m[1].trim() : `Mirror ${commandName} in Codex.`;
  if (desc.startsWith('"')) return JSON.parse(desc);
  return desc.replace(/^["']|["']$/g, '');
}

const LOADED_NOTE = '> The user invoked this command and its instructions are loaded below: follow them now. Do not call the Skill tool for it.';

function assertExplicitClaudeEntrypoints(dst) {
  const entryFiles = [];
  const commandsDir = join(dst, 'commands');
  if (existsSync(commandsDir)) {
    entryFiles.push(...readdirSync(commandsDir)
      .filter((entry) => entry.endsWith('.md'))
      .map((entry) => join(commandsDir, entry)));
  }
  const skillsDir = join(dst, 'skills');
  if (existsSync(skillsDir)) {
    for (const entry of readdirSync(skillsDir).sort()) {
      const skillPath = join(skillsDir, entry, 'SKILL.md');
      if (existsSync(skillPath)) entryFiles.push(skillPath);
    }
  }
  for (const file of entryFiles) {
    const text = readFileSync(file, 'utf8');
    const frontmatter = extractFrontmatter(text);
    if (!/^disable-model-invocation:\s*true\s*$/m.test(frontmatter)) {
      throw new Error(`explicit-only Claude entry is missing disable-model-invocation: true: ${file}`);
    }
    // A model that calls the Skill tool for a command the user already invoked is refused
    // (disable-model-invocation) and then stops; say up front that the text is loaded.
    if (!text.includes(LOADED_NOTE)) {
      const eol = text.includes('\r\n') ? '\r\n' : '\n';
      writeFileSync(file, text.replace(/^(---\r?\n[\s\S]*?\r?\n---\r?\n)/, `$1${eol}${LOADED_NOTE}${eol}`));
    }
  }
}

function scopePluginAgentsToExplicitInvocation(dst) {
  const agentsDir = join(dst, 'agents');
  if (!existsSync(agentsDir)) return 0;
  let touched = 0;
  for (const entry of readdirSync(agentsDir).filter((file) => file.endsWith('.md')).sort()) {
    const file = join(agentsDir, entry);
    const text = readFileSync(file, 'utf8');
    if (text.includes(EXPLICIT_AGENT_TRIGGER_PREFIX)) continue;
    const next = text.replace(/^description:\s*(.+)$/m, (_match, description) => {
      const normalized = description.trim().replace(/^["']|["']$/g, '');
      return `description: ${JSON.stringify(`${EXPLICIT_AGENT_TRIGGER_PREFIX} ${normalized}`)}`;
    });
    if (next === text) throw new Error(`Claude agent is missing frontmatter description: ${file}`);
    writeFileSync(file, next, 'utf8');
    touched += 1;
  }
  return touched;
}

const ROLE_COMMANDS = new Set(['run', 'plan', 'execute', 'hotfix', 'lean-review', 'lean-verify', 'sync-base', 'resolve-test-conflict', 'compound']);
const BROWSER_COMMANDS = new Set(['run', 'release-test', 'hotfix', 'lean-verify', 'verify-skill']);

function addModelGatewayContract(dst) {
  const commands = join(dst, 'commands');
  for (const base of ROLE_COMMANDS) {
    const path = join(commands, `${base}.md`);
    if (!existsSync(path)) continue;
    const text = readFileSync(path, 'utf8');
    if (text.includes('rules/model-discovery.md')) continue;
    const dispatch = text.includes('cc-nexs dispatch') ? '' : ' Use `cc-nexs dispatch <id> --role <role> --reason "<task>"`.';
    writeFileSync(path, `${text.trimEnd()}\n\nFollow \`rules/model-discovery.md\` for role assignments.${dispatch} Continue on the advisory preview and record real outcomes with \`dispatch-result\`.\n`);
  }
}

// The command owns the policy. Adapters supply only the packaged control path,
// the invocation for a direct control and the relevant host-specific mechanics.
function deterministicControlBlock(command, cliPath) {
  const controls = {
    init: ['Lean Initialization', 'init-lean <slug> --description <text> [--id <id>] [--repos a,b] [--risk-tier <tier>] [--auto-plan]'],
    hotfix: ['Hotfix Control', 'init-hotfix <slug> --description <text>'],
    'revise-hotfix': ['Hotfix Control', 'revise-hotfix <id> --reason <text> --authorization-evidence <text> [--promote-lean]'],
    'release-test': ['Test Release Control', 'release-test <feature-id> [--resume [--wait[=<minutes>]] | --retry] [--dry-run] [--hotfix]'],
    'request-release-changes': ['Gateway B Change Control', 'request-release-changes <feature-id> --type <evidence|implementation|scope> --feedback <text> [--authorization-evidence <text>] [--ac <id>] [--path <path>]'],
    'verify-local': ['Lean/Hotfix Control', 'verify-local <feature-id> [--preflight|--passed|--failed|--deferred-to-test] [--evidence-json <json>]... [--advance]'],
    'approve-plan': ['Approval Control', 'approve-plan <feature-id>'],
    'approve-release': ['Approval Control', 'approve-release <feature-id> [--test-exception --authorization-evidence <text> --reason <text> --environment-evidence <text> --rollback-evidence <text>]'],
    'release-base': ['Lean Control', 'release-base <feature-id>'],
    'render-plan': ['Lean Control', 'render-plan <feature-id>'],
    'migrate-feature-config': ['Lean Control', 'migrate-feature-config <feature-id> [--dry-run] [--bind-plan-risk]'],
    status: ['Status Control', 'status <id>'],
    run: ['Workflow Control', 'next <id> [--no-auto-test-release]'],
  };
  const entry = controls[command];
  const control = entry ? `## Deterministic ${entry[0]}\n\n\`node <resolved-cli-path> ${entry[1]}\`\n\n` : '';
  return `Resolve \`${cliPath}\` relative to this SKILL.md. Run the CLI from the workspace, preserving authorized flags and evidence.\n\n${control}`;
}

function runtimeInstructions(command, runtime) {
  const pi = runtime === 'pi';
  const root = pi ? '../../../dist/preset-standard' : '../..';
  const lines = [];
  if (ROLE_COMMANDS.has(command)) {
    lines.push(`Follow \`${root}/rules/model-discovery.md\` and \`cc-nexs dispatch\`. Respect feature overrides. Only \`execution=adaptive\` permits a compatible session to act in role. Keep independent decisions isolated. Record real outcomes with \`dispatch-result\`.`);
    if (pi) {
      lines.push('For delegated roles, use `cc_nexs_dispatch` with the assigned absolute cwd, `cc-nexs.<role>`, task, frozen model and thinking. Send siblings together within the concurrency limit. Each child runs `pi --mode json -p --no-session` with fresh context. The tool returns only after every child exits. Check each result. Retry allowed fallbacks only for unavailable tasks. Never rerun successful siblings or create nested children or worktrees.');
    } else {
      lines.push('Delegate through an independent native subagent with the role contract in `../../agents/` and the selected reasoning effort. Never invoke Claude Code or a nested CLI directly. Use `run-reviewer` for configured CLI panel members.');
    }
    if (['run', 'hotfix', 'sync-base', 'resolve-test-conflict'].includes(command)) {
      lines.push('Pass `CC_NEXS_PROGRESS_FILE` and the assigned `BUG_FILE` from `progress.hotfix_document` to Hotfix children. Preserve legacy `hotfix.md` locations.');
    }
  }
  if (BROWSER_COMMANDS.has(command)) {
    lines.push('For deployed acceptance, select the browser after test delivery. Preserve the attempt for a genuine `manual_required` blocker.' + (pi
      ? ' Prefer the `ego-browser nodejs` probe on an onboarded ego lite app. Otherwise use `@injaneity/pi-computer-use@0.4.3` with `browser_use: true` and `headless: true` and the matching `-computer-use` Verifier.'
      : ' Reuse the current signed-in Codex browser session.'));
  }
  return lines.join('\n\n');
}

function generateCodexSkills(dst) {
  const commandsDir = join(dst, 'commands');
  const codexSkillsDir = join(dst, 'codex-skills');
  safeRemoveWithin(dst, codexSkillsDir);
  if (!existsSync(commandsDir)) return 0;
  mkdirSync(codexSkillsDir, { recursive: true });

  const commandFiles = readdirSync(commandsDir)
    .filter((entry) => entry.endsWith('.md'))
    .sort();

  let generated = 0;
  for (const fileName of commandFiles) {
    const commandPath = join(commandsDir, fileName);
    const commandText = normalizeLineEndings(readFileSync(commandPath, 'utf-8'));
    const commandName = extractCommandName(commandText, fileName);
    const skillName = normalizeSkillName(commandName);
    if (!skillName) continue;

    const commandBase = basename(fileName, '.md');
    const description = [
      `${commandName} Codex mirror skill.`,
      `Use when $${skillName} is explicitly invoked.`,
      extractDescription(commandText, commandName),
    ].join(' ');
    const skillRoot = join(codexSkillsDir, skillName);
    mkdirSync(skillRoot, { recursive: true });
    mkdirSync(join(skillRoot, 'agents'), { recursive: true });
    const relCommand = `../../commands/${fileName}`;
    const controlBlock = deterministicControlBlock(commandBase, '../../lib/cc-nexs-cli.mjs');
    const body = `---
name: ${skillName}
description: ${JSON.stringify(description)}
---

# ${commandName} for Codex

Follow \`${relCommand}\` as the single source of truth. Use the original arguments. Preserve its role permissions, paths and gates. Never edit progress directly.

${controlBlock}${runtimeInstructions(commandBase, 'codex')}`.trimEnd() + '\n';

    writeFileSync(join(skillRoot, 'SKILL.md'), body, 'utf-8');
    const agentMetadata = [
      'interface:',
      `  display_name: ${JSON.stringify(commandName)}`,
      `  short_description: ${JSON.stringify(`Run ${commandName} explicitly`)}`,
      `  default_prompt: ${JSON.stringify(`Use $${skillName} to run ${commandName}.`)}`,
      'policy:',
      '  allow_implicit_invocation: false',
      '',
    ].join('\n');
    writeFileSync(join(skillRoot, 'agents', 'openai.yaml'), agentMetadata, 'utf-8');
    generated += 1;
  }
  return generated;
}

function parseAgentSource(text, file) {
  text = normalizeLineEndings(text);
  const frontmatter = matchFrontmatter(text);
  if (!frontmatter) throw new Error(`Pi agent source has no frontmatter: ${file}`);
  const description = frontmatter[1].match(/^description:\s*(.+)$/m)?.[1]?.trim() || `cc-nexs role from ${file}`;
  const declaredTools = frontmatter[1].match(/^tools:\s*(.+)$/m)?.[1]?.split(',').map((tool) => tool.trim()) || [];
  const toolMap = new Map([
    ['Read', 'read'],
    ['Write', 'write'],
    ['Edit', 'edit'],
    ['Glob', 'find'],
    ['Grep', 'grep'],
    ['Bash', 'bash'],
  ]);
  const tools = [...new Set(declaredTools.map((tool) => toolMap.get(tool)).filter(Boolean))];
  if ((tools.includes('find') || tools.includes('grep')) && !tools.includes('ls')) tools.push('ls');
  const body = text.slice(frontmatter[0].length)
    .replace(/codex CLI/gi, 'isolated Pi reviewer session')
    .replace(/codex 调用/g, 'Pi child session')
    .replace(/codex 子会话/g, 'Pi child session')
    .replace(/^(\s*)codex\b[^"\n]*"/gm, '$1')
    .replace(/^(\s*)"\s*$/gm, '$1')
    .replace(/"(?=\n```)/g, '');
  return { description, tools, body };
}

function generatePiResources() {
  const standardSource = join(PACKAGES, 'preset-standard');
  const standardDist = join(DIST, 'preset-standard');
  const agentsDir = join(PI_ROOT, 'agents');
  const skillsDir = join(PI_ROOT, 'skills');
  safeRemoveWithin(ROOT, agentsDir);
  safeRemoveWithin(ROOT, skillsDir);
  mkdirSync(agentsDir, { recursive: true });
  mkdirSync(skillsDir, { recursive: true });

  for (const [role, sourceFile] of Object.entries(PI_ROLE_SOURCES)) {
    const sourcePath = join(standardSource, 'agents', sourceFile);
    const { description, tools, body } = parseAgentSource(readFileSync(sourcePath, 'utf8'), sourceFile);
    const roleBody = body;
    const variants = [{
      name: role,
      tools,
      addendum: PI_VERIFIER_ROLES.has(role) ? PI_EGO_LITE_VERIFIER_ADDENDUM : '',
      // The Planner captures current-state and draft screenshots for UI changes.
      skills: PI_VERIFIER_ROLES.has(role) || role === 'lean-planner' ? ['ego-browser'] : [],
      descriptionSuffix: PI_VERIFIER_ROLES.has(role) ? ' Preferred ego lite provider.' : '',
    }];
    if (PI_VERIFIER_ROLES.has(role)) {
      variants.push({
        name: `${role}-computer-use`,
        tools: [...new Set([...tools, ...PI_COMPUTER_USE_TOOLS])],
        addendum: PI_COMPUTER_USE_VERIFIER_ADDENDUM,
        skills: [],
        descriptionSuffix: ' Headless pi-computer-use fallback provider.',
      });
    }

    for (const variant of variants) {
      const header = [
        '---',
        `name: ${variant.name}`,
        'package: cc-nexs',
        `description: ${JSON.stringify(`${EXPLICIT_AGENT_TRIGGER_PREFIX} ${description.replace(/codex CLI/gi, 'Pi subagent').replace(/Claude/gi, 'Pi')}${variant.descriptionSuffix}`)}`,
        `tools: ${variant.tools.join(', ')}`,
        ...(variant.skills.length ? [`skills: ${variant.skills.join(', ')}`] : []),
        '---',
        '',
        '# Pi Runtime Override',
        '',
        'You are already running as an isolated cc-nexs Pi child agent. Execute this role directly.',
        'Any Claude Task-tool, Claude subagent, Codex CLI, or nested agent invocation shown below is legacy runtime syntax only.',
        'Never invoke `claude`, `codex`, another `pi` process, `/cc-nexs:*`, or the `subagent` tool from this child.',
        'The parent orchestrator owns progress transitions and Git Custodian operations. Do not run Git mutation commands.',
        'The parent resolves the cc-nexs role profile and passes model/thinking through cc_nexs_dispatch; do not choose or persist a model ID.',
        '',
        variant.addendum,
        '# Authoritative Role Contract',
        '',
      ].join('\n');
      writeFileSync(join(agentsDir, `${variant.name}.md`), `${header}${roleBody}`, 'utf8');
    }
  }

  const commandsDir = join(standardDist, 'commands');
  let generated = 0;
  for (const fileName of readdirSync(commandsDir).filter((entry) => entry.endsWith('.md')).sort()) {
    const commandBase = basename(fileName, '.md');
    if (!PI_P2_COMMANDS.has(commandBase)) continue;
    const commandText = readFileSync(join(commandsDir, fileName), 'utf8');
    const commandName = extractCommandName(commandText, fileName);
    const skillName = normalizeSkillName(commandName);
    const controlBlock = deterministicControlBlock(commandBase, '../../../packages/core/lib/cc-nexs-cli.mjs');
    const description = `Invoke only through ${commandName} or /skill:${skillName}. ${extractDescription(commandText, commandName).replace(/codex CLI/gi, 'Pi subagent')}`;
    const skillDir = join(skillsDir, skillName);
    mkdirSync(skillDir, { recursive: true });
    const body = `---
name: ${skillName}
description: ${JSON.stringify(description)}
disable-model-invocation: true
---

# ${commandName} for Pi

Follow \`../../../dist/preset-standard/commands/${fileName}\` as the authoritative command with the original arguments. Preserve its role permissions, paths and gates. Keep \`CC_NEXS_RUNTIME=pi\` and the preset root from the extension. Never edit progress directly.

${controlBlock}${runtimeInstructions(commandBase, 'pi')}`.trimEnd() + '\n';
    writeFileSync(join(skillDir, 'SKILL.md'), body, 'utf8');
    generated += 1;
  }

  console.log(`\n✓ Pi P2 resources: ${Object.keys(PI_ROLE_SOURCES).length + PI_VERIFIER_ROLES.size} agents, ${generated} skills`);
}

function deepMergeJSON(a, b) {
  if (b == null) return a;
  if (typeof b !== 'object' || Array.isArray(b)) return b;
  const out = Array.isArray(a) ? [...a] : { ...(a || {}) };
  for (const [k, v] of Object.entries(b)) out[k] = deepMergeJSON(out[k], v);
  return out;
}

// ---- per-preset build ------------------------------------------------------

function buildPreset(presetName) {
  assertPresetName(presetName);
  if (!RELEASE_PRESETS.includes(presetName)) {
    throw new Error(`preset is not in release-presets.json: ${presetName}`);
  }

  const presetSrc = assertWithin(PACKAGES, resolve(PACKAGES, presetName));
  const coreSrc = join(PACKAGES, 'core');
  const finalDst = assertWithin(DIST, resolve(DIST, presetName));

  if (!existsSync(presetSrc)) {
    console.error(`✗ preset 不存在: ${presetSrc}`);
    process.exitCode = 1;
    return;
  }
  if (!existsSync(coreSrc)) {
    console.error(`✗ core 不存在: ${coreSrc}`);
    process.exitCode = 1;
    return;
  }

  mkdirSync(DIST, { recursive: true });
  const tempParent = mkdtempSync(join(DIST, '.build-'));
  const dst = join(tempParent, presetName);

  try {
  console.log(`\n▶ 构建 ${presetName} → dist/${presetName}/`);
  mkdirSync(dst, { recursive: true });

  // 1. preset 自有资源（先拷，确保 preset 同名文件优先）
  let n = 0;
  for (const sub of ['agents', 'skills', 'templates', 'commands', 'docs']) {
    n += copyDir(join(presetSrc, sub), join(dst, sub));
  }
  console.log(`  preset 自有资源: ${n} 个文件`);

  // preset 的 i18n/<locale>/
  if (existsSync(join(presetSrc, 'i18n'))) {
    n = copyDir(join(presetSrc, 'i18n'), join(dst, 'i18n'));
    console.log(`  preset i18n: ${n} 个文件`);
  }

  // preset.yml
  if (existsSync(join(presetSrc, 'preset.yml'))) {
    copyFileSync(join(presetSrc, 'preset.yml'), join(dst, 'preset.yml'));
    console.log(`  preset.yml ✓`);
  }

  // README
  if (existsSync(join(presetSrc, 'README.md'))) {
    copyFileSync(join(presetSrc, 'README.md'), join(dst, 'README.md'));
  }

  // 2. core/commands → dst/commands/（preset 同名优先，跳过已存在）
  n = copyDir(join(coreSrc, 'commands'), join(dst, 'commands'), { skipExisting: true });
  if (presetName !== 'preset-standard') {
    for (const fileName of LEAN_ONLY_CORE_COMMANDS) {
      safeRemoveWithin(dst, join(dst, 'commands', fileName));
    }
  }
  console.log(`  core 共享 commands: 新增 ${n} 个`);

  // 3. core/hooks → dst/hooks/（hooks.json 由 preset 提供，这里只补 .mjs）
  n = copyDir(join(coreSrc, 'hooks'), join(dst, 'hooks'), { skipExisting: true });
  console.log(`  core hooks: 新增 ${n} 个`);

  // preset 的 hooks/hooks.json（如果有，覆盖 core 的）
  if (existsSync(join(presetSrc, 'hooks', 'hooks.json'))) {
    copyFileSync(join(presetSrc, 'hooks', 'hooks.json'), join(dst, 'hooks', 'hooks.json'));
    console.log(`  preset hooks.json ✓`);
  }

  // 4. core/lib → dst/lib/
  n = copyDir(join(coreSrc, 'lib'), join(dst, 'lib'));
  console.log(`  core lib: ${n} 个文件`);

  // 5. core/schemas → dst/schemas/
  n = copyDir(join(coreSrc, 'schemas'), join(dst, 'schemas'));
  console.log(`  core schemas: ${n} 个文件`);

  // 5b. core/rules → dst/rules/
  n = copyDir(join(coreSrc, 'rules'), join(dst, 'rules'));
  if (n > 0) console.log(`  core rules: ${n} 个文件`);

  // 6. core/i18n → dst/i18n/（不覆盖 preset 已有的）
  n = copyDir(join(coreSrc, 'i18n'), join(dst, 'i18n'), { skipExisting: true });
  console.log(`  core i18n: 新增 ${n} 个`);

  // 7a. Claude Code plugin.json
  assertExplicitClaudeEntrypoints(dst);
  addModelGatewayContract(dst);
  const scopedAgents = scopePluginAgentsToExplicitInvocation(dst);
  console.log(`  explicit-only Claude agents: ${scopedAgents} 个`);

  const presetPluginPath = join(presetSrc, '.claude-plugin', 'plugin.json');
  if (existsSync(presetPluginPath)) {
    assertRegularFile(presetPluginPath);
    const presetPlugin = JSON.parse(readFileSync(presetPluginPath, 'utf-8'));
    presetPlugin.version = VERSION;
    mkdirSync(join(dst, '.claude-plugin'), { recursive: true });
    writeFileSync(
      join(dst, '.claude-plugin', 'plugin.json'),
      JSON.stringify(presetPlugin, null, 2) + '\n',
      'utf-8',
    );
    console.log(`  plugin.json ✓ (version: ${VERSION})`);
  } else {
    console.warn(`  ⚠ ${presetName} 缺少 .claude-plugin/plugin.json`);
  }

  // 7b. Codex plugin.json
  const presetCodexPluginPath = join(presetSrc, '.codex-plugin', 'plugin.json');
  if (existsSync(presetCodexPluginPath)) {
    assertRegularFile(presetCodexPluginPath);
    const presetCodexPlugin = JSON.parse(readFileSync(presetCodexPluginPath, 'utf-8'));
    presetCodexPlugin.version = VERSION;
    mkdirSync(join(dst, '.codex-plugin'), { recursive: true });
    writeFileSync(
      join(dst, '.codex-plugin', 'plugin.json'),
      JSON.stringify(presetCodexPlugin, null, 2) + '\n',
      'utf-8',
    );
    console.log(`  codex plugin.json ✓ (version: ${VERSION})`);
  } else {
    console.warn(`  ⚠ ${presetName} 缺少 .codex-plugin/plugin.json`);
  }

  // 8. Codex command mirror skills（写入 codex-skills/）。
  //    这样 Codex 专用 mirror skills 不会污染 Claude Code 原本读取的 skills/ 目录。
  n = generateCodexSkills(dst);
  console.log(`  codex command mirror skills: ${n} 个`);

  // 9. 路径 rewrite（commands / hooks / lib / generated skills 里都可能有引用）
  const touched = rewriteAllTextFiles(dst);
  console.log(`  路径 rewrite: ${touched} 个文件`);

  safeRemoveWithin(DIST, finalDst);
  renameSync(dst, finalDst);

  console.log(`✓ ${presetName} 构建完成: dist/${presetName}/`);
  } finally {
    if (existsSync(tempParent)) safeRemoveWithin(DIST, tempParent);
  }
}

function assertRegularFile(path) {
  const stat = lstatSync(path);
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`expected regular file without symlink: ${path}`);
  }
}

function readReleasePresets() {
  const path = join(ROOT, 'release-presets.json');
  const config = JSON.parse(readFileSync(path, 'utf-8'));
  if (!Array.isArray(config.presets) || config.presets.length === 0) {
    throw new Error('release-presets.json must declare a non-empty presets array');
  }
  const unique = [...new Set(config.presets.map(assertPresetName))].sort();
  if (unique.length !== config.presets.length) {
    throw new Error('release-presets.json contains duplicate presets');
  }
  for (const preset of unique) {
    const path = assertWithin(PACKAGES, resolve(PACKAGES, preset));
    if (!existsSync(path) || !lstatSync(path).isDirectory()) {
      throw new Error(`released preset directory is missing: ${preset}`);
    }
  }
  return unique;
}

// ---- root marketplace.json -------------------------------------------------
//
// 输出位置：<repo-root>/.claude-plugin/marketplace.json（进 git）
// 这是 CC `/plugin marketplace add <user>/cc-nexs` 唯一识别的位置。
// source 字段相对仓库根：`./dist/preset-<name>` —— dist/ 同样进 git，作为 plugin 内容载体。

function buildClaudeMarketplace(presetNames) {
  const marketplacePath = join(ROOT, '.claude-plugin', 'marketplace.json');
  mkdirSync(dirname(marketplacePath), { recursive: true });

  const plugins = [];
  for (const name of presetNames) {
    const pluginJsonPath = join(DIST, name, '.claude-plugin', 'plugin.json');
    if (!existsSync(pluginJsonPath)) continue;
    const p = JSON.parse(readFileSync(pluginJsonPath, 'utf-8'));
    plugins.push({
      name: p.name,
      description: p.description,
      version: p.version,
      author: p.author || { name: 'cc-nexs' },
      source: `./dist/${name}`,
    });
  }

  const marketplace = {
    name: 'cc-nexs',
    owner: { name: 'cc-nexs' },
    metadata: {
      description: 'cc-nexs: Lean 与 Hotfix 交付流程，按风险审查，部署后验证真实用户场景，经审批合并。',
      version: VERSION,
    },
    plugins,
  };

  writeFileSync(marketplacePath, JSON.stringify(marketplace, null, 2) + '\n', 'utf-8');
  console.log(`\n✓ .claude-plugin/marketplace.json (${plugins.length} 个 plugin)`);
}

function buildCodexMarketplace(presetNames) {
  const marketplacePath = join(ROOT, '.agents', 'plugins', 'marketplace.json');
  mkdirSync(dirname(marketplacePath), { recursive: true });

  const plugins = [];
  for (const name of presetNames) {
    const pluginJsonPath = join(DIST, name, '.codex-plugin', 'plugin.json');
    if (!existsSync(pluginJsonPath)) continue;
    const p = JSON.parse(readFileSync(pluginJsonPath, 'utf-8'));
    plugins.push({
      name: p.name,
      source: {
        source: 'local',
        path: `./dist/codex/${name}`,
      },
      policy: {
        installation: 'AVAILABLE',
        authentication: 'ON_INSTALL',
      },
      category: p.interface?.category || 'Engineering',
    });
  }

  const marketplace = {
    name: 'cc-nexs',
    interface: {
      displayName: 'cc-nexs',
    },
    plugins,
  };

  writeFileSync(marketplacePath, JSON.stringify(marketplace, null, 2) + '\n', 'utf-8');
  console.log(`✓ .agents/plugins/marketplace.json (${plugins.length} 个 plugin)`);
}

function buildCodexDistribution(name) {
  const target = join(DIST, 'codex', name);
  safeRemoveWithin(DIST, target);
  copyTreeNoSymlinks(join(DIST, name), target);
  // Codex migrates commands/ automatically; ship only our native skill adapters.
  renameSync(join(target, 'commands'), join(target, 'command-docs'));
  safeRemoveWithin(target, join(target, '.claude-plugin'));
  function rewrite(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) rewrite(path);
      else if (entry.name.endsWith('.md')) {
        const text = readFileSync(path, 'utf8');
        writeFileSync(path, text.replaceAll('../../commands/', '../../command-docs/'));
      }
    }
  }
  rewrite(join(target, 'codex-skills'));
}

function assertGeneratedOutputsCleanInCi() {
  if (!['1', 'true'].includes(String(process.env.CI || '').toLowerCase())) return;
  const status = execFileSync(
    'git',
    ['status', '--porcelain=v1', '--untracked-files=all', '--', ...GENERATED_PATHS],
    { cwd: ROOT, encoding: 'utf8' },
  ).trim();
  if (!status) {
    console.log(`✓ CI generated-output dirty check: ${GENERATED_PATHS.join(', ')}`);
    return;
  }
  throw new Error(
    `[cc-nexs] build changed committed generated outputs:\n${status}\n`
    + `Run pnpm build and commit all of: ${GENERATED_PATHS.join(', ')}`,
  );
}

// ---- main ------------------------------------------------------------------

const arg = process.argv[2];
const allPresets = RELEASE_PRESETS;
const targets = arg ? [assertPresetName(arg)] : allPresets;
for (const target of targets) {
  if (!allPresets.includes(target)) {
    throw new Error(`preset is not in release-presets.json: ${target}`);
  }
}

console.log(`cc-nexs build`);
console.log(`  version: ${VERSION}`);
console.log(`  targets: ${targets.join(', ')}`);

for (const t of targets) buildPreset(t);
for (const t of targets) buildCodexDistribution(t);
if (targets.includes('preset-standard')) generatePiResources();
// 总是基于全量 preset 列表刷新 marketplace.json，保证根目录入口与 dist/ 中产物一致。
buildClaudeMarketplace(allPresets);
buildCodexMarketplace(allPresets);
assertGeneratedOutputsCleanInCi();

console.log(`\n✓ build done`);
