// The one-shot runner's result document (PANT-2113): what `vulcan provision
// <owner/repo> --json` (and `import --json`) print as their only stdout line,
// so Pantheon can run the container, parse stdout, and branch on the exit code.
//
//   { ok, command, slug, dry, steps: [{ step, ok, detail, duration_ms }],
//     failed: [step names], run_log, local, url, plan, meta?, reportPath? }
//
// A dry / --verify-only run executes nothing: its `steps` are the planned
// steps (each { step, why, planned: true }) and `ok` is true, since computing
// the plan succeeded. A real run is ok only when every executed step is ok.

/**
 * Shape a provision() record into the one-shot document.
 * @param {string} command  provision | import
 * @param {object} rep      provision()'s return value
 * @param {object} [opts]
 * @param {string} [opts.runLog]  path of the run log the run was appended to
 */
export function oneShotResult(command, rep, { runLog, settings } = {}) {
  const plan = rep.plan || [];
  const dry = !!rep.dry;
  const steps = dry
    ? plan.map((p) => ({ ...p, planned: true }))
    : (rep.results || []).map(({ step, ok, detail, duration_ms }) => ({
        step,
        ok: !!ok,
        detail: detail === undefined ? null : detail,
        duration_ms: typeof duration_ms === 'number' ? duration_ms : null
      }));
  const failed = dry ? [] : steps.filter((s) => !s.ok).map((s) => s.step);
  return {
    ok: failed.length === 0,
    command,
    slug: rep.slug ?? null,
    dry,
    ...(rep.verifyOnly ? { verifyOnly: true } : {}),
    steps,
    failed,
    run_log: runLog ?? null,
    local: rep.local ?? null,
    url: rep.url ?? null,
    plan: plan.map((p) => p.step),
    ...(rep.meta ? { meta: rep.meta } : {}),
    ...(rep.reportPath ? { reportPath: rep.reportPath } : {}),
    ...(settings ? { settings } : {})
  };
}
