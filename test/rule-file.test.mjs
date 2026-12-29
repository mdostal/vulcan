// The rule file, pointer and PR text rendered from a sentence map (vs-04,
// PANT-3949): byte-equal to the vs-01 goldens under "ours", every leaf owned
// by a layer, the plain set's path and branch (B11), repo override reasons
// never rendered (S-6), and `baseline --apply` following the owner file.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import yaml from 'js-yaml';
import {
  SENTENCE_MAP_PATH,
  claudeMdPointer,
  leavesOf,
  loadSentenceMap,
  mapNodes,
  prText,
  renderRules,
  rulePaths,
  validateSentenceMap
} from '../lib/rule-file.mjs';
import { loadShippedSet, mergeSettings } from '../lib/settings.mjs';
import { makeRecordingFakes } from './helpers/recording-fakes.mjs';
import { GOLDEN_DIR, fixtureTree } from './helpers/golden-scenarios.mjs';

const STATIC = path.join(GOLDEN_DIR, 'static');
const ours = () => mergeSettings({ base: loadShippedSet('ours').doc });
const plain = () => mergeSettings({ base: loadShippedSet('plain').doc });
const withOwner = (layers, base = 'ours') =>
  mergeSettings({ base: loadShippedSet(base).doc, owner: { schema_version: 1, base, layers } });

test('under "ours" the rule file and pointer are byte-equal to the vs-01 goldens', () => {
  const rules = fs.readFileSync(path.join(STATIC, 'pantheon-ways-of-working.md'), 'utf8');
  const pointer = fs.readFileSync(path.join(STATIC, 'claude-md-pointer.md'), 'utf8');
  assert.equal(renderRules(), rules);
  assert.equal(renderRules(ours()), rules);
  assert.equal(renderRules({ merged: ours() }), rules);
  assert.equal(claudeMdPointer(ours()), pointer);
  assert.deepEqual(rulePaths(ours()), {
    rulePath: '.claude/rules/pantheon-ways-of-working.md',
    branch: 'vulcan/pantheon-ways-of-working'
  });
});

test('under "ours" the PR titles, commit message and PR body match the static text', () => {
  const files = ['.claude/rules/pantheon-ways-of-working.md', 'hive.config.yaml'];
  const t = prText(ours(), { files });
  assert.equal(t.title, 'chore: wire Pantheon ways of working and Multica hive config (Vulcan)');
  assert.equal(
    t.updateCommit,
    'chore: wire Pantheon ways of working and Multica hive config (Vulcan): add what the open PR lacks'
  );
  assert.equal(
    prText(ours(), { localVerify: true }).title,
    'chore: wire Pantheon ways of working, local verification and Multica hive config (Vulcan)'
  );
  assert.equal(
    prText(ours(), { kickoff: true }).title,
    'chore: set the product up for Pantheon: ways of working, local gate, Hive files and Multica (Vulcan kickoff)'
  );
  assert.equal(
    `${t.bodyIntro}\n${t.bodyLines.map((l) => `${l}\n`).join('')}`,
    'Wires Pantheon ways of working (.claude/rules/pantheon-ways-of-working.md, hive.config.yaml):\n' +
      '- Mandates the full Hive loop (plan → grill → execute → test → verify → ship + Pantheon feedback)\n' +
      '- Sets three test tiers: lint, typecheck and impacted tests before every PR and at the Pantheon dev merge gate; the full suite only on a release candidate\n' +
      '- States the merge gate is the Pantheon gate steps; GitHub Actions is not used\n' +
      '- Configures `hive.config.yaml` with `task_tracking.adapter: multica`\n'
  );
  assert.equal(prText(ours(), { kickoff: true }).bodyLines.length, 3);
  assert.equal(
    t.verifyLine,
    '- Adds `scripts/verify`, the one entry point for the checks available in this repo; the Pantheon gate step `verify` runs it once this merges'
  );
});

test('every heading, sentence and bullet has an owning layer and a plain text', () => {
  const map = loadSentenceMap();
  assert.deepEqual(validateSentenceMap(map), []);
  const leaves = mapNodes(map).flatMap(([, node]) => leavesOf(node));
  assert.ok(leaves.length > 80, `only ${leaves.length} leaves`);
  for (const leaf of leaves) {
    assert.ok(Array.isArray(leaf.owners) && leaf.owners.length > 0, `no owner: ${leaf.text}`);
    assert.equal(typeof leaf.plain, 'string', `no plain text: ${leaf.text}`);
  }
  // Every section has a heading and every rule line is under one.
  for (const s of map.rules) assert.ok(leavesOf(s.heading).length > 0);
});

test('the validator refuses a leaf with no owner, no plain text or an unknown owner', () => {
  const map = yaml.load(fs.readFileSync(SENTENCE_MAP_PATH, 'utf8'), { schema: yaml.CORE_SCHEMA });
  const line = map.rules[1].blocks[1][3];
  map.rules[1].blocks[1][3] = { text: line.text };
  map.rules[2].blocks[0][0] = { text: 'x', owners: ['no_such_layer'], plain: '' };
  map.rules[3].blocks[0][0] = { text: 'x', owners: ['merge_gate:nope'], plain: '' };
  map.rules[4].blocks[0][0] = { text: 'x', owners: ['git.nope=1'], plain: '' };
  const errors = validateSentenceMap(map).join('\n');
  assert.match(errors, /rules\[1\]\.blocks\[1\]\[3\]: plain must be a string/);
  assert.match(errors, /rules\[1\]\.blocks\[1\]\[3\]: owners must name at least one layer/);
  assert.match(errors, /names no layer/);
  assert.match(errors, /names no choice of merge_gate/);
  assert.match(errors, /names no detail of git/);
});

test('tickets not chosen drops the Multica sentences from §1 and §6, nothing else', () => {
  const out = renderRules(withOwner({ tickets: { not_chosen: true } }));
  assert.doesNotMatch(out, /Multica/);
  assert.match(
    out,
    /Define the epic\/story spec, acceptance criteria, and system boundaries before writing code\./
  );
  assert.match(out, /Track planning artifacts and decisions in `\.pHive\/` \/ `docs\/`\.\n/);
  assert.match(out, /durable decisions\/lessons \(Mnemosyne\), and god\/product registry updates/);
  assert.doesNotMatch(out, /Task tracking/);
  assert.match(out, /\*\*Memory \(Mnemosyne\):\*\*/);
  const t = prText(withOwner({ tickets: { not_chosen: true } }));
  assert.equal(t.title, 'chore: wire Pantheon ways of working (Vulcan)');
  assert.doesNotMatch(t.bodyLines.join('\n'), /multica/i);
  assert.doesNotMatch(claudeMdPointer(withOwner({ tickets: { not_chosen: true } })), /Multica/);
});

test('the test policy has three tiers, only the release runs the full suite, and states the limits (PANT-4223)', () => {
  const out = renderRules(ours());
  assert.match(out, /## 2\. Testing: three tiers, only the release runs the full suite/);
  assert.match(out, /\*\*Before every PR \(pre-PR tier\): run lint, typecheck and the tests your change impacts/);
  assert.match(out, /\*\*Dev merge gate:\*\* the Pantheon gate runs the same lint, typecheck and impacted tests/);
  assert.match(out, /\*\*Release \(the only full run\):\*\* the full suite, build and end-to-end tests run only on a release candidate/);
  assert.match(out, /two release windows a day, skipped when the working branch has nothing new/);
  assert.match(out, /Run the repo's smoke suite and say so/);
  assert.match(out, /at most one full run per machine at a time, across all repos/);
  assert.match(out, /at most two test workers per agent test run/);
  assert.match(out, /headless only/);
  assert.match(claudeMdPointer(ours()), /impacted tests before every PR, full suite only at release/);
});

test('no sentence tells an agent to run the full suite before a PR or merge, in any shipped set (PANT-4223)', () => {
  for (const settings of [ours(), plain()]) {
    const lines = renderRules(settings).split('\n').filter((l) => !/Do not run the full suite/.test(l));
    for (const line of lines) {
      assert.doesNotMatch(line, /run the full|full local|full (local )?integration|full .{0,20}gate before/i, line);
    }
    assert.doesNotMatch(claudeMdPointer(settings), /local tests before every PR/);
    assert.doesNotMatch(prText(settings).bodyLines.join('\n'), /full local tests/);
  }
});

test('a layer set off writes nothing it owns; sections renumber', () => {
  const out = renderRules(withOwner({ merge_gate: { strictness: 'off' } }));
  assert.doesNotMatch(out, /Testing: three tiers/);
  assert.doesNotMatch(out, /GitHub Actions is not used/);
  assert.match(out, /## 2\. Git flow & PR hygiene/);
});

test('under "plain" the rule path is .claude/rules/ways-of-working.md on vulcan/ways-of-working (B11)', () => {
  assert.deepEqual(rulePaths(plain()), {
    rulePath: '.claude/rules/ways-of-working.md',
    branch: 'vulcan/ways-of-working'
  });
  const out = renderRules(plain());
  assert.match(out, /^# Ways of Working\n/);
  for (const name of ['Multica', 'Mnemosyne', 'Portunus', 'Consus', 'core-api', 'gods.yaml']) {
    assert.doesNotMatch(out, new RegExp(name), name);
  }
  assert.match(out, /## 3\. Git flow & PR hygiene/);
  assert.match(out, /Read runtime keys from environment variables\./);
  const pointer = claudeMdPointer(plain());
  assert.match(pointer, /Follow `\.claude\/rules\/ways-of-working\.md`/);
  assert.doesNotMatch(pointer, /Pantheon|Multica/);
  assert.equal(prText(plain()).title, 'chore: wire ways of working (Vulcan)');
  assert.equal(prText(plain()).verifyLine, '- Adds `scripts/verify`, the one entry point for the checks available in this repo');
});

test('repo override reason text never renders in the rule file, pointer or PR text (S-6)', () => {
  const reason = 'REASON-TEXT-THAT-MUST-NOT-RENDER';
  const base = loadShippedSet('ours').doc;
  const merged = mergeSettings({
    base,
    repo: 'acme/demo',
    override: {
      overrides: [
        { layer: 'tickets', choice: 'github-issues', reason },
        { layer: 'merge_gate', choice: 'verify-local', reason },
        { layer: 'git', details: { default_pr_base: 'development' }, reason }
      ]
    }
  });
  assert.equal(merged.layers.tickets.reason, reason);
  assert.equal(merged.deviations.length, 1);
  const t = prText(merged, { files: ['a'] });
  for (const text of [
    renderRules(merged),
    claudeMdPointer(merged),
    t.title,
    t.updateCommit,
    t.bodyIntro,
    ...t.bodyLines,
    t.verifyLine
  ]) {
    assert.ok(!text.includes(reason), text.slice(0, 80));
  }
  // The required merge gate is not overridden: the deviation is reported, ours text stays.
  assert.match(renderRules(merged), /Pantheon merge gate/);
  assert.doesNotMatch(renderRules(merged), /Multica/);
});

function readPushed(f, slug, branch, file) {
  return f.git(['--git-dir', f.remoteDir(slug), 'show', `${branch}:${file}`]);
}

test('baseline --apply follows an owner file with tickets not chosen, with no code change', () => {
  const f = makeRecordingFakes();
  try {
    f.createRemote('mdostal/node-app', { branches: { main: fixtureTree('node-app'), dev: {} } });
    const ownerDir = path.join(f.root, 'owner');
    fs.mkdirSync(ownerDir);
    const ownerFile = path.join(ownerDir, 'settings.yaml');
    fs.writeFileSync(
      ownerFile,
      'schema_version: 1\nbase: ours\nlayers:\n  tickets:\n    not_chosen: true\n'
    );
    const r = f.vulcan(
      ['baseline', '--apply', '--json', '--no-multica', '--repos', 'mdostal/node-app'],
      { env: { VULCAN_SETTINGS: ownerFile } }
    );
    assert.equal(r.code, 0, r.stderr);
    const pushed = readPushed(
      f,
      'mdostal/node-app',
      'vulcan/pantheon-ways-of-working',
      '.claude/rules/pantheon-ways-of-working.md'
    );
    assert.equal(pushed, renderRules(withOwner({ tickets: { not_chosen: true } })));
    const section = (n) => pushed.split(/\n## /).find((s) => s.startsWith(`${n}. `));
    assert.doesNotMatch(section(1), /Multica/);
    assert.doesNotMatch(section(6), /Multica/);
    assert.match(section(6), /Mnemosyne/);
    const create = r.records.find(
      (x) => x.bin === 'gh' && x.argv[0] === 'pr' && x.argv[1] === 'create'
    );
    assert.ok(create, 'no gh pr create recorded');
    const title = create.argv[create.argv.indexOf('--title') + 1];
    assert.equal(title, 'chore: wire Pantheon ways of working (Vulcan)');
  } finally {
    f.cleanup();
  }
});

test('baseline --apply on the plain set pushes .claude/rules/ways-of-working.md on vulcan/ways-of-working', () => {
  const f = makeRecordingFakes();
  try {
    f.createRemote('mdostal/node-app', { branches: { main: fixtureTree('node-app'), dev: {} } });
    const r = f.vulcan(
      ['baseline', '--apply', '--json', '--no-multica', '--repos', 'mdostal/node-app'],
      { env: { VULCAN_SETTINGS_SET: 'plain' } }
    );
    assert.equal(r.code, 0, r.stderr);
    const pushed = readPushed(
      f,
      'mdostal/node-app',
      'vulcan/ways-of-working',
      '.claude/rules/ways-of-working.md'
    );
    assert.equal(pushed, renderRules(plain()));
    const out = JSON.parse(r.stdout);
    assert.ok(
      out.results.every((row) => row.action?.files?.includes('.claude/rules/ways-of-working.md'))
    );
  } finally {
    f.cleanup();
  }
});

test("a fragment never outlives its sentence when the sentence's layer is off or open", () => {
  const noWay = withOwner({ way_of_working: { not_chosen: true } });
  const rules = renderRules(noWay);
  assert.doesNotMatch(rules, /^ /m);
  assert.doesNotMatch(rules, /Applies to every/);
  assert.doesNotMatch(rules, /Pantheon systems/);
  assert.ok(prText(noWay).bodyLines.every((l) => l.startsWith('- ')));
  const gateOff = claudeMdPointer(withOwner({ merge_gate: { strictness: 'off' } }));
  assert.doesNotMatch(gateOff, /merge gate/);
  assert.match(gateOff, /\(full Hive loop, .*; Multica \+ Mnemosyne \+ Portunus rules\)\./);
});

test("the validator checks a guard's owners", () => {
  const map = yaml.load(fs.readFileSync(SENTENCE_MAP_PATH, 'utf8'), { schema: yaml.CORE_SCHEMA });
  map.rules[0].blocks[0][0].owners = ['no_such_layer'];
  assert.match(
    validateSentenceMap(map).join('\n'),
    /rules\[0\]\.blocks\[0\]\[0\]: owner "no_such_layer" names no layer/
  );
  map.rules[0].blocks[0][0].owners = [];
  assert.match(validateSentenceMap(map).join('\n'), /guard's owners must name at least one layer/);
});
