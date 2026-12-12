---
name: cc-nexs-release-test
description: "/cc-nexs:release-test Codex mirror skill. Use when $cc-nexs-release-test is explicitly invoked. Integrate final feature candidates into test, run the project release driver, then hand deployed evidence to the black-box Verifier."
---

# /cc-nexs:release-test for Codex

Follow `../../command-docs/release-test.md` as the single source of truth. Use the original arguments. Preserve its role permissions, paths and gates. Never edit progress directly.

Resolve `../../lib/cc-nexs-cli.mjs` relative to this SKILL.md. Run the CLI from the workspace, preserving authorized flags and evidence.

## Deterministic Test Release Control

`node <resolved-cli-path> release-test <feature-id> [--resume [--wait[=<minutes>]] | --retry] [--dry-run] [--hotfix]`

For deployed acceptance, select the browser after test delivery. Preserve the attempt for a genuine `manual_required` blocker. Reuse the current signed-in Codex browser session.
