---
name: cc-nexs-resolve-test-conflict
description: "/cc-nexs:resolve-test-conflict Codex mirror skill. Use when $cc-nexs-resolve-test-conflict is explicitly invoked. Continue test delivery after a real test branch merge conflict."
---

# /cc-nexs:resolve-test-conflict for Codex

Follow `../../command-docs/resolve-test-conflict.md` as the single source of truth. Use the original arguments. Preserve its role permissions, paths and gates. Never edit progress directly.

Resolve `../../lib/cc-nexs-cli.mjs` relative to this SKILL.md. Run the CLI from the workspace, preserving authorized flags and evidence.

Follow `../../rules/model-discovery.md` and `cc-nexs dispatch`. Respect feature overrides. Only `execution=adaptive` permits a compatible session to act in role. Keep independent decisions isolated. Record real outcomes with `dispatch-result`.

Delegate through an independent native subagent with the role contract in `../../agents/` and the selected reasoning effort. Never invoke Claude Code or a nested CLI directly. Use `run-reviewer` for configured CLI panel members.

Pass `CC_NEXS_PROGRESS_FILE` and the assigned `BUG_FILE` from `progress.hotfix_document` to Hotfix children. Preserve legacy `hotfix.md` locations.
