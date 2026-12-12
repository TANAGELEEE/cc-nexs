import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import { existsSync } from "node:fs";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "@earendil-works/pi-ai";
import { modelGateway } from "../../packages/core/lib/model-gateway.mjs";
import { findWorkspaceRoot } from "../../packages/core/lib/candidate-context.mjs";
import { PI_CHILD_ROLE_ENV, piTask, runPiWave } from "../../packages/core/lib/pi-subagent-adapter.mjs";
import { blockedTestBranchIntegration } from "../../packages/core/lib/test-branch-guard.mjs";

import {
  runCcNexsCommand,
  splitCommandArguments,
} from "../../packages/core/lib/cc-nexs-cli.mjs";
import {
  isGitMutation,
  isProgressMutation,
  normalizeRole,
  roleBoundaryViolation,
} from "../../packages/core/lib/role-boundary.mjs";

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const P2_COMMANDS = [
  "approve-plan",
  "approve-release",
  "brainstorm",
  "build",
  "doctor",
  "git-custodian",
  "hotfix",
  "init",
  "revise-hotfix",
  "lean-review",
  "lean-verify",
  "migrate-feature-config",
  "sync-base",
  "switch-test-target",
  "release-test",
  "resolve-test-conflict",
  "release-base",
  "render-plan",
  "request-release-changes",
  "run",
  "status",
  "verify-local",
  "plan",
  "execute",
  "verify-skill",
] as const;

function commandDescription(name: string): string {
  if (name === "run") return "Run Lean or Hotfix through risk-based review, test delivery and independent verification";
  if (name === "init") return "Initialize a cc-nexs Lean feature";
  if (name === "hotfix") return "Repair a scoped Hotfix and verify the deployed user path";
  if (name === "doctor") return "Validate cc-nexs workspace and Pi subagent prerequisites";
  if (name === "release-test") return "Deliver exact candidates to test/CI first; verify after deployment or record recoverable manual verification";
  return `Execute the cc-nexs ${name} workflow`;
}

// Re-run the Pi CLI that loaded this extension, as Pi's own subagent example does.
function piInvocation(): { command: string; args: string[] } {
  const script = process.argv[1];
  if (script && !script.startsWith("/$bunfs/") && existsSync(script)) return { command: process.execPath, args: [script] };
  return { command: "pi", args: [] };
}

export default function ccNexsPiExtension(pi: ExtensionAPI) {
  process.env.CC_NEXS_RUNTIME = "pi";
  process.env.CC_NEXS_PLUGIN_ROOT = resolve(PACKAGE_ROOT, "dist/preset-standard");

  // cc_nexs_dispatch runs each role in its own Pi process tagged with this variable.
  const qualifiedChildRole = process.env[PI_CHILD_ROLE_ENV] || "";
  const childRole = qualifiedChildRole.startsWith("cc-nexs.") ? normalizeRole(qualifiedChildRole) : "";
  if (childRole) process.env.CC_NEXS_ROLE = childRole;

  {
    pi.on("tool_call", (event, ctx) => {
      if (event.toolName === "bash") {
        const testBranch = blockedTestBranchIntegration(String((event.input as Record<string, unknown>)?.command || ""), ctx.cwd);
        if (testBranch) {
          return {
            block: true,
            reason: `Merging, rebasing or pulling test branch ${testBranch} brings other unreleased features into this branch. cc-nexs integrates candidates into test only in temporary worktrees; use /cc-nexs:release-test, and resolve test conflicts with /cc-nexs:resolve-test-conflict.`,
          };
        }
      }
      if (!childRole) return undefined;
      if (["Agent", "subagent", "get_subagent_result", "steer_subagent"].includes(event.toolName)
        || event.toolName.startsWith("cc_nexs_")) {
        return { block: true, reason: "cc-nexs role children cannot dispatch children or operate parent controllers." };
      }
      const input = (event.input || {}) as Record<string, unknown>;
      const command = typeof input.command === "string" ? input.command : "";
      const filePath = typeof input.file_path === "string"
        ? input.file_path
        : typeof input.path === "string" ? input.path : "";

      if (event.toolName === "bash" && isGitMutation(command)) {
        return {
          block: true,
          reason: "cc-nexs Pi role sessions cannot mutate Git; the parent orchestrator owns Git Custodian operations.",
        };
      }

      if (event.toolName === "bash" && isProgressMutation(command)) {
        return {
          block: true,
          reason: "cc-nexs Pi role sessions cannot mutate progress.md or progress.json; the parent orchestrator owns state transitions.",
        };
      }

      if (
        ["edit", "write", "notebookedit"].includes(event.toolName.toLowerCase())
        && /(^|\/)progress\.(?:md|json)$/.test(filePath)
      ) {
        return {
          block: true,
          reason: "cc-nexs Pi role sessions cannot mutate progress.md or progress.json; the parent orchestrator owns state transitions.",
        };
      }

      const violation = roleBoundaryViolation({
        role: childRole,
        toolName: event.toolName,
        filePath,
        command,
        cwd: ctx.cwd,
        progressPath: process.env.CC_NEXS_PROGRESS_FILE
          || (process.env.CC_NEXS_REQ_DIR ? resolve(process.env.CC_NEXS_REQ_DIR, "progress.json") : null),
      });
      if (violation) return { block: true, reason: `[cc-nexs role-boundary] ${violation}` };
      return undefined;
    });
  }

  if (!childRole) pi.registerTool({
    name: "cc_nexs_dispatch",
    label: "cc-nexs Pi dispatch",
    description: "Run one bounded wave of cc-nexs role children, each as an isolated headless Pi process in its assigned worktree with the frozen model and thinking. Returns after every child finishes, with per-child ok, output and error.",
    parameters: Type.Object({
      tasks: Type.Array(Type.Object({
        agent: Type.String(), task: Type.String(), cwd: Type.String(),
        model: Type.Optional(Type.String()), effort: Type.Optional(Type.String()),
        env: Type.Optional(Type.Record(Type.String(), Type.String(), { description: "Only CC_NEXS_PROGRESS_FILE, CC_NEXS_REQ_DIR and BUG_FILE." })),
      }), { minItems: 1 }),
      concurrency: Type.Integer({ minimum: 1 }),
    }),
    async execute(_id, params, signal, update, ctx) {
      const tasks = params.tasks.map(piTask);
      if (tasks.length > params.concurrency) throw new Error("Split the wave into bounded batches before dispatch");
      let finished = 0;
      const children = await runPiWave(tasks, {
        agentsDir: resolve(PACKAGE_ROOT, "pi/agents"),
        invocation: piInvocation(),
        defaults: { model: ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : undefined, thinking: pi.getThinkingLevel() },
        signal,
        onChildDone: (child) => {
          finished += 1;
          update?.({ content: [{ type: "text", text: `${finished}/${tasks.length} cc-nexs children finished; last ${child.agent} ${child.ok ? "ok" : "failed"}` }], details: {} });
        },
      });
      const result = { api: "pi-process", children };
      return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
    },
  });

  if (!childRole) pi.registerTool({
    name: "cc_nexs_model_gateway",
    label: "cc-nexs model preview",
    description: "Non-blocking model preview, reusable successful combinations and user corrections. Inspect before discovery; prepare/start/result around real role dispatch. Feedback only records an actual user instruction.",
    parameters: Type.Object({
      operation: Type.Union(["inspect", "prepare", "view", "start", "feedback", "result"].map((value) => Type.Literal(value))),
      request: Type.String({ description: "JSON request for shared modelGateway, including runtime pi and non-secret host/account context. Prepare also needs preset, options and tasks." }),
    }),
    async execute(_id, params, _signal, _update, ctx) {
      const request = JSON.parse(params.request);
      if (request.runtime !== "pi") throw new Error("Pi model gateway requires runtime pi");
      const result = modelGateway(params.operation, request, { cwd: findWorkspaceRoot(ctx.cwd) });
      return { content: [{ type: "text", text: JSON.stringify(result) }], details: result };
    },
  });

  if (!childRole) pi.registerTool({
    name: "cc_nexs_models",
    label: "cc-nexs models",
    description: "Read available models from this Pi session without inference or credentials. Use when the cached catalog is missing or invalidated.",
    parameters: Type.Object({}),
    async execute(_id, _params, _signal, _update, ctx) {
      const snapshot = {
        runtime: "pi", source: "pi-session", discovered_at: new Date().toISOString(),
        current_model: ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : null,
        models: ctx.modelRegistry.getAvailable().map((model) => ({
          id: `${model.provider}/${model.id}`, name: model.name,
          reasoning: model.reasoning, input: model.input,
        })),
      };
      return { content: [{ type: "text", text: JSON.stringify(snapshot) }], details: snapshot };
    },
  });

  for (const name of P2_COMMANDS) {
    pi.registerCommand(`cc-nexs:${name}`, {
      description: commandDescription(name),
      handler: async (args, ctx) => {
        if (!ctx.isIdle()) {
          ctx.ui.notify("cc-nexs commands must start while the Pi agent is idle.", "warning");
          return;
        }
        if (["approve-plan", "approve-release"].includes(name)) {
          try {
            const result = runCcNexsCommand([name, ...splitCommandArguments(args)], { cwd: process.cwd() });
            const status = result.alreadyApproved ? "already approved" : "approved";
            ctx.ui.notify(`cc-nexs ${result.gate.toUpperCase()} ${status} for ${result.feature.id}`, "info");
            pi.sendUserMessage(`/skill:cc-nexs-run ${result.feature.id}`);
          } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            ctx.ui.notify(`cc-nexs approval failed: ${message}`, "error");
          }
          return;
        }
        const suffix = args.trim() ? ` ${args.trim()}` : "";
        pi.sendUserMessage(`/skill:cc-nexs-${name}${suffix}`);
      },
    });
  }
}
