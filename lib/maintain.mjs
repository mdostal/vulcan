// maintain(): the BuilderContract's re-check-and-repair half. A one-shot run
// (an event can trigger it; there is no daemon) that compares an already
// provisioned repo against what provisioning applies and reports each drifted
// item. With `fix`, it reapplies only the provisioning steps behind the
// fixable drift, then probes again.
//
// It reuses provisioning's own probes and executors from lib/provision.mjs;
// none of them is copied here. Unlike probeState(), it reads live GitHub state
// only: the meta-manifest's recorded 'done' items are a provisioning fallback
// and would hide exactly the drift this command exists to find.
import fs from 'node:fs';
import path from 'node:path';
import { run as defaultRun } from './exec.mjs';
import {
  CANONICAL_WORKFLOWS_DIR,
  CI_SCAFFOLD_BASE_BRANCH,
  CI_SCAFFOLD_FILES,
  DESIRED_BRANCH_POLICY,
  applyBranchPolicy,
  parseSlug,
  probeBranchPolicy,
  probeBranches,
  scaffoldCiWorkflows,
  seedDevBranch,
  sshUrl
} from './provision.mjs';

const errText = (r) => (r.stderr || r.stdout || '').trim().slice(0, 300);
const normalizeEol = (s) => s.replace(/\r\n/g, '\n');

/**
 * Read one workflow file off the target repo's working branch through the
 * contents API. Returns { state: 'present', text } | { state: 'missing' } |
 * { state: 'error', error }.
 */
function readRemoteWorkflow(run, slug, name, ref) {
  const r = run('gh', [
    'api',
    `repos/${slug}/contents/.github/workflows/${name}?ref=${ref}`,
    '--jq',
    '.content'
  ]);
  if (r.code !== 0) {
    const err = errText(r);
    return /\b404\b|not found/i.test(err) ? { state: 'missing' } : { state: 'error', error: err };
  }
  try {
    return {
      state: 'present',
      text: Buffer.from(r.stdout.replace(/\s/g, ''), 'base64').toString('utf8')
    };
  } catch (e) {
    return { state: 'error', error: String(e.message) };
  }
}

/**
 * Probe every maintained item and return one finding per drifted item:
 * { check, expected, actual, fixable, step?, detail? }. `step` names the
 * provisioning step --fix reapplies for it.
 */
export function checkDrift(
  slugInput,
  { run = defaultRun, canonicalDir = CANONICAL_WORKFLOWS_DIR } = {}
) {
  const { slug } = parseSlug(slugInput);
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

  // CI scaffold: each canonical workflow on the working branch, present and
  // identical. A missing dev branch means every workflow is missing there too;
  // --fix seeds dev before it scaffolds.
  const devMissing = branches.ok && branches.hasDefaultBranch && !branches.hasDevBranch;
  for (const name of CI_SCAFFOLD_FILES) {
    const check = `ci-workflow:${name}`;
    const where = `${CI_SCAFFOLD_BASE_BRANCH}:.github/workflows/${name}`;
    if (!branches.ok || !branches.hasDefaultBranch) continue;
    if (devMissing) {
      findings.push({
        check,
        expected: `present at ${where}`,
        actual: `missing (no ${CI_SCAFFOLD_BASE_BRANCH} branch)`,
        fixable: true,
        step: 'scaffold-ci-workflows'
      });
      continue;
    }
    const remote = readRemoteWorkflow(run, slug, name, CI_SCAFFOLD_BASE_BRANCH);
    if (remote.state === 'missing') {
      findings.push({
        check,
        expected: `present at ${where}`,
        actual: 'missing',
        fixable: true,
        step: 'scaffold-ci-workflows'
      });
    } else if (remote.state === 'error') {
      findings.push({
        check,
        expected: `present at ${where}`,
        actual: 'probe failed',
        fixable: false,
        detail: remote.error
      });
    } else {
      const canonical = fs.readFileSync(path.join(canonicalDir, name), 'utf8');
      if (normalizeEol(remote.text) !== normalizeEol(canonical)) {
        // The scaffold step only ever adds missing files, so --fix leaves a
        // modified workflow alone: a repo may have customized it on purpose.
        findings.push({
          check,
          expected: 'identical to Vulcan canonical workflow',
          actual: 'modified',
          fixable: false,
          detail: `differs from vulcan/.github/workflows/${name}; review and reconcile by hand`
        });
      }
    }
  }

  return { slug, findings };
}

// --fix order matters: dev must exist before the scaffold PR can target it.
const FIX_ORDER = ['seed-dev-branch', 'configure-branch-policy', 'scaffold-ci-workflows'];

/**
 * vulcan maintain <owner/repo> [--fix]. Returns
 * { slug, ok, findings, fixes?, remaining? }: `ok` is true when no drift is
 * left (after fixing, if `fix`). Never mutates without `fix`.
 */
export function maintain(slugInput, { run = defaultRun, fix = false, canonicalDir } = {}) {
  const { slug, repo } = parseSlug(slugInput);
  const first = checkDrift(slug, { run, canonicalDir });
  if (!fix || first.findings.length === 0) {
    return { slug, ok: first.findings.length === 0, findings: first.findings };
  }

  const drifted = new Set(first.findings.filter((f) => f.fixable).map((f) => f.step));
  const url = sshUrl(slug);
  const fixes = [];
  for (const step of FIX_ORDER) {
    if (!drifted.has(step)) continue;
    let r;
    if (step === 'seed-dev-branch') r = seedDevBranch(run, { url, repo });
    else if (step === 'configure-branch-policy') r = applyBranchPolicy(run, slug);
    else r = scaffoldCiWorkflows(run, { slug, url, repo });
    fixes.push({ step, ok: r.ok, detail: r.detail, ...(r.prUrl ? { prUrl: r.prUrl } : {}) });
  }

  // Probe again: a scaffolded workflow stays drift until its PR is merged.
  const remaining = checkDrift(slug, { run, canonicalDir }).findings;
  return { slug, ok: remaining.length === 0, findings: first.findings, fixes, remaining };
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
