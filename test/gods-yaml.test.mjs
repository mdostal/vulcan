import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  readGodsYaml,
  hasGodEntry,
  buildGodEntry,
  appendGodEntryText,
  addGateStepsText,
  findGodEntry,
  validGateSteps,
  ROLE_PLACEHOLDER
} from '../lib/gods-yaml.mjs';

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const COMMENTED = fs.readFileSync(path.join(FIXTURES, 'pantheon.gods.yaml'), 'utf8');
const COMMENTED_WITH_NEWREPO = fs.readFileSync(
  path.join(FIXTURES, 'pantheon.gods.with-newrepo.yaml'),
  'utf8'
);
const NEWREPO = buildGodEntry({ slug: 'mdostal/newrepo', repo: 'newrepo' });

// --- readGodsYaml ------------------------------------------------------------

test('readGodsYaml: empty/missing text parses to an empty gods list', () => {
  assert.deepEqual(readGodsYaml(''), { gods: [] });
  assert.deepEqual(readGodsYaml(undefined), { gods: [] });
  assert.deepEqual(readGodsYaml(null), { gods: [] });
});

test('readGodsYaml: canonical `gods:`-wrapped list shape', () => {
  const parsed = readGodsYaml('gods:\n  - name: vulcan\n    repo: mdostal/vulcan\n');
  assert.deepEqual(parsed, { gods: [{ name: 'vulcan', repo: 'mdostal/vulcan' }] });
});

test('readGodsYaml: tolerates a bare top-level list defensively', () => {
  const parsed = readGodsYaml('- name: vulcan\n  repo: mdostal/vulcan\n');
  assert.deepEqual(parsed, { gods: [{ name: 'vulcan', repo: 'mdostal/vulcan' }] });
});

// --- hasGodEntry ---------------------------------------------------------

test('hasGodEntry: true when a matching name exists, false otherwise', () => {
  const parsed = readGodsYaml(COMMENTED);
  assert.equal(hasGodEntry(parsed, 'heimdall'), true);
  assert.equal(hasGodEntry(parsed, 'newrepo'), false);
});

test('hasGodEntry: also matches an entry whose repo is the owner/name slug', () => {
  const parsed = readGodsYaml('gods:\n  - name: Fama\n    repo: mdostal/fama\n');
  assert.equal(hasGodEntry(parsed, 'fama'), false, 'name alone does not match');
  assert.equal(hasGodEntry(parsed, 'fama', 'mdostal/fama'), true);
  assert.equal(hasGodEntry(parsed, 'fama', 'other/fama'), false);
});

test('hasGodEntry: false against an empty/garbage parsed structure', () => {
  assert.equal(hasGodEntry({ gods: [] }, 'vulcan'), false);
  assert.equal(hasGodEntry({}, 'vulcan'), false);
  assert.equal(hasGodEntry(null, 'vulcan'), false);
  assert.equal(hasGodEntry(undefined, 'vulcan', 'mdostal/vulcan'), false);
});

// --- buildGodEntry -----------------------------------------------------------

test("buildGodEntry: registry schema, in the file's key order, with defaults", () => {
  assert.deepEqual(NEWREPO, {
    name: 'newrepo',
    repo: 'mdostal/newrepo',
    human_merge: false,
    local: 'newrepo',
    role: ROLE_PLACEHOLDER,
    phase: 'building',
    shape: 'service',
    working_branch: 'dev',
    multica_agent: null,
    multica_project: null
  });
  assert.equal('url' in NEWREPO, false, 'url is not a registry field');
});

test('buildGodEntry: phase/shape flags are honored and validated', () => {
  const e = buildGodEntry({ slug: 'a/b', repo: 'b', phase: 'spec', shape: 'runner' });
  assert.equal(e.phase, 'spec');
  assert.equal(e.shape, 'runner');
  assert.throws(
    () => buildGodEntry({ slug: 'a/b', repo: 'b', phase: 'shipping' }),
    /invalid god phase/
  );
  assert.throws(
    () => buildGodEntry({ slug: 'a/b', repo: 'b', shape: 'daemon' }),
    /invalid god shape/
  );
  assert.throws(() => buildGodEntry({ repo: 'b' }), /slug/);
});

// --- appendGodEntryText ------------------------------------------------------

test('appendGodEntryText: commented registry -- output equals the golden fixture byte-for-byte', () => {
  assert.equal(appendGodEntryText(COMMENTED, NEWREPO), COMMENTED_WITH_NEWREPO);
});

test('appendGodEntryText: every original line survives, in order, and only the entry is added', () => {
  const before = COMMENTED.split('\n');
  const after = appendGodEntryText(COMMENTED, NEWREPO).split('\n');
  // Every comment line of the original is still there.
  for (const line of before.filter((l) => l.trim().startsWith('#'))) {
    assert.ok(after.includes(line), `comment lost: ${line}`);
  }
  // The entry lands inside gods:, after the last god and before the
  // runners: comment block; cutting its 10 lines (plus the blank separator it
  // brought) gives back the original exactly.
  const entryAt = after.indexOf('  - name: newrepo');
  assert.ok(entryAt > after.indexOf('  - name: proteus'));
  assert.ok(entryAt < after.findIndex((l) => l.startsWith('# Runner registry')));
  assert.equal(after[entryAt + 2], '    human_merge: false');
  assert.equal(after[entryAt + 9], '    multica_project: null');
  assert.deepEqual([...after.slice(0, entryAt), ...after.slice(entryAt + 11)], before);
  // And the parsed document is the original plus exactly this entry.
  const parsedBefore = readGodsYaml(COMMENTED);
  const parsedAfter = readGodsYaml(after.join('\n'));
  assert.deepEqual(parsedAfter.gods, [...parsedBefore.gods, NEWREPO]);
  assert.deepEqual(parsedAfter.runners, parsedBefore.runners);
  assert.deepEqual(parsedAfter.host, parsedBefore.host);
});

test('appendGodEntryText: gods: is the last key -- entry appended at the end, trailing comment kept after it', () => {
  const text = '# header\ngods:\n  - name: a\n    repo: o/a\n# trailing note\n';
  assert.equal(
    appendGodEntryText(text, buildGodEntry({ slug: 'o/b', repo: 'b' })),
    '# header\ngods:\n  - name: a\n    repo: o/a\n' +
      '  - name: b\n    repo: o/b\n    human_merge: false\n    local: b\n' +
      `    role: "${ROLE_PLACEHOLDER}"\n` +
      '    phase: building\n    shape: service\n    working_branch: dev\n' +
      '    multica_agent: null\n    multica_project: null\n' +
      '# trailing note\n'
  );
});

test('appendGodEntryText: empty text, missing gods key, `gods: []`, empty `gods:` block', () => {
  const entry = buildGodEntry({ slug: 'o/b', repo: 'b' });
  for (const text of [
    '',
    'version: 1\n',
    'version: 1\ngods: []   # none yet\nrunners: []\n',
    'gods:\nrunners: []\n'
  ]) {
    const out = appendGodEntryText(text, entry);
    const parsed = readGodsYaml(out);
    assert.deepEqual(parsed.gods, [entry], `for input ${JSON.stringify(text)}`);
    if (text.includes('# none yet'))
      assert.match(out, /^gods:   # none yet$/m, 'inline comment kept');
  }
});

test('appendGodEntryText: bare top-level list', () => {
  const entry = buildGodEntry({ slug: 'o/b', repo: 'b' });
  const out = appendGodEntryText('# list\n- name: a\n', entry);
  assert.match(out, /^# list\n- name: a\n- name: b\n/);
  assert.deepEqual(readGodsYaml(out).gods, [{ name: 'a' }, entry]);
});

test('appendGodEntryText: copies the existing item indent', () => {
  const out = appendGodEntryText('gods:\n- name: a\n', buildGodEntry({ slug: 'o/b', repo: 'b' }));
  assert.match(out, /^- name: b\n {2}repo: o\/b$/m);
});

test('appendGodEntryText: preserves CRLF line endings', () => {
  const out = appendGodEntryText(
    'gods:\r\n  - name: a\r\n',
    buildGodEntry({ slug: 'o/b', repo: 'b' })
  );
  assert.equal(out.replace(/\r\n/g, '').includes('\n'), false, 'no bare LF introduced');
  assert.equal(readGodsYaml(out).gods.length, 2);
});

test('appendGodEntryText: refuses an inline flow gods list rather than guessing', () => {
  assert.throws(
    () => appendGodEntryText('gods: [{name: a}]\n', buildGodEntry({ slug: 'o/b', repo: 'b' })),
    /unsupported inline 'gods:'/
  );
});

// --- gate_steps (PANT-2260) ----------------------------------------------

test('validGateSteps: a non-empty list of { step, command } strings', () => {
  assert.equal(validGateSteps([{ step: 'verify', command: 'scripts/verify' }]), true);
  assert.equal(validGateSteps([]), false);
  assert.equal(validGateSteps(undefined), false);
  assert.equal(validGateSteps([{ step: 'verify' }]), false);
  assert.equal(validGateSteps([{ step: '', command: 'x' }]), false);
});

test('buildGodEntry: gateSteps become gate_steps; omitted, the key is absent', () => {
  const steps = [{ step: 'verify', command: 'scripts/verify' }];
  const entry = buildGodEntry({ slug: 'mdostal/newrepo', repo: 'newrepo', gateSteps: steps });
  assert.deepEqual(entry.gate_steps, steps);
  assert.equal('gate_steps' in NEWREPO, false);
});

test('appendGodEntryText: an entry with gate_steps round-trips, a spaced command quoted', () => {
  const steps = [
    { step: 'verify', command: 'scripts/verify' },
    { step: 'test', command: 'npm test' }
  ];
  const entry = buildGodEntry({ slug: 'mdostal/newrepo', repo: 'newrepo', gateSteps: steps });
  const out = appendGodEntryText(COMMENTED, entry);
  assert.match(out, /command: "npm test"/);
  const got = findGodEntry(readGodsYaml(out), 'newrepo', 'mdostal/newrepo');
  assert.deepEqual(got.gate_steps, steps);
});

test('addGateStepsText: inserts gate_steps into the named entry only, comments kept', () => {
  const steps = [{ step: 'verify', command: 'scripts/verify' }];
  const out = addGateStepsText(COMMENTED_WITH_NEWREPO, 'newrepo', 'mdostal/newrepo', steps);
  const before = readGodsYaml(COMMENTED_WITH_NEWREPO);
  const after = readGodsYaml(out);
  assert.equal(after.gods.length, before.gods.length);
  for (const [i, g] of after.gods.entries()) {
    if (g.name === 'newrepo') assert.deepEqual(g.gate_steps, steps);
    else assert.deepEqual(g, before.gods[i]);
  }
  const comments = (t) => t.split('\n').filter((l) => l.trim().startsWith('#'));
  assert.deepEqual(comments(out), comments(COMMENTED_WITH_NEWREPO));
});

test('addGateStepsText: refuses a missing entry, existing gate_steps, or invalid steps', () => {
  const steps = [{ step: 'verify', command: 'scripts/verify' }];
  assert.throws(() => addGateStepsText(COMMENTED, 'nope', 'mdostal/nope', steps), /no entry/);
  const once = addGateStepsText(COMMENTED_WITH_NEWREPO, 'newrepo', 'mdostal/newrepo', steps);
  assert.throws(
    () => addGateStepsText(once, 'newrepo', 'mdostal/newrepo', steps),
    /already has gate_steps/
  );
  assert.throws(
    () => addGateStepsText(COMMENTED_WITH_NEWREPO, 'newrepo', 'mdostal/newrepo', []),
    /non-empty/
  );
});
