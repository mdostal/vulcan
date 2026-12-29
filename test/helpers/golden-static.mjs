// Static parity goldens (vs-01, PANT-3946): the text Vulcan writes into
// repos, rendered today and stored byte for byte under
// test/fixtures/goldens/static/, plus the planProvision plans for every
// fixture state test/provision.test.mjs uses (plan-provision.json).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hiveDefaults, mergeHiveConfig } from '../../lib/kickoff-setup.mjs';
import { planProvision } from '../../lib/provision.mjs';
import { patchHiveConfig } from '../../lib/ways-of-working.mjs';
import { claudeMdPointer, renderRules } from '../../lib/rule-file.mjs';
import { GOLDEN_DIR } from './golden-scenarios.mjs';

export const STATIC_DIR = path.join(GOLDEN_DIR, 'static');
export const PLAN_GOLDEN = path.join(GOLDEN_DIR, 'plan-provision.json');

/** file name -> today's rendering. */
export function renderStatic() {
  return {
    // The rule file every repo gets at .claude/rules/pantheon-ways-of-working.md,
    // rendered from the sentence map under shipped "ours" (vs-04).
    'pantheon-ways-of-working.md': renderRules(),
    // The pointer section appended to CLAUDE.md.
    'claude-md-pointer.md': claudeMdPointer(),
    // MINIMAL_HIVE_CONFIG (not exported): what patchHiveConfig writes into a repo with none.
    'minimal-hive-config.yaml': patchHiveConfig(null).content,
    'minimal-hive-config.development.yaml': patchHiveConfig(null, { defaultPrBase: 'development' })
      .content,
    // The 13 shared hive.config.yaml defaults, as rows and as kickoff renders them.
    'hive-defaults.json': `${JSON.stringify(hiveDefaults(), null, 2)}\n`,
    'kickoff-hive-config.yaml': mergeHiveConfig(null).content
  };
}

// Temp paths in a captured state are replaced so the golden does not depend
// on the run that captured it.
function normalizeTmp(value) {
  const tmp = fs.realpathSync(os.tmpdir());
  const res = [tmp, os.tmpdir()].map(
    (t) => new RegExp(`${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/([A-Za-z0-9._-]*?-)[A-Za-z0-9]{6}`, 'g')
  );
  const str = (s) => res.reduce((acc, re) => acc.replace(re, '<TMP>/$1XXXXXX'), s);
  const deep = (v) => {
    if (typeof v === 'string') return str(v);
    if (Array.isArray(v)) return v.map(deep);
    if (v && typeof v === 'object') {
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, deep(x)]));
    }
    return v;
  };
  return deep(value);
}

/**
 * Build the planProvision golden from captured { state, opts, plan } lines:
 * dedupe by input (first-seen order), normalise temp paths, recompute the plan
 * from the stored input and require it to equal the captured one.
 */
export function buildPlanGolden(capturedLines) {
  const seen = new Set();
  const cases = [];
  for (const line of capturedLines) {
    const raw = JSON.parse(line);
    const input = normalizeTmp({ state: raw.state, opts: raw.opts });
    const key = JSON.stringify(input);
    if (seen.has(key)) continue;
    seen.add(key);
    const plan = planProvision(input.state, input.opts);
    const captured = normalizeTmp(raw.plan);
    if (JSON.stringify(plan) !== JSON.stringify(captured)) {
      throw new Error(`planProvision does not round-trip for captured input ${key}`);
    }
    // A key JSON dropped (undefined) stays absent, so the replay passes undefined.
    cases.push({
      ...(input.state !== undefined ? { state: input.state } : {}),
      ...(input.opts !== undefined ? { opts: input.opts } : {}),
      plan
    });
  }
  return cases;
}

/** Recompute a stored case the way buildPlanGolden did. */
export const replanCase = (c) => planProvision(c.state, c.opts);
