#!/usr/bin/env node
// Regenerate the parity goldens (vs-01, PANT-3946). The ONLY writer of
// test/fixtures/goldens/; test/goldens.test.mjs only compares.
//
//   node test/helpers/regenerate-goldens.mjs            # everything
//   node test/helpers/regenerate-goldens.mjs nurse fleet # only these scenarios
//
// It re-renders the static files, re-captures planProvision's inputs by
// running test/provision.test.mjs under a loader hook (lib/ is never
// edited), and re-runs every CLI scenario through the recording fakes.
// Running it twice on the same commit gives byte-identical files.
// See test/goldens.test.mjs for when a golden update is allowed.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GOLDEN_DIR, SCENARIOS, goldenPath, goldenText, runScenario } from './golden-scenarios.mjs';
import { PLAN_GOLDEN, STATIC_DIR, buildPlanGolden, renderStatic } from './golden-static.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..');
const POOL = Math.max(1, Number(process.env.GOLDEN_CONCURRENCY) || 4);

async function pool(items, n, fn) {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: Math.min(n, queue.length) }, async () => {
      while (queue.length) await fn(queue.shift());
    })
  );
}

function capturePlans() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vulcan-plan-capture-'));
  const file = path.join(dir, 'plans.jsonl');
  try {
    const r = spawnSync(
      process.execPath,
      [
        '--import',
        './test/helpers/capture-plan-provision-register.mjs',
        '--test',
        '--test-concurrency=1',
        'test/provision.test.mjs'
      ],
      { cwd: ROOT, env: { ...process.env, CAPTURE_PLAN_FILE: file }, encoding: 'utf8' }
    );
    if (r.status !== 0) {
      throw new Error(`test/provision.test.mjs failed under the capture hook:\n${r.stdout}\n${r.stderr}`);
    }
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const only = process.argv.slice(2);
const unknown = only.filter((n) => !SCENARIOS.some((s) => s.name === n));
if (unknown.length) {
  console.error(`unknown scenario(s): ${unknown.join(', ')}`);
  process.exit(2);
}
fs.mkdirSync(STATIC_DIR, { recursive: true });

if (!only.length) {
  for (const [name, text] of Object.entries(renderStatic())) {
    fs.writeFileSync(path.join(STATIC_DIR, name), text);
  }
  console.log(`static: ${Object.keys(renderStatic()).length} files`);
  const cases = buildPlanGolden(capturePlans());
  fs.writeFileSync(PLAN_GOLDEN, goldenText(cases));
  console.log(`plan-provision: ${cases.length} cases`);
}

const chosen = only.length ? SCENARIOS.filter((s) => only.includes(s.name)) : SCENARIOS;
await pool(chosen, POOL, async (s) => {
  const golden = await runScenario(s);
  fs.writeFileSync(goldenPath(s.name), goldenText(golden));
  console.log(`${s.name}: exit ${golden.exit}, ${golden.calls.length} calls, ${golden.pushes.length} pushes`);
});
console.log(`goldens written to ${path.relative(ROOT, GOLDEN_DIR)}`);
