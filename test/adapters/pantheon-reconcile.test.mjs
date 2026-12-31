// test/adapters/pantheon-reconcile.test.mjs — node:test coverage for
// runReconcile(), the standalone Pantheon reconcile wrapper. Same
// injected-fake style as pantheon.test.mjs/multica.test.mjs: no real
// pantheon-v2 checkout, no real workspaces.yaml, no real GitHub calls.
// runReconcile() itself is exercised with a plain fixture `workspaces`
// array and a fake `dispatch` -- no filesystem I/O at all (the real file
// read only happens in this module's own CLI entrypoint guard, which this
// suite never triggers by importing the module).
import test from 'node:test';
import assert from 'node:assert/strict';

import { runReconcile } from '../../lib/adapters/pantheon-reconcile.mjs';
import { dispatch as pantheonDispatch } from '../../lib/adapters/pantheon.mjs';
import { AdapterError, INTERNAL_ERROR } from '../../lib/adapters/base.mjs';

/** A fake syncProject-only dispatch: `registered` is the set of repoSlugs
 * already "registered" (alreadyExists:true, no work to do); `failing` is
 * the set that should throw a real AdapterError when synced; everything
 * else is treated as a fresh registration (alreadyExists:false, ok:true). */
function makeFakeDispatch({ registered = new Set(), failing = new Set() } = {}) {
  const calls = [];
  const dispatch = async (req) => {
    calls.push(req);
    assert.equal(req.method, 'syncProject');
    const { repoSlug } = req.params;
    if (failing.has(repoSlug)) {
      throw new AdapterError(INTERNAL_ERROR, `pantheon adapter: simulated failure for ${repoSlug}`);
    }
    if (registered.has(repoSlug)) {
      return { ok: true, alreadyExists: true };
    }
    return { ok: true, alreadyExists: false, prUrl: `https://github.com/mdostal/pantheon-v2/pull/${repoSlug}` };
  };
  return { dispatch, calls };
}

test('runReconcile: only missing projects trigger a real syncProject call -- already-synced ones are skipped (idempotent, matches syncProject\'s own alreadyExists:true short-circuit)', async () => {
  const { dispatch, calls } = makeFakeDispatch({ registered: new Set(['mdostal/already-synced']) });

  const { summary } = await runReconcile({
    workspaces: [
      { id: 'ws-1', projects: ['mdostal/already-synced', 'mdostal/missing-repo'] }
    ],
    pantheonHome: '/fake/pantheon-home',
    dispatch
  });

  // Both projects are ATTEMPTED (syncProject is itself the idempotent
  // check-then-register operation -- see pantheon.mjs), but the
  // already-synced one comes back alreadyExists:true with no registration
  // work performed underneath it.
  assert.equal(calls.length, 2);
  assert.deepEqual(
    calls.map((c) => c.params.repoSlug).sort(),
    ['mdostal/already-synced', 'mdostal/missing-repo'].sort()
  );

  const already = summary.find((s) => s.repoSlug === 'mdostal/already-synced');
  const missing = summary.find((s) => s.repoSlug === 'mdostal/missing-repo');
  assert.equal(already.ok, true);
  assert.equal(already.result.alreadyExists, true);
  assert.equal(missing.ok, true);
  assert.equal(missing.result.alreadyExists, false);
});

test('runReconcile: one project\'s failure does not block the others from being attempted (mirrors god-project-reconciler.ts\'s per-item continue-past-failure)', async () => {
  const { dispatch, calls } = makeFakeDispatch({ failing: new Set(['mdostal/will-fail']) });

  const { summary } = await runReconcile({
    workspaces: [
      { id: 'ws-1', projects: ['mdostal/repo-a', 'mdostal/will-fail', 'mdostal/repo-b'] }
    ],
    pantheonHome: '/fake/pantheon-home',
    dispatch
  });

  // All three were attempted despite the middle one failing.
  assert.equal(calls.length, 3);

  const a = summary.find((s) => s.repoSlug === 'mdostal/repo-a');
  const failed = summary.find((s) => s.repoSlug === 'mdostal/will-fail');
  const b = summary.find((s) => s.repoSlug === 'mdostal/repo-b');

  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(failed.ok, false);
  assert.match(failed.error, /simulated failure for mdostal\/will-fail/);
});

test('runReconcile: 2-workspace fixture with mixed already-synced/missing/failing projects -- correct per-project ok/error summary, exits cleanly with partial failures', async () => {
  const { dispatch } = makeFakeDispatch({
    registered: new Set(['mdostal/synced-1']),
    failing: new Set(['mdostal/broken-1'])
  });

  const { summary } = await runReconcile({
    workspaces: [
      { id: 'ws-1', projects: ['mdostal/synced-1', 'mdostal/missing-1'] },
      { id: 'ws-2', projects: ['mdostal/broken-1', 'mdostal/missing-2'] }
    ],
    pantheonHome: '/fake/pantheon-home',
    dispatch
  });

  assert.equal(summary.length, 4);
  const byRepo = Object.fromEntries(summary.map((s) => [s.repoSlug, s]));

  assert.equal(byRepo['mdostal/synced-1'].ok, true);
  assert.equal(byRepo['mdostal/synced-1'].result.alreadyExists, true);
  assert.equal(byRepo['mdostal/synced-1'].workspaceId, 'ws-1');

  assert.equal(byRepo['mdostal/missing-1'].ok, true);
  assert.equal(byRepo['mdostal/missing-1'].result.alreadyExists, false);
  assert.equal(byRepo['mdostal/missing-1'].workspaceId, 'ws-1');

  assert.equal(byRepo['mdostal/broken-1'].ok, false);
  assert.ok(byRepo['mdostal/broken-1'].error);
  assert.equal(byRepo['mdostal/broken-1'].workspaceId, 'ws-2');

  assert.equal(byRepo['mdostal/missing-2'].ok, true);
  assert.equal(byRepo['mdostal/missing-2'].workspaceId, 'ws-2');

  // The one failure is reported in the summary, not thrown -- runReconcile
  // itself always resolves.
  const failures = summary.filter((s) => !s.ok);
  assert.equal(failures.length, 1);
});

test('runReconcile: empty/absent projects lists are tolerated (no dispatch calls, empty summary)', async () => {
  const { dispatch, calls } = makeFakeDispatch();

  const { summary } = await runReconcile({
    workspaces: [{ id: 'ws-1' }, { id: 'ws-2', projects: [] }],
    pantheonHome: '/fake/pantheon-home',
    dispatch
  });

  assert.equal(calls.length, 0);
  assert.deepEqual(summary, []);
});

// --- core acceptance criterion: direct-call vs reconcile-triggered
// syncProject produce IDENTICAL results for the same input -----------------

test('direct dispatch({method:"syncProject"}) and runReconcile()-triggered syncProject produce IDENTICAL results for equivalent input -- no hidden state distinguishes the two call sites', async () => {
  // A single fake `run()` shared by both call paths so the underlying
  // "CLI" behavior is identical either way -- only the calling pattern
  // differs (direct dispatch() vs. via runReconcile()'s loop).
  const makeRun = () => {
    const calls = [];
    const run = (cmd, args = []) => {
      calls.push({ cmd, args });
      if (cmd === 'git' && args[0] === '-C') {
        // Missing pantheon-v2 checkout by construction (no real git repo in
        // this fixture) -- deliberately exercises checkGodsYamlRegistered's
        // own fast, filesystem-only "checkout not found" short-circuit,
        // which never even reaches this fake, so both paths hit IDENTICAL
        // AdapterError content deterministically without needing a real
        // git fixture here.
        throw new Error('must not be called -- checkout is missing, should short-circuit first');
      }
      return { code: 0, stdout: '', stderr: '' };
    };
    return { run, calls };
  };

  const pantheonHome = '/fake/nonexistent-pantheon-home-for-parity-test';
  const repoSlug = 'mdostal/parity-repo';

  // Path 1: direct request/response call, exactly as any other ABI
  // consumer would call it.
  const direct = makeRun();
  let directResult;
  let directError;
  try {
    directResult = await pantheonDispatch(
      { method: 'syncProject', params: { workspaceId: 'ws-parity', repoSlug, pantheonHome } },
      { run: direct.run }
    );
  } catch (e) {
    directError = e;
  }

  // Path 2: the SAME dispatch function, called via runReconcile()'s loop
  // for an equivalent single-workspace/single-project fixture.
  const viaReconcile = makeRun();
  const { summary } = await runReconcile({
    workspaces: [{ id: 'ws-parity', projects: [repoSlug] }],
    pantheonHome,
    run: viaReconcile.run,
    dispatch: pantheonDispatch
  });
  const reconcileEntry = summary.find((s) => s.repoSlug === repoSlug);

  // Both paths must agree: syncProject throws the same AdapterError either
  // way (missing pantheon-v2 checkout), and runReconcile just reports that
  // same error in its summary rather than reinterpreting it.
  assert.ok(directError instanceof AdapterError, 'direct call must throw AdapterError for a missing checkout');
  assert.equal(directResult, undefined);
  assert.equal(reconcileEntry.ok, false);
  assert.equal(reconcileEntry.error, directError.message);
  assert.match(reconcileEntry.error, /pantheon-v2 checkout not found/);
  assert.ok(reconcileEntry.error.includes(pantheonHome));
});
