// PANT-3791: `vulcan baseline --repos owner/repo` (space form) dropped the
// value and audited the whole fleet, so `--apply` meant for one repo could
// open PRs everywhere. `--gods-yaml <path>` and nurse's `--base` were dropped
// the same way. Value flags now take both forms, a missing value or a missing
// --gods-yaml fails, and a run that audits 0 repos is not ok.
//
// The CLI tests run bin/vulcan.mjs with fake `gh`/`multica` first on PATH that
// log their argv and fail, so nothing reaches GitHub or Multica.
import './helpers/isolate-vulcan-home.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sandboxEnv } from './helpers/sandbox-env.mjs';
import { parseArgs, ArgsError } from '../lib/cli-args.mjs';
import {
  baselineGodsYamlPath,
  resolveBaselineRepos,
  runFleetBaseline,
  formatFleetReport
} from '../lib/fleet-baseline.mjs';
import { pantheonV2CheckoutPath } from '../lib/provision.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.join(THIS_DIR, '..', 'bin', 'vulcan.mjs');

function tmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `vulcan-baseline-${prefix}-`));
}

// Runs the CLI with logging fake gh/multica. Returns the result plus the
// commands each fake saw.
function vulcan(args) {
  const home = tmp('home');
  const binDir = path.join(home, 'fakebin');
  const log = path.join(home, 'calls.log');
  fs.mkdirSync(binDir);
  for (const name of ['gh', 'multica', 'git']) {
    const p = path.join(binDir, name);
    fs.writeFileSync(p, `#!/bin/sh\necho "${name} $*" >> "${log}"\nexit 1\n`);
    fs.chmodSync(p, 0o755);
  }
  try {
    const r = spawnSync(process.execPath, [BIN, ...args], {
      env: sandboxEnv(home, { PATH: `${binDir}:${process.env.PATH}` }),
      encoding: 'utf8'
    });
    const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
    return { ...r, calls };
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

function godsYaml(dir, repos) {
  const p = path.join(dir, 'pantheon.gods.yaml');
  const gods = repos.map((r, i) => `  - name: g${i}\n    repo: ${r}\n    phase: active\n`).join('');
  fs.writeFileSync(p, `gods:\n${gods}`);
  return p;
}

// --- parseArgs ---------------------------------------------------------------

for (const flag of ['--repos', '--gods-yaml', '--base']) {
  test(`parseArgs: ${flag} takes a value in the space form`, () => {
    const { pos, flagVal } = parseArgs([flag, 'some/value', '--json']);
    assert.equal(flagVal(flag), 'some/value');
    assert.deepEqual(pos, []);
  });

  test(`parseArgs: ${flag} takes a value in the = form`, () => {
    assert.equal(parseArgs([`${flag}=some/value`]).flagVal(flag), 'some/value');
  });

  test(`parseArgs: ${flag} with no value is an error`, () => {
    assert.throws(() => parseArgs([flag]), ArgsError);
    assert.throws(() => parseArgs([`${flag}=`]), ArgsError);
    assert.throws(() => parseArgs([flag, '--apply']), /needs a value/);
  });
}

test('parseArgs: boolean flags are unaffected', () => {
  const { flags, pos } = parseArgs(['--apply', '--json', 'a/b']);
  assert.ok(flags.has('--apply') && flags.has('--json'));
  assert.deepEqual(pos, ['a/b']);
});

// --- resolveBaselineRepos / baselineGodsYamlPath -----------------------------

test('resolveBaselineRepos: --repos lists only those repos and never reads the fleet', () => {
  const run = () => assert.fail('the fleet must not be collected when --repos is given');
  const repos = resolveBaselineRepos({
    repos: 'mdostal/votum, mdostal/consus',
    codeRoot: '/x',
    run
  });
  assert.deepEqual(
    repos.map((r) => [r.slug, r.source]),
    [
      ['mdostal/votum', 'explicit'],
      ['mdostal/consus', 'explicit']
    ]
  );
});

test('resolveBaselineRepos: an empty or invalid --repos list is an error', () => {
  assert.throws(() => resolveBaselineRepos({ repos: ' , ', codeRoot: '/x' }), /at least one/);
  assert.throws(
    () => resolveBaselineRepos({ repos: 'votum', codeRoot: '/x' }),
    /invalid repo slug/
  );
});

test('baselineGodsYamlPath: an explicit --gods-yaml that does not exist is an error', () => {
  assert.throws(
    () => baselineGodsYamlPath({ godsYaml: '/nope/pantheon.gods.yaml', codeRoot: '/x' }),
    /--gods-yaml \/nope\/pantheon\.gods\.yaml does not exist/
  );
});

test('resolveBaselineRepos: an explicit --gods-yaml is read', () => {
  const dir = tmp('gy');
  try {
    const p = godsYaml(dir, ['mdostal/votum', 'mdostal/argus']);
    const repos = resolveBaselineRepos({ godsYaml: p, codeRoot: '/x', includeMultica: false });
    assert.deepEqual(
      repos.map((r) => r.slug),
      ['mdostal/votum', 'mdostal/argus']
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('baselineGodsYamlPath: --pantheon-home means what it means for maintain (parent or checkout)', () => {
  const home = tmp('ph');
  try {
    const checkout = path.join(home, 'pantheon-v2');
    fs.mkdirSync(path.join(checkout, '.git'), { recursive: true });
    godsYaml(checkout, ['a/b']);
    const want = path.join(checkout, 'pantheon.gods.yaml');
    for (const pantheonHome of [home, checkout]) {
      assert.equal(baselineGodsYamlPath({ pantheonHome, codeRoot: '/x' }), want);
      // maintain/provision resolve the same pantheon-v2 checkout from it.
      assert.equal(path.join(pantheonV2CheckoutPath(pantheonHome), 'pantheon.gods.yaml'), want);
    }
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

// --- runFleetBaseline --------------------------------------------------------

test('runFleetBaseline: auditing 0 repos is not ok', () => {
  const rep = runFleetBaseline({ repos: [], run: () => assert.fail('nothing to run') });
  assert.equal(rep.ok, false);
  assert.equal(rep.total, 0);
  assert.equal(rep.error, 'no repos audited');
  assert.match(formatFleetReport(rep), /FAIL, no repos audited/);
  assert.equal(runFleetBaseline({ repos: [], apply: true, run: () => ({}) }).ok, false);
});

// --- CLI ---------------------------------------------------------------------

test('vulcan baseline --repos <slug> (space form) audits only that repo', () => {
  const r = vulcan(['baseline', '--no-multica', '--repos', 'mdostal/votum', '--json']);
  const rep = JSON.parse(r.stdout);
  assert.equal(rep.total, 1);
  assert.deepEqual(
    rep.results.map((x) => x.slug),
    ['mdostal/votum']
  );
  assert.ok(!r.calls.some((c) => c.startsWith('multica')), r.calls.join('\n'));
  assert.ok(
    r.calls.filter((c) => c.startsWith('gh')).every((c) => c.includes('mdostal/votum')),
    r.calls.join('\n')
  );
});

test('vulcan baseline --repos with no value exits non-zero before touching anything', () => {
  for (const args of [['--repos'], ['--repos', '--apply'], ['--repos=']]) {
    const r = vulcan(['baseline', ...args]);
    assert.equal(r.status, 2, r.stderr);
    assert.match(r.stderr, /vulcan: --repos needs a value/);
    assert.deepEqual(r.calls, []);
  }
});

test('vulcan baseline --gods-yaml <missing> exits non-zero before touching anything', () => {
  const r = vulcan(['baseline', '--gods-yaml', '/nope/pantheon.gods.yaml', '--json']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /--gods-yaml \/nope\/pantheon\.gods\.yaml does not exist/);
  assert.deepEqual(r.calls, []);
});

test('vulcan baseline --gods-yaml <path> (space form) reads that file', () => {
  const dir = tmp('cli-gy');
  try {
    const p = godsYaml(dir, ['mdostal/votum']);
    const r = vulcan(['baseline', '--no-multica', '--gods-yaml', p, '--json']);
    const rep = JSON.parse(r.stdout);
    assert.deepEqual(
      rep.results.map((x) => [x.slug, x.source]),
      [['mdostal/votum', 'god:g0']]
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('vulcan baseline that finds 0 repos exits 1 with ok: false', () => {
  const dir = tmp('cli-empty');
  try {
    const p = path.join(dir, 'pantheon.gods.yaml');
    fs.writeFileSync(p, 'gods: []\n');
    const r = vulcan(['baseline', '--no-multica', '--gods-yaml', p, '--json']);
    assert.equal(r.status, 1);
    const rep = JSON.parse(r.stdout);
    assert.equal(rep.ok, false);
    assert.equal(rep.total, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('vulcan nurse --base <branch> (space form) targets that branch', () => {
  const r = vulcan(['nurse', 'mdostal/votum', '--dry', '--base', 'development']);
  const rep = JSON.parse(r.stdout);
  assert.match(rep.waysOfWorking.detail, /into development for mdostal\/votum/);
});

test('vulcan nurse without --pantheon-home removes no workflow', () => {
  const r = vulcan(['nurse', 'mdostal/votum', '--dry']);
  const rep = JSON.parse(r.stdout);
  assert.equal(rep.workflows.ok, true);
  assert.deepEqual(rep.workflows.removed, []);
  assert.match(rep.workflows.detail, /pass --pantheon-home/);
});

test('vulcan workflows <slug>... reports per repo and only reads', () => {
  const r = vulcan(['workflows', 'mdostal/votum', 'mdostal/fama', '--json']);
  const rep = JSON.parse(r.stdout);
  assert.equal(rep.audited, 2);
  assert.deepEqual(
    rep.repos.map((x) => [x.slug, x.state]),
    [
      ['mdostal/votum', 'error'],
      ['mdostal/fama', 'error']
    ]
  );
  assert.ok(
    r.calls.every((c) => c.startsWith('gh api repos/') && !/ -X | --method /.test(c)),
    r.calls.join('\n')
  );
});
