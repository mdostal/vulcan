// lib/settings-walk.mjs -- `vulcan settings init`, the first-run walk (vs-07).
//
//   vulcan settings init [--set ours|plain] [--yes] [--force] [--code-root D]
//
// Walks the 16 layers in LAYERS order (the UI walk uses the same order). Each
// step shows the layer, the chosen set's value with its strictness and why,
// and asks once:
//   Enter       keep the prefilled value (an open layer stays not_chosen)
//   s           skip: record {not_chosen: true}, never off, none or ""
//   anything    a new choice (models_keys: a new source); strictness and
//               why are asked next
// A layer the set leaves not_chosen is shown with no prefilled value: never a
// proposal and never what repos use. The answers are validated once by the
// one validator (S-11) and written once, atomically, mode 0600, with `base`
// recorded (S-16, S-35). A rejection names a path and a rule, never the value
// (S-14), and writes no owner file. An interrupt (SIGINT or EOF) writes
// nothing. `--set X --yes` writes set X unchanged without asking.
//
// runSettingsInit returns {status, out, err} like lib/settings-write.mjs;
// the walk's own questions go through the injected `ask`/`say`, so tests can
// script every answer in-process.
import fs from 'node:fs';
import os from 'node:os';
import readline from 'node:readline';
import yaml from 'js-yaml';
import {
  LAYERS,
  LAYER_IDS,
  SET_NAMES,
  STRICTNESS,
  SCHEMA_VERSION,
  SettingsError,
  loadShippedSet,
  settingsCandidates,
  assertOutsideCodeRoot,
  validateSettings,
  saveSettings,
  appendHistory,
  sha256
} from './settings.mjs';
import { writeRefusal, rejectLines, logRejected, lowersRequired, isSecretRule } from './settings-write.mjs';

const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Exit status for an interrupted walk (128 + SIGINT). */
export const INTERRUPTED = 130;

/** The walk's steps for shipped set `name`: [{id, title, record, open}]. */
export function walkSteps(name, { setsDir } = {}) {
  const set = loadShippedSet(name, setsDir ? { dir: setsDir } : {});
  return LAYER_IDS.map((id) => {
    const record = clone(set.doc.layers[id]);
    return { id, title: LAYERS[id].title, record, open: !!record.not_chosen };
  });
}

/** The lines shown for one step. An open layer shows no value at all. */
export function stepLines(step, index, setName) {
  const spec = LAYERS[step.id];
  const lines = [`[${index + 1}/${LAYER_IDS.length}] ${step.title} (${step.id})`];
  lines.push(spec.keyless ? `  sources: ${spec.sources.join(', ')}` : `  choices: ${spec.choices.join(', ')}`);
  if (step.open) {
    lines.push(`  ${setName} leaves this open (not chosen yet). Type a ${spec.keyless ? 'source' : 'choice'} to choose now; Enter or s leaves it not chosen.`);
  } else {
    const r = step.record;
    const value = spec.keyless ? `source ${r.source}${r.refs && r.refs.length ? `, refs ${r.refs.join(', ')}` : ''}` : r.choice;
    lines.push(`  ${setName}: ${value}, ${r.strictness}`);
    lines.push(`  why: ${r.why}`);
    lines.push(`  Enter keeps it; type a ${spec.keyless ? 'source' : 'choice'} to change it; s skips (records not chosen).`);
  }
  return lines;
}

/**
 * Ask the questions for one step. Returns the layer record, or null when
 * `ask` hit an interrupt. `ask(prompt)` resolves to a line or null.
 */
async function walkStep(step, { ask, say }) {
  const spec = LAYERS[step.id];
  const current = step.open ? undefined : spec.keyless ? step.record.source : step.record.choice;
  const answer = await ask(step.open ? '> ' : `[${current}] > `);
  if (answer === null) return null;
  const a = answer.trim();
  if (a === '') return step.open ? { not_chosen: true } : clone(step.record);
  if (a === 's' || a === 'skip') return { not_chosen: true };
  if (a === current) return clone(step.record);

  // A change: the set's details and why describe another choice, so neither carries over.
  const rec = spec.keyless ? { source: a } : { choice: a };
  if (spec.keyless) {
    const refs = await ask('  refs (comma-separated names, Enter for none) > ');
    if (refs === null) return null;
    const list = refs.split(',').map((r) => r.trim()).filter(Boolean);
    if (list.length) rec.refs = list;
  }
  const dflt = step.open ? 'preferred' : step.record.strictness;
  const strict = await ask(`  strictness (${STRICTNESS.join(', ')}) [${dflt}] > `);
  if (strict === null) return null;
  rec.strictness = strict.trim() || dflt;
  for (;;) {
    const why = await ask('  why (one line) > ');
    if (why === null) return null;
    if (why.trim()) {
      rec.why = why.trim();
      break;
    }
    say('  a chosen layer needs a why line');
  }
  return rec;
}

/** Where init writes: an existing owner file (for --force), else the first candidate. */
function initTarget({ env, home }) {
  const tried = settingsCandidates({ env, home });
  const existing = tried.find((c) => fs.existsSync(c)) || null;
  return { file: existing || tried[0], existing, tried };
}

/**
 * The whole `vulcan settings init` command. Options:
 *   set       'ours' | 'plain' (default ours)
 *   yes       --yes: write the set unchanged, no questions
 *   force     --force: replace an existing owner file
 *   ask       async (prompt) => line | null (null: EOF or SIGINT)
 *   say       (line) => void, the walk's step text (stderr in the CLI)
 * Returns {status, out: [lines], err: [lines]}.
 */
export async function runSettingsInit({
  set = 'ours',
  yes = false,
  force = false,
  ask,
  say = () => {},
  env = process.env,
  home = os.homedir(),
  codeRoot,
  setsDir,
  now
} = {}) {
  const out = [];
  const errOut = [];
  const histOpts = { env, home, ...(now ? { now } : {}) };
  const done = (status) => ({ status, out, err: errOut });

  const container = writeRefusal(null, { env });
  if (container) {
    errOut.push(`settings refused: ${container.replace('`vulcan settings set`', '`vulcan settings init`')}`);
    return done(1);
  }
  if (!SET_NAMES.includes(set)) {
    errOut.push(`usage: vulcan settings init [--set ${SET_NAMES.join('|')}] [--yes] [--force]`);
    return done(1);
  }
  const { file, existing } = initTarget({ env, home });
  if (existing && !force) {
    errOut.push(
      `settings refused: an owner settings file already exists at ${existing}; change a layer with \`vulcan settings set <layer>\`, or pass --force to walk again and replace it`
    );
    return done(1);
  }
  let expectedSha = null;
  let previous = null;
  try {
    assertOutsideCodeRoot(file, { env, home, codeRoot });
    if (existing) {
      const ro = writeRefusal(existing, { env });
      if (ro) {
        errOut.push(`settings refused: ${ro}`);
        return done(1);
      }
      const text = fs.readFileSync(existing, 'utf8');
      expectedSha = sha256(text);
      try {
        const doc = yaml.load(text, { schema: yaml.CORE_SCHEMA });
        previous = validateSettings(doc, { kind: 'owner' }).ok ? doc : null;
      } catch {
        previous = null;
      }
    }
  } catch (e) {
    if (!(e instanceof SettingsError)) throw e;
    errOut.push(e.message);
    return done(1);
  }

  const steps = walkSteps(set, { setsDir });
  const layers = {};
  const kept = [];
  const changed = [];
  const notChosen = [];
  for (const [i, step] of steps.entries()) {
    let rec;
    if (yes) rec = clone(step.record);
    else {
      for (const l of stepLines(step, i, set)) say(l);
      rec = await walkStep(step, { ask, say });
      if (rec === null) {
        errOut.push('settings init interrupted; nothing was written');
        return done(INTERRUPTED);
      }
    }
    layers[step.id] = rec;
    if (rec.not_chosen) notChosen.push(step.id);
    else if (same(rec, step.record)) kept.push(step.id);
    else changed.push(step.id);
  }

  const doc = { schema_version: SCHEMA_VERSION, base: set, layers };
  const checked = validateSettings(doc, { kind: 'owner' });
  if (!checked.ok) {
    errOut.push('settings refused; nothing was written:', ...rejectLines(checked.errors));
    if (checked.errors.some((e) => isSecretRule(e.rule))) {
      errOut.push('warning: that answer looked like a secret; settings hold no secrets, and nothing was saved');
    }
    logRejected(checked.errors, histOpts, 'init');
    return done(1);
  }
  // --force over an existing file: name each required layer this lowers (S-25; --force confirms).
  const weakened = previous
    ? LAYER_IDS.filter((id) => previous.layers && previous.layers[id] && lowersRequired(id, previous.layers[id], layers[id]))
    : [];

  let saved;
  try {
    saved = saveSettings(file, doc, { env, home, codeRoot, expectedSha });
  } catch (e) {
    if (!(e instanceof SettingsError)) throw e;
    errOut.push(e.message);
    logRejected(e.errors, histOpts, 'init');
    return done(1);
  }
  appendHistory(
    {
      actor: 'init',
      init: true,
      base: set,
      kept,
      changed,
      not_chosen: notChosen,
      weakened_required: weakened.length > 0,
      file_sha_before: saved.sha256_before,
      file_sha_after: saved.sha256_after
    },
    histOpts
  );
  if (weakened.length) out.push(`lowered required layers from the old file: ${weakened.join(', ')} (recorded in history as weakened_required)`);
  out.push(`base: ${set}; ${kept.length} kept, ${changed.length} changed, ${notChosen.length} not chosen`);
  out.push(`wrote ${file}`);
  return done(0);
}

/**
 * A line reader over `input` for the walk. `ask(prompt)` writes the prompt to
 * `output` and resolves to the next line, or null once the input ends (EOF)
 * or a SIGINT arrives. Lines piped in before a question are buffered.
 */
export function lineAsker({ input = process.stdin, output = process.stderr } = {}) {
  const rl = readline.createInterface({ input, output, terminal: !!(input.isTTY && output.isTTY) });
  const lines = [];
  const waiting = [];
  let closed = false;
  rl.on('line', (l) => {
    if (waiting.length) waiting.shift()(l);
    else lines.push(l);
  });
  const finish = () => {
    closed = true;
    while (waiting.length) waiting.shift()(null);
  };
  rl.on('close', finish);
  rl.on('SIGINT', () => {
    lines.length = 0;
    rl.close();
  });
  return {
    ask(prompt) {
      if (lines.length) {
        output.write(prompt);
        return Promise.resolve(lines.shift());
      }
      if (closed) return Promise.resolve(null);
      output.write(prompt);
      return new Promise((resolve) => waiting.push(resolve));
    },
    say(line) {
      output.write(`${line}\n`);
    },
    close() {
      rl.close();
    }
  };
}
