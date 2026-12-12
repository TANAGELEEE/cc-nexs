---
name: cc-nexs-plan
description: "/cc-nexs:plan Codex mirror skill. Use when $cc-nexs-plan is explicitly invoked. Draft or normalize a Lean plan, bind the risk-based plan review and reach Gateway A."
---

# /cc-nexs:plan for Codex

Follow `../../command-docs/plan.md` as the single source of truth. Use the original arguments. Preserve its role permissions, paths and gates. Never edit progress directly.

Resolve `../../lib/cc-nexs-cli.mjs` relative to this SKILL.md. Run the CLI from the workspace, preserving authorized flags and evidence.

Follow `../../rules/model-discovery.md` and `cc-nexs dispatch`. Respect feature overrides. Only `execution=adaptive` permits a compatible session to act in role. Keep independent decisions isolated. Record real outcomes with `dispatch-result`.

Delegate through an independent native subagent with the role contract in `../../agents/` and the selected reasoning effort. Never invoke Claude Code or a nested CLI directly. Use `run-reviewer` for configured CLI panel members.
