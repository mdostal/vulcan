import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createWorkspace,
  listWorkspaces,
  getWorkspace,
  addProjectToWorkspace,
  computeWorkspaceChecklist,
  patchWorkspace
} from '../lib/workspace.mjs';

// --- createWorkspace / listWorkspaces / getWorkspace round-trip ------------

test('createWorkspace -> listWorkspaces -> getWorkspace round-trips a fresh entry', () => {
  const v1 = createWorkspace('', 'acme', 'Acme Co', {
    description: 'The Acme workspace',
    now: () => '2026-01-01T00:00:00.000Z'
  });

  assert.match(v1, /^workspaces:/);

  const all = listWorkspaces(v1);
  assert.equal(all.length, 1);
  assert.equal(all[0].id, 'acme');
  assert.equal(all[0].name, 'Acme Co');

  const entry = getWorkspace(v1, 'acme');
  assert.ok(entry, 'expected an entry to be readable after createWorkspace');
  assert.equal(entry.id, 'acme');
  assert.equal(entry.name, 'Acme Co');
  assert.deepEqual(entry.metadata, {
    description: 'The Acme workspace',
    created_at: '2026-01-01T00:00:00.000Z'
  });
  assert.deepEqual(entry.branding, { logo_ref: null, primary_color: null });
  assert.deepEqual(entry.vision, {
    goal: 'unknown',
    audience: 'unknown',
    expected_scale: 'unknown',
    pain_points: 'unknown'
  });
  assert.deepEqual(entry.projects, []);
  assert.deepEqual(entry.checklist, {
    has_metadata: 'missing',
    has_branding: 'missing',
    has_vision: 'missing',
    has_adapters: 'missing'
  });
});

test('createWorkspace: defaults description to empty string and created_at to an ISO timestamp when opts omitted', () => {
  const v1 = createWorkspace('', 'acme', 'Acme Co');
  const entry = getWorkspace(v1, 'acme');
  assert.equal(entry.metadata.description, '');
  assert.match(entry.metadata.created_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
});

test('createWorkspace: appending a second workspace does not disturb the first', () => {
  const v1 = createWorkspace('', 'acme', 'Acme Co', { now: () => '2026-01-01T00:00:00.000Z' });
  const v2 = createWorkspace(v1, 'globex', 'Globex Corp', { now: () => '2026-02-02T00:00:00.000Z' });

  const all = listWorkspaces(v2);
  assert.equal(all.length, 2);

  const acme = getWorkspace(v2, 'acme');
  assert.equal(acme.name, 'Acme Co');
  assert.equal(acme.metadata.created_at, '2026-01-01T00:00:00.000Z');

  const globex = getWorkspace(v2, 'globex');
  assert.equal(globex.name, 'Globex Corp');
  assert.equal(globex.metadata.created_at, '2026-02-02T00:00:00.000Z');
});

test('createWorkspace: duplicate id throws a clear error rather than silently overwriting', () => {
  const v1 = createWorkspace('', 'acme', 'Acme Co');
  assert.throws(() => createWorkspace(v1, 'acme', 'Acme Co Again'), /already exists/);
  // The original entry must survive untouched after the failed attempt.
  const all = listWorkspaces(v1);
  assert.equal(all.length, 1);
});

test('createWorkspace: works from malformed/unreadable-as-YAML starting text (degrades to empty list)', () => {
  const garbage = '{{{ not: yaml ::: [[[ - id unbalanced "quotes\n\t\x00binary-ish';
  const v1 = createWorkspace(garbage, 'acme', 'Acme Co');
  const entry = getWorkspace(v1, 'acme');
  assert.ok(entry, 'expected a fresh entry to be created despite garbage starting input');
  assert.equal(entry.name, 'Acme Co');
});

// --- listWorkspaces / getWorkspace degrade-safety ---------------------------

test('listWorkspaces: fresh/empty manifest returns []', () => {
  assert.deepEqual(listWorkspaces(''), []);
  assert.deepEqual(listWorkspaces('workspaces:\n'), []);
});

test('listWorkspaces: non-string input degrades to [] rather than throwing', () => {
  assert.deepEqual(listWorkspaces(undefined), []);
  assert.deepEqual(listWorkspaces(null), []);
});

test('listWorkspaces: malformed manifest text degrades to [] rather than throwing', () => {
  const garbage = '{{{ not: yaml ::: [[[ - id unbalanced "quotes\n\t\x00binary-ish';
  assert.doesNotThrow(() => listWorkspaces(garbage));
  assert.deepEqual(listWorkspaces(garbage), []);
});

test('getWorkspace: unknown id in an otherwise-populated manifest returns null', () => {
  const v1 = createWorkspace('', 'acme', 'Acme Co');
  assert.equal(getWorkspace(v1, 'globex'), null);
});

test('getWorkspace: malformed/empty/missing manifest text degrades to null rather than throwing', () => {
  const garbage = '{{{ not: yaml ::: [[[ - id unbalanced "quotes\n\t\x00binary-ish';
  assert.doesNotThrow(() => getWorkspace(garbage, 'acme'));
  assert.equal(getWorkspace(garbage, 'acme'), null);
  assert.equal(getWorkspace('', 'acme'), null);
  assert.equal(getWorkspace(undefined, 'acme'), null);
});

// --- addProjectToWorkspace ---------------------------------------------------

test('addProjectToWorkspace: appends a repo slug to an existing workspace', () => {
  const v1 = createWorkspace('', 'acme', 'Acme Co');
  const v2 = addProjectToWorkspace(v1, 'acme', 'mdostal/vulcan');
  const entry = getWorkspace(v2, 'acme');
  assert.deepEqual(entry.projects, ['mdostal/vulcan']);
});

test('addProjectToWorkspace: adding the same repo twice dedupes rather than duplicating', () => {
  const v1 = createWorkspace('', 'acme', 'Acme Co');
  const v2 = addProjectToWorkspace(v1, 'acme', 'mdostal/vulcan');
  const v3 = addProjectToWorkspace(v2, 'acme', 'mdostal/vulcan');

  const entry = getWorkspace(v3, 'acme');
  assert.deepEqual(entry.projects, ['mdostal/vulcan']);
});

test('addProjectToWorkspace: a no-op dedupe call returns the manifest text unchanged', () => {
  const v1 = createWorkspace('', 'acme', 'Acme Co');
  const v2 = addProjectToWorkspace(v1, 'acme', 'mdostal/vulcan');
  const v3 = addProjectToWorkspace(v2, 'acme', 'mdostal/vulcan');
  assert.equal(v3, v2);
});

test('addProjectToWorkspace: appending to one workspace does not disturb another', () => {
  const v1 = createWorkspace('', 'acme', 'Acme Co');
  const v2 = createWorkspace(v1, 'globex', 'Globex Corp');
  const v3 = addProjectToWorkspace(v2, 'acme', 'mdostal/vulcan');

  assert.deepEqual(getWorkspace(v3, 'acme').projects, ['mdostal/vulcan']);
  assert.deepEqual(getWorkspace(v3, 'globex').projects, []);
});

test('addProjectToWorkspace: unknown workspace id throws a clear error', () => {
  const v1 = createWorkspace('', 'acme', 'Acme Co');
  assert.throws(() => addProjectToWorkspace(v1, 'globex', 'mdostal/vulcan'), /no workspace with id/);
});

test('addProjectToWorkspace: throws on an unknown id even when starting text is empty/malformed', () => {
  assert.throws(() => addProjectToWorkspace('', 'acme', 'mdostal/vulcan'), /no workspace with id/);
  const garbage = '{{{ not: yaml ::: [[[ - id unbalanced "quotes\n\t\x00binary-ish';
  assert.throws(() => addProjectToWorkspace(garbage, 'acme', 'mdostal/vulcan'), /no workspace with id/);
});

// --- computeWorkspaceChecklist -----------------------------------------------

test('computeWorkspaceChecklist: all-missing on a freshly-scaffolded entry', () => {
  const entry = {
    metadata: { description: '' },
    branding: { logo_ref: null, primary_color: null },
    vision: { goal: 'unknown', audience: 'unknown', expected_scale: 'unknown', pain_points: 'unknown' },
    checklist: { has_metadata: 'missing', has_branding: 'missing', has_vision: 'missing', has_adapters: 'missing' }
  };
  assert.deepEqual(computeWorkspaceChecklist(entry), {
    has_metadata: 'missing',
    has_branding: 'missing',
    has_vision: 'missing',
    has_adapters: 'missing'
  });
});

test('computeWorkspaceChecklist: all-done when every field is fully answered', () => {
  const entry = {
    metadata: { description: 'A real description' },
    branding: { logo_ref: 'assets/logo.svg', primary_color: '#123456' },
    vision: {
      goal: 'Ship the thing',
      audience: 'Internal teams',
      expected_scale: '10 orgs',
      pain_points: 'Too many spreadsheets'
    },
    checklist: { has_adapters: 'done' }
  };
  assert.deepEqual(computeWorkspaceChecklist(entry), {
    has_metadata: 'done',
    has_branding: 'done',
    has_vision: 'done',
    has_adapters: 'done'
  });
});

test('computeWorkspaceChecklist: vision partially answered produces pending-decision', () => {
  const entry = {
    vision: { goal: 'Ship the thing', audience: 'unknown', expected_scale: 'unknown', pain_points: 'unknown' }
  };
  assert.equal(computeWorkspaceChecklist(entry).has_vision, 'pending-decision');
});

test('computeWorkspaceChecklist: vision block entirely absent is missing, not pending-decision', () => {
  assert.equal(computeWorkspaceChecklist({}).has_vision, 'missing');
  assert.equal(computeWorkspaceChecklist(null).has_vision, 'missing');
});

test('computeWorkspaceChecklist: has_metadata is missing for an empty-string or absent description', () => {
  assert.equal(computeWorkspaceChecklist({ metadata: { description: '' } }).has_metadata, 'missing');
  assert.equal(computeWorkspaceChecklist({ metadata: {} }).has_metadata, 'missing');
  assert.equal(computeWorkspaceChecklist({}).has_metadata, 'missing');
  assert.equal(
    computeWorkspaceChecklist({ metadata: { description: 'set' } }).has_metadata,
    'done'
  );
});

test('computeWorkspaceChecklist: has_branding is missing when logo_ref is null/absent, done when set', () => {
  assert.equal(computeWorkspaceChecklist({ branding: { logo_ref: null } }).has_branding, 'missing');
  assert.equal(computeWorkspaceChecklist({}).has_branding, 'missing');
  assert.equal(
    computeWorkspaceChecklist({ branding: { logo_ref: 'assets/logo.svg' } }).has_branding,
    'done'
  );
});

test('computeWorkspaceChecklist: has_adapters passes through the prior recorded value, defaulting to missing', () => {
  assert.equal(computeWorkspaceChecklist({}).has_adapters, 'missing');
  assert.equal(computeWorkspaceChecklist({ checklist: {} }).has_adapters, 'missing');
  assert.equal(
    computeWorkspaceChecklist({ checklist: { has_adapters: 'done' } }).has_adapters,
    'done'
  );
  assert.equal(
    computeWorkspaceChecklist({ checklist: { has_adapters: 'pending-decision' } }).has_adapters,
    'pending-decision'
  );
});

test('computeWorkspaceChecklist: never throws on a null/undefined entry', () => {
  assert.doesNotThrow(() => computeWorkspaceChecklist(null));
  assert.doesNotThrow(() => computeWorkspaceChecklist(undefined));
  assert.deepEqual(computeWorkspaceChecklist(undefined), {
    has_metadata: 'missing',
    has_branding: 'missing',
    has_vision: 'missing',
    has_adapters: 'missing'
  });
});

// --- patchWorkspace ----------------------------------------------------

test('patchWorkspace: {metadata: {description}} only changes description -- branding/vision/projects/checklist are byte-identical', () => {
  const v1 = createWorkspace('', 'acme', 'Acme Co', {
    description: 'original',
    now: () => '2026-01-01T00:00:00.000Z'
  });
  const before = getWorkspace(v1, 'acme');

  const v2 = patchWorkspace(v1, 'acme', { metadata: { description: 'new' } });
  const after = getWorkspace(v2, 'acme');

  assert.equal(after.metadata.description, 'new');
  assert.equal(after.metadata.created_at, before.metadata.created_at);
  assert.deepEqual(after.branding, before.branding);
  assert.deepEqual(after.vision, before.vision);
  assert.deepEqual(after.projects, before.projects);
  assert.deepEqual(after.checklist, before.checklist);
  assert.equal(after.id, before.id);
  assert.equal(after.name, before.name);
});

test('patchWorkspace: partial branding merge leaves unspecified branding fields untouched', () => {
  const v1 = createWorkspace('', 'acme', 'Acme Co');
  const v2 = patchWorkspace(v1, 'acme', { branding: { primary_color: '#123456' } });
  const afterFirst = getWorkspace(v2, 'acme');
  assert.equal(afterFirst.branding.primary_color, '#123456');
  assert.equal(afterFirst.branding.logo_ref, null);

  const v3 = patchWorkspace(v2, 'acme', { branding: { logo_ref: 'assets/logo.svg' } });
  const afterSecond = getWorkspace(v3, 'acme');
  assert.equal(afterSecond.branding.logo_ref, 'assets/logo.svg');
  // primary_color set by the FIRST patch survives the SECOND -- proves this
  // is a true partial merge into branding, not a wholesale replace.
  assert.equal(afterSecond.branding.primary_color, '#123456');
});

test('patchWorkspace: partial vision merge leaves unspecified vision fields untouched', () => {
  const v1 = createWorkspace('', 'acme', 'Acme Co');
  const v2 = patchWorkspace(v1, 'acme', { vision: { goal: 'Ship the thing' } });
  const entry = getWorkspace(v2, 'acme');
  assert.equal(entry.vision.goal, 'Ship the thing');
  assert.equal(entry.vision.audience, 'unknown');
  assert.equal(entry.vision.expected_scale, 'unknown');
  assert.equal(entry.vision.pain_points, 'unknown');
});

test('patchWorkspace: multiple sub-objects in one call each partial-merge independently', () => {
  const v1 = createWorkspace('', 'acme', 'Acme Co', { description: 'original' });
  const v2 = patchWorkspace(v1, 'acme', {
    metadata: { description: 'new' },
    branding: { logo_ref: 'assets/logo.svg' }
  });
  const entry = getWorkspace(v2, 'acme');
  assert.equal(entry.metadata.description, 'new');
  assert.equal(entry.branding.logo_ref, 'assets/logo.svg');
  assert.equal(entry.branding.primary_color, null);
  // vision untouched entirely (omitted from this patch call).
  assert.deepEqual(entry.vision, {
    goal: 'unknown',
    audience: 'unknown',
    expected_scale: 'unknown',
    pain_points: 'unknown'
  });
});

test('patchWorkspace: projects/checklist keys in updates are silently ignored, never mutated', () => {
  const v1 = addProjectToWorkspace(createWorkspace('', 'acme', 'Acme Co'), 'acme', 'mdostal/repo-a');
  const before = getWorkspace(v1, 'acme');

  const v2 = patchWorkspace(v1, 'acme', {
    projects: ['mdostal/should-not-be-added'],
    checklist: { has_adapters: 'done' },
    metadata: { description: 'new' }
  });
  const after = getWorkspace(v2, 'acme');

  assert.equal(after.metadata.description, 'new');
  assert.deepEqual(after.projects, before.projects);
  assert.deepEqual(after.checklist, before.checklist);
});

test('patchWorkspace: an empty updates object is a no-op, not a field-clearing operation', () => {
  const v1 = createWorkspace('', 'acme', 'Acme Co', { description: 'original' });
  const before = getWorkspace(v1, 'acme');
  const v2 = patchWorkspace(v1, 'acme', {});
  assert.deepEqual(getWorkspace(v2, 'acme'), before);
});

test('patchWorkspace: throws a clear error on an unknown workspace id', () => {
  const v1 = createWorkspace('', 'acme', 'Acme Co');
  assert.throws(() => patchWorkspace(v1, 'does-not-exist', { metadata: { description: 'x' } }), /does-not-exist/);
});

test('patchWorkspace: throws on an unknown id even when manifestText is empty/malformed', () => {
  assert.throws(() => patchWorkspace('', 'does-not-exist', { metadata: {} }), /does-not-exist/);
  assert.throws(() => patchWorkspace('not: valid: yaml: [', 'does-not-exist', {}), /does-not-exist/);
});
