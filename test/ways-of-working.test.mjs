import './helpers/isolate-vulcan-home.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  WAYS_OF_WORKING_BRANCH,
  WAYS_OF_WORKING_REL_PATH,
  patchClaudeMd,
  patchHiveConfig,
  wireWaysOfWorking
} from '../lib/ways-of-working.mjs';
import { run as realRun } from '../lib/exec.mjs';
import { renderRules } from '../lib/rule-file.mjs';
import { UAT_CHECKLIST_PATH, uatChecklistScaffold } from '../lib/uat-checklist.mjs';
import { shippedSettings } from '../lib/settings.mjs';
import { readRenderLog, sha256 } from '../lib/known-outputs.mjs';

test('patchHiveConfig creates minimal multica config when absent', () => {
  const res = patchHiveConfig(null);
  assert.equal(res.changed, true);
  assert.match(res.content, /task_tracking:\n  adapter: multica/);
});

test('patchHiveConfig replaces adapter: null without clobbering other settings', () => {
  const src = `# consumer overrides
schema_version: "1.2"
git_flow:
  default_pr_base: dev

task_tracking:
  adapter: null   # not configured at kickoff
  gate_mode: warning
`;
  const res = patchHiveConfig(src);
  assert.equal(res.changed, true);
  assert.match(res.content, /default_pr_base: dev/);
  assert.match(res.content, /adapter: multica/);
  assert.match(res.content, /gate_mode: warning/);
  assert.doesNotMatch(res.content, /adapter: null/);
});

test('patchHiveConfig leaves already-configured non-null adapter untouched', () => {
  const src = `task_tracking:\n  adapter: multica\n`;
  const res = patchHiveConfig(src);
  assert.equal(res.changed, false);
  assert.equal(res.content, src);
});

test('patchHiveConfig appends task_tracking block when missing', () => {
  const src = `schema_version: "1.2"\n`;
  const res = patchHiveConfig(src);
  assert.equal(res.changed, true);
  assert.match(res.content, /task_tracking:\n  adapter: multica/);
});

test('patchClaudeMd appends pointer once and stays idempotent', () => {
  assert.deepEqual(patchClaudeMd(null), { changed: false, content: null });
  const first = patchClaudeMd('# CLAUDE.md\n\nRepo notes.\n');
  assert.equal(first.changed, true);
  assert.match(first.content, /\.claude\/rules\/pantheon-ways-of-working\.md/);
  const second = patchClaudeMd(first.content);
  assert.equal(second.changed, false);
  assert.equal(second.content, first.content);
});

test('template captures local testing before PR, local merge gate, and never blocking on GHA', () => {
  const tpl = renderRules();
  assert.match(tpl, /BEFORE opening or updating any PR/i);
  assert.match(tpl, /gate_steps/);
  assert.match(tpl, /GitHub Actions is not used/);
  assert.match(tpl, /Do \*\*not\*\* add `\.github\/workflows`/);
  assert.doesNotMatch(tpl, /final backup and insurance/i);
  assert.match(tpl, /NEVER stop, block, refuse to work/i);
});

test('template states the product standard and the UI planning-ticket rule', () => {
  const tpl = renderRules();
  assert.match(tpl, /full UI for everything it holds and does/);
  assert.match(tpl, /runs on its own/);
  assert.match(tpl, /download/);
  assert.match(tpl, /adapters and are optional/);
  assert.match(tpl, /exempt_reason/);
  assert.match(tpl, /planning ticket, never generated code/);
});

test('wireWaysOfWorking wires rule doc, hive.config.yaml, and CLAUDE.md on a throwaway clone and opens PR', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-wow-test-'));
  try {
    const bare = path.join(tmp, 'remote.git');
    const seed = path.join(tmp, 'seed');
    execFileSync('git', ['init', '--bare', '-b', 'dev', bare], { stdio: 'ignore' });
    execFileSync('git', ['clone', bare, seed], { stdio: 'ignore' });
    execFileSync('git', ['-C', seed, 'config', 'user.email', 'test@dostal.tech']);
    execFileSync('git', ['-C', seed, 'config', 'user.name', 'Test User']);
    fs.writeFileSync(path.join(seed, 'CLAUDE.md'), '# CLAUDE.md\n\nInitial.\n');
    fs.writeFileSync(
      path.join(seed, 'hive.config.yaml'),
      'schema_version: "1.2"\n\ntask_tracking:\n  adapter: null\n'
    );
    execFileSync('git', ['-C', seed, 'add', '.']);
    execFileSync('git', ['-C', seed, 'commit', '-m', 'seed'], { stdio: 'ignore' });
    execFileSync('git', ['-C', seed, 'push', '-u', 'origin', 'dev'], { stdio: 'ignore' });

    const ghCalls = [];
    const run = (cmd, args = []) => {
      if (cmd === 'gh') {
        ghCalls.push(args);
        if (args[0] === 'pr' && args[1] === 'list') return { code: 0, stdout: '[]', stderr: '' };
        if (args[0] === 'pr' && args[1] === 'create') {
          return { code: 0, stdout: 'https://github.com/acme/demo/pull/12\n', stderr: '' };
        }
      }
      if (cmd === 'git' && args.includes('commit')) {
        return realRun('git', [
          '-c',
          'user.name=Vulcan Test',
          '-c',
          'user.email=vulcan@dostal.tech',
          ...args
        ]);
      }
      return realRun(cmd, args);
    };

    const res = wireWaysOfWorking(run, { slug: 'acme/demo', url: bare, repo: 'demo' });
    assert.equal(res.ok, true, res.detail);
    assert.equal(res.wired, true);
    assert.equal(res.prUrl, 'https://github.com/acme/demo/pull/12');
    assert.deepEqual(res.files, [
      WAYS_OF_WORKING_REL_PATH,
      UAT_CHECKLIST_PATH,
      'hive.config.yaml',
      'CLAUDE.md'
    ]);

    // Verify pushed branch contents on the bare remote.
    const rule = execFileSync(
      'git',
      ['--git-dir', bare, 'show', `${WAYS_OF_WORKING_BRANCH}:${WAYS_OF_WORKING_REL_PATH}`],
      { encoding: 'utf8' }
    );
    assert.match(rule, /NEVER stop, block, refuse to work/);
    const hive = execFileSync(
      'git',
      ['--git-dir', bare, 'show', `${WAYS_OF_WORKING_BRANCH}:hive.config.yaml`],
      { encoding: 'utf8' }
    );
    assert.match(hive, /adapter: multica/);
    const claude = execFileSync(
      'git',
      ['--git-dir', bare, 'show', `${WAYS_OF_WORKING_BRANCH}:CLAUDE.md`],
      { encoding: 'utf8' }
    );
    assert.match(claude, /\.claude\/rules\/pantheon-ways-of-working\.md/);
    assert.equal(ghCalls.filter((a) => a[1] === 'create').length, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('wireWaysOfWorking adopts an already-open PR without duplicating', () => {
  const run = (cmd, args = []) => {
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'list') {
      return {
        code: 0,
        stdout: JSON.stringify([{ url: 'https://github.com/acme/demo/pull/9', number: 9 }]),
        stderr: ''
      };
    }
    throw new Error(`should not run ${cmd} ${args.join(' ')}`);
  };
  const res = wireWaysOfWorking(run, { slug: 'acme/demo', url: 'git@x:y.git', repo: 'demo' });
  assert.equal(res.ok, true);
  assert.equal(res.adopted, true);
  assert.equal(res.prUrl, 'https://github.com/acme/demo/pull/9');
});

test('the template names the plugin-hive skill for each kind of work', () => {
  const template = renderRules();
  for (const skill of [
    'kickoff',
    'triage',
    'plan',
    'execute',
    'brand-system',
    'logo-exploration',
    'design-system',
    'design',
    'design-review',
    'visual-qa',
    'polish-audit',
    'test',
    'review',
    'security-review',
    'verify',
    'ship'
  ]) {
    assert.ok(template.includes(`\`/plugin-hive:${skill}\``), `template does not name ${skill}`);
  }
  assert.match(patchClaudeMd('# X\n').content, /plugin-hive/);
});

// ---------------------------------------------------------------------------
// vs-05: never overwrite a repo's own choice
// ---------------------------------------------------------------------------

const withTickets = (choice) => {
  const s = structuredClone(shippedSettings('ours'));
  s.merged.layers.tickets =
    choice === null ? { not_chosen: true } : { choice, strictness: 'preferred', why: 'test' };
  return s;
};

test('patchHiveConfig keeps a repo value that differs from settings and inserts only missing keys', () => {
  const src = 'schema_version: "1.2"\ntask_tracking:\n  adapter: linear\n  gate_mode: strict\n';
  assert.deepEqual(patchHiveConfig(src, { settings: shippedSettings('ours') }), {
    changed: false,
    content: src
  });
  const noAdapter = 'schema_version: "1.2"\ntask_tracking:\n  gate_mode: strict\n';
  const res = patchHiveConfig(noAdapter, { settings: shippedSettings('ours') });
  assert.equal(res.changed, true);
  assert.match(res.content, /gate_mode: strict/);
  assert.match(res.content, /schema_version: "1\.2"/);
  assert.match(res.content, /adapter: multica/);
});

test('patchHiveConfig inserts no task_tracking.adapter unless tickets.choice is multica', () => {
  const src = 'schema_version: "1.2"\n';
  for (const choice of ['linear', 'github-issues', 'jira', null]) {
    const res = patchHiveConfig(src, { settings: withTickets(choice) });
    assert.deepEqual(res, { changed: false, content: src }, String(choice));
  }
  const nulled = 'task_tracking:\n  adapter: null\n';
  assert.equal(patchHiveConfig(nulled, { settings: withTickets('linear') }).changed, false);
  assert.equal(patchHiveConfig(nulled, { settings: shippedSettings('plain') }).changed, false);
  assert.equal(patchHiveConfig(nulled, { settings: withTickets('multica') }).changed, true);
});

test('patchClaudeMd inserts the pointer only when absent', () => {
  const ours = shippedSettings('ours');
  const plain = shippedSettings('plain');
  // Its own text naming the rule file (any shipped path) counts as a pointer.
  const own = '# CLAUDE.md\n\nRead .claude/rules/pantheon-ways-of-working.md first, it is ours.\n';
  assert.deepEqual(patchClaudeMd(own, { settings: ours }), { changed: false, content: own });
  assert.deepEqual(patchClaudeMd(own, { settings: plain }), { changed: false, content: own });
  const plainOwn = '# Notes\nSee .claude/rules/ways-of-working.md.\n';
  assert.deepEqual(patchClaudeMd(plainOwn, { settings: ours }), {
    changed: false,
    content: plainOwn
  });
  // Own text without a pointer: kept, the pointer appended once.
  const bare = '# CLAUDE.md\n\nOur own conventions.\n';
  const res = patchClaudeMd(bare, { settings: plain });
  assert.equal(res.changed, true);
  assert.ok(res.content.startsWith(bare));
  assert.match(res.content, /\.claude\/rules\/ways-of-working\.md/);
});

/** A bare remote (dev) seeded with `files`, and a fake `run` recording gh calls and pushes. */
function seededRemote(files) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-wow-owned-'));
  const bare = path.join(tmp, 'remote.git');
  const seed = path.join(tmp, 'seed');
  execFileSync('git', ['init', '--bare', '-b', 'dev', bare], { stdio: 'ignore' });
  execFileSync('git', ['clone', bare, seed], { stdio: 'ignore' });
  for (const [rel, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(seed, rel)), { recursive: true });
    fs.writeFileSync(path.join(seed, rel), content);
  }
  execFileSync('git', ['-C', seed, 'add', '.']);
  execFileSync(
    'git',
    [
      '-C',
      seed,
      '-c',
      'user.name=Vulcan Test',
      '-c',
      'user.email=vulcan@dostal.tech',
      'commit',
      '-m',
      'seed'
    ],
    { stdio: 'ignore' }
  );
  execFileSync('git', ['-C', seed, 'push', '-u', 'origin', 'dev'], { stdio: 'ignore' });
  const calls = { gh: [], push: 0 };
  const run = (cmd, args = []) => {
    if (cmd === 'gh') {
      calls.gh.push(args);
      if (args[0] === 'pr' && args[1] === 'list') return { code: 0, stdout: '[]', stderr: '' };
      if (args[0] === 'pr' && args[1] === 'create') {
        return { code: 0, stdout: 'https://github.com/acme/owned/pull/3\n', stderr: '' };
      }
      return { code: 0, stdout: '', stderr: '' };
    }
    if (cmd === 'git' && args.includes('push')) calls.push += 1;
    if (cmd === 'git' && args.includes('commit')) {
      return realRun('git', [
        '-c',
        'user.name=Vulcan Test',
        '-c',
        'user.email=vulcan@dostal.tech',
        ...args
      ]);
    }
    return realRun(cmd, args);
  };
  return { tmp, bare, run, calls };
}

const OWNED_HIVE = 'schema_version: "1.2"\ntask_tracking:\n  adapter: multica\n';
const OWNED_CLAUDE = '# CLAUDE.md\n\nSee .claude/rules/pantheon-ways-of-working.md.\n';

test('wireWaysOfWorking keeps a hand-edited rule file (repo_owned): nothing pushed, twice', () => {
  const own = '# Our ways of working\n\nWe wrote these ourselves.\n';
  const { tmp, bare, run, calls } = seededRemote({
    [WAYS_OF_WORKING_REL_PATH]: own,
    [UAT_CHECKLIST_PATH]: '# Our UAT list\n',
    'hive.config.yaml': OWNED_HIVE,
    'CLAUDE.md': OWNED_CLAUDE
  });
  const log = path.join(tmp, 'rendered.jsonl');
  try {
    for (let i = 0; i < 2; i++) {
      const res = wireWaysOfWorking(run, {
        slug: 'acme/owned',
        url: bare,
        repo: 'owned',
        baseBranch: 'dev',
        renderLog: log
      });
      assert.equal(res.ok, true, res.detail);
      assert.ok(!res.wired, 'nothing to wire');
      assert.deepEqual(res.repoOwned, [WAYS_OF_WORKING_REL_PATH]);
      assert.match(res.detail, /repo_owned/);
    }
    assert.equal(calls.push, 0);
    assert.equal(calls.gh.filter((a) => a[1] === 'create').length, 0);
    assert.equal(readRenderLog(log).length, 0);
    const onDev = execFileSync(
      'git',
      ['--git-dir', bare, 'show', `dev:${WAYS_OF_WORKING_REL_PATH}`],
      {
        encoding: 'utf8'
      }
    );
    assert.equal(onDev, own);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('wireWaysOfWorking updates a known past Vulcan output and logs the render once', () => {
  const past = '# Pantheon Ways of Working\n\nAn earlier Vulcan render.\n';
  const { tmp, bare, run, calls } = seededRemote({
    [WAYS_OF_WORKING_REL_PATH]: past,
    'hive.config.yaml': OWNED_HIVE,
    'CLAUDE.md': OWNED_CLAUDE
  });
  const log = path.join(tmp, 'rendered.jsonl');
  try {
    const res = wireWaysOfWorking(run, {
      slug: 'acme/owned',
      url: bare,
      repo: 'owned',
      baseBranch: 'dev',
      known: new Set([sha256(past)]),
      renderLog: log
    });
    assert.equal(res.ok, true, res.detail);
    assert.equal(res.wired, true);
    assert.deepEqual(res.files, [WAYS_OF_WORKING_REL_PATH, UAT_CHECKLIST_PATH]);
    assert.equal(res.prUrl, 'https://github.com/acme/owned/pull/3');
    assert.equal(calls.push, 1);
    const pushed = execFileSync(
      'git',
      ['--git-dir', bare, 'show', `${WAYS_OF_WORKING_BRANCH}:${WAYS_OF_WORKING_REL_PATH}`],
      { encoding: 'utf8' }
    );
    assert.equal(pushed, renderRules());
    const rows = readRenderLog(log);
    assert.deepEqual(
      rows.map((r) => [r.kind, r.sha256]),
      [['rule_file', sha256(renderRules())]]
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('wireWaysOfWorking never overwrites an existing UAT checklist (PANT-4474)', () => {
  const past = '# Pantheon Ways of Working\n\nAn earlier Vulcan render.\n';
  const ours =
    '# UAT checklist\n\n| What | Where |\n| ---- | ----- |\n| Button label | /settings |\n';
  const { tmp, bare, run } = seededRemote({
    [WAYS_OF_WORKING_REL_PATH]: past,
    [UAT_CHECKLIST_PATH]: ours,
    'hive.config.yaml': OWNED_HIVE,
    'CLAUDE.md': OWNED_CLAUDE
  });
  try {
    const res = wireWaysOfWorking(run, {
      slug: 'acme/owned',
      url: bare,
      repo: 'owned',
      baseBranch: 'dev',
      known: new Set([sha256(past)]),
      renderLog: path.join(tmp, 'rendered.jsonl')
    });
    assert.equal(res.ok, true, res.detail);
    assert.deepEqual(res.files, [WAYS_OF_WORKING_REL_PATH]);
    const onBranch = execFileSync(
      'git',
      ['--git-dir', bare, 'show', `${WAYS_OF_WORKING_BRANCH}:${UAT_CHECKLIST_PATH}`],
      { encoding: 'utf8' }
    );
    assert.equal(onBranch, ours);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('wireWaysOfWorking scaffolds the UAT checklist when it is missing (PANT-4474)', () => {
  const past = '# Pantheon Ways of Working\n\nAn earlier Vulcan render.\n';
  const { tmp, bare, run } = seededRemote({
    [WAYS_OF_WORKING_REL_PATH]: past,
    'hive.config.yaml': OWNED_HIVE,
    'CLAUDE.md': OWNED_CLAUDE
  });
  try {
    const res = wireWaysOfWorking(run, {
      slug: 'acme/owned',
      url: bare,
      repo: 'owned',
      baseBranch: 'dev',
      known: new Set([sha256(past)]),
      renderLog: path.join(tmp, 'rendered.jsonl')
    });
    assert.equal(res.ok, true, res.detail);
    const onBranch = execFileSync(
      'git',
      ['--git-dir', bare, 'show', `${WAYS_OF_WORKING_BRANCH}:${UAT_CHECKLIST_PATH}`],
      { encoding: 'utf8' }
    );
    assert.equal(onBranch, uatChecklistScaffold());
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
