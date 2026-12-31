// PANT-3789 (vulcan#70): kickoff sets a product up completely.
import './helpers/isolate-vulcan-home.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import yaml from 'js-yaml';
import {
  CONCERNS_PATH,
  CONTEXT_PATH,
  HIVE_CONFIG_PATH,
  PROFILE_PATH,
  detectMethodology,
  mergeHiveConfig,
  mergeProfile,
  readEpics,
  scaffoldKickoff,
  teamPath
} from '../lib/kickoff-setup.mjs';
import {
  GATE_SUMMARY_PATH,
  VERIFY_SCRIPT_PATH,
  scaffoldLocalVerify
} from '../lib/local-verify.mjs';
import { WAYS_OF_WORKING_BRANCH, wireWaysOfWorking } from '../lib/ways-of-working.mjs';
import { run as realRun } from '../lib/exec.mjs';
import { hiveWiringOutcome } from '../lib/provision.mjs';

const fixedNow = () => new Date('2026-12-28T12:00:00Z');

/** Write a tree of files under a fresh temp dir. */
function tree(files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-kickoff-'));
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  return dir;
}

/** A small repo shaped like mdostal/sosia before its kickoff PR (#3). */
const SOSIA_LIKE = {
  'package.json': JSON.stringify({
    name: 'twin',
    bin: { twin: 'src/cli.ts' },
    engines: { node: '>=24' },
    scripts: { typecheck: 'tsc --noEmit', test: 'vitest run' },
    dependencies: { zod: '^4.0.0' },
    devDependencies: { typescript: '^5.9.0', vitest: '^4.0.0' }
  }),
  'package-lock.json': '{}',
  'README.md': '# Twin\n\nA twin of one person that can prove what it says.\n\n## Run\n',
  'CLAUDE.md': '# Twin\n\n- **No personal data here.**\n- Before a change is done: `npm test`.\n',
  'src/cli.ts': 'export {};\n',
  'src/graph/__tests__/graph.test.ts': 'test("x", () => {});\n',
  'docs/ARCHITECTURE.md': '# Architecture\n',
  '.pHive/epics/first/epic.yaml': yaml.dump({
    id: 'first',
    title: 'First',
    status: 'active',
    methodology: 'tdd',
    stories: [
      { id: 'tw-01', status: 'done' },
      { id: 'tw-02', status: 'pending' },
      { id: 'tw-03', status: 'pending' }
    ]
  }),
  '.pHive/epics/first/stories/tw-01.yaml': yaml.dump({
    id: 'tw-01',
    epic: 'first',
    title: 'Own home',
    status: 'done',
    depends_on: []
  }),
  '.pHive/epics/first/stories/tw-02.yaml': yaml.dump({
    id: 'tw-02',
    epic: 'first',
    title: 'The door',
    status: 'pending',
    depends_on: ['tw-01'],
    acceptance_criteria: ['It opens']
  }),
  '.pHive/epics/first/stories/tw-03.yaml': yaml.dump({
    id: 'tw-03',
    epic: 'first',
    title: 'Who may see',
    status: 'pending',
    depends_on: ['tw-02']
  })
};

/** Every file under dir with its contents, for before/after comparisons. */
function snapshot(dir) {
  const out = {};
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(child);
      else out[child] = fs.readFileSync(path.join(dir, child), 'utf8');
    }
  };
  walk('');
  return out;
}

test('mergeHiveConfig: a missing file gets every shared default', () => {
  const r = mergeHiveConfig(null, { baseBranch: 'development', methodology: 'tdd' });
  assert.equal(r.changed, true);
  const cfg = yaml.load(r.content);
  assert.equal(cfg.schema_version, '1.2');
  assert.equal(cfg.metrics.enabled, true);
  assert.equal(cfg.execution.default_methodology, 'tdd');
  assert.equal(cfg.developer.review_depth, 'thorough');
  assert.equal(cfg.git_flow.default_pr_base, 'development');
  assert.equal(cfg.task_tracking.adapter, 'multica');
  assert.equal(cfg.paths.state_dir, '.pHive');
});

test('mergeHiveConfig: every value the repo has is kept, comments too; only gaps are filled', () => {
  const own = [
    '# our settings',
    'metrics:',
    '  enabled: false # we said no',
    'developer:',
    '  review_depth: standard',
    'execution: {default_methodology: classic}',
    'task_tracking:',
    '  adapter: ~',
    'custom:',
    '  keep: [1, 2]',
    ''
  ].join('\n');
  const r = mergeHiveConfig(own, { baseBranch: 'dev', methodology: 'tdd' });
  assert.equal(r.changed, true, JSON.stringify(r.findings));
  assert.match(r.content, /# our settings/);
  assert.match(r.content, /enabled: false # we said no/);
  const cfg = yaml.load(r.content);
  assert.equal(cfg.metrics.enabled, false);
  assert.equal(cfg.developer.review_depth, 'standard');
  assert.equal(cfg.developer.pr_style, 'single-commit');
  assert.equal(cfg.execution.default_methodology, 'classic');
  assert.deepEqual(cfg.custom, { keep: [1, 2] });
  assert.equal(cfg.task_tracking.adapter, 'multica');
  assert.equal(cfg.task_tracking.gate_mode, 'warning');
  assert.equal(cfg.git_flow.default_pr_base, 'dev');
  assert.ok(!r.added.includes('metrics.enabled'));
  assert.ok(!r.added.includes('execution.default_methodology'));

  // A second pass has nothing left to add.
  const again = mergeHiveConfig(r.content, { baseBranch: 'dev', methodology: 'tdd' });
  assert.equal(again.changed, false);
  assert.equal(again.content, r.content);
});

test('mergeHiveConfig: an unreadable file is left alone with a finding', () => {
  const r = mergeHiveConfig('a: [unclosed\n');
  assert.equal(r.changed, false);
  assert.equal(r.findings.length, 1);
});

test('mergeProfile: an answered profile is never rewritten; only absent keys are added', () => {
  const answered = [
    'project_name: twin',
    'north_star:',
    '  goal: Prove what it says',
    '  audience: unknown',
    'tech_stack: {languages: [rust]}',
    ''
  ].join('\n');
  const detected = {
    project_name: 'other',
    tech_stack: { languages: ['typescript'] },
    test_infrastructure: { frameworks: ['vitest'] },
    north_star: {
      goal: 'unknown',
      audience: 'unknown',
      expected_scale: 'unknown',
      pain_points: 'unknown'
    }
  };
  const r = mergeProfile(answered, detected);
  assert.equal(r.changed, true);
  assert.ok(r.content.startsWith(answered), 'existing lines unchanged');
  assert.deepEqual(r.added, ['test_infrastructure']);
  const p = yaml.load(r.content);
  assert.equal(p.project_name, 'twin');
  assert.equal(p.north_star.goal, 'Prove what it says');
  assert.deepEqual(p.tech_stack.languages, ['rust']);
  // Only what is still unknown is asked.
  assert.deepEqual(r.questions, ['audience', 'expected_scale', 'pain_points']);

  const again = mergeProfile(r.content, detected);
  assert.equal(again.changed, false);
});

test('readEpics and detectMethodology read the repo own stories', () => {
  const dir = tree(SOSIA_LIKE);
  try {
    const { epics, findings } = readEpics(dir);
    assert.deepEqual(findings, []);
    assert.equal(epics.length, 1);
    assert.deepEqual(
      epics[0].stories.map((s) => [s.id, s.status, s.depends_on]),
      [
        ['tw-01', 'done', []],
        ['tw-02', 'pending', ['tw-01']],
        ['tw-03', 'pending', ['tw-02']]
      ]
    );
    assert.equal(detectMethodology(epics), 'tdd');
    assert.equal(detectMethodology([]), 'classic');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('scaffoldKickoff: a sosia-like repo gets the full set, from what the repo says', () => {
  const dir = tree(SOSIA_LIKE);
  try {
    const lv = scaffoldLocalVerify(dir, { workingBranch: 'dev' });
    assert.deepEqual(
      lv.created.sort(),
      ['.githooks/pre-push', GATE_SUMMARY_PATH, VERIFY_SCRIPT_PATH].sort()
    );
    const r = scaffoldKickoff(dir, { repo: 'twin', workingBranch: 'dev', now: fixedNow });
    assert.deepEqual(
      r.created.sort(),
      [CONCERNS_PATH, CONTEXT_PATH, PROFILE_PATH, teamPath('twin'), HIVE_CONFIG_PATH].sort()
    );
    assert.deepEqual(r.findings, []);
    assert.deepEqual(r.questions, ['goal', 'audience', 'expected_scale', 'pain_points']);

    const hive = yaml.load(fs.readFileSync(path.join(dir, HIVE_CONFIG_PATH), 'utf8'));
    assert.equal(hive.execution.default_methodology, 'tdd', 'method taken from the epics');
    assert.equal(hive.metrics.enabled, true);
    assert.equal(hive.developer.review_depth, 'thorough');
    assert.equal(hive.task_tracking.adapter, 'multica');
    assert.equal(hive.git_flow.default_pr_base, 'dev');

    const profile = yaml.load(fs.readFileSync(path.join(dir, PROFILE_PATH), 'utf8'));
    assert.equal(profile.project_name, 'twin');
    assert.equal(profile.type, 'brownfield');
    assert.equal(profile.summary, 'A twin of one person that can prove what it says.');
    assert.deepEqual(profile.tech_stack.languages, ['typescript']);
    assert.deepEqual(profile.tech_stack.package_managers, ['npm']);
    assert.deepEqual(profile.test_infrastructure.frameworks, ['vitest']);
    assert.deepEqual(profile.test_infrastructure.test_commands, [VERIFY_SCRIPT_PATH]);
    assert.deepEqual(
      profile.documentation_found.map((d) => d.path),
      ['README.md', 'CLAUDE.md', 'docs/ARCHITECTURE.md']
    );
    assert.match(profile.claude_md_summary, /No personal data here/);
    assert.equal(profile.north_star.goal, 'unknown');

    const team = yaml.load(fs.readFileSync(path.join(dir, teamPath('twin')), 'utf8'));
    assert.equal(team.methodology, 'tdd');
    assert.equal(team.context.review_depth, 'thorough');
    assert.ok(
      team.members
        .find((m) => m.agent === 'tester')
        .domain.some((d) => d.path === '**/__tests__/**')
    );
    const concerns = yaml.load(fs.readFileSync(path.join(dir, CONCERNS_PATH), 'utf8'));
    assert.ok(concerns.concerns.some((c) => c.id === 'documentation'));
    assert.match(fs.readFileSync(path.join(dir, CONTEXT_PATH), 'utf8'), /^# Project CONTEXT/);

    // A second run changes nothing.
    const before = snapshot(dir);
    const lv2 = scaffoldLocalVerify(dir, { workingBranch: 'dev' });
    const again = scaffoldKickoff(dir, { repo: 'twin', workingBranch: 'dev', now: fixedNow });
    assert.deepEqual([...lv2.created, ...lv2.chmod, ...again.created, ...again.changed], []);
    assert.deepEqual(snapshot(dir), before);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('scaffoldKickoff: a repo with its own hive config and profile keeps every value', () => {
  const ownHive = 'execution:\n  default_methodology: classic\ndeveloper:\n  review_depth: light\n';
  const ownProfile = 'project_name: mine\nnorth_star:\n  goal: Be useful\n';
  const ownContext = '# Mine\n';
  const dir = tree({
    ...SOSIA_LIKE,
    [HIVE_CONFIG_PATH]: ownHive,
    [PROFILE_PATH]: ownProfile,
    [CONTEXT_PATH]: ownContext
  });
  try {
    const r = scaffoldKickoff(dir, { repo: 'twin', now: fixedNow });
    assert.deepEqual(r.changed.sort(), [HIVE_CONFIG_PATH, PROFILE_PATH].sort());
    const hiveText = fs.readFileSync(path.join(dir, HIVE_CONFIG_PATH), 'utf8');
    const hive = yaml.load(hiveText);
    assert.equal(hive.execution.default_methodology, 'classic');
    assert.equal(hive.developer.review_depth, 'light');
    const profileText = fs.readFileSync(path.join(dir, PROFILE_PATH), 'utf8');
    assert.ok(profileText.startsWith(ownProfile));
    const profile = yaml.load(profileText);
    assert.equal(profile.project_name, 'mine');
    assert.deepEqual(profile.north_star, { goal: 'Be useful' });
    assert.deepEqual(r.questions, ['audience', 'expected_scale', 'pain_points']);
    assert.equal(fs.readFileSync(path.join(dir, CONTEXT_PATH), 'utf8'), ownContext);
    const team = yaml.load(fs.readFileSync(path.join(dir, teamPath('twin')), 'utf8'));
    assert.equal(team.methodology, 'classic', 'team follows the repo hive config');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('scaffoldKickoff + scaffoldLocalVerify: no tests is a finding, never a gate that always passes', () => {
  const dir = tree({
    'package.json': JSON.stringify({ scripts: { build: 'tsc' } }),
    'src/index.ts': 'export {};\n'
  });
  try {
    const lv = scaffoldLocalVerify(dir);
    const r = scaffoldKickoff(dir, { repo: 'bare', now: fixedNow });
    assert.equal(fs.existsSync(path.join(dir, VERIFY_SCRIPT_PATH)), false);
    assert.equal(fs.existsSync(path.join(dir, GATE_SUMMARY_PATH)), false);
    assert.equal(lv.findings.length, 1);
    assert.equal(lv.findings[0].check, 'verify-script');
    const profile = yaml.load(fs.readFileSync(path.join(dir, PROFILE_PATH), 'utf8'));
    assert.deepEqual(profile.test_infrastructure.test_commands, []);
    assert.match(profile.test_infrastructure.gaps[0], /no runnable tests/);
    const team = yaml.load(fs.readFileSync(path.join(dir, teamPath('bare')), 'utf8'));
    assert.match(team.context.notes, /No tests yet/);
    assert.ok(r.created.includes(HIVE_CONFIG_PATH));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/** A bare remote seeded with `files` on dev, and a run() that fakes gh. */
function remoteRepo(files, { openPr = () => null } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-ko-wire-'));
  const bare = path.join(tmp, 'remote.git');
  const seed = path.join(tmp, 'seed');
  execFileSync('git', ['init', '--bare', '-q', '-b', 'dev', bare]);
  execFileSync('git', ['clone', '-q', bare, seed], { stdio: 'ignore' });
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(seed, rel)), { recursive: true });
    fs.writeFileSync(path.join(seed, rel), text);
  }
  execFileSync('git', ['-C', seed, 'add', '.']);
  execFileSync('git', [
    '-C',
    seed,
    '-c',
    'user.name=Test Seed',
    '-c',
    'user.email=seed@dostal.tech',
    'commit',
    '-qm',
    'seed'
  ]);
  execFileSync('git', ['-C', seed, 'push', '-q', '-u', 'origin', 'dev'], { stdio: 'ignore' });
  const prCreates = [];
  const run = (cmd, args = []) => {
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'list') {
      const pr = openPr();
      return { code: 0, stdout: JSON.stringify(pr ? [pr] : []), stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'create') {
      prCreates.push(args);
      return { code: 0, stdout: 'https://github.com/acme/twin/pull/3\n', stderr: '' };
    }
    if (cmd === 'git' && args.includes('commit')) {
      return realRun('git', [
        '-c',
        'user.name=Vulcan Test',
        '-c',
        'user.email=v@dostal.tech',
        ...args
      ]);
    }
    return realRun(cmd, args);
  };
  const lsTree = () =>
    execFileSync(
      'git',
      ['--git-dir', bare, 'ls-tree', '-r', '--name-only', WAYS_OF_WORKING_BRANCH],
      {
        encoding: 'utf8'
      }
    )
      .trim()
      .split('\n');
  return { tmp, bare, run, prCreates, lsTree };
}

test('wireWaysOfWorking kickoff: one PR takes a sosia-like repo to the full end state; a re-run adds nothing', () => {
  let pr = null;
  const r = remoteRepo(SOSIA_LIKE, { openPr: () => pr });
  try {
    const opts = { slug: 'acme/twin', url: r.bare, repo: 'twin', baseBranch: 'dev', kickoff: true };
    const res = wireWaysOfWorking(r.run, opts);
    assert.equal(res.ok, true, res.detail);
    assert.equal(r.prCreates.length, 1);
    const files = r.lsTree();
    for (const f of [
      '.claude/rules/pantheon-ways-of-working.md',
      'CLAUDE.md',
      HIVE_CONFIG_PATH,
      PROFILE_PATH,
      CONTEXT_PATH,
      CONCERNS_PATH,
      teamPath('twin'),
      VERIFY_SCRIPT_PATH,
      GATE_SUMMARY_PATH,
      '.githooks/pre-push'
    ]) {
      assert.ok(files.includes(f), `${f} on the PR branch`);
    }
    assert.equal(res.kickoff.epics[0].stories.length, 3);
    const body = r.prCreates[0][r.prCreates[0].indexOf('--body') + 1];
    assert.match(body, /project-profile\.yaml/);
    assert.match(body, /scripts\/gate-summary/);
    assert.match(body, /north_star goal, audience, expected_scale, pain_points/);

    // The PR is open now: a second run finds nothing to add and opens no second PR.
    pr = { url: 'https://github.com/acme/twin/pull/3', number: 3 };
    const again = wireWaysOfWorking(r.run, opts);
    assert.equal(again.ok, true, again.detail);
    assert.equal(again.wired, false);
    assert.deepEqual(again.files, []);
    assert.equal(r.prCreates.length, 1);
    assert.equal(again.kickoff.epics[0].stories.length, 3, 'stories still read for ticketing');
    // provision's story-tickets step reads the epics from this very result.
    assert.equal(hiveWiringOutcome(again).epics, again.kickoff.epics);
    assert.equal(hiveWiringOutcome(res).epics[0].stories.length, 3);
  } finally {
    fs.rmSync(r.tmp, { recursive: true, force: true });
  }
});
