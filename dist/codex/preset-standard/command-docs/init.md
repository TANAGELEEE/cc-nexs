---
description: "Reserve a Lean requirement, prepare its isolated worktrees and initialize its files, or route an explicit Hotfix."
disable-model-invocation: true
allowed-tools: "Read, Bash, Skill"
argument-hint: "<description> [--mode=lean|hotfix] [--risk-tier=auto|low|medium|high|critical] [--id=<number>] [--slug=<short-name>] [--repos=a,b] [--brainstorm] [--auto-plan]"
---

> The user invoked this command and its instructions are loaded below: follow them now. Do not call the Skill tool for it.

# /cc-nexs:init

Use the request already in the conversation. New requirements default to `lean`. Accept an explicit slug or derive a short English kebab-case name. The legacy `<id> <slug>` form supplies both. Run from the workspace root and pass the description as one literal argument. The docs reservation is visible to collaborators, so keep credentials and private logs out of it.

## Hotfix

With `--mode=hotfix`, follow `/cc-nexs:hotfix` and its `init-hotfix` command directly. Hotfix has a BUG key and no requirement number, brainstorming or plan approval. Reject `--id` and `--auto-plan` for this mode.

## Lean

```text
node <plugin-root>/lib/cc-nexs-cli.mjs init-lean <slug> --description "<request>" [--id <id>] [--repos a,b] [--risk-tier auto|low|medium|high|critical] [--auto-plan]
```

The controller reserves the number on the configured docs base, creates the docs and selected code worktrees, fills localized requirements and plan templates, and records the initial assignments and state. Use its returned ID and paths. Leave the reservation README and marker in place. A publication failure stops initialization. After a worktree failure retry with the same slug and reserved ID. Before plan review, rerun with the same ID and `--repos` to add any missing repositories. Existing task files and approvals stay intact.

Pass `--auto-plan` only when explicitly requested. It authorizes Gateway A only for eligible low/medium fast-track plans. Release approval is unchanged. An explicit risk tier sets a floor for model routing.

For initialization alone, report the ID and requirements path. When planning or delivery was requested, continue directly to `/cc-nexs:plan <id>`. With `--brainstorm`, use the brainstorming skill first. Ask only about unresolved scope, acceptance, or authorization decisions. Do not ask the user to paste the requirement or command again.
