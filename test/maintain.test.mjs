import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkDrift, maintain, formatMaintainReport } from '../lib/maintain.mjs';
import { shippedSettings } from '../lib/settings.mjs';
import { renderRules, rulePaths } from '../lib/rule-file.mjs';
import { UAT_CHECKLIST_PATH } from '../lib/uat-checklist.mjs';
import { sha256 } from '../lib/known-outputs.mjs';
import {
  DESIRED_BRANCH_POLICY,
  checkGodsYamlRegistered,
  registerGateSteps,
  seedDevBranch
} from '../lib/provision.mjs';

const SLUG = 'acme/widget';
const RULE_PATH = rulePaths().rulePath;
const HOOK_URL = 'https://pantheon.example.com/api/github/webhook';
// The webhook check compares against PANTHEON_WEBHOOK_URL when set; keep the
// shell's value out of these tests.
delete process.env.PANTHEON_WEBHOOK_URL;
const pantheonHook = (over = {}) => ({
  id: 7,
  active: true,
  events: ['issues'],
  config: { url: HOOK_URL, content_type: 'json' },
  last_response: { code: 202 },
  ...over
});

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
    hooks: [pantheonHook()],
    openIssues: [],
    tickets: [],
    // PANT-3801 promotion state: GitHub default branch, open PRs into main,
    // the working branch's lead over main, and branch head SHAs.
    defaultBranch: 'main',
    pulls: [],
    lag: { ahead_by: 0, behind_by: 0, oldest: null },
    heads: {},
    ...overrides
  };
  // PANT-4474: a healthy repo has today's rule file and a UAT checklist.
  remote.fileText = { [RULE_PATH]: renderRules(), ...remote.fileText };
  remote.tree = { [UAT_CHECKLIST_PATH]: '100644', ...remote.tree };
  let pantheonHome;
  if (remote.gods !== undefined) {
    pantheonHome = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-maintain-ph-'));
    fs.mkdirSync(path.join(pantheonHome, 'pantheon-v2', '.git'), { recursive: true });
    fs.writeFileSync(path.join(pantheonHome, 'pantheon-v2', 'pantheon.gods.yaml'), remote.gods);
  }
  const calls = [];
  const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' });
  const notFound = { code: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' };
  const run = (cmd, args = [], opts = {}) => {
    calls.push([cmd, ...args]);
    const a = args.join(' ');
    // PANT-3790: the board connection (issues webhook, open issues' tickets).
    if (cmd === 'gh' && a === `api repos/${SLUG}/hooks?per_page=100`) {
      return ok(JSON.stringify(remote.hooks));
    }
    if (cmd === 'gh' && a.startsWith(`api --paginate repos/${SLUG}/issues?state=open`)) {
      return ok(remote.openIssues.join('\n'));
    }
    if (cmd === 'multica' && args[0] === 'issue' && args[1] === 'list') {
      const url = args[args.indexOf('--metadata') + 1].split('=').slice(1).join('=');
      return ok(JSON.stringify({ issues: remote.tickets.includes(url) ? [{ id: 't' }] : [] }));
    }
    if (cmd === 'portunus') return ok('hook-secret');
    if (
      cmd === 'gh' &&
      args[1] === '-X' &&
      args[2] === 'POST' &&
      args[3] === `repos/${SLUG}/hooks`
    ) {
      const hook = { id: 50, ...JSON.parse(opts.input), last_response: { code: null } };
      remote.hooks.push(hook);
      return ok(JSON.stringify(hook));
    }
    if (cmd === 'gh' && /hooks\/\d+\/deliveries/.test(a)) {
      return ok(JSON.stringify(remote.pinged ? [{ id: 1, event: 'ping', status_code: 202 }] : []));
    }
    if (cmd === 'gh' && /hooks\/\d+\/pings$/.test(a)) {
      remote.pinged = true;
      for (const h of remote.hooks) h.last_response = { code: 202 };
      return ok();
    }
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
    // vs-08: the working branch head and its .vulcan/settings.yaml.
    if (cmd === 'gh' && args[1]?.startsWith(`repos/${SLUG}/commits/`)) {
      const b = decodeURIComponent(args[1].slice(`repos/${SLUG}/commits/`.length));
      return remote.branches.includes(b) ? ok(`${'c'.repeat(40)}\n`) : notFound;
    }
    if (cmd === 'gh' && args[1]?.startsWith(`repos/${SLUG}/contents/.vulcan/settings.yaml?`)) {
      return remote.override === undefined
        ? notFound
        : ok(Buffer.from(remote.override).toString('base64'));
    }
    if (
      cmd === 'gh' &&
      args[1]?.startsWith(`repos/${SLUG}/contents/`) &&
      args[1] !== `repos/${SLUG}/contents/scripts/verify?ref=dev`
    ) {
      const rel = args[1].slice(`repos/${SLUG}/contents/`.length).split('?')[0];
      if (rel in remote.fileText) return ok(Buffer.from(remote.fileText[rel]).toString('base64'));
      if (rel === 'release.json' || rel === 'update.config.json') return notFound;
      if (rel === '.pHive/project-profile.yaml' || rel === RULE_PATH) return notFound;
    }
    if (cmd === 'gh' && args[1] === `repos/${SLUG}/contents/scripts/verify?ref=dev`) {
      return remote.hasVerifyScript ? ok('scripts/verify\n') : notFound;
    }
    if (cmd === 'gh' && a.startsWith('pr list')) return ok('[]');
    if (cmd === 'gh' && a.startsWith('pr create'))
      return ok('https://github.com/acme/pantheon-v2/pull/9\n');
    // PANT-3793: pantheon-v2's own GitHub answers (default branch, branch
    // existence, file contents) and the Multica repo registry.
    const P2 = 'repos/acme/pantheon-v2';
    if (cmd === 'gh' && args[1] === P2 && args[3] === '.default_branch') {
      return remote.p2DefaultBranch === null
        ? notFound
        : ok(`${remote.p2DefaultBranch ?? 'main'}\n`);
    }
    const p2Branch = args[1]?.match(/^repos\/acme\/pantheon-v2\/branches\/([^/]+)$/);
    if (cmd === 'gh' && p2Branch) {
      const known = remote.godsByBranch ? Object.keys(remote.godsByBranch) : ['main', 'dev'];
      return known.includes(decodeURIComponent(p2Branch[1])) ? ok(`${p2Branch[1]}\n`) : notFound;
    }
    if (cmd === 'gh' && args[1]?.startsWith(`${P2}/contents/`)) {
      const [rel, query] = args[1].slice(`${P2}/contents/`.length).split('?');
      const branch = decodeURIComponent(query.replace(/^ref=/, ''));
      const text = rel.endsWith('client-repos.yaml')
        ? remote.clientRepos
        : remote.godsByBranch
          ? remote.godsByBranch[branch]
          : remote.gods;
      return text === undefined ? notFound : ok(Buffer.from(text).toString('base64'));
    }
    if (cmd === 'multica' && a === 'repo list --output json') {
      return ok(JSON.stringify((remote.multicaRepos ?? []).map((url) => ({ url }))));
    }
    if (cmd === 'git' && args.includes('symbolic-ref')) return ok('origin/main\n');
    if (
      cmd === 'git' &&
      args.includes('show') &&
      args.at(-1).endsWith(':pantheon.client-repos.yaml')
    ) {
      return remote.clientRepos === undefined
        ? { code: 128, stdout: '', stderr: 'no such path' }
        : ok(remote.clientRepos);
    }
    // PANT-3439: `godsByBranch` models pantheon-v2 branches with different
    // gods.yaml text; fetching a branch it does not list fails.
    if (cmd === 'git' && remote.fetchFails && args.includes('fetch')) {
      return { code: 128, stdout: '', stderr: 'fatal: could not read from remote' };
    }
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

test('no drift (no workflows, gate registered): ok, nothing written', async () => {
  const { run, calls, pantheonHome } = fakeRemote({ gods: godsYaml() });
  const rep = await maintain(SLUG, { run, pantheonHome });
  assert.equal(rep.ok, true);
  assert.deepEqual(rep.findings, []);
  assert.equal(rep.gateCheck, 'checked');
  assert.equal(calls.filter(isWrite).length, 0);
  assert.match(formatMaintainReport(rep), /no drift/);
});

test('without --pantheon-home the gate check is skipped and said so', async () => {
  const { run } = fakeRemote();
  const rep = await maintain(SLUG, { run });
  assert.equal(rep.ok, true);
  assert.match(rep.gateCheck, /^skipped/);
  assert.match(formatMaintainReport(rep), /gate: skipped/);
});

test('only main: working-branch-remote finding; workflows read off the default branch', async () => {
  const { run, calls } = fakeRemote({ branches: ['main'] });
  const rep = await maintain(SLUG, { run });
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

test('protection off: one finding per drifted merge-button setting', async () => {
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

test('workflows are read and planned on the resolved working branch (development), not dev', async () => {
  const { run, calls, pantheonHome } = fakeRemote({
    ...workflowFixture,
    gods: godsYaml({ workingBranch: 'development' }),
    branches: ['main', 'dev', 'development']
  });
  const rep = await maintain(SLUG, { run, pantheonHome });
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

test('a workflow_exceptions entry keeps the file as an advisory, not drift', async () => {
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
  const rep = await maintain(SLUG, { run, pantheonHome });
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

test('--fix never touches .github/workflows', async () => {
  const { run, calls } = fakeRemote({ workflows: ['ci.yml'], workflowText: { 'ci.yml': CI_YML } });
  const rep = await maintain(SLUG, { run, fix: true });
  assert.deepEqual(rep.fixes, []);
  assert.equal(calls.filter(isWrite).length, 0);
  assert.deepEqual(workflowWrites(calls.filter(isWrite)), []);
  assert.deepEqual(checks(rep.remaining), ['github-workflows.ci.yml']);
  assert.equal(rep.ok, false);
});

test('gods.yaml entry without gate_steps: fixable gate-steps drift', async () => {
  const { run, pantheonHome } = fakeRemote({ gods: godsYaml({ gate: false }) });
  const { findings } = checkDrift(SLUG, { run, pantheonHome });
  assert.deepEqual(checks(findings), ['gate-steps']);
  assert.equal(findings[0].actual, 'missing');
  assert.equal(findings[0].fixable, true);
  assert.equal(findings[0].step, 'register-gate-steps');
});

test('no gods.yaml entry: unfixable gate-steps drift pointing at import', async () => {
  const { run, pantheonHome } = fakeRemote({ gods: godsYaml({ entry: false }) });
  const { findings } = checkDrift(SLUG, { run, pantheonHome });
  // PANT-3801: an unregistered repo also has no promotion coverage.
  assert.deepEqual(checks(findings), ['gate-steps', 'promotion-coverage']);
  assert.equal(findings[0].fixable, false);
  assert.match(findings[0].detail, /vulcan import/);
});

test('--fix registers scripts/verify as the gate through a pantheon-v2 PR', async () => {
  const { run, calls, pantheonHome, remote } = fakeRemote({ gods: godsYaml({ gate: false }) });
  const rep = await maintain(SLUG, { run, fix: true, pantheonHome });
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

test('--fix with a declared --gate-step registers it instead of scripts/verify', async () => {
  const { run, pantheonHome, remote } = fakeRemote({
    gods: godsYaml({ gate: false }),
    hasVerifyScript: false
  });
  const rep = await maintain(SLUG, {
    run,
    fix: true,
    pantheonHome,
    gateSteps: [{ step: 'test', command: 'npm test' }]
  });
  assert.ok(rep.fixes[0].ok, rep.fixes[0].detail);
  assert.match(remote.pushedGods, /- step: test\n\s+command: "npm test"\n/);
});

test('--fix with no scripts/verify and nothing declared fails the gate step and writes nothing', async () => {
  const { run, calls, pantheonHome } = fakeRemote({
    gods: godsYaml({ gate: false }),
    hasVerifyScript: false
  });
  const rep = await maintain(SLUG, { run, fix: true, pantheonHome });
  assert.equal(rep.fixes[0].ok, false);
  assert.match(rep.fixes[0].detail, /scripts\/verify|--gate-step/);
  assert.equal(calls.filter(isWrite).length, 0);
});

test('missing repo: single unfixable finding, no further probes', async () => {
  const { run, calls } = fakeRemote({ repoExists: false });
  const { findings } = checkDrift(SLUG, { run });
  assert.deepEqual(checks(findings), ['repo']);
  assert.equal(findings[0].fixable, false);
  assert.equal(calls.length, 1);
});

test('--fix runs only the drifted step (policy only)', async () => {
  const { run, calls } = fakeRemote({
    settings: { ...DESIRED_BRANCH_POLICY, allow_squash_merge: true }
  });
  const rep = await maintain(SLUG, { run, fix: true });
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

test('--fix with dev missing: seeds dev only; policy untouched, no workflow PR', async () => {
  const { run, calls, remote } = fakeRemote({ branches: ['main'] });
  const rep = await maintain(SLUG, { run, fix: true });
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

test('gods.yaml entry only on pantheon-v2 dev: read from dev, gate-steps PR opened against dev', async () => {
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

  const rep = await maintain(SLUG, { run, pantheonHome, fix: true });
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

test('gods.yaml entry with gate_steps only on dev: no drift', async () => {
  const godsByBranch = {
    main: hostDev + godsYaml({ entry: false }),
    dev: hostDev + godsYaml()
  };
  const { run, pantheonHome } = fakeRemote({ gods: godsByBranch.dev, godsByBranch });
  assert.deepEqual(checkDrift(SLUG, { run, pantheonHome }).findings, []);
});

test('no host.working_branch: falls back to probing dev/development/develop', async () => {
  const godsByBranch = {
    main: godsYaml({ entry: false }),
    development: godsYaml()
  };
  const { run, pantheonHome } = fakeRemote({ gods: godsByBranch.development, godsByBranch });
  assert.deepEqual(checkDrift(SLUG, { run, pantheonHome }).findings, []);
});

test('pantheon-v2 with only a default branch: still read from it', async () => {
  const godsByBranch = { main: godsYaml({ gate: false }) };
  const { run, calls, pantheonHome } = fakeRemote({ gods: godsByBranch.main, godsByBranch });
  assert.deepEqual(checks(checkDrift(SLUG, { run, pantheonHome }).findings), ['gate-steps']);
  assert.ok(calls.some((c) => c.includes('show') && c.includes('origin/main:pantheon.gods.yaml')));
});

test('--pantheon-home may be the pantheon-v2 checkout itself, not only its parent', async () => {
  const { run, pantheonHome } = fakeRemote({ gods: godsYaml() });
  const rep = await maintain(SLUG, { run, pantheonHome: path.join(pantheonHome, 'pantheon-v2') });
  assert.equal(rep.gateCheck, 'checked');
  assert.deepEqual(rep.findings, []);
});

// PANT-3790: the repo's connection to the board.
const ISSUE = 'https://github.com/acme/widget/issues/';
const noSleep = async () => {};

test('missing issues webhook: fixable issues-webhook finding', async () => {
  const { run, pantheonHome } = fakeRemote({ gods: godsYaml(), hooks: [] });
  const rep = await maintain(SLUG, { run, pantheonHome });
  assert.equal(rep.ok, false);
  const f = rep.findings.find((x) => x.check === 'issues-webhook');
  assert.equal(f.actual, 'missing');
  assert.equal(f.fixable, true);
  assert.equal(f.step, 'install-issues-webhook');
  assert.match(formatMaintainReport(rep), /issues-webhook: .*got missing \[fixable\]/);
});

test('failing issues webhook (last delivery 401): reported with the reason', async () => {
  const { run, pantheonHome } = fakeRemote({
    gods: godsYaml(),
    hooks: [pantheonHook({ last_response: { code: 401 } })]
  });
  const rep = await maintain(SLUG, { run, pantheonHome });
  const f = rep.findings.find((x) => x.check === 'issues-webhook');
  assert.deepEqual(f.actual, ['last delivery answered 401']);
});

test('without --pantheon-home the board connection is not checked', async () => {
  const { run, calls } = fakeRemote({ hooks: [] });
  const rep = await maintain(SLUG, { run });
  assert.equal(rep.ok, true);
  assert.equal(calls.filter((c) => c.join(' ').includes('/hooks')).length, 0);
});

test('open issues without a ticket: fixable untracked-issues finding listing them', async () => {
  const { run, pantheonHome } = fakeRemote({
    gods: godsYaml(),
    openIssues: [ISSUE + '1', ISSUE + '2'],
    tickets: [ISSUE + '1']
  });
  const rep = await maintain(SLUG, { run, pantheonHome });
  assert.deepEqual(checks(rep.findings), ['untracked-issues']);
  assert.deepEqual(rep.findings[0].actual, [ISSUE + '2']);
  assert.equal(rep.findings[0].step, 'import-open-issues');
});

test('--fix installs the webhook, then imports the open issues; a second run changes nothing', async () => {
  const { remote, run, calls, pantheonHome } = fakeRemote({
    gods: godsYaml(),
    hooks: [],
    openIssues: [ISSUE + '1']
  });
  const posted = [];
  const runHttp = async (method, url) => {
    posted.push(`${method} ${url}`);
    remote.tickets.push(ISSUE + '1');
    return { code: 200, stdout: JSON.stringify({ created: 1, linked: 0 }), stderr: '' };
  };
  const env = {
    PANTHEON_WEBHOOK_URL: HOOK_URL,
    PANTHEON_API_URL: 'http://core:8080',
    PANTHEON_CALLER_TOKEN: 'tok'
  };
  const rep = await maintain(SLUG, { run, runHttp, sleep: noSleep, env, pantheonHome, fix: true });
  assert.deepEqual(
    rep.fixes.map((x) => [x.step, x.ok]),
    [
      ['install-issues-webhook', true],
      ['import-open-issues', true]
    ]
  );
  assert.match(rep.fixes[0].detail, /created; ping answered 202/);
  assert.deepEqual(posted, [
    'POST http://core:8080/api/github/repos/acme/widget/issues/import-open'
  ]);
  assert.equal(remote.hooks.length, 1);
  assert.deepEqual(remote.hooks[0].events, ['issues']);
  assert.deepEqual(rep.remaining, []);
  assert.equal(rep.ok, true);
  // The secret went over stdin only.
  assert.ok(!calls.some((c) => c.join(' ').includes('hook-secret')));

  const before = calls.length;
  const again = await maintain(SLUG, {
    run,
    runHttp,
    sleep: noSleep,
    env,
    pantheonHome,
    fix: true
  });
  assert.equal(again.ok, true);
  assert.equal(again.fixes, undefined);
  assert.equal(calls.slice(before).filter(isWrite).length, 0);
  assert.equal(posted.length, 1);
});

// PANT-3792: branch existence is probed by name, never read off the 30-branch
// first page of `gh api repos/<slug>/branches`.
const manyBranches = (extra) => [
  'main',
  ...Array.from({ length: 169 }, (_, i) => `feature-${String(i).padStart(3, '0')}`),
  ...extra
];

test('PANT-3792 a repo with more than 30 branches, dev among the later ones: no drift', async () => {
  const { run, calls, remote } = fakeRemote({ branches: manyBranches(['dev']) });
  // A page-reading probe would see 30 branches, none of them dev.
  assert.ok(remote.branches.indexOf('dev') >= 30);
  const rep = await maintain(SLUG, { run, fix: true });
  assert.equal(rep.ok, true, JSON.stringify(rep.findings));
  assert.equal(rep.workingBranch, 'dev');
  assert.ok(calls.some((c) => c[0] === 'gh' && c[2] === `repos/${SLUG}/branches/dev`));
  assert.equal(calls.filter(isWrite).length, 0);
});

test('PANT-3792 a repo on development: no drift, workflows read on development, no dev seeded', async () => {
  const { run, calls } = fakeRemote({ branches: manyBranches(['development']) });
  const rep = await maintain(SLUG, { run, fix: true });
  assert.equal(rep.ok, true, JSON.stringify(rep.findings));
  assert.equal(rep.workingBranch, 'development');
  const wfProbe = calls.find((c) => c[2]?.includes('.github/workflows'));
  assert.equal(wfProbe[2], `repos/${SLUG}/contents/.github/workflows?ref=development`);
  assert.equal(calls.filter(isWrite).length, 0, 'must not seed a stray dev');
});

test('PANT-3792 registry working_branch is tried first', async () => {
  const gods = godsYaml({ workingBranch: 'development' });
  const { run, calls, pantheonHome } = fakeRemote({
    gods,
    branches: ['main', 'dev', 'development']
  });
  const rep = await maintain(SLUG, { run, pantheonHome });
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

test('PANT-3792 registered working_branch missing on the remote: reported, never seeded', async () => {
  const gods = godsYaml({ workingBranch: 'development' });
  const { run, calls, pantheonHome } = fakeRemote({ gods, branches: ['main'] });
  const rep = await maintain(SLUG, { run, pantheonHome, fix: true });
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

test('PANT-3792 a failed branch probe is reported as unreadable, not as a missing branch', async () => {
  const { run: base } = fakeRemote();
  const run = (cmd, args) =>
    cmd === 'gh' && /\/branches\/[^/]+$/.test(args[1] ?? '') && args.includes('.name')
      ? { code: 1, stdout: '', stderr: 'HTTP 502' }
      : base(cmd, args);
  const rep = await maintain(SLUG, { run, fix: true });
  assert.deepEqual(checks(rep.findings), ['branches']);
  assert.equal(rep.findings[0].fixable, false);
  assert.deepEqual(rep.fixes, []);
});

// PANT-3801: the promotion audit inside maintain.
test('promotion: skipped without --pantheon-home, and said so', async () => {
  const { run } = fakeRemote();
  const rep = await maintain(SLUG, { run });
  assert.match(
    rep.promotionCheck,
    /^skipped: the promotion policy is read from pantheon.gods.yaml/
  );
  assert.match(formatMaintainReport(rep), /promotion: skipped/);
});

test('promotion: policy comes from the gods.yaml entry and is reported', async () => {
  const { run, pantheonHome } = fakeRemote({
    gods: godsYaml({ workingBranch: 'development' }),
    branches: ['main', 'dev', 'development']
  });
  const rep = await maintain(SLUG, { run, pantheonHome });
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

test('promotion: entry without working_branch is unfixable drift; --fix leaves it', async () => {
  const { run, calls, pantheonHome } = fakeRemote({ gods: godsYaml({ workingBranch: null }) });
  const rep = await maintain(SLUG, { run, fix: true, pantheonHome });
  assert.deepEqual(checks(rep.findings), ['working-branch']);
  assert.equal(rep.findings[0].fixable, false);
  assert.deepEqual(rep.fixes, []);
  assert.deepEqual(checks(rep.remaining), ['working-branch']);
  assert.equal(rep.ok, false);
  assert.equal(calls.filter(isWrite).length, 0);
});

test('promotion: lagging main and a leftover promote.yml PR are advisory, exit zero', async () => {
  const { run, pantheonHome } = fakeRemote({
    gods: godsYaml(),
    lag: { ahead_by: 80, behind_by: 0, oldest: '2026-09-01T00:00:00Z' },
    pulls: [{ number: 30, head: 'dev', sha: 'x', created_at: '2026-09-02T00:00:00Z', url: 'u30' }]
  });
  const rep = await maintain(SLUG, { run, pantheonHome, now: new Date('2026-12-28T00:00:00Z') });
  assert.equal(rep.ok, true);
  assert.deepEqual(checks(rep.findings), ['superseded-promotion-pr', 'main-lag', 'promotion-pr']);
  assert.ok(rep.findings.every((f) => f.advisory && !f.fixable));
  assert.match(formatMaintainReport(rep), /no drift; 3 advisory item\(s\)/);
});

// PANT-3794 (vulcan#59): local verification.
test('missing scripts/verify with detectable tests: finding points at nurse', async () => {
  const { run } = fakeRemote({
    tree: { 'package.json': '100644', 'test/a.test.mjs': '100644', '.githooks/pre-push': '100755' },
    fileText: { 'package.json': JSON.stringify({ scripts: { test: 'node --test', build: 'tsc' } }) }
  });
  const rep = await maintain(SLUG, { run });
  assert.equal(rep.ok, false);
  const f = rep.findings.find((x) => x.check === 'verify-script');
  assert.equal(f.actual, 'missing');
  assert.equal(f.fixable, false);
  assert.match(f.detail, /vulcan nurse/);
  assert.match(f.detail, /node: build, test/);
});

test('no detectable tests: a no-tests finding, never a trivially passing script', async () => {
  const { run } = fakeRemote({
    tree: { 'package.json': '100644', '.githooks/pre-push': '100755' },
    fileText: {
      'package.json': JSON.stringify({
        scripts: { test: 'echo "Error: no test specified" && exit 1' }
      })
    }
  });
  const rep = await maintain(SLUG, { run });
  const f = rep.findings.find((x) => x.check === 'verify-script');
  assert.equal(f.actual, 'missing; no detectable tests');
  assert.match(f.detail, /does not scaffold/);
});

test('non-executable scripts/verify and missing hook are both reported', async () => {
  const { run } = fakeRemote({ tree: { 'scripts/verify': '100644' } });
  const rep = await maintain(SLUG, { run });
  assert.deepEqual(
    rep.findings.map((f) => [f.check, f.actual]),
    [
      ['verify-script', 'not executable'],
      ['pre-push-hook', 'missing']
    ]
  );
  assert.match(rep.findings[1].detail, /core\.hooksPath \.githooks/);
});

test('branch protection refused by the plan: advisory not-enforceable, still ok', async () => {
  const { run, calls } = fakeRemote({
    protection: { main: 'not-enforceable', dev: 'not-enforceable' }
  });
  const rep = await maintain(SLUG, { run, fix: true });
  assert.equal(rep.ok, true);
  assert.deepEqual(checks(rep.findings), ['branch-protection.main', 'branch-protection.dev']);
  assert.ok(rep.findings.every((f) => f.actual === 'not-enforceable' && f.advisory));
  assert.equal(calls.filter(isWrite).length, 0);
  assert.match(formatMaintainReport(rep), /no drift; 2 advisory item\(s\)[\s\S]*\[advisory\]/);
});

test('unprotected branches: --fix protects exactly those', async () => {
  const { run, calls, remote } = fakeRemote({
    protection: { main: 'protected', dev: 'unprotected' }
  });
  const report = await maintain(SLUG, { run });
  assert.equal(report.ok, false);
  assert.deepEqual(checks(report.findings), ['branch-protection.dev']);
  const fixed = await maintain(SLUG, { run, fix: true });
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

test('product standard: reported for every repo, never drift', async () => {
  const { run } = fakeRemote();
  const rep = await maintain(SLUG, { run });
  assert.equal(rep.ok, true, 'an undeclared standard does not fail maintain');
  assert.deepEqual(rep.findings, []);
  assert.equal(rep.productStandard.profile, 'missing');
  assert.deepEqual(
    rep.productStandard.items.map((i) => [i.key, i.status]),
    [
      ['ui', 'undeclared'],
      ['runs_alone', 'undeclared'],
      ['download', 'undeclared'],
      ['links_optional', 'undeclared'],
      ['connections', 'undeclared']
    ]
  );
  assert.match(
    formatMaintainReport(rep),
    /product standard \(product\): UI undeclared; runs alone undeclared; download undeclared; links optional undeclared; connections undeclared \[\.pHive\/project-profile\.yaml missing\]/
  );
});

test('product standard: each declared item is said, read from dev', async () => {
  const { run, calls } = fakeRemote({
    fileText: {
      [PROFILE]:
        'kind: product\nproduct_standard:\n  ui: web/ dashboard\n  runs_alone: true\n' +
        '  download: "planned: PANT-1"\n  links_optional: no\n  connections: "planned: PANT-2"\n'
    }
  });
  const rep = await maintain(SLUG, { run });
  assert.deepEqual(
    rep.productStandard.items.map((i) => i.status),
    ['met', 'met', 'planned', 'not-met', 'planned']
  );
  assert.equal(rep.productStandard.meets, false);
  assert.ok(calls.some((c) => c[2] === `repos/${SLUG}/contents/${PROFILE}?ref=dev`));
  assert.match(
    formatMaintainReport(rep),
    /UI yes \(web\/ dashboard\); runs alone yes; download planned \(planned: PANT-1\); links optional no; connections planned \(planned: PANT-2\)$/m
  );
});

test('product standard: a library is exempt only with a reason', async () => {
  const exempt = fakeRemote({
    fileText: {
      [PROFILE]: 'kind: library\nproduct_standard:\n  exempt_reason: shared SDK, no users\n'
    }
  });
  const rep = await maintain(SLUG, { run: exempt.run });
  assert.equal(rep.productStandard.exempt, true);
  assert.equal(rep.productStandard.meets, true);
  assert.match(
    formatMaintainReport(rep),
    /product standard: exempt \(library: shared SDK, no users\)/
  );

  const noReason = fakeRemote({ fileText: { [PROFILE]: 'kind: tool\n' } });
  const rep2 = await maintain(SLUG, { run: noReason.run });
  assert.equal(rep2.productStandard.exempt, false);
  assert.match(rep2.productStandard.problem, /exempt only with product_standard.exempt_reason/);
});

// PANT-4449 (ln-05): local names, read off the working branch; advisory.
test('local names: fixed default port and no name are reported, never drift', async () => {
  const { run } = fakeRemote({
    tree: {
      'scripts/verify': '100755',
      '.githooks/pre-push': '100755',
      'server/index.mjs': '100644',
      'test/server.test.mjs': '100644'
    },
    fileText: {
      'server/index.mjs': "server.listen(process.env.PORT || 3000, '127.0.0.1');\n",
      'test/server.test.mjs': 'server.listen(9999);\n'
    }
  });
  const rep = await maintain(SLUG, { run });
  assert.equal(rep.ok, true, 'local-names findings do not fail maintain');
  assert.deepEqual(
    rep.localNames.findings.map((f) => [f.check, f.actual]),
    [
      ['fixed-default-port', 3000],
      ['no-name', 'no local_names block']
    ]
  );
  const text = formatMaintainReport(rep);
  assert.match(text, /^local names: 2 finding\(s\) \[advisory\] \(read 1 of 1 source files; on the list: not checked \(local only\)\)$/m);
  assert.match(text, /^ {2}- fixed-default-port: server\/index\.mjs:1 /m);
});

test('local names: an exempt library is not reported', async () => {
  const { run } = fakeRemote({
    tree: { 'scripts/verify': '100755', '.githooks/pre-push': '100755', 'src/demo.mjs': '100644' },
    fileText: {
      [PROFILE]: 'kind: library\nproduct_standard:\n  exempt_reason: shared SDK, no users\n',
      'src/demo.mjs': 'server.listen(8080);\n'
    }
  });
  const rep = await maintain(SLUG, { run });
  assert.equal(rep.localNames.exempt, true);
  assert.deepEqual(rep.localNames.findings, []);
  assert.match(formatMaintainReport(rep), /^local names: exempt \(library: shared SDK, no users\)$/m);
});

// PANT-3792 x PANT-3794 / PANT-3801: local verification, protection and the
// promotion audit use the resolved working branch, not a hard-coded dev.
test('PANT-3792 a repo on development: verify files and protection are read on development', async () => {
  const { run, calls } = fakeRemote({
    branches: ['main', 'development'],
    protection: { main: 'protected', development: 'unprotected' }
  });
  const rep = await maintain(SLUG, { run });
  assert.deepEqual(checks(rep.findings), ['branch-protection.development']);
  assert.ok(!calls.some((c) => c[2] === `repos/${SLUG}/branches/dev/protection`));
  assert.ok(calls.some((c) => c.some((x) => String(x).includes('ref=development'))));
});

test('PANT-3792 registered branch missing: one working-branch-remote finding, no duplicate', async () => {
  const { run, pantheonHome } = fakeRemote({
    gods: godsYaml({ workingBranch: 'development' }),
    branches: ['main']
  });
  const rep = await maintain(SLUG, { run, pantheonHome });
  assert.equal(rep.findings.filter((f) => f.check === 'working-branch-remote').length, 1);
  assert.ok(!rep.findings.some((f) => f.actual === 'missing on GitHub'));
});

test('PANT-3792 registry without working_branch: the remedy names the resolved branch', async () => {
  const { run, pantheonHome } = fakeRemote({
    gods: godsYaml({ workingBranch: null }),
    branches: ['main', 'development']
  });
  const rep = await maintain(SLUG, { run, pantheonHome });
  const wb = rep.findings.find((f) => f.check === 'working-branch');
  assert.match(wb.detail, /working_branch: development/);
  assert.equal(rep.workingBranch, 'development');
});

// PANT-3793: the shared pantheon-v2 checkout's origin/HEAD still says main
// while GitHub's default branch (and the working branch) is dev.
const clientRepos = ({ gate = true } = {}) =>
  'gods_tenant: dostal-tech\nclients:\n  acme-client:\n' +
  '    - name: widget\n      source: https://github.com/acme/widget\n      branch: development\n' +
  (gate ? '      gate_steps:\n        - step: verify\n          command: scripts/verify\n' : '');

test('PANT-3793 stale origin/HEAD (main): the registry is read off dev, not main', () => {
  const godsByBranch = { main: godsYaml({ entry: false }), dev: hostDev + godsYaml() };
  const { run, calls, pantheonHome } = fakeRemote({
    gods: godsByBranch.dev,
    godsByBranch,
    p2DefaultBranch: 'dev'
  });
  assert.deepEqual(checkDrift(SLUG, { run, pantheonHome }).findings, []);
  assert.ok(calls.some((c) => c.includes('show') && c.includes('origin/dev:pantheon.gods.yaml')));
  assert.ok(!calls.some((c) => c.includes('show') && c.includes('origin/main:pantheon.gods.yaml')));
  // GitHub answered, so the stale local symbolic ref was never consulted.
  assert.ok(!calls.some((c) => c.includes('symbolic-ref')));
});

test('PANT-3793 stale origin/HEAD and fetch failing: dev found and read through GitHub', () => {
  const godsByBranch = { main: godsYaml({ entry: false }), dev: godsYaml() };
  const { run, calls, pantheonHome } = fakeRemote({
    gods: godsByBranch.dev,
    godsByBranch,
    fetchFails: true
  });
  assert.deepEqual(checkDrift(SLUG, { run, pantheonHome }).findings, []);
  assert.ok(
    calls.some(
      (c) => c[0] === 'gh' && c[2] === 'repos/acme/pantheon-v2/contents/pantheon.gods.yaml?ref=dev'
    )
  );
});

test('PANT-3793 checkGodsYamlRegistered reports where the default branch came from', () => {
  const godsByBranch = { main: godsYaml({ entry: false }), dev: hostDev + godsYaml() };
  const { run, pantheonHome } = fakeRemote({
    gods: godsByBranch.dev,
    godsByBranch,
    p2DefaultBranch: null
  });
  const check = checkGodsYamlRegistered(
    run,
    path.join(pantheonHome, 'pantheon-v2'),
    'widget',
    SLUG
  );
  // No GitHub answer and no remote HEAD: the local symref is the last resort, and says so.
  assert.equal(check.defaultSource, 'local origin/HEAD');
  assert.equal(check.baseBranch, 'dev');
  assert.equal(check.registeredIn, 'gods');
});

test('PANT-3793 a registry PR never targets main: gate-steps drift unfixable, --fix writes nothing', async () => {
  const godsByBranch = { main: godsYaml({ gate: false }) };
  const { run, calls, pantheonHome } = fakeRemote({ gods: godsByBranch.main, godsByBranch });
  const { findings } = checkDrift(SLUG, { run, pantheonHome });
  assert.deepEqual(checks(findings), ['gate-steps']);
  assert.equal(findings[0].fixable, false);
  assert.match(findings[0].detail, /refusing to open a PR against pantheon-v2 main/);
  const rep = await maintain(SLUG, { run, pantheonHome, fix: true });
  assert.ok(!calls.some((c) => c[0] === 'gh' && c[1] === 'pr' && c[2] === 'create'));
  assert.ok(!calls.some((c) => c[0] === 'git' && c[1] === 'clone'));
  assert.equal(rep.ok, false);

  const r = registerGateSteps(run, {
    pantheonV2Path: path.join(pantheonHome, 'pantheon-v2'),
    repo: 'widget',
    slug: SLUG,
    gateSteps: [{ step: 'verify', command: 'scripts/verify' }]
  });
  assert.equal(r.ok, false);
  assert.match(r.detail, /^register-gate-steps: refusing .* main \(release-only\)/);
});

test('PANT-3793 a client repo in pantheon.client-repos.yaml counts as registered', () => {
  const godsByBranch = {
    main: godsYaml({ entry: false }),
    dev: hostDev + godsYaml({ entry: false })
  };
  const { run, pantheonHome } = fakeRemote({
    gods: godsByBranch.dev,
    godsByBranch,
    branches: ['main', 'development'],
    protection: { main: 'protected', development: 'protected' },
    clientRepos: clientRepos()
  });
  const rep = checkDrift(SLUG, { run, pantheonHome });
  assert.deepEqual(rep.findings, []);
  // Its `branch` is the working branch the probes and the promotion audit use.
  assert.equal(rep.workingBranch, 'development');
  assert.equal(rep.promotion.policy.entryKind, 'client');
  assert.equal(rep.promotion.policy.workingBranch, 'development');
  assert.equal(rep.promotion.policy.source, 'pantheon-v2 dev:pantheon.client-repos.yaml');
});

test('PANT-3793 a client repo without gate_steps: drift naming client-repos.yaml, not fixable', async () => {
  const godsByBranch = {
    main: godsYaml({ entry: false }),
    dev: hostDev + godsYaml({ entry: false })
  };
  const { run, calls, pantheonHome } = fakeRemote({
    gods: godsByBranch.dev,
    godsByBranch,
    branches: ['main', 'development'],
    protection: { main: 'protected', development: 'protected' },
    clientRepos: clientRepos({ gate: false })
  });
  const { findings } = checkDrift(SLUG, { run, pantheonHome });
  assert.deepEqual(checks(findings), ['gate-steps']);
  assert.equal(findings[0].fixable, false);
  assert.match(findings[0].detail, /dev:pantheon\.client-repos\.yaml \(client acme-client\)/);
  await maintain(SLUG, { run, pantheonHome, fix: true });
  assert.ok(!calls.some((c) => c[0] === 'gh' && c[1] === 'pr' && c[2] === 'create'));
});

test('PANT-3793 the host entry counts as registered', () => {
  const host =
    'host:\n  name: pantheon\n  repo: acme/widget\n  working_branch: dev\n' +
    '  gate_steps:\n    - step: verify\n      command: scripts/verify\n';
  const godsByBranch = { main: host + 'gods: []\n', dev: host + 'gods: []\n' };
  const { run, pantheonHome } = fakeRemote({ gods: godsByBranch.dev, godsByBranch });
  const rep = checkDrift(SLUG, { run, pantheonHome });
  assert.deepEqual(rep.findings, []);
  assert.equal(rep.promotion.policy.entryKind, 'host');
});

test('PANT-3793 registered in Multica only: a distinct finding naming both registries', () => {
  const godsByBranch = {
    main: godsYaml({ entry: false }),
    dev: hostDev + godsYaml({ entry: false })
  };
  const { run, pantheonHome } = fakeRemote({
    gods: godsByBranch.dev,
    godsByBranch,
    multicaRepos: ['https://github.com/acme/widget']
  });
  const gate = checkDrift(SLUG, { run, pantheonHome }).findings.find(
    (f) => f.check === 'gate-steps'
  );
  assert.equal(gate.actual, 'registered in Multica only');
  assert.equal(gate.fixable, false);
  assert.match(gate.detail, /pantheon-v2 dev: as a god in pantheon\.gods\.yaml/);
  assert.match(gate.detail, /pantheon\.client-repos\.yaml/);

  const other = fakeRemote({
    gods: godsByBranch.dev,
    godsByBranch,
    multicaRepos: ['https://github.com/acme/widget-two']
  });
  const plain = checkDrift(SLUG, {
    run: other.run,
    pantheonHome: other.pantheonHome
  }).findings.find((f) => f.check === 'gate-steps');
  assert.equal(plain.actual, 'not in pantheon-v2 gods.yaml or client-repos.yaml');
});

// vs-03 (PANT-3948): the branch policy and the S-8 guards come from settings.
const oursWith = (layers = {}, places = {}) => {
  const s = structuredClone(shippedSettings('ours'));
  Object.assign(s.merged.layers, layers);
  Object.assign(s.merged.places, places);
  return s;
};

test('vs-03 the policy maintain checks is places.branch_policy; ours equals DESIRED_BRANCH_POLICY', () => {
  assert.deepEqual(shippedSettings('ours').merged.places.branch_policy, DESIRED_BRANCH_POLICY);
  const settings = oursWith(
    {},
    { branch_policy: { ...DESIRED_BRANCH_POLICY, delete_branch_on_merge: true } }
  );
  const { run } = fakeRemote();
  const { findings } = checkDrift(SLUG, { run, settings });
  assert.deepEqual(checks(findings), ['branch-policy.delete_branch_on_merge']);
  assert.equal(findings[0].expected, true);
});

test('vs-03 --fix writes places.branch_policy, not the old constant', async () => {
  const policy = { ...DESIRED_BRANCH_POLICY, delete_branch_on_merge: true };
  const { run, calls } = fakeRemote();
  await maintain(SLUG, { run, fix: true, settings: oursWith({}, { branch_policy: policy }) });
  const patch = calls.find((c) => c[0] === 'gh' && c.includes('PATCH'));
  assert.ok(patch.includes('delete_branch_on_merge=true'), patch.join(' '));
});

test('vs-03 a git layer that is allowed or open checks no branch policy (§6.1, B5)', () => {
  for (const git of [
    { choice: 'dev-then-main-merge', strictness: 'allowed', why: 'w', details: {} },
    { not_chosen: true }
  ]) {
    const settings = oursWith({ git });
    const { run, calls } = fakeRemote({
      settings: { ...DESIRED_BRANCH_POLICY, allow_squash_merge: true },
      fileText: { [RULE_PATH]: renderRules(settings) }
    });
    const { findings } = checkDrift(SLUG, { run, settings });
    assert.deepEqual(findings, []);
    assert.equal(
      calls.filter((c) => c[0] === 'gh' && c.includes('--jq') && c[2] === `repos/${SLUG}`).length,
      0
    );
  }
});

test('vs-03 S-8: a registry working_branch main cannot lower the required git layer', async () => {
  const { run, pantheonHome } = fakeRemote({ gods: godsYaml({ workingBranch: 'main' }) });
  const rep = await maintain(SLUG, { run, pantheonHome });
  assert.equal(rep.workingBranch, 'dev');
  const f = rep.findings.find((x) => x.check === 'working-branch-registry');
  assert.equal(f.advisory, true);
  assert.match(f.detail, /required git layer/);
});

test('vs-03 S-8: gate_steps without a verify step cannot lower the required merge gate', () => {
  const gods =
    'gods:\n  - name: widget\n    repo: acme/widget\n    phase: building\n    working_branch: dev\n' +
    '    gate_steps:\n      - step: lint\n        command: npm run lint\n';
  const { run, pantheonHome } = fakeRemote({ gods });
  const { findings } = checkDrift(SLUG, { run, pantheonHome });
  const f = findings.find((x) => x.check === 'gate-steps');
  assert.equal(f.actual, 'lowered');
  assert.equal(f.advisory, undefined);
  // A merge gate that is only preferred is not lowered by it.
  const preferred = oursWith({
    merge_gate: {
      choice: 'verify-plus-pantheon-gate',
      strictness: 'preferred',
      why: 'w',
      details: {}
    }
  });
  const again = checkDrift(SLUG, { run, pantheonHome, settings: preferred });
  assert.equal(
    again.findings.find((x) => x.check === 'gate-steps'),
    undefined
  );
});

// PANT-4224: the test policy is reported in its own section, advisory, so a
// repo's existing gate_steps keep passing until it is migrated.
test('test policy: suite map proposed, full-suite gate step reported, findings stay advisory', async () => {
  const { run, calls, pantheonHome } = fakeRemote({
    gods: godsYaml(),
    tree: {
      'scripts/verify': '100755',
      '.githooks/pre-push': '100755',
      'package.json': '100644',
      'test/a.test.mjs': '100644'
    },
    fileText: { 'package.json': JSON.stringify({ scripts: { test: 'node --test' } }) }
  });
  const rep = await maintain(SLUG, { run, pantheonHome });
  assert.equal(calls.filter((c) => c[2]?.includes('/git/trees/dev?')).length, 1);
  assert.equal(calls.filter((c) => c[2]?.includes('/contents/package.json?')).length, 1);
  assert.equal(rep.ok, true);
  assert.deepEqual(rep.findings, []);
  assert.equal(rep.testPolicy.state, 'checked');
  assert.equal(rep.testPolicy.proposal.suites.unit.command, 'npm test');
  assert.deepEqual(checks(rep.testPolicy.findings), [
    'test-policy.suite-map',
    'test-policy.gate-full-suite'
  ]);
  const text = formatMaintainReport(rep);
  assert.match(
    text,
    /test policy \(advisory\): suites none; smoke none; workers 2; release main at 07:41, 19:41/
  );
  assert.match(text, /advisory test-policy\.gate-full-suite: verify: scripts\/verify/);
});

// PANT-4474: words never stop work. maintain reports a rule file older than
// today's text and a repo without a UAT checklist.
test('PANT-4474 a rule file Vulcan wrote earlier is reported as older than the current rules', () => {
  const old = '# Pantheon Ways of Working\n\nan earlier render\n';
  const { run } = fakeRemote({ fileText: { [RULE_PATH]: old } });
  const known = new Set([sha256(old)]);
  const { findings } = checkDrift(SLUG, { run, known });
  assert.deepEqual(
    findings.filter((f) => f.check === 'ways-of-working'),
    [
      {
        check: 'ways-of-working',
        expected: 'current',
        actual: 'older than the current rules',
        fixable: false,
        detail: `${RULE_PATH}: run \`vulcan baseline --apply\` (or \`vulcan nurse\`) to open the PR`
      }
    ]
  );
});

test("PANT-4474 a missing rule file is drift; the repo's own rule file is only an advisory", () => {
  const missing = fakeRemote();
  delete missing.remote.fileText[RULE_PATH];
  const f1 = checkDrift(SLUG, { run: missing.run, known: new Set() }).findings;
  assert.equal(f1.find((f) => f.check === 'ways-of-working').actual, 'missing');

  const own = fakeRemote({ fileText: { [RULE_PATH]: '# Our own rules\n' } });
  const f2 = checkDrift(SLUG, { run: own.run, known: new Set() }).findings;
  const w = f2.find((f) => f.check === 'ways-of-working');
  assert.equal(w.actual, 'repo_owned');
  assert.equal(w.advisory, true);
});

test('PANT-4474 a repo without docs/uat-checklist.md is reported; one with it is not', () => {
  const tree = { 'scripts/verify': '100755', '.githooks/pre-push': '100755' };
  const without = fakeRemote({ tree });
  delete without.remote.tree[UAT_CHECKLIST_PATH];
  const f1 = checkDrift(SLUG, { run: without.run }).findings;
  assert.deepEqual(
    f1.filter((f) => f.check === 'uat-checklist'),
    [
      {
        check: 'uat-checklist',
        expected: 'present',
        actual: 'missing',
        fixable: false,
        detail: `${UAT_CHECKLIST_PATH}: run \`vulcan baseline --apply\` (or \`vulcan nurse\`) to open the PR`
      }
    ]
  );
  const withIt = fakeRemote();
  assert.deepEqual(
    checkDrift(SLUG, { run: withIt.run }).findings.filter((f) => f.check === 'uat-checklist'),
    []
  );
});
