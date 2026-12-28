// The one working-branch resolver `maintain`, `nurse`, `provision` and the
// ways-of-working wiring share (PANT-3792). The registry's `working_branch`
// (the repo's pantheon-v2 gods.yaml entry) is tried first, then the
// conventional names, each probed by name through the branches API.
//
// Never read a branch's existence off `gh api repos/<slug>/branches`: that
// returns one page (30 branches), so a repo with more branches looked like it
// had no `dev` and `maintain --fix` would push main over it.
import { run as defaultRun } from './exec.mjs';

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
