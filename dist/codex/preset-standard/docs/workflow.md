# Workflow Sequencing and Contracts

This document defines the delivery semantics of `preset-standard`. `progress.json` v2 is the authoritative state; `progress.md` is only a human-readable mirror.

## Execution and Context

Routine repository maintenance, complete existing requirements, and small-scope documentation changes do not require brainstorming. An explicit brainstorm only completes requirements.md and does not add section-by-section approval; formal Lean plan approval is still handled by Gateway A.

Execute continuously within the approved scope, reusing existing authorization. Resolve routine implementation choices yourself; scope changes go through the current mode's gate. When resuming a session, read the authoritative state and the current candidate, reuse evidence that is still valid, and avoid re-dispatching roles that have already completed.

Load only the current command, the current mode's rule, and the material needed for the current role each time. Parallel tasks should have independent goals, clear path ownership, and real benefit; they are constrained by state-machine barriers, shared repository writes, and runtime concurrency limits. The independent sessions for review and black-box acceptance remain unchanged.

Checks cover the approved ACs and affected behavior. Once existing checks pass, expand verification only for new changes, failures, or explicitly identified new risks; after the candidate changes, still update evidence as the mode requires. Output follows `rules/output-discipline.md`, retaining the conclusions the parser needs and all valid findings.

## Controller commands

Use `init-lean <slug> --description "<request>" [--repos api,web]` from the workspace. The controller reserves the number, creates worktrees and writes the initial ledger. Reuse the same slug and ID on retry. Keep the reservation README and marker through `finalize-docs`.

`status <id>` reads the task. `next <id>` persists transitions justified by recorded evidence, stopping at work, missing evidence or an approval. It never runs a role, starts CI or merges. Append `--advance` to `verify-local`, `record-review` or `record-test-verification` to get that route immediately. An interrupted recording resumes with `next`. Use `advance --from ... --to ...` for completed role handoffs without a recorder. Do not edit the ledger.

`dispatch` resolves the preset from explicit configuration or the installed package. With `workflow.delegation: adaptive`, eligible routine planning and authorized implementation can run in the current session under the same permissions and model settings. Delegate when isolation is required or the host cannot enforce them. Set `isolated` to delegate every role. Keep explicit model settings and independent reviewers, Judges and Verifiers.

## Default Policy

New requirements use `mode=lean`. The complete chain is:
```text
init -> plan (Planner draft or user --from) -> high/critical: independent plan review (one revision at most) -> PLAN_PENDING_HUMAN (Gateway A; --auto-plan passes eligible fast-track plans)
-> implement -> local executable checks (pass or structured deferred_to_test)
-> Review required (high/critical or sensitive paths): one consolidated Review
-> test release/CI -> test verification (one Verifier or a verify.panel)
-> RELEASE_PENDING_HUMAN (Gateway B) -> configured base merge -> COMPLETE
```
The Planner owns `requirements.md` and the approval scope in `plan.md`. Each AC needs a task and evidence in LV, TV or both. The plan overall needs both local checks and a real deployed journey. Gateway A binds both documents, risk, lane and `test_delivery.<repo>`. Only low and medium risk can use fast-track. A low/medium plan can record a skipped plan review. High/critical plans need an independent fact check with at most one revision. Take unresolved findings to Gateway A.

Review uses the cumulative candidate diff against the assigned base. A reviewer reporting P0/P1 triggers an independent Judge rerun. A Lean repair can carry the Review if all blocking IDs have passing checks and its delta touches no sensitive paths. A blocked delta returns to the Developer for another repair.

At Gateway B, evidence requests leave the candidate intact. Implementation requests require local regression, any required delta Review and a fresh test attempt. New scope or acceptance criteria go back to the Planner and Gateway A.

For additional paths within an existing AC, use `amend-plan`. An ordinary addition becomes active immediately. Sensitive paths and test integration changes require independent amendment review. This cannot weaken checks or expand approved behavior, permissions or public contracts.

New tasks default to automatic test delivery when ready.
```yaml
workflow:
  test_release:
    policy: auto_if_ready
    on_prerequisite_failure: manual_gate
```
Meaning:

- Implementation batches do not trigger additional human approval; the complete candidate undergoes test release and acceptance as one exact fingerprint.
- `--no-auto-test-release` or feature `release.test=manual` explicitly opts out of automatic test release; this fully hands subsequent releases to an external process and cannot fake an immutable release attempt or restore Gateway B. To return to cc-nexs acceptance, you must configure a driver and restore `auto_if_ready`.
- Stop before push only when the test environment, deploy target, candidate, or release driver is insufficient; the browser, login session, and acceptance URL only affect verification after deployment.
- The base branch merge is explicitly authorized by Gateway B; production release always remains a separate human action.

## Test release

After entering `TEST_RELEASE`, the automated path checks only the following before remote mutation:

1. Every `deploy` code repository has a `test_branch`, and all deploy/local candidate refs resolve to immutable SHAs.
2. The project configuration has a structured `release.test.driver`.
3. The environment is explicitly test, and the configured URL does not point to production.
4. There are no plaintext passwords/tokens in configuration, Markdown, memory, or Git; only opaque `credential_ref` is allowed.

A missing `test_branch` is not automatically inferred as local; a repository is skipped from push only when Gateway A has already bound `test_delivery.<repo>: local`. Local candidates still enter the full fingerprint and must maintain an exact clean worktree.

Runtime browser capabilities:

| Runtime | Provider |
|---|---|
| Claude Code | ego lite preferred (`ego-browser` CLI); when unavailable, `chrome-devtools-mcp` |
| Codex | Current in-app/Chrome login session |
| Pi | ego lite preferred (isolated task Space); when unavailable, `@injaneity/pi-computer-use@0.4.3` (`headless: true`) |

Observable behavior of the browser, login/MFA, `app_url` / `operations_url`, allowlist, and S3 bucket/CORS/IAM is checked after deployment. Missing capabilities do not block the test merge; after a successful deployment, `manual_required` is recorded and the state moves to a recoverable `TEST_DEPLOYED_NEEDS_MANUAL_VERIFY`.

The automation controller follows `release_order`:

1. fetch the latest `origin/<test_branch>`;
2. merge the candidate with `--no-ff` in a temporary detached worktree; conflicts this workspace already resolved are replayed (rerere) and `test_keep_target` paths take the test side, so only new conflicts reach the Developer;
3. perform a normal non-force push; if another task pushed first, redo the merge on the new tip (up to three times);
4. fetch again and prove that the remote contains the source/integration SHA;
5. call release driver start; if CI/CD has not yet completed, return `pending + pipeline` and persist `deploying`;
6. subsequent `release-test <id> --resume --wait` polls the same attempt and does not repeat merge/push/pipeline triggering;
7. record integration, pipeline, deployment, and environment_revision in `delivery.test.attempts[]`.

If any repository fails, retain the evidence already collected and stop. After entering release-blocked, only an explicit `--retry` recovers and creates a new attempt from the latest remote tip; repositories that already contain the candidate are skipped idempotently. While `deploying`, the candidate is frozen: only `--resume` is allowed, and neither retry nor candidate switching is permitted. A resume may report a later pipeline that deploys a test commit containing the integration; that deployment proves the candidate as well.

## Hotfix

Hotfix uses `init-hotfix` to create `hotfix/<key>` and `.worktrees/<key>/<repo>/` from the latest base of each repository, without consuming a shared requirement number or pushing placeholder files. When there is an associated requirement, the BUG document is written to `doc/<id>.<slug>/bugs/BUG-<key>.md`; otherwise, it is written to `hotfix/<key>/BUG-001.md` in the docs repository. Machine state is located in the workspace at `.cc-nexs/hotfixes/<key>/`, with the document linked via `progress.hotfix_document`. Legacy hotfix.md tasks retain a compatibility path.
```text
scope bind -> implement -> local verify -> independent Review (P0/P1)
-> exact candidate -> test -> independent black-box verify
-> HOTFIX_RELEASE_PENDING_HUMAN -> exact candidate -> base
```
The binding scope must include `intended_paths`, local commands and TV rows for the affected user journey. P0/P1 must also include the affected ACs, the rollback owner, and the rollback steps. When no driver is available, real structured evidence from the bound commands may be registered; an environment-only check may be deferred to test, which must close it. P0/P1 are Reviewed before test; P2/P3 are gated by test verification. Blocked delta Reviews and failed tests return to repair; do not add fixed rounds.

For an authorized path/tier revision of the same failure, use `revise-hotfix` to rebind on the original key/branch, preserving history and invalidating the current evidence. For genuine contract/schema/permission extensions, use `--promote-lean` to create `<BUGstem>.lean/` next to the BUG, migrate the state, and return to Gateway A without taking a new number. Gateway B evidence comments only supplement documentation; implementation comments require re-verification; merging base from test is forbidden.

After an actual test deployment, if environment capabilities result in `manual_required`, `approve-release --test-exception` may be used on the existing Gateway B under explicit user authorization. The same candidate must already have passing local evidence and an independent Review, and the authorization, environment limitations, and rollback evidence must be recorded; product failures cannot be exempted. Preserve the fact that test did not pass; the exception only authorizes configuring base integration and does not authorize production deployment by default. The final docs candidate submits only this BUG's documentation; machine state remains in the workspace.

## Environment and acceptance evidence

Use `environment <id>` while planning to find available guides, cached branch lag, allowed hosts, driver availability and account setup. A configured reference does not prove the account can log in or has usable credits. Check the data and cleanup path for each journey. Confirm any target change before using `switch-test-target`. After deployment, use `verify-guides <id>` and check the serving revision on all relevant replicas. Verify the actual client to its final result, including SDK decoding and polling when applicable.

`verify-panel <id>` identifies members and checks. The default single Verifier can use disjoint Lean shards. A configured panel uses `verify.strategy: full` by default. With `complementary`, members can take different scenarios with overlap for risky cases. A single failure still requires an independent rerun. Never count a second reading of the same receipt as an independent run.

For single verification supply `record-test-verification <id> --attempt <attempt> --passed --advance` with one `--evidence-json` per check, for example `{"check":"TV-001","result":"passed","proof":"SDK polled to completion and decoded the final result"}`. Include all approved TV IDs and freshly close every deferred check. The summary separates local passes, fresh test observations, prior passes carried from the same scope and target, and user-authorized waivers. At least one deployed journey must actually pass.

For product failures use `--blocked` and report every check. A `not_run` row specifies the reason and either `blocked_by` or `required_input`. On repair, verify the failing paths, dependent checks, smoke and the affected behavior again. Only unaffected prior passes qualify for `carried` with `from_attempt` and `reason`. Use `waived` only with `authorization_evidence`.

If user input is necessary after deployment, preserve the attempt with `--manual-required --evidence-json '{"type":"human_input_required","cause":"user_sign_in","requested_action":"sign_in","check":"TV-001","reason":"test login expired","attempted":"reused the signed-in session","required_input":"restore the test login","resume_action":"repeat the SDK journey on the same revision"}'`. Set `requested_action` to `sign_in` for `user_sign_in` or `restore_service` for `environment_unavailable`. Put the user’s action in `required_input` and your follow-up work in `resume_action`. Send all outstanding requests together. Each request needs its own cause, even when multiple panel members need different inputs for the same check. Resume the same deployment. A real product failure still needs repair.

## Gates and Stop Conditions

- Lean Gateway A: approves requirements and plan scope.
- Lean Gateway B: approves the exact fingerprint that has been locally verified, reviewed when required and accepted in test.
- Lean Gateway B change request: `evidence` does not change the candidate; `implementation` requires a delta Review and repair of any further blocking findings; `scope` returns to Gateway A.
- Hotfix Gateway B: approves merging the exact test-verified candidate into base.
- `TEST_RELEASE_BLOCKED`: test merge/push/driver failure.
- `TEST_DEPLOYED_NEEDS_MANUAL_VERIFY`: the driver is deployed but automated environment verification cannot be completed.
- Outside blockers: a sign-in only the user holds, an unavailable test environment or verification tool, an action the standing test authorization excludes, or a pre-existing defect. Each `human_input_required` record names that `cause`; the controller refuses any other.

Repeated review and test failures do not stop the task: each returns to repair. The `review_revision` and `fix_per_bug` counters are still recorded for later analysis.

A Gate only pauses cc-nexs role dispatch; it does not install a global tool lock.

## Definition of Done

Lean and Hotfix enter base merge only after explicit authorization from Gateway B, and `COMPLETE` requires the proven base integration. They still do not automatically authorize:

- merging main/master;
- production release;
- deleting the remote feature;
- cleaning up worktrees.

These operations continue to be performed by the Git Custodian/release system under explicit user authorization.
