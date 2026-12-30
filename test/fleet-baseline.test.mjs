import './helpers/isolate-vulcan-home.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  resolveWorkingBranch,
  auditWaysOfWorking,
  WAYS_OF_WORKING_REL_PATH
} from '../lib/ways-of-working.mjs';
import { collectFleetRepos, runFleetBaseline, formatFleetReport } from '../lib/fleet-baseline.mjs';
import { renderRules } from '../lib/rule-file.mjs';
import { sha256 } from '../lib/known-outputs.mjs';

test('template mandates the full Hive loop (plan, grill, execute, test, verify, ship)', () => {
  const tpl = renderRules();
  assert.match(tpl, /Full Hive Loop/i);
  for (const stage of ['Plan', 'Grill', 'Execute', 'Test', 'Verify', 'Ship']) {
    assert.match(tpl, new RegExp(`\\*\\*${stage}`, 'i'), `missing stage ${stage}`);
  }
  assert.match(tpl, /feed back into Pantheon/i);
});

test('resolveWorkingBranch picks dev, development, or falls back to default_branch', () => {
  const fakeRunDev = (cmd, args) => {
    if (args[1] === 'repos/a/b/branches/dev') return { code: 0, stdout: 'dev\n', stderr: '' };
    return { code: 1, stdout: '', stderr: 'not found' };
  };
  assert.equal(resolveWorkingBranch(fakeRunDev, 'a/b'), 'dev');

  const fakeRunDevelopment = (cmd, args) => {
    if (args[1] === 'repos/firefly-events/flayr/branches/development') {
      return { code: 0, stdout: 'development\n', stderr: '' };
    }
    return { code: 1, stdout: '', stderr: 'not found' };
  };
  assert.equal(resolveWorkingBranch(fakeRunDevelopment, 'firefly-events/flayr'), 'development');

  const fakeRunDefault = (cmd, args) => {
    if (args[1] === 'repos/a/c') return { code: 0, stdout: 'main\n', stderr: '' };
    return { code: 1, stdout: '', stderr: 'not found' };
  };
  assert.equal(resolveWorkingBranch(fakeRunDefault, 'a/c'), 'main');
});

test('auditWaysOfWorking distinguishes compliant, drifted, and missing repos', () => {
  const tpl = renderRules();
  const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');

  const okRun = (cmd, args) => {
    if (args[1] === `repos/org/good/contents/${WAYS_OF_WORKING_REL_PATH}?ref=dev`) {
      return { code: 0, stdout: b64(tpl), stderr: '' };
    }
    if (args[1] === 'repos/org/good/contents/hive.config.yaml?ref=dev') {
      return { code: 0, stdout: b64('task_tracking:\n  adapter: multica\n'), stderr: '' };
    }
    if (args[1] === 'repos/org/good/contents/docs/uat-checklist.md?ref=dev') {
      return { code: 0, stdout: b64('# UAT checklist\n'), stderr: '' };
    }
    if (args[1] === 'repos/org/good/contents/CLAUDE.md?ref=dev') {
      return { code: 0, stdout: b64(`See ${WAYS_OF_WORKING_REL_PATH}\n`), stderr: '' };
    }
    return { code: 1, stdout: '', stderr: '404' };
  };
  const good = auditWaysOfWorking(okRun, { slug: 'org/good', baseBranch: 'dev' });
  assert.equal(good.ok, true);
  assert.deepEqual(good.missingItems, []);

  const driftedRun = (cmd, args) => {
    if (args[1] === `repos/org/old/contents/${WAYS_OF_WORKING_REL_PATH}?ref=dev`) {
      return { code: 0, stdout: b64('# Old stale template\n'), stderr: '' };
    }
    if (args[1] === 'repos/org/old/contents/hive.config.yaml?ref=dev') {
      return { code: 0, stdout: b64('task_tracking:\n  adapter: null\n'), stderr: '' };
    }
    if (args[1] === 'repos/org/old/contents/CLAUDE.md?ref=dev') {
      return { code: 0, stdout: b64('# CLAUDE\n'), stderr: '' };
    }
    return { code: 1, stdout: '', stderr: '404' };
  };
  // vs-05: "drifted" means equal to an earlier Vulcan output (here injected as known).
  const known = new Set([sha256('# Old stale template\n')]);
  const old = auditWaysOfWorking(driftedRun, { slug: 'org/old', baseBranch: 'dev', known });
  assert.equal(old.ok, false);
  assert.equal(old.waysOfWorking, 'drifted');
  assert.equal(old.hiveConfig, 'unconfigured');
  assert.equal(old.claudePointer, 'missing');
  assert.equal(old.uatChecklist, 'missing');
  assert.deepEqual(old.missingItems, [
    'ways-of-working:drifted',
    'hive-config:unconfigured',
    'claude-md:missing-pointer',
    'uat-checklist:missing'
  ]);

  // The same text, not a known output: the repo wrote it, so it is repo_owned.
  const owned = auditWaysOfWorking(driftedRun, {
    slug: 'org/old',
    baseBranch: 'dev',
    known: new Set()
  });
  assert.equal(owned.waysOfWorking, 'repo_owned');
  assert.deepEqual(owned.advisories, ['ways-of-working:repo_owned']);
  assert.deepEqual(owned.missingItems, [
    'hive-config:unconfigured',
    'claude-md:missing-pointer',
    'uat-checklist:missing'
  ]);
});

test('collectFleetRepos merges gods.yaml + multica, skips deferred gods and deduplicates', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-fleet-'));
  try {
    const godsYaml = path.join(dir, 'pantheon.gods.yaml');
    fs.writeFileSync(
      godsYaml,
      `host:
  repo: mdostal/pantheon-v2
  phase: building
  working_branch: dev
gods:
  - name: cardea
    repo: mdostal/cardea
    phase: building
    working_branch: dev
  - name: stimula
    repo: mdostal/stimula
    phase: deferred
    working_branch: dev
  - name: private-repo
    repo: null
    phase: concept
`,
      'utf8'
    );
    const fakeRun = (cmd) => {
      if (cmd === 'multica') {
        return {
          code: 0,
          stdout: JSON.stringify([
            { url: 'https://github.com/mdostal/cardea' },
            { url: 'https://github.com/mdostal/stimula' },
            { url: 'https://github.com/firefly-events/flayr' }
          ]),
          stderr: ''
        };
      }
      return { code: 1, stdout: '', stderr: '' };
    };
    const repos = collectFleetRepos({ godsYamlPath: godsYaml, run: fakeRun });
    const slugs = repos.map((r) => r.slug);
    assert.deepEqual(slugs, ['mdostal/pantheon-v2', 'mdostal/cardea', 'firefly-events/flayr']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('runFleetBaseline and formatFleetReport summarize compliant vs drifted repos', () => {
  const tpl = renderRules();
  const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');
  const fakeRun = (cmd, args) => {
    const p = args[1] || '';
    if (p === `repos/org/ok/contents/${WAYS_OF_WORKING_REL_PATH}?ref=dev`) {
      return { code: 0, stdout: b64(tpl), stderr: '' };
    }
    if (p === 'repos/org/ok/contents/docs/uat-checklist.md?ref=dev') {
      return { code: 0, stdout: b64('# UAT checklist\n'), stderr: '' };
    }
    if (p === 'repos/org/ok/contents/hive.config.yaml?ref=dev') {
      return { code: 0, stdout: b64('task_tracking:\n  adapter: multica\n'), stderr: '' };
    }
    return { code: 1, stdout: '', stderr: '404' };
  };
  const rep = runFleetBaseline({
    repos: [
      { slug: 'org/ok', workingBranch: 'dev' },
      { slug: 'org/drifted', workingBranch: 'dev' }
    ],
    apply: false,
    run: fakeRun
  });
  assert.equal(rep.ok, false);
  assert.equal(rep.compliant, 1);
  assert.equal(rep.drifted, 1);
  const text = formatFleetReport(rep);
  assert.match(text, /1\/2 compliant, 1 drifted/);
  assert.match(text, /\[OK\s+\] org\/ok/);
  assert.match(text, /\[DRIFT\] org\/drifted/);
});
