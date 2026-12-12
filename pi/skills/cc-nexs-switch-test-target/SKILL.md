---
name: cc-nexs-switch-test-target
description: "Invoke only through /cc-nexs:switch-test-target or /skill:cc-nexs-switch-test-target. Switch one task to an explicitly authorized non-production test environment."
disable-model-invocation: true
---

# /cc-nexs:switch-test-target for Pi

Follow `../../../dist/preset-standard/commands/switch-test-target.md` as the authoritative command with the original arguments. Preserve its role permissions, paths and gates. Keep `CC_NEXS_RUNTIME=pi` and the preset root from the extension. Never edit progress directly.

Resolve `../../../packages/core/lib/cc-nexs-cli.mjs` relative to this SKILL.md. Run the CLI from the workspace, preserving authorized flags and evidence.
