# Pi P2 Support

cc-nexs provides experimental Pi support for the `preset-standard` lean and hotfix workflows. Pi core has no subagent tool, so cc-nexs runs every isolated role session itself as a headless Pi process; it needs no third-party subagent package and does not invoke Codex CLI.

## Supported boundary

Supported end to end:

- Lean plan, independent plan review, two human gates, local verification, a consolidated Review where the review policy requires it, test verification, and base integration
- Independent Plan Reviewers, Reviewers and Verifiers. When `dispatch` returns `execution=adaptive` the host can assume a routine Planner or authorized Developer role with matching permissions and executor settings. `workflow.delegation: isolated` always uses a separate child.
- workspace-aware build and Git Custodian commands
- progress v2 state, counters, artifacts, and status/doctor commands
- P0/P1/P2/P3 hotfix grading, isolated repair/review/regression, and candidate recording
- test merge/CI delivery before browser preflight, with recoverable manual verification when post-deployment browser prerequisites are unavailable

Not yet advertised as supported:

- compound flow

The Pi skills fail closed for those flows instead of silently changing workflow semantics.

Parallel role dispatch uses `cc_nexs_dispatch`. Each wave is one call; every child starts as its own `pi --mode json -p --no-session` process in the assigned worktree, with the role's tools and system prompt from `pi/agents/`, fresh context, and the frozen `--model` / `--thinking`. The child inherits the parent's configured packages, providers and credentials, and `CC_NEXS_CHILD_ROLE` makes the cc-nexs extension enforce that role's boundary inside the child. The call returns after every child exits, with per-child `ok`, `output` and `error`, so the call itself is the completion barrier. It never creates worktrees because Git Custodian owns the already assigned feature worktrees and every candidate mutation. Same-repository work remains serialized even when paths appear disjoint, and a fallback retry contains only failed/unavailable tasks.

## Install

```bash
pi install git:github.com/<github-owner>/cc-nexs
```

Upgrading from cc-nexs 0.8.x or earlier: `pi-subagents` and `@tintinweb/pi-subagents` are no longer used by cc-nexs. Keep them only if you use them for other work. `pi-subagents` 0.68.0 and later reject `fallbackModels` in `.pi/settings.json` agent overrides, so remove that field from any `cc-nexs.*` override there (those overrides are no longer read by cc-nexs). This is unrelated to cc-nexs `fallback_models` in `cc-nexs.config.yml` or feature `config.json`, which stays supported. Translated `cc-nexs.*.md` files that the old installer wrote to `~/.pi/agent/agents/` for Tintin can be deleted.

On macOS, ego lite is the preferred browser provider:

```bash
npx skills add citrolabs/ego-lite
# Open ego lite and complete first-run onboarding once.
ego-browser nodejs <<'EOF'
console.log('ego-browser ready')
EOF
```

On Windows, or whenever ego lite is unavailable, install the fallback:

```bash
pi install git:github.com/injaneity/pi-computer-use@v0.4.3
```

Enable its browser-only background policy in project `.pi/computer-use.json` (or the equivalent global config):

```json
{
  "browser_use": true,
  "headless": true
}
```

`headless: true` means computer-use must remain in the background: it disables physical pointer/keyboard delivery, foreground focus fallback, cursor takeover, and the cursor overlay. On Windows it still requires an interactive desktop session and an available browser window; it is not a displayless Windows service.

For local development:

```bash
pnpm install:local:pi
```

The local installer builds and validates cc-nexs without a subagent package. It prefers the minimal ego runtime probe shown above. If ego is unavailable, it checks the installed Pi packages and effective computer-use configuration. Missing providers warn instead of blocking any deterministic work, including test merge/CI delivery. After deployment, unavailable browser/login capability records `manual_required` and can be resumed manually or automatically later.

All generated cc-nexs Pi skills set `disable-model-invocation: true`, so Pi excludes them from the model's available-skill prompt. Start cc-nexs only with `/cc-nexs:*` or `/skill:cc-nexs-*`; ordinary natural-language requests do not activate the package. Package role descriptions likewise permit dispatch only from that explicitly started parent workflow.

Explicit-only applies to entry, not progression. Once `/cc-nexs:run` starts, the Pi parent continues dispatching the workflow's internal stages until the same defined human gates or blocking conditions used by the other runtimes.

The generated Verifiers are provider-specific. The preferred agents explicitly select the `ego-browser` skill and call `ego-browser` through Bash; the fallback agents expose only the computer-use state/action tools. After deployment, the parent freezes one provider for each verification attempt and never gives both surfaces to one child. Both paths reuse existing login state and only visit `release.test.allowed_hosts`; plaintext credentials in memory/project files are forbidden.

## Configure Lean and Hotfix role models

cc-nexs deliberately ships no Pi model IDs. Choose authenticated models from:

```bash
pi --list-models
```

Use the non-blocking model gateway to discover, preview, dispatch and reuse successful selections; no reply is required. Optionally configure portable profiles once in project `cc-nexs.config.yml`; feature `config.json.models` may override them. The shared resolver applies automatic risk routing first, then feature role overrides last. Explicit Lean high/critical can route the first Planner to `escalated`; risk discovered in the plan upgrades the subsequent Reviewer without starting a second Planner; Hotfix P0/P1 upgrades Reviewer. `cc_nexs_dispatch` passes the resolved values to each child as `--model` and `--thinking`; `inherit` uses the parent's current model and thinking:

```yaml
models:
  profiles:
    implementation:
      pi:
        model: provider/model-a
        thinking: medium
    review:
      pi:
        model: provider/model-a
        thinking: high
        fallback_models:
          - backup-provider/review-model
    escalated:
      pi:
        model: provider/strong-model
        thinking: xhigh
  roles:
    lean-developer: implementation
    lean-reviewer: review
```

For Lean and Hotfix, Reviewer may resolve to a different model or the same model as Developer with stronger `thinking`; fresh child context is mandatory in either case. If the primary model is unavailable, the parent tries `fallback_models` in order. Pi `thinking` accepts `low`, `medium`, `high`, `xhigh` or `max`; Pi raises a level the model does not support to the next supported one, so set the level the model actually exposes. Public `escalated` is only `inherit + xhigh`, so the private profile above is required when escalation should switch providers/models. Hotfix uses dedicated roles; P0/P1 heterogeneity can be required by private project policy, but is not hardcoded publicly.

Older feature configs may contain generated role maps that block project routing. Run `/cc-nexs:migrate-feature-config <id> --dry-run`, inspect the result, then run it without `--dry-run`. The migration preserves customized mappings. For a legacy approved Lean plan, `--bind-plan-risk` may materialize only a concrete risk proven by the original Gateway A hashes; otherwise runtime routing uses a conservative high floor.

`.pi/settings.json` remains responsible only for Pi authentication and optional `enabledModels` scope; it is no longer a second cc-nexs role-mapping source. Check Pi after changing configuration:

```text
/reload
/cc-nexs:doctor
```

The cc-nexs run summary shows per-call resolved profiles.

`fallback_models` is owned by cc-nexs orchestration. After a wave returns, a provider/channel/quota/model failure is retried as a new bounded `cc_nexs_dispatch` call containing only failed/unavailable tasks; successful siblings are not rerun. The public preset remains provider-neutral.

## Commands

Pi registers the same P2 slash surface:

```text
/cc-nexs:init "需求描述"
/cc-nexs:plan 01
/cc-nexs:approve-plan 01
/cc-nexs:run 01
/cc-nexs:verify-local 01
/cc-nexs:migrate-feature-config 01 --dry-run
/cc-nexs:approve-release 01
/cc-nexs:request-release-changes 01 --type=implementation --feedback="调整错误提示"
/cc-nexs:release-base 01
/cc-nexs:release-test 01
/cc-nexs:hotfix "支付回调偶现 500" --repos=api
/cc-nexs:hotfix <bug-key>
/cc-nexs:status 01
/cc-nexs:doctor
```

Each slash command forwards to an explicit-only generated Pi skill. The skill reads the same `dist/preset-standard/commands/*.md` document used by the other runtimes, then replaces only the role-dispatch mechanism.

All approval commands call the shared deterministic core. `verify-local`, `release-test`, and `release-base` call deterministic controllers for evidence and Git integration. `release-test` delivers the exact candidate before provider selection; verification limitations never rewrite that delivery result. Pi never edits progress files through model-generated patches.

Gateway A/B only pause cc-nexs role dispatch. They do not block the parent Pi session from performing user-authorized Git, SQL, SSH, deployment, diagnostics, or documentation work.

Hotfix creates `hotfix/<key>` and `.worktrees/<key>/<repo>/` from latest configured bases without a shared feature number or placeholder push. The BUG lives in a related feature's `doc/<id>.<slug>/bugs/BUG-<key>.md`, or docs `hotfix/<key>/BUG-001.md` when unrelated. `progress.hotfix_document` locates the BUG; machine state/config stay in workspace `.cc-nexs/hotfixes/<key>/`. Legacy `hotfix.md` tasks remain resumable.

Bind intended paths, required P0/P1 AC/rollback fields, actual local commands and TV rows for the affected user journey. Use the configured driver or direct structured results from those commands. P0/P1 require independent Review before test; P2/P3 are gated by test verification. Exact-candidate test delivery and independent verification precede Gateway B and base integration. Explicit user authorization may use the same gateway's `--test-exception` only after real deployment is blocked on verification capability, with passed exact local/Review evidence, environment evidence, and rollback proof. Preserve the test gap; do not infer production deployment authorization.

Blocked delta Reviews and failed tests return to repair. `revise-hotfix` records an already-authorized same-fault scope/severity revision on the original key/branch, preserving history and invalidating current evidence. `--promote-lean` creates `<BUGstem>.lean/` beside the original BUG and returns to Gateway A for contract/schema/permission expansion, without a new number.

## Security boundary

Package-qualified child roles run with explicit Pi tool allowlists. `cc_nexs_dispatch` tags each child process with `CC_NEXS_CHILD_ROLE`; the cc-nexs Pi extension in that child detects it and blocks:

- Git mutation from role children
- direct or shell-based mutation of `progress.md` / `progress.json` from every role child
- role-forbidden reads and writes such as the consolidated Reviewer reading `src/` or the Plan Reviewer writing anything other than `plan.md`

The parent orchestrator remains responsible for state transitions and Git Custodian operations. Pi packages and child tools still execute with the user's operating-system permissions; use Pi project trust and review package source before installation.

Automatic control never targets production. Test merge/CI delivery does not depend on browser tools, login state, MFA, or verification-page URL availability. After deployment, cc-nexs may select the headless computer-use fallback before the first browser action. Missing fallback tools/configuration, a non-headless-safe action, expired login, MFA/CAPTCHA, user takeover, host mismatch, or unavailable secret-provider resolution records `manual_required` with the deployed revision and yields a recoverable verification handoff; it does not undo or block the push.

## Live model workflow check

After `pnpm install:local:pi`, run the opt-in inference smoke with an available model:

```sh
CC_NEXS_PI_SMOKE_MODEL='<provider/model>' node scripts/smoke-pi-model-workflow.mjs
```

This smoke dispatches the real generated Lean Developer and Reviewer roles as two parallel Pi processes.
It checks each assigned cwd, that the role guard blocks Git mutation in the child, the advisory preview, automatic dispatch without a reply,
success recording and a second preparation with no new catalog or proposal.
It consumes inference credits and retains its report and event evidence in a
printed temporary directory. It does not run business implementation or deployment.
The package's `Agent` API is not a cwd-capable substitute: cc-nexs uses its documented
event RPC v2, and rejects missing/stale/shadowed role contracts before spawning.
