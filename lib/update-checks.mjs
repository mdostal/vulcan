import { createPublicKey, verify } from 'node:crypto';
import {
  compareVersions,
  validateReleaseManifest,
  validateUpdateStatus
} from './release-manifest.mjs';
import { guardStep } from './update-contract.mjs';

function parse(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
const nonempty = (s) => typeof s === 'string' && s.trim() !== '';

// D7: repository input cannot direct fleet at an arbitrary network service.
// Only the operator registry can supply an install URL, and it cannot redirect.
async function readBytes(url, request, asset = false) {
  const signal = AbortSignal.timeout(10000);
  try {
    for (let hop = 0; hop <= 4; hop++) {
      const target = new URL(url);
      if (target.username || target.password || !['http:', 'https:'].includes(target.protocol))
        break;
      if (
        asset &&
        ![
          'https://github.com',
          'https://release-assets.githubusercontent.com',
          'https://objects.githubusercontent.com'
        ].includes(target.origin)
      )
        break;
      const res = await request(target.href, { credentials: 'omit', redirect: 'manual', signal });
      if (!res.ok) {
        await res.body?.cancel();
        const location = res.headers.get('location');
        if (!asset || !location || res.status < 300 || res.status >= 400)
          return { error: 'HTTP ' + res.status };
        url = new URL(location, target).href;
        continue;
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of res.body) {
        size += chunk.length;
        if (size > 1024 * 1024) return { error: 'response too large' };
        chunks.push(chunk);
      }
      return { bytes: Buffer.concat(chunks) };
    }
  } catch {
    // Never expose signed redirect URLs or response bodies in a finding.
  }
  return { error: 'unreachable or refused URL' };
}

function authentic(bytes, signature, pem) {
  try {
    if (!pem.trimStart().startsWith('-----BEGIN PUBLIC KEY-----')) return false;
    const key = createPublicKey(pem);
    const encoded = signature.toString().trim();
    const sig = Buffer.from(encoded, 'base64');
    return (
      key.asymmetricKeyType === 'ed25519' &&
      sig.toString('base64') === encoded &&
      verify(null, bytes, key, sig)
    );
  } catch {
    return false;
  }
}

export async function checkUpdates({ slug, probe, registry, run, request = fetch, status }) {
  const configText = probe.read('update.config.json');
  const config = parse(configText);
  const reason = [config?.exempt, registry?.exempt].find(nonempty);
  if (reason) return { state: 'exempt', reason: reason.trim(), checks: [] };

  const checks = [];
  function record(name, expected, actual, step) {
    const state = actual == null ? 'unknown' : actual === expected ? 'pass' : 'fail';
    checks.push({
      check: 'update.' + name,
      state,
      expected,
      actual: actual ?? 'not checked',
      fixable: state === 'fail' && !!step,
      ...(state === 'fail' && step ? { step } : {})
    });
  }
  const scaffold = 'scaffold-update-contract';
  const manifest = probe.read('release.json');
  record(
    'manifest',
    'valid',
    validateReleaseManifest(parse(manifest), { product: slug }).valid
      ? 'valid'
      : manifest === null
        ? 'missing or unreadable'
        : 'invalid',
    scaffold
  );
  const address = config?.release?.address;
  const base = 'https://github.com/' + slug + '/releases/latest/download/';
  const validAddress =
    nonempty(address) && address.replace(/\/?$/, '/').toLowerCase() === base.toLowerCase();
  const fields = ['key', 'health', 'busy', 'snapshot', 'restore'];
  const valid =
    ['service', 'desktop', 'container', 'hosted', 'cli'].includes(config?.shape) &&
    fields.every((k) => nonempty(config[k])) &&
    validAddress &&
    (!config.product || config.product === slug);
  record(
    'config',
    'valid',
    valid ? 'valid' : configText === null ? 'missing or unreadable' : 'invalid',
    scaffold
  );
  const key = nonempty(config?.key) && probe.read(config.key);
  record('key', 'present', key ? 'present' : 'missing or unreadable');
  record(
    'release-guard',
    'registered',
    !registry ? null : registry.guard ? 'registered' : 'missing',
    'register-gate-steps'
  );
  const restore = nonempty(config?.restore_test) && probe.read(config.restore_test) !== null;
  record('restore-test', 'present', restore ? 'present' : 'missing or unreadable');

  const file = validAddress ? await readBytes(base + 'release.json', request, true) : {};
  record(
    'address',
    'readable',
    file.bytes ? 'readable' : (file.error ?? 'missing or invalid address')
  );
  let release;
  if (file.bytes && key) {
    const sig = await readBytes(base + 'release.json.sig', request, true);
    if (sig.bytes && authentic(file.bytes, sig.bytes, key)) {
      const doc = parse(file.bytes.toString());
      if (validateReleaseManifest(doc, { product: slug }).valid) release = doc;
    }
    record(
      'signed',
      'verified',
      release ? 'verified' : (sig.error ?? 'invalid signature or manifest')
    );
  } else record('signed', 'verified', null);

  let ahead;
  if (release) {
    const result = run('gh', [
      'api',
      'repos/' + slug + '/compare/' + release.commit + '...main',
      '--jq',
      '.ahead_by'
    ]);
    if (result.code === 0 && /^\d+$/.test(result.stdout.trim())) ahead = Number(result.stdout);
  }
  record('release-lag', 0, ahead);
  if (release && !status && nonempty(registry?.statusUrl)) {
    const response = await readBytes(registry.statusUrl, request);
    status = parse(response.bytes?.toString());
  }
  const installed = validateUpdateStatus(status).valid ? status.installed : undefined;
  record(
    'lag',
    'current',
    !installed || !release
      ? null
      : compareVersions(installed, release.version) < 0
        ? installed + ' behind ' + release.version
        : 'current'
  );
  const state = checks.some((c) => c.state === 'fail')
    ? 'fail'
    : checks.some((c) => c.state === 'unknown')
      ? 'unknown'
      : 'pass';
  return {
    state,
    checks,
    ...(release ? { latest: release.version } : {}),
    ...(installed ? { installed, updates: status.updates } : {})
  };
}

export function updateRegistry(gods) {
  if (!gods?.ok) return;
  const entry = gods.entry ?? gods.hostEntry ?? gods.clientEntry;
  return {
    exempt: entry?.exempt,
    guard:
      Array.isArray(gods.gateSteps) &&
      gods.gateSteps.some((g) => g?.step === guardStep.step && nonempty(g.command)),
    statusUrl: entry?.update_status_url
  };
}

export function updateSummary(update) {
  if (!update) return 'unknown';
  if (update.state === 'exempt')
    return 'exempt (' + update.reason.replace(/\p{Cc}/gu, ' ') + ')';
  const gaps = update.checks
    .filter((c) => c.state !== 'pass')
    .map((c) => c.check + (c.state === 'unknown' ? '?' : ''));
  return update.state + (gaps.length ? ' [' + gaps.join(', ') + ']' : '');
}
