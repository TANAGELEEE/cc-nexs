---
name: cc-nexs-status
description: "/cc-nexs:status Codex mirror skill. Use when $cc-nexs-status is explicitly invoked. Read the saved task state, current blocker and next action without advancing."
---

# /cc-nexs:status for Codex

Follow `../../command-docs/status.md` as the single source of truth. Use the original arguments. Preserve its role permissions, paths and gates. Never edit progress directly.

Resolve `../../lib/cc-nexs-cli.mjs` relative to this SKILL.md. Run the CLI from the workspace, preserving authorized flags and evidence.

## Deterministic Status Control

`node <resolved-cli-path> status <id>`
