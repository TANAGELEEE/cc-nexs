---
name: cc-nexs-init
description: "Invoke only through /cc-nexs:init or /skill:cc-nexs-init. Reserve a Lean requirement, prepare its isolated worktrees and initialize its files, or route an explicit Hotfix."
disable-model-invocation: true
---

# /cc-nexs:init for Pi

Follow `../../../dist/preset-standard/commands/init.md` as the authoritative command with the original arguments. Preserve its role permissions, paths and gates. Keep `CC_NEXS_RUNTIME=pi` and the preset root from the extension. Never edit progress directly.

Resolve `../../../packages/core/lib/cc-nexs-cli.mjs` relative to this SKILL.md. Run the CLI from the workspace, preserving authorized flags and evidence.

## Deterministic Lean Initialization

`node <resolved-cli-path> init-lean <slug> --description <text> [--id <id>] [--repos a,b] [--risk-tier <tier>] [--auto-plan]`
