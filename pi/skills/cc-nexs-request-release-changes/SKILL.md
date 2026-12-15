---
name: cc-nexs-request-release-changes
description: "Invoke only through /cc-nexs:request-release-changes or /skill:cc-nexs-request-release-changes. Record Gateway B feedback and route evidence-only, implementation, or scope changes safely."
disable-model-invocation: true
---

# /cc-nexs:request-release-changes for Pi

Follow `../../../dist/preset-standard/commands/request-release-changes.md` as the authoritative command with the original arguments. Preserve its role permissions, paths and gates. Keep `CC_NEXS_RUNTIME=pi` and the preset root from the extension. Never edit progress directly.

Resolve `../../../packages/core/lib/cc-nexs-cli.mjs` relative to this SKILL.md. Run the CLI from the workspace, preserving authorized flags and evidence.

## Deterministic Gateway B Change Control

`node <resolved-cli-path> request-release-changes <feature-id> --type <evidence|implementation|scope> --feedback <text> [--authorization-evidence <text>] [--ac <id>] [--path <path>]`
