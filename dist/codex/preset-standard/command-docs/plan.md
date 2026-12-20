---
description: "Draft or normalize a Lean plan, bind the risk-based plan review and reach Gateway A."
disable-model-invocation: true
allowed-tools: "Read, Write, Edit, Bash, Glob, Grep, Task, Skill"
argument-hint: "[requirement-id] [--from <plan-file>]"
---

> The user invoked this command and its instructions are loaded below: follow them now. Do not call the Skill tool for it.

# /cc-nexs:plan

For Lean, use `cc-nexs next <id>` to resume the current action. A legacy config below version 2 needs `/cc-nexs:migrate-feature-config <id>`. Keep existing user decisions and use the requirements already provided.

## Plan

Give the Planner the task, relevant repository context and `cc-nexs environment <id>` inventory. Route through `cc-nexs dispatch <id> --role lean-planner --reason "<task>"` with the actual difficulty. If the inventory lacks a needed code repository, have the parent add its worktree with `init-lean` and the existing ID before review. Only `execution=adaptive` permits using this session as Planner when the host enforces the same role guard, model and effort. Otherwise use an isolated Planner. Follow `agents/lean-planner.md` in either case. With `--from`, normalize the user's file without redesign.

The Planner owns `requirements.md`, the `APPROVAL-SCOPE` of `plan.md` and the requirement's `design/` drafts. Each AC needs a task and meaningful evidence in LV, TV or both. The plan needs fast local checks and real acceptance in test. Classify the risk, delivery lane and each repository's delivery target. The lane does not order code Review. The controller requests it before test when required.

## Bind the decision

The Orchestrator records the completed draft with `advance <id> --from INIT --to PLANNING` or the corresponding revision transition from `next`. Use `record-plan-review <id>` for the exact current plan:

- For low/medium use `--skipped --reason "<risk and plan source>"` unless independent review was requested or a previous round blocked the plan. A passed high/critical review may carry with the same flag only when the controller confirms unchanged requirements, tasks and classification.
- For high/critical or requested review, move from PLANNING to PLAN_REVIEWING, dispatch an isolated `lean-plan-reviewer` with the documents and repository access, and record its `计划审核结论:` with `--passed` or `--blocked --finding "P0/P1: ..."`. An edited plan already at Gateway A can record its new review there.
- Follow the returned state. Only `PLAN_REVIEW_BLOCKED` sends the findings to the Planner for a revision. Record the revised plan and review again. At `PLAN_PENDING_HUMAN`, surface unresolved findings for Gateway A.

Run `/cc-nexs:render-plan <id>` and lead with the page it prints: the plain-language summary and, for `ui_change: yes`, the current state and drafts. Then show scope, risk, delivery, evidence, ACs with local-only evidence, every `needs-user` TV precondition and open decisions. For a UI change the recommended draft (`design_choice`) is part of the plan. A change the human asks for at Gateway A, including another or a reworked draft, is not approval: have the Planner revise the plan and `design/`, record the plan review disposition again, render again and present the revised plan at Gateway A. Approve only on the human's approval of the plan as last presented; `approve-plan <id>` binds its `design_choice`, and the optional `--design <letter>` must match it. With feature `auto_plan: true`, use `cc-nexs approve-plan <id> --auto` and continue `/cc-nexs:run <id>` on success; a UI change is never auto-approved. Otherwise present any refusal reasons and wait for Gateway A authorization of the current plan.

Follow `rules/model-discovery.md` for role assignments. Continue on the advisory preview and record real outcomes with `dispatch-result`.
