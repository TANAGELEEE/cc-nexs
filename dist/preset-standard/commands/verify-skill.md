---
description: "Create or refresh a repository's deployment and verification guide and feature map without entering the workflow."
disable-model-invocation: true
allowed-tools: "Read, Write, Edit, Glob, Grep, Bash"
argument-hint: "<repository-id> [--docs|--workspace] [--refresh]"
---

> The user invoked this command and its instructions are loaded below: follow them now. Do not call the Skill tool for it.

# /cc-nexs:verify-skill

Write a guide another session can use to start the app, identify the test target, exercise the actual consumer and clean up safely. Choose the directory from workspace configuration. Use `README.md` for shared instructions, `features/README.md` as an index and `features/<feature>.md` for individual journeys.

| Option | Directory | Source used at acceptance |
|---|---|---|
| default | `<repo>/.cc-nexs/verify/` | Exact candidate commit |
| `--docs` | `<docs-repo>/.cc-nexs/verify/<repository-id>/` | Committed docs base, preferring `origin/<base>` |
| `--workspace` | `<workspace>/.cc-nexs/verify/<repository-id>/` | Local files |

Lookups use that order. With a task, `cc-nexs environment <id>` reports planning information from assigned bases and cached refs. `cc-nexs verify-guides <id>` resolves the candidate guides. Use the authoritative files, deployment configuration and repository scripts to verify each instruction. Mark unconfirmed steps clearly. Never invent a URL, command or approval.

## Shared guide

Include the parts relevant to this project.

- **Local start and checks**. Give exact working directories, platform-specific commands, dependencies, ports, readiness signals, test backend injection and cleanup. Identify the fast checks, known baseline limitations and required CI checks.
- **Delivery**. Map changes to affected services, order, CI jobs and the test hosts and branches they serve. Explain how to compare the default and any authorized alternate target, check branch drift and select one via `switch-test-target` with real authorization. Record allowed test operations, side effects, additional decisions and rollback. Never change workspace settings, switch targets or deploy just to generate this guide.
- **Doctor**. Provide a read-only way to check service health, authentication, active build or commit and rollout across replicas. Identify how to compare each serving revision to the release attempt, recognize stale pods and distinguish rollout delay from product failure. A green pipeline alone cannot establish which code is serving.
- **Access and fixtures**. Describe roles, plan, credits and data required for each journey. Explain how to detect an existing signed-in session, expired OAuth or missing permissions. Name reusable test cases, deterministic preparation, isolation for shared accounts, permitted writes, cost and cleanup. Reuse expensive outputs. Specify when login, MFA, billing or a destructive action requires a human.
- **Evidence and diagnosis**. Provide safe commands or links for test logs, read-only data checks and deployment receipts. Give correlation keys, observable success and known failure signals. Keep sanitized evidence outside repositories and remove temporary data and processes owned by this run.

## Feature map

Prioritize affected and frequently used journeys. Give the entry point, preconditions, actions, expected final result, relevant failure or rollback cases and cleanup. For UI include stable handles, actual navigation, layout, failed requests and console errors. Select the runtime provider with `cc-nexs browser-provider --runtime <runtime>`. For SDKs and jobs exercise the real client through request serialization, retries or polling, decoding and consumption of the result. API responses and stored logs can explain a failure. They cannot prove a client completed its workflow. Reuse reliable project helpers where they test that behavior.

## Credentials and validation

Use `cc-nexs test-account --check` to inspect credential availability. If needed use `cc-nexs test-account -- <command>`, which supplies `CC_NEXS_TEST_USER` and `CC_NEXS_TEST_PASSWORD` to the child. Keep identities, passwords, tokens, derived secrets and cookies out of files, command arguments, screenshots and chat. Use stdin for sensitive payloads. Never read credential stores directly.

Prove the guide on an authorized instance through a representative consumer path and cleanup. With `--refresh` update only this guide's files, checking changed instructions and affected journeys. Retain working helpers. Report actual coverage, remaining blockers, product defects and untested targets. A guide without a live check is a draft. Inspect the written files for secrets and the worktree for stray changes. Do not modify product code, create branches, commit or push. A versioned guide takes effect once merged to its base.
