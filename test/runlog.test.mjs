// Run log + `vulcan metrics` (PANT-897). Every test points the log at a temp
// dir -- either via runLogPath's `file` override or VULCAN_HOME for the CLI --
// so nothing ever touches the operator's real ~/.vulcan.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { sandboxEnv } from './helpers/sandbox-env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  runLogPath,
  buildRunRecord,
  appendRun,
  readRuns,
  cleanDetail,
  secretsFromEnv,
  percentile,
  summarizeRuns,
  formatSummary,
  withRunLog,
  DETAIL_MAX
} from '../lib/runlog.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.join(THIS_DIR, '..', 'bin', 'vulcan.mjs');

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-runlog-'));
}

const T0 = Date.parse('2026-09-01T00:00:00.000Z');

function run(overrides = {}) {
  return {
    command: 'provision',
    repo: 'o/r',
    started_at: new Date(T0).toISOString(),
    finished_at: new Date(T0 + 1000).toISOString(),
    duration_ms: 1000,
    ok: true,
    steps: [],
    ...overrides
  };
}

test('runLogPath: explicit file > $VULCAN_HOME > ~/.vulcan', () => {
  assert.equal(runLogPath({ file: '/x/y.jsonl' }), '/x/y.jsonl');
  assert.equal(runLogPath({ env: { VULCAN_HOME: '/vh' } }), path.join('/vh', 'runs.jsonl'));
  assert.equal(runLogPath({ env: {}, home: '/h' }), path.join('/h', '.vulcan', 'runs.jsonl'));
});

test('appendRun: one JSON line per run, directory created, readRuns round-trips', () => {
  const file = path.join(tmpDir(), 'nested', 'runs.jsonl');
  appendRun(run({ repo: 'o/a' }), { file });
  appendRun(run({ repo: 'o/b', ok: false }), { file });
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n');
  assert.equal(lines.length, 2);
  assert.equal(JSON.parse(lines[1]).repo, 'o/b');
  assert.deepEqual(
    readRuns({ file }).map((r) => r.repo),
    ['o/a', 'o/b']
  );
});

test('readRuns: missing file is empty, corrupt lines are skipped', () => {
  const dir = tmpDir();
  assert.deepEqual(readRuns({ file: path.join(dir, 'nope.jsonl') }), []);
  const file = path.join(dir, 'runs.jsonl');
  fs.writeFileSync(file, `${JSON.stringify(run())}\n{not json\n\n${JSON.stringify(run())}\n`);
  assert.equal(readRuns({ file }).length, 2);
});

test('buildRunRecord: fields, step normalization (step|name), duration', () => {
  const rec = buildRunRecord({
    command: 'verify',
    repo: 'o/r',
    startedAt: T0,
    finishedAt: T0 + 2500,
    ok: false,
    steps: [
      { name: 'clone', ok: true, duration_ms: 10, detail: '' },
      { step: 'push', ok: false, detail: { code: 128 } }
    ],
    secrets: []
  });
  assert.deepEqual(rec, {
    command: 'verify',
    repo: 'o/r',
    started_at: '2026-09-01T00:00:00.000Z',
    finished_at: '2026-09-01T00:00:02.500Z',
    duration_ms: 2500,
    ok: false,
    steps: [
      { step: 'clone', ok: true, duration_ms: 10, detail: '' },
      { step: 'push', ok: false, duration_ms: null, detail: '{"code":128}' }
    ]
  });
});

test('redaction: secrets are scrubbed from step details and errors before truncation', () => {
  const secret = 'ghp_supersecretvalue123';
  const rec = buildRunRecord({
    command: 'provision',
    repo: 'o/r',
    startedAt: T0,
    finishedAt: T0,
    ok: false,
    steps: [{ step: 'create-repo', ok: false, detail: `auth failed for token ${secret}` }],
    error: `boom ${secret}`,
    secrets: [secret]
  });
  const text = JSON.stringify(rec);
  assert.ok(!text.includes(secret));
  assert.equal(rec.steps[0].detail, 'auth failed for token [REDACTED]');
  assert.equal(rec.error, 'boom [REDACTED]');

  // A secret straddling the truncation boundary is still fully removed.
  const long = `${'x'.repeat(DETAIL_MAX - 5)}${secret}`;
  const cleaned = cleanDetail(long, [secret]);
  assert.ok(!cleaned.includes(secret.slice(0, 5)));
  assert.equal(cleaned.length, DETAIL_MAX);
});

test('secretsFromEnv: credential-looking vars only, short values ignored', () => {
  const s = secretsFromEnv({
    CONSUS_API_KEY: 'consus-key-12345',
    GH_TOKEN: 'ghp_abcdefgh',
    MY_PASSWORD: 'hunter2hunter2',
    SHORT_TOKEN: '1',
    PATH: '/usr/bin:/bin'
  });
  assert.deepEqual(s.sort(), ['consus-key-12345', 'ghp_abcdefgh', 'hunter2hunter2'].sort());
});

test('percentile: nearest-rank', () => {
  const xs = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
  assert.equal(percentile(xs, 50), 5);
  assert.equal(percentile(xs, 95), 10);
  assert.equal(percentile([42], 95), 42);
  assert.equal(percentile([], 50), null);
});

test('summarizeRuns: counts, success rate, TTR p50/p95, ranked step failures', () => {
  const runs = [
    // 20 successful provisions at 1s..20s -> p50 10s, p95 19s
    ...Array.from({ length: 20 }, (_, i) => run({ duration_ms: (i + 1) * 1000 })),
    run({
      ok: false,
      duration_ms: 99999,
      steps: [
        { step: 'create-repo', ok: false },
        { step: 'register-multica', ok: false }
      ]
    }),
    run({ ok: false, steps: [{ step: 'register-multica', ok: false }] }),
    run({ command: 'import', ok: true, duration_ms: 1 }),
    run({
      command: 'verify',
      ok: false,
      steps: [
        { step: 'clone', ok: true },
        { step: 'push', ok: false }
      ]
    }),
    run({ command: 'skill-install', ok: true }),
    // dry runs executed nothing and are ignored everywhere
    run({ dry: true, ok: false, steps: [{ step: 'create-repo', ok: false }] })
  ];
  const s = summarizeRuns(runs);
  assert.equal(s.runs, 25);
  assert.equal(s.succeeded, 22);
  assert.equal(s.success_rate, 22 / 25);
  assert.deepEqual(s.by_command.provision, { runs: 22, ok: 20, success_rate: 20 / 22 });
  assert.deepEqual(s.by_command.verify, { runs: 1, ok: 0, success_rate: 0 });
  // failed provisions and the 1ms import are NOT part of TTR
  assert.deepEqual(s.ttr_ms, { count: 20, p50: 10000, p95: 19000 });
  assert.deepEqual(s.step_failures, [
    { command: 'provision', step: 'register-multica', failures: 2 },
    { command: 'provision', step: 'create-repo', failures: 1 },
    { command: 'verify', step: 'push', failures: 1 }
  ]);
  assert.match(formatSummary(s), /p50 10\.0s, p95 19\.0s/);
});

test('summarizeRuns: --since filters by started_at; empty log is n/a not NaN', () => {
  const runs = [
    run({ started_at: '2026-08-01T00:00:00.000Z', ok: false }),
    run({ started_at: '2026-09-10T00:00:00.000Z' })
  ];
  const s = summarizeRuns(runs, { since: '2026-09-01' });
  assert.equal(s.runs, 1);
  assert.equal(s.success_rate, 1);
  assert.throws(() => summarizeRuns(runs, { since: 'not-a-date' }), /invalid --since/);

  const empty = summarizeRuns([]);
  assert.equal(empty.success_rate, null);
  assert.deepEqual(empty.ttr_ms, { count: 0, p50: null, p95: null });
  assert.match(formatSummary(empty), /success rate n\/a/);
});

test('withRunLog: logs the result, logs + rethrows on throw, never fails on a bad log path', async () => {
  const file = path.join(tmpDir(), 'runs.jsonl');
  let t = T0;
  const now = () => (t += 500);
  const res = await withRunLog(
    'provision',
    'o/r',
    async () => ({ slug: 'o/r', results: [{ step: 'clone-local', ok: true, duration_ms: 3 }] }),
    (r) => ({ ok: true, steps: r.results }),
    { file, now, secrets: [] }
  );
  assert.equal(res.slug, 'o/r');

  await assert.rejects(
    withRunLog(
      'verify',
      'o/r',
      () => {
        throw new Error('gh exploded');
      },
      () => ({}),
      { file, now, secrets: [] }
    ),
    /gh exploded/
  );

  const [a, b] = readRuns({ file });
  assert.equal(a.duration_ms, 500);
  assert.deepEqual(a.steps, [{ step: 'clone-local', ok: true, duration_ms: 3, detail: '' }]);
  assert.equal(b.ok, false);
  assert.equal(b.error, 'gh exploded');

  // Unwritable log path (a directory sits where the file should be): warn, don't throw.
  const blocked = tmpDir();
  fs.mkdirSync(path.join(blocked, 'runs.jsonl'));
  const warnings = [];
  const out = await withRunLog(
    'verify',
    'o/r',
    () => 7,
    () => ({ ok: true }),
    {
      file: path.join(blocked, 'runs.jsonl'),
      warn: (m) => warnings.push(m)
    }
  );
  assert.equal(out, 7);
  assert.equal(warnings.length, 1);
});

test('CLI: skill install appends to $VULCAN_HOME/runs.jsonl and `vulcan metrics` summarizes it', () => {
  const home = tmpDir();
  const vulcanHome = path.join(home, 'vh');
  const src = path.join(home, 'my-skill');
  fs.mkdirSync(src);
  fs.writeFileSync(path.join(src, 'SKILL.md'), '# my skill\n');
  const env = sandboxEnv(home, { VULCAN_HOME: vulcanHome });
  const opts = { cwd: home, env, encoding: 'utf8' };

  execFileSync('node', [BIN, 'skill', 'install', src], opts);
  // No SKILL.md -> a failed install, still logged.
  const bad = path.join(home, 'empty');
  fs.mkdirSync(bad);
  execFileSync('node', [BIN, 'skill', 'install', bad], opts);

  const runs = readRuns({ file: path.join(vulcanHome, 'runs.jsonl') });
  assert.equal(runs.length, 2);
  assert.equal(runs[0].command, 'skill-install');
  assert.equal(runs[0].repo, 'my-skill');
  assert.equal(runs[0].ok, true);
  assert.equal(runs[1].ok, false);
  assert.equal(runs[1].steps[0].detail, 'no SKILL.md in source');

  const summary = JSON.parse(execFileSync('node', [BIN, 'metrics', '--json'], opts));
  assert.equal(summary.runs, 2);
  assert.equal(summary.success_rate, 0.5);
  assert.deepEqual(summary.step_failures, [
    { command: 'skill-install', step: 'install', failures: 1 }
  ]);

  const text = execFileSync('node', [BIN, 'metrics'], opts);
  assert.match(text, /Vulcan runs: 2 \(1 ok, success rate 50\.0%\)/);
});
