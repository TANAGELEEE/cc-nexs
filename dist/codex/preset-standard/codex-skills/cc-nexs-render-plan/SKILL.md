---
name: cc-nexs-render-plan
description: "/cc-nexs:render-plan Codex mirror skill. Use when $cc-nexs-render-plan is explicitly invoked. Render the Lean plan Markdown as a human-friendly temporary HTML page."
---

# /cc-nexs:render-plan for Codex

Follow `../../command-docs/render-plan.md` as the single source of truth. Use the original arguments. Preserve its role permissions, paths and gates. Never edit progress directly.

Resolve `../../lib/cc-nexs-cli.mjs` relative to this SKILL.md. Run the CLI from the workspace, preserving authorized flags and evidence.

## Deterministic Lean Control

`node <resolved-cli-path> render-plan <feature-id>`
