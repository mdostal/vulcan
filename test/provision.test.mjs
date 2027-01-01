import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import yaml from 'js-yaml';

const TEST_CORE_API_URL = 'http://core-api.test:3000';
const TEST_CALLER_TOKEN = 'vulcan-test-caller-token';
process.env.PANTHEON_API_URL = TEST_CORE_API_URL;
process.env.PANTHEON_CALLER_TOKEN = TEST_CALLER_TOKEN;
// PANT-3790: the issues-webhook steps are planned only when this is set.
delete process.env.PANTHEON_WEBHOOK_URL;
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
  visionScaffoldYaml,
  pantheonV2CheckoutPath,
  GODS_YAML_RELPATH,
  checkGodsYamlRegistered,
  dispatchAgentName,
  multicaProjectTitle,
  parseMulticaProjectList,
  findMulticaProjectByTitle,
  DEFAULT_REFERENCE_AGENT,
  substituteRepoName,
  repoScriptPath,
  resolveGateSteps,
  verifyPushedGodEntry,
  dispatchAgentProblems,
  resolveDispatchAgentModel,
  storyTicketsDetail,
  kickoffStoryTickets
} from '../lib/provision.mjs';
import { writeMetaEntry } from '../lib/meta-manifest.mjs';
import { run as execRun } from '../lib/exec.mjs';
import {
  readGodsYaml,
  hasGodEntry,
  buildGodEntry,
  appendGodEntryText,
  oneLineRole
} from '../lib/gods-yaml.mjs';
import { fileURLToPath } from 'node:url';
import { mkMulticaHome } from './helpers/multica-home.mjs';
import { branchesReply } from './helpers/gh-branches.mjs';

// The host may set VULCAN_MULTICA_PROFILE; these tests pin the profile themselves.
delete process.env.VULCAN_MULTICA_PROFILE;

const MULTICA_HOME = mkMulticaHome('test');

// PANT-1310: commented registry fixture (same layout as pantheon-v2's real
// pantheon.gods.yaml) and the exact text register-gods-yaml must produce.
const GODS_FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const COMMENTED_GODS_YAML = fs.readFileSync(path.join(GODS_FIXTURES, 'pantheon.gods.yaml'), 'utf8');
const COMMENTED_GODS_YAML_WITH_NEWREPO = fs.readFileSync(
  path.join(GODS_FIXTURES, 'pantheon.gods.with-newrepo.yaml'),
  'utf8'
);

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

/** A fake runHttp() that answers Mnemosyne's GET /scopes existence check
 * (register-mnemosyne-scope's idempotency probe) with 200 and a `scopes` map
 * that already contains every repo name these tests probe. Used by tests that exercise a
 * DIFFERENT --pantheon-home-gated step and want register-mnemosyne-scope
 * pre-satisfied/out of their plan -- same "isolate to exactly one step"
 * pattern as the meta-manifest pre-recorded 'done' items used elsewhere in
 * this suite (e.g. setupPantheonLinkWorld's 'register-gods-yaml': 'done'). */
const fakeMnemosyneRunHttp = async () => ({
  code: 200,
  stdout: JSON.stringify({
    scopes: {
      newrepo: 'repo_newrepo',
      auriga: 'repo_auriga',
      vulcan: 'repo_vulcan',
      other: 'repo_other',
      x: 'repo_x'
    }
  }),
  stderr: ''
});

/** A GET /scopes response body whose `scopes` map holds exactly `names`. */
function scopesBody(...names) {
  return JSON.stringify({
    god: 'mnemosyne',
    scopes: Object.fromEntries(names.map((n) => [n, `repo_${n}`]))
  });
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
    hasVisionScaffold: false,
    inMulticaRegistry: false,
    inMeta: false
  }).map((p) => p.step);
  assert.deepEqual(steps, [
    'create-github-repo',
    'seed-default-branch',
    'seed-dev-branch',
    'clone-local',
    'scaffold-update-contract',
    'configure-branch-policy',
    'register-multica',
    'record-meta',
    'setup-branding',
    'setup-vision',
    'plan-product-ui'
  ]);
});

test('planProvision: fully-provisioned repo only refreshes (plus branding)', () => {
  const steps = planProvision({
    repoExists: true,
    hasDefaultBranch: true,
    hasDevBranch: true,
    hasBranchPolicy: true,
    hasLocalCheckout: true,
    hasVisionScaffold: true,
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
    hasVisionScaffold: false,
    inMulticaRegistry: false,
    inMeta: false
  }).map((p) => p.step);
  assert.deepEqual(steps, [
    'seed-default-branch',
    'seed-dev-branch',
    'clone-local',
    'scaffold-update-contract',
    'configure-branch-policy',
    'register-multica',
    'record-meta',
    'setup-branding',
    'setup-vision',
    'plan-product-ui'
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
      hasVisionScaffold: true,
      inMulticaRegistry: false,
      inMeta: true
    },
    { noSeed: true }
  ).map((p) => p.step);
  // main doesn't exist and --no-seed means it won't get seeded this run
  // either, so there's nothing for dev to branch off of — seed-dev-branch
  // is skipped right along with seed-default-branch. hasBranchPolicy and
  // hasVisionScaffold are set true here so this test stays isolated to
  // --no-seed's own skip logic.
  assert.deepEqual(steps, ['fetch-local', 'register-multica', 'setup-branding']);
});

test('planProvision: --kickoff appends hive wiring then story tickets (after setup-branding)', () => {
  const steps = planProvision(
    {
      repoExists: true,
      hasDefaultBranch: true,
      hasDevBranch: true,
      hasBranchPolicy: true,
      hasLocalCheckout: true,
      hasVisionScaffold: true,
      inMulticaRegistry: true,
      inMeta: true
    },
    { kickoff: true }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local', 'setup-branding', 'hive-wiring', 'story-tickets']);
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
  const steps = planProvision(
    {
      repoExists: true,
      hasDefaultBranch: true,
      hasDevBranch: false,
      hasBranchPolicy: true,
      hasLocalCheckout: true,
      hasVisionScaffold: true,
      inMulticaRegistry: true,
      inMeta: true
    },
    { noBrand: true }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['seed-dev-branch', 'fetch-local']);
});

test('planProvision: dev already exists -> seed-dev-branch is not planned (idempotent)', () => {
  const steps = planProvision(
    {
      repoExists: true,
      hasDefaultBranch: true,
      hasDevBranch: true,
      hasBranchPolicy: true,
      hasLocalCheckout: true,
      hasVisionScaffold: true,
      inMulticaRegistry: true,
      inMeta: true
    },
    { noBrand: true }
  ).map((p) => p.step);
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
      hasVisionScaffold: true,
      inMulticaRegistry: true,
      inMeta: true
    },
    { noBrand: true }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local']);
  assert.ok(!steps.includes('setup-branding'));
});

// --- planProvision / probeState: p-09 meta-manifest item-status map ------

test('planProvision: setup-branding skipped when state.hasBranding is already true (manifest says done or pending-decision)', () => {
  const steps = planProvision({
    repoExists: true,
    hasDefaultBranch: true,
    hasDevBranch: true,
    hasBranchPolicy: true,
    hasLocalCheckout: true,
    hasVisionScaffold: true,
    inMulticaRegistry: true,
    inMeta: true,
    hasBranding: true // e.g. a previously-recorded 'pending-decision' or 'done'
  }).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local']);
  assert.ok(!steps.includes('setup-branding'));
});

test('probeState(): hasBranding is true (and brandingStatus is pending-decision) when the manifest has an open, unresolved setup-branding decision', async () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-branding-pending-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-branding-pending-meta-'));
  const manifest = writeMetaEntry(
    metaEntryYaml('mdostal/newrepo', { description: 'test repo' }),
    'mdostal/newrepo',
    { items: { 'setup-branding': 'pending-decision' } }
  );
  fs.writeFileSync(path.join(metaRepo, 'repos.yaml'), manifest);
  // setup-branding has no live check at all — the manifest is the only
  // signal, so `run` here never needs to answer anything branding-related.
  const run = () => ({ code: 0, stdout: '', stderr: '' });

  try {
    const state = await probeState('mdostal/newrepo', { run, codeRoot, metaRepo });
    assert.equal(state.brandingStatus, 'pending-decision');
    assert.equal(state.hasBranding, true);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test('probeState(): hasBranding is false when the repo has no meta entry at all yet', async () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-branding-absent-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-branding-absent-meta-'));
  fs.writeFileSync(path.join(metaRepo, 'repos.yaml'), 'repos:\n');
  const run = () => ({ code: 0, stdout: '', stderr: '' });

  try {
    const state = await probeState('mdostal/newrepo', { run, codeRoot, metaRepo });
    assert.equal(state.brandingStatus, 'missing');
    assert.equal(state.hasBranding, false);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test('probeState(): manifest fallback — hasDevBranch stays true via the item-status map even when the live branches check cannot see it', async () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-fallback-dev-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-fallback-dev-meta-'));
  const manifest = writeMetaEntry(
    metaEntryYaml('mdostal/newrepo', { description: 'test repo' }),
    'mdostal/newrepo',
    { items: { 'seed-dev-branch': 'done' } }
  );
  fs.writeFileSync(path.join(metaRepo, 'repos.yaml'), manifest);

  const run = (cmd, args = []) => {
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return { code: 0, stdout: '{"name":"newrepo"}', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api') {
      // Live signal says dev is absent (simulating the live check being
      // unavailable/stale/wrong) — the manifest's recorded 'done' status is
      // what must carry this, proving the fallback path is real, not dead
      // code.
      if (String(args[1]).includes('/branches')) return branchesReply(args, ['main']);
      return { code: 0, stdout: '[{"name":"main"}]', stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  try {
    const state = await probeState('mdostal/newrepo', { run, codeRoot, metaRepo });
    assert.equal(state.hasDevBranch, true, 'manifest-recorded done must fall back to true');
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test('probeState(): malformed meta manifest degrades to every tracked item missing (not crashing), live checks unaffected', async () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-malformed-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-malformed-meta-'));
  // Deliberately garbled: unbalanced braces/brackets, a stray null byte, and
  // a line that merely LOOKS like our entry format without being one.
  fs.writeFileSync(
    path.join(metaRepo, 'repos.yaml'),
    '{{{ not: yaml ::: [[[ - name unbalanced "quotes\n\x00\n  - name newrepo (no colon, not a real entry)\n'
  );

  const run = (cmd, args = []) => {
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return { code: 0, stdout: '{"name":"newrepo"}', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api') {
      if (String(args[1]).includes('/branches')) return branchesReply(args, ['main', 'dev']);
      return { code: 0, stdout: '[{"name":"main"},{"name":"dev"}]', stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  try {
    await assert.doesNotReject(() => probeState('mdostal/newrepo', { run, codeRoot, metaRepo }));
    const state = await probeState('mdostal/newrepo', { run, codeRoot, metaRepo });
    assert.equal(state.metaEntry, null);
    assert.equal(state.hasBranding, false);
    assert.equal(state.brandingStatus, 'missing');
    assert.equal(state.inMeta, false);
    // Live gh-backed checks must be completely unaffected by the garbage file.
    assert.equal(state.hasDevBranch, true);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test("probeState(): unreadable meta repo path (no repos.yaml at all) degrades exactly like today's pre-p-09 behavior", async () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-nofile-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-nofile-meta-'));
  // No repos.yaml written at all in this metaRepo dir.
  const run = (cmd, args = []) => {
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return { code: 0, stdout: '{"name":"newrepo"}', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api') {
      if (String(args[1]).includes('/branches')) return branchesReply(args, ['main']);
      return { code: 0, stdout: '[{"name":"main"}]', stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  try {
    const state = await probeState('mdostal/newrepo', { run, codeRoot, metaRepo });
    assert.equal(state.inMeta, false);
    assert.equal(state.metaEntry, null);
    assert.equal(state.hasBranding, false);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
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
      hasVisionScaffold: true,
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
      hasVisionScaffold: true,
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
      hasVisionScaffold: true,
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
  // PANT-891: the real CLI flag is --description (never --body), and the
  // dispatch targets the same --profile as every other provision call --
  // none here, so the CLI's default config (PANT-1312).
  assert.ok(runCalls[0].args.includes('--description'));
  assert.ok(!runCalls[0].args.includes('--body'));
  assert.ok(!runCalls[0].args.includes('--profile'));
  assert.equal(runHttpCalls.length, 1);
  assert.equal(runHttpCalls[0].url, `${TEST_CORE_API_URL}/api/consus/decisions`);
  assert.deepEqual(runHttpCalls[0].opts.headers, { Authorization: `Bearer ${TEST_CALLER_TOKEN}` });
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
      [
        'create-github-repo',
        'clone-local',
        'configure-branch-policy',
        'register-multica',
        'record-meta',
        'setup-vision',
        'plan-product-ui'
      ]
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
  fs.mkdirSync(path.join(codeRoot, 'newrepo', '.pHive'), { recursive: true });
  fs.writeFileSync(
    path.join(codeRoot, 'newrepo', '.pHive', 'project-profile.yaml'),
    'project_name: newrepo\n'
  );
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
      if (String(args[1]).includes('/branches')) return branchesReply(args, ['main', 'dev']);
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
    assert.ok(!issueCall.args.includes('--body'));
    assert.ok(!issueCall.args.includes('--profile'));

    assert.equal(runHttpCalls.length, 1);
    assert.equal(runHttpCalls[0].url, `${TEST_CORE_API_URL}/api/consus/decisions`);
    assert.deepEqual(runHttpCalls[0].opts.headers, {
      Authorization: `Bearer ${TEST_CALLER_TOKEN}`
    });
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
  fs.mkdirSync(path.join(codeRoot, 'newrepo', '.pHive'), { recursive: true });
  fs.writeFileSync(
    path.join(codeRoot, 'newrepo', '.pHive', 'project-profile.yaml'),
    'project_name: newrepo\n'
  );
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
      if (String(args[1]).includes('/branches')) return branchesReply(args, ['main', 'dev']);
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

test('probeState(): hasDevBranch is true when the branches list includes dev', async () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-dev-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-dev-meta-'));
  const run = (cmd, args = []) => {
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return { code: 0, stdout: '{"name":"newrepo"}', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api') {
      if (String(args[1]).includes('/branches')) return branchesReply(args, ['main', 'dev']);
      return { code: 0, stdout: '[{"name":"main"},{"name":"dev"}]', stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  try {
    const state = await probeState('mdostal/newrepo', { run, codeRoot, metaRepo });
    assert.equal(state.hasDefaultBranch, true);
    assert.equal(state.hasDevBranch, true);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test('probeState(): hasDevBranch is false when dev is absent from the branches list', async () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-nodev-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-nodev-meta-'));
  const run = (cmd, args = []) => {
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return { code: 0, stdout: '{"name":"newrepo"}', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api') {
      if (String(args[1]).includes('/branches')) return branchesReply(args, ['main']);
      return { code: 0, stdout: '[{"name":"main"}]', stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  try {
    const state = await probeState('mdostal/newrepo', { run, codeRoot, metaRepo });
    assert.equal(state.hasDefaultBranch, true);
    assert.equal(state.hasDevBranch, false);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

// PANT-3792: the working branch is probed by name, never read off the first
// page (30) of the branches list.
const pageBreakingBranches = (extra) => [
  'main',
  ...Array.from({ length: 169 }, (_, i) => `feature-${String(i).padStart(3, '0')}`),
  ...extra
];

test('PANT-3792 probeState(): dev past the first 30 branches is still found', async () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-many-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-many-meta-'));
  const names = pageBreakingBranches(['dev']);
  const run = (cmd, args = []) => {
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return { code: 0, stdout: '{"name":"newrepo"}', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api' && String(args[1]).includes('/branches')) {
      return branchesReply(args, names);
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  try {
    const state = await probeState('mdostal/newrepo', { run, codeRoot, metaRepo });
    assert.equal(state.hasDevBranch, true);
    assert.equal(state.workingBranch, 'dev');
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test('PANT-3792 provision(): a repo on development gets no seed-dev-branch', async () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-provision-development-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-provision-development-meta-'));
  fs.writeFileSync(
    path.join(metaRepo, 'repos.yaml'),
    metaEntryYaml('mdostal/newrepo', { description: 'test repo' })
  );
  const names = pageBreakingBranches(['development']);
  const run = (cmd, args = []) => {
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return { code: 0, stdout: '{"name":"newrepo"}', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api' && String(args[1]).includes('/branches')) {
      return branchesReply(args, names);
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  try {
    const state = await probeState('mdostal/newrepo', { run, codeRoot, metaRepo });
    assert.equal(state.workingBranch, 'development');
    assert.equal(state.hasDevBranch, true, 'hasDevBranch means "has its working branch"');
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      dry: true
    });
    assert.ok(!rep.plan.some((p) => p.step === 'seed-dev-branch'), JSON.stringify(rep.plan));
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
  fs.mkdirSync(path.join(codeRoot, 'newrepo', '.pHive'), { recursive: true });
  fs.writeFileSync(
    path.join(codeRoot, 'newrepo', '.pHive', 'project-profile.yaml'),
    'project_name: newrepo\n'
  );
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
      if (String(args[1]).includes('/branches')) return branchesReply(args, ['main']);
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
    assert.equal(
      devResult.ok,
      true,
      `expected seed-dev-branch to succeed, got ${JSON.stringify(devResult)}`
    );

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
      gitCalls.some(
        (a) => a.includes('push') && a.includes('-u') && a.includes('origin') && a.includes('dev')
      ),
      'expected a git push -u origin dev call'
    );
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

// --- probeState(): hasBranchPolicy -----------------------------------------

test('probeState(): hasBranchPolicy is true when all four settings already match', async () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-policy-match-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-policy-match-meta-'));
  const run = (cmd, args = []) => {
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return { code: 0, stdout: '{"name":"newrepo"}', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api' && String(args[1] || '').includes('/branches')) {
      return branchesReply(args, ['main', 'dev']);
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
    const state = await probeState('mdostal/newrepo', { run, codeRoot, metaRepo });
    assert.equal(state.hasBranchPolicy, true);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test('probeState(): hasBranchPolicy is false when a setting does not match (e.g. rebase merge still allowed)', async () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-policy-mismatch-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-policy-mismatch-meta-'));
  const run = (cmd, args = []) => {
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return { code: 0, stdout: '{"name":"newrepo"}', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api' && String(args[1] || '').includes('/branches')) {
      return branchesReply(args, ['main', 'dev']);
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
    const state = await probeState('mdostal/newrepo', { run, codeRoot, metaRepo });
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
 * (same isolation pattern as the setup-branding tests above). The vision
 * scaffold is pre-seeded too, so setup-vision never joins this plan. */
function setupConfigureBranchPolicyWorld({ patchResponse, prListResponse, prCreateResponse } = {}) {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-provision-policy-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-provision-policy-meta-'));
  const local = path.join(codeRoot, 'newrepo');
  fs.mkdirSync(path.join(local, '.git'), { recursive: true });
  fs.mkdirSync(path.join(local, '.pHive'), { recursive: true });
  fs.writeFileSync(path.join(local, '.pHive', 'project-profile.yaml'), 'project_name: newrepo\n');
  fs.writeFileSync(
    path.join(metaRepo, 'repos.yaml'),
    metaEntryYaml('mdostal/newrepo', { description: 'test repo' })
  );

  const gitCalls = [];
  const ghApiCalls = [];
  const ghCalls = [];
  const run = (cmd, args = []) => {
    if (cmd === 'gh' && args[0] === 'pr') {
      ghCalls.push(args);
      if (args[1] === 'list') return prListResponse || { code: 0, stdout: '[]', stderr: '' };
      if (args[1] === 'create') return prCreateResponse || { code: 0, stdout: '', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return { code: 0, stdout: '{"name":"newrepo"}', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api' && String(args[1] || '').includes('/branches')) {
      return branchesReply(args, ['main', 'dev']);
    }
    if (
      cmd === 'gh' &&
      args[0] === 'api' &&
      args[1] === 'repos/mdostal/newrepo' &&
      !args.includes('-X')
    ) {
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

  return { codeRoot, metaRepo, local, run, gitCalls, ghApiCalls, ghCalls };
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

// --- provision(): configure-branch-policy writes no workflows --------------
// PANT-2260: GitHub Actions is not used. configure-branch-policy applies the
// merge-button settings and nothing else: no clone, no branch, no PR, and no
// path under .github/workflows anywhere in what it runs.

test('provision(): configure-branch-policy only PATCHes settings and never writes .github/workflows', async () => {
  const { codeRoot, metaRepo, local, run, gitCalls, ghApiCalls, ghCalls } =
    setupConfigureBranchPolicyWorld();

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
    assert.doesNotMatch(policyResult.detail, /scaffold|workflow/i);
    assert.equal(ghApiCalls.length, 1, 'exactly the settings PATCH');
    assert.deepEqual(ghCalls, [], 'no PR listed or opened');
    assert.ok(
      !gitCalls.some((a) => a[0] === 'clone' || a.includes('push') || a.includes('commit'))
    );
    const everyArg = [...gitCalls, ...ghApiCalls].flat().join('\n');
    assert.doesNotMatch(everyArg, /\.github\/workflows/);
    assert.ok(!fs.existsSync(path.join(local, '.github')));
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test('no code in lib/ refers to .github/workflows except the workflows probe and removal', () => {
  const libDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib');
  for (const name of fs.readdirSync(libDir).filter((n) => n.endsWith('.mjs'))) {
    const text = fs.readFileSync(path.join(libDir, name), 'utf8');
    for (const m of text.matchAll(/\.github\/workflows/g)) {
      const line = text.slice(text.lastIndexOf('\n', m.index) + 1, text.indexOf('\n', m.index));
      const isComment = /^\s*(\/\/|\*)/.test(line);
      // maintain.mjs and workflows.mjs read the files (gh api GET) to classify
      // them as drift; workflows.mjs also `git rm`s them in nurse's removal PR.
      // Neither ever writes a workflow.
      assert.ok(
        isComment || name === 'maintain.mjs' || name === 'workflows.mjs',
        `${name}: unexpected .github/workflows reference: ${line.trim()}`
      );
    }
  }
});

// --- probeState(): hasVisionScaffold ---------------------------------------

test('probeState(): hasVisionScaffold is false when .pHive/project-profile.yaml is absent', async () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-vision-absent-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-vision-absent-meta-'));
  fs.mkdirSync(path.join(codeRoot, 'newrepo', '.git'), { recursive: true });
  const run = () => ({ code: 0, stdout: '', stderr: '' });

  try {
    const state = await probeState('mdostal/newrepo', { run, codeRoot, metaRepo });
    assert.equal(state.hasLocalCheckout, true);
    assert.equal(state.hasVisionScaffold, false);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test('probeState(): hasVisionScaffold is true when .pHive/project-profile.yaml already exists on disk', async () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-vision-present-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-vision-present-meta-'));
  const local = path.join(codeRoot, 'newrepo');
  fs.mkdirSync(path.join(local, '.git'), { recursive: true });
  fs.mkdirSync(path.join(local, '.pHive'), { recursive: true });
  fs.writeFileSync(path.join(local, '.pHive', 'project-profile.yaml'), 'project_name: newrepo\n');
  const run = () => ({ code: 0, stdout: '', stderr: '' });

  try {
    const state = await probeState('mdostal/newrepo', { run, codeRoot, metaRepo });
    assert.equal(state.hasVisionScaffold, true);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

// --- planProvision: setup-vision -------------------------------------------

test('planProvision: setup-vision planned when local checkout exists and scaffold is absent', () => {
  const steps = planProvision(
    {
      repoExists: true,
      hasDefaultBranch: true,
      hasDevBranch: true,
      hasBranchPolicy: true,
      hasLocalCheckout: true,
      hasVisionScaffold: false,
      inMulticaRegistry: true,
      inMeta: true
    },
    { noBrand: true }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local', 'setup-vision', 'plan-product-ui']);
});

test('planProvision: setup-vision skipped when the scaffold already exists (idempotent)', () => {
  const steps = planProvision(
    {
      repoExists: true,
      hasDefaultBranch: true,
      hasDevBranch: true,
      hasBranchPolicy: true,
      hasLocalCheckout: true,
      hasVisionScaffold: true,
      inMulticaRegistry: true,
      inMeta: true
    },
    { noBrand: true }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local']);
  assert.ok(!steps.includes('setup-vision'));
});

test('planProvision: setup-vision is still planned for a fresh checkout (will exist after clone-local this run)', () => {
  const steps = planProvision(
    {
      repoExists: true,
      hasDefaultBranch: true,
      hasDevBranch: true,
      hasBranchPolicy: true,
      hasLocalCheckout: false,
      hasVisionScaffold: false,
      inMulticaRegistry: true,
      inMeta: true
    },
    { noBrand: true }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['clone-local', 'setup-vision', 'plan-product-ui']);
});

// --- provision(): setup-vision step -----------------------------------------

/** Shared fake-world builder for the setup-vision execution tests below:
 * repo/branches/policy/multica/meta are all already fully provisioned, so
 * the plan isolates to ['fetch-local', 'setup-vision'] (same isolation
 * pattern as setupConfigureBranchPolicyWorld above) -- except this world
 * deliberately leaves .pHive/project-profile.yaml absent. */
function setupSetupVisionWorld() {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-provision-vision-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-provision-vision-meta-'));
  const local = path.join(codeRoot, 'newrepo');
  fs.mkdirSync(path.join(local, '.git'), { recursive: true });
  fs.writeFileSync(
    path.join(metaRepo, 'repos.yaml'),
    metaEntryYaml('mdostal/newrepo', { description: 'test repo' })
  );

  const run = (cmd, args = []) => {
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return { code: 0, stdout: '{"name":"newrepo"}', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api' && String(args[1] || '').includes('/branches')) {
      return branchesReply(args, ['main', 'dev']);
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
    if (cmd === 'multica' && args.includes('list')) {
      return { code: 0, stdout: JSON.stringify(['mdostal/newrepo']), stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  return { codeRoot, metaRepo, local, run };
}

test('provision(): setup-vision writes the exact expected YAML shape into the target checkout', async () => {
  const { codeRoot, metaRepo, local, run } = setupSetupVisionWorld();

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
      ['fetch-local', 'setup-vision', 'plan-product-ui']
    );

    const visionResult = rep.results.find((r) => r.step === 'setup-vision');
    assert.equal(visionResult.ok, true);

    const profilePath = path.join(local, '.pHive', 'project-profile.yaml');
    assert.ok(fs.existsSync(profilePath), 'expected project-profile.yaml to be written');

    const parsed = yaml.load(fs.readFileSync(profilePath, 'utf8'));
    assert.deepEqual(parsed, {
      project_name: 'newrepo',
      type: 'greenfield',
      kind: 'product',
      north_star: {
        goal: 'unknown',
        audience: 'unknown',
        expected_scale: 'unknown',
        pain_points: 'unknown'
      },
      product_standard: {
        ui: 'unknown',
        runs_alone: 'unknown',
        download: 'unknown',
        links_optional: 'unknown',
        connections: 'unknown',
        exempt_reason: ''
      },
      installed: {
        real_app: 'unknown',
        stays: 'unknown',
        no_fixed_port: 'unknown',
        updates_itself: 'unknown',
        finds_others: 'unknown',
        data_separate: 'unknown',
        says_what_it_is: 'unknown'
      },
      local_names: {
        name: 'newrepo',
        tailnet: 'identity'
      }
    });
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

// --- provision(): plan-product-ui (PANT-3799) ---------------------------------

test('provision(): a new product with no declared UI gets a planning ticket, filed once', async () => {
  const { codeRoot, metaRepo, run: baseRun } = setupSetupVisionWorld();
  const creates = [];
  const run = (cmd, args = []) => {
    if (cmd === 'multica' && args[0] === 'issue' && args[1] === 'create') {
      creates.push(args);
      return { code: 0, stdout: '{"id":"t-1"}', stderr: '' };
    }
    return baseRun(cmd, args);
  };
  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true
    });
    const planned = rep.results.find((r) => r.step === 'plan-product-ui');
    assert.equal(planned.ok, true);
    assert.equal(creates.length, 1);
    const title = creates[0][creates[0].indexOf('--title') + 1];
    const body = creates[0][creates[0].indexOf('--description') + 1];
    assert.match(title, /^\[plan\] mdostal\/newrepo: plan the full UI/);
    assert.match(body, /a planning ticket, not generated code/);
    assert.match(body, /runs on its own, with its own local store/);

    const again = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true
    });
    assert.ok(
      !again.plan.some((p) => p.step === 'plan-product-ui'),
      'filed once, not on every rerun'
    );
    assert.equal(creates.length, 1);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test('planProvision: no UI planning ticket when the UI is declared, for exempt repos, or with noUiPlan', () => {
  const state = {
    repoExists: false,
    hasDefaultBranch: false,
    hasDevBranch: false,
    hasBranchPolicy: false,
    hasLocalCheckout: false,
    hasVisionScaffold: false,
    inMulticaRegistry: false,
    inMeta: false
  };
  const steps = (s, o = {}) => planProvision(s, { noBrand: true, ...o }).map((p) => p.step);
  assert.ok(steps(state).includes('plan-product-ui'));
  assert.ok(!steps({ ...state, hasUiPlan: true }).includes('plan-product-ui'));
  assert.ok(!steps(state, { noUiPlan: true }).includes('plan-product-ui'));
  // An existing repo with its profile already in place is not a new product:
  // `vulcan maintain` reports its standard instead.
  assert.ok(
    !steps({
      ...state,
      repoExists: true,
      hasDefaultBranch: true,
      hasLocalCheckout: true,
      hasVisionScaffold: true
    }).includes('plan-product-ui')
  );
});

test('probeState(): a profile that declares the UI (or exempts the repo) needs no planning ticket', async () => {
  const { codeRoot, metaRepo, local, run } = setupSetupVisionWorld();
  const profilePath = path.join(local, '.pHive', 'project-profile.yaml');
  fs.mkdirSync(path.dirname(profilePath), { recursive: true });
  try {
    fs.writeFileSync(profilePath, 'kind: product\nproduct_standard:\n  ui: unknown\n');
    assert.equal(
      (await probeState('mdostal/newrepo', { run, codeRoot, metaRepo })).hasUiPlan,
      false
    );
    fs.writeFileSync(profilePath, 'kind: product\nproduct_standard:\n  ui: "planned: PANT-9"\n');
    assert.equal(
      (await probeState('mdostal/newrepo', { run, codeRoot, metaRepo })).hasUiPlan,
      true
    );
    fs.writeFileSync(profilePath, 'kind: library\nproduct_standard:\n  exempt_reason: SDK\n');
    assert.equal(
      (await probeState('mdostal/newrepo', { run, codeRoot, metaRepo })).hasUiPlan,
      true
    );
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test('provision(): setup-vision never overwrites an existing project-profile.yaml, even hand-edited real content', async () => {
  const { codeRoot, metaRepo, local, run } = setupSetupVisionWorld();
  const profileDir = path.join(local, '.pHive');
  const profilePath = path.join(profileDir, 'project-profile.yaml');
  fs.mkdirSync(profileDir, { recursive: true });
  const handEdited =
    'project_name: newrepo\ntype: greenfield\nnorth_star:\n  goal: Ship the thing\n  audience: Everyone\n  expected_scale: 1000 users\n  pain_points: Too slow\n';
  fs.writeFileSync(profilePath, handEdited);

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true
    });

    // probeState already saw the scaffold -- setup-vision isn't even planned.
    assert.ok(!rep.plan.some((p) => p.step === 'setup-vision'));
    assert.equal(fs.readFileSync(profilePath, 'utf8'), handEdited);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test('provision(): setup-vision executor re-checks the filesystem right before writing (defensive against stale state)', async () => {
  const { codeRoot, metaRepo, local, run: baseRun } = setupSetupVisionWorld();
  const profilePath = path.join(local, '.pHive', 'project-profile.yaml');
  const racedInContent =
    'project_name: newrepo\ntype: greenfield\nnorth_star:\n  goal: raced-in content\n  audience: unknown\n  expected_scale: unknown\n  pain_points: unknown\n';

  // Simulate another process writing the real file in between probeState()
  // (which saw it absent, so setup-vision got planned) and setup-vision's
  // own turn in the switch -- right when fetch-local, the step immediately
  // before it in this plan, runs.
  const run = (cmd, args = []) => {
    if (cmd === 'git' && args.includes('fetch')) {
      fs.mkdirSync(path.join(local, '.pHive'), { recursive: true });
      fs.writeFileSync(profilePath, racedInContent);
    }
    return baseRun(cmd, args);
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
      ['fetch-local', 'setup-vision', 'plan-product-ui']
    );
    const visionResult = rep.results.find((r) => r.step === 'setup-vision');
    assert.equal(visionResult.ok, true);
    assert.match(visionResult.detail, /already exists/);
    // Never overwritten -- still exactly the raced-in content.
    assert.equal(fs.readFileSync(profilePath, 'utf8'), racedInContent);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test('provision(): running setup-vision twice in a row is idempotent -- the second run never overwrites', async () => {
  const { codeRoot, metaRepo, local, run } = setupSetupVisionWorld();
  const profilePath = path.join(local, '.pHive', 'project-profile.yaml');

  try {
    const rep1 = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true
    });
    assert.ok(rep1.plan.some((p) => p.step === 'setup-vision'));
    const firstRunContent = fs.readFileSync(profilePath, 'utf8');

    const rep2 = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true
    });
    // Second run's probeState now sees the scaffold -- not even re-planned.
    assert.ok(!rep2.plan.some((p) => p.step === 'setup-vision'));
    assert.equal(fs.readFileSync(profilePath, 'utf8'), firstRunContent);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

// --- planProvision / probeState / provision(): link-pantheon-repos --------
// p-10: the first step of the Pantheon-integration layer. NEVER part of the
// default plan -- only runs when the operator opts in via --pantheon-home
// (opts.pantheonHome).

const FULLY_PROVISIONED_STATE = {
  repoExists: true,
  hasDefaultBranch: true,
  hasDevBranch: true,
  hasBranchPolicy: true,
  hasLocalCheckout: true,
  hasVisionScaffold: true,
  inMulticaRegistry: true,
  inMeta: true,
  // p-11: kept 'already satisfied' by default so the link-pantheon-repos-only
  // tests below stay isolated to exactly that step; the dedicated
  // register-gods-yaml tests further down override this back to false.
  hasGodsYamlEntry: true,
  // PANT-2260: the entry already carries gate_steps; the register-gate-steps
  // tests override this back to false.
  hasGateSteps: true,
  // p-12: same "already satisfied by default" shape as hasGodsYamlEntry
  // above — the dedicated create-multica-project tests further down
  // override this back to false.
  hasMulticaProject: true,
  // p-13: same "already satisfied by default" shape as hasGodsYamlEntry/
  // hasMulticaProject above — the dedicated register-mnemosyne-scope tests
  // further down override this back to false.
  hasMnemosyneScope: true,
  // p-14: same "already satisfied by default" shape as hasGodsYamlEntry/
  // hasMulticaProject/hasMnemosyneScope above — the dedicated
  // create-dispatch-agent tests further down override this back to false.
  hasDispatchAgent: true
};

test('planProvision: link-pantheon-repos entirely absent from the plan without --pantheon-home', () => {
  const steps = planProvision(
    { ...FULLY_PROVISIONED_STATE, hasPantheonLink: false, hasPantheonLinkConflict: false },
    { noBrand: true }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local']);
  assert.ok(!steps.includes('link-pantheon-repos'));
});

test('planProvision: link-pantheon-repos planned when --pantheon-home is set and no link exists yet', () => {
  const steps = planProvision(
    { ...FULLY_PROVISIONED_STATE, hasPantheonLink: false, hasPantheonLinkConflict: false },
    { noBrand: true, pantheonHome: '/tmp/pantheon-home' }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local', 'link-pantheon-repos']);
});

test('planProvision: link-pantheon-repos skipped when the correct symlink already exists (idempotent)', () => {
  const steps = planProvision(
    { ...FULLY_PROVISIONED_STATE, hasPantheonLink: true, hasPantheonLinkConflict: false },
    { noBrand: true, pantheonHome: '/tmp/pantheon-home' }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local']);
  assert.ok(!steps.includes('link-pantheon-repos'));
});

test('planProvision: link-pantheon-repos is NOT planned on conflict (a stale real path) -- surfaces as an execution-time error instead', () => {
  const steps = planProvision(
    { ...FULLY_PROVISIONED_STATE, hasPantheonLink: false, hasPantheonLinkConflict: true },
    { noBrand: true, pantheonHome: '/tmp/pantheon-home' }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local']);
  assert.ok(!steps.includes('link-pantheon-repos'));
});

test('probeState(): pantheon link flags stay false and unprobed when --pantheon-home is not set', async () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-pantheon-unset-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-pantheon-unset-meta-'));
  const run = () => ({ code: 0, stdout: '', stderr: '' });

  try {
    const state = await probeState('mdostal/newrepo', { run, codeRoot, metaRepo });
    assert.equal(state.hasPantheonLink, false);
    assert.equal(state.hasPantheonLinkConflict, false);
    assert.equal(state.pantheonLinkPath, null);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test('probeState(): hasPantheonLink is true when the expected path is a symlink resolving to the local checkout', async () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-pantheon-link-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-pantheon-link-meta-'));
  const pantheonHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-pantheon-link-home-'));
  const local = path.join(codeRoot, 'newrepo');
  fs.mkdirSync(local, { recursive: true });
  const reposDir = path.join(pantheonHome, 'pantheon-repos');
  fs.mkdirSync(reposDir, { recursive: true });
  fs.symlinkSync(local, path.join(reposDir, 'newrepo'));
  const run = () => ({ code: 0, stdout: '', stderr: '' });

  try {
    const state = await probeState('mdostal/newrepo', {
      run,
      codeRoot,
      metaRepo,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
    });
    assert.equal(state.hasPantheonLink, true);
    assert.equal(state.hasPantheonLinkConflict, false);
    assert.equal(state.pantheonLinkPath, path.join(reposDir, 'newrepo'));
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
    fs.rmSync(pantheonHome, { recursive: true, force: true });
  }
});

test('probeState(): hasPantheonLinkConflict is true when a real directory (not a symlink) already sits at the expected path', async () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-pantheon-conflict-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-pantheon-conflict-meta-'));
  const pantheonHome = fs.mkdtempSync(
    path.join(os.tmpdir(), 'vulcan-probe-pantheon-conflict-home-')
  );
  const local = path.join(codeRoot, 'newrepo');
  fs.mkdirSync(local, { recursive: true });
  const reposDir = path.join(pantheonHome, 'pantheon-repos');
  // A stale REAL directory, not a symlink -- the exact guard case.
  fs.mkdirSync(path.join(reposDir, 'newrepo'), { recursive: true });
  const run = () => ({ code: 0, stdout: '', stderr: '' });

  try {
    const state = await probeState('mdostal/newrepo', {
      run,
      codeRoot,
      metaRepo,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
    });
    assert.equal(state.hasPantheonLink, false);
    assert.equal(state.hasPantheonLinkConflict, true);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
    fs.rmSync(pantheonHome, { recursive: true, force: true });
  }
});

/** Shared fake-world builder for the link-pantheon-repos execution tests
 * below: repo/branches/policy/multica/meta/vision are all already fully
 * provisioned, so the plan isolates to ['fetch-local'] (plus
 * 'link-pantheon-repos' once --pantheon-home is passed in) -- same
 * isolation pattern as setupConfigureBranchPolicyWorld/setupSetupVisionWorld
 * above. Also mints a fresh, empty --pantheon-home temp dir per test. */
function setupPantheonLinkWorld() {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-provision-pantheon-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-provision-pantheon-meta-'));
  const pantheonHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-provision-pantheon-home-'));
  const local = path.join(codeRoot, 'newrepo');
  fs.mkdirSync(path.join(local, '.git'), { recursive: true });
  fs.mkdirSync(path.join(local, '.pHive'), { recursive: true });
  fs.writeFileSync(path.join(local, '.pHive', 'project-profile.yaml'), 'project_name: newrepo\n');
  // p-11: also pre-record register-gods-yaml as already 'done' so these
  // link-pantheon-repos-focused tests stay isolated to exactly that step
  // (register-gods-yaml is --pantheon-home-gated the same way, and would
  // otherwise also get planned here as a second, unrelated Pantheon-layer
  // step -- see the dedicated register-gods-yaml tests below for its own
  // coverage).
  fs.writeFileSync(
    path.join(metaRepo, 'repos.yaml'),
    writeMetaEntry(
      metaEntryYaml('mdostal/newrepo', { description: 'test repo' }),
      'mdostal/newrepo',
      {
        items: { 'register-gods-yaml': 'done', 'register-gate-steps': 'done' }
      }
    )
  );

  const run = (cmd, args = []) => {
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return { code: 0, stdout: '{"name":"newrepo"}', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api' && String(args[1] || '').includes('/branches')) {
      return branchesReply(args, ['main', 'dev']);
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
    if (cmd === 'multica' && args[0] === 'project' && args[1] === 'list') {
      // PANT-2110: the hasMulticaProject probe matches whole titles
      // case-insensitively -- pre-satisfy it with the reconciler-shaped
      // capitalised title so these link-pantheon-repos-focused tests stay
      // isolated to exactly that step.
      return {
        code: 0,
        stdout: JSON.stringify([{ id: 'proj-existing', title: 'Newrepo' }]),
        stderr: ''
      };
    }
    if (cmd === 'multica' && args.includes('list')) {
      // Generic catch-all: also answers `multica agent list` (p-14's
      // hasDispatchAgent probe) with this repo's own dispatch-agent name
      // already present, alongside the repo-registry/project-list entries
      // these link-pantheon-repos-focused tests already relied on -- same
      // "isolate to exactly one step" shape as the register-gods-yaml/
      // create-multica-project pre-satisfied defaults above.
      return { code: 0, stdout: JSON.stringify(['mdostal/newrepo', 'newrepo-build']), stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  return { codeRoot, metaRepo, pantheonHome, local, run };
}

function cleanupPantheonLinkWorld({ codeRoot, metaRepo, pantheonHome }) {
  fs.rmSync(codeRoot, { recursive: true, force: true });
  fs.rmSync(metaRepo, { recursive: true, force: true });
  fs.rmSync(pantheonHome, { recursive: true, force: true });
}

test('provision(): link-pantheon-repos is entirely absent from the plan without --pantheon-home', async () => {
  const world = setupPantheonLinkWorld();
  const { codeRoot, metaRepo, run } = world;

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true
      // no pantheonHome passed
    });
    assert.deepEqual(
      rep.plan.map((p) => p.step),
      ['fetch-local']
    );
    assert.ok(!rep.plan.some((p) => p.step === 'link-pantheon-repos'));
    assert.ok(!rep.results.some((r) => r.step === 'link-pantheon-repos'));
  } finally {
    cleanupPantheonLinkWorld(world);
  }
});

test('provision(): link-pantheon-repos creates a real symlink into <pantheon-home>/pantheon-repos when --pantheon-home is set', async () => {
  const world = setupPantheonLinkWorld();
  const { codeRoot, metaRepo, pantheonHome, local, run } = world;

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
    });

    assert.deepEqual(
      rep.plan.map((p) => p.step),
      ['fetch-local', 'link-pantheon-repos']
    );
    const linkResult = rep.results.find((r) => r.step === 'link-pantheon-repos');
    assert.equal(
      linkResult.ok,
      true,
      `expected link-pantheon-repos to succeed, got ${JSON.stringify(linkResult)}`
    );

    const expectedLink = path.join(pantheonHome, 'pantheon-repos', 'newrepo');
    assert.equal(fs.lstatSync(expectedLink).isSymbolicLink(), true);
    assert.equal(fs.readlinkSync(expectedLink), local);
  } finally {
    cleanupPantheonLinkWorld(world);
  }
});

test('provision(): link-pantheon-repos is not re-planned when the correct symlink already exists (idempotent)', async () => {
  const world = setupPantheonLinkWorld();
  const { codeRoot, metaRepo, pantheonHome, local, run } = world;
  const reposDir = path.join(pantheonHome, 'pantheon-repos');
  fs.mkdirSync(reposDir, { recursive: true });
  fs.symlinkSync(local, path.join(reposDir, 'newrepo'));

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
    });

    assert.deepEqual(
      rep.plan.map((p) => p.step),
      ['fetch-local']
    );
    assert.ok(!rep.results.some((r) => r.step === 'link-pantheon-repos'));
    assert.equal(rep.state.hasPantheonLink, true);
  } finally {
    cleanupPantheonLinkWorld(world);
  }
});

test('provision(): link-pantheon-repos is NOT planned when a real directory already sits at the target path (conflict), and it is left untouched', async () => {
  const world = setupPantheonLinkWorld();
  const { codeRoot, metaRepo, pantheonHome, run } = world;
  const reposDir = path.join(pantheonHome, 'pantheon-repos');
  const linkPath = path.join(reposDir, 'newrepo');
  // Stale real directory, not a symlink.
  fs.mkdirSync(linkPath, { recursive: true });
  fs.writeFileSync(path.join(linkPath, 'stale-real-file.txt'), 'pre-existing real content\n');

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
    });

    assert.deepEqual(
      rep.plan.map((p) => p.step),
      ['fetch-local']
    );
    assert.ok(!rep.plan.some((p) => p.step === 'link-pantheon-repos'));
    assert.equal(rep.state.hasPantheonLinkConflict, true);

    // Untouched -- still the pre-existing real directory and its content.
    const st = fs.lstatSync(linkPath);
    assert.equal(st.isSymbolicLink(), false);
    assert.equal(st.isDirectory(), true);
    assert.equal(
      fs.readFileSync(path.join(linkPath, 'stale-real-file.txt'), 'utf8'),
      'pre-existing real content\n'
    );
  } finally {
    cleanupPantheonLinkWorld(world);
  }
});

test('provision(): link-pantheon-repos executor re-checks before symlinking and refuses to touch a conflicting real directory that appears mid-run (defensive re-check)', async () => {
  const world = setupPantheonLinkWorld();
  const { codeRoot, metaRepo, pantheonHome, run: baseRun } = world;
  const reposDir = path.join(pantheonHome, 'pantheon-repos');
  const linkPath = path.join(reposDir, 'newrepo');

  // Simulate something else creating a real (non-symlink) directory at the
  // target path in between probeState() (which saw nothing there, so
  // link-pantheon-repos got planned) and the step's own turn in the switch
  // -- right when fetch-local, the step immediately before it in this plan,
  // runs. Proves the defensive re-check inside the executor itself -- not
  // just planProvision()'s own gate -- is what guards the real
  // fs.symlinkSync call from ever firing against a conflicting path.
  const run = (cmd, args = []) => {
    if (cmd === 'git' && args.includes('fetch')) {
      fs.mkdirSync(linkPath, { recursive: true });
      fs.writeFileSync(path.join(linkPath, 'stale-real-file.txt'), 'not a symlink target\n');
    }
    return baseRun(cmd, args);
  };

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
    });

    assert.deepEqual(
      rep.plan.map((p) => p.step),
      ['fetch-local', 'link-pantheon-repos']
    );
    const linkResult = rep.results.find((r) => r.step === 'link-pantheon-repos');
    assert.equal(
      linkResult.ok,
      false,
      'expected link-pantheon-repos to fail its defensive re-check'
    );
    assert.match(linkResult.detail, /refusing to touch/);
    assert.match(
      linkResult.detail,
      new RegExp(linkPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')),
      'error must name the exact conflicting path'
    );

    // Never deleted/overwritten -- still a real directory with its stale
    // file, never turned into (or replaced by) a symlink.
    const st = fs.lstatSync(linkPath);
    assert.equal(st.isSymbolicLink(), false);
    assert.equal(st.isDirectory(), true);
    assert.equal(
      fs.readFileSync(path.join(linkPath, 'stale-real-file.txt'), 'utf8'),
      'not a symlink target\n'
    );
  } finally {
    cleanupPantheonLinkWorld(world);
  }
});

// --- planProvision / probeState / provision(): register-gods-yaml ---------
// p-11: the epic's single highest-risk step -- a REAL cross-repo PR into
// pantheon-v2 (branch + push + `gh pr create`), --pantheon-home-gated same
// as link-pantheon-repos. Real local git plumbing (a real bare "origin" repo
// + a real working clone) is used for the git-command-heavy parts below --
// only `gh` (pr list/create) is faked, since that's the one real network
// boundary this step crosses. No real network/GitHub calls anywhere here.

test('planProvision: register-gods-yaml entirely absent from the plan without --pantheon-home', () => {
  const steps = planProvision(
    { ...FULLY_PROVISIONED_STATE, hasPantheonLink: true, hasGodsYamlEntry: false },
    { noBrand: true }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local']);
  assert.ok(!steps.includes('register-gods-yaml'));
});

test('planProvision: register-gods-yaml planned when --pantheon-home is set and no entry exists yet', () => {
  const steps = planProvision(
    { ...FULLY_PROVISIONED_STATE, hasPantheonLink: true, hasGodsYamlEntry: false },
    { noBrand: true, pantheonHome: '/tmp/pantheon-home' }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local', 'register-gods-yaml']);
});

test('planProvision: register-gods-yaml skipped when the entry is already registered (idempotent)', () => {
  const steps = planProvision(
    { ...FULLY_PROVISIONED_STATE, hasPantheonLink: true, hasGodsYamlEntry: true },
    { noBrand: true, pantheonHome: '/tmp/pantheon-home' }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local']);
  assert.ok(!steps.includes('register-gods-yaml'));
});

/** A real local git "cross-repo" world for register-gods-yaml: an actual
 * bare repo (a local filesystem path is a perfectly valid git remote --
 * never touches the network) seeded with an optional initial
 * pantheon.gods.yaml on `main`, then a real working clone at the EXACT path
 * register-gods-yaml expects: pantheonV2CheckoutPath(pantheonHome). */
function setupPantheonV2Checkout(pantheonHome, { initialGodsYaml, withDev = true } = {}) {
  const bareDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-p11-origin-'));
  // -b main on the bare repo itself too: without it, the bare repo's own
  // HEAD symref stays on whatever init.defaultBranch's ambient default is
  // (often 'master'), which never gets a branch pushed to it -- every clone
  // of it then warns "remote HEAD refers to nonexistent ref" and checks out
  // nothing, which breaks any later clone-then-push-to-main flow (as a
  // concurrent-registration simulation below does).
  execFileSync('git', ['init', '--quiet', '--bare', '-b', 'main', bareDir]);

  const seedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-p11-seed-'));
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

/** The host repo's own world (unrelated to pantheon-v2): already fully
 * provisioned so a provision() run isolates to just
 * ['fetch-local', 'register-gods-yaml'] -- same isolation pattern as
 * setupPantheonLinkWorld() above, plus a pre-existing correct
 * pantheon-repos symlink so link-pantheon-repos doesn't also get planned. */
function setupGodsYamlHostWorld(pantheonHome) {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-p11-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-p11-meta-'));
  const local = path.join(codeRoot, 'newrepo');
  fs.mkdirSync(path.join(local, '.git'), { recursive: true });
  fs.mkdirSync(path.join(local, '.pHive'), { recursive: true });
  fs.writeFileSync(path.join(local, '.pHive', 'project-profile.yaml'), 'project_name: newrepo\n');
  fs.writeFileSync(
    path.join(metaRepo, 'repos.yaml'),
    metaEntryYaml('mdostal/newrepo', { description: 'test repo' })
  );
  const reposDir = path.join(pantheonHome, 'pantheon-repos');
  fs.mkdirSync(reposDir, { recursive: true });
  fs.symlinkSync(local, path.join(reposDir, 'newrepo'));
  return { codeRoot, metaRepo, local };
}

/** Injected run(): real git for anything targeting pantheon-v2's checkout
 * (`git -C <pantheonV2Path> ...`), canned answers for the host repo's own
 * gh/multica probes (already fully provisioned, see setupGodsYamlHostWorld),
 * and a controllable fake for `gh pr list`/`gh pr create` -- the one real
 * network boundary register-gods-yaml crosses. */
function makeGodsYamlRun({
  pantheonV2Path,
  prList = () => [],
  prCreateUrl,
  onCall,
  hasVerifyScript = false
} = {}) {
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
    // PANT-2260: resolveGateSteps' probe for the repo's scripts/verify on dev.
    if (cmd === 'gh' && args[1] === 'repos/mdostal/newrepo/contents/scripts/verify?ref=dev') {
      return hasVerifyScript
        ? { code: 0, stdout: 'scripts/verify\n', stderr: '' }
        : { code: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' };
    }
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return { code: 0, stdout: '{"name":"newrepo"}', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api' && String(args[1] || '').includes('/branches')) {
      return branchesReply(args, ['main', 'dev']);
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
    if (cmd === 'multica' && args[0] === 'project' && args[1] === 'list') {
      // PANT-2110: whole-title case-insensitive match -- pre-satisfy the
      // hasMulticaProject probe with the reconciler-shaped capitalised title.
      return {
        code: 0,
        stdout: JSON.stringify([{ id: 'proj-existing', title: 'Newrepo' }]),
        stderr: ''
      };
    }
    if (cmd === 'multica' && args.includes('list')) {
      // Generic catch-all: also answers `multica agent list` (p-14's
      // hasDispatchAgent probe) with this repo's own dispatch-agent name
      // already present -- same "isolate to exactly one step" shape as
      // create-multica-project's pre-satisfied default above.
      return { code: 0, stdout: JSON.stringify(['mdostal/newrepo', 'newrepo-build']), stderr: '' };
    }
    if (cmd === 'git') {
      return { code: 0, stdout: '', stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  return { run, calls };
}

function cleanupGodsYamlWorld({ codeRoot, metaRepo, pantheonHome, bareDir }) {
  fs.rmSync(codeRoot, { recursive: true, force: true });
  fs.rmSync(metaRepo, { recursive: true, force: true });
  fs.rmSync(pantheonHome, { recursive: true, force: true });
  if (bareDir) fs.rmSync(bareDir, { recursive: true, force: true });
}

test('register-gods-yaml: already-registered on pantheon-v2 default branch at probe time -- entirely absent from the plan (idempotent), no PR attempted', async () => {
  const pantheonHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-p11-home-'));
  const { codeRoot, metaRepo } = setupGodsYamlHostWorld(pantheonHome);
  const { bareDir, pantheonV2Path } = setupPantheonV2Checkout(pantheonHome, {
    initialGodsYaml:
      'gods:\n  - name: newrepo\n    url: git@github.com:mdostal/newrepo.git\n' +
      '    gate_steps:\n      - step: verify\n        command: scripts/verify\n'
  });
  let prListCalled = false;
  let prCreateCalled = false;
  const { run } = makeGodsYamlRun({
    pantheonV2Path,
    prList: () => {
      prListCalled = true;
      return [];
    },
    onCall: (cmd, args) => {
      if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'create') prCreateCalled = true;
    }
  });

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
    });
    // Same planning-time idempotency gate as link-pantheon-repos: probeState()
    // itself sees the entry is already there, so the step is never even
    // planned (not planned-then-skipped-at-runtime).
    assert.deepEqual(
      rep.plan.map((p) => p.step),
      ['fetch-local']
    );
    assert.ok(!rep.results.some((r) => r.step === 'register-gods-yaml'));
    assert.equal(rep.state.hasGodsYamlEntry, true);
    assert.equal(
      prListCalled,
      false,
      'the adopt-if-exists check must never run once already registered'
    );
    assert.equal(
      prCreateCalled,
      false,
      'gh pr create must never be called when already registered'
    );

    // gods.yaml on pantheon-v2's default branch is untouched -- no new
    // branch/commit was ever created.
    const branches = execFileSync('git', ['-C', pantheonV2Path, 'branch', '--list'], {
      encoding: 'utf8'
    });
    assert.ok(!branches.includes('vulcan/register-newrepo'));
  } finally {
    cleanupGodsYamlWorld({ codeRoot, metaRepo, pantheonHome, bareDir });
  }
});

test("register-gods-yaml: executor's own defensive re-check skips when the entry is registered concurrently, mid-run", async () => {
  const pantheonHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-p11-home-'));
  const { codeRoot, metaRepo } = setupGodsYamlHostWorld(pantheonHome);
  // Starts WITHOUT the entry, so probeState() plans register-gods-yaml --
  // same setup as a fresh registration.
  const { bareDir, pantheonV2Path } = setupPantheonV2Checkout(pantheonHome);

  // Simulate another process registering this repo on pantheon-v2 in the
  // window between probeState() (which saw no entry, so the step got
  // planned) and the step's own turn in the switch -- right on the THIRD
  // `git -C <pantheonV2Path> fetch origin` call (each check fetches main,
  // then dev; the first two are probeState()'s own live check, the third
  // opens the executor's own defensive re-check at the top of its case). Proves the re-check inside
  // the executor itself -- not just planProvision()'s own gate -- is what
  // catches a registration that landed after this run started, same pattern
  // as the link-pantheon-repos "appears mid-run" test above.
  let fetchCount = 0;
  let prListCalled = false;
  let prCreateCalled = false;
  const { run } = makeGodsYamlRun({
    pantheonV2Path,
    prList: () => {
      prListCalled = true;
      return [];
    },
    onCall: (cmd, args) => {
      if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'create') prCreateCalled = true;
      if (
        cmd === 'git' &&
        args[0] === '-C' &&
        args[1] === pantheonV2Path &&
        args[2] === 'fetch' &&
        args[3] === 'origin'
      ) {
        fetchCount += 1;
        if (fetchCount === 3) {
          const concurrentClone = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-p11-concurrent-'));
          execFileSync('git', ['clone', '--quiet', bareDir, concurrentClone]);
          execFileSync('git', ['-C', concurrentClone, 'config', 'user.email', 'test@vulcan.local']);
          execFileSync('git', ['-C', concurrentClone, 'config', 'user.name', 'Vulcan Test']);
          fs.writeFileSync(
            path.join(concurrentClone, GODS_YAML_RELPATH),
            'gods:\n  - name: newrepo\n    url: git@github.com:mdostal/newrepo.git\n'
          );
          execFileSync('git', ['-C', concurrentClone, 'add', '-A']);
          execFileSync('git', [
            '-C',
            concurrentClone,
            'commit',
            '--quiet',
            '-m',
            'concurrently registered by someone else'
          ]);
          execFileSync('git', ['-C', concurrentClone, 'push', '--quiet', 'origin', 'HEAD:dev']);
          fs.rmSync(concurrentClone, { recursive: true, force: true });
        }
      }
    }
  });

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
    });
    assert.deepEqual(
      rep.plan.map((p) => p.step),
      ['fetch-local', 'register-gods-yaml']
    );
    const result = rep.results.find((r) => r.step === 'register-gods-yaml');
    assert.equal(
      result.ok,
      true,
      `expected register-gods-yaml to succeed, got ${JSON.stringify(result)}`
    );
    assert.match(result.detail, /already registered/);
    assert.equal(
      prListCalled,
      false,
      'must never reach the adopt-if-exists check once already registered'
    );
    assert.equal(
      prCreateCalled,
      false,
      'gh pr create must never be called once already registered'
    );

    const branchesOnOrigin = execFileSync('git', ['-C', bareDir, 'branch', '--list'], {
      encoding: 'utf8'
    });
    assert.ok(
      !branchesOnOrigin.includes('vulcan/register-newrepo'),
      'no registration branch must ever be created once the concurrent registration is detected'
    );
  } finally {
    cleanupGodsYamlWorld({ codeRoot, metaRepo, pantheonHome, bareDir });
  }
});

test("register-gods-yaml: existing open PR for this repo's branch is adopted, not duplicated", async () => {
  const pantheonHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-p11-home-'));
  const { codeRoot, metaRepo } = setupGodsYamlHostWorld(pantheonHome);
  const { bareDir, pantheonV2Path } = setupPantheonV2Checkout(pantheonHome);
  let prCreateCalled = false;
  const { run } = makeGodsYamlRun({
    pantheonV2Path,
    prList: (args) => {
      assert.ok(args.includes('vulcan/register-newrepo'), "must query this repo's own branch name");
      return [{ url: 'https://github.com/mdostal/pantheon-v2/pull/99', number: 99 }];
    },
    onCall: (cmd, args) => {
      if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'create') prCreateCalled = true;
    }
  });

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
    });
    const result = rep.results.find((r) => r.step === 'register-gods-yaml');
    assert.equal(
      result.ok,
      true,
      `expected register-gods-yaml to succeed, got ${JSON.stringify(result)}`
    );
    assert.match(result.detail, /adopted/);
    assert.match(result.detail, /pull\/99/);
    assert.equal(
      prCreateCalled,
      false,
      'gh pr create must never be called when an open PR is adopted'
    );
  } finally {
    cleanupGodsYamlWorld({ codeRoot, metaRepo, pantheonHome, bareDir });
  }
});

test('register-gods-yaml: fresh registration -- branch/commit/push/PR-create sequence with expected content', async () => {
  const pantheonHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-p11-home-'));
  const { codeRoot, metaRepo } = setupGodsYamlHostWorld(pantheonHome);
  const { bareDir, pantheonV2Path } = setupPantheonV2Checkout(pantheonHome, {
    initialGodsYaml: COMMENTED_GODS_YAML
  });
  let prCreateArgs = null;
  const { run } = makeGodsYamlRun({
    pantheonV2Path,
    prList: () => [],
    prCreateUrl: 'https://github.com/mdostal/pantheon-v2/pull/7',
    onCall: (cmd, args) => {
      if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'create') prCreateArgs = args;
    }
  });
  // PANT-3788: the operator's pantheon-v2 checkout is on the same branch,
  // with the same files, before and after.
  const checkoutState = () => ({
    branch: execFileSync('git', ['-C', pantheonV2Path, 'rev-parse', '--abbrev-ref', 'HEAD'], {
      encoding: 'utf8'
    }).trim(),
    head: execFileSync('git', ['-C', pantheonV2Path, 'rev-parse', 'HEAD'], {
      encoding: 'utf8'
    }).trim(),
    status: execFileSync('git', ['-C', pantheonV2Path, 'status', '--porcelain', '--ignored'], {
      encoding: 'utf8'
    }),
    gods: fs.readFileSync(path.join(pantheonV2Path, 'pantheon.gods.yaml'), 'utf8'),
    localBranches: execFileSync('git', ['-C', pantheonV2Path, 'branch', '--list'], {
      encoding: 'utf8'
    })
  });
  const before = checkoutState();

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp,
      description: 'Digital twin of one person\nsecond line is not the role'
    });
    const result = rep.results.find((r) => r.step === 'register-gods-yaml');
    assert.equal(
      result.ok,
      true,
      `expected register-gods-yaml to succeed, got ${JSON.stringify(result)}`
    );
    assert.match(result.detail, /pull\/7/);
    assert.deepEqual(checkoutState(), before, 'shared pantheon-v2 checkout must be untouched');
    // PANT-3788: the Multica project and dispatch agent already exist in
    // this world, so the steps that make them are not planned.
    assert.ok(!rep.plan.some((p) => p.step === 'create-multica-project'));

    // A real branch was pushed to the real bare "origin" repo, off main,
    // with gods.yaml patched to include both the pre-existing and the new entry.
    const branchesOnOrigin = execFileSync('git', ['-C', bareDir, 'branch', '--list'], {
      encoding: 'utf8'
    });
    assert.ok(branchesOnOrigin.includes('vulcan/register-newrepo'));

    const patchedText = execFileSync(
      'git',
      ['-C', bareDir, 'show', 'vulcan/register-newrepo:pantheon.gods.yaml'],
      { encoding: 'utf8' }
    );
    // PANT-1310: the file is patched as text -- every comment and every
    // existing line is byte-for-byte intact, and the new entry is in the
    // registry schema (repo/phase present, no url) so god-project-reconciler
    // can act on it.
    // PANT-3788: role from --description's first line, the existing project's
    // id and the dispatch agent's name, instead of a TODO and nulls.
    assert.equal(
      patchedText,
      COMMENTED_GODS_YAML_WITH_NEWREPO.replace(
        /    role: "TODO[^\n]*\n/,
        '    role: "Digital twin of one person"\n'
      ).replace(
        '    multica_agent: null\n    multica_project: null\n',
        '    multica_agent: newrepo-build\n    multica_project: proj-existing\n'
      )
    );
    const parsed = readGodsYaml(patchedText);
    assert.equal(hasGodEntry(parsed, 'heimdall'), true, 'pre-existing entry must be preserved');
    const newEntry = parsed.gods.find((e) => e.name === 'newrepo');
    assert.equal(newEntry.repo, 'mdostal/newrepo');
    assert.equal(newEntry.phase, 'building');
    assert.equal(newEntry.url, undefined);
    assert.equal(newEntry.human_merge, false);
    assert.equal(newEntry.role, 'Digital twin of one person');
    assert.equal(newEntry.multica_project, 'proj-existing');
    assert.equal(newEntry.multica_agent, 'newrepo-build');

    // gh pr create used the real branch/base/repo.
    assert.ok(prCreateArgs);
    assert.ok(prCreateArgs.includes('--repo'));
    assert.ok(prCreateArgs.includes('--base'));
    assert.equal(prCreateArgs[prCreateArgs.indexOf('--base') + 1], 'dev');
    assert.ok(prCreateArgs.includes('--head'));
    assert.ok(prCreateArgs.includes('vulcan/register-newrepo'));

    // Meta-manifest records 'done' for this item.
    const metaText = fs.readFileSync(path.join(metaRepo, 'repos.yaml'), 'utf8');
    assert.match(metaText, /register-gods-yaml:\s*done/);
  } finally {
    cleanupGodsYamlWorld({ codeRoot, metaRepo, pantheonHome, bareDir });
  }
});

// --- register-gate-steps (PANT-2260) -------------------------------------
// The repo's Pantheon merge gate is its gods.yaml entry's gate_steps (seed of
// the tenant registry's gate_steps); GitHub Actions is not used.

test('register-gods-yaml: a repo with scripts/verify gets gate_steps verify -> scripts/verify in its new entry', async () => {
  const pantheonHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-2260-home-'));
  const { codeRoot, metaRepo } = setupGodsYamlHostWorld(pantheonHome);
  const { bareDir, pantheonV2Path } = setupPantheonV2Checkout(pantheonHome);
  const { run } = makeGodsYamlRun({ pantheonV2Path, hasVerifyScript: true });

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
    });
    // A new entry carries its gate steps, so register-gate-steps isn't planned.
    assert.deepEqual(
      rep.plan.map((p) => p.step),
      ['fetch-local', 'register-gods-yaml']
    );
    const result = rep.results.find((r) => r.step === 'register-gods-yaml');
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.match(result.detail, /gate_steps: verify/);
    const patched = execFileSync(
      'git',
      ['-C', bareDir, 'show', 'vulcan/register-newrepo:pantheon.gods.yaml'],
      { encoding: 'utf8' }
    );
    const entry = readGodsYaml(patched).gods.find((e) => e.name === 'newrepo');
    assert.deepEqual(entry.gate_steps, [{ step: 'verify', command: 'scripts/verify' }]);
  } finally {
    cleanupGodsYamlWorld({ codeRoot, metaRepo, pantheonHome, bareDir });
  }
});

test('register-gods-yaml: declared --gate-step wins over scripts/verify', async () => {
  const pantheonHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-2260-home-'));
  const { codeRoot, metaRepo } = setupGodsYamlHostWorld(pantheonHome);
  const { bareDir, pantheonV2Path } = setupPantheonV2Checkout(pantheonHome);
  const { run } = makeGodsYamlRun({ pantheonV2Path, hasVerifyScript: true });

  try {
    await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      gateSteps: [
        { step: 'test', command: 'npm test' },
        { step: 'lint', command: 'npm run lint' }
      ],
      runHttp: fakeMnemosyneRunHttp
    });
    const patched = execFileSync(
      'git',
      ['-C', bareDir, 'show', 'vulcan/register-newrepo:pantheon.gods.yaml'],
      { encoding: 'utf8' }
    );
    const entry = readGodsYaml(patched).gods.find((e) => e.name === 'newrepo');
    assert.deepEqual(entry.gate_steps, [
      { step: 'test', command: 'npm test' },
      { step: 'lint', command: 'npm run lint' }
    ]);
  } finally {
    cleanupGodsYamlWorld({ codeRoot, metaRepo, pantheonHome, bareDir });
  }
});

test('register-gate-steps: an existing entry without gate_steps gets them through its own pantheon-v2 PR', async () => {
  const pantheonHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-2260-home-'));
  const { codeRoot, metaRepo } = setupGodsYamlHostWorld(pantheonHome);
  const initial =
    'gods:\n  - name: newrepo\n    repo: mdostal/newrepo\n    phase: building\n' +
    '  - name: other\n    repo: mdostal/other\n';
  const { bareDir, pantheonV2Path } = setupPantheonV2Checkout(pantheonHome, {
    initialGodsYaml: initial
  });
  let prCreateArgs = null;
  const { run, calls } = makeGodsYamlRun({
    pantheonV2Path,
    hasVerifyScript: true,
    prCreateUrl: 'https://github.com/mdostal/pantheon-v2/pull/8',
    onCall: (cmd, args) => {
      if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'create') prCreateArgs = args;
    }
  });

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
    });
    assert.deepEqual(
      rep.plan.map((p) => p.step),
      ['fetch-local', 'register-gate-steps']
    );
    const result = rep.results.find((r) => r.step === 'register-gate-steps');
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.match(result.detail, /pull\/8/);
    const patched = execFileSync(
      'git',
      ['-C', bareDir, 'show', 'vulcan/gate-steps-newrepo:pantheon.gods.yaml'],
      { encoding: 'utf8' }
    );
    assert.equal(
      patched,
      'gods:\n  - name: newrepo\n    repo: mdostal/newrepo\n    phase: building\n' +
        '    gate_steps:\n      - step: verify\n        command: scripts/verify\n' +
        '  - name: other\n    repo: mdostal/other\n'
    );
    assert.ok(prCreateArgs.includes('vulcan/gate-steps-newrepo'));
    assert.match(
      fs.readFileSync(path.join(metaRepo, 'repos.yaml'), 'utf8'),
      /register-gate-steps:\s*done/
    );
    // Nothing anywhere touched .github/workflows.
    assert.ok(!calls.some((c) => c.args.join(' ').includes('.github/workflows')));
  } finally {
    cleanupGodsYamlWorld({ codeRoot, metaRepo, pantheonHome, bareDir });
  }
});

test('register-gate-steps: no scripts/verify and nothing declared fails with a clear pointer, no PR', async () => {
  const pantheonHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-2260-home-'));
  const { codeRoot, metaRepo } = setupGodsYamlHostWorld(pantheonHome);
  const { bareDir, pantheonV2Path } = setupPantheonV2Checkout(pantheonHome, {
    initialGodsYaml: 'gods:\n  - name: newrepo\n    repo: mdostal/newrepo\n'
  });
  let prCreateCalled = false;
  const { run } = makeGodsYamlRun({
    pantheonV2Path,
    onCall: (cmd, args) => {
      if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'create') prCreateCalled = true;
    }
  });

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
    });
    const result = rep.results.find((r) => r.step === 'register-gate-steps');
    assert.equal(result.ok, false);
    assert.match(result.detail, /scripts\/verify/);
    assert.match(result.detail, /--gate-step/);
    assert.equal(prCreateCalled, false);
  } finally {
    cleanupGodsYamlWorld({ codeRoot, metaRepo, pantheonHome, bareDir });
  }
});

test('register-gods-yaml: missing pantheon-v2 checkout entirely -- clear, specific error naming the expected path', async () => {
  const pantheonHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-p11-home-'));
  const { codeRoot, metaRepo } = setupGodsYamlHostWorld(pantheonHome);
  // Deliberately never call setupPantheonV2Checkout() -- <pantheonHome>/pantheon-v2 doesn't exist.
  const { run } = makeGodsYamlRun({ pantheonV2Path: pantheonV2CheckoutPath(pantheonHome) });

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
    });
    const result = rep.results.find((r) => r.step === 'register-gods-yaml');
    assert.equal(result.ok, false);
    assert.match(result.detail, /pantheon-v2 checkout not found/);
    assert.ok(
      result.detail.includes(pantheonV2CheckoutPath(pantheonHome)),
      'error must name the exact expected path, not a raw git stderr blob'
    );
    assert.doesNotMatch(result.detail, /fatal:|exit status/, 'must not be a raw git error');
  } finally {
    cleanupGodsYamlWorld({ codeRoot, metaRepo, pantheonHome });
  }
});

test('checkGodsYamlRegistered: missing checkout returns a clear ok:false error naming the path', () => {
  const pantheonHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-p11-direct-home-'));
  try {
    const pantheonV2Path = pantheonV2CheckoutPath(pantheonHome);
    const result = checkGodsYamlRegistered(
      () => ({ code: 1, stdout: '', stderr: '' }),
      pantheonV2Path,
      'newrepo'
    );
    assert.equal(result.ok, false);
    assert.ok(result.error.includes(pantheonV2Path));
  } finally {
    fs.rmSync(pantheonHome, { recursive: true, force: true });
  }
});

test('probeState(): manifest-fallback -- when the live pantheon-v2 check is unavailable, the meta-manifest recorded status is used instead', async () => {
  const pantheonHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-p11-fallback-home-'));
  const { codeRoot, metaRepo } = setupGodsYamlHostWorld(pantheonHome);
  // No pantheon-v2 checkout at all -- the live check is unavailable, same
  // as a real "pantheon-v2 checkout missing/git failing" condition.
  const run = () => ({ code: 0, stdout: '', stderr: '' });

  try {
    // Without any recorded status yet, the live check fails and there is no
    // fallback signal either -- hasGodsYamlEntry must be false (this proves
    // the fallback isn't just *always* true/dead code).
    const stateBefore = await probeState('mdostal/newrepo', {
      run,
      codeRoot,
      metaRepo,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
    });
    assert.equal(stateBefore.hasGodsYamlEntry, false);

    // Now record 'done' in the meta-manifest directly (as register-gods-yaml
    // itself would after a real successful run) and re-probe with the same
    // live-check-unavailable run() -- this proves the manifest fallback is
    // real, not dead code.
    const cur = fs.readFileSync(path.join(metaRepo, 'repos.yaml'), 'utf8');
    fs.writeFileSync(
      path.join(metaRepo, 'repos.yaml'),
      writeMetaEntry(cur, 'mdostal/newrepo', { items: { 'register-gods-yaml': 'done' } })
    );

    const stateAfter = await probeState('mdostal/newrepo', {
      run,
      codeRoot,
      metaRepo,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
    });
    assert.equal(
      stateAfter.hasGodsYamlEntry,
      true,
      'manifest fallback must report the item as already registered when the live check is unavailable'
    );

    // And provision() must not re-plan (let alone re-attempt) register-gods-yaml.
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
    });
    assert.ok(!rep.plan.some((p) => p.step === 'register-gods-yaml'));
  } finally {
    cleanupGodsYamlWorld({ codeRoot, metaRepo, pantheonHome });
  }
});

// --- planProvision / probeState / provision(): create-multica-project -----
// p-12: a real, per-god Multica *project* -- distinct from register-multica's
// generic repo-registry entry (which already handles the repo/target_repo
// registration above). Same --pantheon-home-gated shape as
// link-pantheon-repos/register-gods-yaml: never part of the default plan
// unless the operator opts in.

test('planProvision: create-multica-project entirely absent from the plan without --pantheon-home', () => {
  const steps = planProvision(
    { ...FULLY_PROVISIONED_STATE, hasMulticaProject: false },
    { noBrand: true }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local']);
  assert.ok(!steps.includes('create-multica-project'));
});

test('planProvision: create-multica-project planned when --pantheon-home is set and no project exists yet', () => {
  const steps = planProvision(
    { ...FULLY_PROVISIONED_STATE, hasPantheonLink: true, hasMulticaProject: false },
    { noBrand: true, pantheonHome: '/tmp/pantheon-home' }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local', 'create-multica-project']);
});

test('planProvision: create-multica-project skipped when the project already exists (idempotent)', () => {
  const steps = planProvision(
    { ...FULLY_PROVISIONED_STATE, hasPantheonLink: true, hasMulticaProject: true },
    { noBrand: true, pantheonHome: '/tmp/pantheon-home' }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local']);
  assert.ok(!steps.includes('create-multica-project'));
});

test('probeState(): hasMulticaProject stays false and unprobed when --pantheon-home is not set', async () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-multica-unset-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-multica-unset-meta-'));
  const run = (cmd, args = []) => {
    if (cmd === 'multica' && args[0] === 'project') {
      throw new Error('multica project list must not be called without --pantheon-home');
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  try {
    const state = await probeState('mdostal/newrepo', { run, codeRoot, metaRepo });
    assert.equal(state.hasMulticaProject, false);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test('probeState(): hasMulticaProject is true when `multica project list` carries a whole-title case-insensitive match (PANT-2110)', async () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-multica-present-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-multica-present-meta-'));
  const run = (cmd, args = []) => {
    if (cmd === 'multica' && args[0] === 'project' && args[1] === 'list') {
      // The reconciler-created shape: capitalised god name as the title.
      return {
        code: 0,
        stdout: JSON.stringify([{ id: 'proj-existing', title: 'Newrepo' }]),
        stderr: ''
      };
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  try {
    const state = await probeState('mdostal/newrepo', {
      run,
      codeRoot,
      metaRepo,
      pantheonHome: '/tmp/pantheon-home',
      runHttp: fakeMnemosyneRunHttp
    });
    assert.equal(state.hasMulticaProject, true);
    assert.equal(state.multicaProjectId, 'proj-existing');
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test('probeState(): hasMulticaProject is false when `multica project list` does not include this repo', async () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-multica-absent-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-multica-absent-meta-'));
  const run = (cmd, args = []) => {
    if (cmd === 'multica' && args[0] === 'project' && args[1] === 'list') {
      return {
        code: 0,
        stdout: JSON.stringify([{ id: 'proj-other', title: 'Other-repo' }]),
        stderr: ''
      };
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  try {
    const state = await probeState('mdostal/newrepo', {
      run,
      codeRoot,
      metaRepo,
      pantheonHome: '/tmp/pantheon-home',
      runHttp: fakeMnemosyneRunHttp
    });
    assert.equal(state.hasMulticaProject, false);
    assert.equal(state.multicaProjectId, undefined);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test('probeState(): a substring-only title (`newrepo-build`) never counts as a match — whole-title equality only (PANT-2110)', async () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-multica-substr-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-multica-substr-meta-'));
  const run = (cmd, args = []) => {
    if (cmd === 'multica' && args[0] === 'project' && args[1] === 'list') {
      // The old normalizeSlug(stdout).includes(repo) probe matched `newrepo`
      // inside `newrepo-build` (the PANT-1279 review's `fama`/`fama-build`
      // case). It must not any more.
      return {
        code: 0,
        stdout: JSON.stringify([{ id: 'proj-build', title: 'newrepo-build' }]),
        stderr: ''
      };
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  try {
    const state = await probeState('mdostal/newrepo', {
      run,
      codeRoot,
      metaRepo,
      pantheonHome: '/tmp/pantheon-home',
      runHttp: fakeMnemosyneRunHttp
    });
    assert.equal(state.hasMulticaProject, false);
    assert.equal(state.multicaProjectId, undefined);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

/** Shared fake-world builder for the create-multica-project execution tests
 * below: repo/branches/policy/multica-repo-registry/meta/vision are all
 * already fully provisioned, and register-gods-yaml/link-pantheon-repos are
 * both pre-satisfied (same isolation pattern as setupPantheonLinkWorld
 * above), so a provision() run isolates to exactly
 * ['fetch-local', 'create-multica-project'] once --pantheon-home is passed. */
function setupMulticaProjectWorld() {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-p12-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-p12-meta-'));
  const pantheonHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-p12-home-'));
  const local = path.join(codeRoot, 'newrepo');
  fs.mkdirSync(path.join(local, '.git'), { recursive: true });
  fs.mkdirSync(path.join(local, '.pHive'), { recursive: true });
  fs.writeFileSync(path.join(local, '.pHive', 'project-profile.yaml'), 'project_name: newrepo\n');
  fs.writeFileSync(
    path.join(metaRepo, 'repos.yaml'),
    writeMetaEntry(
      metaEntryYaml('mdostal/newrepo', { description: 'test repo' }),
      'mdostal/newrepo',
      {
        items: { 'register-gods-yaml': 'done', 'register-gate-steps': 'done' }
      }
    )
  );
  const reposDir = path.join(pantheonHome, 'pantheon-repos');
  fs.mkdirSync(reposDir, { recursive: true });
  fs.symlinkSync(local, path.join(reposDir, 'newrepo'));

  return { codeRoot, metaRepo, pantheonHome, local };
}

function cleanupMulticaProjectWorld({ codeRoot, metaRepo, pantheonHome }) {
  fs.rmSync(codeRoot, { recursive: true, force: true });
  fs.rmSync(metaRepo, { recursive: true, force: true });
  fs.rmSync(pantheonHome, { recursive: true, force: true });
}

/** Injected run(): canned answers for the host repo's own gh/multica-repo-list
 * probes (already fully provisioned, see setupMulticaProjectWorld), plus a
 * controllable fake for `multica project list`/`multica project create` --
 * the one surface these tests actually exercise. */
/** PANT-3788: the project `project create` made shows up in the next
 * `project list`, as on the server (create-multica-project reads it back). */
function rememberCreatedProject(res, args, into) {
  if (!res || res.code !== 0) return;
  try {
    const id = JSON.parse(String(res.stdout || '')).id;
    const title = args[args.indexOf('--title') + 1];
    if (id && title) into.push({ id, title });
  } catch {
    // no JSON id: the read-back finds nothing new
  }
}

function makeMulticaProjectRun({
  projectList = () => [],
  createResponse,
  listsCreated = true
} = {}) {
  const calls = [];
  const createdProjects = [];
  const run = (cmd, args = []) => {
    calls.push({ cmd, args });
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return { code: 0, stdout: '{"name":"newrepo"}', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api' && String(args[1] || '').includes('/branches')) {
      return branchesReply(args, ['main', 'dev']);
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
    if (cmd === 'multica' && args.includes('repo') && args.includes('list')) {
      // register-multica's inMulticaRegistry check: `multica [--profile <p>]
      // repo list --output json` -- args[0] is '--profile' when a profile is
      // set, so this must match on inclusion rather than position.
      return { code: 0, stdout: JSON.stringify(['mdostal/newrepo']), stderr: '' };
    }
    if (cmd === 'multica' && args[0] === 'workspace' && args[1] === 'list') {
      // resolveWorkspaceId's real-CLI-shaped lookup -- name/slug/id -> uuid.
      return {
        code: 0,
        stdout: JSON.stringify([{ id: 'ws-1', slug: 'my-workspace', name: 'My Workspace' }]),
        stderr: ''
      };
    }
    if (cmd === 'multica' && args[0] === 'project' && args[1] === 'list') {
      return {
        code: 0,
        stdout: JSON.stringify([...projectList(args), ...createdProjects]),
        stderr: ''
      };
    }
    if (cmd === 'multica' && args[0] === 'project' && args[1] === 'create') {
      const res = createResponse
        ? createResponse(args)
        : { code: 0, stdout: JSON.stringify({ id: 'proj-1' }), stderr: '' };
      if (listsCreated) rememberCreatedProject(res, args, createdProjects);
      return res;
    }
    if (cmd === 'multica' && args[0] === 'agent' && args[1] === 'list') {
      // p-14's hasDispatchAgent probe -- pre-satisfied so these
      // create-multica-project-focused tests stay isolated to exactly that
      // step, same "isolate to exactly one step" shape as
      // fakeMnemosyneRunHttp keeping hasMnemosyneScope pre-satisfied above.
      return { code: 0, stdout: JSON.stringify(['newrepo-build']), stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  return { run, calls };
}

test('provision(): create-multica-project uses the supplied --workspace for both the list check and the create command', async () => {
  const world = setupMulticaProjectWorld();
  const { codeRoot, metaRepo, pantheonHome } = world;
  const { run, calls } = makeMulticaProjectRun({ projectList: () => [] });

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp,
      workspace: 'my-workspace'
    });

    assert.deepEqual(
      rep.plan.map((p) => p.step),
      ['fetch-local', 'create-multica-project']
    );
    const result = rep.results.find((r) => r.step === 'create-multica-project');
    assert.equal(
      result.ok,
      true,
      `expected create-multica-project to succeed, got ${JSON.stringify(result)}`
    );

    const listCall = calls.find(
      (c) => c.cmd === 'multica' && c.args[0] === 'project' && c.args[1] === 'list'
    );
    // Real CLI shape (fixed 2026-09-12): --workspace doesn't exist as a
    // per-command flag; --workspace 'my-workspace' resolves to the real
    // workspace uuid via `multica workspace list` first, then targets it
    // through the actual global --workspace-id flag.
    assert.deepEqual(listCall.args, [
      'project',
      'list',
      '--workspace-id',
      'ws-1',
      '--output',
      'json'
    ]);

    const createCall = calls.find(
      (c) => c.cmd === 'multica' && c.args[0] === 'project' && c.args[1] === 'create'
    );
    assert.deepEqual(createCall.args, [
      'project',
      'create',
      '--workspace-id',
      'ws-1',
      '--title',
      'Newrepo'
    ]);
  } finally {
    cleanupMulticaProjectWorld(world);
  }
});

test("provision(): create-multica-project passes no --workspace-id at all when --workspace is not supplied (lets the CLI use the profile's own stored default)", async () => {
  const world = setupMulticaProjectWorld();
  const { codeRoot, metaRepo, pantheonHome } = world;
  const { run, calls } = makeMulticaProjectRun({ projectList: () => [] });

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
      // no --workspace supplied -> no --workspace-id flag at all; the CLI
      // uses whatever workspace the CLI's default config has stored.
    });

    const result = rep.results.find((r) => r.step === 'create-multica-project');
    assert.equal(
      result.ok,
      true,
      `expected create-multica-project to succeed, got ${JSON.stringify(result)}`
    );

    const listCall = calls.find(
      (c) => c.cmd === 'multica' && c.args[0] === 'project' && c.args[1] === 'list'
    );
    assert.deepEqual(listCall.args, ['project', 'list', '--output', 'json']);

    const createCall = calls.find(
      (c) => c.cmd === 'multica' && c.args[0] === 'project' && c.args[1] === 'create'
    );
    assert.deepEqual(createCall.args, ['project', 'create', '--title', 'Newrepo']);
  } finally {
    cleanupMulticaProjectWorld(world);
  }
});

test('provision(): create-multica-project is not (re-)planned when the project already exists (idempotent)', async () => {
  const world = setupMulticaProjectWorld();
  const { codeRoot, metaRepo, pantheonHome } = world;
  let createCalled = false;
  const { run } = makeMulticaProjectRun({
    projectList: () => [{ id: 'proj-existing', title: 'Newrepo' }],
    createResponse: () => {
      createCalled = true;
      return { code: 0, stdout: '', stderr: '' };
    }
  });

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
    });

    assert.deepEqual(
      rep.plan.map((p) => p.step),
      ['fetch-local']
    );
    assert.ok(!rep.results.some((r) => r.step === 'create-multica-project'));
    assert.equal(rep.state.hasMulticaProject, true);
    assert.equal(rep.state.multicaProjectId, 'proj-existing');
    assert.equal(
      createCalled,
      false,
      'multica project create must never run once the project already exists'
    );
  } finally {
    cleanupMulticaProjectWorld(world);
  }
});

test('provision(): create-multica-project fresh creation records the project id and status done in the meta-manifest', async () => {
  const world = setupMulticaProjectWorld();
  const { codeRoot, metaRepo, pantheonHome } = world;
  const { run } = makeMulticaProjectRun({
    projectList: () => [],
    createResponse: () => ({ code: 0, stdout: JSON.stringify({ id: 'proj-42' }), stderr: '' })
  });

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
    });

    const result = rep.results.find((r) => r.step === 'create-multica-project');
    assert.equal(
      result.ok,
      true,
      `expected create-multica-project to succeed, got ${JSON.stringify(result)}`
    );
    assert.match(result.detail, /proj-42/);

    const metaText = fs.readFileSync(path.join(metaRepo, 'repos.yaml'), 'utf8');
    assert.match(metaText, /create-multica-project:\s*done/);
  } finally {
    cleanupMulticaProjectWorld(world);
  }
});

test('provision(): create-multica-project surfaces the real stderr on a multica project create failure, never swallowed', async () => {
  const world = setupMulticaProjectWorld();
  const { codeRoot, metaRepo, pantheonHome } = world;
  const rawStderr = 'multica: workspace "dostal" not found';
  const { run } = makeMulticaProjectRun({
    projectList: () => [],
    createResponse: () => ({ code: 1, stdout: '', stderr: rawStderr })
  });

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
    });

    const result = rep.results.find((r) => r.step === 'create-multica-project');
    assert.equal(result.ok, false);
    assert.match(result.detail, /workspace "dostal" not found/);

    // A failed creation must never be recorded as done.
    const metaText = fs.readFileSync(path.join(metaRepo, 'repos.yaml'), 'utf8');
    assert.doesNotMatch(metaText, /create-multica-project:\s*done/);
  } finally {
    cleanupMulticaProjectWorld(world);
  }
});

test('probeState(): manifest-fallback -- when the live `multica project list` check is unavailable, the meta-manifest recorded status is used instead', async () => {
  const world = setupMulticaProjectWorld();
  const { codeRoot, metaRepo, pantheonHome } = world;
  const { run: baseRun } = makeMulticaProjectRun({ projectList: () => [] });
  const run = (cmd, args = []) => {
    if (cmd === 'multica' && args[0] === 'project' && args[1] === 'list') {
      return { code: 1, stdout: '', stderr: 'multica: connection refused' };
    }
    return baseRun(cmd, args);
  };

  try {
    // Without any recorded status yet, the live check fails and there is no
    // fallback signal either -- hasMulticaProject must be false (this proves
    // the fallback isn't just always true / dead code).
    const stateBefore = await probeState('mdostal/newrepo', {
      run,
      codeRoot,
      metaRepo,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
    });
    assert.equal(stateBefore.hasMulticaProject, false);

    // Now record 'done' in the meta-manifest directly (as create-multica-project
    // itself would after a real successful run) and re-probe with the same
    // live-check-unavailable run() -- this proves the manifest fallback is
    // real, not dead code.
    const cur = fs.readFileSync(path.join(metaRepo, 'repos.yaml'), 'utf8');
    fs.writeFileSync(
      path.join(metaRepo, 'repos.yaml'),
      writeMetaEntry(cur, 'mdostal/newrepo', { items: { 'create-multica-project': 'done' } })
    );

    const stateAfter = await probeState('mdostal/newrepo', {
      run,
      codeRoot,
      metaRepo,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
    });
    assert.equal(
      stateAfter.hasMulticaProject,
      true,
      'manifest fallback must report the project as already created when the live check is unavailable'
    );

    // And provision() must not re-plan (let alone re-attempt) create-multica-project.
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
    });
    assert.ok(!rep.plan.some((p) => p.step === 'create-multica-project'));
  } finally {
    cleanupMulticaProjectWorld(world);
  }
});

// --- PANT-2110: reconciler naming + exact case-insensitive title match ------
// The acceptance cases from the ticket, using the ticket's own `fama` example:
// an existing `Fama` is reused for repo `fama`; `fama-build` never counts as a
// match; with no match, `project create --title Fama` runs.

test('multicaProjectTitle(): capitalises the first letter exactly like god-project-reconciler.ts (PANT-2110)', () => {
  assert.equal(multicaProjectTitle('fama'), 'Fama');
  assert.equal(multicaProjectTitle('newrepo'), 'Newrepo');
  assert.equal(multicaProjectTitle('Fama'), 'Fama');
  assert.equal(multicaProjectTitle('kids-learning-app'), 'Kids-learning-app');
  assert.equal(multicaProjectTitle(''), '');
});

test('findMulticaProjectByTitle(): whole-title case-insensitive equality only, oldest created_at wins (PANT-2110)', () => {
  const fama = { id: 'proj-fama', title: 'Fama', created_at: '2026-01-02' };
  const famaLower = { id: 'proj-fama-lower', title: 'fama', created_at: '2026-01-01' };
  const famaBuild = { id: 'proj-fama-build', title: 'fama-build' };
  assert.deepEqual(findMulticaProjectByTitle([fama], 'fama'), fama);
  assert.deepEqual(findMulticaProjectByTitle([famaBuild], 'fama'), null);
  assert.deepEqual(findMulticaProjectByTitle([fama, famaLower], 'fama'), famaLower);
  assert.deepEqual(findMulticaProjectByTitle([{ id: 'x', name: 'fama' }], 'fama'), null);
  assert.deepEqual(findMulticaProjectByTitle(['fama'], 'fama'), null);
  assert.deepEqual(findMulticaProjectByTitle([], 'fama'), null);
});

test('parseMulticaProjectList(): parses JSON arrays, degrades to [] on garbage (PANT-2110)', () => {
  assert.deepEqual(parseMulticaProjectList('[{"id":"p1","title":"Fama"}]'), [
    { id: 'p1', title: 'Fama' }
  ]);
  assert.deepEqual(parseMulticaProjectList('not json'), []);
  assert.deepEqual(parseMulticaProjectList('{"id":"p1"}'), []);
  assert.deepEqual(parseMulticaProjectList(''), []);
});

/** Same fully-provisioned world as setupMulticaProjectWorld, but for the
 * ticket's own `fama` repo, so the PANT-2110 acceptance tests can use its
 * exact `Fama`/`fama-build` titles. */
function setupFamaProjectWorld() {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-2110-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-2110-meta-'));
  const pantheonHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-2110-home-'));
  const local = path.join(codeRoot, 'fama');
  fs.mkdirSync(path.join(local, '.git'), { recursive: true });
  fs.mkdirSync(path.join(local, '.pHive'), { recursive: true });
  fs.writeFileSync(path.join(local, '.pHive', 'project-profile.yaml'), 'project_name: fama\n');
  fs.writeFileSync(
    path.join(metaRepo, 'repos.yaml'),
    writeMetaEntry(metaEntryYaml('mdostal/fama', { description: 'test repo' }), 'mdostal/fama', {
      items: { 'register-gods-yaml': 'done', 'register-gate-steps': 'done' }
    })
  );
  const reposDir = path.join(pantheonHome, 'pantheon-repos');
  fs.mkdirSync(reposDir, { recursive: true });
  fs.symlinkSync(local, path.join(reposDir, 'fama'));
  return { codeRoot, metaRepo, pantheonHome, local };
}

/** makeMulticaProjectRun's canned world re-aimed at mdostal/fama. */
function makeFamaProjectRun({ projectList = () => [], createResponse } = {}) {
  const calls = [];
  const createdProjects = [];
  const run = (cmd, args = []) => {
    calls.push({ cmd, args });
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return { code: 0, stdout: '{"name":"fama"}', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api' && String(args[1] || '').includes('/branches')) {
      return branchesReply(args, ['main', 'dev']);
    }
    if (cmd === 'gh' && args[0] === 'api' && args[1] === 'repos/mdostal/fama') {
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
    if (cmd === 'multica' && args.includes('repo') && args.includes('list')) {
      return { code: 0, stdout: JSON.stringify(['mdostal/fama']), stderr: '' };
    }
    if (cmd === 'multica' && args[0] === 'project' && args[1] === 'list') {
      return {
        code: 0,
        stdout: JSON.stringify([...projectList(args), ...createdProjects]),
        stderr: ''
      };
    }
    if (cmd === 'multica' && args[0] === 'project' && args[1] === 'create') {
      const res = createResponse
        ? createResponse(args)
        : { code: 0, stdout: JSON.stringify({ id: 'proj-1' }), stderr: '' };
      rememberCreatedProject(res, args, createdProjects);
      return res;
    }
    if (cmd === 'multica' && args[0] === 'agent' && args[1] === 'list') {
      return { code: 0, stdout: JSON.stringify(['fama-build']), stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  return { run, calls };
}

test('provision(): an existing `Fama` project is reused for repo `fama` — no second project created (PANT-2110)', async () => {
  const world = setupFamaProjectWorld();
  const { codeRoot, metaRepo, pantheonHome } = world;
  const { run, calls } = makeFamaProjectRun({
    projectList: () => [{ id: 'proj-fama', title: 'Fama' }],
    createResponse: () => {
      throw new Error('multica project create must never run when `Fama` already exists');
    }
  });

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/fama',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
    });

    assert.equal(rep.state.hasMulticaProject, true);
    assert.equal(rep.state.multicaProjectId, 'proj-fama');
    assert.ok(!rep.plan.some((p) => p.step === 'create-multica-project'));
    assert.ok(
      !calls.some((c) => c.cmd === 'multica' && c.args[0] === 'project' && c.args[1] === 'create')
    );
  } finally {
    cleanupMulticaProjectWorld(world);
  }
});

test('provision(): `fama-build` does not count as a match — `project create --title Fama` runs (PANT-2110)', async () => {
  const world = setupFamaProjectWorld();
  const { codeRoot, metaRepo, pantheonHome } = world;
  const { run, calls } = makeFamaProjectRun({
    projectList: () => [{ id: 'proj-fama-build', title: 'fama-build' }]
  });

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/fama',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
    });

    assert.equal(rep.state.hasMulticaProject, false);
    const result = rep.results.find((r) => r.step === 'create-multica-project');
    assert.equal(
      result.ok,
      true,
      `expected create-multica-project to succeed, got ${JSON.stringify(result)}`
    );
    const createCall = calls.find(
      (c) => c.cmd === 'multica' && c.args[0] === 'project' && c.args[1] === 'create'
    );
    assert.deepEqual(createCall.args, ['project', 'create', '--title', 'Fama']);
  } finally {
    cleanupMulticaProjectWorld(world);
  }
});

test('provision(): with no matching project at all, `project create --title Fama` runs and records the new id (PANT-2110)', async () => {
  const world = setupFamaProjectWorld();
  const { codeRoot, metaRepo, pantheonHome } = world;
  const { run, calls } = makeFamaProjectRun({
    projectList: () => [],
    createResponse: () => ({ code: 0, stdout: JSON.stringify({ id: 'proj-fama-new' }), stderr: '' })
  });

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/fama',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
    });

    const result = rep.results.find((r) => r.step === 'create-multica-project');
    assert.equal(
      result.ok,
      true,
      `expected create-multica-project to succeed, got ${JSON.stringify(result)}`
    );
    assert.match(result.detail, /proj-fama-new/);
    assert.match(result.detail, /Fama/);
    const createCall = calls.find(
      (c) => c.cmd === 'multica' && c.args[0] === 'project' && c.args[1] === 'create'
    );
    assert.deepEqual(createCall.args, ['project', 'create', '--title', 'Fama']);
    const metaText = fs.readFileSync(path.join(metaRepo, 'repos.yaml'), 'utf8');
    assert.match(metaText, /create-multica-project:\s*done/);
  } finally {
    cleanupMulticaProjectWorld(world);
  }
});

test('provision(): stale-state re-check — a `Fama` created between probeState() and the step is reused, reporting its id (PANT-2110)', async () => {
  const world = setupFamaProjectWorld();
  const { codeRoot, metaRepo, pantheonHome } = world;
  let listCalls = 0;
  const { run, calls } = makeFamaProjectRun({
    // First list (probeState): nothing yet. Second list (the executor's
    // defensive re-check): the reconciler created `Fama` in between.
    projectList: () => (++listCalls === 1 ? [] : [{ id: 'proj-race', title: 'Fama' }]),
    createResponse: () => {
      throw new Error('multica project create must never run once the re-check finds `Fama`');
    }
  });

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/fama',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
    });

    assert.ok(rep.plan.some((p) => p.step === 'create-multica-project'));
    const result = rep.results.find((r) => r.step === 'create-multica-project');
    assert.equal(result.ok, true, `expected reuse to succeed, got ${JSON.stringify(result)}`);
    assert.match(result.detail, /reused/);
    assert.match(result.detail, /proj-race/);
    assert.ok(
      !calls.some((c) => c.cmd === 'multica' && c.args[0] === 'project' && c.args[1] === 'create')
    );
    const metaText = fs.readFileSync(path.join(metaRepo, 'repos.yaml'), 'utf8');
    assert.match(metaText, /create-multica-project:\s*done/);
  } finally {
    cleanupMulticaProjectWorld(world);
  }
});

// --- planProvision / probeState / provision(): register-mnemosyne-scope ---
// p-13: registers this repo as a Mnemosyne scope via POST /lanes -- Mnemosyne
// has no CLI at all, so this is the first --pantheon-home-gated step whose
// idempotency check goes over runHttp (a real HTTP GET) rather than the
// injectable, synchronous `run`. Same --pantheon-home-gated shape as
// link-pantheon-repos/register-gods-yaml/create-multica-project above: never
// part of the default plan unless the operator opts in.

test('planProvision: register-mnemosyne-scope entirely absent from the plan without --pantheon-home', () => {
  const steps = planProvision(
    { ...FULLY_PROVISIONED_STATE, hasMnemosyneScope: false },
    { noBrand: true }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local']);
  assert.ok(!steps.includes('register-mnemosyne-scope'));
});

test('planProvision: register-mnemosyne-scope planned when --pantheon-home is set and no scope exists yet', () => {
  const steps = planProvision(
    { ...FULLY_PROVISIONED_STATE, hasPantheonLink: true, hasMnemosyneScope: false },
    { noBrand: true, pantheonHome: '/tmp/pantheon-home' }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local', 'register-mnemosyne-scope']);
});

test('planProvision: register-mnemosyne-scope skipped when the scope already exists (idempotent)', () => {
  const steps = planProvision(
    { ...FULLY_PROVISIONED_STATE, hasPantheonLink: true, hasMnemosyneScope: true },
    { noBrand: true, pantheonHome: '/tmp/pantheon-home' }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local']);
  assert.ok(!steps.includes('register-mnemosyne-scope'));
});

test('probeState(): hasMnemosyneScope stays false and unprobed (runHttp never called) when --pantheon-home is not set', async () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-mnemosyne-unset-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-mnemosyne-unset-meta-'));
  const run = () => ({ code: 0, stdout: '', stderr: '' });
  const runHttp = async () => {
    throw new Error('runHttp must not be called without --pantheon-home');
  };

  try {
    const state = await probeState('mdostal/newrepo', { run, runHttp, codeRoot, metaRepo });
    assert.equal(state.hasMnemosyneScope, false);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test('probeState(): hasMnemosyneScope is true when the repo is a key under the live GET /scopes response', async () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-mnemosyne-present-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-mnemosyne-present-meta-'));
  const run = () => ({ code: 0, stdout: '', stderr: '' });
  const getCalls = [];
  const runHttp = async (method, url) => {
    getCalls.push({ method, url });
    return { code: 200, stdout: scopesBody('top', 'newrepo'), stderr: '' };
  };

  try {
    const state = await probeState('mdostal/newrepo', {
      run,
      runHttp,
      codeRoot,
      metaRepo,
      pantheonHome: '/tmp/pantheon-home'
    });
    assert.equal(state.hasMnemosyneScope, true);
    assert.equal(getCalls.length, 1);
    assert.equal(getCalls[0].method, 'GET');
    assert.match(getCalls[0].url, /\/scopes$/);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test('probeState(): hasMnemosyneScope is false when the repo is absent from the live GET /scopes response', async () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-mnemosyne-absent-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-mnemosyne-absent-meta-'));
  const run = () => ({ code: 0, stdout: '', stderr: '' });
  const runHttp = async () => ({ code: 200, stdout: scopesBody('top', 'vulcan'), stderr: '' });

  try {
    // A stale manifest 'done' must NOT override a live, authoritative answer.
    fs.writeFileSync(
      path.join(metaRepo, 'repos.yaml'),
      writeMetaEntry(
        metaEntryYaml('mdostal/newrepo', { description: 'test repo' }),
        'mdostal/newrepo',
        {
          items: { 'register-mnemosyne-scope': 'done' }
        }
      )
    );
    const state = await probeState('mdostal/newrepo', {
      run,
      runHttp,
      codeRoot,
      metaRepo,
      pantheonHome: '/tmp/pantheon-home'
    });
    assert.equal(state.hasMnemosyneScope, false);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test('probeState(): manifest-fallback -- when the live GET /scopes check errors/times out, the meta-manifest recorded status is used instead', async () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-mnemosyne-fallback-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-mnemosyne-fallback-meta-'));
  const run = () => ({ code: 0, stdout: '', stderr: '' });
  // Simulated network error/timeout -- runHttp() itself never throws (see
  // lib/exec.mjs), it resolves to code 1 with a stderr message instead.
  const runHttp = async () => ({
    code: 1,
    stdout: '',
    stderr: 'runHttp: request timed out after 10000ms'
  });

  try {
    // Without any recorded status yet, the live check fails and there is no
    // fallback signal either -- hasMnemosyneScope must be false (this proves
    // the fallback isn't just always true / dead code).
    const stateBefore = await probeState('mdostal/newrepo', {
      run,
      runHttp,
      codeRoot,
      metaRepo,
      pantheonHome: '/tmp/pantheon-home'
    });
    assert.equal(stateBefore.hasMnemosyneScope, false);

    // Now record 'done' in the meta-manifest directly (as
    // register-mnemosyne-scope itself would after a real successful run)
    // and re-probe with the same live-check-unavailable runHttp() -- this
    // proves the manifest fallback is real, not dead code.
    fs.writeFileSync(
      path.join(metaRepo, 'repos.yaml'),
      writeMetaEntry(
        metaEntryYaml('mdostal/newrepo', { description: 'test repo' }),
        'mdostal/newrepo',
        { items: { 'register-mnemosyne-scope': 'done' } }
      )
    );

    const stateAfter = await probeState('mdostal/newrepo', {
      run,
      runHttp,
      codeRoot,
      metaRepo,
      pantheonHome: '/tmp/pantheon-home'
    });
    assert.equal(
      stateAfter.hasMnemosyneScope,
      true,
      'manifest fallback must report the scope as already registered when the live check is unavailable'
    );
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

/** Shared fake-world builder for the register-mnemosyne-scope execution tests
 * below: repo/branches/policy/multica-repo-registry/meta/vision/pantheon-link/
 * register-gods-yaml/create-multica-project are all already fully
 * provisioned/pre-satisfied (same isolation pattern as
 * setupMulticaProjectWorld above), so a provision() run isolates to exactly
 * ['fetch-local', 'register-mnemosyne-scope'] once --pantheon-home is passed. */
function setupMnemosyneScopeWorld() {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-p13-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-p13-meta-'));
  const pantheonHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-p13-home-'));
  const local = path.join(codeRoot, 'newrepo');
  fs.mkdirSync(path.join(local, '.git'), { recursive: true });
  fs.mkdirSync(path.join(local, '.pHive'), { recursive: true });
  fs.writeFileSync(path.join(local, '.pHive', 'project-profile.yaml'), 'project_name: newrepo\n');
  fs.writeFileSync(
    path.join(metaRepo, 'repos.yaml'),
    writeMetaEntry(
      metaEntryYaml('mdostal/newrepo', { description: 'test repo' }),
      'mdostal/newrepo',
      {
        items: {
          'register-gods-yaml': 'done',
          'register-gate-steps': 'done',
          'create-multica-project': 'done'
        }
      }
    )
  );
  const reposDir = path.join(pantheonHome, 'pantheon-repos');
  fs.mkdirSync(reposDir, { recursive: true });
  fs.symlinkSync(local, path.join(reposDir, 'newrepo'));

  return { codeRoot, metaRepo, pantheonHome, local };
}

function cleanupMnemosyneScopeWorld({ codeRoot, metaRepo, pantheonHome }) {
  fs.rmSync(codeRoot, { recursive: true, force: true });
  fs.rmSync(metaRepo, { recursive: true, force: true });
  fs.rmSync(pantheonHome, { recursive: true, force: true });
}

/** Injected run(): canned answers for the host repo's own gh/multica probes
 * (already fully provisioned, see setupMnemosyneScopeWorld) -- register-
 * mnemosyne-scope itself never calls `run` at all (Mnemosyne has no CLI),
 * only `runHttp`, exercised separately per test below. */
function makeMnemosyneScopeRun() {
  const calls = [];
  const run = (cmd, args = []) => {
    calls.push({ cmd, args });
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return { code: 0, stdout: '{"name":"newrepo"}', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api' && String(args[1] || '').includes('/branches')) {
      return branchesReply(args, ['main', 'dev']);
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
    if (cmd === 'multica' && args.includes('repo') && args.includes('list')) {
      return { code: 0, stdout: JSON.stringify(['mdostal/newrepo']), stderr: '' };
    }
    if (cmd === 'multica' && args[0] === 'project' && args[1] === 'list') {
      return {
        code: 0,
        stdout: JSON.stringify([{ id: 'proj-existing', title: 'Newrepo' }]),
        stderr: ''
      };
    }
    if (cmd === 'multica' && args[0] === 'agent' && args[1] === 'list') {
      // p-14's hasDispatchAgent probe -- pre-satisfied so these
      // register-mnemosyne-scope-focused tests stay isolated to exactly
      // that step (create-dispatch-agent is --pantheon-home-gated the same
      // way, and would otherwise also get planned here as a second,
      // unrelated Pantheon-layer step -- see the dedicated
      // create-dispatch-agent tests further down for its own coverage).
      return { code: 0, stdout: JSON.stringify(['newrepo-build']), stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  return { run, calls };
}

test('provision(): register-mnemosyne-scope fresh registration issues the correct runHttp POST call (method/url/body) and records done', async () => {
  const world = setupMnemosyneScopeWorld();
  const { codeRoot, metaRepo, pantheonHome } = world;
  const { run } = makeMnemosyneScopeRun();
  const httpCalls = [];
  let posted = false;
  const runHttp = async (method, url, opts) => {
    httpCalls.push({ method, url, opts });
    if (method === 'GET')
      return {
        code: 200,
        stdout: posted ? scopesBody('top', 'newrepo') : scopesBody('top'),
        stderr: ''
      };
    posted = true;
    return { code: 201, stdout: JSON.stringify({ id: 'scope-42', name: 'newrepo' }), stderr: '' };
  };

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      runHttp,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome
    });

    assert.deepEqual(
      rep.plan.map((p) => p.step),
      ['fetch-local', 'register-mnemosyne-scope']
    );
    const result = rep.results.find((r) => r.step === 'register-mnemosyne-scope');
    assert.equal(
      result.ok,
      true,
      `expected register-mnemosyne-scope to succeed, got ${JSON.stringify(result)}`
    );
    assert.match(result.detail, /scope-42/);
    assert.match(result.detail, /read back/);
    assert.equal(
      httpCalls.filter((c) => c.method === 'GET').length,
      2,
      'probe GET plus the read-back GET after the POST'
    );

    const getCall = httpCalls.find((c) => c.method === 'GET');
    assert.ok(getCall, 'expected a GET /api/memory/scopes probe');
    assert.equal(getCall.url, `${TEST_CORE_API_URL}/api/memory/scopes`);
    assert.deepEqual(getCall.opts.headers, { Authorization: `Bearer ${TEST_CALLER_TOKEN}` });

    const postCall = httpCalls.find((c) => c.method === 'POST');
    assert.ok(postCall, 'expected a POST /api/memory/lanes call');
    assert.equal(postCall.url, `${TEST_CORE_API_URL}/api/memory/lanes`);
    assert.deepEqual(postCall.opts.headers, { Authorization: `Bearer ${TEST_CALLER_TOKEN}` });
    assert.deepEqual(postCall.opts.body, { name: 'newrepo', collection: 'newrepo' });

    const metaText = fs.readFileSync(path.join(metaRepo, 'repos.yaml'), 'utf8');
    assert.match(metaText, /register-mnemosyne-scope:\s*done/);
  } finally {
    cleanupMnemosyneScopeWorld(world);
  }
});

test('provision(): register-mnemosyne-scope is NOT ok when the POST answers 2xx but the scope never shows up in GET /scopes (PANT-3788)', async () => {
  const world = setupMnemosyneScopeWorld();
  const { codeRoot, metaRepo, pantheonHome } = world;
  const { run } = makeMnemosyneScopeRun();
  const runHttp = async (method) => {
    if (method === 'GET') return { code: 200, stdout: scopesBody('top'), stderr: '' };
    return { code: 201, stdout: JSON.stringify({ id: 'scope-42', name: 'newrepo' }), stderr: '' };
  };
  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      runHttp,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome
    });
    const result = rep.results.find((r) => r.step === 'register-mnemosyne-scope');
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.match(result.detail, /not in GET \/api\/memory\/scopes/);
    const metaText = fs.readFileSync(path.join(metaRepo, 'repos.yaml'), 'utf8');
    assert.doesNotMatch(metaText, /register-mnemosyne-scope:\s*done/);
  } finally {
    cleanupMnemosyneScopeWorld(world);
  }
});

test('provision(): register-mnemosyne-scope is not (re-)planned when the scope already exists (idempotent), and POST is never attempted', async () => {
  const world = setupMnemosyneScopeWorld();
  const { codeRoot, metaRepo, pantheonHome } = world;
  const { run } = makeMnemosyneScopeRun();
  let postCalled = false;
  const runHttp = async (method) => {
    if (method === 'POST') {
      postCalled = true;
      return { code: 201, stdout: JSON.stringify({ id: 'should-not-happen' }), stderr: '' };
    }
    return { code: 200, stdout: scopesBody('top', 'newrepo'), stderr: '' };
  };

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      runHttp,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome
    });

    assert.deepEqual(
      rep.plan.map((p) => p.step),
      ['fetch-local']
    );
    assert.ok(!rep.results.some((r) => r.step === 'register-mnemosyne-scope'));
    assert.equal(rep.state.hasMnemosyneScope, true);
    assert.equal(postCalled, false, 'POST /lanes must never run once the scope already exists');
  } finally {
    cleanupMnemosyneScopeWorld(world);
  }
});

test('provision(): register-mnemosyne-scope surfaces a clear ok:false error on a malformed POST response (no id/name field), never silently undefined', async () => {
  const world = setupMnemosyneScopeWorld();
  const { codeRoot, metaRepo, pantheonHome } = world;
  const { run } = makeMnemosyneScopeRun();
  const runHttp = async (method) => {
    if (method === 'GET') return { code: 200, stdout: scopesBody('top'), stderr: '' };
    // 2xx, but the body carries neither an id nor a name -- a real
    // Mnemosyne /lanes schema mismatch.
    return { code: 201, stdout: JSON.stringify({ ok: true }), stderr: '' };
  };

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      runHttp,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome
    });

    const result = rep.results.find((r) => r.step === 'register-mnemosyne-scope');
    assert.equal(result.ok, false);
    assert.notEqual(result.detail, undefined);
    assert.match(result.detail, /schema mismatch/);

    const metaText = fs.readFileSync(path.join(metaRepo, 'repos.yaml'), 'utf8');
    assert.doesNotMatch(metaText, /register-mnemosyne-scope:\s*done/);
  } finally {
    cleanupMnemosyneScopeWorld(world);
  }
});

test('provision(): register-mnemosyne-scope surfaces a clear ok:false error on a non-2xx POST response, never recorded as done', async () => {
  const world = setupMnemosyneScopeWorld();
  const { codeRoot, metaRepo, pantheonHome } = world;
  const { run } = makeMnemosyneScopeRun();
  const runHttp = async (method) => {
    if (method === 'GET') return { code: 200, stdout: scopesBody('top'), stderr: '' };
    return { code: 500, stdout: '', stderr: 'mnemosyne: internal error' };
  };

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      runHttp,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome
    });

    const result = rep.results.find((r) => r.step === 'register-mnemosyne-scope');
    assert.equal(result.ok, false);
    assert.match(result.detail, /internal error/);

    const metaText = fs.readFileSync(path.join(metaRepo, 'repos.yaml'), 'utf8');
    assert.doesNotMatch(metaText, /register-mnemosyne-scope:\s*done/);
  } finally {
    cleanupMnemosyneScopeWorld(world);
  }
});

test('provision(): register-mnemosyne-scope -- PANTHEON_CALLER_TOKEN is sent as a bearer token and never leaks into a returned error', async () => {
  const originalKey = process.env.PANTHEON_CALLER_TOKEN;
  process.env.PANTHEON_CALLER_TOKEN = 'super-secret-core-api-token';
  const world = setupMnemosyneScopeWorld();
  const { codeRoot, metaRepo, pantheonHome } = world;
  const { run } = makeMnemosyneScopeRun();
  let capturedHeaders;

  try {
    const runHttp = async (method, url, opts) => {
      if (method === 'GET') return { code: 200, stdout: scopesBody('top'), stderr: '' };
      capturedHeaders = opts.headers;
      return {
        code: 500,
        stdout: 'super-secret-core-api-token leaked in body?',
        stderr: 'super-secret-core-api-token leaked in body?'
      };
    };

    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      runHttp,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome
    });

    assert.equal(capturedHeaders.Authorization, 'Bearer super-secret-core-api-token');
    const result = rep.results.find((r) => r.step === 'register-mnemosyne-scope');
    assert.equal(result.ok, false);
    assert.ok(!result.detail.includes('super-secret-core-api-token'));
    assert.match(result.detail, /\[REDACTED\]/);
    assert.ok(!JSON.stringify(rep).includes('super-secret-core-api-token'));
  } finally {
    if (originalKey === undefined) delete process.env.PANTHEON_CALLER_TOKEN;
    else process.env.PANTHEON_CALLER_TOKEN = originalKey;
    cleanupMnemosyneScopeWorld(world);
  }
});

test('provision(): register-mnemosyne-scope treats a 409 "already exists" POST /lanes response as a successful no-op and records done', async () => {
  const world = setupMnemosyneScopeWorld();
  const { codeRoot, metaRepo, pantheonHome } = world;
  const { run } = makeMnemosyneScopeRun();
  const runHttp = async (method) => {
    // Live probe unavailable -> manifest fallback says not done -> step is
    // planned, but Mnemosyne already has the lane (add-only POST -> 409).
    if (method === 'GET')
      return { code: 1, stdout: '', stderr: 'runHttp: request failed (TypeError)' };
    return {
      code: 409,
      stdout: JSON.stringify({
        error: "lane 'newrepo' already exists in config.toml — add-only, refusing to overwrite",
        route: 'POST /lanes'
      }),
      stderr: ''
    };
  };

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      runHttp,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome
    });

    assert.deepEqual(
      rep.plan.map((p) => p.step),
      ['fetch-local', 'register-mnemosyne-scope']
    );
    const result = rep.results.find((r) => r.step === 'register-mnemosyne-scope');
    assert.equal(
      result.ok,
      true,
      `expected a 409 to be a no-op success, got ${JSON.stringify(result)}`
    );
    assert.match(result.detail, /already registered/);

    const metaText = fs.readFileSync(path.join(metaRepo, 'repos.yaml'), 'utf8');
    assert.match(metaText, /register-mnemosyne-scope:\s*done/);
  } finally {
    cleanupMnemosyneScopeWorld(world);
  }
});

test('probeState() & register-mnemosyne-scope: routes through PANTHEON_API_URL, never calls Mnemosyne directly when unset', async () => {
  const originalUrl = process.env.PANTHEON_API_URL;
  const originalToken = process.env.PANTHEON_CALLER_TOKEN;
  const world = setupMnemosyneScopeWorld();
  const { codeRoot, metaRepo, pantheonHome } = world;
  const { run } = makeMnemosyneScopeRun();
  const calls = [];
  const runHttp = async (method, url, opts) => {
    calls.push({ method, url, headers: opts?.headers });
    return { code: 200, stdout: scopesBody('newrepo'), stderr: '' };
  };

  try {
    // Missing PANTHEON_API_URL: probe skips live HTTP call, and register-mnemosyne-scope fails naming PANTHEON_API_URL
    delete process.env.PANTHEON_API_URL;
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      runHttp,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome
    });
    assert.equal(
      calls.length,
      0,
      'must never make direct HTTP calls when PANTHEON_API_URL is unset'
    );
    const result = rep.results.find((r) => r.step === 'register-mnemosyne-scope');
    assert.equal(result.ok, false);
    assert.match(result.detail, /PANTHEON_API_URL/);

    // Configured PANTHEON_API_URL + PANTHEON_CALLER_TOKEN: probe hits /api/memory/scopes with Bearer header
    process.env.PANTHEON_API_URL = 'http://pantheon-core:9999/';
    process.env.PANTHEON_CALLER_TOKEN = 'caller-tok-99';
    await probeState('mdostal/newrepo', { run, runHttp, codeRoot, metaRepo, pantheonHome });
    assert.deepEqual(calls, [
      {
        method: 'GET',
        url: 'http://pantheon-core:9999/api/memory/scopes',
        headers: { Authorization: 'Bearer caller-tok-99' }
      }
    ]);
  } finally {
    if (originalUrl === undefined) delete process.env.PANTHEON_API_URL;
    else process.env.PANTHEON_API_URL = originalUrl;
    if (originalToken === undefined) delete process.env.PANTHEON_CALLER_TOKEN;
    else process.env.PANTHEON_CALLER_TOKEN = originalToken;
    cleanupMnemosyneScopeWorld(world);
  }
});

// --- planProvision / probeState / provision(): create-dispatch-agent ------
// p-14: the LAST step of the Pantheon-integration layer -- a real,
// dispatchable Multica build agent for this repo via `multica agent
// create`, with instructions DERIVED from a live reference agent (`multica
// agent get <opts.referenceAgent>`, default DEFAULT_REFERENCE_AGENT =
// 'auriga-build') rather than a hardcoded template. Same
// --pantheon-home-gated shape as every sibling step above, PLUS an extra
// dependency gate on create-multica-project (a Multica *project* must
// already exist, either already present or created earlier in this same
// run) since a dispatch agent needs a project to belong to.

test('planProvision: create-dispatch-agent entirely absent from the plan without --pantheon-home', () => {
  const steps = planProvision(
    { ...FULLY_PROVISIONED_STATE, hasDispatchAgent: false },
    { noBrand: true }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local']);
  assert.ok(!steps.includes('create-dispatch-agent'));
});

test('planProvision: create-dispatch-agent not planned when no Multica project exists yet and none is being created this run (dependency gate)', () => {
  // No --pantheon-home at all: the whole Pantheon-integration layer,
  // including create-multica-project itself, is off, so there is no project
  // and none will be created this run either -- create-dispatch-agent must
  // stay out of the plan even though hasDispatchAgent is false.
  const steps = planProvision(
    { ...FULLY_PROVISIONED_STATE, hasMulticaProject: false, hasDispatchAgent: false },
    { noBrand: true }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local']);
  assert.ok(!steps.includes('create-multica-project'));
  assert.ok(!steps.includes('create-dispatch-agent'));
});

test('planProvision: create-dispatch-agent IS planned when the Multica project is itself being created in this same run', () => {
  const steps = planProvision(
    {
      ...FULLY_PROVISIONED_STATE,
      hasPantheonLink: true,
      hasMulticaProject: false,
      hasDispatchAgent: false
    },
    { noBrand: true, pantheonHome: '/tmp/pantheon-home' }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local', 'create-multica-project', 'create-dispatch-agent']);
});

test('planProvision: create-dispatch-agent IS planned when a Multica project already exists', () => {
  const steps = planProvision(
    {
      ...FULLY_PROVISIONED_STATE,
      hasPantheonLink: true,
      hasMulticaProject: true,
      hasDispatchAgent: false
    },
    { noBrand: true, pantheonHome: '/tmp/pantheon-home' }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local', 'create-dispatch-agent']);
});

test('planProvision: create-dispatch-agent skipped when the dispatch agent already exists (idempotent)', () => {
  const steps = planProvision(
    {
      ...FULLY_PROVISIONED_STATE,
      hasPantheonLink: true,
      hasMulticaProject: true,
      hasDispatchAgent: true
    },
    { noBrand: true, pantheonHome: '/tmp/pantheon-home' }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local']);
  assert.ok(!steps.includes('create-dispatch-agent'));
});

test("dispatchAgentName(): follows this codebase's own <repo>-build convention (see research-brief.md's auriga-build/etc. real agents)", () => {
  assert.equal(dispatchAgentName('newrepo'), 'newrepo-build');
});

test("DEFAULT_REFERENCE_AGENT is the real, existing reference this epic's docs point at", () => {
  assert.equal(DEFAULT_REFERENCE_AGENT, 'auriga-build');
});

test('substituteRepoName(): replaces whole-word occurrences (both plain and Title-Case) without mangling substring occurrences inside other words', () => {
  const text =
    'You are an Auriga build agent for mdostal/auriga. Do not confuse with an aurigaton widget ' +
    'or an auriganaut reference. Run /hive:execute for auriga tasks.';
  const result = substituteRepoName(text, 'auriga', 'newrepo');
  assert.equal(
    result,
    'You are an Newrepo build agent for mdostal/newrepo. Do not confuse with an aurigaton widget ' +
      'or an auriganaut reference. Run /hive:execute for newrepo tasks.'
  );
});

test('probeState(): hasDispatchAgent stays false and unprobed (multica agent list never called) when --pantheon-home is not set', async () => {
  const codeRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), 'vulcan-probe-dispatch-agent-unset-code-')
  );
  const metaRepo = fs.mkdtempSync(
    path.join(os.tmpdir(), 'vulcan-probe-dispatch-agent-unset-meta-')
  );
  const run = (cmd, args = []) => {
    if (cmd === 'multica' && args[0] === 'agent') {
      throw new Error('multica agent list must not be called without --pantheon-home');
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  try {
    const state = await probeState('mdostal/newrepo', { run, codeRoot, metaRepo });
    assert.equal(state.hasDispatchAgent, false);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test("probeState(): hasDispatchAgent is true when `multica agent list` includes this repo's <repo>-build agent", async () => {
  const codeRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), 'vulcan-probe-dispatch-agent-present-code-')
  );
  const metaRepo = fs.mkdtempSync(
    path.join(os.tmpdir(), 'vulcan-probe-dispatch-agent-present-meta-')
  );
  const run = (cmd, args = []) => {
    if (cmd === 'multica' && args[0] === 'agent' && args[1] === 'list') {
      return { code: 0, stdout: JSON.stringify(['newrepo-build']), stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  try {
    const state = await probeState('mdostal/newrepo', {
      run,
      codeRoot,
      metaRepo,
      pantheonHome: '/tmp/pantheon-home',
      runHttp: fakeMnemosyneRunHttp
    });
    assert.equal(state.hasDispatchAgent, true);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test("probeState(): hasDispatchAgent is false when `multica agent list` does not include this repo's agent", async () => {
  const codeRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), 'vulcan-probe-dispatch-agent-absent-code-')
  );
  const metaRepo = fs.mkdtempSync(
    path.join(os.tmpdir(), 'vulcan-probe-dispatch-agent-absent-meta-')
  );
  const run = (cmd, args = []) => {
    if (cmd === 'multica' && args[0] === 'agent' && args[1] === 'list') {
      return { code: 0, stdout: JSON.stringify(['other-repo-build']), stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  try {
    const state = await probeState('mdostal/newrepo', {
      run,
      codeRoot,
      metaRepo,
      pantheonHome: '/tmp/pantheon-home',
      runHttp: fakeMnemosyneRunHttp
    });
    assert.equal(state.hasDispatchAgent, false);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test('probeState(): manifest-fallback -- when the live `multica agent list` check is unavailable, the meta-manifest recorded status is used instead', async () => {
  const codeRoot = fs.mkdtempSync(
    path.join(os.tmpdir(), 'vulcan-probe-dispatch-agent-fallback-code-')
  );
  const metaRepo = fs.mkdtempSync(
    path.join(os.tmpdir(), 'vulcan-probe-dispatch-agent-fallback-meta-')
  );
  const run = (cmd, args = []) => {
    if (cmd === 'multica' && args[0] === 'agent' && args[1] === 'list') {
      return { code: 1, stdout: '', stderr: 'multica: connection refused' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  try {
    // Without any recorded status yet, the live check fails and there is no
    // fallback signal either -- hasDispatchAgent must be false (proves the
    // fallback isn't just always true / dead code).
    const stateBefore = await probeState('mdostal/newrepo', {
      run,
      codeRoot,
      metaRepo,
      pantheonHome: '/tmp/pantheon-home',
      runHttp: fakeMnemosyneRunHttp
    });
    assert.equal(stateBefore.hasDispatchAgent, false);

    // Now record 'done' in the meta-manifest directly (as create-dispatch-agent
    // itself would after a real successful run) and re-probe with the same
    // live-check-unavailable run() -- this proves the manifest fallback is
    // real, not dead code.
    fs.writeFileSync(
      path.join(metaRepo, 'repos.yaml'),
      writeMetaEntry(
        metaEntryYaml('mdostal/newrepo', { description: 'test repo' }),
        'mdostal/newrepo',
        { items: { 'create-dispatch-agent': 'done' } }
      )
    );

    const stateAfter = await probeState('mdostal/newrepo', {
      run,
      codeRoot,
      metaRepo,
      pantheonHome: '/tmp/pantheon-home',
      runHttp: fakeMnemosyneRunHttp
    });
    assert.equal(
      stateAfter.hasDispatchAgent,
      true,
      'manifest fallback must report the dispatch agent as already created when the live check is unavailable'
    );
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

/** Shared fake-world builder for the create-dispatch-agent execution tests
 * below: repo/branches/policy/multica-repo-registry/meta/vision, plus every
 * OTHER --pantheon-home-gated step ahead of this one in dependency order
 * (link-pantheon-repos, register-gods-yaml, create-multica-project,
 * register-mnemosyne-scope), are all already fully provisioned/pre-satisfied
 * (same isolation pattern as setupMnemosyneScopeWorld above), so a
 * provision() run isolates to exactly ['fetch-local', 'create-dispatch-agent']
 * once --pantheon-home is passed. */
function setupDispatchAgentWorld() {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-p14-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-p14-meta-'));
  const pantheonHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-p14-home-'));
  const local = path.join(codeRoot, 'newrepo');
  fs.mkdirSync(path.join(local, '.git'), { recursive: true });
  fs.mkdirSync(path.join(local, '.pHive'), { recursive: true });
  fs.writeFileSync(path.join(local, '.pHive', 'project-profile.yaml'), 'project_name: newrepo\n');
  fs.writeFileSync(
    path.join(metaRepo, 'repos.yaml'),
    writeMetaEntry(
      metaEntryYaml('mdostal/newrepo', { description: 'test repo' }),
      'mdostal/newrepo',
      {
        items: {
          'register-gods-yaml': 'done',
          'register-gate-steps': 'done',
          'create-multica-project': 'done',
          'register-mnemosyne-scope': 'done'
        }
      }
    )
  );
  const reposDir = path.join(pantheonHome, 'pantheon-repos');
  fs.mkdirSync(reposDir, { recursive: true });
  fs.symlinkSync(local, path.join(reposDir, 'newrepo'));

  return { codeRoot, metaRepo, pantheonHome, local };
}

function cleanupDispatchAgentWorld({ codeRoot, metaRepo, pantheonHome }) {
  fs.rmSync(codeRoot, { recursive: true, force: true });
  fs.rmSync(metaRepo, { recursive: true, force: true });
  fs.rmSync(pantheonHome, { recursive: true, force: true });
}

/** Injected run(): canned answers for the host repo's own gh/multica probes
 * (already fully provisioned, see setupDispatchAgentWorld), plus
 * controllable fakes for `multica agent list`/`multica agent get`/`multica
 * agent create` -- the surfaces these tests actually exercise. */
const AURIGA_BUILD_ID = '84c1c48c-1425-49d9-8dc4-e841f2034654';
const CONSUS_BUILD_ID = 'f77456c3-ec31-4490-8f38-099624ce9384';
const CONSUS_DEV_ID = '0b6f7f0e-52a1-4c55-9d3b-7a1f0c2e9a11';
/** The reference agents the fake `multica agent list` always reports, in the
 * real CLI's row shape. `agentList` adds rows on top (e.g. the repo's own
 * dispatch agent); `agentListResponse` replaces the whole answer. */
const REFERENCE_ROSTER = [
  { id: AURIGA_BUILD_ID, name: 'auriga-build', archived_at: null },
  { id: CONSUS_BUILD_ID, name: 'consus-build', archived_at: null },
  { id: CONSUS_DEV_ID, name: 'consus-dev', archived_at: null }
];
/** PANT-3788: what every new dispatch agent is created with. */
const OPEN_AGENT_FLAGS = [
  '--description',
  'Newrepo build lane for mdostal/newrepo (plugin-hive execute/review/test).',
  '--permission-mode',
  'public_to',
  '--public-to-workspace',
  '--model',
  'claude-opus-5-5'
];
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** PANT-3788: the model the fake reference agent runs on, as live build
 * agents do. Added to a JSON reference answer that names none. */
const REFERENCE_MODEL = 'claude-opus-5-5';

/** What the fake `multica agent get` answers for the agent `agent create`
 * just made: built from the create argv, the way the server stores it. */
function agentFromCreateArgs(id, args) {
  const flag = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const mode = flag('--permission-mode') || 'private';
  return {
    id,
    name: flag('--name'),
    model: flag('--model') || '',
    description: flag('--description') || '',
    permission_mode: mode,
    visibility: mode === 'public_to' ? 'workspace' : 'private',
    invocation_targets: args.includes('--public-to-workspace')
      ? [{ target_type: 'workspace', target_id: 'ws-test' }]
      : []
  };
}

function withReferenceModel(res, referenceModel) {
  if (!referenceModel || !res || res.code !== 0) return res;
  try {
    const parsed = JSON.parse(String(res.stdout || ''));
    if (
      parsed &&
      typeof parsed === 'object' &&
      !Array.isArray(parsed) &&
      parsed.model === undefined
    ) {
      return { ...res, stdout: JSON.stringify({ ...parsed, model: referenceModel }) };
    }
  } catch {
    // raw-text reference answer: left as is
  }
  return res;
}

function makeDispatchAgentRun({
  agentList = () => [],
  agentListResponse,
  getResponse,
  createResponse,
  updateResponse,
  createdAgentResponse,
  referenceModel = REFERENCE_MODEL
} = {}) {
  const calls = [];
  let created = null;
  const run = (cmd, args = []) => {
    calls.push({ cmd, args });
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return { code: 0, stdout: '{"name":"newrepo"}', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api' && String(args[1] || '').includes('/branches')) {
      return branchesReply(args, ['main', 'dev']);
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
    if (cmd === 'multica' && args.includes('repo') && args.includes('list')) {
      return { code: 0, stdout: JSON.stringify(['mdostal/newrepo']), stderr: '' };
    }
    if (cmd === 'multica' && args[0] === 'project' && args[1] === 'list') {
      return {
        code: 0,
        stdout: JSON.stringify([{ id: 'proj-existing', title: 'Newrepo' }]),
        stderr: ''
      };
    }
    if (cmd === 'multica' && args[0] === 'agent' && args[1] === 'list') {
      if (agentListResponse) return agentListResponse(args);
      return {
        code: 0,
        stdout: JSON.stringify([...REFERENCE_ROSTER, ...agentList(args)]),
        stderr: ''
      };
    }
    if (cmd === 'multica' && args[0] === 'agent' && args[1] === 'get') {
      // PANT-3788: the read-back of the agent this run created.
      if (created && args[2] === created.id) {
        if (createdAgentResponse) return createdAgentResponse(args, created);
        return {
          code: 0,
          stdout: JSON.stringify(agentFromCreateArgs(created.id, created.args)),
          stderr: ''
        };
      }
      // The real CLI: `agent get` takes an id only (PANT-1313).
      if (!UUID_SHAPE.test(String(args[2]))) {
        return { code: 1, stdout: '', stderr: 'Invalid request: invalid agent id' };
      }
      if (getResponse) return withReferenceModel(getResponse(args), referenceModel);
      return withReferenceModel(
        {
          code: 0,
          stdout: JSON.stringify({
            instructions:
              'You are an Auriga build agent for mdostal/auriga. Run /hive:execute for auriga tasks.',
            runtime_id: 'rt-reference'
          }),
          stderr: ''
        },
        referenceModel
      );
    }
    if (cmd === 'multica' && args[0] === 'agent' && args[1] === 'create') {
      const res = createResponse
        ? createResponse(args)
        : { code: 0, stdout: JSON.stringify({ id: 'agent-1' }), stderr: '' };
      if (res.code === 0) {
        try {
          const id = JSON.parse(String(res.stdout || '')).id;
          if (id) created = { id, args };
        } catch {
          // no id in the answer: nothing to read back by id
        }
      }
      return res;
    }
    if (cmd === 'multica' && args[0] === 'agent' && args[1] === 'update') {
      return updateResponse
        ? updateResponse(args)
        : { code: 0, stdout: JSON.stringify({ id: args[2] }), stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  return { run, calls };
}

test('provision(): create-dispatch-agent derives instructions from the reference agent and creates <repo>-build with the repo name substituted in', async () => {
  const world = setupDispatchAgentWorld();
  const { codeRoot, metaRepo, pantheonHome } = world;
  const referenceInstructions =
    'You are an Auriga build agent for mdostal/auriga. Do not confuse with an aurigaton widget ' +
    'or an auriganaut reference. Run /hive:execute for auriga tasks. ' +
    'Mnemosyne mandate: call mcp__mnemosyne__recall for auriga before starting, and ' +
    'mcp__mnemosyne__remember for auriga when done.';
  const { run, calls } = makeDispatchAgentRun({
    agentList: () => [],
    getResponse: () => ({
      code: 0,
      stdout: JSON.stringify({ instructions: referenceInstructions, runtime_id: 'rt-reference' }),
      stderr: ''
    }),
    createResponse: () => ({ code: 0, stdout: JSON.stringify({ id: 'agent-42' }), stderr: '' })
  });

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
    });

    assert.deepEqual(
      rep.plan.map((p) => p.step),
      ['fetch-local', 'create-dispatch-agent']
    );
    const result = rep.results.find((r) => r.step === 'create-dispatch-agent');
    assert.equal(
      result.ok,
      true,
      `expected create-dispatch-agent to succeed, got ${JSON.stringify(result)}`
    );

    const getCall = calls.find(
      (c) => c.cmd === 'multica' && c.args[0] === 'agent' && c.args[1] === 'get'
    );
    // The reference agent's NAME is resolved to its id first: `multica
    // agent get` takes an id only (PANT-1313).
    assert.deepEqual(getCall.args, ['agent', 'get', AURIGA_BUILD_ID]);

    const createCall = calls.find(
      (c) => c.cmd === 'multica' && c.args[0] === 'agent' && c.args[1] === 'create'
    );
    // Real CLI shape (fixed 2026-09-12): no --workspace flag (none supplied
    // here, so no --workspace-id either -- the CLI uses the profile's own
    // default), and --name (not a bare positional) for the agent's name.
    assert.deepEqual(createCall.args.slice(0, 6), [
      'agent',
      'create',
      '--name',
      'newrepo-build',
      '--runtime-id',
      'rt-reference'
    ]);
    assert.equal(createCall.args[6], '--instructions');
    const substituted = createCall.args[7];

    // Whole-word occurrences (both cases) substituted correctly.
    assert.ok(substituted.includes('You are an Newrepo build agent for mdostal/newrepo.'));
    assert.ok(substituted.includes('Run /hive:execute for newrepo tasks.'));
    assert.ok(substituted.includes('recall for newrepo before starting'));
    assert.ok(substituted.includes('remember for newrepo when done'));

    // Substring occurrences inside unrelated words must survive untouched --
    // proves the substitution is word-boundary-aware, not a blind global
    // string replace.
    assert.ok(substituted.includes('aurigaton'), 'substring occurrence must not be mangled');
    assert.ok(substituted.includes('auriganaut'), 'substring occurrence must not be mangled');

    // No leftover reference-repo occurrence anywhere in the final text.
    assert.ok(!substituted.includes('mdostal/auriga.'));
    assert.ok(!substituted.includes('an Auriga build'));

    const metaText = fs.readFileSync(path.join(metaRepo, 'repos.yaml'), 'utf8');
    assert.match(metaText, /create-dispatch-agent:\s*done/);
  } finally {
    cleanupDispatchAgentWorld(world);
  }
});

test('provision(): create-dispatch-agent falls back to raw stdout as the instructions text when the reference agent GET response is not JSON', async () => {
  const world = setupDispatchAgentWorld();
  const { codeRoot, metaRepo, pantheonHome } = world;
  const rawText =
    'You are an Auriga build agent for mdostal/auriga. Run /hive:execute for auriga tasks.';
  const { run, calls } = makeDispatchAgentRun({
    agentList: () => [],
    getResponse: () => ({ code: 0, stdout: rawText, stderr: '' }),
    createResponse: () => ({ code: 0, stdout: JSON.stringify({ id: 'agent-7' }), stderr: '' })
  });

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp,
      // Non-JSON reference output carries no runtime_id or model, so supply them.
      runtimeId: 'rt-flag',
      env: { VULCAN_AGENT_MODEL: 'claude-opus-5-5' }
    });

    const result = rep.results.find((r) => r.step === 'create-dispatch-agent');
    assert.equal(
      result.ok,
      true,
      `expected create-dispatch-agent to succeed, got ${JSON.stringify(result)}`
    );

    const createCall = calls.find(
      (c) => c.cmd === 'multica' && c.args[0] === 'agent' && c.args[1] === 'create'
    );
    const instructions = createCall.args[createCall.args.indexOf('--instructions') + 1];
    assert.ok(instructions.includes('mdostal/newrepo'));
    assert.ok(!instructions.includes('mdostal/auriga'));
  } finally {
    cleanupDispatchAgentWorld(world);
  }
});

test('provision(): create-dispatch-agent uses opts.referenceAgent when supplied, overriding the auriga-build default', async () => {
  const world = setupDispatchAgentWorld();
  const { codeRoot, metaRepo, pantheonHome } = world;
  const { run, calls } = makeDispatchAgentRun({
    agentList: () => [],
    getResponse: () => ({
      code: 0,
      stdout: JSON.stringify({
        instructions: 'You are a Consus dev agent for mdostal/consus.',
        runtime_id: 'rt-consus'
      }),
      stderr: ''
    }),
    createResponse: () => ({ code: 0, stdout: JSON.stringify({ id: 'agent-99' }), stderr: '' })
  });

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp,
      referenceAgent: 'consus-build'
    });

    const result = rep.results.find((r) => r.step === 'create-dispatch-agent');
    assert.equal(
      result.ok,
      true,
      `expected create-dispatch-agent to succeed, got ${JSON.stringify(result)}`
    );

    const getCall = calls.find(
      (c) => c.cmd === 'multica' && c.args[0] === 'agent' && c.args[1] === 'get'
    );
    assert.deepEqual(getCall.args, ['agent', 'get', CONSUS_BUILD_ID]);

    const createCall = calls.find(
      (c) => c.cmd === 'multica' && c.args[0] === 'agent' && c.args[1] === 'create'
    );
    const instructions = createCall.args[createCall.args.indexOf('--instructions') + 1];
    assert.ok(instructions.includes('mdostal/newrepo'));
    assert.ok(instructions.includes('Newrepo dev agent'));
  } finally {
    cleanupDispatchAgentWorld(world);
  }
});

test('provision(): create-dispatch-agent surfaces a clear ok:false error when the reference agent GET fails, never falling back to a hardcoded template', async () => {
  const world = setupDispatchAgentWorld();
  const { codeRoot, metaRepo, pantheonHome } = world;
  let createCalled = false;
  const { run } = makeDispatchAgentRun({
    agentList: () => [],
    getResponse: () => ({ code: 1, stdout: '', stderr: 'multica: agent "auriga-build" not found' }),
    createResponse: () => {
      createCalled = true;
      return { code: 0, stdout: JSON.stringify({ id: 'should-not-happen' }), stderr: '' };
    }
  });

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
    });

    const result = rep.results.find((r) => r.step === 'create-dispatch-agent');
    assert.equal(result.ok, false);
    assert.match(result.detail, /agent "auriga-build" not found/);
    assert.equal(
      createCalled,
      false,
      'multica agent create must never be called when the reference agent GET fails'
    );

    const metaText = fs.readFileSync(path.join(metaRepo, 'repos.yaml'), 'utf8');
    assert.doesNotMatch(metaText, /create-dispatch-agent:\s*done/);
  } finally {
    cleanupDispatchAgentWorld(world);
  }
});

test('provision(): create-dispatch-agent surfaces the real stderr on a multica agent create failure, never swallowed, and does not record done', async () => {
  const world = setupDispatchAgentWorld();
  const { codeRoot, metaRepo, pantheonHome } = world;
  const rawStderr = 'multica: agent name already reserved';
  const { run } = makeDispatchAgentRun({
    agentList: () => [],
    createResponse: () => ({ code: 1, stdout: '', stderr: rawStderr })
  });

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
    });

    const result = rep.results.find((r) => r.step === 'create-dispatch-agent');
    assert.equal(result.ok, false);
    assert.match(result.detail, /already reserved/);

    const metaText = fs.readFileSync(path.join(metaRepo, 'repos.yaml'), 'utf8');
    assert.doesNotMatch(metaText, /create-dispatch-agent:\s*done/);
  } finally {
    cleanupDispatchAgentWorld(world);
  }
});

test('provision(): create-dispatch-agent is not (re-)planned when the dispatch agent already exists (idempotent), and get/create are never attempted', async () => {
  const world = setupDispatchAgentWorld();
  const { codeRoot, metaRepo, pantheonHome } = world;
  let getCalled = false;
  let createCalled = false;
  const { run } = makeDispatchAgentRun({
    agentList: () => [{ id: 'a1b2c3d4-0000-4000-8000-000000000001', name: 'newrepo-build' }],
    getResponse: () => {
      getCalled = true;
      return { code: 0, stdout: JSON.stringify({ instructions: 'irrelevant' }), stderr: '' };
    },
    createResponse: () => {
      createCalled = true;
      return { code: 0, stdout: '', stderr: '' };
    }
  });

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
    });

    assert.deepEqual(
      rep.plan.map((p) => p.step),
      ['fetch-local']
    );
    assert.ok(!rep.results.some((r) => r.step === 'create-dispatch-agent'));
    assert.equal(rep.state.hasDispatchAgent, true);
    assert.equal(
      getCalled,
      false,
      'multica agent get must never run once the dispatch agent already exists'
    );
    assert.equal(
      createCalled,
      false,
      'multica agent create must never run once the dispatch agent already exists'
    );
  } finally {
    cleanupDispatchAgentWorld(world);
  }
});

// --- create-dispatch-agent: reference lookup by name + own identity (PANT-1313)
// `multica agent get` takes an id, so the reference agent's name is resolved
// through `multica agent list` first. The reference agent's instructions carry
// its own identity line and "Pantheon-Agent" commit trailer; the new agent's
// id only exists after `agent create`, so the step then rewrites both to the
// new agent's own name and id with `multica agent update`.

const NEW_AGENT_ID = '6af6bd24-f817-4ba1-aa99-3e27e727d6a0';

/** The real identity paragraph every Pantheon build agent carries. */
const identityNote = (name, id) =>
  `Standing identity note: you are the Multica agent "${name}" (id ${id}). To keep ` +
  `agent-driven work distinguishable, add this exact trailer line to the body of every git ` +
  `commit you make: "Pantheon-Agent: ${name} (${id})". Do this for every commit.`;

async function runDispatchIdentity({ runOpts = {}, provisionOpts = {} } = {}) {
  const world = setupDispatchAgentWorld();
  const { codeRoot, metaRepo, pantheonHome } = world;
  const { run, calls } = makeDispatchAgentRun({
    createResponse: () => ({ code: 0, stdout: JSON.stringify({ id: NEW_AGENT_ID }), stderr: '' }),
    ...runOpts
  });
  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp,
      ...provisionOpts
    });
    const metaText = fs.readFileSync(path.join(metaRepo, 'repos.yaml'), 'utf8');
    const agentCalls = (verb) =>
      calls.filter((c) => c.cmd === 'multica' && c.args[0] === 'agent' && c.args[1] === verb);
    return {
      rep,
      calls,
      metaText,
      agentCalls,
      result: rep.results?.find((r) => r.step === 'create-dispatch-agent')
    };
  } finally {
    cleanupDispatchAgentWorld(world);
  }
}

const instructionsArg = (call) => call.args[call.args.indexOf('--instructions') + 1];

test('provision(): create-dispatch-agent never passes the reference agent NAME to `multica agent get`', async () => {
  const { result, agentCalls } = await runDispatchIdentity();
  assert.equal(result.ok, true, JSON.stringify(result));
  const gets = agentCalls('get');
  // The reference agent, by id, then (PANT-3788) the read-back of the new one.
  assert.equal(gets.length, 2);
  assert.equal(gets[0].args[2], AURIGA_BUILD_ID);
  assert.notEqual(gets[1].args[2], AURIGA_BUILD_ID);
});

test('provision(): create-dispatch-agent fails with the known agent names when the reference agent is not in `multica agent list`', async () => {
  const { result, agentCalls, metaText } = await runDispatchIdentity({
    provisionOpts: { referenceAgent: 'nosuch-build' }
  });
  assert.equal(result.ok, false);
  assert.match(result.detail, /reference agent "nosuch-build" not found/);
  assert.match(result.detail, /auriga-build/, 'the error lists the agents that do exist');
  assert.match(result.detail, /--reference-agent/);
  assert.equal(agentCalls('get').length, 0);
  assert.equal(agentCalls('create').length, 0);
  assert.doesNotMatch(metaText, /create-dispatch-agent:\s*done/);
});

test('provision(): create-dispatch-agent skips archived agents and refuses an ambiguous reference name', async () => {
  const archived = await runDispatchIdentity({
    runOpts: {
      agentListResponse: () => ({
        code: 0,
        stdout: JSON.stringify([
          { id: AURIGA_BUILD_ID, name: 'auriga-build', archived_at: '2026-10-01T00:00:00Z' }
        ]),
        stderr: ''
      })
    }
  });
  assert.equal(archived.result.ok, false);
  assert.match(archived.result.detail, /reference agent "auriga-build" not found/);

  const twins = await runDispatchIdentity({
    runOpts: {
      agentListResponse: () => ({
        code: 0,
        stdout: JSON.stringify([
          { id: AURIGA_BUILD_ID, name: 'auriga-build' },
          { id: CONSUS_BUILD_ID, name: 'auriga-build' }
        ]),
        stderr: ''
      })
    }
  });
  assert.equal(twins.result.ok, false);
  assert.match(twins.result.detail, /2 agents are named "auriga-build"/);
  assert.match(twins.result.detail, new RegExp(AURIGA_BUILD_ID));
  assert.equal(twins.agentCalls('create').length, 0);
});

test('provision(): create-dispatch-agent surfaces a failing `multica agent list` instead of guessing an id', async () => {
  let listCalls = 0;
  const { result, agentCalls } = await runDispatchIdentity({
    runOpts: {
      // The probe's own list (first call) answers; the step's lookup fails.
      agentListResponse: () =>
        ++listCalls === 1
          ? { code: 0, stdout: JSON.stringify(REFERENCE_ROSTER), stderr: '' }
          : { code: 1, stdout: '', stderr: 'multica: connection refused' }
    }
  });
  assert.equal(result.ok, false);
  assert.match(result.detail, /multica agent list/);
  assert.match(result.detail, /connection refused/);
  assert.equal(agentCalls('get').length, 0);
  assert.equal(agentCalls('create').length, 0);
});

test('provision(): create-dispatch-agent accepts a reference agent id as-is and takes the name from `agent get`', async () => {
  const { result, agentCalls } = await runDispatchIdentity({
    runOpts: {
      // Not in the roster at all: an id needs no list lookup.
      agentListResponse: () => ({ code: 0, stdout: '[]', stderr: '' }),
      getResponse: () => ({
        code: 0,
        stdout: JSON.stringify({
          id: CONSUS_BUILD_ID,
          name: 'consus-build',
          instructions: `You are a Consus build agent for mdostal/consus.\n${identityNote('consus-build', CONSUS_BUILD_ID)}`,
          runtime_id: 'rt-consus'
        }),
        stderr: ''
      })
    },
    provisionOpts: { referenceAgent: CONSUS_BUILD_ID }
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(agentCalls('get')[0].args[2], CONSUS_BUILD_ID);
  const final = instructionsArg(agentCalls('update')[0]);
  // Repo name derived from the fetched agent's name, not from the id.
  assert.ok(final.includes('You are a Newrepo build agent for mdostal/newrepo.'));
  assert.ok(final.includes(identityNote('newrepo-build', NEW_AGENT_ID)));
});

test("provision(): create-dispatch-agent rewrites the identity line and Pantheon-Agent trailer to the new agent's own name and id", async () => {
  const reference =
    `You are an Auriga build agent for mdostal/auriga.\n\n` +
    `${identityNote('auriga-build', AURIGA_BUILD_ID)}\n- Run /hive:execute for auriga tasks.`;
  const { result, agentCalls, metaText } = await runDispatchIdentity({
    runOpts: {
      getResponse: () => ({
        code: 0,
        stdout: JSON.stringify({
          id: AURIGA_BUILD_ID,
          name: 'auriga-build',
          instructions: reference,
          runtime_id: 'rt-reference'
        }),
        stderr: ''
      })
    }
  });
  assert.equal(result.ok, true, JSON.stringify(result));

  // The id does not exist before create, so the create call must not carry
  // the reference agent's id (a commit trailer crediting another agent).
  const creates = agentCalls('create');
  assert.equal(creates.length, 1);
  assert.ok(!instructionsArg(creates[0]).includes(AURIGA_BUILD_ID));

  const updates = agentCalls('update');
  assert.equal(updates.length, 1);
  assert.deepEqual(updates[0].args.slice(0, 4), [
    'agent',
    'update',
    NEW_AGENT_ID,
    '--instructions'
  ]);
  assert.deepEqual(updates[0].args.slice(5), []);
  const final = instructionsArg(updates[0]);
  assert.equal(
    final,
    `You are an Newrepo build agent for mdostal/newrepo.\n\n` +
      `${identityNote('newrepo-build', NEW_AGENT_ID)}\n- Run /hive:execute for newrepo tasks.`
  );
  assert.ok(!final.includes(AURIGA_BUILD_ID));
  assert.ok(!final.includes('auriga-build'));

  assert.match(result.detail, new RegExp(`identity set to newrepo-build \\(${NEW_AGENT_ID}\\)`));
  assert.match(metaText, /create-dispatch-agent:\s*done/);
});

test('provision(): create-dispatch-agent names the new agent <repo>-build in its identity even when the reference agent is not a *-build agent', async () => {
  const { result, agentCalls } = await runDispatchIdentity({
    runOpts: {
      getResponse: () => ({
        code: 0,
        stdout: JSON.stringify({
          id: CONSUS_DEV_ID,
          name: 'consus-dev',
          instructions: identityNote('consus-dev', CONSUS_DEV_ID),
          runtime_id: 'rt-consus'
        }),
        stderr: ''
      })
    },
    provisionOpts: { referenceAgent: 'consus-dev' }
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(agentCalls('get')[0].args[2], CONSUS_DEV_ID);
  assert.equal(
    instructionsArg(agentCalls('update')[0]),
    identityNote('newrepo-build', NEW_AGENT_ID)
  );
});

test('provision(): create-dispatch-agent sends no `agent update` when the reference instructions carry no agent id', async () => {
  const { result, agentCalls } = await runDispatchIdentity();
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(agentCalls('create').length, 1);
  assert.equal(agentCalls('update').length, 0);
});

test('provision(): create-dispatch-agent fails (not done) when the identity rewrite cannot be applied, and says how to finish it', async () => {
  const getResponse = () => ({
    code: 0,
    stdout: JSON.stringify({
      id: AURIGA_BUILD_ID,
      name: 'auriga-build',
      instructions: identityNote('auriga-build', AURIGA_BUILD_ID),
      runtime_id: 'rt-reference'
    }),
    stderr: ''
  });

  const updateFails = await runDispatchIdentity({
    runOpts: {
      getResponse,
      updateResponse: () => ({ code: 1, stdout: '', stderr: 'multica: forbidden' })
    }
  });
  assert.equal(updateFails.result.ok, false);
  assert.match(updateFails.result.detail, /forbidden/);
  assert.match(updateFails.result.detail, new RegExp(`multica agent update ${NEW_AGENT_ID}`));
  assert.doesNotMatch(updateFails.metaText, /create-dispatch-agent:\s*done/);

  const noId = await runDispatchIdentity({
    runOpts: { getResponse, createResponse: () => ({ code: 0, stdout: 'created', stderr: '' }) }
  });
  assert.equal(noId.result.ok, false);
  assert.match(noId.result.detail, /no agent id/);
  assert.equal(noId.agentCalls('update').length, 0);
  assert.doesNotMatch(noId.metaText, /create-dispatch-agent:\s*done/);
});

test('provision() --dry: the create-dispatch-agent runtime lookup resolves the reference agent name to an id first', async () => {
  const { rep, agentCalls } = await runDispatchIdentity({
    provisionOpts: { dry: true, env: {}, referenceAgent: 'consus-build' }
  });
  const entry = rep.plan.find((p) => p.step === 'create-dispatch-agent');
  assert.equal(entry.runtimeId, 'rt-reference');
  assert.equal(agentCalls('get')[0].args[2], CONSUS_BUILD_ID);
  assert.equal(agentCalls('create').length, 0);
  assert.equal(agentCalls('update').length, 0);
});

// --- create-dispatch-agent: --runtime-id resolution (PANT-892) -----------
// `multica agent create` requires --runtime-id. Order: opts.runtimeId (the
// --runtime-id flag), VULCAN_RUNTIME_ID, then the reference agent's own
// runtime_id. None resolved -> ok:false naming both, and no create call.

const RUNTIME_REF_INSTRUCTIONS = 'You are an Auriga build agent for mdostal/auriga.';

async function runDispatchWithRuntime({ getStdout, provisionOpts = {} }) {
  const world = setupDispatchAgentWorld();
  const { codeRoot, metaRepo, pantheonHome } = world;
  const { run, calls } = makeDispatchAgentRun({
    agentList: () => [],
    getResponse: () => ({ code: 0, stdout: getStdout, stderr: '' })
  });
  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp,
      ...provisionOpts
    });
    const metaText = fs.readFileSync(path.join(metaRepo, 'repos.yaml'), 'utf8');
    return { rep, calls, metaText };
  } finally {
    cleanupDispatchAgentWorld(world);
  }
}

const agentCreateCalls = (calls) =>
  calls.filter((c) => c.cmd === 'multica' && c.args[0] === 'agent' && c.args[1] === 'create');

test('provision(): create-dispatch-agent passes the --runtime-id flag value, overriding env and the reference agent', async () => {
  const { rep, calls } = await runDispatchWithRuntime({
    getStdout: JSON.stringify({
      instructions: RUNTIME_REF_INSTRUCTIONS,
      runtime_id: 'rt-reference'
    }),
    provisionOpts: { runtimeId: 'rt-flag', env: { VULCAN_RUNTIME_ID: 'rt-env' } }
  });
  const result = rep.results.find((r) => r.step === 'create-dispatch-agent');
  assert.equal(result.ok, true, JSON.stringify(result));
  const creates = agentCreateCalls(calls);
  assert.equal(creates.length, 1);
  assert.deepEqual(creates[0].args, [
    'agent',
    'create',
    '--name',
    'newrepo-build',
    '--runtime-id',
    'rt-flag',
    '--instructions',
    'You are an Newrepo build agent for mdostal/newrepo.',
    ...OPEN_AGENT_FLAGS
  ]);
});

test('provision(): create-dispatch-agent falls back to VULCAN_RUNTIME_ID when no flag is given', async () => {
  const { rep, calls } = await runDispatchWithRuntime({
    getStdout: JSON.stringify({
      instructions: RUNTIME_REF_INSTRUCTIONS,
      runtime_id: 'rt-reference'
    }),
    provisionOpts: { env: { VULCAN_RUNTIME_ID: 'rt-env' } }
  });
  assert.equal(rep.results.find((r) => r.step === 'create-dispatch-agent').ok, true);
  assert.deepEqual(agentCreateCalls(calls)[0].args, [
    'agent',
    'create',
    '--name',
    'newrepo-build',
    '--runtime-id',
    'rt-env',
    '--instructions',
    'You are an Newrepo build agent for mdostal/newrepo.',
    ...OPEN_AGENT_FLAGS
  ]);
});

test("provision(): create-dispatch-agent uses the reference agent's runtime_id when neither flag nor env is set", async () => {
  const { rep, calls } = await runDispatchWithRuntime({
    getStdout: JSON.stringify({
      instructions: RUNTIME_REF_INSTRUCTIONS,
      runtime_id: 'rt-reference'
    }),
    provisionOpts: { env: {} }
  });
  const result = rep.results.find((r) => r.step === 'create-dispatch-agent');
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.match(result.detail, /runtime rt-reference from reference-agent/);
  assert.deepEqual(agentCreateCalls(calls)[0].args, [
    'agent',
    'create',
    '--name',
    'newrepo-build',
    '--runtime-id',
    'rt-reference',
    '--instructions',
    'You are an Newrepo build agent for mdostal/newrepo.',
    ...OPEN_AGENT_FLAGS
  ]);
});

test('provision(): create-dispatch-agent fails with an actionable error and never calls agent create when no runtime id resolves', async () => {
  const { rep, calls, metaText } = await runDispatchWithRuntime({
    getStdout: JSON.stringify({ instructions: RUNTIME_REF_INSTRUCTIONS }),
    provisionOpts: { env: {} }
  });
  const result = rep.results.find((r) => r.step === 'create-dispatch-agent');
  assert.equal(result.ok, false);
  assert.match(result.detail, /--runtime-id <id>/);
  assert.match(result.detail, /VULCAN_RUNTIME_ID/);
  assert.equal(agentCreateCalls(calls).length, 0, 'no invalid agent create call may be sent');
  assert.doesNotMatch(metaText, /create-dispatch-agent:\s*done/);
});

test('provision() --dry: the create-dispatch-agent plan entry shows the resolved runtime id', async () => {
  const fromRef = await runDispatchWithRuntime({
    getStdout: JSON.stringify({
      instructions: RUNTIME_REF_INSTRUCTIONS,
      runtime_id: 'rt-reference'
    }),
    provisionOpts: { dry: true, env: {} }
  });
  const refEntry = fromRef.rep.plan.find((p) => p.step === 'create-dispatch-agent');
  assert.equal(refEntry.runtimeId, 'rt-reference');
  assert.equal(refEntry.runtimeSource, 'reference-agent');
  assert.equal(fromRef.rep.results, undefined);
  assert.equal(agentCreateCalls(fromRef.calls).length, 0);

  const fromFlag = await runDispatchWithRuntime({
    getStdout: JSON.stringify({
      instructions: RUNTIME_REF_INSTRUCTIONS,
      runtime_id: 'rt-reference'
    }),
    provisionOpts: { dry: true, runtimeId: 'rt-flag', env: {} }
  });
  const flagEntry = fromFlag.rep.plan.find((p) => p.step === 'create-dispatch-agent');
  assert.equal(flagEntry.runtimeId, 'rt-flag');
  assert.equal(flagEntry.runtimeSource, 'flag');
  assert.ok(
    !fromFlag.calls.some(
      (c) => c.cmd === 'multica' && c.args[0] === 'agent' && c.args[1] === 'get'
    ),
    'an explicit runtime id needs no reference-agent lookup in dry mode'
  );

  const none = await runDispatchWithRuntime({
    getStdout: JSON.stringify({ instructions: RUNTIME_REF_INSTRUCTIONS }),
    provisionOpts: { dry: true, env: {} }
  });
  const noneEntry = none.rep.plan.find((p) => p.step === 'create-dispatch-agent');
  assert.equal(noneEntry.runtimeId, undefined);
  assert.match(noneEntry.runtimeError, /--runtime-id <id>.*VULCAN_RUNTIME_ID/);
});

// --- p-15: `vulcan import` mode --------------------------------------------
// import reuses provision()'s FULL gap-detection (probeState()/planProvision())
// to bring an ALREADY-EXISTING repo to the same end state, with two
// import-specific safety guards: seeding is off by DEFAULT (opts.noSeed/
// opts.noSeedDev — see bin/vulcan.mjs's `import` command), and --verify-only
// (opts.verifyOnly) computes state+plan with zero mutation (see provision()'s
// early return in lib/provision.mjs, reusing opts.dry's existing short-circuit).

test('planProvision: --no-seed-dev skips seed-dev-branch alone, even though main already exists and dev does not', () => {
  const steps = planProvision(
    {
      repoExists: true,
      hasDefaultBranch: true,
      hasDevBranch: false,
      hasBranchPolicy: true,
      hasLocalCheckout: true,
      hasVisionScaffold: true,
      inMulticaRegistry: true,
      inMeta: true
    },
    { noSeedDev: true, noBrand: true }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local']);
  assert.ok(!steps.includes('seed-dev-branch'));
});

test('planProvision: import-mode default (noSeed + noSeedDev together) skips BOTH seed steps for an already-existing, branchless repo', () => {
  // The exact shape `vulcan import` targets by default: a real, already
  // existing repo that happens to have no branches yet. Unlike a fresh
  // greenfield provision, seeding it is actively wrong unless the operator
  // explicitly opts back in (--seed/--seed-dev at the CLI layer).
  const steps = planProvision(
    {
      repoExists: true,
      hasDefaultBranch: false,
      hasDevBranch: false,
      hasBranchPolicy: true,
      hasLocalCheckout: true,
      hasVisionScaffold: true,
      inMulticaRegistry: true,
      inMeta: true
    },
    { noSeed: true, noSeedDev: true, noBrand: true }
  ).map((p) => p.step);
  assert.deepEqual(steps, ['fetch-local']);
  assert.ok(!steps.includes('seed-default-branch'));
  assert.ok(!steps.includes('seed-dev-branch'));
});

test('planProvision: partial-existing-repo (import) — plan contains only the genuinely missing items across every checklist entry', () => {
  const state = {
    repoExists: true, // done
    hasDefaultBranch: true, // done (real repo, real branches)
    hasDevBranch: false, // MISSING
    hasBranchPolicy: false, // MISSING
    hasLocalCheckout: false, // MISSING
    hasVisionScaffold: false, // MISSING
    inMulticaRegistry: true, // done
    inMeta: false, // MISSING
    hasBranding: true, // done
    hasPantheonLink: false, // MISSING
    hasPantheonLinkConflict: false,
    hasGodsYamlEntry: true, // done
    hasGateSteps: true, // done
    hasMulticaProject: false, // MISSING
    hasMnemosyneScope: true, // done
    hasDispatchAgent: false // MISSING (gated on create-multica-project, planned this same run)
  };
  const steps = planProvision(state, {
    noSeed: true,
    noSeedDev: true, // import default: a missing dev branch must not resurrect seed-dev-branch
    pantheonHome: '/tmp/pantheon-home'
  }).map((p) => p.step);

  assert.deepEqual(steps, [
    'clone-local',
    'configure-branch-policy',
    'record-meta',
    'setup-vision',
    'plan-product-ui',
    'link-pantheon-repos',
    'create-multica-project',
    'create-dispatch-agent'
  ]);
  for (const alreadyDone of [
    'create-github-repo',
    'seed-default-branch',
    'seed-dev-branch',
    'register-multica',
    'setup-branding',
    'register-gods-yaml',
    'register-mnemosyne-scope'
  ]) {
    assert.ok(!steps.includes(alreadyDone), `${alreadyDone} must be absent — already satisfied`);
  }
});

test('planProvision: R-4 duplicate-registration guard — a pre-existing Multica project AND gods.yaml entry (registered outside Vulcan) both stay OUT of the plan', () => {
  // This epic's core safety promise: a repo whose Multica project and
  // pantheon-v2 gods.yaml entry were already registered by SOME OTHER MEANS
  // (not this Vulcan run) shows both as already-true in live state.
  // Importing it must NOT re-register either one — asserted directly against
  // the two step ids, not merely "the run doesn't crash".
  const state = {
    repoExists: true,
    hasDefaultBranch: true,
    hasDevBranch: true,
    hasBranchPolicy: true,
    hasLocalCheckout: true,
    hasVisionScaffold: true,
    inMulticaRegistry: true,
    inMeta: true,
    hasBranding: true,
    hasPantheonLink: true,
    hasPantheonLinkConflict: false,
    hasGodsYamlEntry: true, // already registered outside Vulcan
    hasGateSteps: true, // done
    hasMulticaProject: true, // already registered outside Vulcan
    hasMnemosyneScope: true,
    hasDispatchAgent: true
  };
  const steps = planProvision(state, {
    noSeed: true,
    noSeedDev: true,
    pantheonHome: '/tmp/pantheon-home'
  }).map((p) => p.step);

  assert.ok(
    !steps.includes('create-multica-project'),
    'create-multica-project must be absent — a Multica project already exists'
  );
  assert.ok(
    !steps.includes('register-gods-yaml'),
    'register-gods-yaml must be absent — a gods.yaml entry already exists'
  );
  // Every other item in this fixture is also already satisfied, so the only
  // thing left in the plan is the always-refresh fetch-local — proving these
  // two aren't merely crowded out by something else, they're genuinely
  // recognized as already done.
  assert.deepEqual(steps, ['fetch-local']);
});

test('provision(): opts.verifyOnly returns dry:true + verifyOnly:true alongside a real computed state/plan, same early-return shape as opts.dry', async () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-verifyonly-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-verifyonly-meta-'));
  const run = (cmd, args = []) => {
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return { code: 0, stdout: '{"name":"newrepo"}', stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'api' && String(args[1] || '').includes('/branches')) {
      return branchesReply(args, []);
    }
    if (cmd === 'gh' && args[0] === 'api') {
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
    return { code: 0, stdout: '[]', stderr: '' };
  };

  try {
    const rep = await provision('mdostal/newrepo', {
      run,
      codeRoot,
      metaRepo,
      profile: 'test',
      multicaHome: MULTICA_HOME,
      verifyOnly: true,
      // import-mode defaults, just like `vulcan import` would pass them —
      // verifyOnly must short-circuit before any of this even matters.
      noSeed: true,
      noSeedDev: true
    });

    assert.equal(rep.dry, true);
    assert.equal(rep.verifyOnly, true);
    assert.ok(rep.state, 'state must be a real, computed probeState() result');
    assert.ok(Array.isArray(rep.plan) && rep.plan.length > 0, 'plan must be real and non-empty');
    assert.equal(
      rep.results,
      undefined,
      'the executor loop must never run — no results array at all'
    );
    // PANT-2260: a repo with no workflows plans no workflow step.
    assert.ok(
      !rep.plan.some((p) => /workflow|scaffold-ci/i.test(`${p.step} ${p.detail ?? ''}`)),
      JSON.stringify(rep.plan.map((p) => p.step))
    );
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

// --- PANT-1312: Multica profile is --profile / VULCAN_MULTICA_PROFILE, never a
// hard-coded 'dostal', and a missing profile fails loudly.

test('probeState(): a missing named profile throws before any shell-out, instead of reading as "not registered"', async () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-profile-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-profile-meta-'));
  const calls = [];
  const run = (cmd, args) => {
    calls.push({ cmd, args });
    return { code: 0, stdout: '', stderr: '' };
  };
  try {
    await assert.rejects(
      () =>
        probeState('mdostal/newrepo', {
          run,
          codeRoot,
          metaRepo,
          profile: 'dostal',
          multicaHome: MULTICA_HOME
        }),
      /Multica profile "dostal" not found/
    );
    assert.equal(calls.length, 0);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test('provision(): a missing profile from VULCAN_MULTICA_PROFILE throws before any step runs', async () => {
  const calls = [];
  const run = (cmd, args) => {
    calls.push({ cmd, args });
    return { code: 0, stdout: '', stderr: '' };
  };
  await assert.rejects(
    () =>
      provision('mdostal/newrepo', {
        run,
        env: { VULCAN_MULTICA_PROFILE: 'nope' },
        multicaHome: MULTICA_HOME,
        dry: true
      }),
    /Multica profile "nope" not found/
  );
  assert.equal(calls.length, 0);
});

test('probeState(): profile from VULCAN_MULTICA_PROFILE targets repo list; no profile at all passes no --profile', async () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-profile-env-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-profile-env-meta-'));
  const repoListArgs = [];
  const run = (cmd, args) => {
    if (cmd === 'multica' && args.includes('repo') && args.includes('list')) {
      repoListArgs.push(args);
      return {
        code: 0,
        stdout: JSON.stringify([{ url: 'https://github.com/mdostal/newrepo' }]),
        stderr: ''
      };
    }
    return { code: 1, stdout: '', stderr: '' };
  };
  try {
    const viaEnv = await probeState('mdostal/newrepo', {
      run,
      codeRoot,
      metaRepo,
      env: { VULCAN_MULTICA_PROFILE: 'test' },
      multicaHome: MULTICA_HOME
    });
    assert.equal(viaEnv.inMulticaRegistry, true);
    assert.deepEqual(repoListArgs[0], ['--profile', 'test', 'repo', 'list', '--output', 'json']);

    const viaDefault = await probeState('mdostal/newrepo', { run, codeRoot, metaRepo, env: {} });
    assert.equal(viaDefault.inMulticaRegistry, true);
    assert.deepEqual(repoListArgs[1], ['repo', 'list', '--output', 'json']);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

test('probeState(): a failed `multica repo list` reports multicaRegistryError, not just inMulticaRegistry:false', async () => {
  const codeRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-registry-err-code-'));
  const metaRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-probe-registry-err-meta-'));
  const run = (cmd, args) => {
    if (cmd === 'multica' && args.includes('repo') && args.includes('list')) {
      return { code: 1, stdout: '', stderr: "No server configured. Run 'multica setup' first.\n" };
    }
    return { code: 1, stdout: '', stderr: '' };
  };
  try {
    const state = await probeState('mdostal/newrepo', { run, codeRoot, metaRepo, env: {} });
    assert.equal(state.inMulticaRegistry, false);
    assert.equal(state.multicaRegistryError, "No server configured. Run 'multica setup' first.");
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});

/** PANT-3439: push a `dev` branch carrying `godsYaml` to pantheon-v2's bare
 * origin (main keeps its own text), as pantheon-v2 lands work on dev first. */
function pushPantheonV2Dev(bareDir, godsYaml) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-3439-dev-'));
  execFileSync('git', ['clone', '--quiet', bareDir, dir]);
  execFileSync('git', ['-C', dir, 'config', 'user.email', 'test@vulcan.local']);
  execFileSync('git', ['-C', dir, 'config', 'user.name', 'Vulcan Test']);
  execFileSync('git', ['-C', dir, 'checkout', '--quiet', '-b', 'dev']);
  fs.writeFileSync(path.join(dir, GODS_YAML_RELPATH), godsYaml);
  execFileSync('git', ['-C', dir, 'commit', '--quiet', '-am', 'register on dev']);
  execFileSync('git', ['-C', dir, 'push', '--quiet', 'origin', 'dev']);
  fs.rmSync(dir, { recursive: true, force: true });
}

test('PANT-3439 register-gate-steps: entry only on pantheon-v2 dev -- read from dev, PR branched off and based on dev', async () => {
  const pantheonHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-3439-home-'));
  const { codeRoot, metaRepo } = setupGodsYamlHostWorld(pantheonHome);
  const host = 'host:\n  name: pantheon\n  repo: mdostal/pantheon-v2\n  working_branch: dev\n';
  const { bareDir, pantheonV2Path } = setupPantheonV2Checkout(pantheonHome, {
    initialGodsYaml: host + 'gods:\n  - name: other\n    repo: mdostal/other\n'
  });
  pushPantheonV2Dev(
    bareDir,
    host +
      'gods:\n  - name: other\n    repo: mdostal/other\n' +
      '  - name: newrepo\n    repo: mdostal/newrepo\n    phase: building\n'
  );
  let prCreateArgs = null;
  const { run } = makeGodsYamlRun({
    pantheonV2Path,
    hasVerifyScript: true,
    prCreateUrl: 'https://github.com/mdostal/pantheon-v2/pull/11',
    onCall: (cmd, args) => {
      if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'create') prCreateArgs = args;
    }
  });

  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
    });
    // Before the fix the entry (dev only) was missed and register-gods-yaml
    // was planned instead, as if the god were unregistered.
    assert.deepEqual(
      rep.plan.map((p) => p.step),
      ['fetch-local', 'register-gate-steps']
    );
    const result = rep.results.find((r) => r.step === 'register-gate-steps');
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(prCreateArgs[prCreateArgs.indexOf('--base') + 1], 'dev');
    const parent = execFileSync('git', ['-C', bareDir, 'rev-parse', 'vulcan/gate-steps-newrepo^'], {
      encoding: 'utf8'
    }).trim();
    const dev = execFileSync('git', ['-C', bareDir, 'rev-parse', 'dev'], {
      encoding: 'utf8'
    }).trim();
    assert.equal(parent, dev);
    const patched = execFileSync(
      'git',
      ['-C', bareDir, 'show', 'vulcan/gate-steps-newrepo:pantheon.gods.yaml'],
      { encoding: 'utf8' }
    );
    assert.match(patched, /name: other[\s\S]*name: newrepo[\s\S]*gate_steps:/);
  } finally {
    cleanupGodsYamlWorld({ codeRoot, metaRepo, pantheonHome, bareDir });
  }
});

test('PANT-3439 checkGodsYamlRegistered: reports the branch it read (working vs default)', () => {
  const pantheonHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-3439-check-'));
  const host = 'host:\n  name: pantheon\n  repo: mdostal/pantheon-v2\n  working_branch: dev\n';
  const { bareDir, pantheonV2Path } = setupPantheonV2Checkout(pantheonHome, {
    initialGodsYaml: host + 'gods: []\n',
    withDev: false
  });
  try {
    // host names dev but origin has no dev yet: fall back to main.
    let check = checkGodsYamlRegistered(execRun, pantheonV2Path, 'newrepo', 'mdostal/newrepo');
    assert.deepEqual([check.ok, check.baseBranch, check.defaultBranch], [true, 'main', 'main']);
    pushPantheonV2Dev(bareDir, host + 'gods:\n  - name: newrepo\n    repo: mdostal/newrepo\n');
    check = checkGodsYamlRegistered(execRun, pantheonV2Path, 'newrepo', 'mdostal/newrepo');
    assert.deepEqual(
      [check.ok, check.hasEntry, check.baseBranch, check.defaultBranch],
      [true, true, 'dev', 'main']
    );
  } finally {
    fs.rmSync(pantheonHome, { recursive: true, force: true });
    fs.rmSync(bareDir, { recursive: true, force: true });
  }
});

test('PANT-3439 pantheonV2CheckoutPath: accepts the parent or the pantheon-v2 checkout itself', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-3439-path-'));
  try {
    const parent = path.join(root, 'code');
    const checkout = path.join(parent, 'pantheon-v2');
    // Nothing exists yet: the parent convention, so errors name <home>/pantheon-v2.
    assert.equal(pantheonV2CheckoutPath(parent), checkout);
    fs.mkdirSync(path.join(checkout, '.git'), { recursive: true });
    assert.equal(pantheonV2CheckoutPath(parent), checkout);
    assert.equal(pantheonV2CheckoutPath(checkout), checkout);
    // A checkout under another directory name is recognised by its gods.yaml.
    const renamed = path.join(root, 'pv2');
    fs.mkdirSync(path.join(renamed, '.git'), { recursive: true });
    fs.writeFileSync(path.join(renamed, GODS_YAML_RELPATH), 'gods: []\n');
    assert.equal(pantheonV2CheckoutPath(renamed), renamed);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

// --- PANT-3788: a step is ok only after its result was read back ----------

test('provision(): create-dispatch-agent is NOT ok when the created agent reads back private with no model, and says how to fix it (PANT-3788)', async () => {
  const world = setupDispatchAgentWorld();
  const { codeRoot, metaRepo, pantheonHome } = world;
  const { run } = makeDispatchAgentRun({
    createdAgentResponse: (_args, created) => ({
      code: 0,
      stdout: JSON.stringify({
        id: created.id,
        name: 'newrepo-build',
        permission_mode: 'private',
        invocation_targets: [],
        model: ''
      }),
      stderr: ''
    })
  });
  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp
    });
    const result = rep.results.find((r) => r.step === 'create-dispatch-agent');
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.match(result.detail, /permission_mode is "private"/);
    assert.match(result.detail, /no workspace invocation target/);
    assert.match(result.detail, /no model/);
    assert.match(
      result.detail,
      /multica agent update agent-1 --permission-mode public_to --public-to-workspace --model claude-opus-5-5/
    );
    const metaText = fs.readFileSync(path.join(metaRepo, 'repos.yaml'), 'utf8');
    assert.doesNotMatch(metaText, /create-dispatch-agent:\s*done/);
  } finally {
    cleanupDispatchAgentWorld(world);
  }
});

test('provision(): create-dispatch-agent creates nothing when neither the reference agent nor VULCAN_AGENT_MODEL names a model (PANT-3788)', async () => {
  const world = setupDispatchAgentWorld();
  const { codeRoot, metaRepo, pantheonHome } = world;
  const { run, calls } = makeDispatchAgentRun({ referenceModel: null });
  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp,
      env: {}
    });
    const result = rep.results.find((r) => r.step === 'create-dispatch-agent');
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.match(result.detail, /VULCAN_AGENT_MODEL/);
    assert.equal(
      calls.filter((c) => c.cmd === 'multica' && c.args[0] === 'agent' && c.args[1] === 'create')
        .length,
      0,
      'no agent may be created without a model'
    );
  } finally {
    cleanupDispatchAgentWorld(world);
  }
});

test('dispatchAgentProblems / resolveDispatchAgentModel (PANT-3788)', () => {
  assert.deepEqual(
    dispatchAgentProblems({
      permission_mode: 'public_to',
      invocation_targets: [{ target_type: 'workspace', target_id: 'ws' }],
      model: 'm'
    }),
    []
  );
  assert.equal(
    dispatchAgentProblems({ permission_mode: 'private', invocation_targets: [], model: '' }).length,
    3
  );
  assert.deepEqual(dispatchAgentProblems(null), ['`multica agent get` returned no agent JSON']);
  assert.equal(
    resolveDispatchAgentModel('{"model":"ref-model"}', { VULCAN_AGENT_MODEL: 'env' }),
    'ref-model'
  );
  assert.equal(resolveDispatchAgentModel('{"model":""}', { VULCAN_AGENT_MODEL: 'env' }), 'env');
  assert.equal(resolveDispatchAgentModel('raw text', {}), '');
});

test('provision(): create-multica-project is NOT ok when the created project is not in `multica project list` afterwards (PANT-3788)', async () => {
  const world = setupMulticaProjectWorld();
  const { codeRoot, metaRepo, pantheonHome } = world;
  const { run } = makeMulticaProjectRun({ projectList: () => [], listsCreated: false });
  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true,
      pantheonHome,
      runHttp: fakeMnemosyneRunHttp,
      workspace: 'my-workspace'
    });
    const result = rep.results.find((r) => r.step === 'create-multica-project');
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.match(result.detail, /not in `multica project list`/);
    const metaText = fs.readFileSync(path.join(metaRepo, 'repos.yaml'), 'utf8');
    assert.doesNotMatch(metaText, /create-multica-project:\s*done/);
  } finally {
    cleanupMulticaProjectWorld(world);
  }
});

test('planProvision: the Multica project, Mnemosyne scope and dispatch agent come before register-gods-yaml, so the entry can name them (PANT-3788)', () => {
  const plan = planProvision('mdostal/newrepo', {
    exists: true,
    hasLocal: true,
    pantheonHome: '/tmp/ph',
    hasPantheonLink: false
  }).map((p) => p.step);
  const at = (s) => plan.indexOf(s);
  for (const s of [
    'create-multica-project',
    'register-mnemosyne-scope',
    'create-dispatch-agent',
    'register-gods-yaml'
  ]) {
    assert.ok(at(s) >= 0, `${s} missing from ${plan.join(', ')}`);
  }
  assert.ok(at('create-multica-project') < at('register-gods-yaml'));
  assert.ok(at('create-dispatch-agent') < at('register-gods-yaml'));
  assert.ok(at('register-mnemosyne-scope') < at('register-gods-yaml'));
});

test('repoScriptPath: only a relative path in the first word is a repo script (PANT-3788)', () => {
  assert.equal(repoScriptPath('scripts/verify'), 'scripts/verify');
  assert.equal(repoScriptPath('./bin/check --fast'), 'bin/check');
  assert.equal(repoScriptPath('bash scripts/verify'), '');
  assert.equal(repoScriptPath('npm test'), '');
  assert.equal(repoScriptPath('/usr/bin/make'), '');
  assert.equal(repoScriptPath('../outside/x'), '');
  assert.equal(repoScriptPath('$HOME/x'), '');
  assert.equal(repoScriptPath(''), '');
});

test('resolveGateSteps: a declared step whose script is not on the branch is not registered, and the detail points at vulcan#59 (PANT-3788 gap 6)', () => {
  const probes = [];
  const run = (cmd, args) => {
    probes.push(args[1]);
    if (String(args[1]).includes('scripts/verify'))
      return { code: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' };
    return { code: 0, stdout: 'bin/check', stderr: '' };
  };
  const declared = [
    { step: 'verify', command: 'scripts/verify' },
    { step: 'check', command: './bin/check' },
    { step: 'test', command: 'npm test' }
  ];
  const r = resolveGateSteps(run, 'mdostal/newrepo', { declared, ref: 'dev' });
  assert.equal(r.ok, true);
  assert.deepEqual(
    r.steps.map((s) => s.step),
    ['check', 'test']
  );
  assert.deepEqual(r.missing, ['verify (scripts/verify)']);
  assert.match(r.detail, /vulcan#59/);
  assert.deepEqual(probes, [
    'repos/mdostal/newrepo/contents/scripts/verify?ref=dev',
    'repos/mdostal/newrepo/contents/bin/check?ref=dev'
  ]);

  const broken = resolveGateSteps(
    () => ({ code: 1, stdout: '', stderr: 'HTTP 502' }),
    'mdostal/newrepo',
    {
      declared: [{ step: 'verify', command: 'scripts/verify' }]
    }
  );
  assert.equal(broken.ok, false);
  assert.match(broken.detail, /HTTP 502/);
});

test('oneLineRole / buildGodEntry: --description becomes a one-line role, human_merge defaults to false (PANT-3788 gap 2)', () => {
  assert.equal(
    oneLineRole('\n  Digital   twin of one person \nmore'),
    'Digital twin of one person'
  );
  assert.equal(oneLineRole(''), '');
  const e = buildGodEntry({
    slug: 'mdostal/sosia',
    repo: 'sosia',
    role: 'Digital twin',
    multicaAgent: 'sosia-build',
    multicaProject: 'proj-9'
  });
  assert.equal(e.role, 'Digital twin');
  assert.equal(e.human_merge, false);
  assert.equal(e.multica_agent, 'sosia-build');
  assert.equal(e.multica_project, 'proj-9');
  assert.deepEqual(Object.keys(e).slice(0, 3), ['name', 'repo', 'human_merge']);
});

test('verifyPushedGodEntry: empty when the pushed entry matches, names every field that differs (PANT-3788)', () => {
  const want = buildGodEntry({
    slug: 'mdostal/sosia',
    repo: 'sosia',
    role: 'Digital twin',
    multicaAgent: 'sosia-build',
    multicaProject: 'proj-9'
  });
  const good = appendGodEntryText('gods:\n', want);
  assert.equal(verifyPushedGodEntry(good, want, 'sosia', 'mdostal/sosia'), '');
  const stale = appendGodEntryText(
    'gods:\n',
    buildGodEntry({ slug: 'mdostal/sosia', repo: 'sosia' })
  );
  const diff = verifyPushedGodEntry(stale, want, 'sosia', 'mdostal/sosia');
  assert.match(diff, /role is/);
  assert.match(diff, /multica_project is null, expected "proj-9"/);
  assert.match(diff, /multica_agent is null, expected "sosia-build"/);
  assert.match(
    verifyPushedGodEntry('gods: []\n', want, 'sosia', 'mdostal/sosia'),
    /no entry for sosia/
  );
});

// --- install-issues-webhook / import-open-issues (PANT-3790) ---------------

const WEBHOOK_URL = 'https://pantheon.example.com/api/github/webhook';
const fullyProvisioned = {
  repoExists: true,
  hasDefaultBranch: true,
  hasDevBranch: true,
  hasBranchPolicy: true,
  hasLocalCheckout: true,
  hasVisionScaffold: true,
  inMulticaRegistry: true,
  inMeta: true,
  hasPantheonLink: true,
  hasGodsYamlEntry: true,
  hasGateSteps: true,
  hasMulticaProject: true,
  hasDispatchAgent: true,
  hasMnemosyneScope: true
};
const webhookSteps = (issuesWebhook) =>
  planProvision({ ...fullyProvisioned, issuesWebhook }, { pantheonHome: '/ph' })
    .map((p) => p.step)
    .filter((s) => s.includes('issues'));

test('planProvision: issues webhook missing -> install it, then import open issues', () => {
  assert.deepEqual(webhookSteps({ checked: true, ok: false, state: 'missing', untracked: 0 }), [
    'install-issues-webhook',
    'import-open-issues'
  ]);
});

test('planProvision: webhook ok and every open issue has a ticket -> nothing planned', () => {
  assert.deepEqual(webhookSteps({ checked: true, ok: true, state: 'ok', untracked: 0 }), []);
});

test('planProvision: webhook ok, open issues without a ticket (or unknown) -> import only', () => {
  assert.deepEqual(webhookSteps({ checked: true, ok: true, state: 'ok', untracked: 2 }), [
    'import-open-issues'
  ]);
  assert.deepEqual(webhookSteps({ checked: true, ok: true, state: 'ok', untracked: null }), [
    'import-open-issues'
  ]);
});

test('planProvision: no PANTHEON_WEBHOOK_URL (unchecked) or no --pantheon-home -> not planned', () => {
  assert.deepEqual(webhookSteps({ checked: false, reason: 'PANTHEON_WEBHOOK_URL is not set' }), []);
  const steps = planProvision({
    ...fullyProvisioned,
    issuesWebhook: { checked: true, ok: false, untracked: 3 }
  }).map((p) => p.step);
  assert.ok(!steps.some((s) => s.includes('issues')));
});

test('provision(): installs the issues webhook, pings it (202), backfills, and a second run plans neither', async () => {
  const world = setupMnemosyneScopeWorld();
  const { codeRoot, metaRepo, pantheonHome } = world;
  const base = makeMnemosyneScopeRun();
  const hooks = [];
  const tickets = new Set();
  const issueUrl = 'https://github.com/mdostal/newrepo/issues/1';
  let pinged = false;
  const run = (cmd, args = [], opts = {}) => {
    const a = args.join(' ');
    if (cmd === 'gh' && a === 'api repos/mdostal/newrepo/hooks?per_page=100') {
      return { code: 0, stdout: JSON.stringify(hooks), stderr: '' };
    }
    if (cmd === 'gh' && a.startsWith('api --paginate repos/mdostal/newrepo/issues')) {
      return { code: 0, stdout: issueUrl + '\n', stderr: '' };
    }
    if (cmd === 'multica' && args[0] === 'issue' && args[1] === 'list') {
      const url = args[args.indexOf('--metadata') + 1].split('=').slice(1).join('=');
      return {
        code: 0,
        stdout: JSON.stringify({ issues: tickets.has(url) ? [{ id: 't' }] : [] }),
        stderr: ''
      };
    }
    if (cmd === 'portunus') return { code: 0, stdout: 'hook-secret', stderr: '' };
    if (cmd === 'gh' && a === 'api -X POST repos/mdostal/newrepo/hooks --input -') {
      const hook = { id: 9, ...JSON.parse(opts.input), last_response: { code: null } };
      hooks.push(hook);
      return { code: 0, stdout: JSON.stringify(hook), stderr: '' };
    }
    if (cmd === 'gh' && a === 'api -X POST repos/mdostal/newrepo/hooks/9/pings') {
      pinged = true;
      hooks[0].last_response = { code: 202 };
      return { code: 0, stdout: '', stderr: '' };
    }
    if (cmd === 'gh' && a.startsWith('api repos/mdostal/newrepo/hooks/9/deliveries')) {
      const list = pinged ? [{ id: 1, event: 'ping', status_code: 202 }] : [];
      return { code: 0, stdout: JSON.stringify(list), stderr: '' };
    }
    return base.run(cmd, args, opts);
  };
  const posts = [];
  const runHttp = async (method, url) => {
    if (method === 'GET') return { code: 200, stdout: scopesBody('top', 'newrepo'), stderr: '' };
    posts.push(url);
    tickets.add(issueUrl);
    return { code: 200, stdout: JSON.stringify({ created: 1, linked: 0 }), stderr: '' };
  };
  process.env.PANTHEON_WEBHOOK_URL = WEBHOOK_URL;
  const opts = {
    name: 'mdostal/newrepo',
    run,
    runHttp,
    codeRoot,
    metaRepo,
    noBrand: true,
    pantheonHome,
    sleep: async () => {}
  };
  try {
    const rep = await provision(undefined, opts);
    assert.deepEqual(
      rep.plan.map((p) => p.step),
      ['fetch-local', 'install-issues-webhook', 'import-open-issues']
    );
    const byStep = Object.fromEntries(rep.results.map((r) => [r.step, r]));
    assert.equal(
      byStep['install-issues-webhook'].ok,
      true,
      byStep['install-issues-webhook'].detail
    );
    assert.match(byStep['install-issues-webhook'].detail, /ping answered 202/);
    assert.equal(byStep['import-open-issues'].ok, true);
    assert.deepEqual(posts, [
      `${TEST_CORE_API_URL}/api/github/repos/mdostal/newrepo/issues/import-open`
    ]);
    assert.equal(hooks.length, 1);
    assert.deepEqual(hooks[0].events, ['issues']);
    assert.equal(hooks[0].config.url, WEBHOOK_URL);

    const again = await provision(undefined, opts);
    assert.deepEqual(
      again.plan.map((p) => p.step),
      ['fetch-local']
    );
    assert.equal(posts.length, 1);
    assert.equal(hooks.length, 1);
  } finally {
    delete process.env.PANTHEON_WEBHOOK_URL;
    cleanupMnemosyneScopeWorld(world);
  }
});

// --- story-tickets step (PANT-3789) ----------------------------------------

test('storyTicketsDetail: says what was filed, who got the first story, and any findings', () => {
  assert.equal(
    storyTicketsDetail({
      ok: true,
      created: [{ story: 's-2' }, { story: 's-3' }],
      existing: [{ story: 's-1' }],
      assigned: { story: 's-2', id: 'i-2', identifier: 'NR-2', agent: 'newrepo-build' },
      findings: [{ detail: 'epic later is a draft' }]
    }),
    '2 ticket(s) filed, 1 already filed; NR-2 (s-2) assigned to newrepo-build; epic later is a draft'
  );
  assert.equal(storyTicketsDetail({ ok: false, error: 'boom' }), 'boom');
});

test('kickoffStoryTickets: finds the repo project and its build agent, files into the project', () => {
  const calls = [];
  const issues = [];
  const run = (cmd, args) => {
    calls.push(args);
    const sub = args
      .filter((a) => !a.startsWith('-'))
      .slice(0, 2)
      .join(' ');
    if (sub === 'workspace list')
      return { code: 0, stdout: JSON.stringify([{ id: 'ws-1', slug: 'acme' }]), stderr: '' };
    if (sub === 'project list') {
      return { code: 0, stdout: JSON.stringify([{ id: 'proj-9', title: 'Newrepo' }]), stderr: '' };
    }
    if (sub === 'agent list') {
      return {
        code: 0,
        stdout: JSON.stringify([
          { id: '11111111-2222-3333-4444-555555555555', name: 'newrepo-build' }
        ]),
        stderr: ''
      };
    }
    if (sub === 'issue list')
      return { code: 0, stdout: JSON.stringify({ issues: [] }), stderr: '' };
    if (sub === 'issue create') {
      issues.push(args);
      return {
        code: 0,
        stdout: JSON.stringify({ id: `i-${issues.length}`, identifier: `NR-${issues.length}` }),
        stderr: ''
      };
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  const res = kickoffStoryTickets(run, {
    slug: 'acme/newrepo',
    repo: 'newrepo',
    workspace: 'acme',
    epics: [
      {
        id: 'e',
        status: 'active',
        stories: [{ id: 's-1', epic: 'e', title: 'one', status: 'pending', depends_on: [] }]
      }
    ]
  });
  assert.equal(res.ok, true, res.detail);
  assert.equal(
    res.detail,
    '1 ticket(s) filed, 0 already filed; NR-1 (s-1) assigned to newrepo-build'
  );
  const create = issues[0];
  assert.equal(create[create.indexOf('--project') + 1], 'proj-9');
  assert.equal(create[create.indexOf('--workspace-id') + 1], 'ws-1');
  assert.equal(create[create.indexOf('--assignee-id') + 1], '11111111-2222-3333-4444-555555555555');
});

test('provision(): plan-product-ui files nothing when the profile it finds already declares the UI', async () => {
  const { codeRoot, metaRepo, local, run: baseRun } = setupSetupVisionWorld();
  const creates = [];
  const run = (cmd, args = []) => {
    // Model clone/fetch bringing in a profile that already declares the UI.
    if (cmd === 'git' && args.includes('fetch')) {
      fs.mkdirSync(path.join(local, '.pHive'), { recursive: true });
      fs.writeFileSync(
        path.join(local, '.pHive', 'project-profile.yaml'),
        'kind: product\nproduct_standard:\n  ui: web/ covers every entity\n'
      );
    }
    if (cmd === 'multica' && args[0] === 'issue' && args[1] === 'create') creates.push(args);
    return baseRun(cmd, args);
  };
  try {
    const rep = await provision(undefined, {
      name: 'mdostal/newrepo',
      run,
      codeRoot,
      metaRepo,
      noBrand: true
    });
    const planned = rep.results.find((r) => r.step === 'plan-product-ui');
    assert.equal(planned.ok, true);
    assert.match(planned.detail, /already declares the UI/);
    assert.equal(creates.length, 0);
  } finally {
    fs.rmSync(codeRoot, { recursive: true, force: true });
    fs.rmSync(metaRepo, { recursive: true, force: true });
  }
});
