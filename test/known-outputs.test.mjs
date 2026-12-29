// vs-05: the known Vulcan outputs list and the render log.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  KNOWN_OUTPUTS_PATH,
  classifyRuleFile,
  extractPointerLiteral,
  historyFromGit,
  isShallow,
  knownHashes,
  loadKnownOutputs,
  readRenderLog,
  recordRender,
  renderedLogPath,
  sha256
} from '../lib/known-outputs.mjs';
import { buildKnownOutputs, shippedRenders } from '../scripts/known-outputs.mjs';
import { claudeMdPointer, renderRules } from '../lib/rule-file.mjs';
import { shippedSettings } from '../lib/settings.mjs';

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-known-'));

let shallow = true;
try {
  shallow = isShallow();
} catch {
  shallow = true; // not a git checkout (e.g. an npm tarball): nothing to recompute
}

test(
  'templates/known-outputs.json matches the hashes recomputed from the template git history',
  {
    skip: shallow && 'shallow clone or no git history: run `git fetch --unshallow`'
  },
  () => {
    const fromGit = historyFromGit();
    const known = loadKnownOutputs();
    assert.deepEqual(known.rule_file, fromGit.rule_file);
    assert.deepEqual(known.pointer, fromGit.pointer);
    assert.ok(known.rule_file.length >= 1 && known.pointer.length >= 1);
    // The whole file is what the builder writes today (no hand edits).
    const onDisk = JSON.parse(fs.readFileSync(KNOWN_OUTPUTS_PATH, 'utf8'));
    assert.deepEqual(buildKnownOutputs(onDisk), onDisk);
  }
);

test('known-outputs lists every shipped set render and pointer', () => {
  const known = loadKnownOutputs();
  const shipped = shippedRenders();
  const has = (list, hash) => list.some((e) => e.sha256 === hash);
  for (const r of shipped.rule_file) assert.ok(has(known.shipped.rule_file, r.sha256), r.set);
  for (const r of shipped.pointer) assert.ok(has(known.shipped.pointer, r.sha256), r.set);
  for (const set of ['ours', 'plain']) {
    const s = shippedSettings(set);
    assert.ok(
      knownHashes('rule_file', { logFile: '/nonexistent' }).has(sha256(renderRules(s))),
      set
    );
    assert.ok(
      knownHashes('pointer', { logFile: '/nonexistent' }).has(sha256(claudeMdPointer(s))),
      set
    );
  }
});

test('extractPointerLiteral unescapes the single-quoted constant', () => {
  const src =
    "x\nexport const CLAUDE_MD_POINTER =\n  '\\n## Ways\\n\\nSee `a.md` (don\\'t).\\n';\n";
  assert.equal(extractPointerLiteral(src), "\n## Ways\n\nSee `a.md` (don't).\n");
  assert.equal(extractPointerLiteral('no constant here'), null);
});

test('classifyRuleFile: missing, current, drifted (known past output), repo_owned', () => {
  const current = '# today\n';
  const old = '# an old Vulcan render\n';
  const known = new Set([sha256(old)]);
  assert.equal(classifyRuleFile(null, current, { known }), 'missing');
  assert.equal(classifyRuleFile(current, current, { known }), 'current');
  assert.equal(classifyRuleFile(old, current, { known }), 'drifted');
  assert.equal(classifyRuleFile('# our own rules\n', current, { known }), 'repo_owned');
  // A single changed byte of a past output is a hand edit.
  assert.equal(classifyRuleFile(`${old} `, current, { known }), 'repo_owned');
});

test('recordRender appends each render once to $VULCAN_HOME/rendered.jsonl', () => {
  const home = tmpDir();
  try {
    const env = { VULCAN_HOME: home };
    const file = renderedLogPath({ env });
    assert.equal(file, path.join(home, 'rendered.jsonl'));
    const now = () => new Date('2026-12-29T00:00:00Z');
    const a = recordRender('# render A\n', { env, rulePath: '.claude/rules/x.md', now });
    assert.equal(a.appended, true);
    assert.equal(recordRender('# render A\n', { env, now }).appended, false);
    assert.equal(recordRender('# render A\n', { env, kind: 'pointer', now }).appended, true);
    assert.equal(recordRender('# render B\n', { env, now }).appended, true);
    const rows = readRenderLog(file);
    assert.deepEqual(rows[0], {
      at: '2026-12-29T00:00:00.000Z',
      kind: 'rule_file',
      sha256: sha256('# render A\n'),
      path: '.claude/rules/x.md'
    });
    assert.equal(rows.length, 3);
    assert.equal(
      rows.filter((r) => r.sha256 === sha256('# render A\n') && r.kind === 'rule_file').length,
      1
    );
    // A logged render is known from then on.
    assert.ok(knownHashes('rule_file', { env }).has(sha256('# render B\n')));
    assert.ok(!knownHashes('pointer', { env }).has(sha256('# render B\n')));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('a torn render-log line is skipped, and an unwritable log never throws', () => {
  const home = tmpDir();
  try {
    const file = path.join(home, 'rendered.jsonl');
    fs.writeFileSync(file, `{"kind":"rule_file","sha256":"${sha256('x')}"}\n{"kind":"rule_f`);
    assert.equal(readRenderLog(file).length, 1);
    const blocker = path.join(home, 'not-a-dir');
    fs.writeFileSync(blocker, '');
    const res = recordRender('# y\n', { file: path.join(blocker, 'rendered.jsonl') });
    assert.equal(res.appended, false);
    assert.ok(res.error);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
