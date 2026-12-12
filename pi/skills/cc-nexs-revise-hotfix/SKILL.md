---
name: cc-nexs-revise-hotfix
description: "Invoke only through /cc-nexs:revise-hotfix or /skill:cc-nexs-revise-hotfix. Record authorized Hotfix scope revisions in place, or promote the same repair to Lean."
disable-model-invocation: true
---

# /cc-nexs:revise-hotfix for Pi

Follow `../../../dist/preset-standard/commands/revise-hotfix.md` as the authoritative command with the original arguments. Preserve its role permissions, paths and gates. Keep `CC_NEXS_RUNTIME=pi` and the preset root from the extension. Never edit progress directly.

Resolve `../../../packages/core/lib/cc-nexs-cli.mjs` relative to this SKILL.md. Run the CLI from the workspace, preserving authorized flags and evidence.

## Deterministic Hotfix Control

`node <resolved-cli-path> revise-hotfix <id> --reason <text> --authorization-evidence <text> [--promote-lean]`
