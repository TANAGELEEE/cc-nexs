---
name: cc-nexs-migrate-feature-config
description: "Invoke only through /cc-nexs:migrate-feature-config or /skill:cc-nexs-migrate-feature-config. Safely migrate an existing Lean/Hotfix config.json to automatic risk-based model routing without removing explicit overrides."
disable-model-invocation: true
---

# /cc-nexs:migrate-feature-config for Pi

Follow `../../../dist/preset-standard/commands/migrate-feature-config.md` as the authoritative command with the original arguments. Preserve its role permissions, paths and gates. Keep `CC_NEXS_RUNTIME=pi` and the preset root from the extension. Never edit progress directly.

Resolve `../../../packages/core/lib/cc-nexs-cli.mjs` relative to this SKILL.md. Run the CLI from the workspace, preserving authorized flags and evidence.

## Deterministic Lean Control

`node <resolved-cli-path> migrate-feature-config <feature-id> [--dry-run] [--bind-plan-risk]`
