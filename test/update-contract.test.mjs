import assert from 'node:assert/strict';
import { test } from 'node:test';
import { writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runScenario, runScenarioWithSettings, SCENARIOS } from './helpers/golden-scenarios.mjs';
import { validateReleaseManifest } from '../lib/release-manifest.mjs';
import { addGateStepsText, readGodsYaml } from '../lib/gods-yaml.mjs';
import { guardStep, scaffoldUpdateContract, updateFiles } from '../lib/update-contract.mjs';

test('provision opens a working-branch contract and registry PR once', async (t) => {
  const product = 'mdostal/newrepo';
  const args = (w) => ['provision', product, '--code-root', w.code, '--pantheon-home', w.ph];
  const result = await runScenario({
    name: 'update-contract',
    setup: (_, w) => ({ args: args(w) }),
    collect(f, w) {
      // Land both proposals on the fixture remotes before the second probe.
      for (const [slug, head] of [
        [product, 'scaffold-update-contract'],
        ['mdostal/pantheon-v2', 'register-newrepo']
      ]) {
        f.git([
          '--git-dir',
          f.remoteDir(slug),
          'update-ref',
          'refs/heads/dev',
          'refs/heads/vulcan/' + head
        ]);
      }
      const second = f.vulcan(args(w), { env: { VULCAN_SETTINGS_SET: 'ours' } });
      assert.equal(second.code, 0, second.stderr);
      return { second: JSON.parse(second.stdout).plan, records: second.records };
    }
  });
  assert.equal(result.exit, 0);
  assert.ok(result.stdout.plan.some((p) => p.step === 'scaffold-update-contract'));
  assert.deepEqual(
    result.prs.map((p) => [p.repo, p.base]),
    [
      [product, 'dev'],
      ['mdostal/pantheon-v2', 'dev']
    ]
  );
  assert.ok(
    !result.second.some((p) =>
      ['scaffold-update-contract', 'register-gods-yaml', 'register-gate-steps'].includes(p.step)
    )
  );
  assert.doesNotMatch(JSON.stringify(result.records), /"pr","create"/);
  const files = result.pushes
    .flatMap((p) => p.refs)
    .filter((r) => r.branch.startsWith('vulcan/'))
    .flatMap((r) => r.commits[0].files);
  const byName = Object.fromEntries(files.map((f) => [f.path, f]));
  const registry = readGodsYaml(byName['pantheon.gods.yaml'].content);
  assert.deepEqual(registry.gods.find((g) => g.repo === product).gate_steps, [guardStep]);
  assert.equal(byName['scripts/release-surface'].mode, '100755');
  assert.equal(byName['scripts/release-guard'].mode, '100755');
  const read = (name) => JSON.parse(byName[name].content);
  const release = read('release.json'),
    config = read('update.config.json');
  assert.deepEqual(validateReleaseManifest(release, { product }).errors, []);
  assert.deepEqual([release.version, release.kind], ['0.1.0', 'easy']);
  assert.match(read('package.json').dependencies['@mdostal/updater'], /updater\.git#v0\.1\.0$/);
  assert.equal(config.product, product);
  assert.equal(config.release.address, '');
  for (const key of ['key', 'health', 'busy', 'snapshot', 'restore', 'restore_test'])
    assert.ok(config[key]);

  // A private dependency is never fetched by the offline suite. Point this at
  // the built su-05 checkout to exercise its signed service fixture.
  const root = process.env.VULCAN_UPDATER_DIR;
  if (!root) return t.diagnostic('Set VULCAN_UPDATER_DIR for the two cross-repository flows');
  const { fixture } = await import(
    pathToFileURL(resolve(root, 'dist/test/fixtures/product/index.js'))
  );
  for (const breaking of [false, true]) {
    await t.test(
      breaking
        ? 'breaking waits for consent and verifies a snapshot'
        : 'idle easy installs automatically',
      async (sub) => {
        const { service, manifest, home, tick, events } = fixture(sub, breaking);
        writeFileSync(join(home, 'current', 'VERSION'), release.version);
        manifest.product = service.product = config.product;
        manifest.min_from = release.min_from;
        service.address = config.release.address || 'https://fixture.invalid/latest/';
        let result = await tick();
        if (breaking) {
          assert.equal(result.state, 'offered');
          assert.deepEqual(events, []);
          result = await tick(result.confirmation);
          assert.equal(result.status.restore_point.version, release.version);
        }
        assert.equal(result.state, 'ok');
        assert.equal(result.status.installed, manifest.version);
        assert.equal(result.status.last_result.how, breaking ? 'confirmed' : 'auto');
        assert.deepEqual(
          events,
          breaking
            ? ['build', 'snapshot', 'verify', 'stop', 'migrate', 'start 2.0.0', 'health']
            : ['build', 'stop', 'start 2.0.0', 'health']
        );
      }
    );
  }
});

test('import leaves the update contract off by default', async () => {
  const result = await runScenario(SCENARIOS.find((s) => s.name === 'import'));
  assert.equal(result.exit, 0);
  assert.ok(!result.stdout.plan.some((p) => p.step === 'scaffold-update-contract'));
  assert.doesNotMatch(JSON.stringify(result.calls), /release-guard|scaffold-update-contract/);
});

test('import opt-in adds the guard beside the existing verify step', async () => {
  const { golden } = await runScenarioWithSettings(
    SCENARIOS.find((s) => s.name === 'import'),
    {
      extraArgs: ['--update-contract']
    }
  );
  assert.equal(golden.exit, 0);
  assert.deepEqual(
    golden.prs.map((pr) => pr.head),
    ['vulcan/scaffold-update-contract', 'vulcan/gate-steps-node-app']
  );
  const files = golden.pushes.flatMap((p) => p.refs).flatMap((r) => r.commits[0].files);
  const registry = readGodsYaml(files.find((f) => f.path === 'pantheon.gods.yaml').content);
  assert.deepEqual(registry.gods.find((g) => g.name === 'node-app').gate_steps, [
    guardStep,
    { step: 'verify', command: 'scripts/verify' }
  ]);
  const pkg = JSON.parse(files.find((f) => f.path === 'package.json').content);
  assert.equal(pkg.version, '1.0.0');
  assert.ok(pkg.scripts.test);
});

test('adopt an open PR before cloning, including on development', () => {
  const result = scaffoldUpdateContract(
    (cmd, args) => {
      assert.equal(cmd, 'gh');
      assert.deepEqual(args.slice(0, 2), ['pr', 'list']);
      assert.equal(args[args.indexOf('--base') + 1], 'development');
      return { code: 0, stdout: '[{"url":"existing"}]' };
    },
    { slug: 'fixture/app', workingBranch: 'development' }
  );
  assert.equal(result.ok, true);
  assert.match(result.detail, /existing/);
});

test('keep existing dependencies and verification commands', () => {
  const files = updateFiles('fixture/app', 'abc1234', { dependencies: { existing: '1' } }, true);
  assert.equal(JSON.parse(files['package.json']).dependencies.existing, '1');
  assert.equal(
    JSON.parse(files['update.config.json']).release.address,
    'https://github.com/fixture/app/releases/latest/download/'
  );
  const before =
    'gods:\n  - name: app\n    repo: fixture/app\n    gate_steps:\n      - step: verify\n        command: scripts/verify # keep\n';
  const after = addGateStepsText(before, 'app', 'fixture/app', [guardStep], { append: true });
  assert.match(after, /scripts\/verify # keep/);
  assert.deepEqual(readGodsYaml(after).gods[0].gate_steps, [
    guardStep,
    { step: 'verify', command: 'scripts/verify' }
  ]);
});
