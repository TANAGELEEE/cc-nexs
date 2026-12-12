---
name: cc-nexs-init
description: "/cc-nexs:init Codex mirror skill. Use when $cc-nexs-init is explicitly invoked. Reserve a Lean requirement, prepare its isolated worktrees and initialize its files, or route an explicit Hotfix."
---

# /cc-nexs:init for Codex

Follow `../../command-docs/init.md` as the single source of truth. Use the original arguments. Preserve its role permissions, paths and gates. Never edit progress directly.

Resolve `../../lib/cc-nexs-cli.mjs` relative to this SKILL.md. Run the CLI from the workspace, preserving authorized flags and evidence.

## Deterministic Lean Initialization

`node <resolved-cli-path> init-lean <slug> --description <text> [--id <id>] [--repos a,b] [--risk-tier <tier>] [--auto-plan]`
