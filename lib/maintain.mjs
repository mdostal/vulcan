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
// checked here is the repo's registered gate steps, and a `.github/workflows`
// directory is itself drift, to be removed.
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

const errText = (r) => (r.stderr || r.stdout || '').trim().slice(0, 300);

/**
 * List `.github/workflows` on `ref` (the repo's default branch when `ref` is
 * undefined) through the contents API. Returns { state: 'absent' } |
 * { state: 'present', files } | { state: 'error', error }.
 */
export function probeWorkflowsDir(run, slug, ref) {
  const r = run('gh', [
    'api',
    `repos/${slug}/contents/.github/workflows${ref ? `?ref=${ref}` : ''}`,
    '--jq',
    '.[].name'
  ]);
  if (r.code !== 0) {
    const err = errText(r);
    return /\b404\b|not found/i.test(err) ? { state: 'absent' } : { state: 'error', error: err };
  }
  const files = r.stdout
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  return files.length ? { state: 'present', files } : { state: 'absent' };
}

/**
 * Probe every maintained item and return one finding per drifted item:
 * { check, expected, actual, fixable, step?, detail? }. `step` names the
 * provisioning step --fix reapplies for it. `pantheonHome` turns on the gate
 * check (pantheon-v2 is its sibling checkout); without it the gate is not
 * checked and `gateCheck` says so.
 */
export function checkDrift(slugInput, { run = defaultRun, pantheonHome } = {}) {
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
  const registered = gods?.ok ? gods.entry?.working_branch || null : null;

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
      check: 'working-branch',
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

  // GitHub Actions workflows: none expected. Read on the working branch, or
  // on the default branch while it is missing. Never fixable here: removing
  // them is a reviewed PR, and Vulcan writes nothing under .github/workflows.
  if (branches.ok && branches.hasDefaultBranch) {
    const ref = workingBranch ?? undefined;
    const where = `${ref ?? 'default branch'}:.github/workflows`;
    const wf = probeWorkflowsDir(run, slug, ref);
    if (wf.state === 'present') {
      findings.push({
        check: 'github-workflows',
        expected: 'absent',
        actual: wf.files,
        fixable: false,
        detail:
          `remove ${where} in a PR: GitHub Actions is not used, the merge gate is ` +
          "the repo's Pantheon gate_steps"
      });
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

  // The Pantheon merge gate: the repo's gods.yaml entry in pantheon-v2 (the
  // tenant registry seed) carries non-empty gate_steps.
  if (!pantheonHome) {
    return {
      slug,
      findings,
      workingBranch,
      gateCheck: 'skipped: pass --pantheon-home (or set VULCAN_PANTHEON_HOME) to check gate_steps'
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
  return { slug, findings, workingBranch, gateCheck: 'checked' };
}

// --fix order matters: the working branch must exist before gate steps can be
// read off it.
const FIX_ORDER = ['seed-dev-branch', 'configure-branch-policy', 'register-gate-steps'];

/**
 * vulcan maintain <owner/repo> [--fix] [--pantheon-home <path>]
 * [--gate-step <step>=<command>]. Returns
 * { slug, ok, findings, workingBranch, gateCheck, fixes?, remaining? }: `ok`
 * is true when no drift is left (after fixing, if `fix`). `workingBranch` is
 * the resolved working branch, or null when it is missing or unreadable.
 * Never mutates without `fix`.
 */
export function maintain(
  slugInput,
  { run = defaultRun, fix = false, pantheonHome, gateSteps } = {}
) {
  const { slug, repo } = parseSlug(slugInput);
  const first = checkDrift(slug, { run, pantheonHome });
  if (!fix || first.findings.length === 0) {
    return {
      slug,
      ok: first.findings.length === 0,
      findings: first.findings,
      workingBranch: first.workingBranch ?? null,
      gateCheck: first.gateCheck
    };
  }

  const drifted = new Set(first.findings.filter((f) => f.fixable).map((f) => f.step));
  const url = sshUrl(slug);
  const fixes = [];
  for (const step of FIX_ORDER) {
    if (!drifted.has(step)) continue;
    let r;
    if (step === 'seed-dev-branch') r = seedDevBranch(run, { url, repo });
    else if (step === 'configure-branch-policy') r = applyBranchPolicy(run, slug);
    else {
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
  const again = checkDrift(slug, { run, pantheonHome });
  return {
    slug,
    ok: again.findings.length === 0,
    findings: first.findings,
    workingBranch: again.workingBranch ?? null,
    gateCheck: first.gateCheck,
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
    (f.detail ? ` (${f.detail})` : '');
  const out = [];
  if (rep.findings.length === 0) out.push(`${rep.slug}: no drift`);
  else out.push(`${rep.slug}: ${rep.findings.length} drifted item(s)`, ...rep.findings.map(line));
  if (rep.gateCheck && rep.gateCheck !== 'checked') out.push(`gate: ${rep.gateCheck}`);
  if (rep.fixes) {
    out.push(
      'fixes:',
      ...rep.fixes.map((x) => `  - ${x.step}: ${x.ok ? 'ok' : 'FAILED'} (${x.detail})`)
    );
    if (rep.remaining.length === 0) out.push('no drift remaining');
    else out.push(`still drifted: ${rep.remaining.length}`, ...rep.remaining.map(line));
  }
  return out.join('\n');
}
