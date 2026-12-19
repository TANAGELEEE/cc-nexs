---
description: "Deliver the authorized Lean or Hotfix task through verified test acceptance and its release gate. Resume from saved evidence."
disable-model-invocation: true
allowed-tools: "Read, Write, Edit, Bash, Glob, Grep, Skill, Task, mcp__chrome-devtools__*"
argument-hint: "[feature_id] [--resume] [--no-auto-test-release]"
---

> The user invoked this command and its instructions are loaded below: follow them now. Do not call the Skill tool for it.

# /cc-nexs:run

Deliver the requested outcome within the approved scope. Choose the implementation, research, task split and checks that best demonstrate it to the actual user or client. Continue until the requested endpoint, Gateway A or B, or an outside blocker the task cannot clear: a sign-in only the user holds (GitLab, a deployment configuration platform, an external site's account), a test deployment that fails for a reason the candidate did not cause, or an unavailable test environment. A running pipeline, a phase boundary, a progress update and repeated review, local or test failures are not stopping points; failures return to repair.

## Resume and route

Use `node <plugin-root>/lib/cc-nexs-cli.mjs` (abbreviated `cc-nexs`) from the workspace. Run `cc-nexs next <id>` on entry and after actions that did not already return a route. Pass `--no-auto-test-release` on every routing call if requested. `status <id>` is read-only. The current state, action, role, review requirement and hint supersede older chat summaries. Read only `rules/run-lean.md` or `rules/run-hotfix.md` for the reported mode and the command for the active action. Use the same task on resume.

- `next` persists ready transitions. Execute the returned action, not the predicted state. Bind results before moving on. Use `--advance` on `verify-local` (except preflight), `record-review` and `record-test-verification` to get the next action in the same call.
- For `record_plan_review`, `record_review` and `record_test_verification` bind the completed result as indicated. If missing, finish that independent assessment first. When an action needs an explicit handoff (a completed planning or implementation role with no recording command), use `advance <id> --from <state> --to <next> --reason "<observed result>"` once, only while still in the source state. If state changed, resume from it. Never repeat a completed action, edit progress.json, import controller internals or invent events. When the candidate is stuck in a waiting state but the evidence shows it needs repair or a base sync, such as a test deployment the candidate itself broke, return it with `--recover --reason "<observed evidence>"`. Any other recovery needs an actual user decision with `--authorization-evidence`.
- Check mode and `config_version: 2` on first use. Resolve older configurations with `/cc-nexs:migrate-feature-config <id> --dry-run` then the migration command. Preserve explicit role overrides. Legacy plan risk requires an exact scope hash or stays conservatively high.
- Keep artifacts in the printed task directory and disposable copies in its `scratch/`. Write durable conclusions in the plan or assigned BUG. Use `share-progress <id>` at stops when a docs repository exists. Report sharing failures separately.

## Roles and evidence

Use `cc-nexs dispatch <id> --role <role> --reason "<assignment>"` for the active role batch. Follow `rules/model-discovery.md`. For `execution=adaptive` the current session may take the indicated Planner or Developer role under its own scope and matching runtime controls. Delegate when separate context or parallelism helps. For `isolated` use a separate role session. Reviewers, Judges and environment Verifiers stay independent of implementation. Report actual outcomes with `dispatch-result <id>`.

The Orchestrator coordinates. Only the Planner writes requirements and approved plan proposals, the Developer changes scoped code, and the Git Custodian mutates Git. Check returned paths against the assigned worktree and ownership. Commit exact code paths with `commit-candidate` after related work is complete. Leave docs for finalization. Return concrete gaps to the owner, reusing valid results for unchanged inputs.

Use `environment <id>` to locate the deployment settings and verification guides early. Run `/cc-nexs:verify-local <id>` against the exact candidate. Use the configured driver or its documented direct-evidence fallback. Compare suspected existing failures on the merge-base. A real failure returns to repair. In either mode an infrastructure deferral requires a fresh passing test result for that check ID. Never defer a compile, lint or type check. Run heavy commands through `cc-nexs heavy -- <command>` to respect shared resources.

## Test delivery

Follow `/cc-nexs:release-test <id>` with `--hotfix` for Hotfix. Keep delivery safety checks, allowed hosts and non-production targets. Manual or disabled policy is binding. Use the saved deployment target, including an authorized alternate environment. For `configure_test_release` report the missing settings. A target switch requires the existing authorized `switch-test-target` control. Never push to test by hand.

- Start once. On `poll_test_release` use `release-test <id> --resume --wait` on that attempt, including `--hotfix` when applicable. Use `--wait=<minutes>` within the real host timeout and continue while pending. Supply requested browser receipts only from observed CI evidence. Only perform manual jobs already authorized for test. Reserve `--retry` for deliberate failed-attempt retries.
- For `resolve_test_conflict` the Developer resolves only conflicting files in the recorded worktree. Preserve both intended behaviors and run targeted checks. Use `/cc-nexs:resolve-test-conflict` and resume. If the target advanced, follow the controller's new-tip integration action. Product edits belong on the feature branch with new evidence.
- After deployment `verify-guides <id>` locates the exact guides. Use the attempt and serving revision from `verify-panel <id>` for all results, including confirmations. Check that the serving revision contains the candidate, then the actual consumer path and observable result. A later deployment by another task that still contains it is valid evidence; do not wait, stop or redeploy for it. For UI work select one `browser-provider --runtime <runtime>` and reuse the signed-in test session. If necessary use `test-account --check` and `test-account -- <command>`. Never print or solicit credentials. Distinguish tool unavailability, expired login, missing fixtures and rollout lag.
- Run available checks before asking for missing input. Register test-environment accounts and fixtures and make the paid test calls the checks need yourself, whether or not the plan listed them; neither is a human blocker. Ask once per attempt with every human blocker in one record. When the user answers, rerun what the answer enables and record each check the user declines as `waived` citing that answer; do not ask about it again. Preserve a deployed attempt with `record-test-verification <id> --attempt <attempt> --manual-required --evidence-json '<object>'` where `type=human_input_required` and `check, reason, attempted, required_input, resume_action` are nonempty. Resume the same attempt. If the user instead decides the approved checks must change, use `request-release-changes <id> --type scope --authorization-evidence "<decision>"`. For `cause=pre_existing_defect` also provide `baseline_commit, baseline_proof, candidate_proof, impact, alternative_attempted, tracking, review_proof` after independent review. An observation about behavior the approved scope does not change, such as an existing price, quota or upstream response, is a note on that row, not a failure or a human blocker. Judge the row on what the candidate changes. Do not request extra paid calls, new evidence plans or approvals to explain it, and use `pre_existing_defect` only when such a defect prevents that judgment. Product failures require repair. An environment exception requires explicit approval through `approve-release --test-exception` with rollback proof. It never means test passed or production is authorized.

## Release

Before Gateway B run `base-preflight <id>`. Continue through `/cc-nexs:sync-base` on a conflict. Use `finish-base-sync` and verify the resolution locally. Disclose carried evidence and any untested resolution. A clean base move alone does not restart verification.

Show the candidate commits, scope, review disposition, verified revision and attempt, consumer results, baseline failures, carried evidence, waivers, gaps, rollback and target. Ask only for missing decisions. Apply existing exact approval once with `/cc-nexs:approve-release <id>`. Respect manual MR handoff. Run `/cc-nexs:release-base` only after approval in the merge state. Resume pending MRs without another approval. Never merge test into base or force push.

Require remote merge proof before `COMPLETE`. Run `finalize-docs <id>` last, resume pending docs MRs, report retained files and pending post-release work. No writes after the final docs candidate. Production requires its own authority.
