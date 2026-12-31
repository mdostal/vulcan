// Parity goldens (vs-01, PANT-3946): pin what Vulcan produces today before the
// vulcan-settings epic moves any default.
//
// What is pinned (test/fixtures/goldens/):
//   static/*              the rule file, CLAUDE_MD_POINTER, MINIMAL_HIVE_CONFIG
//                         (main and development) and the 13 hiveDefaults rows,
//                         byte for byte as rendered today.
//   plan-provision.json   every { state, opts } planProvision is called with by
//                         test/provision.test.mjs, and its [{ step, why }] plan.
//   <scenario>.json       one CLI run each (provision --kickoff, import, baseline
//                         --apply, maintain, nurse, fleet, ...) against fixture
//                         repos behind recording fakes for gh, git and multica:
//                         the argv of every spawned command, every pushed commit
//                         (branch, message, file bytes as pushed, not as left in
//                         the working tree), every PR title/body, Multica writes,
//                         and each maintain/fleet finding's blocking/advisory status.
//   Temp paths, timestamps and epoch values are normalised (<ROOT>, <TMP>, <TIME>,
//   <EPOCH_MS>) and the CLI runs under a fixed clock, so output is stable.
//
// Regenerate (the ONLY writer; this suite never writes a golden):
//   node test/helpers/regenerate-goldens.mjs              # everything
//   node test/helpers/regenerate-goldens.mjs nurse fleet  # only these scenarios
// Running it twice on the same commit gives byte-identical files.
//
// When a golden update is allowed:
//   - Only in the same PR as an intended behaviour change, with the golden diff
//     reviewed and explained in the PR body (which output changed and why).
//   - Never to turn this suite green without explaining the diff, and never in a
//     PR that claims to change no behaviour (a refactor must leave goldens alone).
//   - A new scenario or static file may be added with its golden in the PR that
//     introduces it.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { GOLDEN_DIR, SCENARIOS, goldenPath, goldenText, runScenario } from './helpers/golden-scenarios.mjs';
import { PLAN_GOLDEN, STATIC_DIR, renderStatic, replanCase } from './helpers/golden-static.mjs';

const REGEN = 'node test/helpers/regenerate-goldens.mjs';
const read = (file) => fs.readFileSync(file, 'utf8');

describe('static goldens', () => {
  const rendered = renderStatic();

  test('static golden set matches what is rendered', () => {
    assert.deepEqual(fs.readdirSync(STATIC_DIR).sort(), Object.keys(rendered).sort());
  });

  for (const [name, text] of Object.entries(rendered)) {
    test(`${name} is byte-identical to today's rendering`, () => {
      assert.equal(text, read(path.join(STATIC_DIR, name)), `static/${name} drifted; see header (${REGEN})`);
    });
  }

  test('hiveDefaults has 13 rows', () => {
    assert.equal(JSON.parse(read(path.join(STATIC_DIR, 'hive-defaults.json'))).length, 13);
  });
});

describe('planProvision goldens', () => {
  const cases = JSON.parse(read(PLAN_GOLDEN));

  test('covers the fixture states used by test/provision.test.mjs', () => {
    assert.ok(cases.length > 0);
    for (const c of cases) {
      assert.ok(Array.isArray(c.plan));
      for (const s of c.plan) assert.deepEqual(Object.keys(s).sort(), ['step', 'why']);
    }
  });

  cases.forEach((c, i) => {
    test(`case ${i}: plan is unchanged`, () => {
      assert.deepEqual(replanCase(c), c.plan);
    });
  });
});

describe('CLI scenario goldens', { concurrency: 4 }, () => {
  const required = ['provision-kickoff', 'import', 'baseline-apply', 'maintain', 'nurse', 'fleet'];

  test('covers provision --kickoff, import, baseline --apply, maintain, nurse and fleet', () => {
    const names = SCENARIOS.map((s) => s.name);
    for (const r of required) assert.ok(names.includes(r), `missing scenario ${r}`);
  });

  test('every scenario has a golden and no golden is orphaned', () => {
    const files = fs
      .readdirSync(GOLDEN_DIR)
      .filter((f) => f.endsWith('.json') && f !== path.basename(PLAN_GOLDEN))
      .map((f) => f.replace(/\.json$/, ''))
      .sort();
    assert.deepEqual(files, SCENARIOS.map((s) => s.name).sort());
  });

  // The short provision-dry scenario runs once in cli-smoke.test.mjs.
  for (const scenario of SCENARIOS.filter((s) => s.name !== 'provision-dry')) {
    test(`${scenario.name} output is unchanged`, { timeout: 360_000 }, async () => {
      const expected = read(goldenPath(scenario.name));
      const actual = goldenText(await runScenario(scenario));
      if (actual !== expected) {
        // deepEqual prints a readable diff; the byte check stays authoritative.
        assert.deepEqual(JSON.parse(actual), JSON.parse(expected), `${scenario.name} drifted; see header (${REGEN})`);
      }
      assert.equal(actual, expected);
    });
  }
});
