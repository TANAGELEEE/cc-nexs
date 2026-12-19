---
description: "Lean: one consolidated Review by the review panel (and a Judge when a reviewer reports P0/P1), and a delta closure only for a repair the Review does not carry."
disable-model-invocation: true
allowed-tools: "Read, Write, Edit, Bash, Task"
argument-hint: "[requirement ID] [--closure|--gateway-b-delta]"
---

> The user invoked this command and its instructions are loaded below: follow them now. Do not call the Skill tool for it.

# /cc-nexs:lean-review

Use the Review action returned by `cc-nexs next <id>`. Route `lean-reviewer` through `cc-nexs dispatch`. Respect each panel member's model or profile and keep reviewers and the Judge independent of implementation and one another.

The complete Review input is only the approved requirements, plan scope, cumulative diff across the whole repository, list of changed files, local evidence, and the exact candidate commits for the same candidate. Follow `rules/review-findings.md`: run `review-panel <id> --runtime <runtime>`, write one brief, and start every panel reviewer in parallel on that same brief (native ones as subagents, recorded with `record-reviewer`; CLI ones with `run-reviewer`). When any reviewer reports a P0/P1, dispatch one Judge with every stored reviewer result. The Judge reruns each P0/P1 command, writes the single `cc-nexs-review` block into `plan.md`, and only confirmed run-proven P0/P1 failures or candidate/evidence inconsistency block; P2/P3 are non-blocking. When no reviewer reports a P0/P1, dispatch no Judge: write the `cc-nexs-review` block yourself from the stored results, with their P2/P3 findings as reported. Bind the result before advancing.

Use the consolidated round for the first required Review, even if a sensitive path first appears during repair. A delta needs an existing reviewed baseline. The Review binds to the exact candidate before test.

The Reviewer must treat the base...candidate from approval time as the sole diff, and must not misreport pre-existing branch files or out-of-path changes as findings for this round. Environment check gaps explicitly recorded as `deferred_to_test` and executable by the test matrix are not P1; only code defects, uncovered ACs, or candidate/evidence inconsistency may block. Do not demand architecture hardening beyond the AC or batches of new tests in the name of being "more complete".
```text
node <plugin-root>/lib/cc-nexs-cli.mjs record-review <id> --document-findings [--closure|--gateway-b-delta] --advance
```
The controller checks the candidate, that every panel reviewer stored its result on the model the block lists, and derives PASS/blocked from the block; the conclusion line does not override it. Send only the recorded `blocking_findings` to the Developer, and require, for each, a local check whose `check` id is the finding id and whose command reproduces it (the Judge's rerun); a passing check of every blocking id, with no sensitive path changed, carries the Review to the repaired candidate. Inject each user-observable unproven P0/P1 finding into the next test attempt's Verifier as `probe:<finding-id>`.
`--closure` runs only when the current route asks for `review_delta` (a blocking finding without a passing check of its id, or a sensitive path changed since the reviewed candidate). It runs `review-panel <id> --round closure` and dispatches the one returned reviewer. That reviewer reruns only the original findings' commands and reviews the fix delta for regressions it introduced. Use a Judge for reported P0/P1 findings. Then run `record-review ... --document-findings --closure`. If the closure blocks again, record it; the controller returns the candidate to repair and the next closure reviews the new delta. Do not open a new full Review.

`--gateway-b-delta` reviews only the current Gateway B request, the corresponding code delta, the affected call sites, and new local evidence for the same candidate, then runs `record-review ... --document-findings --gateway-b-delta`. After a PASS, the test must be republished and regression run; on NEEDS_REVISION, record it; the controller returns the candidate to repair and the next Gateway B delta Review checks the new fix.

Follow `rules/model-discovery.md` for role assignments. Continue on the advisory preview and record real outcomes with `dispatch-result`.
