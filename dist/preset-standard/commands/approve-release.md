---
description: "Record Gateway B approval for an exact candidate and its test evidence or authorized test exception."
disable-model-invocation: true
allowed-tools: "Read, Bash"
argument-hint: "<id> [--test-exception --authorization-evidence <text> --reason <text> --environment-evidence <text> --rollback-evidence <text>]"
---

> The user invoked this command and its instructions are loaded below: follow them now. Do not call the Skill tool for it.

# /cc-nexs:approve-release

Human release Gateway B for Lean and Hotfix. Resolve the packaged CLI and record the user's authorization:

```text
node <plugin-root>/lib/cc-nexs-cli.mjs approve-release <feature-id-or-bug-key>
```

Normal approval requires `RELEASE_PENDING_HUMAN` or `HOTFIX_RELEASE_PENDING_HUMAN`, valid local evidence, a satisfied Review when required by policy, and verified test acceptance of the exact candidate. Bind the candidate commits, scope, test attempt and serving revision. Disclose carried checks, explicit waivers and existing baseline failures. A later scope or candidate change invalidates approval unless the controller proves an eligible base sync.

If the exact candidate was actually deployed to test but an environment limitation or the standing test authorization prevents verification, explicit user authorization may record an exception through this same gateway:

```text
node <plugin-root>/lib/cc-nexs-cli.mjs approve-release <id> --test-exception \
  --authorization-evidence "<existing explicit user authorization>" \
  --reason "<reason for accepting the unverified checks>" \
  --environment-evidence "<evidence of the environment limitation or excluded operation>" \
  --rollback-evidence "<owner, rollback action and proof>"
```

When all human blockers have cause `outside_authorization`, the controller records `test_authorization_gap`. Describe the excluded operations in `--environment-evidence`. This exception leaves the standing authorization unchanged.

The exception requires exact-candidate passed local command evidence, a satisfied Review when required, actual test integration/deployment evidence, and the latest attempt's `manual_required` result. A product verification failure, missing deployment, or missing evidence cannot use it. Preserve the unverified test status and record the exception in the approval binding; never relabel the attempt as passed. This approves configured base integration only, not production deployment. Do not request another confirmation when the necessary explicit user authorization is already present; record its evidence.

Continue with `/cc-nexs:run <id>` to integrate configured base branches. Production deployment requires its own applicable authorization.
