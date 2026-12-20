# Plan — {id}.{feature-slug}

<!-- APPROVAL-SCOPE START -->

## Plain-language summary

For a reader who does not read code; two minutes to read. Plain words, no T/LV/TV IDs, paths or commands. `/cc-nexs:render-plan` renders this section and the UI drafts as the Gateway A page.

### The problem and what changes for users

What happens today and what users will see after the change (before and after).

### What changes and what does not

Which pages, APIs and admin screens change, and which stay as they are.

### Decisions for you

Each decision with its options and a recommendation; write "None" if there are none.

### Risks and cost

One or two sentences, without technical detail.

### How we will check it

The scenarios exercised in the test environment.

## UI drafts

- ui_change: yes / no

With `no`, delete the rest of this section. With `yes`, put the current-state screenshots and 2-3 drafts in the requirement's `design/` folder (`A/draft.html`, `A/desktop.png`, `A/mobile.png`, and the same for B and C) and fill in:

- design_current: design/current-desktop.png, design/current-mobile.png
- design_choice: B — why it is recommended

### A — draft name

- Idea:
- Strengths:
- Cost:

### B — draft name

- Idea:
- Strengths:
- Cost:

## Outcome, boundaries and design

Describe the user goal, reuse, scope and non-goals. Include relevant contract, data and permission changes, rollback and any baseline evidence that informs a decision.

## Tasks

Map each AC to a task and evidence in LV, TV or both. Separate the paths of parallel owners.

| Task | AC | Repository | Allowed paths | Dependencies | Verification | Wave |
|---|---|---|---|---|---|---|
| T-001 | AC-001 |  |  | None |  | W1 |

## Delivery and risk

- risk_tier: pending
- delivery_lane: pending
- test_delivery.<repo-id>: deploy / local

Record material risks, release order and rollback. Set one delivery target per code repository. When applicable, specify local startup and cleanup, generated file handling and Test operations to authorize.

## Local Verification Matrix

| Check | AC | Type | Command/Driver | Pass criteria | Test action if unavailable |
|---|---|---|---|---|---|
| LV-001 | AC-001 |  |  |  |  |

## Test Environment Acceptance Matrix

Include only checks observable after deployment that test can exercise today, using only the Verifier's black-box tools (allowed hosts, a browser or API client, test accounts and admin pages the guide authorizes). Identify account capabilities, fixtures, preparation and cleanup. Set Test status to `available` with its source or `needs-user` with the exact input; move an `unavailable` check to local verification.

| Check | AC | User journey and client | Preconditions | Test status | Pass criteria |
|---|---|---|---|---|---|
| TV-001 | AC-001 |  |  |  |  |

<!-- APPROVAL-SCOPE END -->

## Plan Review

- Review mode: skipped (low/medium, reviewed by the human at Gateway A) / independent fact check (high/critical)
- Plan source: Planner draft / user plan mode (--from)
- Review round:
- P0/P1 blocking items:
- Non-blocking notes:
- 计划审核结论: pending

## Execution Status

| Task | Status | Modified Path | Candidate | Notes |
|---|---|---|---|---|

## Local Verification Log

| Attempt | Candidate fingerprint | Result | Evidence summary |
|---|---|---|---|

## Consolidated Review

<!-- When required, record the candidate, panel, findings and decision per rules/review-findings.md. -->

## Review Closure

<!-- For a requested delta, record the repair, reruns and corresponding cc-nexs-review block. -->

## Test Environment Acceptance

| Attempt | Environment revision | AC Coverage | Result | Evidence Summary |
|---|---|---|---|---|

## Final AC Coverage

| AC-ID | Local evidence | Deployed observations | Carry or user waiver |
|---|---|---|---|

## Post-release

Steps after the base merge that this release does not perform (production deploy, data or index rebuild, notifications). Write one `- [ ] step` line per step, or "none"; tick each when done. `cc-nexs status` lists the open ones.

## Plan Changes

| Date | Change | Affects approved scope | Action |
|---|---|---|---|

## Gateway B Change Request

| ID | Type | Proposer | Affected AC | Allowed Paths | Comment | Status |
|---|---|---|---|---|---|---|
