// A dispatch decision never authorizes a write. The workflow supplies the role and
// its scope. A host may reuse its session only if it can enforce that same contract.
export function roleExecution({ selection, role, difficulty, config, featureConfig, progress }) {
  const routing = selection.model_routing;
  if (config.mergedWorkflow?.delegation !== 'adaptive' || difficulty !== 'routine'
    || !['low', 'medium'].includes(routing?.risk_tier) || routing.feature_override
    || routing.auto_upgraded || selection.model !== 'inherit' || selection.fallback_models?.length
    || selection.model_profile !== 'balanced') return 'isolated';

  // Private selections (including inherited models with a different effort)
  // and explicit session policies take precedence over the portable default.
  for (const layer of [config.overlay, config.project, featureConfig]) {
    if (layer?.models?.roles?.[role] || layer?.models?.profiles?.[selection.model_profile]
      || layer?.roles?.definitions?.[role]?.session_isolation
      || layer?.runtimes?.[selection.model_runtime]?.session_isolation
      || layer?.runtimes?.[selection.model_runtime]?.roles?.[role]?.session_isolation) return 'isolated';
  }
  if (progress.mode === 'lean') {
    if (role === 'lean-planner' && progress.state === 'INIT') return 'adaptive';
    if (role === 'lean-developer' && progress.state === 'PLAN_APPROVED' && progress.gates?.plan?.approved
      && ['low', 'medium'].includes(progress.gates.plan.binding?.risk_tier)) return 'adaptive';
  }
  if (progress.mode === 'hotfix' && role === 'hotfix-developer' && progress.state === 'HOTFIX_IMPLEMENTING'
    && progress.hotfix?.scope_binding && ['P2', 'P3'].includes(progress.hotfix.severity)) return 'adaptive';
  return 'isolated';
}
