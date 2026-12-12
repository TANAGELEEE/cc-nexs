---
name: cc-nexs-status
description: "Invoke only through /cc-nexs:status or /skill:cc-nexs-status. Read the saved task state, current blocker and next action without advancing."
disable-model-invocation: true
---

# /cc-nexs:status for Pi

Follow `../../../dist/preset-standard/commands/status.md` as the authoritative command with the original arguments. Preserve its role permissions, paths and gates. Keep `CC_NEXS_RUNTIME=pi` and the preset root from the extension. Never edit progress directly.

Resolve `../../../packages/core/lib/cc-nexs-cli.mjs` relative to this SKILL.md. Run the CLI from the workspace, preserving authorized flags and evidence.

## Deterministic Status Control

`node <resolved-cli-path> status <id>`
