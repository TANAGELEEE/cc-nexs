---
name: cc-nexs-approve-release
description: "Invoke only through /cc-nexs:approve-release or /skill:cc-nexs-approve-release. Record Gateway B approval for an exact candidate and its test evidence or authorized environment exception."
disable-model-invocation: true
---

# /cc-nexs:approve-release for Pi

Follow `../../../dist/preset-standard/commands/approve-release.md` as the authoritative command with the original arguments. Preserve its role permissions, paths and gates. Keep `CC_NEXS_RUNTIME=pi` and the preset root from the extension. Never edit progress directly.

Resolve `../../../packages/core/lib/cc-nexs-cli.mjs` relative to this SKILL.md. Run the CLI from the workspace, preserving authorized flags and evidence.

## Deterministic Approval Control

`node <resolved-cli-path> approve-release <feature-id> [--test-exception --authorization-evidence <text> --reason <text> --environment-evidence <text> --rollback-evidence <text>]`
