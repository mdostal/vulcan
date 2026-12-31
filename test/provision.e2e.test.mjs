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
import { spawnSync } from 'node:child_process';
import { provision, probeState, verify } from '../lib/provision.mjs';
import { mkMulticaHome } from './helpers/multica-home.mjs';
import { branchesReply } from './helpers/gh-branches.mjs';

// The host may set VULCAN_MULTICA_PROFILE; these tests pin the profile themselves.
delete process.env.VULCAN_MULTICA_PROFILE;
process.env.PANTHEON_API_URL = 'http://core-api.test:3000';
process.env.PANTHEON_CALLER_TOKEN = 'vulcan-e2e-caller-token';

const MULTICA_HOME = mkMulticaHome('test');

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
    if (cmd === 'gh' && args[1]?.startsWith(`repos/${world.slug}/contents/`)) {
      if (!world.contract) return { code: 1, stdout: '', stderr: 'HTTP 404' };
      const name = args[1].split('/contents/')[1].split('?')[0];
      const pkg = Buffer.from('{"dependencies":{"@mdostal/updater":"fixture"}}').toString('base64');
      return { code: 0, stdout: name === 'package.json' ? pkg : name, stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api' && String(args[1]).includes('/branches')) {
      const branches = [];
      if (world.hasDefaultBranch) branches.push('main');
      if (world.hasDevBranch) branches.push('dev');
      return branchesReply(args, branches);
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
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'list') {
      // configure-branch-policy's adopt-if-exists check: no scaffold PR open.
      return { code: 0, stdout: '[]', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'create') {
      // This fake lands the proposal immediately.
      if (args.includes('vulcan/scaffold-update-contract')) world.contract = true;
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
    if (cmd === 'multica' && args[0] === 'issue' && args[1] === 'create') {
      // plan-product-ui (PANT-3799): the UI planning ticket for a new product.
      world.uiPlanTickets = (world.uiPlanTickets || 0) + 1;
      return { code: 0, stdout: '{"id":"ui-plan-1"}', stderr: '' };
    }
    if (cmd === 'git' && args[0] === 'clone') {
      // A real `git clone` would populate the destination; fake it by creating
      // just enough on disk (a .git dir) for the real fs.existsSync checks
      // downstream (hasLocalCheckout / verify's tmp checkout) to see a repo.
      // Relative clones must retain the executor's disposable cwd through
      // every wrapper. Never let this fake mutate Vulcan's own checkout.
      if (args[args.length - 1] === '.') assert.ok(opts.cwd, 'clone lost its cwd');
      const dest = path.resolve(opts.cwd || process.cwd(), args[args.length - 1]);
      assert.notEqual(dest, process.cwd(), 'fake clone must not write into Vulcan');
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
  const rep = await provision(slug, {
    run,
    codeRoot,
    metaRepo,
    profile: 'test',
    multicaHome: MULTICA_HOME,
    noBrand: true
  });

  assert.deepEqual(
    rep.plan.map((p) => p.step),
    [
      'create-github-repo',
      'seed-default-branch',
      'seed-dev-branch',
      'clone-local',
      'scaffold-update-contract',
      'configure-branch-policy',
      'register-multica',
      'record-meta',
      'setup-vision',
      'plan-product-ui'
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
  // create -> seed(push main) -> seed-dev(clone, push dev) -> clone-local ->
  // register. (seed-dev-branch clones its own throwaway temp checkout, distinct
  // from the clone-local step's checkout at the code root; both surface as
  // 'clone' below.) No CI workflow scaffold: GitHub Actions is not used
  // (PANT-2260). The third clone and PR are for the update contract.
  const kind = (c) => {
    if (c.cmd === 'gh' && c.args[0] === 'repo' && c.args[1] === 'create') return 'create';
    if (c.cmd === 'git' && c.args.includes('push') && c.args.includes('main')) return 'seed-push';
    if (c.cmd === 'git' && c.args.includes('push') && c.args.includes('dev')) return 'dev-push';
    if (c.cmd === 'git' && c.args.includes('push')) return 'other-push';
    if (c.cmd === 'gh' && c.args[0] === 'pr' && c.args[1] === 'create') return 'pr';
    if (c.cmd === 'git' && c.args[0] === 'clone') return 'clone';
    if (c.cmd === 'multica' && c.args.includes('add')) return 'register';
    return null;
  };
  const sequence = calls.map(kind).filter(Boolean);
  assert.deepEqual(sequence, [
    'create',
    'seed-push',
    'clone',
    'dev-push',
    'clone',
    'clone',
    'other-push',
    'pr',
    'register'
  ]);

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

  await provision(slug, {
    run,
    codeRoot,
    metaRepo,
    profile: 'test',
    multicaHome: MULTICA_HOME,
    noBrand: true
  });
  const state = await probeState(slug, {
    run,
    codeRoot,
    metaRepo,
    profile: 'test',
    multicaHome: MULTICA_HOME
  });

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

  await provision(slug, {
    run,
    codeRoot,
    metaRepo,
    profile: 'test',
    multicaHome: MULTICA_HOME,
    noBrand: true
  });
  const rerun = await provision(slug, {
    run,
    codeRoot,
    metaRepo,
    profile: 'test',
    multicaHome: MULTICA_HOME,
    noBrand: true
  });

  assert.deepEqual(
    rerun.plan.map((p) => p.step),
    ['fetch-local']
  );
  assert.deepEqual(
    rerun.results.map(({ duration_ms, ...r }) => r),
    [{ step: 'fetch-local', ok: true, detail: 'fetched' }]
  );
  assert.equal(typeof rerun.results[0].duration_ms, 'number');

  // Idempotent means no second create / seed / register / record.
  const state = await probeState(slug, {
    run,
    codeRoot,
    metaRepo,
    profile: 'test',
    multicaHome: MULTICA_HOME
  });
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
  const run = (cmd, args = [], opts = {}) => {
    if (cmd === 'multica' && args[0] === 'issue' && args[1] === 'create') {
      issueCalls.push(args);
      return { code: 0, stdout: JSON.stringify({ id: `task-${issueCalls.length}` }), stderr: '' };
    }
    return baseRun(cmd, args, opts);
  };
  const runHttp = async () => ({
    code: 201,
    stdout: JSON.stringify({ id: 'dec-1', url: 'https://consus/d/1' }),
    stderr: ''
  });
  const codeRoot = mkTempCodeRoot();
  const metaRepo = mkTempMetaRepo();

  const rep = await provision(slug, {
    run,
    runHttp,
    codeRoot,
    metaRepo,
    profile: 'test',
    multicaHome: MULTICA_HOME
  });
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
  const run = (cmd, args = [], opts = {}) => {
    if (cmd === 'multica' && args[0] === 'issue' && args[1] === 'create') {
      return { code: 0, stdout: JSON.stringify({ id: 'task-1' }), stderr: '' };
    }
    return baseRun(cmd, args, opts);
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
  await provision(slug, {
    run,
    runHttp,
    codeRoot,
    metaRepo,
    profile: 'test',
    multicaHome: MULTICA_HOME
  });

  // Second run: the live gh signals for hasDevBranch and hasBranchPolicy are
  // now simulated as UNAVAILABLE (a transient API outage) — if the
  // meta-manifest fallback in probeState() were dead code rather than a real
  // fallback, these would read as false and provision() would replan (and
  // re-seed-dev-branch / re-configure-branch-policy) them.
  const crippledRun = (cmd, args = [], opts = {}) => {
    if (cmd === 'gh' && args[0] === 'api' && String(args[1]).includes('/branches')) {
      return { code: 1, stdout: '', stderr: 'simulated API outage' };
    }
    if (cmd === 'gh' && args[0] === 'api' && args[1] === `repos/${slug}` && !args.includes('-X')) {
      return { code: 1, stdout: '', stderr: 'simulated API outage' };
    }
    return run(cmd, args, opts);
  };

  const state2 = await probeState(slug, {
    run: crippledRun,
    codeRoot,
    metaRepo,
    profile: 'test',
    multicaHome: MULTICA_HOME
  });
  assert.equal(state2.hasDevBranch, true, 'manifest fallback must still report dev branch as done');
  assert.equal(
    state2.hasBranchPolicy,
    true,
    'manifest fallback must still report branch policy as done'
  );
  assert.equal(
    state2.hasBranding,
    true,
    'manifest fallback must still report branding as already dispatched'
  );

  const rep2 = await provision(slug, {
    run: crippledRun,
    runHttp,
    codeRoot,
    metaRepo,
    profile: 'test',
    multicaHome: MULTICA_HOME,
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

// --- p-15: `vulcan import` mode --------------------------------------------

test('provision(): import mode default (noSeed + noSeedDev) never seeds branches for an existing, branchless repo -- everything else still runs normally', async () => {
  const slug = 'mdostal/existing-empty';
  const world = {
    slug,
    repoExists: true, // the import scenario: it's already there
    hasDefaultBranch: false, // ...but happens to have no branches yet
    hasDevBranch: false,
    hasBranchPolicy: false,
    multicaRepos: []
  };
  const { run, calls } = makeFakeRun(world);
  const codeRoot = mkTempCodeRoot();
  const metaRepo = mkTempMetaRepo();

  const rep = await provision(slug, {
    run,
    codeRoot,
    metaRepo,
    profile: 'test',
    multicaHome: MULTICA_HOME,
    noBrand: true,
    // The exact opts `vulcan import` passes by default.
    noSeed: true,
    noSeedDev: true
  });

  assert.ok(!rep.plan.some((p) => p.step === 'seed-default-branch'));
  assert.ok(!rep.plan.some((p) => p.step === 'seed-dev-branch'));
  assert.ok(!rep.results.some((r) => r.step === 'seed-default-branch'));
  assert.ok(!rep.results.some((r) => r.step === 'seed-dev-branch'));
  assert.ok(
    !calls.some((c) => c.cmd === 'git' && c.args.includes('push') && c.args.includes('main')),
    'a push of main must never be attempted'
  );
  assert.ok(
    !calls.some((c) => c.cmd === 'git' && c.args.includes('push') && c.args.includes('dev')),
    'a push of dev must never be attempted'
  );
  // Everything else about import mode still runs normally.
  assert.ok(rep.plan.some((p) => p.step === 'clone-local'));
  assert.ok(rep.plan.some((p) => p.step === 'register-multica'));
  assert.ok(
    rep.results.every((r) => r.ok === true),
    `expected every non-seed step ok, got ${JSON.stringify(rep.results)}`
  );

  fs.rmSync(codeRoot, { recursive: true, force: true });
  fs.rmSync(metaRepo, { recursive: true, force: true });
});

/**
 * A fake run()/runHttp() pair that answers ONLY the exact read-only command
 * shapes probeState() is known to issue (gh repo view; gh api .../branches
 * and repos/:slug WITHOUT -X; multica repo/project/agent list; GET
 * /scopes) and THROWS for anything else -- in particular every known
 * MUTATING shape (repo create, any git push/clone/commit, a PATCH/-X gh
 * call, multica project/agent create, a POST body). Used to prove
 * opts.verifyOnly genuinely never reaches a single one of those, across the
 * FULL breadth of probeState()'s checks (pantheon-gated layer included) --
 * not just "doesn't crash", but structurally impossible to mutate anything.
 */
function makeMutationGuardRun(world) {
  const calls = [];
  const run = (cmd, args = [], opts = {}) => {
    calls.push({ cmd, args, opts });
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return world.repoExists
        ? { code: 0, stdout: '{"name":"x"}', stderr: '' }
        : { code: 1, stdout: '', stderr: 'HTTP 404: Not Found' };
    }
    if (
      cmd === 'gh' &&
      args[0] === 'api' &&
      String(args[1] || '').includes('/branches') &&
      !args.includes('-X')
    ) {
      return branchesReply(
        args,
        (world.branches || []).map((b) => b.name ?? b)
      );
    }
    if (
      cmd === 'gh' &&
      args[0] === 'api' &&
      args[1] === `repos/${world.slug}` &&
      !args.includes('-X')
    ) {
      return { code: 0, stdout: JSON.stringify(world.branchSettings || {}), stderr: '' };
    }
    if (cmd === 'multica' && args.includes('list')) {
      if (args.includes('project')) {
        return { code: 0, stdout: JSON.stringify(world.multicaProjects || []), stderr: '' };
      }
      if (args.includes('agent')) {
        return { code: 0, stdout: JSON.stringify(world.multicaAgents || []), stderr: '' };
      }
      return { code: 0, stdout: JSON.stringify(world.multicaRepos || []), stderr: '' };
    }
    // Read-only: dry/verify-only resolves create-dispatch-agent's runtime id
    // from the reference agent (PANT-892).
    if (cmd === 'multica' && args[0] === 'agent' && args[1] === 'get') {
      return { code: 0, stdout: JSON.stringify(world.referenceAgent || {}), stderr: '' };
    }
    throw new Error(
      `MUTATION ATTEMPTED (or unrecognized call) under verifyOnly: ${cmd} ${JSON.stringify(args)}`
    );
  };
  const runHttp = async (method, url) => {
    calls.push({ cmd: 'runHttp', args: [method, url] });
    if (method === 'GET' && url.endsWith('/scopes')) {
      return { code: 200, stdout: JSON.stringify({ scopes: {} }), stderr: '' };
    }
    throw new Error(
      `MUTATION ATTEMPTED (or unrecognized call) via runHttp under verifyOnly: ${method} ${url}`
    );
  };
  return { run, runHttp, calls };
}

test('provision(): --verify-only computes a real, non-empty plan across every checklist item (pantheon-gated layer included) while calling ZERO mutating git/gh/multica/HTTP commands', async () => {
  const slug = 'mdostal/verify-only-guard';
  const world = {
    slug,
    repoExists: false,
    branches: [],
    branchSettings: {
      allow_rebase_merge: true,
      allow_squash_merge: true,
      allow_merge_commit: true,
      delete_branch_on_merge: true
    },
    multicaRepos: [],
    multicaProjects: [],
    multicaAgents: []
  };
  const { run, runHttp, calls } = makeMutationGuardRun(world);
  const codeRoot = mkTempCodeRoot();
  const metaRepo = mkTempMetaRepo();
  // Deliberately left empty (no pantheon-v2 checkout inside) so
  // checkGodsYamlRegistered() degrades to its own "checkout missing" error
  // path via a plain fs check -- never needing a git call of its own here.
  const pantheonHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-e2e-pantheon-home-'));

  const rep = await provision(slug, {
    run,
    runHttp,
    codeRoot,
    metaRepo,
    profile: 'test',
    multicaHome: MULTICA_HOME,
    verifyOnly: true,
    pantheonHome
  });

  assert.equal(rep.dry, true);
  assert.equal(rep.verifyOnly, true);
  assert.equal(rep.results, undefined, 'the executor loop must never run');
  assert.ok(
    Array.isArray(rep.plan) && rep.plan.length > 0,
    'a real plan must be computed, not a no-op'
  );

  // The full breadth: everyday items AND the pantheon-gated layer, all
  // showing up as missing/planned -- proving probeState() genuinely ran its
  // live checks for every one of them rather than skipping straight past.
  const steps = rep.plan.map((p) => p.step);
  for (const expected of [
    'create-github-repo',
    'seed-default-branch',
    'seed-dev-branch',
    'clone-local',
    'configure-branch-policy',
    'register-multica',
    'record-meta',
    'setup-branding',
    'setup-vision',
    'link-pantheon-repos',
    'register-gods-yaml',
    'create-multica-project',
    'register-mnemosyne-scope',
    'create-dispatch-agent'
  ]) {
    assert.ok(steps.includes(expected), `expected ${expected} in a fully-missing verifyOnly plan`);
  }

  // At least the live reads this scenario is known to trigger actually ran
  // (proving this isn't a vacuous pass from an early, do-nothing return).
  assert.ok(calls.some((c) => c.cmd === 'gh' && c.args[0] === 'repo' && c.args[1] === 'view'));
  assert.ok(
    calls.some((c) => c.cmd === 'multica' && c.args.includes('project') && c.args.includes('list'))
  );
  assert.ok(
    calls.some((c) => c.cmd === 'multica' && c.args.includes('agent') && c.args.includes('list'))
  );
  assert.ok(calls.some((c) => c.cmd === 'runHttp'));

  fs.rmSync(codeRoot, { recursive: true, force: true });
  fs.rmSync(metaRepo, { recursive: true, force: true });
  fs.rmSync(pantheonHome, { recursive: true, force: true });
});

// --- PANT-1315: record-meta url owner, trailing newline, commit report -----

/** The greenfield world + a run that also answers the dispatch calls. */
function greenfield(slug) {
  const world = {
    slug,
    repoExists: false,
    hasDefaultBranch: false,
    hasDevBranch: false,
    hasBranchPolicy: false,
    multicaRepos: []
  };
  const { run: baseRun, calls } = makeFakeRun(world);
  return { world, baseRun, calls };
}

function realGit(dir, args) {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
  return { code: r.status ?? 1, stdout: r.stdout || '', stderr: r.stderr || '' };
}

/** A real git repo holding a committed repos.yaml (the meta repo). */
function mkGitMetaRepo(initial = 'repos:\n') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-e2e-gitmeta-'));
  realGit(dir, ['init', '-q']);
  realGit(dir, ['config', 'user.name', 'Vulcan Test']);
  realGit(dir, ['config', 'user.email', 'vulcan-test@example.com']);
  fs.writeFileSync(path.join(dir, 'repos.yaml'), initial);
  realGit(dir, ['add', 'repos.yaml']);
  const c = realGit(dir, ['commit', '-q', '-m', 'seed repos.yaml']);
  assert.equal(c.code, 0, c.stderr);
  return dir;
}

/** Fake run for everything except git calls aimed at the meta repo, which
 * run for real so the commit can be observed. */
function withRealMetaGit(baseRun, metaRepo) {
  return (cmd, args = [], opts = {}) => {
    if (cmd === 'git' && args[0] === '-C' && args[1] === metaRepo)
      return realGit(metaRepo, args.slice(2));
    return baseRun(cmd, args, opts);
  };
}

test('provision(): record-meta writes the url with its owner and repos.yaml ends with a newline (PANT-1315)', async () => {
  const slug = 'mdostal/fama';
  const { baseRun } = greenfield(slug);
  const codeRoot = mkTempCodeRoot();
  const metaRepo = mkTempMetaRepo();

  const rep = await provision(slug, {
    run: baseRun,
    codeRoot,
    metaRepo,
    profile: 'test',
    multicaHome: MULTICA_HOME,
    noBrand: true
  });
  assert.ok(
    rep.results.every((r) => r.ok),
    JSON.stringify(rep.results)
  );

  const metaText = fs.readFileSync(path.join(metaRepo, 'repos.yaml'), 'utf8');
  assert.match(metaText, /^ {4}url: git@github\.com:mdostal\/fama\.git$/m);
  assert.doesNotMatch(metaText, /git@github\.com:fama\.git/);
  assert.equal((metaText.match(/url:/g) || []).length, 1);
  assert.ok(metaText.endsWith('\n'), 'repos.yaml must end with a newline');
  assert.ok(!metaText.endsWith('\n\n'), 'and with exactly one');
  assert.doesNotMatch(metaText, /\n\n/, 'no blank line inside the entry');

  fs.rmSync(codeRoot, { recursive: true, force: true });
  fs.rmSync(metaRepo, { recursive: true, force: true });
});

test('provision(): a repos.yaml without a trailing newline does not get the new entry glued to its last line (PANT-1315)', async () => {
  const slug = 'mdostal/fama';
  const { baseRun } = greenfield(slug);
  const codeRoot = mkTempCodeRoot();
  const metaRepo = mkTempMetaRepo();
  // noSeedDev: no earlier step writes the entry, so record-meta's own append runs.
  fs.writeFileSync(
    path.join(metaRepo, 'repos.yaml'),
    'repos:\n  - name: other\n    url: git@github.com:mdostal/other.git\n    branch: main\n    work_in: true'
  );

  await provision(slug, {
    run: baseRun,
    codeRoot,
    metaRepo,
    profile: 'test',
    multicaHome: MULTICA_HOME,
    noBrand: true,
    noSeedDev: true
  });

  const metaText = fs.readFileSync(path.join(metaRepo, 'repos.yaml'), 'utf8');
  assert.match(
    metaText,
    /^ {4}work_in: true\n {2}- name: fama\n {4}url: git@github\.com:mdostal\/fama\.git$/m
  );
  assert.ok(metaText.endsWith('\n') && !metaText.endsWith('\n\n'));

  fs.rmSync(codeRoot, { recursive: true, force: true });
  fs.rmSync(metaRepo, { recursive: true, force: true });
});

test('provision(): commits repos.yaml in the meta repo and says so in the report (PANT-1315)', async () => {
  const slug = 'mdostal/fama';
  const { baseRun } = greenfield(slug);
  const codeRoot = mkTempCodeRoot();
  const metaRepo = mkGitMetaRepo();
  // An unrelated dirty file in the meta repo must be left alone.
  fs.writeFileSync(path.join(metaRepo, 'notes.txt'), 'operator work in progress\n');

  const rep = await provision(slug, {
    run: withRealMetaGit(baseRun, metaRepo),
    codeRoot,
    metaRepo,
    profile: 'test',
    multicaHome: MULTICA_HOME,
    noBrand: true
  });

  assert.equal(rep.meta.changed, true);
  assert.equal(rep.meta.committed, true, JSON.stringify(rep.meta));
  assert.match(rep.meta.detail, /committed/);
  const step = rep.results.find((r) => r.step === 'record-meta');
  assert.match(step.detail, /recorded in repos\.yaml/);
  assert.match(step.detail, /committed/);

  // Nothing of repos.yaml is left uncommitted; the unrelated file is untouched.
  assert.equal(realGit(metaRepo, ['status', '--porcelain', '--', 'repos.yaml']).stdout, '');
  assert.match(realGit(metaRepo, ['status', '--porcelain']).stdout, /^\?\? notes\.txt$/m);
  const head = realGit(metaRepo, ['show', '--stat', '--format=%s', 'HEAD']).stdout;
  assert.match(head, /mdostal\/fama/);
  assert.match(head, /repos\.yaml/);
  assert.doesNotMatch(head, /notes\.txt/);
  const committed = realGit(metaRepo, ['show', 'HEAD:repos.yaml']).stdout;
  assert.equal(committed, fs.readFileSync(path.join(metaRepo, 'repos.yaml'), 'utf8'));
  assert.match(committed, /url: git@github\.com:mdostal\/fama\.git/);

  fs.rmSync(codeRoot, { recursive: true, force: true });
  fs.rmSync(metaRepo, { recursive: true, force: true });
});

test('provision(): when the meta repo is not a git repo the report says repos.yaml is NOT committed (PANT-1315)', async () => {
  const slug = 'mdostal/fama';
  const { baseRun } = greenfield(slug);
  const codeRoot = mkTempCodeRoot();
  const metaRepo = mkTempMetaRepo();

  const rep = await provision(slug, {
    run: baseRun,
    codeRoot,
    metaRepo,
    profile: 'test',
    multicaHome: MULTICA_HOME,
    noBrand: true
  });

  assert.equal(rep.meta.changed, true);
  assert.equal(rep.meta.committed, false);
  assert.match(rep.meta.detail, /NOT committed/);
  const step = rep.results.find((r) => r.step === 'record-meta');
  assert.equal(step.ok, true, 'an uncommitted manifest is reported, not a failed step');
  assert.match(step.detail, /NOT committed/);

  fs.rmSync(codeRoot, { recursive: true, force: true });
  fs.rmSync(metaRepo, { recursive: true, force: true });
});

test('provision(): a failed git commit is reported as NOT committed, with the reason (PANT-1315)', async () => {
  const slug = 'mdostal/fama';
  const { baseRun } = greenfield(slug);
  const codeRoot = mkTempCodeRoot();
  const metaRepo = mkGitMetaRepo();
  const run = (cmd, args = [], opts = {}) => {
    if (cmd === 'git' && args[0] === '-C' && args[1] === metaRepo && args[2] === 'commit') {
      return { code: 1, stdout: '', stderr: 'fatal: unable to auto-detect email address' };
    }
    return withRealMetaGit(baseRun, metaRepo)(cmd, args, opts);
  };

  const rep = await provision(slug, {
    run,
    codeRoot,
    metaRepo,
    profile: 'test',
    multicaHome: MULTICA_HOME,
    noBrand: true
  });

  assert.equal(rep.meta.committed, false);
  assert.match(rep.meta.detail, /NOT committed/);
  assert.match(rep.meta.detail, /unable to auto-detect email address/);
  assert.match(rep.results.find((r) => r.step === 'record-meta').detail, /NOT committed/);

  fs.rmSync(codeRoot, { recursive: true, force: true });
  fs.rmSync(metaRepo, { recursive: true, force: true });
});

test('provision(): a run that leaves repos.yaml unchanged makes no commit and reports no change (PANT-1315)', async () => {
  const slug = 'mdostal/fama';
  const { baseRun } = greenfield(slug);
  const codeRoot = mkTempCodeRoot();
  const metaRepo = mkGitMetaRepo();
  const run = withRealMetaGit(baseRun, metaRepo);

  await provision(slug, {
    run,
    codeRoot,
    metaRepo,
    profile: 'test',
    multicaHome: MULTICA_HOME,
    noBrand: true
  });
  const headBefore = realGit(metaRepo, ['rev-parse', 'HEAD']).stdout;
  const rerun = await provision(slug, {
    run,
    codeRoot,
    metaRepo,
    profile: 'test',
    multicaHome: MULTICA_HOME,
    noBrand: true
  });

  assert.equal(rerun.meta.changed, false);
  assert.equal(rerun.meta.committed, false);
  assert.equal(realGit(metaRepo, ['rev-parse', 'HEAD']).stdout, headBefore);

  fs.rmSync(codeRoot, { recursive: true, force: true });
  fs.rmSync(metaRepo, { recursive: true, force: true });
});

test('provision(): a repos.yaml that git ignores is reported as NOT committed (PANT-1315)', async () => {
  const slug = 'mdostal/fama';
  const { baseRun } = greenfield(slug);
  const codeRoot = mkTempCodeRoot();
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-e2e-gitmeta-'));
  realGit(metaRepo, ['init', '-q']);
  fs.writeFileSync(path.join(metaRepo, '.gitignore'), 'repos.yaml\n');
  fs.writeFileSync(path.join(metaRepo, 'repos.yaml'), 'repos:\n');

  const rep = await provision(slug, {
    run: withRealMetaGit(baseRun, metaRepo),
    codeRoot,
    metaRepo,
    profile: 'test',
    multicaHome: MULTICA_HOME,
    noBrand: true
  });

  assert.equal(rep.meta.committed, false, JSON.stringify(rep.meta));
  assert.match(rep.meta.detail, /NOT committed/);

  fs.rmSync(codeRoot, { recursive: true, force: true });
  fs.rmSync(metaRepo, { recursive: true, force: true });
});
