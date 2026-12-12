# Workflow ablation

## What changed in 0.21

The controller owns initialization and evidence-backed transitions. Keep the same human authorization, role permissions and exact candidate across comparisons.

| Question | Control | Variant | What to inspect |
|---|---|---|---|
| Does routing reduce manual work? | Explicit `advance` calls | `next` and evidence commands with `--advance` | State and evidence at each gate, recovery input, manual controller calls |
| Does reusing the host help routine work? | `workflow.delegation: isolated` | `adaptive` | Actual executor, role launches, handoff delay, scope violations |
| Does dividing verification improve coverage? | The same configured panel with `verify.strategy: full` | `complementary` | Unique user journeys, independent observations, missed regressions and reruns |
| Which instructions matter? | Existing short prompts | Change one instruction group at a time | Task completion, user interventions, runtime tokens, escaped defects and rework |

Use identical starting commits, requirements, runtime, model, effort, tools, account capabilities, fixtures and deployment topology. Start each run with clean context and independent test data. Keep the same reviewers and consumer checks. Alternate run order and record infrastructure failures separately. Only compare adaptive runs that really changed execution. A matching final answer alone cannot establish a successful release.

## Reproducible checks

Run `pnpm build`, `pnpm test:hooks` and `pnpm smoke:runtime-contract`. The smoke uses temporary Git remotes, a fixture deployment driver and executable checks. It exercises both workflows, the approval boundaries, a missing login followed by recovery on the same deployment, two complementary checks, and final document paths. It does not call a model or a live deployment service.

Inspect `cc-nexs stats <id>` for active time, gate approvals, automatic transitions, review rounds, deployment waits, acceptance, manual blockers and the latest recorded evidence categories. One automatic transition is a ledger event. Several can happen in one call. Use the runtime transcript for invocation counts, actual tokens, all user interventions and any later defects. Keep local passes, live observations, carried checks and authorized waivers separate.

## Source text measurement

Compare the same three shared files in the previous release and this one from the repository root. Use the desired two Git revisions as arguments, for example `HEAD^ HEAD` immediately after the release commit.

```sh
for rev in HEAD^ HEAD; do
  git show "$rev:packages/core/commands/run.md" > /dev/null || exit 1
  for prompt_file in commands/run.md rules/run-lean.md rules/model-discovery.md; do
    git show "$rev:packages/core/$prompt_file"
  done | node --input-type=module -e 'process.stdin.setEncoding("utf8"); let s=""; for await (const part of process.stdin) s+=part; console.log([...s].length)'
done
```

The 0.20 to 0.21 comparison is 60,365 to 13,816 Unicode characters for that set. It excludes role prompts, generated adapters, project instructions and runtime context. No elapsed-time, token or quality improvement can be inferred from text length alone.
