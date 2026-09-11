// Integration-level coverage for the side-effectful half of lib/provision.mjs
// (probeState / provision / verify). The existing unit suite (test/provision.test.mjs)
// only ever calls planProvision() with hand-built state objects — the executor that
// actually walks a plan and shells out was untested. Here every git/gh/multica call is
// intercepted by an injected fake `run` that records commands and mutates an in-memory
// "world" (repo created? default branch seeded? registered? etc). fs side effects that
// the source touches directly (local checkout dir, meta manifest file) are exercised
// against real temp directories — never the operator's actual code root or meta repo,
// and never the network.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { provision, probeState, verify } from '../lib/provision.mjs';

/**
 * A stateful fake for git/gh/multica. Every call is recorded (for sequence
 * assertions) and dispatched against a small in-memory "world" so later calls
 * (probeState, a second provision, verify) observe the effects of earlier ones —
 * the same way a real repo would evolve under real commands.
 */
function makeFakeRun(world) {
  const calls = [];
  const run = (cmd, args = [], opts = {}) => {
    calls.push({ cmd, args, opts });

    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return world.repoExists
        ? { code: 0, stdout: '{"name":"throwaway"}', stderr: '' }
        : { code: 1, stdout: '', stderr: 'HTTP 404: Not Found' };
    }
    if (cmd === 'gh' && args[0] === 'api' && String(args[1]).includes('/branches')) {
      const branches = [];
      if (world.hasDefaultBranch) branches.push({ name: 'main' });
      if (world.hasDevBranch) branches.push({ name: 'dev' });
      return { code: 0, stdout: JSON.stringify(branches), stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api' && args.includes('-X') && args.includes('PATCH')) {
      // configure-branch-policy's PATCH — flips the world's merge-button
      // settings to the desired convention, mirroring a real repos/:slug PATCH.
      world.hasBranchPolicy = true;
      return { code: 0, stdout: '', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api' && args[1] === `repos/${world.slug}`) {
      // probeState's plain GET of the same four merge-button fields.
      const matching = {
        allow_rebase_merge: false,
        allow_squash_merge: false,
        allow_merge_commit: true,
        delete_branch_on_merge: false
      };
      const notMatching = {
        allow_rebase_merge: true,
        allow_squash_merge: true,
        allow_merge_commit: true,
        delete_branch_on_merge: true
      };
      return {
        code: 0,
        stdout: JSON.stringify(world.hasBranchPolicy ? matching : notMatching),
        stderr: ''
      };
    }
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'create') {
      world.repoExists = true;
      return { code: 0, stdout: `https://github.com/${args[2]}\n`, stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'create') {
      return { code: 0, stdout: `https://github.com/${world.slug}/pull/42\n`, stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'close') {
      world.prClosed = true;
      return { code: 0, stdout: 'closed', stderr: '' };
    }
    if (cmd === 'multica' && args.includes('list')) {
      return { code: 0, stdout: JSON.stringify(world.multicaRepos), stderr: '' };
    }
    if (cmd === 'multica' && args.includes('add')) {
      world.multicaRepos.push(args[args.indexOf('add') + 1]);
      return { code: 0, stdout: 'added', stderr: '' };
    }
    if (cmd === 'git' && args[0] === 'clone') {
      // A real `git clone` would populate the destination; fake it by creating
      // just enough on disk (a .git dir) for the real fs.existsSync checks
      // downstream (hasLocalCheckout / verify's tmp checkout) to see a repo.
      const dest = args[args.length - 1];
      fs.mkdirSync(path.join(dest, '.git'), { recursive: true });
      return { code: 0, stdout: `Cloning into '${dest}'...\n`, stderr: '' };
    }
    if (cmd === 'git' && args.includes('push') && args.includes('main')) {
      world.hasDefaultBranch = true;
      return { code: 0, stdout: '', stderr: '' };
    }
    if (cmd === 'git' && args.includes('push') && args.includes('dev')) {
      world.hasDevBranch = true;
      return { code: 0, stdout: '', stderr: '' };
    }
    if (cmd === 'git') {
      return { code: 0, stdout: '', stderr: '' };
    }
    throw new Error(`fake run: unhandled command ${cmd} ${JSON.stringify(args)}`);
  };
  return { run, calls };
}

function mkTempCodeRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-e2e-code-'));
}

function mkTempMetaRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-e2e-meta-'));
  fs.writeFileSync(path.join(dir, 'repos.yaml'), 'repos:\n');
  return dir;
}

test('provision(): greenfield repo runs create -> seed -> clone -> register -> record, all ok', async () => {
  const slug = 'mdostal/throwaway';
  const world = {
    slug,
    repoExists: false,
    hasDefaultBranch: false,
    hasDevBranch: false,
    hasBranchPolicy: false,
    multicaRepos: []
  };
  const { run, calls } = makeFakeRun(world);
  const codeRoot = mkTempCodeRoot();
  const metaRepo = mkTempMetaRepo();

  // noBrand: true — this suite's fake run() only models git/gh/multica repo
  // plumbing (create/seed/clone/register/record-meta); setup-branding's own
  // dispatchAndDefer() call (and its Consus runHttp() leg) is covered by
  // test/provision.test.mjs's dedicated setup-branding tests instead.
  const rep = await provision(slug, { run, codeRoot, metaRepo, profile: 'test', noBrand: true });

  assert.deepEqual(
    rep.plan.map((p) => p.step),
    [
      'create-github-repo',
      'seed-default-branch',
      'seed-dev-branch',
      'clone-local',
      'configure-branch-policy',
      'register-multica',
      'record-meta',
      'setup-vision'
    ]
  );
  assert.deepEqual(
    rep.results.map((r) => r.step),
    rep.plan.map((p) => p.step)
  );
  assert.ok(
    rep.results.every((r) => r.ok === true),
    `expected every step ok, got ${JSON.stringify(rep.results)}`
  );

  // The recorded command sequence must actually reflect
  // create -> seed(push main) -> seed-dev(clone, push dev) -> clone-local -> register.
  // (seed-dev-branch clones its own throwaway temp checkout, distinct from
  // the clone-local step's checkout at the code root — both surface as
  // 'clone' below since they're both plain `git clone` invocations.)
  const kind = (c) => {
    if (c.cmd === 'gh' && c.args[0] === 'repo' && c.args[1] === 'create') return 'create';
    if (c.cmd === 'git' && c.args.includes('push') && c.args.includes('main')) return 'seed-push';
    if (c.cmd === 'git' && c.args.includes('push') && c.args.includes('dev')) return 'dev-push';
    if (c.cmd === 'git' && c.args[0] === 'clone') return 'clone';
    if (c.cmd === 'multica' && c.args.includes('add')) return 'register';
    return null;
  };
  const sequence = calls.map(kind).filter(Boolean);
  assert.deepEqual(sequence, ['create', 'seed-push', 'clone', 'dev-push', 'clone', 'register']);

  fs.rmSync(codeRoot, { recursive: true, force: true });
  fs.rmSync(metaRepo, { recursive: true, force: true });
});

test('probeState(): after a greenfield provision, all 8 checks are true', async () => {
  const slug = 'mdostal/throwaway';
  const world = {
    slug,
    repoExists: false,
    hasDefaultBranch: false,
    hasDevBranch: false,
    hasBranchPolicy: false,
    multicaRepos: []
  };
  const { run } = makeFakeRun(world);
  const codeRoot = mkTempCodeRoot();
  const metaRepo = mkTempMetaRepo();

  await provision(slug, { run, codeRoot, metaRepo, profile: 'test', noBrand: true });
  const state = await probeState(slug, { run, codeRoot, metaRepo, profile: 'test' });

  assert.equal(state.repoExists, true);
  assert.equal(state.hasDefaultBranch, true);
  assert.equal(state.hasDevBranch, true);
  assert.equal(state.hasBranchPolicy, true);
  assert.equal(state.hasLocalCheckout, true);
  assert.equal(state.hasVisionScaffold, true);
  assert.equal(state.inMulticaRegistry, true);
  assert.equal(state.inMeta, true);

  fs.rmSync(codeRoot, { recursive: true, force: true });
  fs.rmSync(metaRepo, { recursive: true, force: true });
});

test('provision(): re-running against a fully-provisioned world is idempotent (fetch-local only)', async () => {
  const slug = 'mdostal/throwaway';
  const world = {
    slug,
    repoExists: false,
    hasDefaultBranch: false,
    hasDevBranch: false,
    hasBranchPolicy: false,
    multicaRepos: []
  };
  const { run } = makeFakeRun(world);
  const codeRoot = mkTempCodeRoot();
  const metaRepo = mkTempMetaRepo();

  await provision(slug, { run, codeRoot, metaRepo, profile: 'test', noBrand: true });
  const rerun = await provision(slug, { run, codeRoot, metaRepo, profile: 'test', noBrand: true });

  assert.deepEqual(
    rerun.plan.map((p) => p.step),
    ['fetch-local']
  );
  assert.deepEqual(rerun.results, [{ step: 'fetch-local', ok: true, detail: 'fetched' }]);

  // Idempotent means no second create / seed / register / record.
  const state = await probeState(slug, { run, codeRoot, metaRepo, profile: 'test' });
  assert.equal(world.multicaRepos.length, 1, 'register-multica must not run twice');
  const metaText = fs.readFileSync(state.metaFile, 'utf8');
  assert.equal(
    (metaText.match(/name: throwaway/g) || []).length,
    1,
    'record-meta must not duplicate the entry'
  );

  fs.rmSync(codeRoot, { recursive: true, force: true });
  fs.rmSync(metaRepo, { recursive: true, force: true });
});

// --- p-09: meta-manifest item-status recording + manifest-fallback --------

test('provision(): p-09 records done/pending-decision status for every executed tracked step', async () => {
  const slug = 'mdostal/throwaway-meta';
  const world = {
    slug,
    repoExists: false,
    hasDefaultBranch: false,
    hasDevBranch: false,
    hasBranchPolicy: false,
    multicaRepos: []
  };
  const { run: baseRun } = makeFakeRun(world);
  const issueCalls = [];
  const run = (cmd, args = []) => {
    if (cmd === 'multica' && args[0] === 'issue' && args[1] === 'create') {
      issueCalls.push(args);
      return { code: 0, stdout: JSON.stringify({ id: `task-${issueCalls.length}` }), stderr: '' };
    }
    return baseRun(cmd, args);
  };
  const runHttp = async () => ({
    code: 201,
    stdout: JSON.stringify({ id: 'dec-1', url: 'https://consus/d/1' }),
    stderr: ''
  });
  const codeRoot = mkTempCodeRoot();
  const metaRepo = mkTempMetaRepo();

  const rep = await provision(slug, { run, runHttp, codeRoot, metaRepo, profile: 'test' });
  assert.ok(
    rep.results.every((r) => r.ok === true),
    `expected every step ok, got ${JSON.stringify(rep.results)}`
  );

  const metaText = fs.readFileSync(path.join(metaRepo, 'repos.yaml'), 'utf8');
  // Real, verifiable actions -> 'done'.
  assert.match(metaText, /seed-dev-branch:\s*done/);
  assert.match(metaText, /configure-branch-policy:\s*done/);
  assert.match(metaText, /setup-vision:\s*done/);
  // Dispatch-only decision -> 'pending-decision', NOT 'done' (a Consus
  // decision is open and unresolved — see provision.mjs's setup-branding
  // case comment for why this matters for idempotency).
  assert.match(metaText, /setup-branding:\s*pending-decision/);
  // Exactly one entry for this repo (no duplicate append from the
  // record-meta/recordItemStatus double-write path).
  assert.equal((metaText.match(/name: throwaway-meta/g) || []).length, 1);

  fs.rmSync(codeRoot, { recursive: true, force: true });
  fs.rmSync(metaRepo, { recursive: true, force: true });
});

test('provision(): a second run treats already-recorded items as done via the meta-manifest even when the live gh signal for them is unavailable', async () => {
  const slug = 'mdostal/throwaway-fallback';
  const world = {
    slug,
    repoExists: false,
    hasDefaultBranch: false,
    hasDevBranch: false,
    hasBranchPolicy: false,
    multicaRepos: []
  };
  const { run: baseRun } = makeFakeRun(world);
  const run = (cmd, args = []) => {
    if (cmd === 'multica' && args[0] === 'issue' && args[1] === 'create') {
      return { code: 0, stdout: JSON.stringify({ id: 'task-1' }), stderr: '' };
    }
    return baseRun(cmd, args);
  };
  const runHttp = async () => ({
    code: 201,
    stdout: JSON.stringify({ id: 'dec-1', url: 'https://consus/d/1' }),
    stderr: ''
  });
  const codeRoot = mkTempCodeRoot();
  const metaRepo = mkTempMetaRepo();

  // First run: fully provisions the repo, including recording done/
  // pending-decision status for every tracked item (proven by the test above).
  await provision(slug, { run, runHttp, codeRoot, metaRepo, profile: 'test' });

  // Second run: the live gh signals for hasDevBranch and hasBranchPolicy are
  // now simulated as UNAVAILABLE (a transient API outage) — if the
  // meta-manifest fallback in probeState() were dead code rather than a real
  // fallback, these would read as false and provision() would replan (and
  // re-seed-dev-branch / re-configure-branch-policy) them.
  const crippledRun = (cmd, args = []) => {
    if (cmd === 'gh' && args[0] === 'api' && String(args[1]).includes('/branches')) {
      return { code: 1, stdout: '', stderr: 'simulated API outage' };
    }
    if (cmd === 'gh' && args[0] === 'api' && args[1] === `repos/${slug}` && !args.includes('-X')) {
      return { code: 1, stdout: '', stderr: 'simulated API outage' };
    }
    return run(cmd, args);
  };

  const state2 = await probeState(slug, { run: crippledRun, codeRoot, metaRepo, profile: 'test' });
  assert.equal(state2.hasDevBranch, true, 'manifest fallback must still report dev branch as done');
  assert.equal(state2.hasBranchPolicy, true, 'manifest fallback must still report branch policy as done');
  assert.equal(state2.hasBranding, true, 'manifest fallback must still report branding as already dispatched');

  const rep2 = await provision(slug, {
    run: crippledRun,
    runHttp,
    codeRoot,
    metaRepo,
    profile: 'test',
    noSeed: true // isolate this assertion to the dev-branch/policy/branding fallback, not seed-default-branch churn
  });
  assert.deepEqual(
    rep2.plan.map((p) => p.step),
    ['fetch-local'],
    'no step should replan when the manifest already records it done/pending-decision, even with the live signal down'
  );

  fs.rmSync(codeRoot, { recursive: true, force: true });
  fs.rmSync(metaRepo, { recursive: true, force: true });
});

test('verify(): clone -> branch -> commit -> push -> pr-create sequence, then PR cleanup, no network', () => {
  const slug = 'mdostal/throwaway';
  const world = {
    slug,
    repoExists: true,
    hasDefaultBranch: true,
    multicaRepos: [],
    prClosed: false
  };
  const { run, calls } = makeFakeRun(world);

  const rep = verify(slug, { run, now: 1234 });

  assert.equal(rep.ok, true, `expected verify to succeed, got ${JSON.stringify(rep)}`);
  assert.equal(rep.prUrl, 'https://github.com/mdostal/throwaway/pull/42');
  assert.deepEqual(
    rep.steps.map((s) => s.name),
    ['clone', 'branch', 'add', 'commit', 'push', 'pr-create']
  );
  assert.ok(rep.steps.every((s) => s.ok === true));

  // The branch checked out must be the one recorded as pushed and PR'd.
  const branchArgs = calls.find((c) => c.cmd === 'git' && c.args.includes('checkout')).args;
  assert.ok(branchArgs.includes('vulcan/verify-1234'));

  // Cleanup: the PR must be closed (with branch deletion) as the last call, referencing the created PR.
  const last = calls[calls.length - 1];
  assert.equal(last.cmd, 'gh');
  assert.deepEqual(last.args.slice(0, 2), ['pr', 'close']);
  assert.ok(last.args.includes(rep.prUrl));
  assert.ok(last.args.includes('--delete-branch'));
  assert.equal(world.prClosed, true);
});
