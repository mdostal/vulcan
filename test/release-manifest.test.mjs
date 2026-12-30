// su-01 (PANT-4436): the self-update standard's release manifest and update
// status, lib/release-manifest.mjs and schemas/*.v1.json.
import './helpers/isolate-vulcan-home.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  RELEASE_KINDS,
  RELEASE_REASONS,
  RELEASE_REQUIRED_FIELDS,
  RELEASE_SCHEMA,
  STATUS_REASONS,
  STATUS_REQUIRED_FIELDS,
  UPDATE_HOWS,
  UPDATE_OUTCOMES,
  UPDATE_STATUS_SCHEMA,
  compareVersions,
  validateReleaseManifest,
  validateUpdateStatus
} from '../lib/release-manifest.mjs';

const readJson = (rel) => JSON.parse(fs.readFileSync(new URL(rel, import.meta.url), 'utf8'));
const releaseSchema = readJson('../schemas/release.v1.json');
const statusSchema = readJson('../schemas/update-status.v1.json');

const HEX64 = 'ab'.repeat(32);

/**
 * A manifest exactly as Sosia's scripts/release writes it (mdostal/sosia
 * src/app/update.ts `Manifest`, scripts/release): no surface, no migrations,
 * no checks.gate_run, the full commit id, checks.steps ['verify'].
 */
function sosiaManifest(over = {}) {
  return {
    schema: 'pantheon.release/v1',
    product: 'mdostal/sosia',
    version: '0.4.0',
    kind: 'easy',
    commit: '0123456789abcdef0123456789abcdef01234567',
    summary: 'Answers cite their source.',
    changes: ['Answers cite their source.'],
    breaks: [],
    min_from: '0.1.0',
    data_reversible: true,
    checks: { gate: 'passed', steps: ['verify'] },
    breaking_versions: [],
    files: [{ name: 'sosia-0.4.0.tgz', sha256: HEX64, size: 12345 }],
    ...over
  };
}

/** Sosia's breaking release: describeCommits() breaks, its own version pushed onto breaking_versions. */
function sosiaBreaking(over = {}) {
  return sosiaManifest({
    version: '0.5.0',
    kind: 'breaking',
    data_reversible: false,
    breaks: [{ area: 'behaviour', what: 'feat!: drop the old store', plain: 'drop the old store' }],
    breaking_versions: ['0.2.0', '0.5.0'],
    ...over
  });
}

/** The plan's full example, every optional field included. */
function fullManifest() {
  return {
    schema: 'pantheon.release/v1',
    product: 'mdostal/gigradar',
    version: '1.8.0',
    kind: 'breaking',
    commit: '9f2c1e4',
    summary: 'Faster scans and a new inbox view.',
    changes: ['Scans run in parallel.', 'New inbox view.'],
    breaks: [
      {
        area: 'config',
        what: 'scan.threads is now scan.workers',
        plain: 'Your custom scan speed setting will be reset.'
      }
    ],
    min_from: '1.5.0',
    data_reversible: false,
    checks: { gate: 'passed', steps: ['verify', 'release-guard'], gate_run: 'gate-2026-12-30-01' },
    breaking_versions: ['1.2.0', '1.8.0'],
    files: [{ name: 'gigradar-1.8.0.tgz', sha256: HEX64, size: 1234567 }],
    migrations: ['0012_inbox'],
    surface: 'surface.json'
  };
}

function fullStatus(over = {}) {
  return {
    schema: 'pantheon.update-status/v1',
    updates: 'on',
    installed: '1.7.2',
    latest: '1.8.0',
    latest_kind: 'breaking',
    merged: 'dev@4b1d0aa',
    last_result: {
      at: '2026-12-28T10:00:00Z',
      from: '1.7.1',
      to: '1.7.2',
      outcome: 'ok',
      how: 'auto'
    },
    notice: { version: '1.7.2', summary: 'Faster scans.', shown: false },
    restore_point: {
      version: '1.7.1',
      taken_at: '2026-12-28T09:59:12Z',
      expires_at: '2027-01-11T09:59:12Z'
    },
    ...over
  };
}

const reasons = (result) => result.errors.map((e) => e.reason);

function assertRejected(result, reason, path) {
  assert.equal(result.valid, false, `expected rejection with ${reason}`);
  const hit = result.errors.find((e) => e.reason === reason);
  assert.ok(hit, `expected reason ${reason}, got ${JSON.stringify(result.errors)}`);
  if (path !== undefined) assert.equal(hit.path, path);
  assert.ok(RELEASE_REASONS.includes(reason) || STATUS_REASONS.includes(reason));
  assert.equal(typeof hit.message, 'string');
}

// ---------------------------------------------------------------------------
// Release manifest
// ---------------------------------------------------------------------------

test("a manifest of Sosia's shape is valid v1 as it is (grill G3)", () => {
  const m = sosiaManifest();
  assert.equal(m.surface, undefined);
  assert.equal(m.migrations, undefined);
  assert.equal(m.checks.gate_run, undefined);
  assert.deepEqual(validateReleaseManifest(m), { valid: true, errors: [] });
  assert.deepEqual(validateReleaseManifest(sosiaBreaking()), { valid: true, errors: [] });
});

test("Sosia's signed bytes parse back to a valid manifest", () => {
  // Sosia's signManifest() signs JSON.stringify(manifest, null, 2) + '\n'.
  const bytes = Buffer.from(`${JSON.stringify(sosiaManifest(), null, 2)}\n`);
  assert.equal(validateReleaseManifest(JSON.parse(bytes.toString('utf8'))).valid, true);
});

test('the full plan example, with every optional field, is valid', () => {
  assert.deepEqual(validateReleaseManifest(fullManifest()), { valid: true, errors: [] });
});

test('unknown top-level fields are ignored, so an older reader keeps working', () => {
  assert.equal(validateReleaseManifest(sosiaManifest({ later_field: { x: 1 } })).valid, true);
});

test("kind 'breaking' with empty breaks is rejected: breaking_without_breaks", () => {
  assertRejected(
    validateReleaseManifest(sosiaBreaking({ breaks: [] })),
    'breaking_without_breaks',
    'breaks'
  );
});

test('a bad kind is rejected: bad_kind', () => {
  for (const kind of ['minor', 'Easy', '', null, 1]) {
    assertRejected(validateReleaseManifest(sosiaManifest({ kind })), 'bad_kind', 'kind');
  }
});

test('a file entry without a 64-hex sha256 is rejected: bad_file_sha256', () => {
  const cases = [
    undefined,
    'ab'.repeat(31),
    'ab'.repeat(33),
    'AB'.repeat(32),
    'zz'.repeat(32),
    `sha256:${HEX64}`
  ];
  for (const sha256 of cases) {
    const file = { name: 'x.tgz', size: 1 };
    if (sha256 !== undefined) file.sha256 = sha256;
    assertRejected(
      validateReleaseManifest(sosiaManifest({ files: [file] })),
      'bad_file_sha256',
      'files[0].sha256'
    );
  }
});

test('every required field missing is named', () => {
  for (const field of RELEASE_REQUIRED_FIELDS) {
    const m = sosiaManifest();
    delete m[field];
    assertRejected(validateReleaseManifest(m), 'missing_field', field);
  }
});

test('a break without a plain sentence is rejected', () => {
  const breaks = [{ area: 'config', what: 'x renamed', plain: '  ' }];
  assertRejected(validateReleaseManifest(sosiaBreaking({ breaks })), 'bad_break', 'breaks[0]');
});

test('checks.gate other than passed is rejected', () => {
  const checks = { gate: 'failed', steps: ['verify'] };
  assertRejected(
    validateReleaseManifest(sosiaManifest({ checks })),
    'gate_not_passed',
    'checks.gate'
  );
});

test('cross-field rules: min_from, breaking_versions and the release itself', () => {
  assertRejected(
    validateReleaseManifest(sosiaManifest({ min_from: '0.9.0' })),
    'min_from_after_version'
  );
  assertRejected(
    validateReleaseManifest(sosiaManifest({ breaking_versions: ['1.0.0'] })),
    'breaking_version_after_version',
    'breaking_versions[0]'
  );
  assertRejected(
    validateReleaseManifest(sosiaBreaking({ breaking_versions: ['0.2.0'] })),
    'breaking_not_listed'
  );
  assertRejected(
    validateReleaseManifest(sosiaManifest({ breaking_versions: ['v0.2.0'] })),
    'bad_breaking_versions'
  );
});

test('files: at least one, plain unique names, whole sizes', () => {
  assertRejected(validateReleaseManifest(sosiaManifest({ files: [] })), 'no_files');
  for (const name of ['../evil.tgz', 'a/b.tgz', 'a\\b.tgz', '..', '.', '', ' ']) {
    const files = [{ name, sha256: HEX64, size: 1 }];
    assertRejected(
      validateReleaseManifest(sosiaManifest({ files })),
      'bad_file_name',
      'files[0].name'
    );
  }
  const twice = [
    { name: 'a.tgz', sha256: HEX64, size: 1 },
    { name: 'a.tgz', sha256: HEX64, size: 1 }
  ];
  assertRejected(validateReleaseManifest(sosiaManifest({ files: twice })), 'duplicate_file');
  for (const size of [-1, 1.5, '1', null]) {
    const files = [{ name: 'a.tgz', sha256: HEX64, size }];
    assertRejected(
      validateReleaseManifest(sosiaManifest({ files })),
      'bad_file_size',
      'files[0].size'
    );
  }
});

test('other bad fields are each named', () => {
  const cases = [
    [{ schema: 'pantheon.release/v2' }, 'bad_schema'],
    [{ product: 'sosia' }, 'bad_product'],
    [{ version: '1.2' }, 'bad_version'],
    [{ commit: 'HEAD' }, 'bad_commit'],
    [{ summary: 3 }, 'bad_summary'],
    [{ changes: 'one' }, 'bad_changes'],
    [{ breaks: {} }, 'bad_breaks'],
    [{ min_from: 'latest' }, 'bad_min_from'],
    [{ data_reversible: 'yes' }, 'bad_data_reversible'],
    [{ checks: [] }, 'bad_checks'],
    [{ checks: { gate: 'passed' } }, 'bad_checks_steps'],
    [{ checks: { gate: 'passed', steps: [], gate_run: '' } }, 'bad_gate_run'],
    [{ files: 'x.tgz' }, 'bad_files'],
    [{ migrations: [1] }, 'bad_migrations'],
    [{ surface: '' }, 'bad_surface']
  ];
  for (const [over, reason] of cases) {
    assertRejected(validateReleaseManifest(sosiaManifest(over)), reason);
  }
});

test('the product option refuses a manifest for another product', () => {
  const r = validateReleaseManifest(sosiaManifest(), { product: 'mdostal/gigradar' });
  assertRejected(r, 'other_product', 'product');
  assert.equal(validateReleaseManifest(sosiaManifest(), { product: 'mdostal/sosia' }).valid, true);
});

test('non-objects are rejected without throwing', () => {
  for (const doc of [null, undefined, 'x', 1, [], true]) {
    assertRejected(validateReleaseManifest(doc), 'not_object');
    assertRejected(validateUpdateStatus(doc), 'not_object');
  }
});

test('every problem is reported, not just the first', () => {
  const r = validateReleaseManifest(sosiaManifest({ kind: 'minor', version: 'x', files: [{}] }));
  assert.ok(reasons(r).includes('bad_kind'));
  assert.ok(reasons(r).includes('bad_version'));
  assert.ok(reasons(r).includes('bad_file_sha256'));
});

test('compareVersions orders numerically', () => {
  assert.ok(compareVersions('1.10.0', '1.9.9') > 0);
  assert.equal(compareVersions('2.0.0', '2.0.0'), 0);
  assert.ok(compareVersions('0.1.0', '0.2.0') < 0);
  assert.throws(() => compareVersions('1.0', '1.0.0'), TypeError);
});

// ---------------------------------------------------------------------------
// Update status
// ---------------------------------------------------------------------------

test('a status with updates, installed, latest, last_result.outcome, notice and restore_point is valid', () => {
  assert.deepEqual(validateUpdateStatus(fullStatus()), { valid: true, errors: [] });
  for (const outcome of UPDATE_OUTCOMES) {
    for (const how of UPDATE_HOWS) {
      const last_result = { ...fullStatus().last_result, outcome, how };
      assert.equal(
        validateUpdateStatus(fullStatus({ last_result })).valid,
        true,
        `${outcome}/${how}`
      );
    }
  }
});

test('an unknown outcome is rejected: bad_outcome', () => {
  for (const outcome of ['success', 'rolledback', '', null, undefined]) {
    const last_result = { ...fullStatus().last_result, outcome };
    assertRejected(
      validateUpdateStatus(fullStatus({ last_result })),
      'bad_outcome',
      'last_result.outcome'
    );
  }
});

test('a fresh install: off, never looked, nothing to say, no restore point', () => {
  const fresh = {
    schema: 'pantheon.update-status/v1',
    updates: 'off',
    installed: '0.1.0',
    latest: null,
    last_result: null,
    notice: null,
    restore_point: null
  };
  assert.deepEqual(validateUpdateStatus(fresh), { valid: true, errors: [] });
});

test('every required status key missing is named', () => {
  for (const field of STATUS_REQUIRED_FIELDS) {
    const s = fullStatus();
    delete s[field];
    assertRejected(validateUpdateStatus(s), 'missing_field', field);
  }
});

test('other bad status fields are each named', () => {
  const lr = fullStatus().last_result;
  const rp = fullStatus().restore_point;
  const cases = [
    [{ schema: 'pantheon.update-status/v2' }, 'bad_schema'],
    [{ updates: true }, 'bad_updates'],
    [{ installed: 'latest' }, 'bad_installed'],
    [{ latest: '1.8' }, 'bad_latest'],
    [{ latest_kind: 'minor' }, 'bad_latest_kind'],
    [{ merged: '' }, 'bad_merged'],
    [{ last_result: 'ok' }, 'bad_last_result'],
    [{ last_result: { ...lr, from: '1' } }, 'bad_last_result'],
    [{ last_result: { ...lr, how: 'manual' } }, 'bad_how'],
    [{ last_result: { ...lr, at: 'yesterday' } }, 'bad_time'],
    [{ last_result: { ...lr, at: '2026-12-28 10:00:00' } }, 'bad_time'],
    [{ notice: { version: '1.7.2', summary: 'x' } }, 'bad_notice'],
    [{ notice: { version: '1.7.2', summary: 'x', shown: 'no' } }, 'bad_notice'],
    [{ restore_point: { ...rp, version: 'old' } }, 'bad_restore_point'],
    [{ restore_point: 'yes' }, 'bad_restore_point'],
    [{ restore_point: { ...rp, taken_at: 'now' } }, 'bad_time'],
    [
      { restore_point: { ...rp, expires_at: '2026-12-01T00:00:00Z' } },
      'restore_point_expires_before_taken'
    ]
  ];
  for (const [over, reason] of cases) {
    assertRejected(validateUpdateStatus(fullStatus(over)), reason);
  }
});

// ---------------------------------------------------------------------------
// The JSON Schemas say the same thing as the validators
// ---------------------------------------------------------------------------

test('schemas/release.v1.json agrees with validateReleaseManifest', () => {
  assert.equal(releaseSchema.title, RELEASE_SCHEMA);
  assert.equal(releaseSchema.properties.schema.const, RELEASE_SCHEMA);
  assert.deepEqual([...releaseSchema.required].sort(), [...RELEASE_REQUIRED_FIELDS].sort());
  assert.deepEqual(releaseSchema.properties.kind.enum, [...RELEASE_KINDS]);
  for (const optional of ['migrations', 'surface']) {
    assert.ok(releaseSchema.properties[optional]);
    assert.ok(!releaseSchema.required.includes(optional));
  }
  assert.deepEqual(releaseSchema.properties.checks.required, ['gate', 'steps']);
  assert.equal(releaseSchema.properties.checks.properties.gate.const, 'passed');
  const file = releaseSchema.properties.files.items;
  assert.deepEqual(file.required, ['name', 'sha256', 'size']);
  assert.equal(file.properties.sha256.pattern, '^[0-9a-f]{64}$');
  assert.equal(releaseSchema.allOf[0].then.properties.breaks.minItems, 1);
  // The file-name pattern refuses what the validator refuses.
  const name = new RegExp(file.properties.name.pattern);
  for (const bad of ['../evil.tgz', 'a/b', 'a\\b', '..', '.', '', ' '])
    assert.equal(name.test(bad), false, bad);
  for (const good of ['sosia-0.4.0.tgz', 'release.json', 'a b.zip'])
    assert.equal(name.test(good), true, good);
});

test('schemas/update-status.v1.json agrees with validateUpdateStatus', () => {
  assert.equal(statusSchema.title, UPDATE_STATUS_SCHEMA);
  assert.equal(statusSchema.properties.schema.const, UPDATE_STATUS_SCHEMA);
  assert.deepEqual([...statusSchema.required].sort(), [...STATUS_REQUIRED_FIELDS].sort());
  const lr = statusSchema.properties.last_result.oneOf[1];
  assert.deepEqual(lr.properties.outcome.enum, [...UPDATE_OUTCOMES]);
  assert.deepEqual(lr.properties.how.enum, [...UPDATE_HOWS]);
  assert.deepEqual(statusSchema.properties.updates.enum, ['on', 'off']);
  assert.deepEqual(statusSchema.properties.notice.oneOf[1].required, [
    'version',
    'summary',
    'shown'
  ]);
  assert.deepEqual(statusSchema.properties.restore_point.oneOf[1].required, [
    'version',
    'taken_at',
    'expires_at'
  ]);
});

// ---------------------------------------------------------------------------
// docs/self-update.md states the standard (AC 1)
// ---------------------------------------------------------------------------

test('docs/self-update.md states every part of the standard', () => {
  const doc = fs.readFileSync(new URL('../docs/self-update.md', import.meta.url), 'utf8');
  const must = [
    RELEASE_SCHEMA,
    UPDATE_STATUS_SCHEMA,
    ...RELEASE_REQUIRED_FIELDS.map((f) => `\`${f}\``),
    'Ed25519',
    'release.json.sig',
    'breaking_versions',
    'release-guard',
    'busy()',
    'idle',
    'updates: false',
    '`notice`',
    '14 days',
    'D7',
    '/.well-known/pantheon-update',
    'update-status.json',
    'rolled_back'
  ];
  for (const needle of must) assert.ok(doc.includes(needle), `docs/self-update.md lacks ${needle}`);
  const nav = fs.readFileSync(new URL('../mkdocs.yml', import.meta.url), 'utf8');
  assert.ok(nav.includes('self-update.md'), 'mkdocs.yml nav lacks docs/self-update.md');
});
