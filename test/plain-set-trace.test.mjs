// vs-09 (PANT-3954): the plain set leaves no trace of the operator's own
// systems. `vulcan provision --kickoff`, `vulcan baseline --apply` and
// `vulcan nurse` run under VULCAN_SETTINGS_SET=plain against the recording
// fakes; nothing they push, commit, branch, title, describe or spawn names
// Pantheon, Multica, Mnemosyne, Portunus, Consus, core-api, gods.yaml or the
// operator (done-when #3). The word "Vulcan" (the tool's own name), `.pHive/`
// and plugin-hive are allowed (design §6.4).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { makeRecordingFakes, normalizer, summarizeRecords } from './helpers/recording-fakes.mjs';
import { META_REPO_NAME, planProvision } from '../lib/provision.mjs';
import { loadSettings } from '../lib/settings.mjs';
import { renderRules } from '../lib/rule-file.mjs';

const TRACE = /pantheon|multica|mnemosyne|portunus|consus|core-api|gods\.yaml|dostal/i;
const PLAIN = { VULCAN_SETTINGS_SET: 'plain' };

// A small Node package with tests, no word of any trace term.
const NODE_TREE = {
  'README.md': '# plain-app\n\nA small Node package with tests.\n',
  'package.json': `${JSON.stringify(
    {
      name: 'plain-app',
      version: '1.0.0',
      type: 'module',
      scripts: { test: 'node --test test/*.test.js' }
    },
    null,
    2
  )}\n`,
  'src/index.js': 'export const add = (a, b) => a + b;\n',
  'test/index.test.js':
    "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\n" +
    "import { add } from '../src/index.js';\ntest('add', () => assert.equal(add(1, 2), 3));\n"
};

/**
 * Every trace hit in one run's records: where it was and the line. Temp and
 * sandbox paths are normalised first: they are the host's, not Vulcan's.
 */
function traces(f, records) {
  const { calls, pushes, prs } = normalizer({ root: f.root })(summarizeRecords(records));
  const hits = [];
  const scan = (where, text) => {
    for (const line of String(text ?? '').split('\n')) {
      if (TRACE.test(line)) hits.push(`${where}: ${line.trim().slice(0, 160)}`);
    }
  };
  for (const c of calls) {
    scan(`argv ${c.bin}`, c.argv.join(' '));
    if (c.stdin !== undefined) scan(`stdin ${c.bin} ${c.argv.slice(0, 2).join(' ')}`, c.stdin);
  }
  for (const p of pushes) {
    for (const ref of p.refs || []) {
      scan(`push branch`, ref.branch);
      for (const commit of ref.commits || []) {
        scan(`commit message on ${ref.branch}`, commit.message);
        for (const file of commit.files || []) {
          scan(`pushed path on ${ref.branch}`, file.path);
          scan(`pushed ${file.path} on ${ref.branch}`, file.content);
        }
      }
    }
  }
  for (const pr of prs) {
    scan('PR head', pr.head);
    scan('PR title', pr.title);
    scan('PR body', pr.body);
  }
  return hits;
}

/**
 * What the review squad does between the passes: merge each PR the first
 * pass opened into its base on the fake remote, then delete its branch.
 */
function mergePrs(f, prs) {
  // The fake `gh pr list` is always empty, so a later command may reopen a
  // PR an earlier one opened: merge each branch once.
  const heads = new Map(prs.map((pr) => [`${pr.repo} ${pr.head}`, pr]));
  for (const pr of heads.values()) {
    const work = fs.mkdtempSync(path.join(f.root, 'merge-'));
    f.git(['clone', '--quiet', f.remoteUrl(pr.repo), work]);
    f.git(['-C', work, 'checkout', '--quiet', pr.base]);
    f.git(['-C', work, 'merge', '--quiet', '--no-ff', '--no-edit', `origin/${pr.head}`]);
    f.git(['-C', work, 'push', '--quiet', 'origin', pr.base, `:${pr.head}`]);
    fs.rmSync(work, { recursive: true, force: true });
  }
}

function commands(slug, code) {
  return [
    ['provision', slug, '--kickoff', '--code-root', code],
    ['baseline', '--apply', '--json', '--repos', slug],
    ['nurse', slug, '--json']
  ];
}

for (const { slug, seed } of [
  { slug: 'acme/plain-new', seed: null },
  { slug: 'acme/plain-app', seed: { main: NODE_TREE, dev: {} } }
]) {
  test(`plain set: provision --kickoff, baseline --apply and nurse leave no trace (${slug})`, () => {
    const f = makeRecordingFakes();
    try {
      if (seed) f.createRemote(slug, { branches: seed });
      const code = path.join(f.root, 'code');
      fs.mkdirSync(code);
      // A meta repo where ours would look for one: plain (meta_repo '')
      // must neither record into it nor clone one.
      const metaFile = path.join(code, META_REPO_NAME, 'repos.yaml');
      fs.mkdirSync(path.dirname(metaFile));
      fs.writeFileSync(metaFile, '');

      const first = [];
      for (const args of commands(slug, code)) {
        const r = f.vulcan(args, { env: PLAIN });
        first.push({ args, r });
        assert.deepEqual(
          traces(f, r.records),
          [],
          `vulcan ${args[0]} left a trace under plain (exit ${r.code})\n${r.stderr}`
        );
        assert.deepEqual(
          r.records.filter((x) => x.bin === 'multica').map((x) => x.argv.join(' ')),
          [],
          `vulcan ${args[0]} spawned multica under plain`
        );
      }
      assert.equal(fs.readFileSync(metaFile, 'utf8'), '', 'repos.yaml was written under plain');
      assert.deepEqual(fs.readdirSync(path.dirname(metaFile)), ['repos.yaml']);
      // Something was actually written: the scan above is not vacuous.
      const pushed = first.flatMap(({ r }) => summarizeRecords(r.records).pushes);
      assert.ok(pushed.length > 0, 'the first pass pushed nothing');

      // Steady state: once those PRs merge, the same three commands again
      // push nothing and open no PR.
      mergePrs(
        f,
        first.flatMap(({ r }) => summarizeRecords(r.records).prs)
      );
      for (const args of commands(slug, code)) {
        const r = f.vulcan(args, { env: PLAIN });
        const { pushes, prs } = summarizeRecords(r.records);
        assert.deepEqual(pushes, [], `second vulcan ${args[0]} pushed`);
        assert.deepEqual(prs, [], `second vulcan ${args[0]} opened a PR`);
        assert.deepEqual(traces(f, r.records), [], `second vulcan ${args[0]} left a trace`);
      }
    } finally {
      f.cleanup();
    }
  });
}

test('plain set: planProvision leaves out every Pantheon-only step', () => {
  const settings = loadSettings({ env: PLAIN, home: '/nonexistent-vulcan-home' });
  const steps = planProvision(
    { repoExists: false, inMulticaRegistry: false, inMeta: false },
    {
      slug: 'acme/plain-new',
      kickoff: true,
      pantheonHome: '/somewhere',
      settings
    }
  ).map((s) => s.step);
  for (const step of [
    'register-multica',
    'plan-product-ui',
    'story-tickets',
    'hive-wiring',
    'record-meta',
    'register-mnemosyne-scope',
    'setup-branding',
    'create-multica-project',
    'create-dispatch-agent'
  ]) {
    assert.ok(!steps.includes(step), `${step} planned under plain: ${steps.join(', ')}`);
  }
});

test('plain set: models_keys is env and the rule file names no Portunus', () => {
  const settings = loadSettings({ env: PLAIN, home: '/nonexistent-vulcan-home' });
  const keys = settings.merged.layers.models_keys;
  assert.ok(keys.not_chosen || keys.source === 'env', JSON.stringify(keys));
  assert.doesNotMatch(renderRules(settings), TRACE);
});
