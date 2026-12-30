import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';

export const updaterPin = 'git+ssh://git@github.com/mdostal/updater.git#v0.1.0';
export const guardStep = { step: 'release-guard', command: 'scripts/release-guard' };
const branch = 'vulcan/scaffold-update-contract';
const json = (value) => JSON.stringify(value, null, 2) + '\n';

export function updateFiles(product, commit, pkg, isPublic) {
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg))
    throw new Error('Invalid package.json');
  const deps = pkg.dependencies ?? {};
  if (typeof deps !== 'object' || Array.isArray(deps)) throw new Error('Invalid dependencies');
  const config = json({
    product,
    shape: 'service',
    release: { address: isPublic ? `https://github.com/${product}/releases/latest/download/` : '' },
    key: 'update-key.pem',
    health: 'scripts/health',
    busy: 'scripts/busy',
    snapshot: 'scripts/snapshot',
    restore: 'scripts/restore',
    restore_test: 'test/restore.test.mjs'
  });
  // Unsigned bootstrap metadata only. Never claim that release-guard ran.
  const release = {
    schema: 'pantheon.release/v1',
    product,
    version: '0.1.0',
    kind: 'easy',
    commit,
    summary: 'Initial update contract',
    changes: [],
    breaks: [],
    min_from: '0.1.0',
    data_reversible: true,
    checks: { gate: 'passed', steps: [] },
    breaking_versions: [],
    files: [
      {
        name: 'update.config.json',
        size: Buffer.byteLength(config),
        sha256: createHash('sha256').update(config).digest('hex')
      }
    ]
  };
  const script = (name) =>
    fs.readFileSync(new URL('../templates/update/' + name, import.meta.url), 'utf8');
  return {
    'release.json': json(release),
    'update.config.json': config,
    'package.json': json({ ...pkg, dependencies: { '@mdostal/updater': updaterPin, ...deps } }),
    'scripts/release-surface': script('release-surface'),
    'scripts/release-guard': script('release-guard')
  };
}

// A lone hook does not constitute a contract. Unknown reads are not evidence
// of absence, and a partial contract is completed in the disposable clone.
export function probeUpdateContract(run, slug, ref) {
  const paths = [
    guardStep.command,
    'scripts/release-surface',
    'release.json',
    'update.config.json',
    'package.json'
  ];
  for (const name of paths) {
    const endpoint = `repos/${slug}/contents/${name}?ref=${encodeURIComponent(ref)}`;
    const pkg = name === 'package.json';
    const r = run('gh', ['api', endpoint, '--jq', pkg ? '.content' : '.path']);
    if (r.code !== 0) return /\b404\b|not found/i.test(r.stderr || r.stdout) ? false : undefined;
    if (pkg) {
      try {
        const doc = JSON.parse(Buffer.from(r.stdout, 'base64').toString('utf8'));
        return Boolean(doc?.dependencies?.['@mdostal/updater']);
      } catch {
        return undefined;
      }
    }
    if (r.stdout.trim() !== name) return undefined;
  }
}

// Only write in a disposable clone. Never stage the operator's working tree.
export function scaffoldUpdateContract(run, { slug, url, workingBranch }) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-update-'));
  function call(cmd, ...args) {
    const r = run(cmd, args, { cwd });
    if (r.code !== 0) throw new Error(`${cmd} ${args[0]}: ${r.stderr || r.stdout}`.slice(0, 300));
    return r.stdout.trim();
  }
  try {
    const prs = JSON.parse(
      call(
        'gh',
        'pr',
        'list',
        '--repo',
        slug,
        '--head',
        branch,
        '--base',
        workingBranch,
        '--state',
        'open',
        '--json',
        'url'
      )
    );
    if (prs.length) return { ok: true, detail: 'Already proposed: ' + prs[0].url };
    const visibility = call(
      'gh',
      'repo',
      'view',
      slug,
      '--json',
      'visibility',
      '--jq',
      '.visibility'
    );
    call('git', 'clone', '--single-branch', '--branch', workingBranch, url, '.');
    const file = (name) => path.join(cwd, name);
    const stat = (name) => fs.lstatSync(file(name), { throwIfNoEntry: false });
    if (stat('scripts') && !stat('scripts').isDirectory())
      throw new Error('Unsafe scripts directory');
    const config = stat('update.config.json');
    if (config) {
      if (!config.isFile()) throw new Error('Unsafe update.config.json');
      const { exempt } = JSON.parse(fs.readFileSync(file('update.config.json'), 'utf8'));
      if (typeof exempt === 'string' && exempt.trim())
        return { ok: true, exempt: true, detail: exempt };
    }
    const pkg = stat('package.json');
    if (pkg && !pkg.isFile()) throw new Error('Unsafe package.json');
    const current = pkg
      ? JSON.parse(fs.readFileSync(file('package.json'), 'utf8'))
      : { name: slug.split('/')[1].toLowerCase(), private: true, version: '0.1.0' };
    const files = updateFiles(
      slug,
      call('git', 'rev-parse', 'HEAD'),
      current,
      visibility === 'PUBLIC'
    );
    const changed = Object.keys(files).filter((name) =>
      name === 'package.json' ? !current.dependencies?.['@mdostal/updater'] : !stat(name)
    );
    if (!changed.length) return { ok: true, detail: 'Update contract already present' };
    call('git', 'checkout', '-b', branch);
    fs.mkdirSync(file('scripts'), { recursive: true });
    for (const name of changed) {
      fs.writeFileSync(file(name), files[name], {
        mode: name.startsWith('scripts/') ? 0o755 : 0o644
      });
    }
    call('git', 'add', '--', ...changed);
    const title = 'Scaffold the self-update contract';
    call('git', 'commit', '-m', title);
    call('git', 'push', 'origin', branch);
    const detail = call(
      'gh',
      'pr',
      'create',
      '--repo',
      slug,
      '--base',
      workingBranch,
      '--head',
      branch,
      '--title',
      title,
      '--body',
      'Unsigned starter only. Verify the updater tag and refresh the lockfile. Configure the release address, public key, service hooks and restore test. Extend scripts/release-surface and stage the previous manifest and surface before enabling the guard.'
    );
    return { ok: true, detail };
  } catch (error) {
    return { ok: false, detail: error.message };
  } finally {
    fs.rmSync(cwd, { recursive: true, force: true });
  }
}
