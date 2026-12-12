---
description: "Repair a bounded fault on an independent branch, verify the user path in test and obtain approval before base integration."
disable-model-invocation: true
allowed-tools: "Read, Write, Edit, Bash, Glob, Grep, Task, Skill"
argument-hint: "<bug-key | symptom> [--level=P0|P1|P2|P3] [--related=<feature-id>] [--repos=a,b] [--bug-file=<docs-relative.md>]"
---

> The user invoked this command and its instructions are loaded below: follow them now. Do not call the Skill tool for it.

# /cc-nexs:hotfix

For an existing `mode=hotfix` key or legacy ID, resume via `/cc-nexs:run <id>`. Otherwise identify the fault, affected consumers and repositories. Reuse the user's description. From the workspace run:

```text
node <plugin-root>/lib/cc-nexs-cli.mjs init-hotfix <slug> --description "<symptom>" [--bug-key YYYYMMDD-slug] [--related <feature-id>] [--repos a,b] [--bug-file <docs-relative.md>]
```

The Git Custodian creates `hotfix/<key>` from each latest base with no shared feature number or placeholder push. Read `progress.hotfix_document` from `.cc-nexs/hotfixes/<key>/`. The assigned BUG defaults to `hotfix/<key>/BUG-001.md` or `doc/<id>.<slug>/bugs/BUG-<key>.md` for related work. Keep legacy `hotfix.md` tasks in place.

## Bind the fault

Use `environment <id>` for target and guide discovery. In `HOTFIX-SCOPE` bind the reproduction, `intended_paths` (repository-qualified across repos), the exact local commands and the real user journey with `TV-<digits>` checks. Include how to exercise the actual client, verify the running revision, prepare test data and undo temporary changes. Use available fixtures and permissions. Do not generate duplicate paid actions for multiple observers.

Choose severity by impact. P0 is an active production incident, P1 affects a critical flow or core data, P2 is a bounded behavioral defect and P3 has no behavior change. Record affected ACs, rollback owner and rollback steps for P0/P1. P0/P1 get an independent Review before test; P2/P3 are gated by test verification unless the project's `review.policy: always` requires Review. File counts cannot establish impact.

```text
node <plugin-root>/lib/cc-nexs-cli.mjs start-hotfix <id> --level <severity> [--related <feature-id>]
```

Use the existing authorization for the repair. Continue with `/cc-nexs:run <id>` and `rules/run-hotfix.md`. The Developer owns scoped edits. Bind local results to the exact candidate. `release-test <id> --hotfix` requires the authorized test target. Preserve the independent acceptance evidence even when waiting for login or fixtures. Only the existing `--test-exception` route may accept an explicitly authorized deployed environment gap.

At `HOTFIX_RELEASE_PENDING_HUMAN` summarize scope, rollback and evidence for `/cc-nexs:approve-release <id>`. Respect any manual MR handoff. No `test -> base` merge or force push. Finalize docs after remote proof. Production deployment is separately authorized.

## Revise or promote

Do not silently change bound scope. For an authorized change to the same fault's paths, severity or checks, update the BUG scope and run:

```text
node <plugin-root>/lib/cc-nexs-cli.mjs revise-hotfix <id> --reason "<change>" --authorization-evidence "<existing user decision>"
```

Retain the key, branch and history. The controller invalidates current evidence and approval. For expanded requirements, changed API contracts, schema, permission models or broad refactoring use `--promote-lean` to continue beside the original BUG through Gateway A without claiming a new number.

Follow `rules/model-discovery.md` for role assignments. Use `cc-nexs dispatch <id> --role <role> --reason "<task>"`. Continue on the advisory preview and record real outcomes with `dispatch-result`.
