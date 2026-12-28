import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkDrift, maintain, formatMaintainReport } from '../lib/maintain.mjs';
import { DESIRED_BRANCH_POLICY, seedDevBranch } from '../lib/provision.mjs';

const SLUG = 'acme/widget';

const godsYaml = ({ entry = true, gate = true, workingBranch = 'dev' } = {}) =>
  'gods:\n' +
  (entry
    ? '  - name: widget\n' +
      '    repo: acme/widget\n' +
      '    phase: building\n' +
      (workingBranch ? `    working_branch: ${workingBranch}\n` : '') +
      (gate ? '    gate_steps:\n      - step: verify\n        command: scripts/verify\n' : '')
    : '  - name: other\n    repo: acme/other\n');

/**
 * A fake gh/git runner over an in-memory remote. Reads answer from `remote`;
 * the writes the --fix steps make (dev push, settings PATCH, gate-steps PR)
 * update it, so the post-fix re-check sees their effect. A gate-steps PR is
 * opened, not merged, so pantheon-v2's gods.yaml on origin keeps its old text.
 *
 * `pantheonHome` (when `gods` is set) is a temp dir with a pantheon-v2
 * checkout stub whose working-tree gods.yaml matches origin's.
 */
function fakeRemote(overrides = {}) {
  const remote = {
    repoExists: true,
    branches: ['main', 'dev'],
    settings: { ...DESIRED_BRANCH_POLICY },
    workflows: [],
    // PANT-3796: workflow file -> text; a file without text is classified by name.
    workflowText: {},
    hasVerifyScript: true,
    // PANT-3794: blobs on dev (path -> git mode) and branch protection state.
    tree: { 'scripts/verify': '100755', '.githooks/pre-push': '100755' },
    fileText: {},
    protection: { main: 'protected', dev: 'protected' },
    gods: undefined,
    // PANT-3801 promotion state: GitHub default branch, open PRs into main,
    // the working branch's lead over main, and branch head SHAs.
    defaultBranch: 'main',
    pulls: [],
    lag: { ahead_by: 0, behind_by: 0, oldest: null },
    heads: {},
    ...overrides
  };
  let pantheonHome;
  if (remote.gods !== undefined) {
    pantheonHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-maintain-ph-'));
    fs.mkdirSync(path.join(pantheonHome, 'pantheon-v2', '.git'), { recursive: true });
    fs.writeFileSync(path.join(pantheonHome, 'pantheon-v2', 'pantheon.gods.yaml'), remote.gods);
  }
  const calls = [];
  const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
  const notFound = { code: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' };
  const run = (cmd, args = []) => {
    calls.push([cmd, ...args]);
    const a = args.join(' ');
    if (cmd === 'gh' && args[0] === 'repo' && args[1] === 'view') {
      return remote.repoExists ? ok('{"name":"widget"}') : notFound;
    }
    if (cmd === 'gh' && a === `api repos/${SLUG}/branches`) {
      // Like gh without --paginate: the first page of 30 only.
      return ok(JSON.stringify(remote.branches.slice(0, 30).map((name) => ({ name }))));
    }
    const byName = args[1]?.match(new RegExp(`^repos/${SLUG}/branches/([^/]+)$`));
    if (cmd === 'gh' && byName && args.includes('.name')) {
      const name = decodeURIComponent(byName[1]);
      return remote.branches.includes(name) ? ok(`${name}\n`) : notFound;
    }
    if (cmd === 'gh' && args[1] === `repos/${SLUG}` && args[2] === '-X') {
      for (let i = 3; i < args.length; i++) {
        if (args[i] === '-f') {
          const [k, v] = args[++i].split('=');
          remote.settings[k] = v === 'true';
        }
      }
      return ok('{}');
    }
    if (cmd === 'gh' && args[1] === `repos/${SLUG}` && args[3] === '.default_branch') {
      return ok(`${remote.defaultBranch}\n`);
    }
    if (cmd === 'gh' && args[1]?.startsWith(`repos/${SLUG}/pulls?state=open&base=main`)) {
      return ok(JSON.stringify(remote.pulls));
    }
    const head = args[1]?.match(new RegExp(`^repos/${SLUG}/branches/([^/]+)$`));
    if (cmd === 'gh' && head && args.includes('.commit.sha')) {
      const name = head[1];
      return remote.branches.includes(name)
        ? ok(`${remote.heads[name] ?? `${name}-head-sha-0000000`}\n`)
        : notFound;
    }
    if (cmd === 'gh' && args[1]?.startsWith(`repos/${SLUG}/compare/`)) {
      return remote.branches.includes('main') ? ok(JSON.stringify(remote.lag)) : notFound;
    }
    if (cmd === 'gh' && args[1] === `repos/${SLUG}` && args[2] === '--jq') {
      return ok(JSON.stringify(remote.settings));
    }
    if (cmd === 'gh' && args[1]?.startsWith(`repos/${SLUG}/contents/.github/workflows`)) {
      const rel = args[1].split('?')[0].slice(`repos/${SLUG}/contents/.github/workflows`.length);
      if (rel) {
        const text = remote.workflowText[rel.slice(1)];
        return text === undefined ? notFound : ok(Buffer.from(text).toString('base64'));
      }
      return remote.workflows.length ? ok(remote.workflows.join('\n') + '\n') : notFound;
    }
    if (cmd === 'gh' && args[1]?.startsWith(`repos/${SLUG}/git/trees/`)) {
      return ok(
        Object.entries(remote.tree)
          .map(([p, m]) => `${m} ${p}`)
          .join('\n') + '\n'
      );
    }
    const prot = args[1]?.match(new RegExp(`^repos/${SLUG}/branches/([^/]+)/protection$`));
    if (cmd === 'gh' && prot) {
      const branch = prot[1];
      if (args.includes('PUT')) {
        remote.protection[branch] = 'protected';
        return ok('{}');
      }
      const state = remote.protection[branch] ?? 'protected';
      if (state === 'protected') return ok('url\n');
      if (state === 'unprotected') {
        return { code: 1, stdout: '', stderr: 'gh: Branch not protected (HTTP 404)' };
      }
      return {
        code: 1,
        stdout: '',
        stderr:
          'gh: Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)'
      };
    }
    if (
      cmd === 'gh' &&
      args[1]?.startsWith(`repos/${SLUG}/contents/`) &&
      args[1] !== `repos/${SLUG}/contents/scripts/verify?ref=dev`
    ) {
      const rel = args[1].slice(`repos/${SLUG}/contents/`.length).split('?')[0];
      if (rel in remote.fileText) return ok(Buffer.from(remote.fileText[rel]).toString('base64'));
      if (rel === '.pHive/project-profile.yaml') return notFound;
    }
    if (cmd === 'gh' && args[1] === `repos/${SLUG}/contents/scripts/verify?ref=dev`) {
      return remote.hasVerifyScript ? ok('scripts/verify\n') : notFound;
    }
    if (cmd === 'gh' && a.startsWith('pr list')) return ok('[]');
    if (cmd === 'gh' && a.startsWith('pr create'))
      return ok('https://github.com/acme/pantheon-v2/pull/9\n');
    if (cmd === 'git' && args.includes('symbolic-ref')) return ok('origin/main\n');
    // PANT-3439: `godsByBranch` models pantheon-v2 branches with different
    // gods.yaml text; fetching a branch it does not list fails.
    if (cmd === 'git' && remote.godsByBranch && args.includes('fetch')) {
      return args.at(-1) in remote.godsByBranch ? ok() : { code: 1, stdout: '', stderr: 'no ref' };
    }
    if (cmd === 'git' && args.includes('show')) {
      if (!remote.godsByBranch) return ok(remote.gods ?? '');
      const branch = args
        .at(-1)
        .replace(/^origin\//, '')
        .split(':')[0];
      return branch in remote.godsByBranch
        ? ok(remote.godsByBranch[branch])
        : { code: 128, stdout: '', stderr: 'bad ref' };
    }
    // PANT-3788: the gate-steps PR is made in a throwaway clone; model the
    // clone by writing that branch's gods.yaml into the target directory.
    if (cmd === 'git' && args[0] === 'clone') {
      const branch = args[args.indexOf('--branch') + 1];
      const text = remote.godsByBranch ? remote.godsByBranch[branch] : remote.gods;
      if (text === undefined) return { code: 128, stdout: '', stderr: 'no branch' };
      fs.writeFileSync(path.join(args.at(-1), 'pantheon.gods.yaml'), text);
      return ok();
    }
    if (cmd === 'git' && args[0] === '-C' && args[2] === 'add') {
      remote.pushedGods = fs.readFileSync(path.join(args[1], 'pantheon.gods.yaml'), 'utf8');
      return ok();
    }
    if (cmd === 'git' && args.includes('get-url'))
      return ok('git@github.com:acme/pantheon-v2.git\n');
    // seedDevBranch's own check of the target repo's heads.
    if (cmd === 'git' && args[0] === 'ls-remote' && String(args[2]).includes(SLUG)) {
      return ok(remote.branches.includes('dev') ? 'abc123\trefs/heads/dev\n' : '');
    }
    if (cmd === 'git' && args.includes('ls-remote')) return { code: 2, stdout: '', stderr: '' };
    if (cmd === 'git' && args.includes('push') && args.includes('dev')) {
      if (!remote.branches.includes('dev')) remote.branches.push('dev');
      return ok();
    }
    if (cmd === 'git') return ok();
    throw new Error(`unexpected run: ${cmd} ${a}`);
  };
  return { remote, calls, run, pantheonHome };
}

const isWrite = (c) =>
  (c[0] === 'git' && (c.includes('push') || c.includes('clone') || c.includes('commit'))) ||
  (c[0] === 'gh' &&
    (c.includes('PATCH') || c.includes('PUT') || (c[1] === 'pr' && c[2] === 'create')));
const checks = (findings) => findings.map((f) => f.check);
const workflowWrites = (calls) =>
  calls.filter((c) => c.some((x) => typeof x === 'string' && x.includes('.github/workflows/')));

test('no drift (no workflows, gate registered): ok, nothing written', () => {
  const { run, calls, pantheonHome } = fakeRemote({ gods: godsYaml() });
  const rep = maintain(SLUG, { run, pantheonHome });
  assert.equal(rep.ok, true);
  assert.deepEqual(rep.findings, []);
  assert.equal(rep.gateCheck, 'checked');
  assert.equal(calls.filter(isWrite).length, 0);
  assert.match(formatMaintainReport(rep), /no drift/);
});

test('without --pantheon-home the gate check is skipped and said so', () => {
  const { run } = fakeRemote();
  const rep = maintain(SLUG, { run });
  assert.equal(rep.ok, true);
  assert.match(rep.gateCheck, /^skipped/);
  assert.match(formatMaintainReport(rep), /gate: skipped/);
});

test('only main: working-branch-remote finding; workflows read off the default branch', () => {
  const { run, calls } = fakeRemote({ branches: ['main'] });
  const rep = maintain(SLUG, { run });
  assert.equal(rep.ok, false);
  assert.equal(rep.workingBranch, null);
  assert.deepEqual(checks(rep.findings), ['working-branch-remote']);
  const dev = rep.findings[0];
  assert.deepEqual(
    { expected: dev.expected, actual: dev.actual, fixable: dev.fixable, step: dev.step },
    { expected: 'present (dev)', actual: 'missing', fixable: true, step: 'seed-dev-branch' }
  );
  const wfProbe = calls.find((c) => c[2]?.includes('.github/workflows'));
  assert.equal(wfProbe[2], `repos/${SLUG}/contents/.github/workflows`);
  assert.equal(calls.filter(isWrite).length, 0, 'report-only must not write');
});

test('protection off: one finding per drifted merge-button setting', () => {
  const { run } = fakeRemote({
    settings: { ...DESIRED_BRANCH_POLICY, allow_squash_merge: true, allow_rebase_merge: true }
  });
  const { findings } = checkDrift(SLUG, { run });
  assert.deepEqual(checks(findings), [
    'branch-policy.allow_rebase_merge',
    'branch-policy.allow_squash_merge'
  ]);
  for (const f of findings) {
    assert.equal(f.expected, false);
    assert.equal(f.actual, true);
    assert.equal(f.fixable, true);
    assert.equal(f.step, 'configure-branch-policy');
  }
});

const CI_YML = 'on:\n  pull_request:\njobs:\n  ci:\n    steps:\n      - run: npm test\n';
const PROMOTE_YML =
  'on:\n  push:\n    branches: [dev]\njobs:\n  p:\n    steps:\n' +
  '      - run: gh pr create --base main --head dev --title x --body y\n';
const PAGES_YML =
  'on:\n  push:\n    branches: [main]\npermissions:\n  pages: write\njobs:\n  d:\n' +
  '    steps:\n      - uses: actions/deploy-pages@v4\n';
const RELEASE_YML =
  "on:\n  push:\n    tags: ['v*']\njobs:\n  r:\n    steps:\n      - run: npm publish\n";
const workflowFixture = {
  workflows: ['ci.yml', 'promote.yml', 'pages.yml', 'release.yml'],
  workflowText: {
    'ci.yml': CI_YML,
    'promote.yml': PROMOTE_YML,
    'pages.yml': PAGES_YML,
    'release.yml': RELEASE_YML
  }
};
const byCheck = (findings) => Object.fromEntries(findings.map((f) => [f.check, f]));

test('existing .github/workflows on dev: one classified finding per file, not fixable', () => {
  const { run, calls } = fakeRemote(workflowFixture);
  const { findings, workflows } = checkDrift(SLUG, { run });
  const f = byCheck(findings);
  assert.deepEqual(Object.keys(f), [
    'github-workflows.ci.yml',
    'github-workflows.promote.yml',
    'github-workflows.pages.yml',
    'github-workflows.release.yml'
  ]);
  assert.deepEqual(
    findings.map((x) => [x.kind, x.action, x.fixable]),
    [
      ['gate', 'unknown', false],
      ['promotion', 'unknown', false],
      ['deploy', 'manual', false],
      ['release', 'manual', false]
    ]
  );
  assert.equal(f['github-workflows.ci.yml'].expected, 'absent');
  assert.match(f['github-workflows.ci.yml'].detail, /^dev:\.github\/workflows\/ci\.yml: /);
  assert.match(f['github-workflows.ci.yml'].detail, /--pantheon-home/);
  assert.match(f['github-workflows.pages.yml'].detail, /never removed automatically/);
  assert.equal(workflows.ref, 'dev');
  assert.ok(calls.some((c) => c[2] === `repos/${SLUG}/contents/.github/workflows?ref=dev`));
  assert.ok(calls.some((c) => c[2] === `repos/${SLUG}/contents/.github/workflows/ci.yml?ref=dev`));
});

test('gate registered: gate and promotion planned for removal, deploy/release stay manual', () => {
  const { run, pantheonHome } = fakeRemote({ ...workflowFixture, gods: godsYaml() });
  const { findings, workflows, gate } = checkDrift(SLUG, { run, pantheonHome });
  assert.deepEqual(gate, { known: true, registered: true, workingBranch: 'dev' });
  assert.deepEqual(
    workflows.items.map((i) => [i.file, i.action]),
    [
      ['ci.yml', 'remove'],
      ['promote.yml', 'remove'],
      ['pages.yml', 'manual'],
      ['release.yml', 'manual']
    ]
  );
  assert.match(byCheck(findings)['github-workflows.ci.yml'].detail, /vulcan nurse/);
});

test('gate not registered: gate and promotion blocked until gate_steps is', () => {
  const { run, pantheonHome } = fakeRemote({ ...workflowFixture, gods: godsYaml({ gate: false }) });
  const { workflows } = checkDrift(SLUG, { run, pantheonHome });
  assert.deepEqual(
    workflows.items.filter((i) => i.action === 'blocked').map((i) => i.file),
    ['ci.yml', 'promote.yml']
  );
  assert.match(workflows.items[0].detail, /has gate_steps/);
});

test('promotion needs the registered working_branch even with gate_steps', () => {
  const { run, pantheonHome } = fakeRemote({
    ...workflowFixture,
    gods: godsYaml({ workingBranch: null })
  });
  const { workflows } = checkDrift(SLUG, { run, pantheonHome });
  const promote = workflows.items.find((i) => i.file === 'promote.yml');
  assert.equal(promote.action, 'blocked');
  assert.match(promote.detail, /working_branch/);
});

test('workflows are read and planned on the resolved working branch (development), not dev', () => {
  const { run, calls, pantheonHome } = fakeRemote({
    ...workflowFixture,
    gods: godsYaml({ workingBranch: 'development' }),
    branches: ['main', 'dev', 'development']
  });
  const rep = maintain(SLUG, { run, pantheonHome });
  assert.equal(rep.workingBranch, 'development');
  assert.equal(rep.workflows.ref, 'development');
  assert.deepEqual(rep.gate, { known: true, registered: true, workingBranch: 'development' });
  assert.deepEqual(
    rep.workflows.items.filter((i) => i.action === 'remove').map((i) => i.file),
    ['ci.yml', 'promote.yml']
  );
  assert.match(
    byCheck(rep.findings)['github-workflows.ci.yml'].detail,
    /^development:\.github\/workflows\/ci\.yml: /
  );
  assert.ok(
    calls.some((c) => c[2] === `repos/${SLUG}/contents/.github/workflows/ci.yml?ref=development`)
  );
  assert.equal(
    calls.some(
      (c) =>
        typeof c[2] === 'string' && c[2].includes('.github/workflows') && c[2].endsWith('?ref=dev')
    ),
    false
  );
  // The registry is read once for the branch, the gate and the exceptions.
  assert.equal(
    calls.filter((c) => c[0] === 'git' && c.includes('origin/dev:pantheon.gods.yaml')).length,
    1
  );
});

test('a workflow_exceptions entry keeps the file as an advisory, not drift', () => {
  const gods =
    godsYaml() +
    '    workflow_exceptions:\n' +
    '      - file: pages.yml\n        reason: GitHub Pages deploy, no local path yet\n' +
    '      - file: release.yml\n        reason: npm publish\n        replacement: scripts/release\n';
  const { run, pantheonHome } = fakeRemote({
    workflows: ['pages.yml', 'release.yml'],
    workflowText: { 'pages.yml': PAGES_YML, 'release.yml': RELEASE_YML },
    gods
  });
  const rep = maintain(SLUG, { run, pantheonHome });
  assert.equal(rep.ok, true, 'excepted workflows are not drift');
  assert.deepEqual(
    rep.findings.map((f) => [f.check, f.action, f.advisory]),
    [
      ['github-workflows.pages.yml', 'excepted', true],
      ['github-workflows.release.yml', 'excepted', true]
    ]
  );
  assert.match(rep.findings[1].detail, /replacement: scripts\/release/);
  assert.match(formatMaintainReport(rep), /\[advisory\]/);
});

test('--fix never touches .github/workflows', () => {
  const { run, calls } = fakeRemote({ workflows: ['ci.yml'], workflowText: { 'ci.yml': CI_YML } });
  const rep = maintain(SLUG, { run, fix: true });
  assert.deepEqual(rep.fixes, []);
  assert.equal(calls.filter(isWrite).length, 0);
  assert.deepEqual(workflowWrites(calls.filter(isWrite)), []);
  assert.deepEqual(checks(rep.remaining), ['github-workflows.ci.yml']);
  assert.equal(rep.ok, false);
});

test('gods.yaml entry without gate_steps: fixable gate-steps drift', () => {
  const { run, pantheonHome } = fakeRemote({ gods: godsYaml({ gate: false }) });
  const { findings } = checkDrift(SLUG, { run, pantheonHome });
  assert.deepEqual(checks(findings), ['gate-steps']);
  assert.equal(findings[0].actual, 'missing');
  assert.equal(findings[0].fixable, true);
  assert.equal(findings[0].step, 'register-gate-steps');
});

test('no gods.yaml entry: unfixable gate-steps drift pointing at import', () => {
  const { run, pantheonHome } = fakeRemote({ gods: godsYaml({ entry: false }) });
  const { findings } = checkDrift(SLUG, { run, pantheonHome });
  // PANT-3801: an unregistered repo also has no promotion coverage.
  assert.deepEqual(checks(findings), ['gate-steps', 'promotion-coverage']);
  assert.equal(findings[0].fixable, false);
  assert.match(findings[0].detail, /vulcan import/);
});

test('--fix registers scripts/verify as the gate through a pantheon-v2 PR', () => {
  const { run, calls, pantheonHome, remote } = fakeRemote({ gods: godsYaml({ gate: false }) });
  const rep = maintain(SLUG, { run, fix: true, pantheonHome });
  assert.deepEqual(
    rep.fixes.map((f) => f.step),
    ['register-gate-steps']
  );
  assert.ok(rep.fixes[0].ok, rep.fixes[0].detail);
  assert.equal(rep.fixes[0].prUrl, 'https://github.com/acme/pantheon-v2/pull/9');
  assert.equal(remote.pushedGods, godsYaml());
  // PANT-3788: the shared pantheon-v2 checkout is not written.
  assert.equal(
    fs.readFileSync(path.join(pantheonHome, 'pantheon-v2', 'pantheon.gods.yaml'), 'utf8'),
    godsYaml({ gate: false })
  );
  assert.ok(calls.some((c) => c[0] === 'git' && c.includes('vulcan/gate-steps-widget')));
  assert.deepEqual(workflowWrites(calls), []);
  // The PR isn't merged yet, so origin still lacks the gate.
  assert.deepEqual(checks(rep.remaining), ['gate-steps']);
});

test('--fix with a declared --gate-step registers it instead of scripts/verify', () => {
  const { run, pantheonHome, remote } = fakeRemote({
    gods: godsYaml({ gate: false }),
    hasVerifyScript: false
  });
  const rep = maintain(SLUG, {
    run,
    fix: true,
    pantheonHome,
    gateSteps: [{ step: 'test', command: 'npm test' }]
  });
  assert.ok(rep.fixes[0].ok, rep.fixes[0].detail);
  assert.match(remote.pushedGods, /- step: test\n\s+command: "npm test"\n/);
});

test('--fix with no scripts/verify and nothing declared fails the gate step and writes nothing', () => {
  const { run, calls, pantheonHome } = fakeRemote({
    gods: godsYaml({ gate: false }),
    hasVerifyScript: false
  });
  const rep = maintain(SLUG, { run, fix: true, pantheonHome });
  assert.equal(rep.fixes[0].ok, false);
  assert.match(rep.fixes[0].detail, /scripts\/verify|--gate-step/);
  assert.equal(calls.filter(isWrite).length, 0);
});

test('missing repo: single unfixable finding, no further probes', () => {
  const { run, calls } = fakeRemote({ repoExists: false });
  const { findings } = checkDrift(SLUG, { run });
  assert.deepEqual(checks(findings), ['repo']);
  assert.equal(findings[0].fixable, false);
  assert.equal(calls.length, 1);
});

test('--fix runs only the drifted step (policy only)', () => {
  const { run, calls } = fakeRemote({
    settings: { ...DESIRED_BRANCH_POLICY, allow_squash_merge: true }
  });
  const rep = maintain(SLUG, { run, fix: true });
  assert.deepEqual(
    rep.fixes.map((f) => f.step),
    ['configure-branch-policy']
  );
  assert.ok(rep.fixes[0].ok);
  const writes = calls.filter(isWrite);
  assert.equal(writes.length, 1);
  assert.ok(writes[0].includes('PATCH'));
  assert.deepEqual(rep.remaining, []);
  assert.equal(rep.ok, true);
});

test('--fix with dev missing: seeds dev only; policy untouched, no workflow PR', () => {
  const { run, calls, remote } = fakeRemote({ branches: ['main'] });
  const rep = maintain(SLUG, { run, fix: true });
  assert.deepEqual(
    rep.fixes.map((f) => f.step),
    ['seed-dev-branch']
  );
  assert.ok(remote.branches.includes('dev'));
  assert.equal(calls.filter((c) => c.includes('PATCH')).length, 0);
  assert.equal(calls.filter((c) => c[0] === 'gh' && c[2] === 'create').length, 0);
  assert.deepEqual(rep.remaining, []);
  assert.equal(rep.ok, true);
});

// PANT-3439: pantheon-v2 lands work on dev, so a god registered there (suada,
// 12/12) is not on main. maintain must read dev, not report "no entry".
const hostDev = 'host:\n  name: pantheon\n  repo: acme/pantheon-v2\n  working_branch: dev\n';

test('gods.yaml entry only on pantheon-v2 dev: read from dev, gate-steps PR opened against dev', () => {
  const godsByBranch = {
    main: hostDev + godsYaml({ entry: false }),
    dev: hostDev + godsYaml({ gate: false })
  };
  const { run, calls, pantheonHome } = fakeRemote({ gods: godsByBranch.dev, godsByBranch });
  const { findings } = checkDrift(SLUG, { run, pantheonHome });
  assert.deepEqual(checks(findings), ['gate-steps']);
  assert.equal(findings[0].actual, 'missing');
  assert.equal(findings[0].fixable, true);
  assert.ok(calls.some((c) => c.includes('show') && c.includes('origin/dev:pantheon.gods.yaml')));

  const rep = maintain(SLUG, { run, pantheonHome, fix: true });
  assert.deepEqual(
    rep.fixes.map((f) => [f.step, f.ok]),
    [['register-gate-steps', true]]
  );
  const create = calls.find((c) => c[0] === 'gh' && c[1] === 'pr' && c[2] === 'create');
  assert.equal(create[create.indexOf('--base') + 1], 'dev');
  const clone = calls.find((c) => c[0] === 'git' && c[1] === 'clone');
  assert.equal(clone[clone.indexOf('--branch') + 1], 'dev');
  assert.ok(!calls.some((c) => c.includes('checkout') && c.includes('-B')));
});

test('gods.yaml entry with gate_steps only on dev: no drift', () => {
  const godsByBranch = {
    main: hostDev + godsYaml({ entry: false }),
    dev: hostDev + godsYaml()
  };
  const { run, pantheonHome } = fakeRemote({ gods: godsByBranch.dev, godsByBranch });
  assert.deepEqual(checkDrift(SLUG, { run, pantheonHome }).findings, []);
});

test('no host.working_branch: falls back to probing dev/development/develop', () => {
  const godsByBranch = {
    main: godsYaml({ entry: false }),
    development: godsYaml()
  };
  const { run, pantheonHome } = fakeRemote({ gods: godsByBranch.development, godsByBranch });
  assert.deepEqual(checkDrift(SLUG, { run, pantheonHome }).findings, []);
});

test('pantheon-v2 with only a default branch: still read from it', () => {
  const godsByBranch = { main: godsYaml({ gate: false }) };
  const { run, calls, pantheonHome } = fakeRemote({ gods: godsByBranch.main, godsByBranch });
  assert.deepEqual(checks(checkDrift(SLUG, { run, pantheonHome }).findings), ['gate-steps']);
  assert.ok(calls.some((c) => c.includes('show') && c.includes('origin/main:pantheon.gods.yaml')));
});

test('--pantheon-home may be the pantheon-v2 checkout itself, not only its parent', () => {
  const { run, pantheonHome } = fakeRemote({ gods: godsYaml() });
  const rep = maintain(SLUG, { run, pantheonHome: path.join(pantheonHome, 'pantheon-v2') });
  assert.equal(rep.gateCheck, 'checked');
  assert.deepEqual(rep.findings, []);
});

// PANT-3792: branch existence is probed by name, never read off the 30-branch
// first page of `gh api repos/<slug>/branches`.
const manyBranches = (extra) => [
  'main',
  ...Array.from({ length: 169 }, (_, i) => `feature-${String(i).padStart(3, '0')}`),
  ...extra
];

test('PANT-3792 a repo with more than 30 branches, dev among the later ones: no drift', () => {
  const { run, calls, remote } = fakeRemote({ branches: manyBranches(['dev']) });
  // A page-reading probe would see 30 branches, none of them dev.
  assert.ok(remote.branches.indexOf('dev') >= 30);
  const rep = maintain(SLUG, { run, fix: true });
  assert.equal(rep.ok, true, JSON.stringify(rep.findings));
  assert.equal(rep.workingBranch, 'dev');
  assert.ok(calls.some((c) => c[0] === 'gh' && c[2] === `repos/${SLUG}/branches/dev`));
  assert.equal(calls.filter(isWrite).length, 0);
});

test('PANT-3792 a repo on development: no drift, workflows read on development, no dev seeded', () => {
  const { run, calls } = fakeRemote({ branches: manyBranches(['development']) });
  const rep = maintain(SLUG, { run, fix: true });
  assert.equal(rep.ok, true, JSON.stringify(rep.findings));
  assert.equal(rep.workingBranch, 'development');
  const wfProbe = calls.find((c) => c[2]?.includes('.github/workflows'));
  assert.equal(wfProbe[2], `repos/${SLUG}/contents/.github/workflows?ref=development`);
  assert.equal(calls.filter(isWrite).length, 0, 'must not seed a stray dev');
});

test('PANT-3792 registry working_branch is tried first', () => {
  const gods = godsYaml({ workingBranch: 'development' });
  const { run, calls, pantheonHome } = fakeRemote({
    gods,
    branches: ['main', 'dev', 'development']
  });
  const rep = maintain(SLUG, { run, pantheonHome });
  assert.equal(rep.ok, true, JSON.stringify(rep.findings));
  assert.equal(rep.workingBranch, 'development');
  const probes = calls.filter(
    (c) => c[0] === 'gh' && c[2]?.startsWith(`repos/${SLUG}/branches/`) && c.includes('.name')
  );
  assert.deepEqual(
    probes.map((c) => c[2]),
    [`repos/${SLUG}/branches/development`]
  );
});

test('PANT-3792 registered working_branch missing on the remote: reported, never seeded', () => {
  const gods = godsYaml({ workingBranch: 'development' });
  const { run, calls, pantheonHome } = fakeRemote({ gods, branches: ['main'] });
  const rep = maintain(SLUG, { run, pantheonHome, fix: true });
  assert.equal(rep.ok, false);
  const wb = rep.findings.find((f) => f.check === 'working-branch-remote');
  assert.equal(wb.expected, 'present (development)');
  assert.equal(wb.fixable, false);
  assert.match(wb.detail, /development/);
  assert.equal(calls.filter(isWrite).length, 0);
});

test('PANT-3792 seedDevBranch refuses when the remote already has dev', () => {
  const { run, calls } = fakeRemote({ branches: ['main', 'dev'] });
  const r = seedDevBranch(run, { url: `git@github.com:${SLUG}.git`, repo: 'widget' });
  assert.equal(r.ok, false);
  assert.match(r.detail, /already has a dev branch/);
  assert.equal(calls.filter(isWrite).length, 0);
});

test('PANT-3792 seedDevBranch refuses when the remote heads cannot be read', () => {
  const run = (cmd, args) =>
    cmd === 'git' && args[0] === 'ls-remote'
      ? { code: 128, stdout: '', stderr: 'Permission denied' }
      : { code: 0, stdout: '', stderr: '' };
  const r = seedDevBranch(run, { url: `git@github.com:${SLUG}.git`, repo: 'widget' });
  assert.equal(r.ok, false);
  assert.match(r.detail, /could not list/);
});

test('PANT-3792 a failed branch probe is reported as unreadable, not as a missing branch', () => {
  const { run: base } = fakeRemote();
  const run = (cmd, args) =>
    cmd === 'gh' && /\/branches\/[^/]+$/.test(args[1] ?? '') && args.includes('.name')
      ? { code: 1, stdout: '', stderr: 'HTTP 502' }
      : base(cmd, args);
  const rep = maintain(SLUG, { run, fix: true });
  assert.deepEqual(checks(rep.findings), ['branches']);
  assert.equal(rep.findings[0].fixable, false);
  assert.deepEqual(rep.fixes, []);
});

// PANT-3801: the promotion audit inside maintain.
test('promotion: skipped without --pantheon-home, and said so', () => {
  const { run } = fakeRemote();
  const rep = maintain(SLUG, { run });
  assert.match(
    rep.promotionCheck,
    /^skipped: the promotion policy is read from pantheon.gods.yaml/
  );
  assert.match(formatMaintainReport(rep), /promotion: skipped/);
});

test('promotion: policy comes from the gods.yaml entry and is reported', () => {
  const { run, pantheonHome } = fakeRemote({
    gods: godsYaml({ workingBranch: 'development' }),
    branches: ['main', 'dev', 'development']
  });
  const rep = maintain(SLUG, { run, pantheonHome });
  assert.equal(rep.ok, true, JSON.stringify(rep.findings));
  assert.equal(rep.promotionCheck, 'checked');
  assert.equal(rep.promotion.policy.workingBranch, 'development');
  assert.equal(rep.promotion.policy.promotionMerge.mode, 'human');
  assert.equal(rep.promotion.workingBranch, 'development');
  assert.match(
    formatMaintainReport(rep),
    /promotion: working branch development \(pantheon-v2 dev:pantheon.gods.yaml\); promotion merge: human; main behind by 0 commit\(s\); GitHub default branch main/
  );
});

test('promotion: entry without working_branch is unfixable drift; --fix leaves it', () => {
  const { run, calls, pantheonHome } = fakeRemote({ gods: godsYaml({ workingBranch: null }) });
  const rep = maintain(SLUG, { run, fix: true, pantheonHome });
  assert.deepEqual(checks(rep.findings), ['working-branch']);
  assert.equal(rep.findings[0].fixable, false);
  assert.deepEqual(rep.fixes, []);
  assert.deepEqual(checks(rep.remaining), ['working-branch']);
  assert.equal(rep.ok, false);
  assert.equal(calls.filter(isWrite).length, 0);
});

test('promotion: lagging main and a leftover promote.yml PR are advisory, exit zero', () => {
  const { run, pantheonHome } = fakeRemote({
    gods: godsYaml(),
    lag: { ahead_by: 80, behind_by: 0, oldest: '2026-09-01T00:00:00Z' },
    pulls: [{ number: 30, head: 'dev', sha: 'x', created_at: '2026-09-02T00:00:00Z', url: 'u30' }]
  });
  const rep = maintain(SLUG, { run, pantheonHome, now: new Date('2026-12-28T00:00:00Z') });
  assert.equal(rep.ok, true);
  assert.deepEqual(checks(rep.findings), ['superseded-promotion-pr', 'main-lag', 'promotion-pr']);
  assert.ok(rep.findings.every((f) => f.advisory && !f.fixable));
  assert.match(formatMaintainReport(rep), /no drift; 3 advisory item\(s\)/);
});

// PANT-3794 (vulcan#59): local verification.
test('missing scripts/verify with detectable tests: finding points at nurse', () => {
  const { run } = fakeRemote({
    tree: { 'package.json': '100644', 'test/a.test.mjs': '100644', '.githooks/pre-push': '100755' },
    fileText: { 'package.json': JSON.stringify({ scripts: { test: 'node --test', build: 'tsc' } }) }
  });
  const rep = maintain(SLUG, { run });
  assert.equal(rep.ok, false);
  const f = rep.findings.find((x) => x.check === 'verify-script');
  assert.equal(f.actual, 'missing');
  assert.equal(f.fixable, false);
  assert.match(f.detail, /vulcan nurse/);
  assert.match(f.detail, /node: build, test/);
});

test('no detectable tests: a no-tests finding, never a trivially passing script', () => {
  const { run } = fakeRemote({
    tree: { 'package.json': '100644', '.githooks/pre-push': '100755' },
    fileText: {
      'package.json': JSON.stringify({
        scripts: { test: 'echo "Error: no test specified" && exit 1' }
      })
    }
  });
  const rep = maintain(SLUG, { run });
  const f = rep.findings.find((x) => x.check === 'verify-script');
  assert.equal(f.actual, 'missing; no detectable tests');
  assert.match(f.detail, /does not scaffold/);
});

test('non-executable scripts/verify and missing hook are both reported', () => {
  const { run } = fakeRemote({ tree: { 'scripts/verify': '100644' } });
  const rep = maintain(SLUG, { run });
  assert.deepEqual(
    rep.findings.map((f) => [f.check, f.actual]),
    [
      ['verify-script', 'not executable'],
      ['pre-push-hook', 'missing']
    ]
  );
  assert.match(rep.findings[1].detail, /core\.hooksPath \.githooks/);
});

test('branch protection refused by the plan: advisory not-enforceable, still ok', () => {
  const { run, calls } = fakeRemote({
    protection: { main: 'not-enforceable', dev: 'not-enforceable' }
  });
  const rep = maintain(SLUG, { run, fix: true });
  assert.equal(rep.ok, true);
  assert.deepEqual(checks(rep.findings), ['branch-protection.main', 'branch-protection.dev']);
  assert.ok(rep.findings.every((f) => f.actual === 'not-enforceable' && f.advisory));
  assert.equal(calls.filter(isWrite).length, 0);
  assert.match(formatMaintainReport(rep), /no drift; 2 advisory item\(s\)[\s\S]*\[advisory\]/);
});

test('unprotected branches: --fix protects exactly those', () => {
  const { run, calls, remote } = fakeRemote({
    protection: { main: 'protected', dev: 'unprotected' }
  });
  const report = maintain(SLUG, { run });
  assert.equal(report.ok, false);
  assert.deepEqual(checks(report.findings), ['branch-protection.dev']);
  const fixed = maintain(SLUG, { run, fix: true });
  assert.equal(fixed.ok, true);
  assert.deepEqual(
    fixed.fixes.map((x) => [x.step, x.ok]),
    [['protect-branches', true]]
  );
  const puts = calls.filter((c) => c.includes('PUT'));
  assert.equal(puts.length, 1);
  assert.equal(puts[0][2], `repos/${SLUG}/branches/dev/protection`);
  assert.ok(puts[0].includes('enforce_admins=true'));
  assert.equal(remote.protection.dev, 'protected');
});

// PANT-3799: the product standard, read off .pHive/project-profile.yaml.
const PROFILE = '.pHive/project-profile.yaml';

test('product standard: reported for every repo, never drift', () => {
  const { run } = fakeRemote();
  const rep = maintain(SLUG, { run });
  assert.equal(rep.ok, true, 'an undeclared standard does not fail maintain');
  assert.deepEqual(rep.findings, []);
  assert.equal(rep.productStandard.profile, 'missing');
  assert.deepEqual(
    rep.productStandard.items.map((i) => [i.key, i.status]),
    [
      ['ui', 'undeclared'],
      ['runs_alone', 'undeclared'],
      ['download', 'undeclared'],
      ['links_optional', 'undeclared']
    ]
  );
  assert.match(
    formatMaintainReport(rep),
    /product standard \(product\): UI undeclared; runs alone undeclared; download undeclared; links optional undeclared \[\.pHive\/project-profile\.yaml missing\]/
  );
});

test('product standard: each declared item is said, read from dev', () => {
  const { run, calls } = fakeRemote({
    fileText: {
      [PROFILE]:
        'kind: product\nproduct_standard:\n  ui: web/ dashboard\n  runs_alone: true\n' +
        '  download: "planned: PANT-1"\n  links_optional: no\n'
    }
  });
  const rep = maintain(SLUG, { run });
  assert.deepEqual(
    rep.productStandard.items.map((i) => i.status),
    ['met', 'met', 'planned', 'not-met']
  );
  assert.equal(rep.productStandard.meets, false);
  assert.ok(calls.some((c) => c[2] === `repos/${SLUG}/contents/${PROFILE}?ref=dev`));
  assert.match(
    formatMaintainReport(rep),
    /UI yes \(web\/ dashboard\); runs alone yes; download planned \(planned: PANT-1\); links optional no$/m
  );
});

test('product standard: a library is exempt only with a reason', () => {
  const exempt = fakeRemote({
    fileText: {
      [PROFILE]: 'kind: library\nproduct_standard:\n  exempt_reason: shared SDK, no users\n'
    }
  });
  const rep = maintain(SLUG, { run: exempt.run });
  assert.equal(rep.productStandard.exempt, true);
  assert.equal(rep.productStandard.meets, true);
  assert.match(
    formatMaintainReport(rep),
    /product standard: exempt \(library: shared SDK, no users\)/
  );

  const noReason = fakeRemote({ fileText: { [PROFILE]: 'kind: tool\n' } });
  const rep2 = maintain(SLUG, { run: noReason.run });
  assert.equal(rep2.productStandard.exempt, false);
  assert.match(rep2.productStandard.problem, /exempt only with product_standard.exempt_reason/);
});

// PANT-3792 x PANT-3794 / PANT-3801: local verification, protection and the
// promotion audit use the resolved working branch, not a hard-coded dev.
test('PANT-3792 a repo on development: verify files and protection are read on development', () => {
  const { run, calls } = fakeRemote({
    branches: ['main', 'development'],
    protection: { main: 'protected', development: 'unprotected' }
  });
  const rep = maintain(SLUG, { run });
  assert.deepEqual(checks(rep.findings), ['branch-protection.development']);
  assert.ok(!calls.some((c) => c[2] === `repos/${SLUG}/branches/dev/protection`));
  assert.ok(calls.some((c) => c.some((x) => String(x).includes('ref=development'))));
});

test('PANT-3792 registered branch missing: one working-branch-remote finding, no duplicate', () => {
  const { run, pantheonHome } = fakeRemote({
    gods: godsYaml({ workingBranch: 'development' }),
    branches: ['main']
  });
  const rep = maintain(SLUG, { run, pantheonHome });
  assert.equal(rep.findings.filter((f) => f.check === 'working-branch-remote').length, 1);
  assert.ok(!rep.findings.some((f) => f.actual === 'missing on GitHub'));
});

test('PANT-3792 registry without working_branch: the remedy names the resolved branch', () => {
  const { run, pantheonHome } = fakeRemote({
    gods: godsYaml({ workingBranch: null }),
    branches: ['main', 'development']
  });
  const rep = maintain(SLUG, { run, pantheonHome });
  const wb = rep.findings.find((f) => f.check === 'working-branch');
  assert.match(wb.detail, /working_branch: development/);
  assert.equal(rep.workingBranch, 'development');
});
