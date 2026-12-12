---
name: cc-nexs-build
description: "Invoke only through /cc-nexs:build or /skill:cc-nexs-build. Run only changed modules with exact-candidate success caching and dependency-aware bounded parallelism."
disable-model-invocation: true
---

# /cc-nexs:build for Pi

Follow `../../../dist/preset-standard/commands/build.md` as the authoritative command with the original arguments. Preserve its role permissions, paths and gates. Keep `CC_NEXS_RUNTIME=pi` and the preset root from the extension. Never edit progress directly.

Resolve `../../../packages/core/lib/cc-nexs-cli.mjs` relative to this SKILL.md. Run the CLI from the workspace, preserving authorized flags and evidence.
