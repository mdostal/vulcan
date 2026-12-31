// One short whole-CLI golden stays in PRs; excluded from goldens.test.mjs
// so a release executes this scenario exactly once.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { SCENARIOS, goldenPath, goldenText, runScenario } from './helpers/golden-scenarios.mjs';

test('provision --dry --json CLI golden', { timeout: 30_000 }, async () => {
  const scenario = SCENARIOS.find((s) => s.name === 'provision-dry');
  assert.equal(
    goldenText(await runScenario(scenario)),
    fs.readFileSync(goldenPath(scenario.name), 'utf8')
  );
});
