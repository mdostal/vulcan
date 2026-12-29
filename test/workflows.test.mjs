import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  REMOVE_WORKFLOWS_BRANCH,
  classifyWorkflow,
  formatWorkflowsReport,
  planWorkflowMigration,
  removeWorkflowsPr,
  reportWorkflows,
  stripWorkflowRefs,
  workflowExceptions
} from '../lib/workflows.mjs';
import { loadSettings } from '../lib/settings.mjs';

const CI =
  'on:\n  pull_request:\n  push:\n    branches: [dev]\njobs:\n  t:\n    steps:\n      - run: npm ci\n      - run: npm test\n';
const MANUAL_CI = 'on: workflow_dispatch\njobs:\n  t:\n    steps:\n      - run: npm test\n';
const NIGHTLY =
  "on:\n  schedule:\n    - cron: '0 3 * * *'\njobs:\n  t:\n    steps:\n      - run: npm test\n";
const DOCKER = 'on:\n  pull_request:\njobs:\n  i:\n    steps:\n      - run: docker build -t x .\n';
const DOCS_GATE =
  'on:\n  pull_request:\njobs:\n  d:\n    steps:\n      - run: mkdocs build --strict\n';
const PROMOTE =
  'on:\n  push:\n    branches: [dev]\njobs:\n  p:\n    steps:\n      - run: gh pr create --base main --head dev --title release\n';
const PAGES =
  'on:\n  push:\n    branches: [main]\npermissions:\n  pages: write\njobs:\n  d:\n    steps:\n      - run: npm run build\n      - uses: actions/deploy-pages@v4\n';
const CI_THAT_PUBLISHES =
  'on:\n  push:\n    tags: [v*]\n  pull_request:\njobs:\n  t:\n    steps:\n      - run: npm test\n      - run: npm publish\n';

test('classifyWorkflow: each kind from its content signal', () => {
  assert.deepEqual(classifyWorkflow('ci.yml', CI), {
    file: 'ci.yml',
    kind: 'gate',
    reason: 'node checks'
  });
  assert.equal(classifyWorkflow('docker.yml', DOCKER).kind, 'gate');
  assert.equal(classifyWorkflow('docs.yml', DOCS_GATE).reason, 'docs build');
  assert.equal(classifyWorkflow('promote.yml', PROMOTE).kind, 'promotion');
  assert.deepEqual(classifyWorkflow('deploy-page.yml', PAGES), {
    file: 'deploy-page.yml',
    kind: 'deploy',
    reason: 'GitHub Pages deploy'
  });
});

test('classifyWorkflow: the riskiest kind wins', () => {
  // Tests plus a publish step: a release, never removed as a mere gate.
  assert.equal(classifyWorkflow('ci.yml', CI_THAT_PUBLISHES).kind, 'release');
  // A Pages deploy that also builds is a deploy.
  assert.equal(classifyWorkflow('pages.yml', PAGES).kind, 'deploy');
});

test('classifyWorkflow: a manual-only test run is a gate, a cron test run is not', () => {
  assert.equal(classifyWorkflow('ci.yml', MANUAL_CI).kind, 'gate');
  // No change trigger: falls through to the name ("nightly" names nothing).
  assert.equal(classifyWorkflow('nightly.yml', NIGHTLY).kind, 'other');
});

test('classifyWorkflow: falls back to the file name, then other', () => {
  assert.deepEqual(classifyWorkflow('publish.yml', ''), {
    file: 'publish.yml',
    kind: 'release',
    reason: 'file name'
  });
  assert.equal(classifyWorkflow('deploy-env.yml', null).kind, 'deploy');
  assert.equal(classifyWorkflow('lint.yml', '').kind, 'gate');
  assert.equal(classifyWorkflow('labeler.yml', 'on: issues\n').kind, 'other');
});

test('workflowExceptions keeps only items with a file and a reason', () => {
  assert.deepEqual(workflowExceptions(undefined), []);
  assert.deepEqual(
    workflowExceptions({
      workflow_exceptions: [
        { file: '.github/workflows/pages.yml', reason: 'Pages deploy', replacement: ' ' },
        { file: 'docker.yml', reason: 'image smoke', replacement: 'docker on dragon' },
        { file: 'x.yml' },
        'nope'
      ]
    }),
    [
      { file: 'pages.yml', reason: 'Pages deploy' },
      { file: 'docker.yml', reason: 'image smoke', replacement: 'docker on dragon' }
    ]
  );
});

const WFS = [
  { file: 'ci.yml', kind: 'gate', reason: 'node checks' },
  { file: 'promote.yml', kind: 'promotion', reason: 'opens a working-branch PR' },
  { file: 'pages.yml', kind: 'deploy', reason: 'GitHub Pages deploy' },
  { file: 'release.yml', kind: 'release', reason: 'GitHub release' }
];
const actions = (items) => Object.fromEntries(items.map((i) => [i.file, i.action]));

test('planWorkflowMigration: removable only once the replacement is registered', () => {
  assert.deepEqual(actions(planWorkflowMigration(WFS)), {
    'ci.yml': 'unknown',
    'promote.yml': 'unknown',
    'pages.yml': 'manual',
    'release.yml': 'manual'
  });
  assert.deepEqual(
    actions(
      planWorkflowMigration(WFS, { gate: { known: true, registered: false, workingBranch: 'dev' } })
    ),
    {
      'ci.yml': 'blocked',
      'promote.yml': 'blocked',
      'pages.yml': 'manual',
      'release.yml': 'manual'
    }
  );
  const noBranch = planWorkflowMigration(WFS, { gate: { known: true, registered: true } });
  assert.deepEqual(actions(noBranch), {
    'ci.yml': 'remove',
    'promote.yml': 'blocked',
    'pages.yml': 'manual',
    'release.yml': 'manual'
  });
  assert.match(noBranch[1].detail, /working_branch/);
  assert.deepEqual(
    actions(
      planWorkflowMigration(WFS, { gate: { known: true, registered: true, workingBranch: 'dev' } })
    ),
    { 'ci.yml': 'remove', 'promote.yml': 'remove', 'pages.yml': 'manual', 'release.yml': 'manual' }
  );
});

test('planWorkflowMigration: an exception keeps a file whatever its kind', () => {
  const items = planWorkflowMigration(WFS, {
    gate: { known: true, registered: true, workingBranch: 'dev' },
    exceptions: [
      { file: 'ci.yml', reason: 'needs a GPU runner' },
      { file: 'pages.yml', reason: 'Pages deploy', replacement: 'none yet' }
    ]
  });
  assert.deepEqual(actions(items), {
    'ci.yml': 'excepted',
    'promote.yml': 'remove',
    'pages.yml': 'excepted',
    'release.yml': 'manual'
  });
  assert.match(items[2].detail, /Pages deploy \(replacement: none yet\)/);
});

test('stripWorkflowRefs drops badges, unlinks links, reports prose mentions', () => {
  const readme = [
    '# widget',
    '',
    '[![CI](https://github.com/acme/widget/actions/workflows/ci.yml/badge.svg)](https://github.com/acme/widget/actions/workflows/ci.yml)',
    '![Pages](https://github.com/acme/widget/actions/workflows/pages.yml/badge.svg) ![Promote](https://github.com/acme/widget/actions/workflows/promote.yml/badge.svg)',
    '<a href="x"><img src="https://github.com/acme/widget/actions/workflows/promote.yml/badge.svg"></a>',
    'See [the CI run](https://github.com/acme/widget/actions/workflows/ci.yml) for details.',
    'CI is defined in .github/workflows/ci.yml today.',
    'ci.yml is a common name.'
  ].join('\n');
  const res = stripWorkflowRefs(readme, ['ci.yml', 'promote.yml']);
  assert.equal(res.changed, true);
  assert.equal(
    res.text,
    [
      '# widget',
      '',
      '![Pages](https://github.com/acme/widget/actions/workflows/pages.yml/badge.svg) ',
      'See the CI run for details.',
      'CI is defined in .github/workflows/ci.yml today.',
      'ci.yml is a common name.'
    ].join('\n')
  );
  assert.deepEqual(res.mentions, [5]);
  assert.deepEqual(stripWorkflowRefs('nothing here', ['ci.yml']), {
    text: 'nothing here',
    changed: false,
    mentions: []
  });
});

/**
 * A fake runner for removeWorkflowsPr: `git clone` writes `files` into the
 * target dir; every call is recorded, and `git add` snapshots the docs so
 * the test can read them after the throwaway clone is gone.
 */
function prRunner({ openPrs = [], files = {}, fail = null, staleBranch = false } = {}) {
  const calls = [];
  const added = {};
  let cloneDir;
  const run = (cmd, args) => {
    calls.push([cmd, ...args]);
    const key = `${cmd} ${args.find((a) => !a.startsWith('-') && a !== cloneDir) ?? ''}`;
    if (fail && key.startsWith(fail)) return { code: 1, stdout: '', stderr: `${fail} exploded` };
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'list') {
      return { code: 0, stdout: JSON.stringify(openPrs), stderr: '' };
    }
    if (cmd === 'gh' && args[0] === 'pr' && args[1] === 'create') {
      return { code: 0, stdout: 'https://github.com/acme/widget/pull/7\n', stderr: '' };
    }
    if (cmd === 'git' && args[0] === 'clone') {
      cloneDir = args.at(-1);
      for (const [rel, text] of Object.entries(files)) {
        fs.mkdirSync(path.dirname(path.join(cloneDir, rel)), { recursive: true });
        fs.writeFileSync(path.join(cloneDir, rel), text);
      }
      return { code: 0, stdout: '', stderr: '' };
    }
    if (cmd === 'git' && args[2] === 'ls-remote')
      return { code: staleBranch ? 0 : 2, stdout: '', stderr: '' };
    if (cmd === 'git' && args[2] === 'add') {
      for (const rel of args.slice(3))
        added[rel] = fs.readFileSync(path.join(cloneDir, rel), 'utf8');
    }
    return { code: 0, stdout: '', stderr: '' };
  };
  return { run, calls, added };
}

const TO_REMOVE = [
  { file: 'ci.yml', kind: 'gate' },
  { file: 'promote.yml', kind: 'promotion' }
];
const PR_ARGS = {
  slug: 'acme/widget',
  url: 'git@github.com:acme/widget.git',
  repo: 'widget',
  baseBranch: 'dev'
};

test('removeWorkflowsPr: removes the files, fixes docs, opens one PR', () => {
  const badge =
    '[![CI](https://github.com/acme/widget/actions/workflows/ci.yml/badge.svg)](https://github.com/acme/widget/actions/workflows/ci.yml)';
  const { run, calls, added } = prRunner({
    files: {
      'README.md': `# widget\n${badge}\n`,
      'docs/ci.md': 'Runs from .github/workflows/promote.yml.\n',
      '.github/workflows/ci.yml': CI,
      'node_modules/x/README.md': badge
    }
  });
  const r = removeWorkflowsPr(run, { ...PR_ARGS, workflows: TO_REMOVE });
  assert.equal(r.ok, true, r.detail);
  assert.equal(r.prUrl, 'https://github.com/acme/widget/pull/7');
  assert.deepEqual(r.removed, ['ci.yml', 'promote.yml']);
  assert.deepEqual(r.docs, ['README.md']);
  assert.deepEqual(r.mentions, ['docs/ci.md:1']);
  assert.equal(added['README.md'], '# widget\n');

  const git = calls
    .filter((c) => c[0] === 'git')
    .map((c) => (c[3] === 'ls-remote' ? 'ls-remote' : c[1] === 'clone' ? 'clone' : c[3]));
  assert.deepEqual(git, ['clone', 'ls-remote', 'checkout', 'rm', 'add', 'commit', 'push']);
  const rm = calls.find((c) => c[3] === 'rm');
  assert.deepEqual(rm.slice(5), ['.github/workflows/ci.yml', '.github/workflows/promote.yml']);
  const create = calls.find((c) => c[1] === 'pr' && c[2] === 'create');
  assert.equal(create[create.indexOf('--base') + 1], 'dev');
  assert.equal(create[create.indexOf('--head') + 1], REMOVE_WORKFLOWS_BRANCH);
  const body = create[create.indexOf('--body') + 1];
  assert.match(body, /ci\.yml` \(gate\): replaced by the repo's Pantheon `gate_steps`/);
  assert.match(body, /promote\.yml` \(promotion\): replaced by Pantheon's promotion PR/);
  assert.match(body, /`docs\/ci\.md:1`/);
});

test('removeWorkflowsPr: under the plain set the PR names scripts/verify, not Pantheon (vs-09)', () => {
  const { run, calls } = prRunner({ files: { '.github/workflows/ci.yml': CI } });
  const settings = loadSettings({ env: { VULCAN_SETTINGS_SET: 'plain' }, home: '/nonexistent' });
  const r = removeWorkflowsPr(run, { ...PR_ARGS, workflows: TO_REMOVE, settings });
  assert.equal(r.ok, true, r.detail);
  const create = calls.find((c) => c[1] === 'pr' && c[2] === 'create');
  const title = create[create.indexOf('--title') + 1];
  const body = create[create.indexOf('--body') + 1];
  const commit = calls.find((c) => c[3] === 'commit');
  assert.match(title, /replaced by scripts\/verify/);
  assert.match(body, /ci\.yml` \(gate\): replaced by `scripts\/verify`/);
  // From the subcommand on: the clone path before it holds TMPDIR, which may name anything.
  const message = commit.slice(3).join(' ');
  for (const text of [title, body, message]) assert.doesNotMatch(text, /pantheon/i);
});

test('removeWorkflowsPr: adopts an open PR instead of opening another', () => {
  const { run, calls } = prRunner({
    openPrs: [{ url: 'https://github.com/acme/widget/pull/3', number: 3 }]
  });
  const r = removeWorkflowsPr(run, { ...PR_ARGS, workflows: TO_REMOVE });
  assert.equal(r.ok, true);
  assert.equal(r.adopted, true);
  assert.equal(r.prUrl, 'https://github.com/acme/widget/pull/3');
  assert.equal(
    calls.some((c) => c[0] === 'git'),
    false
  );
});

test('removeWorkflowsPr: deletes a stale branch, reports a failed step, no-ops on nothing', () => {
  const stale = prRunner({ staleBranch: true });
  assert.equal(removeWorkflowsPr(stale.run, { ...PR_ARGS, workflows: TO_REMOVE }).ok, true);
  assert.ok(stale.calls.some((c) => c.includes('--delete') && c.includes(REMOVE_WORKFLOWS_BRANCH)));

  const failing = prRunner({ fail: 'git push' });
  const r = removeWorkflowsPr(failing.run, { ...PR_ARGS, workflows: TO_REMOVE });
  assert.equal(r.ok, false);
  assert.match(r.detail, /git push on vulcan\/remove-github-actions failed: git push exploded/);
  assert.equal(
    failing.calls.some((c) => c[1] === 'pr' && c[2] === 'create'),
    false
  );

  const none = prRunner();
  assert.deepEqual(removeWorkflowsPr(none.run, { ...PR_ARGS, workflows: [] }), {
    ok: true,
    removed: [],
    detail: 'no workflow to remove'
  });
  assert.equal(none.calls.length, 0);
});

test('reportWorkflows: classifies each repo read-only, formatWorkflowsReport tallies', () => {
  const remotes = {
    'acme/widget': { branches: ['main', 'dev'], workflows: { 'ci.yml': CI, 'pages.yml': PAGES } },
    'acme/bare': { branches: ['main'], workflows: {} },
    // Working branch `development` (as flayr): read there, not on main.
    'acme/social': { branches: ['main', 'development'], workflows: { 'ci.yml': CI } }
  };
  const calls = [];
  const run = (cmd, args) => {
    calls.push([cmd, ...args]);
    const api = args[0] === 'api' ? args[1] : '';
    const m = /^repos\/([^/]+\/[^/]+)\/(.*)$/.exec(api);
    if (!m) return { code: 1, stdout: '', stderr: 'unexpected' };
    const r = remotes[m[1]];
    const rest = m[2].replace(/\?ref=.*$/, '');
    const byName = /^branches\/(.+)$/.exec(rest);
    if (byName) {
      const name = decodeURIComponent(byName[1]);
      return r.branches.includes(name)
        ? { code: 0, stdout: `${name}\n`, stderr: '' }
        : { code: 1, stdout: '', stderr: 'gh: Branch not found (HTTP 404)' };
    }
    if (rest === 'branches') {
      return { code: 0, stdout: JSON.stringify(r.branches.map((name) => ({ name }))), stderr: '' };
    }
    if (rest === 'contents/.github/workflows') {
      const names = Object.keys(r.workflows);
      return names.length
        ? { code: 0, stdout: names.join('\n') + '\n', stderr: '' }
        : { code: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' };
    }
    const file = rest.replace('contents/.github/workflows/', '');
    if (r.workflows[file]) {
      return { code: 0, stdout: Buffer.from(r.workflows[file]).toString('base64'), stderr: '' };
    }
    return { code: 1, stdout: '', stderr: `unexpected ${rest}` };
  };
  const rep = reportWorkflows(run, ['acme/widget', 'acme/bare', 'acme/social']);
  assert.equal(rep.audited, 3);
  assert.equal(rep.withWorkflows, 2);
  assert.deepEqual(rep.kinds, { gate: 2, deploy: 1 });
  assert.deepEqual(rep.actions, { unknown: 2, manual: 1 });
  assert.equal(rep.repos[0].ref, 'dev');
  assert.equal(rep.repos[2].ref, 'development');
  assert.ok(
    calls.some((c) => c.includes('repos/acme/social/contents/.github/workflows?ref=development'))
  );
  assert.equal(
    calls.some((c) => c.includes('-X') || c.includes('--method')),
    false
  );
  assert.equal(
    formatWorkflowsReport(rep),
    [
      '2 of 3 repo(s) have workflows',
      'kinds: gate 2, deploy 1',
      'actions: unknown 2, manual 1',
      'acme/widget (dev):',
      '  - ci.yml: gate -> unknown (node checks)',
      '  - pages.yml: deploy -> manual (GitHub Pages deploy)',
      'acme/bare: no workflows',
      'acme/social (development):',
      '  - ci.yml: gate -> unknown (node checks)'
    ].join('\n')
  );
});
