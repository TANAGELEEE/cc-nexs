---
name: cc-nexs-lean-verify
description: "/cc-nexs:lean-verify Codex mirror skill. Use when $cc-nexs-lean-verify is explicitly invoked. Check deployed Lean user journeys and bind each result to the current test attempt."
---

# /cc-nexs:lean-verify for Codex

Follow `../../command-docs/lean-verify.md` as the single source of truth. Use the original arguments. Preserve its role permissions, paths and gates. Never edit progress directly.

Resolve `../../lib/cc-nexs-cli.mjs` relative to this SKILL.md. Run the CLI from the workspace, preserving authorized flags and evidence.

Follow `../../rules/model-discovery.md` and `cc-nexs dispatch`. Respect feature overrides. Only `execution=adaptive` permits a compatible session to act in role. Keep independent decisions isolated. Record real outcomes with `dispatch-result`.

Delegate through an independent native subagent with the role contract in `../../agents/` and the selected reasoning effort. Never invoke Claude Code or a nested CLI directly. Use `run-reviewer` for configured CLI panel members.

For deployed acceptance, select the browser after test delivery. Preserve the attempt for a genuine `manual_required` blocker. Reuse the current signed-in Codex browser session.
