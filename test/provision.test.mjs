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
  provision,
  probeState,
  CANONICAL_WORKFLOWS_DIR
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
    hasDevBranch: false,
    hasBranchPolicy: false,
    hasLocalCheckout: false,
    inMulticaRegistry: false,
    inMeta: false
  }).map((p) => p.step);
  assert.deepEqual(steps, [
    'create-github-repo',
    'seed-default-branch',
    'seed-dev-branch',
    'clone-local',
    'configure-branch-policy',
    'register-multica',
    'record-meta',
    'setup-branding'
  ]);
});

test('planProvision: fully-provisioned repo only refreshes (plus branding)', () => {
  const steps = planProvision({
    repoExists: true,
    hasDefaultBranch: true,
    hasDevBranch: true,
    hasBranchPolicy: true,
    hasLocalCheckout: true,
    inMulticaRegistry: true,
    inMeta: true
  }).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local', 'setup-branding']);
});

test('planProvision: existing empty repo (money-lab case) seeds branch + registers', () => {
  // money-lab: exists on GitHub but empty (no default branch) -> the PAN-6605 blocker.
  const steps = planProvision({
    repoExists: true,
    hasDefaultBranch: false,
    hasDevBranch: false,
    hasBranchPolicy: false,
    hasLocalCheckout: false,
    inMulticaRegistry: false,
    inMeta: false
  }).map((p) => p.step);
  assert.deepEqual(steps, [
    'seed-default-branch',
    'seed-dev-branch',
    'clone-local',
    'configure-branch-policy',
    'register-multica',
    'record-meta',
    'setup-branding'
  ]);
});

test('planProvision: --no-seed skips seeding (safe wiring-only mode)', () => {
  const steps = planProvision(
    {
      repoExists: true,
      hasDefaultBranch: false,
      hasDevBranch: false,
      hasBranchPolicy: true,
      hasLocalCheckout: true,
      inMulticaRegistry: false,
      inMeta: true
    },
    { noSeed: true }
  ).map((p) => p.step);
  // main doesn't exist and --no-seed means it won't get seeded this run
  // either, so there's nothing for dev to branch off of — seed-dev-branch
  // is skipped right along with seed-default-branch. hasBranchPolicy is set
  // true here so this test stays isolated to --no-seed's own skip logic.
  assert.deepEqual(steps, ['fetch-local', 'register-multica', 'setup-branding']);
});

test('planProvision: --kickoff appends hive wiring (after setup-branding)', () => {
  const steps = planProvision(
    {
      repoExists: true,
      hasDefaultBranch: true,
      hasDevBranch: true,
      hasBranchPolicy: true,
      hasLocalCheckout: true,
      inMulticaRegistry: true,
      inMeta: true
    },
    { kickoff: true }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local', 'setup-branding', 'hive-wiring']);
});

// --- planProvision: seed-dev-branch --------------------------------------

test('planProvision: seed-dev-branch ordered after seed-default-branch when both needed (empty repo)', () => {
  const plan = planProvision({
    repoExists: true,
    hasDefaultBranch: false,
    hasDevBranch: false,
    hasLocalCheckout: true,
    inMulticaRegistry: true,
    inMeta: true
  });
  const steps = plan.map((p) => p.step);
  assert.ok(steps.includes('seed-default-branch'));
  assert.ok(steps.includes('seed-dev-branch'));
  assert.ok(
    steps.indexOf('seed-default-branch') < steps.indexOf('seed-dev-branch'),
    'seed-dev-branch must come after seed-default-branch when main is being seeded in this same run'
  );
});

test('planProvision: main exists but dev does not -> plans only seed-dev-branch', () => {
  const steps = planProvision({
    repoExists: true,
    hasDefaultBranch: true,
    hasDevBranch: false,
    hasBranchPolicy: true,
    hasLocalCheckout: true,
    inMulticaRegistry: true,
    inMeta: true
  }, { noBrand: true }).map((p) => p.step);
  assert.deepEqual(steps, ['seed-dev-branch', 'fetch-local']);
});

test('planProvision: dev already exists -> seed-dev-branch is not planned (idempotent)', () => {
  const steps = planProvision({
    repoExists: true,
    hasDefaultBranch: true,
    hasDevBranch: true,
    hasBranchPolicy: true,
    hasLocalCheckout: true,
    inMulticaRegistry: true,
    inMeta: true
  }, { noBrand: true }).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local']);
  assert.ok(!steps.includes('seed-dev-branch'));
});

// --- planProvision: setup-branding --------------------------------------

test('planProvision: resolved repo includes setup-branding by default', () => {
  const steps = planProvision({
    repoExists: true,
    hasDefaultBranch: true,
    hasDevBranch: true,
    hasLocalCheckout: true,
    inMulticaRegistry: true,
    inMeta: true
  }).map((p) => p.step);
  assert.ok(steps.includes('setup-branding'), 'setup-branding should be planned by default');
});

test('planProvision: --no-brand omits setup-branding entirely (not attempted-then-skipped)', () => {
  const steps = planProvision(
    {
      repoExists: true,
      hasDefaultBranch: true,
      hasDevBranch: true,
      hasBranchPolicy: true,
      hasLocalCheckout: true,
      inMulticaRegistry: true,
      inMeta: true
    },
    { noBrand: true }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local']);
  assert.ok(!steps.includes('setup-branding'));
});

// --- planProvision: configure-branch-policy -------------------------------

test('planProvision: configure-branch-policy planned when settings do not already match', () => {
  const steps = planProvision(
    {
      repoExists: true,
      hasDefaultBranch: true,
      hasDevBranch: true,
      hasBranchPolicy: false,
      hasLocalCheckout: true,
      inMulticaRegistry: true,
      inMeta: true
    },
    { noBrand: true }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local', 'configure-branch-policy']);
});

test('planProvision: configure-branch-policy skipped when settings already match (idempotent)', () => {
  const steps = planProvision(
    {
      repoExists: true,
      hasDefaultBranch: true,
      hasDevBranch: true,
      hasBranchPolicy: true,
      hasLocalCheckout: true,
      inMulticaRegistry: true,
      inMeta: true
    },
    { noBrand: true }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local']);
  assert.ok(!steps.includes('configure-branch-policy'));
});

test('planProvision: configure-branch-policy is ordered after clone-local for a fresh checkout', () => {
  const steps = planProvision(
    {
      repoExists: true,
      hasDefaultBranch: true,
      hasDevBranch: true,
      hasBranchPolicy: false,
      hasLocalCheckout: false,
      inMulticaRegistry: true,
      inMeta: true
    },
    { noBrand: true }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['clone-local', 'configure-branch-policy']);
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
      noSeed: true,
      // Unrelated to this test (create-github-repo plumbing) — keep
      // setup-branding's own dispatch shape isolated to its dedicated test
      // below, and avoid this test's fake run() needing to also answer
      // dispatchAndDefer's runHttp() call.
      noBrand: true
    });

    assert.equal(rep.slug, 'mdostal/newrepo');
    assert.ok(
      !rep.plan.some((p) => p.step === 'resolve-name'),
      'resolve-name must be absent once a name is supplied'
    );
    assert.deepEqual(
      rep.plan.map((p) => p.step),
      ['create-github-repo', 'clone-local', 'configure-branch-policy', 'register-multica', 'record-meta']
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

// --- provision(): setup-branding step -------------------------------------

test('provision(): setup-branding dispatches a brand-system task with the expected taskBrief/decisionSpec shape', async () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-provision-brand-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-provision-brand-meta-'));
  // Pre-provisioned on every axis except branding, so the only step in the
  // plan is setup-branding (plus the always-present fetch-local refresh) —
  // isolates the dispatch call the same way p-02/p-03's tests do.
  fs.mkdirSync(path.join(codeRoot, 'newrepo', '.git'), { recursive: true });
  fs.writeFileSync(
    path.join(metaRepo, 'repos.yaml'),
    metaEntryYaml('mdostal/newrepo', { description: 'test repo' })
  );

  const runCalls = [];
  const runHttpCalls = [];
  const run = (cmd, args = []) => {
    runCalls.push({ cmd, args });
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return { code: 0, stdout: '{"name":"newrepo"}', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api') {
      // main and dev both already exist so this test's plan stays isolated
      // to setup-branding (plus the always-present fetch-local refresh).
      return { code: 0, stdout: '[{"name":"main"},{"name":"dev"}]', stderr: '' };
    }
    if (cmd === 'multica' && args.includes('list')) {
      return { code: 0, stdout: JSON.stringify(['mdostal/newrepo']), stderr: '' };
    }
    if (cmd === 'multica' && args[0] === 'issue') {
      return { code: 0, stdout: JSON.stringify({ id: 'task-9' }), stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  const runHttp = async (method, url, opts) => {
    runHttpCalls.push({ method, url, opts });
    return {
      code: 201,
      stdout: JSON.stringify({ id: 'dec-9', url: 'https://consus/d/9' }),
      stderr: ''
    };
  };

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      runHttp,
      codeRoot,
      metaRepo
    });

    assert.deepEqual(
      rep.plan.map((p) => p.step),
      ['fetch-local', 'configure-branch-policy', 'setup-branding']
    );

    const brandingResult = rep.results.find((r) => r.step === 'setup-branding');
    assert.equal(brandingResult.ok, true);
    assert.deepEqual(brandingResult.detail, {
      decisionId: 'dec-9',
      decisionUrl: 'https://consus/d/9',
      taskId: 'task-9'
    });

    const issueCall = runCalls.find((c) => c.cmd === 'multica' && c.args[0] === 'issue');
    assert.ok(issueCall, 'expected a multica issue create call for setup-branding');
    assert.deepEqual(issueCall.args.slice(0, 2), ['issue', 'create']);
    assert.match(issueCall.args.join(' '), /Branding for mdostal\/newrepo/);

    assert.equal(runHttpCalls.length, 1);
    assert.match(runHttpCalls[0].url, /\/api\/decisions$/);
    assert.deepEqual(runHttpCalls[0].opts.body, {
      decision_type: 'choose',
      title: 'Branding for mdostal/newrepo',
      options: [],
      task_id: 'task-9'
    });
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test('provision(): --no-brand (opts.noBrand) omits setup-branding from the plan entirely', async () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-provision-nobrand-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-provision-nobrand-meta-'));
  fs.mkdirSync(path.join(codeRoot, 'newrepo', '.git'), { recursive: true });
  fs.writeFileSync(
    path.join(metaRepo, 'repos.yaml'),
    metaEntryYaml('mdostal/newrepo', { description: 'test repo' })
  );

  const run = (cmd, args = []) => {
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return { code: 0, stdout: '{"name":"newrepo"}', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api') {
      // main and dev both already exist so this test's plan stays isolated
      // to setup-branding (plus the always-present fetch-local refresh).
      return { code: 0, stdout: '[{"name":"main"},{"name":"dev"}]', stderr: '' };
    }
    if (cmd === 'multica' && args.includes('list')) {
      return { code: 0, stdout: JSON.stringify(['mdostal/newrepo']), stderr: '' };
    }
    // A `multica issue create` (or any Consus dispatch) call here would mean
    // --no-brand failed to actually omit the step — not just skip its result.
    if (cmd === 'multica' && args[0] === 'issue') {
      throw new Error('setup-branding must not dispatch when --no-brand is passed');
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  const runHttp = async () => {
    throw new Error('setup-branding must not call Consus when --no-brand is passed');
  };

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      runHttp,
      codeRoot,
      metaRepo,
      noBrand: true
    });

    assert.deepEqual(
      rep.plan.map((p) => p.step),
      ['fetch-local', 'configure-branch-policy']
    );
    assert.ok(!rep.results.some((r) => r.step === 'setup-branding'));
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

// --- probeState(): hasDevBranch -------------------------------------------

test('probeState(): hasDevBranch is true when the branches list includes dev', () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-dev-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-dev-meta-'));
  const run = (cmd, args = []) => {
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return { code: 0, stdout: '{"name":"newrepo"}', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api') {
      return { code: 0, stdout: '[{"name":"main"},{"name":"dev"}]', stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  try {
    const state = probeState('mdostal/newrepo', { run, codeRoot, metaRepo });
    assert.equal(state.hasDefaultBranch, true);
    assert.equal(state.hasDevBranch, true);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test('probeState(): hasDevBranch is false when dev is absent from the branches list', () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-nodev-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-nodev-meta-'));
  const run = (cmd, args = []) => {
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return { code: 0, stdout: '{"name":"newrepo"}', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api') {
      return { code: 0, stdout: '[{"name":"main"}]', stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  try {
    const state = probeState('mdostal/newrepo', { run, codeRoot, metaRepo });
    assert.equal(state.hasDefaultBranch, true);
    assert.equal(state.hasDevBranch, false);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

// --- provision(): seed-dev-branch step ------------------------------------

test('provision(): seed-dev-branch clones, branches dev off origin/main, and pushes it', async () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-provision-devseed-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-provision-devseed-meta-'));
  fs.mkdirSync(path.join(codeRoot, 'newrepo', '.git'), { recursive: true });
  fs.writeFileSync(
    path.join(metaRepo, 'repos.yaml'),
    metaEntryYaml('mdostal/newrepo', { description: 'test repo' })
  );

  const gitCalls = [];
  const run = (cmd, args = []) => {
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return { code: 0, stdout: '{"name":"newrepo"}', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api') {
      // main exists, dev doesn't — the exact gap seed-dev-branch fills.
      return { code: 0, stdout: '[{"name":"main"}]', stderr: '' };
    }
    if (cmd === 'multica' && args.includes('list')) {
      return { code: 0, stdout: JSON.stringify(['mdostal/newrepo']), stderr: '' };
    }
    if (cmd === 'git') {
      gitCalls.push(args);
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
      noBrand: true
    });

    assert.deepEqual(
      rep.plan.map((p) => p.step),
      ['seed-dev-branch', 'fetch-local', 'configure-branch-policy']
    );
    const devResult = rep.results.find((r) => r.step === 'seed-dev-branch');
    assert.equal(devResult.ok, true, `expected seed-dev-branch to succeed, got ${JSON.stringify(devResult)}`);

    // The recorded git sequence must actually branch dev off main and push it.
    assert.ok(
      gitCalls.some((a) => a.includes('clone')),
      'expected a git clone call'
    );
    assert.ok(
      gitCalls.some((a) => a.includes('checkout') && a.includes('-B') && a.includes('dev')),
      'expected a git checkout -B dev call'
    );
    assert.ok(
      gitCalls.some((a) => a.includes('push') && a.includes('-u') && a.includes('origin') && a.includes('dev')),
      'expected a git push -u origin dev call'
    );
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

// --- probeState(): hasBranchPolicy -----------------------------------------

test('probeState(): hasBranchPolicy is true when all four settings already match', () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-policy-match-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-policy-match-meta-'));
  const run = (cmd, args = []) => {
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return { code: 0, stdout: '{"name":"newrepo"}', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api' && args[1] === 'repos/mdostal/newrepo/branches') {
      return { code: 0, stdout: '[{"name":"main"},{"name":"dev"}]', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api' && args[1] === 'repos/mdostal/newrepo') {
      return {
        code: 0,
        stdout: JSON.stringify({
          allow_rebase_merge: false,
          allow_squash_merge: false,
          allow_merge_commit: true,
          delete_branch_on_merge: false
        }),
        stderr: ''
      };
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  try {
    const state = probeState('mdostal/newrepo', { run, codeRoot, metaRepo });
    assert.equal(state.hasBranchPolicy, true);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test('probeState(): hasBranchPolicy is false when a setting does not match (e.g. rebase merge still allowed)', () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-policy-mismatch-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-policy-mismatch-meta-'));
  const run = (cmd, args = []) => {
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return { code: 0, stdout: '{"name":"newrepo"}', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api' && args[1] === 'repos/mdostal/newrepo/branches') {
      return { code: 0, stdout: '[{"name":"main"},{"name":"dev"}]', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api' && args[1] === 'repos/mdostal/newrepo') {
      return {
        code: 0,
        stdout: JSON.stringify({
          allow_rebase_merge: true, // still on — the exact gap configure-branch-policy fills
          allow_squash_merge: false,
          allow_merge_commit: true,
          delete_branch_on_merge: false
        }),
        stderr: ''
      };
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  try {
    const state = probeState('mdostal/newrepo', { run, codeRoot, metaRepo });
    assert.equal(state.hasBranchPolicy, false);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

// --- provision(): configure-branch-policy step -----------------------------

/** Shared fake-world builder for the configure-branch-policy execution tests
 * below: repo/branches/multica/meta are all already fully provisioned except
 * branch policy, so the plan isolates to ['fetch-local', 'configure-branch-policy']
 * (same isolation pattern as the setup-branding tests above). */
function setupConfigureBranchPolicyWorld({ patchResponse } = {}) {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-provision-policy-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-provision-policy-meta-'));
  const local = path.join(codeRoot, 'newrepo');
  fs.mkdirSync(path.join(local, '.git'), { recursive: true });
  fs.writeFileSync(
    path.join(metaRepo, 'repos.yaml'),
    metaEntryYaml('mdostal/newrepo', { description: 'test repo' })
  );

  const gitCalls = [];
  const ghApiCalls = [];
  const run = (cmd, args = []) => {
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return { code: 0, stdout: '{"name":"newrepo"}', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api' && args[1] === 'repos/mdostal/newrepo/branches') {
      return { code: 0, stdout: '[{"name":"main"},{"name":"dev"}]', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api' && args[1] === 'repos/mdostal/newrepo' && !args.includes('-X')) {
      // probeState's GET: settings don't match yet, so configure-branch-policy is planned.
      return {
        code: 0,
        stdout: JSON.stringify({
          allow_rebase_merge: true,
          allow_squash_merge: true,
          allow_merge_commit: true,
          delete_branch_on_merge: true
        }),
        stderr: ''
      };
    }
    if (cmd === 'gh' && args[0] === 'api' && args.includes('-X')) {
      ghApiCalls.push(args);
      return patchResponse || { code: 0, stdout: '', stderr: '' };
    }
    if (cmd === 'multica' && args.includes('list')) {
      return { code: 0, stdout: JSON.stringify(['mdostal/newrepo']), stderr: '' };
    }
    if (cmd === 'git') {
      gitCalls.push(args);
      return { code: 0, stdout: '', stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  return { codeRoot, metaRepo, local, run, gitCalls, ghApiCalls };
}

test('provision(): configure-branch-policy issues the exact PATCH command with all four -f flags', async () => {
  const { codeRoot, metaRepo, run, ghApiCalls } = setupConfigureBranchPolicyWorld();

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true
    });

    assert.deepEqual(
      rep.plan.map((p) => p.step),
      ['fetch-local', 'configure-branch-policy']
    );

    assert.equal(ghApiCalls.length, 1);
    assert.deepEqual(ghApiCalls[0], [
      'api',
      'repos/mdostal/newrepo',
      '-X',
      'PATCH',
      '-f',
      'allow_rebase_merge=false',
      '-f',
      'allow_squash_merge=false',
      '-f',
      'allow_merge_commit=true',
      '-f',
      'delete_branch_on_merge=false'
    ]);

    const policyResult = rep.results.find((r) => r.step === 'configure-branch-policy');
    assert.equal(policyResult.ok, true);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test('provision(): configure-branch-policy surfaces a clear, named-permission error on a 403, not a raw gh stderr blob', async () => {
  const rawStderr =
    'HTTP 403: Resource not accessible by integration (https://api.github.com/repos/mdostal/newrepo)';
  const { codeRoot, metaRepo, run } = setupConfigureBranchPolicyWorld({
    patchResponse: { code: 403, stdout: '', stderr: rawStderr }
  });

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true
    });

    const policyResult = rep.results.find((r) => r.step === 'configure-branch-policy');
    assert.equal(policyResult.ok, false);
    // Wrapped/prefixed, naming the likely missing permission...
    assert.match(policyResult.detail, /permission/i);
    assert.match(policyResult.detail, /administration/i);
    // ...but never swallowing the real gh detail.
    assert.match(policyResult.detail, /Resource not accessible by integration/);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test('provision(): configure-branch-policy surfaces a clear error when gh stderr mentions scope, without a literal 403 code', async () => {
  const rawStderr = "gh: the token used is missing required scope: 'repo'";
  const { codeRoot, metaRepo, run } = setupConfigureBranchPolicyWorld({
    patchResponse: { code: 1, stdout: '', stderr: rawStderr }
  });

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true
    });

    const policyResult = rep.results.find((r) => r.step === 'configure-branch-policy');
    assert.equal(policyResult.ok, false);
    assert.match(policyResult.detail, /permission/i);
    assert.match(policyResult.detail, /missing required scope: 'repo'/);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test('provision(): a non-permission PATCH failure is reported as-is (not mislabeled as a permission issue)', async () => {
  const rawStderr = 'gh: repository archived and cannot have settings changed';
  const { codeRoot, metaRepo, run } = setupConfigureBranchPolicyWorld({
    patchResponse: { code: 1, stdout: '', stderr: rawStderr }
  });

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true
    });

    const policyResult = rep.results.find((r) => r.step === 'configure-branch-policy');
    assert.equal(policyResult.ok, false);
    assert.equal(policyResult.detail, rawStderr);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

// --- provision(): configure-branch-policy CI workflow scaffold ------------

test('provision(): configure-branch-policy scaffolds ci.yml/promote.yml into the target checkout when absent', async () => {
  const { codeRoot, metaRepo, local, run, gitCalls } = setupConfigureBranchPolicyWorld();

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true
    });

    const policyResult = rep.results.find((r) => r.step === 'configure-branch-policy');
    assert.equal(policyResult.ok, true);
    assert.match(policyResult.detail, /scaffolded/);

    const ciDst = path.join(local, '.github', 'workflows', 'ci.yml');
    const promoteDst = path.join(local, '.github', 'workflows', 'promote.yml');
    assert.ok(fs.existsSync(ciDst), 'expected ci.yml to be copied into the target checkout');
    assert.ok(fs.existsSync(promoteDst), 'expected promote.yml to be copied into the target checkout');
    assert.equal(
      fs.readFileSync(ciDst, 'utf8'),
      fs.readFileSync(path.join(CANONICAL_WORKFLOWS_DIR, 'ci.yml'), 'utf8'),
      "copied ci.yml must match this repo's own canonical pattern"
    );
    assert.equal(
      fs.readFileSync(promoteDst, 'utf8'),
      fs.readFileSync(path.join(CANONICAL_WORKFLOWS_DIR, 'promote.yml'), 'utf8'),
      "copied promote.yml must match this repo's own canonical pattern"
    );

    // Staged, committed, and pushed via the injected run() — not left uncommitted.
    assert.ok(
      gitCalls.some(
        (a) =>
          a.includes('add') &&
          a.includes('.github/workflows/ci.yml') &&
          a.includes('.github/workflows/promote.yml')
      ),
      'expected a git add of both scaffolded workflow files'
    );
    assert.ok(
      gitCalls.some((a) => a.includes('commit')),
      'expected a git commit of the scaffolded workflow files'
    );
    assert.ok(
      gitCalls.some((a) => a.includes('push')),
      'expected a git push of the scaffold commit'
    );
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test('provision(): configure-branch-policy does NOT touch the checkout when ci.yml/promote.yml are already present', async () => {
  const { codeRoot, metaRepo, local, run, gitCalls } = setupConfigureBranchPolicyWorld();

  // Pre-seed the target checkout with its own workflow files (already scaffolded).
  const workflowsDir = path.join(local, '.github', 'workflows');
  fs.mkdirSync(workflowsDir, { recursive: true });
  fs.writeFileSync(path.join(workflowsDir, 'ci.yml'), 'name: pre-existing CI\n');
  fs.writeFileSync(path.join(workflowsDir, 'promote.yml'), 'name: pre-existing promote\n');

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true
    });

    const policyResult = rep.results.find((r) => r.step === 'configure-branch-policy');
    assert.equal(policyResult.ok, true);
    assert.match(policyResult.detail, /already present/);

    // Untouched — still the pre-existing content, not overwritten by the canonical copy.
    assert.equal(fs.readFileSync(path.join(workflowsDir, 'ci.yml'), 'utf8'), 'name: pre-existing CI\n');
    assert.equal(
      fs.readFileSync(path.join(workflowsDir, 'promote.yml'), 'utf8'),
      'name: pre-existing promote\n'
    );

    // No git add/commit/push of workflow files when nothing needed scaffolding.
    assert.ok(
      !gitCalls.some((a) => a.includes('.github/workflows/ci.yml')),
      'must not stage workflow files when they already exist'
    );
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test('provision(): configure-branch-policy scaffolds when only one of ci.yml/promote.yml is missing', async () => {
  const { codeRoot, metaRepo, local, run } = setupConfigureBranchPolicyWorld();

  // Only ci.yml present — promote.yml is still missing, so scaffolding must still run.
  const workflowsDir = path.join(local, '.github', 'workflows');
  fs.mkdirSync(workflowsDir, { recursive: true });
  fs.writeFileSync(path.join(workflowsDir, 'ci.yml'), 'name: pre-existing CI\n');

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true
    });

    const policyResult = rep.results.find((r) => r.step === 'configure-branch-policy');
    assert.equal(policyResult.ok, true);
    assert.match(policyResult.detail, /scaffolded/);
    assert.ok(fs.existsSync(path.join(workflowsDir, 'promote.yml')), 'expected promote.yml to be added');
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});
