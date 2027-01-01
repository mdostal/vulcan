// Argv parsing for bin/vulcan.mjs. Value-taking flags consume the next token,
// so `--code-root /srv/code me/app` yields pos = ['me/app'];
// before PANT-1279 every flag value leaked into the positional list.
// PANT-3791: a value flag missing from VALUE_FLAGS was parsed as a boolean and
// its value dropped (`baseline --repos a/b` audited the whole fleet), and a
// value flag with no value silently read as unset. Both now fail loudly.

/** Flags that take a value (`--flag value` or `--flag=value`). */
export const VALUE_FLAGS = new Set([
  '--adapter',
  '--audit-only',
  '--base',
  '--cache-days',
  '--code-root',
  '--description',
  '--decision-input',
  '--exclude',
  '--gate-step',
  '--gods-yaml',
  '--grace-days',
  '--keep',
  '--log',
  '--main-lag-commits',
  '--main-lag-days',
  '--manifest',
  '--meta-repo',
  '--merged-days',
  '--min-days',
  '--note-days',
  '--metadata',
  '--min-places',
  '--model',
  '--name',
  '--pantheon-home',
  '--phase',
  '--profile',
  '--project',
  '--promo-stale-days',
  '--provider',
  '--reference-agent',
  '--report-path',
  '--repos',
  '--routing',
  '--scratch-days',
  '--scratch-root',
  '--runtime-id',
  '--scope',
  '--settings-set',
  '--shape',
  '--since',
  '--state',
  '--state-root',
  '--ticket-status',
  '--top',
  '--verdicts',
  '--workspace',
  // vulcan app (PANT-4453)
  '--data-dir',
  '--dest',
  '--tester',
  '--wait',
  // vulcan settings set / accept-deviation / show (vs-06)
  '--branch',
  '--choice',
  '--detail',
  '--ref',
  '--repo',
  '--set',
  '--source',
  '--strictness',
  '--why'
]);

/** Thrown by parseArgs() for a value flag given without a value. */
export class ArgsError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ArgsError';
  }
}

export function parseArgs(rest) {
  const flags = new Set();
  const values = new Map();
  // Every value of a repeatable flag (--gate-step), in order; flagVal() keeps
  // the last one.
  const allValues = new Map();
  const setVal = (name, v) => {
    values.set(name, v);
    allValues.set(name, [...(allValues.get(name) || []), v]);
  };
  const pos = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith('--')) {
      pos.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    if (eq > 0) {
      const name = a.slice(0, eq);
      const v = a.slice(eq + 1);
      if (VALUE_FLAGS.has(name) && v === '') throw new ArgsError(`${name} needs a value`);
      flags.add(name);
      setVal(name, v);
      continue;
    }
    flags.add(a);
    if (VALUE_FLAGS.has(a)) {
      // The next token is the value, unless there is none or it is another
      // flag (`--repos --apply` must not read "--apply" as the repo list).
      const next = rest[i + 1];
      if (next === undefined || next === '' || next.startsWith('--')) {
        throw new ArgsError(`${a} needs a value (${a} <value> or ${a}=<value>)`);
      }
      setVal(a, next);
      i++;
    }
  }
  return {
    flags,
    pos,
    flagVal: (name) => values.get(name),
    flagVals: (name) => allValues.get(name) || []
  };
}
