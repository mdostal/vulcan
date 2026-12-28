// maintain(): the BuilderContract's re-check-and-repair half. A one-shot run
// (an event can trigger it; there is no daemon) that compares an already
// provisioned repo against what provisioning applies and reports each drifted
// item. With `fix`, it reapplies only the provisioning steps behind the
// fixable drift, then probes again.
//
// It reuses provisioning's own probes and executors from lib/provision.mjs;
// none of them is copied here. Unlike probeState(), it reads live state only:
// the meta-manifest's recorded 'done' items are a provisioning fallback and
// would hide exactly the drift this command exists to find.
//
// GitHub Actions is not used (operator ruling 2026-12-12, PANT-2260): tests
// run locally and the merge gate is Pantheon's (the tenant registry's
// `gate_steps`, the PR-body gate block, the review closer). So the gate drift
// checked here is the repo's registered gate steps, and every
// `.github/workflows` file is drift, classified (lib/workflows.mjs) so that
// only gate and promotion workflows with a registered replacement are
// removed, by `vulcan nurse`'s PR.
import { run as defaultRun } from './exec.mjs';
import {
  DESIRED_BRANCH_POLICY,
  applyBranchPolicy,
  checkGodsYamlRegistered,
  pantheonV2CheckoutPath,
  parseSlug,
  probeBranchPolicy,
  probeBranches,
  registerGateSteps,
  resolveGateSteps,
  seedDevBranch,
  sshUrl
} from './provision.mjs';
import { applyBranchProtection, auditLocalVerify } from './local-verify.mjs';
import {
  WORKFLOWS_DIR,
  classifyRepoWorkflows,
  planWorkflowMigration,
  probeWorkflowsDir,
  workflowExceptions
} from './workflows.mjs';
import { formatProductStandard, probeProductStandard } from './product-standard.mjs';
import { checkPromotion, promotionPolicy } from './promotion.mjs';


/** The working branch the workflows check reads. */
const WORKING_BRANCH = 'dev';

export { probeWorkflowsDir };

/**
 * Probe every maintained item and return one finding per drifted item:
 * { check, expected, actual, fixable, step?, detail? }. `step` names the
 * provisioning step --fix reapplies for it. `pantheonHome` turns on the gate
 * check (pantheon-v2 is its sibling checkout); without it the gate is not
 * checked and `gateCheck` says so. The promotion audit (PANT-3801) needs the
 * same registry: without `pantheonHome`, `promotionCheck` says it was skipped.
 * `promotionThresholds` overrides lib/promotion.mjs DEFAULT_THRESHOLDS.
 */
export function checkDrift(
  slugInput,
  { run = defaultRun, pantheonHome, promotionThresholds, now } = {}
) {
  const { slug, repo } = parseSlug(slugInput);
  const findings = [];

  if (run('gh', ['repo', 'view', slug, '--json', 'name']).code !== 0) {
    findings.push({
      check: 'repo',
      expected: 'exists',
      actual: 'missing or unreadable',
      fixable: false,
      detail: 'run `vulcan provision` to create it'
    });
    return { slug, findings };
  }

  // Branch policy: the branches provisioning seeds, then the merge-button
  // settings configure-branch-policy applies.
  const branches = probeBranches(run, slug);
  if (!branches.ok) {
    findings.push({
      check: 'branches',
      expected: 'readable',
      actual: 'probe failed',
      fixable: false,
      detail: branches.error
    });
  } else if (!branches.hasDefaultBranch) {
    findings.push({
      check: 'default-branch',
      expected: 'present',
      actual: 'missing (empty repo)',
      fixable: false,
      detail: 'run `vulcan provision` to seed main'
    });
  } else if (!branches.hasDevBranch) {
    findings.push({
      check: 'dev-branch',
      expected: 'present',
      actual: 'missing',
      fixable: true,
      step: 'seed-dev-branch'
    });
  }

  const policy = probeBranchPolicy(run, slug);
  if (!policy.ok) {
    findings.push({
      check: 'branch-policy',
      expected: DESIRED_BRANCH_POLICY,
      actual: 'probe failed',
      fixable: false,
      detail: policy.error
    });
  } else {
    for (const [key, want] of Object.entries(DESIRED_BRANCH_POLICY)) {
      if (policy.settings[key] !== want) {
        findings.push({
          check: `branch-policy.${key}`,
          expected: want,
          actual: policy.settings[key] ?? null,
          fixable: true,
          step: 'configure-branch-policy'
        });
      }
    }
  }

  // The repo's pantheon-v2 gods.yaml entry: its gate_steps, working_branch
  // and workflow_exceptions. Read once; the gate-steps finding comes last.
  const gods = pantheonHome
    ? checkGodsYamlRegistered(run, pantheonV2CheckoutPath(pantheonHome), repo, slug)
    : null;
  const gate =
    gods && gods.ok
      ? {
          known: true,
          registered: gods.hasGateSteps,
          workingBranch: gods.entry?.working_branch || null
        }
      : { known: false };

  // GitHub Actions workflows: none expected. Read on dev, or on the default
  // branch while dev is missing. Each file is classified and planned (remove,
  // blocked, excepted, manual). Never fixable here: removing them is
  // `vulcan nurse`'s reviewed PR. An excepted file is advisory, not drift.
  let workflows;
  if (branches.ok && branches.hasDefaultBranch) {
    const ref = branches.hasDevBranch ? WORKING_BRANCH : undefined;
    const where = `${ref ?? 'default branch'}:${WORKFLOWS_DIR}`;
    const wf = classifyRepoWorkflows(run, slug, ref);
    if (wf.state === 'present') {
      const items = planWorkflowMigration(wf.workflows, {
        gate,
        exceptions: workflowExceptions(gods?.entry)
      });
      workflows = { ref: ref ?? null, items };
      for (const item of items) {
        findings.push({
          check: `github-workflows.${item.file}`,
          expected: 'absent',
          actual: item.kind,
          fixable: false,
          kind: item.kind,
          action: item.action,
          ...(item.action === 'excepted' ? { advisory: true } : {}),
          detail: `${where}/${item.file}: ${item.detail}`
        });
      }
    } else if (wf.state === 'error') {
      findings.push({
        check: 'github-workflows',
        expected: 'absent',
        actual: 'probe failed',
        fixable: false,
        detail: wf.error
      });
    }
  }

  // Local verification (vulcan#59): scripts/verify and the pre-push hook on
  // the working branch, and branch protection on main and dev. The files are
  // added by `vulcan nurse`'s PR, so only protection is fixable here.
  if (branches.ok && branches.hasDefaultBranch) {
    const ref = branches.hasDevBranch ? WORKING_BRANCH : 'main';
    findings.push(...auditLocalVerify(run, { slug, ref, branches: ['main', WORKING_BRANCH] }));
  }

  // The product standard (vulcan#71): UI, runs alone, download, links
  // optional, as declared in .pHive/project-profile.yaml. Reported for every
  // repo, never drift: it is the product's state, not a provisioning step.
  const productStandard =
    branches.ok && branches.hasDefaultBranch
      ? probeProductStandard(run, { slug, ref: branches.hasDevBranch ? WORKING_BRANCH : undefined })
      : undefined;

  // The Pantheon merge gate: the repo's gods.yaml entry in pantheon-v2 (the
  // tenant registry seed) carries non-empty gate_steps.
  if (!pantheonHome) {
    return {
      slug,
      findings,
      workflows,
      gateCheck: 'skipped: pass --pantheon-home (or set VULCAN_PANTHEON_HOME) to check gate_steps',
      promotionCheck:
        'skipped: the promotion policy is read from pantheon.gods.yaml; pass --pantheon-home',
      ...(productStandard ? { productStandard } : {})
    };
  }
  if (!gods.ok) {
    findings.push({
      check: 'gate-steps',
      expected: 'registered',
      actual: 'probe failed',
      fixable: false,
      detail: gods.error
    });
    return {
      slug,
      findings,
      workflows,
      gate,
      gateCheck: 'checked',
      promotionCheck: 'skipped: registry unreadable'
    };
  } else if (!gods.hasEntry) {
    findings.push({
      check: 'gate-steps',
      expected: 'registered',
      actual: 'no pantheon-v2 gods.yaml entry',
      fixable: false,
      detail: 'run `vulcan import --pantheon-home <path>` to register the repo with its gate steps'
    });
  } else if (!gods.hasGateSteps) {
    findings.push({
      check: 'gate-steps',
      expected: 'registered',
      actual: 'missing',
      fixable: true,
      step: 'register-gate-steps'
    });
  }

  // Promotion (PANT-3801): working branch -> main, policy from the registry.
  const promoPolicy = promotionPolicy(gods);
  const promo = checkPromotion(run, slug, promoPolicy, { now, thresholds: promotionThresholds });
  findings.push(...promo.findings);
  return {
    slug,
    findings,
    workflows,
    gate,
    gateCheck: 'checked',
    promotionCheck: 'checked',
    promotion: { policy: promoPolicy, ...promo.state },
    ...(productStandard ? { productStandard } : {})
  };
}

// --fix order matters: dev must exist before gate steps can be read off it,
// and before it can be protected.
const FIX_ORDER = [
  'seed-dev-branch',
  'configure-branch-policy',
  'protect-branches',
  'register-gate-steps'
];

/** Drift that counts: advisory findings (not enforceable here) are reported only. */
export const blockingFindings = (findings) => findings.filter((f) => !f.advisory);

/**
 * vulcan maintain <owner/repo> [--fix] [--pantheon-home <path>]
 * [--gate-step <step>=<command>]. Returns
 * { slug, ok, findings, gateCheck, promotionCheck, promotion?, productStandard?,
 * workflows?, gate?, fixes?, remaining? }:
 * `workflows` is { ref, items } (each workflow classified and planned, see
 * lib/workflows.mjs) for `vulcan nurse`;
 * `ok` is true when no drift is left (after fixing, if `fix`); the product
 * standard is reported but does not change `ok`. Never mutates without `fix`.
 */
export function maintain(
  slugInput,
  { run = defaultRun, fix = false, pantheonHome, gateSteps, promotionThresholds, now } = {}
) {
  const { slug, repo } = parseSlug(slugInput);
  const probe = () => checkDrift(slug, { run, pantheonHome, promotionThresholds, now });
  const first = probe();
  const base = {
    slug,
    findings: first.findings,
    gateCheck: first.gateCheck,
    promotionCheck: first.promotionCheck,
    ...(first.promotion ? { promotion: first.promotion } : {}),
    ...(first.productStandard ? { productStandard: first.productStandard } : {}),
    workflows: first.workflows,
    gate: first.gate
  };
  if (!fix || blockingFindings(first.findings).length === 0) {
    return { ok: blockingFindings(first.findings).length === 0, ...base };
  }

  const drifted = new Set(first.findings.filter((f) => f.fixable).map((f) => f.step));
  const url = sshUrl(slug);
  const fixes = [];
  for (const step of FIX_ORDER) {
    if (!drifted.has(step)) continue;
    let r;
    if (step === 'seed-dev-branch') r = seedDevBranch(run, { url, repo });
    else if (step === 'configure-branch-policy') r = applyBranchPolicy(run, slug);
    else if (step === 'protect-branches') {
      const results = first.findings
        .filter((f) => f.step === 'protect-branches')
        .map((f) => applyBranchProtection(run, slug, f.check.replace(/^branch-protection\./, '')));
      r = { ok: results.every((x) => x.ok), detail: results.map((x) => x.detail).join('; ') };
    } else {
      const gate = resolveGateSteps(run, slug, { declared: gateSteps });
      r = gate.ok
        ? registerGateSteps(run, {
            pantheonV2Path: pantheonV2CheckoutPath(pantheonHome),
            repo,
            slug,
            gateSteps: gate.steps
          })
        : { ok: false, detail: `register-gate-steps: ${gate.detail}` };
    }
    fixes.push({ step, ok: r.ok, detail: r.detail, ...(r.prUrl ? { prUrl: r.prUrl } : {}) });
  }

  // Probe again: registered gate steps stay drift until their PR is merged.
  const again = probe();
  return {
    ok: blockingFindings(again.findings).length === 0,
    ...base,
    workflows: again.workflows,
    gate: again.gate,
    fixes,
    remaining: again.findings
  };
}

/** One line per finding, for the non-JSON CLI output. */
export function formatMaintainReport(rep) {
  const fmt = (v) => (typeof v === 'string' ? v : JSON.stringify(v));
  const line = (f) =>
    `  - ${f.check}: expected ${fmt(f.expected)}, got ${fmt(f.actual)}` +
    (f.fixable ? ' [fixable]' : '') +
    (f.advisory ? ' [advisory]' : '') +
    (f.detail ? ` (${f.detail})` : '');
  const out = [];
  const drifted = blockingFindings(rep.findings).length;
  if (rep.findings.length === 0) out.push(`${rep.slug}: no drift`);
  else if (drifted === 0) {
    out.push(
      `${rep.slug}: no drift; ${rep.findings.length} advisory item(s)`,
      ...rep.findings.map(line)
    );
  } else out.push(`${rep.slug}: ${drifted} drifted item(s)`, ...rep.findings.map(line));
  if (rep.gateCheck && rep.gateCheck !== 'checked') out.push(`gate: ${rep.gateCheck}`);
  if (rep.promotionCheck && rep.promotionCheck !== 'checked') {
    out.push(`promotion: ${rep.promotionCheck}`);
  } else if (rep.promotion) {
    const p = rep.promotion;
    const bits = [
      `working branch ${p.policy.workingBranch ?? 'none'} (${p.policy.source})`,
      `promotion merge: ${p.policy.promotionMerge.mode}`
    ];
    if (p.aheadBy !== undefined) bits.push(`main behind by ${p.aheadBy} commit(s)`);
    if (p.defaultBranch) bits.push(`GitHub default branch ${p.defaultBranch}`);
    out.push(`promotion: ${bits.join('; ')}`);
  }
  if (rep.productStandard) out.push(formatProductStandard(rep.productStandard));
  if (rep.fixes) {
    out.push(
      'fixes:',
      ...rep.fixes.map((x) => `  - ${x.step}: ${x.ok ? 'ok' : 'FAILED'} (${x.detail})`)
    );
    if (blockingFindings(rep.remaining).length === 0) out.push('no drift remaining');
    else out.push(`still drifted: ${rep.remaining.length}`, ...rep.remaining.map(line));
  }
  return out.join('\n');
}
