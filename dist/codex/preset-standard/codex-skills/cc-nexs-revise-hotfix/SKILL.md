---
name: cc-nexs-revise-hotfix
description: "/cc-nexs:revise-hotfix Codex mirror skill. Use when $cc-nexs-revise-hotfix is explicitly invoked. Record authorized Hotfix scope revisions in place, or promote the same repair to Lean."
---

# /cc-nexs:revise-hotfix for Codex

Follow `../../command-docs/revise-hotfix.md` as the single source of truth. Use the original arguments. Preserve its role permissions, paths and gates. Never edit progress directly.

Resolve `../../lib/cc-nexs-cli.mjs` relative to this SKILL.md. Run the CLI from the workspace, preserving authorized flags and evidence.

## Deterministic Hotfix Control

`node <resolved-cli-path> revise-hotfix <id> --reason <text> --authorization-evidence <text> [--promote-lean]`
