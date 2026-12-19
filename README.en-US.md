# cc-nexs

[English](./README.en-US.md) · [繁體中文（台灣）](./README.zh-TW.md)

> A multi-role, state-machine-driven development workflow framework for Claude Code / Codex / Pi. The source is maintained as a monorepo, and release artifacts are distributed through each runtime's native extension mechanism.

![cc-nexs Lean workflow](./docs/assets/cc-nexs-workflow.svg)

## What This Is

The development workflow SOP is split into two layers:

- **`packages/core/`** — the shared framework. State machine engine, role registration, reviewer tool adaptation, cross-platform hooks, i18n, shared commands.
- **`packages/preset-*/`** — project presets. They declare which roles are enabled, which tools are used, which stack checks run, and which templates are loaded.

Source stays easy to maintain (monorepo) while distribution artifacts stay flat (each preset is materialized into `dist/`, self-contained and installable); `pnpm build` materializes the core contents into each preset's dist directory. Claude Code and Codex use the dist plugin; Pi uses the root package manifest, extensions, skills, and package agents, but all three share the same command SOP.

## Current Presets

| Preset | Use case | Roles | Tools | Language |
|--------|---------|------|------|------|
| `preset-standard` | General multi-repo projects; the concrete tech stack is injected by a private overlay | **lean** requirements and **hotfix** repairs | Each Lean/Hotfix role can configure its model and effort/thinking; the public preset does not pin model IDs | English |

To add a preset, follow [docs/extending-presets.md](./docs/extending-presets.md). For modes and role selection, see [docs/role-map.md](./packages/preset-standard/docs/role-map.md) in `preset-standard`.

Use Lean for new requirements. The Planner drafts a plan or normalizes a supplied file with `/cc-nexs:plan <id> --from <file>`. Each acceptance criterion needs a task and a local check (LV), a deployed check (TV), or both. The plan as a whole needs local verification and at least one real user journey in test. For example, prove configuration rollback locally and exercise the official SDK through polling and the final result in test.

Gateway A binds the requirements and plan. Low and medium risk can record a skipped review. High and critical risk require an independent fact check, with one revision if blocked. Explicit `--auto-plan` is limited to eligible low/medium fast-track plans without sensitive paths.

Use `cc-nexs environment <id>` while planning. It lists worktrees, cached test-branch lag, configured capabilities and guide locations. Confirm the intended target, test account access, credits, fixtures, cleanup and authorized operations. Cached Git data can be stale. Target switches still require authorization. Maintain the project guide with `/cc-nexs:verify-skill`.

Implement in the assigned worktrees, run focused local checks and complete any required Review before deploying to test. Use `release-test <id> --resume --wait` for pending CI on the existing attempt. Verify the serving revision, including replicas during rollout. Use `verify-guides <id>` to find the guides and feature maps for the candidate. Verify the real consumer through its final observable result. Record each check with `--evidence-json`. Local passes, fresh test observations, carried results and explicit user waivers are counted separately. An infrastructure deferral needs a fresh passing result for that check in test. Compile, type and lint checks cannot be deferred.

A single independent Verifier is the default. Configured panels use `verify.strategy: full` for independent execution of all required checks or `complementary` to divide scenarios while covering the complete set. Another Verifier must independently rerun a lone failure. After repair, repeat failed, blocked, affected and smoke checks. An unaffected pass can carry with its previous attempt ID and justification on the same approved scope and target.

With `review.policy: risk`, high/critical Lean plans and changes to sensitive paths require an independent code Review before test. The controller evaluates the full candidate diff from the assigned base, including earlier commits and both sides of renames. Hotfix P0/P1 require Review. P2/P3 normally proceed to test. `review.policy: always` requires Review for every candidate.

Reviewers work independently on the same brief. A Judge reruns reported P0/P1 failures. A previous Lean Review can carry if all blocking finding IDs have passing checks and the repair touched no sensitive paths. Otherwise the Reviewer checks the delta. Each blocked Review or failed test returns the candidate to the Developer for repair. Gateway B binds the exact candidate, applicable Review and test evidence before the base merge. A real human-input blocker preserves the deployment for resumption. See [the workflow](./packages/preset-standard/docs/workflow.md) for the evidence format and exceptions.

The review and verification panels live in `cc-nexs.config.yml` or `.cc-nexs/overlay.yml`; without them, one native reviewer and one Verifier use their roles' routing:

```yaml
review:
  panel:
    - id: r1
      profile: review          # native subagent on a model profile
    - id: gpt
      executor: codex-cli      # codex-cli | claude-cli | agy-cli | dsh-cli | pi-cli
      model: gpt-6-astra
  skills:
    - .cc-nexs/review-skills/api-contracts
```

To give each runtime its own reviewers, key the panel by runtime (`panel: { claude: [...], codex: [...], pi: [...] }`); a runtime without a list gets the single native reviewer. The same keys control when a Review runs and who verifies:

```yaml
review:
  policy: risk                 # risk (default) | always
  required_paths:              # extra repository-relative globs that require a Review
    - src/lib/public-apis/**
verify:
  strategy: full               # complementary divides journeys across the panel
  panel:                       # omit for a single Verifier
    - id: v1                   # role routing
    - id: v2
      profile: acceptance-alt  # or model: <id>
workflow:
  delegation: adaptive         # isolated always starts a separate role session
  local_verify:
    heavy:                     # cc-nexs heavy -- <command>: workspace-wide slots for builds/tests/dev servers
      slots: 2
      node_max_old_space_mb: 4096
      java_max_heap: 2g
```

In `.cc-nexs/workspace.yml`, a repository's `test_keep_target: [<globs>]` names generated files whose test-branch side wins a test integration conflict.

Lean/Hotfix models use risk-driven routing. The effective precedence is: public preset < private overlay < project `cc-nexs.config.yml.models` < feature profiles/routing < matched routing rules < explicit overrides in feature `models.roles`. New feature templates no longer generate `models.roles`, so everyday project configuration actually takes effect.

Under `risk_tier:auto`, Lean takes its value from the plan risk bound at Gateway A, and Hotfix infers it from the bound P0/P1/P2/P3 severity. When a historical Gateway A lacks the risk field, the value is derived only from an approved scope whose hash matches exactly; if that cannot be proven, the tier is conservatively raised to `high` and never silently falls back to `medium`. The public rules automatically switch the Planner/Reviewer for Lean `high|critical` and the Reviewer for Hotfix P0/P1 to `escalated`. The public `escalated` profile remains provider-neutral `inherit + xhigh`; to switch to an actual high-capability model, a project should override the same-named profile in its private configuration:
```yaml
models:
  profiles:
    daily-development:
      claude:
        model: inherit
        effort: medium
      codex:
        model: inherit
        effort: medium
      pi:
        model: inherit
        effort: medium
    daily-review:
      claude:
        model: inherit
        effort: high
      codex:
        model: inherit
        effort: high
      pi:
        model: inherit
        effort: high
        fallback_models: []
    escalated:
      claude:
        model: your-strong-claude-model
        effort: xhigh
      codex:
        model: your-strong-codex-model
        effort: xhigh
      pi:
        model: your-provider/strong-model
        thinking: xhigh
  roles:
    lean-developer: daily-development
    lean-reviewer: daily-review
```
Projects can continue to configure a low-budget everyday profile for Planner, Developer, Reviewer, and Verifier separately; only roles that match a risk rule are upgraded. An explicit feature profile remains the final human decision, and `models.routing.enabled: false` explicitly disables automatic routing. All three hosts always use an independent Reviewer session.

Before configuring a specific model, you must defer to the host's native subagent override capability; a model appearing in the top-level catalog does not mean the current native-agent dispatch will necessarily allow it.

Note: `models.routing.rules` is an ordered array, and later matching rules override earlier matching rules; once an overlay/project/feature declares this array, it replaces the lower-level array as a whole rather than appending by `id`. When only overriding profiles/roles, do not redeclare rules.

The default `models.roles` already generated by legacy Lean/Hotfix features will shadow the project configuration; preview safely before migrating:
```text
/cc-nexs:migrate-feature-config <id> --dry-run
/cc-nexs:migrate-feature-config <id>
/cc-nexs:migrate-feature-config <id> --dry-run --bind-plan-risk
/cc-nexs:migrate-feature-config <id> --bind-plan-risk
```
Migration only removes complete default mappings that structurally and exactly match the old template; any custom role/profile/routing is preserved. `--bind-plan-risk` is a separate opt-in: it only backfills hash-verified concrete risks into the legacy Gateway A and records a migration event; stale/missing/ambiguous scopes are rejected for writing.

Run `cc-nexs dispatch` for role selection even when the host has no plugin-root variable. The packaged CLI can locate its bundled preset. For routine work, `execution=adaptive` allows the session to act as Planner or authorized Developer if it can honor the same role permissions, model and effort. Independent assessments, parallel work, explicit overrides, high-risk roles and repairs stay isolated. Claude Code and Codex use native agents for delegated work. Pi uses one `cc_nexs_dispatch` child per delegated task and retries only an unavailable executor.

## Directory Structure
```
cc-nexs/
├── packages/                       source (monorepo)
│   ├── core/                       shared framework
│   │   ├── commands/               shared orchestrator commands (run/approve-plan/status/release)
│   │   ├── lib/                    Node.js framework code
│   │   ├── hooks/                  cross-platform .mjs hooks
│   │   ├── schemas/                preset / workspace / overlay / progress.json v2 Schema
│   │   └── i18n/{zh-CN,en-US}.json
│   │
│   ├── preset-standard/            Lean + Hotfix preset (English)
│   │   ├── .claude-plugin/plugin.json
│   │   ├── .codex-plugin/plugin.json
│   │   ├── preset.yml
│   │   ├── agents/                 Lean, Hotfix, and Compound role definitions
│   │   ├── commands/               preset-owned phase commands (init/plan/execute/lean-review/lean-verify/hotfix)
│   │   ├── skills/ × 4
│   │   ├── docs/                   preset architecture / workflow / role-map
│   │   ├── templates/              localized Lean, Hotfix, and solution templates
│   │   └── hooks/hooks.json        hook registration (implementation scripts come from core)
│
├── scripts/
│   └── build.mjs                   build script: materialize core into each preset
│
├── .claude-plugin/                 Claude Code marketplace
│   └── marketplace.json
│
├── .agents/plugins/                Codex marketplace
│   └── marketplace.json
│
├── dist/                           build artifacts (**committed to git** so GitHub / Codex marketplace can install the plugin directly)
│   ├── preset-standard/            flat self-contained plugin
│   │   ├── .claude-plugin/plugin.json
│   │   ├── .codex-plugin/plugin.json
│   │   ├── commands/               preset + core commands materialized together
│   │   ├── agents/
│   │   ├── skills/                 Claude Code native skills (kept out of the Codex mirror to avoid polluting Claude)
│   │   ├── codex-skills/           Codex command mirror skills
│   │   ├── docs/
│   │   ├── templates/
│   │   ├── hooks/                  *.mjs（from core）+ hooks.json（from preset）
│   │   ├── lib/                    materialized core/lib
│   │   ├── schemas/                materialized core/schemas
│   │   └── i18n/                   merged core + preset
│
├── examples/
│   └── using-preset-standard/      example project
│
├── docs/
│   ├── architecture.md             core × preset relationship
│   ├── codex-plugin.md             Codex plugin installation and replication guide
│   ├── pi-plugin.md                Pi P2 installation, model isolation, and support boundaries
│   └── extending-presets.md        new preset guide
├── pi/
│   ├── extensions/cc-nexs.ts       Pi slash command + child role guard
│   ├── skills/                      lean + hotfix P2 command mirrors
│   └── agents/                      Pi role prompts and tools for cc_nexs_dispatch
│
├── pnpm-workspace.yaml
└── package.json
```
## Build
```bash
pnpm build             # build all presets
pnpm build:codex       # same as build; explicitly refresh Codex plugin artifacts
pnpm build:standard    # build preset-standard only
pnpm validate:claude   # validate Claude Code marketplace / install script entry points / skill isolation
pnpm validate:codex    # validate Codex manifest / marketplace / command mirror skills
pnpm validate:pi       # validate Pi package / P2 skills / package agents / no fixed models
pnpm validate:sop      # validate key document anchors and mirror contracts for lean / plan review / hotfix
pnpm smoke:claude-install # smoke-test local Claude Code installation with a temporary HOME; do not touch the real ~/.claude
pnpm smoke:pi-install  # verify local Pi package registration with a temporary PI_CODING_AGENT_DIR
pnpm validate:plugins  # validate Claude Code + Codex plugin artifacts and installation shapes
pnpm clean             # delete dist
```
What build does:

1. Copies the preset's own `commands / agents / skills / docs / templates / preset.yml / i18n` into `dist/<preset>/`
2. Materializes `core/commands` and `core/hooks` into `dist/<preset>/`; **same-named preset files take precedence** (they are not overwritten)
3. Copies `core/lib`, `core/schemas`, and `core/i18n` into `dist/<preset>/`
4. Rewrites paths in text files: `core/lib/X` → `lib/X`, `_core/X` → `X`, `../core/X` → `X`
5. Automatically generates `.claude-plugin/marketplace.json`, listing every preset as a Claude Code plugin
6. Automatically generates `.agents/plugins/marketplace.json`, listing every preset as a Codex plugin
7. Generates `codex-skills/` for Codex: each `commands/*.md` produces a `$cc-nexs-*` mirror skill that still points back to the original command document; the original `skills/` are not written into the Codex mirror, so the Claude Code plugin is not affected
8. Generates lean + hotfix command skills and package-qualified role agents for Pi

`dist` is the actual plugin carrier. Claude Code reads `.claude-plugin/marketplace.json`; Codex reads `.agents/plugins/marketplace.json`. Both point to the same set of `dist/preset-*`. Entry points on all three platforms are explicit-trigger only: ordinary natural-language development requests will not automatically enable cc-nexs.

## Installation

### Local installation for Codex
```bash
cd /path/to/cc-nexs
pnpm install:local:codex
```
This runs:

1. `pnpm build`
2. `pnpm validate:plugins`
3. Sync `dist/preset-*` to `~/.codex/plugins/cache/cc-nexs/`
4. `codex plugin marketplace add /path/to/cc-nexs`
5. Enable `cc-nexs@cc-nexs` in `~/.codex/config.toml`

Then restart Codex or open a new thread. You can check whether `cc-nexs@cc-nexs` is enabled in `/plugins`; before hooks run for the first time, you need to review + trust them in `/hooks`.

Codex uses an explicit skill entry point; each mirror skill's `agents/openai.yaml` sets `policy.allow_implicit_invocation: false`, so it does not enter the default model context. `/cc-nexs:*` serves only as a compatibility text hint, not an executable shell/slash command:
```text
$cc-nexs-init "requirement description"             # defaults to lean
$cc-nexs-plan 01
$cc-nexs-approve-plan 01
$cc-nexs-run 01
$cc-nexs-approve-release 01
$cc-nexs-release-base 01
$cc-nexs-release-test 01
$cc-nexs-hotfix "symptom description" --repos=api  # automatically creates a Hotfix branch and BUG document without consuming a requirement number
```
The Codex-side implementation approach is command mirror skills. `$cc-nexs-run` reads `commands/run.md` as the single source of truth, so the document write locations and state machine logic for lean / hotfix do not diverge. The approval skill calls the deterministic `cc-nexs` controller and does not modify progress manually. See [docs/codex-plugin.md](./docs/codex-plugin.md) for details.

### Claude Code local development (one command)
```bash
cd /path/to/cc-nexs
pnpm install:local              # equivalent to: build + copy to ~/.claude/plugins/cache/
```
`install:local` does the following:

1. Run `build` to produce `dist/preset-<name>/`
2. **Actually copy** it to `~/.claude/plugins/cache/cc-nexs/cc-nexs/<version>/` (no symlink — Claude Code cleans up non-standard cache during startup)
3. Sync `~/.claude/plugins/installed_plugins.json` metadata
4. Verify that the plugin is enabled in `~/.claude/settings.json`

Restart Claude Code after this and it takes effect. After changing source later, just run `pnpm install:local` once more. Claude Code's commands and native skills both set `disable-model-invocation: true`; they run only when the user types `/cc-nexs:*` or an explicit skill command. The routing description for role agents is likewise limited to accepting dispatch only from an explicitly started cc-nexs parent flow.

### Pi P2 Installation

Pi currently has experimental P2 support, with a commitment to the `preset-standard` lean and hotfix flows. Public GitHub installation:
```bash
# macOS preferred provider (open ego lite after installation for first-run setup)
npx skills add citrolabs/ego-lite
# fallback when Windows or ego lite is unavailable
pi install git:github.com/injaneity/pi-computer-use@v0.4.3
pi install git:github.com/<github-owner>/cc-nexs
```
The computer-use fallback must be enabled in the project's `.pi/computer-use.json` (or the global configuration) with `{"browser_use":true,"headless":true}`. Here, headless means no taking over foreground focus, physical keyboard/mouse, or cursor; Windows still requires an interactive desktop session and an already-open browser window.

When developing or debugging from this repository, use the local installation:
```bash
pnpm install
pnpm install:local:pi
```
Pi does not invoke the Codex CLI. The generated Pi skills set `disable-model-invocation: true`, are hidden from the system prompt, and can only be invoked explicitly via `/cc-nexs:*` or `/skill:cc-nexs-*`. Lean roles resolve `model`, `thinking`, and `fallback_models` from the cc-nexs profile; `cc_nexs_dispatch` passes them to each child process, and the Reviewer can use a different model, or the same model with higher thinking. When the primary model is unavailable, only failed tasks are retried in fallback order. Upgrading from 0.8.x: cc-nexs no longer uses `pi-subagents`; see [Pi P2 support](./docs/pi-plugin.md#install) for the `fallbackModels` override cleanup. `.pi/settings.json` retains only Pi authentication and the `enabledModels` scope. Pi selects a browser provider only after test merge/CI completes: it prefers ego lite, and when that is unavailable, selects the independent computer-use Verifier, requiring the effective configuration to be `browser_use: true` and `headless: true`. The same child never receives both providers; when neither is available or the login session is invalid, the deployed candidate remains unchanged and verification enters a recoverable `manual_required`. See [Pi P2 support](./docs/pi-plugin.md) for details.

Automated environment acceptance drives each runtime's own browser: Claude Code and Pi use ego lite when it is available (Claude Code otherwise `chrome-devtools-mcp`, Pi its headless computer-use Verifier), and Codex reuses the currently logged-in in-app/Chrome session. A Verifier reuses the browser's signed-in session first; otherwise it signs in with `release.test.credential_ref` (`env:`, `dotenv:` for an untracked file, or `keychain:`) through `cc-nexs test-account -- <command>`, which never prints the values. All three runtimes access `release.test.allowed_hosts` only after deployment; a missing browser, login/MFA, or acceptance URL only produces `manual_required` and does not block test merge/CI. Plaintext account credentials must not be read from project memory, Markdown, or Git; necessary logins may only go through an opaque `credential_ref` to an external secret provider.

### Install Claude Code from GitHub (other machines / collaborators)
```bash
/plugin marketplace add <github-owner>/cc-nexs
/plugin install cc-nexs@cc-nexs                 # preset-standard
```
`/plugin marketplace add <github-owner>/cc-nexs` fetches the `.claude-plugin/marketplace.json` at the repository root; its `plugins[].source` points to `./dist/preset-*`—so the publishing repository must include a `dist/` that has passed reproducible-build verification.

## Daily Commands

Claude Code, Codex, and Pi share the same command semantics but use each runtime's native entry points. All three treat `commands/*.md` as the source of truth for the workflow, and approval status is written consistently by the core `cc-nexs` commands; when the entry points in the table below are absent, none of the three may automatically enter cc-nexs based on natural language alone.

“Explicit triggering only” applies only to the entry point and does not change automatic progression within the workflow: after `run` is explicitly invoked, the Orchestrator continues until it reaches an existing human gate, hits an explicit blocker, or lacks the capability to proceed, without requiring the user to call internal stage commands such as `execute`, `lean-review`, and `verify-local` step by step.

| Runtime | Recommended entry points |
| --- | --- |
| Claude Code | `/cc-nexs:plan 01`, `/cc-nexs:run 01`, `/cc-nexs:approve-release 01` |
| Codex Desktop / CLI | `$cc-nexs-plan 01`, `$cc-nexs-run 01`, `$cc-nexs-approve-release 01` |
| Pi | `/cc-nexs:plan 01`, `/cc-nexs:run 01`, `/cc-nexs:approve-release 01` |
| Plain terminal | `cc-nexs approve-plan 01`, `cc-nexs verify-local 01`, `cc-nexs approve-release 01` |
```bash
/cc-nexs:init "requirement description"          # defaults to lean; each repo uses an independent worktree + feature/<id>-<slug>
/cc-nexs:init "small change" --auto-plan        # pre-authorize Gateway A for an eligible fast-track plan
/cc-nexs:plan [id] [--from file] # draft or normalize requirements/plan, review high/critical plans, render temporary HTML, then stop at Gateway A
/cc-nexs:approve-plan [id]       # approve the plan hash
/cc-nexs:run [id]                # implement → local checks → Review where required → test/CI → environment acceptance → Gateway B
/cc-nexs:approve-release [id]    # Gateway B，approve the exact tested fingerprint
/cc-nexs:request-release-changes [id] --type=... --feedback="..."  # submit Gateway B feedback and return safely
/cc-nexs:release-base [id]       # merge into the configured base after approval; archive docs last
/cc-nexs:run [id] --no-auto-test-release # explicitly hand this run to an external test release; a manual release is not a release attempt
/cc-nexs:release-test [id]      # deterministically merge the complete candidate into test and call the release driver
/cc-nexs:status [id]            # read-only status view
/cc-nexs:build [--phase=...]      # select and run build/test commands from git diff
/cc-nexs:verify-skill <repo> [--docs|--workspace] [--refresh] # write or audit the guide and feature map (repo, docs repo, or workspace .cc-nexs/verify/)
cc-nexs stats --all [--since <date>] [--remote]   # rounds, verdicts, stops and recurring causes across the workspace (--remote: every machine's shared tasks)
cc-nexs init-lean search-page --description "Find products" --repos api  # reserve, create worktrees and initialize progress
cc-nexs environment <id>        # inspect targets and available verification guides before planning
cc-nexs status <id>             # read the current state and action
cc-nexs next <id>               # persist evidence-backed moves up to the next action
cc-nexs share-progress <id>     # publish a task's progress snapshot for other machines (run at every stop)
cc-nexs heavy -- <command>      # run a build/test/dev server in a workspace-wide slot with a memory cap
cc-nexs release-test <id> --resume --wait   # wait for a running test deployment inside the run
cc-nexs verify-panel <id>       # list the Verifiers to dispatch and their models
cc-nexs dispatch <id> --role <role> --reason "<task>"   # resolve the role's model and effort (no request file)
cc-nexs commit-candidate <id> --repo <repo> --message "<msg>" --path <path>   # commit declared paths as the candidate
cc-nexs reclaim-worktrees --sizes   # list reclaimable worktrees, idle scratch and unmanaged runtime files

/cc-nexs:hotfix "symptom description" --repos=api  # hotfix/<key> + BUG document without consuming a requirement number
/cc-nexs:hotfix [bug-key]         # resume local verification, risk-based Review, test and Gateway B
/cc-nexs:revise-hotfix [bug-key] --reason "reason" --authorization-evidence "existing authorization" # rebind the original task
```
The controller owns `progress.json`. Preserve the reserved README and marker through `finalize-docs`. Add `--advance` to `verify-local`, `record-review` or `record-test-verification` to receive the next action immediately. `next` cannot start CI, grant approval or merge a branch.

Gateway A/B are state-machine pause points, not global tool locks. While waiting for human confirmation, the parent session can still perform Git, SQL, SSH, deployment, diagnostics, and documentation operations authorized by the user; only the next cc-nexs role will not be dispatched.

### Multi-module projects automatically select the build command by directory (since v0.3)

Mixed-stack repositories (such as a Java backend plus a Next.js frontend) often contain multiple build commands in a single repository. `/cc-nexs:build` reads `paths_override.modules` from `cc-nexs.config.yml` and uses `git diff` to determine which modules the current requirement changed, **running only the commands of the modules that match**:
```yaml
paths_override:
  diff_base: main
  build_cmd: ""      # top-level fallback (run for doc-only changes)
  test_cmd:  ""

  modules:
    - name: backend
      match: ["api-service/**"]
      build_cmd: "cd api-service && mvn -q compile"
      test_cmd:  "cd api-service && mvn -q test"
    - name: web
      match: ["web/**"]
      build_cmd: "cd web && pnpm build"
      test_cmd:  "cd web && pnpm test"
```
Running from any requirement worktree discovers the workspace root configuration upward, or you can pass `--config-root` explicitly. Cross-module changes (backend + web modified together) default to a maximum of 2 independent modules in parallel; declare ordering constraints with `depends_on`, and when a downstream module is hit, the dependency closure is filled in automatically. Successful results are bound to the full Git candidate fingerprint and cached outside the repository; any change to HEAD/base/diff/untracked/commands triggers re-execution. `workflow.local_verify.reuse_passed=true` reuses local evidence for the same candidate and checks. Without a driver, record the actual commands, exit codes and proof for the approved Lean or Hotfix matrix. In either mode, infrastructure-only deferrals require fresh test evidence. Keep lint, type checks and compilation local. Hotfix P0/P1 require independent Review before test. P2/P3 follow `review.policy`.

### Multi-repo Worktree and Git Custodian (v0.4)

Configure `.cc-nexs/workspace.yml` in the workspace root. For ordinary Lean/Fast/Full, `/cc-nexs:init` first fast-forward pushes a minimal reservation commit containing only a README and a reservation marker to the docs repo's remote base, so developers who do not use cc-nexs can see the number immediately; concurrent conflicts trigger a re-fetch and a retry with a new number. After the number is successfully reserved, create `.worktrees/<id>-<slug>/<repo-id>/` from each repo's latest `origin/<base_branch>`; it will not use the `test`/`master` currently checked out in the main checkout, nor will it incorrectly bind the feature's upstream to the base branch.
```
/cc-nexs:init "requirement A"     → create .worktrees/01-feat-a/{docs,api,web}/
/cc-nexs:run 01            → continue from the workspace root or any assigned worktree

# start another requirement in parallel
cd <workspace-root>
/cc-nexs:init "requirement B"     → create another multi-repo worktree set
```
A hotfix directly creates `hotfix/<key>` and `.worktrees/<key>/<repo>/`. When a related requirement exists, the BUG is written to its `doc/<id>.<slug>/bugs/BUG-<key>.md`; when none exists, it is written to `hotfix/<key>/BUG-001.md` in the docs repo. Machine state lives in the workspace under `.cc-nexs/hotfixes/<key>/`; the BUG is located through `progress.hotfix_document`, and no placeholder commits are published. Legacy `hotfix.md` tasks remain recoverable. For an authorized revision of the same failure, use `revise-hotfix` to rebind on the original branch; contract extensions add `--promote-lean`, creating a Lean document beside the original BUG and passing Gateway A.

When a deployment has reached test but an environment limitation or the scope of standing test authorization prevents acceptance, the user may explicitly authorize `approve-release --test-exception` at the existing Gateway B. The controller requires the same candidate's local verification and Review to pass, along with authorization, environment, and rollback evidence; it preserves the fact that test did not pass, authorizes only configuring base integration, and does not authorize production deployment by default.

Roles write only files within their remit and never perform Git mutations. The only direct docs-base write is the Custodian's phase-one number reservation for a normal requirement, and it may only create a requirement directory that did not previously exist. Ordinary commits do not run `git pull`. After the user explicitly authorizes merging to master, the Custodian fetches and merges the latest base into the feature; the code repo merges first, and the all-docs phase-two archive merges last; the same release task then fully deletes the remote feature, local feature, worktree, and candidate ref. The only exception is when the user explicitly asks to keep the remote branch.

The concrete phase commands (invoked one step at a time by a role) are determined by each preset; see each preset's README for details.

## Design Principles

1. **Event state machine** — `progress.json` v2 is the authoritative event log with revisions; `progress.md` is only a human-readable view
2. **Two gate types with distinct semantics** — Lean fixes Gateway A (reviewed, traceable plan) and Gateway B (tested candidate); if acceptance capability is insufficient after deployment, the task enters a recoverable `manual_required` without blocking test delivery
3. **Stops only where the user decides** — a task stops at Gateway A, Gateway B, or an outside blocker (a sign-in only the user holds, a test deployment failure or test environment outage the candidate did not cause); repeated review and test failures return to repair; `advance` only takes transitions the workflow defines, a return to repair or base sync records the observed evidence, and any other jump needs a recorded human authorization
4. **Hard isolation of role boundaries** — hooks block out-of-scope operations via the `CC_NEXS_ROLE` environment variable
5. **Pluggable presets** — new project stacks get a new preset without touching core
6. **One source for multiple runtimes** — Claude Code, Codex, and Pi share the command SOP; runtimes only adapt role scheduling, model resolution, and permission interception
7. **Source / distribution separation** — source is kept clear in a monorepo, while distribution uses a flat plugin compatible with the Claude Code and Codex loading mechanisms

## Status

The current version runs Lean requirements and Hotfix repairs, verification-led: Lean records locally unverifiable items as `deferred_to_test`, completes the deterministic test merge/CI on a shared test branch, reviews code before test only where the review policy requires it, and verifies the deployed revision. Insufficient verification capability is recovered without rolling back delivery that has already completed.

cc-nexs keeps every role inside the active runtime except the CLI reviewers a project lists in `review.panel`. They review the same brief independently and never debate; for a cross-vendor planner/reviewer workflow, use the separate `nexs-sop` skill.

## License

MIT

## Localization

Runtime strings support `en-US`, `zh-CN`, and `zh-TW`. Set the project `language` to choose a locale; preset overrides live in `i18n/<locale>/strings.json`. Template overlays can be added under `templates/<locale>/` and selected with `CC_NEXS_LOCALE` (default `en-US`); missing files fall back to the default templates, preserving the workflow contract.
