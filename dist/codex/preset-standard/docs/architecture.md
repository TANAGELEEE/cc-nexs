# Architecture

## Layering
```text
packages/core/
  state-machine.mjs     纯状态路由
  progress-v2.mjs       revision + event + delivery attempts
  git-custodian.mjs     唯一 Git mutation 边界
  local-verify.mjs      Lean/Hotfix 部署前快速验证
  verify-artifacts.mjs  验证 attempt 目录、清理与磁盘预检
  base-release.mjs      Gateway B 后的 base 集成控制器
  test-release.mjs      test 集成与 release driver 控制器
  doctor.mjs            workspace/release 前置检查
  commands/*.md         跨 runtime 流程事实来源

packages/preset-standard/
  preset.yml            默认策略、角色和 browser provider
  commands/agents/      角色级执行契约
  templates/docs/       需求产物与人类文档

dist/preset-standard/   Claude/Codex 可安装物化产物
pi/                     Pi extension、skills、package agents
```
Claude Code, Codex, and Pi share the command documentation and the core controllers. Runtime adaptation only changes role dispatch and the browser provider; it does not change state, artifacts, or Git semantics.

## Authoritative State

`progress.json` v2 stores:

- `state`, `revision`, `events[]`;
- role counters;
- plan review bound to the plan hash, plan/release gates, local verification, and centralized Review fingerprint;
- repository worktree/candidate assignments;
- `delivery.strategy`;
- `delivery.test.policy/status/attempts[]`.

`progress.md` is a rendered mirror. Roles cannot edit either file directly; the Orchestrator appends events through a revision-aware helper.

New progress defaults to `mode=lean + auto_if_ready`.

## State Architecture

Lean default chain:
```text
INIT -> PLAN -> risk-based PLAN REVIEW -> Gateway A -> IMPLEMENT
-> LOCAL VERIFY -> CONSOLIDATED REVIEW when required
-> TEST RELEASE -> TEST VERIFY -> Gateway B
-> BASE MERGE -> COMPLETE
```
Each repository uses `.worktrees/<id>-<slug>/<repo-id>` and `feature/<id>-<slug>`. Gateway A binds the requirements/plan scope and requires a plan review of that exact scope plus full acceptance-criteria traceability, while Gateway B binds the candidate fingerprint shared by local verification, any required Review and test acceptance. Review risk uses all candidate paths relative to the assigned base. The path set includes both sides of renames and preserves changes across commits.

Hotfix uses an independent `hotfix/<key>` branch and a latest-base worktree, directly maintaining the BUG file in the docs repo, without consuming a requirement number or publishing placeholder commits. State resides in the workspace `.cc-nexs/hotfixes/<key>/`, and the document is located via `progress.hotfix_document`; the legacy hotfix.md can still be restored. All levels require local verification, test evidence and Gateway B. P0/P1 and projects with `review.policy: always` require independent Review. P3 line counts are only a risk reference. Authorized-scope revisions use `revise-hotfix` to rebind in place while preserving history; contract extensions use `--promote-lean` to migrate alongside the BUG into Lean and return to Gateway A, preserving the original branch and key. Environment acceptance limitations after a real deployment may be handled through an explicitly authorized Gateway B exception, and must not be marked as test passed or authorized for production deployment by default.

## Git Custodian

Roles and the Orchestrator do not perform arbitrary Git mutations. The Git Custodian is responsible for:

- creating workspace worktrees;
- staging/committing candidates at the exact paths declared by roles;
- maintaining `refs/cc-nexs/candidates/<feature>/<repo>`;
- test integration;
- configured base merge/finalize after explicit user authorization.

Test integration does not modify the feature worktree:
```text
candidate ref -> source SHA
latest origin/test -> temp detached worktree
merge --no-ff -> non-force push -> fresh fetch -> ancestry proof
```
When a concurrent advance of the remote test branch causes a non-fast-forward, it stops and requires a retry; it does not force push. If the candidate is already in the remote ancestry, it returns an idempotent success.

## Release driver

The project provides this through private configuration:
```yaml
release:
  test:
    environment: test
    app_url: https://test.example.com
    operations_url: https://ops.example.com
    allowed_hosts: [test.example.com, ops.example.com]
    credential_ref: keychain://cc-nexs/test-console
    driver:
      command: node
      args: [.cc-nexs/release-driver.mjs]
      timeout_seconds: 1800
```
The controller sends one JSON request via stdin. The driver's stdout must contain only one JSON object:

Async CI/CD can return immediately on the first run:
```json
{"status":"pending","pipeline":{"id":"...","url":"..."}}
```
When the driver reports `deploying`, `release-test <id> --resume --wait` polls the existing pipeline with `operation=release_test_status`. A single `--resume` polls once. If a host timeout interrupts polling, resume the same attempt without triggering another merge, push or pipeline. A successful response looks like this.
```json
{
  "status": "succeeded",
  "pipeline": {"id": "...", "url": "..."},
  "deployment": {"id": "...", "environment": "test"},
  "environment_revision": {"api": "sha", "web": "sha"}
}
```
The other terminal states are `failed` or `deployed_needs_manual_verification`. `succeeded` and `deployed_needs_manual_verification` require a non-empty pipeline that cannot be rebound, a deployment for the selected test environment, and an `environment_revision` proving every integration commit is present. Missing or inconsistent evidence blocks verification.

## Lean local verification driver

The project can provide a local driver independent of CI. Without one, execute the commands in the approved Lean plan or bound BUG and register structured evidence. Both modes support `passed`, `failed` and `deferred_to_test`. The example shows the driver interface.
```yaml
workflow:
  local_verify:
    driver:
      command: node
      args: [.cc-nexs/local-verify.mjs]
      timeout_seconds: 1200
```
The controller sends `{operation, feature, source, scratch_dir, artifacts_dir, repositories}` JSON over stdin; each repo entry includes the exact candidate SHA and its assigned worktree. The driver runs the approved plan or bound Hotfix scope matrix and writes only a single JSON object to stdout:
```json
{"status":"passed","evidence":[{"check":"api-smoke","result":"passed","command":"./scripts/api-smoke.sh","exit_code":0,"proof":"smoke passed"}]}
```
The command in the example above is illustrative only; the actual command must match the frozen matrix. The driver and direct registration use the same evidence validation, covering all required Checks; a string list, or a PASS without execution evidence, is invalid. The matrix stays a fast check before test acceptance: frontend lint, type check, targeted tests, and browser checks; backend targeted tests; and a full production build only when the change touches build configuration, dependencies, lockfiles, route generation, or publishing. A `browser: <start command> @ <page path>` row records `method: "browser"`, the exact command, and concrete `proof` instead of an exit code, and a passing result still needs one executed command.

For either mode, `deferred_to_test` applies only when local infrastructure prevents an observation. Include `check`, `result`, `reason` and `test_action`. Run the remaining checks. Never defer a product failure, compile, lint or type check. Report a matching failure on the merge-base with comparative `baseline_failed` evidence. The driver is responsible for readiness, non-conflicting ports and cleanup on success or failure.

Reuse passing evidence only for the same candidate and check contract. A deferred ID needs a fresh deployed pass with `check`, `result` and `proof`. A local-only requirement needs actual passing evidence. [Workflow](./workflow.md) describes how to record fresh, carried and waived acceptance.

### Attempt artifacts and free space

Each driver run owns `.cc-nexs/runtime/verify/<task>/<attempt>/`. `scratch/` holds rebuildable output and is removed when the attempt ends, on success and failure alike, after evidence is recorded. `artifacts/` holds what the driver wants to keep; `driver.stdout.log`, `driver.stderr.log`, and `receipt.json` (status, source, log hashes, scratch outcome) are the controller's record. Scratch stays when it holds a dirty Git checkout or when the driver's result names `scratch_dir`, so cleanup never deletes dirty source or the only copy of evidence. The directory does not take part in the candidate fingerprint.

`inventoryWorktrees` lists these attempts alongside worktrees. An attempt counts as running while its receipt says so, its pid is alive, and its deadline has not passed. Scratch from any other attempt is reclaimable, except dirty source and the scratch that the latest evidence of an unfinished task names. Logs and receipts become reclaimable only when their task is complete; a task with no state found is kept for inspection. Reclaim uses the existing confirmation token.

Before a driver run, or on `verify-local --preflight` for the direct-evidence path, the controller checks the workspace and each candidate worktree volume against `workflow.local_verify.min_free_gb` (default 10; 0 disables it). Below that threshold it removes inactive scratch once without confirmation, because scratch is rebuildable, and measures again. If a volume is still too low it stops with a blocker: no attempt is recorded, the state does not change, outputs are not moved to another disk, and nothing retries.

## Browser capability

Browser is only a verification tool after a successful test merge/CI deployment; it is not a prerequisite capability for the test release:

| Runtime | Capability |
|---|---|
| Claude Code | ego lite preferred (`ego-browser` CLI); when unavailable, `chrome-devtools-mcp` |
| Codex | The currently logged-in in-app/Chrome session |
| Pi | Prefer ego lite (isolated task Space); when unavailable, use `@injaneity/pi-computer-use@0.4.3` (`headless: true`) |

URLs may come from the versioned project config or a private overlay. URLs in project memory/instructions may only be used to discover candidates; automated flows must first add the host to `allowed_hosts`. Account credentials must not come from memory, Markdown, Git, or ordinary config; prefer reusing an existing login, and when necessary resolve only an opaque `credential_ref` (`env:<USER_VAR>,<PASSWORD_VAR>`, `dotenv:<untracked file>#<USER_VAR>,<PASSWORD_VAR>`, or `keychain:<service>/<account>`) through `cc-nexs test-account -- <command>`, which passes the values only to that command's environment.

MFA, CAPTCHA, an expired login, an unavailable provider, a missing URL, or an unclear environment identity will be recorded as `manual_required` after deployment; a completed test delivery is preserved unchanged, and once the missing evidence is supplied, work can resume from the same attempt.

## Release attempt

Each attempt computes the fingerprint from the sorted `{repository: sourceSHA}`. Event order:
```text
delivery.test.started
delivery.test.repository_integrated (per repository)
delivery.test.deploying | succeeded | failed | deployed_needs_manual_verification
delivery.test.verification_passed | verification_blocked
```
Repeated calls with the same successful fingerprint reuse the previous attempt. For a failed fingerprint, a new attempt is created only with an explicit `--retry`. A fix that changes the candidate SHA naturally starts the next round.

## Failure Consistency

- Some repositories have already been merged: the attempt retains evidence for each repository, and retry idempotently fills the gaps.
- Driver failure/timeout/invalid JSON: the attempt is marked as failed and enters the release block.
- Deployed but browser verification cannot be completed: a dedicated state waits for manual handling, without falsely reporting success.
- Test verification failure: record the whole matrix, fix every failure in the same feature worktree in one round, re-verify locally (the Review carries unless a sensitive path changed, which takes one delta Review), then publish a new attempt and run regression after deployment.

## Runtime Materialization

`scripts/build.mjs`:

- Materialize core/preset into `dist/preset-*`;
- Generate a mirror skill for each Codex command; approval/release-test includes a deterministic CLI block;
- For Pi, generate restricted P2 command skills and provider-specific package agents; the ego Verifier gets only Bash/`ego-browser`, and the fallback Verifier gets only computer-use tools;
- Keep Claude commands as the single source of truth.

Pi needs no subagent package. Each isolated role runs as a child process. At runtime, probe for ego lite first; if it is unavailable, use the fallback Verifier only when computer-use is installed and its effective configuration is set to `browser_use: true` and `headless: true`. Only when neither option is available does it fall back to manual, without blocking capabilities such as init/status/build.

## Security Boundaries

- The automated controller accepts only `environment=test` and non-production-like allowlisted hosts.
- Force push, production branches, and implicit main merges are prohibited.
- Plaintext `password/passwd/credentials/secret_value` configuration fields are prohibited.
- The browser may access only configured hosts.
- Role sub-sessions cannot mutate Git or progress.
- Gateway A/B are state-machine stops, not global tool blocks.

## Completion and Production

`COMPLETE` requires proof of the approved base merge. Finalize the assigned docs last and report pending cleanup or post-release actions. Production deployment needs separate authorization.
