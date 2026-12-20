# Lean actions

Use with `commands/run.md` in Lean only. `next` owns routing. A lane does not decide Review order.

## Plan

For `draft_plan`, `revise_plan`, `revise_plan_for_gateway_b`, `correct_plan`, `record_plan_review` and `review_plan` follow `/cc-nexs:plan <id>`. The Planner owns requirements and plan scope. High/critical plans go to an independent `lean-plan-reviewer`. Use `record-plan-review` for every disposition, including a supported skip. Allow the existing single revision. At `PLAN_PENDING_HUMAN` lead with the rendered plan page (plain-language summary and, for a UI change, current state and drafts), then show scope, acceptance, local-only ACs, `needs-user` TV preconditions, affected repositories, risks, test operations and data and unresolved findings. A change the human asks for at Gateway A goes back to the Planner, and the revised plan is presented at Gateway A again; approval binds the plan and its `design_choice` as last presented. Require Gateway A unless the controller accepts the explicitly requested `--auto-plan` route.

## Implementation and repairs

Use `/cc-nexs:execute <id>` for the Developer. Map `execute_plan` to implementation, `fix_local` to the failed local check and its recorded context, `fix_review` to confirmed findings, `fix_test` to the failing acceptance checks and `fix_gateway_b_feedback` to the authorized feedback. A fix must close the actual failure with a regression check. For automatic closure, rerun the finding's exact command using its ID and repository (include `repository` in multi-repo evidence). Alternative checks need independent review.

For `bind_derived` run only the approved generator, form the candidate and use `record-derived-binding`. With `derived_binding: before-final-test` leave those paths at their base values until that action. Regenerate on later repairs as declared.

For extra paths needed by the same approved AC use `amend-plan <id> --ac <AC> --path <path> --reason <why> [--target feature|test-integration]`. Include all known additions together. Use repo-relative paths and qualify amendments as `repo:path` in multi-repo plans. Related tests, fixtures, snapshots and recorded test conflicts need no separate amendment. Stage existing callers changed only to keep compiling with `commit-candidate --compile-only <path>`. Include sensitive files in the plan or a reviewed amendment. Continue on active amendments. For `pending_review` have an independent `lean-plan-reviewer` assess just the amendment and use `record-amendment-review`. For a blocked amendment return to planning with `request-release-changes <id> --type scope --feedback "<decision needed>"`.

## Review and acceptance

The controller decides whether a consolidated Review is needed from plan risk, the full candidate change and project policy. It runs before test. Use `/cc-nexs:lean-review <id>` for `review_candidate` or a legacy `review_tested_candidate`, `--closure` for `review_delta` and `--gateway-b-delta` for `review_gateway_b_delta`. Record the disposition before routing. Honor a carried Review. A blocked delta returns to repair.

For `verify_test` or `verify_test_regression` follow `/cc-nexs:lean-verify <id>`. Cover the approved user paths, deferred checks and observable unproven findings. Report the whole result before repair. Rerun failed, blocked, affected and smoke checks, citing unchanged evidence only where the controller permits. Separate live checks from local results, carried checks and authorized waivers.

## Feedback

At `RELEASE_PENDING_HUMAN` follow the common base preflight and approval rules. Include AC coverage, review findings and base overlap. Changes use `/cc-nexs:request-release-changes <id>`. Evidence-only requests leave the candidate intact. Implementation feedback goes through repair and regression. Use `scope` for new decisions, changed ACs, weaker checks, new repositories or changes to permission, data, infrastructure or public contracts outside approval. Retain the task and history, update the proposal and obtain a fresh Gateway A binding. The same scope route is available from blocked repair states.
