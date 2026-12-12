---
name: cc-nexs-doctor
description: "Invoke only through /cc-nexs:doctor or /skill:cc-nexs-doctor. Validate workspace repositories, private overlay, and progress.json v2 files without changing project state."
disable-model-invocation: true
---

# /cc-nexs:doctor for Pi

Follow `../../../dist/preset-standard/commands/doctor.md` as the authoritative command with the original arguments. Preserve its role permissions, paths and gates. Keep `CC_NEXS_RUNTIME=pi` and the preset root from the extension. Never edit progress directly.

Resolve `../../../packages/core/lib/cc-nexs-cli.mjs` relative to this SKILL.md. Run the CLI from the workspace, preserving authorized flags and evidence.
