---
name: cc-nexs-release-test
description: "Invoke only through /cc-nexs:release-test or /skill:cc-nexs-release-test. Integrate final feature candidates into test, run the project release driver, then hand deployed evidence to the black-box Verifier."
disable-model-invocation: true
---

# /cc-nexs:release-test for Pi

Follow `../../../dist/preset-standard/commands/release-test.md` as the authoritative command with the original arguments. Preserve its role permissions, paths and gates. Keep `CC_NEXS_RUNTIME=pi` and the preset root from the extension. Never edit progress directly.

Resolve `../../../packages/core/lib/cc-nexs-cli.mjs` relative to this SKILL.md. Run the CLI from the workspace, preserving authorized flags and evidence.

## Deterministic Test Release Control

`node <resolved-cli-path> release-test <feature-id> [--resume [--wait[=<minutes>]] | --retry] [--dry-run] [--hotfix]`

For deployed acceptance, select the browser after test delivery. Preserve the attempt for a genuine `manual_required` blocker. Prefer the `ego-browser nodejs` probe on an onboarded ego lite app. Otherwise use `@injaneity/pi-computer-use@0.4.3` with `browser_use: true` and `headless: true` and the matching `-computer-use` Verifier.
