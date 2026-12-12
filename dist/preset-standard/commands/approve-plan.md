---
description: "Approve the Lean requirements and plan scope, binding the gate to their hashes."
disable-model-invocation: true
allowed-tools: "Read, Bash"
argument-hint: "[feature_id]"
---

> The user invoked this command and its instructions are loaded below: follow them now. Do not call the Skill tool for it.

# /cc-nexs:approve-plan

Lean-only human Gateway A. Resolve the packaged CLI and run:

```text
node <plugin-root>/lib/cc-nexs-cli.mjs approve-plan <feature-id>
```

Each AC needs a planned task and at least one local (LV) or deployed (TV) check. The plan as a whole needs both. Bind the plan review disposition first, including an eligible skip.

The control requires `PLAN_PENDING_HUMAN`, hashes all of `requirements.md` plus the `APPROVAL-SCOPE` region of `plan.md`, records the approver, and advances to `PLAN_APPROVED`. `--auto` is used only by `/cc-nexs:plan` for a feature initialized with `--auto-plan`; it records `auto-plan` as the approver and refuses, leaving Gateway A to the human, unless the plan is fast-track, low/medium, not blocked by plan review, and free of sensitive task paths. Never edit progress files manually. Continue with `/cc-nexs:run <id>`.
