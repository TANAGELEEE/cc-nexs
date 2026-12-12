---
name: cc-nexs-lean-verify
description: "Invoke only through /cc-nexs:lean-verify or /skill:cc-nexs-lean-verify. Check deployed Lean user journeys and bind each result to the current test attempt."
disable-model-invocation: true
---

# /cc-nexs:lean-verify for Pi

Follow `../../../dist/preset-standard/commands/lean-verify.md` as the authoritative command with the original arguments. Preserve its role permissions, paths and gates. Keep `CC_NEXS_RUNTIME=pi` and the preset root from the extension. Never edit progress directly.

Resolve `../../../packages/core/lib/cc-nexs-cli.mjs` relative to this SKILL.md. Run the CLI from the workspace, preserving authorized flags and evidence.

Follow `../../../dist/preset-standard/rules/model-discovery.md` and `cc-nexs dispatch`. Respect feature overrides. Only `execution=adaptive` permits a compatible session to act in role. Keep independent decisions isolated. Record real outcomes with `dispatch-result`.

For delegated roles, use `cc_nexs_dispatch` with the assigned absolute cwd, `cc-nexs.<role>`, task, frozen model and thinking. Send siblings together within the concurrency limit. Each child runs `pi --mode json -p --no-session` with fresh context. The tool returns only after every child exits. Check each result. Retry allowed fallbacks only for unavailable tasks. Never rerun successful siblings or create nested children or worktrees.

For deployed acceptance, select the browser after test delivery. Preserve the attempt for a genuine `manual_required` blocker. Prefer the `ego-browser nodejs` probe on an onboarded ego lite app. Otherwise use `@injaneity/pi-computer-use@0.4.3` with `browser_use: true` and `headless: true` and the matching `-computer-use` Verifier.
