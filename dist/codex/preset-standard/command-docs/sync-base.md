---
description: "Synchronize changed base into assigned development worktrees and resume verification."
disable-model-invocation: true
allowed-tools: "Read, Bash"
argument-hint: "<feature-id>"
---

> The user invoked this command and its instructions are loaded below: follow them now. Do not call the Skill tool for it.

# /cc-nexs:sync-base

Run `node <plugin-root>/lib/cc-nexs-cli.mjs sync-base <feature-id>` in BASE_CHANGED or HOTFIX_BASE_CHANGED.
The controller merges upstream in assigned development worktrees, refreshes candidate references and invalidates stale evidence. Clean merges advance directly to local verification without a new planning round. Conflicts remain in the development worktree and route to the active Developer; they are not a human stop. Developer resolves files, Custodian completes the pending merge and refreshes the candidate. When the synced candidate was already verified in test, the controller keeps that test evidence, its Review and any Gateway B approval: after the new candidate passes local verification (the build), it goes straight to its MR (`BASE_MERGING`), or to Gateway B when no approval existed yet, without another Review or test attempt. `release-base` and `approve-release` accept it only when Git proves each repository is the tested commit plus base merges and nothing else; any other change goes back through Review/test. Never discard upstream changes or use wholesale ours/theirs. Only material ambiguity requires user input.

Follow `rules/model-discovery.md` for role assignments. Use `cc-nexs dispatch <id> --role <role> --reason "<task>"`. Continue on the advisory preview and record real outcomes with `dispatch-result`.
