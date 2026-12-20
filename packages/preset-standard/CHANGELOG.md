# Changelog

All notable changes to cc-nexs will be documented here.

## [Unreleased]

## [0.22.1] - 2026-12-20

### Changed

- `approve-plan` approves a UI plan's recommended draft (`design_choice`) without `--design`. When given, `--design` must match it, and it is refused for a plan without a UI change. A change the human asks for at Gateway A, including another draft, goes back to the Planner and is presented again before approval.

### Fixed

- A Windows checkout with `core.autocrlf` no longer invalidates the Gateway A approval of an archived UI draft: text drafts are hashed with LF line endings, like `plan.md`.
- Gateway A refuses symbolic links under `design/` and `design_current` paths that leave it, so every bound draft is hashed by its content.

## [0.22.0] - 2026-12-20

### Added

- `/cc-nexs:render-plan` writes a page for the human at Gateway A: the plan's plain-language summary and, for a UI change, the current screenshots and two or three drafts at desktop and mobile width with the recommendation, linking the full `plan.md`.
- Plans declare `ui_change` by an explicit rule. A UI change keeps its drafts under `design/`; Gateway A hashes them with the plan, so a changed draft, screenshot or choice needs a fresh approval. `approve-plan --design <letter>` records the human's choice, and `finalize-docs` archives `design/` with the plan.
- Developers build the chosen draft and Verifiers compare the delivered page with its screenshots. A Hotfix that changes layout or interaction notes before and after screenshots.

### Changed

- Gateway A refuses a plan without the plain-language summary or a `ui_change` line, and `--auto-plan` never approves a UI change. Plans already approved keep their binding.

## [0.21.10] - 2026-12-20

### Added

- `release-test --abandon --authorization-evidence` ends a test release that no receipt can settle, with the user's go-ahead. The attempt is kept as a failure, so a retry or a repair follows. A live controller still refuses it.

### Fixed

- Describe a blocked delta Review as another repair round in the workflow guide.

## [0.21.9] - 2026-12-20

### Fixed

- Keep in-flight test releases with the receipt controller across ordinary and authorized transitions. Older tasks with failed local checks can collect the pending deployment receipt and return to repair.
- Resume interrupted integrations from the same temporary worktree. Preserve merge conflicts and unrecognized local changes. Reject missing integration commits before contacting the driver.
- Recover a stale release lock after confirming that its owner on the same machine has exited.
- Apply the unchanged-candidate guard only to recovered repairs. Record recovery authorization in the same write as the transition.
- Bind plan reviews to the scope handed to the Reviewer and preserve the return to planning after a correction.
- Accept existing approvals for authorization gaps recorded under the previous exception label while checking the original evidence.
- Validate each outstanding panel request, including different requests for the same check. Show each request once and distinguish sign-in and outage requests from test setup.

### Changed

- Align the Reviewer instructions and workflow guides with repeated repair rounds and document both test exception categories.

## [0.21.8] - 2026-12-20

### Fixed

- A test release that is `running`, `deploying` or `awaiting_receipt` is polled instead of restarted, and local verification waits until it settles, so a local result can no longer replace the evidence the deployment is bound to.
- `advance --recover` holds the test release lock and rechecks the task revision and state before it moves, and its mode check covers the `PARSE_HOTFIX_*` states.
- A recovered repair state refuses `advance` as well as `next` until the candidate changes.
- `LOCAL_REVERIFY_FAILED` keeps the same repair target before and after the repair is committed.
- A plan changed after its review returns from `PLAN_PENDING_HUMAN` to `PLANNING` for review instead of being sent for approval.
- Every input a `manual_required` round asks for must be a typed blocker with a cause. `user_sign_in` and `environment_unavailable` refuse requests for test accounts, credits or fixtures.
- A test exception for checks that only `outside_authorization` blocked is recorded as `test_authorization_gap`.

### Changed

- The workflow, Codex and Pi guides describe repair loops and blocker causes instead of the removed circuit breakers.

## [0.21.7] - 2026-12-20

### Fixed

- A local failure recorded in `TEST_RELEASE` moves to `LOCAL_REVERIFY_FAILED` first, so committing the repair no longer leaves the task unable to advance.
- `advance --recover` without the user's instruction is limited to a candidate stuck in test returning to repair or base sync. It needs a full Review, no test release in flight, and a target in the task's mode. A recovered repair state assigns the Developer until the candidate changes instead of reusing earlier evidence.
- `base-preflight` treats a running test integration as in flight and holds the test release lock while moving to `BASE_CHANGED`.
- Plan review recording, `PLAN_REVIEWING` and an unapproved `PLAN_PENDING_HUMAN` run the Gateway A plan contract; a failing plan returns to the Planner before the human is asked.

### Changed

- A `human_input_required` blocker names its `cause`: `user_sign_in`, `environment_unavailable`, `outside_authorization` or `pre_existing_defect`. The controller refuses any other.
- Verifiers register test accounts, prepare credits and fixtures, and make paid test calls within the project's standing test authorization, not under a preset-wide grant.
- Review roles record a blocked closure or Gateway B delta Review and leave the repair to the controller instead of stopping.

## [0.21.6] - 2026-12-19

### Changed

- A task stops for the user only at Gateway A, Gateway B, or an outside blocker: a sign-in only the user holds (GitLab, a deployment configuration platform, an external site's account), a test deployment that fails for a reason the candidate did not cause, or an unavailable test environment.
- Repeated blocked closures, Gateway B delta Reviews, test failures and Hotfix delta Reviews or change requests return to repair instead of stopping at the `review_revision`, `fix_per_bug` or one-delta circuit breakers. The thresholds stay in the configuration but no longer stop a task. A P3 boundary breach still stops.
- The Orchestrator may return a stuck candidate to a repair or base sync state with `advance --recover --reason "<observed evidence>"`, for example a test deployment the candidate broke. Other recoveries still need `--authorization-evidence` from the user.
- Verifiers register test-environment accounts and make the paid test calls the checks need without asking, whether or not the plan listed them.

## [0.21.5] - 2026-12-19

### Changed

- A blocked Gateway B delta Review returns to repair like a blocked closure. The `gateway_b_review` circuit breaker stops only after `review_revision` blocked deltas.
- In `TEST_RELEASE`, before a deployment is in flight, a recorded local failure routes to `TEST_FIXING` and `base-preflight` moves a drifted candidate to `BASE_CHANGED`. Neither needs `advance --recover` any more.
- The Gateway A checks for test delivery topology, requirement traceability and strict task paths run while planning, so a plan that approval would reject returns to `correct_plan` before the human is asked.
- Behavior seen in test that the approved scope does not change, such as an existing price, quota or upstream response, is a note on the row, not a failure or a human blocker. Verifiers spend no extra paid calls or approvals explaining it.

## [0.21.4] - 2026-12-16

### Changed

- Every TV step must be possible with the Verifier's black-box tools: allowed hosts, a browser or API client, test accounts and admin pages the guide authorizes. A check that needs cluster or instance control, deployment configuration, database writes, shared switches or fault injection is `unavailable` for TV and moves to local verification. The plan reviewer treats a TV step beyond those tools as an unverifiable check, and the plan templates state the limit.

## [0.21.3] - 2026-12-16

### Changed

- Test acceptance (TV) covers only outcomes that are observable after deployment and that test can exercise today. Each TV records its preconditions and test status (`available` with a source, `needs-user` with the exact input, or `unavailable`). An `unavailable` check moves to local verification, and a deferred local check follows the same rule. The plan reviewer treats an unsourced or absent TV precondition as an unverifiable check. Gateway A lists local-only ACs and every `needs-user` input.
- Each check has one observable success condition; a row that bundles several scenarios is split.
- Verifiers continue on a later test deployment that still contains the candidate instead of waiting, stopping or redeploying. Each attempt asks for human input once. Checks the user declines are recorded as `waived` from that answer, and earlier waivers on the same scope are re-recorded without asking.
- A blocked Review closure returns to repair automatically. The review circuit breaker stops for a human only when closure attempts reach `review_revision`, now 3 for Lean.

### Fixed

- Verification evidence from a later deployment of the shared test environment was rejected as stale even when that revision still contained the candidate. A task waiting for manual verification could neither record it nor redeploy. The controller now checks the observed revision with Git ancestry and keeps it as `observed_environment_revision`; a revision without the candidate is still rejected.
- A deferred local check can be closed by the user's waiver at verification and at Gateway B. Previously it required a test pass even when the environment could not run it.
- The manual verification hint lists every recorded human blocker with its check ID, instead of only the first.

## [0.21.2] - 2026-12-16

### Added

- `request-release-changes --type scope --authorization-evidence <decision>` can return a Lean task from manual acceptance to planning when the user decides the approved checks or ACs must change. The deployment and approvals are retired and Gateway A runs again. Missing input alone still resumes the same attempt.

### Fixed

- Task lookup ignores the copies of a ledger inside other tasks' docs worktrees, which previously made `status`, `next` and other commands fail with multiple matches. A newer completed ledger in the docs source wins over an uncleaned worktree copy.
- Worktree registration and local test candidate checks now expand Windows 8.3 short paths, such as a `RUNNER~1` temp directory, before comparing them with the long paths Git prints.
- `finalize-docs` now reclaims everything the worktree inventory lists as reclaimable for the completed task. Previously it skipped that task's directories directly under `.cc-nexs/` (such as `.cc-nexs/355-demo`) and its rebuildable caches under `.cc-nexs/drafts/`, and left them off the kept list. Anything that still names the task is now reported with its reason.
- `reconcile --confirm` now reclaims the task's artifacts right after recording `COMPLETE`, under the same rules as `finalize-docs`. A task merged or archived outside the controller no longer needs a separate `reclaim-worktrees` round, and the docs worktree stays for the archive step.

## [0.21.1] - 2026-12-12

### Fixed

- Validate the full candidate diff against approved task paths and active amendments. Blocked amendments return to planning. Git checks the resolved merge tree before carrying test evidence and approval across a base sync.
- Require a current plan, exact deployment and complete acceptance at approval and merge. A scope change or deferred generator requires a new acceptance run even if the commit stays the same. Reuse the same deployment where proven and reopen only outstanding local deferrals.
- Prevent skips from replacing a blocked plan review. New code reviews use stored panel results and explicit decisions on reported P0/P1 findings. A first review needs the full candidate. Automatic closure requires the original reproduction on the right repository.
- Bind local verification commands at plan approval. Require `--attempt` for test verification and check the revision, panel membership, selected models and allowed fallbacks. Count Lean product failures once per check and attempt, respecting configured repair limits.
- Distinguish parent IDs, dotted subtasks and numeric aliases. Verify registered worktrees on resume, preserve local edits and avoid filing a BUG under a different task.
- Use the same Windows launcher for both base integration drivers. Align the Lean and Hotfix instructions across Claude Code, Codex and Pi.

## [0.21.0] - 2026-12-12

### Added

- `init-lean` reserves the feature number, creates worktrees and initializes the localized task ledger. Repeating it with the reserved ID can resume setup or add missing repositories before review.
- `environment` shows a read-only inventory of test targets, cached branch lag, driver availability and guide locations. `verify-guides` resolves the candidate instructions after deployment.
- `next` and `--advance` on evidence commands persist ready transitions and stop at actions or gates. `status` stays read-only. `stats` counts automatic transitions and shows the latest recorded coverage.

### Changed

- Reduced shared prompts and runtime adapters. `workflow.delegation: adaptive` allows compatible hosts to handle routine planning and authorized implementation in session. Use `isolated` to always delegate. Independent assessment, high-risk work, explicit model overrides and parallel assignments retain isolation.
- Each Lean acceptance criterion needs a task and local or deployed evidence, with both kinds present across the plan. New Hotfix BUG scopes include numbered consumer checks. Existing bound documents keep their original hashes.
- Record each deployed check using `--evidence-json` instead of a free-text pass. Single, sharded and panel results distinguish local evidence, live observations, validated carry and authorized waivers. Every deferred check needs fresh test proof. Panels can opt into `verify.strategy: complementary` for shared coverage. The default is `full`.

### Fixed

- Review policy uses the full candidate diff, including earlier commits and both ends of a rename. A repair that first introduces a sensitive change gets a full Review. P2/P3 Hotfixes respect the configured policy.
- Resuming a pending Review can record its result without a rollback. Preserved reservation files no longer interfere with final documentation. Manual blockers retain the deployed attempt and cannot hide a product failure.
- Packaged and source controllers find their preset without host environment variables. Windows resolves explicit executables, npm launchers and supported UTF-8 Python launchers without implicit shell parsing.

## [0.20.0] - 2026-11-18

Fewer Review and test rounds, from the 0.18/0.19 sessions on both machines (5 Lean tasks, all rated high: 45 test attempts, 38 delta closures of which 2 blocked).

### Changed

- A Lean repair keeps the earlier Review instead of a delta closure when every blocking finding has a passing local check named by its id and the repair changed no sensitive path of the candidate's own diff (`review.carry`; merged base changes do not count). Otherwise one delta closure runs as before. The full Review still runs before test; the Judge runs only when a reviewer reports P0/P1; Gateway B shows the reviewed candidate and the paths changed since. The "at most one delta closure" wording, which made Orchestrators ask the user before every closure, is gone.
- The Planner raises `risk_tier` only for a mechanism the plan changes (funds rules, permission model, an external contract, existing data, infrastructure or concurrency), naming the mechanism and its files. Reusing existing billing, permissions, routes or storage does not count, and cross-repository work never does by itself. The plan reviewer treats an unsupported high rating as a misclassification too.
- Sensitive paths match infrastructure files and whole directory names. Module names such as `sa-deployment/` and files such as `BillingPage.tsx` no longer require a Review, block `--auto-plan`, or send an amendment to independent review; list business-critical code in `review.required_paths`.
- A high/critical plan edited after a passed plan review records `record-plan-review --skipped` instead of a re-review while `requirements.md`, the task table and the classification lines are unchanged.

### Added

- A blocked Lean test verification recorded from direct evidence must report every TV check and every check deferred from local verification (`passed`, `failed`, `not_run` with its reason and `blocked_by` or `required_input`, or `waived` with `authorization_evidence`), so one repair round gets every failure.
- Local verification refuses `deferred_to_test` for a matrix row typed `lint`, `typecheck` or `compile`; the Planner gives every changed code repository such a row.

## [0.19.0] - 2026-11-16

### Fixed

- P2/P3 Hotfixes were still reviewed on Codex and Pi. The generated Hotfix skills (and `verify-local`) said every severity, including P3, requires an independent Review, contradicting the Hotfix command and the controller; Orchestrators obeyed the skill and, once `review-panel` refused, dispatched a reviewer outside the ledger. The adapters now state the policy (P0/P1 reviewed before test, P2/P3 straight to test) and that no reviewer, formal or informal, is dispatched when `cc-nexs status` says none is required. The Lean and Hotfix run rules say the same.
- The Codex and Pi adapters name `cc-nexs dispatch` for model selection instead of the `modelGateway` module.

### Added

- `cc-nexs commit-candidate <id> --repo <repository-id> --message <text> --path <path>` commits the declared paths of an assigned worktree as the candidate. The step had no command, so Orchestrators imported `git-custodian.mjs` for it.

## [0.18.0] - 2026-11-10

Fixes from the first week of 0.17.0 tasks.

### Added

- `cc-nexs dispatch <id> --role <role> --reason <text>` and `dispatch-result` resolve and record role models from the task's own config, progress and plan. Orchestrators had been importing controller modules to assemble model gateway requests; the run and model rules now name only CLI commands and forbid importing `lib/`, hand-written progress events, and per-task control or driver scripts.
- `cc-nexs status` warns when the ledger holds events no controller writes.

### Fixed

- A Review the policy does not require is refused: `advance` no longer accepts a Review state for such a candidate, and `review-panel`, `run-reviewer`, `record-reviewer` and `record-review` say so. P2/P3 Hotfixes and low/medium Lean tasks had still run a reviewer panel and a Judge. A task already in a Review state may finish it.
- A newer runtime of the same major resumes a task an older one started (0.16.1 tasks could not resume a test release on 0.17.0); only a downgrade is refused.
- `reclaim-worktrees` listed nothing in a workspace holding 120 GB. It now reclaims the idle `scratch/` of an active task, clean worktrees no task owns (branch kept), and directories created beside the managed ones under `.cc-nexs/runtime/`, and reports unknown directories under `.cc-nexs/` with their age. See `commands/git-custodian.md`.
- Claude command entry points state that the command is already loaded, so a model no longer calls the Skill tool for it, gets refused, and stops.

### Changed

- Tests, fixtures, snapshots, callers changed only to keep compiling, and the conflicting paths of a test integration need no plan amendment.
- When the recorded test pipeline is canceled or stalled and a later one ran on the same branch, the Orchestrator records the later pipeline itself.

## [0.17.0] - 2026-11-06

### Changed

- A Lean code Review runs only where `review.policy` requires one, and then before test; every other candidate goes from local checks straight to test, where verification is the gate. `review.policy` requires a Review: `risk` (default) for high/critical plans, plans without a bound risk tier, and candidates touching auth, permission, security, secret, migration, schema, SQL, payment, billing, deployment, CI, or `review.required_paths`; `always` for every task. A Hotfix is reviewed before test when it is P0/P1; P2/P3 go straight to test. Test release and release approval require a Review only when the policy does, the release binding records the decision, and `cc-nexs status` prints it. `delivery_lane` no longer changes the order and still decides `--auto-plan` eligibility.
- Test branches are shared overlays: another task's commits on a dedicated target are recorded (`delivery.test.target_shared`) instead of refused with `TARGET_OCCUPIED`, and switching the target is not a scope change.
- A resumed test release accepts a later pipeline that deploys a revision containing the integration; the earlier pipeline is kept in `superseded_pipelines`.
- Base preflight and release keep the tested candidate, its Review and test evidence when the base moved but the candidate still merges cleanly (git merge-tree, git 2.38+); overlapping paths join the merged-tree checks and are recorded as `overlap_paths`. Only a merge conflict reports `BASE_CHANGED`.
- `advance` accepts only the step's next state or a defined outcome of that action; escalating to `HUMAN_INTERVENTION` stays open, and any other jump needs `--recover --authorization-evidence`, recorded as `state.recovery_authorized`.
- Local checks run the affected generator or validator instead of a whole production build, which is added only for build configuration, dependency, or lockfile changes.
- A repair's test attempt reruns failed or blocked checks, checks the repair can affect, and regression smoke rows, carrying unaffected results forward with a cited proof.
- Runs wait for CI inside the run and never end a turn just to report progress.
- When the base moves and really conflicts with a tested candidate, the candidate is synced, built locally, and released through its MR without another Review or test attempt; an earlier Gateway B approval carries over. `approve-release` and `release-base` accept it only when Git proves each repository is the tested commit plus base merges and nothing else.
- Hotfix: local checks that only the local environment prevents may be deferred to test (`deferred_to_test`), and a configured `verify.panel` verifies Hotfixes too.

### Added

- Test integration replays conflict resolutions the workspace already recorded (rerere), takes the test side of a repository's `test_keep_target` paths, and redoes the merge on the new tip (up to three times) when another task pushes first; automatic resolutions are recorded as `delivery.test.conflicts_auto_resolved`.
- `release-test --resume --wait[=<minutes>]` resumes the same attempt with backoff until it leaves `deploying`/`awaiting_receipt`.
- Plans declare the verification accounts and data each acceptance check needs and how to prepare them; Verifiers prepare them without asking again and use the signed-in account as is.
- `baseline_failed` local evidence records a check that fails the same way on the candidate's merge-base, which the controller proves; it does not block and is listed at Gateway B.
- `verify.panel` runs two or more Verifiers on different models over the same matrix; `record-test-verification --verifier-json` merges their per-check results, a failure only one Verifier saw needs another Verifier's rerun (`--confirm-json`), and `verify-panel` lists who to dispatch.
- `cc-nexs heavy -- <command>` runs builds, test suites and dev servers in one of `workflow.local_verify.heavy.slots` shared by the workspace, with Node and Maven memory caps; a local verify driver holds one slot while it runs.
- `finalize-docs` reclaims what the finished task left behind (merged code worktrees, conflict copies, verification artifacts, task files).
- `share-progress` publishes a task's progress snapshot to a `cc-nexs/progress` branch of the docs repository at every stop; `stats --all --remote` reads every machine's shared tasks.
- `stats --all` reports recurring test conflicts, verification outcomes and stops for a person, with a suggestion for each shared cause.

### Fixed

- CLI reviewers (`codex-cli`, `pi-cli`) start on Windows, where npm and pnpm install them as `.cmd` shims, without a shell.
- `stats --all` counts active tasks in their docs worktrees once each and no longer counts template progress files.

## [0.16.1] - 2026-11-04

### Added

- `review.panel` can be keyed by runtime (`claude`, `codex`, `pi`) so each host uses its own reviewers; a runtime without a list gets the single native reviewer. Stored reviewer results record their runtime and only count for that runtime's panel.

## [0.16.0] - 2026-11-04

### Changed

- Code Review runs the configured review panel: every reviewer gets the same brief (break this change, prove each finding with a run) instead of one lens each, and the Judge keeps every verified finding from any reviewer. `review.panel` sets the reviewers (one entry is one reviewer; none configured is one native reviewer on the Reviewer role's routing), and `review.skills` lists files every reviewer reads first. A reviewer is a native subagent or an agent CLI (`codex-cli`, `claude-cli`, `agy-cli`, `dsh-cli`, `pi-cli`); new `review-panel`, `run-reviewer`, and `record-reviewer` commands store each reviewer's findings, and `record-review` checks that the whole panel reported on the models listed.
- A tested candidate is released unchanged when the base only changed disjoint sensitive paths (dependency, configuration, DTO, contract); the paths are recorded as `unverified_sensitive_paths` and left to the base branch's CI. Overlap and conflicts still return the task to `BASE_CHANGED`.
- Same-AC amendments with ordinary paths in the same repository activate at once and are checked by the final Review; the Developer no longer stops for them. Test-integration amendments and sensitive paths still get an independent review.
- The Planner keeps local checks to the affected tests, lint/type checks, and a run of the changed page or endpoint, leaving Test merge-tree builds and packaging proofs to CI; the plan reviewer no longer blocks on requests for stronger checks than an AC needs.

## [0.15.1] - 2026-11-04

### Fixed

- `/cc-nexs:verify-skill` requires helper scripts to read the account only from `CC_NEXS_TEST_USER`/`CC_NEXS_TEST_PASSWORD` and to run through `cc-nexs test-account --`, forbids reading credential files themselves and putting a credential or derived hash on a command line, describes accounts by properties instead of identity, and checks all of this before handing over; `--refresh` applies it to existing scripts.

## [0.15.0] - 2026-11-04

### Added

- `browser-provider --runtime <claude|codex|pi>` freezes one Verifier browser per attempt: Claude Code and Pi prefer ego lite when its probe passes (Claude Code falls back to `chrome-devtools-mcp`, Pi to the headless computer-use Verifier), and Codex uses its in-app/Chrome session.
- `release.test.credential_ref` resolves `env:<USER_VAR>,<PASSWORD_VAR>`, `dotenv:<untracked file>#<USER_VAR>,<PASSWORD_VAR>`, and `keychain:<service>/<account>`. `test-account --check` reports readiness without values, and `test-account -- <command>` passes the account to that command only, as `CC_NEXS_TEST_USER` and `CC_NEXS_TEST_PASSWORD`.

### Changed

- The preset defaults `release.test.browser.claude_provider` to `ego-lite` with `claude_fallback: chrome-devtools-mcp`.
- Verifiers drive journeys themselves in the frozen browser, reuse its signed-in session before the configured account and ask the human last, screenshot each journey's end state and check layout, error/empty/loading states, and console errors, and report account preconditions (such as credits) as `manual_required`.
- `/cc-nexs:verify-skill` writes journeys as browser steps with account preconditions, ships scripts only for the Doctor and API probes, and `--refresh` converts journey scripts into steps.

### Fixed

- The ego lite probe accepts the ready marker on stderr, where the embedded runtime writes without a terminal, so Pi and Claude Code no longer fall back when ego lite works.

## [0.14.1] - 2026-11-04

### Added

- Verification guides can live outside the code repository. `/cc-nexs:verify-skill <repo> --docs` writes the guide and feature map to the workspace docs repository under `.cc-nexs/verify/<repo>/` (shared and versioned once committed to its base branch), and `--workspace` writes them to `<workspace>/.cc-nexs/verify/<repo>/` (local only). `verify-guides` uses the first guide it finds: the candidate commit, then the docs repository's committed base (`origin/<base>`, else `<base>`), then the workspace; it prints the source and an exact read command.

### Changed

- `/cc-nexs:verify-skill` never writes credential values (it names the variable or secret store instead and searches its output before handing over), keeps screenshots and other evidence outside every repository, and confirms that `git status` shows nothing from the run besides the guide.

## [0.14.0] - 2026-11-04

### Added

- Review is split into parallel Finders and a Judge. Finders search the exact candidate through one lens each (`correctness`; `contracts-data` from medium risk; `security` from high risk, with Hotfix severity mapped to the same tiers) and return findings without writing; a Judge that did not search reruns every P0/P1 command, merges duplicates, and writes one `cc-nexs-review` block. `rules/review-findings.md` defines the contract for all runtimes.
- `record-review --document-findings` derives the Review status from that block: only a P0/P1 failure demonstrated by a run and confirmed by the Judge rerun, or an unrefuted candidate/evidence mismatch, blocks. Trace-only findings are unproven, refuted findings are counted separately, P2/P3 are advisory, and malformed findings are rejected without blocking. The block must match the exact candidate, the round, and the finder lenses the risk tier requires.
- Unproven user-observable findings go to the Verifier as `probe:<id>` checks when the Review runs before test, and Gateway B lists them.
- `/cc-nexs:plan <id> --from <file>` takes a plan the user wrote in a runtime's plan mode; the Planner only normalizes it into requirements and approval scope.
- `/cc-nexs:init --auto-plan` sets `auto_plan` in the feature config, and `approve-plan --auto` passes Gateway A only for a fast-track, low/medium plan whose plan review is not blocked and whose task paths avoid schema/migration, auth/permission/secret, payment, and infrastructure/deployment paths.
- `/cc-nexs:verify-skill <repo> [--refresh]` writes or audits `.cc-nexs/verify/README.md` (launch, doctor, drive, evidence, cleanup) and a feature map in a code repository. `verify-guides <id>` lists each candidate repository's guide and feature entries from the exact candidate commit, and Verifiers drive the app through it.
- `record-test-verification --shard-json` records parallel shard Verifiers: every TV row must be assigned, every assigned check needs evidence, any blocked shard blocks, and the controller writes one merged acceptance section into `plan.md`.
- `stats --all [--since <date>]` aggregates every v2 Lean/Hotfix task in the workspace; task stats now separate auto and human approvals and skipped plan reviews, and count Review rounds, classified findings, and test verdicts.

### Changed

- The independent plan review runs for high/critical plans. A low/medium plan records `record-plan-review --skipped --reason`, bound to the plan hash; the controller refuses a skip for high/critical. The Plan Reviewer checks facts and must cite what a P0/P1 contradicts.
- Plans name the affected feature-map entries, each with a TV regression smoke.
- The Hotfix Reviewer can run checks and repros (Bash); Git mutation stays blocked by the existing hook.
- Legacy `record-review --passed|--blocked --finding` is refused once the review document holds a `cc-nexs-review` block.

## [0.13.1] - 2026-11-03

### Added

- The reference GitLab drivers work without API tokens. The Test driver with `--receipts <dir>` returns `awaiting_receipt` with an exact `record-receipt` command and turns what the signed-in GitLab pipeline or operations publication page shows into release evidence; a recorded pipeline identity never changes. The MR driver with `--receipts <dir>` resolves an MR that push options cannot create or report from a URL recorded with `record-mr`.
- `release-test` prints the driver's reason for a waiting attempt, and the run rule tells the Orchestrator to record only browser-observed facts with it.

### Fixed

- The reference GitLab Test release driver finds deploy jobs in child pipelines, requires every matching deploy job to succeed, keeps a manual gate or deploy job pending, and returns `awaiting_receipt` instead of an error when the token is missing or the API is unreachable.

## [0.13.0] - 2026-11-03

### Added

- `finish-base-sync <id> [--path <repo>:<path>]` completes a `sync-base` merge that stopped on conflicts. It stages the reported conflicts and named paths, refuses leftover conflict markers or unnamed changes, commits with the candidate and base as parents, and moves the candidate ref.
- `derived_binding: before-final-test` in the approved plan leaves declared derived paths at their base values through implementation and Test rounds. Once a candidate passes Test, `nextStep()` returns `bind_derived`; after the Developer runs the declared generator and Custodian forms the candidate, `record-derived-binding <id>` records it, and local verification, Review and one final Test attempt follow. The default `each-candidate` keeps the existing behavior.
- Reference GitLab drivers in `examples/drivers/`: `gitlab-mr-driver.mjs` creates or finds the MR from the feature branch at the exact candidate, and `gitlab-test-release-driver.mjs` reads pipelines through the API, accepts a later pipeline that contains a superseded integration, and can play named manual jobs.
- `stats <id>` reports active and elapsed time, Test attempts and deployments, conflict time, deploy wait, and human approvals from the event ledger.
- Plans list post-release steps as `- [ ]` lines in a post-release section. `status` and `finalize-docs` print the open ones, and a `COMPLETE` summary reports the task as merged, not live, while any remain.

### Changed

- A dedicated Test target (a branch other than the workspace `test_branch`) refuses integration with `TARGET_OCCUPIED` when it carries commits that are not in the base, the candidate, or the task's earlier integrations.
- The Test integration policy can mark a derived path "keep the Test side"; Test conflicts on it take the Test branch version unless the candidate changes content Test must show.
- When the test environment relaxes a production check, the plan puts the production-strict command for the affected area in the local verification matrix, and plan review treats relying on Test for it as P1.
- `advance --reason` is limited to 300 characters of plain sentences.
- Resume reads `cc-nexs status` and progress; an Orchestrator checkpoint whose revision differs from progress is only a hint and is rewritten.

### Fixed

- `reconcile` could not record `COMPLETE` for a task with a failed base release attempt. It now records the proven integration as a reconciled base attempt first.

## [0.12.0] - 2026-11-03

### Added

- Task files: Orchestrator-created files for a task belong in `.cc-nexs/runtime/tasks/<id>/`, with rebuildable copies (source exports, dependency installs, builds) only in its `scratch/`. `cc-nexs status` prints the path, and `reclaim-worktrees` removes the directory once the task is complete.
- `reconcile <id> [--confirm <token>]` records `COMPLETE` for a task whose work reached its bases outside the controller, such as a task from a retired mode or a manual merge. Every assigned code repository must prove its candidate, or branch commits beyond the recorded base, are in the base by ancestry or as equivalent patches, and the user confirms the exact plan shown. It never archives docs or deletes branches.

### Changed

- `reclaim-worktrees` also removes dependency and build caches (`node_modules`, `.next` and similar) in legacy `.cc-nexs/drafts/<task>/` directories of complete tasks. Other draft content and Git checkouts are reported for manual inspection.
- Progress from a retired mode is read as an active legacy task with a `reconcile` hint instead of being skipped. Unmerged branches report how many commits are patch-equivalent in the base. Leftover `cc-nexs-mr-*` branches from releases before 0.11.0 are listed with their merge status; remote branches are still never deleted.
- Lean and Hotfix Verifiers keep running every executable check after a failure and report all failures together.
- A Lean test repair fixes every reported failure in one round and passes locally (a `browser:` row or targeted test against the deployed test backend for frontend fixes) before the next deployment.

## [0.11.0] - 2026-11-03

### Added

- `finalize-docs <id>` creates the final docs candidate of a `COMPLETE` task, integrates it through the same route as code (MR driver or non-force push), and removes the docs worktree, branches and candidate ref after remote proof. It refuses before committing when the docs worktree holds files outside the archived paths, and a rerun resumes a pending docs MR.
- `base-preflight <id>` checks each configured base read-only before Gateway B. A base that can no longer take the candidate unchanged moves the task to `BASE_CHANGED` (Hotfix: `HOTFIX_BASE_CHANGED`) so it is synchronized before anyone is asked to approve it.

### Changed

- **Protected-base MRs come from the feature branch.** With `release.base.driver` configured, the MR source is the assigned feature or Hotfix branch at the exact approved candidate. The controller no longer creates a synthetic merge commit or a `cc-nexs-mr-<repo>-<commit>` branch. Sensitive-path checks run on a local merged tree that is never pushed, and the proof records that tree.
- **Driver contract.** `ensure_merge_request` now receives `{repository, sourceBranch, sourceCommit, targetBranch, targetBefore}` without `integrationCommit`. The driver pushes `sourceCommit` to `sourceBranch` (non-force) and finds or creates the MR. Drivers that validated the old branch name or merge parents must be updated.
- A merge is proven only when the target merged the candidate itself (first-parent chain or direct parent of a first-parent merge). A source that moved beyond the candidate is `MR_SOURCE_DRIFT`. After proof the remote feature branch is deleted.

### Fixed

- A release-base rerun after the MR merged recorded the MR as still pending and overwrote `target_before`. Reruns now keep the first `target_before` and MR and add the merge commit and its relation.
- The final docs candidate cleared the archived task's release approval and Review evidence, so a `COMPLETE` archive showed `release.approved=false`. It now keeps them.

## [0.10.0] - 2026-11-02

### Added

- `amend-plan` and `record-amendment-review` record extra paths needed to close an approved AC in a reviewed ledger outside `APPROVAL-SCOPE`. The Gateway A binding and existing approvals stay valid, and no human question is needed. New ACs, crossed non-goals, weakened checks, and permission, data, infrastructure, public-contract, or production changes still use `scope`.
- Lean plans declare baseline fast-check results, terminal-consumer sampling, Test operations authorized once at Gateway A, and a Test integration policy. Planner and Plan Reviewer treat them as part of the plan.
- `cc-nexs status` prints delivery milestones for the current candidate and the attempt blocking them; questions and blocker reports to the user must state them.

### Changed

- A `scope` request is also accepted from `LOCAL_VERIFY_FAILED`, `LOCAL_REVERIFY_FAILED`, and `TEST_MERGE_CONFLICT`, which previously had no route back to Gateway A.
- Integration-only Test conflicts may regenerate declared derived paths, and integration checks are not added to the plan as new gates.

## [0.9.0] - 2026-11-02

### Added

- Driver runs get a managed attempt directory, `.cc-nexs/runtime/verify/<task>/<attempt>/`. The payload carries `scratch_dir`, removed when the attempt ends on success and failure alike, and `artifacts_dir`, which is kept with the driver logs and a receipt holding their hashes. Scratch stays when it holds a dirty Git checkout or the driver's result names it.
- `doctor --worktrees` and `reclaim-worktrees` list `.cc-nexs/runtime/verify/`, keeping running attempts and the logs of active tasks and reclaiming the rest through the existing confirmation token.
- Local verification checks free space against `workflow.local_verify.min_free_gb` (default 10; 0 disables it) on the workspace and candidate worktree volumes. Below it, inactive scratch is reclaimed once; if a volume is still too low, verify-local stops with a blocker. `verify-local --preflight` runs the same check for the direct-evidence path.
- Local verification matrices accept `browser: <start command> @ <page path>` rows. The parent Orchestrator runs them and records `method: "browser"`, the exact command, and concrete `proof` instead of an exit code; a passing result still needs one executed command.

### Changed

- Local verification is now defined as a fast check before test acceptance: frontend lint, type check, targeted tests, and browser checks; backend targeted tests; and a full production build only when the change touches build configuration, dependencies, lockfiles, route generation, or publishing.
- Hotfix Developers run targeted checks and leave the frozen matrix to `verify-local`.
- Integration-only test conflicts are checked with targeted tests in the recorded worktree, without a source export or full production build.

### Fixed

- The local verification matrix parser now reads the `Command/Driver` column used by the en-US Lean and Hotfix templates, so those matrices are bound and enforced.

## [0.8.0] - 2026-10-30

### Added

- `cc-nexs status <id>` prints the feature's state, revision and `nextStep()` result (next state, action, role, stop, circuit breaker). `cc-nexs advance <id> --from <state> --to <state>` persists one run-loop transition and rejects a stale `--from`. `buildWorkflowSnapshot()` builds the `nextStep()` input from progress and config, replacing the hand-assembled snapshot in `run.md`.

### Changed

- **`release.base.driver` now pushes the MR source branch itself.** The controller no longer pushes `cc-nexs-mr-<repo>-<commit>` before calling the driver, so GitLab `merge_request.*` push options create the MR instead of being ignored on an unchanged ref. A pending receipt is rejected unless `origin/<sourceBranch>` equals the integration commit. Drivers that only call an API and relied on the controller's push must now push the branch.
- A Lean feature in `TEST_VERIFY_FAILED` can run `request-release-changes --type scope` when the fix needs paths or ACs outside the approved plan. It follows the existing scope path back to Gateway A and keeps the branch, worktrees and failed attempt. Each change request records `from_state`.
- `run-lean.md` limits `deferred_to_test` to checks the local environment kept from running. A check that ran and failed an assertion stays `failed`, even when it also fails on the base commit.

## [0.7.3] - 2026-10-29

### Fixed

- `/cc-nexs:compound <id>` run outside a dispatch (without `CC_NEXS_REQ_DIR`) now finds the requirement under the workspace's configured docs repository instead of a hard-coded `all-docs/`, so a docs repository at another path such as `alldocs/` works. Projects without a workspace config still fall back to `all-docs/`.

## [0.7.2] - 2026-10-29

### Fixed

- Test delivery no longer stalls when CI deploys a later tip of the shared test branch or reports a short SHA. A deployed `environment_revision` is accepted when its full commit contains the recorded integration commit; the controller records the actual deployed commit with an `exact` or `contains` proof, and Gateway B and test-environment exceptions honor that proof. This applies to Lean and Hotfix alike.

## [0.7.1] - 2026-10-29

### Fixed

- A model selection's `thinking` or `reasoning_effort` in a higher config layer (overlay, project, feature, role) now replaces a lower layer's `effort` instead of being silently shadowed by it.
- Test release and base release refuse a candidate that contains history from a test branch's first-parent chain (`TEST_HISTORY`). A feature branch that merged, rebased onto or pulled test would otherwise carry other unreleased features into the base branch.

### Changed

- Pi role dispatch accepts an explicit `max` thinking level.
- The Git guard now blocks every session, the orchestrator included, from merging, rebasing or pulling a configured or switched test branch inside a cc-nexs workspace. Claude Code and Codex enforce it through the hook, Pi through its extension.

## [0.7.0] - 2026-10-25

### Removed

- **Fast and Full modes**: `mode=fast`, `mode=full`, and legacy `lite` are removed together with their state machines, run rules, roles (Repo Scout, Planner, Tech Lead, SA, QA, Evaluator, Fullstack, Reviewer, Verifier), commands, templates, G1/G2 gates, Sprint state, implementation ownership/delta controllers, feature README sync, and the legacy progress.md migration. Unsupported modes now fail closed. Requirements use Lean; repairs use Hotfix.
- **preset-minimal**: The three-role preset and its install scripts are removed; `preset-standard` is the only published preset.

### Added

- **Independent Lean plan review**: A new `lean-plan-reviewer` role checks `requirements.md` and `plan.md` against the code before Gateway A and blocks only P0/P1. A blocked first round returns to the Planner once; later results go to Gateway A with open findings. `record-plan-review` binds the result to the plan hash and persists the next state, and Gateway A refuses a plan without a review of that exact hash.
- **Requirement traceability at Gateway A**: Every `AC-xxx` row in `requirements.md` must appear in a task row, a local check row, and a test check row of the approved plan scope, and the plan may not cite criteria absent from the requirements.

## Earlier notes (0.4.0 – 0.6.0)

### Added

- **Three-runtime risk-driven automatic model escalation**: Added `risk_tier`, `models.routing`, a provider-neutral `escalated` profile, and a unified resolver. Lean high/critical automatically escalates the Planner/Reviewer, Hotfix P0/P1 automatically escalates the Reviewer; an explicit feature profile takes final precedence, and decisions output the risk source/signals/matched rules. New templates no longer hard-code `models.roles`, and `/cc-nexs:migrate-feature-config` safely migrates historical features; Gateway A also binds the concrete risk.
- **Hardened escalation review**: Historical Gateway A derives risk only from hash-matched approved scopes, and unknown risk is conservatively escalated as high; `migrate-feature-config --bind-plan-risk` provides auditable backfill. The docs now cover native-agent model availability and the low-budget mapping requirements for all roles in Fast/Full.
- **Lean default token-saving flow**: Two human gates, one consolidated Review, worktree/feature branch isolation, local verification bound to the exact candidate, and test/base release; Gateway B feedback is triaged by evidence / implementation / scope and synced back to the single requirements/plan document. Builds now select by changed module, run in parallel with dependency awareness, and cache by exact candidate; Claude Code, Codex, and Pi all support per-role configuration of model and effort/thinking.
- **Hotfix mini-Lean**: Hotfix is now an independent `mode=hotfix` requirement that creates its own feature/worktree from the latest base and maintains only one `hotfix.md`; P0/P1/P2 get one consolidated Review, P3 is skipped after the machine boundary, and the entire fix lifecycle allows at most one delta. The exact candidate first goes through test black-box acceptance, and only after Gateway B approval does the same candidate enter base. Claude Code, Codex, and Pi use dedicated configurable roles.
- **Per-feature README auto-sync**: After every orchestrator state advance, `syncFeatureReadme(...)` is called automatically to refresh the AUTOGEN sections of `doc/<id>/README.md` (current status / artifact index / contract coverage snapshot / pending manual integration), delivering on the README template's promise that "the first thing to do when entering the directory is to read this file."
  - New file: `packages/core/lib/readme-sync.mjs` + unit tests
  - templates/README.md restructured: added `<!-- AUTOGEN:status START/END -->` anchors; the "Next actions" subsection moved outside the anchors for manual maintenance
  - Trigger points: after transitionState in `/cc-nexs:run`, before the human gate, and before COMPLETE; the initial README is seeded after `/cc-nexs:init` completes
  - **Backward compatible**: Old READMEs without AUTOGEN anchors → readme-sync skips automatically + warns, without forcing changes
  - **Fail-safe**: sync errors only console.warn and do not block the main flow
  - **Idempotent**: returns `no_change` when a rerun produces no changes and writes no file (avoiding git noise)
  - tech-lead-claude.md anti-patterns now include "do not manually edit AUTOGEN sections"
- **`docs/solutions/` compounding capture mechanism**: Added a `compound` side-channel role + `/cc-nexs:compound <id>` command; after a requirement wraps up, "non-obvious lessons" are deposited into the repo-level `docs/solutions/<topic>.md`. In the RECON phase of the next similar requirement, Repo Scout automatically greps for `frontmatter.keywords` hits and extracts them into repo-context.md `## 7.6 既往教训命中`, so the Planner avoids the pitfall on the very first draft — this is the literal definition of cc-nexs compounding.
  - New files: `agents/compound-claude.md`, `commands/compound.md`, `templates/solution.md`
  - **Strong-signal filter**: A solution is produced only when at least one of the following holds: "the same BUG fixed ≥ 2 times / SA feedback repeated across sprints / RECON overturned / acceptance rejected / spec change ≥ 3 lines"; if none applies, **forcing a write is forbidden**, and "skipped" is written to compound-summary.md
  - **Dedupe by frontmatter.slug**: Multiple requirement triggers on the same topic → Edit the existing file to append observations rather than creating a new one
  - Side-channel command that **does not enter the state machine** — supports going back over historical requirements (`--force` skips the COMPLETE check), keeping the state machine simple
  - run.md COMPLETE output adds a one-line "💡 suggest running /cc-nexs:compound" hint, but does not enforce it
- **AGENTS.md / CLAUDE.md grounding**: Repo Scout's workflow gains step 1.5, which scans the project root's AGENTS.md (preferred) / CLAUDE.md (fallback) and extracts project-level mandatory conventions (naming/injection/banned APIs, etc.) into repo-context.md `## 7.5 项目级强制约定`. This keeps the Planner from colliding with project-level mandatory rules when designing the spec.
- **RECON phase (current-state survey)**: Before the Planner drafts the spec, a new `repo-scout` role runs in an independent session to scan src/ and produce `repo-context.md` (a factual inventory of comparable configuration/Service/Mapper/pages/API/DTO). The Planner still keeps the iron rule of "do not read src/", but obtains current-state information indirectly through repo-context.md, avoiding a spec designed in a vacuum that is disconnected from the existing codebase.
  - New files: `agents/repo-scout-claude.md`, `templates/repo-context.md`, `commands/recon.md`
  - State machine (full mode): `REQ_DRAFTED → RECON_DONE → SPEC_DRAFTED`; `SPEC_NEEDS_REVISION` does not rerun recon
  - fast mode: recon is folded into a pre-step before `/cc-nexs:fullstack --phase=spec`, and the state machine does not expose RECON_DONE
  - The spec.md template's "Impact scope" section now mandatorily adds a "current-state comparison" subsection (reuse / extend / new + rationale + conflict points)
  - **Backward compatible**: When the preset does not enable the `repo-scout` role, `REQ_DRAFTED` jumps directly to `SPEC_DRAFTED` (old behavior)
- `using-worktrees` skill (`packages/preset-standard/skills/using-worktrees/SKILL.md`): detects whether it is already in a worktree → `git worktree add .worktrees/<id>-<slug>` → automatically adds a `.gitignore` entry to the host repo → creates the `feature/<id>-<slug>` branch. Three special adaptations were made for cc-nexs: a fixed `.worktrees/` path (instead of `.claude/worktrees/` used by Claude Code's built-in EnterWorktree), nested init refusal, and auto-committing the gitignore.
- `/cc-nexs:build` command + `lib/build-selector.mjs`: automatically selects build/test commands based on the git diff. `cc-nexs.config.yml` gains a `paths_override.modules[]` field, where each module contains `name`, `match` (glob array), `build_cmd`, and `test_cmd`. The selector uses `git diff <diff_base>...HEAD` + `git status --porcelain` to obtain changed files and matches them against each module's globs; matched modules run their commands serially in yml order, and if nothing matches it falls back to the top-level `paths_override.build_cmd` / `test_cmd`.
  - Cross-module changes run all matched modules in sequence; any failure fails fast.
  - Leaving the top-level `build_cmd` empty = do not run a build when there are only docs/no source changes.
  - `paths_override.diff_base` defaults to `main`; if your main branch is named something else (`master`, `develop`), override it.
  - Usage: `/cc-nexs:build [--phase=build|test|both] [--dry-run]`.

### Fixed

- Windows-native Codex/Claude hook startup no longer depends on `${VAR:-fallback}`: the plugin root is resolved by Node from `PLUGIN_ROOT` / `CLAUDE_PLUGIN_ROOT`, supporting spaces and Chinese paths; the local installer adds an isolated Home, atomic config writes, preset mutual exclusion, and Windows CI/smoke coverage.
- Hotfix test blocks now persist a counter and trip the breaker at the `fix_per_bug` threshold; once the single delta has been consumed, the fix loop is not re-entered; rewriting the same test attempt is not counted twice.
- P3 boundary violations are now structured as `HOTFIX_P3_BOUNDARY_BLOCKED -> HUMAN_INTERVENTION`, and on pass the machine proof is bound to the exact candidate, preventing an abnormal Orchestrator exit or evidence loss.
- Lean local re-verification records the `review` / `test` / `gateway_b` source and returns to the precise fix state after a failure; controller-level coverage is completed for the three categories of Hotfix Gateway B feedback.
- The Lean Gateway A plan adds complexity and mode-fit fields; the Planner explicitly recommends Full for high-coupling, contract-breaking, and high-risk changes, with humans deciding whether to start a separate flow.
- `lib/config-loader.mjs::parseYaml` rewritten as a recursive descent parser. The previous stack-machine version crashed on nested array-of-object structures (e.g. `forbidden_patterns:` + `excludes:` arrays, `modules:` + `match:` arrays), but because the loader had not previously been called on the orchestrator's critical path, the bug remained hidden. The fix correctly parses every structure in `preset-standard/preset.yml`, with new capabilities: inline flow arrays (`["a","b"]`) and `#` inside strings no longer being truncated as a comment.

### Changed

- **BREAKING (default behavior)**: `/cc-nexs:init` now creates an independent git worktree at `<repo>/.worktrees/<id>-<slug>/` by default, so multiple requirements can be developed in parallel; it no longer runs `git checkout -b` directly in the current directory.
  - `--no-worktree` falls back to the old behavior
  - Running init again inside a worktree is forbidden (one worktree per requirement)
- `/cc-nexs:run` adds Step -1: checks whether cwd is inside the expected `.worktrees/<id>-*`; if not → refuses and prompts the user to `cd`. Requirements created with `--no-worktree` are unaffected.
- `/cc-nexs:run` prints the manual worktree cleanup command (`git worktree remove`) on `COMPLETE` and does not clean up automatically.

### Migration Guide

Users who want to keep the old `git checkout -b` flow: add `--no-worktree` to every `init` command. Alternatively, configure a default in `cc-nexs.config.yml` (not yet implemented; may be added later).

## [0.3.0-dev] - 2026-05-22
Added **fast mode**: a single-sprint, three-role merged pipeline that uses ~50% fewer subagent calls than full mode, suited to small changes to a single endpoint or module.

### Added

- 3 merged roles:
  - `fullstack-claude` (merges Planner + Tech Lead): handles spec drafting + coding + doc sync + bug fixing in one pass
  - `reviewer-codex` (merges SA code review + Evaluator contract acceptance): a single codex call produces both sa-code-review.md + acceptance.md
  - `verifier-codex` (merges QA cases + run + regression): the first call produces both test-cases.md + test-report.md
- 3 slash commands: `/cc-nexs:fullstack` / `/cc-nexs:review` / `/cc-nexs:verify`
- preset.yml adds a top-level `modes:` field declaring enabled + state_machine + thresholds_override for both full and fast modes
- core/lib/state-machine.mjs adds a `mode='fast'` branch: the state sequence is `BUILD → TEST → [FIX → REGRESSION]* → ACCEPT → COMPLETE`, with no SPRINT_<N>_* naming (single sprint enforced)
- core/schemas/preset.schema.json adds `modes` validation
- templates/config.json adds a fast option and selection guidance to `_mode_options` (`_mode_选择建议`)
- templates/progress.md splits the state-machine dictionary into two sets of tables, full and fast

### Changed

- preset.yml version `0.2.0-dev → 0.3.0-dev`, with the description now noting "supports both full and fast modes"
- run.md adds Step 0.5 (resolve mode) + a role → command dispatch table (columns per mode) + a fast-mode merged parsing section (parse both md files at once after state=ACCEPT)
- fast mode has stricter circuit-breaker thresholds: `review_revision: 2` / `fix_per_bug: 2` (full mode is still 3 / 3); after 2 fixes on the same BUG it stops for a human, with no TECH_LEAD_REVIEW fallback role

### Choosing a Mode

| Use full when | Use fast when |
|---|---|
| Cross-module, includes DB schema changes | Single module, single endpoint |
| Involves external contracts or compliance risk | Change ≤ 800 lines of diff |
| Sprint slices ≥ 2 | No concurrency or transaction complexity |

## [0.1.0] - 2026-05-17

Initial release. Splits the v2.1 five-party heterogeneous SOP into a Claude Code Plugin form.

### Added

- 9 slash commands: run / planner / sa / dev / qa / evaluator / hotfix / approve-spec / status
- 5 role agents: planner-claude / tech-lead-claude / sa-codex / qa-codex / evaluator-codex
- 4 passively triggered skills: using-cc-nexs / role-isolation / md-aggregation / commit-discipline
- 3 PreToolUse hooks: role-boundary-guard / spec-gate-guard / pre-merge-check
- Complete template set: requirements / spec / dev-plan / test-cases / api-doc / deploy / acceptance / test-report / progress (state-machine skeleton) / config / bugs/BUG-template
- State-machine orchestration: a self-loop driven by progress.md
- The only human gate: stop once after the spec passes SA review
- Three-level circuit breakers: SA review / dev loop / Evaluator failure
- Three-tier hotfix classification: P3 / P2 / P0-P1
