---
name: cc-nexs-request-release-changes
description: "/cc-nexs:request-release-changes Codex mirror skill. Use when $cc-nexs-request-release-changes is explicitly invoked. Record Gateway B feedback and route evidence-only, implementation, or scope changes safely."
---

# /cc-nexs:request-release-changes for Codex

Follow `../../command-docs/request-release-changes.md` as the single source of truth. Use the original arguments. Preserve its role permissions, paths and gates. Never edit progress directly.

Resolve `../../lib/cc-nexs-cli.mjs` relative to this SKILL.md. Run the CLI from the workspace, preserving authorized flags and evidence.

## Deterministic Gateway B Change Control

`node <resolved-cli-path> request-release-changes <feature-id> --type <evidence|implementation|scope> --feedback <text> [--authorization-evidence <text>] [--ac <id>] [--path <path>]`
