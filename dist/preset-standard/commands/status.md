---
description: "Read the saved task state, current blocker and next action without advancing."
disable-model-invocation: true
allowed-tools: "Read, Bash, Glob"
argument-hint: "[feature_id]"
---

> The user invoked this command and its instructions are loaded below: follow them now. Do not call the Skill tool for it.

# /cc-nexs:status

Run `node <plugin-root>/lib/cc-nexs-cli.mjs status <id>`. Report the current milestone, any blocker and the suggested action. Include the deployment and acceptance evidence relevant to the user's question. Distinguish a skipped or carried Review from a pending one, deployed from verified, and an authorized exception from a pass.

For more detail read the indicated task's progress.json and corresponding plan or BUG. Do not launch roles, change state or use `next` during a read-only status request. Resume with `/cc-nexs:run` when requested.
