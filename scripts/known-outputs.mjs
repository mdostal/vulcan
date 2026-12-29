#!/usr/bin/env node
// Build templates/known-outputs.json (vulcan-settings vs-05).
//
//   node scripts/known-outputs.mjs          write the file
//   node scripts/known-outputs.mjs --check  exit 1 when the file is stale
//
// `rule_file` and `pointer` are recomputed from git history (every version of
// the old static template and every CLAUDE_MD_POINTER literal); they never
// change again now that both render from templates/sentence-map.yaml.
// `shipped` holds the sha256 of the shipped sets' renders and is only ever
// appended to: when a sentence-map change alters a shipped render, run this
// script in the same PR so repos holding the previous render still get an
// update PR instead of being called repo_owned.
import fs from 'node:fs';
import {
  KNOWN_OUTPUTS_PATH,
  REPO_ROOT,
  historyFromGit,
  isShallow,
  sha256
} from '../lib/known-outputs.mjs';
import { claudeMdPointer, renderRules } from '../lib/rule-file.mjs';
import { SET_NAMES, shippedSettings } from '../lib/settings.mjs';

/** The shipped sets' current renders, as { set, sha256 } rows. */
export function shippedRenders() {
  const rows = { rule_file: [], pointer: [] };
  for (const set of SET_NAMES) {
    const s = shippedSettings(set);
    rows.rule_file.push({ set, sha256: sha256(renderRules(s)) });
    rows.pointer.push({ set, sha256: sha256(claudeMdPointer(s)) });
  }
  return rows;
}

function mergeShipped(prev = [], now = []) {
  const out = [...prev];
  for (const r of now) if (!out.some((p) => p.sha256 === r.sha256)) out.push(r);
  return out;
}

export function buildKnownOutputs(previous = null) {
  const hist = historyFromGit(REPO_ROOT);
  const now = shippedRenders();
  return {
    schema: 1,
    note: 'sha256 of every output Vulcan has shipped for the ways-of-working rule file and CLAUDE.md pointer; built by scripts/known-outputs.mjs. See lib/known-outputs.mjs.',
    rule_file: hist.rule_file,
    pointer: hist.pointer,
    shipped: {
      rule_file: mergeShipped(previous?.shipped?.rule_file, now.rule_file),
      pointer: mergeShipped(previous?.shipped?.pointer, now.pointer)
    }
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  if (isShallow(REPO_ROOT)) {
    console.error('known-outputs: this clone is shallow; run `git fetch --unshallow` first');
    process.exit(2);
  }
  const prev = fs.existsSync(KNOWN_OUTPUTS_PATH)
    ? JSON.parse(fs.readFileSync(KNOWN_OUTPUTS_PATH, 'utf8'))
    : null;
  const text = `${JSON.stringify(buildKnownOutputs(prev), null, 2)}\n`;
  if (process.argv.includes('--check')) {
    const cur = prev ? `${JSON.stringify(prev, null, 2)}\n` : '';
    if (cur !== text) {
      console.error(
        'known-outputs: templates/known-outputs.json is stale; run node scripts/known-outputs.mjs'
      );
      process.exit(1);
    }
    console.log('known-outputs: up to date');
  } else {
    fs.writeFileSync(KNOWN_OUTPUTS_PATH, text);
    console.log(`known-outputs: wrote ${KNOWN_OUTPUTS_PATH}`);
  }
}
