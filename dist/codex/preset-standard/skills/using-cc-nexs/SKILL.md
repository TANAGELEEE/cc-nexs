---
name: "using-cc-nexs"
description: "Choose a Lean or Hotfix entry point after an explicit cc-nexs workflow request."
disable-model-invocation: true
---

> The user invoked this command and its instructions are loaded below: follow them now. Do not call the Skill tool for it.

# Using cc-nexs

Use this workflow only when explicitly requested. Reuse the request and decisions in the conversation. An explicitly authorized workflow can follow the packaged command and invoke its CLI directly without asking the user to paste the request into another slash command. Preserve the requested endpoint (analysis, initialization, plan, MR handoff or release).

- For new work use `/cc-nexs:init` (Lean), `/cc-nexs:plan` and Gateway A. Use an existing plan with `--from`. High/critical plans receive independent review. Only an explicitly selected `--auto-plan` can pass an eligible plan automatically.
- For a bounded repair use `/cc-nexs:hotfix`. Resume the same key, or use `revise-hotfix` for authorized changes. Expansion into a new contract, schema or permissions goes through Lean approval.
- For an existing task use `/cc-nexs:run <id>` or the read-only `/cc-nexs:status <id>`. The CLI routes the task. Local evidence precedes any required code Review, then test delivery, independent acceptance and Gateway B. A delivery lane never changes that order. Use the current candidate's review disposition, including valid carry.
- Use `/cc-nexs:verify-skill` to maintain shared deployment and acceptance instructions. Keep secrets outside prompts and tracked files.

Use the installed runtime's entry points. Codex uses the `$cc-nexs-*` mirror skills. Shared command files own the gates, permissions and artifact paths.
