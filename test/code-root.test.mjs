// PANT-1279: the code root (where local checkouts live) and the meta repo are
// configurable via --code-root/--meta-repo or VULCAN_CODE_ROOT/VULCAN_META_REPO,
// so `vulcan import` reuses an existing checkout on a box whose code root is not
// ~/code (dragon: /pantheon/code) instead of cloning a
// second copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { sandboxEnv } from './helpers/sandbox-env.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolvePaths, DEFAULT_CODE_ROOT, META_REPO_NAME } from '../lib/provision.mjs';
import { parseArgs } from '../lib/cli-args.mjs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const BIN = path.join(THIS_DIR, '..', 'bin', 'vulcan.mjs');

test('resolvePaths: defaults to DEFAULT_CODE_ROOT and the meta repo under it', () => {
  const p = resolvePaths({ env: {} });
  assert.equal(p.codeRoot, DEFAULT_CODE_ROOT);
  assert.equal(p.codeRoot, path.join(os.homedir(), 'code'));
  assert.equal(p.metaRepo, path.join(DEFAULT_CODE_ROOT, META_REPO_NAME));
});

test('resolvePaths: VULCAN_CODE_ROOT moves the code root and the default meta repo with it', () => {
  const p = resolvePaths({ env: { VULCAN_CODE_ROOT: '/pantheon/code' } });
  assert.equal(p.codeRoot, '/pantheon/code');
  assert.equal(p.metaRepo, path.join('/pantheon/code', META_REPO_NAME));
});

test('resolvePaths: flags win over env vars; VULCAN_META_REPO overrides the meta repo alone', () => {
  const env = { VULCAN_CODE_ROOT: '/env/code', VULCAN_META_REPO: '/env/meta' };
  assert.deepEqual(resolvePaths({ env }), {
    codeRoot: '/env/code',
    metaRepo: '/env/meta',
    workspacesFile: '/env/meta/workspaces.yaml'
  });
  assert.deepEqual(resolvePaths({ codeRoot: '/flag/code', metaRepo: '/flag/meta', env }), {
    codeRoot: '/flag/code',
    metaRepo: '/flag/meta',
    workspacesFile: '/flag/meta/workspaces.yaml'
  });
});

test('resolvePaths: the workspaces file follows the meta repo unless VULCAN_WORKSPACES_FILE overrides it', () => {
  assert.equal(
    resolvePaths({ env: { VULCAN_CODE_ROOT: '/pantheon/code' } }).workspacesFile,
    path.join('/pantheon/code', META_REPO_NAME, 'workspaces.yaml')
  );
  const env = { VULCAN_CODE_ROOT: '/pantheon/code', VULCAN_WORKSPACES_FILE: '/elsewhere/ws.yaml' };
  assert.equal(resolvePaths({ env }).workspacesFile, '/elsewhere/ws.yaml');
  assert.equal(
    resolvePaths({ workspacesFile: '/flag/ws.yaml', env }).workspacesFile,
    '/flag/ws.yaml'
  );
});

test('resolvePaths: a relative code root is resolved to an absolute path', () => {
  const p = resolvePaths({ codeRoot: 'rel/code', env: {} });
  assert.equal(p.codeRoot, path.resolve('rel/code'));
});

test('parseArgs: values of value-taking flags are never positionals', () => {
  const a = parseArgs(['--code-root', '/pantheon/code', 'mdostal/fama', '--verify-only']);
  assert.deepEqual(a.pos, ['mdostal/fama']);
  assert.equal(a.flagVal('--code-root'), '/pantheon/code');
  assert.ok(a.flags.has('--verify-only'));
});

test('parseArgs: --flag=value form is accepted', () => {
  const a = parseArgs(['mdostal/fama', '--code-root=/pantheon/code']);
  assert.deepEqual(a.pos, ['mdostal/fama']);
  assert.equal(a.flagVal('--code-root'), '/pantheon/code');
  assert.ok(a.flags.has('--code-root'));
});

// End-to-end through the real CLI: `import --verify-only` with fake gh/multica
// on PATH must report the existing checkout under --code-root as present, and
// must not create anything (no clone, no report outside --report-path).
function fakeBin(dir) {
  fs.mkdirSync(dir, { recursive: true });
  // gh: repo exists, has main+dev branches; everything else empty-success.
  fs.writeFileSync(
    path.join(dir, 'gh'),
    `#!/bin/sh
case "$1 $2" in
  "repo view") echo '{"name":"fama"}' ;;
  "api repos/mdostal/fama/branches") echo '[{"name":"main"},{"name":"dev"}]' ;;
  "api repos/mdostal/fama/branches/dev") echo 'dev' ;;
  *) echo '{}' ;;
esac
exit 0
`,
    { mode: 0o755 }
  );
  // multica: fail every call (unreachable platform) -- verify-only must still
  // produce a plan, never a mutation.
  fs.writeFileSync(path.join(dir, 'multica'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
}

for (const via of ['flag', 'env']) {
  test(`CLI import --verify-only reuses the checkout under the code root (${via})`, () => {
    const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-code-root-'));
    const home = path.join(sandbox, 'home');
    const codeRoot = path.join(sandbox, 'code');
    const bin = path.join(sandbox, 'bin');
    fs.mkdirSync(home);
    fakeBin(bin);
    const checkout = path.join(codeRoot, 'fama');
    fs.mkdirSync(checkout, { recursive: true });
    execFileSync('git', ['init', '-q', checkout]);
    const report = path.join(sandbox, 'report.json');
    const env = sandboxEnv(home, {
      PATH: `${bin}:${process.env.PATH}`,
      VULCAN_HOME: path.join(sandbox, 'vh')
    });
    const args = ['import', 'mdostal/fama', '--verify-only', '--report-path', report];
    if (via === 'flag') args.splice(1, 0, '--code-root', codeRoot);
    else env.VULCAN_CODE_ROOT = codeRoot;
    const out = JSON.parse(
      execFileSync(process.execPath, [BIN, ...args], { env, encoding: 'utf8' })
    );
    assert.equal(out.local, checkout);
    assert.equal(out.verifyOnly, true);
    assert.equal(out.state.hasLocalCheckout, true);
    assert.ok(
      !out.plan.some((s) => s.step === 'clone-local'),
      `plan must not clone: ${JSON.stringify(out.plan)}`
    );
    assert.ok(fs.existsSync(report));
    // Nothing was created under the default code root inside the sandboxed HOME.
    assert.equal(fs.existsSync(path.join(home, 'Documents')), false);
  });
}

// PANT-1313: --reference-agent reaches create-dispatch-agent, and a reference
// agent NAME is resolved through `multica agent list` -- the fake multica
// below rejects `agent get <name>` exactly like the real CLI does.
const FAKE_REF_ID = '7545f9ad-41da-4bd9-9674-f0dc223236b9';

function fakeMulticaWithAgents(dir, logFile) {
  fakeBin(dir);
  fs.writeFileSync(
    path.join(dir, 'multica'),
    `#!/bin/sh
echo "$*" >> "${logFile}"
case "$1 $2" in
  "agent list") echo '[{"id":"${FAKE_REF_ID}","name":"consus-dev","archived_at":null}]' ;;
  "agent get")
    if [ "$3" = "${FAKE_REF_ID}" ]; then
      echo '{"id":"${FAKE_REF_ID}","name":"consus-dev","runtime_id":"rt-consus","instructions":"x"}'
    else
      echo "Invalid request: invalid agent id" >&2
      exit 1
    fi ;;
  *) echo '[]' ;;
esac
exit 0
`,
    { mode: 0o755 }
  );
}

test('CLI import --verify-only --reference-agent <name> resolves the name to an id before `multica agent get`', () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-ref-agent-'));
  const home = path.join(sandbox, 'home');
  const codeRoot = path.join(sandbox, 'code');
  const bin = path.join(sandbox, 'bin');
  const log = path.join(sandbox, 'multica.log');
  fs.mkdirSync(home);
  fs.mkdirSync(path.join(sandbox, 'pantheon'));
  fakeMulticaWithAgents(bin, log);
  const checkout = path.join(codeRoot, 'fama');
  fs.mkdirSync(checkout, { recursive: true });
  execFileSync('git', ['init', '-q', checkout]);
  const report = path.join(sandbox, 'report.json');
  const env = sandboxEnv(home, {
    PATH: `${bin}:${process.env.PATH}`,
    VULCAN_HOME: path.join(sandbox, 'vh')
  });
  delete env.VULCAN_RUNTIME_ID;
  const out = JSON.parse(
    execFileSync(
      process.execPath,
      [
        BIN,
        'import',
        'mdostal/fama',
        '--verify-only',
        '--code-root',
        codeRoot,
        '--pantheon-home',
        path.join(sandbox, 'pantheon'),
        '--reference-agent',
        'consus-dev',
        '--report-path',
        report
      ],
      { env, encoding: 'utf8' }
    )
  );
  // The flag's value is not a positional (it would become the repo slug).
  assert.equal(out.slug, 'mdostal/fama');
  const entry = out.plan.find((s) => s.step === 'create-dispatch-agent');
  assert.ok(entry, `plan must include create-dispatch-agent: ${JSON.stringify(out.plan)}`);
  assert.equal(entry.runtimeId, 'rt-consus', JSON.stringify(entry));
  assert.equal(entry.runtimeSource, 'reference-agent');
  const gets = fs
    .readFileSync(log, 'utf8')
    .split('\n')
    .filter((l) => l.startsWith('agent get '));
  assert.equal(gets.length, 1);
  assert.ok(gets[0].startsWith(`agent get ${FAKE_REF_ID}`), gets[0]);
});
