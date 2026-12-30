// PANT-4224: the test policy's settings, the suite-map proposal and the drift
// maintain and baseline report.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  checkRepoTestPolicy,
  checkTestPolicy,
  effectiveTestPolicy,
  formatTestPolicy,
  proposalYaml,
  proposeSuiteMap,
  proposeSuiteMapFromDir,
  runsFullSuite
} from '../lib/test-policy.mjs';
import {
  effectiveSettings,
  mergeRepoOverride,
  parseRepoOverride,
  shippedSettings,
  validateSettings
} from '../lib/settings.mjs';
import { runFleetBaseline } from '../lib/fleet-baseline.mjs';
import { localSuiteMap } from '../lib/provision.mjs';

const SLUG = 'acme/widget';
const ours = () => shippedSettings('ours');

/** proposeSuiteMap over an in-memory repo: {path: text}. */
const propose = (files) =>
  proposeSuiteMap({
    paths: Object.keys(files),
    readFile: (rel) => (rel in files ? files[rel] : null)
  });

/** Settings loaded from an owner file that sets places.test_policy over shipped ours. */
function withPolicy(testPolicy) {
  const doc = { schema_version: 1, base: 'ours', places: { test_policy: testPolicy } };
  assert.deepEqual(validateSettings(doc, { kind: 'owner' }).errors, []);
  return { ...ours(), doc, path: '/owner/settings.yaml', merged: effectiveSettings(doc) };
}

const checks = (findings) => findings.map((f) => f.check);

// --- settings schema --------------------------------------------------------

test('shipped ours carries the fleet defaults: 2 workers, main at 07:41 and 19:41 CT, advisory', () => {
  const p = effectiveTestPolicy(ours(), SLUG);
  assert.equal(p.enforce, 'advisory');
  assert.equal(p.source.max_workers, 'defaults');
  assert.equal(p.max_workers, 2);
  assert.equal(p.release_branch, 'main');
  assert.equal(p.release_timezone, 'America/Chicago');
  assert.deepEqual(p.release_windows, ['07:41', '19:41']);
  assert.equal(p.suites, null);
  assert.ok(p.force_all.includes('package-lock.json'));
});

test('the owner schema accepts a full test_policy and refuses bad values by path and rule', () => {
  const doc = {
    schema_version: 1,
    base: 'ours',
    places: {
      test_policy: {
        enforce: 'blocking',
        defaults: { max_workers: 2, release_windows: ['07:41'] },
        repos: {
          [SLUG]: {
            suites: {
              unit: { command: 'npm test', paths: ['src/**'] },
              e2e: { command: 'npm run e2e', release_only: true }
            },
            smoke: 'unit',
            full_suite_machines: ['dragon']
          }
        }
      }
    }
  };
  assert.deepEqual(validateSettings(doc, { kind: 'owner' }).errors, []);
  const bad = structuredClone(doc);
  bad.places.test_policy.defaults.max_workers = 0;
  bad.places.test_policy.defaults.release_windows = ['7:41pm'];
  bad.places.test_policy.repos[SLUG].suites.unit.command = 'npm test | tee out';
  bad.places.test_policy.repos[SLUG].suites['Bad Name'] = { command: 'x' };
  const res = validateSettings(bad, { kind: 'owner' });
  assert.equal(res.ok, false);
  const text = res.errors.map((e) => JSON.stringify(e)).join('\n');
  for (const rule of ['bad-max-workers', 'bad-window', 'bad-command', 'bad-suite-name']) {
    assert.match(text, new RegExp(rule), rule);
  }
});

test('a repo override may carry test_policy alone, but not release windows or machines', () => {
  const ok = {
    schema_version: 1,
    test_policy: { suites: { unit: { command: 'npm test' } }, max_workers: 1 }
  };
  assert.deepEqual(validateSettings(ok, { kind: 'override' }).errors, []);
  const bad = {
    schema_version: 1,
    test_policy: { release_windows: ['07:41'], full_suite_machines: ['hive'] }
  };
  assert.equal(validateSettings(bad, { kind: 'override' }).ok, false);
});

// --- effective policy -------------------------------------------------------

test('precedence: defaults, then the owner repo entry, then the repo override; the override only lowers workers', () => {
  const owner = withPolicy({
    repos: {
      [SLUG]: {
        max_workers: 4,
        suites: { unit: { command: 'npm test' } },
        full_suite_machines: ['dragon']
      }
    }
  });
  let p = effectiveTestPolicy(owner, SLUG);
  assert.equal(p.max_workers, 4);
  assert.equal(p.source.max_workers, 'owner repo entry');
  assert.equal(p.source.release_windows, 'defaults');
  assert.equal(p.smoke, 'unit');

  const text =
    'schema_version: 1\ntest_policy:\n  max_workers: 8\n  suites:\n    smoke:\n      command: npm run smoke\n';
  const override = parseRepoOverride(text, {
    repo: SLUG,
    ref: 'origin/dev',
    commit_sha: 'a'.repeat(40)
  });
  p = effectiveTestPolicy(mergeRepoOverride(owner, override), SLUG);
  assert.equal(p.max_workers, 4, 'a raise keeps the owner cap');
  assert.match(p.notes[0], /owner's cap of 4 stays/);
  assert.deepEqual(Object.keys(p.suites), ['smoke']);
  assert.equal(p.source.suites, 'repo override');
  assert.equal(p.smoke, 'smoke');

  const lower = parseRepoOverride('schema_version: 1\ntest_policy:\n  max_workers: 1\n', {
    repo: SLUG,
    ref: 'origin/dev',
    commit_sha: 'b'.repeat(40)
  });
  assert.equal(effectiveTestPolicy(mergeRepoOverride(owner, lower), SLUG).max_workers, 1);
});

// --- proposals --------------------------------------------------------------

test('node: package scripts become suites, the lockfile picks the runner, smoke falls back to unit', () => {
  const p = propose({
    'package.json': JSON.stringify({
      scripts: {
        test: 'vitest run',
        'test:integration': 'vitest run -c int',
        'test:e2e': 'playwright test',
        build: 'tsc'
      }
    }),
    'pnpm-lock.yaml': '',
    'src/a.ts': '',
    'src/a.test.ts': '',
    'test/integration/db.test.ts': '',
    'e2e/home.spec.ts': ''
  });
  assert.equal(p.status, 'proposed');
  assert.deepEqual(p.stacks, ['node']);
  assert.equal(p.suites.unit.command, 'pnpm test');
  assert.equal(p.suites.integration.command, 'pnpm run test:integration');
  assert.equal(p.suites.e2e.release_only, true);
  assert.equal(p.suites.build.command, 'pnpm run build');
  assert.equal(p.smoke, 'unit');
  assert.ok(p.force_all.includes('pnpm-lock.yaml') && p.force_all.includes('package.json'));
  assert.match(proposalYaml(p), /test_policy:\n {2}suites:/);
});

test('node workspaces: one suite per workspace with tests; the root test runs at release only', () => {
  const p = propose({
    'package.json': JSON.stringify({
      workspaces: ['packages/*'],
      scripts: { test: 'npm test --workspaces' }
    }),
    'package-lock.json': '',
    'packages/core/package.json': JSON.stringify({ scripts: { test: 'node --test' } }),
    'packages/core/test/a.test.mjs': '',
    'packages/docs/package.json': JSON.stringify({
      scripts: { test: 'echo "Error: no test specified" && exit 1' }
    })
  });
  assert.deepEqual(Object.keys(p.suites).sort(), ['all', 'unit:core']);
  assert.equal(p.suites['unit:core'].command, 'npm run test --workspace packages/core');
  assert.deepEqual(p.suites['unit:core'].paths, ['packages/core/**']);
  assert.equal(p.suites.all.release_only, true);
  assert.equal(p.smoke, 'unit:core');
});

test('vitest config without a test script still proposes a unit suite', () => {
  const p = propose({ 'package.json': '{}', 'vitest.config.ts': '', 'src/x.test.ts': '' });
  assert.equal(p.suites.unit.command, 'npx vitest run');
  assert.ok(p.force_all.includes('vitest.config.ts'));
});

test('python: pytest config, tests/unit and tests/integration become two suites', () => {
  const p = propose({
    'pyproject.toml': '[tool.pytest.ini_options]\naddopts = "-q"\n',
    'uv.lock': '',
    'widget/__init__.py': '',
    'tests/unit/test_a.py': '',
    'tests/integration/test_db.py': ''
  });
  assert.deepEqual(p.stacks, ['python']);
  assert.equal(p.suites.unit.command, 'python -m pytest tests/unit');
  assert.deepEqual(p.suites.unit.paths, ['tests/unit/**', 'widget/**']);
  assert.equal(p.suites.integration.command, 'python -m pytest tests/integration');
  assert.ok(p.notes.some((n) => /pyproject\.toml \[tool\.pytest\]/.test(n)));
  assert.ok(p.force_all.includes('uv.lock') && p.force_all.includes('pyproject.toml'));
});

test('a repo with no tests is no-tests, even with a build script and scripts/verify', () => {
  const p = propose({
    'package.json': JSON.stringify({
      scripts: { test: 'echo "Error: no test specified" && exit 1', build: 'tsc' }
    }),
    'scripts/verify': '',
    'src/index.ts': ''
  });
  assert.equal(p.status, 'no-tests');
  assert.equal(p.smoke, null);
  assert.equal(p.suites.verify.release_only, true);
  assert.equal(proposalYaml(p), null);
  assert.equal(propose({ 'README.md': '' }).status, 'no-tests');
});

test('proposeSuiteMapFromDir and provision localSuiteMap read a local clone; no clone proposes nothing', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-tp-'));
  try {
    fs.mkdirSync(path.join(dir, 'tests'));
    fs.writeFileSync(path.join(dir, 'tests', 'test_x.py'), '');
    fs.writeFileSync(path.join(dir, 'pytest.ini'), '[pytest]\n');
    fs.mkdirSync(path.join(dir, 'node_modules', 'x', 'test'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'node_modules', 'x', 'test', 'a.test.js'), '');
    const p = proposeSuiteMapFromDir(dir);
    assert.equal(p.suites.unit.command, 'python -m pytest');
    assert.deepEqual(localSuiteMap(dir), p);
    assert.equal(localSuiteMap(path.join(dir, 'missing')), null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// --- full-suite detection ---------------------------------------------------

test('runsFullSuite: full commands count, impacted markers and non-release suites do not', () => {
  for (const command of [
    'scripts/verify',
    'npm test',
    'CI=1 pnpm run test',
    'python -m pytest',
    'npx vitest run',
    'go test ./...',
    'make test'
  ]) {
    assert.equal(runsFullSuite({ step: 's', command }), true, command);
  }
  for (const command of [
    'npm test -- --changed origin/dev',
    'vulcan test --impacted',
    'pytest --testmon',
    'npm run lint',
    'npx vitest related src/a.ts'
  ]) {
    assert.equal(runsFullSuite({ step: 's', command }), false, command);
  }
  const suites = {
    unit: { command: 'npm run test:unit' },
    all: { command: 'npm test', release_only: true }
  };
  assert.equal(runsFullSuite({ step: 'u', command: 'npm run test:unit' }, suites), false);
  assert.equal(runsFullSuite({ step: 'a', command: 'npm test' }, suites), true);
});

// --- drift ------------------------------------------------------------------

test('drift: no suite map, full-suite gate step, no worker limit, no release window, all advisory', () => {
  // The schema cannot unset a shipped default, so the policy is built bare.
  const bare = { ...effectiveTestPolicy(ours(), SLUG), max_workers: null, release_windows: null };
  const f = checkTestPolicy({ policy: bare, gateSteps: null, proposal: null });
  assert.deepEqual(checks(f), [
    'test-policy.suite-map',
    'test-policy.gate-full-suite',
    'test-policy.worker-limit',
    'test-policy.release-window'
  ]);
  assert.ok(f.every((x) => x.advisory === true && x.fixable === false));
  assert.match(f[1].actual, /verify: scripts\/verify/);
});

test('drift: a no-tests repo is reported, and blocking enforce makes the findings drift', () => {
  const proposal = propose({ 'README.md': '' });
  const policy = { ...effectiveTestPolicy(ours(), SLUG), enforce: 'blocking' };
  const f = checkTestPolicy({
    policy,
    gateSteps: [{ step: 'lint', command: 'npm run lint' }],
    proposal
  });
  assert.deepEqual(checks(f), ['test-policy.no-tests', 'test-policy.suite-map']);
  assert.ok(f.every((x) => !x.advisory));
});

test('drift: a migrated repo is clean apart from naming its full-suite machines', () => {
  const settings = withPolicy({
    repos: {
      [SLUG]: {
        suites: {
          unit: { command: 'npm run test:unit' },
          all: { command: 'npm test', release_only: true }
        },
        full_suite_machines: ['dragon']
      }
    }
  });
  const policy = effectiveTestPolicy(settings, SLUG);
  assert.deepEqual(
    checkTestPolicy({
      policy,
      gateSteps: [{ step: 'unit', command: 'npm run test:unit -- --changed' }]
    }),
    []
  );
  const f = checkTestPolicy({
    policy: { ...policy, full_suite_machines: null, smoke: 'nope' },
    gateSteps: [{ step: 'all', command: 'npm test' }]
  });
  assert.deepEqual(checks(f), [
    'test-policy.smoke',
    'test-policy.gate-full-suite',
    'test-policy.full-suite-machine'
  ]);
});

// --- remote read (maintain, baseline) ---------------------------------------

/** A gh mock: the tree as `mode path` lines, contents base64; everything else 404. */
function ghRepo(files, { treeFails = false } = {}) {
  const calls = [];
  const run = (cmd, args) => {
    calls.push(args.join(' '));
    const a = args[1] || '';
    if (a.startsWith(`repos/${SLUG}/git/trees/`)) {
      if (treeFails) return { code: 1, stdout: '', stderr: 'HTTP 500' };
      return {
        code: 0,
        stdout: Object.keys(files)
          .map((p) => `100644 ${p}`)
          .join('\n'),
        stderr: ''
      };
    }
    if (a.startsWith(`repos/${SLUG}/contents/`)) {
      const rel = decodeURIComponent(a.slice(`repos/${SLUG}/contents/`.length).split('?')[0]);
      if (rel in files)
        return { code: 0, stdout: Buffer.from(files[rel]).toString('base64'), stderr: '' };
    }
    return { code: 1, stdout: '', stderr: 'HTTP 404: Not Found' };
  };
  return { run, calls };
}

test('checkRepoTestPolicy proposes from the working branch, fetching only files it reads', () => {
  const { run, calls } = ghRepo({
    'package.json': JSON.stringify({ scripts: { test: 'node --test' } }),
    'test/a.test.mjs': 'x',
    'lib/a.mjs': 'x'
  });
  const rep = checkRepoTestPolicy(run, SLUG, { settings: ours(), workingBranch: 'dev' });
  assert.equal(rep.state, 'checked');
  assert.equal(rep.proposal.suites.unit.command, 'npm test');
  assert.ok(!calls.some((c) => c.includes('contents/test/a.test.mjs')));
  assert.deepEqual(checks(rep.findings), ['test-policy.suite-map', 'test-policy.gate-full-suite']);
  assert.match(formatTestPolicy(rep).join('\n'), /suite map proposed \(node\)/);
});

test('an unreadable tree proposes nothing and never reads as no tests', () => {
  const { run } = ghRepo({}, { treeFails: true });
  const rep = checkRepoTestPolicy(run, SLUG, { settings: ours(), workingBranch: 'dev' });
  assert.equal(rep.proposal, null);
  assert.match(rep.treeError, /500/);
  assert.ok(!checks(rep.findings).includes('test-policy.no-tests'));
});

test('baseline rows carry the test policy and advise no-tests or no-suite-map', () => {
  const { run } = ghRepo({ 'README.md': 'x' });
  const rep = runFleetBaseline({ repos: [{ slug: SLUG, workingBranch: 'dev' }], run });
  const row = rep.results[0];
  assert.equal(row.testPolicy.proposal.status, 'no-tests');
  assert.ok(row.advisories.includes('test-policy:no-tests'));
});
