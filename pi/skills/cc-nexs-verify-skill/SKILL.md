---
name: cc-nexs-verify-skill
description: "Invoke only through /cc-nexs:verify-skill or /skill:cc-nexs-verify-skill. Create or refresh a repository's deployment and verification guide and feature map without entering the workflow."
disable-model-invocation: true
---

# /cc-nexs:verify-skill for Pi

Follow `../../../dist/preset-standard/commands/verify-skill.md` as the authoritative command with the original arguments. Preserve its role permissions, paths and gates. Keep `CC_NEXS_RUNTIME=pi` and the preset root from the extension. Never edit progress directly.

Resolve `../../../packages/core/lib/cc-nexs-cli.mjs` relative to this SKILL.md. Run the CLI from the workspace, preserving authorized flags and evidence.

For deployed acceptance, select the browser after test delivery. Preserve the attempt for a genuine `manual_required` blocker. Prefer the `ego-browser nodejs` probe on an onboarded ego lite app. Otherwise use `@injaneity/pi-computer-use@0.4.3` with `browser_use: true` and `headless: true` and the matching `-computer-use` Verifier.
