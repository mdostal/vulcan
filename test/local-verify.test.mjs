// PANT-3794 (vulcan#59): scaffold and audit local verification.
import './helpers/isolate-vulcan-home.mjs';
import { loadSettings } from '../lib/settings.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import {
  GATE_SUMMARY_PATH,
  PRE_PUSH_HOOK_PATH,
  VERIFY_SCRIPT_PATH,
  detectVerifyPlan,
  probeBranchProtection,
  auditLocalVerify,
  isLegacyGateSummary,
  renderGateSummary,
  renderLegacyGateSummary,
  renderPrePushHook,
  renderVerifyScript,
  scaffoldLocalVerify
} from '../lib/local-verify.mjs';
import { WAYS_OF_WORKING_BRANCH, wireWaysOfWorking } from '../lib/ways-of-working.mjs';
import { run as realRun } from '../lib/exec.mjs';

const detect = (files) =>
  detectVerifyPlan({ paths: Object.keys(files), readFile: (p) => files[p] ?? null });

test('node: build, lint, typecheck and test scripts, in that order, with npm ci', () => {
  const plan = detect({
    'package.json': JSON.stringify({
      scripts: { test: 'vitest', typecheck: 'tsc', lint: 'eslint .', build: 'vite build', dev: 'x' }
    }),
    'package-lock.json': '{}'
  });
  assert.equal(plan.ok, true);
  assert.equal(plan.stack, 'node');
  assert.deepEqual(
    plan.steps.map((s) => s.command),
    [
      'npm run --silent build',
      'npm run --silent lint',
      'npm run --silent typecheck',
      'npm test --silent'
    ]
  );
  assert.match(plan.setup, /npm ci/);
});

test('node: pnpm lockfile switches the package manager', () => {
  const plan = detect({
    'package.json': JSON.stringify({ scripts: { test: 'vitest' } }),
    'pnpm-lock.yaml': ''
  });
  assert.deepEqual(
    plan.steps.map((s) => s.command),
    ['pnpm test']
  );
  assert.match(plan.setup, /pnpm install --frozen-lockfile/);
});

test('no detectable tests: not ok, with a reason, for every stack', () => {
  assert.equal(detect({ 'package.json': '{"scripts":{"build":"tsc"}}' }).ok, false);
  const placeholder = detect({
    'package.json': JSON.stringify({
      scripts: { test: 'echo "Error: no test specified" && exit 1' }
    })
  });
  assert.equal(placeholder.ok, false);
  assert.match(placeholder.reason, /placeholder/);
  assert.equal(detect({ 'pyproject.toml': '', 'src/app.py': '' }).ok, false);
  assert.equal(detect({ 'go.mod': '', 'main.go': '' }).ok, false);
  assert.equal(detect({ 'Cargo.toml': '', 'src/main.rs': '' }).ok, false);
  const none = detect({ 'README.md': '' });
  assert.equal(none.ok, false);
  assert.equal(none.stack, 'unknown');
});

test('python, go, rust and make plans', () => {
  const py = detect({
    'pyproject.toml': '[tool.ruff]\n[tool.mypy]\n',
    'tests/test_app.py': ''
  });
  assert.deepEqual(
    py.steps.map((s) => s.command),
    ['ruff check .', 'mypy .', 'python -m pytest']
  );
  assert.deepEqual(
    detect({ 'go.mod': '', 'x_test.go': '' }).steps.map((s) => s.label),
    ['build', 'vet', 'test']
  );
  assert.equal(detect({ 'Cargo.toml': '', 'tests/it.rs': '' }).stack, 'rust');
  assert.equal(detect({ Makefile: 'build:\n\ttrue\ntest:\n\ttrue\n' }).stack, 'make');
});

test('a node repo without tests falls through to a Makefile test target', () => {
  const plan = detect({ 'package.json': '{}', Makefile: 'test:\n\tpytest\n' });
  assert.equal(plan.stack, 'make');
});

test('rendered scripts/verify is valid bash and fails on the first failing step', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-lv-'));
  try {
    const script = renderVerifyScript({
      stack: 'make',
      steps: [
        { label: 'one', command: 'true' },
        { label: 'two', command: 'false' },
        { label: 'three', command: 'echo SHOULD-NOT-RUN' }
      ]
    });
    fs.mkdirSync(path.join(tmp, 'scripts'));
    fs.writeFileSync(path.join(tmp, VERIFY_SCRIPT_PATH), script, { mode: 0o755 });
    const r = spawnSync(path.join(tmp, VERIFY_SCRIPT_PATH), { encoding: 'utf8' });
    assert.notEqual(r.status, 0);
    assert.match(r.stdout, /== two/);
    assert.doesNotMatch(r.stdout, /SHOULD-NOT-RUN|VERIFY-PASS/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

/** Run the rendered hook in a git repo with `stdin` as git would feed it. */
function runHook(dir, stdin) {
  return spawnSync('bash', [path.join(dir, PRE_PUSH_HOOK_PATH)], {
    cwd: dir,
    input: stdin,
    encoding: 'utf8'
  });
}

test('pre-push hook: refuses main and the working branch, runs scripts/verify otherwise', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-hook-'));
  try {
    execFileSync('git', ['init', '-q', tmp]);
    fs.mkdirSync(path.join(tmp, '.githooks'));
    fs.writeFileSync(path.join(tmp, PRE_PUSH_HOOK_PATH), renderPrePushHook('development'), {
      mode: 0o755
    });
    const sha = 'a'.repeat(40);
    const zero = '0'.repeat(40);
    for (const b of ['main', 'development']) {
      const r = runHook(tmp, `refs/heads/x ${sha} refs/heads/${b} ${zero}\n`);
      assert.equal(r.status, 1, b);
      assert.match(r.stderr, new RegExp(`direct push to ${b} refused`));
    }
    // A feature branch with no scripts/verify yet: only the guard ran.
    const noVerify = runHook(tmp, `refs/heads/f ${sha} refs/heads/f ${zero}\n`);
    assert.equal(noVerify.status, 0);
    assert.match(noVerify.stderr, /only the branch guard ran/);
    // With a failing scripts/verify the push is blocked.
    fs.mkdirSync(path.join(tmp, 'scripts'));
    fs.writeFileSync(path.join(tmp, VERIFY_SCRIPT_PATH), '#!/bin/sh\necho RAN; exit 3\n', {
      mode: 0o755
    });
    const failing = runHook(tmp, `refs/heads/f ${sha} refs/heads/f ${zero}\n`);
    assert.equal(failing.status, 3);
    assert.match(failing.stdout, /RAN/);
    // A branch deletion verifies nothing.
    const del = runHook(tmp, `(delete) ${zero} refs/heads/f ${sha}\n`);
    assert.equal(del.status, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('scaffoldLocalVerify never overwrites, only adds the executable bit', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-scaffold-'));
  try {
    fs.writeFileSync(path.join(tmp, 'package.json'), '{"scripts":{"test":"node --test"}}');
    fs.mkdirSync(path.join(tmp, 'scripts'));
    fs.writeFileSync(path.join(tmp, VERIFY_SCRIPT_PATH), '#!/bin/sh\nmine\n', { mode: 0o644 });
    const r = scaffoldLocalVerify(tmp);
    assert.deepEqual(r.created, [PRE_PUSH_HOOK_PATH, GATE_SUMMARY_PATH]);
    assert.deepEqual(r.chmod, [VERIFY_SCRIPT_PATH]);
    assert.equal(fs.readFileSync(path.join(tmp, VERIFY_SCRIPT_PATH), 'utf8'), '#!/bin/sh\nmine\n');
    assert.ok(fs.statSync(path.join(tmp, PRE_PUSH_HOOK_PATH)).mode & 0o100);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('scaffoldLocalVerify with no tests: hook only, plus a no-tests finding', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-scaffold-'));
  try {
    fs.writeFileSync(path.join(tmp, 'package.json'), '{"scripts":{"build":"tsc"}}');
    const r = scaffoldLocalVerify(tmp);
    assert.deepEqual(r.created, [PRE_PUSH_HOOK_PATH]);
    assert.equal(fs.existsSync(path.join(tmp, VERIFY_SCRIPT_PATH)), false);
    // No gate to run, so no gate block either.
    assert.equal(fs.existsSync(path.join(tmp, GATE_SUMMARY_PATH)), false);
    assert.equal(r.findings.length, 1);
    assert.equal(r.findings[0].actual, 'missing; no detectable tests');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('gate-summary: valid bash that prints the gate block for the working branch', () => {
  const text = renderGateSummary('development');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-gs-'));
  try {
    const file = path.join(tmp, 'gate-summary');
    fs.writeFileSync(file, text);
    assert.equal(spawnSync('bash', ['-n', file]).status, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  assert.match(text, /git fetch --quiet origin development/);
  assert.match(
    text,
    /base=\$\(git rev-parse origin\/development\) && head=\$\(git rev-parse HEAD\)/
  );
  assert.match(text, /merge-base --is-ancestor "\$base" "\$head"/);
  assert.match(text, /<!-- pantheon-gate -->/);
  // PANT-4005: the block names the commits read before the tests, never fresh ones.
  assert.match(text, /\$word base=\$base head=\$head/);
  assert.doesNotMatch(text, /\$word base=\$\(/);
  assert.match(text, /\| verify \| \$result \|/);
});

const GIT_ID = ['-c', 'user.name=Vulcan test', '-c', 'user.email=vulcan-test@dostal.tech'];

/**
 * A bare remote with `dev`, a working clone on a feature branch that has
 * scripts/gate-summary and a scripts/verify that does what $GS_ACTION says
 * while "the tests run", and a second clone that can move dev.
 */
function gateRepo() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-gs-run-'));
  const bare = path.join(tmp, 'remote.git');
  const work = path.join(tmp, 'work');
  const other = path.join(tmp, 'other');
  const git = (cwd, ...args) =>
    execFileSync('git', ['-C', cwd, ...GIT_ID, ...args])
      .toString()
      .trim();
  execFileSync('git', ['init', '--bare', '-q', '-b', 'dev', bare]);
  execFileSync('git', ['clone', '-q', bare, work], { stdio: 'ignore' });
  fs.mkdirSync(path.join(work, 'scripts'));
  fs.writeFileSync(path.join(work, GATE_SUMMARY_PATH), renderGateSummary('dev'), { mode: 0o755 });
  fs.writeFileSync(
    path.join(work, VERIFY_SCRIPT_PATH),
    `#!/usr/bin/env bash
set -eu
cd "$(dirname "\${BASH_SOURCE[0]}")/.."
id=(-c "user.name=Vulcan test" -c "user.email=vulcan-test@dostal.tech")
case "\${GS_ACTION:-pass}" in
  pass) ;;
  fail) exit 1 ;;
  commit) echo x >> later.txt; git add later.txt; git "\${id[@]}" commit -qm later ;;
  leftover) echo x > leftover.txt ;;
  devmove)
    git -C "$GS_OTHER" pull -q
    echo y >> "$GS_OTHER/dev.txt"; git -C "$GS_OTHER" add dev.txt
    git -C "$GS_OTHER" "\${id[@]}" commit -qm dev; git -C "$GS_OTHER" push -q origin dev
    git fetch -q origin ;;
esac
`,
    { mode: 0o755 }
  );
  git(work, 'add', '.');
  git(work, 'commit', '-qm', 'seed');
  git(work, 'push', '-q', 'origin', 'dev');
  git(work, 'checkout', '-q', '-b', 'feature');
  fs.writeFileSync(path.join(work, 'feature.txt'), 'f\n');
  git(work, 'add', '.');
  git(work, 'commit', '-qm', 'feature');
  execFileSync('git', ['clone', '-q', '-b', 'dev', bare, other], { stdio: 'ignore' });
  const runGate = (action) =>
    spawnSync('bash', [path.join(work, GATE_SUMMARY_PATH)], {
      cwd: work,
      env: { ...process.env, GS_ACTION: action, GS_OTHER: other },
      encoding: 'utf8'
    });
  return { tmp, work, git, runGate };
}

test('gate-summary run: pass and fail name the tested commits (PANT-4005)', () => {
  const r = gateRepo();
  try {
    const base = r.git(r.work, 'rev-parse', 'origin/dev');
    const head = r.git(r.work, 'rev-parse', 'HEAD');
    const pass = r.runGate('pass');
    assert.equal(pass.status, 0, pass.stderr);
    assert.match(pass.stdout, new RegExp(`GATE-PASS base=${base} head=${head}\\n`));
    assert.match(pass.stdout, /\| verify \| pass \|/);
    const fail = r.runGate('fail');
    assert.equal(fail.status, 1);
    assert.match(fail.stdout, new RegExp(`GATE-FAIL base=${base} head=${head}\\n`));
  } finally {
    fs.rmSync(r.tmp, { recursive: true, force: true });
  }
});

test('gate-summary run: a commit during the tests prints no block (PANT-4005)', () => {
  const r = gateRepo();
  try {
    const out = r.runGate('commit');
    assert.equal(out.status, 1);
    assert.doesNotMatch(out.stdout, /GATE-/);
    assert.match(out.stderr, /the checkout changed while the tests ran/);
  } finally {
    fs.rmSync(r.tmp, { recursive: true, force: true });
  }
});

test('gate-summary run: a file left behind by the tests prints no block (PANT-4005)', () => {
  const r = gateRepo();
  try {
    const out = r.runGate('leftover');
    assert.equal(out.status, 1);
    assert.doesNotMatch(out.stdout, /GATE-/);
    assert.match(out.stderr, /the checkout changed while the tests ran/);
  } finally {
    fs.rmSync(r.tmp, { recursive: true, force: true });
  }
});

test('gate-summary run: dev moving during the tests keeps the tested base (PANT-4005)', () => {
  const r = gateRepo();
  try {
    const base = r.git(r.work, 'rev-parse', 'origin/dev');
    const head = r.git(r.work, 'rev-parse', 'HEAD');
    const out = r.runGate('devmove');
    assert.equal(out.status, 0, out.stderr);
    const moved = r.git(r.work, 'rev-parse', 'origin/dev');
    assert.notEqual(moved, base, 'the test should have moved origin/dev');
    // The block names the base that was tested, so the gate sees it as stale.
    assert.match(out.stdout, new RegExp(`GATE-PASS base=${base} head=${head}\\n`));
    assert.doesNotMatch(out.stdout, new RegExp(moved));
  } finally {
    fs.rmSync(r.tmp, { recursive: true, force: true });
  }
});

test('gate-summary run: the old script names commits it never tested (PANT-4005 regression)', () => {
  const r = gateRepo();
  try {
    fs.writeFileSync(path.join(r.work, GATE_SUMMARY_PATH), renderLegacyGateSummary('dev'));
    r.git(r.work, 'commit', '-qam', 'old gate-summary');
    const base = r.git(r.work, 'rev-parse', 'origin/dev');
    const out = r.runGate('devmove');
    assert.equal(out.status, 0, out.stderr);
    assert.doesNotMatch(out.stdout, new RegExp(`base=${base}`));
  } finally {
    fs.rmSync(r.tmp, { recursive: true, force: true });
  }
});

test('scaffoldLocalVerify replaces only an unedited old gate-summary (PANT-4005)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-gs-up-'));
  try {
    fs.mkdirSync(path.join(tmp, 'scripts'));
    fs.writeFileSync(path.join(tmp, VERIFY_SCRIPT_PATH), '#!/bin/sh\n', { mode: 0o755 });
    const gs = path.join(tmp, GATE_SUMMARY_PATH);
    fs.writeFileSync(gs, renderLegacyGateSummary('development'), { mode: 0o644 });
    const r = scaffoldLocalVerify(tmp, { workingBranch: 'development' });
    assert.deepEqual(r.replaced, [GATE_SUMMARY_PATH]);
    assert.equal(r.created.includes(GATE_SUMMARY_PATH), false);
    assert.equal(fs.readFileSync(gs, 'utf8'), renderGateSummary('development'));
    assert.notEqual(fs.statSync(gs).mode & 0o111, 0);
    // Second run: already current, nothing to replace.
    assert.deepEqual(scaffoldLocalVerify(tmp, { workingBranch: 'development' }).replaced, []);

    const edited = renderLegacyGateSummary('development') + '# local tweak\n';
    fs.writeFileSync(gs, edited);
    assert.deepEqual(scaffoldLocalVerify(tmp, { workingBranch: 'development' }).replaced, []);
    assert.equal(fs.readFileSync(gs, 'utf8'), edited);
    // The old text for another working branch is not this repo's scaffold either.
    assert.equal(isLegacyGateSummary(renderLegacyGateSummary('dev'), 'development'), false);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('plain settings upgrade both legacy markers and keep the new gate neutral', () => {
  const settings = loadSettings({
    env: { VULCAN_SETTINGS_SET: 'plain' },
    home: '/nonexistent-vulcan-home'
  });
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-gs-plain-'));
  try {
    fs.mkdirSync(path.join(tmp, 'scripts'));
    fs.writeFileSync(path.join(tmp, VERIFY_SCRIPT_PATH), '#!/bin/sh\n');
    const gs = path.join(tmp, GATE_SUMMARY_PATH);
    for (const marker of ['pantheon-gate', 'verify-gate']) {
      fs.writeFileSync(gs, renderLegacyGateSummary().replaceAll('pantheon-gate', marker));
      assert.deepEqual(scaffoldLocalVerify(tmp, { settings }).replaced, [GATE_SUMMARY_PATH]);
      const script = fs.readFileSync(gs, 'utf8');
      assert.match(script, /<!-- verify-gate -->/);
      assert.match(script, /<!-- \/verify-gate -->/);
      assert.doesNotMatch(script, /pantheon/i);
      assert.match(script, /head=\$\(git rev-parse HEAD\).*if scripts\/verify/s);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('auditLocalVerify reports the old gate-summary as outdated (PANT-4005)', () => {
  const findingsFor = (text) => {
    const run = (cmd, args) => {
      const joined = args.join(' ');
      if (joined.includes('git/trees/')) {
        return {
          code: 0,
          stdout: [VERIFY_SCRIPT_PATH, PRE_PUSH_HOOK_PATH, GATE_SUMMARY_PATH]
            .map((p) => `100755 ${p}`)
            .join('\n'),
          stderr: ''
        };
      }
      if (joined.includes(`contents/${GATE_SUMMARY_PATH}`)) {
        return { code: 0, stdout: Buffer.from(text).toString('base64'), stderr: '' };
      }
      if (joined.includes('/protection')) return { code: 0, stdout: 'u\n', stderr: '' };
      return { code: 1, stdout: '', stderr: `unexpected: ${cmd} ${joined}` };
    };
    return auditLocalVerify(run, { slug: 'a/b', ref: 'dev' });
  };
  const old = findingsFor(renderLegacyGateSummary('dev'));
  assert.deepEqual(
    old.map((f) => [f.check, f.actual]),
    [['gate-summary', 'outdated']]
  );
  assert.match(old[0].detail, /vulcan nurse/);
  assert.deepEqual(findingsFor(renderGateSummary('dev')), []);
  // An edited copy with the same flaw is reported for a hand port, not for nurse.
  const edited = findingsFor(
    renderLegacyGateSummary('dev').replace('# Scaffolded by Vulcan.\n', '')
  );
  assert.deepEqual(
    edited.map((f) => [f.check, f.actual]),
    [['gate-summary-edited', 'reads them after']]
  );
  assert.deepEqual(findingsFor('#!/bin/sh\necho custom\n'), []);
});

test('probeBranchProtection reads GitHub errors', () => {
  const answer =
    (stderr, code = 1) =>
    () => ({ code, stdout: code ? '' : 'u\n', stderr });
  assert.equal(probeBranchProtection(answer('', 0), 'a/b', 'dev').state, 'protected');
  assert.equal(
    probeBranchProtection(answer('gh: Branch not protected (HTTP 404)'), 'a/b', 'dev').state,
    'unprotected'
  );
  assert.equal(
    probeBranchProtection(answer('gh: Branch not found (HTTP 404)'), 'a/b', 'dev').state,
    'no-branch'
  );
  assert.equal(
    probeBranchProtection(
      answer(
        'gh: Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)'
      ),
      'a/b',
      'dev'
    ).state,
    'not-enforceable'
  );
  assert.equal(probeBranchProtection(answer('boom'), 'a/b', 'dev').state, 'error');
});

/** A bare remote with a node repo on dev, and a run() that fakes gh. */
function remoteRepo({ openPr = () => null, files = {} } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-lv-wire-'));
  const bare = path.join(tmp, 'remote.git');
  const seed = path.join(tmp, 'seed');
  execFileSync('git', ['init', '--bare', '-q', '-b', 'dev', bare]);
  execFileSync('git', ['clone', '-q', bare, seed], { stdio: 'ignore' });
  fs.writeFileSync(path.join(seed, 'package.json'), '{"scripts":{"test":"node --test"}}\n');
  fs.writeFileSync(path.join(seed, 'hive.config.yaml'), 'task_tracking:\n  adapter: multica\n');
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(seed, rel)), { recursive: true });
    fs.writeFileSync(path.join(seed, rel), text, { mode: 0o755 });
  }
  execFileSync('git', ['-C', seed, 'add', '.']);
  execFileSync('git', [
    '-C',
    seed,
    '-c',
    'user.name=T',
    '-c',
    'user.email=t@dostal.tech',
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
      return { code: 0, stdout: 'https://github.com/acme/demo/pull/7\n', stderr: '' };
    }
    if (cmd === 'git' && args.includes('commit')) {
      return realRun('git', ['-c', 'user.name=Vulcan', '-c', 'user.email=v@dostal.tech', ...args]);
    }
    return realRun(cmd, args);
  };
  const show = (file) =>
    execFileSync('git', ['--git-dir', bare, 'show', `${WAYS_OF_WORKING_BRANCH}:${file}`], {
      encoding: 'utf8'
    });
  const mode = (file) =>
    execFileSync('git', ['--git-dir', bare, 'ls-tree', WAYS_OF_WORKING_BRANCH, file], {
      encoding: 'utf8'
    }).split(' ')[0];
  return { tmp, bare, seed, run, prCreates, show, mode };
}

test('wireWaysOfWorking --localVerify: one PR with an executable scripts/verify and hook', () => {
  const r = remoteRepo();
  try {
    const res = wireWaysOfWorking(r.run, {
      slug: 'acme/demo',
      url: r.bare,
      repo: 'demo',
      baseBranch: 'dev',
      localVerify: true
    });
    assert.equal(res.ok, true, res.detail);
    assert.ok(res.files.includes(VERIFY_SCRIPT_PATH));
    assert.ok(res.files.includes(PRE_PUSH_HOOK_PATH));
    assert.equal(r.mode(VERIFY_SCRIPT_PATH), '100755');
    assert.equal(r.mode(PRE_PUSH_HOOK_PATH), '100755');
    assert.match(r.show(VERIFY_SCRIPT_PATH), /npm test --silent/);
    assert.match(r.show(PRE_PUSH_HOOK_PATH), /refs\/heads\/main \| refs\/heads\/dev/);
    assert.equal(r.prCreates.length, 1);
    const body = r.prCreates[0][r.prCreates[0].indexOf('--body') + 1];
    assert.match(body, /git config core\.hooksPath \.githooks/);
  } finally {
    fs.rmSync(r.tmp, { recursive: true, force: true });
  }
});

test('wireWaysOfWorking --localVerify: replaces the old gate-summary and says why (PANT-4005)', () => {
  const r = remoteRepo({
    files: {
      [VERIFY_SCRIPT_PATH]: '#!/bin/sh\nnpm test\n',
      [PRE_PUSH_HOOK_PATH]: renderPrePushHook('dev'),
      [GATE_SUMMARY_PATH]: renderLegacyGateSummary('dev')
    }
  });
  try {
    const res = wireWaysOfWorking(r.run, {
      slug: 'acme/demo',
      url: r.bare,
      repo: 'demo',
      baseBranch: 'dev',
      localVerify: true
    });
    assert.equal(res.ok, true, res.detail);
    assert.ok(res.files.includes(GATE_SUMMARY_PATH));
    assert.deepEqual(res.localVerify.replaced, [GATE_SUMMARY_PATH]);
    assert.equal(r.show(GATE_SUMMARY_PATH), renderGateSummary('dev'));
    assert.equal(r.mode(GATE_SUMMARY_PATH), '100755');
    const body = r.prCreates[0][r.prCreates[0].indexOf('--body') + 1];
    assert.match(body, /Replaces `scripts\/gate-summary`.*PANT-4005/);
  } finally {
    fs.rmSync(r.tmp, { recursive: true, force: true });
  }
});

test('wireWaysOfWorking --localVerify: an open PR gets what it lacks, never a second PR', () => {
  let pr = null;
  const r = remoteRepo({ openPr: () => pr });
  try {
    // An older ways-of-working PR without local verification is open.
    wireWaysOfWorking(r.run, { slug: 'acme/demo', url: r.bare, repo: 'demo', baseBranch: 'dev' });
    pr = { url: 'https://github.com/acme/demo/pull/7', number: 7 };
    assert.throws(() => r.show(VERIFY_SCRIPT_PATH));

    const res = wireWaysOfWorking(r.run, {
      slug: 'acme/demo',
      url: r.bare,
      repo: 'demo',
      baseBranch: 'dev',
      localVerify: true
    });
    assert.equal(res.ok, true, res.detail);
    assert.equal(res.updated, true);
    assert.equal(res.prUrl, pr.url);
    assert.deepEqual(res.files, [VERIFY_SCRIPT_PATH, PRE_PUSH_HOOK_PATH, GATE_SUMMARY_PATH]);
    assert.equal(r.mode(GATE_SUMMARY_PATH), '100755');
    assert.equal(r.mode(VERIFY_SCRIPT_PATH), '100755');

    // Re-run: nothing left to add.
    const again = wireWaysOfWorking(r.run, {
      slug: 'acme/demo',
      url: r.bare,
      repo: 'demo',
      baseBranch: 'dev',
      localVerify: true
    });
    assert.equal(again.ok, true, again.detail);
    assert.equal(again.wired, false);
    assert.equal(again.adopted, true);
    assert.equal(r.prCreates.length, 1);
  } finally {
    fs.rmSync(r.tmp, { recursive: true, force: true });
  }
});

// PANT-4649: git exports GIT_DIR to hooks when the push comes from a linked worktree. A test suite that made
// its own repos then committed into the real one and rewrote its config.
test('pre-push hook: a push from a linked worktree does not let the suite write into the pushing repo', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-hook-worktree-')));
  try {
    const env = { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_SYSTEM: os.devNull };
    for (const k of Object.keys(env)) if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|PREFIX|COMMON_DIR)$/.test(k)) delete env[k];
    const git = (cwd, ...args) => execFileSync('git', args, { cwd, env, encoding: 'utf8', stdio: 'pipe' }).trim();
    const main = path.join(root, 'main');
    const linked = path.join(root, 'linked');
    git(root, 'init', '-q', '--bare', 'origin.git');
    git(root, 'init', '-q', '-b', 'dev', 'main');
    git(main, 'config', 'user.email', 'owner@example.com');
    git(main, 'config', 'user.name', 'Owner');
    git(main, 'config', 'core.hooksPath', '.githooks');
    git(main, 'remote', 'add', 'origin', path.join(root, 'origin.git'));
    fs.mkdirSync(path.join(main, '.githooks'));
    fs.mkdirSync(path.join(main, 'scripts'));
    fs.writeFileSync(path.join(main, PRE_PUSH_HOOK_PATH), renderPrePushHook('dev'), { mode: 0o755 });
    // A suite like any that tests git code: it makes a scratch repo, configures it and commits.
    fs.writeFileSync(
      path.join(main, VERIFY_SCRIPT_PATH),
      `#!/usr/bin/env bash\nset -e\nmkdir "${root}/scratch"\ncd "${root}/scratch"\ngit init -q .\ngit config user.email fixture@example.com\ngit config user.name Fixture\ngit commit -q --allow-empty -m fixture\n`,
      { mode: 0o755 }
    );
    git(main, 'add', '-A');
    git(main, 'commit', '-qm', 'seed');
    git(main, 'worktree', 'add', '-q', '-b', 'topic', linked);
    const before = git(linked, 'rev-parse', 'HEAD');
    git(linked, 'push', '-q', 'origin', 'topic');
    assert.equal(git(linked, 'rev-parse', 'HEAD'), before);
    assert.equal(git(main, 'config', 'user.email'), 'owner@example.com');
    assert.equal(git(path.join(root, 'scratch'), 'log', '-1', '--format=%s'), 'fixture');
    assert.equal(git(root, '--git-dir=origin.git', 'rev-parse', 'topic'), before);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
