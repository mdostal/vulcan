import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { codeLines, formatLookalikes, isScriptPath, planLookalikes } from '../lib/lookalikes.mjs';

const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'bin', 'vulcan.mjs');

const TRIM = `#!/usr/bin/env bash
# Trim silence from every clip.
set -euo pipefail
input="$1"
output="$2"
mkdir -p "$output"
for clip in "$input"/*.wav; do
  name="$(basename "$clip" .wav)"
  ffmpeg -y -i "$clip" -af silenceremove=1:0:-50dB "$output/$name.wav"
  ffprobe -v error -show_entries format=duration "$output/$name.wav"
  echo "trimmed $name"
done
`;
const OTHER = `import json
import sys
rows = json.load(open(sys.argv[1]))
total = 0
for row in rows:
    if row.get("state") == "open":
        total += row["amount"]
    elif row.get("state") == "late":
        total += row["amount"] * 2
print(total)
`;

function sandbox(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-lookalikes-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const write = (rel, text) => {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, text);
  };
  const repo = (dir, slug, files) => {
    for (const [rel, text] of Object.entries(files)) write(`${dir}/${rel}`, text);
    const git = (...a) => execFileSync('git', ['-C', path.join(root, dir), ...a]);
    git('init', '-q');
    git('remote', 'add', 'origin', `https://github.com/${slug}.git`);
    git('add', '-A');
  };
  return {
    root,
    write,
    repo,
    codeRoot: path.join(root, 'code'),
    scratchRoot: path.join(root, 'scratch')
  };
}

test('groups copies and lightly changed copies across repos, most places first', (t) => {
  const s = sandbox(t);
  s.repo('code/a', 'me/a', { 'scripts/trim.sh': TRIM, 'scripts/sum.py': OTHER });
  s.repo('code/b', 'me/b', { 'tools/trim-audio.sh': TRIM.replace('-50dB', '-45dB') });
  s.repo('code/c', 'me/c', { 'bin/trim': `${TRIM}\n# a note\n`, 'scripts/sum.py': OTHER });
  const plan = planLookalikes(s);
  assert.deepEqual(plan.repos, ['me/a', 'me/b', 'me/c']);
  assert.equal(plan.groups.length, 2);
  assert.deepEqual(plan.groups[0].members, [
    'me/a:scripts/trim.sh',
    'me/b:tools/trim-audio.sh',
    'me/c:bin/trim'
  ]);
  assert.equal(plan.groups[0].variants, 2);
  assert.equal(plan.groups[1].name, 'sum.py');
});

test('two checkouts of one repo are one place', (t) => {
  const s = sandbox(t);
  s.repo('code/a', 'me/a', { 'scripts/trim.sh': TRIM });
  s.repo('scratch/ws/task/a', 'me/a', { 'scripts/trim.sh': TRIM });
  assert.deepEqual(planLookalikes(s).groups, []);
});

test('files copied together are one finding', (t) => {
  const s = sandbox(t);
  const kit = { 'docs/run/tools/trim.sh': TRIM, 'docs/run/tools/sum.py': OTHER };
  s.repo('code/a', 'me/a', kit);
  s.repo('code/b', 'me/b', kit);
  const plan = planLookalikes(s);
  assert.equal(plan.groups_total, 1);
  assert.equal(plan.groups[0].files, 2);
  assert.equal(plan.groups[0].copies, 2);
  assert.equal(plan.groups[0].members.length, 4);
  assert.match(
    formatLookalikes(plan),
    /1\. 2 files copied together \(sum\.py, trim\.sh\): 2 copies/
  );
});

test('--exclude leaves a repo out and says so', (t) => {
  const s = sandbox(t);
  s.repo('code/a', 'me/a', { 'scripts/trim.sh': TRIM });
  s.repo('code/b', 'me/mirror', { 'scripts/trim.sh': TRIM });
  const plan = planLookalikes({ ...s, exclude: ['me/mirror'] });
  assert.deepEqual(plan.groups, []);
  assert.match(formatLookalikes(plan), /left out on request: me\/mirror/);
});

test('scratch counts loose files and untracked files of a checkout', (t) => {
  const s = sandbox(t);
  s.repo('scratch/ws/one/app', 'me/app', { 'README.md': 'x' });
  s.write('scratch/ws/one/app/trim.sh', TRIM);
  s.write('scratch/ws/two/workdir/t.sh', TRIM);
  assert.deepEqual(planLookalikes(s).groups[0].members, [
    'scratch:ws/one:app/trim.sh',
    'scratch:ws/two:workdir/t.sh'
  ]);
  assert.equal(planLookalikes({ codeRoot: s.codeRoot }).groups.length, 0);
});

test('names the tool-set copy, and leaves out the files Vulcan writes', (t) => {
  const s = sandbox(t);
  s.repo('code/a', 'me/a', { 'scripts/trim.sh': TRIM, 'scripts/verify': TRIM });
  s.repo('code/tools', 'me/dostal-tools', { 'tools/trim.sh': TRIM, 'scripts/verify': TRIM });
  const plan = planLookalikes(s);
  assert.equal(plan.skipped.vulcan_files, 2);
  assert.deepEqual(plan.groups[0].in_tool_set, ['me/dostal-tools:tools/trim.sh']);
  assert.match(formatLookalikes(plan), /already in the tool set: me\/dostal-tools:tools\/trim\.sh/);
});

test('a private tools repo counts only when the setting names it', (t) => {
  const s = sandbox(t);
  s.repo('code/a', 'me/a', { 'scripts/trim.sh': TRIM });
  s.repo('code/priv', 'me/private-tools', { 'tools/trim.sh': TRIM });
  const off = planLookalikes(s);
  assert.deepEqual(off.groups[0].in_tool_set, []);
  const prev = process.env.VULCAN_PRIVATE_TOOLS_REPO;
  process.env.VULCAN_PRIVATE_TOOLS_REPO = 'private-tools';
  try {
    const on = planLookalikes(s);
    assert.deepEqual(on.groups[0].in_tool_set, ['me/private-tools:tools/trim.sh']);
  } finally {
    if (prev === undefined) delete process.env.VULCAN_PRIVATE_TOOLS_REPO;
    else process.env.VULCAN_PRIVATE_TOOLS_REPO = prev;
  }
});

test('a checkout git cannot list is named, not dropped', (t) => {
  const s = sandbox(t);
  s.write('code/broken/.git', 'gitdir: /nowhere\n');
  assert.match(formatLookalikes(planLookalikes(s)), /NOT READ: broken/);
});

test('isScriptPath and codeLines', () => {
  for (const p of ['scripts/a.sh', 'pkg/tools/b.py', 'bin/run']) assert.ok(isScriptPath(p), p);
  for (const p of [
    'src/a.ts',
    'scripts/a.test.mjs',
    'tools/node_modules/x/y.js',
    'tools/vite.config.ts',
    'tests/bin/x.sh'
  ]) {
    assert.ok(!isScriptPath(p), p);
  }
  assert.ok(isScriptPath('app/t.py', { loose: true }));
  assert.deepEqual(codeLines('#!/bin/sh\n\n# note\necho   hi  \n'), ['echo hi']);
});

test('CLI: --json, --top and a bad count', (t) => {
  const s = sandbox(t);
  s.repo('code/a', 'me/a', { 'scripts/trim.sh': TRIM, 'scripts/sum.py': OTHER });
  s.repo('code/b', 'me/b', { 'scripts/trim.sh': TRIM, 'tools/sum.py': OTHER });
  const cli = (...a) =>
    spawnSync(process.execPath, [CLI, 'lookalikes', '--code-root', s.codeRoot, ...a], {
      encoding: 'utf8',
      env: { ...process.env, VULCAN_SCRATCH_ROOT: '' }
    });
  const r = cli('--json', '--top', '1');
  assert.equal(r.status, 0, r.stderr);
  const plan = JSON.parse(r.stdout);
  assert.equal(plan.groups.length, 1);
  assert.equal(plan.groups_total, 2);
  assert.match(cli('--top', '1').stdout, /1 more groups; --top N shows them/);
  assert.equal(JSON.parse(cli('--json', '--exclude', 'me/x,me/b').stdout).groups_total, 0);
  assert.notEqual(cli('--top', '0').status, 0);
});
