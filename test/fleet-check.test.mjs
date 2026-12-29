// PANT-3795 (vulcan#62): `vulcan fleet` runs baseline + maintain for every
// repo, report-only unless --apply, honours per-repo fleet modes, keeps a
// state file to tell new drift from old, and turns drift into tickets.
import './helpers/isolate-vulcan-home.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sandboxEnv } from './helpers/sandbox-env.mjs';
import {
  fleetModeOf,
  collectClientRepos,
  resolveFleetRepos,
  runFleetCheck,
  findingKeys,
  fleetStatePath,
  readFleetState,
  writeFleetState,
  fileDriftTickets,
  formatFleetCheckReport,
  FLEET_TICKET_METADATA_KEY
} from '../lib/fleet-check.mjs';
import { runFleetBaseline } from '../lib/fleet-baseline.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.join(THIS_DIR, '..', 'bin', 'vulcan.mjs');

function tmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `vulcan-fleet-${prefix}-`));
}

const noRun = () => assert.fail('no external command expected');

function registry(dir) {
  fs.writeFileSync(
    path.join(dir, 'pantheon.gods.yaml'),
    [
      'host:',
      '  repo: o/host',
      '  working_branch: dev',
      'gods:',
      '  - name: a',
      '    repo: o/a',
      '  - name: b',
      '    repo: o/b',
      '    fleet: audit-only',
      '  - name: c',
      '    repo: o/c',
      '    fleet: exclude',
      '  - name: d',
      '    repo: o/d',
      '    phase: deferred',
      ''
    ].join('\n')
  );
  fs.writeFileSync(
    path.join(dir, 'pantheon.client-repos.yaml'),
    [
      'clients:',
      '  acme:',
      '    - name: shop',
      '      source: https://github.com/acme/shop.git',
      '      branch: development',
      '    - name: local',
      '      source: /srv/local-only',
      '    - name: managed-client',
      '      source: acme/ops',
      '      fleet: managed',
      ''
    ].join('\n')
  );
  return path.join(dir, 'pantheon.gods.yaml');
}

// --- modes and repo resolution ----------------------------------------------

test('fleetModeOf: default, explicit, and a typo is an error', () => {
  assert.equal(fleetModeOf({}), 'managed');
  assert.equal(fleetModeOf({}, 'audit-only'), 'audit-only');
  assert.equal(fleetModeOf({ fleet: 'exclude' }), 'exclude');
  assert.throws(() => fleetModeOf({ fleet: 'audit', repo: 'o/x' }), /not one of managed/);
});

test('collectClientRepos: GitHub sources only, audit-only by default', () => {
  const dir = tmp('clients');
  registry(dir);
  const rows = collectClientRepos(path.join(dir, 'pantheon.client-repos.yaml'));
  assert.deepEqual(
    rows.map((r) => [r.slug, r.fleet, r.source, r.workingBranch]),
    [
      ['acme/shop', 'audit-only', 'client:acme', 'development'],
      ['acme/ops', 'managed', 'client:acme', null]
    ]
  );
  assert.deepEqual(collectClientRepos(path.join(dir, 'missing.yaml')), []);
});

test('resolveFleetRepos: registry modes, client repos, deferred skipped, no Multica with --gods-yaml off', () => {
  const dir = tmp('resolve');
  const gy = registry(dir);
  const repos = resolveFleetRepos({ godsYaml: gy, includeMultica: false, run: noRun });
  const modes = Object.fromEntries(repos.map((r) => [r.slug, r.fleet]));
  assert.deepEqual(modes, {
    'o/host': 'managed',
    'o/a': 'managed',
    'o/b': 'audit-only',
    'o/c': 'exclude',
    'acme/shop': 'audit-only',
    'acme/ops': 'managed'
  });
});

test('resolveFleetRepos: --repos keeps registry modes; flags override; unknown repo is managed', () => {
  const dir = tmp('named');
  const gy = registry(dir);
  const repos = resolveFleetRepos({
    repos: 'o/b,acme/shop,o/new,o/a',
    godsYaml: gy,
    auditOnly: ['o/a'],
    exclude: ['o/new'],
    run: noRun
  });
  assert.deepEqual(
    repos.map((r) => [r.slug, r.fleet]),
    [
      ['o/b', 'audit-only'],
      ['acme/shop', 'audit-only'],
      ['o/new', 'exclude'],
      ['o/a', 'audit-only']
    ]
  );
});

test('resolveFleetRepos: an invalid fleet value in the registry fails the run', () => {
  const dir = tmp('bad');
  const gy = path.join(dir, 'pantheon.gods.yaml');
  fs.writeFileSync(gy, 'gods:\n  - name: a\n    repo: o/a\n    fleet: audti-only\n');
  assert.throws(
    () => resolveFleetRepos({ godsYaml: gy, includeMultica: false, run: noRun }),
    /not one of/
  );
});

// --- runFleetCheck ------------------------------------------------------------

function fakes({ drift = {}, baselineMissing = {}, throwFor = [] } = {}) {
  const calls = { maintain: [], audit: [], wire: [] };
  return {
    calls,
    maintain: (slug, opts) => {
      calls.maintain.push({ slug, fix: opts.fix });
      if (throwFor.includes(slug)) throw new Error(`boom ${slug}`);
      const findings = (drift[slug] || []).map((check) => ({
        check,
        expected: 'x',
        actual: 'y',
        fixable: check === 'branch-policy'
      }));
      findings.push({ check: 'product-standard', advisory: true, expected: 1, actual: 0 });
      return { slug, ok: false, findings, workingBranch: 'dev', gateCheck: 'skipped' };
    },
    audit: (_run, { slug }) => {
      calls.audit.push(slug);
      const missing = baselineMissing[slug] || [];
      return {
        slug,
        ok: missing.length === 0,
        workingBranch: 'dev',
        waysOfWorking: missing.length ? 'drifted' : 'ok',
        hiveConfig: 'ok',
        claudePointer: 'ok',
        missingItems: missing
      };
    },
    wire: (_run, opts) => {
      calls.wire.push(opts.slug);
      return { ok: true, prUrl: `https://github.com/${opts.slug}/pull/1` };
    }
  };
}

const REPOS = [
  { slug: 'o/a', fleet: 'managed' },
  { slug: 'o/b', fleet: 'audit-only' },
  { slug: 'o/c', fleet: 'exclude' },
  { slug: 'o/ok', fleet: 'managed' }
];

test('runFleetCheck: report-only never mutates; one row per repo; advisory findings do not count', async () => {
  const f = fakes({
    drift: { 'o/a': ['branch-policy'], 'o/b': ['verify-script'] },
    baselineMissing: { 'o/a': ['ways-of-working:drifted'] }
  });
  const rep = await runFleetCheck({ repos: REPOS, run: noRun, ...f });
  assert.equal(rep.ok, false);
  assert.equal(rep.total, 4);
  assert.equal(rep.checked, 3);
  assert.equal(rep.skipped, 1);
  assert.equal(rep.drifted, 2);
  assert.equal(rep.clean, 1);
  assert.ok(f.calls.maintain.every((c) => c.fix === false));
  assert.deepEqual(f.calls.wire, []);
  assert.ok(!f.calls.maintain.some((c) => c.slug === 'o/c'), 'excluded repo is not checked');
  const a = rep.results.find((r) => r.slug === 'o/a');
  assert.deepEqual(a.findingKeys, ['baseline:ways-of-working:drifted', 'maintain:branch-policy']);
  assert.equal(a.maintain.advisory, 1);
  assert.equal(rep.results.find((r) => r.slug === 'o/ok').status, 'ok');
});

test('runFleetCheck: apply only touches managed repos and opens the nurse PR when needed', async () => {
  const f = fakes({
    drift: { 'o/a': ['verify-script'], 'o/b': ['verify-script'] },
    baselineMissing: { 'o/b': ['ways-of-working:missing'] }
  });
  const rep = await runFleetCheck({ repos: REPOS, apply: true, run: noRun, ...f });
  assert.deepEqual(
    f.calls.maintain.map((c) => [c.slug, c.fix]),
    [
      ['o/a', true],
      ['o/b', false],
      ['o/ok', true]
    ]
  );
  assert.deepEqual(f.calls.wire, ['o/a']);
  assert.equal(rep.prFailed, 0);
  assert.match(formatFleetCheckReport(rep), /pr: https:\/\/github.com\/o\/a\/pull\/1/);
});

test('runFleetCheck: new vs resolved drift against the previous state; errors are rows', async () => {
  const f = fakes({ drift: { 'o/a': ['branch-policy', 'workflows'] }, throwFor: ['o/ok'] });
  const previous = {
    'o/a': { findingKeys: ['maintain:branch-policy', 'baseline:hive-config:missing'] }
  };
  const rep = await runFleetCheck({ repos: REPOS, previous, run: noRun, ...f });
  const a = rep.results.find((r) => r.slug === 'o/a');
  assert.deepEqual(a.newDrift, ['maintain:workflows']);
  assert.deepEqual(a.resolved, ['baseline:hive-config:missing']);
  assert.equal(a.firstSeen, false);
  assert.equal(rep.results.find((r) => r.slug === 'o/b').firstSeen, true);
  const errRow = rep.results.find((r) => r.slug === 'o/ok');
  assert.equal(errRow.status, 'error');
  assert.match(errRow.error, /boom o\/ok/);
  assert.equal(rep.errors, 1);
});

test('runFleetCheck: checking nothing is not a pass', async () => {
  const rep = await runFleetCheck({ repos: [{ slug: 'o/c', fleet: 'exclude' }], run: noRun });
  assert.equal(rep.ok, false);
  assert.equal(rep.error, 'no repos checked');
  assert.equal(formatFleetCheckReport(rep), 'vulcan fleet: FAIL, no repos checked');
});

test('findingKeys: baseline items, blocking maintain checks, error', () => {
  assert.deepEqual(
    findingKeys({
      baseline: { missingItems: ['x'] },
      maintain: { drift: [{ check: 'y' }] },
      error: 'e'
    }),
    ['baseline:x', 'maintain:y', 'error']
  );
});

// --- state file ---------------------------------------------------------------

test('fleetStatePath: --state, then VULCAN_HOME, then ~/.vulcan', () => {
  assert.equal(fleetStatePath({ file: '/x.json' }), '/x.json');
  assert.equal(fleetStatePath({ env: { VULCAN_HOME: '/vh' } }), '/vh/fleet-state.json');
  assert.equal(fleetStatePath({ env: {}, home: '/h' }), '/h/.vulcan/fleet-state.json');
});

test('state: write merges, keeps unchecked repos, keeps keys of errored repos; read round-trips', () => {
  const dir = tmp('state');
  const file = path.join(dir, 'sub', 'fleet-state.json');
  assert.deepEqual(readFleetState(file), {});
  const previous = {
    'o/old': { findingKeys: ['maintain:workflows'] },
    'o/err': { findingKeys: ['baseline:x'] }
  };
  const report = {
    results: [
      { slug: 'o/a', status: 'drift', mode: 'managed', workingBranch: 'dev', findingKeys: ['k'] },
      { slug: 'o/err', status: 'error', error: 'gh down', findingKeys: ['error'] },
      { slug: 'o/c', status: 'skipped' }
    ]
  };
  writeFleetState(file, previous, report, new Date('2026-12-28T00:00:00Z'));
  const back = readFleetState(file);
  assert.deepEqual(back['o/old'], previous['o/old']);
  assert.deepEqual(back['o/err'], { findingKeys: ['baseline:x'], lastError: 'gh down' });
  assert.deepEqual(back['o/a'].findingKeys, ['k']);
  assert.equal(back['o/a'].checkedAt, '2026-12-28T00:00:00.000Z');
  assert.equal(back['o/c'], undefined);
  assert.deepEqual(
    fs.readdirSync(path.dirname(file)),
    ['fleet-state.json'],
    'no tmp file left behind'
  );
  fs.writeFileSync(file, '{nope');
  assert.throws(() => readFleetState(file), /not valid JSON/);
});

// --- tickets ------------------------------------------------------------------

function ticketRun({ open = {}, metaFails = false } = {}) {
  const calls = [];
  const run = (cmd, args) => {
    calls.push(args);
    const sub = args
      .filter((a) => !a.startsWith('-'))
      .slice(0, 2)
      .join(' ');
    if (sub === 'issue list') {
      const tag = args[args.indexOf('--metadata') + 1].split('=')[1];
      return { code: 0, stdout: JSON.stringify(open[tag] ? [open[tag]] : []), stderr: '' };
    }
    if (sub === 'issue create') {
      return {
        code: 0,
        stdout: JSON.stringify({ id: `id-${calls.length}`, identifier: `T-${calls.length}` }),
        stderr: ''
      };
    }
    if (sub === 'issue metadata') {
      return metaFails
        ? { code: 1, stdout: '', stderr: 'denied' }
        : { code: 0, stdout: '{}', stderr: '' };
    }
    if (sub === 'issue comment') return { code: 0, stdout: '{"id":"c"}', stderr: '' };
    return { code: 1, stdout: '', stderr: `unexpected ${args.join(' ')}` };
  };
  return { run, calls };
}

const driftRow = (slug, extra = {}) => ({
  slug,
  mode: 'managed',
  status: 'drift',
  workingBranch: 'dev',
  baseline: { missingItems: ['ways-of-working:drifted'] },
  maintain: { drift: [{ check: 'workflows', expected: 'none', actual: ['ci.yml'] }] },
  findingKeys: ['baseline:ways-of-working:drifted', 'maintain:workflows'],
  newDrift: ['maintain:workflows'],
  firstSeen: false,
  ...extra
});

test('fileDriftTickets: files and tags one ticket per drifted managed repo; skips audit-only and clean', () => {
  const t = ticketRun();
  const report = {
    results: [
      driftRow('o/a', { firstSeen: true }),
      driftRow('o/b', { mode: 'audit-only' }),
      { slug: 'o/ok', status: 'ok', mode: 'managed' }
    ]
  };
  const r = fileDriftTickets(t.run, report, { workspaceId: 'ws', projectId: 'p1' });
  assert.equal(r.ok, true);
  assert.deepEqual(
    r.created.map((x) => x.slug),
    ['o/a']
  );
  const create = t.calls.find((a) => a[1] === 'create');
  assert.equal(create[create.indexOf('--status') + 1], 'backlog');
  assert.equal(create[create.indexOf('--project') + 1], 'p1');
  const desc = create[create.indexOf('--description') + 1];
  assert.match(desc, /^target_repo: o\/a\nbase_branch: dev/);
  assert.match(desc, /maintain `workflows`: expected none, got \["ci.yml"\]/);
  const meta = t.calls.find((a) => a[1] === 'metadata');
  assert.equal(meta[meta.indexOf('--key') + 1], FLEET_TICKET_METADATA_KEY);
  assert.equal(meta[meta.indexOf('--value') + 1], 'o/a');
  assert.ok(!t.calls.some((a) => a.includes(`${FLEET_TICKET_METADATA_KEY}=o/b`)));
});

test('fileDriftTickets: an open ticket is reused; new drift becomes a comment; closed ones are ignored', () => {
  const open = {
    'o/a': {
      id: 'A',
      identifier: 'T-A',
      status: 'todo',
      metadata: { [FLEET_TICKET_METADATA_KEY]: 'o/a' }
    },
    'o/same': {
      id: 'S',
      identifier: 'T-S',
      status: 'backlog',
      metadata: { [FLEET_TICKET_METADATA_KEY]: 'o/same' }
    },
    'o/closed': {
      id: 'C',
      identifier: 'T-C',
      status: 'done',
      metadata: { [FLEET_TICKET_METADATA_KEY]: 'o/closed' }
    }
  };
  const t = ticketRun({ open });
  const r = fileDriftTickets(t.run, {
    results: [driftRow('o/a'), driftRow('o/same', { newDrift: [] }), driftRow('o/closed')]
  });
  assert.equal(r.ok, true);
  assert.deepEqual(
    r.commented.map((x) => x.identifier),
    ['T-A']
  );
  assert.deepEqual(
    r.existing.map((x) => x.identifier),
    ['T-S']
  );
  assert.deepEqual(
    r.created.map((x) => x.slug),
    ['o/closed']
  );
  const comment = t.calls.find((a) => a[1] === 'comment');
  const body = comment[comment.indexOf('--content') + 1];
  assert.match(body, /maintain `workflows`/);
  assert.doesNotMatch(body, /ways-of-working/, 'only the new drift is in the comment');
});

test('fileDriftTickets: a tag failure stops the run so a re-run cannot duplicate', () => {
  const t = ticketRun({ metaFails: true });
  const r = fileDriftTickets(t.run, { results: [driftRow('o/a'), driftRow('o/b')] });
  assert.equal(r.ok, false);
  assert.equal(r.created.length, 1);
  assert.match(r.errors[0].error, /could not tag it/);
  assert.equal(t.calls.filter((a) => a[1] === 'create').length, 1);
});

test('formatFleetCheckReport: one row per repo plus a tickets summary', async () => {
  const f = fakes({ drift: { 'o/a': ['workflows'] } });
  const rep = await runFleetCheck({ repos: REPOS, run: noRun, ...f });
  rep.tickets = {
    created: [{ slug: 'o/a', identifier: 'T-1' }],
    commented: [],
    existing: [],
    errors: []
  };
  const out = formatFleetCheckReport(rep).split('\n');
  assert.match(out[0], /3 checked, 2 clean, 1 drifted, 0 error\(s\), 1 skipped/);
  assert.ok(
    out.some((l) => /\[DRIFT\] o\/a .*managed .*wb=dev baseline=0 maintain=1 \(workflows\)/.test(l))
  );
  assert.ok(out.some((l) => /\[OK {3}\] o\/b .*audit-only/.test(l)));
  assert.ok(out.some((l) => /\[SKIP \] o\/c .*exclude/.test(l)));
  assert.ok(out.some((l) => /^gate: skipped/.test(l)));
  assert.ok(out.includes('tickets: 1 filed, 0 updated, 0 already open'));
  assert.ok(out.includes('  + T-1 o/a'));
});

// --- runFleetBaseline honours fleet modes ------------------------------------

test('runFleetBaseline: fleet: exclude is not audited', () => {
  const rep = runFleetBaseline({ repos: [{ slug: 'o/c', fleet: 'exclude' }], run: noRun });
  assert.equal(rep.total, 0);
  assert.equal(rep.ok, false);
});

// --- CLI ----------------------------------------------------------------------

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
      env: sandboxEnv(home, { PATH: `${binDir}:${process.env.PATH}`, VULCAN_HOME: home }),
      encoding: 'utf8'
    });
    const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n') : [];
    return { ...r, calls, stateWritten: fs.existsSync(path.join(home, 'fleet-state.json')) };
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

test('CLI: fleet --apply without --repos or --fleet-wide refuses before touching anything', () => {
  const r = vulcan(['fleet', '--apply']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /--apply needs --repos/);
  assert.deepEqual(r.calls, []);
});

test('CLI: fleet --ticket-status must be backlog or todo', () => {
  const r = vulcan(['fleet', '--repos', 'o/a', '--ticket-status', 'done']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /--ticket-status must be backlog or todo/);
  assert.deepEqual(r.calls, []);
});

test('CLI: fleet with every repo excluded checks nothing and fails', () => {
  const r = vulcan(['fleet', '--repos', 'o/a', '--exclude', 'o/a', '--no-state']);
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout + r.stderr, /no repos checked/);
  assert.deepEqual(r.calls, []);
  assert.equal(r.stateWritten, false);
});

test('CLI: report-only fleet run checks the repo (gh fails -> error row), writes state, --json works', () => {
  const r = vulcan(['fleet', '--repos', 'o/a', '--json']);
  assert.equal(r.status, 1, r.stderr);
  const rep = JSON.parse(r.stdout);
  assert.equal(rep.apply, false);
  assert.equal(rep.results.length, 1);
  assert.equal(rep.results[0].slug, 'o/a');
  assert.ok(
    r.calls.some((c) => c.startsWith('gh ')),
    'gh was consulted'
  );
  assert.ok(
    !r.calls.some((c) => / pr create| --method (PUT|PATCH|POST)/.test(c)),
    'nothing mutated'
  );
  assert.equal(r.stateWritten, true);
});

// --- schedule (no GitHub Actions) ---------------------------------------------

test('schedule: the systemd units run vulcan fleet report-only, daily, outside GitHub Actions', () => {
  const dir = path.join(THIS_DIR, '..', 'scripts', 'schedule');
  const service = fs.readFileSync(path.join(dir, 'vulcan-fleet.service'), 'utf8');
  const timer = fs.readFileSync(path.join(dir, 'vulcan-fleet.timer'), 'utf8');
  const execLine = service.split('\n').find((l) => l.startsWith('ExecStart='));
  assert.match(execLine, / fleet /);
  assert.doesNotMatch(execLine, /--apply/);
  assert.match(service, /^SuccessExitStatus=1$/m, 'drift (exit 1) is not a unit failure');
  assert.match(timer, /^OnCalendar=/m);
  assert.match(timer, /^Persistent=true$/m);
});

test('formatFleetCheckReport shows a repo_owned advisory on an OK row (vs-05)', () => {
  const rep = {
    checked: 1,
    clean: 1,
    drifted: 0,
    errors: 0,
    skipped: 0,
    newDrift: 0,
    apply: false,
    gateCheck: 'checked',
    results: [
      {
        slug: 'o/owned',
        mode: 'managed',
        status: 'ok',
        workingBranch: 'dev',
        baseline: { missingItems: [], advisories: ['ways-of-working:repo_owned'] },
        maintain: { drift: [] },
        findingKeys: []
      }
    ]
  };
  assert.match(
    formatFleetCheckReport(rep),
    /\[OK {3}\] o\/owned .* advisory=\[ways-of-working:repo_owned\]/
  );
});
