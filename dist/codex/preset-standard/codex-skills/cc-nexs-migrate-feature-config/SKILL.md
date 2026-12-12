---
name: cc-nexs-migrate-feature-config
description: "/cc-nexs:migrate-feature-config Codex mirror skill. Use when $cc-nexs-migrate-feature-config is explicitly invoked. Safely migrate an existing Lean/Hotfix config.json to automatic risk-based model routing without removing explicit overrides."
---

# /cc-nexs:migrate-feature-config for Codex

Follow `../../command-docs/migrate-feature-config.md` as the single source of truth. Use the original arguments. Preserve its role permissions, paths and gates. Never edit progress directly.

Resolve `../../lib/cc-nexs-cli.mjs` relative to this SKILL.md. Run the CLI from the workspace, preserving authorized flags and evidence.

## Deterministic Lean Control

`node <resolved-cli-path> migrate-feature-config <feature-id> [--dry-run] [--bind-plan-risk]`
