---
name: cc-nexs-release-base
description: "Invoke only through /cc-nexs:release-base or /skill:cc-nexs-release-base. Integrate exact approved candidates into configured base branches and clean worktrees after proof."
disable-model-invocation: true
---

# /cc-nexs:release-base for Pi

Follow `../../../dist/preset-standard/commands/release-base.md` as the authoritative command with the original arguments. Preserve its role permissions, paths and gates. Keep `CC_NEXS_RUNTIME=pi` and the preset root from the extension. Never edit progress directly.

Resolve `../../../packages/core/lib/cc-nexs-cli.mjs` relative to this SKILL.md. Run the CLI from the workspace, preserving authorized flags and evidence.

## Deterministic Lean Control

`node <resolved-cli-path> release-base <feature-id>`
