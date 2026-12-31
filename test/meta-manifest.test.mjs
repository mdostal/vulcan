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
  // PANT-1315: the url keeps its owner (was git@github.com:newrepo.git).
  assert.match(v1, /^ {4}url: git@github\.com:mdostal\/newrepo\.git$/m);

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

// --- PANT-1315: owner in the url, trailing newline ---------------------------

test('writeMetaEntry: a brand-new entry url is git@github.com:<owner>/<repo>.git for every slug form', () => {
  for (const slug of [
    'mdostal/fama',
    'git@github.com:mdostal/fama.git',
    'https://github.com/mdostal/fama',
    'https://github.com/mdostal/fama.git/'
  ]) {
    const next = writeMetaEntry('repos:\n', slug, { items: { 'seed-dev-branch': 'done' } });
    assert.match(next, /^ {4}url: git@github\.com:mdostal\/fama\.git$/m, `slug form ${slug}`);
    assert.doesNotMatch(next, /git@github\.com:fama\.git/);
  }
});

test('writeMetaEntry: a bare repo name (no owner known) never gets an ownerless url written', () => {
  const next = writeMetaEntry('repos:\n', 'fama', { items: { 'seed-dev-branch': 'done' } });
  assert.match(next, /- name: fama/);
  assert.doesNotMatch(next, /url:/);
  // an explicit url is still honored
  const withUrl = writeMetaEntry('repos:\n', 'fama', { url: 'git@github.com:mdostal/fama.git' });
  assert.match(withUrl, /^ {4}url: git@github\.com:mdostal\/fama\.git$/m);
});

test('writeMetaEntry: the result ends with exactly one newline when items are added to the last entry', () => {
  const base =
    ['repos:', '  - name: newrepo', '    url: git@github.com:mdostal/newrepo.git', '    branch: main', '    work_in: true'].join(
      '\n'
    ) + '\n';
  const next = writeMetaEntry(base, 'mdostal/newrepo', { items: { 'setup-vision': 'done' } });
  assert.equal(
    next,
    base + '    items:\n      setup-vision: done\n',
    'items go directly under the entry, no blank line, file ends with a newline'
  );
  // and again when the items block already exists
  const again = writeMetaEntry(next, 'mdostal/newrepo', { items: { 'setup-branding': 'done' } });
  assert.equal(again, next + '      setup-branding: done\n');
});

test('writeMetaEntry: a manifest that lost its trailing newline gets it back', () => {
  const base = ['repos:', '  - name: newrepo', '    branch: main', '    work_in: true'].join('\n');
  const next = writeMetaEntry(base, 'mdostal/newrepo', { items: { 'setup-vision': 'done' } });
  assert.equal(next, base + '\n    items:\n      setup-vision: done\n');
  const other = writeMetaEntry(base, 'mdostal/other', {});
  assert.ok(other.endsWith('    work_in: true\n'), JSON.stringify(other));
  assert.ok(other.startsWith(base + '\n  - name: other\n'));
});

test('writeMetaEntry: blank lines between entries stay where they were when items are inserted', () => {
  const base =
    [
      'repos:',
      '  - name: newrepo',
      '    branch: main',
      '    work_in: true',
      '',
      '  - name: other',
      '    branch: main',
      '    work_in: true'
    ].join('\n') + '\n';
  const next = writeMetaEntry(base, 'mdostal/newrepo', { items: { 'setup-vision': 'done' } });
  assert.equal(
    next,
    base.replace('    work_in: true\n\n', '    work_in: true\n    items:\n      setup-vision: done\n\n')
  );
});
