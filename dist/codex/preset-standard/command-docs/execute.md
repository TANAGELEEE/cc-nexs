---
description: "Implement approved Lean tasks or scoped repairs in assigned worktrees and return exact changes and evidence."
disable-model-invocation: true
allowed-tools: "Read, Write, Edit, Bash, Glob, Grep, Task"
argument-hint: "[requirement ID] [--phase=implement|review-fix|test-fix|gateway-b-fix|base-sync|bind-derived]"
---

> The user invoked this command and its instructions are loaded below: follow them now. Do not call the Skill tool for it.

# /cc-nexs:execute

For an approved Lean plan, use the current action from `cc-nexs next <id>`. Resolve `cc-nexs dispatch <id> --role lean-developer --reason "<assignment>"` once for the batch. `execution=adaptive` permits acting as Developer in this session with the same role permissions, model and effort. Otherwise delegate in a fresh session. Follow `agents/lean-developer.md`.

Choose a practical split. Parallel work needs independent tasks with disjoint paths. Give each Developer the ACs, allowed paths, assigned worktree, relevant code, project instructions and evidence. Developers return exact paths and targeted results. They leave Git and progress to the parent.

- `implement` delivers the approved behavior. Follow the same-AC amendment and derived path rules in `rules/run-lean.md`.
- `review-fix` targets confirmed blockers. Return a check for each finding ID with its reproduction command. `test-fix` closes all reported failures, including the actual client path. `gateway-b-fix` is limited to the request's ACs and paths. Changed scope requires Gateway A.
- `base-sync` resolves only reported conflicts and declared generated files. Use `finish-base-sync <id>`. `bind-derived` runs only the approved generator and needs `record-derived-binding <id>` after candidate creation.

The Orchestrator validates returned paths and asks the Git Custodian to `commit-candidate` once per repository after related work completes. Record the completed role transition from `next`. Follow `/cc-nexs:verify-local` on the exact candidate. Reuse unchanged evidence when the controller allows it and avoid rerunning the parent matrix in children. Route heavy checks through `cc-nexs heavy -- <command>`. Keep one baseline comparison per suspected existing failure. Do not chase unrelated upstream changes.

Follow `rules/model-discovery.md` for role assignments. Continue on the advisory preview and record real outcomes with `dispatch-result`.
