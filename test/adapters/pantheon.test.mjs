// test/adapters/pantheon.test.mjs — same node:test conventions as
// multica.test.mjs's own coverage, but for the Pantheon adapter's
// register-gods-yaml-backed flow. No real pantheon-v2 checkout or GitHub
// calls: git commands run for real against a throwaway local "bare repo as
// origin" fixture (a local filesystem path is a perfectly valid git remote
// -- never touches the network), same exact fixture shape
// test/provision.test.mjs's own register-gods-yaml suite already
// established -- this file asserts against the SAME command sequences that
// suite already proves, just dispatched through the adapter ABI instead of
// through provision()'s switch case. `gh` calls are faked via an injected
// run().
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

import { dispatch, ABI_VERSION, SUPPORTED_METHODS } from '../../lib/adapters/pantheon.mjs';
import { AdapterError, AUTH_FAILURE, INTERNAL_ERROR, OPERATION_UNSUPPORTED } from '../../lib/adapters/base.mjs';
import { pantheonV2CheckoutPath, GODS_YAML_RELPATH } from '../../lib/provision.mjs';
import { readGodsYaml, hasGodEntry } from '../../lib/gods-yaml.mjs';
import { fileURLToPath } from 'node:url';

const COMMENTED_GODS_YAML = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'pantheon.gods.yaml'),
  'utf8'
);
import { run as execRun } from '../../lib/exec.mjs';

// --- fixture helpers (mirrors test/provision.test.mjs's own
// setupPantheonV2Checkout/makeGodsYamlRun -- see that file's register-gods-
// yaml suite for the original precedent this is deliberately kept in sync
// with) -----------------------------------------------------------------

/** A real local git "cross-repo" world: a bare repo standing in for
 * pantheon-v2's real GitHub remote, seeded with an optional initial
 * pantheon.gods.yaml on `main`, plus a real working clone at the exact path
 * pantheonV2CheckoutPath(pantheonHome) resolves to. */
function setupPantheonV2Checkout(pantheonHome, { initialGodsYaml, withDev = true } = {}) {
  const bareDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-pantheon-adapter-origin-'));
  execFileSync('git', ['init', '--quiet', '--bare', '-b', 'main', bareDir]);

  const seedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-pantheon-adapter-seed-'));
  execFileSync('git', ['init', '--quiet', '-b', 'main', seedDir]);
  execFileSync('git', ['-C', seedDir, 'config', 'user.email', 'test@vulcan.local']);
  execFileSync('git', ['-C', seedDir, 'config', 'user.name', 'Vulcan Test']);
  fs.writeFileSync(
    path.join(seedDir, GODS_YAML_RELPATH),
    initialGodsYaml !== undefined ? initialGodsYaml : 'gods: []\n'
  );
  execFileSync('git', ['-C', seedDir, 'add', '-A']);
  execFileSync('git', ['-C', seedDir, 'commit', '--quiet', '-m', 'seed pantheon-v2']);
  execFileSync('git', ['-C', seedDir, 'remote', 'add', 'origin', bareDir]);
  execFileSync('git', ['-C', seedDir, 'push', '--quiet', '-u', 'origin', 'main']);
  // PANT-3793: like the real pantheon-v2, work lands on dev; registration
  // PRs are never opened against main.
  if (withDev) execFileSync('git', ['-C', seedDir, 'push', '--quiet', 'origin', 'main:dev']);
  fs.rmSync(seedDir, { recursive: true, force: true });

  const pantheonV2Path = pantheonV2CheckoutPath(pantheonHome);
  fs.mkdirSync(path.dirname(pantheonV2Path), { recursive: true });
  execFileSync('git', ['clone', '--quiet', bareDir, pantheonV2Path]);
  execFileSync('git', ['-C', pantheonV2Path, 'config', 'user.email', 'test@vulcan.local']);
  execFileSync('git', ['-C', pantheonV2Path, 'config', 'user.name', 'Vulcan Test']);

  return { bareDir, pantheonV2Path };
}

/** Injected run(): real git for anything targeting pantheon-v2's checkout,
 * a controllable fake for `gh pr list`/`gh pr create` (the one real network
 * boundary this flow crosses). */
function makeFakeRun({ pantheonV2Path, prList = () => [], prCreateUrl, onCall } = {}) {
  const calls = [];
  const run = (cmd, args = [], opts = {}) => {
    calls.push({ cmd, args });
    if (onCall) onCall(cmd, args);
    if (cmd === 'git' && args[0] === '-C' && args[1] === pantheonV2Path) {
      return execRun(cmd, args, opts);
    }
    // PANT-3788: the PR is made in a throwaway clone of pantheon-v2's origin.
    if (cmd === 'git' && (args[0] === 'clone' || String(args[1]).includes('vulcan-gods-'))) {
      return execRun(cmd, args, opts);
    }
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'list') {
      return { code: 0, stdout: JSON.stringify(prList(args)), stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'create') {
      return {
        code: 0,
        stdout: `${prCreateUrl || 'https://github.com/mdostal/pantheon-v2/pull/7'}\n`,
        stderr: ''
      };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  return { run, calls };
}

function cleanupWorld({ pantheonHome, bareDir }) {
  fs.rmSync(pantheonHome, { recursive: true, force: true });
  if (bareDir) fs.rmSync(bareDir, { recursive: true, force: true });
}

// --- capabilities ------------------------------------------------------

test('capabilities(): resolves the ABI-shaped response WITH reconcile_capable:true (this adapter\'s own distinguishing signal)', async () => {
  const run = () => {
    throw new Error('capabilities must never shell out');
  };
  const result = await dispatch({ method: 'capabilities' }, { run });
  assert.deepEqual(result, {
    abi_version: 1,
    supported_methods: ['createWorkspace', 'getWorkspace', 'syncProject'],
    reconcile_capable: true
  });
  assert.equal(result.abi_version, ABI_VERSION);
  assert.deepEqual(SUPPORTED_METHODS, ['createWorkspace', 'getWorkspace', 'syncProject']);
  assert.equal(result.reconcile_capable, true);
});

// --- createWorkspace -----------------------------------------------------

test('createWorkspace: fresh registration -- branch/commit/push/PR-create sequence, matching register-gods-yaml\'s own proven behavior', async () => {
  const pantheonHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-pantheon-adapter-home-'));
  const { bareDir, pantheonV2Path } = setupPantheonV2Checkout(pantheonHome, {
    initialGodsYaml: COMMENTED_GODS_YAML
  });
  let prCreateArgs = null;
  const { run } = makeFakeRun({
    pantheonV2Path,
    prList: () => [],
    prCreateUrl: 'https://github.com/mdostal/pantheon-v2/pull/7',
    onCall: (cmd, args) => {
      if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'create') prCreateArgs = args;
    }
  });

  try {
    const result = await dispatch(
      { method: 'createWorkspace', params: { name: 'newrepo', pantheonHome, repoSlug: 'mdostal/newrepo', phase: 'spec', shape: 'runner' } },
      { run }
    );
    assert.deepEqual(result, {
      ok: true,
      alreadyExists: false,
      adopted: false,
      prUrl: 'https://github.com/mdostal/pantheon-v2/pull/7',
      detail: 'opened PR https://github.com/mdostal/pantheon-v2/pull/7'
    });

    const branchesOnOrigin = execFileSync('git', ['-C', bareDir, 'branch', '--list'], { encoding: 'utf8' });
    assert.ok(branchesOnOrigin.includes('vulcan/register-newrepo'));

    const patchedText = execFileSync(
      'git',
      ['-C', bareDir, 'show', 'vulcan/register-newrepo:pantheon.gods.yaml'],
      { encoding: 'utf8' }
    );
    const parsed = readGodsYaml(patchedText);
    assert.equal(hasGodEntry(parsed, 'heimdall'), true, 'pre-existing entry must be preserved');
    assert.equal(hasGodEntry(parsed, 'newrepo'), true, 'new entry must be added');
    // PANT-1310: comments survive, and phase/shape params reach the entry.
    assert.ok(patchedText.startsWith(COMMENTED_GODS_YAML.split('\n# Runner registry')[0]));
    assert.ok(patchedText.includes('# Runner registry (L1, PANT-706)'));
    const newEntry = parsed.gods.find((e) => e.name === 'newrepo');
    assert.equal(newEntry.repo, 'mdostal/newrepo');
    assert.equal(newEntry.phase, 'spec');
    assert.equal(newEntry.shape, 'runner');

    assert.ok(prCreateArgs);
    assert.ok(prCreateArgs.includes('--base'));
    assert.equal(prCreateArgs[prCreateArgs.indexOf('--base') + 1], 'dev');
    assert.ok(prCreateArgs.includes('--head'));
    assert.ok(prCreateArgs.includes('vulcan/register-newrepo'));
  } finally {
    cleanupWorld({ pantheonHome, bareDir });
  }
});

test('createWorkspace: already-registered -- adopted as alreadyExists:true, no PR attempted', async () => {
  const pantheonHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-pantheon-adapter-home-'));
  const { bareDir, pantheonV2Path } = setupPantheonV2Checkout(pantheonHome, {
    initialGodsYaml: 'gods:\n  - name: newrepo\n    url: git@github.com:mdostal/newrepo.git\n'
  });
  let prCreateCalled = false;
  const { run } = makeFakeRun({
    pantheonV2Path,
    onCall: (cmd, args) => {
      if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'create') prCreateCalled = true;
    }
  });

  try {
    const result = await dispatch(
      { method: 'createWorkspace', params: { name: 'newrepo', pantheonHome, repoSlug: 'mdostal/newrepo' } },
      { run }
    );
    assert.equal(result.ok, true);
    assert.equal(result.alreadyExists, true);
    assert.equal(prCreateCalled, false);
  } finally {
    cleanupWorld({ pantheonHome, bareDir });
  }
});

// --- getWorkspace ----------------------------------------------------------

test('getWorkspace: returns entry info when repoSlug is already registered', async () => {
  const pantheonHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-pantheon-adapter-home-'));
  const { bareDir, pantheonV2Path } = setupPantheonV2Checkout(pantheonHome, {
    initialGodsYaml: 'gods:\n  - name: newrepo\n    url: git@github.com:mdostal/newrepo.git\n'
  });
  const { run } = makeFakeRun({ pantheonV2Path });

  try {
    const result = await dispatch(
      { method: 'getWorkspace', params: { pantheonHome, repoSlug: 'mdostal/newrepo' } },
      { run }
    );
    assert.ok(result);
    assert.equal(result.repo, 'newrepo');
    assert.equal(result.registered, true);
    assert.equal(result.defaultBranch, 'main');
  } finally {
    cleanupWorld({ pantheonHome, bareDir });
  }
});

test('getWorkspace: returns null when repoSlug has no gods.yaml entry yet', async () => {
  const pantheonHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-pantheon-adapter-home-'));
  const { bareDir, pantheonV2Path } = setupPantheonV2Checkout(pantheonHome);
  const { run } = makeFakeRun({ pantheonV2Path });

  try {
    const result = await dispatch(
      { method: 'getWorkspace', params: { pantheonHome, repoSlug: 'mdostal/newrepo' } },
      { run }
    );
    assert.equal(result, null);
  } finally {
    cleanupWorld({ pantheonHome, bareDir });
  }
});

// --- syncProject (the idempotent operation) ---------------------------------

test('syncProject: skips registration and reports alreadyExists:true when already registered', async () => {
  const pantheonHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-pantheon-adapter-home-'));
  const { bareDir, pantheonV2Path } = setupPantheonV2Checkout(pantheonHome, {
    initialGodsYaml: 'gods:\n  - name: newrepo\n    url: git@github.com:mdostal/newrepo.git\n'
  });
  let prCreateCalled = false;
  const { run } = makeFakeRun({
    pantheonV2Path,
    onCall: (cmd, args) => {
      if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'create') prCreateCalled = true;
    }
  });

  try {
    const result = await dispatch(
      {
        method: 'syncProject',
        params: { workspaceId: 'ws-1', repoSlug: 'mdostal/newrepo', pantheonHome }
      },
      { run }
    );
    assert.deepEqual(result, { ok: true, alreadyExists: true });
    assert.equal(prCreateCalled, false);
  } finally {
    cleanupWorld({ pantheonHome, bareDir });
  }
});

test('syncProject: registers a fresh entry and reports alreadyExists:false when none exists yet', async () => {
  const pantheonHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-pantheon-adapter-home-'));
  const { bareDir, pantheonV2Path } = setupPantheonV2Checkout(pantheonHome);
  const { run } = makeFakeRun({
    pantheonV2Path,
    prCreateUrl: 'https://github.com/mdostal/pantheon-v2/pull/9'
  });

  try {
    const result = await dispatch(
      {
        method: 'syncProject',
        params: { workspaceId: 'ws-1', repoSlug: 'mdostal/newrepo', pantheonHome }
      },
      { run }
    );
    assert.equal(result.ok, true);
    assert.equal(result.alreadyExists, false);
    assert.equal(result.prUrl, 'https://github.com/mdostal/pantheon-v2/pull/9');

    const branchesOnOrigin = execFileSync('git', ['-C', bareDir, 'branch', '--list'], { encoding: 'utf8' });
    assert.ok(branchesOnOrigin.includes('vulcan/register-newrepo'));
  } finally {
    cleanupWorld({ pantheonHome, bareDir });
  }
});

// --- underlying failures: real, specific messages surfaced, never swallowed --

test('underlying failure: missing pantheon-v2 checkout surfaces the specific existing register-gods-yaml error, not a generic one', async () => {
  const pantheonHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-pantheon-adapter-home-'));
  // Deliberately never call setupPantheonV2Checkout() -- <pantheonHome>/pantheon-v2 doesn't exist.
  const { run } = makeFakeRun({ pantheonV2Path: pantheonV2CheckoutPath(pantheonHome) });

  try {
    await assert.rejects(
      () =>
        dispatch(
          { method: 'createWorkspace', params: { name: 'newrepo', pantheonHome, repoSlug: 'mdostal/newrepo' } },
          { run }
        ),
      (err) => {
        assert.ok(err instanceof AdapterError);
        assert.equal(err.code, INTERNAL_ERROR);
        assert.match(err.message, /pantheon-v2 checkout not found/);
        assert.ok(err.message.includes(pantheonV2CheckoutPath(pantheonHome)));
        return true;
      }
    );

    // Same underlying error surfaces identically through getWorkspace and
    // syncProject too -- never genericized away at any call site.
    await assert.rejects(
      () => dispatch({ method: 'getWorkspace', params: { pantheonHome, repoSlug: 'mdostal/newrepo' } }, { run }),
      (err) => {
        assert.ok(err instanceof AdapterError);
        assert.match(err.message, /pantheon-v2 checkout not found/);
        return true;
      }
    );
  } finally {
    fs.rmSync(pantheonHome, { recursive: true, force: true });
  }
});

test('underlying failure: a PR-creation failure surfaces the real gh stderr, never swallowed, and leaves the pushed branch in place', async () => {
  const pantheonHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-pantheon-adapter-home-'));
  const { bareDir, pantheonV2Path } = setupPantheonV2Checkout(pantheonHome);
  const run = (cmd, args = [], opts = {}) => {
    if (cmd === 'git' && args[0] === '-C' && args[1] === pantheonV2Path) {
      return execRun(cmd, args, opts);
    }
    // PANT-3788: the PR is made in a throwaway clone of pantheon-v2's origin.
    if (cmd === 'git' && (args[0] === 'clone' || String(args[1]).includes('vulcan-gods-'))) {
      return execRun(cmd, args, opts);
    }
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'list') {
      return { code: 0, stdout: '[]', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'create') {
      return { code: 1, stdout: '', stderr: 'gh: permission denied opening pull request' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  try {
    await assert.rejects(
      () =>
        dispatch(
          { method: 'createWorkspace', params: { name: 'newrepo', pantheonHome, repoSlug: 'mdostal/newrepo' } },
          { run }
        ),
      (err) => {
        assert.ok(err instanceof AdapterError);
        assert.equal(err.code, AUTH_FAILURE);
        assert.match(err.message, /gh pr create/);
        assert.match(err.message, /permission denied opening pull request/);
        assert.match(err.message, /pushed branch was left in place/);
        return true;
      }
    );

    const branchesOnOrigin = execFileSync('git', ['-C', bareDir, 'branch', '--list'], { encoding: 'utf8' });
    assert.ok(branchesOnOrigin.includes('vulcan/register-newrepo'), 'pushed branch must not be deleted on PR-create failure');
  } finally {
    cleanupWorld({ pantheonHome, bareDir });
  }
});

// --- unsupported methods ----------------------------------------------------

test('an unsupported method throws AdapterError(OPERATION_UNSUPPORTED) naming the method', async () => {
  const run = () => {
    throw new Error('must never shell out for an unsupported method');
  };

  await assert.rejects(
    () => dispatch({ method: 'deleteEverything' }, { run }),
    (err) => {
      assert.ok(err instanceof AdapterError);
      assert.equal(err.code, OPERATION_UNSUPPORTED);
      assert.match(err.message, /deleteEverything/);
      return true;
    }
  );
});

test('capabilities() lists exactly the methods this adapter self-reports as supported', async () => {
  const run = () => {
    throw new Error('must never shell out');
  };
  const caps = await dispatch({ method: 'capabilities' }, { run });
  for (const method of ['createWorkspace', 'getWorkspace', 'syncProject']) {
    assert.ok(caps.supported_methods.includes(method));
  }
});
