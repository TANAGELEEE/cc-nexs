---
name: cc-nexs-approve-plan
description: "/cc-nexs:approve-plan Codex mirror skill. Use when $cc-nexs-approve-plan is explicitly invoked. Approve the Lean requirements and plan scope, binding the gate to their hashes."
---

# /cc-nexs:approve-plan for Codex

Follow `../../command-docs/approve-plan.md` as the single source of truth. Use the original arguments. Preserve its role permissions, paths and gates. Never edit progress directly.

Resolve `../../lib/cc-nexs-cli.mjs` relative to this SKILL.md. Run the CLI from the workspace, preserving authorized flags and evidence.

## Deterministic Approval Control

`node <resolved-cli-path> approve-plan <feature-id>`
