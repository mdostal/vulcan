import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  WAYS_OF_WORKING_BRANCH,
  WAYS_OF_WORKING_REL_PATH,
  WAYS_OF_WORKING_TEMPLATE,
  patchClaudeMd,
  patchHiveConfig,
  wireWaysOfWorking
} from '../lib/ways-of-working.mjs';
import { run as realRun } from '../lib/exec.mjs';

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
  const tpl = fs.readFileSync(WAYS_OF_WORKING_TEMPLATE, 'utf8');
  assert.match(tpl, /BEFORE opening or updating any PR/i);
  assert.match(tpl, /gate_steps/);
  assert.match(tpl, /GitHub Actions is not used/);
  assert.match(tpl, /Do \*\*not\*\* add `\.github\/workflows`/);
  assert.doesNotMatch(tpl, /final backup and insurance/i);
  assert.match(tpl, /NEVER stop, block, refuse to work/i);
});

test('template states the product standard and the UI planning-ticket rule', () => {
  const tpl = fs.readFileSync(WAYS_OF_WORKING_TEMPLATE, 'utf8');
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
    assert.deepEqual(res.files, [WAYS_OF_WORKING_REL_PATH, 'hive.config.yaml', 'CLAUDE.md']);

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
  const template = fs.readFileSync(WAYS_OF_WORKING_TEMPLATE, 'utf8');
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
