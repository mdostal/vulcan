import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { validateSettings } from '../lib/settings.mjs';
import { groups, root, mapText, suiteMap } from '../scripts/suite-map.mjs';
import { selectSuites } from '../scripts/test-impacted.mjs';

const policy = suiteMap().test_policy;
const selected = (files, release = false) =>
  selectSuites(policy, files, release).map(([name]) => name);

test('each Node test belongs to exactly one release suite, including new files', () => {
  const expected = ['test', 'test/adapters', 'test/server'].flatMap((dir) =>
    fs
      .readdirSync(path.join(root, dir))
      .filter((f) => f.endsWith('.test.mjs'))
      .map((f) => `${dir}/${f}`)
  );
  const actual = Object.values(groups).flat();
  assert.equal(new Set(actual).size, actual.length, 'a test runs more than once');
  assert.deepEqual(actual.toSorted(), expected.toSorted(), 'assign every new test to an area');
});

test('checked-in gate map includes current transitive imports', () => {
  assert.equal(fs.readFileSync(path.join(root, '.vulcan/settings.yaml'), 'utf8'), mapText());
});

test('PR selection stays narrow for three example changes', () => {
  assert.deepEqual(selected(['test/settings-overrides.test.mjs']), ['smoke', 'core-settings']);
  assert.deepEqual(selected(['lib/local-names/registry.mjs']), ['smoke', 'core-local-names']);
  assert.deepEqual(selected(['lib/adapters/jira.mjs']), ['smoke', 'adapters']);
});

test('shared inputs fan out, force-all excludes slow suites, release includes everything', () => {
  assert.ok(selected(['lib/settings.mjs']).includes('core-settings'));
  assert.ok(selected(['lib/settings.mjs']).includes('core-provision'));
  for (const files of [['package-lock.json'], ['bin/vulcan.mjs'], ['test/goldens.test.mjs']]) {
    assert.ok(!selected(files).includes('cli-goldens'));
    assert.ok(!selected(files).includes('verify'));
  }
  assert.deepEqual(selected(['README.md']), ['smoke']);
  assert.deepEqual(selected([], true), Object.keys(policy.suites));
  assert.equal(policy.suites['cli-goldens'].release_only, true);
  assert.equal(policy.suites.verify.command, 'scripts/verify --checks-only');
});

test('suite map is a valid repo policy override', () => {
  assert.deepEqual(validateSettings(suiteMap(), { kind: 'override' }).errors, []);
});

test('release residual checks do not repeat build or tests', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-release-checks-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const log = path.join(dir, 'calls');
  for (const command of ['node', 'npm']) {
    fs.writeFileSync(
      path.join(dir, command),
      `#!/bin/sh\nprintf '%s\\n' "${command} $*" >> "$SUITE_CHECK_LOG"\n`,
      { mode: 0o755 }
    );
  }
  const result = spawnSync('bash', ['scripts/verify', '--checks-only'], {
    cwd: root,
    env: {
      ...process.env,
      PATH: `${dir}${path.delimiter}${process.env.PATH}`,
      SUITE_CHECK_LOG: log
    },
    encoding: 'utf8'
  });
  assert.equal(result.status, 0, result.stderr);
  const calls = fs
    .readFileSync(log, 'utf8')
    .trim()
    .split('\n')
    .filter((line) => !line.startsWith('npm ci '));
  assert.deepEqual(calls, [
    'node tools/brand-kit/tokens.mjs --check',
    'npm --prefix web run --silent typecheck',
    'npm run --silent lint'
  ]);
});
