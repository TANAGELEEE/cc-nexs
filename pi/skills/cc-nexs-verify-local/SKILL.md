---
name: cc-nexs-verify-local
description: "Invoke only through /cc-nexs:verify-local or /skill:cc-nexs-verify-local. Run the fast Lean/Hotfix pre-deployment checks and bind evidence to exact candidate commits."
disable-model-invocation: true
---

# /cc-nexs:verify-local for Pi

Follow `../../../dist/preset-standard/commands/verify-local.md` as the authoritative command with the original arguments. Preserve its role permissions, paths and gates. Keep `CC_NEXS_RUNTIME=pi` and the preset root from the extension. Never edit progress directly.

Resolve `../../../packages/core/lib/cc-nexs-cli.mjs` relative to this SKILL.md. Run the CLI from the workspace, preserving authorized flags and evidence.

## Deterministic Lean/Hotfix Control

`node <resolved-cli-path> verify-local <feature-id> [--preflight|--passed|--failed|--deferred-to-test] [--evidence-json <json>]... [--advance]`
