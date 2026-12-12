---
name: cc-nexs-approve-plan
description: "Invoke only through /cc-nexs:approve-plan or /skill:cc-nexs-approve-plan. Approve the Lean requirements and plan scope, binding the gate to their hashes."
disable-model-invocation: true
---

# /cc-nexs:approve-plan for Pi

Follow `../../../dist/preset-standard/commands/approve-plan.md` as the authoritative command with the original arguments. Preserve its role permissions, paths and gates. Keep `CC_NEXS_RUNTIME=pi` and the preset root from the extension. Never edit progress directly.

Resolve `../../../packages/core/lib/cc-nexs-cli.mjs` relative to this SKILL.md. Run the CLI from the workspace, preserving authorized flags and evidence.

## Deterministic Approval Control

`node <resolved-cli-path> approve-plan <feature-id>`
