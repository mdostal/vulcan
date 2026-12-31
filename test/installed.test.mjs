import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INSTALLED_POINTS,
  INSTALL_TESTS_DIR,
  INSTALL_TEST_STEPS,
  GAP_ISSUE_PREFIX,
  fileInstalledGapIssues,
  formatInstalled,
  formatInstalledTable,
  installedGapIssue,
  installedScaffold,
  newestPerPlatform,
  packagesFor,
  probeInstalled,
  readInstallRecord,
  readInstalled,
  runInstalledCheck
} from '../lib/installed.mjs';

const allPass = () => Object.fromEntries(INSTALL_TEST_STEPS.map((s) => [s.key, 'pass']));
const record = (over = {}) => ({
  date: '2026-12-30',
  platform: 'linux',
  clean_system: true,
  version: '1.4.0',
  from_version: '1.3.0',
  steps: allPass(),
  ...over
});
const okRelease = {
  state: 'ok',
  tag: 'v1.4.0',
  packages: packagesFor(['app_1.4.0_amd64.AppImage', 'app_1.4.0_aarch64.dmg'])
};
const records = (...docs) => ({
  state: 'ok',
  list: docs.map((d, i) => ({ ...readInstallRecord(d), file: `${i}.yaml` }))
});
const status = (res, key) => res.points.find((p) => p.key === key).status;

test('seven points, in order', () => {
  assert.equal(INSTALLED_POINTS.length, 7);
  assert.deepEqual(
    Object.keys(installedScaffold()),
    INSTALLED_POINTS.map((p) => p.key)
  );
  for (const p of INSTALLED_POINTS) {
    for (const s of p.steps)
      assert.ok(
        INSTALL_TEST_STEPS.some((x) => x.key === s),
        s
      );
  }
});

test('packagesFor sorts release assets by platform and ignores signatures and manifests', () => {
  const p = packagesFor([
    'a_1.0_amd64.AppImage',
    'a_1.0_amd64.deb',
    'a_1.0_aarch64.dmg',
    'a_1.0_aarch64.app.tar.gz',
    'a_1.0_aarch64.app.tar.gz.sig',
    'a_1.0_x64-setup.exe',
    'latest.json',
    'source.zip'
  ]);
  assert.deepEqual(p.linux, ['a_1.0_amd64.AppImage', 'a_1.0_amd64.deb']);
  assert.deepEqual(p.macos, ['a_1.0_aarch64.dmg', 'a_1.0_aarch64.app.tar.gz']);
  assert.deepEqual(p.windows, ['a_1.0_x64-setup.exe']);
});

test('readInstallRecord refuses a record that cannot be evidence', () => {
  assert.equal(readInstallRecord(record()).ok, true);
  assert.match(readInstallRecord(record({ platform: 'beos' })).why, /platform/);
  assert.match(readInstallRecord(record({ date: 'yesterday' })).why, /date/);
  assert.match(readInstallRecord(record({ clean_system: false })).why, /clean_system/);
  assert.match(readInstallRecord(record({ version: '' })).why, /version/);
  assert.equal(readInstallRecord(null).ok, false);
});

test('readInstallRecord: missing and failed steps; update without from_version fails', () => {
  const r = readInstallRecord(
    record({
      from_version: '',
      steps: { ...allPass(), login_start: 'fail', single_instance: null }
    })
  );
  assert.equal(r.steps.login_start, 'fail');
  assert.equal(r.steps.single_instance, 'missing');
  assert.equal(r.steps.update, 'fail');
});

test('newestPerPlatform takes the latest date per platform and skips bad records', () => {
  const best = newestPerPlatform([
    { ...readInstallRecord(record({ date: '2026-12-01' })), file: 'a' },
    { ...readInstallRecord(record({ date: '2026-12-20', version: '2.0' })), file: 'b' },
    { ok: false, why: 'x', file: 'c' }
  ]);
  assert.equal(best.linux.version, '2.0');
  assert.equal(best.macos, undefined);
});

test('proven needs a release with Linux and macOS packages and passing records on both', () => {
  const res = readInstalled(
    { kind: 'product' },
    { release: okRelease, records: records(record(), record({ platform: 'macos' })) }
  );
  assert.equal(res.proven, true);
  assert.ok(res.points.every((p) => p.status === 'proven'));
  assert.match(res.points[0].detail, /linux 2026-12-30 \(1\.4\.0\), macos 2026-12-30/);
});

test('one platform tested is not proven; a declaration then reads declared, not checked', () => {
  const evidence = { release: okRelease, records: records(record()) };
  const bare = readInstalled({}, evidence);
  assert.equal(status(bare, 'stays'), 'missing');
  assert.match(bare.points[1].detail, /not declared; no install test on macos/);
  const said = readInstalled({ installed: { stays: 'tray + autostart plugin' } }, evidence);
  assert.equal(status(said, 'stays'), 'declared');
  assert.match(said.points[1].detail, /^declared, not checked; tray \+ autostart plugin/);
});

test('a failed step on one platform leaves only its points unproven', () => {
  const mac = record({ platform: 'macos', steps: { ...allPass(), finds_others: 'fail' } });
  const res = readInstalled({}, { release: okRelease, records: records(record(), mac) });
  assert.equal(status(res, 'finds_others'), 'missing');
  assert.match(
    res.points.find((p) => p.key === 'finds_others').detail,
    /macos 2026-12-30: finds_others fail/
  );
  assert.equal(status(res, 'real_app'), 'proven');
  assert.equal(res.proven, false);
});

test('every point requires both packages alongside the records', () => {
  const macOnly = { state: 'ok', tag: 'v1', packages: packagesFor(['a.dmg']) };
  const res = readInstalled(
    {},
    { release: macOnly, records: records(record(), record({ platform: 'macos' })) }
  );
  assert.equal(status(res, 'real_app'), 'missing');
  assert.match(res.points[0].detail, /release v1 has no package for linux/);
  assert.ok(res.points.every((p) => p.status === 'missing'));
  const none = readInstalled({}, { release: { state: 'missing' }, records: { state: 'missing' } });
  assert.match(none.points[0].detail, /no release; no install test on linux, macos/);
});

test('planned and no stay missing, with what was said', () => {
  const res = readInstalled(
    { installed: { stays: 'planned: X-1', finds_others: 'no' } },
    { release: { state: 'missing' }, records: { state: 'missing' } }
  );
  assert.match(res.points.find((p) => p.key === 'stays').detail, /^planned: X-1/);
  assert.match(res.points.find((p) => p.key === 'finds_others').detail, /^declared not met/);
});

test('an unread source is unknown, never missing; a declaration still reads declared', () => {
  const res = readInstalled(
    { installed: { stays: true } },
    {
      release: { state: 'unknown', why: 'GitHub rate limit' },
      records: { state: 'unknown', why: 'timed out' }
    }
  );
  assert.equal(status(res, 'real_app'), 'unknown');
  assert.match(res.points[0].detail, /release not read: GitHub rate limit/);
  assert.equal(status(res, 'stays'), 'declared');
});

test('a library or tool with a reason is exempt; without one it is read like a product', () => {
  const ex = readInstalled({ kind: 'library', product_standard: { exempt_reason: 'parser' } }, {});
  assert.equal(ex.exempt, true);
  assert.ok(ex.points.every((p) => p.status === 'exempt'));
  assert.equal(formatInstalled(ex), 'installed: exempt (library: parser)');
  const noReason = readInstalled(
    { kind: 'tool' },
    { release: { state: 'missing' }, records: { state: 'missing' } }
  );
  assert.equal(noReason.exempt, false);
  assert.equal(status(noReason, 'real_app'), 'missing');
});

// A fake gh over an in-memory repo: profile, install-test files, latest release.
function fakeGh({ profile = null, files = {}, assets = null, fail = null } = {}) {
  const b64 = (s) => Buffer.from(s).toString('base64');
  const sha = 'a'.repeat(40);
  const calls = [];
  const run = (cmd, args) => {
    calls.push(args.join(' '));
    const target = args[1];
    if (fail && fail.test(target)) return { code: 1, stderr: 'HTTP 403: forbidden' };
    if (target.includes('/commits/')) return { code: 0, stdout: sha };
    if (target.endsWith('/releases/latest')) {
      if (!assets) return { code: 1, stderr: 'HTTP 404: Not Found' };
      return { code: 0, stdout: ['v1.4.0', ...assets].join('\n') };
    }
    if (target.includes(`contents/${INSTALL_TESTS_DIR}?`)) {
      const names = Object.keys(files);
      if (!names.length) return { code: 1, stderr: 'HTTP 404: Not Found' };
      return { code: 0, stdout: names.join('\n') };
    }
    const m = target.match(/contents\/(.+)\?ref=/);
    const rel = m && decodeURIComponent(m[1]);
    const text = rel === '.pHive/project-profile.yaml' ? profile : files[rel?.split('/').pop()];
    if (text === null || text === undefined) return { code: 1, stderr: 'HTTP 404: Not Found' };
    return { code: 0, stdout: `file ${Buffer.byteLength(text)} ${sha} ${b64(text)}` };
  };
  return { run, calls };
}

const recYaml = (platform) =>
  `date: "2026-12-30"\nplatform: ${platform}\nclean_system: true\nversion: "1.4.0"\nfrom_version: "1.3.0"\nsteps:\n` +
  INSTALL_TEST_STEPS.map((s) => `  ${s.key}: pass\n`).join('');

test('probeInstalled reads profile, records and release through gh, GETs only', () => {
  const { run, calls } = fakeGh({
    profile: 'kind: product\n',
    files: {
      '2026-12-30-linux.yaml': recYaml('linux'),
      '2026-12-30-macos.yaml': recYaml('macos'),
      'README.md': 'x'
    },
    assets: ['a.AppImage', 'a.dmg']
  });
  const res = probeInstalled(run, { slug: 'acme/widget', ref: 'dev' });
  assert.equal(res.profile, 'present');
  assert.equal(res.proven, true);
  assert.ok(
    calls.every((c) => c.startsWith('api ') && !/-X|--method|POST|PATCH|PUT|DELETE/.test(c))
  );
  assert.ok(!calls.some((c) => c.includes('README.md')));
});

test('probeInstalled: bad records are listed and not counted', () => {
  const { run } = fakeGh({
    profile: 'kind: product\n',
    files: { 'a.yaml': 'platform: linux\n', 'b.yaml': ': : :' },
    assets: ['a.AppImage', 'a.dmg']
  });
  const res = probeInstalled(run, { slug: 'acme/widget', ref: 'dev' });
  assert.equal(res.badRecords.length, 2);
  assert.match(formatInstalled(res), /records not counted: a\.yaml: date must be YYYY-MM-DD/);
  assert.equal(res.points[1].status, 'missing');
});

test('probeInstalled: an unreadable profile makes gaps unknown (an exemption may hide there)', () => {
  const { run } = fakeGh({ fail: /project-profile/ });
  const res = probeInstalled(run, { slug: 'acme/widget', ref: 'dev' });
  assert.equal(res.profile, 'probe failed');
  assert.ok(res.points.every((p) => p.status === 'unknown'));
  const missing = probeInstalled(fakeGh({}).run, { slug: 'acme/widget', ref: 'dev' });
  assert.equal(missing.profile, 'missing');
  assert.equal(missing.points[0].status, 'missing');
});

test('runInstalledCheck counts statuses and resolves the branch only when not known', () => {
  const { run } = fakeGh({ profile: 'kind: library\nproduct_standard:\n  exempt_reason: lib\n' });
  const resolved = [];
  const rep = runInstalledCheck({
    repos: [{ slug: 'acme/a', workingBranch: 'development' }, { slug: 'acme/b' }],
    run,
    resolveBranch: (_r, slug) => (resolved.push(slug), 'dev')
  });
  assert.deepEqual(resolved, ['acme/b']);
  assert.equal(rep.rows[0].ref, 'development');
  assert.equal(rep.counts.exempt, 14);
  const table = formatInstalledTable(rep.rows);
  assert.match(table, /^\| Repo \| real app \| stays \|/);
  assert.match(table, /\| acme\/a \| exempt \| exempt/);
});

test('installedGapIssue names each missing or unproven piece; none for proven or exempt', () => {
  const res = readInstalled(
    { installed: { stays: 'tray' } },
    {
      release: okRelease,
      records: records(
        record({ steps: { ...allPass(), finds_others: 'fail' } }),
        record({ platform: 'macos' })
      )
    }
  );
  const issue = installedGapIssue('acme/widget', res);
  assert.equal(issue.title, 'Install gaps: finds others');
  assert.match(issue.body, /\*\*finds others\*\* \(missing\)/);
  const declared = installedGapIssue(
    'acme/widget',
    readInstalled(
      { installed: { stays: 'tray' } },
      { release: { state: 'missing' }, records: { state: 'missing' } }
    )
  );
  assert.match(declared.title, /stays/);
  assert.match(declared.body, /\*\*stays\*\* \(declared\)/);
  assert.equal(
    installedGapIssue(
      'a/b',
      readInstalled({ kind: 'tool', product_standard: { exempt_reason: 'x' } })
    ),
    null
  );
  const proven = readInstalled(
    {},
    { release: okRelease, records: records(record(), record({ platform: 'macos' })) }
  );
  assert.equal(installedGapIssue('a/b', proven), null);
});

test('fileInstalledGapIssues files once, skips repos with an open one, and refuses on unknown', () => {
  const gap = readInstalled({}, { release: { state: 'missing' }, records: { state: 'missing' } });
  const unk = readInstalled(
    {},
    { release: { state: 'unknown', why: 'x' }, records: { state: 'unknown', why: 'x' } }
  );
  const ex = readInstalled({ kind: 'tool', product_standard: { exempt_reason: 'cli' } });
  const calls = [];
  const run = (cmd, args) => {
    calls.push(args.slice(0, 4).join(' '));
    if (args[0] === 'issue' && args[1] === 'list') {
      return args[3] === 'acme/old'
        ? {
            code: 0,
            stdout: JSON.stringify([{ title: 'Install gaps: stays', url: 'u1' }])
          }
        : { code: 0, stdout: '[]' };
    }
    return { code: 0, stdout: 'https://github.com/acme/new/issues/9\n' };
  };
  const rows = [
    { slug: 'acme/new', installed: gap },
    { slug: 'acme/old', installed: gap },
    { slug: 'acme/unk', installed: unk },
    { slug: 'acme/tool', installed: ex }
  ];
  const dry = fileInstalledGapIssues(rows, { run, dry: true });
  assert.deepEqual(
    dry.map((d) => d.action),
    ['would file', 'exists', 'failed', 'none']
  );
  assert.ok(!calls.some((c) => c.startsWith('issue create')));
  const res = fileInstalledGapIssues(rows, { run });
  assert.equal(res[0].action, 'filed');
  assert.equal(res[0].url, 'https://github.com/acme/new/issues/9');
  assert.equal(calls.filter((c) => c.startsWith('issue create')).length, 1);
  assert.ok(installedGapIssue('acme/new', gap).title.startsWith(GAP_ISSUE_PREFIX));
});

test('invalid dates and reinstalling the same version cannot prove an upgrade', () => {
  assert.equal(readInstallRecord(record({ date: '2026-02-30' })).ok, false);
  assert.equal(readInstallRecord(record({ from_version: 'v1.4.0' })).steps.update, 'fail');
});

test('inaccessible branches, broken profiles and partial reads cannot trigger issues', () => {
  for (const opts of [
    { fail: /commits/ },
    { profile: ': : :' },
    { profile: 'kind: product', files: { 'a.yaml': recYaml('linux') }, fail: /a\.yaml/ }
  ]) {
    const installed = probeInstalled(fakeGh(opts).run, { slug: 'acme/widget' });
    assert.ok(installed.points.every((p) => p.status === 'unknown'));
    assert.equal(
      fileInstalledGapIssues([{ slug: 'acme/widget', installed }], { run: () => assert.fail() })[0]
        .action,
      'failed'
    );
  }
});
