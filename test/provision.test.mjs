import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  normalizeSlug,
  parseSlug,
  sshUrl,
  localPathFor,
  metaEntryYaml,
  metaHasRepo,
  planProvision,
  provision
} from '../lib/provision.mjs';

/** A fake run() that fails any test that reaches it — no-name/invalid-name
 * paths must never shell out to git/gh/multica. */
function unexpectedRun(cmd, args) {
  throw new Error(`run() must not be called here: ${cmd} ${JSON.stringify(args)}`);
}

/** A fake dispatchAndDefer()-shaped run()/runHttp() pair for the resolve-name
 * step: run() answers `multica issue create`, runHttp() answers the Consus
 * `POST /api/decisions` call. Mirrors test/dispatch.test.mjs's fakes. */
function makeFakeDispatch() {
  const runCalls = [];
  const runHttpCalls = [];
  const run = (cmd, args = []) => {
    runCalls.push({ cmd, args });
    return { code: 0, stdout: JSON.stringify({ id: 'task-1' }), stderr: '' };
  };
  const runHttp = async (method, url, opts) => {
    runHttpCalls.push({ method, url, opts });
    return {
      code: 201,
      stdout: JSON.stringify({ id: 'dec-1', url: 'https://consus/d/1' }),
      stderr: ''
    };
  };
  return { run, runHttp, runCalls, runHttpCalls };
}

test('normalizeSlug strips git url forms', () => {
  assert.equal(normalizeSlug('git@github.com:mdostal/money-lab.git'), 'mdostal/money-lab');
  assert.equal(normalizeSlug('https://github.com/mdostal/money-lab'), 'mdostal/money-lab');
  assert.equal(normalizeSlug('mdostal/money-lab/'), 'mdostal/money-lab');
});

test('parseSlug splits owner/repo and rejects garbage', () => {
  assert.deepEqual(parseSlug('mdostal/vulcan'), {
    owner: 'mdostal',
    repo: 'vulcan',
    slug: 'mdostal/vulcan'
  });
  assert.throws(() => parseSlug('not-a-slug'));
});

test('sshUrl / localPathFor build canonical targets', () => {
  assert.equal(sshUrl('mdostal/x'), 'git@github.com:mdostal/x.git');
  assert.equal(localPathFor('x', '/code'), '/code/x');
});

test('metaEntryYaml + metaHasRepo round-trip', () => {
  const y = metaEntryYaml('mdostal/newrepo', { description: 'test repo' });
  assert.match(y, /- name: newrepo/);
  assert.match(y, /url: git@github.com:mdostal\/newrepo.git/);
  assert.match(y, /work_in: true/);
  assert.ok(metaHasRepo(y, 'mdostal/newrepo'));
  assert.ok(!metaHasRepo(y, 'mdostal/other'));
});

test('planProvision: greenfield empty repo gets full plan incl seed', () => {
  const steps = planProvision({
    repoExists: false,
    hasDefaultBranch: false,
    hasLocalCheckout: false,
    inMulticaRegistry: false,
    inMeta: false
  }).map((p) => p.step);
  assert.deepEqual(steps, [
    'create-github-repo',
    'seed-default-branch',
    'clone-local',
    'register-multica',
    'record-meta'
  ]);
});

test('planProvision: fully-provisioned repo only refreshes', () => {
  const steps = planProvision({
    repoExists: true,
    hasDefaultBranch: true,
    hasLocalCheckout: true,
    inMulticaRegistry: true,
    inMeta: true
  }).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local']);
});

test('planProvision: existing empty repo (money-lab case) seeds branch + registers', () => {
  // money-lab: exists on GitHub but empty (no default branch) -> the PAN-6605 blocker.
  const steps = planProvision({
    repoExists: true,
    hasDefaultBranch: false,
    hasLocalCheckout: false,
    inMulticaRegistry: false,
    inMeta: false
  }).map((p) => p.step);
  assert.deepEqual(steps, [
    'seed-default-branch',
    'clone-local',
    'register-multica',
    'record-meta'
  ]);
});

test('planProvision: --no-seed skips seeding (safe wiring-only mode)', () => {
  const steps = planProvision(
    {
      repoExists: true,
      hasDefaultBranch: false,
      hasLocalCheckout: true,
      inMulticaRegistry: false,
      inMeta: true
    },
    { noSeed: true }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local', 'register-multica']);
});

test('planProvision: --kickoff appends hive wiring', () => {
  const steps = planProvision(
    {
      repoExists: true,
      hasDefaultBranch: true,
      hasLocalCheckout: true,
      inMulticaRegistry: true,
      inMeta: true
    },
    { kickoff: true }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local', 'hive-wiring']);
});

test('planProvision: no name and no state -> plan is exactly the single resolve-name step', () => {
  const plan = planProvision(undefined, {});
  assert.deepEqual(plan, [
    { step: 'resolve-name', why: 'no --name supplied — dispatching a naming decision' }
  ]);
});

// --- provision(): no-name path -------------------------------------------

test('provision(): no name supplied -> plan is exactly resolve-name, dispatches, never touches git/gh/multica', async () => {
  const { run, runHttp, runCalls, runHttpCalls } = makeFakeDispatch();

  const rep = await provision(undefined, { run, runHttp });

  assert.equal(rep.slug, null);
  assert.deepEqual(
    rep.plan.map((p) => p.step),
    ['resolve-name']
  );
  assert.deepEqual(
    rep.results.map((r) => r.step),
    ['resolve-name']
  );
  assert.equal(rep.results[0].ok, true);
  assert.deepEqual(rep.results[0].detail, {
    decisionId: 'dec-1',
    decisionUrl: 'https://consus/d/1',
    taskId: 'task-1'
  });

  // dispatchAndDefer's own two calls (multica issue create, then Consus POST)
  // — and nothing else. In particular: no gh/git/multica repo-registry calls.
  assert.equal(runCalls.length, 1);
  assert.equal(runCalls[0].cmd, 'multica');
  assert.deepEqual(runCalls[0].args.slice(0, 2), ['issue', 'create']);
  assert.equal(runHttpCalls.length, 1);
  assert.match(runHttpCalls[0].url, /\/api\/decisions$/);
});

test('provision(): no name supplied (empty positional) also dispatches resolve-name', async () => {
  const { run, runHttp, runCalls } = makeFakeDispatch();
  const rep = await provision('', { run, runHttp });
  assert.equal(rep.slug, null);
  assert.deepEqual(
    rep.plan.map((p) => p.step),
    ['resolve-name']
  );
  assert.equal(runCalls.length, 1);
});

// --- provision(): name supplied -> resolve-name absent, no regression ----

test('provision(): --name supplied -> resolve-name is absent, create-github-repo proceeds', async () => {
  const world = { repoExists: false, hasDefaultBranch: false, multicaRepos: [] };
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-provision-name-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-provision-name-meta-'));
  fs.writeFileSync(path.join(metaRepo, 'repos.yaml'), 'repos:\n');

  const run = (cmd, args = []) => {
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return world.repoExists
        ? { code: 0, stdout: '{"name":"newrepo"}', stderr: '' }
        : { code: 1, stdout: '', stderr: 'not found' };
    }
    if (cmd === 'gh' && args[0] === 'api') {
      return { code: 0, stdout: '[]', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'create') {
      world.repoExists = true;
      return { code: 0, stdout: 'https://github.com/mdostal/newrepo\n', stderr: '' };
    }
    if (cmd === 'multica' && args.includes('list')) {
      return { code: 0, stdout: JSON.stringify(world.multicaRepos), stderr: '' };
    }
    if (cmd === 'multica' && args.includes('add')) {
      world.multicaRepos.push('mdostal/newrepo');
      return { code: 0, stdout: 'added', stderr: '' };
    }
    if (cmd === 'git' && args[0] === 'clone') {
      const dest = args[args.length - 1];
      fs.mkdirSync(path.join(dest, '.git'), { recursive: true });
      return { code: 0, stdout: '', stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noSeed: true
    });

    assert.equal(rep.slug, 'mdostal/newrepo');
    assert.ok(
      !rep.plan.some((p) => p.step === 'resolve-name'),
      'resolve-name must be absent once a name is supplied'
    );
    assert.deepEqual(
      rep.plan.map((p) => p.step),
      ['create-github-repo', 'clone-local', 'register-multica', 'record-meta']
    );
    const createStep = rep.results.find((r) => r.step === 'create-github-repo');
    assert.equal(createStep.ok, true);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

// --- provision(): invalid --name -> validation error before any dispatch -

test('provision(): invalid --name format is rejected before any dispatch/run call', async () => {
  await assert.rejects(
    () => provision(undefined, { name: 'not-a-valid-slug', run: unexpectedRun }),
    /invalid repo slug/
  );
});

test('provision(): invalid positional slug is rejected before any dispatch/run call', async () => {
  await assert.rejects(
    () => provision('totally invalid slug!!', { run: unexpectedRun }),
    /invalid repo slug/
  );
});
