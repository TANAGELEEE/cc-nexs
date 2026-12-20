---
name: cc-nexs-render-plan
description: "Invoke only through /cc-nexs:render-plan or /skill:cc-nexs-render-plan. Render the Lean plan summary and UI drafts as a temporary HTML page for the human at Gateway A."
disable-model-invocation: true
---

# /cc-nexs:render-plan for Pi

Follow `../../../dist/preset-standard/commands/render-plan.md` as the authoritative command with the original arguments. Preserve its role permissions, paths and gates. Keep `CC_NEXS_RUNTIME=pi` and the preset root from the extension. Never edit progress directly.

Resolve `../../../packages/core/lib/cc-nexs-cli.mjs` relative to this SKILL.md. Run the CLI from the workspace, preserving authorized flags and evidence.

## Deterministic Lean Control

`node <resolved-cli-path> render-plan <feature-id>`
