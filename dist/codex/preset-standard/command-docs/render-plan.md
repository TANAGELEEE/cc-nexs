---
description: "Render the Lean plan summary and UI drafts as a temporary HTML page for the human at Gateway A."
disable-model-invocation: true
allowed-tools: "Read, Bash"
argument-hint: "[feature_id]"
---

> The user invoked this command and its instructions are loaded below: follow them now. Do not call the Skill tool for it.

# /cc-nexs:render-plan

Run the packaged deterministic renderer:

```text
node <plugin-root>/lib/cc-nexs-cli.mjs render-plan <feature-id>
```

It writes `index.html` and `plan-full.html` under the operating-system temporary directory and prints the absolute path of the page for the human. The page shows the approval scope's plain-language summary and, for `ui_change: yes`, the current-state screenshots and drafts from `design/` with the recommendation; it links to the full plan. A plan without the summary renders only the full plan. HTML is never committed or edited; `plan.md` and `design/` remain the plan source.
