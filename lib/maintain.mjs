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
//
// With --pantheon-home it also checks the repo's connection to the board
// (PANT-3790): one Pantheon `issues` webhook whose last delivery core-api
// answered, and a ticket for every open GitHub issue.
import { run as defaultRun } from './exec.mjs';
import {
  applyBranchPolicy,
  checkGodsYamlRegistered,
  pantheonV2CheckoutPath,
  parseSlug,
  probeBranchPolicy,
  probeBranches,
  registerGateSteps,
  registeredWorkingBranch,
  registrationBaseRefusal,
  registrationWhere,
  resolveGateSteps,
  seedDevBranch,
  sshUrl
} from './provision.mjs';
import { applyBranchProtection, auditLocalVerify, repoFileProbe } from './local-verify.mjs';
import { resolveRepoSettings } from './working-branch.mjs';
import {
  desiredBranchPolicy,
  legacyGateStepsLower,
  legacyWorkingBranch,
  usesMultica
} from './layer-records.mjs';
import {
  findUntrackedIssues,
  importOpenIssues,
  installIssuesWebhook,
  probeIssuesWebhook,
  resolveWebhookUrl
} from './webhook.mjs';
import {
  WORKFLOWS_DIR,
  classifyRepoWorkflows,
  planWorkflowMigration,
  probeWorkflowsDir,
  workflowExceptions
} from './workflows.mjs';
import {
  PROFILE_REL_PATH,
  formatProductStandard,
  parseProfile,
  probeProductStandard
} from './product-standard.mjs';
import { checkLocalNames, formatLocalNames } from './local-names-check.mjs';
import { checkPromotion, promotionPolicy } from './promotion.mjs';
import { checkRepoTestPolicy, formatTestPolicy } from './test-policy.mjs';
import { classifyRuleFile } from './known-outputs.mjs';
import { renderRules, rulePaths } from './rule-file.mjs';
import { UAT_CHECKLIST_PATH, wantsUatChecklist } from './uat-checklist.mjs';

import { checkUpdates, updateRegistry, updateSummary } from './update-checks.mjs';

export { probeWorkflowsDir };

/**
 * True when `multica repo list` lists `slug`. A failed list is false: the
 * finding then falls back to the plain "not registered" one.
 */
function listedInMulticaRepos(run, slug) {
  const r = run('multica', ['repo', 'list', '--output', 'json']);
  if (r.code !== 0) return false;
  const want = slug.toLowerCase();
  return String(r.stdout || '')
    .toLowerCase()
    .split(/[^a-z0-9_./:-]+/)
    .some((tok) => tok.replace(/^.*github\.com[/:]/, '').replace(/\.git$/, '') === want);
}

/**
 * Probe every maintained item and return one finding per drifted item:
 * { check, expected, actual, fixable, step?, detail? }. `step` names the
 * provisioning step --fix reapplies for it. `pantheonHome` turns on the gate
 * check (pantheon-v2 is its sibling checkout); without it the gate is not
 * checked and `gateCheck` says so. The promotion audit (PANT-3801) needs the
 * same registry: without `pantheonHome`, `promotionCheck` says it was skipped.
 * `promotionThresholds` overrides lib/promotion.mjs DEFAULT_THRESHOLDS.
 * `settings` (loadSettings(), vs-03) supplies the branch policy
 * (places.branch_policy) and the layers legacy registry fields cannot lower.
 */
export function checkDrift(
  slugInput,
  {
    run = defaultRun,
    pantheonHome,
    env = process.env,
    promotionThresholds,
    now,
    settings,
    known,
    localCheck = false,
    localNamesDir
  } = {}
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

  // The registry entry is read first: its working_branch is the branch the
  // working-branch probe tries before dev / development / develop
  // (PANT-3792). Without --pantheon-home only the live probes decide.
  const gods = pantheonHome
    ? checkGodsYamlRegistered(run, pantheonV2CheckoutPath(pantheonHome), repo, slug)
    : null;
  // S-8: a legacy working_branch cannot lower a required git layer.
  const legacyBranch = legacyWorkingBranch(settings, registeredWorkingBranch(gods));
  const registered = legacyBranch.branch;
  if (legacyBranch.ignored) {
    findings.push({
      check: 'working-branch-registry',
      expected: 'a working branch other than main',
      actual: 'main',
      fixable: false,
      advisory: true,
      detail: legacyBranch.ignored
    });
  }

  // Branch policy: the branches provisioning seeds, then the merge-button
  // settings configure-branch-policy applies.
  const branches = probeBranches(run, slug, { registered });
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
  } else if (!branches.hasWorkingBranch) {
    // Only dev is seeded: a repo registered on another working branch is
    // reported, never given a stray dev.
    const seedable = branches.workingBranch === 'dev';
    findings.push({
      check: 'working-branch-remote',
      expected: `present (${branches.workingBranch})`,
      actual: 'missing',
      fixable: seedable,
      ...(seedable
        ? { step: 'seed-dev-branch' }
        : {
            detail: `registered working_branch ${branches.workingBranch} is not on the remote; create it or fix the registry`
          })
    });
  }
  const workingBranch = branches.ok && branches.hasWorkingBranch ? branches.workingBranch : null;

  // vs-08: the repo's .vulcan/settings.yaml, read off the merged working
  // branch only (S-3). From here on `settings` is this repo's: its preferred
  // and allowed overrides apply; a required layer stays the owner's and is a
  // deviation finding (S-1, S-2); a refused file applies nothing (S-4, S-13).
  let ov = {};
  if (workingBranch) {
    const r = resolveRepoSettings(run, slug, workingBranch, settings);
    findings.push(...r.findings);
    settings = r.settings;
    ov = {
      settings: r.settings,
      override: r.override,
      overrideSeen: r.seen,
      overrideRows: r.rows
    };
  }

  // places.branch_policy, when the git layer is written; otherwise there is
  // no policy to check (§6.1: allowed, off and not_chosen produce no finding).
  const desiredPolicy = desiredBranchPolicy(settings);
  const policy = desiredPolicy ? probeBranchPolicy(run, slug, { policy: desiredPolicy }) : null;
  if (policy && !policy.ok) {
    findings.push({
      check: 'branch-policy',
      expected: desiredPolicy,
      actual: 'probe failed',
      fixable: false,
      detail: policy.error
    });
  } else if (policy) {
    for (const [key, want] of Object.entries(desiredPolicy)) {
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

  // What the registry says about the workflows' replacements (gods was read
  // above, once): gate_steps for gate workflows, working_branch for promotion
  // ones. The gate-steps finding comes last.
  const gate =
    gods && gods.ok
      ? {
          known: true,
          registered: gods.hasGateSteps,
          workingBranch: gods.entry?.working_branch || null
        }
      : { known: false };

  // GitHub Actions workflows: none expected. Read on the resolved working
  // branch, or on the default branch while it is missing. Each file is
  // classified and planned (remove, blocked, excepted, manual). Never fixable
  // here: removing them is `vulcan nurse`'s reviewed PR. An excepted file is
  // advisory, not drift.
  let workflows;
  if (branches.ok && branches.hasDefaultBranch) {
    const ref = workingBranch ?? undefined;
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
  // the working branch, and branch protection on main and the working branch. The files are
  // added by `vulcan nurse`'s PR, so only protection is fixable here.
  const ref = workingBranch ?? 'main';
  const probe = repoFileProbe(run, slug, ref);
  if (branches.ok && branches.hasDefaultBranch) {
    findings.push(
      ...auditLocalVerify(run, { slug, ref, probe, branches: ['main', workingBranch ?? 'dev'] })
    );
  }

  // The rule file and the UAT checklist (PANT-4474), on the working branch.
  if (workingBranch) {
    findings.push(...checkRulesAndChecklist({ probe, settings, known }));
  }

  // The product standard (vulcan#71): UI, runs alone, download, links
  // optional, as declared in .pHive/project-profile.yaml. Reported for every
  // repo, never drift: it is the product's state, not a provisioning step.
  const productStandard =
    branches.ok && branches.hasDefaultBranch
      ? probeProductStandard(run, { slug, ref: workingBranch ?? '' })
      : undefined;

  // Local names (vulcan#134, ln-05): fixed default port, no name, and (with
  // localCheck, on this computer only) not on the list of running apps.
  // Advisory, in its own section, like the product standard.
  const localNames = productStandard
    ? {
        localNames: checkLocalNames({
          profile: parseProfile(probe.read(PROFILE_REL_PATH)),
          standard: productStandard,
          probe,
          repo,
          local: localCheck,
          run,
          dir: localNamesDir
        })
      }
    : {};

  // The test policy (PANT-4224): suite map, smoke suite, worker limit,
  // release window, and gate steps that run the full suite on the working
  // branch. Advisory, in its own report section, until the owner sets
  // enforce: blocking; then its findings are drift like any other.
  const testPolicy = workingBranch
    ? checkRepoTestPolicy(run, slug, {
        probe,
        settings,
        workingBranch,
        gateSteps: gods?.ok && gods.hasGateSteps ? gods.gateSteps : null
      })
    : undefined;
  if (testPolicy?.enforce === 'blocking') findings.push(...testPolicy.findings);
  const reports = { ...(testPolicy ? { testPolicy } : {}), updateRegistry: updateRegistry(gods) };

  // The Pantheon merge gate: the repo's gods.yaml entry in pantheon-v2 (the
  // tenant registry seed) carries non-empty gate_steps.
  if (!pantheonHome) {
    return {
      slug,
      findings,
      workingBranch,
      workflows,
      ...ov,
      gateCheck: 'skipped: pass --pantheon-home (or set VULCAN_PANTHEON_HOME) to check gate_steps',
      promotionCheck:
        'skipped: the promotion policy is read from pantheon.gods.yaml; pass --pantheon-home',
      ...reports,
      ...(productStandard ? { productStandard } : {}),
      ...localNames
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
    findings.push(...checkBoardConnection(run, slug, env));
    return {
      slug,
      findings,
      workingBranch,
      workflows,
      ...ov,
      gate,
      gateCheck: 'checked',
      promotionCheck: 'skipped: registry unreadable',
      ...reports,
      ...localNames
    };
  } else if (!gods.hasEntry) {
    // PANT-3793: a repo Multica knows but no pantheon-v2 registry lists gets
    // its own finding, naming the two files it can be registered in.
    const inMultica = usesMultica(settings) && listedInMulticaRepos(run, slug);
    findings.push(
      inMultica
        ? {
            check: 'gate-steps',
            expected: 'registered',
            actual: 'registered in Multica only',
            fixable: false,
            detail:
              `register it in pantheon-v2 ${gods.baseBranch}: as a god in pantheon.gods.yaml ` +
              '(`vulcan import --pantheon-home <path>`), or as a client repo under its tenant in ' +
              'pantheon.client-repos.yaml, with its gate_steps'
          }
        : {
            check: 'gate-steps',
            expected: 'registered',
            actual: 'not in pantheon-v2 gods.yaml or client-repos.yaml',
            fixable: false,
            detail: `run \`vulcan import --pantheon-home <path>\` to register the repo with its gate steps (read pantheon-v2 ${gods.baseBranch})`
          }
    );
  } else if (!gods.hasGateSteps) {
    // Only a gods: entry is patched by register-gate-steps, and never on main.
    const refusal = registrationBaseRefusal(gods, 'register-gate-steps');
    const fixable = gods.registeredIn === 'gods' && !refusal;
    findings.push({
      check: 'gate-steps',
      expected: 'registered',
      actual: 'missing',
      fixable,
      ...(fixable
        ? { step: 'register-gate-steps' }
        : {
            detail:
              refusal ||
              `add gate_steps to its entry in pantheon-v2 ${registrationWhere(gods)} in a pantheon-v2 PR`
          })
    });
  } else {
    // S-8: registered gate_steps cannot lower a required merge gate.
    const lowered = legacyGateStepsLower(settings, gods.gateSteps);
    if (lowered) {
      findings.push({
        check: 'gate-steps',
        expected: 'runs scripts/verify',
        actual: 'lowered',
        fixable: false,
        detail: `${lowered}; fix the entry in pantheon-v2 ${registrationWhere(gods)}`
      });
    }
  }

  // Promotion (PANT-3801): working branch -> main, policy from the registry.
  // The resolved branch fills in the remedy when the registry has none.
  const promoPolicy = promotionPolicy(gods);
  const promo = checkPromotion(run, slug, promoPolicy, {
    now,
    thresholds: promotionThresholds,
    resolvedBranch: workingBranch
  });
  // A registered working_branch missing on the remote is already the
  // working-branch-remote finding; don't report it twice.
  const remoteMissing = findings.some((f) => f.check === 'working-branch-remote');
  findings.push(
    ...promo.findings.filter(
      (f) =>
        !(remoteMissing && f.check === 'promotion-coverage' && f.actual === 'missing on GitHub')
    )
  );
  findings.push(...checkBoardConnection(run, slug, env));
  return {
    slug,
    findings,
    workingBranch,
    workflows,
    ...ov,
    gate,
    gateCheck: 'checked',
    promotionCheck: 'checked',
    promotion: { policy: promoPolicy, ...promo.state },
    ...reports,
    ...(productStandard ? { productStandard } : {}),
    ...localNames
  };
}

/**
 * The rule file and the UAT checklist (PANT-4474): a rule file that is
 * missing, or that Vulcan wrote earlier and is older than today's text, and a
 * missing `docs/uat-checklist.md`. Both are added by the ways-of-working PR
 * (`vulcan baseline --apply` / `vulcan nurse`), so neither is fixable here. A
 * rule file the repo wrote itself is its own: an advisory, never drift.
 * `known` (a Set of sha256) replaces the known-outputs lookup in tests.
 */
export function checkRulesAndChecklist({ probe, settings, known }) {
  const findings = [];
  const remedy = 'run `vulcan baseline --apply` (or `vulcan nurse`) to open the PR';
  const { rulePath } = rulePaths(settings);
  const state = classifyRuleFile(probe.read(rulePath), renderRules(settings), { known });
  if (state === 'missing' || state === 'drifted') {
    findings.push({
      check: 'ways-of-working',
      expected: 'current',
      actual: state === 'drifted' ? 'older than the current rules' : 'missing',
      fixable: false,
      detail: `${rulePath}: ${remedy}`
    });
  } else if (state === 'repo_owned') {
    findings.push({
      check: 'ways-of-working',
      expected: 'current',
      actual: 'repo_owned',
      fixable: false,
      advisory: true,
      detail: `${rulePath} is the repo's own text; it is kept and never overwritten`
    });
  }
  if (wantsUatChecklist(settings)) {
    const tree = probe.tree();
    const present = tree.ok
      ? tree.files.has(UAT_CHECKLIST_PATH)
      : probe.read(UAT_CHECKLIST_PATH) !== null;
    if (!present) {
      findings.push({
        check: 'uat-checklist',
        expected: 'present',
        actual: 'missing',
        fixable: false,
        detail: `${UAT_CHECKLIST_PATH}: ${remedy}`
      });
    }
  }
  return findings;
}

/**
 * The repo's link to the board: the Pantheon `issues` webhook (compared with
 * PANTHEON_WEBHOOK_URL when it is set) and open issues that have no ticket.
 */
export function checkBoardConnection(run, slug, env = process.env) {
  const findings = [];
  const want = resolveWebhookUrl(env);
  const hook = probeIssuesWebhook(run, slug, { url: want.ok ? want.url : undefined });
  const expected = 'one Pantheon issues webhook, last delivery answered 2xx';
  if (!hook.ok) {
    findings.push({
      check: 'issues-webhook',
      expected,
      actual: 'probe failed',
      fixable: false,
      detail: hook.error
    });
  } else if (hook.state !== 'ok') {
    findings.push({
      check: 'issues-webhook',
      expected,
      actual: hook.state === 'missing' ? 'missing' : hook.problems,
      fixable: true,
      step: 'install-issues-webhook',
      ...(hook.state === 'missing'
        ? { detail: 'issues opened on this repo never become tickets' }
        : {})
    });
  }

  const issues = findUntrackedIssues(run, slug);
  if (!issues.ok) {
    findings.push({
      check: 'untracked-issues',
      expected: 'a ticket for every open issue',
      actual: 'probe failed',
      fixable: false,
      detail: issues.error
    });
  } else if (issues.untracked.length) {
    findings.push({
      check: 'untracked-issues',
      expected: 'a ticket for every open issue',
      actual: issues.untracked,
      fixable: true,
      step: 'import-open-issues',
      detail: `${issues.untracked.length} of ${issues.open} open issue(s) have no ticket`
    });
  }
  return findings;
}

// --fix order matters: the working branch must exist before gate steps can be
// read off it, and before it can be protected. The webhook goes in before the
// backfill so no issue opened in between is missed.
const FIX_ORDER = [
  'seed-dev-branch',
  'configure-branch-policy',
  'protect-branches',
  'register-gate-steps',
  'install-issues-webhook',
  'import-open-issues'
];

/** Drift that counts: advisory findings (not enforceable here) are reported only. */
export const blockingFindings = (findings) => findings.filter((f) => !f.advisory);

/**
 * vulcan maintain <owner/repo> [--fix] [--pantheon-home <path>]
 * [--gate-step <step>=<command>]. Returns
 * { slug, ok, findings, workingBranch, gateCheck, promotionCheck, promotion?,
 * productStandard?, localNames?, workflows?, gate?, fixes?, remaining? }:
 * `workflows` is { ref, items } (each workflow classified and planned, see
 * lib/workflows.mjs) for `vulcan nurse`;
 * `ok` is true when no drift is left (after fixing, if `fix`); the product
 * standard and the local-names check (lib/local-names-check.mjs; `localCheck`
 * adds the not-on-the-list check on this computer) are reported but do not
 * change `ok`. `workingBranch` is the
 * resolved working branch, or null when it is missing or unreadable. Never
 * mutates without `fix`. `env`, `runHttp` and `sleep` are injectable for the
 * webhook fixes.
 */
export async function maintain(
  slugInput,
  {
    run = defaultRun,
    runHttp,
    updateRequest,
    updateStatus,
    sleep,
    env = process.env,
    fix = false,
    pantheonHome,
    gateSteps,
    promotionThresholds,
    now,
    settings,
    localCheck,
    localNamesDir
  } = {}
) {
  const { slug, repo } = parseSlug(slugInput);
  const probe = () =>
    checkDrift(slug, {
      run,
      pantheonHome,
      env,
      promotionThresholds,
      now,
      settings,
      localCheck,
      localNamesDir
    });
  // Audit once, on the final working branch (a repair can seed it).
  const updates = (report) =>
    report.workingBranch
      ? checkUpdates({
          slug,
          run,
          probe: repoFileProbe(run, slug, report.workingBranch),
          registry: report.updateRegistry,
          request: updateRequest,
          status: updateStatus
        })
      : { state: 'unknown', checks: [] };
  const first = probe();
  const base = {
    slug,
    findings: first.findings,
    workingBranch: first.workingBranch ?? null,
    gateCheck: first.gateCheck,
    promotionCheck: first.promotionCheck,
    ...(first.promotion ? { promotion: first.promotion } : {}),
    ...(first.productStandard ? { productStandard: first.productStandard } : {}),
    ...(first.localNames ? { localNames: first.localNames } : {}),
    ...(first.testPolicy ? { testPolicy: first.testPolicy } : {}),
    workflows: first.workflows,
    gate: first.gate,
    // vs-08: the override this repo's settings came from (S-40 provenance)
    // and any override file seen, refused or not (fleet's override hash, S-7).
    ...(first.override ? { override: first.override } : {}),
    ...(first.overrideSeen ? { overrideSeen: first.overrideSeen } : {})
  };
  // Fixes use this repo's settings. No fix step writes .vulcan/settings.yaml
  // or anything an override chose: the override is the repo's (vs-08).
  const repoSettings = first.settings ?? settings;
  if (!fix || blockingFindings(first.findings).length === 0) {
    return {
      ok: blockingFindings(first.findings).length === 0,
      ...base,
      update: await updates(first)
    };
  }

  const drifted = new Set(first.findings.filter((f) => f.fixable).map((f) => f.step));
  const url = sshUrl(slug);
  const fixes = [];
  for (const step of FIX_ORDER) {
    if (!drifted.has(step)) continue;
    let r;
    if (step === 'seed-dev-branch') r = seedDevBranch(run, { url, repo });
    else if (step === 'configure-branch-policy') {
      r = applyBranchPolicy(run, slug, { policy: desiredBranchPolicy(repoSettings) });
    } else if (step === 'protect-branches') {
      const results = first.findings
        .filter((f) => f.step === 'protect-branches')
        .map((f) => applyBranchProtection(run, slug, f.check.replace(/^branch-protection\./, '')));
      r = { ok: results.every((x) => x.ok), detail: results.map((x) => x.detail).join('; ') };
    } else if (step === 'install-issues-webhook') {
      r = await installIssuesWebhook(run, slug, { env, sleep });
    } else if (step === 'import-open-issues') {
      r = await importOpenIssues(slug, { env, run, runHttp });
    } else {
      // A seeded working branch is dev.
      const ref = first.workingBranch ?? 'dev';
      const gate = resolveGateSteps(run, slug, { declared: gateSteps, ref });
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
    update: await updates(again),
    workingBranch: again.workingBranch ?? null,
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
  if (rep.update) {
    out.push('updates: ' + updateSummary(rep.update));
    for (const c of rep.update.checks) {
      if (c.state === 'fail') out.push(line(c) + (c.step ? ' via ' + c.step : ''));
    }
  }
  if (rep.productStandard) out.push(formatProductStandard(rep.productStandard));
  if (rep.localNames) out.push(...formatLocalNames(rep.localNames));
  if (rep.testPolicy) {
    out.push(...formatTestPolicy(rep.testPolicy, { indent: '' }));
    if (rep.testPolicy.treeError)
      out.push(`  suite map: not proposed (tree unreadable: ${rep.testPolicy.treeError})`);
  }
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
