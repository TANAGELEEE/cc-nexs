---
name: cc-nexs-approve-release
description: "/cc-nexs:approve-release Codex mirror skill. Use when $cc-nexs-approve-release is explicitly invoked. Record Gateway B approval for an exact candidate and its test evidence or authorized environment exception."
---

# /cc-nexs:approve-release for Codex

Follow `../../command-docs/approve-release.md` as the single source of truth. Use the original arguments. Preserve its role permissions, paths and gates. Never edit progress directly.

Resolve `../../lib/cc-nexs-cli.mjs` relative to this SKILL.md. Run the CLI from the workspace, preserving authorized flags and evidence.

## Deterministic Approval Control

`node <resolved-cli-path> approve-release <feature-id> [--test-exception --authorization-evidence <text> --reason <text> --environment-evidence <text> --rollback-evidence <text>]`
