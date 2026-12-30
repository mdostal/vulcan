import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';
import { maintain, formatMaintainReport } from '../lib/maintain.mjs';
import { runFleetCheck, formatFleetCheckReport } from '../lib/fleet-check.mjs';
import { updateFiles } from '../lib/update-contract.mjs';
import { checkUpdates, updateRegistry } from '../lib/update-checks.mjs';

const slug = 'acme/widget';
const sha = 'a'.repeat(40);
const files = updateFiles(slug, 'b'.repeat(40), {}, true);
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
files['update-key.pem'] = publicKey.export({ type: 'spki', format: 'pem' });
files['test/restore.test.mjs'] = 'test';
const body =
  JSON.stringify({ ...JSON.parse(files['release.json']), version: '1.10.0', commit: sha }) + '\n';
const signature = sign(null, Buffer.from(body), privateKey).toString('base64') + '\n';
const status = {
  schema: 'pantheon.update-status/v1',
  updates: 'on',
  installed: '1.10.0',
  latest: null,
  last_result: null,
  notice: null,
  restore_point: null
};
const find = (update, name) => update.checks.find((c) => c.check === 'update.' + name);

async function audit({
  repo = files,
  manifest = body,
  code = 200,
  ahead = 0,
  installed = status
} = {}) {
  const requests = [],
    comparisons = [];
  const run = (cmd, args) => {
    const target = args[1];
    const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
    if (cmd === 'gh' && args[0] === 'repo') return ok('{"name":"widget"}');
    if (target === 'repos/' + slug + '/branches') return ok('[{"name":"main"},{"name":"dev"}]');
    if (target?.startsWith('repos/' + slug + '/branches/')) return ok('dev');
    if (target?.includes('/contents/')) {
      const name = target.split('/contents/')[1].split('?')[0];
      if (Object.hasOwn(repo, name)) return ok(Buffer.from(repo[name]).toString('base64'));
    }
    if (target?.includes('/compare/')) {
      comparisons.push(args);
      return ok(String(ahead));
    }
    return { code: 1, stderr: 'HTTP 404', stdout: '' };
  };
  const updateRequest = async (url, opts) => {
    requests.push({ url, opts });
    return new Response(url.endsWith('.sig') ? signature : manifest, { status: code });
  };
  const report = await maintain(slug, { run, updateRequest, updateStatus: installed });
  return { report, update: report.update, requests, comparisons };
}

test('maintain names the scaffold for a missing manifest', async () => {
  const { update, report } = await audit({ repo: {} });
  assert.equal(find(update, 'manifest').fixable, true);
  assert.equal(find(update, 'manifest').step, 'scaffold-update-contract');
  assert.equal(find(update, 'config').step, 'scaffold-update-contract');
  assert.match(formatMaintainReport(report), /update.manifest: .*via scaffold-update-contract/);
});

test('an extra byte breaks the signature and prevents both lag checks', async () => {
  const { update, comparisons } = await audit({ manifest: body + ' ' });
  assert.equal(find(update, 'signed').state, 'fail');
  assert.equal(find(update, 'lag').state, 'unknown');
  assert.deepEqual(comparisons, []);
});

test('compare main with the published commit and installed version with the signed version', async () => {
  const { update, comparisons } = await audit({
    ahead: 3,
    installed: { ...status, installed: '1.9.0' }
  });
  assert.equal(find(update, 'signed').state, 'pass');
  assert.equal(find(update, 'release-lag').actual, 3);
  assert.equal(find(update, 'release-lag').state, 'fail');
  assert.equal(find(update, 'lag').state, 'fail');
  assert.deepEqual(comparisons, [
    ['api', 'repos/' + slug + '/compare/' + sha + '...main', '--jq', '.ahead_by']
  ]);
});

test('private release returns anonymous 404 with no credential fallback', async () => {
  const { requests, update } = await audit({ code: 404 });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].opts.credentials, 'omit');
  assert.equal(requests[0].opts.headers, undefined);
  assert.equal(
    requests[0].url,
    'https://github.com/acme/widget/releases/latest/download/release.json'
  );
  assert.equal(find(update, 'address').actual, 'HTTP 404');
  assert.equal(find(update, 'address').state, 'fail');
});

test('explicit exemptions skip network checks and retain the reason', async () => {
  const { report, requests } = await audit({
    repo: { 'update.config.json': '{"exempt":"library"}' }
  });
  assert.equal(requests.length, 0);
  assert.match(formatMaintainReport(report), /exempt \(library\)/);
  const registry = updateRegistry({ ok: true, entry: { exempt: 'tool' } });
  assert.equal(
    (await checkUpdates({ slug, registry, probe: { read: () => null } })).reason,
    'tool'
  );
});

test('all nine checks pass with a registered guard and reachable install', async () => {
  const registry = updateRegistry({
    ok: true,
    entry: { update_status_url: 'https://widget.local/.well-known/pantheon-update' },
    gateSteps: [{ step: 'release-guard', command: 'scripts/release-guard' }]
  });
  const result = await checkUpdates({
    slug,
    registry,
    probe: { read: (name) => files[name] },
    run: () => ({ code: 0, stdout: '0' }),
    request: async (url) =>
      new Response(
        url === registry.statusUrl
          ? JSON.stringify(status)
          : url.endsWith('.sig')
            ? signature
            : body
      )
  });
  assert.equal(result.checks.length, 9);
  assert.equal(result.state, 'pass', JSON.stringify(result.checks));
});

test('refuse private redirects, identify missing guard, key and restore test', async () => {
  const seen = [];
  const result = await checkUpdates({
    slug,
    registry: { guard: false },
    probe: { read: (name) => (name.endsWith('.json') ? files[name] : null) },
    request: async (url) => {
      seen.push(url);
      return Response.redirect('http://localhost/private');
    }
  });
  assert.equal(seen.length, 1);
  assert.equal(find(result, 'release-guard').step, 'register-gate-steps');
  for (const name of ['key', 'restore-test', 'address'])
    assert.equal(find(result, name).state, 'fail');
});

test('fleet includes updates for managed, exempt, excluded and unreadable rows', async () => {
  const repos = [
    { slug },
    { slug: 'acme/lib' },
    { slug: 'acme/skip', fleet: 'exclude' },
    { slug: 'acme/error' }
  ];
  const fleet = await runFleetCheck({
    repos,
    audit: () => ({ ok: true, missingItems: [] }),
    maintain: async (name) => {
      if (name === 'acme/error') throw Error('unavailable');
      return (
        await audit({ repo: name === slug ? {} : { 'update.config.json': '{"exempt":"library"}' } })
      ).report;
    }
  });
  assert.deepEqual(
    fleet.results.map((r) => r.update.state),
    ['fail', 'exempt', 'skipped', 'unknown']
  );
  const text = formatFleetCheckReport(fleet);
  assert.equal(text.match(/updates=/g).length, 4);
  assert.match(text, /acme\/lib .*updates=exempt \(library\)/);
});
