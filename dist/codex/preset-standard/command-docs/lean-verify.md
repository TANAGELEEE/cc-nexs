---
description: "Check deployed Lean user journeys and bind each result to the current test attempt."
disable-model-invocation: true
allowed-tools: "Read, Write, Edit, Bash, Task, mcp__chrome-devtools__*"
argument-hint: "[requirement ID]"
---

> The user invoked this command and its instructions are loaded below: follow them now. Do not call the Skill tool for it.

# /cc-nexs:lean-verify

After deployment, dispatch independent `lean-verifier` sessions with the exact attempt, serving revision, test topology, acceptance rows, feature-map smoke checks, deferrals and relevant `probe:<finding-id>` scenarios. Use `cc-nexs verify-guides <id>` for instructions and `cc-nexs verify-panel <id>` for the attempt ID, serving revision, required checks and models. Pass these to each worker and preserve the returned `attempt` and `environment_revision`. Report the actual model, including any configured fallback. With no guide, use the plan. For UI journeys freeze one `browser-provider --runtime <runtime>` for the attempt.

## Choose assignments

- Default to one independent Verifier. With independent work and no configured panel, you can divide checks into disjoint shards. Each returns `{"shard":"web","result":"passed","checks":["TV-001"],"evidence":[...]}`.
- Honor every configured `verify.panel` member. In `full` each independently covers all required checks. In `complementary`, distribute different user paths, clients and failure cases across members, overlapping where risk warrants. Cover the full matrix together. Each returns `{"verifier":"v1","model":"<actual model>","checks":[...]}`. If only one member sees a failure, have another rerun that check and include `--confirm-json '{"verifier":"v2","check":"TV-001","result":"failed","proof":"..."}'`.
- Keep shared accounts and fixtures isolated or serialize conflicting actions. Reuse expensive test data where possible. Reading another session's report does not count as a live check.

## Record outcomes

Use `cc-nexs record-test-verification <id> --attempt <attempt> --advance` with one of the following:

- Single Verifier: `--passed` or `--blocked` with a separate `--evidence-json` per TV and deferred check.
- Panel or shards: repeat `--verifier-json` or `--shard-json` for every result. The controller merges and writes the table to `plan.md`.

Report fresh observations as `{"check":"TV-001","result":"passed","proof":"<actual client action and outcome>"}`. Record observed failures as `failed` with proof. Continue feasible checks. A `not_run` row names the reason and the failed `blocked_by` check or `required_input`. For missing human input follow `commands/run.md` with `--manual-required` and `human_input_required` JSON. Resume the same attempt.

After repair, rerun failed, blocked, affected and smoke checks. Only an unaffected previous pass on the same scope and target can be `{"check":"TV-002","result":"carried","from_attempt":"test-release-1","reason":"<why unaffected>"}`. Use `waived` with `authorization_evidence` only for a user's explicit waiver. A waiver given on the same scope stays in force; re-record it with the same authorization in later attempts. Keep local proof separate. Passing requires real deployed acceptance and fresh evidence or the user's waiver for every deferred ID. A later test deployment that still contains the candidate is valid; the controller checks it with Git. Report the revision you observed and continue rather than waiting, stopping or redeploying. Report actual checks, local evidence, carry and waivers separately.

Follow `rules/model-discovery.md` for role assignments. Use `cc-nexs dispatch <id> --role <role> --reason "<task>"`. Continue on the advisory preview and record real outcomes with `dispatch-result`.
