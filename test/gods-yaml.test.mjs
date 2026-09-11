import test from 'node:test';
import assert from 'node:assert/strict';
import { readGodsYaml, hasGodEntry, addGodEntry, serializeGodsYaml } from '../lib/gods-yaml.mjs';

// --- readGodsYaml ------------------------------------------------------------

test('readGodsYaml: empty/missing text parses to an empty gods list', () => {
  assert.deepEqual(readGodsYaml(''), { gods: [] });
  assert.deepEqual(readGodsYaml(undefined), { gods: [] });
  assert.deepEqual(readGodsYaml(null), { gods: [] });
});

test('readGodsYaml: canonical `gods:`-wrapped list shape', () => {
  const text = 'gods:\n  - name: vulcan\n    url: git@github.com:mdostal/vulcan.git\n';
  const parsed = readGodsYaml(text);
  assert.deepEqual(parsed, {
    gods: [{ name: 'vulcan', url: 'git@github.com:mdostal/vulcan.git' }]
  });
});

test('readGodsYaml: tolerates a bare top-level list defensively', () => {
  const text = '- name: vulcan\n  url: git@github.com:mdostal/vulcan.git\n';
  const parsed = readGodsYaml(text);
  assert.deepEqual(parsed, {
    gods: [{ name: 'vulcan', url: 'git@github.com:mdostal/vulcan.git' }]
  });
});

// --- hasGodEntry ---------------------------------------------------------

test('hasGodEntry: true when a matching name exists, false otherwise', () => {
  const parsed = readGodsYaml('gods:\n  - name: vulcan\n    url: x\n');
  assert.equal(hasGodEntry(parsed, 'vulcan'), true);
  assert.equal(hasGodEntry(parsed, 'other-repo'), false);
});

test('hasGodEntry: false against an empty/garbage parsed structure', () => {
  assert.equal(hasGodEntry({ gods: [] }, 'vulcan'), false);
  assert.equal(hasGodEntry({}, 'vulcan'), false);
  assert.equal(hasGodEntry(null, 'vulcan'), false);
  assert.equal(hasGodEntry(undefined, 'vulcan'), false);
});

// --- addGodEntry -----------------------------------------------------------

test('addGodEntry: returns a NEW structure with the entry appended, does not mutate the input', () => {
  const before = readGodsYaml('gods:\n  - name: existing-repo\n    url: git@github.com:x/existing-repo.git\n');
  const beforeSnapshot = JSON.parse(JSON.stringify(before));

  const after = addGodEntry(before, { name: 'vulcan', url: 'git@github.com:mdostal/vulcan.git' });

  assert.deepEqual(before, beforeSnapshot, 'input structure must be untouched');
  assert.notEqual(after, before, 'must return a new object, not the same reference');
  assert.notEqual(after.gods, before.gods, 'must return a new gods array, not the same reference');
  assert.equal(after.gods.length, 2);
  assert.deepEqual(after.gods[1], { name: 'vulcan', url: 'git@github.com:mdostal/vulcan.git' });
  assert.equal(hasGodEntry(after, 'vulcan'), true);
  assert.equal(hasGodEntry(before, 'vulcan'), false, 'original structure must still be missing the new entry');
});

test('addGodEntry: works against an empty/garbage parsed structure (starts a fresh list)', () => {
  const after = addGodEntry({ gods: [] }, { name: 'vulcan', url: 'x' });
  assert.deepEqual(after.gods, [{ name: 'vulcan', url: 'x' }]);
});

// --- serializeGodsYaml / round-trip -----------------------------------------

test('serializeGodsYaml: round-trips through readGodsYaml', () => {
  const parsed = addGodEntry(readGodsYaml(''), {
    name: 'vulcan',
    url: 'git@github.com:mdostal/vulcan.git',
    branch: 'main'
  });
  const text = serializeGodsYaml(parsed);
  assert.match(text, /gods:/);
  assert.match(text, /name: vulcan/);

  const reparsed = readGodsYaml(text);
  assert.deepEqual(reparsed, parsed);
  assert.equal(hasGodEntry(reparsed, 'vulcan'), true);
});

test('full round trip: parse -> hasGodEntry(false) -> addGodEntry -> serialize -> reparse -> hasGodEntry(true)', () => {
  const originalText = 'gods:\n  - name: other-repo\n    url: git@github.com:x/other-repo.git\n';
  const parsed = readGodsYaml(originalText);
  assert.equal(hasGodEntry(parsed, 'vulcan'), false);

  const patched = addGodEntry(parsed, { name: 'vulcan', url: 'git@github.com:mdostal/vulcan.git' });
  const text = serializeGodsYaml(patched);
  const reparsed = readGodsYaml(text);

  assert.equal(hasGodEntry(reparsed, 'other-repo'), true);
  assert.equal(hasGodEntry(reparsed, 'vulcan'), true);
  assert.equal(reparsed.gods.length, 2);
});
