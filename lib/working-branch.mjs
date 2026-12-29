// The one working-branch resolver `maintain`, `nurse`, `provision` and the
// ways-of-working wiring share (PANT-3792). The registry's `working_branch`
// (the repo's pantheon-v2 gods.yaml entry) is tried first, then the
// conventional names, each probed by name through the branches API.
//
// Never read a branch's existence off `gh api repos/<slug>/branches`: that
// returns one page (30 branches), so a repo with more branches looked like it
// had no `dev` and `maintain --fix` would push main over it.
import { run as defaultRun } from './exec.mjs';
import { resolveRepoOverride, shippedSettings } from './settings.mjs';

/** Conventional working-branch names, in the order they are probed. */
export const WORKING_BRANCH_CANDIDATES = ['dev', 'development', 'develop'];

const errText = (r) => (r.stderr || r.stdout || '').trim().slice(0, 300);

/**
 * Probe one branch by name: `{ state: 'present' }`, `{ state: 'absent' }` on a
 * 404, or `{ state: 'error', error }` when the call itself failed.
 */
export function probeBranch(run, slug, name) {
  const r = run('gh', [
    'api',
    `repos/${slug}/branches/${encodeURIComponent(name)}`,
    '--jq',
    '.name'
  ]);
  if (r.code === 0) {
    return (r.stdout || '').trim() === name
      ? { state: 'present' }
      : { state: 'error', error: `unexpected branches/${name} payload` };
  }
  const err = errText(r);
  if (/\b404\b|not found/i.test(err)) return { state: 'absent' };
  return { state: 'error', error: err || `gh api branches/${name} failed` };
}

/**
 * Resolve `slug`'s working branch: `registered` (the registry's
 * `working_branch`) first, then WORKING_BRANCH_CANDIDATES. Returns
 *   { ok: true, exists: true, branch, source: 'registry' | 'probe', registered }
 *   { ok: true, exists: false, branch, source: 'registry' | 'default', registered }
 *     (no candidate exists; `branch` is the one the repo should have)
 *   { ok: false, error }  (a probe failed, so "missing" can't be claimed)
 */
export function probeWorkingBranch(run = defaultRun, slug, { registered = null } = {}) {
  const candidates = [];
  for (const name of [registered, ...WORKING_BRANCH_CANDIDATES]) {
    if (name && !candidates.includes(name)) candidates.push(name);
  }
  for (const branch of candidates) {
    const p = probeBranch(run, slug, branch);
    if (p.state === 'present') {
      return {
        ok: true,
        exists: true,
        branch,
        source: branch === registered ? 'registry' : 'probe',
        registered: registered || null
      };
    }
    if (p.state === 'error') return { ok: false, error: `branches/${branch}: ${p.error}` };
  }
  return {
    ok: true,
    exists: false,
    branch: registered || 'dev',
    source: registered ? 'registry' : 'default',
    registered: registered || null
  };
}

/**
 * Read `.vulcan/settings.yaml` off `slug`'s merged working branch through the
 * GitHub API (S-3): the branch head is pinned to a commit first, then the file
 * is read at that commit, so the recorded `commit_sha` is the one read. Never
 * a working tree, a PR branch or a branch Vulcan pushed. Returns
 *   { state: 'present', text, ref: 'origin/<branch>', commit_sha }
 *   { state: 'absent', ref, commit_sha }   (no override at that commit)
 *   { state: 'error', ref, error }          (a call failed)
 */
export function readWorkingBranchOverride(run = defaultRun, slug, branch) {
  const ref = `origin/${branch}`;
  const head = run('gh', [
    'api',
    `repos/${slug}/commits/${encodeURIComponent(branch)}`,
    '--jq',
    '.sha'
  ]);
  const sha = (head.stdout || '').trim();
  if (head.code !== 0 || !/^[0-9a-f]{40}$/.test(sha)) {
    return { state: 'error', ref, error: `commits/${branch}: ${errText(head) || 'no commit sha'}` };
  }
  const r = run('gh', [
    'api',
    `repos/${slug}/contents/.vulcan/settings.yaml?ref=${sha}`,
    '--jq',
    '.content'
  ]);
  if (r.code !== 0) {
    const err = errText(r);
    if (/\b404\b|not found/i.test(err)) return { state: 'absent', ref, commit_sha: sha };
    return {
      state: 'error',
      ref,
      error: `contents/.vulcan/settings.yaml: ${err || 'read failed'}`
    };
  }
  const text = Buffer.from((r.stdout || '').replace(/\s+/g, ''), 'base64').toString('utf8');
  return { state: 'present', text, ref, commit_sha: sha };
}

/**
 * `vulcan settings differences` (vs-08): for each `{ slug, workingBranch? }`
 * entry, its merged override's rows against the owner settings `loaded`.
 * `ok` is false when a repo couldn't be read or holds a blocking finding
 * (a deviation or a refused file). Shape is formatDifferences()' input, plus
 * `totals` (differenceTotals()). `ruleFile(slug, branch, settings)`, when
 * given, adds `rule_file` ({path, state}) per read repo: the dashboard passes
 * ways-of-working's ruleFileState() so a repo-owned rule file shows up.
 */
export function settingsDifferences(run = defaultRun, entries, loaded = shippedSettings(), { ruleFile } = {}) {
  const repos = [];
  for (const entry of entries) {
    const wb = probeWorkingBranch(run, entry.slug, { registered: entry.workingBranch || null });
    if (!wb.ok || !wb.exists) {
      repos.push({
        slug: entry.slug,
        error: wb.ok ? `no working branch (${wb.branch})` : wb.error,
        rows: []
      });
      continue;
    }
    const read = readWorkingBranchOverride(run, entry.slug, wb.branch);
    if (read.state === 'error') {
      repos.push({ slug: entry.slug, ref: read.ref, error: read.error, rows: [] });
      continue;
    }
    const res = resolveRepoOverride(loaded, read, { repo: entry.slug });
    const rule = ruleFile ? ruleFile(entry.slug, wb.branch, res.settings) : null;
    repos.push({
      slug: entry.slug,
      ref: read.ref,
      commit_sha: read.commit_sha,
      rows: res.rows,
      findings: res.findings,
      ...(rule ? { rule_file: rule } : {}),
      choices: res.choices
    });
  }
  const blocking = repos.some((r) => r.error || (r.findings || []).some((f) => !f.advisory));
  return { ok: !blocking, repos, totals: differenceTotals(repos) };
}

/**
 * The differences header's numbers: repos checked, read but differing (an
 * override row that isn't the owner's, a refused file, or a rule file the repo
 * wrote itself), those of them that block, and repos that couldn't be read.
 */
export function differenceTotals(repos) {
  const read = repos.filter((r) => !r.error);
  const differ = read.filter(
    (r) =>
      (r.rows || []).some((row) => !String(row.status).startsWith('same as owner')) ||
      (r.rule_file && r.rule_file.state === 'repo_owned')
  );
  return {
    checked: repos.length,
    follow: read.length - differ.length,
    differ: differ.length,
    block: differ.filter((r) => (r.findings || []).some((f) => !f.advisory)).length,
    unread: repos.length - read.length
  };
}

/**
 * The settings Vulcan uses for `slug`: the owner settings `loaded` with the
 * override on its merged `branch` applied (resolveRepoOverride() in
 * lib/settings.mjs). The returned `settings` carries `forRepo: slug`, so a
 * caller handed already-resolved settings doesn't read the override again.
 */
export function resolveRepoSettings(run = defaultRun, slug, branch, loaded = shippedSettings()) {
  if (loaded && loaded.forRepo === slug) {
    return {
      settings: loaded,
      override: loaded.repoOverride ?? null,
      seen: null,
      deviations: [],
      findings: [],
      rows: []
    };
  }
  const read = readWorkingBranchOverride(run, slug, branch);
  const res = resolveRepoOverride(loaded, read, { repo: slug });
  return { ...res, settings: { ...res.settings, forRepo: slug, repoOverride: res.override } };
}
