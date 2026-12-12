---
name: cc-nexs-git-custodian
description: "Invoke only through /cc-nexs:git-custodian or /skill:cc-nexs-git-custodian. Sole Git mutation boundary for multi-repository worktrees, candidate commits, merge verification, and safe cleanup."
disable-model-invocation: true
---

# /cc-nexs:git-custodian for Pi

Follow `../../../dist/preset-standard/commands/git-custodian.md` as the authoritative command with the original arguments. Preserve its role permissions, paths and gates. Keep `CC_NEXS_RUNTIME=pi` and the preset root from the extension. Never edit progress directly.

Resolve `../../../packages/core/lib/cc-nexs-cli.mjs` relative to this SKILL.md. Run the CLI from the workspace, preserving authorized flags and evidence.
