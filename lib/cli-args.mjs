// Argv parsing for bin/vulcan.mjs. Value-taking flags consume the next token,
// so `--code-root /pantheon/code mdostal/fama` yields pos = ['mdostal/fama'];
// before PANT-1279 every flag value leaked into the positional list.

/** Flags that take a value (`--flag value` or `--flag=value`). */
export const VALUE_FLAGS = new Set([
  '--adapter',
  '--code-root',
  '--description',
  '--manifest',
  '--meta-repo',
  '--metadata',
  '--name',
  '--pantheon-home',
  '--phase',
  '--profile',
  '--reference-agent',
  '--report-path',
  '--routing',
  '--runtime-id',
  '--scope',
  '--shape',
  '--since',
  '--state-root',
  '--workspace'
]);

export function parseArgs(rest) {
  const flags = new Set();
  const values = new Map();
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
      flags.add(name);
      values.set(name, a.slice(eq + 1));
      continue;
    }
    flags.add(a);
    if (VALUE_FLAGS.has(a) && i + 1 < rest.length) {
      values.set(a, rest[i + 1]);
      i++;
    }
  }
  return { flags, pos, flagVal: (name) => values.get(name) };
}
