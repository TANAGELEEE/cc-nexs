---
name: cc-nexs-verify-local
description: "/cc-nexs:verify-local Codex mirror skill. Use when $cc-nexs-verify-local is explicitly invoked. Run the fast Lean/Hotfix pre-deployment checks and bind evidence to exact candidate commits."
---

# /cc-nexs:verify-local for Codex

Follow `../../command-docs/verify-local.md` as the single source of truth. Use the original arguments. Preserve its role permissions, paths and gates. Never edit progress directly.

Resolve `../../lib/cc-nexs-cli.mjs` relative to this SKILL.md. Run the CLI from the workspace, preserving authorized flags and evidence.

## Deterministic Lean/Hotfix Control

`node <resolved-cli-path> verify-local <feature-id> [--preflight|--passed|--failed|--deferred-to-test] [--evidence-json <json>]... [--advance]`
