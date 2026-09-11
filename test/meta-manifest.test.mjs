import test from 'node:test';
import assert from 'node:assert/strict';
import { readMetaEntry, writeMetaEntry, itemStatus } from '../lib/meta-manifest.mjs';

// --- readMetaEntry ----------------------------------------------------------

test('readMetaEntry: fresh/empty manifest returns null', () => {
  assert.equal(readMetaEntry('', 'mdostal/newrepo'), null);
  assert.equal(readMetaEntry('repos:\n', 'mdostal/newrepo'), null);
});

test('readMetaEntry: non-string input degrades to null rather than throwing', () => {
  assert.equal(readMetaEntry(undefined, 'mdostal/newrepo'), null);
  assert.equal(readMetaEntry(null, 'mdostal/newrepo'), null);
});

test('readMetaEntry: repo not present in an otherwise-populated manifest returns null', () => {
  const text = [
    'repos:',
    '  - name: other-repo',
    '    url: git@github.com:mdostal/other-repo.git',
    '    branch: main',
    '    work_in: true'
  ].join('\n') + '\n';
  assert.equal(readMetaEntry(text, 'mdostal/newrepo'), null);
});

test('readMetaEntry: a commented-out entry line never matches (not a real entry)', () => {
  const text = [
    'repos:',
    '  # - name: newrepo   <- not actually recorded yet',
    '  - name: other-repo',
    '    url: git@github.com:mdostal/other-repo.git',
    '    branch: main',
    '    work_in: true'
  ].join('\n') + '\n';
  assert.equal(readMetaEntry(text, 'mdostal/newrepo'), null);
});

test('readMetaEntry: malformed manifest text degrades to null rather than throwing', () => {
  const garbage = '{{{ not: yaml ::: [[[ - name unbalanced "quotes\n\t\x00binary-ish';
  assert.doesNotThrow(() => readMetaEntry(garbage, 'mdostal/newrepo'));
  assert.equal(readMetaEntry(garbage, 'mdostal/newrepo'), null);
});

// --- writeMetaEntry + readMetaEntry round-trip ------------------------------

test('writeMetaEntry -> readMetaEntry round-trips the items map on a brand-new entry', () => {
  const v1 = writeMetaEntry('repos:\n', 'mdostal/newrepo', {
    items: { 'resolve-name': 'done', 'setup-branding': 'pending-decision' }
  });

  assert.match(v1, /- name: newrepo/);
  assert.match(v1, /url: git@github\.com:newrepo\.git/);

  const entry = readMetaEntry(v1, 'mdostal/newrepo');
  assert.ok(entry, 'expected an entry to be readable after writeMetaEntry');
  assert.equal(entry.name, 'newrepo');
  assert.deepEqual(entry.items, { 'resolve-name': 'done', 'setup-branding': 'pending-decision' });
});

test('writeMetaEntry: brand-new entry works from a totally empty manifestText (create-on-write)', () => {
  const v1 = writeMetaEntry('', 'mdostal/newrepo', { items: { 'setup-vision': 'done' } });
  assert.match(v1, /^repos:\n/);
  const entry = readMetaEntry(v1, 'mdostal/newrepo');
  assert.deepEqual(entry.items, { 'setup-vision': 'done' });
});

test('writeMetaEntry: brand-new entry works when manifestText is malformed/unreadable-as-YAML too', () => {
  const garbage = 'not really yaml at all ::: {{{';
  const v1 = writeMetaEntry(garbage, 'mdostal/newrepo', { items: { 'setup-vision': 'done' } });
  const entry = readMetaEntry(v1, 'mdostal/newrepo');
  assert.ok(entry, 'expected a fresh entry to be appended despite garbage input');
  assert.deepEqual(entry.items, { 'setup-vision': 'done' });
  // The original garbage content must still be present (append, not replace).
  assert.match(v1, /not really yaml at all/);
});

test('writeMetaEntry: merges into an existing item map without clobbering unrelated items', () => {
  const v1 = writeMetaEntry('repos:\n', 'mdostal/newrepo', {
    items: { 'resolve-name': 'done', 'setup-branding': 'pending-decision' }
  });
  const v2 = writeMetaEntry(v1, 'mdostal/newrepo', {
    items: { 'seed-dev-branch': 'done' }
  });

  const entry = readMetaEntry(v2, 'mdostal/newrepo');
  assert.deepEqual(entry.items, {
    'resolve-name': 'done',
    'setup-branding': 'pending-decision',
    'seed-dev-branch': 'done'
  });
});

test('writeMetaEntry: updating an existing item key overwrites just that value', () => {
  const v1 = writeMetaEntry('repos:\n', 'mdostal/newrepo', {
    items: { 'setup-branding': 'pending-decision' }
  });
  const v2 = writeMetaEntry(v1, 'mdostal/newrepo', {
    items: { 'setup-branding': 'done' }
  });

  const entry = readMetaEntry(v2, 'mdostal/newrepo');
  assert.deepEqual(entry.items, { 'setup-branding': 'done' });
});

test('writeMetaEntry: does not disturb a different repo entry elsewhere in the same manifest', () => {
  const base = [
    'repos:',
    '  - name: other-repo',
    '    url: git@github.com:mdostal/other-repo.git',
    '    branch: main',
    '    work_in: true   # unrelated repo',
    '    items:',
    '      resolve-name: done'
  ].join('\n') + '\n';

  const next = writeMetaEntry(base, 'mdostal/newrepo', { items: { 'resolve-name': 'done' } });

  // The unrelated repo's entry (and its own items map) must survive untouched.
  const other = readMetaEntry(next, 'mdostal/other-repo');
  assert.deepEqual(other.items, { 'resolve-name': 'done' });

  const mine = readMetaEntry(next, 'mdostal/newrepo');
  assert.deepEqual(mine.items, { 'resolve-name': 'done' });
});

test('writeMetaEntry: merging into an entry that has no items: block yet inserts one', () => {
  const base = [
    'repos:',
    '  - name: newrepo',
    '    url: git@github.com:mdostal/newrepo.git',
    '    branch: main',
    '    work_in: true'
  ].join('\n') + '\n';

  const next = writeMetaEntry(base, 'mdostal/newrepo', { items: { 'setup-vision': 'done' } });
  const entry = readMetaEntry(next, 'mdostal/newrepo');
  assert.deepEqual(entry.items, { 'setup-vision': 'done' });
  // Existing fields must remain intact.
  assert.equal(entry.branch, 'main');
  assert.equal(entry.work_in, true);
});

test('writeMetaEntry: calling with no items update at all is a safe no-op merge', () => {
  const v1 = writeMetaEntry('repos:\n', 'mdostal/newrepo', { items: { 'setup-vision': 'done' } });
  const v2 = writeMetaEntry(v1, 'mdostal/newrepo', {});
  const entry = readMetaEntry(v2, 'mdostal/newrepo');
  assert.deepEqual(entry.items, { 'setup-vision': 'done' });
});

// --- itemStatus --------------------------------------------------------------

test('itemStatus: defaults to missing for anything not present', () => {
  const entry = { items: { 'setup-branding': 'done' } };
  assert.equal(itemStatus(entry, 'setup-branding'), 'done');
  assert.equal(itemStatus(entry, 'seed-dev-branch'), 'missing');
});

test('itemStatus: never throws on a null/undefined entry, defaults to missing', () => {
  assert.equal(itemStatus(null, 'resolve-name'), 'missing');
  assert.equal(itemStatus(undefined, 'resolve-name'), 'missing');
  assert.equal(itemStatus({}, 'resolve-name'), 'missing');
  assert.equal(itemStatus({ items: {} }, 'resolve-name'), 'missing');
});
